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

/** 가짜 Rust 하나(창 하나마다 새로). 서명 = storesign.rs 와 같은 다이제스트 · compact hex. 올리기 = 서명 다시 확인 + 판 해시로 담기. */
function fakeRust(opts = {}) {
  const st = { signs: 0, sessions: new Map(), stored: new Map(), keys: new Map(), products: [], server: new Map(), publishes: 0, failPublish: opts.failPublish ?? 0, publishDelay: opts.publishDelay ?? 700 };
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
        if (b.action === 'drop') { st.stored.delete(b.cid); return { ok: true, dropped: true }; }
        return { status: 200, body: { ok: true } };
      }
      case 'lock_secret_get': return { hex: st.keys.get(a.name) ?? null };
      case 'lock_secret_put': { const old = st.keys.get(a.name); if (old && old !== a.hex) throw new Error('EXISTS:'); st.keys.set(a.name, a.hex); return { ok: true, created: !old }; }
      case 'song_sell_register': { if (!st.keys.has(`p.${a.productId}`)) throw new Error('no key'); st.products = st.products.filter(p => p.productId !== a.productId).concat({ productId: a.productId, doc: a.doc }); return { ok: true }; }
      case 'song_sell_publish': {
        st.publishes++;
        await new Promise(r => setTimeout(r, st.publishDelay));
        if (st.failPublish > 0) { st.failPublish--; return { status: 503, body: { ok: false, error: 'unavailable' } }; }
        const v = S.verifyProductLock(a.doc); const h = S.productDocHash(a.doc);
        st.server.set(h, JSON.stringify(a.doc));
        return { status: 200, body: { ok: true, kind: 'product', id: v.productId, tip: h, inserted: 1 } };
      }
      case 'song_sell_readback': {
        const doc = st.server.get(a.hash); if (!doc) return { status: 404 };
        const v = S.verifyProductLock(JSON.parse(doc)); return { status: 200, productId: v.productId, tipHash: v.docHash };
      }
      case 'auto_deliver_state': return { on: false, queue: null, inbox: [], products: st.products };
      case 'auto_deliver_set': st.autoSet = true; throw new Error('곡 팔기 화면은 자동 보내기를 켜지 않는다');
    }
    return undefined;
  }
  return { st, call };
}
const EXTRA = ['store_key_info', 'store_sign_doc', 'work_pay_address', 'song_sell_store', 'lock_secret_get', 'lock_secret_put', 'song_sell_register', 'song_sell_publish', 'song_sell_readback', 'auto_deliver_state', 'auto_deliver_set'];

let work, dist, browser, server, origin, shots, songFile, badFile;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-song-sell-'));
  shots = process.env.RV_SONG_SELL_SHOTS || join(work, 'shots'); mkdirSync(shots, { recursive: true });
  dist = join(work, 'dist');
  execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, VITE_RV_SONG_SELL_TEST: '1' } });
  songFile = join(work, '밤의신호.wav'); writeFileSync(songFile, wav(3));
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
  await page.waitForFunction(() => !document.getElementById('ss-entry').hidden, { timeout: 10000 });
  await page.evaluate(() => document.getElementById('ss-open').click());
  await page.waitForSelector('#page-song-sell.on #ss-go', { timeout: 20000 });
  return { page, errors };
}
const shot = (page, name) => page.screenshot({ path: join(shots, name), fullPage: false });
const textOf = (page, sel) => page.$eval(sel, e => e.textContent.trim());
async function noOverflowAndOneLineButtons(page, width) {
  const r = await page.evaluate(() => {
    const host = document.getElementById('page-song-sell');
    const buttons = [...host.querySelectorAll('button')].filter(b => b.offsetParent !== null);
    const wrapped = buttons.filter(b => getComputedStyle(b).whiteSpace !== 'nowrap' && !b.classList.contains('ss-radio')).map(b => b.textContent.trim());
    // 글자가 두 줄로 갈라졌나(단추 높이는 앱 전체 규칙 — 어르신용 큰 단추 — 이라 높이가 아니라 글자 줄 수를 센다).
    const lines = b => { const r = document.createRange(); r.selectNodeContents(b); return new Set([...r.getClientRects()].filter(x => x.width > 0 && x.height > 0).map(x => Math.round(x.top))).size; };
    const tall = buttons.filter(b => !b.classList.contains('ss-radio') && b.textContent.trim() && lines(b) > 1).map(b => b.textContent.trim());
    return { sw: document.documentElement.scrollWidth, wrapped, tall, text: host.innerText };
  });
  assert.ok(r.sw <= width + 1, `가로 넘침 ${r.sw} > ${width}`);
  assert.deepEqual(r.wrapped, [], '단추 글자 줄바꿈 허용');
  assert.deepEqual(r.tall, [], '단추 글자가 두 줄');
  for (const w of FORBIDDEN) assert.ok(!r.text.includes(w), `화면에 「${w}」`);
}

