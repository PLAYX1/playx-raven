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
  files: [{ path: 'index.html', sha256: A.sha256Hex(A.utf8('h')), size: 1 }, ...(items ? [{ path: 'rv-items.json', sha256: A.sha256Hex(table), size: table.length }] : [])],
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
const OPEN_KEY = A.schnorr.utils.randomPrivateKey(), openDoc = docOf('open-game', 'Open Game', '0'), OPEN_CID = 'Qm' + '5'.repeat(44);
const OPEN = {
  assets: [], docs: {},
  open: {
    events: [A.signArcadeListingForTest({ seller, id: 'open-game', version: 1, docCid: OPEN_CID, docHash: A.arcadeDocHash(openDoc), at: Math.floor(Date.now() / 1000) - 60, state: 'open' }, key, OPEN_KEY)],
    docs: { [OPEN_CID]: b64(A.encodeArcadeProduct(openDoc)) }, hidden: { format: 'rv-arcade-hidden', v: 1, games: [], sellers: [], docs: [] },
  },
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
async function open({ width = 1440, theme = 'light', sources = SOURCES, swapTable = null, fail = null, lang = 'ko', itemsText = null, firstUsed = [] } = {}) {
  const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
  page.on('pageerror', e => { page.__errors = [...(page.__errors ?? []), e.message]; });
  await page.setViewport({ width, height: 900 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', r => {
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
    const calls = window.__calls = [], owned = window.__owned = new Set();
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
      if (c === 'arcade_item_owned') return a.itemIds.filter(i => owned.has(a.productKey + '|' + i));
      if (c === 'arcade_item_pay') { calls.push([c, a]); if (o.fail) throw o.fail; owned.add(window.__key + '|' + a.itemId); return { txid: 'ab'.repeat(32), replayed: false }; }
      if (c === 'arcade_play_check') { calls.push([c]); return null; }
      if (c === 'arcade_pay') { calls.push([c, a]); if (o.fail) throw o.fail; return { txid: 'cd'.repeat(32), ...(window.__replay ? { replayed: true } : {}) }; }
      if (c === 'arcade_ack') return null;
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
  }, { sources, table: b64(swapTable ?? table), fail, lang, itemsText, firstUsed, files: FILES, html: HTML_OK, seller });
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
const pays = page => page.evaluate(() => window.__calls.filter(c => c[0] === 'arcade_item_pay').map(c => c[1]));
const plays = page => page.evaluate(() => window.__calls.filter(c => c[0] === 'arcade_pay').length);
const armed = page => page.waitForFunction(() => { const b = document.querySelector('.pc-wrap [data-pc-go]'); return b && !b.disabled; }, { timeout: 8000 });

for (const width of [1440, 400]) for (const theme of ['light', 'dark']) {
  test(`무료 게임 + 아이템 ${width} ${theme}: 카드·상세 표시 → 게임이 id 만 보냄 → 확인 창 → 산 뒤 다시 열어도 가짐`, async () => {
    const page = await open({ width, theme });
    await page.waitForFunction(() => document.querySelectorAll('#ar-host .ar-iap-range:not([hidden])').length === 2, { timeout: 8000 });
    assert.equal(await page.$$eval('#ar-host .ar-card .ar-iap', l => l.length), 2, '값표가 없는 게임에는 표시가 없다');
    assert.match(await page.$eval('#ar-host .ar-iap-range', e => e.textContent), /^0\.5~1\.5.RVN$/);
    assert.ok(await wide(page) <= 1);
    await page.$eval('#ar-host', e => e.scrollIntoView()); await shot(page, `1-cards-${width}-${theme}`);
    await enter(page, 'star-run');
    await page.waitForSelector('#ar-host .ar-iap-list li');
    assert.match(await page.$eval('#ar-host .ar-iap-list', e => e.textContent), /게임 안에서 살 것 2개.*황금 칼1\.5.RVN.*Level 20\.5.RVN/);
    await shot(page, `2-game-${width}-${theme}`);
    const g = await play(page);
    assert.equal(await own(g), 'NOT ');
    await buy(g);
    await page.waitForSelector('.pc-wrap [data-pc-go]');
    assert.equal(await page.$eval('.pc-wrap [data-pc-go]', b => b.disabled), true, '뜨자마자는 잠겨 있다(연타 막기)');
    const text = (await page.$eval('.pc-wrap', e => e.innerText)).replace(/ /g, ' ');
    for (const re of [/게임 안에서 사기/, /게임 이름\s+Star Run/, /황금 칼/, /1\.5 RVN/, /이용료 1%\(0\.015 RVN\) 포함 · 판매자 1\.485 RVN/, /네트워크 수수료/, /모두 보낼 금액/, /되돌릴 수 없어요/, /되살리지 못할 수 있어요/]) assert.match(text, re);
    assert.ok(text.includes(seller));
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
    assert.deepEqual([p.itemId, p.priceAtoms, p.title, p.payTo, p.docCid, p.docHash], ['gold-sword', '150000000', '황금 칼', seller, cidOf(1), A.arcadeDocHash(G.free)]);
    assert.match(await page.$eval('#ar-host [data-ar-coin]', e => e.textContent), /샀어요\. 게임에서 바로 열려요/);
    await page.waitForFunction(() => /황금 칼샀어요/.test(document.querySelector('#ar-host .ar-iap-list').textContent));
    await page.$eval('#ar-host [data-ar-stage]', e => e.scrollIntoView()); await shot(page, `4-bought-${width}-${theme}`);
    await click(page, '#ar-host [data-ar-close]');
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
  assert.match(await page.$eval('#ar-host .ar-big', e => e.textContent), /^1.RVN 한 판$/);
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
  await page.click('.pc-wrap [data-pc-go]');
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
  assert.match(await page.$eval('#ar-host .ar-page', e => e.textContent), /첫 판은 무료예요.*첫 판 무료로 해 보기/);
  assert.deepEqual(await twoLine(page), []); await shot(page, `9-first-${width}-${theme}`);
  const g = await play(page);
  assert.ok((await answer(g, await credit(g))).credit, '첫 판을 바로 준다');
  assert.equal(await page.$('.pc-wrap'), null); assert.equal(await plays(page), 0);
  assert.match(await page.$eval('#ar-host .ar-big', e => e.textContent), /^1.RVN 한 판$/);
  assert.equal(await page.$eval('#ar-host [data-ar-play]', e => e.textContent), '게임 열기');
  assert.doesNotMatch(await page.$eval('#ar-host .ar-page', e => e.textContent), /첫 판/);
  await sleep(1600);
  const n = await credit(g); await page.waitForSelector('.pc-wrap [data-pc-stop]'); assert.equal(await plays(page), 0);
  await page.click('.pc-wrap [data-pc-stop]'); assert.equal((await answer(g, n)).reason, 'declined');
  await page.$eval('#ar-host .ar-page', e => e.scrollIntoView()); await shot(page, `10-first-used-${width}-${theme}`);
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

test('한 판 결제: 결과를 모르면 안내하고 한 판을 주지 않는다 · 앞서 낸 것이 확인되면 다시 내지 않았다고 말한다 · 문서가 말하지 않은 게임은 첫 판도 묻는다', async () => {
  let page = await open({ fail: 'SENT_UNKNOWN: 전달됐는지 확인하지 못했어요.', firstUsed: [`${seller}/moon-dash`] });
  await enter(page, 'moon-dash'); let g = await play(page);
  assert.equal(await page.evaluate(() => window.__calls.filter(c => c[0] === 'arcade_play_check').length), 1, '열 때 앞선 결제를 먼저 찾아 본다');
  let n = await credit(g); await page.waitForSelector('.pc-wrap [data-pc-go]'); await page.click('.pc-wrap [data-pc-go]');
  assert.equal((await answer(g, n)).reason, 'failed');
  assert.match(await page.$eval('#ar-host [data-ar-coin]', e => e.textContent), /다시 내지 말고.*다음 「한 판 넣기」 때 다시 내지 않고/);
  await page.__done();
  page = await open({ firstUsed: [`${seller}/moon-dash`] }); await page.evaluate(() => { window.__replay = true; });
  await enter(page, 'moon-dash'); g = await play(page); n = await credit(g);
  await page.waitForSelector('.pc-wrap [data-pc-go]'); await page.click('.pc-wrap [data-pc-go]');
  assert.ok((await answer(g, n)).credit); assert.match(await page.$eval('#ar-host [data-ar-step]', e => e.textContent), /앞서 낸 한 판으로 시작해요/);
  await page.__done();
  const doc = docOf('pay-only', 'Pay Only', '100000000', { assetName: 'RVLT/TESTARCADE#PAY', x: { arcade: { mode: 'solo', network: 'none', minutes: 3 } } }, false);
  page = await open({ sources: { assets: [{ name: 'RVLT/TESTARCADE#PAY', ipfsHash: cidOf(4) }], docs: { [cidOf(4)]: b64(A.encodeArcadeProduct(doc)) } } });
  assert.equal(await page.$$eval('#ar-host .ar-ff', l => l.length), 0);
  await enter(page, 'pay-only'); g = await play(page).catch(() => null);
  g ??= await (await page.$('#ar-host iframe.ar-frame')).contentFrame();
  await credit(g); await page.waitForSelector('.pc-wrap [data-pc-go]'); assert.equal(await plays(page), 0);
  await page.__done();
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
  await g.waitForFunction(() => document.getElementById('own').textContent === 'NOT failed');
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
    await put(page, 0, '[data-it-title]', 'Gold Sword'); await put(page, 0, '[data-it-price]', '1.5');
    await put(page, 1, '[data-it-title]', '두 번째 판'); await put(page, 1, '[data-it-price]', '0');
    assert.deepEqual(await page.$$eval('[data-it-id]', l => l.map(e => e.value)), ['gold-sword', 'item-2']);
    await click(page, '#ar-host [data-up-review]');
    assert.match(await page.$eval('[data-it-say]', e => e.textContent), /2번째 줄: 값은 0보다 커야 해요/);
    assert.equal(await page.$('#ar-host [data-up-go]'), null);
    await shot(page, `5-table-error-${width}-${theme}`);
    await put(page, 1, '[data-it-price]', '0.5');
    await click(page, '#ar-host .ar-items-dev > summary');
    assert.deepEqual(await twoLine(page), []); assert.ok(await wide(page) <= 1, `가로 넘침 ${await wide(page)}`);
    await page.$eval('#ar-host .ar-items', e => e.scrollIntoView()); await shot(page, `6-table-${width}-${theme}`);
    await click(page, '#ar-host [data-up-review]'); await page.waitForSelector('#ar-host [data-up-go]');
    assert.match(await page.$eval('#ar-host .ar-confirm', e => e.textContent), /게임 안에서 팔 것2개 · 0\.5~1\.5.RVNGold Sword 1\.5.RVN · 두 번째 판 0\.5.RVN/);
    await shot(page, `7-upload-confirm-${width}-${theme}`);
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
  assert.doesNotMatch((await page.$eval('.pc-wrap', e => e.innerText)).replace('황금 칼', ''), /[가-힣]/); await page.__done();
});
