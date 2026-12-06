import { FINAL_MIN_CONFIRMATIONS } from '../receipts/params';
import { encodeBase58Check } from '../wallet-offline/base58check';
import { verifyProductDocExt, type VerifiedProductExt } from '../product-ext/ext';
import { verifyOrderPayment } from '../product-ext/split';
import { b64urlDecode, b64urlEncode, canonicalJson, plain, sha256Hex, utf8, type Loose } from './bytes';
import {
  DEFAULT_MAX_KEYS_PER_PAYMENT, decodeLockRequest, lockRequestMessage, openLockGrant, processLockRequest,
  type LedgerEntry, type LockHolder, type LockLedger, type LockRequest, type LockTx, type PaymentVerifier, type Rng,
} from './lock';
import { recoverMessageAddress, type LockSection } from './manifest';
import { productBody, productIdOf, validateOrderPreimage, type OrderPreimage, type ProductBody, type VerifiedProduct } from './product-doc';
import { lockDownloadDays, productLockCipherSize, productLockProblem, type ProductLockSection } from './product-lock-shape';
import type { CipherLocation, IpfsLocation } from './media-ref';
import { downloadWindow, isDownloadDays, isSongFormat, type DownloadWindow, type SongFormat } from './download-terms';

/*
 * 상품 문서(rv-product v1)의 서명된 잠금 칸 ↔ RV-LOCK v1(lock.ts) 래퍼. 새 암호 없음 — 잠금·허가·열기는 lock.ts 함수를 그대로 부른다.
 * 이 파일이 하는 일은 「어떤 잠금 정보를 믿나」와 「판매자가 열람 요청 한 건을 어떻게 판정하나」뿐이다.
 *
 *  · 잠금 정보는 상품 문서 lock 칸(판매자 서명 범위 안)에서만 읽는다. 상품 문서와 따로 오는 잠금 정보는 받지 않는다.
 *    → 바꿔치기(남의 잠금·고친 keyId·다른 파일)는 서명 확인에서 깨진다. 다른 키로 서명한 문서는 expectedId(상품 ID 에 판매자 공개키가 들어 있다)·
 *      expectedSeller 로 거절한다.
 *  · 잠금 이름(lock.ts 의 asset 자리) = 「RVP1:<상품 ID>」. rev 0 상품 ID 는 lock 칸을 뺀 본문 해시라 잠그기 전에 정해진다(product-doc.ts productIdOf).
 *  · 열람 요청은 구매자가 「RVPQ1.」 글로 보낸다 = lock.ts 열람 요청(RVLQ1, 결제한 주소의 서명) + 주문 원문(RVLT 메모의 원문).
 *    판매자는 주문 원문으로 core verifyOrderPayment(문서로 다시 계산한 분할표 = 주문 원문 = 체인 출력·메모)를 돌리고,
 *    서명·입력 주소·확인 수(FINAL 6)·장부 한도는 lock.ts processLockRequest 가 본다(검사 순서도 그 함수 그대로).
 */

export const PRODUCT_LOCK_ASSET_PREFIX = 'RVP1:';
export const PRODUCT_REQUEST_PREFIX = 'RVPQ1.';
const MAX_PRODUCT_REQUEST_CHARS = 8000;

export type ProductLockErrorCode = 'no-lock' | 'shape' | 'seller' | 'id' | 'request';
export class ProductLockError extends Error {
  constructor(readonly code: ProductLockErrorCode, readonly detail = '') { super(detail ? `${code}: ${detail}` : code); this.name = 'ProductLockError'; }
}
const fail = (code: ProductLockErrorCode, detail = ''): never => { throw new ProductLockError(code, detail); };
const SHA = /^[a-f0-9]{64}$/;

/** 상품 ID → 잠금 이름(lock.ts asset 자리, 100자 이하). */
export function productLockAsset(productId: string): string {
  if (!SHA.test(productId)) fail('id', 'product-id');
  return PRODUCT_LOCK_ASSET_PREFIX + productId;
}

