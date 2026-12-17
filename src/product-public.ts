/*
 * 사기 전에 누구나 보고 듣는 공개 파일 만들기(2026-12-17) — 표지·맛보기 그림과 30초 미리듣기. 전부 이 컴퓨터 안에서 만들고, 원본 파일은 건드리지 않는다.
 *   그림: 다시 그려서 위치 정보 같은 꼬리표를 없애고 긴 변 1600px · 1MiB 이하로(core publicFileProblem 이 마지막 확인).
 *   미리듣기: 고른 곳부터 최대 30초 · 모노 22.05kHz 16bit WAV · 앞뒤 0.4초 서서히. 곡이 1분보다 짧으면 절반까지만.
 *   안에 든 그림 찾기: MP3(ID3v2 APIC)·M4A(covr)·FLAC(PICTURE)의 앨범 그림, EPUB 표지. 못 찾으면 null — 제안일 뿐이라 판매자가 확인해야 쓴다.
 */
import { PRODUCT_IMAGE_MAX_BYTES, imageMimeOf, publicFileProblem } from "../core/media/product-media";
import { browserPhotoApi } from "./artist-photo";

export const PREVIEW_SECONDS = 30, PREVIEW_RATE = 22_050, PREVIEW_FADE = 0.4;
export const IMAGE_SIDE_MAX = 1600, SHOTS_MAX = 3;

/* ── 그림 ─────────────────────────────────────────────────────── */
export async function publicImage(raw: Blob): Promise<Uint8Array> {
  if (raw.size > 40 * 1024 * 1024) throw new Error("image-size");
  const head = new Uint8Array(await raw.slice(0, 64).arrayBuffer());
  if (!imageMimeOf(head) && !/^GIF8/.test(String.fromCharCode(...head.slice(0, 4)))) throw new Error("image-type");
  const api = browserPhotoApi(async () => ({})), file = new File([raw], "i", { type: raw.type });
  const d = await api.bitmap(file).catch(() => api.image(file, 8000));
  try {
    for (const [side, q] of [[IMAGE_SIDE_MAX, 0.86], [IMAGE_SIDE_MAX, 0.72], [1200, 0.74], [900, 0.7]] as const) {
      const k = Math.min(1, side / Math.max(d.width, d.height)), c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(d.width * k)); c.height = Math.max(1, Math.round(d.height * k));
      const g = c.getContext("2d"); if (!g) throw new Error("image");
      g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(d.source, 0, 0, c.width, c.height);
      const b = await new Promise<Blob | null>(r => c.toBlob(r, "image/jpeg", q));
      c.width = c.height = 1;
      if (!b || b.size > PRODUCT_IMAGE_MAX_BYTES) continue;
      const out = new Uint8Array(await b.arrayBuffer());
      if (!publicFileProblem("image", out)) return out;
    }
  } finally { d.dispose(); }
  throw new Error("image-size");
}

/* ── 미리듣기 ─────────────────────────────────────────────────── */
/** 이 길이의 곡에서 들려줄 초(정수). 0 = 너무 짧아 만들지 않는다. */
export const previewLength = (duration: number): number => (Number.isFinite(duration) && duration >= 2 ? Math.min(PREVIEW_SECONDS, Math.floor(duration / 2)) : 0);
/** 고를 수 있는 시작 지점의 끝. */
export const previewStartMax = (duration: number): number => Math.max(0, Math.floor(duration - previewLength(duration)));
/** 처음 제안하는 시작 = 곡의 3분의 1 지점(노래가 시작된 뒤). */
export const previewStartOf = (duration: number): number => Math.min(previewStartMax(duration), Math.floor(duration / 3));

