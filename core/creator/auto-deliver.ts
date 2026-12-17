import { splitPrice } from '../game-registry/platform-fee';
import { FINAL_MIN_CONFIRMATIONS } from '../receipts/params';
import { sha256Hex, utf8 } from './bytes';
import { MARKET_FEE_ADDRESS } from './fee-schedule';
import { decodeLockRequest, type LedgerEntry, type LockLedger, type LockTx, type PaymentVerifier, type RequestVerdict } from './lock';
import { p2pkhScriptHex, sellerSharePayment } from './lock-payment';
import { decodeProductLockRequest } from './product-lock';
import type { CreatorManifest } from './manifest';

/*
 * 「자고 있어도 팔기」 — 판매자 컴퓨터가 결제를 확인하고 열람 허가(열쇠 글)를 혼자 내주는 판매 창구의 **순수 규칙**. (12-05 페이블 판정 3번)
 *
 * 새 암호 없음: 열쇠 글은 lock.ts processLockRequest 가 그대로 만든다(🔴 그 암호 조합은 아직 독립 검수 전 — lock.ts 머리 주석).
 * 이 파일은 「언제 내주나」「무엇을 확인하나」「몇 번째 시도인가」만 정한다. 시계·저장소·네트워크는 부르는 쪽(데스크탑)이 넘긴다.
 * 폰·웹·데스크탑이 같은 숫자를 쓰도록 확인 수와 이용료 규칙을 여기 한 곳에 둔다(지갑 저장소 원본 → 데스크탑이 바이트 그대로 복사).
 *
 *  · 확인 수: 값 ≤ 10,000 RVN 이면 1확인, 그보다 크면 FINAL(6)확인. (대표 결정 대기 항목 1 → 이 값으로 구현, 12-05 작업 지시)
 *  · 이용료 1%: 레이븐볼트 지갑 결제는 한 거래에 [판매자 · 이용료 · 메모 · 거스름]. 자동 전달은 **이용료 출력까지 있는 결제만** 내준다.
 *    값이 1 RVN 미만이면 이용료 면제(출력 없어도 된다). 이용료 출력이 없거나 모자라면 내주지 않고 이유를 남긴다(바깥 지갑 + 판매자가 따로 보내는 길은 v1 에 없다).
 *  · 맡지 않는다: 돈은 손님 → 판매자 주소로 곧장 간다. 자동 전달은 돈을 보내지 않는다 — 열쇠 글(구매자 열람 공개키로 싼 것)만 내준다.
 *  · 두 번 주지 않는다: 주문 하나 = (자산, 결제 txid, 구매자 열람 공개키). 한 번 만든 열쇠 글은 대기열에 남겨 같은 글로만 다시 답한다.
 *    같은 결제에 다른 열람 공개키는 lock.ts 장부 한도(DEFAULT_MAX_KEYS_PER_PAYMENT)를 그대로 따른다.
 *  · 빠뜨리지 않는다: 잠깐의 실패(노드·IPFS·저장 실패)는 거절이 아니라 「다시 시도」다(점점 길게 기다림, 최대 30분). 기다림(확인 수·거래 아직 없음)도
 *    거절이 아니다. 판매자 쪽 문제(열쇠가 이 컴퓨터에 없음)도 고칠 수 있으니 천천히 다시 본다. 체인에 박힌 결제 모양 문제(이용료 없음 등)만 「못 줌」으로 끝낸다.
 */

export const ATOMS_PER_RVN = 100_000_000n;
/** 이 값(포함) 이하는 1확인에 내준다. */
export const FAST_DELIVERY_MAX_ATOMS = 10_000n * ATOMS_PER_RVN;
export const FAST_DELIVERY_CONFIRMATIONS = 1;
/** 판매자 몫과 함께 같은 거래에 있어야 하는 이용료(대표 「내 수수료는 존재해야지」 · 1%). */
export const OWNER_FEE_BPS = 100;
/** 이 값 미만은 이용료 면제(12-05 판정 「1 RVN 미만 면제는 유지」). */
export const OWNER_FEE_EXEMPT_BELOW_ATOMS = ATOMS_PER_RVN;

const atomsOf = (v: unknown): bigint | null => {
  try {
    if (typeof v === 'bigint') return v >= 0n ? v : null;
    if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null;
    if (typeof v === 'string' && /^\d{1,19}$/.test(v)) return BigInt(v);
  } catch { /* 아래 null */ }
  return null;
};