/** 서명 전 본문에 잠금 칸을 붙인다. 모양·종류를 보고, 상품 ID 가 바뀌지 않았는지 확인한다(잠금 이름이 그 ID 에 묶여 있다). */
export function attachProductLock(body: ProductBody, lock: LockSection | ProductLockSection): ProductBody {
  const clean = productBody(body);
  const problem = productLockProblem(lock, clean.kind);
  if (problem) fail('shape', problem);
  const out: ProductBody = { ...clean, lock: JSON.parse(JSON.stringify(lock)) };
  if (productIdOf(out) !== productIdOf(clean)) fail('id', 'changed');
  return out;
}

/**
 * 잠금 칸의 파일 하나에 판매자 암호문 위치(§38)를 붙인다 — 서명 **전** 본문용. 암호문 바이트로 sha256·크기를 직접 계산하고,
 * 크기가 그 파일 평문 크기의 RV-LOCK 암호문 크기와 같아야 한다(다른 파일·잘린 파일을 적지 않는다). 위치 주소 규칙은 product-lock-shape(=media-ref) 가 다시 본다.
 * ipfs(선택) = 같은 암호문을 IPFS 에 올린 cid(+판매자 게이트웨이 원점). 있으면 urls 는 비어도 된다.
 */
export function withCipherLocation(lock: LockSection | ProductLockSection, path: string, cipher: Uint8Array, urls: readonly string[], ipfs?: IpfsLocation): ProductLockSection {
  const copy = JSON.parse(JSON.stringify(lock)) as ProductLockSection;
  const f = copy.files.find(x => x.path === path);
  if (!f) return fail('shape', 'no-file');
  if (!(cipher instanceof Uint8Array) || cipher.length !== productLockCipherSize(f.plainSize)) fail('shape', 'cipher-size');
  const where: CipherLocation = { urls: [...urls], sha256: sha256Hex(cipher), size: cipher.length };
  // IPFS 위치(선택, 레인 U): 판매자 데스크톱 IPFS 에 올린 같은 암호문의 cid(+판매자 게이트웨이). 없으면 칸 자체를 만들지 않는다(옛 바이트 그대로).
  if (ipfs) where.ipfs = ipfs.gateways ? { cid: ipfs.cid, gateways: [...ipfs.gateways] } : { cid: ipfs.cid };
  f.cipher = where;
  const problem = productLockProblem(copy);
  if (problem) fail('shape', problem);
  return copy;
}

/**
 * 잠금 칸에 판매자의 다시 받기 기간과 파일 형식을 적는다 — 서명 **전** 본문용(2026-10-14 대표 결정). 새로 올리는 곡은 기간이 반드시 있어야 한다
 * (isDownloadDays 가 아니면 거절 — 0·없음·소수·범위 밖). formats = 경로 → 형식(선택, 소문자 열거만). 상품 ID 는 바뀌지 않는다(lock 칸은 ID 밖).
 */
export function withDownloadTerms(lock: LockSection | ProductLockSection, terms: { downloadDays: number; formats?: Readonly<Record<string, SongFormat>> }): ProductLockSection {
  if (!isDownloadDays(terms?.downloadDays)) return fail('shape', 'download-days');
  const copy = JSON.parse(JSON.stringify(lock)) as ProductLockSection;
  copy.downloadDays = terms.downloadDays;
  for (const [path, format] of Object.entries(terms.formats ?? {})) {
    const f = copy.files.find(x => x.path === path);
    if (!f) return fail('shape', 'no-file');
    if (!isSongFormat(format)) return fail('shape', 'format');
    f.format = format;
  }
  const problem = productLockProblem(copy);
  if (problem) fail('shape', problem);
  return copy;
}

/** 확인된 잠긴 상품의 다시 받기 기간 판정(core downloadWindow). 문서에 기간 칸이 없으면 unknown/no-days(「기간 미표시」). paidAt = 영수증 paidAt(ms). */
export const productDownloadWindow = (product: { holder: { lock: unknown } }, paidAt: unknown, now: unknown): DownloadWindow =>
  downloadWindow(paidAt, lockDownloadDays(product.holder.lock), now);

