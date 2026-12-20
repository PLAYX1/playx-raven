// 게임 안에서 사기(rv-app-item v1) 실제 Chrome 시험 — 운영 빌드 · 가짜 노드 · 일회용 키로 서명한 문서만. 네트워크·실제 결제 없음.
// 시험 게임은 「붙여 넣는 코드」(GAME_SNIPPET)를 글자 그대로 돌린다. 사진은 RV_ITEMS_SHOTS 폴더에.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..');
const built = await build({ entryPoints: [join(root, 'scripts/fixtures/arcade-entry.ts')], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const A = mod.exports;
const key = A.secp256k1.utils.randomPrivateKey(), seller = A.addressOfPublicKey(A.secp256k1.getPublicKey(key, true));
const cidOf = n => 'Qm' + String(n).padStart(44, '1').replace(/0/g, 'A');
const table = A.encodeArcadeItems([{ id: 'gold-sword', priceSats: '150000000', title: '황금 칼' }, { id: 'level-2', priceSats: '50000000', title: 'Level 2' }]);
const b64 = b => Buffer.from(b).toString('base64');
const docOf = (id, title, priceSats, over = {}, items = true) => A.signArcadeProductForTest({
  format: 'rv-arcade-product', v: 1, kind: 'arcade-game', id, version: 1, title, description: '별을 모으며 달리는 게임이에요.',
  priceSats, seller, payTo: seller, feeBps: 100, entry: 'index.html', cid: cidOf(9),
  files: [{ path: 'index.html', sha256: A.sha256Hex(A.utf8('h')), size: 1 }, { path: 'cover.png', sha256: A.sha256Hex(A.utf8('c')), size: 1 }, ...(items ? [{ path: 'rv-items.json', sha256: A.sha256Hex(table), size: table.length }, { path: 'rv-items/gold-sword.png', sha256: A.sha256Hex(A.utf8('s')), size: 1 }] : [])].sort((a, b) => (a.path < b.path ? -1 : 1)),
  x: { arcade: { mode: 'solo', network: 'none', minutes: 3, genre: 'action', ...(priceSats !== '0' ? { firstFree: true } : {}) } }, ...over,
}, key);
const G = {
  free: docOf('star-run', 'Star Run', '0', { assetName: 'RVLT/TESTARCADE#STAR_RUN' }),
  paid: docOf('moon-dash', 'Moon Dash', '100000000', { assetName: 'RVLT/TESTARCADE#MOON' }),
  plain: docOf('tap-tap', 'Tap Tap', '0', { assetName: 'RVLT/TESTARCADE#TAP' }, false),
};
const SOURCES = {
  assets: [{ name: 'RVLT/TESTARCADE#STAR_RUN', ipfsHash: cidOf(1) }, { name: 'RVLT/TESTARCADE#MOON', ipfsHash: cidOf(2) }, { name: 'RVLT/TESTARCADE#TAP', ipfsHash: cidOf(3) }],
  docs: { [cidOf(1)]: b64(A.encodeArcadeProduct(G.free)), [cidOf(2)]: b64(A.encodeArcadeProduct(G.paid)), [cidOf(3)]: b64(A.encodeArcadeProduct(G.plain)) },
};
const ITEMS = { 'gold-sword': { title: '황금 칼', price: 150000000 }, 'level-2': { title: 'Level 2', price: 50000000 } };
const bill = d => ({ key: `${seller}/${d.id}`, title: d.title, price: Number(d.priceSats), items: ITEMS });
const PAYONLY = docOf('pay-only', 'Pay Only', '100000000', { assetName: 'RVLT/TESTARCADE#PAY', x: { arcade: { mode: 'solo', network: 'none', minutes: 3 } } }, false);
const BILLS = { [cidOf(1)]: bill(G.free), [cidOf(2)]: bill(G.paid), [cidOf(3)]: bill(G.plain), [cidOf(4)]: bill(PAYONLY) };
const OPEN_KEY = A.schnorr.utils.randomPrivateKey(), openDoc = docOf('open-game', 'Open Game', '0'), OPEN_CID = 'Qm' + '5'.repeat(44);
const OPEN = {
  assets: [], docs: {},
  open: {
    events: [A.signArcadeListingForTest({ seller, id: 'open-game', version: 1, docCid: OPEN_CID, docHash: A.arcadeDocHash(openDoc), at: Math.floor(Date.now() / 1000) - 60, state: 'open' }, key, OPEN_KEY)],
    docs: { [OPEN_CID]: b64(A.encodeArcadeProduct(openDoc)) }, hidden: { format: 'rv-arcade-hidden', v: 1, games: [], sellers: [], docs: [] },
  },
};

// 시험 그림(글자·상표 없음): 별 길을 달리는 표지 · 칼
const ART = {
  'cover.png': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#241a57"/><stop offset="1" stop-color="#e0694a"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/><g fill="#fff">${Array.from({ length: 26 }, (_, i) => `<circle cx="${(i * 73) % 320}" cy="${(i * 37) % 100}" r="${1 + i % 3 * .6}"/>`).join('')}</g><circle cx="246" cy="62" r="26" fill="#ffd27a"/><path d="M0 138q80-26 160 0t160 0v42H0z" fill="#1a1340"/><path d="M96 128l22-38 22 38z" fill="#7ee0d0"/><circle cx="118" cy="84" r="11" fill="#ffe9c9"/><path d="M60 118h30M48 106h28" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".6"/></svg>`,
  'rv-items/gold-sword.png': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#2b2350"/><path d="M66 16l14 0 0 14-34 34-14-14z" fill="#ffd257"/><path d="M26 46l24 24-7 7-24-24z" fill="#c98a1b"/><path d="M29 60l7 7-14 14-7-7z" fill="#8a5a2c"/></svg>`,
};
const GAME = `<!doctype html><meta charset="utf-8"><body style="margin:0;display:grid;place-items:center;height:100vh;font:20px system-ui;background:#223;color:#fff">
<div><p id="s">STAR RUN</p><p id="own">-</p><button id="buy">sword</button></div><script>${A.GAME_SNIPPET}
var log=window.log=[];addEventListener('message',function(e){log.push(e.data);});
function show(m){document.getElementById('own').textContent=m.owned?'OWNED':'NOT '+(m.reason||'');}
rvItem('owns','gold-sword').then(show);
document.getElementById('buy').onclick=function(){rvItem('buy','gold-sword').then(show);};
</script></body>`;

let work, dist, browser, server, origin, shotDir;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-items-ui-'));
  shotDir = process.env.RV_ITEMS_SHOTS || join(work, 'shots'); mkdirSync(shotDir, { recursive: true });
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
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: join(work, 'profile'), args: ['--no-sandbox', '--disable-gpu'] });
});
after(async () => { await browser?.close(); server?.close(); if (work) rmSync(work, { recursive: true, force: true }); });

