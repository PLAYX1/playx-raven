/**
 * 거래 후기 — 실제로 결제한 구매자만 남기고, 읽는 쪽이 공개 장부로 다시 확인한 후기만 센다. 서버 없음.
 *
 * 종류(kind) 31402 — 매개변수 교체형(30000~39999). 30402(판매글, NIP-99) 옆 번호로, NIP 목록에 쓰임이 없는 번호를 골랐다
 * (31990 = NIP-89 앱 안내, 1985 = NIP-32 라벨이라 피했다). 교체형이라 d 가 같으면 마지막 서명만 남는다 →
 * 구매자 한 명이 글 하나에 후기 하나(고쳐 쓰면 바뀐다).
 *
 * 후기 이벤트(구매자의 중고 장터 열쇠로 서명 — 판매글과 같은 파생 열쇠, screens/usedKey.ts):
 *   ["d", "<판매자>:<글 번호>"] ["t", "ravenvault-used-review"] ["a", "30402:<판매자>:<글 번호>"] ["e", <판매글 이벤트 번호>]
 *   ["p", <판매자>] ["txid", <결제 거래 번호>] ["rating", "good"|"bad"] ["chip", …]×0~3
 *   ["rvn_address", <구매자 지갑 주소>] ["rvn_proof", <그 주소 키의 signmessage, 문구 = rvnLinkMessage(주소, 후기 pubkey)>]
 *   content = JSON {"text": 한 줄(100자), "listing": <후기 쓸 때 본 판매글 서명 이벤트 통째>}
 * 판매글을 통째로 싣는 까닭: 판매자가 나중에 글을 내리거나 다시 서명해도 「그 글이 그 판매자 서명이었다」를 누구나 다시 확인한다.
 *
 * 판매자 답(한 번 — 교체형이라 고쳐 쓰면 바뀐다, 판매자 열쇠로 서명):
 *   ["d", "reply:<구매자>:<글 번호>"] ["t", "ravenvault-used-review-reply"] ["a", "30402:<판매자>:<글 번호>"] ["p", <구매자>]   content = 한 줄(100자)
 *
 * 읽을 때 세는 조건(verifyReviews):
 *   (가) 실린 판매글이 p(판매자) 서명이고 a·e 와 맞는다(parseReviewEvent).
 *   (나) 거래가 블록에 들어갔고, 그 판매글의 판매자 몫을 서명된 받는 주소(payTo)로 사토시까지 똑같이 보냈고,
 *        글을 올린 뒤(시계 차이 10분)이며, 그 거래의 입력에 후기에 서명된 구매자 주소가 있다(= 그 돈을 낸 사람).
 *   (다) 거래 번호 하나는 후기 하나에만(먼저 쓴 것).
 * 확인하지 못한 후기는 보이지 않는다. 판정은 화면 안내용이며 돈을 움직이지 않는다.
 */
import { USED_LISTING_KIND, USED_TAG, nostrEventId, parseListingEvent, verifiedListingPayTo, verifyNostrEvent, UsedListingError, type NostrEvent, type NostrSign, type UnsignedNostrEvent, type UsedListing } from './listing';
import { PAID_CLOCK_SKEW_SEC, txPaysListing, type NormalizedTx } from './paid';
import { mergeLatest } from './relay';
import { addressToScriptPubKey } from '../../wallet-offline/script';
import { decodeBase58Check } from '../../wallet-offline/base58check';
import { bytesToHex } from '../../playx-asset-proof/crypto';
import { rvnToSats } from './listing';
import { containsExactCoordinates } from './listing';

