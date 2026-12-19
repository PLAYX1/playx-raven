/**
 * 중고글 릴레이 — 동네(area)별로 판매글을 읽고 쓰는 얇은 클라이언트(NIP-01 REQ/EVENT/OK).
 *
 * - 릴레이 주소는 반드시 인자로 받는다. 기본값 없음(공개 웹은 CSP connect-src 의 고정 호스트만 열린다).
 * - 접속 수단은 주입한다: connect(url) → WebSocket 같은 것. Nostr 릴레이는 HTTP fetch 가 아니라
 *   웹소켓으로 말하므로 fetch 대신 같은 원리(주입)로 연결 함수를 받는다. 폰·웹은 `url => new WebSocket(url)`.
 * - 웹에서는 canConnect 에 phone/platform/connect-policy 의 platformCanConnect 를 넣어 CSP 밖 주소를 미리 거절한다.
 * - 가게 컴퓨터(RavenVault Desktop 연결 서버)의 릴레이는 기존 대화와 같은 주소(core/mesh/chat.ts chatRelayUrl)를 쓴다.
 * - 받은 이벤트는 모두 parseListingEvent 로 서명·모양·정확 위치를 다시 검사하고, 틀린 것은 조용히 버린다.
 */
import { chatRelayUrl } from '../../mesh/chat';
import { nearbyAreas, isArea } from './geo';
import { parseListingEvent, verifyNostrEvent, USED_LISTING_KIND, USED_TAG, type NostrEvent, type UsedListing } from './listing';

/** 브라우저 WebSocket·RN WebSocket 이 모두 맞는 최소 모양. */
export type WebSocketLike = {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
};
export type ConnectRelay = (url: string) => WebSocketLike;
export type NostrFilter = { kinds: number[]; '#t': string[]; '#g'?: string[]; authors?: string[]; '#d'?: string[]; since?: number; until?: number; limit: number };
/** 판매글 밖 조회 필터(거래 후기 등). kinds 는 꼭 있어야 한다. */
export type RawFilter = { kinds: number[]; authors?: string[]; '#p'?: string[]; '#t'?: string[]; '#a'?: string[]; since?: number; limit: number };
export type UsedRelayOptions = {
  /** 접속할 릴레이(wss://…, 가게 컴퓨터는 ws://사설IP). 1~8개. 기본값 없음. */
  relays: string[];
  connect: ConnectRelay;
  /** 릴레이 하나당 기다릴 시간(ms). 기본 8000, 1000~30000. */
  timeoutMs?: number;
  /** 추가 허용 검사(웹: platformCanConnect). false 면 그 릴레이는 오류로 기록하고 건너뛴다. */
  canConnect?: (url: string) => boolean;
};
export type RelayListing = { listing: UsedListing; event: NostrEvent; relays: string[] };
export type RelayFetchResult = { items: RelayListing[]; errors: { relay: string; message: string }[] };
export type RelayPublishResult = { relay: string; ok: boolean; message: string };
export type UsedRelayClient = {
  /** 동네 칸(5자리)의 글. nearby=true 면 둘레 8칸까지(최대 9칸). 최신순, 같은 글은 마지막 서명만. */
  fetchArea(area: string, opts?: { nearby?: boolean; since?: number; limit?: number; includeSold?: boolean }): Promise<RelayFetchResult>;
  /**
   * 12-05 대표: 전 세계 글(동네로 거르지 않는다 — '#g' 없이 '#t' ravenvault-used 만). 최신순. until(초)을 주면 그보다 앞선 글(다음 쪽).
   * 동네(geohash)는 글마다 그대로 남아 화면이 「가까워요」·지역 이름을 붙인다.
   */
  fetchWorld(opts?: { until?: number; limit?: number; includeSold?: boolean }): Promise<RelayFetchResult>;
  /** 한 판매자의 글(내 가게 화면·상태 갱신 확인용). */
  fetchSeller(seller: string, opts?: { limit?: number; includeWithdrawn?: boolean }): Promise<RelayFetchResult>;
  /** 판매글이 아닌 서명 이벤트(거래 후기·판매자 답) 읽기 — 모양·서명만 검사하고 kind 가 맞는 것만. 같은 번호는 한 번. */
  fetchEvents(filter: RawFilter): Promise<{ events: NostrEvent[]; errors: { relay: string; message: string }[] }>;
  /** 서명된 판매글(buildListingEvent 결과)을 모든 릴레이에 올린다. 릴레이별 OK 결과. */
  publish(event: NostrEvent): Promise<RelayPublishResult[]>;
  /**
   * 12-07 서명된 판매글을 고른 릴레이에만 다시 보낸다(내 글 지키기 — keep.ts). 이 클라이언트에 정해 둔 릴레이 밖 주소는 무시한다.
   * 서명·모양은 publish 와 똑같이 검사한다. 릴레이는 이미 가진 글이면 OK(duplicate)로 답한다.
   */
  publishTo(event: NostrEvent, only: readonly string[]): Promise<RelayPublishResult[]>;
  /** 쪽지 포장(kind 1059 등 판매글이 아닌 서명 이벤트)을 모든 릴레이에 올린다. 모양·서명만 검사한다. */
  publishAny(event: NostrEvent): Promise<RelayPublishResult[]>;
  /** 나(공개키)에게 온 선물 포장을 읽는다. 풀어 보는 것은 호출자(openGiftWrap)가 한다. */
  fetchWraps(me: string, opts?: { since?: number; limit?: number }): Promise<{ events: NostrEvent[]; errors: { relay: string; message: string }[] }>;
};

