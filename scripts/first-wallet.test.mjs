// 완전히 새 컴퓨터의 첫 결정(src/first-wallet.ts) — 가짜 DOM·가짜 invoke 만. 노드·지갑·네트워크 없음.
// 12-11: 첫 질문 팝업이 사라진 뒤 새 컴퓨터에서 노드가 영영 안 켜졌다(boot.rs first_wait). 첫 화면 한 줄이 그 기다림을 푼다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

async function moduleAt(path) {
  const built = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
  return mod.exports;
}
const F = await moduleAt('src/first-wallet.ts');
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function fixture(answers) {
  const nodes = new Map();
  const el = id => { const n = { id, hidden: false, disabled: false, textContent: '', on: new Map(), addEventListener(k, f) { this.on.set(k, f); } }; nodes.set(id, n); return n; };
  for (const id of ['v2-first', 'v2-first-new', 'v2-first-words', 'v2-first-file', 'v2-first-say']) el(id);
  nodes.get('v2-first').hidden = true;
  const calls = [], timers = new Map(); let serial = 0, words = 0, file = 0, started = 0;
  const invoke = async (cmd) => { calls.push(cmd); const a = answers[cmd]; if (a instanceof Error) throw a; return typeof a === 'function' ? a() : a; };
  const api = F.wireFirstWallet({
    invoke, words: () => words++, file: () => file++, started: () => started++,
    doc: { getElementById: id => nodes.get(id) ?? null },
    every: (f, ms) => { const id = ++serial; timers.set(id, { f, ms }); return id; },
    stop: id => timers.delete(id),
  });
  const click = async id => { await nodes.get(id).on.get('click')(); await flush(); };
  return { api, nodes, calls, timers, click, counts: () => ({ words, file, started }) };
}

test('기다리는 중이면 첫 화면에 「새 지갑 만들기」가 보이고, 누르면 boot_first_go 가 기다림을 푼다', async () => {
  let waiting = true;
  const f = fixture({ boot_first_state: () => ({ waiting }), boot_first_go: () => { waiting = false; return { ok: true }; } });
  assert.equal(await f.api.paint(), true);
  assert.equal(f.nodes.get('v2-first').hidden, false);
  assert.equal(f.timers.size, 1, '보이는 동안만 가볍게 다시 본다');
  await f.click('v2-first-new');
  assert.ok(f.calls.includes('boot_first_go'));
  assert.equal(f.nodes.get('v2-first').hidden, true);
  assert.equal(f.timers.size, 0, '사라지면 다시 보기를 멈춘다');
  assert.equal(f.counts().started, 1);
});

test('기다리지 않으면(지갑·장부가 있거나 이미 켬) 아무것도 안 보인다', async () => {
  const f = fixture({ boot_first_state: { waiting: false } });
  assert.equal(await f.api.paint(), false);
  assert.equal(f.nodes.get('v2-first').hidden, true);
  assert.equal(f.timers.size, 0);
});

test('못 읽으면 「지갑이 없어요」라고 말하지 않는다', async () => {
  const f = fixture({ boot_first_state: new Error('no') });
  assert.equal(await f.api.paint(), false);
  assert.equal(f.nodes.get('v2-first').hidden, true);
  assert.equal(F.waitingFrom(null), false);
  assert.equal(F.waitingFrom({ waiting: 'yes' }), false);
});

test('옛 지갑이 있는 사람은 되살리기로 간다 — 새 지갑을 먼저 만들지 않는다', async () => {
  const f = fixture({ boot_first_state: { waiting: true } });
  await f.api.paint();
  await f.click('v2-first-words');
  await f.click('v2-first-file');
  assert.deepEqual(f.counts(), { words: 1, file: 1, started: 0 });
  assert.ok(!f.calls.includes('boot_first_go'));
});

test('되살리기로 지갑 파일이 생기면(러스트가 기다림을 끝냄) 다음 다시 보기에서 사라진다', async () => {
  let waiting = true;
  const f = fixture({ boot_first_state: () => ({ waiting }) });
  await f.api.paint();
  waiting = false;
  [...f.timers.values()][0].f();
  await flush();
  assert.equal(f.nodes.get('v2-first').hidden, true);
  assert.equal(f.timers.size, 0);
});

