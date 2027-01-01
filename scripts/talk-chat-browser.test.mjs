// 01-01 대화 속 친구 맺기 · 약속 카드 · 사진 · 답장 · 공감. 실제 Chrome, 빌드된 dist, 합성 자료(진짜 열쇠·바깥 연결 없음).
// 서명은 시험용 열쇠로 node 에서 한다(앱에서는 러스트 talk_promise_sign). 러스트 쪽 바이트는 src-tauri/src/talk_dm.rs · talk_chat.rs 시험이 본다.
//   node --test scripts/talk-chat-browser.test.mjs   (RV_DIST · RV_SHOTS · RV_THEME)
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { schnorr } from '@noble/curves/secp256k1';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..'), SHOTS = process.env.RV_SHOTS || '', THEME = process.env.RV_THEME || 'light';
let work, dist, server, origin, browser, core;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-chat-ui-'));
  const built = await build({ stdin: { contents: "export * from './src/rv-core/promise/chat.ts'; export * from './src/rv-core/talk/friend-request.ts'; export { cleanGif } from './src/talk-chat-media.ts';", resolveDir: root, loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent' });
  core = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'));
  if (process.env.RV_DIST && existsSync(join(process.env.RV_DIST, 'index.html'))) dist = process.env.RV_DIST;
  else { dist = join(work, 'dist'); execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); }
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
  origin = 'http://127.0.0.1:' + server.address().port;
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: join(work, 'profile'), args: ['--no-first-run', '--disable-background-networking'] });
});
after(async () => { await browser?.close(); server?.close(); if (work) rmSync(work, { recursive: true, force: true }); });

