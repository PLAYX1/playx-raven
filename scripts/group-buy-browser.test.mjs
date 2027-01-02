// 「내 가게 → 공동구매」 실제 Chrome 시험 — 앱 전체 화면을 열고 가짜 자료로 올리기·고치기·내리기·되돌리기를 눌러 본다.
// 사진: GB_SHOTS=<폴더> 를 주면 화면을 저장한다. 노드·IPFS·지갑·네트워크 접근 없음.
import nodeTest, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { inflateSync, deflateSync } from 'node:zlib';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

void inflateSync;
const root = resolve(import.meta.dirname, '..'), shots = process.env.GB_SHOTS;
const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const num = s => Number(s.replace(/-/g, ''));
// 시험용 사진: GB_PHOTOS 폴더가 있으면 그 사진, 없으면 한 색 PNG.
function png(rgb) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const h = Buffer.alloc(4); h.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]), e = Buffer.alloc(4); e.writeUInt32BE(crc(td)); return Buffer.concat([h, td, e]); };
  const w = 40, h = 30, ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: w }, () => Buffer.from(rgb)))])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const photo = name => { try { return readFileSync(join(process.env.GB_PHOTOS || '/none', `${name}.jpg`)); } catch { return png({ A: [240, 150, 60], B: [190, 60, 60], C: [120, 80, 50] }[name.at(-1)] || [90, 110, 190]); } };

let work, dist, server, origin, browsers = 0;
// 시험마다 크롬을 따로 연다 — 한 크롬의 뒤쪽 탭은 멈춰 있어 같이 돌릴 수 없다.
const opened = [], launch = async () => { const b = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: join(work, 'profile' + ++browsers), args: ['--no-sandbox', '--disable-gpu'] }); opened.push(b); return b; };
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-gb-ui-')); if (shots) mkdirSync(shots, { recursive: true });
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
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await Promise.all(opened.map(b => b.close().catch(() => {}))); server?.closeAllConnections(); server?.close(); if (work) rmSync(work, { recursive: true, force: true }); });

