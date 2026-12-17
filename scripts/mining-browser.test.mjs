// 「채굴」 카드 — 자동 설정(miner_plan) · 한 번에 켜기 · 스스로 꺼진 이유. 실제 Chrome, 빌드된 dist, 합성 자료(채굴기는 켜지 않는다).
//   node --test scripts/mining-browser.test.mjs   (RV_DIST=<dist> · RV_MINE_SHOTS=<폴더>)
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

const root = resolve(import.meta.dirname, '..'), SHOTS = process.env.RV_MINE_SHOTS || '';
let work, dist, server, origin, browser;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-mining-'));
  if (process.env.RV_DIST && existsSync(join(process.env.RV_DIST, 'index.html'))) dist = process.env.RV_DIST;
  else { dist = join(work, 'dist'); execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); }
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

const OK = { chipset: 'NVIDIA GeForce RTX 3060 Ti', can_mine: true, code: 'ok', need_gb: '6.2', apple_silicon: false };
const READY = { gpu: OK, can_mine: true, ready: true, miner: 'T-Rex', maker_fee: 1, path: 'C:\\Users\\shop\\Downloads\\t-rex-0.26.8-win\\t-rex.exe', url: 'https://github.com/trexminer/T-Rex/releases/latest' };

async function open(plan, { lang = 'ko', size = [1440, 900], mode = 'shop', fail = '', dies = false } = {}) {
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width: size[0], height: size[1] });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', (r) => ((new URL(r.url()).origin === origin && r.method() === 'GET') ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: true, seller: false });
  await page.evaluateOnNewDocument((plan, lang, mode, fail, dies) => {
    localStorage.setItem('rv-v2-backup-reminded', '1'); localStorage.setItem('playx-raven-lang', lang);
    const real = window.__TAURI_INTERNALS__.invoke; let on = false, fell = null;
    window.__calls = [];
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'mode_get') return { mode, chosen: true };
      if (cmd === 'miner_plan') return typeof plan === 'function' ? plan() : (window.__plan ?? plan);
      if (cmd === 'detect_gpu') return plan.gpu;
      if (cmd === 'gpu_presets') return [{ name: 'RTX 3060', mh: 22, watts: 115 }, { name: 'RTX 3060 Ti', mh: 27, watts: 130 }, { name: '직접 입력', mh: 0, watts: 0 }];
      if (cmd === 'known_pools') return [{ name: '2Miners', url: 'asia-rvn.2miners.com:6060' }, { name: 'HeroMiners', url: 'kr.ravencoin.herominers.com:1140' }];
      if (cmd === 'power_curve') return { power: 70, hash_ratio: 0.9, efficiency: 1.28, noise: '조용한 편입니다' };
      if (cmd === 'mac_miners') return [{ name: 'MacMiner', what: 'v0.4.0부터 KAWPOW.', url: 'https://xcreate.com/macminer/' }];
      if (cmd === 'mining_address') return 'RPublicFixtureMiningAddress0000000';
      if (cmd === 'mining_reality') return { rvn_per_day: 12.3, income_krw: 95, power_krw: 327, net_krw: -232, share: 3e-6, contribution: { solo_days_per_block: 250 } };
      if (cmd === 'mining_status') return { blocks: 4600000, difficulty: 50000, network_hps: 7e12 };
      if (cmd === 'miner_command') { window.__calls.push([cmd, args]); return { trex: `t-rex -a kawpow -o stratum+tcp://${args.pool} -u ${args.address}.rig1 -p x --api-bind-http 0 --pl 70`, gminer: `miner --algo kawpow --server ${args.pool} --user ${args.address}.rig1 --pass x --pl 70`, nbminer: `nbminer -a kawpow -o stratum+tcp://${args.pool} -u ${args.address}.rig1 --power-limit 70%`, kawpow: `kawpowminer -P stratum+tcp://${args.address}.rig1@${args.pool}`, note: '풀 안내를 따르세요.' }; }
      if (cmd === 'miner_start') { window.__calls.push([cmd, args]); if (fail) throw fail; if (dies) fell = { miner: 'T-Rex', minutes: 0, code: 1, said: ['No usable devices <img src=x>'] }; else on = true; return { running: true }; }
      if (cmd === 'miner_stop') { window.__calls.push([cmd, args]); const was = on; on = false; return { running: false, was_running: was }; }
      if (cmd === 'miner_running') return on ? { running: true, minutes: 0, miner: 'T-Rex', pool: 'asia-rvn.2miners.com:6060', power_set: true, last: 'GPU #0: 24.31 MH/s' } : { running: false, fell };
      if (cmd === 'open_external') { window.__calls.push([cmd, args]); return null; }
      return real(cmd, args);
    };
  }, plan, lang, mode, fail, dies);
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('[id^="page-"].on'), { timeout: 20000 });
  // 사람이 가는 길 그대로: 「이 컴퓨터」 → 채굴 → 「켜는 곳으로」.
  await page.evaluate(() => document.querySelector('[data-page="parts"]')?.click());
  await page.evaluate(() => document.querySelector('.tab[data-part="mine"]').click());
  await page.waitForFunction(() => document.querySelector('[data-goto="mine-net-box"]'), { timeout: 10000 });
  await page.evaluate(() => document.querySelector('[data-goto="mine-net-box"]').click());
  await page.waitForFunction(() => document.getElementById('mine-net-box')?.getClientRects().length, { timeout: 10000 });
  await page.waitForFunction(() => document.getElementById('mn-detect')?.textContent, { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 600));
  const see = (id) => page.$eval('#' + id, (e) => ({ shown: e.getClientRects().length > 0, text: e.innerText.replace(/\s+/g, ' ').trim() }));
  const shot = async (n) => { if (!SHOTS) return; await page.$eval('#mine-net-box', (e) => e.scrollIntoView({ block: 'start' })); await new Promise((r) => setTimeout(r, 250)); await (await page.$('#mine-net-box')).screenshot({ path: join(SHOTS, n + '.png') }); };
  const press = (id) => page.$eval('#' + id, (b) => b.click());
  return { page, see, shot, press, errors, calls: (c) => page.evaluate((c) => window.__calls.filter((x) => x[0] === c).map((x) => x[1]), c) };
}

