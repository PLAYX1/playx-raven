/*
 * 장터 첫 화면 「바로 해 보는 게임」 줄 · 전체 목록(더 보기) · 게임 페이지 · 앱 창 안에서 하기 · 한 판 결제. (2026-11-12)
 *
 * 폰·웹 장터(phone/screens/ArcadeMarket.tsx · GamePage.tsx · GameHost.web.tsx)와 같은 규칙:
 *   · 카드에서 가장 큰 글은 게임 제목, 그다음이 단위가 붙은 값(「한 판 1 RVN」). 판매자 확인 여부는 색만이 아니라 글(「확인 판매자」·「일반 판매자」)로도 말한다.
 *   · 장르 칩 = 「전체」 + 게임이 실제로 있는 장르만(둘 이상일 때만 줄을 그린다).
 *   · 게임은 앱 창 안 iframe — sandbox="allow-scripts" 만(같은 출처 권한·팝업·폼·최상위 이동 없음), referrerpolicy no-referrer, allow 비움.
 *     게임에서 듣는 것은 「한 판 넣기」(arcade-credit)와 12-17 「게임 안에서 사기」(arcade-items — id 만) 둘뿐이고, 둘 다 사람이 확인 창에서 눌러야 보낸다. 주소는 arcade-model gameUrl(확인된 게임 길 하나)뿐.
 *   · 🔴 결제는 arcade-pay.ts payArcade 하나: 러스트가 서명 문서로 준비하고, 사람이 확인 창에서 눌러야 보낸다. 자동으로 보내는 길은 없다.
 *     낸 한 판은 게임이 받았다고 확인될 때까지 이용권으로 남는다(게임을 닫거나 앱이 꺼져도 다음에 그 판을 돌려준다).
 *   · 🔴 예시(가짜) 게임을 그리지 않는다. 올라온 게임이 없으면 「아직 올라온 게임이 없어요」.
 *   · 판매자가 적은 글(제목·설명·가게 이름)은 번역하지 않는다(translate="no").
 */
import { isOfficialSeller } from "../core/store/intermediary-notice";
import type { PhonePreset } from "./arcade-upload";
import "./arcade-market.css";
import { t, tf, copyHtml, setCopyText } from "./i18n";
import { marketMoney } from "./desk-v2";
import { fmtRvn } from "./amount-ui";
import { arcadeFirstFree, type ArcadeGenre } from "../core/creator/arcade-product";
import { creditGate, creditMessage, denyMessage, newPlayId, parseGameMessage } from "../core/creator/arcade-credit";
import {
  ArcadeDocError, atomsToRvn, coverUrl, previewUrl, filterByGenre, filterProducts, gameUrl, genreLabel, genresPresent, isResting, noteReach, playsWithoutPay, prepareArcadePay,
  productBlocked, productsFromSources, sortProducts, type ArcadeProduct, type ReachLog,
} from "./arcade-model";
import { docHashOf, itemListener, sellsInside } from "./arcade-items";
import { buyItem, fillRanges, itemsPill, loadTable, paintItemList, readOwned } from "./arcade-items-ui";
import { askReceived, otherHtml, paidLine, parseGot, payArcade, playTicket, showLost, txHtml, unsureHtml, showResult, wireTx, type PayDeps } from "./arcade-pay";

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export interface ArcadeDeps {
  onPaid?: () => void;
  invoke: Invoke;
  ensureUnlocked: (why: string) => Promise<boolean>;
  errText: (e: unknown) => string;
  /** 판매자 기능이 켜졌나 — 켜졌을 때만 「게임 올리기」 단추. */
  canSell?: () => boolean;
  /** 공통 결제 확인 창(src/pay-confirm.ts). 없으면 돈을 묻는 길이 아예 열리지 않는다. */
  confirmPay?: (s: import("./pay-confirm").PaySheet) => Promise<boolean>;
}

/** 판매자 컴퓨터가 꺼져 있어 지금 못 하는 게임 — 이 문구 하나로 말한다(목록·페이지·결제 전 확인). */
export const RESTING_TEXT = "판매자 컴퓨터가 꺼져 있어서 지금은 할 수 없어요";
const reach: ReachLog = new Map();
const restingNow = (p: Pick<ArcadeProduct, "docCid">) => isResting(reach, p.docCid, Date.now());
const restBadge = `<span class="ar-rest">${copyHtml("지금 쉬는 중")}</span>`;

/** 첫 화면 줄에 보이는 카드 수(그 너머는 「더 보기」). */
export const ROW_MAX = 4;
const FRESH_MS = 120_000;

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
const ICON_PAD = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="7" width="19" height="11" rx="5"/><path d="M7.5 10.5v4M5.5 12.5h4"/><circle cx="15.5" cy="11.5" r="1"/><circle cx="18" cy="14" r="1"/></svg>`;
const ICON_CHECK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
const ICON_WARN = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/></svg>`;
/** 그림이 없을 때 표지 색 번호(0~4) — 같은 게임은 늘 같은 색. */
export function toneOf(id: string): number { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 5; }

/** 카드·페이지의 값 글자. 무료 = 「무료」, 아니면 「한 판 1 RVN」(늘 단위와 함께). */
export function priceText(p: Pick<ArcadeProduct, "priceSats">): string {
  return p.priceSats === 0 ? t("무료") : tf("한 판 {0}", fmtRvn(atomsToRvn(p.priceSats)));
}
const sellerLine = (p: ArcadeProduct, card = false) => p.verified
  ? `<span class="ar-ok">${ICON_CHECK}<span>${copyHtml("확인 판매자")}</span></span>`
  : `<span class="ar-unv${card ? " ar-plain" : ""}">${card ? "" : ICON_WARN}<span>${copyHtml("일반 판매자")}</span></span>`;
