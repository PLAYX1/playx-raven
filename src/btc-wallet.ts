/* 12-03 비트코인 지갑 화면 — 내 지갑 → 「비트코인」. 담기·받기·보내기만(장터 BTC 결제·맞바꾸기는 없다).
 *
 * - 열쇠: 같은 12단어의 BIP84(bc1q…). 지갑 비밀번호로 한 번 열면 러스트가 계정 xpub(공개)만 꺼내 이 컴퓨터에 둔다.
 *   개인키·12단어는 이 화면에 오지 않는다. 서명은 러스트(`btc_send`)가 하고, 그 전에 결제 확인 시트를 반드시 지난다.
 * - 장부: 공개 Esplora 두 곳(core/btc/esplora.ts) — 화면은 바깥에 못 나가므로 러스트 `btc_http` 가 대신 읽는다.
 * - 1회 한도 0.001 BTC · 먼지 거절 · 수수료 느림/보통/빠름 · 모두 보내기 · RBF(러스트).
 * - 어르신 우선: 단추 44px 이상·글자 한 줄 · 해요체 · 법정화폐 환산 없음 · 같은 내용 두 번 없음(받기·보내기·내역은 한 번에 하나).
 */
import "./btc-wallet.css";
import { t, tf } from "./i18n";
import { fmtSats, numLocale } from "./amount-ui";
import { parseAmountInput } from "./amount-locale";
import { confirmPayment } from "./pay-confirm";
import { heldQrAddresses } from "./pay-qr-store";
import { looksLikeSeedWords } from "./seed-leak";
import { accountFromXpub, type BtcAccount } from "../core/btc/derive";
import { BtcReadError, fees as readFees, history, scanWallet, spendable, type Fees, type Get, type HistoryRow, type Scan } from "../core/btc/esplora";
import {
  BTC_DUST_SATS, BTC_GAP_LIMIT, BTC_LIMIT_SATS, FEE_TIERS, checkBtcAddress, planForSigner, planSend,
  type BtcNet, type FeeTier, type SendPlan, type Utxo,
} from "../core/btc/rules";

type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export type BtcDeps = {
  invoke: Invoke;
  /** 지갑 비밀번호를 묻는다(취소면 null). */
  ask: (title: string, message: string) => Promise<string | null>;
  openUrl: (url: string) => void;
  active: () => boolean;
  errText: (e: unknown) => string;
};
type Status = { account: { xpub: string; checked: boolean | null } | null; other?: boolean; rules: { net: BtcNet } };
type View = "receive" | "send" | "history";

const LAST_KEY = "rv-btc-last";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const btc = (s: bigint) => fmtSats(s, { code: "BTC" });
const satText = (s: bigint) => tf("{0} sat", new Intl.NumberFormat(numLocale()).format(s));
const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* 저장 못 해도 화면은 돈다 */ } },
};

const ICON = {
  btc: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M9.5 7.5h3.6a2.2 2.2 0 0 1 0 4.4H9.5zM9.5 11.9h4.1a2.3 2.3 0 0 1 0 4.6H9.5zM9.5 7.5v9M11 6v1.5M11 16.5V18"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  in: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v14M6 12l6 6 6-6"/></svg>`,
  out: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20V6M6 12l6-6 6 6"/></svg>`,
  ok: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  warn: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17h.01"/></svg>`,
};

/** 홈 카드 한 줄 — 마지막으로 확인한 잔액(없으면 null). 네트워크 없이 읽는다. */
export function lastBtcSummary(): string | null {
  const raw = store.get(LAST_KEY);
  if (!raw || !/^\d+$/.test(raw)) return null;
  return btc(BigInt(raw));
}

