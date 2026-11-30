// 11-30 라비+ 바로 결제(src/ravi-plus-pay.ts) — 견적 → 확인 창 → 보내기(모의) → 확인 바퀴 상태 전이.
// 🔴 진짜 RVN 은 한 푼도 안 나간다: send_rvn 은 여기 가짜 함수가 받아 적기만 한다. 네트워크·노드·지갑 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const built = await build({ entryPoints: [resolve(root, 'src/ravi-plus-pay.ts')], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const P = mod.exports;

const ID = '0f8a2c1e-5b7d-4c3a-9e21-6d4b8a7c1f00';
const ADDR = 'RTestRaviPayAAAAAAAAAAAAAAAAAAAAAA';
const TXID = 'ab'.repeat(32);
const NOW = Date.parse('2026-11-30T03:00:00Z');
const order = (over = {}) => ({ id: ID, address: ADDR, rvn: '196.00', sats: '19600000000', krw: 4900, days: 30, expiresAt: new Date(NOW + 15 * 60_000).toISOString(), status: 'open', txid: null, ...over });

function rig({ store = new Map(), handlers = {}, now = NOW } = {}) {
  const calls = [], views = [], timers = [];
  const clock = { now };
  const base = {
    ravi_plus_state: () => ({ ready: true, connected: false, open: true }),
    ravi_plus_quote: () => ({ order: order() }),
    preview_send: () => ({ valid: true, held: 500, enough: true }),
    send_fee: () => ({ fee: 0.0113, amount: 196, total: 196.0113, short: false }),
    wallet_lock_state: () => ({ encrypted: true, unlocked: false }),
    send_rvn: () => TXID,
    send_ack: () => null,
    ravi_plus_check: () => ({ ...order(), state: 'waiting', seen: '0.00' }),
  };
  const h = { ...base, ...handlers };
  const deps = {
    async invoke(cmd, args) {
      calls.push({ cmd, args: args ? structuredClone(args) : undefined, pendingAtCall: store.get(P.PENDING_KEY) ?? null });
      if (!h[cmd]) throw new Error(`unexpected ${cmd}`);
      return await h[cmd](args);
    },
    store: { get: k => store.get(k) ?? null, set: (k, v) => store.set(k, v), remove: k => store.delete(k) },
    now: () => clock.now,
    every(run, ms) { const t = { run, ms, on: true }; timers.push(t); return () => { t.on = false; }; },
    paint: v => views.push(structuredClone(v)),
    errText: e => String(e?.message ?? e),
  };
  const pay = P.createRaviPlusPay(deps);
  const cmds = () => calls.map(c => c.cmd);
  // 바퀴 한 번 = 시계를 ms 만큼(기본 20초) 앞으로 돌리고 켜진 타이머를 부른다.
  const tick = async (ms = 20_000) => { clock.now += ms; for (const t of timers.filter(t => t.on)) t.run(); await flush(); };
  return { pay, calls, cmds, views, timers, store, clock, h, tick };
}
const flush = () => new Promise(r => setTimeout(r, 0));

