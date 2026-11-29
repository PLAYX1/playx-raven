// 11-30 라비+ 바로 결제 — 진짜 Chrome + 운영 빌드(dist) + 합성 데스크탑 fixture.
// 대화창 머리 아래 한 줄 → 단추 → 확인 창(받는 곳·금액·원화·수수료·잔액·암호) → 보내기(모의) → 확인 중 → 켜짐.
// 🔴 send_rvn·ravi_plus_* 는 이 파일의 가짜 함수가 받는다. 노드·지갑·서버·네트워크에 닿지 않는다.
// 사진: RPP_SHOTS=<폴더> (없으면 임시 폴더). 미리: npm run build
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..'), dist = join(root, 'dist');
const shots = process.env.RPP_SHOTS || mkdtempSync(join(tmpdir(), 'rpp-shots-'));
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'rpp-chrome-'));
let browser, server, origin;

/** 가짜 라비+ 서버·지갑. 페이지 안에서 돈다(인자만 적는다). */
function installRaviPlus(scenario) {
  const ID = '0f8a2c1e-5b7d-4c3a-9e21-6d4b8a7c1f00', ADDR = 'RTestRaviPayAAAAAAAAAAAAAAAAAAAAAA', TXID = 'ab'.repeat(32);
  const exp = new Date(Date.now() + 14 * 60_000 + 32_000).toISOString();
  const order = { id: ID, address: ADDR, rvn: '196.00', sats: '19600000000', krw: 4900, days: 30, expiresAt: exp, status: 'open', txid: null };
  const plus = { plan: 'plus', until: '2099-12-31T00:00:00.000Z', used: 0, limit: 1000, per: 'month', rvnPay: true, open: true };
  const rpp = window.__rpp = { calls: [], check: 'waiting' };
  if (scenario === 'pending') localStorage.setItem('rv-raviplus-pending', JSON.stringify({ id: ID, rvn: '196.00', address: ADDR, expiresAt: exp, requestId: `raviplus-${ID}`, txid: TXID, sentAt: Date.now(), state: 'waiting' }));
  const handlers = {
    ravi_plus_state: () => scenario === 'plus' ? { ready: true, connected: true, status: plus } : { ready: true, connected: false, open: true },
    ravi_plus_quote: () => ({ order }),
    preview_send: () => ({ valid: true, held: scenario === 'short' ? 120.5 : 512.25, enough: scenario !== 'short', address: ADDR, amount: 196 }),
    send_fee: () => scenario === 'short' ? { short: true, fee: null } : { fee: 0.01131, amount: 196, total: 196.01131, short: false },
    wallet_lock_state: () => ({ encrypted: true, unlocked: false }),
    send_rvn: () => TXID,
    send_ack: () => null,
    ravi_plus_check: () => rpp.check === 'paid'
      ? { ...order, status: 'paid', txid: TXID, state: 'paid', ...plus, until: '2026-12-30T03:10:00.000Z' }
      : rpp.check === 'seen' ? { ...order, state: 'seen', confirmations: 1, need: 2 } : { ...order, state: 'waiting', seen: '0.00' },
  };
  const orig = window.__TAURI_INTERNALS__.invoke;
  const invoke = async (cmd, args) => {
    if (Object.hasOwn(handlers, cmd)) { rpp.calls.push({ cmd, args: args ? JSON.parse(JSON.stringify(args)) : null }); return handlers[cmd](args); }
    return orig(cmd, args);
  };
  window.__TAURI_INTERNALS__.invoke = invoke;
  window.__TAURI__.core.invoke = invoke;
}

async function openPage(width, height, theme, scenario) {
  const page = await browser.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.emulateTimezone('Asia/Seoul');
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', r => (new URL(r.url()).origin === origin && r.method() === 'GET' ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme, sales: false });
  await page.evaluateOnNewDocument(installRaviPlus, scenario);
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on') && !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 20000 });
  await page.evaluate(() => document.querySelector('nav a[data-page="ravi"]')?.click() ?? document.getElementById('rv-header-ravi')?.click());
  await page.waitForFunction(() => !document.getElementById('ravi-panel').hidden, { timeout: 10000 });
  return { page, errors };
}
const shot = (page, name) => page.screenshot({ path: join(shots, name) });
/** 한 줄인가(글자가 두 줄로 꺾이지 않음) · 창 밖으로 안 나감. */
const geometry = (page, sel) => page.$eval(sel, el => {
  const r = el.getBoundingClientRect(), cs = getComputedStyle(el), line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
  const range = document.createRange(); range.selectNodeContents(el);
  const lines = new Set([...range.getClientRects()].map(x => Math.round(x.top))).size;
  return { lines, nowrap: cs.whiteSpace === 'nowrap', inside: r.left >= 0 && r.right <= innerWidth + .5, height: r.height, line, overflow: el.scrollWidth > el.clientWidth + 1 };
});

