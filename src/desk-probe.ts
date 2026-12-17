// 12-14 5차(페이블 P1-c·P1-d): 자동 보내기가 꺼져 있고 이 컴퓨터에서 올린 곡(linkId "desk")이 있을 때 —
// 받은 구매 요청을 **열쇠 없이** 가볍게 본다(core checkProductLockRequest key:null). 열쇠·열쇠 글은 만들지 않는다.
//   · 내 상품이 아님 · 서명이 틀림 · 결제 모양이 아님 → 못 줌(refused) — 쓰레기 요청이 대기열 500칸을 막지 않는다.
//   · 거래가 안 보임 → core 규칙대로 기다리다 7일 뒤 못 줌 · 확인 수 기다림 → 60초마다.
//   · 모든 검사 통과(열쇠만 없음) → 「결제 확인됨(paid)」 — 내가 눌러 보내기만 남았다.
// 알림 요약: 결제가 확인된 것만 「팔림」이고, 아직 결제를 못 본 요청은 따로 「요청 N건(결제 확인 전)」(requests)으로 센다.
import type { LockTx } from '../core/creator/lock';
import {
  applyAutoStep, autoSummary, deliveryConfirmations, AUTO_RETRY_BASE_MS, AUTO_RETRY_MAX_MS, enqueueAutoRequest, ledgerOfQueue, OWNER_FEE_BPS,
  type AutoOrder, type AutoQueue, type AutoStep, type AutoSummary,
} from '../core/creator/auto-deliver';
import { isProductAsset, productIdOfAsset, readDeskProducts, type DeskProduct } from '../core/creator/auto-deliver-product';
import { checkProductLockRequest, decodeProductLockRequest, type VerifiedProductLock } from '../core/creator/product-lock';

/** 결제가 확인된 주문을 다시 보는 간격(열쇠 없이 본 결과는 크게 안 바뀐다 — 내가 보낼 때 다시 판정한다). */
export const PAID_RECHECK_MS = 10 * 60_000;
/** 한 바퀴에 열쇠 없이 보는 최대 주문 수(노드에 부담을 주지 않게). */
export const PROBE_PER_TICK = 20;
/** 그중 이미 본 주문(결제 확인됨 · 확인 수 기다림 · 잠깐 실패)을 다시 보는 몫. */
export const PROBE_RECHECK = 6;

/** 이 컴퓨터에서 올린(linkId "desk") · 문서가 확인되는 상품 ID. Rust receiving() 의 desk 조건과 같다. */
export function deskProductIds(list: readonly DeskProduct[] | undefined, verified: ReadonlyMap<string, VerifiedProductLock>): Set<string> {
  const out = new Set<string>();
  for (const p of list ?? []) if (p?.linkId === 'desk' && verified.has(p.productId)) out.add(p.productId);
  return out;
}

/** Rust 가 같이 두는 옛 판 글(auto_deliver.rs `older`). */
type WithOlder = DeskProduct & { older?: string[] };
export type ProductOf = (request: string) => VerifiedProductLock | undefined;
/**
 * 주문마다 **그 주문이 가리키는 판**(order.docHash)의 문서를 고른다 — 판매자가 내리거나 고친 뒤에도 옛 판으로 산 사람에게 내준다.
 * 맞는 판이 없으면 지금 판(core 가 「다른 판」으로 거절한다). 서명·상품 번호는 판마다 core readDeskProducts 가 확인한다.
 */
export function orderProduct(list: readonly WithOlder[] | undefined, tip: ReadonlyMap<string, VerifiedProductLock>): ProductOf {
  const all = new Map<string, VerifiedProductLock>();
  for (const p of list ?? []) for (const doc of Array.isArray(p.older) ? p.older : []) { const v = readDeskProducts([{ productId: p.productId, doc }]).get(p.productId); if (v) all.set(`${v.productId}:${v.docHash}`, v); }
  for (const v of tip.values()) all.set(`${v.productId}:${v.docHash}`, v);
  return request => { const d = decodeProductLockRequest(request); return d ? all.get(`${d.productId}:${d.order.docHash}`) ?? tip.get(d.productId) : undefined; };
}

export type Probe = AutoStep | { kind: 'paid'; need: number; tx: LockTx | null; meta: { title?: string; priceAtoms?: string; sellerAtoms?: string } };
const PERMANENT_CODES = new Set(['format', 'wrong-asset', 'signature', 'not-payer', 'payment', 'ledger-limit', 'no-lock']);

