import { secp256k1 } from '@noble/curves/secp256k1';
import { plain, type Loose } from '../creator/bytes';
import { verifyProductDoc, type ProductBody, type VerifiedProduct } from '../creator/product-doc';
import { MAX_PRICE_ATOMS } from '../creator/trade-primitives';
import { MAX_GROUPBUY_STOCK, MAX_TICKET_QUANTITY, SHARE_ALLOWED_KINDS, SHARE_RATE_DEFAULT_PCT, SHARE_RATE_MAX_PCT } from './params';

/*
 * 상품 문서 v1 확장 칸(x) — 공유 수익·공동구매·티켓. 결정문 §21 B4 · §25 · §26 · §28. 순수 함수.
 *
 * 하위 호환: 상품 문서 v1 은 이미 `x`(종류별 칸, 선택)를 서명 본문에 싣는다. 새 칸은 전부 x 안에 둔다 →
 *   · product-doc.ts 의 형식·서명·ID 규칙은 그대로(이 파일은 그 파일을 고치지 않는다). 옛 문서(x 없음)는 공유 0%·공동구매/티켓 칸 없음으로 읽힌다.
 *   · x 는 서명 본문이므로 값 변경 = 새 판(rev+1)·새 서명. 결제는 결제 시점에 검증한 문서의 값만 쓴다.
 *   · 옛 지갑은 x.shareRatePct 를 모르므로 공유 출력 없이 제작자에게 전액을 보낸다(제작자에게 불리하지 않은 쪽).
 *
 * 칸:
 *   x.shareRatePct : 정수 %, 기본 0, 상한 SHARE_RATE_MAX_PCT(인자로 변경). 0 보다 크면 디지털 종류(SHARE_ALLOWED_KINDS)만.
 *                    티켓·중고·양도(secondary/resale/transfer)·공동구매·실물·유료 자산 전송(x.asset 이 있는 문서)은 거절.
 *   x.groupbuy     : kind 'groupbuy' 일 때 필수, 다른 종류면 거절. 규칙은 데스크톱 groupbuy.rs 와 같다(아래 validateGroupbuy).
 *   x.ticket       : kind 'ticket' 일 때 필수, 다른 종류면 거절(아래 validateTicketFields).
 *   추천 몫 R 은 없다(§29 삭제 6/7 — 칸·분할·화면 모두). 나중에 필요하면 구매 메모 버전(product-doc.ts RVLT_VERSION)을 올려 더한다.
 *   그 밖의 x 칸은 건드리지 않는다(확장형).
 */

export type ProductExtErrorCode = 'ext-shape' | 'share-rate' | 'share-kind' | 'groupbuy' | 'groupbuy-kind' | 'ticket' | 'ticket-kind' |
  'split' | 'share-link' | 'challenge' | 'ticket-issue';
