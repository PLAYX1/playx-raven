// 데스크탑 곡 팔기 실제 Chrome 시험 — 시험용 빌드(VITE_RV_SONG_SELL_TEST=1, 출하 빌드는 이 값을 주지 않는다) · 가짜 Rust(시험 키만 · 네트워크·노드·IPFS 없음).
// 곡 놓기 → 카드 → 권리 확인 안 켜면 도장 단추 잠김(서명 0) → 도장 → 「도장 찍는 중」 → 올리기+다시 읽기 뒤 도장 착지 → 「도장 완료 · 장터에 올라감」·알림 → 「팔리면 어떻게 보낼까요」.
// 올리기 실패 뒤 다시 누름(서버에 하나) · 움직임 줄이기 · 1440·400 너비 · 금지어 · 단추 한 줄. 사진 = RV_SONG_SELL_SHOTS 폴더(없으면 임시 폴더).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';
import { musicScene } from './fixtures/market-music-scene.mjs';
import { world, sell, SHOP as BUY_SHOP } from './fixtures/product-buy-world.mjs';
import { shelfScene, gamesScene, makeProduct, makeNote, TALK, USED } from './fixtures/market-shelf-scene.mjs';

globalThis.navigator ??= { language: 'ko' };
const root = resolve(import.meta.dirname, '..');
const built = await build({ entryPoints: [join(root, 'scripts/fixtures/song-sell-entry.ts')], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.txt': 'text' } });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const S = mod.exports;
// 장터 「노래」 칸 장면을 만드는 부품(scripts/fixtures/market-music-entry.ts).
const builtM = await build({ entryPoints: [join(root, 'scripts/fixtures/market-music-entry.ts')], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.txt': 'text' } });
const modM = { exports: {} };
new Function('require', 'exports', 'module', builtM.outputFiles[0].text)(createRequire(import.meta.url), modM.exports, modM);
const M = modM.exports;
// 장터 목록 알림(scripts/fixtures/product-announce-entry.ts) · 게임 카드(arcade-entry.ts) — 장터 화면을 실제처럼 채우는 데만 쓴다.
const bundle = async name => { const b = await build({ entryPoints: [join(root, `scripts/fixtures/${name}.ts`)], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.txt': 'text' } }); const m = { exports: {} }; new Function('require', 'exports', 'module', b.outputFiles[0].text)(createRequire(import.meta.url), m.exports, m); return m.exports; };
const B = await bundle('product-buy-entry'), A = await bundle('product-announce-entry'), GAMES = gamesScene(await bundle('arcade-entry')), AUTHOR = A.pubOf(TALK).slice(2);
const hex = b => Buffer.from(b).toString('hex');
const sha = b => createHash('sha256').update(b).digest('hex');
const SHOP = Uint8Array.from(Buffer.from('11'.repeat(32), 'hex'));
const SHOP_PUB = S.compressedPubHex(SHOP);
const PAY_TO = S.sellerAddressOf(S.compressedPubHex(Uint8Array.from(Buffer.from('33'.repeat(32), 'hex'))));
const FORBIDDEN = ['열쇠', '스트리밍', '에스크로', '보장', '보호', '안전', '수익', '투자', '시세'];

function wav(seconds = 3, rate = 8000) {
  const n = seconds * rate, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin(i / 7) * Math.sin(i / 2000)), 44 + i * 2);
  return b;
}

/** 가짜 Rust 하나(창 하나마다 새로). 서명 = storesign.rs 와 같은 다이제스트 · compact hex. 올리기 = 서명 다시 확인 + 판 해시로 담기.
 *  등록 = register_desk_product 규칙(같은 상품·같은 판에 다른 글 거절) · 자동 보내기 상태 = st.autoOn(실제 값 — 화면은 이것만 따른다). */
const announceSig = (id, author) => { const d = S.signMessageDigest(A.announceMessage(id, author)), raw = S.signDigestWithKeyForTest(d, SHOP); return { sig: raw instanceof Uint8Array ? hex(raw.subarray(0, 64)) : raw.r.toString(16).padStart(64, '0') + raw.s.toString(16).padStart(64, '0'), digest: hex(d) }; };
function fakeRust(opts = {}) {
  const st = { signs: 0, sessions: new Map(), stored: new Map(), keys: new Map(), products: [], server: new Map(), byId: new Map(), publishes: 0, failPublish: opts.failPublish ?? 0, publishDelay: opts.publishDelay ?? 700, autoOn: opts.autoOn ?? false, queue: null, dropped: [],
    talk: opts.talk === undefined ? AUTHOR : opts.talk, relay: opts.relay ?? 'ok', notes: opts.shelf?.notes ?? [], docs: opts.shelf?.docs ?? {}, myNotes: [], announces: [], accepted: [],
    inbox: [], open: [], txs: new Map(), files: new Map(), readbackOff: opts.readbackOff ?? false, unregisters: 0 };
  const W = opts.world, pub = opts.publicFiles ?? {};
  async function call(cmd, a) {
    if (cmd === 'product_public_file') { const f = pub[a.productId]?.[a.what === 'image' ? a.index ?? 0 : 'preview']; if (!f) throw new Error('없음'); return { mime: a.what === 'image' ? 'image/png' : 'audio/wav', data: Buffer.from(f).toString('base64') }; }
    if (cmd === 'product_orders_read' && !W) return null;
    if (W && (/^product_(buy|orders?|key|door|file)_/.test(cmd) || cmd === 'market_chain_tip' || (/^lock_secret_/.test(cmd) && /^b\./.test(a.name)) || (cmd === 'product_announce_doc' && W.items.some(x => x.v.productId === a.productId)))) { if (opts.slowSend && cmd === 'product_buy_send') await new Promise(r => setTimeout(r, opts.slowSend)); return W.invoke(cmd, a); }
    switch (cmd) {
      case 'store_key_info': return { store_key: SHOP_PUB };
      case 'store_sign_doc': {
        if (a.kind === 'product-announce') { (st.bindSigns ??= []).push(a.body); const x = announceSig(a.body.productId, a.body.author); return { ...x, store_key: SHOP_PUB }; }
        st.signs++;
        if (a.body.seller !== SHOP_PUB) throw new Error('이 가게 열쇠의 문서가 아니에요.');
        const d = S.signMessageDigest(S.productSigningMessage(a.body)), raw = S.signDigestWithKeyForTest(d, SHOP);
        const sig = raw instanceof Uint8Array ? hex(raw.subarray(0, 64)) : raw.r.toString(16).padStart(64, '0') + raw.s.toString(16).padStart(64, '0');
        // 장터 목록 알림까지 같은 확인 한 번으로(Rust sign_doc_flow_as) — 상품 번호는 몸통에서 다시 계산한다.
        const more = a.announce ? announceSig(A.productIdOf(a.body), a.announce) : null;
        return { sig, digest: hex(d), store_key: SHOP_PUB, ...(more ? { announce: more } : {}) };
      }
      case 'song_sell_door': if (!AUTHOR) throw new Error('창구'); return AUTHOR;
      case 'product_announce_me': return { author: st.talk };
      case 'product_announce_list': return st.notes;
      case 'product_announce_mine': return st.myNotes;
      case 'product_announce_products': return [...st.byId.keys(), ...st.accepted];
      case 'product_announce_doc': { const d = st.docs[a.productId]; return typeof d === 'number' ? { status: d } : d ? { status: 200, doc: d } : { status: 404 }; }
      case 'product_announce_publish': {
        if (st.relay !== 'ok') throw new Error(st.relay);
        const at = Math.max(Math.floor(Date.now() / 1000), (a.after ?? 0) + 1), status = a.tags.find(t => t[0] === 'status')[1];
        st.announces.push({ status, tags: a.tags }); return { at, eventId: 'e'.repeat(64) };
      }
      case 'arcade_catalog_sources': return GAMES;
      case 'auction_list': return JSON.stringify({ rows: [], serverTime: Date.now() });
      case 'used_browse': return USED;
      case 'plugin:opener|open_url': (st.opened ??= []).push(a.url); return null;
      case 'work_pay_address': return { address: PAY_TO, label: `song:${a.key}`, made: true };
      case 'song_sell_store': {
        const b = a.body;
        if (b.action === 'start') { const id = 's' + st.sessions.size; st.sessions.set(id, { kind: b.kind, mime: b.mime, size: b.size, sha: b.sha256, parts: [] }); return { status: 200, body: { ok: true, id, chunkBytes: 32768 } }; }
        if (b.action === 'chunk') { st.sessions.get(b.id).parts.push(Buffer.from(b.data, 'base64')); return { status: 200, body: { ok: true } }; }
        if (b.action === 'finish') { const s = st.sessions.get(b.id); s.bytes = Buffer.concat(s.parts); return { status: 200, body: { ok: true, id: b.id, status: 'working' } }; }
        if (b.action === 'status') { const s = st.sessions.get(b.id); const cid = s.kind === 'public' ? S.cidV1RawOf(sha(s.bytes)) : 'bafkrei' + sha(s.bytes).slice(0, 52); if (s.kind === 'public') st.open.push({ mime: s.mime, bytes: s.bytes }); st.stored.set(cid, s.bytes); return { status: 200, body: { ok: true, status: 'done', cid, urls: [`https://desk-7.tail1a2b.ts.net/ipfs/${cid}`], sha256: sha(s.bytes), size: s.bytes.length } }; }
        if (b.action === 'drop') { if (st.products.some(p => p.doc.includes(b.cid))) return { ok: false, dropped: false }; st.stored.delete(b.cid); st.dropped.push(b.cid); return { ok: true, dropped: true }; }
        return { status: 200, body: { ok: true } };
      }
      case 'lock_secret_get': return { hex: st.keys.get(a.name) ?? null };
      case 'lock_secret_put': { const old = st.keys.get(a.name); if (old && old !== a.hex) throw new Error('EXISTS:'); st.keys.set(a.name, a.hex); return { ok: true, created: !old }; }
      case 'song_sell_register': {
        if (!st.keys.has(`p.${a.productId}`)) throw new Error('no key');
        const old = st.products.find(p => p.productId === a.productId);
        if (old && old.doc !== a.doc) throw new Error('이 상품에는 이미 다른 문서가 있어요. 바꾸지 않았어요.');
        if (!old) st.products.push({ productId: a.productId, doc: a.doc, linkId: 'desk' });
        return { ok: true, fresh: !old };
      }
      case 'song_sell_unregister': {
        st.unregisters++;
        if (st.byId.has(a.productId)) return { result: 'published' };
        const n = st.products.length; st.products = st.products.filter(p => p.productId !== a.productId);
        return { result: st.products.length < n ? 'removed' : 'unknown' };
      }
      case 'song_sell_publish': {
        st.publishes++;
        await new Promise(r => setTimeout(r, st.publishDelay));
        if (st.failPublish > 0) { st.failPublish--; return { status: 503, body: { ok: false, error: 'unavailable' } }; }
        if (st.lostPublish > 0) { st.lostPublish--; return { status: 0, body: null }; }
        const v = S.verifyProductLock(a.doc); const h = S.productDocHash(a.doc);
        st.server.set(h, JSON.stringify(a.doc)); st.byId.set(v.productId, h);
        return { status: 200, body: { ok: true, kind: 'product', id: v.productId, tip: h, inserted: 1 } };
      }
      case 'song_sell_readback': {
        if (st.readbackOff) return { status: 0 };
        if (st.readbackNoLink) return { status: 200 };
        const doc = st.server.get(a.hash); if (!doc) return { status: 404 };
        const v = S.verifyProductLock(JSON.parse(doc)); return { status: 200, productId: v.productId, tipHash: v.docHash };
      }
      case 'auto_deliver_state': return { on: st.autoOn, queue: st.queue, inbox: st.inbox, products: st.products };
      case 'auto_deliver_inbox_drop': { const n = st.inbox.length; st.inbox = st.inbox.filter(x => !a.ids.includes(x.id)); return n - st.inbox.length; }
      case 'lock_tx_info': { if (st.txDelay) await new Promise(r => setTimeout(r, st.txDelay)); const tx = st.txs.get(a.txid); return tx ?? null; }
      case 'creator_dropped_read': { if (st.readDelay?.[a.root]) await new Promise(r => setTimeout(r, st.readDelay[a.root])); const b = st.files.get(a.root); if (!b) throw new Error('방금 창에 놓은 파일·폴더만 읽을 수 있어요.'); return { size: b.length, data: Buffer.from(b).toString('base64') }; }
      case 'auto_deliver_store': st.queue = a.queue; return null;
      case 'chain_overview': if (st.chain === null) throw new Error('노드 없음'); return st.chain ?? { blocks: S.EMBEDDED_FEE_TRACK_LAUNCH_HEIGHT + 9, synced: true };
      // 12-17 장터 「노래」 칸(scripts/fixtures/market-music-scene.mjs)
      case 'market_browse': return (opts.scene?.listings ?? []).filter(l => !a.category || l.category === a.category);
      case 'market_my_listings': return [];
      case 'market_music_listings': return opts.scene?.rows ?? [];
      case 'market_song_catalog': return { version: 1, songs: [] };
      case 'market_chart_address': st.chartReads = (st.chartReads ?? 0) + 1; return opts.scene.book(a.address);
      case 'swap_take_listing': (st.takes ??= []).push(a.broadcast); if (a.broadcast) return { txid: 'f'.repeat(64) }; return { check: { asset: a.listing.asset, amount: 1, price: 3, fee: 0.03, total: 3.03 }, take: { fee: 0.01 } };
      case 'auto_deliver_set': st.autoSet = true; st.autoOn = a.on; return a.on;
      case 'wallet_balance': return opts.unknownBalance ? {} : { confirmed: 25 - (W?.disk.ledger.filter(e => e.state === 'sent').reduce((sum, e) => sum + Number(e.total), 0) ?? 0) / 1e8 };
      case 'rvn_rate': return { rate: opts.rate };
      case 'received_file_save': (st.saved ??= []).push({ name: a.name, ext: a.ext, size: Buffer.from(a.data, 'base64').length }); return st.saveNo ? null : { saved: st.saved.length, size: 1 };
      case 'received_file_reveal': (st.revealed ??= []).push(a.saved); return null;
    }
    return undefined;
  }
  return { st, call };
}
const EXTRA = ['rvn_rate', 'store_key_info', 'store_sign_doc', 'work_pay_address', 'song_sell_store', 'lock_secret_get', 'lock_secret_put', 'song_sell_register', 'song_sell_unregister', 'song_sell_publish', 'song_sell_readback', 'auto_deliver_state', 'auto_deliver_store', 'auto_deliver_set', 'auto_deliver_inbox_drop', 'lock_tx_info', 'creator_dropped_read', 'chain_overview',
  'auction_list', 'market_browse', 'market_my_listings', 'market_music_listings', 'market_song_catalog', 'market_chart_address', 'swap_take_listing',
  'product_public_file', 'product_orders_read', 'product_order_put', 'product_order_sign', 'product_order_claim', 'product_order_drop', 'product_file_held', 'received_file_save', 'received_file_reveal', 'wallet_balance', 'product_key_probe', 'product_door_query', 'product_door_publish', 'product_file_probe', 'product_file_keep', 'product_file_get', 'product_file_read', 'market_chain_tip',
  ...['prepare', 'cancel', 'sign', 'send', 'resend', 'ledger', 'confirmations', 'kept_doc', 'done'].map(x => `product_buy_${x}`), 'song_sell_door', 'product_announce_me', 'product_announce_list', 'product_announce_mine', 'product_announce_products', 'product_announce_doc', 'product_announce_publish', 'arcade_catalog_sources', 'used_browse', 'plugin:opener|open_url'];
/** 시험 자리(song-sell-flag songSellTestFee): 높이를 모르는 실린 서명 일정(정산 줄은 숫자 없음). 출하 빌드에는 이 자리가 없다.
 *  fee: null = 출하 길(실린 서명 일정 + 가짜 노드 chain_overview 높이) · { unverified: true } = 확인 전 일정. */
const TEST_FEE = {};

let work, dist, browser, server, origin, shots, songFile, songFile2, badFile, zeroFile, brokenFile;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-song-sell-'));
  shots = process.env.RV_SONG_SELL_SHOTS || join(work, 'shots'); mkdirSync(shots, { recursive: true });
  dist = join(work, 'dist');
  execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--mode', 'song-sell-test', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, VITE_RV_SONG_SELL_TEST: '1' } });
  songFile = join(work, '밤의신호.wav'); writeFileSync(songFile, wav(3));
  songFile2 = join(work, '새벽_신호.wav'); writeFileSync(songFile2, wav(2));
  zeroFile = join(work, '빈소리.wav'); writeFileSync(zeroFile, wav(0));
  brokenFile = join(work, '깨진.wav'); writeFileSync(brokenFile, Buffer.from('RIFF\x04\x00\x00\x00WAVE'));
  badFile = join(work, '문서.wav'); writeFileSync(badFile, Buffer.from('%PDF-1.4 not audio'));
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.wasm': 'application/wasm', '.txt': 'text/plain' };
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
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: join(work, 'profile'), args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'] });
});
after(async () => { await browser?.close(); server?.close(); if (work && !process.env.RV_KEEP_WORK) rmSync(work, { recursive: true, force: true }); });

async function openPage({ width, height = 900, rust, reduced = false, fee = TEST_FEE, theme = 'dark', colorScheme = null, enter = true, ask = false }) {
  await browser.defaultBrowserContext().overridePermissions(origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  if (reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  if (colorScheme) await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: colorScheme }]);
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.exposeFunction('__ssRust', async (cmd, args) => JSON.stringify((await rust.call(cmd, JSON.parse(args))) ?? null));
  await page.evaluateOnNewDocument(installFixture, { theme, sales: false, seller: true });
  // 「파일을 어떻게 보낼까요」를 이미 답한 컴퓨터(ask: true 인 시험만 처음부터).
  if (!ask) await page.evaluateOnNewDocument(() => { try { localStorage.setItem('rv-sell-send-asked', '1'); } catch { /* 빈 문서 */ } });
  if (fee) await page.evaluateOnNewDocument(f => { window.__ssTestFee = f; }, fee);
  await page.evaluateOnNewDocument(extra => {
    const base = window.__TAURI_INTERNALS__.invoke;
    window.__events = {};
    const wrap = async (cmd, args, o) => {
      if (cmd === 'plugin:event|listen') window.__events[args.event] = args.handler;
      if (extra.includes(cmd)) { const r = await window.__ssRust(cmd, JSON.stringify(args ?? {})); return JSON.parse(r); }
      return base(cmd, args, o);
    };
    window.__TAURI_INTERNALS__.invoke = wrap; window.__TAURI__.core.invoke = wrap;
  }, EXTRA);
  await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('creator-open'), { timeout: 20000 });
  await new Promise(r => setTimeout(r, 600));
  if (!enter) return { page, errors };
  await page.evaluate(() => document.getElementById('creator-open').click());
  await enterSongSell(page);
  return { page, errors };
}
/** 「내 상품 올리기」(기본 = 끌어놓기 모드)에서 입구 단추를 **보이는 채로** 사람처럼 누른다(아스트라 P1: 예전엔 숨은 단추를 코드로 눌렀다). */
async function enterSongSell(page) {
  await page.waitForFunction(() => { const b = document.getElementById('ss-open'); return b && b.offsetParent !== null && b.getBoundingClientRect().height > 0; }, { timeout: 10000 });
  assert.equal(await page.$eval('#page-creator', e => e.dataset.mode ?? 'drop'), 'drop', '기본 모드에서');
  await page.$eval('#ss-open', b => b.scrollIntoView({ block: 'center' }));
  await page.click('#ss-open');
  await page.waitForSelector('#page-song-sell.on #ss-go', { timeout: 20000 });
}
const shot = (page, name) => page.screenshot({ path: join(shots, name.replace(/\.png$/, '-r7.png')), fullPage: false });
const textOf = (page, sel) => page.$eval(sel, e => e.textContent.trim());
const rectOf = (page, sel) => page.$eval(sel, e => { const r = e.getBoundingClientRect(); return { top: r.top + window.scrollY, left: r.left + window.scrollX, w: r.width, h: r.height, cx: r.left + window.scrollX + r.width / 2, cy: r.top + window.scrollY + r.height / 2 }; });
async function noOverflowAndOneLineButtons(page, width) {
  const r = await page.evaluate(() => {
    const host = document.getElementById('page-song-sell');
    const seen = e => (e.checkVisibility ? e.checkVisibility() : e.offsetParent !== null);
    const buttons = [...host.querySelectorAll('button')].filter(seen);
    const wrapped = buttons.filter(b => getComputedStyle(b).whiteSpace !== 'nowrap').map(b => b.textContent.trim());
    // 글자가 두 줄로 갈라졌나(단추 높이가 아니라 글자 줄 수를 센다).
    const lines = b => {
      // 글자 마디(텍스트 노드)의 줄만 센다 — 감싼 span 상자의 위치는 글자 줄과 몇 px 다를 수 있다.
      const tops = [], w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) { if (!n.textContent.trim()) continue; const r = document.createRange(); r.selectNodeContents(n); for (const x of r.getClientRects()) if (x.width > 0 && x.height > 0) tops.push(x.top); }
      tops.sort((a, b) => a - b);
      return tops.reduce((k, t, i) => k + (i && t - tops[i - 1] > 6 ? 1 : 0), tops.length ? 1 : 0);
    };
    const tall = [...buttons].filter(b => b.textContent.trim() && lines(b) > 1).map(b => b.textContent.trim());
    // 보내는 방식 설명: 잘리지 않는다(가로·세로 모두).
    const cut = [...host.querySelectorAll('.ss-delivery p, .ss-mine p, .ss-mine-what span')].filter(seen)
      .filter(e => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1).map(e => e.textContent.trim().slice(0, 30));
    return { sw: document.documentElement.scrollWidth, wrapped, tall, cut, text: host.innerText };
  });
  assert.ok(r.sw <= width + 1, `가로 넘침 ${r.sw} > ${width}`);
  assert.deepEqual(r.wrapped, [], '단추 글자 줄바꿈 허용');
  assert.deepEqual(r.tall, [], '단추 글자가 두 줄');
  assert.deepEqual(r.cut, [], '보내는 방식 설명이 잘림');
  for (const w of FORBIDDEN) assert.ok(!r.text.includes(w), `화면에 「${w}」`);
}
const fieldsLocked = page => page.evaluate(() => ({
  title: document.getElementById('ss-title').readOnly, price: document.getElementById('ss-price').readOnly, intro: document.getElementById('ss-intro').readOnly,
  rights: document.getElementById('ss-rights').disabled, file: document.getElementById('ss-file').disabled,
  chips: [...document.querySelectorAll('#page-song-sell .ss-chip')].every(c => c.disabled),
}));
const ALL_LOCKED = { title: true, price: true, intro: true, rights: true, file: true, chips: true };
async function addSong(page, file = songFile, price = '5') {
  await (await page.$('#ss-file')).uploadFile(file);
  await page.waitForFunction(() => !document.getElementById('ss-filled').hidden);
  if (price !== null) { await page.$eval('#ss-price', e => { e.value = ''; }); await page.type('#ss-price', price); }
  await page.waitForFunction(() => document.querySelectorAll('#ss-wave i').length > 0);
  await page.waitForFunction(() => !document.getElementById('ss-problems').textContent.includes('곡을 읽는 중'));
}

