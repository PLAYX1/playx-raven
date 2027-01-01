/** 대화 속 사진·공감(01-01). 사진 주소와 열쇠는 이쪽에 없다 — 쪽지 번호로 러스트에 부르고 그림만 받는다. */
import { openOverlay } from "./talk-overlay";

export const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;
export type Reaction = { id: string; from: string; target: string; emoji: string; at: number };
export type Tally = { emoji: string; count: number; mine: boolean };

/** 글별 공감 — 한 사람은 한 글에 마지막 하나만(폰 tallyReactions 와 같은 규칙). */
export function tally(list: readonly Reaction[], me: string): Map<string, Tally[]> {
  const last = new Map<string, Reaction>();
  for (const r of list) {
    const k = `${r.target}:${r.from}`, was = last.get(k);
    if (!was || r.at > was.at || (r.at === was.at && r.id > was.id)) last.set(k, r);
  }
  const out = new Map<string, Tally[]>();
  for (const r of last.values()) {
    const rows = out.get(r.target) ?? [];
    let c = rows.find((x) => x.emoji === r.emoji);
    if (!c) rows.push(c = { emoji: r.emoji, count: 0, mine: false });
    c.count++;
    if (r.from === me) c.mine = true;
    out.set(r.target, rows);
  }
  const order = (e: string) => REACTIONS.indexOf(e as typeof REACTIONS[number]);
  for (const rows of out.values()) rows.sort((a, b) => b.count - a.count || order(a.emoji) - order(b.emoji));
  return out;
}

export type Ready = { bytes: Uint8Array; url: string; width: number; height: number };
const EDGE = 1600, PNG_MAX = 2 * 1024 * 1024;
const sizeOf = (url: string) => new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error("JPG·PNG·GIF·WebP 사진만 보낼 수 있어요.")); i.src = url; });
/** GIF 에서 그림과 반복 표시만 남긴다(적어 둔 글·앱 정보·끝에 붙은 것은 뗀다). 모양이 어긋나면 보내지 않는다. */
export function cleanGif(b: Uint8Array): Uint8Array {
  const bad = () => new Error("사진을 읽지 못했습니다.");
  const keep: Uint8Array[] = [];
  const table = (flag: number) => flag & 0x80 ? 3 * (2 << (flag & 7)) : 0;
  const blocks = (p: number) => { while (b[p]) p += b[p] + 1; if (p >= b.length) throw bad(); return p + 1; };
  let p = 13 + table(b[10]);
  keep.push(b.subarray(0, p));
  while (p < b.length && b[p] !== 0x3b) {
    const from = p;
    if (b[p] === 0x2c) { p = blocks(p + 10 + table(b[p + 9]) + 1); keep.push(b.subarray(from, p)); continue; }
    if (b[p] !== 0x21) throw bad();
    const kind = b[p + 1];
    p = blocks(p + 2);
    const loop = kind === 0xff && /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(String.fromCharCode(...b.subarray(from + 3, from + 14))) && p - from === 19;
    if (kind === 0xf9 && p - from === 8 || loop) keep.push(b.subarray(from, p));
  }
  const out = new Uint8Array(keep.reduce((n, x) => n + x.length, 1));
  let at = 0;
  for (const x of keep) { out.set(x, at); at += x.length; }
  out[at] = 0x3b;
  return out;
}
/**
 * 보내기 전에 줄인다(긴 쪽 1600). 다시 그리므로 사진에 붙은 **찍은 곳·기기 정보가 떨어진다.** 움직이는 그림(GIF)은 그림만 남기고 적힌 정보를 뗀다(cleanGif).
 */
