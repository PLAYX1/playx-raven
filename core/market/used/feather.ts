/**
 * 믿음 「깃털」 — 결제를 확인한 후기만으로, 각자 폰이 같은 답을 낸다. 서버·점수·게이지 없음(대표 판정 12-05).
 *
 *   깃털 = min(30, max(0, G − 2·B))   (30 을 넘으면 「30+」)
 *   G = 마지막 후기가 「좋았어요」인 사람 수, B = 마지막 후기가 「아쉬웠어요」인 사람 수.
 *
 * 세는 규칙:
 *   - verifyReviews 를 통과한 후기 중 이 판매자 것, 그리고 결제(가격)가 1 RVN 이상인 것만.
 *   - 한 사람 한 표: 후기 열쇠(reviewer)가 같거나 구매자 주소(buyerAddress)가 같으면 한 사람으로 묶는다(이어지면 모두 하나).
 *     그 사람의 가장 마지막 후기(at, 같으면 id) 하나만 센다.
 *   - 같은 날(UTC, 결제 블록 시각)에는 새로 좋았어요 3명까지만 센다. 아쉬웠어요는 하루 한도 없음.
 *   - 좋았어요만 빼는 경우(아쉬웠어요는 절대 빼지 않는다):
 *     (가) 판매자 받는 주소가 결제 뒤에 그 구매자 주소로 판매자 몫 이상을 한 거래로 되돌려 보냈다.
 *     (나) 결제 전에 그 구매자 주소를 판매자 받는 주소가 직접(한 단계) 채워 주었다.
 *     (다) 그 구매자 주소의 장부 기록을 끝까지 못 봤다(complete:false · 기록 없음 · 입력 주소 모름).
 *     주소 기록(histories)을 아예 넘기지 않으면 (가)~(다)를 보지 않는다 — 넘기면 기록 없는 주소는 (다)로 뺀다.
 * 넣지 않는 것: 판매자 자기 표시 「팔렸어요」 수, 신고, 금액 크기, 가입 기간, 답장 속도(「답이 빨라요」 칩 수로 대신).
 * 정렬·거르기·추천에 쓰지 않는다. 물건을 보증하지 않는다. 순수 함수 — 읽기·키·서명·송금 없음.
 */
import type { NormalizedTx } from '../../game-pay/direct-history';
import { addressToScriptPubKey } from '../../wallet-offline/script';
import { bytesToHex } from '../../playx-asset-proof/crypto';
import { splitPaymentSats } from './deal';
import { REVIEW_CHIPS, type ReviewChip, type UsedReview } from './review';

export const FEATHER_MAX = 30;
/** 이 가격(사토시) 이상 결제한 후기만 센다 = 1 RVN. */
export const FEATHER_MIN_PRICE_SATS = 100_000_000;
/** 하루(UTC)에 새로 세는 좋았어요 사람 수 한도. */
export const FEATHER_DAILY_GOOD_CAP = 3;
/** 아쉬웠어요 한 사람이 빼는 깃털 수. */
export const FEATHER_BAD_WEIGHT = 2;
export const FEATHER_NONE_TEXT = '아직 후기 없어요';
export const FEATHER_NOTE = '물건을 보증하지 않아요. 열쇠는 새로 만들 수 있어요.';
const DAY_MS = 86_400_000;

