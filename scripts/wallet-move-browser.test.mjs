// 12-03 지갑 이사 — 진짜 Chrome + 운영 빌드(dist) + 합성 데스크탑 fixture + 가짜 wallet_move_* (러스트 상태 흐름 흉내).
// 지갑 › 「지갑 이사」 → 안내 → 새 12단어 → 12개 전부 받아쓰기(붙여넣기 나눔) → 한 화면 요약(받는 곳 고정·입력란은 암호뿐) →
//   암호 한 번 → 진행(입력칸 없음·닫기 막힘) → 비었는지 확인(줄마다 기록 기다림 → 먼지 「두고 감」 주 단추 → 0) →
//   3·7·11번째 → 바꾸기 → 끝(단계 모두 완료 · 영구 삭제는 접힌 칸 · 문장 맞아야 단추).
// 1440·900 과 400·820(좁은 창). 🔴 노드·지갑·네트워크에 닿지 않는다. 단어는 BIP39 공개 시험 벡터(실제 돈 아님).
// 사진: WMOVE_SHOTS=<폴더> (없으면 임시 폴더). 미리: npm run build
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..'), dist = join(root, 'dist');
const shots = process.env.WMOVE_SHOTS || mkdtempSync(join(tmpdir(), 'wmove-shots-'));
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'wmove-chrome-'));
let browser, server, origin;
const WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ');

