/* 결제 QR 기억(이 컴퓨터에만 · 비밀 없음) — src/pay-qr.ts 와 src/btc-wallet.ts 가 같이 읽는다.
 *  · current: 판매자의 지금 QR · earlier: 「새 결제 QR」 전에 아직 못 받은 QR(계속 지켜본다, 최대 5개)
 *  · btc[계정]: BTC 계정(xpub)별로 결제 QR 에 쓴 받기 주소와 그 QR 의 만료·받음 — 지갑 「받기」 주소와 겹치지 않게,
 *    만료되고 끝내 못 받은 주소는 오래된 것부터 다시 쓴다(gap 20 을 다 쓰지 않게).
 *  · settled: 앞 QR 로 정산한 거래(다시 세지 않는다) · ratio: 지난 RVN:BTC 비율 · paid: 손님이 낸 결제(ref).
 * 쓰기는 늘 저장소에서 새로 읽어 고친 뒤 바로 쓴다(mutate) — 두 화면·두 창이 서로 덮어쓰지 않게.
 */
import { checkPayRequest, type PayRequest } from "../core/market/btc-pay";
import type { BtcNet } from "../core/btc/rules";

export type MadeQr = { request: PayRequest; qr: string; madeAt: number; baseBtc: string[]; baseRvn: string[] | null; got?: { btc?: string; rvn?: string } };
export type PaidRef = { via: "btc" | "rvn"; at: number; txid?: string };
export type QrAddr = { address: string; exp: number; got: boolean };
export type Store = { v: 2; current?: MadeQr; earlier: MadeQr[]; btc: Record<string, QrAddr[]>; settled: string[]; ratio?: number; paid: Record<string, PaidRef> };
export const PAYQR_KEY = "rv-payqr-v1";
const TXID = /^[a-f0-9]{64}$/;
const list = (x: unknown, max: number, ok: (s: string) => boolean): string[] => Array.isArray(x) ? x.filter((s): s is string => typeof s === "string" && ok(s)).slice(-max) : [];
/** BTC 계정 열쇠(공개 xpub 끝 16자 — 계정마다 다르다). */
export const acctKey = (xpub: string) => xpub.slice(-16);