const HTML_OK = '<!doctype html><canvas></canvas><script src="js/game.js"></script>';
const FILES = [{ path: 'index.html', sha256: A.sha256Hex(A.utf8('i')), size: 812 }, { path: 'js/game.js', sha256: A.sha256Hex(A.utf8('g')), size: 20480 }];
async function open({ quote = null, ackFails = 0,  width = 1440, theme = 'light', sources = SOURCES, swapTable = null, fail = null, unsure = [], hang = false, lang = 'ko', itemsText = null, firstUsed = [] } = {}) {
  const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
  page.on('pageerror', e => { page.__errors = [...(page.__errors ?? []), e.message]; });
  await page.setViewport({ width, height: 900 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', r => {
    const art = r.url().startsWith(A.ARCADE_LINK_BASE) && Object.keys(ART).find(k => r.url().endsWith('/' + k));
    if (art) return r.respond({ status: 200, contentType: 'image/svg+xml', body: ART[art] });
    if (r.url().startsWith(A.ARCADE_LINK_BASE)) return r.respond({ status: 200, contentType: 'text/html', body: GAME });
    if (r.url().startsWith(origin) && r.method() === 'GET') return r.continue();
    return r.abort();
  });
  await page.evaluateOnNewDocument(installFixture, { theme, sales: true, seller: true });
  await page.exposeFunction('__sha', t => A.sha256Hex(A.utf8(t)));
  await page.exposeFunction('__signTest', m => A.signMessageWithKeyForTest(m, key));
  await page.evaluateOnNewDocument(o => {
    const inner = window.__TAURI_INTERNALS__?.invoke; if (!inner) return;
    if (o.lang !== 'ko') localStorage.setItem('playx-raven-lang', o.lang);
    if (o.firstUsed.length) localStorage.setItem('rv-arcade-first-play-v1', JSON.stringify(o.firstUsed));
    const calls = window.__calls = [], owned = window.__owned = new Set(); window.__tickets = {}; window.__quotes = {};
    let files = o.files, items = o.itemsText;
    const scan = () => ({ folder: 'star-run', files, skipped: [], badNames: [], htmlTexts: { 'index.html': o.html }, itemsText: items });
    const setItems = async text => {
      items = text || null; files = files.filter(f => f.path !== 'rv-items.json');
      if (text) files = [...files, { path: 'rv-items.json', sha256: await window.__sha(text), size: new TextEncoder().encode(text).length }];
    };
    const extra = async (c, a) => {
      if (c === 'arcade_catalog_sources') return structuredClone(o.sources);
      if (c === 'arcade_entry_reachable') return true;
      if (c === 'market_browse') return [];
      if (c === 'arcade_items_table') { calls.push([c, a]); return o.table; }
      // 가짜 러스트: 준비(서명 문서의 값) → 보내기 → 이용권·영수증. 실제 노드가 아니다.
      if (c === 'arcade_item_owned') { calls.push([c, a]); return { owned: a.itemIds.filter(i => owned.has(a.productKey + '|' + i)), unsure: a.itemIds.filter(i => o.unsure.includes(i)).map(id => ({ id, txid: 'ef'.repeat(32) })) }; }
      if (c === 'arcade_quote') {
        calls.push([c, a]);
        if (o.quote && !window.__retired) return structuredClone(o.quote);
        const d = o.bills[a.docCid], it = a.itemId ? d.items[a.itemId] : d, key = d.key + '|' + (a.itemId ?? ''), tickets = window.__tickets;
        if (a.itemId && owned.has(key)) return { state: 'owned', txid: 'ab'.repeat(32) };
        if (!a.itemId && tickets[d.key]) return { state: tickets[d.key].gives >= 2 ? 'ask' : 'ticket', txid: tickets[d.key].txid };
        if (o.unsure.includes(a.itemId)) return { state: 'unsure', txid: 'ef'.repeat(32) };
        const fee = Math.max(1000, Math.ceil(it.price / 100)), token = 't' + calls.length;
        window.__quotes[token] = { key, play: !a.itemId, total: it.price + 260000 };
        return { state: 'ready', token, again: false, title: it.title, payTo: o.seller, price: String(it.price), seller: String(it.price - fee), fee: String(fee), net: '260000', total: String(it.price + 260000) };
      }
      if (c === 'arcade_pay') {
        calls.push([c, a]);
        const q = window.__quotes[a.token]; delete window.__quotes[a.token];
        if (o.hang) await new Promise(r => { window.__go = r; });
        if (o.fail || !q) throw o.fail ?? 'used';
        const txid = (q.play ? 'cd' : 'ab').repeat(32);
        if (q.play) window.__tickets[q.key.slice(0, -1)] = { txid, playId: String(calls.length).padStart(32, '0'), gives: 0 }; else owned.add(q.key);
        return { txid, total: String(q.total), again: false };
      }
      if (c === 'arcade_give') { calls.push([c, a]); const t = window.__tickets[a.productKey]; if (t?.txid !== a.txid) throw '없음'; if (window.__holdGive) await new Promise(r => { window.__giveGo = r; }); return t.playId; }
      if (c === 'arcade_sent') { calls.push([c, a]); window.__tickets[a.productKey].gives++; return null; }
      if (c === 'arcade_ack') { calls.push([c, a]); if (o.ackFails-- > 0) throw '적지 못함'; if (window.__tickets[a.productKey]?.txid === a.txid) delete window.__tickets[a.productKey]; return null; }
      if (c === 'arcade_set_aside') { calls.push([c, a]); window.__retired = true; return null; }
      if (c === 'owner_tokens') return [];
      if (c === 'arcade_pick_folder') { if (items && files.length === 2) await setItems(items); return scan(); }
      if (c === 'arcade_picked_items') { calls.push([c, a]); await setItems(a.text); return scan(); }
      if (c === 'new_address') return o.seller;
      if (c === 'arcade_pin_folder') { calls.push([c, a]); return { cid: 'Qm' + '3'.repeat(44), files: a.expect.length }; }
      if (c === 'sign_message') return { signature: await window.__signTest(a.message) };
      if (c === 'ipfs_add_file') { calls.push([c, new TextDecoder().decode(new Uint8Array(a.file.bytes))]); return { cid: 'Qm' + '4'.repeat(44) }; }
      if (c === 'arcade_listing_pubkey') return 'e'.repeat(64);
      if (c === 'arcade_listing_publish') return { published: 1 };
      return inner(c, a);
    };
    window.__TAURI_INTERNALS__.invoke = extra; window.__TAURI__.core.invoke = extra;
  }, { sources, table: b64(swapTable ?? table), fail, unsure, hang, bills: BILLS, lang, itemsText, firstUsed, quote, ackFails, files: FILES, html: HTML_OK, seller });
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on') && !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 20000 });
  await page.evaluate(() => { document.querySelector('nav')?.classList.add('more-open'); document.querySelector('nav a[data-page="trade"]').click(); });
  await page.waitForFunction(() => document.querySelector('#ar-host .ar-card, #ar-host .ar-empty-line'), { timeout: 10000 });
  page.__done = async () => { assert.deepEqual(page.__errors ?? [], []); await ctx.close(); };
  return page;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const click = (page, sel) => page.$eval(sel, e => { e.scrollIntoView({ block: 'center' }); e.click(); });
const shot = async (page, name) => { await sleep(150); return page.screenshot({ path: join(shotDir, name + '.png') }); };
const twoLine = page => page.evaluate(() => [...document.querySelectorAll('#ar-host button:not(.ar-card), .pc-wrap button')].filter(b => b.offsetParent && !b.querySelector('svg'))
  .filter(b => { const r = document.createRange(); r.selectNodeContents(b); return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size > 1; }).map(b => b.textContent.trim()));
const wide = page => page.evaluate(() => { const p = document.querySelector('#page-trade'); return p.scrollWidth - p.clientWidth; });
async function enter(page, id) {
  await page.evaluate(k => { window.__key = k; }, `${seller}/${id}`);
  await click(page, `#ar-host [data-ar-open$="/${id}"]`);
  await page.waitForSelector('#ar-host [data-ar-play]');
}
async function play(page) {
  await click(page, '#ar-host [data-ar-play]');
  await page.waitForSelector('#ar-host iframe.ar-frame', { timeout: 8000 });
  const f = await (await page.$('#ar-host iframe.ar-frame')).contentFrame();
  await f.waitForFunction(() => { const e = document.getElementById('own'); return e && e.textContent !== '-'; }, { timeout: 8000 });
  return f;
}
const own = f => f.$eval('#own', e => e.textContent);
const buy = f => f.$eval('#buy', b => b.click());
// 실제로 보낸 것(준비 번호로 되짚는다): 물건 · 한 판
const sentOf = (page, item) => page.evaluate(want => { const all = window.__calls; return all.filter(c => c[0] === 'arcade_pay').map(c => [c[1], all[Number(c[1].token.slice(1)) - 1][1]]).filter(([, q]) => !!q.itemId === want); }, item);
const pays = async page => (await sentOf(page, true)).map(([p, q]) => ({ ...q, sent: p }));
const plays = async page => (await sentOf(page, false)).length;
const acks = page => page.evaluate(() => window.__calls.filter(c => c[0] === 'arcade_ack').map(c => c[1]));
const armed = page => page.waitForFunction(() => { const b = document.querySelector('.pc-wrap [data-pc-go]'); return b && !b.disabled; }, { timeout: 8000 });

for (const width of [1440, 400]) for (const theme of ['light', 'dark']) {
  test(`무료 게임 + 아이템 ${width} ${theme}: 카드·상세 표시 → 게임이 id 만 보냄 → 확인 창 → 산 뒤 다시 열어도 가짐`, async () => {
    const page = await open({ width, theme });
    await page.waitForFunction(() => document.querySelectorAll('#ar-host .ar-iap-range:not([hidden])').length === 2, { timeout: 8000 });
    assert.equal(await page.$$eval('#ar-host .ar-card .ar-iap', l => l.length), 2, '값표가 없는 게임에는 표시가 없다');
    assert.match(await page.$eval('#ar-host .ar-iap-range', e => e.textContent), /^0\.5~1\.5.RVN$/);
    assert.ok(await wide(page) <= 1);
    await page.$eval('#ar-host', e => e.scrollIntoView()); await shot(page, `1-cards-${width}-${theme}`);
    assert.equal(await page.$('#ar-host .ar-row svg path[d^="M12 4l9 16"]'), null, '카드에 경고 삼각형이 없다');
    await enter(page, 'star-run');
    await page.waitForSelector('#ar-host .ar-iap-list li');
    assert.match(await page.$eval('#ar-host .ar-iap-list', e => e.textContent), /게임 안에서 살 것 2개0\.5~1\.5.RVN.*황금 칼1\.5.RVN.*Level 20\.5.RVN/);
    const size = sel => page.$eval(sel, e => parseFloat(getComputedStyle(e).fontSize));
    assert.ok(await size('#ar-host .ar-info h3') > await size('#ar-host .ar-big'), '게임 제목이 값보다 크다');
    assert.ok(!(await page.$eval('#ar-host .ar-page', e => e.innerText)).includes('RVLT/'), '자산 이름은 접힌 「자세한 정보」에만');
    assert.equal(await page.$eval('#ar-host .ar-iap-list summary span', e => e.getClientRects().length), 1);
    assert.ok(await page.$eval('#ar-host .ar-iap-list summary', e => { const [s, b] = [e.querySelector('span').getBoundingClientRect(), e.querySelector('b').getBoundingClientRect()]; return s.top < b.bottom && b.top < s.bottom && e.querySelector('span').scrollWidth <= e.querySelector('span').clientWidth + 1; }), '접기 줄은 한 줄 · 잘리지 않는다');
    await click(page, '#ar-host .ar-iap-list summary');
    assert.deepEqual(await page.$$eval('#ar-host .ar-iap-pic', l => l.map(e => [e.offsetWidth, e.offsetHeight])), [[44, 44], [44, 44]], '그림이 없어도 같은 크기 자리');
    await page.waitForFunction(() => { const l = [...document.querySelectorAll('#ar-host .ar-hero img, #ar-host .ar-iap-list img')]; return l.length === 2 && l.every(i => i.naturalWidth > 0); }, { timeout: 8000 });
    await page.$eval('#ar-host', e => e.scrollIntoView()); await shot(page, `2-game-${width}-${theme}`);
    const g = await play(page);
    assert.equal(await own(g), 'NOT ');
    await buy(g);
    await page.waitForSelector('.pc-wrap [data-pc-go]');
    assert.equal(await page.$eval('.pc-wrap [data-pc-go]', b => b.disabled), true, '뜨자마자는 잠겨 있다(연타 막기)');
    const text = (await page.$eval('.pc-wrap', e => e.innerText)).replace(/ /g, ' ');
    for (const re of [/게임 안에서 사기/, /황금 칼/, /값\s+1\.5 RVN/, /Star Run/, /확인 판매자/, /이용료 1%\(0\.015 RVN\) 포함 · 판매자 1\.485 RVN/, /네트워크 수수료\s+0\.0026 RVN/, /모두 내는 금액\s+1\.5026 RVN/, /1\.5026 RVN 내기/, /되돌릴 수 없어요/, /이 컴퓨터에서 계속 쓸 수 있어요/, /되살리지 못할 수 있어요/]) assert.match(text, re);
    assert.ok(!text.includes(seller) && text.includes(`${seller.slice(0, 6)}…${seller.slice(-6)}`), '주소는 줄여 보이고');
    await page.click('.pc-wrap .pc-addr summary'); assert.ok((await page.$eval('.pc-wrap', e => e.innerText)).includes(seller), '누르면 모두 보인다'); await page.click('.pc-wrap .pc-addr summary');
    const px = sel => page.$eval('.pc-wrap ' + sel, e => parseFloat(getComputedStyle(e).fontSize));
    assert.ok(await px('.pc-grand b') > await px('.pc-name') && await page.$('.pc-price') === null && (text.match(/1\.5 RVN/g) || []).length === 1, '모두 내는 금액 하나가 가장 크고 값은 한 번만');
    assert.doesNotMatch(text, /약 |아주 조금|노드/);
    assert.doesNotMatch(text, /묻지 않기/);
    assert.deepEqual(await pays(page), []);
    assert.ok(await page.evaluate(() => {
      const r = document.querySelector('.pc-wrap [data-pc-go]').getBoundingClientRect(), f = document.querySelector('iframe.ar-frame').getBoundingClientRect();
      const top = (x, y) => !!document.elementFromPoint(x, y)?.closest('.pc-wrap');
      return top(r.x + r.width / 2, r.y + r.height / 2) && top(Math.min(innerWidth - 5, f.x + 5), Math.min(innerHeight - 5, Math.max(5, f.y + 5)));
    }), '확인 창이 게임 칸 위에 있다');
    await armed(page);
    assert.deepEqual(await twoLine(page), []);
    await shot(page, `3-confirm-${width}-${theme}`);
    await page.click('.pc-wrap [data-pc-go]');
    await g.waitForFunction(() => document.getElementById('own').textContent === 'OWNED', { timeout: 8000 });
    const [p, ...more] = await pays(page);
    assert.equal(more.length, 0);
    assert.deepEqual([p.itemId, p.docCid, p.docHash, Object.keys(p.sent).sort()], ['gold-sword', cidOf(1), A.arcadeDocHash(G.free), ['passphrase', 'token']], '보낼 때는 준비 번호만');
    assert.match(await page.$eval('#ar-host [data-ar-coin]', e => e.textContent), /샀어요\. 게임에서 바로 쓸 수 있어요.*황금 칼1\.5026.RVN \(수수료 포함\).*ababab…abab/);
    assert.ok(!(await page.$eval('#ar-host [data-ar-coin]', e => e.innerText)).includes('ab'.repeat(32)));
    await page.waitForFunction(() => /황금 칼샀어요/.test(document.querySelector('#ar-host .ar-iap-list').textContent));
    await page.$eval('#ar-host [data-ar-stage]', e => e.scrollIntoView()); await shot(page, `4-bought-${width}-${theme}`);
    const seen = () => page.evaluate(() => ['#ar-host .ar-page', '#ar-host .ar-head', '#page-trade .tr-links', '#page-trade > .tr-head', '#ar-host .ar-stage-bar', '#ar-host iframe.ar-frame'].map(s => !!document.querySelector(s)?.offsetParent));
    assert.deepEqual(await seen(), [false, false, false, false, true, true], '게임이 열리면 이름·닫기·게임만');
    await click(page, '#ar-host [data-ar-close]');
    assert.deepEqual((await seen()).slice(0, 2), [true, true], '닫으면 상세로');
    const g2 = await play(page);
    assert.equal(await own(g2), 'OWNED');
    await buy(g2); await sleep(400);
    assert.equal(await page.$('.pc-wrap'), null); assert.equal((await pays(page)).length, 1);
    assert.ok(await wide(page) <= 1);
    await page.__done();
  });
}

test('위조: 값을 실은 메시지 · 모르는 id · 다른 창의 메시지 · 연속 요청 · 유료 한 판 창과 겹치기', async () => {
  const page = await open({ firstUsed: [`${seller}/moon-dash`] }); await enter(page, 'moon-dash');
  assert.match(await page.$eval('#ar-host .ar-big', e => e.textContent), /^한 판 1.RVN$/);
  const g = await play(page);
  const post = m => g.evaluate(x => parent.postMessage(x, '*'), m);
  await post({ type: 'rv-app-item', v: 1, buy: 'gold-sword', priceSats: '1' });
  await post({ type: 'rv-app-item', v: 1, buy: 'gold-sword', payTo: 'Rx' });
  await page.evaluate(() => window.postMessage({ type: 'rv-app-item', v: 1, buy: 'gold-sword' }, '*'));
  // 게임 안에 끼운 다른 창(게임의 자식 iframe)이 맨 위로 바로 보낸다
  await g.evaluate(() => new Promise(r => {
    const f = document.createElement('iframe');
    f.srcdoc = '<script>top.postMessage({type:"rv-app-item",v:1,buy:"gold-sword"},"*")<' + '/script>';
    f.onload = () => setTimeout(r, 200); document.body.append(f);
  }));
  await post({ type: 'rv-app-item', v: 1, buy: 'diamond' });
  await g.waitForFunction(() => log.some(m => m.item === 'diamond' && m.reason === 'unknown'));
  assert.equal(await page.$('.pc-wrap'), null, '위조 메시지로 창이 뜨지 않는다');
  for (let i = 0; i < 5; i++) await post({ type: 'rv-app-item', v: 1, buy: i % 2 ? 'level-2' : 'gold-sword' });
  await page.waitForSelector('.pc-wrap');
  await post({ type: 'rv-arcade', v: 1, ask: 'credit' });
  await g.waitForFunction(() => log.some(m => m.type === 'rv-arcade' && m.reason === 'busy'));
  assert.equal(await page.$$eval('.pc-wrap', l => l.length), 1);
  assert.equal(await g.evaluate(() => log.filter(m => m.reason === 'busy' && m.type === 'rv-app-item').length), 4);
  await armed(page); await page.click('.pc-wrap [data-pc-go]');
  await g.waitForFunction(() => log.some(m => m.item === 'gold-sword' && m.owned));
  assert.equal((await pays(page)).length, 1);
  assert.equal(await plays(page), 0, '한 판 값은 나가지 않았다');
  // 이제 한 판 넣기 창이 열린 동안 아이템 사기 → busy → 한 판만 나간다
  await post({ type: 'rv-arcade', v: 1, ask: 'credit' });
  await page.waitForSelector('.pc-wrap');
  const was = await g.evaluate(() => log.filter(m => m.item === 'level-2' && m.reason === 'busy').length);
  await post({ type: 'rv-app-item', v: 1, buy: 'level-2' });
  await g.waitForFunction(n => log.filter(m => m.item === 'level-2' && m.reason === 'busy').length === n + 1, {}, was);
  await armed(page); await page.click('.pc-wrap [data-pc-go]');
  await g.waitForFunction(() => log.some(m => m.type === 'rv-arcade' && m.credit));
  assert.equal((await pays(page)).length, 1); assert.equal(await plays(page), 1);
  await page.__done();
});

const credit = g => g.evaluate(() => { const n = log.filter(m => m.type === 'rv-arcade').length; parent.postMessage({ type: 'rv-arcade', v: 1, ask: 'credit' }, '*'); return n; });
const answer = async (g, n) => { await g.waitForFunction(k => log.filter(m => m.type === 'rv-arcade').length > k, { timeout: 8000 }, n); return g.evaluate(k => log.filter(m => m.type === 'rv-arcade')[k], n); };
for (const [width, theme] of [[1440, 'light'], [400, 'dark']]) test(`첫 판 무료 ${width} ${theme}: 첫 판은 돈을 묻지 않는다 → 표시가 값으로 → 둘째 판은 묻는다 → 다시 켜도 한 번만`, async () => {
  const page = await open({ width, theme });
  assert.equal(await page.$$eval('#ar-host .ar-card .ar-ff', l => l.length), 1);
  await enter(page, 'moon-dash');
  assert.match(await page.$eval('#ar-host .ar-page', e => e.textContent), /첫 판 무료로 해 보기.*두 번째 판부터/);
  assert.equal((await page.$eval('#ar-host .ar-page', e => e.innerText)).match(/무료/g).length, 1, '「무료」는 단추에만');
  assert.deepEqual(await twoLine(page), []); await shot(page, `9-first-${width}-${theme}`);
  const g = await play(page);
  assert.ok((await answer(g, await credit(g))).credit, '첫 판을 바로 준다');
  assert.equal(await page.$('.pc-wrap'), null); assert.equal(await plays(page), 0);
  assert.match(await page.$eval('#ar-host .ar-big', e => e.textContent), /^한 판 1.RVN$/);
  assert.equal(await page.$eval('#ar-host [data-ar-play]', e => e.textContent), '게임 열기');
  assert.doesNotMatch(await page.$eval('#ar-host .ar-page', e => e.textContent), /첫 판/);
  await sleep(1600);
  const n = await credit(g); await page.waitForSelector('.pc-wrap [data-pc-stop]'); assert.equal(await plays(page), 0);
  await page.click('.pc-wrap [data-pc-stop]'); assert.equal((await answer(g, n)).reason, 'declined');
  await page.$eval('#ar-host [data-ar-stage]', e => e.scrollIntoView()); await shot(page, `11-playing-${width}-${theme}`);
  await click(page, '#ar-host [data-ar-close]'); await page.$eval('#ar-host', e => e.scrollIntoView()); await shot(page, `10-first-used-${width}-${theme}`);
  // 앱을 다시 켠 것과 같다 — 시험 틀이 켤 때마다 저장소를 비우므로, 앱이 스스로 적은 값만 글자 그대로 되돌려 놓는다.
  const kept = await page.evaluate(() => localStorage.getItem('rv-arcade-first-play-v1'));
  assert.deepEqual(JSON.parse(kept), [`${seller}/moon-dash`], '게임 열쇠만 적는다');
  await page.evaluateOnNewDocument(v => localStorage.setItem('rv-arcade-first-play-v1', v), kept);
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on') && !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 20000 });
  await page.evaluate(() => { document.querySelector('nav')?.classList.add('more-open'); document.querySelector('nav a[data-page="trade"]').click(); });
  await page.waitForSelector('#ar-host .ar-card');
  assert.equal(await page.$$eval('#ar-host .ar-card .ar-ff', l => l.length), 0, '카드에서도 사라진다');
  await enter(page, 'moon-dash'); const g2 = await play(page); await credit(g2);
  await page.waitForSelector('.pc-wrap [data-pc-go]'); assert.equal(await plays(page), 0, '다시 켜도 공짜 판은 없다');
  await page.click('.pc-wrap [data-pc-stop]');
  await page.__done();
});

const coin = async g => { const n = await credit(g); return answer(g, n); };
const payGo = async page => { await armed(page); await page.click('.pc-wrap [data-pc-go]'); };
const again = async (page, id) => { await page.waitForFunction(() => !document.querySelector('#ar-host iframe.ar-frame')); return play(page); };
test('한 판 결제: 결과를 모르면 거래 번호와 함께 안내하고 판을 주지 않는다 · 문서가 말하지 않은 게임은 첫 판도 묻는다', async () => {
  let page = await open({ fail: 'SENT_UNKNOWN: 전달됐는지 확인하지 못했어요.\n' + 'cd'.repeat(32), firstUsed: [`${seller}/moon-dash`] });
  await enter(page, 'moon-dash'); let g = await play(page);
  let n = await credit(g); await payGo(page);
  assert.equal((await answer(g, n)).reason, 'failed');
  assert.match(await page.$eval('#ar-host [data-ar-coin]', e => e.textContent), /다시 내지 말고.*다음 「한 판 넣기」 때 다시 내지 않고.*cdcdcd…cdcd/);
  assert.deepEqual(await acks(page), []); await page.__done();
  page = await open({ sources: { assets: [{ name: 'RVLT/TESTARCADE#PAY', ipfsHash: cidOf(4) }], docs: { [cidOf(4)]: b64(A.encodeArcadeProduct(PAYONLY)) } } });
  assert.equal(await page.$$eval('#ar-host .ar-ff', l => l.length), 0);
  await enter(page, 'pay-only'); await click(page, '#ar-host [data-ar-play]'); await page.waitForSelector('#ar-host iframe.ar-frame');
  g = await (await page.$('#ar-host iframe.ar-frame')).contentFrame(); await g.waitForFunction(() => window.log);
  await credit(g); await page.waitForSelector('.pc-wrap [data-pc-go]'); assert.equal(await plays(page), 0);
  await page.__done();
});

test('한 판 이용권: 송금 중 게임을 닫아도 · 받았다는 말 없이 닫아도 다음에 그 판을 돌려준다 · 받았다고 한 뒤에만 정리한다', async () => {
  const page = await open({ firstUsed: [`${seller}/moon-dash`], hang: true });
  await enter(page, 'moon-dash'); let g = await play(page);
  await credit(g); await payGo(page); await page.waitForFunction(() => window.__go);
  await click(page, '#ar-host [data-ar-close]'); await page.evaluate(() => window.__go());
  await page.waitForFunction(() => /낸 한 판은 남아 있어요/.test(document.querySelector('#ar-host [data-ar-step]').textContent));
  assert.deepEqual(await acks(page), [], '게임이 닫혔으니 정리하지 않는다');
  // 다시 열면 돈을 묻지 않고 그 판을 준다. 게임이 받았다는 말 없이 바로 닫히면 또 남는다.
  g = await again(page); let m = await coin(g); assert.ok(m.credit); assert.equal(await page.$('.pc-wrap'), null);
  assert.match(await page.$eval('#ar-host [data-ar-step]', e => e.textContent), /앞서 낸 한 판으로 시작해요/);
  await click(page, '#ar-host [data-ar-close]'); assert.deepEqual(await acks(page), []);
  const first = m.playId;
  g = await again(page); m = await coin(g); assert.ok(m.credit); assert.equal(m.playId, first, '다시 건네도 같은 판 번호');
  // 다른 판 번호의 수신 확인은 무시 · 맞는 번호면 한 번만 정리
  const got = id => g.evaluate(x => parent.postMessage({ type: 'rv-arcade', v: 1, event: 'got', playId: x }, '*'), id);
  await got('0'.repeat(32)); await sleep(200); assert.deepEqual(await acks(page), []);
  await got(m.playId); await got(m.playId); await sleep(200);
  assert.deepEqual(await acks(page), [{ productKey: `${seller}/moon-dash`, txid: 'cd'.repeat(32), how: 'got' }]);
  assert.equal(await plays(page), 1, '돈은 한 번만 나갔다');
  // 다음 판은 새로 묻는다
  await sleep(1600); await credit(g); await page.waitForSelector('.pc-wrap [data-pc-stop]'); await page.click('.pc-wrap [data-pc-stop]');
  await page.__done();
});

test('한 판 이용권: 수신 확인을 모르는 예전 게임 — 시간이 지나도 정리하지 않는다 · 판 끝이나 같은 창의 다음 물음이 증거 · 적지 못하면 새 판을 팔지 않는다', async () => {
  const page = await open({ firstUsed: [`${seller}/moon-dash`] });
  await enter(page, 'moon-dash'); const g = await play(page);
  let n = await credit(g); await payGo(page); let m = await answer(g, n); assert.ok(m.credit);
  assert.match(await page.$eval('#ar-host [data-ar-step]', e => e.textContent), /넣었어요.*Moon Dash · 한 판1\.0026.RVN \(수수료 포함\).*cdcdcd…cdcd/);
  assert.equal(await page.$eval('#ar-host .ar-acts', e => !!e.offsetParent), false, '열린 동안 「게임 열기」는 숨긴다');
  assert.match(await page.$eval('#ar-host [data-ar-receipt]', e => e.innerText), /넣었어요/, '영수증은 게임 아래에');
  await g.evaluate(id => parent.postMessage({ type: 'rv-arcade', v: 1, event: 'over', playId: id, score: 3 }, '*'), m.playId);
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'arcade_ack').length === 1);
  await sleep(1600); n = await credit(g); await payGo(page); m = await answer(g, n); assert.ok(m.credit);
  await sleep(11000); assert.equal((await acks(page)).length, 1, '10초가 지나도 받았다고 하지 않는다');
  // 같은 창이 다음 판을 묻는다 → 앞 판을 받은 것으로 적은 뒤에 묻는다
  n = await credit(g); await page.waitForSelector('.pc-wrap [data-pc-stop]');
  assert.deepEqual((await acks(page)).map(a => a.how), ['over', 'next']);
  await page.click('.pc-wrap [data-pc-stop]'); await answer(g, n); assert.equal(await plays(page), 2); await page.__done();
  const p2 = await open({ firstUsed: [`${seller}/moon-dash`], ackFails: 2 });
  await enter(p2, 'moon-dash'); const g2 = await play(p2); n = await credit(g2); await payGo(p2); m = await answer(g2, n); assert.ok(m.credit);
  await g2.evaluate(id => parent.postMessage({ type: 'rv-arcade', v: 1, event: 'over', playId: id }, '*'), m.playId); await sleep(1600);
  n = await credit(g2); assert.equal((await answer(g2, n)).reason, 'failed'); assert.equal(await p2.$('.pc-wrap'), null); assert.match(await p2.$eval('#ar-host [data-ar-coin]', e => e.textContent), /새 판을 넣지 않았어요/);
  await sleep(1600); await credit(g2); await p2.waitForSelector('.pc-wrap [data-pc-stop]'); assert.equal(await plays(p2), 1); await p2.click('.pc-wrap [data-pc-stop]'); await p2.__done();
});

