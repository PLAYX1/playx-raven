import { ed25519 } from '@noble/curves/ed25519';
import { b64urlDecode, b64urlEncode, canonicalJson, plain, sha256Hex, utf8, type Loose } from '../creator/bytes';
import { CREATOR_ALLOWLIST_PUBLIC_KEYS, type AllowlistKey } from '../creator/listing';
import { isRvnAddress } from '../creator/manifest';
import { currentLists, keyIdOf, type ListKey, type ListsState, type PartVerifiers } from './envelope';

/*
 * 12-07 P5 — 오락실(앱·게임 문서) 차단 목록. 서명된 최신 묶음(envelope.ts)의 다섯째 칸 `arcadeBlocklist`.
 * 지갑(웹·안드로이드)·데스크탑이 같은 파일을 쓴다(데스크탑은 바이트 그대로 복사 — vendor-sha256.json).
 *
 * 차단하는 것(셋 중 하나라도 맞으면 그 게임은 목록에 안 보이고, 열리지도 않는다):
 *   · doc    : 상품 문서 CID(rv-arcade-product) — 그 문서 하나
 *   · npub   : 판매자 Nostr 공개키(64자리 hex) — 그 키가 낸 모든 알림 쪽지의 게임
 *   · seller : 판매자 RVN 주소(문서 seller) — 그 판매자의 모든 게임
 * 확인 판매자(체인 RVLT/* 자산)도 막는다 — 이 목록은 「악성·사기」를 대표가 서명해 내리는 마지막 손이다(사이트 숨김 목록과 다르다).
 *
 * 서명: 대표 키(CREATOR_ALLOWLIST_PUBLIC_KEYS = 운영 키) · 도메인 RAVENVAULT-ARCADE-BLOCKLIST-V1(다른 목록 서명을 이 칸에 못 쓴다).
 * 만료: 차단은 **마지막으로 검증된 것을 유지**한다(제작자 차단 목록과 같은 이유 — 전달만 막아 차단을 풀 수 없게).
 * 🔴 운영 키가 비어 있는 동안(operating-keys.ts) 출하 앱은 어떤 묶음도 받지 않는다 → 이 목록도 비어 있다(시험은 일회용 키).
 */

export const ARCADE_BLOCK_FORMAT = 'rv-arcade-blocklist';
export const ARCADE_BLOCK_DOMAIN = 'RAVENVAULT-ARCADE-BLOCKLIST-V1';
export const ARCADE_BLOCK_SIG_FORMAT = 'rv-arcade-blocklist-signature';
export const ARCADE_BLOCK_MAX = 20000;

export type ArcadeBlockKind = 'doc' | 'npub' | 'seller';
export type ArcadeBlockReason = 'scam' | 'malware' | 'harmful' | 'copy' | 'illegal' | 'other';
export type ArcadeBlockEntry = { kind: ArcadeBlockKind; value: string; reason: ArcadeBlockReason; addedAt: string };
export type ArcadeBlocklistDoc = { format: typeof ARCADE_BLOCK_FORMAT; version: 1; entries: ArcadeBlockEntry[] };
export type ArcadeBlockSignature = { format: typeof ARCADE_BLOCK_SIG_FORMAT; version: 1; keyId: string; listVersion: number; issuedAt: string;
  algorithm: 'Ed25519'; domain: typeof ARCADE_BLOCK_DOMAIN; docSha256: string; signature: string };
/** 판정용(Set) — 문서 CID · npub hex · RVN 주소. */
export type ArcadeBlock = { readonly docs: ReadonlySet<string>; readonly npubs: ReadonlySet<string>; readonly sellers: ReadonlySet<string>; readonly size: number };

export const EMPTY_ARCADE_BLOCK: ArcadeBlock = Object.freeze({ docs: new Set<string>(), npubs: new Set<string>(), sellers: new Set<string>(), size: 0 });

