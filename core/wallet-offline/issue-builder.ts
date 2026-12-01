import { amountToAssetUnits as exactAssetUnits } from './asset-amount';
import { validateAssetName } from './asset-name';
import { bytesToHex, concatBytes, encodeVarint, hexToBytes, utf8Bytes } from '../playx-asset-proof/crypto';
import { InsufficientFundsError } from './coin-select';
import { addressToScriptPubKey, pushData, scriptWithVarint, uint64LE } from './script';
import { RVN_DUST_THRESHOLD_SATS, TxBuildError, assertInputsAvailable, checkedSatsAdd, sumSats, type SigningInput, type Utxo } from './tx-builder';

const OP_RVN_ASSET = 0xc0;
const OP_DROP = 0x75;
const ASSET_OWNER_PREFIX = 'rvno';
const ASSET_ISSUE_PREFIX = 'rvnq';
const ASSET_TRANSFER_PREFIX = 'rvnt';
const ASSET_UNIT = 100_000_000;
const IPFS_CIDV0_BYTES = 34;
const IPFS_CIDV0_SHA2_PREFIX = [0x12, 0x20] as const;
const PURE_BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const PURE_BASE58_BASE = BigInt(58);

export const ROOT_ISSUE_BURN_ADDRESS = 'RXissueAssetXXXXXXXXXXXXXXXXXhhZGt';
export const SUB_ISSUE_BURN_ADDRESS = 'RXissueSubAssetXXXXXXXXXXXXXWcwhwL';
export const UNIQUE_ISSUE_BURN_ADDRESS = 'RXissueUniqueAssetXXXXXXXXXXWEAe58';
export const ROOT_ISSUE_BURN_SATS = 50_000_000_000;
export const SUB_ISSUE_BURN_SATS = 10_000_000_000;
export const UNIQUE_ISSUE_BURN_SATS = 500_000_000;

export type IssueType = 'root' | 'sub' | 'unique';

export type BuildUnsignedIssueTxParams = {
  inputs: Utxo[];
  ownerTokenInput?: Utxo;
  assetName: string;
  qty: number;
  units: number;
  reissuable: boolean;
  hasIpfs: boolean;
  ipfsHash?: string;
  toAddress: string;
  changeAddress: string;
  ownerChangeAddress?: string;
  issueFeeSats?: number;
  networkFeeSats: number;
  spentPending?: ReadonlySet<string>;
};

export type BuiltIssueTx = {
  hex: string;
  inputs: SigningInput[];
  changeSats: number;
  burnSats: number;
};

type IssueOutput =
  | { kind: 'rvn'; address: string; satoshis: number }
  | { kind: 'asset-script'; script: Uint8Array; satoshis: number };

