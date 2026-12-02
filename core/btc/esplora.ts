/* 비트코인 공개 장부 읽기 — 공개 Esplora 두 곳(0 = mempool.space, 1 = blockstream.info).
 *
 * 규칙(폰·웹과 같다):
 * - 한 곳이 죽어도 동작한다. 둘 다 못 읽으면 「확인 못 함」(잔액 0 이라고 하지 않는다).
 * - 두 곳 값이 다르면 보수적으로: 잔액 = 작은 쪽 · 쓸 수 있는 동전 = 둘 다 본 확정 동전만 · 「쓴 주소」 = 한 곳이라도 쓴 적 있으면 ·
 *   수수료 = 높은 쪽(늦게 묶이지 않게).
 * - 주소 훑기 gap limit 20(받기·거스름 따로).
 * - 우리 서버를 거치지 않는다. 데스크탑은 러스트 `btc_http` 가 대신 나간다(화면 CSP 는 바깥 금지).
 * 🔴 열쇠는 모른다. xpub 에서 뽑은 주소 글자만 쓴다.
 */
import { BTC_GAP_LIMIT, BTC_MAX_FEE_RATE, BTC_MIN_FEE_RATE, FEE_TIERS, type FeeTier, type Utxo } from './rules';

export type Host = 0 | 1;
export type Get = (host: Host, path: string) => Promise<string>;
export class BtcReadError extends Error { constructor() { super('btc-read'); this.name = 'BtcReadError'; } }

type Both<T> = { a: T | null; b: T | null };
/** 같은 길을 두 곳에 묻는다. 한 곳 실패는 null, 둘 다 실패면 던진다. */
export async function both<T>(get: Get, path: string, parse: (text: string) => T): Promise<Both<T>> {
  const one = async (h: Host) => { try { return parse(await get(h, path)); } catch { return null; } };
  const [a, b] = await Promise.all([one(0), one(1)]);
  if (a === null && b === null) throw new BtcReadError();
  return { a, b };
}
const present = <T>(x: Both<T>) => [x.a, x.b].filter((v): v is T => v !== null);

// ── 주소 하나의 요약 ─────────────────────────────────────────────────
export type AddrStats = { used: boolean; confirmed: bigint; pending: bigint };
const big = (v: unknown) => { if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw Error('num'); return BigInt(v); };
export function parseStats(text: string): AddrStats {
  const j = JSON.parse(text);
  const c = j?.chain_stats, m = j?.mempool_stats;
  if (!c || !m) throw Error('shape');
  const txs = Number(c.tx_count) + Number(m.tx_count);
  if (!Number.isFinite(txs)) throw Error('shape');
  return { used: txs > 0, confirmed: big(c.funded_txo_sum) - big(c.spent_txo_sum), pending: big(m.funded_txo_sum) - big(m.spent_txo_sum) };
}
/** 두 곳 요약을 하나로(보수적으로). */
export function mergeStats(x: Both<AddrStats>): AddrStats {
  const v = present(x);
  const min = (k: 'confirmed' | 'pending') => v.map(s => s[k]).reduce((m, n) => (n < m ? n : m));
  return { used: v.some(s => s.used), confirmed: min('confirmed'), pending: min('pending') };
}

// ── 주소 훑기(gap limit) ─────────────────────────────────────────────
export type ScannedAddr = { chain: 0 | 1; index: number; address: string; stats: AddrStats };
export type Scan = { addrs: ScannedAddr[]; nextReceive: number; nextChange: number; confirmed: bigint; pending: bigint };

/** 한 줄(받기 0 · 거스름 1)을 쓰지 않은 주소가 GAP 개 연달아 나올 때까지 훑는다. 묶음 단위로 동시에 묻는다. */
export async function scanChain(get: Get, chain: 0 | 1, addressAt: (chain: 0 | 1, i: number) => string, gap = BTC_GAP_LIMIT, max = 2000): Promise<{ list: ScannedAddr[]; next: number }> {
  const list: ScannedAddr[] = [];
  let lastUsed = -1, i = 0;
  while (i - lastUsed - 1 < gap && i < max) {
    const batch = Array.from({ length: gap - (i - lastUsed - 1) }, (_, k) => i + k);
    const got = await Promise.all(batch.map(async (n) => {
      const address = addressAt(chain, n);
      return { chain, index: n, address, stats: mergeStats(await both(get, `/address/${address}`, parseStats)) };
    }));
    for (const g of got) { list.push(g); if (g.stats.used) lastUsed = g.index; }
    i += batch.length;
  }
  return { list, next: lastUsed + 1 };
}

export async function scanWallet(get: Get, addressAt: (chain: 0 | 1, i: number) => string, gap = BTC_GAP_LIMIT): Promise<Scan> {
  const [r, c] = await Promise.all([scanChain(get, 0, addressAt, gap), scanChain(get, 1, addressAt, gap)]);
  const addrs = [...r.list, ...c.list];
  const sum = (k: 'confirmed' | 'pending') => addrs.reduce((s, a) => s + a.stats[k], 0n);
  return { addrs, nextReceive: r.next, nextChange: c.next, confirmed: sum('confirmed'), pending: sum('pending') };
}

