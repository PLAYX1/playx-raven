import { SHARE_ORIGIN, type VerifiedProduct } from '../creator/product-doc';
import { MARKET_FEE_ADDRESS, isRvnAddress } from '../creator/trade-primitives';
import { extFail } from './ext';

/*
 * 공유자 링크 — 결정문 §28. 「/r/<상품 ID>」 공유 링크(product-doc.ts productShareUrl)에 공유자 주소와 상품 문서 해시를 붙인다.
 *   https://ravenvault.ex.erci.se/r/<상품 ID 64 hex>?d=<문서 본문 해시 64 hex>&s=<공유자 R… 주소>
 * 링크 서명은 하지 않는다(§28 다수: 첫날 불필요). 주소는 모양 + Base58Check 체크섬 + 버전(0x3c)까지 확인한다.
 * 옛 parseShareUrl 은 경로만 보므로 이 링크도 상품 ID 로 그대로 연다(하위 호환).
 *
 * 한계(정직): 링크는 누구나 고칠 수 있다 — 공유자 주소를 바꿔 다시 퍼뜨리는 것을 막지 못한다. 서명이 지키는 것은 「공유 %」이지 「누가 공유자인가」가 아니다.
 */

const SHA = /^[a-f0-9]{64}$/;
export type SharerLink = { productId: string; docHash: string; sharer: string };

export function sharerLinkUrl(l: SharerLink, origin: string = SHARE_ORIGIN): string {
  if (!SHA.test(l.productId) || !SHA.test(l.docHash)) extFail('share-link', 'hash');
  if (!isRvnAddress(l.sharer) || l.sharer === MARKET_FEE_ADDRESS) extFail('share-link', 'sharer-address');
  return `${origin}/r/${l.productId}?d=${l.docHash}&s=${l.sharer}`;
}

/** 날 글자 모양: https://<호스트>/r/<64 hex>[?쿼리] — 조각(#)·끝 빗금·점 경로·퍼센트 경로·공백은 여기서 걸러진다(URL 정규화 전에 본다). */
const RAW_LINK = /^https:\/\/([^/?#\s\\]+)\/r\/([a-f0-9]{64})(\?[^#\s]*)?$/;

/**
 * 상품 링크 정본 파서(일반 링크·공유자 링크 공용) — core/share parseShareLink 도 이것에 맡긴다(GAP-3, 규칙 하나).
 *   · https·같은 origin·계정 칸 없음·경로 정확히 /r/<64 hex>(끝 빗금·점 경로·퍼센트 인코딩·조각 거절).
 *   · 쿼리 없음 = 일반 링크 { productId, sharer: null }.
 *   · 쿼리 있음 = 공유자 링크여야 한다: d·s 가 정확히 한 번씩, d = 64 hex, s = 체크섬 맞는 R… 주소(수수료 주소 아님).
 *     그 밖의 쿼리(메신저 추적 꼬리 등)는 d·s 가 있을 때만 무시한다. d·s 가 없거나 틀리면 null(지어낸·깨진 링크).
 */
export function parseProductLink(url: unknown, origin: string = SHARE_ORIGIN): { productId: string; sharer: SharerLink | null } | null {
  if (typeof url !== 'string' || url.length > 2048) return null;
  const m = RAW_LINK.exec(url);
  if (!m) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || u.origin !== origin || u.username || u.password || u.pathname !== `/r/${m[2]}`) return null;
  if (m[3] === undefined) return { productId: m[2], sharer: null };
  const d = u.searchParams.getAll('d'), s = u.searchParams.getAll('s');
  if (d.length !== 1 || s.length !== 1 || !SHA.test(d[0])) return null;
  if (!isRvnAddress(s[0]) || s[0] === MARKET_FEE_ADDRESS) return null;
  return { productId: m[2], sharer: { productId: m[2], docHash: d[0], sharer: s[0] } };
}

/**
 * 링크 → { 상품 ID, 문서 해시, 공유자 } (parseProductLink 의 공유자 부분). 공유자 칸이 없거나 틀리면 null.
 * 앱 구매 흐름은 null 이면 경로만 보는 parseShareUrl 로 일반 링크로 연다(하위 호환).
 */
export function parseSharerLink(url: unknown, origin: string = SHARE_ORIGIN): SharerLink | null {
  return parseProductLink(url, origin)?.sharer ?? null;
}

export type SharerLinkMatch =
  /** 링크가 가리킨 판 = 지금 검증한 판. */ | 'current'
  /** 링크는 옛 판(같은 상품 ID). 결제는 지금 판의 공유 % 로 한다 — 화면은 「상품 정보가 바뀌었어요」. */ | 'stale';

/**
 * 열린 문서와 링크를 맞춰 본다. 상품 ID 가 다르면 거절. 문서 해시가 지금 판과 다르면, 판 목록(knownDocHashes, 검증된 판들의 해시)에
 * 있으면 'stale', 없으면 거절(어느 판에도 없는 해시 = 지어낸 링크).
 */
export function matchSharerLink(link: SharerLink, v: VerifiedProduct, knownDocHashes: readonly string[] = []): SharerLinkMatch {
  if (link.productId !== v.productId) return extFail('share-link', 'product-mismatch');
  if (link.docHash === v.docHash) return 'current';
  if (knownDocHashes.includes(link.docHash)) return 'stale';
  return extFail('share-link', 'unknown-doc-hash');
}
