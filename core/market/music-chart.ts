/**
 * 음악 주간 차트 「주간 많이 산 곡」 — 12-05 페이블 판정(대표 확정) 그대로. 서버 집계 없음: 각 폰이 릴레이 글 + 체인 기록으로 같은 답을 낸다.
 *
 * 세는 것 = 그 주(UTC 월 00:00 ~ 다음 월 00:00, 블록 시각)에 체인에서 확인된 1 RVN 이상 구매의 「서로 다른 구매자 수」.
 *   금액 합·재생·좋아요는 세지 않는다(탈중앙이라 재생·좋아요는 검증할 수 없다).
 *   구매자 = 곡 자산을 받은 주소 + 값을 낸 입력 주소들. 주소가 겹치면 한 사람(깃털과 같은 묶기 groupPeople).
 *   판매자와 묶인 구매자는 뺀다(깃털 sellerLinkOf 재사용): 판매자 주소가 산 것 · 판매자가 결제 뒤 몫 이상 되돌림 ·
 *   판매자가 결제 전에 직접 채워 줌 · (주소 장부를 넘겼는데) 그 장부를 끝까지 못 봄.
 * 보여 주는 것 = 끝난 지난주 확정판만(실시간 순위 없음). 동점 = 첫 구매 블록이 빠른 곡이 먼저.
 * 문턱 = 그 주 구매자 10명 이상 AND 곡 5개 이상. 미달이면 같은 탭에 「새로 올라온 곡」(최신순, 올린 사람마다 2곡까지) — 빈 차트는 없다.
 *
 * 장르별(12-17): 같은 세기에서 그 장르 곡만 남긴다. 문턱(구매자 10명 · 곡 5개)은 그 장르 안에서 다시 본다 — 미달이면 그 장르의 「새로 올라온 곡」.
 *   판매자 묶임·같은 사람 묶기는 장르로 나누기 **전** 전체 구매로 판정한다(다른 장르 곡의 받는 주소로 산 판매자 자신이 빠져나가지 않게).
 *
 * 🔴 순위에 상·PX·깃털·노출 혜택을 붙이지 않는다. 검색·선반은 최신순 그대로, 검색 결과에 순위 배지 없음.
 *   (보상을 다는 순간 「자기 곡 자기 사기」 조작 동기가 생긴다 — 사용자가 적을 때 2~3건이면 1위.)
 *
 * 구매가 어떻게 생기나(지금 코드 기준):
 *   · 릴레이 장터 맞교환(relay-market — kind 30402, 데스크탑 swap.rs): 한 거래에 [판매자 자산 입력, 구매자 RVN 입력…] →
 *     [판매자 값 → 글의 pay 주소, 곡 자산 → 구매자, 개발비 1% → 플랫폼, 거스름돈]. 값과 곡이 한 거래에 함께 있다 = 이 파일이 세는 것.
 *   · 앱 안 주문(wallet-order — 서버 견적)·창작 상품 직접 결제(creator/purchase — RVDP 메모): 값만 먼저 가고 곡(권리)은 판매자 데스크탑이 따로 보낸다.
 *     값과 곡이 다른 거래라 지금은 세지 않는다(남은 일 — 「전달 거래」로 잇기).
 *   · 12-17 다시 봄: 폰·데스크탑에서 상품 문서(rv-product)로 올린 곡도 아직 세지 않는다. 받는 주소가 판매자 지갑 주소 하나라 곡·책·물건 값이 한 주소로 모이고,
 *     거래의 RVLT 메모는 주문 원문(일회용 값 포함)의 해시라 바깥에서는 어느 상품인지 알 수 없다. productVerifier 로 이으면 책을 산 돈이 노래 순위로 세어진다.
 *     이으려면 곡마다 다른 받는 주소(payTo)와 공개 곡 목록이 먼저 필요하다. 운영자 곡 목록(catalog.json)의 live 곡은 주소가 곡마다 달라 지금도 센다.
 * 순수 함수 — 읽기·키·서명·송금 없음. 릴레이·체인 읽기는 부르는 쪽(phone/screens/musicChartSession.ts)이 한다.
 */
