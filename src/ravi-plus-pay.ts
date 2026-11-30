/**
 * 11-30 「라비+ 바로 결제」 — 대표: 「데스크탑에서 버튼 누르면 바로 작동」(주소 복사·수량 맞추기 없이).
 *
 * 이 파일은 **화면 없는 순서만** 맡는다(시험이 그대로 돌린다). 그리기는 ravi-plus-pay-ui.ts.
 *  1. 견적: ravi_plus_quote(Rust → 서버 rvn/quote). 판매 계정 새 주소 + 15분 금액. 이미 플러스면 견적 없이 「사용 중」.
 *  2. 확인 창: 금액(RVN·원화) · 네트워크 수수료(send_fee) · 잔액(preview_send) · 잠금(wallet_lock_state).
 *  3. 보내기: **기존 지갑 보내기 명령 send_rvn 그대로** — 암호 확인·payout_guard(같은 지급 번호는 두 번 안 나감)·send_ack.
 *     지급 번호는 주문마다 하나(`raviplus-<주문 id>`)라서 두 번 눌러도, 앱이 죽었다 켜져도 같은 주문에 두 번 보내지 않는다.
 *  4. 보낸 뒤: 주문 id·txid 를 이 컴퓨터에 기억 → 바로 ravi_plus_check(txid 힌트 함께) → 보낸 직후 2분은 5초, 그 뒤 20초마다
 *     (앱을 다시 켤 때도 먼저) → provisional 이면 「먼저 쓸 수 있어요 · 결제 확인 중」(라비+ 바로 켜짐), paid 면 「켜짐 · 날짜까지」.
 *     기억한 주문이 있으면 새 견적을 받지 않는다(덮어쓰지 않는다).
 *
 * 🔴 돈은 확인 창의 「보내기」를 사람이 눌렀을 때만 나간다. 라비(AI)·자동 순서는 send_rvn 을 부르지 않는다.
 */

/** provisional = 2확인 전 「먼저 쓰기」(60분) 중 — 기간(until)이 아니다. */
export type RpStatus = { plan: "free" | "plus"; until: string | null; rvnPay: boolean; open: boolean; provisional?: boolean };
/** provisional = 두 체인 출처가 금액 찬 거래를 보았다(2확인 전). 기간 30일은 paid 때 서버가 한 번만 붙인다. */
export type RpOrderState = "waiting" | "seen" | "short" | "provisional" | "paid";
export type RpOrder = {
  id: string; address: string; rvn: string; krw: number; days: number; expiresAt: string; state: RpOrderState;
  seen?: string; confirmations?: number; need?: number; txid?: string;
};
/** 이 컴퓨터가 기억하는 「보냈거나 보내는 중인」 주문. txid 가 없으면 보내기 도중 앱이 꺼진 것. */
export type RpPending = { id: string; rvn: string; address: string; expiresAt: string; requestId: string; txid: string | null; sentAt: number; state: RpOrderState; confirmations?: number; need?: number; seen?: string };

export const PENDING_KEY = "rv-raviplus-pending";
export const STATUS_KEY = "rv-raviplus-status";
export const POLL_MS = 20_000;
/** 보낸 직후 FAST_FOR_MS 동안은 FAST_POLL_MS 마다(두 출처가 멤풀에서 보면 바로 먼저 쓰기). 서버 5분 크론은 그대로. */
export const FAST_POLL_MS = 5_000, FAST_FOR_MS = 120_000;
/** 지금 다시 확인할 간격: 보낸 뒤 2분 안이면 5초, 아니면 20초. */
export function pollMs(sentAt: number | null, now: number): number {
  return sentAt !== null && now - sentAt >= 0 && now - sentAt < FAST_FOR_MS ? FAST_POLL_MS : POLL_MS;
}
export const PRICE_KRW = 4900;
/** 받는 곳 이름(주소 대신 사람이 읽는 말). */
export const RECEIVER = "레이븐볼트 라비+";
/** 견적이 이만큼도 안 남았으면 보내지 않고 새 견적을 받게 한다. */
export const MIN_LEFT_MS = 60_000;
/** 보내기 전에 꺼졌고(txid 없음) 견적 시간도 이만큼 지났으면 잊는다 — 아무것도 나가지 않은 주문. */
export const FORGET_UNSENT_MS = 30 * 60_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RVN_TEXT = /^\d{1,9}\.\d{2}$/;
const ADDRESS = /^R[1-9A-HJ-NP-Za-km-z]{25,34}$/;
const TXID = /^[0-9a-f]{64}$/;
const nat = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : undefined);

