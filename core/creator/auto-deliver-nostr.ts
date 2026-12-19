import { decrypt, encrypt, conversationKey } from '../talk/nip44';
import { checkEvent, HEX64, publicKeyOf, signEvent, type NostrEvent } from '../talk/event';
import { KIND_WRAP, unwrap, wrapFor } from '../talk/nip17';
import type { PublishResult, TalkFilter } from '../talk/relay';
import { sha256Hex, utf8 } from './bytes';
import { createLockRequest, decodeLockGrant, newLockKeypair, type Rng } from './lock';

/*
 * 「자고 있어도 팔기」 운반 — Nostr 가 기본 길, HTTP 문(/lock/request · /lock/grant)은 같은 집 안(LAN)용. (12-06)
 *
 * 왜: 판매자 집 컴퓨터는 공유기 뒤(NAT)라 인터넷 손님이 HTTP 로 닿지 못하고, 포트를 열지도 않는다.
 *     양쪽 다 릴레이로 **나가기만** 한다 — 들어오는 포트 없음.
 *
 * ① 손님 → 판매자: 열람 요청 글(RVLQ1, 결제한 주소의 서명)을 NIP-17 겉봉(kind 1059)으로 판매자 창구 열쇠에게.
 *    겉봉 안 글 = {"rvad1":"req","q":<요청 글>}. 보내는 열쇠 = **주문마다 새로 만든 일회용 열쇠**(이야기 신원 키 아님 — 누가 무엇을 샀는지 묶이지 않게).
 * ② 판매자 → 손님: 상태 글(kind 31408, 덮어쓰기 글) — tags [["d",D],["expiration",at+30일]].
 *    D = sha256("rv-auto-deliver-grant:1\n" + txid + "\n" + lockPub). 내용 = NIP-44(판매자 창구 열쇠 ↔ 손님 일회용 열쇠).
 *    내용 JSON(키 순서 고정 — 데스크탑 auto_deliver_door.rs 와 같은 바이트) =
 *      {"v":1,"s":"waiting","txid","lockPub","at","conf","need"} | {"v":1,"s":"delivered","txid","lockPub","at","grant"} | {"v":1,"s":"refused","txid","lockPub","at","code"}
 *    판매자는 여러 릴레이에 올리고 주기적으로 다시 올린다 → 판매자 컴퓨터가 나중에 꺼져도 손님이 받아 간다.
 *    🔴 열쇠 글(grant) 자체가 이미 손님 열람 공개키(lockPub)로 싸여 있다 — 릴레이·남이 내용을 봐도 곡은 못 연다. NIP-44 는 한 겹 더.
 * ③ 손님 쪽 한 함수: requestAndAwaitGrant(order) — 이미 받은 열쇠가 있으면 바로 돌려주고, 없으면 요청을 보내고 기다린다.
 *
 * 순수 함수 + 주입된 릴레이(core/talk/relay 의 query/publish 모양). 판매자 쪽 실제 운반은 데스크탑 러스트(auto_deliver_door.rs)가 한다.
 * 🔴 RV-LOCK v1 암호 조합은 아직 독립 검수 전(lock.ts 머리 주석) — 이 파일은 운반만 더한다(새 암호 없음, NIP-17/44 그대로).
 */

export const DELIVER_STATUS_KIND = 31408;
export const DELIVER_MARK = 'rvad1';
/** 릴레이에 남겨 두는 기간(만료 표) — 손님이 한 달 안에 아무 때나 받아 갈 수 있게. */
export const DELIVER_KEEP_SEC = 30 * 86_400;
/** 판매자가 같은 「전달됨」 글을 다시 올리는 간격(릴레이가 지워도 다시 생기게). */
export const DELIVER_REPUBLISH_SEC = 6 * 3600;
/** NIP-17 겉봉 시각은 최대 이틀 앞당겨진다 — 판매자는 이만큼 앞에서부터 읽는다. */
export const DELIVER_WRAP_SKEW_SEC = 2 * 86_400;
/** 판매자 창구가 켜져 있으면 기다리는 주문의 상태를 이 간격으로 새로 올린다 — 손님은 새 소식이 offlineAfterMs(3분) 없으면 「잠시 꺼져 있어요」. */
export const DELIVER_WAITING_REPUBLISH_SEC = 120;
/** 요청 글 최대 길이 — 상품 문서 곡(RVPQ1 = 요청 + 주문 원문)까지. 데스크탑 auto_deliver.rs MAX_REQUEST_BYTES 와 같다. */
export const DELIVER_REQUEST_MAX = 6000;

