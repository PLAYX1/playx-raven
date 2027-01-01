// 11-12 이야기 = 카톡 PC: 왼쪽 「친구 · 채팅 · 광장」, 가운데 쪽지(이 창 안 · talk_dm.rs). 실제 Chrome, 빌드된 dist, 합성 자료.
// 노드·지갑·네트워크 없음 — __TAURI_INTERNALS__.invoke 를 흉내 낸다(쪽지 글자만 오가고 열쇠는 없다).
//   node --test scripts/talk-dm-browser.test.mjs      (RV_DIST=<dist> 면 그 dist · RV_SHOTS=<폴더> 면 화면을 찍어 둔다)
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { mkdtempSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..');
const SHOTS = process.env.RV_SHOTS || '';
let work, dist, server, origin, browser;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-dm-ui-'));
  if (process.env.RV_DIST && existsSync(join(process.env.RV_DIST, 'index.html'))) dist = process.env.RV_DIST;
  else {
    dist = join(work, 'dist');
    execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  }
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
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

const h = (c) => c.repeat(64);
const ME = h('a'), KIM = h('b'), LEE = h('c'), PARK = h('d');
const ROOM = h('e');
const now = Math.floor(Date.now() / 1000);
const GROUP = 'g:0123456789abcdef0123456789abcdef';
const members = [ME, KIM, LEE].sort();
const MSGS = {
  [KIM]: [
    { id: '1'.repeat(64), from: KIM, to: ME, at: now - 3600, text: '관장님, 내일 수업 몇 시예요?', wrap: 'w1' },
    { id: '2'.repeat(64), from: ME, to: KIM, at: now - 3500, text: '저녁 7시예요 :ravi_ok:', wrap: 'w2' },
    { id: '3'.repeat(64), from: KIM, to: ME, at: now - 600, text: '감사합니다! 도복 챙겨 갈게요', wrap: 'w3' },
  ],
  [GROUP]: [
    { id: '4'.repeat(64), from: LEE, to: ME, at: now - 300, text: '주말 모임 장소 정했어요', wrap: 'w4', members, subject: '주말 모임' },
    { id: '5'.repeat(64), from: KIM, to: ME, at: now - 120, text: '좋아요 :ravi_cheer:', wrap: 'w5', members },
  ],
};
const THREADS = [
  { key: GROUP, kind: 'group', members, subject: '주말 모임', last: MSGS[GROUP][1], count: 2, unread: 2 },
  { key: KIM, kind: 'dm', with: KIM, last: MSGS[KIM][2], count: 3, unread: 1 },
];

async function open(width = 1440, height = 900, side = null) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width, height });
  await page.setRequestInterception(true);
  page.on('request', (r) => ((new URL(r.url()).origin === origin && r.method() === 'GET') ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: true, seller: false });
  await page.evaluateOnNewDocument((d) => {
    localStorage.setItem('rv-v2-backup-reminded', '1'); localStorage.setItem('playx-raven-lang', 'ko');
    if (d.side) localStorage.setItem('rv.talk.side', JSON.stringify(d.side));
    window.__sent = []; window.__threadsArgs = [];
    const real = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'talk_me') return { pubkey: d.ME, recoverable: true, same_as_wallet: true };
      if (cmd === 'talk_profiles') return { [d.ME]: { name: '김무송' }, [d.KIM]: { name: '김민수' }, [d.LEE]: { name: '이영희' }, [d.PARK]: { name: '박철수' } };
      if (cmd === 'talk_rooms') return [{ id: d.ROOM, name: '서울 주짓수 모임', about: '', pubkey: d.LEE }];
      if (cmd === 'talk_view') return { notes: [{ id: '9'.repeat(64), pubkey: d.LEE, created_at: d.now - 50, content: '광장 글입니다', tags: [['t', 'ravencoin']] }], gone: [], oldest: 0 };
      if (cmd === 'talk_follows') return { ids: [d.PARK, d.KIM] };
      if (cmd === 'talk_dm_threads') { window.__threadsArgs.push(args); return { me: d.ME, same_as_wallet: true, reached: true, threads: structuredClone(d.THREADS), rooms_last: { [d.ROOM]: { at: d.now - 1800, from: d.LEE, text: '이번 주 토요일 오픈매트!' } } }; }
      if (cmd === 'talk_dm_read') return { me: d.ME, same_as_wallet: true, reached: true, messages: structuredClone(d.MSGS[args.key] || []) };
      if (cmd === 'talk_dm_send') {
        window.__sent.push(JSON.parse(JSON.stringify(args)));
        const group = args.to.length > 1;
        const m = { id: 'f'.repeat(63) + String(window.__sent.length), from: d.ME, to: args.to[0], at: Math.floor(Date.now() / 1000), text: args.text, wrap: 'wx', ...(group ? { members: [d.ME, ...args.to].sort(), subject: args.subject || '' } : {}) };
        return { message: m, key: group ? d.GROUP : args.to[0], delivered: args.to.length, total: args.to.length, failed: [] };
      }
      if (cmd === 'talk_dm_peers') return args.ids.map((x) => x === 'npub1park' ? d.PARK : x);
      if (cmd === 'talk_dm_group_key') return d.GROUP;
      if (cmd === 'talk_os_notify') return false;
      if (cmd === 'wallet_origin') return { origin: 'created', platform: 'desktop-node', nodeVersion: '4.8.0', appVersion: '0.9.60', createdAt: Date.UTC(2026, 10, 28, 3) };
      if (cmd === 'report_send') { (window.__reports ||= []).push(JSON.parse(JSON.stringify(args))); return { sent: true }; }
      return real(cmd, args);
    };
  }, { ME, KIM, LEE, PARK, ROOM, GROUP, now, THREADS, MSGS, side });
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on'), { timeout: 20000 });
  await page.evaluate(() => document.querySelector('nav a[data-page="talk"]').click());
  await page.waitForFunction(() => document.querySelectorAll('#tk-chats .tkc-row').length >= 3, { timeout: 15000 });
  return { page, errors };
}
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, name) }); };

