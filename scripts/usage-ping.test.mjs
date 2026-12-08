// 12-03 익명 사용 통계 — 하루 한 번 · 끄면 안 보냄 · 네 칸만(러스트 usage_ping 이 몸을 만든다).
//   node --test scripts/usage-ping.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const built = await build({ entryPoints: [resolve(root, 'src/usage-ping.ts')], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const U = mod.exports;
const mem = new Map();
globalThis.localStorage = { getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };

test('날짜는 이 컴퓨터 날짜 · 하루 한 번', () => {
  assert.equal(U.localDay(new Date(2026, 11, 3, 23, 59)), '2026-12-03');
  assert.equal(U.localDay(new Date(2026, 0, 5, 0, 1)), '2026-01-05');
  assert.equal(U.pingDue(true, null, '2026-12-03'), true);
  assert.equal(U.pingDue(true, '2026-12-03', '2026-12-03'), false);
  assert.equal(U.pingDue(true, '2026-12-02', '2026-12-03'), true);
  assert.equal(U.pingDue(false, null, '2026-12-03'), false, '끄면 안 보냄');
});

test('켜진 동안: 같은 날 여러 번 봐도 한 번 · 자정 넘기면 또 한 번 · 부름이 거절되면(앱 잠김) 날짜를 안 적고 다음에 · 끄면 0', async () => {
  mem.clear();
  let now = new Date(2026, 11, 3, 9), sent = [], refused = false;
  // 러스트는 받으면 바로 "sent" 를 돌려준다(네트워크 결과는 기다리지 않는다 — 실패해도 다시 안 보냄은 러스트 몫).
  const p = U.startUsagePing(async (cmd, args) => { if (refused) throw Error('APP_LOCKED'); sent.push([cmd, args]); return 'sent'; }, () => now, 1e9);
  p.stop();
  await p.tick(); await p.tick(); await p.tick();
  assert.deepEqual(sent.map(([c, a]) => [c, a.day]), [['usage_ping', '2026-12-03']], '몸은 러스트가 만든다 — 화면은 날짜와 달 번호(t)만');
  assert.deepEqual(Object.keys(sent[0][1]).sort(), ['day', 't']);
  assert.match(sent[0][1].t, /^[0-9a-f]{32}$/);
  now = new Date(2026, 11, 4, 0, 30);
  refused = true; await p.tick(); assert.equal(sent.length, 1);
  assert.equal(mem.get('rv-usage-stats-day'), '2026-12-03', '잠겨서 거절되면 오늘 날짜를 적지 않는다');
  refused = false; await p.tick(); assert.equal(sent.length, 2, '잠금을 푼 뒤 그날 한 번은 보낸다');
  await p.tick(); assert.equal(sent.length, 2, '그날은 다시 보내지 않는다');
  now = new Date(2026, 11, 4, 23, 0); await p.tick(); assert.equal(sent.length, 2);
  now = new Date(2026, 11, 5, 0, 10); await p.tick(); assert.equal(sent.length, 3, '다음 날 한 번');
  assert.equal(U.usageOn(), true, '기본 켬');
  U.setUsageOn(false);
  now = new Date(2026, 11, 6, 8);
  await p.tick();
  assert.equal(sent.length, 3, '끄면 보내지 않는다');
});

test('12-08 달마다 무작위 번호 t: 같은 달 그대로 · 달 바뀌면 교체 · {month, token} 로만 저장 · 끄면 안 만듦 · 적지 못하면 t 없이', async () => {
  mem.clear();
  const fill = v => () => new Uint8Array(16).fill(v);
  assert.equal(U.monthToken(new Date(2026, 11, 8), fill(0xab)), 'ab'.repeat(16));
  assert.deepEqual(JSON.parse(mem.get('rv-usage-stats-month')), { month: '2026-12', token: 'ab'.repeat(16) });
  assert.equal(U.monthToken(new Date(2026, 11, 31, 23), fill(0xcd)), 'ab'.repeat(16), '같은 달 = 같은 번호');
  assert.equal(U.monthToken(new Date(2027, 0, 1, 0, 5), fill(0xcd)), 'cd'.repeat(16), '달이 바뀌면 새 번호');
  assert.deepEqual(JSON.parse(mem.get('rv-usage-stats-month')), { month: '2027-01', token: 'cd'.repeat(16) });
  for (const raw of ['x', '{"month":"2027-01","token":"ZZ"}', 'null']) { mem.set('rv-usage-stats-month', raw); assert.equal(U.monthToken(new Date(2027, 0, 2), fill(0x11)), '11'.repeat(16), raw); }
  assert.equal(U.monthToken(new Date(2027, 0, 2), () => new Uint8Array(4)), '11'.repeat(16), '저장된 것이 맞으면 난수는 부르지 않는다');
  mem.clear();
  assert.equal(U.monthToken(new Date(2027, 0, 2), () => new Uint8Array(4)), undefined, '난수가 이상하면 t 없이');
  assert.match(U.monthToken(new Date(2027, 1, 2)), /^[0-9a-f]{32}$/, '기본은 crypto.getRandomValues');

  mem.clear();
  let now = new Date(2026, 11, 8, 9); const sent = [];
  let seq = 0xaa; const p = U.startUsagePing(async (cmd, args) => { sent.push([cmd, args]); return 'sent'; }, () => now, 1e9, () => new Uint8Array(16).fill(++seq));
  p.stop();
  await p.tick();
  assert.deepEqual(sent, [['usage_ping', { day: '2026-12-08', t: 'ab'.repeat(16) }]]);
  now = new Date(2026, 11, 20, 9); await p.tick();
  assert.equal(sent[1][1].t, sent[0][1].t, '같은 달 다른 날 = 같은 번호');
  sent.pop();
  now = new Date(2027, 0, 1, 9); await p.tick();
  assert.notEqual(sent[1][1].t, sent[0][1].t, '새 달 → 새 번호');
  assert.deepEqual(Object.keys(sent[1][1]).sort(), ['day', 't']);
  // 적지 못하는 저장소 → t 없이(매일 새 번호로 부풀지 않게)
  const realSet = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = (k, v) => { if (k !== 'rv-usage-stats-month') mem.set(k, String(v)); };
  mem.delete('rv-usage-stats-month');
  now = new Date(2027, 1, 1, 9); await p.tick();
  assert.deepEqual(sent[2][1], { day: '2027-02-01' });
  globalThis.localStorage.setItem = realSet;
  // 끄면 번호도 만들지 않는다
  mem.clear(); U.setUsageOn(false);
  now = new Date(2027, 2, 1, 9); await p.tick();
  assert.equal(sent.length, 3);
  assert.equal(mem.has('rv-usage-stats-month'), false);
});
