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

test('켜진 동안: 같은 날 여러 번 봐도 한 번 · 자정 넘기면 또 한 번 · 실패해도 다시 안 보냄 · 끄면 0', async () => {
  mem.clear();
  let now = new Date(2026, 11, 3, 9), sent = [], fail = false;
  const p = U.startUsagePing(async (cmd, args) => { if (fail) throw Error('net'); sent.push([cmd, args]); }, () => now, 1e9);
  p.stop();
  await p.tick(); await p.tick(); await p.tick();
  assert.deepEqual(sent, [['usage_ping', { day: '2026-12-03' }]], '몸은 러스트가 만든다 — 화면은 날짜만');
  now = new Date(2026, 11, 4, 0, 30);
  fail = true; await p.tick(); assert.equal(sent.length, 1);
  fail = false; await p.tick(); assert.equal(sent.length, 1, '실패해도 그날은 다시 보내지 않는다(계약)');
  now = new Date(2026, 11, 4, 23, 0); await p.tick(); assert.equal(sent.length, 1);
  now = new Date(2026, 11, 5, 0, 10); await p.tick(); assert.equal(sent.length, 2, '다음 날 한 번');
  assert.equal(U.usageOn(), true, '기본 켬');
  U.setUsageOn(false);
  now = new Date(2026, 11, 6, 8);
  await p.tick();
  assert.equal(sent.length, 2, '끄면 보내지 않는다');
});