test('1440: 놓기 → 카드 → 권리 이유 → 도장(누르면 칸 잠김 · 마지막 자리 먼저 · 인장 안 움직임 · 사진 0·120·340·1000·1480ms) → 올라감 → 보내는 방식(실제 꺼짐) → 다음 곡', async () => {
  const rust = fakeRust({ publishDelay: 900 });
  const { page, errors } = await openPage({ width: 1440, rust });
  await shot(page, 'ss-1440-01-drop.png');
  // 곡이 아닌 파일은 받지 않는다.
  await (await page.$('#ss-file')).uploadFile(badFile);
  await page.waitForFunction(() => document.getElementById('ss-say').textContent.length > 0);
  assert.equal(await page.$eval('#ss-filled', e => e.hidden), true);
  await addSong(page);
  await page.$eval('#ss-title', e => { e.value = '밤의 신호'; e.dispatchEvent(new Event('input')); });
  await page.type('#ss-intro', '고요한 창가 위로 밤의 공기가 내려앉아');
  assert.equal(await page.$$eval('#ss-wave i', l => l.length), 52, '촘촘한 파형');
  assert.equal(await page.$$eval('#ss-wave i[data-h="10"]', l => l.length) >= 1, true, '가장 큰 봉우리에 맞춰 늘림');
  // 권리 확인 전: 단추 잠김 + 바로 위에 이유 · 억지로 눌러도 서명 0.
  assert.equal(await page.$eval('#ss-go', b => b.disabled), true);
  assert.equal(await page.$eval('#ss-gate', e => !e.hidden && e.offsetParent !== null), true, '잠긴 이유');
  const gate = await rectOf(page, '#ss-gate'), go = await rectOf(page, '#ss-go');
  assert.ok(gate.top < go.top, '이유는 단추 위');
  assert.equal(await textOf(page, '#ss-sum-fee'), '0.05 RVN (1%)', '정산 줄 — 문서 상한만');
  assert.equal(await textOf(page, '#ss-sum-get'), '4.95 RVN', '받을 금액 = 상한으로 잰 가장 적은 값 + 까닭');
  await page.$eval('#ss-go', b => { b.disabled = false; b.click(); });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(rust.st.signs, 0, '권리 확인 없이는 서명 안 함');
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'ss-1440-02-card.png');
  await noOverflowAndOneLineButtons(page, 1440);
  await page.click('#ss-rights');
  assert.equal(await page.$eval('#ss-go', b => b.disabled), false);
  assert.equal(await page.$eval('#ss-gate', e => e.hidden), true);
  await shot(page, 'ss-1440-03-ready.png');
  await page.click('#ss-go');
  // 누른 순간부터 칸이 잠긴다(서명한 값 = 보이는 값).
  await page.waitForFunction(() => document.getElementById('ss-say').textContent.includes('올리는 중'));
  assert.deepEqual(await fieldsLocked(page), ALL_LOCKED, '도장 중 칸 잠김');
  await page.$eval('#ss-price', e => { e.value = '12.5'; e.dispatchEvent(new Event('input')); });   // 억지로 바꿔도 서명값·보이는 값은 5
  assert.equal(await page.$eval('#ss-price', e => e.value), '5', '잠긴 동안 보이는 값은 누른 때 값');
  assert.equal(await textOf(page, '#ss-sum-price'), '5 RVN');
  assert.doesNotMatch(await textOf(page, '#ss-confirm-title'), /^올렸어요$/);
  await shot(page, 'ss-1440-04-stamping-wait.png');
  // 도장 움직임: 시작 순간 멈춰 놓고 0·120·340ms 를 정확히 찍는다. 이때 이미 마지막 자리(접힌 카드 + 아래 보내는 방식).
  await page.waitForSelector('#ss-confirm.ss-stamping', { timeout: 20000 });
  await page.evaluate(() => document.getAnimations().forEach(a => a.pause()));
  assert.equal(rust.st.server.size, 1, '도장 움직임은 올리기·다시 읽기가 끝난 뒤에만');
  assert.equal(await page.$eval('#ss-delivery', e => !e.hidden), true, '보내는 방식 카드가 먼저 자리에');
  const confirmAt = await rectOf(page, '#ss-confirm'), sealAt = await rectOf(page, '#ss-head-seal'), deliveryAt = await rectOf(page, '#ss-delivery');
  assert.ok(deliveryAt.top > confirmAt.top, '보내는 방식 카드는 확인 카드 아래');
  // 네온 7차: 착지 링 규칙이 살아 있다(남는 「}」가 .ss-ring 을 지웠던 회귀).
  assert.deepEqual(await page.$eval('#ss-confirm .ss-ring', e => { const c = getComputedStyle(e); return [c.position, c.borderTopStyle, c.animationName]; }), ['absolute', 'solid', 'ss-ring']);
  // 도장 비행 중: 상태 글 = 지금 하는 일 · [내용 보기]는 눌리지 않음.
  assert.equal(await textOf(page, '#ss-confirm-sub'), '내 가게 이름으로 올리고 있어요');
  assert.equal(await page.$eval('#ss-peek', e => getComputedStyle(e).pointerEvents), 'none', '도장 중 [내용 보기] 잠금');
  for (const ms of [0, 120, 340, 600, 760]) {
    await page.evaluate(t => document.getAnimations().forEach(a => { a.currentTime = t; }), ms);
    assert.doesNotMatch(await textOf(page, '#ss-confirm-title'), /^올렸어요$/, `${ms}ms 에는 아직 완료 아님`);
    // 아스트라 P2: 내려앉는 도장(착지 180ms~안착 전)이 「도장 찍는 중 · 내 서명을 찍고 있어요」 글을 가리지 않는다.
    if (ms >= 120 && ms <= 340) {   // (나머지 시각은 아래 「도장 비행 전체」 검사)
      const hit = await page.evaluate(() => {
        const w = document.querySelector('#ss-confirm .ss-wax svg').getBoundingClientRect();
        return ['ss-confirm-title', 'ss-confirm-sub'].map(id => { const r = document.createRange(); r.selectNodeContents(document.getElementById(id)); const t = r.getBoundingClientRect(); return t.right > w.left + 6 && t.left < w.right - 6 && t.bottom > w.top + 6 && t.top < w.bottom - 6 ? id : null; }).filter(Boolean);
      });
      assert.deepEqual(hit, [], `${ms}ms 도장이 상태 글을 가림`);
    }
    await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
    await shot(page, `ss-1440-stamp-${String(ms).padStart(4, '0')}ms.png`);
  }
  // 아스트라 P2(5차): 착지부터 인장 자리로 돌아갈 때까지(120~880ms) 어느 순간에도 상태 글을 가리지 않는다.
  const hits = [], doubles = [], outs = [];
  for (let ms = 120; ms <= 880; ms += 20) {
    await page.evaluate(t => document.getAnimations().forEach(a => { a.currentTime = t; }), ms);
    const h = await page.evaluate(() => {
      const wax = document.querySelector('#ss-confirm .ss-wax');
      if (Number(getComputedStyle(wax).opacity) < 0.1) return [];
      const w = wax.querySelector('svg').getBoundingClientRect(), pad = Math.min(w.width, w.height) * 0.12;
      return ['ss-confirm-title', 'ss-confirm-sub'].filter(id => { const r = document.createRange(); r.selectNodeContents(document.getElementById(id)); const t = r.getBoundingClientRect(); return t.right > w.left + pad && t.left < w.right - pad && t.bottom > w.top + pad && t.top < w.bottom - pad; });
    });
    if (h.length) hits.push(`${ms}:${h.join(',')}:` + await page.evaluate(() => { const w = document.querySelector('#ss-confirm .ss-wax svg').getBoundingClientRect(); const r = document.createRange(); r.selectNodeContents(document.getElementById('ss-confirm-title')); const t = r.getBoundingClientRect(); return JSON.stringify([w.left, w.top, w.right, w.bottom, t.left, t.top, t.right, t.bottom].map(Math.round)); }));
    // 네온 P2(6차): 쌍도장 없음(제목 옆 인장이 켜질 때 날아오는 도장은 이미 그 자리에 있거나 사라짐) · 금고 테두리 밖으로 안 나감.
    const v = await page.evaluate(() => {
      const wax = document.querySelector('#ss-confirm .ss-wax'), seal = document.getElementById('ss-head-seal'), grid = document.querySelector('#page-song-sell .ss-grid');
      const wo = Number(getComputedStyle(wax).opacity), so = Number(getComputedStyle(seal).opacity);
      const w = wax.querySelector('svg').getBoundingClientRect(), sr = seal.getBoundingClientRect(), g = grid.getBoundingClientRect();
      const apart = Math.hypot((w.left + w.width / 2) - (sr.left + sr.width / 2), (w.top + w.height / 2) - (sr.top + sr.height / 2));
      return { double: wo > 0.3 && so > 0.5 && apart > 6, out: wo > 0.1 && w.top + w.height * 0.1 < g.top };   // (처음 위에서 내려오는 0~200ms 는 원래 금고 위에서 떨어지는 모습 — 돌아가는 길만 본다)
    });
    if (v.double) doubles.push(ms);
    if (v.out && ms >= 400) outs.push(ms);
  }
  assert.deepEqual(hits, [], '도장이 상태 글을 가린 순간');
  assert.deepEqual(doubles, [], '도장 두 개가 따로 보인 순간');
  assert.deepEqual(outs, [], '도장이 금고 테두리 밖으로 나간 순간');
  await page.evaluate(() => document.getAnimations().forEach(a => { a.currentTime = 0; }));
  await page.evaluate(() => document.getAnimations().forEach(a => a.play()));
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 5000 });
  const landedAt = Date.now();
  // 높이 점프 0: 확인 카드·인장 자리가 도장 전후 같다.
  const confirmAfter = await rectOf(page, '#ss-confirm'), sealAfter = await rectOf(page, '#ss-head-seal'), deliveryAfter = await rectOf(page, '#ss-delivery');
  assert.ok(Math.abs(deliveryAfter.top - deliveryAt.top) <= 1, `아래 카드가 밀림 ${deliveryAt.top}→${deliveryAfter.top}`);
  assert.ok(Math.abs(confirmAfter.top - confirmAt.top) <= 1, `확인 카드가 움직임 ${confirmAt.top}→${confirmAfter.top}`);
  assert.ok(Math.abs(sealAfter.cy - sealAt.cy) <= 1 && Math.abs(sealAfter.cx - sealAt.cx) <= 1, `인장 가운데가 움직임 ${JSON.stringify([sealAt, sealAfter])}`);
  await new Promise(r => setTimeout(r, 80));
  await shot(page, 'ss-1440-stamp-1000ms.png');
  await new Promise(r => setTimeout(r, Math.max(0, 480 - (Date.now() - landedAt))));
  await shot(page, 'ss-1440-stamp-1480ms.png');
  assert.equal(await page.$('#ss-toast'), null, '떠서 본문을 가리는 알림 없음');
  assert.equal(await textOf(page, '#ss-confirm-sub'), '장터 목록에 올렸어요');
  assert.deepEqual(rust.st.announces.map(x => x.status), ['active']); assert.equal(rust.st.signs, 1); assert.equal(rust.st.bindSigns, undefined, '도장과 알림은 확인 한 번');
  assert.equal(await textOf(page, '#ss-link-url'), `https://ravenvault.ex.erci.se/r/${rust.st.products[0].productId}`);
  // 서명된 문서 가격 = 보인 가격(5).
  const doc = JSON.parse(rust.st.products[0].doc);
  assert.equal(doc.price, '500000000', '서명한 값 = 누를 때 보인 값');
  // 보내는 방식(아스트라 P2): 고르는 척하는 둘 대신 — 지금 상태 한 줄 + 「자동으로 보내기 설정 열기」 줄 하나.
  assert.equal(await textOf(page, '#ss-auto-now'), '파일 보내기가 꺼져 있어요. 팔리면 내가 눌러야 산 사람이 받아요.');
  assert.equal(await page.$$eval('#ss-delivery [role="radio"], #ss-delivery [role="radiogroup"]', l => l.length), 0, '고를 수 있어 보이는 칸 없음');
  assert.equal(await textOf(page, '#ss-auto-open'), '파일 보내기 켜기');
  assert.equal(rust.st.autoSet, undefined, '자동 보내기 스위치는 건드리지 않음');
  await page.evaluate(() => window.scrollTo(0, 0));
  assert.ok(await page.$eval('#page-song-sell h1', e => e.getBoundingClientRect().top >= 0), '제목이 보인다');
  await shot(page, 'ss-1440-05-done.png');
  await noOverflowAndOneLineButtons(page, 1440);
  // 문서: 데스크탑이 등록한 상품 = 서버 문서 · 열쇠는 p.<상품 ID> 하나.
  assert.equal(rust.st.products.length, 1);
  const pid = rust.st.products[0].productId;
  assert.ok(rust.st.keys.has(`p.${pid}`));
  assert.equal(S.verifyProductLock(doc, { expectedId: pid, expectedSeller: SHOP_PUB }).productId, pid);
  // 다음 곡: 새 초안(칸 비움 · 권리 확인 꺼짐 · 확인 카드 펼침).
  await page.click('#ss-next');
  assert.equal(await page.$eval('#ss-drop', e => !e.hidden), true);
  assert.equal(await page.$eval('#ss-rights', e => e.checked), false);
  assert.equal(await page.$eval('#ss-confirm', e => e.classList.contains('ss-collapsed')), false);
  assert.equal(await page.$eval('#ss-delivery', e => e.hidden), true);
  await addSong(page, songFile2, '3');
  assert.equal(await page.$eval('#ss-title', e => e.value), '새벽 신호');
  assert.deepEqual(await fieldsLocked(page), { title: false, price: false, intro: false, rights: false, file: false, chips: false });
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'ss-1440-08-next-song.png');
  assert.deepEqual(errors, []);
  await page.close();
});

