import { FINAL_MIN_CONFIRMATIONS } from '../receipts/params';
import { canonicalJson, plain } from '../creator/bytes';
import { candidateCeilingBps } from '../creator/fee-policy';
import { feeKindOf } from '../creator/fee-track-v2';
import {
  MIN_FEE_OUTPUT_ATOMS, PRODUCT_DUST_ATOMS, PRODUCT_FEE_CAP_ATOMS, encodeOrderMemo, feeReceiptOf, orderFee, orderHash, parseOrderMemo, validateOrderPreimage,
  type FeeReceipt, type OrderPreimage, type OrderSplitRow,
} from '../creator/product-doc';
import { MARKET_FEE_ADDRESS, MARKET_FEE_BPS_CEILING, MAX_PRICE_ATOMS, isRvnAddress } from '../creator/trade-primitives';
import { extFail, groupbuyShippingAtoms, isInt, type DeliveryMethod, type VerifiedProductExt } from './ext';
import { MAX_ORDER_QTY, SELF_REFERRAL_POLICY, SHARE_DUST_ATOMS, SHARE_RATE_MAX_PCT, type SelfReferralPolicy } from './params';

/*
 * 결제 출력 분할(공유 수익) — 결정문 §27 · §28 · §29. 순수 함수, 정수 atoms(bigint)만 — 부동소수 없음.
 *
 *   총액 T = 단가 × 수량 + 배송비 S (수수료 전)      ← 공유 몫·플랫폼 수수료의 **같은** 기준(§29 ① 7/7: 배송비 포함 결제 총액 하나로 통일)
 *   공유 몫  = floor(T × 공유% / 100)
 *   수수료   = product-doc.ts orderFee(단가, 적용 요율, {qty, 배송비}) — fee-policy.ts quoteFee 가 지나는 바로 그 경로(내림 → 상한 500 RVN → 면제선)
 *              (적용 요율은 호출 측이 quoteFee(...).appliedBps 로 넘긴다 — 요율 판단은 그 한 곳. 같은 주문이면 feeAtoms 가 quoteFee(...).fee.feeAtoms 와 같다)
 *   제작자 몫 = T − 공유 몫 − 수수료  (구매자는 T 만 낸다; 공유·수수료는 제작자 몫에서 나간다)
 *   예: 100 RVN·배송 0·공유 10%·요율 1% → 제작자 89 · 공유 10 · 플랫폼 1. 배송 5 RVN 이면 총액 105 → 공유 10.5 · 플랫폼 1.05 · 제작자 93.45.
 *   (§28 의 「공유 몫 = 상품가(배송비 제외)」 안은 §29 에서 총액 기준으로 바뀌었다.)
 *
 * 공유 몫이 0 이 되는 경우(출력 없음, 돈은 제작자에게): 공유자 없음 · 공유 0% · 먼지 한도 미만(「공유 몫 생략됨」) ·
 *   자기 추천(공유자 = 구매자, 정책 'zero') · 공유자 = 제작자(payTo/판매자 주소, 같은 사람이라 출력 하나로 합침).
 * 거래당 공유 출력은 최대 1개(공유자 인자가 하나뿐이고 assertSplitOutputs 가 다시 센다). 추천 몫 R 은 없다(§29 삭제).
 * 주문 해시(RVLT 메모)는 이 분할표(수령 주소·금액)를 담는다 — shareSplitOrder.
 * 묶음(리뷰 2 수리): ShareSplit 은 공유자·구매자·수령 방식까지 품는다. 분할표·주문 원문·출력을 만들 때마다 문서로 productShareSplit 을 **다시 계산해**
 *   들고 온 ShareSplit 과 칸 하나까지 같아야 한다(중간에서 고친 수수료 0·공유 35 RVN·수량 3·공유자 바꿔치기 거절). 출력은 주문 원문과 그 메모가 짝일 때만 만든다.
 *   매장 수령(gate.ts verifyPickup)은 verifyOrderPayment 로 「문서로 다시 계산한 분할표 = 주문 원문 분할표 = 체인 출력」을 확인한다.
 * 환불: 비수탁이라 나간 수수료·공유 몫은 되돌리지 않는다(SHARE_TEXT_KO.refundNotice 를 결제 전에 보여 준다).
 */

