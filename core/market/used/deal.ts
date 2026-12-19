/**
 * 중고 거래 흐름(순수 로직) — 구매 의사 → 약속 → 결제 요청 → 보냈어요 → 거래 완료.
 * 메시지 전달(대화방)·서명·지갑 송금은 바깥에서 한다. 여기서는 「누가 지금 무엇을 할 수 있나」와
 * 「얼마를 어디로 보내나」만 정한다.
 *
 * 돈 규칙 — 새 수수료 일정 방식(결정문 §29 ①·§32 「중고·2차 거래 1%」, 2026-10-14 맞춤). 산식은 core/creator/product-doc.ts feeAmount 하나:
 *   - 구매자는 가격만 낸다(total = 가격). 수수료 1%(USED_FEE_BPS = 기존 SWAP_FEE_BPS 100)는 가격 **안에서** 나간다: devFee = floor(가격 × 1%), 상한 500 RVN.
 *   - 면제선: 1% 가 0.01 RVN(MIN_FEE_OUTPUT_ATOMS = 1,000,000 사토시, 시험망 실측 반영 대표 승인 10-14) 미만이면 수수료 0
 *     — 수수료 출력을 만들지 않는다(feeExempt=true). 즉 가격 1 RVN 미만은 면제.
 *     (옛 규칙 「가격 위에 1% 반올림, 최소 수수료로 올림」은 폐기 — 작은 가격에서 수수료가 1% 를 넘던 문제도 없어진다.)
 *   - 판매자 몫 toSeller = 가격 − devFee.
 *   - 가격이 판매자 몫 먼지 한도 PRODUCT_DUST_ATOMS(150,000 사토시 ≈ 0.0015 RVN, 쓸 수 있는 최소 출력) 미만이면
 *     판매자 출력이 쓸 수 없는 잔돈이라 결제 요청을 만들 수 없다(USED_MIN_PRICE_SATS). 수수료를 걷는 가격(≥ 1 RVN)에서는 판매자 몫이 0.99 RVN 이상.
 *   - 체인 수수료(네트워크 수수료)는 별도로 지갑이 더한다.
 * 🔶 이 장터(Nostr 중고)는 서명된 수수료 일정(fee-track-v2)을 보지 않고 1% 를 바로 쓴다 — 일정 연동(서명 확인된 일정일 때만 징수)은 남은 일이다.
 */
import { isValidRvnAddressStrict } from '../../wallet-offline/base58check';
import { MIN_FEE_OUTPUT_ATOMS, PRODUCT_DUST_ATOMS, feeAmount } from '../../creator/product-doc';
import { PLATFORM_ADDRESS, SWAP_FEE_BPS } from '../auction';
import { containsExactCoordinates, rvnToSats, satsToRvn, validateListing, type UsedListing } from './listing';
import type { UsedCard } from './dm';

export const USED_FEE_BPS = SWAP_FEE_BPS;
export const USED_FEE_ADDRESS = PLATFORM_ADDRESS;
/** 수수료 면제선(사토시) = 새 일정의 MIN_FEE_OUTPUT_ATOMS(0.01 RVN, 시험망 실측 반영 대표 승인 10-14). 값은 product-doc.ts 한 곳. */
export const USED_FEE_EXEMPT_BELOW_SATS = Number(MIN_FEE_OUTPUT_ATOMS);
/** 최소 가격(사토시) = 판매자 몫 먼지 한도 PRODUCT_DUST_ATOMS(150,000 ≈ 0.0015 RVN). 값은 product-doc.ts 한 곳. */
export const USED_MIN_PRICE_SATS = Number(PRODUCT_DUST_ATOMS);

export type PaymentSplit = {
  /** 판매자 몫 = 가격 − 수수료(사토시). */ toSeller: number;
  /** 개발자 수수료(사토시, 가격 안에서). 면제면 0. */ devFee: number;
  /** 구매자가 보낼 합계 = 가격(체인 수수료 제외, 사토시). */ total: number;
  /** 1% 가 면제선(MIN_FEE_OUTPUT_ATOMS, 0.01 RVN) 미만이라 수수료 0 인가. */ feeExempt: boolean;
};
export class DealError extends Error {
  constructor(readonly code: 'price' | 'address' | 'role' | 'stage' | 'appointment' | 'txid' | 'listing', message: string) { super(message); this.name = 'DealError'; }
}

