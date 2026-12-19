/**
 * 중고 쪽지 — 글에서 판매자에게 바로 보내는 1:1 암호화 쪽지. 서버 없음: 공개 Nostr 릴레이에 실어 나른다.
 *
 * NIP-17(쪽지 kind 14) + NIP-59(봉인 kind 13 · 선물 포장 kind 1059) + NIP-44 v2(ChaCha20 · HKDF · HMAC).
 *  - 쪽지(rumor)는 서명하지 않는다. 봉인(seal)은 보낸 사람 키로 서명하고 받는 사람만 풀 수 있게 암호화한다.
 *  - 포장(wrap)은 1회용 키로 서명하고 한 번 더 암호화해, 릴레이는 「누가 누구에게」를 알 수 없다(받는 사람 p 태그만 보인다).
 *  - 같은 쪽지를 나에게도 포장해 둔다 — 보낸 쪽지도 릴레이에서 다시 읽는다(기기 저장 없이도 대화가 이어진다).
 *  - 글(중고 글 번호)은 subject 태그 「rvused:<글번호>」로 묶는다.
 * 🔴 쓰는 키는 중고 전용 서명 키뿐이다. 지갑 복구 단어·돈 키로는 암호화도 서명도 하지 않는다(호출자가 키를 넘긴다).
 * 쪽지 안에 돈 보내기·주소 자동 입력은 없다. 글자와, 선택으로 「가격 제안 카드」 하나(쪽지 안 태그 ["rvused_card", 종류, 제안 번호, 사토시]).
 *   카드는 금액 제안·수락·거절만 담는다(주소·돈 보내기 없음). 글자(content)는 옛 앱이 읽을 같은 뜻의 문장이다.
 *   누가 보낼 수 있는 카드인지(구매자 제안·판매자 답)는 deal.ts offersIn 이 대화 안에서 가린다.
 */
import { chacha20 } from '@noble/ciphers/chacha.js';
import { extract, expand } from '@noble/hashes/hkdf';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { schnorr, secp256k1 } from '../../crypto-backend';
import { bytesToHex, hexToBytes, utf8Bytes } from '../../playx-asset-proof/crypto';
import { nostrEventId, verifyNostrEvent, type NostrEvent, type UnsignedNostrEvent } from './listing';
import { holdFromTags, holdTag, photoFromTags, photoTag, shipFromTags, shipTag, type HoldNote, type ShipNote } from './ship';

export const DM_RUMOR_KIND = 14;
export const DM_SEAL_KIND = 13;
export const DM_WRAP_KIND = 1059;
export const DM_TEXT_MAX = 1000;
export const DM_SUBJECT_PREFIX = 'rvused:';

const HEX64 = /^[a-f0-9]{64}$/;
const LISTING_ID = /^[a-z0-9_-]{8,64}$/;
const TWO_DAYS = 2 * 24 * 60 * 60;

export type DirectMessage = {
  /** 쪽지 번호(서명 전 쪽지의 id). 같은 쪽지가 두 릴레이·두 포장으로 와도 하나로 센다. */
  id: string;
  from: string;
  to: string;
  listingId: string;
  text: string;
  /** 보낸 시각(유닉스 초, 쪽지 안의 진짜 시각). */
  at: number;
  /** 가격 제안 카드(있을 때만). */
  card?: UsedCard;
  /** 12-06 「보냈어요 + 송장」 카드(있을 때만 · ship.ts). */
  ship?: ShipNote;
  /** 12-06 「받고 나서 넘기기」 문서 카드(있을 때만 · ship.ts HOLD_STEPS). */
  hold?: HoldNote;
  /** 12-06 사진 한 장(공용 사진 서버 sha256 지문). */
  photo?: string;
};

/** 가격 제안 카드 — 제안(구매자) · 수락/거절(판매자). 제안 번호는 16자리 hex, 금액은 사토시 정수. */
export type UsedCard =
  | { kind: 'offer'; offerId: string; sats: number }
  | { kind: 'accept'; offerId: string; sats: number }
  | { kind: 'decline'; offerId: string };
