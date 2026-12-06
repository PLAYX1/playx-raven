/**
 * 라비+ 「전곡 듣기」 허가 — 판매자 데스크탑이 Nostr 로 주는 **듣기 전용·짧은 수명** 열쇠. 12-06 music2.
 *
 * 왜 이렇게: 곡 파일은 구매자마다 열쇠(K)를 싸서 준다(RV-LOCK v1). K 를 라비+ 사람에게 주면 그 사람이 곡을 영영 갖게 된다 →
 *   구매가 약해진다. 그래서 K 는 절대 주지 않는다. 판매자 데스크탑이 **하루짜리 듣기 사본**을 따로 잠가(열쇠 Ks_day, 자산 이름
 *   RVLS1:<상품 ID>:<날짜>) 자기 IPFS 에 올리고, 라비+ 사람에게는 그 Ks_day 만 싸서 준다. 다음 날에는 새 사본·새 열쇠 —
 *   어제 열쇠가 새도 어제 사본은 판매자가 내려 더는 받을 수 없다. 받은 사본은 재생기 메모리에서만 쓰고 저장 단추가 없다.
 *   (화면으로 나오는 소리를 녹음하는 것까지 막을 수는 없다 — 미리듣기·무료 곡과 같은 한계, 화면에 「보장」 말을 쓰지 않는다.)
 *
 * 흐름(새 암호 없음 — NIP-17 겉봉 · NIP-44 · RV-LOCK v1 봉투 createLockGrant/openLockGrant 그대로):
 *   ① 라비+ 이용권(pass): 라비+ 발급 열쇠(RAVI_PLUS_PASS_ISSUERS)가 서명한 Nostr 글 kind 27411 —
 *      tags [["p",듣는 사람 공개키],["expiration",끝 초]], 내용 {"v":1,"plan":"plus","until":끝 초}. 발급 열쇠 목록이 비어 있으면
 *      이 기능은 꺼져 있다(모두 미리듣기) — 정직하게: 라비+ 는 서버 서비스이고, 그 서버가 이용권을 서명해 줄 때만 켜진다.
 *   ② 듣는 사람 → 판매자 창구: NIP-17 겉봉, 보내는 열쇠 = **듣는 사람의 이야기 신원 키**(봉인 서명자 = pass 의 p 여야 한다).
 *      안 글 {"rvad1":"listen","p":상품 ID,"pass":이용권 글,"lp":듣기 공개키(x25519, 이번 요청용 새 키)}.
 *   ③ 판매자 데스크탑(decideListen): 이용권 서명·발급 열쇠·기간·p=보낸 사람 · 상품이 듣기 허용 목록에 있나(v1 = 운영자 곡만) ·
 *      오늘 사본이 있나 → 상태 글 kind 31411(덮어쓰기, d = sha256("rv-listen-grant:1\n"+상품ID+"\n"+lp), 만료 표 = 허가 끝)
 *      내용 NIP-44 {"v":1,"s":"listen","p","lp","at","exp","copy":{cid,sha256,size,plainSize,plainSha256},"grant"} 또는 {"s":"refused","code"}.
 *   ④ 듣는 사람: openListenStatus → openListenKey(=openLockGrant) → 사본 조각 복호(decryptToMemory) → 재생기 메모리 Blob.
 *      허가 끝(exp)이 지나면 재생기는 미리듣기로 돌아간다(listen-rights). 판매자 컴퓨터가 꺼져 답이 없으면 미리듣기.
 *
 * 순수 함수 + 주입된 시계·난수. 판매자 쪽 실제 운반·사본 만들기·IPFS 올리기는 데스크탑이 이 함수들로 한다.
 */
import { checkEvent, HEX64, signEvent, type NostrEvent } from '../talk/event';
import { decrypt, encrypt, conversationKey } from '../talk/nip44';
import { KIND_WRAP, unwrap, wrapFor } from '../talk/nip17';
import { canonicalJson, sha256Hex, utf8 } from '../creator/bytes';
import { createLockGrant, decodeLockGrant, lockKeyId, newProductKey, openLockGrant, osRandom, sealLockedFile, type LockHolder, type Rng } from '../creator/lock';
import { CID_V0 } from '../creator/trade-primitives';
import type { LockFile, LockSection } from '../creator/manifest';

