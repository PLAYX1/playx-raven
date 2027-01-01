/* 이야기 — 카톡 PC 처럼: 왼쪽 「친구 · 채팅 · 광장」, 가운데 대화.
 *
 * 11-12 대표: 「레이븐볼트 켜 놓고 메신저로도 쓰게 — 메신저·피드 둘 다」.
 * - 채팅 = 1:1 쪽지 · 단톡 · 글이 있는 방을 마지막 글 시각순으로 한 줄씩(폰 core/talk/chat-list.ts 와 같은 규칙).
 * - 친구 = 팔로우한 사람 + 쪽지를 주고받은 사람, 줄마다 「쪽지」.
 * - 광장 = 예전 그대로(가운데 X 식 피드 · 왼쪽 방 목록).
 *
 * 🔴 쪽지 열쇠는 러스트(talk_dm.rs)에만 있다. 이 파일은 **내 대화의 글자**만 받는다 — 봉하기·풀기·서명은 저쪽.
 * 🔴 글자는 전부 escape 해서 넣는다(쪽지는 남이 쓴 글이다). 본문은 main 의 noteBodyHtml(이모티콘·링크)을 쓴다.
 * 🔴 먼저 그리기: 이 컴퓨터 저장분(local)으로 곧바로 → 바깥 답으로 다시.
 */
import { debounce as liveDebounce, liveUp, onTalkLive } from "./talk-live";
import { avatarImgHtml, fillPreviews, roomPictureSrc, setAvatarPicture } from "./talk-media";
import "./talk-dm.css";
import "./talk-chat.css";
import { NEVER_ASKS } from "./seed-leak-rule";
import { copyHtml, setCopyText, t, tf } from "./i18n";
import { dmDraft, roomDraft, switchDraft } from "./talk-drafts";
import { applyFilter, talkIdle, unreadPill } from "./talk-desk";
import { clockHtml, dayPillText, exactText, listTimeText, sameClockGroup } from "./talk-time";
import { OFFICIAL_MAIN_ROOM, OFFICIAL_ROOM_TITLE, FIRST_DM_LINE, authorChipHtml, isOfficialPubkey, isOfficialRoomId, isRiskyText, officialChipHtml, roomChipHtml } from "./talk-official";
import { forgetPhoto, keepPhoto, loadPhoto, movePhoto, photoUrl, shrinkPhoto, tally, zoomPhoto, type Reaction, type Ready } from "./talk-chat-media";
import { cardAnswered, cardFold, cardHtml, chipHtml, openPromiseSheet, P_ICON, promiseText, saidHtml, sayText, type CardAct } from "./talk-promise";
import { askCardHtml, asksHtml, friendLineHtml, friendLinkIn, friendNoteOf, inviteFor, INVITE_ICON, inviteSince, inviteTokens, offerCardHtml, openInvite, refusedOf, refuseFriend, rememberInvite, sortThreads, unknownHtml, type Ask } from "./talk-friend";
import { encodeFriendAsk, encodeFriendYes, friendThread, requestKind, withoutFakeYes } from "./rv-core/talk/friend-request";
import { isPromiseMessage, promiseOfMessage, readPromises, saidOfMessage, type PromiseThread } from "./rv-core/promise/chat";
import { findPromise } from "./rv-core/promise/parse";

export type DmMsg = { id: string; from: string; to: string; at: number; text: string; wrap: string; members?: string[]; subject?: string; photo?: boolean; /** 이 창이 열지 않는 사진 */ closed?: boolean; doc?: boolean; /** 답한 쪽지 번호 */ reply?: string; width?: number; height?: number };
export type DmPhoto = { name: string; size: number; path?: string; bytes?: number[] };
export type DmThread = { key: string; kind: "dm" | "group"; with?: string; members?: string[]; subject?: string; last: DmMsg; count: number; unread: number; notes?: DmMsg[]; said?: number; wrote?: number; plain?: DmMsg };
type Room = { id: string; name: string; picture?: string; pubkey?: string };
type Side = "friends" | "chats" | "square";
type Open = { key: string; with: string; members: string[]; subject: string };

export type DmDeps = {
  invoke: <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  me: () => string;
  nameOf: (pk: string) => string;
  loadNames: (pks: string[]) => Promise<void>;
  hue: (pk: string) => number;
  /** 11-13 사람 이름표 그림(라비 이모티콘·내 사진) → 그릴 주소. 없으면 "" — 첫 글자 동그라미. */
  pictureOf?: (pk: string) => string;
  bodyHtml: (text: string) => string;
  stickerOnly: (text: string) => boolean;
  rooms: () => Room[];
  roomOpen: () => string;
  openRoom: (id: string) => void;
  openSquare: () => void;
  showPerson: (pk: string) => void;
  /** 0.9.62 공식 방에서 **공식 열쇠가 쓴** 마지막 글(이 컴퓨터가 읽어 둔 것). 없으면 undefined. */
  officialLast?: () => { at: number; text: string } | undefined;
  /** 0.9.60 보내기 전 복구 단어 경고(seed-leak.ts confirmSeedLeak). false 면 보내지 않는다. 없으면 묻지 않는다. */
  seedGuard?: (text: string) => Promise<boolean>;
  follows: () => Promise<Set<string> | null>;
  muted: () => string[];
  notify: (from: string, count: number) => void;
  /** 01-02 보고 있는 대화의 작은 소리(폰과 같은 파일): 보냄 · 받음 · 약속하거나 지킨 순간. */
  sound?: (name: "send" | "receive" | "done") => void;
  legacyOpen: (pk?: string) => Promise<void>;
  errText: (e: unknown) => string;
  escapeHtml: (s: unknown) => string;
  /** 친구 목록에 넣는다(공개 목록 · 끝날 때까지 기다린다). */
  follow: (pk: string) => Promise<void>;
  /** 이야기 아이디(npub1…)의 끝 6자. */
  tail: (pk: string) => string;
  sure: (title: string, body: string, ok: string) => Promise<boolean>;
  /** 입력칸 위 답장 줄(방과 같이 쓴다). */
  reply: { get: () => string; set: (r: { id: string; pub: string; who: string; snip: string } | null) => void };
  /** 쪽지를 닫고 방·광장으로 돌아갈 때 — main 이 머리줄·오른쪽 칸을 그 방에 맞춘다. */
  repaint: () => void;
};

const READ_KEY = "rv.talk.dmread";
const SIDE_KEY = "rv.talk.side";
const HEX64 = /^[0-9a-f]{64}$/;
const roomKey = (id: string) => `room:${id}`;
const 이음 = 5 * 60;

function load<T>(k: string, fallback: T): T {
  try { const v = JSON.parse(localStorage.getItem(k) || "null"); return v ?? fallback; } catch { return fallback; }
}
function save(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 못 해도 이번 판은 된다 */ } }

/** 화면 숫자 배지: 1~99, 그 위는 「99+」(폰 unreadBadge). */
export function unreadBadge(n: number): string { return n <= 0 ? "" : n > 99 ? "99+" : String(n); }

/** 목록 오른쪽 시각(초 단위 at): 오늘 「오후 3:05」 · 「어제」 · 올해 「11월 9일」 · 그 전 「2025. 11. 9.」 — talk-time.ts. */
export function listTime(at: number, now = Date.now() / 1000): string {
  return listTimeText(at * 1000, now * 1000);
}

export type ChatRow =
  | { kind: "dm" | "group"; key: string; thread: DmThread; at: number; unread: number }
  | { kind: "room"; key: string; room: Room; at: number; from: string; text: string; unread: number };

