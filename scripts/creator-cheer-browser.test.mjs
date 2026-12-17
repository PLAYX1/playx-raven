// 12-06 「만든 분께 응원 보내기」 — 진짜 화면(dist)을 띄우고 러스트 명령만 가짜로 바꿔 본다. 지갑·노드·네트워크·서명·송금 없음.
//   npx vite build && node --test scripts/creator-cheer-browser.test.mjs
// 확인:
//   ① 자산 상세(가진 물건 · 남이 만든 것 · 체인에서 만든 분 주소가 하나) → 「만든 분께 응원 보내기」 + 안내 한 줄
//   ② 만든 분 주소를 모르면(asset_creator 가 null) 단추 없음 · 내가 만든 것(mine)이면 묻지도 않고 단추 없음
//   ③ 누르면 기존 보내기 화면이 그 주소만 채운 채 열린다 — 금액은 비어 있고, 보내기·서명 명령은 부르지 않는다
//   ④ 되팔기 완료(맞교환 「제안을 만들었습니다」 카드)에도 같은 단추 · 모르는 자산이면 없음
//   ⑤ 화면 금지어(보상·수익·이자·벌기·시세·투자·보장·보호·에스크로·스트리밍·당근) 없음
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';

const root = resolve(import.meta.dirname, '..'), dist = resolve(root, 'dist');
const origin = 'http://rv-creator-cheer.test';
const MAKER = 'RCafeMakerAddrXXXXXXXXXXXXXXXXwk7q';
const SHOTS = process.env.CC_SHOTS || '';
const shot = async (page, name) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `cc-${name}.png`) }); } };
const SEND_CMDS = ['send_rvn', 'send_asset', 'send_many', 'swap_take', 'auction_pay', 'auction_sign', 'market_purchase_send', 'arcade_pay', 'arcade_item_pay'];
const BANNED = ['보상', '수익', '이자', '벌기', '시세', '투자', '보장', '보호', '에스크로', '스트리밍', '당근'];

async function open(page) {
  await page.setViewport({ width: 1280, height: 860 });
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
  await page.evaluateOnNewDocument((maker) => {
    localStorage.setItem('playx-raven-lang', 'ko'); window.__CALLS = [];
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.__CALLS.push([command, args]);
      switch (command) {
        case 'node_status': return { blocks: 1000, headers: 1000, progress: 1, peers: 3 };
        case 'wallet_balance': return { confirmed: 12.5, unconfirmed: 0 };
        case 'wallet_lock_state': return { encrypted: false, unlocked: true };
        case 'list_assets': return [
          { name: 'PLAYX', amount: 2500, ipfs_hash: null, mine: true, root: 'PLAYX', units: 0, reissuable: true },
          { name: 'CAFE#TICKET01', amount: 1, ipfs_hash: null, mine: false, root: 'CAFE', units: 0, reissuable: null },
          { name: 'NOMAKER#A1', amount: 1, ipfs_hash: null, mine: false, root: 'NOMAKER', units: 0, reissuable: null }];
        // 만든 분 주소 — CAFE 는 주인 표가 한 곳, NOMAKER 는 여러 곳이라 모름.
        case 'asset_creator': return args?.name === 'CAFE#TICKET01' ? { address: maker, owner_token: 'CAFE!', reason: null } : { address: null, reason: 'many_owners' };
        case 'swap_offer': return { hex: '0200000001' + 'ab'.repeat(40) };
        case 'swap_ready': return { ready: true, have: 1 };
        case 'market_chain_tip': return { height: 1000 };
        case 'market_http_get': return { ok: false, status: 404, text: '' };
        case 'plugin:app|version': return '0.9.76';
        case 'rvn_rate': return { rate: 32 };
        case 'backup_survey': return { items: [], automatic: null };
        case 'money_status': case 'pos_day': throw 'Synthetic unavailable status';
        case 'pin_list': case 'my_channels': case 'create_fingerprints': case 'market_browse': case 'market_my_listings': case 'create_history_list': return [];
        default: return null;
      }
    }, transformCallback: f => f, metadata: {} };
  }, MAKER);
  await page.goto(origin, { waitUntil: 'networkidle0' });
  await page.addStyleTag({ content: '#onboard,#hello{display:none!important}' });
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 15000 }).catch(() => {});
}
const go = (page, id) => page.evaluate(id => { const a = document.querySelector(`nav a[data-page="${id}"]`); if (a) { a.hidden = false; a.removeAttribute('inert'); a.click(); } }, id);
const pickRow = async (page, name) => {
  await go(page, 'assets'); await page.waitForSelector(`tr[data-row="${name}"]`);
  await page.evaluate(n => document.querySelector(`tr[data-row="${n}"] td`)?.click(), name);
  await page.waitForFunction(n => document.querySelector('#p-name')?.textContent?.includes(n.split('#')[0]) || document.querySelector('#p-resell'), { timeout: 10000 }, name);
};
const settle = (page) => page.evaluate(() => new Promise(r => setTimeout(r, 400)));
const calls = (page, cmd) => page.evaluate(c => window.__CALLS.filter(x => x[0] === c).map(x => x[1]), cmd);
const sentAnything = (page) => page.evaluate(list => window.__CALLS.filter(x => list.includes(x[0])).map(x => x[0]), SEND_CMDS);

