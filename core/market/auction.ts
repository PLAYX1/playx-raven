/** Noncustodial local auctions. The coordinator orders signed bids; it never signs funds.
 * Offline bids are proposals until this coordinator durably receives them before closing. */
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { secp256k1 } from '../crypto-backend';
import { bytesToHex as hex, hexToBytes as unhex, utf8Bytes as utf8 } from '../playx-asset-proof/crypto';
import { encodeBase58Check, isValidRvnAddressStrict } from '../wallet-offline/base58check';
import { validateAssetName } from '../wallet-offline/asset-name';
import { validatePublicCoin, transferScript, type PublicCoin } from '../wallet-offline/assets';
import { addressToScriptPubKey } from '../wallet-offline/script';
import { keyAddress, parseWire, serializeWire, signWireInput, verifyWireInput, type WireTransaction } from '../wallet-offline/transaction';
import { assertInputsAvailable } from '../wallet-offline/tx-builder';
import { amountToAssetUnits, MAX_ASSET_UNITS } from '../wallet-offline/asset-amount';
// Matches the existing PLAY X Raven shop.rs public payout and auction.rs rate.
export const PLATFORM_ADDRESS = 'RLFnbkjmf1VCVq7D9TZvRp7fv6W97rm2cB';
export const AUCTION_FEE_BPS = 100;
export const SWAP_FEE_BPS = 100;
/**
 * 12-03 대표 결정(법률 자문 두 곳 검토) — 「허용되는 것은 켜고, 금지되는 것은 끈다」.
 * 수량형(대체 가능) 레이븐코인 자산을 사고파는 데에는 이용료를 받지 않는다(특금법 — 가상자산 매매 중개로 볼 수 있다).
 * 한 점짜리(이름에 '#', 수량 정확히 1)만 지금처럼 1%(회색 지대 — 그대로 둔다). 물건·서비스 결제(상점·중고)는 이 규칙과 무관하다.
 */
export function isUniqueLot(asset: string, amount = 1): boolean {
  // '#' 로 시작하는 이름은 자격(Qualifier) 자산 — 한 점이 아니다(경매·판매 대상도 아니다, auctionableAsset).
  return typeof asset === 'string' && asset.includes('#') && !asset.startsWith('#') && amount === 1;
}
/** 자산 거래 한 건의 이용료 요율: 한 점 = AUCTION_FEE_BPS(1%), 수량형 = 0. */
export function assetTradeFeeBps(asset: string, amount = 1): number {
  return isUniqueLot(asset, amount) ? AUCTION_FEE_BPS : 0;
}
/** feeBps — 한 점(#)은 100. 수량형은 새 등록이 0 을 적는다(옛 등록의 100 도 읽지만 정산은 늘 assetTradeFeeBps 로 — 수량형은 0).
 * assetAmount = 한 묶음 수량 Q(자산 표시 수량, 소수 8자리 이내). 없는 옛 등록은 1(한 점). 한 묶음 전량을 한 사람이 낙찰한다. */