const PRIVATE = (host: string) => {
  const o = host.split('.').map(Number);
  const v4 = /^\d+\.\d+\.\d+\.\d+$/.test(host) && o.every(n => n >= 0 && n <= 255);
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local') || (v4 && (o[0] === 10 || (o[0] === 192 && o[1] === 168) || (o[0] === 172 && o[1] >= 16 && o[1] <= 31)));
};
/** wss:// 는 어디든, ws:// 는 이 컴퓨터·같은 집 사설망만. 사용자명·암호·조각(#) 거절. 정규화한 주소를 돌려준다. */
export function checkRelayUrl(raw: string): string {
  let url: URL;
  try { url = new URL(String(raw).trim()); } catch { throw new Error('릴레이 주소(wss://…)를 확인해 주세요.'); }
  if (url.username || url.password || url.hash) throw new Error('사용자명·암호 없이 릴레이 주소만 넣어 주세요.');
  if (url.protocol === 'wss:' || (url.protocol === 'ws:' && PRIVATE(url.hostname))) return url.href;
  throw new Error('외부 릴레이는 wss:// 만 쓸 수 있어요(ws:// 는 같은 집 가게 컴퓨터만).');
}
/** RavenVault Desktop 연결 주소(http://192.168.x.x:8790 등) → 그 컴퓨터의 릴레이(…/api/relay). 기존 대화 코드 재사용. */
export function relayUrlFromCompanion(origin: string): string { return chatRelayUrl(origin); }

/** 동네 조회 필터. 5자리 g 태그로 찾는다(넓게 찾기는 nearby). */
export function areaFilter(area: string, opts: { nearby?: boolean; since?: number; limit?: number } = {}): NostrFilter {
  if (!isArea(area)) throw new Error('동네 코드는 5자리여야 해요.');
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 200), 1), 500);
  return { kinds: [USED_LISTING_KIND], '#t': [USED_TAG], '#g': opts.nearby ? nearbyAreas(area) : [area], ...(Number.isSafeInteger(opts.since) ? { since: opts.since } : {}), limit };
}

/** 전 세계 조회 필터 — 동네 태그 없이 우리 앱 중고글 표시('#t')만. limit 1~500(기본 200), until 이 있으면 그 앞 글만(쪽 넘기기). */
export function worldFilter(opts: { until?: number; limit?: number } = {}): NostrFilter {
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 200), 1), 500);
  return { kinds: [USED_LISTING_KIND], '#t': [USED_TAG], ...(Number.isSafeInteger(opts.until) && (opts.until as number) > 0 ? { until: opts.until } : {}), limit };
}

/** 같은 (판매자, 글 번호)는 created_at 이 가장 큰 것만(같으면 id 사전순 작은 것 — NIP-01 교체 규칙). 최신순 정렬. */
export function mergeLatest(events: NostrEvent[]): NostrEvent[] {
  const best = new Map<string, NostrEvent>();
  for (const e of events) {
    const d = e.tags.find(t => t[0] === 'd')?.[1] ?? '';
    const key = `${e.pubkey}:${e.kind}:${d}`, cur = best.get(key);
    if (!cur || e.created_at > cur.created_at || (e.created_at === cur.created_at && e.id < cur.id)) best.set(key, e);
  }
  return [...best.values()].sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1));
}