export type DeliverStatus =
  | { v: 1; s: 'waiting'; txid: string; lockPub: string; at: number; conf: number; need: number }
  | { v: 1; s: 'delivered'; txid: string; lockPub: string; at: number; grant: string }
  | { v: 1; s: 'refused'; txid: string; lockPub: string; at: number; code: string };

export const deliverD = (txid: string, lockPub: string): string => sha256Hex(utf8(`rv-auto-deliver-grant:1\n${txid}\n${lockPub}`));

/** 주문마다 새 일회용 열쇠(곡선 안 값만). 부르는 쪽이 주문 기록과 함께 보관한다(다시 받기용). */
export function newOrderSecret(rng: (n: number) => Uint8Array = n => globalThis.crypto.getRandomValues(new Uint8Array(n))): Uint8Array {
  for (;;) { const s = rng(32); try { publicKeyOf(s); return s; } catch { /* 곡선 밖 — 다시 */ } }
}

/** ① 손님: 요청 겉봉. */
export function packDeliverRequest(orderSecret: Uint8Array, sellerPub: string, requestText: string, now = Math.floor(Date.now() / 1000)): NostrEvent {
  const q = String(requestText).trim().replace(/\s+/g, '');
  if (!HEX64.test(sellerPub)) throw new Error('seller-pub');
  if (!q || q.length > DELIVER_REQUEST_MAX) throw new Error('request-text');
  return wrapFor(orderSecret, sellerPub, sellerPub, JSON.stringify({ [DELIVER_MARK]: 'req', q }), now);
}
/** ① 판매자: 겉봉 → (보낸 일회용 열쇠, 요청 글). 남의 것·모양 틀림은 null. */
export function openDeliverRequest(sellerSecret: Uint8Array, gift: NostrEvent): { from: string; text: string; wrapId: string } | null {
  const dm = unwrap(sellerSecret, gift);
  if (!dm) return null;
  try {
    const v = JSON.parse(dm.text) as Record<string, unknown>;
    if (v?.[DELIVER_MARK] !== 'req' || typeof v.q !== 'string' || !v.q || v.q.length > DELIVER_REQUEST_MAX) return null;
    return { from: dm.from, text: v.q, wrapId: gift.id };
  } catch { return null; }
}
export const deliverInboxFilter = (sellerPub: string, sinceSec: number): TalkFilter =>
  ({ kinds: [KIND_WRAP], '#p': [sellerPub], since: Math.max(0, Math.floor(sinceSec) - DELIVER_WRAP_SKEW_SEC), limit: 200 });

