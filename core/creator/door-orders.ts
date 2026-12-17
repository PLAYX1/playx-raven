/** 12-17 판매자 창구로 산 파일의 주문 기록(이 기기 글 하나, 보관함마다 따로). 규칙은 door-buyer.ts 머리. 비밀은 여기 없다. */
import type { Receipt } from '../receipts';

/** 글 하나를 읽고 쓰는 저장 바탕(암호화 여부는 넣어 주는 쪽이 정한다). */
export type TextRecord = { read(): Promise<string | null>; write(value: string): Promise<void> };

const HEX64 = /^[a-f0-9]{64}$/, MAX_ORDERS = 200;

/** 주문 하나. txid = null 이면 아직 보냈는지 모른다(보내기 직전에 적었다). receipt = 영수증 초안(거래 번호만 나중에 채운다). */
export type DoorOrder = { v: 1; id: string; productId: string; door: string; title: string; at: number; txid: string | null; receipt: Receipt; requestText?: string; lockPub?: string; grant?: string; done?: boolean };
const valid = (o: unknown): o is DoorOrder => { const d = o as DoorOrder; return !!d && d.v === 1 && HEX64.test(d.id) && HEX64.test(d.productId) && HEX64.test(d.door) && typeof d.title === 'string' && !!d.receipt && typeof d.receipt === 'object' && Number.isSafeInteger(d.at) && (d.txid === null || HEX64.test(d.txid)); };

export type DoorOrders = ReturnType<typeof doorOrders>;
export function doorOrders(r: TextRecord) {
  let chain: Promise<unknown> = Promise.resolve();
  async function list(): Promise<DoorOrder[]> {
    const raw = await r.read();
    if (!raw) return [];
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter(valid) : [];
  }
  /** 한 줄로 이어 쓴다. 실패는 부르는 쪽에 알린다(결제 전이면 멈춰야 한다). */
  const change = (f: (l: DoorOrder[]) => DoorOrder[]): Promise<void> => { const job = chain.then(async () => { await r.write(JSON.stringify(f(await list()).slice(-MAX_ORDERS))); }); chain = job.catch(() => {}); return job; };
  return {
    list,
    byTxid: async (txid: string): Promise<DoorOrder | null> => (await list()).find(o => o.txid === txid) ?? null,
    /** 이 상품의 가장 최근 주문(보냈거나 보냈는지 모르는 것). */
    forProduct: async (productId: string): Promise<DoorOrder | null> => (await list()).filter(o => o.productId === productId).sort((a, b) => b.at - a.at)[0] ?? null,
    put: (o: DoorOrder): Promise<void> => change(l => [...l.filter(x => x.id !== o.id), o]),
    patch: (id: string, p: Partial<DoorOrder>): Promise<void> => change(l => l.map(x => x.id === id ? { ...x, ...p } : x)),
    drop: (id: string): Promise<void> => change(l => l.filter(x => x.id !== id)),
  };
}

