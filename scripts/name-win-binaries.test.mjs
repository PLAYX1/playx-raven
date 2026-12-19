// 윈도우 창에 뜨는 이름표(scripts/name-win-binaries.mjs) — 손으로 만든 작은 실행 파일만 쓴다. 실행하지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NAMES, rename, describe } from './name-win-binaries.mjs';

/** 구역 하나(.text)짜리 64비트 실행 파일. signed=true 면 서명 자리를 채운다. */
function tiny({ signed = false } = {}) {
  const b = Buffer.alloc(0x400), nt = 0x40, opt = nt + 24, table = opt + 240;
  b.write('MZ', 0, 'latin1'); b.writeUInt32LE(nt, 0x3c); b.writeUInt32LE(0x4550, nt);
  b.writeUInt16LE(1, nt + 6); b.writeUInt16LE(240, nt + 20); b.writeUInt16LE(0x20b, opt);
  b.writeUInt32LE(0x1000, opt + 32); b.writeUInt32LE(0x200, opt + 36);
  b.writeUInt32LE(0x2000, opt + 56); b.writeUInt32LE(0x200, opt + 60); b.writeUInt32LE(16, opt + 108);
  if (signed) { b.writeUInt32LE(0x300, opt + 112 + 32); b.writeUInt32LE(16, opt + 112 + 36); }
  b.write('.text', table, 'latin1'); b.writeUInt32LE(0x200, table + 8); b.writeUInt32LE(0x1000, table + 12);
  b.writeUInt32LE(0x200, table + 16); b.writeUInt32LE(0x200, table + 20);
  b.fill(0xc3, 0x200);
  return b;
}

test('이름표가 없으면 붙이고, 있던 내용은 그대로 둔다', () => {
  const src = tiny(), out = rename(src, NAMES['ipfs.exe']);
  assert.equal(describe(src), null);
  assert.equal(describe(out), NAMES['ipfs.exe']);
  assert.deepEqual(out.subarray(0x200, 0x400), src.subarray(0x200, 0x400));
  assert.equal(out.length % 0x200, 0);
});

test('이름표가 있으면 글자 자리만 바꾼다 — 크기도 나머지도 그대로', () => {
  const src = rename(tiny(), 'ravend (Raven node with a JSON-RPC server)'), out = rename(src, NAMES['ravend.exe']);
  assert.equal(out.length, src.length);
  assert.equal(describe(out), NAMES['ravend.exe']);
  let diff = 0; for (let i = 0; i < src.length; i++) if (src[i] !== out[i]) diff++;
  assert.ok(diff <= 90, `${diff}바이트가 바뀌었다`);
  assert.throws(() => rename(src, '가'.repeat(80)), /깁니다/);
});

test('서명된 파일·엉뚱한 파일은 건드리지 않고 멈춘다', () => {
  assert.throws(() => rename(tiny({ signed: true }), 'x'), /서명/);
  assert.throws(() => rename(Buffer.from('hello world, not a program at all'.repeat(4)), 'x'));
});

test('두 워크플로 모두 체크섬 대조 뒤에 이름을 붙이고, 앱 안내와 이름이 같다', () => {
  for (const f of ['release.yml', 'desktop-win-linux-build.yml']) {
    const s = readFileSync(`.github/workflows/${f}`, 'utf8');
    const at = s.indexOf('node scripts/name-win-binaries.mjs src-tauri/vendor');
    assert.ok(at > 0, `${f} 에 단계가 없다`);
    assert.ok(s.lastIndexOf('체크섬이 다릅니다', at) > 0 || s.lastIndexOf('해시 불일치', at) > 0, `${f}: 대조보다 먼저다`);
    assert.equal(s.slice(at).search(/체크섬이 다릅니다\. 받은|kubo 해시 불일치/), -1, `${f}: 대조가 뒤에 있다`);
  }
  const html = readFileSync('index.html', 'utf8'), main = readFileSync('src/main.ts', 'utf8'), copy = readFileSync('src/desktop-copy.ts', 'utf8');
  for (const n of Object.values(NAMES)) {
    const [en, ko] = n.replace(/ \(.*?\)/, '').split(' · ');
    for (const s of [html, main]) assert.ok(s.includes(`「${ko}」`), `안내에 ${ko} 가 없다`);
    assert.ok(copy.includes(en), `번역에 ${en} 가 없다`);
  }
});
