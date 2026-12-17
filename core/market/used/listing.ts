/**
 * 중고글 — 모양·검증·Nostr kind 30402(NIP-99 분류 광고) 이벤트 만들기/읽기.
 *
 * 키를 만지지 않는다: buildListingEvent 는 서명할 이벤트를 호출자의 sign(event)에 넘기고,
 * 돌아온 서명을 공개키로 검증만 한다. 정확한 위치는 싣지 않는다 — 동네는 geohash 5자리,
 * 제목·설명·약속 장소에 좌표·지도 링크가 보이면 거절한다.
 *
 * 이벤트 태그(정본):
 *   ["d", id] ["title", 제목] ["price", "12.5", "RVN"] ["status", "active"|"reserved"|"sold"]
 *   ["published_at", 초] ["t", "ravenvault-used"] ["t", 분류] ["g", 3자리] ["g", 4자리] ["g", 5자리]
 *   ["image", "ipfs://CID" | "sha256:64hex"] ×0~4      content = 설명
 *   (선택) ["rvn_address", "R…"] ["rvn_proof", "<base64 65바이트 복구형 서명>"] — 판매자 지갑 받는 주소.
 *     증명 = 그 주소 키의 Ravencoin signmessage, 문구 = rvnLinkMessage(주소, 이 이벤트 pubkey)(core/talk/rvn-link.ts 와 같은 문구).
 *     문구에 이벤트 공개키가 들어가므로 남의 증명을 다른 열쇠의 글에 붙이면 실패한다. 수수료 주소는 받지 않는다.
 *   (선택) ["giveaway", "1"] — 나눔(무료). 가격 태그는 "0" 이고, 이 표시가 있을 때만 0 을 받는다. 결제·수수료 없음.
 *   (선택) ["bumped_at", 초, 그전 초] — 끌어올리기. 이벤트 created_at 이 새로 서명한 때라 릴레이에서 최신이 되고,
 *     published_at(처음 올린 때)은 그대로다. 「그전」은 바로 앞 끌어올림(없으면 올린 때) — 둘 사이가 24시간 미만이면 목록은 끌어올림을 무시한다(listedAt).
 *   (선택) ["prev_price", 사토시, 초] — 가격을 내리기 전 가격과 내린 때. 지금 가격보다 클 때만 받는다(7일 동안 「○ RVN 내렸어요」).
 *   (선택) ["offers_above", "1"] — 「더 높은 값 제안 받기」(판매자가 올릴 때 켬, 기본 꺼짐). 있으면 이 글에서는 지금 가격보다 높은
 *     가격 제안도 받는다(deal.ts offerProblem). 글 서명 범위 안의 태그라 남이 붙이거나 뗄 수 없다. 나눔 글에는 붙지 않는다.
 *     옛 앱은 모르는 태그를 무시하므로 보통 글로 읽힌다(그 앱에서는 낮은 제안만 보낼 수 있다).
 *   (선택) ["delivery", "1"] — 「택배·배송 가능」(12-05 대표: 사용자가 적어 전 세계로 팔린다). 판매자 서명 안의 표시일 뿐 —
 *     주소·배송비 칸·에스크로는 없다(주소는 두 사람이 암호 쪽지로 직접 주고받는다). 나눔 글에도 붙을 수 있다. 옛 앱은 무시한다.
 *   (선택) ["tr", 언어, 제목, 요약] ×0~10 — 12-07 「번역 1」: 올릴 때 판매자 앱이 옮긴 제목·설명 요약(언어마다 하나 · ../listing-translations.ts).
 *     판매자 서명 안의 글이라 원문과 같은 규칙으로 읽는다(제어 문자·정확한 위치 거절, 글자로만 그림). 규칙을 어긴 언어는 그 줄만 버린다. 옛 앱은 무시한다.
 * 짧은 g 태그(3·4자리)는 넓게 찾기용이며 5자리보다 정밀하지 않다.
 * 데스크톱은 이 글을 읽지 않는다(폰·웹 전용) — 새 태그를 데스크톱에 맞출 일은 없다.
 */
import { sha256 } from '@noble/hashes/sha256';
import { schnorr } from '../../crypto-backend';
import { bytesToHex as hex, hexToBytes as unhex, utf8Bytes as utf8 } from '../../playx-asset-proof/crypto';
import { AREA_PRECISION, isArea } from './geo';
import { rvnLinkMessage } from '../../talk/rvn-link';
import { recoverMessageAddress } from '../../creator/manifest';
import { PLATFORM_ADDRESS } from '../auction';
import { normalizeTranslations, translationTags, translationsFromTags, type ListingTranslations } from '../listing-translations';
import { COIN_TRADE_MESSAGE, isCoinTradeText } from '../../store/coin-trade';

