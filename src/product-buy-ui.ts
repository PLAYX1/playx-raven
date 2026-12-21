/*
 * 장터 상품(노래·책·파일) 화면 — 자세히 보기 · 구매 확인 창 · 「산 파일」(2026-12-17). 흐름·규칙은 product-buy.ts(지갑 core), 돈 길은 Rust product_buy.rs.
 * 창은 맞교환과 같은 confirm-dialog 하나, 받은 파일 줄·열기·저장은 열람권 화면(lock-ui.ts)과 같은 부품을 쓴다. 이 파일은 상품을 누를 때만 내려받는다.
 */
import { copyHtml, lang, setCopyText, t, tf } from "./i18n";
import { KIND_LABEL, kindArt } from "./kind-art";
import { fillLook, lookHtml, lookOf, rvn, short } from "./product-look";
import { openConfirm, type ConfirmDialog } from "./confirm-dialog";
import { OPENED_SAY, openableHere, receivedView, revealButton, saveReceived, sizeText } from "./lock-ui";
import { fmtSats } from "./amount-ui";
import { miniPlayer, playIcon, playOnly } from "./mini-player";
import { W, row, wireAgree } from "./buy-words";
import { productInfoOf, type ProductInfo } from "../core/market/product-info";
import { BUYER_STAGE_TEXT, type BuyerState } from "../core/creator/auto-deliver-nostr";
import { DOOR_REFUSED_TEXT, DOOR_TEXT, ORDER_NOT_SAVED_TEXT, REFUND_BY_SELLER_TEXT, refusalReason } from "../core/creator/door-buyer";
import { readSongProduct } from "../core/creator/product-receive";
import { DAY_MS } from "../core/creator/download-terms";
import { isOfficialSeller } from "../core/store/intermediary-notice";
import { safeReceivedFile } from "../core/creator/product-file";
import { productBuyer, type Bought, type Invoke, type ProductBuyer, type Quote } from "./product-buy";

export type BuyUiDeps = {
  invoke: Invoke; ensureUnlocked: (why: string) => Promise<boolean>; errText: (e: unknown) => string;
  /** 「산 파일」 칸으로 가기. */ goBought?: () => void;
  onBought?: () => void;
};
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const say = (cls: string, html: string) => `<p class="${cls}" role="status">${html}</p>`;

let buyer: ProductBuyer | null = null;
export const theBuyer = (invoke: Invoke): ProductBuyer => (buyer ??= productBuyer(invoke));

/* ── 공개 그림·미리듣기(Rust 가 지문·크기·형식을 확인한 것만) ─────────────── */
const blobs = new Map<string, Promise<string | null>>();
const BLOBS_MAX = 60;
export function publicUrl(invoke: Invoke, productId: string, what: "image" | "preview", index = 0): Promise<string | null> {
  const key = `${productId}:${what}:${index}`;
  let hit = blobs.get(key);
  if (!hit) {
    hit = invoke<{ mime: string; data: string }>("product_public_file", { productId, what, index }).then(r => {
      if (!/^(image\/(webp|jpeg|png)|audio\/(wav|mpeg))$/.test(r?.mime ?? "")) return null;
      return URL.createObjectURL(new Blob([Uint8Array.from(atob(r.data), c => c.charCodeAt(0))], { type: r.mime }));
    }).catch(() => { blobs.delete(key); return null; });
    blobs.set(key, hit);
    if (blobs.size > BLOBS_MAX) { const [old, p] = blobs.entries().next().value!; blobs.delete(old); void p.then(u => { if (u && !document.querySelector(`[src="${u}"]`)) URL.revokeObjectURL(u); }); }
  }
  return hit;
}
/** 화면에 보일 때만 표지를 받는다. 못 받으면 종류 그림이 그대로 남는다. */
let eye: IntersectionObserver | null = null;
export function watchCovers(host: HTMLElement, invoke: Invoke) {
  eye ??= new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { const x = e.target as HTMLElement; eye!.unobserve(x); void fill(x, invoke); } }, { rootMargin: "200px" });
  host.querySelectorAll<HTMLElement>("[data-pb-cover]").forEach(x => eye!.observe(x));
}
async function fill(x: HTMLElement, invoke: Invoke) {
  const url = await publicUrl(invoke, String(x.dataset.pbCover), "image", Number(x.dataset.pbN) || 0);
  if (!url || !x.isConnected) return;
  const img = new Image(); img.alt = ""; img.decoding = "async"; img.src = url; x.append(img);
}

