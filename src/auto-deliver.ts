import { decodeLockRequest, processLockRequest, type LockTx, type Rng } from '../core/creator/lock';
import { DESK_QUEUE_EVENT, withDeskQueue } from './desk-queue-lock';
import { applyProbe, deskProductIds, enqueueKeeping, manualSummary, orderProduct, probeProductOrder, type ProductOf, PROBE_PER_TICK, PROBE_RECHECK, withMissClock } from './desk-probe';
import { decodeProductLockRequest } from '../core/creator/product-lock';
import { lockCipherSize, verifyManifest, type CreatorManifest } from '../core/creator/manifest';
import { OPEN_MARKET_GAME_INDEX } from '../core/creator/open-market';
import {
  applyAutoStep, autoReasonText, autoSoldIds, autoSummary, autoSummaryLine, deliveryConfirmations, dueAutoOrders, enqueueAutoRequest,
  ledgerOfQueue, ownerFeeAtoms, pruneAutoQueue, readAutoQueue, type AutoOrder, type AutoQueue, type AutoStep, type AutoSummary,
} from '../core/creator/auto-deliver';
import { manifestSalePayment } from '../core/creator/auto-deliver-goods';
import { isProductAsset, judgeProductAuto, productIdOfAsset, readDeskProducts, type DeskProduct } from '../core/creator/auto-deliver-product';
import type { VerifiedProductLock } from '../core/creator/product-lock';

/*
 * 「자고 있어도 팔기」 — 판매자 컴퓨터 판매 창구의 화면 쪽 엔진(12-05 페이블 판정 3번).
 *
 * 하는 일(켜져 있을 때 60초마다 · Rust auto_deliver.rs 가 깨운다):
 *   ① 판매자 문(POST /lock/request)으로 들어온 열람 요청 → 대기열(저장 · 다시 켜도 이어서)
 *   ② 볼 차례인 주문마다: 내 상품인가 → 상품 정보(IPFS) → 이 컴퓨터의 상품 열쇠 → 결제 거래(노드) →
 *      lock.ts processLockRequest(서명 · 결제한 주소 · 판매자 몫 + 이용료 1% 출력 · 확인 수 1/6 · 장부 한도) → 열쇠 글
 *   ③ 열쇠 글은 대기열에 **한 번만** 적는다 → 문(GET /lock/grant/…)이 구매자에게 준다. 두 번 만들지 않는다.
 *   ④ 「팔렸어요」 요약을 연결한 폰에 보낸다(숫자만 · 바뀌면 2분 뒤 · 아니면 30분마다 「살아 있음」).
 *
 * 돈은 보내지 않는다(이 파일에 보내기·서명 명령이 없다 — 시험이 본다). 상품 열쇠는 열쇠 글을 만드는 동안만 메모리에 두고 0 으로 지운다.
 * 앱이 잠겨 있으면(대기화면·매장용) Rust 가 열쇠 읽기를 거부한다 → 쉬는 중으로 적고, 받은 요청은 쌓아 뒀다가 잠금을 풀면 이어서 전달한다.
 * 🔴 암호 조합(RV-LOCK v1)은 독립 검수 전이다 — 화면에도 그렇게 적는다(AUTO_COPY.review).
 */

