/**
 * 산 파일(노래·책·디지털) 받기 — 판매자 창구(상품 문서 x.deliverDoor)에 Nostr 로 열쇠를 요청하고 받는 길(12-17).
 * 폰·웹·데스크탑이 같이 쓰는 한 벌(12-17 phone/screens/doorDelivery.ts 에서 그대로 옮김). core 만 쓴다: auto-deliver-nostr requestAndAwaitGrant(운반) · product-lock openProductLockGrant(열쇠 확인). 새 암호 없음.
 *
 * 기록(DoorOrder, 이 기기 글 하나): 결제를 **보내기 전에** 먼저 적는다 → 앱이 꺼지거나 응답을 잃어도 같은 주문을 이어 가고 다시 결제하지 않는다.
 *   비밀은 적지 않는다(열람 개인키는 봉인 저장소 lock:<거래 번호>, 이 주문의 Nostr 열쇠는 거기서 뽑는다).
 * 12-17 돈을 보내는 조건(하나라도 안 되면 송금 0): 지금 판 확인(캐시 없이) · 잠긴 파일을 **전부** 받아 지문 확인·보관(held-file) · 다시 지금 판 확인 · 같은 상품의 다른 주문 없음(두 탭).
 * 주문에는 결제할 때의 서명 문서(창구·파일 지문)를 함께 적는다 — 판매자가 내려도, 사이트가 404 를 줘도 이 문서와 보관본으로 받기를 마친다.
 * 상품 문서의 고친 판(rev 1 이상)을 만드는 길은 지금 폰·데스크탑 어디에도 없다(draftProduct·bulk-products 는 rev 0 고정, held-file.test 가 지킨다). 만들게 되면 창구가 옛 판 주문도 받게 먼저 고칠 것(product-lock checkProductLockRequest 'revision').
 * 창구 공개키는 서명이 확인된 상품 문서에서만 읽는다(core/creator/deliver-door.ts). 켜짐 표시(31407)는 힌트일 뿐이고 결제·열쇠 판단에 쓰지 않는다.
 */
import { sha256 } from '@noble/hashes/sha256';
import { DeliverRefused, requestAndAwaitGrant, type BuyerState, type DeliverRelay } from './auto-deliver-nostr';
import { utf8 } from './bytes';
import { doorOfDoc } from './deliver-door';
import type { DoorOrder, DoorOrders } from './door-orders';
import { exclusive, type Exclusive } from './exclusive';
import { cipherFileOf, heldCipher, holdCipher, tidyHeld, type FetchCipher, type HeldStore } from './held-file';
import { receiptFor, type PreparedBuy } from './product-buy';
import type { VerifiedProductLock } from './product-lock';
import { checkSongGrant, lockPubOf, readSongProduct } from './product-receive';
import { SELLER_STATUS_D, SELLER_STATUS_KIND, isSellerOpen, pickSellerStatus } from './seller-status';
import type { Receipt } from '../receipts';
import { publicKeyOf } from '../talk/event';

export { doorOfDoc };
export type { BuyerState, DeliverRelay };

/** 송금 원장이 아는 이 주문의 결과. none = 서명한 적 없음 · dead = 확실히 실패·대체됨(돈이 나가지 않음) · unsure = 서명했지만 전해졌는지 모름 · sent = 전해짐. */
export type PaymentOutcome = { state: 'none' } | { state: 'dead' } | { state: 'unsure' | 'sent'; txid: string };
/** 사이트가 지금 파는 판을 물은 결과. ok = 서명·상품 ID 까지 확인한 지금 판 · gone = 판매가 끝남 · unknown = 확인하지 못함(팔고 있다고 여기지 않는다). */
export type CurrentDoc = { state: 'ok'; doc: unknown; order: number } | { state: 'gone' } | { state: 'unknown' };
/** 열쇠 저장소(바이트를 이름으로). get 은 사본을 준다 — 부르는 쪽이 쓰고 지운다. */
export type BuyerKeys = { put(name: string, key: Uint8Array): Promise<void>; get(name: string): Promise<Uint8Array | null> };
/** 결제 전 확인에만 쓰는 이름(실제 거래 번호가 될 수 없는 값). */
const PROBE = `ad:${'0'.repeat(64)}`;
/** 이 기기의 열쇠 저장소가 지금 정말 쓰고 읽을 수 있나 — 결제하기 **전에** 부른다. 잠김·가득 참·막힘이면 false(돈을 내기 전에 멈춘다). */
export async function keyStoreWorks(keys: BuyerKeys): Promise<boolean> {
  const want = globalThis.crypto.getRandomValues(new Uint8Array(32));
  try {
    await keys.put(PROBE, Uint8Array.from(want));
    const got = await keys.get(PROBE);
    return !!got && got.length === want.length && got.every((b, i) => b === want[i]);
  } catch { return false; }
}
export const KEY_STORE_NOT_READY = '이 기기에 받기 정보를 보관할 수 없어 결제를 멈췄어요. 돈은 나가지 않았어요. 지갑을 다시 연 뒤 해 주세요.';

