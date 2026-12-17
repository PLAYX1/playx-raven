// 장터 「중고」 칸(src/used-market.ts · src-tauri/src/used_listing.rs) — 진짜 Chrome + 가짜 Tauri. 릴레이·노드·지갑·네트워크는 실행하지 않는다.
// 대표 보고(12-07): 「장터에 2개 상품이 있었는데 … 모바일에는 나오는데 데스크탑에는 안 보이네」 — 데스크탑에는 중고 글을 읽는 길이 없었다.
// ① 소스 규칙: 읽기 전용(서명·결제·올리기 명령 없음) · 금지어 없음 · 문구가 사전에 있음.
// ② 부품: 폰·웹에 보이는 중고 글이 그려진다 · 첫 사진은 러스트가 지문을 확인해 준 data: 주소만 · 누르면 그 글의 공개 주소(/u/<판매자>/<글 번호>)만 기본 브라우저로 · 틀린 줄은 안 그림 · 빈 목록이면 칸을 접음 · 못 읽음.
// ③ 실제 앱(dist): 장터를 열면 「중고」 칸에 물건이 보인다 · 400·1440 폭에서 가로 넘침 없음 · 단추 글자 한 줄 · 금지어 없음 · 바깥 요청 0.
//    화면 사진: RV_USED_SHOTS=<폴더> 이면 400·1440 사진을 남긴다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, extname, sep } from 'node:path';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';

const root = resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const SHOTS = process.env.RV_USED_SHOTS || '';
const out = await build({ entryPoints: [join(root, 'scripts/fixtures/used-market-entry.ts')], bundle: true, write: false, platform: 'browser', format: 'iife', logLevel: 'silent', outdir: 'out', loader: { '.css': 'css' } });
const js = out.outputFiles.find((f) => f.path.endsWith('.js')).text;
const css = out.outputFiles.find((f) => f.path.endsWith('.css')).text;
const BANNED = ['스트리밍', 'Suno', '수노', '당근', '에스크로', '안심', '안전거래', '보장', '보호', '환불', '보상', '수익', '이자', '벌기', '시세', '투자'];
const HTML = `<!doctype html><meta charset=utf-8><style>:root{--bg:#fbfbfe;--panel:#fff;--text:#161d2b;--muted:#4b5568;--faint:#7a8296;--line:#dde3f0;--ok:#226B43;--warn:#96601A;--danger:#B32B22;--brand:#5874cf}
body{font:15px -apple-system,sans-serif;background:var(--bg);color:var(--text);margin:0;padding:16px}.card{border:1px solid var(--line);border-radius:16px;background:var(--panel)}button{font:inherit;padding:8px 16px;border-radius:12px;border:1px solid var(--line);background:var(--panel)}</style><section id="page-trade"><div class="um" id="um-host"></div></section>`;

// 던져 버리는 가짜 값(진짜 열쇠 아님) — 운영에 지금 보이는 두 글과 같은 모양.
const S1 = 'f0'.repeat(32), S2 = 'd1'.repeat(32), S3 = 'a7'.repeat(32);
const PH = 'c3'.repeat(32), PH2 = 'e5'.repeat(32); // 사진 지문(가짜)
const ROWS = [
  { id: 'c2637e897844aee4189be86aa2280209', seller: S1, title: '二手苹果手机', priceRvn: '2000000', giveaway: false, status: 'open', delivery: false, category: 'digital', photos: 0, listedAt: 1796579621, url: 'https://evil.example/x' },
  { id: '9e6430b357cf21a896d62b51b22db4c2', seller: S2, title: 'Free JackdawCash', priceRvn: '0', giveaway: true, status: 'open', delivery: false, category: 'etc', photos: 0, listedAt: 1795852374 },
  { id: 'a-long-one_0001', seller: S3, title: '거의 새것 접이식 자전거 20인치 — 헬멧·자물쇠·전조등까지 함께 드려요 직접 보고 가져가세요', priceRvn: '12.5', giveaway: false, status: 'reserved', delivery: true, category: 'sports', photos: 3, photo: PH, listedAt: 1795000000 },
];