export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
export type MineItem = { asset: string; title: string; manifestCid: string };
export type InboxItem = { id: string; text: string; at: number };
export type AutoStore = {
  /** products = 폰이 맡긴 상품 문서 글(12-06 · wallet-link 'pkey'). 옛 저장소는 없을 수 있다. */
  load(): Promise<{ on: boolean; queue: string | null; inbox: InboxItem[]; products?: DeskProduct[]; handedMine?: MineItem[] }>;
  save(queue: AutoQueue): Promise<void>;
  drop(ids: string[]): Promise<void>;
  note(line: Record<string, unknown>): Promise<void>;
  notify(summary: AutoSummary & { checked: number; ids?: [string, string][] }): Promise<number>;
};
export type AutoDeps = {
  invoke: Invoke;
  /** 상품 정보(매니페스트) 바이트 — 이 컴퓨터 IPFS. */
  fetch: (cid: string) => Promise<Uint8Array | null>;
  mine: () => MineItem[];
  /** 함께 보관하는 남의·내 다른 컴퓨터 암호문 CID(켰을 때만 · 상한 안). 없으면 내 것만. */
  keeping?: () => Promise<string[]>;
  /** 12-06 라비+ 듣기: 그날 듣기 사본 암호문 cid(listen-grant 엔진 · 메모리) — 같은 게이트웨이로 내준다. */
  extraServe?: () => string[];
  verifiedIndex?: (asset: string) => number | null;
  /** 결제 거래 읽기. 기본 = lock_tx_info(Rust). null = 못 찾음. */
  txInfo?: (txid: string) => Promise<LockTx | null>;
  /** 상품 열쇠 읽기. 기본 = lock_secret_get(Rust · 앱이 잠겨 있으면 거부). */
  productKey?: (asset: string) => Promise<Uint8Array | null>;
  store?: AutoStore;
  now?: () => number; rng?: Rng;
  /** 12-14 6차(아스트라 P2): 대기열이 바뀌면(저장 뒤) 부른다 — 열린 곡 팔기 요청함이 묻지 않고 다시 그린다. */
  onQueueChange?: () => void;
  /** 시험 전용(regtest): 이용료 출력 스크립트. 운영은 core 고정 주소. */
  feeScriptHex?: string;
};

/** 화면 문구 한 곳(시험이 금지어를 찾는다). 「스트리밍」「24시간 자동」 같은 말은 쓰지 않는다. */
export const AUTO_COPY = {
  title: '자고 있어도 팔기',
  what: '켜 두면 이 컴퓨터가 결제를 확인하고 구매자에게 열람 키를 저절로 보내요. 돈은 구매자 → 내 지갑으로 곧장 오고, 이 컴퓨터는 돈을 보내지 않아요.',
  rules: '10,000 RVN 이하는 1확인, 그보다 크면 6확인 뒤에 보내요. 이용료(1%) 출력이 함께 있는 결제(레이븐볼트 지갑 결제)만 저절로 보내요.',
  needOn: '이 컴퓨터가 켜져 있고 레이븐볼트가 열려 있어야 해요(창은 닫아도 돼요). 컴퓨터가 꺼져 있으면 구매자는 켤 때까지 기다려요. 켜 둔 동안은 컴퓨터가 잠들지 않게 붙잡아요(화면은 꺼져도 돼요).',
  locked: '앱이 잠겨 있어(대기화면·매장용) 파일 보내기가 쉬는 중이에요. 받은 요청은 모아 뒀다가 잠금을 풀면 이어서 보내요.',
  review: '암호 조합(RV-LOCK v1): 독립 검수 전',
  limits: '열쇠를 받은 사람이 파일을 남에게 주는 것은 기술로 막을 수 없어요. 한 번 보낸 열쇠는 거둘 수 없어요.',
  login: '컴퓨터를 켜면 레이븐볼트도 켜기',
  off: '파일 보내기 꺼짐',
  relay: '인터넷 손님과는 공개 릴레이로만 주고받아요 — 이 컴퓨터는 바깥에서 들어오는 문을 열지 않아요. 곡 링크로 산 결제는 곡마다 다른 받는 주소로 알아보고, 폰에서 올린 곡은 폰이 맡기면 함께 팔아요.',
} as const;

export type AutoStatus = {
  on: boolean; locked: boolean; lastCheck: number; waiting: number; summary: AutoSummary;
  recent: Array<{ at: number; title: string; state: AutoOrder['state']; reason: string }>;
};

const minutesAgo = (ms: number) => Math.max(0, Math.round(ms / 60_000));
/** 「파일 보내기 켜짐 · 마지막 확인 1분 전」 */
/** 사전 틀 + 값(번역은 i18n tf 가 한다 — 값이 섞인 문장도 네 나라 말로). */
export function statusParts(s: Pick<AutoStatus, 'on' | 'locked' | 'lastCheck'>, now: number): [string, ...number[]] {
  if (!s.on) return [AUTO_COPY.off];
  if (s.locked) return ['파일 보내기 쉬는 중(앱 잠김)'];
  if (!s.lastCheck) return ['파일 보내기 켜짐 · 아직 확인 전'];
  const m = minutesAgo(now - s.lastCheck);
  return m < 1 ? ['파일 보내기 켜짐 · 마지막 확인 방금'] : m < 60 ? ['파일 보내기 켜짐 · 마지막 확인 {0}분 전', m] : ['파일 보내기 켜짐 · 마지막 확인 {0}시간 전', Math.round(m / 60)];
}
export function statusLine(s: Pick<AutoStatus, 'on' | 'locked' | 'lastCheck'>, now: number): string {
  const [k, ...v] = statusParts(s, now);
  return k.replace(/\{(\d+)\}/g, (_, i) => String(v[Number(i)]));
}

