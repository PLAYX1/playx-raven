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
      if (command === 'wallet_balance') return { confirmed: 120, unconfirmed: 0 };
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
/** 화면에 보이는 경매 단추 검사: 채운 단추 ≤ 1, 두 줄 단추 없음, 넘침 없음, 금지 낱말 없음. */
async function checkScreen(page, label) {
  const r = await page.evaluate(() => {
    const host = document.querySelector('#au-host'), seen = el => !!el.getClientRects().length;
    const box = host.getBoundingClientRect();
    const buttons = [...host.querySelectorAll('button')].filter(seen);
    const filled = buttons.filter(b => b.classList.contains('au-main'));
    const plain = buttons.filter(b => !b.classList.contains('au-card') && !b.classList.contains('au-pickbtn'));
    const wrapped = plain.filter(b => { const lines = new Set(); const walk = document.createTreeWalker(b, NodeFilter.SHOW_TEXT); for (let n = walk.nextNode(); n; n = walk.nextNode()) { if (!n.textContent.trim()) continue; const range = document.createRange(); range.selectNodeContents(n); for (const x of range.getClientRects()) if (x.width > 2) lines.add(Math.round(x.top / 4)); } return b.textContent.trim() && (lines.size > 1 || b.scrollWidth > b.clientWidth + 1); }).map(b => b.textContent.trim());
    const over = [...host.querySelectorAll('*')].filter(seen).filter(e => !e.closest('.au-strip')).filter(e => e.getBoundingClientRect().right > box.right + 1).map(e => `${e.tagName}.${e.className}:${(e.textContent || '').trim().slice(0, 20)}`);
    return { filled: filled.map(b => b.textContent.trim()), wrapped, over: over.slice(0, 5), pageOver: document.documentElement.scrollWidth > innerWidth + 1, text: host.innerText };
  });
  assert.ok(r.filled.length <= 1, `${label}: 채운 단추가 둘 이상 ${r.filled}`);
  assert.deepEqual(r.wrapped, [], `${label}: 글자가 꺾인 단추`);
  assert.deepEqual(r.over, [], `${label}: 칸 밖으로 넘친 것`);
  assert.equal(r.pageOver, false, `${label}: 화면 가로 넘침`);
  for (const bad of ['UTXO', '분할', '원자 교환', '반쪽', '경매 주소']) assert.ok(!r.text.includes(bad), `${label}: 「${bad}」`);
  return r;
}

const ASSETS = [{ name: 'PLAYX', amount: 2500, ipfs_hash: null, mine: true, root: 'PLAYX', units: 0, reissuable: true }, { name: 'PLAYX!', amount: 1, ipfs_hash: null, mine: true, root: 'PLAYX', units: 0, reissuable: null }];
const shot = (page, name, width) => page.screenshot({ path: resolve(out, `desk-auction-v6-${name}-${width}.png`) });

