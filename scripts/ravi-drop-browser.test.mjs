// 라비에게 그냥 던지기(01-02) 실제 Chrome 시험 — 사진·엑셀·글·송장 사진을 라비 창에 놓으면 칸을 채우고, 사람이 눌러야만 올라간다.
// RV_DIST=<이미 만든 dist> · SHOTS=<사진 폴더> · GB_PHOTOS=<상품 사진 폴더>. 노드·IPFS·지갑·AI·네트워크 접근 없음.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';
import * as XLSX from 'xlsx';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..'), shots = process.env.SHOTS;
let dist, work, server, origin, browser, PAT;
before(async () => {
  if (shots) mkdirSync(shots, { recursive: true });
  dist = process.env.RV_DIST;
  if (!dist) { work = mkdtempSync(join(tmpdir(), 'rv-rd-ui-')); dist = join(work, 'dist'); execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); }
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webp': 'image/webp', '.json': 'application/json', '.wasm': 'application/wasm' };
  server = createServer(async (req, res) => { try { const p = resolve(dist, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname)), f = p === resolve(dist) ? join(dist, 'index.html') : p; if (!f.startsWith(resolve(dist) + sep) || !(await stat(f)).isFile()) throw 0; res.writeHead(200, { 'Content-Type': types[extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); origin = `http://127.0.0.1:${server.address().port}`;
  const js = (await build({ stdin: { contents: `import R from '@zxing/library/esm/core/oned/Code128Reader'; export const PAT = R.CODE_PATTERNS;`, resolveDir: root }, bundle: true, write: false, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'] })).outputFiles[0].text;
  PAT = (await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))).PAT.map(x => [...x]);
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--lang=ko-KR', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
});
after(async () => { await browser?.close(); server?.closeAllConnections(); server?.close(); if (work) rmSync(work, { recursive: true, force: true }); });

const O = (order, name, phone, item, qty = 1, sent = null) => ({ order, at: 1, items: [{ name: item, qty }], ship: { name, phone, address: '경기 의왕시 시험로 12', memo: '' }, got_at: 0, sent });
const ORDERS = [O('Ra', '김하늘', '010-1234-5678', '꿀사과 5kg', 2), O('Rb', '이바다', '010-2222-7777', '꿀사과 5kg'), O('Rc', '박산', '010-3333-8888', '아카시아꿀 1kg'), O('Rd', '박산', '010-4444-9999', '아카시아꿀 1kg'), O('Re', '최들', '010-5555-1212', '꿀사과 5kg', 1, { carrier: 'CJ대한통운', number: '599900001111', at: 1 })];
/** 창에 놓을 파일. photo: 사진 · bar: 송장 바코드 사진 · text · b64 */
async function open({ width = 1280, height = 860, theme = 'light', lang = 'ko', shop = { name: '동네 과일가게' }, orders = ORDERS, groups = [], courier = true, files = {} } = {}) {
  const page = await browser.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(String(e.stack || e).slice(0, 400)));
  await page.setViewport({ width, height });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  const dir = process.env.GB_PHOTOS, pics = dir ? readdirSync(dir).filter(f => /\.(jpe?g|png)$/i.test(f)).slice(0, 2).map(f => readFileSync(join(dir, f)).toString('base64')) : [];
  await page.evaluateOnNewDocument(installFixture, { theme, sales: true, seller: true });
  await page.evaluateOnNewDocument((d) => {
    localStorage.setItem('playx-raven-lang', d.lang);
    window.__calls = []; window.__saved = []; window.__db = { menu: d.groups, orders: d.orders };
    const tc = window.__TAURI_INTERNALS__.transformCallback; window.__cb = {}; window.__TAURI_INTERNALS__.transformCallback = (fn, once) => { const id = tc(fn, once); window.__cb[id] = fn; return id; };
    const base = window.__TAURI_INTERNALS__.invoke, ymd = s => Number(s.replace(/-/g, ''));
    const blobOf = c => new Promise(r => c.toBlob(async b => { const u = new Uint8Array(await b.arrayBuffer()); let s = ''; for (const x of u) s += String.fromCharCode(x); r(btoa(s)); }, 'image/png'));
    const draw = async f => {
      const c = document.createElement('canvas'), g = c.getContext('2d');
      if (f.bar) {
        const codes = [105, ...f.bar.match(/../g).map(Number)], sum = codes.reduce((a, x, i) => a + x * Math.max(1, i), 0) % 103, w = [...codes, sum, 106].flatMap(x => d.PAT[x]), k = 4;
        c.width = w.reduce((a, b) => a + b, 0) * k + 160; c.height = 620; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); let x = 80, on = true; g.fillStyle = '#000';
        for (const n of w) { if (on) g.fillRect(x, 180, n * k, 240); x += n * k; on = !on; } return blobOf(c);
      }
      if (d.pics[f.photo - 1]) return d.pics[f.photo - 1];
      c.width = 2400; c.height = 1800; const s = g.createLinearGradient(0, 0, 2400, 1800); s.addColorStop(0, '#f6d9a8'); s.addColorStop(1, '#b6502d'); g.fillStyle = s; g.fillRect(0, 0, 2400, 1800);
      for (let i = 0; i < 9; i++) { g.fillStyle = `hsl(${4 + i * 3} 75% ${42 + i}%)`; g.beginPath(); g.arc(500 + (i % 3) * 700, 400 + Math.floor(i / 3) * 500, 260, 0, 7); g.fill(); } return blobOf(c);
    };
    const mine = async (c, a = {}) => {
      if (window.__deskFail && c === 'od_list') { window.__calls.push([c, a]); throw '못 읽음'; }
      if (c === 'ipfs_add_file' && window.__slow) await new Promise(r => setTimeout(r, window.__slow));
      if (c === 'ai_fill') return { items: [{ name: '라떼', price: 5000 }, { name: '녹차', price: 4500 }] };
      if (c === 'ravi_agent_chat') { window.__calls.push([c, a]); return { text: '네', sources: [], tool_calls: [] }; }
      if (c === 'plugin:event|listen') { (window.__on ??= {})[a.event] ??= []; window.__on[a.event].push(a.handler); return base(c, a); }
      window.__calls.push([c, a]);
      if (c === 'creator_dropped_read') { const f = d.files[a.root.split(/[\\/]/).pop()]; if (!f) throw '파일을 찾지 못했어요.'; return { size: 1, data: f.b64 ?? (f.text !== undefined ? btoa(String.fromCharCode(...new TextEncoder().encode(f.text))) : await draw(f)) }; }
      if (c === 'shop_load') return d.shop && { currency: 'KRW', hours: [], delivery: d.courier, pickup: true, ...d.shop, menu: structuredClone(window.__db.menu) };
      if (c === 'shop_save') { if (window.__fail) throw '저장하지 못했어요'; window.__db.menu = structuredClone(a.shop.menu); window.__saved.push(structuredClone(a.shop)); return null; }
      if (c === 'publish_shop') { if (window.__off) throw 'off'; return null; }
      if (c === 'map_load') return { registered: false, free_link: 'https://ravenvault.ex.erci.se/s/shop-abcd1234' };
      if (c === 'gb_overview') return { window_h: 24, problems: [], carriers: [], items: window.__db.menu.filter(m => m.group).map(m => ({ item: m.name, pickup: ymd(m.group.pickup), deadline: ymd(m.group.deadline), min: m.group.min, paid_qty: 0, left: m.stock, state: 'open', waiting: [], locked: false, all_back: false, refund_due: [], orders: [] })) };
      if (c === 'rvn_rate') return { rate: a.currency === 'KRW' ? 0.66 : 0.00046 };
      if (c === 'ipfs_add_file') return { cid: 'QmPhoto' + 'ABCDE'[window.__calls.filter(x => x[0] === c).length - 1], size: 1 };
      if (c === 'build_menu') return {}; if (c === 'ipfs_add_bundle') return { cid: 'QmMenu' }; if (c === 'unsellable') return [];
      if (c === 'od_list') return { asks: [], check: [], broken: null, carriers: ['CJ대한통운', '우체국택배', '한진택배'], chats: {}, orders: structuredClone(window.__db.orders) };
      if (c === 'od_ship_many') { const done = [], failed = []; for (const r of a.rows) { const o = window.__db.orders.find(x => x.order === r.order); if (window.__refuse === r.order) { failed.push({ order: r.order, number: r.number, why: '받는 곳이 없어요' }); continue; } o.sent = { carrier: r.carrier, number: r.number, at: 1 }; done.push(r.order); } return { done, failed }; }
      return base(c, a);
    };
    window.__TAURI_INTERNALS__.invoke = mine; window.__TAURI__.core.invoke = mine;
  }, { lang, groups, orders, shop, courier, files, pics, PAT });
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on') && !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 20000 });
  await page.evaluate(() => document.querySelector('#ravi-open').click());
  await page.waitForFunction(() => !document.querySelector('#ravi-panel').hidden);
  return page;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
/** 앱 바탕(러스트)이 보내는 놓기 신호를 그대로 흉내 낸다. */
const emit = (page, ev, payload) => page.evaluate((ev, payload) => { for (const h of window.__on[ev]) window.__cb[h]({ event: ev, id: 1, payload }); }, ev, payload);
const at = page => page.evaluate(() => { const r = document.querySelector('#ravi-panel').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: innerWidth }; });
const drop = async (page, names, text = '') => { if (text) await page.$eval('#chat-q', (e, v) => { e.value = v; }, text); await emit(page, 'drop-files', { ...(await at(page)), paths: names.map(n => '/Users/me/' + n) }); };
const say = async (page, v) => { await page.$eval('#chat-q', (e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }, v); await page.evaluate(() => document.querySelector('#chat-go').click()); };
const has = (page, s, sel = '#chat-log') => page.waitForFunction((s, sel) => document.querySelector(sel).innerText.includes(s), { timeout: 15000 }, s, sel).catch(async () => assert.fail(`「${s}」 없음 ↓\n` + await page.$eval(sel, e => e.innerText.slice(-900))));
const press = async (page, act, v) => { const s = `.rd:not(.rd-old) [data-rd="${act}"]${v ? `[data-v="${v}"]` : ''}`; await page.waitForSelector(s); await page.evaluate(s => [...document.querySelectorAll(s)].at(-1).click(), s); };
const calls = (page, re) => page.evaluate(s => window.__calls.filter(x => new RegExp(s).test(x[0])), re.source);
/** AI 로 나가는 명령. 하나라도 불리면 안 된다. */
const AI = /^(ai_ask_owner|ai_debate|ai_image|ai_promo|ravi_agent_chat|talk_ravi_reply)$/;
const shot = async (page, name) => { if (shots) { await wait(300); await page.screenshot({ path: join(shots, name + '.png') }); } };
/** 마지막 카드가 든 말의 첫 줄이 보이나. */
const seen = page => page.evaluate(() => { const m = [...document.querySelectorAll('.msg:has(.rd)')].at(-1).getBoundingClientRect(), b = document.querySelector('#chat-log').getBoundingClientRect(); return m.top >= b.top - 1 && m.top < b.bottom - 60; });
/** 라비 창 밖으로 나갔거나 두 줄이 된 단추 · 작은 단추. */
const broken = page => page.evaluate(() => { const out = [], box = document.querySelector('#chat-log').getBoundingClientRect(); for (const e of document.querySelectorAll('.rd *')) { const r = e.getBoundingClientRect(); if (!r.width || e.closest('svg')) continue; if (r.right > box.right + 1 || r.left < box.left - 1) out.push('밖 ' + e.className + ' ' + e.textContent.slice(0, 20)); if (e.tagName === 'BUTTON') { if (r.height < 44) out.push(`작음 ${Math.round(r.height)} ${e.textContent.slice(0, 20)}`); const s = e.querySelector('span'); if (e.classList.contains('rd-b') && s && e.scrollWidth > e.clientWidth + 1) out.push('넘침 ' + s.textContent); } } return out; });
const done = async page => { assert.deepEqual(page.errors, []); assert.deepEqual((await calls(page, AI)).map(x => x[0]), [], 'AI 로 나간 것 없음'); await page.close(); };

test('사진 + 몇 마디 → 칸이 채워지고 하나만 묻는다 → 눌러야 올라간다', async () => {
  const page = await open({ files: { 'a.jpg': { photo: 1 }, 'b.heic': { photo: 2 } } });
  const p = await at(page); await emit(page, 'drop-over', p); await page.waitForFunction(() => document.querySelector('#ravi-dz')?.hidden === false); await shot(page, '1-끄는중'); assert.ok(await page.$eval('#ravi-dz', e => e.classList.contains('on')));
  await emit(page, 'drop-leave', {}); await page.waitForFunction(() => document.querySelector('#ravi-dz').hidden);
  await drop(page, ['a.jpg', 'b.heic'], '꿀사과 5kg 29,000원 20상자 일주일 동안');
  await has(page, '택배비는 얼마인가요?'); await shot(page, '2-하나만묻기'); assert.deepEqual(await broken(page), []); assert.ok(await seen(page), '묻는 말이 보인다');
  assert.equal(await page.$eval('#chat-q', e => e.value), '', '쓴 글은 비운다');
  assert.deepEqual(await calls(page, /ipfs_add_file|shop_save/), [], '아직 아무것도 올리지 않았다');
  await press(page, 'word', '가격에 포함'); await has(page, '다 됐어요. 손님에게는 이렇게 보여요.'); await has(page, 'RVN'); await shot(page, '3-이렇게보여요');
  const t = await page.$eval('.rd:not(.rd-old)', e => e.innerText); for (const w of ['꿀사과 5kg', '29,000원', '20개', '가격에 포함', '손님이 받는 날은 제가 넣었어요', '사진 2장']) assert.ok(t.includes(w), w + '\n' + t);
  assert.deepEqual(await broken(page), []); assert.ok(await seen(page), '묻는 말이 보인다'); assert.equal((await calls(page, /shop_save/)).length, 0);
  await press(page, 'post'); await has(page, '올렸어요! 이제 손님이 볼 수 있어요.'); await shot(page, '4-올렸어요');
  const saved = await page.evaluate(() => window.__saved.at(-1).menu.at(-1)); assert.equal(saved.name, '꿀사과 5kg'); assert.equal(Number(saved.price), 29000); assert.equal(saved.stock, 20); assert.equal(saved.info.ship, '가격에 포함'); assert.equal(saved.image, 'QmPhotoA'); assert.deepEqual(saved.images, ['QmPhotoB']); assert.ok(saved.group.deadline < saved.group.pickup);
  await press(page, 'see'); await page.waitForFunction(() => document.querySelector('#page-shop.on') && document.querySelector('#gb-box').innerText.includes('꿀사과 5kg')); await wait(400); await shot(page, '5-상품보기');
  await done(page);
});
test('사진만 → 묻기 전엔 아무것도 안 한다 · 올린 상품에 더하기', async () => {
  const page = await open({ files: { 'a.png': { photo: 1 } }, groups: [{ name: '말린 꽃차', price: 18000, stock: 30, kind: 'stock', gb_only: true, info: { ship: '가격에 포함' }, group: { pickup: '2099-01-09', deadline: '2099-01-05', min: 1 } }] });
  await drop(page, ['a.png']); await has(page, '이걸로 무엇을 할까요?'); await shot(page, '6-사진만'); assert.deepEqual(await broken(page), []); assert.ok(await seen(page), '묻는 말이 보인다');
  assert.deepEqual(await calls(page, /ipfs_add_file|shop_save|od_ship/), []);
  await press(page, 'more'); await press(page, 'to', '말린 꽃차'); await has(page, '사진을 더했어요. 보고'); await page.waitForFunction(() => document.querySelector('#page-shop.on') && document.querySelector('#gb-box form'));
  assert.equal((await calls(page, /shop_save/)).length, 0, '저장은 사람이 누른다'); await shot(page, '7-더한뒤'); await done(page);
});
test('송장 엑셀 → 맞추고 애매한 것만 묻는다 → 눌러야 보냈어요', async () => {
  const ws = XLSX.utils.aoa_to_sheet([['받는분', '전화번호', '운송장번호', '택배사'], ['김하늘', '010-1234-5678', '612345678901', 'CJ대한통운'], ['이바다', '010-2222-7777', '612345678902', 'CJ대한통운'], ['박산', '', '612345678903', 'CJ대한통운'], ['최들', '010-5555-1212', '599900001111', 'CJ대한통운']]), wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'A');
  const page = await open({ files: { '송장_0102.xlsx': { b64: XLSX.write(wb, { type: 'base64', bookType: 'xlsx' }) } } });
  await drop(page, ['송장_0102.xlsx']); await has(page, '3개 중 2개를 맞췄어요'); await has(page, '이미 넣은 1개는 뺐어요'); await shot(page, '8-송장엑셀'); assert.deepEqual(await broken(page), []); assert.ok(await seen(page), '묻는 말이 보인다');
  assert.deepEqual(await calls(page, /od_ship_many/), []);
  await press(page, 'who', 'Rd'); await has(page, '송장 3개 넣고 손님에게 알리기'); await shot(page, '9-송장맞춤'); assert.deepEqual(await broken(page), []); assert.ok(await seen(page), '묻는 말이 보인다');
  await press(page, 'save'); await has(page, '주문 3건에 송장을 넣었어요');
  const rows = (await calls(page, /od_ship_many/))[0][1].rows; assert.deepEqual(rows.map(r => r.order + r.number.slice(-1)).sort(), ['Ra1', 'Rb2', 'Rd3']); await shot(page, '10-넣은뒤'); await done(page);
});
test('송장 사진 · 번호 글 · 못 읽는 사진', async () => {
  const page = await open({ files: { 'w.jpg': { bar: '612345678909' }, 'x.jpg': { photo: 1 } } });
  await drop(page, ['w.jpg']); await has(page, '누구에게 보낸 상자인가요?'); await shot(page, '11-송장사진'); assert.ok((await page.$eval('.rd:not(.rd-old)', e => e.innerText)).replace(/\D/g, '').includes('612345678909')); assert.deepEqual(await broken(page), []); assert.ok(await seen(page), '묻는 말이 보인다');
  await page.evaluate(() => { const i = document.querySelector('[data-rd-find]'); i.value = '7777'; i.dispatchEvent(new Event('input', { bubbles: true })); }); assert.equal(await page.$$eval('.rd:not(.rd-old) .rd-who', x => x.length), 1);
  await press(page, 'who', 'Rb'); await press(page, 'save'); await has(page, '주문 1건에 송장을 넣었어요');
  await say(page, '김하늘 010-1234-5678 한진택배 512345678901'); await has(page, '송장 1개를 모두 맞췄어요'); await press(page, 'save'); await wait(300);
  const all = await calls(page, /od_ship_many/); assert.deepEqual(all.at(-1)[1].rows, [{ order: 'Ra', carrier: '한진택배', number: '512345678901' }]);
  await drop(page, ['x.jpg']); await press(page, 'bill'); await has(page, '송장 번호를 못 읽었어요. 어떻게 할까요?'); await shot(page, '12-못읽음'); assert.deepEqual(await broken(page), []); assert.ok(await seen(page), '묻는 말이 보인다'); await done(page);
});
test('일부만 들어가면 까닭을 보이고 남긴다', async () => {
  const page = await open(); await page.evaluate(() => { window.__refuse = 'Rb'; });
  await say(page, '송장\n김하늘 010-1234-5678 612345678901\n이바다 010-2222-7777 612345678902'); await has(page, '송장 2개를 모두 맞췄어요'); await press(page, 'save'); await has(page, '1건 넣었어요'); await has(page, '받는 곳이 없어요');
  assert.equal(await page.$$eval('.rd:not(.rd-old) .rd-row', x => x.length), 1); await shot(page, '13-일부만'); await done(page);
});
test('가게 없음 · 지갑 단어 파일 · 저장 실패', async () => {
  const words = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
  const none = await open({ shop: null, files: { 'a.jpg': { photo: 1 }, 's.txt': { text: words } } });
  await drop(none, ['a.jpg'], '꿀사과 5kg 29,000원 20상자'); await has(none, '먼저 가게 이름을 정해 주세요'); await shot(none, '14-가게없음'); assert.deepEqual(await broken(none), []);
  await drop(none, ['s.txt']); await has(none, '읽지 않았어요. 어디에도 보내지 않았어요'); assert.ok(!(await none.$eval('#chat-log', e => e.innerText)).includes('abandon')); await done(none);
  const bad = await open({ courier: false }); await say(bad, '꿀사과 5kg 29,000원 20상자 공동구매 올려 줘'); await has(bad, '이렇게 보여요'); await bad.evaluate(() => { window.__fail = true; });
  await press(bad, 'post'); await has(bad, '저장하지 못했어요'); assert.ok(!(await bad.$eval('#chat-log', e => e.innerText)).includes('올렸어요!')); assert.equal((await bad.evaluate(() => window.__db.menu)).length, 0); await shot(bad, '15-저장실패');
  await bad.evaluate(() => { window.__fail = false; }); await press(bad, 'post'); await has(bad, '올렸어요!'); assert.equal((await bad.evaluate(() => window.__db.menu)).length, 1, '두 번 들어가지 않는다'); await done(bad);
});
test('고치기는 올리기 화면으로 · 그만둘래 · 말로 고치기 · 다른 부탁은 가로채지 않는다', async () => {
  const page = await open({ courier: false }); await say(page, '꿀사과 5kg 29,000원 20상자 공동구매 올려 줘'); await has(page, '이렇게 보여요');
  await say(page, '가격 27,000원으로 바꿔'); await has(page, '고쳤어요.'); await has(page, '27,000원');
  const n = await page.$$eval('.rd', x => x.length); await say(page, '29,000 RVN 을 친구에게 보내 줘'); await wait(900); assert.equal(await page.$$eval('.rd', x => x.length), n, '보내 줘는 상품 고치기가 아니다');
  await page.evaluate(() => { window.__calls.length = 0; });
  await press(page, 'fix'); await page.waitForFunction(() => document.querySelector('#page-shop.on') && document.querySelector('#gb-box form')); assert.ok(await page.$$eval('#gb-box input', x => x.some(i => i.value === '꿀사과 5kg'))); await shot(page, '16-고치기');
  assert.equal((await calls(page, /shop_save/)).length, 0); assert.deepEqual(page.errors, []); await page.close();
  const stop = await open({ courier: false }); await say(stop, '꿀사과 5kg 29,000원 20상자 공동구매 올려 줘'); await has(stop, '이렇게 보여요'); await say(stop, '그만할래'); await has(stop, '올린 것은 없어요'); await done(stop);
});
test('폰에서 고친 가게를 덮어쓰지 않는다 · PC에서 방금 지운 메뉴가 되살아나지 않는다', async () => {
  const page = await open({ courier: false, groups: [{ name: '아메리카노', price: 4000 }, { name: '옛 메뉴', price: 1000 }] });
  await say(page, '꿀사과 5kg 29,000원 20상자 공동구매 올려 줘'); await has(page, '이렇게 보여요');
  await page.evaluate(() => { window.__db.menu = [{ name: '아메리카노', price: 4500 }]; }); // 폰 관리자 화면이 파일을 고쳤다
  await press(page, 'post'); await has(page, '올렸어요!');
  assert.deepEqual(await page.evaluate(() => window.__saved.at(-1).menu.map(m => [m.name, Number(m.price)])), [['아메리카노', 4500], ['꿀사과 5kg', 29000]]); await done(page);
  const del = await open({ courier: false, groups: [{ name: '아메리카노', price: 4000 }, { name: '옛 메뉴', price: 1000 }] }); await say(del, '꿀사과 5kg 29,000원 20상자 공동구매 올려 줘'); await has(del, '이렇게 보여요');
  await del.evaluate(() => { const b = [...document.querySelectorAll('[data-mndel]')]; if (b.length !== 2) throw new Error('삭제 단추 ' + b.length); b[1].click(); [...document.querySelectorAll('.rd:not(.rd-old) [data-rd="post"]')].at(-1).click(); });
  await has(del, '올렸어요!'); await wait(900); assert.deepEqual(await del.evaluate(() => window.__db.menu.map(m => m.name)), ['아메리카노', '꿀사과 5kg']); await done(del);
});
test('손님 정보가 든 글은 못 맞춰도 AI 로 안 간다', async () => {
  const page = await open();
  for (const x of ['박서준 6012-3456-7890', '박서준 010-7777-1234 서울시 마포구 12 송장 12345678901234', '김하늘 EE123456789KR 010-1234-5678', '박서준,010-1234-9999,서울시 마포구 월드컵로 12', '박서준 (010)7777-1234 서울 마포구', '김하늘 서울시 마포구 월드컵로 12 101동']) { await say(page, x); await page.waitForFunction(() => !document.querySelector('#chat-q').value); await wait(300); }
  await page.evaluate(() => { window.__deskFail = true; }); await say(page, '송장\n김하늘 010-1234-5678 612345678901\n이바다 010-2222-7777 612345678902'); await has(page, 'AI로 보내지 않았어요'); await shot(page, '18-손님글'); await done(page);
});
test('저장 안 된 초안은 지우지 않고 묻는다', async () => {
  const page = await open({ courier: false, groups: [{ name: '아메리카노', price: 4000 }] });
  await page.evaluate(() => { document.querySelector('nav a[data-page="shop"]').click(); }); await page.waitForFunction(() => document.querySelector('#page-shop.on')); await wait(300);
  await page.evaluate(() => { window.__fill = true; const i = document.querySelector('#ai-menu'); i.value = '라떼 녹차'; document.querySelector('#ai-menu-go, [data-ai-menu], #ai-menu ~ button')?.click(); }); await wait(600);
  const rows = () => page.$$eval('[data-mndel]', x => x.length); assert.equal(await rows(), 3, 'AI 로 채우기가 됐다');
  await say(page, '꿀사과 5kg 29,000원 20상자 공동구매 올려 줘'); await has(page, '이렇게 보여요'); assert.equal(await rows(), 3, '카드를 펼쳐도 초안이 남는다');
  await press(page, 'post'); await has(page, '같이 저장할까요?'); assert.equal(await rows(), 3); assert.equal((await calls(page, /shop_save/)).length, 0); await shot(page, '19-초안'); assert.deepEqual(await broken(page), []);
  await press(page, 'keep'); await has(page, '올렸어요!'); assert.deepEqual(await page.evaluate(() => window.__db.menu.map(m => m.name)), ['아메리카노', '라떼', '녹차', '꿀사과 5kg']); assert.deepEqual(page.errors, []); await page.close();
});
test('저장된 재고를 메뉴판으로 올린 뒤에는 「저장하지 않은 것」이라고 하지 않는다', async () => {
  const page = await open({ courier: false, groups: [{ name: '아메리카노', price: 4000, stock: 10 }] });
  await page.evaluate(() => { document.querySelector('nav a[data-page="shop"]').click(); }); await page.waitForFunction(() => document.querySelector('#page-shop.on') && document.querySelector('[data-mn="stock"]'));
  await page.evaluate(() => { const i = document.querySelector('[data-mn="stock"]'); i.value = '8'; for (const e of ['input', 'change']) i.dispatchEvent(new Event(e, { bubbles: true })); });
  await page.waitForFunction(() => window.__saved.length); await wait(200);
  await page.evaluate(() => document.querySelector('#mn-save').click()); await has(page, '메뉴판을 올렸습니다', '#mn-result');
  await say(page, '꿀사과 5kg 29,000원 20상자 공동구매 올려 줘'); await has(page, '이렇게 보여요'); await press(page, 'post'); await has(page, '올렸어요!');
  assert.ok(!(await page.$eval('#chat-log', e => e.innerText)).includes('같이 저장할까요')); assert.equal(await page.evaluate(() => window.__db.menu[0].stock), 8); await done(page);
});
test('물은 중의 다른 부탁은 이름이 되지 않는다 · 「ㅋㅋㅋ」를 길게 쳐도 멈추지 않는다', async () => {
  const page = await open({ files: { 'a.jpg': { photo: 1 } } }); await drop(page, ['a.jpg']); await press(page, 'sell'); await has(page, '어떤 상품인지');
  await say(page, '잔액 보여 줘'); await wait(700); assert.ok(!(await page.$eval('.rd:not(.rd-old)', e => e.innerText)).includes('잔액'));
  const ms = await page.evaluate(async () => { const t = performance.now(); const q = document.querySelector('#chat-q'); q.value = 'ㅋ'.repeat(200) + ' 웃기다'; document.querySelector('#chat-go').click(); await new Promise(r => setTimeout(r, 300)); return performance.now() - t; });
  assert.ok(ms < 1500, `${Math.round(ms)}ms`); assert.deepEqual(page.errors, []); await page.close();
});
test('물은 말에 평범하게 답하기 · 문의 전화가 든 판매 글', async () => {
  const page = await open({ files: { 'a.jpg': { photo: 1 } } }); await drop(page, ['a.jpg']); await press(page, 'sell'); await has(page, '어떤 상품인지');
  for (const [q, next] of [['그래놀라', '한 개에 얼마인가요?'], ['3만원으로 해 줘', '모두 몇 개를 파나요?'], ['20개 있어요', '택배비는 얼마인가요?'], ['무료', '이렇게 보여요'], ['주문 마감일 1월 30일까지로 바꿔', '고쳤어요']]) { await say(page, q); await has(page, next); }
  const t = await page.$eval('.rd:not(.rd-old)', e => e.innerText); for (const w of ['그래놀라', '30,000원', '20개', '1월 30일']) assert.ok(t.includes(w), w + t);
  await drop(page, ['a.jpg'], '꿀사과 5kg 29,000원 20상자 무료배송 문의 010-1234-5678'); await has(page, '29,000원'); assert.ok(!(await page.$eval('.rd:not(.rd-old)', e => e.innerText)).includes('010')); await done(page);
});
test('지갑 단어는 사진과 같이 적어도 · txt 로 줘도 보이지 않는다', async () => {
  const words = ['legal', 'winner', 'thank', 'year', 'wave', 'sausage', 'worth', 'useful', 'legal', 'winner', 'thank', 'yellow'], listed = words.map((w, i) => `${i + 1}. ${w}`).join('\n');
  const page = await open({ files: { 'a.jpg': { photo: 1 }, 's.txt': { text: listed + '\n2만원' } } });
  await drop(page, ['s.txt']); await has(page, '읽지 않았어요. 어디에도'); await drop(page, ['a.jpg'], words.join(' ') + ' 2만원'); await has(page, '이걸로 무엇을 할까요?');
  const all = await page.$eval('#chat-log', e => e.innerText); assert.ok(!/winner|sausage/.test(all), all); assert.equal(await page.$eval('#chat-q', e => e.value), ''); await done(page);
});
test('잡담·송금·노래 팔기는 상품 칸이 가져가지 않는다', async () => {
  const page = await open({ courier: false, files: { 'a.jpg': { photo: 1 } } }); await say(page, '꿀사과 5kg 29,000원 20상자 공동구매 올려 줘'); await has(page, '이렇게 보여요'); const n = await page.$$eval('.rd', x => x.length);
  for (const x of ['민수한테 500 RVN 이체해 줘', '점심에 5만원 썼어', '어제 커피 2병 마셨어', '내 노래 5000원에 팔고 싶어']) { await say(page, x); await wait(700); assert.equal(await page.$$eval('.rd', x => x.length), n, x); }
  assert.ok((await page.$eval('.rd:not(.rd-old)', e => e.innerText)).includes('29,000원')); await page.close();
  const two = await open({ courier: false, files: { 'a.jpg': { photo: 1 } } }); await drop(two, ['a.jpg']); await press(two, 'sell'); await has(two, '어떤 상품인지'); await say(two, '고마워'); await wait(700); assert.ok(!(await two.$$eval('.rd .rd-t', x => x.map(e => e.textContent))).includes('고마워')); await two.close();
});
test('올리는 중에 새 상품을 줘도 둘 다 산다 · 사진 60장 넘으면 알린다', async () => {
  const files = { 'a.jpg': { photo: 1 } }; for (let i = 0; i < 62; i++) files[`w${i}.jpg`] = { bar: String(612345678900 + i) };
  const page = await open({ courier: false, files }); await page.evaluate(() => { window.__slow = 1500; });
  await drop(page, ['a.jpg'], '꿀사과 5kg 29,000원 20상자'); await has(page, '이렇게 보여요'); await press(page, 'post'); await wait(200); await drop(page, ['a.jpg'], '한라봉 3kg 15,000원 10상자'); await has(page, '올렸어요!');
  await page.waitForFunction(() => [...document.querySelectorAll('.rd:not(.rd-old) [data-rd="post"]')].some(b => !b.disabled)); await press(page, 'post'); await page.waitForFunction(() => window.__db.menu.length === 2, { timeout: 15000 });
  assert.deepEqual(await page.evaluate(() => window.__db.menu.map(m => m.name)), ['꿀사과 5kg', '한라봉 3kg']);
  await drop(page, Object.keys(files).filter(x => x[0] === 'w')); await has(page, '앞의 60장만 읽었어요'); await done(page);
});
test('라비 창 밖에 놓으면 예전 길 · ＋ 메뉴', async () => {
  const page = await open({ files: { 'a.jpg': { photo: 1 } } });
  await emit(page, 'drop-over', { x: 20, y: 400, w: 1280 }); await wait(200); assert.ok(!(await page.$eval('#ravi-dz', e => e.classList.contains('on')))); await emit(page, 'drop-leave', {});
  await emit(page, 'drop-files', { x: 20, y: 400, w: 1280, paths: ['/Users/me/a.jpg'] }); await wait(900); assert.equal(await page.$$eval('.rd', x => x.length), 0);
  await page.close();
  const menu = await open(); await menu.click('#ravi-plus'); await menu.waitForFunction(() => !document.querySelector('#ravi-add').hidden); await shot(menu, '17-더하기메뉴');
  const box = await menu.evaluate(() => { const r = document.querySelector('#ravi-add').getBoundingClientRect(), p = document.querySelector('#ravi-panel').getBoundingClientRect(); return r.left >= p.left && r.right <= p.right && r.bottom <= innerHeight && r.top >= p.top + 200 && r.height > 90; }); assert.ok(box, '메뉴가 ＋ 바로 위');
  const [chooser] = await Promise.all([menu.waitForFileChooser(), menu.click('#ravi-add-file')]); assert.ok(chooser.isMultiple()); await menu.click('#ravi-plus'); await menu.keyboard.press('Escape'); assert.ok(await menu.$eval('#ravi-add', e => e.hidden)); assert.ok(!(await menu.$eval('#ravi-panel', e => e.hidden)), '메뉴만 닫힌다'); await menu.close();
});
for (const [name, o] of [['어두움', { theme: 'dark' }], ['작은창', { width: 420, height: 800 }], ['아주작은창', { width: 340, height: 700 }], ['영어', { lang: 'en' }], ['독일어', { lang: 'de' }], ['일본어', { lang: 'ja' }]]) test('모양 · ' + name, async () => {
  const page = await open({ ...o, files: { 'a.jpg': { photo: 1 }, 'w.jpg': { bar: '612345678909' } } });
  await drop(page, ['a.jpg']); await page.waitForSelector('.rd [data-rd="sell"]'); await shot(page, `20-${name}-사진만`); assert.deepEqual(await broken(page), []); assert.ok(await seen(page), '묻는 말이 보인다');
  await press(page, 'sell'); await page.waitForSelector('.rd:not(.rd-old) .rd-safe'); await say(page, '꿀사과 5kg 29,000원 20상자'); await page.waitForSelector('[data-rd="word"]'); await shot(page, `21-${name}-묻기`); assert.deepEqual(await broken(page), []); assert.ok(await seen(page), '묻는 말이 보인다');
  await press(page, 'word'); await page.waitForSelector('[data-rd="post"]'); await wait(200); await shot(page, `22-${name}-모양`); assert.deepEqual(await broken(page), []); assert.ok(await seen(page), '묻는 말이 보인다');
  await drop(page, ['w.jpg']); await page.waitForSelector('.rd:not(.rd-old) .rd-who'); await shot(page, `23-${name}-송장`); assert.deepEqual(await broken(page), []); assert.ok(await seen(page), '묻는 말이 보인다');
  if (o.lang) { const left = await page.$$eval('.rd', x => x.flatMap(e => e.innerText.split('\n')).filter(t => /[가-힣]/.test(t) && !/꿀|김하늘|이바다|박산|상자|택배|대한통운/.test(t))); assert.deepEqual(left, [], '안 옮긴 글'); }
  assert.deepEqual(page.errors, []); await page.close();
});
