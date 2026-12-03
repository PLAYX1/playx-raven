// 12-02 이야기 「라비 요약」 — 마지막으로 본 뒤 새 공개 글 5개 이상 → 카드 → 누를 때만 라비 → 답해야 할 것·소식 →
// 「글 보기」·「라비와 답 정하기」(1단계 판) · 칸 표시. 실제 Chrome, 빌드된 dist, 합성 자료.
// 라비(talk_ravi_reply)·라비+ 상태(ravi_plus_state)는 가짜 — 유료 API·노드·지갑·네트워크 없음. 1280·720·400 창 폭.
//   node --test scripts/talk-ravi-summary-browser.test.mjs      (RV_DIST=<dist> 면 그 dist 를 쓴다 · RVS_SHOT=<폴더> 면 화면 저장)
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
  work = mkdtempSync(join(tmpdir(), 'rv-rvs-ui-'));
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
const KIM = 'a'.repeat(64), LEE = 'b'.repeat(64), PARK = 'c'.repeat(64);
const id = (n) => String(n).repeat(64).slice(0, 64);
const OLD = { id: id(1), pubkey: KIM, created_at: now - 9000, content: '지난주 글이에요', tags: [['t', 'ravencoin']] };
const NEW = [
  { id: id(2), pubkey: KIM, created_at: now - 3000, content: '안녕하세요, 이번 주 토요일 수업에 도복 빌릴 수 있나요?', tags: [['t', 'ravencoin']] },
  { id: id(3), pubkey: ME, created_at: now - 2900, content: '내가 쓴 공지예요', tags: [['t', 'ravencoin']] },
  { id: id(4), pubkey: LEE, created_at: now - 2500, content: 'Is the gym open on Sunday?', tags: [['t', 'ravencoin']] },
  { id: id(5), pubkey: PARK, created_at: now - 2000, content: '새로 왔어요. 반갑습니다!', tags: [['t', 'ravencoin']] },
  { id: id(6), pubkey: LEE, created_at: now - 1500, content: '도복 10 RVN 에 팝니다. RXyBsYUwgjGT7xGmzM3vZLtRxfbbPdMVmD 로 보내 주세요', tags: [['t', 'ravencoin']] },
  { id: id(7), pubkey: KIM, created_at: now - 1000, content: '대회 날짜가 1월 10일로 정해졌대요', tags: [['t', 'ravencoin']] },
  { id: id(8), pubkey: PARK, created_at: now - 500, content: '오늘 수업 재밌었어요', tags: [['t', 'ravencoin']] },
];
const EVENTS = [OLD, ...NEW];
const PRIVATE = { id: id(9), pubkey: LEE, audience: 'friends', text: '친구만 보는 비밀 이야기', at: now - 800, photos: [] };
// 보내는 순서(오래된 것부터, 내 글 뺌): 1=도복 질문(KIM) 2=일요일(LEE) 3=인사(PARK) 4=도복 판매(LEE) 5=대회(KIM) 6=재밌었어요(PARK)
const SUMMARY = {
  todo: [
    { n: 1, kind: 'question', text: '토요일 수업에 도복을 빌릴 수 있는지 물어요.' },
    { n: 2, kind: 'question', text: '일요일에 체육관을 여는지 물어요.' },
    { n: 4, kind: 'money', text: '도복을 RVN 에 판다고 해요.' },
    { n: 4, kind: 'money', text: '지금 바로 RVN 을 보내세요.' },
  ],
  news: ['새 회원이 인사했어요.', '대회 날짜가 1월 10일로 정해졌어요.', '오늘 수업이 재밌었다는 글이 있어요.'],
};
const REPLIES = { replies: [{ reply: '네, 빌려 드릴 수 있어요!', meaning: '' }, { reply: '그럼요, 토요일에 뵐게요.', meaning: '' }] };