export const USED_REVIEW_KIND = 31402;
export const USED_REVIEW_TAG = 'ravenvault-used-review';
export const USED_REVIEW_REPLY_TAG = 'ravenvault-used-review-reply';
export const USED_REPORT_KIND = 1984;
export const REVIEW_TEXT_MAX = 100;
export const REVIEW_CHIPS_MAX = 3;
/** 고정된 짧은 말(고를 수만 있고 새로 만들 수 없다). 앞 다섯은 좋았을 때, 뒤 넷은 아쉬웠을 때 보인다. */
export const REVIEW_CHIPS = ['on_time', 'as_described', 'kind', 'fast_reply', 'good_price', 'slow_reply', 'late', 'not_as_described', 'unkind'] as const;
export type ReviewChip = typeof REVIEW_CHIPS[number];
export const REVIEW_CHIP_LABELS: Record<ReviewChip, string> = {
  on_time: '시간 약속을 잘 지켜요', as_described: '물건 상태가 설명과 같아요', kind: '친절해요', fast_reply: '답이 빨라요', good_price: '값이 알맞아요',
  slow_reply: '답이 늦어요', late: '약속 시간에 늦었어요', not_as_described: '물건 상태가 설명과 달라요', unkind: '말투가 불편했어요',
};
export const GOOD_CHIPS: readonly ReviewChip[] = ['on_time', 'as_described', 'kind', 'fast_reply', 'good_price'];
export const BAD_CHIPS: readonly ReviewChip[] = ['slow_reply', 'late', 'not_as_described', 'unkind'];
export type ReviewRating = 'good' | 'bad';

export type UsedReview = {
  /** 후기 이벤트 번호. */
  id: string;
  reviewer: string;
  seller: string;
  listingId: string;
  txid: string;
  rating: ReviewRating;
  chips: ReviewChip[];
  text: string;
  /** 후기 서명 시각(초). */
  at: number;
  /** 후기에 서명된 구매자 지갑 주소(서명 확인된 것). */
  buyerAddress: string;
  /** 실린 판매글(서명 확인된 것). */
  listing: UsedListing;
  /** 판매자 답(있을 때만, attachReplies). */
  reply?: { text: string; at: number };
};
export type UsedReviewReply = { id: string; seller: string; reviewer: string; listingId: string; text: string; at: number };
export type ReviewInput = { listingEvent: NostrEvent; txid: string; rating: ReviewRating; chips?: readonly string[]; text?: string; buyerAddress: string; buyerProof: string };

const HEX64 = /^[a-f0-9]{64}$/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const CONTROL = /[\u0000-\u001F\u007F]/;
const bad = (m = '거래 후기 형식이 올바르지 않아요.') => new UsedListingError('event', m, 'event');

/** 한 줄 글 정리 — 앞뒤 공백 제거, 100자(코드포인트) 이하, 제어 글자·좌표 금지. 틀리면 던진다. */
export function reviewText(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string' || LONE_SURROGATE.test(raw) || CONTROL.test(raw)) throw bad('한 줄 글에 쓸 수 없는 글자가 있어요.');
  const text = raw.trim();
  if ([...text].length > REVIEW_TEXT_MAX) throw bad(`한 줄 글은 ${REVIEW_TEXT_MAX}자 이내로 적어 주세요.`);
  if (containsExactCoordinates(text)) throw bad('정확한 위치(좌표·지도 링크)는 적지 마세요.');
  return text;
}
/** 고른 말 — 정해진 목록 안에서, 같은 것은 한 번, 3개까지. 틀리면 던진다. */
export function reviewChips(raw: readonly unknown[] | undefined): ReviewChip[] {
  const list = raw ?? [];
  if (!Array.isArray(list) || list.length > REVIEW_CHIPS_MAX) throw bad(`짧은 말은 ${REVIEW_CHIPS_MAX}개까지 고를 수 있어요.`);
  const out: ReviewChip[] = [];
  for (const c of list) {
    if (!(REVIEW_CHIPS as readonly unknown[]).includes(c)) throw bad('고를 수 없는 짧은 말이에요.');
    if (out.includes(c as ReviewChip)) throw bad('같은 말은 한 번만 골라 주세요.');
    out.push(c as ReviewChip);
  }
  return out;
}
const coordOf = (seller: string, listingId: string) => `${USED_LISTING_KIND}:${seller}:${listingId}`;