export const RAVI_PLUS_PASS_KIND = 27411;
export const LISTEN_STATUS_KIND = 31411;
export const LISTEN_MARK = 'rvad1';
/**
 * 라비+ 이용권을 서명하는 열쇠(Nostr x-only 공개키). 라비+ 서버가 이용권 발급을 켜는 날 그 공개키를 여기에 넣는다.
 * 비어 있으면 아무 이용권도 맞지 않는다 → 모두 미리듣기(가짜로 「전곡」이라 말하지 않는다).
 */
export const RAVI_PLUS_PASS_ISSUERS: readonly string[] = Object.freeze(['2b9188f2ee927be1a26cfdad23dc5ea37b71f7d385e144d01c15157f4c1f2133']); // 12-06 라비+ 서버 발급 열쇠
/** 이용권 한 장 최대 기간(서버가 길게 서명해도 이만큼만 믿는다 — 다시 받게). */
export const PASS_MAX_SEC = 35 * 86_400;
/** 듣기 허가 최대 수명. 하루 사본이 바뀌는 시각(UTC 자정)과 이 값 중 먼저 오는 때까지. */
export const LISTEN_GRANT_MAX_SEC = 6 * 3600;
export const LISTEN_CLOCK_SKEW_SEC = 300;
const DAY_SEC = 86_400;

/* ── ① 이용권 ─────────────────────────────────────────────────────────── */

export type RaviPlusPass = { listener: string; until: number; issuer: string; event: NostrEvent };
/** 발급(라비+ 서버·시험). 서버는 이용권 상태를 확인한 뒤에만 부른다. */
export function makeRaviPlusPass(issuerSecret: Uint8Array, listenerPub: string, untilSec: number, nowSec: number): NostrEvent {
  if (!HEX64.test(listenerPub)) throw new Error('pass: listener');
  if (!Number.isSafeInteger(untilSec) || untilSec <= nowSec) throw new Error('pass: until');
  return signEvent(issuerSecret, { created_at: nowSec, kind: RAVI_PLUS_PASS_KIND, tags: [['p', listenerPub], ['expiration', String(untilSec)]], content: JSON.stringify({ v: 1, plan: 'plus', until: untilSec }) });
}
/** 확인: 서명 · 발급 열쇠 목록 · 기간(만든 시각 ≤ 지금 < 끝, 최대 PASS_MAX_SEC) · 듣는 사람. 틀리면 null. */
export function checkRaviPlusPass(raw: unknown, p: { issuers: readonly string[]; listener: string; nowSec: number }): RaviPlusPass | null {
  const e = checkEvent(raw, 2048);
  if (!e || e.kind !== RAVI_PLUS_PASS_KIND || !p.issuers.includes(e.pubkey)) return null;
  const ps = e.tags.filter(t => t[0] === 'p'), ex = e.tags.filter(t => t[0] === 'expiration');
  if (ps.length !== 1 || ps[0][1] !== p.listener || ex.length !== 1) return null;
  let v: Record<string, unknown>;
  try { v = JSON.parse(e.content) as Record<string, unknown>; } catch { return null; }
  if (!v || v.v !== 1 || v.plan !== 'plus' || !Number.isSafeInteger(v.until) || String(v.until) !== ex[0][1]) return null;
  const until = Math.min(v.until as number, e.created_at + PASS_MAX_SEC);
  if (e.created_at > p.nowSec + LISTEN_CLOCK_SKEW_SEC || until <= p.nowSec) return null;
  return { listener: p.listener, until, issuer: e.pubkey, event: e };
}

/* ── 하루 듣기 사본(판매자 데스크탑) ───────────────────────────────────── */

