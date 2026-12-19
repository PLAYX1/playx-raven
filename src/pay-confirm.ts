/* 12-02 결제 확인 시트 하나 — 데스크탑의 모든 결제(열린 장터 사기 · 경매 결제 · 오락실 한 판)가 보내기 직전에 이 창을 지난다.
 *
 * 보여 주는 것(늘 같은 순서 · 같은 말): 받을 것 · 판매자에게 가는 몫 · 1% 이용료 · 네트워크 수수료 · 받는 곳(가게 이름 위 · 주소 아래) ·
 *   맨 아래 굵은 합계 「모두 약 X RVN」 · 되돌릴 수 없음. 단추는 「X RVN 보내기」.
 *   12-02 v2(페이블·네온 채점): 이용료 말을 하나로 — 장터·오락실 「값 안에 1% 포함 → 판매자가 99%를 받아요」, 경매 「낙찰자가 1%를 더 내요」.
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
import { checkBtcAddress } from "../core/btc/rules";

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
  /** 채운 단추 동사. 기본 「보내기」 → 「10 RVN 보내기」. */
  ok?: string;
  /** 받는 가게 이름(있으면 주소 위에). */
  payToName?: string;
  /** 확인 판매자(공개 장부에 가게 이름을 등록)면 이름 옆 배지. */
  payToVerified?: boolean;
  /** 받을 것 수량. 기본 1(「1개」로 붙는다). null 이면 붙이지 않는다(게임 한 판처럼 개수가 아닌 것). 이름에 「×」가 있으면 이미 적힌 것. */
  qty?: number | null;
  /** 12-03 어느 돈인가. 기본 RVN. BTC 면 받는 곳은 비트코인 주소(메인넷 bc1·1·3, 체크섬)여야 하고 금액은 BTC 로 정확히 보인다. */
  coin?: "RVN" | "BTC";
  /** 아래 안내 한 줄(기본 「판매자에게 바로 가요…」). */
  note?: string;
  /** 12-17 안내 한 줄 더(기본 안내 아래). */
  extraNote?: string;
  /** 12-17 내기 전에 꼭 볼 주의 한 줄(붉은 글). */
  alert?: string;
  /** 12-17 어디에서 사는 것인가(게임 이름) — 「받을 것」 위 한 줄. 판매자 글이라 번역하지 않는다. */
  from?: string;
  /** 12-17 창이 뜬 뒤 이 시간(밀리초) 동안 보내기 단추를 잠근다 — 게임을 빠르게 누르던 손이 그대로 결제를 누르지 않게. */
  armMs?: number;
  /** 12-17 오락실 모양: 물건 이름과 값을 가장 크게 · 값·네트워크 수수료·합계는 정확한 숫자(「약」 없음) · 주소는 줄여 보이고 눌러 펼친다. */
  hero?: boolean;
  /** hero 의 그림(서명된 게임 파일의 주소). 못 받으면 그림만 사라진다. */
  image?: string | null;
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
/** 판매자에게 가는 몫 — 이용료가 값 안이면 값 − 이용료, 아니면 값 그대로(낙찰자가 1% 를 더 낸다). */
export function sellerShare(s: Pick<PaySheet, "priceAtoms" | "feeAtoms" | "feeIncluded">): bigint {
  const p = atoms(s.priceAtoms) ?? 0n, f = atoms(s.feeAtoms) ?? 0n;
  return s.feeIncluded ? (p > f ? p - f : 0n) : p;
}

