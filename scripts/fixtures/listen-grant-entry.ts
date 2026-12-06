// Test-only entry: 라비+ 듣기 허가(core/media/listen-grant) + 상품 잠금 부품. 시험 키만 · 네트워크 없음.
export * from '../../core/media/listen-grant';
export { publicKeyOf, signEvent } from '../../core/talk/event';
export { canonicalJson, sha256Hex, utf8 } from '../../core/creator/bytes';
export { buildLockSection, decryptToMemory, newLockKeypair, newProductKey, sealLockedFile } from '../../core/creator/lock';
export { attachProductLock, productLockAsset, verifyProductLock } from '../../core/creator/product-lock';
export { encodeProductDoc, feeTrackHash, productIdOf, sellerAddressOf, signProductDocForTest, zeroFeeTrack } from '../../core/creator/product-doc';
export { deliveryConfirmations } from '../../core/creator/auto-deliver';
export { productDeliveryConfirmations } from '../../core/market/product-sale-rules';
export { songDeliveryConfirmations, checkSongCatalog } from '../../core/market/song-sale-rules';
