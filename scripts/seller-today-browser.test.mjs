// 판매자 「오늘」(src/seller-today.ts) — 진짜 Chrome + 가짜 Tauri. 노드·지갑·IPFS·네트워크는 실행하지 않는다.
// ① 부품: 칸 다섯이 합성 자료로 그려진다 · 앱 잠김 → 「쉬는 중」(잠금 상태 말고는 묻지 않는다) · 새 네트워크 요청 0 · 칸을 누르면 자세한 화면으로.
// ② 실제 앱(dist): 판매자 기능을 켠 사람이 「내 가게」를 열면 「오늘」이 첫 탭 · 400·1440 폭에서 가로 넘침 없음 · 단추 글자 한 줄 · 바깥 요청 0.
//    화면 사진: RV_TODAY_SHOTS=<폴더> 이면 400·1440 사진을 남긴다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, extname, sep } from 'node:path';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..');
const SHOTS = process.env.RV_TODAY_SHOTS || '';
const out = await build({ entryPoints: [join(root, 'scripts/fixtures/seller-today-entry.ts')], bundle: true, write: false, platform: 'browser', format: 'iife', logLevel: 'silent', outdir: 'out', loader: { '.css': 'css' } });
const js = out.outputFiles.find((f) => f.path.endsWith('.js')).text;
const css = out.outputFiles.find((f) => f.path.endsWith('.css')).text;
const NOW = new Date(2026, 11, 7, 15, 30).getTime();
const BANNED = ['스트리밍', '보상', '수익', '투자', '시세', '보장', '보호', '에스크로', '안심', '안전거래', '당근'];
const HTML = `<!doctype html><meta charset=utf-8><style>:root{--bg:#fbfbfe;--panel:#fff;--text:#161d2b;--muted:#4b5568;--faint:#7a8296;--line:#dde3f0;--ok:#226B43;--warn:#96601A;--danger:#B32B22;--brand-light:#5874cf}
body{font:15px -apple-system,sans-serif;background:var(--bg);color:var(--text);margin:0;padding:16px}</style><div class="shoptab on" id="shoptab-today"></div>`;

let browser, work, dist, server, origin;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-today-'));
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: join(work, 'profile'), args: ['--no-first-run', '--disable-background-networking'] });
});
after(async () => { await browser?.close(); server?.close(); if (work) rmSync(work, { recursive: true, force: true }); });

async function part(cfg, width = 1100) {
  const page = await browser.newPage();
  await page.setViewport({ width, height: 800 });
  const requests = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.setContent(HTML);
  requests.length = 0;   // 문서 자체는 빼고 센다
  await page.evaluate(() => {
    window.__net = [];
    const f = window.fetch; window.fetch = (...a) => { window.__net.push(String(a[0])); return f(...a); };
    const o = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function (...a) { window.__net.push(String(a[1])); return o.apply(this, a); };
    window.WebSocket = class { constructor(u) { window.__net.push(String(u)); throw Error('blocked'); } };
  });
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: js });
  await page.evaluate((c) => window.__boot(c), { now: NOW, ...cfg });
  return { page, requests };
}
const tileText = (page, id) => page.$eval(`[data-tile="${id}"]`, (e) => e.textContent.replace(/\s+/g, ' ').trim());

