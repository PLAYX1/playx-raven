// 11-30 「내 얼굴을 누르면 내 프로필」(카톡처럼) — 사진·이름·한 줄 소개를 한 창에서 바꾼다(src/talk-profile-sheet.ts).
// 실제 Chrome, 빌드된 dist, 합성 자료. 노드·지갑·네트워크 없음.
//   node --test scripts/talk-my-profile-browser.test.mjs      (RV_DIST=<dist> 면 그 dist 를 쓴다)
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..');
let work, dist, server, origin, browser;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-myprofile-'));
  if (process.env.RV_DIST && existsSync(join(process.env.RV_DIST, 'index.html'))) dist = process.env.RV_DIST;
  else {
    dist = join(work, 'dist');
    execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  }
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webp': 'image/webp', '.json': 'application/json' };
  server = createServer(async (req, res) => {
    try {
      const path = resolve(dist, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (path !== dist && !path.startsWith(dist + sep)) throw Error('path');
      const file = path === dist ? join(dist, 'index.html') : path;
      if (!(await stat(file)).isFile()) throw Error('file');
      res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' }); res.end(await readFile(file));
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: join(work, 'profile'), args: ['--no-first-run', '--disable-background-networking'] });
});
after(async () => { await browser?.close(); server?.close(); if (work) rmSync(work, { recursive: true, force: true }); });

const ME = 'public-home-fixture';
const now = 1791500400;
const EVENTS = [
  { id: 'm1', pubkey: 'pk-kim', created_at: now - 3000, content: '안녕하세요', tags: [['t', 'ravencoin']] },
  { id: 'm2', pubkey: ME, created_at: now - 2600, content: '네, 오세요.', tags: [['t', 'ravencoin']] },
];

async function open({ width = 1440, locked = false } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width, height: 900 });
  await page.setRequestInterception(true);
  page.on('request', (r) => ((new URL(r.url()).origin === origin && r.method() === 'GET') ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: true, seller: false });
  await page.evaluateOnNewDocument((events, locked) => {
    localStorage.setItem('rv-v2-backup-reminded', '1'); localStorage.setItem('playx-raven-lang', 'ko');
    window.__sets = [];
    const profiles = { 'pk-kim': { name: '김무송' }, 'public-home-fixture': { name: '도윤', about: '주짓수 좋아요', picture: '' } };
    const real = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'talk_me') return { pubkey: 'public-home-fixture', recoverable: true };
      if (cmd === 'talk_profiles') return structuredClone(profiles);
      if (cmd === 'talk_rooms') return [];
      if (cmd === 'talk_read') return structuredClone(events);
      if (cmd === 'talk_view') return { notes: structuredClone(events), gone: [], oldest: 0 };
      if (cmd === 'talk_feed') return { notes: structuredClone(events), oldest: 0 };
      if (cmd === 'talk_profile_set') {
        window.__sets.push(JSON.parse(JSON.stringify(args)));
        if (locked) throw '[SEED_LOCKED] 지갑이 잠겨 있습니다.';
        profiles['public-home-fixture'] = { name: args.name, about: args.about, picture: args.picture };
        return { id: 'ev-' + window.__sets.length, content: JSON.stringify({ name: args.name, about: args.about }) };
      }
      return real(cmd, args);
    };
  }, EVENTS, locked);
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on'), { timeout: 20000 });
  await page.evaluate(() => document.querySelector('nav a[data-page="talk"]').click());
  await page.waitForFunction(() => document.querySelectorAll('#tk-list .bub').length >= 2, { timeout: 15000 });
  return { page, errors };
}
const sheetOpen = (page) => page.evaluate(() => { const w = document.getElementById('tk-mysheet'); return !!w && !w.hidden; });

