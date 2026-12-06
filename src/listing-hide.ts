import { withoutSafetyHidden } from "./safety-filter-desk";

/* 12-07 맞교환 장터 「숨기기 · 신고」(이 컴퓨터에만 기억 — 비밀 아님). 오락실(arcade-market.ts)과 같은 길:
 *   숨기기 = 이 컴퓨터 목록에서만 뺀다(글은 릴레이에 그대로). 신고 = 「문제 알리기」 길(report_send, 공개 값만)로 보내고 곧바로 숨긴다.
 *   모두에게서 숨기는 것은 공개 「권장 안전 필터」 목록(safety-filter-desk.ts — 사기·피싱·악성 코드·불법물만, 설정에서 끌 수 있다)뿐이다. */
type Listed = { pubkey: string; d: string; eventId?: string; mine?: boolean };
const HIDE_KEY = "rv-listing-hidden-v1";
export const listingHideKey = (l: Pick<Listed, "pubkey" | "d">) => `${l.pubkey}:${l.d}`;
export function readHiddenListings(): string[] {
  try { const v = JSON.parse(localStorage.getItem(HIDE_KEY) || "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= 400).slice(-500) : []; } catch { return []; }
}
export function hideListing(l: Pick<Listed, "pubkey" | "d">): void {
  try { localStorage.setItem(HIDE_KEY, JSON.stringify([...new Set([...readHiddenListings(), listingHideKey(l)])].slice(-500))); } catch { /* 없어도 된다 */ }
}
/** 둘러보기에 보일 글: 권장 안전 필터에 걸린 글 · 내가 숨긴 글을 뺀다(내 글은 그대로). */
export function visibleListings<T extends Listed>(items: readonly T[], hidden: readonly string[] = readHiddenListings()): T[] {
  const mine = new Set(hidden);
  return withoutSafetyHidden(items).filter((l) => l.mine || !mine.has(listingHideKey(l)));
}
