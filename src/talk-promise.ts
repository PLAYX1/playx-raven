/**
 * 대화 속 약속 카드(01-01 · 폰 phone/ui/promise 와 같은 말·같은 규칙). 모양·상태·누를 수 있는 것은 rv-core/promise/chat 이 정한다.
 * 🔴 서명은 러스트(talk_promise_sign)만. 여기서는 서명을 받아 글을 만들고, **보내기 전에 스스로 다시 읽어 맞는지 본다.**
 * 🔴 상대가 뭐라고 답했는지는 둘 다 답한 뒤에만. 못 지킨 수·점수는 어디에도 없다.
 */
import { copyHtml, t, tf } from "./i18n";
import { openOverlay } from "./talk-overlay";
import { timeLocale } from "./talk-time";
import { OLD_APP_LINE } from "./rv-core/doc-card/card";
import { canMove, canSay, newChatPromise, newChatPromises, promiseHash, promiseLine, promiseOfMessage, PROMISE_MARK, saidOfMessage, SAY_LINE, SAY_MARK, sayTime, viewPromise, WHAT_MAX, type ChatPromise, type FoundPromise, type PromiseThread, type Say } from "./rv-core/promise/chat";
import { canonicalize } from "./rv-core/promise/proof";
import type { Guess } from "./rv-core/promise/parse";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
type Invoke = <T = any>(c: string, a?: Record<string, unknown>) => Promise<T>;
const svg = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const P_ICON = {
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  ok: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="currentColor"/><path d="M7 12.5l3.3 3.3L17 9" fill="none" stroke="var(--panel)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  people: svg('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.6a6.5 6.5 0 0 1 3.5 5.4"/>'),
  promise: svg('<rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17M9 15l2 2 4-4"/>'),
};

const date = (d: Date, o: Intl.DateTimeFormatOptions) => { try { return d.toLocaleDateString(timeLocale(), o); } catch { return d.toLocaleDateString(undefined, o); } };
const keep = (x: string) => x.replace(/ /g, "\u00a0");
/** 「1월 9일 토요일 오후 3:00」. 시각이 있으면 보는 사람 시간대로, 「그날까지」는 만든 사람이 고른 날짜 그대로. */
export function whenText(c: Pick<ChatPromise, "due" | "day" | "z">): string {
  const day = { month: "long", day: "numeric", weekday: "long" } as const;
  if (c.day) return tf("{0}까지", date(new Date((c.due + c.z * 60) * 1000), { ...day, timeZone: "UTC" }));
  const d = new Date(c.due * 1000);
  return `${date(d, day)} ${keep(d.toLocaleTimeString(timeLocale(), { hour: "numeric", minute: "2-digit" }))}`;
}

// ── 글 만들기(서명은 러스트) ─────────────────────────────────────────
const BAD = "이 대화에서는 답하지 못했어요.";
export async function promiseText(invoke: Invoke, me: string, card: ChatPromise): Promise<string> {
  const { p, s } = await invoke<{ p: string; s: string }>("talk_promise_sign", { hash: promiseHash(card), say: "agree", t: card.at });
  const text = `${promiseLine(card)}\n${OLD_APP_LINE}\n${PROMISE_MARK}${canonicalize({ c: card, s })}`;
  if (p !== me || card.a !== me || !promiseOfMessage(text, me)) throw new Error(t(BAD));
  return text;
}
export async function sayText(invoke: Invoke, me: string, f: FoundPromise, say: Say): Promise<string> {
  const at = sayTime(f.card, Math.floor(Date.now() / 1000));
  const { p, s } = await invoke<{ p: string; s: string }>("talk_promise_sign", { hash: f.hash, say, t: at });
  const text = `${SAY_LINE}\n${SAY_MARK}${canonicalize({ h: f.hash, do: say, p, t: at, s })}`;
  if (p !== me || !saidOfMessage(text, me)) throw new Error(t(BAD));
  return text;
}

// ── 카드 ────────────────────────────────────────────────────────────
/** 펼쳐 둔 것 · 「내 답 바꾸기」를 누른 것(카드 해시). 다시 그려도 남게. */
const unfolded = new Set<string>(), changing = new Set<string>();
export type CardAct = { act: "say"; say: Say } | { act: "move"; again: boolean } | { act: "open" | "change" | "keep" };

