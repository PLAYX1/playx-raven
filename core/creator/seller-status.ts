import { plain, type Loose } from './bytes';
import { arcadeGatewayOrigin, checkNostrEnvelope, type ArcadeListing } from './arcade-listing';

/*
 * 판매자 상태판 1단계 — 「이 판매자 컴퓨터가 **지금** 열려 있다」 신호 읽기. Nostr kind 31407 rv.seller-status/1. 순수 함수만. (2026-11-28)
 *
 * 형식 정본 = 데스크탑 playx-raven `src-tauri/src/seller_status.rs`(쓰는 쪽) + 이 파일(읽는 쪽). 글자 하나까지 같아야 한다 — 시험이 같은 글로 대조한다.
 *   tags    = [["d","rv.seller-status"],["t","ravenvault-seller-status"],["expiration","<at+1800>"]]
 *   content = { kind:'rv.seller-status/1', state:'open'|'closed', at, app, name?, gw?, gwMs?, shopOpen?, auto?, games:[문서 CID…], gameCount }
 *   · auto(12-17, 파일 상품을 파는 컴퓨터만): true = 결제가 확인되면 저절로 보낸다 · false = 판매자가 직접 보낸다 · 칸 없음(0.9.84 이하) = 모른다. 안내에만 쓰고 결제 판단에는 쓰지 않는다.
 *   · 판매자 데스크탑이 켜져 있는 동안 5분마다 올린다(덮어쓰기 글 — 릴레이에는 판매자마다 마지막 하나). 끌 때 closed 를 시도한다.
 *   · 겉봉투 열쇠 = 오락실 쪽지(31405) 겉봉투 열쇠. 쪽지 안쪽 판매자 서명 문구에 그 공개키가 들어 있어, **쪽지의 nostrPubkey 와 같은
 *     공개키의 신호만** 그 게임의 판매자 신호로 본다(남이 「이 게임 판매자 열려 있음」을 대신 쓸 수 없다).
 *   · 믿는 것은 「켜져 있다」는 힌트뿐: gw 도 쪽지 gw 처럼 힌트다(받은 바이트는 CID·서명으로 다시 본다 · 사이트가 SSRF 방어를 따로 한다).
 *
 * 「지금 영업 중」 = state 가 open 이고 12분 안의 신호(데스크탑 박동 5분의 두 배 넘게 — 한 번 놓쳐도 깜빡이지 않는다).
 * 신호가 없으면 아무것도 바꾸지 않는다(옛 데스크탑 · 신호 못 받음 = 예전 그대로 표시 없음).
 */

export const SELLER_STATUS_KIND = 31407;
export const SELLER_STATUS_TAG = 'ravenvault-seller-status';
export const SELLER_STATUS_FORMAT = 'rv.seller-status/1';
export const SELLER_STATUS_D = 'rv.seller-status';
/** 이 시간(초) 안의 open 신호면 「지금 영업 중」. */
export const SELLER_STATUS_FRESH_SEC = 12 * 60;
/** 이보다 오래된 신호는 「마지막 확인」에도 쓰지 않는다(릴레이 만료 30분 · 지운 것을 지키지 않는 릴레이도 있다). */
export const SELLER_STATUS_KEEP_SEC = 24 * 3600;
export const SELLER_STATUS_MAX_GAMES = 50;

const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58})$/;

export type SellerStatus = {
  /** 겉봉투 공개키(x-only 64 hex) — 오락실 쪽지의 nostrPubkey 와 맞춘다. */
  pubkey: string;
  state: 'open' | 'closed';
  /** 신호 시각(겉봉투 created_at = content.at). */
  at: number;
  app: string | null;
  name: string | null;
  /** 판매자가 지금 적은 자기 게이트웨이 원점(모양이 틀리면 null). */
  gateway: string | null;
  /** 판매자 컴퓨터가 자기 바깥 주소를 두드려 답을 받기까지(ms) — 대략의 빠르기. */
  gwMs: number | null;
  shopOpen: boolean | null;
  /** 산 파일을 저절로 보내나. 칸이 없거나 모양이 틀리면 null(모른다). */
  auto: boolean | null;
  games: string[];
  gameCount: number;
  eventId: string;
};

/** 화면용: open = 지금 영업 중 · lastSeen = 마지막 신호 시각 · gwMs = 응답 빠르기(open 일 때만). */
export type SellerLive = { open: boolean; lastSeen: number; gwMs: number | null };

const str = (v: Loose, max: number): string | null => (typeof v === 'string' && v.trim() && v.length <= max && !/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩﻿]/.test(v) ? v : null);

