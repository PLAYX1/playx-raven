// Test-only entry: regtest 끝까지 시험(tests/product_buy_regtest.rs)이 node 로 돌리는 실제 화면 코드 — 올리기·목록·자동 보내기·사고 받기.
export { songSellSession, embeddedFee } from '../../src/song-sell-core';
export { tauriSongSellPorts } from '../../src/song-sell';
export { tauriStoreKey } from '../../src/device-connect';
export { readShelf } from '../../src/product-announce';
export { autoDeliverEngine } from '../../src/auto-deliver';
export { productBuyer } from '../../src/product-buy';
export { cidV1RawOf } from '../../core/creator/media-ref';
export { productIdOf, productDocHash, encodeOrderMemo } from '../../core/creator/product-doc';
export { verifyProductLock } from '../../core/creator/product-lock';
export { p2pkhScriptHex } from '../../core/creator/lock-payment';
export { MARKET_FEE_ADDRESS } from '../../core/creator/trade-primitives';
