/* 「내 가게 → 공동구매」 화면(12-30 다시 만듦 · 대표: 「상품 올리고 이미지 올리고 수량 정하고 그래야 하는 거 아냐?」).
 *
 * 한 상품씩 올린다: 사진 → 이름 → 가격 → 수량 → 날짜 → 설명. 메뉴판 품목을 표로 늘어놓지 않는다.
 * 계산·저장·환불 판정은 전부 src-tauri/src/groupbuy.rs — 여기는 보여 주고 누르는 것만.
 *
 * 🔴 결제 장부는 상품 **이름**으로 묶인다. 결제한 분이 있으면 이름을 못 바꾸고 상품도 못 지운다(명단이 화면에서 사라진다).
 * 🔴 손님·판매자가 적은 글은 전부 escape 한다.
 */
import "./group-buy.css";
import { DICT } from "./dict";
import { t, tf } from "./i18n";
import { GROUP_BUY_COPY } from "./group-buy-copy";

for (const [source, values] of Object.entries(GROUP_BUY_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}

export type MenuItem = {
  name?: string; price?: number | string | null; currency?: string; image?: string | null; images?: string[]; desc?: string;
  stock?: number | null; kind?: string; gb_only?: boolean; info?: Partial<Record<InfoKey, string>>;
  /** `was`: 메뉴판 상품을 공동구매로 바꾸기 전의 가격·개수. 내릴 때 되돌린다. */
  group?: { pickup?: string; deadline?: string; min?: number; was?: { price?: unknown; currency?: string; stock?: number | null; kind?: string } }; [key: string]: unknown;
};
/** 상품 정보 칸(모두 안 적어도 된다). 손님 화면 web/customer.html 의 INFO 와 같은 이름. */
export const INFO = [["origin", "원산지", "예: 제주 서귀포"], ["amount", "양·크기", "예: 5kg, 약 40개"], ["maker", "만든 곳", "예: 한라농장"], ["storage", "보관 방법", "예: 서늘한 곳"], ["expiry", "소비기한", "예: 받은 날부터 14일"], ["ship", "택배비", "예: 가격에 포함, 받을 때 3,500원"]] as const;
export type InfoKey = (typeof INFO)[number][0];
type Paid = { order: string; qty: number; rvn?: number; refunded?: boolean; ship: { carrier: string; number: string } | null };
type Row = {
  item: string; pickup: number; deadline: number; min: number; paid_qty: number; left: number; state: "open" | "full" | "done" | "short";
  waiting: { id: number; qty: number; name: string; contact: string; state: string; until: number }[];
  refund_due: { order: string; qty: number; rvn: number }[]; orders: Paid[];
  /** 결제한 분이 있어 이름·내리기를 잠근다 / 받은 돈을 모두 돌려줬다. */
  locked?: boolean; all_back?: boolean;
};
export type GroupView = { items: Row[]; problems: { item: string; why: string }[]; window_h: number; broken?: string | null };
export type GroupBuyDeps = {
  invoke: <T = any>(name: string, args?: Record<string, unknown>) => Promise<T>;
  errText: (e: unknown) => string;
  escapeHtml: (s: string) => string;
  sure: (question: string) => Promise<boolean>;
  /** 메뉴판의 지금 품목(같은 배열을 고친다). */
  items: () => MenuItem[];
  /** 메뉴판을 저장한다(못 하면 까닭을 던진다). 손님 화면까지 올렸으면 true. */
  commit: () => Promise<boolean>;
  /** 팔려서 줄어든 지금 개수를 컴퓨터에서 다시 읽어 메뉴판에 넣는다. */
  freshStock: () => Promise<void>;
  /** 라비에게 설명 글을 부탁한다. AI 를 안 쓰는 가게면 null. */
  write?: (facts: string) => Promise<string | null>;
  /** 손님이 받는 방법(가게 정보에서 고른 것). */
  ways: () => string[];
  /** 레이븐볼트 장터에 보이나. 모르면 null. */
  listed: () => Promise<boolean | null>;
  goListing: () => void;
  /** 사진 한 장을 줄여서 올리고 주소(CID)를 준다. */
  upload: (file: File) => Promise<string>;
  shopCurrency: () => string;
  /** 손님에게 보낼 가게 링크. 아직 없으면 null. */
  link: () => Promise<string | null>;
  refund: (order: string, rvn: number, item: string) => void;
  goOrders: () => void;
  today: () => string;
  now: () => number;
  photoUrl?: (cid: string) => string;
};

export const MAX_PHOTOS = 5, MAX_DESC = 1000, MAX_NAME = 60, MAX_INFO = 80;
const MIN_RVN = 0.01;

// ── 날짜(순수) ────────────────────────────────────────────────────────
const utc = (s: string) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
export const addDays = (s: string, n: number): string => new Date(utc(s) + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string): number => Math.round((utc(b) - utc(a)) / 86_400_000);
export const ymdText = (n: number): string => n ? `${Math.floor(n / 10000)}-${String(Math.floor(n / 100) % 100).padStart(2, "0")}-${String(n % 100).padStart(2, "0")}` : "";
const validDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(utc(s)).toISOString().slice(0, 10) === s;

// ── 입력(순수) ────────────────────────────────────────────────────────
export type Draft = {
  /** 고치는 품목의 지금 이름. 새 상품이면 null. */
  from: string | null;
  photos: string[]; name: string; price: string; currency: string; max: string; min: string; deadline: string; pickup: string; desc: string; info: Record<InfoKey, string>;
  gbOnly: boolean; locked: boolean; paid: number;
  /** 지금 올라가는 중인 사진 수. 다른 상품을 열어도 섞이지 않게 상품마다 센다. */
  up: number;
};
const noInfo = (): Record<InfoKey, string> => ({ origin: "", amount: "", maker: "", storage: "", expiry: "", ship: "" });
export function emptyDraft(today: string, currency: string): Draft {
  return { from: null, photos: [], name: "", price: "", currency, max: "", min: "1", deadline: addDays(today, 7), pickup: addDays(today, 10), desc: "", info: noInfo(), gbOnly: true, locked: false, paid: 0, up: 0 };
}
export function draftOf(it: MenuItem, today: string, shopCurrency: string, paid: number, waiting = 0): Draft {
  const base = emptyDraft(today, String(it.currency || shopCurrency));
  const photos = [it.image, ...(Array.isArray(it.images) ? it.images : [])].filter((x): x is string => typeof x === "string" && !!x);
  return {
    ...base, from: String(it.name || ""), photos: [...new Set(photos)].slice(0, MAX_PHOTOS), name: String(it.name || ""), price: it.price == null ? "" : String(it.price),
    max: it.stock == null ? "" : String(it.stock), min: String(it.group?.min ?? 1), deadline: it.group?.deadline || base.deadline, pickup: it.group?.pickup || base.pickup,
    desc: String(it.desc || ""), info: Object.fromEntries(INFO.map(([k]) => [k, String(it.info?.[k] || "")])) as Record<InfoKey, string>, gbOnly: it.gb_only === true, locked: paid > 0 || waiting > 0, paid,
  };
}
export type Problem = { field: "name" | "price" | "max" | "min" | "deadline" | "pickup" | "ship"; text: string };
/** 무엇이 틀렸나. 첫 번째 것 하나만 말한다 — 한 번에 하나씩 고치게. */
export function draftProblem(d: Draft, items: MenuItem[], today: string, wasDeadline?: string, wasMin?: number, courier = false): Problem | null {
  const name = d.name === d.from ? d.name : d.name.trim();
  if (!name.trim()) return { field: "name", text: "상품 이름을 적어 주세요." };
  if (name !== d.from && items.some((m) => String(m.name || "") !== d.from && String(m.name || "").trim() === name.trim())) return { field: "name", text: "같은 이름의 상품이 이미 있어요. 이름을 조금 다르게 적어 주세요." };
  const price = Number(d.price);
  if (!d.price.trim() || !Number.isFinite(price) || price <= 0) return { field: "price", text: "가격을 적어 주세요." };
  if (d.currency === "RVN" && price < MIN_RVN) return { field: "price", text: "가장 작은 가격은 0.01 RVN이에요." };
  const max = Number(d.max), min = Number(d.min);
  if (!d.max.trim() || !Number.isInteger(max) || max < 1) return { field: "max", text: "모두 몇 개를 팔지 적어 주세요." };
  if (max < d.paid) return { field: "max", text: "이미 결제한 수량보다 적게 줄일 수 없어요." };
  if (!Number.isInteger(min) || min < 1) return { field: "min", text: "몇 개가 모이면 진행할지 적어 주세요." };
  if (d.paid > 0 && wasMin && min > wasMin) return { field: "min", text: "이미 결제한 분이 있어서 모여야 하는 수를 늘릴 수 없어요." };
  if (min > max) return { field: "min", text: "모여야 하는 수가 파는 수보다 많아요." };
  if (!validDay(d.deadline)) return { field: "deadline", text: "언제까지 모을지 골라 주세요." };
  if (d.deadline < today && d.deadline !== wasDeadline) return { field: "deadline", text: "마감일이 이미 지난 날이에요." };
  if (!validDay(d.pickup)) return { field: "pickup", text: "언제 받는지 골라 주세요." };
  if (d.pickup < d.deadline) return { field: "pickup", text: "받는 날은 마감일과 같거나 더 뒤여야 해요." };
  // 비워 두면 손님은 무료로 알고 사고, 나중에 돈을 더 내라는 말을 듣는다.
  if (courier && d.deadline >= today && !d.info.ship.trim()) return { field: "ship", text: "택배비를 적어 주세요. 가격에 넣었으면 「가격에 포함」이라고 적으면 돼요." };
  return null;
}
/** 적은 것을 메뉴 품목으로. 원래 있던 다른 칸(영어 이름·이용권 등)은 그대로 둔다. */
export function applyDraft(d: Draft, was: MenuItem | undefined, shopCurrency: string): MenuItem {
  // 🔴 안 고친 이름은 글자 하나도 다듬지 않는다 — 결제 명단이 이 글자 그대로 묶여 있다.
  const out: MenuItem = { ...(was || {}), name: d.name === d.from ? d.name : d.name.trim().slice(0, MAX_NAME), price: Number(d.price), image: d.photos[0] || null, stock: Number(d.max),
    group: { pickup: d.pickup, deadline: d.deadline, min: Number(d.min) } };
  if (was?.group?.was) out.group!.was = was.group.was;
  else if (was && !was.group) out.group!.was = { price: was.price, currency: was.currency, stock: was.stock ?? null, kind: was.kind };
  const info = Object.fromEntries(INFO.map(([k]) => [k, d.info[k].trim().slice(0, MAX_INFO)]).filter(([, v]) => v)); if (Object.keys(info).length) out.info = info; else delete out.info;
  if (d.photos.length > 1) out.images = d.photos.slice(1, MAX_PHOTOS); else delete out.images;
  const desc = d.desc.trim().slice(0, MAX_DESC); if (desc) out.desc = desc; else delete out.desc;
  // 새 상품은 고른 통화를 늘 적는다 — 나중에 가게 통화를 바꿔도 25,000원이 25,000달러가 되지 않게.
  if (!was || was.currency || d.currency !== shopCurrency) out.currency = d.currency;
  if (out.kind !== "pass" && out.kind !== "book") out.kind = "stock";
  if (d.gbOnly) out.gb_only = true;
  return out;
}
/** 공동구매에서 내린 메뉴판 상품. 바꾸기 전의 가격·개수로 되돌리고, 공동구매로 나간 만큼은 뺀다. */
export function withoutGroup(it: MenuItem, sold: number): MenuItem {
  const out = { ...it }, was = it.group?.was; delete out.group;
  if (was) {
    for (const k of ["price", "currency", "kind"] as const) { if (was[k] === undefined) delete out[k]; else (out as any)[k] = was[k]; }
    if (was.stock == null) delete out.stock; else out.stock = Math.max(0, was.stock - sold);
  }
  return out;
}
/** 라비가 없어도 되는 설명 틀. 판매자가 적은 것만 쓴다. */
export function plainText(d: Draft, line: (label: string, value: string) => string): string {
  return [d.name.trim(), ...INFO.filter(([k]) => d.info[k].trim()).map(([k, label]) => line(label, d.info[k].trim()))].filter(Boolean).join("\n");
}

// ── 화면 ──────────────────────────────────────────────────────────────
const svg = (d: string, size = 22) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  photo: '<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="m4 17 5-4 3 2.4L16 11l5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  back: '<path d="m14 6-6 6 6 6"/>',
  pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
};

