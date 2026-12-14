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
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

globalThis.navigator ??= { language: 'ko' };
const root = resolve(import.meta.dirname, '..');
const built = await build({ entryPoints: [join(root, 'scripts/fixtures/song-sell-entry.ts')], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.txt': 'text' } });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const S = mod.exports;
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
function fakeRust(opts = {}) {
  const st = { signs: 0, sessions: new Map(), stored: new Map(), keys: new Map(), products: [], server: new Map(), byId: new Map(), publishes: 0, failPublish: opts.failPublish ?? 0, publishDelay: opts.publishDelay ?? 700, autoOn: opts.autoOn ?? false, queue: null, dropped: [] };
  async function call(cmd, a) {
    switch (cmd) {
      case 'store_key_info': return { store_key: SHOP_PUB };
      case 'store_sign_doc': {
        st.signs++;
        if (a.body.seller !== SHOP_PUB) throw new Error('이 가게 열쇠의 문서가 아니에요.');
        const d = S.signMessageDigest(S.productSigningMessage(a.body)), raw = S.signDigestWithKeyForTest(d, SHOP);
        const sig = raw instanceof Uint8Array ? hex(raw.subarray(0, 64)) : raw.r.toString(16).padStart(64, '0') + raw.s.toString(16).padStart(64, '0');
        return { sig, digest: hex(d), store_key: SHOP_PUB };
      }
      case 'work_pay_address': return { address: PAY_TO, label: `song:${a.key}`, made: true };
      case 'song_sell_store': {
        const b = a.body;
        if (b.action === 'start') { const id = 's' + st.sessions.size; st.sessions.set(id, { size: b.size, sha: b.sha256, parts: [] }); return { status: 200, body: { ok: true, id, chunkBytes: 32768 } }; }
        if (b.action === 'chunk') { st.sessions.get(b.id).parts.push(Buffer.from(b.data, 'base64')); return { status: 200, body: { ok: true } }; }
        if (b.action === 'finish') { const s = st.sessions.get(b.id); s.bytes = Buffer.concat(s.parts); return { status: 200, body: { ok: true, id: b.id, status: 'working' } }; }
        if (b.action === 'status') { const s = st.sessions.get(b.id); const cid = 'bafkrei' + sha(s.bytes).slice(0, 52); st.stored.set(cid, s.bytes); return { status: 200, body: { ok: true, status: 'done', cid, urls: [`https://desk-7.tail1a2b.ts.net/ipfs/${cid}`], sha256: sha(s.bytes), size: s.bytes.length } }; }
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
        if (st.byId.has(a.productId)) return { result: 'published' };
        const n = st.products.length; st.products = st.products.filter(p => p.productId !== a.productId);
        return { result: st.products.length < n ? 'removed' : 'unknown' };
      }
      case 'song_sell_publish': {
        st.publishes++;
        await new Promise(r => setTimeout(r, st.publishDelay));
        if (st.failPublish > 0) { st.failPublish--; return { status: 503, body: { ok: false, error: 'unavailable' } }; }
        const v = S.verifyProductLock(a.doc); const h = S.productDocHash(a.doc);
        st.server.set(h, JSON.stringify(a.doc)); st.byId.set(v.productId, h);
        return { status: 200, body: { ok: true, kind: 'product', id: v.productId, tip: h, inserted: 1 } };
      }
      case 'song_sell_readback': {
        const doc = st.server.get(a.hash); if (!doc) return { status: 404 };
        const v = S.verifyProductLock(JSON.parse(doc)); return { status: 200, productId: v.productId, tipHash: v.docHash };
      }
      case 'auto_deliver_state': return { on: st.autoOn, queue: st.queue, inbox: [], products: st.products };
      case 'auto_deliver_store': st.queue = a.queue; return null;
      case 'auto_deliver_set': st.autoSet = true; throw new Error('곡 팔기 화면은 자동 보내기를 켜지 않는다');
    }
    return undefined;
  }
  return { st, call };
}
const EXTRA = ['store_key_info', 'store_sign_doc', 'work_pay_address', 'song_sell_store', 'lock_secret_get', 'lock_secret_put', 'song_sell_register', 'song_sell_unregister', 'song_sell_publish', 'song_sell_readback', 'auto_deliver_state', 'auto_deliver_store', 'auto_deliver_set'];

let work, dist, browser, server, origin, shots, songFile, songFile2, badFile;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-song-sell-'));
  shots = process.env.RV_SONG_SELL_SHOTS || join(work, 'shots'); mkdirSync(shots, { recursive: true });
  dist = join(work, 'dist');
  execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, VITE_RV_SONG_SELL_TEST: '1' } });
  songFile = join(work, '밤의신호.wav'); writeFileSync(songFile, wav(3));
  songFile2 = join(work, '새벽_신호.wav'); writeFileSync(songFile2, wav(2));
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