/** 받은 이벤트 하나 → 신호. 겉봉투·종류·태그·모양 중 하나라도 틀리면 null. now 보다 10분 넘게 앞선 시각은 버린다. */
export function parseSellerStatusEvent(raw: unknown, now = Math.floor(Date.now() / 1000)): SellerStatus | null {
  const e = checkNostrEnvelope(raw);
  if (!e || e.kind !== SELLER_STATUS_KIND || !e.tags.some(t => t[0] === 't' && t[1] === SELLER_STATUS_TAG)) return null;
  const ds = e.tags.filter(t => t[0] === 'd');
  if (ds.length !== 1 || ds[0][1] !== SELLER_STATUS_D) return null;
  if (e.created_at > now + 600) return null;
  let c: Loose;
  try { c = JSON.parse(e.content); } catch { return null; }
  if (!plain(c) || c.kind !== SELLER_STATUS_FORMAT || (c.state !== 'open' && c.state !== 'closed') || c.at !== e.created_at) return null;
  if (!Array.isArray(c.games) || c.games.length > SELLER_STATUS_MAX_GAMES || !c.games.every((g: unknown) => typeof g === 'string' && CID.test(g))) return null;
  const gameCount = Number.isSafeInteger(c.gameCount) && c.gameCount >= c.games.length && c.gameCount <= 100_000 ? c.gameCount : c.games.length;
  const open = c.state === 'open';
  const gwMs = open && Number.isSafeInteger(c.gwMs) && c.gwMs >= 0 && c.gwMs <= 60_000 ? c.gwMs : null;
  return {
    pubkey: e.pubkey, state: c.state, at: e.created_at, app: str(c.app, 20), name: open ? str(c.name, 40) : null,
    gateway: open ? arcadeGatewayOrigin(c.gw) : null, gwMs: open && arcadeGatewayOrigin(c.gw) ? gwMs : null,
    shopOpen: open && typeof c.shopOpen === 'boolean' ? c.shopOpen : null, auto: open && typeof c.auto === 'boolean' ? c.auto : null, games: open ? [...c.games] : [], gameCount: open ? gameCount : 0, eventId: e.id,
  };
}

/** 공개키마다 가장 새 신호(같은 시각이면 closed → 이벤트 id 작은 것). 하루 넘은 것은 버린다. */
export function pickSellerStatus(raws: readonly unknown[], now = Math.floor(Date.now() / 1000)): Map<string, SellerStatus> {
  const best = new Map<string, SellerStatus>();
  for (const raw of raws.slice(0, 300)) {
    const s = parseSellerStatusEvent(raw, now);
    if (!s || now - s.at > SELLER_STATUS_KEEP_SEC) continue;
    const cur = best.get(s.pubkey);
    const wins = !cur || s.at > cur.at || (s.at === cur.at && ((s.state === 'closed' && cur.state === 'open') || (s.state === cur.state && s.eventId < cur.eventId)));
    if (wins) best.set(s.pubkey, s);
  }
  return best;
}

/** 지금 영업 중인가 — open 이고 12분 안. */
export const isSellerOpen = (s: Pick<SellerStatus, 'state' | 'at'> | null | undefined, now = Math.floor(Date.now() / 1000)): boolean =>
  !!s && s.state === 'open' && now - s.at <= SELLER_STATUS_FRESH_SEC && s.at <= now + 600;

/** 화면용 요약. 신호가 없으면 null(화면은 아무 표시도 하지 않는다 — 예전 그대로). */
export function sellerLive(s: SellerStatus | null | undefined, now = Math.floor(Date.now() / 1000)): SellerLive | null {
  if (!s) return null;
  const open = isSellerOpen(s, now);
  return { open, lastSeen: s.at, gwMs: open ? s.gwMs : null };
}

/** 이 쪽지(일반 판매자 게임)의 판매자 신호 — 같은 겉봉투 공개키의 것만. */
export const statusForListing = (l: Pick<ArcadeListing, 'nostrPubkey'>, statuses: ReadonlyMap<string, SellerStatus>): SellerStatus | null =>
  statuses.get(l.nostrPubkey) ?? null;

/**
 * 판매자 게이트웨이 고르기: 같은 판매자의 **지금 열린** 신호에 gw 가 있으면 그것(앱을 다시 켜 터널 주소가 바뀌어도 5분 안에 새 주소),
 * 아니면 쪽지 gw 그대로(신호 없음 · 오래됨 · closed = 예전 그대로).
 */
export function freshGateway(l: Pick<ArcadeListing, 'nostrPubkey' | 'gateway'>, statuses: ReadonlyMap<string, SellerStatus>, now = Math.floor(Date.now() / 1000)): string | null {
  const s = statusForListing(l, statuses);
  return s && isSellerOpen(s, now) && s.gateway ? s.gateway : l.gateway;
}

/** 릴레이 필터(사이트·시험이 같은 물음을 쓴다). since = 하루 전. */
export const sellerStatusFilter = (now = Math.floor(Date.now() / 1000), limit = 300) =>
  ({ kinds: [SELLER_STATUS_KIND], '#t': [SELLER_STATUS_TAG], since: now - SELLER_STATUS_KEEP_SEC, limit });
