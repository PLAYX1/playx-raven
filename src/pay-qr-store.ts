/* 결제 QR 기억(이 컴퓨터에만 · 비밀 없음) — src/pay-qr.ts 와 src/btc-wallet.ts 가 같이 읽는다.
 *  · current: 판매자의 지금 QR · earlier: 「새 결제 QR」 전에 아직 못 받은 QR(계속 지켜본다, 최대 5개)
 *  · btc[계정]: BTC 계정(xpub)별로 결제 QR 에 쓴 받기 주소와 그 QR 의 만료·받음 — 지갑 「받기」 주소와 겹치지 않게,
 *    만료되고 끝내 못 받은 주소는 오래된 것부터 다시 쓴다(gap 20 을 다 쓰지 않게).
 *  · settled: 앞 QR 로 정산한 거래(다시 세지 않는다) · ratio: 지난 RVN:BTC 비율 · paid: 손님이 낸 결제(ref).
 * 쓰기는 늘 저장소에서 새로 읽어 고친 뒤 바로 쓴다(mutate) — 두 화면·두 창이 서로 덮어쓰지 않게.
 */
import { checkPayRequest, type PayRequest } from "../core/market/btc-pay";
import type { BtcNet } from "../core/btc/rules";

export type MadeQr = { request: PayRequest; qr: string; madeAt: number; baseBtc: string[]; baseRvn: string[] | null; acct?: string; got?: { btc?: string; rvn?: string; feeMissing?: boolean } };
/** unsure = 보냈는지 모른다(전달 확인 필요) — 잠금은 그대로 두고 확인으로만 푼다. */
export type PaidRef = { via: "btc" | "rvn"; at: number; txid?: string; unsure?: boolean };
export type QrAddr = { address: string; exp: number; got: boolean };
/** spent = 방금 BTC 결제·보내기에 쓴 조각(txid:vout) — 장부가 아직 모를 수 있어 2시간 동안 다시 고르지 않는다. */
export type Store = { v: 2; current?: MadeQr; earlier: MadeQr[]; btc: Record<string, QrAddr[]>; settled: string[]; ratio?: number; paid: Record<string, PaidRef>; spent: { o: string; at: number; ref?: string; reuse?: boolean }[] };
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
      ...(typeof c.acct === "string" && /^[1-9A-HJ-NP-Za-km-z]{16}$/.test(c.acct) ? { acct: c.acct } : {}),
      got: c.got && typeof c.got === "object" ? { ...(TXID.test(c.got.btc) ? { btc: c.got.btc } : {}), ...(TXID.test(c.got.rvn) ? { rvn: c.got.rvn } : {}), ...(c.got.feeMissing === true ? { feeMissing: true } : {}) } : undefined,
    };
  } catch { return undefined; }
}
export function decodeStore(raw: string | null, net: BtcNet = "main"): Store {
  const empty: Store = { v: 2, earlier: [], btc: {}, settled: [], paid: {}, spent: [] };
  if (!raw) return empty;
  try {
    const v = JSON.parse(raw);
    if (!v || (v.v !== 1 && v.v !== 2)) return empty;
    const paid: Record<string, PaidRef> = {};
    for (const [ref, p] of Object.entries((v.paid ?? {}) as Record<string, any>).slice(-300)) {
      if (/^[a-f0-9]{16}$/.test(ref) && p && (p.via === "btc" || p.via === "rvn")) paid[ref] = { via: p.via, at: Number(p.at) || 0, ...(TXID.test(p.txid) ? { txid: p.txid } : {}), ...(p.unsure === true ? { unsure: true } : {}) };
    }
    const btc: Record<string, QrAddr[]> = {};
    for (const [k, l] of Object.entries((v.btc ?? {}) as Record<string, any>).slice(0, 10)) {
      if (!/^[1-9A-HJ-NP-Za-km-z]{16}$/.test(k) || !Array.isArray(l)) continue;
      btc[k] = l.filter((a: any) => a && typeof a.address === "string" && a.address.length <= 90).slice(-200).map((a: any) => ({ address: a.address, exp: Number(a.exp) || 0, got: a.got === true }));
    }
    return {
      v: 2, current: made(v.current, net), earlier: (Array.isArray(v.earlier) ? v.earlier : []).map((c: any) => made(c, net)).filter((c: MadeQr | undefined): c is MadeQr => !!c).slice(-5),
      btc, settled: list(v.settled, 500, (s) => TXID.test(s)), ...(Number(v.ratio) > 0 ? { ratio: Number(v.ratio) } : {}), paid,
      spent: (Array.isArray(v.spent) ? v.spent : []).filter((x: any) => x && typeof x.o === "string" && /^[a-f0-9]{64}:\d{1,5}$/.test(x.o)).slice(-200).map((x: any) => ({ o: x.o, at: Number(x.at) || 0, ...(typeof x.ref === "string" && /^[a-f0-9]{16}$/.test(x.ref) ? { ref: x.ref } : {}), ...(x.reuse === true ? { reuse: true } : {}) })),
    };
  } catch { return { v: 2, earlier: [], btc: {}, settled: [], paid: {}, spent: [] }; }
}
export function readStore(net: BtcNet = "main"): Store {
  let raw: string | null = null;
  try { raw = localStorage.getItem(PAYQR_KEY); } catch { /* 없음 */ }
  return decodeStore(raw, net);
}
/** 새로 읽고 → 고치고 → 바로 쓴다(한 번에 하나). 고친 값을 돌려준다. 못 남겨도 화면은 돈다(돈이 걸린 잠금은 mutateStoreStrict). */
export function mutateStore(change: (s: Store) => Store, net: BtcNet = "main"): Store {
  const next = change(readStore(net));
  try { localStorage.setItem(PAYQR_KEY, JSON.stringify(next)); } catch { /* 못 남겨도 화면은 돈다 */ }
  return next;
}
export const STORE_WRITE_FAILED = "이 컴퓨터에 결제 기록을 남기지 못해 보내지 않았어요. 저장 공간을 확인한 뒤 다시 해 주세요.";
/** 「이미 낸 결제」 잠금처럼 돈이 걸린 쓰기 — 쓰고 다시 읽어 같지 않으면 던진다(부르는 쪽은 보내지 않는다). */
export function mutateStoreStrict(change: (s: Store) => Store, net: BtcNet = "main"): Store {
  const next = change(readStore(net));
  const text = JSON.stringify(next);
  let back: string | null = null;
  try { localStorage.setItem(PAYQR_KEY, text); back = localStorage.getItem(PAYQR_KEY); } catch { back = null; }
  if (back !== text) throw new Error(STORE_WRITE_FAILED);
  return next;
}
/** 방금 쓴 조각(2시간 안) — BTC 결제 계획이 다시 고르지 않는다. */
export const SPENT_KEEP_MS = 2 * 3600_000;
export function recentlySpent(s: Store, now: number): Set<string> {
  return new Set(s.spent.filter((x) => !x.reuse && now - x.at < SPENT_KEEP_MS).map((x) => x.o));
}
/**
 * 「안 나감」으로 확인된 앞 BTC 서명의 조각(그 결제 번호) — 다시 낼 때 이 중 하나 이상을 같이 써야 앞 서명과 충돌해 둘 중 하나만 산다.
 * (러스트 btc_pay_order 가 같은 규칙으로 다시 본다.)
 */
