// 12-02 이야기 「라비와 답 정하기」 — 남의 글 ⋯ → 라비 초안 3개 → 「더 짧게」로 다시 받기 → 답글 칸에 넣기(보내지 않음).
// 실제 Chrome, 빌드된 dist, 합성 자료. 라비(talk_ravi_reply)는 가짜 — 유료 API·노드·지갑·네트워크 없음. 1280·720·400 창 폭.
//   node --test scripts/talk-ravi-discuss-browser.test.mjs      (RV_DIST=<dist> 면 그 dist 를 쓴다)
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
  work = mkdtempSync(join(tmpdir(), 'rv-090-ui-'));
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
const KIM = 'a'.repeat(64), LEE = 'b'.repeat(64);
const MSG = '안녕하세요, 이번 주 토요일 수업에 도복 빌릴 수 있나요?';
const EVENTS = [
  { id: '1'.repeat(64), pubkey: KIM, created_at: now - 3000, content: MSG, tags: [['t', 'ravencoin']] },
  { id: '2'.repeat(64), pubkey: ME, created_at: now - 2600, content: '내 글이에요', tags: [['t', 'ravencoin']] },
  { id: '3'.repeat(64), pubkey: LEE, created_at: now - 1000, content: 'Is the gym open on Sunday?', tags: [['t', 'ravencoin']] },
];
const FIRST = { replies: [
  { reply: '네, 빌려 드릴 수 있어요! 사이즈만 알려 주세요.', meaning: '' },
  { reply: '그럼요, 토요일에 뵐게요.', meaning: '' },
  { reply: 'RVN 10개 먼저 보내 주세요', meaning: '' },
] };
const SHORT = { replies: [{ reply: '네, 됩니다!', meaning: '' }, { reply: '그럼요!', meaning: '' }, { reply: '오세요!', meaning: '' }] };

async function open(width) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width, height: 900 });
  await page.setRequestInterception(true);
  page.on('request', (r) => ((new URL(r.url()).origin === origin && r.method() === 'GET') ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: true, seller: false });
  await page.evaluateOnNewDocument((events, KIM, LEE, ME, FIRST, SHORT) => {
    localStorage.setItem('rv-v2-backup-reminded', '1'); localStorage.setItem('playx-raven-lang', 'ko');
    window.__posts = []; window.__ravi = [];
    const real = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'talk_me') return { pubkey: ME, recoverable: true };
      if (cmd === 'talk_profiles') return { [KIM]: { name: '김무송' }, [LEE]: { name: '이영희' }, [ME]: { name: '나' } };
      if (cmd === 'talk_rooms') return [];
      if (cmd === 'talk_read') return structuredClone(events);
      if (cmd === 'talk_view') return { notes: structuredClone(events), gone: [], oldest: 0 };
      if (cmd === 'talk_feed') return { notes: structuredClone(events), oldest: 0, scanned: events.length };
      if (cmd === 'talk_replies') return {};
      if (cmd === 'talk_post') { window.__posts.push(JSON.parse(JSON.stringify(args))); return { event: {}, sent: {} }; }
      if (cmd === 'talk_ravi_reply') {
        window.__ravi.push(JSON.parse(JSON.stringify(args)));
        await new Promise((r) => setTimeout(r, 80));
        return JSON.stringify(window.__ravi.length === 1 ? FIRST : SHORT);
      }
      return real(cmd, args);
    };
  }, EVENTS, KIM, LEE, ME, FIRST, SHORT);
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on'), { timeout: 20000 });
  return { page, errors };
}
const go = (page, name) => page.evaluate((n) => document.querySelector(`nav a[data-page="${n}"]`).click(), name);
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const ID = '1'.repeat(64);