/** 값(atoms)에 필요한 확인 수. 값을 읽지 못하면 안전하게 FINAL. */
export function deliveryConfirmations(priceAtoms: bigint | number | string): number {
  const p = atomsOf(priceAtoms);
  return p !== null && p > 0n && p <= FAST_DELIVERY_MAX_ATOMS ? FAST_DELIVERY_CONFIRMATIONS : FINAL_MIN_CONFIRMATIONS;
}

/** 값에 필요한 이용료(atoms). 면제면 0. 값 모양이 틀리면 던진다(platform-fee 규칙: 올림 · 먼지 한계). */
export function ownerFeeAtoms(priceAtoms: bigint | number | string): bigint {
  const p = atomsOf(priceAtoms);
  if (p === null || p < 1n) throw new Error('price');
  if (p < OWNER_FEE_EXEMPT_BELOW_ATOMS) return 0n;
  return splitPrice(p, OWNER_FEE_BPS).feeAtoms;
}

export const OWNER_FEE_SCRIPT = p2pkhScriptHex(MARKET_FEE_ADDRESS);
export type OwnerFeeCheck = { ok: true; feeAtoms: string } | { ok: false; code: 'fee-missing' | 'fee-short' | 'fee-ambiguous' | 'price'; need: string; got: string };

/** 결제 거래 출력에 이용료 출력이 (정확히 하나) 있고 필요한 값 이상인가. feeScriptHex 는 시험용으로만 바꾼다(기본 = 코드 고정 수수료 주소). */
export function checkOwnerFeeOutput(outputs: ReadonlyArray<{ atoms: string; scriptHex: string }>, priceAtoms: bigint | number | string, feeScriptHex: string = OWNER_FEE_SCRIPT): OwnerFeeCheck {
  let need: bigint;
  try { need = ownerFeeAtoms(priceAtoms); } catch { return { ok: false, code: 'price', need: '0', got: '0' }; }
  if (need === 0n) return { ok: true, feeAtoms: '0' };
  const fees = outputs.filter(o => o.scriptHex === feeScriptHex);
  if (fees.length === 0) return { ok: false, code: 'fee-missing', need: String(need), got: '0' };
  if (fees.length > 1) return { ok: false, code: 'fee-ambiguous', need: String(need), got: fees.map(f => f.atoms).join('+') };
  const got = atomsOf(fees[0].atoms) ?? 0n;
  if (got < need) return { ok: false, code: 'fee-short', need: String(need), got: String(got) };
  return { ok: true, feeAtoms: String(got) };
}

/**
 * 자동 전달용 결제 검사기 = 기존 판매자 몫 검사(lock-payment sellerSharePayment: 메모 하나 · 이 상품 · 판매자 출력 하나 · 최저선) + 이용료 출력.
 * 실패 이유 글자는 processLockRequest 의 'payment' detail 로 그대로 남는다(fee-missing 등).
 */
export function autoSalePayment(p: { manifest: CreatorManifest; gameIndexes: readonly number[]; feeScriptHex?: string }): PaymentVerifier {
  const seller = sellerSharePayment({ manifest: p.manifest, gameIndexes: p.gameIndexes });
  return tx => {
    const base = seller(tx);
    if (!base.ok) return base;
    const price = p.manifest.price?.atoms;
    if (price === undefined) return { ok: false, reason: 'no-price' };
    const fee = checkOwnerFeeOutput(tx.outputs, price, p.feeScriptHex);
    return fee.ok ? { ok: true } : { ok: false, reason: fee.code };
  };
}

/* ── 대기열(판매자 컴퓨터에 저장 · 다시 켜도 이어서) ──────────────────────────── */