test('견적 → 확인 창 → 보내기(모의) → seen → paid → 「라비+ 켜짐 · 날짜까지」', async () => {
  const r = rig();
  await r.pay.start();
  let v = r.pay.view();
  assert.deepEqual(v.bar, { kind: 'offer', busy: false }, '견적 전 단추에는 RVN 수가 없다(원화만)');
  assert.ok(!r.cmds().includes('ravi_plus_quote'), '켤 때는 견적(주소)을 받지 않는다');
  assert.ok(!r.cmds().includes('rvn_rate'), '견적 전 RVN 어림에 쓰던 시세를 묻지 않는다');

  await r.pay.buy();
  v = r.pay.view();
  assert.equal(v.sheet.order.rvn, '196.00');
  assert.equal(v.sheet.order.krw, 4900);
  assert.equal(v.sheet.fee, 0.0113, '네트워크 수수료(send_fee)');
  assert.equal(v.sheet.held, 500, '잔액(preview_send)');
  assert.equal(v.sheet.short, false);
  assert.equal(v.sheet.needPass, true, '잠긴 지갑 → 암호 칸');
  assert.deepEqual(r.calls.find(c => c.cmd === 'send_fee').args, { address: ADDR, amount: 196 });
  assert.equal(P.RECEIVER, '레이븐볼트 라비+');

  // 암호가 필요한데 없으면 보내지 않는다.
  await r.pay.confirm(null);
  assert.ok(!r.cmds().includes('send_rvn'));

  await r.pay.confirm('pw'); await flush(); // 보낸 직후 한 번 확인(waiting)
  const send = r.calls.find(c => c.cmd === 'send_rvn');
  assert.deepEqual(send.args, { toAddress: ADDR, amount: 196, comment: '라비+ 한 달', passphrase: 'pw', requestId: `raviplus-${ID}` }, '기존 send_rvn · 정확한 금액 한 번 · 주문마다 같은 지급 번호');
  assert.ok(send.pendingAtCall && JSON.parse(send.pendingAtCall).id === ID, '보내기 직전에 주문을 먼저 기억한다');
  assert.ok(r.cmds().includes('send_ack'));
  const saved = JSON.parse(r.store.get(P.PENDING_KEY));
  assert.equal(saved.txid, TXID); assert.equal(saved.id, ID);
  assert.equal(r.pay.view().sheet, null, '보낸 뒤 확인 창은 닫힌다');
  assert.equal(r.pay.view().bar.kind, 'pending');
  assert.equal(r.timers.filter(t => t.on).length, 1); assert.equal(r.timers.find(t => t.on).ms, 5_000, '5초마다 깨어 보낸 직후 2분은 5초 · 그 뒤 20초');

  r.h.ravi_plus_check = () => ({ ...order(), state: 'seen', confirmations: 1, need: 2 });
  await r.tick();
  v = r.pay.view();
  assert.equal(v.bar.kind, 'pending'); assert.equal(v.bar.pending.state, 'seen'); assert.equal(v.bar.pending.confirmations, 1);

  r.h.ravi_plus_check = () => ({ ...order({ status: 'paid', txid: TXID }), state: 'paid', plan: 'plus', until: '2026-12-30T03:10:00.000Z', used: 0, limit: 1000, per: 'month', rvnPay: true, open: true });
  await r.tick();
  v = r.pay.view();
  assert.deepEqual(v.bar, { kind: 'using', until: '2026-12-30T03:10:00.000Z', fresh: true }, '라비+ 켜짐 · 12월 30일까지');
  assert.equal(r.store.get(P.PENDING_KEY), undefined, '다 되면 기억을 지운다');
  assert.equal(r.timers.filter(t => t.on).length, 0, '다 되면 바퀴를 멈춘다');
  assert.equal(JSON.parse(r.store.get(P.STATUS_KEY)).plan, 'plus');
  assert.equal(r.cmds().filter(c => c === 'send_rvn').length, 1, '돈은 한 번만');
});

test('껐다 켜도 기억한 주문을 먼저 확인하고 새 견적으로 덮지 않는다', async () => {
  const store = new Map([[P.PENDING_KEY, JSON.stringify({ id: ID, rvn: '196.00', address: ADDR, expiresAt: order().expiresAt, requestId: `raviplus-${ID}`, txid: TXID, sentAt: NOW, state: 'waiting' })]]);
  const r = rig({ store });
  await r.pay.start(); await flush();
  assert.equal(r.cmds()[0], 'ravi_plus_check', '켜자마자 기억한 주문부터');
  assert.deepEqual(r.calls[0].args, { id: ID, renew: false, txid: TXID }, '켤 때 확인은 열쇠를 새로 받지 않는다(보낸 거래 번호는 함께)');
  assert.equal(r.pay.view().bar.kind, 'pending');
  await r.pay.buy();
  assert.ok(!r.cmds().includes('ravi_plus_quote'), '대기 주문이 있으면 견적을 받지 않는다');
  assert.ok(!r.cmds().includes('send_rvn'));
  assert.equal(r.timers.filter(t => t.on).length, 1);
});

test('이미 라비+(대표 공식 열쇠 2099)면 단추 대신 「사용 중 · 날짜」', async () => {
  const r = rig({ handlers: { ravi_plus_state: () => ({ ready: true, connected: true, status: { plan: 'plus', until: '2099-12-31T00:00:00.000Z', used: 3, limit: 1000, per: 'month', rvnPay: true, open: true } }) } });
  await r.pay.start();
  assert.deepEqual(r.pay.view().bar, { kind: 'using', until: '2099-12-31T00:00:00.000Z', fresh: false });
  // 열쇠가 없어 처음 누른 때 서버가 「이미 플러스」라 하면 견적 없이 사용 중으로.
  const q = rig({ handlers: { ravi_plus_quote: () => ({ plus: true, status: { plan: 'plus', until: '2099-12-31T00:00:00.000Z', rvnPay: true, open: true } }) } });
  await q.pay.start(); await q.pay.buy();
  assert.equal(q.pay.view().bar.kind, 'using'); assert.equal(q.pay.view().sheet, null);
  assert.ok(!q.cmds().includes('preview_send') && !q.cmds().includes('send_rvn'));
});