export type ProductLockHolder = LockHolder & { readonly asset: string; readonly lock: LockSection };
export type VerifiedProductLock = VerifiedProductExt & { holder: ProductLockHolder };
/** 확인된 상품 문서 → lock.ts 가 읽는 묶음(형 변환 없이). 잠금 칸이 없으면 거절. */
export function productLockHolder(v: VerifiedProduct): ProductLockHolder {
  if (!v.doc.lock) return fail('no-lock');
  return { asset: productLockAsset(v.productId), lock: v.doc.lock as LockSection };
}
/**
 * 상품 문서(바이트·객체)의 서명·모양·확장 칸을 core 로 확인하고 잠금 묶음을 돌려준다.
 * expectedId = 공유 링크·영수증의 상품 ID(판매자 공개키가 ID 에 들어 있어 다른 키의 문서는 여기서 걸린다). expectedSeller = 아는 판매자 공개키.
 */
export function verifyProductLock(input: Uint8Array | unknown, opts: { expectedId?: string; expectedSeller?: string } = {}): VerifiedProductLock {
  const v = verifyProductDocExt(input, { expectedId: opts.expectedId });
  if (opts.expectedSeller !== undefined && v.doc.seller !== opts.expectedSeller) fail('seller');
  return { ...v, holder: productLockHolder(v) };
}

/** 구매자: 받은 열쇠 글을 푼다(lock.ts openLockGrant — 결제 txid·keyId·내 열람 키 묶음 확인). 잠금 정보는 서명된 상품 문서의 것만. */
export function openProductLockGrant(p: { grantText: string; product: VerifiedProductLock; txid: string; lockPriv: Uint8Array }): Uint8Array {
  return openLockGrant({ grantText: p.grantText, manifest: p.product.holder, txid: p.txid, lockPriv: p.lockPriv });
}

/* ── 열람 요청 글(구매자 → 판매자) ─────────────────────────────────── */

export type DecodedProductRequest = { requestText: string; request: LockRequest; order: OrderPreimage; productId: string };
/** RVLQ1 열람 요청 + 주문 원문 → RVPQ1 글. 요청의 잠금 이름과 주문의 상품 ID 가 같아야 한다. */
export function encodeProductLockRequest(requestText: string, order: OrderPreimage): string {
  const r = decodeLockRequest(requestText);
  if (!r) return fail('request', 'lock-request');
  let o: OrderPreimage;
  try { o = validateOrderPreimage(order); } catch { return fail('request', 'order'); }
  if (r.asset !== productLockAsset(o.productId)) fail('request', 'product');
  return PRODUCT_REQUEST_PREFIX + b64urlEncode(utf8(canonicalJson({ v: 1, request: requestText.trim(), order: o })));
}
export function decodeProductLockRequest(text: string): DecodedProductRequest | null {
  try {
    const t = String(text ?? '').trim().replace(/\s+/g, '');
    if (!t.startsWith(PRODUCT_REQUEST_PREFIX) || t.length > MAX_PRODUCT_REQUEST_CHARS) return null;
    const d = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b64urlDecode(t.slice(PRODUCT_REQUEST_PREFIX.length)))) as Loose;
    if (!plain(d) || Object.keys(d).sort().join() !== 'order,request,v' || d.v !== 1 || typeof d.request !== 'string') return null;
    const request = decodeLockRequest(d.request);
    if (!request) return null;
    const order = validateOrderPreimage(d.order);
    if (request.asset !== productLockAsset(order.productId)) return null;
    return { requestText: d.request, request, order, productId: order.productId };
  } catch { return null; }
}

/* ── 판매자 판정 ──────────────────────────────────────────────────── */

/** 환불 금액 = 손님이 낸 전체(주문 총액 = 분할표 합계: 판매자 몫 + 공유 몫 + 수수료). shop-order refundAtoms(받은 몫 + 낸 수수료)와 같은 규칙, 시세는 쓰지 않는다. */
export function productRefundAtoms(order: OrderPreimage): string {
  const o = validateOrderPreimage(order);
  return o.split.reduce((n, r) => n + BigInt(r.atoms), 0n).toString();
}

/** 표준 P2PKH 출력 스크립트 → R… 주소(아니면 null). verifyOrderPayment 가 주소로 출력을 맞춰 본다. */
export function p2pkhAddressOf(scriptHex: string): string | null {
  const m = /^76a914([0-9a-f]{40})88ac$/.exec(scriptHex);
  return m ? encodeBase58Check(0x3c, Uint8Array.from(m[1].match(/../g) as string[], h => parseInt(h, 16))) : null;
}