import type { NormalizedTx } from '../game-pay/direct-history';
import { scriptAsset } from '../wallet-offline/assets';
import { addressToScriptPubKey, RVN_P2PKH_VERSION } from '../wallet-offline/script';
import { encodeBase58Check } from '../wallet-offline/base58check';
import { bytesToHex, hexToBytes } from '../playx-asset-proof/crypto';
import { PLATFORM_ADDRESS } from './auction';
import { genresPresent, isMusicGenre, musicGenreOf, type MusicGenre } from '../creator/music-genre';
import { splitPaymentSats } from './used/deal';
import { FEATHER_MIN_PRICE_SATS, groupPeople, sellerLinkOf, type FeatherAddressHistory, type FeatherExcluded } from './used/feather';

export const WEEK_MS = 7 * 86_400_000;
/** 그 주 서로 다른 구매자가 이만큼 이상이어야 순위를 보인다. */
export const CHART_MIN_BUYERS = 10;
/** 그 주 산 사람이 있는 곡이 이만큼 이상이어야 순위를 보인다. */
export const CHART_MIN_SONGS = 5;
/** 이 값(사토시) 이상 구매만 센다 = 1 RVN(깃털과 같다). */
export const CHART_MIN_PRICE_SATS = FEATHER_MIN_PRICE_SATS;
/** 순위에 보이는 곡 수. */
export const CHART_MAX_ROWS = 20;
/** 「새로 올라온 곡」 — 올린 사람마다 이만큼까지, 모두 이만큼까지. */
export const NEW_SONGS_PER_ISSUER = 2;
export const NEW_SONGS_MAX = 10;

/** 1970-01-01 은 목요일 — 월요일 00:00 UTC 로 맞추는 어긋남(4일). */
const MONDAY_SHIFT = 4 * 86_400_000;
/** ms 가 든 주의 시작(월요일 00:00:00.000 UTC). */
export function weekStartUtc(ms: number): number {
  return Math.floor((ms - MONDAY_SHIFT) / WEEK_MS) * WEEK_MS + MONDAY_SHIFT;
}
export type ChartWeek = { start: number; end: number };
/** 보여 줄 주 = 지금 주 바로 앞의 끝난 주. [start, end) — end 는 이번 주 월요일 00:00 UTC. */
export function chartWeekOf(nowMs: number): ChartWeek {
  const end = weekStartUtc(nowMs);
  return { start: end - WEEK_MS, end };
}
export const inWeek = (week: ChartWeek, ms: number): boolean => ms >= week.start && ms < week.end;

/** 차트에 오를 수 있는 곡 — 릴레이 장터 음악 글에서. song = 곡 열쇠(자산 이름, 번호표 `ROOT#n` 은 ROOT). */
export type ChartSong = {
  song: string;
  /** 올린 사람(릴레이 글 pubkey). 「새로 올라온 곡」 사람마다 2곡, 운영자 표시에 쓴다. */
  issuer: string;
  title: string;
  /** 판매자 받는 주소들(글의 pay). */
  payTo: readonly string[];
  /** 처음 올린 시각(초, 글 published_at). */
  publishedAt: number;
  image?: string | null;
  sellerName?: string;
  /**
   * 상품 판매(X 판매 v1 — 「곡 파일 + 듣는 권리」) 받는 주소. 곡마다 다른 주소라 받은 주소만으로 어느 곡인지 안다(song-sale-rules SongEntry.payTo).
   * 결제 한 거래 = [판매자 값−1% → 이 주소, 1% → 플랫폼 주소]. 곡(열쇠) 전달은 판매자 데스크탑이 나중에 — 차트는 결제 거래만 본다.
   */
  productPayTo?: readonly string[];
  /** 운영자가 만든 곡 — 목록이 직접 말할 때(상품 목록 byOperator). 없으면 isOperator(issuer). */
  operator?: boolean;
  /** 장르(판매자가 고른 값). 없으면 「기타」. */
  genre?: MusicGenre;
  /** 12-17 종류. 없으면 노래. 책·파일은 product-chart.ts 가 넣는다. */
  kind?: ChartKind;
  /** 12-17 이 상품이 파는 값(원자 단위, 확인된 판마다). 있으면 결제 합계가 이 중 하나와 **정확히** 같을 때만 센다. */
  prices?: readonly string[];
  /** 12-17 그 밖에 판매자 것으로 확인된 주소(가게 주소·다른 상품의 받는 주소) — 여기서 낸 돈은 구매로 세지 않는다. */
  sellerAddrs?: readonly string[];
};
export type ChartKind = 'music' | 'book' | 'digital';
export const chartKindOf = (s: Pick<ChartSong, 'kind'> | undefined): ChartKind => s?.kind ?? 'music';
/** 구매 한 건(주장) — 이 곡을 이 거래로 샀다. 믿지 않는다: verifier 가 체인 거래로 다시 확인한다. */
export type ChartPurchase = { song: string; txid: string };
/** 체인이 확인한 구매 사실. 없으면(null) 세지 않는다. */
export type ChartPayment = {
  txid: string;
  blockHeight: number;
  /** 블록 시각(ms). */
  blockTime: number;
  /** 값(사토시) — 맞교환 = 판매자 받는 주소로 간 RVN, 상품 판매 = 판매자 몫 + 이용료. */
  priceSats: number;
  /** 판매자 몫(사토시). 없으면 priceSats. (가) 되돌림 판정에 쓴다. */
  sellerShareSats?: number;
  /** 곡(자산)을 받은 주소 — 맞교환만. 상품 판매는 null(곡 열쇠는 나중에 따로 간다). */
  recipient: string | null;
  /** 값을 낸 입력 주소들(판매자 쪽 입력 뺌). */
  payers: readonly string[];
  /** 판매자 쪽 입력 주소(맞교환 입력 0번) — 판매자 주소로 본다. */
  sellerInputs: readonly string[];
};
export type ChartVerifier = (purchase: ChartPurchase, song: ChartSong) => ChartPayment | null;
/** 판매자 묶임 확인 — 구매자 주소마다 장부. 넘기지 않으면 판매자 주소 자체로 산 것만 뺀다. */
export type ChartSellerLinks = { histories?: ReadonlyMap<string, FeatherAddressHistory> };

