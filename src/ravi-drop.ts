/**
 * 라비에게 그냥 던지기(01-02 대표 「그냥 첨부하거나 입력 던져놔도 알아서 해주지?」).
 * 상품 사진과 한마디 → 공동구매 칸 채우기 · 송장 엑셀/문자/사진 → 주문과 짝 맞추기.
 *
 * 🔴 사진·손님 이름·전화·송장 글은 AI 로 보내지 않는다. 전부 기기 안에서 읽는다(ravi-drop-read.ts · ship-fill.ts · ship-barcode.ts).
 * 🔴 올리기와 송장 넣기는 사람이 단추를 눌러야 한다. 사진도 그때 올라간다.
 * 🔴 헷갈리는 송장은 짐작하지 않고 묻는다. 받는 분을 미리 골라 두지 않는다 — 남의 물건이 간 것처럼 보인다.
 */
import { addDays, draftProblem, emptyDraft, INFO, MAX_PHOTOS, type Draft, type GroupBuy } from "./group-buy";
import { DICT } from "./dict";
import { t } from "./i18n";
import { DROP_COPY } from "./ravi-drop-copy";
import { anyWord, IMAGE, isQuestion, readAnswer, readWords, wantsSell, wantsStop, SHEET, TEXT, type Asked, type Words, carriesPersonal, isChat, moneyTalk, sendsMoney, withoutPhone, wantsEdit, namesCustomer } from "./ravi-drop-read";
import { carrierFor, fillFromGrid, fillFromText, sharedBoxes, trackingIn, type Fill, type FillResult, type WaitOrder } from "./ship-fill";
import { failText, shipAll, rememberCarrier, rememberedCarrier, WHY, type ShipAnswer } from "./ship-preview";
import "./ravi-drop.css";

for (const [source, values] of Object.entries(DROP_COPY)) (["en", "ja", "zh"] as const).forEach((language, i) => { DICT[language][source] ??= values[i]; });
const tf = (s: string, ...v: (string | number)[]) => t(s).replace(/\{(\d)\}/g, (_, i) => String(v[+i] ?? ""));

export type DropShop = { ok: true; courier: boolean; currency: string } | { ok: false; why: "none" | "off" | "read" | "draft" };
type Desk = { orders: { order: string; items: { name?: string; qty?: number }[]; ship: { name: string; phone: string; address?: string }; sent: { number: string } | null }[]; carriers: string[] };
export type RaviDropDeps = {
  invoke: <T = any>(name: string, args?: Record<string, unknown>) => Promise<T>;
  errText: (e: unknown) => string;
  escapeHtml: (s: string) => string;
  /** 내 말풍선(이미 안전하게 만든 HTML). */
  me: (html: string) => void;
  /** 라비 말풍선. 한마디만 읽어 주고, 돌려준 자리에 카드를 붙인다(카드의 손님 이름은 소리 내 읽지 않는다). */
  ai: (text: string) => HTMLElement;
  today: () => string;
  /** 가게를 팔 수 있는 상태로 읽어 둔다. 저장된 가게와 화면이 다르면 read. */
  /** look: 살펴보기만 · fresh: 파일에서 다시 읽는다(올리기 직전) · keep: 화면에 있는 것까지 저장하고 올린다. */
  shop: (mode: "look" | "fresh" | "keep") => Promise<DropShop>;
  book: () => Promise<GroupBuy>;
  /** 지금 모으는 상품 이름. */
  groups: () => string[];
  upload: (file: File) => Promise<string>;
  openShop: () => void; openSeller: () => void; openGroup: () => void; phoneScan: () => void;
  ordersChanged: () => void;
  /** 지갑 단어·열쇠처럼 보이는 글인가. */
  secret: (text: string) => boolean;
  focus: () => void;
  /** 이 말이 보이게 대화를 민다. 창보다 길면 첫 줄부터. */
  reveal: (msg: HTMLElement) => void;
};
type Row = Fill & { out?: boolean };
type Ship = { rows: Row[]; sent: { name: string; what: string; number: string; carrier: string }[]; count: number; orders: WaitOrder[]; carriers: string[]; carrier: string; old: number; cut: number; find: string; open: boolean; fix: boolean; busy: boolean; say: string; lead: string; where: Map<string, string>; to: Map<string, string>; card: HTMLElement };
type Product = { draft: Draft; photos: { file: File; url: string; cid?: string }[]; at: number; asked: Asked | null; auto: { deadline: boolean; pickup: boolean }; courier: boolean; unsure: Set<Asked>; busy: boolean; card: HTMLElement | null };

const MIME: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif", avif: "image/avif", bmp: "image/bmp", gif: "image/gif" };
const svg = (d: string, size = 20) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = { lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>', bag: '<path d="M5 8h14l1 13H4L5 8ZM9 8V6a3 3 0 0 1 6 0v2"/>', plus: '<path d="M12 5v14M5 12h14"/>', truck: '<path d="M2 6h12v11H2zM14 10h4l4 4v3h-8zM6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"/>', cam: '<path d="M3 7h4l2-3h6l2 3h4v13H3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z"/>', pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/>', ok: '<path d="M5 12l5 5 9-10"/>', link: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>', sheet: '<path d="M5 3h10l4 4v14H5zM5 10h14M5 15h14M11 10v11"/>' };
const ASK: Record<Asked, string> = { name: "상품 이름이 무엇인가요?", price: "한 개에 얼마인가요?", max: "모두 몇 개를 파나요?", ship: "택배비는 얼마인가요?", deadline: "언제까지 주문을 받나요?", pickup: "손님은 언제 받나요?" };
const last4 = (o: WaitOrder) => (o.phone || "").replace(/\D/g, "").slice(-4);
const things = (o: WaitOrder) => (o.items || []).map((i) => `${i.name || ""} × ${i.qty ?? 1}`).join(", ");
const shown = (n: string) => n.length === 12 || n.length === 13 ? n.replace(/^(\d{4})(\d{4})(\d+)$/, "$1-$2-$3") : n;

/** 사진을 JPEG 로 줄인다 — 아이폰 사진(HEIC)·아주 큰 사진도 받고, 찍은 곳 정보는 빠진다. */
async function shrink(file: File): Promise<File> {
  const img = await createImageBitmap(file);
  try {
    const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
    const g = c.getContext("2d")!; g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    const b = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.86));
    if (!b?.size) throw new Error("empty");
    return new File([b], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg" });
  } finally { img.close(); }
}