export function splitPaymentSats(priceSats: number): PaymentSplit {
  if (!Number.isSafeInteger(priceSats) || priceSats < USED_MIN_PRICE_SATS) throw new DealError('price', `가격이 너무 작아요. 최소 ${satsToRvn(USED_MIN_PRICE_SATS)} RVN 이상이어야 보낼 수 있어요.`);
  const fee = feeAmount(BigInt(priceSats), USED_FEE_BPS);
  const devFee = Number(fee.actualAtoms);
  return { toSeller: priceSats - devFee, devFee, total: priceSats, feeExempt: devFee === 0 };
}
/** 가격(RVN 문자열) → 판매자 몫·수수료·합계(모두 사토시 정수). */
export function splitPayment(priceRvn: string): PaymentSplit {
  let sats: number;
  try { sats = rvnToSats(priceRvn); } catch (e) { throw new DealError('price', (e as Error).message); }
  return splitPaymentSats(sats);
}

export type PaymentRequest = PaymentSplit & {
  payTo: string; feeTo: string;
  /** 지갑 tx-builder 에 그대로 넣을 RVN 출력(판매자 주소가 수수료 주소와 같으면 하나로 합치고, 수수료 면제면 판매자 출력 하나). */
  outputs: { kind: 'rvn'; address: string; satoshis: number }[];
};
export function paymentRequest(priceSats: number, payTo: string): PaymentRequest {
  if (typeof payTo !== 'string' || !payTo.startsWith('R') || !isValidRvnAddressStrict(payTo)) throw new DealError('address', '판매자 받을 주소(R로 시작)를 확인해 주세요.');
  const s = splitPaymentSats(priceSats);
  const outputs = payTo === USED_FEE_ADDRESS || s.devFee === 0
    ? [{ kind: 'rvn' as const, address: payTo, satoshis: payTo === USED_FEE_ADDRESS ? s.total : s.toSeller }]
    : [{ kind: 'rvn' as const, address: payTo, satoshis: s.toSeller }, { kind: 'rvn' as const, address: USED_FEE_ADDRESS, satoshis: s.devFee }];
  return { ...s, payTo, feeTo: USED_FEE_ADDRESS, outputs };
}

export type DealRole = 'buyer' | 'seller';
/** interest 구매 의사 → proposed 약속 제안됨 → agreed 약속 확정 → payment_requested → paid(구매자 「보냈어요」, 체인 확인 전) → completed | cancelled */
export type DealStage = 'interest' | 'proposed' | 'agreed' | 'payment_requested' | 'paid' | 'completed' | 'cancelled';
export type DealAction =
  | { type: 'propose'; meetAt: number; place: string }
  | { type: 'accept' }
  | { type: 'request_payment'; payTo: string }
  | { type: 'paid'; txid: string }
  | { type: 'complete' }
  | { type: 'cancel'; reason?: string };
export type DealHistoryEntry = { by: DealRole; type: DealAction['type'] | 'interest'; at: number };
export type Deal = {
  listingId: string; seller: string; buyer: string; title: string;
  /** 구매 의사를 낸 순간의 가격(사토시) — 판매자가 글 가격을 바꿔도 이 거래는 그대로. */
  priceSats: number;
  stage: DealStage;
  appointment?: { meetAt: number; place: string; proposedBy: DealRole };
  payment?: PaymentRequest;
  txid?: string;
  cancelReason?: string;
  history: DealHistoryEntry[];
  updatedAt: number;
};

/**
 * 구매 의사로 거래 시작. 판매중(open) 글만, 판매자 자신은 살 수 없다. now 는 밀리초.
 * offer — 판매자가 수락한 이 구매자의 제안(「이분께 팔기」). 있으면 거래 가격은 그 금액이다.
 *   수락된(accepted) 제안·같은 구매자·이 글 규칙(offerProblem, 「더 높은 값 제안 받기」가 꺼진 글은 지금 가격 미만)을 지켜야 한다.
 *   이후 약속·결제 요청(request_payment)·보냈어요·취소 규칙은 보통 거래와 똑같다(수수료 1% 도 같은 splitPaymentSats).
 */
export function startDeal(listing: UsedListing, buyer: string, now = Date.now(), offer?: Pick<OfferView, 'sats' | 'from' | 'state'>): Deal {
  const l = validateListing(listing);
  if (l.status !== 'open') throw new DealError('listing', l.status === 'reserved' ? '예약중인 물건이에요.' : '이미 거래가 끝난 물건이에요.');
  if (typeof buyer !== 'string' || !/^[a-f0-9]{64}$/.test(buyer)) throw new DealError('role', '구매자 열쇠를 확인해 주세요.');
  if (buyer === l.seller) throw new DealError('role', '내 물건은 살 수 없어요.');
  let priceSats = rvnToSats(l.priceRvn);
  if (offer !== undefined) {
    if (!offer || offer.state !== 'accepted' || offer.from !== buyer) throw new DealError('stage', '판매자가 수락한 이분의 제안이 아니에요.');
    const problem = offerProblemFor(offer.sats, l);
    if (problem) throw new DealError('price', problem);
    priceSats = offer.sats;
  }
  splitPaymentSats(priceSats);
  return { listingId: l.id, seller: l.seller, buyer, title: l.title, priceSats, stage: 'interest', history: [{ by: 'buyer', type: 'interest', at: now }], updatedAt: now };
}