export const DM_CARD_TAG = 'rvused_card';
const OFFER_ID = /^[a-f0-9]{16}$/;
/** 새 제안 번호(8바이트 난수 hex). */
export function newOfferId(): string { return bytesToHex(crypto.getRandomValues(new Uint8Array(8))); }
/** 카드 → 쪽지 태그. 모양이 틀리면 던진다. */
export function cardTag(card: UsedCard): string[] {
  const c = checkCard(card);
  if (!c) throw new Error('제안 카드를 확인해 주세요.');
  return c.kind === 'decline' ? [DM_CARD_TAG, c.kind, c.offerId] : [DM_CARD_TAG, c.kind, c.offerId, String(c.sats)];
}
function checkCard(card: unknown): UsedCard | null {
  const c = card as Partial<{ kind: string; offerId: string; sats: number }> | null;
  if (!c || typeof c !== 'object' || typeof c.offerId !== 'string' || !OFFER_ID.test(c.offerId)) return null;
  if (c.kind === 'decline') return { kind: 'decline', offerId: c.offerId };
  if ((c.kind === 'offer' || c.kind === 'accept') && Number.isSafeInteger(c.sats) && (c.sats as number) > 0) return { kind: c.kind, offerId: c.offerId, sats: c.sats as number };
  return null;
}
/** 쪽지 태그들 → 카드(하나만, 모양이 맞을 때만). 틀리면 undefined — 글자만 있는 쪽지로 읽는다. */
export function cardFromTags(tags: readonly string[][]): UsedCard | undefined {
  const rows = tags.filter(t => Array.isArray(t) && t[0] === DM_CARD_TAG);
  if (rows.length !== 1) return undefined;
  const [, kind, offerId, sats] = rows[0];
  const n = typeof sats === 'string' && /^\d{1,16}$/.test(sats) ? Number(sats) : NaN;
  return checkCard({ kind, offerId, sats: n }) ?? undefined;
}

// ── base64 (RN·웹 모두에서 Buffer 없이) ────────────────────────────────────────
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (b === undefined ? '=' : B64[(n >> 6) & 63]) + (c === undefined ? '=' : B64[n & 63]);
  }
  return out;
}
function fromBase64(text: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length % 4 !== 0) throw new Error('암호문 모양이 올바르지 않아요.');
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const n = (B64.indexOf(text[i]) << 18) | (B64.indexOf(text[i + 1]) << 12) | ((text[i + 2] === '=' ? 0 : B64.indexOf(text[i + 2])) << 6) | (text[i + 3] === '=' ? 0 : B64.indexOf(text[i + 3]));
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

// ── NIP-44 v2 ─────────────────────────────────────────────────────────────────
function paddedLength(length: number): number {
  if (length <= 32) return 32;
  const nextPower = 1 << (Math.floor(Math.log2(length - 1)) + 1);
  const chunk = nextPower <= 256 ? 32 : nextPower / 8;
  return chunk * (Math.floor((length - 1) / chunk) + 1);
}
function pad(plain: Uint8Array): Uint8Array {
  if (plain.length < 1 || plain.length > 65535) throw new Error('쪽지 길이가 맞지 않아요.');
  const out = new Uint8Array(2 + paddedLength(plain.length));
  out[0] = plain.length >> 8; out[1] = plain.length & 255; out.set(plain, 2);
  return out;
}
function unpad(padded: Uint8Array): Uint8Array {
  const length = (padded[0] << 8) | padded[1];
  const text = padded.slice(2, 2 + length);
  if (length < 1 || text.length !== length || padded.length !== 2 + paddedLength(length)) throw new Error('암호문 채움이 올바르지 않아요.');
  return text;
}
function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** 두 사람 사이의 대화 열쇠: ECDH 의 x 좌표 → HKDF-extract(salt = "nip44-v2"). 서로 같은 값이 나온다. */
export function conversationKey(privateKey: Uint8Array, publicKeyHex: string): Uint8Array {
  if (!HEX64.test(publicKeyHex)) throw new Error('상대 공개키가 올바르지 않아요.');
  const sharedX = secp256k1.ecdh(privateKey, hexToBytes('02' + publicKeyHex)); // 공유점의 x 좌표 32바이트
  return extract(sha256, sharedX, utf8Bytes('nip44-v2'));
}
export function nip44Encrypt(plain: string, key: Uint8Array, nonce: Uint8Array = crypto.getRandomValues(new Uint8Array(32))): string {
  const keys = expand(sha256, key, nonce, 76);
  const cipher = chacha20(keys.slice(0, 32), keys.slice(32, 44), pad(utf8Bytes(plain)));
  const mac = hmac(sha256, keys.slice(44, 76), new Uint8Array([...nonce, ...cipher]));
  return toBase64(new Uint8Array([2, ...nonce, ...cipher, ...mac]));
}
export function nip44Decrypt(payload: string, key: Uint8Array): string {
  if (payload.length < 132 || payload.length > 87472 || payload[0] === '#') throw new Error('암호문 길이가 올바르지 않아요.');
  const data = fromBase64(payload);
  if (data[0] !== 2 || data.length < 99) throw new Error('지원하지 않는 암호문이에요.');
  const nonce = data.slice(1, 33), cipher = data.slice(33, data.length - 32), mac = data.slice(data.length - 32);
  const keys = expand(sha256, key, nonce, 76);
  if (!equal(hmac(sha256, keys.slice(44, 76), new Uint8Array([...nonce, ...cipher])), mac)) throw new Error('암호문 확인값이 맞지 않아요.');
  return new TextDecoder('utf-8', { fatal: true }).decode(unpad(chacha20(keys.slice(0, 32), keys.slice(32, 44), cipher)));
}