export type ShareStatus = 'none' | 'off' | 'paid' | 'dust-omitted' | 'self-buyer-zero' | 'self-buyer-allowed' | 'self-creator-merged';
export type ShareSplit = {
  unitPriceAtoms: string; qty: number;
  goodsAtoms: string; shippingAtoms: string; totalAtoms: string;
  creatorAtoms: string; shareAtoms: string; feeAtoms: string;
  /** 공유 몫 산출값(먼지·자기 추천 처리 전). */ shareComputedAtoms: string;
  sharePct: number; shareStatus: ShareStatus;
  /** 공유자 = 구매자 표시(정책 'allow' 로 지급했거나 'zero' 로 0 처리). */ selfReferral: boolean;
  feeBps: number; feeCapped: boolean; feeReceipt: FeeReceipt;
  /** 계산에 쓴 공유자·구매자(없으면 null). 분할표·출력은 이 공유자로만 만든다(따로 인자로 받지 않는다). */ sharer: string | null; buyer: string | null;
  /** 공동구매 수령 방식(공동구매가 아니면 null). */ delivery: DeliveryMethod | null;
};
/** 분할 재계산에 쓰는 정책 인자(기본 = params.ts). 처음 계산할 때 바꿨다면 분할표·주문·출력에도 같은 값을 넘긴다. */
export type SplitPolicy = { selfReferralPolicy?: SelfReferralPolicy; shareDustAtoms?: bigint; maxSharePct?: number };
export type SplitInput = {
  /** 단가(atoms, 양의 정수). */ priceAtoms: bigint;
  /** 수량(기본 1). */ qty?: number;
  /** 배송비(atoms, 기본 0). */ shippingAtoms?: bigint;
  /** 적용 수수료 요율(bps) — quoteFee(...).appliedBps. */ feeBps: number;
  /** 문서의 공유 % — shareRateOf / validateProductExt 결과. */ sharePct: number;
  sharer?: string | null; buyer?: string | null;
  /** 제작자 쪽 주소(문서 payTo, 판매자 공개키 주소). 공유자가 이 중 하나면 합친다. */ creatorAddresses: readonly string[];
  maxSharePct?: number; selfReferralPolicy?: SelfReferralPolicy; shareDustAtoms?: bigint;
  feeCapAtoms?: bigint; minFeeOutputAtoms?: bigint;
};

const isAtoms = (n: unknown): n is bigint => typeof n === 'bigint' && n >= 0n && n <= MAX_PRICE_ATOMS * BigInt(MAX_ORDER_QTY);

