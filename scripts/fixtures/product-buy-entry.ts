// Test-only entry: 장터 상품 사고 받기(src/product-buy.ts) + 판매자 쪽을 흉내 낼 core 부품(시험 열쇠만 · 네트워크·체인 없음).
export * from './product-announce-entry';
export { deliveryHint, productBuyer, BuyError, SAY, FILE_SAY, OFF_SAY } from '../../src/product-buy';
export { EMBEDDED_FEE_TRACK, EMBEDDED_FEE_TRACK_LAUNCH_HEIGHT } from '../../core/creator/fee-track-embedded';
export { feeTrackV2Hash } from '../../core/creator/fee-track-v2';
export { withCipherLocation, withDownloadTerms, checkProductLockRequest, decodeProductLockRequest } from '../../core/creator/product-lock';
export { lockRequestMessage, createLockGrant, LOCK_REQ_DOMAIN } from '../../core/creator/lock';
export { openDeliverRequest, sealDeliverStatus, deliverD } from '../../core/creator/auto-deliver-nostr';
export { DOOR_TEXT, DOOR_REFUSED_TEXT, PAY_UNKNOWN_TEXT, PAY_UNSURE_TEXT, PRODUCT_CHANGED_TEXT, PRODUCT_GONE_TEXT, PRODUCT_UNKNOWN_TEXT, KEY_STORE_NOT_READY, NO_DOOR_TEXT } from '../../core/creator/door-buyer';
export { OWNER_FEE_BPS, enqueueAutoRequest, readAutoQueue } from '../../core/creator/auto-deliver';
export { PRODUCT_FEE_CAP_ATOMS, MIN_FEE_OUTPUT_ATOMS, PRODUCT_DUST_ATOMS, ORDER_HASH_DOMAIN, feeAmount, orderHash, encodeOrderMemo } from '../../core/creator/product-doc';
export { paymentPlan } from '../../core/creator/product-buy';
export { MARKET_FEE_ADDRESS } from '../../core/creator/trade-primitives';
export { cidV1RawOf } from '../../core/creator/media-ref';
export { judgeProductAuto, readDeskProducts } from '../../core/creator/auto-deliver-product';
export { enqueueKeeping, evictOldestUnseen, orderProduct, probeProductOrder } from '../../src/desk-probe';
