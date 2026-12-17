/* 12-03 결제 QR(물건·서비스 값) — 데스크탑. 내 지갑 → 「결제 QR」(QR 그림 줄). 폰 phone/screens/btc/BtcPay.tsx 와 같은 흐름 · 넓은 창 배치.
 *
 * 판매자(결제 QR 만들기): 이름 · 물건/서비스 · RVN 값(기본) · BTC 값(선택, 운영자 BTC 주소가 정해진 뒤에만) → 두 금액 확인
 *   (지난 비율과 3배 넘게 다르면 「0 의 개수」 경고) → QR(30분). 받음 상태는 맨 위에 붙어 있다. BTC 는 QR 마다 새 주소 + 기준선,
 *   「받았어요」는 조회 두 곳이 모두 블록 확인일 때만. RVN 은 내 노드에서 판매자 몫과 사토시까지 같은 새 출력.
 *   받으면 초록 띠 하나만 남기고 QR·복사·0-conf 경고를 거둔다(QR 잠김). 지금 QR 은 이 컴퓨터에 남아 화면을 떠났다 와도 이어진다.
 * 손님(결제 QR 읽기): 붙여 넣기 · QR 그림 열기 → RVN(기본·크게) | BTC(보조·「느려요」) → RVN 은 결제 확인 시트 → 노드 sendmany(러스트 pay_qr_rvn),
 *   BTC 는 빠름(기본)·보통 두 단계 · 세 줄(내가 내는 값 · 네트워크 수수료 · 합계, BTC 로) → 지갑 비밀번호 → 러스트 btc_pay_order(서명).
 *   보낸 뒤는 주황 「보냈어요 · 블록 확인 기다리는 중」(초록 완료 아님). 같은 QR(ref)은 「이미 낸 결제예요」.
 * 🔴 열쇠·복구 단어는 이 파일에 오지 않는다. 이용료·출력은 러스트가 주문에서 다시 계산한다.
 */
import "./pay-qr.css";
import { t, tf } from "./i18n";
import { fmtSats, numLocale } from "./amount-ui";
import { parseAmountInput } from "./amount-locale";
import { accountFromXpub, type BtcAccount } from "../core/btc/derive";
import { BtcReadError, fees as readFees, scanWallet, spendable, type Fees, type Get, type Scan } from "../core/btc/esplora";
import { BTC_GAP_LIMIT, BTC_LIMIT_SATS, FEE_TIERS, type BtcNet, type FeeTier, type Utxo } from "../core/btc/rules";
import {
  BtcPayError, btcAddressTxids, btcFeeSplit, btcOffered, btcOverLimit, btcPayReady, findRvnReceipt, makePayRequest,
  operatorBtcAddress, orderForSigner, assertBtcOrderPlan, payRequestExpired, payRequestText, planBtcOrderPayment, ratioLooksOff, readPayRequest,
  rvnPaySplit, watchBtcReceipt, PAY_QR_TTL_MS, type BtcOrderPlan, type BtcReceiptState, type PayKind, type PayRequest, type RvnSeen,
} from "../core/market/btc-pay";
import { acctKey, mutateStore, mutateStoreStrict, pickQrAddress, readStore, recentlySpent, reuseFor, type MadeQr, type Store } from "./pay-qr-store";

type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export type PayQrDeps = {
  invoke: Invoke;
  ask: (title: string, message: string) => Promise<string | null>;
  confirmPay: (s: import("./pay-confirm").PaySheet) => Promise<boolean>;
  active: () => boolean;
  errText: (e: unknown) => string;
  openUrl: (url: string) => void;
  now?: () => number;
  /** 비트코인 지갑 「내역」으로(전달 확인 필요일 때 — 데스크탑의 거래 보관함). */
  openBtcHistory?: () => void;
  /** 내 지갑(RVN) 기록으로(RVN 결제가 전달 확인 필요일 때). */
  openRvnHistory?: () => void;
  /** 낸 뒤(지갑 홈 잔액을 새로 읽게). */
  paid?: () => void;
};
/** 러스트가 붙이는 표지(번역 전 글 앞머리). 화면은 **이것만** 보고 가른다 — 번역된 글로 가르지 않는다. */
type Marker = "PAYQR_UNSURE" | "PAYQR_REJECTED" | "BTC_UNSURE" | "BTC_REJECTED" | "NEED_PASS";
const rawErr = (e: unknown): string => String(e instanceof Error ? e.message : e ?? "").trim();
const RESEND_SAY = "전달됐는지 확인하지 못했어요. 같은 거래만 다시 보내요.";
const markerOf = (e: unknown): Marker | null => (/^(PAYQR_UNSURE|PAYQR_REJECTED|BTC_UNSURE|BTC_REJECTED|NEED_PASS): /.exec(rawErr(e))?.[1] as Marker | undefined) ?? null;

// ── 글자 ─────────────────────────────────────────────────────────────
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const btc = (n: number | bigint) => fmtSats(BigInt(n), { code: "BTC" });
const rvn = (n: number | bigint) => fmtSats(BigInt(n));
const satText = (n: number | bigint) => tf("= {0} sat", new Intl.NumberFormat(numLocale()).format(BigInt(n)));
const PAY_TIERS: FeeTier[] = ["fast", "normal"];
const tierOf = (k: FeeTier) => FEE_TIERS.find((f) => f.key === k)!;
const POLL_MS = 15_000;

const ICON = {
  qr: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1"/><path d="M14 14h2.5v2.5H14zM18 18h2.5v2.5H18zM14 20.5h2M20.5 14v2"/></svg>`,
  scan: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M4 12h16"/></svg>`,
  ok: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  warn: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17h.01"/></svg>`,
  wait: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
  btc: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M9.5 7.5h3.6a2.2 2.2 0 0 1 0 4.4H9.5zM9.5 11.9h4.1a2.3 2.3 0 0 1 0 4.6H9.5zM9.5 7.5v9M11 6v1.5M11 16.5V18"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>`,
  img: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M20.5 16l-5-5-8 8.5"/></svg>`,
};

type Mode = "sell" | "pay";
type Page = "make" | "confirm" | "show" | "read" | "choose" | "review" | "sent";
type BtcCtx = { net: BtcNet; operator: string | null; account: BtcAccount | null; xpub: string | null; scan: Scan | null; coins: Utxo[] | null; fees: Fees | null; problem: string; readAt: number };
/** BTC 결제 직전 잔액·조각이 이보다 오래됐으면 다시 읽는다. */
const STALE_MS = 60_000;