export type ProductLockRefuseCode = 'format' | 'wrong-asset' | 'revision' | 'refunded' | 'signature' | 'not-payer' | 'payment' | 'ledger-limit' | 'no-lock' | 'wrong-key' | 'download-expired';
export type ProductLockVerdict =
  | { state: 'ready'; txid: string; productId: string; payer: string; refundAtoms: string; grant: string | null; entry: LedgerEntry | null; repeat: boolean }
  | { state: 'wait'; code: 'confirmations' | 'tx-missing'; txid: string; productId: string; confirmations: number; need: number; refundAtoms: string | null; payer: string | null }
  | { state: 'refuse'; code: ProductLockRefuseCode; txid: string | null; productId: string | null; refundAtoms: string | null; payer: string | null; detail?: string };

/**
 * 판매자: 열람 요청 한 건 판정(+ key 가 있으면 열쇠 글 생성). 순서:
 *   글 모양 → 상품·판(주문 docHash = 이 문서) → 환불한 결제 → lock.ts processLockRequest(서명 → 거래 → 서명 주소 ∈ 입력 → 결제 검사 → 확인 수 → 장부 한도 → 허가).
 *   결제 검사 = verifyOrderPayment(주문 원문·체인 출력·메모). 확인 수는 여기서 보지 않고 processLockRequest 한 곳에서 FINAL(6) 로 본다.
 * key = null 이면 판정만 한다(상품 열쇠를 꺼내지 않는다): 모든 검사를 통과하면 'ready'(grant null). 이때는 열람 공개키 모양 문제를 못 본다 — 열쇠를 만들 때 다시 판정한다.
 * feeBps = 결제가 들어간 높이의 적용 요율 후보(quoteFee(...).appliedBps). 하나라도 맞으면 결제로 본다.
 * download = 다시 받기 기간 판정(선택, 2026-10-14): paidAt = 영수증 paidAt(ms), now = 지금(ms). 문서에 기간 칸이 있고 기간이 **닫혔으면**
 *   기존 판정을 열쇠 없이(판정만) 먼저 돌려 'ready' 일 때만 'download-expired' 로 바꾼다 — 결제가 이 주문으로 확인된 경우라 환불 금액·결제 주소는 그대로 알려 준다.
 *   기존 판정이 기다림·거절이면 그 판정을 그대로 돌려준다(기간이 다른 거절 이유를 가리지 않는다). 칸 없음·값 이상(unknown)이면 기간을 보지 않는다(예전 판정 그대로).
 */