/* ── 목록에서 바로 듣기 — 한 번에 하나만, 다시 누르면 멈춘다 ──────────── */
let heard: { id: string; audio: HTMLAudioElement; btn: HTMLElement } | null = null;
const hush = () => { heard?.audio.pause(); heard = null; };
export function wireHear(host: HTMLElement, invoke: Invoke) {
  host.querySelectorAll<HTMLButtonElement>("[data-pb-hear]").forEach(b => {
    const id = String(b.dataset.pbHear), face = (on: boolean) => { b.innerHTML = playIcon(on); b.setAttribute("aria-pressed", String(on)); };
    face(false);
    b.onclick = async () => {
      if (heard?.btn === b && !heard.audio.paused) { heard.audio.pause(); return; }
      b.disabled = true;
      const url = await publicUrl(invoke, id, "preview");
      b.disabled = false;
      if (!b.isConnected) return;
      const no = () => { b.disabled = true; b.title = t("지금은 미리듣기를 받지 못했어요."); b.setAttribute("aria-label", b.title); face(false); };
      if (!url) { no(); return; }
      const audio = heard?.id === id ? heard.audio : new Audio(url);
      heard = { id, audio, btn: b };
      const time = b.parentElement?.querySelector<HTMLElement>("[data-pb-time]");
      const bars = b.parentElement?.querySelectorAll("svg > rect");
      audio.ontimeupdate = time && bars ? () => {
        const limit = Math.min(30, audio.duration || 30);
        if (audio.currentTime >= 30) { audio.pause(); audio.currentTime = 0; }
        const stamp = (s: number) => "0:" + String(Math.floor(s)).padStart(2, "0");
        time.textContent = stamp(audio.currentTime) + " / " + stamp(limit);
        bars.forEach((bar, i) => bar.classList.toggle("played", i < bars.length * audio.currentTime / limit));
      } : null;
      audio.onplay = () => face(true); audio.onpause = audio.onended = () => face(false);
      await playOnly(audio).catch(no);
    };
  });
}