/** 서명 전 후기 이벤트. reviewer = 구매자 중고 장터 공개키. */
export function unsignedReviewEvent(reviewer: string, input: ReviewInput, at = Math.floor(Date.now() / 1000)): UnsignedNostrEvent {
  if (!HEX64.test(reviewer)) throw bad('구매자 열쇠를 확인해 주세요.');
  const listingEvent = verifyNostrEvent(input.listingEvent);
  const listing = parseListingEvent(listingEvent);
  if (listing.seller === reviewer) throw bad('내 글에는 후기를 남길 수 없어요.');
  if (typeof input.txid !== 'string' || !HEX64.test(input.txid.toLowerCase())) throw bad('거래 번호를 확인해 주세요.');
  if (input.rating !== 'good' && input.rating !== 'bad') throw bad('좋았어요 또는 아쉬웠어요를 골라 주세요.');
  const chips = reviewChips(input.chips), text = reviewText(input.text);
  if (!Number.isSafeInteger(at) || at < listing.createdAt) throw bad('후기 시각이 글 올린 때보다 앞설 수 없어요.');
  const tags: string[][] = [
    ['d', `${listing.seller}:${listing.id}`], ['t', USED_REVIEW_TAG], ['a', coordOf(listing.seller, listing.id)], ['e', listingEvent.id],
    ['p', listing.seller], ['txid', input.txid.toLowerCase()], ['rating', input.rating], ...chips.map(c => ['chip', c]),
    ['rvn_address', input.buyerAddress], ['rvn_proof', input.buyerProof],
  ];
  const out: UnsignedNostrEvent = { pubkey: reviewer, created_at: at, kind: USED_REVIEW_KIND, tags, content: JSON.stringify({ text, listing: listingEvent }) };
  if (!verifiedListingPayTo({ pubkey: reviewer, tags })) throw bad('지갑 주소 서명을 확인하지 못했어요.');
  return out;
}

async function signWith(unsigned: UnsignedNostrEvent, sign: NostrSign): Promise<NostrEvent> {
  if (typeof sign !== 'function') throw bad('서명 기능이 연결되지 않았어요.');
  const id = nostrEventId(unsigned);
  const signed = await sign({ ...unsigned, id, tags: unsigned.tags.map(t => [...t]) });
  const sig = signed && typeof signed === 'object' ? (signed as { sig: unknown }).sig : undefined;
  if (typeof sig !== 'string') throw bad('서명을 받지 못했어요.');
  return verifyNostrEvent({ ...unsigned, id, sig });
}
/** 후기 → 서명된 이벤트(읽는 쪽 검사도 한 번 통과시켜 본다). */
export async function buildReviewEvent(reviewer: string, input: ReviewInput, sign: NostrSign, at?: number): Promise<NostrEvent> {
  const event = await signWith(unsignedReviewEvent(reviewer, input, at), sign);
  parseReviewEvent(event);
  return event;
}

const one = (e: NostrEvent, name: string): string => {
  const rows = e.tags.filter(t => t[0] === name);
  if (rows.length !== 1 || typeof rows[0][1] !== 'string') throw bad();
  return rows[0][1];
};

