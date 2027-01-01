/* 설정 › 「우체국」 카드 + 기존 설치에 한 번 알리기. 뒤쪽 동작: src-tauri/src/post_office.rs
 *
 * 우체국 = 이 컴퓨터가 다른 사람의 잠긴 글(쪽지 겉봉·「나만·친구만」 글·열쇠 꾸러미)을 잠깐 맡았다가 전해 준다.
 * 11-28 대표: 「우체국은 기본으로 작동해야 한다」 — 새 설치·업데이트 모두 켠 채 시작하고, 처음 한 번 한 줄로 알린다(끌 수 있다).
 * 01-02 대표: 「당연히 우체국 되게 해야지」 — 안내를 닫으면 바깥 창구를 연다(도구가 없으면 받는다 · 뒤쪽 outside.rs).
 * 도우미(보통 컴퓨터)는 배터리·종량제·디스크 부족·바깥 주소 없음이면 알리기를 쉰다(뒤쪽 post_core.rs advertise_pause).
 * 「핵심 우체국(운영자)」은 고급 칸에서만 — 고정 주소가 있어야 알리고, 다른 핵심 우체국과 겉봉을 맞춘다.
 * main.ts 는 `wirePostOffice()` 한 줄만 안다. 카드는 #page-settings 에 붙고 settings-nav.ts 가 「일반」 끝으로 옮긴다.
 * style="…" 속성은 쓰지 않는다(CSP nonce) — 모양은 post-office.css.
 */
import { invoke } from "@tauri-apps/api/core";
import { afterRaviLanding } from "./firstrun";
import { copyHtml, setCopyText, t, tf } from "./i18n";
import "./post-office.css";

type Peer = { url: string; pubkey: string };
type Sync = { url: string; connected: boolean; last_sync: number; sent: number; got: number; dropped: number; problem: string | null };
type State = {
  on: boolean; notice: boolean; count: number; bytes: number; outside?: boolean; announced?: boolean;
  /** 처음 안내를 띄울 컴퓨터인가 · 연결 도구가 있나 · 창구를 여는 중인가 · 요금이 드는 망인가(outside.rs). */
  tell?: boolean; tool?: boolean; opening?: boolean; metered?: boolean;
  role?: "helper" | "core"; region?: string; peers?: Peer[]; pause?: string | null; fixed?: boolean; core_sync?: Sync[] | null;
};

export const POST_OFFICE_CARD = "post-office-card";
export const POST_OFFICE_TEXT = "이 컴퓨터가 다른 사람의 잠긴 글을 잠깐 맡았다가 전해 줘요. 내용은 이 컴퓨터도 못 읽어요. 사진·파일은 맡지 않아요. 끄면 맡은 글을 지우고, 내 글만 지켜요.";

/** 처음 한 번 알리는 말. 도구가 아직 없으면 받는다는 것까지 말한다 — 말없이 내려받지 않는다. */
export const POST_OFFICE_NOTICE = "다른 사람들의 채팅이 끊기지 않게, 이 컴퓨터가 잠긴 쪽지를 잠깐 맡았다가 전해 줘요.";
export const POST_OFFICE_NOTICE_SAFE = "쪽지 내용은 볼 수 없어요. 내 대화와 지갑은 그대로예요.";
export const POST_OFFICE_NOTICE_WAIT = "그대로 두면 잠시 뒤 켜져요. 설정에서 끌 수 있어요.";
export const POST_OFFICE_NOTICE_GET = "처음 한 번 연결 도구(약 20~55MB)를 받아요.";
export const POST_OFFICE_DOOR = "바깥 연결을 직접 켜지 않으면 쪽지 창구 하나만 바깥에 열려요. 이 길은 클라우드플레어를 지나가요.";
/** 안내를 이만큼 보여 주고 아무것도 안 누르면 켠 것으로 친다(초). 창이 가려진 동안은 세지 않는다. */
const NOTICE_SECS = 30;

const el = (id: string) => document.getElementById(id);
let state: State | null = null;

/** 「지금 맡은 글 12개 · 0.3MB」 */
export function heldLine(s: State): string {
  if (!s.on) return t("꺼져 있어요");
  const mb = s.bytes / (1024 * 1024);
  return tf("지금 맡은 글 {0}개 · {1}MB", s.count, mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10);
}

/** 알리기를 쉬는 까닭 → 한 줄. */
export function pauseLine(reason: string | null | undefined): string | null {
  switch (reason) {
    case "battery": return t("배터리로 도는 동안은 다른 분들께 알리지 않고 쉬어요. 전원을 꽂으면 다시 알려요.");
    case "metered": return t("데이터 요금이 드는 네트워크라 다른 분들께 알리지 않고 쉬어요.");
    case "spent": return t("오늘 나눠 줄 양을 다 써서 내일까지 쉬어요.");
    case "disk": return t("디스크 여유가 적어 맡는 양을 줄이고 알리기를 쉬어요.");
    case "core-needs-fixed": return t("핵심 우체국은 바뀌지 않는 주소가 있어야 알려요. 바깥 연결에서 테일스케일 고정 주소를 받아 주세요.");
    case "unhealthy": return t("이 컴퓨터 릴레이가 아직 안 떠 있어요. 잠시 뒤 다시 알려요.");
    default: return null;
  }
}

