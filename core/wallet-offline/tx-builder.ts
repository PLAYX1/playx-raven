import { amountToAssetUnits, assetUnitsToAmount } from './asset-amount';
import { bytesToHex, concatBytes, encodeVarint, hexToBytes } from '../playx-asset-proof/crypto';
import { addressToScriptPubKey, assetTransferScriptPubKey, scriptWithVarint, uint64LE } from './script';

/**
 * 잔돈 버림선(= 지갑이 만드는 「쓸 수 있는 최소 출력」). 이보다 작은 잔돈은 출력으로 만들지 않고 네트워크 수수료로 넘긴다.
 * 150,000 = 그 출력을 나중에 쓰는 비용(≈148,000, 릴레이 최저 1,000 atoms/B × 148 B)을 덮는 값. 체인 표준 먼지 한도는 546.
 * 시험망 실측 반영(대표 승인 10-14), 근거 docs/testnet-measure/README.md (3).
 */
export const RVN_DUST_THRESHOLD_SATS = 150_000;

/**
 * 일반 보내기 최소액 = 레이븐 코어 노드의 P2PKH 출력 먼지 한도 546 atoms(0.00000546 RVN).
 * 시험망 실측 docs/testnet-measure/README.md (3): 545 거절 'dust', 546 통과. 이보다 작으면 체인이 거절한다.
 * 위 잔돈 버림선(150,000)과는 다른 값이다 — 그건 잔돈 정책이고 송금 최소액이 아니다.
 */
export const RVN_SEND_MIN_SATS = 546;

export type Utxo = {
  txid: string;
  vout: number;
  satoshis: number;
  address: string;
  assetName?: string;
  assetAmount?: number;
};

export type TxOutput =
  | { kind?: 'rvn'; address: string; satoshis: number }
  | { kind: 'asset'; address: string; assetName: string; assetAmount: number; satoshis?: number };

export type SigningInput = {
  txid: string;
  vout: number;
  amount: number;
  address: string;
};

export class TxBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TxBuildError';
  }
}

export function buildUnsignedTx(params: {
  inputs: Utxo[];
  outputs: TxOutput[];
  changeAddress: string;
  assetChangeAddress?: string;
  feeSats: number;
  spentPending?: ReadonlySet<string>;
}): { hex: string; inputs: SigningInput[]; changeSats: number } {
  if (params.inputs.length === 0) throw new TxBuildError('입력 UTXO가 없습니다');
  validateSats(params.feeSats);
  assertInputsAvailable(params.inputs, params.spentPending);

  const outputs = [...params.outputs];
  appendAssetChange(params.inputs, outputs, params.assetChangeAddress);

  const inputSats = sumSats(params.inputs);
  const totalOutputSats = outputs.reduce((sum, output) => checkedSatsAdd(sum, outputSats(output)), 0);
  const changeSats = inputSats - checkedSatsAdd(totalOutputSats, params.feeSats);
  if (changeSats < 0) {
    throw new TxBuildError(`RVN 잔액 부족: 필요 ${totalOutputSats + params.feeSats} sats, 입력 ${inputSats} sats`);
  }
  if (changeSats >= RVN_DUST_THRESHOLD_SATS) {
    outputs.push({ kind: 'rvn', address: params.changeAddress, satoshis: changeSats });
  }

  // 수수료가 입력 전액이고 출력이 없으면 consensus의 빈 vout 검증에서 거절된다.
  if (outputs.length === 0) throw new TxBuildError('출력이 없습니다');
  assertAssetConservation(params.inputs, outputs);

  const serialized = concatBytes(
    uint32LE(2),
    encodeVarint(params.inputs.length),
    ...params.inputs.map(serializeInput),
    encodeVarint(outputs.length),
    ...outputs.map(serializeOutput),
    uint32LE(0),
  );

  return {
    hex: bytesToHex(serialized),
    inputs: params.inputs.map((input) => ({
      txid: input.txid,
      vout: input.vout,
      amount: input.satoshis,
      address: input.address,
    })),
    changeSats,
  };
}

function appendAssetChange(inputs: Utxo[], outputs: TxOutput[], assetChangeAddress: string | undefined) {
  const inTotals = assetTotalsFromInputs(inputs);
  const outTotals = assetTotalsFromOutputs(outputs);
  for (const [assetName, inputAmount] of inTotals) {
    const outputAmount = outTotals.get(assetName) ?? 0n;
    if (outputAmount > inputAmount) throw new TxBuildError(`자산 잔액 부족: ${assetName}`);
    const change = inputAmount - outputAmount;
    if (change > 0) {
      if (!assetChangeAddress) {
        throw new TxBuildError(`자산 거스름돈 주소가 없어 ${assetName} 최소 단위 ${change}를 보존할 수 없습니다`);
      }
      outputs.push({ kind: 'asset', address: assetChangeAddress, assetName, assetAmount: assetUnitsToAmount(change) });
    }
  }
}

