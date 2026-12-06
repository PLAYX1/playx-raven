import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha256';
import { b64urlDecode, b64urlEncode, canonicalJson, hex, plain, utf8, type Loose } from '../creator/bytes';
import { isRvnAddress } from '../creator/manifest';

/*
 * 권장 안전 필터 — 좁은 권한의 운영 키로 서명한 공개 숨김 목록. (대표 위임 판정 2026-12-07, 확정)
 * 지갑(웹·폰)과 데스크탑이 같은 파일을 쓴다(데스크탑은 바이트 그대로 복사).
 *
 * ── 범위(코드와 공개 문서 docs/OPERATING-KEY.md 에 같은 내용) ─────────────────────────────
 *  막는 것  : 사기·피싱(scam · phishing) · 악성 코드(malware) · 명백한 불법물(illegal). 이 넷뿐이다 — SAFETY_REASONS.
 *  안 막는 것: 가격 · 경쟁 서비스/경쟁 상품 · 의견·비판 · 품질(못 만든 것). 이런 사유 코드는 **없고**, 모르는 사유 코드가 하나라도 있으면
 *              목록 전체를 버린다(부분 적용 없음).
 *  효과     : 이 기기 화면에서 **숨기기만** 한다. 글·게임·파일은 Nostr 릴레이·IPFS 에 그대로 있고, 사용자가 설정에서 필터를 끄면 다시 보인다.
 *  이 키가 못 하는 것: 돈(수수료·받는 주소·결제) · 글/상품 데이터 고치기·지우기 · 계정(열쇠·지갑·로그인). 이 파일은 숨김 판정 Set 만 만든다.
 *              다른 서명 목록(묶음·수수료 일정·허용 목록·상품 목록)은 도메인 문자열과 믿는 키가 달라 이 키의 서명을 받지 않는다.
 *
 * ── 안전 규칙(전부 시험이 있다 — safety-filter.test.ts) ─────────────────────────────────
 *  1. 고정 공개키 두 개(쓰는 키 + 오프라인 예비 키)만 믿는다. 키 교체는 앱 릴리스로만(실행 중 키 전환 없음).
 *  2. 목록마다 단조 증가 번호(listVersion)와 만료(expiresAt, 약 30일 · 최대 35일)가 있다.
 *     저장해 둔 번호보다 **낮은** 목록은 거절(되돌림 공격), 같은 번호에 다른 내용도 거절.
 *  3. **실패하면 연다(fail open)**: 만료 · 서명 틀림 · 모양 틀림 · 못 받음 · 믿는 키 없음 → 숨기는 것 없음(전부 보인다).
 *     (오락실 차단 묶음 arcade-block.ts 와 반대다 — 이 목록은 「권장 필터」이지 강제 차단이 아니다.)
 *  4. 모든 항목은 공개이고 사유 코드가 붙는다. 목록 파일 자체도 공개 주소(/lists/safety-filter.json)에 그대로 있다.
 *  5. 사용자 몫: 처음 켜짐(권장), 설정 한 줄로 끈다. 꺼져 있으면 이 목록은 아무것도 숨기지 않는다.
 * 🔴 이 파일에 개인키는 없다. 서명은 대표가 자기 기기에서 scripts/oplist-sign.mjs 로 한다(절차: docs/OPERATING-KEY.md).
 */

export const SAFETY_FORMAT = 'rv-safety-filter';
export const SAFETY_VERSION = 1;
export const SAFETY_DOMAIN = 'RAVENVAULT-SAFETY-FILTER-V1';
export const SAFETY_STATE_FORMAT = 'rv-safety-filter-state';
/** 서명 본문에 글자 그대로 들어가는 범위 이름. 범위가 바뀌면 이름·도메인을 새로 만든다(옛 앱은 새 범위의 목록을 받지 않는다). */
export const SAFETY_SCOPE = 'scam-phishing-malware-illegal-only';

