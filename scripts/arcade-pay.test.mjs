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
test('한 판 이용권: 게임이 받았다고 할 때만 정리한다 · 닫으면 남는다 · 예전 게임은 10초', async () => {
  const acks = [], timers = [], T = () => A.playTicket(async x => { acks.push(x); }, (f, ms) => { const t = { f, ms }; timers.push(t); return t; }, t => { t.f = () => {}; });
  let t = T(); t.handed('t1', 'p1'); t.got('p2'); assert.deepEqual(acks, [], '다른 판 번호'); t.got('p1'); t.got('p1'); assert.deepEqual(acks, ['t1']);
  t = T(); t.handed('t2', 'p3'); t.stop(); timers.at(-1).f(); t.got('p3'); assert.deepEqual(acks, ['t1'], '닫은 뒤에는 남긴다');
  t = T(); t.handed('t3', 'p4'); assert.equal(timers.at(-1).ms, 10_000); timers.at(-1).f(); await t.settled(); assert.deepEqual(acks, ['t1', 't3']);
  const id = 'a'.repeat(32), m = { type: 'rv-arcade', v: 1, event: 'got', playId: id };
  assert.equal(A.parseGot(m), id); for (const bad of [{ ...m, x: 1 }, { ...m, v: 2 }, { ...m, playId: 'z' }, { ...m, event: 'over' }, null, []]) assert.equal(A.parseGot(bad), null);
  assert.equal(A.parseGameMessage(m), null, '지갑(웹)의 약속은 이 말을 조용히 무시한다');
});