export const LISTEN_COPY_PATH = 'listen';
/** UTC 날짜 이름 20261206. */
export const listenDay = (nowSec: number): string => new Date(Math.floor(nowSec / DAY_SEC) * DAY_SEC * 1000).toISOString().slice(0, 10).replace(/-/g, '');
export const listenCopyAsset = (productId: string, day: string): string => `RVLS1:${productId}:${day}`;
/** 그날 사본이 끝나는 시각(다음 UTC 자정). */
export const listenDayEnd = (nowSec: number): number => (Math.floor(nowSec / DAY_SEC) + 1) * DAY_SEC;
export type ListenCopyFile = { cid: string; sha256: string; size: number; plainSize: number; plainSha256: string };
export type ListenCopy = { productId: string; day: string; keyId: string; file: ListenCopyFile };
/** 사본을 잠근다. 돌려준 key(Ks_day)는 데스크탑 메모리에만 — 구매 열쇠 K 와 다른 새 열쇠다. cid 는 IPFS 에 올린 뒤 채운다. */
export function sealListenCopy(p: { productId: string; nowSec: number; plain: Uint8Array; rng?: Rng }): { key: Uint8Array; cipher: Uint8Array; copy: Omit<ListenCopy, 'file'> & { file: Omit<ListenCopyFile, 'cid'> } } {
  if (!HEX64.test(p.productId)) throw new Error('listen-copy: product');
  const day = listenDay(p.nowSec), asset = listenCopyAsset(p.productId, day), key = newProductKey(p.rng ?? osRandom);
  const sealed = sealLockedFile({ key, asset, path: LISTEN_COPY_PATH, bytes: p.plain, rng: p.rng });
  return { key, cipher: sealed.cipher, copy: { productId: p.productId, day, keyId: lockKeyId(asset, key), file: { sha256: sha256Hex(sealed.cipher), size: sealed.cipher.length, plainSize: sealed.plainSize, plainSha256: sealed.plainSha256 } } };
}
/** 사본을 RV-LOCK 봉투 함수에 넘길 모양(LockHolder · LockFile). */
export function listenHolder(copy: ListenCopy): { holder: LockHolder; file: LockFile; asset: string } {
  const asset = listenCopyAsset(copy.productId, copy.day);
  const file: LockFile = { path: LISTEN_COPY_PATH, cid: copy.file.cid, plainSize: copy.file.plainSize, plainSha256: copy.file.plainSha256 };
  return { asset, file, holder: { asset, lock: { keyId: copy.keyId } as LockSection } };
}
/** 봉투 txid 칸 자리: 듣기 허가는 결제가 없으니 (상품·날짜·듣기 공개키)에서 만든 64자 값 — 다른 허가와 섞이지 않게. */
export const listenTxid = (copy: Pick<ListenCopy, 'productId' | 'day'>, lockPub: string): string => sha256Hex(utf8(`rv-listen-txid:1\n${copy.productId}\n${copy.day}\n${lockPub}`));

/* ── ② 요청 ───────────────────────────────────────────────────────────── */

export type ListenRequest = { from: string; productId: string; pass: unknown; lockPub: string; wrapId: string };
const LOCK_PUB = /^[a-f0-9]{64}$/;
export function packListenRequest(listenerSecret: Uint8Array, doorPub: string, p: { productId: string; pass: NostrEvent; lockPub: string }, nowSec: number): NostrEvent {
  if (!HEX64.test(doorPub) || !HEX64.test(p.productId) || !LOCK_PUB.test(p.lockPub)) throw new Error('listen-request');
  return wrapFor(listenerSecret, doorPub, doorPub, JSON.stringify({ [LISTEN_MARK]: 'listen', p: p.productId, pass: p.pass, lp: p.lockPub }), nowSec);
}
export function openListenRequest(doorSecret: Uint8Array, gift: NostrEvent): ListenRequest | null {
  if (gift?.kind !== KIND_WRAP) return null;
  const dm = unwrap(doorSecret, gift);
  if (!dm) return null;
  try {
    const v = JSON.parse(dm.text) as Record<string, unknown>;
    if (v?.[LISTEN_MARK] !== 'listen' || typeof v.p !== 'string' || !HEX64.test(v.p) || typeof v.lp !== 'string' || !LOCK_PUB.test(v.lp)) return null;
    return { from: dm.from, productId: v.p, pass: v.pass, lockPub: v.lp, wrapId: gift.id };
  } catch { return null; }
}

/* ── ③ 판매자 판단 · 상태 글 ───────────────────────────────────────────── */

export type ListenStatus =
  | { v: 1; s: 'listen'; p: string; lp: string; at: number; exp: number; copy: ListenCopyFile; grant: string }
  | { v: 1; s: 'refused'; p: string; lp: string; at: number; code: ListenRefuseCode };
export type ListenRefuseCode = 'not-plus' | 'not-listenable' | 'no-copy' | 'busy';
export type ListenDecision = { ok: true; status: Extract<ListenStatus, { s: 'listen' }> } | { ok: false; status: Extract<ListenStatus, { s: 'refused' }> };
/**
 * 판매자 데스크탑: 요청 한 건 → 허가 또는 거절. copies = 오늘 만든 듣기 사본(상품 ID → 사본+열쇠). 듣기 허용 목록 밖 상품은 사본이 없다.
 * 허가 끝 = min(이용권 끝, 오늘 사본 끝, 지금 + LISTEN_GRANT_MAX_SEC).
 */
