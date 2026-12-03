/**
 * 물건·서비스 결제 QR(데스크탑) — RVN(기본) 또는 BTC(보조)로 낸다. 12-03 대표 결정 「허용되는 것은 켜고, 금지되는 것은 끈다」.
 * 폰·웹 정본은 ravenvault 저장소 core/market/btc-pay.ts(claude/rv-btc-pay 53e8d49). 결제 QR 은 **바이트까지 같은 형식**이라
 * 데스크탑이 띄운 QR 을 폰이 내고, 폰이 띄운 QR 을 데스크탑이 낸다(scripts/btc-pay.test.mjs 가 두 구현을 서로 맞춰 본다).
 *
 * 허용(판매자 이용료 1% → 운영자): 실물 물건 · 오프라인 서비스 · 토큰이 아닌 디지털 물건의 값.
 * 금지: 비트코인으로 레이븐코인 자산(토큰)을 사는 것 — 요청에 `asset` 이 있으면 BTC 는 버리고(RVN 만) 러스트도 거절한다.
 *
 * BTC 규칙(데스크탑은 서명을 러스트 src-tauri/src/btc.rs `btc_pay_order` 가 한다 — 아래 계획을 거기서 다시 계산한다):
 *   · 한 거래: [판매자 ← 값−이용료, 운영자 ← 이용료(546 sat 이상일 때만), 거스름 → 내 m/84'/…/1/i]. RBF 켬.
 *   · 이용료 = floor(값 × 1%). 546 sat 미만이면 출력 없이 면제(「이용료 면제(소액)」) — 올려 받지 않는다.
 *   · 한도 0.001 BTC 는 「값」에만 걸린다. 네트워크 수수료는 구매자가 값 위에 더 낸다.
 *   · 운영자 BTC 주소는 대표가 정할 때까지 자리표시 — 그동안 BTC 결제는 열리지 않는다(만들기·내기 모두). 주소를 지어내지 않는다.
 *
 * 결제 QR 형식(정본과 같다 — 바꾸면 v 를 올린다):
 *   ravenvault://pay?v=1&d=<encodeURIComponent(JSON)>      (전체 3000자 이하)
 *   JSON = { v: 1, kind: 'goods'|'service', title: 1~80 글자(제어·방향 글자 금지, 앞뒤 공백 제거),
 *            ref: 16자 소문자 hex, exp: 만료 Unix ms(만들 때 = 지금 + 30분),
 *            rvn?: { payTo: R…, sats }, btc?: { payTo: bc1…(QR 마다 새 주소), sats(만들 때 1..100,000) }, asset?: 1~64자 }
 *   rvn·btc 중 하나 이상. 모르는 필드는 버린다. asset 이 있으면 btc 를 버린다.
 *
 * 판매자 받음 확인(0-conf 사기 막기):
 *   · QR 마다 새 BTC 주소 + 만들 때의 기존 거래(기준선)는 무시. 새 주소가 없으면 만들지 않는다(조용히 다시 쓰지 않는다).
 *   · 「받았어요」는 조회 두 곳이 모두 답하고 모두 같은 거래가 블록에 들어갔다고 할 때만. 앞 QR 로 정산한 거래는 다시 세지 않는다.
 *   · RVN 은 판매자 몫과 사토시까지 같은 새 출력만 센다(내 노드의 거래 목록).
 * 🔴 이 파일은 열쇠를 모른다.
 */
import { isValidRvnAddressStrict } from '../wallet-offline/base58check';
import { feeAmount, MIN_FEE_OUTPUT_ATOMS, PRODUCT_DUST_ATOMS } from '../creator/product-doc';
import { PLATFORM_ADDRESS } from './auction';
import {
  BTC_LIMIT_SATS, BTC_MAX_FEE_RATE, BTC_MAX_FEE_SATS, BTC_MAX_INPUTS, BTC_MIN_FEE_RATE, checkBtcAddress, estimateVbytes,
  type BtcAddressKind, type BtcNet, type Utxo,
} from '../btc/rules';
import { both, parseTxs, type Get } from '../btc/esplora';