/** 후기 하나의 결제 사실(그 후기 txid 의 거래). blockTime = 밀리초(NormalizedTx.blockTime 그대로). */
export type FeatherPayment = {
  txid: string;
  /** 그 결제로 산 가격(사토시) — 1 RVN 이상만 센다. */
  priceSats: number;
  /** 판매자 받는 주소로 간 몫(사토시). 없으면 priceSats 의 판매자 몫(가격 − 1%)으로 본다. (가) 판정에 쓴다. */
  sellerShareSats?: number;
  /** 결제 거래가 블록에 들어간 시각(밀리초). */
  blockTime: number;
};
/** 구매자 주소의 장부 기록(ChainReader.addressTransactions 결과 그대로). */
export type FeatherAddressHistory = { complete: boolean; txs: readonly NormalizedTx[] };
export type FeatherReview = Pick<UsedReview, 'id' | 'reviewer' | 'seller' | 'txid' | 'rating' | 'chips' | 'at' | 'buyerAddress'> & {
  listing?: { payTo?: string };
};
export type FeatherInput = {
  seller: string;
  /** verifyReviews 결과(결제 확인을 통과한 것만 넘긴다). */
  reviews: readonly FeatherReview[];
  /** txid → 결제 사실. 사실이 없는 후기는 세지 않는다. */
  payments: ReadonlyMap<string, FeatherPayment> | readonly FeatherPayment[];
  /** 구매자 주소 → 장부 기록. 넘기면 좋았어요 빼기 (가)~(다)를 본다. */
  histories?: ReadonlyMap<string, FeatherAddressHistory>;
  /** 판매자 받는 주소들(후기에 실린 판매글 payTo 에 더해). */
  sellerAddresses?: readonly string[];
  /** 'checking' = 아직 확인 중 → 아무것도 보이지 않는다. */
  state?: 'checking';
};
export type FeatherExcluded = 'refunded' | 'funded_by_seller' | 'history_incomplete' | 'daily_cap';
export type FeatherState = 'checking' | 'none' | 'ok';
export type Feather = {
  state: FeatherState;
  /** 0~30. */
  feathers: number;
  /** 'ok' = 「30+」 또는 숫자, 'none' = 「아직 후기 없어요」, 'checking' = '' (보이지 않음). */
  display: string;
  /** 센 좋았어요 사람 수(빼기·하루 한도 뒤). */
  good: number;
  /** 센 아쉬웠어요 사람 수 — 1 이상이면 「아쉬워요 B」를 항상 같이 보인다. */
  bad: number;
  /** 센 사람들의 마지막 후기에서 많이 고른 짧은 말 3개(같으면 목록 순서). */
  chips: { chip: ReviewChip; count: number }[];
  /** 센 사람 중 「답이 빨라요」를 고른 수. */
  fastReply: number;
  /** 뺀 좋았어요 — 후기 id 와 까닭(화면 안내·시험용). */
  excluded: { id: string; reason: FeatherExcluded }[];
};

const EMPTY = (state: FeatherState): Feather => ({ state, feathers: 0, display: state === 'none' ? FEATHER_NONE_TEXT : '', good: 0, bad: 0, chips: [], fastReply: 0, excluded: [] });

function scriptOf(address: string): string | null {
  try { return bytesToHex(addressToScriptPubKey(address)); } catch { return null; }
}
const atomsOf = (s: string): bigint => (/^\d{1,19}$/.test(s) ? BigInt(s) : 0n);
const later = (a: { at: number; id: string }, b: { at: number; id: string }) => a.at > b.at || (a.at === b.at && a.id > b.id);

/**
 * 판매자와 묶인 구매자인가 (가)~(다). null = 묶이지 않음. 깃털·음악 주간 차트(core/market/music-chart)가 같이 쓴다.
 * buyerAddress = 구매자 주소, pay = 그 결제 사실, sellerAddrs = 판매자 받는 주소들, history = 구매자 주소 장부.
 */
export function sellerLinkOf(buyerAddress: string, pay: FeatherPayment, sellerAddrs: ReadonlySet<string>, history: FeatherAddressHistory | undefined): FeatherExcluded | null {
  if (!history || history.complete !== true || !Array.isArray(history.txs)) return 'history_incomplete';
  const buyerScript = scriptOf(buyerAddress);
  if (!buyerScript) return 'history_incomplete';
  let share: bigint;
  try { share = BigInt(pay.sellerShareSats ?? splitPaymentSats(pay.priceSats).toSeller); } catch { return 'history_incomplete'; }
  let funded = false, refunded = false;
  for (const t of history.txs) {
    if (!t || t.txid === pay.txid) continue;
    const outs: NormalizedTx['outputs'] = Array.isArray(t.outputs) ? t.outputs : [];
    const toBuyer = outs.filter(o => o && o.scriptHex === buyerScript).reduce((sum, o) => sum + atomsOf(o.atoms), 0n);
    if (toBuyer === 0n) continue;
    if (t.inputAddresses === undefined) return 'history_incomplete'; // 누가 보냈는지 모름
    // 12-06 「받고 나서 넘기기」 공동 잠금 거래: 구매자도 입력에 있고 P2SH(잠금) 출력이 있으면 구매자 잔돈일 뿐 — 판매자가 채워 준 게 아니다.
    if (t.inputAddresses.includes(buyerAddress) && outs.some(o => o && /^a914[0-9a-f]{40}87$/.test(o.scriptHex))) continue;
    if (!t.inputAddresses.some((a: string) => sellerAddrs.has(a))) continue;
    // 대기열(blockTime 없음)은 결제 뒤로 본다.
    const isAfter = typeof t.blockTime !== 'number' || t.blockTime > pay.blockTime;
    const isBefore = typeof t.blockTime === 'number' && t.blockTime < pay.blockTime;
    if (isAfter && toBuyer >= share) refunded = true;
    if (isBefore) funded = true;
  }
  return refunded ? 'refunded' : funded ? 'funded_by_seller' : null;
}

