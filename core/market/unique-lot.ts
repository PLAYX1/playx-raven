/**
 * 「한 점짜리」 자산 판정 — 의존성 없는 순수 함수 한 곳(12-03 대표 결정 · 12-14 페이블 법률 조건 ③).
 * 한 점 = 이름에 '#'(맨 앞 아님 — '#' 로 시작하면 자격 Qualifier 자산) + 수량 정확히 1. 레이븐 고유 자산은 단위 0(나눌 수 없음)이다.
 * 경매·BTC 결제(core/market/auction.ts assetTradeFeeBps)와 상품 문서 2차 거래 수수료 분류(core/creator/fee-track-v2.ts feeKindOf)가 같이 쓴다.
 */
export function isUniqueLot(asset: string, amount = 1): boolean {
  return typeof asset === 'string' && asset.includes('#') && !asset.startsWith('#') && amount === 1;
}