/* ── 받은 파일 한 줄(창 안 · 「산 파일」 칸) ─────────────────────────── */
/** 공용 문구 가운데 이 컴퓨터에서 어려운 말만 쉬운 말로 — 뜻은 그대로. 나머지는 원래 문구. */
const PLAIN: Record<string, string> = {
  "이 기기에 받기 정보를 보관할 수 없어 결제를 멈췄어요. 돈은 나가지 않았어요. 지갑을 다시 연 뒤 해 주세요.": "이 컴퓨터에 구매 기록을 남기지 못해서 결제를 멈췄어요. 돈은 나가지 않았어요. 앱 잠금을 푼 뒤 다시 해 주세요.",
  "이 브라우저에서는 두 번 결제되는 것을 막을 수 없어 결제를 멈췄어요. 돈은 나가지 않았어요. 다른 브라우저에서 해 주세요.": "이 컴퓨터의 운영체제가 오래돼 두 번 결제되는 것을 막을 수 없어서 멈췄어요. 돈은 나가지 않았어요. 운영체제를 새 판으로 올려 주세요.",
  "판매자가 아직 파일을 보내지 않았어요.": "판매자 컴퓨터가 아직 답하지 않았어요.",
  "판매자 창구가 이 결제로는 파일을 줄 수 없대요": "판매자 컴퓨터가 이 결제로는 파일을 내줄 수 없대요. 판매자에게 거래 번호를 알려 주세요.",
  "판매자 창구가 잠시 꺼져 있어요 — 켜지면 자동으로 받아요": "판매자 컴퓨터의 답을 기다려요. 답이 오면 바로 받아요.",
};
const plain = (k: string) => PLAIN[k] ?? k;
const problem = (deps: BuyUiDeps, e: unknown) => { const m = String((e as Error)?.message ?? e); return PLAIN[m] ? t(PLAIN[m]) : deps.errText(m); };
const stageText = (s: BuyerState) => (s.stage === "confirming" && s.need ? tf("결제 확인 중 · {0}/{1}", Math.min(s.conf ?? 0, s.need), s.need) : t(plain(BUYER_STAGE_TEXT[s.stage])));
const day = (ms: number) => new Date(ms).toLocaleDateString(lang, { year: "numeric", month: "numeric", day: "numeric" });
/** 보냈는지 모르는 결제 하나: 무엇을·얼마·어떤 거래였는지와 「결제 다시 확인」. 새 결제는 하지 않는다. */
export function unsureRow(host: HTMLElement, b: Pick<Bought, "productId" | "title" | "txid" | "totalAtoms"> | null, productId: string, deps: BuyUiDeps, found: (b: Bought) => void, busy: (on: boolean) => void = () => {}) {
  const lost = !!b && "lost" in b && !!(b as Bought).lost;   // 이 컴퓨터의 결제 원장이 사라졌다 — 다시 보낼 거래도 없다. 사람이 지갑에서 확인한다.
  host.innerHTML = (b?.title ? `<h3 class="pb-title" translate="no">${esc(b.title)}</h3>` : "") + say("cd-bad", copyHtml("결제가 전해졌는지 아직 확인하지 못했어요. 다시 결제하지 않았어요.")) +
    (b ? `<dl class="cd-rows">` + (b.totalAtoms && b.totalAtoms !== "0" ? row("보내려던 돈", esc(rvn(b.totalAtoms))) : "") + (b.txid ? row("거래 번호", `<code translate="no" title="${esc(b.txid)}">${esc(b.txid.slice(0, 10))}…${esc(b.txid.slice(-6))}</code>`) : "") + `</dl>` : "") +
    (lost ? `<p>${copyHtml("지갑 거래 내역에서 확인해 주세요.")}</p><div class="cd-acts"></div>` : `<p>${copyHtml("결제 내역을 먼저 찾아보고, 없으면 같은 결제만 다시 보내요. 두 번 결제되지 않아요.")}</p>` +
    `<div class="cd-acts"><button type="button" class="cd-go" data-pb-retry>${copyHtml("결제 다시 확인")}</button></div><p class="pb-say" data-pb-line role="status"></p>`);
  if (lost) return;
  const go = host.querySelector<HTMLButtonElement>("[data-pb-retry]")!, line = host.querySelector<HTMLElement>("[data-pb-line]")!;
  go.onclick = async () => {
    if (!(await deps.ensureUnlocked(t("같은 결제를 다시 확인하려면 지갑을 열어야 합니다.")))) return;
    go.disabled = true; busy(true); setCopyText(line, () => t("찾는 중…"));
    try { const r = await theBuyer(deps.invoke).retry(productId); busy(false); if (r) { found(r); return; } setCopyText(line, () => t("아직 찾지 못했어요. 잠시 뒤 다시 눌러 주세요.")); }
    catch (e) { busy(false); line.textContent = problem(deps, e); }
    go.disabled = false;
  };
}
/** 판매자 컴퓨터의 답을 기다리고, 오면 열기·저장을 보인다. start = 바로 기다리기 시작. list = 「산 파일」 칸(날짜와 남은 기간을 함께). */
export function fileRow(host: HTMLElement, b: Bought, deps: BuyUiDeps, start: boolean, onReady?: (daysLeft: number | null) => void, list = false) {
  const api = theBuyer(deps.invoke);
  const receipt = list ? `<span class="pb-receipt"><span class="pb-state"></span>` +
    `<strong data-pb-price></strong>` +
    `<span data-pb-seller></span></span>` : "";
  host.innerHTML = `<div class="pb-file">${list ? `<span class="lm-art pb-thumb" data-pb-cover="${esc(b.productId)}"></span>` : ""}<span class="lk-b-name"><b translate="no">${esc(b.title)}</b>${receipt}<small data-pb-meta></small>${list ? "<small data-pb-window></small>" : ""}</span></div>` +
    `<div class="lk-media" data-pb-media></div><div class="pb-acts" data-pb-acts></div><p class="pb-say" data-pb-say role="status"></p>` +
    (b.unsaved ? say("cd-bad", copyHtml(ORDER_NOT_SAVED_TEXT)) : "") +
    `<details class="lk-b-more"><summary>${copyHtml("자세히")}</summary><p><span>${copyHtml("거래 번호")}</span> <code translate="no">${esc(b.txid)}</code></p>` +
    (list && b.totalAtoms && !b.lost && /^[1-9]\d*$/.test(b.totalAtoms) ? `<p>${esc(tf("낸 돈 {0} (네트워크 수수료 포함)", fmtSats(BigInt(b.totalAtoms))))}</p>` : "") + `</details>`;
  const q = <T extends HTMLElement>(s: string) => host.querySelector<T>(s)!;
  const acts = q("[data-pb-acts]"), line = q("[data-pb-say]"), media = q("[data-pb-media]"), meta = q("[data-pb-meta]");
  const tell = (cls: string, text: () => string) => { line.className = `pb-say ${cls}`; setCopyText(line, text); };
  let url = "", busy = false, shown = false;
  const drop = () => { if (url) URL.revokeObjectURL(url); url = ""; shown = false; media.querySelector("audio")?.pause(); media.replaceChildren(); };
  const received = (yes: boolean) => {
    if (!list) return;
    const pill = q(".pb-state");
    pill.classList.toggle("received", yes);
    setCopyText(pill, () => t(yes ? "받음" : "기다리는 중"));
  };
  received(b.hasKey || b.done);
  const info = api.product(b).then(async v => {
    const f = v.holder.lock.files[0], w = await api.window(b).catch(() => null), left = w?.status === "open" ? w.daysLeft : null;
    meta.textContent = [(/\.([a-z0-9]{1,5})$/i.exec(f.path)?.[1] ?? "bin").toUpperCase(), sizeText(f.plainSize), ...(list ? [tf("산 날 {0}", day(b.at))] : [])].filter(Boolean).join(" · ");
    if (list) {
      const art = q(".pb-thumb");
      if (!art.firstChild) art.innerHTML = kindArt(v.doc.kind as Quote["kind"], 22);
      q("[data-pb-price]").textContent = rvn(v.doc.price);   // 장터에서 본 값 그대로 — 수수료를 더한 낸 돈은 「자세히」에
      const seller = q("[data-pb-seller]");
      if (isOfficialSeller({ sellerKey: v.doc.seller })) {
        seller.className = "tr-badge";
        seller.innerHTML = copyHtml("공식 판매");
      } else {
        seller.title = v.sellerAddress;
        setCopyText(seller, () => t("판매자") + " " + short(v.sellerAddress));
      }
      if (w && w.status !== "unknown") {
        const days = (w.until - b.at) / DAY_MS;
        setCopyText(q("[data-pb-window]"), () => w.status === "open"
          ? tf("산 날부터 {0}일 동안 다시 받을 수 있어요", days) + " · " + tf("{0}까지", day(w.until))
          : tf("다시 받기 종료 {0}", day(w.until)));
      }
    }
    return { path: f.path, kind: v.doc.kind, left };
  });
  const use = async (what: "open" | "save") => {
    if (busy) return; busy = true; if (what === "open") drop(); tell("", () => t("파일을 받아 원본과 같은지 확인하고 있어요…"));
    acts.querySelectorAll("button").forEach(x => { x.disabled = true; });
    try {
      const { bytes, path, kind } = await api.open(b);
      try {
        const safe = safeReceivedFile(path, bytes), mime = kind === "music" ? (safe.mime.startsWith("audio/") ? safe.mime : "audio/wav") : "";
        if (what === "open") {
          const v = receivedView(path, bytes, mime, b.title);
          if (!v) tell("cd-bad", () => t("파일 이름과 실제 내용이 달라서 열지 않았어요."));
          else {
            url = v.url;
            // 소리는 길이를 읽어 정말 재생할 수 있을 때만 「열었어요」라고 한다.
            if (v.node instanceof HTMLAudioElement) { v.node.removeAttribute("src"); const p = miniPlayer(v.url, b.title, v.node); media.replaceChildren(p.node); await p.ready; } else media.replaceChildren(v.node);
            shown = true; tell("cd-good", () => t(OPENED_SAY));
          }
        } else {
          const r = await saveReceived(deps, b.title, path, bytes); tell(r.cls && `cd-${r.cls}`, () => t(r.say));
          if (r.saved !== undefined) { acts.querySelector("[data-lk-reveal]")?.remove(); acts.append(revealButton(deps, r.saved)); }
        }
      } finally { bytes.fill(0); }
    } catch (e) {
      if (String((e as Error)?.message) === "audio") { drop(); tell("cd-bad", () => t("이 컴퓨터에서 이 소리를 재생하지 못했어요. 저장한 뒤 다른 앱에서 들어 주세요.")); }
      else tell("cd-bad", () => problem(deps, e));
    }
    busy = false; acts.querySelectorAll("button").forEach(x => { x.disabled = false; });
    // 이미 열려 있으면 「열기」는 감추고 「저장」이 주 단추가 된다.
    const open = acts.querySelector<HTMLElement>("[data-pb-open]"), save = acts.querySelector<HTMLElement>("[data-pb-save]");
    if (open && save) { open.hidden = shown; save.classList.toggle("ghost", !shown); }
  };
  const ready = async () => {
    const { path, kind, left } = await info, here = openableHere(path, kind === "music" ? "audio/wav" : "");
    acts.innerHTML = (here ? `<button type="button" data-pb-open>${copyHtml("열기")}</button>` : "") + `<button type="button" data-pb-save${here ? ' class="ghost"' : ""}>${copyHtml("저장")}</button>`;
    acts.querySelector<HTMLElement>("[data-pb-open]")?.addEventListener("click", () => void use("open"));
    acts.querySelector<HTMLElement>("[data-pb-save]")!.addEventListener("click", () => void use("save"));
    onReady?.(left);
    if (here) tell("", () => ""); else tell("", () => t("저장한 뒤 다른 앱에서 열어 주세요."));
  };
  /** 창의 「이제 파일을 받아요 · 이어서 받아요」는 거절된 동안 감춘다(아래 안내와 어긋난다). */
  const around = (off: boolean) => host.closest(".cd-box")?.querySelectorAll<HTMLElement>("[data-pb-head], [data-pb-later]").forEach(x => { x.hidden = off; });
  /** 판매자 쪽이 내주지 않겠다고 했다: 이유 · 환불은 누가 · 같은 결제로 다시 요청. */
  const refused = (code: string) => {
    around(true);
    const why = refusalReason(code);
    line.className = "pb-say cd-bad"; line.innerHTML = [DOOR_REFUSED_TEXT, ...(why ? [why] : []), REFUND_BY_SELLER_TEXT].map(x => copyHtml(x)).join("<br>");
    acts.innerHTML = `<button type="button" class="ghost" data-pb-again>${copyHtml("파일 다시 요청하기")}</button>`;
    acts.querySelector<HTMLElement>("[data-pb-again]")!.onclick = () => void wait(true);
    host.querySelector<HTMLDetailsElement>(".lk-b-more")!.open = true;   // 판매자에게 알려 줄 거래 번호
  };
  const wait = async (again = false) => {
    around(false); acts.innerHTML = ""; tell("", () => t(BUYER_STAGE_TEXT.sending));
    try { await api.receive(b, s => { if (host.isConnected && s.stage !== "refused") tell("", () => stageText(s)); }, again); received(true); await ready(); }
    catch (e) {
      const no = await api.refusal(b).catch(() => null);
      if (no && String((e as Error)?.message) === DOOR_REFUSED_TEXT) { refused(no); return; }
      const m = String((e as Error)?.message ?? e);
      // 기다리다 시간이 된 것은 실패가 아니다 — 같은 주문으로 이어진다.
      if (/deliver-(timeout|aborted)/.test(m)) tell("", () => t("아직 판매자 컴퓨터의 답이 없어요. 결제는 그대로 있어요.")); else tell("cd-bad", () => problem(deps, e));
      acts.innerHTML = `<button type="button" class="ghost" data-pb-again>${copyHtml("다시 확인")}</button>`;
      acts.querySelector<HTMLElement>("[data-pb-again]")!.onclick = () => void wait();
    }
  };
  void info.catch(() => {});
  const go = b.hasKey ? ready().catch(e => tell("cd-bad", () => problem(deps, e))) : b.refused ? Promise.resolve(refused(b.refused)) : start ? wait() : Promise.resolve();
  return { drop, done: go };
}