// ── 동전(UTXO) ───────────────────────────────────────────────────────
type RawUtxo = { txid: string; vout: number; value: bigint; confirmed: boolean };
export function parseUtxos(text: string): RawUtxo[] {
  const j = JSON.parse(text);
  if (!Array.isArray(j)) throw Error('shape');
  return j.map((u) => {
    if (!/^[0-9a-f]{64}$/.test(u?.txid) || !Number.isSafeInteger(u?.vout) || u.vout < 0) throw Error('shape');
    return { txid: u.txid, vout: u.vout, value: big(u.value), confirmed: u?.status?.confirmed === true };
  });
}
/** 쓸 수 있는 동전 = 확정된 것 중 두 곳이 같은 값으로 본 것(한 곳만 답하면 그 곳 것). */
export function mergeUtxos(x: Both<RawUtxo[]>): RawUtxo[] {
  const v = present(x).map(l => l.filter(u => u.confirmed));
  if (v.length === 1) return v[0];
  const key = (u: RawUtxo) => `${u.txid}:${u.vout}:${u.value}`;
  const other = new Set(v[1].map(key));
  return v[0].filter(u => other.has(key(u)));
}
export async function spendable(get: Get, addrs: ScannedAddr[]): Promise<Utxo[]> {
  const used = addrs.filter(a => a.stats.used);
  const lists = await Promise.all(used.map(async (a) => mergeUtxos(await both(get, `/address/${a.address}/utxo`, parseUtxos))
    .map(u => ({ txid: u.txid, vout: u.vout, value: u.value, chain: a.chain, index: a.index, address: a.address }))));
  return lists.flat();
}

// ── 수수료 ───────────────────────────────────────────────────────────
export type Fees = Record<FeeTier, number>;
export function parseFees(text: string): Fees {
  const j = JSON.parse(text);
  const out = {} as Fees;
  for (const t of FEE_TIERS) {
    const v = Number(j?.[t.target]);
    if (!Number.isFinite(v) || v <= 0) throw Error('shape');
    out[t.key] = v;
  }
  return out;
}
/** 높은 쪽(보수적) · 1~상한 · 느림 ≤ 보통 ≤ 빠름. */
export function mergeFees(x: Both<Fees>): Fees {
  const v = present(x);
  const out = {} as Fees;
  for (const t of FEE_TIERS) out[t.key] = Math.min(BTC_MAX_FEE_RATE, Math.max(BTC_MIN_FEE_RATE, Math.ceil(Math.max(...v.map(f => f[t.key])))));
  out.normal = Math.max(out.normal, out.slow);
  out.fast = Math.max(out.fast, out.normal);
  return out;
}
export const fees = async (get: Get) => mergeFees(await both(get, '/fee-estimates', parseFees));

// ── 내역 ─────────────────────────────────────────────────────────────
export type HistoryRow = { txid: string; delta: bigint; confirmed: boolean; time: number | null };
type RawTx = { txid: string; confirmed: boolean; time: number | null; vin: { addr: string | null; value: bigint }[]; vout: { addr: string | null; value: bigint }[] };
export function parseTxs(text: string): RawTx[] {
  const j = JSON.parse(text);
  if (!Array.isArray(j)) throw Error('shape');
  return j.map((t) => {
    if (!/^[0-9a-f]{64}$/.test(t?.txid)) throw Error('shape');
    return {
      txid: t.txid, confirmed: t?.status?.confirmed === true, time: Number.isSafeInteger(t?.status?.block_time) ? t.status.block_time : null,
      vin: (t.vin ?? []).map((i: any) => ({ addr: i?.prevout?.scriptpubkey_address ?? null, value: big(i?.prevout?.value ?? 0) })),
      vout: (t.vout ?? []).map((o: any) => ({ addr: o?.scriptpubkey_address ?? null, value: big(o?.value ?? 0) })),
    };
  });
}
/** 내 주소들 기준 들고 남(+받음 · −보냄, 수수료 포함). 두 곳 결과를 txid 로 합치고, 「확정」은 답한 곳 모두가 확정이라 할 때만. */
export async function history(get: Get, addrs: ScannedAddr[], limit = 30): Promise<HistoryRow[]> {
  const mine = new Set(addrs.map(a => a.address));
  const used = addrs.filter(a => a.stats.used);
  const seen = new Map<string, { tx: RawTx; confirmedAll: boolean }>();
  await Promise.all(used.map(async (a) => {
    const r = await both(get, `/address/${a.address}/txs`, parseTxs);
    for (const list of present(r)) for (const tx of list) {
      const prev = seen.get(tx.txid);
      seen.set(tx.txid, { tx: prev?.tx ?? tx, confirmedAll: (prev?.confirmedAll ?? true) && tx.confirmed });
    }
  }));
  const rows = [...seen.values()].map(({ tx, confirmedAll }) => {
    const out = tx.vout.filter(o => o.addr && mine.has(o.addr)).reduce((s, o) => s + o.value, 0n);
    const inn = tx.vin.filter(i => i.addr && mine.has(i.addr)).reduce((s, i) => s + i.value, 0n);
    return { txid: tx.txid, delta: out - inn, confirmed: confirmedAll, time: tx.time };
  });
  rows.sort((x, y) => (x.confirmed === y.confirmed ? (y.time ?? 0) - (x.time ?? 0) : x.confirmed ? 1 : -1));
  return rows.slice(0, limit);
}
