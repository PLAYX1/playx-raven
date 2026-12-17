/* 올려 파는 상품 종류(노래·책·파일)의 이름과 그림 — 장터 카드·순위·상품 화면·올리기 미리 보기가 같이 쓴다. */
export type SoldKind = "music" | "book" | "digital";
export const KIND_LABEL: Record<SoldKind, string> = { music: "노래", book: "책", digital: "파일" };
const PATH: Record<SoldKind, string> = {
  music: "M9 17.5V6l10-2v11.5M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM19 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z",
  book: "M4 5.5C6.5 4 9.5 4 12 5.8c2.5-1.8 5.5-1.8 8-.3v13c-2.5-1.5-5.5-1.5-8 .3-2.5-1.8-5.5-1.8-8-.3zM12 5.8v13",
  digital: "M13.5 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8.5zM13.5 3v5.5H19",
};
export const kindArt = (k: SoldKind, size = 0): string =>
  `<svg viewBox="0 0 24 24"${size ? ` width="${size}" height="${size}"` : ""} aria-hidden="true"><path d="${PATH[k] ?? PATH.digital}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