export function cardHtml(id: string, f: FoundPromise, th: PromiseThread, me: string, who: string, sending: boolean): string {
  const c = f.card, v = viewPromise(f, th.said, me, Math.floor(Date.now() / 1000), th.replaced.has(f.hash)), original = th.kept.has(f.hash);
  const meet = /만나/.test(c.what), doer = c.by === "both" ? null : c.by === "a" ? c.a : c.b;
  const head = v.phase === "ask" ? (v.myTurn ? tf("{0} 님이 약속하자고 해요", who) : tf("{0} 님의 답을 기다려요", who))
    : v.phase === "agreed" ? (c.more ? tf("{0} 님과 약속했어요", who) : t("둘이 약속했어요"))
    : v.phase === "due" || v.phase === "quiet" ? (!v.myTurn ? tf("{0} 님의 답을 기다려요", who) : doer ? tf("{0} 님이 약속을 지켰나요?", who) : meet ? tf("{0} 님과 만났나요?", who) : t("약속대로 했나요?"))
    : v.phase === "kept" ? (doer === null ? t(meet ? "둘 다 만났다고 했어요" : "둘 다 지켰다고 했어요") : doer === me ? tf("{0} 님이 지켰다고 했어요", who) : t("내가 확인했어요"))
    : v.phase === "missed" ? t(meet ? "이번에는 못 만났어요" : "이번에는 안 됐어요")
    : v.phase === "differ" ? t("두 사람의 답이 달라요")
    : v.phase === "declined" ? (me === c.b ? t("이번엔 안 된다고 했어요") : tf("{0} 님이 이번엔 안 된대요", who))
    : v.phase === "late" ? t("답하기 전에 시간이 지났어요") : "";
  const btn = (label: string, kind: "main" | "sub", a: CardAct) => `<button type="button" class="tkx-${kind}" data-pcard="${esc(id)}" data-pact="${esc(JSON.stringify(a))}"${sending && (a.act === "say" || a.act === "move") ? " disabled" : ""}>${esc(label)}</button>`;
  const folded = v.phase === "replaced" ? t(th.asking.has(f.hash) ? "새 날짜를 묻고 있어요" : "날짜를 바꿨어요") : v.phase === "cancelled" ? (v.endedBy === me ? t("내가 취소했어요") : tf("{0} 님이 취소했어요", who)) : v.phase === "closed" ? t("여기까지 했어요") : v.phase === "quiet" && !unfolded.has(f.hash) ? t("답 없이 마쳤어요") : "";
  const wrap = (cls: string, body: string) => `<div class="tkx-cardline" data-pid="${esc(id)}"><div class="${cls}" role="group" aria-label="${esc(`${c.what}, ${whenText(c)}, ${folded || head}`)}">${body}</div></div>`;
  if (folded) return wrap("tkx-fold", `<div class="tkx-grow"><b translate="no">${esc(c.what)}</b><span>${esc(`${whenText(c)} · ${folded}`)}</span></div>${v.phase === "quiet" ? btn(t("펼치기"), "sub", { act: "open" }) : ""}`);
  const calm = v.phase === "missed" || v.phase === "differ" || v.phase === "declined" || v.phase === "late";
  const yes = meet && !doer ? "만났어요" : "지켰어요", no = meet && !doer ? "못 만났어요" : "이번엔 안 됐어요", word = (x?: "yes" | "no") => keep(t(x === "yes" ? yes : no));
  const note = original ? t("처음 약속은 그대로예요.") : v.phase === "missed" || v.phase === "declined" || v.phase === "late" ? t("괜찮아요. 다시 정하면 돼요.")
    : v.phase === "differ" ? tf("나는 「{0}」, {1} 님은 「{2}」\n이야기해 보고 바꿔도 돼요.", word(v.myAnswer), who, word(v.otherAnswer))
    : v.phase === "due" && v.myTurn && v.otherAnswered ? tf("{0} 님은 답했어요. 이제 내 차례예요.", who)
    : v.phase === "due" && v.iAnswer && !v.myTurn ? t("나는 답했어요.") : "";
  const can = (x: Say) => canSay(v, x, me, c), move = canMove(v) && !original, say = (label: string, kind: "main" | "sub", x: Say) => btn(label, kind, { act: "say", say: x });
  const moveBtn = move ? btn(t(calm ? "다시 정하기" : "날짜 바꾸기"), calm ? "main" : "sub", { act: "move", again: calm }) : "";
  const asking = v.myTurn && (v.phase === "due" || v.phase === "quiet"), again = changing.has(f.hash), turned = v.myAnswer === "yes" ? "no" : "yes";
  const person = (pub: string, on: boolean) => `<span class="tkx-person${on ? " on" : ""}">${on ? P_ICON.ok : '<i aria-hidden="true"></i>'}<span><b translate="no">${esc(pub === me ? t("나") : who)}</b><small>${esc(t(on ? "약속했어요" : "답하기 전"))}</small></span></span>`;
  const live = v.phase === "ask" || v.phase === "agreed", two = (x: string) => x ? `<div class="tkx-two">${x}</div>` : "";
  const acts = v.phase === "ask" && can("agree") ? say(t("나도 약속해요"), "main", "agree") + two(moveBtn + say(t("이번엔 안 돼요"), "sub", "decline"))
    : live ? two(moveBtn + (can("cancel") ? say(t("취소하기"), "sub", "cancel") : ""))
    : asking ? two(say(t(yes), "sub", "yes") + say(t(no), "sub", "no"))
    : ((v.phase === "differ" || (v.phase === "due" && v.iAnswer)) && can("yes") ? again
        ? say(tf("「{0}」로 바꾸기", word(turned)), "main", turned) + btn(t("그대로 두기"), "sub", { act: "keep" })
        : btn(t("내 답 바꾸기"), v.phase === "differ" ? "main" : "sub", { act: "change" }) : "")
      + (v.phase === "missed" || v.phase === "declined" || v.phase === "late" ? moveBtn : "")
      + (can("close") && !again ? say(t("이대로 끝내기"), "sub", "close") : "");
  const row = (icon: string, text: string) => `<div class="tkx-row">${icon}<span translate="no">${esc(text)}</span></div>`;
  return wrap("tkx-card", `<div class="tkx-h${v.phase === "agreed" || v.phase === "kept" ? " ok" : calm ? " calm" : ""}">${v.phase === "agreed" ? P_ICON.ok : ""}<span translate="no">${esc(head)}</span></div>` +
    `<div class="tkx-what" translate="no">${esc(c.what)}</div>` +
    (doer ? row(P_ICON.people, doer === me ? t("내가 하는 약속") : tf("{0} 님이 하는 약속", who)) : "") + row(P_ICON.clock, whenText(c)) +
    (c.more && live ? row(P_ICON.people, tf("다른 {0}명에게도 따로 보냈어요", c.more)) : "") +
    (v.phase === "ask" ? `<div class="tkx-people">${person(c.a, true)}${person(c.b, false)}</div>` : "") +
    (note ? `<p class="tkx-note">${esc(note).replace(/\n/g, "<br>")}</p>` : "") +
    (v.phase === "kept" ? `<div class="tkx-done"><img src="/ravi/star.webp" alt="" width="64" height="64"><b>${copyHtml("약속을 지켰어요")}</b></div>` : "") + acts);
}
/** 카드 안에서만 바뀌는 단추(펼치기·내 답 바꾸기). 바뀌었으면 true. */
export function cardFold(hash: string, act: string): boolean {
  if (act === "open") unfolded.add(hash); else if (act === "change") changing.add(hash); else if (act === "keep") changing.delete(hash); else return false;
  return true;
}
export const cardAnswered = (hash: string) => { changing.delete(hash); };