test('첫 화면 HTML 에 단추가 있고, 첫 질문 팝업(#hello)은 여전히 열지 않는다', () => {
  const html = readFileSync('index.html', 'utf8');
  assert.match(html, /id="v2-first-new"/);
  // 네온 12-11: 반기는 머리글 · 기술어 없는 대기 문구.
  assert.match(html, /id="v2-first-sum">받고 보내고 보관하는 내 지갑을 이 컴퓨터에 만들어요\.</);
  assert.match(html, /id="v2-first-t">반가워요\. 먼저 지갑을 준비해 볼까요\?</);
  const fw = readFileSync('src/first-wallet.ts', 'utf8');
  assert.match(fw, /새 지갑을 만들고 있어요\. 준비가 끝나면 잔액이 보여요\./);
  assert.doesNotMatch(fw.replace(/^\s*(\/\/|\*|\/\*).*$/gm, ''), /t\("[^"]*노드/);
  // 페이블 12-11: 모드를 안 고르고 다 켜므로, 무엇이 켜지는지(우체국 포함) 단추 아래에서 말한다.
  assert.match(html, /id="v2-first-note">대화·가게·파일 보관도 함께 켜지고, 다른 사람의 대화를 이어 주는 작은 우체국 역할도 해요\. 원하시면 설정에서 지갑만 쓰도록 바꿀 수 있어요\.</);
  const main = readFileSync('src/main.ts', 'utf8');
  assert.match(main, /wireFirstWallet\(/);
  assert.match(main, /startup never opens the chooser/);
});

test('보라 카드 안 글자는 밝고(대비 4.5:1 이상), 줄 안 글자 단추는 64px 로 안 벌어진다', () => {
  const css = readFileSync('src/desk-v2.css', 'utf8');
  const bg = css.match(/--v2-money:\s*#([0-9A-Fa-f]{6})/)[1];
  const lum = h => { const c = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(x => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const mix88 = [0, 2, 4].map(i => Math.round(255 * 0.88 + parseInt(bg.slice(i, i + 2), 16) * 0.12).toString(16).padStart(2, '0')).join('');
  assert.ok(ratio('ffffff', bg) >= 4.5);
  assert.ok(ratio(mix88, bg) >= 4.5, `88% 흰 글자 대비 ${ratio(mix88, bg).toFixed(2)}`);
  const rule = sel => (css.match(new RegExp(sel.replace(/[.#]/g, m => '\\' + m) + '\\s*\\{([^}]*)\\}')) || [])[1] || '';
  for (const sel of ['.v2-money .v2-first-note', '.v2-money .v2-first-old', '.v2-money .v2-first-t']) assert.match(rule(sel), /color:(#fff|rgba\(255,255,255,\.88\))/, sel);
  const link = rule('.v2-money .v2-first-old .linkbtn');
  assert.match(link, /min-height:0 !important/);
  assert.match(link, /color:#fff !important/);
});

test('기다리는 동안 「내 돈」 카드는 첫 카드 하나만 — 전폭 주황 주 단추(대비 4.5 이상) · 지갑이 생기면 받기:보내기 반반', async () => {
  const css = readFileSync('src/desk-v2.css', 'utf8');
  const resp = readFileSync('src/responsive.css', 'utf8');
  assert.match(css, /\.overview\.v2-first-on > :not\(#v2-first\) \{ display:none !important; \}/);
  assert.match(css, /\.overview:has\(> #v2-first:not\(\[hidden\]\)\) > :not\(#v2-first\) \{ display:none !important; \}/);
  const btn = (css.match(/#v2-first-new \{([^}]*)\}/) || [])[1] || '';
  assert.match(btn, /width:100%/); assert.match(btn, /min-height:52px/);
  const bg = btn.match(/background:#([0-9A-Fa-f]{6})/)[1], fg = btn.match(/color:#([0-9A-Fa-f]{6})/)[1];
  const lum = h => { const c = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(x => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const [x, y] = [lum(bg), lum(fg)].sort((p, q) => q - p);
  assert.ok((x + 0.05) / (y + 0.05) >= 4.5, `주 단추 대비 ${((x + 0.05) / (y + 0.05)).toFixed(2)}`);
  for (const src of [css, resp]) assert.match(src, /\.v2-money \.overview-actions \{ display:grid[^}]*grid-template-columns:1fr 1fr; gap:12px/);
  // 클래스 길: first-wallet.ts 가 카드에 표시를 켜고 끈다.
  const classes = new Set();
  const card = { classList: { toggle: (n, on) => on ? classes.add(n) : classes.delete(n) } };
  const nodes = new Map(['v2-first', 'v2-first-new', 'v2-first-words', 'v2-first-file', 'v2-first-say'].map(id => [id, { id, hidden: true, addEventListener() {}, closest: s => s === '.overview' ? card : null }]));
  let waiting = true;
  const api = F.wireFirstWallet({ invoke: async () => ({ waiting }), words() {}, file() {}, doc: { getElementById: id => nodes.get(id) ?? null }, every: () => 1, stop() {} });
  await api.paint(); assert.ok(classes.has('v2-first-on'));
  waiting = false; await api.paint(); assert.ok(!classes.has('v2-first-on'));
});

test('윈도우에서만 방화벽 창 이름을 먼저 알려 준다', () => {
  for (const windows of [true, false]) {
    const win = { hidden: true };
    F.wireFirstWallet({ invoke: async () => ({}), words() {}, file() {}, windows, doc: { getElementById: id => (id === 'v2-first-win' ? win : null) } });
    assert.equal(win.hidden, !windows);
  }
});