export type AutoOrderState = 'waiting' | 'delivered' | 'refused';
export type AutoOrder = {
  /** autoOrderId(asset, txid, lockPub) */
  id: string;
  asset: string; txid: string; lockPub: string;
  /** 구매자가 보낸 열람 요청 글(RVLQ1, 결제한 주소의 서명) */
  request: string;
  /** 처음 받은 시각(ms) */
  received: number;
  state: AutoOrderState;
  /** 기다리는·못 준 이유(lock.ts 판정 code 또는 detail: confirmations · tx-missing · fee-missing · node · key-missing …) */
  code?: string;
  /** 마지막으로 본 확인 수 / 필요한 확인 수 */
  conf: number; need: number;
  /** 잠깐의 실패가 이어진 횟수(기다림 간격을 늘린다) */
  tries: number;
  /** 이 시각(ms) 전에는 다시 보지 않는다 */
  nextAt: number;
  /** 거절된 뒤 같은 요청이 다시 와서 처음부터 다시 본 마지막 시각(ms) */
  againAt?: number;
  /** 만든 열쇠 글(구매자 열람 공개키로 싼 것). 한 번 만들면 바꾸지 않는다. */
  grant?: string;
  deliveredAt?: number;
  /** 판매 요약용(공개 정보): 상품 제목 · 값 · 판매자 몫 */
  title?: string; priceAtoms?: string; sellerAtoms?: string;
};
export type AutoQueue = { v: 1; orders: AutoOrder[]; ledger: LedgerEntry[]; lastCheck: number };
export const EMPTY_AUTO_QUEUE: AutoQueue = Object.freeze({ v: 1, orders: [], ledger: [], lastCheck: 0 }) as AutoQueue;

/** 대기열·장부 크기 한도(넘치면 오래 끝난 것부터 버린다 — 기다리는 것은 버리지 않는다). */
export const AUTO_KEEP_DONE = 2000;
export const AUTO_MAX_WAITING = 500;
/** 기다림 간격: 확인 수 기다림은 60초마다, 실패는 30초부터 두 배씩 30분까지. */
export const AUTO_CONFIRM_POLL_MS = 60_000;
export const AUTO_RETRY_BASE_MS = 30_000;
export const AUTO_RETRY_MAX_MS = 30 * 60_000;
/** 판매자 쪽 문제(열쇠 없음 등)는 천천히 다시 본다. */
export const AUTO_SELLER_FIX_MS = 15 * 60_000;
/** 거래가 끝내 체인에 안 보이면 이 기간 뒤 「못 줌」. */
export const AUTO_TX_MISSING_GIVEUP_MS = 7 * 86_400_000;
/** 거절된 주문을 다시 보는 간격(주문마다) — 같은 요청을 되풀이해 판매자 컴퓨터를 바쁘게 만들지 못하게. */
export const AUTO_AGAIN_MS = 10 * 60_000;
/**
 * 나중에 바뀔 수 있는 거절: 거래가 안 보임(대기열이 차서 밀린 것도 이 글자) · 판매자 쪽에 상품·문서·열쇠가 없음.
 * 여기 없는 이유(서명·낸 사람·금액·이용료·기기 한도 …, 모르는 글자도)는 확정 거절이다 — 다시 와도 다시 보지 않는다.
 */
const CHANGEABLE: ReadonlySet<string> = new Set(['tx-missing', 'not-mine', 'no-lock', 'revision', 'key-missing', 'unknown-product']);

const HEX64 = /^[a-f0-9]{64}$/;
export const autoOrderId = (asset: string, txid: string, lockPub: string): string => sha256Hex(utf8(`rv-auto-deliver:1\n${asset}\n${txid}\n${lockPub}`));
export const retryDelayMs = (tries: number): number => Math.min(AUTO_RETRY_MAX_MS, AUTO_RETRY_BASE_MS * 2 ** Math.max(0, Math.min(20, tries - 1)));

/** 대기열 읽기(모양이 틀린 칸은 버린다 — 저장 파일이 깨져도 앱이 서지 않게). */
export function readAutoQueue(raw: unknown): AutoQueue {
  let v: unknown = raw;
  if (typeof raw === 'string') { try { v = JSON.parse(raw); } catch { v = null; } }
  const o = v as Partial<AutoQueue> | null;
  if (!o || typeof o !== 'object' || o.v !== 1) return { v: 1, orders: [], ledger: [], lastCheck: 0 };
  const orders = (Array.isArray(o.orders) ? o.orders : []).filter((x): x is AutoOrder => !!x && typeof x === 'object'
    && typeof x.id === 'string' && typeof x.asset === 'string' && typeof x.txid === 'string' && HEX64.test(x.txid) && typeof x.lockPub === 'string'
    && typeof x.request === 'string' && ['waiting', 'delivered', 'refused'].includes(x.state as string) && x.id === autoOrderId(x.asset, x.txid, x.lockPub)
    && (x.state !== 'delivered' || typeof x.grant === 'string'));
  const ledger = (Array.isArray(o.ledger) ? o.ledger : []).filter((e): e is LedgerEntry => !!e && typeof e === 'object'
    && typeof e.asset === 'string' && typeof e.txid === 'string' && typeof e.lockPub === 'string' && typeof e.payer === 'string');
  return { v: 1, orders, ledger, lastCheck: Number.isSafeInteger(o.lastCheck) ? o.lastCheck as number : 0 };
}