/** 사유 코드 — 이 넷뿐. */
export const SAFETY_REASONS = ['scam', 'phishing', 'malware', 'illegal'] as const;
export type SafetyReason = typeof SAFETY_REASONS[number];
export const SAFETY_REASON_TEXT: Readonly<Record<SafetyReason, string>> = Object.freeze({
  scam: '사기(돈·코인·개인 정보를 속여 받아 내려는 글)',
  phishing: '피싱(가짜 사이트·가짜 지갑으로 열쇠·복구 단어·주소를 빼내려는 글)',
  malware: '악성 코드(기기·지갑을 해치는 파일·게임)',
  illegal: '명백한 불법물',
});
/** 이 목록이 절대 다루지 않는 것(문서·시험용 — 이런 사유 코드는 만들지 않는다). */
export const SAFETY_NEVER = Object.freeze(['price', 'competitor', 'opinion', 'quality'] as const);

/**
 * 숨길 대상 종류.
 *   event   : Nostr 이벤트 id(64자리 hex) — 그 글 한 판
 *   listing : 바뀌는 글의 주소 「kind:공개키:d」(예: 30402:<64hex>:<d>) — 글을 고쳐 다시 올려도 같은 글
 *   npub    : Nostr 공개키(64자리 hex) — 그 키가 올린 글·게임 전부
 *   doc     : IPFS 문서 CID — 그 게임·상품 문서 하나
 *   seller  : RVN 주소 — 그 주소가 판매자·받는 주소인 게임·상품
 */
export const SAFETY_KINDS = ['event', 'listing', 'npub', 'doc', 'seller'] as const;
export type SafetyKind = typeof SAFETY_KINDS[number];
export type SafetyEntry = { kind: SafetyKind; value: string; reason: SafetyReason; addedAt: string; note?: string };
export type SafetyBody = { listVersion: number; issuedAt: string; expiresAt: string; scope: typeof SAFETY_SCOPE; entries: SafetyEntry[] };
export type SignedSafetyList = {
  format: typeof SAFETY_FORMAT; version: 1; body: SafetyBody;
  signature: { keyId: string; algorithm: 'Ed25519'; domain: typeof SAFETY_DOMAIN; signature: string };
};
export type SafetyKey = { readonly keyId: string; readonly publicKey: string };

export const SAFETY_PINNED_KEYS = 2;
export const SAFETY_MAX_ENTRIES = 5000;
export const SAFETY_MAX_BYTES = 2 * 1024 * 1024;
export const SAFETY_NOTE_MAX = 140;
export const SAFETY_DEFAULT_LIFETIME_DAYS = 30;
export const SAFETY_MAX_LIFETIME_MS = 35 * 24 * 3600 * 1000;
export const SAFETY_CLOCK_SKEW_MS = 24 * 3600 * 1000;

export type SafetyReject =
  | 'no-keys' | 'too-large' | 'not-json' | 'shape' | 'scope' | 'reason' | 'entry' | 'unknown-key' | 'signature'
  | 'rollback' | 'same-version-different' | 'expired' | 'not-yet-valid' | 'lifetime' | 'network';
export class SafetyFilterError extends Error {
  constructor(readonly code: SafetyReject, readonly detail = '') { super(detail ? `safety-filter-${code}: ${detail}` : `safety-filter-${code}`); this.name = 'SafetyFilterError'; }
}
const fail = (code: SafetyReject, detail = ''): never => { throw new SafetyFilterError(code, detail); };

const HEX64 = /^[a-f0-9]{64}$/;
const KEY_ID = /^[a-f0-9]{16}$/;
const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58,})$/;
const LISTING = /^(\d{1,5}):([a-f0-9]{64}):([^\u0000-\u001F\u007F]{1,255})$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const keysAre = (o: Record<string, Loose>, keys: string) => Object.keys(o).sort().join() === keys.split(',').sort().join();
const isoMs = (s: unknown): number => {
  if (typeof s !== 'string' || s.length > 40 || !ISO.test(s)) return fail('shape', 'time');
  const t = Date.parse(s as string);
  return Number.isFinite(t) ? t : fail('shape', 'time');
};
export const safetyKeyIdOf = (publicRaw: Uint8Array) => hex(sha256(publicRaw).slice(0, 8));
/** 바뀌는 글의 주소 한 줄. */
export const listingCoord = (kind: number, pubkey: string, d: string) => `${kind}:${String(pubkey).toLowerCase()}:${d}`;

