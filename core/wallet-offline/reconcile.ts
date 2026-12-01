import { transactionId, type StoredTransaction } from './outbox';
export type TransactionObservation = {
  txid: string; state: 'confirmed' | 'mempool' | 'unknown'; confirmations: number;
  blockhash?: string; checkedAt: number; source: string;
};
export function observeTransaction(item: StoredTransaction, value: TransactionObservation): StoredTransaction {
  if (value.txid !== transactionId(item.rawTxHex) || !Number.isSafeInteger(value.confirmations) || value.confirmations < 0 || !Number.isSafeInteger(value.checkedAt) || value.checkedAt < 0 || typeof value.source !== 'string' || value.source.length > 120) throw new Error('거래 조회 응답이 일치하지 않습니다.');
  if (value.state === 'confirmed' && (value.confirmations < 1 || !/^[a-f0-9]{64}$/.test(value.blockhash ?? ''))) throw new Error('블록 확인 응답을 다시 조회해 주세요.');
  if (value.state !== 'confirmed' && value.confirmations !== 0) throw new Error('거래 완료 수가 일치하지 않습니다.');
  if (!['confirmed', 'mempool', 'unknown'].includes(value.state)) throw new Error('거래 상태를 확인할 수 없습니다.');
  return { ...item, status: value.state === 'confirmed' ? 'confirmed' : value.state === 'mempool' ? 'submitted' : 'uncertain',
    observation: { ...value }, note: value.state === 'confirmed' ? `블록 완료 ${value.confirmations}회` : value.state === 'mempool' ? '서버 접수 · 블록 대기' : '공개 장부에서 찾지 못함 · 재확인 필요' };
}
