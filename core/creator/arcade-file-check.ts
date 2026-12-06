/*
 * 12-07 P5 — 오락실 게임 파일 종류 울타리(공유 사이트가 내주는 길 · 데스크탑 「게임 올리기」 검사가 같은 규칙).
 * 데스크탑은 이 파일을 바이트 그대로 복사한다(vendor-sha256.json).
 *
 *  · 종류(확장자)는 아래 표에 있는 것만 — 사이트(release-site/og/g-page.mjs GAME_FILE_TYPES)가 내주는 것과 같다.
 *  · 머리 바이트(magic)가 그 종류와 맞아야 한다 — 「.png 인데 속은 HTML/스크립트」 같은 위장을 막는다.
 *    글 종류(html·js·css·json·svg)는 NUL 바이트가 없어야 하고(바이너리 위장), svg 는 <svg 가 있어야 한다.
 *  · 파일 하나 크기 상한 = 사이트 함수 응답 한도 안(GAME_FILE_MAX 4MB).
 * 순수 함수 — 네트워크·파일·DOM 없음.
 */
export const ARCADE_FILE_MAX = 4 * 1024 * 1024;
// mp4·webm = 「라비가 다 해 줄게요」가 떠 두는 미리보기 영상(preview.mp4/webm — 데스크탑 arcade-maker-rules.ts). 게임 문서 CSP 는 media-src 가 없어 게임 안에서는 못 튼다.
export const ARCADE_FILE_EXTS = ['html', 'htm', 'js', 'mjs', 'css', 'json', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'mp3', 'ogg', 'wav', 'woff2', 'wasm', 'mp4', 'webm'] as const;
export type ArcadeFileExt = typeof ARCADE_FILE_EXTS[number];
const TEXT = new Set<string>(['html', 'htm', 'js', 'mjs', 'css', 'json', 'svg']);
/** 머리 검사에 필요한 앞 바이트 수(데스크탑 러스트가 이만큼 읽어 넘긴다). 글 종류의 NUL 검사도 이 범위 + 넘긴 전체. */
export const ARCADE_HEAD_BYTES = 64;

export const extOf = (path: string): string => { const i = path.lastIndexOf('.'); return i < 0 || i < path.lastIndexOf('/') ? '' : path.slice(i + 1).toLowerCase(); };
export const arcadeFileTypeOk = (path: string): boolean => (ARCADE_FILE_EXTS as readonly string[]).includes(extOf(path));

const starts = (b: Uint8Array, sig: readonly number[], at = 0) => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
const ascii = (s: string) => Array.from(s, c => c.charCodeAt(0));
const textHas = (b: Uint8Array, needle: string) => { const n = ascii(needle); outer: for (let i = 0; i + n.length <= b.length; i++) { for (let j = 0; j < n.length; j++) { const c = b[i + j]; if ((c >= 65 && c <= 90 ? c + 32 : c) !== n[j]) continue outer; } return true; } return false; };

/**
 * 머리 바이트가 그 확장자와 맞나. bytes = 파일 전체(사이트) 또는 앞 ARCADE_HEAD_BYTES 바이트 이상(데스크탑 미리 검사).
 * 맞으면 null, 아니면 이유 코드.
 */
export function arcadeMagicProblem(path: string, bytes: Uint8Array): 'type' | 'empty' | 'magic' | 'binary-text' | null {
  const ext = extOf(path);
  if (!arcadeFileTypeOk(path)) return 'type';
  if (!bytes.length) return TEXT.has(ext) ? null : 'empty';
  if (TEXT.has(ext)) {
    if (bytes.includes(0)) return 'binary-text';
    if (ext === 'svg' && !textHas(bytes.subarray(0, 4096), '<svg')) return 'magic';
    return null;
  }
  const ok = (() => {
    switch (ext as ArcadeFileExt) {
      case 'png': return starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      case 'jpg': case 'jpeg': return starts(bytes, [0xff, 0xd8, 0xff]);
      case 'gif': return starts(bytes, ascii('GIF87a')) || starts(bytes, ascii('GIF89a'));
      case 'webp': return starts(bytes, ascii('RIFF')) && starts(bytes, ascii('WEBP'), 8);
      case 'wav': return starts(bytes, ascii('RIFF')) && starts(bytes, ascii('WAVE'), 8);
      case 'ogg': return starts(bytes, ascii('OggS'));
      case 'mp3': return starts(bytes, ascii('ID3')) || (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
      case 'woff2': return starts(bytes, ascii('wOF2'));
      case 'wasm': return starts(bytes, [0x00, 0x61, 0x73, 0x6d]);
      case 'mp4': return starts(bytes, ascii('ftyp'), 4);
      case 'webm': return starts(bytes, [0x1a, 0x45, 0xdf, 0xa3]);
      default: return false;
    }
  })();
  return ok ? null : 'magic';
}

/** 사람에게 보일 한 줄(데스크탑 올리기 화면). */
export function arcadeFileProblemText(code: 'type' | 'empty' | 'magic' | 'binary-text', path: string): string {
  if (code === 'type') return `이 종류의 파일은 공유 사이트가 내주지 않아요(${ARCADE_FILE_EXTS.join('·')}만): ${path}`;
  if (code === 'empty') return `빈 파일이에요: ${path}`;
  if (code === 'binary-text') return `글 파일인데 속에 바이너리가 섞여 있어요: ${path}`;
  return `파일 이름(확장자)과 속 내용이 달라요: ${path}`;
}
