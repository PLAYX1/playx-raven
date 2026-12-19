/*
 * 데스크탑 전용 작은 문 — 지갑 core/market/relay-market.ts 의 **복사가 아니다**(vendor 목록에도 없다).
 * 바이트 그대로 가져온 product-announce.ts 가 여기서 쓰는 것은 글 종류 번호 하나뿐이라, 거래를 만들고 서명하는 나머지 코드는 들이지 않는다.
 * 값은 src-tauri/src/market_listing.rs KIND_LISTING 과 같다(시험이 맞춰 본다).
 */
export const KIND_LISTING = 30402;