export function mountPayQr(host: HTMLElement, deps: PayQrDeps) {
  const now = () => (deps.now ? deps.now() : Date.now());
  const get: Get = (h, path) => deps.invoke<string>("btc_http", { host: h, path });
  let store: Store = readStore();
  /** 저장소를 새로 읽어 고친 뒤 바로 쓴다(두 화면·두 창이 서로 덮어쓰지 않게). */
  const save = (change: (s: Store) => Store) => { store = mutateStore(change, ctx.net); };
  let mode: Mode = "sell", page: Page = "make", busy = false, epoch = 0;
  let notice: { text: string; tone: "ok" | "bad" | "warn" | "" } = { text: "", tone: "" };
  let ctx: BtcCtx = { net: "main", operator: null, account: null, xpub: null, scan: null, coins: null, fees: null, problem: "", readAt: 0 };
  /** 저장된 결제 QR 이 **지금 지갑** 것인가(ref → 참·거짓). 지갑을 바꾼 뒤 옛 지갑 QR 을 띄우거나 지켜보지 않는다. null = 아직 확인 전. */
  let owners: Record<string, boolean> | null = null;
  let ctxLoading: Promise<void> | null = null;
  // 판매자 입력
  const form = { title: "", kind: "goods" as PayKind, rvn: "", btc: "" };
  let draft: PayRequest | null = null;
  let btcState: BtcReceiptState | null = null, rvnState: "none" | "pending" | "confirmed" | null = null, watching = false, pollTimer = 0, clockTimer = 0;
  /** 「새 결제 QR」 전에 못 받은 QR 들의 상태(ref → 줄). */
  let earlierState: Record<string, "none" | "pending" | "one"> = {};
  // 손님
  let pasted = "", request: PayRequest | null = null, choice: "rvn" | "btc" = "rvn", tier: FeeTier = "fast";
  /** RVN: 확인 창을 보는 동안은 「확인 중」, 노드에 보낸 뒤에만 「보내는 중」. */
  let sending = false;
  let sent: { via: "btc" | "rvn"; txid: string; paySats: number; feeSats: number | null; unsure?: boolean } | null = null;
  /** 「이미 낸 결제」 잠금 풀기 — 노드·장부가 **분명히 거절**했을 때만(또는 확인 결과 안 나갔을 때). */
  const unlock = (ref: string) => save((s) => { const paid = { ...s.paid }; if (!paid[ref]?.txid || paid[ref]?.unsure) delete paid[ref]; return { ...s, paid }; });
  /** 화면에 보일 말 — 표지를 떼고 번역한다. */
  const shown = (e: unknown) => deps.errText(rawErr(e).replace(/^[A-Z_]+: /, ""));

  const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
  const say = (text: string, tone: typeof notice.tone = "") => { notice = { text, tone }; };

  // ── 비트코인 쪽 준비(열어 둔 지갑의 xpub 만 · 열쇠 없음) ─────────────
  async function loadBtc(force = false): Promise<void> {
    if (ctxLoading) return ctxLoading;
    if (!force && ctx.scan && ctx.fees) return;
    const at = epoch;
    ctxLoading = (async () => {
      try {
        const st = await deps.invoke<{ account: { xpub: string } | null; rules: { net: BtcNet; payOperator?: string | null } }>("btc_status");
        ctx.net = st.rules.net;
        ctx.operator = st.rules.payOperator ?? null;
        ctx.xpub = st.account?.xpub ?? null;
        ctx.account = null;
        if (ctx.xpub) { try { ctx.account = accountFromXpub(ctx.xpub, ctx.net); } catch { ctx.account = null; } }
        store = readStore(ctx.net);
        if (!ctx.account || !btcPayReady(ctx.net, ctx.operator)) return;
        const s = await scanWallet(get, (c, i) => ctx.account!.address(c, i));
        const [u, f] = await Promise.all([spendable(get, s.addrs), readFees(get).catch(() => null)]);
        if (at !== epoch) return;
        ctx.scan = s; ctx.coins = u; ctx.fees = f; ctx.problem = ""; ctx.readAt = now();
      } catch (e) {
        ctx.problem = e instanceof BtcReadError ? t("비트코인 장부를 읽지 못했어요. 인터넷 연결을 확인하고 다시 확인해 주세요. 잔액이 0이라는 뜻은 아니에요.") : shown(e);
      } finally { ctxLoading = null; if (at === epoch) paint(); }
    })();
    return ctxLoading;
  }
  const btcReady = () => btcPayReady(ctx.net, ctx.operator);
  /**
   * 저장된 판매자 QR 들이 지금 지갑 것인지 본다: RVN 받는 주소는 노드가 「내 것」이라 해야 하고(모르면 그대로 둔다),
   * BTC 주소는 만든 BTC 계정이 지금 열린 계정이어야 한다. 아닌 QR 은 띄우지도 지켜보지도 않는다(저장은 남는다 — 옛 지갑으로 돌아오면 다시 보인다).
   */
  let ownersBusy = false;
  async function verifyOwners() {
    if (ownersBusy) return;
    ownersBusy = true;
    try {
      // 지금 열린 BTC 계정(공개 xpub)만 따로 묻는다 — 장부 훑기를 기다리지 않는다.
      let xpub: string | null = ctx.xpub;
      try { const st = await deps.invoke<{ account: { xpub: string } | null; rules: { net: BtcNet } }>("btc_status"); xpub = st.account?.xpub ?? null; ctx.net = st.rules.net; } catch { /* 못 읽으면 앞서 읽은 값 */ }
      const s = readStore(ctx.net), all = [s.current, ...s.earlier].filter((c): c is MadeQr => !!c);
      const addrs = [...new Set(all.map((c) => c.request.rvn?.payTo).filter((a): a is string => !!a))];
      let mine: (boolean | null)[] = [];
      try { mine = addrs.length ? await deps.invoke<(boolean | null)[]>("pay_qr_mine", { addresses: addrs }) : []; } catch { mine = addrs.map(() => null); }
      const key = xpub ? acctKey(xpub) : null;
      const btcOk = (c: MadeQr) => !c.request.btc || (!!key && (c.acct ? c.acct === key : (s.btc[key] ?? []).some((a) => a.address === c.request.btc!.payTo)));
      const next: Record<string, boolean> = {};
      for (const c of all) {
        const i = c.request.rvn ? addrs.indexOf(c.request.rvn.payTo) : -1;
        next[c.request.ref] = (i < 0 || mine[i] !== false) && btcOk(c);
      }
      owners = next;
    } finally {
      ownersBusy = false;
      store = readStore(ctx.net);
      if (mode === "sell" && deps.active()) {
        if (page === "show" && !mineQr(store.current)) page = "make";
        paint();
        if (page === "show") startWatch();
      }
    }
  }
  /** 지금 지갑의 QR 인가(확인 전이면 아니다 — 띄우지 않는다). */
  const mineQr = (c: MadeQr | undefined): c is MadeQr => !!c && owners !== null && owners[c.request.ref] !== false && c.request.ref in owners;
  const currentQr = () => (mineQr(store.current) ? store.current : undefined);
  const earlierQrs = () => store.earlier.filter((c) => mineQr(c));
  /** 비트코인 지갑을 이 화면에서 바로 연다(지갑 비밀번호 → 공개 xpub 만). 결제 화면을 떠나지 않는다. */
  async function openBtcHere() {
    if (busy) return;
    busy = true; paint();
    try {
      const pass = await deps.ask(t("지갑 비밀번호"), t("비트코인 지갑을 열어요. 받는 주소를 만들 공개 번호만 꺼낸 뒤 지갑을 바로 잠가요."));
      if (!pass) return;
      await deps.invoke("btc_account_reveal", { passphrase: pass });
      busy = false;
      await loadBtc(true);
      if (request && !request.rvn && btcOffered(request)) choice = "btc";
      say("");
    } catch (e) { say(shown(e), "bad"); }
    finally { busy = false; paint(); }
  }

  // ── 그리기 ──────────────────────────────────────────────────────────
  function paint() {
    const focused = (document.activeElement as HTMLElement | null)?.id;
    host.innerHTML = frame();
    if (focused) { const el = q<HTMLElement>("#" + focused); if (el && el.tagName !== "BUTTON") el.focus(); }
    if (page === "show") void paintQr();
    if (page === "make") paintMakeNotes();
  }
  function frame(): string {
    const seg = page === "make" || page === "read"
      ? `<div class="pq-seg" role="tablist" aria-label="${esc(t("결제 QR"))}">` +
        `<button type="button" role="tab" class="pq-segb${mode === "sell" ? " on" : ""}" aria-selected="${mode === "sell"}" data-pq-mode="sell">${ICON.qr}<span>${esc(t("QR로 받기"))}</span></button>` +
        `<button type="button" role="tab" class="pq-segb${mode === "pay" ? " on" : ""}" aria-selected="${mode === "pay"}" data-pq-mode="pay">${ICON.scan}<span>${esc(t("QR로 내기"))}</span></button></div>` : "";
    const note = notice.text ? `<p class="pq-notice ${notice.tone}" role="${notice.tone === "bad" ? "alert" : "status"}">${notice.tone === "ok" ? ICON.ok : notice.tone ? ICON.warn : ""}<span>${esc(notice.text)}</span></p>` : "";
    const body = page === "make" ? makeHtml() : page === "confirm" ? confirmHtml() : page === "show" ? (currentQr() ? showHtml() : `<div class="pq-card"><p class="pq-sub">${esc(t("지금 지갑의 결제 QR인지 확인하고 있어요."))}</p></div>`)
      : page === "read" ? readHtml() : page === "choose" ? chooseHtml() : page === "review" ? reviewHtml() : sentHtml();
    // 판매자 받음 상태는 늘 맨 위(띠가 먼저 · 알림은 그 아래).
    return page === "show" ? body.replace("<!--note-->", note) : seg + note + body;
  }

  // ───── 판매자: 만들기 ─────
  function parsedForm() {
    const r = form.rvn.trim() ? parseAmountInput(form.rvn, numLocale(), { decimals: 8 }) : null;
    const b = form.btc.trim() ? parseAmountInput(form.btc, numLocale(), { decimals: 8, maxSats: 2_100_000_000_000_000n }) : null;
    const rvnSats = r && r.ok ? Number(r.sats) : null, btcSats = b && b.ok ? Number(b.sats) : null;
    const problem = !form.title.trim() ? t("물건·서비스 이름을 적어 주세요.")
      : r && !r.ok ? t("RVN 값을 다시 확인해 주세요.")
      : b && !b.ok ? t("BTC 값을 다시 확인해 주세요.")
      : btcSats !== null && btcSats > Number(BTC_LIMIT_SATS) ? tf("BTC 값은 {0}까지 적을 수 있어요.", btc(BTC_LIMIT_SATS))
      : rvnSats === null && btcSats === null ? t("받을 값을 적어 주세요.")
      : btcSats !== null && !btcReady() ? t("비트코인 결제는 아직 준비 중이에요.")
      : btcSats !== null && !ctx.scan ? (ctx.problem || t("비트코인 잔액을 확인하고 있어요. 잠시 뒤 다시 눌러 주세요."))
      : null;
    return { rvnSats, btcSats, problem, btcBad: !!(b && !b.ok) || (btcSats !== null && btcSats > Number(BTC_LIMIT_SATS)) };
  }
  function makeHtml(): string {
    const ready = btcReady();
    const btcField = !ready
      ? `<div class="pq-field pq-btc-off"><span class="pq-label">${ICON.btc}${esc(t("BTC 값"))}</span><span class="pq-chip">${esc(t("준비 중"))}</span></div>`
      : !ctx.account
        ? `<div class="pq-field pq-btc-off"><span class="pq-label">${ICON.btc}${esc(t("BTC 값"))}</span><button type="button" class="ghost" data-pq="open-btc">${esc(t("비트코인 지갑 열기"))}</button></div>`
        : `<label class="pq-field"><span class="pq-label">${ICON.btc}${esc(t("BTC 값 (선택)"))}</span><span class="pq-amount"><input id="pq-btc" class="pq-input" inputmode="decimal" autocomplete="off" placeholder="0.0005" value="${esc(form.btc)}" /><b>BTC</b></span></label>` +
          `<p class="pq-sub" id="pq-btc-note" aria-live="polite"></p>`;
    return `<div class="pq-card pq-make">` +
      `<p class="pq-lead">${esc(ready ? t("손님은 RVN으로 내요. BTC 값도 적으면 손님이 BTC로도 낼 수 있어요.") : t("손님은 RVN으로 내요."))}</p>` +
      `<label class="pq-field"><span class="pq-label">${esc(t("물건·서비스 이름"))}</span><input id="pq-title" class="pq-input" maxlength="80" autocomplete="off" value="${esc(form.title)}" /></label>` +
      `<div class="pq-kind" role="radiogroup" aria-label="${esc(t("종류"))}">${(["goods", "service"] as PayKind[]).map((k) =>
        `<button type="button" role="radio" aria-checked="${form.kind === k}" class="${form.kind === k ? "on" : ""}" data-pq-kind="${k}">${esc(t(k === "goods" ? "물건" : "서비스"))}</button>`).join("")}</div>` +
      `<label class="pq-field"><span class="pq-label">${esc(t("RVN 값"))}</span><span class="pq-amount"><input id="pq-rvn" class="pq-input" inputmode="decimal" autocomplete="off" placeholder="10" value="${esc(form.rvn)}" /><b>RVN</b></span></label>` +
      btcField +
      `<p class="pq-sub pq-problem" id="pq-make-problem" aria-live="polite"></p>` +
      `<button type="button" class="pq-primary" data-pq="next" id="pq-next">${esc(t("다음"))}</button>` +
    `</div>`;
  }
  function paintMakeNotes() {
    const f = parsedForm();
    const note = q("#pq-btc-note");
    if (note) {
      note.textContent = f.btcSats !== null && !f.btcBad ? `${satText(f.btcSats)} · ${tf("한 번에 {0}까지", btc(BTC_LIMIT_SATS))}` : f.btcBad ? (f.problem ?? "") : tf("결제마다 새 비트코인 주소로 받아요. 한 번에 {0}까지예요.", btc(BTC_LIMIT_SATS));
      note.classList.toggle("bad", f.btcBad);
    }
    const p = q("#pq-make-problem");
    const touched = !!(form.title || form.rvn || form.btc);
    if (p) p.textContent = touched && f.problem && !f.btcBad ? f.problem : "";
    const go = q<HTMLButtonElement>("#pq-next");
    if (go) go.disabled = busy || !!f.problem;
  }
  /** 결제 QR 에 쓸 새 BTC 주소(지갑 「받기」 주소·쥐고 있는 QR 주소가 아닌 것 · 없으면 만료·못 받은 것 재사용). */
  function freshBtcAddress(): string | null {
    if (!ctx.account || !ctx.scan || !ctx.xpub) return null;
    const acct = ctx.account;
    return pickQrAddress({ xpub: ctx.xpub, nextReceive: ctx.scan.nextReceive, addressAt: (i) => acct.address(0, i), now: now(), gap: BTC_GAP_LIMIT }, readStore(ctx.net));
  }
  async function toConfirm() {
    const f = parsedForm();
    if (f.problem || busy) { paintMakeNotes(); return; }
    busy = true;
    try {
      let rvnAddr: string | null = null, btcAddr: string | null = null;
      if (f.rvnSats !== null) {
        const got = await deps.invoke<{ address: string; mine?: boolean }>("receive_address", { fresh: false });
        rvnAddr = String(got?.address ?? "").trim();
        // 🔴 받기 화면(main.ts openReceive)과 같은 관문 — 노드가 이 지갑의 받는 주소라고 확인한 것만.
        if (!/^R[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(rvnAddr) || got?.mine !== true) throw new Error(t("노드가 이 주소를 이 지갑의 받는 주소로 확인해 주지 않았어요. 보여 드리지 않을게요."));
      }
      if (f.btcSats !== null) { btcAddr = freshBtcAddress(); if (!btcAddr) throw new BtcPayError("no-fresh-address"); }
      draft = makePayRequest({ kind: form.kind, title: form.title.trim(), ...(f.rvnSats !== null && rvnAddr ? { rvn: { payTo: rvnAddr, sats: f.rvnSats } } : {}), ...(f.btcSats !== null && btcAddr ? { btc: { payTo: btcAddr, sats: f.btcSats } } : {}) }, { net: ctx.net, now: now(), operator: ctx.operator });
      say(""); page = "confirm";
    } catch (e) { say(problemText(e), "bad"); }
    finally { busy = false; paint(); }
  }

  // ───── 판매자: 두 금액 확인 ─────
  function confirmHtml(): string {
    const r = draft!;
    const rv = r.rvn ? rvnPaySplit(r) : null, bt = r.btc ? btcFeeSplit(r.btc.sats) : null;
    const off = r.rvn && r.btc ? ratioLooksOff(store.ratio, r.rvn.sats, r.btc.sats) : false;
    const twin = !!r.rvn && [currentQr(), ...earlierQrs()].some((c) => open(c) && c!.request.rvn?.payTo === r.rvn!.payTo && c!.request.rvn?.sats === r.rvn!.sats);
    // 이용료도 위 줄들과 같은 모양(이름 왼쪽 · 값 오른쪽).
    const box = (coin: string, pays: string, gets: string, fee: [string, string], sub = "") =>
      `<section class="pq-box"><h3>${coin}</h3>${line(t("손님이 내는 값"), pays, true)}${sub ? `<p class="pq-sub pq-right" translate="no">${esc(sub)}</p>` : ""}${line(t("내가 받는 값"), gets)}<div class="pq-line pq-feeline"><span>${esc(fee[0])}</span><b translate="no">${esc(fee[1])}</b></div></section>`;
    return (twin ? `<p class="pq-band warn" role="alert">${ICON.warn}<span>${esc(t("같은 RVN 값의 결제 QR이 아직 열려 있어요. 들어온 RVN은 먼저 만든 QR부터 채워요. 값을 조금 다르게 하면 헷갈리지 않아요."))}</span></p>` : "") +
      (off ? `<p class="pq-band bad" role="alert">${ICON.warn}<span>${esc(t("0의 개수를 다시 봐 주세요. 지난번 RVN·BTC 값 비율과 3배 넘게 달라요."))}</span></p>` : "") +
      `<div class="pq-card"><h2 class="pq-title">${esc(r.title)}</h2>` +
      `<div class="pq-boxes">` +
      (rv ? box("RVN", rvn(rv.total), rvn(rv.toSeller), rv.feeExempt ? [t("레이븐볼트 이용료"), t("면제(소액)")] : [t("레이븐볼트 이용료 1%"), rvn(rv.devFee)]) : "") +
      (bt && r.btc ? box("BTC", btc(bt.buyerPaysSats), btc(bt.sellerGetsSats), bt.feeWaived ? [t("레이븐볼트 이용료"), t("면제(소액)")] : [t("레이븐볼트 이용료 1%"), btc(bt.feeSats)], satText(r.btc.sats)) : "") +
      `</div><p class="pq-sub">${esc(t("QR은 30분 동안 쓸 수 있어요."))}</p>` +
      `<div class="pq-actions"><button type="button" class="ghost" data-pq="edit">${esc(t("고치기"))}</button>` +
      `<button type="button" class="pq-primary" data-pq="show" ${busy ? "disabled" : ""}>${ICON.qr}<span>${esc(busy ? t("준비하는 중") : t("이대로 QR 띄우기"))}</span></button></div></div>`;
  }
  async function showQr() {
    if (!draft || busy) return;
    busy = true; paint();
    try {
      const r = { ...draft, exp: now() + PAY_QR_TTL_MS };
      const baseBtc = r.btc ? await btcAddressTxids(get, r.btc.payTo) : [];
      let baseRvn: string[] | null = null;
      if (r.rvn) { try { baseRvn = (await deps.invoke<RvnSeen[]>("pay_qr_rvn_receipts", { address: r.rvn.payTo })).map((x) => x.txid); } catch { baseRvn = null; } }
      const made: MadeQr = { request: r, qr: payRequestText(r, ctx.net), madeAt: now(), baseBtc, baseRvn, ...(r.btc && ctx.xpub ? { acct: acctKey(ctx.xpub) } : {}) };
      const ratio = r.rvn && r.btc ? r.rvn.sats / r.btc.sats : undefined;
      // 바로 앞에 고른 주소를 그사이 다른 창이 쓰지 않았나(저장소를 새로 읽어 다시 고른다).
      if (r.btc && freshBtcAddress() !== r.btc.payTo) throw new BtcPayError("no-fresh-address");
      const key = ctx.xpub ? acctKey(ctx.xpub) : "";
      save((s) => ({
        ...s, current: made, ...(ratio ? { ratio } : {}),
        btc: r.btc && key ? { ...s.btc, [key]: [...(s.btc[key] ?? []).filter((a) => a.address !== r.btc!.payTo), { address: r.btc.payTo, exp: r.exp, got: false }].slice(-200) } : s.btc,
      }));
      // 방금 이 지갑으로 만든 QR — 주인 확인을 다시 기다리지 않는다.
      owners = { ...(owners ?? {}), [r.ref]: true };
      btcState = null; rvnState = null; draft = null; say(""); page = "show";
      startWatch();
    } catch (e) { say(problemText(e), "bad"); }
    finally { busy = false; paint(); }
  }

  // ───── 판매자: QR · 받음 상태 ─────
  function showHtml(): string {
    const c = currentQr()!;
    const r = c.request, rv = r.rvn ? rvnPaySplit(r) : null, bt = r.btc ? btcFeeSplit(r.btc.sats) : null;
    const gotBtc = c.got?.btc, gotRvn = c.got?.rvn, got = !!(gotBtc || gotRvn);
    const expired = payRequestExpired(r, now());
    const until = new Intl.DateTimeFormat(numLocale(), { hour: "2-digit", minute: "2-digit" }).format(new Date(r.exp));
    const pendingBtc = btcState?.state === "pending", pendingRvn = rvnState === "pending";
    const service = r.kind === "service";
    // 시간이 지났으면 「기다리는 중」 알약은 거둔다(확인 중인 결제만 남긴다).
    const pills = (r.rvn && c.baseRvn && (!expired || pendingRvn) ? `<span class="pq-pill${pendingRvn ? " wait" : ""}">${pendingRvn ? ICON.wait : ""}${esc(t(pendingRvn ? "RVN 확인 중 · 약 1분" : "RVN 기다리는 중"))}</span>` : "") +
      (r.btc && (!expired || pendingBtc) ? `<span class="pq-pill${pendingBtc ? " wait" : ""}">${pendingBtc ? ICON.wait : ""}${esc(t(pendingBtc ? "BTC 확인 중 · 약 20분~1시간" : "BTC 기다리는 중"))}</span>` : "");
    const status = got
      ? `<div class="pq-status done" role="status">${ICON.ok}<span><b>${esc(t(gotBtc ? "BTC 받았어요" : "RVN 받았어요"))}</b><small>${esc(t(service ? "서비스를 해 드려도 돼요" : "물건을 건네도 돼요"))}</small></span></div>`
      : pills
        // 기다림·확인 중은 그 QR 카드 안(제목 아래)에 — 어느 결제의 상태인지 헷갈리지 않게. 받았어요(초록)만 맨 위.
        ? `<div class="pq-status pq-inline${pendingBtc || pendingRvn ? " wait" : ""}" role="status" aria-live="polite">${pills}` +
          (r.btc && btcState && btcState.sources === 1 ? `<small class="pq-zero">${esc(t("서버 한 곳만 연결됐어요. 두 곳이 모두 확인해야 「받았어요」가 떠요."))}</small>` : "") +
          (pendingBtc || pendingRvn ? `<small class="pq-zero">${esc(t(service ? "블록에 들어가기 전에는 취소될 수 있어요. 「받았어요」가 뜬 뒤 서비스를 해 드리세요." : "블록에 들어가기 전에는 취소될 수 있어요. 「받았어요」가 뜬 뒤 물건을 건네세요."))}</small>` : "") +
          `</div>`
        : "";
    const amounts = got
      ? `<section class="pq-box pq-big">${line(t("내가 받은 값"), gotBtc && bt ? btc(bt.sellerGetsSats) : rv ? rvn(rv.toSeller) : "", true)}</section>` +
        (c.got?.feeMissing ? `<p class="pq-sub">${esc(t("이 거래에는 레이븐볼트 이용료가 빠져 있어요. 받은 값은 그대로예요."))}</p>` : "")
      : `<section class="pq-box pq-big"><h3>${esc(t("손님이 내는 값"))}</h3>${rv ? line("RVN", rvn(rv.total), true) : ""}${bt ? line("BTC", btc(bt.buyerPaysSats), true) : ""}</section>`;
    const qrCard = !got && !expired
      ? `<div class="pq-qrcard"><img id="pq-qr" class="pq-qr" width="320" height="320" alt="${esc(t("결제 QR"))}" /><small>${esc(tf("{0}까지 쓸 수 있어요", until))}</small></div>` : "";
    return `<div class="pq-show">${got ? status : ""}${earlierHtml()}<!--note-->` +
      (!got && expired ? `<p class="pq-band warn">${ICON.wait}<span>${esc(t("QR 시간이 지났어요. 이미 낸 손님이 있으면 계속 확인해요."))}</span></p>` : "") +
      `<div class="pq-card pq-showgrid${qrCard ? "" : " noqr"}">${qrCard}<div class="pq-showinfo"><h2 class="pq-title">${esc(r.title)}</h2>${got ? "" : status}${amounts}` +
      (r.rvn && !c.baseRvn && !gotRvn ? `<p class="pq-sub">${esc(t("RVN 받음은 지갑 내역에서 확인해 주세요."))}</p>` : "") +
      `</div><div class="pq-actions pq-showacts">` +
        (!got ? `<button type="button" class="ghost" data-pq="check" ${watching ? "disabled" : ""}>${ICON.refresh}<span>${esc(watching ? t("확인하는 중") : t("다시 확인"))}</span></button>` : "") +
        (!got && !expired ? `<button type="button" class="ghost" data-pq="copy-qr">${ICON.copy}<span>${esc(t("QR 글 복사"))}</span></button>` : "") +
        `<button type="button" class="${got ? "pq-primary" : "ghost"}" data-pq="new">${ICON.qr}<span>${esc(t("새 결제 QR"))}</span></button>` +
      `</div></div></div>`;
  }
  /** 「새 결제 QR」 전에 못 받은 QR — 한 줄씩(받으면 초록). 지켜보기는 계속된다. */
  function earlierHtml(): string {
    const list = earlierQrs();
    if (!list.length) return "";
    return `<ul class="pq-earlier" aria-label="${esc(t("앞 결제"))}">` + list.map((c) => {
      const got = !!(c.got?.btc || c.got?.rvn), st = earlierState[c.request.ref];
      const label = got ? t(c.got?.btc ? "BTC 받았어요" : "RVN 받았어요") : st === "pending" ? t("확인 중") : st === "one" ? t("서버 한 곳만 연결됐어요") : t("기다리는 중");
      return `<li class="${got ? "ok" : st === "pending" ? "wait" : ""}"><span class="pq-earlier-t">${esc(c.request.title)}</span><b>${esc(label)}</b>${got ? `<button type="button" class="ghost" data-pq="dismiss" data-ref="${esc(c.request.ref)}">${esc(t("닫기"))}</button>` : ""}</li>`;
    }).join("") + `</ul>`;
  }
  async function paintQr() {
    const img = q<HTMLImageElement>("#pq-qr"), c = currentQr();
    if (!img || !c) return;
    try {
      const svg = await deps.invoke<string>("qr_svg", { text: c.qr });
      if (q<HTMLImageElement>("#pq-qr") === img) img.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    } catch { img.hidden = true; }
  }
  function open(c: MadeQr | undefined): boolean { return !!c && !c.got?.btc && !c.got?.rvn; }
  function startWatch() {
    stopWatch();
    if (!open(currentQr()) && !earlierQrs().some(open)) return;
    void check();
    pollTimer = window.setInterval(() => { if (deps.active() && page === "show") void check(); }, POLL_MS);
    clockTimer = window.setInterval(() => { if (deps.active() && page === "show") paint(); }, 30_000);
  }
  function stopWatch() { if (pollTimer) clearInterval(pollTimer); if (clockTimer) clearInterval(clockTimer); pollTimer = clockTimer = 0; }
  /**
   * 한 QR 의 받음 확인. 받았으면 정산(그 QR 만).
   * claimed = 이번 확인에서 앞 QR 이 이미 잡은 RVN 거래(확인 중인 것까지) — 같은 값 QR 둘에 한 거래가 동시에 뜨지 않게.
   */
  async function checkOne(c: MadeQr, at: number, claimed: Set<string>): Promise<{ btc: BtcReceiptState | null; rvn: "none" | "pending" | "confirmed" | null }> {
    const out: { btc: BtcReceiptState | null; rvn: "none" | "pending" | "confirmed" | null } = { btc: null, rvn: null };
    const jobs: Promise<void>[] = [];
    if (c.request.btc) {
      const split = btcFeeSplit(c.request.btc.sats);
      let op: { address: string; minSats: number } | null = null;
      try { op = split.feeSats > 0 ? { address: operatorBtcAddress(ctx.net, ctx.operator).address, minSats: split.feeSats } : null; } catch { op = null; }
      const ignore = new Set([...c.baseBtc, ...readStore(ctx.net).settled]);
      jobs.push(watchBtcReceipt(get, { address: c.request.btc.payTo, minSats: split.sellerGetsSats, ignore, operator: op }).then(async (r) => {
        if (at !== epoch) return;
        out.btc = r;
        if (r.state === "confirmed" && !(await settle(c.request.ref, "btc", r.txid, !r.feePaid))) out.btc = { state: "none", sources: r.sources };
      }));
    }
    if (c.request.rvn && c.baseRvn) {
      const split = rvnPaySplit(c.request), ignore = new Set([...c.baseRvn, ...readStore(ctx.net).settled, ...claimed]);
      jobs.push(deps.invoke<RvnSeen[]>("pay_qr_rvn_receipts", { address: c.request.rvn.payTo }).then(async (txs) => {
        if (at !== epoch) return;
        const r = findRvnReceipt(txs, split.toSeller, ignore);
        out.rvn = r.state;
        if (r.state === "none") return;
        claimed.add(r.txid);
        if (r.state === "confirmed") {
          // 이용료 출력이 빠졌나(알림만 — 받음은 맞다). 못 읽으면 알리지 않는다.
          let missing = false;
          if (split.devFee > 0) { try { missing = BigInt(await deps.invoke<string>("pay_qr_rvn_tx_fee", { txid: r.txid })) < BigInt(split.devFee); } catch { missing = false; } }
          if (!(await settle(c.request.ref, "rvn", r.txid, missing))) out.rvn = "none";
        }
      }));
    }
    const results = await Promise.allSettled(jobs);
    const failed = results.find((x): x is PromiseRejectedResult => x.status === "rejected");
    if (failed) throw failed.reason;
    return out;
  }
  async function check() {
    if (watching) return;
    const cur = currentQr(), earlier = earlierQrs().filter(open);
    if (!open(cur) && !earlier.length) return;
    watching = true; if (page === "show") paint();
    const at = epoch;
    let problem = "";
    const claimed = new Set<string>();
    try {
      // 🔴 같은 RVN 주소·같은 값의 QR 이 둘이면 한 거래가 둘을 정산할 수 있다 — 오래된 QR 부터 보고, 잡은 거래(확인 중 포함)는
      //    claimed 에 · 정산한 거래는 settled 에 적어(checkOne 은 매번 저장소를 새로 읽는다) 다음 QR 이 다시 세지 않게 한다.
      for (const c of earlier) {
        try {
          const r = await checkOne(c, at, claimed);
          if (at === epoch) earlierState[c.request.ref] = r.btc?.state === "pending" || r.rvn === "pending" ? "pending" : r.btc && r.btc.sources === 1 ? "one" : "none";
        } catch { /* 앞 결제는 조용히 다음 번에 */ }
      }
      if (cur && open(cur)) {
        try { const r = await checkOne(cur, at, claimed); if (at === epoch) { btcState = r.btc ?? btcState; rvnState = r.rvn ?? rvnState; } }
        catch (e) { problem = shown(e); }
      }
      if (at === epoch && page === "show") say(problem, problem ? "bad" : "");
    } finally {
      watching = false;
      store = readStore(ctx.net);
      if (!open(currentQr()) && !earlierQrs().some(open)) stopWatch();
      if (at === epoch && page === "show") paint();
    }
  }
  /** 정산 — 그 QR 만. 이미 다른 QR 로 정산한 거래 번호면 거절(false). */
  async function settle(ref: string, rail: "btc" | "rvn", txid: string, feeMissing = false): Promise<boolean> {
    let ok = false;
    const mark = (c: MadeQr | undefined) => (c && c.request.ref === ref && !c.got?.[rail] ? { ...c, got: { ...c.got, [rail]: txid, ...(feeMissing ? { feeMissing: true } : {}) } } : c);
    save((s) => {
      if (s.settled.includes(txid)) return s;
      const c = [s.current, ...s.earlier].find((x) => x?.request.ref === ref);
      if (!c || c.got?.[rail]) return s;
      ok = true;
      const key = c.acct ?? (ctx.xpub ? acctKey(ctx.xpub) : "");
      return {
        ...s, current: mark(s.current), earlier: s.earlier.map((x) => mark(x)!),
        settled: [...s.settled, txid].slice(-500),
        btc: rail === "btc" && key && c.request.btc ? { ...s.btc, [key]: (s.btc[key] ?? []).map((a) => (a.address === c.request.btc!.payTo ? { ...a, got: true } : a)) } : s.btc,
      };
    });
    return ok;
  }

  // ───── 손님: 읽기 ─────
  function readHtml(): string {
    return `<div class="pq-card pq-read">` +
      `<p class="pq-lead">${esc(t("판매자 화면의 레이븐볼트 결제 QR 글을 붙여 넣거나 QR 그림을 열어 주세요."))}</p>` +
      `<label class="pq-field"><span class="pq-label">${esc(t("결제 QR 글"))}</span><textarea id="pq-paste" class="pq-input pq-paste" rows="3" spellcheck="false" maxlength="3000" placeholder="ravenvault://pay?…">${esc(pasted)}</textarea></label>` +
      `<div class="pq-actions"><button type="button" class="ghost" data-pq="paste">${ICON.copy}<span>${esc(t("붙여 넣기"))}</span></button>` +
      `<button type="button" class="ghost" data-pq="image">${ICON.img}<span>${esc(t("QR 그림 열기"))}</span></button>` +
      `<button type="button" class="pq-primary" data-pq="open" ${pasted.trim() ? "" : "disabled"}>${esc(t("결제 열기"))}</button></div>` +
      `<input type="file" id="pq-file" accept="image/*" hidden />` +
    `</div>`;
  }
  function openRequest(raw: string) {
    try {
      const r = readPayRequest(raw, ctx.net, now());
      request = r; choice = r.rvn ? "rvn" : "btc"; tier = "fast"; pasted = ""; say(""); page = "choose";
      // 앞서 「전달 확인 필요」로 남은 결제면 고르기 대신 그 화면으로(다시 내지 않게).
      // 거래 번호가 없는 기록(내는 중에 앱이 꺼졌다)도 「이미 냈다」고 하지 않는다 — 러스트가 사실을 확인한다.
      const p = readStore(ctx.net).paid[r.ref], cut = !!p && !p.txid && !p.unsure;
      if (p && (p.unsure || cut)) { sent = { via: p.via, txid: p.txid ?? "", paySats: (p.via === "btc" ? r.btc?.sats : r.rvn?.sats) ?? 0, feeSats: null, unsure: true }; page = "sent"; }
      if (cut) void recheckSent();
      if (btcOffered(r)) void loadBtc();
    } catch (e) { say(problemText(e), "bad"); }
    paint();
  }
  async function readImage(file: File) {
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
      const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
      const g = cv.getContext("2d")!; g.drawImage(bmp, 0, 0, w, h);
      const { default: jsQR } = await import("jsqr");
      const code = jsQR(g.getImageData(0, 0, w, h).data, w, h);
      if (!code?.data) { say(t("그림에서 QR을 찾지 못했어요. QR이 잘 보이는 그림을 골라 주세요."), "bad"); paint(); return; }
      openRequest(code.data);
    } catch { say(t("그림에서 QR을 찾지 못했어요. QR이 잘 보이는 그림을 골라 주세요."), "bad"); paint(); }
  }

  // ───── 손님: 고르기 ─────
  const paidFor = (r: PayRequest | null) => (r ? readStore(ctx.net).paid[r.ref] : undefined);
  /** 같은 결제의 기록이 이미 있을 때의 말 — 거래 번호가 있어야 「이미 낸 결제」다. */
  const paidSay = (r: PayRequest) => t(paidFor(r)?.txid && !paidFor(r)?.unsure ? "이미 낸 결제예요. 같은 QR로 다시 내지 않아요." : "전달됐는지 확인하지 못했어요. 같은 QR을 다시 읽으면 확인해요.");
  /** 내 비트코인 주소(받기·거스름·결제 QR 주소)인가 — 내 QR 을 내가 읽은 것. 이용료만 나가고 돈이 돌아온다. */
  function myBtcAddress(a: string): boolean {
    if (ctx.scan?.addrs.some((x) => x.address === a)) return true;
    return !!ctx.xpub && (readStore(ctx.net).btc[acctKey(ctx.xpub)] ?? []).some((x) => x.address === a);
  }
  function btcChoosable(r: PayRequest) { return btcOffered(r) && btcReady() && !!ctx.account && !(r.btc && myBtcAddress(r.btc.payTo)); }
  function chooseHtml(): string {
    const r = request!;
    const rv = r.rvn ? (() => { try { return rvnPaySplit(r); } catch { return null; } })() : null;
    const paid = paidFor(r);
    const blocked = !!paid && !sending;
    const offered = btcOffered(r);
    let btcRow = "";
    if (offered && r.btc) {
      const own = myBtcAddress(r.btc.payTo);
      const sub = !btcReady() ? t("준비 중") : !ctx.account ? t("지갑이 닫혀 있어요") : own ? t("내 비트코인 주소예요") : t("느려요 · 약 20분 이상");
      const on = choice === "btc" && btcChoosable(r);
      btcRow = `<button type="button" role="radio" aria-checked="${on}" class="pq-minor${on ? " on" : ""}" data-pq-choice="btc" ${btcChoosable(r) && !blocked ? "" : "disabled"}>` +
        `${on ? `<span class="pq-check">${ICON.ok}</span>` : ICON.btc}<span class="pq-minor-words"><b>${esc(t("BTC로 내기"))}</b><small class="${btcReady() && ctx.account && !own ? "slow" : ""}">${esc(sub)}</small></span><span class="pq-minor-amt" translate="no">${esc(btc(r.btc.sats))}</span></button>` +
        (btcReady() && !ctx.account && rv ? `<button type="button" class="linkish pq-openbtc" data-pq="open-btc">${esc(t("비트코인 지갑 열기"))}</button>` : "");
    }
    const pickRvn = choice === "rvn" && !!rv;
    return (blocked ? `<p class="pq-band bad" role="alert">${ICON.warn}<span>${esc(paidSay(r))}</span></p>` : "") +
      (btcOverLimit(r) && !r.asset ? `<p class="pq-band warn">${ICON.warn}<span>${esc(t("BTC는 한 번에 0.001 BTC까지라 이 결제는 RVN으로만 낼 수 있어요."))}</span></p>` : "") +
      `<div class="pq-card pq-choose"><div class="pq-head"><h2 class="pq-title">${esc(r.title)}</h2><span class="pq-kindtag">${esc(t(r.kind === "goods" ? "물건 값" : "서비스 값"))}</span></div>` +
      `<div class="pq-choices" role="radiogroup" aria-label="${esc(t("결제 방법"))}">` +
        (rv ? `<button type="button" role="radio" aria-checked="${choice === "rvn"}" class="pq-main${choice === "rvn" ? " on" : ""}" data-pq-choice="rvn" ${blocked ? "disabled" : ""}>${choice === "rvn" ? `<span class="pq-check">${ICON.ok}</span>` : ""}<span class="pq-speed">${esc(t("RVN · 약 1분"))}</span><strong translate="no">${esc(rvn(rv.total))}</strong></button>`
          : `<p class="pq-band warn">${ICON.warn}<span>${esc(t("이 판매자는 RVN을 받지 않아요."))}</span></p>`) +
        btcRow +
      `</div>` +
      (r.asset ? `<p class="pq-sub">${esc(tf("자산 「{0}」을 건네는 주문이라 RVN으로만 낼 수 있어요.", r.asset))}</p>` : "") +
      (!blocked && (pickRvn || (choice === "btc" && btcChoosable(r))) ? `<p class="pq-sub">${esc(pickRvn ? t("네트워크 수수료는 결제 확인 창에서 보여요.") : t("비트코인은 확인까지 약 20분 이상 걸려요."))}</p>` : "") +
      (!blocked && pickRvn && r.rvn ? `<p class="pq-sub pq-to">${esc(t("받는 곳"))} <code translate="no">${esc(shortAddr(r.rvn.payTo))}</code></p>` : "") +
      `<div class="pq-actions"><button type="button" class="ghost" data-pq="back-read">${esc(t("다른 QR"))}</button>` +
      (blocked ? "" : pickRvn ? `<button type="button" class="pq-primary" data-pq="pay-rvn" ${busy ? "disabled" : ""}>${esc(busy ? t(sending ? "보내는 중" : "확인 중") : t("RVN으로 내기"))}</button>`
        : choice === "btc" && btcChoosable(r) ? `<button type="button" class="pq-primary" data-pq="to-review">${esc(t("BTC 확인으로"))}</button>`
        : !rv && offered && btcReady() && !ctx.account ? `<button type="button" class="pq-primary" data-pq="open-btc" ${busy ? "disabled" : ""}>${ICON.btc}<span>${esc(t("비트코인 열고 내기"))}</span></button>` : "") +
      `</div></div>`;
  }
  async function payRvn() {
    const r = request;
    if (!r?.rvn || busy) return;
    if (payRequestExpired(r, now())) { say(new BtcPayError("expired").message, "bad"); paint(); return; }
    let split;
    try { split = rvnPaySplit(r); } catch (e) { say(problemText(e), "bad"); paint(); return; }
    busy = true; paint();
    const args = { payTo: r.rvn.payTo, priceSats: String(r.rvn.sats), payRef: r.ref, asset: r.asset ?? null };
    let locked = false;
    try {
      // 네트워크 수수료 어림(노드가 같은 출력으로 채워 보기만). 잔액이 모자라면 여기서 멈춘다.
      let networkFeeAtoms: string | null = null;
      // 앞서 낸 흔적부터 사실로 본다: 나갔으면 「이미 냈다」 · 모르면 확인 화면 · 서명본이 남았으면 그 거래만 다시 보낸다(그 거래의 실제 수수료로 확인받는다).
      const was = await deps.invoke<{ state: string; txid?: string; net?: string }>("pay_qr_rvn_check", args);
      if (was.state === "sent" && was.txid) {
        save((s) => ({ ...s, paid: { ...s.paid, [r.ref]: { via: "rvn", at: now(), txid: was.txid } } }));
        sent = { via: "rvn", txid: was.txid, paySats: split.total, feeSats: null }; say(""); page = "sent"; return;
      }
      const again = was.state === "resend" && /^\d{1,12}$/.test(String(was.net));
      if (!again && was.state !== "unsent") {
        save((s) => ({ ...s, paid: { ...s.paid, [r.ref]: { via: "rvn", at: now(), unsure: true } } }));
        sent = { via: "rvn", txid: "", paySats: split.total, feeSats: null, unsure: true }; say(""); page = "sent"; return;
      }
      if (again) networkFeeAtoms = was.net!;
      else try { networkFeeAtoms = await deps.invoke<string>("pay_qr_rvn_fee_estimate", args); }
      catch (e) { if (markerOf(e) === "PAYQR_REJECTED") throw e; networkFeeAtoms = null; }
      const yes = await deps.confirmPay({ title: again ? "전에 확인한 결제" : "결제 확인", ...(again ? { note: RESEND_SAY } : {}), receive: r.title, qty: null, priceAtoms: split.total, feeAtoms: split.devFee, feeIncluded: true, payTo: r.rvn.payTo, networkFeeAtoms, ok: "내기" });
      if (!yes || !deps.active()) return;
      // 창을 보는 사이 시간이 지났거나 다른 창에서 냈으면 보내지 않는다.
      if (payRequestExpired(r, now())) throw new BtcPayError("expired");
      if (paidFor(r)) throw new Error(paidSay(r));
      // 「이미 낸 결제」 잠금은 보내기 **전에** — 못 남기면 보내지 않는다.
      store = mutateStoreStrict((s) => ({ ...s, paid: { ...s.paid, [r.ref]: { via: "rvn", at: now() } } }), ctx.net);
      locked = true;
      sending = true; paint();
      let res: { txid: string };
      try { res = await deps.invoke<{ txid: string }>("pay_qr_rvn", { ...args, passphrase: null }); }
      catch (e) {
        if (markerOf(e) !== "NEED_PASS") throw e;
        const pass = await deps.ask(t("지갑 비밀번호"), t("RVN을 보내려면 지갑 비밀번호가 필요해요."));
        if (!pass) { unlock(r.ref); locked = false; return; }
        res = await deps.invoke<{ txid: string }>("pay_qr_rvn", { ...args, passphrase: pass });
      }
      save((s) => ({ ...s, paid: { ...s.paid, [r.ref]: { via: "rvn", at: now(), txid: res.txid } } }));
      sent = { via: "rvn", txid: res.txid, paySats: split.total, feeSats: null }; say(""); page = "sent";
      deps.paid?.();
    } catch (e) {
      const m = markerOf(e);
      if (locked && m === "PAYQR_UNSURE") {
        // 🔴 보냈는지 모른다 — 잠금은 그대로(러스트 기록도 그대로). 확인으로만 푼다.
        save((s) => ({ ...s, paid: { ...s.paid, [r.ref]: { via: "rvn", at: now(), unsure: true } } }));
        sent = { via: "rvn", txid: "", paySats: split.total, feeSats: null, unsure: true }; say(""); page = "sent";
      } else {
        // 분명한 거절(PAYQR_REJECTED) · 보내기 전 오류 — 러스트가 결제마다 지급 기록을 쥐고 있어 다시 눌러도 두 번 나가지 않는다.
        if (locked) unlock(r.ref);
        say(e instanceof BtcPayError ? problemText(e) : shown(e), "bad");
      }
    }
    finally { busy = false; sending = false; paint(); }
  }

  // ───── 손님: BTC 확인(세 줄) ─────
  function plans(): Partial<Record<FeeTier, { plan: BtcOrderPlan | null; problem: string | null }>> {
    const out: Partial<Record<FeeTier, { plan: BtcOrderPlan | null; problem: string | null }>> = {};
    const r = request;
    if (!r?.btc || !ctx.scan || !ctx.coins) return out;
    for (const k of PAY_TIERS) {
      const rate = ctx.fees?.[k];
      if (!rate) { out[k] = { plan: null, problem: t("네트워크 수수료 정보를 받지 못했어요. 다시 확인을 눌러 주세요.") }; continue; }
      try {
        const st = readStore(ctx.net), spent = recentlySpent(st, now());
        const key = (u: Utxo) => `${u.txid}:${u.vout}`;
        const utxos = ctx.coins.filter((u) => !spent.has(key(u)));
        const order = { payTo: r.btc.payTo, priceSats: r.btc.sats, asset: r.asset };
        const plan = (list: Utxo[]) => planBtcOrderPayment({ order, net: ctx.net, utxos: list, feeRate: rate, changeIndex: ctx.scan!.nextChange, operator: ctx.operator });
        // 「안 나감」 뒤 다시 내기: 앞 서명의 조각이 아직 쓸 수 있으면 그 조각부터(없으면 앞 서명은 이미 죽었다 — 보통대로).
        const must = reuseFor(st, r.ref), mine = utxos.filter((u) => must.has(key(u)));
        let p = plan(mine.length ? mine : utxos);
        if (mine.length && !p.ok) {
          p = plan(utxos);
          if (p.ok && !p.plan.inputs.some((u) => must.has(key(u)))) { out[k] = { plan: null, problem: t("앞서 서명한 결제와 같은 비트코인 조각으로 내야 두 번 나가지 않아요. 잔액을 다시 확인한 뒤 내 주세요.") }; continue; }
        }
        out[k] = p.ok ? { plan: p.plan, problem: null } : { plan: null, problem: { no_coins: t("보낼 수 있는 비트코인이 없어요. 들어오는 돈은 장부 확인(보통 10분~1시간) 뒤에 쓸 수 있어요."), balance: t("잔액이 모자라요. 네트워크 수수료까지 함께 있어야 해요."), fee_cap: t("네트워크 수수료가 너무 높아요. 「보통」을 고르거나 RVN으로 내 주세요."), fee_too_high: t("네트워크 수수료가 결제 값보다 커요. RVN으로 내 주세요.") }[p.problem] };
      } catch (e) { out[k] = { plan: null, problem: problemText(e) }; }
    }
    return out;
  }
  function reviewHtml(): string {
    const r = request!, all = plans(), cur = all[tier] ?? { plan: null, problem: ctx.scan ? null : (ctx.problem || t("잔액을 확인하고 있어요.")) };
    const p = cur.plan, eta = t(tierOf(tier).eta);
    return `<p class="pq-band warn">${ICON.wait}<span>${esc(tf("비트코인은 확인까지 {0} 걸려요. 가게에서 바로 받아야 하면 RVN으로 내세요.", eta))}</span></p>` +
      `<div class="pq-card pq-review"><h2 class="pq-title">${esc(t("BTC 확인"))}</h2>` +
      `<div class="pq-tiers" role="radiogroup" aria-label="${esc(t("네트워크 수수료"))}">${PAY_TIERS.map((k) => {
        const f = tierOf(k), fee = all[k]?.plan?.networkFeeSats;
        return `<button type="button" role="radio" aria-checked="${tier === k}" class="pq-tier${tier === k ? " on" : ""}" data-pq-tier="${k}"><b>${esc(`${t(f.label)} · ${t(f.eta)}`)}</b><small translate="no">${esc(fee !== undefined ? btc(fee) : "…")}</small></button>`;
      }).join("")}</div>` +
      `<section class="pq-box">${line(t("내가 내는 값"), btc(r.btc!.sats))}${line(t("네트워크 수수료"), p ? btc(p.networkFeeSats) : "…")}<hr />${line(t("합계"), p ? btc(p.totalOutSats) : "…", true)}</section>` +
      (cur.problem ? `<p class="pq-band bad" role="alert">${ICON.warn}<span>${esc(cur.problem)}</span></p>` : "") +
      `<p class="pq-payfor">${esc(tf("{0} 값", r.title))}</p>` +
      `<p class="pq-sub pq-to">${esc(t("받는 곳"))} <code translate="no">${esc(shortAddr(r.btc!.payTo))}</code></p>` +
      `<div class="pq-actions">${r.rvn ? `<button type="button" class="ghost" data-pq="choose-rvn">${esc(t("RVN으로 내기"))}</button>` : `<button type="button" class="ghost" data-pq="back-choose">${esc(t("뒤로"))}</button>`}` +
      `<button type="button" class="pq-primary pq-danger" data-pq="pay-btc" ${busy || !p ? "disabled" : ""}>${esc(busy ? t("보내는 중") : t("승인하고 BTC 내기"))}</button></div></div>`;
  }
  async function payBtc() {
    const r = request;
    if (!r?.btc || busy) return;
    if (paidFor(r)) { say(paidSay(r), "bad"); paint(); return; }
    if (payRequestExpired(r, now())) { say(new BtcPayError("expired").message, "bad"); paint(); return; }
    if (myBtcAddress(r.btc.payTo)) { say(t("내 비트코인 주소로 된 결제 QR이에요. 판매자 화면의 QR을 읽어 주세요."), "bad"); paint(); return; }
    const before = plans()[tier]?.plan;
    if (!before) return;
    busy = true; paint();
    let locked = false;
    try {
      // 잔액·조각이 1분 넘게 묵었으면 다시 읽는다. 합계가 바뀌면 멈추고 다시 보여 준다.
      if (now() - ctx.readAt > STALE_MS) {
        // 진행 중 잠금은 그대로 두고 다시 읽는다. 못 읽어 여전히 묵었으면 서명하지 않는다(지갑 보내기와 같다).
        await loadBtc(true);
        if (now() - ctx.readAt > STALE_MS) { say(ctx.problem || t("장부를 확인하는 중이에요. 잠시만 기다려 주세요."), "bad"); return; }
        const fresh = plans()[tier]?.plan;
        if (!fresh || fresh.totalOutSats !== before.totalOutSats) { say(t("잔액을 다시 읽었어요. 바뀐 금액을 확인하고 다시 눌러 주세요."), "warn"); return; }
      }
      const p = plans()[tier]?.plan;
      if (!p) return;
      const order = { payTo: r.btc.payTo, priceSats: r.btc.sats, asset: r.asset };
      assertBtcOrderPlan(p, order, ctx.net, ctx.operator);
      const pass = await deps.ask(t("지갑 비밀번호"), tf("비트코인 {0} 내기 · 서명한 뒤 지갑을 바로 잠가요.", btc(p.totalOutSats)));
      if (!pass || !deps.active()) return;
      // 서명 바로 전에 한 번 더: 시간 · 이미 낸 결제.
      if (payRequestExpired(r, now())) throw new BtcPayError("expired");
      if (paidFor(r)) throw new Error(paidSay(r));
      // 「이미 낸 결제」 잠금은 보내기 **전에** 쓴다(두 창·두 번 누름) — 못 남기면 보내지 않는다. 러스트도 결제마다 기록을 쥔다.
      store = mutateStoreStrict((s) => ({ ...s, paid: { ...s.paid, [r.ref]: { via: "btc", at: now() } } }), ctx.net);
      locked = true;
      const res = await deps.invoke<{ txid: string; state?: "sent" | "unsure" }>("btc_pay_order", { passphrase: pass, payRef: r.ref, ...orderForSigner(order, p) });
      const unsure = res.state === "unsure";
      const used = p.inputs.map((u) => ({ o: `${u.txid}:${u.vout}`, at: now(), ref: r.ref }));
      save((s) => ({ ...s, paid: { ...s.paid, [r.ref]: { via: "btc", at: now(), txid: res.txid, ...(unsure ? { unsure: true } : {}) } }, // 「다시 쓸 조각」(앞 서명들)은 이 결제가 장부에 올라간 것이 확인될 때(sent)만 거둔다 — 모름이면 모두 남긴다.
        spent: [...s.spent.filter((x) => unsure || !(x.reuse && x.ref === r.ref)), ...used].slice(-200) }));
      sent = { via: "btc", txid: res.txid, paySats: p.buyerPaysSats, feeSats: p.networkFeeSats, ...(unsure ? { unsure: true } : {}) }; say(""); page = "sent";
      deps.paid?.();
      void loadBtc(true);
    } catch (e) {
      if (locked && markerOf(e) === "BTC_UNSURE") {
        save((s) => ({ ...s, paid: { ...s.paid, [r.ref]: { via: "btc", at: now(), unsure: true } } }));
        sent = { via: "btc", txid: "", paySats: r.btc.sats, feeSats: null, unsure: true }; say(""); page = "sent";
      } else {
        // 두 곳 모두 분명히 거절(BTC_REJECTED) · 서명 전 오류(비밀번호·계획) — 돈은 나가지 않았다.
        if (locked) unlock(r.ref);
        say(problemText(e), "bad");
      }
    }
    finally { busy = false; paint(); }
  }

  /** 「전달 확인 필요」 다시 확인 — 나갔으면 「확인 기다리는 중」, 안 나갔으면 잠금을 풀고 다시 낼 수 있게, 모르면 그대로. */
  async function recheckSent() {
    const r = request, s0 = sent;
    if (!r || !s0?.unsure || busy) return;
    busy = true; paint();
    try {
      const got = s0.via === "rvn" && r.rvn
        ? await deps.invoke<{ state: string; txid?: string }>("pay_qr_rvn_check", { payTo: r.rvn.payTo, priceSats: String(r.rvn.sats), payRef: r.ref, asset: r.asset ?? null })
        : await deps.invoke<{ state: string; txid?: string }>("btc_pay_resolve", { payRef: r.ref });
      if (got.state === "sent" && got.txid) {
        save((s) => ({ ...s, paid: { ...s.paid, [r.ref]: { via: s0.via, at: now(), txid: got.txid } } }));
        sent = { ...s0, txid: got.txid, unsure: false }; say("");
        deps.paid?.();
      } else if (got.state === "unsent") {
        // 러스트가 사실(영수증 없음·기록 없음·두 번 읽어도 없음)로 확인한 「안 나감」일 때만 잠금을 푼다.
        // BTC 는 그 결제에 쓴 조각 표시도 지운다 — 다시 낼 때 같은 조각을 쓰면 둘 중 하나만 살아남는다.
        unlock(r.ref);
        // BTC: 그 결제에 쓴 조각은 「다시 쓸 조각」으로 바꾼다 — 다시 낼 때 그 조각을 같이 써야 앞 서명과 충돌해 둘 중 하나만 산다.
        if (s0.via === "btc") save((s) => ({ ...s, spent: s.spent.map((x) => (x.ref === r.ref ? { ...x, reuse: true } : x)) }));
        sent = null; page = "choose"; say(t("보내지 않은 것을 확인했어요. 다시 내도 돼요."), "ok");
      } else if (got.state === "resend") {
        // 서명까지 했는데 전해졌는지 모르는 결제 — 다시 내면 러스트가 **그 서명본만** 다시 전한다. 사람이 확인 창을 다시 지난다.
        unlock(r.ref);
        sent = null; page = "choose"; say(t(RESEND_SAY), "warn");
      } else say(t("아직 확인되지 않았어요. 잠시 뒤 다시 확인해 주세요."), "warn");
    } catch (e) { say(shown(e), "bad"); }
    finally { busy = false; paint(); }
  }

  // ───── 손님: 보낸 뒤(0-conf — 아직 끝이 아니다) ─────
  function sentHtml(): string {
    const s = sent!;
    const eta = s.via === "btc" ? t(tierOf(tier).eta) : t("약 1분");
    const coin = s.via === "btc" ? btc : rvn;
    if (s.unsure) return `<div class="pq-card"><div class="pq-status warn" role="alert">${ICON.warn}<span><b>${esc(t("전달 확인 필요"))}</b><small>${esc(t(s.via === "btc" ? "전달됐는지 확인하지 못했어요. 새로 내지 말고 비트코인 내역을 확인해 주세요." : "전달됐는지 확인하지 못했어요. 새로 내지 말고 내 지갑 기록을 확인해 주세요."))}</small></span></div>` +
      `<h2 class="pq-title">${esc(request?.title ?? "")}</h2>` +
      `<section class="pq-box">${line(t("내가 내려던 값"), coin(s.paySats))}</section>` +
      `<div class="pq-actions"><button type="button" class="ghost" data-pq="open-history">${esc(t(s.via === "btc" ? "비트코인 내역 열기" : "내 지갑 기록 열기"))}</button>` +
      `<button type="button" class="pq-primary" data-pq="recheck-sent" ${busy ? "disabled" : ""}>${ICON.refresh}<span>${esc(busy ? t("확인하는 중") : t("다시 확인"))}</span></button></div></div>`;
    return `<div class="pq-card"><div class="pq-status wait" role="status">${ICON.wait}<span><b>${esc(t("확인 기다리는 중"))}</b><small>${esc(tf("보냈어요 · {0}", eta))}</small></span></div>` +
      `<h2 class="pq-title">${esc(request?.title ?? "")}</h2>` +
      `<p class="pq-lead">${esc(t("판매자 화면에 「받았어요」가 뜨면 끝이에요."))}</p>` +
      `<section class="pq-box">${line(t("내가 낸 값"), coin(s.paySats))}${s.feeSats !== null ? line(t("네트워크 수수료"), btc(s.feeSats)) : ""}</section>` +
      `<details class="pq-tx"><summary>${esc(t("거래 번호 보기"))}</summary><code translate="no">${esc(s.txid)}</code><button type="button" class="ghost" data-pq="copy-tx">${ICON.copy}<span>${esc(t("거래 번호 복사"))}</span></button></details>` +
      `<div class="pq-actions"><button type="button" class="pq-primary" data-pq="done">${esc(t("돌아가기"))}</button></div></div>`;
  }

  const shortAddr = (a: string) => (a.length > 16 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a);
  function line(name: string, value: string, bold = false) {
    return `<div class="pq-line${bold ? " b" : ""}"><span>${esc(name)}</span><b translate="no">${esc(value)}</b></div>`;
  }
  function problemText(e: unknown): string {
    if (e instanceof BtcPayError) return t(e.message);
    return shown(e);
  }
  async function copy(text: string, done: string) {
    try { await navigator.clipboard.writeText(text); say(done, "ok"); } catch { say(t("복사하지 못했어요. 직접 선택해 복사해 주세요."), "bad"); }
    paint();
  }

  // ── 누르기 ──────────────────────────────────────────────────────────
  host.addEventListener("click", (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-pq],[data-pq-mode],[data-pq-kind],[data-pq-choice],[data-pq-tier]");
    if (!el || !host.contains(el) || (el as HTMLButtonElement).disabled) return;
    if (el.dataset.pqMode) { mode = el.dataset.pqMode as Mode; page = mode === "sell" ? (currentQr() ? "show" : "make") : "read"; say(""); if (page === "show") startWatch(); else stopWatch(); paint(); return; }
    if (el.dataset.pqKind) { form.kind = el.dataset.pqKind as PayKind; paint(); return; }
    if (el.dataset.pqChoice) { choice = el.dataset.pqChoice as "rvn" | "btc"; paint(); return; }
    if (el.dataset.pqTier) { tier = el.dataset.pqTier as FeeTier; paint(); return; }
    switch (el.dataset.pq) {
      case "open-btc": void openBtcHere(); break;
      case "next": void toConfirm(); break;
      case "edit": page = "make"; say(""); paint(); break;
      case "show": void showQr(); break;
      case "check": void check(); break;
      case "copy-qr": { const c = currentQr(); if (c) void copy(c.qr, t("결제 QR 글을 복사했어요.")); break; }
      case "new":
        // 아직 못 받은 QR 은 버리지 않는다 — 「앞 결제」로 옮겨 계속 지켜본다(손님이 늦게 낼 수 있다).
        save((s) => ({ ...s, current: undefined, earlier: open(s.current) ? [...s.earlier.filter((c) => c.request.ref !== s.current!.request.ref), s.current!].slice(-5) : s.earlier }));
        btcState = null; rvnState = null; form.title = ""; form.rvn = ""; form.btc = ""; say(""); page = "make"; paint();
        startWatch();
        break;
      case "dismiss": { const ref = el.dataset.ref; save((s) => ({ ...s, earlier: s.earlier.filter((c) => c.request.ref !== ref) })); paint(); break; }
      case "paste": void navigator.clipboard.readText().then((s) => { pasted = s.slice(0, 3000); say(""); paint(); }, () => { say(t("붙여 넣지 못했어요. 칸에 직접 붙여 넣어 주세요."), "bad"); paint(); }); break;
      case "image": q<HTMLInputElement>("#pq-file")?.click(); break;
      case "open": openRequest(pasted); break;
      case "back-read": request = null; page = "read"; say(""); paint(); break;
      case "pay-rvn": void payRvn(); break;
      case "to-review": page = "review"; say(""); void loadBtc(); paint(); break;
      case "choose-rvn": choice = "rvn"; page = "choose"; say(""); paint(); break;
      case "back-choose": page = "choose"; say(""); paint(); break;
      case "pay-btc": void payBtc(); break;
      case "copy-tx": if (sent) void copy(sent.txid, t("거래 번호를 복사했어요.")); break;
      case "open-history": (sent?.via === "rvn" ? deps.openRvnHistory : deps.openBtcHistory)?.(); break;
      case "recheck-sent": void recheckSent(); break;
      case "done": sent = null; request = null; page = "read"; say(""); paint(); break;
    }
  });
  host.addEventListener("input", (ev) => {
    const el = ev.target as HTMLInputElement;
    if (el.id === "pq-title") form.title = el.value;
    else if (el.id === "pq-rvn") form.rvn = el.value;
    else if (el.id === "pq-btc") form.btc = el.value;
    else if (el.id === "pq-paste") { pasted = el.value; const b = q<HTMLButtonElement>('[data-pq="open"]'); if (b) b.disabled = !pasted.trim(); return; }
    if (page === "make") paintMakeNotes();
  });
  host.addEventListener("change", (ev) => {
    const el = ev.target as HTMLInputElement;
    if (el.id === "pq-file" && el.files?.[0]) void readImage(el.files[0]);
  });
  window.addEventListener("desktop-language-change", () => { if (deps.active()) paint(); });

  return {
    /** 들어올 때. want = 'pay' 면 읽기부터(지갑 홈 QR 그림). */
    enter(want?: Mode) {
      epoch++;
      store = readStore(ctx.net);
      // 지갑을 바꿨을 수 있다 — 들어올 때마다 저장된 QR 의 주인을 다시 본다(확인 전에는 띄우지 않는다).
      owners = null;
      if (want) mode = want;
      if (mode === "sell") page = store.current ? (page === "confirm" && draft ? "confirm" : "show") : page === "confirm" && draft ? "confirm" : "make";
      // 지갑 홈 「QR로 내기」는 늘 읽기부터(앞 결제의 확인 화면에 다시 들어가지 않는다). 다른 길로 돌아오면 하던 곳.
      else if (want === "pay" || !["read", "choose", "review", "sent"].includes(page)) { page = "read"; request = null; sent = null; say(""); }
      paint();
      void verifyOwners();
      void loadBtc(true);
    },
    leave() { epoch++; stopWatch(); notice = { text: "", tone: "" }; },
  };
}