test('한 판 이용권: 게임에 보내기 전에 닫힌 것은 세지 않는다 · 두 번 보내고도 받았다는 말이 없으면 사람에게 묻는다', async () => {
  const page = await open({ firstUsed: [`${seller}/moon-dash`], width: 400 }), count = c => page.evaluate(n => window.__calls.filter(x => x[0] === n).length, c);
  await enter(page, 'moon-dash'); let g = await play(page);
  // 결제 직후 · 다시 연 뒤, 두 번 연속 전달 전에 닫는다
  await page.evaluate(() => { window.__holdGive = true; });
  for (let i = 0; i < 2; i++) {
    if (i) g = await again(page);
    await credit(g); if (!i) await payGo(page);
    await page.waitForFunction(() => window.__giveGo); await click(page, '#ar-host [data-ar-close]');
    await page.evaluate(() => { window.__giveGo(); window.__giveGo = null; }); await sleep(200);
  }
  assert.deepEqual([await count('arcade_give'), await count('arcade_sent'), (await acks(page)).length], [2, 0, 0], '보내지 못한 것은 세지도, 받은 것으로 치지도 않는다');
  await page.evaluate(() => { window.__holdGive = false; });
  let id = null;
  for (let i = 0; i < 2; i++) { g = await again(page); const m = await coin(g); assert.ok(m.credit); id ??= m.playId; assert.equal(m.playId, id); await page.waitForFunction(n => window.__calls.filter(c => c[0] === 'arcade_sent').length === n, {}, i + 1); await click(page, '#ar-host [data-ar-close]'); }
  // 이제 묻는다 — 돈 창은 뜨지 않는다
  g = await again(page); let n = await credit(g); await page.waitForSelector('#ar-host [data-ar-received]');
  assert.match(await page.$eval('#ar-host [data-ar-coin]', e => e.innerText), /이 한 판을 받았나요\?[\s\S]*다시 내지 않아요[\s\S]*cdcdcd…cdcd/); assert.equal(await page.$('.pc-wrap'), null);
  assert.deepEqual(await twoLine(page), []); assert.ok(await wide(page) <= 1); await shot(page, '14-ask-400-light');
  await click(page, '[data-ar-reopen]'); let m = await answer(g, n); assert.equal(m.playId, id, '「이 판 다시 열기」는 같은 판'); assert.equal((await acks(page)).length, 0);
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'arcade_sent').length === 3); await click(page, '#ar-host [data-ar-close]');
  g = await again(page); n = await credit(g); await page.waitForSelector('#ar-host [data-ar-received]'); await click(page, '[data-ar-received]');
  await page.waitForSelector('.pc-wrap [data-pc-stop]'); assert.deepEqual((await acks(page)).map(a => a.how), ['said'], '「받았어요」를 적은 뒤에 새 판을 묻는다');
  await page.click('.pc-wrap [data-pc-stop]'); assert.equal((await answer(g, n)).reason, 'declined'); assert.equal(await plays(page), 1); await page.__done();
});