export function buildUnsignedIssueTx(params: BuildUnsignedIssueTxParams): BuiltIssueTx {
  if (params.inputs.length === 0) throw new TxBuildError('입력 UTXO가 없습니다');
  if (!Number.isSafeInteger(params.networkFeeSats) || params.networkFeeSats < 0) {
    throw new TxBuildError('networkFeeSats는 0 이상의 정수여야 합니다');
  }

  const type = detectIssueType(params.assetName);
  validateIssueParams(params, type);
  const burnSats = params.issueFeeSats ?? defaultIssueFeeSats(type);
  if (!Number.isSafeInteger(burnSats) || burnSats < 0) throw new TxBuildError('issueFeeSats는 0 이상의 정수여야 합니다');
  // 소각액 override가 발행 종류의 요구액과 다르면 유효한 발행 tx가 될 수 없다.
  if (burnSats !== defaultIssueFeeSats(type)) throw new TxBuildError('issueFeeSats가 발행 종류의 소각액과 다릅니다');

  const txInputs = buildTxInputs(params.inputs, params.ownerTokenInput, type);
  assertInputsAvailable(txInputs, params.spentPending);
  // 오너 UTXO도 RVN 가치를 가질 수 있다. 누락하면 그 가치가 전부 추가 수수료가 된다.
  const rvnInputSats = sumSats(txInputs);
  const changeSats = rvnInputSats - checkedSatsAdd(burnSats, params.networkFeeSats);
  if (changeSats < 0) {
    throw new InsufficientFundsError(
      `RVN 잔액 부족: 필요 ${burnSats + params.networkFeeSats} sats, 사용 가능 ${rvnInputSats} sats`,
      rvnInputSats,
      burnSats + params.networkFeeSats,
    );
  }

  const outputs: IssueOutput[] = [];
  // Raven Core 실측 출력 순서: change(있으면) -> burn -> 부모 rvnt -> 신규 rvno -> 실제 rvnq.
  if (changeSats >= RVN_DUST_THRESHOLD_SATS) {
    outputs.push({ kind: 'rvn', address: params.changeAddress, satoshis: changeSats });
  }
  outputs.push({ kind: 'rvn', address: burnAddress(type), satoshis: burnSats });

  if (type !== 'root') {
    outputs.push({
      kind: 'asset-script',
      // 부모 오너를 수신자에게 보내면 부모 자산의 관리권까지 이전된다.
      // 별도 반환 주소를 지원한다. 기존 issue.test.ts가 toAddress 기본값을 고정하므로
      // 부모 관리권은 발행자에게 반환한다. 외부 수신자에게 발행해도 관리권은 넘어가지 않는다.
      script: ownerTokenTransferScriptPubKey(params.ownerChangeAddress ?? params.changeAddress, requiredOwnerTokenName(params.assetName)),
      satoshis: 0,
    });
  }
  if (type !== 'unique') {
    outputs.push({
      kind: 'asset-script',
      script: ownerTokenIssueScriptPubKey(params.toAddress, params.assetName),
      satoshis: 0,
    });
  }
  outputs.push({
    kind: 'asset-script',
    script: assetIssueScriptPubKey(params.toAddress, {
      assetName: params.assetName,
      qty: issueQty(params.qty, type),
      units: issueUnits(params.units, type),
      reissuable: issueReissuable(params.reissuable, type),
      hasIpfs: params.hasIpfs,
      ipfsBytes: params.hasIpfs ? decodeCidV0(params.ipfsHash) : undefined,
    }),
    satoshis: 0,
  });

  const serialized = concatBytes(
    uint32LE(2),
    encodeVarint(txInputs.length),
    ...txInputs.map(serializeInput),
    encodeVarint(outputs.length),
    ...outputs.map(serializeOutput),
    uint32LE(0),
  );

  return {
    hex: bytesToHex(serialized),
    inputs: txInputs.map((input) => ({
      txid: input.txid,
      vout: input.vout,
      amount: input.satoshis,
      address: input.address,
    })),
    changeSats,
    burnSats,
  };
}

export const MAX_UNIQUES_PER_TX = 50;

export type UniqueBatchItem = { assetName: string; ipfsHash?: string };

export type BuildUniqueBatchTxParams = {
  inputs: Utxo[];
  ownerTokenInput: Utxo;
  items: UniqueBatchItem[];
  toAddress: string;
  changeAddress: string;
  ownerChangeAddress?: string;
  networkFeeSats: number;
  spentPending?: ReadonlySet<string>;
};

/**
 * 같은 부모 아래 unique 여러 개를 거래 하나로 발행한다(Raven Core `issueunique` 태그 배열과 같은 모양).
 * 합의 규칙 VerifyNewUniqueAsset: 소각은 5 RVN × 개수 한 출력, 부모 관리권 rvnt 하나, 나머지는 rvnq 만.
 */