export type Publish = { ok: true; live: boolean } | { ok: false; why: string; field?: Problem["field"] };
export type GroupBuy = {
  refresh: () => Promise<void>;
  /** 라비가 채운 새 상품을 올린다 — 화면의 「상품 올리기」와 같은 검사·같은 저장. 사람이 단추를 눌렀을 때만 부른다. */
  publish: (x: Draft) => Promise<Publish>;
  /** 채운 것을 올리기 화면에 펼친다(고치기). 적던 것이 있으면 false. */
  show: (x: Draft) => boolean;
  /** 올린 상품을 열고 사진을 더한다. 저장은 사람이 누른다. 적던 것이 있으면 false. */
  addTo: (name: string, photos: string[]) => Promise<boolean>;
  /** 손님에게 보낼 소개 글. 가게 링크가 없으면 null. */
  pitch: (name: string) => Promise<string | null>;
};
export function mountGroupBuy(box: HTMLElement, d: GroupBuyDeps): GroupBuy {
  const esc = d.escapeHtml, T = (s: string) => esc(t(s)), F = (s: string, ...a: (string | number)[]) => esc(tf(s, ...a));
  const photo = d.photoUrl || ((cid: string) => `http://127.0.0.1:8790/ipfs/${encodeURI(cid)}`);
  let view: GroupView | null = null, failed = false, draft: Draft | null = null, wasDeadline = "", wasMin = 0, busy = false, writing = false, undo: string | null = null, unsent = false, listed: boolean | null = null;
  let rate: { cur: string; v: number } | null = null, say = "", bad: Problem | null = null;

  const money = (v: unknown, cur: string) => { const n = Number(v) || 0; return cur === "RVN" ? `${n.toLocaleString("en-US", { maximumFractionDigits: 8 })} RVN` : cur === "KRW" ? tf("{0}원", n.toLocaleString("en-US")) : `${n.toLocaleString("en-US")} ${cur}`; };
  const fmtDay = (at: number, more: Intl.DateTimeFormatOptions = {}) => new Intl.DateTimeFormat(document.documentElement.lang || "ko", { month: "short", day: "numeric", weekday: "short", ...more }).format(at);
  const day = (s: string) => validDay(s) ? fmtDay(utc(s), { timeZone: "UTC" }) : "";
  const until = (s: string) => { const n = daysBetween(d.today(), s); return n < 0 ? t("마감했어요") : n === 0 ? t("오늘 밤 12시 마감") : tf("{0}일 남았어요", n); };
  const pic = (cid: string | null | undefined, cls: string) => cid ? `<img class="${cls}" src="${esc(photo(cid))}" alt="" loading="lazy" />` : `<span class="${cls} gb-nopic">${svg(ICON.photo, 28)}</span>`;
  const itemOf = (name: string) => d.items().find((m) => String(m.name || "") === name);
  const rowOf = (name: string | null) => view?.items.find((r) => r.item === name);

  // ── 목록 ──
  function badge(r: Row): [string, string] {
    if (r.refund_due.length) return ["warn", "환불 필요"];
    if (r.all_back && (r.state === "short" || r.state === "done")) return ["", "모두 돌려줬어요"];
    if (r.state === "done") return ["ok", "마감 · 진행해요"];
    if (r.state === "short") return ["", "마감"];
    if (r.state === "full") return ["", "다 팔렸어요"];
    return r.paid_qty >= r.min ? ["ok", "진행 확정"] : ["on", "모으는 중"];
  }
  function card(r: Row): string {
    const it = itemOf(r.item) || {}, cur = String(it.currency || d.shopCurrency()), max = r.paid_qty + r.left, more = Math.max(0, r.min - r.paid_qty);
    // 막대는 손님 화면과 같은 눈금: 모일 때까지는 목표, 모인 뒤에는 전체.
    const goal = more ? r.min : max, pct = Math.min(100, Math.round((r.paid_qty / Math.max(1, goal)) * 100));
    const state = r.refund_due.length ? t("수량이 안 모였어요. 돈을 돌려주세요.") : r.state === "short" ? (r.all_back ? t("받은 돈을 모두 돌려줬어요.") : t("주문 없이 마감했어요.")) : r.state === "full" ? t("대기 신청만 받아요") : more ? tf("{0}개 더 모이면 진행해요", more) : t("진행이 정해졌어요");
    const live = r.state === "open" || r.state === "full", paid = r.orders.filter((o) => !o.refunded).length, [tone, word] = badge(r);
    const refunds = r.refund_due.map((o) => `<li><span>${F("{0}개", o.qty)} · ${esc(money(o.rvn, "RVN"))}<small>${F("주문 {0}", String(o.order).slice(0, 8))}</small></span><button type="button" data-gbr="${esc(o.order)}" data-rvn="${esc(String(o.rvn))}" data-item="${esc(r.item)}">${T("환불 금액 확인하기")}</button></li>`).join("");
    const waits = r.waiting.map((w) => `<li><span><b>${esc(w.name)}</b> ${F("{0}개", w.qty)}<small>${esc(w.contact)}${w.state === "offered" ? ` · ${F("결제 차례예요. {0}까지 결제하라고 연락해 주세요", fmtDay(w.until * 1000, { hour: "numeric", minute: "2-digit" }))}` : ""}</small></span><button type="button" class="ghost" data-gbx="${esc(String(w.id))}">${T("대기 신청 취소")}</button></li>`).join("");
    return `<article class="gb-card${live ? "" : " off"}" data-gbcard="${esc(r.item)}">
      ${pic(it.image, "gb-thumb")}
      <div class="gb-main">
        <span class="gb-badge ${tone}">${T(word)}</span>
        <h3>${esc(r.item)}</h3>
        <div class="gb-price">${esc(money(it.price, cur))}</div>
        <div class="gb-bar" aria-hidden="true"><i style="width:${pct}%"></i></div>
        <div class="gb-line"><b class="${r.refund_due.length ? "warn" : ""}">${esc(state)}</b><span>${more ? F("목표 {0}개 가운데 {1}개 결제", r.min, r.paid_qty) : F("{0}개 가운데 {1}개 결제", max, r.paid_qty)}</span></div>
        <div class="gb-dates">${live ? `${F("{0}까지 주문", day(ymdText(r.deadline)))} · ${esc(until(ymdText(r.deadline)))}` : r.state === "short" ? "" : F("{0} 받기", day(ymdText(r.pickup)))}${more && live && max > r.min ? ` · ${F("모두 {0}개", max)}` : ""}</div>
      </div>
      <div class="gb-acts">${live ? `<button type="button" data-gbshare="${esc(r.item)}">${T("손님에게 알리기")}</button>` : ""}<button type="button" class="ghost" data-gbedit="${esc(r.item)}">${T("고치기")}</button></div>
      ${refunds ? `<div class="gb-more"><h4 class="warn">${T("돌려줄 돈")}</h4><p>${T("한 건씩 금액을 확인하고 돌려주세요. 저절로 나가지 않아요.")}</p><ul>${refunds}</ul></div>` : ""}
      ${waits ? `<div class="gb-more"><h4>${T("자리를 기다리는 분")}</h4><ul>${waits}</ul></div>` : ""}
      ${paid && !refunds ? `<div class="gb-more gb-next"><span>${F("결제한 주문 {0}건", paid)}</span><button type="button" class="ghost" data-gborders>${T("받는 곳·송장 보기")}</button></div>` : ""}
    </article>`;
  }
  function listHtml(): string {
    if (failed) return `<div class="warnbox">${T("공동구매 현황을 읽지 못했어요. 앱을 다시 켜 보세요.")}</div><p><button type="button" class="ghost" data-gbretry>${T("다시 읽기")}</button></p>`;
    if (!view) return `<p class="meta">${T("읽는 중…")}</p>`;
    const order = { short: 2, open: 0, full: 1, done: 3 } as const, rows = [...view.items].sort((a, b) => Number(!a.refund_due.length) - Number(!b.refund_due.length) || order[a.state] - order[b.state] || a.deadline - b.deadline);
    const problems = view.problems.filter((p) => itemOf(p.item)).map((p) => `<div class="warnbox gb-problem"><span><b>${esc(p.item)}</b> ${T(p.why)}</span><button type="button" class="ghost" data-gbedit="${esc(p.item)}">${T("고치기")}</button></div>`).join("");
    const head = `<header class="gb-head"><div><h2>${T("공동구매")}</h2><p>${T("함께 모아서 사는 상품이에요. 정한 수량이 모이면 진행해요.")}</p></div>${rows.length || problems ? `<button type="button" data-gbnew>${svg(ICON.plus, 18)}<span>${T("상품 올리기")}</span></button>` : ""}</header>`;
    const push = unsent ? `<div class="warnbox gb-problem"><span>${T("저장은 했지만 손님 화면에는 아직 못 올렸어요. 가게가 켜져 있는지 확인해 주세요.")}</span><button type="button" data-gbpush>${T("다시 올리기")}</button></div>` : "";
    if (!rows.length && !problems) return `${head}${push}<section class="gb-empty"><img class="gb-ravi" src="/raven-happy.webp" alt="" /><h3>${T("첫 상품을 올려 보세요")}</h3><p class="gb-says">${T("진열은 제가 할게요! 날개로 하느라 조금 삐뚤 수 있어요.")}</p><p>${T("사진 한 장, 가격, 수량만 있으면 돼요. 주문이 들어오면 여기에서 볼 수 있어요.")}</p><button type="button" data-gbnew>${T("상품 올리기")}</button></section>`;
    const sell = rows.some((r) => r.state === "open" || r.state === "full");
    const market = !sell || listed === null ? "" : listed ? `<p class="gb-market on">${T("레이븐볼트 장터에도 보여요. 폰에서 찾아 바로 살 수 있어요.")}</p>` : `<div class="gb-market"><span><b>${T("레이븐볼트 장터에는 아직 안 보여요")}</b><small>${T("가게를 올려 두면 폰을 쓰는 사람도 이 상품을 찾아서 살 수 있어요.")}</small></span><button type="button" class="ghost" data-gblist>${T("장터에 올리기")}</button></div>`;
    const waiting = rows.some((r) => r.state === "full" || r.waiting.length);
    return `${head}${push}${market}${problems}<div class="gb-list">${rows.map(card).join("")}</div>${waiting ? `
      <details class="gb-set"><summary>${T("자리가 났을 때 기다리는 시간")}</summary><p>${T("다 팔린 뒤 자리가 나면 기다리던 분에게 결제 차례가 가요. 이 시간이 지나면 다음 분에게 넘어가요.")}</p><div><input id="gb-window" type="number" min="1" max="336" value="${esc(String(view.window_h || 24))}" aria-label="${T("기다리는 시간")}" /><span>${T("시간")}</span><button type="button" class="ghost" data-gbwin>${T("저장")}</button></div></details>` : ""}`;
  }

  // ── 올리기·고치기 ──
  const DL = [3, 7, 14], PU = [1, 3, 7];
  const chips = (kind: "deadline" | "pickup", list: number[], base: string, now: string) => list.map((n) => { const v = validDay(base) ? addDays(base, n) : ""; return `<button type="button" class="gb-chip${v && v === now ? " on" : ""}" aria-pressed="${!!v && v === now}" data-gbday="${kind}" data-v="${v}">${esc(tf(kind === "deadline" ? "{0}일 뒤" : "마감 {0}일 뒤", n))}</button>`; }).join("");
  const err = (field: Problem["field"]) => `<p class="gb-err" data-gberr="${field}" role="alert">${bad?.field === field ? T(bad.text) : ""}</p>`;
  const menuChoices = () => d.items().filter((m) => !m.group && m.kind !== "pass" && m.kind !== "book" && String(m.name || "").trim());
  const infoRows = (x: Draft) => INFO.filter(([k]) => x.info[k].trim()).map(([k, label]) => `<dt>${T(label)}</dt><dd>${esc(x.info[k].trim())}</dd>`).join("");
  function previewHtml(x: Draft): string {
    const min = Number(x.min) || 1, max = Number(x.max) || 0, info = infoRows(x);
    return `<div class="gb-phone"><div class="gb-ppic">${x.photos.length ? x.photos.map((c) => pic(c, "gb-pimg")).join("") : pic(null, "gb-pimg")}</div>${x.photos.length > 1 ? `<p class="gb-pswipe">${F("사진 {0}장 · 옆으로 넘겨요", x.photos.length)}</p>` : ""}
      <div class="gb-pbody"><b>${x.name.trim() ? esc(x.name.trim()) : `<i>${T("상품 이름")}</i>`}</b><div class="gb-pprice">${Number(x.price) > 0 ? esc(money(x.price, x.currency)) : `<i>${T("가격")}</i>`}</div>
      <div class="gb-pmeta">${min > 1 ? F("{0}개 모이면 진행해요", min) : T("주문하면 바로 진행해요")}${max > 0 ? ` · ${F("모두 {0}개", max)}` : ""}</div>
      <div class="gb-pmeta">${validDay(x.deadline) ? F("{0}까지 주문", day(x.deadline)) : ""}</div><div class="gb-pmeta">${validDay(x.pickup) ? F("{0} 받기", day(x.pickup)) : ""}</div>${x.desc.trim() ? `<p>${esc(x.desc.trim())}</p>` : ""}${info ? `<dl>${info}</dl>` : ""}</div></div>`;
  }
  function rateText(x: Draft): string {
    const n = Number(x.price); if (!(n > 0)) return x.currency === "RVN" ? "" : t("손님은 주문할 때의 값으로 계산한 RVN을 내요.");
    if (!rate || rate.cur !== (x.currency === "RVN" ? "KRW" : x.currency) || !(rate.v > 0)) return x.currency === "RVN" ? t("RVN 값이 바뀌어도 받는 개수는 그대로예요.") : t("손님은 주문할 때의 값으로 계산한 RVN을 내요.");
    return `${x.currency === "RVN" ? tf("지금 약 {0}원이에요. 값이 바뀌어도 받는 개수는 그대로예요.", Math.round(n * rate.v).toLocaleString("en-US")) : tf("지금 약 {0} RVN이에요. 실제 금액은 손님이 주문할 때 정해져요.", Math.round(n / rate.v).toLocaleString("en-US"))} ${t("받은 RVN의 가격은 오르내릴 수 있어요.")}`;
  }
  const minHint = (x: Draft) => Number(x.min) > 1 ? tf("{0}개 이상 결제되면 판매가 정해져요.", Number(x.min)) : t("1개면 주문하는 대로 진행해요. 모아서 팔려면 2개 이상으로 적어 주세요.");
  const photosHtml = (x: Draft) => `${x.photos.map((c, i) => `<span class="gb-ph">${pic(c, "gb-phimg")}${i === 0 ? `<em>${T("대표 사진")}</em>` : `<button type="button" class="gb-first" data-gbfirst="${i}">${T("대표로")}</button>`}<button type="button" class="gb-del" data-gbdelph="${i}" aria-label="${T("사진 빼기")}">${svg(ICON.close, 16)}</button></span>`).join("")}${Array.from({ length: x.up }, () => `<span class="gb-ph gb-wait" role="status">${T("올리는 중…")}</span>`).join("")}${x.photos.length + x.up < MAX_PHOTOS ? `<button type="button" class="gb-addph${x.photos.length + x.up ? "" : " big"}" data-gbphoto>${svg(ICON.photo, 30)}<b>${x.photos.length ? T("사진 더 넣기") : T("사진 넣기")}</b><small>${tf("{0} / {1}", x.photos.length, MAX_PHOTOS)}</small></button>` : ""}`;
  function formHtml(x: Draft): string {
    const pick = !x.from && menuChoices().length ? `<label class="gb-from"><span>${T("기존 상품 불러오기")}</span><select data-gbpick><option value="">${T("새 상품")}</option>${menuChoices().map((m) => `<option value="${esc(String(m.name))}">${esc(String(m.name))}</option>`).join("")}</select></label>` : "";
    const cur = [["KRW", t("원")], ["RVN", "RVN"], ["USD", "USD"], ["JPY", "JPY"], ["EUR", "EUR"]].map(([v, l]) => `<option value="${v}" ${x.currency === v ? "selected" : ""}>${esc(l)}</option>`).join("");
    const must = ` <em class="gb-must">${T("꼭 적기")}</em>`;
    const step = (k: "max" | "min", label: string, hint: string) => `<div class="gb-f"><label for="gb-${k}">${T(label)}${k === "max" ? must : ""}</label><div class="gb-step"><button type="button" class="ghost" data-gbstep="${k}" data-by="-1" aria-label="${T("줄이기")}">−</button><input id="gb-${k}" data-gbk="${k}" inputmode="numeric" maxlength="6" value="${esc(k === "max" ? x.max : x.min)}" placeholder="${T("예: {0}").replace("{0}", k === "max" ? "20" : "10")}" /><button type="button" class="ghost" data-gbstep="${k}" data-by="1" aria-label="${T("늘리기")}">+</button></div><p class="gb-hint" data-gbhint="${k}">${esc(hint)}</p>${err(k)}</div>`;
    const old = x.from !== null && !!itemOf(x.from)?.group, ways = d.ways();
    const note = x.paid > 0 ? F("이미 {0}개를 결제했어요. 가격을 바꾸면 새 주문부터 적용돼요. 날짜나 모이는 수를 바꾸면 결제한 분에게 먼저 알려 주세요.", x.paid) : x.from !== null && !old ? T("공동구매로 바꾸면 마감 뒤에는 이 메뉴를 주문할 수 없어요. 내리면 원래 가격과 개수로 돌아가요.") : "";
    return `<header class="gb-head gb-formhead"><button type="button" class="ghost gb-back" data-gbback aria-label="${T("목록으로")}">${svg(ICON.back)}</button><div><h2>${old ? T("상품 고치기") : T("상품 올리기")}</h2></div>${pick}</header>
    ${note ? `<p class="gb-note">${note}</p>` : ""}<div class="gb-edit"><form class="gb-form" novalidate>
      <div class="gb-f"><label>${T("사진")}</label><div class="gb-photos">${photosHtml(x)}</div><p class="gb-err" data-gbphoto-say role="alert"></p></div>
      <div class="gb-f"><label for="gb-name">${T("상품 이름")}${must}</label><input id="gb-name" data-gbk="name" maxlength="${MAX_NAME}" value="${esc(x.name)}" placeholder="${T("예: 제주 귤 5kg")}" ${x.locked ? "disabled" : ""} />${x.locked ? `<p class="gb-hint">${x.paid ? T("결제한 분이 있어서 이름은 바꿀 수 없어요.") : T("기다리는 분이 있어서 이름은 바꿀 수 없어요.")}</p>` : ""}${err("name")}</div>
      <div class="gb-f"><label for="gb-price">${T("한 개 가격")}${must}</label><div class="gb-pricebox"><input id="gb-price" data-gbk="price" inputmode="decimal" maxlength="14" value="${esc(x.price)}" placeholder="${T("예: {0}").replace("{0}", "25000")}" /><select data-gbk="currency" aria-label="${T("돈 종류")}">${cur}</select></div><p class="gb-hint" data-gbrate>${esc(rateText(x))}</p>${err("price")}</div>
      <div class="gb-two">${step("max", "모두 몇 개까지 파나요", t("다 팔리면 대기 신청만 받아요."))}${step("min", "최소 몇 개 모이면 진행하나요", minHint(x))}</div>
      <div class="gb-f"><label for="gb-deadline">${T("주문 마감일")}</label><div class="gb-days"><span data-gbchips="deadline">${chips("deadline", DL, d.today(), x.deadline)}</span><input id="gb-deadline" type="date" data-gbk="deadline" min="${d.today()}" value="${esc(x.deadline)}" /></div><p class="gb-hint">${T("이날 밤 12시까지 주문을 받아요.")}</p>${err("deadline")}</div>
      <div class="gb-f"><label for="gb-pickup">${T("손님이 받는 날")}</label><div class="gb-days"><span data-gbchips="pickup">${chips("pickup", PU, x.deadline, x.pickup)}</span><input id="gb-pickup" type="date" data-gbk="pickup" min="${esc(x.deadline)}" value="${esc(x.pickup)}" /></div>${ways.length ? `<p class="gb-hint">${F("받는 방법: {0} · 「가게 정보」에서 바꿀 수 있어요.", ways.join(" · "))}</p>` : ""}${err("pickup")}</div>
      ${ways.includes(t("택배")) ? `<div class="gb-f"><label for="gb-ship">${T("택배비")}${must}</label><input id="gb-ship" data-gbinfo="ship" maxlength="${MAX_INFO}" value="${esc(x.info.ship)}" placeholder="${T("예: 가격에 포함, 받을 때 3,500원")}" /><p class="gb-hint">${T("결제할 때 저절로 더해지지 않아요. 여기 적은 말을 손님이 결제 전에 봐요.")}</p>${err("ship")}</div>` : ""}
      <fieldset class="gb-f gb-infos"><legend>${T("상품 정보")}</legend><p class="gb-hint">${T("먹거리를 팔면 원산지와 소비기한을 꼭 적어 주세요. 다른 상품은 비워 둬도 돼요.")}</p><div>${INFO.filter(([k]) => k !== "ship").map(([k, label, ex]) => `<label><span>${T(label)}</span><input data-gbinfo="${k}" maxlength="${MAX_INFO}" value="${esc(x.info[k])}" placeholder="${T(ex)}" /></label>`).join("")}</div></fieldset>
      <div class="gb-f"><div class="gb-deschead"><label for="gb-desc">${T("상품 설명")}</label><button type="button" class="ghost" data-gbwrite ${writing ? "disabled" : ""}>${svg(ICON.pen, 18)}<span>${writing ? T("라비가 쓰는 중…") : T("라비가 써 주기")}</span></button></div><textarea id="gb-desc" data-gbk="desc" rows="5" maxlength="${MAX_DESC}" placeholder="${T("아는 것만 짧게 적어도 돼요. 「라비가 써 주기」를 누르면 라비가 글로 다듬어 줘요.")}">${esc(x.desc)}</textarea><p class="gb-hint gb-wrote" data-gbwrote>${undo !== null ? `<span>${T("라비가 쓴 글이에요. 사실과 맞는지 읽어 보고 고쳐 주세요.")}</span><button type="button" class="ghost" data-gbundo>${T("되돌리기")}</button>` : ""}</p></div>
      <p class="gb-hint">${T("손님은 결제한 뒤 스스로 취소할 수 없어요. 수량이 안 모이면 돈을 돌려주셔야 해요.")}</p>
      <div class="gb-save"><button type="submit" ${busy || x.up ? "disabled" : ""}>${busy ? T("올리는 중…") : old ? T("저장하고 올리기") : T("상품 올리기")}</button>${old && !rowOf(x.from)?.locked ? `<button type="button" class="ghost" data-gbremove>${T("공동구매에서 내리기")}</button>` : ""}<span class="gb-err" data-gbsay role="status">${esc(say)}</span></div>
    </form><aside class="gb-side" aria-label="${T("손님에게 이렇게 보여요")}"><h4>${T("손님에게 이렇게 보여요")}</h4><div data-gbprev>${previewHtml(x)}</div></aside></div>`;
  }

  function paint(focus?: string): void {
    box.innerHTML = draft ? formHtml(draft) : `${listHtml()}<p class="gb-err" data-gbsay role="status">${esc(say)}</p>`;
    if (focus) (box.querySelector(focus) as HTMLElement | null)?.focus();
  }
  /** 적는 중에는 칸을 다시 그리지 않는다 — 다시 그리면 커서를 잃고 적던 글이 끊긴다. 미리보기·안내만 고친다. */
  function soft(): void {
    if (!draft) return;
    const p = box.querySelector("[data-gbprev]"), r = box.querySelector("[data-gbrate]"), m = box.querySelector('[data-gbhint="min"]');
    if (p) p.innerHTML = previewHtml(draft);
    if (r) r.textContent = rateText(draft);
    if (m) m.textContent = minHint(draft);
  }
  function softPhotos(): void {
    if (!draft) return;
    const p = box.querySelector(".gb-photos"), b = box.querySelector<HTMLButtonElement>(".gb-save button[type=submit]");
    if (p) p.innerHTML = photosHtml(draft);
    if (b) b.disabled = busy || draft.up > 0;
    soft();
  }
  function showBad(p: Problem | null): void {
    bad = p;
    box.querySelectorAll<HTMLElement>("[data-gberr]").forEach((e) => { const on = p?.field === e.dataset.gberr; e.textContent = on ? t(p!.text) : ""; });
    if (p) { const el = box.querySelector<HTMLElement>(`#gb-${p.field}`); el?.focus({ preventScroll: true }); el?.scrollIntoView({ block: "center", behavior: "smooth" }); }
  }
  const tell = (text: string) => { say = text; const e = box.querySelector("[data-gbsay]"); if (e) e.textContent = text; };
  async function loadRate(): Promise<void> {
    if (!draft) return; const cur = draft.currency === "RVN" ? "KRW" : draft.currency;
    if (rate?.cur === cur) return soft();
    try { const r = await d.invoke<any>("rvn_rate", { currency: cur }); rate = { cur, v: Number(r?.rate || 0) }; } catch { rate = { cur, v: 0 }; }
    soft();
  }
  function open(x: Draft): void { draft = x; bad = null; say = ""; undo = null; writing = false; paint(); box.scrollIntoView({ block: "start" }); void loadRate(); }
  /** 장부를 지금 것으로 다시 읽는다. 목록을 연 뒤 결제가 들어왔을 수 있다. */
  async function pull(): Promise<void> {
    try { view = await d.invoke<GroupView>("gb_overview", { todayYmd: Number(d.today().replace(/-/g, "")), nowUnix: d.now() }); failed = false; } catch { failed = true; }
  }
  async function edit(name: string): Promise<void> {
    await pull();
    const it = itemOf(name), r = rowOf(name); if (!it) return void refresh();
    wasDeadline = String(it.group?.deadline || ""); wasMin = Number(it.group?.min) || 1;
    open(draftOf(it, d.today(), d.shopCurrency(), r?.paid_qty || 0, r?.waiting.length || 0));
  }
  async function addPhotos(files: File[]): Promise<void> {
    const mine = draft; if (!mine) return;
    const list = files.slice(0, MAX_PHOTOS - mine.photos.length - mine.up), draw = () => { if (draft === mine) softPhotos(); };
    let last = ""; mine.up += list.length; draw();
    for (const f of list) {
      try { const cid = await d.upload(f); if (cid && !mine.photos.includes(cid)) mine.photos.push(cid); } catch (e) { last = d.errText(e); }
      mine.up--; draw();
    }
    const e = draft === mine ? box.querySelector("[data-gbphoto-say]") : null; if (e) e.textContent = last;
  }
  /** 라비가 설명을 쓴다. AI 를 안 쓰는 가게면 적은 것만 모아 틀을 만든다. */
  async function write(): Promise<void> {
    const x = draft; if (!x || writing) return;
    const facts = [[t("상품 이름"), x.name], ...INFO.map(([k, label]) => [t(label), x.info[k]]), [t("상품 설명"), x.desc]].filter(([, v]) => v.trim()).map(([k, v]) => `${k}: ${v.trim()}`).join("\n");
    if (!x.name.trim()) { showBad({ field: "name", text: "상품 이름을 먼저 적어 주세요." }); return; }
    const before = x.desc; writing = true; paintDesc();
    let text: string | null = null, why = "";
    try { text = d.write ? await d.write(facts) : null; } catch (e) { why = d.errText(e); }
    writing = false;
    if (draft !== x) return;
    if (text === null && !why && !before.trim()) text = plainText(x, (label, value) => `${t(label)}: ${value}`);
    if (text?.trim()) { undo = before; x.desc = text.trim().slice(0, MAX_DESC); }
    paintDesc(why || (text ? "" : t("라비가 지금 쉬고 있어요. 「라비」에서 깨우면 글을 다듬어 줘요."))); soft();
  }
  function paintDesc(why = ""): void {
    if (!draft) return;
    const f = document.createElement("div"); f.innerHTML = formHtml(draft);
    for (const s of ["[data-gbwrite]", "[data-gbwrote]"]) { const a = box.querySelector(s), b = f.querySelector(s); if (a && b) a.replaceWith(b); }
    const area = box.querySelector<HTMLTextAreaElement>("#gb-desc"); if (area && area.value !== draft.desc) area.value = draft.desc;
    if (why) { const e = box.querySelector("[data-gbwrote]"); if (e) e.textContent = why; }
  }
  async function save(): Promise<void> {
    if (!draft || busy || draft.up) return;
    const x = draft, items = d.items(); busy = true;
    const stop = (why = "") => { busy = false; if (draft === x) { paint(); if (why) tell(why); if (bad) showBad(bad); } };
    if (x.from !== null) await pull();
    if (draft !== x) { busy = false; return; }
    const row = rowOf(x.from), at = x.from === null ? -1 : items.findIndex((m) => String(m.name || "") === x.from), was = at >= 0 ? items[at] : undefined;
    if (x.from !== null && !was) return stop(t("이 상품이 다른 곳에서 바뀌었어요. 목록에서 다시 열어 주세요."));
    x.paid = row?.paid_qty || 0; x.locked = x.paid > 0 || !!row?.waiting.length;
    if (x.locked && x.name !== x.from) { x.name = x.from!; return stop(t("방금 결제한 분이 있어서 이름은 바꿀 수 없어요. 원래 이름으로 돌려놓았어요.")); }
    bad = draftProblem(x, items, d.today(), wasDeadline, wasMin, d.ways().includes(t("택배"))); if (bad) return stop();
    const g = was?.group, moved = !!g && x.paid > 0 && (g.deadline !== x.deadline || g.pickup !== x.pickup || Number(g.min || 1) !== Number(x.min));
    const keeps = !!row?.refund_due.length && moved && (x.deadline >= d.today() || x.paid >= Number(x.min));
    if (moved && !(await d.sure(keeps ? tf("돌려줄 돈 {0}건이 목록에서 사라지고 공동구매를 계속해요. 결제한 분에게 알렸나요?", row!.refund_due.length) : tf("이미 {0}개를 결제했어요. 바뀐 약속을 결제한 분에게 알렸나요?", x.paid)))) return stop();
    if (draft !== x) { busy = false; return; }
    const next = applyDraft(x, was, d.shopCurrency());
    tell(""); paint();
    const i0 = was ? items.indexOf(was) : -1; if (was && i0 < 0) return stop(t("이 상품이 다른 곳에서 바뀌었어요. 목록에서 다시 열어 주세요."));
    if (was) items[i0] = next; else items.push(next);
    try { unsent = !(await d.commit()); draft = null; say = unsent ? "" : t("올렸어요. 이제 손님에게 알려 보세요."); window.dispatchEvent(new Event("rv-group-saved")); }
    catch (e) { const i = items.indexOf(next); if (i >= 0) { if (was) items[i] = was; else items.splice(i, 1); } say = d.errText(e); }
    busy = false; if (draft) paint(); else await refresh();
  }
  async function remove(): Promise<void> {
    if (!draft || draft.from === null || busy) return;
    const x = draft, items = d.items(); await pull();
    const at = items.findIndex((m) => String(m.name || "") === x.from), was = items[at], row = rowOf(x.from);
    if (!was || draft !== x) return;
    if (row?.locked) { paint(); tell(t("결제한 분이 있어서 내릴 수 없어요.")); return; }
    const waiting = row?.waiting.length || 0;
    if (!(await d.sure([t(x.gbOnly ? "이 상품을 내릴까요? 손님 화면에서 사라져요." : "공동구매에서 내릴까요? 메뉴판에는 원래 가격으로 남아요."), waiting ? tf("기다리는 분 {0}명의 신청도 취소돼요.", waiting) : ""].filter(Boolean).join(" ")))) return;
    busy = true; const put = x.gbOnly ? null : withoutGroup(was, row?.paid_qty || 0);
    if (put) items[at] = put; else items.splice(at, 1);
    try { unsent = !(await d.commit()); draft = null; say = unsent ? "" : t("내렸어요."); }
    catch (e) { if (put) { const i = items.indexOf(put); if (i >= 0) items[i] = was; } else items.splice(at, 0, was); say = d.errText(e); }
    busy = false; if (draft) paint(); else await refresh();
  }
  async function push(): Promise<void> {
    if (busy) return; busy = true;
    try { unsent = !(await d.commit()); say = unsent ? t("아직 못 올렸어요.") : t("손님 화면에 올렸어요."); } catch (e) { say = d.errText(e); }
    busy = false; await refresh();
  }
  async function pitch(name: string): Promise<string | null> {
    const it = itemOf(name), link = it ? await d.link().catch(() => null) : null;
    if (!it || !link) return null;
    return [tf("[공동구매] {0}", name), money(it.price, String(it.currency || d.shopCurrency())), Number(it.group?.min) > 1 ? tf("{0}개 모이면 진행해요", Number(it.group!.min)) : "", tf("{0}까지 주문", day(String(it.group?.deadline || ""))), `${link}#item=${encodeURIComponent(name)}`].filter(Boolean).join("\n");
  }
  async function share(name: string): Promise<void> {
    if (!itemOf(name)) return;
    const text = await pitch(name);
    if (!text) { tell(t("손님에게 보낼 가게 링크가 아직 없어요. 「가게 정보」에서 먼저 켜 주세요.")); return; }
    try { await navigator.clipboard.writeText(text); tell(t("소개 글과 링크를 복사했어요. 채팅방에 붙여 넣으세요.")); } catch { tell(text.split("\n").pop()!); }
  }
  async function publish(x: Draft): Promise<Publish> {
    if (busy) return { ok: false, why: t("다른 상품을 올리는 중이에요. 잠시 뒤 다시 눌러 주세요.") };
    busy = true;
    try {
      await d.freshStock().catch(() => {});
      const items = d.items(), p = draftProblem(x, items, d.today(), "", 0, d.ways().includes(t("택배")));
      if (p) return { ok: false, why: t(p.text), field: p.field };
      const next = applyDraft({ ...x, from: null, locked: false, paid: 0 }, undefined, d.shopCurrency());
      items.push(next);
      try { const live = await d.commit(); unsent = !live; window.dispatchEvent(new Event("rv-group-saved")); return { ok: true, live }; }
      catch (e) { const i = items.indexOf(next); if (i >= 0) items.splice(i, 1); return { ok: false, why: d.errText(e) }; }
    } finally { busy = false; if (!draft) void refresh(); }
  }
  /** 올리기 화면에 적던 글이 있나. 라비가 덮어쓰지 않는다. */
  const typing = () => !!draft && (draft.from !== null || !!draft.name.trim() || !!draft.price || draft.photos.length > 0 || draft.up > 0);

  box.onclick = (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("button"); if (!b || !box.contains(b)) return; const s = b.dataset;
    if ("gbnew" in s) { wasDeadline = ""; wasMin = 0; void d.freshStock().catch(() => {}).then(() => open(emptyDraft(d.today(), d.shopCurrency()))); }
    else if (s.gbedit !== undefined) void edit(s.gbedit);
    else if ("gbback" in s) { if (!busy) { draft = null; say = ""; void refresh(); } }
    else if ("gbretry" in s) void refresh();
    else if ("gbpush" in s) void push();
    else if ("gblist" in s) d.goListing();
    else if (s.gbshare !== undefined) void share(s.gbshare);
    else if ("gborders" in s) d.goOrders();
    else if ("gbremove" in s) void remove();
    else if (s.gbr) d.refund(s.gbr, Number(s.rvn) || 0, String(s.item));
    else if (s.gbx) void (async () => { if (!(await d.sure(t("이 대기 신청을 취소할까요?")))) return; try { await d.invoke("gb_wait_cancel", { id: Number(s.gbx) }); } catch (e) { tell(d.errText(e)); } await refresh(); })();
    else if ("gbwin" in s) void (async () => { const h = Math.floor(Number((box.querySelector("#gb-window") as HTMLInputElement).value) || 24); try { await d.invoke("gb_window_set", { hours: h }); say = t("저장했어요."); await refresh(); } catch (e) { tell(d.errText(e)); } })();
    if (!draft) return;
    if ("gbphoto" in s) { const i = document.createElement("input"); i.type = "file"; i.accept = "image/jpeg,image/png"; i.multiple = true; i.onchange = () => void addPhotos([...(i.files || [])]); i.click(); }
    else if (s.gbdelph) { draft.photos.splice(Number(s.gbdelph), 1); softPhotos(); }
    else if (s.gbfirst) { const [c] = draft.photos.splice(Number(s.gbfirst), 1); draft.photos.unshift(c); softPhotos(); }
    else if ("gbwrite" in s) void write();
    else if ("gbundo" in s) { draft.desc = undo ?? draft.desc; undo = null; paintDesc(); soft(); }
    else if (s.gbstep) { const k = s.gbstep as "max" | "min"; draft[k] = String(Math.max(1, (Math.floor(Number(draft[k])) || 0) + Number(s.by))); (box.querySelector(`#gb-${k}`) as HTMLInputElement).value = draft[k]; if (bad?.field === "max" || bad?.field === "min") showBad(null); soft(); }
    else if (s.gbday && s.v) setDay(s.gbday as "deadline" | "pickup", s.v, true);
  };
  /** 마감일을 옮기면 받는 날도 같은 간격으로 따라간다. 키보드로 치는 날짜 칸은 다시 그리지 않는다. */
  function setDay(k: "deadline" | "pickup", v: string, chip = false): void {
    if (!draft) return;
    if (k === "deadline" && validDay(v)) { const gap = validDay(draft.deadline) && validDay(draft.pickup) ? Math.max(0, daysBetween(draft.deadline, draft.pickup)) : 3; draft.pickup = addDays(v, gap); }
    draft[k] = v;
    if (bad && (bad.field === "deadline" || bad.field === "pickup")) showBad(null);
    const dl = box.querySelector<HTMLInputElement>("#gb-deadline"), pu = box.querySelector<HTMLInputElement>("#gb-pickup");
    if (chip && dl) dl.value = draft.deadline;
    if (pu && (chip || k === "deadline")) { pu.min = draft.deadline; pu.value = draft.pickup; }
    for (const [kind, list, base, now] of [["deadline", DL, d.today(), draft.deadline], ["pickup", PU, draft.deadline, draft.pickup]] as const) { const e = box.querySelector(`[data-gbchips="${kind}"]`); if (e) e.innerHTML = chips(kind, [...list], base, now); }
    if (chip) box.querySelector<HTMLElement>(`[data-gbday="${k}"][data-v="${v}"]`)?.focus();
    soft();
  }
  box.oninput = (ev) => {
    const el = ev.target as HTMLInputElement, k = el.dataset.gbk as keyof Draft | undefined; if (!draft) return;
    if (el.dataset.gbinfo) { draft.info[el.dataset.gbinfo as InfoKey] = el.value; if (bad?.field === el.dataset.gbinfo) showBad(null); return soft(); }
    if (!k || k === "deadline" || k === "pickup") return;
    if (k === "max" || k === "min") el.value = el.value.replace(/\D/g, "");
    if (k === "price") el.value = el.value.replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1");
    (draft as any)[k] = el.value; if (bad && (bad.field === k || ((k === "max" || k === "min") && (bad.field === "max" || bad.field === "min")))) showBad(null);
    if (k === "currency") void loadRate(); else soft();
  };
  box.onchange = (ev) => {
    const el = ev.target as HTMLInputElement; if (!draft) return;
    if ((el.dataset.gbk === "deadline" || el.dataset.gbk === "pickup") && el.value !== draft[el.dataset.gbk]) setDay(el.dataset.gbk, el.value);
    if ("gbpick" in el.dataset) { const it = itemOf(el.value); wasDeadline = ""; wasMin = 0; open(it ? draftOf(it, d.today(), d.shopCurrency(), 0) : emptyDraft(d.today(), d.shopCurrency())); }
  };
  box.onsubmit = (ev) => { ev.preventDefault(); void save(); };

  async function refresh(): Promise<void> {
    if (draft) return; // 적는 중이면 다시 그리지 않는다.
    await pull();
    if (!draft) paint();
    const on = await d.listed().catch(() => null);
    if (on !== listed) { listed = on; if (!draft) paint(); }
  }
  return {
    refresh, publish, pitch,
    show: (x) => { if (busy || typing()) return false; wasDeadline = ""; wasMin = 0; open({ ...x, from: null }); return true; },
    addTo: async (name, photos) => {
      if (busy || typing()) return false;
      draft = null; await edit(name); const x = draft as Draft | null;
      if (!x || x.from !== name) return false;
      x.photos = [...new Set([...x.photos, ...photos])].slice(0, MAX_PHOTOS); paint(); return true;
    },
  };
}
