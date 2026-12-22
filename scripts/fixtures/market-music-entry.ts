// Test-only entry: 장터 「노래」 칸(src/market-music.ts · src/listing-market.ts) + 시험 거래를 만들 core 부품. 시험 키만 · 네트워크·체인 없음.
import { secp256k1 } from '@noble/curves/secp256k1';
export * from '../../src/market-music';
export { OFFICIAL_SELLER_KEYS, OFFICIAL_SELLER_ADDRESSES } from '../../core/store/intermediary-notice';
export { normalizeListing, marketSelection } from '../../src/listing-market';
export { transferScript } from '../../core/wallet-offline/assets';
export { addressOfPublicKey } from '../../core/creator/trade-primitives';
export { p2pkhScriptHex } from '../../core/creator/lock-payment';
export { PLATFORM_ADDRESS } from '../../core/market/auction';
export { chartWeekOf as weekOf } from '../../core/market/music-chart';
export { chartSongsFromProducts, chartKeyOfProduct } from '../../core/market/product-chart';
export const addressAt = (i: number, of: (pub: Uint8Array) => string): string => of(secp256k1.getPublicKey(Uint8Array.from({ length: 32 }, (_, k) => (k === 31 ? i & 255 : k === 30 ? i >> 8 : 0)), true));
