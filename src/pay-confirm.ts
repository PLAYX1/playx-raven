/* 12-02 결제 확인 시트 하나 — 데스크탑의 모든 결제(열린 장터 사기 · 경매 결제 · 오락실 한 판)가 보내기 직전에 이 창을 지난다.
 *
 * 보여 주는 것(늘 같은 순서 · 같은 말): 받을 것 · 낼 RVN · 그중 1% 이용료 · 공개 장부 수수료 · 받는 곳 · 되돌릴 수 없음.
 *   - 1% 이용료는 판매에만 붙는다(보내기·맞교환 받기에는 없다). 값 「안에」 든 것(장터·오락실)과 값에 「더해」 내는 것(경매)을 글로 구분한다.
 *   - 받는 곳은 판매자 주소 그대로(줄이지 않는다). 돈은 판매자에게 바로 가고 레이븐볼트는 맡지 않는다(비수탁).
 * 채운 단추는 하나(보내기). 기본 초점·Esc·바깥 누르기 = 그만두기. 두 번 눌러도 창은 하나.
 *
 * 서명 확인(verify_message) 창도 여기 둔다 — 남이 준 서명이 그 주소 주인의 것인지 노드에 묻는다. 지갑이 잠겨 있어도 된다(열쇠를 쓰지 않는다).
 *
 * 🔴 열쇠·복구 단어는 이 파일에 오지 않는다. 화면은 금액·주소 글자만 받는다. 서명·보내기는 부르는 쪽(러스트)이 한다.
 */
import "./pay-confirm.css";
import { t, tf } from "./i18n";
import { fmtSats } from "./amount-ui";

export type PaySheet = {
  /** 창 제목. 기본 「결제 확인」. */
  title?: string;
  /** 받을 것(사람 말). 예: 「PLAYX#LIVE001 1개」 「게임 한 판」. */
  receive: string;
  /** 상품 값(판매자 몫 + 값 안의 이용료) — 1억 분의 1 단위(atoms). */
  priceAtoms: string | number | bigint;
  /** 1% 이용료(atoms). 0 이면 이용료 줄에 「없음」. */
  feeAtoms: string | number | bigint;
  /** 이용료가 값 안에 들어 있나(장터·오락실 = 예, 경매 = 아니오 — 낙찰가에 더해 낸다). */
  feeIncluded: boolean;
  /** 판매자 받는 곳(RVN 주소). */
  payTo: string;
  /** 공개 장부 수수료(atoms). 모르면 비워 둔다 — 「노드가 정해요」로 보인다. */
  networkFeeAtoms?: string | number | bigint | null;
  /** 채운 단추 글자. 기본 「보내기」. */
  ok?: string;
};

const atoms = (v: string | number | bigint | null | undefined): bigint | null => {
  if (v === null || v === undefined || v === "") return null;
  try { const b = BigInt(typeof v === "number" ? Math.round(v) : v); return b < 0n ? null : b; } catch { return null; }
};
/** atoms → 「1,234.5 RVN」(화면 언어의 숫자 형식 · 8자리 보존). */
export const rvnText = (a: bigint): string => fmtSats(a);

/** 내 지갑에서 나가는 돈(공개 장부 수수료 제외) — 이용료가 값 안이면 값 그대로, 아니면 값 + 이용료. */
export function payTotal(s: Pick<PaySheet, "priceAtoms" | "feeAtoms" | "feeIncluded">): bigint {
  const p = atoms(s.priceAtoms) ?? 0n, f = atoms(s.feeAtoms) ?? 0n;
  return s.feeIncluded ? p : p + f;
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const RVN_ADDRESS = /^[Rr][1-9A-HJ-NP-Za-km-z]{25,34}$/;

let opened: Promise<boolean> | null = null;

/** 보내도 되면 true. 받는 곳이 RVN 주소 모양이 아니거나 금액이 이상하면 창 대신 false(보내지 않는다). */
export function confirmPayment(s: PaySheet): Promise<boolean> {
  if (opened) return opened;
  const price = atoms(s.priceAtoms), fee = atoms(s.feeAtoms) ?? 0n, net = atoms(s.networkFeeAtoms);
  if (price === null || price <= 0n || !RVN_ADDRESS.test(String(s.payTo || "").trim()) || typeof document === "undefined") return Promise.resolve(false);
  const total = payTotal(s);
  opened = new Promise<boolean>((resolve) => {
    const wrap = document.createElement("div");
    wrap.className = "pc-wrap";
    const row = (label: string, value: string, cls = "") => `<div class="pc-row${cls ? " " + cls : ""}"><span>${esc(t(label))}</span><b>${value}</b></div>`;
    wrap.innerHTML =
      `<div class="askbox pc-box" role="alertdialog" aria-modal="true" aria-labelledby="pc-title">` +
      `<h3 id="pc-title">${esc(t(s.title || "결제 확인"))}</h3>` +
      row("받을 것", esc(s.receive)) +
      row("낼 RVN", esc(rvnText(total)), "pc-total") +
      row("1% 이용료", fee > 0n ? esc(tf(s.feeIncluded ? "{0} · 값 안에 들어 있어요" : "{0} · 값에 더해 내요", rvnText(fee))) : esc(t("없음"))) +
      row("공개 장부 수수료", net === null ? esc(t("노드가 정해요(아주 조금)")) : esc(rvnText(net))) +
      `<div class="pc-row pc-to"><span>${esc(t("받는 곳"))}</span><code translate="no">${esc(String(s.payTo).trim())}</code></div>` +
      `<p class="pc-note">${esc(t("판매자에게 바로 가요. 레이븐볼트는 돈을 맡지 않아요."))}</p>` +
      `<p class="pc-warn">${esc(t("보낸 RVN은 누구도 되돌릴 수 없어요."))}</p>` +
      `<div class="askrow"><button type="button" class="ghost" data-pc-stop>${esc(t("그만두기"))}</button>` +
      `<button type="button" data-pc-go>${esc(t(s.ok || "보내기"))}</button></div></div>`;
    const go = wrap.querySelector<HTMLButtonElement>("[data-pc-go]")!, stop = wrap.querySelector<HTMLButtonElement>("[data-pc-stop]")!;
    const prev = document.activeElement as HTMLElement | null;
    const done = (yes: boolean) => {
      window.removeEventListener("keydown", onKey, true);
      wrap.remove(); opened = null;
      try { prev?.focus?.(); } catch { /* 화면이 바뀌었으면 그만 */ }
      resolve(yes);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); }
      else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); done(document.activeElement === go); }
      else if (e.key === "Tab") { e.preventDefault(); (document.activeElement === stop ? go : stop).focus(); }
    };
    go.onclick = () => done(true);
    stop.onclick = () => done(false);
    wrap.addEventListener("mousedown", (e) => { if (e.target === wrap) done(false); });
    window.addEventListener("keydown", onKey, true);
    document.body.append(wrap);
    setTimeout(() => stop.focus(), 0);
  });
  return opened;
}