/**
 * 운영자(레이븐볼트) BTC 이용료 주소 — 12-03 대표가 정한 메인넷 P2WPKH(bc1q…). 폰·웹 정본(ravenvault core/market/btc-pay.ts)과
 * 러스트 btc.rs `PLATFORM_BTC_ADDRESS` 와 같아야 한다. 틀린 값이면 BTC 결제는 닫힌다(BtcPayError 'no-operator-address').
 */
export const PLATFORM_BTC_ADDRESS = 'bc1qqsc58exv8mghyytn74y06393ycvhgnr6x9q27h';
export const BTC_PAY_FEE_BPS = 100;
export const BTC_FEE_DUST_SATS = 546;
export const PAY_QR_PREFIX = 'ravenvault://pay?v=1&d=';
export const PAY_QR_MAX = 3000;
export const PAY_QR_TTL_MS = 30 * 60_000;
export const PAY_KINDS = ['goods', 'service'] as const;
export type PayKind = typeof PAY_KINDS[number];
const LIMIT = Number(BTC_LIMIT_SATS);

export type BtcPayProblem = 'no-operator-address' | 'token' | 'seller-address' | 'price' | 'seller-dust' | 'over-limit' | 'expired' | 'no-fresh-address';
export const BTC_PAY_PROBLEM_TEXT: Record<BtcPayProblem, string> = {
  'no-operator-address': '비트코인 결제는 아직 준비 중이에요. 운영자 비트코인 주소가 정해지면 열려요. 지금은 RVN으로 내 주세요.',
  token: '비트코인으로는 레이븐코인 자산(토큰)을 살 수 없어요. RVN으로 내 주세요.',
  'seller-address': '판매자 비트코인 주소가 맞지 않아요. 판매자에게 결제 QR을 다시 받아 주세요.',
  price: '결제 금액을 다시 확인해 주세요.',
  'seller-dust': '너무 작은 금액이에요. 비트코인은 이보다 작으면 보낼 수 없어요.',
  'over-limit': 'BTC는 한 번에 0.001 BTC까지예요.',
  expired: '결제 QR 시간이 지났어요. 판매자에게 새 QR을 받아 주세요.',
  'no-fresh-address': '아직 시간이 남은 BTC 결제 QR이 너무 많아요. 30분 안에 앞 QR 시간이 지나면 다시 만들 수 있어요. 지금은 RVN 값만 적어 주세요.',
};
export class BtcPayError extends Error {
  constructor(readonly problem: BtcPayProblem) { super(BTC_PAY_PROBLEM_TEXT[problem]); this.name = 'BtcPayError'; }
}
const BAD_QR = '결제 QR을 읽지 못했어요. 판매자에게 다시 보여 달라고 해 주세요.';

// ───────────── 결제 QR ─────────────

export type PayRequest = {
  v: 1; kind: PayKind; title: string; ref: string; exp: number;
  rvn?: { payTo: string; sats: number };
  btc?: { payTo: string; sats: number };
  asset?: string;
};
const REF = /^[a-f0-9]{16}$/;
const HIDDEN = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/;
const safeSats = (n: unknown, min = 1, max = 2_100_000_000_000_000): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
const netName = (net: BtcNet) => net;