type Frame = unknown[];
/** 릴레이 하나와 한 번 주고받기. handle 이 true 를 돌려주면 끝. 시간이 다 되면 timedOut=true 로 끝난다(오류 아님). */
export function talk(url: string, connect: ConnectRelay, frames: Frame[], handle: (m: Frame) => boolean, timeoutMs: number): Promise<{ timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    let ws: WebSocketLike, done = false;
    const finish = (err?: Error, timedOut = false) => {
      if (done) return; done = true; clearTimeout(timer);
      try { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; ws.close(); } catch { /* 이미 닫힘 */ }
      if (err) reject(err); else resolve({ timedOut });
    };
    const timer = setTimeout(() => finish(undefined, true), timeoutMs);
    try { ws = connect(url); } catch { clearTimeout(timer); reject(new Error('릴레이에 연결하지 못했어요.')); return; }
    ws.onopen = () => { try { for (const f of frames) ws.send(JSON.stringify(f)); } catch { finish(new Error('릴레이에 보내지 못했어요.')); } };
    ws.onerror = () => finish(new Error('릴레이 연결이 끊겼어요.'));
    ws.onclose = () => finish(new Error('릴레이가 연결을 닫았어요.'));
    ws.onmessage = ev => {
      if (typeof ev?.data !== 'string' || ev.data.length > 300_000) return;
      let m: unknown; try { m = JSON.parse(ev.data); } catch { return; }
      if (!Array.isArray(m)) return;
      try { if (handle(m)) finish(); } catch (e) { finish(e instanceof Error ? e : new Error('릴레이 응답을 읽지 못했어요.')); }
    };
  });
}

