/**
 * 「이미 결제된 물건인가」 — 판매자가 글에 서명해 넣은 받는 주소(payTo)의 공개 장부 기록만 보고 누구나 같은 답을 낸다.
 *
 * 받는 주소는 지갑의 주 주소 하나라 여러 글이 같은 주소를 쓴다(폰 지갑은 고른 주소 하나만 잔액을 보고, 그 주소 키로만 서명한다).
 * 그래서 「이 글의 결제」를 다음으로만 가른다:
 *   - 판매자 몫(toSeller = 가격 − 1%)과 **사토시까지 똑같은** RVN 출력이 payTo 로 간 것(shared, 기본). 가격을 내렸으면 내리기 전 가격의 몫도 센다.
 *     글마다 새 주소를 쓰는 판매자(dedicated)는 판매자 몫 이상이면 된다.
 *   - 그 거래가 글을 올린 뒤(시계 차이 10분 허용)에 블록에 들어갔거나, 아직 대기열(멤풀)에 있는 것.
 *   - 한 출력은 한 글에만 쓴다: 같은 주소·같은 몫인 글이 여럿이면 먼저 올린 글부터 차례로 채운다(assignPaidListings).
 * 수수료 주소로 간 출력·자산 출력(스크립트 꼬리가 붙은 것)은 세지 않는다. 대기열 거래는 「결제 진행 중」(confirmed:false)이다.
 * 「글을 올린 뒤」는 처음 올린 때(createdAt = published_at)다 — 끌어올려도(bumped_at) 바뀌지 않으므로 끌어올리기 전 결제가 가려지지 않는다.
 * 나눔 글(giveaway)은 결제가 없으니 판정하지 않는다.
 *
 * 순수 함수 + 주입한 읽기(fetchAddressTxs)뿐 — 키·서명·송금은 없다. 이 판정은 화면 안내용이며 돈을 움직이지 않는다.
 */
import type { NormalizedTx } from '../../game-pay/direct-history';
import { addressToScriptPubKey } from '../../wallet-offline/script';
import { bytesToHex } from '../../playx-asset-proof/crypto';
import { splitPayment, splitPaymentSats, USED_FEE_ADDRESS } from './deal';
import type { UsedListing } from './listing';

export type { NormalizedTx } from '../../game-pay/direct-history';
/** 주소가 관련된 거래(direct-history ChainReader.addressTransactions 와 같은 모양). complete=false 면 기록이 잘렸다. */
export type FetchAddressTxs = (address: string) => Promise<{ complete: boolean; txs: NormalizedTx[] }>;
export type ListingPaid = {
  paid: boolean;
  txid?: string;
  /** paid 일 때만: 블록에 들어갔으면 true, 대기열(멤풀)이면 false. */
  confirmed?: boolean;
  /** 장부 기록을 끝까지 봤는가. false 이고 paid 가 아니면 「모름」이다. */
  complete: boolean;
};
export type PaidMode = 'shared' | 'dedicated';
/** 글 올린 시각과 블록 시각의 차이 허용(초). */
export const PAID_CLOCK_SKEW_SEC = 600;

function scriptOf(address: string): string | null {
  try { return bytesToHex(addressToScriptPubKey(address)); } catch { return null; }
}
/** 이 글로 셀 판매자 몫들 — 지금 가격, 그리고 가격을 내렸으면 내리기 전 가격(내리기 전에 낸 결제도 가려지지 않게). */
function sharesOf(listing: UsedListing): bigint[] {
  const out: bigint[] = [];
  try { out.push(BigInt(splitPayment(listing.priceRvn).toSeller)); } catch { /* 너무 싼 글 */ }
  if (listing.prevPriceSats !== undefined) try { out.push(BigInt(splitPaymentSats(listing.prevPriceSats).toSeller)); } catch { /* 무시 */ }
  return out;
}

/**
 * 거래 하나가 이 글의 판매자 몫을 받는 주소(payTo)로 사토시까지 똑같이 보냈나(거래 후기 확인용, shared 규칙과 같다).
 * 수수료 주소·자산 출력은 세지 않는다. 시각·블록 여부는 부르는 쪽이 따로 본다.
 */
