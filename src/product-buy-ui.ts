/*
 * 장터 상품(노래·책·파일) 화면 — 자세히 보기 · 구매 확인 창 · 「산 파일」(2026-12-17). 흐름·규칙은 product-buy.ts(지갑 core), 돈 길은 Rust product_buy.rs.
 * 창은 맞교환과 같은 confirm-dialog 하나, 받은 파일 줄·열기·저장은 열람권 화면(lock-ui.ts)과 같은 부품을 쓴다. 이 파일은 상품을 누를 때만 내려받는다.
 */
import { copyHtml, lang, setCopyText, t, tf } from "./i18n";
import { KIND_LABEL } from "./kind-art";
import { fillLook, lookHtml, lookOf, rvn, short } from "./product-look";
import { openConfirm, type ConfirmDialog } from "./confirm-dialog";
import { OPENED_SAY, openableHere, receivedView, saveReceived, sizeText } from "./lock-ui";
import { productInfoOf } from "../core/market/product-info";
import { BUYER_STAGE_TEXT, type BuyerState } from "../core/creator/auto-deliver-nostr";
import { DOOR_TEXT } from "../core/creator/door-buyer";
import { readSongProduct } from "../core/creator/product-receive";
import { safeReceivedFile } from "../core/creator/product-file";
import { productBuyer, type Bought, type Invoke, type ProductBuyer, type Quote } from "./product-buy";

