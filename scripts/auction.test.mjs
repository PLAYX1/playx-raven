// 경매(12-01) — 폰·웹 core/market/auction.ts(바이트 그대로 복사본)와 데스크탑 러스트(src-tauri/src/auction_desk.rs)가
// 같은 글·같은 서명·같은 정산 거래를 만드는지 묶는 공용 벡터.
//   node --test scripts/auction.test.mjs                 검사
//   node scripts/auction.test.mjs --write-vectors        벡터 다시 쓰기(러스트 시험이 include_str! 로 읽는다)
// 벡터의 비밀값은 시험 전용 고정 키(7 로 채운 32바이트, 끝 바이트만 다름)다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { build } from 'esbuild';

async function moduleAt(path) {
  const built = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
  return mod.exports;
}
const sha = p => createHash('sha256').update(readFileSync(p)).digest('hex');
const key = n => Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? n : 7));
const VECTORS = 'scripts/auction-vectors.json';
const PINNED = 'core/market/vendor-sha256.json';
const VENDORED = ['core/market/auction.ts', 'core/market/alerts.ts', ...['asset-amount', 'asset-name', 'assets', 'coin-select', 'fee', 'issue-builder', 'outbox', 'reconcile', 'script', 'transaction', 'tx-builder'].map(f => `core/wallet-offline/${f}.ts`)];

// nonce 를 고정한다(벡터가 매번 같게). core 는 globalThis.crypto.getRandomValues 로 nonce 를 만든다.
let fixedNonce = 3;
const realCrypto = globalThis.crypto;
Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { ...realCrypto, getRandomValues: (a) => { a.fill(fixedNonce); return a; }, subtle: realCrypto?.subtle } });

const au = await moduleAt('core/market/auction.ts');
const tx = await moduleAt('core/wallet-offline/transaction.ts');
const sc = await moduleAt('core/wallet-offline/script.ts');
const ob = await moduleAt('core/wallet-offline/outbox.ts');
const view = await moduleAt('src/auction-view.ts');

const hex = b => Buffer.from(b).toString('hex');
const seller = tx.keyAddress(key(1)), buyer = tx.keyAddress(key(2));
function parent(outputs) {
  const raw = tx.serializeWire({ version: 2, locktime: 0, inputs: [{ txid: 'ee'.repeat(32), vout: 0, script: new Uint8Array(), sequence: 0xffffffff }], outputs });
  return { raw, id: ob.transactionId(raw) };
}
function assetCoin(address, name, amount) {
  const script = sc.assetTransferScriptPubKey(address, name, amount), p = parent([{ sats: 0, script }]);
  return { txid: p.id, vout: 0, address, satoshis: 0, scriptPubKey: hex(script), confirmations: 3, rawTransaction: p.raw, assetName: name, assetAmount: amount };
}
function rvnCoin(address, sats, salt = 0) {
  const script = sc.addressToScriptPubKey(address), p = parent([{ sats: salt, script }, { sats, script }]);
  return { txid: p.id, vout: 1, address, satoshis: sats, scriptPubKey: hex(script), confirmations: 3, rawTransaction: p.raw };
}

function makeVectors() {
  const events = [];
  const sign = (body, k, at, n) => { fixedNonce = n; const e = au.signAuction(body, key(k), at); events.push({ ...e, _key: k }); return e; };
  const listing = sign({ type: 'listing', asset: 'PLAYX', description: '첫 묶음 "따옴표"\n줄바꿈', startSats: 100_000_000, closesAt: 1_796_100_000_000, txid: 'a1'.repeat(32), vout: 2, feeBps: 100, feeAddress: au.PLATFORM_ADDRESS, assetAmount: 0.5 }, 1, 1_796_083_200_000, 3);
  sign({ type: 'listing', asset: 'PLAYX#A1', description: '', startSats: 250_000_000, closesAt: 1_796_100_000_000, txid: 'a2'.repeat(32), vout: 0, feeBps: 100, feeAddress: au.PLATFORM_ADDRESS }, 1, 1_796_083_200_001, 4);
  sign({ type: 'listing', asset: 'PLAYX/GOLD', description: 'x', startSats: 100_000_000, closesAt: 1_796_100_000_000, txid: 'a3'.repeat(32), vout: 1, feeBps: 100, feeAddress: au.PLATFORM_ADDRESS, assetAmount: 0.0000015 }, 1, 1_796_083_200_002, 5);
  const bid = sign({ type: 'bid', auction: listing.id, amountSats: 500_000_000, funding: [{ txid: 'b1'.repeat(32), vout: 1 }], networkFeeSats: 400_000 }, 2, 1_796_083_300_000, 6);
  sign({ type: 'close', auction: listing.id, winningBid: bid.id, offer: '02000000' + '01' + 'c1'.repeat(32) + '00000000' + '00' + 'ffffffff' + '01' + '00e1f50500000000' + '00' + '00000000', lot: { txid: 'c2'.repeat(32), vout: 0 } }, 1, 1_796_200_000_000, 7);
  sign({ type: 'cancel', auction: listing.id }, 1, 1_796_200_000_001, 8);
  sign({ type: 'settlement', auction: listing.id, txid: 'd1'.repeat(32) }, 2, 1_796_200_000_002, 9);
  // 12-03: 새 수량형 등록은 feeBps 0 — 데스크탑(러스트 body_ok)도 같은 글을 받아야 한다.
  sign({ type: 'listing', asset: 'PLAYX', description: '이용료 없는 묶음', startSats: 100_000_000, closesAt: 1_796_100_000_000, txid: 'a4'.repeat(32), vout: 0, feeBps: 0, feeAddress: au.PLATFORM_ADDRESS, assetAmount: 2 }, 1, 1_796_083_200_003, 10);

  const templates = [];
  for (const [name, amount, price, fund, fee] of [['PLAYX', 1000, 5_000_000_000, 6_000_000_000, 400_000], ['PLAYX#A1', 1, 100_000_000, 101_400_500, 400_000], ['PLAYX/GOLD', 0.5, 123_456_789, 130_000_000, 1_000]]) {
    const asset = assetCoin(seller, name, amount), funding = [rvnCoin(buyer, fund, 7)];
    const terms = { asset, seller, price, buyer, funding, networkFee: fee, amount };
    const offer = au.makeAuctionOffer(terms, key(1));
    const checked = au.checkAuctionOffer(offer, terms);
    const unsigned = tx.serializeWire({ ...checked.tx, inputs: checked.tx.inputs.map(i => ({ ...i, script: new Uint8Array() })) });
    templates.push({ asset, seller, buyer, price, funding, networkFee: fee, amountUnits: Math.round(amount * 1e8), offer, unsigned, feeSats: checked.feeSats, changeSats: checked.changeSats });
  }
  return { note: 'scripts/auction.test.mjs 가 만든다 — 손으로 고치지 말 것', events, templates };
}

