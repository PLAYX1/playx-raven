// 12-03 비트코인 지갑 — 진짜 Chrome + 운영 빌드(dist) + 합성 데스크탑 fixture + 가짜 Esplora 두 곳.
// 홈 줄 → 열기(지갑 비밀번호) → 잔액(두 곳 다르면 작은 쪽) → 받기(QR·주소) → 보내기(주소 검사·한도·수수료 3단계)
//   → 결제 확인 시트(그만두기면 서명 없음) → 비밀번호 → btc_send(모의) → 내역. 1280·720·400px.
// 🔴 btc_* 는 이 파일의 가짜 함수가 받는다. 노드·지갑·바깥 네트워크에 닿지 않는다.
//    열쇠 자리는 BIP84 공개 시험 벡터의 xpub(abandon…about) — 실제 돈 아님.
// 사진: BTC_SHOTS=<폴더> (없으면 임시 폴더). 미리: npm run build
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { HDKey } from '@scure/bip32';
import { bech32 } from '@scure/base';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..'), dist = join(root, 'dist');
const shots = process.env.BTC_SHOTS || mkdtempSync(join(tmpdir(), 'btc-shots-'));
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'btc-chrome-'));
let browser, server, origin;

// BIP84 공식 벡터 zpub → xpub 판(공개 값).
const A58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const hex = (b) => Buffer.from(b).toString('hex');
function b58dec(s) { let n = 0n; for (const c of s) n = n * 58n + BigInt(A58.indexOf(c)); let h = n.toString(16); if (h.length % 2) h = '0' + h; return Uint8Array.from(Buffer.from(h, 'hex')); }
function b58enc(b) { let n = BigInt('0x' + hex(b)); let s = ''; while (n > 0n) { s = A58[Number(n % 58n)] + s; n /= 58n; } return s; }
const zraw = b58dec('zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs');
const body = Uint8Array.from([0x04, 0x88, 0xb2, 0x1e, ...zraw.slice(4, 78)]);
const XPUB = b58enc(Uint8Array.from([...body, ...sha256(sha256(body)).slice(0, 4)]));
const at = (c, i) => bech32.encode('bc', [0, ...bech32.toWords(ripemd160(sha256(HDKey.fromExtendedKey(XPUB).deriveChild(c).deriveChild(i).publicKey)))]);
const A00 = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', A01 = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g', A02 = at(0, 2);
assert.equal(at(0, 0), A00, '시험 xpub 확인');
const TO = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

/** 가짜 러스트 btc_* + 가짜 Esplora 두 곳. 페이지 안에서 돈다. */
function installBtc({ xpub, a00, a01 }) {
  const st = window.__btc = { calls: [], opened: false, http: { 0: 0, 1: 0 } };
  const used = {
    [a00]: { stats: [80000, 0], utxo: [{ txid: 'aa'.repeat(32), vout: 0, value: 80000, status: { confirmed: true } }] },
    [a01]: { stats: [30000, 0], utxo: [{ txid: 'bb'.repeat(32), vout: 1, value: 30000, status: { confirmed: true } }] },
  };
  const statsOf = (h, a) => {
    const u = used[a];
    // 장부 1번은 a01 을 25,000 으로 본다(두 곳이 다름 → 작은 쪽) · 동전 값도 다르게(→ 그 동전은 안 쓴다).
    const cf = u ? (h === 1 && a === a01 ? 25000 : u.stats[0]) : 0;
    return { chain_stats: { tx_count: u ? 1 : 0, funded_txo_sum: cf, spent_txo_sum: 0 }, mempool_stats: { tx_count: 0, funded_txo_sum: a === a00 ? 1200 : 0, spent_txo_sum: 0 } };
  };
  const http = ({ host, path }) => {
    st.http[host]++;
    const m = path.match(/^\/address\/([^/]+)(?:\/(utxo|txs))?$/);
    if (path === '/fee-estimates') return JSON.stringify(host ? { 2: 12, 6: 5, 144: 2 } : { 2: 10, 6: 4, 144: 1 });
    if (m && !m[2]) return JSON.stringify(statsOf(host, m[1]));
    if (m && m[2] === 'utxo') return JSON.stringify((used[m[1]]?.utxo ?? []).map(u => host === 1 && m[1] === a01 ? { ...u, value: 25000 } : u));
    if (m && m[2] === 'txs') return JSON.stringify(used[m[1]] ? [{ txid: (m[1] === a00 ? 'aa' : 'bb').repeat(32), status: { confirmed: true, block_time: 1796000000 }, vin: [], vout: [{ scriptpubkey_address: m[1], value: used[m[1]].stats[0] }] }] : []);
    throw Error('esplora: unknown path');
  };
  const handlers = {
    btc_status: () => ({ account: st.opened ? { xpub, checked: true } : null, rules: { net: 'main' } }),
    btc_account_reveal: () => { st.opened = true; return { xpub }; },
    btc_http: http,
    btc_send: () => ({ txid: 'cd'.repeat(32), amountSats: '50000', feeSats: '705', accepted: 2 }),
    qr_svg: () => '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#000"/></svg>',
  };
  const orig = window.__TAURI_INTERNALS__.invoke;
  const invoke = async (cmd, args) => {
    if (Object.hasOwn(handlers, cmd)) {
      if (cmd !== 'btc_http') st.calls.push({ cmd, args: args ? JSON.parse(JSON.stringify(args)) : null });
      return handlers[cmd](args);
    }
    return orig(cmd, args);
  };
  window.__TAURI_INTERNALS__.invoke = invoke;
  window.__TAURI__.core.invoke = invoke;
}