let browser, work, dist, server, origin;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'rv-used-'));
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, userDataDir: join(work, 'profile'), args: ['--no-first-run', '--disable-background-networking'] });
});
after(async () => { await browser?.close(); server?.close(); if (work) rmSync(work, { recursive: true, force: true }); });

async function part(cfg, width = 1100) {
  const page = await browser.newPage();
  await page.setViewport({ width, height: 800 });
  const requests = [];
  page.on('request', (r) => { if (!r.url().startsWith('data:')) requests.push(r.url()); }); // data: 사진은 바깥 요청이 아니다
  await page.setContent(HTML);
  requests.length = 0;
  await page.evaluate(() => {
    window.__net = [];
    const f = window.fetch; window.fetch = (...a) => { window.__net.push(String(a[0])); return f(...a); };
    window.WebSocket = class { constructor(u) { window.__net.push(String(u)); throw Error('blocked'); } };
  });
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: js });
  await page.evaluate((c) => window.__boot(c), cfg);
  return { page, requests };
}
const titles = (page) => page.$$eval('.um-card h4', (els) => els.map((e) => e.textContent));

/* ── ① 소스 규칙 ───────────────────────────────────────────────────── */
test('읽기 전용: 화면은 used_browse 하나만 부르고 · 러스트는 서명·결제·올리기 길을 부르지 않는다', () => {
  const ts = read('src/used-market.ts');
  assert.deepEqual([...ts.matchAll(/invoke<[^>]*>\("([a-z_]+)"/g)].map((m) => m[1]).sort(), ['used_browse', 'used_photo']);
  assert.doesNotMatch(ts, /fetch\(|WebSocket|<img|https?:\/\/(?!ravenvault\.ex\.erci\.se)|passphrase|ensureUnlocked/, '화면이 바깥에 묻거나 지갑을 연다');
  assert.doesNotMatch(read('src-tauri/tauri.conf.json').match(/"connect-src": "[^"]*"/)[0], /nostr\.build|blossom/, 'CSP 를 넓히지 않는다');
  const rs = read('src-tauri/src/used_listing.rs');
  const body = rs.slice(0, rs.indexOf('#[cfg(test)]'));
  assert.doesNotMatch(body, /call_rpc|passphrase|sendmany|sendtoaddress|nostr_publish|shopkey|sign_/);
  assert.match(body, /crate::relay::verify/, '서명 확인');
  assert.match(read('src-tauri/src/lib.rs'), /used_listing::used_browse,\s+used_listing::used_photo,/, '명령 등록');
  const photoFn = body.slice(body.indexOf('pub async fn used_photo'));
  assert.ok(photoFn.indexOf('check_photo(&hash, &bytes)') > 0 && photoFn.indexOf('check_photo(&hash, &bytes)') < photoFn.indexOf('"dataUrl": data'), '지문 확인 뒤에만 사진을 돌려준다');
  assert.match(read('index.html'), /<div id="um-box"><div class="um" id="um-host"><\/div><\/div>/);
});

test('문구: 금지어 없음 · 화면이 쓰는 한국어 문구가 모두 번역 사전에 있다', () => {
  const copy = read('src/used-market-copy.ts').replace(/\/\*[\s\S]*?\*\//g, '');
  const ts = read('src/used-market.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const w of BANNED) { assert.ok(!copy.includes(w), `사전에 금지어 「${w}」`); assert.ok(!ts.includes(w), `화면에 금지어 「${w}」`); }
  const used = [...ts.matchAll(/(?:copyHtml|\bt|tf)\("([^"]*[가-힣][^"]*)"/g)].map((m) => m[1]);
  assert.ok(used.length >= 8);
  for (const k of used) assert.ok(copy.includes(`"${k}":`), `사전에 없는 문구: ${k}`);
  assert.match(read('src/dict.ts'), /USED_MARKET_COPY/);
});

/* ── ② 부품 ────────────────────────────────────────────────────────── */
test('폰·웹에 보이는 중고 글이 데스크탑 장터에도 보인다: 제목 · 값 · 나눔 · 예약 중 · 택배 가능 · 사진 수', async () => {
  const { page, requests } = await part({ rows: ROWS });
  assert.deepEqual(await titles(page), ROWS.map((r) => r.title));
  const text = (i) => page.$eval(`.um-card:nth-child(${i})`, (e) => e.textContent.replace(/\s+/g, ' '));
  assert.match(await text(1), /2,000,000 RVN/);
  assert.match(await text(2), /나눔/); assert.doesNotMatch(await text(2), /RVN/);
  assert.match(await text(3), /예약 중/); assert.match(await text(3), /택배 가능/); assert.match(await text(3), /12\.5 RVN/); assert.match(await text(3), /사진 3장/);
  assert.equal(await page.$eval('.um-card h4', (e) => e.getAttribute('translate')), 'no', '남이 적은 제목은 번역하지 않는다');
  assert.equal(await page.$('.um-card img'), null, '못 받은 사진은 그리지 않는다(사진 없는 카드 그대로)');
  assert.equal(await page.$eval('.um-card:nth-child(3) .um-pic', (e) => e.hidden), true);
  assert.equal(await page.$eval('.um-foot', (e) => e.hidden), false);
  assert.deepEqual(await page.evaluate(() => window.__calls), [['used_browse', { limit: 60 }], ['used_photo', { hash: 'c3'.repeat(32) }]], '사진은 지문이 있는 카드의 첫 장 하나만 청한다');
  assert.deepEqual(await page.evaluate(() => window.__net), []);
  assert.deepEqual(requests, []);
  const all = await page.$eval('#um-host', (e) => e.textContent);
  for (const w of BANNED) assert.ok(!all.includes(w), `금지어 「${w}」`);
  await page.close();
});

test('누르면 그 글의 공개 주소만 기본 브라우저로 — 답에 적힌 주소는 믿지 않는다 · 서명·결제 없음', async () => {
  const { page } = await part({ rows: ROWS });
  await page.click('.um-card:nth-child(1) [data-um-open]');
  await page.click('.um-card:nth-child(3) [data-um-open]');
  assert.deepEqual(await page.evaluate(() => window.__opened), [
    `https://ravenvault.ex.erci.se/u/${S1}/${ROWS[0].id}`, `https://ravenvault.ex.erci.se/u/${S3}/${ROWS[2].id}`,
  ]);
  assert.deepEqual(await page.evaluate(() => window.__calls.map((c) => c[0])), ['used_browse', 'used_photo'], '누르는 것으로 다른 명령을 부르지 않는다');
  await page.close();
  const p2 = (await part({ rows: ROWS, openFail: true })).page;
  await p2.click('.um-card:nth-child(1) [data-um-open]');
  await p2.waitForFunction(() => /브라우저를 열지 못했어요/.test(document.querySelector('.um-say').textContent));
  assert.match(await p2.$eval('.um-say code', (e) => e.textContent), /^https:\/\/ravenvault\.ex\.erci\.se\/u\//, '못 열면 주소를 글자로 보여 준다');
  await p2.close();
});

test('틀린 줄은 그리지 않는다(지어내지 않는다) · 제목은 글자로만 그린다', async () => {
  const bad = [
    null, 'x', { ...ROWS[0], id: 'BAD ID' }, { ...ROWS[0], seller: 'zz' }, { ...ROWS[0], title: '' }, { ...ROWS[0], priceRvn: '1e9' }, { ...ROWS[0], priceRvn: 5 },
    { ...ROWS[0], status: 'sold' }, { ...ROWS[0], status: 'withdrawn' }, { ...ROWS[0], giveaway: true }, { ...ROWS[1], giveaway: false },
  ];
  const { page } = await part({ rows: [...bad, { ...ROWS[0], title: '<img src=x onerror=alert(1)><b>굵게</b>' }] });
  assert.deepEqual(await titles(page), ['<img src=x onerror=alert(1)><b>굵게</b>']);
  assert.equal(await page.$('.um-card img, .um-card b'), null);
  await page.close();
  for (const rows of [null, {}, 'x', 7]) {
    const p = (await part({ rows })).page;
    assert.deepEqual(await titles(p), []);
    assert.equal(await p.$eval('#um-host', (e) => e.hidden), true, '모양이 틀린 답 = 빈 목록 = 칸을 접는다');
    await p.close();
  }
});

test('빈 목록이면 칸을 접는다 · 못 읽음 · 「새로 읽기」는 다시 묻고, 그냥 다시 열면 1분 동안 받아 둔 것을 쓴다', async () => {
  // 물건이 없으면 칸째 접는다 — 장터에 「없어요」를 또 쌓지 않는다(bundle1 화면 규칙).
  const empty = (await part({ rows: [] })).page;
  assert.equal(await empty.$eval('#um-host', (e) => e.hidden), true);
  assert.equal(await empty.$eval('#um-host', (e) => e.getClientRects().length), 0);
  assert.doesNotMatch(await empty.$eval('#um-host', (e) => e.textContent), /없어요/);
  await empty.close();
  const fail = (await part({ fail: '릴레이에 하나도 닿지 못했습니다.' })).page;
  assert.match(await fail.$eval('.um-say', (e) => e.textContent), /중고 물건을 읽지 못했어요\. 릴레이에 하나도 닿지 못했습니다\./);
  assert.deepEqual(await titles(fail), []);
  assert.equal(await fail.$eval('#um-host', (e) => e.hidden), false, '못 읽었을 때는 칸을 펴고 말한다');
  await fail.close();
  const { page } = await part({ rows: ROWS });
  await page.evaluate(() => window.__used.enter());
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c[0] === 'used_browse').length), 1, '1분 안에는 다시 묻지 않는다');
  await page.click('[data-um-reload]');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c[0] === 'used_browse').length), 2, '「새로 읽기」는 늘 다시 묻는다');
  await page.evaluate(() => { window.__now += 61_000; window.__used.enter(); });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c[0] === 'used_browse').length), 3, '1분이 지나면 다시 묻는다');
  assert.deepEqual(await titles(page), ROWS.map((r) => r.title));
  await page.close();
});