test('잔액 부족이면 「보내기」가 막힌다', async () => {
  for (const handlers of [
    { preview_send: () => ({ valid: true, held: 100, enough: false }) },
    { preview_send: () => ({ valid: true, held: 196, enough: true }) }, // 금액은 되지만 수수료가 모자람
    { send_fee: () => ({ short: true, fee: null }) },
  ]) {
    const r = rig({ handlers: { wallet_lock_state: () => ({ encrypted: true, unlocked: true }), ...handlers } });
    await r.pay.start(); await r.pay.buy();
    assert.equal(r.pay.view().sheet.short, true);
    await r.pay.confirm(null);
    assert.ok(!r.cmds().includes('send_rvn'));
  }
});

test('수수료를 모르면·견적 시간이 지났으면 보내지 않는다', async () => {
  const a = rig({ handlers: { send_fee: () => { throw new Error('node down'); }, wallet_lock_state: () => ({ encrypted: false }) } });
  await a.pay.start(); await a.pay.buy();
  assert.equal(a.pay.view().sheet.feeUnknown, true);
  await a.pay.confirm(null); assert.ok(!a.cmds().includes('send_rvn'));

  const b = rig({ handlers: { wallet_lock_state: () => ({ encrypted: false }) } });
  await b.pay.start(); await b.pay.buy();
  b.clock.now = NOW + 14.5 * 60_000;
  await b.pay.confirm(null);
  assert.ok(!b.cmds().includes('send_rvn'));
  assert.match(b.pay.view().sheet.error, /새 견적/);
});

test('보내기가 실패하면 기억을 지우고, 다시 눌러도 같은 지급 번호', async () => {
  let n = 0;
  const r = rig({ handlers: { wallet_lock_state: () => ({ encrypted: false }), send_rvn: () => { if (n++ === 0) throw new Error('노드 응답 없음'); return TXID; } } });
  await r.pay.start(); await r.pay.buy();
  await r.pay.confirm(null);
  assert.equal(r.store.get(P.PENDING_KEY), undefined);
  assert.equal(r.pay.view().sheet.error, '노드 응답 없음');
  await r.pay.confirm(null);
  const ids = r.calls.filter(c => c.cmd === 'send_rvn').map(c => c.args.requestId);
  assert.deepEqual(ids, [`raviplus-${ID}`, `raviplus-${ID}`]);
  assert.equal(r.pay.view().bar.kind, 'pending');
});

test('「보냈는지 모름」이면 기억을 남기고 확인을 이어 간다', async () => {
  const r = rig({ handlers: { wallet_lock_state: () => ({ encrypted: false }), send_rvn: () => { throw new Error('SENT_UNKNOWN: 시간 초과'); } } });
  await r.pay.start(); await r.pay.buy(); await r.pay.confirm(null);
  assert.ok(r.store.get(P.PENDING_KEY));
  assert.equal(r.pay.view().bar.kind, 'pending');
  assert.equal(r.timers.filter(t => t.on).length, 1);
});

test('서버가 열어 주지 않은 사람(시험자 아님)에게는 아무것도 안 보인다', async () => {
  const r = rig({ handlers: { ravi_plus_state: () => ({ ready: true, connected: false, open: false }) } });
  await r.pay.start();
  assert.deepEqual(r.pay.view().bar, { kind: 'hidden' });
  const c = rig({ handlers: { ravi_plus_state: () => ({ ready: true, connected: true, status: { plan: 'free', until: null, rvnPay: false, open: true } }) } });
  await c.pay.start();
  assert.deepEqual(c.pay.view().bar, { kind: 'hidden' });
  const none = rig({ handlers: { ravi_plus_state: () => ({ ready: false }) } });
  await none.pay.start();
  assert.deepEqual(none.pay.view().bar, { kind: 'hidden' });
});

test('보내기 전에 꺼진 주문(txid 없음)은 견적이 한참 지나면 잊는다', async () => {
  const store = new Map([[P.PENDING_KEY, JSON.stringify({ id: ID, rvn: '196.00', address: ADDR, expiresAt: order().expiresAt, requestId: `raviplus-${ID}`, txid: null, sentAt: NOW, state: 'waiting' })]]);
  const r = rig({ store, now: NOW + 60 * 60_000 });
  await r.pay.start(); await flush();
  assert.equal(r.store.get(P.PENDING_KEY), undefined);
  assert.equal(r.pay.view().bar.kind, 'offer');
});

test('서버 주문 모양 검사', () => {
  assert.ok(P.parseOrder(order()));
  assert.equal(P.parseOrder(order({ address: '1BitcoinAddressXXXXXXXXXXXXXXXXXX' })), null);
  assert.equal(P.parseOrder(order({ rvn: '196' })), null);
  assert.equal(P.parseOrder(order({ rvn: '0.00' })), null);
  assert.equal(P.parseOrder(order({ id: 'nope' })), null);
  assert.equal(P.rvnTextToNumber('26.50'), 26.5);
  assert.equal(P.rvnTextToSats('26.50'), 2650000000n);
  assert.equal(P.estimateRvn, undefined, '견적 전 RVN 어림 함수는 없다');
});