function made(c: any, net: BtcNet): MadeQr | undefined {
  try {
    if (!c) return undefined;
    return {
      request: checkPayRequest(c.request, net), qr: String(c.qr).slice(0, 3000), madeAt: Number(c.madeAt) || 0,
      baseBtc: list(c.baseBtc, 500, (s) => TXID.test(s)), baseRvn: c.baseRvn === null ? null : list(c.baseRvn, 2000, (s) => TXID.test(s)),
      got: c.got && typeof c.got === "object" ? { ...(TXID.test(c.got.btc) ? { btc: c.got.btc } : {}), ...(TXID.test(c.got.rvn) ? { rvn: c.got.rvn } : {}) } : undefined,
    };
  } catch { return undefined; }
}
export function decodeStore(raw: string | null, net: BtcNet = "main"): Store {
  const empty: Store = { v: 2, earlier: [], btc: {}, settled: [], paid: {} };
  if (!raw) return empty;
  try {
    const v = JSON.parse(raw);
    if (!v || (v.v !== 1 && v.v !== 2)) return empty;
    const paid: Record<string, PaidRef> = {};
    for (const [ref, p] of Object.entries((v.paid ?? {}) as Record<string, any>).slice(-300)) {
      if (/^[a-f0-9]{16}$/.test(ref) && p && (p.via === "btc" || p.via === "rvn")) paid[ref] = { via: p.via, at: Number(p.at) || 0, ...(TXID.test(p.txid) ? { txid: p.txid } : {}) };
    }
    const btc: Record<string, QrAddr[]> = {};
    for (const [k, l] of Object.entries((v.btc ?? {}) as Record<string, any>).slice(0, 10)) {
      if (!/^[1-9A-HJ-NP-Za-km-z]{16}$/.test(k) || !Array.isArray(l)) continue;
      btc[k] = l.filter((a: any) => a && typeof a.address === "string" && a.address.length <= 90).slice(-200).map((a: any) => ({ address: a.address, exp: Number(a.exp) || 0, got: a.got === true }));
    }
    return {
      v: 2, current: made(v.current, net), earlier: (Array.isArray(v.earlier) ? v.earlier : []).map((c: any) => made(c, net)).filter((c: MadeQr | undefined): c is MadeQr => !!c).slice(-5),
      btc, settled: list(v.settled, 500, (s) => TXID.test(s)), ...(Number(v.ratio) > 0 ? { ratio: Number(v.ratio) } : {}), paid,
    };
  } catch { return { v: 2, earlier: [], btc: {}, settled: [], paid: {} }; }
}
export function readStore(net: BtcNet = "main"): Store {
  let raw: string | null = null;
  try { raw = localStorage.getItem(PAYQR_KEY); } catch { /* 없음 */ }
  return decodeStore(raw, net);
}
/** 새로 읽고 → 고치고 → 바로 쓴다(한 번에 하나). 고친 값을 돌려준다. */
export function mutateStore(change: (s: Store) => Store, net: BtcNet = "main"): Store {
  const next = change(readStore(net));
  try { localStorage.setItem(PAYQR_KEY, JSON.stringify(next)); } catch { /* 못 남겨도 화면은 돈다 */ }
  return next;
}
/** 이 BTC 계정에서 지금 결제 QR 이 쥐고 있는 주소(만료 전이거나 받은 것 · 못 받고 지켜보는 것) — 지갑 「받기」가 피한다. */
export function heldQrAddresses(xpub: string, now: number, s: Store = readStore()): Set<string> {
  const watching = new Set([s.current, ...s.earlier].filter((c): c is MadeQr => !!c && !c.got?.btc && !!c.request.btc).map((c) => c.request.btc!.payTo));
  return new Set((s.btc[acctKey(xpub)] ?? []).filter((a) => a.got || a.exp > now || watching.has(a.address)).map((a) => a.address));
}
/** 지갑 「받기」가 보일 자리 — 저장한 자리와 다음 빈 자리 중 큰 것에서, 결제 QR 주소는 건너뛴다(src/btc-wallet.ts 와 같은 식). */
export function walletReceiveIndex(xpub: string, nextReceive: number, addressAt: (i: number) => string, now: number, s: Store = readStore()): number {
  let stored = 0;
  try { stored = Number(localStorage.getItem(`rv-btc-recv:${xpub.slice(-12)}`) ?? 0) || 0; } catch { /* 없음 */ }
  const held = heldQrAddresses(xpub, now, s);
  let i = Math.max(stored, nextReceive);
  const top = Math.max(stored, nextReceive + 19);
  while (held.has(addressAt(i)) && i < top) i++;
  return i;
}
/**
 * 결제 QR 에 쓸 새 BTC 받기 주소. 받은 적 없는 첫 자리부터 20개(gap) 안에서, 지갑 「받기」 주소·쥐고 있는 QR 주소가 아닌 것.
 * 없으면 만료되고 끝내 못 받은 QR 주소를 오래된 것부터 다시 쓴다(아직 받은 적 없는 자리일 때만). 그래도 없으면 null.
 */
export function pickQrAddress(p: { xpub: string; nextReceive: number; addressAt: (i: number) => string; now: number; gap: number }, s: Store = readStore()): string | null {
  const wallet = p.addressAt(walletReceiveIndex(p.xpub, p.nextReceive, p.addressAt, p.now, s));
  const all = s.btc[acctKey(p.xpub)] ?? [];
  const ever = new Set(all.map((a) => a.address));
  const held = heldQrAddresses(p.xpub, p.now, s);
  const window: string[] = [];
  for (let i = p.nextReceive; i < p.nextReceive + p.gap; i++) window.push(p.addressAt(i));
  const fresh = window.find((a) => a !== wallet && !ever.has(a));
  if (fresh) return fresh;
  const inWindow = new Set(window);
  const again = all.filter((a) => !a.got && !held.has(a.address) && inWindow.has(a.address) && a.address !== wallet).sort((x, y) => x.exp - y.exp)[0];
  return again?.address ?? null;
}