test('칸 다섯: 오늘 팔림(어제 것 빼고) · 안 읽은 쪽지 · 가격 제안 곧 열려요 · 남은 공간+나눠 주기 · 켜짐 상태(판매 창구+손님 신호)', async () => {
  const { page, requests } = await part({});
  const ids = await page.$$eval('.tdy-tile', (els) => els.map((e) => e.dataset.tile));
  assert.deepEqual(ids, ['sales', 'talk', 'offers', 'disk', 'status']);
  // 오늘: 전달 3 + 확인 기다림 1 = 팔림 4 · 못 줌 1 (어제 전달 1 은 빠진다)
  assert.equal(await page.$eval('[data-tile="sales"] .tdy-big', (e) => e.textContent), '4');
  assert.match(await tileText(page, 'sales'), /전달 대기 1 · 못 줌 1/);
  assert.equal(await page.$eval('[data-tile="sales"]', (e) => e.dataset.tone), 'warn', '못 준 것이 있으면 노란 점');
  assert.equal(await page.$eval('[data-tile="talk"] .tdy-big', (e) => e.textContent), '2');
  assert.match(await tileText(page, 'talk'), /답할 손님이 있어요/);
  assert.match(await tileText(page, 'offers'), /곧 열려요/);
  assert.equal(await page.$('button[data-tile="offers"]'), null, '아직 없는 기능은 누를 수 없다');
  assert.equal(await page.$eval('[data-tile="offers"]', (e) => e.getAttribute('aria-disabled')), 'true');
  assert.equal(await page.$eval('[data-tile="disk"] .tdy-num', (e) => e.textContent), '128GB');
  assert.match(await tileText(page, 'disk'), /산 파일 3개 보관 중 · 오늘 보낸 양 1\.5GB/);
  assert.equal(await page.$eval('[data-tile="status"] .tdy-big', (e) => e.textContent), '켜짐');
  assert.match(await tileText(page, 'status'), /파일 보내기 켜짐 · 마지막 확인 2분 전/);
  assert.match(await tileText(page, 'status'), /손님에게 열림으로 보여요 · 4분 전 신호/);
  // 이 컴퓨터 명령만 · 새 네트워크 요청 0
  const calls = await page.evaluate(() => [...new Set(window.__calls.map((c) => c[0]))].sort());
  assert.deepEqual(calls, ['app_lock_state', 'auto_deliver_state', 'seed_state', 'seller_status_local', 'shop_dm_threads']);
  assert.deepEqual(await page.evaluate(() => window.__calls.find((c) => c[0] === 'shop_dm_threads')[1].local), true, '쪽지는 이 컴퓨터 저장분만');
  await page.evaluate(() => window.__today.refresh());
  assert.deepEqual(await page.evaluate(() => window.__net), []);
  assert.deepEqual(requests, []);
  // 금지어 없음
  const text = await page.$eval('#shoptab-today', (e) => e.textContent);
  for (const w of BANNED) assert.ok(!text.includes(w), `금지어 「${w}」`);
  await page.close();
});

test('앱이 잠겨 있으면 「쉬는 중」 — 잠금 상태 말고는 아무것도 묻지 않는다', async () => {
  const { page, requests } = await part({ locked: true });
  assert.equal(await page.$eval('#shoptab-today', (e) => e.dataset.state), 'locked');
  assert.equal(await page.$eval('.tdy-rest .tdy-big', (e) => e.textContent), '쉬는 중');
  assert.equal(await page.$('.tdy-tile'), null, '잠긴 동안은 숫자를 보이지 않는다');
  assert.deepEqual(await page.evaluate(() => window.__calls.map((c) => c[0])), ['app_lock_state']);
  assert.deepEqual(await page.evaluate(() => window.__net), []);
  assert.deepEqual(requests, []);
  await page.close();
});

test('판매 창구 꺼짐 · 신호 없음 · 남은 공간 10GB 아래 · 쪽지 0 · 나눠 주기 못 읽음', async () => {
  const { page } = await part({ on: false, unread: 0, board: { running: true, open: false, lastAt: 0 }, seed: { on: true, capMb: 2000, todayBytes: 0, capped: false, files: 0, verified: 0, diskFree: 7_400_000_000, lowDisk: true } });
  assert.equal(await page.$eval('[data-tile="status"] .tdy-big', (e) => e.textContent), '꺼짐');
  assert.match(await tileText(page, 'status'), /손님에게 보낸 신호 없음/);
  assert.match(await tileText(page, 'sales'), /파일 보내기 꺼짐/);
  assert.match(await tileText(page, 'talk'), /다 읽었어요/);
  assert.equal(await page.$eval('[data-tile="disk"] .tdy-num', (e) => e.textContent), '7.4GB');
  assert.match(await tileText(page, 'disk'), /10GB 아래예요/);
  assert.equal(await page.$eval('[data-tile="disk"]', (e) => e.dataset.tone), 'warn');
  await page.close();
  const p2 = (await part({ seed: null })).page;
  assert.match(await tileText(p2, 'disk'), /못 읽었어요/, '하나가 실패해도 나머지는 그린다');
  assert.equal(await p2.$eval('[data-tile="sales"] .tdy-big', (e) => e.textContent), '4');
  await p2.close();
});

