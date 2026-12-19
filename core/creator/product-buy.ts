/**
 * 상품 사기의 앞 절반(구매 확인 값 → 보내기 전 검사 → 주문·출력 → 영수증) — 폰·웹·데스크탑이 같이 쓰는 한 벌.
 * 12-17 phone/ui/store 의 adapter·fee-rule-adapter·file-adapter 에서 **그대로** 옮겼다(규칙·문구 안 바뀜). 화면은 예전처럼 그 파일들로 부른다.
 * 순수 함수 — 네트워크·열쇠·송금 없음. 보내기 직전 순서: 판매 스위치 → paymentPlan → requireProductFile → checkBeforeSend → 주문 기록 → 송금.
 */
import { OWNER_FEE_BPS } from './auto-deliver';
import { feeActivation, feeNoticeKo, quoteFee, type FeeQuote } from './fee-policy';
import { feeKindOf, receiptFeeRef, trackV2Extends, validateFeeTrackV2, verifyFeeTrackV2, type FeeKind, type FeeTrackV2, type ReceiptFeeRef } from './fee-track-v2';
import { OPEN_MARKET_SALES_ENABLED } from './mainnet-switches';
import { ProductError, encodeOrderMemo, orderHash, type OrderPreimage } from './product-doc';
import { productFileMissing } from './product-file';
import { verifyProductLock } from './product-lock';
import { PRODUCT_LOCK_KINDS } from './product-lock-shape';
import { UPLOAD_LIMITS } from './upload-limits';
import { verifyProductDocExt, type VerifiedProductExt } from '../product-ext/ext';
import { SHARE_TEXT_KO } from '../product-ext/params';
import { matchSharerLink, parseSharerLink } from '../product-ext/share-link';
import { productShareSplit, shareSplitOrder, shareSplitOutputs, verifyOrderPayment as verifyOrderPaymentForGate, type ShareSplit, type SplitOutput } from '../product-ext/split';
import { convertSats, makeRvnReceipt, noConversion, validateReceipt, type Receipt } from '../receipts';
import { hasClaimWord } from '../store/claim-words';
import { productTranslationsOf, type ListingTranslations } from '../market/listing-translations';

/* ── 이용료 일정 ─────────────────────────────────────────────────── */

export type FeeContext = { track: FeeTrackV2; verified: boolean; launchHeight: number };
/**
 * 네트워크에서 받은 일정 → 계산에 쓸 일정. 서명이 운영 키(FEE_TRACK_KEYS)로 확인될 때만 verified(core 표식이 붙은 객체).
 * 확인되지 않으면 수수료 0 으로 계산되고(core quoteFee) 상품 올리기는 막힌다(draftProduct). 네트워크는 보통 앱에 실린 대표 서명 일정을 준다.
 * keys 는 시험에서만 넘긴다(앱은 생략 = core 운영 키 목록).
 */
export function readFeeTrack(input: { track: unknown; signature: unknown; launchHeight: number }, keys?: readonly { keyId: string; publicKey: string }[]): FeeContext {
  if (input.signature !== null && input.signature !== undefined) {
    try { return { track: verifyFeeTrackV2(input.track, input.signature, keys ? { keys } : {}), verified: true, launchHeight: input.launchHeight }; } catch { /* 서명 확인 실패 = 확인 안 된 일정 */ }
  }
  return { track: validateFeeTrackV2(input.track), verified: false, launchHeight: input.launchHeight };
}
/**
 * 12-14 페이블 판정 — 이용료 일정(rv-fee-track v2)과 상품 문서가 맞는가.
 *  · 올리기: 서명 확인된 일정이 없으면 막는다. 확인 안 된 일정의 해시를 상품 문서(feeSchedule)에 박으면 그 상품은 영영 맞지 않는 일정을 약속한
 *    「죽은 상품」이 된다. 앱에는 대표 서명 일정이 실려 있어 보통은 일어나지 않는다.
 *  · 사기: 상품 문서가 약속한 일정 앞부분이 지금 일정과 다르면(core productFeeV2 'track-mismatch') 결제 전에 막고 쉬운 말로 알린다.
 *    판매자 화면은 같은 판정(feeRuleOutdated)으로 「새 규칙으로 다시 올리기」를 안내한다.
 */