const key = (n) => { const b = new Uint8Array(32).fill(7); b[31] = n; return b; };
const hex = (b) => Buffer.from(b).toString('hex'), pub = (n) => hex(schnorr.getPublicKey(key(n)));
const sign = (hash, say, t) => ({ p: ME, s: hex(schnorr.sign(new Uint8Array(createHash('sha256').update('ravenvault/promise/v1/say:' + [hash, say, t].join(':')).digest()), key(1))) });
const ME = pub(1), KIM = pub(2), SUA = pub(3), STR = pub(4), LEE = pub(5), FAKE = pub(6);
const now = Math.floor(Date.now() / 1000), MINE_K = 'tnb4u0.' + 'A'.repeat(22), OTHER_K = 'tnb4u0.' + 'B'.repeat(22), NPUB = 'npub1' + 'q'.repeat(58);
let seq = 0;
const m = (from, to, ago, text, more = {}) => ({ id: String(++seq).padStart(64, '0'), from, to, at: now - ago, text, wrap: 'w' + seq, ...more });
/** 작은 진짜 그림(초록 네모 PNG). */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC';
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, THEME + '-' + name + '.png') }); };
const text = (page, sel) => page.$eval(sel, (e) => e.innerText);
const press = (page, sel, label) => page.evaluate((s, l) => { const b = [...document.querySelectorAll(s)].find((x) => x.textContent.includes(l)); if (!b) throw Error('단추 없음: ' + l); b.click(); }, sel, label);
const noCode = async (page) => assert.doesNotMatch(await page.evaluate(() => document.querySelector('#page-talk').innerText), /rvfriend|rvpromise|"t":|\{"/, '기호 줄이 화면에 보이지 않는다');

/** 화면 안에서 도는 가짜 러스트 — 쪽지 상자 하나(window.__db). */
function fakeBackend(d) {
  localStorage.setItem('rv-v2-backup-reminded', '1'); localStorage.setItem('playx-raven-lang', d.lang); window.__out = []; localStorage.setItem('rv.talk.side', '"chats"');
  window.__calls = []; window.__db = d.db; window.__react = {}; window.__follows = d.follows; window.__fail = d.fail; window.__n = 0; window.__copied = '';
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (x) => { window.__copied = x; } } });
  const real = window.__TAURI_INTERNALS__.invoke, clone = (x) => structuredClone(x), note = (x) => x.text.includes('\nrvfriend:v1:');
  const thread = (k) => {
    const list = window.__db[k], notes = list.filter(note), plain = list.filter((x) => !note(x));
    const g = list.find((x) => x.members); return { key: k, kind: g ? 'group' : 'dm', with: g ? '' : k, ...(g ? { members: g.members, subject: g.subject } : {}), last: list.at(-1), count: list.length, unread: list.filter((x) => x.from !== d.ME).length, notes, plain: notes.length ? plain.at(-1) : undefined, said: plain.filter((x) => x.from !== d.ME).length, wrote: list.filter((x) => x.from === d.ME).length };
  };
  const put = (to, x) => { const msg = { id: 'e'.repeat(60) + String(++window.__n).padStart(4, '0'), from: d.ME, to, wrap: 'x', text: '', ...x }; (window.__db[to] ||= []).push(msg); return { message: clone(msg), key: to, delivered: 1, total: 1, failed: [] }; };
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (/^talk_(dm_(send|react|photo)|friend|promise|follow_set|dropped)/.test(cmd)) window.__calls.push([cmd, clone({ ...args, ...(args?.bytes ? { bytes: args.bytes.length } : {}) })]);
    switch (cmd) {
      case 'talk_me': return { pubkey: d.ME, recoverable: true, same_as_wallet: true };
      case 'talk_profiles': return Object.fromEntries(Object.entries(d.names).map(([k, name]) => [k, { name }]));
      case 'talk_rooms': return [];
      case 'talk_follows': return { ids: [...window.__follows] };
      case 'talk_follow_set': window.__follows.push(args.pubkey); return { ids: [...window.__follows] };
      case 'talk_dm_threads': return { me: d.ME, same_as_wallet: true, reached: true, rooms_last: {}, threads: clone(Object.keys(window.__db).filter((k) => window.__db[k].length).map(thread)) };
      case 'talk_dm_read': return { me: d.ME, same_as_wallet: true, reached: true, messages: clone(window.__db[args.key] || []), reactions: clone(window.__react[args.key] || []) };
      case 'talk_dm_send': if (window.__fail-- > 0) throw '쪽지를 보내지 못했습니다.'; return put(args.to[0], { text: args.text, at: args.at, ...(args.reply ? { reply: args.reply } : {}) });
      case 'talk_dm_photo_send': window.__photo = args.bytes.slice(0, 400); if (window.__fail-- > 0) throw '쪽지를 보내지 못했습니다.'; return put(args.to[0], { photo: true, width: args.width, height: args.height, at: args.at });
      case 'talk_dm_photo': window.__now = (window.__now || 0) + 1; window.__most = Math.max(window.__most || 0, window.__now); await new Promise((r) => setTimeout(r, 5 + Math.random() * 30)); window.__now--; return d.PNG;
      case 'talk_dm_react': { const k = Object.keys(window.__db).find((x) => window.__db[x].some((y) => y.id === args.id)); const r = { id: 'r' + ++window.__n, from: d.ME, target: args.id, emoji: args.emoji, at: Math.floor(Date.now() / 1000) + window.__n }; (window.__react[k] ||= []).push(r); return { reaction: clone(r) }; }
      case 'talk_friend_mine': return args.tokens.map((k) => k === d.MINE_K);
      case 'talk_friend_invite': return { link: 'https://ravenvault.ex.erci.se/me/' + d.NPUB + '#k=' + d.MINE_K, qr: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#fff"/><rect x="1" y="1" width="4" height="4"/></svg>', tail: 'wqnrwl' };
      case 'talk_promise_sign': return window.__sign(args.hash, args.say, args.t);
      case 'talk_dm_peers': return args.ids.map(() => d.STR);
      case 'talk_os_notify': return false;
      default: return real(cmd, args);
    }
  };
}
async function open(db, { width = 1440, height = 900, follows = [KIM, LEE], fail = 0, lang = 'ko' } = {}) {
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width, height });
  await page.setRequestInterception(true);
  page.on('request', (r) => ((/^(blob|data):/.test(r.url()) || (new URL(r.url()).origin === origin && r.method() === 'GET')) ? r.continue() : r.abort()));
  await page.exposeFunction('__sign', sign);
  await page.evaluateOnNewDocument(installFixture, { theme: THEME, sales: true, seller: false });
  await page.evaluateOnNewDocument(fakeBackend, { ME, STR, MINE_K, NPUB, PNG, db, lang, follows: [...follows], fail, names: { [ME]: '김무송', [KIM]: '김민수', [SUA]: '수아', [STR]: '모르는이', [LEE]: '이영희', [FAKE]: '가짜' } });
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on'), { timeout: 20000 });
  await page.evaluate(() => document.querySelector('nav a[data-page="talk"]').click());
  await page.waitForSelector('#tk-chats .tkc-official', { timeout: 15000 });
  await settle(400);
  const go = async (k) => { await page.evaluate((x) => document.querySelector('#tk-chats [data-chat-key="' + x + '"]').click(), k); await page.waitForFunction(() => document.querySelector('#page-talk.dmon #tk-list')?.dataset.dmPainted); await settle(250); };
  const calls = (name) => page.evaluate((n) => window.__calls.filter((c) => c[0] === n).map((c) => c[1]), name);
  return { page, errors, go, calls };
}