/** 쪽지 대화 + 글이 있는 방 → 한 목록, 마지막 글 시각 최근순(폰 chatRows). 방은 읽음 기록이 있을 때만 안 읽은 표시. */
export function chatRows(threads: DmThread[], rooms: Room[], roomsLast: Record<string, { at: number; from: string; text: string }>, read: Record<string, number>, me: string, muted: string[]): ChatRow[] {
  const rows: ChatRow[] = threads.map((th) => ({ kind: th.kind, key: th.key, thread: th, at: th.last.at, unread: th.unread }));
  for (const r of rooms) {
    const last = roomsLast[r.id];
    if (!last || muted.includes(last.from)) continue;
    const seen = read[roomKey(r.id)];
    rows.push({ kind: "room", key: roomKey(r.id), room: r, at: last.at, from: last.from, text: last.text, unread: seen !== undefined && last.from !== me && last.at > seen ? 1 : 0 });
  }
  return rows.sort((a, b) => b.at - a.at);
}

export function wireTalkDm(d: DmDeps) {
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const esc = d.escapeHtml;
  let side: Side = (() => { const s = load<string>(SIDE_KEY, "chats"); return s === "friends" || s === "square" ? s : "chats"; })();
  let open: Open | null = null;
  let threads: DmThread[] = [];
  let roomsLast: Record<string, { at: number; from: string; text: string }> = {};
  let read: Record<string, number> = load(READ_KEY, {});
  let msgs = new Map<string, DmMsg[]>();
  let samePerson: boolean | null = null;
  let reached = true;
  let known = new Map<string, number>(); // 대화 → 마지막으로 알린(본) 남의 글 시각 — 새 쪽지 알림
  let primed = false;
  /** 목록을 한 번이라도 읽었나 — 라비 「안 읽은 쪽지」가 읽기 전 0 을 「없어요」로 말하지 않게. */
  let loaded = false;
  let friends: Set<string> | null = null;
  let asks: Ask[] = [], strangers: Ask[] = [], strangersOpen = false;
  let mineTokens = new Set<string>();
  const reacts = new Map<string, Reaction[]>();
  /** 못 보낸 사진의 내용(다시 보내기용 · 메모리에만). */
  const kept = new Map<string, Ready>();
  let promises: PromiseThread | null = null;
  /** 약속을 묻지 않을 내 글(이미 만들었거나 보냄). */
  const noChip = new Set<string>();
  let busy = false;
  let tick: number | undefined;

  const groupTitle = (members: string[], subject: string) => subject || members.filter((m) => m !== d.me()).map((m) => d.nameOf(m)).slice(0, 3).join(", ") + (members.length > 4 ? ` ${tf("외 {0}명", members.length - 4)}` : "");
  const titleOf = (o: { with?: string; members?: string[]; subject?: string }) => o.members && o.members.length > 2 ? groupTitle(o.members, o.subject || "") : d.nameOf(o.with || "");
  // 11-13 그림(방 사진·이름표 사진)이 있으면 동그라미 위에 덮는다. 못 읽으면 지워져 첫 글자가 보인다(talk-media.ts).
  const avatar = (seed: string, label: string, group = false, pic = "") =>
    `<span class="tkc-av${group ? " grp" : ""}${pic ? " has-pic" : ""}" style="--h:${d.hue(seed)}" aria-hidden="true">${esc(Array.from(label || "레")[0] || "레")}${avatarImgHtml(pic)}</span>`;
  const snip = (s: string, n = 40) => { const one = String(s || "").replace(/\s+/g, " ").trim(); const a = Array.from(one); return a.slice(0, n).join("") + (a.length > n ? "…" : ""); };
  const plainOf = new Map<string, string>(); // 서명 확인은 글마다 한 번
  /** 약속·친구 쪽지는 사람 말 한 줄만(표시 줄의 기호는 보이지 않는다). 다른 카드(문서·장부)도 첫 줄만. */
  const plain = (text: string) => {
    if (friendNoteOf(text)) return t(text.split("\n")[0]);
    if (isPromiseMessage(text)) {
      let line = plainOf.get(text);
      if (line === undefined) {
        const f = promiseOfMessage(text);
        // 서명이 안 맞는 가짜는 카드가 아니다 — 사람이 쓴 글은 다 보이고 기호 줄만 뺀다.
        line = f ? `${t("약속")} · ${f.card.what}` : saidOfMessage(text) ? t(text.split("\n")[0]) : text.split("\n").filter((x) => !/^rv[a-z-]+:v\d+:/.test(x)).join("\n");
        if (plainOf.size > 400) plainOf.clear();
        plainOf.set(text, line);
      }
      return line;
    }
    return text.replace(/\n새 레이븐볼트에서[^\n]*\nrv[a-z-]+:v\d+:[^\n]*$/, "");
  };
  const lineOf = (m: DmMsg, n = 40) => m.photo ? t("사진") : m.doc ? t("파일") : snip(plain(m.text).replace(/:ravi_[a-z]+:/g, t("이모티콘")), n);
  const lastLine = (m: DmMsg) => (m.from === d.me() ? `${t("나")}: ` : "") + lineOf(m);
  const face = { avatar: (p: string) => avatar(p, d.nameOf(p), false, d.pictureOf?.(p) || ""), name: d.nameOf, tail: d.tail, tag: (p: string) => authorChipHtml(d.nameOf(p), p, true) };

  function markRead(key: string, at: number) {
    if (!key || !(at > 0)) return;
    if ((read[key] ?? 0) >= at) return;
    read[key] = at;
    // 오래 쓴 기록이 쌓이지 않게 최근 500개만.
    const keys = Object.keys(read);
    if (keys.length > 500) { keys.sort((a, b) => read[a] - read[b]).slice(0, keys.length - 500).forEach((k) => delete read[k]); }
    save(READ_KEY, read);
  }

  // ── 왼쪽 칸 ───────────────────────────────────────────────────────
  function paintSide() {
    for (const s of ["friends", "chats", "square"] as Side[]) {
      const b = document.getElementById(`tk-side-${s}`);
      b?.setAttribute("aria-selected", String(side === s));
    }
    $("tk-chats").hidden = side !== "chats";
    $("tk-friends").hidden = side !== "friends";
    $("tk-squarebox").hidden = side !== "square";
    $("tk-newdm").hidden = side === "square";
    $("tk-friendinvite").hidden = side === "square";
    const total = threads.reduce((n, th) => n + (th.unread > 0 ? 1 : 0), 0) + asks.length;
    const badge = $("tk-side-chats-n");
    badge.textContent = unreadBadge(total);
    badge.hidden = !total;
    if (side === "chats") paintChats();
    if (side === "friends") void paintFriends();
    applyFilter();
  }

  function rowHtml(r: ChatRow): string {
    const on = open ? r.key === open.key : r.kind === "room" && d.roomOpen() === r.room.id;
    const n = unreadBadge(r.unread);
    if (r.kind === "room") {
      return `<button type="button" class="tkc-row${on ? " on" : ""}" data-chat-room="${esc(r.room.id)}">` +
        avatar(r.room.id, r.room.name, true, roomPictureSrc(d.rooms().find((x) => x.id === r.room.id)?.picture)) +
        `<span class="tkc-mid"><span class="tkc-top"><b class="tkc-name" translate="no">${esc(r.room.name)}</b>${roomChipHtml(r.room)}</span>` +
        `<span class="tkc-last" translate="no">${esc((r.from === d.me() ? `${t("나")}: ` : `${d.nameOf(r.from)}: `) + snip(r.text))}</span></span>` +
        `<span class="tkc-side"><time>${esc(listTime(r.at))}</time>${r.unread ? `<span class="tkc-dot" aria-label="${esc(t("새 글"))}"></span>` : ""}</span></button>`;
    }
    const th = r.thread;
    const group = th.kind === "group";
    const name = titleOf(th);
    return `<button type="button" class="tkc-row${on ? " on" : ""}" data-chat-key="${esc(th.key)}">` +
      avatar(group ? th.key : th.with || "", name, group, group ? "" : d.pictureOf?.(th.with || "") || "") +
      `<span class="tkc-mid"><span class="tkc-top"><b class="tkc-name" translate="no">${esc(name)}</b>${group ? `<span class="tkc-kind">${esc(String((th.members || []).length))}</span>` : ""}</span>` +
      `<span class="tkc-last" translate="no">${esc(lastLine(th.last))}</span></span>` +
      `<span class="tkc-side"><time>${esc(listTime(th.last.at))}</time>${n ? `<span class="tkc-n">${esc(n)}</span>` : ""}</span></button>`;
  }

  /** 0.9.62 맨 위 고정 줄 「레이븐볼트 공식 방 · 공식」 — 들어간 적 없어도 늘 보인다(방 번호로 판정, 이름 아님). */
  function officialRowHtml(): string {
    const id = OFFICIAL_MAIN_ROOM;
    if (!id) return "";
    const room = d.rooms().find((x) => x.id === id);
    // 미리보기는 **공식 열쇠가 쓴 글만** — 사칭 글이 공식 줄에 올라오면 이름표가 있어도 위험하다(11-30 지적).
    const fromRelay = roomsLast[id] && isOfficialPubkey(roomsLast[id].from) ? roomsLast[id] : undefined;
    const seenHere = d.officialLast?.();
    const last = [fromRelay, seenHere].filter((x): x is { at: number; text: string } => !!x).sort((a, b) => b.at - a.at)[0];
    const seen = read[roomKey(id)];
    const unread = !!last && seen !== undefined && last.at > seen;
    const on = !open && d.roomOpen() === id;
    const title = t(OFFICIAL_ROOM_TITLE);
    const line = last ? snip(last.text) : t("레이븐볼트 소식과 공지를 여기서 알려 드려요.");
    return `<button type="button" class="tkc-row tkc-official${on ? " on" : ""}" data-chat-room="${esc(id)}" aria-label="${esc(`${title} · ${t("공식")}`)}">` +
      avatar(id, title, true, roomPictureSrc(room?.picture)) +
      // 네온 합의(11-30): 이 줄만 시각을 둘째 줄 오른쪽으로 내린다 — 첫 줄은 이름 + 「공식」이 잘리지 않게 다 쓴다.
      `<span class="tkc-mid"><span class="tkc-top"><b class="tkc-name">${esc(title)}</b>${officialChipHtml("room")}</span>` +
      `<span class="tkc-lastrow"><span class="tkc-last" translate="no">${esc(line)}</span>` +
      `${last ? `<time>${esc(listTime(last.at))}</time>` : ""}${unread ? `<span class="tkc-dot" aria-label="${esc(t("새 글"))}"></span>` : ""}</span></span></button>`;
  }

  function paintChats() {
    const box = $("tk-chats");
    // 공식 방은 고정 줄에만 — 아래 목록에서는 뺀다(같은 방이 두 번 보이지 않게).
    const rows = chatRows(threads, d.rooms(), roomsLast, read, d.me(), d.muted()).filter((r) => !(r.kind === "room" && isOfficialRoomId(r.room.id)));
    // 알릴 것이 있을 때만 한 줄(넘치면 「…」 · 얹으면 전체).
    const noteKey = samePerson === false
      ? "이 컴퓨터의 이야기 이름이 폰과 다릅니다(옛 방식 열쇠). 폰에서 보낸 쪽지는 여기 안 보일 수 있어요 — 「내 이름」에서 같은 이름으로 바꿀 수 있어요."
      : !reached ? "바깥 릴레이에 닿지 못해 이 컴퓨터에 둔 쪽지만 보입니다." : "";
    const note = noteKey ? `<p class="tkc-note" title="${esc(t(noteKey))}">${copyHtml(noteKey)}</p>` : "";
    box.innerHTML = note + asksHtml(asks, face, (m) => lineOf(m)) + officialRowHtml() +
      (rows.length ? rows.map(rowHtml).join("") : asks.length || strangers.length ? "" : `<p class="tkc-empty">${copyHtml("아직 대화가 없어요.")}</p>`) + unknownHtml([...asks.slice(3), ...strangers], strangersOpen, face);
    wireFriend(box);
    document.getElementById("tkx-unknown")?.addEventListener("click", () => { strangersOpen = !strangersOpen; paintChats(); document.getElementById("tkx-unknown")?.focus({ preventScroll: true }); });
    box.querySelectorAll<HTMLElement>("[data-chat-key]").forEach((b) => {
      b.onclick = () => { const th = threads.find((x) => x.key === b.dataset.chatKey); if (th) void openThread({ key: th.key, with: th.with || "", members: th.members || [], subject: th.subject || "" }); };
    });
    box.querySelectorAll<HTMLElement>("[data-chat-room]").forEach((b) => {
      b.onclick = () => { const id = String(b.dataset.chatRoom || ""); close(false); talkIdle(false); markRead(roomKey(id), roomsLast[id]?.at || 0); d.openRoom(id); paintChats(); };
    });
    applyFilter();
  }

  /** 친구 요청 단추들(목록·대화 안 같은 모양). */
  function wireFriend(box: HTMLElement) {
    const on = (k: string, f: (p: string, b: HTMLButtonElement) => void) => box.querySelectorAll<HTMLButtonElement>(`[data-${k}]`).forEach((b) => { b.onclick = () => f(String(b.getAttribute(`data-${k}`)), b); });
    on("fopen", (p) => void openThread({ key: p, with: p, members: [], subject: "" }));
    on("fyes", (p, b) => void befriend(p, b, true));
    on("fask", (p, b) => void befriend(p, b, false));
    on("fno", (p) => {
      refuseFriend(d.me(), p);
      if (open?.key === p) { close(false); d.repaint(); setSide("chats"); talkIdle(true); } // 목록에서 거절하면 보고 있던 다른 대화는 그대로
      void refresh(true);
    });
  }
  /** 받기(yes) 또는 부탁하기 — 친구 목록에 먼저 넣고(실패하면 여기서 멈춘다) 쪽지 한 통. */
  async function befriend(p: string, b: HTMLButtonElement, yes: boolean) {
    b.disabled = true;
    const say = (x: string) => { $("tk-note").innerHTML = x ? `<span class="danger">${esc(x)}</span>` : ""; };
    say("");
    try {
      const ask = [...asks, ...strangers].find((a) => a.thread.with === p)?.id || friendThread((msgs.get(p) || []).filter((m) => !m.id.startsWith("pending:")), d.me(), p).ask?.id || "";
      const text = yes ? encodeFriendYes(ask) : encodeFriendAsk(inviteFor(p));
      await d.follow(p);
      friends = (friends ?? new Set()).add(p);
      const o = open && open.key === p ? open : { key: p, with: p, members: [], subject: "" };
      asks = asks.filter((a) => a.thread.with !== p); strangers = strangers.filter((a) => a.thread.with !== p);
      if (open !== o) await openThread(o);
      await deliver(o, { text });
      (document.getElementById("tk-text") as HTMLTextAreaElement | null)?.focus({ preventScroll: true });
    } catch (e) { b.disabled = false; say(d.errText(e)); }
  }

  async function paintFriends() {
    const box = $("tk-friends");
    const people = new Set<string>();
    const fol = await d.follows().catch(() => null);
    fol?.forEach((p) => people.add(p));
    for (const th of threads) if (th.kind === "dm" && th.with && th.with !== d.me()) people.add(th.with);
    const list = [...people].filter((p) => HEX64.test(p) && !d.muted().includes(p));
    await d.loadNames(list).catch(() => {});
    if (side !== "friends") return;
    list.sort((a, b) => d.nameOf(a).localeCompare(d.nameOf(b), "ko"));
    box.innerHTML =
      (list.length
        ? list.map((p) => `<div class="tkc-row tkc-friend">` + avatar(p, d.nameOf(p)) +
            `<button type="button" class="tkc-mid tkc-who" data-friend="${esc(p)}"><span class="tkc-top"><b class="tkc-name" translate="no">${esc(d.nameOf(p))}</b></span>` +
            `</button>` +
            `<button type="button" class="tkc-dm" data-friend-dm="${esc(p)}">${copyHtml("쪽지")}</button></div>`).join("")
        : `<p class="tkc-empty">${copyHtml("아직 친구가 없어요.")}</p>`);
    box.querySelectorAll<HTMLElement>("[data-friend-dm]").forEach((b) => { b.onclick = () => { setSide("chats"); void openThread({ key: String(b.dataset.friendDm), with: String(b.dataset.friendDm), members: [], subject: "" }); }; });
    box.querySelectorAll<HTMLElement>("[data-friend]").forEach((b) => { b.onclick = () => d.showPerson(String(b.dataset.friend)); });
    applyFilter();
  }

  function setSide(s: Side) {
    side = s;
    save(SIDE_KEY, s);
    if (s === "square" && (open || $("page-talk").classList.contains("idle"))) d.openSquare(); // main openFeed 가 쪽지를 닫고 머리줄을 광장으로 되돌린다
    paintSide();
  }

  // ── 「+ 새 쪽지」: 아이디(npub)로 1:1 · 여러 사람이면 단톡 ─────────────
  function openNewBox() {
    talkIdle(false);
    const b = $("tk-dmbox");
    b.hidden = false;
    $("tk-dmsay").textContent = "";
    paintDmBox();
    ($("tk-dmto") as HTMLInputElement).focus();
  }
  function paintDmBox() {
    $("tk-dmsame").textContent = samePerson === false
      ? t("⚠️ 이 컴퓨터의 이야기 이름은 옛 방식이라 폰·웹 지갑과 다른 이름입니다. 상대에게는 처음 보는 이름으로 보일 수 있어요.")
      : t("같은 12단어를 쓰면 폰·웹 지갑과 같은 이름으로 오가고, 폰에서 주고받은 쪽지도 여기 보입니다.");
  }
  async function startFromBox() {
    const raw = ($("tk-dmto") as HTMLInputElement).value;
    const subject = ($("tk-dmsubject") as HTMLInputElement).value.trim();
    const link = friendLinkIn(raw);
    const ids = link ? [link.npub] : raw.split(/[\s,]+/).map((s) => s.trim().replace(/^nostr:/, "")).filter(Boolean);
    if (!ids.length) { $("tk-dmsay").textContent = t("받는 사람의 이야기 아이디(npub1…)를 붙여 넣어 주세요."); return; }
    try {
      const pubs: string[] = await d.invoke("talk_dm_peers", { ids });
      const others = [...new Set(pubs)].filter((p) => p !== d.me());
      if (!others.length) { $("tk-dmsay").textContent = t("나에게 쓰는 쪽지는 「나」 대화에 남습니다."); }
      if (link && others[0]) rememberInvite(others[0], link.k);
      $("tk-dmbox").hidden = true;
      ($("tk-dmto") as HTMLInputElement).value = "";
      ($("tk-dmsubject") as HTMLInputElement).value = "";
      if (others.length <= 1) return void openThread({ key: others[0] || d.me(), with: others[0] || d.me(), members: [], subject: "" });
      const members = [...new Set([d.me(), ...others])].sort();
      if (members.length > 30) { $("tk-dmbox").hidden = false; $("tk-dmsay").textContent = t("단톡은 30명까지예요."); return; }
      const key: string = await d.invoke("talk_dm_group_key", { members });
      void openThread({ key, with: "", members, subject });
    } catch (e) {
      $("tk-dmsay").textContent = d.errText(e);
    }
  }

  // ── 가운데: 한 대화 ────────────────────────────────────────────────
  function headFor(o: Open) {
    const group = o.members.length > 2;
    const name = titleOf(o);
    setCopyText($("tk-title"), () => name || t("쪽지"));
    setCopyText($("tk-dmchip"), () => group ? tf("암호 단톡 · {0}명만 읽어요", o.members.length) : t("암호 쪽지 · 두 사람만 읽어요"));
    $("rv-person-name").textContent = name;
    setCopyText($("rv-person-sub"), () => group ? tf("암호 단톡 · {0}명", o.members.length) : t("암호 쪽지 · 두 사람만 읽어요"));
    const initial = Array.from(name || "쪽")[0] || "쪽";
    for (const av of [$("rv-person-avatar"), $("tk-headav")]) {
      av.dataset.initial = initial;
      av.style.setProperty("--h", String(d.hue(group ? o.key : o.with)));
      setAvatarPicture(av, group ? "" : d.pictureOf?.(o.with) || "");
    }
    $("rv-person-key").textContent = group ? o.members.join("\n") : o.with;
    if (!group && HEX64.test(o.with) && o.with !== d.me()) d.showPerson(o.with);
    else $("rv-person-badges").hidden = true;
  }

  async function openThread(o: Open) {
    if (open?.key !== o.key) d.reply.set(null);
    open = o; promises = null;
    void d.follows().then((f) => { if (!f) return; friends = f; if (open === o) paintThread(); }, () => {});
    switchDraft(dmDraft(o.key));
    talkIdle(false);
    const page = $("page-talk");
    page.classList.add("dmon");
    page.classList.toggle("tkx-self", o.with === d.me());
    page.classList.remove("feedon");
    $("tk-feedtabs").hidden = true;
    const list = $("tk-list");
    list.classList.remove("feedmode", "feedcards");
    list.dataset.loaded = `dm:${o.key}`;
    $("tk-new-messages").hidden = true;
    const ta = $("tk-text") as HTMLTextAreaElement;
    ta.placeholder = t("쪽지");
    setCopyText($("tk-send"), () => t("보내기"));
    const names = o.members.length ? o.members : [o.with];
    await d.loadNames(names).catch(() => {});
    if (open !== o) return;
    headFor(o);
    paintSide();
    if (msgs.has(o.key)) paintThread();
    else list.innerHTML = `<div class="meta" style="margin:auto">${copyHtml("쪽지를 여는 중…")}</div>`;
    await readThread(true);
    await readThread(false);
    ta.focus();
  }

  async function readThread(local: boolean) {
    const o = open;
    if (!o) return;
    try {
      const r = await d.invoke<any>("talk_dm_read", { key: o.key, local });
      if (open !== o) return;
      if (typeof r?.same_as_wallet === "boolean") samePerson = r.same_as_wallet;
      const got: DmMsg[] = Array.isArray(r?.messages) ? r.messages : [];
      // 방금 보낸(아직 답이 없는) 것은 남긴다.
      const before = msgs.get(o.key), pending = (before || []).filter((m) => m.id.startsWith("pending:"));
      // 보고 있는 대화에 방금 온 글만(대화를 처음 열 때 읽는 지난 글에는 울리지 않는다).
      if (before && document.hasFocus()) {
        const had = new Set(before.map((m) => m.id)), since = Math.floor(Date.now() / 1000) - 60;
        if (got.some((m) => m.from !== d.me() && m.at >= since && !had.has(m.id))) d.sound?.("receive");
      }
      msgs.set(o.key, [...got, ...pending.filter((p) => !got.some((m) => m.from === p.from && m.at === p.at && m.text === p.text && !p.photo))]);
      reacts.set(o.key, Array.isArray(r?.reactions) ? r.reactions : []);
      if (!local) reached = r?.reached !== false;
      const lastSubject = [...got].reverse().find((m) => m.subject)?.subject;
      if (lastSubject && lastSubject !== o.subject) { o.subject = lastSubject; headFor(o); }
      const memb = [...got].reverse().find((m) => (m.members || []).length > 2)?.members;
      if (memb && !o.members.length) o.members = memb;
      await d.loadNames([...new Set(got.map((m) => m.from))]).catch(() => {});
      if (open !== o) return;
      paintThread();
      const lastIn = got.filter((m) => m.from !== d.me()).reduce((a, m) => Math.max(a, m.at), 0);
      if (lastIn) { markRead(o.key, lastIn); known.set(o.key, Math.max(known.get(o.key) || 0, lastIn)); }
      const th = threads.find((x) => x.key === o.key);
      if (th) { th.unread = 0; paintSide(); }
    } catch (e) {
      if (open === o && !msgs.has(o.key)) $("tk-list").innerHTML = `<p class="meta danger">${esc(d.errText(e))}</p>`;
    }
  }

  function paintThread() {
    const o = open;
    if (!o) return;
    const box = $("tk-list");
    const wasBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80 || box.dataset.dmPainted !== o.key;
    const me = d.me(), group = o.members.length > 2, other = o.with, pend = (m: DmMsg) => m.id.startsWith("pending:"), failedOf = (m: DmMsg) => m.id.startsWith("pending:x:");
    const sorted = [...(msgs.get(o.key) || [])].sort((a, b) => a.at - b.at);
    const list = group ? sorted : [...withoutFakeYes(sorted, [me])];
    const byId = new Map(list.map((m) => [m.id, m]));
    // ── 친구 맺기(1:1 만) ──
    const friendIn = group || other === me ? null : friendThread(list, me, other);
    const asking = friendIn && friends ? requestKind({ ...friendIn, talked: false }, { friend: friends.has(other), refused: refusedOf(me).includes(other), iWrote: false, mine: (k) => mineTokens.has(k) }) : null;
    const offer = !!friendIn && !!friends && !asking && !friends.has(other) && !friendIn.mine && !isOfficialPubkey(other) && (!!inviteFor(other) || !list.length);
    const top = asking ? askCardHtml(other, asking === "invited", face) : offer ? offerCardHtml(other, face) : "";
    // ── 약속 카드(1:1 만) — 못 보낸 답은 계산에 넣지 않는다 ──
    promises = friendIn ? readPromises(list.filter((m) => !failedOf(m)), (m) => m.from, [me, other], Math.floor(Date.now() / 1000)) : null;
    const sending = list.some((m) => pend(m) && !failedOf(m) && isPromiseMessage(m.text));
    const cardRow = new Map<string, string>();
    promises?.cards.forEach((f, id) => cardRow.set(f.hash, id));
    const who = titleOf(o), chip = promiseChip(list);
    const counts = tally(reacts.get(o.key) || [], me);
    if (!list.length) {
      box.innerHTML = top || `<div class="tkc-start">${copyHtml("아직 주고받은 쪽지가 없어요.")}</div>`;
      wireFriend(box);
      box.dataset.dmPainted = o.key;
      $("tk-new-messages").hidden = true;
      return;
    }
    const day = (at: number) => new Date(at * 1000).toDateString();
    // 말풍선으로 그리지 않는 줄(카드·알림 한 줄·숨긴 답) — 앞뒤 말풍선을 잇지 않는다.
    const special = (m: DmMsg) => failedOf(m) ? isPromiseMessage(m.text) || !!friendNoteOf(m.text) : !!promises?.cards.has(m.id) || !!promises?.hidden.has(m.id) || (!group && !!friendNoteOf(m.text));
    // 0.9.60 상대가 보낸 첫 쪽지 위에 한 줄 — 한 대화에 한 번(받는 쪽 사기 예방).
    const firstIn = list.findIndex((m) => m.from !== me);
    box.innerHTML = list.map((m, i) => {
      const mine = m.from === me;
      const prev = list[i - 1], next = list[i + 1];
      const sep = !prev || day(prev.at) !== day(m.at) ? `<div class="daysep">${esc(dayPillText(m.at * 1000))}</div>` : "";
      // 0.9.62 1:1 첫 쪽지(공식 열쇠가 아닌 사람)는 「운영자는 먼저 쪽지를 보내지 않고, 복구 단어를 절대 묻지 않아요」 고정 한 줄.
      const safety = i === firstIn ? `<div class="tkc-safety" role="note">${copyHtml(o.members.length <= 2 && !isOfficialPubkey(m.from) ? FIRST_DM_LINE : NEVER_ASKS)}</div>` : "";
      const pending = pend(m), failed = failedOf(m);
      const retry = `<button type="button" class="tstamp rv-send-status tkc-retry" data-retry="${esc(m.id)}">${copyHtml("못 보냈어요 · 다시 보내기")}</button>`;
      if (special(m)) {
        if (failed) return `${sep}${safety}<div class="tkx-center"><span class="tkx-line" translate="no">${esc(plain(m.text))}</span>${retry}</div>`;
        const card = promises?.cards.get(m.id);
        if (card) return sep + safety + cardHtml(m.id, card, promises!, me, who, sending);
        const said = mine ? undefined : promises?.latest.get(m.id);
        if (said && cardRow.has(said.h)) return sep + safety + saidHtml(said.do, promises!.cards.get(cardRow.get(said.h)!)!.card.what, who, cardRow.get(said.h)!);
        return sep + safety + (friendIn ? friendLineHtml(m, friendIn, me, who, !!asking) : "");
      }
      const joined = !sep && prev && !special(prev) && prev.from === m.from && m.at - prev.at < 이음;
      // 남의 말 무리마다 얼굴·이름 한 번(카톡 PC 처럼 1:1 도). 이어 쓴 말에는 안 단다.
      const head = mine || joined ? ""
        : `<div class="who" style="--h:${d.hue(m.from)}" data-person="${esc(m.from)}"><span class="rv-avatar" aria-hidden="true">${esc(Array.from(d.nameOf(m.from))[0] || "레")}${avatarImgHtml(d.pictureOf?.(m.from) || "")}</span> <span translate="no">${esc(d.nameOf(m.from))}</span>${authorChipHtml(d.nameOf(m.from), m.from, i === firstIn || isRiskyText(m.text))}</div>`;
      // 0.9.62 시각 묶음은 같은 사람·같은 분만(talk-time.ts). 보내는 중인 글은 묶음에 안 넣는다.
      const showClock = !(next && !pend(next) && !special(next) && sameClockGroup({ who: m.from, ms: m.at * 1000 }, { who: next.from, ms: next.at * 1000 }));
      const clock = failed ? retry
        : pending ? `<time class="tstamp rv-send-status">${copyHtml("보내는 중…")}</time>`
        : showClock ? clockHtml(m.at * 1000, mine, esc) : "";
      const src = m.reply ? byId.get(m.reply) : undefined;
      const quote = !m.reply ? "" : src ? `<button type="button" class="tkx-quote" data-pgo="${esc(src.id)}" translate="no"><b>${esc(src.from === me ? t("나") : d.nameOf(src.from))}</b>${esc(lineOf(src, 60))}</button>` : `<span class="tkx-quote">${copyHtml("지난 글에 답했어요")}</span>`;
      const text = plain(m.text);
      const body = m.photo ? photoHtml(m, mine || !!friends?.has(m.from) || group && list.some((x) => x.from === me) || !!friendIn && list.some((x) => x.from === me && !friendNoteOf(x.text))) : m.doc ? `<span class="tkc-photo">${copyHtml("파일 — 지금은 폰에서 볼 수 있어요")}</span>` : d.bodyHtml(text);
      const marks = counts.get(m.id);
      const chips = marks ? `<span class="tkx-reacts">${marks.map((c) => `<button type="button" class="tkx-react${c.mine ? " on" : ""}" data-react="${esc(c.emoji)}" data-rid="${esc(m.id)}" aria-pressed="${c.mine}" aria-label="${esc(tf("공감 {0} {1}명", c.emoji, c.count))}">${esc(c.emoji)}<b>${c.count}</b></button>`).join("")}</span>` : "";
      // 보내는 중·못 보낸 글도 단추 자리는 비워 둔다 — 안 그러면 보낸 순간 말풍선이 옆으로 튄다.
      const more = pending ? `<span class="tkc-hold" aria-hidden="true"></span>` : `<button type="button" class="tkx-more" data-more="${esc(m.id)}" aria-label="${esc(t("공감·답장"))}" title="${esc(t("공감·답장"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c.9 1.3 2.1 2 3.5 2s2.6-.7 3.5-2M9 9.5v.5M15 9.5v.5"/></svg></button>`;
      return sep + safety + head +
        `<div class="line${mine ? " me" : ""}${joined ? " cont" : ""}${pending && !failed ? " pending" : ""}${failed ? " tkc-failed" : ""}${marks ? " tkx-hasreact" : ""}" title="${esc(exactText(m.at * 1000))}"><div class="bub${mine ? " me" : ""}${m.photo ? " tkx-pic" : !m.doc && !m.reply && d.stickerOnly(text) ? " stk" : ""}" data-dm="${esc(m.id)}" data-author="${esc(m.from)}" data-at="${m.at * 1000}">${quote}${body}${chips}</div>${more}${clock}</div>` + (chip?.id === m.id ? chipHtml(m.id) : "");
    }).join("") + top;
    wireFriend(box);
    box.dataset.dmPainted = o.key;
    if (wasBottom) box.scrollTop = box.scrollHeight;
    unreadPill(box, list.map((m) => m.id), wasBottom, `dm:${o.key}`);
    void fillPreviews(box); // 11-13 링크 미리보기(우리 서버만)
    box.querySelectorAll<HTMLElement>("[data-retry]").forEach((b) => {
      b.onclick = () => {
        const id = String(b.dataset.retry);
        const arr = msgs.get(o.key) || [];
        const m = arr.find((x) => x.id === id);
        if (!m) return;
        msgs.set(o.key, arr.filter((x) => x.id !== id));
        // 처음 누른 때(at)를 그대로 — 첫 번이 사실은 닿았어도 같은 번호라 상대에게 두 번 안 보인다.
        void deliver(o, { text: m.text, reply: m.reply, at: m.at, photo: kept.get(id) });
        kept.delete(id);
      };
    });
    eye?.disconnect();
    eye = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { eye?.unobserve(e.target); loadPhoto(d.invoke, String((e.target as HTMLElement).dataset.pic), fillPhoto); } }), { root: box, rootMargin: "300px 0px" });
    box.querySelectorAll<HTMLElement>("[data-pic]").forEach(wirePhoto);
    box.querySelectorAll<HTMLElement>("[data-pgo]").forEach((b) => { b.onclick = () => showMsg(String(b.dataset.pgo)); });
    box.querySelectorAll<HTMLElement>("[data-react]").forEach((b) => { b.onclick = () => void react(String(b.dataset.rid), String(b.dataset.react)); });
    box.querySelectorAll<HTMLElement>("[data-pchip]").forEach((b) => { b.onclick = () => openPromise(chip?.guess ?? null, String(b.dataset.pchip)); });
    box.querySelectorAll<HTMLButtonElement>("[data-pact]").forEach((b) => { b.onclick = () => void cardAct(String(b.dataset.pcard), JSON.parse(String(b.dataset.pact)) as CardAct, b); });
  }

  /** 사진은 **보이는 것만** 받고, 받으면 그 칸만 바꾼다. 대화를 통째로 다시 그리면 사진이 많을 때 창이 멈춘다(01-01 검토). */
  let eye: IntersectionObserver | null = null;
  function wirePhoto(b: HTMLElement) {
    const id = String(b.dataset.pic);
    if (b.dataset.auto === "1") eye?.observe(b);
    b.onclick = () => {
      const u = photoUrl(id);
      if (u) return zoomPhoto(u, t("사진"), t("닫기"));
      forgetPhoto(id); b.classList.add("wait"); loadPhoto(d.invoke, id, fillPhoto);
    };
  }
  function fillPhoto(id: string) {
    const b = $("tk-list").querySelector<HTMLElement>(`[data-pic="${CSS.escape(id)}"]`), m = open && (msgs.get(open.key) || []).find((x) => x.id === id);
    if (!b || !m) return;
    const hold = document.createElement("template");
    hold.innerHTML = photoHtml(m, false);
    const now = hold.content.firstElementChild as HTMLElement;
    b.replaceWith(now); wirePhoto(now);
  }
  /** 사진 칸 — 크기를 알면 받기 전에도 같은 자리를 잡는다. 모르는 사람이 보낸 사진은 누를 때만 받는다. */
  function photoHtml(m: DmMsg, auto: boolean): string {
    if (m.closed) return `<span class="tkc-photo">${copyHtml("이 창에서는 열 수 없는 사진이에요")}</span>`;
    const k = m.width && m.height ? Math.min(1, 320 / m.width, 360 / m.height) : 0, w = k ? Math.max(120, Math.round(m.width! * k)) : 260, h = k ? Math.max(80, Math.round(m.height! * k)) : 190;
    const u = photoUrl(m.id), size = `style="width:${w}px;aspect-ratio:${w}/${h}"`;
    if (u) return `<button type="button" class="tkx-photo" data-pic="${esc(m.id)}" ${size} aria-label="${esc(t("사진 크게 보기"))}"><img src="${esc(u)}" alt=""></button>`;
    return `<button type="button" class="tkx-photo empty${u === undefined && auto ? " wait" : ""}" data-pic="${esc(m.id)}" ${size}${u === undefined && auto ? ' data-auto="1"' : ""}>${copyHtml(u === "" ? "사진을 받지 못했어요 · 다시 받기" : auto ? "사진을 여는 중…" : "사진 · 눌러서 보기")}</button>`;
  }
  /** 그 글로 굴려 가서 잠깐 밝힌다. */
  function showMsg(id: string) {
    const b = $("tk-list").querySelector<HTMLElement>(`[data-dm="${CSS.escape(id)}"], [data-pid="${CSS.escape(id)}"]`);
    if (!b) return;
    b.scrollIntoView({ block: "center" });
    b.classList.add("tk-flash");
    setTimeout(() => b.classList.remove("tk-flash"), 1800);
  }
  /** 내가 방금 쓴 글에서 찾은 약속 하나(이 컴퓨터 안에서만 읽는다 · 우리말만). */
  function promiseChip(list: DmMsg[]) {
    for (const m of list.slice(-4).reverse()) {
      if (promises?.cards.has(m.id) || noChip.has(m.id)) return null;
      if (m.from !== d.me() || m.photo || m.doc || m.id.startsWith("pending:") || Date.now() / 1000 - m.at > 43_200 || isPromiseMessage(m.text)) continue;
      const guess = findPromise(m.text, new Date());
      if (guess) return { id: m.id, guess };
    }
    return null;
  }
  /** 약속 만들기 창. 단톡이면 사람을 고르고, 그 사람과의 대화로 한 장씩 간다. */
  function openPromise(guess: ReturnType<typeof findPromise> = null, from = "") {
    const o = open, me = d.me();
    if (!o || o.with === me) return;
    const group = o.members.length > 2;
    openPromiseSheet({
      me, other: group ? "" : o.with, name: group ? "" : titleOf(o), guess, people: group ? o.members.filter((p) => p !== me).map((p) => ({ pub: p, name: d.nameOf(p) })) : undefined,
      onSend: async (cards) => {
        // 모두 서명한 뒤에 보낸다 — 하나라도 잘못되면 아무에게도 안 간다.
        const out: { to: string; text: string }[] = [];
        for (const c of cards) out.push({ to: c.b, text: await promiseText(d.invoke, me, c) });
        if (from) noChip.add(from);
        if (!group) return void deliver(o, { text: out[0].text });
        void Promise.all(out.map((x) => deliver({ key: x.to, with: x.to, members: [], subject: "" }, { text: x.text }))).then((ok) => {
          if (open !== o) return;
          const names = (y: boolean) => out.filter((_, i) => ok[i] === y).map((x) => d.nameOf(x.to)).join(", ");
          const [went, left] = [names(true), names(false)];
          $("tk-note").innerHTML = (went ? esc(tf("{0}에게 보냈어요. 약속은 각자와의 대화에 있어요.", went)) : "") + (left ? ` <span class="danger">${esc(tf("{0}에게는 못 보냈어요. 그 사람과의 대화에서 「다시 보내기」를 눌러 주세요.", left))}</span>` : "");
        });
      },
    });
  }
  async function cardAct(id: string, a: CardAct, b: HTMLButtonElement) {
    const o = open, f = promises?.cards.get(id), me = d.me();
    if (!o || !f) return;
    if (a.act === "say") {
      b.disabled = true;
      try { const text = await sayText(d.invoke, me, f, a.say); cardAnswered(f.hash); await deliver(o, { text, sound: a.say === "agree" || a.say === "yes" ? "done" : "send" }); }
      catch (e) { b.disabled = false; $("tk-note").innerHTML = `<span class="danger">${esc(d.errText(e))}</span>`; }
    } else if (a.act === "move") {
      openPromiseSheet({ me, other: o.with, name: titleOf(o), edit: f, again: a.again, onSend: async ([c]) => { const text = await promiseText(d.invoke, me, c); void deliver(o, { text }); } });
    } else if (cardFold(f.hash, a.act)) paintThread();
  }
  /** 공감 — 누르는 즉시 그려 두고 보낸다. 못 보내면 되돌리고 말한다. */
  async function react(id: string, emoji: string) {
    const o = open;
    if (!o) return;
    const was = reacts.get(o.key) || [], me = d.me();
    if (tally(was, me).get(id)?.some((c) => c.mine && c.emoji === emoji)) return;
    const mark: Reaction = { id: `local:${Date.now()}`, from: me, target: id, emoji, at: Number.MAX_SAFE_INTEGER };
    reacts.set(o.key, [...was, mark]); paintThread();
    const drop = () => (reacts.get(o.key) || []).filter((r) => r !== mark);
    try {
      const r = await d.invoke<any>("talk_dm_react", { id, emoji });
      reacts.set(o.key, r?.reaction?.id ? [...drop().filter((x) => x.id !== r.reaction.id), r.reaction] : drop());
    } catch (e) { reacts.set(o.key, drop()); $("tk-note").innerHTML = `<span class="danger">${esc(d.errText(e))}</span>`; }
    if (open === o) paintThread();
  }
  function replyTo(id: string) {
    const m = open && (msgs.get(open.key) || []).find((x) => x.id === id);
    if (m) d.reply.set({ id, pub: m.from, who: m.from === d.me() ? t("나") : d.nameOf(m.from), snip: lineOf(m, 40) });
  }

  /** again = 「다시 보내기」로 보내는 옛 글. 없으면 입력칸의 글을 보낸다. */
  async function send(again?: string): Promise<void> {
    const o = open;
    if (!o) return;
    const box = $("tk-text") as HTMLTextAreaElement;
    const text = (again ?? box.value).trim();
    if (!text) return;
    // 0.9.60 복구 단어처럼 보이면 한 번 묻는다(기본 「보내지 않기」 — 글은 칸에 그대로 둔다).
    const stop = d.seedGuard ? !(await d.seedGuard(text)) : false;
    if (stop || open !== o) {
      // 다시 보내기를 그만뒀으면 그 글을 「못 보냈어요」로 되돌려 둔다(잃어버리지 않게).
      if (again !== undefined) {
        msgs.set(o.key, [...(msgs.get(o.key) || []), { id: `pending:x:${Date.now()}`, from: d.me(), to: o.with, at: Math.floor(Date.now() / 1000), text, wrap: "" }]);
        if (open === o) paintThread();
      }
      return;
    }
    const reply = again === undefined ? d.reply.get() : "";
    if (again === undefined) { box.value = ""; box.style.height = "auto"; d.reply.set(null); }
    await deliver(o, { text, reply });
  }

  /** 한 통 보내기 — 글·약속·친구 쪽지·사진이 모두 이 길로 간다. 누른 즉시 그리고, 못 보내면 그 자리에 「다시 보내기」. */
  async function deliver(o: Open, x: { text?: string; reply?: string; at?: number; photo?: Ready; sound?: "send" | "done" }): Promise<boolean> {
    d.sound?.(x.sound || "send");
    const to = o.members.length > 2 ? o.members.filter((m) => m !== d.me()) : [o.with];
    const temp: DmMsg = { id: `pending:${Date.now()}:${Math.random()}`, from: d.me(), to: to[0] || "", at: x.at ?? Math.floor(Date.now() / 1000), text: x.text || "", wrap: "", ...(x.reply ? { reply: x.reply } : {}), ...(x.photo ? { photo: true, width: x.photo.width, height: x.photo.height } : {}) };
    if (x.photo) keepPhoto(temp.id, x.photo.url);
    msgs.set(o.key, [...(msgs.get(o.key) || []), temp]);
    $("tk-note").textContent = "";
    if (open?.key === o.key) { paintThread(); const list = $("tk-list"); list.scrollTop = list.scrollHeight; }
    const subject = o.members.length > 2 ? o.subject || null : null;
    try {
      const r = x.photo
        ? await d.invoke<any>("talk_dm_photo_send", { to, subject, bytes: Array.from(x.photo.bytes), width: x.photo.width, height: x.photo.height, at: temp.at })
        : await d.invoke<any>("talk_dm_send", { to, text: temp.text, subject, reply: x.reply || null, at: temp.at });
      const arr = (msgs.get(o.key) || []).filter((m) => m.id !== temp.id);
      if (r?.message?.id) { if (x.photo) movePhoto(temp.id, r.message.id); if (!arr.some((m) => m.id === r.message.id)) arr.push(r.message); }
      msgs.set(o.key, arr);
      if (Array.isArray(r?.failed) && r.failed.length) $("tk-note").textContent = tf("{0}명에게는 아직 못 갔어요. 잠시 뒤 다시 보내 주세요.", r.failed.length);
      if (open?.key === o.key) paintThread();
      void refresh(true);
      return true;
    } catch (e) {
      const id = `pending:x:${temp.id}`;
      if (x.photo) { kept.set(id, x.photo); movePhoto(temp.id, id); }
      msgs.set(o.key, (msgs.get(o.key) || []).map((m) => m.id === temp.id ? { ...m, id } : m));
      if (open?.key === o.key) paintThread();
      // 아래에 까닭 한 줄이 생기면 목록이 그만큼 낮아진다 — 맨 아래를 보고 있었으면 못 보낸 글이 가려지지 않게 다시 맨 아래로.
      const list = $("tk-list"), low = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
      $("tk-note").innerHTML = `<span class="danger">${esc(d.errText(e))}</span>`;
      if (low && open?.key === o.key) list.scrollTop = list.scrollHeight;
      return false;
    }
  }
  /** 골라 둔 사진을 줄여 보낸다. 읽지 못하면 false(고른 것을 그대로 둔다). */
  async function sendPhoto(p: DmPhoto): Promise<boolean> {
    const o = open;
    if (!o) return false;
    try {
      const raw = p.path ? new Uint8Array(await d.invoke<ArrayBuffer>("talk_dropped_photo", { path: p.path })) : new Uint8Array(p.bytes || []);
      const photo = await shrinkPhoto(new Blob([raw]));
      void deliver(o, { photo });
      return true;
    } catch (e) { $("tk-note").innerHTML = `<span class="danger">${esc(t(d.errText(e)))}</span>`; return false; }
  }

  /** 쪽지 보기를 닫는다(방·광장으로). repaint=false 면 main 이 곧 다른 방을 그린다. */
  function close(repaint = true) {
    if (!open) return;
    open = null; promises = null;
    d.reply.set(null);
    switchDraft(roomDraft(d.roomOpen()));
    const page = $("page-talk");
    page.classList.remove("dmon");
    setCopyText($("rv-person-sub"), () => t("공개 방 · 누구나 읽을 수 있어요"));
    const list = $("tk-list");
    delete list.dataset.loaded;
    delete list.dataset.dmPainted;
    list.innerHTML = "";
    if (repaint) d.repaint();
  }

  // ── 목록 새로 읽기 · 새 쪽지 알림 ──────────────────────────────────
  async function refresh(local: boolean, quiet = false) {
    if (busy && !local) return;
    if (!local) busy = true;
    try {
      // 0.9.62 공식 방은 들어간 적 없어도 늘 고정 줄에 보이므로 마지막 글도 같이 묻는다.
      const rooms = [...new Set([OFFICIAL_MAIN_ROOM, ...d.rooms().map((r) => r.id)].filter(Boolean))];
      const r = await d.invoke<any>("talk_dm_threads", { local, read, muted: d.muted(), rooms, quiet });
      if (r?.none) return;
      if (typeof r?.same_as_wallet === "boolean") samePerson = r.same_as_wallet;
      if (!local) reached = r?.reached !== false;
      const all: DmThread[] = Array.isArray(r?.threads) ? r.threads : [];
      // 친구 쪽지가 있을 때만 친구 목록·내 초대장을 본다(뒤에서 살필 때 쓸데없는 물음을 만들지 않게).
      const me = d.me() || String(r?.me || ""), tokens = inviteTokens(all, me);
      if (all.some((th) => th.notes?.length)) {
        friends = await d.follows().catch(() => null) ?? friends;
        const ok: boolean[] = tokens.length ? await d.invoke<boolean[]>("talk_friend_mine", { tokens, since: inviteSince(me) }).catch(() => []) : [];
        mineTokens = new Set(tokens.filter((_, i) => ok[i]));
      }
      const sorted = sortThreads(all, { me, friends, refused: refusedOf(me), mine: mineTokens, read });
      threads = sorted.rows; asks = sorted.invited; strangers = sorted.unknown;
      loaded = true;
      roomsLast = r?.rooms_last && typeof r.rooms_last === "object" ? r.rooms_last : {};
      if (open) { const th = threads.find((x) => x.key === open!.key); if (th) th.unread = 0; }
      // 새 쪽지 알림: 처음 한 바퀴는 적기만 한다. 지금 열어 둔 대화는 알리지 않는다(눈으로 본다).
      let fresh = 0, who = "";
      // 내 초대장으로 온 요청은 알리고, 모르는 사람 요청은 조용히 둔다.
      for (const th of [...threads, ...asks.map((a) => a.thread)]) {
        if (th.last.from === d.me()) { known.set(th.key, Math.max(known.get(th.key) || 0, th.last.at)); continue; }
        const was = known.get(th.key) || 0;
        if (primed && th.last.at > was && th.unread > 0 && !(open && open.key === th.key && document.hasFocus())) { fresh++; who = th.kind === "group" ? titleOf(th) : d.nameOf(th.with || ""); }
        known.set(th.key, Math.max(was, th.last.at));
      }
      if (!local) primed = true;
      // 🔴 화면이 안 보일 때(뒤에서 살피기)는 그리지 않는다 — 알릴 것이 있을 때만 그 사람 이름표를 묻는다(memory-budget: 숨은 창은 그리기 IPC 0).
      if (quiet) {
        const th = fresh ? [...threads, ...asks.map((a) => a.thread)].find((x) => x.last.from !== d.me() && x.unread > 0) : undefined;
        if (th) { await d.loadNames(th.kind === "group" ? th.members || [] : [th.with || ""]).catch(() => {}); d.notify(th.kind === "group" ? titleOf(th) : d.nameOf(th.with || ""), fresh); }
        return;
      }
      if (fresh) d.notify(who, fresh);
      await d.loadNames([...threads, ...asks.map((a) => a.thread), ...strangers.slice(0, 30).map((a) => a.thread)].flatMap((th) => th.kind === "group" ? th.members || [] : [th.with || ""]).concat(threads.map((th) => th.last.from))).catch(() => {});
      paintSide();
      if (open && !local) await readThread(true);
    } catch { /* 목록을 못 읽어도 화면은 그대로 둔다 */ }
    finally { if (!local) busy = false; }
  }

  function schedule() {
    clearInterval(tick);
    // 이야기 화면이 보이면 15초, 아니면 60초 — 바깥은 늘 이틀 창만 다시 묻는다(NIP-59 시각 흐림).
    const onTalk = () => document.getElementById("page-talk")?.classList.contains("on") === true;
    let n = 0;
    // 11-23 제미나이 D1: 실시간 구독이 살아 있으면 새 쪽지는 곧바로 온다 — 바퀴는 끊겼을 때 대비로만(1분 · 숨었으면 4분).
    tick = window.setInterval(() => { n++; const every = liveUp() ? 4 : 1; if ((onTalk() && n % every === 0) || n % (4 * every) === 0) void refresh(false, !onTalk()); }, 15_000);
  }
  // 새 쪽지가 오면 곧바로 읽는다(세 릴레이가 같은 글을 줘도 한 번).
  const liveNow = liveDebounce(() => void refresh(false, !(document.getElementById("page-talk")?.classList.contains("on") === true)), 400);
  onTalkLive((ev) => { if (ev.kind === 1059) liveNow(); });

  // ── 묶기 ──────────────────────────────────────────────────────────
  for (const s of ["friends", "chats", "square"] as Side[]) {
    document.getElementById(`tk-side-${s}`)?.addEventListener("click", () => setSide(s));
  }
  $("tk-newdm").addEventListener("click", () => openNewBox());
  $("tk-friendinvite").innerHTML = INVITE_ICON;
  $("tk-friendinvite").addEventListener("click", () => {
    talkIdle(false);
    void openInvite({ invoke: d.invoke, me: d.me(), name: d.nameOf(d.me()), named: d.nameOf(d.me()) !== t("나"), editName: () => $("tk-name").click(), errText: d.errText, sure: d.sure });
  });
  $("tk-promise").insertAdjacentHTML("afterbegin", P_ICON.promise);
  $("tk-promise").addEventListener("click", () => openPromise());
  $("tk-dmstart").addEventListener("click", () => void startFromBox());
  $("tk-dmto").addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") { e.preventDefault(); void startFromBox(); } });
  $("tk-dmgo").addEventListener("click", () => void d.legacyOpen().catch((e) => { $("tk-dmsay").textContent = d.errText(e); }));
  $("tk-list").addEventListener("click", (ev) => {
    if (!open) return;
    const w = (ev.target as HTMLElement | null)?.closest<HTMLElement>(".who[data-person]");
    if (w?.dataset.person) { d.showPerson(w.dataset.person); $("page-talk").classList.add("infoon"); }
  });

  return {
    active: () => !!open,
    /** 「친구 추가」 — 아이디 넣는 칸을 연다. */
    openBox: openNewBox,
    current: () => open?.key || "",
    send: () => send(),
    sendPhoto,
    react: (id: string, emoji: string) => void react(id, emoji),
    replyTo,
    paint: () => { if (open) paintThread(); },
    /** 사람 한 명과 1:1 쪽지를 이 창에서 연다(오른쪽 칸 「쪽지」·「+ 새 쪽지」). */
    openWith: (pk: string) => { setSide("chats"); return openThread({ key: pk, with: pk, members: [], subject: "" }); },
    close,
    /** 「더 보기 › 쪽지」·「+ 새 쪽지」 — 아이디로 시작하는 칸. */
    newBox: () => openNewBox(),
    /** 방 목록이 바뀌었을 때(main talkPaintRooms) — 채팅 목록의 방 줄을 다시 맞춘다. */
    roomsChanged: () => { if (side === "chats") paintChats(); applyFilter(); },
    /** 말풍선 메뉴 「복사」 — 그린 글이 아니라 받은 글자 그대로. */
    textOf: (id: string) => (open ? ((m) => m && (m.photo ? t("사진") : plain(m.text)))((msgs.get(open.key) || []).find((m) => m.id === id)) : undefined),
    roomOpened: (id: string) => { if (id) markRead(roomKey(id), roomsLast[id]?.at || Math.floor(Date.now() / 1000)); if (side === "chats") paintChats(); },
    /** 이야기 화면을 열 때. 먼저 이 컴퓨터 저장분으로 그리고 바깥을 읽는다. */
    start: async () => { paintSide(); await refresh(true); void refresh(false); },
    /** 앱이 켜져 있는 동안 새 쪽지를 살핀다(열쇠가 없으면 아무것도 안 한다). */
    watch: () => { schedule(); window.setTimeout(() => void refresh(false, true), 8_000); },
    /** 라비 「안 읽은 쪽지」 — 안 읽은 대화 수(이 컴퓨터가 읽어 둔 목록 그대로). 아직 못 읽었으면 null. */
    unread: (): number | null => loaded ? threads.reduce((n, th) => n + (th.unread > 0 ? 1 : 0), 0) : null,
    side: () => side,
    setSide: (s: Side) => setSide(s),
  };
}