/** 열쇠 없이 한 주문을 본다. nodeErr = 거래 조회가 실패했다(거래 없음과 다르다 — 잠깐의 실패). */
export function probeProductOrder(o: Pick<AutoOrder, 'request'>, product: VerifiedProductLock, tx: LockTx | null, ledger: ReturnType<typeof ledgerOfQueue>, nowSec: number, nodeErr = false): Probe {
  const need = deliveryConfirmations(product.doc.price);
  const v = checkProductLockRequest({ requestText: o.request, product, key: null, tx, feeBps: [OWNER_FEE_BPS], minFeeBps: OWNER_FEE_BPS,
    ledger, refunded: new Set(), now: nowSec, minConfirmations: need });
  const d = decodeProductLockRequest(o.request);
  const seller = d?.order.split.find(r => r.role === 'seller')?.atoms;
  const meta = { title: product.doc.title, priceAtoms: d?.order.priceAtoms ?? product.doc.price, ...(seller ? { sellerAtoms: seller } : {}) };
  if (v.state === 'ready') return { kind: 'paid', need, tx, meta };
  if (v.state === 'wait') {
    if (v.code === 'tx-missing' && nodeErr) return { kind: 'fault', code: 'node' };
    return { kind: 'judged', verdict: { ok: false, code: v.code, say: '', wait: true }, need, tx, meta };
  }
  if (PERMANENT_CODES.has(v.code)) return { kind: 'judged', verdict: { ok: false, code: v.code as 'payment', say: '', wait: false, ...(v.detail ? { detail: v.detail } : {}) }, need, tx, meta };
  return { kind: 'refuse', code: v.code };
}

/** 「조회됐는데 거래가 없던」 시간 — missMs = 지금까지 센 시간, missAt = 이어서 셀 시각(조회에 실패한 뒤에는 없음). 대기열 글에 같이 남는다. */
type MissClock = AutoOrder & { missMs?: number; missAt?: number | null };
/**
 * 12-17 3차(아스트라 B): 거래가 안 보여 거절하는 7일(core)은 **노드가 제대로 답한 시간만** 센다.
 * 노드가 꺼졌거나 따라잡는 중이라 못 읽은 시간까지 세면, 정상 결제가 거절된다. 규칙은 core 그대로 쓰고 기준 시각만 맞춰 준다.
 */
export function withMissClock(q: AutoQueue, id: string, step: Probe, nowMs: number, apply: (q: AutoQueue) => AutoQueue): AutoQueue {
  const o: MissClock | undefined = q.orders.find(x => x.id === id);
  if (!o || o.state !== 'waiting') return apply(q);
  const edit = (from: AutoQueue, f: (x: MissClock) => MissClock): AutoQueue => ({ ...from, orders: from.orders.map(x => x.id === id ? f(x) : x) });
  const missing = step.kind === 'judged' && !step.verdict.ok && step.verdict.code === 'tx-missing';
  if (!missing) {
    const blind = step.kind === 'fault';
    return edit(apply(q), x => { const { missMs, missAt: _, ...rest } = x; return blind && x.state === 'waiting' ? { ...rest, ...(missMs ? { missMs } : {}), missAt: null } : rest; });
  }
  const since = o.missAt === undefined ? (o.code === 'node' ? null : o.received) : o.missAt;
  const missMs = (o.missMs ?? 0) + (since === null ? 0 : Math.max(0, nowMs - since));
  return edit(apply(edit(q, x => ({ ...x, received: nowMs - missMs }))), x => {
    const { missMs: _m, missAt: _a, ...rest } = x;
    return x.state === 'waiting' ? { ...rest, received: o.received, missMs, missAt: nowMs } : { ...rest, received: o.received };
  });
}

/** 본 결과를 대기열에 적는다. paid 는 기다림 그대로(code 'paid') — 보내는 것은 사람(또는 켜진 자동 보내기)이 열쇠로 다시 판정할 때만. */
export const applyProbe = (q: AutoQueue, id: string, r: Probe, nowMs: number): AutoQueue => withMissClock(q, id, r, nowMs, x => probed(x, id, r, nowMs));
function probed(q: AutoQueue, id: string, r: Probe, nowMs: number): AutoQueue {
  const o = q.orders.find(x => x.id === id);
  if (!o || o.state !== 'waiting') return q;
  // 12-14 7차(아스트라 P1-2): 결제가 한 번 보인 주문(paid · 확인 수 기다림)은 조회 실패·거래 안 보임으로 「결제 전」이 되지 않는다 —
  // 상태는 그대로 두고 조금 뒤 다시 본다(잠깐의 실패 = 다시 시도 · 쓰레기 아님).
  const seen = o.code === 'paid' || o.code === 'confirmations';
  const lost = r.kind === 'fault' || (r.kind === 'judged' && !r.verdict.ok && r.verdict.code === 'tx-missing');
  if (seen && lost) {
    const tries = o.tries + 1;
    return { ...q, orders: q.orders.map(x => x.id === id ? { ...o, tries, nextAt: nowMs + Math.min(AUTO_RETRY_MAX_MS, AUTO_RETRY_BASE_MS * 2 ** Math.min(tries - 1, 10)) } : x) };
  }
  if (r.kind !== 'paid') return applyAutoStep(q, id, r, nowMs);
  const conf = r.tx ? Math.max(0, r.tx.confirmations | 0) : 0;
  const next: AutoOrder = { ...o, ...r.meta, code: 'paid', conf, need: r.need, tries: 0, nextAt: nowMs + PAID_RECHECK_MS };
  return { ...q, orders: q.orders.map(x => x.id === id ? next : x) };
}