test('보내는 방식: 실제 켜짐이면 「창구가 켜져 있어요. 결제가 확인되면 이 컴퓨터가 바로 보내요.」 · 설정 열기 줄은 설정 칸으로만 데려감 · 설정에서 끄고 돌아오면 다시 그림', async () => {
  const rust = fakeRust({ publishDelay: 30, autoOn: true });
  const { page, errors } = await openPage({ width: 1440, rust, reduced: true });
  await addSong(page);
  await page.click('#ss-rights');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
  await page.waitForFunction(() => document.getElementById('ss-auto-now').textContent === '파일 보내기가 켜져 있어요. 결제가 확인되면 이 컴퓨터가 바로 보내요.');
  // 설정 칸으로 갔다가(거기서 끔) 다시 들어오면 실제 상태로.
  await page.click('#ss-auto-open');
  await page.waitForSelector('#page-creator.on');
  rust.st.autoOn = false;
  await enterSongSell(page);
  await page.waitForFunction(() => document.getElementById('ss-auto-now').textContent === '파일 보내기가 꺼져 있어요. 팔리면 내가 눌러야 산 사람이 받아요.');
  assert.equal(rust.st.autoSet, undefined);
  assert.deepEqual(errors, []);
  await page.close();
});

test('가격 「12,5」 → 125 가 아님(쉼표 이유 · 단추 잠김) · 다른 파일로 바꾸면 권리 확인·제목이 새로', async () => {
  const rust = fakeRust({ publishDelay: 30 });
  const { page, errors } = await openPage({ width: 1440, rust });
  await addSong(page, songFile, '12,5');
  await page.click('#ss-rights');
  assert.equal(await page.$eval('#ss-go', b => b.disabled), true, '쉼표 가격은 못 누름');
  assert.match(await textOf(page, '#ss-problems'), /쉼표 없이/);
  assert.equal(await textOf(page, '#ss-sum-price'), '—', '125 RVN 으로 보이지 않음');
  await page.$eval('#ss-price', e => { e.value = '12.5'; e.dispatchEvent(new Event('input')); });
  assert.equal(await textOf(page, '#ss-sum-price'), '12.5 RVN');
  assert.equal(await page.$eval('#ss-go', b => b.disabled), false);
  // 다른 파일로: 앞 곡의 권리 확인·제목을 물려받지 않는다.
  await (await page.$('#ss-file')).uploadFile(songFile2);
  await page.waitForFunction(() => document.getElementById('ss-file-name').textContent.includes('새벽'));
  assert.equal(await page.$eval('#ss-rights', e => e.checked), false, '권리 확인 새로');
  assert.equal(await page.$eval('#ss-title', e => e.value), '새벽 신호', '제목 새로');
  assert.equal(await page.$eval('#ss-go', b => b.disabled), true);
  assert.equal(rust.st.signs, 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test('올리기 실패(서명·보관 뒤) → 그렇다고 적음 · 칸 잠김 · 「링크 다시 만들기」 = 같은 문서(서명 한 번)', async () => {
  const rust = fakeRust({ failPublish: 1, publishDelay: 50 });
  const { page, errors } = await openPage({ width: 1440, rust });
  await addSong(page);
  await page.click('#ss-rights');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-say').classList.contains('ss-bad'), { timeout: 20000 });
  assert.match(await textOf(page, '#ss-say'), /서명과 보관은 끝났어요/);
  assert.match(await textOf(page, '#ss-say'), /인터넷을 확인/);
  assert.match(await textOf(page, '#ss-storage-badge'), /서명·보관 끝/);
  assert.equal(await textOf(page, '#ss-go'), '링크 다시 만들기');
  assert.equal(await page.$eval('#ss-go', b => b.disabled), false);
  assert.equal(await page.$eval('#ss-discard', b => !b.hidden), true);
  assert.deepEqual(await fieldsLocked(page), ALL_LOCKED, '서명 뒤에는 칸을 못 바꾼다');
  assert.doesNotMatch(await textOf(page, '#ss-confirm-title'), /^올렸어요$/);
  await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-1440-06-publish-failed.png');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
  assert.equal(rust.st.signs, 1, '다시 눌러도 서명은 한 번');
  assert.equal(rust.st.publishes, 2); assert.equal(rust.st.server.size, 1, '서버에 하나');
  await new Promise(r => setTimeout(r, 300));
  await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-1440-09-done-after-retry.png');
  assert.deepEqual(errors, []);
  await page.close();
});

test('400 좁은 창: 넘침 없음 · 단추 한 줄 · 보내는 방식 설명 안 잘림 · 도장 뒤 모습', async () => {
  const rust = fakeRust({ publishDelay: 50 });
  const { page, errors } = await openPage({ width: 400, height: 860, rust });
  await shot(page, 'ss-400-01-drop.png');
  await addSong(page, songFile, '12.5');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.$eval('#ss-work', e => e.scrollIntoView({ block: 'start' }));
  assert.ok(await page.$$eval('#ss-wave i', l => l.filter(i => i.getBoundingClientRect().width >= 1).length) === 52, '좁은 창에서도 파형 막대가 보인다');
  await shot(page, 'ss-400-02-card.png');
  await page.click('#ss-rights');
  await noOverflowAndOneLineButtons(page, 400);
  await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-400-03-confirm.png');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
  await new Promise(r => setTimeout(r, 300));
  await page.$eval('#ss-delivery', e => e.scrollIntoView({ block: 'start' }));
  await noOverflowAndOneLineButtons(page, 400);
  await shot(page, 'ss-400-04-done.png');
  assert.equal(await textOf(page, '#ss-auto-now'), '파일 보내기가 꺼져 있어요. 팔리면 내가 눌러야 산 사람이 받아요.');
  await page.$eval('#ss-auto-open', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-400-05-auto-link.png');
  assert.deepEqual(errors, []);
  await page.close();
});

test('움직임 줄이기: 큰 도장 없이 제목 옆 작은 인장만 · 같은 최종 문구', async () => {
  const rust = fakeRust({ publishDelay: 50 });
  const { page, errors } = await openPage({ width: 1440, rust, reduced: true });
  await addSong(page);
  await page.click('#ss-rights');
  await page.evaluate(() => { window.__sawStamp = false; new MutationObserver(() => { if (document.getElementById('ss-confirm').classList.contains('ss-stamping')) window.__sawStamp = true; }).observe(document.getElementById('ss-confirm'), { attributes: true }); });
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
  assert.equal(await page.evaluate(() => window.__sawStamp), false, '큰 도장 없음');
  assert.equal(await page.$eval('#ss-head-seal', e => e.classList.contains('ss-sealed')), true, '작은 인장');
  await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-1440-07-reduced-motion.png');
  assert.deepEqual(errors, []);
  await page.close();
});

/* ── 12-14 3차 ── */
test('이용료 규칙 확인 전(실린 서명 일정이 운영 키로 확인되지 않을 때): 단추 잠김 + 「이용료 규칙이 확인된 뒤 올릴 수 있어요」 · 「이용료 최대 1%」 · 서명 0', async () => {
  const rust = fakeRust({ publishDelay: 30 });
  const { page, errors } = await openPage({ width: 1440, rust, fee: { unverified: true } });
  await addSong(page);
  await page.click('#ss-rights');
  assert.equal(await page.$eval('#ss-go', b => b.disabled), true);
  assert.match(await textOf(page, '#ss-gate'), /이용료 규칙이 확인된 뒤 올릴 수 있어요/);
  assert.match(await textOf(page, '#ss-sum-fee'), /규칙 확인 전/);
  await page.$eval('#ss-go', b => { b.disabled = false; b.click(); });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(rust.st.signs + rust.st.publishes, 0);
  await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-1440-10-fee-unconfirmed.png');
  assert.deepEqual(errors, []);
  await page.close();
});

/* ── 12-14 지갑 #53: 출하 길 = 실린 대표 서명 일정 ── */
test('출하 길(실린 서명 일정 + 내 노드 높이): 막힘 풀림 · 정산 줄 「0.05 RVN (최대 1%)」·「4.95 RVN」 · 맨 아래 「통신판매 당사자 아님」+운영자 정보 · 장터 화면에도', async () => {
  for (const width of [1440, 400]) {
    const rust = fakeRust({ publishDelay: 30 });
    const { page, errors } = await openPage({ width, rust, fee: null });
    await addSong(page);
    await page.click('#ss-rights');
    await page.waitForFunction(() => /RVN/.test(document.getElementById('ss-sum-fee').textContent), { timeout: 5000 });
    assert.equal(await textOf(page, '#ss-sum-fee'), '0.05 RVN (1%)');
    assert.equal(await textOf(page, '#ss-sum-get'), '4.95 RVN');
    assert.equal(await page.$eval('#ss-gate', e => e.hidden), true, '이용료 문 열림');
    assert.equal(await page.$eval('#ss-go', b => b.disabled), false);
    const legal = await page.$eval('#ss-legal', e => ({ lines: [...e.querySelectorAll('p')].map(p => p.textContent), visible: e.offsetParent !== null, size: Math.max(...[e, ...e.querySelectorAll('p')].map(x => parseFloat(getComputedStyle(x).fontSize))), over: e.scrollWidth > e.clientWidth + 1 }));
    assert.deepEqual(legal.lines, [S.INTERMEDIARY_NOTICE_KO, S.OPERATOR_INFO_KO]);
    assert.ok(legal.visible && legal.size <= 12 && !legal.over, JSON.stringify(legal));
    assert.equal(await page.$eval('#mk-legal', e => [...e.querySelectorAll('p')].map(p => p.textContent).join('|')), `${S.INTERMEDIARY_NOTICE_KO}|${S.OPERATOR_INFO_KO}`, '장터 화면 맨 아래');
    for (const w of FORBIDDEN) assert.ok(!legal.lines.join(' ').includes(w), w);
    await page.$eval('#ss-legal', e => e.scrollIntoView({ block: 'center' }));
    await shot(page, `ss-${width}-11-fee-embedded.png`);
    // 도장 → 올라간 문서는 실린 서명 일정을 가리킨다.
    await page.click('#ss-go');
    for (let i = 0; i < 150 && rust.st.server.size === 0; i++) await new Promise(r => setTimeout(r, 100));
    const doc = JSON.parse([...rust.st.server.values()][0]);
    assert.equal(doc.feeSchedule, S.feeTrackV2Hash(S.EMBEDDED_FEE_TRACK)); assert.equal(doc.feeBps, 100);
    assert.deepEqual(errors, []);
    await page.close();
  }
  // 노드를 못 읽으면: 올리기는 막지 않고(문서엔 일정 해시·상한만) 받을 금액은 지어내지 않는다.
  const rust = fakeRust({ publishDelay: 30 }); rust.st.chain = null;
  const { page, errors } = await openPage({ width: 1440, rust, fee: null });
  await addSong(page);
  await page.click('#ss-rights');
  await new Promise(r => setTimeout(r, 300));
  assert.equal(await textOf(page, '#ss-sum-fee'), '0.05 RVN (1%)', '확인된 일정 · 높이만 모름');
  assert.equal(await textOf(page, '#ss-sum-get'), '4.95 RVN', '까닭 = 노드가 답하지 않음');
  assert.equal(await page.$eval('#ss-go', b => b.disabled), false);
  assert.deepEqual(errors, []);
  await page.close();
});

test('장터가 받음(200) + 다시 읽기 실패: 「받았어요 · 늦어지고 있어요」만(「안 올라갔어요」 없음) · 「처음부터 다시」 없음 · 다시 확인하면 올리지 않고 완료', async () => {
  const rust = fakeRust({ publishDelay: 30, readbackOff: true });
  const { page, errors } = await openPage({ width: 1440, rust, reduced: true });
  await addSong(page);
  await page.click('#ss-rights');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-say').textContent.includes('올라갔어요'), { timeout: 20000 });
  const say = await textOf(page, '#ss-say');
  assert.doesNotMatch(say, /안 올라갔어요|올리지 못했어요/);
  assert.equal(await page.$eval('#ss-discard', b => b.hidden), true, '받은 판은 버리는 단추가 없다');
  assert.equal(await textOf(page, '#ss-go'), '링크 확인 다시 하기');
  assert.match(await textOf(page, '#ss-storage-badge'), /올라감 · 링크 확인 중/);
  await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-1440-11-accepted-slow.png');
  rust.st.readbackOff = false;
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
  assert.equal(rust.st.publishes, 1, '다시 올리지 않고 확인만');
  assert.equal(rust.st.unregisters, 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test('받은 구매 요청: 자동 보내기 꺼져 있어도 목록에 보임 · 보내면 그 줄에만 글 · 같은 대기열 장부 · 다음 곡으로 가면 앞 곡 글이 남지 않음', async () => {
  const rust = fakeRust({ publishDelay: 30, autoOn: false });
  const { page, errors } = await openPage({ width: 1440, rust, reduced: true });
  assert.equal(await page.$eval('#ss-inbox', e => e.checkVisibility()), true, '곡을 올리기 전에도 요청함이 보인다');
  await addSong(page);
  await page.click('#ss-rights');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
  // 산 사람(시험 키): 판매자 몫 + 이용료 1% + 메모 → 요청 글. 받은 함에 들어온다(Rust 받기 문 — 꺼져 있어도 이 컴퓨터에서 올린 곡이면).
  const { productId, doc } = rust.st.products[0];
  const pv = S.verifyProductLock(JSON.parse(doc), { expectedId: productId });
  const BUYER = Uint8Array.from(Buffer.from('44'.repeat(32), 'hex')), payer = S.addressOfPublicKey(Uint8Array.from(Buffer.from(S.compressedPubHex(BUYER), 'hex')));
  const split = S.productShareSplit(pv, { feeBps: 100, sharer: null, buyer: payer });
  const order = S.shareSplitOrder(pv, split, { buyerKeyHash: sha('bk'), nonce: 'ab'.repeat(16) });
  const outs = S.shareSplitOutputs(pv, split, order, S.encodeOrderMemo(S.orderHash(order)));
  const txid = '5a'.repeat(32);
  rust.st.txs.set(txid, { txid, confirmations: 1, blockHeight: 100, inputAddresses: [payer], outputs: outs.map(o => ({ atoms: o.atoms, scriptHex: o.scriptHex ?? S.p2pkhScriptHex(o.address) })) });
  const kp = S.newLockKeypair();
  const req = S.encodeProductLockRequest(await S.createLockRequest({ asset: pv.holder.asset, txid, lockPub: kp.pub, at: Math.floor(Date.now() / 1000), sign: async m => S.signMessageForTest(m, BUYER) }), order);
  rust.st.inbox.push({ id: 'in1', text: req, at: Date.now() });
  await page.click('#ss-inbox-refresh');
  await page.waitForSelector('.ss-inbox-item .ss-inbox-go');
  assert.match(await textOf(page, '.ss-inbox-item'), /밤의신호|밤의 신호/);
  // 「올렸어요」 알림이 화면 아래 단추를 덮어도 누르는 것은 단추다(알림은 누름을 받지 않는다 · 움직임 줄이기에서도).
  assert.equal(await page.$eval('.ss-inbox-item .ss-inbox-go', b => { b.scrollIntoView({ block: 'end' }); const r = b.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.bottom - 4) === b; }), true, '알림이 단추를 가로채지 않음');
  await page.click('.ss-inbox-item .ss-inbox-go');
  await page.waitForFunction(() => { const t = document.querySelector('.ss-inbox-item textarea'); return t && !t.hidden && t.value.length > 0; }, { timeout: 20000 });
  // 네온 P2: 보낸 뒤 — 민트 문구 · 단추 「보냄 완료」(잠김) · 「글 복사」 · 글상자 손잡이 없음.
  const fb = await page.$eval('.ss-inbox-item', li => ({ ok: li.querySelector('.ss-say').classList.contains('ss-ok'), go: li.querySelector('.ss-inbox-go').textContent, dis: li.querySelector('.ss-inbox-go').disabled,
    copy: !li.querySelector('.ss-copy').hidden, resize: getComputedStyle(li.querySelector('textarea')).resize, out: li.querySelector('textarea').value }));
  assert.deepEqual({ ok: fb.ok, go: fb.go, dis: fb.dis, copy: fb.copy, resize: fb.resize }, { ok: true, go: '보냄 완료', dis: true, copy: true, resize: 'none' });
  assert.equal(await textOf(page, '.ss-inbox-item .ss-inbox-state'), '결제 확인됨', '보낸 줄의 상태도 같은 말(네온 P2)');
  // 판매 창구 엔진이 대기열을 바꿨다는 소식(이벤트) → 목록을 다시 그려도 보낸 줄은 「보냄 완료」·글 그대로.
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('rv-desk-queue')));
  await new Promise(r => setTimeout(r, 400));
  assert.equal(await textOf(page, '.ss-inbox-item .ss-inbox-go'), '보냄 완료');
  assert.equal(await page.$eval('.ss-inbox-item textarea', t => !t.hidden && t.value.startsWith('RVLG1')), true);
  await page.click('.ss-inbox-item .ss-copy');
  await page.waitForFunction(() => document.querySelector('.ss-inbox-item .ss-copy').textContent === '복사했어요', { timeout: 3000 });
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), fb.out, '글 복사 = 보낼 글 그대로');
  const q = JSON.parse(rust.st.queue);
  assert.equal(q.orders.length, 1); assert.equal(q.orders[0].state, 'delivered', '같은 대기열에 전달로 적힘(판매자 문이 준다)');
  assert.equal(q.ledger.length, 1, '같은 장부');
  assert.equal(rust.st.inbox.length, 0, '받은 함에서 뺐다');
  assert.equal(rust.st.autoSet, undefined, '자동 보내기는 건드리지 않음');
  await page.$eval('#ss-inbox', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-1440-12-inbox-sent.png');
  // 다음 곡: 앞 곡의 요청·글이 남지 않는다.
  await page.click('#ss-next');
  await page.waitForFunction(() => ![...document.querySelectorAll('#page-song-sell textarea')].some(t => t.checkVisibility() && t.value.startsWith('RV')), { timeout: 5000 });
  assert.equal(await page.$$eval('.ss-inbox-item', l => l.length), 0);
  assert.equal(await page.$eval('#ss-hand-out', t => t.hidden && !t.value), true);
  assert.deepEqual(errors, []);
  await page.close();
});

test('0초 WAV · 깨진 WAV 는 도장 단추가 열리지 않는다(이유 표시) · 서명 0', async () => {
  const rust = fakeRust({ publishDelay: 30 });
  const { page, errors } = await openPage({ width: 1440, rust });
  for (const f of [zeroFile, brokenFile]) {
    await (await page.$('#ss-file')).uploadFile(f);
    await new Promise(r => setTimeout(r, 600));
    const filled = await page.$eval('#ss-filled', e => !e.hidden);
    if (filled) {
      await page.$eval('#ss-price', e => { e.value = '5'; e.dispatchEvent(new Event('input')); });
      await page.click('#ss-rights').catch(() => {});
      await page.waitForFunction(() => /소리로 읽지 못했어요/.test(document.getElementById('ss-problems').textContent), { timeout: 5000 });
      assert.equal(await page.$eval('#ss-go', b => b.disabled), true, f);
    } else assert.ok((await textOf(page, '#ss-say')).length > 0, '곡이 아니면 받지 않는다');
  }
  assert.equal(rust.st.signs, 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test('입구(「내 상품 올리기」)에 곡 파일을 놓으면 옛 편집기가 아니라 곡 팔기 화면 작품 카드로', async () => {
  const rust = fakeRust({ publishDelay: 30 });
  const { page, errors } = await openPage({ width: 1440, rust });
  rust.st.files.set('/drop/밤의신호.wav', wav(3));
  await page.evaluate(() => document.getElementById('creator-open').click());
  await page.waitForSelector('#page-creator.on');
  const id = await page.evaluate(() => window.__events['drop-files']);
  assert.ok(id, 'drop-files 를 듣는다');
  await page.evaluate(id => window.__TAURI_INTERNALS__.runCallback(id, { event: 'drop-files', id: 1, payload: { paths: ['/drop/밤의신호.wav'] } }), id);
  await page.waitForFunction(() => document.getElementById('page-song-sell').classList.contains('on') && !document.getElementById('ss-filled').hidden, { timeout: 20000 });
  assert.equal(await textOf(page, '#ss-file-name'), '밤의신호.wav');
  assert.equal(await page.$eval('#page-creator', e => e.classList.contains('on')), false, '옛 편집기로 가지 않음');
  assert.deepEqual(errors, []);
  await page.close();
});

test('밝은 테마: 글자·카드가 읽힌다(설명 글 대비)', async () => {
  const rust = fakeRust({ publishDelay: 30 });
  const { page, errors } = await openPage({ width: 1440, rust, theme: 'light' });
  await addSong(page);
  const c = await page.evaluate(() => {
    const rgb = s => s.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
    const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const meta = document.querySelector('#page-song-sell > .meta'), card = document.getElementById('ss-work');
    let bg = getComputedStyle(document.body).backgroundColor; if (/rgba\(0, 0, 0, 0\)/.test(bg)) bg = 'rgb(247, 246, 243)';
    return { meta: ratio(rgb(getComputedStyle(meta).color), rgb(bg)), card: ratio(rgb(getComputedStyle(card).color), rgb(getComputedStyle(card).backgroundColor)) };
  });
  assert.ok(c.meta >= 4.5, `설명 글 대비 ${c.meta}`); assert.ok(c.card >= 7, `카드 글자 대비 ${c.card}`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'ss-1440-13-light.png');
  assert.deepEqual(errors, []);
  await page.close();
});

/* ── 12-14 4차 ── */
/** 시험 산 사람 하나: 판매자 몫 + 이용료 1% + 메모 → 요청 글(RVPQ1). */
async function buyRequest(rust, txid, nonce) {
  const { productId, doc } = rust.st.products[0];
  const pv = S.verifyProductLock(JSON.parse(doc), { expectedId: productId });
  const BUYER = Uint8Array.from(Buffer.from('44'.repeat(32), 'hex')), payer = S.addressOfPublicKey(Uint8Array.from(Buffer.from(S.compressedPubHex(BUYER), 'hex')));
  const split = S.productShareSplit(pv, { feeBps: 100, sharer: null, buyer: payer });
  const order = S.shareSplitOrder(pv, split, { buyerKeyHash: sha('bk'), nonce });
  const outs = S.shareSplitOutputs(pv, split, order, S.encodeOrderMemo(S.orderHash(order)));
  rust.st.txs.set(txid, { txid, confirmations: 1, blockHeight: 100, inputAddresses: [payer], outputs: outs.map(o => ({ atoms: o.atoms, scriptHex: o.scriptHex ?? S.p2pkhScriptHex(o.address) })) });
  const kp = S.newLockKeypair();
  return S.encodeProductLockRequest(await S.createLockRequest({ asset: pv.holder.asset, txid, lockPub: kp.pub, at: Math.floor(Date.now() / 1000), sign: async m => S.signMessageForTest(m, BUYER) }), order);
}

test('아스트라 P1: 자동 꺼짐 + 대기열에 기다리는 주문(받은 함은 비었음) → 요청함에 보인다 · 늦게 온 답은 다른 곡·다시 그린 줄에 글을 띄우지 않는다', async () => {
  const rust = fakeRust({ publishDelay: 30, autoOn: false });
  const { page, errors } = await openPage({ width: 1440, rust, reduced: true });
  await addSong(page);
  await page.click('#ss-rights');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
  // 판매 창구가 받은 함 → 대기열로 옮긴 뒤(자동 꺼짐 · 판정 전)의 모양 = 켜짐→꺼짐 전환 때 남은 주문과 같다.
  const reqA = await buyRequest(rust, '6a'.repeat(32), 'a1'.repeat(16));
  const d = S.decodeProductLockRequest(reqA);
  rust.st.queue = JSON.stringify(S.enqueueAutoRequest(S.readAutoQueue(null), reqA, Date.now()).queue);
  assert.equal(rust.st.inbox.length, 0);
  const reqB = await buyRequest(rust, '6b'.repeat(32), 'b1'.repeat(16));
  rust.st.inbox.push({ id: 'inB', text: reqB, at: Date.now() });
  rust.st.inbox.push({ id: 'inA', text: reqA, at: Date.now() });   // 같은 주문이 받은 함에도 → 한 줄만
  await page.click('#ss-inbox-refresh');
  await page.waitForFunction(() => document.querySelectorAll('.ss-inbox-item').length === 2);
  assert.match(await textOf(page, '.ss-inbox-item'), new RegExp(d.request.txid.slice(0, 8)));
  assert.equal(await textOf(page, '#ss-auto-now'), '파일 보내기가 꺼져 있어요. 팔리면 내가 눌러야 산 사람이 받아요.');
  assert.deepEqual(await page.$$eval('.ss-inbox-state', l => l.map(e => e.textContent)), ['결제 확인 전', '결제 확인 전'], '줄마다 결제 상태(판정 전 = 결제 확인 전)');
  await page.$eval('#ss-inbox', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-1440-14-inbox-pending-auto-off.png');
  // 늦은 답 ①: 첫 줄을 누르고(결제 확인이 느림) 바로 「새로 보기」 → 다시 그린 목록에 앞 답의 글이 뜨지 않는다.
  rust.st.txDelay = 900;
  await page.click('.ss-inbox-item .ss-inbox-go');
  await page.click('#ss-inbox-refresh');
  await new Promise(r => setTimeout(r, 1500));
  assert.equal(await page.$$eval('.ss-inbox-item textarea', l => l.filter(t => !t.hidden || t.value).length), 0, '다시 그린 줄에 늦은 글 없음');
  assert.equal(await page.$$eval('.ss-inbox-item .ss-say', l => l.filter(e => e.textContent).length), 0);
  assert.ok(JSON.parse(rust.st.queue).orders.some(o => o.state === 'delivered'), '장부·대기열에는 적혔다(판매자 문이 준다)');
  // 늦은 답 ②: 붙여 넣어 보내기 → 답 오기 전에 「다음 곡 올리기」 → 새 곡 화면에 앞 곡 글이 다시 뜨지 않는다.
  const reqC = await buyRequest(rust, '6c'.repeat(32), 'c1'.repeat(16));
  await page.$eval('#ss-hand', e => { e.open = true; });
  await page.$eval('#ss-hand-in', (e, v) => { e.value = v; }, reqC);
  await page.click('#ss-hand-go');
  await page.click('#ss-next');
  await new Promise(r => setTimeout(r, 1500));
  assert.deepEqual(await page.evaluate(() => ({ out: document.getElementById('ss-hand-out').value, hidden: document.getElementById('ss-hand-out').hidden, say: document.getElementById('ss-hand-say').textContent, copy: document.getElementById('ss-hand-copy').hidden })),
    { out: '', hidden: true, say: '', copy: true }, '앞 곡의 늦은 답이 다시 뜨지 않음');
  assert.deepEqual(errors, []);
  await page.close();
});

test('네온 P2 밝은 테마 1440: 다크 고정색 없음(재생 단추·놓는 자리 글·끌어 놓기·흐린 도장 단추) · 요청함 그림자 · 화면 사진', async () => {
  const rust = fakeRust({ publishDelay: 30 });
  for (const mode of ['attr', 'media']) {
    const { page, errors } = await openPage({ width: 1440, rust, theme: mode === 'attr' ? 'light' : 'auto', colorScheme: mode === 'media' ? 'light' : null });
    // 두 갈래 다: [data-theme="light"] · 속성 없이 기기 설정(prefers-color-scheme: light).
    if (mode === 'media') await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
    const ratio = () => page.evaluate(() => {
      const rgb = s => s.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
      const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const cs = id => getComputedStyle(document.querySelector(id));
      const out = { sub: ratio(rgb(cs('.ss-drop-sub').color), rgb(cs('#ss-drop').backgroundColor)), inboxShadow: cs('#ss-inbox').boxShadow };
      document.getElementById('ss-work').classList.add('ss-dragging');
      out.drag = lum(rgb(cs('#ss-drop').backgroundColor));
      document.getElementById('ss-work').classList.remove('ss-dragging');
      return out;
    });
    const a = await ratio();
    assert.ok(a.sub >= 4.5, `${mode} 놓는 자리 둘째 줄 대비 ${a.sub}`);
    assert.ok(a.drag > 0.6, `${mode} 끌어 놓는 중 바탕이 밝다(${a.drag})`);
    assert.notEqual(a.inboxShadow, 'none', '요청함 그림자');
    if (mode === 'attr') { await page.evaluate(() => window.scrollTo(0, 0)); await shot(page, 'ss-1440-13-light-drop.png'); }
    await addSong(page);
    const b = await page.evaluate(() => {
      const rgb = s => s.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
      const lum = ([r, g, bb]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(bb); };
      const ratio = (x, y) => { const [p, q] = [lum(x), lum(y)].sort((m, n) => n - m); return (p + 0.05) / (q + 0.05); };
      const play = getComputedStyle(document.getElementById('ss-play')), go = getComputedStyle(document.getElementById('ss-go'));
      return { play: ratio(rgb(play.color), rgb(play.backgroundColor)), playBg: lum(rgb(play.backgroundColor)), goBg: lum(rgb(go.backgroundColor)), goDisabled: document.getElementById('ss-go').disabled };
    });
    assert.ok(b.play >= 4.5, `${mode} 재생 단추 대비 ${b.play}`); assert.ok(b.playBg > 0.6, `${mode} 재생 단추 바탕이 밝다`);
    assert.equal(b.goDisabled, true); assert.ok(b.goBg > 0.6, `${mode} 잠긴 도장 단추 바탕이 밝다(${b.goBg})`);
    if (mode === 'attr') {
      await page.click('#ss-rights');
      await page.click('#ss-go');
      await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
      await new Promise(r => setTimeout(r, 1700));
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot(page, 'ss-1440-15-light-done.png');
      await noOverflowAndOneLineButtons(page, 1440);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('네온 P3 파형: 키보드로 재생 위치 옮기기(→ 5초 · Home) · 짧은 ID 는 한 덩어리', async () => {
  const rust = fakeRust({ publishDelay: 30 });
  const { page, errors } = await openPage({ width: 400, rust, reduced: true });
  await addSong(page, songFile, '2');
  assert.deepEqual(await page.$eval('#ss-wave', e => [e.getAttribute('role'), e.tabIndex, e.getAttribute('aria-label'), e.hasAttribute('aria-hidden')]), ['slider', 0, '재생 위치', false]);
  await page.focus('#ss-wave');
  await page.keyboard.press('ArrowRight');
  assert.ok(Number(await page.$eval('#ss-wave', e => e.getAttribute('aria-valuenow'))) >= 2, '앞으로 옮김');
  await page.keyboard.press('Home');
  assert.equal(await page.$eval('#ss-wave', e => e.getAttribute('aria-valuenow')), '0');
  await page.click('#ss-rights');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
  assert.equal(await page.$eval('#ss-link-url', e => getComputedStyle(e).whiteSpace), 'nowrap');
  assert.doesNotMatch(await textOf(page, '#ss-confirm'), /[0-9a-f]{6}…/, '완료 화면에 번호 조각 없음');
  assert.deepEqual(errors, []);
  await page.close();
});

/* ── 12-14 5차 ── */
test('페이블 2·아스트라 P2: 올리기 답 없음(status 0) → 「링크 확인 다시 하기」(단추·상태 같은 말) · 「처음부터 다시」는 몇 분 지우지 않음 · 읽기 못 하면 다시 보내지 않음', async () => {
  const rust = fakeRust({ publishDelay: 30 });
  rust.st.lostPublish = 1;
  const { page, errors } = await openPage({ width: 1440, rust, reduced: true });
  await addSong(page);
  await page.click('#ss-rights');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-say').textContent.includes('답을 받지 못했어요'), { timeout: 20000 });
  assert.equal(await textOf(page, '#ss-go'), '링크 확인 다시 하기');
  assert.equal(await textOf(page, '#ss-state-pill'), '링크 확인 중');
  assert.match(await textOf(page, '#ss-storage-badge'), /보냄 · 답 기다림/);
  assert.doesNotMatch(await textOf(page, '#ss-say'), /안 올라갔어요/);
  await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-1440-16-sent-unknown.png');
  // 「처음부터 다시」: 방금 보낸 판 → 지우지 않음(목록·암호문 그대로 · 장터 확인도 부르지 않음).
  await page.click('#ss-discard');
  await page.waitForFunction(() => document.getElementById('ss-say').textContent.includes('몇 분 동안은 지우지 않아요'), { timeout: 5000 });
  assert.equal(rust.st.unregisters, 0); assert.equal(rust.st.products.length, 1); assert.equal(rust.st.dropped.length, 0);
  // 장터 읽기가 안 되는 동안 다시 눌러도 POST 는 한 번 그대로.
  rust.st.readbackOff = true;
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-say').textContent.includes('확인하지 못했어요'), { timeout: 20000 });
  assert.equal(rust.st.publishes, 1, '읽기를 모르면 다시 보내지 않는다');
  // 읽기가 되면: 장터에 없음 → 그때 보낸다 → 완료.
  rust.st.readbackOff = false;
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
  assert.equal(rust.st.publishes, 2);
  assert.deepEqual(errors, []);
  await page.close();
});

test('아스트라 P2: 긴 곡은 전체 길이 그대로(30초로 자르지 않음)', async () => {
  const long = join(work, '긴곡.wav'); writeFileSync(long, wav(42, 4000));
  const rust = fakeRust({ publishDelay: 30 });
  const { page, errors } = await openPage({ width: 1440, rust });
  await addSong(page, long);
  await page.waitForFunction(() => /\/ 0:42$/.test(document.getElementById('ss-time').textContent), { timeout: 10000 });
  assert.equal(await page.$eval('#ss-wave', e => e.getAttribute('aria-valuemax')), '42');
  await page.focus('#ss-wave');
  await page.keyboard.press('End');
  assert.ok(Number(await page.$eval('#ss-wave', e => e.getAttribute('aria-valuenow'))) >= 40, '끝까지 옮길 수 있다');
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'ss-1440-17-long-song.png');
  assert.deepEqual(errors, []);
  await page.close();
});

/* ── 12-14 6차 ── */
test('아스트라 P2: 곡을 빨리 바꿔도 앞 곡 해독이 새 곡 길이를 덮지 않는다 · 열린 요청함은 엔진 소식(이벤트)으로 새로 그린다(묻지 않음)', async () => {
  const long = join(work, '긴곡6.wav'); writeFileSync(long, wav(42, 4000));
  const rust = fakeRust({ publishDelay: 30 });
  const { page, errors } = await openPage({ width: 1440, rust, reduced: true });
  await (await page.$('#ss-file')).uploadFile(long);
  await (await page.$('#ss-file')).uploadFile(songFile);
  await page.waitForFunction(() => document.querySelectorAll('#ss-wave i').length > 0);
  await new Promise(r => setTimeout(r, 1500));
  assert.match(await textOf(page, '#ss-time'), /\/ 0:03$/, '마지막에 고른 곡 길이');
  assert.equal(await page.$eval('#ss-file-name', e => e.textContent), '밤의신호.wav');
  // 요청함: 곡을 올린 뒤 대기열에 새 주문이 생기면 — 「새로 보기」 없이 이벤트만으로 보인다.
  await page.$eval('#ss-price', e => { e.value = ''; }); await page.type('#ss-price', '5');
  await page.click('#ss-rights');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
  const req = await buyRequest(rust, '7a'.repeat(32), 'd1'.repeat(16));
  rust.st.queue = JSON.stringify(S.enqueueAutoRequest(S.readAutoQueue(rust.st.queue), req, Date.now()).queue);
  await new Promise(r => setTimeout(r, 300));
  assert.equal(await page.$$eval('.ss-inbox-item', l => l.length), 0, '이벤트 전에는 그대로(묻지 않는다)');
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('rv-desk-queue')));
  await page.waitForFunction(() => document.querySelectorAll('.ss-inbox-item').length === 1, { timeout: 3000 });
  await page.$eval('#ss-inbox', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-1440-18-inbox-event.png');
  assert.deepEqual(errors, []);
  await page.close();
});

test('아스트라 P2: 다시 읽기 200 인데 상품 링크가 없음(본문을 잃음) = 모름 → 다시 보내지 않는다', async () => {
  const rust = fakeRust({ publishDelay: 30 });
  rust.st.lostPublish = 1;
  const { page, errors } = await openPage({ width: 1440, rust, reduced: true });
  await addSong(page);
  await page.click('#ss-rights');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-say').textContent.includes('답을 받지 못했어요'), { timeout: 20000 });
  rust.st.readbackNoLink = true;
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-say').textContent.includes('확인하지 못했어요'), { timeout: 20000 });
  assert.equal(rust.st.publishes, 1);
  assert.equal(await textOf(page, '#ss-go'), '링크 확인 다시 하기');
  assert.deepEqual(errors, []);
  await page.close();
});

/* ── 12-14 7차 ── */
test('아스트라 7차 P2: 앞 파일 읽기가 늦게 끝나도 나중에 놓은 곡을 바꾸지 않는다', async () => {
  const rust = fakeRust({ publishDelay: 30 });
  const { page, errors } = await openPage({ width: 1440, rust });
  rust.st.files.set('/drop/느린곡.wav', wav(5)); rust.st.files.set('/drop/밤의신호.wav', wav(3));
  rust.st.readDelay = { '/drop/느린곡.wav': 1200 };
  const id = await page.evaluate(() => window.__events['drop-files']);
  await page.evaluate(id => window.__TAURI_INTERNALS__.runCallback(id, { event: 'drop-files', id: 1, payload: { paths: ['/drop/느린곡.wav'] } }), id);
  await new Promise(r => setTimeout(r, 150));
  await page.evaluate(id => window.__TAURI_INTERNALS__.runCallback(id, { event: 'drop-files', id: 2, payload: { paths: ['/drop/밤의신호.wav'] } }), id);
  await page.waitForFunction(() => !document.getElementById('ss-filled').hidden, { timeout: 20000 });
  await new Promise(r => setTimeout(r, 1800));
  assert.equal(await textOf(page, '#ss-file-name'), '밤의신호.wav', '나중에 놓은 곡 그대로');
  assert.match(await textOf(page, '#ss-time'), /\/ 0:03$/);
  assert.deepEqual(errors, []);
  await page.close();
});

/* ── 12-17 노래·책·파일 · 장르 · 장터 「노래」 칸 ── */
const snap = async (page, name) => { await page.mouse.move(1, 1); await new Promise(r => setTimeout(r, 250)); await page.screenshot({ path: join(shots, `${name}.png`), fullPage: false }); };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const pickKind = async (page, kind) => { await page.click(`#ss-kinds [data-kind="${kind}"]`); await page.waitForFunction(k => document.querySelector(`#ss-kinds [data-kind="${k}"]`).getAttribute('aria-checked') === 'true', {}, kind); };
const visible = (page, sel) => page.$eval(sel, e => e.checkVisibility());
async function addFile(page, file, title, price) {
  await (await page.$('#ss-file')).uploadFile(file);
  await page.waitForFunction(() => !document.getElementById('ss-filled').hidden, { timeout: 10000 });
  await page.$eval('#ss-title', (e, v) => { e.value = v; e.dispatchEvent(new Event('input')); }, title);
  await page.$eval('#ss-price', e => { e.value = ''; }); await page.type('#ss-price', price);
}
const stampDone = async page => { await page.click('#ss-rights'); await page.click('#ss-go'); await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 }); };

for (const [width, theme] of [[400, 'light'], [400, 'dark'], [1440, 'light'], [1440, 'dark']]) {
  const tag = `${width}-${theme}`;
  test(`노래·책·파일 ${tag}: 종류 바꾸기 → 종류마다 다른 칸 · 올라감 · 문서 kind·경로 · 넘침 없음 · 단추 한 줄`, async () => {
    const pdf = join(work, '작은 책.pdf'), img = join(work, 'cover.png'), fake = join(work, '위장.pdf');
    writeFileSync(pdf, '%PDF-1.7\n작은 책 한 권'); writeFileSync(img, PNG); writeFileSync(fake, '<!doctype html>');
    // 노래 + 장르
    const r1 = fakeRust({ publishDelay: 30 }), a = await openPage({ width, theme, rust: r1, reduced: true });
    assert.equal(await textOf(a.page, '#ss-kinds [data-kind="book"]'), '책');
    await snap(a.page, `sell-0-empty-${tag}`);
    await addSong(a.page); await a.page.$eval('#ss-title', e => { e.value = '밤의 신호'; e.dispatchEvent(new Event('input')); });
    assert.equal(await visible(a.page, '#ss-player'), true); assert.equal(await visible(a.page, '#ss-doc'), false);
    const pressed = () => a.page.$$eval('#ss-genres [aria-checked="true"]', l => l.map(e => e.dataset.genre));
    assert.deepEqual(await pressed(), [], '장르는 안 골라도 된다');
    await a.page.click('[data-genre="rock"]'); await a.page.click('[data-genre="rock"]'); assert.deepEqual(await pressed(), [], '다시 누르면 풀림');
    await a.page.click('[data-genre="ballad"]'); assert.deepEqual(await pressed(), ['ballad']);
    await a.page.evaluate(() => scrollTo(0, 0)); await snap(a.page, `sell-1-song-${tag}`);
    await noOverflowAndOneLineButtons(a.page, width);
    await a.page.click('#ss-rights'); assert.equal(await a.page.$eval('#ss-go', b => b.disabled), false);
    const toConfirm = p => p.$eval('#ss-confirm', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); });
    await toConfirm(a.page); await snap(a.page, `sell-1-song-confirm-${tag}`);
    await a.page.click('#ss-go'); await a.page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
    await a.page.waitForFunction(() => document.getElementById('ss-confirm-sub').textContent === '장터 목록에 올렸어요');
    await a.page.waitForSelector('#ss-mine .ss-mine-item'); await toConfirm(a.page); await snap(a.page, `sell-1-song-done-${tag}`);
    await noOverflowAndOneLineButtons(a.page, width);
    await a.page.$eval('#ss-mine', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(a.page, `sell-4-mine-${tag}`);
    // 내리기: 한 번 더 묻는다 → 그만두면 그대로 → 내리면 목록에서만 빠진다.
    await a.page.click('#ss-mine [data-act="down"]'); await a.page.waitForSelector('.cd-box'); await snap(a.page, `sell-5-take-down-${tag}`);
    await a.page.keyboard.press('Escape'); await a.page.waitForFunction(() => !document.querySelector('.cd-box')); assert.equal(r1.st.announces.length, 1);
    await a.page.click('#ss-mine [data-act="down"]'); await a.page.click('.cd-box .cd-go');
    await a.page.waitForFunction(() => document.querySelector('#ss-mine .ss-mine-state').textContent === '장터 목록에서 내렸어요', { timeout: 10000 });
    assert.deepEqual(r1.st.announces.map(x => x.status), ['active', 'cancelled']); assert.equal(r1.st.products.length, 1, '상품·보관은 그대로(산 사람은 계속 받는다)'); assert.equal(r1.st.server.size, 1);
    const song = JSON.parse(r1.st.products[0].doc);
    assert.equal(song.kind, 'music'); assert.equal(song.x.genre, 'ballad');
    assert.deepEqual(a.errors, []); await a.page.close();
    // 책
    const r2 = fakeRust({ publishDelay: 30 }), b = await openPage({ width, theme, rust: r2, reduced: true });
    await pickKind(b.page, 'book');
    await (await b.page.$('#ss-file')).uploadFile(fake);
    await b.page.waitForFunction(() => document.getElementById('ss-say').textContent.includes('실제 내용이 달라요'));
    assert.equal(await b.page.$eval('#ss-filled', e => e.hidden), true, '위장 파일은 카드가 되지 않는다');
    await addFile(b.page, pdf, '작은 책', '7');
    assert.equal(await visible(b.page, '#ss-doc'), true);
    for (const sel of ['#ss-player', '#ss-cover', '#ss-genres']) assert.equal(await visible(b.page, sel), false, sel);
    await b.page.$eval('#ss-go', e => { e.disabled = false; e.click(); }); await new Promise(r => setTimeout(r, 200));
    assert.equal(r2.st.signs, 0, '권리 확인 없이는 서명 안 함');
    await b.page.evaluate(() => scrollTo(0, 0)); await snap(b.page, `sell-2-book-${tag}`);
    await noOverflowAndOneLineButtons(b.page, width);
    await b.page.click('#ss-rights'); await toConfirm(b.page); await snap(b.page, `sell-2-book-confirm-${tag}`); await b.page.click('#ss-rights');
    await stampDone(b.page);
    const book = S.verifyProductLock(JSON.parse(r2.st.products[0].doc));
    assert.equal(book.doc.kind, 'book'); assert.equal(book.holder.lock.files[0].path, 'file.pdf'); assert.ok(!('format' in book.holder.lock.files[0]));
    assert.ok(!r2.st.products[0].doc.includes('작은 책.pdf'));
    assert.equal(r2.st.signs, 1); await b.page.waitForFunction(() => document.getElementById('ss-confirm-sub').textContent === '장터 목록에 올렸어요'); await toConfirm(b.page); await snap(b.page, `sell-2-book-done-${tag}`);
    await noOverflowAndOneLineButtons(b.page, width);
    assert.deepEqual(b.errors, []); await b.page.close();
    // 파일(사진이면 그 사진이 카드에)
    const r3 = fakeRust({ publishDelay: 30 }), c = await openPage({ width, theme, rust: r3, reduced: true });
    await pickKind(c.page, 'digital'); await addFile(c.page, img, '포스터', '2');
    assert.equal(await c.page.$$eval('#ss-doc img', l => l.length), 1);
    await c.page.evaluate(() => scrollTo(0, 0)); await snap(c.page, `sell-3-file-${tag}`);
    await noOverflowAndOneLineButtons(c.page, width);
    await stampDone(c.page);
    const file = S.verifyProductLock(JSON.parse(r3.st.products[0].doc));
    assert.equal(file.doc.kind, 'digital'); assert.equal(file.holder.lock.files[0].path, 'file.png');
    assert.deepEqual(c.errors, []); await c.page.close();
  });

  test(`장터 「노래」 ${tag}: 장르 거르기 → 지난주 순위 → 장르 순위는 문턱 미달이면 새 곡 → 「보기」 → 구매 확인 창(읽었어요 전에는 보내지 않음) · 책·파일 칸`, async () => {
    const rust = fakeRust({ scene: musicScene(M), shelf: shelfScene(A) });
    const { page, errors } = await openPage({ width, theme, rust, reduced: true, enter: false });
    await page.evaluate(() => document.querySelector('nav a[data-page="trade"]').click());
    await page.waitForFunction(() => document.querySelectorAll('#page-trade.on #lm-list .lm-card').length === 10, { timeout: 20000 });   // 맞교환 6 + 올려 판 4(내린 글은 없음)
    assert.equal(await page.$$eval('#page-trade .danger, #page-trade .ar-empty', l => l.filter(e => e.checkVisibility()).length), 0, '빨간 오류 없음');
    assert.equal(await page.$eval('#lm-music', e => e.hidden), true, '「전체」 칸에는 순위·장르 없음');
    await page.click('#lm-chips [data-lm-cat="music"]');
    await page.waitForSelector('#lm-music [data-lm-genre="ballad"]', { timeout: 10000 });
    assert.equal(rust.st.chartReads ?? 0, 0, '순위를 누르기 전에는 장부를 읽지 않는다');
    const shown = () => page.$$eval('#lm-list .lm-card', l => l.filter(e => e.checkVisibility()).map(e => e.querySelector('h3').textContent));
    await page.click('[data-lm-genre="ballad"]');
    assert.deepEqual((await shown()).sort(), ['밤바다', '봄 편지', '첫눈', '늦은 버스'].sort());
    const top = () => page.$eval('#lm-music', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); });
    const oneLine = async () => { const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, tall: [...document.querySelectorAll('#lm-music button, #lm-chart button:not(.lm-songlook)')].filter(b => { const g = document.createRange(); g.selectNodeContents(b); return new Set([...g.getClientRects()].map(x => Math.round(x.top))).size > 1; }).map(b => b.textContent) })); assert.ok(r.sw <= width + 1, `가로 넘침 ${r.sw}`); assert.deepEqual(r.tall, []); };
    await top(); await snap(page, `market-1-genre-${tag}`); await oneLine();
    await page.click('[data-lm-genre=""]'); assert.equal((await shown()).length, 8);
    await page.$eval('#lm-list .lm-prod', e => e.scrollIntoView({ block: 'center' })); await snap(page, `market-5-song-product-${tag}`);
    assert.deepEqual(await page.$eval('#lm-list .lm-prod .lm-acts', e => [...e.querySelectorAll('button')].map(b => b.textContent)), ['구매하기', '보기']); assert.equal(rust.st.opened, undefined, '브라우저로 보내지 않는다');
    await top();
    await page.click('[data-lm-view="chart"]');
    await page.waitForSelector('#lm-chart .lm-rank', { timeout: 15000 });
    assert.deepEqual(await page.$$eval('#lm-chart .lm-song strong', l => l.map(e => e.textContent)), ['첫눈', '밤바다', '새벽길', '봄 편지', '골목 노래']);
    assert.equal(await page.$eval('#lm-list', e => e.checkVisibility()), false, '순위와 목록을 겹쳐 보이지 않는다');
    await top(); await snap(page, `market-2-chart-${tag}`); await oneLine();
    assert.deepEqual(await page.$$eval('#lm-chart .lm-sub', l => l.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent)), [], '값과 이용료가 잘리지 않는다');
    await page.click('[data-lm-genre="ballad"]');
    await page.waitForFunction(() => document.getElementById('lm-chart').textContent.includes('판매자가 선택한 장르예요'), { timeout: 5000 });
    assert.equal(await page.$$eval('#lm-chart .lm-rank', l => l.length), 0, '발라드는 문턱 미달 — 순위 숫자 없음');
    await snap(page, `market-3-genre-chart-${tag}`); await oneLine();
    await page.click('[data-lm-genre=""]'); await page.waitForSelector('#lm-chart .lm-rank');
    await page.click('#lm-chart [data-lm-see]');
    if (width >= 1180) { assert.equal(await page.$eval('#lm-side h3', e => e.textContent), '첫눈', '넓은 창은 옆 칸에'); await page.click('[data-lm-view="new"]'); }
    else { await page.waitForFunction(() => document.activeElement?.classList.contains('lm-card')); assert.equal(await page.evaluate(() => document.activeElement.querySelector('h3').textContent), '첫눈'); }
    // 구매 확인 창: 미리보기만(보내지 않음) → 「읽었어요」를 눌러야 단추가 켜진다 · Esc·바깥 누름 = 취소 · 초점은 창 안에서만 돈다.
    const openBuy = async () => { await page.evaluate(() => [...document.querySelectorAll('#lm-list .lm-card')].find(c => c.querySelector('h3').textContent === '첫눈').querySelector('[data-lm-buy]').click()); await page.waitForSelector('.cd-box [data-lm-go]', { timeout: 10000 }); };
    await openBuy();
    assert.deepEqual(rust.st.takes, [false]); assert.equal(await page.$eval('[data-lm-go]', b => b.disabled), true);
    const box = await page.$eval('.cd-box', e => ({ h: e.querySelector('h3').textContent, text: e.innerText, go: e.querySelector('[data-lm-go]').textContent.replace(/\u00a0/g, ' '), total: e.querySelector('.cd-total dd').textContent.replace(/\u00a0/g, ' '), in: e.contains(document.activeElement), r: e.getBoundingClientRect().toJSON() }));
    assert.equal(box.h, '첫눈'); assert.equal(box.total, '3.04 RVN', '상품값 3 + 이용료 0.03 + 네트워크 수수료 0.01'); assert.match(box.go, /^3\.04 RVN 보내고 구매$/); assert.equal(box.in, true, '초점이 창 안');
    assert.match(box.text, /위 칸에 표시하면 구매할 수 있어요/); assert.equal(box.text.split('당사자가 아닙니다').length - 1, 1, '당사자 안내는 한 번'); assert.equal(box.text.split('되돌릴 수 없어요').length - 1, 1, '되돌릴 수 없다는 말은 한 번'); assert.ok(!/돌려받을 수 없/.test(box.text));
    assert.match(box.text.replace(/\u00a0/g, ' '), /상품값\s*3 RVN\s*이용료 1% · 별도\s*0\.03 RVN\s*네트워크 수수료\s*0\.01 RVN\s*합계\s*3\.04 RVN\s*내 잔액\s*25 RVN/, '올려 판 상품과 같은 말');
    assert.ok(Math.abs(box.r.left + box.r.width / 2 - width / 2) < 12, '가운데'); await snap(page, `market-4-buy-confirm-${tag}`);
    await page.evaluate(() => document.querySelector('[data-lm-go]').click()); await new Promise(r => setTimeout(r, 200));
    assert.deepEqual(rust.st.takes, [false], '확인 전에는 보내지 않는다');
    for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.querySelector('.cd-box').contains(document.activeElement)), true, 'Tab 이 창 밖으로 나가지 않는다'); }
    await page.click('.cd-box [data-lm-agree]'); assert.equal(await page.$eval('[data-lm-go]', b => b.disabled), false); await snap(page, `market-4-buy-ready-${tag}`);
    await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.cd-box'));
    await openBuy(); await page.mouse.click(3, 3); await page.waitForFunction(() => !document.querySelector('.cd-box'));
    assert.equal(rust.st.takes.includes(true), false, '취소하면 보내지 않는다');
    // 이용료는 값 옆 한 모양: 올려 판 것 = 포함 · 맞교환 한 점 = 별도.
    const fees = () => page.$$eval('#lm-list .lm-card', l => l.map(c => [c.classList.contains('lm-prod'), c.querySelector('.lm-fee')?.textContent ?? '']));
    assert.ok((await fees()).every(([prod, f]) => f === (prod ? '이용료 포함' : '이용료 1% 별도')), JSON.stringify(await fees()));
    // 중고: 「전체」와 중고 칩에서만.
    const usedSeen = () => page.evaluate(() => document.getElementById('um-host').checkVisibility());
    assert.equal(await usedSeen(), false, '노래 칸에는 중고가 없다');
    await page.click('#lm-chips [data-lm-cat="used"]'); await page.waitForFunction(() => document.getElementById('um-host').checkVisibility() && !document.getElementById('lm-list').checkVisibility() && !document.getElementById('lm-say').checkVisibility(), { timeout: 5000 });
    await page.$eval('#lm-chips', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, `market-10-used-${tag}`);
    await page.click('#lm-chips [data-lm-cat=""]'); await page.waitForFunction(() => document.querySelectorAll('#lm-list .lm-card').length === 10, { timeout: 10000 }); assert.equal(await usedSeen(), true);
    await page.click('#lm-tabs [data-lm-tab="mine"]'); await new Promise(r => setTimeout(r, 100)); assert.equal(await usedSeen(), false); await page.click('#lm-chips [data-lm-cat=""]');
    await page.click('#lm-chips [data-lm-cat="book"]');
    await page.waitForFunction(() => document.querySelectorAll('#lm-list .lm-prod').length === 2);
    assert.deepEqual((await shown()).sort(), ['동네 산책 안내서', '손글씨 글꼴 묶음']);
    await page.$eval('#lm-chips', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); });
    await snap(page, `market-6-book-${tag}`); assert.equal(await usedSeen(), false);
    assert.ok(await page.$eval('#lm-chips [aria-pressed="true"]', e => e.getBoundingClientRect().right <= innerWidth));
    assert.equal(await page.evaluate(() => document.body.innerText.split('판매자 컴퓨터가 켜져 있을 때 받아요').length - 1), 1);
    for (const [view, title] of [['chart', '동네 산책 안내서'], ['digital', '손글씨 글꼴 묶음']]) {
      await page.click(`[data-lm-view="${view}"]`);
      await page.waitForSelector('#lm-chart .lm-song strong');
      assert.deepEqual(await page.$$eval('#lm-chart .lm-song strong', names => names.map(e => e.textContent)), [title]);
    }
    await page.click('[data-lm-view="new"]');
    assert.equal((await shown()).length, 2);
    for (const w of FORBIDDEN) assert.ok(!(await page.$eval('#lm-music', e => e.innerText) + await page.$eval('#lm-list', e => e.innerText)).includes(w), w);
    assert.deepEqual(errors, []); await page.close();
  });
}

