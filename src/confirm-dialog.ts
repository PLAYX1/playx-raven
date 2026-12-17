/*
 * 가운데 확인 창 하나 — 돈이 나가거나 공개되는 일을 누르기 직전에 쓴다(장터 구매 · 장터 목록에서 내리기).
 *   Esc · 바깥 누름 · 「그만두기」 = 취소. 초점은 창 안에서만 돌고, 닫으면 누른 단추로 돌아간다. 보내는 중(busy)에는 닫히지 않는다.
 * 네이티브 <dialog> 를 쓰지 않는 이유: 맨 위 층(top layer)에 떠서 앱 잠금 화면과 지갑 암호 창(#askwrap)을 덮는다. 여기 창은 늘 그 둘 아래다.
 */
import "./confirm-dialog.css";

export type ConfirmDialog = { box: HTMLElement; /** 보내는 중 — 닫기를 막는다. */ busy(on: boolean): void; close(): void; readonly open: boolean };
const above = () => document.getElementById("askwrap")?.classList.contains("on") || document.documentElement.hasAttribute("data-app-locked");

export function openConfirm(o: { title: string; /** 닫혔을 때(취소든 끝이든) 한 번. */ onClose?: () => void; /** 닫은 뒤 초점이 돌아갈 곳. */ back?: HTMLElement | null }): ConfirmDialog {
  const wrap = document.createElement("div"); wrap.className = "cd-wrap";
  const box = document.createElement("div"); box.className = "cd-box"; box.tabIndex = -1;
  box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-label", o.title);
  wrap.append(box);
  let held = false, live = true;
  const stops = () => [...box.querySelectorAll<HTMLElement>("button, input, a[href], summary, [tabindex='0']")].filter(e => !(e as HTMLButtonElement).disabled && e.checkVisibility());
  const close = () => {
    if (!live) return;
    live = false;
    window.removeEventListener("keydown", onKey, true); document.removeEventListener("focusin", onFocus, true);
    wrap.remove();
    if (o.back?.isConnected) o.back.focus({ preventScroll: true });
    o.onClose?.();
  };
  const cancel = () => { if (!held) close(); };
  const onKey = (e: KeyboardEvent) => {
    if (above()) return;                                     // 암호 창·잠금 화면이 위에 있으면 그쪽 것이다
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); return; }
    if (e.key !== "Tab") return;
    const s = stops(), at = s.indexOf(document.activeElement as HTMLElement);
    if (!s.length) { e.preventDefault(); box.focus(); return; }
    if (e.shiftKey ? at <= 0 : at === s.length - 1 || at < 0) { e.preventDefault(); s[e.shiftKey ? s.length - 1 : 0].focus(); }
  };
  const onFocus = (e: FocusEvent) => { if (live && !above() && !wrap.contains(e.target as Node)) box.focus({ preventScroll: true }); };
  wrap.addEventListener("pointerdown", e => { if (e.target === wrap) { e.preventDefault(); cancel(); } });
  window.addEventListener("keydown", onKey, true); document.addEventListener("focusin", onFocus, true);
  document.body.append(wrap); box.focus({ preventScroll: true });
  return { box, busy: on => { held = on; }, close, get open() { return live; } };
}