export type ChartRow = { rank: number; song: string; title: string; issuer: string; buyers: number; firstBlock: number; operator: boolean; image?: string | null; sellerName?: string };
export type ChartExcluded = { txid: string; song: string; reason: FeatherExcluded | 'seller_address' | 'below_min' | 'unverified' | 'outside_week' | 'unknown_song' };
export type MusicChart = { week: ChartWeek; rows: ChartRow[]; buyers: number; songs: number; excluded: ChartExcluded[] };

/** 구매자 이름표 = 곡 받은 주소(맞교환) + 값 낸 입력 주소들. */
const buyerLabels = (pay: ChartPayment): string[] => [...new Set([...(pay.recipient ? [pay.recipient] : []), ...pay.payers])];
const songRoot = (asset: string): string => asset.split('#')[0];
const isOperatorFn = (f?: (issuer: string) => boolean) => (issuer: string) => { try { return f ? f(issuer) === true : false; } catch { return false; } };

/**
 * 주간 순위(문턱 보기 전). purchases 는 아무 순서여도 같은 답 — 안에서 txid 로 정렬하고 같은 거래는 한 번만 센다.
 */
export function musicChart(input: {
  week: ChartWeek;
  songs: readonly ChartSong[];
  purchases: readonly ChartPurchase[];
  verifier: ChartVerifier;
  sellerLinks?: ChartSellerLinks;
  isOperator?: (issuer: string) => boolean;
  /** 이 장르 곡만(없으면 전체). */
  genre?: MusicGenre;
  /** 이 종류만(없으면 전체). 장르와 같이 사람 묶기 뒤에 거른다. */
  kind?: ChartKind;
}): MusicChart {
  const { week } = input;
  const operator = isOperatorFn(input.isOperator);
  const songs = new Map<string, ChartSong>();
  for (const s of [...input.songs].sort((a, b) => a.publishedAt - b.publishedAt || (a.issuer < b.issuer ? -1 : a.issuer > b.issuer ? 1 : 0))) {
    const key = songRoot(s.song);
    if (!songs.has(key)) songs.set(key, { ...s, song: key });
  }
  // 올린 사람마다 받는 주소 전부 — 한 판매자의 다른 곡 주소로 산 것도 판매자 자신.
  const issuerAddrs = new Map<string, Set<string>>();
  for (const s of songs.values()) { const set = issuerAddrs.get(s.issuer) ?? new Set<string>(); [...s.payTo, ...(s.productPayTo ?? []), ...(s.sellerAddrs ?? [])].forEach(a => set.add(a)); issuerAddrs.set(s.issuer, set); }

  const excluded: ChartExcluded[] = [];
  const counted: { song: string; pay: ChartPayment }[] = [];
  const seen = new Set<string>();
  const claims = [...input.purchases].sort((a, b) => (a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : a.song < b.song ? -1 : a.song > b.song ? 1 : 0));
  for (const c of claims) {
    const key = songRoot(c.song);
    if (seen.has(c.txid)) continue; // 한 거래 = 한 구매(같은 거래를 두 곡으로 주장해도 처음 것만)
    const song = songs.get(key);
    if (!song) { excluded.push({ txid: c.txid, song: key, reason: 'unknown_song' }); continue; }
    let pay: ChartPayment | null = null;
    try { pay = input.verifier(c, song); } catch { pay = null; }
    if (!pay || pay.txid !== c.txid || !Number.isSafeInteger(pay.priceSats) || !Number.isFinite(pay.blockTime)) { excluded.push({ txid: c.txid, song: key, reason: 'unverified' }); continue; }
    seen.add(c.txid);
    if (!inWeek(week, pay.blockTime)) { excluded.push({ txid: c.txid, song: key, reason: 'outside_week' }); continue; }
    if (pay.priceSats < CHART_MIN_PRICE_SATS) { excluded.push({ txid: c.txid, song: key, reason: 'below_min' }); continue; }
    const sellerAddrs = new Set<string>([...(issuerAddrs.get(song.issuer) ?? []), ...pay.sellerInputs]);
    const buyerAddrs = buyerLabels(pay);
    if (!buyerAddrs.length) { excluded.push({ txid: c.txid, song: key, reason: 'unverified' }); continue; }
    if (buyerAddrs.some(a => sellerAddrs.has(a))) { excluded.push({ txid: c.txid, song: key, reason: 'seller_address' }); continue; }
    const histories = input.sellerLinks?.histories;
    if (histories) {
      const feather = { txid: pay.txid, priceSats: pay.priceSats, sellerShareSats: pay.sellerShareSats ?? pay.priceSats, blockTime: pay.blockTime };
      let why: FeatherExcluded | null = null;
      for (const a of [...new Set(buyerAddrs)]) { why = sellerLinkOf(a, feather, sellerAddrs, histories.get(a)); if (why) break; }
      if (why) { excluded.push({ txid: c.txid, song: key, reason: why }); continue; }
    }
    counted.push({ song: key, pay });
  }

  // 한 사람 = 주소가 겹치는 구매들(받은 주소·낸 주소).
  const find = groupPeople(counted.map(({ pay }) => buyerLabels(pay)));
  const people = new Set<number>();
  const perSong = new Map<string, { people: Set<number>; first: { h: number; txid: string } }>();
  counted.forEach(({ song, pay }, i) => {
    if (input.kind && chartKindOf(songs.get(song)) !== input.kind) return;
    if (input.genre && musicGenreOf(songs.get(song)?.genre) !== input.genre) return;
    const who = find(i);
    people.add(who);
    const cur = perSong.get(song);
    const at = { h: pay.blockHeight, txid: pay.txid };
    if (!cur) perSong.set(song, { people: new Set([who]), first: at });
    else {
      cur.people.add(who);
      if (at.h < cur.first.h || (at.h === cur.first.h && at.txid < cur.first.txid)) cur.first = at;
    }
  });
  const ranked = [...perSong].sort(([sa, a], [sb, b]) =>
    b.people.size - a.people.size || a.first.h - b.first.h || (a.first.txid < b.first.txid ? -1 : a.first.txid > b.first.txid ? 1 : 0) || (sa < sb ? -1 : 1));
  const rows: ChartRow[] = ranked.slice(0, CHART_MAX_ROWS).map(([key, v], i) => {
    const s = songs.get(key)!;
    return { rank: i + 1, song: key, title: s.title, issuer: s.issuer, buyers: v.people.size, firstBlock: v.first.h, operator: s.operator ?? operator(s.issuer), image: s.image, sellerName: s.sellerName };
  });
  return { week, rows, buyers: people.size, songs: perSong.size, excluded };
}

