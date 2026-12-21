/*
 * 장터의 「노래」·「책」·「파일」 칸(2026-12-17) — 장르 칩 · 「최신 / 주간 많이 산 …」. 폰 phone/screens/MusicChart.tsx · musicChartSession.ts 와 같은 규칙.
 *
 * 순위 셈은 전부 지갑 core(core/market/music-chart.ts · product-chart.ts) — 여기서 세지 않는다:
 *   끝난 지난주 확정판만 · 산 사람 수(지갑 주소) · 문턱 = 산 사람 10명 AND 5개(종류·장르 안에서 같은 문턱) · 미달이면 「새로 올라온 …」.
 *   올려 팔기 상품은 받는 주소가 그 상품 하나에만 쓰이고 낸 돈이 문서의 값과 같을 때만 센다(product-chart).
 * 🔴 순위에 상·깃털·노출 혜택을 붙이지 않는다. 「전체」 칸과 「최신」 목록에는 순위를 보이지 않는다.
 * 읽기만 한다: 릴레이 음악 글(market_music_listings — 팔린 글 포함) · 운영자 곡 목록(market_song_catalog) · 공개 장부(market_chart_address). 서명·송금·열쇠 없음.
 * 못 읽은 구매자 장부는 「못 봄」으로 빠지므로 적게 세는 쪽으로만 틀린다(폰과 같다). 이 파일은 그 칸을 열 때만 내려받는다.
 */
import { copyHtml, t, tf } from "./i18n";
import { fmtRvn } from "./amount-ui";
import { imageInfo } from "./listing-image";
import { kindArt } from "./kind-art";
import { W, isUniqueLot } from "./buy-words";
import type { ProductCard, ProductShelf } from "./product-announce";
import { blockbookReader, insightReader, type GetJson } from "../core/game-pay/direct-history";
import type { FeatherAddressHistory } from "../core/market/used/feather";
import {
  chartSongsFromListings, chartSongsFromSongCatalog, chartVerifier, chartWeekOf, inWeek, newSongs, purchasesFromPayHistories,
  type ChartSong, type ChartWeek, type MusicChartView, type NewSongRow,
} from "../core/market/music-chart";
import { CHART_MAX_PRODUCTS, chartKeyOfProduct, chartSongsFromProducts, productCharts, productIdOfChartKey, type ProductCharts } from "../core/market/product-chart";
import { MUSIC_GENRE_LABELS, genresPresent, isMusicGenre, musicGenreOf, type MusicGenre } from "../core/creator/music-genre";
import { isOfficialPubkey } from "./talk-official";

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
/** 화면이 이미 받아 둔 판매 중 글(listing-market.ts ListingView 의 필요한 칸만). */
export type MusicItem = { asset: string; pubkey: string; title: string; pay: unknown; publishedAt: number; image: string; genre?: string; priceRvn?: number; amount?: number };

