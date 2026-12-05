import { OWNER_FEE_BPS, deliveryConfirmations, type AutoOrder, type AutoStep } from './auto-deliver';
import type { LockLedger, LockTx, RequestVerdict, Rng } from './lock';
import { PRODUCT_LOCK_ASSET_PREFIX, checkProductLockRequest, decodeProductLockRequest, verifyProductLock, type VerifiedProductLock } from './product-lock';

/*
 * 「자고 있어도 팔기」 — 폰에서 올린 상품 문서 곡·물건(RVPQ1)도 판매자 컴퓨터가 자동으로 내준다. (12-06)
 *
 * 매니페스트 곡(RVLQ1)과 같은 대기열·같은 Nostr 문을 쓴다. 다른 것은 판정 하나뿐:
 *   core product-lock checkProductLockRequest(서명된 상품 문서 · 주문 원문 = 체인 출력·메모 · 결제한 주소 · 장부 한도)
 *   + 확인 수 공통 규칙(deliveryConfirmations: ≤ 10,000 RVN = 1확인)
 *   + 이용료 1% 바닥(대표 결정 「수수료 있어야지」): 1% 로 맞는 결제만. 이용료가 빠지거나 모자라면 못 줌(fee-missing).
 * 상품 문서와 상품 열쇠 K 는 폰이 연결된 컴퓨터에 맡긴 것(wallet-link 'pkey' — 폰 연결 키 서명 · NIP-17).
 * 돈은 보내지 않는다. 새 암호 없음(🔴 RV-LOCK v1 독립 검수 전).
 */

export const isProductAsset = (asset: string): boolean => asset.startsWith(PRODUCT_LOCK_ASSET_PREFIX);
export const productIdOfAsset = (asset: string): string => asset.slice(PRODUCT_LOCK_ASSET_PREFIX.length);

/** 컴퓨터에 맡긴 상품 목록(공개 정보 — 서명된 상품 문서 글). 서명·모양이 틀린 것은 버린다. */
export type DeskProduct = { productId: string; doc: string; at?: number; linkId?: string };
export function readDeskProducts(list: readonly DeskProduct[]): Map<string, VerifiedProductLock> {
  const out = new Map<string, VerifiedProductLock>();
  for (const p of list ?? []) {
    try {
      const v = verifyProductLock(JSON.parse(p.doc), { expectedId: p.productId });
      const prev = out.get(v.productId);
      if (!prev || v.doc.rev > prev.doc.rev) out.set(v.productId, v);
    } catch { /* 버림 */ }
  }
  return out;
}

const SAME = new Set(['format', 'wrong-asset', 'signature', 'not-payer', 'payment', 'ledger-limit', 'no-lock', 'wrong-key']);

/** 한 주문 판정 → 대기열 한 걸음(applyAutoStep). now = 초. */
export function judgeProductAuto(p: { order: Pick<AutoOrder, 'request'>; product: VerifiedProductLock; key: Uint8Array; tx: LockTx | null; ledger: LockLedger; now: number; rng?: Rng }): AutoStep {
  const need = deliveryConfirmations(p.product.doc.price);
  const v = checkProductLockRequest({ requestText: p.order.request, product: p.product, key: p.key, tx: p.tx, feeBps: [OWNER_FEE_BPS], minFeeBps: OWNER_FEE_BPS,
    ledger: p.ledger, refunded: new Set(), now: p.now, minConfirmations: need, rng: p.rng });
  const d = decodeProductLockRequest(p.order.request);
  const seller = d?.order.split.find(r => r.role === 'seller')?.atoms;
  const meta = { title: p.product.doc.title, priceAtoms: d?.order.priceAtoms ?? p.product.doc.price, ...(seller ? { sellerAtoms: seller } : {}) };
  const no = (code: Exclude<RequestVerdict, { ok: true }>['code'], detail?: string): AutoStep =>
    ({ kind: 'judged', verdict: { ok: false, code, say: '', wait: code === 'confirmations' || code === 'tx-missing', ...(detail ? { detail } : {}) }, need, tx: p.tx, meta });
  if (v.state === 'ready') {
    if (!v.grant || !v.entry) return { kind: 'fault', code: 'grant' };
    return { kind: 'judged', verdict: { ok: true, grant: v.grant, entry: v.entry, repeat: v.repeat, payer: v.payer }, need, tx: p.tx, meta };
  }
  if (v.state === 'wait') return no(v.code);
  if (SAME.has(v.code)) return no(v.code as Exclude<RequestVerdict, { ok: true }>['code'], v.detail);
  return { kind: 'refuse', code: v.code };
}
