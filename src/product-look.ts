/*
 * 상품 모습 하나 — 장터의 「자세히」 창과 올리기 전 「사는 사람이 보는 모습」 이 같은 것을 쓴다(2026-12-17).
 * 순서: 표지 → 제목·판매자 → 미리듣기·맛보기 → 설명 → 값·구매. 산 사람 수는 순위 칸에만 적는다. 글자만 그린다(HTML 로 읽지 않는다).
 */
import "./product-buy.css";
import { copyHtml, setCopyText, t, tf } from "./i18n";
import { fmtRvn } from "./amount-ui";
import { KIND_LABEL, kindArt } from "./kind-art";
import { sizeText } from "./lock-ui";
import { miniPlayer } from "./mini-player";
import { openConfirm } from "./confirm-dialog";
import { MUSIC_GENRE_LABELS, type MusicGenre } from "../core/creator/music-genre";
import type { ProductInfo } from "../core/market/product-info";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
export const rvn = (atoms: string) => fmtRvn(Number(atoms) / 1e8);
export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export type Look = Pick<ProductInfo, "kind" | "title" | "intro" | "priceAtoms" | "format" | "sizeBytes" | "downloadDays"> & {
  genre?: MusicGenre | null; /** 가게 주소. 빈 글자 = 내 가게(올리기 미리 보기). */ seller: string; previewSeconds: number | null; /** 표지 다음의 맛보기 그림 수. */ shots: number;
};
/** 순서: 표지 → 제목·판매자 → 미리듣기/맛보기 → 설명 → 값·구매. */
export function lookHtml(p: Look, buy: string): string {
  const meta = [copyHtml(KIND_LABEL[p.kind]), p.genre && p.genre !== "other" ? copyHtml(MUSIC_GENRE_LABELS[p.genre]) : "", esc(p.format.toUpperCase()), esc(sizeText(p.sizeBytes))].filter(Boolean).join(" · ");
  // 창 안에서는 몸통만 움직이고 값·구매는 아래에 붙어 있다(product-buy.css).
  return `<div class="pb-look"><div class="pb-lookbody"><div class="pb-cover" data-pb-slot="0">${kindArt(p.kind)}</div>` +
    `<h3 translate="no">${esc(p.title)}</h3><p class="pb-meta">${meta}</p><p class="pb-meta">${p.seller ? `${copyHtml("판매자")} <span translate="no">${esc(short(p.seller))}</span>` : copyHtml("판매자 · 내 가게")}</p>` +
    (p.previewSeconds ? `<div class="pb-hear"><p class="pb-cap">${copyHtml("미리듣기")}</p><div data-pb-audio="1"></div></div>` : "") +
    (p.shots > 0 ? `<div class="pb-shots" data-pb-shots="${p.shots}"><p class="pb-cap">${copyHtml("맛보기")}</p></div>` : "") +
    (p.intro ? `<p class="pb-intro" translate="no">${esc(p.intro)}</p>` : "") +
    `</div><div class="pb-lookfoot"><div class="pb-price"><b>${esc(rvn(p.priceAtoms))}</b>${p.downloadDays ? `<span class="pb-meta">${esc(tf("{0}일 동안 다시 받을 수 있어요", p.downloadDays))}</span>` : ""}</div>${buy}</div></div>`;
}
export const lookOf = (i: ProductInfo): Look => ({ ...i, seller: i.sellerAddress, previewSeconds: i.preview?.seconds ?? null, shots: Math.max(0, i.images.length - 1) });
const ARROW = (d: string) => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
/** 맛보기 그림 — 한 장을 크게, 좌우로 넘긴다. big = 「크게 보기」를 눌렀을 때(글자를 읽을 크기). */
function shotsView(urls: readonly string[], at: number, onBig: ((at: number) => void) | null): HTMLElement {
  const v = document.createElement("div"); v.className = "pb-view";
  v.innerHTML = `<div class="pb-page"></div><div class="pb-nav">` + (urls.length > 1 ? `<button type="button" class="ghost" data-pb-prev aria-label="${esc(t("앞 그림"))}">${ARROW("M15 5l-7 7 7 7")}</button><span data-pb-count></span><button type="button" class="ghost" data-pb-next aria-label="${esc(t("다음 그림"))}">${ARROW("M9 5l7 7-7 7")}</button>` : "") +
    (onBig ? `<button type="button" class="ghost pb-bigbtn" data-pb-big>${copyHtml("크게 보기")}</button>` : "") + `</div>`;
  const page = v.querySelector<HTMLElement>(".pb-page")!, count = v.querySelector<HTMLElement>("[data-pb-count]");
  const show = (n: number) => {
    at = (n + urls.length) % urls.length;
    const img = new Image(); img.src = urls[at]; img.alt = tf("맛보기 그림 {0}", at + 1); page.replaceChildren(img); page.scrollTop = 0;
    if (count) count.textContent = `${at + 1} / ${urls.length}`;
  };
  v.querySelector<HTMLElement>("[data-pb-prev]")?.addEventListener("click", () => show(at - 1));
  v.querySelector<HTMLElement>("[data-pb-next]")?.addEventListener("click", () => show(at + 1));
  v.querySelector<HTMLElement>("[data-pb-big]")?.addEventListener("click", () => onBig!(at));
  show(at);
  return v;
}
/** 크게 보기: 열린 창 안이면 그 창을 넓혀 그 자리에서, 화면 안이면 창 하나로(앱 잠금·암호 창보다 늘 아래). */
function openBig(host: HTMLElement, urls: readonly string[], at: number) {
  const box = host.closest<HTMLElement>(".cd-box"), back = document.activeElement as HTMLElement | null;
  const fill = (into: HTMLElement, close: () => void) => {
    const v = shotsView(urls, at, null), b = document.createElement("button"); v.classList.add("pb-viewbig");
    b.type = "button"; b.className = "ghost pb-bigbtn"; b.dataset.pbSmall = ""; setCopyText(b, () => t("작게 보기")); b.onclick = close; v.querySelector(".pb-nav")!.append(b); into.append(v); b.focus({ preventScroll: true });
  };
  if (!box) { const d = openConfirm({ title: t("맛보기"), back }); d.box.classList.add("cd-wide"); fill(d.box, () => d.close()); return; }
  const look = box.querySelector<HTMLElement>(".pb-look")!, body = look.querySelector<HTMLElement>(".pb-lookbody")!, layer = document.createElement("div"), top = body.scrollTop;
  look.hidden = true; box.classList.add("cd-wide"); box.append(layer);
  fill(layer, () => { layer.remove(); look.hidden = false; box.classList.remove("cd-wide"); body.scrollTop = top; back?.focus({ preventScroll: true }); });
  box.scrollTop = 0;
}
/** 그림·소리 자리를 채운다. urlOf = 몇 번째 그림 · 미리듣기 → 화면 주소(못 받으면 null). */
export async function fillLook(host: HTMLElement, urlOf: (what: "image" | "preview", index: number) => Promise<string | null>) {
  const jobs = [...host.querySelectorAll<HTMLElement>("[data-pb-slot]")].map(async s => {
    const url = await urlOf("image", Number(s.dataset.pbSlot));
    if (!url) return;
    const img = new Image(); img.alt = ""; img.src = url; s.classList.add("pb-has"); s.style.setProperty("--pic", `url("${url}")`); s.replaceChildren(img);
  });
  const shots = host.querySelector<HTMLElement>("[data-pb-shots]");
  if (shots) jobs.push((async () => {
    const urls = (await Promise.all(Array.from({ length: Number(shots.dataset.pbShots) }, (_, i) => urlOf("image", i + 1)))).filter((u): u is string => !!u);
    if (!urls.length) { shots.hidden = true; return; }
    shots.querySelector(".pb-view")?.remove(); shots.append(shotsView(urls, 0, at => openBig(shots, urls, at)));
  })());
  const a = host.querySelector<HTMLElement>("[data-pb-audio]");
  if (a) jobs.push((async () => {
    const url = await urlOf("preview", 0);
    if (!url) { setCopyText(a, () => t("지금은 미리듣기를 받지 못했어요.")); return; }
    const p = miniPlayer(url, t("미리듣기")); a.replaceChildren(p.node);
    await p.ready.catch(() => setCopyText(a, () => t("지금은 미리듣기를 받지 못했어요.")));
  })());
  await Promise.all(jobs);
}