/** 지금 판을 확인한 상품 정보. 못 읽으면 던진다. */
async function productInfo(productId: string, deps: BuyUiDeps): Promise<ProductInfo> {
  const r = await deps.invoke<{ status?: number; doc?: unknown }>("product_announce_doc", { productId });
  const v = Number(r?.status) === 200 ? readSongProduct(r.doc, productId) : null;
  if (!v) throw new Error(t(Number(r?.status) === 404 ? "판매가 끝난 상품이에요." : "지금은 상품 정보를 읽지 못했어요. 조금 뒤 다시 해 주세요."));
  return productInfoOf(v, lang);
}
const fillProduct = (host: HTMLElement, info: ProductInfo, productId: string, deps: BuyUiDeps) =>
  void fillLook(host, (what, i) => { const at = what === "image" ? info.images[i]?.index : 0; return at === undefined ? Promise.resolve(null) : publicUrl(deps.invoke, productId, what, at); });
/** 넓은 화면의 순위 옆 칸 — 고른 상품을 창 없이 그 자리에서 본다. 사는 것은 같은 확인 창에서만. */
export async function paintSide(host: HTMLElement, productId: string, deps: BuyUiDeps) {
  if (host.dataset.at === productId) return;
  hush(); host.dataset.at = productId; host.innerHTML = say("meta", copyHtml("상품 정보를 확인하는 중…"));
  try {
    const info = await productInfo(productId, deps);
    if (host.dataset.at !== productId) return;
    host.innerHTML = lookHtml(lookOf(info), `<div class="cd-acts"><button type="button" class="cd-go" data-pb-buy>${copyHtml("구매하기")}</button></div>`);
    const b = host.querySelector<HTMLElement>("[data-pb-buy]")!; b.onclick = () => void openProduct(productId, deps, { step: "buy", back: b });
    fillProduct(host, info, productId, deps);
  } catch (e) { if (host.dataset.at === productId) { delete host.dataset.at; host.innerHTML = say("meta", esc(problem(deps, e))); } }
}