/** 보내도 되면 true. 🔴 창이 열려 있는 동안 온 요청은 같은 물건이라도 모두 false — 누름 한 번은 결제 하나에만 쓰인다. 받는 곳이 RVN 주소 모양이 아니거나 금액이 이상하면 창 대신 false(보내지 않는다). */
export function confirmPayment(s: PaySheet): Promise<boolean> {
  if (opened) return Promise.resolve(false);
  const price = atoms(s.priceAtoms), fee = atoms(s.feeAtoms) ?? 0n, net = atoms(s.networkFeeAtoms);
  const btc = s.coin === "BTC";
  const addrOk = btc ? checkBtcAddress(String(s.payTo || "")).ok : RVN_ADDRESS.test(String(s.payTo || "").trim());
  if (price === null || price <= 0n || !addrOk || typeof document === "undefined") return Promise.resolve(false);
  const total = payTotal(s);
  // BTC 는 수수료까지 정확히 알고 보낸다 — 어림(약)·반올림 없이 8자리 그대로.
  const rvnText = (a: bigint) => btc ? fmtSats(a, { code: "BTC" }) : fmtSats(a);
  opened = new Promise<boolean>((resolve) => {
    const wrap = document.createElement("div");
    wrap.className = "pc-wrap";
    const row = (label: string, value: string, note = "") => `<div class="pc-row"><span>${esc(t(label))}</span><b>${value}${note ? `<small>${esc(note)}</small>` : ""}</b></div>`;
    // 12-02 v3: 값 한 줄 + 그 아래 작게 이용료 나눔(「판매자에게 가는 몫」 따로 줄은 같은 말이라 뺐다).
    //   장터·오락실(값 안에 1%) → 「이 중 1%(0.1 RVN)는 이용료, 판매자는 9.9 RVN을 받아요」, 이용료 줄 없음.
    //   경매·맞교환(값에 1% 더함) → 이용료 줄을 따로 두고 「낙찰자가 1%를 더 내요」.
    const name = String(s.payToName || "").trim();
    const qty = s.qty === null || /×/.test(s.receive) ? "" : tf("{0}개", String(s.qty ?? 1));
    // 아주 작은 값은 이용료가 최소 금액이라 1% 보다 크다 — 그때는 1% 라고 쓰지 않는다.
    const one = fee <= (price + 99n) / 100n;
    const priceNote = fee > 0n && s.feeIncluded ? tf(one ? "이용료 1%({0}) 포함 · 판매자 {1}" : "이용료 {0} 포함 · 판매자 {1}", rvnText(fee), rvnText(sellerShare(s))) : "";
    const approx = net === null ? rvnText(total) : btc ? rvnText(total + net) : tf("약 {0}", fmtSats(total + net, { maxFraction: 3 }));
    const grand = net === null ? tf("{0} + 네트워크 수수료", rvnText(total)) : approx;
    const verb = s.ok === "결제하기" ? "{0} 결제하기" : s.ok === "넣기" ? "{0} 넣기" : s.ok === "내기" ? "{0} 내기" : "{0} 보내기";
    const addr = String(s.payTo).trim();
    const shop = (cls: string) => name || s.payToVerified ? `<${cls === "pc-shop" ? "b" : "span"} class="${cls}"><span translate="no">${esc(name || t("확인 판매자"))}</span>${name && s.payToVerified ? ` <em class="pc-badge">${esc(t("확인 판매자"))}</em>` : ""}</${cls === "pc-shop" ? "b" : "span"}>` : "";
    const sum = net === null ? grand : rvnText(total + net);
    if (s.hero) wrap.innerHTML =
      `<div class="askbox pc-box pc-herobox" role="alertdialog" aria-modal="true" aria-labelledby="pc-title">` +
      `<p class="pc-kind" id="pc-title">${esc(t(s.title || "결제 확인"))}</p>` +
      `<div class="pc-hero">${s.image ? `<img src="${esc(s.image)}" alt="">` : ""}<div><b class="pc-name" translate="no">${esc(s.receive)}</b>` +
      `<p class="pc-from">${s.from ? `<span translate="no">${esc(s.from)}</span> · ` : ""}${shop("pc-who")}</p></div></div>` +
      row("값", esc(rvnText(price)), priceNote) +
      row("네트워크 수수료", net === null ? esc(t("노드가 정해요(아주 조금)")) : esc(rvnText(net))) +
      `<div class="pc-row pc-grand"><span>${esc(t("모두 내는 금액"))}</span><b>${esc(sum)}</b></div>` +
      `<details class="pc-addr"><summary><span>${esc(t("받는 주소"))}</span><code translate="no">${esc(`${addr.slice(0, 6)}…${addr.slice(-6)}`)}</code><em>${esc(t("펼쳐 보기"))}</em></summary>` +
      `<code translate="no">${esc(addr)}</code></details>` +
      `<p class="pc-note">${esc(t(s.note || "판매자에게 바로 가요. 레이븐볼트는 돈을 맡지 않아요."))}${s.extraNote ? ` ${esc(t(s.extraNote))}` : ""}</p>` +
      (s.alert ? `<p class="pc-warn" data-pc-alert>${esc(t(s.alert))}</p>` : "") +
      `<p class="pc-warn">${esc(t("보낸 RVN은 누구도 되돌릴 수 없어요."))}</p>` +
      `<div class="askrow"><button type="button" class="ghost" data-pc-stop>${esc(t("그만두기"))}</button>` +
      `<button type="button" data-pc-go>${esc(tf("{0} 내기", sum))}</button></div></div>`;
    else wrap.innerHTML =
      `<div class="askbox pc-box" role="alertdialog" aria-modal="true" aria-labelledby="pc-title">` +
      `<h3 id="pc-title">${esc(t(s.title || "결제 확인"))}</h3>` +
      // v4: 「CAFE#TICKET01 · 1개」 한 줄 — 「· 1개」가 홀로 다음 줄로 떨어지지 않게 붙임 빈칸(NBSP)으로 묶는다.
      (s.from ? row("게임 이름", `<span translate="no">${esc(s.from)}</span>`) : "") +
      (btc ? "" : row("받을 것", `<span class="pc-recv">${esc(s.receive)}${qty ? `<span class="pc-qty">\u00a0·\u00a0${esc(qty).replace(/ /g, "\u00a0")}</span>` : ""}</span>`)) +
      row(btc ? "보낼 금액" : "값", esc(rvnText(price)), priceNote) +
      (fee > 0n && !s.feeIncluded ? row("1% 이용료", esc(rvnText(fee)), t("낙찰자가 1%를 더 내요")) : "") +
      row("네트워크 수수료", net === null ? esc(t("노드가 정해요(아주 조금)")) : esc(rvnText(net))) +
      `<div class="pc-row pc-to"><span>${esc(t("받는 곳"))}</span><div>` +
      shop("pc-shop") +
      `<code translate="no">${esc(addr)}</code></div></div>` +
      `<div class="pc-row pc-grand"><span>${esc(t(s.ok === "내기" ? "모두 내는 금액" : "모두 보낼 금액"))}</span><b>${esc(grand)}</b></div>` +
      `<p class="pc-note">${esc(t(s.note || "판매자에게 바로 가요. 레이븐볼트는 돈을 맡지 않아요."))}</p>` +
      (s.extraNote ? `<p class="pc-note">${esc(t(s.extraNote))}</p>` : "") +
      (s.alert ? `<p class="pc-warn" data-pc-alert>${esc(t(s.alert))}</p>` : "") +
      `<p class="pc-warn">${esc(t(btc ? "보낸 BTC는 누구도 되돌릴 수 없어요." : "보낸 RVN은 누구도 되돌릴 수 없어요."))}</p>` +
      `<div class="askrow"><button type="button" class="ghost" data-pc-stop>${esc(t("그만두기"))}</button>` +
      `<button type="button" data-pc-go>${esc(tf(verb, approx))}</button></div></div>`;
    const img = wrap.querySelector<HTMLImageElement>(".pc-hero img");
    if (img) img.onerror = () => img.remove();
    const more = wrap.querySelector<HTMLElement>(".pc-addr summary");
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
      else if (e.key === "Enter") {
        e.preventDefault(); e.stopPropagation();
        if (more && document.activeElement === more) more.click(); else done(document.activeElement === go && !go.disabled);
      } else if (e.key === "Tab") {
        // 창 안에서만 돈다: 주소 펼치기(있으면) → 그만두기 → 내기.
        e.preventDefault();
        const order = [more, stop, go].filter((x): x is HTMLElement => !!x), i = order.indexOf(document.activeElement as HTMLElement);
        order[(i + (e.shiftKey ? order.length - 1 : 1) + order.length) % order.length].focus();
      }
    };
    go.onclick = () => done(true);
    stop.onclick = () => done(false);
    if (s.armMs) { go.disabled = true; setTimeout(() => { go.disabled = false; }, s.armMs); }
    wrap.addEventListener("mousedown", (e) => { if (e.target === wrap) done(false); });
    window.addEventListener("keydown", onKey, true);
    document.body.append(wrap);
    setTimeout(() => stop.focus(), 0);
  });
  return opened;
}

