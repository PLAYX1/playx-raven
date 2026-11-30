/**
 * 11-30 라비+ 바로 결제 — 화면 층. 순서(견적·확인·보내기·확인 바퀴)는 ravi-plus-pay.ts.
 *
 * 자리: 라비 대화창 머리 바로 아래 한 줄(#ravi-plus-bar) **한 곳뿐**(같은 내용 두 번 금지).
 *  - 아직 아니면: 「라비+ 한 달 · 4,900원」 단추 하나(RVN 수는 확인 창 견적에서만).
 *  - 쓰는 중이면: 「라비+ 사용 중 · 날짜까지」 글 한 줄(단추 없음).
 *  - 보낸 뒤: 「라비+ 결제 확인 중 · 확인 1/2」 + 「다시 확인」. 두 출처가 보았으면(2확인 전) 「먼저 쓸 수 있어요 · 결제 확인 중」(숫자 접음).
 * 확인 창(#rpp-sheet)은 다른 승인 화면처럼 .sheet — 열려 있는 동안 라비 대화창은 물러난다(ravi-home externalApproval).
 */
import { t, tf } from "./i18n";
import { fmtCount, fmtRvn, numLocale } from "./amount-ui";
import { createRaviPlusPay, MIN_LEFT_MS, PRICE_KRW, RECEIVER, rvnTextToNumber, type RpView } from "./ravi-plus-pay";
import "./ravi-plus-pay.css";

type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* 이번 실행만 */ } },
  remove(k: string) { try { localStorage.removeItem(k); } catch { /* 이번 실행만 */ } },
};