export const ledgerOfQueue = (q: AutoQueue): LockLedger => ({ list: (asset, txid) => q.ledger.filter(e => e.asset === asset && e.txid === txid) });

export type EnqueueResult = { queue: AutoQueue; id: string | null; added: boolean };
/** 받은 열람 요청 글을 대기열에 넣는다(모양만 본다 — 서명·결제 판정은 처리할 때). 같은 주문은 한 번. 기다리는 것이 너무 많으면 넣지 않는다.
 * 12-17 거절된 주문에 같은 요청이 다시 오면: 나중에 바뀔 수 있는 거절만 AUTO_AGAIN_MS 마다 한 번 처음부터 다시 판정한다(전달됨·확정 거절은 그대로 · 장부와 기기 한도도 그대로). */
export function enqueueAutoRequest(q: AutoQueue, text: string, now: number): EnqueueResult {
  // 12-06: 매니페스트 곡(RVLQ1) + 폰에서 올린 상품 문서 곡·물건(RVPQ1 = RVLQ1 + 주문 원문). 둘 다 (잠금 이름, txid, 열람 공개키)로 한 주문.
  const r = decodeLockRequest(text) ?? decodeProductLockRequest(text)?.request ?? null;
  if (!r) return { queue: q, id: null, added: false };
  const id = autoOrderId(r.asset, r.txid, r.lockPub);
  const had = q.orders.find(o => o.id === id);
  if (had) {
    const gap = had.againAt === undefined ? AUTO_AGAIN_MS : Math.abs(now - had.againAt); // 시계가 뒤로 가도 영영 막히지 않게
    if (had.state !== 'refused' || !CHANGEABLE.has(had.code ?? '') || gap < AUTO_AGAIN_MS) return { queue: q, id, added: false };
  }
  if (q.orders.filter(o => o.state === 'waiting').length >= AUTO_MAX_WAITING) return { queue: q, id: null, added: false };
  if (had) return { queue: put(q, { ...had, state: 'waiting', code: undefined, received: now, conf: 0, tries: 0, nextAt: now, againAt: now }), id, added: false };
  const order: AutoOrder = { id, asset: r.asset, txid: r.txid, lockPub: r.lockPub, request: String(text).trim().replace(/\s+/g, ''), received: now,
    state: 'waiting', conf: 0, need: 0, tries: 0, nextAt: now };
  return { queue: { ...q, orders: [...q.orders, order] }, id, added: true };
}

/** 지금 볼 차례인 주문(받은 순서). */
export const dueAutoOrders = (q: AutoQueue, now: number): AutoOrder[] => q.orders.filter(o => o.state === 'waiting' && o.nextAt <= now).sort((a, b) => a.received - b.received);

const put = (q: AutoQueue, o: AutoOrder): AutoQueue => ({ ...q, orders: q.orders.map(x => x.id === o.id ? o : x) });

/** 결제 판정에서 「체인에 박힌 결제 모양」 문제라 다시 봐도 바뀌지 않는 것. */
const PERMANENT = new Set(['format', 'wrong-asset', 'signature', 'not-payer', 'payment', 'ledger-limit', 'no-lock']);

export type AutoStep =
  | { kind: 'judged'; verdict: RequestVerdict; need: number; tx: LockTx | null; meta?: { title?: string; priceAtoms?: string; sellerAtoms?: string } }
  | { kind: 'fault'; code: string }
  | { kind: 'seller-fix'; code: string }
  | { kind: 'refuse'; code: string };

/**
 * 한 주문의 한 번 처리 결과를 대기열에 반영한다. 열쇠 글을 내줄 수 있으면 그 글을 주문에 **한 번만** 적는다(이미 있으면 그 글을 그대로 둔다).
 *  · ok           → delivered(+ 장부)
 *  · wait         → waiting(확인 수: 60초 뒤 · 거래 없음: 점점 길게 · 7일 지나면 못 줌)
 *  · 영구 거절    → refused(code = payment 의 detail 이 있으면 그 글자: fee-missing 등)
 *  · wrong-key    → 판매자 쪽 문제(열쇠가 상품 지문과 다름) — 천천히 다시
 *  · fault        → 잠깐의 실패, 점점 길게 다시
 *  · refuse       → 내 상품이 아님 등 부르는 쪽이 판정한 영구 거절
 */
