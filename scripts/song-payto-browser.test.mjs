// 12-07 집 곡 받는 주소 카드(src/song-payto.ts · #sp-card) — 진짜 Chrome + 가짜 Tauri(실제 앱 dist). 노드·지갑·릴레이·네트워크는 실행하지 않는다.
// ① 공식 열쇠가 아닌 컴퓨터: 카드가 없다. ② 공식 컴퓨터: 곡 다섯 · 단추 하나 → 누르면 주소 다섯이 생기고 단추가 사라진다.
// ③ 400·1440 폭: 가로 넘침 없음 · 단추 글자 한 줄 · 금지어 없음 · 바깥 요청 0.   화면 사진: RV_SONGPAYTO_SHOTS=<폴더>
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, extname, sep } from 'node:path';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..');
const SHOTS = process.env.RV_SONGPAYTO_SHOTS || '';
const BANNED = ['스트리밍', 'Suno', '수노', '당근', '에스크로', '안심 결제', '안전거래', '보장', '보호', '환불 보장', '보상', '수익', '이자', '벌기', '시세', '투자'];

let browser, work, dist, server, origin;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-songpayto-'));
  dist = join(work, 'dist');
  execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json' };
  server = createServer(async (req, res) => {
    try {
      const path = resolve(dist, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (path !== dist && !path.startsWith(dist + sep)) throw Error('path');
      const file = path === dist ? join(dist, 'index.html') : path;
      if (!(await stat(file)).isFile()) throw Error('file');
      res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' }); res.end(await readFile(file));
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: join(work, 'profile'), args: ['--no-first-run', '--disable-background-networking'] });
});
after(async () => { await browser?.close(); server?.close(); if (work) rmSync(work, { recursive: true, force: true }); });

/** 가짜 IPC 위에 집 곡 명령 둘을 더한다. official=false 면 Rust 처럼 { official:false } 만. 주소는 시험용 글자(진짜 주소 아님). */
function addSongIpc(official) {
  const base = window.__TAURI_INTERNALS__.invoke;
  const titles = [['heart-beats-first', '심장이 먼저 뛰어'], ['inevitable', '필연'], ['no-tomorrow', '내일은 없어'], ['holy-night-party', 'Holy Night Party'], ['baro-seo', '바로 서']];
  const made = new Map();
  window.__songCalls = [];
  const state = () => ({ official: true, postedAt: made.size ? 1796600000 : null, todo: titles.length - made.size,
    songs: titles.map(([slug, title]) => ({ slug, title, state: made.has(slug) ? 'posted' : 'none', address: made.get(slug) ?? null, fromWords: made.has(slug) ? true : null, catalog: null })) });
  window.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
    if (cmd === 'home_song_payto_state') { window.__songCalls.push(cmd); return official ? state() : { official: false }; }
    if (cmd === 'home_song_payto_publish') {
      window.__songCalls.push(cmd);
      if (!official) throw new Error('집 곡 받는 주소는 공식 열쇠가 있는 컴퓨터에서만 올려요.');
      titles.forEach(([slug], i) => made.set(slug, 'RTestSongAddr' + String(i + 1).repeat(21)));
      return { id: 'ab'.repeat(32), songs: titles.map(([slug]) => ({ slug, address: made.get(slug), made: true })) };
    }
    return base(cmd, args, opts);
  };
}

async function open(official, w, h) {
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: h });
  await page.emulateTimezone('Asia/Seoul');
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  const outside = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.origin !== origin || r.method() !== 'GET') { outside.push(r.url()); return void r.abort(); } void r.continue(); });
  await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: true, seller: true });
  await page.evaluateOnNewDocument(addSongIpc, official);
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on'), { timeout: 20000 });
  const before = outside.length;
  await page.evaluate(() => document.getElementById('creator-open').click());
  await page.waitForFunction(() => document.querySelector('#page-creator.on'), { timeout: 20000 });
  await page.waitForFunction(() => window.__songCalls.includes('home_song_payto_state'), { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 200));
  return { page, outside, before };
}

test('공식 열쇠가 아닌 컴퓨터: 카드가 보이지 않는다', { timeout: 300_000 }, async () => {
  const { page } = await open(false, 1440, 900);
  assert.equal(await page.$eval('#sp-card', (e) => e.hidden || getComputedStyle(e).display === 'none'), true);
  assert.deepEqual(await page.evaluate(() => [...new Set(window.__songCalls)]), ['home_song_payto_state']);
  await page.close();
});

