// Test-only entry: 장터 목록 알림(src/product-announce.ts) + core 부품(시험 열쇠만 · 네트워크·체인 없음).
import { secp256k1 } from '@noble/curves/secp256k1';
export * from '../../src/product-announce';
export * from '../../core/market/product-announce';
export { KIND_LISTING } from '../../core/market/relay-market';
export { signEvent, checkEvent } from '../../core/talk/event';
export { buildLockSection, newProductKey, sealLockedFile, newLockKeypair, createLockRequest } from '../../core/creator/lock';
export { attachProductLock, productLockAsset, verifyProductLock, encodeProductLockRequest } from '../../core/creator/product-lock';
export { feeTrackHash, zeroFeeTrack, productIdOf, sellerAddressOf, signProductDocForTest, productBody } from '../../core/creator/product-doc';
export { signMessageWithKeyForTest, signDigestWithKeyForTest } from '../../core/signer/test-key';
export { signMessageDigest } from '../../core/signer/signmessage';
export { tauriStoreKey } from '../../src/device-connect';
export const pubOf = (key: Uint8Array): string => Array.from(secp256k1.getPublicKey(key, true), b => b.toString(16).padStart(2, '0')).join('');