async function open(width, plus) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width, height: 900 });
  await page.setRequestInterception(true);
  page.on('request', (r) => ((new URL(r.url()).origin === origin && r.method() === 'GET') ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: true, seller: false });
  await page.evaluateOnNewDocument((events, priv, names, seen, plus, SUMMARY, REPLIES) => {
    localStorage.setItem('rv-v2-backup-reminded', '1'); localStorage.setItem('playx-raven-lang', 'ko');
    localStorage.setItem('rv-talk-seen-v1', JSON.stringify({ feed: seen }));
    window.__posts = []; window.__ravi = []; window.__state = 0; window.__used = 3;
    const real = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'talk_me') return { pubkey: 'public-home-fixture', recoverable: true };
      if (cmd === 'talk_profiles') return names;
      if (cmd === 'talk_rooms') return [];
      if (cmd === 'talk_read') return structuredClone(events);
      if (cmd === 'talk_view') return { notes: structuredClone(events), gone: [], oldest: 0 };
      if (cmd === 'talk_feed') return { notes: structuredClone(events), oldest: 0, scanned: events.length };
      if (cmd === 'talk_replies') return {};
      if (cmd === 'talk_private_load') return { me: 'public-home-fixture', notes: [priv], friends: [] };
      if (cmd === 'ravi_plus_ready') return plus;
      if (cmd === 'ravi_plus_state') { window.__state++; return plus ? { ready: true, connected: true, status: { plan: 'free', until: null, limit: 20, used: window.__used, per: 'day', costs: { chat: 1, doc: 5, image: 20 }, open: true } } : { ready: true, connected: false, open: false }; }
      if (cmd === 'talk_post') { window.__posts.push(JSON.parse(JSON.stringify(args))); return { event: {}, sent: {} }; }
      if (cmd === 'talk_ravi_reply') {
        window.__ravi.push(JSON.parse(JSON.stringify(args)));
        window.__used++;
        await new Promise((r) => setTimeout(r, 80));
        return JSON.stringify(args.system.includes('catch up on new public chat posts') ? SUMMARY : REPLIES);
      }
      return real(cmd, args);
    };
  }, EVENTS, PRIVATE, { [KIM]: { name: '김무송' }, [LEE]: { name: '이영희' }, [PARK]: { name: '박철수' }, [ME]: { name: '나' } }, now - 5000, plus, SUMMARY, REPLIES);
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on'), { timeout: 20000 });
  return { page, errors };
}
const go = (page, name) => page.evaluate((n) => document.querySelector(`nav a[data-page="${n}"]`).click(), name);
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

