/* 지갑 이사 — 12-03 대표 「보안때문에 바꿔야 할때도 있잖아」 → 「지갑 이사 기능도 만들어야 해」.
 * 러스트는 src-tauri/src/wallet_move.rs. 이 파일은 화면만 — 받는 곳·금액·순서는 러스트가 정한다.
 *
 *   ① 새 단어 — 새 12단어를 한 번 보이고, 2·6·10번째를 물어 적었는지 확인한다.
 *   ② 옮기기 — 옛 지갑 전부를 한 화면에(RVN·자산·BTC · 수수료 · 받는 곳은 새 지갑 고정 · 입력란 없음).
 *              지갑 암호 한 번 → 자산 → RVN → BTC. 줄마다 진행. 결과 모름은 「확인 중」으로 멈추고 남은 것만 다시.
 *   ③ 확인 — 옛 지갑이 체인에서 0 인지(BTC 는 공개 장부 두 곳). 먼지는 금액을 보이고 「못 옮김」 확인.
 *   ④ 바꾸기 — 새 단어 3·7·11번째(앱을 다시 켰으면 12단어 전부) → 새 지갑이 기본 지갑. 옛 지갑 파일은 보관.
 *              영구 삭제는 접힌 칸의 따로 단추 + 확인 문장.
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
const STEP_OF: Record<string, number> = { words: 0, ready: 1, moving: 1, moved: 2, verified: 3, switching: 3, switched: 3, purged: 3 };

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
  manual: "직접 옮겨야 해요",
  dust: "너무 적어 못 옮김",
};
const STATE_ICON: Record<string, string> = { todo: ICON.dot, sending: ICON.wait, sent: ICON.ok, unsure: ICON.wait, failed: ICON.stop, manual: ICON.stop, dust: ICON.stop };

type Item = { kind: string; name: string; amount: string; state: string; txid?: string | null; why?: string | null };
type MoveState = { id: string; stage: string; newRvn: string; newBtc: string; items: Item[]; noBtc: boolean; dustOk: boolean; aside: string | null; why: string | null; askSwitch: number[] };
type Status = { state: MoveState | null; held?: boolean; restore?: string | null };

export function wireWalletMove(deps: WalletMoveDeps) {
  const sheet = document.getElementById("wmv") as HTMLElement | null;
  const body = document.getElementById("wmv-body") as HTMLElement | null;
  const steps = document.getElementById("wmv-steps") as HTMLElement | null;
  // 시트의 고정 글자(제목·단계)를 이 화면 사전이 들어온 뒤 한 번 더 맞춘다.
  if (sheet) translateDom(sheet);
  let words: string[] = [];
  let ask: number[] = [2, 6, 10];
  let st: MoveState | null = null;
  let held = false;
  let busy = false;
  let poll: number | null = null;
  let recheck: number | null = null;
  let btcLine = "";

  const stopTimers = () => {
    if (poll !== null) window.clearInterval(poll);
    if (recheck !== null) window.clearTimeout(recheck);
    poll = recheck = null;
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
    const first = body.querySelector<HTMLElement>("[data-focus]");
    first?.focus();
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

  async function refresh(): Promise<Status> {
    const s = await deps.invoke<Status>("wallet_move_status").catch(() => ({ state: null }) as Status);
    st = s.state;
    held = !!s.held;
    return s;
  }

  // ── ① 안내 ─────────────────────────────────────────────────────────
  function intro() {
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
        `<div class="wmv-acts"><button type="button" class="wmv-go" id="wmv-begin" data-focus>${esc(t("새 12단어 만들기"))}</button></div>`,
      0,
    );
    on("#wmv-begin", async (b) => {
      if (busy) return;
      busy = true;
      lockBtn(b, t("만드는 중…"));
      try {
        const r = await deps.invoke<{ words: string[]; ask: number[]; stage: string }>("wallet_move_begin");
        words = r.words;
        ask = r.ask;
        await refresh();
        if (r.stage === "ready") return void summary();
        showWords();
      } catch (e) {
        const msg = String(e ?? "");
        unlockBtn(b);
        if (msg.startsWith(NEED_LOCK)) {
          say(t(errText(e)));
          const acts = body?.querySelector(".wmv-acts");
          if (acts) {
            acts.innerHTML = `<button type="button" class="wmv-go" id="wmv-enc">${esc(t("지갑 암호 걸기"))}</button>`;
            on("#wmv-enc", () => { close(); deps.openEncrypt(); });
          }
        } else say(t(errText(e)));
      } finally {
        busy = false;
      }
    });
  }

  // ── ① 새 단어 보이기 · 적었는지 묻기 ──────────────────────────────────
  function showWords() {
    void protectScreen(true);
    paint(
      `<p class="wmv-lede">${esc(t("종이에 순서대로 적어 주세요. 사진·캡처·메모 앱에 두지 마세요."))}</p>` +
        `<ol class="wmv-words" translate="no">${words.map((w) => `<li><span>${esc(w)}</span></li>`).join("")}</ol>` +
        `<p class="wmv-note">${esc(t("이 단어가 새 지갑의 전부예요. 잃으면 아무도 되찾아 줄 수 없어요."))}</p>` +
        `<div class="wmv-acts"><button type="button" class="wmv-go" id="wmv-wrote" data-focus>${esc(t("다 적었어요"))}</button></div>`,
      0,
    );
    on("#wmv-wrote", () => quiz());
  }
  function quizCells(positions: number[]) {
    return `<div class="wmv-quiz">${positions
      .map((p) => `<label class="wmv-cell"><span>${esc(tf("{0}번째", p))}</span><input data-pos="${p}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" translate="no" inputmode="latin"${p === positions[0] ? " data-focus" : ""} /></label>`)
      .join("")}</div>`;
  }
  const answers = () => Array.from(body?.querySelectorAll<HTMLInputElement>(".wmv-quiz input") ?? []).map((i) => i.value.trim().toLowerCase());
  function markWrong(wrong: number[]) {
    body?.querySelectorAll<HTMLInputElement>(".wmv-quiz input").forEach((i) => i.classList.toggle("bad", wrong.includes(Number(i.dataset.pos))));
  }
  function quiz() {
    void protectScreen(true);
    paint(
      `<p class="wmv-lede">${esc(tf("적은 종이를 보고 {0}번째 단어를 넣어 주세요.", ask.join("·")))}</p>` +
        quizCells(ask) +
        sayHtml +
        `<div class="wmv-acts"><button type="button" class="wmv-go" id="wmv-check">${esc(t("확인"))}</button><button type="button" class="linkbtn" id="wmv-again">${esc(t("단어 다시 보기"))}</button></div>`,
      0,
    );
    on("#wmv-again", () => showWords());
    on("#wmv-check", async (b) => {
      lockBtn(b, t("확인 중…"));
      try {
        const r = await deps.invoke<{ ok: boolean; wrong?: number[] }>("wallet_move_words", { answers: answers() });
        if (!r.ok) {
          unlockBtn(b);
          markWrong(r.wrong ?? []);
          say(tf("{0}번째가 적은 단어와 달라요. 종이를 다시 봐 주세요.", (r.wrong ?? []).join("·")));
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
  async function btcPreview(): Promise<string> {
    try {
      const s = await deps.invoke<any>("btc_status");
      if (!s?.account?.xpub) return t("비트코인 지갑을 연 적이 없어요. 옮길 때 찾아서 함께 옮겨요.");
      const net = s.rules?.net === "test" ? "test" : "main";
      const acct = accountFromXpub(s.account.xpub, net);
      const get: Get = (h, path) => deps.invoke<string>("btc_http", { host: h, path });
      const scan = await scanWallet(get, (c, i) => acct.address(c, i));
      if (scan.confirmed === 0n && scan.pending === 0n) return "";
      const coins = await spendable(get, scan.addrs);
      const f = await readFees(get);
      const fee = BigInt(estimateVbytes(Math.max(1, coins.length), [22]) * f.normal);
      const pend = scan.pending > 0n ? ` · ${esc(tf("들어오는 중 {0}", fmtSats(scan.pending, { code: "BTC" })))}` : "";
      return `${sats(scan.confirmed, "BTC")}${pend}|${sats(fee, "BTC")}`;
    } catch {
      return t("비트코인 장부를 읽지 못했어요. 옮길 때 다시 확인해요.");
    }
  }
  async function summary() {
    void protectScreen(false);
    paint(`<p class="wmv-lede">${esc(t("옛 지갑을 읽는 중…"))}</p>`, 1);
    let pv: any;
    try {
      pv = await deps.invoke<any>("wallet_move_preview");
    } catch (e) {
      paint(`<p class="wmv-say warn">${esc(t(errText(e)))}</p><div class="wmv-acts"><button type="button" class="wmv-go" id="wmv-retry">${esc(t("다시 읽기"))}</button></div>`, 1);
      on("#wmv-retry", () => void summary());
      return;
    }
    btcLine = btcLine || (await btcPreview());
    const [btcAmt, btcFee] = btcLine.includes("|") ? btcLine.split("|") : ["", ""];
    const assets: any[] = pv.assets ?? [];
    const rows: string[] = [];
    rows.push(`<li><b>RVN</b><span>${sats(pv.rvn.sats, "RVN")}</span></li>`);
    for (const a of assets) {
      rows.push(`<li${a.manual ? ' class="manual"' : ""}><b translate="no">${esc(a.name)}</b><span>${amt(a.qty, "")}${a.manual ? `<small>${esc(t("직접 옮겨야 해요"))}</small>` : ""}</span></li>`);
    }
    if (btcAmt) rows.push(`<li><b>BTC</b><span>${btcAmt}</span></li>`);
    else if (btcLine) rows.push(`<li class="soft"><b>BTC</b><span><small>${esc(btcLine)}</small></span></li>`);
    const incoming = BigInt(pv.rvn.incoming ?? "0");
    const feeRvn = BigInt(pv.rvn.feeSats ?? "0") + BigInt(pv.assetFeeSats ?? "0");
    const blockers: string[] = (pv.blockers ?? []).map((b: string) => t(b.replace(NEED_LOCK, "")));
    paint(
      `<h3 class="wmv-h">${esc(t("옮길 것 — 옛 지갑 전부"))}</h3>` +
        `<ul class="wmv-list">${rows.join("")}</ul>` +
        (incoming > 0n ? `<p class="wmv-note">${esc(tf("들어오는 중인 {0}은 확정된 뒤 「이어 하기」로 옮겨요.", fmtSats(incoming, { code: "RVN" })))}</p>` : "") +
        `<dl class="wmv-kv">` +
        `<div><dt>${esc(t("받는 곳"))}</dt><dd>${esc(t("새 지갑"))} <code translate="no">${esc(shortAddr(pv.newRvn))}</code></dd></div>` +
        `<div><dt>${esc(t("수수료"))}</dt><dd>${esc(tf("약 {0}", fmtSats(feeRvn, { code: "RVN" })))}${btcFee ? ` · ${esc(t("약"))} ${btcFee}` : ""} · ${esc(t("이사 이용료 0"))}</dd></div>` +
        `</dl>` +
        (blockers.length ? `<p class="wmv-say warn">${blockers.map(esc).join("<br>")}</p>` : "") +
        passBlock(t("지갑 암호로 모두 옮기기"), !!blockers.length) +
        `<div class="wmv-sub"><button type="button" class="linkbtn" id="wmv-cancel">${esc(t("이사 그만두기"))}</button></div>`,
      1,
    );
    if ((pv.blockers ?? []).some((b: string) => b.startsWith(NEED_LOCK))) {
      const acts = body?.querySelector(".wmv-acts");
      if (acts) {
        acts.innerHTML = `<button type="button" class="wmv-go" id="wmv-enc">${esc(t("지갑 암호 걸기"))}</button>`;
        on("#wmv-enc", () => { close(); deps.openEncrypt(); });
      }
    }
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
  function passBlock(label: string, disabled = false) {
    return (
      sayHtml +
      `<label class="wmv-pass"><span>${esc(t("지갑 암호"))}</span><input id="wmv-pw" type="password" autocomplete="current-password" data-focus${disabled ? " disabled" : ""} /></label>` +
      `<div class="wmv-acts"><button type="button" class="wmv-go" id="wmv-run"${disabled ? " disabled" : ""}>${esc(label)}</button></div>`
    );
  }
  function wireRun() {
    const pw = body?.querySelector<HTMLInputElement>("#wmv-pw");
    pw?.addEventListener("keydown", (e) => { if (e.key === "Enter") body?.querySelector<HTMLButtonElement>("#wmv-run")?.click(); });
    on("#wmv-run", async (b) => {
      if (busy) return;
      const pass = pw?.value ?? "";
      if (!pass) { say(t("지갑 암호를 넣어 주세요.")); pw?.focus(); return; }
      busy = true;
      if (pw) pw.value = "";
      lockBtn(b, t("옮기는 중…"));
      stopTimers();
      poll = window.setInterval(async () => { await refresh(); if (st) paintItems(); }, 1200);
      try {
        await deps.invoke("wallet_move_run", { passphrase: pass });
        stopTimers();
        await refresh();
        deps.changed();
        await check();
      } catch (e) {
        stopTimers();
        await refresh();
        progress(t(errText(e)));
      } finally {
        busy = false;
      }
    });
  }

  // ── ② 진행 ─────────────────────────────────────────────────────────
  function itemsHtml() {
    const items = (st?.items ?? []).filter((i) => i.state !== "void");
    return `<ul class="wmv-list wmv-prog">${items
      .map((i) => {
        const code = i.kind === "asset" ? "" : i.name;
        const why = i.why ? `<small>${esc(t(i.why))}</small>` : "";
        return `<li class="s-${esc(i.state)}"><i class="wmv-ic">${STATE_ICON[i.state] ?? ICON.dot}</i><b translate="no">${esc(i.name)}</b><span>${amt(i.amount, code)}<em>${esc(t(STATE_SAY[i.state] ?? i.state))}</em>${why}</span></li>`;
      })
      .join("")}</ul>`;
  }
  function paintItems() {
    const list = body?.querySelector(".wmv-prog");
    if (list) list.outerHTML = itemsHtml();
  }
  function progress(msg = "") {
    void protectScreen(false);
    const open = (st?.items ?? []).some((i) => ["todo", "unsure", "sending", "failed"].includes(i.state)) || st?.stage === "ready";
    paint(
      `<h3 class="wmv-h">${esc(t("옮기는 중"))}</h3>` +
        itemsHtml() +
        (st?.items?.length ? "" : `<p class="wmv-note">${esc(t("아직 옮긴 것이 없어요."))}</p>`) +
        (open ? passBlock(t("남은 것만 이어 하기")) : `${sayHtml}<div class="wmv-acts"><button type="button" class="wmv-go" id="wmv-verify">${esc(t("옛 지갑 0 확인"))}</button></div>`),
      1,
    );
    if (msg) say(msg);
    if (open) wireRun();
    else on("#wmv-verify", () => void check());
  }

  // ── ③ 체인에서 0 확인 ───────────────────────────────────────────────
  async function check() {
    stopTimers();
    paint(`${itemsHtml()}<p class="wmv-lede">${esc(t("옛 지갑이 체인에서 0인지 확인하는 중…"))}</p>`, 2);
    let v: any;
    try {
      v = await deps.invoke<any>("wallet_move_verify");
    } catch (e) {
      await refresh();
      return progress(t(errText(e)));
    }
    st = v.state;
    if (v.ok) return switchView();
    const remaining: any[] = v.remaining ?? [];
    const dust: any[] = v.dust ?? [];
    const parts: string[] = [itemsHtml()];
    if (remaining.length) {
      parts.push(
        `<h3 class="wmv-h">${esc(t("옛 지갑에 아직 남은 것"))}</h3><ul class="wmv-list">${remaining
          .map((r) => `<li${r.manual ? ' class="manual"' : ""}><b translate="no">${esc(r.name)}</b><span>${amt(r.amount, r.kind === "asset" ? "" : r.name)}${r.manual ? `<small>${esc(t("받는 주소 조건이 붙은 자산이라 자동으로 옮길 수 없어요."))}</small>` : ""}</span></li>`)
          .join("")}</ul>`,
      );
    }
    if (v.waiting > 0 || v.open) {
      parts.push(`<p class="wmv-note wait">${esc(t("보낸 거래가 블록에 기록되기를 기다려요. 보통 몇 분, 비트코인은 10~60분이에요. 1분마다 다시 봐요."))}</p>`);
    }
    if (dust.length && !v.dustOk) {
      parts.push(
        `<div class="wmv-dust"><p>${esc(t("수수료보다 적어 옮길 수 없는 금액이에요."))}</p><ul class="wmv-list">${dust
          .map((d) => `<li><b>${esc(d.name)}</b><span>${amt(d.amount, d.name)}</span></li>`)
          .join("")}</ul><button type="button" class="wmv-ghost" id="wmv-dust">${esc(t("못 옮기는 것을 확인했어요"))}</button></div>`,
      );
    }
    const canRun = remaining.some((r) => !r.manual);
    parts.push(canRun ? passBlock(t("남은 것만 이어 하기")) : `${sayHtml}<div class="wmv-acts"><button type="button" class="wmv-go" id="wmv-verify">${esc(t("다시 확인"))}</button></div>`);
    paint(parts.join(""), 2);
    if (canRun) wireRun();
    else on("#wmv-verify", () => void check());
    on("#wmv-dust", async () => {
      await deps.invoke("wallet_move_dust_ok").catch(() => null);
      void check();
    });
    if (v.waiting > 0 || v.open) recheck = window.setTimeout(() => { if (isOpen()) void check(); }, 60_000);
  }

  // ── ④ 새 단어 한 번 더 → 바꾸기 ──────────────────────────────────────
  function switchView(msg = "") {
    stopTimers();
    const positions = st?.askSwitch ?? [3, 7, 11];
    void protectScreen(true);
    const ask12 = !held;
    paint(
      `<p class="wmv-ok">${ICON.ok}<span>${esc(t("옛 지갑이 0이에요. 전부 새 지갑 주소로 옮겼어요."))}</span></p>` +
        `<p class="wmv-lede">${esc(ask12 ? t("적어 둔 새 12단어를 넣으면 새 지갑으로 바꿔요.") : tf("적은 종이를 보고 {0}번째 단어를 넣으면 새 지갑으로 바꿔요.", positions.join("·")))}</p>` +
        (ask12
          ? `<textarea id="wmv-12" class="wmv-12" rows="3" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" translate="no" data-focus></textarea>`
          : quizCells(positions)) +
        `<p class="wmv-note">${esc(t("노드를 껐다 켜요(몇 분). 옛 지갑 파일은 지우지 않고 보관해요."))}</p>` +
        sayHtml +
        `<div class="wmv-acts"><button type="button" class="wmv-go" id="wmv-switch">${esc(t("새 지갑으로 바꾸기"))}</button></div>`,
      3,
    );
    if (msg) say(msg);
    on("#wmv-switch", async (b) => {
      if (busy) return;
      busy = true;
      lockBtn(b, t("바꾸는 중…"));
      const typed = (body?.querySelector<HTMLTextAreaElement>("#wmv-12")?.value ?? "").trim();
      const args = ask12 ? { words: typed } : { answers: answers() };
      wipeInputs();
      try {
        const r = await deps.invoke<any>("wallet_move_switch", args);
        if (r.ok === false) {
          unlockBtn(b);
          if (r.wrong) { markWrong(r.wrong); say(tf("{0}번째가 적은 단어와 달라요. 종이를 다시 봐 주세요.", r.wrong.join("·"))); }
          else say(t("이 단어는 이번에 만든 새 지갑의 단어가 아니에요."));
          return;
        }
        st = r.state;
        deps.changed();
        done();
      } catch (e) {
        await refresh();
        if (st?.stage === "switching") return stuck(t(errText(e)));
        unlockBtn(b);
        say(t(errText(e)));
      } finally {
        busy = false;
      }
    });
  }
  function stuck(msg: string) {
    void protectScreen(false);
    paint(
      `<p class="wmv-say warn">${esc(msg)}</p>` +
        `<p class="wmv-lede">${esc(t("바꾸기가 중간에 멈췄어요. 옛 지갑은 보관돼 있어요. 「복구 단어로 되살리기」에서 새 12단어로 이어 하거나 옛 지갑으로 되돌릴 수 있어요."))}</p>` +
        `<div class="wmv-acts"><button type="button" class="wmv-go" id="wmv-restore">${esc(t("되살리기 화면 열기"))}</button></div>`,
      3,
    );
    on("#wmv-restore", () => { close(); deps.openRestore(); });
  }

  // ── 끝 · 옛 지갑 영구 삭제 ─────────────────────────────────────────
  function done() {
    void protectScreen(false);
    const purged = st?.stage === "purged";
    paint(
      `<p class="wmv-ok">${ICON.ok}<span>${esc(t("이사 끝 — 새 지갑이 기본 지갑이에요."))}</span></p>` +
        `<dl class="wmv-kv">` +
        `<div><dt>${esc(t("새 지갑"))}</dt><dd><code translate="no">${esc(shortAddr(st?.newRvn ?? ""))}</code></dd></div>` +
        `<div><dt>${esc(t("옛 지갑 파일"))}</dt><dd>${esc(purged ? t("지웠어요") : t("보관했어요 — 되살리기 화면에서 되돌릴 수 있어요"))}</dd></div>` +
        `</dl>` +
        `<p class="wmv-note warn">${esc(t("새 지갑에는 아직 지갑 암호가 없어요. 지금 걸어 주세요."))}</p>` +
        `<div class="wmv-acts"><button type="button" class="wmv-go" id="wmv-enc" data-focus>${esc(t("새 지갑에 암호 걸기"))}</button></div>` +
        (purged
          ? ""
          : `<details class="wmv-purge"><summary>${esc(t("옛 지갑 영구 삭제"))}</summary>` +
            `<p>${esc(t("지우면 되돌릴 수 없어요. 옛 주소로 나중에 들어오는 돈(이미 올린 상품 등)은 옛 12단어로만 찾을 수 있어요. 옛 단어 종이는 버리지 마세요."))}</p>` +
            `<label class="wmv-pass"><span>${esc(tf("확인 문장 「{0}」을 그대로 적어 주세요", t(PHRASE_PURGE)))}</span><input id="wmv-phrase" autocomplete="off" spellcheck="false" /></label>` +
            sayHtml +
            `<div class="wmv-acts"><button type="button" class="wmv-danger" id="wmv-purge" disabled>${esc(t("영원히 지우기"))}</button></div></details>`),
      3,
    );
    on("#wmv-enc", () => { close(); deps.openEncrypt(); });
    const phrase = body?.querySelector<HTMLInputElement>("#wmv-phrase");
    const purgeBtn = body?.querySelector<HTMLButtonElement>("#wmv-purge");
    phrase?.addEventListener("input", () => { if (purgeBtn) purgeBtn.disabled = phrase.value.trim() !== PHRASE_PURGE && phrase.value.trim() !== t(PHRASE_PURGE); });
    on("#wmv-purge", async (b) => {
      lockBtn(b, t("지우는 중…"));
      try {
        const r = await deps.invoke<any>("wallet_move_purge", { confirm: PHRASE_PURGE });
        st = r.state;
        done();
      } catch (e) {
        unlockBtn(b);
        say(t(errText(e)));
      }
    });
  }

  // ── 열기 · 닫기 ─────────────────────────────────────────────────────
  const isOpen = () => !!sheet && !sheet.classList.contains("hidden");
  function close() {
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
    btcLine = "";
    paint(`<p class="wmv-lede">${esc(t("확인 중…"))}</p>`, 0);
    const s = await refresh();
    const stage = s.state?.stage ?? "";
    setStep(STEP_OF[stage] ?? 0);
    if (!s.state || stage === "closed") return intro();
    if (stage === "words") return held ? void reopenWords() : intro();
    if (stage === "ready") return void summary();
    if (stage === "moving") return progress(s.state.why ? t(s.state.why) : "");
    if (stage === "moved") return void check();
    if (stage === "verified") return switchView();
    if (stage === "switching") return stuck(s.state.why ? t(s.state.why) : t("바꾸는 중이에요…"));
    return done();
  }
  async function reopenWords() {
    try {
      const r = await deps.invoke<{ words: string[]; ask: number[] }>("wallet_move_begin");
      words = r.words;
      ask = r.ask;
      showWords();
    } catch (e) {
      intro();
      say(t(errText(e)));
    }
  }
  document.getElementById("wmv-close")?.addEventListener("click", close);
  sheet?.addEventListener("keydown", (e) => { if (e.key === "Escape" && !busy) { e.stopPropagation(); close(); } });
  return { open, close };
}