export function wavOf(samples: Float32Array, rate: number): Uint8Array {
  const b = new Uint8Array(44 + samples.length * 2), v = new DataView(b.buffer), w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i); };
  w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
  return b;
}
export type PreviewCut = { bytes: Uint8Array; seconds: number; start: number };
/** 곡을 풀어 [start, start+초] 만 잘라 낸다. 푼 소리는 이 함수가 끝나면 남지 않는다. */
export async function cutPreview(song: Uint8Array | AudioBuffer, start: number): Promise<PreviewCut> {
  let src: AudioBuffer;
  if (song instanceof Uint8Array) { const ctx = new AudioContext(); try { src = await ctx.decodeAudioData(song.slice().buffer as ArrayBuffer); } finally { void ctx.close?.(); } } else src = song;
  const seconds = previewLength(src.duration);
  if (!seconds) throw new Error("preview-short");
  const at = Math.max(0, Math.min(previewStartMax(src.duration), Math.floor(start)));
  const off = new OfflineAudioContext(1, seconds * PREVIEW_RATE, PREVIEW_RATE), node = off.createBufferSource(), gain = off.createGain(), fade = Math.min(PREVIEW_FADE, seconds / 4);
  node.buffer = src; node.connect(gain).connect(off.destination);
  gain.gain.setValueAtTime(0, 0); gain.gain.linearRampToValueAtTime(1, fade); gain.gain.setValueAtTime(1, seconds - fade); gain.gain.linearRampToValueAtTime(0, seconds);
  node.start(0, at, seconds);
  const bytes = wavOf((await off.startRendering()).getChannelData(0), PREVIEW_RATE);
  if (publicFileProblem("preview", bytes)) throw new Error("preview-file");
  return { bytes, seconds, start: at };
}

/* ── 파일 안의 그림 ─────────────────────────────────────────────── */
const str = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
const be = (b: Uint8Array, o: number, n = 4) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + (b[o + i] ?? 0); return v; };
const le = (b: Uint8Array, o: number, n = 4) => { let v = 0; for (let i = n - 1; i >= 0; i--) v = v * 256 + (b[o + i] ?? 0); return v; };
const picture = (b: Uint8Array): Uint8Array | null => (b.length > 100 && imageMimeOf(b) ? b : null);

function id3(b: Uint8Array): Uint8Array | null {
  if (str(b, 0, 3) !== "ID3" || b[3] < 3 || b[3] > 4 || b[5] & 0x80) return null;              // 옛 v2.2·통째 unsync 는 건너뛴다
  const size = (b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9], end = Math.min(b.length, 10 + size);
  let o = 10; if (b[5] & 0x40) o += b[3] === 4 ? (b[10] << 21) | (b[11] << 14) | (b[12] << 7) | b[13] : be(b, 10) + 4;
  while (o + 10 < end && b[o]) {
    const n = b[3] === 4 ? (b[o + 4] << 21) | (b[o + 5] << 14) | (b[o + 6] << 7) | b[o + 7] : be(b, o + 4);
    if (n <= 0 || o + 10 + n > end) return null;
    if (str(b, o, 4) === "APIC" && !(b[o + 9] & 0x0f)) {
      const f = b.subarray(o + 10, o + 10 + n), wide = f[0] === 1 || f[0] === 2;
      let p = 1; while (p < f.length && f[p]) p++;                                             // mime
      p += 2;                                                                                  // 끝 0 + 그림 종류
      if (wide) { while (p + 1 < f.length && (f[p] || f[p + 1])) p += 2; p += 2; } else { while (p < f.length && f[p]) p++; p++; }
      return picture(f.slice(p));
    }
    o += 10 + n;
  }
  return null;
}
function flac(b: Uint8Array): Uint8Array | null {
  if (str(b, 0, 4) !== "fLaC") return null;
  for (let o = 4; o + 4 < b.length;) {
    const last = b[o] & 0x80, type = b[o] & 0x7f, n = be(b, o + 1, 3); o += 4;
    if (type === 6) { let p = o + 4; p += 4 + be(b, p); p += 4 + be(b, p); p += 16; const len = be(b, p); return p + 4 + len <= b.length ? picture(b.slice(p + 4, p + 4 + len)) : null; }
    if (last) return null;
    o += n;
  }
  return null;
}
function mp4(b: Uint8Array): Uint8Array | null {
  if (str(b, 4, 4) !== "ftyp") return null;
  const walk = (from: number, to: number, path: readonly string[]): Uint8Array | null => {
    for (let o = from; o + 8 <= to;) {
      let n = be(b, o); const t = str(b, o + 4, 4); let h = 8;
      if (n === 1) { n = be(b, o + 8, 8); h = 16; } else if (n === 0) n = to - o;
      if (n < h || o + n > to) return null;
      if (t === path[0]) return path.length === 1 ? picture(b.slice(o + h + 8, o + n)) : walk(o + h + (t === "meta" ? 4 : 0), o + n, path.slice(1));
      o += n;
    }
    return null;
  };
  return walk(0, b.length, ["moov", "udta", "meta", "ilst", "covr", "data"]);
}