test('사진: 지문이 맞아 러스트가 준 data: 사진만 그린다 · 못 받거나 주소가 이상하면 사진 없는 카드 · 다시 그려도 또 묻지 않는다', async () => {
  const rows = [ROWS[2], { ...ROWS[0], photos: 1, photo: PH2 }, ROWS[1], { ...ROWS[0], id: 'bad-photo-ref', photos: 1, photo: 'ipfs://QmNotDrawn' }];
  const { page, requests } = await part({ rows, photos: { [PH]: 'ok', [PH2]: 'fail' } });
  await page.waitForFunction(() => document.querySelector('.um-card:nth-child(1) .um-pic img')?.complete);
  const pic = await page.$eval('.um-card:nth-child(1) .um-pic', (e) => ({ hidden: e.hidden, src: e.querySelector('img').src.slice(0, 23), alt: e.querySelector('img').alt, w: e.getBoundingClientRect().width, h: e.getBoundingClientRect().height, cardW: e.closest('.um-card').getBoundingClientRect().width }));
  assert.equal(pic.hidden, false); assert.equal(pic.src, 'data:image/jpeg;base64,'); assert.equal(pic.alt, '');
  assert.ok(Math.abs(pic.w / pic.h - 4 / 3) < 0.05 && pic.w >= pic.cardW - 3, `사진 칸 4:3 · 카드 폭 ${JSON.stringify(pic)}`);
  assert.equal(await page.$eval('.um-card:nth-child(2) .um-pic', (e) => e.hidden && !e.querySelector('img')), true, '못 받으면 사진 없는 카드');
  assert.equal(await page.$('.um-card:nth-child(3) .um-pic'), null, '사진 없는 글에는 사진 자리가 없다');
  assert.equal(await page.$('.um-card:nth-child(4) .um-pic'), null, 'sha256 지문이 아닌 참조(ipfs 등)는 청하지도 않는다');
  assert.deepEqual(await page.evaluate(() => window.__calls.filter((c) => c[0] === 'used_photo').map((c) => c[1].hash).sort()), [PH, PH2].sort());
  // 다시 그려도(1분 안) 사진을 또 묻지 않고 곧바로 그린다.
  await page.evaluate(() => window.__used.enter());
  await page.waitForFunction(() => document.querySelector('.um-card:nth-child(1) .um-pic img')?.complete);
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c[0] === 'used_photo').length), 2);
  assert.deepEqual(await page.evaluate(() => window.__net), []); assert.deepEqual(requests, [], '화면은 바깥에 닿지 않는다');
  await page.close();
  // 러스트 답이 사진 data: 주소가 아니면(바깥 주소 · SVG · 스크립트) 그리지 않는다.
  for (const bad of ['https://example.com/a.jpg', 'data:image/svg+xml;base64,PHN2Zy8+', 'data:text/html;base64,PGI+', 'javascript:alert(1)', 'data:image/jpeg;base64,@@']) {
    const p = (await part({ rows: [ROWS[2]], photos: { [PH]: bad } })).page;
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await p.$eval('.um-pic', (e) => e.hidden && !e.querySelector('img')), true, bad);
    await p.close();
  }
  // 깨진 사진 바이트(그림으로 못 읽음)도 빈 칸을 남기지 않는다.
  const broken = (await part({ rows: [ROWS[2]], photos: { [PH]: 'data:image/jpeg;base64,AAAA' } })).page;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await broken.$eval('.um-pic', (e) => e.hidden && !e.querySelector('img')), true);
  await broken.close();
});