test('만든 분께 응원 보내기 — 자산 상세 · 되팔기 완료 · 숨김 규칙', async () => {
  assert.ok(existsSync(resolve(dist, 'index.html')), '먼저 npx vite build');
  const profile = mkdtempSync(resolve(tmpdir(), 'rv-cc-profile-'));
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: profile });
  try {
    const page = await browser.newPage(); const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await open(page);

    // ② 내가 만든 것(PLAYX · mine) — 묻지도 않고 단추 없음
    await pickRow(page, 'PLAYX'); await page.waitForSelector('#p-resell', { visible: true }); await settle(page);
    assert.equal(await page.$('#cc-detail'), null, 'mine 이면 단추 없음');
    assert.ok(!(await calls(page, 'asset_creator')).some(a => a?.name === 'PLAYX'), 'mine 이면 만든 분을 묻지 않는다');

    // ② 만든 분 주소를 모르는 것 — 단추 없음
    await pickRow(page, 'NOMAKER#A1'); await page.waitForSelector('#p-resell', { visible: true }); await settle(page);
    assert.ok((await calls(page, 'asset_creator')).some(a => a?.name === 'NOMAKER#A1'), '남이 만든 것은 체인에 묻는다');
    assert.equal(await page.$('#cc-detail'), null, '주소를 모르면 단추를 숨긴다(짐작 금지)');

    // ① 남이 만든 가진 물건 · 만든 분 주소 하나 — 단추 + 안내
    await pickRow(page, 'CAFE#TICKET01'); await page.waitForSelector('#cc-detail [data-cc-go]', { visible: true });
    const detail = await page.$eval('#cc-detail', e => ({ text: e.innerText, afterActions: e.previousElementSibling?.id, oneLine: (() => { const b = e.querySelector('button'); const r = document.createRange(); r.selectNodeContents(b); return new Set([...r.getClientRects()].filter(x => x.width > 2).map(x => Math.round(x.top))).size; })() }));
    assert.ok(detail.text.includes('만든 분께 응원 보내기'), '단추 글');
    assert.ok(detail.text.includes('내 RVN에서 만든 분께 바로 가요 · 레이븐볼트는 떼지 않아요'), '안내 한 줄');
    assert.equal(detail.afterActions, 'p-actions', '「팔기 · 보내기」 줄 바로 아래');
    assert.equal(detail.oneLine, 1, '단추 글자 한 줄');
    for (const w of BANNED) assert.ok(!detail.text.includes(w), `금지어 「${w}」`);
    await page.$eval('#cc-detail', e => e.scrollIntoView({ block: 'center' })); await shot(page, 'detail');

    // 다른 자산을 고르면 걷힌다
    await pickRow(page, 'NOMAKER#A1'); await settle(page);
    assert.equal(await page.$('#cc-detail'), null, '다른 자산으로 옮기면 사라진다');

    // ③ 누르면 기존 보내기 화면 — 주소만 채움, 금액 비움, 보내기 명령 없음
    await pickRow(page, 'CAFE#TICKET01'); await page.waitForSelector('#cc-detail [data-cc-go]', { visible: true });
    await page.click('#cc-detail [data-cc-go]');
    await page.waitForSelector('#kt-tip[data-kind="creator"]', { visible: true });
    const send = await page.evaluate(() => ({ addr: document.querySelector('#s-addr')?.value, qty: document.querySelector('#s-qty')?.value, tip: document.querySelector('#kt-tip')?.innerText || '', pressed: document.querySelectorAll('#kt-tip [aria-pressed="true"]').length }));
    assert.equal(send.addr, MAKER, '받는 주소 = 체인의 만든 분 주소');
    assert.ok(!send.qty, '금액은 사람이 고른다(미리 넣지 않음)');
    assert.equal(send.pressed, 0, '금액 칸 미리 고르지 않음');
    assert.ok(send.tip.includes('만든 분께 응원 보내기') && send.tip.includes('CAFE#TICKET01') && send.tip.includes(MAKER.slice(-4)), `안내 띠 ${send.tip}`);
    assert.ok(send.tip.includes('레이븐볼트는 떼지 않아요'), '레이븐볼트 몫 없음');
    for (const w of BANNED) assert.ok(!send.tip.includes(w), `안내 띠 금지어 「${w}」`);
    assert.deepEqual(await sentAnything(page), [], '눌렀다고 보내지지 않는다');
    await page.$eval('#kt-tip', e => e.scrollIntoView({ block: 'start' })); await shot(page, 'send');

    // ④ 되팔기 완료 — 맞교환 제안을 만든 카드
    for (const [asset, want] of [['CAFE#TICKET01', true], ['NOMAKER#A1', false], ['PLAYX', false]]) {
      await go(page, 'assets'); await page.waitForSelector('#swapbox', { visible: false });
      await page.evaluate((asset) => {
        const box = document.querySelector('#swapbox'); box.open = true;
        document.querySelector('#sw-asset').value = asset; document.querySelector('#sw-amt').value = '1'; document.querySelector('#sw-price').value = '100';
        document.querySelector('#sw-make').click();
      }, asset);
      await page.waitForSelector('#sw-cheer'); await settle(page);
      const has = await page.$('#sw-cheer #cc-resale [data-cc-go]');
      assert.equal(!!has, want, `${asset}: 되팔기 완료 단추 ${want ? '있음' : '없음'}`);
      if (want) {
        const txt = await page.$eval('#cc-resale', e => e.innerText);
        assert.ok(txt.includes('내 RVN에서 만든 분께 바로 가요 · 레이븐볼트는 떼지 않아요'), '되팔기 완료 안내');
        for (const w of BANNED) assert.ok(!txt.includes(w), `되팔기 완료 금지어 「${w}」`);
        await page.$eval('#cc-resale', e => e.scrollIntoView({ block: 'center' })); await shot(page, 'resale');
      }
    }
    assert.deepEqual(await sentAnything(page), [], '어디서도 저절로 보내지 않는다');
    assert.deepEqual(errors, [], '페이지 오류 없음');
    await page.close();
  } finally {
    await browser.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
