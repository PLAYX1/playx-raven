import {
  RAVI_PLUS_PASS_ISSUERS, checkRaviPlusPass, decideListen, listenDay, sealListenCopy, type ListenCopy, type ListenRequest,
} from '../core/media/listen-grant';
import { canonicalJson } from '../core/creator/bytes';
import { decryptToMemory, type Rng } from '../core/creator/lock';
import { lockCipherSize } from '../core/creator/manifest';
import { readDeskProducts, type DeskProduct } from '../core/creator/auto-deliver-product';
import type { VerifiedProductLock } from '../core/creator/product-lock';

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
 * 구매 열쇠 K 는 손님에게 가지 않는다(core listen-grant 머리말). 돈은 보내지 않는다(보내기·서명 명령 없음 — 시험이 본다).
 * 앱이 잠겨 있으면 Rust 가 열쇠 읽기를 거부한다 → 쉬고, 받은 요청은 남겨 둔다.
 */

export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
export type ListenInboxItem = { id: string; from: string; p: string; pass: unknown; lp: string; at?: number };
export type ListenDeps = {
  invoke: Invoke;
  /** 이 컴퓨터 IPFS 에서 잠긴 파일 바이트. */
  fetch: (cid: string) => Promise<Uint8Array | null>;
  /** 듣기 사본(암호문)을 이 컴퓨터 IPFS 에 올리고 cid. 기본 = ipfs_add_file(pin). */
  upload?: (name: string, bytes: Uint8Array) => Promise<string>;
  /** 상품 열쇠. 기본 = lock_secret_get p.<상품 ID>(앱이 잠기면 거부). */
  productKey?: (productId: string) => Promise<Uint8Array | null>;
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
  const productKey = d.productKey ?? (async (productId: string) => {
    const r = await d.invoke<{ hex?: string | null }>('lock_secret_get', { name: `p.${productId}` });
    return r?.hex ? unhex(r.hex) : null;
  });
  const copies = new Map<string, { copy: ListenCopy; key: Uint8Array }>();
  let locked = false, running = false, made = 0;

  function dropOld(day: string) {
    for (const [id, c] of copies) if (c.copy.day !== day) { c.key.fill(0); copies.delete(id); }
  }
  function clearAll() { for (const c of copies.values()) c.key.fill(0); copies.clear(); }

  /** 그날 사본 하나(없을 때만). 실패하면 null — 손님에게는 'no-copy' 가 간다. */
  async function ensureCopy(product: VerifiedProductLock, nowSec: number): Promise<boolean> {
    const id = product.productId, have = copies.get(id);
    if (have && have.copy.day === listenDay(nowSec)) return true;
    const file = product.holder.lock?.files?.[0];
    if (!file?.cid) return false;
    let key: Uint8Array | null;
    try { key = await productKey(id); } catch (e) { if (isLockErr(e)) locked = true; return false; }
    if (!key) return false;
    let plain: Uint8Array | null = null;
    try {
      const cipher = await d.fetch(file.cid).catch(() => null);
      if (!cipher || cipher.length !== lockCipherSize(file.plainSize)) return false;
      plain = await decryptToMemory({ key, asset: product.holder.asset, file, read: async (o, n) => cipher.slice(o, o + n) });
      const sealed = sealListenCopy({ productId: id, nowSec, plain, rng: d.rng });
      const cid = await upload(`listen-${id.slice(0, 16)}-${sealed.copy.day}.bin`, sealed.cipher);
      copies.get(id)?.key.fill(0);
      copies.set(id, { copy: { ...sealed.copy, file: { ...sealed.copy.file, cid } }, key: sealed.key });
      made++;
      return true;
    } catch { return false; }
    finally { key.fill(0); plain?.fill(0); }
  }

  /** 한 바퀴. 겹쳐 돌지 않는다. 돌려주는 값 = 이번에 올린 상태 수. */
  async function tick(): Promise<{ ran: boolean; published: number }> {
    if (running) return { ran: false, published: 0 };
    running = true;
    try {
      let st: { on?: boolean; inbox?: unknown };
      try { st = await d.invoke('listen_state'); } catch (e) { locked = isLockErr(e); return { ran: false, published: 0 }; }
      if (!st?.on) { clearAll(); return { ran: false, published: 0 }; }
      locked = false;
      const nowSec = Math.floor(nowMs() / 1000);
      dropOld(listenDay(nowSec));
      const inbox = readListenInbox(st.inbox);
      if (!inbox.length) return { ran: true, published: 0 };
      let products = new Map<string, VerifiedProductLock>();
      try {
        const ad = await d.invoke<{ products?: DeskProduct[] }>('auto_deliver_state');
        products = readDeskProducts(Array.isArray(ad?.products) ? ad.products : []);
      } catch (e) { if (isLockErr(e)) { locked = true; return { ran: false, published: 0 }; } }
      const done: string[] = [];
      let published = 0;
      for (const it of inbox) {
        const req: ListenRequest = { from: it.from, productId: it.p, pass: it.pass, lockPub: it.lp, wrapId: it.id };
        // 이용권이 맞고 내 상품일 때만 사본을 만든다(아니면 만들지 않고 곧바로 거절 상태).
        const pass = checkRaviPlusPass(req.pass, { issuers, listener: req.from, nowSec });
        const product = products.get(req.productId);
        if (pass && product) await ensureCopy(product, nowSec);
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
    } finally { running = false; }
  }
  return {
    tick,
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
    if (!sw.checked) engine.stop();
  };
  const run = async () => { await engine.tick().catch(() => undefined); };
  void deps.listen?.('auto-deliver-tick', () => { void run(); });
  const timer = setInterval(() => { void run(); }, 60_000);
  void paint();
  return { engine, refresh: run, stop: () => { clearInterval(timer); engine.stop(); } };
}
