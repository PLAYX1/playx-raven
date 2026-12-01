import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '../playx-asset-proof/crypto';

export type StoredTransaction = {
  id: string;
  rawTxHex: string;
  walletAddress?: string;
  to: string;
  amountSats: number;
  feeSats: number;
  changeSats: number;
  madeAt: number;
  note: string;
  status?: 'signed' | 'submitted' | 'uncertain' | 'rejected' | 'confirmed';
  rejectReason?: 'inputs';
  observation?: import('./reconcile').TransactionObservation;
  assetName?: string;
  assetAmount?: number;
  serviceFeeSats?: number;
  auctionId?: string;
  auctionAction?: 'purchase' | 'withdraw';
  /** 게시판 제안을 산 거래라면 그 제안의 입력(txid:vout). 결과가 불분명할 때 판정에 쓴다. */
  offerInput?: string;
};
export function transactionId(raw: string): string {
  if (!/^(?:[a-fA-F0-9]{2})+$/.test(raw) || raw.length > 200_000) throw new Error('거래 데이터 형식이나 크기를 확인해 주세요.');
  return bytesToHex(sha256(sha256(hexToBytes(raw))).reverse());
}
/** Parse the entire legacy transaction, so truncated/malformed stored bytes cannot unlock inputs. */
export function transactionInputs(raw: string): string[] {
  transactionId(raw);
  const bytes = hexToBytes(raw);
  let cursor = 0;
  function take(n: number): Uint8Array {
    if (!Number.isSafeInteger(n) || n < 0 || cursor + n > bytes.length) throw new Error('거래 데이터가 잘렸습니다. 보관함을 확인해 주세요.');
    const out = bytes.slice(cursor, cursor + n); cursor += n; return out;
  }
  function uint32(): number { const b = take(4); return new DataView(b.buffer).getUint32(0, true); }
  function compact(): number {
    const n = take(1)[0];
    if (n < 253) return n;
    if (n === 253) { const b = take(2); const v = b[0] + b[1] * 256; if (v < 253) throw new Error('비표준 거래 길이'); return v; }
    if (n === 254) { const v = uint32(); if (v <= 65535) throw new Error('비표준 거래 길이'); return v; }
    throw new Error('거래가 너무 큽니다.');
  }
  const version = uint32();
  if (version !== 1 && version !== 2) throw new Error('지원하지 않는 거래 버전입니다.');
  const count = compact();
  if (count < 1 || count > 1000) throw new Error('거래 입력 개수를 확인해 주세요.');
  const inputs: string[] = [];
  for (let i = 0; i < count; i++) {
    const txid = bytesToHex(take(32).reverse()); const vout = uint32();
    const script = take(compact());
    if (!script.length) throw new Error('서명이 없는 거래는 보관 전송할 수 없습니다.');
    uint32(); inputs.push(`${txid}:${vout}`);
  }
  if (new Set(inputs).size !== inputs.length) throw new Error('같은 입력을 두 번 쓰는 거래입니다.');
  const outputs = compact();
  if (outputs < 1 || outputs > 1000) throw new Error('거래 출력 개수를 확인해 주세요.');
  for (let i = 0; i < outputs; i++) { take(8); take(compact()); }
  uint32();
  if (cursor !== bytes.length) throw new Error('거래 뒤에 알 수 없는 데이터가 있습니다.');
  return inputs;
}
export function reservedInputs(queue: readonly StoredTransaction[]): Set<string> {
  // Never release reservations just because a relay timed out or rejected a retry.
  // Keep spent outpoints reserved even after confirmation: an older offline snapshot
  // may still contain them. New change outputs have different outpoints and remain usable.
  return new Set(queue.flatMap(item => transactionInputs(item.rawTxHex)));
}
export function removeTransaction(queue: readonly StoredTransaction[], id: string): StoredTransaction[] {
  return queue.filter(item => item.id !== id);
}
export function appendTransaction(queue: readonly StoredTransaction[], item: StoredTransaction): StoredTransaction[] {
  const id = transactionId(item.rawTxHex);
  if (queue.some(q => transactionId(q.rawTxHex) === id)) return [...queue];
  const occupied = reservedInputs(queue);
  if (transactionInputs(item.rawTxHex).some(input => occupied.has(input))) throw new Error('이미 서명한 거래가 이 잔액을 사용합니다. 보관함에서 기존 거래를 확인해 주세요.');
  return [...queue, { ...item, id }];
}
export function decodeOutbox(raw: string | null): StoredTransaction[] {
  if (raw === null) return [];
  const data: unknown = JSON.parse(raw);
  if (!Array.isArray(data) || data.length > 200) throw new Error('보관함 형식을 확인할 수 없습니다. 새 송금을 중단합니다.');
  const queue: StoredTransaction[] = [];
  for (const v of data) {
    if (v && v.rejectReason !== undefined && v.rejectReason !== 'inputs') throw new Error('보관 거래가 손상되었습니다. 새 송금을 중단합니다.');
    if (!v || typeof v !== 'object' || typeof v.rawTxHex !== 'string' || typeof v.to !== 'string' || typeof v.note !== 'string' || (v.walletAddress !== undefined && typeof v.walletAddress !== 'string') || ![v.amountSats, v.feeSats, v.changeSats, v.madeAt].every(n => Number.isSafeInteger(n) && n >= 0) || (v.status !== undefined && !['signed','submitted','uncertain','rejected','confirmed'].includes(v.status))) throw new Error('보관 거래가 손상되었습니다. 새 송금을 중단합니다.');
    if ((v.assetName !== undefined && (typeof v.assetName !== 'string' || v.assetName.length > 100)) || (v.assetAmount !== undefined && (typeof v.assetAmount !== 'number' || !Number.isFinite(v.assetAmount) || v.assetAmount < 0)) || (v.serviceFeeSats !== undefined && (!Number.isSafeInteger(v.serviceFeeSats) || v.serviceFeeSats < 0)) || (v.auctionId !== undefined && !/^[a-f0-9]{64}$/.test(v.auctionId))) throw new Error('보관 거래의 자산·수수료 기록을 확인해 주세요.');
    if (v.auctionAction !== undefined && (!['purchase', 'withdraw'].includes(v.auctionAction) || !v.auctionId)) throw new Error('경매 거래 종류를 확인해 주세요.');
    if (v.offerInput !== undefined && (typeof v.offerInput !== 'string' || !/^[a-f0-9]{64}:\d{1,5}$/.test(v.offerInput))) throw new Error('보관 거래의 판매 제안 기록을 확인해 주세요.');
    if (v.status === 'confirmed' && (!v.observation || v.observation.state !== 'confirmed' || v.observation.txid !== transactionId(v.rawTxHex) || !Number.isSafeInteger(v.observation.confirmations) || v.observation.confirmations < 1 || !/^[a-f0-9]{64}$/.test(v.observation.blockhash ?? ''))) throw new Error('보관 거래의 블록 확인 기록이 없습니다.');
    transactionInputs(v.rawTxHex);
    queue.push({ ...v, id: transactionId(v.rawTxHex) });
  }
  return queue;
}