test('입구에 PDF 하나를 놓으면 책으로 바로 들어간다', async () => {
  const rust = fakeRust({ publishDelay: 30 });
  const { page, errors } = await openPage({ width: 1440, rust, enter: false });
  rust.st.files.set('/drop/책.pdf', Buffer.from('%PDF-1.7\n책'));
  await page.evaluate(() => document.getElementById('creator-open').click());
  await page.waitForFunction(() => document.querySelector('#page-creator.on') && window.__events['drop-files']);
  await page.evaluate(() => window.__TAURI_INTERNALS__.runCallback(window.__events['drop-files'], { event: 'drop-files', id: 1, payload: { paths: ['/drop/책.pdf'] } }));
  await page.waitForFunction(() => document.querySelector('#page-song-sell.on') && !document.getElementById('ss-filled').hidden, { timeout: 20000 });
  assert.equal(await page.$eval('#ss-kinds [data-kind="book"]', e => e.getAttribute('aria-checked')), 'true');
  assert.deepEqual(errors, []); await page.close();
});

/* ── 12-17 장터 목록: 올리기 실패 · 이야기 이름 없음 · 내가 올린 상품 · 못 읽은 상품 ── */
test('장터 목록: 릴레이가 안 받으면 「못 올렸어요」+「다시 올리기」(도장은 다시 안 찍음) · 이야기 이름이 없으면 링크만', async () => {
  const rust = fakeRust({ publishDelay: 30, relay: 'RELAY_NONE' });
  const { page, errors } = await openPage({ width: 400, theme: 'light', rust, reduced: true });
  await addSong(page); await stampDone(page);
  await page.waitForFunction(() => document.getElementById('ss-confirm-sub').textContent === '링크는 만들었어요. 장터 목록에는 아직 못 올렸어요');
  assert.equal(await textOf(page, '#ss-announce-again'), '다시 올리기'); assert.equal(await visible(page, '#ss-link-url'), true);
  await page.$eval('#ss-confirm', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, 'sell-6-list-failed-400-light'); await noOverflowAndOneLineButtons(page, 400);
  rust.st.relay = 'ok'; await page.click('#ss-announce-again');
  await page.waitForFunction(() => document.getElementById('ss-confirm-sub').textContent === '장터 목록에 올렸어요');
  assert.equal(await page.$eval('#ss-announce-again', e => e.hidden), true); assert.equal(rust.st.signs, 1); assert.equal(rust.st.publishes, 1); assert.equal(rust.st.bindSigns, undefined);
  assert.deepEqual(errors, []); await page.close();
  const r2 = fakeRust({ publishDelay: 30, talk: null }), b = await openPage({ width: 1440, rust: r2, reduced: true });
  await addSong(b.page); await stampDone(b.page);
  await b.page.waitForFunction(() => /이야기 이름이 아직 없어서/.test(document.getElementById('ss-confirm-sub').textContent));
  assert.equal(r2.st.announces.length, 0); assert.equal(await visible(b.page, '#ss-link-url'), true);
  assert.deepEqual(b.errors, []); await b.page.close();
});