const valueOk = (kind: unknown, v: unknown): boolean => {
  if (typeof v !== 'string') return false;
  if (kind === 'event' || kind === 'npub') return HEX64.test(v);
  if (kind === 'listing') return LISTING.test(v);
  if (kind === 'doc') return CID.test(v);
  if (kind === 'seller') return isRvnAddress(v);
  return false;
};

/** 항목 모양 검사. 하나라도 틀리면 던진다(목록 전체를 버린다). 범위 밖 사유 코드는 'reason'. */
export function validateSafetyEntries(raw: unknown): SafetyEntry[] {
  if (!Array.isArray(raw) || raw.length > SAFETY_MAX_ENTRIES) return fail('shape', 'entries');
  const seen = new Set<string>();
  const out: SafetyEntry[] = [];
  for (const e of raw as Loose[]) {
    if (!plain(e) || !(keysAre(e, 'kind,value,reason,addedAt') || keysAre(e, 'kind,value,reason,addedAt,note'))) return fail('entry', 'keys');
    if (typeof e.reason !== 'string' || !(SAFETY_REASONS as readonly string[]).includes(e.reason)) return fail('reason', String(e.reason).slice(0, 40));
    if (!valueOk(e.kind, e.value)) return fail('entry', 'value');
    if (typeof e.addedAt !== 'string' || e.addedAt.length > 40 || !Number.isFinite(Date.parse(e.addedAt))) return fail('entry', 'addedAt');
    if ('note' in e && (typeof e.note !== 'string' || [...e.note].length > SAFETY_NOTE_MAX || /[\u0000-\u001F\u007F]/.test(e.note))) return fail('entry', 'note');
    const k = e.kind + ':' + e.value;
    if (seen.has(k)) return fail('entry', 'duplicate');
    seen.add(k);
    const reason = e.reason as SafetyReason;
    out.push('note' in e ? { kind: e.kind, value: e.value, reason, addedAt: e.addedAt, note: e.note } : { kind: e.kind, value: e.value, reason, addedAt: e.addedAt });
  }
  return out;
}

export const safetySigningBytes = (body: SafetyBody) => utf8(`${SAFETY_DOMAIN}\n${canonicalJson(body)}`);

/** 판정용. 항목 전체(사유 포함)를 들고 있어 화면이 「왜 숨겼나」를 보여 줄 수 있다. */
export type SafetyFilter = {
  readonly listVersion: number; readonly expiresAt: string | null; readonly size: number;
  readonly events: ReadonlyMap<string, SafetyEntry>; readonly listings: ReadonlyMap<string, SafetyEntry>; readonly npubs: ReadonlyMap<string, SafetyEntry>;
  readonly docs: ReadonlyMap<string, SafetyEntry>; readonly sellers: ReadonlyMap<string, SafetyEntry>;
};
export const EMPTY_SAFETY_FILTER: SafetyFilter = Object.freeze({
  listVersion: 0, expiresAt: null, size: 0,
  events: new Map<string, SafetyEntry>(), listings: new Map<string, SafetyEntry>(), npubs: new Map<string, SafetyEntry>(), docs: new Map<string, SafetyEntry>(), sellers: new Map<string, SafetyEntry>(),
});
function filterOf(body: SafetyBody): SafetyFilter {
  const pick = (k: SafetyKind) => new Map(body.entries.filter(e => e.kind === k).map(e => [e.value, e] as const));
  return Object.freeze({ listVersion: body.listVersion, expiresAt: body.expiresAt, size: body.entries.length,
    events: pick('event'), listings: pick('listing'), npubs: pick('npub'), docs: pick('doc'), sellers: pick('seller') });
}

export type VerifiedSafetyList = { listVersion: number; issuedAtMs: number; expiresAtMs: number; expiresAt: string; keyId: string; bodyCanonical: string; filter: SafetyFilter };

/**
 * 목록 글자 → 검증된 목록. 시간·번호는 여기서 보지 않는다(applySafetyList · currentSafetyFilter 가 본다). 하나라도 틀리면 던진다.
 * keys = 고정 공개키(쓰는 키·예비 키). 비어 있거나 둘을 넘으면 던진다 — 키를 몰래 늘려 믿음을 넓히지 못하게.
 */