const layout = () => {
  const host = document.getElementById('um-host');
  const btns = [...host.querySelectorAll('button')].filter((b) => b.getClientRects().length);
  const oneLine = (el) => { const cs = getComputedStyle(el); const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3; const inner = el.querySelector('span') || el; return inner.getBoundingClientRect().height <= lh * 1.6; };
  return {
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    cards: host.querySelectorAll('.um-card').length,
    btnOneLine: btns.filter((b) => b.textContent.trim()).every(oneLine),
    pillOneLine: [...host.querySelectorAll('.um-pill, .um-price')].every(oneLine),
    minBtn: Math.min(...btns.map((b) => b.getBoundingClientRect().height)),
    inside: [...host.querySelectorAll('.um-card, button')].every((t) => { const r = t.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5; }),
  };
};

test('400·1440px(부품): 가로 넘침 없음 · 단추·값·알약 글자 한 줄 · 누름 칸 44px 이상', async () => {
  for (const w of [400, 1440]) {
    const { page } = await part({ rows: ROWS, photos: { [PH]: 'ok' } }, w);
    await page.waitForFunction(() => document.querySelector('.um-pic img')?.complete);
    const m = await page.evaluate(layout);
    assert.equal(m.cards, 3); assert.equal(m.overflow, 0, `${w}: 가로 넘침`); assert.ok(m.btnOneLine, `${w}: 단추 글자가 두 줄`);
    assert.ok(m.pillOneLine, `${w}: 값·알약이 두 줄`); assert.ok(m.minBtn >= 44, `${w}: 단추 높이 ${m.minBtn}`); assert.ok(m.inside, `${w}: 칸 밖으로 나감`);
    await page.close();
  }
});