test('내가 올린 상품: 목록에 있음·7일 넘음(다시 알리기는 누를 때만)·60일 지남·창구 칸 없는 옛 상품(다시 올리기) · 창구 꺼짐 알림', async () => {
  for (const [width, theme] of [[400, 'light'], [1440, 'dark']]) {
    const rust = fakeRust({ publishDelay: 30 }), now = Math.floor(Date.now() / 1000), P = o => makeProduct(A, SHOP, { kind: 'music', price: '300000000', ...o });
    const fresh = P({ title: '새 노래' }), week = P({ title: '지난주 노래' }), gone = P({ title: '오래된 책', kind: 'book' }), old = P({ title: '옛 방식 노래', door: null, intro: '예전 소개' });
    for (const v of [old, gone, week, fresh]) { rust.st.products.push({ productId: v.productId, doc: JSON.stringify(v.doc), linkId: 'desk' }); rust.st.accepted.push(v.productId); rust.st.server.set(v.docHash, JSON.stringify(v.doc)); }
    const day = 86400; rust.st.myNotes = [makeNote(A, SHOP, fresh, { at: now - 60 }), makeNote(A, SHOP, week, { at: now - 8 * day }), makeNote(A, SHOP, gone, { at: now - 61 * day })];
    const { page, errors } = await openPage({ width, theme, rust, reduced: true });
    await page.waitForFunction(() => document.querySelectorAll('#ss-mine .ss-mine-item').length === 4, { timeout: 10000 });
    assert.deepEqual(await page.$$eval('#ss-mine .ss-mine-item', l => l.map(e => [e.querySelector('strong').textContent, e.querySelector('.ss-mine-state').textContent, [...e.querySelectorAll('button')].map(b => b.textContent).join('|')])), [
      ['새 노래', '장터 목록에 있어요', '링크 복사|장터 목록에서 내리기'], ['지난주 노래', '장터 목록에 있어요 · 알린 지 7일이 넘었어요', '장터에 다시 알리기|링크 복사|장터 목록에서 내리기'],
      ['오래된 책', '60일이 지나 장터 목록에서 빠졌어요', '장터에 다시 알리기|링크 복사'], ['옛 방식 노래', '다시 올려야 팔 수 있어요', '다시 올리기']]);
    assert.equal(rust.st.announces.length, 0, '저절로 다시 알리지 않는다');
    assert.equal(await visible(page, '#ss-mine-door'), true); assert.match(await textOf(page, '#ss-mine-door'), /파일 보내기가 꺼져 있어요\s*켜기/);
    await page.$eval('#ss-mine', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, `sell-7-mine-states-${width}-${theme}`); await noOverflowAndOneLineButtons(page, width);
    await page.click('.ss-mine-item:nth-child(2) [data-act="up"]');
    await page.waitForFunction(() => document.querySelector('.ss-mine-item:nth-child(2) .ss-mine-state').textContent === '장터 목록에 있어요', { timeout: 10000 });
    assert.deepEqual(rust.st.announces.map(x => x.status), ['active']); assert.equal(rust.st.signs, 0, '상품 도장은 다시 찍지 않는다'); assert.equal(rust.st.bindSigns.length, 1, '묶음 서명은 사람이 누른 뒤 한 번');
    // 옛 상품: 제목·가격·소개를 채운 새 초안(원본 파일은 다시 놓는다).
    await page.click('.ss-mine-item:nth-child(4) [data-act="redo"]'); assert.match(await textOf(page, '#ss-say'), /원본 파일을 다시 놓아 주세요/);
    await (await page.$('#ss-file')).uploadFile(songFile); await page.waitForFunction(() => !document.getElementById('ss-filled').hidden);
    assert.deepEqual(await page.evaluate(() => ['ss-title', 'ss-price', 'ss-intro'].map(i => document.getElementById(i).value)), ['옛 방식 노래', '3', '예전 소개']);
    await page.click('#ss-mine-door-on'); await page.waitForSelector('#page-creator.on'); assert.equal(rust.st.autoSet, undefined, '저절로 켜지 않는다');
    assert.deepEqual(errors, []); await page.close();
  }
});