export const FEE_UNVERIFIED_UPLOAD_TEXT = '이용료 규칙을 아직 확인하지 못했어요. 앱을 새로 고친 뒤 다시 올려 주세요. 올라간 것은 없어요.';
export const TRACK_MISMATCH_BUYER_TEXT = '판매자가 새 이용료 규칙으로 다시 올려야 살 수 있어요. 돈은 나가지 않았어요.';
export const TRACK_MISMATCH_SELLER_TEXT = '이용료 규칙이 바뀌어서 이 상품은 지금 손님이 살 수 없어요. 「상품 올리기」에서 같은 내용으로 새 규칙으로 다시 올려 주세요.';

export class 새규칙필요 extends Error {
  constructor() { super(TRACK_MISMATCH_BUYER_TEXT); this.name = '새규칙필요'; }
}

/** 수수료 계산을 감싼다: core 'track-mismatch' → 새규칙필요(화면이 쉬운 말을 그대로 보인다). 다른 오류는 그대로. */
export function withFeeRule<T>(quote: () => T): T {
  try { return quote(); } catch (e) { if (e instanceof ProductError && e.code === 'track-mismatch') throw new 새규칙필요(); throw e; }
}

/** 판매자 화면용: 이 상품 문서가 지금 일정과 맞지 않아 팔리지 않는가. 확인된 일정이 있을 때만 판정(없으면 false — 막지 않는다). */
export function feeRuleOutdated(doc: unknown, fee: { track: FeeTrackV2; verified: boolean }): boolean {
  if (!fee.verified) return false;
  const committed = (doc as { feeSchedule?: unknown } | null)?.feeSchedule;
  if (typeof committed !== 'string') return false;
  try { return trackV2Extends(fee.track, committed) === 0; } catch { return false; }
}

/* ── 구매 확인 ────────────────────────────────────────────────────── */

export const PRODUCT_KIND_OPTIONS = [
  { 값: 'digital', 이름: '디지털 파일' }, { 값: 'music', 이름: '음악' }, { 값: 'book', 이름: '책' }, { 값: 'game', 이름: '게임' }, { 값: 'used', 이름: '중고 물건' },
] as const;
export type ProductKind = (typeof PRODUCT_KIND_OPTIONS)[number]['값'];
/** 번역 제목에도 원문 제목과 같은 규칙 — 「인증·공식·보증·검증」 계열 주장 단어가 든 언어는 싣지도 보여 주지도 않는다. */
export const titleClaim = (entry: { title: string; summary: string }): boolean => hasClaimWord(entry.title) || hasClaimWord(entry.summary);
export type BuyView = {
  title: string; kind: string; sellerAddress: string;
  unitAtoms: string; qty: number; shippingAtoms: string; totalAtoms: string; feeAtoms: string; shareAtoms: string; creatorAtoms: string;
  /** core feeNoticeKo 문장 그대로(예: 「지금 0%(서명 확인된 수수료 일정 없음)」·「지금 1%」). */
  feeNotice: string; feePercent: number;
  /** 공유 몫이 실제로 나가면 「대가 받은 광고」 표시. */
  shareAd: boolean; sharePct: number; shareNote: string | null; linkStale: boolean;
  refundNotice: string;
  /** 이 상품 문서의 판 번호(rev). */
  revision?: number;
  /** 12-07 번역 1: 판매자가 올릴 때 옮겨 서명 안(x.translations)에 실은 제목들 — 화면이 내 언어 것을 고른다. title 은 늘 원문(영수증도 원문). */
  translations?: ListingTranslations;
  /** 최신 판인지 이 폰이 확인하지 못했을 때만 쉬운 안내 한 줄(확인했으면 null). 막지는 않는다. */
  revisionNote?: string | null;
};
/** 감사 M2: 가져온 문서가 판매자의 더 새 판보다 옛 판이면 결제 전에 막는다(옛 판으로 결제하면 판매자 데스크가 거절해 돈이 묶일 수 있다). */
export const OLD_REVISION_TEXT = '판매자가 이 상품을 새로 고쳤어요. 이 링크는 옛 정보예요. 돈은 나가지 않았어요. 판매자에게 새 링크를 받아 주세요.';
export const REVISION_UNKNOWN_TEXT = '이 상품이 판매자의 가장 새 정보인지 이 폰에서는 확인하지 못했어요. 값이 다르게 보이면 결제 전에 판매자에게 새 링크를 받아 주세요.';
export class 옛판 extends Error {
  constructor() { super(OLD_REVISION_TEXT); this.name = '옛판'; }
}
/**
 * feeRef = 영수증 판 3 수수료 근거(core receiptFeeRef): 구매 때 서명 확인된 일정의 버전·적용 요율·종류.
 * 확인된 일정이 없으면 feeTrackId = null·요율 0(core 가 정한 「서명된 일정 없음」). 없는 준비값(옛 모양)이면 영수증은 판 1.
 */
