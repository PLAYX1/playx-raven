import { UPLOAD_LIMITS } from './upload-limits';
import { MIME_BY_EXT, extOf, sniff } from './limits';
import { PRODUCT_LOCK_KINDS } from './product-lock-shape';

/*
 * 책·디지털 파일을 곡과 같은 길(RV-LOCK v1 · 상품 문서 lock 칸)로 팔 때의 파일 규칙. (12-17 「책도 파일도 노래처럼 실제로 팔리게」)
 * 새 암호도 새 문서 칸도 없다 — 잠금·서명·열람 허가는 product-lock.ts 그대로이고, 여기서는 「어떤 파일을 받나」만 정한다.
 *
 *  · 형식은 잠금 칸의 경로(file.pdf)로 알린다. lock.files[].format 은 소리 형식 열거라(download-terms.ts SONG_FORMATS) 새 값을 넣으면 옛 앱이 문서를 거절한다 — 넣지 않는다.
 *  · 올릴 때: 확장자 표 + 파일 머리(limits.ts sniff) + zip·epub 안의 실행 파일 이름. 받을 때: 같은 확인을 다시 하고, 안 맞으면 화면에 그리지 않고 저장만 하게 한다(safeReceivedFile).
 *  · 이 검사는 실수와 뻔한 위장을 거르는 것이지 악성 코드를 찾아내는 장치가 아니다(압축 안의 압축·암호 걸린 문서는 들여다보지 못한다).
 */

/** 파일이 있어야만 팔 수 있는 종류 가운데 곡이 아닌 것. */
export const FILE_PRODUCT_KINDS = ['book', 'digital'] as const;
export type FileProductKind = typeof FILE_PRODUCT_KINDS[number];
export const isFileProductKind = (k: unknown): k is FileProductKind => typeof k === 'string' && (FILE_PRODUCT_KINDS as readonly string[]).includes(k);

/** 확장자 → 실제 내용(sniff 값). 이 표에 없는 확장자는 팔 수 없다(html·svg·js·exe·apk … 는 없다). */
const SNIFF_OF: Readonly<Record<string, string>> = Object.freeze({
  pdf: 'pdf', epub: 'epub', zip: 'zip', png: 'png', jpg: 'jpg', jpeg: 'jpg', webp: 'webp', gif: 'gif',
  mp4: 'm4a', mp3: 'mp3', m4a: 'm4a', wav: 'wav', flac: 'flac', ogg: 'ogg', opus: 'ogg',
});
export const FILE_PRODUCT_EXT: Readonly<Record<FileProductKind, readonly string[]>> = Object.freeze({
  book: Object.freeze(['pdf', 'epub']), digital: Object.freeze(Object.keys(SNIFF_OF)),
});
/**
 * 파일 하나의 상한 = 80MB. fileBytes(200MB)보다 작은 쪽이 실제 병목이다: 판매자 데스크탑 보관 자리가 잠긴 80MB 까지만 받고(song_store.rs MAX_SONG_CIPHER
 * = losslessBytes 와 같은 값), 폰은 평문·암호문을 함께 메모리에 올린다. 늘리려면 데스크탑부터 늘려야 한다.
 */
export const FILE_PRODUCT_MAX_BYTES = Math.min(UPLOAD_LIMITS.fileBytes, UPLOAD_LIMITS.losslessBytes);

/** 화면 안에서 열어도 되는 종류(PDF 는 그림으로만 그린다 · 사진 · 소리 · 영상). 나머지(epub·zip·모르는 것)는 저장만. */
const VIEWABLE = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus']);
export const fileProductViewable = (ext: string): boolean => VIEWABLE.has(ext);
export const fileProductMime = (ext: string): string => (ext === 'zip' ? 'application/zip' : ext === 'mp4' ? 'video/mp4' : SNIFF_OF[ext] ? MIME_BY_EXT[ext] : 'application/octet-stream');

/** 압축 안에 있으면 팔지 않는 실행 파일·설치 파일 이름. */
const RUNS = /(?:\.(?:exe|msi|msix|bat|cmd|com|scr|pif|cpl|ps1|vbs|vbe|wsf|hta|jar|apk|apks|xapk|aab|ipa|dmg|pkg|deb|rpm|appimage|sh|command|dll|so|dylib|lnk|url|reg|jse|iso|dex)|\.app\/.*)$/i;
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
/**
 * zip 중앙 목록의 이름만 읽는다(풀지 않는다). 깨졌거나 zip64 면 null.
 * 12-17 2차: 목록을 믿지 않고 실제 항목의 머리와 맞춘다 — 이름·암호 표시가 다르거나, 항목끼리 겹치거나, 사이에 목록에 없는 항목이 숨어 있으면 null(푸는 프로그램마다 다른 것이 나오는 파일).
 */
