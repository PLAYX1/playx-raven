/** 경매·거래 알림 계산 — 순수 함수. 저장소·네트워크·시계를 직접 부르지 않고 시각은 인자로 받는다.
 * 내가 누구인지는 서명된 이벤트의 `address`(입찰자 주소)로 판별한다. */
import { auctionViews, currentWinner, nextInLine, payDeadline, winner, type Bid, type Listing, type ReceivedEvent } from './auction';

export type MarketAlertKind = 'outbid' | 'won' | 'lost' | 'ending_soon' | 'my_listing_sold' | 'my_auction_bid' | 'auction_closed_unsold' | 'pay_due' | 'my_turn' | 'pass_ready';
export type MarketAlert = { id: string; kind: MarketAlertKind; auction?: string; asset?: string; amountSats?: number; at: number };
export type SeenAlerts = { ids: string[] };
export const DEFAULT_ENDING_SOON_MS = 3_600_000;

type Input = { me: string; views: ReturnType<typeof auctionViews>; now: number; endingSoonMs?: number };
const amountOf = (row: ReceivedEvent) => (row.event.body as Bid).amountSats;

/** 현재 상태에서 켜져 있는 알림을 모두 계산한다. 같은 사건은 언제 다시 계산해도 같은 id 가 된다. */
export function computeAlerts(input: Input): MarketAlert[] {
  const { me, views, now } = input;
  const soon = input.endingSoonMs ?? DEFAULT_ENDING_SOON_MS;
  const out: MarketAlert[] = [];
  if (!me) return out;
  for (const view of views) {
    if (view.cancel) continue;
    const listing = view.listing.event.body as Listing, auction = view.listing.event.id, asset = listing.asset;
    let top: ReceivedEvent | undefined;
    try { top = winner(view); } catch { continue; }
    // winner() 와 같은 기준으로 인정되는 입찰만 센다.
    const valid = view.bids.filter(r => r.event.body.type === 'bid' && r.event.body.auction === auction && r.event.body.amountSats >= listing.startSats && r.receivedAt < listing.closesAt);
    const closed = now >= listing.closesAt;
    const base = { auction, asset };
    // 낙찰 확정 뒤: 결제할 차례(낙찰자 · 넘겨받은 차점자) · 결제 기한이 지난 판매자(다음 분에게 넘기기).
    if (view.close && !view.settlement) {
      const due = payDeadline(view)!, payer = currentWinner(view);
      if (view.listing.event.address === me && now >= due && nextInLine(view)) out.push({ id: `pass_ready:${auction}:${view.close.event.id}`, kind: 'pass_ready', ...base, at: due });
      if (payer && payer.event.address === me && now < due) out.push(view.closes.length > 1
        ? { id: `my_turn:${auction}:${view.close.event.id}`, kind: 'my_turn', ...base, amountSats: amountOf(payer), at: view.close.receivedAt }
        : { id: `pay_due:${auction}:${view.close.event.id}`, kind: 'pay_due', ...base, amountSats: amountOf(payer), at: view.close.receivedAt });
    }
    if (view.listing.event.address === me) {
      for (const bid of valid) if (bid.event.address !== me) out.push({ id: `my_auction_bid:${auction}:${bid.event.id}`, kind: 'my_auction_bid', ...base, amountSats: amountOf(bid), at: bid.receivedAt });
      if (closed) {
        if (top) out.push({ id: `my_listing_sold:${auction}`, kind: 'my_listing_sold', ...base, amountSats: amountOf(top), at: listing.closesAt });
        else out.push({ id: `auction_closed_unsold:${auction}`, kind: 'auction_closed_unsold', ...base, at: listing.closesAt });
      }
      continue;
    }
    const mine = valid.filter(r => r.event.address === me);
    if (!mine.length || !top) continue;
    const myBest = Math.max(...mine.map(amountOf));
    const iAmTop = top.event.address === me;
    if (closed) {
      out.push(iAmTop
        ? { id: `won:${auction}`, kind: 'won', ...base, amountSats: amountOf(top), at: listing.closesAt }
        : { id: `lost:${auction}`, kind: 'lost', ...base, amountSats: amountOf(top), at: listing.closesAt });
      continue;
    }
    if (!iAmTop && amountOf(top) > myBest) out.push({ id: `outbid:${auction}:${top.event.id}`, kind: 'outbid', ...base, amountSats: amountOf(top), at: top.receivedAt });
    if (!iAmTop && listing.closesAt - now <= soon) out.push({ id: `ending_soon:${auction}`, kind: 'ending_soon', ...base, at: now });
  }
  return out.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** 지금 내가 해야 할 경매 일 수(지갑 첫 화면 오늘 카드): 낙찰 확정하기 · 결제하기 · 다음 분에게 넘기기. 시각은 서버 시각 기준으로 넣는다. */
export function auctionTodoCount(me: string, views: ReturnType<typeof auctionViews>, now: number): number {
  if (!me) return 0;
  let n = 0;
  for (const view of views) {
    if (view.cancel || view.settlement) continue;
    const listing = view.listing.event.body as Listing, seller = view.listing.event.address === me;
    try {
      if (!view.close) { if (seller && now >= listing.closesAt && winner(view)) n++; continue; }
      const due = payDeadline(view)!;
      if (seller && now >= due && nextInLine(view)) n++;
      else if (!seller && now < due && currentWinner(view)?.event.address === me) n++;
    } catch { /* 깨진 기록은 세지 않는다 */ }
  }
  return n;
}

const MAX_SEEN = 1000, MAX_ID = 300;
export function newAlerts(all: MarketAlert[], seen: SeenAlerts): MarketAlert[] {
  const known = new Set(seen.ids), fresh = new Set<string>();
  return all.filter(a => { if (known.has(a.id) || fresh.has(a.id)) return false; fresh.add(a.id); return true; });
}
/** 본 알림 id 를 오래된 것부터 limit 개까지만 남긴다. */
export function markSeen(seen: SeenAlerts, alerts: MarketAlert[], limit = 200): SeenAlerts {
  const ids = [...seen.ids];
  for (const a of alerts) if (!ids.includes(a.id)) ids.push(a.id);
  const cap = Math.max(0, Math.floor(limit));
  return { ids: cap ? ids.slice(-cap) : [] };
}
export function encodeSeen(seen: SeenAlerts): string { return JSON.stringify({ v: 1, ids: seen.ids }); }
export function decodeSeen(text: string): SeenAlerts {
  try {
    if (typeof text !== 'string' || text.length > 400_000) return { ids: [] };
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || data.v !== 1 || !Array.isArray(data.ids) || data.ids.length > MAX_SEEN) return { ids: [] };
    const ids: string[] = [];
    for (const id of data.ids) if (typeof id === 'string' && id.length > 0 && id.length <= MAX_ID && !ids.includes(id)) ids.push(id);
    return { ids };
  } catch { return { ids: [] }; }
}

