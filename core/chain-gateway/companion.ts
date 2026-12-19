import { isValidRvnAddressStrict } from '../wallet-offline/base58check';
import { assertInputsAvailable, type Utxo } from '../wallet-offline/tx-builder';
import { transactionId } from '../wallet-offline/outbox';
import { broadcastRejectMessage, parseBroadcastReason, type BroadcastReason } from './broadcast-reason';

/** 노드가 받지 않았다는 이유가 분명한 거절. `conflict` = 같은 동전을 쓴 다른 거래가 먼저 있다. */
export class BroadcastRejectedError extends Error {
  constructor(message: string, readonly reason: BroadcastReason = 'refused') { super(reason === 'refused' ? message : broadcastRejectMessage(reason)); }
}
export type AddressSnapshot = {
  address: string; utxos: Utxo[]; assets: Record<string, number> | null;
  source: string; takenAt: number;
  /** The connection could not count everything in one answer. Screens then say 「일부만 확인했어요」 and turn off 「전부」. */
  partial?: boolean;
  /** RVN outputs were more than one answer can prove: the balance shown is a lower bound. */
  rvnPartial?: boolean;
  /** Assets whose amount is a lower bound. Empty with partial=true means "some, not named". */
  partialAssets?: string[];
};
export function companionUrl(raw: string): string {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw new Error('RavenVault Desktop에 표시된 연결 주소를 넣어 주세요.'); }
  const host = url.hostname;
  const octets = host.split('.').map(Number);
  const ipv4 = /^\d+\.\d+\.\d+\.\d+$/.test(host) && octets.every(n => Number.isInteger(n) && n >= 0 && n <= 255);
  const privateIP = ipv4 && (octets[0] === 10 || (octets[0] === 192 && octets[1] === 168) || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31));
  const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.local') || privateIP;
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '') || !(url.protocol === 'https:' || (url.protocol === 'http:' && local))) throw new Error('외부 연결은 HTTPS가 필요합니다. 사용자명·암호 없이 서버 주소만 넣어 주세요.');
  return url.origin;
}
/** RavenVault 공개 연결(ravenvault.ex.erci.se 와 같은 집의 주소)인가. 내 컴퓨터(Desktop·Companion) 연결이 아니다. */
export function publicConnection(origin: string): boolean {
  try { const host = new URL(origin).hostname; return host === 'ravenvault.ex.erci.se' || host.endsWith('.ex.erci.se'); } catch { return false; }
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('서버 응답 형식을 확인해 주세요.');
  return value as Record<string, unknown>;
}
export function normalizeCompanionSnapshot(raw: unknown, address: string, now: number): AddressSnapshot {
  const v = record(raw);
  if (v.address !== address || !isValidRvnAddressStrict(address) || !Array.isArray(v.utxos) || v.utxos.length > 2000) throw new Error('요청한 지갑과 서버 응답이 일치하지 않습니다.');
  const utxos: Utxo[] = [];
  for (const item of v.utxos) {
    const r = record(item);
    const asset = r.assetName ?? r.asset ?? r.asset_name;
    // Asset satoshis are token quantities, never RVN spendable value.
    if (asset !== undefined && asset !== null && asset !== '' && asset !== 'RVN') continue;
    const txid = r.txid ?? r.tx_hash;
    const vout = r.outputIndex ?? r.tx_pos ?? r.vout;
    const satoshis = r.satoshis ?? r.value;
    if (typeof txid !== 'string' || !/^[a-f\d]{64}$/i.test(txid) || !Number.isSafeInteger(vout) || Number(vout) < 0 || Number(vout) > 0xffffffff || !Number.isSafeInteger(satoshis) || Number(satoshis) < 0 || (r.address !== undefined && r.address !== address)) throw new Error('서버가 보낸 송금 입력이 올바르지 않습니다.');
    // Do not spend explicit unconfirmed outputs or immature coinbase rewards.
    if (r.height !== undefined && (!Number.isSafeInteger(r.height) || Number(r.height) <= 0)) continue;
    if (r.confirmations !== undefined && (!Number.isSafeInteger(r.confirmations) || Number(r.confirmations) < (r.coinbase ? 100 : 1))) continue;
    if (r.coinbase && r.confirmations === undefined) continue;
    utxos.push({ txid: txid.toLowerCase(), vout: Number(vout), satoshis: Number(satoshis), address });
  }
  assertInputsAvailable(utxos);
  if (!Number.isSafeInteger(utxos.reduce((n, u) => n + u.satoshis, 0))) throw new Error('잔액 범위를 확인할 수 없습니다.');
  let assets: Record<string, number> | null = null;
  if (v.assets !== undefined && v.assets_unknown !== true) {
    assets = Object.create(null) as Record<string, number>;
    for (const [name, amount] of Object.entries(record(v.assets))) {
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) throw new Error('자산 수량 응답이 올바르지 않습니다.');
      assets[name] = amount;
    }
  }
  const partialAssets = Array.isArray(v.partial_assets) ? v.partial_assets.filter((name): name is string => typeof name === 'string' && name.length > 0 && name.length <= 64).slice(0, 2000) : [];
  const rvnPartial = v.rvn_partial === true, partial = v.partial === true || rvnPartial || partialAssets.length > 0;
  return { address, utxos, assets, source: typeof v.source === 'string' ? v.source.slice(0, 120) : 'RavenVault Desktop', takenAt: now, partial, rvnPartial, partialAssets };
}
export function createCompanion(base: string, fetcher: typeof fetch = fetch) {
  const origin = companionUrl(base);
  async function request(path: string, init: RequestInit = {}): Promise<unknown> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 6000);
    try {
      const response = await fetcher(`${origin}${path}`, { ...init, redirect: 'error', signal: abort.signal, headers: { 'Content-Type': 'application/json' } });
      if (!response.ok) {
        if (path.endsWith('/send') && (response.status === 400 || response.status === 409)) {
          let reason: BroadcastReason = 'refused';
          try { const text = await response.text(); if (text.length < 10_000) reason = parseBroadcastReason(JSON.parse(text)?.reason); } catch {}
          // Only an explicit 409 inputs refusal enables the manual outbox removal flow.
          if (response.status === 409 && reason === 'inputs') throw new BroadcastRejectedError(broadcastRejectMessage(reason), reason);
          if (response.status === 400) {
            if (reason === 'inputs') reason = 'refused';
            throw new BroadcastRejectedError(broadcastRejectMessage(reason), reason);
          }
        }
        // 공개 연결(웹 지갑)만 쓰는 사람에게 「Desktop이 켜져 있는지」는 맞지 않는 말이다 → 그때는 다시 시도만 권한다.
        throw new Error(publicConnection(origin) ? `연결 응답 ${response.status}. 잠시 뒤 다시 시도해 주세요.` : `연결 응답 ${response.status}. RavenVault Desktop이 켜져 있는지 확인해 주세요.`);
      }
      const text = await response.text();
      if (text.length > 1_000_000) throw new Error('서버 응답이 너무 큽니다.');
      return JSON.parse(text);
    } finally { clearTimeout(timer); }
  }
  return {
    origin,
    async snapshot(address: string): Promise<AddressSnapshot> {
      return normalizeCompanionSnapshot(await request(`/api/chain/address?address=${encodeURIComponent(address)}`), address, Date.now());
    },
    async broadcast(rawTxHex: string): Promise<{ txid: string }> {
      const expected = transactionId(rawTxHex);
      const body = record(await request('/api/chain/send', { method: 'POST', body: JSON.stringify({ hex: rawTxHex }) }));
      if (typeof body.txid !== 'string' || body.txid.toLowerCase() !== expected) throw new Error('서버 접수 응답과 서명한 거래가 다릅니다. 다시 확인하기 전까지 보관 기록을 유지합니다.');
      return { txid: expected };
    },
  };
}