/** 상태 내용 JSON(키 순서 고정). */
export function deliverStatusJson(s: DeliverStatus): string {
  const head = { v: 1, s: s.s, txid: s.txid, lockPub: s.lockPub, at: s.at };
  if (s.s === 'waiting') return JSON.stringify({ ...head, conf: s.conf, need: s.need });
  if (s.s === 'delivered') return JSON.stringify({ ...head, grant: s.grant });
  return JSON.stringify({ ...head, code: s.code });
}
/** ② 판매자: 상태 글(시험·KAT 용 — 데스크탑은 러스트가 같은 바이트를 만든다). nonce 를 주면 암호문이 정해진다. */
export function sealDeliverStatus(sellerSecret: Uint8Array, buyerPub: string, s: DeliverStatus, nonce?: Uint8Array): NostrEvent {
  const content = encrypt(deliverStatusJson(s), conversationKey(sellerSecret, buyerPub), nonce);
  return signEvent(sellerSecret, { created_at: s.at, kind: DELIVER_STATUS_KIND, tags: [['d', deliverD(s.txid, s.lockPub)], ['expiration', String(s.at + DELIVER_KEEP_SEC)]], content });
}
const CODE = /^[a-z0-9-]{1,40}$/;
/** ② 손님: 상태 글 → 상태. 판매자 열쇠·d·txid·lockPub 가 기대와 다르면 null. */
export function openDeliverStatus(orderSecret: Uint8Array, sellerPub: string, raw: unknown, expect: { txid: string; lockPub: string }): DeliverStatus | null {
  const e = checkEvent(raw);
  if (!e || e.kind !== DELIVER_STATUS_KIND || e.pubkey !== sellerPub) return null;
  const ds = e.tags.filter(t => t[0] === 'd');
  if (ds.length !== 1 || ds[0][1] !== deliverD(expect.txid, expect.lockPub)) return null;
  let v: Record<string, unknown>;
  try { v = JSON.parse(decrypt(e.content, conversationKey(orderSecret, sellerPub))) as Record<string, unknown>; } catch { return null; }
  if (!v || v.v !== 1 || v.txid !== expect.txid || v.lockPub !== expect.lockPub || !Number.isSafeInteger(v.at)) return null;
  const head = { v: 1 as const, txid: expect.txid, lockPub: expect.lockPub, at: v.at as number };
  if (v.s === 'waiting' && Number.isSafeInteger(v.conf) && Number.isSafeInteger(v.need)) return { ...head, s: 'waiting', conf: Math.max(0, v.conf as number), need: Math.max(0, v.need as number) };
  if (v.s === 'delivered' && typeof v.grant === 'string') {
    const g = decodeLockGrant(v.grant);
    if (!g || g.txid !== expect.txid || g.lockPub !== expect.lockPub) return null;
    return { ...head, s: 'delivered', grant: v.grant };
  }
  if (v.s === 'refused' && typeof v.code === 'string' && CODE.test(v.code)) return { ...head, s: 'refused', code: v.code };
  return null;
}
export const deliverStatusFilter = (sellerPub: string, txid: string, lockPub: string): TalkFilter =>
  ({ kinds: [DELIVER_STATUS_KIND], authors: [sellerPub], '#d': [deliverD(txid, lockPub)], limit: 5 });

/* ── ③ 손님 쪽 한 함수 ─────────────────────────────────────────── */

