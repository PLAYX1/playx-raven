// 12-02 출시판 ① 「거래 한 바퀴」 — 진짜 화면(dist)을 띄우고 러스트 명령만 가짜로 바꿔 본다. 지갑·노드·네트워크·서명·송금 없음.
//   npx vite build && node --test scripts/bundle1-browser.test.mjs
//   B1_SHOTS=<폴더> 로 캡처를 남긴다(기본 artifacts/desktop-bundle1). 파일 이름 b1-<화면>-<폭>.png · 폭 400 / 720 / 1280.
// 확인(화면마다): 채운 단추 ≤ 1 · 단추 글자 두 줄 없음 · 화면 글에 UTXO·원자 교환·반쪽 없음.
//   레일 5칸(대화·장터·내 지갑·내 가게·라비) + 더 보기 · 내 지갑 탭 · 장터 「열린 장터」 입구 · 열린 장터 화면 · 결제 확인 시트(받을 것·낼 RVN·1%·받는 곳·되돌릴 수 없음)
//   · 서명 확인 · 되팔기 시트(넷) · 손님 쪽지(안 읽음 수) · 한국어 복구 단어 경고 · 보기만 했는데 서명·보내기 명령을 부르지 않았나.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..'), dist = resolve(root, 'dist');
const out = process.env.B1_SHOTS || resolve(root, 'artifacts/desktop-bundle1'); mkdirSync(out, { recursive: true });
const origin = 'http://rv-bundle1-fixture.test';
const WIDTHS = [400, 720, 1280];
const SELLER = 'RXissueAssetXXXXXXXXXXXXXXXXXaqk3';
const SEND_CMDS = ['market_purchase_send', 'arcade_pay', 'auction_pay', 'auction_sign', 'send_rvn', 'send_asset', 'shop_dm_send', 'swap_take', 'swap_make'];