/** 화면 쪽 `문장()` 규칙용: {0}, {1} 자리표시자 문장과 값 배열. 이모지 없음. */
export function alertParts(alert: MarketAlert, satsToRvn: (n: number) => string): { titleKo: string; bodyKo: string; values: string[] } {
  const asset = alert.asset ?? '작품', amount = satsToRvn(alert.amountSats ?? 0);
  switch (alert.kind) {
    case 'outbid': return { titleKo: '더 높은 입찰이 들어왔어요', bodyKo: '{0} 경매에서 누군가 {1} RVN 을 불렀어요. 다시 입찰해 보세요.', values: [asset, amount] };
    case 'won': return { titleKo: '낙찰되었어요', bodyKo: '{0} 경매에서 {1} RVN 으로 낙찰되었어요. 정산을 진행해 주세요.', values: [asset, amount] };
    case 'lost': return { titleKo: '아쉽게 낙찰되지 않았어요', bodyKo: '{0} 경매가 {1} RVN 에 끝났어요.', values: [asset, amount] };
    case 'ending_soon': return { titleKo: '경매가 곧 끝나요', bodyKo: '{0} 경매가 곧 마감돼요. 지금은 내가 최고가가 아니에요.', values: [asset] };
    case 'my_listing_sold': return { titleKo: '내 작품이 낙찰되었어요', bodyKo: '{0} 경매가 {1} RVN 에 낙찰되었어요.', values: [asset, amount] };
    case 'my_auction_bid': return { titleKo: '새 입찰이 들어왔어요', bodyKo: '{0} 경매에 {1} RVN 입찰이 들어왔어요.', values: [asset, amount] };
    case 'pay_due': return { titleKo: '결제할 차례예요', bodyKo: '{0} 경매 · 결제 기한 안에 결제해 주세요. 기한이 지나면 다음 분에게 넘어가요.', values: [asset] };
    case 'my_turn': return { titleKo: '내 차례가 왔어요', bodyKo: '{0} 경매가 나에게 넘어왔어요. 결제 기한 안에 결제해 주세요.', values: [asset] };
    case 'pass_ready': return { titleKo: '결제 기한이 지났어요', bodyKo: '{0} 경매를 다음 분에게 넘길 수 있어요.', values: [asset] };
    case 'auction_closed_unsold': return { titleKo: '경매가 입찰 없이 끝났어요', bodyKo: '{0} 경매에 입찰이 없어 마감되었어요.', values: [asset] };
  }
}
export function alertText(alert: MarketAlert, satsToRvn: (n: number) => string): { title: string; body: string } {
  const p = alertParts(alert, satsToRvn);
  return { title: p.titleKo, body: p.bodyKo.replace(/\{(\d+)\}/g, (_, i) => p.values[Number(i)] ?? '') };
}
