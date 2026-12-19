// 12-18 화면 정리(src/creator-pause.ts oldSellToolsHidden) — 진짜 Chrome + 가짜 Tauri(실제 앱 dist). 노드·지갑·릴레이·네트워크는 실행하지 않는다.
// ① 처음 쓰는 판매자: 잠긴 옛 입구(열린 장터(시험)·대량 등록·올리기 마법사·끌어놓기 발행)가 하나도 안 보이고 「올려 팔기」와 판매 설정은 보인다.
// ② 옛 방식으로 올린 상품이 있으면 예전 화면 그대로.   화면 사진: RV_TRIM_SHOTS=<폴더>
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
const SHOTS = process.env.RV_TRIM_SHOTS || '';

let browser, work, dist, server, origin;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-trim-'));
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


async function open(w, h, { mine = false, theme = 'light' } = {}) {
  const page = await browser.newPage(); page.__errors = [];
  page.on('pageerror', (e) => page.__errors.push(String(e)));
  await page.setViewport({ width: w, height: h });
  await page.emulateTimezone('Asia/Seoul');
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', (r) => { const u = new URL(r.url()); if (u.origin !== origin || r.method() !== 'GET') return void r.abort(); void r.continue(); });
  await page.evaluateOnNewDocument(installFixture, { theme, sales: true, seller: true, trim: true });
  if (mine) await page.evaluateOnNewDocument(() => localStorage.setItem('rv-creator-mine-v1', JSON.stringify([{ asset: 'RV.GAME.OLD', title: '옛 게임', cid: 'x', kind: 'game', at: 1 }])));
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on'), { timeout: 20000 });
  return page;
}
const go = async (page, id) => { await page.evaluate((x) => (document.querySelector(`[data-goto="${x}"]`) ?? document.getElementById(`${x}-open`)).click(), id); await page.waitForFunction((x) => document.querySelector(`#page-${x}.on`), { timeout: 20000 }, id); };
const seen = (page, sels) => page.evaluate((s) => s.filter((q) => [...document.querySelectorAll(q)].some((e) => e.getClientRects().length)), sels);
const OLD = ['#page-games #market-open', '#page-games #bulk-open', '#page-creator .cw-panel', '#page-creator .cw-steps', '#page-creator .cw-nav', '#page-creator > .dp', '#page-creator .dp-to-drop', '#cw-test-note', '#cw-paused', '#dp-paused'];

test('처음 쓰는 판매자: 옛 입구는 안 보이고 올려 팔기·판매 설정은 보인다', { timeout: 120000 }, async () => {
  for (const [w, h, theme] of [[400, 860, 'light'], [1440, 900, 'light'], [400, 860, 'dark']]) {
    const page = await open(w, h, { theme });
    await go(page, 'games');
    assert.deepEqual(await seen(page, OLD), []);
    assert.deepEqual(await seen(page, ['#creator-open', '#game-sales-open', '#devices-open']), ['#creator-open', '#game-sales-open', '#devices-open']);
    if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `games-${theme}-${w}.png`) }); }
    await go(page, 'creator');
    await page.waitForSelector('#dp', { timeout: 20000 }); // 옛 조각이 붙은 뒤에도 안 보여야 한다
    assert.deepEqual(await seen(page, OLD), []);
    assert.deepEqual(await seen(page, ['#ss-open', '#ad-card', '#seed-card', '#creator-back']), ['#ss-open', '#ad-card', '#seed-card', '#creator-back']);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `creator-${theme}-${w}.png`), fullPage: true });
    await page.click('#ss-open'); await page.waitForFunction(() => document.querySelector('#page-song-sell.on'));
    assert.deepEqual(page.__errors, []);
    await page.close();
  }
});

test('옛 방식으로 올린 상품이 있으면 예전 화면 그대로', { timeout: 60000 }, async () => {
  const page = await open(1440, 900, { mine: true });
  await go(page, 'games');
  assert.deepEqual(await seen(page, ['#market-open', '#bulk-open']), ['#market-open', '#bulk-open']);
  await go(page, 'creator'); await page.waitForSelector('#dp', { timeout: 20000 });
  assert.deepEqual(await seen(page, ['#page-creator > .dp']), ['#page-creator > .dp']);
  await page.close();
});