test('칸을 누르면 자세한 화면으로(판매 창구 · 가게 쪽지 · 나눠 주기 · 켜짐 상태)', async () => {
  const { page } = await part({});
  for (const id of ['sales', 'talk', 'disk', 'status']) await page.click(`[data-tile="${id}"]`);
  await page.click('[data-tile="offers"]');
  assert.deepEqual(await page.evaluate(() => window.__went), ['sales', 'talk', 'seed', 'status']);
  await page.close();
});

test('400px: 한 줄 목록 · 가로 넘침 없음 · 이름·숫자 한 줄 · 누름 칸 44px 이상', async () => {
  const { page } = await part({}, 400);
  const m = await page.evaluate(() => {
    const host = document.getElementById('shoptab-today');
    const tiles = [...host.querySelectorAll('.tdy-tile')];
    const oneLine = (el) => { const r = el.getBoundingClientRect(); const lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.3; return r.height <= lh * 1.6; };
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cols: getComputedStyle(host.querySelector('.tdy-grid')).gridTemplateColumns.split(' ').length,
      minH: Math.min(...tiles.map((t) => t.getBoundingClientRect().height)),
      labels: [...host.querySelectorAll('.tdy-label, .tdy-num')].every(oneLine),
      inside: tiles.every((t) => { const r = t.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }),
    };
  });
  assert.equal(m.overflow, 0); assert.equal(m.cols, 1); assert.ok(m.minH >= 44, `칸 높이 ${m.minH}`); assert.ok(m.labels, '이름·숫자가 두 줄로 꺾였다'); assert.ok(m.inside);
  await page.close();
});

/* ── ② 실제 앱 ─────────────────────────────────────────────────────── */
async function serveDist() {
  if (origin) return;
  dist = join(work, 'dist');
  execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.json': 'application/json' };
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
}

/** 가짜 IPC 위에 「오늘」 명령 넷을 더한다(이 컴퓨터 자료 흉내 · 손님 쪽지 2). */
function addTodayIpc(now) {
  const base = window.__TAURI_INTERNALS__.invoke;
  const enc = new TextEncoder();
  const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  window.__todayCalls = [];
  window.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
    if (['auto_deliver_state', 'seed_state', 'seller_status_local', 'shop_dm_threads'].includes(cmd)) window.__todayCalls.push(cmd);
    if (cmd === 'auto_deliver_state') {
      const mk = async (i, state, code, received) => { const asset = `SONG/T${i}`, txid = i.toString(16).padStart(64, '0'), lockPub = `pub${i}`;
        return { id: await sha(`rv-auto-deliver:1\n${asset}\n${txid}\n${lockPub}`), asset, txid, lockPub, request: 'RVLQ1.x', received, state, code, conf: 0, need: 1, ...(state === 'delivered' ? { grant: 'RVLG1.x', deliveredAt: received + 1000, sellerAtoms: '99000000' } : {}) }; };
      const t = Date.now() - 60_000;
      const orders = [await mk(1, 'delivered', undefined, t), await mk(2, 'delivered', undefined, t), await mk(3, 'delivered', undefined, t), await mk(4, 'waiting', 'confirmations', t), await mk(5, 'refused', 'fee-missing', t)];
      return { on: true, queue: JSON.stringify({ v: 1, orders, ledger: [], lastCheck: Date.now() - 120_000 }), inbox: [], products: [], handedMine: [] };
    }
    if (cmd === 'seed_state') return { on: true, capMb: 2000, todayBytes: 1_500_000_000, capped: false, files: 3, verified: 3, diskFree: 128_400_000_000, lowDisk: false };
    if (cmd === 'seller_status_local') return { running: true, open: true, lastAt: Math.floor(Date.now() / 1000) - 240 };
    if (cmd === 'shop_dm_threads') return { threads: [{ key: 'a', with: 'x', last: { id: '1', from: 'x', to: 'y', at: 1, text: '' }, count: 1, unread: 2 }] };
    return base(cmd, args, opts);
  };
}

