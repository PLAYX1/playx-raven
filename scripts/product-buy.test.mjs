// 장터 상품 사고 받기(src/product-buy.ts · src-tauri/src/product_buy.rs) — node · 네트워크·체인·진짜 열쇠 없음.
// 판매자 쪽은 core 의 실제 판정(checkProductLockRequest)과 실제 봉투(NIP-17/44)를 돌린다. 거래·원장은 Rust 명령 흉내(실제 노드 시험 = tests/market_regtest.rs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { BUYER, KEEP_SAY, key, outputsOf, world, sell, PLAIN } from './fixtures/product-buy-world.mjs';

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

test('순서: 주문 자리 → 원장(서명) → 열람 개인키 → 서명 기록 → 요청 글 → 전송. 전송 전에 기록이 모두 있다', async () => {
  const item = sell(B), w = world(B, [item]);
  await buy(w, item);
  const at = (c, n = 0) => w.calls.map((x, i) => [x.cmd, i]).filter(x => x[0] === c)[n]?.[1];
  const send = at('product_buy_send');
  assert.ok(at('product_buy_prepare') < at('product_order_claim') && at('product_order_claim') < at('product_buy_sign') && at('product_buy_sign') < at('lock_secret_put') && at('lock_secret_put') < at('product_order_sign') && at('product_order_sign') < at('product_order_put') && at('product_order_put') < send);
  assert.ok(w.calls.slice(0, send).some(x => x.cmd === 'product_order_put' && x.a.order.requestText?.startsWith('RVPQ1.')));
  assert.ok(!w.calls.some(x => x.cmd === 'product_orders_write'), '기록을 통째로 덮어쓰지 않는다');
  // 화면이 넘기는 것에 주소·금액 목록·거래 글이 없다(준비는 주문 원문, 서명은 본 총액·열람 공개키뿐).
  const args = Object.keys(w.calls.find(x => x.cmd === 'product_buy_sign').a).sort();
  assert.deepEqual(args, ['at', 'id', 'lockPub', 'passphrase', 'totalAtoms']);
  assert.deepEqual(Object.keys(w.calls.find(x => x.cmd === 'product_buy_send').a), ['orderHash']);
});

