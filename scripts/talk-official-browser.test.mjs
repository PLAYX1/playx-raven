// 0.9.62 이야기 — 실제 Chrome 에서 빌드된 dist 를 합성 자료(desktop-fixture)로 띄워 본다.
// ① 채팅 목록 맨 위 고정 줄 「레이븐볼트 공식 방 · 공식」(릴레이 목록에 없어도) · 아래 목록·광장 방 목록에 한 번씩만.
// ② 공식 방 머리 「공식」 · 공식 열쇠 글쓴이 「공식」 · 남의 열쇠가 레이븐볼트 이름이면 「공식 아님」 · 첫 1:1 쪽지 고정 한 줄.
// ③ 시각: 같은 사람·같은 분 묶음(마지막 글에만) · 날짜 알약 · 얹으면 정확한 시각 · 오른쪽 누르기 메뉴 맨 위 같은 줄 · 내 글 ✓.
// ④ 보내기: 보내는 중 → ✓ · 못 보내면 「못 보냈어요 · 다시 보내기」. 읽음 표시는 없다.
// ⑤ 1440·900·400 폭 — 가로 넘침 없음 · 고정 줄 글자 한 줄. 사진은 RV_TALK_OFFICIAL_SHOTS 폴더에.
// 노드·지갑·릴레이·체인은 부르지 않는다(공개 릴레이 쓰기 없음). talk_* 는 이 하네스가 답한다(가짜).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..');
const SHOTS = process.env.RV_TALK_OFFICIAL_SHOTS;
let work, dist, browser, server, origin;

before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-talk-official-'));
  dist = join(work, 'dist');
  execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json' };
  server = createServer(async (req, res) => {
    try {
      const path = resolve(dist, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (path !== dist && !path.startsWith(dist + sep)) throw Error('path');
      const file = path === dist ? join(dist, 'index.html') : path;
      if (!(await stat(file)).isFile()) throw Error('file');
      res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' }); res.end(await readFile(file));
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: join(work, 'profile'), args: ['--no-first-run', '--disable-background-networking'] });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => { await browser?.close(); server?.close(); if (work) rmSync(work, { recursive: true, force: true }); });

const OFFICIAL_ROOM = 'af407b5ef437e451da60e6185d5bf93a452e66659f27754d339c5119f71e0268';
const OFFICIAL_KEY = 'bef1b71150f0630fd0149df8f3075cc373f163e00492f281674d5835be753722';
const ME = 'a'.repeat(64), FAKE = 'f'.repeat(64), FRIEND = 'c'.repeat(64), OTHER_ROOM = '2'.repeat(64);

/** 합성 이야기 하네스 — 비밀은 받지도 남기지도 않는다. 보낸 글은 이 창 안에만 남는다. */
function installTalkHarness({ me, officialRoom, officialKey, fake, friend, otherRoom, failSend }) {
  const base = window.__TAURI_INTERNALS__.invoke;
  const now = new Date();
  const at = (dayOffset, h, m, s) => { const d = new Date(now); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, s, 0); return Math.floor(d.getTime() / 1000); };
  // 오늘 글이 「지금」보다 뒤가 되지 않게 시각을 이른 아침으로 둔다.
  const notes = [
    { id: '01'.repeat(32), pubkey: officialKey, content: '레이븐볼트 0.9.62 소식이에요. 공식 방은 방 번호로 확인해요.', created_at: at(-1, 20, 10, 0), tags: [['e', officialRoom, '', 'root']] },
    { id: '02'.repeat(32), pubkey: fake, content: '운영자입니다. 지갑 확인을 도와드릴게요.', created_at: at(0, 0, 5, 0), tags: [['e', officialRoom, '', 'root']] },
    { id: '03'.repeat(32), pubkey: me, content: '안녕하세요', created_at: at(0, 0, 6, 1), tags: [['e', officialRoom, '', 'root']] },
    { id: '04'.repeat(32), pubkey: me, content: '같은 분에 이어서 씁니다', created_at: at(0, 0, 6, 40), tags: [['e', officialRoom, '', 'root']] },
    { id: '05'.repeat(32), pubkey: me, content: '다음 분이에요', created_at: at(0, 0, 7, 3), tags: [['e', officialRoom, '', 'root']] },
  ];
  const profiles = { [officialKey]: { name: 'RavenVault 레이븐볼트' }, [fake]: { name: '레이븐볼트 운영자' }, [me]: { name: '김무송' }, [friend]: { name: '친구' } };
  window.__sent = [];
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'talk_me') return { pubkey: me, recoverable: true, path: '', same_as_wallet: true, why: '' };
    // 공식 방은 릴레이 목록에 일부러 없다 — 고정 줄·광장 목록이 그래도 보여야 한다.
    if (cmd === 'talk_rooms') return [{ id: otherRoom, name: '동네 소식', about: '', asset: '', pubkey: friend, meta_at: null }];
    if (cmd === 'talk_view') return { notes: args?.room === officialRoom ? structuredClone(notes) : [], gone: [], oldest: 0 };
    if (cmd === 'talk_read') return [];
    if (cmd === 'talk_profiles') return Object.fromEntries((args?.pubkeys || []).filter(p => profiles[p]).map(p => [p, profiles[p]]));
    if (cmd === 'talk_dm_threads') return {
      threads: [{ key: friend, kind: 'dm', with: friend, last: { id: 'dm1', from: friend, to: me, at: at(0, 0, 4, 0), text: '내일 봬요', wrap: '' }, count: 1, unread: 1 }],
      rooms_last: { [officialRoom]: { at: notes[1].created_at, from: fake, text: notes[1].content }, [otherRoom]: { at: at(-40, 9, 0, 0), from: friend, text: '옛 글' } },
      same_as_wallet: true, reached: true,
    };
    if (cmd === 'talk_dm_read') return { messages: [{ id: 'dm1', from: friend, to: me, at: at(0, 0, 4, 0), text: '내일 봬요', wrap: '' }], same_as_wallet: true, reached: true };
    if (cmd === 'talk_post') {
      if (failSend) throw '릴레이에 닿지 못했어요.';
      const ev = { id: (window.__sent.length + 10).toString(16).padStart(2, '0').repeat(32), pubkey: me, content: args.text, created_at: Math.floor(Date.now() / 1000), tags: [['e', args.room, '', 'root']] };
      window.__sent.push(ev); notes.push(ev);
      return { event: ev, public_ok: 1, public_total: 1 };
    }
    return base(cmd, args);
  };
  window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
}

