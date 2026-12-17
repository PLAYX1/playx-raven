// 12-03 결제 QR — 진짜 Chrome + 운영 빌드(dist) + 합성 데스크탑 fixture + 가짜 Esplora 두 곳 + 가짜 노드.
// 판매자: 홈 「결제 QR 만들기」 → 한도 넘음 → 면제(소액) 확인 → QR(새 주소 · 지갑 받기 주소 아님) → 0-conf 「확인 중」 → 한 곳만 → 두 곳 블록 「받았어요」(QR 잠김)
// 손님: 홈 「결제 QR 읽기」 → RVN 기본 · BTC 보조 → 세 줄 → 비밀번호 → btc_pay_order(모의) → 주황 「보냈어요」 → 같은 QR 「이미 낸 결제예요」
// 가장자리: 운영자 주소 없음(준비 중) · 토큰 주문 · 한도 넘는 QR · 만료 · BTC만+지갑 안 엶 · RVN 결제(확인 시트 → pay_qr_rvn). 1280·720·400px.
// 🔴 노드·지갑·바깥 네트워크에 닿지 않는다. 주소는 BIP84 공개 시험 벡터(abandon…about) — 실제 돈 아님.
// 사진: artifacts/desk-btc-pay/ (BTC_PAY_SHOTS 로 바꿀 수 있다). 미리: npm run build
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { HDKey } from '@scure/bip32';
import { bech32 } from '@scure/base';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..'), dist = join(root, 'dist');
const shots = process.env.BTC_PAY_SHOTS || join(root, 'artifacts', 'desk-btc-pay');
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'btcpay-chrome-'));
// 진짜 QR 그림 — 러스트 qr_svg 대신 같은 표준(QR 모델 2) 생성기. 화면 사진이 검은 네모가 아니라 읽히는 QR 이어야 한다(아래에서 jsQR 로 다시 읽는다).
// 찾는 곳: 이 저장소 → ~/playx(QR_LIB_DIR). 없으면 시험이 멈춘다(검은 네모로 사진을 찍지 않는다).
const QR = (() => {
  for (const dir of [root, process.env.QR_LIB_DIR || join(homedir(), 'playx')]) {
    try { return createRequire(join(dir, 'package.json'))('qrcode'); } catch { /* 다음 곳 */ }
  }
  throw new Error('qrcode 생성기를 찾지 못했어요(QR_LIB_DIR) — 진짜 QR 없이 사진을 찍지 않는다');
})();
const JSQR = join(root, 'node_modules', 'jsqr', 'dist', 'jsQR.js');
let browser, server, origin;

const A58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const hex = (b) => Buffer.from(b).toString('hex');
function b58dec(s) { let n = 0n; for (const c of s) n = n * 58n + BigInt(A58.indexOf(c)); let h = n.toString(16); if (h.length % 2) h = '0' + h; return Uint8Array.from(Buffer.from(h, 'hex')); }
function b58enc(b) { let n = BigInt('0x' + hex(b)); let s = ''; while (n > 0n) { s = A58[Number(n % 58n)] + s; n /= 58n; } return s; }
const zraw = b58dec('zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs');
const body = Uint8Array.from([0x04, 0x88, 0xb2, 0x1e, ...zraw.slice(4, 78)]);
const XPUB = b58enc(Uint8Array.from([...body, ...sha256(sha256(body)).slice(0, 4)]));
const at = (c, i) => bech32.encode('bc', [0, ...bech32.toWords(ripemd160(sha256(HDKey.fromExtendedKey(XPUB).deriveChild(c).deriveChild(i).publicKey)))]);
const A00 = at(0, 0), A01 = at(0, 1), A02 = at(0, 2);
const OP = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'; // 시험 주입 전용 운영자 자리(공개 벡터 주소)
const SELLER_BTC = 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3'; // 남의 판매자(공개 벡터, P2WSH)
const MY_RVN = 'RXissueAssetXXXXXXXXXXXXXXXXXhhZGt';
const OTHER_RVN = 'RLFnbkjmf1VCVq7D9TZvRp7fv6W97rm2cB';