test('저장이 안 되면 보내지 않는다(열람 개인키 · 주문 기록 · 열쇠 자리)', async () => {
  for (const fail of [{ lock_secret_put: '디스크' }, { product_order_claim: '디스크' }, { product_order_sign: '디스크' }, { product_order_put: '디스크' }, { product_file_held: '디스크' }, { product_key_probe: '막힘' }]) {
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
  assert.equal(steps.join(' ').replace(/(file ?)+/, 'file '), 'file send');
  const order = w2.calls.map(c => c.cmd); assert.ok(order.indexOf('product_file_keep') < order.indexOf('product_buy_sign'));
  await b2.receive(got); w2.items = [];                                           // 내림 + 파일 사라짐
  assert.ok(Buffer.from((await b2.open(got)).bytes).equals(PLAIN.book));
});

test('원장을 잃었어도 주문 기록이 있으면 「안 샀음」이 아니라 「확인 못 함」', async () => {
  const item = sell(B), w = world(B, [item]); await buy(w, item);
  const lost = world(B, [item], { disk: { ...JSON.parse(JSON.stringify(w.disk)), ledger: [] } });
  assert.equal((await lost.buyer().status(item.v.productId)).state, 'unsure');
  const b = lost.buyer(); await assert.rejects(async () => b.pay(await b.quote(item.v.productId))); assert.equal(lost.count('product_buy_sign'), 0);
  // 거래 번호까지 적힌 주문은 산 것이다. 서명 기록만 남은 주문(보냈는지 모름)은 며칠이 지나도 「모름」이고, 거래 번호를 보여 준다.
  const o = JSON.parse(w.disk.orders)[0]; o.txid = null; o.at = 1; delete o.requestText; delete o.grant;
  const dark = world(B, [item], { disk: { ledger: [], orders: JSON.stringify([o]), keys: {} } }), d = dark.buyer(), st = await d.status(item.v.productId);
  assert.deepEqual([st.state, st.item.txid, st.item.lost], ['unsure', o.signed.txid, true]);
  const [row] = await d.list(); assert.deepEqual([row.unsure, row.lost, row.txid], [true, true, o.signed.txid]);
  await assert.rejects(async () => d.pay(await d.quote(item.v.productId)), e => [B.PAY_UNSURE_TEXT, B.PAY_UNKNOWN_TEXT].includes(e.message));
  assert.equal(dark.count('product_buy_sign') + dark.count('product_buy_send') + dark.chain.length, 0);
  assert.ok(!dark.calls.some(c => /http|trace|insight|blockbook/i.test(c.cmd)), '바깥 장부는 묻지 않는다');
});

test('주문만 적고 꺼졌으면(서명 전) 안 나간 것 — 다시 살 수 있다 · 그사이 다른 창이 서명했으면 이 창은 보내지 않는다', async () => {
  const item = sell(B), w = world(B, [item]); let disk;
  w.fail = { product_buy_sign: () => { disk ??= JSON.parse(JSON.stringify(w.disk)); return '꺼짐'; } };
  await assert.rejects(buy(w, item)); assert.equal(JSON.parse(disk.orders).length, 1, '서명 앞에 주문 자리가 있다');
  const w2 = world(B, [item], { disk }); assert.equal((await w2.buyer().status(item.v.productId)).state, 'none');
  await buy(w2, item); assert.equal(w2.chain.length, 1);
  // 서명하기 직전에 다른 창이 같은 자리를 가져갔다.
  const w3 = world(B, [item]), b3 = w3.buyer(), q = await b3.quote(item.v.productId);
  w3.fail = { lock_secret_put: () => { const l = JSON.parse(w3.disk.orders); l[0].by = 'other'; w3.disk.orders = JSON.stringify(l); return null; } };
  await assert.rejects(b3.pay(q)); assert.equal(w3.count('product_buy_send') + w3.chain.length, 0);
});

test('판매자가 거절: 이유가 남고 다시 사지 않는다 · 「다시 요청하기」는 지난 거절을 건너뛰고 새 답만 받는다', async () => {
  const item = sell(B), w = world(B, [item]); w.refuse = 'tx-missing';
  const { b, got } = await buy(w, item);
  await assert.rejects(b.receive(got), e => e.message === B.DOOR_REFUSED_TEXT);
  assert.equal(await b.refusal(got), 'tx-missing'); assert.equal((await b.list())[0].refused, 'tx-missing');
  assert.equal((await b.status(item.v.productId)).state, 'bought', '거절돼도 낸 결제다');
  const asked = w.count('product_door_publish'); assert.equal(await b.resume(), 1); await new Promise(r => setTimeout(r, 30)); assert.equal(w.count('product_door_publish'), asked, '저절로 다시 조르지 않는다');
  // 판매자가 아직 안 봤다: 지난 거절만 보이면 새 답으로 치지 않고 기다린다.
  w.sellerOn = false; await assert.rejects(b.receive(got, undefined, true), e => /deliver-timeout/.test(e.message));
  // 다시 봤는데 또 거절(새 시각) → 바로 안다. 그다음 풀리면 파일이 온다.
  w.sellerOn = true; w.later = 5; await assert.rejects(b.receive(got, undefined, true), e => e.message === B.DOOR_REFUSED_TEXT);
  w.refuse = null; w.later = 10; await b.receive(got, undefined, true);
  assert.equal(await b.refusal(got), null); assert.ok(Buffer.from((await b.open(got)).bytes).equals(PLAIN.book)); assert.equal(w.chain.length, 1);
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

test('200건이 넘어도 결제한 주문은 하나도 지워지지 않고 화면 목록에도 있다', async () => {
  const item = sell(B), w = world(B, [item]);
  await buy(w, item);
  const [one] = JSON.parse(w.disk.orders), hexId = i => i.toString(16).padStart(64, '0');
  w.disk.orders = JSON.stringify([...Array.from({ length: 260 }, (_, i) => ({ ...one, id: hexId(i + 1), productId: hexId(i + 5000), txid: hexId(i + 9000), done: true, at: i + 1 })), one]);
  const other = sell(B, { title: '두 번째 책' }); w.items.push(other);
  const { b } = await buy(w, other);
  assert.equal(JSON.parse(w.disk.orders).length, 262);
  assert.equal((await b.list()).length, 262);
});

test('두 창이 동시에 써도 서로의 칸을 지우지 않는다 · 옛 목록을 들고 있던 창이 새 값을 못 지운다', async () => {
  const a = sell(B), c = sell(B, { title: '다른 책' }), w = world(B, [a, c]), b1 = w.buyer(), b2 = w.buyer();
  const [q1, q2] = [await b1.quote(a.v.productId), null];
  const r1 = await b1.pay(q1), r2 = await b2.pay(await b2.quote(c.v.productId));
  await Promise.all([b1.receive(r1), b2.receive(r2)]);
  const l = JSON.parse(w.disk.orders); assert.equal(q2, null);
  assert.equal(l.length, 2); assert.ok(l.every(o => o.grant && o.requestText && o.txid));
});

test('전해졌다가 확정되지 않고 사라진 거래: 다시 확인으로 **같은 거래만** 다시 보낸다(새 서명 0)', async () => {
  const item = sell(B), w = world(B, [item]), { b, got } = await buy(w, item);
  w.chain.length = 0; w.disk.ledger[0].gone = true;                         // 노드 어디에도 없다(Rust look 이 gone 으로 적는다)
  const s = await b.status(item.v.productId);
  assert.equal(s.state, 'unsure');
  assert.deepEqual([s.item.title, s.item.txid, s.item.totalAtoms], ['동네 산책 안내서', got.txid, '300226000'], '무엇을 얼마에 어떤 거래로 보냈는지 보인다');
  const [row] = await b.list(); assert.equal(row.unsure, true);
  assert.equal(w.count('product_buy_resend'), 0, '저절로 보내지 않는다');
  const back = await b.retry(item.v.productId);
  assert.equal(back.txid, got.txid); assert.equal(w.chain.length, 1); assert.equal(w.count('product_buy_sign'), 1);
  // 잠깐 안 보이던 것: 원장이 죽음(입력이 다른 확정 거래에 쓰임)이라고 할 때만 다시 살 수 있다.
  w.disk.ledger[0].state = 'dead'; assert.equal((await b.status(item.v.productId)).state, 'none');
});

test('남의 결제로는 물건을 못 받는다: 거래 번호를 알아도 서명이 낸 사람의 것이 아니면 거절', async () => {
  const item = sell(B), w = world(B, [item]); await buy(w, item);
  const { order, txid } = w.chain[0], asset = B.productLockAsset(item.v.productId), thief = B.newLockKeypair(), now = Math.floor(Date.now() / 1000);
  const ask = async (signer, inputs) => {
    const requestText = B.encodeProductLockRequest(await B.createLockRequest({ asset, txid, lockPub: thief.pub, at: now, sign: async m => B.signMessageWithKeyForTest(m, signer) }), order);
    const tx = { txid, confirmations: 2, inputAddresses: inputs, outputs: outputsOf(B, order) };
    return B.judgeProductAuto({ order: { request: requestText }, product: item.v, key: item.K, tx, ledger: { list: () => [], add() {} }, now });
  };
  const payer = B.sellerAddressOf(B.pubOf(BUYER)), other = key('thief');
  assert.equal((await ask(BUYER, [payer])).verdict.ok, true);
  assert.deepEqual([(await ask(other, [payer])).verdict.ok, (await ask(other, [payer])).verdict.code], [false, 'not-payer']);
  assert.equal((await ask(other, [null])).verdict.ok, false, '낸 사람을 못 읽으면 내주지 않는다');
});

test('내려간 판·옛 판의 주문: 주문이 가리키는 그 문서로 판정해 내준다', async () => {
  const old = sell(B), next = sell(B, { price: '400000000', rev: old.v }), w = world(B, [old]), { b, got } = await buy(w, old);
  w.items = [];                                                               // 장터에서는 내려갔다(404)
  const text = JSON.parse(w.disk.orders)[0].requestText, order = w.chain[0].order, now = Math.floor(Date.now() / 1000);
  const tx = { txid: got.txid, confirmations: 2, inputAddresses: [B.sellerAddressOf(B.pubOf(BUYER))], outputs: outputsOf(B, order) };
  const judge = list => { const product = B.orderProduct(list, B.readDeskProducts(list))(text); return product && B.judgeProductAuto({ order: { request: text }, product, key: old.K, tx, ledger: { list: () => [], add() {} }, now }); };
  const id = old.v.productId, doc = v => JSON.stringify(v.doc);
  assert.equal(judge([{ productId: id, doc: doc(old.v), linkId: 'desk' }]).verdict.ok, true, '내린 상품');
  assert.equal(judge([{ productId: id, doc: doc(next.v), older: [doc(old.v)], linkId: 'desk' }]).verdict.ok, true, '고친 뒤의 옛 판 주문');
  assert.notEqual(judge([{ productId: id, doc: doc(next.v), linkId: 'desk' }]).verdict?.ok, true, '옛 판 문서가 없으면 지금 판으로 대신 내주지 않는다');
  // 산 사람 쪽도 결제할 때의 문서로 끝까지 받는다.
  w.desk = [old];
  assert.ok(Buffer.from((await b.open(got)).bytes).equals(PLAIN.book));
});

test('보내는 방식: 저절로 보낸다고 서명해 말한 판매자에게만 「바로 열려요」', async () => {
  const item = sell(B), want = [[undefined, 'unknown'], [{ auto: true }, 'on'], [{ auto: false }, 'manual'], [{}, 'unknown']];
  for (const [signal, live] of want) { const w = world(B, [item]); w.signal = signal; assert.equal((await w.buyer().quote(item.v.productId)).live, live, JSON.stringify(signal)); }
  { const w = world(B, [item]); w.signal = { state: 'closed' }; await assert.rejects(w.buyer().quote(item.v.productId), e => e.code === 'door' && e.message === B.OFF_SAY); assert.equal(w.count('product_buy_prepare') + w.count('product_buy_sign') + w.chain.length, 0); }   // 12-22 꺼진 판매자에게는 돈부터 보내지 않는다
  { const w = world(B, [item]); w.signal = { auto: true, age: 15 * 60 }; assert.equal((await w.buyer().quote(item.v.productId)).live, 'off', '신호가 잠깐 늦은 판매자는 안내만 하고 막지 않는다'); }
  { const w = world(B, [item]); w.signal = { auto: true, age: 27 * 60 }; await assert.rejects(w.buyer().quote(item.v.productId), e => e.code === 'door'); }
  assert.match(B.DOOR_TEXT.on, /결제가 확인되면 바로 열려요/); for (const k of ['manual', 'off', 'unknown']) assert.doesNotMatch(B.DOOR_TEXT[k], /바로/);
});

test('대기열이 차서 밀려난 주문도 다시 요청하면 다시 본다(저장한 글로도 이어진다)', async () => {
  const item = sell(B), w = world(B, [item]); await buy(w, item);
  const text = JSON.parse(w.disk.orders)[0].requestText, id = item.v.productId, desk = new Set([id]), products = new Map([[id, item.v]]), t = 1_000_000;
  let q = B.enqueueAutoRequest(B.readAutoQueue(null), text, t).queue; q = { ...q, orders: q.orders.map(o => ({ ...o, code: 'tx-missing' })) };
  q = B.evictOldestUnseen(q, desk, t); assert.deepEqual([q.orders[0].state, q.orders[0].code], ['refused', 'tx-missing']);
  q = B.readAutoQueue(JSON.stringify(q));
  const back = B.readAutoQueue(JSON.stringify(B.enqueueKeeping(q, text, products, desk, t + 5000))); assert.deepEqual([back.orders.length, back.orders[0].state, back.orders[0].againAt], [1, 'waiting', t + 5000]);
});

test('장터 받기 안내는 서명된 자동 전송 신호에만 바로 받기 표시', async () => {
  const item = sell(B), w = world(B, [item]), door = B.doorOfDoc(item.v.doc);
  w.signal = { auto: true };
  assert.deepEqual(await B.deliveryHint(w.invoke, door), { state: 'on', text: '결제가 확인되면 바로 받아요' });
  const forged = async (...args) => (await w.invoke(...args)).map(e => ({ ...e, sig: '0'.repeat(128) }));
  const unknown = { state: 'unknown', text: '사면 파일을 이 앱에서 받아요' };
  assert.deepEqual(await B.deliveryHint(forged, door), unknown);
  assert.deepEqual(await B.deliveryHint(async () => { throw Error('offline'); }, door), unknown);
  w.signal = { state: 'closed' };
  assert.deepEqual(await B.deliveryHint(w.invoke, door), { state: 'off', text: '지금은 판매자 컴퓨터가 꺼져 있어요. 켜지면 살 수 있어요' });
  w.signal = { auto: false };
  assert.deepEqual(await B.deliveryHint(w.invoke, door), { state: 'manual', text: B.DOOR_TEXT.manual });
});
