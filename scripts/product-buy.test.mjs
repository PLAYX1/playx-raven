// 장터 상품 사고 받기(src/product-buy.ts · src-tauri/src/product_buy.rs) — node · 네트워크·체인·진짜 열쇠 없음.
// 판매자 쪽은 core 의 실제 판정(checkProductLockRequest)과 실제 봉투(NIP-17/44)를 돌린다. 거래·원장은 Rust 명령 흉내(실제 노드 시험 = tests/market_regtest.rs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { KEEP_SAY, world, sell, PLAIN } from './fixtures/product-buy-world.mjs';

globalThis.navigator ??= { language: 'ko' };
const built = await build({ entryPoints: ['scripts/fixtures/product-buy-entry.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.txt': 'text' } });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const B = mod.exports;
const buy = async (w, item, b = w.buyer()) => { const q = await b.quote(item.v.productId); return { b, q, got: await b.pay(q) }; };

test('책·노래·파일: 사고 → 열쇠 → 연 파일이 원본과 바이트까지 같다', async () => {
  for (const kind of ['book', 'music', 'digital']) {
    const item = sell(B, { kind, title: `시험 ${kind}` }), w = world(B, [item]);
    const { b, q, got } = await buy(w, item);
    assert.deepEqual([q.priceAtoms, q.feeAtoms, q.netAtoms, q.totalAtoms, q.days], ['300000000', '3000000', '226000', '300226000', 90], kind);
    assert.equal((await b.status(item.v.productId)).state, 'bought');
    const { bytes } = await b.open(got);
    assert.ok(Buffer.from(bytes).equals(PLAIN[kind]), kind);
    assert.equal(w.chain.length, 1);
    assert.equal(JSON.parse(w.disk.orders)[0].done, true);
  }
});

test('순서: 원장(서명) → 열람 개인키 → 주문 기록 → 전송. 전송 전에 기록이 모두 있다', async () => {
  const item = sell(B), w = world(B, [item]);
  await buy(w, item);
  const at = (c, n = 0) => w.calls.map((x, i) => [x.cmd, i]).filter(x => x[0] === c)[n]?.[1];
  const send = at('product_buy_send');
  assert.ok(at('product_buy_prepare') < at('product_buy_sign') && at('product_buy_sign') < at('lock_secret_put') && at('lock_secret_put') < at('product_orders_write') && at('product_orders_write', 1) < send);
  assert.ok(w.calls.slice(0, send).some(x => x.cmd === 'product_orders_write' && JSON.parse(x.a.text)[0].requestText?.startsWith('RVPQ1.')));
  // 화면이 넘기는 것에 주소·금액 목록·거래 글이 없다(준비는 주문 원문, 서명은 본 총액·열람 공개키뿐).
  const args = Object.keys(w.calls.find(x => x.cmd === 'product_buy_sign').a).sort();
  assert.deepEqual(args, ['at', 'id', 'lockPub', 'passphrase', 'totalAtoms']);
  assert.deepEqual(Object.keys(w.calls.find(x => x.cmd === 'product_buy_send').a), ['orderHash']);
});

test('저장이 안 되면 보내지 않는다(열람 개인키 · 주문 기록 · 열쇠 자리)', async () => {
  for (const fail of [{ lock_secret_put: '디스크' }, { product_orders_write: '디스크' }, { product_key_probe: '막힘' }]) {
    const item = sell(B), w = world(B, [item]), b = w.buyer(), q = await b.quote(item.v.productId);
    w.fail = fail;
    await assert.rejects(b.pay(q));
    assert.equal(w.count('product_buy_send'), 0); assert.equal(w.chain.length, 0);
  }
});

test('보낸 뒤 꺼짐: 다시 켜면 같은 주문으로 이어 받고 결제는 1번', async () => {
  const item = sell(B), w = world(B, [item]);
  w.net = 'reply-lost';                                      // 방송은 됐는데 답을 못 들음 = 그 순간 꺼진 것과 같다
  const b = w.buyer(), q = await b.quote(item.v.productId);
  await b.pay(q);                                            // 원장에서 찾아 성공으로 정리된다
  assert.equal(w.chain.length, 1);
  const again = world(B, [item], { disk: JSON.parse(JSON.stringify(w.disk)) }), b2 = again.buyer();
  assert.equal(await b2.resume(), 1);
  const [it] = await b2.list();
  assert.ok(Buffer.from((await b2.open(it)).bytes).equals(PLAIN.book));
  assert.equal(again.chain.length, 1); assert.equal(again.count('product_buy_sign') + again.count('product_buy_send') + again.count('product_buy_resend'), 0);
});