/** 결제 요청 검사 — 맞지 않으면 던진다. 아는 필드만 다시 싣는다. 토큰 주문(asset)은 btc 를 버린다. 읽기는 한도를 넘는 BTC 값도 받는다(btcOffered 가 숨긴다). */
export function checkPayRequest(value: unknown, net: BtcNet = 'main'): PayRequest {
  const v = value as PayRequest | null;
  const bad = () => new Error(BAD_QR);
  if (!v || typeof v !== 'object' || v.v !== 1 || !(PAY_KINDS as readonly string[]).includes(v.kind) || typeof v.title !== 'string' || !v.title.trim()
    || [...v.title].length > 80 || HIDDEN.test(v.title) || typeof v.ref !== 'string' || !REF.test(v.ref) || !safeSats(v.exp, 1)) throw bad();
  if (v.asset !== undefined && (typeof v.asset !== 'string' || !v.asset || v.asset.length > 64)) throw bad();
  if (!v.rvn && !v.btc) throw bad();
  if (v.rvn && (typeof v.rvn !== 'object' || typeof v.rvn.payTo !== 'string' || !isValidRvnAddressStrict(v.rvn.payTo) || !v.rvn.payTo.startsWith('R') || !safeSats(v.rvn.sats, 1))) throw bad();
  if (v.btc && (typeof v.btc !== 'object' || typeof v.btc.payTo !== 'string' || !checkBtcAddress(v.btc.payTo, netName(net)).ok || cleanEq(v.btc.payTo) || !safeSats(v.btc.sats, 1))) throw bad();
  const out: PayRequest = {
    v: 1, kind: v.kind, title: v.title.trim(), ref: v.ref, exp: v.exp,
    ...(v.rvn ? { rvn: { payTo: v.rvn.payTo, sats: v.rvn.sats } } : {}),
    ...(v.btc ? { btc: { payTo: v.btc.payTo, sats: v.btc.sats } } : {}),
    ...(v.asset ? { asset: v.asset } : {}),
  };
  if (out.asset) { delete out.btc; if (!out.rvn) throw new BtcPayError('token'); }
  return out;
}
/** 「bitcoin:…」·빈칸이 섞인 주소는 결제 QR 안에서는 받지 않는다(정본은 주소 글자 그대로만 싣는다). */
const cleanEq = (a: string) => a !== a.trim() || /[\s?:]/.test(a);

/** 판매자: 새 결제 요청. BTC 값은 한도 안 · 판매자 몫이 먼지보다 커야 한다. 유효 시간은 지금부터 30분. */
export function makePayRequest(input: { kind: PayKind; title: string; rvn?: { payTo: string; sats: number }; btc?: { payTo: string; sats: number } }, opts: { net?: BtcNet; now?: number; ref?: string; operator?: string | null } = {}): PayRequest {
  const net = opts.net ?? 'main';
  if (input.btc) {
    // 운영자 BTC 주소가 정해지기 전에는 BTC 값을 싣지 않는다(화면만이 아니라 여기서도 막는다).
    if (!btcPayReady(net, opts.operator)) throw new BtcPayError('no-operator-address');
    if (!safeSats(input.btc.sats, 1)) throw new BtcPayError('price');
    if (input.btc.sats > LIMIT) throw new BtcPayError('over-limit');
    const to = checkBtcAddress(input.btc.payTo, net);
    if (!to.ok) throw new BtcPayError('seller-address');
    if (btcFeeSplit(input.btc.sats).sellerGetsSats < btcDustLimit(to.kind)) throw new BtcPayError('seller-dust');
  }
  const r = checkPayRequest({ v: 1, kind: input.kind, title: input.title, ref: opts.ref ?? newPayRef(), exp: (opts.now ?? Date.now()) + PAY_QR_TTL_MS, ...(input.rvn ? { rvn: input.rvn } : {}), ...(input.btc ? { btc: input.btc } : {}) }, net);
  if (r.rvn) rvnPaySplit(r);
  return r;
}
export function payRequestText(request: PayRequest, net: BtcNet = 'main'): string {
  const text = PAY_QR_PREFIX + encodeURIComponent(JSON.stringify(checkPayRequest(request, net)));
  if (text.length > PAY_QR_MAX) throw new Error(BAD_QR);
  return text;
}
/** 손님: QR 글 → 요청. now 를 주면 시간이 지난 QR 은 열지 않는다. */
export function readPayRequest(raw: string, net: BtcNet = 'main', now?: number): PayRequest {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text.startsWith(PAY_QR_PREFIX) || text.length > PAY_QR_MAX) throw new Error('레이븐볼트 결제 QR이 아니에요.');
  let value: unknown;
  try { value = JSON.parse(decodeURIComponent(text.slice(PAY_QR_PREFIX.length))); } catch { throw new Error(BAD_QR); }
  const r = checkPayRequest(value, net);
  if (now !== undefined && payRequestExpired(r, now)) throw new BtcPayError('expired');
  return r;
}
export const payRequestExpired = (r: Pick<PayRequest, 'exp'>, now: number): boolean => now >= r.exp;
export function newPayRef(random: (n: number) => Uint8Array = n => globalThis.crypto.getRandomValues(new Uint8Array(n))): string {
  return Array.from(random(8), b => b.toString(16).padStart(2, '0')).join('');
}
export const btcOverLimit = (r: PayRequest): boolean => !!r.btc && r.btc.sats > LIMIT;
export const btcOffered = (r: PayRequest): boolean => !!r.btc && !r.asset && !btcOverLimit(r);
/** 판매자 값 오타 막기: 지난번 RVN:BTC 비율과 3배 넘게 다르면 true. 시세는 쓰지 않는다. */
export function ratioLooksOff(previous: number | null | undefined, rvnSats: number, btcSats: number): boolean {
  if (!previous || !(previous > 0) || !(rvnSats > 0) || !(btcSats > 0)) return false;
  const now = rvnSats / btcSats;
  return now > previous * 3 || now < previous / 3;
}