/** 상대가 답하면 대화에 한 줄 — 누르면 그 카드로. 답의 내용(만났는지)은 말하지 않는다. */
export function saidHtml(say: Say, what: string, who: string, card: string): string {
  const line = tf(say === "agree" ? "{0} 님도 약속했어요" : say === "decline" ? "{0} 님이 이번엔 안 된대요" : say === "cancel" ? "{0} 님이 취소했어요" : say === "close" ? "{0} 님이 여기까지 하기로 했어요" : /만나/.test(what) ? "{0} 님이 만났는지 답했어요" : "{0} 님이 지켰는지 답했어요", who);
  return `<div class="tkx-center"><button type="button" class="tkx-said${say === "agree" ? " ok" : ""}" data-pgo="${esc(card)}" translate="no">${say === "agree" ? P_ICON.ok : P_ICON.clock}${esc(line)}</button></div>`;
}
export const chipHtml = (id: string) => `<div class="tkx-chipline"><button type="button" class="tkx-chip" data-pchip="${esc(id)}">${P_ICON.promise}${copyHtml("약속으로 만들기")}</button></div>`;

// ── 만들기 창 ─────────────────────────────────────────────────────────
type When = { y: number; m: number; d: number; h?: number; min: number };
type Who = "both" | "me" | "you";
type Key = "" | "people" | "who" | "what" | "when";
const two2 = (n: number) => String(n).padStart(2, "0");
const dateOf = (w: When) => w.h === undefined ? new Date(w.y, w.m - 1, w.d, 23, 59) : new Date(w.y, w.m - 1, w.d, w.h, w.min);
const tomorrow = (): When => { const d = new Date(); d.setDate(d.getDate() + 1); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), h: 15, min: 0 }; };
function fromCard(c: ChatPromise): When {
  const d = new Date((c.day ? c.due + c.z * 60 : c.due) * 1000);
  return c.day ? { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), min: 0 } : { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), min: d.getMinutes() };
}
const ahead = (w: When): When => dateOf(w).getTime() > Date.now() ? w : { ...tomorrow(), h: w.h, min: w.min };