export function computeShareSplit(p: SplitInput): ShareSplit {
  const qty = p.qty ?? 1, ship = p.shippingAtoms ?? 0n, max = p.maxSharePct ?? SHARE_RATE_MAX_PCT;
  const policy = p.selfReferralPolicy ?? SELF_REFERRAL_POLICY, dust = p.shareDustAtoms ?? SHARE_DUST_ATOMS;
  if (!isAtoms(p.priceAtoms) || p.priceAtoms <= 0n || p.priceAtoms > MAX_PRICE_ATOMS) extFail('split', 'price');
  if (!isInt(qty, 1, MAX_ORDER_QTY)) extFail('split', 'qty');
  if (!isAtoms(ship) || ship > MAX_PRICE_ATOMS) extFail('split', 'shipping');
  if (!isInt(max, 0, 100) || !isInt(p.sharePct, 0, max)) extFail('share-rate', 'pct');
  if (policy !== 'zero' && policy !== 'allow') extFail('split', 'policy');
  if (typeof dust !== 'bigint' || dust < 0n) extFail('split', 'dust');
  if (!Array.isArray(p.creatorAddresses) || p.creatorAddresses.length < 1 || !p.creatorAddresses.every(isRvnAddress)) extFail('split', 'creator-address');
  const sharer = p.sharer ?? null, buyer = p.buyer ?? null;
  if (sharer !== null && !isRvnAddress(sharer)) extFail('share-link', 'sharer-address');
  if (sharer === MARKET_FEE_ADDRESS) extFail('share-link', 'sharer-is-fee-address');
  if (buyer !== null && !isRvnAddress(buyer)) extFail('split', 'buyer-address');

  const { amounts, fee } = orderFee(p.priceAtoms, p.feeBps, { qty, shippingAtoms: ship },
    { capAtoms: p.feeCapAtoms ?? PRODUCT_FEE_CAP_ATOMS, minOutputAtoms: p.minFeeOutputAtoms ?? MIN_FEE_OUTPUT_ATOMS });
  const goods = amounts.goodsAtoms, total = amounts.totalAtoms;
  const computed = sharer === null ? 0n : (total * BigInt(p.sharePct)) / 100n;

  let status: ShareStatus, share = 0n, self = false;
  if (sharer === null) status = 'none';
  else if (p.sharePct === 0) status = 'off';
  else if (p.creatorAddresses.includes(sharer)) status = 'self-creator-merged';
  else if (buyer !== null && sharer === buyer) {
    self = true;
    if (policy === 'zero') status = 'self-buyer-zero';
    else if (computed < dust) status = 'dust-omitted';
    else { status = 'self-buyer-allowed'; share = computed; }
  } else if (computed < dust) status = 'dust-omitted';
  else { status = 'paid'; share = computed; }

  const creator = total - share - fee.actualAtoms;
  if (creator < PRODUCT_DUST_ATOMS) extFail('split', 'creator-below-dust');
  if (creator + share + fee.actualAtoms !== total) extFail('split', 'sum');
  return {
    unitPriceAtoms: String(p.priceAtoms), qty,
    goodsAtoms: String(goods), shippingAtoms: String(ship), totalAtoms: String(total),
    creatorAtoms: String(creator), shareAtoms: String(share), feeAtoms: String(fee.actualAtoms), shareComputedAtoms: String(computed),
    sharePct: p.sharePct, shareStatus: status, selfReferral: self, feeBps: p.feeBps, feeCapped: fee.capped, feeReceipt: feeReceiptOf(p.feeBps, fee),
    sharer, buyer, delivery: null,
  };
}

/**
 * 검증된 문서 하나로 분할: 단가 = 문서 price, 공유 % = 문서 x.shareRatePct, 배송비 = 공동구매 서명 줄(수령 방식별), 제작자 주소 = payTo·판매자 주소.
 * 문서에 없는 값(주소·배송비·%)을 인자로 받지 않는다.
 * 수수료 요율 = min(o.feeBps(= quoteFee(...).appliedBps), 종류 후보 상한) — 문서 feeBps 는 요율을 낮추지 못한다(감사 M3). 호출 측이 천장보다 높은 요율을 넣어도 묶인다.
 */