/** 이 주문의 Nostr 일회용 열쇠 = 열람 개인키에서 뽑는다(따로 보관하지 않는다 — 복구 백업의 lock: 하나로 다른 기기에서도 같은 주문을 잇는다). 쓰고 지운다. */
export function doorOrderSecret(lockPriv: Uint8Array): Uint8Array {
  for (let n = 0; ; n++) {
    const head = utf8(`rv-door-order:1\n${n}\n`), seed = new Uint8Array(head.length + lockPriv.length);
    seed.set(head); seed.set(lockPriv, head.length);
    const s = sha256(seed); seed.fill(0);
    try { publicKeyOf(s); return s; } catch { /* 곡선 밖(사실상 없음) — 다음 수 */ }
  }
}

/** 판매자 컴퓨터가 지금: on = 12분 안의 켜짐 신호 · off = 마지막 신호가 꺼짐이거나 오래됨 · unknown = 신호를 못 봤다(켜졌다고 말하지 않는다). */
export type DoorLive = 'on' | 'off' | 'unknown';
export async function doorLive(door: string, relay: Pick<DeliverRelay, 'query'>, nowSec = Math.floor(Date.now() / 1000)): Promise<DoorLive> {
  try {
    const { events } = await relay.query([{ kinds: [SELLER_STATUS_KIND], authors: [door], '#d': [SELLER_STATUS_D], limit: 5 }]);
    const s = pickSellerStatus(events.filter(e => e?.pubkey === door), nowSec).get(door);
    return !s ? 'unknown' : isSellerOpen(s, nowSec) ? 'on' : 'off';
  } catch { return 'unknown'; }
}

/** 화면 문구(한국어 원문). */
export const DOOR_TEXT = {
  on: '판매자 컴퓨터가 켜져 있어요. 결제가 확인되면 바로 받아요.',
  off: '지금은 판매자 컴퓨터가 꺼져 있어요. 켜지면 받아요.',
  unknown: '판매자 컴퓨터가 켜져 있을 때 받아요.',
} as const;
/** 카드 한 줄. */
export const DOOR_CARD_TEXT = DOOR_TEXT.unknown;
export const NO_DOOR_TEXT = '자동으로 받을 수 없는 상품이라 여기서는 살 수 없어요.';

/** 결제 쪽 말 — 전부 「다시 결제하지 않는다」가 먼저다. */
export const PAY_UNSURE_TEXT = '결제가 전해졌는지 아직 확인하지 못했어요. 다시 결제하지 않았어요. 잠시 뒤 다시 눌러 주세요.';
export const PRODUCT_GONE_TEXT = '판매가 끝난 상품이에요. 돈은 나가지 않았어요.';
export const PRODUCT_UNKNOWN_TEXT = '지금 파는 상품인지 확인하지 못했어요. 돈은 나가지 않았어요. 조금 뒤 다시 해 주세요.';
export const PRODUCT_CHANGED_TEXT = '판매자가 방금 상품 정보를 바꿨어요. 돈은 나가지 않았어요. 상품을 다시 열어 확인해 주세요.';
/** 조금 전 시작한 결제가 나갔는지 이 기기 기록만으로는 모를 때(원장에 없음). 10분 동안은 새로 결제하지 않는다. */
export const PAY_RECENT_TEXT = '조금 전에 시작한 결제가 나갔는지 아직 확인하지 못했어요. 다시 결제하지 않았어요. 10분 뒤에 다시 눌러 주세요.';
export const PAY_BUSY_TEXT = '다른 창에서 이 상품을 결제하고 있어요. 그 창에서 마친 뒤 다시 열어 주세요.';
export const RECENT_ORDER_MS = 10 * 60_000;
/** 결제는 됐는데 이 기기에 기록을 다 남기지 못했을 때. */
export const ORDER_NOT_SAVED_TEXT = '결제는 됐는데 이 기기에 기록을 다 남기지 못했어요. 저장 공간을 비우고, 파일을 받을 때까지 이 창을 닫지 마세요.';
export const DOOR_REFUSED_TEXT = '판매자 컴퓨터가 이 결제로는 파일을 내줄 수 없대요. 판매자에게 거래 번호를 알려 주세요.';