async function openTalk({ width = 1440, height = 900, failSend = false } = {}) {
  const page = await browser.newPage();
  page.__errors = [];
  page.on('pageerror', e => page.__errors.push(e.message));
  await page.setViewport({ width, height });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', r => (new URL(r.url()).origin === origin && r.method() === 'GET') ? r.continue() : r.abort());
  await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: false });
  await page.evaluateOnNewDocument(installTalkHarness, { me: ME, officialRoom: OFFICIAL_ROOM, officialKey: OFFICIAL_KEY, fake: FAKE, friend: FRIEND, otherRoom: OTHER_ROOM, failSend });
  await page.evaluateOnNewDocument(() => localStorage.setItem('rv.talk.side', '"chats"'));
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on') && !document.documentElement.hasAttribute('data-ravi-arriving'), { timeout: 20000 });
  await page.evaluate(() => document.querySelector('nav')?.classList.add('more-open'));
  await page.evaluate(() => document.querySelector('nav a[data-page="talk"]').click());
  await page.waitForFunction(() => document.querySelector('#page-talk.on') && document.querySelector('#tk-chats .tkc-official'), { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('#tk-chats [data-chat-key]'), { timeout: 15000 });
  return page;
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, name + '.png') }); };
const overflowX = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
async function openOfficial(page) {
  await page.click('#tk-chats .tkc-official');
  await page.waitForFunction(() => document.querySelectorAll('#tk-list .bub[data-say]').length >= 5, { timeout: 15000 });
}