test('다른 지갑에서 낸 결제 · 못 찾은 예전 기록은 사람이 눌러야 치운다 · 전에 확인한 결제는 그때 값으로 따로', async () => {
  const f = { firstUsed: [`${seller}/moon-dash`] }, say = p => p.$eval('#ar-host [data-ar-coin]', e => e.textContent);
  let page = await open({ ...f, quote: { state: 'other', txid: 'ef'.repeat(32) } }); await enter(page, 'moon-dash'); let g = await play(page);
  assert.equal((await coin(g)).reason, 'failed'); assert.match(await say(page), /다른 지갑에서 낸 결제예요\. 그 지갑을 열면 이어져요\..*efefef…efef/); assert.equal(await page.$('.pc-wrap'), null); await page.__done();
  page = await open({ ...f, quote: { state: 'lost' } }); await enter(page, 'moon-dash'); g = await play(page);
  assert.equal((await coin(g)).reason, 'failed'); assert.match(await say(page), /앞선 결제를 못 찾았어요/); assert.deepEqual(await twoLine(page), []);
  const aside = () => page.evaluate(() => window.__calls.filter(c => c[0] === 'arcade_set_aside').length); assert.equal(await aside(), 0);
  await shot(page, '12-lost-1440-light');
  await click(page, '[data-ar-lost]'); await page.waitForFunction(() => /앞 기록을 치웠어요/.test(document.querySelector('#ar-host [data-ar-coin]').textContent));
  assert.deepEqual([await aside(), await plays(page)], [1, 0], '치우기만 하고 보내지 않는다');
  await sleep(1600); await credit(g); await page.waitForSelector('.pc-wrap [data-pc-stop]'); await page.click('.pc-wrap [data-pc-stop]'); await page.__done();
  page = await open({ ...f, quote: { state: 'ready', token: 't0', again: true, changed: true, title: 'Moon Dash', payTo: seller, price: '50000000', seller: '49500000', fee: '500000', net: '260000', total: '50260000' } });
  await enter(page, 'moon-dash'); g = await play(page); await credit(g); await page.waitForSelector('.pc-wrap');
  assert.match((await page.$eval('.pc-wrap', e => e.innerText)).replace(/\u00a0/g, ' '), /전에 확인한 결제[\s\S]*Moon Dash · 한 판[\s\S]*0\.5026 RVN[\s\S]*값이나 주소가 바뀌었지만, 앞선 결제가 끝나지 않아 처음 확인한 금액 그대로 이어서 보내요/); await armed(page); await shot(page, '13-again-1440-light');
  await page.click('.pc-wrap [data-pc-stop]'); await page.__done();
  page = await open({ ...f, width: 400, quote: { state: 'ready', token: 't0', again: false, maybe: true, title: 'Moon Dash', payTo: seller, price: '100000000', seller: '99000000', fee: '1000000', net: '260000', total: '100260000' } });
  await enter(page, 'moon-dash'); g = await play(page); await credit(g); await page.waitForSelector('.pc-wrap [data-pc-alert]');
  assert.match(await page.$eval('[data-pc-alert]', e => e.textContent), /앞서 낸 한 판이 있을 수 있어요\. 지갑 거래 내역을 먼저 확인해 주세요\./); await armed(page); await shot(page, '15-maybe-400-light');
  assert.equal(await plays(page), 0, '누르기 전에는 보내지 않는다'); await page.click('.pc-wrap [data-pc-stop]'); await page.__done();
});