export function productShareSplit(v: VerifiedProductExt, o: {
  feeBps: number; qty?: number; delivery?: DeliveryMethod; sharer?: string | null; buyer?: string | null;
} & SplitPolicy): ShareSplit {
  if (!isInt(o.feeBps, 0, MARKET_FEE_BPS_CEILING)) extFail('split', 'fee-bps');
  const feeBps = Math.min(o.feeBps, candidateCeilingBps(feeKindOf(v.doc.kind, v.doc.x)));
  let ship = 0n, delivery: DeliveryMethod | null = null;
  if (v.ext.groupbuy) {
    const methods = v.ext.groupbuy.delivery.methods;
    if (o.delivery === undefined && methods.length > 1) extFail('split', 'delivery-required');
    delivery = o.delivery ?? methods[0];
    ship = groupbuyShippingAtoms(v.ext.groupbuy, delivery);
  }
  else if (o.delivery !== undefined && o.delivery !== 'store') extFail('split', 'delivery-not-signed');
  if (o.qty !== undefined && o.qty !== 1 && !v.ext.groupbuy) extFail('split', 'qty');
  if (v.ext.groupbuy && o.qty !== undefined && o.qty > v.ext.groupbuy.stock) extFail('split', 'qty-above-stock');
  const s = computeShareSplit({
    priceAtoms: BigInt(v.doc.price), qty: o.qty, shippingAtoms: ship, feeBps, sharePct: v.ext.shareRatePct,
    sharer: o.sharer, buyer: o.buyer, creatorAddresses: [v.doc.payTo, v.sellerAddress],
    maxSharePct: o.maxSharePct, selfReferralPolicy: o.selfReferralPolicy, shareDustAtoms: o.shareDustAtoms,
  });
  return { ...s, delivery };
}

/** 들고 온 ShareSplit 을 문서로 다시 계산해 칸 하나까지 같은지(모르는 칸·빠진 칸도 거절). 다르면 'split: tampered'. */
export function assertShareSplitIntact(v: VerifiedProductExt, s: ShareSplit, policy: SplitPolicy = {}): void {
  if (!plain(s)) extFail('split', 'tampered');
  let same = false;
  try {
    const again = productShareSplit(v, { feeBps: s.feeBps, qty: s.qty, delivery: s.delivery ?? undefined, sharer: s.sharer, buyer: s.buyer, ...policy });
    same = canonicalJson(again) === canonicalJson(s);
  } catch { same = false; }
  if (!same) extFail('split', 'tampered');
}

export type SplitOutput = { role: 'seller' | 'share' | 'fee' | 'memo'; address: string | null; atoms: string; scriptHex?: string };

/**
 * 분할표(메모 제외) = 판매자(문서 payTo) → (몫 > 0) 공유자(s.sharer) → (수수료 > 0) 수수료(코드 고정 주소). 출력과 주문 원문 split 칸이 이 값 하나에서 나온다.
 * 먼저 assertShareSplitIntact. 공유자는 payTo·판매자 공개키 주소·수수료 주소일 수 없다.
 */
export function shareSplitRows(v: VerifiedProductExt, s: ShareSplit, policy: SplitPolicy = {}): OrderSplitRow[] {
  if (v.doc.payTo === MARKET_FEE_ADDRESS) extFail('split', 'pay-to-is-fee');
  assertShareSplitIntact(v, s, policy);
  if (s.unitPriceAtoms !== v.doc.price) extFail('split', 'unit-price');
  const rows: OrderSplitRow[] = [{ role: 'seller', address: v.doc.payTo, atoms: s.creatorAtoms }];
  if (BigInt(s.shareAtoms) > 0n) {
    const a = s.sharer;
    if (a === null || !isRvnAddress(a)) extFail('split', 'sharer-missing');
    if (a === v.doc.payTo || a === v.sellerAddress || a === MARKET_FEE_ADDRESS) extFail('split', 'share-address');
    rows.push({ role: 'share', address: a as string, atoms: s.shareAtoms });
  }
  if (BigInt(s.feeAtoms) > 0n) rows.push({ role: 'fee', address: MARKET_FEE_ADDRESS, atoms: s.feeAtoms });
  return rows;
}

/**
 * 출력 순서 = shareSplitRows → 메모. order = 메모에 실을 주문 원문: 이 분할로 다시 만든 원문과 해시가 같고, memo = encodeOrderMemo(orderHash(order)) 여야 한다
 * (모양만 맞는 메모·다른 분할표의 메모를 붙이지 못한다).
 */