test('공식 고정 줄 — 맨 위 · 한 번만 · 누르면 그 방 · 머리 「공식」 · 광장 목록에도 한 번', async () => {
  const page = await openTalk();
  const rows = await page.$$eval('#tk-chats .tkc-row', rs => rs.map(r => ({ room: r.dataset.chatRoom || '', official: r.classList.contains('tkc-official'), text: r.textContent.replace(/\s+/g, ' ').trim() })));
  assert.equal(rows[0].official, true, '고정 줄이 맨 위가 아니다');
  assert.equal(rows[0].room, OFFICIAL_ROOM);
  assert.match(rows[0].text, /^.?레이븐볼트 공식 방공식/, rows[0].text);
  assert.equal(rows.filter(r => r.room === OFFICIAL_ROOM).length, 1, '공식 방이 목록에 두 번 보인다');
  assert.equal(await page.$eval('#tk-chats .tkc-official', r => r.getAttribute('aria-label')), '레이븐볼트 공식 방 · 공식');
  // 미리보기는 공식 열쇠 글만 — 그 방 마지막 글이 사칭 글이어도 고정 줄에 안 올라온다. 공식 글을 아직 모르면 안내 문구.
  const pre = await page.$eval('#tk-chats .tkc-official .tkc-lastrow', e => ({ text: e.textContent, time: !!e.querySelector('time') }));
  assert.doesNotMatch(pre.text, /운영자입니다|지갑 확인/, '사칭 글이 공식 고정 줄 미리보기에 올라왔다');
  assert.match(pre.text, /레이븐볼트 소식과 공지를 여기서 알려 드려요\./);
  assert.equal(pre.time, false, '공식 글이 없는데 시각을 단다');
  // 오래된 방 줄(40일 전)은 날짜로.
  assert.match(await page.$eval(`#tk-chats [data-chat-room="${OTHER_ROOM}"] time`, e => e.textContent), /^(\d{1,2}월 \d{1,2}일|\d{4}\. \d{1,2}\. \d{1,2}\.)$/);
  // 고정 줄 글자는 한 줄(이름·배지 줄바꿈 금지).
  const lines = await page.$eval('#tk-chats .tkc-official .tkc-top', e => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e.querySelector('.tkc-name')).lineHeight)));
  assert.ok(lines <= 1, `고정 줄 이름이 ${lines}줄`);
  assert.equal(await page.$eval('#tk-chats .tkc-official .tkc-name', e => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= e.closest('.tkc-row').getBoundingClientRect().right), true, '고정 줄 이름이 잘린다');
  await shot(page, 'list-1440');
  await openOfficial(page);
  assert.equal(await page.$eval('#tk-title', e => e.textContent.trim()), '레이븐볼트 공식 방');
  assert.equal(await page.$eval('#tk-gate-head .tk-official', e => e.textContent.trim()), '공식');
  assert.equal(await page.$eval('#tk-chats .tkc-official', e => e.classList.contains('on')), true, '고정 줄이 선택 표시가 안 된다');
  // 방을 읽은 뒤: 고정 줄 미리보기 = 공식 열쇠의 마지막 글(어제) — 그 뒤에 온 사칭 글이 아니다.
  await page.waitForFunction(() => /0\.9\.62 소식이에요/.test(document.querySelector('#tk-chats .tkc-official .tkc-lastrow')?.textContent || ''), { timeout: 8000 });
  const after = await page.$eval('#tk-chats .tkc-official .tkc-lastrow', e => ({ text: e.textContent, time: e.querySelector('time')?.textContent }));
  assert.doesNotMatch(after.text, /운영자입니다/);
  assert.equal(after.time, '어제');
  // 광장 칸의 방 목록에도 한 번(배지 포함) — 릴레이 목록에 없던 방이다.
  await page.click('#tk-side-square');
  await page.waitForFunction(id => document.querySelector(`#tk-rooms [data-room="${id}"]`), {}, OFFICIAL_ROOM);
  assert.equal(await page.$$eval(`#tk-rooms [data-room="${OFFICIAL_ROOM}"]`, rs => rs.length), 1);
  assert.equal(await page.$eval(`#tk-rooms [data-room="${OFFICIAL_ROOM}"] .tk-official`, e => e.textContent.trim()), '공식');
  assert.deepEqual(page.__errors, []);
  await page.close();
});

test('공식 열쇠 「공식」 · 상표 이름 「공식 아님」 · 시각 묶음 · 날짜 알약 · 정확한 시각 · ✓', async () => {
  const page = await openTalk();
  await openOfficial(page);
  const who = await page.$$eval('#tk-list .who', ws => ws.map(w => ({ person: w.dataset.person || 'me', text: w.textContent.replace(/\s+/g, ' ').trim(), official: !!w.querySelector('.tk-official'), fake: !!w.querySelector('.tk-notofficial') })));
  const off = who.find(w => w.person === 'bef1b71150f0630fd0149df8f3075cc373f163e00492f281674d5835be753722');
  const fake = who.find(w => w.person === 'f'.repeat(64));
  assert.ok(off?.official && !off.fake, `공식 열쇠 배지: ${JSON.stringify(off)}`);
  assert.ok(fake?.fake && !fake.official, `사칭 경고: ${JSON.stringify(fake)}`);
  assert.match(fake.text, /레이븐볼트 운영자\s*공식 아님/, '이름은 그대로 보이고 옆에 「공식 아님」');
  // 날짜 알약: 어제 글 앞에 하나, 오늘 첫 글 앞에 하나.
  const pills = await page.$$eval('#tk-list .daysep', ds => ds.map(d => d.textContent.trim()));
  assert.equal(pills.length, 2, JSON.stringify(pills));
  for (const p of pills) assert.match(p, /^(\d{4}년 )?\d{1,2}월 \d{1,2}일 (\(.\)|.)$/); // 1월 1일에는 어제가 작년이라 연도가 붙는다
  // 내 글 셋: 0:06:01·0:06:40(같은 분) → 시각은 두 번째에만, 0:07:03 은 따로. 내 시각에는 모두 ✓.
  const mine = await page.$$eval('#tk-list .line.me', ls => ls.map(l => ({ time: l.querySelector('time.tstamp')?.textContent || '', title: l.title, tick: !!l.querySelector('.tk-sent') })));
  assert.equal(mine.length, 3);
  assert.equal(mine[0].time, '', '같은 분 첫 글에 시각을 찍었다');
  assert.match(mine[1].time, /^오전 12:06✓$/);
  assert.match(mine[2].time, /^오전 12:07✓$/);
  assert.equal(mine.filter(m => m.tick).length, 2);
  for (const m of mine) assert.match(m.title, /^\d{1,2}월 \d{1,2}일 \(.\) 오전 12:0[67]$/, '얹으면 정확한 시각');
  assert.equal(await page.$$eval('#tk-list .line:not(.me) .tk-sent', e => e.length), 0, '남의 글에 ✓');
  assert.equal(await page.$eval('#tk-list', e => /읽음/.test(e.textContent)), false, '읽음 표시가 생겼다');
  // 오른쪽 누르기 — 메뉴 맨 위 같은 줄.
  const bub = await page.$('#tk-list .line.me .bub');
  const box = await bub.boundingBox();
  await page.mouse.click(box.x + 10, box.y + 8, { button: 'right' });
  await page.waitForFunction(() => document.querySelector('#tk-ctx') && !document.querySelector('#tk-ctx').hidden);
  const first = await page.$eval('#tk-ctx', m => ({ cls: m.firstElementChild?.className, text: m.firstElementChild?.textContent }));
  assert.equal(first.cls, 'tk-ctx-when');
  assert.equal(first.text, mine[0].title);
  await shot(page, 'room-menu-1440');
  await page.keyboard.press('Escape');
  await shot(page, 'room-1440');
  assert.deepEqual(page.__errors, []);
  await page.close();
});