export function untilText(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  try { return d.toLocaleDateString(numLocale(), { year: "numeric", month: "long", day: "numeric" }); } catch { return iso.slice(0, 10); }
}

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function mountRaviPlusPay(api: { invoke: Invoke; errText(e: unknown): string; sent?(): void }) {
  const el = (id: string) => document.getElementById(id);
  const barEl = el("ravi-plus-bar"), sheetEl = el("rpp-sheet");
  if (!barEl || !sheetEl) return null;
  const bar = barEl, sheet = sheetEl;
  const body = el("rpp-body")!, passbox = el("rpp-passbox")!, pass = el("rpp-pass") as HTMLInputElement;
  const go = el("rpp-go") as HTMLButtonElement, requote = el("rpp-requote") as HTMLButtonElement, error = el("rpp-error")!;
  let last: RpView | null = null, ticker = 0, opener: HTMLElement | null = null;

  const pay = createRaviPlusPay({
    invoke: api.invoke,
    store,
    now: () => Date.now(),
    every(run, ms) { const id = window.setInterval(run, ms); return () => window.clearInterval(id); },
    errText: api.errText,
    paint,
  });

  function paintBar(v: RpView) {
    const b = v.bar;
    bar.hidden = b.kind === "hidden" && !v.note;
    bar.dataset.kind = b.kind;
    const parts: HTMLElement[] = [];
    if (b.kind === "offer") {
      const btn = document.createElement("button");
      btn.type = "button"; btn.id = "ravi-plus-buy";
      btn.textContent = b.busy ? t("견적 받는 중…") : tf("라비+ 한 달 · {0}원", fmtCount(PRICE_KRW));
      btn.disabled = b.busy;
      btn.onclick = () => { opener = btn; void pay.buy(); };
      const sub = document.createElement("span");
      sub.className = "rpp-sub"; sub.textContent = t("라비 힘 한 달 1,000칸");
      parts.push(btn, sub);
    } else if (b.kind === "using") {
      const p = document.createElement("p");
      p.className = "rpp-using"; p.setAttribute("role", "status");
      const date = untilText(b.until);
      p.textContent = b.fresh
        ? (date ? tf("라비+ 켜짐 · {0}까지", date) : t("라비+ 켜짐"))
        : (date ? tf("라비+ 사용 중 · {0}까지", date) : t("라비+ 사용 중"));
      parts.push(p);
    } else if (b.kind === "pending") {
      const p = document.createElement("p"), x = b.pending;
      p.className = "rpp-wait"; p.setAttribute("role", "status");
      p.textContent = x.state === "provisional" ? t("먼저 쓸 수 있어요 · 결제 확인 중")
        : x.state === "seen" ? tf("라비+ 결제 확인 중 · 확인 {0}/{1}", x.confirmations ?? 0, x.need ?? 2)
        : x.state === "short" ? tf("{0} RVN만 들어왔어요 · 금액이 모자라요", x.seen ?? "0.00")
        : x.txid ? t("라비+ 결제 보냄 · 들어오기를 기다려요") : t("라비+ 결제 확인 중");
      const again = document.createElement("button");
      again.type = "button"; again.id = "ravi-plus-check"; again.className = "ghost";
      again.textContent = t("다시 확인");
      again.onclick = () => { void pay.check(); };
      parts.push(p, again);
    }
    if (v.note) {
      const n = document.createElement("p");
      n.className = "rpp-note"; n.setAttribute("role", "alert"); n.textContent = v.note;
      parts.push(n);
    }
    bar.replaceChildren(...parts);
  }

  function row(label: string, value: string, extra?: string, cls = "") {
    const r = document.createElement("div"); r.className = `rpp-row ${cls}`.trim();
    const a = document.createElement("span"); a.textContent = label;
    const b = document.createElement("strong"); b.textContent = value;
    r.append(a, b);
    if (extra) { const s = document.createElement("small"); s.textContent = extra; r.append(s); }
    return r;
  }

  function paintSheet(v: RpView) {
    const s = v.sheet;
    const wasOpen = !sheet.classList.contains("hidden");
    sheet.classList.toggle("hidden", !s);
    if (!s) {
      window.clearInterval(ticker); ticker = 0; pass.value = "";
      if (wasOpen) (document.getElementById("ravi-plus-buy") ?? opener)?.focus?.({ preventScroll: true });
      return;
    }
    const o = s.order;
    let amount = 0; try { amount = rvnTextToNumber(o.rvn); } catch { /* 위 순서가 막는다 */ }
    const rows: HTMLElement[] = [
      row(t("받는 곳"), t(RECEIVER), o.address, "rpp-to"),
      row(t("금액"), `${o.rvn} RVN`, tf("{0}원 · {1}일", fmtCount(o.krw), o.days)),
      row(t("네트워크 수수료"), s.busy ? t("계산 중…") : s.fee !== null ? fmtRvn(s.fee) : s.short ? "—" : t("알 수 없음"), t("금액과 따로 나가요")),
    ];
    if (s.fee !== null) rows.push(row(t("합계"), fmtRvn(amount + s.fee), undefined, "rpp-total"));
    if (s.held !== null) rows.push(row(t("내 잔액"), fmtRvn(s.held)));
    const left = document.createElement("p"); left.className = "rpp-left"; left.id = "rpp-left";
    rows.push(left);
    const warn = document.createElement("p"); warn.className = "rpp-warn";
    if (s.short && !s.busy) warn.textContent = s.fee !== null ? tf("잔액이 모자라요. {0}이 필요해요.", fmtRvn(amount + s.fee)) : t("잔액이 모자라요. 금액과 수수료만큼 채운 뒤 다시 해 주세요.");
    else if (s.feeUnknown && !s.busy) warn.textContent = t("노드가 수수료를 알려 주지 않았어요. 노드가 켜져 있는지 확인해 주세요.");
    if (warn.textContent) rows.push(warn);
    const how = document.createElement("p"); how.className = "rpp-how";
    how.textContent = t("내 지갑에서 이 금액이 한 번에 정확히 나가요. 한 달 기간권이라 저절로 빠져나가지 않아요.");
    rows.push(how);
    body.replaceChildren(...rows);
    passbox.hidden = !s.needPass;
    error.textContent = s.error;
    const tick = () => {
      const ms = Date.parse(o.expiresAt) - Date.now(), expired = ms < MIN_LEFT_MS;
      const leftEl = document.getElementById("rpp-left");
      if (leftEl) leftEl.textContent = expired ? t("견적 시간이 지났어요. 새 견적을 받아 주세요.") : tf("이 금액은 {0} 동안 그대로예요", clock(ms));
      requote.hidden = !expired;
      gate(expired);
    };
    const gate = (expired: boolean) => {
      go.disabled = s.busy || s.sending || s.short || s.feeUnknown || s.fee === null || expired || (s.needPass && !pass.value);
      go.textContent = s.sending ? t("보내는 중…") : tf("{0} RVN 보내기", o.rvn);
    };
    pass.oninput = () => gate(Date.parse(o.expiresAt) - Date.now() < MIN_LEFT_MS);
    tick();
    window.clearInterval(ticker); ticker = window.setInterval(tick, 1000);
    if (!wasOpen) window.setTimeout(() => (s.needPass ? pass : el("rpp-cancel"))?.focus({ preventScroll: true }), 0);
  }

  function paint(v: RpView) {
    last = v;
    paintBar(v);
    paintSheet(v);
  }

  go.onclick = async () => {
    const before = last?.sheet;
    await pay.confirm(pass.value || null);
    // 보냈으면(창이 닫혔으면) 잔액·최근 거래를 바로 다시 읽는다.
    if (before && !last?.sheet && last?.bar.kind === "pending") api.sent?.();
  };
  el("rpp-cancel")!.onclick = () => pay.cancel();
  requote.onclick = () => { void pay.requote(); };
  pass.onkeydown = e => { if (e.key === "Enter" && !go.disabled) { e.preventDefault(); go.click(); } };
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !sheet.classList.contains("hidden") && !last?.sheet?.sending) { e.preventDefault(); e.stopPropagation(); pay.cancel(); }
  }, true);
  // 창으로 돌아오면 기다리는 주문을 바로 한 번 더 확인한다(20초 바퀴와 별도).
  window.addEventListener("focus", () => { if (last?.bar.kind === "pending") void pay.poke(); });
  window.addEventListener("desktop-language-change", () => { if (last) paint(last); });
  void pay.start();
  return { pay };
}
