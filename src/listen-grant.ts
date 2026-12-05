import {
  RAVI_PLUS_PASS_ISSUERS, checkRaviPlusPass, decideListen, listenDay, sealListenCopy, type ListenCopy, type ListenRequest,
} from '../core/media/listen-grant';
import { canonicalJson, sha256Hex, utf8 } from '../core/creator/bytes';
import { decryptToMemory, type Rng } from '../core/creator/lock';
import { lockCipherSize, verifyManifest, type LockFile } from '../core/creator/manifest';
import { isProductAsset, productIdOfAsset, readDeskProducts, type DeskProduct } from '../core/creator/auto-deliver-product';

/*
 * 라비+ 「전곡 듣기」 — 판매자 컴퓨터 쪽 엔진(12-06 music2). 판매 창구(auto-deliver)와 같은 60초 바퀴에서 돈다.
 *
 *   ① Rust listen_door 가 릴레이에서 받아 둔 듣기 요청(listen_state.inbox)을 하나씩 본다.
 *   ② 라비+ 이용권이 맞고(core checkRaviPlusPass · 발급 열쇠 = RAVI_PLUS_PASS_ISSUERS) 폰이 맡긴 내 상품이면,
 *      그날(UTC) 듣기 사본을 **한 번만** 만든다: 상품 열쇠 K(lock_secret_get p.<상품 ID>)로 이 컴퓨터 IPFS 의 잠긴 파일을 메모리에서 열고 →
 *      새 열쇠 Ks_day 로 다시 잠가(sealListenCopy) → 이 컴퓨터 IPFS 에 올리고 판매자 게이트웨이로 내준다(auto-deliver serveFiles 에 cid 를 더함).
 *      K·평문은 쓰자마자 0 으로 지운다. Ks_day 는 이 메모리에만(다시 켜면 새 사본) — 날이 바뀌면 지우고 새로 만든다.
 *   ③ decideListen → 상태(허가·거절) JSON → Rust listen_status_publish 가 창구 열쇠로 봉인·서명해 올린다(kind 31411).
 *
 * 12-06 이어서 — 첫 요청이 폰의 8초 안에 답을 받게:
 *   · Rust listen_door 가 듣기 요청 겉봉을 실시간 구독으로 받자마자 `listen-tick` 을 보낸다 → 여기서는 듣기 단계(tick)만 돈다(겹치면 한 번 더).
 *   · 켜져 있는 동안 그날 사본을 **미리** 만든다(켤 때 · 60초 바퀴 · UTC 자정 직후) → 답하기 = decideListen + 올리기 한 번.
 *   · 데스크탑에서 올린 곡(매니페스트 곡 · 열쇠 s.<자산>)도 대상. 상품 ID = 지갑 songOrderProductId 와 같은 규칙(listenProductId).
 *
 * 구매 열쇠 K 는 손님에게 가지 않는다(core listen-grant 머리말). 돈은 보내지 않는다(보내기·서명 명령 없음 — 시험이 본다).
 * 앱이 잠겨 있으면 Rust 가 열쇠 읽기를 거부한다 → 쉬고, 받은 요청은 남겨 둔다.
 */

export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
export type MineItem = { asset: string; title?: string; manifestCid: string };
export type ListenInboxItem = { id: string; from: string; p: string; pass: unknown; lp: string; at?: number };
export type ListenDeps = {
  invoke: Invoke;
  /** 이 컴퓨터 IPFS 에서 잠긴 파일 바이트. */
  fetch: (cid: string) => Promise<Uint8Array | null>;
  /** 듣기 사본(암호문)을 이 컴퓨터 IPFS 에 올리고 cid. 기본 = ipfs_add_file(pin). */
  upload?: (name: string, bytes: Uint8Array) => Promise<string>;
  /** 상품 열쇠. name = p.<상품 ID>(폰이 맡긴 상품) · s.<자산>(이 컴퓨터에서 올린 곡). 기본 = lock_secret_get(앱이 잠기면 거부). */
  productKey?: (productId: string, name: string) => Promise<Uint8Array | null>;
  /** 이 컴퓨터에서 올린 곡(판매 창구와 같은 목록 — 자산 · 매니페스트 cid). */
  mine?: () => MineItem[];
  /** 라비+ 이용권 발급 열쇠(시험만 바꾼다). 기본 = core RAVI_PLUS_PASS_ISSUERS. */
  issuers?: readonly string[];
  now?: () => number; rng?: Rng;
};

