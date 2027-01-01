/** 대화 위에 뜨는 창(초대장·약속 만들기·사진 크게) 공통 — Esc·바깥 누르기로 닫고, 닫으면 손이 있던 자리로 돌아간다. */
let top: { el: HTMLElement; close: () => void } | null = null;
if (typeof document !== "undefined") document.addEventListener("keydown", (ev) => {
  if (!top || !top.el.isConnected || document.activeElement?.closest(".cd-wrap, #askwrap")) return;
  if (ev.key === "Escape" && !ev.isComposing) { ev.preventDefault(); ev.stopImmediatePropagation(); top.close(); return; }
  if (ev.key !== "Tab") return;
  const all = [...top.el.querySelectorAll<HTMLElement>("button, input, [tabindex='0']")].filter((x) => !(x as HTMLButtonElement).disabled && x.offsetParent !== null);
  if (!all.length) return;
  const i = all.indexOf(document.activeElement as HTMLElement);
  if (i < 0 || (ev.shiftKey && i === 0) || (!ev.shiftKey && i === all.length - 1)) { ev.preventDefault(); all[ev.shiftKey ? all.length - 1 : 0].focus(); }
}, true);

export function openOverlay(el: HTMLElement, parent: HTMLElement = document.body, onClosed?: () => void): () => void {
  top?.close();
  const back = document.activeElement as HTMLElement | null;
  const me = { el, close: () => {
    if (top === me) top = null;
    el.remove();
    back?.isConnected && back.focus?.({ preventScroll: true });
    onClosed?.();
  } };
  top = me;
  el.addEventListener("mousedown", (ev) => { if (ev.target === el && el.classList.contains("tkx-dim")) me.close(); });
  parent.append(el);
  return me.close;
}
