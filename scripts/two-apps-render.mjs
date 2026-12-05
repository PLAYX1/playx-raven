// 12-06 two-apps-test-profile.mjs 가 남긴 실제 앱 상태값으로 같은 화면 코드(dist)를 그려 카드 캡처. 사용: node scripts/two-apps-render.mjs <out>
// 실제 두 앱(test-profile)의 상태값으로 같은 화면 코드(dist)를 그려 카드 캡처 — 화면이 잠겨 있어 앱 창 캡처가 흰 화면일 때.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, join, extname } from 'node:path';
import { createRequire } from 'node:module';
const DESK = new URL('..', import.meta.url).pathname;
const require = createRequire(DESK + 'package.json');
const puppeteer = require('puppeteer-core');
const { installFixture } = await import(DESK + 'scripts/desktop-fixture.mjs');
const W = process.argv[2], dist = DESK + 'dist', SH = join(W, 'shots');
const out = JSON.parse(readFileSync(join(W, 'out.json'), 'utf8'));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = createServer(async (req, res) => { try { const p = resolve(dist, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname)); const f = p === dist ? join(dist, 'index.html') : p; if (!(await stat(f)).isFile()) throw 0; res.writeHead(200, { 'Content-Type': types[extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); } });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--no-first-run', '--disable-background-networking'] });
const restored = out.steps.find(s => s.name.includes('restores'))?.restored;
for (const f of readdirSync(SH).filter(f => f.endsWith('.state.json'))) {
  const name = f.replace('.state.json', ''), st = JSON.parse(readFileSync(join(SH, f), 'utf8'));
  const card = name.startsWith('14') ? 'kp-card' : 'om-card';
  const page = await browser.newPage(); await page.setViewport({ width: 760, height: 2400, deviceScaleFactor: 2 });
  await page.setRequestInterception(true); page.on('request', r => (new URL(r.url()).origin === origin ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme: 'light', sales: true, seller: true });
  await page.evaluateOnNewDocument((s) => { const real = window.__TAURI_INTERNALS__.invoke; const nowS = s.at;
    Date.now = () => nowS * 1000 + 30_000;
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => cmd === 'own_mirror_state' ? s.om : cmd === 'keeper_state' ? s.kp : real(cmd, args); }, st);
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.getElementById('om-card'), { timeout: 20000 });
  await page.evaluate((c, say) => { const p = document.getElementById('page-creator'); p.hidden = false; p.inert = false; document.querySelectorAll('section.page').forEach(s => s.classList.toggle('on', s === p));
    if (say) { const e = document.getElementById('om-say'); if (e) e.textContent = say; } document.getElementById(c).scrollIntoView(); }, card, name.startsWith('D2') && restored ? `되살림 ${restored}개 · 이미 있음 0개 · 실패 0개` : '');
  await new Promise(r => setTimeout(r, 600));
  const bb = await page.evaluate(i => { const r = document.getElementById(i).getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; }, card);
  await page.screenshot({ path: join(SH, `${name}.png`), clip: bb, captureBeyondViewport: true });
  console.log(name, card, (await page.evaluate(i => document.getElementById(i === 'kp-card' ? 'kp-status' : 'om-status').textContent, card)));
  await page.close();
}
await browser.close(); server.close();