/**
 * 한 사람 묶기(union-find) — 줄 i 의 이름표(열쇠·주소…)가 하나라도 겹치면 같은 사람(이어지면 모두 하나).
 * 돌려주는 find(i) = 그 사람 대표 줄 번호(묶음에서 가장 작은 번호 — 입력 순서만으로 정해진다).
 */
export function groupPeople(labels: readonly (readonly string[])[]): (i: number) => number {
  const parent = labels.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const union = (a: number, b: number) => { const x = find(a), y = find(b); if (x !== y) parent[Math.max(x, y)] = Math.min(x, y); };
  const first = new Map<string, number>();
  labels.forEach((ls, i) => { for (const l of ls) { const j = first.get(l); if (j === undefined) first.set(l, i); else union(j, i); } });
  return find;
}

/** 판매자 깃털. reviews = verifyReviews 결과, payments = 그 후기들 결제 사실. */
export function featherOf(input: FeatherInput): Feather {
  if (input.state === 'checking') return EMPTY('checking');
  const payments = input.payments instanceof Map
    ? input.payments as ReadonlyMap<string, FeatherPayment>
    : new Map((input.payments as readonly FeatherPayment[]).map(p => [p.txid, p] as const));

  // 1 RVN 이상 결제 확인된 이 판매자 후기만.
  const rows: { r: FeatherReview; pay: FeatherPayment }[] = [];
  const seenId = new Set<string>();
  for (const r of input.reviews) {
    if (!r || r.seller !== input.seller || seenId.has(r.id)) continue;
    const pay = payments.get(r.txid);
    if (!pay || !Number.isSafeInteger(pay.priceSats) || pay.priceSats < FEATHER_MIN_PRICE_SATS || !Number.isFinite(pay.blockTime)) continue;
    if (r.rating !== 'good' && r.rating !== 'bad') continue;
    seenId.add(r.id);
    rows.push({ r, pay });
  }
  if (rows.length === 0) return EMPTY('none');

  // 한 사람 한 표 — 열쇠·주소로 묶기(union-find).
  const find = groupPeople(rows.map(({ r }) => [`k:${r.reviewer}`, `a:${r.buyerAddress}`]));
  const latest = new Map<number, number>();
  rows.forEach(({ r }, i) => { const root = find(i), cur = latest.get(root); if (cur === undefined || later(r, rows[cur].r)) latest.set(root, i); });

  const sellerAddrs = new Set<string>(input.sellerAddresses ?? []);
  for (const { r } of rows) if (r.listing?.payTo) sellerAddrs.add(r.listing.payTo);

  const counted: FeatherReview[] = [];
  const excluded: Feather['excluded'] = [];
  const goods: { r: FeatherReview; pay: FeatherPayment }[] = [];
  let bad = 0;
  for (const i of latest.values()) {
    const { r, pay } = rows[i];
    if (r.rating === 'bad') { bad++; counted.push(r); continue; }
    if (input.histories) {
      const why = sellerLinkOf(r.buyerAddress, pay, sellerAddrs, input.histories.get(r.buyerAddress));
      if (why) { excluded.push({ id: r.id, reason: why }); continue; }
    }
    goods.push({ r, pay });
  }
  // 하루(UTC) 3명 — 그날 먼저 결제한 사람부터.
  goods.sort((a, b) => a.pay.blockTime - b.pay.blockTime || (a.r.id < b.r.id ? -1 : 1));
  const perDay = new Map<number, number>();
  let good = 0;
  for (const { r, pay } of goods) {
    const day = Math.floor(pay.blockTime / DAY_MS), n = perDay.get(day) ?? 0;
    if (n >= FEATHER_DAILY_GOOD_CAP) { excluded.push({ id: r.id, reason: 'daily_cap' }); continue; }
    perDay.set(day, n + 1); good++; counted.push(r);
  }
  if (good === 0 && bad === 0) return { ...EMPTY('none'), excluded };

  const raw = Math.max(0, good - FEATHER_BAD_WEIGHT * bad);
  const feathers = Math.min(FEATHER_MAX, raw);
  const counts = new Map<ReviewChip, number>();
  for (const r of counted) for (const c of new Set(r.chips)) counts.set(c, (counts.get(c) ?? 0) + 1);
  const chips = [...counts].map(([chip, count]) => ({ chip, count }))
    .sort((a, b) => b.count - a.count || REVIEW_CHIPS.indexOf(a.chip) - REVIEW_CHIPS.indexOf(b.chip)).slice(0, 3);
  return { state: 'ok', feathers, display: raw > FEATHER_MAX ? `${FEATHER_MAX}+` : String(feathers), good, bad, chips, fastReply: counts.get('fast_reply') ?? 0, excluded };
}
