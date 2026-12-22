// 「이 컴퓨터 → RVN 노드」 — 노드가 살아 있는데 답이 늦을 때의 카드(src/node-start.ts · main.ts). 실제 Chrome, 빌드된 dist, 합성 자료.
// 12-07 신고 「이게 켜진 건가요? 3시간째인데」: 114분째 「켜기 시작」 + 「30분~1시간」이던 화면.
//   node --test scripts/node-start-browser.test.mjs      (RV_DIST=<dist> 면 그 dist 를 쓴다 · RV_NODE_SHOTS=<폴더> 면 400·1440 사진을 남긴다)
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..');
const SHOTS = process.env.RV_NODE_SHOTS || '';
const BANNED = ['스트리밍', 'Suno', '수노', '당근', '에스크로', '안심 결제', '안전거래', '보장', '보호', '환불 보장', '보상', '수익', '이자', '벌기', '시세', '투자'];
const BUSY = '노드가 바빠서 바로 답하지 못했어요. 켜지는 중이거나 장부를 따라잡는 중일 수 있어요.'; // raven.rs BUSY_SAY
const SYNC = { known: true, booting: false, done: false, exited: false, stalled: false, phase: 'unknown', say: '', syncing: true, sync_stalled: false, progress: 0.372, height: 1234567, tip_date: '2020-04-25', peer_height: 4512000, quiet_secs: 2, eta_secs: 5 * 3600, elapsed_secs: null };
let work, dist, server, origin, browser;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-node-start-'));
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
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
});
after(async () => { await browser?.close(); server?.close(); if (work) rmSync(work, { recursive: true, force: true }); });