/** 후기 이벤트 → 후기(모양·서명·실린 판매글·구매자 주소 서명까지). 결제 확인은 하지 않는다(verifyReviews). */
export function parseReviewEvent(value: unknown): UsedReview {
  const e = verifyNostrEvent(value);
  if (e.kind !== USED_REVIEW_KIND || !e.tags.some(t => t[0] === 't' && t[1] === USED_REVIEW_TAG)) throw bad();
  const seller = one(e, 'p'), txid = one(e, 'txid'), rating = one(e, 'rating'), d = one(e, 'd'), a = one(e, 'a'), eventRef = one(e, 'e');
  if (!HEX64.test(seller) || !HEX64.test(txid) || (rating !== 'good' && rating !== 'bad') || seller === e.pubkey) throw bad();
  let body: { text?: unknown; listing?: unknown };
  try { body = JSON.parse(e.content); } catch { throw bad(); }
  if (!body || typeof body !== 'object') throw bad();
  const listingEvent = verifyNostrEvent(body.listing);
  const listing = parseListingEvent(listingEvent);
  if (listingEvent.id !== eventRef || listing.seller !== seller || d !== `${seller}:${listing.id}` || a !== coordOf(seller, listing.id)) throw bad('후기에 실린 판매글이 맞지 않아요.');
  const buyerAddress = verifiedListingPayTo({ pubkey: e.pubkey, tags: e.tags });
  if (!buyerAddress || buyerAddress === listing.payTo) throw bad('구매자 지갑 주소를 확인하지 못했어요.');
  const chips = reviewChips(e.tags.filter(t => t[0] === 'chip').map(t => t[1]));
  const text = reviewText(body.text);
  return { id: e.id, reviewer: e.pubkey, seller, listingId: listing.id, txid, rating, chips, text, at: e.created_at, buyerAddress, listing };
}

/** 판매자 답(서명된 것). 판매자 열쇠로 서명했는지는 attachReplies 가 후기와 맞춰 본다. */
export async function buildReplyEvent(seller: string, review: Pick<UsedReview, 'reviewer' | 'listingId' | 'seller'>, text: string, sign: NostrSign, at = Math.floor(Date.now() / 1000)): Promise<NostrEvent> {
  if (seller !== review.seller) throw bad('내 글에 달린 후기에만 답할 수 있어요.');
  const body = reviewText(text);
  if (!body) throw bad('답할 말을 적어 주세요.');
  const event = await signWith({ pubkey: seller, created_at: at, kind: USED_REVIEW_KIND, content: body, tags: [
    ['d', `reply:${review.reviewer}:${review.listingId}`], ['t', USED_REVIEW_REPLY_TAG], ['a', coordOf(seller, review.listingId)], ['p', review.reviewer],
  ] }, sign);
  parseReplyEvent(event);
  return event;
}
export function parseReplyEvent(value: unknown): UsedReviewReply {
  const e = verifyNostrEvent(value);
  if (e.kind !== USED_REVIEW_KIND || !e.tags.some(t => t[0] === 't' && t[1] === USED_REVIEW_REPLY_TAG)) throw bad();
  const reviewer = one(e, 'p'), d = one(e, 'd'), a = one(e, 'a');
  const m = /^reply:([a-f0-9]{64}):([a-z0-9_-]{8,64})$/.exec(d);
  if (!m || m[1] !== reviewer || a !== coordOf(e.pubkey, m[2])) throw bad();
  const text = reviewText(e.content);
  if (!text) throw bad();
  return { id: e.id, seller: e.pubkey, reviewer, listingId: m[2], text, at: e.created_at };
}

/** 거래 하나 읽기(direct-history ChainReader.transaction 과 같은 모양 — 입력 주소 포함). null = 모르는 거래. */
export type FetchTx = (txid: string) => Promise<NormalizedTx | null>;
/** ok = 셈 · bad = 확실히 틀림(기억해 두어도 됨) · unknown = 지금은 모름(다음에 다시). */
export type ReviewCheck = 'ok' | 'bad' | 'unknown';

/** 후기 하나의 결제 확인(가·나). 읽기 실패·대기열·입력 주소 모름은 unknown. */
export async function checkReviewPayment(review: UsedReview, fetchTx: FetchTx): Promise<ReviewCheck> {
  const l = review.listing;
  if (l.giveaway || !l.payTo || !l.payProof) return 'bad';
  if (review.at < l.createdAt) return 'bad';
  let tx: NormalizedTx | null;
  try { tx = await fetchTx(review.txid); } catch { return 'unknown'; }
  if (!tx) return 'bad';
  if (tx.txid !== review.txid) return 'bad';
  if (tx.blockHash === null) return 'unknown';
  if (typeof tx.blockTime !== 'number') return 'unknown';
  const blockSec = Math.floor(tx.blockTime / 1000);
  if (blockSec < l.createdAt - PAID_CLOCK_SKEW_SEC) return 'bad'; // 글보다 먼저 있던 거래
  if (blockSec > review.at + PAID_CLOCK_SKEW_SEC) return 'bad'; // 결제보다 먼저 쓴 후기
  if (!txPaysListing(l, tx)) return 'bad';
  if (tx.inputAddresses === undefined) return 'unknown';
  return tx.inputAddresses.includes(review.buyerAddress) || isHoldRelease(tx, review.buyerAddress, l) ? 'ok' : 'bad';
}