const ALLOWED: Record<DealStage, Partial<Record<DealAction['type'], DealRole[]>>> = {
  interest: { propose: ['buyer', 'seller'], cancel: ['buyer', 'seller'] },
  proposed: { propose: ['buyer', 'seller'], accept: ['buyer', 'seller'], cancel: ['buyer', 'seller'] },
  agreed: { propose: ['buyer', 'seller'], request_payment: ['seller'], cancel: ['buyer', 'seller'] },
  payment_requested: { paid: ['buyer'], request_payment: ['seller'], cancel: ['buyer', 'seller'] },
  // 보낸 뒤 취소는 막는다 — 돈은 체인에서 돌아오지 않는다. 문제는 대화로 푼다.
  paid: { complete: ['seller'] },
  completed: {},
  cancelled: {},
};

/** 지금 이 역할이 누를 수 있는 동작(화면 단추용). */
export function nextActions(deal: Deal, by: DealRole): DealAction['type'][] {
  return (Object.entries(ALLOWED[deal.stage]) as [DealAction['type'], DealRole[]][])
    .filter(([type, roles]) => roles.includes(by) && !(type === 'accept' && deal.appointment?.proposedBy === by))
    .map(([type]) => type);
}

/** 동작 적용 → 새 Deal(원본은 그대로). 순서·역할이 틀리면 DealError. now 는 밀리초. */
export function applyDeal(deal: Deal, by: DealRole, action: DealAction, now = Date.now()): Deal {
  if (by !== 'buyer' && by !== 'seller') throw new DealError('role', '누가 한 동작인지 확인해 주세요.');
  if (!action || !nextActions(deal, by).includes(action.type)) throw new DealError('stage', '지금은 할 수 없는 단계예요.');
  const next: Deal = { ...deal, history: [...deal.history, { by, type: action.type, at: now }], updatedAt: now };
  switch (action.type) {
    case 'propose': {
      const place = typeof action.place === 'string' ? action.place.trim() : '';
      if (!place || [...place].length > 80 || /[\u0000-\u001F\u007F]/.test(place)) throw new DealError('appointment', '만날 곳은 80자 이내로 적어 주세요.');
      if (containsExactCoordinates(place)) throw new DealError('appointment', '정확한 좌표·지도 링크 대신 「○○역 2번 출구」처럼 적어 주세요.');
      if (!Number.isSafeInteger(action.meetAt) || action.meetAt < now - 60_000 || action.meetAt > now + 60 * 86_400_000) throw new DealError('appointment', '약속 시간은 지금부터 60일 이내로 정해 주세요.');
      return { ...next, stage: 'proposed', appointment: { meetAt: action.meetAt, place, proposedBy: by }, payment: undefined };
    }
    case 'accept': return { ...next, stage: 'agreed' };
    case 'request_payment': return { ...next, stage: 'payment_requested', payment: paymentRequest(deal.priceSats, action.payTo) };
    case 'paid': {
      if (typeof action.txid !== 'string' || !/^[a-f0-9]{64}$/.test(action.txid)) throw new DealError('txid', '거래 번호(64자리)를 확인해 주세요.');
      return { ...next, stage: 'paid', txid: action.txid };
    }
    case 'complete': return { ...next, stage: 'completed' };
    case 'cancel': {
      const reason = typeof action.reason === 'string' ? action.reason.trim().slice(0, 200) : undefined;
      return { ...next, stage: 'cancelled', ...(reason ? { cancelReason: reason } : {}) };
    }
  }
}

// ── 가격 제안(쪽지 카드) ─────────────────────────────────────────────────────────
/**
 * 제안 금액 검사 — 보낼 수 있는 최소 가격 이상, 지금 글 가격 미만. 문제가 없으면 null.
 * higherOffers(글의 「더 높은 값 제안 받기」 태그, 판매자 서명 범위 안)가 true 면 상한을 풀어 지금 가격 이상도 받는다.
 * 꺼진 글은 예전 그대로 — 더 비싸게 사겠다는 제안은 받지 않는다.
 */