test('내 얼굴을 누르면 내 프로필 창 — 이름·소개가 채워져 있고, 저장하면 서명된 이름표가 올라가고 화면이 바뀐다', async () => {
  const { page, errors } = await open();
  try {
    assert.equal(await sheetOpen(page), false);
    await page.evaluate(() => document.querySelector('#tk-list .fav[data-my-profile]').click());
    assert.equal(await sheetOpen(page), true, '내 얼굴 → 창');
    assert.equal(await page.$eval('#tk-my-name', (e) => e.value), '도윤');
    assert.equal(await page.$eval('#tk-my-about', (e) => e.value), '주짓수 좋아요');
    assert.equal(await page.$eval('#tk-mysheet .tk-my-av', (e) => e.dataset.initial), '도');
    await page.$eval('#tk-my-name', (e) => { e.value = ''; });
    await page.type('#tk-my-name', '도윤경');
    await page.$eval('#tk-my-about', (e) => { e.value = ''; });
    await page.type('#tk-my-about', '매일 운동');
    await page.click('#tk-mysheet [data-my="save"]');
    await page.waitForFunction(() => window.__sets.length === 1);
    assert.deepEqual(await page.evaluate(() => window.__sets[0]), { name: '도윤경', about: '매일 운동', picture: '' });
    await page.waitForFunction(() => /프로필을 저장했어요/.test(document.querySelector('#tk-mysheet .tk-ls-say').textContent));
    await page.waitForFunction(() => document.getElementById('tk-mysheet').hidden, { timeout: 3000 });
    await page.waitForFunction(() => /도윤경/.test(document.getElementById('tk-me').textContent), { timeout: 5000 });
    // 머리줄의 내 이름도 같은 창을 연다.
    await page.evaluate(() => document.getElementById('tk-me').click());
    assert.equal(await sheetOpen(page), true, '머리줄 내 이름 → 창');
    assert.equal(await page.$eval('#tk-my-name', (e) => e.value), '도윤경');
    await page.keyboard.press('Escape');
    assert.equal(await sheetOpen(page), false, 'Esc 로 닫힘');
    // 「더 보기」의 「내 프로필」 단추도 같은 창(두 길 없음). 「이름표 그림」 단추는 이 창으로 합쳤다.
    assert.equal(await page.$('#tk-picture'), null);
    await page.evaluate(() => document.getElementById('tk-name').click());
    assert.equal(await sheetOpen(page), true);
    // 바뀐 것 없이 저장 → 올리지 않는다.
    await page.click('#tk-mysheet [data-my="save"]');
    assert.match(await page.$eval('#tk-mysheet .tk-ls-say', (e) => e.textContent), /바뀐 것이 없어요/);
    assert.equal(await page.evaluate(() => window.__sets.length), 1);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('남의 얼굴·이름을 누르면 내 창이 아니라 그 분 정보 칸(기존 그대로)', async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate(() => document.querySelector('#tk-list .fname[data-person="pk-kim"]').click());
    assert.equal(await sheetOpen(page), false);
    assert.equal(await page.$eval('#rv-person-name', (e) => e.textContent), '김무송');
    // 내 이름을 누르면 내 창.
    await page.evaluate(() => document.querySelector('#tk-list .fname[data-person="public-home-fixture"]').click());
    assert.equal(await sheetOpen(page), true);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('지갑이 잠겨 서명 못 하면 정직한 한 줄 — 「저장했어요」라고 하지 않는다', async () => {
  const { page } = await open({ locked: true });
  try {
    await page.evaluate(() => document.querySelector('#tk-list .fav[data-my-profile]').click());
    await page.type('#tk-my-name', '2');
    await page.click('#tk-mysheet [data-my="save"]');
    await page.waitForFunction(() => window.__sets.length === 1);
    await page.waitForFunction(() => /지갑이 잠겨/.test(document.querySelector('#tk-mysheet .tk-ls-say').textContent));
    const say = await page.$eval('#tk-mysheet .tk-ls-say', (e) => e.textContent);
    assert.doesNotMatch(say, /SEED_|저장했어요/);
    assert.equal(await sheetOpen(page), true, '창은 열린 채로');
  } finally { await page.close(); }
});

test('창 작게(400px)에서도 창이 화면 안·단추 글자 한 줄', async () => {
  const { page, errors } = await open({ width: 400 });
  try {
    await page.evaluate(() => document.querySelector('#tk-list .fav[data-my-profile]').click());
    assert.equal(await sheetOpen(page), true);
    const m = await page.evaluate(() => {
      const box = document.querySelector('#tk-mysheet .tk-lsheet').getBoundingClientRect();
      const btns = [...document.querySelectorAll('#tk-mysheet button')].map((b) => { const r = b.getBoundingClientRect(); const lh = parseFloat(getComputedStyle(b).lineHeight) || parseFloat(getComputedStyle(b).fontSize) * 1.4; return { text: b.textContent.trim(), lines: Math.round((b.scrollHeight - parseFloat(getComputedStyle(b).paddingTop) - parseFloat(getComputedStyle(b).paddingBottom)) / lh), right: r.right }; });
      return { left: box.left, right: box.right, vw: innerWidth, btns };
    });
    assert.ok(m.left >= 0 && m.right <= m.vw, `창이 화면 안 ${JSON.stringify(m)}`);
    for (const b of m.btns.filter((b) => b.text && b.text !== '사진 바꾸기')) assert.ok(b.right <= m.vw, `단추 화면 안 ${b.text}`);
    const nowrap = await page.$$eval('#tk-mysheet button', (bs) => bs.every((b) => getComputedStyle(b.querySelector('.tk-my-cam') || b).whiteSpace === 'nowrap'));
    assert.ok(nowrap, '단추 글자 두 줄 금지');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});