/** 문턱 — 그 주 구매자 10명 이상 AND 곡 5개 이상. */
export const chartOpen = (chart: Pick<MusicChart, 'buyers' | 'songs'>): boolean => chart.buyers >= CHART_MIN_BUYERS && chart.songs >= CHART_MIN_SONGS;

export type NewSongRow = { song: string; title: string; issuer: string; publishedAt: number; operator: boolean; image?: string | null; sellerName?: string };
/** 「새로 올라온 곡」 — 최신순(같으면 곡 이름), 올린 사람마다 2곡, 모두 10곡. */
export function newSongs(songs: readonly ChartSong[], options: { isOperator?: (issuer: string) => boolean; max?: number; genre?: MusicGenre; kind?: ChartKind } = {}): NewSongRow[] {
  const operator = isOperatorFn(options.isOperator);
  const max = options.max ?? NEW_SONGS_MAX;
  const sorted = [...songs].sort((a, b) => b.publishedAt - a.publishedAt || (songRoot(a.song) < songRoot(b.song) ? -1 : songRoot(a.song) > songRoot(b.song) ? 1 : 0));
  const perIssuer = new Map<string, number>(), seen = new Set<string>(), out: NewSongRow[] = [];
  for (const s of sorted) {
    const key = songRoot(s.song);
    if (seen.has(key) || (options.kind && chartKindOf(s) !== options.kind) || (options.genre && musicGenreOf(s.genre) !== options.genre)) continue;
    const n = perIssuer.get(s.issuer) ?? 0;
    if (n >= NEW_SONGS_PER_ISSUER) continue;
    seen.add(key); perIssuer.set(s.issuer, n + 1);
    out.push({ song: key, title: s.title, issuer: s.issuer, publishedAt: s.publishedAt, operator: s.operator ?? operator(s.issuer), image: s.image, sellerName: s.sellerName });
    if (out.length >= max) break;
  }
  return out;
}

