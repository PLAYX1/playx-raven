/*
 * 장터 상품(노래·책·파일) 사고 받기 — 흐름과 규칙(화면 없음 · node 시험과 가짜 코인 시험이 그대로 부른다). 2026-12-17.
 *
 * 규칙·계산·암호·문구는 전부 지갑 core 다(새 계산 없음):
 *   product-buy(구매 확인 값·보내기 전 문) · door-buyer(순서·이중 결제 막기·응답 유실) · product-receive(열람 요청·열쇠 확인·열기) · auto-deliver-nostr(창구와 주고받기).
 * 이 파일은 그 core 를 이 컴퓨터(Rust product_buy.rs)에 잇기만 한다. 거래는 Rust 가 서명 문서에서 **다시 계산해** 만들고 검사한다 — 여기서 출력·주소를 넘기지 않는다.
 *
 * 순서(바꾸지 말 것): 지금 판 확인 → 값·이용료 → 파일 점검 → Rust 준비(장부 수수료) → 사람이 누름 → 지금 판 다시 확인(core·Rust 각각)
 *   → **잠긴 파일 전체를 이 컴퓨터에 받아 sha256 확인**(core held-file 이 바이트를, Rust product_file_keep 이 디스크를 각각 · 없으면 서명·전송을 거절) → 지금 판 다시 → 주문 자리 적기 → 서명(전송 없음 · Rust 원장에 먼저 적힘) → 열람 개인키 보관 → 서명 기록(거래 번호·쓰는 동전)과 요청 글을 주문에 적고 다시 읽기 → 전송(Rust 가 디스크의 기록을 다시 확인).
 */
import type { DeliverRelay } from "../core/creator/auto-deliver-nostr";
import { doorBuyer, doorLive, doorOfDoc, DOOR_TEXT, NO_DOOR_TEXT, KEY_STORE_NOT_READY, PRODUCT_GONE_TEXT, PRODUCT_UNKNOWN_TEXT, type BuyerKeys, type BuyerState, type CurrentDoc, type DoorLive, type DoorPort, type PaymentOutcome } from "../core/creator/door-buyer";
import { ORDER_GONE, doorOrders, type DoorOrder, type DoorOrders } from "../core/creator/door-orders";
import { HoldError, cipherFileOf, fetchInParts, type FetchCipher, type HeldStore } from "../core/creator/held-file";
import { SALES_CLOSED_TEXT, SALES_SWITCH_ON, checkBeforeSend, paymentPlan, prepareBuy, receiptFor, requireProductFile, type PreparedBuy } from "../core/creator/product-buy";
import { checkSongFile, openProblem, openSong, readSongProduct, songDownloadWindow, songRequest } from "../core/creator/product-receive";
import { canonicalJson } from "../core/creator/bytes";
import { SELLER_STATUS_D, SELLER_STATUS_KIND, pickSellerStatus } from "../core/creator/seller-status";
import { newLockKeypair } from "../core/creator/lock";
import type { VerifiedProductLock } from "../core/creator/product-lock";
import { lockDownloadDays } from "../core/creator/product-lock-shape";
import type { NostrEvent } from "../core/talk/event";
import { embeddedFee, feeVerified } from "./song-sell-core";

export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
function doorReader(invoke: Invoke): Pick<DeliverRelay, "query"> {
  return {
    async query(filters) { const out = await Promise.all(filters.map(filter => invoke<NostrEvent[]>("product_door_query", { filter }))); return { events: out.flat() }; },
  };
}

/** 오래된 신호로 막기까지의 여유. 신호는 5분마다 새로 나오고 30분 뒤 사라진다 — 두세 번 놓치거나 이 컴퓨터 시계가 조금 틀려도 살 수 있어야 한다. */
const GONE_SEC = 25 * 60;
/** 판매자 컴퓨터가 꺼진 것이 **확실한가** — 끄면서 남긴 신호이거나, 다섯 번 이어서 소식이 없다. 신호가 없으면 모르는 것이다. */
async function surelyOff(door: string, relay: Pick<DeliverRelay, "query">, nowSec: number): Promise<boolean> {
  try {
    const { events } = await relay.query([{ kinds: [SELLER_STATUS_KIND], authors: [door], "#d": [SELLER_STATUS_D], limit: 5 }]);
    const s = pickSellerStatus(events.filter(e => e?.pubkey === door), nowSec).get(door);
    return !!s && (s.state === "closed" || nowSec - s.at > GONE_SEC);
  } catch { return false; }
}