export function shareSplitOutputs(v: VerifiedProductExt, s: ShareSplit, order: OrderPreimage, memoScriptHex: string, policy: SplitPolicy = {}): SplitOutput[] {
  const expected = shareSplitOrder(v, s, { buyerKeyHash: order?.buyerKeyHash, nonce: order?.nonce }, policy);
  let h = '';
  try { h = orderHash(order); } catch { extFail('split', 'order'); }
  if (h !== orderHash(expected)) extFail('split', 'order-mismatch');
  if (memoScriptHex !== encodeOrderMemo(h)) extFail('split', 'memo');
  const out: SplitOutput[] = expected.split.map(r => ({ ...r }));
  out.push({ role: 'memo', address: null, atoms: '0', scriptHex: memoScriptHex });
  assertSplitOutputs(out, s.totalAtoms, v.doc.payTo, [v.sellerAddress]);
  return out;
}

/**
 * 주문 원문 v2(§29 ②) — priceAtoms = 총액(수수료 전), unitPriceAtoms·qty·shippingAtoms 별도, split = 공유 몫을 포함한 분할표(주소·금액).
 * 이 원문의 orderHash 를 encodeOrderMemo 로 메모에 싣고, 같은 분할·원문으로 shareSplitOutputs 를 만든다.
 */
export function shareSplitOrder(v: VerifiedProductExt, s: ShareSplit, buyer: { buyerKeyHash: string; nonce: string }, policy: SplitPolicy = {}): OrderPreimage {
  return validateOrderPreimage({ productId: v.productId, docHash: v.docHash, payTo: v.doc.payTo, unitPriceAtoms: s.unitPriceAtoms, qty: s.qty,
    shippingAtoms: s.shippingAtoms, priceAtoms: s.totalAtoms, split: shareSplitRows(v, s, policy), buyerKeyHash: buyer.buyerKeyHash, nonce: buyer.nonce });
}

/** 출력 묶음 재검사(서명 직전에도 부른다): 판매자 1·공유 ≤ 1·수수료 ≤ 1·메모 1, 합계 = 총액, 공유자 ≠ payTo·수수료 주소·제작자 주소, 금액은 양의 정수. */
export function assertSplitOutputs(out: readonly SplitOutput[], totalAtoms: string, payTo: string, otherCreatorAddresses: readonly string[] = []): void {
  const feeAddress = MARKET_FEE_ADDRESS;
  const n = (r: SplitOutput['role']) => out.filter(o => o.role === r).length;
  if (n('seller') !== 1 || n('share') > 1 || n('fee') > 1 || n('memo') !== 1 || out.length !== 2 + n('share') + n('fee')) extFail('split', 'roles');
  let sum = 0n;
  for (const o of out) {
    if (!/^(0|[1-9]\d{0,20})$/.test(o.atoms)) extFail('split', 'atoms');
    if (o.role === 'memo') { if (o.atoms !== '0') extFail('split', 'memo-amount'); continue; }
    if (BigInt(o.atoms) <= 0n) extFail('split', 'zero-output');
    sum += BigInt(o.atoms);
  }
  if (sum !== BigInt(totalAtoms)) extFail('split', 'sum');
  const seller = out.find(o => o.role === 'seller'), share = out.find(o => o.role === 'share'), fee = out.find(o => o.role === 'fee');
  if (seller?.address !== payTo) extFail('split', 'seller-address');
  if (fee && fee.address !== feeAddress) extFail('split', 'fee-address');
  if (share && (share.address === payTo || share.address === feeAddress || otherCreatorAddresses.includes(share.address as string))) extFail('split', 'share-address');
}

/* ── 체인 결제 확인(매장 수령 등) ─────────────────────────────────── */

