// 오락실 결제 한 길(src/arcade-pay.ts) — 가짜 러스트 답만. 노드·네트워크·실제 결제 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

// i18n.ts 는 브라우저 값을 읽는다 — 한국어로 고정한 가짜(시험 안에서만).
globalThis.localStorage = { getItem: () => 'ko', setItem() {}, removeItem() {} };
globalThis.document = { createTextNode: text => ({ text }) };
const built = await build({ entryPoints: ['scripts/fixtures/arcade-pay-entry.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty' } });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const A = mod.exports, CID = 'Qm' + '7'.repeat(44);

const TX = 'ab'.repeat(32), PLAN = { docCid: CID, docHash: 'd', itemId: 'a', title: 'A', payTo: 'Rs', priceAtoms: '100', sellerAtoms: '99', feeAtoms: '1' };
const READY = { state: 'ready', token: 't1', again: false, title: 'A', payTo: 'Rs', price: '100', seller: '99', fee: '1', net: '7', total: '107' };
const pay1 = async ({ quote = READY, sent = { txid: TX, total: '107', again: false }, yes = true, live = [true, true, true], unlock = true } = {}) => {
  const calls = [], sheets = [], say = { hidden: true, innerHTML: '', replaceChildren() {} }; let n = 0;
  const r = await A.payArcade(PLAN, { say, alive: () => live[Math.min(n++, live.length - 1)], ensureUnlocked: async () => unlock, errText: e => String(e.message ?? e), confirmPay: async s => { sheets.push(s); return yes; },
    invoke: async (c, a) => { calls.push([c, a]); const v = c === 'arcade_quote' ? quote : sent; if (v instanceof Error) throw v; return v; } }, { title: 'x' });
  return { r, sheets, sent: calls.filter(c => c[0] === 'arcade_pay').map(c => c[1]) };
};
test('결제 한 길: 확인 창의 숫자는 러스트가 준 그대로 · 준비 번호만 보낸다 · 계획과 다르면 창도 띄우지 않는다', async () => {
  let x = await pay1();
  assert.deepEqual([x.r.kind, x.r.txid, x.r.total], ['paid', TX, '107']); assert.deepEqual(x.sent, [{ token: 't1', passphrase: null }]);
  assert.deepEqual([x.sheets[0].priceAtoms, x.sheets[0].networkFeeAtoms, x.sheets[0].payTo, x.sheets[0].hero], ['100', '7', 'Rs', true]);
  for (const [k, v] of [['price', '101'], ['payTo', 'Rx'], ['fee', '2'], ['seller', '98'], ['title', 'B'], ['token', null], ['net', undefined]]) {
    x = await pay1({ quote: { ...READY, [k]: v } }); assert.equal(x.r.kind, 'failed', k); assert.equal(x.sheets.length + x.sent.length, 0, k);
  }
  for (const o of [{ yes: false }, { unlock: false }, { live: [true, false] }, { live: [true, true, false] }]) { x = await pay1(o); assert.equal(x.r.kind, 'declined'); assert.equal(x.sent.length, 0); }
});
test('결제 한 길: 이미 산 것·남은 한 판은 묻지 않는다 · 모르면 모른다고 하고 거래 번호를 준다', async () => {
  for (const state of ['owned', 'ticket']) { const x = await pay1({ quote: { state, txid: TX } }); assert.deepEqual(x.r, { kind: 'have', txid: TX }); assert.equal(x.sheets.length, 0); }
  assert.deepEqual((await pay1({ quote: { state: 'unsure', txid: TX } })).r, { kind: 'unsure', txid: TX });
  assert.deepEqual((await pay1({ quote: { state: 'unsure', txid: null } })).r, { kind: 'unsure', txid: null });
  assert.deepEqual((await pay1({ sent: new Error(`SENT_UNKNOWN: 몰라요\n${TX}`) })).r, { kind: 'unsure', txid: TX });
  assert.deepEqual((await pay1({ sent: {} })).r, { kind: 'unsure', txid: null });
  assert.equal((await pay1({ sent: new Error('잔액') })).r.kind, 'failed');
  const x = await pay1({ quote: { ...READY, again: true, price: '50' } }); assert.equal(x.r.kind, 'paid'); assert.match(x.sheets[0].note, /두 번 나가지 않아요/);
});
test('결제 한 길: 다른 지갑 · 못 찾은 예전 기록 · 전에 확인한 결제', async () => {
  assert.deepEqual((await pay1({ quote: { state: 'other', txid: TX } })).r, { kind: 'other', txid: TX });
  let x = await pay1({ quote: { state: 'lost' } });
  assert.equal(x.r.kind, 'lost'); assert.equal(x.sheets.length + x.sent.length, 0, '저절로 새로 내지 않는다');
  x = await pay1({ quote: { ...READY, again: true, changed: true, price: '50', payTo: 'Rold' } });
  assert.deepEqual([x.sheets[0].title, x.sheets[0].priceAtoms, x.sheets[0].payTo, x.sheets[0].payToVerified], ['전에 확인한 결제', '50', 'Rold', false]);
  assert.match(x.sheets[0].note, /바뀌었지만, 앞선 결제가 끝나지 않아/);
});
test('낸 한 판: 증거(got·over·next)가 있을 때만 받은 것 · 시간은 증거가 아니다 · 판 번호는 거래마다 하나', async () => {
  const gives = [], acks = [], sents = [], yes = () => true;
  const T = (fail = () => false, sendFail = () => false) => A.playTicket(async x => { gives.push(x); return `id-${x}`; }, async x => { if (sendFail()) throw new Error('disk'); sents.push(x); }, async (x, how) => { if (fail()) throw new Error('disk'); acks.push([x, how]); });
  // 🔴 게임에 실제로 보내지 못했으면(창이 닫혔다) 세지 않는다 — 두 번 연속이어도.
  let t = T(); for (let i = 0; i < 2; i++) assert.equal(await t.hand('t0', () => false), false); t.stop(); await t.settled(); assert.deepEqual([gives, sents, acks], [['t0', 't0'], [], []]);
  t = T(); let got = null;
  assert.equal(await t.hand('t1', id => { got = id; assert.deepEqual(sents, [], '보낸 뒤에만 센다'); return true; }), true); assert.deepEqual([got, sents], ['id-t1', ['t1']]);
  await assert.rejects(t.hand('t1', yes), '받는 중에는 또 주지 않는다');
  t.got('other'); await new Promise(r => setTimeout(r, 30)); await t.settled(); assert.deepEqual(acks, [], '다른 판 번호 · 시간');
  t.got('id-t1'); t.got('id-t1'); await t.settled(); assert.deepEqual(acks, [['t1', 'got']]);
  t = T(); await t.hand('t2', yes); t.stop(); t.got('id-t2'); await t.settled(); assert.equal(acks.length, 1, '증거 없이 닫으면 남긴다');
  t = T(); await t.hand('t2', id => { got = id; return true; }); assert.equal(got, 'id-t2', '다시 건네도 같은 번호'); t.got('id-t2', 'over'); await t.settled(); assert.deepEqual(acks.at(-1), ['t2', 'over']);
  t = T(); await t.hand('t3', yes); assert.equal(await t.next(), true); assert.deepEqual(acks.at(-1), ['t3', 'next']); assert.equal(await t.next(), true); assert.equal(acks.length, 3);
  // 적기 실패: 삼키지 않는다 — 앞 판을 적기 전에는 다음 판으로 넘어가지 않고, 닫을 때 한 번 더 적는다.
  let bad = true; t = T(() => bad); await t.hand('t4', yes); t.got('id-t4'); await t.settled(); assert.equal(await t.next(), false); assert.equal(acks.length, 3);
  bad = false; assert.equal(await t.next(), true); assert.deepEqual(acks.at(-1), ['t4', 'got']);
  bad = true; t = T(() => bad); await t.hand('t5', yes); t.got('id-t5'); await t.settled(); bad = false; t.stop(); await t.settled(); assert.deepEqual(acks.at(-1), ['t5', 'got']);
  // 보냈다고 적지 못했으면 닫을 때 한 번 더.
  bad = true; t = T(undefined, () => bad); const was = sents.length; await t.hand('t7', yes); assert.equal(sents.length, was); bad = false; t.stop(); await t.settled(); assert.deepEqual(sents.slice(was), ['t7']);
  t = A.playTicket(async () => { throw new Error('x'); }, async () => {}, async () => {}); await assert.rejects(t.hand('t6', yes)); assert.equal(await t.next(), true, '못 건넨 판은 열려 있지 않다');
  const id = 'a'.repeat(32), m = { type: 'rv-arcade', v: 1, event: 'got', playId: id };
  assert.equal(A.parseGot(m), id); for (const bad of [{ ...m, x: 1 }, { ...m, v: 2 }, { ...m, playId: 'z' }, { ...m, event: 'over' }, null, []]) assert.equal(A.parseGot(bad), null);
  assert.equal(A.parseGameMessage(m), null, '지갑(웹)의 약속은 이 말을 조용히 무시한다');
});
