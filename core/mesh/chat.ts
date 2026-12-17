/** Experimental PSK rooms. QR invitation is a bearer secret, not an identity.
 * No forward secrecy; no wallet keys; relay can observe timing and room IDs.
 * Session keys/history are intentionally memory-only. */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha256';
import { secp256k1, schnorr } from '../crypto-backend';
import { bytesToHex as hex, hexToBytes as unhex, utf8Bytes as utf8 } from '../playx-asset-proof/crypto';
import { companionUrl } from '../chain-gateway/companion';
export type Room = { key: Uint8Array; id: string };
export type ChatEvent = { id: string; pubkey: string; sig: string; kind: 42; created_at: number; tags: string[][]; content: string };
export const MAX_CHAT_BYTES = 4096;
const fail = () => new Error('전달 코드를 확인하고 같은 방의 QR을 다시 읽어 주세요.');
export function randomKey(): Uint8Array { return globalThis.crypto.getRandomValues(new Uint8Array(32)); }
function roomKey(key: Uint8Array): Room { return { key, id: hex(sha256(new Uint8Array([...utf8('ravenvault-chat-v1'), ...key]))) }; }
export function newRoom(): Room { return roomKey(randomKey()); }
export function roomQR(room: Room): string { return `ravenvault://room?v=1&key=${hex(room.key)}`; }
export function parseRoomQR(raw: string): Room {
  if (!/^ravenvault:\/\/room\?v=1&key=[a-f0-9]{64}$/.test(raw)) throw fail();
  return roomKey(unhex(raw.slice(-64)));
}
function hashEvent(e: Omit<ChatEvent, 'id' | 'sig'>): Uint8Array {
  return sha256(utf8(JSON.stringify([0,e.pubkey,e.created_at,e.kind,e.tags,e.content])));
}
export function sealChat(room: Room, signingKey: Uint8Array, text: string, now = Date.now()): ChatEvent {
  const plain = utf8(text);
  if (!text.trim() || plain.length > MAX_CHAT_BYTES) throw new Error('메시지는 UTF-8 기준 4KB 이내로 줄여 주세요.');
  const pub = secp256k1.pointFromScalar(signingKey, true);
  if (!pub) throw fail();
  const pubkey = hex(pub.subarray(1));
  const created_at = Math.floor(now/1000);
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(24));
  const tags = [['e',room.id],['t','ravenvault']];
  const aad = utf8(JSON.stringify([1,room.id,pubkey,created_at]));
  const encrypted = xchacha20poly1305(room.key,nonce,aad).encrypt(plain);
  plain.fill(0);
  const event = { pubkey, created_at, kind: 42 as const, tags, content: `rvchat1:${hex(nonce)}:${hex(encrypted)}` };
  const hash = hashEvent(event);
  return { ...event, id: hex(hash), sig: hex(schnorr.sign(hash,signingKey)) };
}
/** Public authenticity check for ciphertext relays. Does not reveal the room key. */
export function verifyChatEvent(value: unknown): ChatEvent {
  if (!value || typeof value !== 'object') throw fail();
  const e = value as ChatEvent;
  if (e.kind !== 42 || !/^[a-f0-9]{64}$/.test(e.id) || !/^[a-f0-9]{64}$/.test(e.pubkey) || !/^[a-f0-9]{128}$/.test(e.sig)
    || !Number.isSafeInteger(e.created_at) || e.created_at < 0 || !Array.isArray(e.tags)
    || !/^[a-f0-9]{64}$/.test(e.tags[0]?.[1] ?? '')
    || JSON.stringify(e.tags) !== JSON.stringify([['e',e.tags[0]?.[1]],['t','ravenvault']])
    || typeof e.content !== 'string' || e.content.length > 8300) throw fail();
  const hash = hashEvent(e);
  if (hex(hash) !== e.id || !schnorr.verify(hash,unhex(e.pubkey),unhex(e.sig))) throw fail();
  const m = /^rvchat1:([a-f0-9]{48}):([a-f0-9]+)$/.exec(e.content);
  if (!m || m[2].length % 2 || m[2].length < 34 || m[2].length > (MAX_CHAT_BYTES+16)*2) throw fail();
  return e;
}
export function openChat(room: Room, value: unknown): { event: ChatEvent; text: string } {
  const e = verifyChatEvent(value);
  if (e.tags[0][1] !== room.id) throw fail();
  const m = /^rvchat1:([a-f0-9]{48}):([a-f0-9]+)$/.exec(e.content)!;
  const aad = utf8(JSON.stringify([1,room.id,e.pubkey,e.created_at]));
  const plain = xchacha20poly1305(room.key,unhex(m[1]),aad).decrypt(unhex(m[2]));
  try {
    const text = new TextDecoder('utf-8',{fatal:true}).decode(plain);
    if (!text.trim()) throw fail();
    return { event:e,text };
  } finally { plain.fill(0); }
}
export function chatQR(event: ChatEvent): string { return `ravenvault://chat?v=1&data=${encodeURIComponent(JSON.stringify(event))}`; }
export function parseChatQR(room: Room, raw: string) {
  if (raw.length > 20000 || !raw.startsWith('ravenvault://chat?v=1&data=')) throw fail();
  const event = JSON.parse(decodeURIComponent(raw.slice('ravenvault://chat?v=1&data='.length)));
  return openChat(room,event);
}
export function chatRelayUrl(origin: string): string {
  return companionUrl(origin).replace(/^http:/,'ws:').replace(/^https:/,'wss:') + '/api/relay';
}