test('가졌나: 물건을 한 번에 묶어 묻는다 · 확인 못 하면 「확인 못 함」이고 다시 팔지 않는다', async () => {
  const page = await open({ unsure: ['gold-sword'] }); await enter(page, 'star-run');
  await page.waitForFunction(() => /황금 칼확인 못 함/.test(document.querySelector('#ar-host .ar-iap-list')?.textContent));
  const g = await play(page); assert.equal(await own(g), 'NOT unavailable');
  await g.evaluate(() => { for (let i = 0; i < 25; i++) for (const id of ['gold-sword', 'level-2']) parent.postMessage({ type: 'rv-app-item', v: 1, owns: id }, '*'); });
  await g.waitForFunction(() => log.filter(m => m.type === 'rv-app-item').length >= 51);
  assert.equal(await g.evaluate(() => log.filter(m => m.reason === 'too-fast').length), 0);
  const asked = await page.evaluate(() => window.__calls.filter(c => c[0] === 'arcade_item_owned').map(c => c[1].itemIds));
  assert.deepEqual(asked, [['gold-sword', 'level-2']], '51번 물어도 노드에는 한 번');
  await buy(g); await page.waitForFunction(() => /다시 내지 말고.*efefef…efef/.test(document.querySelector('#ar-host [data-ar-coin]').textContent));
  assert.equal(await page.$('.pc-wrap'), null); assert.deepEqual(await pays(page), []);
  await page.__done();
});

