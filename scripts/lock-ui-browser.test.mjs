// RV-LOCK v1 in real Chrome (production dist, synthetic fixture, MOCK chain/IPFS/key store only; nothing reaches a node, IPFS daemon, wallet or network).
// Covers: wizard with encryption on (key stored BEFORE pinning, ciphertext pinned, short clip separate, issuing blocked until the key file is saved),
// seller panel (valid request → grant; forged / non-payer / unconfirmed / garbage refused), buyer panel (request → grant → decrypt → play;
// wrong grant, tampered ciphertext, cancel mid-way leave nothing), and 390/1440 × light/dark contrast + overflow of the new screens.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { mkdtempSync, rmSync, mkdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..');
const built = await build({ entryPoints: [join(root, 'scripts/fixtures/lock-entry.ts')], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const L = mod.exports;
// 🔒 옛 이름 발행 화면 흐름 시험은 잠금(CREATOR_PUBLISH_PAUSED)이 풀릴 때만 돈다(지우지 않는다). 지갑 core 가 옛 RV. 새 발행을 늘 막으므로 풀 때 새 이름 규칙으로 다시 쓴다.
const PAUSED_SKIP = L.CREATOR_PUBLISH_PAUSED ? '「내 상품 올리기」 임시 잠금 중(src/creator-pause.ts) — 옛 RV. 이름으로 올리고 등록하는 화면 흐름. 잠금 해제 때 새 이름 규칙으로 다시 쓴다' : false;

const RECEIVING = 'RCJPGkCQi5NpBgtj8qkjGcSugfWRa3iQiS';
const SELLER_KEY = L.randomKey(), SELLER = L.addressOf(SELLER_KEY);
const PAYER_KEY = L.randomKey(), PAYER = L.addressOf(PAYER_KEY);
const OTHER_KEY = L.randomKey(), FEE_ADDR = L.addressOf(L.randomKey());
const TXID = 'ab'.repeat(32);
const OWNER = '11111111-1111-4111-8111-111111111111';
const ASSET = 'RV.M.LOCK_E2E';
const enc = s => new TextEncoder().encode(s);
const hex = b => Buffer.from(b).toString('hex');
const RVN = n => String(n * 100_000_000);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
/** A real, decodable mono 16-bit WAV (sine) so the wizard's real clip maker (AudioContext) can cut it. */
function wav(seconds, rate = 8000) {
  const n = seconds * rate, b = new Uint8Array(44 + n * 2), dv = new DataView(b.buffer);
  b.set(enc('RIFF')); dv.setUint32(4, 36 + n * 2, true); b.set(enc('WAVEfmt '), 8); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); b.set(enc('data'), 36); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.round(Math.sin(i / 12) * 12000), true);
  return b;
}
const TRACK = wav(3);

let work, dist, browser, server, origin, shotDir;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-lock-ui-'));
  shotDir = process.env.RV_LOCK_SHOTS || join(work, 'shots'); mkdirSync(shotDir, { recursive: true });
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
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: join(work, 'profile'),
    args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'] });
});
after(async () => { await browser?.close(); server?.close(); if (work && !process.env.RV_KEEP_WORK) rmSync(work, { recursive: true, force: true }); });

/** Mock Tauri side. Everything the lock screens touch is answered here; nothing else is reachable. */
function installHarness({ chain }) {
  const base = window.__TAURI_INTERNALS__.invoke;
  const calls = window.__calls = [];
  const pinned = window.__pinned = new Map();          // cid -> Uint8Array
  const names = window.__names = new Map();            // cid -> file name
  const secrets = window.__secrets = new Map();        // lock-keys/<name>.key
  window.__txConf = 8; window.__flip = false; window.__delay = 0; window.__rangeCalls = 0; window.__urlCount = 0;
  const realCreate = URL.createObjectURL.bind(URL);
  URL.createObjectURL = b => { window.__urlCount++; return realCreate(b); };
  const b64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
  const wrap = async (cmd, args) => {
    if (cmd === 'ipfs_add_file') { const bytes = Uint8Array.from(args.file.bytes); const cid = await window.__mockCid(Array.from(bytes)); pinned.set(cid, bytes); names.set(cid, args.file.name); calls.push({ cmd, name: args.file.name, size: bytes.length }); return { cid, name: args.file.name, size: bytes.length }; }
    if (cmd === 'cid_alive') return pinned.has(args.cid);
    if (cmd === 'sign_message') { calls.push({ cmd, address: args.address }); return { address: args.address, message: args.message, signature: await window.__sign(args.address, args.message) }; }
    if (cmd === 'name_taken') return false;
    if (cmd === 'node_status') { const s = await base(cmd, args); return { ...s, chain }; }
    if (cmd === 'wallet_balance') return { confirmed: 600, unconfirmed: 0 };
    if (cmd === 'receive_address') return { address: window.__sellerAddress, reused: true, mine: true };
    if (cmd === 'new_address') return window.__sellerAddress;
    // 12-07 받는 주소 자동(song_payto.rs) — 시험은 판매자 주소와 같은 주소를 돌려준다(옛 매니페스트 기대값 그대로).
    if (cmd === 'work_pay_address') return { address: window.__sellerAddress, label: 'song:' + args.key, made: false, hdIndex: 1, fromWords: true };
    if (cmd === 'issue_asset') { calls.push({ cmd }); return { txid: 'cd'.repeat(32), owner_token: args.name + '!' }; }
    if (cmd === 'market_list_assets') return [];
    if (cmd === 'market_chain_tip') return { chain, height: null, synced: false };
    if (cmd === 'plugin:dialog|open') { calls.push({ cmd }); return window.__pickedFolder ?? null; }
    if (cmd === 'lock_secret_get') { calls.push({ cmd, name: args.name }); return { hex: secrets.get(args.name) ?? null }; }
    if (cmd === 'lock_secret_put') { calls.push({ cmd, name: args.name }); if (secrets.has(args.name) && secrets.get(args.name) !== args.hex) throw new Error('EXISTS:덮어쓰지 않았어요'); secrets.set(args.name, args.hex); return { ok: true, created: true }; }
    if (cmd === 'lock_key_export') { calls.push({ cmd, asset: args.asset, dest: args.dest }); if (window.__exportFail) throw new Error('쓸 수 없는 폴더예요'); return { ok: true, path: args.dest + '/lockkey-' + args.asset + '.pxlock', verified: true, size: 300 }; }
    if (cmd === 'lock_tx_info') { calls.push({ cmd, txid: args.txid }); if (!window.__tx) throw new Error('없음'); return { ...window.__tx, confirmations: window.__txConf }; }
    if (cmd === 'creator_cid_read') { const b = pinned.get(args.cid); if (!b) throw new Error('없음'); return { size: b.length, data: b64(b) }; }
    if (cmd === 'lock_cid_range') {
      window.__rangeCalls++;
      const b = pinned.get(args.cid); if (!b) throw new Error('없음');
      if (window.__delay) await new Promise(r => setTimeout(r, window.__delay));
      const part = b.slice(args.offset, args.offset + args.length);
      if (window.__flip && part.length > 100) part[100] ^= 1;
      return { size: part.length, data: b64(part) };
    }
    return base(cmd, args);
  };
  window.__TAURI_INTERNALS__.invoke = wrap; window.__TAURI__.core.invoke = wrap;
}