export class ProductExtError extends Error {
  constructor(readonly code: ProductExtErrorCode, readonly detail = '') { super(detail ? `${code}: ${detail}` : code); this.name = 'ProductExtError'; }
}
export const extFail = (code: ProductExtErrorCode, detail = ''): never => { throw new ProductExtError(code, detail); };

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const keysAre = (o: Record<string, Loose>, keys: string) => Object.keys(o).sort().join() === keys.split(',').sort().join();
export const isInt = (n: unknown, min: number, max: number): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
export const isText = (s: unknown, min: number, max: number): s is string => typeof s === 'string' && s.length >= min && s.length <= max &&
  s === s.normalize('NFC') && s.trim() === s && !/[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(s);
export const PUBKEY_HEX = /^0[23][a-f0-9]{64}$/;
export function isPubKey(h: unknown): h is string {
  if (typeof h !== 'string' || !PUBKEY_HEX.test(h)) return false;
  try { secp256k1.ProjectivePoint.fromHex(h).assertValidity(); return true; } catch { return false; }
}
const ATOMS0 = /^(0|[1-9]\d{0,17})$/;

/* ── 공유 수익 ────────────────────────────────────────────────────── */

/** 문서의 공유 수익(%). x.shareRatePct 가 없으면 기본 0. 모양·상한·종류가 틀리면 거절. */
export function shareRateOf(doc: ProductBody, maxPct: number = SHARE_RATE_MAX_PCT): number {
  if (!isInt(maxPct, 0, 100)) extFail('share-rate', 'max');
  const x = doc.x;
  if (x === undefined || !own(x, 'shareRatePct')) return SHARE_RATE_DEFAULT_PCT;
  const p = x.shareRatePct;
  if (!isInt(p, 0, 100)) return extFail('share-rate', 'integer');
  if (p > maxPct) return extFail('share-rate', 'above-max');
  if (p > 0) {
    if (!SHARE_ALLOWED_KINDS.includes(doc.kind)) extFail('share-kind', doc.kind);
    if (own(x, 'asset') || own(x, 'groupbuy') || own(x, 'ticket')) extFail('share-kind', 'asset-or-physical');
  }
  return p;
}

/* ── 공동구매(x.groupbuy) — 데스크톱 groupbuy.rs 규칙 ─────────────────── */

export type DeliveryMethod = 'store' | 'courier';
export type GroupbuyRefundRule = 'short-refund';
export type GroupbuyFields = {
  /** 수령일 YYYY-MM-DD. */ pickup: string;
  /** 마감일 YYYY-MM-DD. 마감일 ≤ 수령일(같은 날 허용). 마감일 당일까지 주문을 받는다. */ deadline: string;
  /** 최소 수량(성사 기준) ≥ 1. */ min: number;
  /** 최대 수량(재고) ≥ 1 — groupbuy.rs 의 stock 필수와 같다. */ stock: number;
  /** 환불 규칙: 'short-refund' = 마감까지 최소 수량 미달일 때만 판매자가 받은 몫 환불, 결제 후 손님 취소 없음(groupbuy.rs §18). */
  refund: { rule: GroupbuyRefundRule; note: string | null };
  /** 수령 방식. courier 면 택배 배송비(atoms, 0 = 무료)를 별도 줄로 서명한다. courier 가 아니면 shippingAtoms 는 null. */
  delivery: { methods: DeliveryMethod[]; shippingAtoms: string | null };
};
export const GROUPBUY_REFUND_RULES: readonly GroupbuyRefundRule[] = Object.freeze(['short-refund']);

/**
 * groupbuy.rs parse_ymd 와 같은 날짜 읽기: 정확히 YYYY-MM-DD, 연 2000..2999, 월 1..12, 일 1..31 → YYYYMMDD 정수. 틀리면 null.
 * 차이(더 엄격): 앞뒤 공백·부호를 받지 않는다(서명 문서는 정본 문자열만).
 */
export function parseYmd(s: unknown): number | null {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)), d = Number(s.slice(8, 10));
  if (y < 2000 || y > 2999 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return y * 10_000 + m * 100 + d;
}

/** 공동구매 칸 검사. 문제 문구는 groupbuy.rs spec_problem 과 같은 뜻. 맞으면 그대로 돌려준다. */
export function validateGroupbuy(raw: unknown): GroupbuyFields {
  const g = raw as Loose;
  if (!plain(g) || !keysAre(g, 'pickup,deadline,min,stock,refund,delivery')) return extFail('groupbuy', 'keys');
  const p = parseYmd(g.pickup), d = parseYmd(g.deadline);
  if (p === null) extFail('groupbuy', '수령일을 2026-11-05 모양으로 적어 주세요.');
  if (d === null) extFail('groupbuy', '마감일을 2026-10-25 모양으로 적어 주세요.');
  if ((d as number) > (p as number)) extFail('groupbuy', '마감일이 수령일보다 늦어요.');
  if (!isInt(g.min, 1, MAX_GROUPBUY_STOCK)) extFail('groupbuy', '최소 수량은 1 이상이에요.');
  if (!isInt(g.stock, 1, MAX_GROUPBUY_STOCK)) extFail('groupbuy', '공동구매는 최대 수량(남은 수량)을 적어야 해요.');
  const r = g.refund;
  if (!plain(r) || !keysAre(r, 'rule,note') || !GROUPBUY_REFUND_RULES.includes(r.rule) || (r.note !== null && !isText(r.note, 1, 300))) extFail('groupbuy', 'refund');
  const dl = g.delivery;
  if (!plain(dl) || !keysAre(dl, 'methods,shippingAtoms') || !Array.isArray(dl.methods) || dl.methods.length < 1 || dl.methods.length > 2 ||
      dl.methods.some((m: unknown) => m !== 'store' && m !== 'courier') || new Set(dl.methods).size !== dl.methods.length) extFail('groupbuy', 'delivery');
  const courier = dl.methods.includes('courier');
  if (courier ? typeof dl.shippingAtoms !== 'string' || !ATOMS0.test(dl.shippingAtoms) || BigInt(dl.shippingAtoms) > MAX_PRICE_ATOMS : dl.shippingAtoms !== null) extFail('groupbuy', 'shipping');
  return g as GroupbuyFields;
}