// ───────────── RVN 나누기(중고 거래 used/deal.ts 와 같은 규칙) ─────────────

export const RVN_MIN_PRICE_SATS = Number(PRODUCT_DUST_ATOMS);
export type RvnPaySplit = { total: number; toSeller: number; devFee: number; feeExempt: boolean; bps: number; outputs: { address: string; sats: number }[] };
/**
 * 한 점(고유) 자산 — 러스트 auction::is_unique_asset 과 같은 한 정의: `#` 이 맨 앞이 아니고 앞뒤가 있으며(`#` 하나), `!` 주인 자격이 아니다.
 * 결제 QR 은 수량을 싣지 않는다 — 한 점은 늘 1개다.
 */
export function isUniqueAsset(name: string): boolean {
  const n = name.trim();
  if (!n || n.endsWith('!')) return false;
  const i = n.indexOf('#');
  return i > 0 && i < n.length - 1 && n.indexOf('#', i + 1) < 0;
}
/** 이 주문의 이용료 요율(bps) — 12-03 대표 결정: 물건·서비스 1% · 자산을 건네면 한 점만 1%, 수량형 자산은 0(이용료 출력 없음). 러스트 pay_qr::fee_bps_for 와 같다. */
export function rvnPayFeeBps(asset?: string): number { return asset !== undefined && !isUniqueAsset(asset) ? 0 : BTC_PAY_FEE_BPS; }
/** 값 안에서 요율만큼(내림 · 상한 500 RVN · 0.01 RVN 미만이면 면제). 판매자 주소가 운영자 주소면 출력 하나로. */
export function rvnPaySplit(r: Pick<PayRequest, 'rvn' | 'asset'>): RvnPaySplit {
  if (!r.rvn) throw new Error('이 결제 QR은 RVN을 받지 않아요.');
  const { payTo, sats } = r.rvn;
  if (!payTo.startsWith('R') || !isValidRvnAddressStrict(payTo)) throw new Error('판매자 받을 주소(R로 시작)를 확인해 주세요.');
  if (!Number.isSafeInteger(sats) || sats < RVN_MIN_PRICE_SATS) throw new Error(`가격이 너무 작아요. 최소 ${RVN_MIN_PRICE_SATS / 1e8} RVN 이상이어야 보낼 수 있어요.`);
  const bps = rvnPayFeeBps(r.asset);
  const devFee = bps ? Number(feeAmount(BigInt(sats), bps).actualAtoms) : 0;
  const toSeller = sats - devFee;
  const outputs = payTo === PLATFORM_ADDRESS || devFee === 0
    ? [{ address: payTo, sats: payTo === PLATFORM_ADDRESS ? sats : toSeller }]
    : [{ address: payTo, sats: toSeller }, { address: PLATFORM_ADDRESS, sats: devFee }];
  return { total: sats, toSeller, devFee, feeExempt: devFee === 0 && bps > 0, bps, outputs };
}
export const RVN_FEE_EXEMPT_BELOW = Number(MIN_FEE_OUTPUT_ATOMS);