/* ── ③ 실제 앱 ─────────────────────────────────────────────────────── */
async function serveDist() {
  if (origin) return;
  dist = join(work, 'dist');
  execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.json': 'application/json' };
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
}

/** 가짜 IPC 위에 중고 목록과 장터 다른 칸의 빈 답 · 브라우저 열기 기록을 더한다. */
function addUsedIpc(rows) {
  const base = window.__TAURI_INTERNALS__.invoke;
  window.__usedCalls = []; window.__usedOpened = [];
  window.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
    if (cmd === 'used_browse') { window.__usedCalls.push(cmd); return rows; }
    if (cmd === 'used_photo') {
      window.__usedCalls.push(cmd);
      const c = document.createElement('canvas'); c.width = 320; c.height = 240; // 합성 사진(시험용 그림)
      const g = c.getContext('2d'); const grad = g.createLinearGradient(0, 0, 320, 240); grad.addColorStop(0, '#8fb8de'); grad.addColorStop(1, '#f2c66d');
      g.fillStyle = grad; g.fillRect(0, 0, 320, 240); g.fillStyle = '#2b3a55'; g.beginPath(); g.arc(160, 130, 56, 0, 7); g.fill();
      return { dataUrl: c.toDataURL('image/jpeg', 0.8) };
    }
    if (cmd === 'plugin:opener|open_url') { window.__usedOpened.push(args?.url); return null; }
    if (cmd === 'market_browse' || cmd === 'market_my_listings') return [];
    if (cmd === 'arcade_catalog_sources') return { assets: [], docs: {}, source: 'public', open: { events: [], docs: {}, hidden: null } };
    return base(cmd, args, opts);
  };
}