const isLockErr = (e: unknown) => /잠겨|locked/i.test(String((e as Error)?.message ?? e));
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], h => parseInt(h, 16));

export function invokeStore(invoke: Invoke): AutoStore {
  return {
    async load() {
      const r = await invoke<{ on?: boolean; queue?: string | null; inbox?: InboxItem[]; products?: DeskProduct[]; handedMine?: MineItem[] }>('auto_deliver_state');
      return { on: !!r?.on, queue: typeof r?.queue === 'string' ? r.queue : null, inbox: Array.isArray(r?.inbox) ? r.inbox : [], products: Array.isArray(r?.products) ? r.products : [],
        handedMine: Array.isArray(r?.handedMine) ? r.handedMine.filter(m => m && typeof m.asset === 'string' && typeof m.manifestCid === 'string').map(m => ({ asset: m.asset, title: String(m.title ?? ''), manifestCid: m.manifestCid })) : [] };
    },
    async save(q) { await invoke('auto_deliver_store', { queue: JSON.stringify(q) }); },
    async drop(ids) { if (ids.length) await invoke('auto_deliver_inbox_drop', { ids }); },
    async note(line) { await invoke('auto_deliver_note', { line }).catch(() => undefined); },
    async notify(summary) { return (await invoke<number>('auto_deliver_notify', { summary }).catch(() => 0)) ?? 0; },
  };
}

/** 노드 답(lock_tx_info)을 core LockTx 로. null = 다 따라잡은 노드가 「그런 거래가 없다」고 답함. 그 밖의 실패(꺼짐·따라잡는 중·읽기 오류)는 던진다 — 거래 없음과 다르다. */
export function invokeTxInfo(invoke: Invoke) {
  return async (txid: string): Promise<LockTx | null> => {
    const r = await invoke<{ txid: string; confirmations: number; blockHeight: number | null; inputAddresses: string[]; outputs: Array<{ atoms: string; scriptHex: string }> } | null>('lock_tx_info', { txid });
    if (r === null) return null;
    if (r?.txid !== txid) throw new Error('거래를 읽지 못했어요.');
    return { txid, confirmations: Number(r.confirmations) || 0, blockHeight: r.blockHeight ?? null, inputAddresses: r.inputAddresses ?? [], outputs: r.outputs ?? [] };
  };
}

export const SUMMARY_WINDOW_MS = 86_400_000;
export const NOTIFY_MIN_GAP_MS = 2 * 60_000;

export const NOTIFY_HEARTBEAT_MS = 30 * 60_000;