/** 가짜 러스트 + 가짜 Esplora 두 곳 + 가짜 노드. 페이지 안에서 돈다. */
function installPay({ xpub, a00, operator, opened }) {
  const st = window.__pq = { calls: [], opened, operator, txs: {}, down: { 0: false, 1: false }, rvn: [] };
  const http = ({ host, path }) => {
    if (st.down[host]) throw Error('down');
    const m = path.match(/^\/address\/([^/]+)(?:\/(utxo|txs))?$/);
    if (path === '/fee-estimates') return JSON.stringify({ 2: 10, 6: 4, 144: 1 });
    const used = m && m[1] === a00;
    if (m && !m[2]) return JSON.stringify({ chain_stats: { tx_count: used ? 1 : 0, funded_txo_sum: used ? 200000 : 0, spent_txo_sum: 0 }, mempool_stats: { tx_count: 0, funded_txo_sum: 0, spent_txo_sum: 0 } });
    if (m && m[2] === 'utxo') return JSON.stringify(used ? [{ txid: 'aa'.repeat(32), vout: 0, value: 200000, status: { confirmed: true } }] : []);
    if (m && m[2] === 'txs') return JSON.stringify(st.txs[m[1]]?.[host] ?? (used ? [{ txid: 'aa'.repeat(32), status: { confirmed: true, block_time: 1796000000 }, vin: [], vout: [{ scriptpubkey_address: m[1], value: 200000 }] }] : []));
    throw Error('esplora: unknown path');
  };
  const handlers = {
    btc_status: () => ({ account: st.opened ? { xpub, checked: true } : null, rules: { net: 'main', payOperator: st.operator } }),
    btc_account_reveal: () => { st.opened = true; return { xpub }; },
    btc_http: http,
    receive_address: () => ({ address: 'RXissueAssetXXXXXXXXXXXXXXXXXhhZGt', reused: true, mine: true }),
    pay_qr_rvn_receipts: () => st.rvn,
    pay_qr_rvn: () => ({ txid: 'ef'.repeat(32), sellerSats: '0', feeSats: '0' }),
    pay_qr_rvn_fee_estimate: () => '226000',
    pay_qr_rvn_check: () => st.rvnCheck ?? { state: 'unsent' },
    pay_qr_rvn_tx_fee: () => st.txFee ?? '10000000',
    pay_qr_mine: ({ addresses }) => addresses.map(() => !st.notMine),
    btc_pay_resolve: () => st.btcResolve ?? { state: 'unknown' },
    btc_pay_order: () => ({ state: 'sent', txid: 'cd'.repeat(32), sellerSats: '59400', operatorFeeSats: '600', feeSats: '1410', accepted: 2 }),
    qr_svg: ({ text }) => window.__qrSvg(text),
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
  const r = el.getBoundingClientRect();
  const tops = new Set(), walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!n.textContent.trim()) continue;
    const range = document.createRange(); range.selectNodeContents(n);
    for (const x of range.getClientRects()) if (x.width > 0) tops.add(Math.round(x.top));
  }
  return { text: el.textContent.trim().slice(0, 30), lines: tops.size, h: r.height, inside: r.left >= -0.5 && r.right <= innerWidth + .5, visible: r.width > 0 && getComputedStyle(el).visibility !== 'hidden', cls: el.className };
}));
/** 화면 안 모든 단추: 한 줄 · 창 안 · (글 단추 빼고) 44px 이상. 제목도 한 줄. 가로 넘침 없음. */
async function layoutOk(page, where) {
  // 고르기 카드(RVN·BTC·수수료 단계)는 두 줄 카드 — 안의 글 조각마다 한 줄인지 본다.
  for (const g of await geometry(page, '.pq-main > *, .pq-minor-words > *, .pq-minor-amt, .pq-tier > *')) {
    if (g.visible) assert.ok(g.lines <= 1 && g.inside, `${where}: 카드 글 한 줄 ${JSON.stringify(g)}`);
  }
  for (const g of await geometry(page, '#page-payqr button:not(.pq-main):not(.pq-tier):not(.pq-minor), #page-payqr h1')) {
    if (!g.visible) continue;
    assert.ok(g.lines <= 1 && g.inside, `${where}: 한 줄·창 안 ${JSON.stringify(g)}`);
    if (!/linkish/.test(g.cls) && g.text && !/^‹/.test(g.text) && g.cls !== '') assert.ok(g.h >= 43.5 || /pq-openbtc/.test(g.cls), `${where}: 44px ${JSON.stringify(g)}`);
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${where}: 가로 넘침 없음`);
}

async function openPage(width, height, opts = {}) {
  const page = await browser.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', r => (new URL(r.url()).origin === origin && r.method() === 'GET' ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme: opts.theme ?? 'light', sales: false });
  await page.exposeFunction('__qrSvg', (t) => QR.toString(t, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' }));
  await page.evaluateOnNewDocument(installPay, { xpub: XPUB, a00: A00, operator: opts.operator === undefined ? OP : opts.operator, opened: opts.opened ?? true });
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
/** 화면의 QR 그림을 jsQR 로 다시 읽는다(진짜 QR 인지 · 저장한 글과 같은지). */
async function decodeShownQr(page) {
  if (!(await page.evaluate(() => typeof window.jsQR === 'function'))) await page.addScriptTag({ path: JSQR });
  return page.$eval('#pq-qr', async (img) => {
    await img.decode();
    const cv = document.createElement('canvas'); cv.width = 600; cv.height = 600;
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 600, 600); g.drawImage(img, 20, 20, 560, 560);
    return window.jsQR(g.getImageData(0, 0, 600, 600).data, 600, 600)?.data ?? null;
  });
}
/** 단추 줄: 한 줄(같은 높이) 또는 한 단(같은 왼쪽) — 2+1 계단이 없다. */
async function actionsOk(page, where) {
  const boxes = await page.$$eval('#payqr-host .pq-showacts > button', els => els.map(e => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top), left: Math.round(r.left) }; }));
  if (boxes.length < 2) return;
  const oneRow = boxes.every(b => b.top === boxes[0].top), oneCol = boxes.every(b => b.left === boxes[0].left);
  assert.ok(oneRow || oneCol, `${where}: 단추 계단 ${JSON.stringify(boxes)}`);
}
const text = (page, sel) => page.$eval(sel, el => el.innerText.replace(/ /g, ' '));
const calls = (page, cmd) => page.evaluate(c => window.__pq.calls.filter(x => x.cmd === c), cmd);
const qrText = (req) => 'ravenvault://pay?v=1&d=' + encodeURIComponent(JSON.stringify(req));
const req = (o = {}) => ({ v: 1, kind: 'goods', title: '고구마 1kg', ref: 'a1b2c3d4e5f60718', exp: Date.now() + 20 * 60_000, rvn: { payTo: OTHER_RVN, sats: 1_000_000_000 }, btc: { payTo: SELLER_BTC, sats: 60_000 }, ...o });
async function readQr(page, raw) {
  await page.click('#v2-payqr-read');
  await page.waitForSelector('#pq-paste', { visible: true });
  await page.$eval('#pq-paste', (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, raw);
  await page.click('[data-pq="open"]');
}

before(async () => {
  assert.ok(existsSync(join(dist, 'index.html')), 'npm run build 먼저');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.wasm': 'application/wasm', '.webp': 'image/webp', '.txt': 'text/plain' };
  server = createServer(async (rq, res) => {
    try {
      const p = resolve(dist, '.' + decodeURIComponent(new URL(rq.url, 'http://x').pathname));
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

for (const theme of ['light', 'dark']) for (const [w, h] of [[1280, 820], [720, 900], [400, 820]]) {
  const sfx = theme === 'dark' ? `${w}-dark` : `${w}`;
  test(`${w}px ${theme} 판매자: 만들기 → 한도 넘음 → 면제 확인 → QR → 0-conf → 한 곳만 → 받았어요`, async () => {
    const { page, errors } = await openPage(w, h, { theme });
    // 지갑 홈 — 만들기·읽기 단추 둘(비트코인 안에만 두지 않는다).
    await page.waitForSelector('#v2-payqr-make', { visible: true });
    for (const g of await geometry(page, '#v2-payqr-make, #v2-payqr-read')) assert.ok(g.lines === 1 && g.inside && g.h >= 44, `홈 입구: ${JSON.stringify(g)}`);
    await shot(page, `pq-0-home-${sfx}.png`);
    await page.click('#v2-payqr-make');
    await page.waitForSelector('#pq-btc', { visible: true, timeout: 15000 });
    await page.type('#pq-title', '커피 원두 200g');
    await page.type('#pq-rvn', '10');
    await page.type('#pq-btc', '0.002');
    assert.match(await text(page, '#pq-btc-note'), /0\.001 BTC/);
    assert.ok(await page.$eval('#pq-next', b => b.disabled), '한도 넘으면 다음 막힘');
    // 비활성 「다음」도 글자·경계가 보인다(투명+흐림 아님).
    const dis = await page.$eval('#pq-next', b => { const c = getComputedStyle(b); return { op: c.opacity, bg: c.backgroundColor, color: c.color }; });
    assert.equal(dis.op, '1', `비활성 대비 ${JSON.stringify(dis)}`);
    assert.notEqual(dis.bg, 'rgba(0, 0, 0, 0)', `비활성 바탕 ${JSON.stringify(dis)}`);
    // 「‹ 내 지갑」은 글자 크기 링크 — 제목보다 작다.
    const head = await page.evaluate(() => { const b = document.querySelector('#page-payqr .pq-back').getBoundingClientRect(), t = document.querySelector('#page-payqr h1').getBoundingClientRect(); return { b: b.height, bw: b.width, t: t.height, tw: t.width }; });
    assert.ok(head.b <= head.t && head.bw <= head.tw + 20, `뒤로 링크가 제목보다 크다 ${JSON.stringify(head)}`);
    await layoutOk(page, `make-over-${w}`);
    await shot(page, `pq-1-over-limit-${sfx}.png`);
    await page.$eval('#pq-btc', el => { el.value = ''; });
    await page.type('#pq-btc', '0.0003');
    assert.match(await text(page, '#pq-btc-note'), /= 30,000 sat/, '입력 아래 sat');
    await page.waitForFunction(() => !document.getElementById('pq-next').disabled);
    await page.click('#pq-next');
    await page.waitForSelector('[data-pq="show"]', { visible: true });
    const confirm = await text(page, '#payqr-host');
    for (const want of ['RVN', '10 RVN', '9.9 RVN', '레이븐볼트 이용료 1%', '0.1 RVN', '0.0003 BTC', '= 30,000 sat', '면제(소액)', 'QR은 30분 동안 쓸 수 있어요.']) assert.ok(confirm.includes(want), `확인에 「${want}」: ${confirm}`);
    assert.ok(!/0의 개수/.test(confirm), '처음에는 비율 경고 없음');
    // 이용료 줄도 위 줄들처럼 이름 왼쪽 · 값 오른쪽.
    const feeRows = await page.$$eval('.pq-feeline', els => els.map(e => { const [a, b] = e.children; const r = e.getBoundingClientRect(); return { l: a.getBoundingClientRect().left - r.left, r: r.right - b.getBoundingClientRect().right, top: Math.abs(a.getBoundingClientRect().top - b.getBoundingClientRect().top) }; }));
    assert.equal(feeRows.length, 2);
    for (const f of feeRows) assert.ok(f.l < 2 && f.r < 2 && f.top < 6, `이용료 줄 정렬 ${JSON.stringify(f)}`);
    await layoutOk(page, `confirm-${w}`);
    await shot(page, `pq-2-confirm-waived-${sfx}.png`);
    await page.click('[data-pq="show"]');
    await page.waitForSelector('#pq-qr', { visible: true });
    await page.waitForFunction(() => document.getElementById('pq-qr')?.src.startsWith('data:image/svg'));
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('rv-payqr-v1')));
    assert.equal(await decodeShownQr(page), saved.current.qr, '화면의 QR 그림을 읽으면 저장한 결제 QR 글과 같다(검은 네모 아님)');
    assert.equal(saved.current.acct, XPUB.slice(-16), 'QR 은 만든 BTC 계정을 기억한다');
    assert.equal(saved.current.request.btc.payTo, A02, 'QR 주소 = 새 주소(0/2) — 지갑 받기 주소(0/1)가 아니다');
    assert.notEqual(saved.current.request.btc.payTo, A01);
    assert.equal(saved.current.request.rvn.payTo, MY_RVN);
    assert.ok(saved.current.qr.startsWith('ravenvault://pay?v=1&d='));
    assert.ok(saved.current.request.exp - saved.current.madeAt <= 30 * 60_000 + 1000);
    const status = await text(page, '.pq-status');
    assert.match(status, /RVN 기다리는 중/); assert.match(status, /BTC 기다리는 중/);
    // 기다림 상태는 그 QR 카드 안(제목 아래) — 빈 카드에 떠 있지 않다.
    assert.ok(await page.$eval('.pq-status', el => !!el.closest('.pq-showgrid .pq-showinfo') && getComputedStyle(el).position === 'static'), '기다림 알약은 지금 QR 카드 안');
    assert.equal(await page.$('.pq-show > .pq-status'), null, '맨 위 빈 상태 카드 없음');
    assert.equal(await page.$('.pq-backup'), null, '결제 화면에 백업 줄 없음');
    // 넓은 창: QR 320~400px · 가운데(오른쪽 큰 빈칸 없음) · 상태 띠는 카드 너비.
    const geo = await page.evaluate(() => { const q = document.getElementById('pq-qr').getBoundingClientRect(), pg = document.getElementById('page-payqr').getBoundingClientRect(), st = document.querySelector('.pq-status').getBoundingClientRect(), card = document.querySelector('.pq-showgrid').getBoundingClientRect(), main = document.getElementById('page-payqr').parentElement.getBoundingClientRect(); return { q: q.width, left: pg.left - main.left, right: main.right - pg.right, st: st.width, card: card.width }; });
    if (w >= 1280) { assert.ok(geo.q >= 320 && geo.q <= 400, `QR 크기 ${JSON.stringify(geo)}`); assert.ok(Math.abs(geo.left - geo.right) <= 40, `가운데 ${JSON.stringify(geo)}`); }
    assert.ok(geo.st < geo.card, `상태는 카드 안 ${JSON.stringify(geo)}`);
    await actionsOk(page, `show-${w}`);
    if (w <= 400) {
      // 좁은 창: QR 과 단추가 한 화면에(맨 위에서).
      await page.evaluate(() => window.scrollTo(0, 0));
      const fit = await page.evaluate(() => { const b = [...document.querySelectorAll('.pq-showacts > button')].pop().getBoundingClientRect(); const q = document.getElementById('pq-qr').getBoundingClientRect(); return { b: b.bottom, q: q.top, h: innerHeight }; });
      assert.ok(fit.b <= fit.h, `400px 한 화면 ${JSON.stringify(fit)}`);
    }
    await layoutOk(page, `show-${w}`);
    await shot(page, `pq-3-show-${sfx}.png`);
    // 0-conf — 두 곳 다 봤지만 블록 전: 주황 「확인 중」 + 취소될 수 있음.
    await page.evaluate(a => { const t = { txid: '11'.repeat(32), status: { confirmed: false }, vin: [], vout: [{ scriptpubkey_address: a, value: 30000 }] }; window.__pq.txs[a] = { 0: [t], 1: [t] }; }, A02);
    await page.click('[data-pq="check"]');
    await page.waitForFunction(() => /BTC 확인 중/.test(document.querySelector('.pq-status')?.innerText ?? ''));
    assert.match(await text(page, '.pq-status'), /블록에 들어가기 전에는 취소될 수 있어요/);
    assert.ok(await page.$('#pq-qr'), '확인 전에는 QR 이 남는다');
    await shot(page, `pq-4-zero-conf-${sfx}.png`);
    // 한 곳만 블록 · 다른 곳 끊김 → 「받았어요」 아님 + 「서버 한 곳만」.
    await page.evaluate(a => { const t = { txid: '11'.repeat(32), status: { confirmed: true }, vin: [], vout: [{ scriptpubkey_address: a, value: 30000 }] }; window.__pq.txs[a] = { 0: [t] }; window.__pq.down[1] = true; }, A02);
    await page.click('[data-pq="check"]');
    await page.waitForFunction(() => /서버 한 곳만/.test(document.querySelector('.pq-status')?.innerText ?? ''));
    assert.equal(await page.$('.pq-status.done'), null, '한 곳만이면 받았어요 아님');
    assert.ok(await page.$('#pq-qr'), 'QR 도 그대로');
    await shot(page, `pq-5-one-source-${sfx}.png`);
    // 두 곳 모두 블록 → 초록 「받았어요」 · QR·복사 거둠.
    await page.evaluate(a => { const t = { txid: '11'.repeat(32), status: { confirmed: true }, vin: [], vout: [{ scriptpubkey_address: a, value: 30000 }] }; window.__pq.txs[a] = { 0: [t], 1: [t] }; window.__pq.down[1] = false; }, A02);
    await page.click('[data-pq="check"]');
    await page.waitForSelector('.pq-status.done', { timeout: 10000 });
    assert.match(await text(page, '.pq-status.done'), /BTC 받았어요[\s\S]*물건을 건네도 돼요/);
    assert.equal(await page.$('#pq-qr'), null, '받으면 QR 잠김');
    assert.equal(await page.$('[data-pq="copy-qr"]'), null);
    assert.match(await text(page, '#payqr-host'), /내가 받은 값[\s\S]*0\.0003 BTC/, '면제 → 판매자가 다 받는다');
    const after = await page.evaluate(() => JSON.parse(localStorage.getItem('rv-payqr-v1')));
    assert.deepEqual(after.settled, ['11'.repeat(32)]);
    await layoutOk(page, `done-${w}`);
    await shot(page, `pq-6-confirmed-${sfx}.png`);
    assert.deepEqual(errors, []);
    await page.close();
  });

  test(`${w}px ${theme} 손님: 읽기 → RVN 기본 · BTC 보조 → 세 줄 → 서명 → 주황 보냈어요 → 이미 낸 결제`, async () => {
    const { page, errors } = await openPage(w, h, { theme });
    const raw = qrText(req());
    await readQr(page, raw);
    await page.waitForSelector('.pq-main', { visible: true, timeout: 10000 });
    await page.waitForFunction(() => !document.querySelector('[data-pq-choice="btc"]')?.disabled, { timeout: 15000 });
    assert.equal(await page.$eval('.pq-main', el => el.getAttribute('aria-checked')), 'true', 'RVN 이 처음부터 골라져 있다');
    assert.match(await text(page, '.pq-main'), /RVN · 약 1분[\s\S]*10 RVN/);
    assert.match(await text(page, '.pq-minor'), /BTC로 내기[\s\S]*느려요 · 약 20분 이상[\s\S]*0\.0006 BTC/);
    const choose = await text(page, '#payqr-host');
    assert.equal((choose.match(/고구마 1kg/g) ?? []).length, 1, '고르기 화면에 물건 이름은 한 번');
    assert.match(choose, /받는 곳 RLFnbkjm…7rm2cB/);
    // RVN·BTC 카드는 같은 왼쪽 축.
    const axis = await page.evaluate(() => { const a = document.querySelector('.pq-main .pq-speed').getBoundingClientRect().left, b = document.querySelector('.pq-minor').getBoundingClientRect().left, c = document.querySelector('.pq-main').getBoundingClientRect().left; return { speed: a - c, minor: b }; });
    assert.ok(axis.speed <= 22, `RVN 카드 글은 왼쪽 정렬 ${JSON.stringify(axis)}`);
    await layoutOk(page, `choose-${w}`);
    await shot(page, `pq-7-choose-${sfx}.png`);
    await page.click('[data-pq-choice="btc"]');
    await page.click('[data-pq="to-review"]');
    await page.waitForSelector('.pq-tiers', { visible: true });
    const tiers = await page.$$eval('.pq-tier', els => els.map(e => [e.getAttribute('aria-checked'), e.innerText.replace(/\s+/g, ' ')]));
    assert.equal(tiers.length, 2, '빠름·보통 두 단계(느림 없음)');
    assert.match(tiers[0][1], /빠름 · 약 20분/); assert.equal(tiers[0][0], 'true', '빠름이 기본');
    assert.match(tiers[1][1], /보통 · 약 1시간/);
    const review = await text(page, '#payqr-host');
    assert.ok(!/sat\/vB/.test(review), 'sat/vB 숨김');
    assert.match(review, /비트코인은 확인까지 약 20분 걸려요/, '시간 글이 고른 단계와 같다');
    const box = await text(page, '.pq-review .pq-box');
    // 빠름 10 sat/vB · 출력 [판매자 P2WSH(9+34) · 운영자(9+22) · 거스름(9+22)] → 11 + 68 + 43 + 31 + 31 = 184 vB → 1,840 sat
    assert.match(box, /내가 내는 값\s*0\.0006 BTC/); assert.match(box, /네트워크 수수료\s*0\.0000184 BTC/); assert.match(box, /합계\s*0\.0006184 BTC/);
    assert.ok(!/이용료|판매자/.test(box), '손님에게는 세 줄만');
    assert.match(review, /받는 곳 bc1qrp33…ccfmv3/, '주소 앞 8 · 뒤 6');
    assert.match(review, /고구마 1kg 값/, '승인 단추 위에 물건 이름');
    await layoutOk(page, `review-${w}`);
    await shot(page, `pq-8-review-${sfx}.png`);
    await page.click('[data-pq="pay-btc"]');
    await answerAsk(page, 'test-only');
    await page.waitForFunction(() => /확인 기다리는 중/.test(document.querySelector('#payqr-host .pq-status')?.textContent ?? ''), { timeout: 10000 });
    const pay = await calls(page, 'btc_pay_order');
    assert.equal(pay[0].args.payRef, 'a1b2c3d4e5f60718', '러스트가 결제마다 지급 기록을 쥔다(ref)');
    assert.equal(pay.length, 1);
    assert.deepEqual(pay[0].args.order, { payTo: SELLER_BTC, priceSats: '60000' });
    assert.deepEqual(Object.keys(pay[0].args.plan).sort(), ['change', 'feeRate', 'feeSats', 'inputs'], '출력은 넘기지 않는다');
    assert.equal(pay[0].args.plan.feeRate, 10);
    assert.equal(pay[0].args.plan.feeSats, '1840');
    assert.deepEqual(pay[0].args.plan.change, { index: 0, valueSats: String(200000 - 60000 - 1840) });
    const sent = await text(page, '#payqr-host');
    assert.match(sent, /확인 기다리는 중\s*보냈어요 · 약 20분/);
    assert.equal((sent.match(/확인 기다리는 중/g) ?? []).length, 1, '「확인 기다리는 중」은 한 번만');
    const spent = await page.evaluate(() => JSON.parse(localStorage.getItem('rv-payqr-v1')).spent);
    assert.deepEqual(spent.map(x => x.o), ['aa'.repeat(32) + ':0'], '방금 쓴 조각을 적어 다시 고르지 않는다');
    assert.equal(await page.$('#payqr-host .pq-status.done, #payqr-host .pq-notice.ok'), null, '초록 완료 아님');
    await layoutOk(page, `sent-${w}`);
    await shot(page, `pq-9-sent-${sfx}.png`);
    // 같은 QR 다시 → 이미 낸 결제.
    await page.click('[data-pq="done"]');
    await page.$eval('#pq-paste', (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, raw);
    await page.click('[data-pq="open"]');
    await page.waitForSelector('.pq-band.bad', { visible: true });
    assert.match(await text(page, '.pq-band.bad'), /이미 낸 결제예요/);
    assert.equal(await page.$('[data-pq="pay-rvn"], [data-pq="to-review"]'), null, '낼 단추 없음');
    await shot(page, `pq-10-paid-twice-${sfx}.png`);
    assert.deepEqual(errors, []);
    await page.close();
  });
}

for (const w of [1280, 400]) {
  test(`${w}px 가장자리: 운영자 주소 없음 · 토큰 주문 · 한도 넘는 QR · 만료 · BTC만+지갑 안 엶 · RVN 결제`, async () => {
    // 운영자 주소 없음 → 판매자 BTC 칸 「준비 중」 · 손님 BTC 고르기 잠김.
    let { page, errors } = await openPage(w, 820, { operator: 'TODO-OWNER-SETS-BC1Q-FEE-ADDRESS' }); // 주입: 운영자 주소 아님
    await page.click('#v2-payqr-make');
    await page.waitForSelector('.pq-chip', { visible: true, timeout: 15000 });
    assert.equal(await text(page, '.pq-chip'), '준비 중');
    assert.equal(await text(page, '.pq-lead'), '손님은 RVN으로 내요.', '준비 중이면 BTC 값을 권하지 않는다');
    assert.equal(await page.$('#pq-btc'), null, 'BTC 값 칸 없음');
    await layoutOk(page, `no-op-make-${w}`);
    await shot(page, `pq-e1-no-operator-make-${w}.png`);
    await page.click('#page-payqr .pq-back');
    await readQr(page, qrText(req()));
    await page.waitForSelector('.pq-minor', { visible: true });
    assert.ok(await page.$eval('.pq-minor', b => b.disabled));
    assert.match(await text(page, '.pq-minor'), /준비 중/);
    await shot(page, `pq-e2-no-operator-pay-${w}.png`);
    assert.deepEqual(errors, []);
    await page.close();

    ({ page, errors } = await openPage(w, 820));
    // 토큰 주문 → BTC 없음 · 안내.
    await readQr(page, qrText(req({ asset: 'PLAYX#A1', ref: 'b1b2c3d4e5f60718' })));
    await page.waitForSelector('.pq-main', { visible: true });
    assert.equal(await page.$('.pq-minor'), null, '토큰 주문은 BTC 고르기 없음');
    assert.match(await text(page, '#payqr-host'), /자산 「PLAYX#A1」을 건네는 주문이라 RVN으로만 낼 수 있어요/);
    await shot(page, `pq-e3-token-order-${w}.png`);
    // RVN 결제 — 확인 시트(판매자 몫·이용료·네트워크 수수료 어림) → pay_qr_rvn(값·주소·ref·자산 만).
    await page.click('[data-pq="pay-rvn"]');
    await page.waitForSelector('.pc-wrap [data-pc-go]', { visible: true });
    const sheet = await text(page, '.pc-box');
    assert.ok(sheet.includes(OTHER_RVN) && /10 RVN/.test(sheet), sheet);
    assert.match(sheet, /네트워크 수수료\s*0\.00226 RVN/, '네트워크 수수료 숫자(「노드가 정해요」 아님)');
    assert.ok(!/송금 수수료/.test(sheet), '수수료 이름은 하나(네트워크 수수료)');
    assert.equal(await text(page, '[data-pq="pay-rvn"]'), '확인 중', '확인 창이 열린 동안 뒤 단추는 「보내는 중」이 아니다');
    assert.ok(!/노드가 정해요/.test(sheet));
    assert.match(await text(page, '.pc-wrap [data-pc-go]'), /내기$/, '동사는 「내기」');
    assert.match(sheet, /모두 내는 금액/);
    await shot(page, `pq-e4-rvn-sheet-${w}.png`);
    await page.click('.pc-wrap [data-pc-go]');
    await page.waitForFunction(() => /확인 기다리는 중/.test(document.querySelector('#payqr-host .pq-status')?.textContent ?? ''), { timeout: 10000 });
    const rv = await calls(page, 'pay_qr_rvn');
    assert.deepEqual(rv.map(c => c.args), [{ payTo: OTHER_RVN, priceSats: '1000000000', payRef: 'b1b2c3d4e5f60718', asset: 'PLAYX#A1', passphrase: null }]);
    assert.match(await text(page, '#payqr-host'), /보냈어요 · 약 1분/);
    await page.click('[data-pq="done"]');
    // 수량형 자산을 건네는 주문 → 이용료 0(시트에 1% 없음) · 자산 이름을 러스트에 넘긴다.
    await page.$eval('#pq-paste', (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, qrText(req({ asset: 'PLAYX', ref: 'b9b2c3d4e5f60718' })));
    await page.click('[data-pq="open"]');
    await page.click('[data-pq="pay-rvn"]');
    await page.waitForSelector('.pc-wrap [data-pc-go]', { visible: true });
    assert.ok(!/이용료 1%/.test(await text(page, '.pc-box')), '수량형 자산은 이용료 0');
    await page.click('.pc-wrap [data-pc-go]');
    await page.waitForFunction(() => /확인 기다리는 중/.test(document.querySelector('#payqr-host .pq-status')?.textContent ?? ''), { timeout: 10000 });
    assert.equal((await calls(page, 'pay_qr_rvn')).pop().args.asset, 'PLAYX');
    await page.click('[data-pq="done"]');
    // 한도 넘는 QR → BTC 숨김 + 안내.
    await page.$eval('#pq-paste', (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, qrText(req({ ref: 'c1b2c3d4e5f60718', btc: { payTo: SELLER_BTC, sats: 150_000 } })));
    await page.click('[data-pq="open"]');
    await page.waitForSelector('.pq-band.warn', { visible: true });
    assert.match(await text(page, '.pq-band.warn'), /0\.001 BTC까지라 이 결제는 RVN으로만/);
    assert.equal(await page.$('.pq-minor'), null);
    await shot(page, `pq-e5-over-limit-qr-${w}.png`);
    // 만료 QR → 열지 않는다.
    await page.click('[data-pq="back-read"]');
    await page.$eval('#pq-paste', (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, qrText(req({ ref: 'd1b2c3d4e5f60718', exp: Date.now() - 1 })));
    await page.click('[data-pq="open"]');
    await page.waitForSelector('.pq-notice.bad', { visible: true });
    assert.match(await text(page, '.pq-notice.bad'), /결제 QR 시간이 지났어요/);
    await shot(page, `pq-e6-expired-${w}.png`);
    assert.deepEqual(errors, []);
    await page.close();

    // BTC 만 받는 QR + 비트코인 지갑 안 엶 → 「비트코인 열고 내기」(그 자리에서).
    ({ page, errors } = await openPage(w, 820, { opened: false }));
    await readQr(page, qrText(req({ ref: 'e1b2c3d4e5f60718', rvn: undefined })));
    await page.waitForSelector('.pq-primary[data-pq="open-btc"]', { visible: true, timeout: 10000 });
    assert.match(await text(page, '.pq-minor'), /지갑이 닫혀 있어요/);
    await layoutOk(page, `btc-only-${w}`);
    await shot(page, `pq-e7-btc-only-closed-${w}.png`);
    await page.click('.pq-primary[data-pq="open-btc"]');
    await answerAsk(page, 'test-only');
    await page.waitForSelector('[data-pq="to-review"]', { visible: true, timeout: 15000 });
    assert.equal((await calls(page, 'btc_account_reveal')).length, 1);
    assert.deepEqual(errors, []);
    await page.close();
  });
}

test('1280px 어두운 화면 · 「새 결제 QR」 해도 못 받은 앞 QR 은 계속 지켜본다', async () => {
  const { page, errors } = await openPage(1280, 820, { theme: 'dark' });
  await page.click('#v2-payqr-make');
  await page.waitForSelector('#pq-btc', { visible: true, timeout: 15000 });
  await page.type('#pq-title', '수업 1회');
  await page.click('[data-pq-kind="service"]');
  await page.type('#pq-rvn', '20');
  await page.type('#pq-btc', '0.0002');
  await page.waitForFunction(() => !document.getElementById('pq-next').disabled);
  await page.click('#pq-next');
  await page.waitForSelector('[data-pq="show"]', { visible: true });
  await page.click('[data-pq="show"]');
  await page.waitForSelector('#pq-qr', { visible: true });
  await page.click('[data-pq="new"]');
  await page.waitForSelector('#pq-title', { visible: true });
  const s = await page.evaluate(() => JSON.parse(localStorage.getItem('rv-payqr-v1')));
  assert.equal(s.current, undefined);
  assert.equal(s.earlier.length, 1, '앞 QR 은 지켜보는 목록으로');
  // 두 번째 QR — 앞 QR 주소(0/2)를 다시 쓰지 않는다. 비율이 3배 넘게 다르면 경고.
  await page.type('#pq-title', '수업 2회');
  await page.type('#pq-rvn', '40');
  await page.type('#pq-btc', '0.0001');
  await page.waitForFunction(() => !document.getElementById('pq-next').disabled);
  await page.click('#pq-next');
  await page.waitForSelector('[data-pq="show"]', { visible: true });
  assert.match(await text(page, '#payqr-host'), /0의 개수를 다시 봐 주세요/);
  await shot(page, 'pq-e8-ratio-warning-dark-1280.png');
  await page.click('[data-pq="show"]');
  await page.waitForSelector('#pq-qr', { visible: true });
  const s2 = await page.evaluate(() => JSON.parse(localStorage.getItem('rv-payqr-v1')));
  assert.notEqual(s2.current.request.btc.payTo, s.earlier[0].request.btc.payTo, '앞 QR 주소를 다시 쓰지 않는다');
  // 앞 QR 이 받으면(두 곳 블록) 앞 결제 줄이 초록 · 서비스 문구.
  await page.evaluate(a => { const t = { txid: '22'.repeat(32), status: { confirmed: true }, vin: [], vout: [{ scriptpubkey_address: a, value: 20000 }] }; window.__pq.txs[a] = { 0: [t], 1: [t] }; }, s.earlier[0].request.btc.payTo);
  await page.click('[data-pq="check"]');
  await page.waitForSelector('.pq-earlier li.ok', { timeout: 10000 });
  assert.match(await text(page, '.pq-earlier li.ok'), /수업 1회[\s\S]*BTC 받았어요/);
  // 앞 결제 줄: 물건 이름은 본문 크기·색 — 「받았어요」보다 작지 않다.
  const band = await page.$eval('.pq-earlier li.ok', li => { const t = getComputedStyle(li.querySelector('.pq-earlier-t')), b = getComputedStyle(li.querySelector('b')), body = getComputedStyle(document.body); return { t: parseFloat(t.fontSize), b: parseFloat(b.fontSize), color: t.color, text: body.color }; });
  assert.ok(band.t >= band.b && band.t >= 15, `앞 결제 이름 크기 ${JSON.stringify(band)}`);
  await layoutOk(page, 'earlier-dark');
  await shot(page, 'pq-e9-earlier-received-dark-1280.png');
  assert.deepEqual(errors, []);
  await page.close();
});

test('1280px BTC 보내기 결과: 두 곳 분명한 거절 → 잠금 풀림 · 전달 모름 → 잠금 유지 · 다시 확인 → 보냄 확인', async () => {
  const { page, errors } = await openPage(1280, 820);
  const go = async (ref) => {
    await readQr(page, qrText(req({ ref })));
    await page.waitForFunction(() => !document.querySelector('[data-pq-choice="btc"]')?.disabled, { timeout: 15000 });
    await page.click('[data-pq-choice="btc"]');
    await page.waitForSelector('.pq-minor .pq-check', { visible: true });
    await page.click('[data-pq="to-review"]');
    await page.waitForFunction(() => !document.querySelector('[data-pq="pay-btc"]')?.disabled, { timeout: 10000 });
  };
  const paid = (ref) => page.evaluate(r => JSON.parse(localStorage.getItem('rv-payqr-v1') ?? '{}').paid?.[r] ?? null, ref);
  const answer = (fn) => page.evaluate((src) => { const inv = window.__TAURI_INTERNALS__.orig ?? window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.orig = inv; const f = async (c, a) => { if (c === 'btc_pay_order') { window.__pq.lockAtSend = JSON.parse(localStorage.getItem('rv-payqr-v1')).paid; window.__pq.lastArgs = JSON.parse(JSON.stringify(a)); return new Function('return ' + src)()(); } return inv(c, a); }; window.__TAURI_INTERNALS__.invoke = f; window.__TAURI__.core.invoke = f; }, fn.toString());
  // 거절(러스트가 두 곳 모두 분명한 400 이라 판정) → 돈 안 나감 → 잠금 풀림 · 다시 낼 수 있음 · 영어 원문 없음.
  await answer(() => { throw 'BTC_REJECTED: 비트코인 장부에 올리지 못했어요. 돈은 나가지 않았어요. 잠시 뒤 다시 해 주세요.'; });
  await go('f1b2c3d4e5f60718');
  await page.click('[data-pq="pay-btc"]');
  await answerAsk(page, 'test-only');
  await page.waitForSelector('.pq-notice.bad', { visible: true, timeout: 10000 });
  assert.ok((await page.evaluate(() => window.__pq.lockAtSend))['f1b2c3d4e5f60718'], '보내기 전에 잠금을 먼저 쓴다');
  assert.equal(await paid('f1b2c3d4e5f60718'), null, '거절이면 잠금을 푼다');
  assert.ok(await page.$('[data-pq="pay-btc"]'), '다시 낼 수 있다');
  const bad = await text(page, '.pq-notice.bad');
  assert.ok(!/BTC_REJECTED|bad-txns|[a-z]{4,}/.test(bad), `표지·영어 원문 없음: ${bad}`);
  await shot(page, 'pq-e10-rejected-1280.png');
  // 모름(5xx·429·닿지 못함): 러스트가 {state:'unsure', txid} → 잠금 유지 · 「전달 확인 필요」.
  await answer(() => ({ state: 'unsure', txid: 'c1'.repeat(32) }));
  await page.click('#page-payqr .pq-back');
  await go('f2b2c3d4e5f60718');
  await page.click('[data-pq="pay-btc"]');
  await answerAsk(page, 'test-only');
  await page.waitForFunction(() => /전달 확인 필요/.test(document.querySelector('#payqr-host .pq-status.warn')?.textContent ?? ''), { timeout: 10000 });
  assert.deepEqual(await paid('f2b2c3d4e5f60718'), { via: 'btc', at: (await paid('f2b2c3d4e5f60718')).at, txid: 'c1'.repeat(32), unsure: true }, '모르면 잠금을 그대로');
  await layoutOk(page, 'unsure');
  await shot(page, 'pq-e11-unsure-1280.png');
  // 같은 QR 을 다시 열면 고르기 대신 「전달 확인 필요」.
  await page.click('#page-payqr .pq-back');
  await readQr(page, qrText(req({ ref: 'f2b2c3d4e5f60718' })));
  await page.waitForSelector('.pq-status.warn', { visible: true });
  assert.equal(await page.$('[data-pq="to-review"], [data-pq="pay-rvn"]'), null, '다시 낼 단추 없음');
  // 다시 확인 → 아직 모름 → 그대로 · 「기록 없음(none)」도 잠금을 풀지 않는다 · 장부가 안다 → 「확인 기다리는 중」.
  await page.click('[data-pq="recheck-sent"]');
  await page.waitForSelector('.pq-notice.warn', { visible: true });
  assert.match(await text(page, '.pq-notice.warn'), /아직 확인되지 않았어요/);
  await page.evaluate(() => { window.__pq.btcResolve = { state: 'none' }; });
  await page.click('[data-pq="recheck-sent"]');
  await page.waitForFunction(() => !document.querySelector('[data-pq="recheck-sent"]')?.disabled);
  assert.equal((await paid('f2b2c3d4e5f60718')).unsure, true, '러스트가 확인한 「안 나감」이 아니면 잠금을 풀지 않는다');
  assert.ok(await page.$('.pq-status.warn'));
  await page.evaluate(() => { window.__pq.btcResolve = { state: 'sent', txid: 'c1'.repeat(32) }; });
  await page.click('[data-pq="recheck-sent"]');
  await page.waitForFunction(() => /확인 기다리는 중/.test(document.querySelector('#payqr-host .pq-status')?.textContent ?? ''), { timeout: 10000 });
  assert.equal((await paid('f2b2c3d4e5f60718')).unsure, undefined);
  assert.equal((await paid('f2b2c3d4e5f60718')).txid, 'c1'.repeat(32));
  // 러스트가 확인한 「안 나감」 → 잠금 풀림 · 그 결제에 쓴 조각 표시도 지움(다시 낼 때 같은 조각 → 둘 중 하나만 산다).
  await page.evaluate(() => { window.__pq.btcResolve = { state: 'unknown' }; });
  await answer(() => ({ state: 'unsure', txid: 'c3'.repeat(32) }));
  // (가짜 장부의 조각은 하나뿐 — 앞 결제가 쓴 조각 표시는 장부가 따라잡았다고 치고 지운다.)
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('rv-payqr-v1')); s.spent = []; localStorage.setItem('rv-payqr-v1', JSON.stringify(s)); });
  await page.click('#page-payqr .pq-back');
  await go('f3b2c3d4e5f60718');
  await page.click('[data-pq="pay-btc"]');
  await answerAsk(page, 'test-only');
  await page.waitForSelector('.pq-status.warn', { visible: true, timeout: 10000 });
  const spentOf = () => page.evaluate(() => JSON.parse(localStorage.getItem('rv-payqr-v1')).spent.filter(x => x.ref === 'f3b2c3d4e5f60718').length);
  assert.ok(await spentOf() > 0, '쓴 조각은 결제 번호와 함께 적힌다');
  await page.evaluate(() => { window.__pq.btcResolve = { state: 'unsent' }; });
  await page.click('[data-pq="recheck-sent"]');
  await page.waitForSelector('.pq-notice.ok', { visible: true, timeout: 10000 });
  assert.equal(await paid('f3b2c3d4e5f60718'), null);
  const reuse = await page.evaluate(() => JSON.parse(localStorage.getItem('rv-payqr-v1')).spent.filter(x => x.ref === 'f3b2c3d4e5f60718').map(x => [x.o, x.reuse]));
  assert.deepEqual(reuse, [['aa'.repeat(32) + ':0', true]], '안 나감 뒤 그 조각은 「다시 쓸 조각」');
  await shot(page, 'pq-e18-btc-unsent-1280.png');
  // 다시 내기 → 앞 서명과 같은 조각을 쓴다(충돌 — 둘 중 하나만 산다).
  await answer(() => ({ state: 'sent', txid: 'c4'.repeat(32) }));
  await page.click('[data-pq-choice="btc"]');
  await page.click('[data-pq="to-review"]');
  await page.waitForFunction(() => !document.querySelector('[data-pq="pay-btc"]')?.disabled, { timeout: 10000 });
  await page.click('[data-pq="pay-btc"]');
  await answerAsk(page, 'test-only');
  await page.waitForFunction(() => /확인 기다리는 중/.test(document.querySelector('#payqr-host .pq-status')?.textContent ?? ''), { timeout: 10000 });
  assert.deepEqual((await page.evaluate(() => window.__pq.lastArgs)).plan.inputs.map(i => `${i.txid}:${i.vout}`), ['aa'.repeat(32) + ':0'], '다시 낼 때 앞 서명의 조각을 쓴다');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('rv-payqr-v1')).spent.filter(x => x.reuse).length), 0, '다시 쓸 조각 표시는 새 결제 조각으로 바뀐다');
  // 잔액이 1분 넘게 묵었는데 다시 읽지 못하면 서명하지 않는다(진행 중 잠금 유지).
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('rv-payqr-v1')); s.spent = []; localStorage.setItem('rv-payqr-v1', JSON.stringify(s)); });
  await page.click('#page-payqr .pq-back');
  await go('f4b2c3d4e5f60718');
  await page.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 120_000; window.__pq.down[0] = true; window.__pq.down[1] = true; });
  const asks = await calls(page, 'btc_pay_order');
  await page.click('[data-pq="pay-btc"]');
  await page.waitForSelector('.pq-notice.bad', { visible: true, timeout: 15000 });
  assert.equal((await calls(page, 'btc_pay_order')).length, asks.length, '묵은 조각으로 서명하지 않는다');
  assert.equal(await page.evaluate(() => document.getElementById('ask-input')?.offsetParent ?? null), null, '비밀번호도 묻지 않는다');
  assert.equal(await paid('f4b2c3d4e5f60718'), null);
  await shot(page, 'pq-e19-btc-stale-1280.png');
  assert.deepEqual(errors, []);
  await page.close();
});

for (const theme of ['light', 'dark']) test(`1280px ${theme} RVN 보내기 결과: 분명한 거절 → 잠금 풀림 · 전달 모름 → 잠금 유지 · 확인 → 안 나감 → 다시 내기`, async () => {
  const { page, errors } = await openPage(1280, 820, { theme });
  const paid = (ref) => page.evaluate(r => JSON.parse(localStorage.getItem('rv-payqr-v1') ?? '{}').paid?.[r] ?? null, ref);
  const answer = (fn) => page.evaluate((src) => { const inv = window.__TAURI_INTERNALS__.orig ?? window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.orig = inv; const f = async (c, a) => { if (c === 'pay_qr_rvn') return new Function('return ' + src)()(); return inv(c, a); }; window.__TAURI_INTERNALS__.invoke = f; window.__TAURI__.core.invoke = f; }, fn.toString());
  const pay = async (ref) => {
    await readQr(page, qrText(req({ ref, btc: undefined })));
    await page.waitForSelector('[data-pq="pay-rvn"]', { visible: true });
    await page.click('[data-pq="pay-rvn"]');
    await page.waitForSelector('.pc-wrap [data-pc-go]', { visible: true });
    await page.click('.pc-wrap [data-pc-go]');
  };
  // 🔴 번역된 글로 가르지 않는다: 한국어 「암호」가 들어 있어도 표지가 없으면 비밀번호를 묻지 않는다.
  await answer(() => { throw 'PAYQR_REJECTED: 노드가 이 결제를 받지 않았어요. RVN은 나가지 않았어요.'; });
  await pay('a9b2c3d4e5f60718');
  await page.waitForSelector('.pq-notice.bad', { visible: true, timeout: 10000 });
  assert.equal(await paid('a9b2c3d4e5f60718'), null, '분명한 거절이면 잠금을 푼다');
  assert.match(await text(page, '.pq-notice.bad'), /^노드가 이 결제를 받지 않았어요/);
  await shot(page, `pq-e14-rvn-rejected-${theme === 'dark' ? '1280-dark' : '1280'}.png`);
  // 보냈는지 모름(시간 초과) → 잠금 유지 · 「내 지갑 기록 열기」.
  await answer(() => { throw 'PAYQR_UNSURE: 전달됐는지 확인하지 못했어요. 새로 내지 말고 내 지갑 기록을 확인해 주세요.'; });
  await page.click('#page-payqr .pq-back');
  await pay('a8b2c3d4e5f60718');
  await page.waitForSelector('.pq-status.warn', { visible: true, timeout: 10000 });
  assert.equal((await paid('a8b2c3d4e5f60718')).unsure, true, '모르면 잠금 유지');
  assert.match(await text(page, '#payqr-host'), /내 지갑 기록 열기/);
  await layoutOk(page, `rvn-unsure-${theme}`);
  await shot(page, `pq-e15-rvn-unsure-${theme === 'dark' ? '1280-dark' : '1280'}.png`);
  // 확인 → 노드 기록에 없음(4분 넘게) → 안 나감 → 잠금 풀고 다시 고르기.
  await page.evaluate(() => { window.__pq.rvnCheck = { state: 'unsent' }; });
  await page.click('[data-pq="recheck-sent"]');
  await page.waitForSelector('[data-pq="pay-rvn"]', { visible: true, timeout: 10000 });
  assert.equal(await paid('a8b2c3d4e5f60718'), null);
  assert.match(await text(page, '.pq-notice.ok'), /다시 내도 돼요/);
  assert.deepEqual((await calls(page, 'pay_qr_rvn_check')).map(c => c.args).at(-1), { payTo: OTHER_RVN, priceSats: '1000000000', payRef: 'a8b2c3d4e5f60718', asset: null });
  // 서명본이 남은 결제 → 「전달됐는지 확인하지 못했어요」 · 확인 창은 그 거래의 실제 수수료(어림 226000 이 아니라 310000).
  await answer(() => ({ txid: 'ef'.repeat(32) }));
  await page.evaluate(() => { window.__pq.rvnCheck = { state: 'resend', net: '310000' }; });
  const est = (await calls(page, 'pay_qr_rvn_fee_estimate')).length;
  await page.click('[data-pq="pay-rvn"]'); await page.waitForSelector('.pc-wrap [data-pc-go]', { visible: true });
  const sheet = await text(page, '.pc-box');
  assert.match(sheet, /전에 확인한 결제/); assert.match(sheet, /네트워크 수수료\s*0\.0031 RVN/); assert.match(sheet, /전달됐는지 확인하지 못했어요\. 같은 거래만 다시 보내요\./);
  assert.equal((await calls(page, 'pay_qr_rvn_fee_estimate')).length, est, '새 거래의 어림을 쓰지 않는다');
  await shot(page, `pq-e16-rvn-resend-${theme}.png`); await page.click('.pc-wrap [data-pc-stop]');
  // 내는 중에 앱이 꺼져 거래 번호도 표시도 없는 기록 → 「이미 낸 결제」라고 하지 않고 러스트가 확인한다.
  const crash = async (ref, check) => {
    await page.evaluate((r, c) => { const s = JSON.parse(localStorage.getItem('rv-payqr-v1') ?? '{}'); s.paid = { ...s.paid, [r]: { via: 'rvn', at: Date.now() } }; localStorage.setItem('rv-payqr-v1', JSON.stringify(s)); window.__pq.rvnCheck = c; }, ref, check);
    await page.click('#page-payqr .pq-back'); await readQr(page, qrText(req({ ref, btc: undefined })));
  };
  await crash('a1a2c3d4e5f60718', { state: 'unknown' });
  await page.waitForSelector('.pq-notice.warn', { visible: true, timeout: 10000 });
  assert.match(await text(page, '#payqr-host'), /전달 확인 필요/); assert.ok(!/이미 낸 결제/.test(await text(page, '#page-payqr')));
  await crash('a2a2c3d4e5f60718', { state: 'sent', txid: 'cd'.repeat(32) });
  await page.waitForFunction(() => /확인 기다리는 중/.test(document.querySelector('#payqr-host .pq-status')?.textContent ?? ''), { timeout: 10000 });
  assert.equal((await paid('a2a2c3d4e5f60718')).txid, 'cd'.repeat(32));
  await crash('a3a2c3d4e5f60718', { state: 'unsent' });
  await page.waitForSelector('[data-pq="pay-rvn"]', { visible: true, timeout: 10000 }); assert.equal(await paid('a3a2c3d4e5f60718'), null, '안 나갔으면 다시 낼 수 있다');
  assert.deepEqual(errors, []);
  await page.close();
});

test('1280px 지갑을 바꾸면 옛 지갑의 결제 QR 을 띄우지도 지켜보지도 않는다 · 시간 지나면 「기다리는 중」 거둠', async () => {
  const { page, errors } = await openPage(1280, 820);
  await page.click('#v2-payqr-make');
  await page.waitForSelector('#pq-title', { visible: true, timeout: 15000 });
  await page.type('#pq-title', '옛 지갑 물건');
  await page.type('#pq-rvn', '12');
  await page.waitForFunction(() => !document.getElementById('pq-next').disabled);
  await page.click('#pq-next');
  await page.waitForSelector('[data-pq="show"]', { visible: true });
  await page.click('[data-pq="show"]');
  await page.waitForSelector('#pq-qr', { visible: true });
  // 시간이 지난 QR — 「기다리는 중」 알약 없이 시간 지남 띠 하나.
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('rv-payqr-v1')); s.current.request.exp = Date.now() - 1000; localStorage.setItem('rv-payqr-v1', JSON.stringify(s)); });
  await page.click('#page-payqr .pq-back');
  await page.click('#v2-payqr-make');
  await page.waitForSelector('.pq-band.warn', { visible: true, timeout: 10000 });
  assert.equal(await page.$('.pq-pill'), null, '시간이 지나면 「기다리는 중」 알약을 거둔다');
  assert.equal(await page.$('#pq-qr'), null);
  await shot(page, 'pq-e16-expired-seller-1280.png');
  // 다른 12단어로 바꿈: 노드가 그 RVN 주소를 내 것이 아니라 한다 → QR 을 띄우지 않고 만들기 화면.
  await page.evaluate(() => { window.__pq.notMine = true; });
  await page.click('#page-payqr .pq-back');
  await page.click('#v2-payqr-make');
  await page.waitForSelector('#pq-title', { visible: true, timeout: 10000 });
  assert.equal(await page.$('.pq-showgrid'), null, '옛 지갑 QR 을 보이지 않는다');
  const before = (await calls(page, 'pay_qr_rvn_receipts')).length;
  await new Promise(r => setTimeout(r, 300));
  assert.equal((await calls(page, 'pay_qr_rvn_receipts')).length, before, '옛 지갑 QR 은 지켜보지도 않는다');
  assert.ok((await page.evaluate(() => JSON.parse(localStorage.getItem('rv-payqr-v1')).current)), '저장은 남는다(옛 지갑으로 돌아오면 다시 보인다)');
  await shot(page, 'pq-e17-wallet-switched-1280.png');
  assert.deepEqual(errors, []);
  await page.close();
});

test('1280px 같은 RVN 값 QR 둘 — 경고 · RVN 한 거래는 먼저 만든 QR 하나만 정산', async () => {
  const { page, errors } = await openPage(1280, 820);
  const make = async (title) => {
    await page.waitForSelector('#pq-title', { visible: true, timeout: 15000 });
    await page.type('#pq-title', title);
    await page.type('#pq-rvn', '10');
    await page.waitForFunction(() => !document.getElementById('pq-next').disabled);
    await page.click('#pq-next');
    await page.waitForSelector('[data-pq="show"]', { visible: true });
  };
  await page.click('#v2-payqr-make');
  await make('첫 손님');
  await page.click('[data-pq="show"]');
  await page.waitForSelector('#pq-qr', { visible: true });
  await page.click('[data-pq="new"]');
  await make('둘째 손님');
  assert.match(await text(page, '#payqr-host'), /같은 RVN 값의 결제 QR이 아직 열려 있어요/);
  await shot(page, 'pq-e12-same-rvn-warning-1280.png');
  await page.click('[data-pq="show"]');
  await page.waitForSelector('#pq-qr', { visible: true });
  // 판매자 몫(9.9 RVN)과 같은 출력 하나가 블록에 들어옴.
  await page.evaluate(() => { window.__pq.rvn = [{ txid: '33'.repeat(32), confirmations: 1, sats: [990000000] }]; });
  await page.click('[data-pq="check"]');
  await page.waitForSelector('.pq-earlier li.ok', { timeout: 10000 });
  assert.match(await text(page, '.pq-earlier li.ok'), /첫 손님[\s\S]*RVN 받았어요/, '먼저 만든 QR 이 받는다');
  assert.equal(await page.$('.pq-status.done'), null, '지금 QR 은 그대로 기다린다(같은 거래로 둘을 정산하지 않는다)');
  await page.click('[data-pq="check"]');
  await page.waitForFunction(() => !document.querySelector('[data-pq="check"]')?.disabled);
  assert.equal(await page.$('.pq-status.done'), null, '다시 확인해도 마찬가지');
  const s = await page.evaluate(() => JSON.parse(localStorage.getItem('rv-payqr-v1')));
  assert.deepEqual(s.settled, ['33'.repeat(32)]);
  assert.equal(s.current.got, undefined);
  await shot(page, 'pq-e13-one-tx-one-qr-1280.png');
  assert.deepEqual(errors, []);
  await page.close();
});