export function verifySafetyList(text: unknown, keys: readonly SafetyKey[]): VerifiedSafetyList {
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > SAFETY_PINNED_KEYS) return fail('no-keys');
  if (typeof text !== 'string') return fail('shape', 'text');
  if (utf8(text).length > SAFETY_MAX_BYTES) return fail('too-large');
  let b: Loose;
  try { b = JSON.parse(text); } catch { return fail('not-json'); }
  if (!plain(b) || !keysAre(b, 'format,version,body,signature') || b.format !== SAFETY_FORMAT || b.version !== SAFETY_VERSION) return fail('shape', 'list');
  const body = b.body as Loose, s = b.signature as Loose;
  if (!plain(body) || !keysAre(body, 'listVersion,issuedAt,expiresAt,scope,entries') ||
      typeof body.listVersion !== 'number' || !Number.isSafeInteger(body.listVersion) || body.listVersion < 1) return fail('shape', 'body');
  if (body.scope !== SAFETY_SCOPE) return fail('scope', String(body.scope).slice(0, 60));
  const issuedAtMs = isoMs(body.issuedAt), expiresAtMs = isoMs(body.expiresAt);
  if (!plain(s) || !keysAre(s, 'keyId,algorithm,domain,signature') || s.algorithm !== 'Ed25519' || s.domain !== SAFETY_DOMAIN ||
      typeof s.keyId !== 'string' || !KEY_ID.test(s.keyId) || typeof s.signature !== 'string') return fail('shape', 'signature');
  const key = keys.find(k => k && k.keyId === s.keyId);
  if (!key) return fail('unknown-key');
  let bodyCanonical: string;
  try { bodyCanonical = canonicalJson(body); } catch { return fail('shape', 'canonical'); }
  let ok = false;
  try {
    const raw = b64urlDecode(key!.publicKey), sig = b64urlDecode(s.signature);
    ok = raw.length === 32 && sig.length === 64 && safetyKeyIdOf(raw) === key!.keyId && ed25519.verify(sig, utf8(`${SAFETY_DOMAIN}\n${bodyCanonical}`), raw);
  } catch { ok = false; }
  if (!ok) return fail('signature');
  // 서명이 맞은 뒤에 내용(사유 코드·값 모양)을 본다. 범위 밖 사유가 하나라도 있으면 전체를 버린다.
  const entries = validateSafetyEntries(body.entries);
  const clean: SafetyBody = { listVersion: body.listVersion, issuedAt: body.issuedAt, expiresAt: body.expiresAt, scope: SAFETY_SCOPE, entries };
  return { listVersion: clean.listVersion, issuedAtMs, expiresAtMs, expiresAt: clean.expiresAt, keyId: s.keyId, bodyCanonical, filter: filterOf(clean) };
}

/* ── 상태: 마지막으로 검증된 목록 + 번호 바닥 ─────────────────────────────── */

/** 저장되는 상태. 다시 읽을 때 목록을 처음부터 다시 검증한다(저장된 값을 믿지 않는다). 번호 바닥은 목록이 만료돼도 내려가지 않는다. */
export type SafetyState = { format: typeof SAFETY_STATE_FORMAT; version: 1; versionFloor: number; list: string | null };
export const emptySafetyState = (): SafetyState => ({ format: SAFETY_STATE_FORMAT, version: 1, versionFloor: 0, list: null });
export function parseSafetyState(text: unknown): SafetyState {
  try {
    const s = JSON.parse(String(text));
    if (!plain(s) || s.format !== SAFETY_STATE_FORMAT || s.version !== 1 || typeof s.versionFloor !== 'number' || !Number.isSafeInteger(s.versionFloor) || s.versionFloor < 0 ||
        !(s.list === null || typeof s.list === 'string')) return emptySafetyState();
    return { format: SAFETY_STATE_FORMAT, version: 1, versionFloor: s.versionFloor, list: s.list };
  } catch { return emptySafetyState(); }
}

export type SafetyApply = { applied: true; changed: boolean; state: SafetyState; verified: VerifiedSafetyList }
  | { applied: false; reason: SafetyReject; detail: string; state: SafetyState };

/**
 * 받은 목록을 지금 상태에 적용한다. 순수 함수 — 저장은 호출자가 한다. 거절이면 **상태를 그대로** 돌려준다.
 * 낮은 번호 = 거절(되돌림). 같은 번호 = 글자까지 같은 내용일 때만 「변화 없음」, 아니면 거절. 만료·미래 발행·수명 초과 = 거절.
 */