before(async () => {
  assert.ok(existsSync(join(dist, 'index.html')), 'npm run build 먼저');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.wasm': 'application/wasm', '.webp': 'image/webp' };
  server = createServer(async (req, res) => {
    try {
      const p = resolve(dist, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (p !== dist && !p.startsWith(dist + sep)) throw 0;
      const f = p === dist ? join(dist, 'index.html') : p;
      if (!(await stat(f)).isFile()) throw 0;
      res.writeHead(200, { 'Content-Type': types[extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(await readFile(f));
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: profile, args: ['--no-first-run', '--disable-background-networking'] });
});
after(async () => { await browser?.close(); server?.close(); rmSync(profile, { recursive: true, force: true }); console.log(`# 사진: ${shots}`); });

for (const [w, h] of [[1440, 900], [400, 800]]) for (const theme of ['light', 'dark']) {
  test(`${w}px ${theme}: 단추 → 확인 창 → 보내기(모의) → 확인 중 → 켜짐`, async () => {
    const { page, errors } = await openPage(w, h, theme, 'buy');
    await page.waitForSelector('#ravi-plus-buy', { visible: true });
    assert.equal(await page.$eval('#ravi-plus-buy', b => b.textContent), '라비+ 한 달 · 4,900원');
    assert.ok(!/RVN/.test(await page.$eval('#ravi-plus-bar', el => el.textContent)), '견적 전 단추 줄에 RVN 수량 없음');
    const g = await geometry(page, '#ravi-plus-buy');
    assert.ok(g.nowrap && g.lines === 1 && g.inside && !g.overflow, `단추 글자 한 줄·창 안: ${JSON.stringify(g)}`);
    assert.equal(await page.$$eval('#ravi-plus-buy', els => els.length), 1, '단추는 한 곳뿐');
    await shot(page, `rpp-1-offer-${w}-${theme}.png`);

    await page.click('#ravi-plus-buy');
    await page.waitForFunction(() => !document.getElementById('rpp-sheet').classList.contains('hidden') && document.querySelector('#rpp-body .rpp-total'));
    const text = await page.$eval('#rpp-sheet', el => el.innerText);
    for (const want of ['레이븐볼트 라비+', '196.00 RVN', '4,900원', '네트워크 수수료', '0.01131', '합계', '내 잔액', '이 금액은 14:']) assert.ok(text.includes(want), `확인 창에 「${want}」: ${text}`);
    assert.ok(await page.$eval('#rpp-passbox', el => !el.hidden), '잠긴 지갑 → 암호 칸');
    assert.ok(await page.$eval('#rpp-go', b => b.disabled), '암호 전에는 보내기 막힘');
    assert.ok(await page.$eval('#ravi-panel', el => el.hidden), '확인 창이 열리면 라비 대화창은 물러난다');
    for (const sel of ['#rpp-go', '#rpp-cancel']) { const gg = await geometry(page, sel); assert.ok(gg.lines === 1 && gg.inside, `${sel} 한 줄: ${JSON.stringify(gg)}`); }
    const box = await page.$eval('#rpp-sheet .rpp-box', el => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, sw: document.documentElement.scrollWidth }; });
    assert.ok(box.l >= 0 && box.r <= w + .5 && box.sw <= w, `확인 창이 창 안: ${JSON.stringify(box)}`);
    await page.type('#rpp-pass', 'test-only');
    assert.equal(await page.$eval('#rpp-go', b => b.disabled), false);
    assert.equal(await page.$eval('#rpp-go', b => b.textContent), '196.00 RVN 보내기');
    await shot(page, `rpp-2-confirm-${w}-${theme}.png`);

    await page.click('#rpp-go');
    await page.waitForFunction(() => document.getElementById('rpp-sheet').classList.contains('hidden') && document.querySelector('#ravi-plus-bar .rpp-wait'));
    const calls = await page.evaluate(() => window.__rpp.calls);
    const sends = calls.filter(c => c.cmd === 'send_rvn');
    assert.equal(sends.length, 1);
    assert.deepEqual(sends[0].args, { toAddress: 'RTestRaviPayAAAAAAAAAAAAAAAAAAAAAA', amount: 196, comment: '라비+ 한 달', passphrase: 'test-only', requestId: 'raviplus-0f8a2c1e-5b7d-4c3a-9e21-6d4b8a7c1f00' });
    assert.ok(calls.some(c => c.cmd === 'send_ack'));
    assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem('rv-raviplus-pending')).txid === 'ab'.repeat(32)), '주문 id·txid 를 기억');
    await page.evaluate(() => { window.__rpp.check = 'seen'; window.dispatchEvent(new Event('focus')); });
    await page.waitForFunction(() => document.querySelector('#ravi-plus-bar .rpp-wait')?.textContent.includes('확인 1/2'));
    await shot(page, `rpp-3-pending-${w}-${theme}.png`);
    await page.evaluate(() => { window.__rpp.check = 'paid'; window.dispatchEvent(new Event('focus')); });
    await page.waitForFunction(() => document.querySelector('#ravi-plus-bar .rpp-using')?.textContent.includes('라비+ 켜짐'));
    assert.equal(await page.$eval('#ravi-plus-bar .rpp-using', el => el.textContent), '라비+ 켜짐 · 2026년 12월 30일까지');
    assert.equal(await page.$('#ravi-plus-buy'), null, '켜지면 단추가 없다');
    assert.equal(await page.evaluate(() => localStorage.getItem('rv-raviplus-pending')), null);
    await shot(page, `rpp-4-on-${w}-${theme}.png`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '가로 넘침 없음');
    assert.deepEqual(errors, []);
    await page.close();
  });
}