/** 서버 주문을 믿을 수 있는 모양으로만 읽는다(core/ravi/plus.ts parseRaviRvnOrder 와 같은 규칙 + txid). */
export function parseOrder(input: unknown): RpOrder | null {
  const v = input as Record<string, unknown> | null;
  if (!v || typeof v !== "object") return null;
  if (typeof v.id !== "string" || !UUID.test(v.id) || typeof v.address !== "string" || !ADDRESS.test(v.address)) return null;
  if (typeof v.rvn !== "string" || !RVN_TEXT.test(v.rvn) || nat(v.krw) === undefined || nat(v.days) === undefined) return null;
  if (typeof v.expiresAt !== "string" || Number.isNaN(Date.parse(v.expiresAt))) return null;
  if (Number(v.rvn) <= 0) return null;
  // 모르는 상태를 waiting(「들어오기를 기다려요」)으로 떨어뜨리지 않는다 — 서버가 새 상태를 더해도 적어도 seen.
  const state: RpOrderState = v.state === "seen" || v.state === "short" || v.state === "paid" || v.state === "provisional" ? v.state
    : v.status === "paid" ? "paid" : typeof v.state === "string" && v.state !== "waiting" ? "seen" : "waiting";
  return {
    id: v.id, address: v.address, rvn: v.rvn, krw: v.krw as number, days: v.days as number, expiresAt: v.expiresAt, state,
    ...(typeof v.seen === "string" && RVN_TEXT.test(v.seen) ? { seen: v.seen } : {}),
    ...(nat(v.confirmations) !== undefined ? { confirmations: nat(v.confirmations) } : {}),
    ...(nat(v.need) !== undefined ? { need: nat(v.need) } : {}),
    ...(typeof v.txid === "string" && TXID.test(v.txid) ? { txid: v.txid } : {}),
  };
}

export function parseStatus(input: unknown): RpStatus | null {
  const v = input as Record<string, unknown> | null;
  if (!v || (v.plan !== "free" && v.plan !== "plus")) return null;
  const until = typeof v.until === "string" && !Number.isNaN(Date.parse(v.until)) ? v.until : null;
  return { plan: v.plan, until, rvnPay: v.rvnPay === true, open: v.open === true, ...(v.provisional === true ? { provisional: true } : {}) };
}

/** 「0.01 RVN 단위」 글자 → 사토시. 노드에 넘길 수(Number)가 같은 값을 정확히 담는지도 본다. */
export function rvnTextToSats(text: string): bigint {
  if (!RVN_TEXT.test(text)) throw new Error("amount");
  const [w, f] = text.split(".");
  return BigInt(w) * 100_000_000n + BigInt(f) * 1_000_000n;
}
export function rvnTextToNumber(text: string): number {
  const sats = rvnTextToSats(text), n = Number(text);
  if (!Number.isFinite(n) || BigInt(Math.round(n * 100)) * 1_000_000n !== sats) throw new Error("amount");
  return n;
}

export type Store = { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void };
export function readPending(store: Store): RpPending | null {
  try {
    const v = JSON.parse(store.get(PENDING_KEY) || "null") as RpPending | null;
    if (!v || !UUID.test(v.id) || !RVN_TEXT.test(v.rvn) || !ADDRESS.test(v.address) || v.requestId !== requestIdFor(v.id)) return null;
    if (v.txid !== null && !TXID.test(String(v.txid))) return null;
    return v;
  } catch { return null; }
}
export function requestIdFor(orderId: string): string { return `raviplus-${orderId}`; }