/** ZIP 안의 한 파일(저장·deflate 만 · 8MB 까지). */
async function zipEntry(b: Uint8Array, files: Map<string, number>, name: string): Promise<Uint8Array | null> {
  const c = files.get(name); if (c === undefined) return null;
  const method = le(b, c + 10, 2), size = le(b, c + 20), full = le(b, c + 24), at = le(b, c + 42);
  if (full > 8 * 1024 * 1024 || le(b, at) !== 0x04034b50) return null;
  const from = at + 30 + le(b, at + 26, 2) + le(b, at + 28, 2), raw = b.slice(from, from + size);
  if (method === 0) return raw;
  if (method !== 8 || typeof DecompressionStream !== "function") return null;
  const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader(), parts: Uint8Array[] = []; let n = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; n += value.length; if (n > 8 * 1024 * 1024) { void reader.cancel(); return null; } parts.push(value); }
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
async function epub(b: Uint8Array): Promise<Uint8Array | null> {
  let e = b.length - 22; const low = Math.max(0, b.length - 70_000);
  while (e >= low && le(b, e) !== 0x06054b50) e--;
  if (e < low) return null;
  const files = new Map<string, number>(), text = new TextDecoder();
  for (let o = le(b, e + 16), i = le(b, e + 10, 2); i > 0 && o + 46 <= b.length && le(b, o) === 0x02014b50; i--) { const n = le(b, o + 28, 2); files.set(text.decode(b.subarray(o + 46, o + 46 + n)), o); o += 46 + n + le(b, o + 30, 2) + le(b, o + 32, 2); }
  const xml = async (name: string) => { const x = await zipEntry(b, files, name); return x ? new DOMParser().parseFromString(text.decode(x), "application/xml") : null; };
  const opf = (await xml("META-INF/container.xml"))?.querySelector("rootfile")?.getAttribute("full-path"); if (!opf) return null;
  const doc = await xml(opf); if (!doc) return null;
  const items = [...doc.getElementsByTagNameNS("*", "item")], id = [...doc.getElementsByTagNameNS("*", "meta")].find(m => m.getAttribute("name") === "cover")?.getAttribute("content");
  const it = items.find(i => /(^|\s)cover-image(\s|$)/.test(i.getAttribute("properties") ?? "")) ?? items.find(i => !!id && i.getAttribute("id") === id);
  const href = it?.getAttribute("href"); if (!href) return null;
  const path = new URL(href, `https://e/${opf}`).pathname.slice(1);
  const out = await zipEntry(b, files, decodeURIComponent(path)) ?? await zipEntry(b, files, path);
  return out && picture(out);
}
/** 파일 안에 든 표지(그대로의 바이트 — 쓰기 전에 publicImage 로 다시 그린다). */
export async function coverInside(name: string, b: Uint8Array): Promise<Uint8Array | null> {
  try { return /\.epub$/i.test(name) ? await epub(b) : id3(b) ?? flac(b) ?? mp4(b); } catch { return null; }
}