const geometry = (page, sel) => page.$$eval(sel, els => els.map(el => {
  const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
  // 글자 줄 수 — 그림(svg)은 빼고 글자 조각의 윗선만 센다.
  const tops = new Set(), walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!n.textContent.trim()) continue;
    const range = document.createRange(); range.selectNodeContents(n);
    for (const x of range.getClientRects()) if (x.width > 0) tops.add(Math.round(x.top));
  }
  const lines = tops.size;
  return { text: el.textContent.trim().slice(0, 30), lines, h: r.height, inside: r.left >= -0.5 && r.right <= innerWidth + .5, visible: r.width > 0 };
}));

async function openPage(width, height) {
  const page = await browser.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', r => (new URL(r.url()).origin === origin && r.method() === 'GET' ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: false });
  await page.evaluateOnNewDocument(installBtc, { xpub: XPUB, a00: A00, a01: A01 });
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on') && !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 20000 });
  return { page, errors };
}
const shot = (page, name) => page.screenshot({ path: join(shots, name), fullPage: true });
async function answerAsk(page, text) {
  await page.waitForFunction(() => { const i = document.getElementById('ask-input'); return i && i.offsetParent !== null; }, { timeout: 5000 });
  await page.type('#ask-input', text);
  await page.click('#ask-yes');
}
const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