export function mountBtc(host: HTMLElement, deps: BtcDeps) {
  let status: Status | null = null;
  let account: BtcAccount | null = null;
  let net: BtcNet = "main";
  let scan: Scan | null = null, coins: Utxo[] | null = null, feeTable: Fees | null = null, rows: HistoryRow[] | null = null;
  let readAt = 0, reading: Promise<void> | null = null, readProblem = "";
  let view: View = "receive", unit: "btc" | "sat" = "btc", tier: FeeTier = "normal", all = false, busy = false;
  let receiveIndex = 0, epoch = 0;
  let notice: { text: string; tone: "ok" | "bad" | "" ; txid?: string } = { text: "", tone: "" };

  const get: Get = (h, path) => deps.invoke<string>("btc_http", { host: h, path });
  const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

  function idxKey() { return `rv-btc-recv:${status?.account?.xpub.slice(-12) ?? ""}`; }

  async function loadStatus() {
    status = await deps.invoke<Status>("btc_status");
    net = status.rules.net;
    account = null;
    if (status.account) {
      try { account = accountFromXpub(status.account.xpub, net); } catch { account = null; }
      receiveIndex = Number(store.get(idxKey()) ?? 0) || 0;
    }
  }

  async function refresh(force = false) {
    if (!account) return;
    if (reading) return reading;
    if (!force && Date.now() - readAt < 30_000 && scan) return;
    const at = epoch;
    readProblem = "";
    paint();
    reading = (async () => {
      try {
        const s = await scanWallet(get, (c, i) => account!.address(c, i));
        const [u, f, h] = await Promise.all([spendable(get, s.addrs), readFees(get).catch(() => null), history(get, s.addrs).catch(() => null)]);
        if (at !== epoch) return;
        scan = s; coins = u; feeTable = f; rows = h; readAt = Date.now();
        receiveIndex = Math.max(receiveIndex, s.nextReceive);
        store.set(LAST_KEY, s.confirmed.toString());
      } catch (e) {
        if (at !== epoch) return;
        readProblem = e instanceof BtcReadError ? t("비트코인 장부를 읽지 못했어요. 인터넷 연결을 확인하고 다시 확인해 주세요. 잔액이 0이라는 뜻은 아니에요.") : deps.errText(e);
      } finally { reading = null; if (at === epoch) paint(); }
    })();
    return reading;
  }

  // ── 그리기 ──────────────────────────────────────────────────────────
  /** 다시 그려도 적던 주소·금액은 남긴다(장부를 다 읽어 화면이 바뀌어도 지워지지 않게). */
  function paint() {
    const keep = ["btc-to", "btc-qty"].map((id) => q<HTMLInputElement>("#" + id)?.value ?? null);
    const focused = (document.activeElement as HTMLElement | null)?.id;
    draw();
    ["btc-to", "btc-qty"].forEach((id, i) => { const el = q<HTMLInputElement>("#" + id); if (el && keep[i] !== null && !el.value) el.value = keep[i]!; });
    if (focused === "btc-to" || focused === "btc-qty") q<HTMLInputElement>("#" + focused)?.focus();
    if (view === "send") paintSendSummary();
  }
  function draw() {
    if (!status) { host.innerHTML = `<p class="btc-meta">${esc(t("확인 중…"))}</p>`; return; }
    if (!account) { paintClosed(); return; }
    const reading_ = !!reading;
    const bal = scan ? btc(scan.confirmed) : readProblem ? t("확인 못 함") : t("확인 중…");
    const pending = scan && scan.pending !== 0n
      ? `<p class="btc-pending">${esc(scan.pending > 0n ? tf("들어오는 중 {0} · 장부 확인을 기다려요", btc(scan.pending)) : tf("나가는 중 {0} · 장부 확인을 기다려요", btc(-scan.pending)))}</p>` : "";
    const checked = scan ? `<p class="btc-meta">${esc(t("공개 장부 두 곳에서 확인했어요."))}</p>` : "";
    host.innerHTML =
      `<div class="btc-card btc-balance">` +
        `<div class="btc-top"><span class="btc-coin">${ICON.btc}<b>${esc(t("내 비트코인"))}</b>${net === "test" ? `<em class="btc-test">${esc(t("시험넷"))}</em>` : ""}</span>` +
        `<button type="button" class="ghost btc-refresh" data-btc="refresh" ${reading_ ? "disabled" : ""}>${ICON.refresh}<span>${esc(reading_ ? t("확인 중…") : t("새로 확인"))}</span></button></div>` +
        `<strong class="btc-amount" translate="no">${esc(bal)}</strong>${pending}${checked}` +
        (readProblem ? `<p class="btc-problem" role="alert">${ICON.warn}<span>${esc(readProblem)}</span></p>` : "") +
      `</div>` +
      // 알림(보냄·실패)은 잔액 바로 아래 — 눈이 가는 자리.
      (notice.text ? `<p class="btc-notice ${notice.tone}" role="status">${notice.tone === "ok" ? ICON.ok : notice.tone === "bad" ? ICON.warn : ""}<span>${esc(notice.text)}</span>${notice.txid ? ` <button type="button" class="linkish" data-btc="tx" data-txid="${esc(notice.txid)}">${esc(t("장부에서 보기"))}</button>` : ""}</p>` : "") +
      `<div class="btc-seg" role="tablist" aria-label="${esc(t("비트코인 지갑"))}">` +
        (["receive", "send", "history"] as View[]).map((v) =>
          `<button type="button" role="tab" class="btc-segb${view === v ? " on" : ""}" aria-selected="${view === v}" data-btc-view="${v}">${v === "receive" ? ICON.in : v === "send" ? ICON.out : ICON.ok}<span>${esc(t(v === "receive" ? "받기" : v === "send" ? "보내기" : "내역"))}</span></button>`).join("") +
      `</div>` +
      `<div class="btc-card btc-panel" role="tabpanel">${view === "receive" ? receiveHtml() : view === "send" ? sendHtml() : historyHtml()}</div>` +
      "";
    if (view === "receive") void paintQr();
  }

  function paintClosed() {
    const other = status?.other;
    host.innerHTML =
      `<div class="btc-card btc-open">` +
        `<span class="btc-coin btc-coin-lg">${ICON.btc}<b>${esc(t("비트코인 지갑"))}</b></span>` +
        `<p>${esc(other ? t("지갑을 바꾸셨어요. 지금 지갑의 비트코인을 보려면 한 번 다시 열어 주세요.") : t("지금 쓰는 12단어에서 나오는 비트코인 지갑이에요. 새 복구 단어는 필요 없어요."))}</p>` +
        `<p class="btc-meta">${esc(t("지갑 비밀번호로 한 번 열면, 이 컴퓨터가 받는 주소만 기억해요. 비밀 열쇠는 저장하지 않아요."))}</p>` +
        `<button type="button" class="btc-primary" data-btc="open">${esc(t("비트코인 지갑 열기"))}</button>` +
        (notice.text ? `<p class="btc-notice ${notice.tone}" role="status">${esc(notice.text)}</p>` : "") +
      `</div>`;
  }

  /**
   * 받기 주소 — 결제 QR(src/pay-qr.ts)이 쥐고 있는 주소는 건너뛴다(같은 주소로 두 사람이 내면 누가 냈는지 모른다).
   * 받은 적 없는 첫 자리 + 19(gap 20) 안에서만. 그 안이 모두 결제 QR 주소면 주소를 보이지 않는다(겹쳐 보이지 않게 — null).
   */
  function receiveSlot(): number | null {
    if (!account || !status?.account) return null;
    const held = heldQrAddresses(status.account.xpub, Date.now());
    const next = scan?.nextReceive ?? 0, top = next + 19;
    for (let i = Math.max(receiveIndex, next); i <= top; i++) if (!held.has(account.address(0, i))) return i;
    for (let i = next; i <= top; i++) if (!held.has(account.address(0, i))) return i;
    return null;
  }
  function receiveAddress() {
    const i = receiveSlot();
    return i === null || !account ? "" : account.address(0, i);
  }
  function receiveHtml() {
    const a = receiveAddress();
    if (!a) return `<div class="btc-recv"><p class="btc-meta">${esc(t("지금은 결제 QR들이 받는 주소를 모두 쓰고 있어요. 앞 결제 QR이 끝나거나 시간이 지나면 다시 보여 드려요."))}</p></div>`;
    return `<div class="btc-recv">` +
      `<img class="btc-qr" id="btc-qr" width="196" height="196" alt="${esc(t("받는 주소 QR 코드"))}" />` +
      `<div class="btc-recv-body">` +
        `<p class="btc-label">${esc(t("내 비트코인 받는 주소"))}</p>` +
        `<code class="btc-addr" translate="no" id="btc-addr">${esc(a)}</code>` +
        `<div class="btc-row"><button type="button" data-btc="copy">${ICON.copy}<span>${esc(t("주소 복사"))}</span></button>` +
        `<button type="button" class="ghost" data-btc="new">${ICON.plus}<span>${esc(t("새 주소"))}</span></button></div>` +
        `<p class="btc-warnline">${ICON.warn}<span>${esc(t("비트코인(BTC)만 보내 주세요. RVN이나 다른 코인을 보내면 찾을 수 없어요."))}</span></p>` +
      `</div></div>`;
  }
  async function paintQr() {
    const img = q<HTMLImageElement>("#btc-qr"), a = receiveAddress();
    if (!img || !a) return;
    try {
      const svg = await deps.invoke<string>("qr_svg", { text: "bitcoin:" + a });
      if (q<HTMLImageElement>("#btc-qr") === img && receiveAddress() === a) img.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    } catch { img.hidden = true; }
  }

  function sendHtml() {
    const tiers = FEE_TIERS.map((f) => {
      const rate = feeTable?.[f.key];
      return `<label class="btc-tier${tier === f.key ? " on" : ""}"><input type="radio" name="btc-tier" value="${f.key}" ${tier === f.key ? "checked" : ""} ${rate ? "" : "disabled"} />` +
        `<b>${esc(t(f.label))}</b><span>${esc(t(f.eta))}</span><small data-tier-fee="${f.key}">${esc(rate ? tf("{0} sat/vB", String(rate)) : t("확인 전"))}</small></label>`;
    }).join("");
    return `<div class="btc-send">` +
      `<label class="btc-label" for="btc-to">${esc(t("받는 비트코인 주소"))}</label>` +
      `<input id="btc-to" class="btc-input" autocomplete="off" spellcheck="false" translate="no" placeholder="bc1q…" />` +
      `<p class="btc-field-note" id="btc-to-note" aria-live="polite"></p>` +
      `<div class="btc-amount-row"><label class="btc-label" for="btc-qty">${esc(t("보낼 금액"))}</label>` +
        `<div class="btc-unit" role="group" aria-label="${esc(t("단위"))}"><button type="button" class="${unit === "btc" ? "on" : ""}" data-btc-unit="btc">BTC</button><button type="button" class="${unit === "sat" ? "on" : ""}" data-btc-unit="sat">sat</button></div></div>` +
      `<div class="btc-row"><input id="btc-qty" class="btc-input" inputmode="decimal" autocomplete="off" ${all ? "disabled" : ""} placeholder="${unit === "btc" ? "0.0005" : "50000"}" />` +
        `<button type="button" class="ghost${all ? " on" : ""}" data-btc="all" aria-pressed="${all}">${esc(t("모두 보내기"))}</button></div>` +
      `<p class="btc-field-note" id="btc-qty-note" aria-live="polite">${esc(tf("한 번에 {0}까지 보낼 수 있어요.", btc(BTC_LIMIT_SATS)))}</p>` +
      `<p class="btc-label">${esc(t("수수료"))}</p><div class="btc-tiers" role="radiogroup" aria-label="${esc(t("수수료"))}">${tiers}</div>` +
      `<div class="btc-sum" id="btc-sum" aria-live="polite"></div>` +
      `<button type="button" class="btc-primary" data-btc="send" id="btc-go" disabled>${esc(t("보내기 확인"))}</button>` +
    `</div>`;
  }

  function historyHtml() {
    if (!rows) return `<p class="btc-meta">${esc(scan ? t("내역을 읽지 못했어요. 새로 확인을 눌러 주세요.") : t("확인 중…"))}</p>`;
    if (!rows.length) return `<p class="btc-meta">${esc(t("아직 주고받은 비트코인이 없어요."))}</p>`;
    const day = (s: number | null) => s ? new Intl.DateTimeFormat(numLocale(), { dateStyle: "medium" }).format(new Date(s * 1000)) : t("장부 확인 중");
    return `<ul class="btc-hist">` + rows.map((r) =>
      `<li><span class="btc-hist-ico ${r.delta >= 0n ? "in" : "out"}">${r.delta >= 0n ? ICON.in : ICON.out}</span>` +
      `<span class="btc-hist-main"><b translate="no">${esc((r.delta >= 0n ? "+" : "−") + btc(r.delta >= 0n ? r.delta : -r.delta))}</b><small>${esc(r.confirmed ? day(r.time) : t("장부 확인 중"))}</small></span>` +
      `<button type="button" class="ghost" data-btc="tx" data-txid="${esc(r.txid)}">${esc(t("자세히"))}</button></li>`).join("") + `</ul>`;
  }

  // ── 보내기 계산 ──────────────────────────────────────────────────────
  type Draft = { ok: true; plan: SendPlan } | { ok: false; text: string; field?: "to" | "qty" };
  function readDraft(): Draft {
    const toEl = q<HTMLInputElement>("#btc-to"), qtyEl = q<HTMLInputElement>("#btc-qty");
    const toRaw = toEl?.value ?? "";
    if (looksLikeSeedWords(toRaw)) {
      if (toEl) toEl.value = "";
      return { ok: false, field: "to", text: t("복구 단어처럼 보여서 지웠어요. 복구 단어는 어디에도 붙여 넣지 마세요. 레이븐볼트는 복구 단어를 묻지 않아요.") };
    }
    const to = checkBtcAddress(toRaw, net);
    if (!to.ok) {
      const why = { empty: "", rvn: t("RVN 주소예요. 비트코인 주소(bc1…, 1…, 3…)를 넣어 주세요."), network: t("다른 망(시험넷)의 주소예요. 보낼 수 없어요."),
        checksum: t("주소 글자가 하나 틀렸어요. 다시 복사해 붙여 넣어 주세요."), format: t("비트코인 주소가 아니에요.") }[to.reason];
      return { ok: false, field: "to", text: why };
    }
    let amount: bigint | "all" = "all";
    if (!all) {
      const raw = qtyEl?.value ?? "";
      const p = parseAmountInput(raw, numLocale(), { decimals: unit === "btc" ? 8 : 0, maxSats: 2_100_000_000_000_000n });
      if (!p.ok) return { ok: false, field: "qty", text: p.problem === "empty" ? "" : p.problem === "too-many-decimals" ? (unit === "btc" ? t("소수점 아래는 8자리까지예요.") : t("sat 은 정수로 적어 주세요.")) : t("금액을 숫자로 적어 주세요.") };
      amount = p.sats;
      if (amount > BTC_LIMIT_SATS) return { ok: false, field: "qty", text: tf("한 번에 {0}까지만 보낼 수 있어요.", btc(BTC_LIMIT_SATS)) };
      if (amount < BTC_DUST_SATS) return { ok: false, field: "qty", text: tf("너무 적어요. {0} 이상 보내 주세요.", satText(BTC_DUST_SATS)) };
    }
    if (!coins || !feeTable || !scan) return { ok: false, text: readProblem || t("장부를 확인하는 중이에요. 잠시만 기다려 주세요.") };
    const r = planSend({ utxos: coins, toScriptLen: to.script.length, to: to.address, amount, feeRate: feeTable[tier], changeIndex: scan.nextChange });
    if (!r.ok) {
      const text = { dust: tf("너무 적어요. {0} 이상 보내 주세요.", satText(BTC_DUST_SATS)), limit: tf("한 번에 {0}까지만 보낼 수 있어요.", btc(BTC_LIMIT_SATS)),
        balance: t("잔액이 모자라요. 수수료까지 함께 있어야 해요."), fee_cap: t("수수료가 너무 높아요. 「느림」을 고르거나 금액을 줄여 주세요."),
        no_coins: t("보낼 수 있는 비트코인이 없어요. 들어오는 돈은 장부 확인(보통 10분~1시간) 뒤에 쓸 수 있어요.") }[r.problem];
      return { ok: false, text };
    }
    return r;
  }
  function paintSendSummary() {
    const sum = q("#btc-sum"), go = q<HTMLButtonElement>("#btc-go");
    if (!sum || !go) return;
    const d = readDraft();
    const toNote = q("#btc-to-note"), qtyNote = q("#btc-qty-note");
    if (toNote) { toNote.textContent = !d.ok && d.field === "to" ? d.text : ""; toNote.classList.toggle("bad", !d.ok && d.field === "to" && !!d.text); }
    if (qtyNote) {
      const bad = !d.ok && d.field === "qty" && !!d.text;
      qtyNote.textContent = bad ? (d as { text: string }).text : d.ok && d.plan.capped ? tf("모두가 한도보다 많아서 한 번에 보낼 수 있는 {0}만 채웠어요.", btc(BTC_LIMIT_SATS)) : tf("한 번에 {0}까지 보낼 수 있어요.", btc(BTC_LIMIT_SATS));
      qtyNote.classList.toggle("bad", bad);
    }
    if (all && d.ok) { const el = q<HTMLInputElement>("#btc-qty"); if (el) el.value = unit === "btc" ? fmtSats(d.plan.amount, { code: "", grouping: false }) : d.plan.amount.toString(); }
    for (const f of FEE_TIERS) {
      const el = q(`[data-tier-fee="${f.key}"]`), rate = feeTable?.[f.key];
      if (el && rate) el.textContent = tf("{0} sat/vB", String(rate));
    }
    go.disabled = busy || !d.ok;
    if (!d.ok) { sum.innerHTML = !d.field && d.text ? `<p class="btc-field-note bad">${esc(d.text)}</p>` : ""; return; }
    const p = d.plan;
    sum.innerHTML =
      `<div class="btc-sumrow"><span>${esc(t("수수료"))}</span><b translate="no">${esc(btc(p.fee))}<small>${esc(tf("{0} · {1} sat/vB", t(FEE_TIERS.find((f) => f.key === tier)!.eta), String(p.feeRate)))}</small></b></div>` +
      `<div class="btc-sumrow btc-total"><span>${esc(t("모두 나가는 돈"))}</span><b translate="no">${esc(btc(p.amount + p.fee))}</b></div>`;
  }

  async function send() {
    if (busy) return;
    const d = readDraft();
    if (!d.ok) { paintSendSummary(); return; }
    if (Date.now() - readAt > 60_000) {
      // 오래된 동전 목록으로 서명하지 않는다 — 다시 읽고, 못 읽으면 멈춘다.
      await refresh(true);
      if (Date.now() - readAt > 60_000) { notice = { text: readProblem || t("장부를 확인하는 중이에요. 잠시만 기다려 주세요."), tone: "bad" }; paint(); return; }
      paint();
    }
    const fresh = readDraft();
    if (!fresh.ok) { paintSendSummary(); return; }
    const p = fresh.plan;
    busy = true; paintSendSummary();
    try {
      const yes = await confirmPayment({
        coin: "BTC", title: "비트코인 보내기 확인", receive: "BTC", qty: null, priceAtoms: p.amount, feeAtoms: 0n, feeIncluded: true,
        payTo: p.to, networkFeeAtoms: p.fee, note: "받는 주소를 한 글자씩 다시 확인해 주세요. 레이븐볼트는 돈을 맡지 않아요.",
      });
      if (!yes || !deps.active()) return;
      const pass = await deps.ask(t("지갑 비밀번호"), t("비트코인을 보내려면 지갑 비밀번호가 필요해요. 서명한 뒤 지갑을 바로 잠가요."));
      if (!pass) return;
      const r = await deps.invoke<{ txid: string; amountSats: string; feeSats: string }>("btc_send", { passphrase: pass, plan: planForSigner(p) });
      notice = { text: tf("{0} 보냈어요. 장부에 기록되면 내역에 확정으로 바뀌어요.", btc(BigInt(r.amountSats))), tone: "ok", txid: r.txid };
      all = false; view = "history";
      void refresh(true);
      setTimeout(() => { if (deps.active()) void refresh(true); }, 8_000);
    } catch (e) {
      notice = { text: deps.errText(e), tone: "bad" };
    } finally { busy = false; paint(); }
  }

  async function open() {
    if (busy) return;
    busy = true;
    try {
      const pass = await deps.ask(t("지갑 비밀번호"), t("비트코인 지갑을 열어요. 받는 주소를 만들 공개 번호만 꺼낸 뒤 지갑을 바로 잠가요."));
      if (!pass) return;
      await deps.invoke("btc_account_reveal", { passphrase: pass });
      notice = { text: "", tone: "" };
      await loadStatus();
      void refresh(true);
    } catch (e) { notice = { text: deps.errText(e), tone: "bad" }; }
    finally { busy = false; paint(); }
  }

  // ── 누르기 ──────────────────────────────────────────────────────────
  host.addEventListener("click", (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-btc],[data-btc-view],[data-btc-unit]");
    if (!el || !host.contains(el)) return;
    if (el.dataset.btcView) { view = el.dataset.btcView as View; notice = { text: "", tone: "" }; paint(); return; }
    if (el.dataset.btcUnit) {
      const qty = q<HTMLInputElement>("#btc-qty");
      const before = qty && !all ? parseAmountInput(qty.value, numLocale(), { decimals: unit === "btc" ? 8 : 0 }) : null;
      unit = el.dataset.btcUnit as "btc" | "sat";
      const to = q<HTMLInputElement>("#btc-to")?.value ?? "";
      paint();
      const toEl = q<HTMLInputElement>("#btc-to"); if (toEl) toEl.value = to;
      const qtyEl = q<HTMLInputElement>("#btc-qty");
      if (qtyEl && before?.ok) qtyEl.value = unit === "btc" ? fmtSats(before.sats, { code: "", grouping: false }) : before.sats.toString();
      paintSendSummary();
      return;
    }
    switch (el.dataset.btc) {
      case "open": void open(); break;
      case "refresh": void refresh(true); break;
      case "copy": {
        const a = receiveAddress();
        void navigator.clipboard.writeText(a).then(() => { notice = { text: t("주소를 복사했어요. 보내는 쪽에 붙여 넣은 뒤 앞뒤 글자를 한 번 더 확인해 주세요."), tone: "ok" }; paint(); },
          () => { notice = { text: t("복사하지 못했어요. 주소를 직접 선택해 복사해 주세요."), tone: "bad" }; paint(); });
        break;
      }
      case "new": {
        // 다음 빈 자리 — 결제 QR 이 쥔 주소는 건너뛴다(gap 20 안에서만).
        const top = (scan?.nextReceive ?? 0) + BTC_GAP_LIMIT - 1, cur = receiveSlot();
        const held = status?.account ? heldQrAddresses(status.account.xpub, Date.now()) : new Set<string>();
        let i = (cur ?? receiveIndex) + 1;
        while (account && i <= top && held.has(account.address(0, i))) i++;
        if (i > top) { notice = { text: tf("아직 받지 않은 주소가 {0}개예요. 먼저 받은 뒤에 새 주소를 만들 수 있어요.", String(BTC_GAP_LIMIT)), tone: "" }; paint(); break; }
        receiveIndex = i; store.set(idxKey(), String(receiveIndex));
        notice = { text: t("새 주소를 만들었어요. 예전 주소로 받아도 그대로 들어와요."), tone: "ok" }; paint();
        break;
      }
      case "all": all = !all; { const to = q<HTMLInputElement>("#btc-to")?.value ?? ""; paint(); const toEl = q<HTMLInputElement>("#btc-to"); if (toEl) toEl.value = to; paintSendSummary(); } break;
      case "send": void send(); break;
      case "tx": { const id = el.dataset.txid ?? ""; if (/^[0-9a-f]{64}$/.test(id)) deps.openUrl(`https://mempool.space/${net === "test" ? "testnet/" : ""}tx/${id}`); break; }
    }
  });
  host.addEventListener("input", (ev) => {
    const id = (ev.target as HTMLElement).id;
    if (id === "btc-to" || id === "btc-qty") paintSendSummary();
  });
  host.addEventListener("change", (ev) => {
    const el = ev.target as HTMLInputElement;
    if (el.name === "btc-tier") {
      tier = el.value as FeeTier;
      host.querySelectorAll(".btc-tier").forEach((l) => l.classList.toggle("on", l.contains(el)));
      paintSendSummary();
    }
  });
  window.addEventListener("desktop-language-change", () => { if (deps.active()) { const to = q<HTMLInputElement>("#btc-to")?.value; paint(); const el = q<HTMLInputElement>("#btc-to"); if (el && to) el.value = to; } });

  return {
    async enter() {
      epoch++;
      try { await loadStatus(); } catch (e) { status = null; host.innerHTML = `<p class="btc-problem" role="alert">${ICON.warn}<span>${esc(deps.errText(e))}</span></p>`; return; }
      paint();
      void refresh(false);
    },
    leave() { epoch++; notice = { text: "", tone: "" }; },
  };
}
