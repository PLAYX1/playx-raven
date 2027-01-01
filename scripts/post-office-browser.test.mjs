// 01-02 설치하면 우체국: 처음 안내 · 끄기 · 설정 카드. 실제 Chrome, 빌드된 dist, 합성 자료(바깥 연결·내려받기 없음).
//   RV_DIST=<dist> node --test scripts/post-office-browser.test.mjs   (RV_SHOTS · RV_THEME)
// 뒤쪽 판단(무엇을 언제 여나)은 src-tauri/src/outside.rs 시험이 본다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..'), SHOTS = process.env.RV_SHOTS || '', THEME = process.env.RV_THEME || 'light';
let work, dist, server, origin, browser;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-post-ui-'));
  dist = process.env.RV_DIST || join(work, 'dist');
  if (!process.env.RV_DIST) execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webp': 'image/webp', '.json': 'application/json' };
  server = createServer(async (req, res) => {
    try {
      const path = resolve(dist, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (path !== dist && !path.startsWith(dist + sep)) throw Error('path');
      const file = path === dist ? join(dist, 'index.html') : path;
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' }); res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = 'http://127.0.0.1:' + server.address().port;
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: join(work, 'chrome') });
});
after(async () => { await browser?.close(); server?.close(); if (work) rmSync(work, { recursive: true, force: true }); });

const STATE = { on: true, notice: true, tell: true, tool: false, opening: false, metered: false, count: 0, bytes: 0, outside: false, announced: false, role: 'helper', region: '', peers: [], pause: 'no-outside', fixed: false, core_sync: null };
function backend(d) {
  localStorage.setItem('playx-raven-lang', d.lang); localStorage.setItem('rv-v2-backup-reminded', '1');
  window.__set = []; window.__got = []; window.__po = { ...d.state }; window.__waiting = d.waiting;
  const real = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (/^tunnel_(install|start|stop)$/.test(cmd)) { window.__got.push(cmd); if (cmd === 'tunnel_stop') window.__tunnel = { installed: true, running: false, post: false, url: null }; return {}; }
    if (cmd === 'tunnel_status' && window.__tunnel) return { ...window.__tunnel };
    if (cmd === 'post_office_get' && window.__locked) throw new Error('잠겨 있습니다');
    if (cmd === 'boot_first_state') return { waiting: window.__waiting };
    if (cmd === 'post_office_get') return { ...window.__po };
    if (cmd === 'post_office_set') { window.__set.push(args.on); Object.assign(window.__po, { on: args.on, notice: false, tell: false, opening: args.on }); return { ...window.__po }; }
    return real(cmd, args);
  };
}
async function open(state = {}, { width = 1440, height = 900, lang = 'ko', waiting = false } = {}) {
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width, height });
  await page.setRequestInterception(true);
  page.on('request', (r) => ((/^(blob|data):/.test(r.url()) || (new URL(r.url()).origin === origin && r.method() === 'GET')) ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme: THEME, sales: false, seller: false });
  await page.evaluateOnNewDocument(backend, { state: { ...STATE, ...state }, lang, waiting });
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on'), { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 500));
  return { page, errors };
}
const note = (page) => page.evaluate(() => document.querySelector('.po-note')?.innerText || '');
const press = (page, label) => page.evaluate((l) => [...document.querySelectorAll('.po-note button')].find((b) => b.textContent === l).click(), label);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, THEME + '-post-' + name + '.png') }); };
const card = (page) => page.evaluate(() => {
  const c = document.querySelector('#post-office-card');
  return { find: c.querySelector('#po-find').textContent, get: !c.querySelector('#po-outside').hidden, on: c.querySelector('#po-on').checked };
});

test('처음 안내: 도구를 받는다는 것까지 말하고, 누르기 전에는 아무것도 받지 않는다', async () => {
  const { page, errors } = await open();
  const said = await note(page);
  assert.match(said, /다른 사람들의 채팅/); assert.match(said, /내용은 볼 수 없어요/); assert.match(said, /연결 도구/); assert.match(said, /잠시 뒤 켜져요/); assert.match(said, /지갑은 그대로/);
  assert.deepEqual(await page.evaluate(() => [window.__set, window.__got]), [[], []]);
  const box = await page.evaluate(() => { const r = document.querySelector('.po-note').getBoundingClientRect(); return { in: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, tall: [...document.querySelectorAll('.po-note button')].every((b) => b.getBoundingClientRect().height >= 48) }; });
  assert.deepEqual(box, { in: true, tall: true });
  await shot(page, 'notice');
  await press(page, '쪽지 전해 주기 켜기');
  assert.deepEqual(await page.evaluate(() => window.__set), [true]);
  assert.equal(await note(page), '');
  assert.match((await card(page)).find, /여는 중이에요/); assert.equal((await card(page)).get, false);
  assert.deepEqual(errors, []); await page.close();
});