export function applyAutoStep(q: AutoQueue, id: string, step: AutoStep, now: number): AutoQueue {
  const o = q.orders.find(x => x.id === id);
  if (!o || o.state !== 'waiting') return q;   // 이미 끝난 주문은 바꾸지 않는다(두 번 주지 않는다)
  if (step.kind === 'fault') { const tries = o.tries + 1; return put(q, { ...o, tries, code: step.code, nextAt: now + retryDelayMs(tries) }); }
  if (step.kind === 'seller-fix') return put(q, { ...o, code: step.code, nextAt: now + AUTO_SELLER_FIX_MS });
  if (step.kind === 'refuse') return put(q, { ...o, state: 'refused', code: step.code });
  const v = step.verdict, meta = step.meta ?? {};
  const conf = step.tx ? Math.max(0, step.tx.confirmations | 0) : 0;
  const base = { ...o, ...meta, conf, need: step.need };
  if (v.ok) {
    const delivered: AutoOrder = { ...base, state: 'delivered', code: undefined, tries: 0, grant: o.grant ?? v.grant, deliveredAt: now, nextAt: now };
    const ledger = q.ledger.some(e => e.asset === v.entry.asset && e.txid === v.entry.txid && e.lockPub === v.entry.lockPub) ? q.ledger : [...q.ledger, v.entry];
    return { ...put(q, delivered), ledger };
  }
  if (v.code === 'confirmations') return put(q, { ...base, code: 'confirmations', tries: 0, nextAt: now + AUTO_CONFIRM_POLL_MS });
  if (v.code === 'tx-missing') {
    if (now - o.received > AUTO_TX_MISSING_GIVEUP_MS) return put(q, { ...base, state: 'refused', code: 'tx-missing' });
    const tries = o.tries + 1;
    return put(q, { ...base, code: 'tx-missing', tries, nextAt: now + retryDelayMs(tries) });
  }
  if (v.code === 'wrong-key') return put(q, { ...base, code: 'wrong-key', nextAt: now + AUTO_SELLER_FIX_MS });
  if (PERMANENT.has(v.code)) return put(q, { ...base, state: 'refused', code: v.code === 'payment' && v.detail ? v.detail : v.code });
  const tries = o.tries + 1;
  return put(q, { ...base, code: v.code, tries, nextAt: now + retryDelayMs(tries) });
}

/** 오래 끝난 주문을 정리한다(기다리는 주문은 남긴다). 장부는 남은 주문의 결제만 — 단, 내준 기록은 한도 계산에 필요해 끝난 주문 몫도 AUTO_KEEP_DONE 안에서 남긴다. */
export function pruneAutoQueue(q: AutoQueue): AutoQueue {
  const done = q.orders.filter(o => o.state !== 'waiting').sort((a, b) => (b.deliveredAt ?? b.received) - (a.deliveredAt ?? a.received));
  if (done.length <= AUTO_KEEP_DONE) return q;
  const drop = new Set(done.slice(AUTO_KEEP_DONE).map(o => o.id));
  return { ...q, orders: q.orders.filter(o => !drop.has(o.id)), ledger: q.ledger.slice(-AUTO_KEEP_DONE * 3) };
}

/* ── 판매 요약(폰 「팔렸어요」 한 줄) ───────────────────────────────────── */

export type AutoSummary = {
  /** 이 시각(ms) 이후 들어온 주문만 센다 */
  since: number;
  /** 팔린 수 = 결제가 맞은 서로 다른 (자산, 결제). 전달됨 + 확인 기다림 + 판매자 쪽 문제 */
  sold: number; delivered: number; waiting: number;
  /** 못 준 것(이용료 없음 등) */
  problems: number;
  /** 전달된 판매의 판매자 몫 합(atoms 글자) */
  sellerAtoms: string;
};
export function autoSummary(q: AutoQueue, since: number): AutoSummary {
  const recent = q.orders.filter(o => o.received >= since || (o.deliveredAt ?? 0) >= since);
  const key = (o: AutoOrder) => `${o.asset}\n${o.txid}`;
  const deliveredSales = new Map<string, AutoOrder>();
  for (const o of recent) if (o.state === 'delivered' && !deliveredSales.has(key(o))) deliveredSales.set(key(o), o);
  const waitingSales = new Set(recent.filter(o => o.state === 'waiting' && (o.code === 'confirmations' || o.code === 'wrong-key') && !deliveredSales.has(key(o))).map(key));
  const problems = new Set(recent.filter(o => o.state === 'refused' && !deliveredSales.has(key(o))).map(key));
  let atoms = 0n;
  for (const o of deliveredSales.values()) atoms += atomsOf(o.sellerAtoms) ?? 0n;
  return { since, sold: deliveredSales.size + waitingSales.size, delivered: deliveredSales.size, waiting: waitingSales.size, problems: problems.size, sellerAtoms: String(atoms) };
}