export function offerProblem(sats: number, listPriceSats: number, higherOffers = false): string | null {
  if (!Number.isSafeInteger(sats) || sats <= 0) return '제안할 금액을 RVN 숫자로 적어 주세요.';
  if (sats < USED_MIN_PRICE_SATS) return `금액이 너무 작아요. 최소 ${satsToRvn(USED_MIN_PRICE_SATS)} RVN 이상이어야 보낼 수 있어요.`;
  if (higherOffers !== true && Number.isSafeInteger(listPriceSats) && listPriceSats > 0 && sats >= listPriceSats) return '지금 가격보다 낮은 금액만 제안할 수 있어요.';
  return null;
}
/** 글 하나 기준 제안 검사 — 가격·「더 높은 값 제안 받기」를 글에서 읽는다. 나눔 글은 제안을 받지 않는다. */
export function offerProblemFor(sats: number, listing: Pick<UsedListing, 'priceRvn' | 'giveaway' | 'higherOffers'>): string | null {
  if (listing.giveaway) return '나눔 글에는 가격을 제안하지 않아요.';
  let price: number;
  try { price = rvnToSats(listing.priceRvn); } catch { return '글 가격을 읽지 못했어요.'; }
  return offerProblem(sats, price, listing.higherOffers === true);
}
export type OfferState = 'pending' | 'accepted' | 'declined' | 'replaced';
export type OfferView = { offerId: string; sats: number; from: string; at: number; messageId: string; state: OfferState };
/**
 * 한 대화(글 하나·상대 하나)의 쪽지들 → 제안 상태. seller = 글의 판매자 열쇠.
 *  - 제안 카드는 판매자가 아닌 사람이 보낸 것만 센다(판매자가 자기 글에 제안할 수 없다).
 *  - 수락·거절 카드는 판매자가 보낸 것만, 아직 기다리는 제안에만, 수락은 금액이 제안과 같을 때만 센다. 먼저 온 답이 이긴다.
 *  - 같은 사람이 새 제안을 보내면 기다리던 앞 제안은 「replaced」.
 * 시간순(쪽지 시각, 같으면 번호)으로 읽는다. 돌려주는 Map 은 제안 번호 → 상태.
 */
export function offersIn(messages: readonly { id: string; from: string; at: number; card?: UsedCard }[], seller: string): Map<string, OfferView> {
  const out = new Map<string, OfferView>();
  for (const m of [...messages].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))) {
    const c = m.card;
    if (!c) continue;
    if (c.kind === 'offer') {
      if (m.from === seller || out.has(c.offerId)) continue;
      for (const o of out.values()) if (o.from === m.from && o.state === 'pending') o.state = 'replaced';
      out.set(c.offerId, { offerId: c.offerId, sats: c.sats, from: m.from, at: m.at, messageId: m.id, state: 'pending' });
      continue;
    }
    const o = out.get(c.offerId);
    if (m.from !== seller || !o || o.state !== 'pending') continue;
    if (c.kind === 'accept') { if (c.sats === o.sats) o.state = 'accepted'; }
    else o.state = 'declined';
  }
  return out;
}
/** 대화에서 가장 최근에 수락된 제안(판매자가 글 가격을 바꿀지 묻는 데 쓴다). 없으면 null. */
export function latestAccepted(offers: ReadonlyMap<string, OfferView>): OfferView | null {
  let best: OfferView | null = null;
  for (const o of offers.values()) if (o.state === 'accepted' && (!best || o.at > best.at)) best = o;
  return best;
}

/** 판매자 「내 글」의 제안 한 줄 — 어느 대화(상대)에서 왔는지까지. */
export type RankedOffer = OfferView & { listingId: string };
/**
 * 글 하나에 들어온 제안을 모든 대화에서 모아 높은 금액 순으로(같으면 먼저 온 제안 먼저).
 *  - 기다리는(pending)·수락한(accepted) 제안만. 거절·바뀐 제안은 뺀다.
 *  - 이 글 규칙(offerProblemFor)에 맞지 않는 제안은 뺀다 — 「더 높은 값 제안 받기」가 꺼진 글에 지금 가격 이상을 적어 보낸 카드는 세지 않는다.
 *  - 대화 상대가 곧 제안한 사람이다(offersIn 이 판매자가 보낸 제안 카드를 뺀다).
 */
export function rankOffers(threads: readonly { listingId: string; messages: readonly { id: string; from: string; at: number; card?: UsedCard }[] }[], listing: Pick<UsedListing, 'id' | 'seller' | 'priceRvn' | 'giveaway' | 'higherOffers'>): RankedOffer[] {
  const out: RankedOffer[] = [];
  for (const t of threads) {
    if (t.listingId !== listing.id) continue;
    for (const o of offersIn(t.messages, listing.seller).values()) {
      if ((o.state === 'pending' || o.state === 'accepted') && !offerProblemFor(o.sats, listing)) out.push({ ...o, listingId: t.listingId });
    }
  }
  return out.sort((a, b) => b.sats - a.sats || a.at - b.at || (a.offerId < b.offerId ? -1 : 1));
}