const FULL = () => ({
  menu: [
    { name: '해바라기 한 다발', price: 25000, image: 'QmPhotoA', images: ['QmPhotoB'], desc: '아침에 꺾은 해바라기 열 송이예요. 물에 바로 꽂아 주세요.', info: { ship: '가격에 포함' }, stock: 40, group: { pickup: day(9), deadline: day(6), min: 10 }, gb_only: true, kind: 'stock' },
    { name: '선인장 화분 <b>', price: 3200, currency: 'RVN', image: 'QmPhotoC', stock: 12, group: { pickup: day(4), deadline: day(1), min: 1 }, kind: 'stock' },
    { name: '말린 꽃차', price: 18000, stock: 30, group: { pickup: day(2), deadline: day(-1), min: 8 }, gb_only: true, kind: 'stock' },
    { name: '꼬마 다육이', price: 6000, stock: 5, group: { pickup: day(5), deadline: day(3), min: 1 }, gb_only: true, kind: 'stock' },
    { name: '아메리카노', price: 4500 }, { name: '카페라떼', price: 5000 },
  ],
  paid: { '해바라기 한 다발': [['RaAAA11122233', 4], ['RbBBB44455566', 3]], '선인장 화분 <b>': [['RcCCC', 11]], '꼬마 다육이': [['RdEEE', 5]], '말린 꽃차': [['RdDDD77788899', 2]] },
  wait: { '선인장 화분 <b>': [{ id: 1, qty: 1, name: '김하늘', contact: '010-0000-0000', state: 'offered', until: Math.floor(Date.now() / 1000) + 86_400 }] },
});
async function open({ width = 1112, height = 768, theme = 'light', db = FULL(), fail = false } = {}) {
  const browser = await launch(), page = await browser.newPage(); page.__errors = []; page.close = () => browser.close();
  page.on('pageerror', e => page.__errors.push(e.message));
  await page.setViewport({ width, height });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', r => {
    const u = new URL(r.url()), m = u.pathname.match(/^\/ipfs\/(\w+)/);
    if (m && u.port === '8790') { const body = photo(m[1]); return r.respond({ status: 200, contentType: body[0] === 255 ? 'image/jpeg' : 'image/png', body }); }
    return (u.origin === origin && r.method() === 'GET') ? r.continue() : r.abort();
  });
  await page.evaluateOnNewDocument(installFixture, { theme, sales: true, seller: true });
  await page.evaluateOnNewDocument((db, fail, today) => {
    window.__db = db; window.__fail = fail; window.__saved = []; let n = 0;
    const base = window.__TAURI_INTERNALS__.invoke, ymd = s => Number(s.replace(/-/g, ''));
    const mine = async (c, a) => {
      // 진짜 컴퓨터 쪽 규칙(stock.rs merge_seen · groupbuy.rs guard_menu·item_view)과 같게 흉내 낸다.
      const live = name => (db.paid[name] || []).filter(x => !x[2]).reduce((n, x) => n + x[1], 0);
      if (c === 'shop_load') return { name: '동네 가게', currency: 'KRW', hours: [], delivery: true, pickup: true, menu: structuredClone(db.menu) };
      if (c === 'shop_save') {
        if (window.__fail) throw '저장하지 못했어요';
        const inc = structuredClone(a.shop.menu);
        for (const it of inc) { const seen = it.stock_seen; delete it.stock_seen; const now = db.menu.find(x => x.name === it.name)?.stock; if (seen !== undefined && seen === it.stock && typeof now === 'number') it.stock = now; }
        for (const it of db.menu.filter(x => x.group)) {
          const n = live(it.name), next = inc.find(x => x.name === it.name && x.group), done = today > ymd(it.group.deadline) && n >= it.group.min;
          if (!next && n && !done) throw '결제한 분이 있어서 이름을 바꾸거나 내릴 수 없어요.';
          if (next && n && (next.stock < n || next.group.min > it.group.min)) throw '막힘';
          if (!next) delete db.paid[it.name];
        }
        db.menu = inc; window.__saved.push(structuredClone(inc)); return null;
      }
      if (c === 'publish_shop') { if (window.__pubFail) throw 'off'; return null; }
      if (c === 'talk_ravi_reply') { window.__asked = a; return window.__reply; }
      if (c === 'map_load') return { registered: false, free_link: 'https://ravenvault.ex.erci.se/s/shop-abcd1234' };
      if (c === 'gb_overview') return { window_h: 24, problems: [], carriers: [], items: db.menu.filter(m => m.group).map(m => {
        const p = (db.paid[m.name] || []), paid = live(m.name), closed = today > ymd(m.group.deadline), left = Math.max(0, m.stock - paid), state = closed ? (paid < m.group.min ? 'short' : 'done') : left ? 'open' : 'full';
        return { item: m.name, pickup: ymd(m.group.pickup), deadline: ymd(m.group.deadline), min: m.group.min, paid_qty: paid, left, state, waiting: db.wait[m.name] || [], locked: paid > 0 && state !== 'done', all_back: !paid && !!p.length,
          refund_due: state === 'short' ? p.filter(x => !x[2]).map(x => ({ order: x[0], qty: x[1], rvn: Math.round(x[1] * 18000 / 0.66) })) : [], orders: p.map(x => ({ order: x[0], qty: x[1], ship: null, refunded: !!x[2] })) }; }) };
      if (c === 'rvn_rate') return { rate: a.currency === 'KRW' ? 0.66 : 0.00046 };
      if (c === 'ipfs_add_file' && window.__slow) await new Promise(r => setTimeout(r, window.__slow));
      if (c === 'ipfs_add_file') return { cid: `QmPhoto${'ABC'[n++ % 3]}`, size: 1 };
      if (c === 'build_menu') return {}; if (c === 'ipfs_add_bundle') return { cid: 'QmMenu' }; if (c === 'unsellable') return [];
      return base(c, a);
    };
    window.__TAURI_INTERNALS__.invoke = mine; window.__TAURI__.core.invoke = mine;
  }, db, fail, num(day(0)));
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on') && !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 20000 });
  await page.evaluate(() => { document.querySelector('nav a[data-page="shop"]').click(); });
  await page.waitForFunction(() => document.querySelector('#page-shop.on'));
  await page.evaluate(() => document.querySelector('[data-shoptab="group"]').click());
  await page.waitForFunction(() => document.querySelector('#gb-box .gb-head'));
  return page;
}
/** 겹치거나 카드·창 밖으로 나간 칸이 있나 — 12-30 대표가 본 고장 그대로. */
const broken = page => page.evaluate(() => {
  const out = [], vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const all = [...document.querySelectorAll('#gb-box *')].filter(vis);
  for (const e of all) { const r = e.getBoundingClientRect(), b = document.querySelector('#gb-box').getBoundingClientRect(); if (!e.closest('.gb-ppic') && (r.right > Math.min(innerWidth, b.right) + 1 || r.left < b.left - 1)) out.push('밖: ' + e.className + e.tagName); }
  const ctl = all.filter(e => /^(INPUT|SELECT|BUTTON|TEXTAREA)$/.test(e.tagName) && !e.closest('.gb-ph') && !e.closest('.gb-save'));
  ctl.forEach((a, i) => ctl.slice(i + 1).forEach(b => { const p = a.getBoundingClientRect(), q = b.getBoundingClientRect(); if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1) out.push(`겹침: ${a.id || a.textContent} / ${b.id || b.textContent}`); }));
  for (const e of all.filter(x => x.tagName === 'BUTTON' && !x.querySelector('svg') && x.textContent.trim())) { const g = document.createRange(); g.selectNodeContents(e); if (new Set([...g.getClientRects()].map(x => Math.round(x.top))).size > 1) out.push('두 줄 단추: ' + e.textContent); }
  for (const e of ctl.filter(x => x.tagName === 'BUTTON' && !x.closest('.gb-photos'))) if (e.getBoundingClientRect().height > 56) out.push('너무 두꺼운 단추: ' + e.textContent);
  // 읽기·누르기 기준(12-30 대표 「노인과 젊은 사람들 다 쓸수 있는 디자인인가?」): 글자 16px·대비 7 이상, 누르는 자리 44px 이상.
  const rgb = c => { const m = (c.match(/[\d.]+/g) || [0, 0, 0, 0]).map(Number); return [m[0], m[1], m[2], m[3] ?? 1]; };
  const lum = c => { const f = c.slice(0, 3).map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * f[0] + .7152 * f[1] + .0722 * f[2]; };
  const mix = (a, b) => [0, 1, 2].map(k => a[k] * a[3] + b[k] * (1 - a[3])).concat(1);
  const bg = e => { const st = []; for (let n = e; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c[3]) { st.push(c); if (c[3] === 1) break; } } return st.reverse().reduce((o, c) => mix(c, o), [255, 255, 255, 1]); };
  for (const e of all) {
    const t = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.data.trim()).join('') || (/^(INPUT|TEXTAREA)$/.test(e.tagName) ? e.value : ''); if (!t || e.disabled) continue;
    const cs = getComputedStyle(e), b = bg(e), [hi, lo] = [lum(mix(rgb(cs.color), b)), lum(b)].sort((x, y) => y - x), k = (hi + .05) / (lo + .05), px = parseFloat(cs.fontSize);
    if (px < 16) out.push(`작은 글자 ${px}px: ${t.slice(0, 16)}`); if (k < 7) out.push(`흐린 글자 ${k.toFixed(1)}: ${t.slice(0, 16)} (${e.className || e.tagName})`);
  }
  for (const e of ctl.filter(x => x.type !== 'file')) { const r = e.getBoundingClientRect(); if (r.height < 44) out.push(`작은 단추 ${Math.round(r.height)}px: ${(e.textContent || e.id).slice(0, 14)}`); }
  return [...new Set(out)];
});
const shot = async (page, name) => { if (!shots) return; await page.evaluate(() => document.activeElement?.blur()); await new Promise(r => setTimeout(r, 150)); await page.screenshot({ path: join(shots, `${name}.png`) }); const v = page.viewport(), tall = await page.$eval('#gb-box', e => Math.ceil(e.getBoundingClientRect().height) + 420); await page.setViewport({ ...v, height: tall }); await new Promise(r => setTimeout(r, 150)); await (await page.$('#gb-box')).screenshot({ path: join(shots, `${name}-full.png`) }); await page.setViewport(v); };
const put = async (page, sel, v) => { await page.$eval(sel, (e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, v); };
const click = (page, sel) => page.$eval(sel, e => e.click());

const G = (name, o = {}) => ({ name, price: 1000, stock: 10, kind: 'stock', gb_only: true, info: { ship: '가격에 포함' }, group: { pickup: day(9), deadline: day(6), min: 5 }, ...o });
const one = (o = {}, paid = [], wait = []) => ({ menu: [G('귤', o)], paid: { 귤: paid }, wait: { 귤: wait } });
const none = () => ({ menu: [], paid: {}, wait: {} });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const save = page => click(page, '.gb-save button[type=submit]');
const errs = page => page.$$eval('[data-gberr]', x => x.map(e => e.textContent).filter(Boolean).join('|'));
const say = page => page.$eval('[data-gbsay]', e => e.textContent);
const said = (page, re) => page.waitForFunction(s => new RegExp(s).test(document.querySelector('[data-gbsay]')?.textContent || ''), { timeout: 8000 }, re.source);
const edit = async (page, name) => { await page.evaluate(n => [...document.querySelectorAll('[data-gbedit]')].find(e => e.dataset.gbedit === n).click(), name); await page.waitForSelector('.gb-form'); };
const fresh = async page => { await click(page, '[data-gbnew]'); await page.waitForSelector('.gb-form'); };
const asked = async (page, yes = true) => { await page.waitForFunction(() => document.querySelector('#askwrap.on')); const q = await page.$eval('#ask-title', e => e.textContent); await click(page, yes ? '#ask-yes' : '#ask-no'); return q; };
const last = (page, n) => page.evaluate(n => window.__saved.at(-1)?.find(x => x.name === n), n);
const fill = async (page, name = '귤') => { await put(page, '#gb-name', name); await put(page, '#gb-price', '1000'); await put(page, '#gb-max', '5'); await put(page, '#gb-ship', '가격에 포함'); };
let picks = 0;
const pick = async (page, n = 1) => {
  const fs = Array.from({ length: n }, (_, i) => { const f = join(work, `p${picks++}.png`); writeFileSync(f, png([10 * i, 90, 60])); return f; });
  const [c] = await Promise.all([page.waitForFileChooser(), click(page, '[data-gbphoto]')]); await c.accept(fs);
};

describe('공동구매 화면', { concurrency: 4 }, () => {
const test = (name, f) => nodeTest(name, { timeout: 60000 }, f);
for (const [w, h, theme] of [[1112, 768, 'light'], [1440, 900, 'dark'], [400, 800, 'light']]) {
  test(`목록·올리기 ${w} ${theme}: 넘침·겹침 없음`, async () => {
    let page = await open({ width: w, height: h, theme });
    const text = await page.$eval('#gb-box', e => e.innerText);
    for (const s of ['3개 더 모이면 진행해요', '목표 10개 가운데 7개 결제', '다 팔렸어요', '환불 필요', '돌려줄 돈', '김하늘', '까지 결제하라고', '결제한 주문 2건', '장터에는 아직 안 보여요']) assert.ok(text.includes(s), s);
    assert.equal(await page.$$eval('#gb-box h3 b', x => x.length), 0, '남이 쓴 글이 태그가 되지 않는다');
    assert.equal(await page.$$eval('[data-gbshare]', x => x.length), 3, '마감한 상품은 알리기 단추가 없다');
    assert.deepEqual(await broken(page), []); await shot(page, `list-${w}-${theme}`);
    await edit(page, '해바라기 한 다발');
    assert.equal(await page.$eval('#gb-name', e => e.disabled), true, '결제한 분이 있으면 이름 잠금');
    assert.equal(await page.$('[data-gbremove]'), null, '내리기 단추도 없다');
    assert.deepEqual(await broken(page), []); await shot(page, `edit-${w}-${theme}`); assert.deepEqual(page.__errors, []); await page.close();
    page = await open({ width: w, height: h, theme, db: { menu: [{ name: '아메리카노', price: 4500 }], paid: {}, wait: {} } });
    assert.ok((await page.$eval('#gb-box', e => e.innerText)).includes('첫 상품을 올려 보세요')); assert.deepEqual(await broken(page), []); await shot(page, `empty-${w}-${theme}`);
    await fresh(page); assert.deepEqual(await broken(page), []); await shot(page, `new-${w}-${theme}`);
    assert.ok(await page.$eval('.gb-save button[type=submit]', e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), '올리기 단추가 첫 화면에 보인다');
    assert.deepEqual(page.__errors, []); await page.close();
  });
}
test('새 상품: 빠진 칸을 하나씩 말하고, 다 적으면 그대로 저장된다', async () => {
  const page = await open({ db: { menu: [{ name: '아메리카노', price: 4500 }], paid: {}, wait: {} } }); await fresh(page);
  const go = async () => { await save(page); await sleep(80); return errs(page); };
  assert.equal(await go(), '상품 이름을 적어 주세요.'); await put(page, '#gb-name', '아메리카노'); assert.match(await go(), /같은 이름/);
  await put(page, '#gb-name', '해바라기 한 다발'); assert.equal(await go(), '가격을 적어 주세요.');
  await put(page, '#gb-price', '25,000'); assert.equal(await page.$eval('#gb-price', e => e.value), '25000');
  await page.waitForFunction(() => /RVN이에요/.test(document.querySelector('[data-gbrate]').textContent));
  assert.match(await go(), /모두 몇 개/); await put(page, '#gb-max', '5'); await put(page, '#gb-min', '10');
  assert.match(await page.$eval('[data-gbhint=min]', e => e.textContent), /10개 이상/); assert.match(await go(), /파는 수보다/);
  await put(page, '#gb-max', '40'); assert.equal(await errs(page), '', '고치면 안내가 사라진다');
  for (const n of [1, 2]) { await pick(page); await page.waitForFunction(n => document.querySelectorAll('.gb-phimg').length === n, {}, n); }
  await click(page, '[data-gbday="deadline"]'); assert.equal(await page.$eval('#gb-deadline', e => e.value), day(3)); assert.equal(await page.$eval('#gb-pickup', e => e.value), day(6), '받는 날이 따라간다');
  assert.match(await go(), /택배비를 적어 주세요/); await put(page, '#gb-ship', '가격에 포함'); assert.equal(await errs(page), '', '택배비를 적으면 안내가 사라진다');
  await put(page, '[data-gbinfo=origin]', '제주 서귀포'); await put(page, '[data-gbinfo=expiry]', '받은 날부터 5일'); await put(page, '[data-gbinfo=amount]', '열 송이');
  const desc = '아침에 꺾은 해바라기 열 송이예요. 물에 바로 꽂아 주세요.'; await put(page, '#gb-desc', desc);
  assert.match(await page.$eval('.gb-phone', e => e.innerText), /원산지\s*제주 서귀포/); assert.deepEqual(await broken(page), []); await shot(page, 'filled-1112-light');
  await save(page); await page.waitForSelector('.gb-card'); const m = await last(page, '해바라기 한 다발');
  assert.deepEqual({ price: m.price, cur: m.currency, image: m.image, images: m.images, stock: m.stock, group: m.group, desc: m.desc, info: m.info, gb: m.gb_only },
    { price: 25000, cur: 'KRW', image: 'QmPhotoA', images: ['QmPhotoB'], stock: 40, group: { pickup: day(6), deadline: day(3), min: 10 }, desc, info: { origin: '제주 서귀포', amount: '열 송이', expiry: '받은 날부터 5일', ship: '가격에 포함' }, gb: true });
  await shot(page, 'after-1112-light'); assert.deepEqual(page.__errors, []); await page.close();
});
test('저장 실패면 되돌리고 적은 것은 남긴다 · 결제한 수량보다 못 줄인다', async () => {
  const page = await open(); await page.evaluate(() => { window.__fail = true; }); await fresh(page); await fill(page, '새것');
  await save(page); await said(page, /저장하지 못했어요/); assert.equal(await page.$eval('#gb-name', e => e.value), '새것');
  await page.evaluate(() => { window.__fail = false; }); await click(page, '[data-gbback]'); await page.waitForSelector('.gb-card'); assert.equal(await page.$$eval('.gb-card', x => x.length), 4);
  await edit(page, '해바라기 한 다발'); await put(page, '#gb-max', '5'); await put(page, '#gb-min', '5'); await save(page); await sleep(100); assert.match(await errs(page), /이미 결제한/);
  await put(page, '#gb-max', '40'); await put(page, '#gb-min', '20'); await save(page); await sleep(100); assert.match(await errs(page), /늘릴 수 없어요/); await page.close();
});
test('목록을 연 뒤 결제가 들어와도 이름·내리기가 잠긴다', async () => {
  const pay = page => page.evaluate(() => { window.__db.paid['귤'] = [['Rnew', 4]]; });
  let page = await open({ db: one() }); await pay(page); await edit(page, '귤');
  assert.equal(await page.$eval('#gb-name', e => e.disabled), true); assert.equal(await page.$('[data-gbremove]'), null); await page.close();
  page = await open({ db: one() }); await edit(page, '귤'); await pay(page); // 고치는 사이에
  await put(page, '#gb-name', '제주 귤'); await save(page); await said(page, /이름은 바꿀 수 없어요/);
  assert.equal(await page.$eval('#gb-name', e => e.value), '귤'); assert.equal(await page.evaluate(() => window.__saved.length), 0); await page.close();
  page = await open({ db: one() }); await edit(page, '귤'); await pay(page); await click(page, '[data-gbremove]'); await said(page, /내릴 수 없어요/); await page.close();
});
test('결제 뒤 약속을 바꾸면 먼저 묻고, 아니오면 그대로 둔다', async () => {
  const page = await open({ db: one({ group: { pickup: day(2), deadline: day(-1), min: 5 } }, [['Rx', 2]]) }); assert.equal(await page.$$eval('[data-gbr]', x => x.length), 1);
  await edit(page, '귤'); await put(page, '#gb-min', '2'); await save(page); assert.match(await asked(page, false), /돌려줄 돈 1건이 목록에서 사라지고/);
  await sleep(100); assert.equal(await page.evaluate(() => window.__saved.length), 0);
  await save(page); await asked(page, true); await page.waitForSelector('.gb-card'); assert.equal((await last(page, '귤')).group.min, 2); assert.equal(await page.$$eval('[data-gbr]', x => x.length), 0); await page.close();
});
test('사진을 올리는 동안에도 적던 글·커서가 남는다', async () => {
  const page = await open({ db: none() }); await page.evaluate(() => { window.__slow = 500; }); await fresh(page); await pick(page, 2); await page.focus('#gb-name');
  for (const ch of 'abcdefghijklmnop') { await page.keyboard.type(ch); await sleep(90); }
  assert.equal(await page.$eval('#gb-name', e => e.value), 'abcdefghijklmnop'); assert.equal(await page.evaluate(() => document.activeElement.id), 'gb-name'); await page.close();
});
test('올리던 사진이 다른 상품과 섞이지 않고, 다 올라가야 저장된다', async () => {
  const page = await open({ db: none() }); await page.evaluate(() => { window.__slow = 900; }); await fresh(page); await pick(page);
  await click(page, '[data-gbback]'); await sleep(100); await fresh(page); await sleep(1500);
  assert.deepEqual([await page.$eval('.gb-save button', e => e.disabled), (await page.$$('.gb-wait')).length, (await page.$$('.gb-phimg')).length], [false, 0, 0]);
  await fill(page); await pick(page); await sleep(300); await page.evaluate(() => { window.__slow = 4000; }); await pick(page); await page.waitForFunction(() => document.querySelectorAll('.gb-phimg').length === 1);
  assert.equal(await page.$eval('.gb-save button', e => e.disabled), true, '둘째 장이 올라가는 중이면 아직 못 누른다');
  await page.waitForFunction(() => !document.querySelector('.gb-save button').disabled); await save(page); await page.waitForSelector('.gb-card');
  const m = await last(page, '귤'); assert.ok(m.image && m.images?.length === 1); await page.close();
});
test('날짜를 키보드로 쳐도 지워지지 않는다', async () => {
  const page = await open({ db: none() }); await fresh(page); const want = day(20), [y, m, dd] = want.split('-'); await page.focus('#gb-deadline');
  const order = await page.evaluate(() => new Intl.DateTimeFormat(navigator.language).formatToParts(new Date()).filter(p => /year|month|day/.test(p.type)).map(p => p.type));
  for (const ch of order.flatMap(k => k === 'year' ? [...y, 'ArrowRight'] : [...(k === 'month' ? m : dd)])) { await page.keyboard.press(ch); await sleep(40); }
  assert.equal(await page.$eval('#gb-deadline', e => e.value), want); assert.ok(await page.$eval('#gb-pickup', e => e.value) >= want); await page.close();
});
for (const [label, n] of [['끝 빈칸', '귤 '], ['긴 이름', '가'.repeat(70)]]) test(`안 고친 이름은 글자 하나도 안 바뀐다: ${label}`, async () => {
  const page = await open({ db: { menu: [G(n)], paid: { [n]: [['Rx', 2]] }, wait: {} } }); await edit(page, n); await put(page, '#gb-desc', 'hi'); await save(page); await page.waitForSelector('.gb-card');
  assert.equal(await page.evaluate(() => window.__db.menu[0].name), n); assert.ok((await page.$eval('.gb-line', e => e.innerText)).includes('2개 결제')); await page.close();
});
for (const [paid, word] of [[[['Rx', 2, true]], '모두 돌려줬어요'], [[['Rx', 6]], '마감 · 진행해요']]) test(`끝난 상품은 내릴 수 있다: ${word}`, async () => {
  const page = await open({ db: one({ group: { pickup: day(-1), deadline: day(-3), min: 5 } }, paid) }); assert.ok((await page.$eval('.gb-card', e => e.innerText)).includes(word), word);
  await edit(page, '귤'); await click(page, '[data-gbremove]'); await asked(page); await page.waitForSelector('.gb-empty'); await page.close();
});
test('메뉴판 상품: 지금 개수를 읽고, 내리면 원래 가격·개수로 돌아간다', async () => {
  const page = await open({ db: { menu: [{ name: '케이크', price: 5000, stock: 10, kind: 'stock' }], paid: {}, wait: {} } }); await page.evaluate(() => { window.__db.menu[0].stock = 3; }); // 그 사이 7개 팔림
  await fresh(page); await page.select('[data-gbpick]', '케이크'); await page.waitForFunction(() => document.querySelector('#gb-max')?.value === '3');
  await put(page, '#gb-price', '3000'); await put(page, '#gb-max', '10'); await put(page, '#gb-ship', '가격에 포함'); await save(page); await page.waitForSelector('.gb-card'); assert.equal((await last(page, '케이크')).stock, 10, '판매자가 적은 수가 이긴다');
  await edit(page, '케이크'); await click(page, '[data-gbremove]'); assert.match(await asked(page), /원래 가격으로/); await page.waitForSelector('.gb-empty');
  const m = await last(page, '케이크'); assert.deepEqual([m.price, m.stock, m.group], [5000, 3, undefined]); await page.close();
});
test('개수를 안 세던 메뉴도 내리면 다시 안 센다', async () => {
  const page = await open({ db: { menu: [{ name: '라떼', price: 5000 }], paid: {}, wait: {} } }); await fresh(page); await page.select('[data-gbpick]', '라떼'); await page.waitForFunction(() => document.querySelector('#gb-name')?.value === '라떼');
  await put(page, '#gb-price', '3000'); await put(page, '#gb-max', '9'); await put(page, '#gb-ship', '가격에 포함'); await save(page); await page.waitForSelector('.gb-card'); await edit(page, '라떼'); await click(page, '[data-gbremove]'); await asked(page); await page.waitForSelector('.gb-empty');
  const l = await last(page, '라떼'); assert.deepEqual([l.price, l.stock ?? null, l.kind], [5000, null, undefined]); await page.close();
});
test('손님 화면에 못 올렸으면 올렸다고 하지 않는다', async () => {
  const page = await open({ db: none() }); await page.evaluate(() => { window.__pubFail = true; }); await fresh(page); await fill(page); await save(page); await page.waitForSelector('.gb-card');
  assert.ok((await page.$eval('#gb-box', e => e.innerText)).includes('손님 화면에는 아직 못 올렸어요')); assert.equal(await say(page), ''); assert.ok(await page.$('[data-gbpush]')); await shot(page, 'unsent-1112-light'); await page.close();
});
test('라비가 설명을 쓴다: 적은 사실만 보내고, 글은 되돌릴 수 있고, 실패하면 그대로 둔다', async () => {
  const page = await open({ db: none() }); await fresh(page); await click(page, '[data-gbwrite]'); await sleep(50); assert.match(await errs(page), /이름을 먼저/);
  await put(page, '#gb-name', '제주 귤 5kg'); await put(page, '#gb-price', '25000'); await put(page, '[data-gbinfo=origin]', '제주 서귀포'); await put(page, '#gb-desc', '새콤해요');
  await page.evaluate(() => { window.__reply = '```json\n{"text":"제주 서귀포에서 온 귤이에요. https://x.y 새콤해요."}\n```'; }); await click(page, '[data-gbwrite]');
  await page.waitForFunction(() => document.querySelector('#gb-desc').value.startsWith('제주 서귀포')); assert.ok(!(await page.$eval('#gb-desc', e => e.value)).includes('http')); await shot(page, 'ravi-1112-light');
  const sent = await page.evaluate(() => window.__asked.input); assert.equal(sent, '상품 이름: 제주 귤 5kg\n원산지: 제주 서귀포\n상품 설명: 새콤해요');
  await click(page, '[data-gbundo]'); assert.equal(await page.$eval('#gb-desc', e => e.value), '새콤해요');
  await page.evaluate(() => { window.__reply = '{"x":1}'; }); await click(page, '[data-gbwrite]'); await page.waitForFunction(() => /못 썼어요/.test(document.querySelector('[data-gbwrote]').textContent)); assert.equal(await page.$eval('#gb-desc', e => e.value), '새콤해요'); await page.close();
});
test('메뉴판 탭에서는 공동구매 상품을 못 고치고 공동구매로 간다', async () => {
  const page = await open({ db: { menu: [G('귤'), { name: '라떼', price: 5000 }], paid: {}, wait: {} } }); await click(page, '[data-shoptab="menu"]'); await page.waitForSelector('[data-mngroup]');
  assert.deepEqual(await page.$$eval('[data-mn="name"]', x => x.map(e => e.value)), ['라떼']); await click(page, '[data-mngo]'); await page.waitForFunction(() => document.querySelector('#gb-box')?.offsetHeight > 0); await page.close();
});
});
