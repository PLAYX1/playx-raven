import { amountToAssetUnits, assetUnitsToAmount } from './asset-amount';
import { assertInputsAvailable, checkedSatsAdd, validateSats } from './tx-builder';
import type { Utxo } from './tx-builder';
import { estimateP2pkhBytes, maxP2pkhInputs, RVN_WALLET_TX_MAX_BYTES } from './fee';

export class InsufficientFundsError extends Error {
  readonly available: number;
  readonly required: number;
  readonly assetName?: string;

  constructor(message: string, available: number, required: number, assetName?: string) {
    super(message);
    this.name = 'InsufficientFundsError';
    this.available = available;
    this.required = required;
    this.assetName = assetName;
  }
}

/**
 * 잔돈 조각(UTXO)이 너무 많아 거래 한 건이 크기 상한(RVN_WALLET_TX_MAX_BYTES)을 넘는다.
 * 잔액은 충분하다 — 먼저 「조각 합치기」(consolidate.ts)로 조각 수를 줄이면 보낼 수 있다.
 */
export class TooManyInputsError extends Error {
  /** 보내려면 필요한 입력(조각) 수. */
  readonly inputCount: number;
  /** 한 거래에 넣을 수 있는 최대 입력 수. */
  readonly maxInputs: number;
  /** 필요한 입력으로 만든 거래의 예상 크기(바이트, 위쪽 한계). */
  readonly estimatedBytes: number;
  readonly maxBytes: number;

  constructor(inputCount: number, maxInputs: number, estimatedBytes: number, maxBytes: number) {
    super(`조각이 많아 한 번에 못 보내요. 먼저 조각 합치기를 해 주세요. (필요 조각 ${inputCount}개, 한 번에 ${maxInputs}개까지)`);
    this.name = 'TooManyInputsError';
    this.inputCount = inputCount;
    this.maxInputs = maxInputs;
    this.estimatedBytes = estimatedBytes;
    this.maxBytes = maxBytes;
  }
}

/** 입력 inputCount 개·출력 outputCount 개 거래가 크기 상한을 넘으면 TooManyInputsError. */
export function assertTxSize(inputCount: number, outputCount = 2, maxBytes = RVN_WALLET_TX_MAX_BYTES): number {
  const bytes = estimateP2pkhBytes(inputCount, outputCount);
  if (bytes > maxBytes) throw new TooManyInputsError(inputCount, maxP2pkhInputs(outputCount, maxBytes), bytes, maxBytes);
  return bytes;
}

export function utxoKey(utxo: Pick<Utxo, 'txid' | 'vout'>): string {
  return `${utxo.txid.toLowerCase()}:${utxo.vout}`;
}

export function selectRvnUtxos(params: {
  utxos: Utxo[];
  targetSats: number;
  feeSats: number;
  spentPending: Set<string>;
  /** 받는 출력 + 거스름돈. 크기 검사에 쓴다. */
  outputCount?: number;
  maxTxBytes?: number;
}): { selected: Utxo[]; totalSats: number } {
  const required = checkedSatsAdd(params.targetSats, params.feeSats);
  // 필요액이 0이면 빈 후보 집합도 충분하다. 첫 UTXO를 불필요하게 소비하지 않는다.
  if (required === 0) return { selected: [], totalSats: 0 };
  // 외부 잠금 키도 정규화해야 대문자 txid로 같은 UTXO를 다시 선택할 수 없다.
  const pending = new Set(Array.from(params.spentPending, key => key.toLowerCase()));
  const candidates = params.utxos
    .filter((utxo) => !utxo.assetName && !pending.has(utxoKey(utxo)))
    .sort((a, b) => b.satoshis - a.satoshis);

  assertInputsAvailable(candidates);
  candidates.forEach(utxo => validateSats(utxo.satoshis));
  const selected: Utxo[] = [];
  let totalSats = 0;
  for (const utxo of candidates) {
    selected.push(utxo);
    totalSats = checkedSatsAdd(totalSats, utxo.satoshis);
    if (totalSats >= required) {
      // 잔액은 충분해도 조각이 많으면 거래가 표준 크기를 넘어 네트워크가 거절한다 — 보내기 전에 막는다.
      assertTxSize(selected.length, params.outputCount ?? 2, params.maxTxBytes ?? RVN_WALLET_TX_MAX_BYTES);
      return { selected, totalSats };
    }
  }

  throw new InsufficientFundsError(
    `RVN 잔액 부족: 필요 ${required} sats, 사용 가능 ${totalSats} sats`,
    totalSats,
    required,
  );
}

export function selectAssetUtxos(params: {
  utxos: Utxo[];
  assetName: string;
  targetAmount: number;
  spentPending: Set<string>;
}): { selected: Utxo[]; totalAmount: number } {
  const target = amountToAssetUnits(params.targetAmount);
  const pending = new Set(Array.from(params.spentPending, key => key.toLowerCase()));
  const candidates = params.utxos
    .filter((utxo) => utxo.assetName === params.assetName && !pending.has(utxoKey(utxo)))
    .sort((a, b) => (b.assetAmount ?? 0) - (a.assetAmount ?? 0));

  assertInputsAvailable(candidates);
  const selected: Utxo[] = [];
  let totalUnits = 0n;
  for (const utxo of candidates) {
    selected.push(utxo);
    // 수량 합계는 직렬화와 같은 정수 단위를 사용해야 부족한 입력을 선택하지 않는다.
    totalUnits += amountToAssetUnits(utxo.assetAmount ?? 0);
    if (totalUnits >= target) return { selected, totalAmount: assetUnitsToAmount(totalUnits) };
  }

  const totalAmount = assetUnitsToAmount(totalUnits);
  throw new InsufficientFundsError(
    `자산 잔액 부족: ${params.assetName} 필요 ${params.targetAmount}, 사용 가능 ${totalAmount}`,
    totalAmount,
    params.targetAmount,
    params.assetName,
  );
}