export function applySafetyList(state: SafetyState, text: unknown, now: number, keys: readonly SafetyKey[]): SafetyApply {
  const keep = (reason: SafetyReject, detail = ''): SafetyApply => ({ applied: false, reason, detail, state });
  let v: VerifiedSafetyList;
  try { v = verifySafetyList(text, keys); }
  catch (e) { return e instanceof SafetyFilterError ? keep(e.code, e.detail) : keep('shape', 'unexpected'); }
  if (v.listVersion < state.versionFloor) return keep('rollback', `${v.listVersion} < ${state.versionFloor}`);
  if (v.listVersion === state.versionFloor) {
    let same = false;
    try { same = state.list !== null && verifySafetyList(state.list, keys).bodyCanonical === v.bodyCanonical; } catch { same = false; }
    return same ? { applied: true, changed: false, state, verified: v } : keep('same-version-different', String(v.listVersion));
  }
  if (v.issuedAtMs > now + SAFETY_CLOCK_SKEW_MS) return keep('not-yet-valid');
  if (v.expiresAtMs <= now) return keep('expired');
  if (v.expiresAtMs <= v.issuedAtMs || v.expiresAtMs - v.issuedAtMs > SAFETY_MAX_LIFETIME_MS) return keep('lifetime');
  return { applied: true, changed: true, verified: v, state: { format: SAFETY_STATE_FORMAT, version: 1, versionFloor: v.listVersion, list: text as string } };
}

export type CurrentSafety = { source: 'none' | 'active' | 'expired' | 'invalid'; listVersion: number; expiresAt: string | null; filter: SafetyFilter };
/**
 * 지금 쓸 필터. 🔴 실패하면 연다: 목록 없음 · 믿는 키 없음 · 다시 검증 실패 · 만료 · 수명 초과 · 미래 발행 → 빈 필터(전부 보인다).
 */
export function currentSafetyFilter(state: SafetyState, now: number, keys: readonly SafetyKey[]): CurrentSafety {
  const none = (source: CurrentSafety['source'], expiresAt: string | null = null): CurrentSafety => ({ source, listVersion: state.versionFloor, expiresAt, filter: EMPTY_SAFETY_FILTER });
  if (!state.list) return none('none');
  let v: VerifiedSafetyList;
  try { v = verifySafetyList(state.list, keys); } catch { return none('invalid'); }
  if (v.expiresAtMs <= now) return none('expired', v.expiresAt);
  if (v.issuedAtMs > now + SAFETY_CLOCK_SKEW_MS || v.expiresAtMs <= v.issuedAtMs || v.expiresAtMs - v.issuedAtMs > SAFETY_MAX_LIFETIME_MS) return none('invalid');
  return { source: 'active', listVersion: v.listVersion, expiresAt: v.expiresAt, filter: v.filter };
}

/** 숨길 대상에 대 본다. 값이 없는 칸은 보지 않는다. 맞은 항목(사유 포함)을 돌려준다 — 없으면 null. */
export type SafetyTarget = { eventId?: string | null; listing?: string | null; npub?: string | null; docCid?: string | null; seller?: string | null; payTo?: string | null };
export function safetyHit(filter: SafetyFilter | null | undefined, t: SafetyTarget): SafetyEntry | null {
  if (!filter || !filter.size) return null;
  return (t.eventId ? filter.events.get(t.eventId.toLowerCase()) : undefined)
    ?? (t.listing ? filter.listings.get(t.listing) : undefined)
    ?? (t.npub ? filter.npubs.get(t.npub.toLowerCase()) : undefined)
    ?? (t.docCid ? filter.docs.get(t.docCid) : undefined)
    ?? (t.seller ? filter.sellers.get(t.seller) : undefined)
    ?? (t.payTo ? filter.sellers.get(t.payTo) : undefined)
    ?? null;
}

/* ── 이 기기에서 지금 쓰는 필터 + 사용자 스위치 ─────────────────────────────── */

