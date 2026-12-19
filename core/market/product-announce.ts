/**
 * 상품 알림 글 — 올려 팔기(rv-product)로 올린 상품을 장터 목록에 보이게 하는 릴레이 글(kind 30402). 12-17 페이블 확정 규칙.
 *
 * 글은 「이런 상품이 있다」는 길잡이일 뿐이다. 제목·값·장르는 글에서 읽지 않고 서명된 상품 문서에서만 읽는다.
 *   tags: d=rvproduct:<상품 ID> · t=playx·ravencoin·rv-product·<종류> · seller=<가게 공개키>,<서명> · doc=<문서 해시>
 *         · title·price·genre·r = 다른 앱 표시용(읽는 쪽은 쓰지 않는다) · status=active|cancelled
 * 묶음 서명: 가게 열쇠가 「이 상품을 이 이야기 공개키가 알린다」에 서명한다. 묶음이 없거나 틀린 글은 문서를 받기 전에 버린다
 *   → 남이 내린 상품을 다시 알리거나 남의 상품을 내릴 수 없다.
 * 같은 상품을 다른 가게 열쇠로 알린 글이 진짜 글을 가리지 못하게 (상품, 가게 열쇠)로 묶고, 문서를 받은 뒤 doc.seller 와 맞춘다.
 * 글에 적힌 주소(r)는 절대 부르지 않는다 — 해시만 꺼내 부르는 쪽이 고정 출처로 주소를 만든다.
 * 순수 함수 — 네트워크·열쇠·송금 없음.
 */
import { canonicalJson, sha256Hex } from '../creator/bytes';
import { musicGenreOfDoc } from '../creator/music-genre';
import { recoverMessagePublicKey, SHARE_ORIGIN } from '../creator/product-doc';
import { verifyProductLock, type VerifiedProductLock } from '../creator/product-lock';
import { PRODUCT_LOCK_KINDS } from '../creator/product-lock-shape';
import type { NostrEvent } from '../talk/event';
import { KIND_LISTING } from './relay-market';

export const PRODUCT_TAG = 'rv-product';
export const ANNOUNCE_DOMAIN = 'RAVENVAULT-PRODUCT-ANNOUNCE-V1';
export const ANNOUNCE_MAX_AGE_SEC = 60 * 86_400;
/** 판매자 앱이 켤 때 다시 알리는 간격. */
export const ANNOUNCE_REFRESH_SEC = 7 * 86_400;
export const ANNOUNCE_MAX_CARDS = 60;
export const ANNOUNCE_MAX_PER_SELLER = 10;
const FUTURE_SEC = 600, MAX_TAGS = 40, MAX_VALUE = 400;
const SHA = /^[0-9a-f]{64}$/, PUB = /^0[23][0-9a-f]{64}$/;

export const announceD = (productId: string): string => `rvproduct:${productId}`;
/** 가게 열쇠가 서명하는 본문 — 이 두 칸뿐이다(데스크탑 storesign.rs 도 이 모양만 서명한다). */
export const announceBody = (productId: string, author: string): { author: string; productId: string } => {
  if (!SHA.test(productId) || !SHA.test(author)) throw new Error('announce-shape');
  return { author, productId };
};
export const announceMessage = (productId: string, author: string): string =>
  `${ANNOUNCE_DOMAIN}\nsha256:${sha256Hex(new TextEncoder().encode(canonicalJson(announceBody(productId, author))))}`;

export type AnnounceStatus = 'active' | 'cancelled';
/** 올릴 글의 태그. 값은 전부 확인된 문서에서 나온다. sig = 가게 열쇠의 announceMessage 서명. */
export function announceTags(p: { product: VerifiedProductLock; author: string; sig: string; status: AnnounceStatus; nowSec: number }): string[][] {
  const { doc, productId, docHash } = p.product;
  if (recoverMessagePublicKey(announceMessage(productId, p.author), p.sig) !== doc.seller) throw new Error('announce-signature');
  const atoms = BigInt(doc.price), frac = (atoms % 100_000_000n).toString().padStart(8, '0');
  const genre = doc.kind === 'music' ? musicGenreOfDoc(doc) : 'other';
  return [
    ['d', announceD(productId)], ['title', doc.title], ['published_at', String(p.nowSec)], ['price', `${atoms / 100_000_000n}.${frac}`, 'RVN'],
    ['t', 'playx'], ['t', 'ravencoin'], ['t', PRODUCT_TAG], ['t', doc.kind], ['status', p.status],
    ['doc', docHash], ['seller', doc.seller, p.sig], ['r', `${SHARE_ORIGIN}/r/${docHash}`],
    ...(genre === 'other' ? [] : [['genre', genre]]),
  ];
}

