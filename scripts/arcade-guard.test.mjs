// 12-07 오락실 WebRTC 막이 — 복사본(src-tauri/src/arcade_guard.js)이 지갑 저장소 scripts/arcade-guard.mjs 의 ARCADE_GUARD_JS 와 같은 바이트인지,
// 미리보기 칸(arcade_preview.rs)이 그것을 끼우고 해시만 허용하는지. 실제로 막는지는 지갑 저장소 scripts/browser-game-sandbox.mjs(크롬·WebKit)가 같은 바이트로 본다.
//   실행: node --test scripts/arcade-guard.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../src-tauri/src/arcade_guard.js', import.meta.url));
const rs = readFileSync(new URL('../src-tauri/src/arcade_guard.rs', import.meta.url), 'utf8');
const preview = readFileSync(new URL('../src-tauri/src/arcade_preview.rs', import.meta.url), 'utf8');

test('막이 복사본: 고정한 sha256 · ASCII · LF · 스크립트 태그를 깨는 글자 없음', () => {
  const pinned = /pub const GUARD_SHA256: &str = "([0-9a-f]{64})";/.exec(rs)?.[1];
  assert.equal(createHash('sha256').update(js).digest('hex'), pinned, 'arcade_guard.js 가 바뀌었다 — 지갑 저장소와 함께 바꾸고 GUARD_SHA256 을 맞춘다');
  assert.equal(`'sha256-${createHash('sha256').update(js).digest('base64')}'`, /assert_eq!\(csp_hash\(\), "('sha256-[^"]+')"\);/.exec(rs)?.[1]);
  const text = js.toString('latin1');
  assert.ok(!/[^\x09\x0a\x20-\x7e]/.test(text) && !/<\/script|<!--|\\|`/i.test(text) && !text.endsWith('\n'));
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate', 'WebTransport', 'mediaDevices', 'getUserMedia']) assert.ok(text.includes(`"${name}"`), name);
  assert.match(readFileSync(new URL('../.gitattributes', import.meta.url), 'utf8'), /^src-tauri\/src\/arcade_guard\.js text eol=lf$/m);
});

test('미리보기 칸: HTML 에 막이를 끼우고(도우미 뒤에 끼워 문서의 첫 스크립트) · CSP 는 해시만 · HTML 아닌 파일은 스크립트 없는 정책', () => {
  assert.match(preview, /crate::arcade_guard::inject\(&shimmed\)/);
  assert.match(preview, /script-src \{base\} \{guard\};/);
  assert.ok(!/script-src[^;"]*unsafe-inline/.test(preview) && !/script-src[^;"]*unsafe-eval/.test(preview));
  assert.match(preview, /frame-src 'none'; child-src 'none';/);
  assert.match(preview, /pub fn asset_csp\(\) -> &'static str \{ "default-src 'none'; base-uri 'none'; form-action 'none'; sandbox" \}/);
  assert.match(preview, /if ct\.starts_with\("text\/html"\) \{ csp\(&base\) \} else \{ asset_csp\(\)\.to_string\(\) \}/);
});