export type MusicChartView = (
  | { mode: 'chart'; week: ChartWeek; rows: ChartRow[]; buyers: number; songs: number }
  | { mode: 'new'; week: ChartWeek; rows: NewSongRow[]; buyers: number; songs: number }
) & {
  /** 곡이 있는 장르마다의 같은 보기(장르가 둘 이상일 때만 — musicChartViews). */
  byGenre?: Partial<Record<MusicGenre, MusicChartView>>;
};
/** 탭 하나가 보일 것 — 문턱을 넘으면 순위, 아니면 「새로 올라온 곡」. 빈 차트는 없다. */
export function musicChartView(input: Parameters<typeof musicChart>[0]): MusicChartView {
  const chart = musicChart(input);
  if (chartOpen(chart) && chart.rows.length > 0) return { mode: 'chart', week: chart.week, rows: chart.rows, buyers: chart.buyers, songs: chart.songs };
  return { mode: 'new', week: chart.week, rows: newSongs(input.songs, { isOperator: input.isOperator, genre: input.genre, kind: input.kind }), buyers: chart.buyers, songs: chart.songs };
}
/** 전체 + 장르별 보기. 장르가 하나뿐이면(아무도 안 골랐으면 모두 「기타」) byGenre 를 붙이지 않는다 — 전체와 같은 것을 두 번 보이지 않는다. */
export function musicChartViews(input: Omit<Parameters<typeof musicChart>[0], 'genre'>): MusicChartView {
  const all = musicChartView(input), genres = genresPresent(input.songs.filter(s => !input.kind || chartKindOf(s) === input.kind).map(s => musicGenreOf(s.genre)));
  if (genres.length < 2) return all;
  return { ...all, byGenre: Object.fromEntries(genres.map(genre => [genre, musicChartView({ ...input, genre })])) };
}

// ── 체인 확인 ───────────────────────────────────────────────────────────────────────────────

const scriptHexOf = (address: string): string | null => { try { return bytesToHex(addressToScriptPubKey(address)); } catch { return null; } };
const atomsOf = (s: string): bigint => (/^\d{1,19}$/.test(s) ? BigInt(s) : 0n);
/** 자산 출력 스크립트에서 받는 주소(P2PKH 해시) + 자산 이름. 자산 출력이 아니면 null. */
function assetOutput(scriptHex: string): { to: string; name: string } | null {
  try {
    const bytes = hexToBytes(scriptHex);
    const a = scriptAsset(bytes);
    if (!a) return null;
    return { to: encodeBase58Check(RVN_P2PKH_VERSION, bytes.subarray(3, 23)), name: a.name };
  } catch { return null; }
}

