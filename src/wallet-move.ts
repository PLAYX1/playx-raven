/* 지갑 이사 — 12-03 대표 「보안때문에 바꿔야 할때도 있잖아」 → 「지갑 이사 기능도 만들어야 해」.
 * 러스트는 src-tauri/src/wallet_move.rs. 이 파일은 화면만 — 받는 곳·금액·순서는 러스트가 정한다.
 *
 *   ① 새 단어 — 새 12단어를 한 번 보이고, 종이를 보고 **12개 전부** 다시 넣게 한다(앱이 꺼지면 그 종이가 유일한 열쇠).
 *   ② 옮기기 — 옛 지갑 전부를 한 화면에(RVN·자산·BTC · 수수료 · 받는 곳은 새 지갑 고정 · 입력란은 지갑 암호뿐).
 *              지갑 암호 한 번 → 자산 → RVN → BTC. 줄마다 진행. 결과 모름은 「확인 중」으로 멈추고 남은 것만 다시.
 *              BTC 금액·수수료를 미리 못 보였으면(비트코인 지갑을 연 적 없음) 서명만 해 두고 사람이 한 번 더 누른다.
 *   ③ 비었는지 확인 — 옛 지갑이 체인에서 0 인지(BTC 는 공개 장부 두 곳). 줄마다 「기록 기다림 / 기록됨」.
 *              먼지·자동으로 못 옮기는 자산은 금액을 보이고 「두고 간다」 확인.
 *   ④ 바꾸기 — 새 단어 3·7·11번째(앱을 다시 켰으면 12단어 전부) → 새 지갑이 기본 지갑. 옛 지갑 파일은 보관.
 *              바꾸는 몇 분 동안 단계를 보이고 닫기를 막는다. 영구 삭제는 접힌 칸의 따로 단추 + 확인 문장.
 *
 * 🔴 단어는 이 화면이 열린 동안만 보이고(창 캡처 막음), 닫으면 칸째 지운다. 저장소·주소창·클립보드에 두지 않는다.
 * 🔴 같은 내용을 두 번 그리지 않는다 — 단계 표시 한 줄 + 본문 한 칸.
 */
import "./wallet-move.css";
import { protectScreen } from "./content-guard";
import { t, tf, translateDom } from "./i18n";
import "./wallet-move-copy";
import { fmtSats } from "./amount-ui";
import { accountFromXpub } from "../core/btc/derive";
import { fees as readFees, scanWallet, spendable, type Get } from "../core/btc/esplora";
import { estimateVbytes } from "../core/btc/rules";

type Invoke = <T = any>(command: string, args?: Record<string, unknown>) => Promise<T>;

export type WalletMoveDeps = {
  invoke: Invoke;
  /** 지갑이 바뀌었다 — 지갑 화면을 다시 그린다. */
  changed: () => void;
  /** 「지갑 암호 걸기」 — 이 시트를 닫고 지갑 잠금 칸으로. */
  openEncrypt: () => void;
  /** 「복구 단어로 되살리기」 화면 — 바꾸기가 중간에 멈췄을 때 이어 한다. */
  openRestore: () => void;
};

/** 러스트 `PHRASE_PURGE` 와 같다. */
export const PHRASE_PURGE = "옛 지갑을 영원히 지웁니다";
const NEED_LOCK = "WMOVE_NEED_LOCK: ";
/** 러스트 `RESCAN_LEFT` 와 같다 — 새 지갑으로 바뀌었고 옮긴 돈 찾기만 남음. */
const RESCAN_LEFT_KO = "새 지갑으로 바꿨지만 옮긴 돈 찾기가 덜 끝났어요. 「복구 단어로 되살리기」 화면에서 「옛 거래 찾기」로 이어 찾아 주세요. 끝나야 이사가 끝나요.";
const STEP_OF: Record<string, number> = { words: 0, ready: 1, moving: 1, moved: 2, verified: 3, switching: 3, switched: 4, purged: 4 };
const ALL12 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
/** 되살리기 흐름의 단계(words_restore.rs) — 바꾸는 동안 보인다. */
const SWITCH_STAGES: [string, string][] = [
  ["checking", "단어·옛 지갑 다시 확인하는 중"],
  ["stopping", "노드 멈추는 중"],
  ["set_aside", "옛 지갑 파일 보관하는 중"],
  ["creating", "새 지갑 만드는 중"],
  ["restarting", "노드 다시 켜는 중"],
  ["rescanning", "옮긴 돈 찾는 중"],
];

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** "12.34000000" → 지역 표기(끝 0 접기). */
function amt(text: unknown, code: string): string {
  const m = /^(\d+)\.(\d{8})$/.exec(String(text ?? ""));
  if (!m) return esc(String(text ?? ""));
  return esc(fmtSats(BigInt(m[1]) * 100_000_000n + BigInt(m[2]), { code }));
}
const sats = (s: unknown, code: string) => {
  try { return esc(fmtSats(BigInt(String(s ?? "0")), { code })); } catch { return "—"; }
};
const shortAddr = (a: string) => (a.length > 16 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a);
const errText = (e: unknown) => String((e as any)?.message ?? e ?? "").replace(NEED_LOCK, "");
const codeOf = (i: { kind: string; name: string }) => (i.kind === "asset" ? "" : i.name);

const ICON = {
  ok: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  wait: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="3 3"/></svg>',
  stop: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4.5v7M10 14.5v.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  dot: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="3" fill="currentColor"/></svg>',
};

const STATE_SAY: Record<string, string> = {
  todo: "기다림",
  sending: "보내는 중…",
  sent: "보냄",
  unsure: "확인 중",
  failed: "못 보냄",
  manual: "옮길 수 없어 남겨요",
  dust: "너무 적어 못 옮김",
  ready: "옮길 준비 됨",
};
const STATE_ICON: Record<string, string> = { todo: ICON.dot, sending: ICON.wait, sent: ICON.ok, unsure: ICON.wait, failed: ICON.stop, manual: ICON.stop, dust: ICON.stop, ready: ICON.dot };