type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/** 서명 확인 창. 노드 verifymessage — 열쇠를 쓰지 않으니 지갑이 잠겨 있어도 된다. */
export function openVerifySheet(invoke: Invoke, errText: (e: unknown) => string = (e) => String((e as Error)?.message ?? e)): void {
  if (document.querySelector(".pc-wrap")) return;
  const wrap = document.createElement("div");
  wrap.className = "pc-wrap";
  wrap.innerHTML =
    `<div class="askbox pc-box" role="dialog" aria-modal="true" aria-labelledby="pv-title">` +
    `<h3 id="pv-title">${esc(t("서명 확인"))}</h3>` +
    `<p class="msg">${esc(t("남이 보낸 서명이 그 주소 주인의 것인지 봐요. 지갑 암호는 필요 없어요."))}</p>` +
    `<label class="pc-field">${esc(t("주소"))}<input id="pv-addr" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="R…" /></label>` +
    `<label class="pc-field">${esc(t("원래 글"))}<textarea id="pv-msg" rows="3" spellcheck="false"></textarea></label>` +
    `<label class="pc-field">${esc(t("서명"))}<textarea id="pv-sig" rows="2" autocomplete="off" spellcheck="false"></textarea></label>` +
    `<p class="pc-result" id="pv-out" role="status" aria-live="polite"></p>` +
    `<div class="askrow"><button type="button" class="ghost" data-pv-close>${esc(t("닫기"))}</button>` +
    `<button type="button" data-pv-go>${esc(t("확인하기"))}</button></div></div>`;
  const $ = <T extends HTMLElement>(sel: string) => wrap.querySelector<T>(sel)!;
  const out = $<HTMLElement>("#pv-out"), go = $<HTMLButtonElement>("[data-pv-go]");
  const close = () => { window.removeEventListener("keydown", onKey, true); wrap.remove(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
  $<HTMLButtonElement>("[data-pv-close]").onclick = close;
  wrap.addEventListener("mousedown", (e) => { if (e.target === wrap) close(); });
  // 고치면 옛 답을 지운다(다른 글의 답이 남아 있으면 헷갈린다).
  wrap.addEventListener("input", () => { out.textContent = ""; out.className = "pc-result"; });
  go.onclick = async () => {
    const address = $<HTMLInputElement>("#pv-addr").value.trim(), message = $<HTMLTextAreaElement>("#pv-msg").value, signature = $<HTMLTextAreaElement>("#pv-sig").value.trim();
    if (!RVN_ADDRESS.test(address)) { out.textContent = t("RVN 주소를 확인해 주세요."); out.className = "pc-result bad"; return; }
    if (!message || !signature) { out.textContent = t("원래 글과 서명을 모두 넣어 주세요."); out.className = "pc-result bad"; return; }
    go.disabled = true; out.textContent = t("확인 중…"); out.className = "pc-result";
    try {
      const r = await invoke<{ valid?: boolean }>("verify_message", { address, signature, message });
      const ok = r?.valid === true;
      out.textContent = ok ? t("맞는 서명이에요. 이 주소의 주인이 이 글에 서명했어요.") : t("맞지 않아요. 주소·글·서명 중 하나가 달라요. 한 글자만 달라도 맞지 않아요.");
      out.className = "pc-result " + (ok ? "good" : "bad");
    } catch (e) { out.textContent = errText(e); out.className = "pc-result bad"; }
    finally { go.disabled = false; }
  };
  window.addEventListener("keydown", onKey, true);
  document.body.append(wrap);
  setTimeout(() => $<HTMLInputElement>("#pv-addr").focus(), 0);
}