/** 12-06 전달한 주문의 짧은 번호와 판매자 몫(최근 200) — 폰이 여러 내 컴퓨터의 판매를 주문 하나로 한 번만 센다(LinkSold.ids). */
export function autoSoldIds(q: AutoQueue, since: number): [string, string][] {
  const seen = new Map<string, string>();
  for (const o of [...q.orders].sort((a, b) => (b.deliveredAt ?? 0) - (a.deliveredAt ?? 0))) {
    if (o.state !== 'delivered' || (o.deliveredAt ?? 0) < since) continue;
    const id = sha256Hex(utf8(`${o.asset}\n${o.txid}`)).slice(0, 16);
    if (!seen.has(id) && seen.size < 200) seen.set(id, String(atomsOf(o.sellerAtoms) ?? 0n));
  }
  return [...seen];
}
const rvnText = (atoms: string): string => {
  const a = atomsOf(atoms) ?? 0n;
  const whole = a / ATOMS_PER_RVN, frac = (a % ATOMS_PER_RVN).toString().padStart(8, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
};
/** 폰·데스크탑이 같은 말로 보이는 한 줄. 예: 「3곡 팔림 · 전부 전달됨 · +29.7 RVN」 */
export function autoSummaryLine(s: Pick<AutoSummary, 'sold' | 'delivered' | 'waiting' | 'problems' | 'sellerAtoms'>): string {
  if (s.sold === 0 && s.problems === 0) return '아직 팔린 곡이 없어요';
  const parts: string[] = [`${s.sold}곡 팔림`];
  parts.push(s.delivered === s.sold ? '전부 전달됨' : `${s.delivered}곡 전달됨 · ${s.sold - s.delivered}곡 결제 확인 중`);
  if (s.problems > 0) parts.push(`${s.problems}건 못 줌(이유 확인)`);
  if ((atomsOf(s.sellerAtoms) ?? 0n) > 0n) parts.push(`+${rvnText(s.sellerAtoms)} RVN`);
  return parts.join(' · ');
}

/** 「못 줌」·기다림 이유 → 쉬운 말(판매자 화면). */
export function autoReasonText(code: string | undefined): string {
  switch (code) {
    case 'confirmations': return '결제 확인을 기다리는 중';
    case 'tx-missing': return '결제 거래가 아직 체인에 안 보여요';
    case 'fee-missing': return '결제에 이용료(1%) 출력이 없어요 — 레이븐볼트 지갑으로 낸 결제만 자동으로 전달해요';
    case 'fee-short': return '결제의 이용료(1%) 출력이 모자라요';
    case 'fee-ambiguous': return '결제에 이용료 출력이 여러 개예요';
    case 'memo-missing': case 'memo-other-product': return '이 상품의 결제 메모가 아니에요';
    case 'no-seller-output': case 'ambiguous-seller': return '내 받는 주소로 간 결제가 아니에요';
    case 'underpaid': return '값보다 적게 낸 결제예요';
    case 'not-payer': return '요청한 사람이 결제한 주소가 아니에요';
    case 'signature': return '요청 서명이 맞지 않아요';
    case 'ledger-limit': return '이 결제로 낼 수 있는 열쇠 수를 다 썼어요';
    case 'wrong-key': case 'key-missing': return '이 컴퓨터에 이 상품의 열쇠가 없거나 달라요 — 열쇠 파일을 되돌려 주세요';
    case 'manifest': return '상품 정보를 IPFS 에서 못 읽었어요(다시 시도)';
    case 'node': return '노드에 묻지 못했어요(다시 시도)';
    case 'not-mine': return '이 컴퓨터에서 올린 상품이 아니에요';
    default: return code ? `처리하지 못했어요(${code})` : '';
  }
}
