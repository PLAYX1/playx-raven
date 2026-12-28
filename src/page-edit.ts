/**
 * 발행 마법사의 「직접 고치기」 — 미리보기의 글자를 눌러 바로 고친다.
 *
 * 🔴 예전에는 HTML 코드 칸이 열렸다. 레이븐볼트는 코드를 모르는 사람을 위한 앱이다(대표 12-29).
 *    그래서 코드는 화면에 내놓지 않는다. 고친 결과만 숨은 칸에 담아 그대로 굽는다.
 */

/** 아직 안 올린 표지의 자리. 끌어다 놓은 파일은 미리 볼 주소가 없어 이 그림을 대신 둔다. */
export const COVER_HOLD =
  "data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 10 10%27%3E%3Crect width=%2710%27 height=%2710%27 fill=%27%23808080%27 fill-opacity=%27.25%27/%3E%3C/svg%3E";

const IMG = /<img\b[^>]*>/gi;
const srcOf = (tag: string) => /\ssrc="([^"]*)"/i.exec(tag)?.[1] ?? "";
const withSrc = (tag: string, src: string) => tag.replace(/(\ssrc=")[^"]*(")/i, (_m, a: string, b: string) => a + src + b);
const waiting = (src: string) => src.startsWith("blob:") || src === COVER_HOLD;
const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** 발행할 때: 아직 안 올린 표지 자리를 진짜 주소로 바꾼다. 주소가 없으면 깨진 그림을 남기지 않고 뺀다. */
export function settleCover(html: string, url: string): string {
  return html.replace(IMG, (tag) => (waiting(srcOf(tag)) ? (url ? withSrc(tag, attr(url)) : "") : tag));
}

/** 글자를 고친 뒤에 표지를 새로 골랐을 때: 고친 글은 두고 표지만 바꾼다. */
export function swapCover(html: string, src: string): string {
  let done = false;
  const out = html.replace(IMG, (tag) => {
    if (done || !(waiting(srcOf(tag)) || /\sclass="cv"/i.test(tag))) return tag;
    done = true;
    return withSrc(tag, attr(src));
  });
  return done ? out : html.replace(/<main\b[^>]*>/i, (m) => `${m}\n<img class="cv" src="${attr(src)}" alt="">`);
}

/** 고친 글 속의 자산 이름 줄만 바꾼다(`name` 은 이미 안전하게 바꾼 글자). */
export const swapName = (html: string, name: string) => html.replace(/(<p class="as"[^>]*>)[\s\S]*?(<\/p>)/i, (_m, a: string, b: string) => a + name + b);

/** 고칠 수 있는 줄을 점선으로 보인다. 미리보기에만 붙고 구워지는 문서에는 안 들어간다. */
export const EDIT_CSS = "[contenteditable]{outline:1px dashed currentColor;outline-offset:4px;border-radius:4px;cursor:text}[contenteditable]:focus{outline-style:solid;outline-width:2px}";

/**
 * 미리보기 문서의 글자를 고칠 수 있게 연다. 고칠 때마다 완성된 문서를 건넨다.
 * 줄마다 따로 연다 — 통째로 열면 제목을 세 번 눌러 지울 때 아랫줄이 제목에 붙었다.
 * 자산 이름 줄(.as)은 장부에 새겨지는 진짜 이름이라 고치지 못한다.
 */
export function openTextEdit(frame: HTMLIFrameElement, changed: (html: string) => void): HTMLElement | null {
  const d = frame.contentDocument;
  if (!d?.body) return null;
  const lines: HTMLElement[] = [];
  for (const el of d.body.querySelectorAll<HTMLElement>("*")) {
    if (el.closest(".as,[contenteditable],style,svg")) continue;
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim())) continue;
    // 글자만 — 다른 곳에서 복사한 꾸밈·그림·코드가 딸려 들어오지 않는다.
    el.setAttribute("contenteditable", "plaintext-only");
    if (!el.isContentEditable) { el.removeAttribute("contenteditable"); continue; }
    el.setAttribute("spellcheck", "false");
    lines.push(el);
  }
  const save = () => {
    const copy = d.documentElement.cloneNode(true) as HTMLElement;
    for (const el of copy.querySelectorAll("[contenteditable]")) { el.removeAttribute("contenteditable"); el.removeAttribute("spellcheck"); }
    const head = copy.querySelector("title"), h1 = copy.querySelector("h1")?.textContent?.trim();
    if (head && h1) head.textContent = h1;
    changed("<!doctype html>" + copy.outerHTML);
  };
  for (const el of lines) {
    el.addEventListener("input", save);
    el.addEventListener("drop", (e) => e.preventDefault());
    el.addEventListener("click", (e) => { if (el.closest("a") || (e.target as Element | null)?.closest?.("a")) e.preventDefault(); });
  }
  return lines[0] ?? null;
}