before(async () => {
  assert.ok(existsSync(join(dist, 'index.html')), 'npm run build 먼저');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.wasm': 'application/wasm', '.webp': 'image/webp', '.txt': 'text/plain' };
  server = createServer(async (req, res) => {
    try {
      const p = resolve(dist, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (p !== dist && !p.startsWith(dist + sep)) throw 0;
      const f = p === dist ? join(dist, 'index.html') : p;
      if (!(await stat(f)).isFile()) throw 0;
      res.writeHead(200, { 'Content-Type': types[extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(await readFile(f));
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: profile, args: ['--no-first-run', '--disable-background-networking'] });
});
after(async () => { await browser?.close(); server?.close(); rmSync(profile, { recursive: true, force: true }); console.log(`# 사진: ${shots}`); });

for (const [w, h] of [[1280, 820], [720, 900], [400, 820]]) {
  test(`${w}px: 홈 줄 → 열기 → 잔액·받기 → 보내기(검사·한도·확인 시트) → 내역`, async () => {
    const { page, errors } = await openPage(w, h);
    // 홈 — 「비트코인」 줄 하나(받기·보내기 단추는 여기 없다).
    await page.waitForSelector('#v2-btc', { visible: true });
    const row = (await geometry(page, '#v2-btc .v2-phonerow-txt > span'))[0];
    assert.ok(row.lines === 1 && row.inside, `홈 줄 한 줄: ${JSON.stringify(row)}`);
    assert.ok((await geometry(page, '#v2-btc'))[0].h >= 44);
    await page.click('#v2-btc');
    await page.waitForSelector('#page-btc.on [data-btc="open"]', { visible: true });
    await shot(page, `btc-1-closed-${w}.png`);
    assert.equal((await page.evaluate(() => window.__btc.calls)).filter(c => c.cmd === 'btc_account_reveal').length, 0);

    // 열기 — 지갑 비밀번호 → 공개 번호만.
    await page.click('[data-btc="open"]');
    await answerAsk(page, 'test-only');
    await page.waitForFunction(() => /BTC/.test(document.querySelector('#btc-host .btc-amount')?.textContent ?? ''), { timeout: 15000 });
    const reveal = (await page.evaluate(() => window.__btc.calls)).filter(c => c.cmd === 'btc_account_reveal');
    assert.deepEqual(reveal.map(c => c.args), [{ passphrase: 'test-only' }]);
    const amount = await page.$eval('#btc-host .btc-amount', el => el.textContent);
    assert.equal(amount.replace(/\s/g, ' '), '0.00105 BTC', '두 곳이 다르면 작은 쪽(80,000 + 25,000 sat)');
    assert.match(await page.$eval('#btc-host .btc-pending', el => el.textContent), /들어오는 중 0\.000012/);
    const http = await page.evaluate(() => window.__btc.http);
    assert.ok(http[0] > 40 && http[1] > 40, `두 곳 모두 물었다: ${JSON.stringify(http)}`);
    // 받기 — 다음 안 쓴 주소(0/2) · QR · 복사 · 새 주소.
    assert.equal(await page.$eval('#btc-addr', el => el.textContent), A02);
    await page.waitForFunction(() => document.getElementById('btc-qr')?.src.startsWith('data:image/svg'));
    assert.ok(await noHScroll(page), '가로 넘침 없음(받기)');
    await shot(page, `btc-2-receive-${w}.png`);
    await page.click('[data-btc="new"]');
    assert.notEqual(await page.$eval('#btc-addr', el => el.textContent), A02, '새 주소');

    // 보내기
    await page.click('[data-btc-view="send"]');
    await page.waitForSelector('#btc-to', { visible: true });
    const words = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
    await page.$eval('#btc-to', (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, words);
    assert.equal(await page.$eval('#btc-to', el => el.value), '', '복구 단어는 지운다');
    assert.match(await page.$eval('#btc-to-note', el => el.textContent), /복구 단어처럼 보여서 지웠어요/);
    await page.type('#btc-to', 'RXissueAssetXXXXXXXXXXXXXXXXXhhZGt');
    assert.match(await page.$eval('#btc-to-note', el => el.textContent), /RVN 주소예요/);
    await page.$eval('#btc-to', el => { el.value = ''; });
    await page.type('#btc-to', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5');
    assert.match(await page.$eval('#btc-to-note', el => el.textContent), /글자가 하나 틀렸어요/);
    await page.$eval('#btc-to', el => { el.value = ''; });
    await page.type('#btc-to', TO);
    assert.equal(await page.$eval('#btc-to-note', el => el.textContent), '');
    await page.type('#btc-qty', '0.002');
    assert.match(await page.$eval('#btc-qty-note', el => el.textContent), /0\.001\sBTC까지만/);
    assert.ok(await page.$eval('#btc-go', b => b.disabled), '한도 넘으면 막힘');
    await page.$eval('#btc-qty', el => { el.value = ''; });
    await page.type('#btc-qty', '0.0005');
    await page.waitForFunction(() => !document.getElementById('btc-go').disabled);
    const sum = await page.$eval('#btc-sum', el => el.innerText);
    assert.match(sum, /0\.00000705/, `보통 5 sat/vB × 141 vB: ${sum}`);
    assert.match(sum, /0\.00050705/);
    const tiers = await page.$$eval('.btc-tier', els => els.map(e => e.innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(tiers.map(t => t.split(' ')[0]), ['느림', '보통', '빠름']);
    assert.match(tiers[0], /약 하루.*2 sat\/vB/); assert.match(tiers[2], /약 20분.*12 sat\/vB/, '높은 쪽');
    for (const g of await geometry(page, '#btc-host button:not([hidden])')) {
      if (!g.visible) continue;
      assert.ok(g.h >= 44 - 0.5, `단추 44px 이상: ${JSON.stringify(g)}`);
      assert.ok(g.lines <= 1 && g.inside, `단추 글자 한 줄·창 안: ${JSON.stringify(g)}`);
    }
    assert.ok(await noHScroll(page), '가로 넘침 없음(보내기)');
    await shot(page, `btc-3-send-${w}.png`);

    // 결제 확인 시트 — 그만두면 서명하지 않는다.
    await page.click('#btc-go');
    await page.waitForSelector('.pc-wrap [data-pc-go]', { visible: true });
    const sheet = (await page.$eval('.pc-box', el => el.innerText)).replace(/\u00a0/g, ' ');
    for (const want of ['비트코인 보내기 확인', '보낼 금액', '0.0005 BTC', '네트워크 수수료', '0.00000705 BTC', TO, '보낸 BTC는 누구도 되돌릴 수 없어요.']) assert.ok(sheet.includes(want), `시트에 「${want}」: ${sheet}`);
    assert.ok(!/RVN/.test(sheet.replace('보낸 BTC', '')), `시트에 RVN 없음: ${sheet}`);
    const box = await page.$eval('.pc-box', el => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right }; });
    assert.ok(box.l >= 0 && box.r <= w + .5, `시트가 창 안: ${JSON.stringify(box)}`);
    await shot(page, `btc-4-sheet-${w}.png`);
    await page.click('.pc-wrap [data-pc-stop]');
    await page.waitForFunction(() => !document.querySelector('.pc-wrap'));
    assert.equal((await page.evaluate(() => window.__btc.calls)).filter(c => c.cmd === 'btc_send').length, 0, '그만두기 → 서명 없음');

    await page.click('#btc-go');
    await page.waitForSelector('.pc-wrap [data-pc-go]', { visible: true });
    await page.click('.pc-wrap [data-pc-go]');
    await answerAsk(page, 'test-only');
    await page.waitForFunction(() => document.querySelector('#btc-host .btc-notice.ok'), { timeout: 10000 });
    const sends = (await page.evaluate(() => window.__btc.calls)).filter(c => c.cmd === 'btc_send');
    assert.equal(sends.length, 1);
    assert.deepEqual(sends[0].args, { passphrase: 'test-only', plan: {
      inputs: [{ txid: 'aa'.repeat(32), vout: 0, valueSats: '80000', chain: 0, index: 0, address: A00 }],
      to: TO, amountSats: '50000', feeSats: '705', change: { index: 0, valueSats: '29295' },
    } }, '두 곳이 같은 값으로 본 확정 동전만 · 거스름은 0번 거스름 주소');
    assert.match(await page.$eval('#btc-host .btc-notice', el => el.textContent), /0\.0005[\s\u00a0\u202f]BTC 보냈어요/);
    assert.ok(await page.$eval('#btc-host .btc-hist', el => el.children.length >= 2), '내역으로 넘어간다');
    assert.ok(await noHScroll(page), '가로 넘침 없음(내역)');
    await shot(page, `btc-5-history-${w}.png`);
    assert.deepEqual(errors, []);
    await page.close();
  });
}

test('장부 두 곳이 다 죽으면 「확인 못 함」(0 이라고 하지 않는다) · 보내기 막힘', async () => {
  const { page, errors } = await openPage(400, 820);
  await page.evaluate(() => {
    window.__btc.opened = true;
    const inv = window.__TAURI_INTERNALS__.invoke;
    const dead = async (cmd, args) => { if (cmd === 'btc_http') throw Error('down'); return inv(cmd, args); };
    window.__TAURI_INTERNALS__.invoke = dead; window.__TAURI__.core.invoke = dead;
  });
  await page.click('#v2-btc');
  await page.waitForFunction(() => document.querySelector('#btc-host .btc-problem'), { timeout: 15000 });
  assert.equal(await page.$eval('#btc-host .btc-amount', el => el.textContent), '확인 못 함');
  assert.match(await page.$eval('#btc-host .btc-problem', el => el.textContent), /0이라는 뜻은 아니에요/);
  await page.click('[data-btc-view="send"]');
  await page.type('#btc-to', TO); await page.type('#btc-qty', '0.0005');
  assert.ok(await page.$eval('#btc-go', b => b.disabled));
  await shot(page, 'btc-6-down-400.png');
  assert.deepEqual(errors, []);
  await page.close();
});