export type BuyUiDeps = {
  invoke: Invoke; ensureUnlocked: (why: string) => Promise<boolean>; errText: (e: unknown) => string;
  pickSave: (name: string, ext: string) => Promise<string | null>;
  /** 「산 파일」 칸으로 가기. */ goBought?: () => void;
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

/* ── 받은 파일 한 줄(창 안 · 「산 파일」 칸) ─────────────────────────── */
/** 공용 문구 가운데 산 사람에게 어려운 말(「열쇠」)이 든 것만 쉬운 말로 — 뜻은 그대로. 나머지는 원래 문구. */
const PLAIN: Record<string, string> = {
  "이 기기에 열쇠를 보관할 수 없어 결제를 멈췄어요. 돈은 나가지 않았어요. 지갑을 다시 연 뒤 해 주세요.": "이 컴퓨터에 구매 기록을 남기지 못해서 결제를 멈췄어요. 돈은 나가지 않았어요. 앱 잠금을 푼 뒤 다시 해 주세요.",
  "판매자가 아직 열쇠를 보내지 않았어요.": "판매자 컴퓨터가 아직 답하지 않았어요.",
  "받은 열쇠 글이 이 구매와 맞지 않아요. 판매자에게 다시 받아 주세요.": "받은 답이 이 구매와 맞지 않아요. 판매자에게 거래 번호를 알려 주세요.",
  "판매자가 보낸 열쇠가 이 곡과 맞지 않아요.": "판매자가 보낸 답이 이 파일과 맞지 않아요. 판매자에게 거래 번호를 알려 주세요.",
  "다른 상품의 열쇠예요.": "다른 상품의 답이 왔어요. 판매자에게 거래 번호를 알려 주세요.",
  "판매자 창구가 이 결제로는 열쇠를 줄 수 없대요": "판매자 컴퓨터가 이 결제로는 파일을 내줄 수 없대요. 판매자에게 거래 번호를 알려 주세요.",
};
const plain = (k: string) => PLAIN[k] ?? k;
const problem = (deps: BuyUiDeps, e: unknown) => { const m = String((e as Error)?.message ?? e); return PLAIN[m] ? t(PLAIN[m]) : deps.errText(m); };
const stageText = (s: BuyerState) => (s.stage === "confirming" && s.need ? tf("결제 확인 중 · {0}/{1}", Math.min(s.conf ?? 0, s.need), s.need) : t(plain(BUYER_STAGE_TEXT[s.stage])));
/** 열쇠를 기다리고, 오면 열기·저장을 보인다. start = 바로 기다리기 시작. */
export function fileRow(host: HTMLElement, b: Bought, deps: BuyUiDeps, start: boolean, onReady?: () => void) {
  const api = theBuyer(deps.invoke);
  host.innerHTML = `<ul class="lk-files"><li><span class="lk-b-name"><b translate="no">${esc(b.title)}</b><small data-pb-meta></small></span><span class="lk-b-acts" data-pb-acts></span></li></ul>` +
    `<p class="pb-say" data-pb-say role="status"></p><div class="lk-media" data-pb-media></div>` +
    `<details class="lk-b-more"><summary>${copyHtml("자세히")}</summary><p><span>${copyHtml("거래 번호")}</span> <code translate="no">${esc(b.txid)}</code></p></details>`;
  const q = <T extends HTMLElement>(s: string) => host.querySelector<T>(s)!;
  const acts = q("[data-pb-acts]"), line = q("[data-pb-say]"), media = q("[data-pb-media]"), meta = q("[data-pb-meta]");
  const tell = (cls: string, text: () => string) => { line.className = `pb-say ${cls}`; setCopyText(line, text); };
  let url = "", busy = false;
  const drop = () => { if (url) URL.revokeObjectURL(url); url = ""; media.replaceChildren(); };
  const info = api.product(b.productId).then(async v => {
    const f = v.holder.lock.files[0], w = await api.window(b).catch(() => null);
    meta.textContent = [(/\.([a-z0-9]{1,5})$/i.exec(f.path)?.[1] ?? "bin").toUpperCase(), sizeText(f.plainSize), w?.status === "open" ? tf("{0}일 남음", Math.max(1, Math.ceil((w.until - Date.now()) / 86_400_000))) : ""].filter(Boolean).join(" · ");
    return { path: f.path, kind: v.doc.kind };
  });
  const use = async (what: "open" | "save") => {
    if (busy) return; busy = true; drop(); tell("", () => t("파일을 받아 원본과 같은지 확인하고 있어요…"));
    acts.querySelectorAll("button").forEach(x => { x.disabled = true; });
    try {
      const { bytes, path, kind } = await api.open(b);
      try {
        const mime = kind === "music" ? (safeReceivedFile(path, bytes).mime.startsWith("audio/") ? safeReceivedFile(path, bytes).mime : "audio/wav") : "";
        if (what === "open") {
          const v = receivedView(path, bytes, mime, b.title);
          if (!v) tell("cd-bad", () => t("파일 이름과 실제 내용이 달라서 열지 않았어요."));
          else { url = v.url; media.replaceChildren(v.node); tell("cd-good", () => t(OPENED_SAY)); }
        } else { const r = await saveReceived(deps, b.title, path, bytes); tell(r.cls && `cd-${r.cls}`, () => t(r.say)); }
      } finally { bytes.fill(0); }
    } catch (e) { tell("cd-bad", () => problem(deps, e)); }
    busy = false; acts.querySelectorAll("button").forEach(x => { x.disabled = false; });
  };
  const ready = async () => {
    const { path, kind } = await info, here = openableHere(path, kind === "music" ? "audio/wav" : "");
    acts.innerHTML = (here ? `<button type="button" data-pb-open>${copyHtml("열기")}</button>` : "") + `<button type="button" data-pb-save${here ? ' class="ghost"' : ""}>${copyHtml("저장")}</button>`;
    acts.querySelector<HTMLElement>("[data-pb-open]")?.addEventListener("click", () => void use("open"));
    acts.querySelector<HTMLElement>("[data-pb-save]")!.addEventListener("click", () => void use("save"));
    onReady?.();
    if (here) tell("", () => ""); else tell("", () => t("저장한 뒤 다른 앱에서 열어 주세요."));
  };
  const wait = async () => {
    acts.innerHTML = ""; tell("", () => t(BUYER_STAGE_TEXT.sending));
    try { await api.receive(b, s => { if (host.isConnected) tell("", () => stageText(s)); }); await ready(); }
    catch (e) {
      const m = String((e as Error)?.message ?? e);
      // 기다리다 시간이 된 것은 실패가 아니다 — 같은 주문으로 이어진다.
      if (/deliver-(timeout|aborted)/.test(m)) tell("", () => t("아직 판매자 컴퓨터의 답이 없어요. 결제는 그대로 있어요.")); else tell("cd-bad", () => problem(deps, e));
      acts.innerHTML = `<button type="button" class="ghost" data-pb-again>${copyHtml("다시 확인")}</button>`;
      acts.querySelector<HTMLElement>("[data-pb-again]")!.onclick = () => void wait();
    }
  };
  void info.catch(() => {});
  const go = b.hasKey ? ready().catch(e => tell("cd-bad", () => problem(deps, e))) : start ? wait() : Promise.resolve();
  return { drop, done: go };
}

/* ── 자세히 보기 → 구매 확인 → 받기 (창 하나) ─────────────────────────── */
export type OpenOptions = { step: "look" | "buy"; back?: HTMLElement | null; onBought?: () => void };
export async function openProduct(productId: string, deps: BuyUiDeps, o: OpenOptions) {
  const api = theBuyer(deps.invoke);
  const dlg = openConfirm({ title: t(o.step === "buy" ? "구매 전에 확인해 주세요" : "상품 자세히 보기"), back: o.back ?? null, onClose: () => { row?.drop(); if (quoted) void api.cancel(); } });
  let row: ReturnType<typeof fileRow> | null = null, quoted = false;
  const acts = (inner: string) => `<div class="cd-acts">${inner}</div>`;
  const shut = `<button type="button" class="ghost" data-pb-stop>${copyHtml("닫기")}</button>`;
  const wire = () => { dlg.box.querySelectorAll<HTMLElement>("[data-pb-stop]").forEach(b => { b.onclick = () => dlg.close(); }); };
  const draw = (html: string) => { if (!dlg.open) return false; dlg.box.innerHTML = html; dlg.box.scrollTop = 0; wire(); return true; };
  const waiting = (text: string) => draw(say("meta", copyHtml(text)) + acts(shut));
  const fail = (e: unknown) => draw(say("cd-bad", esc(problem(deps, e))) + acts(shut));

  const look = async () => {
    waiting("상품 정보를 확인하는 중…");
    try {
      const r = await deps.invoke<{ status?: number; doc?: unknown }>("product_announce_doc", { productId });
      const v = Number(r?.status) === 200 ? readSongProduct(r.doc, productId) : null;
      if (!v) throw new Error(t(Number(r?.status) === 404 ? "판매가 끝난 상품이에요." : "지금은 상품 정보를 읽지 못했어요. 조금 뒤 다시 해 주세요."));
      const info = productInfoOf(v, lang);
      if (!draw(lookHtml(lookOf(info), acts(`<button type="button" class="cd-go" data-pb-buy>${copyHtml("구매")}</button>${shut}`)))) return;
      dlg.box.querySelector<HTMLElement>("[data-pb-buy]")!.onclick = () => void confirm();
      void fillLook(dlg.box, (what, i) => { const at = what === "image" ? info.images[i]?.index : 0; return at === undefined ? Promise.resolve(null) : publicUrl(deps.invoke, productId, what, at); });
    } catch (e) { fail(e); }
  };
  const bought = (b: Bought, fresh: boolean) => {
    if (!draw(say(fresh ? "cd-good" : "meta", `<span data-pb-head>${copyHtml(fresh ? "보냈어요. 이제 파일을 받아요." : "이미 샀어요. 다시 결제하지 않아요.")}</span>`) + `<div data-pb-row></div>` +
      (fresh ? `<p data-pb-later>${copyHtml("창을 닫아도 장터의 「산 파일」에서 이어서 받아요.")}</p>` : "") + acts(shut))) return;
    row = fileRow(dlg.box.querySelector<HTMLElement>("[data-pb-row]")!, b, deps, true, () => { if (!fresh || !dlg.open) return; const h = dlg.box.querySelector<HTMLElement>("[data-pb-head]"); if (h) setCopyText(h, () => t("결제하고 파일을 받았어요.")); setCopyText(dlg.box.querySelector<HTMLElement>("[data-pb-later]")!, () => t("장터의 「산 파일」에서 언제든 다시 열 수 있어요.")); });
  };
  const unsure = () => {
    if (!draw(say("cd-bad", copyHtml("결제가 전해졌는지 아직 확인하지 못했어요. 다시 결제하지 않았어요.")) + `<p>${copyHtml("노드에서 이 거래를 먼저 찾아보고, 없으면 같은 거래만 다시 보내요.")}</p>` +
      acts(`<button type="button" class="cd-go" data-pb-retry>${copyHtml("거래 다시 확인")}</button>${shut}`) + `<p data-pb-line role="status"></p>`)) return;
    const b = dlg.box.querySelector<HTMLButtonElement>("[data-pb-retry]")!, line = dlg.box.querySelector<HTMLElement>("[data-pb-line]")!;
    b.onclick = async () => {
      b.disabled = true; dlg.busy(true); setCopyText(line, () => t("찾는 중…"));
      try { const r = await api.retry(productId); dlg.busy(false); if (r) { o.onBought?.(); bought(r, true); return; } setCopyText(line, () => t("아직 찾지 못했어요. 잠시 뒤 다시 눌러 주세요.")); }
      catch (e) { dlg.busy(false); line.textContent = problem(deps, e); }
      b.disabled = false;
    };
  };
  const confirm = async (note = ""): Promise<void> => {
    if (!(await deps.ensureUnlocked(t("값을 보내려면 지갑을 열어야 합니다.")))) { if (o.step === "buy") dlg.close(); return; }
    waiting("값과 파일을 확인하고 거래를 만드는 중…");
    let q: Quote;
    try {
      const s = await api.status(productId);
      if (!dlg.open) return;
      if (s.state === "bought") { bought(s.item, false); return; }
      if (s.state === "unsure") { unsure(); return; }
      q = await api.quote(productId); quoted = true;
    } catch (e) { fail(e); return; }
    if (!dlg.open) { void api.cancel(); return; }
    const line2 = (label: string, v: string, cls = "") => `<div${cls ? ` class="${cls}"` : ""}><dt>${copyHtml(label)}</dt><dd>${v}</dd></div>`;
    draw(`<div class="lm-confirm"><p class="cd-kicker">${copyHtml("구매 전에 확인해 주세요")}</p><h3 translate="no">${esc(q.title)}</h3>` +
      `<p class="cd-code">${copyHtml(KIND_LABEL[q.kind])} · ${esc(q.ext)} · ${esc(sizeText(q.bytes))}</p><dl class="cd-rows">` +
      line2("상품값", esc(rvn(q.priceAtoms))) + (q.feeAtoms !== "0" ? line2("그중 이용료 1%", esc(rvn(q.feeAtoms)), "pb-part") : "") +
      line2("네트워크 수수료", esc(rvn(q.netAtoms))) + line2("합계", esc(rvn(q.totalAtoms)), "cd-total") + (q.balanceAtoms ? line2("잔액", esc(rvn(q.balanceAtoms)), "pb-part") : "") +
      line2("판매자", `<span translate="no">${esc(short(q.prepared.view.sellerAddress))}</span>`) +
      (q.days ? line2("다시 받기", esc(tf("{0}일", q.days))) : "") + `</dl>` +
      `<p class="pb-live" data-live="${q.live}">${copyHtml(DOOR_TEXT[q.live])}</p>` +
      `<p class="cd-warn">${copyHtml("아직 돈은 나가지 않았어요. 아래 단추를 눌러야 보내요. 보낸 뒤에는 되돌릴 수 없어요.")}</p>` +
      `<label class="cd-check"><input type="checkbox" data-pb-agree /> <span>${copyHtml("레이븐볼트는 거래 당사자가 아닙니다. 물건·자산·대금에 대한 책임은 사고파는 두 사람에게 있습니다.")}</span></label>` +
      acts(`<button type="button" class="cd-go" data-pb-go disabled>${esc(tf("{0} 보내고 구매", rvn(q.totalAtoms)))}</button><button type="button" class="ghost" data-pb-stop>${copyHtml("그만두기")}</button>`) +
      `<p data-pb-line role="status"${note ? ' class="cd-bad"' : ""}>${esc(note)}</p></div>`);
    const go = dlg.box.querySelector<HTMLButtonElement>("[data-pb-go]")!, stop = dlg.box.querySelector<HTMLButtonElement>("[data-pb-stop]")!, agree = dlg.box.querySelector<HTMLInputElement>("[data-pb-agree]")!, line = dlg.box.querySelector<HTMLElement>("[data-pb-line]")!;
    agree.focus({ preventScroll: true });
    agree.onchange = () => { go.disabled = !agree.checked; };
    go.onclick = async () => {
      if (!agree.checked || go.disabled) return;
      const hold = (on: boolean) => { go.disabled = stop.disabled = agree.disabled = on; dlg.busy(on); };
      hold(true); line.className = ""; line.textContent = "";
      try {
        if (!(await deps.ensureUnlocked(t("값을 보내려면 지갑을 열어야 합니다.")))) { hold(false); line.textContent = ""; return; }
        const b = await api.pay(q, s => setCopyText(line, () => t(s === "file" ? "파일을 먼저 받아 확인하는 중… 아직 돈은 나가지 않았어요." : "보내는 중…"))); quoted = false;
        dlg.busy(false); o.onBought?.(); bought(b, true);
      } catch (e) {
        hold(false); quoted = false;
        const s = await api.status(productId).catch(() => ({ state: "unsure" as const }));
        if (s.state === "bought") { bought(s.item, true); return; }
        if (s.state === "unsure") { unsure(); return; }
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
export async function paintBought(list: HTMLUListElement, deps: BuyUiDeps): Promise<number> {
  const items = await theBuyer(deps.invoke).list();
  list.innerHTML = items.map((_, i) => `<li class="card pb-got" data-pb-got="${i}"></li>`).join("");
  items.forEach((b, i) => fileRow(list.querySelector<HTMLElement>(`[data-pb-got="${i}"]`)!, b, deps, true));
  return items.length;
}
/** 앱이 켜진 뒤 한 번: 값은 냈는데 아직 못 받은 것을 이어 받는다. 산 것이 없으면 파일 하나만 읽고 끝난다. */
export const resumeBuys = (invoke: Invoke): Promise<number> => theBuyer(invoke).resume();