test('장터: 상품 문서를 지금 못 읽으면(503) 그 상품은 안 그리고 한 줄 안내 + 「다시 읽기」 · 「전체」·새로 올라온 곡에 함께 보임', async () => {
  const rust = fakeRust({ scene: musicScene(M), shelf: shelfScene(A, { unread: true }) }), book = rust.st.notes[2].tags;
  const { page, errors } = await openPage({ width: 1440, theme: 'light', rust, reduced: true, enter: false });
  await page.evaluate(() => document.querySelector('nav a[data-page="trade"]').click());
  await page.waitForFunction(() => document.querySelectorAll('#page-trade.on #lm-list .lm-card').length === 9 && document.querySelector('.lm-shelf-say').checkVisibility(), { timeout: 20000 });
  assert.match(await textOf(page, '.lm-shelf-say'), /일부를 지금은 못 읽었어요\.\s*다시 읽기/); assert.ok(book);
  const bad = Object.keys(rust.st.docs).find(k => rust.st.docs[k] === 503); rust.st.docs[bad] = shelfScene(A).docs[bad];
  await page.click('.lm-shelf-say [data-lm-again]');
  await page.waitForFunction(() => document.querySelectorAll('#lm-list .lm-card').length === 10 && !document.querySelector('.lm-shelf-say').checkVisibility(), { timeout: 10000 });
  await page.$eval('#lm-chips', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, 'market-7-all-1440-light');
  // 새로 올라온 곡(순위 화면 아래): 올려 판 곡도 보이지만 순위 셈에는 없다.
  await page.click('#lm-chips [data-lm-cat="music"]'); await page.waitForSelector('#lm-music [data-lm-view="chart"]'); await page.click('[data-lm-view="chart"]'); await page.waitForSelector('#lm-chart .lm-rank', { timeout: 15000 });
  assert.ok(!(await textOf(page, '#lm-chart')).includes('늦은 버스'), '아무도 안 산 곡은 순위에 없다');
  await page.click('[data-lm-genre="ballad"]'); await page.waitForSelector('#lm-chart [data-lm-look]', { timeout: 10000 });
  assert.ok((await textOf(page, '#lm-chart')).includes('늦은 버스')); assert.match(await page.$eval('#lm-chart', e => e.textContent), /컴퓨터 앱에서 올려 받는 주소가 따로인 곡을 세요/);
  await page.$eval('#lm-chart .lm-songlook', e => e.scrollIntoView({ block: 'center' })); await snap(page, 'market-8-new-songs-1440-light');
  await page.setViewport({ width: 400, height: 900 }); await page.$eval('#lm-chart .lm-songlook', e => e.scrollIntoView({ block: 'center' })); await snap(page, 'market-8-new-songs-400-light');
  assert.deepEqual(errors, []); await page.close();
});