test('확인 창은 하나 — 열린 동안 온 요청은 같은 것이라도 거절 · 누름 한 번은 결제 하나', async () => {
  const b = await build({ entryPoints: [join(root, 'src/pay-confirm.ts')], bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'PC', loader: { '.css': 'empty' }, logLevel: 'silent' });
  const page = await browser.newPage(); await page.goto(origin + '/index.html'); await page.evaluate(b.outputFiles[0].text + ';window.PC=PC');
  const got = await page.evaluate(async s => {
    const o = { receive: 'a', priceAtoms: 100000000, feeAtoms: 1000000, feeIncluded: true, payTo: s }; const x = PC.confirmPayment(o), y = PC.confirmPayment(o), z = PC.confirmPayment({ ...o, receive: 'b', hero: true });
    const n = document.querySelectorAll('.pc-wrap').length; document.querySelector('.pc-wrap [data-pc-go]').click(); return [n, await x, await y, await z];
  }, seller);
  assert.deepEqual(got, [1, true, false, false]); await page.close();
});

test('바뀐 값표면 파는 것이 없는 게임 · 그만두면 declined · 결과 모름이면 열지 않는다 · 게임을 닫으면 보내지 않는다', async () => {
  let page = await open({ swapTable: A.encodeArcadeItems([{ id: 'gold-sword', priceSats: '100000', title: '황금 칼' }]) });
  await enter(page, 'star-run');
  await page.waitForFunction(() => /값은 지금 받을 수 없어요/.test(document.querySelector('[data-ar-items]').textContent));
  let g = await play(page); await buy(g); await g.waitForFunction(() => document.getElementById('own').textContent === 'NOT unknown');
  assert.deepEqual(await pays(page), []); await page.__done();

  page = await open({ fail: 'SENT_UNKNOWN: 전달됐는지 확인하지 못했어요.' }); await enter(page, 'star-run'); g = await play(page);
  await buy(g); await page.waitForSelector('.pc-wrap'); await page.click('.pc-wrap [data-pc-stop]');
  await g.waitForFunction(() => document.getElementById('own').textContent === 'NOT declined'); assert.deepEqual(await pays(page), []);
  await sleep(1600);
  await buy(g); await armed(page); await page.click('.pc-wrap [data-pc-go]');
  await g.waitForFunction(() => document.getElementById('own').textContent === 'NOT unavailable');
  assert.match(await page.$eval('#ar-host [data-ar-coin]', e => e.textContent), /다시 내지 말고/);
  await sleep(1600);
  await buy(g); await armed(page); await page.$eval('#ar-host [data-ar-close]', b => b.click()); await page.click('.pc-wrap [data-pc-go]');
  await sleep(300); assert.equal((await pays(page)).length, 1, '판이 닫힌 뒤에는 눌러도 보내지 않는다');
  await page.__done();
});

