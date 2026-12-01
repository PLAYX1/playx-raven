// 경매 화면(12-01) — 진짜 화면(dist)을 띄우고 러스트 명령만 가짜로 바꿔 본다. 지갑·네트워크 없음.
//   npx vite build && node --test scripts/auction-browser.test.mjs
//   AUCTION_SHOTS=<폴더> 로 캡처를 남긴다(기본 artifacts/desktop-auction).
// 확인: 장터 줄(진행 중 · 0건이면 「경매 열기」 하나) · 목록 · 상세(입찰 비용 확인) · 올리기 조건 · 자산 상세 「경매」 단추
//       · 채운(금색 자리) 단추는 화면에 하나 · 단추 글자 두 줄 없음 · 화면 문구에 UTXO·분할·원자 교환 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..'), dist = resolve(root, 'dist');
const out = process.env.AUCTION_SHOTS || resolve(root, 'artifacts/desktop-auction'); mkdirSync(out, { recursive: true });
const origin = 'http://rv-auction-fixture.test';
async function moduleAt(path) {
  const built = await build({ entryPoints: [resolve(root, path)], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
  return mod.exports;
}
const au = await moduleAt('core/market/auction.ts'), tx = await moduleAt('core/wallet-offline/transaction.ts');
const key = n => Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? n : 7));
const now = Date.now(), H = 3_600_000;
const seller = tx.keyAddress(key(1)), me = tx.keyAddress(key(3));

function fixtureRows() {
  const rows = []; let seq = 0;
  const put = (e, at) => { rows.push({ event: e, receivedAt: at, sequence: ++seq }); return e; };
  const listing = (asset, amount, start, closesIn, n) => put(au.signAuction({ type: 'listing', asset, description: n === 1 ? '첫 공연 기념 한정 묶음입니다.' : '', startSats: start, closesAt: now + closesIn, txid: n.toString(16).padStart(2, '0').repeat(32), vout: 0, feeBps: 100, feeAddress: au.PLATFORM_ADDRESS, ...(asset.includes('#') ? {} : { assetAmount: amount }) }, key(1), now - 2 * H), now - 2 * H);
  const a = listing('PLAYX', 1000, 5_000_000_000, 40 * 60_000, 1);
  listing('PLAYX#LIVE001', 1, 2_000_000_000, 5 * H, 2);
  listing('PLAYX/GOLD', 0.5, 100_000_000, 3 * 86_400_000, 3);
  const bid = (auction, amount, k, at) => put(au.signAuction({ type: 'bid', auction, amountSats: amount, funding: [{ txid: 'f' + k.toString(16) + 'e'.repeat(62), vout: 0 }], networkFeeSats: 400_000 }, key(k), at), at);
  bid(a.id, 5_000_000_000, 3, now - H);        // 나(me)
  bid(a.id, 5_300_000_000, 2, now - 30 * 60_000); // 다른 사람이 위로 → 「더 높은 입찰」
  return { rows, serverTime: now };
}

async function open(page, list, extra = {}) {
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = request.url();
    if (url.startsWith('data:')) { void request.continue(); return; }
    if (!url.startsWith(origin + '/')) { void request.abort(); return; }
    const path = new URL(url).pathname;
    const file = resolve(dist, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(dist + '/') || !existsSync(file)) { void request.respond({ status: 404, body: '' }); return; }
    void request.respond({ status: 200, contentType: ({ '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.json': 'application/json' })[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
  });
  await page.evaluateOnNewDocument((listText, me, extra) => {
    localStorage.setItem('playx-raven-lang', 'ko'); window.__CALLS = [];
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__CALLS.push([command, args]);
      if (command === 'auction_list') return listText;
      if (command === 'auction_me') return { address: me };
      if (command === 'auction_hold') return { held: 0, freed: 0 };
      if (command === 'auction_chain') return { address: args.address, coins: [] };
      if (command === 'node_status') return { blocks: 1000, headers: 1000, progress: 1, peers: 3 };
      if (command === 'wallet_balance') return { confirmed: 12.5, unconfirmed: 0 };
      if (command === 'list_assets') return extra.assets;
      if (['pin_list', 'my_channels', 'create_fingerprints'].includes(command)) return [];
      if (command === 'plugin:app|version') return '0.9.66';
      if (command === 'money_status') throw 'Synthetic unavailable status';
      if (command === 'backup_survey') return { items: [], automatic: null };
      return null;
    }, transformCallback: f => f, metadata: {} };
  }, JSON.stringify(list), me, { assets: extra.assets ?? [] });
  await page.goto(origin, { waitUntil: 'networkidle0' });
  await page.addStyleTag({ content: '#onboard,#hello{display:none!important}' });
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 15000 }).catch(() => {});
}
const goTrade = page => page.evaluate(() => { const a = document.querySelector('nav a[data-page="trade"]'); a.hidden = false; a.removeAttribute('inert'); a.click(); });
/** 화면에 보이는 경매 단추 검사: 채운 단추 ≤ 1, 두 줄 단추 없음, 금지 낱말 없음. */
async function checkScreen(page, label) {
  const r = await page.evaluate(() => {
    const host = document.querySelector('#au-host'), seen = el => !!el.getClientRects().length;
    const buttons = [...host.querySelectorAll('button')].filter(seen);
    const filled = buttons.filter(b => !b.classList.contains('ghost') && !b.classList.contains('au-card') && !b.classList.contains('au-pickbtn') && !b.closest('.au-tabs') && !b.closest('.au-seg'));
    const wrapped = buttons.filter(b => !b.classList.contains('au-card') && !b.classList.contains('au-pickbtn')).filter(b => { const lh = parseFloat(getComputedStyle(b).lineHeight) || 20; const text = [...b.childNodes].map(n => n.textContent).join('').trim(); const range = document.createRange(); range.selectNodeContents(b); const lines = new Set([...range.getClientRects()].filter(x => x.width > 2).map(x => Math.round(x.top))); return text && (lines.size > 2 || b.scrollWidth > b.clientWidth + 1) && lh; }).map(b => b.textContent.trim());
    return { filled: filled.map(b => b.textContent.trim()), wrapped, text: host.innerText };
  });
  assert.ok(r.filled.length <= 1, `${label}: 채운 단추가 둘 이상 ${r.filled}`);
  assert.deepEqual(r.wrapped, [], `${label}: 글자가 꺾인 단추`);
  for (const bad of ['UTXO', '분할', '원자 교환', '반쪽']) assert.ok(!r.text.includes(bad), `${label}: 「${bad}」`);
  return r;
}

