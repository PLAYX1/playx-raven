import { amountToAssetUnits as exactAssetUnits } from './asset-amount';
import { validateAssetName } from './asset-name';
import { concatBytes, encodeVarint, utf8Bytes } from '../playx-asset-proof/crypto';
import { decodeBase58Check } from './base58check';

export const RVN_P2PKH_VERSION = 0x3c;
export const RVN_P2SH_VERSION = 0x7a;
const OP_DUP = 0x76;
const OP_HASH160 = 0xa9;
const OP_EQUAL = 0x87;
const OP_EQUALVERIFY = 0x88;
const OP_CHECKSIG = 0xac;
const OP_RVN_ASSET = 0xc0;
const OP_DROP = 0x75;
const ASSET_TRANSFER_PREFIX = 'rvnt';

export class ScriptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScriptError';
  }
}

export function addressToScriptPubKey(address: string): Uint8Array {
  const decoded = decodeBase58Check(address);
  if (decoded.version === RVN_P2PKH_VERSION) return p2pkhScript(decoded.hash160);
  if (decoded.version === RVN_P2SH_VERSION) return p2shScript(decoded.hash160);
  throw new ScriptError(`지원하지 않는 Ravencoin 주소 version 입니다: 0x${decoded.version.toString(16)}`);
}

export function assetTransferScriptPubKey(address: string, assetName: string, amount: number): Uint8Array {
  const base = addressToScriptPubKey(address);
  const data = assetTransferData(assetName, amount);
  // Raven Core의 transfer output은 표준 주소 script 뒤에 자산 꼬리를 붙인다.
  // 바이트 구조:
  //   <P2PKH/P2SH script> c0 <pushLen> 72 76 6e 74 <nameLen> <assetName UTF-8> <amountLE8> 75
  //   c0 = OP_RVN_ASSET, "rvnt" = transfer payload prefix, 마지막 75 = OP_DROP.
  // amount는 RPC 수량 단위에 1e8을 곱한 정수로 little-endian 8바이트에 들어간다.
  return concatBytes(base, Uint8Array.from([OP_RVN_ASSET]), pushData(data), Uint8Array.from([OP_DROP]));
}

export function assetTransferData(assetName: string, amount: number): Uint8Array {
  const name = utf8Bytes(assetName);
  // 발행 가능한 이름과 전송 가능한 이름의 규칙이 달라 전송이 막히던 결함을 방지한다.
  try { validateAssetName(assetName); } catch (error) {
    throw new ScriptError(error instanceof Error ? error.message : String(error));
  }
  const units = amountToAssetUnits(amount);
  return concatBytes(
    utf8Bytes(ASSET_TRANSFER_PREFIX),
    Uint8Array.from([name.length]),
    name,
    uint64LE(units),
  );
}

export function pushData(data: Uint8Array): Uint8Array {
  if (data.length < 0x4c) return concatBytes(Uint8Array.from([data.length]), data);
  if (data.length <= 0xff) return concatBytes(Uint8Array.from([0x4c, data.length]), data);
  throw new ScriptError('pushdata가 너무 깁니다');
}

function p2pkhScript(hash160: Uint8Array): Uint8Array {
  return concatBytes(
    Uint8Array.from([OP_DUP, OP_HASH160, 0x14]),
    hash160,
    Uint8Array.from([OP_EQUALVERIFY, OP_CHECKSIG]),
  );
}

function p2shScript(hash160: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.from([OP_HASH160, 0x14]), hash160, Uint8Array.from([OP_EQUAL]));
}

function amountToAssetUnits(amount: number): bigint {
  try { return exactAssetUnits(amount); } catch (error) {
    throw new ScriptError(error instanceof Error ? error.message : String(error));
  }
}

export function uint64LE(value: bigint): Uint8Array {
  if (value < BigInt(0) || value > BigInt('0xffffffffffffffff')) throw new ScriptError('uint64 범위를 벗어났습니다');
  const out = new Uint8Array(8);
  let n = value;
  for (let i = 0; i < out.length; i++) {
    out[i] = Number(n & BigInt(0xff));
    n /= BigInt(256);
  }
  return out;
}

export function scriptWithVarint(script: Uint8Array): Uint8Array {
  return concatBytes(encodeVarint(script.length), script);
}