/** 노드 상태 물음은 `node` 대로(글자면 그 말로 던진다) · 노드 기록은 `boot` · 디스크는 `disk`. */
async function open({ node, boot, disk = { known: true, short: false, free_gb: 120, need_gb: 40 } }, [w, h] = [1440, 900]) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width: w, height: h });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', (r) => ((new URL(r.url()).origin === origin && r.method() === 'GET') ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: true, seller: false });
  await page.evaluateOnNewDocument((node, boot, disk) => {
    localStorage.setItem('rv-v2-backup-reminded', '1'); localStorage.setItem('playx-raven-lang', 'ko');
    const real = window.__TAURI_INTERNALS__.invoke;
    window.__nodeCalls = [];
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'node_status') { if (typeof node === 'string') throw node; return node; }
      if (cmd === 'wallet_balance' && typeof node === 'string') throw node;
      if (cmd === 'node_boot_progress') return boot;
      if (cmd === 'start_disk_check') return disk;
      if (cmd === 'node_reachability') return { state: 'unknown' };
      if (['services_stop', 'services_start', 'node_log_tail'].includes(cmd)) { window.__nodeCalls.push(cmd); return cmd === 'node_log_tail' ? { ok: true, path: '/public-fixture/debug.log', size_mb: 1, lines: ['UpdateTip: new best=00 height=1234567'] } : { started: [{ what: '노드' }], skipped: [] }; }
      return real(cmd, args);
    };
  }, node, boot, disk);
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on'), { timeout: 20000 });
  await page.evaluate(() => document.querySelector('nav a[data-page="parts"], [data-part="node"]')?.click());
  await page.waitForFunction(() => document.querySelector('#pt-body .card h3'), { timeout: 15000 });
  return { page, errors };
}
const text = (page) => page.$eval('#pt-body', (b) => b.textContent.replace(/\s+/g, ' ').trim());
/** 가로 넘침 · 단추 글자 한 줄 · 단추가 카드 안에 있는가. */
const layout = () => {
  const body = document.getElementById('pt-body');
  const card = body.querySelector('.card').getBoundingClientRect();
  const btns = [...body.querySelectorAll('button')].filter((b) => b.offsetParent);
  // 글자가 놓인 줄 수를 직접 센다(단추 높이로 어림하지 않는다).
  const oneLine = btns.every((b) => { const r = document.createRange(); r.selectNodeContents(b); return new Set([...r.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size === 1 && b.scrollWidth <= b.clientWidth + 1; });
  const inside = btns.every((b) => { const r = b.getBoundingClientRect(); return r.left >= card.left - 1 && r.right <= card.right + 1; });
  return { overflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth), cardOverflow: Math.max(0, body.scrollWidth - body.clientWidth), buttons: btns.map((b) => b.textContent.trim()), oneLine, inside, visible: card.width > 200 };
};
async function shot(page, name) {
  if (!SHOTS) return;
  await page.evaluate(() => document.getElementById('pt-body').scrollIntoView({ block: 'start' }));
  await new Promise((r) => setTimeout(r, 250));
  await page.screenshot({ path: join(SHOTS, name) });
}
const SIZES = [[400, 860], [1440, 900]];

test('신고 그대로(바빠서 답이 늦고 기록은 장부 받는 중): 진행률·블록·남은 시간 · 「켜기 시작」「30분~1시간」 없음 · 400·1440', { timeout: 600_000 }, async () => {
  for (const size of SIZES) {
    const { page, errors } = await open({ node: BUSY, boot: SYNC }, size);
    try {
      assert.equal(await page.$eval('#pt-body .card', (c) => c.dataset.nodeStart), 'sync');
      const s = await text(page);
      assert.match(s, /장부를 받는 중입니다/);
      assert.match(s, /장부 받는 중 37\.2% · 블록 1,234,567 \/ 4,512,000/);
      assert.match(s, /2020-04-25 까지의 장부를 받았어요/);
      assert.match(s, /남은 시간 약 5시간/);
      assert.match(s, /몇 시간에서 하루 넘게/);
      assert.doesNotMatch(s, /켜기 시작|30분~1시간|노드가 시작하는 중|꺼져 있습니다/);
      for (const w of BANNED) assert.ok(!s.includes(w), `${size[0]}: 금지어 「${w}」`);
      await shot(page, `node-sync-${size[0]}.png`);
      const m = await page.evaluate(layout);
      assert.ok(m.visible, `${size[0]}: 카드가 안 보임`);
      assert.equal(m.overflow, 0, `${size[0]}: 가로 넘침`); assert.equal(m.cardOverflow, 0, `${size[0]}: 카드 넘침`);
      assert.deepEqual(m.buttons, [], '멈추지 않았으면 단추를 내밀지 않는다');
      // 표시등도 「장부 여는 중」이 아니라 받는 중 퍼센트를 말한다.
      await page.waitForFunction(() => document.getElementById('d-node-t')?.textContent === '노드 37%', { timeout: 15000 });
      // 홈도 몇 시간씩 「시작하는 중」이라고 하지 않는다.
      assert.equal(await page.$eval('#overview-node', (e) => e.textContent.trim()), '동기화 37.2%');
      assert.equal(await page.$eval('#overview-balance', (e) => e.textContent.trim()), '장부를 다 받으면 나와요');
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }
});

test('진짜 막힘(받는 중인데 기록이 16분째 그대로): 이유 한 줄 + 단추 셋이 한 줄 글자로 · 「노드 껐다 켜기」가 실제로 껐다 켠다', { timeout: 600_000 }, async () => {
  for (const size of SIZES) {
    const { page, errors } = await open({ node: BUSY, boot: { ...SYNC, sync_stalled: true, quiet_secs: 16 * 60, eta_secs: null }, disk: { known: true, short: true, free_gb: 3, need_gb: 40 } }, size);
    try {
      const s = await text(page);
      assert.match(s, /노드 기록이 16분째 그대로예요 · 블록 1,234,567 에서 멈춘 것 같아요/);
      assert.match(s, /① 인터넷 연결 ② 이 컴퓨터의 남은 디스크 공간 ③ 노드 껐다 켜기/);
      assert.match(s, /디스크 남은 공간이 3GB예요/);
      assert.doesNotMatch(s, /남은 시간/);
      for (const w of BANNED) assert.ok(!s.includes(w), `${size[0]}: 금지어 「${w}」`);
      await shot(page, `node-stuck-${size[0]}.png`);
      const m = await page.evaluate(layout);
      assert.deepEqual(m.buttons, ['노드 껐다 켜기', '노드가 뭐 하는지 보기', '기록과 함께 알리기']);
      assert.ok(m.oneLine, `${size[0]}: 단추 글자가 두 줄`); assert.ok(m.inside, `${size[0]}: 단추가 카드 밖`);
      assert.equal(m.overflow, 0, `${size[0]}: 가로 넘침`); assert.equal(m.cardOverflow, 0, `${size[0]}: 카드 넘침`);
      await page.click('#nd-log');
      await page.waitForFunction(() => /height=1234567/.test(document.getElementById('nd-logbox')?.textContent || ''), { timeout: 10000 });
      await page.click('#nd-restart');
      await page.waitForFunction(() => window.__nodeCalls.includes('services_start'), { timeout: 15000 });
      assert.deepEqual(await page.evaluate(() => window.__nodeCalls.filter((c) => c !== 'node_log_tail')), ['services_stop', 'services_start']);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }
});

test('켜지는 중은 단계와 시간을 말하고 · 처음 받는 시간을 정직하게 적는다 · 바쁨만 있으면 켜져 있다고만 말한다', { timeout: 600_000 }, async () => {
  for (const size of SIZES) {
    const boot = { known: true, booting: true, done: false, exited: false, stalled: false, phase: 'chainstate', say: '장부(코인 상태) 여는 중', elapsed_secs: 200, quiet_secs: 30, syncing: false, progress: null };
    const { page, errors } = await open({ node: 'getblockchaininfo: Loading block index...', boot }, size);
    try {
      const s = await text(page);
      assert.equal(await page.$eval('#pt-body .card', (c) => c.dataset.nodeStart), 'boot');
      assert.match(s, /노드가 시작하는 중입니다/);
      assert.match(s, /노드가 켜지는 중 · 장부\(코인 상태\) 여는 중/);
      assert.match(s, /켜진 지 3분째 · 마지막 기록 30초 전/);
      assert.match(s, /몇 시간에서 하루 넘게/);
      assert.doesNotMatch(s, /30분~1시간/);
      const m = await page.evaluate(layout);
      assert.equal(m.overflow, 0, `${size[0]}: 가로 넘침`); assert.equal(m.cardOverflow, 0);
      assert.deepEqual(errors, []);
      await shot(page, `node-boot-${size[0]}.png`);
    } finally { await page.close(); }
  }
  const { page, errors } = await open({ node: BUSY, boot: { known: true, booting: false, done: true, syncing: false, progress: 0.99999, height: 4512345, quiet_secs: 40 } });
  try {
    const s = await text(page);
    assert.equal(await page.$eval('#pt-body .card', (c) => c.dataset.nodeStart), 'busy');
    assert.match(s, /노드가 바빠서 답이 늦어요/);
    assert.match(s, /노드는 켜져 있어요\. 하던 일을 마치면 잔액과 상태가 다시 나와요\./);
    assert.doesNotMatch(s, /켜기 시작|장부 받는 중/);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('노드가 답할 때: 장부 끝을 아직 모르면(처음 켬) 「지금 바로 됩니다」가 아니라 「아직 다른 노드와 연결 중」', { timeout: 600_000 }, async () => {
  const rowOf = (page, label) => page.$eval('#pt-body', (b, l) => [...b.querySelectorAll('.kv')].find((r) => r.querySelector('b').textContent.trim() === l)?.querySelector('span').textContent.trim() ?? null, label);
  const fresh = await open({ node: { peers: 2, blocks: 0, headers: 0, progress: 0.000001, behind: 0, behind_honest: true, tip_time: 1514999494, synced: true }, boot: null });
  try {
    await fresh.page.waitForFunction(() => /연결/.test(document.getElementById('pt-body')?.textContent || ''), { timeout: 15000 });
    assert.equal(await rowOf(fresh.page, '결제 확인'), '아직 다른 노드와 연결 중이에요 (연결 2곳)');
    const s = await text(fresh.page);
    assert.match(s, /장부 끝이 어디인지 아직 몰라요/);
    assert.doesNotMatch(s, /지금 바로 됩니다/);
    assert.deepEqual(fresh.errors, []);
  } finally { await fresh.page.close(); }
  // 다 따라잡은 노드는 그대로다.
  const full = await open({ node: { peers: 8, blocks: 4600000, headers: 4600000, progress: 1, behind: 0, behind_honest: true, tip_time: Math.floor(Date.now() / 1000) - 60, synced: true }, boot: null });
  try {
    await full.page.waitForFunction(() => /연결/.test(document.getElementById('pt-body')?.textContent || ''), { timeout: 15000 });
    assert.equal(await rowOf(full.page, '결제 확인'), '지금 바로 됩니다');
    assert.deepEqual(full.errors, []);
  } finally { await full.page.close(); }
});

// 12-23 키오스크: 켠 직후 파일창고(IPFS)가 늦어 pin_list 가 한 번 실패하자 「보관함」이 통째로 비고 다시 읽지 않았다.
test('12-23 파일창고가 늦어도 내 자산은 바로 보이고, 노드가 늦으면 잠시 뒤 다시 읽는다', async () => {
  const synced = { blocks: 100, headers: 100, progress: 1, peers: 8, synced: true, behind: 0 };
  for (const slow of ['pin_list', 'list_assets']) {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (r) => ((new URL(r.url()).origin === origin && r.method() === 'GET') ? r.continue() : r.abort()));
    await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: true, seller: false });
    await page.evaluateOnNewDocument((slow, synced) => {
      localStorage.setItem('rv-v2-backup-reminded', '1'); localStorage.setItem('playx-raven-lang', 'ko');
      const real = window.__TAURI_INTERNALS__.invoke; window.__n = { pin_list: 0, list_assets: 0 };
      window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        if (cmd === 'node_status') return synced;
        if (cmd in window.__n) window.__n[cmd]++;
        if (cmd === slow && performance.now() < 4000) throw 'IPFS daemon is not reachable';
        return real(cmd, args);
      };
    }, slow, synced);
    await page.goto(origin + '/', { waitUntil: 'networkidle0' });
    const things = () => page.$$eval('#v2-mine-list .v2-thing', (x) => x.length);
    // 파일창고만 늦으면 바로 보인다. 노드가 늦으면 비어 있다가 스스로 다시 읽는다.
    if (slow === 'pin_list') assert.ok(await things() > 0, '파일창고가 늦어도 목록은 보인다');
    else assert.equal(await things(), 0);
    await page.waitForFunction(() => performance.now() > 16_000, { timeout: 20_000 });
    await page.waitForFunction(() => document.querySelectorAll('#v2-mine-list .v2-thing').length > 0, { timeout: 5000 });
    const seen = await page.evaluate(() => ({ ...window.__n }));
    await new Promise((r) => setTimeout(r, 12_000));
    assert.deepEqual(await page.evaluate(() => ({ ...window.__n })), seen, `${slow}: 성공한 뒤에는 되풀이하지 않는다`);
    await page.close();
  }
});
