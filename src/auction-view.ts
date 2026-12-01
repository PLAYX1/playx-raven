/**
 * 경매 화면 글자(순수 함수) — 폰·웹 phone/screens/auction-view.ts 와 같은 규칙. 데스크탑 경매 화면(auction-ui.ts)·장터 줄이 같이 쓴다.
 * · 수량: 「한 점」(이름에 #) / 「1,000개 묶음」 — 쉼표, 끝 0 제거, 카드는 소수 4자리까지(상세는 8자리).
 * · 남은 시간: 「3일 남음」「5시간 남음」「18분 남음」(1시간 미만 = 주의) · 1분 미만 「곧 마감」 · 초는 쓰지 않는다.
 * · 시각은 서버 시각 기준: 부르는 쪽이 serverNow(Date.now() + 서버와의 차이)를 넣는다.
 * · 번역은 부르는 쪽이 setAuctionTranslator 로 꽂는다(이 파일은 화면·i18n 을 import 하지 않는다 — node 시험에서 그대로 돈다).
 */
import { auctionViews, currentWinner, lotAmount, nextBidSats, payDeadline, winner, type AuctionView, type Bid, type Listing } from '../core/market/auction';

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const fill = (ko: string, values: unknown[]) => ko.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)] ?? ''));
let tr: (ko: string, ...values: unknown[]) => string = (ko, ...values) => fill(ko, values);
let locale = 'ko-KR';
/** 화면이 번역(tf)·지역 표기를 꽂는다. */
export function setAuctionTranslator(fn: (ko: string, ...values: unknown[]) => string, loc: string) { tr = fn; locale = loc; }