// ───────────── BTC 나누기 · 계획 ─────────────

/** 주소 종류별 먼지 한도(정본 core/btc/address btcDustLimit 과 같은 값). */
export function btcDustLimit(kind: BtcAddressKind): number {
  switch (kind) {
    case 'p2pkh': return 546;
    case 'p2sh': return 540;
    case 'p2wpkh': return 294;
    case 'p2wsh': case 'p2tr': return 330;
    default: return 546;
  }
}
export type BtcFeeSplit = { buyerPaysSats: number; sellerGetsSats: number; feeSats: number; feeWaived: boolean };
export function btcFeeSplit(priceSats: number): BtcFeeSplit {
  if (!safeSats(priceSats, 1)) throw new BtcPayError('price');
  const raw = Number((BigInt(priceSats) * BigInt(BTC_PAY_FEE_BPS)) / 10_000n);
  const feeSats = raw >= BTC_FEE_DUST_SATS ? raw : 0;
  return { buyerPaysSats: priceSats, sellerGetsSats: priceSats - feeSats, feeSats, feeWaived: feeSats === 0 };
}
/** 운영자 BTC 주소. 맞는 P2WPKH 가 아니면 던진다. operator 는 러스트 btc_status 가 알려 준 값(null → 상수). */
export function operatorBtcAddress(net: BtcNet, operator: string | null | undefined = PLATFORM_BTC_ADDRESS): { address: string; script: Uint8Array } {
  const c = checkBtcAddress(operator ?? PLATFORM_BTC_ADDRESS, net);
  if (!c.ok || c.kind !== 'p2wpkh' || c.address !== (operator ?? PLATFORM_BTC_ADDRESS).toLowerCase()) throw new BtcPayError('no-operator-address');
  return { address: c.address, script: c.script };
}
export function btcPayReady(net: BtcNet, operator?: string | null): boolean {
  try { operatorBtcAddress(net, operator); return true; } catch { return false; }
}

export type BtcOrder = { payTo: string; priceSats: number; asset?: string };
export type BtcOrderPlan = BtcFeeSplit & {
  inputs: Utxo[]; seller: string; operator: string | null;
  change: { index: number; value: number } | null;
  networkFeeSats: number; feeRate: number; vbytes: number;
  /** 내 지갑에서 나가는 합계 = 값 + 네트워크 수수료. */ totalOutSats: number;
};
export type OrderPlanProblem = 'no_coins' | 'balance' | 'fee_cap' | 'fee_too_high';
const P2WPKH_LEN = 22;
const validRate = (r: number) => Number.isSafeInteger(r) && r >= BTC_MIN_FEE_RATE && r <= BTC_MAX_FEE_RATE;
const scriptLen = (address: string, net: BtcNet) => { const c = checkBtcAddress(address, net); if (!c.ok) throw new BtcPayError('seller-address'); return c.script.length; };