export type BuyerOrder = {
  /** 판매자 창구 열쇠(x-only 64 hex) — 판매자 상태판(31407)·오락실 쪽지(31405)·곡 링크의 그 공개키. */
  sellerPub: string;
  txid: string;
  /** 구매자 열람 공개키(요청 글 안의 그것) */
  lockPub: string;
  /** 결제한 주소가 서명한 열람 요청 글(RVLQ1) */
  requestText: string;
  /** 이 주문의 일회용 Nostr 열쇠(newOrderSecret) — 다시 받기에 같은 값을 써야 한다. 부르는 쪽이 보관. */
  orderSecret: Uint8Array;
  /** 같은 집 안이면 판매자 컴퓨터 주소(예: http://192.168.0.10:PORT). 있으면 HTTP 문도 함께 두드린다. */
  lanOrigin?: string;
};
export type BuyerStage = 'sending' | 'confirming' | 'seller-offline' | 'delivered' | 'refused';
export type BuyerState = { stage: BuyerStage; conf?: number; need?: number; code?: string };
/** 화면 문구(한국어 원문 — 번역 사전 열쇠로도 쓴다). */
export const BUYER_STAGE_TEXT: Record<BuyerStage, string> = {
  sending: '판매자에게 요청 보내는 중',
  confirming: '결제 확인 중 · 1분 정도',
  'seller-offline': '판매자 창구가 잠시 꺼져 있어요 — 켜지면 자동으로 받아요',
  delivered: '전달 받음',
  refused: '판매자 창구가 이 결제로는 파일을 줄 수 없대요',
};
export type DeliverRelay = {
  query(filters: TalkFilter[]): Promise<{ events: NostrEvent[] }>;
  publish(event: NostrEvent): Promise<PublishResult[]>;
};
export type BuyerDeps = {
  relay: DeliverRelay;
  onState?: (s: BuyerState) => void;
  signal?: AbortSignal;
  /** 시험용 시계·잠자기 */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** 같은 집 안 HTTP(선택) */
  fetch?: (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => Promise<{ status: number; text(): Promise<string> }>;
  pollMs?: number;
  /** 요청을 보낸 뒤 판매자 소식이 이만큼 없으면 「잠시 꺼져 있어요」 */
  offlineAfterMs?: number;
  /** 소식이 없으면 이 간격으로 요청을 다시 올린다(판매자는 같은 주문을 하나로 본다) */
  resendMs?: number;
  /** 이 시간이 지나면 기다림을 멈춘다(오류 'deliver-timeout') — 다음에 다시 부르면 이어서 받는다. 없으면 끝까지 기다린다. */
  timeoutMs?: number;
  /** 이 시각(초)까지의 거절 글은 못 본 것으로 친다 — 거절된 뒤 사람이 「다시 요청하기」를 눌렀을 때 새 답만 기다린다. */
  ignoreRefusedUntil?: number;
};
export class DeliverRefused extends Error { constructor(readonly code: string, /** 판매자가 거절한 시각(초). */ readonly at = 0) { super('deliver-refused:' + code); this.name = 'DeliverRefused'; } }

/** 릴레이들의 답에서 가장 새 상태 하나(전달됨이 있으면 그것). */
export function pickDeliverStatus(order: Pick<BuyerOrder, 'orderSecret' | 'sellerPub' | 'txid' | 'lockPub'>, events: readonly unknown[]): DeliverStatus | null {
  let best: DeliverStatus | null = null;
  for (const raw of events) {
    const s = openDeliverStatus(order.orderSecret, order.sellerPub, raw, order);
    if (!s) continue;
    if (s.s === 'delivered') return s;
    if (!best || s.at > best.at) best = s;
  }
  return best;
}

/**
 * 결제 뒤 이것 하나만 부르면 된다: 이미 받은 열쇠 글이 릴레이에 있으면 곧바로 돌려주고(나갔다 다시 온 손님),
 * 없으면 요청을 보내고 상태를 보며 기다린다. 돌려주는 것 = 열쇠 글(RVLG1) — 열기·보관함 저장은 부르는 쪽(openLockGrant → decrypt → 보관).
 * 못 줌이면 DeliverRefused(code). timeoutMs 를 넘기면 Error('deliver-timeout') — 같은 order 로 다시 부르면 이어진다.
 */
export async function requestAndAwaitGrant(order: BuyerOrder, d: BuyerDeps): Promise<{ grant: string; via: 'nostr' | 'lan' }> {
  if (!HEX64.test(order.sellerPub) || !HEX64.test(order.txid) || !/^[a-f0-9]{64}$/.test(order.lockPub)) throw new Error('order');
  const now = d.now ?? (() => Date.now());
  const sleep = d.sleep ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
  const pollMs = d.pollMs ?? 15_000, offlineAfter = d.offlineAfterMs ?? 3 * 60_000, resendMs = d.resendMs ?? 10 * 60_000;
  const started = now();
  let last = '';
  const say = (s: BuyerState) => { const k = JSON.stringify(s); if (k !== last) { last = k; d.onState?.(s); } };
  const look = async (): Promise<DeliverStatus | null> => {
    try { const s = pickDeliverStatus(order, (await d.relay.query([deliverStatusFilter(order.sellerPub, order.txid, order.lockPub)])).events); return s?.s === 'refused' && d.ignoreRefusedUntil !== undefined && s.at <= d.ignoreRefusedUntil ? null : s; } catch { return null; }
  };
  const lan = async (): Promise<string | null> => {
    if (!order.lanOrigin || !d.fetch) return null;
    try {
      const r = await d.fetch(`${order.lanOrigin.replace(/\/+$/, '')}/lock/grant/${order.txid}/${order.lockPub}`);
      if (r.status !== 200) return null;
      const v = JSON.parse(await r.text()) as { state?: string; grant?: string };
      const g = v?.state === 'delivered' && typeof v.grant === 'string' ? decodeLockGrant(v.grant) : null;
      return g && g.txid === order.txid && g.lockPub === order.lockPub ? v.grant as string : null;
    } catch { return null; }
  };
  const send = async () => {
    const ev = packDeliverRequest(order.orderSecret, order.sellerPub, order.requestText);
    await d.relay.publish(ev).catch(() => []);
    if (order.lanOrigin && d.fetch) await d.fetch(`${order.lanOrigin.replace(/\/+$/, '')}/lock/request`, { method: 'POST', body: order.requestText, headers: { 'content-type': 'text/plain' } }).catch(() => null);
  };
  const settle = (s: DeliverStatus | null): { grant: string } | null => {
    if (!s) return null;
    if (s.s === 'delivered') { say({ stage: 'delivered' }); return { grant: s.grant }; }
    if (s.s === 'refused') { say({ stage: 'refused', code: s.code }); throw new DeliverRefused(s.code, s.at); }
    say({ stage: 'confirming', conf: s.conf, need: s.need });
    return null;
  };
  // 이미 받은 것(다시 온 손님 · 판매자 컴퓨터가 꺼진 뒤)
  const first = await look();
  const done0 = settle(first);
  if (done0) return { ...done0, via: 'nostr' };
  if (!first || first.s !== 'waiting') say({ stage: 'sending' });
  await send();
  // 「소식」 = 판매자가 새로 올린 상태(at 이 늘어남). 오래된 기다림 글만 계속 보이면 판매자 컴퓨터가 꺼진 것이다(켜져 있으면 DELIVER_WAITING_REPUBLISH_SEC 마다 새로 올린다).
  let sentAt = now(), heardAt = 0, lastAt = first?.at ?? 0;
  if (!first) say({ stage: 'confirming' });
  for (;;) {
    if (d.signal?.aborted) throw new Error('deliver-aborted');
    if (d.timeoutMs !== undefined && now() - started >= d.timeoutMs) throw new Error('deliver-timeout');
    await sleep(pollMs);
    const viaLan = await lan();
    if (viaLan) { say({ stage: 'delivered' }); return { grant: viaLan, via: 'lan' }; }
    const s = await look();
    if (s && s.s !== 'waiting') return { ...settle(s)!, via: 'nostr' };
    if (s && s.at > lastAt) { lastAt = s.at; heardAt = now(); settle(s); }
    else if (now() - Math.max(sentAt, heardAt) >= offlineAfter) say({ stage: 'seller-offline' });
    if (now() - sentAt >= resendMs && now() - heardAt >= resendMs) { await send(); sentAt = now(); }
  }
}

/* ── 결제 직후 손님 쪽 준비(X 판매 /m/ 웹 지갑 · 폰 공용) ───────────────── */

/**
 * 결제(txid)를 보낸 직후 한 번: 열람 열쇠쌍 + 결제한 주소의 서명으로 열람 요청(RVLQ1) + 주문 일회용 Nostr 열쇠.
 * 🔴 돌려받은 lockPriv·orderSecret 은 requestAndAwaitGrant 전에 보관한다(앱을 닫았다 열어도 같은 값으로 이어 받는다 — 새로 만들면 판매자 한도를 쓴다).
 * asset = 그 곡의 잠금 이름(판매자 매니페스트 자산) · sellerPub = 판매자 창구 공개키(곡 목록 deliver.door) · sign = 결제한 주소로 메시지 서명.
 */
export async function prepareDeliverOrder(p: { asset: string; txid: string; sellerPub: string; sign: (message: string) => Promise<string>; nowSec?: number; rng?: Rng; lanOrigin?: string }): Promise<BuyerOrder & { lockPriv: Uint8Array }> {
  if (!HEX64.test(p.sellerPub) || !HEX64.test(p.txid) || !p.asset) throw new Error('order');
  const kp = newLockKeypair(p.rng);
  const requestText = await createLockRequest({ asset: p.asset, txid: p.txid, lockPub: kp.pub, at: p.nowSec ?? Math.floor(Date.now() / 1000), sign: p.sign });
  return { sellerPub: p.sellerPub, txid: p.txid, lockPub: kp.pub, requestText, orderSecret: newOrderSecret(p.rng), lockPriv: kp.priv, ...(p.lanOrigin ? { lanOrigin: p.lanOrigin } : {}) };
}