/** 매장 수령 전 최소 확인 수 = FINAL(6, 되돌릴 수 없는 실물 인도). 시험망 실측 반영(대표 승인 10-14), 근거 docs/testnet-measure. */
export const PICKUP_MIN_CONFIRMATIONS = FINAL_MIN_CONFIRMATIONS;
/** 체인에서 읽은 거래 출력 하나(조회는 호출 측). 메모 출력은 address null·scriptHex. */
export type ChainOutput = { address: string | null; atoms: string; scriptHex?: string | null };
export type ChainTx = { confirmations: number; outputs: readonly ChainOutput[] };

/**
 * 「돈이 실제로 냈는가」 — 문서로 다시 계산한 분할표 = 주문 원문 분할표 = 체인 출력.
 *   ① 주문 원문의 상품 ID·문서 해시·payTo·단가가 이 문서와 같다.
 *   ② 문서(단가·공유 %·서명된 배송비 줄)와 feeBps(그 높이의 quoteFee(...).appliedBps)로 productShareSplit 을 다시 계산해 만든 주문 원문의 해시가 주문 원문 해시와 같다
 *      (공유자는 주문 원문의 share 줄 주소, 수령 방식은 서명된 방식 중 맞는 것).
 *   ③ 확인 수 ≥ minConfirmations, 거래에 RVLT 메모가 정확히 하나이고 그 메모 = encodeOrderMemo(주문 해시), 분할표의 줄마다 같은 주소·같은 금액 출력이 따로 있다.
 * 맞으면 주문 해시를 돌려준다. 아니면 'split' 오류(detail: order·order-product·order-not-from-doc·unconfirmed·memo·output-missing).
 */
export function verifyOrderPayment(v: VerifiedProductExt, order: OrderPreimage, tx: ChainTx, o: { feeBps: number; minConfirmations?: number } & SplitPolicy): string {
  let ord: OrderPreimage;
  try { ord = validateOrderPreimage(order); } catch { return extFail('split', 'order'); }
  if (ord.productId !== v.productId || ord.docHash !== v.docHash || ord.payTo !== v.doc.payTo || ord.unitPriceAtoms !== v.doc.price) extFail('split', 'order-product');
  const h = orderHash(ord);
  const policy: SplitPolicy = { selfReferralPolicy: o.selfReferralPolicy, shareDustAtoms: o.shareDustAtoms, maxSharePct: o.maxSharePct };
  const sharer = ord.split.find(r => r.role === 'share')?.address ?? null;
  const methods: (DeliveryMethod | undefined)[] = v.ext.groupbuy ? [...v.ext.groupbuy.delivery.methods] : [undefined];
  let fromDoc = false;
  for (const m of methods) {
    try {
      const s = productShareSplit(v, { feeBps: o.feeBps, qty: ord.qty, delivery: m, sharer, ...policy });
      if (orderHash(shareSplitOrder(v, s, { buyerKeyHash: ord.buyerKeyHash, nonce: ord.nonce }, policy)) === h) { fromDoc = true; break; }
    } catch { /* 이 방식으로는 안 맞는다 */ }
  }
  if (!fromDoc) extFail('split', 'order-not-from-doc');
  const minConf = o.minConfirmations ?? PICKUP_MIN_CONFIRMATIONS;
  if (!isInt(minConf, 1, 1_000_000)) extFail('split', 'min-confirmations');
  if (!tx || !isInt(tx.confirmations, 0, Number.MAX_SAFE_INTEGER) || tx.confirmations < minConf) extFail('split', 'unconfirmed');
  const outs = Array.isArray(tx.outputs) ? tx.outputs : [];
  const memos = outs.filter(x => x && typeof x.scriptHex === 'string' && parseOrderMemo(x.scriptHex) !== null);
  if (memos.length !== 1 || memos[0].scriptHex !== encodeOrderMemo(h)) extFail('split', 'memo');
  const used = new Set<number>();
  for (const r of ord.split) {
    const i = outs.findIndex((x, k) => !used.has(k) && !!x && x.address === r.address && x.atoms === r.atoms);
    if (i < 0) extFail('split', 'output-missing');
    used.add(i);
  }
  return h;
}