test('1440: 놓기 → 카드 → 권리 확인 전 잠김 → 도장(착지 사진 0·120·340·1000·1480ms) → 올라감 · 보내는 방식 카드 · 자동 보내기 안 켬', async () => {
  const rust = fakeRust({ publishDelay: 900 });
  const { page, errors } = await openPage({ width: 1440, rust });
  await shot(page, 'ss-1440-01-drop.png');
  // 곡이 아닌 파일은 받지 않는다.
  await (await page.$('#ss-file')).uploadFile(badFile);
  await page.waitForFunction(() => document.getElementById('ss-say').textContent.length > 0);
  assert.equal(await page.$eval('#ss-filled', e => e.hidden), true);
  await (await page.$('#ss-file')).uploadFile(songFile);
  await page.waitForFunction(() => !document.getElementById('ss-filled').hidden);
  await page.$eval('#ss-title', e => { e.value = '밤의 신호'; e.dispatchEvent(new Event('input')); });
  await page.type('#ss-price', '5');
  await page.type('#ss-intro', '고요한 창가 위로 밤의 공기가 내려앉아');
  await page.waitForFunction(() => document.querySelectorAll('#ss-wave i').length > 0);
  // 권리 확인 전: 단추 잠김 · 억지로 눌러도 서명 0.
  assert.equal(await page.$eval('#ss-go', b => b.disabled), true);
  await page.$eval('#ss-go', b => { b.disabled = false; b.click(); });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(rust.st.signs, 0, '권리 확인 없이는 서명 안 함');
  await shot(page, 'ss-1440-02-card.png');
  await noOverflowAndOneLineButtons(page, 1440);
  await page.click('#ss-rights');
  assert.equal(await page.$eval('#ss-go', b => b.disabled), false);
  await shot(page, 'ss-1440-03-ready.png');
  await page.click('#ss-go');
  // 올리기를 기다리는 동안: 「도장 찍는 중」, 「도장 완료」 없음.
  await page.waitForFunction(() => document.getElementById('ss-say').textContent.includes('도장 찍는 중'));
  assert.doesNotMatch(await textOf(page, '#ss-confirm-title'), /도장 완료/);
  assert.equal(await page.$eval('#ss-toast', e => e.hidden), true);
  await shot(page, 'ss-1440-04-stamping-wait.png');
  // 도장 움직임: 시작 순간 멈춰 놓고 0·120·340ms 를 정확히 찍는다.
  await page.waitForSelector('#ss-confirm.ss-stamping', { timeout: 20000 });
  assert.equal(rust.st.server.size, 1, '도장 움직임은 올리기·다시 읽기가 끝난 뒤에만');
  await page.evaluate(() => document.getAnimations().forEach(a => a.pause()));
  for (const ms of [0, 120, 340]) {
    await page.evaluate(t => document.getAnimations().forEach(a => { a.currentTime = t; }), ms);
    assert.doesNotMatch(await textOf(page, '#ss-confirm-title'), /도장 완료/, `${ms}ms 에는 아직 완료 아님`);
    await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
    await shot(page, `ss-1440-stamp-${String(ms).padStart(4, '0')}ms.png`);
  }
  await page.evaluate(() => document.getAnimations().forEach(a => a.play()));
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent.includes('도장 완료 · 장터에 올라감'), { timeout: 5000 });
  const landedAt = Date.now();
  await new Promise(r => setTimeout(r, 80));
  await shot(page, 'ss-1440-stamp-1000ms.png');
  await new Promise(r => setTimeout(r, Math.max(0, 480 - (Date.now() - landedAt))));
  await shot(page, 'ss-1440-stamp-1480ms.png');
  assert.equal(await page.$eval('#ss-toast', e => !e.hidden), true, '알림');
  assert.match(await textOf(page, '#ss-toast'), /장터에 올렸어요 · 팔리면 어떻게 보낼지 위에서 골라 주세요/);
  assert.equal(await page.$eval('#ss-delivery', e => !e.hidden), true);
  assert.equal(await page.$eval('#ss-mode-manual', e => e.getAttribute('aria-checked')), 'true', '기본 = 내가 보고 보내기');
  assert.match(await textOf(page, '#ss-auto-now'), /꺼져 있어요/);
  await page.click('#ss-mode-auto');
  assert.equal(await page.$eval('#ss-auto-go', e => !e.hidden), true);
  assert.equal(rust.st.autoSet, undefined, '자동 보내기 스위치는 건드리지 않음');
  await shot(page, 'ss-1440-05-done.png');
  await noOverflowAndOneLineButtons(page, 1440);
  // 문서: 데스크탑이 등록한 상품 = 서버 문서 · 열쇠는 p.<상품 ID> 하나.
  assert.equal(rust.st.products.length, 1);
  const pid = rust.st.products[0].productId;
  assert.ok(rust.st.keys.has(`p.${pid}`));
  assert.equal(S.verifyProductLock(JSON.parse(rust.st.products[0].doc), { expectedId: pid, expectedSeller: SHOP_PUB }).productId, pid);
  assert.deepEqual(errors, []);
  await page.close();
});