/** 앱이 넣어 주는 두 가지: 주문 기록과 공개 릴레이. 둘 다 있을 때만 창구 길이 열린다. */
export type DoorPort = { orders: DoorOrders; relay: () => DeliverRelay; /** 시험 전용 */ timing?: { timeoutMs?: number; pollMs?: number; offlineAfterMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number } };
type Paid = Pick<Receipt, 'id' | 'productId' | 'txid'> & Partial<Pick<Receipt, 'productName'>>;
export type DoorBuyerDeps = {
  door: DoorPort; keys: BuyerKeys; now: () => number;
  /** 송금 원장: 이 주문이 나갔나 · 같은 거래를 다시 보내기(새 거래를 만들지 않는다). */
  commerce: { paymentOf?(orderHash: string): PaymentOutcome; resendPayment?(orderHash: string): Promise<PaymentOutcome> };
  /** songProduct = 서명된 상품 문서(기기 보관본 가능) · currentProduct = 사이트의 지금 판 · confirmations = 거래 확인 수(없으면 0). */
  songs: { songProduct(productId: string): Promise<unknown>; confirmations(txid: string): Promise<number>; currentProduct?(productId: string, keep?: boolean, /** true = 사이트 앞의 임시 보관을 건너뛴다(결제 직전). */ fresh?: boolean): Promise<CurrentDoc> };
  /** 결제 전에 통째로 받아 두는 자리와 길(held-file). */
  files: { store: HeldStore; fetch: FetchCipher };
  /** 두 탭 막기에 쓰는 지갑 이름(주소) · 한 번에 하나(기본 = Web Locks). */
  wallet: string; lock?: Exclusive;
  receipts: () => Promise<Receipt[]>; saveReceipt: (r: Receipt) => Promise<void>;
  /** 열람 요청 글(RVPQ1) 만들기 — 열람 개인키는 lock:<거래 번호> 로 먼저 보관한다. */
  makeRequest: (r: Paid) => Promise<string>;
};
/** 결제 진행 — 화면 한 줄. download = 잠긴 파일을 통째로 받는 중(바이트). */
export type PayStep = { step: 'checking' } | { step: 'download'; done: number; total: number } | { step: 'sending' };
const running = new Map<string, { work: Promise<string>; hear: Set<(s: BuyerState) => void>; last: BuyerState | null }>();

