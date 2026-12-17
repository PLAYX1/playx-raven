/*
 * 12-07 장터 「중고」 칸 — 폰·웹 지갑이 올린 중고 글을 데스크탑에서도 **보기만** 한다.
 *   (대표 보고: 「모바일에는 나오는데 데스크탑에는 안 보이네」 — 데스크탑에는 중고 글을 읽는 길이 없었다.)
 *
 * 러스트 명령(src-tauri/src/used_listing.rs):
 *   used_browse({limit?}) → [{ id, seller, title, priceRvn, giveaway, status:'open'|'reserved', delivery, category, photos, photo, listedAt, url }]
 *   used_photo({hash})    → { dataUrl } — 카드 첫 사진 하나. 러스트가 받은 바이트의 sha256 이 그 지문과 같을 때만 · 3MB 이하 · JPEG/PNG/WebP 만 준다.
 *   서명 확인 · 같은 글은 가장 새 것 하나 · 내린 글·거래 완료 글 제외는 러스트가 한다(운영 지갑과 같은 규칙).
 *
 * 🔴 읽기 전용: 서명·결제·올리기 없음. 지갑이 잠겨 있어도 보인다.
 * 🔴 사진: 화면은 바깥에 직접 닿지 않는다(CSP 그대로) — 러스트가 준 data: 주소만 그린다. 카드가 보일 때 첫 사진 하나만 청하고,
 *    못 받으면 사진 없는 카드 그대로 둔다(깨진 그림·빈 칸을 두지 않는다). ipfs:// 사진은 지갑도 그리지 않아 여기서도 그리지 않는다.
 * 🔴 누르면 그 글의 공개 주소(https://ravenvault.ex.erci.se/u/<판매자>/<글 번호>)만 기본 브라우저로 연다 —
 *    주소는 답에 적힌 것을 믿지 않고 여기서 판매자·글 번호로 다시 만든다.
 * 🔴 남이 적은 제목은 번역하지 않는다(translate="no") · 글자로만 그린다(esc).
 * 🔴 답의 모양을 믿지 않는다 — 배열이 아니면 빈 목록, 칸이 틀린 줄은 그리지 않는다.
 * 물건이 하나도 없으면 칸째 접는다(빈 칸에 「없어요」를 또 쓰지 않는다 — 장터 화면 규칙). 못 읽었을 때는 칸을 펴고 그렇게 말한다.
 */
import "./used-market.css";
import { t, tf, copyHtml, setCopyText, lang } from "./i18n";

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export interface UsedDeps {
  invoke: Invoke;
  errText: (e: unknown) => string;
  openUrl: (url: string) => Promise<unknown>;
  now?: () => number;
}
export interface UsedItem {
  id: string; seller: string; title: string; priceRvn: string; giveaway: boolean;
  status: "open" | "reserved"; delivery: boolean; photos: number; listedAt: number;
  /** 카드에 그릴 첫 사진의 지문(sha256 64자리 hex) — 없으면 null. */
  photo: string | null;
}
export const USED_SITE = "https://ravenvault.ex.erci.se";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const loc = () => (lang === "zh" ? "zh-CN" : lang === "ko" ? "ko-KR" : lang);