// 시트 모듈(pay-confirm · seed-leak)을 따로 묶어 진짜 앱 위에 올린다 — 앱 안의 같은 코드가 그리는 창을 그대로 본다.
const rawTxt = { name: 'raw-txt', setup(b) {
  b.onResolve({ filter: /\.txt\?raw$/ }, a => ({ path: resolve(a.resolveDir, a.path.slice(0, -4)), namespace: 'raw-txt' }));
  b.onLoad({ filter: /.*/, namespace: 'raw-txt' }, a => ({ contents: readFileSync(a.path, 'utf8'), loader: 'text' }));
} };
// 앱 안의 번역기(i18n.ts)를 두 벌 띄우지 않도록 시험 묶음에서는 한국어 그대로 돌려주는 얇은 대역으로 바꾼다(화면 글은 한국어 원문 = 열쇠).
const i18nShim = { name: 'i18n-shim', setup(b) {
  b.onResolve({ filter: /^\.\/i18n$/ }, () => ({ path: 'i18n-shim', namespace: 'shim' }));
  b.onLoad({ filter: /.*/, namespace: 'shim' }, () => ({ contents: `export const lang = 'ko'; export const t = (s) => s; export const tf = (s, ...a) => s.replace(/\\{(\\d+)\\}/g, (_, i) => String(a[i]));`, loader: 'js' }));
} };
const sheets = await build({ stdin: { contents: `import { confirmPayment } from './src/pay-confirm'; import { confirmSeedLeak } from './src/seed-leak'; window.__b1 = { confirmPayment, confirmSeedLeak };`, resolveDir: root, loader: 'ts' },
  bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', loader: { '.css': 'empty' }, plugins: [rawTxt, i18nShim] });
const sheetJs = sheets.outputFiles[0].text;
const sheetCss = ['src/pay-confirm.css', 'src/seed-leak.css'].map(f => readFileSync(resolve(root, f), 'utf8')).join('\n');
const KO_WORDS = readFileSync(resolve(root, 'src/bip39-korean.txt'), 'utf8').trim().split('\n');

async function open(page, width) {
  await page.setViewport({ width, height: width === 400 ? 860 : 820 });
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = request.url();
    if (url.startsWith('data:')) { void request.continue(); return; }
    if (!url.startsWith(origin + '/')) { void request.abort(); return; }
    const path = new URL(url).pathname;
    const file = resolve(dist, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(dist + '/') || !existsSync(file)) { void request.respond({ status: 404, body: '' }); return; }
    void request.respond({ status: 200, contentType: ({ '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.json': 'application/json', '.png': 'image/png' })[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
  });
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('playx-raven-lang', 'ko'); localStorage.setItem('rv-seller-mode', '1'); window.__CALLS = [];
    const now = Math.floor(Date.now() / 1000), cust = 'c'.repeat(64);
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__CALLS.push([command, args]);
      switch (command) {
        case 'node_status': return { blocks: 1000, headers: 1000, progress: 1, peers: 3 };
        case 'wallet_balance': return { confirmed: 12.5, unconfirmed: 0 };
        case 'list_assets': return [{ name: 'PLAYX', amount: 2500, ipfs_hash: null, mine: true, root: 'PLAYX', units: 0, reissuable: true }, { name: 'CAFE#TICKET01', amount: 1, ipfs_hash: null, mine: false, root: 'CAFE', units: 0, reissuable: null }];
        case 'verify_message': return { valid: args.signature === 'H-good-signature' };
        case 'shop_dm_threads': return { shop: 'a'.repeat(64), fingerprint: 'npub1shop…abc123', reached: true, threads: [
          { key: cust, with: cust, with_fp: 'npub1cust…9f2e1a', count: 3, unread: 2, last: { id: 'm3', from: cust, to: 'a'.repeat(64), at: now - 120, text: '내일 오전에 소금빵 남아 있을까요?' } },
          { key: 'd'.repeat(64), with: 'd'.repeat(64), with_fp: 'npub1dddd…77aa01', count: 1, unread: 0, last: { id: 'm1', from: 'a'.repeat(64), to: 'd'.repeat(64), at: now - 7200, text: '네, 5시까지 열어요.' } }] };
        case 'shop_dm_read': return { shop: 'a'.repeat(64), with_fp: 'npub1cust…9f2e1a', can_reply: true, reached: true, messages: [
          { id: 'm2', from: cust, to: 'a'.repeat(64), at: now - 300, text: '안녕하세요, 단골이에요.' }, { id: 'm3', from: cust, to: 'a'.repeat(64), at: now - 120, text: '내일 오전에 소금빵 남아 있을까요?' }] };
        case 'shop_room_get': return { shop: 'a'.repeat(64), npub: 'npub1shop', fingerprint: 'npub1shop…abc123', room: null, notices: [], recent: 0, per_day: 5, reached: true };
        case 'shop_load': return { name: '무송 베이커리' };
        case 'market_list_assets': return [];
        case 'market_chain_tip': return { height: 1000 };
        case 'market_http_get': return { ok: false, status: 404, text: '' };
        case 'plugin:app|version': return '0.9.66';
        case 'backup_survey': return { items: [], automatic: null };
        case 'money_status': case 'pos_day': throw 'Synthetic unavailable status';
        case 'pin_list': case 'my_channels': case 'create_fingerprints': case 'market_browse': case 'market_my_listings': return [];
        default: return null;
      }
    }, transformCallback: f => f, metadata: {} };
  });
  await page.goto(origin, { waitUntil: 'networkidle0' });
  await page.addStyleTag({ content: '#onboard,#hello{display:none!important}' + sheetCss });
  await page.addScriptTag({ content: sheetJs });
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 15000 }).catch(() => {});
}
const go = (page, id) => page.evaluate(id => { const a = document.querySelector(`nav a[data-page="${id}"]`); if (a) { a.hidden = false; a.removeAttribute('inert'); a.click(); } }, id);

