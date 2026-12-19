/**
 * 종류별 주간 순위(12-17) — 「올려 팔기」 상품(노래·책·디지털 파일)을 music-chart 의 같은 세기에 넣는다. 새 세기 규칙은 없다.
 * 폰·웹·데스크탑이 같은 파일을 쓴다. 서버 집계 없음 · 순위에 상·보상·노출 혜택 없음 · 끝난 지난주 확정판만 · 문턱(10명·5개) 미달이면 「새로 올라온 …」.
 *
 * 상품 하나를 세는 조건(페이블 12-17):
 *   ① 받는 주소가 지금 읽은 확인된 공개 상품 문서(+ 곡 목록·장터 글) 전체에서 **이 상품 하나에만** 쓰인다. 둘 이상이면 모두 세지 않는다.
 *   ② 결제 합계가 그 문서의 값과 정확히 같고 이용료가 값 안의 1%(productVerifier). 공유 몫이 붙은 결제는 모양이 달라 세지 않는다(적게 세는 쪽).
 *      값이 바뀐 상품은 부르는 쪽이 확인한 판들의 값을 prices 에 모두 넣는다. 지금 판만 알면 지금 값의 결제만 센다(적게 세는 쪽).
 *   ③ 판매자 본인·묶인 구매자 제외, 같은 사람 묶기는 종류로 나누기 **전** 전체로(music-chart).
 *
 * 🔴 ①의 빈틈: 남이 내 받는 주소를 적은 상품 문서를 일부러 올리면 내 상품도 순위에서 빠진다(돈·받기에는 영향 없음). 막는 길 = 받는 주소의 열쇠가
 *    「이 주소는 이 가게 것」에 서명한 글을 상품 문서에 싣고, 서명이 있는 쪽을 주인으로 보는 것. 문서 칸이 늘어나는 일이라 아직 넣지 않았다(판정 대기).
 * 순수 함수 — 네트워크·열쇠 없음.
 */
import type { MusicGenre } from '../creator/music-genre';
import type { ChartKind, ChartRow, ChartSong, MusicChartView } from './music-chart';
import { musicChartView, musicChartViews } from './music-chart';
import { announceD } from './product-announce';

/** 한 번에 장부를 읽는 상품 수 상한(같은 상한 = 같은 답). */
export const CHART_MAX_PRODUCTS = 60;
export const CHART_KINDS: readonly ChartKind[] = ['music', 'book', 'digital'];

/** 확인된 상품 하나. 값은 전부 서명이 확인된 문서에서. author = 가게 열쇠가 서명으로 묶은 이야기 공개키. */
export type ChartProduct = {
  productId: string; kind: ChartKind; title: string; author: string; seller: string; sellerAddress: string; payTo: string;
  /** 확인된 판마다의 값(원자 단위 글자). */
  prices: readonly string[];
  publishedAt: number; genre?: MusicGenre; image?: string | null; sellerName?: string;
};
export const chartKeyOfProduct = (productId: string): string => announceD(productId);
/** 순위 줄 열쇠 → 상품 ID(상품이 아니면 null). */
export const productIdOfChartKey = (song: string): string | null => /^rvproduct:([0-9a-f]{64})$/.exec(song)?.[1] ?? null;

const byNew = (a: ChartProduct, b: ChartProduct) => b.publishedAt - a.publishedAt || (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0);
/** 상한 안에서 고르기 — 올린 사람마다 돌아가며 최신 것부터(한 사람이 많이 올려 남을 밀어내지 못하게). 같은 목록이면 같은 답. */
export function pickChartProducts(products: readonly ChartProduct[], max = CHART_MAX_PRODUCTS): ChartProduct[] {
  const by = new Map<string, ChartProduct[]>();
  for (const p of [...products].sort(byNew)) by.set(p.seller, [...(by.get(p.seller) ?? []), p]);
  const out: ChartProduct[] = [];
  for (let round = 0; out.length < max; round++) {
    const row = [...by.values()].map(l => l[round]).filter((p): p is ChartProduct => !!p).sort(byNew);
    if (!row.length) break;
    out.push(...row.slice(0, max - out.length));
  }
  return out;
}

/**
 * 확인된 상품 전체 → 세기에 넣을 목록. 받는 주소가 겹치는 상품(others = 곡 목록·장터 글의 받는 주소 포함)은 줄은 남기되 세지 않는다(「새로 올라온 …」에는 보인다).
 */
export function chartSongsFromProducts(products: readonly ChartProduct[], others: readonly ChartSong[] = [], max = CHART_MAX_PRODUCTS): ChartSong[] {
  const unique = new Map<string, ChartProduct>();
  for (const p of products) if (!unique.has(p.productId)) unique.set(p.productId, p);
  const all = [...unique.values()], uses = new Map<string, number>();
  for (const p of all) uses.set(p.payTo, (uses.get(p.payTo) ?? 0) + 1);
  for (const s of others) for (const a of new Set([...s.payTo, ...(s.productPayTo ?? [])])) uses.set(a, (uses.get(a) ?? 0) + 1);
  const mine = new Map<string, Set<string>>();
  for (const p of all) for (const k of [`s:${p.seller}`, `a:${p.author}`]) { const set = mine.get(k) ?? new Set<string>(); set.add(p.sellerAddress); if (uses.get(p.payTo) === 1) set.add(p.payTo); mine.set(k, set); }
  return pickChartProducts(all, max).map(p => ({
    song: chartKeyOfProduct(p.productId), kind: p.kind, issuer: p.author, title: p.title, payTo: [], productPayTo: uses.get(p.payTo) === 1 ? [p.payTo] : [], prices: [...p.prices],
    sellerAddrs: [...new Set([...mine.get(`s:${p.seller}`)!, ...mine.get(`a:${p.author}`)!])].sort(), publishedAt: p.publishedAt, image: p.image ?? null, operator: false,
    ...(p.sellerName ? { sellerName: p.sellerName } : {}), ...(p.genre ? { genre: p.genre } : {}),
  }));
}

export type ProductCharts = Record<ChartKind, MusicChartView>;
/** 종류마다의 보기(노래는 장르별도). songs = 장터 글·곡 목록의 노래 + chartSongsFromProducts 의 상품. */
export function productCharts(input: Omit<Parameters<typeof musicChartView>[0], 'kind' | 'genre'>): ProductCharts {
  return { music: musicChartViews({ ...input, kind: 'music' }), book: musicChartView({ ...input, kind: 'book' }), digital: musicChartView({ ...input, kind: 'digital' }) };
}
/** 이 상품이 확정 순위에 있으면 그 줄. 순위가 열리지 않았거나(문턱 미달) 순위 밖이면 null — 화면은 아무 말도 하지 않는다. */
export function chartRowOfProduct(charts: Partial<ProductCharts> | null | undefined, productId: string): ChartRow | null {
  const key = chartKeyOfProduct(productId);
  for (const k of CHART_KINDS) { const v = charts?.[k]; if (v?.mode === 'chart') { const row = v.rows.find(r => r.song === key); if (row) return row; } }
  return null;
}