export function zipListing(b: Uint8Array): { name: string; encrypted: boolean; /** 풀었을 때의 크기(중앙 목록에 적힌 값). */ size: number }[] | null {
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (u32(b, i) === 0x06054b50 && i + 22 + u16(b, i + 20) === b.length) { end = i; break; }
  if (end < 0) return null;
  const count = u16(b, end + 10), size = u32(b, end + 12), start = u32(b, end + 16);
  if (count === 0xffff || start === 0xffffffff || start + size > end) return null;
  const out: { name: string; encrypted: boolean; size: number }[] = [], text = new TextDecoder(), spans: [number, number][] = [];
  for (let i = 0, p = start; i < count; i++) {
    if (p + 46 > b.length || u32(b, p) !== 0x02014b50) return null;
    const n = u16(b, p + 28);
    if (p + 46 + n > b.length) return null;
    const at = u32(b, p + 42), packed = u32(b, p + 20), flags = u16(b, p + 8), method = u16(b, p + 10);
    if (at + 30 + n > start || u32(b, at) !== 0x04034b50 || u16(b, at + 26) !== n || u16(b, at + 8) !== method || ((u16(b, at + 6) ^ flags) & 1) !== 0) return null;
    for (let j = 0; j < n; j++) if (b[p + 46 + j] !== b[at + 30 + j]) return null;
    const body = at + 30 + n + u16(b, at + 28);
    if (body + packed > start || (method === 0 && !(flags & 1) && packed !== u32(b, p + 24))) return null;
    spans.push([at, body + packed]);
    out.push({ name: text.decode(b.subarray(p + 46, p + 46 + n)).replace(/\\/g, '/'), encrypted: (u16(b, p + 8) & 1) === 1, size: u32(b, p + 24) });
    p += 46 + n + u16(b, p + 30) + u16(b, p + 32);
  }
  spans.sort((x, y) => x[0] - y[0]);
  let last = 0;
  for (const [from, to] of [...spans, [start, start]]) {
    if (from < last) return null;
    for (let i = last; i + 4 <= from; i++) if (u32(b, i) === 0x04034b50) return null;
    last = to;
  }
  return out;
}

/** 풀린 크기 합 상한(잠긴 파일 상한의 10배) · 안에 든 파일 수 상한 — 넘으면 푸는 순간 저장 공간을 다 쓰는 압축 폭탄으로 본다. */
export const ZIP_UNPACKED_MAX_BYTES = 800 * 1024 * 1024, ZIP_FILES_MAX = 20_000;
export type ZipProblem = 'broken' | 'encrypted' | 'program' | 'too-big';
/** 압축 안 확인(풀지 않고 목록만) — 올릴 때와 받은 뒤가 같은 규칙. 문제 없으면 null. */
export function zipProblem(bytes: Uint8Array): ZipProblem | null {
  const list = zipListing(bytes);
  if (!list || !list.length) return 'broken';
  if (list.some(x => x.encrypted)) return 'encrypted';
  if (list.some(x => RUNS.test(x.name.replace(/[\s.]+$/, '')))) return 'program';
  return list.length > ZIP_FILES_MAX || list.some(x => x.size === 0xffffffff) || list.reduce((n, x) => n + x.size, 0) > ZIP_UNPACKED_MAX_BYTES ? 'too-big' : null;
}
const ZIP_SAY: Record<ZipProblem, string> = { broken: '압축 파일이 깨졌거나 읽을 수 없는 모양이에요.', encrypted: '암호가 걸린 압축 파일은 받지 않아요.', program: '압축 파일 안에 프로그램(실행 파일)이 있어요. 빼고 다시 올려 주세요.', 'too-big': '압축을 풀면 너무 커요. 800MB 까지만 올릴 수 있어요.' };

/** 팔 파일 확인 — 문제 없으면 null, 있으면 쉬운 한국어 한 줄. 잠그기 전에 부른다. */
export function fileProductProblem(kind: FileProductKind, name: string, bytes: Uint8Array): string | null {
  const ext = extOf(String(name ?? ''));
  if (!(bytes instanceof Uint8Array) || bytes.length < 1) return '빈 파일이에요. 다른 파일을 골라 주세요.';
  const got = sniff(bytes);
  if (got === 'executable') return '프로그램(실행 파일)은 올릴 수 없어요.';
  if (!FILE_PRODUCT_EXT[kind].includes(ext)) return kind === 'book' ? '책은 PDF·EPUB 파일만 올릴 수 있어요.' : 'PDF·EPUB·ZIP·사진·소리·영상(MP4) 파일만 올릴 수 있어요.';
  if (bytes.length > FILE_PRODUCT_MAX_BYTES) return '파일은 80MB 까지 올릴 수 있어요.';
  if (got !== SNIFF_OF[ext]) return '파일 이름(확장자)과 실제 내용이 달라요.';
  if (ext === 'zip' || ext === 'epub') {
    const bad = zipProblem(bytes);
    if (bad) return ZIP_SAY[bad];
  }
  return null;
}

/** 잠금 칸 안의 경로(파일 이름은 공개되므로 확장자만 남긴다). */
export const fileProductPath = (name: string): string => `file.${extOf(String(name ?? '')) || 'bin'}`;
/**
 * 산 사람 쪽: 서명된 경로와 실제 내용을 다시 맞춘다. 표에 있고 머리도 맞을 때만 그 형식으로, 아니면 bin(=저장만 · 앱이 그리지 않는다).
 * zip·epub 은 안의 목록까지 올릴 때와 같은 규칙으로 본다 — 프로그램이 들었거나 암호·깨짐·풀면 너무 크면 열리는 확장자를 주지 않는다(bin).
 * 판매자가 직접 서명한 문서가 file.html 이나 위장 파일을 싣고 있어도 앱 안에서 실행·렌더되지 않는다.
 */
export function safeReceivedFile(path: string, bytes: Uint8Array): { ext: string; mime: string } {
  const ext = extOf(String(path ?? ''));
  return SNIFF_OF[ext] && sniff(bytes) === SNIFF_OF[ext] && !((ext === 'zip' || ext === 'epub') && zipProblem(bytes)) ? { ext, mime: fileProductMime(ext) } : { ext: 'bin', mime: 'application/octet-stream' };
}

/** 파일로 파는 종류(음악·책·디지털)인데 잠긴 파일이 문서에 없다 = 산 사람이 받을 것이 없다. 결제 전에 막는다. */
export const productFileMissing = (doc: { kind?: unknown; lock?: unknown } | null | undefined): boolean =>
  !!doc && typeof doc.kind === 'string' && PRODUCT_LOCK_KINDS.includes(doc.kind) && !doc.lock;