export function checkProductLockRequest(p: {
  requestText: string; product: VerifiedProductLock; key: Uint8Array | null; tx: LockTx | null; feeBps: number | readonly number[];
  ledger: LockLedger; refunded: ReadonlySet<string>; now: number; minConfirmations?: number; maxKeysPerPayment?: number; rng?: Rng;
  download?: { paidAt: number | null; now: number };
  /** 12-06 이용료 바닥(bps): 주면 이 요율 이상으로 맞는 결제만 받는다(후보가 모두 낮으면 이 요율로 본다). 더 낮은 요율로만 맞는 결제는 refuse 'payment'(detail 'fee-missing'). */
  minFeeBps?: number;
}): ProductLockVerdict {
  if (p.download) {
    const w = productDownloadWindow(p.product, p.download.paidAt, p.download.now);
    if (w.status === 'closed') {
      const probe = checkProductLockRequest({ ...p, key: null, download: undefined });
      if (probe.state !== 'ready') return probe;
      return { state: 'refuse', code: 'download-expired', txid: probe.txid, productId: probe.productId, refundAtoms: probe.refundAtoms, payer: probe.payer, detail: String(w.until) };
    }
  }
  const d = decodeProductLockRequest(p.requestText);
  const refuse = (code: ProductLockRefuseCode, more: { refundAtoms?: string | null; payer?: string | null; detail?: string } = {}): ProductLockVerdict =>
    ({ state: 'refuse', code, txid: d?.request.txid ?? null, productId: d?.productId ?? null, refundAtoms: more.refundAtoms ?? null, payer: more.payer ?? null, detail: more.detail });
  if (!d) return refuse('format');
  if (d.productId !== p.product.productId || d.request.asset !== p.product.holder.asset) return refuse('wrong-asset');
  if (d.order.docHash !== p.product.docHash) return refuse('revision');
  if (p.refunded.has(d.request.txid)) return refuse('refunded');
  const payer = recoverMessageAddress(lockRequestMessage(d.request), d.request.sig);
  const refund = productRefundAtoms(d.order);
  const allBps = typeof p.feeBps === 'number' ? [p.feeBps] : [...p.feeBps];
  const floor = p.minFeeBps ?? 0;
  const high = allBps.filter(b => b >= floor);
  const bpsList = high.length ? high : [floor];
  const lowBps = allBps.filter(b => b < floor).concat(floor > 0 && !allBps.includes(0) ? [0] : []);
  const verifyPayment: PaymentVerifier = tx => {
    // 확인 수는 processLockRequest 가 본다 — 여기서는 출력·메모 모양만 맞춰 보도록 최소 1 로 넘긴다.
    const chain = { confirmations: Math.max(1, Number.isSafeInteger(tx.confirmations) ? tx.confirmations : 0), outputs: tx.outputs.map(o => ({ address: p2pkhAddressOf(o.scriptHex), atoms: o.atoms, scriptHex: o.scriptHex })) };
    let reason = 'no-fee-rate';
    for (const feeBps of bpsList) {
      try { verifyOrderPayment(p.product, d.order, chain, { feeBps, minConfirmations: 1 }); return { ok: true }; }
      catch (e) { reason = e instanceof Error ? e.message : String(e); }
    }
    // 낮은 요율(이용료 없음 포함)로는 맞는 결제 = 이용료 출력이 빠지거나 모자란 결제 — 이유를 분명히 남긴다.
    for (const feeBps of lowBps) {
      try { verifyOrderPayment(p.product, d.order, chain, { feeBps, minConfirmations: 1 }); return { ok: false, reason: 'fee-missing' }; } catch { /* 계속 */ }
    }
    return { ok: false, reason };
  };
  const probe = p.key === null;
  const key = p.key ?? new Uint8Array(32);
  const need = p.minConfirmations ?? FINAL_MIN_CONFIRMATIONS;
  const r = processLockRequest({ requestText: d.requestText, manifest: p.product.holder, key, tx: p.tx, verifyPayment, ledger: p.ledger, now: p.now,
    minConfirmations: need, maxKeysPerPayment: p.maxKeysPerPayment ?? DEFAULT_MAX_KEYS_PER_PAYMENT, rng: p.rng });
  const base = { txid: d.request.txid, productId: d.productId };
  if (r.ok) return { state: 'ready', ...base, payer: r.payer, refundAtoms: refund, grant: r.grant, entry: r.entry, repeat: r.repeat };
  // 판정만: 0 열쇠의 지문은 lock.keyId 와 다르므로 모든 검사를 통과한 요청은 마지막 'wrong-key' 에서 멈춘다(processLockRequest 검사 순서).
  if (probe && r.code === 'wrong-key') {
    const repeat = !!payer && p.ledger.list(d.request.asset, d.request.txid).some(e => e.lockPub === d.request.lockPub);
    return { state: 'ready', ...base, payer: payer as string, refundAtoms: refund, grant: null, entry: null, repeat };
  }
  const n = p.tx && Number.isSafeInteger(p.tx.confirmations) ? Math.max(0, p.tx.confirmations) : 0;
  if (r.code === 'confirmations') return { state: 'wait', code: 'confirmations', ...base, confirmations: Math.min(n, need), need, refundAtoms: refund, payer };
  if (r.code === 'tx-missing') return { state: 'wait', code: 'tx-missing', ...base, confirmations: 0, need, refundAtoms: null, payer: null };
  // 결제가 이 주문으로 확인된 뒤에 멈춘 경우만 환불 금액을 알려 준다(장부 한도·열쇠 불일치).
  const paid = r.code === 'ledger-limit' || r.code === 'wrong-key';
  return refuse(r.code, { refundAtoms: paid ? refund : null, payer: paid ? payer : null, detail: r.detail });
}
