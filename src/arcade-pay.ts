/*
 * 오락실 돈의 화면 쪽 — 한 판 넣기와 게임 안 물건 사기가 함께 쓰는 하나뿐인 길. (2026-12-17 검토 반영)
 *
 * 러스트 준비(arcade_quote) → 확인 창(사람이 눌러야) → 지갑 열기 → 보내기(arcade_pay — 준비 번호 하나만).
 * 🔴 값·이름·받는 곳은 러스트가 서명 문서에서 꺼낸다. 화면도 자기가 확인한 계획과 다르면 멈춘다(두 곳이 따로 확인).
 * 🔴 결과를 모르면 「안 나갔다」고 하지 않는다 — 거래 번호를 아는 만큼 보여 주고, 다시 낼지는 러스트가 사실을 확인한 뒤에만 정한다.
 * 🔴 낸 한 판은 이용권으로 남고, 게임이 받았다고 확인된 뒤에만 정리한다(playTicket).
 */
import { t, tf, copyHtml, setCopyText } from "./i18n";
import { fmtSats } from "./amount-ui";
import type { PaySheet } from "./pay-confirm";

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const TXID = /^[0-9a-f]{64}$/;

/** 화면이 서명 문서에서 스스로 꺼낸 계획. */
export type PayPlan = { docCid: string; docHash: string; itemId: string | null; title: string; payTo: string; priceAtoms: string; sellerAtoms: string; feeAtoms: string };
export type PayResult =
  | { kind: "paid"; txid: string; title: string; total: string; again: boolean }
  /** 이미 산 물건 · 아직 시작하지 못한 한 판 — 다시 내지 않았다. */
  | { kind: "have"; txid: string }
  /** 두 번 건넸는데 받았다는 말이 없던 한 판 — 받았는지는 사람이 답한다(저절로 쓴 것으로 치지 않는다). */
  | { kind: "ask"; txid: string }
  | { kind: "declined" }
  /** 나갔는지 모른다(다시 내지 않는다). 아는 거래 번호가 있으면 함께. */
  | { kind: "unsure"; txid: string | null }
  /** 다른 지갑에서 낸 결제가 남아 있다 — 그 지갑에서만 이어진다. */
  | { kind: "other"; txid: string | null }
  /** 거래 번호 없는 예전 기록을 못 찾았다 — 새로 낼지는 사람이 정한다(retire 를 눌러야 치운다). */
  | { kind: "lost"; retire: () => Promise<unknown> }
  | { kind: "failed"; say: string };
export type PayDeps = {
  invoke: Invoke; ensureUnlocked: (why: string) => Promise<boolean>; errText: (e: unknown) => string; confirmPay: (s: PaySheet) => Promise<boolean>;
  /** 게임 위 작은 칸(진행·결과 글). */ say: HTMLElement;
  /** 아직 이 게임 판이 열려 있나 — 닫혔으면 보내지 않는다. */ alive: () => boolean;
};

const CHANGED = "게임의 값이나 받는 곳이 바뀌어 보내지 않았어요. 게임을 다시 열어 주세요.";
const unsureTx = (e: unknown): { kind: "unsure"; txid: string | null } | null => {
  const s = String((e as Error)?.message ?? e);
  return /SENT_UNKNOWN/.test(s) ? { kind: "unsure", txid: /\n([0-9a-f]{64})\s*$/.exec(s)?.[1] ?? null } : null;
};