export const USED_LISTING_KIND = 30402;
/** 우리 앱 중고글만 고르는 표시. 다른 NIP-99 앱 글과 섞이지 않게 한다. */
export const USED_TAG = 'ravenvault-used';
export const USED_CATEGORIES = ['digital', 'appliance', 'furniture', 'living', 'kids', 'clothing', 'beauty', 'sports', 'hobby', 'books', 'tickets', 'etc'] as const;
export type UsedCategory = typeof USED_CATEGORIES[number];
export const USED_CATEGORY_LABELS: Record<UsedCategory, string> = {
  digital: '디지털기기', appliance: '생활가전', furniture: '가구·인테리어', living: '생활·주방', kids: '유아동',
  clothing: '의류·잡화', beauty: '뷰티·미용', sports: '스포츠·레저', hobby: '취미·게임·음반', books: '도서',
  tickets: '티켓·교환권', etc: '기타',
};
/** 글자 수는 화면에 보이는 글자(코드포인트) 기준. 데스크톱 판매 초안의 제목 1~80자와 같다. */
export const LISTING_LIMITS = { titleMax: 80, descriptionMax: 2000, photosMax: 4, priceDecimals: 8 } as const;

export type UsedListingStatus = 'open' | 'reserved' | 'sold' | 'withdrawn';
export type UsedListing = {
  /** 글 번호(d 태그) — 영문 소문자·숫자·-·_ 8~64자. newListingId() 로 만든다. */
  id: string;
  /** 판매자 Nostr 공개키(x-only 64 hex). 서명한 키와 같아야 한다. */
  seller: string;
  title: string;
  /** RVN 십진 문자열(소수 8자리까지, 양수). 숫자(float)로 다루지 않는다. */
  priceRvn: string;
  description: string;
  category: UsedCategory;
  /** 작은 사진의 sha256(64 hex) 또는 IPFS CID. 최대 4개. 사진 자체는 싣지 않는다. */
  photos: string[];
  /** geohash 정확히 5자리(약 5km 칸). coarseArea(lat, lon) 결과만 넣는다. */
  area: string;
  /** 처음 올린 시각(유닉스 초). 상태를 바꿔 다시 서명해도 그대로 둔다. */
  createdAt: number;
  status: UsedListingStatus;
  /** 판매자 지갑 받는 주소(R…) — payProof 와 함께 있을 때만, 서명으로 확인된 값만 담긴다(parseListingEvent). */
  payTo?: string;
  /** payTo 소유 증명(signmessage base64, 문구 = rvnLinkMessage(payTo, seller)). */
  payProof?: string;
  /** 나눔(무료) — priceRvn 은 '0'. 결제 단추·수수료·결제 확인이 없다. */
  giveaway?: boolean;
  /** 마지막으로 끌어올린 때(초)와 그 바로 앞 끌어올림(없으면 createdAt). 둘 다 있을 때만 쓴다. */
  bumpedAt?: number;
  bumpPrev?: number;
  /** 가격을 내리기 전 가격(사토시)과 내린 때(초). 지금 가격보다 클 때만 남는다. */
  prevPriceSats?: number;
  priceDroppedAt?: number;
  /** 「더 높은 값 제안 받기」 — 켜면 지금 가격보다 높은 제안도 받는다(태그 offers_above). 나눔 글에는 없다. */
  higherOffers?: boolean;
  /** 「택배·배송 가능」(태그 delivery) — 만나지 않고 보내 줄 수 있는 글. */
  delivery?: boolean;
  /** 「이분께 팔기」로 예약한 이웃(Nostr x-only 64 hex)과 예약한 때(초) — 예약 중일 때만, 둘 다 있을 때만(태그 reserved_for). 판매자 서명 안에 있다. */
  reservedFor?: string;
  reservedAt?: number;
  /** 12-07 올릴 때 옮겨 둔 제목·요약(언어별 · 태그 tr). 제목·설명을 바꾸면 함께 바꾸거나 빼야 한다 — 상태·가격만 바꾸는 다시 서명에는 그대로 간다. */
  translations?: ListingTranslations;
};
/** 「더 높은 값 제안 받기」 태그 이름. */
export const USED_OFFERS_ABOVE_TAG = 'offers_above';
/** 「택배·배송 가능」 태그 이름 — ['delivery', '1']. */
export const USED_DELIVERY_TAG = 'delivery';
/** 「이분께 팔기」 예약 태그 이름 — ['reserved_for', 이웃 열쇠, 예약한 때(초)]. */
export const USED_RESERVED_FOR_TAG = 'reserved_for';
/** 예약 자동 기한(시간) — 이웃이 이 시간 안에 결제하지 않으면 판매자 앱이 열릴 때 다시 「판매 중」으로. 값은 이 한 곳에서만 바꾼다. */
export const USED_RESERVE_HOURS = 48;
/** 끌어올리기 간격 — 한 글은 24시간에 한 번. */
export const USED_BUMP_GAP_SEC = 24 * 60 * 60;
/** 「○ RVN 내렸어요」를 보여 주는 기간 — 7일. */
export const USED_PRICE_DROP_SHOW_SEC = 7 * 24 * 60 * 60;

export type NostrEvent = { id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string; sig: string };
export type UnsignedNostrEvent = Omit<NostrEvent, 'id' | 'sig'>;
/** 호출자가 주입하는 서명 함수. 완성 이벤트 또는 {sig}(id 는 모듈이 계산)를 돌려준다. */
export type NostrSign = (event: UnsignedNostrEvent & { id: string }) => NostrEvent | { sig: string } | Promise<NostrEvent | { sig: string }>;