export function decideListen(p: { req: ListenRequest; issuers: readonly string[]; copies: ReadonlyMap<string, { copy: ListenCopy; key: Uint8Array }>; nowSec: number; rng?: Rng }): ListenDecision {
  const head = { v: 1 as const, p: p.req.productId, lp: p.req.lockPub, at: p.nowSec };
  const refuse = (code: ListenRefuseCode): ListenDecision => ({ ok: false, status: { ...head, s: 'refused', code } });
  const pass = checkRaviPlusPass(p.req.pass, { issuers: p.issuers, listener: p.req.from, nowSec: p.nowSec });
  if (!pass) return refuse('not-plus');
  const entry = p.copies.get(p.req.productId);
  if (!entry) return refuse('not-listenable');
  if (entry.copy.day !== listenDay(p.nowSec) || !entry.copy.file.cid) return refuse('no-copy');
  const { holder } = listenHolder(entry.copy);
  const txid = listenTxid(entry.copy, p.req.lockPub);
  const grant = createLockGrant({ manifest: holder, key: entry.key, request: { asset: holder.asset, txid, lockPub: p.req.lockPub }, rng: p.rng });
  const exp = Math.min(pass.until, listenDayEnd(p.nowSec), p.nowSec + LISTEN_GRANT_MAX_SEC);
  return { ok: true, status: { ...head, s: 'listen', exp, copy: entry.copy.file, grant } };
}
export const listenD = (productId: string, lockPub: string): string => sha256Hex(utf8(`rv-listen-grant:1\n${productId}\n${lockPub}`));
export function sealListenStatus(doorSecret: Uint8Array, listenerPub: string, s: ListenStatus, nonce?: Uint8Array): NostrEvent {
  const exp = s.s === 'listen' ? s.exp : s.at + 3600;
  return signEvent(doorSecret, { created_at: s.at, kind: LISTEN_STATUS_KIND, tags: [['d', listenD(s.p, s.lp)], ['expiration', String(exp)]], content: encrypt(canonicalJson(s), conversationKey(doorSecret, listenerPub), nonce) });
}
export const listenStatusFilter = (doorPub: string, productId: string, lockPub: string) => ({ kinds: [LISTEN_STATUS_KIND], authors: [doorPub], '#d': [listenD(productId, lockPub)], limit: 5 });

/* ── ④ 듣는 사람 ─────────────────────────────────────────────────────── */

const CODES: readonly ListenRefuseCode[] = ['not-plus', 'not-listenable', 'no-copy', 'busy'];
const copyOk = (c: unknown): c is ListenCopyFile => {
  const x = c as ListenCopyFile;
  return !!x && typeof x === 'object' && Object.keys(x).sort().join() === 'cid,plainSha256,plainSize,sha256,size' && typeof x.cid === 'string' && (CID_V0.test(x.cid) || /^b[a-z2-7]{58,100}$/.test(x.cid))
    && HEX64.test(x.sha256) && HEX64.test(x.plainSha256) && Number.isSafeInteger(x.size) && Number.isSafeInteger(x.plainSize) && x.plainSize > 0 && x.size > x.plainSize && x.size <= 300 * 1024 * 1024;
};
/** 상태 글 → 상태. 판매자 창구 열쇠·d·상품·듣기 공개키가 기대와 다르면 null. */
export function openListenStatus(listenerSecret: Uint8Array, doorPub: string, raw: unknown, expect: { productId: string; lockPub: string }): ListenStatus | null {
  const e = checkEvent(raw, 8192);
  if (!e || e.kind !== LISTEN_STATUS_KIND || e.pubkey !== doorPub) return null;
  const ds = e.tags.filter(t => t[0] === 'd');
  if (ds.length !== 1 || ds[0][1] !== listenD(expect.productId, expect.lockPub)) return null;
  let v: Record<string, unknown>;
  try { v = JSON.parse(decrypt(e.content, conversationKey(listenerSecret, doorPub))) as Record<string, unknown>; } catch { return null; }
  if (!v || v.v !== 1 || v.p !== expect.productId || v.lp !== expect.lockPub || !Number.isSafeInteger(v.at)) return null;
  const head = { v: 1 as const, p: expect.productId, lp: expect.lockPub, at: v.at as number };
  if (v.s === 'listen' && Number.isSafeInteger(v.exp) && (v.exp as number) > head.at && (v.exp as number) <= head.at + LISTEN_GRANT_MAX_SEC && copyOk(v.copy) && typeof v.grant === 'string') {
    const g = decodeLockGrant(v.grant);
    if (!g || g.lockPub !== expect.lockPub || !g.asset.startsWith(`RVLS1:${expect.productId}:`)) return null;
    return { ...head, s: 'listen', exp: v.exp as number, copy: v.copy, grant: v.grant };
  }
  if (v.s === 'refused' && (CODES as readonly unknown[]).includes(v.code)) return { ...head, s: 'refused', code: v.code as ListenRefuseCode };
  return null;
}
/**
 * 허가 → 하루 사본 열쇠(Ks_day). 지난 허가는 거절(시계는 부르는 쪽). 돌려준 열쇠로 사본(listenHolder 의 asset·file)만 열린다 —
 * 구매 열쇠 K 와 지문(keyId)·자산 이름이 달라 산 곡 파일은 열지 못한다.
 */