test('🔴 돈이 나가는 줄은 확인 창 「보내기」 한 곳뿐', () => {
  const core = readFileSync(resolve(root, 'src/ravi-plus-pay.ts'), 'utf8');
  const ui = readFileSync(resolve(root, 'src/ravi-plus-pay-ui.ts'), 'utf8');
  assert.equal(core.match(/invoke<string>\("send_rvn"/g)?.length, 1);
  assert.ok(!/send_rvn|sendtoaddress/.test(ui.replace(/^\s*(\*|\/\/).*$/gm, '')), '화면 층은 보내기를 직접 부르지 않는다');
  const rust = readFileSync(resolve(root, 'src-tauri/src/ravi_plus.rs'), 'utf8').split('#[cfg(test)]')[0];
  assert.ok(!/call_rpc|sendtoaddress|walletpassphrase/.test(rust), 'Rust 라비+ 모듈은 지갑을 건드리지 않는다');
});

test('먼저 쓰기(provisional): 보낸 직후 txid 와 함께 바로 확인 → 「먼저 쓸 수 있어요」 → 2분 뒤 20초 간격 → paid', async () => {
  const r = rig();
  await r.pay.start(); await r.pay.buy();
  r.h.ravi_plus_check = () => ({ ...order(), state: 'provisional', confirmations: 0, need: 2, provisionalUntil: new Date(NOW + 3600_000).toISOString(),
    plan: 'plus', until: null, used: 0, limit: 50, per: 'month', rvnPay: true, open: true, provisional: true });
  await r.pay.confirm('pw'); await flush();
  const first = r.calls.filter(c => c.cmd === 'ravi_plus_check')[0];
  assert.deepEqual(first.args, { id: ID, renew: false, txid: TXID }, '보낸 거래 번호를 바로 넘긴다');
  let v = r.pay.view();
  assert.equal(v.bar.kind, 'pending', '기간이 붙기 전까지는 확인 띠'); assert.equal(v.bar.pending.state, 'provisional');
  assert.equal(JSON.parse(r.store.get(P.STATUS_KEY)).provisional, true, '서버가 켠 먼저 쓰기 상태를 받아 둔다');
  // 보낸 직후 2분: 5초마다 확인.
  const n = () => r.cmds().filter(c => c === 'ravi_plus_check').length;
  let before = n(); await r.tick(5_000); assert.equal(n(), before + 1, '5초 뒤 한 번 더');
  before = n(); await r.tick(5_000); assert.equal(n(), before + 1);
  // 2분이 지나면 20초 간격.
  r.clock.now = NOW + 130_000; await r.tick(0);
  before = n(); await r.tick(5_000); assert.equal(n(), before, '2분 뒤엔 5초로는 안 묻는다');
  await r.tick(15_000); assert.equal(n(), before + 1, '20초마다');
  r.h.ravi_plus_check = () => ({ ...order({ status: 'paid', txid: TXID }), state: 'paid', plan: 'plus', until: '2026-12-30T03:10:00.000Z', rvnPay: true, open: true });
  await r.tick(20_000);
  assert.deepEqual(r.pay.view().bar, { kind: 'using', until: '2026-12-30T03:10:00.000Z', fresh: true }, 'paid 면 기존대로');
  assert.equal(r.cmds().filter(c => c === 'send_rvn').length, 1);
});

test('parseOrder: provisional 을 읽고, 모르는 상태는 waiting 으로 떨어지지 않는다', () => {
  assert.equal(P.parseOrder({ ...order(), state: 'provisional' }).state, 'provisional');
  assert.equal(P.parseOrder({ ...order(), state: 'something-new' }).state, 'seen');
  assert.equal(P.parseOrder({ ...order() }).state, 'waiting');
  assert.equal(P.parseOrder({ ...order(), state: 'waiting' }).state, 'waiting');
  assert.equal(P.pollMs(NOW, NOW + 1_000), 5_000); assert.equal(P.pollMs(NOW, NOW + 120_000), 20_000); assert.equal(P.pollMs(null, NOW), 20_000);
  const ui = readFileSync(resolve(root, 'src/ravi-plus-pay-ui.ts'), 'utf8');
  assert.match(ui, /x\.state === "provisional" \? t\("먼저 쓸 수 있어요 · 결제 확인 중"\)/, '임시 띠 문구(확인 숫자 접음)');
});
