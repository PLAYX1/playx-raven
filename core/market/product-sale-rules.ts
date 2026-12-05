/**
 * 12-06 대표 「책도 팔 거고 다 할 거야」 — 링크 하나로 파는 상품의 **종류 무관** 규칙(순수 함수, 의존 없음).
 * 곡 전용 층(song-sale-rules.ts · song-sale.ts · release-site/og/song-page.mjs)은 이 위에 얹힌 첫 종류(music)다.
 *
 * 모든 종류에 같은 것: 카드 + 페이지 + 이용료 1%(상품 값 안에서, 한 거래 두 출력) + 확인 뒤 자동 전달(같은 확인 수 규칙).
 * 종류마다 다른 것은 「사기 전에 무엇을 보여 주나」(미리보기)뿐:
 *   music = 30~60초 소리(전곡 무료 두 곡만 전곡) · book = 앞 몇 쪽(PDF·EPUB → 올릴 때 스크립트가 쪽 그림으로, 서버가 그리지 않음)
 *   image = 워터마크 낮은 해상도 · game·work·other = 설명만.
 */
export const PRODUCT_SALE_KINDS = ['music', 'book', 'image', 'game', 'work', 'other'] as const;
export type ProductSaleKind = (typeof PRODUCT_SALE_KINDS)[number];
export const isProductSaleKind = (v: unknown): v is ProductSaleKind => typeof v === 'string' && (PRODUCT_SALE_KINDS as readonly string[]).includes(v);

/** 상품 판매 이용료 1%(값 안에서). 토큰(수량형 표) 교환에는 붙이지 않는다 — 결제 요청에 자산 칸을 싣지 않는 것으로 지킨다. */
export const PRODUCT_SALE_FEE_BPS = 100;

/* ── 전달 확인 수(대표 12-05: 10,000 RVN 이하 1확인, 넘으면 6) ── */
export const SATS_PER_RVN = 100_000_000n;
export const SMALL_SALE_MAX_RVN = 10_000;
export const SMALL_SALE_MAX_ATOMS = BigInt(SMALL_SALE_MAX_RVN) * SATS_PER_RVN;
export const SMALL_SALE_CONFIRMATIONS = 1;
/** core/receipts/params FINAL_MIN_CONFIRMATIONS 와 같은 값(시험이 묶는다). */
export const LARGE_SALE_CONFIRMATIONS = 6;
/** 값(atoms) → 열쇠를 내주기 전에 기다릴 확인 수. 값을 읽을 수 없으면 6(안전한 쪽). */
export function productDeliveryConfirmations(priceAtoms: bigint | number | string): number {
  let price: bigint;
  try { price = BigInt(priceAtoms); } catch { return LARGE_SALE_CONFIRMATIONS; }
  if (price < 1n) return LARGE_SALE_CONFIRMATIONS;
  return price <= SMALL_SALE_MAX_ATOMS ? SMALL_SALE_CONFIRMATIONS : LARGE_SALE_CONFIRMATIONS;
}

/* ── 종류별 미리보기 규칙 ── */
export type ProductPreviewRule =
  | { kind: 'music'; form: 'audio'; minSeconds: 30; maxSeconds: 60; fullForFreeList: true }
  | { kind: 'book'; form: 'pages'; maxPages: 10; maxShare: 0.1; madeAt: 'upload-script' }
  | { kind: 'image'; form: 'image'; maxEdgePx: 800; watermark: true; madeAt: 'upload-script' }
  | { kind: 'game' | 'work' | 'other'; form: 'description' };
export function productPreviewRule(kind: ProductSaleKind): ProductPreviewRule {
  switch (kind) {
    case 'music': return { kind, form: 'audio', minSeconds: 30, maxSeconds: 60, fullForFreeList: true };
    case 'book': return { kind, form: 'pages', maxPages: 10, maxShare: 0.1, madeAt: 'upload-script' };
    case 'image': return { kind, form: 'image', maxEdgePx: 800, watermark: true, madeAt: 'upload-script' };
    default: return { kind, form: 'description' };
  }
}
/** 책 미리보기 쪽 수: 앞에서 최대 10쪽이면서 전체의 10% 이하(최소 1쪽). */
export function bookPreviewPages(totalPages: number): number {
  if (!Number.isSafeInteger(totalPages) || totalPages < 1) return 0;
  return Math.max(1, Math.min(10, Math.floor(totalPages * 0.1)));
}
/** 카드·페이지의 종류 이름(ko·en). */
export const PRODUCT_KIND_LABEL: Record<ProductSaleKind, { ko: string; en: string }> = {
  music: { ko: '곡', en: 'Song' }, book: { ko: '책', en: 'Book' }, image: { ko: '그림', en: 'Image' },
  game: { ko: '게임', en: 'Game' }, work: { ko: '작품', en: 'Work' }, other: { ko: '디지털 상품', en: 'Digital item' },
};
