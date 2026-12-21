// 12-09 AI 연결(MCP) 화면 쪽 — 규칙(src/mcp-local-rules.ts) · 알림 일꾼(src/mcp-local.ts) · 문구·자리 정적 검사.
// 러스트 창구(Host·Origin·토큰·꺼짐·잠김·경로·한도·도구 다섯)는 src-tauri/src/mcp_local.rs 시험이 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { language: 'ko-KR' }, configurable: true });
const load = async (entry) => {
  const b = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty' } });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', b.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
  return mod.exports;
};
const R = await load('src/mcp-local-rules.ts');
const M = await load('src/mcp-local.ts');
const { MCP_LOCAL_COPY } = await load('src/mcp-local-copy.ts');
const TOK = 'a1'.repeat(24), ID = 'b2'.repeat(16);
const meta = { title: 'Star Run', description: '', genre: 'arcade', priceSats: '0', minutes: 3, tag: 'STAR_RUN', mode: 'open' };

test('상태: 켜졌을 때만 토큰 · 모양이 틀리면 꺼진 것', () => {
  const on = R.stateOf({ on: true, port: 8792, url: 'http://127.0.0.1:8792/mcp', token: TOK, inbox: '/x/ai-inbox' });
  assert.equal(on.on, true); assert.equal(on.token, TOK);
  assert.equal(R.stateOf({ on: false, url: 'http://127.0.0.1:8792/mcp', token: TOK }).token, null);
  for (const bad of [{ on: true, url: 'http://127.0.0.1:8792/mcp', token: 'short' }, { on: true, url: 'http://0.0.0.0:8792/mcp', token: TOK }, { on: true, url: 'https://evil.example/mcp', token: TOK }, null, 'x']) {
    assert.equal(R.stateOf(bad).on, false, JSON.stringify(bad));
  }
});

test('Claude Code 등록 명령은 정해진 모양 하나', () => {
  const s = R.stateOf({ on: true, port: 8792, url: 'http://127.0.0.1:8792/mcp', token: TOK });
  assert.equal(R.claudeAddCommand(s), `claude mcp add --transport http ravenvault-local http://127.0.0.1:8792/mcp --header "Authorization: Bearer ${TOK}"`);
  assert.equal(R.claudeAddCommand(R.stateOf({ on: false })), '');
});

test('올리기 문: AI 초안은 미리보기를 연 뒤 + 체크 · 사람이 고른 폴더는 예전처럼 체크만', () => {
  assert.equal(R.goReady({ agree: true, previewed: false, fromAi: true }), false);
  assert.equal(R.goReady({ agree: false, previewed: true, fromAi: true }), false);
  assert.equal(R.goReady({ agree: true, previewed: true, fromAi: true }), true);
  assert.equal(R.goReady({ agree: true, previewed: false, fromAi: false }), true);
  assert.equal(R.goReady({ agree: false, previewed: true, fromAi: false }), false);
});

test('미리보기 주소: 127.0.0.1:8791 열쇠 길 + 안전한 시작 파일만', () => {
  const base = `http://127.0.0.1:8791/arcade-preview/${'c'.repeat(48)}/`;
  assert.equal(R.previewUrl(base, 'index.html'), base + 'index.html');
  for (const e of ['../x.html', '.hidden.html', 'a//b.html', 'a b.html', '/abs.html', '']) assert.equal(R.previewUrl(base, e), '', e);
  for (const b of ['http://127.0.0.1:8790/arcade-preview/' + 'c'.repeat(48) + '/', 'https://evil.example/', base.slice(0, -2) + '/']) assert.equal(R.previewUrl(b, 'index.html'), '', b);
});

test('초안 목록: 모양이 맞는 AI 초안만', () => {
  const ok = { id: ID, status: 'needs-confirm', meta, scan: {}, source: 'mcp' };
  assert.deepEqual(R.draftsOf([ok, { ...ok, source: 'phone' }, { ...ok, id: 'x' }, { ...ok, status: 'done' }, { ...ok, meta: null }, null]), [ok]);
  assert.deepEqual(R.draftsOf('nope'), []);
});

