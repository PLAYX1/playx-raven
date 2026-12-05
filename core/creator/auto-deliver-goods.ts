import { OWNER_FEE_SCRIPT, autoSalePayment } from './auto-deliver';
import type { PaymentVerifier } from './lock';
import { p2pkhScriptHex } from './lock-payment';
import type { CreatorManifest } from './manifest';
import { feeAmount } from './product-doc';

/*
 * 「자고 있어도 팔기」 × X 판매 v1(12-06) — 링크(/m/)에서 웹 지갑 물건 결제 QR 로 산 곡도 판매 창구가 알아보고 내준다.
 *
 * X 판매 길(claude/x-sell-v1, core/market/song-sale.ts)과의 약속:
 *   · 결제 = 물건 결제 QR(btc-pay PayRequest kind 'goods') 한 거래 두 출력 [곡 받는 주소(payTo) 값−1% · 운영자 RLFn…cB 1%]
 *     (rvnPaySplit → used/deal splitPaymentSats → product-doc feeAmount: 1% 내림 · 상한 500 RVN · 0.01 RVN 미만 면제). 메모 없음.
 *   · 곡 = 받는 주소. 판매자 컴퓨터에서는 그 곡 매니페스트의 creator.receivingAddress 가 그 주소다(곡마다 다른 주소로 올린다).
 *   · 산 사람 = 그 거래의 입력 주소 → 열람 요청(RVLQ1)은 결제한 주소의 서명(lock.ts processLockRequest 가 입력 주소와 맞춰 본다).
 *   · 확인 수 = deliveryConfirmations(값)(= song-sale-rules productDeliveryConfirmations, 10,000 RVN 이하 1 · 넘으면 6).
 * 이 파일은 그 결제를 알아보는 검사만 더한다. 새 암호 없음(🔴 RV-LOCK v1 독립 검수 전). 돈은 보내지 않는다.
 */

export const GOODS_FEE_BPS = 100;

/** 값(atoms) → 판매자 몫 · 운영자 1%(btc-pay rvnPaySplit 과 같은 산식 — 시험이 core/market/used/deal 과 맞춰 본다). */
export function goodsSplit(priceAtoms: bigint | string | number): { toSeller: bigint; devFee: bigint } {
  const price = BigInt(priceAtoms);
  const devFee = feeAmount(price, GOODS_FEE_BPS).actualAtoms;
  return { toSeller: price - devFee, devFee };
}

/**
 * 물건 결제 QR 로 낸 곡 값인가: 곡 받는 주소로 판매자 몫 이상 + 운영자 주소로 1% 이상(면제 값이면 없어도 됨).
 * 이용료가 빠지거나 모자라면 reason 'fee-missing'(대기열에 그 이유로 「못 줌」).
 */
export function goodsSalePayment(p: { payTo: string; priceAtoms: bigint | string; feeScriptHex?: string }): PaymentVerifier {
  const { toSeller, devFee } = goodsSplit(p.priceAtoms);
  const sellerScript = p2pkhScriptHex(p.payTo), feeScript = p.feeScriptHex ?? OWNER_FEE_SCRIPT;
  return tx => {
    const sum = (script: string) => tx.outputs.filter(o => o.scriptHex === script).reduce((n, o) => n + BigInt(o.atoms), 0n);
    if (sum(sellerScript) < toSeller) return { ok: false, reason: 'goods-seller' };
    if (devFee > 0n && sum(feeScript) < devFee) return { ok: false, reason: 'fee-missing' };
    return { ok: true };
  };
}

/** 둘 중 하나라도 맞으면 결제로 본다. 모두 틀리면 「이용료 없음」을 먼저 알린다(그다음 마지막 이유). */
export function anyPayment(...vs: PaymentVerifier[]): PaymentVerifier {
  return tx => {
    const no: string[] = [];
    for (const v of vs) { const r = v(tx); if (r.ok) return r; no.push(r.reason); }
    return { ok: false, reason: no.includes('fee-missing') ? 'fee-missing' : no[no.length - 1] ?? 'payment' };
  };
}

/**
 * 판매 창구의 매니페스트 곡 결제 검사 = [장터 결제(메모 · 판매자 몫 · 이용료 출력)] 또는 [물건 결제 QR(받는 주소 · 1%)].
 * goodsOk = 이 곡의 받는 주소가 내 곡들 중 하나뿐일 때만 true(같은 주소를 두 곡이 쓰면 한 결제로 두 곡을 열 수 있어 물건 결제 길을 끈다).
 */
export function manifestSalePayment(p: { manifest: CreatorManifest; gameIndexes: readonly number[]; feeScriptHex?: string; goodsOk: boolean }): PaymentVerifier {
  const market = autoSalePayment({ manifest: p.manifest, gameIndexes: p.gameIndexes, feeScriptHex: p.feeScriptHex });
  if (!p.goodsOk || !p.manifest.price) return market;
  return anyPayment(goodsSalePayment({ payTo: p.manifest.creator.receivingAddress, priceAtoms: p.manifest.price.atoms, feeScriptHex: p.feeScriptHex }), market);
}
