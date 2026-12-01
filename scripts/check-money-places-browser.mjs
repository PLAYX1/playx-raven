// 11-30 지갑 탭 「내 돈이 있는 곳」·「판매 대금 받을 곳」 — 오프라인 화면 시험(네트워크 전부 막음 · 러스트 명령은 가짜).
// 사진: SHOT_DIR(기본 node_modules/.money-places) 에 넓은 창·400px 창.
import puppeteer from 'puppeteer-core';
import { readFileSync, mkdirSync } from 'node:fs';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
const out = process.env.SHOT_DIR || 'node_modules/.money-places'; mkdirSync(out, { recursive: true });
const A = 'RH8VAJT6r1g9vzt82KpU2y3jNiAp74Q12m', OWN = 'RAbcdEFGhijkLMNopqRSTuvwXYZ1234567';
let browser;
try {
  browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: `${process.cwd()}/node_modules/.money-places-profile` });
  const page = await browser.newPage();
  await page.setRequestInterception(true); page.on('request', r => r.abort());
  const html = readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  await page.setViewport({ width: 1120, height: 900 }); await page.setContent(html);
  const built = await build({ entryPoints: ['src/money-places.ts'], bundle: true, write: false, format: 'iife', globalName: 'MP', logLevel: 'silent' });
  await page.addScriptTag({ content: built.outputFiles[0].text });
  await page.evaluate(({ A, OWN }) => {
    document.querySelectorAll('.page').forEach(p => p.classList.toggle('on', p.id === 'page-wallet'));
    document.getElementById('w-confirmed').textContent = '1,204.5 RVN';
    const addresses = Array.from({ length: 100 }, (_, i) => i === 57 ? A : `R${String(i).padStart(33, '0')}`);
    let saved = false, payout = { mode: 'wallet', address: null, at: 0 }, changes = [];
    const view = () => ({ saved, savedAt: saved ? 1 : null, addresses: saved ? addresses : [], product: saved ? 'R' + '9'.repeat(33) : null, first: 0, last: 99, productIndex: 999, payout, changes });
    window.__calls = [];
    window.__mp = MP.wireMoneyPlaces({ ask: async () => 'x', invoke: async (c, args) => {
      window.__calls.push(c);
      if (c === 'money_places_read') return view();
      if (c === 'money_places_save') { saved = true; return view(); }
      if (c === 'money_places_balance') return { saved, confirmedSats: '436363640000', checked: 101 };
      if (c === 'sales_sweep_preview') return { totalSats: '436363640000', feeSats: '200000', sendSats: '436363440000', inputs: 2, destination: OWN, more: true, source: 'node' };
      if (c === 'sales_sweep_send') { window.__sweepArgs = args; return { txid: 'ab'.repeat(32) }; }
      if (c === 'payout_set') { payout = { mode: args.mode, address: args.mode === 'custom' ? args.address : args.mode === 'sales' ? 'R' + '9'.repeat(33) : null, at: Math.floor(Date.now() / 1000) }; changes = [payout, ...changes]; return view(); }
      throw Error('unexpected ' + c);
    } });
    window.__mp.setPhones(['무송 아이폰']);
  }, { A, OWN });
  await page.evaluate(() => window.__mp.refresh());
  await page.waitForFunction(() => document.getElementById('wp-sales-open'));
  assert.match(await page.$eval('#wp-sales-v', e => e.textContent), /아직 안 봤어요/);
  await page.click('#wp-sales-open');
  await page.waitForFunction(() => document.getElementById('wp-sales-v').textContent.includes('4,363.6364 RVN'));
  assert.equal(await page.evaluate(A => MP.isMySalesAddress(A), A), true, '저장한 판매 계정 주소를 알아본다');
  assert.equal(await page.evaluate(() => MP.isMySalesAddress('RSomeoneElse000000000000000000000')), false);
  assert.equal(await page.$eval('#wp-phone', e => e.hidden), false, 'phone row');
  assert.match(await page.$eval('#wp-phone', e => e.textContent), /따로 돈이 있는 곳은 아니에요/);
  assert.doesNotMatch(await page.$eval('#w-places', e => e.textContent), /1,204\.5/, '위 큰 숫자를 되풀이하지 않는다');
  // 받을 곳 바꾸기 — 직접 주소
  await page.click('#wpo-change');
  await page.click('input[name="wpo-mode"][value="custom"]');
  await page.type('#wpo-addr', A);
  assert.match(await page.$eval('#wpo-check', e => e.textContent), /RH8V.*Q12m/);
  await page.click('#wpo-save');
  await page.waitForFunction(() => document.getElementById('wpo-edit').hidden);
  assert.match(await page.$eval('#wpo-current', e => e.textContent), /RH8V … Q12m/);
  assert.match(await page.$eval('#wpo-log', e => e.textContent), /바뀌었어요/);
  // 12-01 판매 계정 → 내 지갑으로 옮기기 — 미리보기(받는 곳은 러스트가 준 이 지갑 주소) · 암호 없이는 안 누름
  await page.click('#wp-sales-sweep');
  await page.waitForFunction(() => document.getElementById('wpm-go'));
  const sheet = await page.$eval('#wp-move', e => e.textContent);
  assert.match(sheet, /4,363\.6344 RVN/, '옮길 돈');
  assert.match(sheet, /0\.002 RVN/, '수수료');
  assert.match(sheet, /이 지갑 \(RAbcdE…4567\)/, '받는 곳 = 이 지갑');
  assert.match(sheet, /자산\(토큰\)은 그대로/);
  assert.match(sheet, /한 번 더 눌러/, '더 남았어요');
  await page.click('#wpm-go');
  assert.match(await page.$eval('#wpm-say', e => e.textContent), /지갑 암호를 넣어/);
  assert.equal(await page.evaluate(() => window.__sweepArgs), undefined, '암호 없이 보내지 않는다');
  const checks = [];
  // 작은 창 배치(메뉴 접기)는 main.ts 가 켤 때 하는 일이라 스크립트 없는 이 시험에선 안 된다 → 지갑 화면만 남겨 본문 폭(400px − 양옆 16px)으로 잰다.
  await page.evaluate(() => { const w = document.getElementById('page-wallet'); const box = document.createElement('main'); box.className = 'mp-solo'; box.append(w); document.body.replaceChildren(box); });
  await page.addStyleTag({ content: 'body{margin:0} .mp-solo{padding:0 16px;max-width:100%;box-sizing:border-box} #page-wallet{display:block!important}' });
  for (const width of [400, 1120]) {
    await page.setViewport({ width, height: 1700 });
    checks.push(await page.evaluate(() => {
      const root = document.getElementById('page-wallet');
      const buttons = [...document.querySelectorAll('#w-places button, #w-payout button')].filter(b => b.offsetParent);
      // 앱 겉틀(메뉴)은 이 시험 밖 — 새로 넣은 두 칸 안에서 넘치는지만 본다.
      void root;
      const mine = ['w-places', 'w-payout'].map(id => document.getElementById(id));
      return { width: innerWidth, outer: document.documentElement.scrollWidth, overflow: mine.some(el => el.scrollWidth > el.clientWidth + 1),
        wrapped: buttons.filter(b => b.getBoundingClientRect().height > 64).map(b => b.textContent), small: buttons.filter(b => b.getBoundingClientRect().height < 44).map(b => b.textContent) };
    }));
    await page.screenshot({ path: `${out}/wallet-places-${width}.png`, fullPage: false, clip: await page.$eval('#w-balance', e => { const a = e.getBoundingClientRect(), b = document.getElementById('w-payout').getBoundingClientRect(); return { x: 0, y: Math.max(0, a.top - 8), width: innerWidth, height: b.bottom - a.top + 16 }; }) });
  }
  await page.type('#wpm-pass', 'pw');
  await page.click('#wpm-go');
  await page.waitForFunction(() => document.getElementById('wp-move').textContent.includes('옮겼어요'));
  assert.match(await page.$eval('#wp-move', e => e.textContent), /최근 거래에 보여요[\s\S]*abababab…ababab/);
  assert.deepEqual(await page.evaluate(() => window.__sweepArgs), { passphrase: 'pw', expectSendSats: '436363440000' }, '받는 곳은 화면이 넘기지 않는다');
  for (const c of checks) { assert.equal(c.overflow, false, `${c.width}px 가로 넘침`); assert.deepEqual(c.wrapped, [], `${c.width}px 단추 두 줄`); assert.deepEqual(c.small, [], `${c.width}px 작은 단추`); }
  const calls = await page.evaluate(() => window.__calls);
  assert.ok(calls.every(c => ['money_places_read', 'money_places_save', 'money_places_balance', 'payout_set', 'sales_sweep_preview', 'sales_sweep_send'].includes(c)));
  console.log(`PASS money places browser: unsaved→password once→4,363.6364 RVN · sales address recognised · phone line · payout custom change+notice · sweep preview→password→moved · 400/1120px no overflow/two-line buttons · shots ${out}`);
} catch (e) { console.error('FAIL money places browser:', e?.stack ?? e); process.exitCode = 1; }
finally { await browser?.close(); }