export function autoDeliverEngine(d: AutoDeps) {
  const now = () => d.now?.() ?? Date.now();
  const store = d.store ?? invokeStore(d.invoke);
  const txInfo = d.txInfo ?? invokeTxInfo(d.invoke);
  const productKey = d.productKey ?? (async (asset: string) => {
    // 매니페스트 곡 = s.<자산> · 폰이 맡긴 상품 문서 곡 = p.<상품 ID>(Rust auto_deliver::accept_product 가 둔 것)
    const r = await d.invoke<{ hex?: string | null }>('lock_secret_get', { name: isProductAsset(asset) ? `p.${productIdOfAsset(asset)}` : `s.${asset}` });
    return r?.hex ? unhex(r.hex) : null;
  });
  let running = false;
  let locked = false;
  let last: { sig: string; at: number } = { sig: '', at: 0 };
  // 12-06 잠긴 파일 보관·내주기: 내 곡·상품 암호문 CID(+ 함께 보관 목록)를 이 컴퓨터 IPFS 에 붙잡고 판매자 게이트웨이로 내준다.
  let served = { sig: '', at: 0 };
  async function serveFiles(): Promise<void> {
    const cids = new Set<string>(), sized = new Map<string, number>();
    for (const it of d.mine()) { const m = await manifestOf(it); for (const f of m?.lock?.files ?? []) if (f.cid) { cids.add(f.cid); sized.set(f.cid, lockCipherSize(f.plainSize)); } }
    for (const p of products.values()) for (const f of p.holder.lock?.files ?? []) if (f.cid) { cids.add(f.cid); sized.set(f.cid, lockCipherSize(f.plainSize)); }
    // 보관 컴퓨터 지정이 있으면(폰이 서명해 보낸 것) 지정 글·꾸러미를 올린다 — 러스트가 바뀌었을 때만 올린다.
    try { await d.invoke('keeper_designation_publish', { files: [...sized].map(([cid, size]) => ({ cid, size })), mine: d.mine() }); } catch { /* 다음 바퀴 */ }
    for (const c of (await d.keeping?.()) ?? []) cids.add(c);
    for (const c of d.extraServe?.() ?? []) cids.add(c);
    const list = [...cids].sort(), sig = list.join(',');
    if (sig === served.sig && now() - served.at < 30 * 60_000) return;
    try { await d.invoke('auto_deliver_serve', { cids: list }); served = { sig, at: now() }; } catch { /* 다음 바퀴 */ }
  }
  let view: AutoStatus = { on: false, locked: false, lastCheck: 0, waiting: 0, summary: autoSummary(readAutoQueue(null), 0), recent: [] };

  const manifests = new Map<string, CreatorManifest>();
  async function manifestOf(item: MineItem): Promise<CreatorManifest | null> {
    const c = manifests.get(item.asset); if (c) return c;
    const bytes = await d.fetch(item.manifestCid).catch(() => null);
    if (!bytes) return null;
    try { const m = verifyManifest(bytes, { expectedAsset: item.asset }).manifest; manifests.set(item.asset, m); return m; } catch { return null; }
  }

  /** 이 곡의 받는 주소를 내 다른 곡이 쓰지 않나(못 읽은 곡이 있으면 false — 안전한 쪽). */
  async function payToUnique(m: CreatorManifest): Promise<boolean> {
    let same = 0;
    for (const it of allMine()) {
      const other = await manifestOf(it);
      if (!other) return false;
      if (other.creator.receivingAddress === m.creator.receivingAddress) same++;
    }
    return same === 1;
  }
  let products = new Map<string, VerifiedProductLock>();
  /** 주문이 가리키는 판의 문서(내린 상품·고친 상품도 산 때의 문서로 판정한다). */
  let productOf: ProductOf = () => undefined;
  // 12-06 「보관 + 자동 전달」로 건네받은 다른 내 컴퓨터의 곡(같은 지갑 · 같은 창구 열쇠) — 판정에만 더한다(내주는 파일 목록에는 넣지 않는다).
  let handed: MineItem[] = [];
  const allMine = (): MineItem[] => [...d.mine(), ...handed.filter(h => !d.mine().some(m => m.asset === h.asset))];
  /** 폰이 맡긴 상품 문서 곡(RVPQ1): 서명된 상품 문서 · 이용료 1% · 확인 수 1/6(core judgeProductAuto). */
  async function judgeProduct(o: AutoOrder, q: AutoQueue): Promise<AutoStep> {
    const product = productOf(o.request);
    if (!product) return { kind: 'refuse', code: 'not-mine' };
    let key: Uint8Array | null;
    try { key = await productKey(o.asset); } catch (e) { if (isLockErr(e)) { locked = true; return { kind: 'fault', code: 'app-locked' }; } return { kind: 'fault', code: 'key-read' }; }
    if (!key) return { kind: 'seller-fix', code: 'key-missing' };
    try {
      let tx: LockTx | null;
      try { tx = await txInfo(o.txid); } catch (e) { if (isLockErr(e)) { locked = true; return { kind: 'fault', code: 'app-locked' }; } return { kind: 'fault', code: 'node' }; }
      return judgeProductAuto({ order: o, product, key, tx, ledger: ledgerOfQueue(q), now: Math.floor(now() / 1000), rng: d.rng });
    } finally { key.fill(0); }
  }
  /** 한 주문을 한 번 본다(열쇠는 여기서만 꺼내고 끝나면 지운다). */
  async function judge(o: AutoOrder, q: AutoQueue): Promise<AutoStep> {
    if (isProductAsset(o.asset)) return judgeProduct(o, q);
    const item = allMine().find(m => m.asset === o.asset);
    if (!item) return { kind: 'refuse', code: 'not-mine' };
    const m = await manifestOf(item);
    if (!m) return { kind: 'fault', code: 'manifest' };
    if (!m.lock) return { kind: 'refuse', code: 'no-lock' };
    if (!m.price) return { kind: 'refuse', code: 'no-price' };
    let key: Uint8Array | null;
    try { key = await productKey(o.asset); } catch (e) { if (isLockErr(e)) { locked = true; return { kind: 'fault', code: 'app-locked' }; } return { kind: 'fault', code: 'key-read' }; }
    if (!key) return { kind: 'seller-fix', code: 'key-missing' };
    try {
      let tx: LockTx | null;
      try { tx = await txInfo(o.txid); } catch (e) { if (isLockErr(e)) { locked = true; return { kind: 'fault', code: 'app-locked' }; } return { kind: 'fault', code: 'node' }; }
      const vi = d.verifiedIndex?.(o.asset);
      const idx = [OPEN_MARKET_GAME_INDEX, ...(vi != null ? [vi] : [])];
      const need = deliveryConfirmations(m.price.atoms);
      const verdict = processLockRequest({ requestText: o.request, manifest: m, key, tx, ledger: ledgerOfQueue(q), now: Math.floor(now() / 1000), minConfirmations: need, rng: d.rng,
        // 12-06 X 판매 /m/: 물건 결제 QR(곡 받는 주소 값−1% · 운영자 1%)도 결제로 본다 — 받는 주소가 내 곡 중 이 곡 하나뿐일 때만.
        verifyPayment: manifestSalePayment({ manifest: m, gameIndexes: idx, feeScriptHex: d.feeScriptHex, goodsOk: await payToUnique(m) }) });
      const fee = ownerFeeAtoms(m.price.atoms);
      return { kind: 'judged', verdict, need, tx, meta: { title: item.title, priceAtoms: m.price.atoms, sellerAtoms: String(BigInt(m.price.atoms) - fee) } };
    } finally { key.fill(0); }
  }

  function paint(q: AutoQueue, on: boolean) {
    const t = now();
    const recent = [...q.orders].sort((a, b) => (b.deliveredAt ?? b.received) - (a.deliveredAt ?? a.received)).slice(0, 8)
      .map(o => ({ at: o.deliveredAt ?? o.received, title: o.title ?? o.asset, state: o.state, reason: o.state === 'delivered' ? '열쇠 보냄' : autoReasonText(o.code) }));
    view = { on, locked, lastCheck: q.lastCheck, waiting: q.orders.filter(o => o.state === 'waiting').length, summary: autoSummary(q, t - SUMMARY_WINDOW_MS), recent };
  }

  /**
   * 폰 「팔렸어요」 요약. 12-14 6차(페이블 P1): 본문 모양은 예전 그대로(since·sold·delivered·waiting·problems·sellerAtoms·checked·ids) —
   * 옛 폰은 모르는 칸이 있으면 본문 전체를 버린다(core wallet-link soldShapeOk). 결제 확인 전 요청 수는 보내지 않는다(폰 후속 작업).
   * 숫자: 결제가 확인된 것만 팔림 — 열쇠 없이 확인된 paid 도 켜짐·꺼짐 상관없이 같은 식으로 센다(모드를 바꿔도 1→0→1 로 흔들리지 않는다).
   */
  async function maybeNotify(q: AutoQueue) {
    const t = now();
    const m = manualSummary(q, t - SUMMARY_WINDOW_MS, new Set());
    const s: AutoSummary = { since: m.since, sold: m.sold, delivered: m.delivered, waiting: m.waiting, problems: m.problems, sellerAtoms: m.sellerAtoms };
    const sig = [s.sold, s.delivered, s.waiting, s.problems, s.sellerAtoms].join('|');
    const changed = sig !== last.sig;
    if ((changed && t - last.at >= NOTIFY_MIN_GAP_MS) || t - last.at >= NOTIFY_HEARTBEAT_MS) {
      await store.notify({ ...s, checked: q.lastCheck, ids: autoSoldIds(q, t - SUMMARY_WINDOW_MS) }).catch(() => 0);
      last = { sig, at: t };
    }
  }

  /**
   * 12-14 4·5차: 자동 보내기 꺼짐 + 내 곡 — 받은 요청을 같은 대기열로 옮기고(내 곡만 · 가득이면 쓰레기부터 빼고 · 그래도 가득이면 받은 함에 둔다),
   * 열쇠 없이 가볍게 본다(desk-probe). 열쇠 글은 만들지 않는다. 기다리는 것이 있으면 바퀴마다 알림을 본다(같은 2분 간격 · 줄어들어도 알림).
   */
  async function manualTick(inbox: InboxItem[], q0: AutoQueue, desk: ReadonlySet<string>): Promise<{ ran: boolean; delivered: number; refused: number; waiting: number }> {
    let q = q0, dirty = false;
    const moved: string[] = [];
    for (const it of inbox) {
      const pd = decodeProductLockRequest(String(it.text ?? ''));
      // 12-14 7차(페이블 P1): 꺼져 있을 때 Rust 문은 내 곡(desk) 상품 요청만 받는다(나머지는 503 off) — 켜져 있을 때 들어와 남은 것은 켜지면 본다.
      if (!pd) { if (!decodeLockRequest(it.text)) moved.push(it.id); continue; }
      if (!products.has(pd.productId)) {                                                 // 이 컴퓨터 상품이 아님 → 못 줌으로 적고 받은 함에서 뺀다
        const r = enqueueAutoRequest(q, it.text, now());
        if (r.id) q = applyAutoStep(r.queue, r.id, { kind: 'refuse', code: 'not-mine' }, now());
        moved.push(it.id); dirty = true; continue;
      }
      if (!desk.has(pd.productId)) continue;                                             // 폰이 맡긴 상품은 켜지면 본다
      const next = enqueueKeeping(q, it.text, products, desk, now(), productOf);
      if (next) { q = next; moved.push(it.id); dirty = true; }                           // 가득이면 받은 함에 남긴다(잃지 않는다)
    }
    // 열쇠 없이 보기(한 바퀴 최대 PROBE_PER_TICK) — 쓰레기는 빠지고 진짜 결제는 「결제 확인됨」.
    let probes = 0;
    // 12-14 6차(아스트라 P2): 가장 오래 안 본 주문부터(nextAt 순) — 확인 수를 기다리는 주문 20건이 새 결제를 굶기지 않는다.
    // 12-14 7차(아스트라 P2): 새 주문 몫과 다시 보기 몫을 나눈다 — 새 요청이 몰려도 이미 결제가 보인 주문을 다시 볼 자리(PROBE_RECHECK)가 남는다.
    const due = dueAutoOrders(q, now()).filter(o => isProductAsset(o.asset) && desk.has(productIdOfAsset(o.asset)))
      .sort((a, b) => a.nextAt - b.nextAt || a.received - b.received);
    const fresh = due.filter(o => !o.code), seen = due.filter(o => o.code);
    const first = [...fresh.slice(0, PROBE_PER_TICK - PROBE_RECHECK), ...seen.slice(0, PROBE_RECHECK)];
    const plan = [...first, ...due.filter(o => !first.includes(o))].slice(0, PROBE_PER_TICK);
    for (const o of plan) {
      if (probes >= PROBE_PER_TICK) break;
      if (!isProductAsset(o.asset) || !desk.has(productIdOfAsset(o.asset))) continue;
      const product = productOf(o.request);
      if (!product) continue;
      probes++;
      let tx: LockTx | null = null, nodeErr = false;
      try { tx = await txInfo(o.txid); } catch (e) { if (isLockErr(e)) { locked = true; break; } nodeErr = true; }
      q = applyProbe(q, o.id, probeProductOrder(o, product, tx, ledgerOfQueue(q), Math.floor(now() / 1000), nodeErr), now());
      dirty = true;
    }
    if (dirty) {
      // 12-14 7차(페이블 P2): 기다리던 주문이 기한을 넘겨(거래가 끝내 안 보임) 「못 줌」이 되면 기록에 한 줄씩.
      const was = new Set(q0.orders.filter(o => o.state === 'waiting').map(o => o.id));
      for (const o of q.orders) if (was.has(o.id) && o.state === 'refused' && o.code === 'tx-missing') await store.note({ kind: 'expired', order: o.id.slice(0, 16), asset: o.asset, code: 'tx-missing' });
      q = pruneAutoQueue(q); await store.save(q); d.onQueueChange?.();
    }
    if (moved.length) await store.drop(moved);
    paint(q, false);
    // 12-14 7차(아스트라 P2): 바퀴마다 본다 — 2분 간격 안에 바뀐 것(예: 손으로 보낸 뒤 팔림 1)도 간격이 지나면 다음 바퀴에 보낸다.
    await maybeNotify(q);
    return { ran: false, delivered: 0, refused: 0, waiting: view.waiting };
  }

  /** 한 바퀴. 겹쳐 돌지 않는다. 오류는 다음 바퀴가 다시 본다(주문마다 저장하므로 중간에 꺼져도 이어서). */
  async function tick(): Promise<{ ran: boolean; delivered: number; refused: number; waiting: number }> {
    if (running) return { ran: false, delivered: 0, refused: 0, waiting: 0 };
    running = true;
    // 12-14 3차: 곡 팔기 화면의 「내가 보고 보내기」와 같은 자물쇠(한 번에 하나만 대기열을 읽고 쓴다).
    try { return await withDeskQueue(tickLocked); } finally { running = false; }
  }
  async function tickLocked(): Promise<{ ran: boolean; delivered: number; refused: number; waiting: number }> {
    let delivered = 0, refused = 0;
    {
      let st: Awaited<ReturnType<AutoStore['load']>>;
      try { st = await store.load(); } catch (e) { locked = isLockErr(e); view = { ...view, locked }; return { ran: false, delivered: 0, refused: 0, waiting: view.waiting }; }
      locked = false;
      products = readDeskProducts(st.products ?? []);
      productOf = orderProduct(st.products, products);
      handed = st.handedMine ?? [];
      let q = readAutoQueue(st.queue);
      // 12-14 5차(페이블 P1-a): 꺼져 있고 이 컴퓨터에서 올린 곡(linkId "desk")이 없으면 — 3차 이전과 똑같이 아무것도 하지 않는다.
      const desk = deskProductIds(st.products, products);
      if (!st.on && desk.size === 0) { paint(q, false); return { ran: false, delivered: 0, refused: 0, waiting: view.waiting }; }
      if (!st.on) return manualTick(st.inbox, q, desk);
      // ① 받은 요청 → 대기열(먼저 저장한 뒤에 받은 함에서 지운다 — 그 사이에 꺼져도 같은 주문이라 두 번 안 생긴다).
      const moved: string[] = [];
      for (const it of st.inbox) {
        const r = enqueueAutoRequest(q, it.text, now());
        q = r.queue;
        // 12-14 5차(아스트라 P1): 대기열이 가득 차 못 넣은 **진짜 요청**(RVLQ1·RVPQ1)은 받은 함에 남긴다 — 읽을 수 없는 글만 버린다.
        if (r.id || (!decodeLockRequest(it.text) && !decodeProductLockRequest(it.text))) moved.push(it.id);
      }
      // 12-14 6차(아스트라 P2): 꺼져 있을 때 열쇠 없이 「결제 확인됨」이 된 주문은 켜자마자 바로 본다(10분 기다리지 않는다).
      q = { ...q, orders: q.orders.map(o => o.state === 'waiting' && o.code === 'paid' && o.nextAt > now() ? { ...o, nextAt: now() } : o), lastCheck: now() };
      await store.save(q);
      await store.drop(moved);
      await serveFiles();
      // ② 볼 차례인 주문
      for (const o of dueAutoOrders(q, now())) {
        let step: AutoStep;
        try { step = await judge(o, q); } catch { step = { kind: 'fault', code: 'internal' }; }
        q = withMissClock(q, o.id, step, now(), x => applyAutoStep(x, o.id, step, now()));
        await store.save(q);   // 주문마다 저장 — 중간에 꺼져도 열쇠 글은 이미 적힌 것만 나간다
        const after = q.orders.find(x => x.id === o.id);
        if (after?.state === 'delivered') { delivered++; await store.note({ kind: 'delivered', order: o.id.slice(0, 16), asset: o.asset, conf: after.conf, need: after.need }); }
        else if (after?.state === 'refused') { refused++; await store.note({ kind: 'refused', order: o.id.slice(0, 16), asset: o.asset, code: after.code ?? '' }); }
        else if (step.kind === 'fault') await store.note({ kind: 'retry', order: o.id.slice(0, 16), code: step.code, tries: after?.tries ?? 0 });
        if (locked) break;   // 잠겼으면 남은 주문은 다음에
      }
      q = { ...pruneAutoQueue(q), lastCheck: now() };
      await store.save(q);
      if (moved.length || delivered || refused) d.onQueueChange?.();
      paint(q, true);
      await maybeNotify(q);
      return { ran: true, delivered, refused, waiting: view.waiting };
    }
  }
  return { tick, status: (): AutoStatus => view, summaryLine: () => autoSummaryLine(view.summary) };
}
export type AutoDeliverEngine = ReturnType<typeof autoDeliverEngine>;