test('일반 판매자의 무료 게임도 안에서 파는 것이 있으면 열기 전에 안내한다', async () => {
  const page = await open({ sources: OPEN }); await enter(page, 'open-game');
  await click(page, '#ar-host [data-ar-play]'); await page.waitForSelector('#ar-host [data-ar-notice-ok]');
  assert.equal(await page.$('#ar-host iframe.ar-frame'), null);
  await click(page, '#ar-host [data-ar-notice-ok]'); await page.waitForSelector('#ar-host iframe.ar-frame');
  await page.__done();
});

const put = (page, row, sel, v) => page.evaluate((r, s, x) => { const e = document.querySelectorAll('[data-it-row]')[r].querySelector(s); e.value = x; e.dispatchEvent(new Event('input')); }, row, sel, v);
for (const width of [1440, 400]) for (const theme of ['light', 'dark']) {
  test(`올리기 표 ${width} ${theme}: 적으면 rv-items.json 이 서명 대상에 들어간다 · 틀리면 쉬운 말`, async () => {
    const page = await open({ width, theme });
    await click(page, '#ar-host [data-ar-upload]'); await page.waitForSelector('#ar-host [data-up-pick]'); await click(page, '#ar-host [data-up-pick]');
    await page.waitForFunction(() => document.querySelector('#ar-host [data-up-title]')?.value === 'Star Run', { timeout: 8000 });
    await page.waitForFunction(() => /라비가 할 수 있는 만큼|다 했어요/.test(document.querySelector('#ar-host [data-mk-say]').textContent), { timeout: 30000 });
    await click(page, '#ar-host .ar-items > summary');
    await click(page, '#ar-host [data-it-add]'); await click(page, '#ar-host [data-it-add]');
    if (width === 400) assert.ok(await page.evaluate(() => { const r = document.querySelector('[data-it-row]'), x = r.querySelector('[data-it-del]').getBoundingClientRect(), c = r.getBoundingClientRect(), t = r.querySelector('[data-it-title]').getBoundingClientRect(), p = r.querySelector('[data-it-price]').getBoundingClientRect(); return c.right - x.right < 16 && x.top - c.top < 16 && t.bottom < p.top && p.width > c.width - 40; }), '지우기는 카드 오른쪽 위 · 값 칸은 가로로 꽉');
    await put(page, 0, '[data-it-title]', 'Gold Sword'); await put(page, 0, '[data-it-price]', '1.5');
    await put(page, 1, '[data-it-title]', '두 번째 판'); await put(page, 1, '[data-it-price]', '0');
    assert.deepEqual(await page.$$eval('[data-it-id]', l => l.map(e => e.value)), ['gold-sword', 'item-2']);
    await click(page, '#ar-host [data-up-review]');
    const err = () => page.evaluate(() => { const e = document.querySelectorAll('[data-it-row]')[1].querySelector('[data-it-err="price"]'), i = e.parentElement.querySelector('input').getBoundingClientRect(), r = e.getBoundingClientRect(); return { text: e.textContent, gap: Math.round(r.top - i.bottom), off: document.querySelector('[data-up-review]').disabled, green: !!document.querySelector('[data-up-check]').offsetParent }; });
    const e1 = await err(); assert.match(e1.text, /값은 0보다 커야 해요/); assert.ok(e1.gap >= 0 && e1.gap < 12, `오류 글은 값 칸 바로 아래(${e1.gap}px)`);
    assert.deepEqual([e1.off, e1.green], [true, false], '고치기 전에는 「확인하기」가 꺼지고 초록 줄이 없다');
    assert.equal(await page.$('#ar-host [data-up-go]'), null);
    await shot(page, `5-table-error-${width}-${theme}`);
    await put(page, 1, '[data-it-price]', '0.5');
    const e2 = await err(); assert.deepEqual([e2.text, e2.off, e2.green], ['', false, true]);
    await click(page, '#ar-host .ar-items-dev > summary');
    assert.deepEqual(await twoLine(page), []); assert.ok(await wide(page) <= 1, `가로 넘침 ${await wide(page)}`);
    await page.$eval('#ar-host .ar-items', e => e.scrollIntoView()); await shot(page, `6-table-${width}-${theme}`);
    const keep = () => page.$eval('#ar-host [data-up-keep]', e => !!e.offsetParent); await page.waitForSelector('#ar-host .ar-keep'); assert.equal(await keep(), true);
    await page.$eval('#ar-host .ar-items-dev', e => { e.open = true; });
    assert.deepEqual(await page.$eval('#ar-host .ar-code', e => { const b = e.querySelector('[data-it-copy]').getBoundingClientRect(), p = e.querySelector('pre'); return [b.bottom <= p.getBoundingClientRect().top + 1, b.height >= 40, p.scrollWidth <= p.clientWidth + 1, p.textContent.includes("event: 'got'")]; }), [true, true, true, true], '복사 단추는 코드 위 · 코드는 줄바꿈');
    await page.$eval('#ar-host .ar-code', e => e.scrollIntoView({ block: 'start' })); await shot(page, `16-code-${width}-${theme}`); await page.$eval('#ar-host .ar-items-dev', e => { e.open = false; });
    await click(page, '#ar-host [data-up-review]'); await page.waitForSelector('#ar-host [data-up-go]');
    assert.equal(await keep(), false, '확인 칸이 열린 동안 「내 게임 보관」은 숨긴다(같은 안내 두 번)');
    assert.match(await page.$eval('#ar-host .ar-confirm', e => e.textContent), /게임 안에서 팔 것2개 · 0\.5~1\.5.RVNGold Sword1\.5.RVN두 번째 판0\.5.RVN/);
    assert.doesNotMatch(await page.$eval('#ar-host .ar-confirm', e => e.textContent), /소각|체인 거래|쪽지/);
    assert.ok(await page.evaluate(() => { const n = document.querySelector('.ar-cf-note'), a = document.querySelector('.ar-cf-acts'); n.scrollIntoView({ block: 'end' }); return getComputedStyle(a).position === 'static' && n.getBoundingClientRect().bottom <= a.getBoundingClientRect().top + 1; }), '안내가 아래 띠에 가려지지 않는다');
    const body = (await page.$eval('#ar-host .ar-confirm', e => e.innerText)).replace(/\u00a0/g, ' '); for (const w of ['판매 대금 받는 곳', '이용료 1%를 뺀 금액이 들어와요', '0 RVN']) assert.ok(body.includes(w), w);
    await page.$eval('#ar-host .ar-confirm', e => e.scrollIntoView()); await shot(page, `7-upload-confirm-${width}-${theme}`);
    // 마지막 단추까지 굴려 내려가고, 거기서 손이 닿는다
    assert.deepEqual(await page.evaluate(() => { const m = document.querySelector('main'); m.scrollTop = m.scrollHeight; window.scrollTo(0, document.body.scrollHeight); document.querySelector('#ar-host [data-up-go]').scrollIntoView({ block: 'center' }); return ['[data-up-agree]', '[data-up-go]', '[data-up-stop]'].filter(s => { const r = document.querySelector('#ar-host ' + s).getBoundingClientRect(), e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !(r.top >= 0 && r.bottom <= innerHeight && e?.closest(s)); }).map(s => s + ' ' + JSON.stringify(document.querySelector('#ar-host ' + s).getBoundingClientRect()) + innerHeight); }), [], '동의 칸과 단추가 모두 화면 안');
    await shot(page, `7b-upload-end-${width}-${theme}`);
    await click(page, '#ar-host [data-up-agree]'); await click(page, '#ar-host [data-up-go]');
    await page.waitForFunction(() => /올렸어요/.test(document.querySelector('#ar-host [data-up-step]').textContent), { timeout: 8000 });
    const calls = await page.evaluate(() => window.__calls);
    const text = calls.find(c => c[0] === 'arcade_picked_items')[1].text, v = A.verifyArcadeProduct(A.utf8(calls.find(c => c[0] === 'ipfs_add_file')[1]));
    assert.deepEqual([...A.arcadeItemsFromFile(v, A.utf8(text)).items.values()].map(i => [i.id, i.priceSats]), [['gold-sword', '150000000'], ['item-2', '50000000']], '서명된 문서의 files[] 가 이 값표를 덮는다');
    assert.ok(calls.find(c => c[0] === 'arcade_pin_folder')[1].expect.some(f => f.path === 'rv-items.json'));
    await page.__done();
  });
}