export function openPromiseSheet(o: {
  me: string; /** 1:1 이면 상대. 단톡이면 "" */ other: string; name: string; guess?: Guess | null; edit?: FoundPromise | null; again?: boolean;
  /** 단톡: 고를 사람들 — 고른 사람마다 카드 한 장씩 그 사람과의 대화로. */ people?: { pub: string; name: string }[];
  /** 보내고 나면 닫는다. 못 만들면 까닭을 여기 적는다. */ onSend: (cards: ChatPromise[]) => Promise<void>;
}) {
  const old = o.edit?.card, g = o.guess;
  let who: Who = old ? old.by === "both" ? "both" : (old.by === "a" ? old.a : old.b) === o.me ? "me" : "you" : g?.by ?? "both";
  let what = old?.what ?? g?.what ?? "", ask = !!g?.ask, problem = "", busy = false;
  let when: When = old ? ahead(fromCard(old)) : g ? { y: g.y, m: g.m, d: g.d, h: g.h, min: g.min ?? 0 } : tomorrow();
  let open: Key = old ? "when" : g ? "" : "what", page = { y: when.y, m: when.m };
  let picked: string[] = [];
  const el = document.createElement("div");
  el.className = "tkx-dim";
  el.innerHTML = `<div class="tkx-sheet" role="dialog" aria-modal="true" aria-labelledby="tkx-pt"></div>`;
  const box = el.firstElementChild as HTMLElement;
  const close = openOverlay(el);

  function draw(focus = "") {
    const chosen = o.people?.filter((p) => picked.includes(p.pub)) ?? [], name = o.people ? chosen.length === 1 ? chosen[0].name : "" : o.name;
    const due = dateOf(when), sec = Math.floor(due.getTime() / 1000), h12 = when.h === undefined ? 0 : when.h % 12 || 12, picking = open === "when";
    const shown = whenText({ due: sec, ...(when.h === undefined ? { day: 1 as const } : {}), z: -due.getTimezoneOffset() });
    // 아침·저녁을 모르는 동안은 「오전」이라고 적어 두지 않는다.
    const whenLine = ask ? `${date(due, { month: "long", day: "numeric", weekday: "long" })} ${tf("{0}시", `${h12}${when.min ? `:${two2(when.min)}` : ""}`)}` : shown;
    const whoText = (w: Who) => o.people && chosen.length !== 1 ? t(w === "both" ? "나와 고른 사람" : w === "me" ? "내가" : "고른 사람이") : w === "both" ? tf("나와 {0} 님", name) : w === "me" ? t("내가") : tf("{0} 님이", name);
    const chip = (k: string, label: string, on: boolean, many = false) => `<button type="button" class="tkx-pick${on ? " on" : ""}" role="${many ? "checkbox" : "radio"}" aria-checked="${on}" data-k="${esc(k)}" translate="no">${esc(label)}</button>`;
    const row = (key: Key, label: string, value: string, hint: string, write: string, body: string) => `<div class="tkx-srow"><div class="tkx-shline"><span class="tkx-grow"><small>${copyHtml(label)}</small>${open === key && key === "what" ? "" : `<b translate="no"${value ? "" : ' class="empty"'}>${esc(value || t(hint))}</b>`}</span>` +
      `<button type="button" class="tkx-sub" data-k="row:${key}" aria-expanded="${open === key}" aria-label="${esc(`${t(label)} ${t(open === key ? "다 됐어요" : value ? "고치기" : write)}`)}">${copyHtml(open === key ? "다 됐어요" : value ? "고치기" : write)}</button></div>${open === key ? body : ""}</div>`;
    let body = "";
    if (picking) {
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const first = new Date(page.y, page.m - 1, 1), days = new Date(page.y, page.m, 0).getDate();
      const cells = Array.from({ length: first.getDay() }, () => "<span></span>").join("") + Array.from({ length: days }, (_, i) => {
        const d = new Date(page.y, page.m - 1, i + 1), on = when.y === page.y && when.m === page.m && when.d === i + 1;
        return `<button type="button" class="tkx-day${on ? " on" : ""}" data-k="d:${i + 1}" aria-pressed="${on}" aria-label="${esc(date(d, { month: "long", day: "numeric", weekday: "long" }))}"${d < today ? " disabled" : ""}>${i + 1}</button>`;
      }).join("");
      body = (o.edit ? `<b class="tkx-val" translate="no">${esc(what)}</b>` : "") +
        (old?.more ? `<p class="tkx-hint">${esc(tf("{0} 님과의 약속만 바뀌어요. 다른 사람 약속은 그대로예요.", name))}</p>` : "") +
        `<div class="tkx-month"><button type="button" class="tkx-nav" data-k="m:-1" aria-label="${esc(t("이전 달"))}"${first > today ? "" : " disabled"}>‹</button><b translate="no">${esc(date(first, { year: "numeric", month: "long" }))}</b><button type="button" class="tkx-nav" data-k="m:1" aria-label="${esc(t("다음 달"))}">›</button></div>` +
        `<div class="tkx-week">${[0, 1, 2, 3, 4, 5, 6].map((i) => `<small>${esc(date(new Date(2023, 0, 1 + i), { weekday: "narrow" }))}</small>`).join("")}${cells}</div>` +
        `<div class="tkx-picks" role="radiogroup">${chip("half:am", t("오전"), when.h !== undefined && when.h < 12 && !ask)}${chip("half:pm", t("오후"), when.h !== undefined && when.h >= 12 && !ask)}${chip("half:no", t("시간 없이"), when.h === undefined)}</div>` +
        (when.h === undefined ? "" : `<div class="tkx-cells">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((h) => chip(`h:${h}`, tf("{0}시", h), h12 === h)).join("")}</div>` +
          `<div class="tkx-cells">${[...new Set([0, 10, 20, 30, 40, 50, when.min])].sort((a, b) => a - b).map((m) => chip(`min:${m}`, tf("{0}분", two2(m)), when.min === m)).join("")}</div>`);
    } else {
      const whoRow = row("who", "누가", whoText(who), "", "", `<div class="tkx-picks" role="radiogroup">${(["both", "me", "you"] as const).map((w) => chip(`who:${w}`, whoText(w), who === w)).join("")}</div>`);
      body = (o.people ? row("people", "누구와", chosen.map((p) => p.name).join(", "), "누구와 약속할지 골라 주세요.", "고르기", `<div class="tkx-picks tkx-plist">${o.people.map((p) => chip(`p:${p.pub}`, p.name, picked.includes(p.pub), true)).join("")}</div>`) : whoRow) +
        row("what", "무엇을", what, "무엇을 할지 적어 주세요.", "글 적기", `<input class="tkx-in" data-k="what" maxlength="${WHAT_MAX}" autocomplete="off" spellcheck="false" aria-label="${esc(t("무엇을"))}" placeholder="${esc(t("예: 도서관 앞에서 만나요"))}" value="${esc(what)}">`) +
        row("when", "언제", whenLine, "", "", "") + (o.people ? whoRow : "") +
        (ask ? `<div class="tkx-srow"><b class="tkx-val">${copyHtml("아침인가요, 저녁인가요?")}</b><div class="tkx-picks">${chip("half:am", tf("오전 {0}시", h12), false)}${chip("half:pm", tf("오후 {0}시", h12), false)}</div></div>` : "");
    }
    const sameTime = !!old && !o.again && old.due === sec && !!old.day === (when.h === undefined), ready = !busy && !ask && !!what.trim() && (!o.people || chosen.length > 0) && !sameTime;
    const sendLabel = o.edit ? t("바꾼 날짜 보내기") : name ? tf("{0} 님에게 보내기", name) : chosen.length ? tf("{0}명에게 보내기", chosen.length) : t("보내기");
    box.innerHTML = `<div class="tkx-shead"><h3 id="tkx-pt">${copyHtml(o.edit ? "언제로 바꿀까요?" : picking ? "언제로 할까요?" : "이렇게 약속할까요?")}</h3><button type="button" class="tkx-txt" data-k="close">${copyHtml("닫기")}</button></div>` +
      `<div class="tkx-sbody${picking ? " picking" : ""}">${body}${problem ? `<p class="tkx-bad" role="alert">${esc(problem)}</p>` : ""}</div>` +
      `<div class="tkx-foot">${picking ? `<b class="tkx-val center" translate="no">${esc(whenLine)}</b>` : ""}` +
      (picking && !o.edit ? `<button type="button" class="tkx-main big" data-k="row:when"${ask ? " disabled" : ""}>${copyHtml("다 됐어요")}</button>` : `<button type="button" class="tkx-main big" data-k="send" translate="no"${ready ? "" : " disabled"}>${esc(busy ? t("보내는 중…") : sendLabel)}</button>`) +
      (picking ? "" : `<p class="tkx-hint center">${esc(o.people && chosen.length !== 1 ? t("각자와의 대화로 한 장씩 보내요. 답도 따로 받아요.") : tf("{0} 님도 약속한다고 답하면 약속이 돼요.", name))}</p>`) + `</div>`;
    const f = box.querySelector<HTMLElement>(`[data-k="${CSS.escape(focus)}"]`) ?? box.querySelector<HTMLElement>('input[data-k="what"]') ?? box.querySelector<HTMLElement>('[data-k="send"]:not(:disabled)') ?? box.querySelector<HTMLElement>('[data-k="close"]');
    f?.focus({ preventScroll: true });
  }
  box.addEventListener("input", (ev) => {
    const i = ev.target as HTMLInputElement;
    if (i.dataset.k !== "what") return;
    what = i.value; problem = "";
    const s = box.querySelector<HTMLButtonElement>('[data-k="send"]');
    if (s) s.disabled = busy || ask || !what.trim() || (!!o.people && !picked.length);
  });
  box.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && !ev.isComposing && (ev.target as HTMLElement).dataset.k === "what") { ev.preventDefault(); open = ""; draw("send"); } });
  box.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("button[data-k]");
    if (!b || busy) return;
    const k = b.dataset.k!, [a, v = ""] = [k.slice(0, k.indexOf(":") < 0 ? undefined : k.indexOf(":")), k.includes(":") ? k.slice(k.indexOf(":") + 1) : ""];
    problem = "";
    if (a === "close") { if (open === "when" && !o.edit) { open = ""; draw("row:when"); } else close(); return; }
    if (a === "send") return void send();
    if (a === "row") { open = open === v ? "" : v as Key; if (open === "when") page = { y: when.y, m: when.m }; draw(k); return; }
    if (a === "who") who = v as Who;
    if (a === "p") picked = picked.includes(v) ? picked.filter((x) => x !== v) : [...picked, v];
    if (a === "d") when = { ...when, y: page.y, m: page.m, d: Number(v) };
    if (a === "m") { const d = new Date(page.y, page.m - 1 + Number(v), 1); page = { y: d.getFullYear(), m: d.getMonth() + 1 }; }
    if (a === "half") { ask = false; when = v === "no" ? { ...when, h: undefined, min: 0 } : { ...when, h: ((when.h ?? 15) % 12) + (v === "pm" ? 12 : 0) }; }
    if (a === "h") when = { ...when, h: (Number(v) % 12) + (when.h! >= 12 ? 12 : 0) };
    if (a === "min") when = { ...when, min: Number(v) };
    draw(k);
  });
  async function send() {
    try {
      const due = dateOf(when), base = { a: o.me, by: who === "both" ? "both" : who === "me" ? "a" : "b", what, due: Math.floor(due.getTime() / 1000), ...(when.h === undefined ? { day: 1 as const } : {}), z: -due.getTimezoneOffset(), at: Math.floor(Date.now() / 1000) } as const;
      const cards = o.people ? newChatPromises(base, picked) : [newChatPromise({ ...base, b: o.other, ...(o.edit ? { prev: o.edit.hash } : {}) }, old)];
      busy = true; draw();
      await o.onSend(cards);
      close();
    } catch (e) { busy = false; problem = t(e instanceof Error ? e.message : typeof e === "string" ? e : "다시 해 주세요."); draw("send"); }
  }
  draw();
}