export function mountRaviDrop(d: RaviDropDeps) {
  const esc = d.escapeHtml, T = (s: string) => esc(t(s)), F = (s: string, ...a: (string | number)[]) => esc(tf(s, ...a));
  const btn = (act: string, label: string, cls = "", icon = "", v = "") => `<button type="button" class="rd-b ${cls}" data-rd="${act}"${v ? ` data-v="${esc(v)}"` : ""}>${icon ? svg(icon) : ""}<span>${label}</span></button>`;
  const safe = (s: string) => `<p class="rd-safe">${svg(I.lock, 18)}<span>${T(s)}</span></p>`;
  let product: Product | null = null, ship: Ship | null = null, held: Product["photos"] = [], asking: HTMLElement | null = null, line: Promise<unknown> = Promise.resolve();

  /** 라비 말풍선 하나에 카드를 붙인다. */
  function card(text: string, html: string): HTMLElement {
    const host = d.ai(text), el = document.createElement("div");
    el.className = "rd"; el.setAttribute("translate", "no"); el.innerHTML = html; host.append(el);
    look(el); return el;
  }
  /** 방금 한 말을 보이게 민다. */
  const look = (el: HTMLElement) => { const m = el.closest<HTMLElement>(".msg"); if (m) d.reveal(m); };
  const tell = (text: string) => look(d.ai(text));
  /** 이미 한 말을 지금 형편에 맞게 바꾼다 — 다 맞췄는데 「나머지는 골라 주세요」가 남지 않게. 옛말을 읽는 스피커도 뗀다. */
  const resay = (el: HTMLElement, text: string) => { const m = el.closest(".msg"), at = m?.querySelector(".msgtxt > span"); if (at && at.textContent !== text) { at.textContent = text; m!.querySelector(".ravi-say")?.remove(); } };
  const retire = (el: HTMLElement | null | undefined) => { if (el) { el.setAttribute("inert", ""); el.classList.add("rd-old"); } };
  const inTurn = <R>(run: () => Promise<R>): Promise<R> => { const p = line.then(run, run); line = p.catch(() => {}); return p; };

  // ── 상품 ──────────────────────────────────────────────────────────
  const money = (v: string, cur: string) => { const n = Number(v).toLocaleString("en-US", { maximumFractionDigits: 8 }); return cur === "KRW" ? tf("{0}원", n) : `${n} ${cur}`; };
  const day = (s: string) => new Intl.DateTimeFormat(document.documentElement.lang || "ko", { month: "long", day: "numeric", weekday: "long", timeZone: "UTC" }).format(Date.parse(s + "T00:00:00Z"));
  /** 라비가 지어 넣은 택배비 말은 가게 주인이 쓰는 언어로 — 손님에게 그대로 보인다. */
  const shipWord = (v: string) => v === "가격에 포함" || v === "받을 때 내요(착불)" ? t(v) : v.startsWith("받을 때 ") ? tf("받을 때 {0}", v.slice(5)) : v;
  function merge(p: Product, w: Words, withName: boolean): void {
    const x = p.draft;
    if (withName && w.name) x.name = w.name;
    if (w.price) { x.price = w.price; if (w.currency) x.currency = w.currency; }
    if (w.max) x.max = w.max;
    if (w.min) x.min = w.min;
    for (const [k, v] of Object.entries(w.info)) if (v) x.info[k as keyof Draft["info"]] = k === "ship" ? shipWord(v) : v;
    if (w.deadline) { x.deadline = w.deadline; p.auto.deadline = false; p.unsure.delete("deadline"); if (p.auto.pickup) x.pickup = addDays(w.deadline, 3); }
    if (w.pickup) { x.pickup = w.pickup; p.auto.pickup = false; p.unsure.delete("pickup"); }
    for (const k of w.unsure || []) p.unsure.add(k);
  }
  const rowsHtml = (p: Product) => {
    const x = p.draft, row = (k: string, v: string) => `<div class="rd-kv"><span>${T(k)}</span><b>${esc(v)}</b></div>`;
    return (x.max ? row("판매 수량", tf("{0}개", Number(x.max).toLocaleString("en-US"))) : "") + (Number(x.min) > 1 ? row("모여야 하는 수", tf("{0}개", x.min)) : "")
      + (x.info.ship ? row("택배비", x.info.ship) : "") + (p.auto.deadline ? "" : row("주문 마감일", day(x.deadline))) + (p.auto.pickup ? "" : row("손님이 받는 날", day(x.pickup)))
      + INFO.filter(([k]) => k !== "ship" && x.info[k].trim()).map(([k, label]) => row(label, x.info[k])).join("");
  };
  const gap = (p: Product): Asked | null => !p.draft.name.trim() ? "name" : !p.draft.price ? "price" : !p.draft.max ? "max" : p.unsure.has("deadline") ? "deadline" : p.courier && !p.draft.info.ship.trim() ? "ship" : p.unsure.has("pickup") ? "pickup" : null;

  async function begin(photos: Product["photos"], words: Words): Promise<void> {
    const s = await d.shop("look");
    if (!s.ok) {
      held = photos;
      const el = card(t(s.why === "off" ? "상품을 팔려면 먼저 판매 기능을 켜 주세요." : s.why === "none" ? "먼저 가게 이름을 정해 주세요. 그다음에 다시 주시면 바로 올릴게요." : "저장된 가게 정보를 읽지 못했어요. 가게 화면을 한 번 연 뒤 다시 해 주세요."), `<div class="rd-list">${btn(s.why === "off" ? "seller" : "shop", T(s.why === "off" ? "설정 열기" : "가게 정보 열기"), "", I.bag)}</div>`);
      el.onclick = (e) => { const a = act(e); if (a) (a.dataset.rd === "seller" ? d.openSeller : d.openShop)(); };
      return;
    }
    if (!product?.busy) retire(product?.card); held = [];
    product = { draft: emptyDraft(d.today(), s.currency), photos: photos.slice(0, MAX_PHOTOS), at: Date.now(), asked: null, auto: { deadline: true, pickup: true }, courier: s.courier, unsure: new Set(), busy: false, card: null };
    merge(product, words, true);
    await step(anyWord(words) ? "채웠어요. 하나만 알려 주세요." : "어떤 상품인지 적어 주세요.");
  }
  /** 모자란 것이 있으면 하나만 묻고, 없으면 손님에게 보일 모양을 보여 준다. */
  async function step(lead = ""): Promise<void> {
    const p = product!, x = p.draft; p.at = Date.now();
    retire(p.card); p.asked = gap(p);
    const top = `<div class="rd-top">${p.photos[0] ? `<img src="${p.photos[0].url}" alt="" />` : ""}<div><b class="rd-t">${x.name ? esc(x.name) : T("새 상품")}</b><span>${p.photos.length ? F("사진 {0}장", p.photos.length) : T("사진 없음")}</span></div></div>`;
    if (p.asked) {
      const known = !!(x.name || x.price || x.max), k = p.asked;
      const quick = k === "ship" ? btn("word", T("가격에 포함"), "", "", "가격에 포함") + btn("write", T("직접 적기")) : k === "deadline" ? [3, 7].map((n) => btn("day", F("{0}일 뒤", n), "", "", String(n))).join("") : "";
      p.card = card(t(lead || "하나만 더 알려 주세요."), !known ? `<p class="rd-hint">${esc(tf("예: 꿀사과 5kg {0} 20상자 금요일까지", p.draft.currency === "KRW" ? t("{0}원").replace("{0}", "29,000") : `20 ${p.draft.currency}`))}</p>${p.photos.length ? safe("사진은 AI로 보내지 않아요") : ""}`
        : `<div class="rd-card">${top}${x.price ? `<div class="rd-kv"><span>${T("가격")}</span><b>${esc(money(x.price, x.currency))}</b></div>` : ""}${rowsHtml(p)}<div class="rd-q"><b>${T(ASK[k])}</b>${quick ? `<div class="rd-r">${quick}</div>` : `<span>${T("아래 칸에 적어 주세요.")}</span>`}</div></div>${p.photos.length ? safe("사진은 AI로 보내지 않아요") : ""}`);
      wire(p); return;
    }
    if (lead !== "고쳤어요." && lead !== "사진을 더했어요.") lead = "";
    const auto = [p.auto.deadline ? t("주문 마감일") : "", p.auto.pickup ? t("손님이 받는 날") : ""].filter(Boolean);
    p.card = card(`${lead ? `${t(lead)} ` : ""}${t(lead ? "손님에게는 이렇게 보여요." : "다 됐어요. 손님에게는 이렇게 보여요.")}`, `<div class="rd-card">${p.photos[0] ? `<div class="rd-wide"><img src="${p.photos[0].url}" alt="" />${p.photos.length > 1 ? `<span>${F("사진 {0}장", p.photos.length)}</span>` : ""}</div>` : ""}<b class="rd-t">${esc(x.name)}</b><div class="rd-sum"><b class="rd-price">${esc(money(x.price, x.currency))}</b><span data-rd-rate></span></div>
      ${rowsHtml(p)}${auto.length ? `${p.auto.deadline ? `<div class="rd-kv"><span>${T("주문 마감일")}</span><b>${esc(day(x.deadline))}</b></div>` : ""}${p.auto.pickup ? `<div class="rd-kv"><span>${T("손님이 받는 날")}</span><b>${esc(day(x.pickup))}</b></div>` : ""}<p class="rd-warn">${F("{0}은 제가 넣었어요. 맞는지 봐 주세요.", auto.join(" · "))}</p>` : ""}
      ${x.info.origin && x.info.expiry ? "" : `<p class="rd-hint">${T("먹거리면 원산지와 소비기한도 적어 주세요.")}</p>`}
      <p class="rd-err" role="alert"></p><div class="rd-r">${btn("fix", T("고치기"), "", I.pen)}${btn("post", T("이대로 올리기"), "rd-go")}</div></div>`);
    wire(p);
    const cur = x.currency === "RVN" ? "KRW" : x.currency, at = p.card.querySelector("[data-rd-rate]")!;
    void d.invoke<any>("rvn_rate", { currency: cur }).then((r) => { const v = Number(r?.rate || 0); if (v > 0) at.textContent = x.currency === "RVN" ? tf("약 {0}원", Math.round(Number(x.price) * v).toLocaleString("en-US")) : tf("약 {0} RVN", Math.round(Number(x.price) / v).toLocaleString("en-US")); }).catch(() => {});
  }
  const act = (e: Event) => { const b = (e.target as Element).closest<HTMLButtonElement>("button[data-rd]"); return b && !b.disabled ? b : null; };
  function wire(p: Product): void {
    p.card!.onclick = (e) => {
      const b = act(e); if (!b || p.busy) return;
      product = p; // 카드가 둘 살아 있으면(앞 상품이 올라가지 못했을 때) 누른 쪽 이야기다.
      switch (b.dataset.rd) {
        case "word": d.me(esc(t(b.dataset.v!))); merge(p, readAnswer("ship", b.dataset.v!, d.today(), p.draft.currency)!, false); void step(); break;
        case "day": d.me(esc(tf("{0}일 뒤", b.dataset.v!))); merge(p, { info: {}, deadline: addDays(d.today(), Number(b.dataset.v)) }, false); void step(); break;
        case "write": d.focus(); break;
        case "fix": void finish(p, b, false); break;
        case "post": void finish(p, b, true); break;
        case "keep": void finish(p, b, true, true); break;
        case "shop": d.openShop(); break;
      }
    };
  }
  /** 사진을 올린다. 한 번 올린 것은 다시 올리지 않는다. */
  async function put(photos: Product["photos"], on: (i: number) => void): Promise<string[]> {
    for (const [i, x] of photos.entries()) { if (!x.cid) { on(i + 1); x.cid = await d.upload(x.file); } }
    return photos.map((x) => x.cid!);
  }
  async function finish(p: Product, b: HTMLButtonElement, post: boolean, keep = false): Promise<void> {
    const say = p.card!.querySelector(".rd-err")!, label = b.querySelector("span")!, was = label.textContent, all = [...p.card!.querySelectorAll("button")];
    const stop = (why: string) => { p.busy = false; all.forEach((x) => { x.disabled = false; }); label.textContent = was; say.textContent = why; };
    p.busy = true; say.textContent = ""; all.forEach((x) => { x.disabled = true; });
    try {
      const x = p.draft, early = post ? draftProblem(x, [], d.today(), "", 0, p.courier) : null;
      if (early) { if (early.field === "pickup" || early.field === "deadline") { product = p; p.busy = false; p.unsure.add(early.field); tell(t(early.text)); await step(); return; } return stop(t(early.text)); }
      x.photos = await put(p.photos, (i) => { label.textContent = tf("사진 올리는 중 {0}/{1}", i, p.photos.length); });
      if (product !== p && !post) return stop("");
      const book = await d.book();
      if (!post) {
        d.openGroup();
        if (!book.show(x)) return stop(t("올리기 화면에 적던 상품이 있어요. 그것을 먼저 끝내 주세요."));
        retire(p.card); if (product === p) product = null; tell(tf("채운 것을 올리기 화면에 펼쳐 두었어요. 고친 뒤 「{0}」를 눌러 주세요.", t("상품 올리기"))); return;
      }
      label.textContent = t("올리는 중…");
      // 🔴 올리기 직전에 가게를 한 번 더 맞춰 본다 — 물건을 채우는 사이 가게 정보가 바뀌었을 수 있다.
      const s = await d.shop(keep ? "keep" : "fresh");
      if (!s.ok) {
        stop(t(s.why === "draft" ? "가게 화면에 아직 저장하지 않은 것이 있어요. 같이 저장할까요?" : "저장된 가게 정보를 읽지 못했어요. 가게 화면을 한 번 연 뒤 다시 해 주세요."));
        if (s.why === "draft" && !p.card!.querySelector('[data-rd="keep"]')) { say.insertAdjacentHTML("afterend", `<div class="rd-r">${btn("shop", T("가게 화면 보기"))}${btn("keep", T("같이 저장하고 올리기"))}</div>`); d.reveal(p.card!.closest<HTMLElement>(".msg")!); }
        return;
      }
      const r = await book.publish(x);
      if (!r.ok) { if (r.field === "name") { product = p; p.busy = false; x.name = ""; tell(r.why); await step(); return; } return stop(r.why); }
      retire(p.card); if (product === p) product = null; done(x, r.live, p.photos[0]?.url);
    } catch (e) { stop(d.errText(e)); }
  }
  function done(x: Draft, live: boolean, url?: string): void {
    const el = card(t(live ? "올렸어요! 이제 손님이 볼 수 있어요." : "저장했어요. 그런데 손님 화면에는 아직 못 올렸어요. 가게가 켜져 있는지 확인해 주세요."), `<div class="rd-card"><div class="rd-top">${url ? `<img src="${url}" alt="" />` : ""}<div><b class="rd-t">${esc(x.name)}</b><span>${F("모두 {0}개", x.max)} · ${F("{0}까지 주문", day(x.deadline))}</span></div></div>
      ${live ? btn("pitch", T("손님에게 보낼 글 복사"), "rd-go", I.link) : ""}${btn("see", T("상품 보기"))}<p class="rd-hint" role="status"></p></div><p class="rd-hint">${esc(tf("그만 팔려면 「{0}」에서 「{1}」를 누르고 내려 주세요.", t("상품 보기"), t("고치기")))}</p>`);
    el.onclick = (e) => {
      const b = act(e); if (!b) return;
      if (b.dataset.rd === "see") { d.openGroup(); return; }
      void (async () => {
        const note = el.querySelector("[role=status]")!, text = await (await d.book()).pitch(x.name);
        if (!text) { note.textContent = tf("손님에게 보낼 가게 링크가 아직 없어요. 「{0}」에서 먼저 켜 주세요.", t("가게 정보")); return; }
        try { await navigator.clipboard.writeText(text); note.textContent = t("소개 글과 링크를 복사했어요. 채팅방에 붙여 넣으세요."); } catch { note.textContent = text; }
      })();
    };
  }

  /** 사진만 왔다 — 짐작하지 않고 묻는다. */
  async function askPhotos(photos: Product["photos"]): Promise<void> {
    held = photos; retire(asking);
    const waiting = (await desk())?.orders.some((o) => !o.sent), has = d.groups().length > 0;
    asking = card(t("사진 잘 받았어요. 이걸로 무엇을 할까요?"), `<div class="rd-list">${btn("sell", T("공동구매에 올리기"), "", I.bag)}${has ? btn("more", T("올린 상품에 사진 더하기"), "", I.plus) : ""}${waiting ? btn("bill", T("송장 사진이에요"), "", I.truck) : ""}</div><p class="rd-hint">${T("고르기 전에는 아무 데도 보내지 않아요.")}</p>`);
    const el = asking;
    el.onclick = (e) => {
      const b = act(e); if (!b) return;
      const use = held.length ? held : photos;
      if (b.dataset.rd === "sell") { retire(el); d.me(T("공동구매에 올리기")); void begin(use, { info: {} }); }
      else if (b.dataset.rd === "bill") { retire(el); d.me(T("송장 사진이에요")); held = []; unreadable(use.length, use); }
      else if (b.dataset.rd === "more") el.innerHTML = `<p>${T("어느 상품에 더할까요?")}</p><div class="rd-list">${d.groups().slice(0, 12).map((n) => btn("to", esc(n), "", "", n)).join("")}</div><p class="rd-err" role="alert"></p>`;
      else if (b.dataset.rd === "to") void (async () => {
        const all = [...el.querySelectorAll("button")], err = el.querySelector(".rd-err")!; all.forEach((x) => { x.disabled = true; }); err.textContent = t("사진을 올리는 중이에요…");
        try {
          const cids = await put(use.slice(0, MAX_PHOTOS), () => {}), s = await d.shop("fresh");
          if (!s.ok) throw new Error(t(s.why === "draft" ? "가게 화면에 아직 저장하지 않은 것이 있어요. 먼저 저장해 주세요." : "저장된 가게 정보를 읽지 못했어요. 가게 화면을 한 번 연 뒤 다시 해 주세요."));
          const book = await d.book(); d.openGroup();
          if (!(await book.addTo(b.dataset.v!, cids))) throw new Error(t("올리기 화면에 적던 상품이 있어요. 그것을 먼저 끝내 주세요."));
          retire(el); held = []; tell(tf("사진을 더했어요. 보고 「{0}」를 눌러 주세요.", t("저장하고 올리기")));
        } catch (x) { err.textContent = d.errText(x); all.forEach((y) => { y.disabled = false; }); }
      })();
    };
  }

  // ── 송장 ──────────────────────────────────────────────────────────
  const desk = async (): Promise<Desk | null> => { try { return await d.invoke<Desk>("od_list"); } catch { return null; } };
  const waitOf = (v: Desk): WaitOrder[] => v.orders.filter((o) => !o.sent).map((o) => ({ order: o.order, name: o.ship.name, phone: o.ship.phone, items: o.items }));
  const usedOf = (v: Desk) => new Set(v.orders.flatMap((o) => (o.sent ? [o.sent.number.replace(/\D/g, "")] : [])));
  function unreadable(n: number, photos: Product["photos"]): void {
    const el = card(t(n > 1 ? "사진 여러 장에서 송장 번호를 못 읽었어요. 어떻게 할까요?" : "사진에서 송장 번호를 못 읽었어요. 어떻게 할까요?"), `<div class="rd-list">${btn("pick", T("다른 사진 고르기"), "", I.plus)}${btn("phone", T("폰으로 바로 찍기"), "", I.cam)}${btn("type", T("번호 직접 적기"), "", I.pen)}${btn("sell", T("아니요, 공동구매에 올리기"), "", I.bag)}</div><p class="rd-hint">${T("아직 아무것도 넣지 않았어요.")}</p>`);
    el.onclick = (e) => { const b = act(e); if (!b) return; if (b.dataset.rd === "pick") choose(); else if (b.dataset.rd === "sell") { retire(el); void begin(photos, { info: {} }); } else if (b.dataset.rd === "phone") d.phoneScan(); else { tell(t("송장번호를 아래 칸에 적어 주세요.")); d.focus(); } };
  }
  function openShip(v: Desk, r: FillResult | null, photos: string[] = []): void {
    const orders = waitOf(v), carrier = rememberedCarrier(v.carriers);
    if (!orders.length) { tell(t("지금은 보낼 곳이 없어요. 주문이 들어온 뒤 다시 주세요.")); return; }
    const used = usedOf(v), fresh = [...new Set(photos)].filter((n) => !used.has(n));
    const rows: Row[] = r ? r.fills : fresh.map((number) => { const c = carrierFor(number, carrier); return { number, carrier: v.carriers.includes(c) ? c : carrier, seen: "", orders: [], why: "none" as const, near: [], guess: c === carrier }; });
    const old = r ? r.old : new Set(photos).size - fresh.length;
    if (!rows.length) { tell(r?.cut ? tf("엑셀이 줄여 버린 번호 {0}개는 읽지 못했어요. 엑셀에서 그 칸을 「텍스트」로 바꿔 다시 저장해 주세요.", r.cut) : old ? tf("송장 {0}개 모두 이미 넣은 것이에요.", old) : t("송장번호를 찾지 못했어요.")); return; }
    retire(ship?.card);
    const left = rows.filter((f) => !f.orders.length).length, total = rows.length;
    const lead = !r ? t(total > 1 ? "송장 번호를 읽었어요. 하나씩 누구 것인지 골라 주세요." : "송장 번호를 읽었어요. 누구에게 보낸 상자인가요?") : left ? tf("{0}개 중 {1}개를 맞췄어요. 나머지는 골라 주세요.", total, total - left) : tf("송장 {0}개를 모두 맞췄어요.", total);
    const el = card(old ? `${lead} ${tf("이미 넣은 {0}개는 뺐어요.", old)}` : lead, "");
    ship = { rows, sent: [], count: 0, orders, carriers: v.carriers, carrier, old, cut: r?.cut || 0, find: "", open: false, fix: false, busy: false, say: "", lead: old ? `${lead} ${tf("이미 넣은 {0}개는 뺐어요.", old)}` : lead, where: new Map(v.orders.map((o) => [o.order, String(o.ship.address || "").trim().split(/\s+/).slice(0, 2).join(" ")])), to: new Map(v.orders.map((o) => [o.order, String(o.ship.address || "").replace(/\s/g, "")])), card: el };
    paintShip(ship); look(el);
  }
  const taken = (s: Ship) => new Set(s.rows.flatMap((f) => f.orders));
  /** 고를 수 있는 사람들. 같은 분의 주문이 둘이면 한 상자로 묶은 것을 먼저 보인다. */
  function choices(s: Ship, f: Row, find: string): string[][] {
    const used = taken(s), boxes = sharedBoxes(s.orders).filter((g) => new Set(g.map((id) => s.to.get(id))).size === 1), one = (id: string) => [boxes.find((g) => g.includes(id) && g.every((x) => !used.has(x))), [id]].filter((x): x is string[] => !!x);
    const ids = (!find && f.near.length ? f.near : s.orders.filter((o) => { const q = find.replace(/\s/g, "").toLowerCase(); return !q || o.name.replace(/\s/g, "").toLowerCase().includes(q) || last4(o).includes(q) || things(o).replace(/\s/g, "").toLowerCase().includes(q); }).map((o) => o.order)).filter((id) => !used.has(id));
    return [...new Map(ids.flatMap(one).map((g) => [g.join(","), g])).values()];
  }
  const who = (s: Ship, g: string[]) => { const list = g.map((id) => s.orders.find((o) => o.order === id)!), o = list[0]; const twin = s.orders.some((x) => x.order !== o.order && !g.includes(x.order) && x.name.replace(/\s/g, "") === o.name.replace(/\s/g, "")) ? s.where.get(o.order) : "";
    return { name: `${o.name}${last4(o) ? ` · ${tf("전화 끝 {0}", last4(o))}` : ""}`, what: [twin, g.length > 1 ? tf("주문 {0}건을 한 상자에", g.length) : "", list.map(things).filter(Boolean).join(", ")].filter(Boolean).join(" · ") }; };
  function listHtml(s: Ship, f: Row): string {
    const all = choices(s, f, s.find);
    return all.slice(0, 6).map((g) => { const w = who(s, g); return `<button type="button" class="rd-who" data-rd="who" data-v="${esc(g.join(","))}"><b>${esc(w.name)}</b><span>${esc(w.what)}</span></button>`; }).join("")
      + (all.length > 6 ? `<p class="rd-hint">${F("{0}곳이 더 있어요. 이름이나 전화 끝 번호를 적어 찾아 주세요.", all.length - 6)}</p>` : !all.length ? `<p class="rd-hint">${T("맞는 곳이 없어요.")}</p>` : "");
  }
  function paintShip(s: Ship): void {
    const open = s.rows.filter((f) => !f.out && !f.orders.length), ready = s.rows.filter((f) => !f.out && f.orders.length), f = open[0], n = taken(s).size;
    const guess = s.rows.some((x) => !x.out && x.guess), names = ready.filter((x) => x.byName).length;
    const carrier = guess && s.carriers.length > 1 ? `<label class="rd-car"><span>${T("택배사")}</span><select data-rd-carrier>${s.carriers.map((c) => `<option ${c === s.carrier ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>` : "";
    const pick = f ? `<div class="rd-num">${svg(I.truck, 22)}${s.fix ? `<input data-rd-num inputmode="numeric" maxlength="16" value="${esc(f.number)}" aria-label="${T("송장번호")}" />${btn("numok", T("확인"))}` : `<b>${esc(shown(f.number))}</b>${btn("num", T("고치기"))}`}</div>
      ${carrier}${f.why && f.why !== "none" ? `<p class="rd-warn">${T(WHY[f.why])}</p>` : ""}${f.seen ? `<p class="rd-hint rd-cut">${esc(f.seen)}</p>` : ""}
      ${open.length > 1 ? `<p class="rd-hint">${F("고를 송장 {0}개 남았어요", open.length)}</p>` : ""}
      <input class="rd-find" data-rd-find value="${esc(s.find)}" placeholder="${T("이름이나 전화 끝 번호로 찾기")}" aria-label="${T("이름이나 전화 끝 번호로 찾기")}" /><div class="rd-whos">${listHtml(s, f)}</div>${btn("out", T("이 송장은 빼기"), "rd-link")}` : "";
    const sum = ready.length ? `${f ? '<hr />' : ""}${ready.length > 3 && !s.open ? btn("open", F("맞춘 {0}개 펼쳐 보기", ready.length), "rd-link") : `<div class="rd-rows">${ready.map((x) => { const w = who(s, x.orders); return `<div class="rd-row">${svg(I.ok, 20)}<div><b>${esc(w.name)}</b><span>${esc(w.what)}</span><span>${esc(x.carrier)} ${esc(shown(x.number))}</span>${x.byName ? `<span class="rd-warn">${T("이름만 보고 맞췄어요")}</span>` : ""}</div>${btn("undo", T("바꾸기"), "", "", x.number)}</div>`; }).join("")}</div>`}
      ${names && ready.length > 3 && !s.open ? `<p class="rd-warn">${F("이름만 보고 맞춘 것이 {0}개 있어요. 펼쳐서 확인해 주세요.", names)}</p>` : ""}` : "";
    const go = ready.length ? btn("save", f ? F("맞춘 {0}개만 먼저 넣기", ready.length) : F("송장 {0}개 넣고 손님에게 알리기", ready.length), f ? "" : "rd-go") + `<p class="rd-hint rd-mid">${F("넣으면 주문 {0}건이 「보냈어요」로 바뀌어요", n)}</p>` : "";
    s.card.innerHTML = `<div class="rd-card">${pick}${sum}${f ? "" : carrier}${go}<p class="rd-err" role="alert">${esc(s.say)}</p></div>${s.cut ? `<p class="rd-warn">${F("엑셀이 줄여 버린 번호 {0}개는 읽지 못했어요. 엑셀에서 그 칸을 「텍스트」로 바꿔 다시 저장해 주세요.", s.cut)}</p>` : ""}${safe("이름과 전화번호는 이 컴퓨터 안에서만 맞춰요")}`;
    if (!f && !ready.length) s.card.querySelector(".rd-card")!.innerHTML = s.sent.length ? `<div class="rd-rows">${s.sent.slice(0, 30).map((w) => `<div class="rd-row">${svg(I.ok, 20)}<div><b>${esc(w.name)}</b><span>${esc(w.what)}</span><span>${esc(w.carrier)} ${esc(shown(w.number))}</span></div></div>`).join("")}</div>` : `<p>${T("넣을 송장이 없어요.")}</p>`;
    if (s.busy) s.card.querySelectorAll<HTMLButtonElement>("button,input,select").forEach((b) => { b.disabled = true; });
    const skipped = s.old && !s.sent.length ? ` ${tf("이미 넣은 {0}개는 뺐어요.", s.old)}` : "";
    resay(s.card, f ? (ready.length || s.sent.length ? tf("{0}개 중 {1}개를 맞췄어요. 나머지는 골라 주세요.", open.length + ready.length, ready.length) + skipped : s.lead) : ready.length ? tf("송장 {0}개를 모두 맞췄어요. 확인하고 넣어 주세요.", ready.length) + skipped : s.sent.length ? tf("주문 {0}건에 송장을 넣었어요. 손님 화면에 「보냈어요」가 보여요.", s.count) : s.lead);
    const again = () => { s.say = ""; paintShip(s); };
    s.card.oninput = (e) => { const i = e.target as HTMLInputElement; if (i.dataset.rdFind !== undefined && f) { s.find = i.value; s.card.querySelector(".rd-whos")!.innerHTML = listHtml(s, f); } };
    s.card.onchange = (e) => { const i = e.target as HTMLSelectElement; if (i.dataset.rdCarrier !== undefined) { s.carrier = i.value; rememberCarrier(i.value); s.rows = s.rows.map((x) => (x.guess ? { ...x, carrier: i.value } : x)); again(); } };
    s.card.onkeydown = (e) => { if ((e.target as HTMLElement).dataset.rdNum !== undefined && e.key === "Enter" && !e.isComposing) { e.preventDefault(); s.card.querySelector<HTMLButtonElement>('[data-rd="numok"]')?.click(); } };
    s.card.onclick = (e) => {
      const b = act(e); if (!b || ship !== s || s.busy) return;
      switch (b.dataset.rd) {
        case "who": if (f) { f.orders = b.dataset.v!.split(","); f.why = ""; f.byName = false; s.find = ""; s.fix = false; again(); } break;
        case "out": if (f) { f.out = true; s.find = ""; s.fix = false; again(); } break;
        case "undo": { const x = s.rows.find((r) => r.number === b.dataset.v && !r.out && r.orders.length); if (x) { x.orders = []; x.near = []; x.why = "none"; x.byName = false; s.rows = [x, ...s.rows.filter((r) => r !== x)]; s.find = ""; s.fix = false; again(); look(s.card); } break; }
        case "open": s.open = true; again(); break;
        case "num": s.fix = true; again(); s.card.querySelector<HTMLInputElement>("[data-rd-num]")?.select(); break;
        case "numok": {
          const v = s.card.querySelector<HTMLInputElement>("[data-rd-num]")!.value.replace(/\D/g, "");
          if (!/^\d{10,14}$/.test(v)) s.say = t("송장번호는 숫자 10~14자리예요.");
          else if (s.rows.some((x) => x !== f && !x.out && x.number === v)) s.say = t("같은 번호가 이미 있어요.");
          else { f.number = v; const c = carrierFor(v, s.carrier); f.carrier = s.carriers.includes(c) ? c : s.carrier; f.guess = c === s.carrier; s.fix = false; s.say = ""; }
          paintShip(s); break;
        }
        case "save": void save(s, ready); break;
      }
    };
  }
  async function save(s: Ship, ready: Row[]): Promise<void> {
    s.busy = true; s.say = ""; paintShip(s);
    const rows = ready.flatMap((f) => f.orders.map((order) => ({ order, carrier: f.carrier, number: f.number })));
    const a = await shipAll(rows, (part) => d.invoke<ShipAnswer>("od_ship_many", { rows: part, nowUnix: Math.floor(Date.now() / 1000) }));
    s.busy = false; d.ordersChanged();
    if (a.broke) s.say = d.errText(a.broke);
    const ok = new Set(a.done);
    for (const f of ready) { const g = f.orders.filter((id) => ok.has(id)); if (g.length) s.sent.push({ ...who(s, g), number: f.number, carrier: f.carrier }); }
    // 들어간 것은 표에서 뺀다. 못 들어간 것은 남겨 까닭을 보여 준다.
    s.rows = s.rows.map((f) => ({ ...f, orders: f.orders.filter((id) => !ok.has(id)), out: f.out || (f.orders.length > 0 && f.orders.every((id) => ok.has(id))) }));
    s.orders = s.orders.filter((o) => !ok.has(o.order)); s.count += ok.size;
    if (a.failed.length) s.say = (a.broke ? `${s.say} · ` : "") + tf("{0}건 넣었어요", ok.size) + failText(t, a);
    const left = s.rows.some((f) => !f.out);
    paintShip(s);
    if (!left) { retire(s.card); if (ship === s) ship = null; }
    look(s.card);
  }
  /** 송장이 적힌 글인가. 아니면 null — 상품 글이나 다른 말로 읽는다. */
  async function shipText(text: string): Promise<{ v: Desk; r: FillResult } | "none" | null> {
    const nums = trackingIn(text); if (!nums.length) return null;
    const v = await desk(), word = /송장|택배|운송장|접수|발송/.test(text); if (!v) return null;
    const orders = waitOf(v); if (!orders.length) return word ? "none" : null;
    const r = fillFromText(text, orders, rememberedCarrier(v.carriers), usedOf(v));
    return word || nums.length > 1 || /^[\d\s-]+$/.test(text.trim()) || r.fills.some((f) => f.orders.length || f.near.length) || r.old > 0 ? { v, r } : null;
  }

  // ── 들어오는 길 ───────────────────────────────────────────────────
  const clip = (s: string) => esc(s.length > 600 ? `${s.slice(0, 600)}…` : s).replace(/\n/g, "<br />");
  /**
   * 대화칸에 적은 글. 라비가 맡았으면 true(그 글은 AI 로 가지 않는다).
   * other: 잔액·노래 올리기·화면 설정처럼 예전부터 라비가 하던 일의 말이다 — 송장만 보고 상품으로는 읽지 않는다.
   * 🔴 손님 정보가 든 글은 여기서 못 맡아도 본체(main.ts carriesPersonal)가 AI 로 보내지 않는다.
   */
  async function say(q: string, other = false): Promise<boolean> {
    const s = await shipText(q);
    if (s) { d.me(`<span translate="no">${clip(q)}</span>`); if (s === "none") tell(t("지금은 보낼 곳이 없어요. 주문이 들어온 뒤 다시 주세요.")); else openShip(s.v, s.r); return true; }
    // 판매 글의 문의 전화는 지우고 기기 안에서 읽는다. 그러고도 손님 정보가 남으면 상품 글이 아니다.
    const text = withoutPhone(q), called = text !== q, mine = () => d.me(`<span translate="no">${clip(q)}</span>`);
    if (personal(q, text) || sendsMoney(q)) return false;
    // 한참 전에 펼쳐 둔 카드는 더 이상 말을 가져가지 않는다(단추는 그대로 눌린다).
    const p = product && !product.busy && Date.now() - product.at < 20 * 60_000 ? product : null;
    if (p && !called) {
      if (wantsStop(q)) { mine(); retire(p.card); product = null; tell(t("그만둘게요. 올린 것은 없어요.")); return true; }
      const first = !p.draft.name && !p.draft.price, fits = (w: Words | null, named: boolean) => !!w && (anyWord({ ...w, name: named ? w.name : undefined }) || !!(w.unsure?.length && p.asked));
      const use = async (w: Words, named: boolean, say: string) => { mine(); merge(p, w, named); await step(say); return true; };
      // 물은 칸의 답이 먼저다 — 「1월 12일에 보내요」「주문은 9일까지」도 답이다.
      // 이름을 묻는 중의 「잔액 보여 줘」는 이름이 아니라 부탁이다.
      const favor = other && p.asked === "name" && /(?:줘|줄래|주세요|해|열어|보여|켜|꺼)[\s.!~]*$/.test(q);
      if (!first && p.asked && !favor) { const w = readAnswer(p.asked, q, d.today(), p.draft.currency); if (fits(w, p.asked === "name")) return use(w!, p.asked === "name", ""); }
      if (other || isQuestion(q) || isChat(q)) return false;
      const ask = /매출|주문|알려|보여|열어|켜\s*줘|꺼\s*줘|찾아|읽어|잔액|결제/.test(q);
      if (first) { const w = readWords(q, d.today()); return !(ask && !w.price) && !moneyOnly(q, w) && fits(w, true) ? use(w, true, "") : false; }
      // 묻지 않은 칸은 「가격·수량·바꿔」처럼 고치겠다는 말이 있을 때만 고친다.
      if (q.length > 120 || !wantsEdit(q)) return false;
      const w = readWords(q, d.today()); if (w.day) w.unsure = undefined;
      return fits(w, /이름/.test(q)) ? use(w, /이름/.test(q), p.asked ? "" : "고쳤어요.") : false;
    }
    if (other || isQuestion(q) || isChat(q)) return false;
    const w = readWords(text, d.today());
    if (held.length && w.price && (w.name || w.max) && !moneyOnly(q, w)) { mine(); retire(asking); await begin(held, w); return true; }
    if (wantsSell(text, w)) { mine(); await begin([], w); return true; }
    return false;
  }
  /** 문의 전화만 지운 글(clean)에 아직 손님이 남았나. */
  const personal = (raw: string, clean: string) => carriesPersonal(clean) || (clean !== raw && namesCustomer(clean));
  /** 「입금됐어」「결제 5만원」처럼 물건 없이 돈 이야기만 있는 글. */
  const moneyOnly = (q: string, w: Words) => moneyTalk(q) && !(w.name && w.price && w.max);
  /** 하나씩 연다 — 큰 사진 수십 장을 한꺼번에 올려 두지 않는다. */
  type Give = { name: string; type: string; open: () => Promise<File> };
  const MANY = 60, kind = (f: Give) => IMAGE.test(f.name) || f.type.startsWith("image/") ? "image" : SHEET.test(f.name) ? "sheet" : TEXT.test(f.name) ? "text" : "";
  const fileTag = (name: string) => d.me(`<span class="rd-file" translate="no">${svg(I.sheet, 26)}<b>${esc(name)}</b></span>`);
  /** 던진 파일들. text 는 대화칸에 적어 둔 글. 글을 썼으면 true. */
  async function take(files: Give[], text = ""): Promise<boolean> {
    let used = false; const images = files.filter((f) => kind(f) === "image");
    // 🔴 지갑 단어는 읽지도, 화면에 다시 보이지도 않는다 — 상품 이름이 되면 온 세상에 올라간다.
    if (text.trim() && d.secret(text)) { text = ""; used = true; tell(t("지갑 단어나 비밀 번호 같아 보여서 읽지 않았어요. 어디에도 보내지 않았어요.")); }
    for (const f of files.filter((f) => kind(f) === "sheet")) {
      fileTag(f.name);
      try {
        const v = await desk(); if (!v) throw new Error(t("들어온 주문을 읽지 못했어요. 가게 화면을 한 번 연 뒤 다시 해 주세요."));
        const file = await f.open(); if (file.size > 20_000_000) throw new Error(t("이 파일은 읽지 못했어요."));
        const grid = (await import("./cert-roster")).readGridFile(f.name, await file.arrayBuffer());
        openShip(v, fillFromGrid(grid, waitOf(v), rememberedCarrier(v.carriers), usedOf(v)));
      } catch (e) { tell(d.errText(e)); }
    }
    for (const f of files.filter((f) => kind(f) === "text")) {
      let body = ""; try { const file = await f.open(); body = file.size > 200_000 ? "" : (await file.text()).trim(); } catch (e) { fileTag(f.name); tell(d.errText(e)); continue; }
      if (!body || d.secret(body)) { fileTag(f.name); tell(t(body ? "지갑 단어나 비밀 번호 같아 보여서 읽지 않았어요. 어디에도 보내지 않았어요." : "이 파일은 읽지 못했어요.")); continue; }
      if (await say(body)) continue;
      fileTag(f.name); const clean = withoutPhone(body), w = personal(body, clean) ? null : readWords(clean, d.today());
      if (w?.price && w.name) await begin(held, w); else tell(t("이 글에서 송장이나 상품을 찾지 못했어요."));
    }
    if (!images.length) return used;
    const wait = d.ai(t(images.length > 1 ? "사진들을 보고 있어요…" : "사진을 보고 있어요…")).closest<HTMLElement>(".msg"); if (wait) d.reveal(wait);
    const { waybillIn } = await import("./ship-barcode"), nums: string[] = [], photos: Product["photos"] = []; let bad = 0, more = 0;
    for (const f of images.slice(0, MANY)) {
      let file: File; try { file = await f.open(); } catch { bad++; continue; }
      const n = await waybillIn(file).catch(() => ""); if (n) { nums.push(n); continue; }
      if (photos.length >= MAX_PHOTOS) { more++; continue; }
      try { const s = await shrink(file); photos.push({ file: s, url: URL.createObjectURL(s) }); } catch { bad++; }
    }
    wait?.remove();
    const clean = withoutPhone(text), words = text.trim() && !isQuestion(text) && !sendsMoney(text) && !personal(text, clean) ? readWords(clean, d.today()) : null;
    const sell = !!words && !!(words.price || (clean === text && (words.max || (words.name && photos.length && !isChat(text))))) && !nums.length;
    d.me(`${photos.length ? `<span class="rd-pics">${photos.map((p) => `<img src="${p.url}" alt="" />`).join("")}</span>` : ""}${nums.length ? `<span class="rd-file">${svg(I.truck, 26)}<b>${F("송장 사진 {0}장", nums.length)}</b></span>` : ""}${!photos.length && !nums.length ? `<span>${F("사진 {0}장", images.length)}</span>` : ""}${sell ? `<span translate="no">${clip(text)}</span>` : ""}`);
    if (images.length > MANY) tell(tf("사진이 너무 많아 앞의 {0}장만 읽었어요. 나머지 {1}장은 다시 주세요.", MANY, images.length - MANY));
    if (bad) tell(tf("사진 {0}장은 읽지 못했어요. JPG나 PNG 사진으로 주세요.", bad));
    if (nums.length) { const v = await desk(); if (!v) tell(t("들어온 주문을 읽지 못했어요. 가게 화면을 한 번 연 뒤 다시 해 주세요.")); else { openShip(v, null, nums); if (photos.length) d.ai(tf("사진 {0}장에서는 송장 번호를 못 읽었어요. 가까이에서 다시 찍어 주세요.", photos.length + more)); } return used; }
    if (!photos.length) return used;
    if (more) tell(tf("상품 사진은 {0}장까지예요. 앞의 {0}장만 쓸게요.", MAX_PHOTOS));
    if (sell) { used = true; await begin([...held, ...photos], words!); }
    else if (product && !product.busy) { product.photos = [...product.photos, ...photos].slice(0, MAX_PHOTOS); await step("사진을 더했어요."); }
    else await askPhotos([...held, ...photos].slice(0, MAX_PHOTOS));
    return used;
  }
  const gives = (files: File[]): Give[] => files.map((f) => ({ name: f.name, type: f.type, open: async () => f }));
  /** 창에 놓은 경로들. 러스트가 「방금 놓은 것」만 읽어 준다. */
  const paths = (list: string[], text = ""): Promise<boolean> => take(list.map((path) => {
    const name = path.split(/[\\/]/).pop() || "file", type = MIME[(name.split(".").pop() || "").toLowerCase()] || "";
    return { name, type, open: async () => {
      const r = await d.invoke<{ data: string }>("creator_dropped_read", { root: path, rel: "" }), raw = atob(r.data), bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      return new File([bytes], name, { type });
    } };
  }), text);
  let picked: (files: File[]) => void = (files) => { void inTurn(() => take(gives(files))); };
  function choose(): void {
    const i = document.createElement("input"); i.type = "file"; i.multiple = true; i.accept = "image/*,.heic,.heif,.xlsx,.xls,.xlsm,.ods,.csv,.tsv,.txt";
    i.onchange = () => { const f = [...(i.files || [])]; if (f.length) picked(f); }; i.click();
  }
  // 끌어 오는 동안 라비 창 안에 「여기에 놓으세요」를 띄운다.
  const panel = document.getElementById("ravi-panel"), zone = document.createElement("div");
  zone.id = "ravi-dz"; zone.hidden = true; zone.setAttribute("aria-hidden", "true"); panel?.append(zone);
  const inside = (x: number, y: number, w: number) => { if (!panel || panel.hidden) return false; const k = w > 0 ? window.innerWidth / w : 1, r = panel.getBoundingClientRect(), px = x * k, py = y * k; return px >= r.left && px <= r.right && py >= r.top && py <= r.bottom; };
  return {
    /** 창 좌표가 라비 창 안인가. */
    inside,
    veil(show: boolean, over = false): void {
      if (show && zone.hidden) zone.innerHTML = `<img src="/ravi-stickers/ravi_cheer.webp" alt="" /><b>${T("여기에 놓으세요")}</b><span>${T("사진, 엑셀, 문자 글")}<br />${T("무엇인지 몰라도 괜찮아요")}</span>`;
      zone.hidden = !show; zone.classList.toggle("on", over);
    },
    open: () => !!panel && !panel.hidden,
    say: (q: string, other = false) => inTurn(() => say(q, other)), files: (f: File[], text = "") => inTurn(() => take(gives(f), text)), paths: (p: string[], text = "") => inTurn(() => paths(p, text)), choose,
    /** 사진을 고른 뒤 대화칸 글도 같이 쓰게 본체가 바꿔 넣는다. */
    onPick: (run: (files: File[]) => void) => { picked = run; },
  };
}
