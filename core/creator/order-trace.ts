/**
 * 「이 주문의 돈이 정말 나갔나」를 공개 장부에서 되짚는다(12-17 2차 검토) — 이 기기의 송금 기록이 지워졌을 때 쓰는 유일한 근거.
 * 시간이 지났다는 것은 근거가 아니다. 두 출처를 다 보고, 하나라도 못 읽거나 빠졌으면 「모른다」.
 *   found  = 서명해 둔 **그 번호의** 거래가 보인다. 서명 기록이 없는 옛 주문은: 이 주문 해시 메모가 있고 · 내 주소가 낸(입력) · 판매자가 받는 값까지 맞는 거래.
 *            메모만 같은 다른 거래는 내 결제로 여기지 않는다(「모른다」).
 *   absent = 두 출처 모두 빠짐없이 읽었고 어디에도 없고, **서명한 거래가 없거나** 그 거래가 쓰려던 돈이 다른 거래로 이미 확정됐다(그 거래는 이제 나갈 수 없다).
 *   unknown = 그 밖의 전부. 부르는 쪽은 새로 보내지 않는다.
 * 읽기 전용 GET · 공개 주소만 보낸다.
 */
import { BLOCKBOOK_BASE, INSIGHT_BASE, type GetJson } from '../game-pay/direct-history';
import { p2pkhScriptHex } from './lock-payment';
import { decodeOrderMemo } from './product-doc';

/** 서명해 둔 거래의 번호와 쓰는 돈(`거래:번호`). */
export type SignedRef = { txid: string; inputs: string[] };
export type OrderTrace = { state: 'found'; txid: string } | { state: 'absent' } | { state: 'unknown' };
export type TracedTx = { txid: string; confirmations: number; memos: string[]; spends: string[]; /** 돈을 낸 주소들. */ from: string[]; pays: { script: string; atoms: string }[] };
/** 찾는 결제 — pay = 판매자가 받아야 하는 주소와 값(atoms). */
export type TraceAsk = { address: string; orderHash: string; signed: SignedRef | null; pay?: { to: string; atoms: string } };
export type TraceView = { complete: boolean; txs: TracedTx[] };
/** 「다른 거래로 확정」으로 보는 확인 수 — 장부가 뒤집혀 옛 거래가 되살아나지 않을 만큼. */
export const TRACE_FINAL = 6;

export function judgeOrderTrace(views: readonly TraceView[], p: TraceAsk): OrderTrace {
  const all = views.flatMap(v => v.txs), named = all.filter(t => t.memos.includes(p.orderHash));
  if (p.signed) { if (all.some(t => t.txid === p.signed!.txid)) return { state: 'found', txid: p.signed.txid }; }
  else if (named.length) {
    const script = p.pay ? p2pkhScriptHex(p.pay.to) : '', right = (t: TracedTx) => !!p.pay && t.from.includes(p.address) && t.pays.some(x => x.script === script && x.atoms === p.pay!.atoms);
    if (named.every(right) && new Set(named.map(t => t.txid)).size === 1) return { state: 'found', txid: named[0].txid };
  }
  if (named.length) return { state: 'unknown' };
  if (views.length < 2 || !views.every(v => v.complete)) return { state: 'unknown' };
  const dead = (v: TraceView) => p.signed!.inputs.length > 0 && v.txs.some(t => t.confirmations >= TRACE_FINAL && t.spends.some(x => p.signed!.inputs.includes(x)));
  return !p.signed || views.every(dead) ? { state: 'absent' } : { state: 'unknown' };
}