test('친구 요청: 내 초대장은 맨 위 카드 · 모르는 사람은 접힌 줄 · 거짓 「받았어요」는 안 보인다 · 누를 때만 친구', async () => {
  const { page, errors, calls } = await open({
    [KIM]: [m(KIM, ME, 900, '안녕하세요')],
    [SUA]: [m(SUA, ME, 300, core.encodeFriendAsk(MINE_K))],
    [STR]: [m(STR, ME, 200, core.encodeFriendAsk(OTHER_K))],
    [FAKE]: [m(FAKE, ME, 100, core.encodeFriendYes('9'.repeat(64)))],
  });
  try {
    await page.waitForSelector('.tkx-req');
    assert.equal((await page.$$('.tkx-req')).length, 1);
    assert.match(await text(page, '.tkx-reqs'), /수아[\s\S]*이름표 번호 [a-z0-9]{6}[\s\S]*친구 하기[\s\S]*거절하기[\s\S]*아는 분만 받아 주세요/);
    const list = await text(page, '#tk-chats');
    assert.match(list, /모르는 사람 요청 1/);
    assert.doesNotMatch(list, /모르는이|가짜/);
    await noCode(page);
    assert.equal((await calls('talk_follow_set')).length, 0, '저절로 친구가 되지 않는다');
    await shot(page, '01-요청');
    await page.click('#tkx-unknown');
    assert.match(await text(page, '#tk-chats'), /모르는이/);
    // 받기 → 친구 목록 먼저, 그다음 쪽지 한 통.
    await page.click('.tkx-req [data-fyes]');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'talk_dm_send'));
    await settle(500);
    const order = await page.evaluate(() => window.__calls.map((c) => c[0]).filter((x) => x === 'talk_follow_set' || x === 'talk_dm_send'));
    assert.deepEqual(order, ['talk_follow_set', 'talk_dm_send']);
    const sent = (await calls('talk_dm_send'))[0];
    assert.equal(core.friendNoteOf(sent.text)?.t, 'yes');
    assert.deepEqual(sent.to, [SUA]);
    assert.match(await text(page, '#tk-list'), /수아 님을 친구로 받았어요/);
    assert.equal(await page.$('.tkx-req'), null);
    await noCode(page);
    await shot(page, '02-받은뒤');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('목록에서 거절: 보고 있던 다른 대화는 그대로 · 보내는 것 없음 · 약속 미리보기는 사람 말', async () => {
  const c = core.newChatPromise({ a: KIM, b: ME, by: 'both', what: '체육관에서 만나요', due: now + 86400, z: 540, at: now - 50 });
  const { page, errors, go, calls } = await open({ [KIM]: [m(KIM, ME, 50, core.encodePromise(key(2), c))], [SUA]: [m(SUA, ME, 300, core.encodeFriendAsk(MINE_K))] });
  try {
    assert.match(await text(page, '#tk-chats'), /약속 · 체육관에서 만나요/);
    await go(KIM);
    assert.ok(await page.$eval('.tkx-req small', (e) => e.scrollWidth <= e.clientWidth), '이름표 번호가 잘리지 않는다');
    await page.click('.tkx-req [data-fno]'); await settle(500);
    assert.equal(await page.$('.tkx-req'), null);
    assert.equal(await text(page, '#tk-title'), '김민수');
    assert.ok(await page.$('#page-talk.dmon .tkx-card'));
    assert.equal((await calls('talk_dm_send')).length + (await calls('talk_follow_set')).length, 0);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('모르는 사람 요청을 열면 카드 · 거절은 보내지 않고 사라진다', async () => {
  const { page, errors, calls } = await open({ [KIM]: [m(KIM, ME, 900, '안녕하세요')], [STR]: [m(STR, ME, 200, core.encodeFriendAsk(''))] });
  try {
    await page.click('#tkx-unknown');
    await page.click('#tk-chats [data-fopen]');
    await page.waitForSelector('#tk-list [data-fno]');
    assert.match(await text(page, '#tk-list'), /모르는이 님이 친구 하자고 해요[\s\S]*이름표 번호 [a-z0-9]{6}[\s\S]*내 초대장 없이 온 사람이에요/);
    await shot(page, '03-모르는사람');
    await page.click('#tk-list [data-fno]');
    await settle(600);
    assert.equal(await page.$('#tkx-unknown'), null);
    assert.equal((await calls('talk_dm_send')).length, 0, '거절은 보내지 않는다');
    assert.doesNotMatch(await text(page, '#tk-chats'), /모르는이/);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('초대 링크를 붙여 넣으면 부탁 카드 · 누르면 그 초대장 값으로 요청', async () => {
  const { page, errors, calls } = await open({ [KIM]: [m(KIM, ME, 900, '안녕하세요')] });
  try {
    await page.click('#tk-newdm');
    await page.type('#tk-dmto', '친구 해요 https://ravenvault.ex.erci.se/me/' + NPUB + '#k=' + OTHER_K);
    await page.click('#tk-dmstart');
    await page.waitForSelector('#tk-list [data-fask]');
    assert.match(await text(page, '#tk-list'), /모르는이 님과 친구 할까요\?[\s\S]*누구나 볼 수 있어요/);
    assert.equal((await calls('talk_dm_send')).length, 0);
    await page.click('#tk-list [data-fask]');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'talk_dm_send'));
    await settle(400);
    assert.deepEqual(core.friendNoteOf((await calls('talk_dm_send'))[0].text), { t: 'ask', k: OTHER_K });
    assert.match(await text(page, '#tk-list'), /친구 요청을 보냈어요/);
    await noCode(page);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('사진: 친구 것은 저절로 · 모르는 사람 것은 누를 때만 · 답장과 공감이 보이고 보내진다', async () => {
  const photo = m(KIM, ME, 850, '', { photo: true, width: 1200, height: 800 }), q = m(KIM, ME, 800, '토요일에도 배울 수 있을까요?');
  const { page, errors, go, calls } = await open({ [KIM]: [photo, q, m(ME, KIM, 790, '네, 7시에 오세요', { reply: q.id })], [STR]: [m(STR, ME, 700, '', { photo: true, width: 800, height: 800 }), m(STR, ME, 690, '사진 보세요')] });
  const bub = '[data-dm="' + q.id + '"]';
  try {
    await go(KIM);
    await page.waitForSelector('#tk-list .tkx-photo img');
    assert.equal((await calls('talk_dm_photo')).length, 1);
    assert.match(await text(page, '#tk-list .tkx-quote'), /김민수\s*토요일에도/);
    // 오른쪽 클릭 → 공감. 받는 사람은 화면이 정하지 않는다(쪽지 번호만 보낸다).
    await page.click(bub, { button: 'right' });
    await page.waitForSelector('#tk-ctx:not([hidden]) [data-face]');
    assert.equal((await page.$$('#tk-ctx [data-face]')).length, 6);
    await shot(page, '04-공감메뉴');
    await page.click('#tk-ctx [data-face="❤️"]');
    await page.waitForSelector(bub + ' .tkx-react.on');
    await settle(200);
    assert.deepEqual(await calls('talk_dm_react'), [{ id: q.id, emoji: '❤️' }]);
    assert.equal(await text(page, bub + ' .tkx-react b'), '1');
    // 얼굴 단추 → 답장.
    await page.hover(bub);
    await page.click('[data-more="' + q.id + '"]');
    await press(page, '#tk-ctx button', '답장');
    assert.match(await text(page, '#tk-replybar'), /김민수에게 답장/);
    await page.type('#tk-text', '도복도 가져오세요');
    await page.click('#tk-send');
    await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'talk_dm_send'));
    await settle(300);
    assert.equal((await calls('talk_dm_send'))[0].reply, q.id);
    assert.equal(await page.$eval('#tk-replybar', (e) => e.hidden), true);
    assert.equal((await page.$$('#tk-list .tkx-quote')).length, 2);
    // 크게 보기 · Esc
    await page.click('#tk-list .tkx-photo'); await page.waitForSelector('.tkx-zoom img'); await page.keyboard.press('Escape');
    assert.equal(await page.$('.tkx-zoom'), null); assert.ok(await page.$('#page-talk.dmon'), 'Esc 는 사진만 닫는다');
    await shot(page, '05-대화');
    const before = (await calls('talk_dm_photo')).length;
    await go(STR); await settle(300);
    assert.equal((await calls('talk_dm_photo')).length, before, '모르는 사람 사진은 저절로 받지 않는다');
    assert.match(await text(page, '#tk-list .tkx-photo'), /눌러서 보기/);
    await page.click('#tk-list .tkx-photo'); await page.waitForSelector('#tk-list .tkx-photo img');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('사진 보내기: 줄여서 · 찍은 곳 정보 없이 · 못 보내면 다시 보내기(같은 때로)', async () => {
  const { page, errors, go, calls } = await open({ [KIM]: [m(KIM, ME, 800, '사진 있어요?')] }, { fail: 1 });
  try {
    await go(KIM);
    // 2400x1200 JPEG 에 위치 정보(Exif) 덩어리를 끼운다.
    const bytes = await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 2400; c.height = 1200; const g = c.getContext('2d'); g.fillStyle = '#3a7'; g.fillRect(0, 0, 2400, 1200);
      const b = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', .9))).arrayBuffer()), ex = new TextEncoder().encode('Exif\0\0GPSSECRET37.34');
      return [...b.slice(0, 2), 0xff, 0xe1, 0, ex.length + 2, ...ex, ...b.slice(2)];
    });
    const f = join(work, 'p.jpg'); writeFileSync(f, Buffer.from(bytes));
    const chooser = page.waitForFileChooser(); await page.click('#tk-photo'); await (await chooser).accept([f]);
    await page.waitForFunction(() => !document.getElementById('tk-photobox').hidden);
    await page.click('#tk-send');
    await page.waitForSelector('#tk-list [data-retry]', { timeout: 8000 });
    const a = (await calls('talk_dm_photo_send'))[0];
    assert.deepEqual([a.width, a.height], [1600, 800]);
    assert.doesNotMatch(await page.evaluate(() => String.fromCharCode(...window.__photo)), /GPSSECRET|Exif/, '찍은 곳 정보는 떨어진다');
    assert.ok(await page.$('#tk-list .tkx-photo img'), '못 보낸 사진도 그대로 보인다');
    await settle(1100);
    await page.click('#tk-list [data-retry]');
    await page.waitForFunction(() => window.__calls.filter((c) => c[0] === 'talk_dm_photo_send').length === 2);
    await settle(300);
    assert.equal((await calls('talk_dm_photo_send'))[1].at, a.at, '처음 누른 때 그대로');
    assert.equal(await page.$('#tk-list [data-retry]'), null);
    assert.equal((await page.$$('#tk-list .tkx-photo')).length, 1, '두 장으로 보이지 않는다');
    // 복사한 그림은 ⌘V 로 — 세워만 두고, 글이 같이 있으면 글이 먼저.
    const paste = (txt) => page.evaluate((src, words) => {
      const raw = Uint8Array.from(atob(src.split(',')[1]), (c) => c.charCodeAt(0));
      const d = new DataTransfer(); d.items.add(new File([raw], 'image.png', { type: 'image/png' })); if (words) d.setData('text/plain', words);
      document.getElementById('tk-text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
    }, PNG, txt);
    await paste('글'); await settle(200);
    assert.equal(await page.$eval('#tk-photobox', (e) => e.hidden), true);
    await paste(''); await page.waitForFunction(() => !document.getElementById('tk-photobox').hidden);
    assert.equal((await calls('talk_dm_photo_send')).length, 2, '붙여 넣기만으로는 안 나간다');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('못 보낸 글: 가려지지 않고 · 보낸 글과 나란하고 · 「다시 보내기」는 말풍선 아래', async () => {
  for (const width of [1440, 430]) {
    const { page, errors, go } = await open({ [KIM]: Array.from({ length: 30 }, (_, i) => m(i % 2 ? KIM : ME, i % 2 ? ME : KIM, 3000 - i * 90, '안녕하세요 ' + i)) }, { width, height: 700, fail: 1 });
    try {
      await go(KIM);
      await page.type('#tk-text', '인터넷이 끊긴 채로 보낸 조금 긴 글이에요'); await page.keyboard.press('Enter');
      await page.waitForSelector('#tk-list .tkc-retry'); await settle(400);
      const r = await page.evaluate(() => {
        const l = document.querySelector('#tk-list').getBoundingClientRect(), b = [...document.querySelectorAll('#tk-list .line.me .bub')].slice(-2).map((x) => x.getBoundingClientRect()), k = document.querySelector('.tkc-retry').getBoundingClientRect();
        return { in: k.bottom <= l.bottom + 1, same: Math.abs(b[0].right - b[1].right) < 1, under: k.top >= b[1].bottom - 1, wide: b[1].width > 180, note: !!document.querySelector('#tk-note').textContent };
      });
      assert.deepEqual(r, { in: true, same: true, under: true, wide: true, note: true }, String(width));
      await shot(page, 'failed-' + width); assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }
});

test('약속: 만들기 창 → 서명한 카드 · 상대가 답하면 「둘이 약속했어요」 · 취소', async () => {
  const { page, errors, go, calls } = await open({ [KIM]: [m(KIM, ME, 800, '토요일에 볼까요?')] });
  try {
    await go(KIM);
    await page.click('#tk-promise');
    await page.waitForSelector('.tkx-sheet input');
    assert.equal(await page.$eval('.tkx-sheet [data-k="send"]', (b) => b.disabled), true, '무엇을 할지 적기 전에는 못 보낸다');
    await page.type('.tkx-sheet input', '체육관에서 만나요'); await page.keyboard.press('Enter');
    await shot(page, '06-약속만들기');
    await page.click('[data-k="row:when"]'); await page.click('[data-k="half:pm"]'); await page.click('[data-k="h:7"]');
    await shot(page, '07-언제');
    await page.click('.tkx-foot [data-k="row:when"]');
    assert.match(await text(page, '.tkx-sheet'), /나와 김민수 님[\s\S]*체육관에서 만나요[\s\S]*오후\s7:00[\s\S]*김민수 님에게 보내기/);
    await page.click('[data-k="send"]');
    await page.waitForSelector('#tk-list .tkx-card');
    await settle(300);
    assert.equal(await page.$('.tkx-sheet'), null);
    const f = core.promiseOfMessage((await calls('talk_dm_send'))[0].text, ME);
    assert.ok(f, '폰이 읽는 카드와 같은 글'); assert.equal(f.card.what, '체육관에서 만나요'); assert.equal(f.card.b, KIM);
    assert.match(await text(page, '#tk-list .tkx-card'), /김민수 님의 답을 기다려요[\s\S]*답하기 전/);
    await shot(page, '08-카드');
    // 상대의 답이 온다.
    await page.evaluate((k, x) => window.__db[k].push(x), KIM, m(KIM, ME, now - f.card.at - 2, core.encodeSay(key(2), KIM, f.hash, 'agree', f.card.at + 2)));
    await page.keyboard.press('Escape'); await settle(200);
    await go(KIM); await settle(400);
    assert.match(await text(page, '#tk-list'), /둘이 약속했어요[\s\S]*김민수 님도 약속했어요/);
    await noCode(page);
    await shot(page, '09-약속됨');
    await press(page, '#tk-list .tkx-card button', '취소하기');
    await page.waitForFunction(() => document.querySelector('#tk-list').innerText.includes('내가 취소했어요'));
    assert.equal(core.saidOfMessage((await calls('talk_dm_send'))[1].text, ME)?.do, 'cancel');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('약속: 돈 이야기는 만들지 않는다 · 내 글에서 찾은 약속은 누를 때만', async () => {
  const d = new Date(Date.now() + 2 * 86400e3);
  const { page, errors, go, calls } = await open({ [KIM]: [m(ME, KIM, 60, (d.getMonth() + 1) + '월 ' + d.getDate() + '일 오후 3시에 도서관 앞에서 만나자')] });
  try {
    await go(KIM);
    await page.click('[data-pchip]');
    await page.waitForSelector('.tkx-sheet');
    assert.match(await text(page, '.tkx-sheet'), /도서관 앞에서 만나요[\s\S]*오후\s3:00/);
    assert.equal((await calls('talk_dm_send')).length, 0);
    await page.click('[data-k="row:what"]');
    await page.$eval('.tkx-sheet input', (i) => { i.value = '5만원 갚을게요'; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.click('[data-k="send"]');
    await page.waitForSelector('.tkx-bad');
    assert.match(await text(page, '.tkx-bad'), /돈이 오가는 약속은 아직/);
    assert.equal((await calls('talk_dm_send')).length, 0);
    await page.keyboard.press('Escape');
    assert.equal(await page.$('.tkx-sheet'), null);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('초대장: QR · 복사 · 크게 띄우기 · Esc', async () => {
  const { page, errors } = await open({ [KIM]: [m(KIM, ME, 900, '안녕하세요')] });
  try {
    await page.click('#tk-friendinvite');
    await page.waitForSelector('.tkx-code svg');
    assert.match(await text(page, '.tkx-invite'), /폰으로 찍으면 대화가 열려요[\s\S]*이름표 번호 wqnrwl/);
    await page.click('[data-i="copy"]');
    assert.match(await page.evaluate(() => window.__copied), /\nhttps:\/\/ravenvault\.ex\.erci\.se\/me\/npub1q+#k=/);
    await shot(page, '10-초대장');
    await page.click('[data-i="big"]'); await settle(200);
    assert.deepEqual(await page.$eval('.tkx-invite.full', (e) => { const r = e.getBoundingClientRect(); return [r.width, r.height, e.scrollHeight <= r.height]; }), [1440, 900, true]);
    await shot(page, '11-매장화면');
    await page.keyboard.press('Escape');
    assert.equal(await page.$('.tkx-invite'), null);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('작은 창(430): 입력줄이 창 아래에 붙고 · 대화 중엔 왼쪽 메뉴가 접히고 · 넘치지 않는다', async () => {
  const c = core.newChatPromise({ a: KIM, b: ME, by: 'both', what: '체육관에서 만나요', due: now + 86400, z: 540, at: now - 50 });
  const { page, errors, go } = await open({ [KIM]: [m(KIM, ME, 800, '토요일에 볼까요?'), m(KIM, ME, 50, core.encodePromise(key(2), c))], [SUA]: [m(SUA, ME, 300, core.encodeFriendAsk(MINE_K))] }, { width: 430, height: 820 });
  try {
    await page.evaluate(() => document.querySelector('#tk-back').click()); await settle(300);
    await shot(page, '12-작은창목록');
    await go(KIM); await settle(300);
    const r = await page.evaluate(() => { const b = (s) => document.querySelector(s).getBoundingClientRect(); return { h: innerHeight, composer: b('#page-talk .composer').bottom, nav: getComputedStyle(document.querySelector('body > nav')).display, wide: document.documentElement.scrollWidth }; });
    await shot(page, '13-작은창대화');
    assert.ok(r.h - r.composer <= 40, '입력줄 아래 빈 자리 ' + (r.h - r.composer) + 'px');
    assert.equal(r.nav, 'none'); assert.ok(r.wide <= 430);
    assert.match(await text(page, '.tkx-card'), /김민수 님이 약속하자고 해요[\s\S]*나도 약속해요/);
    await page.click('#tk-back'); await settle(200);
    assert.notEqual(await page.$eval('body > nav', (e) => getComputedStyle(e).display), 'none');
    await page.click('#tk-friendinvite'); await page.waitForSelector('.tkx-code svg'); await settle(200);
    await shot(page, '14-작은창초대장');
    assert.ok(await page.$eval('.tkx-invite', (e) => e.scrollWidth <= e.clientWidth));
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('사진이 많은 대화(80장): 보이는 것만 셋씩 받고 · 대화를 다시 그리지 않고 · 끝없이 받지 않는다', async () => {
  const many = Array.from({ length: 80 }, (_, i) => m(KIM, ME, 9000 - i * 90, '', { photo: true, width: 1200, height: 900 }));
  const { page, errors, go, calls } = await open({ [KIM]: many });
  try {
    await page.evaluate(() => { window.__redraw = 0; new MutationObserver((l) => l.forEach((x) => { if (x.addedNodes.length > 20) window.__redraw++; })).observe(document.getElementById('tk-list'), { childList: true }); });
    await go(KIM); await settle(900);
    const first = (await calls('talk_dm_photo')).length;
    assert.ok(first > 0 && first < 12, '처음엔 보이는 것만: ' + first);
    for (const y of [0, .25, .5, .75, 1, .5, 0]) { await page.$eval('#tk-list', (e, k) => { e.scrollTop = e.scrollHeight * k; }, y); await settle(350); }
    assert.ok(await page.$eval('#tk-list .tkx-photo', (b) => !!b.querySelector('img')), '굴려 올린 사진도 열린다');
    const n = (await calls('talk_dm_photo')).length; await settle(700);
    assert.equal((await calls('talk_dm_photo')).length, n, '가만히 있으면 더 받지 않는다');
    assert.ok(await page.evaluate(() => window.__most) <= 3, '한 번에 셋까지');
    assert.ok(await page.evaluate(() => window.__redraw) <= 4, '사진마다 대화를 다시 그리지 않는다: ' + await page.evaluate(() => window.__redraw));
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('남이 쓴 이상한 첫 줄(constructor)이 와도 목록이 살아 있다 · 가짜 약속 글은 사람이 쓴 줄이 다 보인다', async () => {
  for (const lang of ['ko', 'en', 'de']) {
    const { page, errors } = await open({ [KIM]: [m(KIM, ME, 90, 'hello')], [STR]: [m(STR, ME, 60, 'constructor\nrvpromise:v1:x'), m(STR, ME, 50, '__proto__\nsend me coins\nrvpromise:v1:{"c":1}')] }, { lang });
    try {
      assert.equal((await page.$$('#tk-chats [data-chat-key]')).length, 2, lang);
      assert.match(await text(page, `#tk-chats [data-chat-key="${STR}"] .tkc-last`), /__proto__ send me coins$/);
      await page.evaluate((k) => document.querySelector(`#tk-chats [data-chat-key="${k}"]`).click(), STR); await settle(500);
      assert.match(await text(page, '#tk-list'), /constructor/); await noCode(page);
      assert.deepEqual(errors, [], lang);
    } finally { await page.close(); }
  }
});

test('사진을 줄이는 사이 다른 대화로 옮기면 거기 쓰던 글은 나가지 않는다', async () => {
  const { page, errors, go, calls } = await open({ [KIM]: [m(KIM, ME, 90, '안녕')], [LEE]: [m(LEE, ME, 60, '안녕하세요')] });
  const paste = () => page.evaluate((src) => {
    const raw = Uint8Array.from(atob(src.split(',')[1]), (c) => c.charCodeAt(0)), d = new DataTransfer(); d.items.add(new File([raw], 'a.png', { type: 'image/png' }));
    document.getElementById('tk-text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
  }, PNG);
  try {
    await page.evaluate(() => { const was = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (...a) { setTimeout(() => was.apply(this, a), 700); }; });
    await go(LEE); await page.type('#tk-text', '이영희에게 쓰다 만 글');
    await go(KIM); await paste(); await page.waitForFunction(() => !document.getElementById('tk-photobox').hidden);
    await page.type('#tk-text', '김민수에게 쓴 글'); await page.click('#tk-send'); await settle(150);
    await go(LEE); await settle(1300);
    assert.deepEqual((await calls('talk_dm_photo_send')).map((c) => c.to), [[KIM]]);
    assert.equal((await calls('talk_dm_send')).length, 0);
    assert.equal(await page.$eval('#tk-text', (e) => e.value), '이영희에게 쓰다 만 글');
    await go(KIM); assert.equal(await page.$eval('#tk-text', (e) => e.value), '김민수에게 쓴 글', '못 간 글은 원래 대화에 남는다');
    // 옮기지 않으면 사진과 글이 차례로 간다.
    await paste(); await page.waitForFunction(() => !document.getElementById('tk-photobox').hidden);
    await page.click('#tk-send'); await page.waitForFunction(() => window.__calls.some((c) => c[0] === 'talk_dm_send'));
    assert.equal((await calls('talk_dm_send'))[0].text, '김민수에게 쓴 글');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('단톡 약속: 간 사람만 「보냈어요」 · 못 간 사람은 이름을 말한다', async () => {
  const group = { ...m(KIM, ME, 90, '토요일에 모여요'), members: [ME, KIM, LEE].sort(), subject: '운동 모임' };
  const { page, errors, go, calls } = await open({ g1: [group] });
  try {
    await page.evaluate(() => { const was = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a) => { if (c === 'talk_dm_send') { await new Promise((r) => setTimeout(r, 400)); if (a.to[0] === window.__no) throw '쪽지를 보내지 못했습니다.'; } return was(c, a); }; });
    await page.evaluate((k) => { window.__no = k; }, LEE);
    await go('g1');
    await page.click('#tk-promise'); await page.waitForSelector('.tkx-sheet');
    await page.type('.tkx-sheet input', '체육관에서 만나요'); await page.keyboard.press('Enter');
    await page.click('[data-k="row:when"]'); await page.click('[data-k="half:pm"]'); await page.click('[data-k="h:7"]'); await page.click('.tkx-foot [data-k="row:when"]');
    await page.click('[data-k="row:people"]'); await page.click(`[data-k="p:${KIM}"]`); await page.click(`[data-k="p:${LEE}"]`);
    await settle(250); await shot(page, '15-단톡약속');
    await page.click('.tkx-sheet [data-k="send"]'); await settle(200);
    assert.doesNotMatch(await text(page, '#tk-note'), /보냈어요/, '가기 전에는 보냈다고 하지 않는다');
    await page.waitForFunction(() => /못 보냈어요/.test(document.getElementById('tk-note').textContent));
    assert.match(await text(page, '#tk-note'), /^김민수에게 보냈어요[\s\S]*이영희에게는 못 보냈어요/);
    assert.equal((await calls('talk_dm_send')).length, 1);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('GIF: 적힌 글·앱 정보·끝에 붙은 것은 떼고 그림과 반복만', () => {
  const s = (x) => [...Buffer.from(x, 'latin1')];
  const head = [...s('GIF89a'), 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255], loop = [0x21, 0xff, 11, ...s('NETSCAPE2.0'), 3, 1, 0, 0, 0], gce = [0x21, 0xf9, 4, 0, 10, 0, 0, 0], img = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
  const note = [0x21, 0xfe, 9, ...s('GPS 37.34'), 0], xmp = [0x21, 0xff, 11, ...s('XMP DataXMP'), 5, ...s('place'), 0];
  const out = [...core.cleanGif(new Uint8Array([...head, ...note, ...loop, ...xmp, ...gce, ...img, ...gce, ...img, 0x3b, ...s('tail-secret')]))];
  assert.deepEqual(out, [...head, ...loop, ...gce, ...img, ...gce, ...img, 0x3b]);
  const fat = [0x21, 0xf9, 4, 0, 10, 0, 0, 6, ...s('secret'), 0];
  assert.deepEqual([...core.cleanGif(new Uint8Array([...head, ...fat, ...img, 0x3b]))], [...head, ...img, 0x3b], '덧붙인 글은 떨어진다');
  assert.throws(() => core.cleanGif(new Uint8Array([...head, 0x21, 0xfe, 200, 1, 2])));
});

test('소리: 보낼 때와 약속한 순간이 다르고, 알림 소리를 끄면 나지 않는다', async () => {
  for (const off of [false, true]) {
    const o = await open({ [KIM]: [m(KIM, ME, 60, '안녕')] });
    await o.page.evaluate((x) => { if (x) localStorage.setItem('playx-raven-talk-sound', '0'); window.__snd = []; const f = window.fetch; window.fetch = (u, ...a) => { const n = /sounds\/(\w+)\.mp3/.exec(String(u)); if (n) window.__snd.push(n[1]); return f(u, ...a); }; }, off);
    await o.go(KIM);
    assert.deepEqual(await o.page.evaluate(() => window.__snd), [], '지난 글을 읽는데 소리가 났다');
    await o.page.type('#tk-text', '응 안녕'); await o.page.keyboard.press('Enter'); await settle(500);
    assert.deepEqual(await o.page.evaluate(() => window.__snd), off ? [] : ['send']);
    await o.page.close();
  }
});