export function createUsedRelayClient(options: UsedRelayOptions): UsedRelayClient {
  if (!options || typeof options.connect !== 'function') throw new Error('릴레이 연결 기능이 필요해요.');
  if (!Array.isArray(options.relays) || options.relays.length < 1 || options.relays.length > 8) throw new Error('릴레이 주소를 1~8개 넣어 주세요.');
  const relays = [...new Set(options.relays.map(checkRelayUrl))];
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 8000, 1000), 30000);
  const allowed = (url: string) => !options.canConnect || options.canConnect(url);

  async function query(filter: NostrFilter, includeSold: boolean, includeWithdrawn = false): Promise<RelayFetchResult> {
    const errors: RelayFetchResult['errors'] = [], seenOn = new Map<string, Set<string>>(), events: NostrEvent[] = [];
    await Promise.all(relays.map(async relay => {
      if (!allowed(relay)) { errors.push({ relay, message: '이 화면에서는 연결할 수 없는 릴레이예요.' }); return; }
      const sub = 'rvused' + Math.random().toString(36).slice(2, 10);
      let count = 0;
      try {
        await talk(relay, options.connect, [['REQ', sub, filter]], m => {
          if (m[1] !== sub) return false;
          if (m[0] === 'EOSE') return true;
          if (m[0] === 'CLOSED') throw new Error(typeof m[2] === 'string' ? `릴레이가 거절: ${m[2].slice(0, 120)}` : '릴레이가 조회를 거절했어요.');
          if (m[0] !== 'EVENT') return false;
          if (++count > filter.limit) return true;
          let ev: NostrEvent; try { ev = verifyNostrEvent(m[2]); parseListingEvent(ev); } catch { return false; }
          if (filter.authors && !filter.authors.includes(ev.pubkey)) return false;
          if (!seenOn.has(ev.id)) { seenOn.set(ev.id, new Set()); events.push(ev); }
          seenOn.get(ev.id)!.add(relay);
          return false;
        }, timeoutMs);
      } catch (e) { errors.push({ relay, message: e instanceof Error ? e.message : '릴레이 오류' }); }
    }));
    const items: RelayListing[] = [];
    for (const event of mergeLatest(events)) {
      const listing = parseListingEvent(event);
      if (filter['#g'] && !filter['#g'].includes(listing.area)) continue;
      if (listing.status === 'withdrawn' && !includeWithdrawn) continue; // 판매자가 내린 글은 목록에 안 보인다(거래 기록 계산만 따로 본다)
      if (!includeSold && listing.status === 'sold') continue;
      items.push({ listing, event, relays: [...(seenOn.get(event.id) ?? [])] });
    }
    return { items, errors };
  }

  return {
    fetchArea(area, opts = {}) { return query(areaFilter(area, opts), opts.includeSold ?? false); },
    fetchWorld(opts = {}) { return query(worldFilter(opts), opts.includeSold ?? false); },
    fetchSeller(seller, opts = {}) {
      if (typeof seller !== 'string' || !/^[a-f0-9]{64}$/.test(seller)) return Promise.reject(new Error('판매자 열쇠를 확인해 주세요.'));
      const limit = Math.min(Math.max(Math.floor(opts.limit ?? 200), 1), 500);
      return query({ kinds: [USED_LISTING_KIND], '#t': [USED_TAG], authors: [seller], limit }, true, opts.includeWithdrawn === true);
    },
    async fetchEvents(filter) {
      if (!filter || !Array.isArray(filter.kinds) || !filter.kinds.length || filter.kinds.some(k => !Number.isSafeInteger(k))) throw new Error('찾을 종류를 확인해 주세요.');
      const limit = Math.min(Math.max(Math.floor(filter.limit ?? 200), 1), 500);
      const clean: RawFilter = { ...filter, limit };
      const errors: { relay: string; message: string }[] = [], byId = new Map<string, NostrEvent>();
      await Promise.all(relays.map(async relay => {
        if (!allowed(relay)) { errors.push({ relay, message: '이 화면에서는 연결할 수 없는 릴레이예요.' }); return; }
        const sub = 'rvev' + Math.random().toString(36).slice(2, 10);
        let count = 0;
        try {
          await talk(relay, options.connect, [['REQ', sub, clean]], m => {
            if (m[1] !== sub) return false;
            if (m[0] === 'EOSE') return true;
            if (m[0] === 'CLOSED') throw new Error(typeof m[2] === 'string' ? `릴레이가 거절: ${m[2].slice(0, 120)}` : '릴레이가 조회를 거절했어요.');
            if (m[0] !== 'EVENT') return false;
            if (++count > limit) return true;
            try {
              const ev = verifyNostrEvent(m[2]);
              if (!clean.kinds.includes(ev.kind) || (clean.authors && !clean.authors.includes(ev.pubkey))) return false;
              if (clean['#p'] && !ev.tags.some(t => t[0] === 'p' && clean['#p']!.includes(t[1]))) return false;
              if (clean['#t'] && !ev.tags.some(t => t[0] === 't' && clean['#t']!.includes(t[1]))) return false;
              byId.set(ev.id, ev);
            } catch { /* 틀린 것은 버린다 */ }
            return false;
          }, timeoutMs);
        } catch (e) { errors.push({ relay, message: e instanceof Error ? e.message : '릴레이 오류' }); }
      }));
      return { events: [...byId.values()], errors };
    },
    async publish(event) {
      const ev = verifyNostrEvent(event); parseListingEvent(ev);
      return send(ev);
    },
    async publishTo(event, only) {
      const ev = verifyNostrEvent(event); parseListingEvent(ev);
      const want = new Set((Array.isArray(only) ? only : []).map(u => { try { return checkRelayUrl(u); } catch { return ''; } }));
      return send(ev, relays.filter(r => want.has(r)));
    },
    async publishAny(event) { return send(verifyNostrEvent(event)); },
    async fetchWraps(me, opts = {}) {
      if (!/^[a-f0-9]{64}$/.test(me)) throw new Error('내 공개키를 확인해 주세요.');
      const limit = Math.min(Math.max(Math.floor(opts.limit ?? 300), 1), 1000);
      const filter = { kinds: [1059], '#p': [me], ...(Number.isSafeInteger(opts.since) ? { since: opts.since } : {}), limit };
      const errors: { relay: string; message: string }[] = [], byId = new Map<string, NostrEvent>();
      await Promise.all(relays.map(async relay => {
        if (!allowed(relay)) { errors.push({ relay, message: '이 화면에서는 연결할 수 없는 릴레이예요.' }); return; }
        const sub = 'rvdm' + Math.random().toString(36).slice(2, 10);
        let count = 0;
        try {
          await talk(relay, options.connect, [['REQ', sub, filter]], m => {
            if (m[1] !== sub) return false;
            if (m[0] === 'EOSE') return true;
            if (m[0] === 'CLOSED') throw new Error(typeof m[2] === 'string' ? `릴레이가 거절: ${m[2].slice(0, 120)}` : '릴레이가 조회를 거절했어요.');
            if (m[0] !== 'EVENT') return false;
            if (++count > limit) return true;
            try { const ev = verifyNostrEvent(m[2]); if (ev.kind === 1059 && ev.tags.some(t => t[0] === 'p' && t[1] === me)) byId.set(ev.id, ev); } catch { /* 틀린 것은 버린다 */ }
            return false;
          }, timeoutMs);
        } catch (e) { errors.push({ relay, message: e instanceof Error ? e.message : '릴레이 오류' }); }
      }));
      return { events: [...byId.values()], errors };
    },
  };
  function send(ev: NostrEvent, to: readonly string[] = relays): Promise<RelayPublishResult[]> {
    {
      return Promise.all(to.map(async (relay): Promise<RelayPublishResult> => {
        if (!allowed(relay)) return { relay, ok: false, message: '이 화면에서는 연결할 수 없는 릴레이예요.' };
        let result: RelayPublishResult = { relay, ok: false, message: '릴레이가 답하지 않았어요(올라갔는지 모름).' };
        try {
          await talk(relay, options.connect, [['EVENT', ev]], m => {
            if (m[0] !== 'OK' || m[1] !== ev.id) return false;
            result = { relay, ok: m[2] === true, message: typeof m[3] === 'string' ? m[3].slice(0, 200) : '' };
            return true;
          }, timeoutMs);
        } catch (e) { result = { relay, ok: false, message: e instanceof Error ? e.message : '릴레이 오류' }; }
        return result;
      }));
    }
  }
}