type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const HASH = /^[a-f0-9]{64}$/, whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0, MAX_TXS = 1000;
/** 소수 RVN 글자 → atoms. 모양이 틀리면 던진다. */
const atomsOf = (v: unknown): string => { const m = /^(\d{1,11})(?:\.(\d{1,8}))?$/.exec(typeof v === 'number' ? v.toFixed(8) : String(v)); if (!m) throw new Error('trace-value'); return String(BigInt(m[1]) * 100_000_000n + BigInt((m[2] ?? '').padEnd(8, '0'))); };
/** 쓰는 돈 하나. 번호가 이상하면 던진다 — 0 으로 짐작하지 않는다(새로 캔 돈만 이전 거래가 없다). */
function spendOf(i: Raw): string[] {
  if (i && i.txid === undefined && i.coinbase !== undefined) return [];
  if (!i || !HASH.test(String(i.txid))) throw new Error('trace-vin');
  // Blockbook 은 0 번 출력의 vout 칸을 아예 적지 않는다(칸이 없을 때만 0).
  const n = i.vout === undefined ? 0 : i.vout; if (!whole(n)) throw new Error('trace-vin');
  return [`${i.txid}:${n}`];
}
function read(raw: Raw, at: { script: (o: Raw) => unknown; atoms: (o: Raw) => string; from: (i: Raw) => unknown[] }): TracedTx {
  if (!raw || !HASH.test(String(raw.txid)) || !Array.isArray(raw.vin) || !Array.isArray(raw.vout)) throw new Error('trace-tx');
  return { txid: raw.txid, confirmations: whole(raw.confirmations) ? raw.confirmations : 0,
    memos: raw.vout.map(o => decodeOrderMemo(at.script(o))).filter((x): x is string => x !== null),
    spends: raw.vin.flatMap(spendOf), from: raw.vin.flatMap((i: Raw) => at.from(i).filter((a): a is string => typeof a === 'string')),
    pays: raw.vout.map((o: Raw) => ({ script: String(at.script(o) ?? ''), atoms: at.atoms(o) })) };
}
const BB = { script: (o: Raw) => o?.hex, atoms: (o: Raw) => { if (!/^\d{1,19}$/.test(String(o?.value))) throw new Error('trace-value'); return String(BigInt(o.value)); }, from: (i: Raw) => (Array.isArray(i?.addresses) ? i.addresses : []) };
const INS = { script: (o: Raw) => o?.scriptPubKey?.hex, atoms: (o: Raw) => atomsOf(o?.value), from: (i: Raw) => [i?.addr] };
/** 같은 거래가 두 번 나오면 무언가 빠졌다는 뜻이다. */
const once = (txs: TracedTx[]): boolean => new Set(txs.map(t => t.txid)).size === txs.length;
async function blockbook(get: GetJson, base: string, address: string): Promise<TraceView> {
  const b = await get(`${base}/address/${encodeURIComponent(address)}?details=txs&pageSize=${MAX_TXS}&page=1`) as Raw | null;
  if (b === null || b.address !== address || !whole(b.totalPages) || !whole(b.txs)) throw new Error('trace-page');
  const txs = ((b.transactions ?? []) as Raw[]).map(t => read(t, BB)), total = b.txs + (whole(b.unconfirmedTxs) ? b.unconfirmedTxs : 0);
  return { complete: b.totalPages <= 1 && txs.length === total && once(txs), txs };
}
async function insight(get: GetJson, base: string, address: string): Promise<TraceView> {
  const items: Raw[] = []; let total = -1;
  for (let from = 0; from === 0 || from < total; from += 50) {
    const page = await get(`${base}/addrs/${encodeURIComponent(address)}/txs?from=${from}&to=${from + 50}`) as Raw | null;
    if (page === null || !whole(page.totalItems) || !Array.isArray(page.items)) throw new Error('trace-page');
    if (total >= 0 && page.totalItems !== total) return { complete: false, txs: items.map(t => read(t, INS)) };
    total = page.totalItems; items.push(...page.items);
    if (total > MAX_TXS) break;
  }
  const txs = items.map(t => read(t, INS));
  return { complete: txs.length === total && once(txs), txs };
}
/** 두 출처에서 읽어 판정한다. 못 읽은 출처는 빠진 것으로 본다(= unknown 쪽). */
export async function traceOrder(get: GetJson, p: TraceAsk, at: { blockbook?: string; insight?: string } = {}): Promise<OrderTrace> {
  const got = await Promise.allSettled([blockbook(get, at.blockbook ?? BLOCKBOOK_BASE, p.address), insight(get, at.insight ?? INSIGHT_BASE, p.address)]);
  return judgeOrderTrace(got.map(g => (g.status === 'fulfilled' ? g.value : { complete: false, txs: [] })), p);
}