export type PreparedBuy = { v: VerifiedProductExt; quote: FeeQuote; split: ShareSplit; view: BuyView; feeRef?: ReceiptFeeRef };
const SHARE_NOTE: Partial<Record<ShareSplit['shareStatus'], string>> = { 'dust-omitted': SHARE_TEXT_KO.omitted, 'self-buyer-zero': SHARE_TEXT_KO.selfReferral };

/**
 * 받은 상품 문서 → 구매 확인 값. 서명·확장 칸 확인(core) → 수수료(quoteFee) → 분할(productShareSplit, 요율 = quoteFee 적용 요율).
 * 공유자는 공유 링크(https://…/r/<ID>?d=…&s=…)에서만 받는다 — 링크가 이 상품과 안 맞으면 공유자 없이 산다.
 */
export function prepareBuy(doc: unknown, ctx: { fee: FeeContext; height: number; expectedId?: string; sharerLink?: string | null; buyer?: string | null; latestRev?: number | null | ((productId: string) => number | null) }): PreparedBuy {
  const v = verifyProductDocExt(doc, { expectedId: ctx.expectedId });
  // 최신 판 번호를 아는데 이 문서가 그보다 낮으면 결제 전에 막는다. 모르면(null·없음) 막지 않고 안내만 한다.
  const latest = typeof ctx.latestRev === 'function' ? ctx.latestRev(v.productId) : ctx.latestRev;
  const known = typeof latest === 'number' && Number.isSafeInteger(latest) && latest >= 0 ? latest : null;
  if (known !== null && v.doc.rev < known) throw new 옛판();
  const activation = feeActivation({ height: ctx.height, launchHeight: ctx.fee.launchHeight });
  const quote = withFeeRule(() => quoteFee({ doc: v.doc, track: ctx.fee.track, height: ctx.height, activation }));
  let sharer: string | null = null, linkStale = false;
  const link = ctx.sharerLink ? parseSharerLink(ctx.sharerLink) : null;
  if (link) { try { linkStale = matchSharerLink(link, v) === 'stale'; sharer = link.sharer; } catch { sharer = null; } }
  const split = productShareSplit(v, { feeBps: quote.appliedBps, sharer, buyer: ctx.buyer ?? null });
  const shareAd = BigInt(split.shareAtoms) > 0n;
  const feeRef = receiptFeeRef({ track: ctx.fee.verified ? ctx.fee.track : null, appliedBps: quote.appliedBps, feeKind: quote.feeKind });
  return { v, quote, split, feeRef, view: {
    title: v.doc.title, kind: PRODUCT_KIND_OPTIONS.find(k => k.값 === v.doc.kind)?.이름 ?? '기타', sellerAddress: v.doc.payTo,
    unitAtoms: split.unitPriceAtoms, qty: split.qty, shippingAtoms: split.shippingAtoms, totalAtoms: split.totalAtoms, feeAtoms: split.feeAtoms, shareAtoms: split.shareAtoms, creatorAtoms: split.creatorAtoms,
    feeNotice: feeNoticeKo(quote), feePercent: quote.appliedBps / 100,
    shareAd, sharePct: split.sharePct, shareNote: SHARE_NOTE[split.shareStatus] ?? null, linkStale, refundNotice: SHARE_TEXT_KO.refundNotice,
    revision: v.doc.rev, revisionNote: known === null ? REVISION_UNKNOWN_TEXT : null,
    ...(productTranslationsOf(v.doc, titleClaim) ? { translations: productTranslationsOf(v.doc, titleClaim) } : {}),
  } };
}

