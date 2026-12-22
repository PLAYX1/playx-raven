/** 놓은 곡의 제목 제안(12-22): 파일 안 제목 꼬리표(MP3 ID3v2.3/2.4 TIT2 · FLAC TITLE) → 정리한 파일 이름.
 *  제안일 뿐이다 — 제목 칸은 사람이 언제든 고친다. 읽다가 이상하면 파일 이름으로 간다. */
const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
const be = (b: Uint8Array, o: number, n = 4) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + (b[o + i] ?? 0); return v; };
const le = (b: Uint8Array, o: number) => (b[o] ?? 0) + (b[o + 1] ?? 0) * 256 + (b[o + 2] ?? 0) * 65536 + (b[o + 3] ?? 0) * 16777216;
const synch = (b: Uint8Array, o: number) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];

/** 글자가 깨졌거나(�·제어문자) 빈 제목은 버린다. 옛 한국 파일의 EUC-KR 꼬리표가 라틴 글자로 읽힌 것도 버린다. */
function sane(text: string | null): string | null {
  const s = (text ?? "").split("\0")[0].normalize("NFC").replace(/\s+/g, " ").trim();
  return !s || /[\u0000-\u001f\u007f-\u009f\ufffd]/.test(s) || /[\u00a1-\u00ff]{3,}/.test(s) || /^(?:track|트랙|untitled|제목\s*없음)\s*\d*$/i.test(s) ? null : s;
}
function id3Title(b: Uint8Array): string | null {
  if (ascii(b, 0, 3) !== "ID3" || b[3] < 3 || b[3] > 4 || b[5] & 0x80) return null;
  const end = Math.min(b.length, 10 + synch(b, 6));
  let o = 10; if (b[5] & 0x40) o += b[3] === 4 ? synch(b, 10) : be(b, 10) + 4;
  while (o + 10 < end && b[o]) {
    const n = b[3] === 4 ? synch(b, o + 4) : be(b, o + 4);
    if (n <= 0 || o + 10 + n > end) return null;
    if (ascii(b, o, 4) === "TIT2" && !(b[o + 9] & 0x0f)) {
      const f = b.subarray(o + 10, o + 10 + n), enc = f[0], body = f.subarray(1);
      if (enc === 3) return new TextDecoder("utf-8").decode(body);
      if (enc === 2) return new TextDecoder("utf-16be").decode(body);
      if (enc === 1) return new TextDecoder(body[0] === 0xfe && body[1] === 0xff ? "utf-16be" : "utf-16le").decode(body);
      return new TextDecoder("latin1").decode(body);
    }
    o += 10 + n;
  }
  return null;
}
function flacTitle(b: Uint8Array): string | null {
  if (ascii(b, 0, 4) !== "fLaC") return null;
  for (let o = 4; o + 4 < b.length;) {
    const last = b[o] & 0x80, type = b[o] & 0x7f, n = be(b, o + 1, 3); o += 4;
    if (type === 4) {
      const end = Math.min(b.length, o + n); let p = o + 4 + le(b, o);
      for (let i = le(b, p), at = p + 4; i > 0 && at + 4 <= end && i < 1000; i--) {
        const len = le(b, at); at += 4; if (at + len > end) return null;
        const line = new TextDecoder().decode(b.subarray(at, at + len)); at += len;
        if (/^title=/i.test(line)) return line.slice(6);
      }
      return null;
    }
    if (last) return null;
    o += n;
  }
  return null;
}
/** 「01 - PLAY X - 밤하늘_final.mp3」 → 「밤하늘」. 곡 번호가 붙은 이름에서만 가수 칸을 뺀다(「99 Problems」는 그대로). */
export function titleFromName(name: string): string {
  const plain = name.replace(/\.[^.]+$/, "").replace(/_+/g, " ").replace(/\s+/g, " ").trim();
  const numbered = /^\d{1,2}\s*[-.]\s*(?=\D)/.exec(plain);
  let s = numbered ? plain.slice(numbered[0].length) : plain;
  if (numbered) s = s.split(/\s+-\s+/).pop() ?? s;
  s = s.replace(/[\s-]+(?:final|master|mastered|mixdown)$/i, "").trim();
  return s || plain;
}
export function songTitle(name: string, bytes: Uint8Array): string {
  let inside: string | null = null;
  try { inside = sane(id3Title(bytes) ?? flacTitle(bytes)); } catch { /* 파일 이름으로 */ }
  return inside ?? titleFromName(name);
}