test('결과를 모르면 다시 결제하지 않는다: 먼저 찾고, 사람이 누르면 같은 거래만 다시 보낸다', async () => {
  const item = sell(B), w = world(B, [item]);
  w.net = 'lost';
  const b = w.buyer(), q = await b.quote(item.v.productId);
  await assert.rejects(b.pay(q), e => e.message === B.PAY_UNSURE_TEXT);
  assert.equal((await b.status(item.v.productId)).state, 'unsure');
  assert.equal(await b.resume(), 0); assert.equal(w.count('product_buy_resend'), 0, '저절로 다시 보내지 않는다');
  w.net = 'ok';
  const got = await b.retry(item.v.productId);
  assert.ok(got?.txid); assert.equal(w.chain.length, 1); assert.equal(w.count('product_buy_sign'), 1);
  // 다시 「구매」 해도 새 거래가 없다.
  const q2 = await b.quote(item.v.productId), r2 = await b.pay(q2);
  assert.equal(r2.txid, got.txid); assert.equal(w.count('product_buy_sign'), 1); assert.equal(w.chain.length, 1);
});

test('서명만 하고 꺼졌으면(전송 전) 돈은 안 나갔다 — 다시 살 수 있고 결제는 1번', async () => {
  const item = sell(B), w = world(B, [item]);
  w.fail = { product_buy_send: '꺼짐' };
  const b = w.buyer(); await assert.rejects(b.pay(await b.quote(item.v.productId)));
  const w2 = world(B, [item], { disk: JSON.parse(JSON.stringify(w.disk)) });
  assert.equal((await w2.buyer().status(item.v.productId)).state, 'none');
  await buy(w2, item); assert.equal(w2.chain.length, 1);
});

test('결제하지 않는 경우: 판 끝남·모름·바뀜·창구 없음·파일 없음·장부 따라잡는 중·옛 이용료 일정', async () => {
  const none = async (w, id, want) => { await assert.rejects(w.buyer().quote(id), e => !want || e.message === want); assert.equal(w.chain.length + w.count('product_buy_sign'), 0); };
  const a = sell(B);
  await none(world(B, []), a.v.productId, B.PRODUCT_GONE_TEXT);
  await none(world(B, [{ ...a, down: true }]), a.v.productId, B.PRODUCT_UNKNOWN_TEXT);
  await none(world(B, [{ ...a, live: { ...a.v.doc, price: '1' } }]), a.v.productId, B.PRODUCT_UNKNOWN_TEXT);
  const nodoor = sell(B, { door: false }); await none(world(B, [nodoor]), nodoor.v.productId, B.NO_DOOR_TEXT);
  await none(world(B, [{ ...a, fileDown: true }]), a.v.productId, B.FILE_SAY);
  await none(world(B, [{ ...a, cipher: Uint8Array.from(a.cipher, (x, i) => i === 9 ? x ^ 1 : x) }]), a.v.productId, B.FILE_SAY);
  await none(world(B, [a], { height: null }), a.v.productId, B.SAY.sync);
  // 확인 창을 본 뒤 판매자가 새 판을 냈다
  const w = world(B, [a]), b = w.buyer(), q = await b.quote(a.v.productId);
  w.items = [{ ...a, live: sell(B, { price: '400000000', rev: a.v }).v.doc }];
  await assert.rejects(b.pay(q), e => e.message === B.PRODUCT_CHANGED_TEXT);
  assert.equal(w.count('product_buy_sign'), 0);
});

test('파일 전체를 먼저 받아 둔 뒤에만 송금한다 · 결제 뒤 판매자가 상품을 내리고 파일을 지워도 연다', async () => {
  const item = sell(B), w = world(B, [{ ...item, wholeDown: true }]), b = w.buyer(), q = await b.quote(item.v.productId);
  await assert.rejects(b.pay(q), e => e.message === KEEP_SAY);
  assert.equal(w.count('product_buy_sign') + w.count('product_buy_send') + w.chain.length, 0);
  const w2 = world(B, [item]), steps = [], b2 = w2.buyer(), got = await b2.pay(await b2.quote(item.v.productId), s => steps.push(s));
  assert.deepEqual(steps, ['file', 'send']);
  const order = w2.calls.map(c => c.cmd); assert.ok(order.indexOf('product_file_keep') < order.indexOf('product_buy_sign'));
  await b2.receive(got); w2.items = [];                                           // 내림 + 파일 사라짐
  assert.ok(Buffer.from((await b2.open(got)).bytes).equals(PLAIN.book));
});