/**
 * 계획(서명 없음) — 출력 [판매자, 운영자(이용료가 있을 때), 거스름(546 이상일 때)]. 동전은 큰 것부터.
 * 남는 잔돈이 먼지면 네트워크 수수료로 흡수(흡수량 < 거스름 출력 몫 + 546 — assertBtcOrderPlan·러스트가 같은 식으로 본다).
 */
export function planBtcOrderPayment(p: { order: BtcOrder; net: BtcNet; utxos: readonly Utxo[]; feeRate: number; changeIndex: number; operator?: string | null }):
  { ok: true; plan: BtcOrderPlan } | { ok: false; problem: OrderPlanProblem } {
  const { order, net } = p;
  if (order.asset) throw new BtcPayError('token');
  const op = operatorBtcAddress(net, p.operator);
  const seller = checkBtcAddress(order.payTo, net);
  if (!seller.ok || seller.address === op.address) throw new BtcPayError('seller-address');
  const split = btcFeeSplit(order.priceSats);
  if (split.sellerGetsSats < btcDustLimit(seller.kind)) throw new BtcPayError('seller-dust');
  if (order.priceSats > LIMIT) throw new BtcPayError('over-limit');
  const rate = Math.ceil(p.feeRate);
  if (!validRate(rate)) throw new BtcPayError('price');
  const lens = [seller.script.length, ...(split.feeSats > 0 ? [op.script.length] : [])];
  const coins = [...p.utxos].sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0)).slice(0, BTC_MAX_INPUTS);
  if (!coins.length) return { ok: false, problem: 'no_coins' };
  const target = split.buyerPaysSats;
  let total = 0;
  for (let n = 1; n <= coins.length; n++) {
    total += Number(coins[n - 1].value);
    const vbC = estimateVbytes(n, [...lens, P2WPKH_LEN]), feeC = vbC * rate, change = total - target - feeC;
    if (change >= BTC_FEE_DUST_SATS) return done(n, { index: p.changeIndex, value: change }, feeC, vbC);
    const vb = estimateVbytes(n, lens), fee = vb * rate;
    if (total - target >= fee) return done(n, null, total - target, vb);
  }
  return { ok: false, problem: 'balance' };

  function done(n: number, change: BtcOrderPlan['change'], fee: number, vb: number) {
    if (fee > Number(BTC_MAX_FEE_SATS)) return { ok: false as const, problem: 'fee_cap' as const };
    if (fee >= split.buyerPaysSats) return { ok: false as const, problem: 'fee_too_high' as const };
    return { ok: true as const, plan: { ...split, inputs: coins.slice(0, n), seller: seller.ok ? seller.address : '', operator: split.feeSats > 0 ? op.address : null, change, networkFeeSats: fee, feeRate: rate, vbytes: vb, totalOutSats: split.buyerPaysSats + fee } };
  }
}

/** 네트워크 수수료가 받아들일 수 있는 범위 — 거스름이 있으면 정확히 크기 × 율, 없으면 (거스름까지 넣은 크기 × 율) + 545 까지. 러스트와 같은 식. */
export function orderFeeBounds(inputs: number, outLens: number[], hasChange: boolean, rate: number): [number, number] {
  const base = estimateVbytes(inputs, outLens) * rate;
  if (hasChange) return [base, base];
  return [base, estimateVbytes(inputs, [...outLens, P2WPKH_LEN]) * rate + BTC_FEE_DUST_SATS - 1];
}