export function txPaysListing(listing: UsedListing, tx: NormalizedTx | null | undefined): boolean {
  if (!listing?.payTo || listing.giveaway || !tx || !Array.isArray(tx.outputs)) return false;
  const script = scriptOf(listing.payTo);
  if (!script || listing.payTo === USED_FEE_ADDRESS) return false;
  const shares = sharesOf(listing);
  return tx.outputs.some(o => !!o && o.scriptHex === script && /^\d{1,19}$/.test(o.atoms) && shares.includes(BigInt(o.atoms)));
}

type Hit = { txid: string; confirmed: boolean; time: number | null; atoms: bigint };
/** payTo 로 간 RVN 출력들(오래된 블록 → 최신 블록 → 대기열 순). */
function hitsTo(payTo: string, txs: readonly NormalizedTx[]): Hit[] {
  const script = scriptOf(payTo);
  if (!script || payTo === USED_FEE_ADDRESS) return [];
  const hits: Hit[] = [];
  for (const tx of txs) {
    if (!tx || !Array.isArray(tx.outputs)) continue;
    const confirmed = tx.blockHash !== null;
    for (const o of tx.outputs) {
      if (!o || o.scriptHex !== script || !/^\d{1,19}$/.test(o.atoms)) continue;
      hits.push({ txid: tx.txid, confirmed, time: confirmed && typeof tx.blockTime === 'number' ? Math.floor(tx.blockTime / 1000) : null, atoms: BigInt(o.atoms) });
    }
  }
  return hits.sort((a, b) => (a.confirmed === b.confirmed ? (a.time ?? 0) - (b.time ?? 0) : a.confirmed ? -1 : 1));
}

/**
 * 같은 받는 주소를 쓰는 글들(같은 판매자) 중 어느 글이 결제됐나 — 한 출력은 먼저 올린 글 하나에만 붙는다.
 * 돌려주는 Map 에는 결제된 글만 있다.
 */
export function assignPaidListings(listings: readonly UsedListing[], txs: readonly NormalizedTx[], mode: PaidMode = 'shared'): Map<string, { txid: string; confirmed: boolean }> {
  const out = new Map<string, { txid: string; confirmed: boolean }>();
  const byAddress = new Map<string, UsedListing[]>();
  for (const l of listings) if (l && l.payTo && !l.giveaway) byAddress.set(l.payTo, [...(byAddress.get(l.payTo) ?? []), l]);
  for (const [payTo, group] of byAddress) {
    const ordered = [...group].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
    for (const hit of hitsTo(payTo, txs)) {
      const winner = ordered.find(l => {
        if (out.has(l.id)) return false;
        const shares = sharesOf(l);
        if (!shares.length) return false;
        if (mode === 'shared' ? !shares.includes(hit.atoms) : !shares.some(share => hit.atoms >= share)) return false;
        // 대기열 거래는 시각을 모른다 — 지금 대기열에 있으니 글보다 늦다고 본다.
        return hit.time === null || hit.time >= l.createdAt - PAID_CLOCK_SKEW_SEC;
      });
      if (!winner) continue;
      out.set(winner.id, { txid: hit.txid, confirmed: hit.confirmed });
    }
  }
  return out;
}

/**
 * 글 하나의 결제 여부. siblings = 같은 판매자의 다른 글(이미 불러온 목록) — 같은 몫인 다른 글의 결제를 이 글로 착각하지 않게 한다.
 * 받는 주소 증명이 없는 글은 장부를 읽지 않고 {paid:false, complete:true}.
 * 읽기가 실패하면 던진다(화면은 「확인하지 못했어요」로 보이고 결제를 막지 않는다).
 */
export async function listingPaid(listing: UsedListing, fetchAddressTxs: FetchAddressTxs, options: { siblings?: readonly UsedListing[]; mode?: PaidMode } = {}): Promise<ListingPaid> {
  if (!listing?.payTo || !listing.payProof || listing.giveaway) return { paid: false, complete: true };
  const { complete, txs } = await fetchAddressTxs(listing.payTo);
  const group = [listing, ...(options.siblings ?? []).filter(s => s && s.id !== listing.id && s.seller === listing.seller && s.payTo === listing.payTo)];
  const hit = assignPaidListings(group, txs, options.mode).get(listing.id);
  return hit ? { paid: true, txid: hit.txid, confirmed: hit.confirmed, complete } : { paid: false, complete };
}