test('준비됨: 카드가 보이고 「채굴 켜기」 한 번 — 빈 칸은 앱이 채운다', async () => {
  for (const mode of ['shop', 'wallet', 'help']) {
    const s = await open(READY, { mode });
    assert.ok((await s.see('mine-net-box')).shown, `${mode}: 채굴 카드가 숨겨져 있다`);
    assert.match((await s.see('mn-ready')).text, /채굴 프로그램을 찾았어요: T-Rex \(t-rex-/);
    assert.equal(await s.page.$eval('#mn-gpu', (e) => e.selectedOptions[0].textContent.includes('3060 Ti')), true, '알아본 카드로 셈한다');
    assert.equal(await s.page.$eval('#mn-tune', (e) => e.open), false);
    await s.shot(`ready-${mode}`);
    await s.press('mn-run'); await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(await s.calls('miner_start'), [{ binary: READY.path, pool: '', worker: '', power: 70 }]);
    assert.match((await s.see('mn-runstate')).text, /캐는 중 · 0분째.*고장이 아니에요/);
    assert.deepEqual([(await s.see('mn-run')).shown, (await s.see('mn-halt')).shown], [false, true], '캐는 중에는 「끄기」만');
    await s.shot(`running-${mode}`);
    await s.press('mn-halt'); await new Promise((r) => setTimeout(r, 300));
    assert.equal((await s.see('mn-runstate')).text, '');
    assert.deepEqual(s.errors, []); await s.page.close();
  }
});

test('채굴기 없음: 받기 하나만 빛나고, 다시 찾기로 이어진다', async () => {
  const s = await open({ ...READY, ready: false, path: null }, { size: [760, 900] });
  assert.match((await s.see('mn-ready')).text, /채굴 프로그램 T-Rex만 받으면 돼요.*다시 찾기/);
  assert.equal((await s.see('mn-run')).shown, false, '채굴기가 없으면 할 일은 「받기」 하나');
  await s.shot('missing'); await s.press('mn-get');
  assert.deepEqual(await s.calls('open_external'), [{ url: READY.url }]);
  await s.page.evaluate((p) => { window.__plan = p; }, READY); await s.press('mn-again'); await new Promise((r) => setTimeout(r, 300));
  assert.match((await s.see('mn-ready')).text, /채굴 프로그램을 찾았어요/);
  assert.equal((await s.see('mn-run')).shown, true);
  await s.page.close();
});

test('전력을 못 줄이는 프로그램: 100% 로 셈하고 그렇게 말한다 · AMD 는 시험 전이라고 말한다', async () => {
  const s = await open({ ...READY, miner: 'kawpowminer', maker_fee: 0, can_limit: false, amd: true });
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await s.page.$eval('#mn-power', (b) => [b.disabled, b.value]), [true, '100']);
  assert.match(await s.page.$eval('#mn-powernote', (e) => e.textContent), /100%로 셈했어요/);
  assert.match((await s.see('mn-ready')).text, /AMD 카드는 아직/);
  assert.deepEqual(s.errors, []); await s.page.close();
});