export function doorBuyer(d: DoorBuyerDeps) {
  const { orders } = d.door;
  /** 결제 뒤 기록 실패 — 돈이 나간 뒤라 던지지 않고(실패로 보이면 다시 결제한다) 한 번 더 해 보고, 그래도 안 되면 화면이 말하게 남긴다. */
  const unsaved = new Map<string, Receipt>();
  const keep = async (id: string, r: Receipt, receipt: boolean): Promise<void> => {
    const write = async () => { await orders.patch(id, { txid: r.txid, receipt: r }); if (receipt) await d.saveReceipt(r); };
    try { await write().catch(write); unsaved.delete(r.txid); } catch { unsaved.set(r.txid, r); }
  };
  const settled = async (o: DoorOrder, txid: string): Promise<Receipt> => { const r: Receipt = { ...o.receipt, txid }; await keep(o.id, r, true); return r; };
  /** 적어 둔 주문이 정말 나갔나. push = 사람이 결제를 다시 눌렀을 때만 같은 거래를 다시 보낸다(새 거래를 만들지 않는다). */
  async function settle(o: DoorOrder, push: boolean, /** 방금 이 실행이 시작한 주문이면 원장을 그대로 믿는다. */ mine = false): Promise<Receipt | 'not-sent' | 'unsure'> {
    const s = d.commerce.paymentOf?.(o.id) ?? { state: 'none' as const };
    if (s.state === 'dead') return 'not-sent';
    // 원장에 없음 = 서명한 적이 없다(서명하면 보내기 전에 원장에 먼저 적힌다). 다만 원장만 지워졌거나 다른 탭이 지금 보내는 중일 수 있어, 방금 것은 「모름」으로 둔다.
    if (s.state === 'none') return o.txid ? settled(o, o.txid) : !mine && d.now() - o.at < RECENT_ORDER_MS ? 'unsure' : 'not-sent';
    if (s.state === 'sent') return settled(o, s.txid);
    if (await d.songs.confirmations(s.txid).catch(() => 0) > 0) return settled(o, s.txid);
    if (!push) return 'unsure';
    const again = await d.commerce.resendPayment!(o.id).catch(() => s);
    return again.state === 'sent' ? settled(o, again.txid) : 'unsure';
  }
  /** 이 상품 값을 이미 냈으면 그 영수증(다시 보내지 않고 본다). 아니면 null. */
  async function paid(productId: string): Promise<Receipt | null> {
    const o = await orders.forProduct(productId);
    if (o) { const s = await settle(o, false); if (typeof s === 'object') return s; if (s === 'unsure') return null; }
    const alive = (r: Receipt) => d.commerce.paymentOf?.(r.id)?.state !== 'dead';
    return (await d.receipts()).filter(r => r.productId === productId && alive(r)).sort((a, b) => b.paidAt - a.paidAt)[0] ?? null;
  }
  /**
   * 결제 — 순서를 바꾸지 말 것: ① 이미 낸 것이면 그 영수증(새 결제 없음) ② 기기에 열쇠를 보관할 수 있나 ③ 사이트의 지금 판과 같은 문서인가 → 잠긴 파일을 통째로 받아 보관 → 지금 판 다시
   * ④ 주문 기록을 먼저 적고 보낸다 ⑤ 응답을 잃었으면 원장으로 판단(확실히 안 나간 것만 주문을 지운다).
   */
  async function pay(p: PreparedBuy, send: (beforeSend: (orderHash: string) => Promise<void>) => Promise<Receipt>, onStep?: (s: PayStep) => void, signal?: AbortSignal): Promise<Receipt> {
    return (d.lock ?? exclusive)(`rv-pay:${d.wallet}:${p.v.productId}`, () => payAlone(p, send, onStep, signal), () => new Error(PAY_BUSY_TEXT));
  }
  async function payAlone(p: PreparedBuy, send: (beforeSend: (orderHash: string) => Promise<void>) => Promise<Receipt>, onStep?: (s: PayStep) => void, signal?: AbortSignal): Promise<Receipt> {
    const productId = p.v.productId, door = doorOfDoc(p.v.doc);
    if (!door || !d.commerce.paymentOf || !d.commerce.resendPayment) throw new Error(NO_DOOR_TEXT);
    onStep?.({ step: 'checking' });
    const old = await orders.forProduct(productId);
    if (old) {
      const s = await settle(old, true);
      if (typeof s === 'object') return s;
      if (s === 'unsure') throw new Error((d.commerce.paymentOf(old.id) ?? { state: 'none' }).state === 'none' ? PAY_RECENT_TEXT : PAY_UNSURE_TEXT);
      await orders.drop(old.id);
    }
    const had = await paid(productId);
    if (had) return had;
    if (!await keyStoreWorks(d.keys)) throw new Error(KEY_STORE_NOT_READY);
    /** 사이트가 **지금** 파는 판과 같은 문서인가(임시 보관을 건너뛴다). */
    const current = async (): Promise<VerifiedProductLock> => {
      const cur = await d.songs.currentProduct?.(productId, true, true) ?? { state: 'unknown' as const };
      if (cur.state === 'gone') throw new Error(PRODUCT_GONE_TEXT);
      const live = cur.state === 'ok' ? readSongProduct(cur.doc, productId) : null;
      if (!live) throw new Error(PRODUCT_UNKNOWN_TEXT);
      if (live.docHash !== p.v.docHash) throw new Error(PRODUCT_CHANGED_TEXT);
      return live;
    };
    const product = await current();
    const total = cipherFileOf(product)?.size ?? 0;
    onStep?.({ step: 'download', done: 0, total });
    await holdCipher({ store: d.files.store, product, fetch: d.files.fetch, signal, onProgress: (done, all) => onStep?.({ step: 'download', done, total: all }) });
    if (signal?.aborted) throw new Error('pay-aborted');
    onStep?.({ step: 'checking' });
    await current(); // 받는 동안 판매자가 고치거나 내렸을 수 있다
    onStep?.({ step: 'sending' });
    let placed: DoorOrder | null = null;
    try {
      const r = await send(async orderHash => {
        if (!await heldCipher(d.files.store, product)) throw new Error(KEY_STORE_NOT_READY);
        const at = d.now();
        const o: DoorOrder = { v: 1, id: orderHash, productId, door, title: p.v.doc.title, at, txid: null, doc: product.doc, receipt: receiptFor(p, { orderHash, txid: '0'.repeat(64), paidAt: at, now: at, rate: null }) };
        const mine = await orders.claim(o).catch(() => { throw new Error(KEY_STORE_NOT_READY); });
        if (!mine) throw new Error(PAY_BUSY_TEXT); // 그새 다른 탭이 같은 상품의 주문을 적었다
        placed = o;
      });
      await keep(r.id, r, false);
      return r;
    } catch (e) {
      const o = placed as DoorOrder | null;
      if (!o) throw e;
      const s = await settle(o, false, true);
      if (typeof s === 'object') return s;
      if (s === 'unsure') throw new Error(PAY_UNSURE_TEXT);
      await orders.drop(o.id).catch(() => {});
      throw e;
    }
  }
  /** 이 결제의 상품 — 주문에 적어 둔 결제 당시 문서가 먼저(판매자가 내리거나 고쳐도 같다), 없으면(다른 기기·옛 주문) 지금 구할 수 있는 문서. */
  async function productOf(r: Pick<Paid, 'productId' | 'txid'>): Promise<VerifiedProductLock | null> {
    const o = await orders.byTxid(r.txid), mine = o?.doc && o.productId === r.productId ? readSongProduct(o.doc, r.productId) : null;
    return mine ?? readSongProduct(await d.songs.songProduct(r.productId), r.productId);
  }
  async function fetchGrant(r: Paid, tell: (s: BuyerState) => void, waitMs?: number): Promise<string> {
    const product = await productOf(r);
    if (!product) throw new Error('상품 정보를 받지 못했어요. 조금 뒤 다시 해 주세요.');
    let o = await orders.byTxid(r.txid);
    const door = doorOfDoc(product.doc) ?? o?.door;
    if (!door) throw new Error(NO_DOOR_TEXT);
    if (o?.grant) return o.grant;
    if (!o) { // 다른 기기에서 되살린 영수증 — 주문 원문(order:)이 백업에 있으면 같은 결제로 이어 받는다
      const receipt = (await d.receipts()).find(x => x.txid === r.txid);
      if (!receipt) throw new Error('이 기기에는 주문 기록이 없어요. 구매한 기기에서 열람 요청을 보내 주세요.');
      o = { v: 1, id: r.id, productId: r.productId, door, title: receipt.productName, at: d.now(), txid: r.txid, receipt, doc: product.doc };
    }
    let priv = await d.keys.get(`lock:${r.txid}`);
    if (!priv || !o.requestText || o.lockPub !== lockPubOf(priv)) { // 요청 글은 한 번 만들어 두고 다시 쓴다(다시 서명하지 않는다)
      priv?.fill(0);
      const requestText = await d.makeRequest(r);
      priv = await d.keys.get(`lock:${r.txid}`);
      if (!priv) throw new Error(KEY_STORE_NOT_READY);
      o = { ...o, requestText, lockPub: lockPubOf(priv) };
    }
    const orderSecret = doorOrderSecret(priv);
    try {
      await orders.put({ ...o, door });
      const { grant } = await requestAndAwaitGrant({ sellerPub: door, txid: r.txid, lockPub: o.lockPub!, requestText: o.requestText!, orderSecret }, { relay: d.door.relay(), timeoutMs: waitMs ?? 10 * 60_000, ...d.door.timing, onState: tell });
      checkSongGrant({ product, txid: r.txid, grantText: grant, lockPriv: priv }); // 이 파일의 열쇠가 맞을 때만 보관한다
      await orders.patch(o.id, { grant });
      return grant;
    } catch (e) { throw e instanceof DeliverRefused ? new Error(DOOR_REFUSED_TEXT) : e; }
    finally { priv.fill(0); orderSecret.fill(0); }
  }
  return {
    paid, pay, productOf,
    /** 결제 전에 받아 둔 잠긴 파일(지문까지 맞을 때만). 없으면 null. */
    heldFile: (product: VerifiedProductLock): Promise<Uint8Array | null> => heldCipher(d.files.store, product),
    /** 결제 뒤 이 기기에 기록을 다 남기지 못한 결제인가(화면이 ORDER_NOT_SAVED_TEXT 를 보인다). */
    unsaved: (txid: string): boolean => unsaved.has(txid),
    /** 받은 열쇠 글(없으면 null). */
    grant: async (txid: string): Promise<string | null> => (await orders.byTxid(txid))?.grant ?? null,
    /** 열쇠 받기 — 같은 거래는 한 번만 돈다(받기 화면과 이어 받기가 겹쳐도 한 벌). 시간이 되면 던지고, 다음에 같은 주문으로 이어진다. */
    receive(r: Paid, onState?: (s: BuyerState) => void, /** 이 시간까지만 기다린다(이어 받기: 여럿을 돌아가며). */ waitMs?: number): Promise<string> {
      const old = running.get(r.txid);
      if (old) { if (onState) { old.hear.add(onState); if (old.last) onState(old.last); } return old.work; }
      const entry = { hear: new Set(onState ? [onState] : []), last: null as BuyerState | null, work: null as unknown as Promise<string> };
      running.set(r.txid, entry);
      entry.work = fetchGrant(r, s => { entry.last = s; for (const h of entry.hear) h(s); }, waitMs).finally(() => { running.delete(r.txid); });
      return entry.work;
    },
    /** 파일까지 보관함에 들어왔다 — 이어 받기 목록에서 뺀다. */
    done: async (txid: string): Promise<void> => {
      const o = await orders.byTxid(txid), v = o?.doc ? readSongProduct(o.doc, o.productId) : null, f = v && cipherFileOf(v);
      if (o) await orders.patch(o.id, { done: true });
      if (f && !(await orders.list()).some(x => !x.done && x.productId === o!.productId)) await d.files.store.drop(f.sha256).catch(() => {}); // 못 치워도 다음 정리 때 치운다
    },
    /** 결제하지 않고 남은 잠긴 파일 치우기(하루 지난 것만, 끝나지 않은 주문이 쓰는 것은 남긴다). */
    async tidy(): Promise<void> {
      const open = (await orders.list()).filter(o => !o.done).flatMap(o => { const v = o.doc ? readSongProduct(o.doc, o.productId) : null, f = v && cipherFileOf(v); return f ? [f.sha256] : []; });
      await tidyHeld(d.files.store, new Set(open), d.now());
    },
    /** 앱을 다시 열었을 때: 값을 냈는데 아직 다 받지 못한 주문의 영수증들. 보냈는지 모르는 주문은 체인에서 보일 때만 들어온다(여기서 다시 보내지 않는다). */
    async pending(): Promise<Receipt[]> {
      const out: Receipt[] = [];
      for (const o of await orders.list()) {
        if (o.done) continue;
        const s = await settle(o, false);
        if (typeof s === 'object') out.push(s);
      }
      return out;
    },
  };
}
export type DoorBuyer = ReturnType<typeof doorBuyer>;
