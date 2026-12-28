// 발행 마법사 「직접 고치기」 — 코드가 화면에 안 나오고, 미리보기 글자를 눌러 고친 것이 그대로 구워지는지.
// 가짜 invoke 만 쓴다(지갑·노드·네트워크 없음).  PAGE_EDIT_DIST=<vite 결과> node --test scripts/page-edit-browser.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = resolve(process.env.PAGE_EDIT_DIST || join(root, 'dist'));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const csp = Object.entries({ ...JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8')).app.security.csp }).map(([k, v]) => `${k} ${v}${k === 'style-src' ? " 'nonce-pe'" : ''}`).join('; ');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png' };
const CID = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';

test('글자를 눌러 고치고, 코드는 보이지 않고, 표지와 고친 글이 그대로 구워진다', { skip: !existsSync(CHROME) || !existsSync(join(dist, 'index.html')), timeout: 60_000 }, async () => {
  const server = createServer((q, r) => {
    const p = new URL(q.url, 'http://x').pathname, f = resolve(dist, '.' + (p === '/' ? '/index.html' : p));
    if (!f.startsWith(dist + '/') || !existsSync(f)) return void r.writeHead(404).end();
    let b = readFileSync(f); const h = { 'content-type': mime[extname(f)] || 'application/octet-stream' };
    if (f.endsWith('.html')) { h['content-security-policy'] = csp; b = b.toString().replace(/<style(?=[\s>])/g, '<style nonce="pe"'); }
    r.writeHead(200, h).end(b);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(15_000);
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width: 1120, height: 900 });
    await page.setRequestInterception(true);
    page.on('request', (q) => (/^(data|blob):/.test(q.url()) || q.url().startsWith(origin + '/') ? q.continue() : q.abort()));
    await page.evaluateOnNewDocument((CID) => {
      localStorage.setItem('playx-onboarded', '1'); localStorage.setItem('playx-raven-lang', 'ko');
      window.__calls = [];
      const kind = (id, name) => ({ id, name, burn: 100, form: name, one_line: '', when: [], examples: [], not_for: '', needs_owner: null, preset: { kind: 'sub', name_prefix: `PLAYX/${id.toUpperCase()}/`, units: 0, reissuable: false } });
      window.__TAURI_INTERNALS__ = { transformCallback: (f) => f, metadata: {}, invoke: async (c, a) => {
        window.__calls.push([c, a]);
        switch (c) {
          case 'plugin:app|version': return '0.9.87';
          case 'mode_get': return { chosen: true, mode: 'owner' };
          case 'node_status': return { blocks: 1000, headers: 1000, progress: 1, peers: 3 };
          case 'wallet_lock_state': return { encrypted: false, unlocked: true };
          case 'wallet_balance': return { confirmed: 9000, unconfirmed: 0 };
          case 'asset_kinds': return [kind('song', '노래'), kind('ticket', '티켓')];
          case 'owner_tokens': return [];
          case 'money_status': throw 'synthetic';
          case 'ipfs_add_file': return { cid: CID };
          case 'ipfs_add_bundle': return { cid: CID };
          case 'validate_name': return { valid: true, kind: 'sub', problems: [] };
          case 'name_taken': return false;
          case 'api_key_status': case 'model_settings': return {};
          case 'list_assets': case 'pin_list': case 'my_channels': return [];
          default: return null;
        }
      } };
    }, CID);
    await page.goto(origin + '/', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('new-asset')); await new Promise((r) => setTimeout(r, 600));
    const val = (id, v) => page.$eval('#' + id, (e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }, v);
    const step = async (n) => { await page.waitForFunction(() => !document.getElementById('wz-next').disabled); await page.click('#wz-next'); await page.waitForSelector(`.wstep.on[data-step="${n}"]`); };
    const paper = async () => (await page.$('#i-songview')).contentFrame();
    const settled = () => new Promise((r) => setTimeout(r, 350));
    const rewrite = async (sel, text) => { const f = await paper(); await f.click(sel, { clickCount: 3 }); await page.keyboard.type(text); };

    await page.$eval('#new-asset', (e) => e.click()); await page.waitForSelector('#wz-kinds [data-kind="song"]');
    await page.click('#wz-kinds [data-kind="song"]'); await step(2); await val('i-name', 'PLAYX/SONG/ABC'); await settled(); await step(3);
    await val('i-songtitle', '첫 제목'); await val('i-lyrics', '첫째 줄\n둘째 줄'); await val('i-artist', '하늘');
    const png = join(mkdtempSync(join(tmpdir(), 'pe-')), 'cover.png');
    writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    const [picker] = await Promise.all([page.waitForFileChooser(), page.click('#i-upload')]); await picker.accept([png]); await settled();
    assert.match(await (await paper()).$eval('img.cv', (e) => e.src), /^blob:/, '고른 표지가 미리보기에 보인다');

    await page.click('#i-edit-html'); await settled();
    assert.equal(await page.evaluate(() => { const f = document.getElementById('i-songview').getBoundingClientRect(), h = document.getElementById('i-songview').contentDocument.querySelector('h1').getBoundingClientRect(), y = f.top + h.top; return y > 0 && y < innerHeight; }), true, '고칠 첫 줄이 화면 안에 있다');
    assert.equal(await page.$eval('#i-html', (e) => e.getClientRects().length), 0, '코드 칸은 보이지 않는다');
    assert.equal(await page.$eval('#wiz', (e) => /<\/?(img|main|html|style|h1)\b/i.test(e.innerText)), false, '화면에 코드가 없다');
    assert.equal(await page.$eval('#i-html', (e) => e.value), '', '고치기 전에는 위 칸이 그대로 쓰인다');
    await rewrite('h1', '고친 제목');
    if (process.env.PAGE_EDIT_SHOT) { await settled(); await page.screenshot({ path: process.env.PAGE_EDIT_SHOT }); }
    let html = await page.$eval('#i-html', (e) => e.value);
    assert.match(html, /<h1>고친 제목(<br>)?<\/h1>/); assert.match(html, /<p class="ar">하늘<\/p>/, '아랫줄이 제목에 붙지 않는다'); assert.match(html, /<title>고친 제목<\/title>/);
    assert.equal(await (await paper()).$eval('.as', (e) => e.isContentEditable), false, '진짜 자산 이름은 고치지 못한다'); assert.match(html, /첫째 줄\n둘째 줄/); assert.doesNotMatch(html, /contenteditable|<script/i);
    // 앞으로 돌아가 이름을 바꿔도 고친 글이 옛 이름을 새기지 않는다
    await val('i-name', 'PLAYX/SONG/XYZ'); await settled();
    html = await page.$eval('#i-html', (e) => e.value); assert.match(html, /PLAYX\/SONG\/XYZ/); assert.doesNotMatch(html, /SONG\/ABC/);
    await rewrite('.ar', '바다'); // 다시 그린 뒤에도 이어서 고친다

    // 되돌리기
    await page.click('#i-edit-reset'); await settled();
    assert.equal(await (await paper()).$eval('h1', (e) => e.textContent), '첫 제목');
    assert.equal(await page.$eval('#i-html', (e) => e.value), '');
    await page.click('#i-edit-html'); await settled(); await rewrite('h1', '마지막 제목');

    // 발행 — 가짜 지갑. 표지는 올린 주소로 바뀌어 있어야 한다
    await step(4); await step(5);
    await page.$$eval('.wstep.on input[type="checkbox"]', (xs) => xs.forEach((x) => { if (!x.checked) x.click(); }));
    const conf = await page.$('#i-confirm'); if (conf && await conf.evaluate((e) => e.getClientRects().length)) await val('i-confirm', 'PLAYX/SONG/XYZ');
    await page.waitForFunction(() => !document.getElementById('wz-next').disabled); await page.click('#wz-next');
    await page.waitForSelector('#i-result .hb-go:not([disabled])', { timeout: 6_000 }); await page.click('#i-result .hb-go');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'ipfs_add_bundle'), { timeout: 8_000 }).catch(async () => assert.fail(await page.evaluate(() => 'result=' + document.getElementById('i-result').innerText + ' | btn=' + document.getElementById('wz-next').innerText + ' | calls=' + window.__calls.slice(-12).map((c) => c[0]).join(','))));
    const baked = await page.evaluate(() => window.__calls.find((c) => c[0] === 'ipfs_add_bundle')[1].metadata.playx_asset.html);
    assert.match(baked, /마지막 제목/); assert.match(baked, new RegExp(`<img[^>]+src="https?://[^"]*${CID}`)); assert.doesNotMatch(baked, /blob:|data:image/);

    // 새로 열거나 종류를 바꾸면 지난번에 고친 글이 남지 않는다
    await page.evaluate(() => document.getElementById('wiz').classList.add('hidden')); await page.$eval('#new-asset', (e) => e.click()); await settled();
    assert.equal(await page.$eval('#i-html', (e) => e.value), '');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.closeAllConnections(); server.close(); }
});