const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58,})$/;
const HEX64 = /^[a-f0-9]{64}$/;
const REASONS = new Set<string>(['scam', 'malware', 'harmful', 'copy', 'illegal', 'other']);
const keysAre = (o: Record<string, Loose>, keys: string) => Object.keys(o).sort().join() === keys.split(',').sort().join();
const int = (n: unknown, min: number, max: number): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
export class ArcadeBlockError extends Error { constructor(readonly code: 'shape' | 'signature', detail = '') { super(`arcade-block-${code}${detail ? ': ' + detail : ''}`); this.name = 'ArcadeBlockError'; } }
const fail = (code: 'shape' | 'signature', detail = ''): never => { throw new ArcadeBlockError(code, detail); };

const valueOk = (kind: unknown, v: unknown): boolean =>
  typeof v === 'string' && (kind === 'doc' ? CID.test(v) : kind === 'npub' ? HEX64.test(v) : kind === 'seller' ? isRvnAddress(v) : false);

/** 모양 검사(서명과 별개). 틀리면 던진다 — 칸 하나라도 틀리면 목록 전체를 받지 않는다(부분 적용 없음). */
export function validateArcadeBlocklist(raw: unknown): ArcadeBlocklistDoc {
  if (!plain(raw) || !keysAre(raw, 'format,version,entries') || raw.format !== ARCADE_BLOCK_FORMAT || raw.version !== 1 ||
      !Array.isArray(raw.entries) || raw.entries.length > ARCADE_BLOCK_MAX) return fail('shape', 'doc');
  const seen = new Set<string>();
  for (const e of raw.entries as Loose[]) {
    if (!plain(e) || !keysAre(e, 'kind,value,reason,addedAt') || !REASONS.has(e.reason) || typeof e.addedAt !== 'string' || e.addedAt.length > 40 ||
        !Number.isFinite(Date.parse(e.addedAt))) fail('shape', 'entry');
    if (!valueOk(e.kind, e.value)) fail('shape', 'value');
    const k = e.kind + ':' + e.value;
    if (seen.has(k)) fail('shape', 'duplicate');
    seen.add(k);
  }
  return raw as ArcadeBlocklistDoc;
}

const signedBytes = (listVersion: number, issuedAt: string, doc: unknown) => utf8(`${ARCADE_BLOCK_DOMAIN}\n${listVersion}\n${issuedAt}\n${canonicalJson(doc)}`);

/** 서명(대표 도구·시험 전용 — 앱은 부르지 않는다). */
export function signArcadeBlocklist(doc: ArcadeBlocklistDoc, listVersion: number, issuedAt: string, privateKey: Uint8Array): ArcadeBlockSignature {
  validateArcadeBlocklist(doc);
  const pub = ed25519.getPublicKey(privateKey);
  return { format: ARCADE_BLOCK_SIG_FORMAT, version: 1, keyId: keyIdOf(pub), listVersion, issuedAt, algorithm: 'Ed25519', domain: ARCADE_BLOCK_DOMAIN,
    docSha256: sha256Hex(utf8(canonicalJson(doc))), signature: b64urlEncode(ed25519.sign(signedBytes(listVersion, issuedAt, doc), privateKey)) };
}