/**
 * 맞교환 구매 확인기 — txid → 체인 거래(ChainReader.transaction/addressTransactions 결과, inputAddresses 포함).
 * 맞으려면: 블록에 들어감 · 입력 주소를 다 앎 · 곡 자산(ROOT 또는 ROOT#…)이 판매자 아닌 주소로 감 · 글의 pay 주소로 RVN 이 감.
 * 입력 0번 = 판매자 자산 입력(swap.rs) → 판매자 주소로 보고 낸 사람에서 뺀다.
 */
export function swapVerifier(txs: ReadonlyMap<string, NormalizedTx>): ChartVerifier {
  return (purchase, song) => {
    const tx = txs.get(purchase.txid);
    if (!tx || tx.txid !== purchase.txid) return null;
    if (typeof tx.blockHeight !== 'number' || typeof tx.blockTime !== 'number' || !tx.blockHash) return null;
    const ins = tx.inputAddresses;
    if (!Array.isArray(ins) || ins.length < 2) return null;
    const payScripts = new Set(song.payTo.map(scriptHexOf).filter((s): s is string => !!s));
    let price = 0n, recipient: string | null = null;
    for (const o of Array.isArray(tx.outputs) ? tx.outputs : []) {
      if (!o) continue;
      if (payScripts.has(o.scriptHex)) { price += atomsOf(o.atoms); continue; }
      const a = assetOutput(o.scriptHex);
      if (a && songRoot(a.name) === song.song && !song.payTo.includes(a.to) && a.to !== ins[0]) recipient ??= a.to;
    }
    if (!recipient || price <= 0n || price > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    const sellerInputs = [ins[0]];
    const payers = [...new Set(ins.slice(1).filter(a => a !== ins[0]))];
    if (!payers.length) return null;
    return { txid: tx.txid, blockHeight: tx.blockHeight, blockTime: tx.blockTime, priceSats: Number(price), recipient, payers, sellerInputs };
  };
}

/**
 * 상품 판매 구매 확인기(X 판매 v1) — 결제 거래 하나만 본다(곡 열쇠 전달 거래는 필요 없다).
 * 맞으려면: 블록에 들어감 · 입력 주소를 다 앎 · 곡 받는 주소(productPayTo)로 판매자 몫 S · 플랫폼 주소로 이용료 F > 0 이고
 * F = splitPaymentSats(S+F).devFee(값 안의 1%, 내림·상한 — 중고·곡 판매와 같은 산식) · 값 S+F ≥ 1 RVN(문턱은 musicChart).
 * 이용료 출력이 없거나 틀리면 세지 않는다(레이븐볼트 결제가 아닌 그냥 보낸 돈). 구매자 = 값을 낸 입력 주소 전부.
 */
export function productVerifier(txs: ReadonlyMap<string, NormalizedTx>, feeAddress: string = PLATFORM_ADDRESS): ChartVerifier {
  const feeScript = scriptHexOf(feeAddress);
  return (purchase, song) => {
    const tx = txs.get(purchase.txid);
    if (!tx || tx.txid !== purchase.txid || !feeScript) return null;
    if (typeof tx.blockHeight !== 'number' || typeof tx.blockTime !== 'number' || !tx.blockHash) return null;
    const ins = tx.inputAddresses;
    if (!Array.isArray(ins) || ins.length < 1) return null;
    const sellerScripts = new Set((song.productPayTo ?? []).filter(a => a !== feeAddress).map(scriptHexOf).filter((x): x is string => !!x));
    if (!sellerScripts.size) return null;
    let seller = 0n, fee = 0n;
    for (const o of Array.isArray(tx.outputs) ? tx.outputs : []) {
      if (!o) continue;
      if (sellerScripts.has(o.scriptHex)) seller += atomsOf(o.atoms);
      else if (o.scriptHex === feeScript) fee += atomsOf(o.atoms);
    }
    const total = seller + fee;
    if (seller <= 0n || fee <= 0n || total > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    let expected: number;
    try { expected = splitPaymentSats(Number(total)).devFee; } catch { return null; }
    if (BigInt(expected) !== fee) return null;
    if (song.prices && !song.prices.includes(String(total))) return null; // 12-17 문서의 값과 다른 돈은 이 상품의 구매가 아니다
    const payers = [...new Set(ins)];
    return { txid: tx.txid, blockHeight: tx.blockHeight, blockTime: tx.blockTime, priceSats: Number(total), sellerShareSats: Number(seller), recipient: null, payers, sellerInputs: [] };
  };
}

/** 두 길 함께 — 곡의 상품 받는 주소로 간 거래는 상품 판매, 아니면 맞교환. */
export function chartVerifier(txs: ReadonlyMap<string, NormalizedTx>, feeAddress: string = PLATFORM_ADDRESS): ChartVerifier {
  const swap = swapVerifier(txs), product = productVerifier(txs, feeAddress);
  return (purchase, song) => {
    const tx = txs.get(purchase.txid);
    const productScripts = new Set((song.productPayTo ?? []).map(scriptHexOf).filter((x): x is string => !!x));
    const isProduct = !!tx && Array.isArray(tx.outputs) && tx.outputs.some(o => !!o && productScripts.has(o.scriptHex));
    return isProduct ? product(purchase, song) : swap(purchase, song);
  };
}

/**
 * 판매자 받는 주소 장부에서 구매 주장 모으기. (같은 답: 같은 장부면 같은 목록.)
 *   맞교환 = 글의 pay 주소 장부에서 그 곡 자산이 함께 나간 거래.
 *   상품 판매 = 곡 받는 주소(productPayTo) 장부에서 그 주소로 돈이 들어온 거래. 한 주소를 두 곡 이상이 쓰면 어느 곡인지 모르므로 세지 않는다.
 * histories = 받는 주소 → 장부. 돌려주는 txs 는 chartVerifier 에 그대로 넣는다.
 */
export function purchasesFromPayHistories(songs: readonly ChartSong[], histories: ReadonlyMap<string, FeatherAddressHistory>): { purchases: ChartPurchase[]; txs: Map<string, NormalizedTx> } {
  const purchases: ChartPurchase[] = [], txs = new Map<string, NormalizedTx>(), seen = new Set<string>();
  const productOwners = new Map<string, Set<string>>();
  for (const s of songs) for (const a of s.productPayTo ?? []) productOwners.set(a, new Set([...(productOwners.get(a) ?? []), songRoot(s.song)]));
  for (const s of songs) {
    const root = songRoot(s.song);
    for (const addr of s.productPayTo ?? []) {
      if (productOwners.get(addr)?.size !== 1) continue;
      const script = scriptHexOf(addr), h = histories.get(addr);
      if (!script || !h || !Array.isArray(h.txs)) continue;
      for (const tx of h.txs) {
        if (!tx || !Array.isArray(tx.outputs) || !tx.outputs.some((o: NormalizedTx['outputs'][number]) => !!o && o.scriptHex === script)) continue;
        txs.set(tx.txid, tx);
        const id = `${root}\n${tx.txid}`;
        if (!seen.has(id)) { seen.add(id); purchases.push({ song: root, txid: tx.txid }); }
      }
    }
    for (const pay of s.payTo) {
      const h = histories.get(pay);
      if (!h || !Array.isArray(h.txs)) continue;
      for (const tx of h.txs) {
        if (!tx || !Array.isArray(tx.outputs)) continue;
        if (!tx.outputs.some((o: NormalizedTx['outputs'][number]) => { const a = o && assetOutput(o.scriptHex); return !!a && songRoot(a.name) === root; })) continue;
        txs.set(tx.txid, tx);
        const id = `${root}\n${tx.txid}`;
        if (!seen.has(id)) { seen.add(id); purchases.push({ song: root, txid: tx.txid }); }
      }
    }
  }
  return { purchases, txs };
}

/**
 * 릴레이 음악 글 → 곡 목록. 팔린 글·판매 중 글 모두(산 기록은 팔린 글에 있다), 취소 글은 뺀다.
 * 같은 곡(자산 ROOT)·같은 올린 사람의 글은 하나로: 받는 주소는 모두, 처음 올린 시각은 가장 이른 것, 제목·그림은 가장 새 글.
 * 다른 사람이 같은 자산을 다시 올리면(되팔기) 처음 올린 사람 것만 곡으로 본다(올린 시각, 같으면 pubkey 순).
 */
export function chartSongsFromListings(listings: readonly { pubkey: string; asset: string; category: string; title: string; pay: string; publishedAt: number; createdAt: number; status: string; image?: string | null; genre?: MusicGenre }[], names?: ReadonlyMap<string, string>): ChartSong[] {
  const music = listings.filter(l => l && l.category === 'music' && l.status !== 'cancelled' && typeof l.asset === 'string' && l.asset.length > 0);
  const firstIssuer = new Map<string, { issuer: string; at: number }>();
  for (const l of music) {
    const root = songRoot(l.asset), cur = firstIssuer.get(root);
    if (!cur || l.publishedAt < cur.at || (l.publishedAt === cur.at && l.pubkey < cur.issuer)) firstIssuer.set(root, { issuer: l.pubkey, at: l.publishedAt });
  }
  const out = new Map<string, ChartSong & { newest: number; genreAt: number }>();
  for (const l of music) {
    const root = songRoot(l.asset);
    if (firstIssuer.get(root)?.issuer !== l.pubkey) continue;
    const cur = out.get(root);
    if (!cur) { out.set(root, { song: root, issuer: l.pubkey, title: l.title, payTo: [l.pay], publishedAt: l.publishedAt, image: l.image ?? null, sellerName: names?.get(l.pubkey), newest: l.createdAt, genreAt: l.genre ? l.createdAt : -1, ...(l.genre ? { genre: l.genre } : {}) }); continue; }
    const payTo = cur.payTo.includes(l.pay) ? cur.payTo : [...cur.payTo, l.pay].sort();
    const newer = l.createdAt > cur.newest;
    out.set(root, { ...cur, payTo, publishedAt: Math.min(cur.publishedAt, l.publishedAt), title: newer ? l.title : cur.title, image: newer ? (l.image ?? null) : cur.image, newest: Math.max(cur.newest, l.createdAt),
      // 장르는 처음 적은 것이 이긴다 — 주가 끝난 뒤 장르를 바꿔 다시 올려도 지난주 확정 순위가 다른 장르로 옮겨가지 않게(12-17 페이블).
      ...(l.genre && (cur.genreAt < 0 || l.createdAt < cur.genreAt) ? { genre: l.genre, genreAt: l.createdAt } : {}) });
  }
  return [...out.values()].map(({ newest: _n, genreAt: _g, ...s }) => s).sort((a, b) => (a.song < b.song ? -1 : 1));
}

/**
 * 곡 판매 목록(X 판매 v1 · release-site/songs/catalog.json, 검사 정본은 core/market/song-sale-rules readSongCatalog) → 곡 목록.
 * 여기서는 차트에 필요한 칸만 모양 검사한다: 판매 중(live)이고 받는 주소(payTo)가 있는 곡만. 곡 열쇠 = `song:<slug>`, 올린 사람 = `catalog:<가수>`.
 * 올린 시각이 목록에 없어서 목록 검토 날짜(reviewed)를 쓴다. 표지 = origin + cover.path.
 */
export function chartSongsFromSongCatalog(raw: unknown, origin: string): ChartSong[] {
  const c = raw as { version?: unknown; reviewed?: unknown; songs?: unknown } | null;
  if (!c || c.version !== 1 || !Array.isArray(c.songs)) return [];
  const at = typeof c.reviewed === 'string' && Number.isFinite(Date.parse(c.reviewed)) ? Math.floor(Date.parse(c.reviewed) / 1000) : 0;
  const out: ChartSong[] = [];
  for (const s of c.songs as Record<string, unknown>[]) {
    if (!s || s.status !== 'live' || typeof s.slug !== 'string' || !/^[a-z0-9-]{1,48}$/.test(s.slug)) continue;
    if (typeof s.payTo !== 'string' || !scriptHexOf(s.payTo) || s.payTo === PLATFORM_ADDRESS) continue;
    const cover = s.cover as { path?: unknown } | null;
    const image = cover && typeof cover.path === 'string' && /^\/songs\/cover\/[a-z0-9-]{1,64}\.(jpg|png)$/.test(cover.path) ? origin + cover.path : null;
    const singer = typeof s.singerEn === 'string' ? s.singerEn : '';
    out.push({ song: `song:${s.slug}`, issuer: `catalog:${singer}`, title: typeof s.titleKo === 'string' ? s.titleKo : s.slug, payTo: [], productPayTo: [s.payTo], publishedAt: at,
      image, sellerName: typeof s.singerKo === 'string' ? s.singerKo : singer, operator: s.byOperator === true, ...(isMusicGenre(s.genre) ? { genre: s.genre } : {}) });
  }
  return out;
}
