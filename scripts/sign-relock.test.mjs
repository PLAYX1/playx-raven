// 12-18 키오스크 실측: 올리기 앞에서 지갑을 60초만 열어, 파일 보관·서명 확인 창을 기다리는 사이 다시 잠겨
// 「확인」을 눌렀는데도 「그만뒀어요」가 떴다. ① 서명 바로 앞에서 다시 연다 ② 잠겨 실패하면 한 번 더 열고 다시 묻는다
// ③ 취소만 「그만뒀어요」, 나머지 실패는 「서명하지 못했어요」.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

globalThis.navigator ??= { language: 'ko' };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const built = await build({ stdin: { contents: "export { tauriSongSellPorts } from './src/song-sell'; export * from './src/song-sell-core';", resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.txt': 'text' } });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const S = mod.exports;

const digest = new Uint8Array(32);
const ok = new Uint8Array(64).fill(7);
function ports(signs, unlocks) {
  const log = [];
  const storeKey = { info: async () => null, signerFor: () => async () => { log.push('sign'); const r = signs.shift(); if (r instanceof Error) throw r; return r; } };
  const p = S.tauriSongSellPorts(async () => ({}), storeKey, { unlock: async () => { log.push('unlock'); return unlocks.shift() ?? true; } });
  return { sign: p.signerFor('product', {}), log };
}

test('서명 바로 앞에서 지갑을 다시 연다', async () => {
  const { sign, log } = ports([ok], [true]);
  assert.deepEqual(await sign(digest), ok);
  assert.deepEqual(log, ['unlock', 'sign']);
});
test('확인 창을 기다리다 잠기면 한 번 더 열고 다시 묻는다', async () => {
  const { sign, log } = ports([new Error('[SEED_LOCKED] 지갑이 잠겨 있어요'), ok], [true, true]);
  assert.deepEqual(await sign(digest), ok);
  assert.deepEqual(log, ['unlock', 'sign', 'unlock', 'sign']);
});
test('두 번째에도 잠기면 거기서 멈춘다(무한 반복 없음)', async () => {
  const { sign, log } = ports([new Error('[SEED_LOCKED] a'), new Error('[SEED_LOCKED] b')], [true, true]);
  await assert.rejects(sign(digest), /SEED_LOCKED/);
  assert.deepEqual(log, ['unlock', 'sign', 'unlock', 'sign']);
});
test('지갑 열기를 취소하면 서명하지 않고 「그만둠」', async () => {
  const { sign, log } = ports([ok], [false]);
  await assert.rejects(sign(digest), e => S.isSignDeclined(e));
  assert.deepEqual(log, ['unlock']);
});
test('잠김이 아닌 실패는 다시 묻지 않는다', async () => {
  const { sign, log } = ports([new Error('노드가 바빠요')], [true]);
  await assert.rejects(sign(digest), /노드가 바빠요/);
  assert.deepEqual(log, ['unlock', 'sign']);
});
test('취소와 실패는 다른 말', () => {
  assert.equal(S.isSignDeclined(new Error('사장님이 서명을 허락하지 않았어요.')), true);
  assert.equal(S.isSignDeclined('사장님이 서명을 허락하지 않았어요.'), true);
  assert.equal(S.isSignDeclined(new Error('[SEED_LOCKED] x')), false);
  assert.notEqual(S.SAY.sign, S.SAY.signFailed);
  assert.match(S.SAY.signFailed, /서명하지 못했어요/);
});

// 12-18 키오스크: 큰 지갑은 잠금 상태 질문(화면용 3초)이 「노드가 바빠」로 끝난다 — 그것만으로 올리기를 멈추지 않는다.
import { readFileSync as __read } from 'node:fs';
test('잠금 상태가 바쁘면 다시 묻고, 그래도 모르면 암호를 묻는다(멈추지 않는다)', () => {
  const m = __read(new URL('../src/main.ts', import.meta.url), 'utf8');
  const i = m.indexOf('async function ensureUnlockedStrict('), f = m.slice(i, m.indexOf('\n}\n', i));
  assert.match(f, /isNodeBusy\(errText\(e\)\)/);
  assert.match(f, /for \(let i = 0; i < 3 && !lock; i\+\+\)/);
  assert.match(f, /lastStrictUnlock = 0; return true;/, '방금 연 지름길은 한 번만');
  assert.match(f, /lastStrictUnlock = Date\.now\(\); return true;/);
});