export const MUSIC_CHART_NOTE = "산 사람 수 기준 · 지갑 주소로 셉니다 · 조작을 완전히 막지는 못합니다";
export type ShelfKind = ProductCard["kind"];
/** 종류마다의 말(폰 productParts.tsx KIND_CHART_TEXT 와 같다). scope = 무엇을 세는지. */
export const KIND_CHART_TEXT: Record<ShelfKind, { tab: string; fresh: string; few: string; scope: string }> = {
  music: { tab: "주간 많이 산 곡", fresh: "새로 올라온 곡", few: "산 사람이 아직 적어 순위 대신 새 곡을 보여 줘요", scope: "맞교환으로 팔린 곡과, 컴퓨터 앱에서 올려 받는 주소가 따로인 곡을 세요 · 주소를 같이 쓰는 곡은 세지 않아요" },
  book: { tab: "주간 많이 산 책", fresh: "새로 올라온 책", few: "산 사람이 아직 적어 순위 대신 새 책을 보여 줘요", scope: "컴퓨터 앱에서 올려 받는 주소가 따로인 상품을 세요 · 주소를 같이 쓰는 상품은 세지 않아요" },
  digital: { tab: "주간 많이 산 파일", fresh: "새로 올라온 파일", few: "산 사람이 아직 적어 순위 대신 새 파일을 보여 줘요", scope: "컴퓨터 앱에서 올려 받는 주소가 따로인 상품을 세요 · 주소를 같이 쓰는 상품은 세지 않아요" },
};
/** 장르를 골랐을 때만 붙는 한 줄(폰 MusicChart.tsx 와 같다). */
export const GENRE_NOTE = "판매자가 선택한 장르예요";
/** 한 번에 읽는 받는 주소·구매자 주소 상한(폰 musicChartSession 과 같은 값 = 같은 답). */
const MAX_PAY_ADDRESSES = 40 /* 장터 글·곡 목록. 올려 팔기 상품은 따로 60개(CHART_MAX_PRODUCTS) */, MAX_BUYER_ADDRESSES = 80, PARALLEL = 4;

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/* ── 읽기 ─────────────────────────────────────────────────────── */
/** core 읽기 부품이 부르는 주소 → Rust 명령(주소는 Rust 가 다시 만든다 — 화면 CSP 를 넓히지 않는다). 아는 두 모양이 아니면 부르지 않는다. */
export function chainGet(invoke: Invoke): GetJson {
  return async url => {
    const a = /\/address\/([1-9A-HJ-NP-Za-km-z]{26,40})\?details=txs&pageSize=1000&page=1$/.exec(url);
    if (a) return invoke("market_chart_address", { address: a[1], source: "a", from: 0 });
    const b = /\/addrs\/([1-9A-HJ-NP-Za-km-z]{26,40})\/txs\?from=(\d{1,4})&to=\d{1,4}$/.exec(url);
    if (b) return invoke("market_chart_address", { address: b[1], source: "b", from: Number(b[2]) });
    throw new Error("read-url");
  };
}
function readMany(invoke: Invoke) {
  const get = chainGet(invoke);
  const one = async (address: string): Promise<FeatherAddressHistory> => {
    try { return await blockbookReader(get).addressTransactions(address, { inputs: true }); }
    catch { return insightReader(get).addressTransactions(address, { inputs: true }); }
  };
  return async (addresses: readonly string[]): Promise<Map<string, FeatherAddressHistory>> => {
    const out = new Map<string, FeatherAddressHistory>();
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(PARALLEL, addresses.length) }, async () => {
      while (next < addresses.length) {
        const a = addresses[next++];
        try { out.set(a, await one(a)); } catch { /* 못 읽음 = 빠짐 */ }
      }
    }));
    return out;
  };
}

/** Rust 가 돌려준 음악 글 → core 가 읽는 모양. 모양이 틀린 줄은 버린다. */
export function relaySongs(raw: unknown): ChartSong[] {
  const rows = (Array.isArray(raw) ? raw : []).filter(x => x && typeof x === "object" && typeof x.asset === "string" && typeof x.pay === "string" && typeof x.pubkey === "string").map(x => ({
    pubkey: x.pubkey as string, asset: x.asset as string, category: String(x.category ?? ""), title: String(x.title ?? ""), pay: x.pay as string,
    publishedAt: Number(x.publishedAt) || 0, createdAt: Number(x.createdAt) || 0, status: String(x.status ?? ""), image: typeof x.image === "string" && x.image ? x.image : null,
    ...(isMusicGenre(x.genre) ? { genre: x.genre } : {}),
  }));
  return chartSongsFromListings(rows);
}