export type Listing = { type: 'listing'; asset: string; description: string; startSats: number; closesAt: number; txid: string; vout: number; feeBps: 0 | 100; feeAddress: string; assetAmount?: number };
export type Bid = { type: 'bid'; auction: string; amountSats: number; funding: { txid: string; vout: number }[]; networkFeeSats: number };
/** lot = 「다음 분에게 넘기기」 때 새로 담은 묶음 자리. 첫 낙찰 확정에는 없다(등록 자리 그대로). */
export type Close = { type: 'close'; auction: string; winningBid: string; offer: string; lot?: { txid: string; vout: number } };
export type Cancel = { type: 'cancel'; auction: string; txid?: string };
export type Settlement = { type: 'settlement'; auction: string; txid: string };
export type AuctionBody = Listing | Bid | Close | Cancel | Settlement;
export type AuctionEvent = { version: 1; id: string; address: string; publicKey: string; createdAt: number; nonce: string; body: AuctionBody; signature: string };
export type ReceivedEvent = { event: AuctionEvent; receivedAt: number; sequence: number };
/** close = 마지막(지금 유효한) 낙찰 확정. closes = 접수 순서대로 전부(차점자 승계가 있으면 둘 이상). */
export type AuctionView = { listing: ReceivedEvent; bids: ReceivedEvent[]; close?: ReceivedEvent; closes: ReceivedEvent[]; cancel?: ReceivedEvent; settlement?: ReceivedEvent };
/** 낙찰 확정 접수부터 결제 기한. 넘기면 판매자가 차점자에게 넘길 수 있다. */
export const PAY_WINDOW_MS = 24 * 3_600_000;
/** 이 시각 뒤에 서명한 등록부터 「같은 자리 다시 올리기」를 끝난 경매까지 막는다(그 전 기록은 다시 계산해도 같은 결과가 나오게 둔다). */
export const LOT_RULE_SINCE = 1_796_083_200_000; // 2026-12-01T00:00:00Z
/** 경매에 올릴 수 있는 이름: 한 점(#) · 수량 있는 자산(MAIN·SUB). 관리권(!)·제한($)·자격(#로 시작)·메시지 채널(~)은 아니다. */
export function auctionableAsset(name: unknown): name is string {
  if (typeof name !== 'string' || !name || name.endsWith('!') || name.startsWith('$') || name.startsWith('#') || name.startsWith('~')) return false;
  try { validateAssetName(name); return true; } catch { return false; }
}
/** 한 묶음 수량. 옛 등록(필드 없음)은 1. */
export const lotAmount = (listing: Pick<Listing, 'assetAmount'>): number => listing.assetAmount ?? 1;
/** 수량 Q 가 그 자산의 소수 자릿수(units)에 맞는지. 맞으면 null, 아니면 한국어 문구. 정수 스케일 10^8 에서 10^(8-units) 의 배수여야 한다. */
export function lotAmountProblem(amount: unknown, units?: number): string | null {
  let scaled: bigint;
  try { if (typeof amount !== 'number') throw new Error(); scaled = amountToAssetUnits(amount); } catch { return '수량을 확인해 주세요.'; }
  if (scaled <= 0n || scaled > MAX_ASSET_UNITS) return '수량을 확인해 주세요.';
  if (units !== undefined) {
    if (!Number.isInteger(units) || units < 0 || units > 8) return '수량을 확인해 주세요.';
    if (scaled % 10n ** BigInt(8 - units) !== 0n) return units === 0 ? '이 자산은 정수 개수로만 올릴 수 있어요.' : '이 자산은 소수 {0}자리까지만 나눌 수 있어요.';
  }
  return null;
}
const sameAmount = (a: number | undefined, b: number) => a !== undefined && lotAmountProblem(a) === null && amountToAssetUnits(a) === amountToAssetUnits(b);
const ID = /^[a-f0-9]{64}$/;
const sats = (n: unknown, minimum = 0) => typeof n === 'number' && Number.isSafeInteger(n) && n >= minimum && n <= 2_100_000_000_000_000_000 && BigInt(n) <= BigInt(Number.MAX_SAFE_INTEGER);
function canonical(e: Omit<AuctionEvent, 'id' | 'signature'>) { return utf8(JSON.stringify(['RavenVault auction v1', e.version, e.address, e.publicKey, e.createdAt, e.nonce, e.body])); }
function validateBody(body: AuctionBody) {
  if (!body || typeof body !== 'object') throw new Error('경매 코드를 다시 읽어 주세요.');
  if (body.type === 'listing') {
    validateAssetName(body.asset);
    if (!auctionableAsset(body.asset) || (body.assetAmount !== undefined && lotAmountProblem(body.assetAmount) !== null) || (body.asset.includes('#') && lotAmount(body) !== 1) || typeof body.description !== 'string' || utf8(body.description).length > 2000 || !sats(body.startSats, 100_000_000) || !Number.isSafeInteger(body.closesAt) || body.closesAt < 1 || !ID.test(body.txid) || !Number.isInteger(body.vout) || body.vout < 0 || body.vout > 0xffffffff || !(body.feeBps === AUCTION_FEE_BPS || (body.feeBps === 0 && !body.asset.includes('#'))) || body.feeAddress !== PLATFORM_ADDRESS) throw new Error('자산·수량·시작가·마감 시각·수수료를 확인해 주세요.');
  } else {
    if (!ID.test(body.auction)) throw new Error('같은 경매의 코드인지 확인해 주세요.');
    if (body.type === 'bid') {
      if (!sats(body.amountSats, 100_000_000) || !sats(body.networkFeeSats, 1000) || body.networkFeeSats > 100000000 || !Array.isArray(body.funding) || body.funding.length < 1 || body.funding.length > 50 || body.funding.some(c => !c || !ID.test(c.txid) || !Number.isInteger(c.vout) || c.vout < 0 || c.vout > 0xffffffff) || new Set(body.funding.map(c => `${c.txid}:${c.vout}`)).size !== body.funding.length) throw new Error('입찰 금액과 사용할 RVN을 확인해 주세요.');
    }
    else if (body.type === 'close') { if (!ID.test(body.winningBid) || typeof body.offer !== 'string' || body.offer.length > 20000 || (body.lot !== undefined && (!body.lot || !ID.test(body.lot.txid) || !Number.isInteger(body.lot.vout) || body.lot.vout < 0 || body.lot.vout > 0xffffffff))) throw new Error('낙찰 제안을 확인해 주세요.'); parseWire(body.offer); }
    else if (body.type === 'settlement') { if (!ID.test(body.txid)) throw new Error('정산 거래 번호를 확인해 주세요.'); }
    else if (body.type === 'cancel') { if (body.txid !== undefined && !ID.test(body.txid)) throw new Error('제안 회수 거래 번호를 확인해 주세요.'); }
    else throw new Error('지원하지 않는 경매 코드입니다.');
  }
}
export function signAuction(body: AuctionBody, key: Uint8Array, now = Date.now()): AuctionEvent {
  validateBody(body);
  const event = { version: 1 as const, address: keyAddress(key), publicKey: hex(secp256k1.pointFromScalar(key, true)!), createdAt: now, nonce: hex(globalThis.crypto.getRandomValues(new Uint8Array(16))), body };
  const hash = sha256(canonical(event)); return { ...event, id: hex(hash), signature: hex(secp256k1.sign(hash, key)) };
}
export function verifyAuction(value: unknown): AuctionEvent {
  const e = value as AuctionEvent;
  if (!e || e.version !== 1 || !ID.test(e.id) || !/^[a-f0-9]{128}$/.test(e.signature) || !/^(02|03)[a-f0-9]{64}$/.test(e.publicKey) || !/^[a-f0-9]{32}$/.test(e.nonce) || !Number.isSafeInteger(e.createdAt) || e.createdAt < 0) throw new Error('경매 서명 형식이 올바르지 않습니다.');
  validateBody(e.body);
  const pub = unhex(e.publicKey), hash = sha256(canonical(e));
  if (encodeBase58Check(0x3c, ripemd160(sha256(pub))) !== e.address || hex(hash) !== e.id || !secp256k1.verify(hash, pub, unhex(e.signature))) throw new Error('경매 서명을 확인하지 못했습니다. 원본 QR을 다시 읽어 주세요.');
  return e;
}
export function nextBidSats(current: number): number {
  if (!sats(current, 100_000_000)) throw new Error('현재 입찰 금액을 확인해 주세요.');
  const step = ((BigInt(current) + 1_999_999_999n) / 2_000_000_000n) * 100_000_000n;
  const next = BigInt(current) + step;
  if (next > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('입찰 상한입니다.'); return Number(next);
}
/** bps 를 꼭 넘긴다 — 자산 거래는 assetTradeFeeBps·listingFeeSats 로(수량형 0). 기본값 1% 를 두지 않는다. */
export function serviceFee(price: number, bps: number): number {
  if (!sats(price, 100_000_000) || ![0, SWAP_FEE_BPS, AUCTION_FEE_BPS].includes(bps)) throw new Error('수수료 계산 금액을 확인해 주세요.');
  if (bps === 0) return 0;
  return Number((BigInt(price) * BigInt(bps) + 5000n) / 10000n);
}
/** 경매 한 건의 이용료(사토시) — 등록에 적힌 feeBps 가 아니라 자산 종류로 정한다(옛 수량형 등록의 feeBps:100 도 0). */
export function listingFeeSats(listing: Pick<Listing, 'asset' | 'assetAmount'>, price: number): number {
  return serviceFee(price, assetTradeFeeBps(listing.asset, lotAmount(listing)));
}
/** 인정되는 입찰(마감 전 접수·시작가 이상) — 높은 값 먼저, 같으면 먼저 접수. */
function rankedBids(view: AuctionView): ReceivedEvent[] {
  const listing = verifyAuction(view.listing.event).body;
  if (listing.type !== 'listing') throw new Error('경매 등록 기록이 아닙니다.');
  return view.bids.filter(row => { const e = verifyAuction(row.event); return e.body.type === 'bid' && e.body.auction === view.listing.event.id && e.body.amountSats >= listing.startSats && row.receivedAt < listing.closesAt; })
    .sort((a, b) => (b.event.body as Bid).amountSats - (a.event.body as Bid).amountSats || a.sequence - b.sequence);
}
export function winner(view: AuctionView): ReceivedEvent | undefined { return rankedBids(view)[0]; }
/** 지금 결제할 차례인 입찰: 마지막 낙찰 확정이 가리키는 입찰. 확정 전이면 최고 입찰. */
export function currentWinner(view: AuctionView): ReceivedEvent | undefined {
  if (!view.close) return winner(view);
  const id = (view.close.event.body as Close).winningBid;
  return view.bids.find(r => r.event.id === id);
}
/** 다음 분: 이미 낙찰 확정을 받은 주소를 뺀 가장 높은 입찰(한 주소는 자기 최고 입찰 하나만). */
export function nextInLine(view: AuctionView): ReceivedEvent | undefined {
  const offered = new Set(view.closes.map(c => view.bids.find(r => r.event.id === (c.event.body as Close).winningBid)?.event.address).filter(Boolean));
  return rankedBids(view).find(r => !offered.has(r.event.address));
}
/** 결제 기한(마지막 낙찰 확정 접수 + 24시간). 확정 전이면 null. */
export const payDeadline = (view: AuctionView): number | null => view.close ? view.close.receivedAt + PAY_WINDOW_MS : null;
/** 지금 경매 자산이 있는 자리: 마지막으로 새로 담은 묶음, 없으면 등록 자리. */
export function lotOutpoint(view: AuctionView): { txid: string; vout: number } {
  for (let i = view.closes.length - 1; i >= 0; i--) { const lot = (view.closes[i].event.body as Close).lot; if (lot) return { txid: lot.txid, vout: lot.vout }; }
  const l = view.listing.event.body as Listing; return { txid: l.txid, vout: l.vout };
}
/** 경매가 쓴 모든 자리(등록 자리 + 넘기면서 새로 담은 묶음). 같은 자리를 다시 쓰면 옛 낙찰 서명이 되살아난다. */
export function usedOutpoints(view: AuctionView): string[] {
  const l = view.listing.event.body as Listing;
  return [`${l.txid}:${l.vout}`, ...view.closes.map(c => (c.event.body as Close).lot).filter((x): x is { txid: string; vout: number } => !!x).map(x => `${x.txid}:${x.vout}`)];
}
export function applyAuctionEvent(rows: readonly ReceivedEvent[], event: AuctionEvent, now: number): ReceivedEvent[] {
  verifyAuction(event);
  if (rows.some(r => r.event.id === event.id)) return [...rows];
  if (rows.length >= 10000 || event.createdAt > now + 60_000) throw new Error('경매 보관 한도 또는 기기 시각을 확인해 주세요.');
  if (event.body.type === 'listing') {
    if (event.body.closesAt <= now || event.body.closesAt > now + 30 * 86400000) throw new Error('마감은 지금부터 30일 이내로 정해 주세요.');
    const at = `${event.body.txid}:${event.body.vout}`;
    for (const view of auctionViews(rows)) {
      if (!usedOutpoints(view).includes(at)) continue;
      if (!view.cancel && !view.settlement) throw new Error('이 자산은 이미 경매에 올라와 있습니다.');
      // 끝난 경매의 자리를 다시 쓰면 옛 낙찰 서명이 그 자리에 그대로 살아 있다 → 새 묶음으로만 다시 올린다.
      if (view.close || event.createdAt >= LOT_RULE_SINCE) throw new Error('이 묶음은 이미 경매에 쓰였어요. 새 묶음으로 다시 올려 주세요.');
    }
  } else {
    const body = event.body, view = auctionViews(rows).find(v => v.listing.event.id === body.auction);
    if (!view || view.cancel || view.settlement) throw new Error('종료된 경매이거나 등록 기록이 없습니다.');
    const listing = view.listing.event.body as Listing;
    if (body.type === 'bid') {
      const top = winner(view), minimum = top ? nextBidSats((top.event.body as Bid).amountSats) : listing.startSats;
      if (view.close || now >= listing.closesAt || event.address === view.listing.event.address || body.amountSats < minimum) throw new Error('마감 시각과 다음 최소 입찰 금액을 확인해 주세요.');
    } else if (body.type === 'close') {
      if (!view.close) {
        const top = winner(view);
        if (event.address !== view.listing.event.address || now < listing.closesAt || !top || top.event.id !== body.winningBid || body.lot) throw new Error('마감 후 접수된 최고 입찰로만 낙찰 제안을 만들 수 있습니다.');
      } else {
        // 다음 분에게 넘기기: 결제 기한이 지난 뒤, 아직 제안받지 않은 가장 높은 입찰자에게, 새로 담은 묶음으로만.
        const next = nextInLine(view), lot = body.lot, used = new Set(auctionViews(rows).flatMap(usedOutpoints));
        if (event.address !== view.listing.event.address || now < view.close.receivedAt + PAY_WINDOW_MS || !next || next.event.id !== body.winningBid || !lot || used.has(`${lot.txid}:${lot.vout}`)) throw new Error('결제 기한이 지난 뒤 다음 분에게 새 묶음으로만 넘길 수 있어요.');
      }
    } else if (body.type === 'cancel') {
      if (event.address !== view.listing.event.address || view.close && !body.txid) throw new Error('서명된 낙찰 제안은 취소 글만으로 무효화할 수 없습니다.');
    } else if (!view.close || event.address !== currentWinner(view)?.event.address) throw new Error('낙찰자만 정산 기록을 등록할 수 있습니다.');
  }
  return [...rows, { event, receivedAt: now, sequence: rows.length ? Math.max(...rows.map(r => r.sequence)) + 1 : 1 }];
}
export function auctionViews(rows: readonly ReceivedEvent[]): AuctionView[] {
  const views = new Map<string, AuctionView>();
  for (const row of rows) {
    const body = row.event.body;
    if (body.type === 'listing') views.set(row.event.id, { listing: row, bids: [], closes: [] });
    else { const view = views.get(body.auction); if (!view) continue; if (body.type === 'bid') view.bids.push(row); else if (body.type === 'close') { view.closes.push(row); view.close = row; } else if (body.type === 'cancel') view.cancel = row; else view.settlement = row; }
  }
  return [...views.values()];
}
/** 제안 하나로 팔 수 있는 것: 정확히 amount 개(기본 1)가 든 작품(#)이나 수량 자산. 관리권(!)·자격(#로 시작)·제한($)·메시지(~) 자산은 아니다. 한 점(#)은 1개뿐. */
export function sellableOne(coin: PublicCoin, amount = 1): boolean {
  const name = coin.assetName;
  return auctionableAsset(name) && (!name.includes('#') || amount === 1) && sameAmount(coin.assetAmount, amount);
}
export function makeSellOffer(coin: PublicCoin, seller: string, price: number, key: Uint8Array): string {
  validatePublicCoin(coin);
  if (!sellableOne(coin) || coin.address !== keyAddress(key) || seller !== coin.address || !sats(price, 100_000_000)) throw new Error('한 장짜리 작품·티켓과 판매 주소를 확인해 주세요.');
  const tx: WireTransaction = { version: 2, locktime: 0, inputs: [{ ...coin, script: new Uint8Array(), sequence: 0xffffffff }], outputs: [{ sats: price, script: addressToScriptPubKey(seller) }] };
  return serializeWire(signWireInput(tx, 0, unhex(coin.scriptPubKey), key, 0x83));
}
export function checkSellOffer(raw: string, coin: PublicCoin, seller: string, price: number): WireTransaction {
  validatePublicCoin(coin); const tx = parseWire(raw);
  if (tx.version !== 2 || tx.locktime !== 0 || tx.inputs.length !== 1 || tx.outputs.length !== 1 || tx.inputs[0].sequence !== 0xffffffff || tx.inputs[0].txid !== coin.txid || tx.inputs[0].vout !== coin.vout || tx.outputs[0].sats !== price || hex(tx.outputs[0].script) !== hex(addressToScriptPubKey(seller)) || !verifyWireInput(tx, 0, unhex(coin.scriptPubKey), 0x83) || !sellableOne(coin)) throw new Error('자산·판매 대금·판매자 서명이 경매 조건과 다릅니다.');
  return tx;
}
export function completeSellOffer(options: { offer: string; asset: PublicCoin; seller: string; price: number; buyer: string; funding: PublicCoin[]; networkFee: number; reserved: ReadonlySet<string>; key: Uint8Array }) {
  // 이용료는 자산 종류로만 정한다: 한 점(#) 1% · 수량형 0(이용료 출력 없음).
  const o = options, tx = checkSellOffer(o.offer, o.asset, o.seller, o.price), fee = serviceFee(o.price, assetTradeFeeBps(o.asset.assetName!, 1));
  if (o.buyer !== keyAddress(o.key) || !isValidRvnAddressStrict(o.buyer) || !Number.isSafeInteger(o.networkFee) || o.networkFee < 1000) throw new Error('구매 지갑과 수수료를 확인해 주세요.');
  o.funding.forEach(validatePublicCoin); assertInputsAvailable([o.asset, ...o.funding], o.reserved);
  if (!o.funding.length || o.funding.some(c => c.assetName || c.address !== o.buyer)) throw new Error('구매자 지갑의 RVN만 사용할 수 있습니다.');
  const total = o.asset.satoshis + o.funding.reduce((n, c) => n + c.satoshis, 0), changeSats = total - o.price - fee - o.networkFee;
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(changeSats) || changeSats < 0) throw new Error('낙찰가와 수수료를 낼 RVN이 부족합니다.');
  tx.inputs.push(...o.funding.map(c => ({ ...c, script: new Uint8Array(), sequence: 0xffffffff })));
  tx.outputs.push({ sats: 0, script: transferScript(o.buyer, o.asset.assetName!, 1) });
  if (fee > 0) tx.outputs.push({ sats: fee, script: addressToScriptPubKey(PLATFORM_ADDRESS) });
  if (changeSats >= 1000) tx.outputs.push({ sats: changeSats, script: addressToScriptPubKey(o.buyer) });
  let signed = tx;
  for (let i = 0; i < o.funding.length; i++) signed = signWireInput(signed, i + 1, unhex(o.funding[i].scriptPubKey), o.key);
  if (!verifyWireInput(signed, 0, unhex(o.asset.scriptPubKey), 0x83)) throw new Error('판매자 서명이 유지되지 않았습니다.');
  return { hex: serializeWire(signed), changeSats: changeSats >= 1000 ? changeSats : 0, feeSats: fee, networkFee: o.networkFee + (changeSats < 1000 ? changeSats : 0) };
}
/** amount = 한 묶음 수량 Q(기본 1). 그 자리에 정확히 Q개가 있어야 하고, 낙찰자에게 Q개 전부가 간다. */
export type AuctionTerms = { asset: PublicCoin; seller: string; price: number; buyer: string; funding: PublicCoin[]; networkFee: number; amount?: number };
/** Winner, seller proceeds, service fee AND change are committed by the seller.
 * ALL|ANYONECANPAY adds the buyer inputs without permitting any output change.
 * A RIP15 SINGLE offer cannot enforce these auction terms and is not accepted here. */