/**
 * 대기열이 가득 찼을 때(기다림 500) 새 요청을 받기 전에: 열쇠·거래 없이 바로 알 수 있는 쓰레기를 먼저 「못 줌」으로 뺀다
 * (내 상품이 아님 · 서명·모양이 틀림). 진짜 구매 요청은 건드리지 않는다.
 */
export function evictJunk(q: AutoQueue, products: ReadonlyMap<string, VerifiedProductLock>, desk: ReadonlySet<string>, nowMs: number, of: ProductOf = orderProduct([], products)): AutoQueue {
  let out = q;
  for (const o of q.orders) {
    if (o.state !== 'waiting' || !isProductAsset(o.asset)) continue;
    const pid = productIdOfAsset(o.asset);
    const product = products.has(pid) ? of(o.request) : undefined;
    if (!product) { out = applyAutoStep(out, o.id, { kind: 'refuse', code: 'not-mine' }, nowMs); continue; }
    if (!desk.has(pid) || o.code) continue;   // 이미 본 주문 · 폰 상품은 그대로
    const r = probeProductOrder(o, product, null, ledgerOfQueue(out), Math.floor(nowMs / 1000));
    if (r.kind === 'refuse' || (r.kind === 'judged' && !r.verdict.ok && !r.verdict.wait)) out = applyProbe(out, o.id, r, nowMs);
  }
  return out;
}

/**
 * 12-14 6차(페이블 P2-3): 쓰레기를 빼도 가득이면 — 거래가 한 번도 보이지 않은(tx-missing · 확인 0) 가장 오래된 내 곡 주문 하나를 「못 줌」으로.
 * 결제가 보인 주문(paid · 확인 수 기다림)은 건드리지 않는다. 그런 주문이 없으면 그대로.
 */
export function evictOldestUnseen(q: AutoQueue, desk: ReadonlySet<string>, nowMs: number): AutoQueue {
  // 거래 조회가 실제로 「없음」이라 답한 주문만(조회 실패 = fault 'node' 는 다시 시도할 것이라 뺀다) · 결제가 보인 주문은 애초에 tx-missing 이 되지 않는다.
  const old = q.orders.filter(o => o.state === 'waiting' && o.code === 'tx-missing' && !o.conf && isProductAsset(o.asset) && desk.has(productIdOfAsset(o.asset)))
    .sort((a, b) => a.received - b.received)[0];
  return old ? applyAutoStep(q, old.id, { kind: 'refuse', code: 'tx-missing' }, nowMs) : q;
}

/** 받은 함 글 하나를 대기열에 넣는다. 가득 찼으면 쓰레기 → 거래가 안 보인 가장 오래된 주문 순으로 비우고 다시. 그래도 가득이면 null(받은 함에 그대로 둔다 — 잃지 않는다). */
export function enqueueKeeping(q: AutoQueue, text: string, products: ReadonlyMap<string, VerifiedProductLock>, desk: ReadonlySet<string>, nowMs: number, of: ProductOf = orderProduct([], products)): AutoQueue | null {
  let r = enqueueAutoRequest(q, text, nowMs);
  if (r.id) return r.queue;
  let cleared = evictJunk(q, products, desk, nowMs, of);
  r = enqueueAutoRequest(cleared, text, nowMs);
  if (r.id) return r.queue;
  cleared = evictOldestUnseen(cleared, desk, nowMs);
  r = enqueueAutoRequest(cleared, text, nowMs);
  return r.id ? r.queue : null;
}

export type ManualSummary = AutoSummary & { requests: number };
/**
 * 자동 꺼짐 + 내 곡 요약(폰 「팔렸어요」 sold 본문): sold·waiting = 결제가 확인된 것만(core 요약 + 열쇠 없이 확인된 paid).
 * requests = 이 컴퓨터 곡의 아직 결제를 못 본 요청 수(「요청 N건(결제 확인 전)」) — 팔림에 넣지 않는다.
 */
export function manualSummary(q: AutoQueue, since: number, desk: ReadonlySet<string>): ManualSummary {
  const s = autoSummary(q, since);
  const key = (o: AutoOrder) => `${o.asset}\n${o.txid}`;
  const recent = q.orders.filter(o => o.received >= since || (o.deliveredAt ?? 0) >= since);
  const done = new Set(recent.filter(o => o.state === 'delivered').map(key));
  const counted = new Set(recent.filter(o => o.state === 'waiting' && (o.code === 'confirmations' || o.code === 'wrong-key')).map(key));
  const paid = new Set(recent.filter(o => o.state === 'waiting' && o.code === 'paid' && !done.has(key(o)) && !counted.has(key(o))).map(key));
  const requests = new Set(recent.filter(o => o.state === 'waiting' && isProductAsset(o.asset) && desk.has(productIdOfAsset(o.asset))
    && !['paid', 'confirmations', 'wrong-key'].includes(o.code ?? '') && !done.has(key(o)) && !paid.has(key(o)) && !counted.has(key(o))).map(key));
  return { ...s, sold: s.sold + paid.size, waiting: s.waiting + paid.size, requests: requests.size };
}