// 장터 안내 전용. 구매 확인은 항상 새 신호를 읽는다.
export async function deliveryHint(invoke: Invoke, door: string) {
  const state = await doorLive(door, doorReader(invoke));
  return { state, text: state === "on" ? "결제가 확인되면 바로 받아요" : state === "off" ? "지금은 판매자 컴퓨터가 꺼져 있어요. 켜지면 살 수 있어요" : state === "manual" ? DOOR_TEXT[state] : "사면 파일을 이 앱에서 받아요" };
}

const hexOf = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], b => parseInt(b, 16));
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const random = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));

export const SAY = {
  sync: "지갑이 아직 최근 거래까지 다 받지 못했어요. 다 받은 뒤에 살 수 있어요. 돈은 나가지 않았어요.",
  fee: "이용료 규칙을 확인하지 못해서 결제하지 않았어요. 돈은 나가지 않았어요.",
  own: "내 상품이에요.",
  refused: "노드가 이 결제를 받지 않았어요. RVN은 나가지 않았어요.",
  moved: "값이나 네트워크 수수료가 바뀌었어요. 새 금액을 확인하고 다시 눌러 주세요. 돈은 나가지 않았어요.",
} as const;

/** 주문 하나의 구매 확인 값. net·total 은 Rust 가 만든 거래에서 온 것(atoms). */
export type Quote = {
  productId: string; title: string; kind: "music" | "book" | "digital"; seller: string; door: string;
  priceAtoms: string; feeAtoms: string; netAtoms: string; totalAtoms: string; /** 내 지갑 잔액(못 읽으면 null). */ balanceAtoms: string | null; days: number | null; bytes: number; ext: string; live: SendHow;
  /** 안에서만 쓴다. */ prepared: PreparedBuy; ticket: { buyerKeyHash: string; nonce: string }; rustId: string; orderHash: string;
};
/** 결제하면 어떻게 받나 — 판정과 문구 모두 core(`doorLive` · `DOOR_TEXT`). 안내일 뿐이고 결제 판단에는 쓰지 않는다. */
export type SendHow = DoorLive;
export class BuyError extends Error { constructor(readonly code: "sync" | "fee" | "file" | "door" | "own" | "moved" | "closed" | "gone" | "refused" | "unknown", message: string) { super(message); this.name = "BuyError"; } }
/** 이미 값을 낸 상품. */
export type Bought = { orderId: string; productId: string; txid: string; title: string; at: number; done: boolean; hasKey: boolean; /** 보냈는지(또는 노드가 아직 아는지) 확인하지 못했다. */ unsure?: boolean; totalAtoms?: string; /** 결제는 됐는데 기록을 다 남기지 못했다. */ unsaved?: boolean; /** 이 컴퓨터의 결제 원장에 이 주문이 없다 — 지갑 거래 내역에서 사람이 확인한다. */ lost?: boolean; /** 판매자 쪽이 파일을 내주지 않겠다고 한 이유 코드. */ refused?: string };

type LedgerRow = { id: string; productId: string; txid: string; state: "sent" | "unsure" | "dead"; at: number; done: boolean; title?: string; totalAtoms?: string; inputs?: string[]; /** 원장에는 없고 주문 기록에만 있다. */ lost?: boolean };
export type BuyerOptions = { now?: () => number; timing?: DoorPort["timing"]; /** 시험 전용 — 이용료 일정 */ fee?: typeof embeddedFee };