/** 화면 문구 한 곳(시험이 금지어를 찾는다). */
export const LISTEN_COPY_TEXT = {
  toggle: '라비+ 손님에게 하루짜리 듣기 사본 내주기',
  what: '라비+ 손님이 내 곡을 끝까지 들을 수 있게 그날만 쓰는 듣기 사본을 따로 잠가 내줘요. 손님은 저장할 수 없고 듣기만 해요. 날마다 새 열쇠로 바뀌고, 산 곡 열쇠는 주지 않아요. 화면 소리를 녹음하는 것까지는 막을 수 없어요.',
} as const;

const isLockErr = (e: unknown) => /잠겨|locked/i.test(String((e as Error)?.message ?? e));
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], h => parseInt(h, 16));
const HEX64 = /^[a-f0-9]{64}$/;

/**
 * 듣기 상품 ID(64자 16진) — 지갑 phone/web/song-deliver.ts songOrderProductId 와 **같은 규칙**(폰이 이 ID 로 듣기를 요청한다).
 * 64자 16진이면 그대로 · 상품 문서 곡(RVP1:<ID>)은 그 ID · 그 밖(이 컴퓨터에서 올린 곡의 자산 이름)은 sha256("rv-song-link:1\n"+자산).
 */
export function listenProductId(asset: string): string {
  if (HEX64.test(asset)) return asset;
  if (isProductAsset(asset) && HEX64.test(productIdOfAsset(asset))) return productIdOfAsset(asset);
  return sha256Hex(utf8(`rv-song-link:1\n${asset}`));
}
/** 듣기 사본을 만들 수 있는 곡 하나: 잠긴 파일 · 그 자산 이름 · 열쇠 이름. */
type ListenSource = { productId: string; asset: string; file: LockFile; keyName: string };

export function readListenInbox(raw: unknown): ListenInboxItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is ListenInboxItem => !!x && typeof x === 'object' && typeof x.id === 'string' && HEX64.test(x.from) && HEX64.test(x.p) && HEX64.test(x.lp));
}

