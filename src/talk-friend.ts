/**
 * 친구 맺기(01-01 · 폰과 같은 규칙: rv-core/talk/friend-request). 요청·답은 1:1 쪽지 세 줄이고, 거절은 보내지 않는다.
 * 🔴 저절로 친구가 되지 않는다 — 초대장은 남에게 전해질 수 있어 사람이 누른다. 「친구 목록은 누구나 볼 수 있다」를 누르기 전에 말한다.
 * 🔴 초대장 값은 러스트가 만들고 판정한다(이야기 열쇠로 계산). 여기에는 링크와 QR 만 온다.
 */
import { copyHtml, t, tf } from "./i18n";
import { openOverlay } from "./talk-overlay";
import { friendNoteOf, friendThread, onlyRefusedAsk, requestKind, withoutFakeYes, type FriendThread } from "./rv-core/talk/friend-request";
import type { DmMsg, DmThread } from "./talk-dm";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
type Invoke = <T = any>(c: string, a?: Record<string, unknown>) => Promise<T>;
const SINCE = "rv.talk.invitesince", REFUSED = "rv.talk.friendrefused";
function read<T>(k: string, ok: (v: unknown) => v is T): Record<string, T> {
  try { const o = JSON.parse(localStorage.getItem(k) || "{}"); return o && typeof o === "object" && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter((x): x is [string, T] => ok(x[1]))) : {}; } catch { return {}; }
}
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 이번 판은 된다 */ } };
export const inviteSince = (me: string): number => read(SINCE, isNum)[me] ?? 0;
export const refusedOf = (me: string): string[] => read(REFUSED, isList)[me] ?? [];
export function refuseFriend(me: string, pub: string) { const all = read(REFUSED, isList); all[me] = [...(all[me] ?? []).filter((x) => x !== pub), pub].slice(-1000); write(REFUSED, all); }

