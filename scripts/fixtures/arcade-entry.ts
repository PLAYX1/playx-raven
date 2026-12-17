// 시험 전용 묶음 — scripts/arcade-desk.test.mjs · arcade-desk-browser.test.mjs 가 쓴다(던져 버리는 키만).
import { secp256k1 } from "@noble/curves/secp256k1";
export { secp256k1 };
export * from "../../src/arcade-model";
export { ARCADE_FEE_BPS, encodeArcadeProduct, signArcadeProductForTest } from "../../core/creator/arcade-product";
export { addressOfPublicKey, MARKET_FEE_ADDRESS } from "../../core/creator/trade-primitives";
export { sha256Hex, utf8 } from "../../core/creator/bytes";
export { splitPrice } from "../../core/game-registry/platform-fee";
export * from "../../src/arcade-upload-rules";
export * from "../../core/creator/arcade-credit";
export { attachArcadeSignature, arcadeSigningMessage, verifyArcadeProduct } from "../../core/creator/arcade-product";
export { buildArcadeCatalog } from "../../core/creator/arcade-catalog";
export { signMessageWithKeyForTest } from "../../core/signer/test-key";
// 11-13 일반 판매자(0 RVN) 올리기
export { schnorr } from "@noble/curves/secp256k1";
export * from "../../core/creator/arcade-listing";
export { publishListing, runOpenUpload } from "../../src/arcade-open";
export { arcadeDocHash, recoverArcadeSigner } from "../../core/creator/arcade-product";
export * from "../../src/arcade-keep-core";
// 12-07 P5 서명된 오락실 차단 목록 · 파일 종류/머리 바이트 규칙
export * from "../../core/signed-lists/arcade-block";
export { publicListKey, signBundle, applyBundle, emptyState } from "../../core/signed-lists/envelope";
export * from "../../core/creator/arcade-file-check";
export { marketLists } from "../../src/market-lists";
// 12-17 게임 안에서 파는 것(rv-app-item v1)
export * from "../../src/arcade-items";
export { encodeArcadeItems, arcadeItemsFromFile } from "../../core/creator/arcade-items";