// ── 봉투 만들기 / 열기 ─────────────────────────────────────────────────────────
/** BIP340 x-only 공개키(64 hex) — 서명용 압축 공개키에서 첫 바이트를 뺀다. */
export const publicKeyOf = (privateKey: Uint8Array): string => bytesToHex(secp256k1.pointFromScalar(privateKey, true)!.subarray(1));
const randomPast = (now: number) => Math.max(0, now - Math.floor(Math.random() * TWO_DAYS));
function signed(unsigned: UnsignedNostrEvent, privateKey: Uint8Array): NostrEvent {
  const id = nostrEventId(unsigned);
  return { ...unsigned, id, sig: bytesToHex(schnorr.sign(hexToBytes(id), privateKey)) };
}
function wrapFor(seal: NostrEvent, recipient: string, now: number): NostrEvent {
  const ephemeral = crypto.getRandomValues(new Uint8Array(32));
  try {
    return signed({ pubkey: publicKeyOf(ephemeral), created_at: randomPast(now), kind: DM_WRAP_KIND, tags: [['p', recipient]], content: nip44Encrypt(JSON.stringify(seal), conversationKey(ephemeral, recipient)) }, ephemeral);
  } finally { ephemeral.fill(0); }
}

/** 쪽지 하나 → 받는 사람용 포장 + 나에게 둘 포장. 글자만(앞뒤 공백 제거, 1~1000자). */
export function buildDirectMessage(input: { senderKey: Uint8Array; recipient: string; listingId: string; text: string; now?: number; card?: UsedCard; ship?: ShipNote; hold?: HoldNote; photo?: string }): { forRecipient: NostrEvent; forSelf: NostrEvent; id: string } {
  const text = input.text.trim();
  const chars = Array.from(text).length;
  if (chars < 1) throw new Error('쪽지 내용을 적어 주세요.');
  if (chars > DM_TEXT_MAX) throw new Error(`쪽지는 ${DM_TEXT_MAX}자까지 보낼 수 있어요.`);
  if (!HEX64.test(input.recipient)) throw new Error('받는 사람을 확인해 주세요.');
  if (!LISTING_ID.test(input.listingId)) throw new Error('글 번호를 확인해 주세요.');
  const now = input.now ?? Math.floor(Date.now() / 1000), sender = publicKeyOf(input.senderKey);
  const rumorBase: UnsignedNostrEvent = { pubkey: sender, created_at: now, kind: DM_RUMOR_KIND, tags: [['p', input.recipient], ['subject', DM_SUBJECT_PREFIX + input.listingId], ...(input.card ? [cardTag(input.card)] : []), ...(input.ship ? [shipTag(input.ship)] : []), ...(input.hold ? [holdTag(input.hold)] : []), ...(input.photo ? [photoTag(input.photo)] : [])], content: text };
  const rumor = { ...rumorBase, id: nostrEventId(rumorBase) };
  const seal = (to: string) => signed({ pubkey: sender, created_at: randomPast(now), kind: DM_SEAL_KIND, tags: [], content: nip44Encrypt(JSON.stringify(rumor), conversationKey(input.senderKey, to)) }, input.senderKey);
  return { forRecipient: wrapFor(seal(input.recipient), input.recipient, now), forSelf: wrapFor(seal(sender), sender, now), id: rumor.id };
}