export function buildUnsignedUniqueBatchTx(params: BuildUniqueBatchTxParams): BuiltIssueTx {
  const { items } = params;
  if (!Array.isArray(items) || items.length === 0) throw new TxBuildError('발행할 unique 가 없습니다');
  if (items.length > MAX_UNIQUES_PER_TX) throw new TxBuildError(`한 번에 ${MAX_UNIQUES_PER_TX}개까지 발행할 수 있습니다`);
  if (params.inputs.length === 0) throw new TxBuildError('입력 UTXO가 없습니다');
  if (!Number.isSafeInteger(params.networkFeeSats) || params.networkFeeSats < 0) {
    throw new TxBuildError('networkFeeSats는 0 이상의 정수여야 합니다');
  }
  const seen = new Set<string>();
  let parentOwner = '';
  for (const item of items) {
    if (detectIssueType(item.assetName) !== 'unique') throw new TxBuildError('unique 자산 이름만 넣을 수 있습니다');
    const owner = requiredOwnerTokenName(item.assetName);
    if (parentOwner && owner !== parentOwner) throw new TxBuildError('한 거래의 unique 는 부모가 같아야 합니다');
    parentOwner = owner;
    if (seen.has(item.assetName)) throw new TxBuildError(`같은 이름이 두 번 들어 있습니다: ${item.assetName}`);
    seen.add(item.assetName);
    if (item.ipfsHash) decodeCidV0(item.ipfsHash);
  }
  if (params.ownerTokenInput.assetName !== parentOwner) throw new TxBuildError(`부모 오너토큰 UTXO가 ${parentOwner} 이 아닙니다`);
  if (params.ownerTokenInput.assetAmount !== 1) throw new TxBuildError('부모 오너토큰 수량이 부족합니다');

  const txInputs = buildTxInputs(params.inputs, params.ownerTokenInput, 'unique');
  assertInputsAvailable(txInputs, params.spentPending);
  const burnSats = UNIQUE_ISSUE_BURN_SATS * items.length;
  const rvnInputSats = sumSats(txInputs);
  const changeSats = rvnInputSats - checkedSatsAdd(burnSats, params.networkFeeSats);
  if (changeSats < 0) {
    throw new InsufficientFundsError(
      `RVN 잔액 부족: 필요 ${burnSats + params.networkFeeSats} sats, 사용 가능 ${rvnInputSats} sats`,
      rvnInputSats,
      burnSats + params.networkFeeSats,
    );
  }

  const outputs: IssueOutput[] = [];
  if (changeSats >= RVN_DUST_THRESHOLD_SATS) outputs.push({ kind: 'rvn', address: params.changeAddress, satoshis: changeSats });
  outputs.push({ kind: 'rvn', address: UNIQUE_ISSUE_BURN_ADDRESS, satoshis: burnSats });
  outputs.push({ kind: 'asset-script', script: ownerTokenTransferScriptPubKey(params.ownerChangeAddress ?? params.changeAddress, parentOwner), satoshis: 0 });
  for (const item of items) {
    outputs.push({
      kind: 'asset-script',
      script: assetIssueScriptPubKey(params.toAddress, {
        assetName: item.assetName, qty: 1, units: 0, reissuable: false,
        hasIpfs: !!item.ipfsHash, ipfsBytes: item.ipfsHash ? decodeCidV0(item.ipfsHash) : undefined,
      }),
      satoshis: 0,
    });
  }
  return serializeIssue(txInputs, outputs, changeSats, burnSats);
}

/** 발행 거래의 최대 크기로 잡은 수수료. 자산 출력은 일반 출력(34바이트)보다 커서 따로 센다. */
export function estimateIssueFeeSats(inputCount: number, uniqueCount: number, extraAssetOutputs = 1): number {
  if (!Number.isInteger(inputCount) || inputCount < 1 || !Number.isInteger(uniqueCount) || uniqueCount < 0 || uniqueCount > MAX_UNIQUES_PER_TX) {
    throw new TxBuildError('거래 크기를 확인할 수 없습니다');
  }
  // 입력 149, RVN 출력 34, 자산 출력은 이름 32자·IPFS 34바이트까지 넉넉히 130.
  const bytes = 14 + inputCount * 149 + 2 * 34 + (uniqueCount + extraAssetOutputs) * 130;
  return Math.ceil(bytes * 1_000_000 / 1000) + 200_000;
}

function serializeIssue(txInputs: Utxo[], outputs: IssueOutput[], changeSats: number, burnSats: number): BuiltIssueTx {
  const serialized = concatBytes(
    uint32LE(2),
    encodeVarint(txInputs.length),
    ...txInputs.map(serializeInput),
    encodeVarint(outputs.length),
    ...outputs.map(serializeOutput),
    uint32LE(0),
  );
  return {
    hex: bytesToHex(serialized),
    inputs: txInputs.map((input) => ({ txid: input.txid, vout: input.vout, amount: input.satoshis, address: input.address })),
    changeSats,
    burnSats,
  };
}

export function detectIssueType(assetName: string): IssueType {
  validateAssetNameShape(assetName);
  if (assetName.includes('#')) return 'unique';
  if (assetName.includes('/')) return 'sub';
  return 'root';
}

export function defaultIssueFeeSats(type: IssueType): number {
  if (type === 'root') return ROOT_ISSUE_BURN_SATS;
  if (type === 'sub') return SUB_ISSUE_BURN_SATS;
  return UNIQUE_ISSUE_BURN_SATS;
}

export function burnAddress(type: IssueType): string {
  if (type === 'root') return ROOT_ISSUE_BURN_ADDRESS;
  if (type === 'sub') return SUB_ISSUE_BURN_ADDRESS;
  return UNIQUE_ISSUE_BURN_ADDRESS;
}

export function requiredOwnerTokenName(assetName: string): string {
  const type = detectIssueType(assetName);
  const splitAt = type === 'unique' ? assetName.lastIndexOf('#') : assetName.lastIndexOf('/');
  if (splitAt <= 0) throw new TxBuildError('부모 오너 토큰 이름을 계산할 수 없습니다');
  return `${assetName.slice(0, splitAt)}!`;
}