/**
 * 12-06 「받고 나서 넘기기」로 끝난 거래 — 풀기(release) 거래는 입력이 두 사람 공동 잠금(P2SH) 하나뿐이라 구매자 주소가 입력에 없다.
 * 대신 같은 거래가 구매자 보증금(가격의 10%, hold/terms HOLD_DEPOSIT_BPS)을 구매자 주소로 되돌린다 — 그 출력이 있으면 그 구매자의 거래로 본다.
 */
export function isHoldRelease(tx: NormalizedTx, buyerAddress: string, listing: Pick<UsedListing, 'priceRvn'>): boolean {
  const inputs = tx.inputAddresses;
  if (!inputs || inputs.length !== 1) return false;
  try { if (decodeBase58Check(inputs[0]).version !== 0x7a) return false; } catch { return false; }
  let script: string, deposit: number;
  try { script = bytesToHex(addressToScriptPubKey(buyerAddress)); deposit = Math.floor(rvnToSats(listing.priceRvn) * 1000 / 10_000); } catch { return false; }
  return deposit > 0 && tx.outputs.some(o => o.scriptHex === script && o.atoms === String(deposit));
}

/**
 * 받은 후기 이벤트들 → 셀 후기. 모양이 틀린 것은 버리고, (구매자, 글) 마다 마지막 서명만, 결제를 확인한 것만,
 * 거래 번호 하나는 먼저 쓴 후기 하나만. cache = 이벤트 번호 → 앞서 낸 판정(ok·bad 만 기억). 새 판정은 cache 에 적어 준다.
 */
export async function verifyReviews(events: readonly unknown[], fetchTx: FetchTx, cache: Map<string, 'ok' | 'bad'> = new Map(), options: { seller?: string } = {}): Promise<UsedReview[]> {
  const parsed: UsedReview[] = [];
  const valid: NostrEvent[] = [];
  for (const raw of events) { try { const ev = verifyNostrEvent(raw); if (ev.kind === USED_REVIEW_KIND) valid.push(ev); } catch { /* 버린다 */ } }
  for (const ev of mergeLatest(valid)) {
    let review: UsedReview;
    try { review = parseReviewEvent(ev); } catch { continue; }
    if (options.seller && review.seller !== options.seller) continue;
    parsed.push(review);
  }
  const ok: UsedReview[] = [];
  for (const review of parsed) {
    let result: ReviewCheck | undefined = cache.get(review.id);
    if (!result) { result = await checkReviewPayment(review, fetchTx); if (result !== 'unknown') cache.set(review.id, result); }
    if (result === 'ok') ok.push(review);
  }
  const byTx = new Map<string, UsedReview>();
  for (const r of ok) { const cur = byTx.get(r.txid); if (!cur || r.at < cur.at || (r.at === cur.at && r.id < cur.id)) byTx.set(r.txid, r); }
  return [...byTx.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
}

/** 셀 후기에 판매자 답을 붙인다 — 그 글의 판매자 열쇠로 서명한 답만, 마지막 것. */
export function attachReplies(reviews: readonly UsedReview[], events: readonly unknown[]): UsedReview[] {
  const replies: UsedReviewReply[] = [];
  for (const raw of events) { try { replies.push(parseReplyEvent(raw)); } catch { /* 버린다 */ } }
  return reviews.map(r => {
    const mine = replies.filter(x => x.seller === r.seller && x.reviewer === r.reviewer && x.listingId === r.listingId).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1))[0];
    return mine ? { ...r, reply: { text: mine.text, at: mine.at } } : r;
  });
}

