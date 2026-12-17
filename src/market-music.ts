/*
 * 장터 맞교환 제안의 「노래」 칸(2026-12-17) — 장르 칩 · 「최신 / 주간 많이 산 곡」. 폰 phone/screens/MusicChart.tsx · musicChartSession.ts 와 같은 규칙.
 *
 * 순위 셈은 전부 지갑 core(core/market/music-chart.ts) — 여기서 세지 않는다:
 *   끝난 지난주 확정판만 · 산 사람 수(지갑 주소) · 문턱 = 산 사람 10명 AND 곡 5개(장르를 고르면 그 장르 안에서 같은 문턱) · 미달이면 「새로 올라온 곡」.
 * 🔴 순위에 상·깃털·노출 혜택을 붙이지 않는다. 다른 칸(전체·책 …)과 「최신」 목록에는 순위를 보이지 않는다.
 * 읽기만 한다: 릴레이 음악 글(market_music_listings — 팔린 글 포함) · 운영자 곡 목록(market_song_catalog) · 공개 장부(market_chart_address). 서명·송금·열쇠 없음.
 * 못 읽은 구매자 장부는 「못 봄」으로 빠지므로 적게 세는 쪽으로만 틀린다(폰과 같다). 이 파일은 「노래」 칸을 열 때만 내려받는다.
 */
import { copyHtml, t, tf } from "./i18n";
import { fmtRvn } from "./amount-ui";
import { imageInfo } from "./listing-image";
import type { ProductCard } from "./product-announce";
import { blockbookReader, insightReader, type GetJson } from "../core/game-pay/direct-history";
import type { FeatherAddressHistory } from "../core/market/used/feather";
import {
  chartSongsFromListings, chartSongsFromSongCatalog, chartVerifier, chartWeekOf, inWeek, musicChartViews, newSongs, purchasesFromPayHistories,
  type ChartSong, type ChartWeek, type MusicChartView, type NewSongRow,
} from "../core/market/music-chart";
import { MUSIC_GENRE_LABELS, genresPresent, isMusicGenre, musicGenreOf, type MusicGenre } from "../core/creator/music-genre";
import { isOfficialPubkey } from "./talk-official";

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
/** 화면이 이미 받아 둔 판매 중 글(listing-market.ts ListingView 의 필요한 칸만). */
export type MusicItem = { asset: string; pubkey: string; title: string; pay: unknown; publishedAt: number; image: string; genre?: string; priceRvn?: number };

export const MUSIC_CHART_NOTE = "산 사람 수 기준 · 지갑 주소로 셉니다 · 조작을 완전히 막지는 못합니다";
/** 장르를 골랐을 때만 붙는 한 줄(폰 MusicChart.tsx 와 같다). */
/** 순위가 무엇을 세는지(올려 판 상품은 아직 세지 않는다 — 카드와 「새로 올라온 곡」에만 보인다). */
export const SCOPE_NOTE = "맞교환으로 팔린 곡과 운영자 곡만 세요 · 올려 팔기로 올린 곡은 아직 세지 않아요";
export const GENRE_NOTE = "장르는 판매자가 고른 값이에요";
/** 한 번에 읽는 받는 주소·구매자 주소 상한(폰 musicChartSession 과 같은 값 = 같은 답). */
const MAX_PAY_ADDRESSES = 40, MAX_BUYER_ADDRESSES = 80, PARALLEL = 4;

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

/** 곡 목록 + 공개 장부로 이 주의 보기(폰 computeMusicChart 와 같은 순서). 장부를 못 읽어도 빈 차트는 없다(새 곡으로). */
export async function computeChart(songs: readonly ChartSong[], read: (a: readonly string[]) => Promise<Map<string, FeatherAddressHistory>>, now = Date.now()): Promise<MusicChartView> {
  const week = chartWeekOf(now);
  const payAddrs = [...new Set(songs.flatMap(s => [...s.payTo, ...(s.productPayTo ?? [])]))].sort().slice(0, MAX_PAY_ADDRESSES);
  const { purchases, txs } = purchasesFromPayHistories(songs, await read(payAddrs));
  const verify = chartVerifier(txs), bySong = new Map(songs.map(s => [s.song, s] as const)), buyers = new Set<string>();
  for (const p of purchases) {
    const song = bySong.get(p.song), pay = song ? verify(p, song) : null;
    if (pay && inWeek(week, pay.blockTime)) [...(pay.recipient ? [pay.recipient] : []), ...pay.payers].forEach(a => buyers.add(a));
  }
  const histories = await read([...buyers].sort().slice(0, MAX_BUYER_ADDRESSES));
  return musicChartViews({ week, songs, purchases, verifier: verify, sellerLinks: { histories }, isOperator: isOfficialPubkey });
}

