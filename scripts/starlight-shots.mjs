// 12-17 별빛 겉모습 — 밝음·어두움 × 폭별로 찍고, 보이는 글자의 대비를 실제 색으로 잰다(사람 눈 검사용 + 대비 관문).
//   node scripts/starlight-shots.mjs <폴더>      RV_SCENE=christmas 로 장면 고르기
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import puppeteer from 'puppeteer-core';
import { installFixture } from './desktop-fixture.mjs';
const dist = resolve(process.env.RV_DIST || 'dist'), out = resolve(process.argv[2] || 'artifacts/starlight'); mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webp': 'image/webp', '.json': 'application/json', '.wasm': 'application/wasm' };
const server = createServer(async (q, r) => { try { const p = resolve(dist, '.' + decodeURIComponent(new URL(q.url, 'http://x').pathname)); if (p !== dist && !p.startsWith(dist + sep)) throw 0; const f = p === dist ? join(dist, 'index.html') : p; const b = await readFile(f); r.writeHead(200, { 'Content-Type': types[extname(f)] || 'application/octet-stream' }); r.end(b); } catch { r.writeHead(404); r.end(); } });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function lowContrast() {
  const rgb = (s) => { const m = s.match(/[\d.]+/g)?.map(Number); if (!m) return null; if (/^color\(srgb/.test(s)) return [m[0] * 255, m[1] * 255, m[2] * 255, m[3] ?? 1]; return [m[0], m[1], m[2], m[3] ?? 1]; };
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
  const lum = (c) => { const v = c.slice(0, 3).map((x) => { x /= 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return v[0] * .2126 + v[1] * .7152 + v[2] * .0722; };
  const bad = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) {
    const e = n.parentElement; if (!n.textContent.trim() || !e || e.closest('.sl-sky, script, style, option, [disabled], [aria-disabled="true"]')) continue;
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth || s.visibility === 'hidden' || !e.checkVisibility({ opacityProperty: true })) continue;
    if (!e.contains(document.elementFromPoint(Math.max(0, Math.min(innerWidth - 1, r.left + r.width / 2)), Math.max(0, Math.min(innerHeight - 1, r.top + r.height / 2))))) continue;
    const stack = []; let skip = false;
    for (let p = e; p; p = p.parentElement) { const c = getComputedStyle(p); if (c.backgroundImage !== 'none' && /url|gradient/.test(c.backgroundImage) && !/radial/.test(c.backgroundImage)) { skip = true; break; } const b = rgb(c.backgroundColor); if (b && b[3] > 0) { stack.push(b); if (b[3] === 1) break; } }
    if (skip) continue;
    let bg = [255, 255, 255, 1]; for (const b of stack.reverse()) bg = over(b, bg);
    const fg = over(rgb(s.color), bg), a = lum(fg), b = lum(bg), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    const big = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.6 && +s.fontWeight >= 700);
    if (ratio < (big ? 3 : 4.5)) bad.push(`${ratio.toFixed(2)} 「${n.textContent.trim().slice(0, 24)}」 ${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}.${String(e.className).split(' ')[0]} ${s.color} / ${bg.slice(0, 3).map(Math.round)}`);
  }
  return [...new Set(bad)];
}
let total = 0;
for (const [W, H, theme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [873, 770, 'light'], [400, 720, 'light'], [400, 720, 'dark']]) {
  const page = await browser.newPage(); page.on('pageerror', (e) => { total++; console.log('쪽 오류', String(e).slice(0, 200)); });
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1.5 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
  await page.setRequestInterception(true);
  page.on('request', (r) => ((new URL(r.url()).origin === origin && r.method() === 'GET') ? r.continue() : r.abort()));
  await page.evaluateOnNewDocument(installFixture, { theme, sales: true, seller: true });
  await page.evaluateOnNewDocument((scene) => {
    localStorage.setItem('ravenvault-text-size', 'normal'); localStorage.setItem('ravenvault-text-size-asked', '1'); localStorage.setItem('rv-v2-backup-reminded', '1');
    if (scene) localStorage.setItem('ravenvault.season.v1', scene);
    const real = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (c, a) => c === 'node_status' ? { progress: 1, blocks: 4000000, headers: 4000000, connections: 8, chain: 'main' } : c === 'miner_running' ? { running: false } : real(c, a);
  }, process.env.RV_SCENE || '');
  await page.goto(origin + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#page-home.on'), { timeout: 20000 }); await wait(1200);
  for (const name of ['home', 'wallet', 'talk', 'trade', 'shop', 'settings', 'parts', 'ravi']) {
    await page.evaluate((p) => { if (p === 'ravi') { document.querySelector('nav a[data-page="home"]').click(); document.getElementById('rv-header-ravi').click(); return; } document.querySelector(`nav a[data-page="${p}"]`)?.click(); if (document.querySelector('section.page.on')?.id !== 'page-' + p) window.__rvShow?.(p); }, name);
    if (name === 'talk') { await wait(400); await page.evaluate(() => { [...document.querySelectorAll('#tk-namecard button')].find((b) => /나중에/.test(b.textContent))?.click(); const p = document.getElementById('page-talk'); if (innerWidth < 720) p.classList.add('tk-listview'); }); }
    await wait(900); await page.screenshot({ path: join(out, `${name}-${W}-${theme}.png`) });
    const bad = await page.evaluate(lowContrast); total += bad.length; if (bad.length) console.log(`대비 ${name}-${W}-${theme}\n  ` + bad.join('\n  '));
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1); if (wide) { total++; console.log('가로 넘침', name, W); }
  }
  await page.close();
}
console.log('문제', total); await browser.close(); server.close();
