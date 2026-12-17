import { companyScript, isDirectPayment } from './direct-pay';
import type { GameEntry } from '../game-registry/registry';

/*
 * 게임 직접 결제 이력 — 지갑이 체인을 서로 독립인 두 출처에서 읽어, 완전히 같을 때만 게임에 넘긴다.
 * 게임 하나 단위로 읽는다: 그 게임의 회사 주소와 그 게임 gameIndex 의 메모 v3 만 고르므로 다른 게임 결제가 섞이지 않는다.
 *
 * 대표 결정(2026-10-09): 체인 읽기는 지갑이 한다. 출처는 Blockbook 계열 1곳 + Insight 계열 1곳
 * (같은 계열 둘은 한 곳으로 센다 — ravenvault.ex.erci.se/api/chain 은 Blockbook 계열이라 B 가 될 수 없다).
 * 대표 결정(2026-10-10): 출처 B = Zelcore Insight(ravencore 노드, Blockbook 과 다른 소프트웨어·운영자).
 * Zelcore 는 CORS 를 주지 않아 우리 사이트의 읽기 전용 중계(/api/chain-b, release-site/api/chain-b.mjs)를 거친다.
 * 중계는 판단하지 않고 전달만 한다 — 지갑은 중계 응답을 믿지 않고 Blockbook 과 대조한다
 * (같은 높이 블록 해시·tip 간격·거래 필드 완전 일치). 중계가 값을 바꾸면 불일치 → 보류.
 * 두 출처가 어긋나거나 한쪽이 실패하면 그 거래는 「보류(held)」로 넘긴다. 게임은 보류를 지급도 회수도 하지 않는다.
 *
 * 결과는 게임 direct-verify.js verifyDirectPurchases 의 sources 두 개로 그대로 감쌀 수 있는 형식이다
 * (walletCheckedSources — 계약 시험이 게임 원본 검증기로 확인한다).
 *
 * 가격 이력(priceHistory)은 넘기지 않는다: 게임이 블록 시각에 유효했던 RVN 가격표 버전으로 금액을 판정하므로 필요 없다.
 *
 * 읽기만 한다: GET·https·리다이렉트 금지·자격증명 없음·크기 2MB·전송 경로 거부.
 */

export type NormalizedTx = { txid: string; blockHash: string | null; blockHeight: number | null; blockTime: number | null; outputs: Array<{ n: number; atoms: string; scriptHex: string }>;
  /**
   * 입력(이전 출력)의 주소, 입력 순서대로 — 판매자 확인의 환불 받는 곳(감사 §3-4). 선택 칸: 게임 이력·게임 계약 모양에는 싣지 않는다
   * (normalizeTx 기본값이 지운다). 한 입력이라도 주소 하나로 읽히지 않으면(코인베이스·다중 주소) 칸 자체가 없다(= 모름).
   */
  inputAddresses?: string[] };
export type ChainTip = { height: number; hash: string };
export type ChainReader = {
  id: string; group: string;
  tip(): Promise<ChainTip>;
  /** 그 높이의 블록 해시(대조용). null = 이 출처가 그 높이를 모름. */
  blockHashAt(height: number): Promise<string | null>;
  /** null = 이 출처가 모르는 거래. */
  transaction(txid: string): Promise<NormalizedTx | null>;
  /** 주소가 관련된 거래 전체. 한도를 넘거나 페이지가 바뀌면 complete:false. opts.inputs = 각 거래의 inputAddresses 도 남긴다(깃털·음악 차트 판매자 묶임 확인). */
  addressTransactions(address: string, opts?: { inputs?: boolean }): Promise<{ complete: boolean; txs: NormalizedTx[] }>;
};
export type GetJson = (url: string) => Promise<unknown | null>;

