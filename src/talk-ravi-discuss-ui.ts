/**
 * 12-02 「라비와 답 정하기」 펼침 판 — 남이 쓴 글 바로 아래(화면 이동 없음)에 붙는다.
 * 규칙은 ./talk-ravi-discuss.ts(순수 조각) 하나에 있다. 여기는 그리기·누르기만.
 *
 * · 공개 글: 메뉴에서 누른 것이 곧 부탁이라 바로 묻는다. 「나만」·「친구만」 글: 판에서 한 번 더 누를 때만 보낸다.
 * · 고른 초안은 답글 입력칸에 **넣기만** 한다. 보내기는 대표가 기존 「보내기」 단추로. 비밀 글은 답글 칸이 없어 복사로 끝난다.
 * · 글 목록이 새로 그려져도(talkPaint) 펼친 판·적던 말은 그대로 다시 그린다(상태는 글 id 마다 여기 Map 에).
 */
import { afterAnswer, askProblem, ASK_MAX, asDiscussLanguage, latestDrafts, nextRequest, placeDraft, startState, type DiscussState } from "./talk-ravi-discuss";

export type DiscussDeps = {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  /** 라비가 쓸 길(본인 열쇠 이름 또는 "raviplus"). 없으면 라비가 잠들어 있다. */
  provider: () => string | null;
  /** 화면 언어(ko·en·ja·zh·유럽어). */
  lang: () => string;
  t: (s: string) => string;
  errText: (e: unknown) => string;
  /** 그 글에 답글을 단다고 정한다(입력칸 위 「…에게 답장」 줄). 못 하면 false. */
  replyTo: (id: string) => boolean;
  /** 답글 입력칸 글. */
  input: () => string;
  putInput: (s: string) => void;
  copy: (s: string) => Promise<void>;
  /** 12-02 누르기 전 「1칸 · 오늘 M칸 남음」(라비+ 가 아니면 빈 글 — 아무것도 안 붙인다). */
  cost?: () => string;
  /** 라비를 한 번 부른 뒤(칸 표시를 줄인다). */
  spent?: () => void;
};

