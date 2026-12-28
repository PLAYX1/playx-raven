// 폰으로 송장 찍기(/ship) — 진짜 Code128 바코드를 가짜 카메라에 비춰, 연달아 찍기 → 컴퓨터에 넣기까지. 바깥 접속·지갑 없음.
// node --test scripts/ship-phone-browser.test.mjs   (SHIP_SHOT=<폴더> 면 화면을 남긴다)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { build } from 'esbuild';
import * as XLSX from 'xlsx';

const root = fileURLToPath(new URL('../', import.meta.url));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const mod = async (code) => import('data:text/javascript;base64,' + Buffer.from((await build({ stdin: { contents: code, resolveDir: root }, bundle: true, write: false, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'] })).outputFiles[0].text).toString('base64'));
const C = await mod(`export { x25519 } from '@noble/curves/ed25519'; export { hkdf } from '@noble/hashes/hkdf'; export { sha256 } from '@noble/hashes/sha256';
  export { bytesToHex as hex, hexToBytes as un, concatBytes as cat, utf8ToBytes as utf } from '@noble/hashes/utils'; export { xchacha20poly1305 as box } from '@noble/ciphers/chacha.js';
  import R from '@zxing/library/esm/core/oned/Code128Reader'; export const PAT = R.CODE_PATTERNS;`);
const TOKEN = 'ab'.repeat(32), SK = new Uint8Array(32).fill(7), DESK = C.hex(C.x25519.getPublicKey(SK));

/** 데스크탑의 ship_box.rs·shopseal.rs 와 같은 봉함. */
function open(env) {
  const eph = C.un(env.eph), n = C.un(env.n);
  const key = C.hkdf(C.sha256, C.x25519.getSharedSecret(SK, eph), C.sha256(C.utf(TOKEN)), C.utf('rv-shop-seal-v1'), 32);
  const req = JSON.parse(Buffer.from(C.box(key, n, C.cat(C.utf('rv-shop-seal-v1/req'), eph, C.un(DESK))).decrypt(C.un(env.ct))).toString());
  const seal = (status, body) => {
    const m = crypto.getRandomValues(new Uint8Array(24));
    return { v: 1, n: C.hex(m), ct: C.hex(C.box(key, m, C.cat(C.utf('rv-shop-seal-v1/res'), eph, n)).encrypt(C.utf(JSON.stringify({ v: 1, status, body })))) };
  };
  return { req, seal };
}
/** 숫자만 든 Code128-C(택배 송장이 쓰는 모양)의 막대 너비. */
function bars(d) {
  const codes = [105, ...d.match(/../g).map(Number)];
  const sum = codes.reduce((a, c, i) => a + c * Math.max(1, i), 0) % 103;
  return [...codes, sum, 106].flatMap((c) => [...C.PAT[c]]);
}

const CASES = [['아이폰처럼 내장 바코드 기능이 없을 때', false], ['내장 바코드 기능이 있을 때', true]];
for (const [name, native] of CASES) test(name, { skip: !existsSync(CHROME), timeout: 60_000 }, async () => {
  const db = {
    orders: [
      { order: 'Ra', name: '홍길동 <img src=x>', phone: '5678', items: [{ name: '제주 귤', qty: 2 }] },
      { order: 'Rb', name: '김하늘', phone: '3333', items: [{ name: '사과', qty: 1 }] },
      { order: 'Rc', name: '김하늘', phone: '3333', items: [{ name: '배', qty: 1 }] },
      { order: 'Rd', name: '이바다', phone: '7777', items: [{ name: '감', qty: 1 }] },
      { order: 'Re', name: '박산', phone: '8888', items: [] },
    ],
    carriers: ['CJ대한통운', '우체국', '롯데택배', '한진택배', '로젠택배'],
  };
  const sent = [];
  let shut = false, away = false, plain = '';
  const file = {
    '/ship': ['web/ship.html', 'text/html; charset=utf-8'], '/ship.bundle.js': ['web/ship.bundle.js', 'application/javascript'],
    '/ship-sheet.bundle.js': ['web/ship-sheet.bundle.js', 'application/javascript'], '/shop-seal.bundle.js': ['web/shop-seal.bundle.js', 'application/javascript'],
  };
  // 앱이 실제로 붙이는 CSP 를 그대로 쓴다.
  const rust = readFileSync(join(root, 'src-tauri/src/server.rs'), 'utf8');
  const csp = /content-security-policy", "([^"]+)"/.exec(rust.slice(rust.indexOf('async fn ship_page')))[1];
  const server = createServer(async (q, r) => {
    if (q.url === '/ship/box') {
      let raw = '';
      for await (const c of q) raw += c;
      plain += raw;
      if (away) return void q.socket.destroy();
      if (shut) return void r.writeHead(404, { 'content-type': 'application/json' }).end('{"code":"SHIP_CLOSED"}');
      const { req, seal } = open(JSON.parse(raw));
      let out = [404, { code: 'SEAL_PATH' }];
      if (req.path === '/api/ship-box/list') out = [200, db];
      if (req.path === '/api/ship-box/set') {
        sent.push(...req.body.rows);
        const done = req.body.rows.map((x) => x.order);
        db.orders = db.orders.filter((o) => !done.includes(o.order));
        out = [200, { done, failed: [] }];
      }
      return void r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(seal(...out)));
    }
    const f = file[q.url.split('?')[0]];
    if (!f) return void r.writeHead(404).end();
    r.writeHead(200, { 'content-type': f[1], ...(q.url === '/ship' ? { 'content-security-policy': csp } : {}) }).end(readFileSync(join(root, f[0])));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--lang=ko-KR'] });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (/Content Security/i.test(m.text())) errors.push(m.text()); });
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
    await page.evaluateOnNewDocument((native) => {
      Object.defineProperty(navigator, 'language', { get: () => 'ko-KR' });
      if (!native) delete window.BarcodeDetector;
      const c = document.createElement('canvas');
      c.width = 1920; c.height = 1080;
      const g = c.getContext('2d');
      window.__bars = null;
      const paint = () => {
        g.fillStyle = '#cbb79a'; g.fillRect(0, 0, 1920, 1080);
        if (window.__bars) {
          const u = 6, w = window.__bars.reduce((a, b) => a + b, 0) * u, x0 = (1920 - w) / 2;
          g.save(); g.translate(960, 540); g.rotate(0.02 * Math.sin(Date.now() / 300)); g.translate(-960, -540);
          g.fillStyle = '#fff'; g.fillRect(x0 - 90, 340, w + 180, 400);
          g.fillStyle = '#111';
          let x = x0;
          window.__bars.forEach((b, i) => { if (i % 2 === 0) g.fillRect(x, 400, b * u, 240); x += b * u; });
          g.restore();
        }
        requestAnimationFrame(paint);
      };
      paint();
      navigator.mediaDevices.getUserMedia = async () => c.captureStream(30);
    }, native);
    await page.goto(`${origin}/ship#t=${TOKEN}&k=${DESK}`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelector('.now'));
    const text = (s) => page.$eval(s, (e) => e.innerText);
    const show = (d) => page.evaluate((b) => { window.__bars = b; }, d && bars(d));
    const tap = (a) => page.$eval(`[data-a="${a}"]`, (e) => e.click());
    const count = (n) => page.waitForFunction((n) => document.getElementById('count')?.textContent.endsWith(` ${n}`), {}, n);
    const said = (s) => page.waitForFunction((s) => document.getElementById('say').textContent.includes(s), {}, s);
    const nap = (ms) => new Promise((r) => setTimeout(r, ms));
    const shot = async (n, fullPage = false) => { if (process.env.SHIP_SHOT) await page.screenshot({ path: join(process.env.SHIP_SHOT, `phone-${n}-${native}.png`), fullPage }); };
    assert.equal(await page.evaluate(() => location.hash), '', '열쇠가 주소창에 남지 않는다');
    assert.equal(await text('.now'), '홍길동 <img src=x>', '손님이 적은 글은 글자로만 보인다');

    await show('601234567890'); await count(1);
    assert.equal(await text('.now'), '김하늘');
    await nap(900);
    assert.equal((await page.$$('.got')).length, 1, '같은 송장을 계속 비춰도 다음 사람에게 넣지 않는다');
    await shot(1);
    await show('601234567892'); await count(2);
    await tap('same'); await count(3);
    assert.equal(await text('.now'), '이바다', '한 상자에 담은 두 주문');
    await tap('undo'); await count(2); await tap('same'); await count(3);
    await show('601234567890'); await said('이미 찍은 송장'); await shot(2, true);
    assert.equal(await page.$eval('#ways', (e) => e.hidden), true, '덜 쓰는 단추는 접혀 있다'); await tap('more');
    await tap('type'); await page.type('#handn', '6890-1234-56789'); await page.$eval('#hand', (f) => f.requestSubmit()); await count(4);

    // 새로 고쳐도 찍은 것은 남는다. 컴퓨터에 안 닿으면 지우지 않고, 닿으면 한 번에 넣는다.
    await show(null); await page.reload({ waitUntil: 'load' }); await count(4);
    away = true; await tap('save'); await said('닿지 못했어요');
    assert.equal((await page.$$('.got')).length, 3, '한 상자에 담은 둘은 한 줄로 보인다');
    assert.match(await text('#list'), /한 상자 2/);
    assert.match(await text('#foot'), /4건/);
    away = false; await tap('save'); await said('4건 넣었어요');
    assert.deepEqual(sent, [
      { order: 'Ra', carrier: 'CJ대한통운', number: '601234567890' }, { order: 'Rb', carrier: 'CJ대한통운', number: '601234567892' },
      { order: 'Rc', carrier: 'CJ대한통운', number: '601234567892' }, { order: 'Rd', carrier: '우체국', number: '6890123456789' },
    ]);

    // 폰에서 엑셀 파일로
    await tap('bulk');
    const x = join(mkdtempSync(join(tmpdir(), 'ship-')), '송장.xlsx'), wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['운송장번호', '받는분', '받는분전화'], [601234567899, '박산', '010-1234-8888']]), 'A');
    writeFileSync(x, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
    await (await page.$('[data-sb-file]')).uploadFile(x);
    await page.waitForSelector('[data-sb-save]:not([disabled])');
    await shot(3, true);
    await page.$eval('[data-sb-save]', (e) => e.click());
    await page.waitForFunction(() => document.querySelector('[data-sb-say]').textContent.includes('1건 넣었어요'));
    assert.deepEqual(sent.at(-1), { order: 'Re', carrier: 'CJ대한통운', number: '601234567899' });
    assert.equal(/홍길동|김하늘|601234567890/.test(plain), false, '오가는 글에 이름·번호가 그대로 보이지 않는다');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '옆으로 넘치지 않는다');

    shut = true; await tap('back');
    await page.waitForFunction(() => document.body.innerText.includes('닫혔어요'));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.closeAllConnections(); server.close(); }
});