const HASH = /^[a-f0-9]{64}$/;
const ATOMS = /^(0|[1-9]\d{0,18})$/;
const int = (n: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
const COIN = 100000000n;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{26,40}$/;
export const DIRECT_HISTORY_MAX = 500;
export const BLOCKBOOK_BASE = 'https://blockbook.ravencoin.org/api/v2';
/** 출처 B: 우리 사이트의 Zelcore Insight 중계(release-site/api/chain-b.mjs → https://explorer.rvn.zelcore.io/api). */
export const INSIGHT_BASE = 'https://ravenvault.ex.erci.se/api/chain-b';
/** 두 출처 tip 높이 차이 허용치(블록). RVN 블록 ≈ 1분; 실측(2026-10-10) Blockbook 이 Zelcore 보다 9블록 늦었다. */
export const DIRECT_MAX_TIP_GAP = 12;

/* ── 읽기 전용 GET ─────────────────────────────────────────────────── */

/** fetch 를 받아 읽기 전용 GET 으로만 쓴다. 404 는 null(=모름), 그 밖의 실패는 던진다. */
export function readOnlyGet(fetcher: typeof fetch, { timeoutMs = 8000, maxBytes = 2_000_000 } = {}): GetJson {
  return async (raw: string) => {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('read-url');
    if (/(?:sendtx|send|broadcast)(?:\/|$)/i.test(url.pathname)) throw new Error('read-only');
    const abort = new AbortController(), timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const response = await fetcher(url.href, { method: 'GET', redirect: 'error', credentials: 'omit', signal: abort.signal, headers: { accept: 'application/json' } });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error('read-http');
      const text = await response.text();
      if (text.length > maxBytes) throw new Error('read-size');
      return JSON.parse(text);
    } finally { clearTimeout(timer); }
  };
}

/* ── 정규화 (게임 normalizeTx·fromBlockbookTx·fromInsightTx 와 같은 규칙 — 계약 시험이 대조) ── */

/** opts.inputs = true 면 inputAddresses 칸을 검사해 남긴다(판매자 확인용). 기본은 지운다 — 게임 normalizeTx 와 같은 모양. */
export function normalizeTx(tx: NormalizedTx | null | undefined, txid: string, opts: { inputs?: boolean } = {}): NormalizedTx {
  if (!tx || tx.txid !== txid || !Array.isArray(tx.outputs) || tx.outputs.length < 1 || tx.outputs.length > 1000) throw new Error('tx-shape');
  const confirmed = tx.blockHash !== null;
  if (confirmed ? typeof tx.blockHash !== 'string' || !HASH.test(tx.blockHash) || !int(tx.blockHeight, 1) || !int(tx.blockTime, 1) : tx.blockHeight !== null || tx.blockTime !== null) throw new Error('tx-shape');
  const seen = new Set<number>();
  const outputs = tx.outputs.map(o => {
    if (!o || !int(o.n, 0, 0xffffffff) || seen.has(o.n) || typeof o.atoms !== 'string' || !ATOMS.test(o.atoms) ||
        typeof o.scriptHex !== 'string' || !/^(?:[a-f0-9]{2}){1,10000}$/.test(o.scriptHex)) throw new Error('tx-shape');
    seen.add(o.n);
    return { n: o.n, atoms: o.atoms, scriptHex: o.scriptHex };
  }).sort((a, b) => a.n - b.n);
  const base: NormalizedTx = { txid, blockHash: tx.blockHash, blockHeight: tx.blockHeight, blockTime: tx.blockTime, outputs };
  if (!opts.inputs || tx.inputAddresses === undefined) return base;
  const ins = tx.inputAddresses;
  if (!Array.isArray(ins) || ins.length < 1 || ins.length > 1000 || !ins.every(a => typeof a === 'string' && ADDRESS.test(a))) throw new Error('tx-shape');
  return { ...base, inputAddresses: [...ins] };
}