test('올리기 실패 → 「올라감」 없음 · 다시 누르면 같은 문서 하나(서명 한 번)', async () => {
  const rust = fakeRust({ failPublish: 1, publishDelay: 50 });
  const { page, errors } = await openPage({ width: 1440, rust });
  await (await page.$('#ss-file')).uploadFile(songFile);
  await page.waitForFunction(() => !document.getElementById('ss-filled').hidden);
  await page.type('#ss-price', '5');
  await page.click('#ss-rights');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-say').classList.contains('ss-bad'), { timeout: 20000 });
  assert.match(await textOf(page, '#ss-say'), /인터넷을 확인/);
  assert.doesNotMatch(await textOf(page, '#ss-confirm-title'), /도장 완료/);
  assert.equal(await page.$eval('#ss-toast', e => e.hidden), true);
  await shot(page, 'ss-1440-06-publish-failed.png');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent.includes('도장 완료'), { timeout: 20000 });
  assert.equal(rust.st.signs, 1, '다시 눌러도 서명은 한 번');
  assert.equal(rust.st.publishes, 2); assert.equal(rust.st.server.size, 1, '서버에 하나');
  assert.deepEqual(errors, []);
  await page.close();
});

test('400 좁은 창: 넘침 없음 · 단추 한 줄 · 도장 뒤 모습', async () => {
  const rust = fakeRust({ publishDelay: 50 });
  const { page, errors } = await openPage({ width: 400, height: 860, rust });
  await shot(page, 'ss-400-01-drop.png');
  await (await page.$('#ss-file')).uploadFile(songFile);
  await page.waitForFunction(() => !document.getElementById('ss-filled').hidden);
  await page.type('#ss-price', '12.5');
  await page.click('#ss-rights');
  await noOverflowAndOneLineButtons(page, 400);
  await shot(page, 'ss-400-02-card.png');
  await page.$eval('#ss-confirm', e => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'ss-400-03-confirm.png');
  await page.click('#ss-go');
  await page.waitForFunction(() => document.getElementById('ss-confirm-title').textContent.includes('도장 완료'), { timeout: 20000 });
  await new Promise(r => setTimeout(r, 300));
  await page.$eval('#ss-delivery', e => e.scrollIntoView({ block: 'start' }));
  await noOverflowAndOneLineButtons(page, 400);
  await shot(page, 'ss-400-04-done.png');
  assert.deepEqual(errors, []);
  await page.close();
});

test('움직임 줄이기: 큰 도장 없이 제목 옆 작은 인장만 · 같은 최종 문구', async () => {
  const rust = fakeRust({ publishDelay: 50 });
  const { page, errors } = await openPage({ width: 1440, rust, reduced: true });
  await (await page.$('#ss-file')).uploadFile(songFile);
  await page.waitForFunction(() => !document.getElementById('ss-filled').hidden);
  await page.type('#ss-price', '5');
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
