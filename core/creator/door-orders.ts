/** 12-17 판매자 창구로 산 파일의 주문 기록(이 기기 글 하나, 보관함마다 따로). 규칙은 door-buyer.ts 머리. 비밀은 여기 없다. */
import type { Receipt } from '../receipts';
import type { SignedRef } from './order-trace';
import { exclusive, type Exclusive } from './exclusive';

/** 글 하나를 읽고 쓰는 저장 바탕(암호화 여부는 넣어 주는 쪽이 정한다). */
export type TextRecord = { read(): Promise<string | null>; write(value: string): Promise<void> };

const HEX64 = /^[a-f0-9]{64}$/, KEEP_DONE = 200;
/** 다 받지 못한 주문의 상한 — 넘으면 지우지 않고 새 주문을 받지 않는다(= 새 결제를 멈춘다). */
export const MAX_OPEN_ORDERS = 500;

/** 주문 하나. txid = null 이면 아직 보냈는지 모른다(보내기 직전에 적었다). receipt = 영수증 초안(거래 번호만 나중에 채운다).
 * by = 이 주문을 적은 실행의 번호(다른 탭이 지우고 새로 적은 것과 헷갈리지 않게) · from = 돈을 보내는 내 주소 · signed = 서명한 거래의 번호와 쓰는 돈(**전파하기 전에** 적는다) · tracked = 이 앱이 signed 를 꼭 적는다(그래서 없으면 전파한 적도 없다).
 * refused = 판매자 쪽이 내주지 않겠다고 한 답(이유 코드·시각) · finalAt = 결제가 확정된 것을 처음 본 때(파일을 얼마나 기다렸는지).
 * doc = 결제할 때의 서명된 상품 문서(창구·파일 지문 포함) — 뒤에 판매자가 내리거나 고쳐도 이 문서로 받는다. */
export type DoorOrder = { v: 1; id: string; productId: string; door: string; title: string; at: number; txid: string | null; receipt: Receipt; doc?: unknown; by?: string; from?: string; signed?: SignedRef; tracked?: boolean; refused?: { code: string; at: number }; finalAt?: number; requestText?: string; lockPub?: string; grant?: string; done?: boolean };
const valid = (o: unknown): o is DoorOrder => { const d = o as DoorOrder; return !!d && d.v === 1 && HEX64.test(d.id) && HEX64.test(d.productId) && HEX64.test(d.door) && typeof d.title === 'string' && !!d.receipt && typeof d.receipt === 'object' && Number.isSafeInteger(d.at) && (d.txid === null || HEX64.test(d.txid)); };
/** 오래된 것부터 밀어내되 **다 받은 주문만**. 미완료는 몇 건이든 남긴다. */
const trim = (l: DoorOrder[]): DoorOrder[] => { let extra = l.filter(o => o.done).length - KEEP_DONE; return extra > 0 ? l.filter(o => !(o.done && extra-- > 0)) : l; };

/** 고치려던 주문이 없다(다른 탭이 지웠거나 바꿨다). */
export const ORDER_GONE = 'door-order-gone';

export type DoorOrders = ReturnType<typeof doorOrders>;
export function doorOrders(r: TextRecord, lock: Exclusive = exclusive) {
  let chain: Promise<unknown> = Promise.resolve();
  async function list(): Promise<DoorOrder[]> {
    const raw = await r.read();
    if (!raw) return [];
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter(valid) : [];
  }
  /** 한 줄로 이어 쓴다(다른 탭과도 겹치지 않게). 실패는 부르는 쪽에 알린다(결제 전이면 멈춰야 한다). */
  const change = (f: (l: DoorOrder[]) => DoorOrder[]): Promise<void> => { const job = chain.then(() => lock('rv-door-orders', async still => {
    const next = JSON.stringify(trim(f(await list())));
    // 읽고 나서 오래 잠들었던 탭은 낡은 목록으로 덮어쓰지 않는다. 쓴 뒤에도 한 번 더 — 그사이 차례를 잃었으면 「적었다」고 말하지 않는다.
    if (!await still()) throw new Error('turn-lost');
    await r.write(next);
    if (!await still()) throw new Error('turn-lost');
  })); chain = job.catch(() => {}); return job; };
  const at = (l: DoorOrder[], id: string): DoorOrder => { const o = l.find(x => x.id === id); if (!o) throw new Error(ORDER_GONE); return o; };
  return {
    list,
    byTxid: async (txid: string): Promise<DoorOrder | null> => (await list()).find(o => o.txid === txid) ?? null,
    /** 이 상품의 가장 최근 주문(보냈거나 보냈는지 모르는 것). */
    forProduct: async (productId: string): Promise<DoorOrder | null> => (await list()).filter(o => o.productId === productId).sort((a, b) => b.at - a.at)[0] ?? null,
    put: (o: DoorOrder): Promise<void> => change(l => [...l.filter(x => x.id !== o.id), o]),
    /** 결제 직전의 새 주문 — 같은 상품의 **끝나지 않은** 주문이 그새 생겼으면(다른 탭) 적지 않고 false. */
    claim: async (o: DoorOrder): Promise<boolean> => {
      let free = false;
      await change(l => {
        free = !l.some(x => !x.done && x.productId === o.productId && x.id !== o.id);
        if (free && l.filter(x => !x.done).length >= MAX_OPEN_ORDERS) throw new Error('door-orders-full');
        return free ? [...l.filter(x => x.id !== o.id), o] : l;
      });
      return free;
    },
    /** 있는 주문만 고친다 — 없으면 던진다(없는 주문에 적은 것을 「적었다」로 여기지 않는다). */
    patch: (id: string, p: Partial<DoorOrder>): Promise<void> => change(l => { at(l, id); return l.map(x => x.id === id ? { ...x, ...p } : x); }),
    /** 서명한 거래를 적는다(전파 전). 그 주문이 아직 있고 · 이 실행(by)이 적은 것이고 · 아직 서명 기록이 없을 때만 — 아니면 던지고, 부르는 쪽은 보내지 않는다. */
    sign: (id: string, by: string, signed: SignedRef): Promise<void> => change(l => { const o = at(l, id); if (o.by !== by || o.signed || o.txid) throw new Error(ORDER_GONE); return l.map(x => x.id === id ? { ...x, signed } : x); }),
    /** 그 주문이 아직 이 실행의 것인가. */
    mine: async (id: string, by: string): Promise<boolean> => (await list()).some(o => o.id === id && o.by === by),
    /** 나가지 않은 것으로 본 주문을 지운다. 그사이 서명·거래 번호가 적혔으면(다른 탭이 보내는 중) 지우지 않고 던진다. */
    drop: (seen: Pick<DoorOrder, 'id' | 'signed' | 'txid'>): Promise<void> => change(l => { const o = l.find(x => x.id === seen.id); if (o && (o.txid !== seen.txid || o.signed?.txid !== seen.signed?.txid)) throw new Error(ORDER_GONE); return l.filter(x => x.id !== seen.id); }),
  };
}