test('보내기 — 보내는 중 → 시각 ✓ · 못 보내면 「못 보냈어요 · 다시 보내기」', async () => {
  for (const failSend of [false, true]) {
    const page = await openTalk({ failSend });
    await openOfficial(page);
    await page.type('#tk-text', '새 글 보내기');
    await page.click('#tk-send');
    if (!failSend) {
      await page.waitForFunction(() => [...document.querySelectorAll('#tk-list .line.me')].some(l => l.textContent.includes('새 글 보내기') && l.querySelector('.tk-sent')), { timeout: 8000 });
    } else {
      await page.waitForFunction(() => [...document.querySelectorAll('#tk-list .line.me')].some(l => /못 보냈어요 · 다시 보내기/.test(l.textContent)), { timeout: 8000 });
      await shot(page, 'send-failed-1440');
    }
    assert.deepEqual(page.__errors, []);
    await page.close();
  }
});

test('폭 900·400 — 가로 넘침 없음 · 400 은 목록/대화 한 칸(폰 배치) · 사진', async () => {
  for (const width of [900, 400]) {
    const page = await openTalk({ width, height: 900 });
    // 좁은 창(760 미만)은 한 칸씩 — 「‹」 로 목록 칸을 연다(기존 작은 창 규칙).
    if (width < 760) { await page.click('#tk-back'); await page.waitForFunction(() => document.querySelector('#page-talk.tk-listview')); }
    assert.ok(await overflowX(page) <= 0, `${width} 폭 가로 넘침`);
    const lines = await page.$eval('#tk-chats .tkc-official .tkc-top', e => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e.querySelector('.tkc-name')).lineHeight)));
    assert.ok(lines <= 1, `${width} 폭 고정 줄 이름이 ${lines}줄`);
    assert.equal(await page.$eval('#tk-chats .tkc-official .tkc-name', e => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= e.closest('.tkc-row').getBoundingClientRect().right), true, `${width} 폭 고정 줄 이름이 잘린다`);
    await shot(page, `list-${width}`);
    await openOfficial(page);
    assert.ok(await overflowX(page) <= 0, `${width} 폭 방 가로 넘침`);
    if (width === 400) assert.equal(await page.$eval('#tk-chats', e => !!e.offsetParent), false, '400 폭에서 목록과 대화가 같이 보인다');
    await shot(page, `room-${width}`);
    assert.deepEqual(page.__errors, []);
    await page.close();
  }
});

test('모르는 사람 첫 1:1 쪽지 — 「운영자는 먼저 쪽지를 보내지 않고, 복구 단어를 절대 묻지 않아요」 한 줄', async () => {
  const page = await openTalk();
  await page.click(`#tk-chats [data-chat-key="${FRIEND}"]`);
  await page.waitForFunction(() => document.querySelector('#tk-list .tkc-safety'), { timeout: 8000 });
  assert.equal(await page.$eval('#tk-list .tkc-safety', e => e.textContent.trim()), '운영자는 먼저 쪽지를 보내지 않고, 복구 단어를 절대 묻지 않아요');
  assert.equal(await page.$$eval('#tk-list .tkc-safety', e => e.length), 1);
  await shot(page, 'dm-first-1440');
  assert.deepEqual(page.__errors, []);
  await page.close();
});