test('400px: 잔액 부족 안내 · 보내기 막힘', async () => {
  const { page, errors } = await openPage(400, 800, 'light', 'short');
  await page.waitForSelector('#ravi-plus-buy', { visible: true });
  await page.click('#ravi-plus-buy');
  await page.waitForFunction(() => document.querySelector('#rpp-body .rpp-warn'));
  assert.match(await page.$eval('#rpp-body .rpp-warn', el => el.textContent), /잔액이 모자라요/);
  await page.type('#rpp-pass', 'x');
  assert.ok(await page.$eval('#rpp-go', b => b.disabled));
  await shot(page, 'rpp-5-short-400-light.png');
  assert.ok(!(await page.evaluate(() => window.__rpp.calls)).some(c => c.cmd === 'send_rvn'));
  assert.deepEqual(errors, []);
  await page.close();
});

test('이미 라비+(2099)면 단추 대신 「라비+ 사용 중 · 날짜까지」', async () => {
  const { page, errors } = await openPage(400, 800, 'light', 'plus');
  await page.waitForSelector('#ravi-plus-bar .rpp-using', { visible: true });
  assert.equal(await page.$eval('#ravi-plus-bar .rpp-using', el => el.textContent), '라비+ 사용 중 · 2099년 12월 31일까지');
  assert.equal(await page.$('#ravi-plus-buy'), null);
  const g = await geometry(page, '#ravi-plus-bar .rpp-using');
  assert.ok(g.lines === 1 && g.inside, JSON.stringify(g));
  await shot(page, 'rpp-6-using-400-light.png');
  assert.deepEqual(errors, []);
  await page.close();
});

test('껐다 켜도 기억한 주문부터 확인(새 견적 없음)', async () => {
  const { page, errors } = await openPage(1440, 900, 'light', 'pending');
  await page.waitForSelector('#ravi-plus-bar .rpp-wait', { visible: true });
  const calls = (await page.evaluate(() => window.__rpp.calls)).map(c => c.cmd);
  assert.ok(calls.includes('ravi_plus_check'));
  assert.ok(!calls.includes('ravi_plus_quote'));
  assert.equal(await page.$('#ravi-plus-buy'), null);
  await page.click('#ravi-plus-check');
  assert.ok(!(await page.evaluate(() => window.__rpp.calls)).some(c => c.cmd === 'ravi_plus_quote'));
  assert.deepEqual(errors, []);
  await page.close();
});