type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** vin → 입력 주소(입력 순서). 하나라도 주소 하나로 읽히지 않으면 undefined(= 모름). */
function inputAddressesOf(vin: unknown, one: (v: Raw) => unknown): { inputAddresses?: string[] } {
  if (!Array.isArray(vin) || vin.length < 1 || vin.length > 1000) return {};
  const ordered = [...vin].sort((a: Raw, b: Raw) => (int(a?.n) && int(b?.n) ? a.n - b.n : 0));
  const out: string[] = [];
  for (const v of ordered) {
    const a = one(v as Raw);
    if (typeof a !== 'string' || !ADDRESS.test(a)) return {};
    out.push(a);
  }
  return { inputAddresses: out };
}
export function fromBlockbookTx(raw: Raw): NormalizedTx {
  const confirmed = int(raw?.confirmations, 1);
  return { txid: raw?.txid, blockHash: confirmed ? raw.blockHash : null, blockHeight: confirmed ? raw.blockHeight : null,
    blockTime: confirmed && int(raw.blockTime) ? raw.blockTime * 1000 : null,
    outputs: (Array.isArray(raw?.vout) ? raw.vout : []).map((v: Raw) => ({ n: v.n, atoms: String(v.value), scriptHex: v.hex })),
    // Blockbook vin[].addresses(주소 배열) — 정확히 하나일 때만.
    ...inputAddressesOf(raw?.vin, v => (Array.isArray(v?.addresses) && v.addresses.length === 1 && v.isAddress !== false ? v.addresses[0] : null)) };
}
export function fromInsightTx(raw: Raw): NormalizedTx {
  const confirmed = int(raw?.confirmations, 1);
  const atoms = (value: unknown) => {
    const text = String(value);
    if (!/^\d{1,11}(\.\d{1,8})?$/.test(text)) throw new Error('tx-shape');
    const [w, f = ''] = text.split('.');
    return (BigInt(w) * COIN + BigInt(f.padEnd(8, '0'))).toString();
  };
  return { txid: raw?.txid, blockHash: confirmed ? raw.blockhash : null, blockHeight: confirmed ? raw.blockheight : null,
    blockTime: confirmed && int(raw.blocktime) ? raw.blocktime * 1000 : null,
    outputs: (Array.isArray(raw?.vout) ? raw.vout : []).map((v: Raw) => ({ n: v.n, atoms: atoms(v.value), scriptHex: v.scriptPubKey?.hex })),
    // Insight vin[].addr(코인베이스는 coinbase 칸만 있어 주소 없음).
    ...inputAddressesOf(raw?.vin, v => (v?.coinbase === undefined ? v?.addr : null)) };
}

/* ── 두 출처 ───────────────────────────────────────────────────────── */

const MAX_ADDRESS_TXS = 1000;

/** Blockbook 계열(A). /api/v2 — 상태·/tx/<txid>·/address/<addr>?details=txs. */
export function blockbookReader(get: GetJson, base = BLOCKBOOK_BASE): ChainReader {
  return {
    id: 'blockbook', group: 'ravencoin-blockbook',
    async tip() {
      const s = await get(base) as Raw | null;
      if (s?.blockbook?.inSync !== true || !int(s?.backend?.blocks, 1) || !HASH.test(String(s?.backend?.bestBlockHash))) throw new Error('chain-status');
      return { height: s.backend.blocks, hash: s.backend.bestBlockHash };
    },
    async blockHashAt(height) {
      if (!int(height, 1)) throw new Error('height');
      const b = await get(`${base}/block-index/${height}`) as Raw | null;
      if (b === null) return null;
      if (!HASH.test(String(b?.blockHash))) throw new Error('chain-status');
      return b.blockHash;
    },
    async transaction(txid) {
      if (!HASH.test(txid)) throw new Error('txid');
      const raw = await get(`${base}/tx/${txid}`) as Raw | null;
      return raw === null ? null : normalizeTx(fromBlockbookTx(raw), txid, { inputs: true });
    },
    async addressTransactions(address, opts = {}) {
      const keep = { inputs: opts.inputs === true };
      const txs: NormalizedTx[] = [];
      const first = await get(`${base}/address/${encodeURIComponent(address)}?details=txs&pageSize=1000&page=1`) as Raw | null;
      if (first === null) return { complete: true, txs };
      if (first.address !== address || !int(first.totalPages) || !int(first.txs)) throw new Error('history-page');
      const total = first.txs + (int(first.unconfirmedTxs) ? first.unconfirmedTxs : 0);
      if (total > MAX_ADDRESS_TXS || first.totalPages > 1) return { complete: false, txs: (first.transactions ?? []).slice(0, DIRECT_HISTORY_MAX).map((t: Raw) => normalizeTx(fromBlockbookTx(t), t.txid, keep)) };
      for (const t of first.transactions ?? []) txs.push(normalizeTx(fromBlockbookTx(t), t.txid, keep));
      return { complete: txs.length === total, txs };
    },
  };
}