/** 받은 초대장(이 창이 켜져 있는 동안만) — 친구 요청을 보낼 때 그 값을 돌려준다. */
const invites = new Map<string, string>();
export const inviteFor = (pub: string): string => invites.get(pub) ?? "";
export const rememberInvite = (pub: string, k: string) => { if (invites.size > 50) invites.clear(); invites.set(pub, k); };
/** 붙여 넣은 글 속 친구 링크 하나 → 아이디와 초대장 값. 링크가 없거나 둘 이상이면 null(지금까지처럼 아이디로 읽는다). */
export function friendLinkIn(text: string): { npub: string; k: string } | null {
  const all = [...text.slice(0, 2000).matchAll(/(?:[?&]friend=|\/me\/)(npub1[02-9ac-hj-np-z]{58})(?=[/?#&\s]|$)/gi)];
  if (all.length !== 1) return null;
  return { npub: all[0][1].toLowerCase(), k: /[#?&]k=([0-9a-z]{6,8}\.[A-Za-z0-9_-]{22})(?=[&#\s]|$)/.exec(text)?.[1] ?? "" };
}

export type Ask = { thread: DmThread; id: string; line?: DmMsg };
export type Sorted = { rows: DmThread[]; invited: Ask[]; unknown: Ask[] };
export const inviteTokens = (threads: DmThread[], me: string): string[] => [...new Set(threads.flatMap((th) => (th.notes ?? []).filter((m) => m.from !== me).map((m) => { const n = friendNoteOf(m.text); return n?.t === "ask" ? n.k : ""; })).filter(Boolean))].slice(0, 2000);
const mineOf = (th: DmThread, me: string): FriendThread => ({ ...friendThread(th.notes ?? [], me, th.with || ""), talked: (th.said ?? 0) > 0 });
/**
 * 대화 목록을 셋으로 가른다 — 대화 줄 · 내 초대장으로 온 요청 · 모르는 사람 요청.
 * 부탁한 적 없는 「친구로 받았어요」는 마지막 말로도, 안 읽은 수로도 세지 않는다. friends = null(아직 못 읽음)이면 요청으로 가르지 않는다.
 */
export function sortThreads(threads: DmThread[], o: { me: string; friends: Set<string> | null; refused: string[]; mine: Set<string>; read: Record<string, number> }): Sorted {
  const out: Sorted = { rows: [], invited: [], unknown: [] };
  for (const raw of threads) {
    const other = raw.with || "";
    if (raw.kind !== "dm" || !raw.notes?.length || !other || other === o.me) { out.rows.push(raw); continue; }
    const real = withoutFakeYes(raw.notes, [o.me]), seen = o.read[raw.key] ?? 0;
    const fake = raw.notes.filter((m) => !real.includes(m));
    const last = [raw.plain, ...real].filter((m): m is DmMsg => !!m).sort((a, b) => b.at - a.at || (b.id > a.id ? 1 : -1))[0];
    if (!last) continue; // 거짓 「받았어요」뿐인 사람
    const th: DmThread = { ...raw, notes: [...real], last, unread: Math.max(0, raw.unread - fake.filter((m) => m.at > seen).length) };
    const refused = o.refused.includes(other);
    if (refused && !th.said && onlyRefusedAsk(real, [o.me])) continue;
    const f = mineOf(th, o.me);
    const kind = o.friends ? requestKind(f, { friend: o.friends.has(other), refused, iWrote: (th.wrote ?? 0) > 0, mine: (k) => o.mine.has(k) }) : null;
    const line = [raw.plain].find((m) => m && m.from === other);
    if (kind && f.ask) (kind === "invited" ? out.invited : out.unknown).push({ thread: th, id: f.ask.id, line: line ?? undefined });
    else out.rows.push(th);
  }
  return out;
}

const PEOPLE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9.5" cy="8" r="3.6"/><path d="M3 20a6.5 6.5 0 0 1 13 0"/><path d="M19 8v6M16 11h6"/></svg>';
export const INVITE_ICON = PEOPLE;
type Face = { avatar: (pub: string) => string; name: (pub: string) => string; tail: (pub: string) => string; tag: (pub: string) => string };
const tailLine = (x: string) => `<small translate="no">${esc(tf("이름표 번호 {0}", x))}</small>`;
const refuseBtn = (p: string) => `<button type="button" class="tkx-sub" data-fno="${esc(p)}" title="${esc(t("상대에게 알리지 않아요"))}">${copyHtml("거절하기")}</button>`;
/** 목록 맨 위 — 내 초대장으로 온 사람 셋까지. 안내는 모두에게 한 번만. */
export function asksHtml(list: Ask[], d: Face, preview: (m: DmMsg) => string): string {
  if (!list.length) return "";
  return `<div class="tkx-reqs">${list.slice(0, 3).map((a) => { const p = a.thread.with!; return `<div class="tkx-req"><button type="button" class="tkx-who" data-fopen="${esc(p)}" aria-label="${esc(tf("{0} 님과의 대화 열기", d.name(p)))}">${d.avatar(p)}<span class="tkx-grow"><b translate="no">${esc(d.name(p))}</b>${d.tag(p)}${a.line ? `<small translate="no">${esc(preview(a.line))}</small>` : tailLine(d.tail(p))}</span></button><div class="tkx-two"><button type="button" class="tkx-main" data-fyes="${esc(p)}">${copyHtml("친구 하기")}</button>${refuseBtn(p)}</div></div>`; }).join("")}` +
    `<p class="tkx-hint">${copyHtml("친구 하자고 해요. 아는 분만 받아 주세요. 친구 목록은 누구나 볼 수 있어요.")}</p></div>`;
}
export function unknownHtml(list: Ask[], open: boolean, d: Face): string {
  if (!list.length) return "";
  return `<button type="button" class="tkx-unknown" id="tkx-unknown" aria-expanded="${open}"><span translate="no">${esc(tf("모르는 사람 요청 {0}", list.length))}</span><em>${copyHtml(open ? "접기" : "펼치기")}</em></button>` +
    (open ? list.slice(0, 30).map((a) => { const p = a.thread.with!; return `<button type="button" class="tkc-row" data-fopen="${esc(p)}">${d.avatar(p)}<span class="tkc-mid"><span class="tkc-top"><b class="tkc-name" translate="no">${esc(d.name(p))}</b>${d.tag(p)}</span><span class="tkc-last">${esc(tf("이름표 번호 {0}", d.tail(p)))}</span></span></button>`; }).join("") : "");
}
/** 대화 안 요청 카드. */
export function askCardHtml(p: string, invited: boolean, d: Face): string {
  return `<div class="tkx-cardline"><div class="tkx-card" role="group"><div class="tkx-who">${d.avatar(p)}<span class="tkx-grow"><b translate="no">${esc(tf("{0} 님이 친구 하자고 해요", d.name(p)))}</b>${d.tag(p)}${tailLine(d.tail(p))}</span></div>` +
    `<p class="tkx-note">${copyHtml(invited ? "내 초대장으로 왔어요. 초대장은 남에게 전해질 수 있으니 아는 분일 때만 받아 주세요." : "내 초대장 없이 온 사람이에요. 아는 분일 때만 받아 주세요.")}</p>` +
    `<p class="tkx-hint">${copyHtml("친구가 되면 친구 목록은 누구나 볼 수 있어요.")}</p><div class="tkx-two"><button type="button" class="tkx-main" data-fyes="${esc(p)}">${copyHtml("친구 하기")}</button>${refuseBtn(p)}</div></div></div>`;
}
/** 초대장(또는 아이디)으로 연 첫 대화 — 내가 부탁하는 카드. */
export function offerCardHtml(p: string, d: Face): string {
  return `<div class="tkx-cardline"><div class="tkx-card" role="group"><div class="tkx-who">${d.avatar(p)}<span class="tkx-grow"><b translate="no">${esc(tf("{0} 님과 친구 할까요?", d.name(p)))}</b>${d.tag(p)}${tailLine(d.tail(p))}</span></div>` +
    `<p class="tkx-hint">${copyHtml("대화는 둘만 읽어요. 이름과 친구 목록은 누구나 볼 수 있어요.")}</p><button type="button" class="tkx-main big" data-fask="${esc(p)}">${copyHtml("친구 요청하고 대화하기")}</button></div></div>`;
}
/** 친구 쪽지 한 통 → 가운데 한 줄(없으면 ""). asking = 이 사람의 요청 카드가 따로 보인다. */
export function friendLineHtml(m: DmMsg, f: FriendThread, me: string, who: string, asking: boolean): string {
  const n = friendNoteOf(m.text);
  if (!n) return "";
  const mine = m.from === me;
  const line = n.t === "yes" ? (mine ? tf("{0} 님을 친구로 받았어요", who) : "")
    : mine ? (m.id === f.mine || m.id.startsWith("pending:") ? (f.accepted ? tf("{0} 님이 친구로 받았어요", who) : t("친구 요청을 보냈어요")) : "")
    : asking ? "" : tf("{0} 님이 친구 요청을 보냈어요", who);
  const sub = n.t === "ask" && mine && !f.accepted && line ? `<small>${copyHtml("기다리지 않고 먼저 말해도 돼요.")}</small>` : "";
  return line ? `<div class="tkx-center"><span class="tkx-line" translate="no">${esc(line)}${sub}</span></div>` : "";
}

/** 내 초대장 창 — 대화 칸을 덮는다. 「크게 띄우기」는 창 전체(매장 화면). */
export async function openInvite(o: { invoke: Invoke; me: string; name: string; named: boolean; editName: () => void; errText: (e: unknown) => string; sure: (title: string, body: string, ok: string) => Promise<boolean> }) {
  const el = document.createElement("section");
  el.className = "tkx-invite"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", t("친구 초대"));
  const host = document.querySelector<HTMLElement>("#page-talk .chat") ?? document.body;
  const draw = (v: { link: string; qr: string; tail: string } | null, problem = "") => {
    el.innerHTML = `<div class="tkx-ihead"><b translate="no">레이븐볼트</b><span>${copyHtml("블록체인 메신저")}</span><button type="button" class="tkx-x" data-i="close">${copyHtml("닫기")}</button></div>` +
      `<div class="tkx-ibody"><div class="tkx-hello"><h2>${copyHtml("폰으로 찍으면 대화가 열려요")}</h2><p>${copyHtml("앱이 없어도 돼요. 이름과 비밀번호만 정하면 바로 말을 걸 수 있어요.")}</p><img src="/ravi/star.webp" alt=""></div>` +
      `<div class="tkx-qr">${v ? `<div class="tkx-code" role="img" aria-label="${esc(t("내 초대장 QR"))}">${v.qr.replace(/<\?xml[^>]*\?>/, "")}</div><b translate="no">${esc(o.name)}</b><small translate="no">${esc(tf("이름표 번호 {0}", v.tail))} · ${esc(t("30일 동안 쓸 수 있어요"))}</small>` +
        (o.named ? "" : `<button type="button" class="tkx-txt" data-i="name">${copyHtml("이름을 정하면 친구가 알아봐요")}</button>`) +
        `<button type="button" class="tkx-main big" data-i="copy">${copyHtml("초대장 복사하기")}</button><div class="tkx-two"><button type="button" class="tkx-sub" data-i="big">${copyHtml("크게 띄우기")}</button><button type="button" class="tkx-sub" data-i="new">${copyHtml("새로 만들기")}</button></div><p role="status">${esc(problem)}</p>`
        : `<p role="status">${esc(problem || t("초대장을 만드는 중…"))}</p>`}</div></div>`;
    el.querySelector<HTMLElement>('[data-i="copy"]')?.focus({ preventScroll: true });
  };
  let now: { link: string; qr: string; tail: string } | null = null;
  const load = async (say = "") => { try { now = await o.invoke("talk_friend_invite", { since: inviteSince(o.me) }); draw(now, say); } catch (e) { draw(null, o.errText(e)); } };
  const close = openOverlay(el, host);
  draw(null);
  el.addEventListener("click", async (ev) => {
    const k = (ev.target as HTMLElement).closest<HTMLElement>("[data-i]")?.dataset.i;
    const say = (x: string) => { const p = el.querySelector('[role="status"]'); if (p) p.textContent = x; };
    if (k === "close") { if (el.classList.contains("full")) { el.classList.remove("full"); host.append(el); el.querySelector<HTMLElement>('[data-i="big"]')?.focus(); } else close(); }
    if (k === "big") { el.classList.add("full"); document.body.append(el); el.querySelector<HTMLElement>('[data-i="close"]')?.focus(); }
    if (k === "name") { close(); o.editName(); }
    if (k === "copy" && now) await navigator.clipboard.writeText(`${t("RavenVault에서 친구 해요. 눌러서 바로 쪽지를 주고받아요.")}\n${now.link}`).then(() => say(t("복사했어요. 카톡이나 문자에 붙여 넣으세요.")), () => say(now!.link));
    if (k === "new" && await o.sure(t("초대장을 새로 만들까요?"), t("예전 초대장으로 온 사람은 「모르는 사람 요청」에 보여요."), t("새로 만들기"))) { const all = read(SINCE, isNum); all[o.me] = Math.floor(Date.now() / 1000); write(SINCE, all); await load(t("새 초대장이에요.")); }
  });
  await load();
}
export { friendNoteOf };
