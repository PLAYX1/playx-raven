// 가게 대화 속 주문(01-02) 실제 Chrome 시험 — 주문 카드·자동으로 나간 답·상품 카드 보내기·「들어온 주문」과 오가기·작은 사진.
// RV_DIST=<이미 만든 dist> · SHOTS=<사진 폴더>. 노드·IPFS·지갑·네트워크 접근 없음.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..'), shots = process.env.SHOTS, now = Math.floor(Date.now() / 1000);
const A = 'a'.repeat(64), B = 'b'.repeat(64), SHOP = 'f'.repeat(64), ITEM = '0123456789abcdef', O1 = 'RFcq8pKQVtP4bk9yqsDhUJgpaVjetvaV9k', O2 = 'RJftkFzLLHfmmu2AoTkgsq9QQRJ4GA4x6G';
let dist, work, server, origin, browser;
before(async () => {
  if (shots) mkdirSync(shots, { recursive: true });
  dist = process.env.RV_DIST;
  if (!dist) { work = mkdtempSync(join(tmpdir(), 'rv-sc-ui-')); dist = join(work, 'dist'); execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); }
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webp': 'image/webp', '.json': 'application/json', '.wasm': 'application/wasm' };
  server = createServer(async (req, res) => { try { const p = resolve(dist, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname)), f = p === resolve(dist) ? join(dist, 'index.html') : p; if (!f.startsWith(resolve(dist) + sep) || !(await stat(f)).isFile()) throw 0; res.writeHead(200, { 'Content-Type': types[extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); origin = `http://127.0.0.1:${server.address().port}`;
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--lang=ko-KR', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
});
after(async () => { await browser?.close(); server?.closeAllConnections(); server?.close(); if (work) rmSync(work, { recursive: true, force: true }); });

async function open({ width = 1112, height = 820, theme = 'light', lang = 'ko' } = {}) {
  const page = await browser.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(String(e)));
  await page.setViewport({ width, height });
  await page.evaluateOnNewDocument(installFixture, { theme, sales: true, seller: true });
  await page.evaluateOnNewDocument((d) => {
    localStorage.setItem('playx-raven-lang', d.lang);
    window.__args = [];
    const base = window.__TAURI_INTERNALS__.invoke, n = (id, from, at, text, note) => ({ id, from, to: from === d.SHOP ? d.A : d.SHOP, at: d.now - at, text, wrap: '', ...(note ? { note } : {}) });
    const ask = { t: 'ask', id: '1'.repeat(32), shop: 'x', item: d.ITEM, name: '아카시아꿀 1kg', price: '30500', cur: 'RVN', n: 2, courier: true }, ask2 = { ...ask, id: '2'.repeat(32), n: 1, courier: false }, ask3 = { ...ask, id: '3'.repeat(32), n: 1 };
    window.__msgs = [n('m1', d.A, 900, '「아카시아꿀 1kg」 상품이에요.', { t: 'item', shop: 'x', item: d.ITEM, name: '아카시아꿀 1kg', price: '30500', cur: 'RVN' }), n('m2', d.A, 890, '토요일까지 받을 수 있나요? <b>'), n('m3', d.SHOP, 800, '네, 금요일에 보내 드려요.'),
      n('m4', d.A, 700, '「아카시아꿀 1kg」 2개 참여할게요.', ask), n('m5', d.SHOP, 699, '61000 RVN을 보내면 참여가 확정돼요.', { t: 'pay', id: ask.id, a: d.O1, rvn: '6100000000000', fee: '61000000000', until: d.now, won: 0 }), n('m6', d.SHOP, 600, '참여했어요.', { t: 'state', id: ask.id, v: 1, s: 'paid', have: 15, min: 15, got: '6100000000000', back: '0', ship: null }),
      n('m7', d.A, 500, '「아카시아꿀 1kg」 1개 참여할게요.', ask2), n('m8', d.A, 400, '「아카시아꿀 1kg」 1개 참여할게요.', ask3), n('m9', d.SHOP, 399, '지금은 참여를 받을 수 없어요.', { t: 'no', id: ask3.id, why: 'changed' })];
    const orders = { [ask.id]: { order: d.O1, s: 'paid', why: null, rvn: '6100000000000', got: '6100000000000', back: '0', min: 15, have: 15, ship: null }, [ask2.id]: { order: d.O2, s: 'short', why: null, rvn: '3050000000000', got: '3000000000000', back: '0', min: 15, have: 0, ship: null }, [ask3.id]: { order: '', s: 'no', why: 'changed', rvn: null, got: null, back: null, min: 1, have: 0, ship: null } };
    const ship = { name: '김하늘', phone: '010-1234-5678', address: '경기 의왕시 시험로 12', memo: '' }, c = document.createElement('canvas'); c.width = 900; c.height = 600;
    const mine = async (cmd, a = {}) => {
      if (/^(shop_dm|shop_chat|gb_thumb|od_)/.test(cmd)) window.__args.push([cmd, a]);
      const last = window.__msgs.at(-1);
      if (cmd === 'shop_dm_threads') return { shop: d.SHOP, threads: [{ key: d.A, with: d.A, with_fp: 'npub 9f2e11', about: '아카시아꿀 1kg', last, count: 9, unread: 2 }, { key: d.B, with: d.B, with_fp: 'npub 77aa22', last: { ...n('x', d.B, 5000, '안녕하세요'), to: d.SHOP }, count: 1, unread: 0 }], reached: true };
      if (cmd === 'shop_dm_read') return { shop: d.SHOP, with_fp: 'npub 9f2e11', messages: a.key === d.A ? window.__msgs : [n('x', d.B, 5000, '안녕하세요')], orders: a.key === d.A ? orders : {}, can_reply: true };
      if (cmd === 'shop_chat_items') return [{ item: d.ITEM, name: '아카시아꿀 1kg', price: '30500', cur: 'RVN', image: null }, { item: 'f'.repeat(16), name: '드립 커피 500g', price: '12000', cur: 'KRW', image: null }];
      if (cmd === 'shop_chat_send_item') { window.__msgs.push(n('m' + window.__msgs.length, d.SHOP, 0, '「드립 커피 500g」 상품이에요.', { t: 'item', shop: 'x', item: a.item, name: '드립 커피 500g', price: '12000', cur: 'KRW' })); return {}; }
      if (cmd === 'shop_dm_send') { window.__msgs.push(n('m' + window.__msgs.length, d.SHOP, 0, a.text)); return {}; }
      if (cmd === 'shop_room_get') return { none: true };
      if (cmd === 'od_list') return { asks: [], chat_broken: 'shop-chat.broken-1.json', carriers: ['CJ대한통운', '우체국택배'], chats: { [d.O1]: d.A, [d.O2]: d.A }, orders: [{ order: d.O1, at: d.now - 600, items: [{ name: '아카시아꿀 1kg', qty: 2 }], ship, got_at: 0, sent: null }, { order: 'Rweb', at: d.now - 900, items: [{ name: '말린 꽃차', qty: 1 }], ship, got_at: 0, sent: null }], check: [{ order: d.O2, at: d.now - 500, items: [{ name: '아카시아꿀 1kg', qty: 1 }], ship: null, got: 30000, want: 30500, short: true }] };
      if (cmd === 'gb_thumb_need') return window.__thumb ? [] : ['QmPhotoA'];
      if (cmd === 'gb_thumb_src') { const g = c.getContext('2d'); for (let i = 0; i < 400; i++) { g.fillStyle = `hsl(${i * 37 % 360} 70% ${30 + i % 50}%)`; g.fillRect(i * 53 % 900, i * 97 % 600, 90, 70); } return c.toDataURL('image/png'); }
      if (cmd === 'gb_thumb_set') { window.__thumb = a; return null; }
      if (cmd === 'gb_overview') return { window_h: 24, problems: [], carriers: [], items: [] };
      return base(cmd, a);
    };
    window.__TAURI_INTERNALS__.invoke = mine; window.__TAURI__.core.invoke = mine;
  }, { A, B, SHOP, ITEM, O1, O2, now, lang });
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on') && !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 20000 });
  await page.evaluate(() => document.querySelector('nav a[data-page="shop"]').click());
  await page.waitForFunction(() => document.querySelector('#page-shop.on'));
  return page;
}
const talk = async page => { await page.evaluate(() => document.querySelector('[data-shoptab="talk"]').click()); await page.waitForSelector('#st-threads [data-key]'); await page.click(`#st-threads [data-key="${A}"]`); await page.waitForSelector('#st-msgs .st-order'); await new Promise(r => setTimeout(r, 300)); };
const shot = (page, name) => shots && page.screenshot({ path: join(shots, name + '.png') });
const text = (page, sel = '#st-msgs') => page.$eval(sel, e => e.innerText);
/** 창 밖으로 나가거나 두 줄이 된 단추 · 작은 단추. */
const broken = (page, sel) => page.evaluate(sel => { const out = [], box = document.querySelector(sel).getBoundingClientRect(); for (const e of document.querySelectorAll(sel + ' *')) { const r = e.getBoundingClientRect(); if (r.width && (r.right > Math.min(innerWidth, box.right) + 1 || r.left < box.left - 1)) out.push('밖 ' + e.className); if (e.tagName === 'BUTTON' && r.width) { const g = document.createRange(); g.selectNodeContents(e); if (!e.classList.contains('st-th') && new Set([...g.getClientRects()].map(x => Math.round(x.top))).size > 1) out.push('두 줄 ' + e.textContent); if (r.height < 43.5) out.push('작음 ' + e.textContent + r.height); } } return [...new Set(out)]; }, sel);

test('주문 카드 · 자동 답 한 줄 · 상품 카드 · 기계 글 없음', async () => {
  const page = await open(); await talk(page); await shot(page, '1-대화');
  const all = await text(page);
  for (const w of ['이 상품을 물어봤어요', '참여했어요 · 보낼 차례예요', '2개 · 택배로 받기', '61,000 RVN', '송장 넣기', '낼 돈 61,000 RVN을 알렸어요', '다 모였다고 알렸어요', '돈이 모자라게 왔어요', '모자란 돈', '500 RVN', '돈 확인하기', '그사이 값이 바뀌었어요', '토요일까지 받을 수 있나요? <b>']) assert.ok(all.includes(w), w + '\n' + all);
  assert.ok((await text(page, '#st-threads')).includes('아카시아꿀 1kg'), '목록에서 무슨 상품 이야기인지 보인다');
  assert.ok(!/rvshop|새 레이븐볼트에서|시험로|010-1234/.test(await text(page, '#shoptab-talk')), '기계 글·받는 곳 없음');
  assert.deepEqual(await broken(page, '#st-inbox'), []);
  await page.select('#st-item', 'f'.repeat(16)); await page.click('#st-item-send');
  await page.waitForFunction(() => document.querySelector('#st-msgs').innerText.includes('드립 커피 500g'));
  assert.ok((await text(page)).includes('12,000원')); await page.$eval('#st-msgs', e => { e.scrollTop = e.scrollHeight; }); await shot(page, '2-상품보냄');
  const sent = await page.evaluate(() => window.__args.filter(x => x[0] === 'shop_chat_send_item')); assert.deepEqual(sent, [['shop_chat_send_item', { to: A, item: 'f'.repeat(16) }]]);
  assert.deepEqual(page.errors, []); await page.close();
});
test('대화 → 주문 · 주문 → 대화', async () => {
  const page = await open(); await talk(page);
  await page.click(`[data-storder="${O1}"]`);
  await page.waitForFunction(() => document.querySelector('#shoptab-orders.on') && document.activeElement?.matches('[data-odn]'));
  assert.equal(await page.evaluate(() => document.activeElement.dataset.odn), O1); await new Promise(r => setTimeout(r, 700)); await shot(page, '3-주문');
  assert.equal(await page.$$eval('[data-odchat]', x => x.length), 2, '대화로 온 주문에만 「대화하기」');
  assert.ok(/대화 주문 기록이 깨져서/.test(await text(page, '#od-box')) && /잠긴 쪽지에 남아요/.test(await text(page, '#od-box')));
  assert.deepEqual(await broken(page, '#od-box'), []);
  await page.evaluate(() => document.activeElement.blur()); await page.click(`[data-odchat="${O1}"]`);
  await page.waitForFunction(() => document.querySelector('#shoptab-talk.on') && document.querySelector('#st-msgs .st-order')); await shot(page, '4-돌아온대화');
  await page.waitForFunction(() => !document.querySelector('#st-item-send')?.disabled);
  await page.click(`[data-storder="${O2}"]`); await page.waitForFunction(() => document.querySelector('#shoptab-orders.on'));
  assert.deepEqual(page.errors, []); await page.close();
});
test('작은 사진은 12,000자 안 · 손님 상품 화면용', async () => {
  const page = await open(); await page.evaluate(() => window.dispatchEvent(new Event('rv-group-saved')));
  await page.waitForFunction(() => window.__thumb, { timeout: 15000 });
  const t = await page.evaluate(() => window.__thumb); assert.equal(t.cid, 'QmPhotoA'); assert.match(t.data, /^data:image\/(webp|jpeg);base64,[A-Za-z0-9+/]+=*$/); assert.ok(t.data.length <= 12000, String(t.data.length));
  const size = await page.evaluate(async s => { const i = new Image(); i.src = s; await i.decode(); return [i.naturalWidth, i.naturalHeight]; }, t.data); assert.equal(size[0], size[1]); assert.ok(size[0] >= 104);
  await page.close();
});
test('어두운 화면 · 작은 창 · 영어', async () => {
  const dark = await open({ theme: 'dark', width: 1440, height: 900 }); await talk(dark); await shot(dark, '5-어두움'); assert.deepEqual(await broken(dark, '#st-inbox'), []); await dark.close();
  const small = await open({ width: 420, height: 800 }); await talk(small); await small.$eval('#st-chat', e => e.scrollIntoView()); await shot(small, '6-작은창'); assert.deepEqual(await broken(small, '#st-inbox'), []); await small.close();
  for (const lang of ['en', 'de']) { const p = await open({ lang }); await talk(p); await shot(p, '7-' + lang); const left = (await text(p)).split('\n').filter(x => /[가-힣]/.test(x) && !/꿀|토요일|금요일/.test(x)); assert.deepEqual(left, [], lang); assert.deepEqual(await broken(p, '#st-inbox'), [], lang); await p.close(); }
});