export async function shrinkPhoto(src: Blob): Promise<Ready> {
  const head = new Uint8Array(await src.slice(0, 8).arrayBuffer());
  const gif = head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46, png = head[0] === 0x89 && head[1] === 0x50;
  const url = URL.createObjectURL(gif ? src.slice(0, src.size, "image/gif") : src);
  try {
    const img = await sizeOf(url), w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) throw new Error("JPG·PNG·GIF·WebP 사진만 보낼 수 있어요.");
    if (gif) { const bytes = cleanGif(new Uint8Array(await src.arrayBuffer())); return { bytes, url: URL.createObjectURL(new Blob([bytes as BlobPart], { type: "image/gif" })), width: w, height: h }; }
    const k = Math.min(1, EDGE / Math.max(w, h)), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    const g = c.getContext("2d")!;
    const draw = (type: string, q?: number) => new Promise<Blob | null>((ok) => c.toBlob(ok, type, q));
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, c.width, c.height);
    let out = png ? await draw("image/png") : null;
    if (!out || out.size > PNG_MAX) {
      // 비치는 그림은 흰 바탕 위에(검게 나오지 않게).
      g.globalCompositeOperation = "destination-over"; g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      out = await draw("image/jpeg", 0.86);
    }
    if (!out) throw new Error("사진을 읽지 못했습니다.");
    return { bytes: new Uint8Array(await out.arrayBuffer()), url: URL.createObjectURL(out), width: c.width, height: c.height };
  } finally { URL.revokeObjectURL(url); }
}

/** 푼 사진(이 창이 켜져 있는 동안 · 최근 60장). 값이 "" 이면 못 연 것. */
const shown = new Map<string, string>(), loading = new Set<string>();
export const photoUrl = (id: string): string | undefined => shown.get(id);
export function keepPhoto(id: string, url: string) {
  const old = shown.get(id);
  if (old && old !== url) URL.revokeObjectURL(old);
  shown.delete(id); shown.set(id, url);
  for (const k of shown.keys()) { if (shown.size <= 60) break; const u = shown.get(k); if (u) URL.revokeObjectURL(u); shown.delete(k); }
}
export function movePhoto(from: string, to: string) { const u = shown.get(from); if (!u) return; shown.delete(from); keepPhoto(to, u); }
export const forgetPhoto = (id: string) => { shown.delete(id); };
/** data: 주소 → blob: 주소(다시 그릴 때마다 큰 글자를 옮기지 않게). */
function blobOf(data: string): string {
  const m = /^data:(image\/(?:jpeg|png|gif|webp));base64,(.+)$/.exec(data);
  if (!m) return "";
  const raw = atob(m[2]), b = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) b[i] = raw.charCodeAt(i);
  return URL.createObjectURL(new Blob([b], { type: m[1] }));
}
/** 사진 받기 — 한 번에 셋까지. 같은 사진을 다시 부르면 아무것도 하지 않는다(받은 뒤 done 은 **한 번만**). */
const waiting: (() => void)[] = [];
let busy = 0;
export function loadPhoto(invoke: <T>(c: string, a?: Record<string, unknown>) => Promise<T>, id: string, done: (id: string) => void) {
  if (loading.has(id)) return;
  loading.add(id);
  const run = async () => {
    let url = "";
    try { const d = await invoke<string | null>("talk_dm_photo", { id }); url = d ? blobOf(d) : ""; } catch { /* 아래 빈 값 */ }
    keepPhoto(id, url); loading.delete(id); busy--; waiting.shift()?.(); done(id);
  };
  const go = () => { busy++; void run(); };
  if (busy < 3) go(); else waiting.push(go);
}

/** 사진 크게 보기. */
export function zoomPhoto(url: string, label: string, closeLabel: string) {
  const el = document.createElement("div");
  el.className = "tkx-dim tkx-zoom"; el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-label", label);
  const img = new Image(); img.src = url; img.alt = label;
  const x = document.createElement("button"); x.type = "button"; x.className = "tkx-x"; x.textContent = closeLabel;
  el.append(img, x);
  const close = openOverlay(el);
  x.onclick = close; img.onclick = close;
  x.focus();
}