/* ── 판매 스위치(mainnet-switch.json sales) ───────────────────────── */

/** 돈이 나가는 결제를 열었는가. 켜는 길은 그 JSON 의 enable 커밋 하나뿐(환경 변수·원격 없음). */
export const SALES_SWITCH_ON: boolean = OPEN_MARKET_SALES_ENABLED;
export const SALES_CLOSED_TEXT = '결제는 아직 열리지 않았어요. 지금은 살 수 없어요. 돈은 나가지 않았어요.';

/** 결제 묶음: 주문 원문 → 주문 해시 → RVLT 메모 → 출력(core 가 분할·메모 짝을 다시 확인). */
export function paymentPlan(p: PreparedBuy, ticket: { buyerKeyHash: string; nonce: string }): { orderHash: string; memo: string; outputs: SplitOutput[]; order: OrderPreimage } {
  const order = shareSplitOrder(p.v, p.split, ticket);
  const hash = orderHash(order), memo = encodeOrderMemo(hash);
  return { orderHash: hash, memo, outputs: shareSplitOutputs(p.v, p.split, order, memo), order };
}

/* ── 영수증 ──────────────────────────────────────────────────────── */

export type RateQuote = { rateKrwMilli: string; source: string; quotedAt: number } | null;
/** 보낸 결제 → 영수증(core makeRvnReceipt). 시세가 없거나 결제 시각과 멀면 「환산 없음」(지어내지 않는다). feeRef 가 있으면 판 3. */
export function receiptFor(p: PreparedBuy, pay: { orderHash: string; txid: string; paidAt: number; now: number; rate: RateQuote }): Receipt {
  const conversion = pay.rate ? convertSats(p.split.totalAtoms, pay.rate.rateKrwMilli, pay.rate.source, pay.rate.quotedAt, pay.paidAt, pay.now) : noConversion('참고 가격을 받지 못함');
  return makeRvnReceipt({ id: pay.orderHash, productId: p.v.productId, productName: p.v.doc.title, paidAt: pay.paidAt, counterparty: p.v.doc.payTo, txid: pay.txid,
    merchantSats: p.split.creatorAtoms, platformFeeSats: p.split.feeAtoms, shareSats: p.split.shareAtoms, conversion, ...(p.feeRef ?? {}) });
}
/** 저장소에서 읽은 영수증 중 core 불변식을 지키는 것만. */
export const cleanReceipts = (list: unknown): Receipt[] => (Array.isArray(list) ? list : []).filter((r): r is Receipt => validateReceipt(r as Receipt) === null);

/* ── 12-13 결제 직전 문 — 「돈 내고 못 받는 일 0」(페이블·아스트라·네온 합의) ────────────────
 *  · 받는 쪽이 아직 없는 종류(개발자 SDK·2차 거래·기타 상품 문서)는 송금 전에 막는다 — 전달할 상대가 확인되지 않았다.
 *  · 잠긴 상품(곡·책·파일)은 판매자 데스크탑 자동 전달과 같은 판정(verifyOrderPayment · 이용료 OWNER_FEE_BPS 고정)을
 *    송금 전에 이 기기에서 먼저 돌린다. 통과 못 하는 거래(예: 서명된 일정이 없어 이용료 0%)는 만들지 않는다. */