test('「끄기」를 누르면 꺼지고 바깥 창구를 열지 않는다', async () => {
  const { page } = await open({ tool: true });
  assert.doesNotMatch(await note(page), /연결 도구/, '도구가 있으면 받는다는 말을 하지 않는다');
  await press(page, '안 할래요');
  assert.deepEqual(await page.evaluate(() => [window.__set, window.__got]), [[false], []]);
  assert.equal((await card(page)).on, false); await page.close();
});

test('알릴 일이 없는 컴퓨터·이미 본 사람·첫 지갑을 정하기 전에는 안내가 없다', async () => {
  for (const [s, o] of [[{ tell: false }, {}], [{ notice: false, tell: false }, {}], [{}, { waiting: true }]]) {
    const { page } = await open(s, o);
    assert.equal(await note(page), '', JSON.stringify([s, o]));
    assert.deepEqual(await page.evaluate(() => window.__set), [], '보지 않은 안내를 본 것으로 적었다');
    await page.close();
  }
});

test('좁은 창과 다른 말에서도 잘리지 않는다', async () => {
  for (const [lang, width] of [['ko', 400], ['en', 400], ['ja', 800], ['zh', 800]]) {
    const { page } = await open({}, { lang, width, height: 700 });
    const r = await page.evaluate(() => { const n = document.querySelector('.po-note'), b = n.getBoundingClientRect(); return { text: n.innerText, fit: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight, one: [...n.querySelectorAll('button')].every((x) => x.scrollWidth <= x.clientWidth + 1) }; });
    assert.ok(r.fit && r.one, lang + width);
    if (lang !== 'ko') assert.doesNotMatch(r.text, /[가-힣]/, lang);
    await shot(page, lang + width); await page.close();
  }
});

test('설정 카드: 요금이 드는 망과 열린 뒤를 사실대로 말한다', async () => {
  let o = await open({ notice: false, tell: false, metered: true });
  assert.match((await card(o.page)).find, /데이터 요금/); assert.equal((await card(o.page)).get, false); await o.page.close();
  o = await open({ notice: false, tell: false, outside: true, announced: true, pause: null });
  assert.match((await card(o.page)).find, /알렸어요/); await o.page.close();
});

// 01-02 보안 검토: 창구만 열린 컴퓨터에서 끄려던 사람이 「켜기」를 눌러 손님 화면까지 열던 자리.
test('바깥 연결 화면: 창구만 열렸으면 닫는 단추가 따로 있고, 닫으면 손님 화면을 열지 않는다', async () => {
  for (const [lang, width] of [['ko', 1440], ['ko', 400], ['en', 800]]) {
    const { page, errors } = await open({ notice: false, tell: false, outside: true, announced: true, pause: null }, { lang, width });
    await page.evaluate(() => { window.__tunnel = { installed: true, running: false, post: true, url: null }; document.querySelector('#d-out-row').click(); });
    await page.waitForSelector('#pt-post-off', { timeout: 8000 });
    const r = await page.evaluate(() => ['#pt-out-go', '#pt-post-off'].map((s) => { const b = document.querySelector(s), k = b.getBoundingClientRect(); return { text: b.textContent.trim(), ok: k.height >= 44 && k.right <= innerWidth && b.scrollWidth <= b.clientWidth + 1 }; }));
    assert.ok(r.every((x) => x.ok), JSON.stringify(r));
    if (lang === 'ko') assert.deepEqual(r.map((x) => x.text), ['손님 화면도 열기', '쪽지 창구 닫기']); else assert.doesNotMatch(r.map((x) => x.text).join(), /[가-힣]/);
    await shot(page, 'outside-' + lang + width);
    await page.evaluate(() => document.querySelector('#pt-post-off').click());
    await page.waitForFunction(() => !document.querySelector('#pt-post-off'), { timeout: 8000 });
    assert.deepEqual(await page.evaluate(() => window.__got), ['tunnel_stop']);
    if (lang === 'ko') assert.match(await page.evaluate(() => document.querySelector('#pt-out-say').textContent), /닫았어요/);
    assert.deepEqual(errors, []); await page.close();
  }
});