/** Insight 계열(B) — Zelcore 중계. 상태·/block-index/<h>·/tx/<txid>·/addrs/<addr>/txs (50개씩). */
export function insightReader(get: GetJson, base = INSIGHT_BASE): ChainReader {
  const hashAt = async (height: number) => {
    if (!int(height, 1)) throw new Error('height');
    const block = await get(`${base}/block-index/${height}`) as Raw | null;
    if (block === null) return null;
    if (!HASH.test(String(block?.blockHash))) throw new Error('chain-status');
    return block.blockHash as string;
  };
  return {
    id: 'zelcore-insight', group: 'zelcore-insight',
    async tip() {
      const s = await get(`${base}/status?q=getInfo`) as Raw | null;
      if (s?.info?.testnet !== false || !int(s?.info?.blocks, 1)) throw new Error('chain-status');
      const hash = await hashAt(s.info.blocks);
      if (hash === null) throw new Error('chain-status');
      return { height: s.info.blocks, hash };
    },
    blockHashAt: hashAt,
    async transaction(txid) {
      if (!HASH.test(txid)) throw new Error('txid');
      const raw = await get(`${base}/tx/${txid}`) as Raw | null;
      return raw === null ? null : normalizeTx(fromInsightTx(raw), txid, { inputs: true });
    },
    async addressTransactions(address, opts = {}) {
      const keep = { inputs: opts.inputs === true };
      const page = (from: number) => get(`${base}/addrs/${encodeURIComponent(address)}/txs?from=${from}&to=${from + 50}`) as Promise<Raw | null>;
      const first = await page(0);
      if (first === null) return { complete: true, txs: [] };
      if (!int(first.totalItems) || !Array.isArray(first.items)) throw new Error('history-page');
      if (first.totalItems > MAX_ADDRESS_TXS) return { complete: false, txs: first.items.map((t: Raw) => normalizeTx(fromInsightTx(t), t.txid, keep)) };
      const items: Raw[] = [...first.items];
      for (let from = 50; from < first.totalItems; from += 50) {
        const next = await page(from);
        if (!next || next.totalItems !== first.totalItems || !Array.isArray(next.items)) return { complete: false, txs: items.map(t => normalizeTx(fromInsightTx(t), t.txid, keep)) };
        items.push(...next.items);
      }
      return { complete: items.length === first.totalItems, txs: items.map(t => normalizeTx(fromInsightTx(t), t.txid, keep)) };
    },
  };
}

/* ── 이력 만들기 ───────────────────────────────────────────────────── */

export type DirectHistoryHeld = { txid: string; reason: 'source-disagreement' | 'source-error' };
export type DirectHistoryValue = {
  version: 1;
  status: 'ok' | 'partial' | 'unavailable';
  /** 이 지갑이 보낸 거래 중 회사 주소 + RVDP 메모가 있는 것(두 출처 일치), 최신순. */
  txids: string[];
  sources: Array<{ id: string; group: string; tip: ChainTip | null }>;
  /** 두 출처의 정규화 결과가 완전히 같은 거래만. */
  txs: NormalizedTx[];
  /** 두 출처 모두 「모름」으로 일치. */
  missing: string[];
  held: DirectHistoryHeld[];
  scan: null | { complete: boolean; txids: string[] };
};

