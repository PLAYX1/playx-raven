/**
 * 음악 장르(12-17) — 고정 목록·이름표·읽기. 의존 없음(데스크탑이 바이트 그대로 복사한다).
 *
 * 실리는 곳 둘:
 *   · 상품 문서(rv-product v1) 서명 본문 x.genre = 아래 id 하나. x 는 확장형(product-ext/ext.ts 머리말)이라 옛 앱은 이 칸을 모른 채 그대로 확인하고 산다.
 *   · 릴레이 판매 글(kind 30402) 태그 ["genre", id] 한 줄. 옛 앱·옛 데스크탑은 이름으로만 태그를 찾으므로 모르는 줄을 지나친다.
 *     🔴 ["t", …] 로 넣지 말 것 — 분류(relay-market CATEGORIES)도 t 에서 찾고 'other' 가 겹친다.
 * 고르지 않았거나 모르는 값이면 「기타」로 읽는다(읽는 쪽은 절대 던지지 않는다 — 장르 하나 때문에 곡이 사라지지 않게).
 * 장르는 판매자가 고른 말일 뿐이다. 순위·노출에 혜택을 붙이지 않는다(core/market/music-chart.ts 머리말).
 */
export const MUSIC_GENRES = ['ballad', 'dance', 'hiphop', 'rnb', 'rock', 'trot', 'jazz', 'classical', 'ccm', 'electronic', 'ost', 'kids', 'other'] as const;
export type MusicGenre = typeof MUSIC_GENRES[number];
/** 화면 이름(한국어 원문 — 화면이 번역한다). */
export const MUSIC_GENRE_LABELS: Readonly<Record<MusicGenre, string>> = Object.freeze({
  ballad: '발라드', dance: '댄스', hiphop: '힙합', rnb: 'R&B', rock: '록', trot: '트로트', jazz: '재즈', classical: '클래식',
  ccm: 'CCM', electronic: '전자음악', ost: 'OST', kids: '어린이', other: '기타',
});
export const isMusicGenre = (g: unknown): g is MusicGenre => typeof g === 'string' && (MUSIC_GENRES as readonly string[]).includes(g);
/** 어떤 값이든 → 장르. 없음·모르는 값은 'other'. */
export const musicGenreOf = (g: unknown): MusicGenre => (isMusicGenre(g) ? g : 'other');

const own = (o: unknown, k: string): unknown => (o !== null && typeof o === 'object' && !Array.isArray(o) && Object.prototype.hasOwnProperty.call(o, k) ? (o as Record<string, unknown>)[k] : undefined);
/** 상품 문서(또는 본문) → 장르. */
export const musicGenreOfDoc = (doc: unknown): MusicGenre => musicGenreOf(own(own(doc, 'x'), 'genre'));
/** 서명 전 상품 본문에 장르를 싣는다. 고르지 않았으면(null·undefined) 본문 그대로(칸 없음 = 옛 바이트 그대로). 목록 밖 값은 거절. */
export function withMusicGenre<T extends { kind: string; x?: Record<string, any> }>(body: T, genre: MusicGenre | null | undefined): T {
  if (genre === null || genre === undefined) return body;
  if (body.kind !== 'music' || !isMusicGenre(genre)) throw new Error('music-genre');
  return { ...body, x: { ...(body.x ?? {}), genre } };
}

/** 릴레이 판매 글에 넣을 태그 한 줄(고르지 않았으면 빈 목록 — 펼쳐서 붙인다). */
export const musicGenreTags = (genre: MusicGenre | null | undefined): string[][] => (isMusicGenre(genre) ? [['genre', genre]] : []);

/** 실제로 있는 장르만, 정해진 순서로. */
export function genresPresent(genres: Iterable<MusicGenre>): MusicGenre[] {
  const have = new Set(genres);
  return MUSIC_GENRES.filter(g => have.has(g));
}