/** 다른 분들이 이 우체국을 찾을 수 있나. */
export function findLine(s: State): string {
  if (!s.outside && s.metered) return pauseLine("metered")!;
  if (!s.outside && s.opening) return t("바깥 창구를 여는 중이에요. 처음에는 도구를 받느라 몇 분 걸려요.");
  if (!s.outside) return t("바깥 주소가 없어 이 컴퓨터 안에서만 우체국이에요. 바깥 연결을 받으면 다른 분들이 찾을 수 있어요.");
  const p = pauseLine(s.pause);
  if (p) return p;
  if (s.announced) return t("다른 분들이 찾을 수 있게 이 우체국을 알렸어요.");
  return t("이 우체국을 알리는 중이에요…");
}

/** 「wss://… 공개키」 한 줄에 하나. 틀린 줄은 버린다(뒤쪽이 다시 검사한다). */
export function parsePeers(text: string): Peer[] {
  return text.split(/\n+/).map((l) => l.trim().split(/\s+/)).filter((x) => x.length >= 2 && /^wss:\/\//i.test(x[0]) && /^[0-9a-f]{64}$/i.test(x[1]))
    .map(([url, pubkey]) => ({ url, pubkey: pubkey.toLowerCase() }));
}

/** 핵심 우체국 맞추기 상태 한 줄. */
export function syncLine(list: Sync[] | null | undefined): string {
  if (!list || !list.length) return t("맞출 핵심 우체국이 아직 없어요.");
  const up = list.filter((x) => x.connected).length;
  return tf("핵심 우체국 {0}곳 중 {1}곳과 이어져 있어요.", list.length, up);
}

function ensureCard(): HTMLElement | null {
  const page = el("page-settings");
  if (!page) return null;
  let card = el(POST_OFFICE_CARD);
  if (card) return card;
  card = document.createElement("div");
  card.id = POST_OFFICE_CARD;
  card.className = "card po-card";
  card.innerHTML = `
    <h3>${copyHtml("쪽지 전해 주기")}</h3>
    <p class="po-what">${copyHtml(POST_OFFICE_TEXT)}</p>
    <p class="meta">${copyHtml(POST_OFFICE_DOOR)}</p>
    <label class="check po-switch"><span class="sx-txt"><b>${copyHtml("쪽지 전해 주기 켜기")}</b></span><input type="checkbox" id="po-on" role="switch" /></label>
    <div class="po-status" id="po-status" role="status"></div>
    <p class="meta" id="po-find"></p>
    <div class="row po-acts" id="po-outside" hidden><button class="ghost" type="button" id="po-outside-go">${copyHtml("바깥 연결 받기")}</button></div>
    <details class="po-core" id="po-core">
      <summary>${copyHtml("핵심 우체국(운영자)")}</summary>
      <p class="meta">${copyHtml("늘 켜 두는 운영자 컴퓨터만 켜세요. 바뀌지 않는 주소가 있어야 알리고, 다른 핵심 우체국과 쪽지 겉봉을 맞춰 한 곳에 닿은 쪽지가 모든 핵심에 닿게 해요.")}</p>
      <label class="check po-switch"><span class="sx-txt"><b>${copyHtml("핵심 우체국으로 쓰기")}</b></span><input type="checkbox" id="po-core-on" role="switch" /></label>
      <label class="po-field"><span>${copyHtml("지역")}</span><input type="text" id="po-region" maxlength="32" placeholder="kr-seoul" autocomplete="off" spellcheck="false" /></label>
      <label class="po-field"><span>${copyHtml("다른 핵심 우체국(한 줄에 하나: 주소 공개키)")}</span><textarea id="po-peers" rows="3" spellcheck="false" placeholder="wss://n100.example.ts.net/api/relay 64자공개키"></textarea></label>
      <div class="row po-acts"><button class="ghost" type="button" id="po-core-save">${copyHtml("저장")}</button></div>
      <p class="meta" id="po-core-status" role="status"></p>
    </details>`;
  // 11-29 대표: 「우체국이라고 티 내서 화면에 보일 필요가 없다 · 깔면 자동」 — 일반 화면이 아니라 「고급」 접힌 칸 안에만 둔다.
  const home = page.querySelector<HTMLElement>('section[data-sx-pane="advanced"] details.advanced') || page;
  const share = el("relay-share-card");
  if (share && share.parentElement === home) share.before(card); else home.append(card);
  (el("po-on") as HTMLInputElement).addEventListener("change", (e) => void setOn((e.target as HTMLInputElement).checked));
  // 바깥 연결 화면(왼쪽 「바깥 연결」 표시등과 같은 곳)으로 데려간다 — 여기서 내려받거나 켜지 않는다.
  el("po-outside-go")?.addEventListener("click", () => (document.getElementById("d-out-row") as HTMLButtonElement | null)?.click());
  el("po-core-save")?.addEventListener("click", () => void saveCore());
  return card;
}

function paint(s: State) {
  state = s;
  if (!ensureCard()) return;
  const box = el("po-on") as HTMLInputElement | null;
  if (box) box.checked = s.on;
  const status = el("po-status");
  if (status) {
    setCopyText(status, () => heldLine(s));
    status.classList.toggle("ok", s.on);
  }
  const find = el("po-find");
  if (find) {
    find.hidden = !s.on;
    setCopyText(find, () => findLine(s));
  }
  const out = el("po-outside");
  if (out) out.hidden = !(s.on && ((!s.outside && !s.opening && !s.metered) || s.pause === "core-needs-fixed"));
  const core = s.role === "core";
  const coreBox = el("po-core-on") as HTMLInputElement | null;
  if (coreBox) coreBox.checked = core;
  const region = el("po-region") as HTMLInputElement | null;
  if (region && document.activeElement !== region) region.value = s.region || "";
  const peers = el("po-peers") as HTMLTextAreaElement | null;
  if (peers && document.activeElement !== peers) peers.value = (s.peers || []).map((p) => `${p.url} ${p.pubkey}`).join("\n");
  const det = el("po-core") as HTMLDetailsElement | null;
  if (det && core) det.open = true;
  const cs = el("po-core-status");
  if (cs) {
    cs.hidden = !core;
    setCopyText(cs, () => (s.fixed ? "" : t("고정 주소가 아직 없어요.") + " ") + syncLine(s.core_sync));
  }
}

async function saveCore() {
  const role = (el("po-core-on") as HTMLInputElement | null)?.checked ? "core" : "helper";
  const region = (el("po-region") as HTMLInputElement | null)?.value || "";
  const peers = parsePeers((el("po-peers") as HTMLTextAreaElement | null)?.value || "");
  try {
    paint(await invoke<State>("post_office_set_role", { role, region, peers }));
  } catch (e) {
    const cs = el("po-core-status");
    if (cs) { cs.hidden = false; cs.textContent = t(String(e)); }
  }
}

async function refresh() {
  try { paint(await invoke<State>("post_office_get")); } catch { /* 명령이 없는 판 */ }
}

async function setOn(on: boolean) {
  try { paint(await invoke<State>("post_office_set", { on })); } catch { void refresh(); }
}

let telling = false;
/** 처음 한 번, 왼쪽 아래 작은 안내. 창을 가로막지 않는다(11-29 대표: 알림 창 없음). 바깥 창구가 열릴 컴퓨터에만 띄운다. */
async function noticeOnce() {
  if (telling || !state?.notice || !state.tell || document.visibilityState !== "visible") return;
  // 완전히 새 컴퓨터는 첫 지갑을 정하는 것이 먼저다.
  const first = await invoke<{ waiting?: boolean }>("boot_first_state").catch(() => null);
  if (telling || first?.waiting) return;
  telling = true;
  afterRaviLanding(showNotice);
}

function showNotice() {
  const box = document.createElement("div");
  box.className = "po-note"; box.setAttribute("role", "status");
  const row = document.createElement("div");
  for (const [i, words] of [() => t(POST_OFFICE_NOTICE), () => t(POST_OFFICE_NOTICE_SAFE), () => (state?.tool ? "" : t(POST_OFFICE_NOTICE_GET) + " ") + t(POST_OFFICE_NOTICE_WAIT)].entries()) {
    const p = document.createElement("p");
    if (!i) p.className = "po-note-what";
    setCopyText(p, words); box.append(p);
  }
  const btn = (label: string, on: boolean, cls: string) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = cls; setCopyText(b, () => t(label)); b.onclick = () => done(on);
    return b;
  };
  row.append(btn("쪽지 전해 주기 켜기", true, ""), btn("안 할래요", false, "ghost"));
  box.append(row);
  let left = NOTICE_SECS;
  const timer = window.setInterval(() => { if (document.visibilityState === "visible" && --left <= 0) done(true); }, 1000);
  function done(on: boolean) { window.clearInterval(timer); box.remove(); void setOn(on); }
  document.body.append(box);
}

/** 설정 화면에 카드를 붙이고, 설정을 열 때마다 다시 읽는다. 기존 설치면 한 번 알린다. */
export function wirePostOffice() {
  if (!ensureCard()) return;
  void refresh().then(noticeOnce);
  // 첫 지갑을 정하거나 창을 다시 볼 때까지 기다린다. 한 번 알렸거나 알릴 일이 없으면 멈춘다.
  const wait = window.setInterval(() => {
    // 앱이 잠긴 동안은 답이 없다(state 가 빈다) — 풀릴 때까지 기다린다.
    if (telling || (state && !state.notice)) { window.clearInterval(wait); return; }
    void refresh().then(noticeOnce);
  }, 60_000);
  window.addEventListener("desktop-language-change", () => { if (state) paint(state); });
  document.addEventListener("click", (e) => {
    const a = (e.target as Element | null)?.closest?.('nav a[data-page="settings"]');
    if (a) void refresh();
  });
}
