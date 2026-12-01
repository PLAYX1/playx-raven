/** Bounded legacy transaction codec and signatures. No arbitrary script execution.
 * Supports wallet-owned P2PKH and P2PKH Ravencoin asset tails. */
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { secp256k1 } from '../crypto-backend';
import { bytesToHex as hex, hexToBytes as unhex, concatBytes as cat, encodeVarint } from '../playx-asset-proof/crypto';
import { encodeBase58Check } from './base58check';
import { addressToScriptPubKey, pushData, scriptWithVarint, uint64LE } from './script';
export type WireInput = { txid: string; vout: number; script: Uint8Array; sequence: number };
export type WireOutput = { sats: number; script: Uint8Array };
export type WireTransaction = { version: number; inputs: WireInput[]; outputs: WireOutput[]; locktime: number };
export function u32(n: number) { if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new Error('거래 정수 범위를 확인해 주세요.'); const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; }
export function serializeWire(tx: WireTransaction): string {
  if (![1, 2].includes(tx.version) || tx.inputs.length < 1 || tx.inputs.length > 1000 || tx.outputs.length < 1 || tx.outputs.length > 1000) throw new Error('거래 입력과 출력을 확인해 주세요.');
  return hex(cat(u32(tx.version), encodeVarint(tx.inputs.length), ...tx.inputs.map(i => {
    if (!/^[a-f0-9]{64}$/i.test(i.txid) || i.script.length > 10000) throw new Error('거래 입력 형식을 확인해 주세요.');
    return cat(unhex(i.txid).reverse(), u32(i.vout), scriptWithVarint(i.script), u32(i.sequence));
  }), encodeVarint(tx.outputs.length), ...tx.outputs.map(o => {
    if (!Number.isSafeInteger(o.sats) || o.sats < 0 || o.script.length > 10000) throw new Error('거래 출력 금액을 확인해 주세요.');
    return cat(uint64LE(BigInt(o.sats)), scriptWithVarint(o.script));
  }), u32(tx.locktime)));
}
export function parseWire(raw: string): WireTransaction {
  if (!/^(?:[a-f0-9]{2})+$/i.test(raw) || raw.length > 200000) throw new Error('거래 코드의 형식과 크기를 확인해 주세요.');
  const bytes = unhex(raw); let cursor = 0;
  const take = (n: number) => { if (cursor + n > bytes.length || n > 10000) throw new Error('거래 코드가 잘렸습니다. 다시 읽어 주세요.'); const b = bytes.slice(cursor, cursor + n); cursor += n; return b; };
  const int = () => new DataView(take(4).buffer).getUint32(0, true);
  const compact = () => { const v = take(1)[0]; if (v < 253) return v; if (v === 253) { const b = take(2), n = b[0] + b[1] * 256; if (n >= 253) return n; } throw new Error('거래 길이 형식을 확인해 주세요.'); };
  const count = () => { const n = compact(); if (n < 1 || n > 1000) throw new Error('거래 개수를 확인해 주세요.'); return n; };
  const version = int(); if (![1, 2].includes(version)) throw new Error('지원하지 않는 거래 버전입니다.');
  const inputs = Array.from({ length: count() }, (): WireInput => ({ txid: hex(take(32).reverse()), vout: int(), script: take(compact()), sequence: int() }));
  if (new Set(inputs.map(i => `${i.txid}:${i.vout}`)).size !== inputs.length) throw new Error('거래 입력이 중복됩니다.');
  const outputs = Array.from({ length: count() }, (): WireOutput => { const n = new DataView(take(8).buffer).getBigUint64(0, true); if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('출력 금액 범위를 확인해 주세요.'); return { sats: Number(n), script: take(compact()) }; });
  const locktime = int(); if (cursor !== bytes.length) throw new Error('거래 뒤에 알 수 없는 데이터가 있습니다.');
  return { version, inputs, outputs, locktime };
}
export function signatureHash(tx: WireTransaction, index: number, previousScript: Uint8Array, type: 1 | 0x81 | 0x83): Uint8Array {
  if (index < 0 || index >= tx.inputs.length || (type !== 1 && index !== 0)) throw new Error('서명할 거래 위치를 확인해 주세요.');
  // SINGLE is deliberately limited to output zero, excluding Bitcoin's HASH_ONE bug.
  const inputs = type !== 1 ? [{ ...tx.inputs[0], script: previousScript }] : tx.inputs.map((i, at) => ({ ...i, script: at === index ? previousScript : new Uint8Array() }));
  const outputs = type === 0x83 ? [tx.outputs[0]] : tx.outputs;
  return sha256(sha256(cat(unhex(serializeWire({ ...tx, inputs, outputs })), u32(type))));
}
export function keyAddress(key: Uint8Array): string {
  const pub = secp256k1.pointFromScalar(key, true); if (!pub) throw new Error('지갑 키를 다시 열어 주세요.');
  return encodeBase58Check(0x3c, ripemd160(sha256(pub)));
}
function assertOwnScript(script: Uint8Array, address: string) {
  const prefix = addressToScriptPubKey(address);
  if (prefix.length !== 25 || hex(script.subarray(0, 25)) !== hex(prefix) || script.length !== 25 && (script[25] !== 0xc0 || script.at(-1) !== 0x75)) throw new Error('이 지갑의 입력만 서명할 수 있습니다.');
}
function derInteger(bytes: Uint8Array): Uint8Array { let n = 0; while (n < 31 && bytes[n] === 0) n++; let body: Uint8Array = bytes.slice(n); if (body[0] & 128) body = cat(Uint8Array.of(0), body); return cat(Uint8Array.of(2, body.length), body); }
function toDER(sig: Uint8Array): Uint8Array { const body = cat(derInteger(sig.subarray(0, 32)), derInteger(sig.subarray(32))); return cat(Uint8Array.of(0x30, body.length), body); }
function fromDER(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0x30 || bytes[1] !== bytes.length - 2) throw new Error('서명 형식을 확인해 주세요.');
  let at = 2; const result = new Uint8Array(64);
  for (let half = 0; half < 2; half++) {
    if (bytes[at++] !== 2) throw new Error('서명 정수 형식 오류'); const len = bytes[at++], body = bytes.slice(at, at + len); at += len;
    if (!len || len > 33 || body.length !== len || body[0] & 128 || len > 1 && body[0] === 0 && !(body[1] & 128) || len === 33 && body[0] !== 0) throw new Error('서명 정수 범위 오류');
    const value = len === 33 ? body.slice(1) : body; result.set(value, half * 32 + 32 - value.length);
  }
  if (at !== bytes.length) throw new Error('서명 뒤에 데이터가 있습니다.'); return result;
}
export function signWireInput(tx: WireTransaction, index: number, previousScript: Uint8Array, key: Uint8Array, type: 1 | 0x81 | 0x83 = 1): WireTransaction {
  assertOwnScript(previousScript, keyAddress(key));
  const signature = secp256k1.sign(signatureHash(tx, index, previousScript, type), key), pub = secp256k1.pointFromScalar(key, true)!;
  const script = cat(pushData(cat(toDER(signature), Uint8Array.of(type))), pushData(pub));
  return { ...tx, inputs: tx.inputs.map((i, n) => n === index ? { ...i, script } : i) };
}
export function verifyWireInput(tx: WireTransaction, index: number, previousScript: Uint8Array, requiredType: 1 | 0x81 | 0x83): boolean {
  try {
    const script = tx.inputs[index].script, len = script[0];
    if (len < 9 || len > 73 || script.length !== len + 35 || script[len + 1] !== 33) return false;
    const signed = script.subarray(1, len + 1), pub = script.subarray(len + 2), type = signed.at(-1);
    if (type !== requiredType) return false;
    const address = encodeBase58Check(0x3c, ripemd160(sha256(pub))); assertOwnScript(previousScript, address);
    return secp256k1.verify(signatureHash(tx, index, previousScript, requiredType), pub, fromDER(signed.subarray(0, -1)));
  } catch { return false; }
}