/** 서명 전 검산 — 화면이 보여 준 세 줄과 계획이 같은지. 러스트가 한 번 더 본다. */
export function assertBtcOrderPlan(plan: BtcOrderPlan, order: BtcOrder, net: BtcNet, operator?: string | null): void {
  if (order.asset) throw new BtcPayError('token');
  const op = operatorBtcAddress(net, operator);
  const split = btcFeeSplit(order.priceSats);
  if (split.sellerGetsSats !== plan.sellerGetsSats || split.feeSats !== plan.feeSats || plan.buyerPaysSats !== order.priceSats) throw new Error('이용료 계산이 맞지 않아요. 다시 확인해 주세요.');
  const s = checkBtcAddress(order.payTo, net);
  if (!s.ok || plan.seller !== s.address || s.address === op.address) throw new Error('판매자에게 가는 값이 바뀌었어요. 다시 확인해 주세요.');
  if ((plan.feeSats > 0) !== (plan.operator === op.address) || (plan.feeSats === 0 && plan.operator !== null)) throw new Error('이용료 출력이 맞지 않아요. 다시 확인해 주세요.');
  if (order.priceSats > LIMIT) throw new BtcPayError('over-limit');
  if (!plan.inputs.length || plan.inputs.length > BTC_MAX_INPUTS) throw new Error('보낼 조각을 다시 확인해 주세요.');
  if (new Set(plan.inputs.map(u => `${u.txid}:${u.vout}`)).size !== plan.inputs.length) throw new Error('같은 조각이 두 번 들어 있어요.');
  const inSum = plan.inputs.reduce((n, u) => n + Number(u.value), 0);
  const outSum = plan.sellerGetsSats + plan.feeSats + (plan.change?.value ?? 0);
  if (!Number.isSafeInteger(inSum) || inSum - outSum !== plan.networkFeeSats || plan.totalOutSats !== plan.buyerPaysSats + plan.networkFeeSats) throw new Error('수수료 계산이 맞지 않아요. 다시 확인해 주세요.');
  if (plan.change && plan.change.value < BTC_FEE_DUST_SATS) throw new Error('거스름이 바뀌었어요. 다시 확인해 주세요.');
  if (!validRate(plan.feeRate)) throw new Error('수수료가 안전 한도를 넘었어요. 다시 확인해 주세요.');
  const lens = [scriptLen(plan.seller, net), ...(plan.feeSats > 0 ? [op.script.length] : []), ...(plan.change ? [P2WPKH_LEN] : [])];
  const [lo, hi] = orderFeeBounds(plan.inputs.length, lens, !!plan.change, plan.feeRate);
  if (plan.networkFeeSats < lo || plan.networkFeeSats > hi || plan.networkFeeSats > Number(BTC_MAX_FEE_SATS)) throw new Error('수수료가 안전 한도를 넘었어요. 다시 확인해 주세요.');
  if (plan.networkFeeSats >= plan.buyerPaysSats) throw new Error('수수료가 결제 값보다 커요. 다시 확인해 주세요.');
}

/** 러스트 `btc_pay_order` 의 모양(숫자는 글자). 출력은 러스트가 주문에서 다시 만든다 — 화면은 입력·거스름·수수료만 넘긴다. */
export function orderForSigner(order: BtcOrder, plan: BtcOrderPlan) {
  return {
    order: { payTo: order.payTo, priceSats: String(order.priceSats), ...(order.asset ? { asset: order.asset } : {}) },
    plan: {
      inputs: plan.inputs.map(u => ({ txid: u.txid, vout: u.vout, valueSats: u.value.toString(), chain: u.chain, index: u.index, address: u.address })),
      change: plan.change ? { index: plan.change.index, valueSats: String(plan.change.value) } : null,
      feeSats: String(plan.networkFeeSats), feeRate: plan.feeRate,
    },
  };
}

// ───────────── 판매자: 받았나 ─────────────

export type BtcReceiptState =
  | { state: 'none'; sources: number }
  | { state: 'pending'; txid: string; sources: number }
  | { state: 'confirmed'; txid: string; sources: number; feePaid: boolean };