/** 경고(거절 아님): 최소 수량이 재고보다 크면 성사될 수 없다. groupbuy.rs 는 막지 않으므로 표시만. */
export const groupbuyWarnings = (g: GroupbuyFields): string[] => (g.min > g.stock ? ['min-exceeds-stock'] : []);

/** 주문을 받아도 되나(groupbuy.rs can_order): 오늘 > 마감일이면 마감. 마감일 당일은 받는다. today = YYYYMMDD 정수. */
export function groupbuyCanOrder(g: GroupbuyFields, todayYmd: number): boolean {
  if (!isInt(todayYmd, 20000101, 29991231)) return extFail('groupbuy', 'today');
  return todayYmd <= (parseYmd(g.deadline) as number);
}

/** 품목 상태(groupbuy.rs item_view): 마감 전 = 남은 수 0 이면 full 아니면 open, 마감 뒤 = 결제 수량 ≥ 최소면 done 아니면 short(가게 사정 환불 대상). */
export function groupbuyState(g: GroupbuyFields, p: { todayYmd: number; paidQty: number; left: number }): 'open' | 'full' | 'done' | 'short' {
  if (!isInt(p.paidQty, 0, Number.MAX_SAFE_INTEGER) || !isInt(p.left, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)) extFail('groupbuy', 'counts');
  const closed = !groupbuyCanOrder(g, p.todayYmd);
  if (!closed) return Math.max(p.left, 0) === 0 ? 'full' : 'open';
  return p.paidQty >= g.min ? 'done' : 'short';
}

/** 수령 방식별 배송비(atoms). 매장 수령 = 0. 서명 안 된 방식이면 거절. */
export function groupbuyShippingAtoms(g: GroupbuyFields, method: DeliveryMethod): bigint {
  if (!g.delivery.methods.includes(method)) return extFail('groupbuy', 'method-not-offered');
  return method === 'courier' ? BigInt(g.delivery.shippingAtoms as string) : 0n;
}

/* ── 티켓(x.ticket) ───────────────────────────────────────────────── */

export type TicketFields = {
  eventId: string; title: string; venue: string;
  /** RFC 3339, 시간대 오프셋 필수(예: 2026-11-05T19:00:00+09:00). */ startsAt: string; endsAt: string;
  /** 표시용 시간대 이름(예: Asia/Seoul). */ timeZone: string;
  /** 입장 가능 창. 열림 < 닫힘 ≤ 종료. */ entryOpensAt: string; entryClosesAt: string;
  quantity: number; perPersonLimit: number;
  /** 좌석: general = 자유석, assigned = 지정석(발행 문서에 좌석 표기). */ seating: 'general' | 'assigned';
  /** 1차는 양도 불가·재입장 불가 고정(§25). */ transferable: false; reentry: false;
  /** 환불 조건(판매자 문구). 플랫폼은 환불을 보장하지 않는다. */ refund: string;
  /** 발행 키(티켓 발행 문서에 서명하는 압축 공개키). 판매자 키와 같아도 된다. */ issuerKey: string;
};
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-](\d{2}):(\d{2}))$/;
/** RFC 3339(오프셋 필수) → epoch ms. 날짜가 실제로 없는 값(2월 30일 등)은 null. */
export function parseZonedTime(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const m = RFC3339.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi, se] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number);
  if (y < 2000 || y > 2999 || h > 23 || mi > 59 || se > 59) return null;
  const local = Date.UTC(y, mo - 1, d, h, mi, se);
  const dt = new Date(local);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  let off = 0;
  if (m[7] !== 'Z') {
    const oh = Number(m[8]), om = Number(m[9]);
    if (oh > 14 || om > 59) return null;
    off = (oh * 60 + om) * 60_000 * (m[7][0] === '-' ? -1 : 1);
  }
  return local - off;
}