/** 서명이 맞기 전에는 목록의 어떤 값도 믿지 않는다. 맞으면 판정용 Set 을 돌려준다. */
export function verifyArcadeBlocklist(doc: unknown, signature: unknown, keys: readonly (AllowlistKey | ListKey)[] = CREATOR_ALLOWLIST_PUBLIC_KEYS): ArcadeBlock {
  const s = signature as Loose;
  if (!plain(s) || !keysAre(s, 'format,version,keyId,listVersion,issuedAt,algorithm,domain,docSha256,signature') || s.format !== ARCADE_BLOCK_SIG_FORMAT ||
      s.version !== 1 || s.algorithm !== 'Ed25519' || s.domain !== ARCADE_BLOCK_DOMAIN || typeof s.keyId !== 'string' || !/^[a-f0-9]{16}$/.test(s.keyId) ||
      !int(s.listVersion, 1, Number.MAX_SAFE_INTEGER) || typeof s.issuedAt !== 'string' || !Number.isFinite(Date.parse(s.issuedAt)) ||
      typeof s.docSha256 !== 'string' || typeof s.signature !== 'string') return fail('signature', 'shape');
  const key = keys.find(x => x.keyId === s.keyId);
  if (!key) return fail('signature', 'unknown-key');
  let ok = false;
  try {
    const raw = b64urlDecode(key.publicKey), sig = b64urlDecode(s.signature);
    ok = raw.length === 32 && sig.length === 64 && keyIdOf(raw) === key.keyId && sha256Hex(utf8(canonicalJson(doc))) === s.docSha256 &&
      ed25519.verify(sig, signedBytes(s.listVersion, s.issuedAt, doc), raw);
  } catch { ok = false; }
  if (!ok) fail('signature', 'mismatch');
  return blockOf(validateArcadeBlocklist(doc));
}

export function blockOf(doc: ArcadeBlocklistDoc): ArcadeBlock {
  const pick = (k: ArcadeBlockKind) => new Set(doc.entries.filter(e => e.kind === k).map(e => e.value));
  return Object.freeze({ docs: pick('doc'), npubs: pick('npub'), sellers: pick('seller'), size: doc.entries.length });
}

export const arcadeBlockVerifiers = (builtinKeys: readonly ListKey[] = CREATOR_ALLOWLIST_PUBLIC_KEYS): PartVerifiers => ({
  arcadeBlocklist: { builtinKeys, verify: (doc, sig, keys) => verifyArcadeBlocklist(doc, sig, keys) },
});

/** 지금 쓸 차단 목록. 받은 묶음 없음 = 빈 목록. 만료돼도 마지막으로 검증된 차단은 유지. 묶음이 「없음(null)」이라 서명했으면 빈 목록. */
export function arcadeBlockFrom(state: ListsState, now: number, listKeys: readonly ListKey[], builtinPartKeys: readonly ListKey[] = CREATOR_ALLOWLIST_PUBLIC_KEYS): ArcadeBlock {
  try {
    const c = currentLists(state, now, listKeys, arcadeBlockVerifiers(builtinPartKeys));
    if (c.source === 'builtin') return EMPTY_ARCADE_BLOCK;
    return (c.values.arcadeBlocklist as ArcadeBlock | null | undefined) ?? EMPTY_ARCADE_BLOCK;
  } catch { return EMPTY_ARCADE_BLOCK; }
}

/** 이 게임이 막혔나. 값이 없는 칸은 보지 않는다. 맞은 칸 이름을 돌려준다(없으면 null). */
export function arcadeBlockHit(block: ArcadeBlock | null | undefined, g: { docCid?: string | null; seller?: string | null; npub?: string | null; payTo?: string | null }): ArcadeBlockKind | null {
  if (!block || !block.size) return null;
  if (g.docCid && block.docs.has(g.docCid)) return 'doc';
  if (g.npub && block.npubs.has(g.npub.toLowerCase())) return 'npub';
  if ((g.seller && block.sellers.has(g.seller)) || (g.payTo && block.sellers.has(g.payTo))) return 'seller';
  return null;
}

/* 지금 기기에서 쓰는 차단 목록(지갑 시작·갱신 때 installWalletLists 가 바꾼다 · 데스크탑은 market-lists 가). */
let active: ArcadeBlock = EMPTY_ARCADE_BLOCK;
export const setActiveArcadeBlock = (b: ArcadeBlock | null | undefined): void => { active = b ?? EMPTY_ARCADE_BLOCK; };
export const activeArcadeBlock = (): ArcadeBlock => active;
/** 화면 한 줄 — 막힌 게임을 열려 할 때. */
export const ARCADE_BLOCKED_TEXT = '레이븐볼트가 막은 게임이에요. 열 수 없어요.';