type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

const ICON_OK = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
const ICON_BAD = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>`;

/** 서명 확인 창. 노드 verifymessage — 열쇠를 쓰지 않으니 지갑이 잠겨 있어도 된다. Tab 은 창 안에서만 돈다. */
export function openVerifySheet(invoke: Invoke, errText: (e: unknown) => string = (e) => String((e as Error)?.message ?? e)): void {
  void errText;
  if (document.querySelector(".pc-wrap")) return;
  const wrap = document.createElement("div");
  wrap.className = "pc-wrap";
  wrap.innerHTML =
    `<div class="askbox pc-box" role="dialog" aria-modal="true" aria-labelledby="pv-title">` +
    `<h3 id="pv-title">${esc(t("서명 확인"))}</h3>` +
    `<p class="msg">${esc(t("남이 보낸 서명이 그 주소 주인의 것인지 봐요. 지갑 암호는 필요 없어요."))}</p>` +
    // 12-02 v3: 「붙여넣기」는 라벨 줄 오른쪽(칸은 전폭) — 400 에서 주소가 잘리지 않는다. 서명 칸에도 붙여넣기.
    `<div class="pc-labrow"><label for="pv-addr">${esc(t("주소"))}</label><button type="button" class="ghost pc-paste" data-pv-paste="pv-addr">${esc(t("붙여넣기"))}</button></div>` +
    `<input id="pv-addr" class="pc-input pc-mono" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="R…" />` +
    `<div class="pc-labrow"><label for="pv-msg">${esc(t("원래 글"))}</label><button type="button" class="ghost pc-paste" data-pv-paste="pv-msg">${esc(t("붙여넣기"))}</button></div>` +
    `<textarea id="pv-msg" class="pc-input" rows="3" spellcheck="false"></textarea>` +
    `<div class="pc-labrow"><label for="pv-sig">${esc(t("서명"))}</label><button type="button" class="ghost pc-paste" data-pv-paste="pv-sig">${esc(t("붙여넣기"))}</button></div>` +
    `<textarea id="pv-sig" class="pc-input pc-mono" rows="2" autocomplete="off" spellcheck="false"></textarea>` +
    `<p class="pc-result" id="pv-out" role="status" aria-live="polite"></p>` +
    `<div class="askrow"><button type="button" class="ghost" data-pv-close>${esc(t("닫기"))}</button>` +
    `<button type="button" data-pv-go>${esc(t("확인하기"))}</button></div></div>`;
  const $ = <T extends HTMLElement>(sel: string) => wrap.querySelector<T>(sel)!;
  const out = $<HTMLElement>("#pv-out"), go = $<HTMLButtonElement>("[data-pv-go]");
  const addr = $<HTMLInputElement>("#pv-addr"), msg = $<HTMLTextAreaElement>("#pv-msg"), sig = $<HTMLTextAreaElement>("#pv-sig");
  let checked = false;
  const say = (kind: "" | "good" | "bad", text: string) => {
    out.className = "pc-result" + (kind ? " " + kind : "");
    out.innerHTML = kind ? `${kind === "good" ? ICON_OK : ICON_BAD}<span>${esc(text)}</span>` : esc(text);
  };
  const reset = () => { checked = false; go.textContent = t("확인하기"); };
  const close = () => { window.removeEventListener("keydown", onKey, true); wrap.remove(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === "Tab") {
      // 시트 안에서만 돈다.
      const order = [...wrap.querySelectorAll<HTMLElement>("input, textarea, button")].filter((el) => !(el as HTMLButtonElement).disabled);
      const i = order.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      order[(i + (e.shiftKey ? order.length - 1 : 1) + order.length) % order.length]?.focus();
    }
  };
  $<HTMLButtonElement>("[data-pv-close]").onclick = close;
  wrap.querySelectorAll<HTMLButtonElement>("[data-pv-paste]").forEach((b) => {
    const field = wrap.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${b.dataset.pvPaste}`)!;
    b.onclick = async () => {
      // 원래 글은 빈칸·줄바꿈까지 서명 대상이라 다듬지 않는다(주소·서명만 앞뒤 빈칸을 뗀다).
      try { const raw = await navigator.clipboard.readText(); const v = b.dataset.pvPaste === "pv-msg" ? raw : raw.trim(); if (v) { field.value = v; say("", ""); reset(); } } catch { field.focus(); }
    };
  });
  wrap.addEventListener("mousedown", (e) => { if (e.target === wrap) close(); });
  // 고치면 옛 답을 지운다(다른 글의 답이 남아 있으면 헷갈린다).
  wrap.addEventListener("input", () => { say("", ""); reset(); });
  go.onclick = async () => {
    if (checked) { addr.value = ""; msg.value = ""; sig.value = ""; say("", ""); reset(); addr.focus(); return; }
    const address = addr.value.trim(), message = msg.value, signature = sig.value.trim();
    if (!RVN_ADDRESS.test(address)) { say("bad", t("RVN 주소를 확인해 주세요.")); return; }
    if (!message || !signature) { say("bad", t("원래 글과 서명을 모두 넣어 주세요.")); return; }
    go.disabled = true; say("", t("확인 중…"));
    try {
      const r = await invoke<{ valid?: boolean }>("verify_message", { address, signature, message });
      const ok = r?.valid === true;
      say(ok ? "good" : "bad", ok ? t("맞는 서명이에요. 이 주소의 주인이 이 글에 서명했어요.") : t("맞지 않아요. 주소·글·서명 중 하나가 달라요. 한 글자만 달라도 맞지 않아요."));
      if (ok) { checked = true; go.textContent = t("다른 서명 확인"); }
    } catch (e) { console.warn("verify_message", e); say("bad", t("지금은 확인할 수 없어요. 노드가 켜져 있는지 봐 주세요.")); }
    finally { go.disabled = false; }
  };
  window.addEventListener("keydown", onKey, true);
  document.body.append(wrap);
  setTimeout(() => addr.focus(), 0);
}