function auctionTemplate(o: AuctionTerms) {
  validatePublicCoin(o.asset); o.funding.forEach(validatePublicCoin);
  assertInputsAvailable([o.asset, ...o.funding], new Set());
  const amount = o.amount ?? 1;
  if (!sellableOne(o.asset, amount) || o.asset.address !== o.seller || o.buyer === o.seller || !isValidRvnAddressStrict(o.buyer) || !o.funding.length || o.funding.length > 50 || o.funding.some(c => c.assetName || c.address !== o.buyer) || !sats(o.networkFee, 1000) || o.networkFee > 100000000) throw new Error('낙찰자·판매자·구매 자금을 다시 확인해 주세요.');
  // 수량형 묶음은 이용료 0 — 이용료 출력 자체를 만들지 않는다. 한 점(#)만 1%.
  const fee = serviceFee(o.price, assetTradeFeeBps(o.asset.assetName!, amount)), total = o.asset.satoshis + o.funding.reduce((n, c) => n + c.satoshis, 0), remainder = total - o.price - fee - o.networkFee;
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(remainder) || remainder < 0) throw new Error('낙찰가와 수수료를 낼 RVN이 부족합니다.');
  const changeSats = remainder >= 1000 ? remainder : 0;
  const tx: WireTransaction = { version: 2, locktime: 0, inputs: [{ ...o.asset, script: new Uint8Array(), sequence: 0xffffffff }], outputs: [
    { sats: o.price, script: addressToScriptPubKey(o.seller) },
    { sats: 0, script: transferScript(o.buyer, o.asset.assetName!, amount) },
    ...(fee > 0 ? [{ sats: fee, script: addressToScriptPubKey(PLATFORM_ADDRESS) }] : []),
    ...(changeSats ? [{ sats: changeSats, script: addressToScriptPubKey(o.buyer) }] : []),
  ] };
  return { tx, feeSats: fee, changeSats, networkFee: o.networkFee + remainder - changeSats };
}
/** 옛 앱(12-03 전)이 수량형에도 1% 이용료 출력을 넣어 서명한 낙찰 제안 — 지금 규칙(수량형 0)으로는 받을 수 없다. */
export class LegacyOfferError extends Error {
  constructor() { super('판매자 앱이 옛 버전이라 수량형 자산에도 이용료 1%를 넣어 서명했어요. 판매자에게 앱 업데이트 후 낙찰 제안을 다시 보내 달라고 해 주세요.'); this.name = 'LegacyOfferError'; }
}
/** 옛 규칙의 모양: [판매자, 자산, 이용료 1%, 거스름(옛 계산)] — 알아보기만 하고 받지는 않는다. */
function legacyFungibleTemplate(o: AuctionTerms, now: WireTransaction): WireTransaction {
  const fee = serviceFee(o.price, AUCTION_FEE_BPS), total = o.asset.satoshis + o.funding.reduce((n, c) => n + c.satoshis, 0), remainder = total - o.price - fee - o.networkFee;
  const outputs = [now.outputs[0], now.outputs[1], { sats: fee, script: addressToScriptPubKey(PLATFORM_ADDRESS) }, ...(remainder >= 1000 ? [{ sats: remainder, script: addressToScriptPubKey(o.buyer) }] : [])];
  return { ...now, outputs };
}
export function makeAuctionOffer(o: AuctionTerms, key: Uint8Array): string {
  if (o.seller !== keyAddress(key)) throw new Error('판매자 지갑을 다시 열어 주세요.');
  return serializeWire(signWireInput(auctionTemplate(o).tx, 0, unhex(o.asset.scriptPubKey), key, 0x81));
}
export function checkAuctionOffer(offer: string, o: AuctionTerms) {
  const expected = auctionTemplate(o), tx = parseWire(offer);
  const bare = serializeWire({ ...tx, inputs: tx.inputs.map(i => ({ ...i, script: new Uint8Array() })) });
  if (verifyWireInput(tx, 0, unhex(o.asset.scriptPubKey), 0x81) && bare !== serializeWire(expected.tx) && expected.feeSats === 0 && bare === serializeWire(legacyFungibleTemplate(o, expected.tx))) throw new LegacyOfferError();
  if (!verifyWireInput(tx, 0, unhex(o.asset.scriptPubKey), 0x81) || bare !== serializeWire(expected.tx)) throw new Error('낙찰자·대금·이용료·거스름돈이 서명된 경매 조건과 다릅니다.');
  return { ...expected, tx };
}
export function completeAuctionOffer(offer: string, o: AuctionTerms, key: Uint8Array, reserved: ReadonlySet<string>) {
  if (o.buyer !== keyAddress(key)) throw new Error('낙찰자 지갑을 다시 열어 주세요.');
  assertInputsAvailable([o.asset, ...o.funding], reserved);
  const result = checkAuctionOffer(offer, o); let tx = result.tx;
  tx.inputs.push(...o.funding.map(c => ({ ...c, script: new Uint8Array(), sequence: 0xffffffff })));
  for (let at = 0; at < o.funding.length; at++) tx = signWireInput(tx, at + 1, unhex(o.funding[at].scriptPubKey), key);
  if (!verifyWireInput(tx, 0, unhex(o.asset.scriptPubKey), 0x81)) throw new Error('판매자 서명이 유지되지 않았습니다.');
  return { hex: serializeWire(tx), feeSats: result.feeSats, changeSats: result.changeSats, networkFee: result.networkFee };
}
export function auctionQR(event: AuctionEvent): string { verifyAuction(event); return 'ravenvault://auction?v=1&data=' + encodeURIComponent(JSON.stringify(event)); }
export function readAuctionQR(raw: string): AuctionEvent { const prefix = 'ravenvault://auction?v=1&data='; if (!raw.startsWith(prefix) || raw.length > 60000) throw new Error('경매 QR을 다시 읽어 주세요.'); return verifyAuction(JSON.parse(decodeURIComponent(raw.slice(prefix.length)))); }