const CATALOG_ORIGIN = "https://ravenvault.ex.erci.se";
const cache = new Map<number, Promise<MusicChartView>>();
/** 지난주 보기 — 끝난 주는 바뀌지 않으므로 주마다 한 번만 센다. */
export function loadChart(invoke: Invoke, now = Date.now()): Promise<MusicChartView> {
  const key = chartWeekOf(now).start;
  let hit = cache.get(key);
  if (!hit) {
    hit = Promise.all([invoke<unknown>("market_music_listings"), invoke<unknown>("market_song_catalog").catch(() => null)])
      .then(([rows, catalog]) => computeChart([...relaySongs(rows), ...chartSongsFromSongCatalog(catalog, CATALOG_ORIGIN)], readMany(invoke), now));
    hit.catch(() => cache.delete(key));
    cache.set(key, hit);
  }
  return hit;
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
export function viewTabsHtml(tab: "new" | "chart"): string {
  return `<div class="lm-mtabs" role="group" aria-label="${esc(t("노래 보기"))}">` + ([["new", "최신"], ["chart", "주간 많이 산 곡"]] as const)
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

const NEW_MAX = 10;
const NOTE_ART = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M9 17.5V6l10-2v11.5M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM19 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
/** 순위(또는 새 곡) 목록. 지금 파는 글이 있는 줄만 「보기」 단추가 있다. prods = 올려 판 곡 — 「새로 올라온 곡」에만 시간 순으로 섞고 순위에는 넣지 않는다. */
export function chartHtml(view: MusicChartView, items: readonly MusicItem[], genre: MusicGenre | null = null, prods: readonly ProductCard[] = []): string {
  const art = (image?: string | null) => { const i = imageInfo(image); return `<span class="lm-art">${NOTE_ART}${i?.auto ? `<img src="${esc(i.src)}" alt="" loading="lazy" data-onfail="remove" />` : ""}</span>`; };
  const words = (title: string, sub: readonly string[]) => { const s = sub.filter(Boolean).join(" · "); return `<span class="lm-words"><strong translate="no">${esc(title)}</strong>${s ? `<span class="lm-sub">${s}</span>` : ""}</span>`; };
  const genreText = (g?: string) => (isMusicGenre(g) && g !== "other" ? copyHtml(MUSIC_GENRE_LABELS[g]) : "");
  const row = (r: NewSongRow | (MusicChartView & { mode: "chart" })["rows"][number]) => {
    const rank = "rank" in r ? r.rank : null, buyers = "buyers" in r ? r.buyers : null;
    const at = items.findIndex(i => i.asset.split("#")[0] === r.song && i.pubkey === r.issuer), it = at < 0 ? null : items[at];
    return `<li class="lm-song">${rank === null ? "" : `<span class="lm-rank">${rank}</span>`}${art(r.image ?? it?.image)}` +
      words(r.title, [typeof it?.priceRvn === "number" && it.priceRvn > 0 ? esc(fmtRvn(it.priceRvn)) : "", genreText(it?.genre), r.operator ? copyHtml("운영자가 만든 곡") : "", r.sellerName ? `<span translate="no">${esc(r.sellerName)}</span>` : ""]) +
      (buyers === null ? "" : `<span class="lm-buyers" aria-label="${esc(tf("산 사람 {0}명", buyers))}">${esc(tf("{0}명", buyers))}</span>`) +
      (at < 0 ? "" : `<button type="button" class="ghost" data-lm-see="${at}">${copyHtml("보기")}</button>`) + `</li>`;
  };
  const prodRow = (c: ProductCard) => `<li class="lm-song">${art()}${words(c.title, [esc(fmtRvn(Number(c.priceAtoms) / 1e8)), genreText(c.genre)])}` +
    `<button type="button" class="ghost" data-lm-wallet="${esc(c.productId)}">${copyHtml("지갑에서 구매")}</button></li>`;
  const lines = view.mode === "chart" ? view.rows.map(row)
    : [...view.rows.map(r => ({ at: r.publishedAt, html: row(r) })), ...prods.filter(c => c.kind === "music" && (!genre || musicGenreOf(c.genre) === genre)).map(c => ({ at: c.at, html: prodRow(c) }))]
      .sort((a, b) => b.at - a.at).slice(0, NEW_MAX).map(x => x.html);
  const head = view.mode === "chart" ? esc(tf("지난주 {0} · 확정", weekText(view.week))) : copyHtml("새로 올라온 곡");
  return `<section class="lm-chart"><p class="lm-week">${head}</p>` +
    (view.mode === "new" ? `<p class="lm-note">${copyHtml("산 사람이 아직 적어 순위 대신 새 곡을 보여 줘요")}</p>` : "") +
    `<ol class="lm-songs">${lines.join("")}</ol><p class="lm-note">${copyHtml(MUSIC_CHART_NOTE)}</p><p class="lm-note">${copyHtml(SCOPE_NOTE)}</p>` +
    (genre ? `<p class="lm-note">${copyHtml(GENRE_NOTE)}</p>` : "") + `</section>`;
}
export { chartWeekOf };