export type RpSheet = {
  order: RpOrder;
  /** null = 아직 계산 중 · undefined 아님. feeUnknown 이면 노드가 수수료를 못 알려 줌(보내기 막음). */
  fee: number | null; feeUnknown: boolean;
  held: number | null; short: boolean;
  needPass: boolean; busy: boolean; sending: boolean; error: string;
};
export type RpBar =
  | { kind: "hidden" }
  | { kind: "offer"; busy: boolean }
  | { kind: "using"; until: string | null; fresh: boolean }
  | { kind: "pending"; pending: RpPending };
export type RpView = { bar: RpBar; sheet: RpSheet | null; note: string };

export type RpDeps = {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  store: Store;
  now(): number;
  every(run: () => void, ms: number): () => void;
  paint(view: RpView): void;
  /** 오류 → 사람 말(지갑 화면과 같은 errText). */
  errText(e: unknown): string;
};

export function createRaviPlusPay(deps: RpDeps) {
  let status: RpStatus | null = null, connected = false, ready = false;
  let quoting = false, note = "", fresh = false;
  let pending: RpPending | null = readPending(deps.store);
  let sheet: RpSheet | null = null, stopPoll: (() => void) | null = null, checking = false, sheetEpoch = 0, lastAuto = 0;
  try { status = parseStatus(JSON.parse(deps.store.get(STATUS_KEY) || "null")); } catch { status = null; }

  const plusNow = () => !!status && status.plan === "plus" && (!status.until || Date.parse(status.until) > deps.now());
  function bar(): RpBar {
    if (pending) return { kind: "pending", pending };
    if (plusNow()) return { kind: "using", until: status!.until, fresh };
    // 서버가 RVN 결제를 열어 준 사람에게만(시험 중엔 시험자만). 열쇠가 없으면 /open 으로만 안다.
    const offer = connected ? !!status?.rvnPay : ready && !!status?.open;
    return offer ? { kind: "offer", busy: quoting } : { kind: "hidden" };
  }
  const paint = () => deps.paint({ bar: bar(), sheet: sheet ? { ...sheet } : null, note });
  function keepStatus(next: RpStatus | null) {
    if (!next) return;
    status = next;
    try { deps.store.set(STATUS_KEY, JSON.stringify(next)); } catch { /* 이번 실행만 */ }
  }
  function savePending(next: RpPending | null) {
    pending = next;
    try { next ? deps.store.set(PENDING_KEY, JSON.stringify(next)) : deps.store.remove(PENDING_KEY); } catch { /* 이번 실행만 */ }
  }
  /** 5초마다 깨어나, 보낸 뒤 2분 안이면 매번 · 그 뒤엔 20초마다 한 번 확인한다(paid 까지). */
  function poll(on: boolean) {
    stopPoll?.(); stopPoll = null;
    if (!on) return;
    lastAuto = deps.now();
    stopPoll = deps.every(() => {
      const now = deps.now();
      if (now - lastAuto + 50 < pollMs(pending?.sentAt ?? null, now)) return;
      lastAuto = now;
      void check(true);
    }, FAST_POLL_MS);
  }

  /** 기억한 주문을 서버에 확인(조용히 = 20초 바퀴). paid 면 잊고 「켜짐」. */
  async function check(quiet = false): Promise<void> {
    if (!pending || checking) return;
    checking = true;
    const mine = pending;
    try {
      // 조용한 바퀴는 열쇠를 새로 받지 않는다(renew false) — 사람이 「다시 확인」을 누른 때만.
      // 보낸 거래 번호도 넘긴다 — 서버가 주소 기록을 기다리지 않고 바로 두 출처에 묻는다(대조는 그대로).
      const data = await deps.invoke<Record<string, unknown>>("ravi_plus_check", { id: mine.id, renew: !quiet, ...(mine.txid ? { txid: mine.txid } : {}) });
      const order = parseOrder(data);
      if (!order || order.id !== mine.id || pending !== mine) return;
      if (order.state === "paid") {
        keepStatus(parseStatus(data) ?? { plan: "plus", until: null, rvnPay: status?.rvnPay ?? true, open: true });
        connected = true; fresh = true; note = "";
        savePending(null); poll(false);
        return;
      }
      // 보내기 전에 꺼졌고 견적도 한참 지났으면(나간 돈 없음) 잊는다 — 들어온 돈이 보이면 잊지 않는다.
      if (!mine.txid && order.state === "waiting" && deps.now() - Date.parse(order.expiresAt) > FORGET_UNSENT_MS) {
        savePending(null); poll(false); note = "";
        return;
      }
      // 먼저 쓰기: 라비+ 는 서버가 이미 켰다(사용 판정). 상태만 받아 두고 paid 까지 계속 확인한다.
      if (order.state === "provisional") { keepStatus(parseStatus(data)); connected = true; }
      savePending({ ...mine, state: order.state, confirmations: order.confirmations, need: order.need, seen: order.seen });
      if (order.state === "short") poll(false); // 모자라게 들어온 돈은 기다려도 안 바뀐다 — 사람이 확인.
      note = "";
    } catch (e) {
      if (!quiet) note = deps.errText(e);
    } finally {
      checking = false;
      paint();
    }
  }

  return {
    /** 앱이 켜질 때 한 번. 기억한 주문이 먼저(견적보다), 그다음 요금제·시세. 서명·열쇠 발급은 하지 않는다. */
    async start(): Promise<void> {
      paint();
      if (pending) { poll(pending.state !== "short"); void check(true); }
      // 11-30 견적 전에는 RVN 수를 어림하지 않는다(단추는 원화만) — RVN 수는 확인 창의 서버 견적에서만.
      const state = await deps.invoke<Record<string, unknown>>("ravi_plus_state").catch(() => null);
      if (state && state.ready === true) {
        ready = true;
        connected = state.connected === true;
        if (connected) keepStatus(parseStatus(state.status));
        else status = status ? { ...status, open: state.open === true, rvnPay: false } : { plan: "free", until: null, rvnPay: false, open: state.open === true };
      }
      paint();
    },
    /** 「라비+ 한 달」 단추. 기억한 주문이 있으면 그것을 다시 확인할 뿐 새 견적을 받지 않는다. */
    async buy(): Promise<void> {
      if (pending) { await check(false); return; }
      if (quoting || sheet) return;
      quoting = true; note = ""; paint();
      let order: RpOrder | null = null;
      try {
        const res = await deps.invoke<Record<string, unknown>>("ravi_plus_quote");
        connected = true;
        if (res?.plus === true) { keepStatus(parseStatus(res.status)); fresh = false; return; }
        order = parseOrder(res?.order);
        if (!order) throw new Error("견적을 읽지 못했어요. 잠시 뒤 다시 해 주세요.");
        if (order.state === "paid") { keepStatus({ plan: "plus", until: null, rvnPay: true, open: true }); return; }
      } catch (e) {
        note = deps.errText(e);
        return;
      } finally {
        quoting = false; paint();
      }
      await openSheet(order!);
    },
    /** 확인 창의 「보내기」. 사람이 누른 이 길에서만 돈이 나간다. */
    async confirm(passphrase: string | null): Promise<void> {
      const s = sheet;
      if (!s || s.sending || s.busy || s.short || s.feeUnknown || s.fee === null || (s.needPass && !passphrase)) return;
      if (Date.parse(s.order.expiresAt) - deps.now() < MIN_LEFT_MS) { sheet = { ...s, error: "견적 시간이 거의 다 됐어요. 새 견적을 받아 주세요." }; paint(); return; }
      let amount: number;
      try { amount = rvnTextToNumber(s.order.rvn); } catch { sheet = { ...s, error: "금액을 확인하지 못했어요." }; paint(); return; }
      const requestId = requestIdFor(s.order.id);
      sheet = { ...s, sending: true, error: "" }; paint();
      // 보내기 직전에 먼저 기억한다 — 보내는 도중 꺼져도 다음에 켜면 이 주문부터 확인한다(새 견적으로 덮지 않는다).
      savePending({ id: s.order.id, rvn: s.order.rvn, address: s.order.address, expiresAt: s.order.expiresAt, requestId, txid: null, sentAt: deps.now(), state: "waiting" });
      let txid: string;
      try {
        txid = String(await deps.invoke<string>("send_rvn", { toAddress: s.order.address, amount, comment: "라비+ 한 달", passphrase, requestId }));
      } catch (e) {
        // 보내기 자체가 실패 — 기억을 지운다(나간 돈 없음). 「보냈는지 모름」이면 지우지 않고 확인을 이어 간다.
        const text = deps.errText(e);
        if (/SENT_UNKNOWN/.test(String(e))) { sheet = null; note = text; poll(true); paint(); return; }
        savePending(null);
        if (sheet) sheet = { ...sheet, sending: false, error: text };
        paint();
        return;
      }
      void deps.invoke("send_ack", { requestId }).catch(() => {});
      if (pending?.id === s.order.id) savePending({ ...pending, txid: TXID.test(txid) ? txid : null, sentAt: deps.now() });
      sheet = null; note = "";
      poll(true);
      paint();
      void check(true);
    },
    cancel(): void { sheetEpoch++; sheet = null; paint(); },
    /** 견적 시간이 지났을 때 「새 견적」. */
    async requote(): Promise<void> { sheetEpoch++; sheet = null; paint(); await this.buy(); },
    check: () => check(false),
    /** 창으로 돌아올 때 등 — 조용히(열쇠를 새로 받지 않는다). */
    poke: () => check(true),
    /** 시험·화면용. */
    view(): RpView { return { bar: bar(), sheet: sheet ? { ...sheet } : null, note }; },
    stop(): void { poll(false); },
  };

  /** 확인 창: 수수료·잔액·잠금을 한 번에 묻는다(기존 보내기 검토와 같은 명령). */
  async function openSheet(order: RpOrder) {
    const epoch = ++sheetEpoch;
    sheet = { order, fee: null, feeUnknown: false, held: null, short: false, needPass: false, busy: true, sending: false, error: "" };
    paint();
    let amount = 0;
    try { amount = rvnTextToNumber(order.rvn); } catch { /* 아래에서 막는다 */ }
    const [preview, fee, lock] = await Promise.all([
      deps.invoke<Record<string, unknown>>("preview_send", { address: order.address, asset: null, amount }).catch(() => null),
      deps.invoke<Record<string, unknown>>("send_fee", { address: order.address, amount }).catch(() => null),
      deps.invoke<Record<string, unknown>>("wallet_lock_state").catch(() => null),
    ]);
    if (epoch !== sheetEpoch || !sheet) return;
    const feeN = Number(fee?.fee), held = Number(preview?.held);
    const feeKnown = !!fee && fee.short !== true && Number.isFinite(feeN) && feeN >= 0;
    const heldKnown = Number.isFinite(held);
    const short = fee?.short === true || preview?.enough === false || (feeKnown && heldKnown && held < amount + feeN) || preview?.valid === false || !amount;
    sheet = {
      ...sheet, busy: false, fee: feeKnown ? feeN : null, feeUnknown: !feeKnown && fee?.short !== true, held: heldKnown ? held : null, short,
      needPass: !!lock && lock.encrypted === true && lock.unlocked !== true,
      error: preview?.valid === false ? "받는 주소를 확인하지 못했어요. 보내지 않았어요." : "",
    };
    paint();
  }
}