test('못 켬 · 스스로 꺼짐: 이유를 말하고 켜진 척하지 않는다', async () => {
  let s = await open(READY, { fail: '채굴 풀에 연결하지 못했어요. 인터넷을 확인해 주세요.' });
  await s.press('mn-run'); await new Promise((r) => setTimeout(r, 400));
  assert.match((await s.see('mn-runnote')).text, /풀에 연결하지 못했어요/);
  assert.equal(await s.page.$eval('#mn-run', (b) => b.disabled), false); await s.page.close();
  s = await open(READY, { dies: true });
  await s.press('mn-run'); await new Promise((r) => setTimeout(r, 400));
  const t = (await s.see('mn-runstate')).text;
  assert.match(t, /채굴이 멈췄어요.*드라이버/, '할 일을 사람 말로');
  assert.equal(await s.page.$eval('#mn-runstate pre', (e) => e.textContent), 'No usable devices <img src=x>', '채굴기 말은 글자로만');
  assert.ok(!(await s.see('mn-runnote')).text.includes('켰어요')); await s.shot('fell'); await s.page.close();
});

test('못 캐는 컴퓨터: 켜기 단추 대신 다른 기계로 받는 길', async () => {
  const s = await open({ gpu: { chipset: 'Apple M1 Max', can_mine: false, code: 'mac', apple_silicon: true }, can_mine: false, ready: false });
  assert.equal((await s.see('mn-acts')).shown, false);
  assert.equal(await s.page.$eval('#mn-other', (e) => e.open), true);
  await s.press('mn-addr'); await new Promise((r) => setTimeout(r, 300));
  assert.match((await s.see('mn-setup')).text, /RPublicFixtureMiningAddress.*주소 복사/);
  assert.equal((await s.see('mn-addr')).shown, false);
  assert.match(await s.page.$eval('#mn-setup details', (d) => d.textContent), /RPublicFixtureMiningAddress0000000\.rig1@asia-rvn/);
  assert.equal((await s.calls('miner_command'))[0].pool, 'asia-rvn.2miners.com:6060', '다른 기계 명령에 빈 풀을 주지 않는다');
  await s.shot('mac'); await s.page.close();
});

test('영어·일본어에 새 문구의 한국어가 남지 않는다', async () => {
  for (const lang of ['en', 'ja']) {
    const s = await open({ ...READY, ready: false, path: null }, { lang });
    for (const id of ['mn-detect', 'mn-ready', 'mn-acts', 'mn-calc']) { const t = (await s.see(id)).text; assert.doesNotMatch(t, /[가-힣]/, `${lang} ${id}: ${t}`); }
    await s.shot('missing-' + lang); await s.page.close();
  }
});