/** scope 안 보이는 단추: 채운 단추 ≤ 1(왼쪽 레일 칸은 화면 이동이라 세지 않는다) · 두 줄 없음 · 금지 낱말 없음. 탭·고르기 줄은 채운 단추로 세지 않는다. */
async function checkScreen(page, scope, label) {
  const r = await page.evaluate(scope => {
    const host = document.querySelector(scope), seen = el => !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
    if (!host) return { missing: true };
    const buttons = [...host.querySelectorAll('button')].filter(seen);
    const filled = buttons.filter(b => !b.closest('nav') && !b.hasAttribute('aria-pressed') && b.getAttribute('role') !== 'tab' && !b.closest('[role="tablist"], [role="group"]') && !b.classList.contains('ghost') && !b.classList.contains('tab') && !b.classList.contains('link') && !b.classList.contains('card') && !b.closest('.tabs, .mk-tabs, .st-threads, .st-inbox-grid ul, .v2-kinds, .rv-room-ravi') && !b.classList.contains('v2-link') && !b.classList.contains('v2-bell'));
    // 레일은 그림 위 이름(세로) — 칸이 아니라 이름 글자 하나하나가 한 줄인지 본다.
    const lineCount = el => { const range = document.createRange(); range.selectNodeContents(el); return new Set([...range.getClientRects()].filter(x => x.width > 2).map(x => Math.round(x.top))).size; };
    if (scope === 'nav') return { filled: [], text: host.innerText, wrapped: [...host.querySelectorAll(':scope > a[data-page] > span:not(.ordbadge), #navmore-t, .rv-header-ravi-name')].filter(seen).filter(el => el.textContent.trim() && lineCount(el) > 1).map(el => el.textContent.trim()) };
    const wrapped = buttons.filter(b => !b.classList.contains('card') && !b.classList.contains('rs-choice') && !b.closest('.st-threads')).filter(b => {
      const text = [...b.childNodes].map(n => n.textContent).join('').trim(); if (!text) return false;
      const range = document.createRange(); range.selectNodeContents(b);
      const lines = new Set([...range.getClientRects()].filter(x => x.width > 2).map(x => Math.round(x.top)));
      return lines.size > 2 || b.scrollWidth > b.clientWidth + 1;
    }).map(b => b.textContent.trim());
    return { filled: filled.map(b => b.textContent.trim()), wrapped, text: host.innerText.replace(/\u00a0|\u202f/g, ' ') };
  }, scope);
  assert.ok(!r.missing, `${label}: ${scope} 없음`);
  assert.ok(r.filled.length <= 1, `${label}: 채운 단추가 둘 이상 ${JSON.stringify(r.filled)}`);
  assert.deepEqual(r.wrapped, [], `${label}: 글자가 꺾인 단추`);
  for (const bad of ['UTXO', '원자 교환', '원자교환', '반쪽']) assert.ok(!r.text.includes(bad), `${label}: 「${bad}」`);
  return r;
}
const shot = (page, name, width) => page.screenshot({ path: resolve(out, `b1-${name}-${width}.png`) });