/** 결제 하나. 사람이 확인 창에서 누르기 전에는 아무것도 보내지 않는다. sheet = 창에 더 보일 것(가게 이름·그림·안내). */
export async function payArcade(plan: PayPlan, d: PayDeps, sheet: Partial<PaySheet>): Promise<PayResult> {
  const progress = (text: string) => { d.say.hidden = false; setCopyText(d.say, () => t(text)); };
  progress("결제를 준비하는 중…");
  try {
    const q = await d.invoke<any>("arcade_quote", { docCid: plan.docCid, docHash: plan.docHash, itemId: plan.itemId });
    if (q?.state === "owned" || q?.state === "ticket") return { kind: "have", txid: String(q.txid ?? "") };
    if (q?.state === "ask") return { kind: "ask", txid: String(q.txid ?? "") };
    if (q?.state === "unsure") return { kind: "unsure", txid: TXID.test(String(q.txid ?? "")) ? q.txid : null };
    if (q?.state === "other") return { kind: "other", txid: TXID.test(String(q.txid ?? "")) ? q.txid : null };
    if (q?.state === "lost") return { kind: "lost", retire: () => d.invoke("arcade_set_aside", { docCid: plan.docCid, docHash: plan.docHash, itemId: plan.itemId }) };
    if (q?.state !== "ready" || typeof q.token !== "string" || !/^\d{1,18}$/.test(String(q.net))) return { kind: "failed", say: t("결제를 준비하지 못했어요. RVN은 나가지 않았어요.") };
    // 앞서 승인해 서명까지 한 거래를 다시 전하는 것(again)은 그때 값 그대로다. 새 결제는 화면의 계획과 한 글자도 다르면 멈춘다.
    const same = q.price === plan.priceAtoms && q.payTo === plan.payTo && q.seller === plan.sellerAtoms && q.fee === plan.feeAtoms && q.title === plan.title;
    if (!q.again && !same) return { kind: "failed", say: t(CHANGED) };
    if (!d.alive()) return { kind: "declined" };
    d.say.hidden = true; d.say.innerHTML = "";
    const yes = await d.confirmPay({
      hero: true, qty: null, feeIncluded: true, armMs: 700, ok: "내기", receive: q.title, ...sheet,
      priceAtoms: q.price, feeAtoms: q.fee, networkFeeAtoms: q.net, payTo: q.payTo,
      // 앞서 서명한 결제는 그때 값·그때 받는 곳 그대로다 — 「전에 확인한 결제」로 따로 보여 주고 다시 확인받는다.
      ...(q.again ? { title: "전에 확인한 결제", ...(plan.itemId ? {} : { receive: `${q.title} · ${t("한 판")}` }), note: q.changed ? "값이나 주소가 바뀌었지만, 앞선 결제가 끝나지 않아 처음 확인한 금액 그대로 이어서 보내요. 두 번 나가지 않아요." : "앞서 확인한 결제를 다시 전해요. 두 번 나가지 않아요." } : {}),
      // 어느 게임의 것인지 알 수 없는 예전 기록이 있다 — 숨기지 않고 말한다. 계속할지는 사람이 정한다.
      ...(q.maybe === true ? { alert: "앞서 낸 한 판이 있을 수 있어요. 지갑 거래 내역을 먼저 확인해 주세요." } : {}),
      ...(q.payTo === plan.payTo ? {} : { payToName: undefined, payToVerified: false }),
    });
    if (!yes || !d.alive()) return { kind: "declined" };
    if (!(await d.ensureUnlocked(t("RVN을 보내려면 지갑을 열어야 합니다."))) || !d.alive()) return { kind: "declined" };
    progress("보내는 중…");
    const r = await d.invoke<any>("arcade_pay", { token: q.token, passphrase: null });
    const txid = String(r?.txid ?? "");
    return TXID.test(txid) ? { kind: "paid", txid, title: q.title, total: String(r.total ?? q.total), again: !!r.again } : { kind: "unsure", txid: null };
  } catch (e) {
    return unsureTx(e) ?? { kind: "failed", say: d.errText(e) };
  }
}

/* ── 결과 칸 ───────────────────────────────────────────────────────── */