/** 라비 표시(말풍선 안 반짝임) — 이모지 대신. */
const ICON = `<svg class="rvd-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9.6 9.6 0 0 1-2.6-.4L3 21l1.6-4.6A8.2 8.2 0 0 1 3 11.5 8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5z"/><path d="M12 7.5l1.1 2.4 2.4 1.1-2.4 1.1L12 14.5l-1.1-2.4L8.5 11l2.4-1.1z"/></svg>`;
const CLOSE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`;
/** 빠른 부탁 — 어르신이 글을 안 적어도 한 번에. 적는 칸과 같은 길로 간다. */
export const QUICK_ASKS = ["더 짧게", "더 정중하게", "더 다정하게"] as const;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export function createRaviDiscuss(d: DiscussDeps) {
  type UiState = DiscussState & { typing?: string; focus?: boolean; note?: string; placed?: string };
  const states = new Map<string, UiState>();
  let host: HTMLElement | null = null;
  const tx = (s: string) => esc(d.t(s));

  async function ask(id: string, said?: string) {
    const s = states.get(id);
    if (!s || s.phase === "loading") return;
    const provider = d.provider();
    if (!provider) { states.set(id, { ...s, phase: s.turns.length ? "done" : "error", error: "라비가 아직 AI 와 이어져 있지 않아요. 라비+ 를 깨우거나 설정 › AI 열쇠에서 연결해 주세요." }); paint(); return; }
    let req;
    try { req = nextRequest(s, asDiscussLanguage(d.lang()), said); }
    catch (e) { states.set(id, { ...s, error: e instanceof Error ? e.message : String(e) }); paint(); return; }
    states.set(id, { ...s, phase: "loading", error: undefined, pending: said, typing: said !== undefined ? "" : s.typing, note: undefined });
    paint();
    let raw: string | null = null, failed = "";
    try {
      // 보내는 것: 그 글 하나(+ 라비가 낸 초안·내가 적은 말) + 안내. 이름·방·앞뒤 글·지갑 값은 없다(talk-ravi-discuss.ts).
      raw = String((await d.invoke<string>("talk_ravi_reply", { provider, system: req.system, input: req.input })) ?? "");
      d.spent?.();
    } catch (e) {
      failed = d.errText(e);
    }
    const cur = states.get(id);
    if (!cur) return; // 그 사이 닫았다
    const next: UiState = raw !== null
      ? afterAnswer(cur, raw, said)
      : { ...cur, phase: cur.turns.length ? "done" : "error", error: failed, pending: said };
    states.set(id, { ...next, typing: next.pending ?? cur.typing ?? "", note: undefined });
    paint();
  }

  function pick(id: string, i: number) {
    const s = states.get(id);
    const drafts = s ? latestDrafts(s) : [];
    if (!s || !drafts[i]) return;
    const text = drafts[i].reply;
    if (s.priv) {
      void d.copy(text).then(
        () => { states.set(id, { ...s, picked: i, note: "보낼 곳에 붙여 넣어 주세요." }); paint(); },
        () => { states.set(id, { ...s, note: "복사하지 못했어요. 글을 직접 골라 복사해 주세요." }); paint(); },
      );
      return;
    }
    if (!d.replyTo(id)) { states.set(id, { ...s, note: "이 글에는 답글을 달 수 없어요." }); paint(); return; }
    // 되돌릴 글 = 처음 초안을 넣기 전 내 글. 방금 넣은 라비 초안이 그대로 있으면 그것은 되돌릴 글이 아니다(폰과 같다).
    const current = d.input();
    const base = s.undo !== undefined ? s.undo : s.placed !== undefined && current === s.placed ? "" : current;
    const { next, undo } = placeDraft(base, text);
    d.putInput(next);
    states.set(id, { ...s, picked: i, undo, placed: text, note: "답글 칸에서 고쳐도 돼요." });
    paint();
  }

  function undo(id: string) {
    const s = states.get(id);
    if (!s || s.undo === undefined) return;
    d.putInput(s.undo);
    states.set(id, { ...s, picked: undefined, undo: undefined, placed: undefined, note: "넣기 전 글로 되돌렸어요." });
    paint();
  }

  function html(s: UiState): string {
    const drafts = latestDrafts(s);
    const c = d.cost?.() ?? "";
    // 12-02 다시 받기 단추들(빠른 부탁·다시 받기·다시 해 보기·라비에게 보내기)을 누르기 전에 칸 한 줄.
    const cost = c ? `<p class="rvd-cost">${esc(c)}</p>` : "";
    const last = s.turns[s.turns.length - 1];
    const head = `<div class="rvd-head">${ICON}<strong>${tx("라비와 답 정하기")}</strong>` +
      `<button type="button" class="rvd-x" data-rvd-close aria-label="${tx("닫기")}" title="${tx("닫기")}">${CLOSE}</button></div>` +
      `<p class="rvd-note">${tx("이 글 하나만 라비에게 보내요. 보내기는 내가 직접 눌러요.")}</p>`;
    let main = "";
    if (s.phase === "confirm") {
      main = `<p class="rvd-note">${tx("친구만 보는 글이에요. 누를 때만 라비에게 가요.")}</p>` +
        `<div class="rvd-row"><button type="button" class="primary" data-rvd-go>${tx("라비에게 보내기")}</button></div>` + cost;
    } else if (s.phase === "loading" && !drafts.length) {
      main = `<p class="rvd-wait" role="status">${tx("라비가 답을 생각하는 중…")}</p>`;
    } else if (s.phase === "error" && !drafts.length) {
      main = `<p class="rvd-err" role="alert">${esc(d.t(s.error || "라비 답을 읽지 못했어요. 잠시 뒤 다시 해 주세요."))}</p>` +
        `<div class="rvd-row"><button type="button" data-rvd-go>${tx("다시 해 보기")}</button></div>` + cost;
    } else {
      const said = last?.ask ? `<p class="rvd-said">${tx("내 말")} · <span translate="no">${esc(last.ask)}</span></p>` : "";
      const list = drafts.map((x, i) => {
        const on = s.picked === i;
        return `<li class="rvd-d${on ? " on" : ""}"><div class="rvd-txt"><p class="rvd-reply" translate="no">${esc(x.reply)}</p>` +
          (x.meaning ? `<p class="rvd-mean" translate="no">${esc(x.meaning)}</p>` : "") + `</div>` +
          `<button type="button" class="${on ? "" : "ghost"}" data-rvd-pick="${i}">${tx(s.priv ? (on ? "복사했어요" : "복사하기") : on ? "넣었어요" : "답글 칸에 넣기")}</button></li>`;
      }).join("");
      const busy = s.phase === "loading";
      main = said + `<ol class="rvd-list">${list}</ol>` +
        (s.note ? `<p class="rvd-ok" role="status">${tx(s.note)}</p>` : "") +
        (s.undo !== undefined ? `<div class="rvd-row"><button type="button" class="ghost" data-rvd-undo>${tx("되돌리기")}</button></div>` : "") +
        (s.error ? `<p class="rvd-err" role="alert">${esc(d.t(s.error))}</p>` : "") +
        (busy ? `<p class="rvd-wait" role="status">${tx("라비가 다시 쓰는 중…")}</p>` : "") +
        cost +
        `<div class="rvd-quick">${QUICK_ASKS.map((q) => `<button type="button" class="ghost" data-rvd-quick="${esc(q)}"${busy ? " disabled" : ""}>${tx(q)}</button>`).join("")}</div>` +
        `<form class="rvd-ask" data-rvd-form><input type="text" maxlength="${ASK_MAX}" data-rvd-input aria-label="${tx("라비에게 바랄 점")}" placeholder="${tx("예: 영어로 정중하게")}" value="${esc(s.typing ?? "")}"${busy ? " disabled" : ""}>` +
        `<button type="submit"${busy ? " disabled" : ""}>${tx("다시 받기")}</button></form>`;
    }
    return head + main;
  }

  function paint(box: HTMLElement | null = host) {
    if (box) host = box;
    if (!host) return;
    for (const [id, s] of states) {
      const el = host.querySelector<HTMLElement>(`[data-rvd="${CSS.escape(id)}"]`);
      if (!el) continue;
      el.hidden = false;
      el.innerHTML = html(s);
      wire(el, id);
      const field = s.focus ? el.querySelector<HTMLInputElement>("[data-rvd-input]:not(:disabled)") : null;
      if (field) { field.focus({ preventScroll: true }); field.setSelectionRange(field.value.length, field.value.length); }
    }
  }

  function wire(el: HTMLElement, id: string) {
    el.onclick = (ev) => {
      ev.stopPropagation(); // 카드의 「글 누르면 답글 펼침」으로 새지 않게
      const t = ev.target as HTMLElement;
      if (t.closest("[data-rvd-close]")) { close(id); return; }
      if (t.closest("[data-rvd-go]")) { void ask(id); return; }
      if (t.closest("[data-rvd-undo]")) { undo(id); return; }
      const p = t.closest<HTMLElement>("[data-rvd-pick]");
      if (p) { pick(id, Number(p.dataset.rvdPick)); return; }
      const q = t.closest<HTMLElement>("[data-rvd-quick]");
      if (q) { void ask(id, d.t(String(q.dataset.rvdQuick || ""))); return; }
    };
    const input = el.querySelector<HTMLInputElement>("[data-rvd-input]");
    if (input) {
      input.oninput = () => { const s = states.get(id); if (s) s.typing = input.value; };
      input.onfocus = () => { const s = states.get(id); if (s) s.focus = true; };
      // 글 목록이 다시 그려지며 칸이 빠질 때도 blur 가 온다 — 그때는 「적던 중」을 지켜 새 칸에 다시 둔다(paint).
      input.onblur = () => { setTimeout(() => { const s = states.get(id); if (s && input.isConnected) s.focus = false; }, 0); };
      input.onkeydown = (ev) => ev.stopPropagation(); // 이야기 화면 단축키로 새지 않게
    }
    const form = el.querySelector<HTMLFormElement>("[data-rvd-form]");
    if (form) form.onsubmit = (ev) => {
      ev.preventDefault();
      const said = input?.value ?? "";
      const problem = askProblem(said);
      const s = states.get(id);
      if (!s) return;
      if (problem) {
        const why = problem === "empty" ? "라비에게 바랄 점을 적어 주세요." : problem === "long" ? "조금 짧게 적어 주세요." : "주소·전화번호·복구 단어처럼 보이는 말이 있어 보내지 않았어요.";
        states.set(id, { ...s, typing: said, error: why });
        paint();
        return;
      }
      void ask(id, said.trim());
    };
  }

  function close(id: string) {
    states.delete(id);
    const el = host?.querySelector<HTMLElement>(`[data-rvd="${CSS.escape(id)}"]`);
    if (el) { el.hidden = true; el.innerHTML = ""; el.onclick = null; }
  }

  /** 메뉴의 「라비와 답 정하기」. 이미 펼쳐져 있으면 그대로 두고 그 자리로. */
  function open(box: HTMLElement, id: string, text: string, priv: boolean) {
    host = box;
    if (!states.has(id)) {
      const s = startState(text, priv);
      states.set(id, priv ? s : { ...s, phase: "confirm" });
      paint(box);
      if (!priv) void ask(id);
    } else paint(box);
    box.querySelector<HTMLElement>(`[data-rvd="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  }

  return { open, paint, close, has: (id: string) => states.has(id), state: (id: string) => states.get(id) };
}