test('경매 화면', async () => {
  assert.ok(existsSync(resolve(dist, 'index.html')), '먼저 npx vite build');
  const profile = mkdtempSync(resolve(tmpdir(), 'rv-auction-profile-'));
  const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: profile });
  try {
    // ① 진행 중 경매 줄(마감 임박 순) + 추월 알림
    let page = await browser.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message + ' @ ' + String(e.stack).split('\n').slice(1, 3).join(' | ')));
    await page.setViewport({ width: 1280, height: 820 });
    await open(page, fixtureRows(), { assets: [{ name: 'PLAYX', amount: 2500, ipfs_hash: null, mine: true, root: 'PLAYX', units: 0, reissuable: true }, { name: 'PLAYX!', amount: 1, ipfs_hash: null, mine: true, root: 'PLAYX', units: 0, reissuable: null }] });
    await goTrade(page);
    await page.waitForSelector('#au-host .au-card', { timeout: 15000 });
    const names = await page.$$eval('#au-host .au-strip .au-cname', els => els.map(e => e.textContent));
    assert.deepEqual(names, ['PLAYX', 'PLAYX#LIVE001', 'PLAYX/GOLD'], '마감 임박 순');
    let r = await checkScreen(page, '장터 줄');
    assert.match(r.text, /더 높은 입찰이 들어왔어요/);
    assert.ok(!r.text.includes('경매 열기'), '줄이 있으면 「경매 열기」를 따로 두지 않는다');
    await page.screenshot({ path: resolve(out, 'desk-auction-row.png') });
    // ② 목록
    await page.click('#au-host [data-au-all]'); await page.waitForSelector('#au-host .au-tabs');
    await checkScreen(page, '목록'); await page.screenshot({ path: resolve(out, 'desk-auction-list.png') });
    // ③ 상세 → 입찰하기 → 금액 칸
    await page.click('#au-host .au-grid [data-au-open]'); await page.waitForSelector('#au-host .au-page');
    r = await checkScreen(page, '상세'); assert.ok(r.filled.includes('입찰하기'), r.filled);
    await page.click('#au-host .au-main'); await page.waitForSelector('#au-bid');
    assert.equal(await page.$eval('#au-bid', e => e.value), '56', '다음 최소 입찰(53 + 올림 5% = 3)');
    r = await checkScreen(page, '입찰 금액'); assert.deepEqual(r.filled, ['입찰 비용 확인']);
    await page.screenshot({ path: resolve(out, 'desk-auction-detail.png') });
    // 경매용 RVN 이 없으면 「RVN 모으기」(지갑 안에서만 옮김)
    await page.click('#au-host .au-main'); await page.waitForFunction(() => document.querySelector('#au-host')?.innerText.includes('경매용 RVN이 모자라요'));
    r = await checkScreen(page, 'RVN 모으기'); assert.deepEqual(r.filled, ['RVN 모으기']);
    await page.screenshot({ path: resolve(out, 'desk-auction-fund.png') });
    // ④ 올리기 — 자산 고르기(발행 권한 ! 은 목록에 없다) → 조건
    await page.click('#au-host [data-au-back]'); await page.waitForSelector('#au-host [data-au-sell]');
    await page.click('#au-host [data-au-sell]'); await page.waitForSelector('#au-host [data-au-pick]');
    assert.deepEqual(await page.$$eval('#au-host [data-au-pick]', els => els.map(e => e.dataset.auPick)), ['PLAYX']);
    await page.click('#au-host [data-au-pick]'); await page.waitForSelector('#au-qty');
    r = await checkScreen(page, '올리기'); assert.deepEqual(r.filled, ['다음']);
    await page.screenshot({ path: resolve(out, 'desk-auction-sell.png') });
    assert.ok(!(await page.evaluate(() => window.__CALLS.some(([c]) => ['auction_sign', 'auction_offer', 'auction_pay', 'auction_lot', 'auction_fund', 'auction_publish'].includes(c)))), '보기만 했는데 서명·보내기를 불렀다');
    assert.deepEqual(errors, []);
    await page.close();
    // ⑤ 0건이면 줄을 숨기고 「경매 열기」 하나만
    page = await browser.newPage(); await page.setViewport({ width: 1280, height: 720 });
    await open(page, { rows: [], serverTime: now });
    await goTrade(page);
    await page.waitForFunction(() => { const h = document.querySelector('#au-host'); return h && !h.hidden && h.querySelector('[data-au-all]'); }, { timeout: 15000 });
    r = await checkScreen(page, '0건');
    assert.equal(await page.$$eval('#au-host [data-au-all]', els => els.length), 1);
    assert.equal(await page.$('#au-host .au-card'), null);
    await page.screenshot({ path: resolve(out, 'desk-auction-empty.png') });
    await page.close();
  } finally { await browser.close(); rmSync(profile, { recursive: true, force: true }); }
});