test('알림 일꾼은 초안 목록만 읽는다(올리기·서명·붙잡기 명령을 부르지 않는다)', async () => {
  const calls = [];
  const invoke = async (cmd) => { calls.push(cmd); return cmd === 'arcade_mcp_drafts' ? [{ id: ID, status: 'needs-confirm', meta, scan: {}, source: 'mcp' }] : null; };
  const opened = [];
  const w = M.startMcpDrafts(invoke, (d) => opened.push(d), 60_000);
  const list = await w.tick();
  w.stop();
  assert.equal(list.length, 1);
  assert.deepEqual(calls, ['arcade_mcp_drafts']);
  assert.deepEqual(opened, [], '띠 단추를 누르기 전에는 확인 화면도 열지 않는다');
});

const FORBIDDEN = ['보장', '보호', '안전거래', '에스크로', '수익', '투자', '시세', '스트리밍', 'Suno', '수노', '당근', '토렌트', '앱스토어', '아무 파일', '보상', '이자', '벌기'];

test('문구: 금지어 없음 · 영·일·중 다 있음', () => {
  for (const [ko, vals] of Object.entries(MCP_LOCAL_COPY)) {
    for (const w of FORBIDDEN) assert.ok(!ko.includes(w), `${w}: ${ko}`);
    assert.equal(vals.length, 3); for (const v of vals) assert.ok(v.trim(), ko);
  }
  const html = readFileSync('index.html', 'utf8');
  const card = html.slice(html.indexOf('id="mcp-local-card"'), html.indexOf('id="mcp-local-note"'));
  for (const w of FORBIDDEN) assert.ok(!card.includes(w), w);
  for (const m of card.matchAll(/>([^<>{}]*[가-힯][^<>{}]*)</g)) assert.ok(MCP_LOCAL_COPY[m[1].trim()] || ['복사'].includes(m[1].trim()), `사전에 없음: ${m[1]}`);
});

test('설정 카드: 기본 꺼짐 스위치 · 단추는 한 줄 · style 없음', () => {
  const html = readFileSync('index.html', 'utf8');
  const card = html.slice(html.indexOf('id="mcp-local-card"'), html.indexOf('id="mcp-local-note"'));
  assert.match(card, /<input type="checkbox" id="mcp-local-on" class="sx-sw" role="switch" \/>/, '기본 꺼짐(checked 없음)');
  assert.ok(!/style=/.test(card));
  for (const b of card.matchAll(/<button [^>]*>/g)) assert.match(b[0], /class="mcp-btn"/);
  assert.match(readFileSync('src/arcade-market.css', 'utf8'), /\.mcp-btn \{ white-space: nowrap;/);
});

test('확인 화면: AI 초안은 미리보기 문 · 권리 체크 · 받는 주소 칸은 AI 글에서 채우지 않는다', () => {
  const up = readFileSync('src/arcade-upload.ts', 'utf8');
  assert.equal((up.match(/wireGate\(go\)/g) || []).length, 2, '두 확인 칸 다');
  assert.equal((up.match(/step\.innerHTML = confirmBox\(/g) || []).length, 2, '두 확인 칸이 같은 틀');
  assert.ok(up.includes('goReady({ agree: agree.checked, previewed, fromAi })'));
  assert.match(up, /frame\.onload = \(\) => \{\s*previewed = true;/);
  assert.match(up, /미리보기 다시 열기[\s\S]{0,80}pv\.disabled = false/, '연 뒤에는 보조 단추로 다시 켠다');
  const css = readFileSync('src/arcade-market.css', 'utf8');
  assert.ok(!/\.ar-cf-acts \{[^}]*position: (sticky|fixed)/.test(css), '단추 띠는 고정하지 않는다 — 경고와 받는 곳을 가렸다(2026-12-17 검토)');
  assert.match(css, /\.ar-cf-acts \.row button \{ min-height: 44px; white-space: nowrap;/);
  const fill = up.slice(up.indexOf('function fillPreset'), up.indexOf('function reviewOpen'));
  assert.ok(!/payto/i.test(fill), 'fillPreset 는 받는 주소를 건드리지 않는다');
  const src = readFileSync('src/mcp-local.ts', 'utf8');
  for (const cmd of ['sign_message', 'send_rvn', 'issue_asset', 'reissue', 'arcade_pin_folder', 'ipfs_add', 'arcade_listing_publish', 'arcade_phone_report']) assert.ok(!src.includes(cmd), cmd);
});

await load('scripts/mcp-song-prefill.test.ts');