if (process.argv.includes('--write-vectors')) {
  writeFileSync(VECTORS, JSON.stringify(makeVectors(), null, 1) + '\n');
  writeFileSync(PINNED, JSON.stringify(Object.fromEntries(VENDORED.map(p => [p, sha(p)])), null, 1) + '\n');
  console.log('벡터를 썼다:', VECTORS, PINNED);
} else {
  test('벡터는 core 가 지금 만드는 것과 같다(러스트 시험이 이 파일을 본다)', () => {
    assert.deepEqual(JSON.parse(readFileSync(VECTORS, 'utf8')), JSON.parse(JSON.stringify(makeVectors())));
  });
  test('core 파일은 폰·웹 원본과 바이트가 같다', () => {
    const pinned = JSON.parse(readFileSync(PINNED, 'utf8'));
    for (const p of VENDORED) assert.equal(sha(p), pinned[p], `${p} 가 고정값과 다르다 — 원본에서 다시 복사하고 --write-vectors`);
    // 12-03 수량형 이용료 0(isUniqueLot·assetTradeFeeBps)은 폰·웹 claude/rv-btc-pay 에 있다 — 그 작업 트리와 비교한다.
    const origin = process.env.RV_WALLET_CHECKOUT || `${homedir()}/wt-rv-btc-pay`;
    if (!existsSync(`${origin}/core/market/auction.ts`)) { console.log(`SKIP 원본 비교: ${origin} 없음`); return; }
    for (const p of VENDORED) assert.equal(sha(p), sha(`${origin}/${p}`), `${p} 가 원본(${origin})과 다르다`);
  });
  test('core 가 데스크탑이 만든 경매 글을 받아들인다(서명 검증·다시 계산)', () => {
    const v = makeVectors();
    for (const e of v.events) { const { _key, ...event } = e; assert.equal(au.verifyAuction(event).id, e.id); }
    // 서버 순서대로 다시 계산: 등록 → 입찰 → 마감 뒤 낙찰 확정이 받아들여진다.
    const [listing] = v.events, bid = v.events.find(e => e.body.type === 'bid');
    const strip = ({ _key, ...e }) => e;
    let rows = au.applyAuctionEvent([], strip(listing), 1_796_083_200_000);
    rows = au.applyAuctionEvent(rows, strip(bid), 1_796_083_300_000);
    const views = au.auctionViews(rows);
    assert.equal(au.winner(views[0]).event.id, bid.id);
    assert.equal(au.nextBidSats(500_000_000), 600_000_000);
  });
  test('마감 시각(한국어): 자정 경계 — 0~5시는 「새벽」, 날짜는 실제 날짜', () => {
    const at = (d, h, m) => new Date(2026, 11, d, h, m).getTime();
    assert.equal(view.closeAtKo(at(3, 1, 13), at(2, 23, 50)), '내일 새벽 1시 13분 마감', '자정 전에 보는 01:13');
    assert.equal(view.closeAtKo(at(3, 1, 13), at(3, 0, 30)), '오늘 새벽 1시 13분 마감', '자정 지나 보는 01:13');
    assert.equal(view.closeAtKo(at(3, 0, 0), at(2, 21, 0)), '내일 새벽 0시 마감');
    assert.equal(view.closeAtKo(at(2, 15, 40), at(2, 9, 0)), '오늘 오후 3시 40분 마감');
    assert.equal(view.closeAtKo(at(2, 12, 5), at(2, 9, 0)), '오늘 오후 12시 5분 마감');
    assert.equal(view.closeAtKo(at(2, 20, 0), at(2, 9, 0)), '오늘 저녁 8시 마감');
    assert.equal(view.closeAtKo(at(5, 9, 30), at(2, 9, 0)), '12월 5일 오전 9시 30분 마감');
  });
  test('화면 글자(auction-view): 남은 시간·묶음·마감 임박 순', () => {
    assert.equal(view.timeLeft(30_000).text, '곧 마감');
    assert.equal(view.timeLeft(5 * 60_000).urgent, true);
    assert.equal(view.timeLeft(3 * 86_400_000 + 5).text, '3일 남음');
    assert.equal(view.timeLeft(0).ended, true);
    assert.equal(view.isUnique('PLAYX#1'), true);
    const v = makeVectors(), strip = ({ _key, ...e }) => e;
    let rows = []; for (const e of v.events.filter(e => e.body.type === 'listing')) rows = au.applyAuctionEvent(rows, strip(e), 1_796_083_300_000);
    const live = view.liveRow(rows, 1_796_090_000_000);
    assert.equal(live.length, 4);
    assert.ok(live.every((s, i) => i === 0 || live[i - 1].closesAt <= s.closesAt));
    assert.deepEqual(view.liveRow(rows, 1_796_200_000_000), [], '마감 뒤에는 줄이 비어야 한다(줄째 숨김)');
    assert.equal(view.summarize(au.auctionViews(rows)[0]).amount, 0.5);
  });
  test('12-03 수량형 자산 = 이용료 0 · 출력 없음 / 한 점(#) = 1%', () => {
    const v = makeVectors();
    const feeHex = hex(sc.addressToScriptPubKey(au.PLATFORM_ADDRESS));
    for (const t of v.templates) {
      const parsed = tx.parseWire(t.unsigned), name = t.asset.assetName, unique = au.isUniqueLot(name, t.amountUnits / 1e8);
      const feeOuts = parsed.outputs.filter(o => hex(o.script) === feeHex);
      if (unique) { assert.equal(t.feeSats, au.serviceFee(t.price, 100)); assert.equal(feeOuts.length, 1); assert.equal(feeOuts[0].sats, t.feeSats); }
      else { assert.equal(t.feeSats, 0, name); assert.equal(feeOuts.length, 0, `${name}: 이용료 출력이 없어야 한다`); }
    }
    assert.equal(au.assetTradeFeeBps('PLAYX#A1', 1), 100);
    assert.equal(au.assetTradeFeeBps('PLAYX', 1), 0);
    assert.equal(au.assetTradeFeeBps('#KYC', 1), 0, '자격 자산');
    assert.equal(au.listingFeeSats({ asset: 'PLAYX', assetAmount: 1000 }, 5_000_000_000), 0, '옛 수량형 등록(feeBps 100)도 정산은 0');
  });
  test('12-03 등록: 수량형 feeBps 0 받음 · 한 점 feeBps 0 거절 · 옛 수량형 feeBps 100 받음', () => {
    const base = { type: 'listing', description: '', startSats: 100_000_000, closesAt: 1_796_100_000_000, txid: 'a5'.repeat(32), vout: 0, feeAddress: au.PLATFORM_ADDRESS };
    assert.doesNotThrow(() => au.signAuction({ ...base, asset: 'PLAYX', feeBps: 0, assetAmount: 3 }, key(1), 1));
    assert.doesNotThrow(() => au.signAuction({ ...base, asset: 'PLAYX', feeBps: 100, assetAmount: 3 }, key(1), 1));
    assert.throws(() => au.signAuction({ ...base, asset: 'PLAYX#A1', feeBps: 0 }, key(1), 1));
  });
  test('12-03 옛 앱이 수량형에 1% 를 넣어 서명한 낙찰 제안은 LegacyOfferError(돈 안 나감)', () => {
    const asset = assetCoin(seller, 'PLAYX', 1000), funding = [rvnCoin(buyer, 6_000_000_000, 7)];
    const terms = { asset, seller, price: 5_000_000_000, buyer, funding, networkFee: 400_000, amount: 1000 };
    const now = tx.parseWire(au.makeAuctionOffer(terms, key(1)));
    const fee = au.serviceFee(terms.price, 100), total = funding[0].satoshis, rem = total - terms.price - fee - terms.networkFee;
    const old = { ...now, inputs: now.inputs.map(i => ({ ...i, script: new Uint8Array() })), outputs: [now.outputs[0], now.outputs[1], { sats: fee, script: sc.addressToScriptPubKey(au.PLATFORM_ADDRESS) }, { sats: rem, script: sc.addressToScriptPubKey(buyer) }] };
    const signed = tx.signWireInput(old, 0, Uint8Array.from(Buffer.from(asset.scriptPubKey, 'hex')), key(1), 0x81);
    assert.throws(() => au.checkAuctionOffer(tx.serializeWire(signed), terms), e => e.name === 'LegacyOfferError');
  });
}