// 12-21 페이블: 서명에서 되살린 주소(doc.seller)만 — payTo 는 서명자가 적는 칸이라 보지 않는다.
const officialGame = (p: ArcadeProduct) => isOfficialSeller({ payTo: p.doc.seller });
const cardLabel = (p: ArcadeProduct) => {
  const seller = officialGame(p) ? t("레이븐볼트") : [t(p.verified ? "확인 판매자" : "일반 판매자"), p.sellerName].join(" · ");
  return [p.title, priceText(p), seller].join(" · ");
};

/* 이 컴퓨터에만 기억(비밀 아님): 내가 신고한 게임(곧바로 숨김) · 「일반 판매자 게임이에요」를 확인한 게임(첫 결제 전 한 번). */
const HIDE_KEY = "rv-arcade-hidden-v1", NOTICE_KEY = "rv-arcade-noticed-v1";
export function readKeys(k: string): string[] {
  try { const v = JSON.parse(localStorage.getItem(k) || "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= 80).slice(-500) : []; } catch { return []; }
}
export function addKey(k: string, id: string): void { try { localStorage.setItem(k, JSON.stringify([...new Set([...readKeys(k), id])].slice(-500))); } catch { /* 없어도 된다 */ } }
/** 돈이 나갈 수 있는(유료이거나 게임 안에서 파는 것이 있는) 일반 판매자 게임이고 아직 안내를 확인하지 않았으면 true. */
export const needsOpenNotice = (p: Pick<ArcadeProduct, "id" | "verified" | "priceSats"> & Partial<Pick<ArcadeProduct, "doc">>, noticed: readonly string[]) =>
  !p.verified && (p.priceSats > 0 || (!!p.doc && sellsInside({ doc: p.doc }))) && !noticed.includes(p.id);
const REPORT_REASONS: [string, string][] = [["scam", "사기·돈만 받고 안 됨"], ["harmful", "나쁜 내용"], ["copy", "남의 게임을 베낌"], ["other", "기타"]];

/** 표지 그림(있으면). 못 받으면 그림만 숨기고 색 칸·아이콘 자리는 그대로 둔다. */
const coverImg = (p: ArcadeProduct): string => {
  const u = coverUrl(p);
  return u ? `<img class="ar-cover-img" src="${esc(u)}" alt="" loading="lazy" decoding="async">` : "";
};

/** 11-27 판매자가 켠 「첫 판 무료」(유료 게임만 — core arcadeFirstFree). 문서 모양이 틀리면 거짓. */
export function firstFreeOf(p: Pick<ArcadeProduct, "doc">): boolean {
  try { return arcadeFirstFree(p.doc); } catch { return false; }
}
/* 12-17 첫 판을 이 컴퓨터에서 이미 썼나 — 웹 지갑 first-play.ts 와 같은 규칙: 게임 열쇠(판매자 주소/id)만 이 컴퓨터에(비밀 아님). 다시 켜도 남는다. */
const FIRST_KEY = "rv-arcade-first-play-v1";
const firstUsedNow = new Set<string>();
/** 무료 첫 판이 아직 남았나: 서명된 문서가 그렇게 말한 유료 게임 + 이 컴퓨터에서 아직 안 씀. */
export const firstPlayLeft = (p: Pick<ArcadeProduct, "doc" | "id">): boolean => firstFreeOf(p) && !firstUsedNow.has(p.id) && !readKeys(FIRST_KEY).includes(p.id);
/** 첫 판을 썼다고 적는다 — 한 판을 주기 **전에** 부른다(저장을 못 해도 이번에 켜 둔 동안은 한 번만). */
export function markFirstPlay(id: string): void { firstUsedNow.add(id); addKey(FIRST_KEY, id); }
const PAID_SAY = "오락실처럼 한 판마다 넣는 게임이에요. 게임이 「한 판 넣기」를 물으면 그때마다 내가 확인해요. 미리 넣어 두는 돈은 없어요.";
const FIRST_SAY = "두 번째 판부터 게임이 「한 판 넣기」를 물으면 그때마다 내가 확인해요. 미리 넣어 두는 돈은 없어요.";
const firstFreePill = (p: ArcadeProduct) => firstPlayLeft(p) ? `<span class="ar-ff">${copyHtml("첫 판 무료")}</span>` : "";

/** 게임 페이지 큰 그림 — 미리보기 영상이 있으면 표지 위에 영상(소리 없음·반복). 영상을 못 받으면 영상만 숨기고 표지는 그대로. 카드에서는 틀지 않는다. */
export function heroHtml(p: ArcadeProduct): string {
  const v = previewUrl(p), c = coverUrl(p);
  const video = v ? `<video class="ar-hero-video" data-ar-preview="1" muted loop playsinline autoplay preload="metadata"${c ? ` poster="${esc(c)}"` : ""} src="${esc(v)}" aria-hidden="true"></video>` : "";
  return `<div class="ar-hero ar-tone${toneOf(p.id)}">${coverImg(p) || ICON_PAD}${video}</div>`;
}

function wonPrice(p: ArcadeProduct) {
  const rvn = atomsToRvn(p.priceSats);
  return rvn > 0 ? `<small data-tr-rvn="${rvn}">${esc(marketMoney().approximate(rvn))}</small>` : "";
}

export function cardHtml(p: ArcadeProduct, resting = false): string {
  // 12-17 카드에는 경고 그림을 얹지 않는다 — 심사하지 않았다는 안내와 「신고」는 게임 페이지 한 곳에.
  return `<li class="ar-cardwrap"><button type="button" class="ar-card" data-ar-open="${esc(p.id)}" aria-label="${esc(cardLabel(p))}">` +
    `<span class="ar-cover ar-tone${toneOf(p.id)}">${coverImg(p) || ICON_PAD}</span>` +
    `<span class="ar-cbody">` +
    `<span class="ar-title" translate="no">${esc(p.title)}</span>` +
    `<span class="ar-pricerow"><span class="ar-price">${esc(priceText(p))}</span>${wonPrice(p)}${firstFreePill(p)}</span>` +
    (officialGame(p) ? `<span class="ar-shop"><span class="tr-badge">${copyHtml("레이븐볼트")}</span> ${copyHtml(genreLabel(p.genre))}</span>` :
    `<span class="ar-shop"><span translate="no">${esc(p.sellerName)}</span> · ${copyHtml(genreLabel(p.genre))}</span>` +
    `<span class="ar-who">${sellerLine(p, true)}</span>`) +
    (sellsInside(p) ? `<span class="ar-iaprow">${itemsPill(p)}</span>` : "") +
    (resting ? restBadge : "") +
    `</span></button><button type="button" class="ar-round" data-ar-open="${esc(p.id)}" aria-label="${esc(p.title)} · ${esc(t("한 판 하기"))}">${copyHtml("한 판 하기")}</button></li>`;
}

export function mountArcade(page: HTMLElement, host: HTMLElement, deps: ArcadeDeps) {
  let view: "row" | "all" | "game" | "upload" = "row";
  let items: ArcadeProduct[] | null = null;
  let loadedAt = 0;
  let failed = "";
  let genre: ArcadeGenre | "all" = "all";
  let query = "";
  let current: ArcadeProduct | null = null;
  let seq = 0;

  const marketSearch = page.querySelector<HTMLInputElement>("#tr-query")!;
  const filterCards = () => {
    const q = marketSearch.value.trim().toLowerCase();
    host.querySelectorAll<HTMLElement>(".ar-cardwrap").forEach(card => {
      card.hidden = !card.querySelector(".ar-title")!.textContent!.toLowerCase().includes(q);
    });
  };
  marketSearch.addEventListener("input", filterCards);
  host.addEventListener("error", e => {
    const img = e.target;
    if (img instanceof HTMLImageElement && img.classList.contains("ar-cover-img")) {
      img.insertAdjacentHTML("afterend", ICON_PAD);
      img.remove();
    }
  }, true);

  const focus = (on: boolean) => page.classList.toggle("ar-focus", on);

  async function load(force = false) {
    if (!force && items && Date.now() - loadedAt < FRESH_MS) return;
    const my = ++seq;
    failed = "";
    try {
      const r = await deps.invoke<unknown>("arcade_catalog_sources");
      if (my !== seq) return;
      items = sortProducts(productsFromSources(r, { hide: readKeys(HIDE_KEY) }).items);
      loadedAt = Date.now();
    } catch (e) {
      if (my !== seq) return;
      failed = deps.errText(e);
      items = null;
    }
  }

  const chipsHtml = (list: readonly ArcadeProduct[]) => {
    const gs = genresPresent(list);
    if (gs.length < 2) return "";
    const g = genre !== "all" && gs.includes(genre) ? genre : "all";
    return `<div class="ar-chips" role="group" aria-label="${esc(t("장르"))}">` +
      (["all", ...gs] as const).map((x) => `<button type="button" data-ar-genre="${x}" aria-pressed="${x === g}">${copyHtml(x === "all" ? "모든 장르" : genreLabel(x))}</button>`).join("") +
      `</div>`;
  };
  // 12-02 v2: 빈 칸은 상자 없이 한 줄(장터 첫 화면에 「없어요」 상자가 여럿 쌓이지 않게).
  const emptyHtml = () => `<p class="meta ar-empty-line tr-empty" role="status">${copyHtml("아직 올라온 게임이 없어요.")}</p>`;
  const failHtml = () =>
    `<div class="ar-empty" role="status"><p class="ar-empty-title">${copyHtml("게임 목록을 읽지 못했어요")}</p>` +
    `<p class="meta">${esc(failed)}</p><div class="row"><button type="button" class="ghost" data-ar-reload="1">${copyHtml("다시 읽기")}</button></div></div>`;

  const ranges = (root: HTMLElement) => void fillRanges(root, deps.invoke, (id) => items?.find((x) => x.id === id) ?? (current?.id === id ? current : undefined));
  function wire() {
    filterCards();
    ranges(host);
    host.querySelectorAll<HTMLElement>("[data-ar-genre]").forEach((b) => { b.onclick = () => { genre = (b.dataset.arGenre || "all") as ArcadeGenre | "all"; paint(); }; });
    host.querySelectorAll<HTMLElement>("[data-ar-open]").forEach((b) => {
      b.onclick = () => { const p = items?.find((x) => x.id === b.dataset.arOpen); if (p) { current = p; view = "game"; paint(); host.scrollIntoView({ block: "start" }); } };
    });
    host.querySelectorAll<HTMLElement>("[data-ar-reload]").forEach((b) => { b.onclick = () => { setCopyText(b, () => t("가져오는 중…")); void load(true).then(paint); }; });
    host.querySelector<HTMLElement>("[data-ar-upload]")?.addEventListener("click", () => { view = "upload"; paint(); host.scrollIntoView({ block: "start" }); });
    host.querySelector<HTMLElement>("[data-ar-more]")?.addEventListener("click", () => { genre = "all"; query = ""; view = "all"; paint(); host.scrollIntoView({ block: "start" }); });
    host.querySelector<HTMLElement>("[data-ar-back]")?.addEventListener("click", () => { view = view === "game" && cameFromAll ? "all" : "row"; current = null; paint(); });
    const search = host.querySelector<HTMLInputElement>("[data-ar-search]");
    if (search) search.oninput = () => { query = search.value; paintAllList(); };
  }
  let cameFromAll = false;
  function paintRow() {
    focus(false);
    cameFromAll = false;
    const head = (count = 0) => `<div class="ar-head"><h3>${copyHtml("바로 해 보는 게임")}</h3>` +
      (deps.canSell?.() ? `<button type="button" class="ghost ar-more" data-ar-upload="1">${copyHtml("게임 올리기")}</button>` : "") +
      (count > 0 ? `<button type="button" class="link tr-link ar-more" data-ar-more="1">${esc(tf("{0}개 모두 보기", count))} ›</button>` : "") + `</div>`;
    if (items === null && !failed) { host.innerHTML = head() + `<p class="meta" role="status">${copyHtml("게임 가져오는 중…")}</p>`; wire(); return; }
    if (failed) { host.innerHTML = head() + failHtml(); wire(); return; }
    const list = items ?? [];
    if (!list.length) { host.innerHTML = head() + emptyHtml(); wire(); return; }
    const shown = filterByGenre(list, genresPresent(list).includes(genre as ArcadeGenre) ? genre : "all");
    host.innerHTML = head(list.length) + chipsHtml(list) +
      `<ul class="ar-row">${shown.slice(0, ROW_MAX).map((p) => cardHtml(p, restingNow(p))).join("")}</ul>`;
    wire();
  }

  function paintAllList() {
    const box = host.querySelector<HTMLElement>("[data-ar-all]");
    if (!box) return;
    const list = items ?? [];
    const g = genresPresent(list).includes(genre as ArcadeGenre) ? genre : "all";
    const shown = filterProducts(filterByGenre(list, g), query);
    const ok = shown.filter((p) => p.verified), fresh = shown.filter((p) => !p.verified);
    box.innerHTML = !list.length ? emptyHtml()
      : !shown.length ? `<p class="meta" role="status">${copyHtml("찾는 게임이 없어요.")}</p>`
      : (ok.length ? `<h4>${copyHtml("레이븐볼트 확인 판매자")}</h4><ul class="ar-grid">${ok.map((p) => cardHtml(p, restingNow(p))).join("")}</ul>` : "") +
        (fresh.length ? `<h4>${copyHtml("일반 판매자 게임")}</h4><ul class="ar-grid">${fresh.map((p) => cardHtml(p, restingNow(p))).join("")}</ul>` : "");
    box.querySelectorAll<HTMLElement>("[data-ar-open]").forEach((b) => {
      b.onclick = () => { const p = items?.find((x) => x.id === b.dataset.arOpen); if (p) { current = p; cameFromAll = true; view = "game"; paint(); host.scrollIntoView({ block: "start" }); } };
    });
    ranges(box);
  }

  function paintAll() {
    focus(true);
    const list = items ?? [];
    host.innerHTML =
      `<div class="ar-head"><button type="button" class="ghost ar-back" data-ar-back="1">${copyHtml("장터로")}</button><h3>${copyHtml("바로 해 보는 게임")}</h3></div>` +
      (failed ? failHtml() :
        `<input type="search" class="ar-search" data-ar-search="1" maxlength="60" autocomplete="off" spellcheck="false" value="${esc(query)}" placeholder="${esc(t("게임·가게 이름 찾기"))}" aria-label="${esc(t("게임·가게 이름 찾기"))}" />` +
        chipsHtml(list) + `<div data-ar-all="1"></div>`);
    wire();
    paintAllList();
  }

  function paintGame() {
    const p = current;
    if (!p) { view = "row"; paint(); return; }
    focus(true);
    const free = playsWithoutPay(p), first = firstPlayLeft(p);
    const url = gameUrl(p);
    const action = productBlocked(p)
      ? `<p class="ar-note">${copyHtml("레이븐볼트가 막은 게임이에요. 열 수 없어요.")}</p>`
      : !url
      ? `<p class="ar-note">${copyHtml("이 게임은 아직 열 수 없어요(잠긴 게임이거나 게임 주소를 확인하지 못했어요). 돈을 내는 단추도 두지 않아요.")}</p>`
      : `<div class="row ar-acts"><button type="button" data-ar-play="1">${copyHtml(free ? "바로 하기" : first ? "첫 판 무료로 해 보기" : "게임 열기")}</button></div>`;
    host.innerHTML =
      `<div class="ar-head"><button type="button" class="ghost ar-back" data-ar-back="1">${copyHtml(cameFromAll ? "목록으로" : "장터로")}</button></div>` +
      `<article class="ar-page">` +
      heroHtml(p) +
      `<div class="ar-info">` +
      `<h3 translate="no">${esc(p.title)}</h3>` +
      `<div class="ar-big">${esc(priceText(p))}${wonPrice(p)}</div>` +
      action +
      `<div data-ar-step="1"></div>` +
      (restingNow(p) ? `<p class="ar-note">${restBadge} ${copyHtml(RESTING_TEXT)}</p>` : "") +
      `<p class="ar-who">${officialGame(p) ? `<span class="tr-badge">${copyHtml("공식 판매")}</span>` : sellerLine(p)}<span translate="no">${esc(p.sellerName)}</span></p>` +
      `<p class="meta">${esc(tf("{0} · 혼자 하기 · 약 {1}분", t(genreLabel(p.genre)), p.minutes))}</p>` +
      (p.description ? `<p class="ar-desc" translate="no">${esc(p.description)}</p>` : "") +
      (free ? "" : `<p class="meta" data-ar-how="1">${copyHtml(first ? FIRST_SAY : PAID_SAY)}</p>`) +
      (sellsInside(p) ? `<div data-ar-items="1"></div>` : "") +
      // 「확인 판매자」가 심사처럼 읽히지 않게 — 가게 이름 등록일 뿐, 게임 내용은 보지 않는다(11-26 검토).
      // 12-23 목록엔 「레이븐볼트」인데 여기선 「확인하지 않았어요」라 서로 어긋났다 — 같은 판정(서명 주소)을 쓴다.
      (officialGame(p) ? "" : p.verified ? `<p class="meta">${copyHtml("레이븐볼트에 가게 이름을 등록한 판매자예요. 게임 내용은 심사하지 않아요.")}</p>`
        : `<p class="ar-note">${copyHtml("누구나 비용 없이 올릴 수 있는 일반 판매자 게임이에요. 레이븐볼트가 판매자를 확인하지 않았어요.")}</p>`) +
      (p.assetName ? `<details class="ar-detail"><summary>${copyHtml("자세한 정보")}</summary><p class="meta">${copyHtml("공개 장부에 등록된 이름")} <code translate="no">${esc(p.assetName)}</code></p></details>` : "") +
      `<div class="row ar-report-row"><button type="button" class="ghost ar-report" data-ar-report="1">${copyHtml("신고")}</button></div>` +
      `<div data-ar-report-box="1"></div>` +
      `</div></article>` +
      `<div class="ar-stage" data-ar-stage="1" hidden></div>`;
    wire();
    const inside = host.querySelector<HTMLElement>("[data-ar-items]");
    if (inside) void paintItemList(inside, deps.invoke, p);
    const pv = host.querySelector<HTMLVideoElement>("[data-ar-preview]");
    if (pv) { pv.addEventListener("error", () => { pv.hidden = true; }); pv.muted = true; void pv.play?.()?.catch(() => { /* 자동 재생 막힘 — 표지 그대로 */ }); }
    host.querySelector<HTMLElement>("[data-ar-play]")?.addEventListener("click", (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      if (!officialGame(p) && needsOpenNotice(p, readKeys(NOTICE_KEY))) askOpenNotice(p, () => void openGame(p, btn)); else void openGame(p, btn);
    });
    host.querySelector<HTMLElement>("[data-ar-report]")?.addEventListener("click", () => openReport(p));
  }

  /** 유료 일반 판매자 게임의 첫 결제 전 한 번 — 「일반 판매자 게임이에요」를 눌러 확인해야 연다. */
  function askOpenNotice(p: ArcadeProduct, go: () => void) {
    const step = host.querySelector<HTMLElement>("[data-ar-step]");
    if (!step) return;
    step.innerHTML = `<div class="ar-confirm ar-open-notice" role="alertdialog" aria-label="${esc(t("일반 판매자 게임이에요"))}">` +
      `<h4>${ICON_WARN}<span>${copyHtml("일반 판매자 게임이에요")}</span></h4>` +
      `<p class="meta">${copyHtml("누구나 올릴 수 있는 게임이에요. 레이븐볼트가 판매자를 확인하지 않았어요.")}</p>` +
      `<div class="row"><button type="button" data-ar-notice-ok="1">${copyHtml("알겠어요")}</button><button type="button" class="ghost" data-ar-notice-no="1">${copyHtml("그만두기")}</button></div></div>`;
    step.querySelector<HTMLElement>("[data-ar-notice-no]")!.onclick = () => { step.innerHTML = ""; };
    const ok = step.querySelector<HTMLButtonElement>("[data-ar-notice-ok]")!;
    ok.onclick = () => { addKey(NOTICE_KEY, p.id); step.innerHTML = ""; go(); };
    ok.focus();
  }

  /** 「신고」 — 「문제 알리기」와 같은 길(report_send → px_bug_reports, category counterparty). 공개 값만 싣는다. 보내면 이 컴퓨터에서 곧바로 숨긴다. */
  function openReport(p: ArcadeProduct) {
    const box = host.querySelector<HTMLElement>("[data-ar-report-box]");
    if (!box) return;
    let reason = "";
    box.innerHTML = `<div class="ar-confirm" role="group" aria-label="${esc(t("신고 이유"))}"><h4>${copyHtml("신고 이유")}</h4>` +
      `<div class="ar-chips">${REPORT_REASONS.map(([k, label]) => `<button type="button" data-ar-rep="${k}" aria-pressed="false">${copyHtml(label)}</button>`).join("")}</div>` +
      `<p class="meta">${copyHtml("신고하면 이 게임은 내 화면에서 곧바로 숨겨져요. 레이븐볼트가 살펴보고 모두에게서 숨길 수 있어요.")}</p>` +
      `<div class="row"><button type="button" data-ar-rep-go="1" disabled>${copyHtml("신고하기")}</button><button type="button" class="ghost" data-ar-rep-no="1">${copyHtml("취소")}</button></div>` +
      `<p class="meta" data-ar-rep-say="1" role="status"></p></div>`;
    const go = box.querySelector<HTMLButtonElement>("[data-ar-rep-go]")!, say = box.querySelector<HTMLElement>("[data-ar-rep-say]")!;
    box.querySelectorAll<HTMLButtonElement>("[data-ar-rep]").forEach((b) => {
      b.onclick = () => { reason = String(b.dataset.arRep); box.querySelectorAll("[data-ar-rep]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); go.disabled = false; };
    });
    box.querySelector<HTMLElement>("[data-ar-rep-no]")!.onclick = () => { box.innerHTML = ""; };
    go.onclick = async () => {
      if (!reason) return;
      go.disabled = true;
      setCopyText(say, () => t("보내는 중…"));
      try {
        const r = await deps.invoke<any>("report_send", {
          title: `[오락실 신고] ${reason}`,
          description: `[오락실 신고] ${reason} · ${p.verified ? "확인 판매자" : "일반 판매자"} · 게임 ${p.id}${p.sellerNpub ? ` · npub ${p.sellerNpub}` : ""}`,
          category: "counterparty", screen: "arcade",
          // 12-07 판매자 npub 도 — 대표가 서명된 차단 목록(kind npub)에 그대로 옮겨 적을 수 있게(공개 값).
          context: { kind: "arcade-report", reason, game: p.id, doc_cid: p.docCid, listing: p.listing, seller: p.doc.seller, ...(p.sellerNpub ? { npub: p.sellerNpub } : {}), lang: document.documentElement.lang || "" },
          attachLog: false,
        });
        addKey(HIDE_KEY, p.id);
        items = (items ?? []).filter((x) => x.id !== p.id);
        session?.close();
        view = cameFromAll ? "all" : "row"; current = null; paint();
        const where = host.querySelector<HTMLElement>(".ar-head");
        where?.insertAdjacentHTML("afterend", `<p class="ok" role="status">${esc(r?.sent ? t("신고했어요. 이 게임은 내 화면에서 숨겨졌어요.") : t("지금 인터넷이 안 닿아 이 컴퓨터에 넣어 뒀어요. 다음에 켤 때 저절로 가요. 이 게임은 내 화면에서 숨겨졌어요."))}</p>`);
      } catch (e) { go.disabled = false; say.innerHTML = `<span class="danger">${esc(deps.errText(e))}</span>`; }
    };
  }

  /** 지금 할 수 있나 — 결과를 기억해 목록에 「지금 쉬는 중」을 붙인다. 오류 = 못 함. */
  async function reachNow(p: ArcadeProduct): Promise<boolean> {
    let ok = false;
    try { ok = await deps.invoke<boolean>("arcade_entry_reachable", { docCid: p.docCid, entry: p.entry }) === true; } catch { ok = false; }
    noteReach(reach, p.docCid, ok, Date.now());
    return ok;
  }

  /** 첫 판을 쓴 뒤: 열린 게임은 그대로 두고 표시만 값으로 바꾼다. */
  function showPaidFromNow() {
    const how = host.querySelector<HTMLElement>("[data-ar-how]"), play = host.querySelector<HTMLElement>("[data-ar-play]");
    if (how) how.innerHTML = copyHtml(PAID_SAY);
    if (play) play.innerHTML = copyHtml("게임 열기");
  }

  /** 지금 열린 게임 판(한 화면에 하나). 닫으면 듣기도 끝난다. */
  let session: { close(): void } | null = null;

  /**
   * 앱 창 안에서 게임을 연다(무료·유료 같음). 돈은 게임이 「한 판 넣기」를 물을 때마다 그 자리에서 사람이 확인한다(arcade-credit v1).
   * 유료는 먼저 문서를 다시 확인하고 시작 파일이 닿는지 본다 — 못 받는 게임은 열지 않는다(돈을 내고 못 하는 일이 없게).
   */
  async function openGame(p: ArcadeProduct, btn?: HTMLButtonElement) {
    const stage = host.querySelector<HTMLElement>("[data-ar-stage]");
    const step = host.querySelector<HTMLElement>("[data-ar-step]");
    const url = gameUrl(p);
    if (!stage || !step || !url) return;
    const free = playsWithoutPay(p);
    const confirmPay = deps.confirmPay;
    let plan: ReturnType<typeof prepareArcadePay> | null = null;
    if (!free) {
      try { plan = prepareArcadePay(p); } catch (e) {
        step.innerHTML = `<p class="danger">${copyHtml("상품 문서를 다시 확인하지 못해 결제를 준비하지 않았어요.")}</p>`;
        console.warn("arcade-pay", e instanceof ArcadeDocError ? e.code : e);
        return;
      }
    }
    // 게임은 판매자 컴퓨터에 산다 — 문서와 시작 파일을 게임 판이 쓰는 그 길로 짧게 받아 본다(무료·유료 같음).
    if (btn) btn.disabled = true;
    setCopyText(step, () => t("게임 파일을 받을 수 있는지 확인하는 중…"));
    const reachable = await reachNow(p);
    if (btn) btn.disabled = false;
    if (current !== p || !step.isConnected) return;
    if (!reachable) {
      step.innerHTML = `<p class="danger">${copyHtml(RESTING_TEXT)}</p><p class="meta">${copyHtml("돈은 받지 않았어요. 나중에 다시 눌러 주세요.")}</p>`;
      return;
    }
    // 12-17 게임 안에서 파는 값표를 먼저 받아 둔다(게임이 열리자마자 「가졌나」를 물어도 바로 답하게). 못 받으면 파는 것 없이 연다.
    const table = confirmPay ? await loadTable(deps.invoke, p) : null;
    if (current !== p || !stage.isConnected) return;
    step.innerHTML = "";
    session?.close();
    // 게임이 열린 동안에는 게임 이름·닫기·게임만 보인다(상세와 장터 머리는 접고, 닫으면 돌아온다).
    page.classList.add("ar-playing");
    stage.hidden = false;
    stage.innerHTML = `<div class="ar-stage-bar"><b translate="no">${esc(p.title)}</b><button type="button" class="ghost" data-ar-close="1">${copyHtml("게임 닫기")}</button></div>` +
      `<div class="ar-coin" data-ar-coin="1" hidden></div>`;
    const frame = document.createElement("iframe");
    frame.title = p.title;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.setAttribute("allow", "");
    frame.className = "ar-frame";
    frame.src = url;
    stage.appendChild(frame);
    stage.insertAdjacentHTML("beforeend", `<div data-ar-receipt="1"></div>`);
    const coin = stage.querySelector<HTMLElement>("[data-ar-coin]")!;
    const gate = creditGate();
    /** 참 = 게임 창에 실제로 보냈다. */
    const reply = (m: unknown): boolean => { const w = frame.contentWindow; if (!w || session !== me) return false; try { w.postMessage(m, "*"); return true; } catch { return false; } };
    // 게임 안에서 사기(rv-app-item): 게임은 id 만 · 값은 확인된 값표에서만 · 한 판 넣기와 겹치지 않는다(결제 창은 한 번에 하나).
    const shop = itemListener({
      target: () => frame.contentWindow, items: () => table, otherPaying: () => gate.asking,
      holds: async (id) => (await readOwned(deps.invoke, p, table!)).has(id),
      buy: async (item) => {
        const a = await buyItem(p, table!, item, pay);
        if (a.owned) deps.onPaid?.();
        const inside = host.querySelector<HTMLElement>("[data-ar-items]");
        if (inside && (a.owned || a.reason === "unavailable")) void paintItemList(inside, deps.invoke, p);
        return a;
      },
    });
    const pay: PayDeps = { invoke: deps.invoke, ensureUnlocked: deps.ensureUnlocked, errText: deps.errText, confirmPay: confirmPay ?? (async () => false), say: coin, alive: () => session === me };
    // 낸 한 판(이용권)은 게임이 받았다고 확인된 뒤에만 정리한다 — arcade-pay playTicket.
    const ticket = playTicket((txid) => deps.invoke<string>("arcade_give", { productKey: p.id, txid }), (txid) => deps.invoke("arcade_sent", { productKey: p.id, txid }), (txid, how) => deps.invoke("arcade_ack", { productKey: p.id, txid, how }));
    const start = (id: string): boolean => { if (session !== me) return false; gate.grant(id); return reply(creditMessage(id)); };
    /** 돈을 받지 않는 판(무료 게임 · 첫 판) — 판 번호는 여기서 만든다. */
    const grantFree = () => start(newPlayId((n) => crypto.getRandomValues(new Uint8Array(n))));
    /** 낸 한 판 — 판 번호는 거래마다 하나로 러스트가 정해 둔 것. */
    const grantPaid = async (txid: string) => { await ticket.hand(txid, start); };
    const onMessage = (e: MessageEvent) => {
      // 🔴 이 게임 iframe 이 보낸 것만(sandbox 라 origin 은 'null'). 다른 창·다른 모양은 조용히 무시.
      if (e.source !== frame.contentWindow || e.origin !== "null") return;
      shop.handle(e);
      const got = parseGot(e.data);
      if (got) { ticket.got(got); return; }
      const m = parseGameMessage(e.data);
      if (!m) return;
      if (m.kind === "over") { gate.over(m.playId); ticket.got(m.playId, "over"); return; }
      if (shop.buying) { reply(denyMessage("busy")); return; }
      const ok = gate.ask(Date.now());
      if (ok !== "ok") { reply(denyMessage(ok)); return; }
      if (free) { gate.settle(); grantFree(); return; }
      // 12-17 「첫 판 무료」: 먼저 썼다고 적고 한 판을 준다. 돈을 묻는 길(payPlay)에는 들어가지 않는다. plan 이 있다 = 서명된 문서를 방금 다시 확인했다.
      if (plan && firstPlayLeft(p)) { markFirstPlay(p.id); gate.settle(); grantFree(); showPaidFromNow(); return; }
      // 🔴 확인 창을 띄우기 전에 한 번 더 — 게임을 연 사이 판매자 컴퓨터가 꺼졌으면 돈을 받지 않는다.
      coin.hidden = false;
      setCopyText(coin, () => t("게임 파일을 받을 수 있는지 확인하는 중…"));
      // 같은 게임 창이 다음 판을 물었다 = 앞 판은 받았다. 그것을 적기 전에는 새 판을 팔지 않는다.
      void ticket.next().then(async (clean) => {
        if (session !== me) { gate.settle(); return; }
        if (!clean) { showResult(coin, `<p class="danger">${copyHtml("앞 판을 적어 두지 못해 새 판을 넣지 않았어요. 돈은 받지 않았어요. 잠시 뒤 다시 눌러 주세요.")}</p>`); gate.settle(); reply(denyMessage("failed")); return; }
        const ok = await reachNow(p);
        if (session !== me) { gate.settle(); return; }
        if (!ok) {
          coin.innerHTML = `<p class="danger">${copyHtml(RESTING_TEXT)}</p><p class="meta">${copyHtml("돈은 받지 않았어요. 나중에 다시 눌러 주세요.")}</p>`;
          gate.settle(); reply(denyMessage("failed")); return;
        }
        await payPlay(p, plan!, pay, { grant: grantPaid, deny: (why) => reply(denyMessage(why)), settle: () => gate.settle(), open: () => session === me });
      });
    };
    window.addEventListener("message", onMessage);
    const close = () => { shop.stop(); ticket.stop(); page.classList.remove("ar-playing"); window.removeEventListener("message", onMessage); stage.innerHTML = ""; stage.hidden = true; if (session === me) session = null; };
    const me = { close };
    session = me;
    stage.querySelector<HTMLElement>("[data-ar-close]")!.onclick = close;
    stage.scrollIntoView({ block: "start" });
  }

  /**
   * 「한 판 넣기」 — 사람이 확인 창에서 누를 때만 보낸다(자동 결제·미리 넣기 없음). 앞서 내고 시작하지 못한 판이 있으면 묻지 않고 그 판을 돌려준다.
   * 🔴 보내는 동안 게임이 닫혔으면 판을 주지 않는다 — 이용권이 남아 다음에 돌려받는다.
   */
  async function payPlay(p: ArcadeProduct, plan: ReturnType<typeof prepareArcadePay>, pay: PayDeps, g: { grant(txid: string): Promise<void>; deny(why: "declined" | "failed"): void; settle(): void; open(): boolean }) {
    const coin = pay.say, hide = () => { coin.hidden = true; coin.innerHTML = ""; };
    const ask = () => payArcade({ docCid: plan.docCid, docHash: docHashOf(p), itemId: null, title: p.title, payTo: plan.payTo, priceAtoms: String(plan.priceAtoms), sellerAtoms: String(plan.sellerAtoms), feeAtoms: String(plan.feeAtoms) },
      pay, { title: "한 판 넣기", payToName: p.sellerName, payToVerified: p.verified, image: coverUrl(p) });
    let r = await ask();
    // 두 번 건넸는데 게임이 받았다고 하지 않은 판 — 사람이 답한다. 「받았어요」면 적고 새 판으로, 「다시 열기」면 그 판을 다시 준다(돈은 다시 내지 않는다).
    while (r.kind === "ask" && g.open()) {
      const { txid } = r, received = await askReceived(coin, txid);
      if (!g.open()) break;
      if (!received) { r = { kind: "have", txid }; break; }
      try { await pay.invoke("arcade_ack", { productKey: p.id, txid, how: "said" }); } catch (e) { r = { kind: "failed", say: pay.errText(e) }; break; }
      r = await ask();
    }
    const step = host.querySelector<HTMLElement>("[data-ar-step]"), here = current === p && !!step;
    if (r.kind === "paid") deps.onPaid?.();
    if (r.kind === "paid" || r.kind === "have") {
      // 건네기까지 끝나야 다음 물음을 받는다(받는 중에 새 판을 주지 않는다).
      if (g.open()) {
        hide();
        try { await g.grant(r.txid); } catch (e) { g.settle(); if (g.open()) { showResult(coin, `<p class="danger">${esc(pay.errText(e))}</p>${txHtml(r.txid)}`); g.deny("failed"); } return; }
      }
      g.settle();
      if (here) {
        const html = `<div class="ar-done"><p class="ok">${copyHtml(!g.open() ? "낸 한 판은 남아 있어요. 다음에 게임에서 「한 판 넣기」를 누르면 다시 내지 않고 시작해요." : r.kind === "have" ? "앞서 낸 한 판으로 시작해요. 이번에는 다시 내지 않았어요." : "넣었어요. 한 판 시작해요.")}</p>` +
          (r.kind === "paid" ? paidLine({ title: `${r.title} · ${t("한 판")}`, total: r.total }) : "") + txHtml(r.txid) + `</div>`;
        // 게임이 열려 있으면 게임 아래에, 닫으면 상세에 남는다.
        for (const box of [step!, host.querySelector<HTMLElement>("[data-ar-receipt]")]) if (box) { box.innerHTML = html; wireTx(box); }
      }
      return;
    }
    g.settle();
    if (!g.open() || r.kind === "ask") return;
    if (r.kind === "lost") { showLost(coin, r.retire, pay.errText); g.deny("failed"); return; }
    if (r.kind === "declined") { hide(); g.deny("declined"); return; }
    showResult(coin, r.kind === "other" ? otherHtml(r.txid) : r.kind === "unsure" ? unsureHtml(r.txid, "이미 나갔다면 다음 「한 판 넣기」 때 다시 내지 않고 그 돈으로 시작해요.") : `<p class="danger">${esc(r.say)}</p>`);
    g.deny("failed");
  }

  let preset: PhonePreset | undefined;
  function paintUploadView() {
    focus(true);
    const pre = preset; preset = undefined;
    void import("./arcade-upload").then(({ paintUpload }) => {
      if (view !== "upload") return;
      paintUpload(host, deps, {
        existing: items ?? [],
        onBack: () => { view = "row"; paint(); },
        onPublished: () => { loadedAt = 0; },
        preset: pre,
      });
    });
  }

  function paint() {
    if (view !== "game") session?.close();
    if (view === "game") paintGame();
    else if (view === "all") paintAll();
    else if (view === "upload") paintUploadView();
    else paintRow();
  }

  return {
    /** 장터 화면에 들어올 때. 늘 첫 화면(줄)부터. */
    enter() { view = "row"; current = null; paint(); void load().then(() => { if (view === "row") paint(); }); },
    /** 「새로 읽기」 — 목록을 처음부터. */
    refresh() { void load(true).then(paint); },
    /** 「게임 올리기」(판매자) 화면으로 — 「바로 팔기」 안내에서도 연다. */
    upload(p?: PhonePreset) { preset = p; view = "upload"; current = null; paint(); },
  };
}