/* ── 12-17 장터에서 사고 받기: 상품 모습(표지·미리듣기·맛보기·소개) → 구매 확인 → 받기 → 산 파일 ── */
const drawn = {};
/** 표지·쪽·화면 그림(그 자리에서 그린 것). */
async function draw(name, w, h, html) {
  if (drawn[name]) return drawn[name];
  const p = await browser.newPage(); await p.setViewport({ width: w, height: h }); await p.setContent(`<style>*{box-sizing:border-box}body{margin:0;width:${w}px;height:${h}px;font-family:'Apple SD Gothic Neo',sans-serif;overflow:hidden}</style>${html}`);
  const b = Buffer.from(await p.screenshot({ type: 'png' })); await p.close(); return (drawn[name] = b);
}
async function publicScene() {
  const song = await draw('song', 640, 640, `<div style="height:640px;background:linear-gradient(170deg,#1d2b52,#6b4a7a 58%,#e39a6b);color:#fff;padding:44px;position:relative"><div style="position:absolute;right:70px;top:90px;width:120px;height:120px;border-radius:50%;background:#ffe9c4"></div><div style="position:absolute;left:0;right:0;bottom:0;height:190px;background:#12182c"></div><b style="position:absolute;left:44px;bottom:60px;font-size:64px">늦은 버스</b></div>`);
  const book = await draw('book', 600, 800, `<div style="height:800px;background:#f3ead6;color:#3c3124;padding:60px;border:14px solid #7a8f5a"><b style="font-size:66px;line-height:1.25">동네<br>산책<br>안내서</b><p style="font-size:28px;margin-top:40px">골목 열두 곳</p></div>`);
  const page1 = await draw('page1', 600, 800, `<div style="height:800px;background:#fff;color:#333;padding:56px;font-size:24px;line-height:1.8"><b style="font-size:34px">1. 우물 골목</b><p>버스 정류장에서 오른쪽으로 돌면 낮은 담이 이어집니다. 담 끝의 감나무가 첫 번째 표지입니다.</p></div>`);
  const page2 = await draw('page2', 600, 800, `<div style="height:800px;background:#fff;color:#333;padding:56px;font-size:24px;line-height:1.8"><b style="font-size:34px">2. 시장 뒷길</b><p>오전에는 생선 가게가, 오후에는 꽃집이 문을 엽니다.</p></div>`);
  const file = await draw('file', 800, 500, `<div style="height:500px;background:#e8eef7;color:#1c2c4c;display:grid;place-items:center;font-size:88px;font-style:italic">가나다라 마바사</div>`);
  const hear = wav(2, 22050), pub = (...l) => l.map(b => { const h = sha(b); return { sha256: h, cid: S.cidV1RawOf(h) }; });
  const ko = (title, description) => ({ translations: { ko: { title, description } } });
  const items = [
    sell(B, { kind: 'music', title: '늦은 버스', price: '450000000', media: pub(song), preview: { seconds: 2, cipher: { urls: ['https://seller-desk.example.org/ipfs/' + S.cidV1RawOf(sha(hear))], sha256: sha(hear), size: hear.length } }, x: { genre: 'ballad', ...ko('늦은 버스', '막차를 기다리며 쓴 노래예요. 기타 하나로 시작해 뒤에는 건반이 들어와요.') } }),
    sell(B, { kind: 'book', title: '동네 산책 안내서', price: '700000000', media: pub(book, page1, page2), x: ko('동네 산책 안내서', '걸어서 한 시간, 골목 열두 곳 이야기') }),
    sell(B, { kind: 'digital', title: '손글씨 글꼴 묶음', price: '50000000', media: pub(file), x: ko('손글씨 글꼴 묶음', '바로 쓰는 손글씨 글꼴 열두 벌이에요') }),
  ];
  const id = items.map(x => x.v.productId), now = Math.floor(Date.now() / 1000);
  return { items, id, w: world(B, items), notes: items.map((x, i) => makeNote(B, BUY_SHOP, x.v, { at: now - 600 * (i + 1) })), publicFiles: { [id[0]]: { 0: song, preview: hear }, [id[1]]: { 0: book, 1: page1, 2: page2 }, [id[2]]: { 0: file } } };
}
test('장터 탭과 구매 내역에서 전체로 돌아가기 · 읽지 못한 잔액은 숨김', async () => {
  const { page } = await openPage({ width: 400, enter: false, rust: fakeRust({ unknownBalance: true, rate: 25, shelf: shelfScene(A) }) });
  await page.evaluate(() => document.querySelector('nav a[data-page="trade"]').click());
  await page.waitForSelector('#lm-list .lm-prod');
  assert.deepEqual(await page.$$eval('.lm-strip button', bs => bs.map(b => b.textContent.trim())), ['전체','게임','노래','책·파일','중고']);
  assert.equal(await page.$eval('#tr-balance', e => e.hidden && !e.textContent), true);
  await page.click('[data-lm-cat="music"]');
  await page.waitForSelector('#lm-music [data-lm-view="chart"]');
  assert.equal(await page.$eval('#ar-host', e => e.checkVisibility()), false);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 400 &&
    [...document.querySelectorAll('#lm-tabs button, #lm-chips select')].every(b => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.left >= 0 && r.right <= innerWidth;
    })));
  await page.select('#lm-chips select', 'ticket');
  await page.waitForSelector('[data-market="ticket"] #lm-say.tr-empty');
  await page.click('[data-lm-tab="bought"]');
  await page.waitForSelector('.lm-bought-empty button');
  assert.equal(await visible(page, '#lm-refresh'), false);
  assert.equal(await page.$eval('#ar-host', e => e.checkVisibility()), false);
  await page.click('.lm-bought-empty button');
  await page.waitForSelector('#lm-list .lm-prod');
  assert.equal(await page.$eval('#ar-host', e => e.checkVisibility()), true);
  assert.equal(await page.$eval('[data-lm-cat=""]', e => e.getAttribute('aria-pressed')), 'true');
  await page.close();
});
for (const [width, theme] of [[400, 'light'], [1440, 'dark']]) {
  test(`거절·확인 못 함 ${width}-${theme}: 이유·환불·다시 요청하기 · 원장이 사라진 주문은 거래 번호와 「지갑 거래 내역에서 확인」`, async () => {
    const sc = await publicScene(), { w, id } = sc, rust = fakeRust({ world: w, shelf: { notes: sc.notes, docs: {} }, publicFiles: sc.publicFiles }); w.refuse = 'tx-missing';
    const { page, errors } = await openPage({ width, theme, rust, reduced: true, enter: false });
    await page.evaluate(() => document.querySelector('nav a[data-page="trade"]').click()); await page.waitForSelector(`#lm-list .lm-prod[data-lm-prod="${id[1]}"] [data-lm-prodbuy]`, { timeout: 20000 });
    await page.$eval(`#lm-list .lm-prod[data-lm-prod="${id[1]}"] [data-lm-prodbuy]`, b => b.click()); await page.waitForSelector('.cd-box [data-pb-go]', { timeout: 15000 }); await page.click('[data-pb-agree]'); await page.click('[data-pb-go]');
    await page.waitForFunction(() => /파일 다시 요청하기/.test(document.querySelector('.cd-box [data-pb-again]')?.textContent ?? ''), { timeout: 20000 });
    const said = await page.$eval('.cd-box', e => e.innerText); assert.match(said, /다시 결제하지 마세요[\s\S]*판매자 컴퓨터가 결제를 찾지 못했어요[\s\S]*환불은 판매자가 보내야 해요[\s\S]*거래 번호/); assert.doesNotMatch(said, /이제 파일을 받아요|이어서 받아요/); for (const f of FORBIDDEN) assert.ok(!said.includes(f), f);
    assert.equal(await page.evaluate(() => document.querySelector('.cd-box').scrollWidth <= document.querySelector('.cd-box').clientWidth + 1), true); await snap(page, `buy-6-refused-${width}-${theme}`);
    w.refuse = null; w.later = 5; await page.click('.cd-box [data-pb-again]'); await page.waitForSelector('.cd-box [data-pb-save]', { timeout: 20000 }); assert.equal(w.chain.length, 1, '다시 결제하지 않는다');
    await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.cd-box'));
    // 원장 파일을 잃고 서명 기록만 남은 주문.
    const [o] = JSON.parse(w.disk.orders); o.txid = null; delete o.requestText; delete o.grant; o.done = false; w.disk.orders = JSON.stringify([o]); w.disk.ledger = [];
    await page.evaluate(() => [...document.querySelectorAll('#lm-tabs button')].find(b => b.textContent.trim() === '구매 내역').click());
    await page.waitForFunction(() => /지갑 거래 내역에서 확인해 주세요/.test(document.querySelector('#lm-list .pb-got')?.textContent ?? ''), { timeout: 15000 });
    const row = await page.$eval('#lm-list .pb-got', e => e.innerText); assert.ok(row.includes(o.signed.txid.slice(0, 10)), '거래 번호'); assert.equal(await page.$('#lm-list .pb-got [data-pb-retry]'), null, '다시 보낼 거래가 없으니 단추도 없다');
    await snap(page, `buy-7-lost-${width}-${theme}`); assert.deepEqual(errors, []); await page.close();
  });
}
for (const [width, theme] of [[400, 'light'], [400, 'dark'], [1440, 'light'], [1440, 'dark']]) {
  test(`장터 첫 화면 ${width}-${theme}: 게임·노래·책·파일이 겹치지 않고 같이 보인다`, async () => {
    const sc = await publicScene(), rust = fakeRust({ rate: 25, world: sc.w, scene: musicScene(M), shelf: { notes: sc.notes, docs: {} }, publicFiles: sc.publicFiles });
    const { page, errors } = await openPage({ width, theme, rust, reduced: true, enter: false });
    await page.evaluate(() => document.querySelector('nav a[data-page="trade"]').click());
    await page.waitForFunction(() => document.querySelectorAll('#page-trade.on #lm-list .lm-prod').length === 3 && document.querySelector('#ar-host')?.checkVisibility(), { timeout: 20000 });
    assert.match(spaced(await textOf(page, '#tr-balance')), /내 잔액 25 RVN 약 625원/);
    assert.ok(await page.$eval('#ar-host', e => e.innerText.includes('약 25원')));
    await page.evaluate(() => scrollTo(0, 0)); await snap(page, `market-0-first-${width}-${theme}`);
    await page.setViewport({ width, height: width < 600 ? 2600 : 1900 }); await snap(page, `market-0-whole-${width}-${theme}`);
    // 같은 안내가 두 번 나오지 않는다 · 칩 묶음은 하나(게임이 적을 때) · 옆으로 넘치지 않는다 · 순서 = 게임 → 노래·책·파일.
    const seen = await page.evaluate(() => { const on = document.querySelector('#page-trade'), vis = l => [...on.querySelectorAll(l)].filter(e => e.checkVisibility() && e.textContent.trim()); const says = vis('h3, p, .card span').filter(e => !e.closest('li')).map(e => e.textContent.trim()).filter(x => x.length > 6); return { twice: says.filter((x, i) => says.indexOf(x) !== i), alls: vis('button').filter(b => b.textContent.trim() === '전체').length, over: document.documentElement.scrollWidth > innerWidth + 1, order: document.querySelector('#ar-host').getBoundingClientRect().bottom <= document.querySelector('#lm-list').getBoundingClientRect().top, first: [...on.querySelectorAll('#lm-list > li')].slice(0, 3).every(e => e.matches('.lm-prod')) }; });
    if (width === 400) {
      assert.ok(await page.$$eval('#ar-host .ar-cardwrap', rows => rows.length > 0 && rows.every(row => {
        const rect = selector => row.querySelector(selector)?.getBoundingClientRect();
        const price = rect('.ar-price'), won = rect('[data-tr-rvn]'), play = rect('.ar-round');
        return row.clientWidth > 260 && rect('.ar-cover').right <= rect('.ar-title').left &&
          rect('.ar-title').bottom <= price.top && price.bottom <= rect('.ar-shop').top &&
          price.right + 10 <= play.left && (!won?.width || (won.right + 10 <= play.left && won.top < price.bottom && won.bottom > price.top));
      })));
    }
    assert.deepEqual(seen, { twice: [], alls: 1, over: false, order: true, first: true });
    await page.click('#lm-chips [data-lm-cat="game"]'); await page.waitForFunction(() => /바로 해 보는 게임은 이 화면 위쪽에/.test(document.querySelector('#lm-say').textContent), { timeout: 10000 });
    assert.deepEqual(errors, []); await page.close();
  });
}
/** 「사는 사람이 보는 모습」 칸이 카드 안쪽 여백을 넘지 않는다. */
const seenFits = async page => assert.deepEqual(await page.$eval('#ss-seen', e => { const c = getComputedStyle(e), right = e.getBoundingClientRect().right - parseFloat(c.paddingRight) + 1; return [...e.querySelectorAll('.pb-look *')].filter(x => x.getBoundingClientRect().right > right && !x.closest('.pb-cover, .pb-page, svg')).map(x => x.className || x.tagName); }), []);
const spaced = s => s.replace(/\u00a0/g, ' ');
for (const [width, theme] of [[400, 'light'], [1440, 'dark']]) {
  const tag = `${width}-${theme}`;
  test(`사고 받기 ${tag}: 표지·미리듣기·맛보기·소개 → 확인 창 → 결제 한 번 → 파일 → 산 파일 · 모르는 결제는 다시 내지 않음`, async () => {
    const sc = await publicScene(), { w, id } = sc, rust = fakeRust({ world: w, shelf: { notes: sc.notes, docs: {} }, publicFiles: sc.publicFiles });
    const { page, errors } = await openPage({ width, theme, rust, reduced: true, enter: false });
    await page.evaluate(() => document.querySelector('nav a[data-page="trade"]').click());
    await page.waitForFunction(() => document.querySelectorAll('#page-trade.on #lm-list .lm-prod').length === 3, { timeout: 20000 });
    for (const i of [1, 2, 3]) { await page.$eval(`#lm-list .lm-prod:nth-child(${i})`, e => e.scrollIntoView({ block: 'center' })); await page.waitForFunction(n => document.querySelector(`#lm-list .lm-prod:nth-child(${n}) .lm-cover img`)?.naturalWidth > 0, { timeout: 10000 }, i); }
    await page.$eval('#lm-chips', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, `buy-0-cards-${tag}`);
    const card = (i, what) => `#lm-list .lm-prod[data-lm-prod="${id[i]}"] [${what}]`;
    const shut = async () => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.cd-box')); };
    const boxText = () => page.$eval('.cd-box', e => e.innerText).then(spaced);
    const clean = async () => { const r = await page.evaluate(() => { const b = document.querySelector('.cd-box'); return { over: b.scrollWidth > b.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1, tall: [...b.querySelectorAll('button')].filter(x => x.checkVisibility() && x.textContent.trim()).filter(x => { const g = document.createRange(); g.selectNodeContents(x); return new Set([...g.getClientRects()].map(q => Math.round(q.top))).size > 1; }).map(x => x.textContent) }; }); assert.deepEqual(r, { over: false, tall: [] }); const t = await boxText(); for (const f of FORBIDDEN) assert.ok(!t.includes(f), `${f}: ${t}`); };
    // 자세히: 표지 → 제목·판매자 → 미리듣기/맛보기 → 소개 → 값·구매.
    for (const [i, name, want] of [[0, 'song', /늦은 버스[\s\S]*노래 · 발라드[\s\S]*판매자[\s\S]*미리듣기[\s\S]*0:00 \/ 0:02[\s\S]*막차를 기다리며[\s\S]*4\.5 RVN[\s\S]*90일[\s\S]*구매/], [1, 'book', /동네 산책 안내서[\s\S]*맛보기[\s\S]*골목 열두 곳[\s\S]*7 RVN[\s\S]*구매/], [2, 'file', /손글씨 글꼴 묶음[\s\S]*열두 벌[\s\S]*0\.5 RVN[\s\S]*구매/]]) {
      await page.$eval(card(i, 'data-lm-look'), b => b.click()); await page.waitForFunction(() => document.querySelector('.cd-box .pb-cover img')?.naturalWidth > 0, { timeout: 10000 });
      if (i === 0) await page.waitForFunction(() => document.querySelector('.cd-box audio')?.duration > 1.5 && document.querySelector('.cd-box .mp-go:not(:disabled)'), { timeout: 10000 });
      if (i === 1) { await page.waitForFunction(() => document.querySelector('.cd-box .pb-page img')?.naturalWidth > 0); assert.equal(await textOf(page, '.cd-box [data-pb-count]'), '1 / 2'); await page.click('.cd-box [data-pb-next]'); assert.equal(await textOf(page, '.cd-box [data-pb-count]'), '2 / 2'); await page.click('.cd-box [data-pb-prev]');
        const was = await page.$eval('.cd-box .pb-page img', e => e.getBoundingClientRect().width); await page.click('.cd-box [data-pb-big]'); await page.waitForFunction(() => document.querySelector('.cd-wide .pb-viewbig img')?.naturalWidth > 0); const big = await page.$eval('.cd-box .pb-viewbig img', e => e.getBoundingClientRect().toJSON()); assert.ok(big.height > 400 && big.width >= was * 1.8, `글자를 읽을 크기 ${big.width}x${big.height}`); await snap(page, `buy-1-look-book-big-${tag}`); await page.click('.cd-box [data-pb-small]'); await page.waitForFunction(() => !document.querySelector('.pb-viewbig') && document.querySelector('.pb-look').checkVisibility()); }
      assert.match(await boxText(), want); assert.ok(!(await boxText()).includes('지난주'), '확정 집계가 없으면 사람 수를 말하지 않는다'); await clean(); await snap(page, `buy-1-look-${name}-${tag}`);
      // 열자마자 값·구매·닫기가 다 보이고(아래 고정), 가운데만 움직인다. 오른쪽 위 닫기로도 닫힌다.
      const seen = () => page.evaluate(() => { const b = document.querySelector('.cd-box').getBoundingClientRect(); return ['.pb-price b', '[data-pb-buy]', '.cd-acts [data-pb-stop]', '.cd-x'].filter(s => { const r = document.querySelector(`.cd-box ${s}`).getBoundingClientRect(); return !(r.top >= b.top && r.bottom <= b.bottom && r.bottom <= innerHeight && r.right <= b.right); }); });
      assert.deepEqual(await seen(), [], '값·구매·닫기가 보인다');
      await page.$eval('.cd-box .pb-lookbody', e => { e.scrollTop = e.scrollHeight; }); assert.deepEqual(await seen(), []); await snap(page, `buy-1-look-${name}-end-${tag}`);
      if (i === 0) { await page.click('.cd-x'); await page.waitForFunction(() => !document.querySelector('.cd-box')); } else await shut();
    }
    assert.equal(w.count('product_buy_prepare'), 0, '보기만 해서는 거래를 만들지 않는다');
    // 책: 확인 창 → 취소하면 아무것도 안 보냄 → 다시 열어 산다.
    const confirm = async i => { await page.$eval(card(i, 'data-lm-prodbuy'), b => b.click()); await page.waitForSelector('.cd-box [data-pb-go]', { timeout: 15000 }); };
    await confirm(1); assert.equal(await page.$eval('[data-pb-go]', b => b.disabled), true);
    assert.match(await boxText(), /동네 산책 안내서[\s\S]*책 · PDF[\s\S]*상품값\s*7 RVN[\s\S]*이용료 1% · 상품값에 포함\s*0\.07 RVN[\s\S]*네트워크 수수료\s*0\.00226 RVN[\s\S]*합계\s*7\.00226 RVN[\s\S]*잔액\s*25 RVN[\s\S]*판매자[\s\S]*다시 받기\s*90일[\s\S]*판매자 컴퓨터가 켜져 있을 때 받아요[\s\S]*되돌릴 수 없어요[\s\S]*위 칸에 표시하면 구매할 수 있어요[\s\S]*7\.00226 RVN 보내고 구매/);
    assert.equal(await page.$eval('.cd-box .pb-live', e => getComputedStyle(e, '::before').content), 'none', '고를 것처럼 보이는 동그라미 없음');
    await clean(); await snap(page, `buy-2-confirm-${tag}`); await page.$eval('.cd-box', e => { e.scrollTop = e.scrollHeight; }); await snap(page, `buy-2-confirm-end-${tag}`);
    await page.evaluate(() => document.querySelector('[data-pb-go]').click()); await shut(); assert.equal(w.chain.length, 0); assert.ok(w.count('product_buy_cancel') >= 1);
    w.signal = { state: 'closed' };
    // 12-22 꺼진 것이 확인된 판매자: 결제 단추 자체가 없고, 돈이 안 나갔다고 말한다. 켜지면 그대로 산다.
    await page.$eval(card(1, 'data-lm-prodbuy'), b => b.click()); await page.waitForFunction(() => /판매자가 켜지면 살 수 있어요/.test(document.querySelector('.cd-box')?.innerText ?? ''), { timeout: 15000 });
    assert.equal(await page.$('.cd-box [data-pb-go]'), null); assert.match(await boxText(), /돈은 나가지 않았어요/); await shut(); assert.equal(w.chain.length, 0);
    w.signal = { auto: true };
    await confirm(1);
    await page.click('[data-pb-agree]'); assert.ok(!(await boxText()).includes('위 칸에 표시하면'), '표시하면 안내가 사라진다'); await page.click('[data-pb-go]');
    await page.waitForSelector('.cd-box [data-pb-save]', { timeout: 20000 }); assert.match(await boxText(), /결제하고 파일을 받았어요/); assert.equal(w.chain.length, 1); await clean(); await snap(page, `buy-3-got-book-${tag}`); await shut();
    await page.waitForFunction(() => document.querySelector('#tr-balance').textContent.match(/17\.99774\sRVN/), { timeout: 5000 });
    // 노래: 자세히 → 구매 → 받아서 그 자리에서 듣기.
    await page.$eval(card(0, 'data-lm-look'), b => b.click()); await page.waitForSelector('.cd-box [data-pb-buy]'); await page.$eval('[data-pb-buy]', b => b.click());
    await page.waitForSelector('.cd-box [data-pb-go]', { timeout: 15000 }); await page.click('[data-pb-agree]'); await page.click('[data-pb-go]');
    await page.waitForSelector('.cd-box [data-pb-open]', { timeout: 20000 }); await page.click('[data-pb-open]'); await page.waitForFunction(() => document.querySelector('.cd-box [data-pb-media] audio') && /내용이 같아요/.test(document.querySelector('.cd-box [data-pb-say]').textContent), { timeout: 10000 });
    // 정말 재생되나: 길이가 원본과 같고, 누르면 시간이 간다. 열었으면 「열기」는 없고 「저장」이 주 단추.
    assert.equal(await textOf(page, '.cd-box [data-pb-media] .mp-time'), '0:00 / 0:03'); await page.click('.cd-box [data-pb-media] .mp-go'); await page.waitForFunction(() => document.querySelector('.cd-box [data-pb-media] audio').currentTime > 0.3, { timeout: 5000 });
    assert.equal(await page.$eval('[data-pb-open]', b => b.checkVisibility()), false); assert.equal(await page.$eval('[data-pb-save]', b => b.classList.contains('ghost')), false); await page.click('.cd-box [data-pb-media] .mp-go');
    await page.click('[data-pb-save]'); await page.waitForSelector('.cd-box [data-lk-reveal]'); assert.deepEqual(rust.st.saved.map(x => [x.ext, x.size]), [['wav', 24044]]); await page.click('[data-lk-reveal]'); await page.waitForFunction(() => true); assert.deepEqual(rust.st.revealed, [1]);
    await clean(); await snap(page, `buy-3-got-song-${tag}`); await shut(); assert.equal(w.chain.length, 2);
    // 파일(1 RVN 미만 → 이용료 줄 없음): 전해졌는지 모르면 다시 내지 않고 같은 거래만 찾는다.
    w.net = 'lost'; await confirm(2); assert.ok(!(await boxText()).includes('이용료')); await page.click('[data-pb-agree]'); await page.click('[data-pb-go]');
    await page.waitForSelector('.cd-box [data-pb-retry]', { timeout: 20000 }); assert.match(await boxText(), /손글씨 글꼴 묶음[\s\S]*다시 결제하지 않았어요[\s\S]*보내려던 돈\s*0\.50226 RVN[\s\S]*거래 번호[\s\S]*결제 다시 확인/); await clean(); await snap(page, `buy-4-unsure-${tag}`); await shut();
    const signed = w.count('product_buy_sign'); await page.$eval(card(2, 'data-lm-prodbuy'), b => b.click()); await page.waitForSelector('.cd-box [data-pb-retry]', { timeout: 10000 });
    w.net = 'ok'; await page.click('[data-pb-retry]'); await page.waitForSelector('.cd-box [data-pb-save]', { timeout: 20000 }); assert.equal(w.count('product_buy_sign'), signed, '새 거래를 만들지 않는다'); assert.equal(w.chain.length, 3); await shut();
    // 이미 산 것을 또 누르면 결제 대신 다시 받기.
    await page.$eval(card(1, 'data-lm-prodbuy'), b => b.click()); await page.waitForSelector('.cd-box [data-pb-save]', { timeout: 10000 }); assert.match(await boxText(), /이미 샀어요/); assert.equal(await page.$('.cd-box [data-pb-go]'), null); await shut();
    // 산 파일 칸.
    await page.click('#lm-tabs [data-lm-tab="bought"]'); await page.waitForFunction(() => document.querySelectorAll('#lm-list .pb-got [data-pb-save]').length === 3, { timeout: 10000 });
    assert.equal(await textOf(page, '.lm-head h3'), '구매 내역 3개');
    assert.ok(await page.$$eval('.pb-got', rows => rows.every(row => {
      const rect = s => row.querySelector(s).getBoundingClientRect();
      return row.offsetWidth === row.parentElement.clientWidth && row.querySelector('.pb-state').textContent === '받음' &&
        row.innerText.includes('산 날부터 90일 동안 다시 받을 수 있어요') && row.innerText.includes('까지') &&
        (innerWidth === 400 ? rect('.pb-acts').top >= rect('.pb-file').bottom : rect('.pb-acts').left >= rect('.pb-file').right);
    })));
    assert.match(spaced(await textOf(page, '#lm-list')), /7\.00226 RVN/);
    assert.doesNotMatch(await textOf(page, '#lm-list'), /약 [0-9,]+원/);
    await page.$eval('#lm-tabs', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, `buy-5-bought-${tag}`);
    const list = await page.$eval('#lm-list', e => e.innerText); for (const f of FORBIDDEN) assert.ok(!list.includes(f), `${f}: ${list}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errors, []); await page.close();
  });
}

test('살 수 없을 때: 파일이 안 받아지면 결제 단추가 없고, 확인이 안 되면(503) 거래를 만들지 않고, 판매가 끝났으면 그렇게 말한다', async () => {
  const sc = await publicScene(), { w, id } = sc, rust = fakeRust({ world: w, shelf: { notes: sc.notes, docs: {} }, publicFiles: {} });
  const { page, errors } = await openPage({ width: 400, theme: 'light', rust, reduced: true, enter: false });
  await page.evaluate(() => document.querySelector('nav a[data-page="trade"]').click());
  await page.waitForFunction(() => document.querySelectorAll('#page-trade.on #lm-list .lm-prod').length === 3, { timeout: 20000 });
  const tryBuy = async i => { await page.$eval(`#lm-list .lm-prod[data-lm-prod="${id[i]}"] [data-lm-prodbuy]`, b => b.click()); await page.waitForSelector('.cd-box .cd-bad', { timeout: 15000 }); const t = await page.$eval('.cd-box', e => e.innerText); assert.equal(await page.$('.cd-box [data-pb-go]'), null); await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.cd-box')); return t; };
  sc.items[1].fileDown = true; assert.match(await tryBuy(1), /파일을 받을 수 없어서 결제를 막았어요/);
  sc.items[0].down = true; assert.match(await tryBuy(0), /돈은 나가지 않았어요/);
  w.items.splice(2, 1); assert.match(await tryBuy(2), /끝났|돈은 나가지 않았어요/);
  assert.equal(w.count('product_buy_prepare'), 0, '거래를 만들지도 않는다'); assert.equal(w.chain.length, 0); assert.deepEqual(errors, []); await page.close();
});

/* ── 12-17 올리기: 미리듣기 조각 · 표지(파일 안 그림 제안) · 맛보기 · 소개 규칙 · 「사는 사람이 보는 모습」 ── */
/** 저장·deflate 만 쓰는 작은 ZIP. */
function zip(list) {
  const parts = [], dir = []; let at = 0;
  const crc = b => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return (~c) >>> 0; };
  for (const [name, data, pack] of list) {
    const n = Buffer.from(name), raw = Buffer.from(data), body = pack ? deflateRawSync(raw) : raw, h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(pack ? 8 : 0, 8); h.writeUInt32LE(crc(raw), 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); h.copy(c, 10, 8, 28); c.writeUInt16LE(0, 30); c.writeUInt32LE(at, 42);
    parts.push(h, n, body); dir.push(c, n); at += 30 + n.length + body.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(list.length, 8); e.writeUInt16LE(list.length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
}
const imgSize = b => { let o = 2; while (o < b.length) { const m = b[o + 1], n = b.readUInt16BE(o + 2); if (m >= 0xc0 && m <= 0xc3) return [b.readUInt16BE(o + 7), b.readUInt16BE(o + 5)]; o += 2 + n; } return null; };
for (const [width, theme] of [[400, 'light'], [1440, 'dark']]) {
  const tag = `${width}-${theme}`;
  test(`올리기 ${tag}: 노래 미리듣기(고른 곳 30초 · 켜고 끄기) · 표지 · 소개 규칙 · 사는 사람이 보는 모습 → 서명 문서의 media·preview 칸`, async () => {
    const sc = await publicScene(), cover = join(work, 'cover-song.png'), long = join(work, '늦은 버스.wav'); writeFileSync(cover, sc.publicFiles[sc.id[0]][0]); writeFileSync(long, wav(75));
    const rust = fakeRust({ publishDelay: 30 }), { page, errors } = await openPage({ width, theme, rust, reduced: true });
    await addSong(page, long, '4.5'); await page.waitForFunction(() => document.querySelector('#ss-seen audio')?.duration > 1, { timeout: 15000 });
    assert.equal(await textOf(page, '#ss-hear-range'), '0:25 ~ 0:55'); assert.match(await textOf(page, '#ss-hear-note'), /30초는 누구나 들을 수 있어요/);
    assert.equal(await page.$eval('#ss-seen audio', a => Math.round(a.duration)), 30);
    assert.ok(await page.$$eval('#ss-wave i.ss-hearing', l => l.length) > 15, '파형에 들려줄 곳이 보인다');
    await page.$eval('#ss-hear-at', e => { e.value = '40'; e.dispatchEvent(new Event('input')); });
    await page.waitForFunction(() => document.getElementById('ss-problems').textContent.includes('미리듣기를 만드는 중')); await page.waitForFunction(() => !document.getElementById('ss-problems').textContent.includes('미리듣기'), { timeout: 15000 });
    await (await page.$('#ss-pic-file')).uploadFile(cover); await page.waitForFunction(() => document.querySelector('#ss-seen .pb-cover img')?.naturalWidth > 0 && document.getElementById('ss-cover-img').naturalWidth > 0, { timeout: 10000 });
    const intro = v => page.$eval('#ss-intro', (e, x) => { e.value = x; e.dispatchEvent(new Event('input')); }, v);
    await intro('여기서 들어요 https://example.com'); assert.match(await textOf(page, '#ss-problems'), /링크를 넣을 수 없어요/); await page.click('#ss-rights'); assert.equal(await page.$eval('#ss-go', b => b.disabled), true);
    await intro('막차를 기다리며 쓴 노래예요. 기타 하나로 시작해 뒤에는 건반이 들어와요.'); await page.click('[data-genre="ballad"]'); assert.equal(await page.$eval('#ss-go', b => b.disabled), false);
    await page.waitForSelector('#ss-seen .mp-go:not(:disabled)', { timeout: 10000 }); const seen = spaced(await page.$eval('#ss-seen', e => e.innerText)); assert.match(seen, /사는 사람이 보는 모습[\s\S]*늦은 버스[\s\S]*노래 · 발라드 · WAV[\s\S]*내 가게[\s\S]*미리듣기[\s\S]*0:00 \/ 0:30[\s\S]*막차를 기다리며[\s\S]*4\.5 RVN/);
    await page.$eval('#ss-player', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, `sell-8-preview-cover-${tag}`); await page.$eval('#ss-seen', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, `sell-9-seen-song-${tag}`); await seenFits(page);
    await noOverflowAndOneLineButtons(page, width);
    await page.click('#ss-go'); await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
    const v = S.verifyProductLock(JSON.parse(rust.st.products[0].doc)), [img, hear] = rust.st.open;
    assert.deepEqual(v.doc.media, [{ sha256: sha(img.bytes), cid: S.cidV1RawOf(sha(img.bytes)) }]); assert.deepEqual([v.doc.preview.seconds, v.doc.preview.cipher.sha256, v.doc.preview.cipher.size], [30, sha(hear.bytes), hear.bytes.length]);
    assert.deepEqual([img.mime, hear.mime], ['image/jpeg', 'audio/wav']); assert.ok(hear.bytes.length < 2 * 1024 * 1024); assert.deepEqual([hear.bytes.readUInt16LE(22), hear.bytes.readUInt32LE(24), hear.bytes.readUInt16LE(34)], [1, 22050, 16]);
    assert.ok(Math.abs(hear.bytes.readInt16LE(44)) < 50, '앞을 서서히 연다'); assert.equal(await visible(page, '#ss-seen'), false, '올린 뒤에는 미리 보기를 치운다');
    const body = JSON.parse(rust.st.products[0].doc); assert.equal(v.productId, S.productIdOf((({ sig, ...b }) => b)(body)));
    assert.deepEqual(errors, []); await page.close();
  });
  test(`올리기 ${tag}: 책(EPUB 안 표지 제안 → 눌러야 쓴다 · 맛보기 3장까지) · 파일(화면 그림)`, async () => {
    const sc = await publicScene(), P = sc.publicFiles[sc.id[1]], epub = join(work, 'walk.epub'), p1 = join(work, 'p1.png'), p2 = join(work, 'p2.png'), f1 = join(work, 'screen.png'), z = join(work, 'font.zip');
    writeFileSync(epub, zip([['mimetype', 'application/epub+zip'], ['META-INF/container.xml', '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>', true],
      ['OEBPS/book.opf', '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="c" href="img/cover.png" media-type="image/png" properties="cover-image"/></manifest></package>', true], ['OEBPS/img/cover.png', P[0], true]]));
    writeFileSync(p1, P[1]); writeFileSync(p2, P[2]); writeFileSync(f1, sc.publicFiles[sc.id[2]][0]); writeFileSync(z, zip([['글꼴.txt', '가나다']]));
    const rust = fakeRust({ publishDelay: 30 }), { page, errors } = await openPage({ width, theme, rust, reduced: true });
    await pickKind(page, 'book'); await addFile(page, epub, '동네 산책 안내서', '7');
    await page.waitForFunction(() => document.getElementById('ss-pic-found').checkVisibility() && document.getElementById('ss-pic-found-img').naturalWidth > 0, { timeout: 10000 });
    assert.equal(await page.$$eval('#ss-pic-row .ss-pic', l => l.length), 0, '누르기 전에는 쓰지 않는다'); await page.$eval('#ss-pics', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, `sell-8-epub-cover-${tag}`);
    await page.click('#ss-pic-use'); for (const f of [p1, p2]) { const n = await page.$$eval('#ss-pic-row .ss-pic', l => l.length); await (await page.$('#ss-pic-file')).uploadFile(f); await page.waitForFunction(k => document.querySelectorAll('#ss-pic-row .ss-pic').length === k + 1, { timeout: 10000 }, n); }
    await page.$eval('#ss-intro', e => { e.value = '걸어서 한 시간, 골목 열두 곳 이야기'; e.dispatchEvent(new Event('input')); });
    await page.waitForFunction(() => document.querySelector('#ss-seen [data-pb-count]')?.textContent === '1 / 2'); await page.$eval('#ss-pics', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, `sell-8-book-pics-${tag}`); await page.$eval('#ss-seen', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, `sell-9-seen-book-${tag}`); await seenFits(page); assert.equal(await page.$$eval('.ss-days [data-days]', l => new Set(l.map(b => Math.round(b.getBoundingClientRect().top))).size), 1, '다시 받기 단추 한 줄'); await noOverflowAndOneLineButtons(page, width);
    await stampDone(page); const v = S.verifyProductLock(JSON.parse(rust.st.products[0].doc)); assert.equal(v.doc.media.length, 3); assert.equal(v.doc.preview, undefined); assert.deepEqual(imgSize(rust.st.open[0].bytes), [600, 800]);
    await page.click('#ss-next'); await pickKind(page, 'digital'); await addFile(page, z, '손글씨 글꼴 묶음', '0.5'); assert.equal(await page.$$eval('#ss-pic-row .ss-pic', l => l.length), 0, '앞 상품 그림을 물려받지 않는다');
    await (await page.$('#ss-pic-file')).uploadFile(f1); await page.waitForFunction(() => document.querySelector('#ss-seen .pb-cover img')?.naturalWidth > 0); await page.$eval('#ss-seen', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, `sell-9-seen-file-${tag}`);
    assert.deepEqual(errors, []); await page.close();
  });
}
test('미리듣기를 끄면 칸이 없다 · 아주 짧은 곡은 절반까지만 · SVG 는 표지로 못 쓴다', async () => {
  const rust = fakeRust({ publishDelay: 30 }), { page, errors } = await openPage({ width: 1440, rust, reduced: true });
  await addSong(page); await page.waitForFunction(() => document.querySelector('#ss-seen audio')?.duration > 0, { timeout: 15000 }); assert.equal(await page.$eval('#ss-seen audio', a => Math.round(a.duration)), 1, '3초 곡은 1초');
  const svg = join(work, 'x.png'); writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'); await (await page.$('#ss-pic-file')).uploadFile(svg); await page.waitForFunction(() => /쓸 수 없어요/.test(document.getElementById('ss-pic-say').textContent));
  await page.click('#ss-hear-on'); await page.waitForFunction(() => !document.querySelector('#ss-seen audio')); assert.match(await textOf(page, '#ss-hear-note'), /미리듣기 없이/);
  await stampDone(page); const d = JSON.parse(rust.st.products[0].doc); assert.ok(!('preview' in d)); assert.deepEqual(d.media, []); assert.equal(rust.st.open.length, 0);
  assert.deepEqual(errors, []); await page.close();
});

test('처음 올릴 때 한 번만 묻는다: 기본 = 저절로 보내기 · 「내가 보고 보내기」는 확인해야 넘어감 · 그만두면 아무것도 안 함 · 이미 켜져 있으면 안 묻음', async () => {
  const rust = fakeRust({ publishDelay: 30 }), { page, errors } = await openPage({ width: 400, theme: 'light', rust, reduced: true, ask: true });
  await addSong(page); await page.click('#ss-rights'); await page.click('#ss-go'); await page.waitForSelector('.cd-box input[value=auto]');
  assert.equal(await page.$eval('.cd-box input[value=auto]', e => e.checked), true); assert.equal(rust.st.autoSet, undefined, '누르기 전에는 켜지 않는다'); await snap(page, 'sell-10-ask-400-light');
  await page.click('.cd-box .ghost'); await page.waitForFunction(() => /그만뒀어요/.test(document.getElementById('ss-say').textContent)); assert.equal(rust.st.signs + rust.st.stored.size + rust.st.publishes, 0); assert.equal(rust.st.autoSet, undefined);
  await page.click('#ss-go'); await page.waitForSelector('.cd-box input[value=hand]'); await page.click('.cd-box input[value=hand]');
  assert.equal(await page.$eval('.cd-box .cd-go', b => b.disabled), true); assert.match(await textOf(page, '.cd-box [data-hand]'), /팔리면 내가 눌러야 산 사람이 받아요/);
  await page.click('.cd-box [data-hand] input'); await page.click('.cd-box .cd-go'); await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
  assert.equal(rust.st.autoSet, undefined, '내가 보고 보내기 = 켜지 않는다');
  await page.click('#ss-next'); await addSong(page, songFile2); await page.click('#ss-rights'); await page.click('#ss-go'); await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 }); assert.equal(await page.$('.cd-box'), null, '두 번 묻지 않는다');
  assert.deepEqual(errors, []); await page.close();
  const r2 = fakeRust({ publishDelay: 30 }), b = await openPage({ width: 1440, rust: r2, reduced: true, ask: true });
  await b.page.evaluate(() => localStorage.removeItem('rv-sell-send-asked')); await addSong(b.page); await b.page.click('#ss-rights'); await b.page.click('#ss-go'); await b.page.waitForSelector('.cd-box .cd-go'); await b.page.click('.cd-box .cd-go');
  await b.page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 }); assert.equal(r2.st.autoOn, true); await b.page.close();
  const r3 = fakeRust({ publishDelay: 30, autoOn: true }), c = await openPage({ width: 1440, rust: r3, reduced: true, ask: true });
  await c.page.evaluate(() => localStorage.removeItem('rv-sell-send-asked')); await addSong(c.page); await c.page.click('#ss-rights'); await c.page.click('#ss-go'); await c.page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent === '올렸어요', { timeout: 20000 });
  assert.equal(r3.st.autoSet, undefined); await c.page.close();
});