export type ProductAnnounce = { productId: string; docHash: string; seller: string; author: string; kind: string; status: AnnounceStatus; createdAt: number; eventId: string };
/** 글 하나 → 알림. 이야기 서명은 부르는 쪽(checkEvent)이 먼저 본다. 모양·묶음 서명이 하나라도 틀리면 null. */
export function parseAnnounce(ev: NostrEvent): ProductAnnounce | null {
  if (ev.kind !== KIND_LISTING || !Array.isArray(ev.tags) || ev.tags.length > MAX_TAGS) return null;
  if (ev.tags.some(t => !Array.isArray(t) || t.some(x => typeof x !== 'string' || x.length > MAX_VALUE))) return null;
  const rows = (name: string) => ev.tags.filter(t => t[0] === name), one = (name: string) => { const r = rows(name); return r.length === 1 ? r[0] : null; };
  const ts = rows('t').map(t => t[1]);
  if (!ts.includes(PRODUCT_TAG)) return null;
  const kinds = ts.filter(t => PRODUCT_LOCK_KINDS.includes(t));
  const d = one('d')?.[1], doc = one('doc')?.[1], status = one('status')?.[1], seller = one('seller');
  if (kinds.length !== 1 || !d?.startsWith('rvproduct:') || !doc || !SHA.test(doc) || !seller || (status !== 'active' && status !== 'cancelled')) return null;
  const productId = d.slice('rvproduct:'.length);
  if (!SHA.test(productId) || !SHA.test(ev.pubkey) || !PUB.test(seller[1] ?? '') || !seller[2]) return null;
  if (recoverMessagePublicKey(announceMessage(productId, ev.pubkey), seller[2]) !== seller[1]) return null;
  return { productId, docHash: doc, seller: seller[1], author: ev.pubkey, kind: kinds[0], status, createdAt: ev.created_at, eventId: ev.id };
}

/** 문서를 받아 볼 알림 고르기: (상품, 가게 열쇠)마다 가장 새 글 → 내린 것·오래된 것 제외 → 가게마다 10개 → 모두 60개(최신순). */
export function selectAnnounces(events: readonly NostrEvent[], o: { nowSec: number; kind?: string; limit?: number }): ProductAnnounce[] {
  const best = new Map<string, ProductAnnounce>();
  for (const ev of events) {
    if (!Number.isSafeInteger(ev.created_at) || ev.created_at > o.nowSec + FUTURE_SEC || ev.created_at < o.nowSec - ANNOUNCE_MAX_AGE_SEC) continue;
    const a = parseAnnounce(ev);
    if (!a) continue;
    const key = `${a.productId}:${a.seller}`, old = best.get(key);
    // 같은 시각이면 「내림」이 이긴다(내린 상품이 되살아나지 않게).
    if (!old || a.createdAt > old.createdAt || (a.createdAt === old.createdAt && (a.status === 'cancelled' ? old.status !== 'cancelled' || a.eventId < old.eventId : old.status !== 'cancelled' && a.eventId < old.eventId))) best.set(key, a);
  }
  const per = new Map<string, number>(), out: ProductAnnounce[] = [];
  for (const a of [...best.values()].sort((x, y) => y.createdAt - x.createdAt || (x.eventId < y.eventId ? -1 : 1))) {
    if (a.status !== 'active' || (o.kind && a.kind !== o.kind)) continue;
    const n = per.get(a.seller) ?? 0;
    if (n >= ANNOUNCE_MAX_PER_SELLER) continue;
    per.set(a.seller, n + 1);
    out.push(a);
    if (out.length >= Math.min(o.limit ?? ANNOUNCE_MAX_CARDS, ANNOUNCE_MAX_CARDS)) break;
  }
  return out;
}

/**
 * 받은 「지금 판」 문서가 이 알림과 맞는가. 맞으면 확인된 상품, 아니면 null(카드를 그리지 않는다).
 * 🔴 부르는 쪽은 상품 ID 로 **가장 새 판**을 받아 넘겨야 한다 — 옛 판으로 결제하면 판매 창구가 거절해 돈만 나간다.
 */
export function matchAnnounce(a: ProductAnnounce, currentDoc: unknown): VerifiedProductLock | null {
  try {
    const v = verifyProductLock(currentDoc, { expectedId: a.productId });
    return v.docHash === a.docHash && v.doc.seller === a.seller && v.doc.kind === a.kind ? v : null;
  } catch { return null; }
}
