/**
 * 곡의 선택 메타데이터 — 「움직이는 표지(짧은 반복 영상)」와 「맞춘 가사(LRC)」. 12-06 music2.
 *
 * 어디에: 상품 문서(core/creator/product-doc.ts)의 종류별 칸 `x.songMedia`. 판매자 키가 서명하는 본문 안이라
 *   다른 상품 정보와 똑같이 서명된다(바꾸면 서명이 깨진다). 칸이 없는 옛 문서는 서명 바이트·상품 ID 가 그대로다(뒤 호환).
 * 파일 자체: 판매자 데스크탑 IPFS 에만(곡 파일과 같은 곳). 문서에는 CID·SHA-256·크기만 — 받는 쪽은 받은 바이트의
 *   SHA-256·크기를 다시 맞춘다(게이트웨이를 믿지 않는다). 회사 서버에 두지 않는다.
 * 가사·표지 영상은 **잠그지 않는다**(공개 미리보기 재료). 다만 화면은 산 사람이 아니면 미리듣기 구간의 가사만 보여 준다(listen-rights).
 *
 * 순수 함수(네트워크·시계 없음).
 */
import { plain, sha256Hex, type Loose } from '../creator/bytes';
import { CID_V0 } from '../creator/trade-primitives';

/** 가사 파일 상한 — LRC 2,000줄 × 평균 30자 안팎. */
export const SONG_LYRICS_MAX_BYTES = 64 * 1024;
/** 움직이는 표지 영상 상한 — 2~15초 짧은 반복 영상. */
export const SONG_LOOP_MAX_BYTES = 8 * 1024 * 1024;
export const SONG_LOOP_MIN_SECONDS = 2;
export const SONG_LOOP_MAX_SECONDS = 15;
export const SONG_LOOP_MIMES = ['video/mp4', 'video/webm'] as const;
export type SongLoopMime = typeof SONG_LOOP_MIMES[number];

export type SongMediaFile = { cid: string; sha256: string; size: number };
export type SongLyricsRef = SongMediaFile & { format: 'lrc' };
export type SongLoopRef = SongMediaFile & { mime: SongLoopMime; seconds: number };
/** 상품 문서 x.songMedia. 두 칸 다 선택 — 하나도 없으면 칸을 넣지 않는다. */
export type SongMedia = { lyrics?: SongLyricsRef; loop?: SongLoopRef };

const SHA = /^[a-f0-9]{64}$/;
const CID_V1 = /^b[a-z2-7]{58,100}$/;
const isCid = (c: unknown): c is string => typeof c === 'string' && (CID_V0.test(c) || CID_V1.test(c));
const keysAre = (o: Record<string, Loose>, keys: string) => Object.keys(o).sort().join() === keys.split(',').sort().join();
const int = (n: unknown, min: number, max: number): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;

function fileProblem(f: Loose, keys: string, max: number): string | null {
  if (!plain(f) || !keysAre(f, keys)) return 'keys';
  if (!isCid(f.cid)) return 'cid';
  if (typeof f.sha256 !== 'string' || !SHA.test(f.sha256)) return 'sha256';
  if (!int(f.size, 1, max)) return 'size';
  return null;
}
/** 모양 문제를 영문 코드로(없으면 null). 모르는 칸·빠진 칸은 거절 — 상품 문서와 같은 엄격함. */
export function songMediaProblem(x: unknown): string | null {
  if (!plain(x)) return 'shape';
  const keys = Object.keys(x);
  if (!keys.length || keys.some(k => k !== 'lyrics' && k !== 'loop')) return 'keys';
  if ('lyrics' in x) {
    const p = fileProblem(x.lyrics, 'cid,sha256,size,format', SONG_LYRICS_MAX_BYTES);
    if (p) return `lyrics-${p}`;
    if (x.lyrics.format !== 'lrc') return 'lyrics-format';
  }
  if ('loop' in x) {
    const p = fileProblem(x.loop, 'cid,sha256,size,mime,seconds', SONG_LOOP_MAX_BYTES);
    if (p) return `loop-${p}`;
    if (!(SONG_LOOP_MIMES as readonly unknown[]).includes(x.loop.mime)) return 'loop-mime';
    if (!int(x.loop.seconds, SONG_LOOP_MIN_SECONDS, SONG_LOOP_MAX_SECONDS)) return 'loop-seconds';
  }
  return null;
}
/**
 * 확인된 상품 문서(verifyProductDoc 를 지난 것)에서 곡 메타를 읽는다. 칸이 없거나 모양이 틀리면 null —
 * 틀린 선택 칸 때문에 곡 자체(사기·듣기)를 막지 않는다. 화면은 표지 사진·가사 없음으로 그린다.
 */
export function songMediaOf(doc: { kind?: unknown; x?: unknown } | null | undefined): SongMedia | null {
  if (!doc || doc.kind !== 'music' || !plain(doc.x)) return null;
  const m = (doc.x as Loose).songMedia;
  return m !== undefined && songMediaProblem(m) === null ? m as SongMedia : null;
}
/** 상품 본문에 곡 메타를 싣는다(서명 전). 빈 메타면 칸을 지운다 — 칸이 없으면 옛 문서와 같은 바이트. */
export function withSongMedia<T extends { kind: string; x?: Record<string, Loose> }>(body: T, media: SongMedia | null): T {
  if (body.kind !== 'music') throw new Error('song-media: music only');
  const { songMedia: _old, ...rest } = (body.x ?? {}) as Record<string, Loose>;
  if (!media || (!media.lyrics && !media.loop)) {
    const { x: _x, ...without } = body;
    return (Object.keys(rest).length ? { ...without, x: rest } : without) as T;
  }
  const problem = songMediaProblem(media);
  if (problem) throw new Error(`song-media: ${problem}`);
  return { ...body, x: { ...rest, songMedia: media as unknown as Loose } };
}
/** 받은 바이트가 문서에 적힌 파일인지(크기·SHA-256). 틀리면 false — 쓰지 않는다. */
export function songMediaBytesOk(ref: SongMediaFile, bytes: Uint8Array): boolean {
  return bytes.length === ref.size && sha256Hex(bytes) === ref.sha256;
}
/** 가사 바이트 → 글(UTF-8, 엄격). 틀린 인코딩·크기 초과면 null. */
export function songLyricsText(ref: SongLyricsRef, bytes: Uint8Array): string | null {
  if (!songMediaBytesOk(ref, bytes)) return null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, ''); } catch { return null; }
}
/** 판매자 기기: 파일 바이트 → 문서에 넣을 표기(CID 는 IPFS 가 준 값). */
export function songMediaFileOf(bytes: Uint8Array, cid: string): SongMediaFile {
  if (!isCid(cid)) throw new Error('song-media: cid');
  return { cid, sha256: sha256Hex(bytes), size: bytes.length };
}