/* ── 자세히 보기 → 구매 확인 → 받기 (창 하나) ─────────────────────────── */
export type OpenOptions = { step: "look" | "buy"; back?: HTMLElement | null; onBought?: () => void };
export async function openProduct(productId: string, deps: BuyUiDeps, o: OpenOptions) {
  const api = theBuyer(deps.invoke);
  hush();
  const dlg = openConfirm({ title: t(o.step === "buy" ? "구매 전에 확인해 주세요" : "상품 자세히 보기"), back: o.back ?? null, onClose: () => { got?.drop(); if (quoted) void api.cancel(); } });
  let got: ReturnType<typeof fileRow> | null = null, quoted = false;
  const acts = (inner: string) => `<div class="cd-acts">${inner}</div>`;
  const shut = `<button type="button" class="ghost" data-pb-stop>${copyHtml("닫기")}</button>`;
  const x = `<button type="button" class="ghost cd-x" data-pb-stop aria-label="${esc(t("닫기"))}"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>`;
  const wire = () => { dlg.box.querySelectorAll<HTMLElement>("[data-pb-stop]").forEach(b => { b.onclick = () => dlg.close(); }); };
  const draw = (html: string) => { if (!dlg.open) return false; dlg.box.innerHTML = html; dlg.box.scrollTop = 0; wire(); return true; };
  const waiting = (text: string) => draw(say("meta", copyHtml(text)) + acts(shut));
  const fail = (e: unknown) => draw(say("cd-bad", esc(problem(deps, e))) + acts(shut));

  const look = async () => {
    waiting("상품 정보를 확인하는 중…");
    try {
      const info = await productInfo(productId, deps);
      if (!draw(lookHtml(lookOf(info), acts(`<button type="button" class="cd-go" data-pb-buy>${copyHtml("구매하기")}</button>${shut}`)) + x)) return;
      dlg.box.querySelector<HTMLElement>("[data-pb-buy]")!.onclick = () => void confirm();
      fillProduct(dlg.box, info, productId, deps);
    } catch (e) { fail(e); }
  };
  const again = (left: number | null) => (left ? tf("{0}일 안에 장터의 「산 파일」에서 다시 저장할 수 있어요.", left) : t("장터의 「산 파일」에서 다시 저장할 수 있어요."));
  const bought = (b: Bought, fresh: boolean) => {
    if (b.unsure) { unsure(b); return; }
    if (fresh) (o.onBought ?? deps.onBought)?.();
    if (!draw(say(fresh ? "cd-good" : "meta", `<span data-pb-head>${copyHtml(fresh ? "보냈어요. 이제 파일을 받아요." : "이미 샀어요. 다시 결제하지 않아요.")}</span>`) + `<div class="pb-gotbox" data-pb-row></div>` +
      `<p data-pb-later>${copyHtml("창을 닫아도 장터의 「산 파일」에서 이어서 받아요.")}</p>` + acts((deps.goBought ? `<button type="button" class="ghost" data-pb-list>${copyHtml("산 파일 보기")}</button>` : "") + shut))) return;
    dlg.box.querySelector<HTMLElement>("[data-pb-list]")?.addEventListener("click", () => { dlg.close(); deps.goBought!(); });
    got = fileRow(dlg.box.querySelector<HTMLElement>("[data-pb-row]")!, b, deps, true, left => {
      if (!dlg.open) return;
      const h = dlg.box.querySelector<HTMLElement>("[data-pb-head]"); if (h && fresh) setCopyText(h, () => t("결제하고 파일을 받았어요."));
      setCopyText(dlg.box.querySelector<HTMLElement>("[data-pb-later]")!, () => again(left));
    });
  };
  const unsure = (b: Bought | null) => {
    if (!draw(`<div data-pb-unsure></div>${shut}`)) return;
    unsureRow(dlg.box.querySelector<HTMLElement>("[data-pb-unsure]")!, b, productId, deps, r => bought(r, true), on => dlg.busy(on));
    dlg.box.querySelector<HTMLElement>("[data-pb-unsure] .cd-acts")!.append(dlg.box.querySelector<HTMLElement>("[data-pb-stop]")!);
  };
  const confirm = async (note = ""): Promise<void> => {
    if (!(await deps.ensureUnlocked(t("값을 보내려면 지갑을 열어야 합니다.")))) { if (o.step === "buy") dlg.close(); return; }
    waiting("값과 파일을 확인하고 거래를 만드는 중…");
    let q: Quote;
    try {
      const s = await api.status(productId);
      if (!dlg.open) return;
      if (s.state === "bought") { bought(s.item, false); return; }
      if (s.state === "unsure") { unsure(s.item); return; }
      q = await api.quote(productId); quoted = true;
    } catch (e) { fail(e); return; }
    if (!dlg.open) { void api.cancel(); return; }
    draw(`<div class="lm-confirm"><p class="cd-kicker">${copyHtml("구매 전에 확인해 주세요")}</p><h3 translate="no">${esc(q.title)}</h3>` +
      `<p class="cd-code">${copyHtml(KIND_LABEL[q.kind])} · ${esc(q.ext)} · ${esc(sizeText(q.bytes))}</p><dl class="cd-rows">` +
      row(W.price, esc(rvn(q.priceAtoms))) + (q.feeAtoms !== "0" ? row(W.feeIn, esc(rvn(q.feeAtoms)), "pb-part") : "") +
      row(W.net, esc(rvn(q.netAtoms))) + row(W.total, esc(rvn(q.totalAtoms)), "cd-total") + (q.balanceAtoms ? row(W.balance, esc(rvn(q.balanceAtoms)), "pb-part") : "") +
      row("판매자", `<span translate="no">${esc(short(q.prepared.view.sellerAddress))}</span>`) +
      (q.days ? row("다시 받기", esc(tf("{0}일", q.days))) : "") + `</dl>` +
      `<p class="pb-live" data-live="${q.live}">${copyHtml(DOOR_TEXT[q.live])}</p>` +
      (q.live === "off" || q.live === "manual" ? `<p class="cd-warn" data-pb-wait>${copyHtml("돈은 지금 나가고, 파일은 판매자가 보내야 열려요.")} ${copyHtml(REFUND_BY_SELLER_TEXT)}</p>` : "") +
      `<p class="cd-warn">${copyHtml(W.warn)}</p>` +
      `<label class="cd-check"><input type="checkbox" data-pb-agree /> <span>${copyHtml(W.agree)}</span></label>` +
      `<p class="cd-need" data-pb-need>${copyHtml(W.need)}</p>` +
      acts(`<button type="button" class="cd-go" data-pb-go disabled>${esc(tf("{0} 보내고 구매", rvn(q.totalAtoms)))}</button><button type="button" class="ghost" data-pb-stop>${copyHtml("그만두기")}</button>`) +
      `<p data-pb-line role="status"${note ? ' class="cd-bad"' : ""}>${esc(note)}</p></div>`);
    const go = dlg.box.querySelector<HTMLButtonElement>("[data-pb-go]")!, stop = dlg.box.querySelector<HTMLButtonElement>("[data-pb-stop]")!, agree = dlg.box.querySelector<HTMLInputElement>("[data-pb-agree]")!, line = dlg.box.querySelector<HTMLElement>("[data-pb-line]")!;
    agree.focus({ preventScroll: true });
    wireAgree(agree, go, dlg.box.querySelector<HTMLElement>("[data-pb-need]")!);
    go.onclick = async () => {
      if (!agree.checked || go.disabled) return;
      const hold = (on: boolean) => { go.disabled = stop.disabled = agree.disabled = on; dlg.busy(on); };
      hold(true); line.className = ""; line.textContent = "";
      try {
        if (!(await deps.ensureUnlocked(t("값을 보내려면 지갑을 열어야 합니다.")))) { hold(false); line.textContent = ""; return; }
        const b = await api.pay(q, s => setCopyText(line, () => t(s === "file" ? "파일을 먼저 받아 확인하는 중… 아직 돈은 나가지 않았어요." : "보내는 중…"))); quoted = false;
        dlg.busy(false); bought(b, true);
      } catch (e) {
        hold(false); quoted = false;
        const s = await api.status(productId).catch(() => ({ state: "unsure" as const, item: null }));
        if (s.state === "bought") { bought(s.item, true); return; }
        if (s.state === "unsure") { unsure(s.item); return; }
        // 돈이 나가지 않은 것이 확인됐다. 다시 사려면 값부터 다시 본다(준비한 거래는 한 번만 쓴다).
        const m = problem(deps, e);
        if (/확인 시간이 지났어요|네트워크 수수료가 바뀌었어요/.test(String((e as Error)?.message ?? e))) { await confirm(m); return; }
        fail(e);
      }
    };
  };
  await (o.step === "buy" ? confirm() : look());
  return dlg as ConfirmDialog;
}