export function openListenKey(p: { status: Extract<ListenStatus, { s: 'listen' }>; lockPriv: Uint8Array; nowSec: number }): { key: Uint8Array; copy: ListenCopy; untilMs: number } {
  if (p.status.exp <= p.nowSec) throw new Error('listen-expired');
  const g = decodeLockGrant(p.status.grant);
  if (!g) throw new Error('listen-grant');
  const day = g.asset.slice(`RVLS1:${p.status.p}:`.length);
  if (!/^\d{8}$/.test(day)) throw new Error('listen-grant');
  const copy: ListenCopy = { productId: p.status.p, day, keyId: g.keyId, file: p.status.copy };
  const { holder } = listenHolder(copy);
  const key = openLockGrant({ grantText: p.status.grant, manifest: holder, txid: listenTxid(copy, p.status.lp), lockPriv: p.lockPriv });
  return { key, copy, untilMs: p.status.exp * 1000 };
}

/* ── 듣는 사람: 요청하고 잠깐 기다리기(판매자 컴퓨터가 꺼져 있으면 미리듣기) ───── */

export type ListenRelay = { query(filters: object[]): Promise<{ events: NostrEvent[] }>; publish(event: NostrEvent): Promise<{ ok: boolean }[]> };
/** 판매자 데스크탑이 켜져 있으면 몇 초 안에 답한다. 이 시간 안에 답이 없으면 「꺼져 있음」 → 미리듣기. */
export const LISTEN_WAIT_MS = 8000;
export type ListenOutcome =
  | { kind: 'listen'; status: Extract<ListenStatus, { s: 'listen' }> }
  | { kind: 'refused'; code: ListenRefuseCode }
  | { kind: 'offline' };
/**
 * 라비+ 듣기 요청 한 번. 이용권이 없거나(발급 열쇠 목록이 비어 있음 포함) 릴레이에 못 올리거나 판매자 답이 없으면 → offline/refused,
 * 부르는 쪽은 미리듣기로 튼다(조용히 막히지 않는다). 이미 받은 허가(아직 유효)가 릴레이에 있으면 요청 없이 그것을 쓴다.
 */
export async function requestListen(p: {
  listenerSecret: Uint8Array; doorPub: string; productId: string; pass: NostrEvent | null; lockPub: string; relay: ListenRelay;
  nowSec?: () => number; sleep?: (ms: number) => Promise<void>; waitMs?: number; pollMs?: number;
}): Promise<ListenOutcome> {
  const now = p.nowSec ?? (() => Math.floor(Date.now() / 1000)), sleep = p.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  if (!p.pass) return { kind: 'refused', code: 'not-plus' };
  const look = async (): Promise<ListenOutcome | null> => {
    const got = await p.relay.query([listenStatusFilter(p.doorPub, p.productId, p.lockPub)]).catch(() => ({ events: [] as NostrEvent[] }));
    let best: ListenStatus | null = null;
    for (const e of got.events) { const s = openListenStatus(p.listenerSecret, p.doorPub, e, { productId: p.productId, lockPub: p.lockPub }); if (s && (!best || s.at > best.at)) best = s; }
    if (best?.s === 'listen' && best.exp > now()) return { kind: 'listen', status: best };
    if (best?.s === 'refused') return { kind: 'refused', code: best.code };
    return null;
  };
  const first = await look();
  if (first) return first;
  const sent = await p.relay.publish(packListenRequest(p.listenerSecret, p.doorPub, { productId: p.productId, pass: p.pass, lockPub: p.lockPub }, now())).catch(() => []);
  if (!sent.some(r => r.ok)) return { kind: 'offline' };
  const waitMs = p.waitMs ?? LISTEN_WAIT_MS, pollMs = p.pollMs ?? 1000;
  for (let waited = 0; waited < waitMs; waited += pollMs) {
    await sleep(pollMs);
    const r = await look();
    if (r) return r;
  }
  return { kind: 'offline' };
}