/** QR 을 만들 때: 그 주소에 이미 있는 거래(기준선). 두 곳 중 한 곳이라도 못 닿으면 던진다 — 그때는 BTC QR 을 만들지 않는다. */
export async function btcAddressTxids(get: Get, address: string): Promise<string[]> {
  // 기준선은 두 곳 모두 읽혀야 한다 — 한 곳만 읽고 만들면 다른 곳에만 있는 옛 거래를 새 결제로 셀 수 있다.
  let r;
  try { r = await both(get, `/address/${address}/txs`, parseTxs); } catch { r = { a: null, b: null }; }
  if (r.a === null || r.b === null) throw new Error('비트코인 조회 서버 두 곳에 모두 닿지 않아 BTC 결제 QR을 만들지 못했어요. 잠시 뒤 다시 해 주세요.');
  return [...new Set([r.a, r.b].flatMap(l => (l ?? []).map(t => t.txid)))];
}

/**
 * 판매자 주소로 minSats 이상 들어온 「새」 거래(ignore 밖)를 두 곳에서 본다.
 * confirmed = 두 곳 모두 답했고 둘 다 같은 거래를 블록에 들어갔다고 할 때만(여러 거래·RBF 면 블록에 든 것을 먼저).
 * pending = 어느 한 곳이라도 새 거래를 본다. none = 답한 곳 모두 없다. 둘 다 못 닿으면 던진다.
 */
export async function watchBtcReceipt(get: Get, p: { address: string; minSats: number; ignore?: ReadonlySet<string>; operator?: { address: string; minSats: number } | null }): Promise<BtcReceiptState> {
  const ignore = p.ignore ?? new Set<string>();
  let r;
  try { r = await both(get, `/address/${p.address}/txs`, parseTxs); } catch { throw new Error('비트코인 조회 서버 두 곳 모두 연결되지 않았어요. 잠시 뒤 다시 해 주세요.'); }
  const good = [r.a, r.b].filter((l): l is NonNullable<typeof l> => l !== null);
  const fee = (t: { vout: { addr: string | null; value: bigint }[] }) => !p.operator || p.operator.minSats <= 0 || t.vout.some(o => o.addr === p.operator!.address && o.value >= BigInt(p.operator!.minSats));
  const per = good.map(txs => txs.filter(t => !ignore.has(t.txid) && t.vout.some(o => o.addr === p.address && o.value >= BigInt(p.minSats))));
  const sources = good.length;
  const any = per.flat();
  if (!any.length) return { state: 'none', sources };
  // 받았어요 = 두 곳 모두 답했고, 둘 다 「블록에 들었다」고 한 거래가 겹친다(교집합 · 여럿이면 번호 순 첫 번째). RBF·여러 거래도 이 하나로.
  if (good.length === 2) {
    const agreed = per[0].filter(t => t.confirmed).map(t => t.txid).filter(txid => per.every(l => l.some(t => t.txid === txid && t.confirmed))).sort();
    if (agreed.length) return { state: 'confirmed', txid: agreed[0], sources, feePaid: per.every(l => fee(l.find(t => t.txid === agreed[0])!)) };
  }
  return { state: 'pending', txid: (any.find(t => t.confirmed) ?? any[0]).txid, sources };
}

/** 내 노드가 준 RVN 받은 거래(러스트 pay_qr_rvn_receipts). */
export type RvnSeen = { txid: string; confirmations: number; sats: number[] };
/** 판매자 몫과 사토시까지 같은 새 출력만(ignore = 기준선 · 정산한 거래 · 이번 확인에서 앞 QR 이 이미 잡은 거래 — 확인 중인 것까지). 블록에 들어갔으면 confirmed. */
export function findRvnReceipt(txs: readonly RvnSeen[], toSellerSats: number, ignore: ReadonlySet<string> = new Set()): { state: 'none' } | { state: 'pending' | 'confirmed'; txid: string } {
  const hits = txs.filter(t => !ignore.has(t.txid) && t.confirmations >= 0 && t.sats.includes(toSellerSats));
  const pick = hits.find(t => t.confirmations > 0) ?? hits[0];
  return pick ? { state: pick.confirmations > 0 ? 'confirmed' : 'pending', txid: pick.txid } : { state: 'none' };
}