/** 받은 포장 → 쪽지. 서명·봉인·쪽지 번호·보낸 사람 일치·모양을 모두 다시 검사하고, 틀리면 null(조용히 버림). */
export function openGiftWrap(value: unknown, privateKey: Uint8Array): DirectMessage | null {
  try {
    const me = publicKeyOf(privateKey);
    const wrap = verifyNostrEvent(value);
    if (wrap.kind !== DM_WRAP_KIND || !wrap.tags.some(t => t[0] === 'p' && t[1] === me)) return null;
    const seal = verifyNostrEvent(JSON.parse(nip44Decrypt(wrap.content, conversationKey(privateKey, wrap.pubkey))));
    if (seal.kind !== DM_SEAL_KIND) return null;
    const rumor = JSON.parse(nip44Decrypt(seal.content, conversationKey(privateKey, seal.pubkey))) as NostrEvent;
    if (!rumor || rumor.kind !== DM_RUMOR_KIND || rumor.pubkey !== seal.pubkey || typeof rumor.content !== 'string' || !Array.isArray(rumor.tags)) return null;
    if (nostrEventId({ pubkey: rumor.pubkey, created_at: rumor.created_at, kind: rumor.kind, tags: rumor.tags, content: rumor.content }) !== rumor.id) return null;
    const to = rumor.tags.find(t => t[0] === 'p')?.[1] ?? '';
    const subject = rumor.tags.find(t => t[0] === 'subject')?.[1] ?? '';
    if (!HEX64.test(to) || !subject.startsWith(DM_SUBJECT_PREFIX)) return null;
    const listingId = subject.slice(DM_SUBJECT_PREFIX.length);
    // 나와 상관없는 쪽지(보낸 사람도 받는 사람도 내가 아님)는 받지 않는다.
    if (!LISTING_ID.test(listingId) || (rumor.pubkey !== me && to !== me)) return null;
    const text = rumor.content.trim();
    if (!text || Array.from(text).length > DM_TEXT_MAX || !Number.isSafeInteger(rumor.created_at)) return null;
    const card = cardFromTags(rumor.tags), ship = shipFromTags(rumor.tags), hold = holdFromTags(rumor.tags), photo = photoFromTags(rumor.tags);
    return { id: rumor.id, from: rumor.pubkey, to, listingId, text, at: rumor.created_at, ...(card ? { card } : {}), ...(ship ? { ship } : {}), ...(hold ? { hold } : {}), ...(photo ? { photo } : {}) };
  } catch { return null; }
}

export type DmThread = { listingId: string; other: string; messages: DirectMessage[]; last: DirectMessage };
/** 여러 쪽지 → 글·상대별 대화(오래된 순 안), 최근 대화가 먼저. 같은 쪽지 번호는 한 번만. */
export function groupThreads(messages: readonly DirectMessage[], me: string): DmThread[] {
  const seen = new Set<string>(), map = new Map<string, DirectMessage[]>();
  for (const m of [...messages].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))) {
    if (seen.has(m.id)) continue; seen.add(m.id);
    const other = m.from === me ? m.to : m.from, key = `${m.listingId}:${other}`;
    (map.get(key) ?? map.set(key, []).get(key)!).push(m);
  }
  return [...map.values()].map(list => ({ listingId: list[0].listingId, other: list[0].from === me ? list[0].to : list[0].from, messages: list, last: list[list.length - 1] }))
    .sort((a, b) => b.last.at - a.last.at);
}