test('공식 컴퓨터: 곡 다섯 · 단추 한 번 → 주소 다섯 · 400·1440 넘침 없음 · 단추 한 줄 · 금지어 없음 · 바깥 요청 0', { timeout: 600_000 }, async () => {
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
  for (const [w, h] of [[400, 860], [1440, 900]]) {
    const { page, outside, before } = await open(true, w, h);
    await page.waitForFunction(() => !document.getElementById('sp-card').hidden && document.querySelectorAll('#sp-list li').length === 5, { timeout: 10000 });
    const measure = () => page.evaluate(() => {
      const card = document.getElementById('sp-card'), go = document.getElementById('sp-go');
      const buttons = [...card.querySelectorAll('button')].filter((b) => b.getClientRects().length);
      return { text: card.innerText, rows: [...card.querySelectorAll('#sp-list li')].map((li) => ({ state: li.dataset.state, say: li.querySelector('.sp-say').textContent, address: li.querySelector('code')?.textContent ?? '' })),
        goShown: !go.hidden, goText: go.textContent, buttons: buttons.length,
        oneLine: buttons.every((b) => { const r = document.createRange(); r.selectNodeContents(b); return getComputedStyle(b).whiteSpace.includes('nowrap') && new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size === 1; }),
        inside: [...card.querySelectorAll('*')].every((e) => !e.getClientRects().length || e.getBoundingClientRect().right <= card.getBoundingClientRect().right + 1),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, status: document.getElementById('sp-status').textContent, recovery: document.getElementById('sp-recovery').hidden };
    });
    const a = await measure();
    assert.equal(a.buttons, 1, `${w}: 단추는 하나`); assert.equal(a.goText, '주소 만들기');
    assert.ok(a.oneLine, `${w}: 단추 글자가 두 줄`); assert.equal(a.overflow, 0, `${w}: 가로 넘침`); assert.ok(a.inside, `${w}: 카드 밖으로 나간 글`);
    assert.deepEqual(a.rows.map((r) => r.state), Array(5).fill('none'));
    assert.match(a.status, /^5곡의 받는 주소가 아직 없어요/); assert.equal(a.recovery, true);
    for (const word of BANNED) assert.ok(!a.text.includes(word), `금지어 「${word}」`);
    if (SHOTS) { await page.evaluate(() => document.getElementById('sp-card').scrollIntoView({ block: 'start' })); await new Promise((r) => setTimeout(r, 250)); await page.screenshot({ path: join(SHOTS, `song-payto-${w}-before.png`) }); }
    // 사람이 누르는 것은 이 한 번.
    await page.click('#sp-go');
    await page.waitForFunction(() => document.querySelectorAll('#sp-list li code').length === 5 && document.getElementById('sp-go').hidden, { timeout: 10000 });
    const b = await measure();
    assert.equal(b.buttons, 0, `${w}: 다 되면 단추가 없다`);
    assert.deepEqual(b.rows.map((r) => r.say), Array(5).fill('올림 · 사이트 반영 전'));
    assert.equal(new Set(b.rows.map((r) => r.address)).size, 5, '곡마다 다른 주소');
    assert.match(b.status, /^5곡 주소를 올렸어요/); assert.equal(b.recovery, false);
    assert.equal(b.overflow, 0, `${w}: 가로 넘침(뒤)`); assert.ok(b.inside, `${w}: 카드 밖으로 나간 글(뒤)`);
    for (const word of BANNED) assert.ok(!b.text.includes(word), `금지어 「${word}」`);
    assert.deepEqual(await page.evaluate(() => window.__songCalls), ['home_song_payto_state', 'home_song_payto_publish', 'home_song_payto_state']);
    assert.deepEqual(outside.slice(before), [], `${w}: 카드가 바깥 요청을 만들었다`);
    if (SHOTS) { await page.evaluate(() => document.getElementById('sp-card').scrollIntoView({ block: 'start' })); await new Promise((r) => setTimeout(r, 250)); await page.screenshot({ path: join(SHOTS, `song-payto-${w}-after.png`) }); }
    await page.close();
  }
});