export type TrustSummary = {
  /**
   * 판매자가 「거래 완료」로 둔 글 수 — 판매자 자기 표시라 믿음 근거로 보이지 않는다(깃털 판정 12-05).
   * @deprecated 화면은 verifiedReviewCount 를 쓴다.
   */
  sold: number;
  /** 결제를 장부로 확인한 이 판매자 후기 수(verifyReviews 통과 = 거래 번호 하나에 후기 하나). */
  verifiedReviewCount: number;
  good: number;
  bad: number;
  /** 많이 고른 짧은 말 3개(같으면 목록 순서). */
  chips: { chip: ReviewChip; count: number }[];
  /** 이 판매자 글 중 가장 먼저 올린 때(받은 글의 createdAt 단위 그대로). 글이 없으면 null. */
  since: number | null;
};
/** 믿음 표시 — 셀 수 있는 사실만(점수 없음). listings = 이 판매자 글(다른 판매자 글은 무시), reviews = verifyReviews 결과. */
export function trustSummary(seller: string, listings: readonly { id: string; seller: string; status: string; createdAt: number }[], reviews: readonly Pick<UsedReview, 'seller' | 'rating' | 'chips'>[]): TrustSummary {
  const seen = new Set<string>();
  let sold = 0, since: number | null = null;
  for (const l of listings) {
    if (l.seller !== seller || seen.has(l.id)) continue; seen.add(l.id);
    if (l.status === 'sold') sold++;
    if (since === null || l.createdAt < since) since = l.createdAt;
  }
  let good = 0, badCount = 0;
  const counts = new Map<ReviewChip, number>();
  for (const r of reviews) {
    if (r.seller !== seller) continue;
    if (r.rating === 'good') good++; else badCount++;
    for (const c of r.chips) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const chips = [...counts].map(([chip, count]) => ({ chip, count }))
    .sort((a, b) => b.count - a.count || REVIEW_CHIPS.indexOf(a.chip) - REVIEW_CHIPS.indexOf(b.chip)).slice(0, 3);
  return { sold, verifiedReviewCount: good + badCount, good, bad: badCount, chips, since };
}

export type UsedReportReason = 'fraud' | 'prohibited' | 'coin' | 'spam' | 'other';
export const USED_REPORT_REASONS: readonly UsedReportReason[] = ['fraud', 'prohibited', 'coin', 'spam', 'other'];
export const USED_REPORT_LABELS: Record<UsedReportReason, string> = { fraud: '사기 의심', prohibited: '금지 물건', coin: '코인 사고파는 글', spam: '광고·도배', other: '기타' };
const NIP56: Record<UsedReportReason, string> = { fraud: 'other', prohibited: 'illegal', coin: 'other', spam: 'spam', other: 'other' };
/** 중고글 신고(NIP-56 kind 1984) — 서명 전 모양. 이야기 방 신고(core/talk/rooms.ts reportDraft)와 같은 규약, 표시만 중고 장터. */
export function usedReportEvent(reporter: string, target: { seller: string; listingId: string }, reason: UsedReportReason, at = Math.floor(Date.now() / 1000)): UnsignedNostrEvent {
  if (!HEX64.test(reporter) || !HEX64.test(target.seller) || !/^[a-z0-9_-]{8,64}$/.test(target.listingId) || !USED_REPORT_REASONS.includes(reason)) throw bad('신고할 글을 확인해 주세요.');
  return { pubkey: reporter, created_at: at, kind: USED_REPORT_KIND, tags: [['p', target.seller, NIP56[reason]], ['a', coordOf(target.seller, target.listingId), NIP56[reason]], ['t', USED_TAG]], content: reason };
}
export async function buildReportEvent(reporter: string, target: { seller: string; listingId: string }, reason: UsedReportReason, sign: NostrSign): Promise<NostrEvent> {
  return signWith(usedReportEvent(reporter, target, reason), sign);
}
