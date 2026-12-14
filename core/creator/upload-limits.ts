/**
 * 12-06 올리기 크기 한도(페이블 판정) — 한곳에 모은 상수와 확인 함수(순수). 잠그기 전에 확인하고, 넘으면 쉬운 한국어 한 줄로 알린다.
 *
 *  곡 판매 파일: mp3·m4a 등 25MB · 무손실(WAV·FLAC·AIFF)은 그대로 잠가 80MB 까지(데스크탑에 ffmpeg 가 없어 바꾸지 않는다 · mp3·m4a 는 다시 인코딩하지 않는다) · 미리듣기 30초 128kbps 1MB · 표지 1MB(+ 썸네일 100KB) · 표지 반복 영상 15MB(10초 · 720p) · 그림 25MB · 그 밖의 파일 200MB.
 *  판매자 데스크탑 나눔 자리 기본 20GB · 80% 에서 알림 · 디스크 남은 자리 10GB 아래면 새 올리기 막기(데스크탑이 알려 줄 때만).
 *
 * 🔴 상품 문서 규칙(core/media/song-extras SONG_LOOP_MAX_BYTES = 8MB)은 산 사람 기기가 검사하는 서명 규칙이라 여기서 늘리지 않는다 —
 *    반복 영상의 실제 한도는 둘 중 작은 값(8MB)이다. 늘리려면 산 사람 앱부터 판올림해야 한다.
 */
import { SONG_LOOP_MAX_BYTES } from '../media/song-extras';
import { extOf, sniff } from './limits';

const MB = 1024 * 1024, GB = 1024 * MB;
export const UPLOAD_LIMITS = Object.freeze({
  songBytes: 25 * MB, losslessBytes: 80 * MB,
  previewSeconds: 30, previewKbps: 128, previewBytes: 1 * MB,
  coverBytes: 1 * MB, coverEdgePx: 1200, thumbBytes: 100 * 1024,
  loopBytes: Math.min(15 * MB, SONG_LOOP_MAX_BYTES), loopSeconds: 10, loopHeightPx: 720,
  artBytes: 25 * MB,
  fileBytes: 200 * MB,
  deskQuotaBytes: 20 * GB, deskWarnRatio: 0.8, deskMinFreeBytes: 10 * GB,
});

/** 곡 판매 파일 확인. 문제 없으면 null. 넘으면 막고 까닭 한 줄(음질을 몰래 낮추지 않는다). */
export function songUploadProblem(name: string, bytes: number): string | null {
  const lossless = /\.(wav|flac|aiff?)$/i.test(String(name ?? ''));
  if (lossless) return bytes <= UPLOAD_LIMITS.losslessBytes ? null : 'WAV·FLAC 곡은 80MB 까지 올릴 수 있어요. mp3(320kbps)나 m4a 로 바꿔서 다시 주세요.';
  return bytes <= UPLOAD_LIMITS.songBytes ? null : '곡 파일은 25MB 까지 올릴 수 있어요. 조금 낮은 음질의 mp3·m4a 로 다시 주세요.';
}
export function coverUploadProblem(bytes: number): string | null {
  return bytes <= UPLOAD_LIMITS.coverBytes ? null : '표지 사진이 1MB를 넘어 빼고 올려요. 1200px 정도로 줄이면 함께 올라가요.';
}
export function loopUploadProblem(bytes: number): string | null {
  return bytes <= UPLOAD_LIMITS.loopBytes ? null : `표지 영상이 ${Math.round(UPLOAD_LIMITS.loopBytes / MB)}MB를 넘어 빼고 올려요.`;
}

/** 데스크탑이 알려 준 나눔 자리 상태 → 막기·알림. 모르면(null) 막지 않는다. */
export function deskSpaceState(p: { usedBytes: number | null; quotaBytes?: number | null; freeBytes: number | null }): 'ok' | 'warn' | 'full' | 'unknown' {
  if (p.freeBytes !== null && p.freeBytes < UPLOAD_LIMITS.deskMinFreeBytes) return 'full';
  if (p.usedBytes === null) return p.freeBytes === null ? 'unknown' : 'ok';
  const quota = p.quotaBytes ?? UPLOAD_LIMITS.deskQuotaBytes;
  if (p.usedBytes >= quota) return 'full';
  return p.usedBytes >= quota * UPLOAD_LIMITS.deskWarnRatio ? 'warn' : 'ok';
}

/* ── 파일 머리(매직 바이트) 확인 — 확장자와 실제 내용이 다르면 막는다(core/creator/limits sniff 를 그대로 쓴다). ── */
const MAGIC_OK: Readonly<Record<string, readonly string[]>> = Object.freeze({
  mp3: ['mp3'], m4a: ['m4a'], wav: ['wav'], flac: ['flac'], ogg: ['ogg'], opus: ['ogg'],
  jpg: ['jpg'], jpeg: ['jpg'], png: ['png'], webp: ['webp'], mp4: ['m4a'],
});
const isWebm = (b: Uint8Array) => b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
/** 확장자와 파일 머리가 맞으면 null. 실행 파일·다른 종류면 까닭 한 줄. 글자 파일(.lrc·.txt)은 보지 않는다. */
export function magicProblem(name: string, bytes: Uint8Array): string | null {
  const ext = extOf(String(name ?? ''));
  if (ext === 'lrc' || ext === 'txt') return null;
  if (ext === 'webm') return isWebm(bytes) ? null : '파일 이름(확장자)과 실제 내용이 달라요.';
  const got = sniff(bytes);
  if (got === 'executable') return '프로그램(실행 파일)을 이름만 바꿔 올리려 해요.';
  return got && (MAGIC_OK[ext] ?? []).includes(got) ? null : '파일 이름(확장자)과 실제 내용이 달라요.';
}