/* ── 화면(「내 상품 올리기」 아래 판매 창구 칸) ─────────────────────────────── */

export type AutoUiDeps = AutoDeps & {
  /** Rust 가 60초마다·요청이 들어오면 보내는 깨우기(auto-deliver-tick). 없으면 화면 타이머만. */
  listen?: (event: string, cb: () => void) => Promise<unknown>;
  doc?: Document;
  /** 값이 섞인 상태 줄 번역(i18n tf). 없으면 한국어. */
  tf?: (source: string, ...values: unknown[]) => string;
};
const byId = <T extends HTMLElement = HTMLElement>(doc: Document, id: string) => doc.getElementById(id) as T | null;

export function wireAutoDeliver(deps: AutoUiDeps) {
  const doc = deps.doc ?? document;
  const engine = autoDeliverEngine({ ...deps, onQueueChange: deps.onQueueChange ?? (() => { doc.dispatchEvent(new CustomEvent(DESK_QUEUE_EVENT)); }) });
  const now = () => deps.now?.() ?? Date.now();
  const sw = byId<HTMLInputElement>(doc, 'ad-on'), login = byId<HTMLInputElement>(doc, 'ad-login');
  const say = (t: string, cls = '') => { const e = byId(doc, 'ad-say'); if (e) { e.textContent = t; e.className = cls; } };
  function paint() {
    const s = engine.status();
    if (sw) sw.checked = s.on;
    const line = byId(doc, 'ad-status'); if (line) { line.textContent = deps.tf ? deps.tf(...statusParts(s, now())) : statusLine(s, now()); line.dataset.state = !s.on ? 'off' : s.locked ? 'locked' : 'on'; }
    const sum = byId(doc, 'ad-summary'); if (sum) sum.textContent = s.on ? `지난 24시간 · ${autoSummaryLine(s.summary)}` : '';
    const lockNote = byId(doc, 'ad-locked'); if (lockNote) lockNote.hidden = !(s.on && s.locked);
    const list = byId(doc, 'ad-recent');
    if (list) list.replaceChildren(...s.recent.map(r => {
      const li = doc.createElement('li');
      li.textContent = `${new Date(r.at).toLocaleString()} · ${r.title} · ${r.state === 'delivered' ? '전달됨' : r.state === 'refused' ? '못 줌' : '기다림'}${r.reason ? ` — ${r.reason}` : ''}`;
      li.dataset.state = r.state;
      return li;
    }));
  }
  const run = async () => { await engine.tick().catch(() => undefined); paint(); };
  if (sw) sw.onchange = async () => {
    const want = sw.checked;
    try { const on = await deps.invoke<boolean>('auto_deliver_set', { on: want }); sw.checked = !!on; say(on ? '켰어요. 결제가 확인되면 열람 키를 저절로 보내요.' : '껐어요. 받은 요청은 직접 처리해 주세요.', 'creator-good'); }
    catch (e) { sw.checked = !want; say(`바꾸지 못했어요(${String((e as Error)?.message ?? e)})`, 'creator-bad'); }
    await run();
  };
  if (login) {
    void deps.invoke<boolean>('autostart_get').then(v => { login.checked = !!v; }).catch(() => undefined);
    login.onchange = async () => {
      const want = login.checked;
      try { login.checked = !!(await deps.invoke<boolean>('autostart_set', { on: want })); }
      catch { login.checked = !want; say('컴퓨터 시작 설정을 바꾸지 못했어요.', 'creator-bad'); }
    };
  }
  void deps.listen?.('auto-deliver-tick', () => { void run(); });
  const timer = setInterval(() => { void run(); }, 60_000);
  const clock = setInterval(paint, 15_000);
  void run();
  return { engine, refresh: run, stop: () => { clearInterval(timer); clearInterval(clock); } };
}