export function validateTicketFields(raw: unknown): TicketFields {
  const t = raw as Loose;
  const KEYS = 'eventId,title,venue,startsAt,endsAt,timeZone,entryOpensAt,entryClosesAt,quantity,perPersonLimit,seating,transferable,reentry,refund,issuerKey';
  if (!plain(t) || !keysAre(t, KEYS)) return extFail('ticket', 'keys');
  if (typeof t.eventId !== 'string' || !/^[a-z0-9][a-z0-9-]{2,63}$/.test(t.eventId)) extFail('ticket', 'eventId');
  if (!isText(t.title, 1, 80)) extFail('ticket', 'title');
  if (!isText(t.venue, 1, 120)) extFail('ticket', 'venue');
  if (typeof t.timeZone !== 'string' || !/^(UTC|[A-Z][A-Za-z_]+(\/[A-Za-z0-9_+-]+){1,2})$/.test(t.timeZone) || t.timeZone.length > 40) extFail('ticket', 'timeZone');
  const s = parseZonedTime(t.startsAt), e = parseZonedTime(t.endsAt), o = parseZonedTime(t.entryOpensAt), c = parseZonedTime(t.entryClosesAt);
  if (s === null || e === null || o === null || c === null) return extFail('ticket', 'time');
  if (e <= s) extFail('ticket', 'ends-before-start');
  if (c <= o) extFail('ticket', 'entry-window');
  if (c > e) extFail('ticket', 'entry-after-end');
  if (!isInt(t.quantity, 1, MAX_TICKET_QUANTITY)) extFail('ticket', 'quantity');
  if (!isInt(t.perPersonLimit, 1, t.quantity)) extFail('ticket', 'perPersonLimit');
  if (t.seating !== 'general' && t.seating !== 'assigned') extFail('ticket', 'seating');
  if (t.transferable !== false) extFail('ticket', 'transferable');
  if (t.reentry !== false) extFail('ticket', 'reentry');
  if (!isText(t.refund, 1, 300)) extFail('ticket', 'refund');
  if (!isPubKey(t.issuerKey)) extFail('ticket', 'issuerKey');
  return t as TicketFields;
}

/* ── 한 번에 ──────────────────────────────────────────────────────── */

export type ProductExt = { shareRatePct: number; groupbuy: GroupbuyFields | null; ticket: TicketFields | null };

/**
 * 문서 확장 칸 전체 검사(서명은 verifyProductDoc 몫). 종류와 칸이 맞지 않으면 거절:
 * groupbuy ⇔ x.groupbuy, ticket ⇔ x.ticket.
 */
export function validateProductExt(doc: ProductBody, opts: { maxSharePct?: number } = {}): ProductExt {
  const x = doc.x;
  if (x !== undefined && !plain(x)) extFail('ext-shape', 'x');
  const has = (k: string) => x !== undefined && own(x, k);
  if ((doc.kind === 'groupbuy') !== has('groupbuy')) extFail('groupbuy-kind', doc.kind);
  if ((doc.kind === 'ticket') !== has('ticket')) extFail('ticket-kind', doc.kind);
  const groupbuy = has('groupbuy') ? validateGroupbuy((x as Loose).groupbuy) : null;
  const ticket = has('ticket') ? validateTicketFields((x as Loose).ticket) : null;
  return { shareRatePct: shareRateOf(doc, opts.maxSharePct), groupbuy, ticket };
}

export type VerifiedProductExt = VerifiedProduct & { ext: ProductExt };
/** verifyProductDoc(서명·모양·ID) + 확장 칸 검사. 새 결제·공유·입장 경로는 이것을 쓴다. */
export function verifyProductDocExt(input: Uint8Array | unknown, opts: { expectedId?: string; maxSharePct?: number } = {}): VerifiedProductExt {
  const v = verifyProductDoc(input, { expectedId: opts.expectedId });
  return { ...v, ext: validateProductExt(v.doc, { maxSharePct: opts.maxSharePct }) };
}

/** 1인 한도(구매 화면): 이미 가진 수 + 이번 수량 ≤ perPersonLimit. 지갑 단위 확인일 뿐 — 다른 지갑을 쓰면 막지 못한다. */
export function ticketQtyAllowed(t: TicketFields, qty: number, alreadyHeld = 0): boolean {
  return isInt(qty, 1, t.perPersonLimit) && isInt(alreadyHeld, 0, t.quantity) && qty + alreadyHeld <= t.perPersonLimit;
}
