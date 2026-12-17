// 12-02 출시판 ① 「거래 한 바퀴」 — 진짜 화면(dist)을 띄우고 러스트 명령만 가짜로 바꿔 본다. 지갑·노드·네트워크·서명·송금 없음.
//   npx vite build && node --test scripts/bundle1-browser.test.mjs
//   B1_SHOTS=<폴더> 로 캡처를 남긴다(기본 artifacts/desktop-bundle1). 파일 이름 b1v4-<화면>-<폭>.png · 폭 400 / 720 / 1280.
// 확인(화면마다): 채운 단추 ≤ 1 · 단추 글자 두 줄 없음 · 화면 글에 UTXO·원자 교환·반쪽 없음.
//   레일 5칸(대화·장터·내 지갑·내 가게·라비) + 더 보기 · 내 지갑 탭 · 장터 「열린 장터」 입구 · 열린 장터 화면 · 결제 확인 시트(받을 것·낼 RVN·1%·받는 곳·되돌릴 수 없음)
//   · 서명 확인 · 되팔기 시트(넷) · 손님 쪽지(안 읽음 수) · 한국어 복구 단어 경고 · 보기만 했는데 서명·보내기 명령을 부르지 않았나.
// 12-02 v2(페이블 7.6·네온 6.8 채점 반영): 지갑 잠금 카드에 원문 오류 없음 · 손님 이름 「손님 9f2e」(npub·지문·간판 열쇠·끌어오기·릴레이 없음)
//   · 결제 시트 「판매자에게 가는 몫」·「모두 약 …」·「10 RVN 보내기」·가게 이름이 주소 위 · 되팔기 선택지마다 이용료 한 줄
//   · 열린 장터 중립 안내·「기타」·IPFS·CID·블록·RVLT 없음 · 장터 첫 화면 › · 레일 라비 칸 크기 같음·더 보기 맨 아래·판 번호는 더 보기 안
//   · 서명 확인 띠(아이콘 15px)·「다른 서명 확인」·Tab 창 안에서만 · 복구 단어 「묻지 않아요」·「그래도 보내기」 위험 색.
// 12-02 v3(페이블 9.1·네온 8.3): 레일 켜진 칸 하나 · 입력칸 글꼴·1px 테두리 · 본문 keep-all · 내 가게 위 44px·빈 「손님을 받으시려면」 없음·읽으면 배지 사라짐
//   · 결제 시트 「값」 한 줄 + 이용료 나눔 작은 글·「모두 보낼 금액 · 약 …」 = 단추 금액·「1개」 · 되팔기 제목·›·중립색
//   · 열린 장터 빈 카드 + 채운 「+ 상품 올리기」·뒤로 링크 24px·칩 화살표 · 「새로 읽기」 아이콘 단추 · 서명 칸 붙여넣기 둘·주소 안 잘림
//   · 손님 쪽지 빈 칸이면 답장 단추 꺼짐·내 답장 오른쪽 · 복구 단어 경고 아이콘·「잃을 수 있어요」 빨강 굵게.
// 12-02 v4(페이블 9.6·네온 9.2): 열린 장터에서도 레일 「장터」 켜짐 · 칩 hover 가 채운 단추처럼 안 보임 · 손님 목록 줄이 대화의 마지막 글(내 답장)로 맞춰짐(글자 수로 안 자름)
//   · 좁은 레일 화살표 없음 · 결제 칩·기록 44px · 해요체 · 지갑 탭 밑줄 직각 · 장터 입구 ›/↗ 실제로 보임 · 빈 상태 카드 · 뒤로 링크 24px
//   · 받을 것 한 줄 · 값 설명 한 줄 · 합계 2열 · 되팔기 이용료 줄 같은 색 · 복구 단어 400 세로 풀폭 · 서명 확인 붙여넣기 셋.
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
const SEND_CMDS = ['market_purchase_send', 'arcade_pay', 'arcade_item_pay', 'auction_pay', 'auction_sign', 'send_rvn', 'send_asset', 'shop_dm_send', 'swap_take', 'swap_make'];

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
          { id: 'm2', from: cust, to: 'a'.repeat(64), at: now - 300, text: '안녕하세요, 단골이에요.' }, { id: 'm3', from: cust, to: 'a'.repeat(64), at: now - 120, text: '내일 오전에 소금빵 남아 있을까요?' },
          { id: 'm4', from: 'a'.repeat(64), to: cust, at: now - 60, text: '네, 아침 9시에 나와요. 두 개 남겨 둘게요.' }] };
        case 'shop_room_get': return { shop: 'a'.repeat(64), npub: 'npub1shop', fingerprint: 'npub1shop…abc123', room: null, notices: [], recent: 0, per_day: 5, reached: true };
        case 'shop_load': return { name: '무송 베이커리' };
        case 'market_list_assets': return [];
        case 'market_chain_tip': return { height: 1000 };
        case 'market_http_get': return { ok: false, status: 404, text: '' };
        case 'plugin:app|version': return '0.9.66';
        case 'rvn_rate': return { rate: 32 };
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
    return { filled: filled.map(b => b.textContent.replace(/\u00a0|\u202f/g, ' ').trim()), wrapped, text: host.innerText.replace(/\u00a0|\u202f/g, ' ') };
  }, scope);
  assert.ok(!r.missing, `${label}: ${scope} 없음`);
  assert.ok(r.filled.length <= 1, `${label}: 채운 단추가 둘 이상 ${JSON.stringify(r.filled)}`);
  assert.deepEqual(r.wrapped, [], `${label}: 글자가 꺾인 단추`);
  for (const bad of ['UTXO', '원자 교환', '원자교환', '반쪽']) assert.ok(!r.text.includes(bad), `${label}: 「${bad}」`);
  return r;
}
// 캡처 전 마우스를 화면 위 빈 곳으로 — 마지막으로 누른 칸에 hover 가 남아 「선택된 것처럼」 찍히지 않게.
const shot = async (page, name, width) => { await page.mouse.move(width - 2, 2); await page.screenshot({ path: resolve(out, `b1v4-${name}-${width}.png`) }); };
const BANNED_SHOP = ['npub', '지문', '간판 열쇠', '끌어오기', '릴레이'];
const BANNED_MARKET = ['IPFS', 'CID', '블록', 'RVLT', '기본 목록을 쓰고 있어요', '그 밖의 디지털 상품'];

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
      assert.deepEqual(rail.items.slice(0, 5), ['talk', 'ravi', 'home', 'trade', 'shop'], `${width}: 레일 순서 ${rail.items}`);
      assert.ok(!rail.items.includes('settings') && !rail.items.includes('parts'), `${width}: 노드·설정은 더 보기 안 ${rail.items}`);
      assert.ok(rail.items.includes('more'), `${width}: 더 보기 단추`);
      assert.equal(rail.labels.filter(l => l === '지갑').length, 0, `${width}: 「지갑」 두 번 → 「내 지갑」 하나`);
      await checkScreen(page, 'nav', '레일');
      const railGeo = await page.evaluate(() => {
        const nav = document.querySelector('nav'), r = el => el.getBoundingClientRect();
        const shop = nav.querySelector(':scope > a[data-page="shop"]'), ravi = nav.querySelector('#rv-header-ravi'), more = nav.querySelector('#navmore-btn');
        const kids = [...nav.children].filter(el => el.getClientRects().length && getComputedStyle(el).display !== 'none');
        const last = kids.sort((a, b) => r(b).bottom - r(a).bottom)[0];
        const ver = document.querySelector('#appver');
        return { shopH: r(shop).height, raviH: r(ravi).height, shopW: r(shop).width, raviW: r(ravi).width, vertical: r(nav).height > r(nav).width,
          moreBottom: r(more).bottom, navBottom: r(nav).bottom, moreIsLast: last === more || more.contains(last) || last.contains(more),
          moreLabel: more.innerText.replace(/\s+/g, ''), verSeen: !!ver && !!ver.getClientRects().length && getComputedStyle(ver).visibility !== 'hidden' };
      });
      assert.ok(Math.abs(railGeo.shopH - railGeo.raviH) <= 4 && Math.abs(railGeo.shopW - railGeo.raviW) <= 4, `${width}: 라비 칸 크기가 다른 칸과 같다 ${JSON.stringify(railGeo)}`);
      if (railGeo.vertical) assert.ok(railGeo.navBottom - railGeo.moreBottom < 40, `${width}: 더 보기가 레일 맨 아래 ${JSON.stringify(railGeo)}`);
      assert.ok(railGeo.moreLabel.includes('더보기'), `${width}: 더 보기 글자 보임 ${railGeo.moreLabel}`);
      assert.equal(railGeo.verSeen, false, `${width}: 판 번호는 더 보기 안`);
      assert.ok(width >= 1200 || (await page.$eval('#navmore-t', e => getComputedStyle(e, '::after').content)) === 'none', `${width}: 좁은 레일 더 보기에 점 같은 화살표 없음`);
      assert.ok(await page.$$eval('.rv-wtabs > .tab', els => els.every(e => getComputedStyle(e).borderTopLeftRadius === '0px')), `${width}: 내 지갑 탭 밑줄 직각`);
      assert.equal(await page.$eval('nav .navfoot', e => getComputedStyle(e).borderTopWidth), '0px', `${width}: 레일 아래 끝선 없음`);
      assert.equal(await page.$eval('main', e => getComputedStyle(e).wordBreak), 'keep-all', `${width}: 본문 keep-all`);
      await page.waitForFunction(() => !/확인 중/.test(document.querySelector('#v2-krw')?.textContent || ''), { timeout: 8000 }).catch(() => {});
      assert.ok(!/확인 중/.test(await page.$eval('#v2-krw', e => e.textContent)), `${width}: 원화 환산이 시험 데이터로 채워진다`);
      const lock = await page.$eval('#page-home .wlock, .wlock', e => e.innerText).catch(() => '');
      for (const bad of ['TypeError', 'Cannot read', 'undefined', 'null']) assert.ok(!lock.includes(bad), `${width}: 지갑 잠금 카드에 원문 오류 「${bad}」 ${lock}`);
      await checkScreen(page, '#page-home .rv-wtabs', '내 지갑 탭');
      await shot(page, 'rail', width);
      await page.click('#navmore-btn');
      assert.ok(await page.$eval('nav a[data-page="settings"]', a => !!a.getClientRects().length), `${width}: 더 보기를 누르면 설정이 보인다`);
      assert.ok(await page.$eval('#appver', e => !!e.getClientRects().length && e.closest('nav') !== null), `${width}: 판 번호는 더 보기를 열면 보인다`);
      await page.click('#navmore-btn');

      // ② 장터 — 「열린 장터」 정식 입구 → 열린 장터 화면
      await go(page, 'trade'); await page.waitForSelector('#om-open', { visible: true });
      const navOn = await page.evaluate(() => [...document.querySelectorAll('nav > a[data-page], #rv-header-ravi')].filter(a => a.getClientRects().length && getComputedStyle(a).backgroundColor !== 'rgba(0, 0, 0, 0)').map(a => a.dataset.page || a.id));
      assert.deepEqual(navOn, ['trade'], `${width}: 레일에서 켜진 칸은 장터 하나 ${navOn}`);
      const tr = await checkScreen(page, '#page-trade', '장터'); await shot(page, 'trade', width);
      assert.ok(!tr.text.includes('누구나 0 RVN'), `${width}: 장터 첫 화면에 「누구나 0 RVN」 괄호 없음`);
      const arrows = await page.$$eval('#om-open, #ravi-story-open', els => els.map(e => { const g = e.querySelector('.tr-go'), r = g?.getBoundingClientRect(), c = e.getBoundingClientRect(); return { id: e.id, seen: !!g && r.width > 6 && getComputedStyle(g).visibility !== 'hidden', right: r ? Math.round(c.right - r.right) : -1, mid: r ? Math.abs((r.top + r.bottom) / 2 - (c.top + c.bottom) / 2) : 99, svg: !!g?.querySelector('svg'), text: g?.textContent.trim() }; }));
      assert.ok(arrows.every(x => x.seen && x.right >= 8 && x.right <= 24 && x.mid <= 3), `${width}: 장터 입구 오른쪽 가운데 화살표 ${JSON.stringify(arrows)}`);
      assert.ok(arrows[0].text === '›' && arrows[1].svg, `${width}: 열린 장터 ›, 라비 스토리 ↗`);
      const empties = await page.$$eval('#page-trade .tr-empty', els => els.filter(e => e.getClientRects().length).map(e => getComputedStyle(e).borderTopWidth));
      assert.ok(empties.length >= 2 && empties.every(b => b === '1px'), `${width}: 게임·맞교환 빈 상태 카드 ${empties}`);
      const rf = await page.$eval('#lm-refresh', e => ({ inHead: !!e.closest('.lm-head'), w: e.getBoundingClientRect().width, h: e.getBoundingClientRect().height, label: e.getAttribute('aria-label') }));
      assert.ok(rf.inHead && Math.round(rf.w) === 44 && Math.round(rf.h) === 44 && rf.label === '새로 읽기', `${width}: 「새로 읽기」 = 맞교환 머리 오른쪽 44px 아이콘 ${JSON.stringify(rf)}`);
      if (width >= 1200) assert.ok(await page.$eval('#page-trade', e => e.getBoundingClientRect().width <= 1040), `${width}: 장터 본문 최대 폭`);
      assert.ok((tr.text.match(/없어요/g) || []).length <= 2, `${width}: 「없어요」 여러 번 ${(tr.text.match(/없어요/g) || []).length}`);
      const small = await page.$$eval('#page-trade button, #page-trade .chip, #page-trade [role="tab"]', els => els.filter(e => e.getClientRects().length && e.getBoundingClientRect().height < 43.5 && !e.closest('.tr-cards') && !e.closest('[class^="au-"], [class*=" au-"]')).map(e => `${e.textContent.trim()}:${Math.round(e.getBoundingClientRect().height)}:${e.className}:${e.parentElement.className}`));
      assert.deepEqual(small, [], `${width}: 장터 단추·칩 44px`);
      await page.click('#om-open'); await page.waitForSelector('#page-market.on');
      const navOnMk = await page.evaluate(() => [...document.querySelectorAll('nav > a[data-page], #rv-header-ravi')].filter(a => a.getClientRects().length && getComputedStyle(a).backgroundColor !== 'rgba(0, 0, 0, 0)').map(a => a.dataset.page || a.id));
      assert.deepEqual(navOnMk, ['trade'], `${width}: 열린 장터에서도 레일 「장터」 켜짐 ${navOnMk}`);
      await page.hover('#mk-tabs button[data-kind="music"]');
      const hov = await page.$eval('#mk-tabs button[data-kind="music"]', e => { const [r, g, b] = getComputedStyle(e).backgroundColor.match(/\d+/g).map(Number); return (r + g + b) / 3; });
      assert.ok(hov > 200, `${width}: 칩 hover 는 옅은 바탕(채운 단추처럼 보이지 않게) ${hov}`);
      const m = await checkScreen(page, '#page-market', '열린 장터');
      assert.ok(!m.text.includes('(시험)'), '열린 장터는 「시험」이 아니다');
      for (const bad of BANNED_MARKET) assert.ok(!m.text.includes(bad), `${width}: 열린 장터에 「${bad}」`);
      assert.ok(m.text.includes('값은 판매자에게 바로 가요. 레이븐볼트는 돈을 맡지 않아요.'), `${width}: 중립 안내 한 줄`);
      assert.ok(m.text.includes('기타'), `${width}: 탭 「기타」`);
      assert.ok(!(await page.$eval('#mk-purchases-card', e => !!e.getClientRects().length)), `${width}: 결제 기록이 없으면 칸을 숨긴다`);
      const mkEmpty = await page.evaluate(() => { const c = document.querySelector('#mk-status'), u = document.querySelector('#mk-upload'), back = document.querySelector('#market-back').getBoundingClientRect(), h1 = document.querySelector('#page-market > h1').getBoundingClientRect();
        return { card: c.classList.contains('mk-emptycard') && getComputedStyle(c).borderTopWidth === '1px', upSeen: !!u.getClientRects().length, upFilled: !u.classList.contains('ghost'), gap: Math.round(h1.top - back.bottom), arrow: getComputedStyle(document.querySelector('#mk-tabs'), '::after').content }; });
      assert.ok(mkEmpty.card && mkEmpty.upSeen && mkEmpty.upFilled, `${width}: 빈 장터 = 카드 + 채운 「+ 상품 올리기」 ${JSON.stringify(mkEmpty)}`);
      assert.ok(mkEmpty.gap >= 20 && mkEmpty.gap <= 30, `${width}: 뒤로 링크와 제목 사이 24px ${mkEmpty.gap}`);
      if (width < 720) assert.ok(mkEmpty.arrow.includes('›'), `${width}: 칩 줄 오른쪽 화살표`);
      assert.deepEqual(m.filled, ['+ 상품 올리기'], `${width}: 열린 장터 채운 단추 하나`);
      const mkSmall = await page.$$eval('#page-market .mk-tabs button, #page-market [role="tab"]', els => els.filter(e => e.getClientRects().length && (e.getBoundingClientRect().height < 43.5 || e.getBoundingClientRect().height > 48)).map(e => e.textContent.trim()));
      assert.deepEqual(mkSmall, [], `${width}: 열린 장터 칩 44px`);
      await shot(page, 'market', width);

      // ③ 결제 확인 시트 — 받을 것 · 낼 RVN · 1% · 받는 곳 · 되돌릴 수 없음 · 채운 단추 하나 · 기본은 그만두기
      const answer = page.evaluate(seller => window.__b1.confirmPayment({ receive: 'CAFE#TICKET01', priceAtoms: '1000000000', feeAtoms: '10000000', feeIncluded: true, payTo: seller, payToName: '무송 베이커리', payToVerified: true, networkFeeAtoms: '226000' }), SELLER);
      await page.waitForSelector('.pc-wrap .pc-box');
      const pay = await checkScreen(page, '.pc-wrap', '결제 확인');
      assert.deepEqual(pay.filled, ['약 10.002 RVN 보내기'], `${width}: 단추 금액 = 모두 보낼 금액`);
      for (const want of ['받을 것', '값', '10 RVN', '이용료 1%(0.1 RVN) 포함 · 판매자 9.9 RVN', '네트워크 수수료', '0.00226 RVN', '받는 곳', '무송 베이커리', '인증 가게', SELLER, '모두 보낼 금액', '약 10.002 RVN', '보낸 RVN은 누구도 되돌릴 수 없어요.']) assert.ok(pay.text.includes(want), `${width}: 결제 확인에 「${want}」`);
      const payLook = await page.evaluate(() => { const lines = el => { const rg = document.createRange(); rg.selectNodeContents(el); return new Set([...rg.getClientRects()].filter(x => x.width > 2).map(x => Math.round(x.top))).size; };
        const recv = document.querySelector('.pc-recv'), note = document.querySelector('.pc-row small'), g = document.querySelector('.pc-grand');
        return { recv: recv.textContent.replace(/\u00a0/g, ' '), recvLines: lines(recv), noteLines: lines(note), grandRow: g.classList.contains('pc-row') && g.firstElementChild.textContent === '모두 보낼 금액' && g.lastElementChild.textContent.replace(/\u00a0/g, ' ') === '약 10.002 RVN',
          aligned: Math.abs(g.lastElementChild.getBoundingClientRect().right - document.querySelector('.pc-row b').getBoundingClientRect().right) < 2 }; });
      assert.ok(payLook.recv === 'CAFE#TICKET01 · 1개' && payLook.recvLines === 1, `${width}: 받을 것 한 줄 ${JSON.stringify(payLook)}`);
      assert.ok(payLook.noteLines === 1 && payLook.grandRow && payLook.aligned, `${width}: 값 설명 한 줄 · 합계 2열 정렬 ${JSON.stringify(payLook)}`);
      for (const bad of ['공개 장부', '판매자에게 가는 몫', '1% 이용료']) assert.ok(!pay.text.includes(bad), `${width}: 결제 확인에 중복 줄 「${bad}」`);
      assert.ok(await page.$eval('.pc-to code', e => e.scrollWidth <= e.clientWidth + 1 && getComputedStyle(e).wordBreak === 'break-all'), `${width}: 받는 주소가 칸 안에서 꺾인다`);
      assert.ok(await page.evaluate(() => { const n = document.querySelector('.pc-shop'), c = document.querySelector('.pc-to code'); return n.getBoundingClientRect().bottom <= c.getBoundingClientRect().top + 1; }), `${width}: 가게 이름이 주소 위`);
      assert.equal(await page.$eval('.pc-grand', e => +getComputedStyle(e).fontWeight >= 600), true, `${width}: 모두 금액은 굵게`);
      assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-pc-stop')), true, '처음 초점은 그만두기');
      await shot(page, 'pay', width);
      await page.keyboard.press('Escape');
      assert.equal(await answer, false, 'Esc = 보내지 않는다');
      // 경매(이용료를 값에 더해 냄)
      const auction = page.evaluate(seller => window.__b1.confirmPayment({ receive: 'PLAYX × 1000', priceAtoms: 5_000_000_000, feeAtoms: 50_000_000, feeIncluded: false, payTo: seller, networkFeeAtoms: 400_000, ok: '결제하기' }), SELLER);
      await page.waitForSelector('.pc-wrap [data-pc-go]');
      const au = await checkScreen(page, '.pc-wrap', '경매 결제');
      assert.ok(au.text.includes('1% 이용료') && au.text.includes('낙찰자가 1%를 더 내요') && au.text.includes('약 50.504 RVN'), `${width}: 경매는 낙찰가 + 1% ${au.text}`);
      assert.deepEqual(au.filled, ['약 50.504 RVN 결제하기']);
      await page.click('.pc-wrap [data-pc-go]');
      assert.equal(await auction, true);
      // 받는 곳이 주소 모양이 아니면 창 없이 거절
      assert.equal(await page.evaluate(() => window.__b1.confirmPayment({ receive: 'x', priceAtoms: 1, feeAtoms: 0, feeIncluded: true, payTo: 'not-an-address' })), false);

      // ④ 서명 확인(지갑 화면 「주소 확인」 칸)
      await go(page, 'wallet'); await page.waitForSelector('#whose-verify', { visible: true });
      await checkScreen(page, '#page-wallet .rv-wtabs', '내 지갑 탭(영수증)');
      await page.click('#whose-verify'); await page.waitForSelector('#pv-addr');
      const addrMono = await page.$eval('#pv-addr', e => /mono|menlo|consolas|courier/i.test(getComputedStyle(e).fontFamily));
      assert.ok(addrMono, `${width}: 주소 칸 고정폭 글꼴`);
      assert.equal((await page.$$('[data-pv-paste]')).length, 3, `${width}: 주소·원래 글·서명 칸 붙여넣기`);
      assert.ok(await page.evaluate(() => { const i = document.querySelector('#pv-addr'), box = document.querySelector('.pc-box'); const cs = getComputedStyle(box); return i.getBoundingClientRect().width >= box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 1; }), `${width}: 주소 칸 전폭`);
      assert.ok(await page.$$eval('.pc-box textarea', els => els.every(e => getComputedStyle(e).resize === 'vertical')), `${width}: 글 칸은 세로로만 늘린다`);
      assert.ok(await page.$eval('#pv-msg', e => !/mono/i.test(getComputedStyle(e).fontFamily) && getComputedStyle(e).borderTopWidth === '1px'), `${width}: 원래 글 칸 = 본문 글꼴 · 1px 테두리`);
      for (let i = 0; i < 9; i++) await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(() => !!document.activeElement?.closest('.pc-wrap')), `${width}: Tab 은 서명 확인 창 안에서만`);
      await page.type('#pv-addr', SELLER);
      assert.ok(await page.$eval('#pv-addr', e => e.scrollWidth <= e.clientWidth + 1), `${width}: 주소가 칸 안에 다 보인다`); await page.type('#pv-msg', '이 가게 주인 맞나요?'); await page.type('#pv-sig', 'H-good-signature');
      await page.click('[data-pv-go]'); await page.waitForFunction(() => document.querySelector('#pv-out')?.classList.contains('good'));
      const v = await checkScreen(page, '.pc-wrap', '서명 확인'); assert.deepEqual(v.filled, ['다른 서명 확인']);
      const band = await page.$eval('#pv-out', e => { const svg = e.querySelector('svg'); return { svg: !!svg, h: svg ? Math.round(svg.getBoundingClientRect().height) : 0, fs: parseFloat(getComputedStyle(e).fontSize) }; });
      assert.ok(band.svg && band.h === 15 && band.fs >= 15, `${width}: 결과 띠(아이콘 15px·글자 15px) ${JSON.stringify(band)}`);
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
      // 12-03: PLAYX 는 수량형 — 어느 길이든 이용료 0. 「이용료가 없어요」는 보유 줄 옆 한 번만, 1% 말은 없다.
      assert.ok(!rs.text.includes('1%') && !rs.text.includes('99 RVN'), `${width}: 수량형 되팔기에 1% 말이 있으면 안 된다`);
      assert.equal((rs.text.match(/이용료가 없어요/g) || []).length, 1, `${width}: 「이용료가 없어요」 한 번만`);
      assert.equal(await page.$$eval('.rs-choice em', els => els.length), 0, `${width}: 수량형은 선택지마다 이용료 줄을 두지 않는다`);
      assert.ok(await page.$eval('.rs-box .msg', e => e.textContent.includes('이용료가 없어요') && e.getClientRects().length === 1), `${width}: 보유 · 이용료 없음 한 줄`);
      assert.ok(rs.text.includes('PLAYX · 어떻게 팔까요?') && rs.text.includes('QR로'), `${width}: 되팔기 제목·「QR로」`);
      const rsLook = await page.evaluate(() => ({ arrows: document.querySelectorAll('.rs-choice .rs-go').length, choices: document.querySelectorAll('.rs-choice').length }));
      const rsEm = await page.$$eval('.rs-choice em', els => [...new Set(els.map(e => getComputedStyle(e).color + '/' + getComputedStyle(e).fontWeight))]);
      assert.ok(rsLook.arrows === rsLook.choices && rsEm.length === 0, `${width}: 선택지마다 › ${rsEm}`);
      await shot(page, 'resell', width);
      await page.click('[data-rs="swap"]');
      await page.waitForFunction(() => document.querySelector('#swapbox')?.open && document.querySelector('#sw-asset')?.value === 'PLAYX');

      // ⑥ 내 가게 — 「손님 쪽지」 탭 안 읽음 수(탭을 열기 전에도) → 쪽지 칸
      await go(page, 'shop');
      await page.waitForFunction(() => { const b = document.querySelector('#st-tab-n'); return b && !b.hidden && b.textContent === '2'; }, { timeout: 15000 });
      await page.click('[data-shoptab="talk"]'); await page.waitForSelector('#st-threads [data-key]');
      assert.match(await page.$eval('#st-inbox h3', e => e.textContent), /손님 쪽지\s*2/);
      const sh = await checkScreen(page, '#st-inbox', '손님 쪽지');
      assert.ok(sh.text.includes('손님 9f2e'), `${width}: 손님 이름 「손님 9f2e」`);
      assert.ok(sh.text.includes('손님이 가게로 보낸 쪽지예요. 먼저 말을 건 손님에게만 답할 수 있어요.') && sh.text.includes('절대 묻지 않아요.'), `${width}: 쪽지 안내(마침표)`);
      assert.ok(await page.$eval('#st-threads .st-last', e => getComputedStyle(e).textOverflow === 'ellipsis' && getComputedStyle(e).whiteSpace === 'nowrap'), `${width}: 미리보기 한 줄 말줄임`);
      const shopTop = await page.$$eval('.rv-shop-top > button, .rv-shop-more > summary', els => els.filter(e => e.getClientRects().length).map(e => Math.round(e.getBoundingClientRect().height)));
      assert.ok(shopTop.length >= 2 && shopTop.every(h => h === 44), `${width}: 내 가게 위 단추 44px ${shopTop}`);
      const shopWords = await page.$eval('#page-shop', e => e.innerText);
      assert.ok(shopWords.includes('주문마다 주소가 따로 생겨요. 그 주소로 들어온 돈만 그 주문의 결제예요.') && !/있습니다|생깁니다|결제입니다/.test(shopWords.split('\n').slice(0, 8).join(' ')), `${width}: 내 가게 위 해요체`);
      assert.ok(await page.$eval('#sh-chainmark', e => e.parentElement.classList.contains('sh-titlerow') && e.textContent === '이 컴퓨터에만 있어요'), `${width}: 가게 이름 옆 「이 컴퓨터에만 있어요」`);
      assert.equal(await page.$eval('#sh-flow', e => e.innerText.trim()), '', `${width}: 비어 있는 「손님을 받으시려면」 칸 없음`);
      await page.click('#st-threads [data-key]'); await page.waitForFunction(() => document.querySelector('#st-chat')?.innerText.includes('소금빵'));
      const sc = await checkScreen(page, '#st-inbox', '손님 쪽지 대화');
      await page.waitForFunction(() => /아침 9시에 나와요/.test(document.querySelector('#st-threads .st-th.on .st-last')?.textContent || ''), { timeout: 5000 }).catch(() => {});
      const row = await page.$eval('#st-threads .st-th.on', e => ({ last: e.querySelector('.st-last').textContent, first: e.closest('li') === e.closest('ul').firstElementChild }));
      assert.ok(row.last === '가게: 네, 아침 9시에 나와요. 두 개 남겨 둘게요.' && row.first, `${width}: 목록 줄이 대화의 마지막 글(내 답장)로 맞춰지고 글자 수로 자르지 않는다 ${JSON.stringify(row)}`);
      if (width >= 720) assert.ok(await page.$eval('#st-threads', e => getComputedStyle(e).alignSelf === 'start'), `${width}: 목록 상자는 내용 높이만`);
      const chatLook = await page.evaluate(() => { const on = document.querySelector('#st-threads .st-th.on'); const mine = document.querySelector('#st-chat .st-msg.mine .st-bubble'), chat = document.querySelector('#st-msgs');
        return { line: on ? getComputedStyle(on).boxShadow : '', mineRight: mine ? Math.round(chat.getBoundingClientRect().right - mine.getBoundingClientRect().right) : -1, sendOff: document.querySelector('#st-send').disabled, badgeSeen: !!document.querySelector('#st-tab-n').getClientRects().length,
          taFont: getComputedStyle(document.querySelector('#st-reply')).fontFamily, taBorder: getComputedStyle(document.querySelector('#st-reply')).borderTopWidth }; });
      assert.ok(/inset/.test(chatLook.line) && /3px 0px 0px/.test(chatLook.line), `${width}: 고른 손님 줄 왼쪽 강조선(안쪽 그림자) ${chatLook.line}`);
      assert.ok(chatLook.mineRight >= 0 && chatLook.mineRight < 24, `${width}: 내 답장은 오른쪽 말풍선 ${chatLook.mineRight}`);
      assert.ok(chatLook.sendOff, `${width}: 빈 칸이면 답장 단추 꺼짐`);
      assert.ok(!chatLook.badgeSeen, `${width}: 다 읽으면 탭 배지 숨김`);
      assert.ok(!/mono/i.test(chatLook.taFont) && chatLook.taBorder === '1px', `${width}: 답장 칸 = 본문 글꼴 · 1px 테두리 ${chatLook.taFont}`);
      await page.type('#st-reply', '네');
      assert.equal(await page.$eval('#st-send', e => e.disabled), false, `${width}: 글을 쓰면 답장 단추가 켜진다`);
      const shopAll = await page.$eval('#page-shop', e => e.innerText);
      for (const bad of BANNED_SHOP) assert.ok(!shopAll.includes(bad), `${width}: 내 가게에 「${bad}」`);
      assert.ok(chatLook.sendOff, `${width}: 답장 보내기`);
      const send = await page.evaluate(() => { const b = [...document.querySelectorAll('#st-inbox button')].find(x => x.textContent.trim() === '답장 보내기'), box = b.parentElement.getBoundingClientRect(), r = b.getBoundingClientRect(); return { h: r.height, right: box.right - r.right }; });
      assert.ok(send.h >= 44 && send.h <= 48 && send.right <= 2, `${width}: 답장 보내기 44px·오른쪽 ${JSON.stringify(send)}`);
      await page.evaluate(() => document.querySelector('#st-inbox').scrollIntoView());
      await shot(page, 'shop', width);
      const top = await page.$eval('.rv-shop-top', e => [...e.children].filter(c => c.getClientRects().length).map(c => c.tagName === 'DETAILS' ? 'menu' : c.textContent.trim()));
      assert.deepEqual(top, ['판매 대금 받기', 'menu'], `${width}: 내 가게 위 = 행동 하나 + 메뉴 ${top}`);
      assert.ok(await page.$eval('.rv-shop-top', e => { const r = [...e.children].filter(c => c.getClientRects().length).map(c => Math.round(c.getBoundingClientRect().top)); return new Set(r).size === 1; }), `${width}: 내 가게 위 단추가 한 줄`);

      // ⑦ 한국어 복구 단어 경고 — 보내기 전 막는다(기본 = 보내지 않기)
      const leak = page.evaluate(words => window.__b1.confirmSeedLeak(words), KO_WORDS.slice(200, 212).map((w, i) => `${i + 1}. ${w}`).join('\n'));
      await page.waitForSelector('.seedleak-box');
      const sl = await checkScreen(page, '.seedleak-wrap', '복구 단어 경고');
      assert.ok(sl.text.includes('묻지 않아요') && !sl.text.includes('묻지 않습니다'), `${width}: 「묻지 않아요」`);
      assert.ok(sl.text.includes('보내면 돈을 모두 잃을 수 있어요'), `${width}: 잃을 수 있어요`);
      assert.ok(await page.$eval('.seedleak-box h3 svg', e => !!e.getClientRects().length), `${width}: 경고 제목 아이콘`);
      const sk = await page.evaluate(() => { const k = document.querySelector('.seedleak-keep').getBoundingClientRect(), a = document.querySelector('.seedleak-anyway').getBoundingClientRect(), row = document.querySelector('.seedleak-box .askrow').getBoundingClientRect(), box = document.querySelector('.seedleak-box');
        const [r, g, b] = getComputedStyle(box).borderTopColor.match(/\d+/g).map(Number);
        return { stacked: k.bottom <= a.top + 1 && Math.round(k.width) === Math.round(row.width) && Math.round(a.width) === Math.round(row.width), loss: getComputedStyle(document.querySelector('.seedleak-loss')).display, yellow: r > 180 && g > 140 && b < 120 }; });
      if (width < 520) assert.ok(sk.stacked, `${width}: 「보내지 않기」 위·「그래도 보내기」 아래 세로 풀폭 ${JSON.stringify(sk)}`);
      assert.ok(sk.loss === 'block' && !sk.yellow, `${width}: 경고 문장 단독 줄 · 노란 테두리 없음 ${JSON.stringify(sk)}`);
      assert.ok(await page.$eval('.seedleak-loss', e => { const [r, g] = getComputedStyle(e).color.match(/\d+/g).map(Number); return r > g + 60 && +getComputedStyle(e).fontWeight >= 700; }), `${width}: 「잃을 수 있어요」 빨강 굵게`);
      assert.ok(await page.$eval('.seedleak-anyway', e => { const [r, g, b] = getComputedStyle(e).color.match(/\d+/g).map(Number); return r > g + 60 && r > b + 60; }), `${width}: 「그래도 보내기」 위험 색`);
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