export function ownerTokenIssueScriptPubKey(address: string, assetName: string): Uint8Array {
  validateAssetNameShape(assetName);
  // unique에는 오너 토큰이 없으며 '#'가 든 이름 뒤에 !를 붙이면 잘못된 rvno다.
  if (assetName.includes('#')) throw new TxBuildError('unique 자산은 오너 토큰을 발행하지 않습니다');
  const ownerName = utf8Bytes(`${assetName}!`);
  if (ownerName.length > 255) throw new TxBuildError('오너 토큰 이름이 너무 깁니다');
  // rvno payload는 prefix + nameLen + "<표시명>!" 뿐이다. 수량·units 필드는 체인에 쓰지 않는다.
  const payload = concatBytes(utf8Bytes(ASSET_OWNER_PREFIX), Uint8Array.from([ownerName.length]), ownerName);
  return assetTailScript(address, payload);
}

export function assetIssueScriptPubKey(address: string, params: {
  assetName: string;
  qty: number;
  units: number;
  reissuable: boolean;
  hasIpfs: boolean;
  ipfsBytes?: Uint8Array;
}): Uint8Array {
  validateAssetNameShape(params.assetName);
  const name = utf8Bytes(params.assetName);
  const amount = amountToAssetUnits(params.qty);
  validateUnits(params.units);
  // units 범위만 검사하면 qty=0.1, units=0처럼 체인이 거절하는 발행을 만든다.
  if (amount % (10n ** BigInt(8 - params.units)) !== 0n) throw new TxBuildError('수량이 units 소수 자릿수와 맞지 않습니다');
  // 공개 스크립트 생성기를 직접 호출해도 unique의 고정 수량/units 규칙을 지켜야 한다.
  if (params.assetName.includes('#') && (amount !== BigInt(ASSET_UNIT) || params.units !== 0 || params.reissuable)) {
    throw new TxBuildError('unique 자산은 qty=1, units=0, reissuable=false여야 합니다');
  }
  const ipfsBytes = params.hasIpfs ? validateIpfsBytes(params.ipfsBytes) : undefined;
  // rvnq payload는 CIDv0 문자열이 아니라 base58을 벗긴 34바이트 multihash를 그대로 붙인다.
  const payload = concatBytes(
    utf8Bytes(ASSET_ISSUE_PREFIX),
    Uint8Array.from([name.length]),
    name,
    uint64LE(amount),
    Uint8Array.from([params.units, params.reissuable ? 1 : 0, params.hasIpfs ? 1 : 0]),
    ipfsBytes ?? new Uint8Array(),
  );
  return assetTailScript(address, payload);
}

export function ownerTokenTransferScriptPubKey(address: string, ownerTokenName: string): Uint8Array {
  validateOwnerTokenName(ownerTokenName);
  const name = utf8Bytes(ownerTokenName);
  // 기존 assetTransferScriptPubKey는 일반 자산명만 받으므로, "PLAYX!" 같은 오너 토큰 rvnt만 여기서 저수준 생성한다.
  const payload = concatBytes(
    utf8Bytes(ASSET_TRANSFER_PREFIX),
    Uint8Array.from([name.length]),
    name,
    uint64LE(BigInt(ASSET_UNIT)),
  );
  return assetTailScript(address, payload);
}

export function decodeCidV0(cid: string | undefined): Uint8Array {
  if (!cid) throw new TxBuildError('hasIpfs=true이면 ipfsHash가 필요합니다');
  const bytes = decodePureBase58(cid);
  return validateIpfsBytes(bytes);
}

function validateIssueParams(params: BuildUnsignedIssueTxParams, type: IssueType) {
  validateUnits(params.units);
  amountToAssetUnits(params.qty);
  if (type === 'unique') {
    if (params.qty !== 1) throw new TxBuildError('unique 자산 수량은 반드시 1이어야 합니다');
    if (params.units !== 0) throw new TxBuildError('unique 자산 units는 반드시 0이어야 합니다');
    if (params.reissuable) throw new TxBuildError('unique 자산은 재발행할 수 없습니다');
  }
  if (type !== 'root') {
    if (!params.ownerTokenInput) throw new TxBuildError('하위·unique 발행에는 부모 오너토큰 UTXO가 필요합니다');
    const requiredName = requiredOwnerTokenName(params.assetName);
    if (params.ownerTokenInput.assetName !== requiredName) {
      throw new TxBuildError(`부모 오너토큰 UTXO가 ${requiredName} 이 아닙니다`);
    }
    // 오너 토큰은 정확히 1개이며 NaN/Infinity도 허용하면 보존 검증을 우회한다.
    if (params.ownerTokenInput.assetAmount !== 1) {
      throw new TxBuildError('부모 오너토큰 수량이 부족합니다');
    }
  }
  if (params.hasIpfs) decodeCidV0(params.ipfsHash);
  else if (params.ipfsHash !== undefined && params.ipfsHash !== '') throw new TxBuildError('hasIpfs=false이면 ipfsHash를 넣지 않습니다');
}

