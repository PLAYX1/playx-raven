/*
 * 오락실 돈의 화면 쪽 — 한 판 넣기와 게임 안 물건 사기가 함께 쓰는 하나뿐인 길. (2026-12-17 검토 반영)
 *
 * 러스트 준비(arcade_quote) → 확인 창(사람이 눌러야) → 지갑 열기 → 보내기(arcade_pay — 준비 번호 하나만).
 * 🔴 값·이름·받는 곳은 러스트가 서명 문서에서 꺼낸다. 화면도 자기가 확인한 계획과 다르면 멈춘다(두 곳이 따로 확인).
 * 🔴 결과를 모르면 「안 나갔다」고 하지 않는다 — 거래 번호를 아는 만큼 보여 주고, 다시 낼지는 러스트가 사실을 확인한 뒤에만 정한다.
 * 🔴 낸 한 판은 이용권으로 남고, 게임이 받았다고 확인된 뒤에만 정리한다(playTicket).
 */
import { t, copyHtml, setCopyText } from "./i18n";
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
  | { kind: "declined" }
  /** 나갔는지 모른다(다시 내지 않는다). 아는 거래 번호가 있으면 함께. */
  | { kind: "unsure"; txid: string | null }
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
    if (q?.state === "unsure") return { kind: "unsure", txid: TXID.test(String(q.txid ?? "")) ? q.txid : null };
    if (q?.state !== "ready" || typeof q.token !== "string" || !/^\d{1,18}$/.test(String(q.net))) return { kind: "failed", say: t("결제를 준비하지 못했어요. RVN은 나가지 않았어요.") };
    // 앞서 승인해 서명까지 한 거래를 다시 전하는 것(again)은 그때 값 그대로다. 새 결제는 화면의 계획과 한 글자도 다르면 멈춘다.
    const same = q.price === plan.priceAtoms && q.payTo === plan.payTo && q.seller === plan.sellerAtoms && q.fee === plan.feeAtoms && q.title === plan.title;
    if (!q.again && !same) return { kind: "failed", say: t(CHANGED) };
    if (!d.alive()) return { kind: "declined" };
    d.say.hidden = true; d.say.innerHTML = "";
    const yes = await d.confirmPay({
      hero: true, qty: null, feeIncluded: true, armMs: 700, ok: "내기", receive: q.title, ...sheet,
      priceAtoms: q.price, feeAtoms: q.fee, networkFeeAtoms: q.net, payTo: q.payTo,
      ...(q.again ? { note: "앞서 확인한 결제를 다시 전해요. 두 번 나가지 않아요." } : {}),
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
  `<button type="button" class="ghost ar-txcopy" data-ar-txcopy="${esc(txid)}" aria-label="${esc(t("거래 번호 복사"))}" title="${esc(t("거래 번호 복사"))}">${ICON_COPY}</button></p>`;
export function wireTx(root: HTMLElement): void {
  root.querySelectorAll<HTMLButtonElement>("[data-ar-txcopy]").forEach((b) => {
    b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.arTxcopy || ""); b.classList.add("done"); b.title = t("복사했어요"); b.setAttribute("aria-label", t("복사했어요")); } catch { /* 못 하면 그대로 */ } };
  });
}
/** 게임 위 칸에 결과 한 덩이 + 닫기. */
export function showResult(say: HTMLElement, html: string): void {
  say.hidden = false;
  say.innerHTML = `<div class="ar-confirm ar-iap-say" role="status"><div>${html}</div><button type="button" class="ghost" data-ar-iap-close="1">${copyHtml("닫기")}</button></div>`;
  say.querySelector<HTMLElement>("[data-ar-iap-close]")!.onclick = () => { say.hidden = true; say.innerHTML = ""; };
  wireTx(say);
}
/** 「{이름} · {실제로 나간 돈}」 */
export const paidLine = (r: { title: string; total: string }): string => `<p class="ar-paid"><b translate="no">${esc(r.title)}</b><span>${esc(fmtSats(BigInt(r.total)))}</span></p>`;
export const unsureHtml = (txid: string | null, then: string): string =>
  `<p class="danger">${copyHtml("보냈는지 확인하지 못했어요. 다시 내지 말고, 지갑의 거래 내역에서 먼저 확인해 주세요.")}</p><p class="meta">${copyHtml(then)}</p>${txid ? txHtml(txid) : ""}`;

/* ── 한 판 이용권 ───────────────────────────────────────────────────── */

/**
 * 게임이 그 판을 받았다고 볼 때만 이용권을 정리한다(ack). 셋 중 하나:
 *   ① 게임이 { type:'rv-arcade', v:1, event:'got', playId } 를 보냄 ② 그 판의 끝(over)을 보냄
 *   ③ 그 말을 모르는 예전 게임: 이용권을 건넨 뒤 게임이 열린 채 OLD_GAME_MS 가 지남.
 * 그 전에 게임을 닫거나 앱이 꺼지면 이용권이 남아 다음 「한 판 넣기」 때 돈을 묻지 않고 돌려준다.
 */
export const OLD_GAME_MS = 10_000;
export function playTicket(ack: (txid: string) => Promise<unknown>, later: (f: () => void, ms: number) => unknown = setTimeout, drop: (h: any) => void = clearTimeout) {
  let open: { txid: string; playId: string; timer: unknown } | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const take = () => { if (!open) return; const o = open; open = null; drop(o.timer); last = ack(o.txid).catch(() => {}); };
  return {
    /** 이용권을 게임에 건넸다. */
    handed(txid: string, playId: string) { if (open) drop(open.timer); open = { txid, playId, timer: later(take, OLD_GAME_MS) }; },
    /** 게임이 그 판을 받았다/끝냈다. 다른 판 번호면 무시. */
    got(playId: string) { if (open?.playId === playId) take(); },
    /** 게임을 닫았다 — 아직 확인되지 않은 이용권은 남긴다. */
    stop() { if (open) { drop(open.timer); open = null; } },
    /** 다음 결제를 준비하기 전에 진행 중인 정리를 기다린다. */
    settled: () => last,
  };
}
/** 게임의 수신 확인(데스크탑이 더한 선택 메시지 — 모르는 지갑은 무시한다). 칸이 하나라도 다르면 null. */
export function parseGot(data: unknown): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  return d.type === "rv-arcade" && d.v === 1 && d.event === "got" && Object.keys(d).sort().join() === "event,playId,type,v" && typeof d.playId === "string" && /^[a-f0-9]{32}$/.test(d.playId) ? d.playId : null;
}