async function openApp({ width = 1440, height = 900, theme = 'light', chain = 'regtest', extra = null } = {}) {
  const page = await browser.newPage();
  page.on('pageerror', e => { page.__errors = [...(page.__errors ?? []), e.message]; });
  await page.setViewport({ width, height });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', r => (new URL(r.url()).origin === origin && r.method() === 'GET') ? r.continue() : r.abort());
  await page.exposeFunction('__mockCid', bytes => L.mockCid(Uint8Array.from(bytes)));
  await page.exposeFunction('__sign', (address, message) => {
    const key = address === SELLER ? SELLER_KEY : address === PAYER ? PAYER_KEY : null;
    if (!key) throw Error('wrong address ' + address);
    return L.signMessageForTest(message, key);
  });
  await page.evaluateOnNewDocument(installFixture, { theme, sales: true, seller: true });
  await page.evaluateOnNewDocument(installHarness, { chain });
  await page.evaluateOnNewDocument(a => { window.__sellerAddress = a; window.__pickedFolder = '/tmp/lock-keys-folder'; }, SELLER);
  if (extra) await page.evaluateOnNewDocument(extra.fn, extra.arg);
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on') && !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 20000 });
  await page.evaluate(() => document.querySelector('nav')?.classList.add('more-open'));
  await page.click('nav a[data-page="games"]');
  await page.waitForFunction(() => document.querySelector('#page-games.on'));
  return page;
}
const text = (page, sel) => page.$eval(sel, e => e.tagName === 'TEXTAREA' ? e.value : e.textContent.replace(/\s+/g, ' ').trim());
const stepNow = page => page.evaluate(() => Number([...document.querySelectorAll('#page-creator .cw-panel')].find(p => !p.hidden)?.dataset.step));
async function next(page, want) { await page.click('#cw-next'); await page.waitForFunction(w => Number([...document.querySelectorAll('#page-creator .cw-panel')].find(p => !p.hidden)?.dataset.step) === w, { timeout: 10000 }, want); }
async function dropFiles(page, files) {
  await page.evaluate(list => {
    const dt = new DataTransfer();
    for (const f of list) dt.items.add(new File([Uint8Array.from(f.bytes)], f.name, { type: f.type }));
    document.querySelector('#cw-drop').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, files.map(f => ({ name: f.name, type: f.type, bytes: Array.from(f.bytes) })));
}
const setValue = (page, sel, v) => page.$eval(sel, (e, val) => { e.value = val; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, v);

function textContrast(scope) {
  const parse = c => { const v = c.match(/[\d.]+/g)?.map(Number); if (!v || v.length < 3) return [0, 0, 0, 0]; return c.startsWith('color(') ? [v[0], v[1], v[2], v[3] ?? 1] : [v[0] / 255, v[1] / 255, v[2] / 255, v[3] ?? 1]; };
  const over = (a, b) => [...a.slice(0, 3).map((x, i) => x * a[3] + b[i] * (1 - a[3])), 1];
  const lum = c => { const f = x => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const opacityOf = el => { let o = 1; for (let p = el; p; p = p.parentElement) o *= parseFloat(getComputedStyle(p).opacity); return o; };
  const out = [];
  for (const n of document.querySelectorAll(scope + ' *')) {
    if (![...n.childNodes].some(t => t.nodeType === 3 && t.textContent.trim())) continue;
    const r = n.getBoundingClientRect(), s = getComputedStyle(n);
    if (!r.width || !r.height || s.visibility !== 'visible' || n.closest('[hidden]') || (n.disabled && n.tagName === 'BUTTON')) continue;
    const chain = []; for (let p = n; p; p = p.parentElement) chain.unshift(p);
    let gradient = false;
    const bg = chain.reduce((acc, p) => { const st = getComputedStyle(p); if (st.backgroundImage !== 'none' && p !== document.documentElement && p !== document.body) gradient = true; return over(parse(st.backgroundColor), acc); }, [1, 1, 1, 1]);
    const raw = parse(s.color); const fg = over([raw[0], raw[1], raw[2], raw[3] * opacityOf(n)], bg);
    out.push({ el: (n.id ? '#' + n.id : n.tagName.toLowerCase()) + '「' + n.textContent.trim().slice(0, 20) + '」', ratio: Math.round(ratio(fg, bg) * 100) / 100, gradient });
  }
  return out;
}
const overflow = (page, scope) => page.evaluate(sc => {
  const vw = document.documentElement.clientWidth, out = [];
  for (const e of document.querySelectorAll(sc + ' *')) {
    const r = e.getBoundingClientRect(); if (!r.width || e.closest('[hidden]')) continue;
    // 가로로 넘기는 줄(장터 종류 칩 · 「›」 단추) 안은 일부러 화면 밖에 있다 — layout-check 의 scrollable 과 같은 기준.
    let scroller = false; for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const ps = getComputedStyle(p); if (/(auto|scroll)/.test(ps.overflowX) && p.scrollWidth > p.clientWidth + 1) { scroller = true; break; } }
    if (scroller) continue;
    const card = e.closest('.card'); const limit = Math.min(vw, card && card !== e ? card.getBoundingClientRect().right : vw);
    let right = r.right;
    for (const t of e.childNodes) if (t.nodeType === 3 && t.textContent.trim()) { const range = document.createRange(); range.selectNodeContents(t); for (const q of range.getClientRects()) right = Math.max(right, q.right); }
    if (right > limit + 1) out.push((e.id ? '#' + e.id : e.tagName.toLowerCase()) + ':' + Math.round(right) + '>' + Math.round(limit));
  }
  return out.slice(0, 10);
}, scope);
async function audit(page, scope, label) {
  await page.mouse.move(1, 1);
  await page.waitForFunction(() => document.getAnimations().filter(a => a.playState === 'running' && !(a.effect?.getComputedTiming?.().iterations === Infinity)).length === 0, { timeout: 5000 }).catch(() => {});
  const all = await page.evaluate(textContrast, scope);
  await page.screenshot({ path: join(shotDir, `${label}.png`), fullPage: true });
  const low = all.filter(r => !r.gradient && r.ratio < 4.5), over = await overflow(page, scope);
  assert.ok(all.length > 5, `${label}: nothing measured`);
  assert.deepEqual(low, [], `${label} low contrast`); assert.deepEqual(over, [], `${label} overflow`);
}

/* ── fixtures for the buyer/seller screens (a locked product published in node, its bytes preloaded into the page's mock IPFS) ── */
async function product() {
  const K = L.newProductKey();
  const pin = new L.MockPinAdapter();
  const clip = wav(2);
  const r = await L.legacyManifestForTest({ type: 'music', asset: ASSET, title: '잠긴 노래', description: '', priceAtoms: RVN(20), creatorAddress: SELLER, receivingAddress: RECEIVING,
    files: [{ path: 'song.wav', bytes: TRACK, mime: 'audio/wav' }, { path: 'cover.png', bytes: PNG, mime: 'image/png', role: 'cover' }],
    details: { previewFile: 'preview-clip.wav', previewStartMs: 0, previewEndMs: 2000 }, now: new Date('2026-10-13T00:00:00Z'),
    lock: { key: K, previewClip: { path: 'preview-clip.wav', bytes: clip, mime: 'audio/wav' } } }, pin, async (_a, m) => L.signMessageForTest(m, SELLER_KEY));
  r.pinned = [...pin.stored.entries()].map(([cid, b]) => [cid, Array.from(b)]);
  r.key = K;
  r.tx = { txid: TXID, blockHeight: 2000, inputAddresses: [PAYER], outputs: [
    { atoms: RVN(19), scriptHex: L.p2pkhScriptHex(RECEIVING) },
    { atoms: RVN(1), scriptHex: L.p2pkhScriptHex(FEE_ADDR) },
    { atoms: '0', scriptHex: L.memoScriptAccount({ gameIndex: L.OPEN_MARKET_GAME_INDEX, itemId: L.bondedItemId(ASSET), ownerId: OWNER, nonce: 1 }) }] };
  return r;
}
const prep = ({ r, sellerHasKey, purchase }) => ({ fn: (a) => {
  const w = window; const set = () => {
    w.__tx = a.tx;
    for (const [cid, arr] of a.pinned) w.__pinned.set(cid, Uint8Array.from(arr));
    if (a.sellerHasKey) w.__secrets.set('s.' + a.asset, a.keyHex);
    localStorage.setItem('rv-creator-mine-v1', JSON.stringify([{ asset: a.asset, title: '잠긴 노래', type: 'music', manifestCid: a.manifestCid, txid: 'cd'.repeat(32), receivingAddress: a.receiving, at: '2026-10-13T00:00:00.000Z' }]));
    if (a.purchase) localStorage.setItem('rv-market-purchases-v1', JSON.stringify([{ asset: a.asset, title: '잠긴 노래', txid: a.tx.txid, sellerRvn: '19', feeRvn: '1', at: '2026-10-13T00:00:00.000Z', manifestCid: a.manifestCid, assetReceived: false }]));
  };
  // installHarness runs first (same document, earlier script); defer until it exists.
  const t = setInterval(() => { if (w.__pinned) { clearInterval(t); set(); } }, 1);
}, arg: { pinned: r.pinned, tx: r.tx, asset: ASSET, manifestCid: r.manifestCid, keyHex: hex(r.key), receiving: RECEIVING, sellerHasKey, purchase } });

/* ═════════════ A. wizard with encryption on ═════════════ */
test('wizard (music, encryption on by default): key saved on this computer BEFORE anything is pinned · ciphertext pinned · short clip separate · issuing blocked until the key file is saved', { timeout: 300_000, skip: PAUSED_SKIP }, async () => {
  const page = await openApp();
  await page.click('#creator-open');
  await page.waitForFunction(() => document.querySelector('#page-creator.on'));
  await page.click('#dp-detail');
  await page.waitForFunction(() => document.querySelector('#page-creator').dataset.mode === 'wizard');
  assert.match(await text(page, '#cw-guide'), /암호화를 켜면.*열람 요청.*직접 전달.*남에게 주는 것은 기술로 막을 수 없어요.*암호화를 끄면 올린 파일은 공개돼요.*상품 열쇠를 잃으면 복구할 수 없어요/);
  await page.click('#cw-guide-ok'); await page.click('#cw-start');
  await page.waitForFunction(() => !document.querySelector('.cw-panel[data-step="1"]').hidden);
  await page.click('input[name="cw-type"][value="music"]');
  await next(page, 2);
  await dropFiles(page, [{ name: 'song.wav', type: 'audio/wav', bytes: TRACK }, { name: 'cover.png', type: 'image/png', bytes: PNG }]);
  await page.waitForFunction(() => /1개 파일 · 표지 1장/.test(document.querySelector('#cw-files-say').textContent));
  await next(page, 3);
  assert.equal(await page.$eval('#cw-lock-box', e => e.hidden), false); assert.equal(await page.$eval('#cw-lock-on', e => e.checked), true, 'encryption defaults on');
  assert.match(await text(page, '#cw-lock-say'), /암호문으로 올라가요.*구매하면 열람 키가 전달돼요.*파일 공유는 기술로 막을 수 없어요.*잃으면 복구할 수 없어서.*따로 잘라 만든 짧은 파일만 공개돼요.*컴퓨터가 꺼져 있으면/);
  await page.type('#cw-title', '잠긴 노래');
  await setValue(page, '#cw-asset', 'LOCK_WIZ');
  await page.type('#cw-price', '20');
  await page.click('#cw-new-address');
  await page.waitForFunction(a => document.querySelector('#cw-address').value === a, {}, SELLER);
  assert.equal(await page.$eval('#cw-preview-file', s => s.value), 'song.wav');
  await setValue(page, '#cw-preview-start', '0'); await setValue(page, '#cw-preview-end', '2');
  await page.waitForFunction(() => /비어 있어요/.test(document.querySelector('#cw-dup').textContent));
  await next(page, 4);
  await next(page, 5);
  await page.waitForFunction(() => /합계/.test(document.querySelector('#cw-cost').textContent));
  await next(page, 6);
  await audit(page, '#page-creator', 'wizard-lock-step6-before');
  await page.click('#cw-upload');
  await page.waitForFunction(() => /암호화해서 다 올렸어요/.test(document.querySelector('#cw-upload-say').textContent), { timeout: 30000 });
  const calls = await page.evaluate(() => window.__calls);
  const firstPut = calls.findIndex(c => c.cmd === 'lock_secret_put'), firstAdd = calls.findIndex(c => c.cmd === 'ipfs_add_file');
  assert.ok(firstPut >= 0 && firstPut < firstAdd, 'the product key is saved on this computer before the first file is pinned');
  assert.equal(calls.filter(c => c.cmd === 'lock_secret_put').length, 1);
  const pinned = await page.evaluate(() => [...window.__pinned.entries()].map(([cid, b]) => ({ name: window.__names.get(cid), size: b.length, head: Array.from(b.slice(0, 12)) })));
  const song = pinned.find(p => p.name === 'song.wav'), clip = pinned.find(p => p.name === 'preview-clip.wav');
  assert.ok(song && song.size === TRACK.length + 40, 'song.wav pinned as ciphertext (plain + 40 bytes for one chunk)');
  assert.notDeepEqual(song.head, Array.from(TRACK.slice(0, 12)), 'ciphertext does not start with the RIFF header');
  assert.ok(clip && clip.size <= 8 * 1024 * 1024 && String.fromCharCode(...clip.head.slice(0, 4)) === 'RIFF', 'the short clip is a separate plain WAV');
  const lock = await page.evaluate(() => { const m = JSON.parse(localStorage.getItem('rv-creator-draft-v2')).published.manifest; return { files: m.lock.files.map(f => f.path), preview: m.details.previewFile, start: m.details.previewStartMs, end: m.details.previewEndMs, deliver: m.lock.deliver }; });
  assert.deepEqual(lock.files, ['song.wav']); assert.equal(lock.preview, 'preview-clip.wav'); assert.deepEqual([lock.start, lock.end], [0, 2000]); assert.deepEqual(lock.deliver, ['manual']);
  // 백업 전에는 다음으로 못 간다
  assert.equal(await page.$eval('#cw-lock-backup', e => e.hidden), false);
  assert.equal(await page.$eval('#cw-next', b => b.disabled), true);
  assert.match(await page.$eval('#cw-next', b => b.title), /열쇠 파일을 아직 저장하지 않았어요/);
  assert.match(await text(page, '#cw-lock-backup'), /열쇠를 잃으면 나도 이 상품의 파일을 열 수 없고.*복구할 방법이 없어요.*백업 열쇠\(52글자\)/);
  await audit(page, '#page-creator', 'wizard-lock-step6-after');
  // 폴더 선택 취소 → 저장 안 됨
  await page.evaluate(() => { window.__pickedFolder = null; });
  await page.click('#cw-lock-save');
  await page.waitForFunction(() => /폴더를 고르지 않았어요/.test(document.querySelector('#cw-lock-save-say').textContent));
  assert.equal(await page.$eval('#cw-next', b => b.disabled), true);
  // 쓰기 실패 → 저장 안 됨
  await page.evaluate(() => { window.__pickedFolder = '/tmp/lock-keys-folder'; window.__exportFail = true; });
  await page.click('#cw-lock-save');
  await page.waitForFunction(() => /저장하지 못했어요/.test(document.querySelector('#cw-lock-save-say').textContent));
  assert.equal(await page.$eval('#cw-next', b => b.disabled), true);
  // 성공
  await page.evaluate(() => { window.__exportFail = false; });
  await page.click('#cw-lock-save');
  await page.waitForFunction(() => /열쇠 파일을 저장했어요/.test(document.querySelector('#cw-lock-save-say').textContent));
  assert.equal(await page.$eval('#cw-next', b => b.disabled), false);
  const exp = (await page.evaluate(() => window.__calls)).filter(c => c.cmd === 'lock_key_export').pop();
  assert.deepEqual([exp.asset, exp.dest], ['RV.M.LOCK_WIZ', '/tmp/lock-keys-folder']);
  await next(page, 7);
  await page.waitForFunction(() => document.querySelector('#cw-c-name').textContent === 'RV.M.LOCK_WIZ');
  await page.type('#cw-typed', 'RV.M.LOCK_WIZ');
  await page.waitForFunction(() => !document.querySelector('#cw-issue').disabled);
  await page.click('#cw-issue');
  await page.waitForFunction(() => !document.querySelector('.cw-panel[data-step="8"]').hidden, { timeout: 10000 });
  assert.equal(await page.$eval('#cw-lock-done', e => e.hidden), false);
  assert.match(await text(page, '#cw-lock-done'), /암호화돼 있어요.*열람 요청 글을 보내오면.*구매자 열람 요청 처리/);
  assert.deepEqual(page.__errors ?? [], []);
  await page.close();
});

test('wizard with encryption switched off says the files are public (honest legacy path) and shows no key screen', { timeout: 120_000, skip: PAUSED_SKIP }, async () => {
  const page = await openApp();
  await page.click('#creator-open'); await page.waitForFunction(() => document.querySelector('#page-creator.on'));
  await page.click('#dp-detail'); await page.waitForFunction(() => document.querySelector('#page-creator').dataset.mode === 'wizard');
  await page.click('#cw-guide-ok'); await page.click('#cw-start');
  await page.waitForFunction(() => !document.querySelector('.cw-panel[data-step="1"]').hidden);
  await page.click('input[name="cw-type"][value="digital"]'); await next(page, 2);
  await dropFiles(page, [{ name: 'a.png', type: 'image/png', bytes: PNG }]);
  await page.waitForFunction(() => /1개 파일/.test(document.querySelector('#cw-files-say').textContent));
  await next(page, 3);
  assert.equal(await page.$eval('#cw-lock-box', e => e.hidden), false);
  await page.click('#cw-lock-on');
  assert.match(await text(page, '#cw-lock-say'), /암호화하지 않으면 올린 파일은 주소\(CID\)를 아는 누구나 받을 수 있어요/);
  await page.close();
  // game / ticket have no encryption choice
  const p2 = await openApp();
  await p2.click('#creator-open'); await p2.waitForFunction(() => document.querySelector('#page-creator.on'));
  await p2.click('#dp-detail'); await p2.waitForFunction(() => document.querySelector('#page-creator').dataset.mode === 'wizard');
  await p2.click('#cw-guide-ok'); await p2.click('#cw-start');
  await p2.waitForFunction(() => !document.querySelector('.cw-panel[data-step="1"]').hidden);
  await p2.click('input[name="cw-type"][value="ticket"]'); await next(p2, 2); await dropFiles(p2, [{ name: 'a.png', type: 'image/png', bytes: PNG }]);
  await p2.waitForFunction(() => /1개 파일/.test(document.querySelector('#cw-files-say').textContent)); await next(p2, 3);
  assert.equal(await p2.$eval('#cw-lock-box', e => e.hidden), true, 'tickets are not encrypted');
  await p2.close();
});

/* ═════════════ B. seller panel ═════════════ */
test('seller panel: a payer-signed request becomes a grant the buyer can open; forged / non-payer / unconfirmed / garbage requests are refused with the reason', { timeout: 300_000 }, async () => {
  const r = await product();
  const page = await openApp({ extra: prep({ r, sellerHasKey: true, purchase: false }) });
  await page.click('#creator-open'); await page.waitForFunction(() => document.querySelector('#page-creator.on'));
  assert.equal(await page.$eval('#lk-seller', e => e.hidden), true);
  await page.click('#lk-s-toggle');
  assert.equal(await page.$eval('#lk-seller', e => e.hidden), false);
  await page.waitForFunction(() => /열쇠: 이 컴퓨터에 있어요/.test(document.querySelector('#lk-s-key').textContent));
  const buyer = L.newLockKeypair();
  const reqText = await L.createLockRequest({ asset: ASSET, txid: TXID, lockPub: buyer.pub, at: 1790000000, sign: async m => L.signMessageForTest(m, PAYER_KEY) });
  const run = async (t) => { await setValue(page, '#lk-s-request', t); await page.click('#lk-s-go'); await page.waitForFunction(() => !/확인하는 중/.test(document.querySelector('#lk-s-say').textContent), { timeout: 10000 }); return text(page, '#lk-s-say'); };
  // 확인 수 미달
  await page.evaluate(() => { window.__txConf = 3; });
  assert.match(await run(reqText), /결제 확인이 아직 모자라요\(3\/6\).*기다리면 되는 경우/);
  assert.equal(await page.$eval('#lk-s-grant-wrap', e => e.hidden), true);
  await page.evaluate(() => { window.__txConf = 8; });
  // 서명한 주소가 결제 주소가 아님
  const outsider = await L.createLockRequest({ asset: ASSET, txid: TXID, lockPub: buyer.pub, at: 1790000000, sign: async m => L.signMessageForTest(m, OTHER_KEY) });
  assert.match(await run(outsider), /서명한 주소가 이 결제를 보낸 주소가 아니에요/);
  // 위조(서명 없음/깨짐)·형식 아님
  assert.match(await run('RVLQ1.!!!'), /열람 요청 글이 아니에요/);
  assert.match(await run('hello'), /열람 요청 글이 아니에요/);
  const body = JSON.parse(Buffer.from(reqText.slice(6), 'base64url').toString());
  const broken = 'RVLQ1.' + Buffer.from(JSON.stringify({ ...body, sig: 'AAAA' })).toString('base64url');
  assert.match(await run(broken), /서명이 맞지 않아요/);
  // 다른 상품의 글
  const other = 'RVLQ1.' + Buffer.from(JSON.stringify({ ...body, asset: 'RV.M.OTHER' })).toString('base64url');
  assert.match(await run(other), /내가 올린 상품의 요청이 아니에요/);
  // 결제가 모자란 거래
  await page.evaluate(() => { const t = structuredClone(window.__tx); t.outputs[0].atoms = '100000000'; window.__tx = t; });
  assert.match(await run(reqText), /정당한 결제로 확인되지 않아요/);
  await page.evaluate(a => { const t = structuredClone(window.__tx); t.outputs[0].atoms = a; window.__tx = t; }, RVN(19));
  // 정상
  const good = await run(reqText);
  assert.match(good, /확인했어요.*서명했고, 결제도 맞아요.*열람 허가 글을 구매자에게 직접 보내 주세요.*남에게 주는 것은 막을 수 없어요/);
  assert.equal(await page.$eval('#lk-s-grant-wrap', e => e.hidden), false);
  const grant = await text(page, '#lk-s-grant');
  assert.ok(grant.startsWith('RVLG1.'));
  assert.equal(hex(L.openLockGrant({ grantText: grant, manifest: r.manifest, txid: TXID, lockPriv: buyer.priv })), hex(r.key), 'buyer opens the grant');
  assert.notEqual(grant.includes(hex(r.key)), true, 'the grant does not contain the key in the clear');
  // 같은 요청이 다시 오면 다시 내준다 · 서로 다른 열람 공개키는 3개까지
  assert.match(await run(reqText), /같은 요청이라 다시 만들어 드렸어요/);
  for (let i = 0; i < 2; i++) { const kp = L.newLockKeypair(); assert.match(await run(await L.createLockRequest({ asset: ASSET, txid: TXID, lockPub: kp.pub, at: 1790000001 + i, sign: async m => L.signMessageForTest(m, PAYER_KEY) })), /확인했어요/); }
  const fourth = L.newLockKeypair();
  assert.match(await run(await L.createLockRequest({ asset: ASSET, txid: TXID, lockPub: fourth.pub, at: 1790000009, sign: async m => L.signMessageForTest(m, PAYER_KEY) })), /이미 허가를 여러 번 내줬어요/);
  assert.deepEqual(page.__errors ?? [], []);
  await page.close();
});

test('seller panel: without the product key on this computer nothing is granted (and it says how to restore)', { timeout: 120_000 }, async () => {
  const r = await product();
  const page = await openApp({ extra: prep({ r, sellerHasKey: false, purchase: false }) });
  await page.click('#creator-open'); await page.waitForFunction(() => document.querySelector('#page-creator.on'));
  await page.click('#lk-s-toggle');
  await page.waitForFunction(() => /이 컴퓨터에 이 상품의 열쇠가 없어요/.test(document.querySelector('#lk-s-key').textContent));
  const buyer = L.newLockKeypair();
  await setValue(page, '#lk-s-request', await L.createLockRequest({ asset: ASSET, txid: TXID, lockPub: buyer.pub, at: 1790000000, sign: async m => L.signMessageForTest(m, PAYER_KEY) }));
  await page.click('#lk-s-go');
  await page.waitForFunction(() => /이 컴퓨터에 이 상품의 열쇠가 없어요/.test(document.querySelector('#lk-s-say').textContent));
  assert.equal(await page.$eval('#lk-s-grant-wrap', e => e.hidden), true);
  await page.click('#lk-s-restore-toggle');
  assert.equal(await page.$eval('#lk-s-restore-box', e => e.hidden), false);
  await page.click('#lk-s-restore');
  assert.match(await text(page, '#lk-s-restore-say'), /먼저 열쇠 파일을 골라 주세요/);
  await page.close();
});

/* ═════════════ C. buyer panel ═════════════ */
test('buyer panel: request signed by the paying address → grant → decrypt in memory → plain hash matches · wrong grant / tampered bytes / cancel leave nothing', { timeout: 300_000 }, async () => {
  const r = await product();
  const page = await openApp({ extra: prep({ r, sellerHasKey: false, purchase: true }) });
  await page.click('#market-open'); await page.waitForFunction(() => document.querySelector('#page-market.on'));
  await page.waitForFunction(() => document.querySelector('.mk-open-lock'));
  assert.equal(await page.$eval('#lk-buyer', e => e.hidden), true);
  await page.click('.mk-open-lock');
  await page.waitForFunction(() => !document.querySelector('#lk-buyer').hidden && !document.querySelector('#lk-b-request-box').hidden);
  assert.match(await text(page, '#lk-b-note'), /구매하면 열람 키가 전달됩니다\. 파일 공유는 기술로 막을 수 없습니다\..*바로 열리지 않을 수 있어요/);
  assert.match(await text(page, '#lk-b-state'), /아직 열람 키가 없어요/);
  // 열람 요청 만들기: 결제 거래의 입력 주소(PAYER)로 서명한다
  await page.click('#lk-b-make');
  await page.waitForFunction(() => /^RVLQ1\./.test(document.querySelector('#lk-b-request').value), { timeout: 10000 });
  const req = L.decodeLockRequest(await text(page, '#lk-b-request'));
  assert.ok(req && req.asset === ASSET && req.txid === TXID);
  const signed = (await page.evaluate(() => window.__calls)).filter(c => c.cmd === 'sign_message');
  assert.deepEqual(signed.map(c => c.address), [PAYER]);
  const privHex = await page.evaluate(t => window.__secrets.get('b.' + t), TXID);
  assert.ok(/^[0-9a-f]{64}$/.test(privHex), 'buyer lock private key kept on this computer, not in the request');
  assert.ok(!(await text(page, '#lk-b-request')).includes(privHex));
  // 같은 결제로 다시 눌러도 같은 열람 공개키
  await page.click('#lk-b-make'); await page.waitForFunction(() => /^RVLQ1\./.test(document.querySelector('#lk-b-request').value));
  assert.equal(L.decodeLockRequest(await text(page, '#lk-b-request')).lockPub, req.lockPub);
  // 엉뚱한 허가(다른 사람의 열람 공개키로 싼 것) → 거절
  const stranger = L.newLockKeypair();
  const wrongGrant = L.createLockGrant({ manifest: r.manifest, key: r.key, request: { asset: ASSET, txid: TXID, lockPub: stranger.pub } });
  await setValue(page, '#lk-b-grant', wrongGrant); await page.click('#lk-b-accept');
  await page.waitForFunction(() => /허가 글을 풀지 못했어요/.test(document.querySelector('#lk-b-say').textContent));
  assert.equal(await page.$eval('#lk-b-open-box', e => e.hidden), true);
  assert.equal(await page.evaluate(() => window.__secrets.has('k.RV.M.LOCK_E2E')), false, 'no key stored from a wrong grant');
  // 가짜 열쇠를 이 사람 공개키로 싼 허가 → 거절(지문 불일치)
  const fakeKey = L.newProductKey();
  const fakeGrant = L.createLockGrant({ manifest: { ...r.manifest, lock: { ...r.manifest.lock, keyId: L.lockKeyId(ASSET, fakeKey) } }, key: fakeKey, request: { asset: ASSET, txid: TXID, lockPub: req.lockPub } });
  await setValue(page, '#lk-b-grant', fakeGrant); await page.click('#lk-b-accept');
  await page.waitForFunction(() => /허가 글을 풀지 못했어요/.test(document.querySelector('#lk-b-say').textContent));
  assert.equal(await page.evaluate(() => window.__secrets.has('k.RV.M.LOCK_E2E')), false);
  // 정상 허가
  const grant = L.createLockGrant({ manifest: r.manifest, key: r.key, request: { asset: ASSET, txid: TXID, lockPub: req.lockPub } });
  await setValue(page, '#lk-b-grant', grant); await page.click('#lk-b-accept');
  await page.waitForFunction(() => !document.querySelector('#lk-b-open-box').hidden);
  assert.match(await text(page, '#lk-b-state'), /파일을 열 준비가 됐어요/);
  assert.equal(await page.$eval('#lk-b-request-box', e => e.hidden), true);
  await audit(page, '#lk-buyer', 'buyer-panel-open');
  // 변조된 암호문 → 열지 않는다
  await page.evaluate(() => { window.__flip = true; });
  await page.click('#lk-b-files-slot button');
  await page.waitForFunction(() => /변조됐거나 받는 중에 깨졌어요/.test(document.querySelector('#lk-b-say').textContent), { timeout: 20000 });
  assert.equal(await page.$('#lk-b-audio'), null); assert.equal(await page.evaluate(() => window.__urlCount), 0, 'no playable URL was made from tampered bytes');
  // 취소(받는 도중)
  await page.evaluate(() => { window.__flip = false; window.__delay = 1500; });
  await page.click('#lk-b-files-slot button');
  await page.waitForFunction(() => !document.querySelector('#lk-b-cancel').hidden);
  await page.click('#lk-b-cancel');
  await page.waitForFunction(() => /취소했어요/.test(document.querySelector('#lk-b-say').textContent));
  await page.waitForFunction(() => document.querySelector('#lk-b-cancel').hidden, { timeout: 10000 });
  assert.equal(await page.$('#lk-b-audio'), null); assert.equal(await page.evaluate(() => window.__urlCount), 0, 'cancel leaves no playable URL');
  // 정상 열기 → 평문 해시 일치
  await page.evaluate(() => { window.__delay = 0; });
  await page.click('#lk-b-files-slot button');
  await page.waitForFunction(() => document.querySelector('#lk-b-audio'), { timeout: 20000 });
  assert.match(await text(page, '#lk-b-say'), /파일을 열었어요\. 판매자가 올린 파일과 내용이 같아요/);
  const got = await page.evaluate(async () => { const b = await (await fetch(document.querySelector('#lk-b-audio').src)).arrayBuffer(); const h = await crypto.subtle.digest('SHA-256', b); return { size: b.byteLength, sha: Array.from(new Uint8Array(h), x => x.toString(16).padStart(2, '0')).join('') }; });
  assert.deepEqual(got, { size: TRACK.length, sha: createHash('sha256').update(TRACK).digest('hex') });
  // 닫으면 재생 주소를 거둔다
  await page.click('#lk-b-close');
  assert.equal(await page.$eval('#lk-buyer', e => e.hidden), true);
  assert.equal(await page.$eval('#lk-b-media', e => e.children.length), 0);
  assert.deepEqual(page.__errors ?? [], []);
  await page.close();
});

test('buyer panel: a payment from an address this wallet cannot sign for (e.g. exchange) is told why; a product without encryption says its files are public', { timeout: 200_000 }, async () => {
  const r = await product();
  const page = await openApp({ extra: prep({ r, sellerHasKey: false, purchase: true }) });
  await page.evaluate(a => { const t = structuredClone(window.__tx); t.inputAddresses = [a]; window.__tx = t; }, FEE_ADDR);
  await page.click('#market-open'); await page.waitForFunction(() => document.querySelector('.mk-open-lock'));
  await page.click('.mk-open-lock'); await page.waitForFunction(() => !document.querySelector('#lk-b-request-box').hidden);
  await page.click('#lk-b-make');
  await page.waitForFunction(() => /서명할 수 없어요.*이 지갑에서 보낸 결제만 열람 요청을 만들 수 있어요/.test(document.querySelector('#lk-b-say').textContent));
  assert.equal(await page.$eval('#lk-b-request', e => e.value), '');
  await page.close();
  // 암호화 없는 옛 상품
  const plainPin = new L.MockPinAdapter();
  const plain = await L.legacyManifestForTest({ type: 'digital', asset: 'RV.X.PLAIN_E2E', title: '평문', description: '', priceAtoms: RVN(5), creatorAddress: SELLER, receivingAddress: RECEIVING,
    files: [{ path: 'a.png', bytes: PNG, mime: 'image/png' }], details: { label: '그림' }, now: new Date('2026-10-13T00:00:00Z') }, plainPin, async (_a, m) => L.signMessageForTest(m, SELLER_KEY));
  const p2 = await openApp({ extra: { fn: a => { const t = setInterval(() => { if (window.__pinned) { clearInterval(t); for (const [cid, arr] of a.pinned) window.__pinned.set(cid, Uint8Array.from(arr)); localStorage.setItem('rv-market-purchases-v1', JSON.stringify([{ asset: a.asset, title: '평문', txid: 'ee'.repeat(32), sellerRvn: '4', feeRvn: '1', at: '2026-10-13T00:00:00.000Z', manifestCid: a.cid, assetReceived: false }])); } }, 1); },
    arg: { pinned: [...plainPin.stored.entries()].map(([c, b]) => [c, Array.from(b)]), asset: 'RV.X.PLAIN_E2E', cid: plain.manifestCid } } });
  await p2.click('#market-open'); await p2.waitForFunction(() => document.querySelector('.mk-open-lock'));
  await p2.click('.mk-open-lock');
  await p2.waitForFunction(() => /이 상품은 암호화돼 있지 않아요\. 파일은 공개 IPFS 에서 주소를 아는 누구나 받을 수 있어요/.test(document.querySelector('#lk-b-say').textContent));
  assert.equal(await p2.$eval('#lk-b-request-box', e => e.hidden), true);
  await p2.close();
});

/* ═════════════ D. new screens at 390/1440 × light/dark ═════════════ */
for (const [width, theme] of [[390, 'light'], [390, 'dark'], [1440, 'light'], [1440, 'dark']]) {
  test(`new screens: seller panel + buyer panel + purchase list at ${width} ${theme} (contrast ≥ 4.5:1, no overflow, shot)`, { timeout: 200_000 }, async () => {
    const r = await product();
    const page = await openApp({ width, theme, extra: prep({ r, sellerHasKey: true, purchase: true }) });
    await page.click('#creator-open'); await page.waitForFunction(() => document.querySelector('#page-creator.on'));
    await page.click('#lk-s-toggle'); await page.click('#lk-s-restore-toggle');
    await page.waitForFunction(() => /열쇠: 이 컴퓨터에 있어요/.test(document.querySelector('#lk-s-key').textContent));
    await audit(page, '#lk-seller', `seller-panel-${width}-${theme}`);
    await page.evaluate(() => document.querySelector('#creator-back').click());
    await page.waitForFunction(() => document.querySelector('#page-games.on'));
    await page.click('#market-open'); await page.waitForFunction(() => document.querySelector('.mk-open-lock'));
    await audit(page, '#page-market', `market-purchases-${width}-${theme}`);
    await page.click('.mk-open-lock'); await page.waitForFunction(() => !document.querySelector('#lk-b-request-box').hidden);
    await page.click('#lk-b-make'); await page.waitForFunction(() => /^RVLQ1\./.test(document.querySelector('#lk-b-request').value));
    await audit(page, '#lk-buyer', `buyer-panel-${width}-${theme}`);
    await page.close();
  });
}

/* ═════════════ E. 12-17 책·디지털 파일을 산 사람 ═════════════ */
const POSTER = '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';   // 실제로 그려지는 작은 그림
for (const width of [400, 1440]) for (const [ext, mime, kind, title] of [['pdf', 'application/pdf', '책', '작은 책'], ['png', 'image/png', '그림', '포스터']]) {
  test(`buyer panel: a bought ${ext} at ${width} — named after the product, opened here only when the app can show it, saved through the save dialog (same bytes)`, { timeout: 120_000 }, async () => {
    const FILE_ASSET = 'RV.X.BOOK_E2E', BYTES = ext === 'pdf' ? new Uint8Array(Buffer.from('%PDF-1.7\n작은 책 한 권')) : new Uint8Array(Buffer.from(POSTER, 'base64'));
    const K = L.newProductKey(), pin = new L.MockPinAdapter();
    const r = await L.legacyManifestForTest({ type: 'digital', asset: FILE_ASSET, title, description: '', priceAtoms: RVN(5), creatorAddress: SELLER, receivingAddress: RECEIVING,
      files: [{ path: `file.${ext}`, bytes: BYTES, mime }], details: { label: kind }, now: new Date('2026-10-13T00:00:00Z'), lock: { key: K } }, pin, async (_a, m) => L.signMessageForTest(m, SELLER_KEY));
    const page = await openApp({ width, extra: { fn: a => { const t = setInterval(() => { if (window.__pinned) { clearInterval(t); for (const [cid, arr] of a.pinned) window.__pinned.set(cid, Uint8Array.from(arr)); window.__secrets.set('k.' + a.asset, a.key);
      const inner = window.__TAURI_INTERNALS__.invoke; window.__saved = [];
      const wrap = async (cmd, args, o) => { if (cmd === 'received_file_save') { window.__saved.push(args); if (!window.__saveOk) return null; return { saved: 1, size: args.data.length }; } return inner(cmd, args, o); };
      window.__TAURI_INTERNALS__.invoke = wrap; if (window.__TAURI__?.core) window.__TAURI__.core.invoke = wrap;
      localStorage.setItem('rv-market-purchases-v1', JSON.stringify([{ asset: a.asset, title: a.title, txid: a.txid, sellerRvn: '4.95', feeRvn: '0.05', at: '2026-10-13T00:00:00.000Z', manifestCid: a.cid, assetReceived: false }])); } }, 1); },
      arg: { pinned: [...pin.stored.entries()].map(([c, b]) => [c, Array.from(b)]), asset: FILE_ASSET, cid: r.manifestCid, key: hex(K), txid: TXID, title } } });
    await page.click('#market-open'); await page.waitForFunction(() => document.querySelector('.mk-open-lock'));
    await page.click('.mk-open-lock'); await page.waitForFunction(() => !document.querySelector('#lk-b-open-box').hidden);
    const row = await page.$eval('#lk-b-files > li', e => ({ name: e.querySelector('b').textContent, acts: [...e.querySelectorAll('button')].map(b => `${b.textContent}${b.classList.contains('ghost') ? '(보조)' : ''}`), bullet: getComputedStyle(e.parentElement).listStyleType }));
    assert.deepEqual(row, { name: title, acts: ext === 'pdf' ? ['저장'] : ['열기', '저장(보조)'], bullet: 'none' });
    assert.equal(await page.$eval('#lk-b-note', e => e.checkVisibility()), false, '이미 열 수 있으면 기다리라는 말을 안 보인다');
    if (process.env.RV_SONG_SELL_SHOTS) { await page.$eval('#lk-buyer', e => e.scrollIntoView({ block: 'center' })); await page.screenshot({ path: join(process.env.RV_SONG_SELL_SHOTS, `received-${ext === 'pdf' ? 'file' : 'image'}-${width}.png`) }); }
    if (ext === 'png') { await page.click('#lk-b-files [data-act="open"]'); await page.waitForFunction(() => document.querySelector('#lk-b-view')?.naturalWidth > 0, { timeout: 20000 }); assert.match(await text(page, '#lk-b-say'), /파일을 열었어요/);
      if (process.env.RV_SONG_SELL_SHOTS) await page.screenshot({ path: join(process.env.RV_SONG_SELL_SHOTS, `received-image-open-${width}.png`) }); }
    // 저장: 그만두면 아무것도 안 쓴다 → 자리를 고르면 같은 바이트.
    await page.click('#lk-b-files [data-act="save"]'); await page.waitForFunction(() => /저장하지 않았어요/.test(document.querySelector('#lk-b-say').textContent), { timeout: 20000 });
    await page.evaluate(() => { window.__saveOk = true; });
    await page.click('#lk-b-files [data-act="save"]'); await page.waitForFunction(() => /저장했어요\. 판매자가 올린 파일과 내용이 같아요/.test(document.querySelector('#lk-b-say').textContent), { timeout: 20000 });
    const saved = await page.evaluate(() => window.__saved);
    assert.deepEqual(saved.map(x => [x.name, x.ext, x.data]), Array(2).fill([`${title}.${ext}`, ext, Buffer.from(BYTES).toString('base64')])); assert.ok(saved.every(x => !('path' in x)), '화면은 저장할 자리를 넘기지 않는다'); assert.equal(await page.$eval('#lk-b-media [data-lk-reveal]', b => b.textContent), '폴더에서 보기');
    await audit(page, '#lk-buyer', `received-${ext}-${width}`);
    assert.deepEqual(page.__errors ?? [], []);
    await page.close();
  });
}