function buildTxInputs(inputs: Utxo[], ownerTokenInput: Utxo | undefined, type: IssueType): Utxo[] {
  for (const input of inputs) {
    if (input.assetName) throw new TxBuildError('inputs에는 RVN UTXO만 넣어야 합니다');
  }
  if (type === 'root') return [...inputs];
  if (!ownerTokenInput) throw new TxBuildError('부모 오너토큰 UTXO가 없습니다');
  return [...inputs, ownerTokenInput];
}

function issueQty(qty: number, type: IssueType): number {
  return type === 'unique' ? 1 : qty;
}

function issueUnits(units: number, type: IssueType): number {
  return type === 'unique' ? 0 : units;
}

function issueReissuable(reissuable: boolean, type: IssueType): boolean {
  return type === 'unique' ? false : reissuable;
}

function assetTailScript(address: string, payload: Uint8Array): Uint8Array {
  return concatBytes(addressToScriptPubKey(address), Uint8Array.from([OP_RVN_ASSET]), pushData(payload), Uint8Array.from([OP_DROP]));
}

function validateAssetNameShape(assetName: string) {
  try { validateAssetName(assetName); } catch (error) {
    throw new TxBuildError(error instanceof Error ? error.message : String(error));
  }
}

function validateOwnerTokenName(ownerTokenName: string) {
  if (!ownerTokenName.endsWith('!')) throw new TxBuildError('오너 토큰 이름은 ! 로 끝나야 합니다');
  validateAssetNameShape(ownerTokenName.slice(0, -1));
}

function validateUnits(units: number) {
  if (!Number.isInteger(units) || units < 0 || units > 8) throw new TxBuildError('units는 0~8 정수여야 합니다');
}

function amountToAssetUnits(amount: number): bigint {
  try { return exactAssetUnits(amount); } catch (error) {
    throw new TxBuildError(error instanceof Error ? error.message : String(error));
  }
}

function validateIpfsBytes(bytes: Uint8Array | undefined): Uint8Array {
  if (!bytes) throw new TxBuildError('사진 보관함(IPFS) multihash 바이트가 없습니다');
  if (bytes.length !== IPFS_CIDV0_BYTES) throw new TxBuildError(`CIDv0 multihash는 ${IPFS_CIDV0_BYTES}바이트여야 합니다`);
  if (bytes[0] !== IPFS_CIDV0_SHA2_PREFIX[0] || bytes[1] !== IPFS_CIDV0_SHA2_PREFIX[1]) {
    throw new TxBuildError('CIDv0 multihash prefix가 0x1220이 아닙니다');
  }
  return bytes;
}

function decodePureBase58(text: string): Uint8Array {
  // IPFS CIDv0는 Base58Check가 아니라 checksum 없는 순수 base58이라 별도 디코더를 둔다.
  let value = BigInt(0);
  for (const ch of text) {
    const digit = PURE_BASE58_ALPHABET.indexOf(ch);
    if (digit < 0) throw new TxBuildError(`Base58 문자가 아닙니다: ${ch}`);
    value = value * PURE_BASE58_BASE + BigInt(digit);
  }

  const bytes: number[] = [];
  while (value > BigInt(0)) {
    bytes.push(Number(value & BigInt(0xff)));
    value /= BigInt(256);
  }
  bytes.reverse();

  let leadingZeroes = 0;
  for (const ch of text) {
    if (ch !== '1') break;
    leadingZeroes++;
  }

  const out = new Uint8Array(leadingZeroes + bytes.length);
  out.set(bytes, leadingZeroes);
  return out;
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

function serializeOutput(output: IssueOutput): Uint8Array {
  const sats = output.satoshis;
  if (!Number.isSafeInteger(sats) || sats < 0) throw new TxBuildError('출력 satoshis는 0 이상의 정수여야 합니다');
  const script = output.kind === 'asset-script' ? output.script : addressToScriptPubKey(output.address);
  return concatBytes(uint64LE(BigInt(sats)), scriptWithVarint(script));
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