async function openPage({ width, height = 900, rust, reduced = false }) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  if (reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.exposeFunction('__ssRust', async (cmd, args) => JSON.stringify((await rust.call(cmd, JSON.parse(args))) ?? null));
  await page.evaluateOnNewDocument(installFixture, { theme: 'dark', sales: false, seller: true });
  await page.evaluateOnNewDocument(extra => {
    const base = window.__TAURI_INTERNALS__.invoke;
    const wrap = async (cmd, args, o) => {
      if (extra.includes(cmd)) { const r = await window.__ssRust(cmd, JSON.stringify(args ?? {})); return JSON.parse(r); }
      return base(cmd, args, o);
    };
    window.__TAURI_INTERNALS__.invoke = wrap; window.__TAURI__.core.invoke = wrap;
  }, EXTRA);
  await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('creator-open'), { timeout: 20000 });
  await new Promise(r => setTimeout(r, 600));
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
const shot = (page, name) => page.screenshot({ path: join(shots, name.replace(/\.png$/, '-r2.png')), fullPage: false });
const textOf = (page, sel) => page.$eval(sel, e => e.textContent.trim());
const rectOf = (page, sel) => page.$eval(sel, e => { const r = e.getBoundingClientRect(); return { top: r.top + window.scrollY, left: r.left + window.scrollX, w: r.width, h: r.height, cx: r.left + window.scrollX + r.width / 2, cy: r.top + window.scrollY + r.height / 2 }; });
async function noOverflowAndOneLineButtons(page, width) {
  const r = await page.evaluate(() => {
    const host = document.getElementById('page-song-sell');
    const seen = e => (e.checkVisibility ? e.checkVisibility() : e.offsetParent !== null);
    const buttons = [...host.querySelectorAll('button')].filter(seen);
    const wrapped = buttons.filter(b => getComputedStyle(b).whiteSpace !== 'nowrap' && !b.classList.contains('ss-radio')).map(b => b.textContent.trim());
    // 글자가 두 줄로 갈라졌나(단추 높이가 아니라 글자 줄 수를 센다).
    const lines = b => {
      // 글자 마디(텍스트 노드)의 줄만 센다 — 감싼 span 상자의 위치는 글자 줄과 몇 px 다를 수 있다.
      const tops = [], w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) { if (!n.textContent.trim()) continue; const r = document.createRange(); r.selectNodeContents(n); for (const x of r.getClientRects()) if (x.width > 0 && x.height > 0) tops.push(x.top); }
      tops.sort((a, b) => a - b);
      return tops.reduce((k, t, i) => k + (i && t - tops[i - 1] > 6 ? 1 : 0), tops.length ? 1 : 0);
    };
    const tall = buttons.filter(b => !b.classList.contains('ss-radio') && b.textContent.trim() && lines(b) > 1).map(b => b.textContent.trim());
    // 보내는 방식 설명: 잘리지 않는다(가로·세로 모두).
    const cut = [...host.querySelectorAll('.ss-radio')].filter(seen).flatMap(b => [b, ...b.querySelectorAll('span')])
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
  assert.match(await textOf(page, '#ss-sum-fee'), /이용료 규칙 확인 전/, '정산 줄 — 지어내지 않음');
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
  await page.waitForFunction(() => document.getElementById('ss-say').textContent.includes('도장 찍는 중'));
  assert.deepEqual(await fieldsLocked(page), ALL_LOCKED, '도장 중 칸 잠김');
  await page.$eval('#ss-price', e => { e.value = '12.5'; e.dispatchEvent(new Event('input')); });   // 억지로 바꿔도 서명값·보이는 값은 5
  assert.equal(await page.$eval('#ss-price', e => e.value), '5', '잠긴 동안 보이는 값은 누른 때 값');
  assert.equal(await textOf(page, '#ss-sum-price'), '5 RVN');
  assert.doesNotMatch(await textOf(page, '#ss-confirm-title'), /도장 완료/);
  assert.equal(await page.$eval('#ss-toast', e => e.hidden), true);
  await shot(page, 'ss-1440-04-stamping-wait.png');
  // 도장 움직임: 시작 순간 멈춰 놓고 0·120·340ms 를 정확히 찍는다. 이때 이미 마지막 자리(접힌 카드 + 아래 보내는 방식).
  await page.waitForSelector('#ss-confirm.ss-stamping', { timeout: 20000 });
  await page.evaluate(() => document.getAnimations().forEach(a => a.pause()));
  assert.equal(rust.st.server.size, 1, '도장 움직임은 올리기·다시 읽기가 끝난 뒤에만');
  assert.equal(await page.$eval('#ss-delivery', e => !e.hidden), true, '보내는 방식 카드가 먼저 자리에');
  const confirmAt = await rectOf(page, '#ss-confirm'), sealAt = await rectOf(page, '#ss-head-seal'), deliveryAt = await rectOf(page, '#ss-delivery');
  assert.ok(deliveryAt.top > confirmAt.top, '보내는 방식 카드는 확인 카드 아래');
  for (const ms of [0, 120, 340]) {
    await page.evaluate(t => document.getAnimations().forEach(a => { a.currentTime = t; }), ms);
    assert.doesNotMatch(await textOf(page, '#ss-confirm-title'), /도장 완료/, `${ms}ms 에는 아직 완료 아님`);
    await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
    await shot(page, `ss-1440-stamp-${String(ms).padStart(4, '0')}ms.png`);
  }
  await page.evaluate(() => document.getAnimations().forEach(a => a.play()));
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent.includes('도장 완료 · 장터에 올라감'), { timeout: 5000 });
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
  assert.equal(await page.$eval('#ss-toast', e => !e.hidden), true, '알림');
  assert.match(await textOf(page, '#ss-toast'), /장터에 올렸어요 · 팔리면 어떻게 보낼지 위에서 골라 주세요/);
  // 서명된 문서 가격 = 보인 가격(5).
  const doc = JSON.parse(rust.st.products[0].doc);
  assert.equal(doc.price, '500000000', '서명한 값 = 누를 때 보인 값');
  // 보내는 방식: 실제 꺼짐 → 「내가 보고 보내기」만 고름 · 자동을 눌러도 고름은 그대로, 설명만 펼침.
  assert.equal(await page.$eval('#ss-mode-manual', e => e.getAttribute('aria-checked')), 'true');
  assert.equal(await page.$eval('#ss-mode-auto', e => e.getAttribute('aria-checked')), 'false');
  assert.match(await textOf(page, '#ss-auto-now'), /꺼져 있어요/);
  await page.click('#ss-mode-auto');
  assert.equal(await page.$eval('#ss-mode-auto', e => e.getAttribute('aria-checked')), 'false', '눌러도 바뀌지 않음');
  assert.equal(await page.$eval('#ss-mode-manual', e => e.getAttribute('aria-checked')), 'true');
  assert.equal(await page.$eval('#ss-auto-go', e => !e.hidden), true, '설정 칸 안내 펼침');
  assert.equal(rust.st.autoSet, undefined, '자동 보내기 스위치는 건드리지 않음');
  await page.$eval('#ss-delivery', e => e.scrollIntoView({ block: 'center' }));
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

test('보내는 방식: 실제 켜짐이면 「자동으로 보내기」가 골라져 있고 · 「내가 보고」를 눌러도 그대로 · 설정에서 끄고 돌아오면 다시 그림', async () => {
  const rust = fakeRust({ publishDelay: 30, autoOn: true });
  const { page, errors } = await openPage({ width: 1440, rust, reduced: true });
  await addSong(page);
  await page.click('#ss-rights');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent.includes('도장 완료'), { timeout: 20000 });
  await page.waitForFunction(() => document.getElementById('ss-mode-auto').getAttribute('aria-checked') === 'true');
  assert.equal(await page.$eval('#ss-mode-manual', e => e.getAttribute('aria-checked')), 'false');
  await page.click('#ss-mode-manual');
  assert.equal(await page.$eval('#ss-mode-manual', e => e.getAttribute('aria-checked')), 'false', '눌러도 바뀌지 않음');
  assert.match(await textOf(page, '#ss-auto-why'), /꺼 주세요/);
  // 설정 칸으로 갔다가(거기서 끔) 다시 들어오면 실제 상태로.
  await page.click('#ss-auto-open');
  await page.waitForSelector('#page-creator.on');
  rust.st.autoOn = false;
  await enterSongSell(page);
  await page.waitForFunction(() => document.getElementById('ss-mode-manual').getAttribute('aria-checked') === 'true');
  assert.equal(await page.$eval('#ss-mode-auto', e => e.getAttribute('aria-checked')), 'false');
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

test('올리기 실패(서명·보관 뒤) → 그렇다고 적음 · 칸 잠김 · 「장터에 다시 올리기」 = 같은 문서(서명 한 번)', async () => {
  const rust = fakeRust({ failPublish: 1, publishDelay: 50 });
  const { page, errors } = await openPage({ width: 1440, rust });
  await addSong(page);
  await page.click('#ss-rights');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-say').classList.contains('ss-bad'), { timeout: 20000 });
  assert.match(await textOf(page, '#ss-say'), /서명과 보관은 끝났어요/);
  assert.match(await textOf(page, '#ss-say'), /인터넷을 확인/);
  assert.match(await textOf(page, '#ss-storage-badge'), /서명·보관 끝/);
  assert.equal(await textOf(page, '#ss-go'), '장터에 다시 올리기');
  assert.equal(await page.$eval('#ss-go', b => b.disabled), false);
  assert.equal(await page.$eval('#ss-discard', b => !b.hidden), true);
  assert.deepEqual(await fieldsLocked(page), ALL_LOCKED, '서명 뒤에는 칸을 못 바꾼다');
  assert.doesNotMatch(await textOf(page, '#ss-confirm-title'), /도장 완료/);
  assert.equal(await page.$eval('#ss-toast', e => e.hidden), true);
  await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-1440-06-publish-failed.png');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent.includes('도장 완료'), { timeout: 20000 });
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
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent.includes('도장 완료'), { timeout: 20000 });
  await new Promise(r => setTimeout(r, 300));
  await page.$eval('#ss-delivery', e => e.scrollIntoView({ block: 'start' }));
  await noOverflowAndOneLineButtons(page, 400);
  await shot(page, 'ss-400-04-done.png');
  await page.click('#ss-mode-auto');
  await noOverflowAndOneLineButtons(page, 400);
  await shot(page, 'ss-400-05-auto-explained.png');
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
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent.includes('도장 완료 · 장터에 올라감'), { timeout: 20000 });
  assert.equal(await page.evaluate(() => window.__sawStamp), false, '큰 도장 없음');
  assert.equal(await page.$eval('#ss-head-seal', e => e.classList.contains('ss-sealed')), true, '작은 인장');
  assert.equal(await page.$eval('#ss-toast', e => !e.hidden), true);
  await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-1440-07-reduced-motion.png');
  assert.deepEqual(errors, []);
  await page.close();
});