/** 곡·상품 목록 + 공개 장부로 이 주의 보기(폰 computeCharts 와 같은 순서). 장부를 못 읽어도 빈 차트는 없다(새 곡으로). */
export async function computeCharts(songs: readonly ChartSong[], read: (a: readonly string[]) => Promise<Map<string, FeatherAddressHistory>>, now = Date.now()): Promise<ProductCharts> {
  const week = chartWeekOf(now);
  const addrs = (list: readonly ChartSong[], max: number) => [...new Set(list.flatMap(s => [...s.payTo, ...(s.productPayTo ?? [])]))].sort().slice(0, max);
  const payAddrs = [...new Set([...addrs(songs.filter(s => !s.prices), MAX_PAY_ADDRESSES), ...addrs(songs.filter(s => s.prices), CHART_MAX_PRODUCTS)])];
  const { purchases, txs } = purchasesFromPayHistories(songs, await read(payAddrs));
  const verify = chartVerifier(txs), bySong = new Map(songs.map(s => [s.song, s] as const)), buyers = new Set<string>();
  for (const p of purchases) {
    const song = bySong.get(p.song), pay = song ? verify(p, song) : null;
    if (pay && inWeek(week, pay.blockTime)) [...(pay.recipient ? [pay.recipient] : []), ...pay.payers].forEach(a => buyers.add(a));
  }
  const histories = await read([...buyers].sort().slice(0, MAX_BUYER_ADDRESSES));
  return productCharts({ week, songs, purchases, verifier: verify, sellerLinks: { histories }, isOperator: isOfficialPubkey });
}

const CATALOG_ORIGIN = "https://ravenvault.ex.erci.se";
const cache = new Map<number, { job: Promise<ProductCharts>; done?: ProductCharts }>();
/** 지난주 보기 — 끝난 주는 바뀌지 않으므로 주마다 한 번만 센다. 상품 목록을 다 못 읽었으면 그 답은 보이되 기억하지 않는다. */
export function loadCharts(invoke: Invoke, shelf: () => Promise<ProductShelf | null>, now = Date.now()): Promise<ProductCharts> {
  const key = chartWeekOf(now).start, hit = cache.get(key);
  if (hit) return hit.job;
  let whole = true;
  const job = Promise.all([invoke<unknown>("market_music_listings"), invoke<unknown>("market_song_catalog").catch(() => null), shelf().catch(() => null)])
    .then(([rows, catalog, sold]) => {
      if (!sold || sold.unread) whole = false;
      const others = [...relaySongs(rows), ...chartSongsFromSongCatalog(catalog, CATALOG_ORIGIN)];
      return computeCharts(sold ? [...others, ...chartSongsFromProducts(sold.chart.products, [...others, ...sold.chart.taken])] : others, readMany(invoke), now);
    });
  const entry: { job: Promise<ProductCharts>; done?: ProductCharts } = { job };
  cache.set(key, entry);
  job.then(v => { if (whole) entry.done = v; else cache.delete(key); }, () => cache.delete(key));
  return job;
}

/* ── 화면 ─────────────────────────────────────────────────────── */
export const genreOfItem = (l: { genre?: string }): MusicGenre => musicGenreOf(l.genre);
/** 실제로 있는 장르만(안 고른 곡은 「기타」). */
export const itemGenres = (items: readonly { genre?: string }[]): MusicGenre[] => genresPresent(items.map(genreOfItem));