export function listenEngine(d: ListenDeps) {
  const nowMs = () => d.now?.() ?? Date.now();
  const issuers = d.issuers ?? RAVI_PLUS_PASS_ISSUERS;
  const upload = d.upload ?? (async (name: string, bytes: Uint8Array) => {
    const r = await d.invoke<{ cid: string }>('ipfs_add_file', { file: { name, bytes: Array.from(bytes) } });
    if (!r?.cid) throw new Error('ipfs');
    return r.cid;
  });
  const productKey = d.productKey ?? (async (_productId: string, name: string) => {
    const r = await d.invoke<{ hex?: string | null }>('lock_secret_get', { name });
    return r?.hex ? unhex(r.hex) : null;
  });
  const copies = new Map<string, { copy: ListenCopy; key: Uint8Array }>();
  const building = new Map<string, Promise<boolean>>();
  const manifests = new Map<string, { cid: string; file: LockFile } | null>();
  let locked = false, running = false, again = false, preparing = false, made = 0;

  /** 듣기 사본을 만들 수 있는 곡 전부: 폰이 맡긴 상품 + 이 컴퓨터에서 올린 곡(매니페스트를 이 컴퓨터 IPFS 에서 읽어 확인). */
  async function sources(): Promise<Map<string, ListenSource>> {
    const out = new Map<string, ListenSource>();
    try {
      const ad = await d.invoke<{ products?: DeskProduct[] }>('auto_deliver_state');
      for (const p of readDeskProducts(Array.isArray(ad?.products) ? ad.products : []).values()) {
        const file = p.holder.lock?.files?.[0];
        if (file?.cid) out.set(p.productId, { productId: p.productId, asset: p.holder.asset, file, keyName: `p.${p.productId}` });
      }
    } catch (e) { if (isLockErr(e)) { locked = true; return out; } }
    for (const it of d.mine?.() ?? []) {
      if (!it || typeof it.asset !== 'string' || typeof it.manifestCid !== 'string' || isProductAsset(it.asset)) continue;
      let m = manifests.get(it.asset);
      if (m === undefined || m?.cid !== it.manifestCid) {
        const bytes = await d.fetch(it.manifestCid).catch(() => null);
        try { const file = bytes ? verifyManifest(bytes, { expectedAsset: it.asset }).manifest.lock?.files?.[0] : undefined; m = file?.cid ? { cid: it.manifestCid, file } : null; } catch { m = null; }
        if (bytes) manifests.set(it.asset, m);   // 못 읽었으면 다음에 다시
      }
      const id = listenProductId(it.asset);
      if (m && !out.has(id)) out.set(id, { productId: id, asset: it.asset, file: m.file, keyName: `s.${it.asset}` });
    }
    return out;
  }

  function dropOld(day: string) {
    for (const [id, c] of copies) if (c.copy.day !== day) { c.key.fill(0); copies.delete(id); }
  }
  function clearAll() { for (const c of copies.values()) c.key.fill(0); copies.clear(); }

  /** 그날 사본 하나(없을 때만 · 같은 곡을 두 곳에서 동시에 만들지 않는다). 실패하면 false — 손님에게는 'no-copy' 가 간다. */
  function ensureCopy(src: ListenSource, nowSec: number): Promise<boolean> {
    const have = copies.get(src.productId);
    if (have && have.copy.day === listenDay(nowSec)) return Promise.resolve(true);
    const run = building.get(src.productId);
    if (run) return run;
    const p = buildCopy(src, nowSec).finally(() => building.delete(src.productId));
    building.set(src.productId, p);
    return p;
  }
  async function buildCopy(src: ListenSource, nowSec: number): Promise<boolean> {
    const { productId: id, file } = src;
    let key: Uint8Array | null;
    try { key = await productKey(id, src.keyName); } catch (e) { if (isLockErr(e)) locked = true; return false; }
    if (!key) return false;
    let plain: Uint8Array | null = null;
    try {
      const cipher = await d.fetch(file.cid).catch(() => null);
      if (!cipher || cipher.length !== lockCipherSize(file.plainSize)) return false;
      plain = await decryptToMemory({ key, asset: src.asset, file, read: async (o, n) => cipher.slice(o, o + n) });
      const sealed = sealListenCopy({ productId: id, nowSec, plain, rng: d.rng });
      const cid = await upload(`listen-${id.slice(0, 16)}-${sealed.copy.day}.bin`, sealed.cipher);
      copies.get(id)?.key.fill(0);
      copies.set(id, { copy: { ...sealed.copy, file: { ...sealed.copy.file, cid } }, key: sealed.key });
      made++;
      return true;
    } catch { return false; }
    finally { key.fill(0); plain?.fill(0); }
  }

  /** 켜져 있으면 오늘 사본을 미리 만든다(답할 때 기다리지 않게). 겹쳐 돌지 않는다. 만든 수. */
  async function prepare(): Promise<number> {
    if (preparing) return 0;
    preparing = true;
    try {
      let st: { on?: boolean };
      try { st = await d.invoke('listen_state'); } catch (e) { locked = isLockErr(e); return 0; }
      if (!st?.on) { clearAll(); return 0; }
      const nowSec = Math.floor(nowMs() / 1000);
      dropOld(listenDay(nowSec));
      const before = made;
      for (const src of (await sources()).values()) { await ensureCopy(src, nowSec); if (locked) break; }
      return made - before;
    } finally { preparing = false; }
  }

  /** 듣기 단계 한 바퀴. 겹쳐 돌지 않는다 — 도는 중에 다시 부르면 끝난 뒤 한 번 더 돈다(실시간으로 온 요청을 60초 기다리게 하지 않게). */
  async function tick(): Promise<{ ran: boolean; published: number }> {
    if (running) { again = true; return { ran: false, published: 0 }; }
    running = true;
    let total = 0, ran = false;
    try {
      do {
        again = false;
        const r = await once();
        ran ||= r.ran; total += r.published;
      } while (again && !locked);
      return { ran, published: total };
    } finally { running = false; }
  }
  async function once(): Promise<{ ran: boolean; published: number }> {
    let st: { on?: boolean; inbox?: unknown };
    try { st = await d.invoke('listen_state'); } catch (e) { locked = isLockErr(e); return { ran: false, published: 0 }; }
    if (!st?.on) { clearAll(); return { ran: false, published: 0 }; }
    locked = false;
    const nowSec = Math.floor(nowMs() / 1000);
    dropOld(listenDay(nowSec));
    const inbox = readListenInbox(st.inbox);
    if (!inbox.length) return { ran: true, published: 0 };
    // 미리 만든 사본이 있는 요청은 곡 목록을 다시 읽지 않는다(답하기 = 판단 + 올리기 한 번).
    let srcs: Map<string, ListenSource> | null = null;
    const done: string[] = [];
    let published = 0;
    for (const it of inbox) {
      const req: ListenRequest = { from: it.from, productId: it.p, pass: it.pass, lockPub: it.lp, wrapId: it.id };
      // 이용권이 맞고 내 곡일 때만 사본을 만든다(아니면 만들지 않고 곧바로 거절 상태).
      const pass = checkRaviPlusPass(req.pass, { issuers, listener: req.from, nowSec });
      const ready = copies.get(req.productId)?.copy.day === listenDay(nowSec);
      if (pass && !ready) {
        srcs ??= await sources();
        const src = srcs.get(req.productId);
        if (src) await ensureCopy(src, nowSec);
      }
      if (locked) break;
      const decision = decideListen({ req, issuers, copies, nowSec, rng: d.rng });
      const s = decision.status, exp = s.s === 'listen' ? s.exp : s.at + 3600;
      try {
        await d.invoke('listen_status_publish', { buyer: req.from, productId: req.productId, lockPub: req.lockPub, json: canonicalJson(s), at: s.at, exp });
        published++; done.push(it.id);
      } catch (e) { if (isLockErr(e)) { locked = true; break; } /* 릴레이 실패 — 다음 바퀴에 다시 */ }
    }
    if (done.length) await d.invoke('listen_inbox_drop', { ids: done }).catch(() => undefined);
    return { ran: true, published };
  }
  return {
    tick,
    prepare,
    /** 판매자 게이트웨이가 내줄 오늘 사본 암호문 cid. */
    cids: (): string[] => [...copies.values()].map(c => c.copy.file.cid).filter(Boolean),
    status: () => ({ locked, copies: copies.size, made }),
    stop: clearAll,
  };
}
export type ListenEngine = ReturnType<typeof listenEngine>;