const same = (a: NormalizedTx, b: NormalizedTx) => JSON.stringify(a) === JSON.stringify(b);
const newestFirst = (a: NormalizedTx, b: NormalizedTx) => (b.blockHeight ?? Number.MAX_SAFE_INTEGER) - (a.blockHeight ?? Number.MAX_SAFE_INTEGER) || (a.txid < b.txid ? -1 : 1);

/**
 * walletAddress: 이 지갑의 주소(이력 후보). outboxTxids: 이 기기 보관함의 거래 id.
 * requested: 게임이 다시 확인해 달라는 txid(직전 지급·로컬 견적). scanCompany: 회사 주소 전체 스캔(복구 ②).
 */
export async function readDirectHistory(params: {
  game: Pick<GameEntry, 'gameIndex' | 'companyAddresses'>;
  readers: readonly [ChainReader, ChainReader]; walletAddress: string; outboxTxids?: readonly string[]; requested?: readonly string[];
  scanCompany?: boolean;
}): Promise<DirectHistoryValue> {
  const [a, b] = params.readers;
  if (!a || !b || a.group === b.group) throw new Error('two-independent-sources-required');
  const allowlist = params.game.companyAddresses;
  const gameIndex = params.game.gameIndex;
  const companyScripts = new Set(allowlist.map(x => companyScript(x.address)));
  const requested = (params.requested ?? []).filter(t => HASH.test(t)).slice(0, DIRECT_HISTORY_MAX);
  const value: DirectHistoryValue = { version: 1, status: 'ok', txids: [], sources: [{ id: a.id, group: a.group, tip: null }, { id: b.id, group: b.group, tip: null }], txs: [], missing: [], held: [], scan: params.scanCompany ? { complete: true, txids: [] } : null };

  try {
    const tips = await Promise.all([a.tip(), b.tip()]);
    // 같은 체인을 보는지 확인: tip 간격이 허용치 안이고, 낮은 쪽 높이의 블록 해시가 두 출처에서 같아야 한다.
    if (!tips.every(t => t && int(t.height, 1) && HASH.test(t.hash)) || Math.abs(tips[0].height - tips[1].height) > DIRECT_MAX_TIP_GAP) throw new Error('tip-gap');
    const low = Math.min(tips[0].height, tips[1].height);
    const hashes = await Promise.all([0, 1].map(i => tips[i].height === low ? tips[i].hash : (i === 0 ? a : b).blockHashAt(low)));
    if (!hashes.every(h => typeof h === 'string' && HASH.test(h)) || hashes[0] !== hashes[1]) throw new Error('tip-hash');
    value.sources[0].tip = tips[0]; value.sources[1].tip = tips[1];
  } catch {
    // 체인을 볼 수 없다: 새 지급도 회수도 없게, 요청받은 것은 전부 보류.
    return { ...value, status: 'unavailable', sources: value.sources.map(s => ({ ...s, tip: null })), held: requested.map(txid => ({ txid, reason: 'source-error' })), scan: params.scanCompany ? { complete: false, txids: [] } : null };
  }

  // 출처별로 미리 받은 거래(주소 목록에 정규화된 전체 거래가 들어 있다) — 같은 거래를 두 번 묻지 않는다.
  const known: [Map<string, NormalizedTx>, Map<string, NormalizedTx>] = [new Map(), new Map()];
  const own = new Set<string>();
  const related = new Set<string>();
  const listBoth = async (address: string, mark: (tx: NormalizedTx) => boolean) => {
    const lists = await Promise.allSettled([a.addressTransactions(address), b.addressTransactions(address)]);
    let complete = true;
    const found: Set<string>[] = [new Set(), new Set()];
    lists.forEach((r, i) => {
      if (r.status !== 'fulfilled') { complete = false; return; }
      if (!r.value.complete) complete = false;
      for (const tx of r.value.txs) { known[i].set(tx.txid, tx); if (mark(tx)) found[i].add(tx.txid); }
    });
    return { complete, union: new Set([...found[0], ...found[1]]), equal: found[0].size === found[1].size && [...found[0]].every(t => found[1].has(t)) };
  };

  const ours = await listBoth(params.walletAddress, tx => isDirectPayment(tx.outputs, companyScripts, gameIndex));
  if (!ours.complete) value.status = 'partial';
  ours.union.forEach(t => { own.add(t); related.add(t); });
  for (const t of params.outboxTxids ?? []) if (HASH.test(t)) { own.add(t); related.add(t); }

  if (params.scanCompany && value.scan) {
    const scanned = new Set<string>();
    let complete = allowlist.length > 0;
    for (const entry of allowlist) {
      const r = await listBoth(entry.address, tx => isDirectPayment(tx.outputs, companyScripts, gameIndex));
      if (!r.complete || !r.equal) complete = false;
      r.union.forEach(t => { scanned.add(t); related.add(t); });
    }
    value.scan = { complete, txids: complete ? [...scanned].sort() : [] };
    if (!complete) value.status = 'partial';
  }

  const candidates = [...new Set([...requested, ...related])];
  if (candidates.length > DIRECT_HISTORY_MAX) value.status = 'partial';
  const agreed: NormalizedTx[] = [];
  for (const txid of candidates.slice(0, DIRECT_HISTORY_MAX)) {
    let pair: [NormalizedTx | null, NormalizedTx | null];
    try {
      pair = await Promise.all([0, 1].map(async i => known[i as 0 | 1].get(txid) ?? (i === 0 ? a : b).transaction(txid))) as [NormalizedTx | null, NormalizedTx | null];
      pair = pair.map(tx => tx === null ? null : normalizeTx(tx, txid)) as [NormalizedTx | null, NormalizedTx | null];
    } catch { value.held.push({ txid, reason: 'source-error' }); continue; }
    const [x, y] = pair;
    if (x === null && y === null) { if (requested.includes(txid) || own.has(txid)) value.missing.push(txid); continue; }
    if (x === null || y === null || !same(x, y)) { value.held.push({ txid, reason: 'source-disagreement' }); continue; }
    // 확정 거래인데 어느 출처의 tip 보다 높은 블록이면 앞뒤가 맞지 않는다 → 보류. (확인 수는 게임이 낮은 tip 으로 센다.)
    if (x.blockHeight !== null && x.blockHeight > Math.min(value.sources[0].tip!.height, value.sources[1].tip!.height)) { value.held.push({ txid, reason: 'source-disagreement' }); continue; }
    // 게임이 묻지 않은 지갑 거래는 회사 결제일 때만 넘긴다(관계없는 지갑 거래를 게임에 보이지 않는다).
    if (!requested.includes(txid) && !isDirectPayment(x.outputs, companyScripts, gameIndex)) continue;
    agreed.push(x);
  }
  value.txs = agreed.sort(newestFirst);
  value.txids = value.txs.filter(tx => own.has(tx.txid) && isDirectPayment(tx.outputs, companyScripts, gameIndex)).map(tx => tx.txid);
  return value;
}

/* ── 참조 구현: 게임이 이 결과를 verifyDirectPurchases 의 sources 로 감싸는 법 ── */

/**
 * txs → 그 객체, missing → null(두 출처가 「없음」에 합의 = 재조직 회수 근거), 그 밖(held·모르는 txid) → throw
 * (= 검증기가 source-error 로 보류하고 절대 회수하지 않는다). 그룹은 원래 두 출처의 것이라 서로 다르다.
 */
export function walletCheckedSources(value: DirectHistoryValue) {
  const txs = new Map(value.txs.map(tx => [tx.txid, tx]));
  const missing = new Set(value.missing);
  return value.sources.map(s => ({
    id: 'wallet-' + s.id, group: s.group,
    async tip() { if (!s.tip) throw new Error('tip'); return s.tip; },
    async transaction(txid: string) { if (txs.has(txid)) return structuredClone(txs.get(txid)!); if (missing.has(txid)) return null; throw new Error('held'); },
    async addressTxids() { if (!value.scan?.complete) throw new Error('scan'); return { complete: true, txids: [...value.scan.txids] }; },
  }));
}
