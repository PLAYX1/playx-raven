/**
 * 사기 전에 보는 공개 파일(표지·맛보기 그림·미리듣기·가사) — 크기 상한과 「실제 내용」 확인. 사이트 중계·지갑·데스크탑이 같이 쓴다(12-17).
 *
 * 어디에 있나: 파일은 판매자 컴퓨터(IPFS)에만 있고 잠그지 않는다. 상품 문서에는 지문·크기만 서명되어 있다.
 *   미리듣기 = 문서 preview 칸 { seconds, cipher:{ urls, sha256, size } } · 그림 = media 칸 { sha256, cid? }(최대 4장, 첫 장이 표지) · 가사 = x.songMedia.lyrics.
 * 받는 쪽 주소는 늘 사이트의 고정 모양이다(문서에 적힌 주소를 브라우저가 직접 부르지 않는다 — 웹 CSP 를 넓히지 않는다).
 *   🔴 그림에는 주소 칸이 없다 → 중계는 지문의 CIDv1-raw 로 찾는다. 올리는 쪽은 raw 블록 하나(1MiB 이하)로 담아야 한다.
 * 순수 함수.
 */
import { PREVIEW_MAX_SECONDS, type ProductPreview } from '../creator/product-preview';
import { mediaSha256Of, type ProductMedia } from '../creator/media-ref';
import { sha256Hex } from '../creator/bytes';
import { songMediaOf, type SongLyricsRef } from './song-extras';

/** 미리듣기로 들려주는 최대 길이(초). 문서는 120초까지 적을 수 있지만 화면은 여기서 멈춘다. */
export const PREVIEW_PLAY_SECONDS = Math.min(60, PREVIEW_MAX_SECONDS);
/** 중계가 나르는 미리듣기 하나의 상한 — 함수 응답 한도(4.5MB) 아래. 60초 WAV 는 22.05kHz 16bit 모노(약 2.7MB)나 mp3 로. */
export const PREVIEW_RELAY_MAX_BYTES = 4_000_000;
/** 그림 한 장 상한 = IPFS raw 블록 하나. */
export const PRODUCT_IMAGE_MAX_BYTES = 1024 * 1024;
export const PRODUCT_IMAGES_MAX = 4;

export type PreviewRef = { seconds: number; sha256: string; size: number; urls: readonly string[] };
/** 문서의 미리듣기 — 파일이 있고 나를 수 있는 크기일 때만. */
export function previewRefOf(doc: { kind?: unknown; preview?: ProductPreview } | null | undefined): PreviewRef | null {
  const c = doc?.kind === 'music' ? doc.preview?.cipher : undefined;
  return c && c.size <= PREVIEW_RELAY_MAX_BYTES ? { seconds: Math.min(doc!.preview!.seconds, PREVIEW_PLAY_SECONDS), sha256: c.sha256, size: c.size, urls: c.urls } : null;
}
/** 문서의 그림 — 바이트 지문을 아는 것만. index = media 칸 순서(중계 주소의 번호). */
export function imageRefsOf(doc: { media?: readonly ProductMedia[] } | null | undefined): { index: number; sha256: string }[] {
  return (Array.isArray(doc?.media) ? doc!.media : []).slice(0, PRODUCT_IMAGES_MAX).flatMap((m, index) => { const sha256 = mediaSha256Of(m); return sha256 ? [{ index, sha256 }] : []; });
}
export const lyricsRefOf = (doc: Parameters<typeof songMediaOf>[0]): SongLyricsRef | null => songMediaOf(doc)?.lyrics ?? null;

const PID = /^[a-f0-9]{64}$/;
const at = (productId: string, rest: string): string => { if (!PID.test(productId)) throw new Error('product-media: id'); return `/r/${productId}/${rest}`; };
/** 사이트 중계 주소(같은 출처). */
export const previewPath = (productId: string): string => at(productId, 'preview');
export const imagePath = (productId: string, index: number): string => at(productId, `image/${index}`);
export const lyricsPath = (productId: string): string => at(productId, 'lyrics');

const has = (b: Uint8Array, off: number, s: string): boolean => b.length >= off + s.length && [...s].every((c, i) => b[off + i] === c.charCodeAt(0));
/** 바이트가 정말 이 그림인가(webp·jpeg·png 만). SVG 를 포함해 그 밖은 null. */
export function imageMimeOf(b: Uint8Array): 'image/webp' | 'image/jpeg' | 'image/png' | null {
  if (b.length > 24 && has(b, 0, 'RIFF') && has(b, 8, 'WEBP') && has(b, 12, 'VP8')) return 'image/webp';
  if (b.length > 24 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 24 && b[0] === 0x89 && has(b, 1, 'PNG\r\n\u001a\n') && has(b, 12, 'IHDR')) return 'image/png';
  return null;
}
/** 바이트가 정말 이 소리인가(wav·mp3 만). */
export function audioMimeOf(b: Uint8Array): 'audio/wav' | 'audio/mpeg' | null {
  if (b.length > 44 && has(b, 0, 'RIFF') && has(b, 8, 'WAVE')) return 'audio/wav';
  let o = 0;
  if (b.length > 10 && has(b, 0, 'ID3')) { if ([b[6], b[7], b[8], b[9]].some(x => x > 127)) return null; o = 10 + (b[6] << 21 | b[7] << 14 | b[8] << 7 | b[9]) + (b[5] & 0x10 ? 10 : 0); }
  // 프레임 머리: 동기 11비트 · 레이어 III · 비트레이트/표본 값이 쓸 수 있는 값.
  return b.length > o + 4 && b[o] === 0xff && (b[o + 1] & 0xe0) === 0xe0 && (b[o + 1] & 0x18) !== 0x08 && (b[o + 1] & 0x06) === 0x02 && (b[o + 2] >> 4) !== 15 && (b[o + 2] >> 4) !== 0 && (b[o + 2] & 0x0c) !== 0x0c ? 'audio/mpeg' : null;
}
/** 올리기 전 검사(데스크탑·지갑) — 이 바이트를 공개 파일로 실을 수 있나. 문제 코드, 없으면 null. */
export function publicFileProblem(kind: 'image' | 'preview', b: Uint8Array): 'size' | 'type' | null {
  if (b.length < 1 || b.length > (kind === 'image' ? PRODUCT_IMAGE_MAX_BYTES : PREVIEW_RELAY_MAX_BYTES)) return 'size';
  return (kind === 'image' ? imageMimeOf(b) : audioMimeOf(b)) ? null : 'type';
}
export const bytesAre = (b: Uint8Array, sha256: string, size?: number): boolean => (size === undefined || b.length === size) && sha256Hex(b) === sha256;
/** 가사(LRC) → 사기 전에 보이는 앞부분(시간표·머리표 빼고 몇 줄). */
export function lyricsHead(lrc: string, lines = 6): string[] {
  return lrc.split(/\r?\n/).map(l => l.replace(/\[[^\]\n]{1,40}\]/g, '').replace(/\p{Cc}/gu, '').trim()).filter(Boolean).slice(0, lines).map(l => [...l].slice(0, 80).join(''));
}