test('경매 화면 v6 — 400·720·1280', async () => {
  assert.ok(existsSync(resolve(dist, 'index.html')), '먼저 npx vite build');
  const profile = mkdtempSync(resolve(tmpdir(), 'rv-auction-profile-'));
  const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: profile });
  try {
    for (const width of [400, 720, 1280]) {
      const all = width !== 720; // 720 은 상세·담기만
      let page = await browser.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message + ' @ ' + String(e.stack).split('\n').slice(1, 3).join(' | ')));
      await page.setViewport({ width, height: 860 });
      await open(page, fixtureRows(), { assets: ASSETS });
      await goTrade(page);
      await page.waitForSelector('#au-host .au-card', { timeout: 15000 });
      assert.deepEqual(await page.$$eval('#au-host .au-strip .au-cname', els => els.map(e => e.textContent)), ['PLAYX', 'PLAYX#LIVE001', 'PLAYX/GOLD'], '마감 임박 순');
      assert.deepEqual(await page.$$eval('#au-host .au-strip .au-cprice', els => els.map(e => e.textContent)), ['현재 53 RVN', '시작가 20 RVN', '시작가 1 RVN']);
      assert.deepEqual(await page.$$eval('#au-host .au-strip .au-art', els => els.map(e => e.textContent)), ['P', 'L', 'G'], '그림 글자 = # · / 뒤 첫 글자');
      assert.equal(await page.$$eval('#au-host .au-strip .au-csub', els => els.filter(e => e.textContent === '한 점').length), 1, '「한 점」은 # 자산 부제에만(배지 없음)');
      assert.equal(await page.$('#au-host .au-one'), null);
      assert.equal(await page.$eval('#au-host .au-strip li:nth-child(2) .au-cname', e => e.title), 'PLAYX#LIVE001', '말줄임 이름은 title 로 전체');
      assert.equal(await page.$eval('#au-host .au-strip li:nth-child(2) .au-cname', e => getComputedStyle(e).whiteSpace), width === 400 ? 'normal' : 'nowrap', '좁으면 두 줄 말줄임');
      // 알림 띠: 종 아이콘 가운데 = 글 첫 줄 가운데(한 줄·여러 줄 모두)
      const bandGap = await page.$eval('#au-host .au-band', band => {
        const icon = band.querySelector('svg').getBoundingClientRect(), text = band.querySelector('.au-band-text');
        const range = document.createRange(); range.selectNodeContents(text); const first = range.getClientRects()[0];
        return { gap: Math.abs((icon.top + icon.height / 2) - (first.top + first.height / 2)), lines: Math.round((text.getBoundingClientRect().height - 7) / 22) };
      });
      assert.ok(bandGap.gap <= 2, `띠 아이콘이 첫 줄 가운데에서 ${bandGap.gap}px 벗어남(${bandGap.lines}줄)`);
      if (width === 400) assert.ok(bandGap.lines >= 3, '400 은 여러 줄 띠로 시험'); else if (width === 1280) assert.equal(bandGap.lines, 1, '1280 은 한 줄 띠로 시험');
      assert.equal(await page.$$eval('#au-host .au-band.warn .au-band-text span', els => els.every(e => getComputedStyle(e).color === getComputedStyle(document.querySelector('#au-host')).color)), true, '경고 띠 본문은 본문색');
      let r = await checkScreen(page, `장터 줄 ${width}`);
      assert.match(r.text, /53 RVN을/); assert.match(r.text, /다시 입찰/);
      assert.ok(!r.text.includes('경매 열기') && !r.text.includes('경매 보러 가기'), '줄이 있으면 빈 상태 입구를 따로 두지 않는다');
      if (all) await shot(page, 'row', width);
      // 목록
      await page.click('#au-host [data-au-all]'); await page.waitForSelector('#au-host .au-tabs');
      assert.equal(await page.$eval('#page-trade > .tr-head', e => getComputedStyle(e).display), 'none', '경매 화면에서는 위 「장터」 제목을 숨긴다');
      r = await checkScreen(page, `목록 ${width}`); assert.deepEqual(r.filled, ['+ 경매 올리기']);
      if (width === 400) assert.equal(await page.$eval('#au-host .au-grid', e => getComputedStyle(e).gridTemplateColumns.split(' ').length), 2, '400: 목록 2열');
      assert.ok(await page.$eval('#au-host [data-au-reload]', e => e.getBoundingClientRect().height >= 44), '새로 읽기 누름 44px');
      assert.equal(await page.$eval('#au-host .au-icon-label', e => getComputedStyle(e).display !== 'none'), width > 720, '새로 읽기 글자는 720 넘을 때만');
      if (all) await shot(page, 'list', width);
      // 상세
      await page.click('#au-host .au-grid [data-au-open]'); await page.waitForSelector('#au-host .au-page');
      r = await checkScreen(page, `상세 ${width}`); assert.deepEqual(r.filled, ['56 RVN 입찰하기']);
      assert.ok(!r.text.includes('돈과 자산이 한 번에 맞바꿔져요. 한쪽만'), '안심 문구는 한 줄만');
      assert.match(r.text, /판매자 지갑 · /); assert.match(r.text, /(오늘|내일) (새벽|오전|오후|저녁) \d+시( \d+분)? 마감/); assert.ok(!/밤 \d+시/.test(r.text), '자정 지난 시각에 「밤」 금지');
      // 12-03: PLAYX 는 수량형 — 이용료 0, 「이용료」 말 자체가 없다(한 점 # 만 1%).
      assert.match(r.text, /입찰만으로는 돈이 나가지 않아요 · 낙찰되면 한 번에 맞바꿔요\./);
      assert.ok(!r.text.includes('이용료'), '수량형 경매 상세에 「이용료」가 보이면 안 된다');
      assert.ok(!r.text.includes('이용료 1%가 더해져요'), '단추 위 안내는 없앴다');
      assert.equal(await page.$eval('#au-host .au-other', e => getComputedStyle(e).borderRadius), await page.$eval('#au-host .au-main', e => getComputedStyle(e).borderRadius), '곡률이 주 단추와 같다');
      assert.equal(await page.$eval('#au-host .au-other', e => Math.round(e.getBoundingClientRect().height)), 48, '「다른 금액으로」 48px');
      assert.ok(await page.$eval('#au-host .au-acts', e => { const [a, b] = e.querySelectorAll('button'); return !!b && b.dataset.auX === 'bid-open' && Math.abs(a.getBoundingClientRect().top - b.getBoundingClientRect().top) < 12; }), '「다른 금액으로」는 주 단추 오른쪽에 나란히');
      await shot(page, 'detail', width);
      if (width === 400) assert.ok(await page.$eval('#au-host .au-main', e => e.getBoundingClientRect().bottom < innerHeight), '좁은 칸: 입찰 단추가 첫 화면에');
      await page.click('#au-host [data-au-x="bid-open"]'); await page.waitForSelector('#au-bid');
      assert.equal(await page.$eval('#au-bid', e => e.value), '56', '다음 최소 입찰(53 + 올림 5% = 3)');
      await page.click('#au-host [data-au-add="3"]');
      assert.equal(await page.$eval('#au-host .au-main', e => e.textContent.trim()), '59 RVN 입찰하기', '단추 금액이 입력을 따라간다');
      assert.match(await page.$eval('#au-bid-calc', e => e.textContent), /^내 입찰가로 개당 약 0\.059 RVN$/, '수량형: 개당 값만(이용료 포함 합계 없음)');
      assert.equal(await page.$eval('#au-host [data-au-x="bid-close"]', e => [e.textContent.trim(), !!e.closest('.au-chips')].join()), '닫기,false', '닫기는 칩과 떨어진 글자 링크');
      assert.ok(!(await page.$eval('#au-host', e => e.innerText)).includes('취소'), '「취소」 말 금지');
      await checkScreen(page, `입찰 금액 ${width}`);
      if (width === 1280) await shot(page, 'detail-input', width);
      await page.$eval('#au-bid', e => { e.value = '50'; e.dispatchEvent(new Event('input')); });
      assert.equal(await page.$eval('#au-host .au-main', e => e.disabled), true, '최소 입찰가 미만이면 주 단추 잠금');
      assert.equal(await page.$eval('#au-bid-help', e => e.textContent), '다음 입찰 56 RVN부터예요.');
      assert.deepEqual(await page.$$eval('#au-host .au-chips button', els => els.map(e => e.textContent.trim())), ['+3', '+10', '추천가로']);
      await page.click('#au-host [data-au-x="bid-reset"]');
      assert.equal(await page.$eval('#au-bid', e => e.value), '56');
      assert.equal(await page.$eval('#au-host .au-main', e => e.textContent.trim()), '56 RVN 입찰하기');
      // 따로 담기
      await page.click('#au-host .au-main'); await page.waitForFunction(() => document.querySelector('#au-host')?.innerText.includes('입찰에 쓸 RVN을 따로 담아 둘게요'));
      r = await checkScreen(page, `담기 ${width}`); assert.equal(r.filled.length, 1); assert.match(r.filled[0], /^약 [\d.]+ RVN 담기$/);
      assert.ok(!r.text.includes('맞바꿔져요'), '담기 화면에는 안심 문구를 두지 않는다');
      assert.match(r.text, /이번에 담을 금액/); assert.deepEqual(await page.$$eval('#au-host .au-kvnote .au-nb', els => els.map(e => e.textContent)), ['네트워크 수수료', '여유 0.2 RVN 포함']); assert.ok(!(await page.$eval('#au-host .au-kvnote', e => e.textContent)).includes('·'), '각주에 가운뎃점 없음'); assert.equal(await page.$eval("#au-host .au-sub2", e => getComputedStyle(e).fontSize), "15px"); assert.match(r.text, /내 지갑 잔액/);
      assert.match(r.text, /내 지갑 안에서만 옮겨요\. 보통 1~2분 걸리고, 끝나면 자동으로 이어져요\./);
      assert.ok(!r.text.includes('필요한 금액') && !r.text.includes('따로 담아 둔 금액'), '바깥은 세 줄만');
      assert.match(await page.$eval('#au-host .au-more', e => e.textContent), /필요한 금액약 56\.01 RVN입찰가56 RVN예상 네트워크 수수료[\d.]+ RVN모자란 금액.*여유0\.2 RVN/, '필요·모자란·여유는 내역 안 · 수량형은 이용료 줄 없음');
      assert.ok(await page.$eval('#au-host .au-plan', e => e.getBoundingClientRect().right <= e.parentElement.getBoundingClientRect().right), '안내가 칸 안에');
      await shot(page, 'fund', width);
      if (all) {
        // 올리기
        await page.click('#au-host [data-au-back]'); await page.waitForSelector('#au-host [data-au-sell]');
        await page.click('#au-host [data-au-sell]'); await page.waitForSelector('#au-qty');
        assert.equal(await page.$('#au-host [data-au-pick]'), null, '올릴 자산이 하나면 고르기를 건너뛴다');
        assert.equal(await page.$eval('#au-host .au-step', e => e.textContent), '1 / 2 단계');
        assert.equal(await page.$eval('#au-host [data-au-s="next"]', e => e.disabled), true, '시작가가 비면 잠금');
        assert.equal(await page.$eval('#au-host [data-au-s="all"]', e => e.disabled), true, '이미 전부면 「전부」 잠금');
        assert.match(await page.$eval('#au-price-help', e => e.textContent), /시작가를 정하면/);
        r = await checkScreen(page, `올리기 ${width}`); assert.deepEqual(r.filled, ['내용 확인하기']);
        await page.type('#au-price', '0.5');
        assert.equal(await page.$eval('#au-host [data-au-s="next"]', e => e.disabled), true, '1 RVN 미만이면 잠금');
        assert.match(await page.$eval('#au-price-help', e => e.textContent), /1 RVN 이상/);
        await page.$eval('#au-price', e => { e.value = ''; e.dispatchEvent(new Event('input')); }); await page.type('#au-price', '50');
        assert.equal(await page.$eval('#au-host [data-au-s="next"]', e => e.disabled), false);
        await page.$eval('#au-qty', e => { e.value = '100'; e.dispatchEvent(new Event('input')); });
        assert.equal(await page.$eval('#au-host [data-au-s="all"]', e => e.disabled), false);
        assert.equal(await page.$eval('#au-host [data-au-s="all"]', e => Math.round(e.getBoundingClientRect().height)), 44, '「전부」 44px');
        assert.deepEqual(await page.$$eval('#au-host .au-field, #au-host .au-inrow', els => [...new Set(els.map(e => Math.round(e.getBoundingClientRect().left)))]).then(x => x.length), 1, '입력 칸 왼쪽 끝선이 하나');
        await page.$eval('#au-qty', e => { e.value = '9999'; e.dispatchEvent(new Event('input')); });
        assert.equal(await page.$eval('#au-host [data-au-s="next"]', e => e.disabled), true, '가진 수량보다 많으면 잠금');
        assert.equal(await page.$eval('#au-qty-help', e => e.hidden ? '' : e.textContent), '가진 수량보다 많아요.');
        await page.$eval('#au-qty', e => { e.value = '2500'; e.dispatchEvent(new Event('input')); });
        assert.equal(await page.$eval('#au-qty-help', e => e.hidden), true);
        assert.equal(await page.$eval('#au-qty', e => getComputedStyle(e).paddingRight), '12px', '접미 없는 칸은 오른쪽 패딩 기본');
        assert.deepEqual(await page.$$eval('#au-host .au-seg button', els => els.map(e => Math.round(e.getBoundingClientRect().height))), [44, 44, 44], '기간 칩 44px');
        assert.equal(await page.$eval('#au-host [data-au-s="next"]', e => e.disabled), false, '시작가 50 이면 열림'); await page.evaluate(() => new Promise(r => setTimeout(r, 500))); // 잠금→열림 색 전환이 끝난 뒤 찍는다
        await shot(page, 'sell', width);
      }
      assert.ok(!(await page.evaluate(() => window.__CALLS.some(([c]) => ['auction_sign', 'auction_offer', 'auction_pay', 'auction_lot', 'auction_fund', 'auction_publish'].includes(c)))), '보기만 했는데 서명·보내기를 불렀다');
      assert.deepEqual(errors, []);
      await page.close();
      // 12-03: 한 점(#) 경매는 그대로 이용료 1% — 상세 안내·입찰 계산에 1% 가 보인다.
      page = await browser.newPage(); await page.setViewport({ width, height: 860 });
      await open(page, fixtureRows(), { assets: ASSETS });
      await goTrade(page);
      await page.waitForSelector('#au-host .au-card', { timeout: 15000 });
      await page.click('#au-host [data-au-all]'); await page.waitForSelector('#au-host .au-grid [data-au-open]');
      await page.$$eval('#au-host .au-grid [data-au-open]', els => els.find(e => e.textContent.includes('PLAYX#LIVE001')).click());
      await page.waitForSelector('#au-host .au-page');
      r = await checkScreen(page, `한 점 상세 ${width}`);
      assert.match(r.text, /입찰만으로는 돈이 나가지 않아요 · 낙찰되면 이용료 1%를 더해 한 번에 맞바꿔요\./, '한 점은 1% 안내');
      await page.click('#au-host [data-au-x="bid-open"]'); await page.waitForSelector('#au-bid');
      assert.match(await page.$eval('#au-bid-calc', e => e.textContent), /^낙찰 시 이용료 포함 약 20\.2 RVN$/, '한 점: 시작가 20 + 1%');
      if (width === 1280) await shot(page, 'detail-unique', width);
      await page.close();
      if (!all) continue;
      // 빈 상태 — 머리의 경매 입구
      page = await browser.newPage(); await page.setViewport({ width, height: 760 });
      await open(page, { rows: [], serverTime: now });
      await goTrade(page);
      await page.waitForSelector('#au-entry', { visible: true });
      assert.equal(await page.$('#au-host .au-empty, #au-host .au-card'), null);
      assert.match(await page.$eval('#au-entry', b => b.textContent), /경매 ›/);
      await shot(page, 'empty', width);
      await page.click('#au-entry');
      await page.waitForSelector('#au-host [data-au-tab="mine"][aria-selected="true"]', { visible: true });
      r = await checkScreen(page, `내 경매 ${width}`);
      assert.deepEqual(r.filled, ['+ 경매 올리기']);
      await page.click('#au-host [data-au-back]');
      await page.waitForSelector('#au-entry', { visible: true });
      await page.close();
      // Local work must stay accessible even with no live listings or server tasks.
      if (width === 400) for (const key of ['pending', 'done', 'lots']) {
        page = await browser.newPage(); await page.setViewport({ width, height: 760 });
        await open(page, { rows: [], serverTime: now });
        await page.evaluate(k => localStorage.setItem(`rv.auction.${k}.v1`,
          JSON.stringify([k === 'pending' ? '{}' : { txid: 'a'.repeat(64), kind: 'list', vout: 0 }])), key);
        await goTrade(page);
        await page.waitForSelector('#au-host [data-au-all="mine"]', { visible: true, timeout: 5000 });
        assert.ok(await page.$eval('#au-entry', e => e.hidden), key);
        await page.evaluate(k => localStorage.removeItem(`rv.auction.${k}.v1`), key);
        await page.close();
      }
      // 목록 읽기 실패 — 「다시 읽기」
      page = await browser.newPage(); await page.setViewport({ width, height: 760 });
      await open(page, 'broken');
      await goTrade(page);
      await page.waitForFunction(() => { const h = document.querySelector('#au-host'); return h && !h.hidden && h.querySelector('.au-empty'); }, { timeout: 15000 });
      r = await checkScreen(page, `읽기 실패 ${width}`); assert.deepEqual(r.filled, ['다시 읽기']); assert.match(r.text, /경매 목록을 읽지 못했어요\. 「다시 읽기」를 눌러 주세요\./);
      assert.equal(await page.$eval('#au-host .au-empty', e => `${e.classList.contains('warn')}/${e.getAttribute('role')}/${!!e.querySelector(':scope > svg')}`), 'true/alert/true');
      assert.ok(await page.$eval('#au-host .au-empty > svg', e => e.innerHTML.includes('M12 3.5L21.5 20h-19z')), '오류 카드는 경고(!) 아이콘');
      assert.equal(await page.$eval('#au-host .au-empty .au-nb', e => [e.textContent, e.getClientRects().length].join()), '「다시 읽기」,1', '「다시 읽기」는 한 줄로');
      assert.ok(!r.text.includes('<') && !r.text.includes('class='), '태그가 글자로 새지 않는다');
      await shot(page, 'empty-error', width);
      await page.close();
    }
  } finally { await browser.close(); rmSync(profile, { recursive: true, force: true }); }
});