export type UsedListingErrorCode =
  | 'id' | 'seller' | 'title' | 'price' | 'description' | 'category' | 'photos' | 'area' | 'exact_location' | 'coin_trade'
  | 'created_at' | 'status' | 'event' | 'signature' | 'status_change';
export type ListingProblem = { field: keyof UsedListing | 'event'; code: UsedListingErrorCode; message: string };
export class UsedListingError extends Error {
  constructor(readonly code: UsedListingErrorCode, message: string, readonly field?: ListingProblem['field']) { super(message); this.name = 'UsedListingError'; }
}

const HEX64 = /^[a-f0-9]{64}$/;
const ID = /^[a-z0-9_-]{8,64}$/;
const PRICE = /^(0|[1-9]\d{0,7})(\.\d{1,8})?$/;
const CID_V0 = /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/;
const CID_V1 = /^b[a-z2-7]{50,100}$/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F]/;
const len = (s: string) => [...s].length;

/** 정확한 위치로 보이는 글 — 소수 4자리 이상 위경도 쌍, 도·분 표기, 지도 앱 링크·geo: URI, 6자리 이상 geohash 표기. */
export function containsExactCoordinates(text: string): boolean {
  if (typeof text !== 'string') return false;
  return /-?\d{1,3}\.\d{4,}\s*[,/\s]\s*-?\d{1,3}\.\d{4,}/.test(text)
    || /\d{1,3}\s*°\s*\d{1,2}\s*['′]/.test(text)
    || /\bgeo:\s*-?\d/i.test(text)
    || /(maps\.google|google\.[a-z.]+\/maps|goo\.gl\/maps|maps\.app\.goo\.gl|maps\.apple|map\.naver|naver\.me|map\.kakao|kko\.to|place\.map\.kakao)/i.test(text)
    || /\bgeohash\s*[:=]?\s*[0-9b-hjkmnp-z]{6,}\b/i.test(text);
}

/** RVN 십진 문자열 → 사토시 정수. 지수·쉼표·음수·9자리 이상 소수 거절. */
export function rvnToSats(priceRvn: string): number {
  if (typeof priceRvn !== 'string' || !PRICE.test(priceRvn)) throw new UsedListingError('price', '가격은 RVN 숫자로, 소수점 아래 8자리까지 적어 주세요.', 'priceRvn');
  const [i, f = ''] = priceRvn.split('.');
  const sats = BigInt(i) * 100_000_000n + BigInt(f.padEnd(8, '0'));
  if (sats <= 0n) throw new UsedListingError('price', '가격은 0보다 커야 해요.', 'priceRvn');
  if (sats > BigInt(Number.MAX_SAFE_INTEGER)) throw new UsedListingError('price', '가격이 너무 커요.', 'priceRvn');
  return Number(sats);
}
/** 사토시 정수 → RVN 십진 문자열(뒤쪽 0 제거, "1.5"·"0.00001"). */
export function satsToRvn(sats: number): string {
  if (!Number.isSafeInteger(sats) || sats < 0) throw new UsedListingError('price', '금액을 확인해 주세요.', 'priceRvn');
  const s = String(sats).padStart(9, '0'), i = s.slice(0, -8), f = s.slice(-8).replace(/0+$/, '');
  return f ? `${i}.${f}` : i;
}

export function isPhotoRef(value: unknown): value is string {
  return typeof value === 'string' && (HEX64.test(value) || CID_V0.test(value) || CID_V1.test(value));
}

/** 새 글 번호 — 16바이트 난수 hex(32자). */
export function newListingId(): string {
  return hex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
}

function textProblem(field: 'title' | 'description', value: unknown, min: number, max: number): ListingProblem | undefined {
  const name = field === 'title' ? '제목' : '설명';
  if (typeof value !== 'string' || LONE_SURROGATE.test(value) || (field === 'title' ? /[\u0000-\u001F\u007F]/ : CONTROL).test(value))
    return { field, code: field, message: `${name}에 쓸 수 없는 글자가 있어요.` };
  const n = len(value.trim());
  if (n < min || len(value) > max) return { field, code: field, message: min ? `${name}은 ${min}~${max}자로 적어 주세요.` : `${name}은 ${max}자 이내로 적어 주세요.` };
  if (containsExactCoordinates(value)) return { field, code: 'exact_location', message: '정확한 위치(좌표·지도 링크)는 적지 마세요. 동네만 보여 줘요.' };
  return undefined;
}

/** 입력 폼용 — 던지지 않고 문제 목록만 돌려준다(빈 배열이면 통과). */
export function listingProblems(input: Partial<UsedListing>): ListingProblem[] {
  const out: ListingProblem[] = [];
  if (typeof input.id !== 'string' || !ID.test(input.id)) out.push({ field: 'id', code: 'id', message: '글 번호를 다시 만들어 주세요.' });
  if (typeof input.seller !== 'string' || !HEX64.test(input.seller)) out.push({ field: 'seller', code: 'seller', message: '판매자 열쇠를 확인해 주세요.' });
  const t = textProblem('title', input.title, 1, LISTING_LIMITS.titleMax); if (t) out.push(t);
  if (input.giveaway === true) { if (input.priceRvn !== '0') out.push({ field: 'priceRvn', code: 'price', message: '나눔 글은 가격을 0 으로 둬요.' }); }
  else try { rvnToSats(input.priceRvn as string); } catch (e) { out.push({ field: 'priceRvn', code: 'price', message: (e as Error).message }); }
  const d = textProblem('description', input.description, 0, LISTING_LIMITS.descriptionMax); if (d) out.push(d);
  // 12-11 페이블 — 코인을 사고파는 글은 받지 않는다(장터가 코인 바꾸는 창구가 되지 않게 · core/store/coin-trade 한 곳).
  if (!t && !d && (isCoinTradeText(input.title) || isCoinTradeText(input.description))) out.push({ field: isCoinTradeText(input.title) ? 'title' : 'description', code: 'coin_trade', message: COIN_TRADE_MESSAGE });
  if (!(USED_CATEGORIES as readonly unknown[]).includes(input.category)) out.push({ field: 'category', code: 'category', message: '분류를 골라 주세요.' });
  if (!Array.isArray(input.photos) || input.photos.length > LISTING_LIMITS.photosMax || !input.photos.every(isPhotoRef) || new Set(input.photos).size !== input.photos.length)
    out.push({ field: 'photos', code: 'photos', message: `사진은 ${LISTING_LIMITS.photosMax}장까지, 같은 사진은 한 번만 넣어 주세요.` });
  if (typeof input.area === 'string' && /^[0-9b-hjkmnp-z]+$/.test(input.area) && input.area.length > AREA_PRECISION)
    out.push({ field: 'area', code: 'exact_location', message: '정확한 위치는 올리지 않아요. 동네(5자리)로 낮춰 주세요.' });
  else if (!isArea(input.area)) out.push({ field: 'area', code: 'area', message: '동네를 다시 정해 주세요.' });
  if (!Number.isSafeInteger(input.createdAt) || (input.createdAt as number) < 1_600_000_000 || (input.createdAt as number) > 99_999_999_999)
    out.push({ field: 'createdAt', code: 'created_at', message: '올린 시각(초)을 확인해 주세요.' });
  if (!['open', 'reserved', 'sold', 'withdrawn'].includes(input.status as string)) out.push({ field: 'status', code: 'status', message: '판매 상태를 확인해 주세요.' });
  return out;
}

/** 통과하면 정규화한 글(제목 앞뒤 공백 제거·가격 정본 표기)을, 아니면 첫 문제로 UsedListingError 를 던진다. */
export function validateListing(listing: UsedListing): UsedListing {
  const problems = listingProblems(listing);
  if (problems.length) { const p = problems[0]; throw new UsedListingError(p.code, p.message, p.field); }
  const giveaway = listing.giveaway === true;
  const out: UsedListing = { id: listing.id, seller: listing.seller, title: listing.title.trim(), priceRvn: giveaway ? '0' : satsToRvn(rvnToSats(listing.priceRvn)), description: listing.description.trim(),
    category: listing.category, photos: [...listing.photos], area: listing.area, createdAt: listing.createdAt, status: listing.status };
  if (giveaway) out.giveaway = true;
  if (!giveaway && listing.higherOffers === true) out.higherOffers = true;
  if (listing.delivery === true) out.delivery = true;
  // 끌어올림·가격 내림 기록은 모양이 맞을 때만 함께 간다(틀리면 조용히 뺀다 — 옛 글처럼 보인다).
  const t = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= listing.createdAt && (v as number) <= 99_999_999_999;
  if (t(listing.bumpedAt) && t(listing.bumpPrev) && listing.bumpedAt > listing.bumpPrev) { out.bumpedAt = listing.bumpedAt; out.bumpPrev = listing.bumpPrev; }
  if (!giveaway && Number.isSafeInteger(listing.prevPriceSats) && (listing.prevPriceSats as number) > rvnToSats(out.priceRvn) && t(listing.priceDroppedAt)) {
    out.prevPriceSats = listing.prevPriceSats; out.priceDroppedAt = listing.priceDroppedAt;
  }
  // 예약한 이웃은 예약 중일 때만, 모양이 맞을 때만(틀리면 조용히 뺀다 — 손으로 바꾼 옛 예약처럼 보인다).
  if (out.status === 'reserved' && typeof listing.reservedFor === 'string' && HEX64.test(listing.reservedFor) && t(listing.reservedAt)) { out.reservedFor = listing.reservedFor; out.reservedAt = listing.reservedAt; }
  // 받는 주소 증명은 이 판매자 열쇠로 확인될 때만 함께 간다(틀리면 조용히 뺀다 — 옛 글처럼 붙여 넣기로 돌아간다).
  if (typeof listing.payTo === 'string' && typeof listing.payProof === 'string' && verifiedPayTo(listing.payTo, listing.payProof, listing.seller)) {
    out.payTo = listing.payTo; out.payProof = listing.payProof;
  }
  // 번역은 모양이 맞는 언어만 함께 간다(틀린 언어는 조용히 뺀다 — 그 언어 사람은 원문을 본다).
  const translations = normalizeTranslations(listing.translations, 'read');
  if (translations && Object.values(translations).some(tr => tr && (isCoinTradeText(tr.title) || isCoinTradeText(tr.summary)))) throw new UsedListingError('coin_trade', COIN_TRADE_MESSAGE, 'title');
  if (translations) out.translations = translations;
  return out;
}

const P2PKH = /^R[1-9A-HJ-NP-Za-km-z]{33}$/;
function verifiedPayTo(address: string, proof: string, pubkey: string): boolean {
  if (!P2PKH.test(address) || proof.length > 200 || !HEX64.test(pubkey) || address === PLATFORM_ADDRESS) return false;
  try { return recoverMessageAddress(rvnLinkMessage(address, pubkey), proof) === address; } catch { return false; }
}
/** 판매글 이벤트의 판매자 받는 주소 — rvn_address·rvn_proof 태그가 하나씩 있고, 이 이벤트 pubkey 로 만든 문구의 서명이 그 주소로 복구될 때만. 아니면 ''. */
export function verifiedListingPayTo(e: Pick<NostrEvent, 'pubkey' | 'tags'>): string {
  if (!e || !Array.isArray(e.tags)) return '';
  const a = e.tags.filter(t => Array.isArray(t) && t[0] === 'rvn_address'), p = e.tags.filter(t => Array.isArray(t) && t[0] === 'rvn_proof');
  if (a.length !== 1 || p.length !== 1) return '';
  const address = a[0][1], proof = p[0][1];
  if (typeof address !== 'string' || typeof proof !== 'string' || typeof e.pubkey !== 'string') return '';
  return verifiedPayTo(address, proof, e.pubkey) ? address : '';
}

const NEXT: Record<UsedListingStatus, UsedListingStatus[]> = { open: ['reserved', 'sold', 'withdrawn'], reserved: ['open', 'sold', 'withdrawn'], sold: ['withdrawn'], withdrawn: [] };
/** 판매중↔예약중, 둘 다 → 거래완료·내림. 거래완료·내림은 되돌리지 않는다(새 글로 올린다). 다만 거래완료 글도 목록에서 내릴 수는 있다. 내림 = 같은 글 번호로 「withdrawn」 새 서명을 올려 목록에서 감춘다(공개 릴레이라 지우기는 보장 못 함). */
export function canChangeStatus(from: UsedListingStatus, to: UsedListingStatus): boolean { return NEXT[from]?.includes(to) ?? false; }
export function changeStatus(listing: UsedListing, to: UsedListingStatus): UsedListing {
  if (!canChangeStatus(listing.status, to)) throw new UsedListingError('status_change', '이 상태로는 바꿀 수 없어요.', 'status');
  // 상태가 바뀌면 예약한 이웃은 지운다(다시 판매 중·팔림·내림). 예약은 reserveFor 로만 붙는다.
  const { reservedFor: _r, reservedAt: _a, ...rest } = validateListing(listing); void _r; void _a;
  return { ...rest, status: to };
}
/** 「이분께 팔기」 — 판매 중(또는 예약 중) 글을 그 이웃 예약으로. 다른 이웃 예약은 덮어쓴다(마지막에 고른 한 사람만). */
export function reserveFor(listing: UsedListing, buyer: string, nowSec: number): UsedListing {
  const l = validateListing(listing);
  if (l.status !== 'open' && l.status !== 'reserved') throw new UsedListingError('status_change', '이 상태로는 바꿀 수 없어요.', 'status');
  if (!HEX64.test(buyer) || buyer === l.seller) throw new UsedListingError('status_change', '예약할 이웃을 확인해 주세요.', 'status');
  if (!Number.isSafeInteger(nowSec) || nowSec < l.createdAt) throw new UsedListingError('created_at', '시각을 확인해 주세요.', 'createdAt');
  return { ...l, status: 'reserved', reservedFor: buyer, reservedAt: nowSec };
}
/** 예약 기한이 지났나(예약한 이웃이 있는 예약만). nowSec 은 초. */
export function reserveExpired(listing: Pick<UsedListing, 'status' | 'reservedFor' | 'reservedAt'>, nowSec: number, hours = USED_RESERVE_HOURS): boolean {
  return listing.status === 'reserved' && !!listing.reservedFor && listing.reservedAt !== undefined && nowSec >= listing.reservedAt + hours * 3600;
}

/** 마지막 끌어올림(없으면 처음 올린 때, 초). */
export function lastBumpAt(listing: Pick<UsedListing, 'createdAt' | 'bumpedAt'>): number { return listing.bumpedAt ?? listing.createdAt; }
/** 다음에 끌어올릴 수 있는 때(초) — 마지막 끌어올림(또는 올린 때)에서 24시간 뒤. */
export function nextBumpAt(listing: Pick<UsedListing, 'createdAt' | 'bumpedAt'>): number { return lastBumpAt(listing) + USED_BUMP_GAP_SEC; }
/** 판매 중인 글만, 마지막 끌어올림(또는 올린 때)에서 24시간이 지났을 때만. nowSec 은 초. */
export function canBump(listing: Pick<UsedListing, 'createdAt' | 'bumpedAt' | 'status'>, nowSec: number): boolean {
  return listing.status === 'open' && Number.isSafeInteger(nowSec) && nowSec >= nextBumpAt(listing);
}
/**
 * 끌어올리기 — 같은 글 번호로 다시 서명할 글을 만든다. 처음 올린 때(createdAt = published_at)는 그대로,
 * bumped_at 에 지금과 그전 끌어올림을 적는다. 결제 확인(paid.ts)은 처음 올린 때를 쓰므로 끌어올려도 앞선 결제가 가려지지 않는다.
 */
export function bumpListing(listing: UsedListing, nowSec: number): UsedListing {
  const l = validateListing(listing);
  if (l.status !== 'open') throw new UsedListingError('status_change', '판매 중인 글만 끌어올릴 수 있어요.', 'status');
  if (!canBump(l, nowSec)) throw new UsedListingError('status_change', '끌어올리기는 하루에 한 번이에요. 조금 뒤에 다시 눌러 주세요.', 'status');
  return { ...l, bumpedAt: nowSec, bumpPrev: lastBumpAt(l) };
}
/**
 * 목록 정렬 시각(초) — 끌어올린 글은 끌어올린 때, 아니면 처음 올린 때.
 * 태그로 확인되는 규칙(그전과 24시간 이상 차이·그전이 올린 때 이후·지금보다 10분 넘게 미래가 아님)을 지킨 끌어올림만 센다.
 * 판매 중이 아닌 글은 끌어올림을 세지 않는다.
 */
export function listedAt(listing: Pick<UsedListing, 'createdAt' | 'bumpedAt' | 'bumpPrev' | 'status'>, nowSec?: number): number {
  const { createdAt, bumpedAt, bumpPrev } = listing;
  if (listing.status !== 'open' || bumpedAt === undefined || bumpPrev === undefined) return createdAt;
  if (bumpPrev < createdAt || bumpedAt - bumpPrev < USED_BUMP_GAP_SEC) return createdAt;
  if (nowSec !== undefined && bumpedAt > nowSec + 600) return createdAt;
  return bumpedAt;
}
/**
 * 가격 바꾸기(판매자) — 내리면 그전 가격과 내린 때를 남기고(「○ RVN 내렸어요」 7일), 올리면 지운다.
 * 나눔 글·거래가 끝난 글은 바꾸지 않는다. 같은 가격이면 오류.
 */
export function changePrice(listing: UsedListing, priceRvn: string, nowSec: number): UsedListing {
  const l = validateListing(listing);
  if (l.giveaway) throw new UsedListingError('price', '나눔 글은 가격이 없어요.', 'priceRvn');
  if (l.status === 'sold' || l.status === 'withdrawn') throw new UsedListingError('status_change', '거래가 끝난 글은 가격을 바꿀 수 없어요.', 'status');
  const before = rvnToSats(l.priceRvn), after = rvnToSats(priceRvn);
  if (after === before) throw new UsedListingError('price', '지금 가격과 같아요.', 'priceRvn');
  const { prevPriceSats: _p, priceDroppedAt: _d, ...rest } = l; void _p; void _d;
  const next: UsedListing = { ...rest, priceRvn: satsToRvn(after) };
  if (after < before) { next.prevPriceSats = before; next.priceDroppedAt = nowSec; }
  return validateListing(next);
}
/** 최근 7일 안에 내린 가격이면 {그전, 지금}(사토시), 아니면 null. */
export function priceDrop(listing: Pick<UsedListing, 'priceRvn' | 'prevPriceSats' | 'priceDroppedAt' | 'giveaway'>, nowSec: number): { fromSats: number; toSats: number } | null {
  if (listing.giveaway || listing.prevPriceSats === undefined || listing.priceDroppedAt === undefined) return null;
  let now: number; try { now = rvnToSats(listing.priceRvn); } catch { return null; }
  if (listing.prevPriceSats <= now || nowSec - listing.priceDroppedAt >= USED_PRICE_DROP_SHOW_SEC || listing.priceDroppedAt > nowSec + 600) return null;
  return { fromSats: listing.prevPriceSats, toSats: now };
}

/** NIP-01 이벤트 번호: sha256(JSON [0,pubkey,created_at,kind,tags,content]). 기존 rvchat(core/mesh/chat.ts)과 같은 계산. */
export function nostrEventId(e: UnsignedNostrEvent): string {
  return hex(sha256(utf8(JSON.stringify([0, e.pubkey, e.created_at, e.kind, e.tags, e.content]))));
}

/** 모양·번호·BIP340 서명 검증(공개키만 씀). 통과한 이벤트의 순수 사본을 돌려준다. */
export function verifyNostrEvent(value: unknown): NostrEvent {
  const bad = (m = '판매글 형식이 올바르지 않아요.') => new UsedListingError('event', m, 'event');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad();
  const e = value as NostrEvent;
  if (!HEX64.test(e.id) || !HEX64.test(e.pubkey) || !/^[a-f0-9]{128}$/.test(e.sig) || !Number.isSafeInteger(e.kind) || e.kind < 0 || e.kind > 65535
    || !Number.isSafeInteger(e.created_at) || e.created_at < 0 || typeof e.content !== 'string' || !Array.isArray(e.tags) || e.tags.length > 64
    || e.tags.some(t => !Array.isArray(t) || t.length < 1 || t.length > 8 || t.some(x => typeof x !== 'string' || x.length > 1024 || LONE_SURROGATE.test(x)))
    || e.content.length > 16_384 || LONE_SURROGATE.test(e.content)) throw bad();
  const clean: NostrEvent = { id: e.id, pubkey: e.pubkey, created_at: e.created_at, kind: e.kind, tags: e.tags.map(t => [...t]), content: e.content, sig: e.sig };
  if (nostrEventId(clean) !== clean.id) throw bad();
  let ok = false;
  try { ok = schnorr.verify(unhex(clean.id), unhex(clean.pubkey), unhex(clean.sig)); } catch { ok = false; }
  if (!ok) throw new UsedListingError('signature', '판매자 서명을 확인하지 못했어요.', 'event');
  return clean;
}

const STATUS_TAG: Record<UsedListingStatus, string> = { open: 'active', reserved: 'reserved', sold: 'sold', withdrawn: 'withdrawn' };

/** 서명 전 이벤트(id 없음). updatedAt(초)은 이번 서명 시각 — 같은 글을 다시 올리면 더 큰 값이어야 최신으로 바뀐다. */
export function unsignedListingEvent(listing: UsedListing, updatedAt = Math.floor(Date.now() / 1000)): UnsignedNostrEvent {
  const l = validateListing(listing);
  if (!Number.isSafeInteger(updatedAt) || updatedAt < l.createdAt) throw new UsedListingError('created_at', '서명 시각이 올린 시각보다 앞설 수 없어요.', 'createdAt');
  const tags: string[][] = [
    ['d', l.id], ['title', l.title], ['price', l.priceRvn, 'RVN'], ['status', STATUS_TAG[l.status]], ['published_at', String(l.createdAt)],
    ['t', USED_TAG], ['t', l.category],
    ['g', l.area.slice(0, 3)], ['g', l.area.slice(0, 4)], ['g', l.area],
    ...l.photos.map(p => ['image', HEX64.test(p) ? `sha256:${p}` : `ipfs://${p}`]),
    ...(l.payTo && l.payProof ? [['rvn_address', l.payTo], ['rvn_proof', l.payProof]] : []),
    ...(l.giveaway ? [['giveaway', '1']] : []),
    ...(l.higherOffers ? [[USED_OFFERS_ABOVE_TAG, '1']] : []),
    ...(l.delivery ? [[USED_DELIVERY_TAG, '1']] : []),
    ...(l.reservedFor && l.reservedAt !== undefined && l.reservedAt <= updatedAt ? [[USED_RESERVED_FOR_TAG, l.reservedFor, String(l.reservedAt)]] : []),
    // 서명 시각보다 뒤인 기록은 싣지 않는다(시계가 뒤로 간 기기에서도 상태 바꾸기는 된다).
    ...(l.bumpedAt !== undefined && l.bumpPrev !== undefined && l.bumpedAt <= updatedAt ? [['bumped_at', String(l.bumpedAt), String(l.bumpPrev)]] : []),
    ...(l.prevPriceSats !== undefined && l.priceDroppedAt !== undefined && l.priceDroppedAt <= updatedAt ? [['prev_price', String(l.prevPriceSats), String(l.priceDroppedAt)]] : []),
    ...translationTags(l.translations),
  ];
  return { pubkey: l.seller, created_at: updatedAt, kind: USED_LISTING_KIND, tags, content: l.description };
}

/** 글 → 서명된 kind 30402 이벤트. sign 이 돌려준 서명은 seller 공개키로 검증해 틀리면 던진다. */
export async function buildListingEvent(listing: UsedListing, sign: NostrSign, updatedAt?: number): Promise<NostrEvent> {
  if (typeof sign !== 'function') throw new UsedListingError('signature', '서명 기능이 연결되지 않았어요.', 'event');
  const unsigned = unsignedListingEvent(listing, updatedAt);
  const id = nostrEventId(unsigned);
  const signed = await sign({ ...unsigned, id, tags: unsigned.tags.map(t => [...t]) });
  const sig = signed && typeof signed === 'object' ? (signed as { sig: unknown }).sig : undefined;
  if (typeof sig !== 'string') throw new UsedListingError('signature', '서명을 받지 못했어요.', 'event');
  if ('id' in signed && (signed as NostrEvent).id !== id) throw new UsedListingError('signature', '서명한 내용이 판매글과 달라요.', 'event');
  if ('pubkey' in signed && (signed as NostrEvent).pubkey !== unsigned.pubkey) throw new UsedListingError('signature', '판매자 열쇠와 서명 열쇠가 달라요.', 'event');
  return verifyNostrEvent({ ...unsigned, id, sig });
}

/** kind 30402 이벤트 → 글. 서명·모양·정확 위치를 모두 다시 검사한다. 모르는 태그는 무시한다. */
export function parseListingEvent(value: unknown): UsedListing {
  const e = verifyNostrEvent(value);
  const bad = (m = '우리 앱 중고글 형식이 아니에요.') => new UsedListingError('event', m, 'event');
  if (e.kind !== USED_LISTING_KIND) throw bad();
  const one = (name: string) => { const rows = e.tags.filter(t => t[0] === name); if (rows.length !== 1 || rows[0].length < 2) throw bad(); return rows[0]; };
  const ts = e.tags.filter(t => t[0] === 't').map(t => t[1]);
  if (!ts.includes(USED_TAG)) throw bad();
  const cats = ts.filter(t => (USED_CATEGORIES as readonly string[]).includes(t));
  if (cats.length !== 1) throw bad('분류를 읽지 못했어요.');
  const price = one('price');
  if (price[2] !== 'RVN') throw bad('RVN 가격 글만 받아요.');
  const statusRaw = one('status')[1];
  const status = (Object.keys(STATUS_TAG) as UsedListingStatus[]).find(k => STATUS_TAG[k] === statusRaw);
  if (!status) throw bad('판매 상태를 읽지 못했어요.');
  const geos = e.tags.filter(t => t[0] === 'g').map(t => t[1] ?? '');
  if (geos.some(g => g.length > AREA_PRECISION)) throw new UsedListingError('exact_location', '정확한 위치가 담긴 글은 받지 않아요.', 'area');
  const areas = geos.filter(g => g.length === AREA_PRECISION);
  if (areas.length !== 1 || geos.some(g => !areas[0].startsWith(g))) throw bad('동네를 읽지 못했어요.');
  if (e.tags.some(t => t[0] === 'location')) throw new UsedListingError('exact_location', '정확한 위치가 담긴 글은 받지 않아요.', 'area');
  const photos = e.tags.filter(t => t[0] === 'image').map(t => {
    const m = /^(?:sha256:([a-f0-9]{64})|ipfs:\/\/([A-Za-z0-9]+))$/.exec(t[1] ?? '');
    if (!m) throw bad('사진 주소를 읽지 못했어요.'); return m[1] ?? m[2];
  });
  const published = one('published_at')[1];
  if (!/^\d{1,11}$/.test(published)) throw bad();
  const listing: UsedListing = {
    id: one('d')[1], seller: e.pubkey, title: one('title')[1], priceRvn: price[1], description: e.content,
    category: cats[0] as UsedCategory, photos, area: areas[0], createdAt: Number(published), status,
  };
  const payTo = verifiedListingPayTo(e);
  if (payTo) { listing.payTo = payTo; listing.payProof = e.tags.find(t => t[0] === 'rvn_proof')![1]; }
  if (e.tags.some(t => t[0] === 'giveaway' && t[1] === '1')) listing.giveaway = true;
  if (e.tags.some(t => t[0] === USED_OFFERS_ABOVE_TAG && t[1] === '1')) listing.higherOffers = true;
  if (e.tags.some(t => t[0] === USED_DELIVERY_TAG && t[1] === '1')) listing.delivery = true;
  // 끌어올림·가격 내림은 하나씩만, 숫자 모양이 맞고 이 서명 시각보다 앞설 때만(나머지 검사는 validateListing).
  const num = (v: string | undefined) => v !== undefined && /^\d{1,16}$/.test(v) ? Number(v) : undefined;
  const bumps = e.tags.filter(t => t[0] === 'bumped_at');
  if (bumps.length === 1) { const at = num(bumps[0][1]), prev = num(bumps[0][2]); if (at !== undefined && prev !== undefined && at <= e.created_at) { listing.bumpedAt = at; listing.bumpPrev = prev; } }
  const holds = e.tags.filter(t => t[0] === USED_RESERVED_FOR_TAG);
  if (holds.length === 1 && status === 'reserved') { const who = holds[0][1], at = num(holds[0][2]); if (typeof who === 'string' && HEX64.test(who) && at !== undefined && at <= e.created_at) { listing.reservedFor = who; listing.reservedAt = at; } }
  const drops = e.tags.filter(t => t[0] === 'prev_price');
  if (drops.length === 1) { const sats = num(drops[0][1]), at = num(drops[0][2]); if (sats !== undefined && at !== undefined && at <= e.created_at) { listing.prevPriceSats = sats; listing.priceDroppedAt = at; } }
  const translations = translationsFromTags(e.tags);
  if (translations) listing.translations = translations;
  const problems = listingProblems(listing);
  if (problems.length) throw new UsedListingError(problems[0].code, problems[0].message, problems[0].field);
  if (e.created_at < listing.createdAt) throw bad('올린 시각이 맞지 않아요.');
  return validateListing(listing);
}
