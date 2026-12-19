/**
 * 사기 전에 보는 상품 정보(12-17) — 서명이 확인된 **지금 판** 문서에서 화면에 보일 값만 뽑는다. 폰·웹·데스크탑이 같이 쓴다.
 * 보이는 순서: 표지 → 제목·판매자 → 미리보기 → 설명 → 값·구매 단추 → (확정 순위에 있을 때만) 지난주 산 사람 수.
 * 소개 글 칸 = x.translations[언어].description(데스크탑·지갑이 올릴 때 쓰는 칸) → 없으면 x.description. HTML 로 읽지 않는다(글자 그대로).
 * 순수 함수.
 */
import { isSongFormat } from '../creator/download-terms';
import { musicGenreOfDoc, type MusicGenre } from '../creator/music-genre';
import type { VerifiedProductLock } from '../creator/product-lock';
import { lockDownloadDays } from '../creator/product-lock-shape';
import { extOf } from '../creator/limits';
import { translationsProblem, creditOf, type SongCredit } from '../creator/product-translations';
import { CONTROL_CHARS } from '../creator/tool-name';
import { hasScreenBannedWord } from '../ravi/draft-bundle';
import { isCoinTradeText } from '../store/coin-trade';
import { imageRefsOf, lyricsRefOf, previewRefOf, type PreviewRef } from '../media/product-media';
import type { SongLyricsRef } from '../media/song-extras';
import { pickListingText, productTranslationsOf } from './listing-translations';
import type { ChartKind } from './music-chart';

export const PRODUCT_INTRO_MAX = 300;
/** 링크·코인 주소(라비 도구의 LINK_LIKE 와 같은 뜻 + 흔한 도메인·다른 코인 주소). */
const LINK = /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\b(?:raven|ravencoin|bitcoin|javascript|data|mailto|tel|sms):|\b[a-z0-9-]{2,}\.(?:com|net|org|io|kr|me|gg|xyz|app|link|shop|site|co)\b)/i;
const ADDRESS = /(?:\b[Rr][1-9A-HJ-NP-Za-km-z]{25,34}\b|\b(?:bc1|tb1)[a-z0-9]{20,80}\b|\b0x[0-9a-f]{40}\b|\b[13][1-9A-HJ-NP-Za-km-z]{25,34}\b|\bnpub1[02-9ac-hj-np-z]{20,}\b)/i;
export type IntroProblem = 'shape' | 'link' | 'address' | 'banned' | 'coin-trade';
/** 소개 글 검사 — 올리기 전에도, 보이기 전에도 같은 규칙. 문제가 없으면 null. */
export function introProblem(text: unknown): IntroProblem | null {
  if (typeof text !== 'string' || [...text].length > PRODUCT_INTRO_MAX || CONTROL_CHARS.test(text)) return 'shape';
  const t = text.normalize('NFKC');
  if (LINK.test(t)) return 'link';
  if (ADDRESS.test(t)) return 'address';
  if (isCoinTradeText(t)) return 'coin-trade';
  return hasScreenBannedWord(t) ? 'banned' : null;
}
/** 이 화면 언어의 소개 글. 규칙에 걸리면 그 글은 건너뛴다(고쳐 보이지 않는다). 없으면 null. */
export function productIntroOf(doc: { x?: unknown }, lang: string): string | null {
  const x = (doc.x ?? {}) as { translations?: Record<string, { description?: string }>; description?: unknown };
  const tr = x.translations !== undefined && translationsProblem(x.translations) === null ? x.translations! : {};
  for (const t of [tr[lang]?.description, x.description, tr.ko?.description, tr.en?.description, ...Object.values(tr).map(v => v.description)]) {
    if (typeof t === 'string' && t.trim() && introProblem(t.trim()) === null) return t.trim();
  }
  return null;
}

export type ProductInfo = {
  productId: string; docHash: string; kind: ChartKind; title: string; priceAtoms: string; seller: string; sellerAddress: string;
  genre: MusicGenre | null; intro: string | null;
  /** media 칸의 번호들(첫 장이 표지). 책은 나머지가 맛보기 쪽, 파일은 화면 그림. */
  images: readonly { index: number; sha256: string }[];
  preview: PreviewRef | null; lyrics: SongLyricsRef | null; credit: SongCredit | null;
  /** 파일 형식(mp3·pdf …)과 잠그기 전 크기 · 구매 뒤 다시 받을 수 있는 날 수. */
  format: string; sizeBytes: number; downloadDays: number | null;
};
export function productInfoOf(v: VerifiedProductLock, lang: string, rejectTitle?: Parameters<typeof productTranslationsOf>[1]): ProductInfo {
  const f = v.holder.lock.files[0] as { path: string; plainSize: number; format?: unknown };
  return {
    productId: v.productId, docHash: v.docHash, kind: v.doc.kind as ChartKind, title: pickListingText({ title: v.doc.title }, productTranslationsOf(v.doc, rejectTitle), lang).title,
    priceAtoms: v.doc.price, seller: v.doc.seller, sellerAddress: v.sellerAddress, genre: v.doc.kind === 'music' ? musicGenreOfDoc(v.doc) : null, intro: productIntroOf(v.doc, lang),
    images: imageRefsOf(v.doc), preview: previewRefOf(v.doc), lyrics: lyricsRefOf(v.doc), credit: creditOf(v.doc.x),
    format: isSongFormat(f.format) && f.format !== 'other' ? f.format : extOf(f.path), sizeBytes: f.plainSize, downloadDays: lockDownloadDays(v.holder.lock),
  };
}