type Item = { kind: string; key?: string; name: string; amount: string; state: string; txid?: string | null; why?: string | null };
type MoveState = {
  id: string; stage: string; newRvn: string; newBtc: string; items: Item[]; noBtc: boolean; dustOk: boolean;
  btcWhy: string | null; canPurge: boolean; purgeWhy?: string | null; left?: { kind: string; name: string; amount: string }[]; fees: string[]; aside: string | null; why: string | null; askSwitch: number[];
};
type Status = { state: MoveState | null; held?: boolean; restore?: string | null };

export function wireWalletMove(deps: WalletMoveDeps) {
  const sheet = document.getElementById("wmv") as HTMLElement | null;
  const body = document.getElementById("wmv-body") as HTMLElement | null;
  const steps = document.getElementById("wmv-steps") as HTMLElement | null;
  const closeBtn = document.getElementById("wmv-close") as HTMLButtonElement | null;
  // 시트의 고정 글자(제목·단계)를 이 화면 사전이 들어온 뒤 한 번 더 맞춘다.
  if (sheet) translateDom(sheet);
  let words: string[] = [];
  let st: MoveState | null = null;
  let held = false;
  let busy = false;
  let running = false;
  let poll: number | null = null;
  let recheck: number | null = null;
  /** BTC 미리보기: 금액|수수료 또는 안내 한 줄. `btcSeen` = 화면이 금액·수수료를 미리 보였다. */
  let btcLine = "";
  let btcAmt = "";
  let btcFee = "";
  let btcSeen = false;
  /** 기록(블록)을 기다리는 칸의 열쇠 — null 이면 아직 0 확인 전. */
  let pendingNames: string[] | null = null;

  const stopTimers = () => {
    if (poll !== null) window.clearInterval(poll);
    if (recheck !== null) window.clearTimeout(recheck);
    poll = recheck = null;
  };
  const setBusy = (on: boolean) => {
    busy = on;
    if (closeBtn) closeBtn.disabled = on;
  };
  const setStep = (n: number) => {
    steps?.querySelectorAll("li").forEach((li, i) => {
      li.classList.toggle("did", i < n);
      li.classList.toggle("now", i === n);
      if (i === n) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
    });
  };
  const paint = (html: string, step: number) => {
    if (!body) return;
    setStep(step);
    body.innerHTML = html;
    body.querySelector<HTMLElement>("[data-focus]")?.focus();
  };
  const say = (msg: string, tone: "warn" | "ok" = "warn") => {
    const el = body?.querySelector<HTMLElement>(".wmv-say");
    if (!el) return;
    el.className = `wmv-say ${tone}`;
    el.textContent = msg;
    el.hidden = !msg;
  };
  const sayHtml = '<p class="wmv-say" role="alert" hidden></p>';
  const on = (sel: string, fn: (el: HTMLElement) => void) => {
    const el = body?.querySelector<HTMLElement>(sel);
    if (el) el.addEventListener("click", () => fn(el));
  };
  const lockBtn = (el: HTMLElement | null, label: string) => {
    if (el instanceof HTMLButtonElement) { el.disabled = true; el.dataset.label = el.textContent ?? ""; el.textContent = label; }
  };
  const unlockBtn = (el: HTMLElement | null) => {
    if (el instanceof HTMLButtonElement) { el.disabled = false; if (el.dataset.label) el.textContent = el.dataset.label; }
  };
  const wipeInputs = () => body?.querySelectorAll("input,textarea").forEach((i) => { (i as HTMLInputElement).value = ""; });
  const goBtn = (id: string, label: string, extra = "") => `<div class="wmv-acts"><button type="button" class="wmv-go" id="${id}"${extra}>${esc(label)}</button></div>`;

  async function refresh(): Promise<Status> {
    const s = await deps.invoke<Status>("wallet_move_status").catch(() => ({ state: null }) as Status);
    st = s.state;
    held = !!s.held;
    return s;
  }

  // ── ① 안내 ─────────────────────────────────────────────────────────
  function intro(msg = "") {
    void protectScreen(false);
    paint(
      `<p class="wmv-lede">${esc(t("새 12단어 지갑을 만들고, 지금 지갑의 RVN·자산·비트코인을 전부 옮겨요. 단어가 새어 나갔을 수 있을 때 쓰세요."))}</p>` +
        `<ol class="wmv-how">` +
        `<li>${esc(t("새 12단어를 종이에 적어요."))}</li>` +
        `<li>${esc(t("지갑 암호 한 번으로 전부 옮겨요. 이사 이용료는 없고 네트워크 수수료만 나가요."))}</li>` +
        `<li>${esc(t("옛 지갑이 0인 것을 확인한 뒤 새 지갑으로 바꿔요. 옛 지갑 파일은 보관해요."))}</li>` +
        `</ol>` +
        `<p class="wmv-note">${esc(t("대화 이름표·판매 계정·가게 간판도 새 단어 것으로 바뀌어요."))}</p>` +
        sayHtml +
        goBtn("wmv-begin", t("새 12단어 만들기"), " data-focus"),
      0,
    );
    if (msg) say(msg);
    on("#wmv-begin", async (b) => {
      if (busy) return;
      setBusy(true);
      lockBtn(b, t("만드는 중…"));
      try {
        const r = await deps.invoke<{ words: string[]; stage: string }>("wallet_move_begin");
        words = r.words;
        await refresh();
        if (r.stage === "ready") return void summary();
        showWords();
      } catch (e) {
        unlockBtn(b);
        say(t(errText(e)));
        if (String(e ?? "").startsWith(NEED_LOCK)) encryptInstead();
      } finally {
        setBusy(false);
      }
    });
  }
  function encryptInstead() {
    const acts = body?.querySelector(".wmv-acts");
    if (!acts) return;
    acts.innerHTML = `<button type="button" class="wmv-go" id="wmv-enc">${esc(t("지갑 암호 걸기"))}</button>`;
    on("#wmv-enc", () => { close(); deps.openEncrypt(); });
  }

  // ── ① 새 단어 보이기 · 12개 전부 다시 넣기 ────────────────────────────
  function showWords() {
    void protectScreen(true);
    paint(
      `<p class="wmv-lede">${esc(t("종이에 순서대로 적어 주세요. 사진·캡처·메모 앱에 두지 마세요."))}</p>` +
        `<ol class="wmv-words" translate="no">${words.map((w) => `<li><span>${esc(w)}</span></li>`).join("")}</ol>` +
        `<p class="wmv-note">${esc(t("이 단어가 새 지갑의 전부예요. 잃으면 아무도 되찾아 줄 수 없어요."))}</p>` +
        goBtn("wmv-wrote", t("다 적었어요"), " data-focus") +
        `<div class="wmv-sub"><button type="button" class="linkbtn" id="wmv-cancel">${esc(t("이사 그만두기"))}</button></div>`,
      0,
    );
    on("#wmv-wrote", () => quiz());
    on("#wmv-cancel", async () => { await deps.invoke("wallet_move_cancel").catch(() => null); close(); });
  }
  function quizCells(positions: number[]) {
    return `<div class="wmv-quiz${positions.length > 3 ? " all" : ""}">${positions
      .map((p) => `<label class="wmv-cell"><span>${esc(tf("{0}번째", p))}</span><input data-pos="${p}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" translate="no"${p === positions[0] ? " data-focus" : ""} /></label>`)
      .join("")}</div>`;
  }
  /** 칸 하나에 여러 단어를 붙여 넣으면 다음 칸들로 나눈다(클립보드를 읽지 않는다 — 붙여넣기 글자만). */
  function wireCells() {
    const cells = Array.from(body?.querySelectorAll<HTMLInputElement>(".wmv-quiz input") ?? []);
    cells.forEach((c, i) => c.addEventListener("paste", (e) => {
      const text = e.clipboardData?.getData("text") ?? "";
      const parts = text.toLowerCase().replace(/\d+[.)]/g, " ").split(/[\s,]+/).filter(Boolean);
      if (parts.length < 2) return;
      e.preventDefault();
      parts.forEach((w, k) => { if (cells[i + k]) cells[i + k].value = w; });
      cells[Math.min(i + parts.length, cells.length - 1)]?.focus();
    }));
  }
  const answers = () => Array.from(body?.querySelectorAll<HTMLInputElement>(".wmv-quiz input") ?? []).map((i) => i.value.trim().toLowerCase());
  function markWrong(wrong: number[]) {
    body?.querySelectorAll<HTMLInputElement>(".wmv-quiz input").forEach((i) => i.classList.toggle("bad", wrong.includes(Number(i.dataset.pos))));
    body?.querySelector<HTMLInputElement>(".wmv-quiz input.bad")?.focus();
  }
  const wrongSay = (wrong: number[]) => tf("{0}번째가 적은 단어와 달라요. 종이를 다시 봐 주세요.", wrong.join("·"));
  function quiz() {
    void protectScreen(true);
    paint(
      `<p class="wmv-lede">${esc(t("적은 종이만 보고 12단어를 순서대로 넣어 주세요. 한 글자라도 틀리면 새 지갑을 못 열어요."))}</p>` +
        quizCells(ALL12) +
        sayHtml +
        goBtn("wmv-check", t("확인")) +
        `<div class="wmv-sub"><button type="button" class="linkbtn" id="wmv-again">${esc(t("단어 다시 보기"))}</button></div>`,
      0,
    );
    wireCells();
    body?.querySelectorAll<HTMLInputElement>(".wmv-quiz input").forEach((i, k, all) => i.addEventListener("keydown", (e) => { if (e.key === "Enter") (k === all.length - 1 ? body?.querySelector<HTMLButtonElement>("#wmv-check")?.click() : all[k + 1]?.focus()); }));
    on("#wmv-again", () => showWords());
    on("#wmv-check", async (b) => {
      lockBtn(b, t("확인 중…"));
      try {
        const r = await deps.invoke<{ ok: boolean; wrong?: number[] }>("wallet_move_words", { answers: answers() });
        if (!r.ok) {
          unlockBtn(b);
          markWrong(r.wrong ?? []);
          say(wrongSay(r.wrong ?? []));
          return;
        }
        words = [];
        wipeInputs();
        await refresh();
        void summary();
      } catch (e) {
        unlockBtn(b);
        say(t(errText(e)));
      }
    });
  }

  // ── ② 한 화면 요약 → 암호 한 번으로 옮기기 ─────────────────────────────
  async function btcPreview(): Promise<void> {
    btcSeen = false;
    btcAmt = btcFee = "";
    try {
      const s = await deps.invoke<any>("btc_status");
      if (!s?.account?.xpub) { btcLine = t("연 적 없음 — 옮길 때 찾아서 보여 드려요"); return; }
      const net = s.rules?.net === "test" ? "test" : "main";
      const acct = accountFromXpub(s.account.xpub, net);
      const get: Get = (h, path) => deps.invoke<string>("btc_http", { host: h, path });
      const scan = await scanWallet(get, (c, i) => acct.address(c, i));
      btcSeen = true;
      if (scan.confirmed === 0n && scan.pending === 0n) { btcLine = ""; return; }
      const coins = await spendable(get, scan.addrs);
      const f = await readFees(get);
      const fee = BigInt(estimateVbytes(Math.max(1, coins.length), [22]) * f.normal);
      const pend = scan.pending > 0n ? `<small>${esc(tf("들어오는 중 {0}", fmtSats(scan.pending, { code: "BTC" })))}</small>` : "";
      btcAmt = `${sats(scan.confirmed, "BTC")}${pend}`;
      btcFee = sats(fee, "BTC");
      btcLine = "";
    } catch {
      btcLine = t("장부를 못 읽음 — 옮길 때 다시 찾아요");
    }
  }
  async function summary(msg = "") {
    void protectScreen(false);
    paint(`<p class="wmv-lede">${esc(t("옛 지갑을 읽는 중…"))}</p>`, 1);
    let pv: any;
    try {
      pv = await deps.invoke<any>("wallet_move_preview");
    } catch (e) {
      paint(`<p class="wmv-say warn">${esc(t(errText(e)))}</p>${goBtn("wmv-retry", t("다시 읽기"))}`, 1);
      on("#wmv-retry", () => void summary());
      return;
    }
    if (!btcLine && !btcAmt && !btcSeen) await btcPreview();
    const assets: any[] = pv.assets ?? [];
    const rows: string[] = [`<li><b>RVN</b><span>${sats(pv.rvn.sats, "RVN")}</span></li>`];
    for (const a of assets) {
      rows.push(`<li${a.manual ? ' class="manual"' : ""}><b translate="no">${esc(a.name)}</b><span>${amt(a.qty, "")}${a.manual ? `<small>${esc(t("발행자 조건이 있어 옛 지갑에 남겨요"))}</small>` : ""}</span></li>`);
    }
    if (btcAmt) rows.push(`<li><b>BTC</b><span>${btcAmt}</span></li>`);
    else if (btcLine) rows.push(`<li class="soft"><b>BTC</b><span><small>${esc(btcLine)}</small></span></li>`);
    const incoming = BigInt(pv.rvn.incoming ?? "0");
    const feeRvn = BigInt(pv.rvn.feeSats ?? "0") + BigInt(pv.assetFeeSats ?? "0");
    const raw: string[] = pv.blockers ?? [];
    const blockers = raw.map((b) => t(b.replace(NEED_LOCK, "")));
    paint(
      `<h3 class="wmv-h">${esc(t("옮길 것 — 옛 지갑 전부"))}</h3>` +
        `<ul class="wmv-list">${rows.join("")}</ul>` +
        (incoming > 0n ? `<p class="wmv-note">${esc(tf("들어오는 중인 {0}은 확정된 뒤 「이어 하기」로 옮겨요.", fmtSats(incoming, { code: "RVN" })))}</p>` : "") +
        `<dl class="wmv-kv">` +
        `<div><dt>${esc(t("받는 곳"))}</dt><dd>${esc(t("새 지갑"))} <code translate="no">${esc(shortAddr(pv.newRvn))}</code></dd></div>` +
        `<div><dt>${esc(t("수수료"))}</dt><dd>${esc(tf("약 {0}", fmtSats(feeRvn, { code: "RVN" })))}${btcFee ? ` · ${esc(t("약"))} ${btcFee}` : ""} · ${esc(t("이사 이용료 0"))}${!btcSeen && btcLine ? `<small class="wmv-dd-note">${esc(t("비트코인 수수료는 찾은 뒤 따로 보여 드려요"))}</small>` : ""}</dd></div>` +
        `</dl>` +
        ((pv.notes ?? []) as string[]).map((n) => `<p class="wmv-note">${esc(t(n))}</p>`).join("") +
        (blockers.length ? `<p class="wmv-say warn">${blockers.map(esc).join("<br>")}</p>` : "") +
        passBlock(t("지갑 암호로 모두 옮기기"), !!blockers.length) +
        `<div class="wmv-sub"><button type="button" class="linkbtn" id="wmv-cancel">${esc(t("이사 그만두기"))}</button></div>`,
      1,
    );
    if (msg) say(msg);
    if (raw.some((b) => b.startsWith(NEED_LOCK))) encryptInstead();
    wireRun();
    on("#wmv-cancel", async () => {
      try {
        await deps.invoke("wallet_move_cancel");
        close();
      } catch (e) {
        say(t(errText(e)));
      }
    });
  }
  /** 지갑 암호 칸(+ 앱을 다시 켜 단어가 메모리에 없으면 새 12단어 칸). */
  function passBlock(label: string, disabled = false) {
    const need12 = !held;
    // 새 12단어를 다시 받는 칸이 있으면 창 캡처를 막는다.
    if (need12) void protectScreen(true);
    return (
      sayHtml +
      (need12 ? `<p class="wmv-note">${esc(t("앱을 다시 켜서 새 12단어가 한 번 더 필요해요. 적어 둔 종이를 보고 넣어 주세요."))}</p>${quizCells(ALL12)}` : "") +
      `<label class="wmv-pass"><span>${esc(t("지갑 암호"))}</span><input id="wmv-pw" type="password" autocomplete="current-password"${need12 ? "" : " data-focus"}${disabled ? " disabled" : ""} /></label>` +
      goBtn("wmv-run", label, disabled ? " disabled" : "")
    );
  }
  function wireRun() {
    if (!held) wireCells();
    const pw = body?.querySelector<HTMLInputElement>("#wmv-pw");
    pw?.addEventListener("keydown", (e) => { if (e.key === "Enter") body?.querySelector<HTMLButtonElement>("#wmv-run")?.click(); });
    on("#wmv-run", async (b) => {
      if (busy) return;
      const pass = pw?.value ?? "";
      if (!pass) { say(t("지갑 암호를 넣어 주세요.")); pw?.focus(); return; }
      const typed = held ? "" : answers().join(" ").trim();
      const from = st?.stage;
      setBusy(true);
      running = true;
      wipeInputs();
      lockBtn(b, t("옮기는 중…"));
      stopTimers();
      // 누르자마자 진행 화면으로(입력칸·지난 안내를 남기지 않는다).
      progress();
      poll = window.setInterval(async () => { await refresh(); progressLive(); }, 1200);
      try {
        await deps.invoke("wallet_move_run", { passphrase: pass, words: typed || null, btcOk: btcSeen });
        wipeInputs();
        stopTimers();
        running = false;
        await refresh();
        deps.changed();
        if (st?.items.some((i) => i.state === "ready")) return progress();
        await check();
      } catch (e) {
        stopTimers();
        running = false;
        await refresh();
        // 아무것도 안 나갔으면(틀린 암호·단어 등) 그 화면에 그대로 머문다.
        if (st?.stage === "ready" || (from === "ready" && !(st?.items ?? []).length)) return void summary(t(errText(e)));
        progress(t(errText(e)));
      } finally {
        running = false;
        setBusy(false);
      }
    });
  }

  // ── ② 진행 ─────────────────────────────────────────────────────────
  function itemsHtml(onlySent = false) {
    const items = (st?.items ?? []).filter((i) => i.state !== "void" && (!onlySent || i.state === "sent"));
    return `<ul class="wmv-list wmv-prog">${items
      .map((i) => {
        // 지금 보내는 중이 아니면 멈춘 「보내는 중」은 「확인 중」이다.
        let state = i.state === "sending" && !running ? "unsure" : i.state;
        let label = t(STATE_SAY[state] ?? state);
        if (state === "sent" && pendingNames) {
          const waitRec = pendingNames.includes(i.key ?? i.name);
          label = t(waitRec ? "보냄 · 기록 기다림" : "기록됨");
          if (waitRec) state = "sent-wait";
        }
        const why = i.why && state !== "manual" ? `<small>${esc(t(i.why))}</small>` : "";
        return `<li class="s-${esc(state)}"><i class="wmv-ic">${STATE_ICON[state] ?? (state === "sent-wait" ? ICON.wait : ICON.dot)}</i><b translate="no">${esc(i.name)}</b><span>${amt(i.amount, codeOf(i))}<em>${esc(label)}</em>${why}</span></li>`;
      })
      .join("")}</ul>`;
  }
  function progressLive() {
    const list = body?.querySelector(".wmv-prog");
    if (list) list.outerHTML = itemsHtml();
    else if (body?.querySelector(".wmv-prog-wait")) body.querySelector(".wmv-prog-wait")!.outerHTML = itemsHtml();
  }
  function btcReadyBlock(): string {
    const it = st?.items.find((i) => i.kind === "btc" && i.state === "ready");
    if (!it) return "";
    const fee = st?.fees?.[0] ?? "";
    return (
      `<div class="wmv-btcready"><p>${esc(t("옛 지갑에서 비트코인을 찾았어요. 아래 금액이 새 지갑으로 가요."))}</p>` +
      `<dl class="wmv-kv"><div><dt>BTC</dt><dd>${amt(it.amount, "BTC")}</dd></div><div><dt>${esc(t("수수료"))}</dt><dd>${amt(fee, "BTC")}</dd></div></dl>` +
      `${goBtn("wmv-btcgo", t("비트코인도 옮기기"))}</div>`
    );
  }
  function progress(msg = "") {
    void protectScreen(false);
    pendingNames = null;
    const items = st?.items ?? [];
    if (running) {
      // 보내는 동안: 줄마다 진행만. 입력칸·지난 안내는 없다. 닫기는 막혀 있다.
      paint(
        `<h3 class="wmv-h">${esc(t("옮기는 중"))}</h3>` +
          (items.length ? itemsHtml() : `<p class="wmv-lede wmv-prog-wait">${esc(t("옮길 것을 정리하는 중…"))}</p>`) +
          `<p class="wmv-note">${esc(t("끝날 때까지 이 창을 닫거나 앱을 끄지 마세요."))}</p>`,
        1,
      );
      return;
    }
    const open = items.some((i) => ["todo", "unsure", "sending", "failed"].includes(i.state)) || st?.stage === "ready" || !!st?.btcWhy;
    const ready = btcReadyBlock();
    paint(
      `<h3 class="wmv-h">${esc(t(ready ? "비트코인 금액을 확인해 주세요" : open ? "멈췄어요 — 남은 것만 이어 할 수 있어요" : "옮기는 중"))}</h3>` +
        itemsHtml() +
        (st?.btcWhy ? `<p class="wmv-note warn">${esc(t("비트코인은 아직 못 옮겼어요:"))} ${esc(t(st.btcWhy))}</p>` : "") +
        ready +
        (ready ? sayHtml : open ? passBlock(t("남은 것만 이어 하기")) : `${sayHtml}${goBtn("wmv-verify", t("옛 지갑이 비었는지 확인"))}`) +
        (items.some((i) => ["sent", "unsure", "sending"].includes(i.state))
          ? ""
          : `<div class="wmv-sub"><button type="button" class="linkbtn" id="wmv-cancel">${esc(t("이사 그만두기"))}</button></div>`),
      1,
    );
    on("#wmv-cancel", async () => {
      try {
        await deps.invoke("wallet_move_cancel");
        close();
      } catch (e) {
        say(t(errText(e)));
      }
    });
    if (msg) say(msg);
    if (ready) {
      on("#wmv-btcgo", async (b) => {
        setBusy(true);
        lockBtn(b, t("옮기는 중…"));
        try {
          await deps.invoke("wallet_move_btc_go");
          await refresh();
          await check();
        } catch (e) {
          await refresh();
          progress(t(errText(e)));
        } finally {
          setBusy(false);
        }
      });
    } else if (open) wireRun();
    else on("#wmv-verify", () => void check());
  }

  // ── ③ 비었는지 확인 ─────────────────────────────────────────────────
  /** 보낸 것 — 기록을 기다리는 줄이 있으면 펼치고, 다 기록됐으면 한 줄로 접는다(좁은 창에서 할 일을 위로). */
  function sentBlock(): string {
    const sent = (st?.items ?? []).filter((i) => i.state === "sent");
    if (!sent.length) return "";
    const waitAny = !!pendingNames?.length;
    return `<details class="wmv-sent"${waitAny ? " open" : ""}><summary>${esc(tf(waitAny ? "새 지갑으로 보낸 것 {0}개" : "새 지갑으로 보낸 것 {0}개 · 모두 기록됨", sent.length))}</summary>${itemsHtml(true)}</details>`;
  }
  async function check() {
    stopTimers();
    pendingNames = null;
    paint(`<p class="wmv-lede">${esc(t("옛 지갑이 체인에서 0인지 확인하는 중…"))}</p>`, 2);
    let v: any;
    try {
      v = await deps.invoke<any>("wallet_move_verify");
    } catch (e) {
      await refresh();
      if (st?.stage === "moving" || st?.stage === "ready") return progress(t(errText(e)));
      paint(`<p class="wmv-say warn">${esc(t(errText(e)))}</p>${goBtn("wmv-verify", t("다시 확인"))}`, 2);
      on("#wmv-verify", () => void check());
      return;
    }
    st = v.state;
    if (v.ok) return switchView();
    pendingNames = v.pendingKeys ?? v.pending ?? [];
    const remaining: any[] = v.remaining ?? [];
    const left: any[] = v.dust && !v.dustOk ? v.dust : [];
    // 못 보낸 칸이 남아 있으면(v.open) 남은 목록이 비어도 이어 하기를 연다 — 「다시 확인」만 반복되지 않게.
    const canRun = remaining.some((r) => ["rvn", "asset", "btc"].includes(r.kind)) || !!v.open;
    const waiting = v.waiting > 0;
    const parts: string[] = [];
    if (remaining.length) {
      const code = (r: any) => (r.kind === "asset" ? "" : r.kind === "sales" || r.kind === "incoming" ? "RVN" : r.name);
      parts.push(
        `<h3 class="wmv-h">${esc(t("옛 지갑에 아직 남은 것"))}</h3><ul class="wmv-list">${remaining
          .map((r) => `<li${r.kind === "check" || r.kind === "incoming" ? ' class="s-unsure"' : ""}><b translate="no">${esc(t(r.name))}</b><span>${r.amount ? amt(r.amount, code(r)) : ""}${r.why ? `<small>${esc(t(r.why))}</small>` : ""}${r.kind === "sales" ? `<small>${esc(t("지갑 화면 「판매 계정」에서 먼저 내 지갑으로 옮겨 주세요"))}</small>` : ""}</span></li>`)
          .join("")}</ul>`,
      );
    }
    if (waiting) {
      const btcWait = (st?.items ?? []).some((i) => i.kind === "btc" && pendingNames?.includes(i.key ?? i.name));
      parts.push(`<p class="wmv-note wait">${esc(t(btcWait ? "보낸 거래가 블록에 기록되기를 기다려요. 보통 몇 분, 비트코인은 10~60분이에요. 1분마다 다시 봐요." : "보낸 거래가 블록에 기록되기를 기다려요. 보통 몇 분이에요. 1분마다 다시 봐요."))}<br>${esc(t("이 창을 닫거나 앱을 꺼도 괜찮아요 — 다시 열면 여기서 이어져요. 새 12단어 종이는 꼭 갖고 계세요."))}</p>`);
    }
    parts.push(sentBlock());
    // 두고 가는 것만 남았으면 그 확인이 이 화면의 주 단추다.
    const dustOnly = left.length > 0 && !remaining.length && !waiting;
    if (left.length) {
      const hasManual = left.some((d) => d.manual);
      parts.push(
        `<div class="wmv-dust"><p>${esc(t("옛 지갑에 두고 가는 것이에요."))}</p><ul class="wmv-list">${left
          .map((d) => `<li><b translate="no">${esc(d.name)}</b><span>${amt(d.amount, d.kind === "asset" ? "" : d.name)}<small>${esc(t(d.manual ? "발행자 조건이 있어 옮길 수 없어요" : "수수료보다 적어 옮길 수 없어요"))}</small></span></li>`)
          .join("")}</ul>` +
          (hasManual ? `<p class="wmv-note">${esc(t("옛 지갑 파일은 보관되니 그 자산도 그대로 남아요. 대신 옛 지갑을 영구 삭제할 수는 없어요."))}</p>` : "") +
          (dustOnly ? "" : `<button type="button" class="wmv-ghost" id="wmv-dust">${esc(t("두고 가는 것을 확인했어요"))}</button>`) +
          `</div>`,
      );
    }
    if (dustOnly) parts.push(`${sayHtml}${goBtn("wmv-dust", t("두고 가는 것을 확인했어요"))}`);
    else if (canRun) parts.push(passBlock(t("남은 것만 이어 하기")));
    else parts.push(`${sayHtml}${goBtn("wmv-verify", t("다시 확인"))}`);
    paint(parts.join(""), 2);
    if (canRun && !dustOnly) wireRun();
    on("#wmv-verify", () => void check());
    on("#wmv-dust", async (b) => {
      lockBtn(b, t("확인 중…"));
      await deps.invoke("wallet_move_dust_ok").catch(() => null);
      void check();
    });
    if (waiting) recheck = window.setTimeout(() => { if (isOpen() && !busy) void check(); }, 60_000);
  }

  // ── ④ 새 단어 한 번 더 → 바꾸기 ──────────────────────────────────────
  function switchView(msg = "") {
    stopTimers();
    pendingNames = null;
    const positions = st?.askSwitch ?? [3, 7, 11];
    void protectScreen(true);
    const ask12 = !held;
    paint(
      `<p class="wmv-ok">${ICON.ok}<span>${esc(t(st?.dustOk ? "옮길 수 있는 것은 전부 새 지갑으로 옮겼어요." : "옛 지갑이 0이에요. 전부 새 지갑 주소로 옮겼어요."))}</span></p>` +
        `<p class="wmv-lede">${esc(ask12 ? t("적어 둔 새 12단어를 넣으면 새 지갑으로 바꿔요.") : tf("적은 종이를 보고 {0}번째 단어를 넣으면 새 지갑으로 바꿔요.", positions.join("·")))}</p>` +
        quizCells(ask12 ? ALL12 : positions) +
        `<p class="wmv-note">${esc(t("노드를 껐다 켜요(몇 분). 그동안 이 창을 닫거나 앱을 끄지 마세요. 옛 지갑 파일은 지우지 않고 보관해요."))}</p>` +
        sayHtml +
        goBtn("wmv-switch", t("새 지갑으로 바꾸기")),
      3,
    );
    if (msg) say(msg);
    wireCells();
    const go = () => body?.querySelector<HTMLButtonElement>("#wmv-switch")?.click();
    body?.querySelectorAll<HTMLInputElement>(".wmv-quiz input").forEach((i, k, all) => i.addEventListener("keydown", (e) => { if (e.key === "Enter") (k === all.length - 1 ? go() : all[k + 1]?.focus()); }));
    on("#wmv-switch", async (b) => {
      if (busy) return;
      const args = ask12 ? { words: answers().join(" ") } : { answers: answers() };
      setBusy(true);
      lockBtn(b, t("바꾸는 중…"));
      // 바꾸는 동안 입력칸·지난 안내를 치우고 진행 단계만(단어가 틀리면 되돌린다).
      const quizBox = body?.querySelector<HTMLElement>(".wmv-quiz");
      const lede = body?.querySelector<HTMLElement>(".wmv-lede");
      if (quizBox) quizBox.hidden = true;
      if (lede) lede.hidden = true;
      say("");
      switchingLive();
      try {
        const r = await deps.invoke<any>("wallet_move_switch", args);
        stopTimers();
        if (r.ok === false) {
          // 넣은 칸은 그대로 두고 틀린 칸만 표시한다.
          body?.querySelector(".wmv-switching")?.remove();
          if (quizBox) quizBox.hidden = false;
          if (lede) lede.hidden = false;
          unlockBtn(b);
          if (r.wrong) markWrong(r.wrong);
          say(r.wrong ? wrongSay(r.wrong) : t("이 단어는 이번에 만든 새 지갑의 단어가 아니에요."));
          return;
        }
        wipeInputs();
        st = r.state;
        deps.changed();
        void done();
      } catch (e) {
        stopTimers();
        await refresh();
        if (st?.stage === "switching") return stuck(t(errText(e)));
        // 바로 앞 0 재확인에서 남은 것이 생겼다 — 확인 단계로 돌아가 보여 준다.
        if (st?.stage === "moved" || st?.stage === "moving") return void check();
        body?.querySelector(".wmv-switching")?.remove();
        if (quizBox) quizBox.hidden = false;
        if (lede) lede.hidden = false;
        unlockBtn(b);
        say(t(errText(e)));
      } finally {
        setBusy(false);
      }
    });
  }
  /** 바꾸는 동안: 단계 목록(되살리기 흐름의 상태 파일)을 1.5초마다. 닫기는 막혀 있다. */
  function switchingLive() {
    const alias: Record<string, string> = { created: "restarting", reindexing: "rescanning", rescan_wait: "rescanning" };
    const draw = (raw: string | null | undefined) => {
      const stage = alias[raw ?? ""] ?? raw;
      const at = stage === "done" ? SWITCH_STAGES.length : SWITCH_STAGES.findIndex(([k]) => k === stage);
      const list = `<ol class="wmv-switching">${SWITCH_STAGES.map(([, say], i) => `<li class="${i < at ? "did" : i === at ? "now" : ""}">${esc(t(say))}</li>`).join("")}</ol>`;
      const box = body?.querySelector(".wmv-switching");
      if (box) box.outerHTML = list;
      else body?.querySelector(".wmv-acts")?.insertAdjacentHTML("beforebegin", list);
    };
    draw("checking");
    stopTimers();
    // 러스트는 이번 이사의 되살리기 기록만 보낸다 — 단계가 오면 바로 그린다.
    poll = window.setInterval(async () => {
      const s = await refresh();
      if (s.restore) draw(s.restore);
    }, 1500);
  }
  function stuck(msg: string) {
    void protectScreen(false);
    // 이미 새 지갑으로 바뀌고 옮긴 돈 찾기만 남았으면 「이어 찾기」 하나만 말한다(되돌리면 빈 옛 지갑이 돌아온다).
    const findOnly = st?.why === RESCAN_LEFT_KO || msg === t(RESCAN_LEFT_KO);
    paint(
      `<p class="wmv-say warn">${esc(msg)}</p>` +
        (findOnly
          ? ""
          : `<p class="wmv-lede">${esc(t("바꾸기가 중간에 멈췄어요. 옛 지갑은 보관돼 있어요. 「복구 단어로 되살리기」에서 새 12단어로 이어 하거나 옛 지갑으로 되돌릴 수 있어요."))}</p>`) +
        goBtn("wmv-restore", t(findOnly ? "이어 찾기 화면 열기" : "되살리기 화면 열기")),
      3,
    );
    on("#wmv-restore", () => { close(); deps.openRestore(); });
  }

  // ── 끝 · 옛 지갑 영구 삭제 ─────────────────────────────────────────
  async function done() {
    void protectScreen(false);
    const purged = st?.stage === "purged";
    const moved = (st?.items ?? []).filter((i) => i.state === "sent");
    // 두고 온 것: 0 확인에서 「두고 간다」고 확인한 목록(없으면 칸 상태로).
    const left = st?.left?.length ? st.left : (st?.items ?? []).filter((i) => i.state === "manual" || i.state === "dust");
    // 새 지갑에 암호가 걸렸나(모르면 묻지 않은 것으로 — 경고를 띄우지 않고 닫기만).
    const enc = await deps.invoke<any>("encryption_state").catch(() => null);
    // 두고 온 것을 꺼내는 길 — 상태마다 다르다.
    const leftHow = purged
      ? "옛 12단어로만 꺼낼 수 있어요"
      : st?.purgeWhy === "notHd"
        ? "보관한 옛 지갑 파일로 꺼낼 수 있어요"
        : st?.purgeWhy === "extra"
          ? "보관한 옛 지갑 파일이나 옛 12단어·추가 암호로 꺼낼 수 있어요"
          : "옛 지갑 파일(보관)이나 옛 12단어로 꺼낼 수 있어요";
    const needLock = enc?.encrypted === false;
    paint(
      `<p class="wmv-ok">${ICON.ok}<span>${esc(t("이사 끝 — 새 지갑이 기본 지갑이에요."))}</span></p>` +
        (moved.length
          ? `<h3 class="wmv-h">${esc(t("새 지갑으로 옮긴 것"))}</h3><ul class="wmv-list">${moved.map((i) => `<li><b translate="no">${esc(i.name)}</b><span>${amt(i.amount, codeOf(i))}</span></li>`).join("")}</ul>`
          : "") +
        (left.length
          ? `<h3 class="wmv-h">${esc(t("옛 지갑에 두고 온 것"))}</h3><ul class="wmv-list">${left.map((i) => `<li><b translate="no">${esc(i.name)}</b><span>${amt(i.amount, codeOf(i))}<small>${esc(t(leftHow))}</small></span></li>`).join("")}</ul>`
          : "") +
        `<dl class="wmv-kv"><div><dt>${esc(t("옛 지갑 파일"))}</dt><dd>${esc(purged ? t("지웠어요") : t("보관했어요"))}</dd></div></dl>` +
        (needLock
          ? `<p class="wmv-note warn">${esc(t("새 지갑에는 아직 지갑 암호가 없어요. 지금 걸어 주세요."))}</p>${goBtn("wmv-enc", t("새 지갑에 암호 걸기"), " data-focus")}`
          : goBtn("wmv-done", t("닫기"), " data-focus")) +
        `<div class="wmv-sub"><button type="button" class="linkbtn" id="wmv-again-move">${esc(t("다른 새 지갑으로 다시 이사하기"))}</button></div>` +
        (purged
          ? ""
          : st?.canPurge
            ? `<details class="wmv-purge"><summary>${esc(t("옛 지갑 영구 삭제"))}</summary>` +
              `<p>${esc(t("지우면 되돌릴 수 없어요. 옛 주소로 나중에 들어오는 돈(이미 올린 상품 등)은 옛 12단어로만 찾을 수 있어요. 옛 단어 종이는 버리지 마세요."))}</p>` +
              `<p class="wmv-note">${esc(t("옛 단어 종이가 정말 있는지 확인해요. 옛 12단어를 순서대로 넣어 주세요."))}</p>` +
              quizCells(ALL12) +
              `<label class="wmv-pass"><span>${esc(tf("확인 문장 「{0}」를 그대로 적어 주세요", t(PHRASE_PURGE)))}</span><input id="wmv-phrase" autocomplete="off" spellcheck="false" /></label>` +
              `<p class="wmv-hint" id="wmv-phrase-hint">${esc(t("문장이 똑같아지면 단추가 켜져요(띄어쓰기까지)."))}</p>` +
              sayHtml +
              `<div class="wmv-acts"><button type="button" class="wmv-danger" id="wmv-purge" disabled>${esc(t("영원히 지우기"))}</button></div></details>`
            : `<p class="wmv-note">${esc(t(
                st?.purgeWhy === "extra"
                  ? "옛 지갑에 추가 암호가 걸려 있어 12단어만으로는 확인할 수 없어요. 지우지 않고 보관만 해요."
                  : st?.purgeWhy === "left"
                    ? "옛 지갑에 두고 온 자산이 있어 지울 수 없어요. 보관만 해요."
                    : "옛 지갑은 12단어 지갑이 아니라서, 지우면 옛 주소로 들어오는 돈을 영영 찾을 수 없어요. 보관만 해요.",
              ))}</p>`) +
        "",
      4,
    );
    on("#wmv-enc", () => { close(); deps.openEncrypt(); });
    on("#wmv-done", () => close());
    on("#wmv-again-move", () => intro());
    body?.querySelector<HTMLDetailsElement>(".wmv-purge")?.addEventListener("toggle", (e) => {
      const opened = (e.target as HTMLDetailsElement).open;
      // 옛 12단어를 받는 칸이 열려 있는 동안 창 캡처를 막는다.
      void protectScreen(opened);
      if (opened) body?.querySelector(".wmv-purge")?.scrollIntoView({ block: "start", behavior: "auto" });
    });
    wireCells();
    // 고쳐 넣기 시작하면 지난 안내를 지운다.
    body?.querySelector(".wmv-purge")?.addEventListener("input", () => say(""));
    const phrase = body?.querySelector<HTMLInputElement>("#wmv-phrase");
    const purgeBtn = body?.querySelector<HTMLButtonElement>("#wmv-purge");
    phrase?.addEventListener("input", () => {
      const same = phrase.value.trim() === PHRASE_PURGE || phrase.value.trim() === t(PHRASE_PURGE);
      if (purgeBtn) purgeBtn.disabled = !same;
      const hint = body?.querySelector<HTMLElement>("#wmv-phrase-hint");
      if (hint) hint.hidden = same;
    });
    on("#wmv-purge", async (b) => {
      lockBtn(b, t("지우는 중…"));
      try {
        const oldWords = answers().join(" ").trim();
        const r = await deps.invoke<any>("wallet_move_purge", { confirm: PHRASE_PURGE, oldWords });
        wipeInputs();
        st = r.state;
        void done();
      } catch (e) {
        unlockBtn(b);
        say(t(errText(e)));
      }
    });
  }

  // ── 열기 · 닫기 ─────────────────────────────────────────────────────
  const isOpen = () => !!sheet && !sheet.classList.contains("hidden");
  function close() {
    if (busy) return;
    stopTimers();
    words = [];
    wipeInputs();
    body?.replaceChildren();
    sheet?.classList.add("hidden");
    void protectScreen(false);
  }
  async function open() {
    if (!sheet || !body) return;
    sheet.classList.remove("hidden");
    btcLine = btcAmt = btcFee = "";
    btcSeen = false;
    paint(`<p class="wmv-lede">${esc(t("확인 중…"))}</p>`, 0);
    const s = await refresh();
    const stage = s.state?.stage ?? "";
    setStep(STEP_OF[stage] ?? 0);
    if (!s.state || stage === "closed") return intro();
    if (stage === "words") return held ? void reopenWords() : intro(t("앱을 다시 켜서 새 단어가 사라졌어요. 아직 보낸 것이 없으니 새로 만들어 주세요."));
    if (stage === "ready") return void summary();
    if (stage === "moving") return progress(s.state.why ? t(s.state.why) : "");
    if (stage === "moved") return void check();
    if (stage === "verified") return switchView();
    if (stage === "switching") return stuck(s.state.why ? t(s.state.why) : t("바꾸는 중이에요…"));
    return void done();
  }
  async function reopenWords() {
    try {
      const r = await deps.invoke<{ words: string[] }>("wallet_move_begin");
      words = r.words;
      showWords();
    } catch (e) {
      intro(t(errText(e)));
    }
  }
  closeBtn?.addEventListener("click", close);
  sheet?.addEventListener("keydown", (e) => { if (e.key === "Escape" && !busy) { e.stopPropagation(); close(); } });
  return { open, close };
}