let installed: SafetyFilter = EMPTY_SAFETY_FILTER;
let userOn = true;
let revision = 0;
const listeners = new Set<() => void>();
const changed = () => { revision += 1; listeners.forEach(fn => { try { fn(); } catch { /* 듣는 쪽 오류가 필터를 막지 않게 */ } }); };
/** 검증된 필터를 올린다(없으면 빈 필터). */
export function installSafetyFilter(f: SafetyFilter | null | undefined): void { const next = f ?? EMPTY_SAFETY_FILTER; if (next !== installed) { installed = next; changed(); } }
/** 사용자 스위치(처음 켜짐 = 권장). 저장은 호출자가 한다. */
export function setSafetyFilterOn(on: boolean): void { if (userOn !== !!on) { userOn = !!on; changed(); } }
export const safetyFilterOn = (): boolean => userOn;
/** 화면이 쓸 필터: 사용자가 껐으면 빈 필터. */
export const activeSafetyFilter = (): SafetyFilter => (userOn ? installed : EMPTY_SAFETY_FILTER);
/** 올라와 있는 목록(스위치와 무관 — 「목록 보기」용). */
export const installedSafetyFilter = (): SafetyFilter => installed;
export const safetyRevision = (): number => revision;
export function subscribeSafetyFilter(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }

export interface SafetyStore { load(): string | null | Promise<string | null>; save(text: string): void | Promise<void> }
export type SafetyFetch = (url: string) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
export type SafetyRefresh = { source: CurrentSafety['source']; fetched: 'ok' | 'skipped' | SafetyReject; listVersion: number; size: number };

/**
 * 저장된 목록을 올리고 → 공개 주소에서 새 목록을 받아 본다. 🔴 절대 던지지 않는다. 실패하면 저장된 것(유효할 때만)으로, 그것도 없으면 빈 필터.
 * 믿는 키가 비어 있으면(출하 전: 대표가 공개키를 주기 전) 네트워크에 묻지도 않는다.
 */
export async function refreshSafetyFilter(d: { keys: readonly SafetyKey[]; url: string; fetch?: SafetyFetch | null; store?: SafetyStore | null; now?: () => number }): Promise<SafetyRefresh> {
  const now = d.now ?? Date.now;
  const done = (state: SafetyState, fetched: SafetyRefresh['fetched']): SafetyRefresh => {
    const cur = d.keys.length ? currentSafetyFilter(state, now(), d.keys) : { source: 'none' as const, listVersion: 0, expiresAt: null, filter: EMPTY_SAFETY_FILTER };
    installSafetyFilter(cur.filter);
    return { source: cur.source, fetched, listVersion: cur.filter.listVersion, size: cur.filter.size };
  };
  let state = emptySafetyState();
  try {
    try { state = parseSafetyState(await d.store?.load() ?? null); } catch { state = emptySafetyState(); }
    done(state, 'skipped');
    if (!d.keys.length || !d.fetch) return done(state, 'skipped');
    let text: string;
    try {
      const res = await d.fetch(d.url);
      if (!res.ok) return done(state, 'network');
      text = await res.text();
    } catch { return done(state, 'network'); }
    const r = applySafetyList(state, text, now(), d.keys);
    if (!r.applied) return done(state, r.reason);
    if (r.changed) { try { await d.store?.save(JSON.stringify(r.state)); } catch { /* 저장 못 해도 이번 실행은 새 목록으로 */ } }
    return done(r.state, 'ok');
  } catch { try { return done(state, 'shape'); } catch { return { source: 'none', fetched: 'shape', listVersion: 0, size: 0 }; } }
}

/* ── 서명기(시험 전용 참고 구현 — 앱은 부르지 않는다. 대표 도구는 scripts/oplist-sign.mjs, 시험이 둘의 바이트가 같은지 본다) ── */
export function signSafetyList(body: SafetyBody, privateKey: Uint8Array): SignedSafetyList {
  const pub = ed25519.getPublicKey(privateKey);
  return { format: SAFETY_FORMAT, version: 1, body,
    signature: { keyId: safetyKeyIdOf(pub), algorithm: 'Ed25519', domain: SAFETY_DOMAIN, signature: b64urlEncode(ed25519.sign(safetySigningBytes(body), privateKey)) } };
}
export const publicSafetyKey = (privateKey: Uint8Array): SafetyKey => { const pub = ed25519.getPublicKey(privateKey); return { keyId: safetyKeyIdOf(pub), publicKey: b64urlEncode(pub) }; };