/** 전달 상대가 확인되지 않은 수수료 종류 — 상품 문서로는 아직 팔지 않는다(아스트라 9종 점검 12-13). */
export const BUY_CLOSED_FEE_KINDS: readonly FeeKind[] = Object.freeze(['sdk', 'secondary', 'secondary-fungible', 'other']);
export const BUY_KIND_CLOSED_TEXT = '이 종류는 아직 레이븐볼트에서 살 수 없어요. 열리면 바로 살 수 있어요.';
export const BUY_DELIVERY_FAIL_TEXT = '판매 준비를 마무리하는 중이에요. 열리면 바로 구매할 수 있어요.';

export class 구매막힘 extends Error {
  constructor(readonly code: 'kind-closed' | 'delivery-check', message: string) { super(message); this.name = '구매막힘'; }
}

/** 보내기 직전에 부른다. 막히면 구매막힘을 던진다(아무것도 보내지 않는다). */
export function checkBeforeSend(v: VerifiedProductExt, plan: { order: OrderPreimage; outputs: readonly SplitOutput[] }): void {
  const kind = feeKindOf(v.doc.kind, v.doc.x);
  if (kind === null || BUY_CLOSED_FEE_KINDS.includes(kind)) throw new 구매막힘('kind-closed', BUY_KIND_CLOSED_TEXT);
  if (!v.doc.lock) return;
  // 판매자 데스크탑(core/creator/auto-deliver-product.ts judgeProductAuto)과 같은 계산: 문서로 다시 낸 1% 분할 = 주문 = 출력.
  try {
    verifyOrderPaymentForGate(v, plan.order, { confirmations: Number.MAX_SAFE_INTEGER, outputs: plan.outputs.map(o => ({ address: o.address, atoms: o.atoms, ...(o.scriptHex ? { scriptHex: o.scriptHex } : {}) })) },
      { feeBps: OWNER_FEE_BPS, minConfirmations: 1 });
  } catch { throw new 구매막힘('delivery-check', BUY_DELIVERY_FAIL_TEXT); }
}

/* ── 파일 상품: 사도 받을 것이 있나 ─────────────────────────────── */

/** 파일로 파는 종류인데 파일이 없는 옛 상품 — 사는 화면이 결제를 막고 이렇게 말한다. */
export const FILE_MISSING_TEXT = '파일이 들어 있지 않은 상품이에요.';
export const FILE_MISSING_NOTE = '사도 받을 파일이 없어서 결제를 막았어요. 돈은 나가지 않았어요. 판매자에게 파일을 넣어 다시 올려 달라고 해 주세요.';
export const BUY_NO_FILE_TEXT = '파일이 들어 있지 않은 상품이라 결제를 막았어요. 돈은 나가지 않았어요.';
/**
 * 파일로 파는 종류(음악·책·디지털)인데 사도 받을 수 없는 문서인가 — 잠금 칸이 없거나, 있어도 확인(서명·이름표·모양)에 실패하거나, 열 때 거절할 모양(파일 하나가 아님 · 너무 큼 = readSongProduct 와 같은 조건).
 * 12-17 페이블: 칸이 있는지만 보면 깨진 잠금 칸이 일반 결제로 새어 돈만 나간다.
 */
export function productUndeliverable(doc: { kind?: unknown; lock?: unknown } | null | undefined): boolean {
  if (!doc || typeof doc.kind !== 'string' || !PRODUCT_LOCK_KINDS.includes(doc.kind)) return false;
  if (productFileMissing(doc)) return true;
  try { const f = verifyProductLock(doc).holder.lock.files; return f.length !== 1 || f[0].plainSize > UPLOAD_LIMITS.fileBytes; } catch { return true; }
}
/** 보내기 직전(storeSession.pay): 받을 것이 없는 문서면 던져서 아무것도 보내지 않는다. 구매 화면 문(payAction)도 같은 판정이다. */
export function requireProductFile(doc: { kind: string; lock?: unknown }): void {
  if (productUndeliverable(doc)) throw Object.assign(new Error(BUY_NO_FILE_TEXT), { name: 'BuyBlocked', code: 'no-file' });
}