const ICON_COPY = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/></svg>`;
/** 줄인 거래 번호 + 복사. 전체 번호는 복사와 title 에만. */
export const txHtml = (txid: string): string => !TXID.test(txid) ? "" :
  `<p class="meta ar-txid">${copyHtml("거래 번호")} <code translate="no" title="${esc(txid)}">${esc(`${txid.slice(0, 6)}…${txid.slice(-4)}`)}</code>` +
  `<button type="button" class="ghost ar-txcopy" data-ar-txcopy="${esc(txid)}" aria-label="${esc(t("거래 번호 복사"))}" title="${esc(t("거래 번호 복사"))}">${ICON_COPY}<span>${copyHtml("복사")}</span></button></p>`;
export function wireTx(root: HTMLElement): void {
  root.querySelectorAll<HTMLButtonElement>("[data-ar-txcopy]").forEach((b) => {
    b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.arTxcopy || ""); b.classList.add("done"); b.title = t("복사했어요"); b.setAttribute("aria-label", t("복사했어요")); } catch { /* 못 하면 그대로 */ } };
  });
}
/** 게임 위 칸에 결과 한 덩이 + 닫기. */
export function showResult(say: HTMLElement, html: string): void {
  say.hidden = false;
  say.innerHTML = `<div class="ar-confirm ar-iap-say" role="status"><div>${html}</div><button type="button" class="ghost" data-ar-iap-close="1">${copyHtml("확인")}</button></div>`;
  say.querySelector<HTMLElement>("[data-ar-iap-close]")!.onclick = () => { say.hidden = true; say.innerHTML = ""; };
  wireTx(say);
}
/** 「{이름} · {실제로 나간 돈}(수수료 포함)」 */
export const paidLine = (r: { title: string; total: string }): string => `<p class="ar-paid"><b translate="no">${esc(r.title)}</b><span>${esc(tf("{0} (수수료 포함)", fmtSats(BigInt(r.total))))}</span></p>`;
export const unsureHtml = (txid: string | null, then: string): string =>
  `<p class="danger">${copyHtml("보냈는지 확인하지 못했어요. 다시 내지 말고, 지갑의 거래 내역에서 먼저 확인해 주세요.")}</p><p class="meta">${copyHtml(then)}</p>${txid ? txHtml(txid) : ""}`;

export const otherHtml = (txid: string | null): string => `<p class="danger">${copyHtml("다른 지갑에서 낸 결제예요. 그 지갑을 열면 이어져요.")}</p>${txid ? txHtml(txid) : ""}`;
/** 거래 번호 없는 예전 기록: 사람이 「새로 내기」를 눌러야 기록을 옆으로 치운다(보내지 않는다 — 새 결제는 다시 확인 창을 지난다). */
export function showLost(say: HTMLElement, retire: () => Promise<unknown>, errText: (e: unknown) => string): void {
  showResult(say, `<p class="danger">${copyHtml("앞선 결제를 못 찾았어요.")}</p><p class="meta">${copyHtml("예전에 누른 결제를 이 지갑의 거래 내역에서 끝까지 찾아봤지만 없어요. 그때 다른 지갑을 썼다면 그 지갑을 먼저 열어 주세요. 새로 내면 RVN이 또 나가요.")}</p>` +
    `<div class="row"><button type="button" class="ghost" data-ar-lost="1">${copyHtml("새로 내기")}</button></div>`);
  const b = say.querySelector<HTMLButtonElement>("[data-ar-lost]")!;
  b.onclick = async () => {
    b.disabled = true;
    try { await retire(); showResult(say, `<p>${copyHtml("앞 기록을 치웠어요. 게임에서 다시 누르면 새 결제를 확인해요.")}</p>`); }
    catch (e) { showResult(say, `<p class="danger">${esc(errText(e))}</p>`); }
  };
}

/** 두 번 건넸는데 받았다는 말이 없던 한 판: 「이 한 판을 받았나요?」 참 = 받았어요 · 거짓 = 다시 열기. */
export const askReceived = (say: HTMLElement, txid: string): Promise<boolean> => new Promise((done) => {
  say.hidden = false;
  say.innerHTML = `<div class="ar-confirm ar-iap-say" role="alertdialog" aria-labelledby="ar-ask-t"><div><p id="ar-ask-t"><b>${copyHtml("이 한 판을 받았나요?")}</b></p>` +
    `<p class="meta">${copyHtml("이미 낸 한 판이에요. 「이 판 다시 열기」는 돈을 다시 내지 않아요.")}</p>${txHtml(txid)}` +
    `<div class="row"><button type="button" data-ar-reopen="1">${copyHtml("이 판 다시 열기")}</button><button type="button" class="ghost" data-ar-received="1">${copyHtml("받았어요")}</button></div></div></div>`;
  wireTx(say);
  say.querySelector<HTMLElement>("[data-ar-reopen]")!.onclick = () => done(false);
  say.querySelector<HTMLElement>("[data-ar-received]")!.onclick = () => done(true);
});

/* ── 낸 한 판 ──────────────────────────────────────────────────────── */

/**
 * 낸 한 판을 게임에 건네고, 게임이 받았다는 **증거가 있을 때만** 받았다고 적는다(ack). 증거는 셋뿐이고 시간은 증거가 아니다:
 *   got  — 게임이 { type:'rv-arcade', v:1, event:'got', playId } 를 보냄
 *   over — 그 판의 끝을 보냄
 *   next — 같은 게임 창이 다음 판을 물음('got' 을 모르는 예전 게임 — 앞 판을 했다는 뜻)
 * 증거 없이 닫히면 낸 한 판이 남고, 다음 「한 판 넣기」 때 **같은 판 번호로** 돌려준다.
 * 🔴 건넨 횟수는 게임에 **실제로 보낸 뒤에만** 센다(sent). 창이 닫혀 보내지 못한 것은 세지 않는다.
 * 'got' 을 보낸 적 없는 게임에 두 번 건네고도 증거가 없으면 사람에게 묻는다(askReceived) — 저절로 쓴 것으로 치지 않는다.
 * 적기에 실패하면 삼키지 않는다 — 다음 증거·다음 물음·닫을 때 다시 하고, 적기 전에는 새 판을 팔지 않는다.
 */
export type Evidence = "got" | "over" | "next";
export function playTicket(give: (txid: string) => Promise<string>, sent: (txid: string) => Promise<unknown>, ack: (txid: string, how: Evidence) => Promise<unknown>) {
  let open: { txid: string; playId: string; how: Evidence | null; counted: boolean } | null = null;
  let last: Promise<boolean> = Promise.resolve(true);
  const settle = (how: Evidence): Promise<boolean> => {
    last = last.then(async () => {
      const o = open;
      if (!o) return true;
      o.how ??= how;
      try { await ack(o.txid, o.how); if (open === o) open = null; return true; } catch { return false; }
    });
    return last;
  };
  /** 보냈다고 적는다(적지 못하면 닫을 때 한 번 더 — 그래도 못 적으면 산 사람에게 유리한 쪽: 덜 센다). */
  const count = (o: NonNullable<typeof open>): Promise<boolean> => {
    last = last.then(async (ok) => { if (!o.counted && !o.how) try { await sent(o.txid); o.counted = true; } catch { /* stop 에서 다시 */ } return ok; });
    return last;
  };
  return {
    /** 이 거래의 판 번호(늘 같은 번호)를 받아 게임에 보낸다. deliver 가 거짓이면(창이 닫혔다) 보낸 것이 아니다 — 세지 않는다. 받지 않은 판이 아직 열려 있으면 거절. */
    async hand(txid: string, deliver: (playId: string) => boolean): Promise<boolean> {
      if (open) throw new Error("arcade-play-open");
      const playId = await give(txid);
      if (!deliver(playId)) return false;
      const o = open = { txid, playId, how: null, counted: false };
      await count(o);
      return true;
    },
    /** 게임이 그 판을 받았다/끝냈다. 다른 판 번호면 무시. */
    got(playId: string, how: "got" | "over" = "got") { if (open?.playId === playId) void settle(how); },
    /** 같은 게임 창이 다음 판을 물었다. 거짓 = 앞 판을 정리하지 못했다(새 판을 팔지 않는다). */
    next: (): Promise<boolean> => settle("next"),
    /** 게임을 닫았다 — 증거가 없던 판은 남긴다. 증거는 있는데 적지 못한 것은 한 번 더 적어 본다. */
    stop() { if (open?.how) void settle(open.how).then(() => { open = null; }); else { if (open && !open.counted) void count(open); open = null; } },
    /** 진행 중인 정리를 기다린다. */
    settled: () => last,
  };
}
/** 게임의 수신 확인(데스크탑이 더한 선택 메시지 — 모르는 지갑은 무시한다). 칸이 하나라도 다르면 null. */
export function parseGot(data: unknown): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  return d.type === "rv-arcade" && d.v === 1 && d.event === "got" && Object.keys(d).sort().join() === "event,playId,type,v" && typeof d.playId === "string" && /^[a-f0-9]{32}$/.test(d.playId) ? d.playId : null;
}
