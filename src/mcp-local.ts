/*
 * 12-09 「AI 연결(MCP)」 — 설정 카드(#mcp-local-card)와 「AI 초안 확인」 알림 띠.
 * 규칙은 src/mcp-local-rules.ts, 창구는 src-tauri/src/mcp_local.rs.
 *
 * 🔴 기본 꺼짐. 켤 때마다 러스트가 새 192비트 토큰을 만들고, 끄면 버린다(파일에 안 남는다 — 앱을 다시 켜면 꺼져 있다).
 * 🔴 띠의 단추는 확인 화면을 **열기만** 한다. 올리기는 그 화면에서 미리보기를 열고 체크하고 눌러야 한다.
 */
import { copyHtml, t, tf } from "./i18n";
import "./arcade-market.css";
import { claudeAddCommand, draftsOf, stateOf, type McpDraft } from "./mcp-local-rules";

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/** 설정 카드. 없으면(다른 창) 아무것도 안 한다. */
export function wireMcpSettings(invoke: Invoke, errText: (e: unknown) => string, writeClipboard: (s: string) => Promise<void>): void {
  const card = document.getElementById("mcp-local-card");
  if (!card) return;
  const box = card.querySelector<HTMLInputElement>("#mcp-local-on")!;
  const body = card.querySelector<HTMLElement>("#mcp-local-body")!;
  const note = card.querySelector<HTMLElement>("#mcp-local-note")!;
  const set = (id: string, v: string) => { const el = card.querySelector<HTMLElement>("#" + id); if (el) el.textContent = v; };
  let cmd = "";
  const paint = (raw: unknown) => {
    const s = stateOf(raw);
    box.checked = s.on;
    body.hidden = !s.on;
    cmd = claudeAddCommand(s);
    set("mcp-local-url", s.url); set("mcp-local-token", s.token ?? ""); set("mcp-local-cmd", cmd); set("mcp-local-inbox", s.inbox);
  };
  void invoke("mcp_local_state").then(paint).catch(() => paint(null));
  box.onchange = async () => {
    const want = box.checked;
    box.disabled = true; note.textContent = "";
    try { paint(await invoke("mcp_local_set", { on: want })); if (!want) note.textContent = t("AI 연결을 껐어요. 토큰은 버렸어요."); }
    catch (e) { note.textContent = errText(e); try { paint(await invoke("mcp_local_state")); } catch { paint(null); } }
    box.disabled = false;
  };
  card.querySelector<HTMLButtonElement>("#mcp-local-copy")!.onclick = async () => {
    if (!cmd) return;
    try { await writeClipboard(cmd); note.textContent = t("등록 명령을 복사했어요."); } catch { note.textContent = t("복사하지 못했어요."); }
  };
  card.querySelector<HTMLButtonElement>("#mcp-local-open")!.onclick = () => {
    void invoke("mcp_local_open_inbox").catch((e) => { note.textContent = errText(e); });
  };
}

const BAR_ID = "rv-mcp-drafts";
const opened = new Map<string, number>(); // 「확인하러 가기」를 누른 초안 — 5분 동안 띠를 다시 띄우지 않는다(화면에서 확인 중)

function paintBar(list: McpDraft[], open: (d: McpDraft) => void | Promise<void>): void {
  const show = list.filter((d) => d.status !== "working" && Date.now() - (opened.get(d.id) ?? 0) > 5 * 60_000);
  let bar = document.getElementById(BAR_ID);
  if (!show.length) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement("div"); bar.id = BAR_ID; bar.className = "ar-phone-bar ar-mcp-bar"; bar.setAttribute("role", "status"); document.body.appendChild(bar); }
  const key = show.map((d) => d.id).join(",");
  if (bar.dataset.ids === key) return;
  bar.dataset.ids = key;
  const say = show.length > 1 ? tf("AI가 넣은 초안 {0}개가 확인을 기다려요.", show.length)
    : copyHtml(show[0].meta.kind === "song" ? "AI가 넣은 곡 초안이 확인을 기다려요." : "AI가 넣은 게임 초안이 확인을 기다려요.");
  bar.innerHTML = `<span>${say}</span>` +
    `<button type="button" data-mcp-go="1">${copyHtml("확인하러 가기")}</button>`;
  const go = bar.querySelector<HTMLButtonElement>("[data-mcp-go]")!;
  go.onclick = async () => {
    go.disabled = true;
    try {
      await open(show[0]);
      opened.set(show[0].id, Date.now());
      if (bar.dataset.ids === key) bar.remove();
    } catch {
      go.disabled = false;
      if (bar.dataset.ids === key) bar.querySelector("span")!.textContent = t("곡 초안을 열지 못했어요. 판매자 모드와 파일을 확인해 주세요.");
    }
  };
}

/** 몇 초마다 AI 초안을 본다(보일 때 5초 · 안 보일 때 30초). */
export function startMcpDrafts(invoke: Invoke, open: (d: McpDraft) => void | Promise<void>, everyMs = 5000): { stop(): void; tick(): Promise<McpDraft[]> } {
  let busy = false, stopped = false, lastHidden = 0;
  const tick = async (): Promise<McpDraft[]> => {
    if (busy || stopped) return [];
    if (typeof document !== "undefined" && document.hidden) {
      const now = Date.now();
      if (now - lastHidden < 30_000) return [];
      lastHidden = now;
    }
    busy = true;
    try {
      const list = draftsOf(await invoke("arcade_mcp_drafts").catch(() => []));
      if (typeof document !== "undefined") paintBar(list, open);
      return list;
    } finally { busy = false; }
  };
  const timer = setInterval(() => void tick(), everyMs);
  return { stop() { stopped = true; clearInterval(timer); }, tick };
}
