import { bytesToHex as hex, hexToBytes as unhex, concatBytes as cat, utf8Bytes as utf8 } from '../playx-asset-proof/crypto';
import { amountToAssetUnits, assetUnitsToAmount } from './asset-amount';
import { validateAssetName } from './asset-name';
import { addressToScriptPubKey, assetTransferScriptPubKey, pushData, uint64LE } from './script';
import { ownerTokenTransferScriptPubKey, decodeCidV0 } from './issue-builder';
import { assertInputsAvailable, type Utxo } from './tx-builder';
import { parseWire, serializeWire, signWireInput, type WireTransaction } from './transaction';
import { transactionId } from './outbox';
export type PublicCoin = Utxo & { scriptPubKey: string; confirmations: number; rawTransaction: string };
export type AssetMetadata = { name: string; units: number; reissuable: boolean; amount: number; ipfs_hash: string };
export const REISSUE_BURN_ADDRESS = 'RXReissueAssetXXXXXXXXXXXXXXVEFAWu';
export const REISSUE_BURN_SATS = 10_000_000_000;
export function transferScript(address: string, name: string, amount: number): Uint8Array {
  if (name.endsWith('!')) { if (amount !== 1) throw new Error('관리권은 한 개씩만 보낼 수 있습니다.'); return ownerTokenTransferScriptPubKey(address, name); }
  return assetTransferScriptPubKey(address, name, amount);
}
/** Decode the amount from the actual previous script, never from an untrusted label. */
export function scriptAsset(script: Uint8Array): { name: string; amount: number } | null {
  if (script.length === 25 && hex(script.subarray(0, 3)) === '76a914' && hex(script.subarray(23)) === '88ac') return null;
  if (script.length < 32 || hex(script.subarray(0, 3)) !== '76a914' || hex(script.subarray(23, 26)) !== '88acc0' || script.at(-1) !== 0x75) throw new Error('지원하는 자산 입력인지 확인해 주세요.');
  let at = 26, len = script[at++];
  if (len === 0x4c) { len = script[at++]; if (len < 0x4c) throw new Error('자산 스크립트 길이 오류'); }
  if (at + len !== script.length - 1) throw new Error('자산 스크립트가 잘렸습니다.');
  const body = script.subarray(at, at + len), kind = new TextDecoder().decode(body.subarray(0, 4)), nameLength = body[4];
  if (!['rvnt', 'rvnq', 'rvno', 'rvnr'].includes(kind) || !nameLength || nameLength > 31 || 5 + nameLength > body.length) throw new Error('자산 스크립트 형식을 확인해 주세요.');
  const name = new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(5, 5 + nameLength));
  validateAssetName(name.endsWith('!') ? name.slice(0, -1) : name);
  at = 5 + nameLength;
  if (kind === 'rvno') { if (!name.endsWith('!') || at !== body.length) throw new Error('관리권 스크립트를 확인해 주세요.'); return { name, amount: 1 }; }
  if (body.length < at + 8) throw new Error('자산 수량이 없습니다.');
  const units = new DataView(body.buffer, body.byteOffset + at, 8).getBigUint64(0, true);
  if (name.endsWith('!') && units !== 100_000_000n) throw new Error('관리권 수량이 일치하지 않습니다.');
  return { name, amount: assetUnitsToAmount(units) };
}
export function validatePublicCoin(value: PublicCoin): PublicCoin {
  return checkPublicCoin(value);
}
type ParsedParent = { id: string; outputs: WireTransaction['outputs'] };
/**
 * 여러 입력을 한 번에 검사한다. 한 원본 거래에서 나온 조각이 수백 개여도(먼지 뿌리기 포함) 원본 거래의
 * 해시·해석은 한 번만 한다 — 조각마다 수십 KB 를 다시 해시하면 폰이 멈춘다. 검사 내용은 validatePublicCoin 과 같다.
 */