test('채팅: 쪽지·단톡·방이 마지막 글 시각순 한 목록 · 안 읽은 수 · 칸 배지', async () => {
  const { page, errors } = await open();
  try {
    const all = await page.$$eval('#tk-chats .tkc-row', (r) => r.map((x) => ({ name: x.querySelector('.tkc-name').textContent, n: x.querySelector('.tkc-n')?.textContent || '', dot: !!x.querySelector('.tkc-dot'), last: x.querySelector('.tkc-last').textContent })));
    // 0.9.62 부터 「레이븐볼트 공식 방」은 늘 맨 위 고정 줄(들어간 적 없어도) — 시각순 목록은 그 아래.
    assert.equal(all[0]?.name, '레이븐볼트 공식 방', '공식 방 고정 줄');
    const rows = all.slice(1);
    assert.deepEqual(rows.map((r) => r.name), ['주말 모임', '김민수', '서울 주짓수 모임'], '최근 글 먼저');
    assert.equal(rows[0].n, '2');
    assert.equal(rows[1].n, '1');
    assert.match(rows[1].last, /도복/);
    assert.match(rows[2].last, /이영희: 이번 주 토요일/);
    assert.equal(await page.$eval('#tk-side-chats-n', (b) => b.hidden ? '' : b.textContent), '2', '안 읽은 대화 2개');
    assert.equal(await page.$eval('#tk-side-chats', (b) => b.getAttribute('aria-selected')), 'true');
    assert.equal(await page.$eval('#tk-squarebox', (b) => b.hidden), true, '방 목록은 광장 칸에');
    // 단추는 두 줄로 안 접힌다.
    for (const sel of ['#tk-side-friends', '#tk-side-chats', '#tk-side-square', '#tk-newdm']) {
      assert.equal(await page.$eval(sel, (b) => getComputedStyle(b).whiteSpace), 'nowrap', sel);
    }
    await shot(page, 'chats-1440.png');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('1:1 쪽지: 누르면 가운데에 말풍선 · 암호 쪽지 표시 · 보내면 talk_dm_send(to, text) · 안 읽음 사라짐', async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate((k) => document.querySelector(`#tk-chats [data-chat-key="${k}"]`).click(), KIM);
    await page.waitForFunction(() => document.querySelectorAll('#tk-list .bub').length === 3);
    assert.equal(await page.$eval('#tk-title', (e) => e.textContent), '김민수');
    assert.equal(await page.$eval('#page-talk', (p) => p.classList.contains('dmon')), true);
    assert.equal(await page.$eval('#tk-dmchip', (e) => getComputedStyle(e).display !== 'none' && e.textContent), '암호 쪽지 · 두 사람만 읽어요');
    assert.equal(await page.$eval('.rv-public', (e) => getComputedStyle(e).display), 'none', '공개 방 표시는 접는다');
    assert.notEqual(await page.$eval('#tk-photo', (e) => getComputedStyle(e).display), 'none', '01-01 쪽지에도 사진을 보낸다');
    assert.equal(await page.$$eval('#tk-list .line.me', (l) => l.length), 1);
    assert.ok(await page.$('#tk-list .bub .tk-stk, #tk-list .bub img'), '이모티콘은 그림으로');
    assert.equal(await page.$eval(`#tk-chats [data-chat-key="${KIM}"] .tkc-n`, () => 'x').catch(() => ''), '', '연 대화는 안 읽음 0');
    await page.type('#tk-text', '네 내일 봬요');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__sent.length === 1);
    assert.deepEqual(await page.evaluate(() => { const { at, ...rest } = window.__sent[0]; return { ...rest, at: Number.isInteger(at) }; }), { to: [KIM], text: '네 내일 봬요', subject: null, reply: null, at: true });
    await page.waitForFunction(() => [...document.querySelectorAll('#tk-list .line.me .bub')].some((b) => /내일 봬요/.test(b.textContent)) && !document.querySelector('#tk-list .line.pending'));
    assert.equal(await page.$eval('#tk-text', (t) => t.value), '');
    await shot(page, 'dm-1440.png');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('단톡: 사람 이름이 말풍선 위에 · 보내면 나를 뺀 멤버 + 단톡 이름', async () => {
  const { page, errors } = await open(1137, 780);
  try {
    await page.evaluate((k) => document.querySelector(`#tk-chats [data-chat-key="${k}"]`).click(), GROUP);
    await page.waitForFunction(() => document.querySelectorAll('#tk-list .bub').length === 2);
    assert.equal(await page.$eval('#tk-title', (e) => e.textContent), '주말 모임');
    assert.match(await page.$eval('#tk-dmchip', (e) => e.textContent), /3명만 읽어요/);
    const who = await page.$$eval('#tk-list .who', (w) => w.map((x) => x.textContent.trim()));
    assert.equal(who.length, 2);
    assert.match(who[0], /이영희/);
    await page.type('#tk-text', '저도 갈게요');
    await page.click('#tk-send');
    await page.waitForFunction(() => window.__sent.length === 1);
    const sent = await page.evaluate(() => window.__sent[0]);
    assert.deepEqual([...sent.to].sort(), [KIM, LEE].sort());
    assert.equal(sent.subject, '주말 모임');
    await settle();
    await shot(page, 'group-1137.png');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('친구: 팔로우 + 쪽지 상대, 「쪽지」로 바로 대화 · 광장 칸은 예전 방 목록과 피드', async () => {
  const { page, errors } = await open(1137, 780);
  try {
    await page.click('#tk-side-friends');
    await page.waitForFunction(() => document.querySelectorAll('#tk-friends [data-friend-dm]').length === 2);
    const names = await page.$$eval('#tk-friends .tkc-name', (n) => n.map((x) => x.textContent));
    assert.deepEqual(names, ['김민수', '박철수']);
    assert.equal(await page.$eval('#tk-friends .tkc-dm', (b) => getComputedStyle(b).whiteSpace), 'nowrap');
    await shot(page, 'friends-1137.png');
    await page.evaluate((p) => document.querySelector(`#tk-friends [data-friend-dm="${p}"]`).click(), PARK);
    await page.waitForFunction(() => document.querySelector('#page-talk.dmon') && /박철수/.test(document.getElementById('tk-title').textContent));
    assert.equal(await page.$eval('#tk-side-chats', (b) => b.getAttribute('aria-selected')), 'true', '쪽지를 열면 채팅 칸으로');
    await page.waitForFunction(() => /아직 주고받은 쪽지가 없어요/.test(document.getElementById('tk-list').textContent));
    // 광장 칸 → 쪽지를 닫고 가운데는 광장 피드.
    await page.click('#tk-side-square');
    await page.waitForFunction(() => !document.querySelector('#page-talk.dmon') && document.querySelector('#tk-list .fcard'));
    assert.equal(await page.$eval('#tk-squarebox', (b) => b.hidden), false);
    assert.ok(await page.$(`#tk-rooms [data-room="${ROOM}"]`));
    assert.equal(await page.$eval('#tk-title', (e) => e.textContent), '광장');
    await shot(page, 'square-1137.png');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('채팅에서 방을 누르면 방 대화 · 「+ 새 쪽지」는 아이디로 1:1 을 연다', async () => {
  const { page, errors } = await open(1440, 900);
  try {
    await page.evaluate((r) => document.querySelector(`#tk-chats [data-chat-room="${r}"]`).click(), ROOM);
    await page.waitForFunction(() => /서울 주짓수 모임/.test(document.getElementById('tk-title').textContent) && !document.querySelector('#page-talk.dmon'));
    await page.click('#tk-newdm');
    assert.equal(await page.$eval('#tk-dmbox', (b) => b.hidden), false);
    assert.match(await page.$eval('#tk-dmsame', (e) => e.textContent), /같은 12단어/);
    await shot(page, 'newdm-1440.png');
    await page.type('#tk-dmto', 'npub1park');
    await page.click('#tk-dmstart');
    await page.waitForFunction(() => document.querySelector('#page-talk.dmon') && /박철수/.test(document.getElementById('tk-title').textContent));
    assert.equal(await page.$eval('#tk-dmbox', (b) => b.hidden), true);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('쪽지 화면 1137×780 · 1440×900: 가로 넘침 없음 · 입력칸이 화면 안', async () => {
  for (const [w, hh] of [[1137, 780], [1440, 900]]) {
    const { page, errors } = await open(w, hh);
    try {
      await page.evaluate((k) => document.querySelector(`#tk-chats [data-chat-key="${k}"]`).click(), KIM);
      await page.waitForFunction(() => document.querySelectorAll('#tk-list .bub').length === 3);
      await settle();
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, send: document.getElementById('tk-send').getBoundingClientRect().bottom, vh: innerHeight, rows: document.getElementById('tk-chats').scrollWidth - document.getElementById('tk-chats').clientWidth }));
      assert.ok(m.sw <= m.cw + 1, `가로 넘침 ${w}`);
      assert.ok(m.rows <= 1, `채팅 목록 가로 넘침 ${w}`);
      assert.ok(m.send <= m.vh, `보내기가 화면 안 ${w}`);
      await shot(page, `dm-${w}.png`);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }
});

// 11-12 카톡 PC·텔레그램 결(src/talk-desk.ts): 그림 줄 · 목록 줄 크기 · 찾기 · Esc · 말풍선 메뉴 · 보내기 단추 · 말풍선 폭.
test('카톡 PC 결: 줄 64~72px · 46px 동그라미 · Ctrl/⌘+F 찾기 · 말풍선 폭 · 보내기는 글이 있을 때만 · Esc 로 닫기', async () => {
  const { page, errors } = await open(1440, 900);
  try {
    // 목록 줄: 테두리 없고 64~72px, 동그라미 44~48px, 이름 15px 굵게, 마지막 말 14px 두 줄(0.9.47 설계 최종안 3).
    const row = await page.$eval(`#tk-chats [data-chat-key="${KIM}"]`, (r) => {
      const cs = getComputedStyle(r), av = r.querySelector('.tkc-av').getBoundingClientRect();
      return { h: Math.round(r.getBoundingClientRect().height), border: cs.borderTopWidth, radius: cs.borderTopLeftRadius, av: Math.round(av.width), avr: getComputedStyle(r.querySelector('.tkc-av')).borderRadius, name: getComputedStyle(r.querySelector('.tkc-name')).fontSize, last: getComputedStyle(r.querySelector('.tkc-last')).fontSize };
    });
    assert.ok(row.h >= 64 && row.h <= 72, `줄 높이 ${row.h}`);
    assert.equal(row.border, '0px'); assert.equal(row.radius, '0px');
    assert.ok(row.av >= 44 && row.av <= 48, `동그라미 ${row.av}`); assert.equal(row.avr, '50%');
    assert.equal(row.name, '15px'); assert.equal(row.last, '14px');
    // 왼쪽 줄은 앱 메뉴 하나 — 친구·채팅·광장은 목록 위 세 칸 탭(가로 한 줄 · 36px(위 줄 48 안) · 글자 한 줄).
    const seg = await page.$$eval('.tk-seg [role="tab"]', (b) => b.map((x) => ({ y: Math.round(x.getBoundingClientRect().top), h: Math.round(x.getBoundingClientRect().height), ws: getComputedStyle(x).whiteSpace })));
    assert.equal(seg.length, 3); assert.equal(new Set(seg.map((r) => r.y)).size, 1, '가로 한 줄'); assert.ok(seg.every((r) => r.ws === 'nowrap' && r.h === 36), JSON.stringify(seg));
    assert.equal(await page.$('.tk-rail'), null, '두 번째 세로 줄 없음');
    assert.equal(await page.$eval('.desktop-header', (h) => getComputedStyle(h).display), 'none', '0.9.47 위 바 없음(설계 최종안 8)');
    // Ctrl/⌘+F → 목록 찾기 칸.
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.down(mod); await page.keyboard.press('KeyF'); await page.keyboard.up(mod);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'tk-filter');
    await page.keyboard.type('김민');
    assert.deepEqual(await page.$$eval('#tk-chats .tkc-row', (r) => r.filter((x) => getComputedStyle(x).display !== 'none').map((x) => x.querySelector('.tkc-name').textContent)), ['김민수']);
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#tk-filter', (i) => i.value), '', 'Esc 로 찾기 지움');
    assert.equal(await page.$$eval('#tk-chats .tk-filtered', (r) => r.length), 0);
    // 대화 열기 → 말풍선 폭 ≤ 70% · 보내기 단추는 빈 칸이면 흐림.
    await page.evaluate((k) => document.querySelector(`#tk-chats [data-chat-key="${k}"]`).click(), KIM);
    await page.waitForFunction(() => document.querySelectorAll('#tk-list .bub').length === 3);
    const geo = await page.evaluate(() => {
      const pane = document.getElementById('tk-list').getBoundingClientRect().width;
      return { pane, widest: Math.max(...[...document.querySelectorAll('#tk-list .bub')].map((b) => b.getBoundingClientRect().width)), who: document.querySelectorAll('#tk-list .who:not(.me) .rv-avatar').length };
    });
    assert.ok(geo.widest <= geo.pane * 0.7, `말풍선 ${geo.widest} / ${geo.pane}`);
    assert.ok(geo.who >= 1, '상대 말 무리에 얼굴');
    assert.equal(await page.$eval('.composer', (c) => c.classList.contains('tk-empty')), true, '빈 칸이면 보내기 흐림');
    await page.type('#tk-text', '안녕');
    assert.equal(await page.$eval('.composer', (c) => c.classList.contains('tk-empty')), false);
    // 머리 단추는 그림(글자는 화면 읽기용) · 줄바꿈 없음. 0.9.47: 정보·알림은 ⋯ 안으로(설계 최종안 4).
    for (const sel of ['#tk-more']) { // 쪽지 머리에는 찾기가 없다(talk-dm.css)
      const b = await page.$eval(sel, (e) => ({ h: Math.round(e.getBoundingClientRect().height), w: Math.round(e.getBoundingClientRect().width), label: e.textContent.trim() }));
      assert.equal(b.h, 44, sel); assert.equal(b.w, 44, sel); assert.ok(b.label, `${sel} 화면 읽기 글자`);
    }
    // Esc: 입력칸에 있어도 대화를 닫는다 → 가운데는 「대화를 골라 주세요」.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#page-talk.idle') && !document.querySelector('#page-talk.dmon'));
    assert.equal(await page.$eval('#tk-idle', (e) => getComputedStyle(e).display !== 'none'), true);
    // 다른 대화를 누르면 다시 열린다.
    await page.evaluate((k) => document.querySelector(`#tk-chats [data-chat-key="${k}"]`).click(), GROUP);
    await page.waitForFunction(() => !document.querySelector('#page-talk.idle') && document.querySelectorAll('#tk-list .bub').length === 2);
    await shot(page, 'desk-group-1440.png');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('말풍선 오른쪽 클릭: 방은 답장·복사·번역…(있는 단추를 대신 누른다) · 쪽지는 복사·신고 · Esc 로 메뉴만 닫힘', async () => {
  const { page, errors } = await open(1440, 900);
  try {
    await page.evaluate(() => { window.__copied = []; navigator.clipboard.writeText = async (s) => { window.__copied.push(s); }; });
    await page.evaluate((k) => document.querySelector(`#tk-chats [data-chat-key="${k}"]`).click(), KIM);
    await page.waitForFunction(() => document.querySelectorAll('#tk-list .bub').length === 3);
    const at = await page.$$eval('#tk-list .line:not(.me) .bub', (bs) => { const r = bs[bs.length - 1].getBoundingClientRect(); return { x: r.left + 12, y: r.top + 8 }; });
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await page.waitForFunction(() => document.getElementById('tk-ctx') && !document.getElementById('tk-ctx').hidden);
    const items = await page.$$eval('#tk-ctx button', (b) => b.map((x) => x.textContent.trim()));
    assert.deepEqual(items, ['👍', '❤️', '😂', '😮', '😢', '🙏', '답장', '복사', '신고'], '01-01 쪽지 메뉴: 공감 여섯 · 답장');
    const box = await page.$eval('#tk-ctx', (m) => { const r = m.getBoundingClientRect(); return { x: r.left, y: r.top }; });
    assert.ok(Math.abs(box.x - at.x) < 4, '커서 자리에');
    const hide = await page.evaluate(() => { const m = document.getElementById('tk-ctx').getBoundingClientRect(), b = document.querySelector('#tk-list .tk-ctxon').getBoundingClientRect(); return m.top < b.bottom && m.bottom > b.top; });
    assert.equal(hide, false, '01-01 메뉴가 읽던 말풍선을 가리지 않는다');
    await page.evaluate(() => [...document.querySelectorAll('#tk-ctx button')].find((b) => b.textContent.trim() === '복사').click());
    await page.waitForFunction(() => window.__copied.length === 1);
    assert.equal(await page.evaluate(() => window.__copied[0]), '감사합니다! 도복 챙겨 갈게요', '받은 글자 그대로');
    // Esc 는 메뉴만 닫는다(대화는 그대로).
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#tk-ctx', (m) => m.hidden), true);
    assert.equal(await page.$eval('#page-talk', (p) => p.classList.contains('dmon')), true, '대화는 열린 채');
    // 방: 말풍선 아래 단추 줄(.bubacts)과 같은 일 — 「답장」을 누르면 답장 줄이 뜬다. Esc 는 답장부터 거둔다.
    await page.evaluate((r) => document.querySelector(`#tk-chats [data-chat-room="${r}"]`).click(), ROOM);
    await page.waitForFunction(() => !document.querySelector('#page-talk.dmon') && document.querySelector('#tk-list .bub[data-say]'));
    const at2 = await page.$eval('#tk-list .bub[data-say]', (b) => { const r = b.getBoundingClientRect(); return { x: r.left + 12, y: r.top + 8 }; });
    await page.mouse.click(at2.x, at2.y, { button: 'right' });
    await page.waitForFunction(() => !document.getElementById('tk-ctx').hidden);
    const roomItems = await page.$$eval('#tk-ctx button', (b) => b.map((x) => x.textContent.trim()));
    assert.deepEqual(roomItems.slice(0, 2), ['답장', '복사']);
    assert.ok(roomItems.includes('번역') && roomItems.includes('안 보기'), roomItems.join());
    await shot(page, 'desk-roommenu-1440.png');
    await page.click('#tk-ctx button');
    await page.waitForFunction(() => !document.getElementById('tk-replybar').hidden);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('tk-replybar').hidden);
    assert.match(await page.$eval('#tk-title', (e) => e.textContent), /서울 주짓수 모임/, '방은 그대로');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('신고: 쪽지 말풍선 → 이유 고르기 → 「문제 알리기」 길(report_send)로 · 내용은 체크했을 때만 · 그 사람은 숨김', async () => {
  const { page, errors } = await open(1120, 780);
  try {
    await page.evaluate((k) => document.querySelector(`#tk-chats [data-chat-key="${k}"]`).click(), KIM);
    await page.waitForFunction(() => document.querySelectorAll('#tk-list .bub').length === 3);
    // 내 말에는 「신고」가 없다.
    const mine = await page.$eval('#tk-list .line.me .bub', (b) => { const r = b.getBoundingClientRect(); return { x: r.left + 10, y: r.top + 8 }; });
    await page.mouse.click(mine.x, mine.y, { button: 'right' });
    assert.equal(await page.$$eval('#tk-ctx button', (b) => b.some((x) => /신고/.test(x.textContent))), false);
    await page.keyboard.press('Escape');
    const at = await page.$$eval('#tk-list .line:not(.me) .bub', (bs) => { const r = bs[bs.length - 1].getBoundingClientRect(); return { x: r.left + 12, y: r.top + 8 }; });
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await page.evaluate(() => [...document.querySelectorAll('#tk-ctx button')].find((b) => /신고/.test(b.textContent)).click());
    await page.waitForFunction(() => document.getElementById('tk-report') && !document.getElementById('tk-report').hidden);
    assert.equal(await page.$eval('#tk-rep-go', (b) => b.disabled), true, '이유를 고르기 전엔 못 보낸다');
    assert.equal(await page.$eval('#tk-rep-incl', (c) => c.checked), false, '글 함께 보내기는 기본 꺼짐');
    assert.deepEqual(await page.$$eval('#tk-report [data-rep]', (b) => b.map((x) => x.textContent.trim())), ['스팸', '사기·돈 요구', '괴롭힘', '기타']);
    await shot(page, 'desk-report-1120.png');
    await page.click('#tk-report [data-rep="scam"]');
    await page.click('#tk-rep-go');
    await page.waitForFunction(() => (window.__reports || []).length === 1);
    const r = await page.evaluate(() => window.__reports[0]);
    assert.equal(r.category, 'counterparty');
    assert.equal(r.context.kind, 'talk-report'); assert.equal(r.context.where, 'dm'); assert.equal(r.context.author, KIM); assert.equal(r.context.reason, 'scam');
    assert.equal('content' in r.context, false, '체크 안 하면 쪽지 내용 없음');
    assert.equal(JSON.stringify(r).includes('도복'), false, '본문 글자가 어디에도 없다');
    assert.equal(r.attachLog, false);
    await page.waitForFunction(() => document.getElementById('tk-report').hidden && !document.querySelector('#page-talk.dmon'));
    assert.ok(await page.evaluate((k) => JSON.stringify(localStorage).includes(k), KIM), '그 사람은 안 보기 명단에');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

// ── 0.9.60 복구 단어 안전(seed-leak.ts) ───────────────────────────────────
// 🔴 실제 지갑 단어가 아니다 — BIP39 표준 시험 벡터.
const SEED = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

test('0.9.60 받는 쪽: 상대가 보낸 첫 쪽지 위에 안전 한 줄 — 한 대화에 한 번(0.9.62: 1:1 은 「운영자는 먼저 쪽지를 보내지 않고…」)', async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate((k) => document.querySelector(`#tk-chats [data-chat-key="${k}"]`).click(), KIM);
    await page.waitForFunction(() => document.querySelectorAll('#tk-list .bub').length === 3);
    const lines = await page.$$eval('#tk-list .tkc-safety', (l) => l.map((x) => x.textContent.trim()));
    // 0.9.62(src/talk-dm.ts · seed-safety 시험): 공식 열쇠가 아닌 사람과의 1:1 첫 쪽지 위는 FIRST_DM_LINE, 단톡은 NEVER_ASKS.
    assert.deepEqual(lines, ['운영자는 먼저 쪽지를 보내지 않고, 복구 단어를 절대 묻지 않아요']);
    // 첫 받은 쪽지(김민수의 첫 말) 바로 위.
    const nextBub = await page.$eval('#tk-list .tkc-safety', (s) => { let n = s.nextElementSibling; while (n && !n.querySelector('.bub')) n = n.nextElementSibling; return n?.querySelector('.bub')?.textContent || ''; });
    assert.match(nextBub, /내일 수업 몇 시/);
    await page.evaluate((k) => document.querySelector(`#tk-chats [data-chat-key="${k}"]`).click(), GROUP);
    await page.waitForFunction(() => document.querySelectorAll('#tk-list .bub').length === 2);
    assert.equal(await page.$$eval('#tk-list .tkc-safety', (l) => l.length), 1, '단톡도 한 번');
    await shot(page, 'dm-safety-1440.png');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('0.9.60 쪽지에 복구 단어 → 보내기 전 확인 창 · 기본(Enter)은 보내지 않기 · 「그래도 보내기」만 보낸다', async () => {
  const { page, errors } = await open(1137, 780);
  try {
    await page.evaluate((k) => document.querySelector(`#tk-chats [data-chat-key="${k}"]`).click(), KIM);
    await page.waitForFunction(() => document.querySelectorAll('#tk-list .bub').length === 3);
    const typed = SEED.split(' ').map((w, i) => `${i + 1}. ${w}`).join('\n');
    await page.$eval('#tk-text', (t, v) => { t.value = v; t.dispatchEvent(new Event('input', { bubbles: true })); }, typed);
    await page.evaluate(() => document.getElementById('tk-send').click());
    await page.waitForSelector('.seedleak-wrap .seedleak-box');
    assert.equal(await page.$eval('.seedleak-box h3', (h) => h.textContent), '복구 단어처럼 보여요');
    assert.equal(await page.$eval('.seedleak-box .msg', (m) => m.textContent), '레이븐볼트는 누구에게도 복구 단어를 묻지 않아요. 보내면 돈을 모두 잃을 수 있어요. 그래도 보낼까요?');
    await page.waitForFunction(() => document.activeElement?.classList.contains('seedleak-keep'));
    assert.equal(await page.evaluate(() => document.activeElement.textContent), '보내지 않기');
    for (const sel of ['.seedleak-keep', '.seedleak-anyway']) assert.equal(await page.$eval(sel, (b) => getComputedStyle(b).whiteSpace), 'nowrap');
    await shot(page, 'dm-seedleak-1137.png');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.seedleak-wrap'));
    await settle();
    assert.equal(await page.evaluate(() => window.__sent.length), 0, '보내지 않았다');
    assert.equal(await page.$eval('#tk-text', (t) => t.value), typed, '글은 칸에 그대로');
    // Esc 도 보내지 않는다.
    await page.evaluate(() => document.getElementById('tk-send').click());
    await page.waitForSelector('.seedleak-wrap');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.seedleak-wrap'));
    assert.equal(await page.evaluate(() => window.__sent.length), 0);
    assert.ok(await page.$('#page-talk.dmon'), 'Esc 는 확인 창만 닫는다(대화는 그대로)');
    // 그래도 보내기.
    await page.evaluate(() => document.getElementById('tk-send').click());
    await page.waitForSelector('.seedleak-wrap');
    await page.click('.seedleak-anyway');
    await page.waitForFunction(() => window.__sent.length === 1);
    assert.equal(await page.evaluate(() => window.__sent[0].text), typed);
    // 평범한 글은 묻지 않는다.
    await page.type('#tk-text', '내일 봬요');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__sent.length === 2);
    assert.equal(await page.$('.seedleak-wrap'), null);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('0.9.60 라비에게 글 속 복구 단어 → 더 센 확인 창(AI 안내 한 줄 · 「그래도 보내기」 3초 잠금)', async () => {
  const { page, errors } = await open(1440, 900);
  try {
    await page.evaluate(() => document.querySelector('nav a[data-page="home"]')?.click());
    await page.waitForSelector('#rv-home-ravi-q');
    await page.$eval('#rv-home-ravi-q', (q, v) => { q.value = v; }, `제 단어 ${SEED} 맞나요?`);
    await page.evaluate(() => document.getElementById('rv-home-ravi-open').click());
    await page.waitForSelector('.seedleak-box[data-kind="ravi"]');
    assert.match(await page.$eval('.seedleak-more', (m) => m.textContent), /AI 회사로 나갈 수 있어요/);
    assert.equal(await page.$eval('.seedleak-anyway', (b) => b.disabled), true, '처음엔 못 누른다');
    assert.match(await page.$eval('.seedleak-anyway', (b) => b.textContent), /그래도 보내기 \(\d\)/);
    await page.waitForFunction(() => document.activeElement?.classList.contains('seedleak-keep'));
    await shot(page, 'ravi-seedleak-1440.png');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.seedleak-wrap'));
    assert.match(await page.$eval('#chat-q', (q) => q.value), /abandon/, '안 보냈다 — 글은 칸에 그대로');
    assert.equal(await page.$$eval('#chat-log .msg.me', (m) => m.filter((x) => /abandon/.test(x.textContent)).length), 0, '대화에 올라가지 않았다');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('0.9.60 설정 › 백업과 복구: 「만든 곳: 이 컴퓨터 노드 v4.8.0 · 앱 0.9.60 · 날짜」 한 줄', async () => {
  const { page, errors } = await open(1440, 900);
  try {
    await page.evaluate(() => document.querySelector('nav a[data-page="settings"]').click());
    await page.evaluate(() => document.querySelector('.sx-list [data-sx-go="backup"]').click());
    await page.waitForFunction(() => { const e = document.getElementById('bk-origin'); return e && !e.hidden && /만든 곳/.test(e.textContent); });
    assert.match(await page.$eval('#bk-origin', (e) => e.textContent), /^만든 곳: 이 컴퓨터 노드 v4\.8\.0 · 앱 0\.9\.60 · .*2026/);
    await shot(page, 'settings-origin-1440.png');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('12-22 쓰다 만 쪽지는 공개 방·광장·다른 사람에게 따라가지 않고, 돌아오면 그대로 있다', async () => {
  const { page, errors } = await open();
  const val = () => page.$eval('#tk-text', (b) => b.value);
  const chat = async (key) => { await page.evaluate((k) => document.querySelector(`[data-chat-key="${k}"]`).click(), key); await page.waitForFunction((k) => document.querySelector('#tk-list')?.dataset.loaded === `dm:${k}`, {}, key); };
  try {
    await page.evaluate(() => { window.__posts = []; const real = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a) => { if (/^talk_(post|photo_post|private_post)$/.test(c)) { window.__posts.push(c); return {}; } return real(c, a); }; });
    await chat(KIM);
    await page.type('#tk-text', '민수야 이건 우리 둘만 아는 얘기야');
    await page.evaluate((r) => document.querySelector(`[data-chat-room="${r}"]`).click(), ROOM);
    assert.equal(await val(), '', '공개 방 칸은 비어 있다');
    await page.focus('#tk-text'); await page.keyboard.press('Enter'); await settle(200);
    assert.deepEqual(await page.evaluate(() => window.__posts), [], '엔터를 눌러도 아무것도 공개되지 않는다');
    await page.type('#tk-text', '방에 쓸 말');
    await chat(GROUP);
    assert.equal(await val(), '', '단톡 칸도 비어 있다');
    await chat(KIM);
    assert.equal(await val(), '민수야 이건 우리 둘만 아는 얘기야', '돌아오면 쓰던 글이 있다');
    await page.click('#tk-side-square'); await settle(200);
    assert.equal(await val(), '', '광장 칸도 비어 있다');
    await page.click('#tk-side-chats'); await settle(100);
    await page.evaluate((r) => document.querySelector(`[data-chat-room="${r}"]`).click(), ROOM);
    assert.equal(await val(), '방에 쓸 말');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('12-22 「나만」으로 쓰던 글은 다른 대화에 다녀와도 「나만」 그대로다', async () => {
  const { page, errors } = await open();
  const aud = () => page.$eval('#tk-aud [data-aud].on', (b) => b.dataset.aud);
  try {
    await page.click('#tk-side-square'); await settle(300);
    await page.evaluate(() => document.querySelector('#tk-aud [data-aud="self"]').click());
    await page.type('#tk-text', '나만 볼 일기');
    await page.click('#tk-side-chats'); await settle(100);
    await page.evaluate((k) => document.querySelector(`[data-chat-key="${k}"]`).click(), KIM); await settle(300);
    assert.equal(await page.$eval('#tk-text', (b) => b.value), '');
    await page.click('#tk-side-square'); await settle(300);
    assert.equal(await page.$eval('#tk-text', (b) => b.value), '나만 볼 일기');
    assert.equal(await aud(), 'self', '글만 돌아오고 대상이 「모두」가 되면 엔터 한 번에 공개된다');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('12-22 「다시 보내기」는 쓰던 새 글을 덮어쓰지 않는다', async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate(() => { window.__fail = 1; const real = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a) => { if (c === 'talk_dm_send' && window.__fail-- > 0) throw '연결이 끊겼어요'; return real(c, a); }; });
    await page.evaluate((k) => document.querySelector(`[data-chat-key="${k}"]`).click(), KIM);
    await page.waitForFunction((k) => document.querySelector('#tk-list')?.dataset.loaded === `dm:${k}` && document.querySelector('[data-dm]'), {}, KIM);
    await page.type('#tk-text', '첫 글'); await page.keyboard.press('Enter');
    await page.waitForSelector('[data-retry]');
    await page.type('#tk-text', '쓰던 새 글');
    await page.click('[data-retry]');
    await page.waitForFunction(() => window.__sent.length === 1);
    assert.equal((await page.evaluate(() => window.__sent))[0].text, '첫 글');
    assert.equal(await page.$eval('#tk-text', (b) => b.value), '쓰던 새 글');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});
