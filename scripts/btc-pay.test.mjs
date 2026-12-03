// 12-03 결제 QR(물건·서비스) — core/market/btc-pay.ts · src/pay-qr-store.ts.
//   node --test scripts/btc-pay.test.mjs
// QR 형식은 폰·웹 정본(ravenvault 저장소 core/market/btc-pay.ts)과 바이트까지 같아야 한다 — 정본 작업 트리가 있으면 서로 만들고 읽어 본다
//   (RV_PHONE_REPO, 기본 ~/wt-rv-btc-pay).
// 🔴 실제 열쇠·네트워크 없음. BIP84 공개 시험 벡터 주소 · 가짜 txid 만.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
async function moduleAt(code, dir = root) {
  const built = await build({ stdin: { contents: code, resolveDir: dir, loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', absWorkingDir: dir });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(join(dir, 'x.js')), mod.exports, mod);
  return mod.exports;
}
const mem = new Map();
globalThis.localStorage = { getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
const P = await moduleAt(`export * from './core/market/btc-pay.ts'; export { estimateVbytes } from './core/btc/rules.ts'; export { accountFromXpub } from './core/btc/derive.ts';`);
const S = await moduleAt(`export * from './src/pay-qr-store.ts';`);

const SELLER = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const OP = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g'; // 시험 주입 전용(공개 벡터 주소) — 앱의 운영자 주소가 아니다
const RVN = 'RXissueAssetXXXXXXXXXXXXXXXXXhhZGt';
const T0 = 1_796_000_000_000;
const id = n => n.toString(16).padStart(2, '0').repeat(32);

test('🔴 운영자 BTC 주소 = 대표가 정한 메인넷 P2WPKH · 없거나 틀리면(주입) BTC 결제를 만들지도 계획하지도 않는다', () => {
  assert.equal(P.PLATFORM_BTC_ADDRESS, 'bc1qqsc58exv8mghyytn74y06393ycvhgnr6x9q27h');
  assert.equal(P.btcPayReady('main'), true, '출시판은 상수로 열린다');
  assert.equal(P.btcPayReady('main', null), true, 'null → 상수');
  assert.equal(P.operatorBtcAddress('main').address, 'bc1qqsc58exv8mghyytn74y06393ycvhgnr6x9q27h');
  assert.equal(P.btcPayReady('test'), false, '메인넷 주소는 시험넷에서 안 열린다');
  const NONE = 'TODO-OWNER-SETS-BC1Q-FEE-ADDRESS'; // 주입: 주소가 아닌 값
  const TAPROOT = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'; // 주입: P2WPKH 아님
  for (const bad of [NONE, TAPROOT, '']) assert.equal(P.btcPayReady('main', bad), false, bad);
  assert.throws(() => P.makePayRequest({ kind: 'goods', title: '커피', btc: { payTo: SELLER, sats: 50_000 } }, { now: T0, operator: NONE }), e => e.problem === 'no-operator-address');
  assert.throws(() => P.planBtcOrderPayment({ order: { payTo: SELLER, priceSats: 50_000 }, net: 'main', utxos: [], feeRate: 2, changeIndex: 0, operator: NONE }), e => e.problem === 'no-operator-address');
  // RVN 만이면 운영자 BTC 주소와 상관없다.
  assert.ok(P.makePayRequest({ kind: 'goods', title: '커피', rvn: { payTo: RVN, sats: 1_000_000_000 } }, { now: T0 }).rvn);
});

test('QR 형식 — 정본 필드 · 만료 · 토큰 · 한도 · 모르는 필드', () => {
  const r = P.makePayRequest({ kind: 'service', title: '  레슨 1회  ', rvn: { payTo: RVN, sats: 1_000_000_000 }, btc: { payTo: SELLER, sats: 100_000 } }, { now: T0, ref: '0123456789abcdef', operator: OP });
  assert.deepEqual(r, { v: 1, kind: 'service', title: '레슨 1회', ref: '0123456789abcdef', exp: T0 + 30 * 60_000, rvn: { payTo: RVN, sats: 1_000_000_000 }, btc: { payTo: SELLER, sats: 100_000 } });
  const text = P.payRequestText(r);
  assert.ok(text.startsWith('ravenvault://pay?v=1&d=') && text.length <= 3000);
  assert.deepEqual(P.readPayRequest(text, 'main', T0), r);
  assert.throws(() => P.readPayRequest(text, 'main', r.exp), e => e.problem === 'expired', '만료 시각이면 열지 않는다');
  assert.throws(() => P.makePayRequest({ kind: 'goods', title: 'x', btc: { payTo: SELLER, sats: 100_001 } }, { operator: OP }), e => e.problem === 'over-limit');
  // 토큰 주문: btc 를 버린다(RVN 만) · RVN 없으면 거절.
  const tok = P.checkPayRequest({ ...r, asset: 'PLAYX#A1' });
  assert.equal(tok.btc, undefined);
  assert.throws(() => P.checkPayRequest({ ...r, rvn: undefined, asset: 'PLAYX' }), e => e.problem === 'token');
  // 모르는 필드는 버린다 · 읽기는 한도 넘는 BTC 도 받지만 BTC 고르기는 숨긴다.
  const big = P.checkPayRequest({ ...r, btc: { payTo: SELLER, sats: 200_000 }, extra: 1 });
  assert.equal(big.extra, undefined);
  assert.equal(P.btcOffered(big), false);
  assert.equal(P.btcOverLimit(big), true);
  for (const bad of [{ ...r, v: 2 }, { ...r, ref: 'ABCDEF0123456789' }, { ...r, title: 'a‮b' }, { ...r, title: 'x'.repeat(81) }, { ...r, exp: 0 }, { ...r, rvn: undefined, btc: undefined }, { ...r, btc: { payTo: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', sats: 1 } }]) {
    assert.throws(() => P.checkPayRequest(bad), undefined, JSON.stringify(bad).slice(0, 60));
  }
  assert.throws(() => P.readPayRequest('bitcoin:' + SELLER), /결제 QR이 아니에요/);
});

test('폰·웹 정본과 QR 이 바이트까지 같다(만들기 ↔ 읽기 양쪽)', async (t) => {
  const phone = process.env.RV_PHONE_REPO || join(homedir(), 'wt-rv-btc-pay');
  if (!existsSync(join(phone, 'core/market/btc-pay.ts')) || !existsSync(join(phone, 'node_modules'))) { t.skip('정본 작업 트리 없음'); return; }
  const F = await moduleAt(`export * from './core/market/btc-pay.ts';`, phone);
  const input = { kind: 'goods', title: '고구마 1kg · "특"', rvn: { payTo: RVN, sats: 1_234_567_890 }, btc: { payTo: SELLER, sats: 55_555 } };
  // 운영자 주소는 시험 주입(정본도 같은 opts.operator).
  const mine = P.makePayRequest(input, { now: T0, ref: 'a1b2c3d4e5f60718', operator: OP });
  const theirs = F.makePayRequest(input, { now: T0, ref: 'a1b2c3d4e5f60718', operator: OP });
  assert.deepEqual(mine, theirs);
  assert.equal(P.payRequestText(mine), F.payRequestText(theirs), '같은 글자');
  assert.deepEqual(F.readPayRequest(P.payRequestText(mine), 'bitcoin', T0), mine, '데스크탑 QR → 폰이 읽는다');
  assert.deepEqual(P.readPayRequest(F.payRequestText(theirs), 'main', T0), theirs, '폰 QR → 데스크탑이 읽는다');
  // 나누기도 같다.
  for (const sats of [150_000, 99_999_999, 100_000_000, 1_000_000_000, 123_456_789_012]) {
    const a = P.rvnPaySplit({ rvn: { payTo: RVN, sats } }), b = F.rvnPaySplit({ ...theirs, rvn: { payTo: RVN, sats } });
    assert.deepEqual([a.toSeller, a.devFee, a.total], [b.toSeller, b.devFee, b.total], `rvn ${sats}`);
  }
  for (const sats of [1_000, 54_599, 54_600, 100_000]) assert.deepEqual(P.btcFeeSplit(sats), F.btcFeeSplit(sats), `btc ${sats}`);
  assert.equal(P.PAY_QR_PREFIX, F.PAY_QR_PREFIX);
  assert.equal(P.PAY_QR_TTL_MS, F.PAY_QR_TTL_MS);
  assert.equal(P.PLATFORM_BTC_ADDRESS, F.PLATFORM_BTC_ADDRESS);
});

test('이용료 — BTC 1% 값 안 · 546 미만 면제 / RVN 10 → 9.9 + 0.1 한 거래', () => {
  assert.deepEqual(P.btcFeeSplit(100_000), { buyerPaysSats: 100_000, sellerGetsSats: 99_000, feeSats: 1_000, feeWaived: false });
  assert.deepEqual(P.btcFeeSplit(54_600), { buyerPaysSats: 54_600, sellerGetsSats: 54_054, feeSats: 546, feeWaived: false });
  assert.deepEqual(P.btcFeeSplit(54_599), { buyerPaysSats: 54_599, sellerGetsSats: 54_599, feeSats: 0, feeWaived: true });
  const r = P.rvnPaySplit({ rvn: { payTo: RVN, sats: 1_000_000_000 } });
  assert.deepEqual(r.outputs, [{ address: RVN, sats: 990_000_000 }, { address: 'RLFnbkjmf1VCVq7D9TZvRp7fv6W97rm2cB', sats: 10_000_000 }]);
  assert.equal(P.rvnPaySplit({ rvn: { payTo: RVN, sats: 50_000_000 } }).outputs.length, 1, '0.01 RVN 미만 이용료는 면제');
  assert.throws(() => P.rvnPaySplit({ rvn: { payTo: RVN, sats: 149_999 } }));
});

test('자산 주문 — 수량형 0(운영자 출력 없음) · 한 점(#) 1% · 물건·서비스 1% (러스트 pay_qr::fee_bps_for 와 같은 정의)', () => {
  const at = (asset) => P.rvnPaySplit({ rvn: { payTo: RVN, sats: 1_000_000_000 }, ...(asset === undefined ? {} : { asset }) });
  assert.deepEqual([at().devFee, at().bps], [10_000_000, 100]);
  assert.deepEqual(at('PLAYX#001').outputs.length, 2);
  for (const fungible of ['PLAYX', 'PLAYX/GOLD', '#KYC', 'PLAYX#', 'PLAYX#a#b', 'PLAYX#1!']) {
    const r = at(fungible);
    assert.deepEqual([r.devFee, r.toSeller, r.outputs.length, r.feeExempt, r.bps], [0, 1_000_000_000, 1, false, 0], fungible);
  }
  for (const [name, want] of [['PLAYX#001', true], ['PLAYX/MUSIC#B', true], ['PLAYX', false], ['#KYC', false], ['PLAYX#', false], ['PLAYX#a#b', false], ['PLAYX#1!', false]]) assert.equal(P.isUniqueAsset(name), want, name);
});

const coin = (v, i = 0) => ({ txid: id(i + 1), vout: i, value: BigInt(v), chain: 0, index: i, address: SELLER });
test('계획 → 검산: 1..100 sat/vB · 거스름 있을 때/흡수할 때 · 출력 순서 · 바뀐 숫자 거절', () => {
  for (let rate = 1; rate <= 100; rate++) {
    for (const [price, have] of [[100_000, 400_000], [40_000, 400_000], [60_000, 60_000 + 200 * rate], [60_000, 60_000 + 150 * rate + 600]]) {
      const r = P.planBtcOrderPayment({ order: { payTo: SELLER, priceSats: price }, net: 'main', utxos: [coin(have)], feeRate: rate, changeIndex: 3, operator: OP });
      if (!r.ok) { assert.ok(['balance', 'fee_too_high'].includes(r.problem), `${rate} ${price} ${have} ${r.problem}`); continue; }
      const p = r.plan;
      assert.equal(p.operator, price >= 54_600 ? OP : null, '546 미만 이용료면 운영자 출력 없음');
      assert.doesNotThrow(() => P.assertBtcOrderPlan(p, { payTo: SELLER, priceSats: price }, 'main', OP), `rate ${rate}`);
      // 화면 숫자 한 사토시라도 바뀌면 멈춘다.
      assert.throws(() => P.assertBtcOrderPlan({ ...p, networkFeeSats: p.networkFeeSats + 1, totalOutSats: p.totalOutSats + 1 }, { payTo: SELLER, priceSats: price }, 'main', OP));
      assert.throws(() => P.assertBtcOrderPlan({ ...p, sellerGetsSats: p.sellerGetsSats + 1 }, { payTo: SELLER, priceSats: price }, 'main', OP));
      assert.throws(() => P.assertBtcOrderPlan(p, { payTo: SELLER, priceSats: price, asset: 'X' }, 'main', OP), e => e.problem === 'token');
      // 흡수량은 (거스름 출력 몫 + 545) 를 넘지 않는다.
      if (!p.change) {
        const lens = [22, ...(p.feeSats ? [22] : [])];
        const [lo, hi] = P.orderFeeBounds(1, lens, false, rate);
        assert.ok(p.networkFeeSats >= lo && p.networkFeeSats <= hi);
        assert.equal(hi, P.estimateVbytes(1, [...lens, 22]) * rate + 545);
      } else assert.equal(p.networkFeeSats, P.estimateVbytes(1, [22, ...(p.feeSats ? [22] : []), 22]) * rate);
    }
  }
  const s = P.orderForSigner({ payTo: SELLER, priceSats: 100_000 }, P.planBtcOrderPayment({ order: { payTo: SELLER, priceSats: 100_000 }, net: 'main', utxos: [coin(400_000)], feeRate: 5, changeIndex: 7, operator: OP }).plan);
  assert.deepEqual(Object.keys(s.plan).sort(), ['change', 'feeRate', 'feeSats', 'inputs'], '출력은 넘기지 않는다(러스트가 주문에서 만든다)');
  assert.equal(s.plan.change.index, 7);
  assert.equal(P.planBtcOrderPayment({ order: { payTo: SELLER, priceSats: 50_000 }, net: 'main', utxos: [], feeRate: 2, changeIndex: 0, operator: OP }).problem, 'no_coins');
  assert.throws(() => P.planBtcOrderPayment({ order: { payTo: OP, priceSats: 50_000 }, net: 'main', utxos: [coin(90_000)], feeRate: 2, changeIndex: 0, operator: OP }), e => e.problem === 'seller-address');
});

// 가짜 Esplora(두 곳).
const tx = (txid, value, confirmed, to = SELLER, extra = []) => ({ txid, status: { confirmed }, vin: [], vout: [{ scriptpubkey_address: to, value }, ...extra] });
const fakeGet = (a, b) => async (h, path) => { const v = h === 0 ? a : b; if (v === null) throw Error('down'); return JSON.stringify(v); };
test('판매자 받음 — 두 곳 모두 블록 확인일 때만 · 기준선·정산 무시 · RBF·여러 거래 · 한 곳만이면 「확인 중」', async () => {
  const W = (a, b, o = {}) => P.watchBtcReceipt(fakeGet(a, b), { address: SELLER, minSats: 99_000, ...o });
  assert.deepEqual(await W([], []), { state: 'none', sources: 2 });
  assert.equal((await W([tx(id(1), 99_000, false)], [tx(id(1), 99_000, false)])).state, 'pending', '0-conf');
  assert.equal((await W([tx(id(1), 99_000, true)], [tx(id(1), 99_000, false)])).state, 'pending', '한 곳만 블록');
  assert.equal((await W([tx(id(1), 99_000, true)], null)).state, 'pending', '한 곳만 답하면 받았어요 아님');
  assert.equal((await W([tx(id(1), 99_000, true)], null)).sources, 1);
  const ok = await W([tx(id(1), 99_000, true)], [tx(id(1), 99_000, true)]);
  assert.equal(ok.state, 'confirmed');
  assert.equal(ok.feePaid, true, '운영자 출력 조건 없음');
  // RBF: 같은 주소로 바뀐 거래 두 개 — 블록에 든 것을 고른다.
  const rbf = await W([tx(id(2), 99_000, false), tx(id(3), 99_000, true)], [tx(id(3), 99_000, true), tx(id(2), 99_000, false)]);
  assert.deepEqual([rbf.state, rbf.txid], ['confirmed', id(3)]);
  // 기준선·앞 QR 정산은 무시 · 모자란 값은 세지 않는다.
  assert.equal((await W([tx(id(4), 99_000, true)], [tx(id(4), 99_000, true)], { ignore: new Set([id(4)]) })).state, 'none');
  assert.equal((await W([tx(id(5), 98_999, true)], [tx(id(5), 98_999, true)])).state, 'none');
  // 두 곳이 다른 거래를 블록이라 하면 멈춘다.
  assert.equal((await W([tx(id(6), 99_000, true)], [tx(id(7), 99_000, true)])).state, 'pending');
  // 이용료 출력이 빠졌으면 feePaid=false(받은 것은 맞다).
  const nofee = await W([tx(id(8), 99_000, true)], [tx(id(8), 99_000, true)], { operator: { address: OP, minSats: 1_000 } });
  assert.deepEqual([nofee.state, nofee.feePaid], ['confirmed', false]);
  await assert.rejects(W(null, null));
  // 기준선은 두 곳 모두 읽혀야 만든다.
  assert.deepEqual(await P.btcAddressTxids(fakeGet([tx(id(1), 1, true)], [tx(id(2), 1, false)]), SELLER), [id(1), id(2)]);
  await assert.rejects(P.btcAddressTxids(fakeGet([tx(id(1), 1, true)], null), SELLER), /두 곳/);
});

test('RVN 받음 — 판매자 몫과 사토시까지 같은 새 출력 · 블록이면 확인', () => {
  const list = [{ txid: id(1), confirmations: 0, sats: [990_000_000] }, { txid: id(2), confirmations: 3, sats: [990_000_001] }];
  assert.deepEqual(P.findRvnReceipt(list, 990_000_000), { state: 'pending', txid: id(1) });
  assert.deepEqual(P.findRvnReceipt([{ ...list[0], confirmations: 1 }], 990_000_000), { state: 'confirmed', txid: id(1) });
  assert.deepEqual(P.findRvnReceipt(list, 990_000_000, new Set([id(1)])), { state: 'none' });
  // 충돌(음수 확인)은 받은 것이 아니다(러스트도 빼지만 화면도 한 번 더).
  assert.deepEqual(P.findRvnReceipt([{ txid: id(5), confirmations: -2, sats: [990_000_000] }], 990_000_000), { state: 'none' });
  // 같은 값 QR 둘: 앞 QR 이 잡은 확인 중 거래(claimed)는 다음 QR 이 다시 잡지 않는다.
  const claimed = new Set();
  const first = P.findRvnReceipt(list, 990_000_000, claimed); claimed.add(first.txid);
  assert.deepEqual(P.findRvnReceipt(list, 990_000_000, claimed), { state: 'none' });
});

test('QR 기억 — 지갑 받기 주소와 겹치지 않음 · 만료·못 받은 주소 재사용(오래된 것부터) · 계정별 · 깨진 값', () => {
  const XPUB = 'xpub6CatWdiZiodmUeTDp8LT5or8nmbKNcuyvz7WyksVFkKB4RHwCD3XyuvPEbvqAQY3rAPshWcMLoP2fMFMKHPJ4ZeZXYVUhLv1VMrjPC7PW6V';
  const A = P.accountFromXpub(XPUB);
  const at = i => A.address(0, i);
  mem.clear();
  const pick = (s, now = T0) => S.pickQrAddress({ xpub: XPUB, nextReceive: 0, addressAt: at, now, gap: 20 }, s);
  const empty = S.decodeStore(null);
  // 지갑 받기 자리는 0 → QR 은 1 부터.
  assert.equal(S.walletReceiveIndex(XPUB, 0, at, T0), 0);
  assert.equal(pick(empty), at(1));
  // QR 이 쥔 주소는 지갑 받기가 건너뛴다.
  const key = S.acctKey(XPUB);
  const held = { ...empty, btc: { [key]: [{ address: at(0), exp: T0 + 1000, got: false }] } };
  localStorage.setItem(S.PAYQR_KEY, JSON.stringify(held));
  assert.equal(S.walletReceiveIndex(XPUB, 0, at, T0), 1, '받기는 QR 주소(0)를 건너뛴다');
  // 20칸을 다 쓰면: 만료되고 못 받은 것 중 가장 오래된 것을 다시 쓴다.
  const all = Array.from({ length: 20 }, (_, i) => ({ address: at(i), exp: T0 - 10_000 + i, got: i === 1 }));
  const full = { ...empty, btc: { [key]: all } };
  localStorage.setItem(S.PAYQR_KEY, JSON.stringify(full));
  const again = pick(full);
  assert.ok(again === at(2) || again === at(3), '받은 1 은 다시 쓰지 않고, 지갑 받기 자리(0)도 피한다');
  assert.notEqual(again, at(S.walletReceiveIndex(XPUB, 0, at, T0)));
  // 아직 만료 전이면 다시 쓰지 않는다 → 없음.
  const live = { ...empty, btc: { [key]: all.map(a => ({ ...a, exp: T0 + 60_000 })) } };
  localStorage.setItem(S.PAYQR_KEY, JSON.stringify(live));
  assert.equal(pick(live), null);
  assert.equal(S.walletReceiveIndex(XPUB, 0, at, T0, live), null, '20칸이 모두 QR 이면 받기 주소를 보이지 않는다(겹치지 않게)');
  // 🔴 QR 은 지갑 몫 빈 자리를 늘 하나 남긴다: 18칸이 QR 이면(받기 1 + 빈 1) 더 만들지 않는다 · 17칸이면 만든다.
  const holdN = (n) => ({ ...empty, btc: { [key]: Array.from({ length: n }, (_, i) => ({ address: at(i + 1), exp: T0 + 60_000, got: false })) } });
  localStorage.setItem(S.PAYQR_KEY, JSON.stringify(holdN(18)));
  assert.equal(S.walletReceiveIndex(XPUB, 0, at, T0, holdN(18)), 0);
  assert.equal(pick(holdN(18)), null);
  localStorage.setItem(S.PAYQR_KEY, JSON.stringify(holdN(17)));
  assert.equal(pick(holdN(17)), at(18));
  // 받기 자리가 QR 자리 뒤로 밀려도 QR 주소를 보이지 않는다.
  localStorage.setItem('rv-btc-recv:' + XPUB.slice(-12), '5');
  assert.equal(S.walletReceiveIndex(XPUB, 0, at, T0, holdN(17)), 18);
  localStorage.removeItem('rv-btc-recv:' + XPUB.slice(-12));
  // 다른 계정의 기록은 상관없다.
  assert.equal(pick({ ...empty, btc: { ZZZZZZZZZZZZZZZZ: all } }), at(1));
  // 지켜보는 앞 QR 의 주소는 만료돼도 쥐고 있다.
  const watching = { ...full, earlier: [{ request: { v: 1, kind: 'goods', title: 'x', ref: 'aaaaaaaaaaaaaaaa', exp: T0 - 1, btc: { payTo: at(2), sats: 1000 } }, qr: '', madeAt: 0, baseBtc: [], baseRvn: null }] };
  assert.ok(S.heldQrAddresses(XPUB, T0, watching).has(at(2)));
  // 깨진 저장 값은 빈 값으로.
  for (const raw of ['{', 'null', '{"v":9}', '{"v":2,"current":{"request":{"v":1}},"btc":{"bad key!":[]}}']) {
    const s = S.decodeStore(raw);
    assert.equal(s.current, undefined);
    assert.deepEqual(s.btc, {});
  }
  // mutate 는 늘 저장소에서 새로 읽는다(다른 창이 쓴 값 위에 덧쓴다).
  localStorage.setItem(S.PAYQR_KEY, JSON.stringify({ v: 2, earlier: [], btc: {}, settled: [id(9)], paid: {} }));
  const after = S.mutateStore(s => ({ ...s, paid: { ...s.paid, '0123456789abcdef': { via: 'btc', at: 1 } } }));
  assert.deepEqual(after.settled, [id(9)]);
  assert.equal(S.readStore().paid['0123456789abcdef'].via, 'btc');
  // 돈이 걸린 잠금은 못 남기면 던진다(보내지 않는다).
  const real = localStorage.setItem;
  localStorage.setItem = () => { throw Error('quota'); };
  assert.throws(() => S.mutateStoreStrict(s => ({ ...s, paid: { ...s.paid, aaaaaaaaaaaaaaaa: { via: 'rvn', at: 1 } } })), /결제 기록을 남기지 못해/);
  localStorage.setItem = real;
  assert.equal(S.readStore().paid.aaaaaaaaaaaaaaaa, undefined);
  // 전달 확인 필요(unsure)·이용료 빠짐·계정·방금 쓴 조각은 저장을 오간다.
  const kept = S.mutateStoreStrict(s => ({ ...s, paid: { ...s.paid, bbbbbbbbbbbbbbbb: { via: 'rvn', at: 2, unsure: true } }, spent: [{ o: id(3) + ':1', at: T0 }] }));
  assert.equal(kept.paid.bbbbbbbbbbbbbbbb.unsure, true);
  assert.equal(S.readStore().paid.bbbbbbbbbbbbbbbb.unsure, true);
  assert.deepEqual([...S.recentlySpent(S.readStore(), T0 + 1000)], [id(3) + ':1']);
  assert.deepEqual([...S.recentlySpent(S.readStore(), T0 + S.SPENT_KEEP_MS)], []);
  // 「안 나감」 뒤: 그 결제의 조각은 「다시 쓸 조각」 — 빼지 않고(recentlySpent 밖) 그 결제 번호로만 돌려준다.
  const re = S.decodeStore(JSON.stringify({ v: 2, earlier: [], btc: {}, settled: [], paid: {}, spent: [{ o: id(4) + ':0', at: T0, ref: 'cccccccccccccccc', reuse: true }, { o: id(5) + ':1', at: T0, ref: 'dddddddddddddddd' }] }));
  assert.deepEqual([...S.recentlySpent(re, T0 + 1)], [id(5) + ':1']);
  assert.deepEqual([...S.reuseFor(re, 'cccccccccccccccc')], [id(4) + ':0']);
  assert.deepEqual([...S.reuseFor(re, 'dddddddddddddddd')], []);
});

test('비율 경고 — 지난번과 3배 넘게 다를 때만', () => {
  assert.equal(P.ratioLooksOff(undefined, 1000, 1), false);
  assert.equal(P.ratioLooksOff(1000, 3000, 1), false);
  assert.equal(P.ratioLooksOff(1000, 3001, 1), true);
  assert.equal(P.ratioLooksOff(1000, 333, 1), true);
});
