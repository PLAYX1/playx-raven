/*
 * 상품 모습 하나 — 장터의 「자세히」 창과 올리기 전 「사는 사람이 보는 모습」 이 같은 것을 쓴다(2026-12-17).
 * 순서: 표지 → 제목·판매자 → 미리듣기·맛보기 → 설명 → 값·구매 → 지난주 산 사람 수. 글자만 그린다(HTML 로 읽지 않는다).
 */
import "./product-buy.css";
import { copyHtml, setCopyText, t, tf } from "./i18n";
import { fmtRvn } from "./amount-ui";
import { KIND_LABEL, kindArt } from "./kind-art";
import { sizeText } from "./lock-ui";
import { MUSIC_GENRE_LABELS, type MusicGenre } from "../core/creator/music-genre";
import type { ProductInfo } from "../core/market/product-info";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
export const rvn = (atoms: string) => fmtRvn(Number(atoms) / 1e8);
export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export type Look = Pick<ProductInfo, "kind" | "title" | "intro" | "priceAtoms" | "format" | "sizeBytes" | "downloadDays"> & {
  genre?: MusicGenre | null; /** 가게 주소. 빈 글자 = 내 가게(올리기 미리 보기). */ seller: string; previewSeconds: number | null; /** 표지 다음의 맛보기 그림 수. */ shots: number; /** 지난주 산 사람 수(확정 집계가 있을 때만). */ buyers?: number | null;
};
/** 순서: 표지 → 제목·판매자 → 미리듣기/맛보기 → 설명 → 값·구매 → 지난주 산 사람 수. */
export function lookHtml(p: Look, buy: string): string {
  const meta = [copyHtml(KIND_LABEL[p.kind]), p.genre && p.genre !== "other" ? copyHtml(MUSIC_GENRE_LABELS[p.genre]) : "", esc(p.format.toUpperCase()), esc(sizeText(p.sizeBytes))].filter(Boolean).join(" · ");
  return `<div class="pb-look"><div class="pb-cover" data-pb-slot="0">${kindArt(p.kind)}</div>` +
    `<h3 translate="no">${esc(p.title)}</h3><p class="pb-meta">${meta}</p><p class="pb-meta">${p.seller ? `${copyHtml("판매자")} <span translate="no">${esc(short(p.seller))}</span>` : copyHtml("판매자 · 내 가게")}</p>` +
    (p.previewSeconds ? `<div class="pb-hear"><p class="pb-cap">${esc(tf("미리듣기 {0}초", p.previewSeconds))}</p><div data-pb-audio="1"></div></div>` : "") +
    (p.shots > 0 ? `<div class="pb-shots"><p class="pb-cap">${copyHtml("맛보기")}</p><div class="pb-strip">${Array.from({ length: p.shots }, (_, i) => `<button type="button" class="pb-shot" data-pb-slot="${i + 1}" aria-label="${esc(tf("맛보기 그림 {0} 크게 보기", i + 1))}"></button>`).join("")}</div></div>` : "") +
    (p.intro ? `<p class="pb-intro" translate="no">${esc(p.intro)}</p>` : "") +
    `<div class="pb-price"><b>${esc(rvn(p.priceAtoms))}</b>${p.downloadDays ? `<span class="pb-meta">${esc(tf("{0}일 동안 다시 받을 수 있어요", p.downloadDays))}</span>` : ""}</div>${buy}` +
    (p.buyers ? `<p class="pb-meta">${esc(tf("지난주 산 사람 {0}명", p.buyers))}</p>` : "") + `</div>`;
}
export const lookOf = (i: ProductInfo, buyers: number | null): Look => ({ ...i, seller: i.sellerAddress, previewSeconds: i.preview?.seconds ?? null, shots: Math.max(0, i.images.length - 1), buyers });
/** 그림·소리 자리를 채운다. urlOf = 몇 번째 그림 · 미리듣기 → 화면 주소(못 받으면 null). */
export async function fillLook(host: HTMLElement, urlOf: (what: "image" | "preview", index: number) => Promise<string | null>) {
  const jobs = [...host.querySelectorAll<HTMLElement>("[data-pb-slot]")].map(async s => {
    const url = await urlOf("image", Number(s.dataset.pbSlot));
    if (!url) { if (s.matches(".pb-shot")) { s.hidden = true; const box = s.closest<HTMLElement>(".pb-shots"); if (box && !box.querySelector(".pb-shot:not([hidden])")) box.hidden = true; } return; }
    const img = new Image(); img.alt = ""; img.src = url; s.replaceChildren(img);
    if (s.matches(".pb-shot")) s.onclick = () => { const big = host.querySelector<HTMLElement>(".pb-cover"); if (big) { const i = new Image(); i.alt = ""; i.src = url; big.replaceChildren(i); big.classList.add("pb-full"); big.scrollIntoView({ block: "nearest" }); } };
  });
  const a = host.querySelector<HTMLElement>("[data-pb-audio]");
  if (a) jobs.push((async () => {
    const url = await urlOf("preview", 0);
    if (!url) { setCopyText(a, () => t("지금은 미리듣기를 받지 못했어요.")); return; }
    const x = new Audio(url); x.controls = true; x.preload = "metadata"; a.replaceChildren(x);
  })());
  await Promise.all(jobs);
}