test('같은 이름의 옛 글이 장터에 남아 있으면 「옛 글을 내려야 순위에 들어가요」', async () => {
  const rust = fakeRust({ publishDelay: 30 }), old = makeProduct(A, SHOP, { kind: 'music', price: '300000000', title: '두 번 올린 노래' });
  rust.st.products.push({ productId: old.productId, doc: JSON.stringify(old.doc), linkId: 'desk' }); rust.st.accepted.push(old.productId); rust.st.myNotes = [makeNote(A, SHOP, old, { at: Math.floor(Date.now() / 1000) - 60 })];
  const { page, errors } = await openPage({ width: 1440, rust, reduced: true }); await addSong(page); await page.$eval('#ss-title', e => { e.value = '두 번 올린 노래'; e.dispatchEvent(new Event('input')); }); await stampDone(page);
  await page.waitForFunction(() => /옛 글을 내려야 순위에 들어가요/.test(document.getElementById('ss-say').textContent), { timeout: 10000 }); assert.deepEqual(errors, []); await page.close();
});

test('새 곡 목록: 표지·미리듣기 단추 · 넓은 창은 오른쪽에 고른 상품 · 좁은 창은 종류와 장르가 한 줄씩 · 중고는 아래', async () => {
  const sc = await publicScene(), { w, id } = sc, rust = fakeRust({ world: w, scene: musicScene(M), shelf: { notes: sc.notes, docs: {} }, publicFiles: sc.publicFiles });
  const { page, errors } = await openPage({ width: 1440, theme: 'dark', rust, reduced: true, enter: false });
  await page.evaluate(() => document.querySelector('nav a[data-page="trade"]').click()); await page.waitForFunction(() => document.querySelectorAll('#page-trade.on #lm-list .lm-prod').length === 3, { timeout: 20000 });
  await page.click('#lm-chips [data-lm-cat="music"]'); await page.waitForSelector('#lm-music [data-lm-view="chart"]'); await page.click('[data-lm-view="chart"]'); await page.waitForSelector('#lm-chart .lm-rank', { timeout: 15000 });
  await page.click('[data-lm-genre="ballad"]'); await page.waitForSelector('#lm-chart [data-pb-hear]', { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('#lm-side .pb-cover img')?.naturalWidth > 0 && document.querySelector('#lm-side audio')?.duration > 1, { timeout: 10000 });
  assert.match(spaced(await textOf(page, '#lm-side')), /늦은 버스[\s\S]*구매/); assert.equal(await page.$eval('#lm-chart .lm-songs', e => new Set([...e.querySelectorAll('.lm-see')].map(b => b.textContent)).size), 1, '같은 목록의 단추는 같은 말');
  await page.$eval('#lm-chart .lm-song [data-pb-cover]', e => e.scrollIntoView({ block: 'center' })); await page.waitForFunction(() => document.querySelector('#lm-chart .lm-song [data-pb-cover] img')?.naturalWidth > 0, { timeout: 10000 });
  await page.click('#lm-chart [data-pb-hear]'); await page.waitForFunction(() => document.querySelector('#lm-chart [data-pb-hear]').getAttribute('aria-pressed') === 'true', { timeout: 5000 }); await page.click('#lm-chart [data-pb-hear]'); await page.waitForFunction(() => document.querySelector('#lm-chart [data-pb-hear]').getAttribute('aria-pressed') === 'false');
  await page.$eval('#lm-music', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, 'market-9-side-1440-dark');
  await page.$eval('#lm-chart .lm-songlook', b => b.click()); assert.equal(await page.$('.cd-box'), null, '넓은 창에서는 옆 칸에 보인다');
  await page.$eval('#lm-side [data-pb-buy]', b => b.click()); await page.waitForSelector('.cd-box [data-pb-go]', { timeout: 15000 }); await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.cd-box')); assert.equal(w.chain.length, 0);
  await page.setViewport({ width: 400, height: 900 }); assert.equal(await page.$eval('#lm-side', e => e.checkVisibility()), false);
  for (const s of ['#lm-chips', '.lm-genres']) assert.equal(await page.$eval(s, e => new Set([...e.children].map(b => Math.round(b.getBoundingClientRect().top))).size), 1, `${s} 한 줄`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)); assert.equal(await page.evaluate(() => document.getElementById('um-host').checkVisibility()), false); assert.ok(await page.evaluate(() => !!(document.getElementById('lm-list').compareDocumentPosition(document.getElementById('um-host')) & Node.DOCUMENT_POSITION_FOLLOWING)), '중고는 아래');
  await page.$eval('#lm-chart .lm-songlook', b => b.click()); await page.waitForSelector('.cd-box .pb-look', { timeout: 10000 }); await page.keyboard.press('Escape');
  await page.$eval('#lm-chips', e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); await snap(page, 'market-9-chips-400-dark'); assert.ok(id); assert.deepEqual(errors, []); await page.close();
});