/** 수량 글자: 쉼표 · 끝 0 제거 · 소수 digits 자리까지. */
export function amountText(value: number, digits = 8): string {
  if (!Number.isFinite(value)) return '—';
  return new Intl.NumberFormat(locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(value);
}
export const isUnique = (asset: string) => asset.includes('#');
/** 카드 한 줄: 「한 점」 / 「1,000개 묶음」. */
export function lotShort(asset: string, amount: number): string {
  return isUnique(asset) ? tr('한 점') : tr('{0}개 묶음', amountText(amount, 4));
}
/** 상세 한 줄: 「1,000개 한 묶음 · 한 사람이 전부 낙찰해요」 / 「한 점」. */
export function lotLong(asset: string, amount: number): string {
  return isUnique(asset) ? tr('한 점') : tr('{0}개 한 묶음 · 한 사람이 전부 낙찰해요', amountText(amount, 8));
}
/** RVN 글자(사토시 → 쉼표, 끝 0 제거). */
export function rvnText(sats: number): string {
  return `${amountText(sats / 1e8, 8)} RVN`;
}
/** 사토시 → 입력칸 글자(쉼표 없음). */
export function satsToInput(sats: number): string {
  return (sats / 1e8).toFixed(8).replace(/\.?0+$/, '');
}
/** 사람이 친 RVN 글자 → 사토시(소수 8자리 이내). 못 읽으면 null. */
export function rvnToSats(text: string): number | null {
  const t = text.trim().replace(/[\s,]/g, '');
  if (!/^\d+(\.\d{1,8})?$/.test(t)) return null;
  const [whole, frac = ''] = t.split('.');
  const n = Number(whole) * 1e8 + Number(frac.padEnd(8, '0'));
  return Number.isSafeInteger(n) ? n : null;
}
/** 개당 값(Q>1 일 때만): 1 RVN 이상은 소수 2자리, 그 아래는 유효 숫자 셋. */
export function perUnitText(sats: number, amount: number): string | null {
  if (!(amount > 1) || !Number.isFinite(sats)) return null;
  const per = sats / 1e8 / amount;
  const shown = per >= 1 ? new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(per) : new Intl.NumberFormat(locale, { maximumSignificantDigits: 3 }).format(per);
  return tr('개당 약 {0} RVN', shown);
}
export type TimeLeft = { text: string; urgent: boolean; ended: boolean };
/** 남은 시간 글자. 0 이하 = 끝(ended). 초는 쓰지 않는다. urgentUnder 보다 적게 남으면 주의색. */
export function timeLeft(ms: number, urgentUnder = HOUR): TimeLeft {
  if (!Number.isFinite(ms) || ms <= 0) return { text: tr('마감'), urgent: false, ended: true };
  if (ms < MINUTE) return { text: tr('곧 마감'), urgent: true, ended: false };
  const urgent = ms < urgentUnder;
  if (ms < HOUR) return { text: tr('{0}분 남음', Math.floor(ms / MINUTE)), urgent, ended: false };
  if (ms < DAY) return { text: tr('{0}시간 남음', Math.floor(ms / HOUR)), urgent, ended: false };
  return { text: tr('{0}일 남음', Math.floor(ms / DAY)), urgent, ended: false };
}
/** 결제 기한 띠: 「결제 기한 11시간 남음 · 기한이 지나면 다음 분에게 넘어가요」(2시간 미만 주의). */
export function payDueLine(ms: number): { text: string; urgent: boolean } {
  const left = timeLeft(ms, 2 * HOUR);
  return { text: tr('결제 기한 {0} · 기한이 지나면 다음 분에게 넘어가요', left.text), urgent: left.urgent || left.ended };
}

/** 카드·상세가 쓰는 한 경매의 요약(서명 확인은 auctionViews 를 부르기 전 applyAuctionEvent 가 이미 했다). */
export type AuctionSummary = {
  id: string; asset: string; amount: number; description: string; seller: string;
  closesAt: number; priceSats: number; hasBid: boolean; bids: number; nextSats: number | null;
  state: 'live' | 'ended' | 'closed' | 'settled' | 'cancelled';
  payDeadline: number | null; payer: string | null; passed: boolean;
};
export function summarize(view: AuctionView): AuctionSummary {
  const l = view.listing.event.body as Listing, top = winner(view), payer = currentWinner(view);
  const price = view.close && payer ? (payer.event.body as Bid).amountSats : top ? (top.event.body as Bid).amountSats : l.startSats;
  const valid = view.bids.filter(r => r.receivedAt < l.closesAt && (r.event.body as Bid).amountSats >= l.startSats).length;
  return {
    id: view.listing.event.id, asset: l.asset, amount: lotAmount(l), description: l.description, seller: view.listing.event.address,
    closesAt: l.closesAt, priceSats: price, hasBid: !!top, bids: valid, nextSats: view.close ? null : top ? nextBidSats((top.event.body as Bid).amountSats) : l.startSats,
    state: view.cancel ? 'cancelled' : view.settlement ? 'settled' : view.close ? 'closed' : 'live',
    payDeadline: payDeadline(view), payer: view.close && payer ? payer.event.address : null, passed: view.closes.length > 1,
  };
}
/** 「진행 중인 경매」 줄: 아직 마감 전인 것만, 마감 임박 순, 최대 max 장. 0이면 빈 배열(부르는 쪽이 줄째 숨긴다). */
export function liveRow(rows: Parameters<typeof auctionViews>[0], serverNow: number, max = 8): AuctionSummary[] {
  const out: AuctionSummary[] = [];
  for (const view of auctionViews(rows)) {
    try { const s = summarize(view); if (s.state === 'live' && s.closesAt > serverNow) out.push(s); } catch { /* 깨진 기록은 줄에 넣지 않는다 */ }
  }
  return out.sort((a, b) => a.closesAt - b.closesAt || (a.id < b.id ? -1 : 1)).slice(0, max);
}
/** 값 줄(카드·상세 같은 규칙): 입찰 있으면 「현재 120 RVN」, 없으면 「시작가 50 RVN」. */
export function priceLine(s: Pick<AuctionSummary, 'priceSats' | 'hasBid'>): string {
  return s.hasBid ? tr('현재 {0}', rvnText(s.priceSats)) : tr('시작가 {0}', rvnText(s.priceSats));
}

/** 한국어 마감 시각(기기 현지 시간). 날짜는 실제 마감 날짜 그대로 — 자정 전에 보는 0~5시 마감은 「내일 새벽」,
 *  자정 지나 보면 「오늘 새벽」. 「오전 12시」 오독을 막으려고 0~5시는 「새벽 N시」로 적는다. */
export function closeAtKo(closeMs: number, nowMs: number): string {
  const n = new Date(nowMs), real = new Date(closeMs), h = real.getHours(), m = real.getMinutes();
  const key = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`, tomorrow = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1);
  const day = key(real) === key(n) ? '오늘' : key(real) === key(tomorrow) ? '내일' : `${real.getMonth() + 1}월 ${real.getDate()}일`;
  const part = h < 6 ? '새벽' : h < 12 ? '오전' : h < 18 ? '오후' : '저녁';
  const hh = h <= 12 ? h : h - 12;
  return `${day} ${part} ${hh}시${m ? ` ${m}분` : ''} 마감`;
}
