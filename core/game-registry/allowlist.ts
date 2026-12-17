import { sha256 } from '@noble/hashes/sha256';
import { ed25519 } from '@noble/curves/ed25519';
import { bytesToHex } from '../playx-asset-proof/crypto';

/*
 * 서명된 게임 허용 목록 — 「검증된 게임」 층의 지갑 쪽 독립 구현(게임 public/commerce/allowlist.js 와 같은 바이트 규칙).
 *
 * 등록부 문서(registry.json: 플랫폼 수수료 주소 + 게임 항목들)는 플랫폼 운영자만 가진 Ed25519 키로 서명된다.
 * 지갑은 공개키만 내장하고(ALLOWLIST_PUBLIC_KEYS), 서명이 맞지 않는 등록부는 쓰지 않는다. 목록에 없는 게임은
 * 「미검증」 — 외부 링크만, 신원·결제 기능 없음. 서명 키(개인키)는 이 저장소 어디에도 없다.
 *
 * 서명 대상 바이트(UTF-8):  DOMAIN \n listVersion \n issuedAt \n canonicalJson(registry)
 * canonicalJson = 객체 키를 UTF-16 코드 유닛 순으로 정렬, 공백 없음(RFC 8785 부분집합: 이 문서에는 문자열·불리언·null·배열·객체·유한 수만 있다).
 */

export const ALLOWLIST_DOMAIN = 'RAVENVAULT-GAME-ALLOWLIST-V1';
export const SIGNATURE_FORMAT = 'rv-game-allowlist-signature';
export const SIGNATURE_VERSION = 1;

export type AllowlistPublicKey = { readonly keyId: string; readonly publicKey: string };
/** 운영 서명 공개키(대표의 오프라인 운영 키, 2026-10-16 교체). 개인키는 이 저장소 어디에도 없다. 게임 allowlist.js 와 같아야 하고 시험이 대조한다. */
export const ALLOWLIST_PUBLIC_KEYS: readonly AllowlistPublicKey[] = Object.freeze([
  Object.freeze({ keyId: '0684dcde21b1ad95', publicKey: 'V_V3cYLkXWAw4-FCfkYU8iM9nPlKVaagMDaw_UZZgDI' }),
]);

export type AllowlistSignature = {
  format: typeof SIGNATURE_FORMAT; version: 1; keyId: string; listVersion: number; issuedAt: string;
  algorithm: 'Ed25519'; domain: typeof ALLOWLIST_DOMAIN; registrySha256: string; signature: string;
};

export class AllowlistError extends Error {
  constructor(readonly code: 'allowlist-signature' | 'allowlist-encoding' | 'canonical') { super(code); this.name = 'AllowlistError'; }
}
const fail = (code: AllowlistError['code']): never => { throw new AllowlistError(code); };

const SIGNATURE_KEYS = ['format', 'version', 'keyId', 'listVersion', 'issuedAt', 'algorithm', 'domain', 'registrySha256', 'signature'];
const KEY_ID = /^[a-f0-9]{16}$/;
const SHA = /^[a-f0-9]{64}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const plain = (v: unknown): v is Record<string, Loose> => !!v && typeof v === 'object' && !Array.isArray(v);

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') { if (!Number.isFinite(value)) fail('canonical'); return JSON.stringify(value); }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (plain(value)) {
    return '{' + Object.keys(value).sort().map(k => {
      if (value[k] === undefined) fail('canonical');
      return JSON.stringify(k) + ':' + canonicalJson(value[k]);
    }).join(',') + '}';
  }
  return fail('canonical');
}

export function b64urlDecode(text: unknown): Uint8Array {
  if (typeof text !== 'string' || !B64URL.test(text)) fail('allowlist-encoding');
  const b64 = (text as string).replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text as string).length % 4) % 4);
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}
export function b64urlEncode(bytes: Uint8Array): string {
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

const utf8 = (s: string) => new TextEncoder().encode(s);
export const allowlistSigningBytes = (p: { listVersion: number; issuedAt: string; registry: unknown }) =>
  utf8(`${ALLOWLIST_DOMAIN}\n${p.listVersion}\n${p.issuedAt}\n${canonicalJson(p.registry)}`);
export const keyIdOf = (publicRaw: Uint8Array) => bytesToHex(sha256(publicRaw).slice(0, 8));

/**
 * 등록부 문서가 분리 서명과 맞는지 확인한다(맞지 않으면 'allowlist-signature'). 서명이 맞기 전에는 문서의 어떤 값도 믿지 않는다.
 * 내용 검사(validateRegistry)는 호출자가 이어서 한다 — 이 모듈은 서명만 본다.
 */
export function verifyAllowlistSignature(registry: unknown, signature: unknown, publicKeys: readonly AllowlistPublicKey[] = ALLOWLIST_PUBLIC_KEYS): AllowlistSignature {
  if (!plain(signature) || Object.keys(signature).sort().join() !== [...SIGNATURE_KEYS].sort().join() || signature.format !== SIGNATURE_FORMAT ||
      signature.version !== SIGNATURE_VERSION || signature.algorithm !== 'Ed25519' || signature.domain !== ALLOWLIST_DOMAIN ||
      typeof signature.keyId !== 'string' || !KEY_ID.test(signature.keyId) || !Number.isSafeInteger(signature.listVersion) || signature.listVersion < 1 ||
      typeof signature.issuedAt !== 'string' || !Number.isFinite(Date.parse(signature.issuedAt)) ||
      typeof signature.registrySha256 !== 'string' || !SHA.test(signature.registrySha256) || typeof signature.signature !== 'string') fail('allowlist-signature');
  const sig = signature as AllowlistSignature;
  const key = publicKeys.find(k => k.keyId === sig.keyId);
  if (!key) return fail('allowlist-signature');
  let ok = false;
  try {
    const raw = b64urlDecode(key.publicKey), bytes = b64urlDecode(sig.signature);
    if (raw.length !== 32 || bytes.length !== 64 || keyIdOf(raw) !== key.keyId) return fail('allowlist-signature');
    if (bytesToHex(sha256(utf8(canonicalJson(registry)))) !== sig.registrySha256) return fail('allowlist-signature');
    ok = ed25519.verify(bytes, allowlistSigningBytes({ listVersion: sig.listVersion, issuedAt: sig.issuedAt, registry }), raw);
  } catch { ok = false; }
  if (!ok) fail('allowlist-signature');
  return sig;
}
