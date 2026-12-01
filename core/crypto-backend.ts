import { secp256k1 as curve, schnorr as bip340 } from "@noble/curves/secp256k1";
// Desktop adapter for vendored phone core (not a vendored file). Only the calls the vendored files use:
// public key, ECDH x-coordinate (NIP-44, core/talk/nip44.ts) and BIP340 (core/talk/event.ts, core/wallet-link/link.ts).
export const secp256k1 = {
  pointFromScalar(key: Uint8Array, compressed: boolean): Uint8Array | null {
    try { return curve.getPublicKey(key, compressed); } catch { return null; }
  },
  /** Shared point x (32 bytes), as the phone backend returns. */
  ecdh(privateKey: Uint8Array, peerPublicKey: Uint8Array): Uint8Array {
    return curve.getSharedSecret(privateKey, peerPublicKey, true).subarray(1, 33);
  },
  /** 12-01 경매(core/market/auction.ts): ECDSA — 폰 백엔드(@bitcoinerlab/secp256k1)와 같은 모양.
   *  sign = 64바이트(r‖s, RFC6979, low-S). 데스크탑 화면은 열쇠를 갖지 않는다 — 서명은 러스트(auction_desk.rs)가 하고, 이건 시험용. */
  sign(hash: Uint8Array, key: Uint8Array): Uint8Array {
    return curve.sign(hash, key, { lowS: true }).toCompactRawBytes();
  },
  /** 검증 — 폰 백엔드처럼 high-S 도 받는다(엄격 모드 아님). */
  verify(hash: Uint8Array, pub: Uint8Array, sig: Uint8Array): boolean {
    try { return curve.verify(sig, hash, pub, { lowS: false }); } catch { return false; }
  },
};
export const schnorr = {
  sign: (hash: Uint8Array, key: Uint8Array): Uint8Array => bip340.sign(hash, key),
  verify: (hash: Uint8Array, pub: Uint8Array, sig: Uint8Array): boolean => { try { return bip340.verify(sig, hash, pub); } catch { return false; } },
};