/** 판매 창구 카드 안 스위치 하나(id ls-on). */
export function wireListen(deps: ListenDeps & { listen?: (event: string, cb: () => void) => Promise<unknown>; doc?: Document }) {
  const doc = deps.doc ?? document;
  const engine = listenEngine(deps);
  const sw = doc.getElementById('ls-on') as HTMLInputElement | null;
  const paint = async () => { try { const st = await deps.invoke<{ on?: boolean }>('listen_state'); if (sw) sw.checked = !!st?.on; } catch { /* 잠김 */ } };
  if (sw) sw.onchange = async () => {
    const want = sw.checked;
    try { sw.checked = !!(await deps.invoke<boolean>('listen_set', { on: want })); } catch { sw.checked = !want; }
    if (!sw.checked) engine.stop(); else warm();
  };
  const run = async () => { await engine.tick().catch(() => undefined); };
  const warm = () => { void engine.prepare().catch(() => undefined); };
  // 실시간 요청(listen-tick) = 듣기 단계만 · 60초 깨우기 = 듣기 단계 + 미리 만들기.
  void deps.listen?.('listen-tick', () => { void run(); });
  void deps.listen?.('auto-deliver-tick', () => { void run().then(warm); });
  const timer = setInterval(() => { void run().then(warm); }, 60_000);
  // UTC 자정 직후(날 사본이 바뀌는 때) 새 사본을 미리.
  let midnight: ReturnType<typeof setTimeout> | undefined;
  const atMidnight = () => { const ms = 86_400_000 - (Date.now() % 86_400_000) + 5_000; midnight = setTimeout(() => { warm(); atMidnight(); }, ms); };
  atMidnight();
  void paint().then(warm);
  return { engine, refresh: run, stop: () => { clearInterval(timer); if (midnight) clearTimeout(midnight); engine.stop(); } };
}