test('이미 폴더에 있는 값표는 읽어서 보여 준다 · 안 고치면 다시 쓰지 않는다 · 틀린 값표는 막는다 · 독일어에서 한국어가 새지 않는다', async () => {
  const go = async page => { await click(page, '#ar-host [data-ar-upload]'); await page.waitForSelector('#ar-host [data-up-pick]'); await click(page, '#ar-host [data-up-pick]'); await page.waitForSelector('#ar-host [data-it-rows]'); };
  let page = await open({ itemsText: new TextDecoder().decode(table) }); await go(page);
  assert.deepEqual(await page.$$eval('[data-it-row]', l => l.map(r => [...r.querySelectorAll('input')].map(i => i.value))), [['황금 칼', 'gold-sword', '1.5'], ['Level 2', 'level-2', '0.5']]);
  await page.waitForFunction(() => document.querySelector('#ar-host [data-up-title]').value); await click(page, '#ar-host [data-up-review]'); await page.waitForSelector('#ar-host [data-up-go]');
  assert.equal(await page.evaluate(() => window.__calls.filter(c => c[0] === 'arcade_picked_items').length), 0); await page.__done();
  page = await open({ itemsText: '{"items":[]}' }); await go(page);
  assert.match(await page.$eval('#ar-host [data-up-check]', e => e.textContent), /이대로는 올릴 수 없어요.*rv-items\.json 을 읽지 못했어요/); await page.__done();
  page = await open({ lang: 'de' }); await go(page);
  await click(page, '#ar-host .ar-items > summary'); await click(page, '#ar-host [data-it-add]');
  assert.doesNotMatch(await page.$eval('#ar-host .ar-items', e => e.textContent), /[가-힣]/);
  await click(page, '#ar-host [data-up-back]');
  await page.waitForSelector('#ar-host .ar-iap'); await enter(page, 'star-run'); const g = await play(page); await buy(g); await armed(page);
  await shot(page, '8-confirm-de');
  const de = (await page.$eval('.pc-wrap', e => e.innerText)).replace(/\u00a0/g, ' ');
  assert.doesNotMatch(de.replace('황금 칼', ''), /[가-힣]/); assert.doesNotMatch(de, /\b(You|Network fee|Total|Once|Send|Pay|seller|Address)\b/);
  for (const w of ['Netzwerkgebühr', 'Gesamtbetrag', 'Geprüfter Verkäufer', 'Empfängeradresse', 'Auf diesem Computer', 'niemand zurückholen', '1,5026 RVN zahlen']) assert.ok(de.includes(w), w);
  const menu = await page.$eval('body > nav', e => e.innerText); assert.doesNotMatch(menu, /[가-힣]/, menu); await page.__done();
});

test('확인 창과 게임 화면: 유럽어 여섯 · 일본어 · 중국어에서 한국어가 새지 않고 단추는 한 줄', async () => {
  for (const lang of ['fr', 'es', 'it', 'pt-BR', 'ru', 'ja', 'zh', 'en']) {
    const page = await open({ lang, width: 400 });
    await enter(page, 'star-run'); const g = await play(page); await buy(g); await armed(page);
    assert.doesNotMatch((await page.$eval('.pc-wrap', e => e.innerText) + await page.$eval('#ar-host', e => e.innerText)).replace(/황금 칼|별을 모으며 달리는 게임이에요\./g, ''), /[가-힣]/, lang);
    assert.deepEqual(await twoLine(page), [], lang); assert.ok(await page.$eval('.pc-box', e => e.scrollWidth <= e.clientWidth + 1), lang);
    await page.__done();
  }
});