test('출시판 ① 거래 한 바퀴 — 세 폭', async () => {
  assert.ok(existsSync(resolve(dist, 'index.html')), '먼저 npx vite build');
  const profile = mkdtempSync(resolve(tmpdir(), 'rv-b1-profile-'));
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: profile });
  try {
    for (const width of WIDTHS) {
      const page = await browser.newPage(); const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await open(page, width);

      // ① 레일: 5칸 + 더 보기, 「지갑」 한 번, 노드·설정은 접힌 안
      const rail = await page.evaluate(() => {
        const nav = document.querySelector('nav'), seen = el => !!el.getClientRects().length;
        const items = [...nav.querySelectorAll(':scope > a[data-page], :scope > #rv-header-ravi, :scope > #navmore-btn')].filter(seen)
          .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
          .map(el => el.id === 'navmore-btn' ? 'more' : el.id === 'rv-header-ravi' ? 'ravi' : el.dataset.page);
        const labels = [...nav.querySelectorAll(':scope > a[data-page]')].filter(seen).map(a => a.querySelector('span:not(.ordbadge)')?.textContent.trim());
        return { items, labels };
      });
      assert.deepEqual(rail.items.slice(0, 5), ['talk', 'trade', 'home', 'shop', 'ravi'], `${width}: 레일 순서 ${rail.items}`);
      assert.ok(!rail.items.includes('settings') && !rail.items.includes('parts'), `${width}: 노드·설정은 더 보기 안 ${rail.items}`);
      assert.ok(rail.items.includes('more'), `${width}: 더 보기 단추`);
      assert.equal(rail.labels.filter(l => l === '지갑').length, 0, `${width}: 「지갑」 두 번 → 「내 지갑」 하나`);
      await checkScreen(page, 'nav', '레일');
      await checkScreen(page, '#page-home .rv-wtabs', '내 지갑 탭');
      await shot(page, 'rail', width);
      await page.click('#navmore-btn');
      assert.ok(await page.$eval('nav a[data-page="settings"]', a => !!a.getClientRects().length), `${width}: 더 보기를 누르면 설정이 보인다`);
      await page.click('#navmore-btn');

      // ② 장터 — 「열린 장터」 정식 입구 → 열린 장터 화면
      await go(page, 'trade'); await page.waitForSelector('#om-open', { visible: true });
      await checkScreen(page, '#page-trade', '장터'); await shot(page, 'trade', width);
      await page.click('#om-open'); await page.waitForSelector('#page-market.on');
      const m = await checkScreen(page, '#page-market', '열린 장터');
      assert.ok(!m.text.includes('(시험)'), '열린 장터는 「시험」이 아니다');
      await shot(page, 'market', width);

      // ③ 결제 확인 시트 — 받을 것 · 낼 RVN · 1% · 받는 곳 · 되돌릴 수 없음 · 채운 단추 하나 · 기본은 그만두기
      const answer = page.evaluate(seller => window.__b1.confirmPayment({ receive: 'CAFE#TICKET01', priceAtoms: '1000000000', feeAtoms: '10000000', feeIncluded: true, payTo: seller, networkFeeAtoms: '226000' }), SELLER);
      await page.waitForSelector('.pc-wrap .pc-box');
      const pay = await checkScreen(page, '.pc-wrap', '결제 확인');
      assert.deepEqual(pay.filled, ['보내기']);
      for (const want of ['받을 것', 'CAFE#TICKET01', '낼 RVN', '10 RVN', '1% 이용료', '0.1 RVN', '값 안에 들어 있어요', '공개 장부 수수료', '0.00226 RVN', '받는 곳', SELLER, '보낸 RVN은 누구도 되돌릴 수 없어요.']) assert.ok(pay.text.includes(want), `${width}: 결제 확인에 「${want}」`);
      assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-pc-stop')), true, '처음 초점은 그만두기');
      await shot(page, 'pay', width);
      await page.keyboard.press('Escape');
      assert.equal(await answer, false, 'Esc = 보내지 않는다');
      // 경매(이용료를 값에 더해 냄)
      const auction = page.evaluate(seller => window.__b1.confirmPayment({ receive: 'PLAYX × 1000', priceAtoms: 5_000_000_000, feeAtoms: 50_000_000, feeIncluded: false, payTo: seller, networkFeeAtoms: 400_000, ok: '결제하기' }), SELLER);
      await page.waitForSelector('.pc-wrap [data-pc-go]');
      const au = await checkScreen(page, '.pc-wrap', '경매 결제');
      assert.ok(au.text.includes('50.5 RVN') && au.text.includes('값에 더해 내요'), `${width}: 경매는 낙찰가 + 1%`);
      await page.click('.pc-wrap [data-pc-go]');
      assert.equal(await auction, true);
      // 받는 곳이 주소 모양이 아니면 창 없이 거절
      assert.equal(await page.evaluate(() => window.__b1.confirmPayment({ receive: 'x', priceAtoms: 1, feeAtoms: 0, feeIncluded: true, payTo: 'not-an-address' })), false);

      // ④ 서명 확인(지갑 화면 「주소 확인」 칸)
      await go(page, 'wallet'); await page.waitForSelector('#whose-verify', { visible: true });
      await checkScreen(page, '#page-wallet .rv-wtabs', '내 지갑 탭(영수증)');
      await page.click('#whose-verify'); await page.waitForSelector('#pv-addr');
      await page.type('#pv-addr', SELLER); await page.type('#pv-msg', '이 가게 주인 맞나요?'); await page.type('#pv-sig', 'H-good-signature');
      await page.click('[data-pv-go]'); await page.waitForFunction(() => document.querySelector('#pv-out')?.classList.contains('good'));
      const v = await checkScreen(page, '.pc-wrap', '서명 확인'); assert.deepEqual(v.filled, ['확인하기']);
      await shot(page, 'verify', width);
      await page.click('[data-pv-close]');

      // ⑤ 되팔기 시트 — 자산 상세 「팔기 · 보내기」 → 넷
      await go(page, 'assets'); await page.waitForSelector('tr[data-row="PLAYX"]');
      await page.evaluate(() => document.querySelector('tr[data-row="PLAYX"] td')?.click());
      await page.waitForSelector('#p-resell', { visible: true });
      await page.click('#p-resell'); await page.waitForSelector('.rs-box');
      const rs = await checkScreen(page, '.pc-wrap', '되팔기');
      assert.deepEqual(await page.$$eval('[data-rs]', els => els.map(e => e.dataset.rs)), ['swap', 'auction', 'shop', 'send']);
      assert.deepEqual(rs.filled, [], '고르는 시트에는 채운 단추가 없다');
      await shot(page, 'resell', width);
      await page.click('[data-rs="swap"]');
      await page.waitForFunction(() => document.querySelector('#swapbox')?.open && document.querySelector('#sw-asset')?.value === 'PLAYX');

      // ⑥ 내 가게 — 「손님 쪽지」 탭 안 읽음 수(탭을 열기 전에도) → 쪽지 칸
      await go(page, 'shop');
      await page.waitForFunction(() => { const b = document.querySelector('#st-tab-n'); return b && !b.hidden && b.textContent === '2'; }, { timeout: 15000 });
      await page.click('[data-shoptab="talk"]'); await page.waitForSelector('#st-threads [data-key]');
      assert.match(await page.$eval('#st-inbox h3', e => e.textContent), /손님 쪽지\s*2/);
      await checkScreen(page, '#st-inbox', '손님 쪽지');
      await page.click('#st-threads [data-key]'); await page.waitForFunction(() => document.querySelector('#st-chat')?.innerText.includes('소금빵'));
      await checkScreen(page, '#st-inbox', '손님 쪽지 대화');
      await page.evaluate(() => document.querySelector('#st-inbox').scrollIntoView());
      await shot(page, 'shop', width);
      assert.ok(await page.$eval('.rv-shop-seller', e => !e.hidden && e.firstElementChild.textContent.trim() === '판매 대금 받기'), '판매자 줄 첫 칸 = 판매 대금 받기');

      // ⑦ 한국어 복구 단어 경고 — 보내기 전 막는다(기본 = 보내지 않기)
      const leak = page.evaluate(words => window.__b1.confirmSeedLeak(words), KO_WORDS.slice(200, 212).map((w, i) => `${i + 1}. ${w}`).join('\n'));
      await page.waitForSelector('.seedleak-box');
      await checkScreen(page, '.seedleak-wrap', '복구 단어 경고');
      await shot(page, 'seed', width);
      await page.keyboard.press('Enter');
      assert.equal(await leak, false, 'Enter(처음 초점) = 보내지 않기');

      const sent = await page.evaluate(cmds => window.__CALLS.map(([c]) => c).filter(c => cmds.includes(c)), SEND_CMDS);
      assert.deepEqual(sent, [], `${width}: 보기만 했는데 서명·보내기 명령 ${sent}`);
      assert.deepEqual(errors, [], `${width}: 화면 오류`);
      await page.close();
    }
  } catch (e) { console.log('실패:', e.message); throw e; } finally { await browser.close(); rmSync(profile, { recursive: true, force: true }); }
});