/** 가짜 러스트 wallet_move_*. 페이지 안에서 돈다. */
function installMove({ words }) {
  const st = window.__wm = { calls: [], stage: null, held: false, verifies: 0, dustOk: false };
  const item = (kind, name, amount, state, why = null) => ({ kind, name, amount, state, txid: state === 'sent' ? 'ab'.repeat(32) : null, why });
  let items = [];
  const state = () => st.stage && { id: '0123456789abcdef', stage: st.stage, newRvn: 'RNewWa11etAddressXXXXXXXXXXXXXXXXX', newBtc: 'bc1qnewwalletxxxxxxxxxxxxxxxxxxxxxxxxxxx', items, noBtc: false, dustOk: st.dustOk, btcWhy: null, canPurge: true, fees: [], left: st.dustOk ? [{ kind: 'rvn', name: 'RVN', amount: '0.00400000' }] : [], aside: st.stage === 'switched' ? 'wallet.dat.before-move-20261203-101010' : null, why: null, askSwitch: [3, 7, 11] };
  const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const OLD = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'.split(' ');
  const handlers = {
    wallet_move_status: () => ({ state: state(), held: st.held, restore: null }),
    wallet_move_begin: () => { st.stage = 'words'; st.held = true; return { id: '0123456789abcdef', words, ask: ALL, stage: 'words' }; },
    wallet_move_words: ({ answers }) => {
      const wrong = ALL.filter((p, i) => answers[i] !== words[p - 1]);
      if (wrong.length) return { ok: false, wrong };
      st.stage = 'ready'; return { ok: true };
    },
    wallet_move_preview: () => ({
      stage: st.stage, newRvn: 'RNewWa11etAddressXXXXXXXXXXXXXXXXX', newBtc: 'bc1qnew',
      rvn: { sats: '125000000000', incoming: '0', feeSats: '450000', dust: false },
      assets: [{ name: '$GATE', qty: '1.00000000', manual: true }, { name: 'PLAYX', qty: '250.00000000', manual: false }, { name: 'PLAYX!', qty: '1.00000000', manual: false }, { name: 'PLAYX/CLASS#A001', qty: '1.00000000', manual: false }],
      assetFeeSats: '1500000', blockers: [], items: [],
    }),
    wallet_move_run: async ({ passphrase }) => {
      if (passphrase !== 'test-only') throw '지갑 암호가 맞지 않거나 지갑을 열지 못했어요. 아무것도 보내지 않았어요.';
      st.stage = 'moving';
      items = [item('asset', '$GATE', '1.00000000', 'manual', '받는 주소 조건이 붙은 자산이라 자동으로 옮길 수 없어요.'), item('asset', 'PLAYX', '250.00000000', 'sending'), item('asset', 'PLAYX!', '1.00000000', 'todo'), item('asset', 'PLAYX/CLASS#A001', '1.00000000', 'todo'), item('rvn', 'RVN', '1250.00000000', 'todo'), item('btc', 'BTC', '0.00104295', 'todo')];
      await new Promise(r => setTimeout(r, 1500));
      items = items.map(i => i.state === 'manual' ? i : { ...i, state: 'sent', txid: 'ab'.repeat(32) });
      items[4].amount = '1249.98500000';
      st.stage = 'moved';
      return state();
    },
    wallet_move_verify: () => {
      st.verifies++;
      if (st.verifies === 1) return { ok: false, remaining: [], dust: [], dustOk: false, waiting: 2, pending: ['PLAYX', 'RVN'], open: false, state: state() };
      if (!st.dustOk) return { ok: false, remaining: [], dust: [{ kind: 'rvn', name: 'RVN', amount: '0.00400000' }], dustOk: false, waiting: 0, pending: [], open: false, state: state() };
      st.stage = 'verified';
      return { ok: true, remaining: [], dust: [{ kind: 'rvn', name: 'RVN', amount: '0.00400000' }], dustOk: true, waiting: 0, open: false, state: state() };
    },
    wallet_move_dust_ok: () => { st.dustOk = true; return { dustOk: true }; },
    wallet_move_switch: ({ answers }) => {
      const wrong = [3, 7, 11].filter((p, i) => answers?.[i] !== words[p - 1]);
      if (wrong.length) return { ok: false, wrong };
      // 시험용: 영구 삭제 화면을 보이려고 두고 온 자산($GATE)이 없던 것으로 한다(실제로는 두고 온 자산이 있으면 지우기를 막는다).
      items = items.filter(i => i.state !== 'manual');
      st.stage = 'switched'; st.held = false; return { ok: true, state: state() };
    },
    wallet_move_purge: ({ confirm, oldWords }) => {
      if (confirm !== '옛 지갑을 영원히 지웁니다') throw 'x';
      if (oldWords !== OLD.join(' ')) throw '옛 12단어가 옛 지갑과 맞지 않아요. 옛 단어 종이를 보고 다시 넣어 주세요. 옛 지갑에 추가 암호를 걸었었다면 지울 수 없어요(보관만).';
      st.stage = 'purged'; return { purged: true, state: state() };
    },
    wallet_move_cancel: () => ({ cancelled: true }),
    encryption_state: () => ({ encrypted: false }),
    btc_status: () => ({ account: null, rules: { net: 'main' } }),
    protect_screen: () => null,
  };
  const orig = window.__TAURI_INTERNALS__.invoke;
  const invoke = async (cmd, args) => {
    if (Object.hasOwn(handlers, cmd)) { st.calls.push({ cmd, args: args ? JSON.parse(JSON.stringify(args)) : null }); return handlers[cmd](args || {}); }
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
  return { text: el.textContent.trim().slice(0, 30), lines: tops.size, h: r.height, inside: r.left >= -0.5 && r.right <= innerWidth + .5, visible: r.width > 0 && el.offsetParent !== null };
}));
async function buttonsOk(page, label) {
  for (const g of await geometry(page, '#wmv button')) {
    if (!g.visible) continue;
    assert.ok(g.lines <= 1 && g.inside, `${label}: 단추 글자 한 줄·창 안 ${JSON.stringify(g)}`);
    if (!/linkbtn/.test(g.text)) assert.ok(g.h >= 32, `${label}: 단추 높이 ${JSON.stringify(g)}`);
  }
  for (const g of await geometry(page, '#wmv .wmv-go')) if (g.visible) assert.ok(g.h >= 44 - 0.5, `${label}: 큰 단추 44px ${JSON.stringify(g)}`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label}: 가로 넘침 없음`);
}
const shot = (page, name) => page.screenshot({ path: join(shots, name), fullPage: false });
const fill = (page, sel, v) => page.$eval(sel, (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, v);

async function openPage(width, height) {
  const page = await browser.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', r => (new URL(r.url()).origin === origin && r.method() === 'GET' ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: false });
  await page.evaluateOnNewDocument(installMove, { words: WORDS });
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on') && !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 20000 });
  return { page, errors };
}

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

for (const [w, h] of [[1440, 900], [400, 820]]) {
  test(`${w}px: 지갑 이사 한 바퀴`, async () => {
    const { page, errors } = await openPage(w, h);
    await page.evaluate(() => document.querySelector('nav a[data-page="wallet"]')?.click());
    await page.waitForSelector('#w-move', { visible: true });
    const entry = (await geometry(page, '#w-move'))[0];
    assert.ok(entry.lines === 1 && entry.inside, `입구 단추 한 줄: ${JSON.stringify(entry)}`);
    assert.equal(await page.$$eval('#page-wallet button', bs => bs.filter(b => b.textContent.trim() === '지갑 이사').length), 1, '입구는 한 곳');
    await page.click('#w-move');

    // ① 안내
    await page.waitForSelector('#wmv-begin', { visible: true });
    assert.equal(await page.$eval('#wmv-steps li.now', el => el.textContent), '새 단어');
    await buttonsOk(page, '안내'); await shot(page, `wmove-1-intro-${w}.png`);
    await page.click('#wmv-begin');

    // ① 단어 — 12개 · 번호 · 고르기 막음
    await page.waitForSelector('.wmv-words li', { visible: true });
    assert.deepEqual(await page.$$eval('.wmv-words li', els => els.map(e => e.textContent.trim())), WORDS);
    assert.equal(await page.$eval('.wmv-words', el => getComputedStyle(el).userSelect), 'none');
    await buttonsOk(page, '단어'); await shot(page, `wmove-2-words-${w}.png`);
    await page.click('#wmv-wrote');
    await page.waitForSelector('.wmv-quiz input', { visible: true });
    assert.equal(await page.$$eval('.wmv-words', e => e.length), 0, '묻는 동안 단어는 화면에 없다');
    assert.equal(await page.$$eval('.wmv-quiz input', e => e.length), 12, '12개 전부 묻는다');
    // 틀리면 자리 번호만(맞게 넣은 칸은 그대로)
    for (const [i, v] of WORDS.entries()) await fill(page, `.wmv-quiz label:nth-child(${i + 1}) input`, i === 5 ? 'zoo' : i === 9 ? 'legal' : v);
    await page.click('#wmv-check');
    await page.waitForFunction(() => !document.querySelector('.wmv-say').hidden);
    const wrongMsg = await page.$eval('.wmv-say', el => el.textContent);
    assert.match(wrongMsg, /^6·10번째가 적은 단어와 달라요/);
    assert.ok(!WORDS.slice(0, 12).some(x => wrongMsg.includes(x)), '오류에 단어 없음');
    await shot(page, `wmove-3-quiz-${w}.png`);
    assert.equal(await page.$eval('.wmv-quiz label:nth-child(1) input', el => el.value), WORDS[0], '맞게 넣은 칸은 남는다');
    assert.deepEqual(await page.$$eval('.wmv-quiz input.bad', els => els.map(e => e.dataset.pos)), ['6', '10']);
    // 종이에서 옮겨 적은 12단어를 첫 칸에 붙여 넣으면 칸마다 나뉜다.
    await page.$$eval('.wmv-quiz input', els => els.forEach(e => { e.value = ''; }));
    await page.$eval('.wmv-quiz input', (el, text) => { const dt = new DataTransfer(); dt.setData('text/plain', text); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, WORDS.map((w, i) => `${i + 1}. ${w}`).join('\n'));
    assert.deepEqual(await page.$$eval('.wmv-quiz input', els => els.map(e => e.value)), WORDS);
    await page.click('#wmv-check');

    // ② 요약 — 받는 곳 고정(입력란은 암호 하나뿐) · 수수료 · 이용료 0 · 제한 자산 표시
    await page.waitForSelector('#wmv-run', { visible: true });
    assert.equal(await page.$eval('#wmv-steps li.now', el => el.textContent), '옮기기');
    const inputs = await page.$$eval('#wmv-body input, #wmv-body textarea', els => els.map(e => e.id || e.type));
    assert.deepEqual(inputs, ['wmv-pw'], '받는 주소 입력란 없음');
    const text = await page.$eval('#wmv-body', el => el.innerText);
    assert.match(text, /받는 곳\s*새 지갑/); assert.match(text, /이사 이용료 0/); assert.match(text, /\$GATE[\s\S]*발행자 조건이 있어 옛 지갑에 남겨요/);
    assert.match(text, /PLAYX!/); assert.match(text, /연 적 없음/);
    assert.doesNotMatch(text, /bc1qqsc58|PLATFORM|운영자/);
    await buttonsOk(page, '요약'); await shot(page, `wmove-4-summary-${w}.png`);
    // 틀린 암호 — 그대로 머문다
    await page.type('#wmv-pw', 'nope'); await page.click('#wmv-run');
    await page.waitForFunction(() => /암호가 맞지 않거나/.test(document.querySelector('#wmv-body')?.textContent ?? '') && document.querySelector('#wmv-pw'));
    assert.equal(await page.$eval('#wmv-pw', el => el.value), '', '암호 칸은 비운다');
    assert.equal(await page.$eval('#wmv-steps li.now', el => el.textContent), '옮기기', '요약에 머문다');
    await page.type('#wmv-pw', 'test-only'); await page.click('#wmv-run');
    await page.waitForSelector('.wmv-prog li.s-sending', { visible: true, timeout: 5000 });
    assert.equal(await page.$$eval('#wmv-body input', e => e.length), 0, '보내는 동안 입력칸 없음');
    assert.equal(await page.$eval('#wmv-close', b => b.disabled), true, '보내는 동안 닫기 막힘');
    assert.equal(await page.$('#busybar'), null, '아래 「하는 중」 띠가 겹치지 않는다');
    await shot(page, `wmove-5-progress-${w}.png`);

    // ③ 확인 — 기다림
    await page.waitForFunction(() => /블록에 기록되기를 기다려요/.test(document.querySelector('#wmv-body')?.textContent ?? ''), { timeout: 10000 });
    assert.equal(await page.$eval('#wmv-steps li.now', el => el.textContent), '비었는지 확인');
    assert.equal(await page.$eval('.wmv-sent', el => el.open), true, '기록 기다림이 있으면 펼친다');
    assert.equal(await page.$$eval('.wmv-sent li.s-sent-wait', e => e.length), 2, 'PLAYX·RVN 기록 기다림');
    assert.equal(await page.$$eval('.wmv-sent li.s-sent', e => e.length), 3, '나머지 기록됨');
    assert.match(await page.$eval('#wmv-body', el => el.innerText), /닫거나 앱을 꺼도 괜찮아요/);
    await buttonsOk(page, '기다림'); await shot(page, `wmove-6-waiting-${w}.png`);
    await page.click('#wmv-verify');
    // 먼지 — 금액을 보이고 사람이 확인
    await page.waitForSelector('#wmv-dust', { visible: true });
    assert.match(await page.$eval('.wmv-dust', el => el.innerText), /0\.004\s*RVN/);
    assert.equal(await page.$eval('#wmv-dust', b => b.classList.contains('wmv-go')), true, '두고 감 확인이 주 단추');
    assert.equal(await page.$('#wmv-verify'), null, '할 일 없는 「다시 확인」은 없다');
    await buttonsOk(page, '먼지'); await shot(page, `wmove-7-dust-${w}.png`);
    await page.click('#wmv-dust');

    // ④ 바꾸기 — 3·7·11번째
    await page.waitForSelector('#wmv-switch', { visible: true });
    assert.equal(await page.$eval('#wmv-steps li.now', el => el.textContent), '바꾸기');
    assert.match(await page.$eval('#wmv-body', el => el.innerText), /3·7·11번째/);
    await buttonsOk(page, '바꾸기'); await shot(page, `wmove-8-switch-${w}.png`);
    for (const [i, p] of [3, 7, 11].entries()) await fill(page, `.wmv-quiz label:nth-child(${i + 1}) input`, WORDS[p - 1]);
    await page.click('#wmv-switch');

    // 끝 — 영구 삭제는 접힌 칸, 문장 맞아야 단추
    await page.waitForSelector('#wmv-enc', { visible: true });
    assert.match(await page.$eval('#wmv-body', el => el.innerText), /새 지갑이 기본 지갑이에요/);
    assert.equal(await page.$$eval('#wmv-steps li.did', e => e.length), 4, '단계 모두 끝');
    assert.equal(await page.$eval('.wmv-purge', el => el.open), false);
    await buttonsOk(page, '끝'); await shot(page, `wmove-9-done-${w}.png`);
    await page.click('.wmv-purge summary');
    assert.equal(await page.$eval('#wmv-purge', b => b.disabled), true);
    assert.ok(await page.$eval('#wmv-again-move', b => b.closest('.wmv-purge') === null), '「다시 이사하기」는 빨간 단추 칸 밖');
    const OLD = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'.split(' ');
    // 옛 12단어가 틀리면 지우지 않는다.
    for (let i = 0; i < 12; i++) await fill(page, `.wmv-purge .wmv-quiz label:nth-child(${i + 1}) input`, i === 11 ? 'abandon' : OLD[i]);
    await page.type('#wmv-phrase', '옛 지갑을 영원히 지웁니다');
    assert.equal(await page.$eval('#wmv-purge', b => b.disabled), false);
    await page.click('#wmv-purge');
    await page.waitForFunction(() => /옛 12단어가 옛 지갑과 맞지 않아요/.test(document.querySelector('.wmv-purge .wmv-say')?.textContent ?? ''));
    for (let i = 0; i < 12; i++) await fill(page, `.wmv-purge .wmv-quiz label:nth-child(${i + 1}) input`, OLD[i]);
    await buttonsOk(page, '영구 삭제'); await shot(page, `wmove-10-purge-${w}.png`);
    await page.click('#wmv-purge');
    await page.waitForFunction(() => /지웠어요/.test(document.querySelector('#wmv-body')?.textContent ?? ''));

    // 닫으면 칸·단어가 남지 않는다
    await page.click('#wmv-close');
    assert.equal(await page.$eval('#wmv-body', el => el.childElementCount), 0);
    const calls = await page.evaluate(() => window.__wm.calls.map(c => c.cmd));
    assert.deepEqual(calls.filter(c => c === 'wallet_move_run').length, 2, '틀린 암호 1 + 맞는 암호 1');
    const runArgs = await page.evaluate(() => window.__wm.calls.filter(c => c.cmd === 'wallet_move_run').map(c => Object.keys(c.args)));
    assert.deepEqual(runArgs, [['passphrase', 'words', 'btcOk'], ['passphrase', 'words', 'btcOk']], '화면은 받는 곳·금액을 넘기지 않는다');
    assert.deepEqual(errors, []);
    await page.close();
  });
}