test('실제 앱: 판매자는 「내 가게」를 열면 「오늘」이 첫 탭 · 400·1440 넘침 없음 · 단추 한 줄 · 바깥 요청 0', { timeout: 600_000 }, async () => {
  await serveDist();
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
  for (const [w, h] of [[400, 860], [1440, 900]]) {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h });
    await page.emulateTimezone('Asia/Seoul');
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.setRequestInterception(true);
    const outside = [], late = [];
    let opened = false;
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.origin !== origin || r.method() !== 'GET') { outside.push(r.url()); return void r.abort(); }
      if (opened && !/^\/assets\//.test(u.pathname)) late.push(r.url());
      void r.continue();
    });
    await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: true, seller: true });
    await page.evaluateOnNewDocument(addTodayIpc, Date.now());
    await page.goto(origin + '/', { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.querySelector('#page-home.on'), { timeout: 20000 });
    const before = outside.length;
    opened = true;
    await page.evaluate(() => document.querySelector('nav a[data-page="shop"]').click());
    await page.waitForFunction(() => document.querySelector('#shoptab-today.on .tdy-tile[data-tile="status"]'), { timeout: 20000 });
    const m = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('#page-shop .tabs > .tab')].filter((b) => b.getClientRects().length);
      const tiles = [...document.querySelectorAll('#shoptab-today .tdy-tile')];
      const btnOneLine = [...document.querySelectorAll('#page-shop .tabs > .tab, #shoptab-today .tdy-label')].filter((b) => b.getClientRects().length)
        .every((b) => getComputedStyle(b).whiteSpace.includes('nowrap') || b.getBoundingClientRect().height < parseFloat(getComputedStyle(b).fontSize) * 2.6);
      return { first: tabs[0]?.dataset.shoptab, on: document.querySelector('#page-shop .tabs > .tab.on')?.dataset.shoptab,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, n: tiles.length, btnOneLine,
        sold: document.querySelector('[data-tile="sales"] .tdy-big')?.textContent, talk: document.querySelector('[data-tile="talk"] .tdy-big')?.textContent };
    });
    assert.equal(m.first, 'today', `${w}: 첫 탭`); assert.equal(m.on, 'today', `${w}: 처음 여는 탭`);
    assert.equal(m.n, 5); assert.equal(m.sold, '4'); assert.equal(m.talk, '2');
    assert.equal(m.overflow, 0, `${w}: 가로 넘침`); assert.ok(m.btnOneLine, `${w}: 단추 글자가 두 줄`);
    assert.deepEqual(outside.slice(before), [], `${w}: 「오늘」이 바깥 요청을 만들었다`);
    assert.deepEqual(late, [], `${w}: 자산 파일 말고 다른 요청`);
    const calls = await page.evaluate(() => [...new Set(window.__todayCalls)].sort());
    assert.deepEqual(calls, ['auto_deliver_state', 'seed_state', 'seller_status_local', 'shop_dm_threads']);
    if (SHOTS) {
      await page.evaluate(() => { document.querySelector('#page-shop .tabs')?.scrollIntoView({ block: 'start' }); });
      await new Promise((r) => setTimeout(r, 300));
      await page.screenshot({ path: join(SHOTS, `today-${w}.png`) });
      if (w === 400) await page.screenshot({ path: join(SHOTS, `today-${w}-full.png`), fullPage: true });
    }
    // 판매 창구 칸을 누르면 「내 상품 올리기」의 판매 창구 카드로 간다.
    await page.click('[data-tile="sales"]');
    await page.waitForFunction(() => document.querySelector('#page-creator.on'), { timeout: 5000 });
    await page.close();
  }
});