async function layout(page) {
  return page.evaluate((id) => {
    const box = document.querySelector(`[data-rvd="${id}"]`);
    const r = box.getBoundingClientRect();
    const btns = [...box.querySelectorAll('button')].filter((b) => b.offsetParent).map((b) => {
      const s = getComputedStyle(b), br = b.getBoundingClientRect();
      return { text: b.textContent.trim() || b.getAttribute('aria-label'), icon: !b.textContent.trim(), h: br.height, w: br.width, right: br.right, wrap: s.whiteSpace, lines: (() => { const rg = document.createRange(); rg.selectNodeContents(b); return new Set([...rg.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size; })(), clipped: b.scrollWidth > b.clientWidth + 1 };
    });
    return { left: r.left, right: r.right, vw: document.documentElement.clientWidth, docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, boxOverflow: box.scrollWidth > box.clientWidth + 1, btns };
  }, ID);
}

for (const width of [1280, 720, 400]) {
  test(`${width}px: 남의 글 ⋯ → 라비 초안 → 더 짧게 → 답글 칸에 넣기 · 보내지 않음`, async () => {
    const { page, errors } = await open(width);
    try {
      await go(page, 'talk');
      await page.waitForFunction(() => document.querySelectorAll('#tk-list [data-say]').length >= 3, { timeout: 15000 });
      // 내 글에는 단추가 없다
      assert.equal(await page.$(`#tk-list [data-rvd-open="${'2'.repeat(64)}"]`), null, '내 글에는 없음');
      assert.equal(await page.$(`#tk-list [data-rvd="${'2'.repeat(64)}"]`), null);
      await page.evaluate((id) => document.querySelector(`#tk-list [data-more="${id}"]`).click(), ID);
      await page.evaluate((id) => document.querySelector(`#tk-list [data-rvd-open="${id}"]`).click(), ID);
      await page.waitForFunction((id) => document.querySelectorAll(`[data-rvd="${id}"] .rvd-d`).length >= 2, { timeout: 10000 }, ID);
      const calls = await page.evaluate(() => window.__ravi);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].provider, 'openai');
      assert.ok(calls[0].input.includes(MSG));
      for (const leak of ['김무송', '이영희', 'Is the gym', '내 글이에요', 'ravencoin', ME, KIM]) assert.ok(!calls[0].input.includes(leak) && !calls[0].system.includes(leak), `새면 안 됨: ${leak}`);
      const drafts = await page.$$eval(`[data-rvd="${ID}"] .rvd-reply`, (x) => x.map((e) => e.textContent));
      assert.deepEqual(drafts, ['네, 빌려 드릴 수 있어요! 사이즈만 알려 주세요.', '그럼요, 토요일에 뵐게요.'], '돈 초안은 걸러진다');
      // 모양: 단추 44px 이상·한 줄·판이 창 밖으로 안 나감
      const L = await layout(page);
      assert.equal(L.docOverflow, false, '가로 스크롤 없음');
      assert.equal(L.boxOverflow, false, '판 안에서 넘치지 않음');
      assert.ok(L.right <= L.vw + 0.5, `판 오른쪽 끝 ${L.right} ≤ ${L.vw}`);
      for (const b of L.btns) {
        assert.ok(b.h >= 44, `${b.text} 높이 ${b.h}`);
        assert.equal(b.wrap, 'nowrap', `${b.text} nowrap`);
        if (!b.icon) assert.ok(b.lines <= 1, `${b.text} 한 줄 (${b.lines})`);
        assert.equal(b.clipped, false, `${b.text} 글자가 잘리지 않음`);
        assert.ok(b.right <= L.vw + 0.5, `${b.text} 창 안`);
      }
      // 판이 펼쳐진 채 글 목록이 다시 그려져도(옛 글 더 불러오기 등) 읽던 자리가 맨 위로 튀지 않는다
      const kept = await page.evaluate(async () => {
        const c = document.querySelector('#page-talk .chat');
        const want = Math.min(300, c.scrollHeight - c.clientHeight);
        c.scrollTop = want; await new Promise((r) => setTimeout(r, 500));
        return { want, now: c.scrollTop };
      });
      assert.ok(kept.now >= kept.want - 40, `자리 유지 ${JSON.stringify(kept)}`);
      // 더 짧게 → 두 번째 요청에 내 말·앞 초안이 들어간다
      await page.evaluate((id) => document.querySelector(`[data-rvd="${id}"] [data-rvd-quick="더 짧게"]`).click(), ID);
      await page.waitForFunction((id) => document.querySelector(`[data-rvd="${id}"] .rvd-reply`)?.textContent === '네, 됩니다!', { timeout: 10000 }, ID);
      const second = await page.evaluate(() => window.__ravi[1]);
      assert.ok(second.input.includes('<request latest="yes">\n더 짧게\n</request>'));
      assert.ok(second.input.includes('네, 빌려 드릴 수 있어요!'));
      assert.ok(!second.input.includes('RVN 10개'), '걸러진 초안은 다시 보내지 않는다');
      if (process.env.RVD_SHOT) { await page.evaluate((id) => document.querySelector(`[data-rvd="${id}"]`).scrollIntoView({ block: 'center' }), ID); await page.screenshot({ path: join(process.env.RVD_SHOT, `rvd-${width}.png`) }); await page.evaluate((id) => document.querySelector(`[data-rvd="${id}"] form`).scrollIntoView({ block: 'end' }), ID); await page.screenshot({ path: join(process.env.RVD_SHOT, `rvd-${width}-b.png`) }); }
      assert.equal(await page.$eval(`[data-rvd="${ID}"] .rvd-said`, (e) => e.textContent.replace(/\s+/g, ' ').trim()), '내 말 · 더 짧게');
      // 적어서 다시 받기 — 개인정보처럼 보이면 안 보낸다
      await page.type(`[data-rvd="${ID}"] [data-rvd-input]`, '010-1234-5678 로 연락 달라고');
      await page.evaluate((id) => document.querySelector(`[data-rvd="${id}"] form`).requestSubmit(), ID);
      await settle(150);
      assert.equal(await page.evaluate(() => window.__ravi.length), 2, '개인정보 말은 라비에게 안 감 ' + JSON.stringify(await page.evaluate(() => window.__ravi[2]?.input)));
      assert.match(await page.$eval(`[data-rvd="${ID}"] .rvd-err`, (e) => e.textContent), /보내지 않았어요/);
      // 넣기: 쓰던 글이 있으면 바꾸고 되돌리기가 생긴다 · 보내지 않는다
      await page.evaluate(() => { const t = document.getElementById('tk-text'); t.value = '쓰던 글'; t.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.evaluate((id) => document.querySelector(`[data-rvd="${id}"] [data-rvd-pick="1"]`).click(), ID);
      await settle(200);
      assert.equal(await page.$eval('#tk-text', (t) => t.value), '그럼요!');
      assert.equal(await page.$eval('#tk-replybar', (b) => b.hidden), false, '답글 대상이 정해짐');
      assert.match(await page.$eval('#tk-replytext', (e) => e.textContent), /김무송에게 답장/);
      assert.deepEqual(await page.evaluate(() => window.__posts), [], '자동 전송 없음');
      // 다른 초안으로 바꿔도 되돌리기는 「쓰던 글」
      await page.evaluate((id) => document.querySelector(`[data-rvd="${id}"] [data-rvd-pick="0"]`).click(), ID);
      await settle(100);
      await page.evaluate((id) => document.querySelector(`[data-rvd="${id}"] [data-rvd-undo]`).click(), ID);
      await settle(100);
      assert.equal(await page.$eval('#tk-text', (t) => t.value), '쓰던 글');
      // 글 목록이 다시 그려져도 판이 남는다
      await page.evaluate(() => document.querySelector('nav a[data-page="home"]').click());
      await settle(200);
      await go(page, 'talk');
      await page.waitForFunction((id) => document.querySelectorAll(`[data-rvd="${id}"] .rvd-d`).length === 3, { timeout: 10000 }, ID);
      // 닫기
      await page.evaluate((id) => document.querySelector(`[data-rvd="${id}"] [data-rvd-close]`).click(), ID);
      assert.equal(await page.$eval(`[data-rvd="${ID}"]`, (e) => e.hidden), true);
      assert.deepEqual(await page.evaluate(() => window.__posts), []);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
}
