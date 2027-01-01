/* 0.9.62 대화 시각 — 카톡 PC·텔레그램 데스크탑처럼.
 *
 * - 말풍선: 같은 사람·같은 분(minute)끼리만 한 묶음, 시각은 묶음 마지막 글에 한 번.
 * - 날짜가 바뀌면 가운데 날짜 알약(.daysep) — 그 글은 앞 묶음과 이어지지 않는다.
 * - 얹으면(title)·오른쪽 누르기 메뉴 맨 위: 정확한 날짜·시각 「11월 29일 (일) 오후 4:52」(올해가 아니면 연도도).
 * - 대화 목록: 오늘 = 시각 · 어제 = 「어제」 · 올해 = 「11월 26일」 · 그 전 = 「2025. 11. 26.」.
 *
 * 글자 모양은 Intl 이 화면 언어로 만든다. 날짜 계산은 이 컴퓨터 시간대 기준(사람이 보는 달력).
 * 큰 글씨: 웹뷰 확대(text-size.ts)라 시각 글자도 같이 커진다 — 여기서 크기를 따로 정하지 않는다.
 */
import { DICT } from "./dict";
import { lang, t } from "./i18n";

const SENT = "보냈어요 · 읽음 표시는 없어요";
const COPY: Record<string, [string, string, string]> = {
  [SENT]: ["Sent · no read receipts", "送信済み · 既読表示はありません", "已发送 · 不显示已读"],
};
for (const [source, values] of Object.entries(COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}

export const timeLocale = (): string | undefined => {
  const l = String(lang || "ko");
  return l === "zh" ? "zh-CN" : l === "ko" ? "ko-KR" : l === "ja" ? "ja-JP" : l;
};
const fmt = (ms: number, o: Intl.DateTimeFormatOptions): string => {
  try { return new Date(ms).toLocaleString(timeLocale(), o); } catch { return new Date(ms).toLocaleString(undefined, o); }
};
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const minuteKey = (ms: number) => Math.floor(ms / 60000);

/** 「오후 4:52」 */
export function clockText(ms: number): string {
  return fmt(ms, { hour: "numeric", minute: "2-digit" });
}

/** 「11월 29일 (일) 오후 4:52」 — 올해가 아니면 「2025년 11월 29일 (토) 오후 4:52」. */
export function exactText(ms: number, now = Date.now()): string {
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return fmt(ms, { ...(sameYear ? {} : { year: "numeric" }), month: "long", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** 날짜 알약 「11월 29일 (일)」 — 올해가 아니면 연도도. */
export function dayPillText(ms: number, now = Date.now()): string {
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return fmt(ms, { ...(sameYear ? {} : { year: "numeric" }), month: "long", day: "numeric", weekday: "short" });
}

/** 대화 목록 오른쪽 시각. */
export function listTimeText(ms: number, now = Date.now()): string {
  const d = new Date(ms), n = new Date(now);
  if (dayKey(d) === dayKey(n)) return clockText(ms);
  const y = new Date(n); y.setDate(n.getDate() - 1);
  if (dayKey(d) === dayKey(y)) return t("어제");
  if (d.getFullYear() === n.getFullYear()) return fmt(ms, { month: "long", day: "numeric" });
  return fmt(ms, { year: "numeric", month: "numeric", day: "numeric" });
}

export const sameDay = (a: number, b: number): boolean => dayKey(new Date(a)) === dayKey(new Date(b));

/** 시각을 같이 쓰는 묶음인가 — 같은 사람 · 같은 날 · 같은 분. */
export function sameClockGroup(a: { who: string; ms: number } | undefined, b: { who: string; ms: number } | undefined): boolean {
  return !!a && !!b && a.who === b.who && sameDay(a.ms, b.ms) && minuteKey(a.ms) === minuteKey(b.ms);
}

/** 말풍선 시각 칸. mine 이면 시각 옆 ✓(릴레이가 받았다 — 읽음 표시는 없다). */
export function clockHtml(ms: number, mine: boolean, esc: (s: string) => string): string {
  const exact = exactText(ms);
  const tick = mine ? `<span class="tk-sent" aria-label="${esc(t(SENT))}" title="${esc(t(SENT))}">✓</span>` : "";
  return `<time class="tstamp" datetime="${esc(new Date(ms).toISOString())}" title="${esc(exact)}">${esc(clockText(ms))}${tick}</time>`;
}