test('원장을 잃었어도 주문 기록이 있으면 「안 샀음」이 아니라 「확인 못 함」', async () => {
  const item = sell(B), w = world(B, [item]); await buy(w, item);
  const lost = world(B, [item], { disk: { ...JSON.parse(JSON.stringify(w.disk)), ledger: [] } });
  assert.equal((await lost.buyer().status(item.v.productId)).state, 'unsure');
  const b = lost.buyer(); await assert.rejects(async () => b.pay(await b.quote(item.v.productId))); assert.equal(lost.count('product_buy_sign'), 0);
});

test('판매자 컴퓨터가 꺼져 있으면 기다리고, 켜지면 같은 요청으로 받는다', async () => {
  const item = sell(B), w = world(B, [item], { sellerOn: false }), { b, got } = await buy(w, item), seen = [];
  await assert.rejects(b.receive(got, s => seen.push(s.stage)));
  assert.ok(seen.includes('seller-offline'));
  w.sellerOn = true;
  assert.ok(Buffer.from((await b.open(got)).bytes).equals(PLAIN.book));
  assert.equal(w.verdict.state, 'ready'); assert.equal(w.chain.length, 1);
});

test('1 RVN 미만: 이용료가 면제선 아래면 0 이고 그대로 살 수 있다', async () => {
  const item = sell(B, { price: '50000000' }), w = world(B, [item]), { q, b, got } = await buy(w, item);
  assert.equal(q.feeAtoms, '0');
  assert.ok((await b.open(got)).bytes.length > 0);
});

test('Rust 와 같은 값 · 같은 글(공유 시험 자료)', () => {
  const rs = readFileSync('src-tauri/src/product_buy.rs', 'utf8');
  assert.match(rs, new RegExp(`FEE_BPS: u64 = ${B.OWNER_FEE_BPS};`));
  assert.equal(B.PRODUCT_FEE_CAP_ATOMS, 500n * 100_000_000n); assert.match(rs, /FEE_CAP_ATOMS: u64 = 500 \* COIN;/);
  assert.equal(B.MIN_FEE_OUTPUT_ATOMS, 1_000_000n); assert.match(rs, /FEE_MIN_ATOMS: u64 = 1_000_000;/);
  assert.equal(B.PRODUCT_DUST_ATOMS, 150_000n); assert.match(rs, /DUST_ATOMS: u64 = 150_000;/);
  assert.ok(rs.includes(`ORDER_DOMAIN: &str = "${B.ORDER_HASH_DOMAIN}"`) && rs.includes(`REQUEST_DOMAIN: &str = "${B.LOCK_REQ_DOMAIN}"`));
  const f = JSON.parse(readFileSync('scripts/fixtures/product-buy.json', 'utf8'));
  const v = B.verifyProductLock(f.doc, { expectedId: f.productId });
  assert.equal(B.orderHash(f.order), f.orderHash); assert.equal(B.encodeOrderMemo(f.orderHash), f.memo);
  assert.equal(B.lockRequestMessage({ asset: B.productLockAsset(f.productId), txid: f.txid, lockPub: f.lockPub, at: f.at }), f.message);
  assert.equal(B.decodeProductLockRequest(f.request).request.lockPub, f.lockPub);
  for (const [price, fee] of f.fees) assert.equal(String(B.feeAmount(BigInt(price), 100).actualAtoms), fee);
  assert.equal(v.docHash, f.docHash);
});

test('공개 그림 번호: Rust cid_v1_raw 와 core cidV1RawOf 가 같다', () => {
  const rust = /cid_v1_raw\(&"ab"\.repeat\(32\)\)\.unwrap\(\), "(b[a-z2-7]{58})"/.exec(readFileSync('src-tauri/src/product_buy.rs', 'utf8'))?.[1];
  assert.equal(B.cidV1RawOf('ab'.repeat(32)), rust);
});