export function validatePublicCoins(values: readonly PublicCoin[]): PublicCoin[] {
  const memo = new Map<string, ParsedParent>();
  return values.map(value => checkPublicCoin(value, memo));
}
function parsedParent(raw: string, memo?: Map<string, ParsedParent>): ParsedParent {
  const hit = memo?.get(raw);
  if (hit) return hit;
  const parsed = { id: transactionId(raw), outputs: parseWire(raw).outputs };
  memo?.set(raw, parsed);
  return parsed;
}
function checkPublicCoin(value: PublicCoin, memo?: Map<string, ParsedParent>): PublicCoin {
  assertInputsAvailable([value]);
  if (!Number.isSafeInteger(value.satoshis) || value.satoshis < 0 || !Number.isSafeInteger(value.confirmations) || value.confirmations < 1 || typeof value.rawTransaction !== 'string') throw new Error('자산 입력의 공개 장부 기록을 확인해 주세요.');
  const parent = parsedParent(value.rawTransaction, memo);
  if (parent.id !== value.txid) throw new Error('자산 입력의 공개 장부 기록을 확인해 주세요.');
  const previous = parent.outputs[value.vout];
  if (!previous || previous.sats !== value.satoshis || hex(previous.script) !== value.scriptPubKey || hex(previous.script.subarray(0, 25)) !== hex(addressToScriptPubKey(value.address))) throw new Error('이전 거래와 입력 정보가 다릅니다.');
  const asset = scriptAsset(previous.script);
  if ((asset?.name ?? undefined) !== value.assetName || asset && asset.amount !== value.assetAmount) throw new Error('실제 자산과 표시된 수량이 다릅니다.');
  return { ...value };
}
export function signOwnedTransaction(unsigned: string, coins: PublicCoin[], key: Uint8Array): string {
  coins.forEach(validatePublicCoin); let tx = parseWire(unsigned);
  if (tx.inputs.length !== coins.length) throw new Error('거래 입력 개수가 다릅니다.');
  tx.inputs.forEach((input, index) => {
    const coin = coins[index];
    if (input.txid !== coin.txid || input.vout !== coin.vout || input.script.length) throw new Error('검토한 거래 입력과 다릅니다.');
    tx = signWireInput(tx, index, unhex(coin.scriptPubKey), key);
  });
  return serializeWire(tx);
}
export function buildAssetTransfer(coins: PublicCoin[], address: string, name: string, amount: number, change: string, fee: number, reserved: ReadonlySet<string>): { hex: string; changeSats: number } {
  coins.forEach(validatePublicCoin); assertInputsAvailable(coins, reserved);
  if (coins.some(c => c.address !== change || c.assetName && c.assetName !== name)) throw new Error('선택한 자산의 입력만 사용해 주세요.');
  const wanted = amountToAssetUnits(amount), available = coins.reduce((n, c) => n + (c.assetName ? amountToAssetUnits(c.assetAmount!) : 0n), 0n);
  if (available < wanted) throw new Error('보낼 자산 수량이 부족합니다.');
  const total = coins.reduce((n, c) => n + c.satoshis, 0), remainder = total - fee;
  if (!Number.isSafeInteger(fee) || fee < 1000 || !Number.isSafeInteger(total) || remainder < 0) throw new Error('공개 장부 수수료를 낼 RVN이 부족합니다.');
  const tx: WireTransaction = { version: 2, locktime: 0, inputs: coins.map(c => ({ ...c, script: new Uint8Array(), sequence: 0xffffffff })), outputs: [{ sats: 0, script: transferScript(address, name, amount) }] };
  if (available > wanted) tx.outputs.push({ sats: 0, script: transferScript(change, name, assetUnitsToAmount(available - wanted)) });
  if (remainder >= 1000) tx.outputs.push({ sats: remainder, script: addressToScriptPubKey(change) });
  return { hex: serializeWire(tx), changeSats: remainder >= 1000 ? remainder : 0 };
}
export function buildReissue(coins: PublicCoin[], meta: AssetMetadata, qty: number, units: number, reissuable: boolean, ipfs: string, address: string, change: string, fee: number, reserved: ReadonlySet<string>) {
  validateAssetName(meta.name); coins.forEach(validatePublicCoin); assertInputsAvailable(coins, reserved);
  if (meta.name.includes('#') || !meta.reissuable || !Number.isInteger(units) || units < meta.units || units > 8 || !Number.isSafeInteger(fee) || fee < 1000 || qty < 0 || !Number.isFinite(qty)) throw new Error('재발행 수량·소수 자릿수·관리권을 확인해 주세요.');
  const amount = qty === 0 ? 0n : amountToAssetUnits(qty);
  if (amount % 10n ** BigInt(8 - units) !== 0n || amount + amountToAssetUnits(meta.amount) > 21_000_000_000n * 100_000_000n) throw new Error('재발행 수량 범위를 확인해 주세요.');
  const owner = coins.filter(c => c.assetName === `${meta.name}!`);
  if (owner.length !== 1 || owner[0].assetAmount !== 1 || coins.some(c => c.address !== change || c.assetName && c.assetName !== `${meta.name}!`)) throw new Error('이 지갑의 발행 관리권이 필요합니다.');
  const changeSats = coins.reduce((n, c) => n + c.satoshis, 0) - REISSUE_BURN_SATS - fee;
  if (!Number.isSafeInteger(changeSats) || changeSats < 0) throw new Error('재발행 소각 비용과 수수료를 낼 RVN이 부족합니다.');
  const name = utf8(meta.name), payload = cat(utf8('rvnr'), Uint8Array.of(name.length), name, uint64LE(amount), Uint8Array.of(units, reissuable ? 1 : 0), ipfs ? decodeCidV0(ipfs) : new Uint8Array());
  const tx: WireTransaction = { version: 2, locktime: 0, inputs: coins.map(c => ({ ...c, script: new Uint8Array(), sequence: 0xffffffff })), outputs: [] };
  if (changeSats >= 1000) tx.outputs.push({ sats: changeSats, script: addressToScriptPubKey(change) });
  tx.outputs.push({ sats: REISSUE_BURN_SATS, script: addressToScriptPubKey(REISSUE_BURN_ADDRESS) }, { sats: 0, script: transferScript(change, `${meta.name}!`, 1) }, { sats: 0, script: cat(addressToScriptPubKey(address), Uint8Array.of(0xc0), pushData(payload), Uint8Array.of(0x75)) });
  return { hex: serializeWire(tx), changeSats: changeSats >= 1000 ? changeSats : 0 };
}