export function productBuyer(invoke: Invoke, o: BuyerOptions = {}) {
  const now = o.now ?? (() => Date.now());
  const ledger = new Map<string, LedgerRow>();
  const refresh = async () => { const l = await invoke<LedgerRow[]>("product_buy_ledger"); ledger.clear(); for (const r of Array.isArray(l) ? l : []) ledger.set(r.id, r); };
  const outcome = (r: LedgerRow | undefined): PaymentOutcome => (!r ? { state: "none" } : r.state === "dead" ? { state: "dead" } : { state: r.state, txid: r.txid, inputs: r.inputs ?? [] });
  // 주문 기록: 읽기는 core 그대로, 쓰기는 **한 건씩** Rust 에 맡긴다(원장과 같은 잠금 · 통째로 덮어쓰지 않음 · 결제한 주문은 몇 건이든 남는다).
  const orders: DoorOrders = (() => {
    const base = doorOrders({ read: () => invoke<string | null>("product_orders_read"), write: async () => { throw new Error(KEY_STORE_NOT_READY); } });
    const find = async (id: string) => (await base.list()).find(x => x.id === id);
    const plain = (x: unknown) => JSON.parse(JSON.stringify(x)) as unknown;
    /** 디스크에서 다시 읽어 방금 준 칸이 그대로 있나. */
    const stayed = async (o: DoorOrder) => {
      const k = await find(o.id) as Record<string, unknown> | undefined, want = plain(o) as Record<string, unknown>;
      if (!k || Object.keys(want).some(x => want[x] !== null && canonicalJson(k[x] as never) !== canonicalJson(want[x] as never))) throw new Error(KEY_STORE_NOT_READY);
    };
    /** create = 없던 주문도 적나. 고치는 쓰기는 그 줄이 아직 있을 때만(Rust 가 같은 잠금 안에서 다시 본다 · 없으면 ORDER_GONE). */
    const write = async (o: DoorOrder, create: boolean) => { await invoke("product_order_put", { order: plain(o), create }); await stayed(o); };
    return {
      ...base, put: o => write(o, true),
      claim: async o => { const free = await invoke<boolean>("product_order_claim", { order: plain(o) }); if (free) await stayed(o); return free; },
      patch: async (id, p) => { const x = await find(id); if (!x) throw new Error(ORDER_GONE); await write({ ...x, ...p }, false); },
      // 서명한 거래: 그 주문이 아직 있고 · 이 실행이 적은 것이고 · 처음일 때만. 번호와 쓰는 돈은 Rust 가 원장과도 맞춰 본다.
      sign: async (id, by, signed) => { await invoke("product_order_sign", { id, by, signed }); const x = await find(id); if (x?.by !== by || x.signed?.txid !== signed.txid) throw new Error(KEY_STORE_NOT_READY); },
      drop: async seen => { await invoke("product_order_drop", { id: seen.id, txid: seen.txid, signed: seen.signed?.txid ?? null }); },
    };
  })();
  // 잠긴 파일: 디스크에는 Rust 가 두고(product_file_keep), core 가 다시 맞춰 볼 바이트는 결제하는 동안만 메모리에 든다.
  let held: { sha256: string; bytes: Uint8Array } | null = null, keepProblem: Error | null = null;
  const files: { store: HeldStore; fetch: FetchCipher } = {
    store: { put: async (sha256, bytes) => { held = { sha256, bytes }; }, get: async sha => (held?.sha256 === sha ? held.bytes : null), list: async () => [], drop: async () => { held = null; } },
    async fetch(product, onProgress, signal) {
      const f = cipherFileOf(product)!, productId = product.productId;
      try { await invoke("product_file_keep", { productId }); } catch (e) { keepProblem = e instanceof Error ? e : new Error(String(e)); throw e; }
      return fetchInParts(async (offset, length) => unb64(await invoke<string>("product_file_held", { productId, offset, length })), f.size, { onProgress, signal, part: 4 * 1024 * 1024 });
    },
  };
  // 열람 개인키는 이미 있는 열쇠 자리(lock_secret_put/get · 덮어쓰지 않음)의 `b.<거래 번호>`. 그 밖의 이름 = 「지금 쓸 수 있나」 확인.
  const keys: BuyerKeys = (() => {
    let probe: Uint8Array | null = null;
    const nameOf = (n: string) => (/^lock:[a-f0-9]{64}$/.test(n) ? `b.${n.slice(5)}` : null);
    return {
      async put(name, key) { const n = nameOf(name); if (n) await invoke("lock_secret_put", { name: n, hex: hexOf(key) }); else { if (!await invoke<boolean>("product_key_probe")) throw new Error("probe"); probe = Uint8Array.from(key); } },
      async get(name) { const n = nameOf(name); if (!n) return probe; const h = (await invoke<{ hex?: string | null }>("lock_secret_get", { name: n }))?.hex; return h ? unhex(h) : null; },
    };
  })();
  const relay: DeliverRelay = {
    ...doorReader(invoke),
    async publish(event) { const n = await invoke<number>("product_door_publish", { event }); return [{ relay: "", ok: n > 0, message: "" }]; },
  };
  /** 사이트의 지금 판 — 서명·상품 번호까지 맞을 때만 ok. */
  async function currentProduct(productId: string): Promise<CurrentDoc> {
    const r = await invoke<{ status?: number; doc?: unknown }>("product_announce_doc", { productId }).catch(() => null);
    if (Number(r?.status) === 404) return { state: "gone" };
    return Number(r?.status) === 200 && readSongProduct(r!.doc, productId) ? { state: "ok", doc: r!.doc, order: 0 } : { state: "unknown" };
  }
  const songProduct = async (productId: string): Promise<unknown> => {
    const kept = await invoke<unknown>("product_buy_kept_doc", { productId }).catch(() => null);
    if (kept) return kept;
    const c = await currentProduct(productId);
    return c.state === "ok" ? c.doc : null;
  };
  const receipts = async () => (await orders.list()).filter(x => x.txid).map(x => ({ ...x.receipt, txid: x.txid! }));
  const buyer = doorBuyer({
    door: { orders, relay: () => relay, ...(o.timing ? { timing: o.timing } : {}) }, keys, now, files, wallet: "desk",
    commerce: {
      reportsSigned: true, refreshPayments: refresh,
      // 바깥 장부는 묻지 않는다(order-trace 의 traceOrder 를 붙이지 않음). 이 컴퓨터의 기록으로만: 서명 기록을 꼭 남기는 판(tracked)이 적은 주문에 서명 기록이 없으면
      // 거래를 만든 적이 없다(Rust 는 서명 기록이 적힌 주문만 내보낸다). 그 밖에는 모두 「모른다」 — 원장이 사라진 주문은 사람이 지갑 거래 내역에서 확인한다.
      traceOrder: async a => { const x = (await orders.list()).find(y => y.id === a.orderHash); return x?.tracked && !x.signed && !x.txid && !x.requestText ? { state: "absent" } : { state: "unknown" }; },
      paymentOf: id => outcome(ledger.get(id)), resendPayment: async id => { const r = await invoke<LedgerRow>("product_buy_resend", { orderHash: id }); ledger.set(r.id, r); return outcome(r); } },
    songs: { songProduct, currentProduct, confirmations: txid => invoke<number>("product_buy_confirmations", { txid }) },
    receipts, saveReceipt: async () => { /* 주문 기록이 곧 영수증이다 */ },
    // 열람 요청은 보내기 전에 이미 만들어 적어 둔다. 없다면 이 컴퓨터에서 산 것이 아니다.
    makeRequest: async () => { throw new Error("이 컴퓨터에는 이 구매의 기록이 없어요. 산 기기에서 받아 주세요."); },
  });
  const fetchRange = (productId: string) => async (url: string, range: { start: number; end: number } | null) => {
    const r = await invoke<{ status: number; total: number | null; data: string }>("product_file_probe", { productId, url, start: range?.start ?? null, end: range?.end ?? null });
    return { status: Number(r.status), bytes: unb64(r.data), totalSize: typeof r.total === "number" ? r.total : null };
  };

  /** 이 상품 값을 이미 냈나(노드에 다시 물어본 뒤). unsure = 보냈는지 모름. */
  async function status(productId: string): Promise<{ state: "none" } | { state: "unsure"; item: Bought | null } | { state: "bought"; item: Bought }> {
    await refresh();
    const r = await buyer.paid(productId);
    if (r) return { state: "bought", item: await itemOf((await orders.byTxid(r.txid))!) };
    const order = await orders.forProduct(productId);
    if (order && unsureOf(order)) return { state: "unsure", item: await itemOf(order) };
    // 주문 글을 잃었어도 원장이 안다(상품명·총액·거래 번호는 원장에도 있다).
    const lost = [...ledger.values()].find(x => x.productId === productId && x.state !== "dead");
    return lost ? { state: "unsure", item: { orderId: lost.id, productId, txid: lost.txid, title: lost.title ?? "", at: lost.at, done: false, hasKey: false, unsure: true, ...(lost.lost ? { lost: true } : {}), totalAtoms: lost.totalAtoms } } : { state: "none" };
  }
  /** 보냈는지 모르는 주문 — 노드가 모르거나(unsure), 원장에 줄이 없는데 서명까지 간 주문. */
  const unsureOf = (x: DoorOrder): boolean => { const s = outcome(ledger.get(x.id)).state; return s === "unsure" || (s === "none" && !x.txid && !!(x.signed || x.requestText || !x.tracked)); };
  const itemOf = async (x: DoorOrder): Promise<Bought> => {
    const l = ledger.get(x.id), txid = x.txid ?? l?.txid ?? x.signed?.txid ?? "";
    return { orderId: x.id, productId: x.productId, txid, title: x.title, at: x.at, done: !!x.done, hasKey: !!x.grant, ...(unsureOf(x) ? { unsure: true } : {}), ...(!l || l.lost ? { lost: true } : {}), ...(x.refused ? { refused: x.refused.code } : {}), ...(l?.totalAtoms ? { totalAtoms: l.totalAtoms } : {}), ...(txid && buyer.unsaved(txid) ? { unsaved: true } : {}) };
  };

  /** 결제 전 확인 한 번. 무엇 하나라도 확인되지 않으면 던진다(돈은 움직이지 않는다). */
  async function quote(productId: string): Promise<Quote> {
    if (!SALES_SWITCH_ON) throw new BuyError("closed", SALES_CLOSED_TEXT);
    const cur = await currentProduct(productId);
    if (cur.state === "gone") throw new BuyError("gone", PRODUCT_GONE_TEXT);
    const v = cur.state === "ok" ? readSongProduct(cur.doc, productId) : null;
    if (cur.state !== "ok" || !v) throw new BuyError("unknown", PRODUCT_UNKNOWN_TEXT);
    const door = doorOfDoc(v.doc);
    if (!door) throw new BuyError("door", NO_DOOR_TEXT);
    const tip = await invoke<{ height?: number | null }>("market_chain_tip");
    const height = Number(tip?.height);
    if (!Number.isSafeInteger(height) || height < 1) throw new BuyError("sync", SAY.sync);
    const fee = (o.fee ?? embeddedFee)(height + 1);
    if (!feeVerified(fee)) throw new BuyError("fee", SAY.fee);
    const prepared = prepareBuy(cur.doc, { fee, height: height + 1, expectedId: productId });
    const ticket = { buyerKeyHash: hexOf(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", random(32)))), nonce: hexOf(random(16)) };
    const plan = paymentPlan(prepared, ticket);
    requireProductFile(prepared.v.doc);
    checkBeforeSend(prepared.v, plan);
    // 파일이 그 자리에 있는지(서명된 주소만 · 크기·해시). Rust 가 방금 확인한 문서의 주소만 부른다.
    const [file, live] = await Promise.all([checkSongFile(cur.doc, productId, fetchRange(productId)), doorLive(door, relay, Math.floor(now() / 1000))]);
    if (file.state !== "ok") throw new BuyError("file", FILE_SAY);   // 거래는 아직 만들지도 않았다
    // 12-22 꺼진 것이 확실하면 돈부터 받지 않는다. 신호가 잠깐 늦은 것·모름·직접 보냄은 안내만.
    if (live === "off" && await surelyOff(door, relay, Math.floor(now() / 1000))) throw new BuyError("door", OFF_SAY);
    const p = await invoke<{ id: string; orderHash: string; priceAtoms: string; feeAtoms: string; networkFeeAtoms: string; totalAtoms: string; balanceAtoms?: string | null }>("product_buy_prepare", { productId, order: plan.order });
    const sum = BigInt(prepared.split.totalAtoms) + BigInt(p.networkFeeAtoms);
    if (p.orderHash !== plan.orderHash || p.priceAtoms !== prepared.split.totalAtoms || p.feeAtoms !== prepared.split.feeAtoms || String(sum) !== p.totalAtoms) { await invoke("product_buy_cancel"); throw new BuyError("moved", SAY.moved); }
    const f = v.holder.lock.files[0];
    return { productId, title: v.doc.title, kind: v.doc.kind as Quote["kind"], seller: v.doc.seller, door, priceAtoms: p.priceAtoms, feeAtoms: p.feeAtoms, netAtoms: p.networkFeeAtoms, totalAtoms: p.totalAtoms, balanceAtoms: p.balanceAtoms ?? null,
      days: lockDownloadDays(v.holder.lock), bytes: f.plainSize, ext: extOfPath(f.path), live, prepared, ticket, rustId: p.id, orderHash: p.orderHash };
  }

  /** 사람이 「N RVN 보내고 구매」를 누른 뒤에만 부른다. 같은 상품을 두 번 사지 않는 것은 core doorBuyer.pay 와 Rust 원장이 각각 지킨다. */
  async function pay(q: Quote, onStep?: (s: "file" | "send") => void): Promise<Bought> {
    keepProblem = null;   // 원장은 core 가 시작할 때 다시 읽는다(못 읽으면 거기서 멈춘다)
    try {
    const r = await buyer.pay(q.prepared, async (beforeSend, onSigned, beforeSign) => {
      const plan = paymentPlan(q.prepared, q.ticket), kp = newLockKeypair(), at = Math.floor(now() / 1000);
      try {
        // 주문 자리를 먼저 잡고(다른 창과 겹치지 않게) → 아직 내 차례인지 다시 보고 → 서명 → 열람 개인키 보관 → 서명 기록 → 요청 글 → 보내기.
        await beforeSend(plan.orderHash); await beforeSign();
        const s = await invoke<{ orderHash: string; txid: string; sig: string; inputs: string[] }>("product_buy_sign", { id: q.rustId, totalAtoms: q.totalAtoms, lockPub: kp.pub, at, passphrase: null });
        if (s.orderHash !== plan.orderHash) throw new BuyError("moved", SAY.moved);
        const { text } = await songRequest({ productId: q.productId, txid: s.txid, order: plan.order, nowSec: at, keypair: kp, sign: async () => s.sig });
        await keys.put(`lock:${s.txid}`, kp.priv);
        const back = await keys.get(`lock:${s.txid}`), ok = !!back && same(back, kp.priv); back?.fill(0);
        if (!ok) throw new Error(KEY_STORE_NOT_READY);
        await onSigned({ txid: s.txid, inputs: s.inputs });
        await orders.patch(plan.orderHash, { requestText: text, lockPub: kp.pub });
        const kept = (await orders.list()).find(x => x.id === plan.orderHash);
        if (kept?.requestText !== text || kept.lockPub !== kp.pub) throw new Error(KEY_STORE_NOT_READY);
        const sent = await invoke<LedgerRow>("product_buy_send", { orderHash: plan.orderHash });
        if (sent.state === "dead") throw new BuyError("refused", SAY.refused);   // 노드가 받지 않았다(같은 동전을 다른 결제가 먼저 씀 등)
        if (sent.state !== "sent") throw new Error("unsure");
        const t = now();
        return receiptFor(q.prepared, { orderHash: plan.orderHash, txid: sent.txid, paidAt: t, now: t, rate: null });
      } finally { kp.priv.fill(0); await refresh().catch(() => {}); }
    }, s => onStep?.(s.step === "sending" ? "send" : "file"));
    const x = await orders.byTxid(r.txid) ?? (await orders.list()).find(y => y.id === r.id);
    return x ? await itemOf({ ...x, txid: r.txid }) : { orderId: r.id, productId: q.productId, txid: r.txid, title: q.title, at: now(), done: false, hasKey: false, unsaved: true };
    } catch (e) { throw e instanceof HoldError && keepProblem ? keepProblem : e; } finally { held = null; }
  }

  /** 이 구매의 상품 — 주문에 적어 둔 결제 당시 문서가 먼저(판매자가 내리거나 고쳐도 같다). */
  const product = async (b: Pick<Bought, "productId" | "txid">): Promise<VerifiedProductLock> => {
    const v = await buyer.productOf(b);
    if (!v) throw new Error("상품 정보를 읽지 못했어요. 조금 뒤 다시 해 주세요.");
    return v;
  };
  /** 열쇠까지 받기(이미 받았으면 바로). 같은 주문은 한 번만 돈다. */
  const receive = (b: Bought, onState?: (s: BuyerState) => void, /** 거절된 뒤 사람이 「다시 요청하기」를 눌렀다. */ again = false) => buyer.receive({ id: b.orderId, productId: b.productId, txid: b.txid, productName: b.title }, onState, undefined, again);
  /** 잠긴 파일을 받아 풀고 원본과 같은지 확인한 바이트. 쓰고 나면 부르는 쪽이 지운다. */
  async function open(b: Bought): Promise<{ bytes: Uint8Array; path: string; kind: string }> {
    const v = await product(b), grantText = await receive(b);
    await invoke("product_file_get", { orderHash: b.orderId });
    const lockPriv = await keys.get(`lock:${b.txid}`);
    if (!lockPriv) throw new Error("이 컴퓨터에는 이 구매의 기록이 없어요. 산 기기에서 받아 주세요.");
    let bytes: Uint8Array;
    try {
      bytes = await openSong({ product: v, txid: b.txid, grantText, lockPriv, read: async (offset, length) => unb64(await invoke<string>("product_file_read", { orderHash: b.orderId, offset, length })) });
    } catch (e) { throw new Error(openProblem(e)); } finally { lockPriv.fill(0); }
    await buyer.done(b.txid); await invoke("product_buy_done", { orderHash: b.orderId }).catch(() => {});
    return { bytes, path: v.holder.lock.files[0].path, kind: v.doc.kind };
  }
  return {
    status, quote, pay, receive, open, product,
    /** 판매자 쪽이 내주지 않겠다고 한 이유 코드(없으면 null). */ refusal: async (b: Pick<Bought, "txid">) => (await buyer.refusal(b.txid))?.code ?? null,
    cancel: () => invoke("product_buy_cancel").catch(() => {}),
    /** 보냈는지 모르는 결제: 사람이 눌렀을 때만 같은 거래를 다시 보낸다. */
    async retry(productId: string): Promise<Bought | null> {
      await refresh();
      const x = await orders.forProduct(productId);
      if (x && outcome(ledger.get(x.id)).state === "unsure") ledger.set(x.id, await invoke<LedgerRow>("product_buy_resend", { orderHash: x.id }));
      const s = await status(productId);
      return s.state === "bought" ? s.item : null;
    },
    /** 이 컴퓨터에서 산 것 전부(새것이 위). */
    async list(): Promise<Bought[]> {
      await refresh();
      await buyer.pending();                                          // 보냈는지 모르던 주문이 체인에서 보이면 거래 번호가 채워진다
      const out: Bought[] = [];
      for (const x of await orders.list()) { if (unsureOf(x) || (x.txid && outcome(ledger.get(x.id)).state !== "dead")) out.push(await itemOf(x)); }
      return out.sort((a, b) => b.at - a.at);
    },
    /** 앱을 다시 켰을 때: 값을 냈는데 아직 열쇠를 못 받은 주문을 이어 받는다(새 결제 없음). 산 것이 없으면 아무것도 부르지 않는다. */
    async resume(): Promise<number> {
      if (!(await orders.list()).some(x => !x.done && !x.grant)) return 0;
      await refresh();
      const wait = await buyer.pending();
      for (const r of wait) if (!await buyer.refusal(r.txid)) void buyer.receive(r).catch(() => { /* 다음에 켤 때 · 「다시 확인」 을 누를 때 이어진다 */ });
      return wait.length;
    },
    async window(b: Bought) { return songDownloadWindow((await product(b)).doc, b.productId, b.at, now()); },
  };
}
export type ProductBuyer = ReturnType<typeof productBuyer>;
export const OFF_SAY = "지금은 판매자 컴퓨터가 꺼져 있어서 결제를 막았어요. 판매자가 켜지면 살 수 있어요. 돈은 나가지 않았어요.";
export const FILE_SAY = "지금은 파일을 받을 수 없어서 결제를 막았어요. 판매자 컴퓨터가 꺼져 있을 수 있어요. 돈은 나가지 않았어요.";
const extOfPath = (p: string) => (/\.([a-z0-9]{1,5})$/i.exec(p)?.[1] ?? "").toUpperCase();
