// Test-only entry: 「자고 있어도 팔기」 core 규칙 + RV-LOCK v1 부품(시험 키만 · 체인·네트워크 없음). node 시험과 regtest 리허설이 같이 쓴다.
import { secp256k1 } from '@noble/curves/secp256k1';
import { x25519 } from '@noble/curves/ed25519';
export * from '../../core/creator/auto-deliver';
export {
  createLockGrant, createLockRequest, decodeLockGrant, decryptToMemory, fileKeyOf, lockKeyId, lockRequestMessage, newLockKeypair, openLockGrant, processLockRequest, sealLockedFile,
} from '../../core/creator/lock';
import { addressOfPublicKey } from '../../core/creator/manifest';
export { addressOfPublicKey, signMessageForTest, verifyManifest } from '../../core/creator/manifest';
export { MockPinAdapter } from '../../core/creator/publish';
export { legacyManifestForTest } from '../../core/creator/legacy-manifest-fixture';
export { p2pkhScriptHex } from '../../core/creator/lock-payment';
export { OPEN_MARKET_GAME_INDEX, bondedItemId } from '../../core/creator/open-market';
export { encodeBase58Check, decodeBase58Check } from '../../core/wallet-offline/base58check';
export const addressOf = (key: Uint8Array): string => addressOfPublicKey(secp256k1.getPublicKey(key, true));
export const x25519Pub = (priv: Uint8Array) => x25519.getPublicKey(priv);
export * from '../../core/creator/auto-deliver-nostr';
export * from '../../core/creator/auto-deliver-goods';
export * from '../../core/creator/auto-deliver-product';
export { buildLockSection, newProductKey } from '../../core/creator/lock';
export { encodeOrderMemo, encodeProductDoc, feeTrackHash, orderHash, productIdOf, sellerAddressOf, signProductDocForTest, zeroFeeTrack } from '../../core/creator/product-doc';
export { attachProductLock, encodeProductLockRequest, productLockAsset, verifyProductLock } from '../../core/creator/product-lock';
export { productShareSplit, shareSplitOrder, shareSplitOutputs } from '../../core/product-ext/split';
export { signLinkProductKey, signLinkKeepers } from '../../core/wallet-link/link';
export { packLinkMessage } from '../../core/wallet-link/transport';
export { publicKeyOf } from '../../core/talk/event';
export const compressedPubHex = (key: Uint8Array): string => Array.from(secp256k1.getPublicKey(key, true), b => b.toString(16).padStart(2, '0')).join('');
export * from '../../core/creator/keepers';
export { fetchSellerFile, linkDeliverEntry, openLinkSong, checkLinkDeliver } from '../../core/creator/auto-deliver-link';