/** 장르 칩 — 있는 장르가 둘 이상일 때만. */
export function genreChipsHtml(genres: readonly MusicGenre[], picked: MusicGenre | null): string {
  if (genres.length < 2) return "";
  return `<div class="lm-genres" role="group" aria-label="${esc(t("장르"))}">` + [null, ...genres]
    .map(g => `<button type="button" data-lm-genre="${g ?? ""}" aria-pressed="${g === picked}">${copyHtml(g ? MUSIC_GENRE_LABELS[g] : "전체")}</button>`).join("") + `</div>`;
}
export function viewTabsHtml(tab: "new" | "chart" | "digital", kind: ShelfKind = "music"): string {
  const views = [["new", "최신"], ["chart", KIND_CHART_TEXT[kind].tab]];
  if (kind === "book") views.push(["digital", KIND_CHART_TEXT.digital.tab]);
  return `<div class="lm-mtabs" role="group" aria-label="${esc(t("보는 순서"))}">` + views
    .map(([id, ko]) => `<button type="button" data-lm-view="${id}" aria-pressed="${id === tab}">${copyHtml(ko)}</button>`).join("") + `</div>`;
}
/** 「11/30 ~ 12/6」 — 끝(다음 월요일 00:00 UTC)의 하루 앞까지. */
export function weekText(week: ChartWeek): string {
  const md = (ms: number) => { const d = new Date(ms); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
  return `${md(week.start)} ~ ${md(week.end - 1)}`;
}
/** 순위를 못 읽었거나 고른 장르가 순위에 없을 때 — 받아 둔 판매 글로 「새로 올라온 곡」만(전체 순위를 대신 보이지 않는다). */
export function onlyNew(items: readonly MusicItem[], week: ChartWeek, genre: MusicGenre | null): MusicChartView {
  const songs: ChartSong[] = items.map(i => ({ song: i.asset, issuer: i.pubkey, title: i.title, payTo: typeof i.pay === "string" ? [i.pay] : [], publishedAt: i.publishedAt, image: i.image || null, ...(isMusicGenre(i.genre) ? { genre: i.genre } : {}) }));
  return { mode: "new", week, rows: newSongs(songs, { isOperator: isOfficialPubkey, ...(genre ? { genre } : {}) }), buyers: 0, songs: 0 };
}
export const viewFor = (view: MusicChartView, items: readonly MusicItem[], genre: MusicGenre | null): MusicChartView =>
  (genre ? view.byGenre?.[genre] ?? onlyNew(items, view.week, genre) : view);

/** 미리듣기·보기가 없는 줄의 빈자리 — 같은 목록의 단추가 세로로 맞게. */
const NO_HEAR = `<span class="lm-nohear" aria-hidden="true"></span>`, NO_SEE = `<span class="lm-nosee" aria-hidden="true"></span>`;
/**
 * 순위(또는 새로 올라온 것) 목록. 지금 살 수 있는 줄은 모두 「보기」(상품 = 상세, 맞교환 = 그 카드로). 사는 것은 상세·카드에서.
 * prods = 화면에 그리는 올려 판 상품. 순위 줄은 더하지 않는다(센 것만) — 새 줄에만 같은 규칙(사람마다 2개)으로 섞는다.
 */
export function chartHtml(view: MusicChartView, items: readonly MusicItem[], genre: MusicGenre | null = null, prods: readonly ProductCard[] = [], kind: ShelfKind = "music"): string {
  const copy = KIND_CHART_TEXT[kind], shown = new Map(prods.filter(c => c.kind === kind && (!genre || musicGenreOf(c.genre) === genre)).map(c => [c.productId, c] as const));
  const cardOf = (song: string) => shown.get(productIdOfChartKey(song) ?? ""), keep = (r: { song: string }) => !productIdOfChartKey(r.song) || !!cardOf(r.song);
  const art = (image?: string | null) => { const i = imageInfo(image); return `<span class="lm-art">${kindArt(kind, 22)}${i?.auto ? `<img src="${esc(i.src)}" alt="" loading="lazy" data-onfail="remove" />` : ""}</span>`; };
  const words = (title: string, sub: readonly string[]) => { const s = sub.filter(Boolean).map(x => `<span class="lm-bit">${x}</span>`).join(""); return `<span class="lm-words"><strong translate="no">${esc(title)}</strong>${s ? `<span class="lm-sub">${s}</span>` : ""}</span>`; };
  const genreText = (g?: string) => (isMusicGenre(g) && g !== "other" ? `<span class="lm-bitg">${copyHtml(MUSIC_GENRE_LABELS[g])}</span>` : "");
  const row = (r: NewSongRow | (MusicChartView & { mode: "chart" })["rows"][number]) => {
    const rank = "rank" in r ? r.rank : null, buyers = "buyers" in r ? r.buyers : null, c = cardOf(r.song);
    const at = c ? -1 : items.findIndex(i => i.asset.split("#")[0] === r.song && i.pubkey === r.issuer), it = at < 0 ? null : items[at];
    const head = `${rank === null ? "" : `<span class="lm-rank">${rank}</span>`}`, count = buyers === null ? "" : `<span class="lm-buyers" aria-label="${esc(tf("산 사람 {0}명", buyers))}">${esc(tf("{0}명", buyers))}</span>`;
    if (c) return `<li class="lm-song" data-lm-row="${esc(c.productId)}">${head}<button type="button" class="lm-songlook" data-lm-look="${esc(c.productId)}" aria-label="${esc(tf("{0} 자세히 보기", c.title))}"><span class="lm-art"${c.cover ? ` data-pb-cover="${esc(c.productId)}"` : ""}>${kindArt(c.kind, 22)}</span>` +
      words(c.title, [`${esc(fmtRvn(Number(c.priceAtoms) / 1e8))} <span class="lm-fee">${copyHtml(W.feeInShort)}</span>`, genreText(c.genre)]) + `</button>${count}${c.preview ? `<button type="button" class="pb-hearbtn" data-pb-hear="${esc(c.productId)}" aria-label="${esc(tf("{0} 미리듣기", c.title))}"></button>` : hears ? NO_HEAR : ""}<button type="button" class="ghost lm-see" data-lm-look="${esc(c.productId)}">${copyHtml("보기")}</button></li>`;
    return `<li class="lm-song" data-lm-row="${at < 0 ? "" : `s:${at}`}">${head}${art(r.image ?? it?.image)}` +
      words(r.title, [typeof it?.priceRvn === "number" && it.priceRvn > 0 ? esc(fmtRvn(it.priceRvn)) + (isUniqueLot(it.asset, it.amount) ? ` <span class="lm-fee">${copyHtml(W.feeOutShort)}</span>` : "") : "", genreText(it?.genre), r.operator ? copyHtml("운영자가 만든 곡") : "", r.sellerName ? `<span translate="no">${esc(r.sellerName)}</span>` : ""]) + count +
      (hears ? NO_HEAR : "") + (at < 0 ? NO_SEE : `<button type="button" class="ghost lm-see" data-lm-see="${at}">${copyHtml("보기")}</button>`) + `</li>`;
  };
  const lines = view.mode === "chart" ? view.rows.filter(keep)
    : newSongs([...view.rows.filter(keep).map(r => ({ ...r, payTo: [] })), ...[...shown.values()].map(c => ({ song: chartKeyOfProduct(c.productId), issuer: c.author, title: c.title, payTo: [], publishedAt: c.at, operator: false }))]);
  const head = view.mode === "chart" ? esc(tf("지난주 {0} · 확정", weekText(view.week))) : copyHtml(copy.fresh);
  const hears = lines.some(l => cardOf(l.song)?.preview), many = lines.some(l => cardOf(l.song) || items.some(i => i.asset.split("#")[0] === l.song && i.pubkey === l.issuer));
  return `<div class="lm-chartgrid"><section class="lm-chart"><p class="lm-week">${head}</p>` +
    (view.mode === "new" ? `<p class="lm-note">${copyHtml(copy.few)}</p>` : "") +
    (lines.length ? `<ol class="lm-songs">${lines.map(row).join("")}</ol>` : "") +
    `<details class="lm-how"><summary>${copyHtml("어떻게 세나요")}</summary><p class="lm-note">${copyHtml(MUSIC_CHART_NOTE)}</p><p class="lm-note">${copyHtml(copy.scope)}</p>` +
    (genre ? `<p class="lm-note">${copyHtml(GENRE_NOTE)}</p>` : "") + `</details></section>` + (many ? `<aside class="lm-side" id="lm-side" aria-label="${esc(t("고른 상품"))}" aria-live="polite"></aside>` : "") + `</div>`;
}
export { chartWeekOf };