/* ── 「산 파일」 칸 ─────────────────────────────────────────────────── */
const PAGE = 30;
export async function paintBought(list: HTMLUListElement, deps: BuyUiDeps, active = () => true): Promise<number> {
  const items = await theBuyer(deps.invoke).list();
  if (!active()) return 0;
  list.innerHTML = "";
  // 기록은 몇 건이든 남아 있고 화면만 나눠 보인다.
  const more = (from: number) => {
    const part = items.slice(from, from + PAGE);
    part.forEach(b => {
      const li = document.createElement("li"); li.className = "card pb-got"; li.dataset.pbGot = String(items.indexOf(b)); list.append(li);
      const draw = (x: Bought) => { if (x.unsure) unsureRow(li, x, x.productId, deps, r => { deps.onBought?.(); draw(r); }); else { fileRow(li, x, deps, true, undefined, true); watchCovers(li, deps.invoke); } };
      draw(b);
    });
    if (from + PAGE >= items.length) return;
    const li = document.createElement("li"); li.className = "pb-more"; li.innerHTML = `<button type="button" class="ghost" data-pb-more>${copyHtml("더 보기")}</button>`;
    li.firstElementChild!.addEventListener("click", () => { li.remove(); more(from + PAGE); }); list.append(li);
  };
  more(0);
  return items.length;
}
/** 앱이 켜진 뒤 한 번: 값은 냈는데 아직 못 받은 것을 이어 받는다. 산 것이 없으면 파일 하나만 읽고 끝난다. */
export const resumeBuys = (invoke: Invoke): Promise<number> => theBuyer(invoke).resume();