export function reuseFor(s: Store, ref: string): Set<string> {
  return new Set(s.spent.filter((x) => x.reuse && x.ref === ref).map((x) => x.o));
}
/** 이 BTC 계정에서 지금 결제 QR 이 쥐고 있는 주소(만료 전이거나 받은 것 · 못 받고 지켜보는 것) — 지갑 「받기」가 피한다. */
export function heldQrAddresses(xpub: string, now: number, s: Store = readStore()): Set<string> {
  const watching = new Set([s.current, ...s.earlier].filter((c): c is MadeQr => !!c && !c.got?.btc && !!c.request.btc).map((c) => c.request.btc!.payTo));
  return new Set((s.btc[acctKey(xpub)] ?? []).filter((a) => a.got || a.exp > now || watching.has(a.address)).map((a) => a.address));
}
/**
 * 지갑 「받기」가 보일 자리 — 저장한 자리와 다음 빈 자리 중 큰 것에서, 결제 QR 주소는 건너뛴다(src/btc-wallet.ts 와 같은 식).
 * 받은 적 없는 첫 자리 + 19(gap 20) 안에서만 찾는다. 그 안이 모두 결제 QR 주소면 null(화면은 주소를 보이지 않는다 — 겹치지 않게).
 */
export function walletReceiveIndex(xpub: string, nextReceive: number, addressAt: (i: number) => string, now: number, s: Store = readStore()): number | null {
  let stored = 0;
  try { stored = Number(localStorage.getItem(`rv-btc-recv:${xpub.slice(-12)}`) ?? 0) || 0; } catch { /* 없음 */ }
  const held = heldQrAddresses(xpub, now, s);
  const top = nextReceive + 19;
  for (let i = Math.max(stored, nextReceive); i <= top; i++) if (!held.has(addressAt(i))) return i;
  // 저장한 자리 뒤가 다 막혔으면 앞쪽 빈 자리(아직 받은 적 없는 자리)로.
  for (let i = nextReceive; i <= top; i++) if (!held.has(addressAt(i))) return i;
  return null;
}
/**
 * 결제 QR 에 쓸 새 BTC 받기 주소. 받은 적 없는 첫 자리부터 20개(gap) 안에서, 지갑 「받기」 주소·쥐고 있는 QR 주소가 아닌 것.
 * 없으면 만료되고 끝내 못 받은 QR 주소를 오래된 것부터 다시 쓴다(아직 받은 적 없는 자리일 때만). 그래도 없으면 null.
 * 🔴 지갑 「받기」·「새 주소」 몫으로 늘 빈 자리 하나를 남긴다(결제 QR 이 gap 20 을 다 쥐면 받기 주소가 QR 주소와 겹친다).
 */
export function pickQrAddress(p: { xpub: string; nextReceive: number; addressAt: (i: number) => string; now: number; gap: number }, s: Store = readStore()): string | null {
  const wi = walletReceiveIndex(p.xpub, p.nextReceive, p.addressAt, p.now, s);
  if (wi === null) return null;
  const wallet = p.addressAt(wi);
  const all = s.btc[acctKey(p.xpub)] ?? [];
  const ever = new Set(all.map((a) => a.address));
  const held = heldQrAddresses(p.xpub, p.now, s);
  const window: string[] = [];
  for (let i = p.nextReceive; i < p.nextReceive + p.gap; i++) window.push(p.addressAt(i));
  // 이것을 QR 이 쥔 뒤에도 지갑 몫 빈 자리가 하나 더 남아야 한다(지금 받기 주소 말고 「새 주소」 하나).
  const free = window.filter((a) => a !== wallet && !held.has(a));
  if (free.length < 2) return null;
  const fresh = free.find((a) => !ever.has(a));
  if (fresh) return fresh;
  const again = all.filter((a) => !a.got && free.includes(a.address)).sort((x, y) => x.exp - y.exp)[0];
  return again?.address ?? null;
}