/** 답 한 줄 → 화면이 쓰는 모양. 칸이 하나라도 틀리면 null(지어 넣지 않는다). */
export function normalizeUsed(raw: any): UsedItem | null {
  if (!raw || typeof raw !== "object") return null;
  const { id, seller, title, priceRvn } = raw;
  if (typeof id !== "string" || !/^[a-z0-9_-]{8,64}$/.test(id)) return null;
  if (typeof seller !== "string" || !/^[a-f0-9]{64}$/.test(seller)) return null;
  if (typeof title !== "string" || !title.trim() || [...title].length > 80) return null;
  if (typeof priceRvn !== "string" || !/^(0|[1-9]\d{0,7})(\.\d{1,8})?$/.test(priceRvn)) return null;
  const giveaway = raw.giveaway === true;
  if (giveaway !== (priceRvn === "0")) return null;
  if (raw.status !== "open" && raw.status !== "reserved") return null;
  const photos = Number.isInteger(raw.photos) && raw.photos >= 0 && raw.photos <= 4 ? raw.photos : 0;
  const listedAt = Number.isSafeInteger(raw.listedAt) && raw.listedAt > 0 ? raw.listedAt : 0;
  const photo = typeof raw.photo === "string" && /^[a-f0-9]{64}$/.test(raw.photo) ? raw.photo : null;
  return { id, seller, title: title.trim(), priceRvn, giveaway, status: raw.status, delivery: raw.delivery === true, photos, listedAt, photo };
}
export const usedList = (r: unknown): UsedItem[] => (Array.isArray(r) ? r : []).map(normalizeUsed).filter((x): x is UsedItem => !!x);
/** 그 글의 공개 주소 — 판매자·글 번호로 여기서 만든다(모양은 normalizeUsed 가 이미 봤다). */
export const usedUrl = (l: Pick<UsedItem, "seller" | "id">): string => `${USED_SITE}/u/${l.seller}/${l.id}`;
/** "2000000" → "2,000,000 RVN" · "12.5" → "12.5 RVN" · 나눔은 「나눔」. 소수는 글자 그대로(반올림 없음). */
export function usedPriceText(l: Pick<UsedItem, "priceRvn" | "giveaway">): string {
  if (l.giveaway) return t("나눔");
  const [whole, frac] = l.priceRvn.split(".");
  return `${Number(whole).toLocaleString(loc())}${frac ? `.${frac}` : ""} RVN`;
}
function whenText(sec: number): string {
  if (!sec) return "";
  const d = new Date(sec * 1000);
  return d.toLocaleDateString(loc(), d.getFullYear() === new Date().getFullYear() ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" });
}

const ICON_RELOAD = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>`;

export function usedCardHtml(l: UsedItem, key: string): string {
  const pills = [
    l.status === "reserved" ? `<span class="um-pill um-hold">${copyHtml("예약 중")}</span>` : "",
    l.delivery ? `<span class="um-pill">${copyHtml("택배 가능")}</span>` : "",
  ].join("");
  const when = [whenText(l.listedAt), l.photos ? tf("사진 {0}장", l.photos) : ""].filter(Boolean).map(esc).join(" · ");
  // 사진 자리는 접어 둔다 — 지문이 맞는 사진을 받았을 때만 편다(wirePhotos).
  return `<li class="card um-card" data-um-item="${esc(l.id)}">` +
    (l.photo ? `<div class="um-pic" data-um-pic="${esc(l.photo)}" hidden></div>` : "") +
    (pills ? `<div class="um-top">${pills}</div>` : "") +
    `<h4 translate="no">${esc(l.title)}</h4>` +
    `<p class="um-price">${esc(usedPriceText(l))}</p>` +
    (when ? `<p class="um-when">${when}</p>` : "") +
    `<div class="row um-acts"><button type="button" class="ghost" data-um-open="${esc(key)}" title="${esc(t("기본 브라우저에서 열려요"))}">${copyHtml("웹 지갑에서 보기")}</button></div>` +
    `</li>`;
}

/** 러스트가 준 사진 주소 모양 — data: 사진(JPEG·PNG·WebP)만. 다른 주소는 그리지 않는다. */
export const usedPhotoOk = (v: unknown): v is string => typeof v === "string" && v.length <= 4_200_000 && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(v);

export function mountUsedMarket(host: HTMLElement, deps: UsedDeps) {
  const now = deps.now ?? Date.now;
  host.hidden = true; // 읽기 전에는 접어 둔다 — 물건이 있을 때 펼친다
  host.innerHTML =
    `<div class="um-head"><h3>${copyHtml("중고")}</h3>` +
    `<button type="button" class="ghost um-iconbtn" data-um-reload="1" aria-label="${esc(t("새로 읽기"))}" title="${esc(t("새로 읽기"))}">${ICON_RELOAD}</button></div>` +
    `<p class="um-lede">${copyHtml("폰·웹 지갑에 올라온 중고 물건이에요. 묻고 사는 일은 폰이나 웹 지갑에서 해요.")}</p>` +
    `<p class="meta um-say" role="status"></p>` +
    `<ul class="um-list"></ul>` +
    `<p class="um-foot" hidden>${copyHtml("레이븐볼트는 거래 당사자가 아니에요.")}</p>`;
  const say = host.querySelector<HTMLElement>(".um-say")!;
  const list = host.querySelector<HTMLUListElement>(".um-list")!;
  const foot = host.querySelector<HTMLElement>(".um-foot")!;
  const reload = host.querySelector<HTMLButtonElement>("[data-um-reload]")!;

  // 같은 목록은 1분 안에는 받아 둔 것을 곧바로 보인다(맞교환 칸과 같은 틀). 「새로 읽기」는 늘 처음부터.
  const FRESH_MS = 60_000;
  let cache: { at: number; items: UsedItem[] } | null = null;
  let seq = 0;
  // 받은 사진(지문 → data: 주소 · null = 못 받음). 다시 그릴 때 또 묻지 않는다.
  const pics = new Map<string, string | null>();
  let watcher: IntersectionObserver | null = null;
  function showPic(box: HTMLElement, src: string) {
    const img = document.createElement("img");
    img.alt = ""; img.decoding = "async"; img.draggable = false;
    img.onerror = () => { box.hidden = true; box.replaceChildren(); };
    img.onload = () => { box.hidden = false; };
    img.src = src;
    box.replaceChildren(img);
  }
  async function loadPic(box: HTMLElement) {
    const hash = String(box.dataset.umPic || "");
    if (!/^[a-f0-9]{64}$/.test(hash)) return;
    let src = pics.get(hash);
    if (src === undefined) {
      try { const r = await deps.invoke<{ dataUrl?: unknown }>("used_photo", { hash }); src = usedPhotoOk(r?.dataUrl) ? r.dataUrl : null; } catch { src = null; }
      pics.set(hash, src);
    }
    if (src && box.isConnected) showPic(box, src);
  }
  /** 카드가 화면 가까이 왔을 때 첫 사진 하나만 받는다(지연). */
  function wirePhotos() {
    watcher?.disconnect(); watcher = null;
    const boxes = [...list.querySelectorAll<HTMLElement>("[data-um-pic]")];
    if (!boxes.length) return;
    if (typeof IntersectionObserver !== "function") { boxes.forEach((b) => void loadPic(b)); return; }
    // 접힌 사진 자리는 크기가 0 이라 지켜볼 수 없다 — 그 카드를 지켜본다.
    const byCard = new Map<Element, HTMLElement>();
    for (const b of boxes) { const card = b.closest(".um-card"); if (card) byCard.set(card, b); }
    watcher = new IntersectionObserver((entries, o) => {
      for (const e of entries) if (e.isIntersecting) { o.unobserve(e.target); const b = byCard.get(e.target); if (b) void loadPic(b); }
    }, { rootMargin: "300px" });
    byCard.forEach((_b, card) => watcher!.observe(card));
  }

  /** 칸은 물건이 있거나 못 읽었을 때만 보인다 — 물건이 없으면 칸째 접는다(장터에 「없어요」를 또 쌓지 않는다 · 마주 칸과 같은 틀). */
  async function paint(force = false) {
    const my = ++seq;
    let items: UsedItem[];
    if (!force && cache && now() - cache.at < FRESH_MS) items = cache.items;
    else {
      if (!host.hidden) { list.innerHTML = ""; foot.hidden = true; setCopyText(say, () => t("중고 물건 가져오는 중…")); }
      try {
        items = usedList(await deps.invoke<unknown>("used_browse", { limit: 60 }));
        cache = { at: now(), items };
      } catch (e) {
        if (my !== seq) return;
        list.innerHTML = ""; foot.hidden = true; host.hidden = false;
        // 개발자용 원문(「Error: …」)은 화면에 올리지 않는다.
        const why = deps.errText(e);
        say.innerHTML = `<span class="danger">${copyHtml("중고 물건을 읽지 못했어요.")} ${/\bError\b/.test(why) ? copyHtml("잠시 뒤 다시 눌러 주세요.") : esc(why)}</span>`;
        return;
      }
      if (my !== seq) return;
    }
    host.hidden = !items.length;
    foot.hidden = !items.length;
    say.textContent = "";
    list.innerHTML = items.map((l, i) => usedCardHtml(l, String(i))).join("");
    wirePhotos();
    list.querySelectorAll<HTMLButtonElement>("[data-um-open]").forEach((b) => {
      b.onclick = () => {
        const l = items[Number(b.dataset.umOpen)];
        if (!l) return;
        void deps.openUrl(usedUrl(l)).catch(() => {
          say.innerHTML = `<span class="danger">${copyHtml("브라우저를 열지 못했어요.")}</span> <code translate="no">${esc(usedUrl(l))}</code>`;
        });
      };
    });
  }

  reload.onclick = () => void paint(true);
  return { enter() { void paint(); }, reload() { void paint(true); } };
}