test('실제 앱: 장터를 열면 「중고」 칸에 물건이 보인다 · 400·1440 넘침 없음 · 단추 한 줄 · 금지어 없음 · 바깥 요청 0', { timeout: 600_000 }, async () => {
  await serveDist();
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
  for (const [w, h] of [[400, 860], [1440, 900]]) {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h });
    await page.emulateTimezone('Asia/Seoul');
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.setRequestInterception(true);
    const outside = [];
    page.on('request', (r) => {
      if (r.url().startsWith('data:')) return void r.continue(); // 러스트가 준 사진(data:)은 바깥 요청이 아니다
      const u = new URL(r.url());
      if (u.origin !== origin || r.method() !== 'GET') { outside.push(r.url()); return void r.abort(); }
      void r.continue();
    });
    await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: false });
    await page.evaluateOnNewDocument(addUsedIpc, ROWS);
    await page.goto(origin + '/', { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.querySelector('#page-home.on'), { timeout: 20000 });
    const before = outside.length;
    await page.evaluate(() => document.querySelector('nav a[data-page="trade"]').click());
    await page.waitForFunction(() => document.querySelectorAll('#page-trade.on #um-host .um-card').length === 3, { timeout: 20000 });
    assert.deepEqual(await page.$$eval('#um-host .um-card h4', (els) => els.map((e) => e.textContent)), ROWS.map((r) => r.title), `${w}: 폰·웹과 같은 물건`);
    await page.evaluate(() => document.querySelector('#um-host').scrollIntoView({ block: 'start' }));
    await page.waitForFunction(() => document.querySelector('#um-host .um-pic img')?.complete && !document.querySelector('#um-host .um-pic').hidden, { timeout: 10000 });
    assert.equal(await page.$$eval('#um-host .um-pic img', (els) => els.length), 1, `${w}: 사진 있는 글 하나에만 사진`);
    assert.ok(await page.$eval('#um-host .um-pic img', (e) => e.naturalWidth > 0), `${w}: 사진이 실제로 그려졌다`);
    const m = await page.evaluate(layout);
    assert.equal(m.overflow, 0, `${w}: 가로 넘침`); assert.ok(m.btnOneLine, `${w}: 단추 글자가 두 줄`); assert.ok(m.pillOneLine, `${w}: 값·알약이 두 줄`);
    assert.ok(m.minBtn >= 44, `${w}: 단추 높이 ${m.minBtn}`); assert.ok(m.inside, `${w}: 칸 밖으로 나감`);
    const text = await page.$eval('#um-host', (e) => e.textContent);
    for (const word of BANNED) assert.ok(!text.includes(word), `${w}: 금지어 「${word}」`);
    assert.equal(await page.$eval('#um-host', (e) => e.getBoundingClientRect().top > document.querySelector('#page-trade .lm-head').getBoundingClientRect().top), true, '중고 칸은 노래·책·작품 목록 아래(12-17 화면 검토)');
    if (SHOTS) {
      await page.evaluate(() => document.querySelector('#um-host').scrollIntoView({ block: 'start' }));
      await new Promise((r) => setTimeout(r, 300));
      await page.screenshot({ path: join(SHOTS, `used-${w}.png`) });
      await page.screenshot({ path: join(SHOTS, `used-${w}-full.png`), fullPage: true });
    }
    await page.click('#um-host .um-card:nth-child(1) [data-um-open]');
    await page.waitForFunction(() => window.__usedOpened.length === 1, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__usedOpened), [`https://ravenvault.ex.erci.se/u/${S1}/${ROWS[0].id}`]);
    assert.deepEqual(outside.slice(before), [], `${w}: 장터가 바깥 요청을 만들었다`);
    assert.deepEqual(await page.evaluate(() => window.__homeFixture.forbidden), [], `${w}: 돈·열쇠 명령을 불렀다`);
    await page.close();
  }
});
