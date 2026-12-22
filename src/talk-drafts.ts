// 이야기 입력칸(#tk-text)은 공개 방·광장·암호 쪽지가 하나를 같이 쓴다. 쓰다 만 글은 대화마다 따로 둔다.
// 🔴 2026-12-22 — 쪽지에 쓰다 만 글이 공개 방을 열어도 칸에 남아, 엔터 한 번에 그대로 공개됐다.
// 초안은 메모리에만 둔다(암호 쪽지에 쓰려던 말을 디스크에 남기지 않는다).
const drafts = new Map<string, string>();
// 「나만·친구만」으로 고른 것도 글과 함께 둔다. 글만 되살아나면 엔터 한 번에 「모두」로 공개된다.
const targets = new Map<string, string>();
let audience: { get: () => string; set: (a: string) => void } = { get: () => "", set: () => {} };
export function bindDraftAudience(a: typeof audience) { audience = a; }
let at = "room:"; // 처음 여는 곳 = 광장(tkRoom === "")
let onLeave: () => void = () => {};

export const roomDraft = (id: string) => `room:${id}`;
export const dmDraft = (key: string) => `dm:${key}`;
/** 지금 입력칸이 어느 대화의 것인가. */
export const draftAt = () => at;
/** 대화를 옮길 때 같이 치울 것(골라 둔 사진·답장 표시)을 main 이 넘긴다. */
export function onDraftLeave(f: () => void) { onLeave = f; }

const box = () => document.getElementById("tk-text") as HTMLTextAreaElement | null;
function put(text: string) {
  const ta = box();
  if (!ta) return;
  ta.value = text;
  ta.dispatchEvent(new Event("input")); // 높이·라비 단추가 새 글에 맞춰진다
}

/** 입력칸을 이 대화 것으로 바꾼다. 떠나는 대화의 글은 두었다가 돌아오면 다시 채운다. */
export function switchDraft(key: string) {
  if (key === at) return;
  const left = box()?.value ?? "";
  if (left.trim()) { drafts.set(at, left); targets.set(at, audience.get()); } else { drafts.delete(at); targets.delete(at); }
  at = key;
  onLeave();
  put(drafts.get(key) ?? "");
  audience.set(targets.get(key) ?? "all");
  drafts.delete(key); targets.delete(key);
}

/** 보낸 글을 지운다. 보내는 사이 다른 대화로 옮겼으면 그 대화의 칸은 건드리지 않는다. */
export function clearDraft(key: string) {
  if (key === at) put(""); else { drafts.delete(key); targets.delete(key); }
}