function assertAssetConservation(inputs: Utxo[], outputs: TxOutput[]) {
  const inTotals = assetTotalsFromInputs(inputs);
  const outTotals = assetTotalsFromOutputs(outputs);
  for (const [assetName, inputAmount] of inTotals) {
    const outputAmount = outTotals.get(assetName) ?? 0n;
    if (inputAmount !== outputAmount) {
      throw new TxBuildError(`자산 수량 불일치: ${assetName} 입력 ${inputAmount}, 출력 ${outputAmount}`);
    }
  }
  for (const [assetName, outputAmount] of outTotals) {
    if (!inTotals.has(assetName) && outputAmount > 0) {
      throw new TxBuildError(`입력에 없는 자산을 출력할 수 없습니다: ${assetName}`);
    }
  }
}

function serializeInput(input: Utxo): Uint8Array {
  validateTxid(input.txid);
  if (!Number.isInteger(input.vout) || input.vout < 0) throw new TxBuildError('vout은 0 이상의 정수여야 합니다');
  return concatBytes(
    reverseBytes(hexToBytes(input.txid)),
    uint32LE(input.vout),
    Uint8Array.from([0x00]),
    uint32LE(0xffffffff),
  );
}

function serializeOutput(output: TxOutput): Uint8Array {
  const sats = outputSats(output);
  const script = output.kind === 'asset'
    ? assetTransferScriptPubKey(output.address, output.assetName, output.assetAmount)
    : addressToScriptPubKey(output.address);
  return concatBytes(uint64LE(BigInt(sats)), scriptWithVarint(script));
}

function outputSats(output: TxOutput): number {
  if (output.kind === 'asset') {
    const sats = output.satoshis ?? 0;
    if (!Number.isSafeInteger(sats) || sats < 0) throw new TxBuildError('자산 출력 satoshis는 0 이상의 정수여야 합니다');
    return sats;
  }
  if (!Number.isSafeInteger(output.satoshis) || output.satoshis < 0) throw new TxBuildError('RVN 출력 satoshis는 0 이상의 정수여야 합니다');
  return output.satoshis;
}

function assetTotalsFromInputs(inputs: Utxo[]): Map<string, bigint> {
  const totals = new Map<string, bigint>();
  for (const input of inputs) {
    if (!input.assetName) continue;
    const amount = input.assetAmount ?? 0;
    if (!Number.isFinite(amount) || amount <= 0) throw new TxBuildError(`자산 UTXO 수량 오류: ${input.txid}:${input.vout}`);
    // 자산별 최소 단위를 정수로 합산해야 작은 입력이 큰 입력에 흡수되지 않는다.
    totals.set(input.assetName, (totals.get(input.assetName) ?? 0n) + amountToAssetUnits(amount));
  }
  return totals;
}

function assetTotalsFromOutputs(outputs: TxOutput[]): Map<string, bigint> {
  const totals = new Map<string, bigint>();
  for (const output of outputs) {
    if (output.kind !== 'asset') continue;
    if (!Number.isFinite(output.assetAmount) || output.assetAmount <= 0) throw new TxBuildError('자산 출력 수량은 양수여야 합니다');
    totals.set(output.assetName, (totals.get(output.assetName) ?? 0n) + amountToAssetUnits(output.assetAmount));
  }
  return totals;
}

export function sumSats(inputs: Utxo[]): number {
  let total = 0;
  for (const input of inputs) {
    if (!Number.isSafeInteger(input.satoshis) || input.satoshis < 0) throw new TxBuildError(`UTXO satoshis 오류: ${input.txid}:${input.vout}`);
    total = checkedSatsAdd(total, input.satoshis);
  }
  return total;
}

function uint32LE(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new TxBuildError('uint32 범위를 벗어났습니다');
  return Uint8Array.from([value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff]);
}

function reverseBytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes[bytes.length - 1 - i];
  return out;
}

function validateTxid(txid: string) {
  if (!/^[0-9a-fA-F]{64}$/.test(txid)) throw new TxBuildError('txid는 32바이트 hex여야 합니다');
}

// number 덧셈은 2^53 이후 1 sat를 잃으므로 값과 합계 모두 안전 정수여야 한다.
export function validateSats(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new TxBuildError('satoshis는 0 이상의 안전 정수여야 합니다');
}

export function checkedSatsAdd(a: number, b: number): number {
  validateSats(a);
  validateSats(b);
  const total = a + b;
  validateSats(total);
  return total;
}

export function assertInputsAvailable(inputs: Utxo[], spentPending?: ReadonlySet<string>): void {
  // txid hex 대소문자는 같은 outpoint다. 중복 계상과 선택 후 잠금 우회를 함께 막는다.
  const pending = new Set(Array.from(spentPending ?? [], key => key.toLowerCase()));
  const seen = new Set<string>();
  for (const input of inputs) {
    validateTxid(input.txid);
    if (!Number.isInteger(input.vout) || input.vout < 0 || input.vout > 0xffffffff) throw new TxBuildError('vout 범위 오류');
    const key = `${input.txid.toLowerCase()}:${input.vout}`;
    if (seen.has(key)) throw new TxBuildError(`중복 UTXO: ${key}`);
    if (pending.has(key)) throw new TxBuildError(`spentPending UTXO: ${key}`);
    seen.add(key);
  }
}