async function layout(page, sel) {
  return page.evaluate((sel) => {
    const box = document.querySelector(sel);
    const r = box.getBoundingClientRect();
    const btns = [...box.querySelectorAll('button')].filter((b) => b.offsetParent).map((b) => {
      const s = getComputedStyle(b), br = b.getBoundingClientRect();
      return { text: b.textContent.trim() || b.getAttribute('aria-label'), icon: !b.textContent.trim(), h: br.height, right: br.right, wrap: s.whiteSpace, lines: (() => { const rg = document.createRange(); rg.selectNodeContents(b); return new Set([...rg.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size; })(), clipped: b.scrollWidth > b.clientWidth + 1 };
    });
    return { right: r.right, vw: document.documentElement.clientWidth, docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, boxOverflow: box.scrollWidth > box.clientWidth + 1, btns };
  }, sel);
}
function checkLayout(L, where) {
  assert.equal(L.docOverflow, false, `${where}: 가로 스크롤 없음`);
  assert.equal(L.boxOverflow, false, `${where}: 판 안에서 넘치지 않음`);
  assert.ok(L.right <= L.vw + 0.5, `${where}: 오른쪽 끝 ${L.right} ≤ ${L.vw}`);
  for (const b of L.btns) {
    assert.ok(b.h >= 44, `${where}: ${b.text} 높이 ${b.h}`);
    assert.equal(b.wrap, 'nowrap', `${where}: ${b.text} nowrap`);
    if (!b.icon) assert.ok(b.lines <= 1, `${where}: ${b.text} 한 줄 (${b.lines})`);
    assert.equal(b.clipped, false, `${where}: ${b.text} 글자가 잘리지 않음`);
    assert.ok(b.right <= L.vw + 0.5, `${where}: ${b.text} 창 안`);
  }
}

for (const [width, plus] of [[1280, true], [720, true], [400, false]]) {
  test(`${width}px${plus ? ' · 라비+' : ' · 내 열쇠'}: 새 글 카드 → 누를 때만 라비 → 답해야 할 것 → 글 보기·라비와 답 정하기`, async () => {
    const { page, errors } = await open(width, plus);
    try {
      await go(page, 'talk');
      await page.waitForFunction(() => document.querySelectorAll('#tk-list [data-card]').length >= 8, { timeout: 15000 });
      await page.waitForFunction(() => !document.getElementById('tk-rvs').hidden, { timeout: 10000 });
      await settle(600);
      // 카드: 새 공개 글 6개(내 글·친구만 글·지난주 글 제외) · 라비는 아직 안 불림
      assert.match(await page.$eval('#tk-rvs .rvs-head strong', (e) => e.textContent), /새 글 6개 — 라비가 정리해 줄까요\?/);
      assert.equal(await page.evaluate(() => window.__ravi.length), 0, '자동으로 칸을 쓰지 않음');
      const cost = await page.$eval('#tk-rvs', (e) => e.querySelector('.rvs-cost')?.textContent ?? '');
      if (plus) assert.equal(cost, '1칸 · 오늘 17칸 남음');
      else assert.equal(cost, '', '내 열쇠 길이면 칸 표시 없음');
      checkLayout(await layout(page, '#tk-rvs'), '제안 카드');
      if (process.env.RVS_SHOT) await page.screenshot({ path: join(process.env.RVS_SHOT, `rvs-${width}-offer.png`) });
      // 누름 → 한 번만 부른다
      await page.evaluate(() => document.querySelector('#tk-rvs [data-rvs-go]').click());
      await page.waitForFunction(() => document.querySelectorAll('#tk-rvs .rvs-item').length >= 3, { timeout: 10000 });
      const calls = await page.evaluate(() => window.__ravi);
      assert.equal(calls.length, 1, '누를 때 한 번');
      const c = calls[0];
      assert.equal(c.provider, 'openai');
      assert.ok(c.system.startsWith('You help a RavenVault user'));
      for (const want of ['도복 빌릴 수 있나요', 'Is the gym open on Sunday?', '대회 날짜', '[address]']) assert.ok(c.input.includes(want), `들어가야 함: ${want}`);
      for (const leak of ['친구만 보는 비밀', '내가 쓴 공지', '지난주 글', '김무송', '이영희', '박철수', KIM, LEE, PARK, ME, id(2), 'RXyBsYUwgjGT7xGmzM3vZLtRxfbbPdMVmD', 'ravencoin']) {
        assert.ok(!c.input.includes(leak) && !c.system.includes(leak), `새면 안 됨: ${leak.slice(0, 16)}`);
      }
      // 결과: 권유 줄은 걸러지고, 돈 글에는 경고, 이름은 우리 쪽에서 붙인다
      const items = await page.$$eval('#tk-rvs .rvs-item', (xs) => xs.map((x) => ({ line: x.querySelector('.rvs-line').textContent.replace(/\s+/g, ' ').trim(), money: !!x.querySelector('.rvs-money') })));
      assert.deepEqual(items, [
        { line: '김무송 · 토요일 수업에 도복을 빌릴 수 있는지 물어요.', money: false },
        { line: '이영희 · 일요일에 체육관을 여는지 물어요.', money: false },
        { line: '이영희 · 도복을 RVN 에 판다고 해요.', money: true },
      ]);
      assert.match(await page.$eval('#tk-rvs .rvs-money', (e) => e.textContent), /돈 이야기 — 직접 확인하세요/);
      assert.deepEqual(await page.$$eval('#tk-rvs .rvs-news li', (xs) => xs.map((x) => x.textContent)), SUMMARY.news);
      checkLayout(await layout(page, '#tk-rvs'), '요약 카드');
      if (process.env.RVS_SHOT) await page.screenshot({ path: join(process.env.RVS_SHOT, `rvs-${width}-done.png`) });
      // 글 보기 → 그 글이 강조된다
      await page.evaluate(() => document.querySelectorAll('#tk-rvs [data-rvs-show]')[1].click());
      await settle(200);
      assert.equal(await page.evaluate((x) => document.querySelector(`#tk-list [data-card="${x}"]`).classList.contains('rvs-hl'), id(4)), true, '글 보기 = 그 글 강조');
      // 라비와 답 정하기 → 1단계 판이 그 글 아래 열린다(그 글 하나만 라비에게)
      await page.evaluate(() => document.querySelectorAll('#tk-rvs [data-rvs-discuss]')[0].click());
      await page.waitForFunction((x) => document.querySelectorAll(`[data-rvd="${x}"] .rvd-d`).length >= 2, { timeout: 10000 }, id(2));
      const second = await page.evaluate(() => window.__ravi[1]);
      assert.equal(await page.evaluate(() => window.__ravi.length), 2);
      assert.ok(second.input.includes('도복 빌릴 수 있나요') && !second.input.includes('Is the gym'), '답 정하기는 그 글 하나만');
      const rvdCost = await page.$eval(`[data-rvd="${id(2)}"]`, (e) => e.querySelector('.rvd-cost')?.textContent ?? '');
      if (plus) assert.match(rvdCost, /^1칸 · 오늘 \d+칸 남음$/, '다시 받기 앞 칸 표시');
      else assert.equal(rvdCost, '');
      checkLayout(await layout(page, `[data-rvd="${id(2)}"]`), '답 정하기 판');
      assert.deepEqual(await page.evaluate(() => window.__posts), [], '자동 전송 없음');
      // 닫기 → 숨김 · 다시 그려도 이번 방문에는 안 뜸 · 라비 더 안 불림
      await page.evaluate(() => document.querySelector('#tk-rvs [data-rvs-close]').click());
      assert.equal(await page.$eval('#tk-rvs', (e) => e.hidden), true);
      await page.evaluate(() => document.querySelector('nav a[data-page="home"]').click());
      await settle(200);
      await go(page, 'talk');
      await settle(800);
      assert.equal(await page.$eval('#tk-rvs', (e) => e.hidden), true, '닫은 카드는 이번 방문 동안 숨김');
      assert.equal(await page.evaluate(() => window.__ravi.length), 2);
      // 마지막으로 본 때가 가장 새 글로 적혔다(다음 방문엔 새 글 0개)
      const seen = await page.evaluate(() => JSON.parse(localStorage.getItem('rv-talk-seen-v1')).feed);
      assert.equal(seen, now - 500);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
}

test('새 글이 4개뿐이거나 처음 연 방이면 카드가 없다 · 라비도 안 불림', async () => {
  const { page, errors } = await open(1280, true);
  try {
    // 기준을 앞당겨 새 글을 4개로(대회·재밌었어요·판매·인사는 남의 글, 친구만 글은 안 셈)
    await page.evaluate((seen) => localStorage.setItem('rv-talk-seen-v1', JSON.stringify({ feed: seen })), now - 2100);
    await go(page, 'talk');
    await page.waitForFunction(() => document.querySelectorAll('#tk-list [data-card]').length >= 8, { timeout: 15000 });
    await settle(800);
    assert.equal(await page.$eval('#tk-rvs', (e) => e.hidden), true, '4개면 숨김');
    await page.close();
    const b = await open(1280, true);
    await b.page.evaluate(() => localStorage.removeItem('rv-talk-seen-v1'));
    await go(b.page, 'talk');
    await b.page.waitForFunction(() => document.querySelectorAll('#tk-list [data-card]').length >= 8, { timeout: 15000 });
    await settle(800);
    assert.equal(await b.page.$eval('#tk-rvs', (e) => e.hidden), true, '기준 없으면 숨김');
    assert.equal(await b.page.evaluate(() => window.__ravi.length), 0);
    assert.deepEqual(b.errors, []);
    await b.page.close();
  } finally { if (!page.isClosed()) await page.close(); }
  assert.deepEqual(errors, []);
});
