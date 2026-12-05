// 라비+ 듣기 요청 실시간 받기 — 실제 공개 릴레이에 오래 붙여 두는 시험(손으로만 돌린다, CI 아님).
//   node scripts/listen-soak.mjs <기록 폴더> [분=30] [보내기 간격 초=150]
// - 받는 쪽: Rust listen_door 의 앱과 같은 구독 길(watch_with · relay_pool)을 cargo 시험(#[ignore] 실제_릴레이_오래_붙여_두기)으로 띄운다.
//   중간(분/2)에 연결을 일부러 한 번 끊어 다시 붙는지 본다.
// - 보내는 쪽: 이 스크립트가 듣기 요청 겉봉(core packListenRequest)을 간격마다 같은 릴레이들에 올린다.
// - 열쇠는 전부 이번 실행에서 새로 만든 시험 열쇠(창구·듣는 사람·발급). 파일에 쓰지 않는다 — 창구 열쇠는 cargo 에 환경 변수로만 넘긴다.
//   돈·지갑·실제 열쇠 없음. 겉봉은 공개 릴레이에 남는 암호문(시험 열쇠끼리만 열 수 있음).
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import WebSocket from 'ws';

const out = resolve(process.argv[2] ?? 'artifacts/listen-soak'), minutes = Number(process.argv[3] ?? 30), every = Number(process.argv[4] ?? 150);
mkdirSync(out, { recursive: true });
const logFile = join(out, 'soak.log');
writeFileSync(logFile, '');
const log = line => { const l = `${Date.now()} ${line}`; appendFileSync(logFile, l + '\n'); console.log(l); };

const built = await build({ entryPoints: ['scripts/fixtures/listen-grant-entry.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const c = mod.exports;

const door = randomBytes(32), listener = randomBytes(32), issuer = randomBytes(32);
const doorPub = c.publicKeyOf(door), listenerPub = c.publicKeyOf(listener);
const NOW = Math.floor(Date.now() / 1000);
const pass = c.makeRaviPlusPass(issuer, listenerPub, NOW + 86_400, NOW - 60);
const productId = 'ab'.repeat(32);
const RELAYS = ['wss://playx.taile277f6.ts.net/relay', 'wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'];   // = nostrpub RELAYS(outside_relays)

// ── 받는 쪽(cargo) ──
const recv = new Map(), events = [];
const cargo = spawn('cargo', ['test', '--lib', 'listen_door::tests::실제_릴레이_오래_붙여_두기', '--', '--ignored', '--nocapture', '--test-threads=1'], {
  cwd: 'src-tauri', env: { ...process.env, RV_SOAK_DOOR_SK: door.toString('hex'), RV_SOAK_MIN: String(minutes) },
});
door.fill(0);
let ready = false, ended = false, killSent = false;
let buf = '';
cargo.stdout.on('data', d => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.startsWith('SOAK ')) continue;
    log('rust ' + line);
    const [, what, at, a, b] = line.split(' ');
    if (what === 'up') ready = true;
    if (what === 'recv' && !recv.has(a)) recv.set(a, { at: Number(at), relay: b });
    if (['up', 'down', 'fail', 'kill'].includes(what)) events.push({ what, at: Number(at), relay: a });
    if (what === 'end') ended = true;
    if (what === 'kill' && !killSent) { killSent = true; setTimeout(() => { void sendOne('끊긴 직후'); }, 500); }
  }
});
cargo.stderr.on('data', () => {});
const exited = new Promise(r => cargo.on('exit', r));

// ── 보내는 쪽 ──
function publish(url, ev) {
  return new Promise(res => {
    let done = false;
    const ws = new WebSocket(url);
    const finish = ok => { if (done) return; done = true; try { ws.close(); } catch {} res(ok); };
    const t = setTimeout(() => finish(false), 10_000);
    ws.on('open', () => ws.send(JSON.stringify(['EVENT', ev])));
    ws.on('message', m => { try { const d = JSON.parse(String(m)); if (d[0] === 'OK' && d[1] === ev.id) { clearTimeout(t); finish(!!d[2]); } } catch {} });
    ws.on('error', () => { clearTimeout(t); finish(false); });
  });
}
const sent = [];
let n = 0;
async function sendOne(tag = '') {
  const lp = c.newLockKeypair();
  const wrap = c.packListenRequest(listener, doorPub, { productId, pass, lockPub: lp.pub }, Math.floor(Date.now() / 1000));
  const at = Date.now(), k = ++n;
  const oks = await Promise.all(RELAYS.map(u => publish(u, wrap)));
  sent.push({ n: k, lp: lp.pub, at, oks, tag });
  log(`send #${k} ${lp.pub.slice(0, 12)} ok=${oks.map(o => (o ? 1 : 0)).join('')} ${tag}`);
}
const t0 = Date.now();
while (!ready && Date.now() - t0 < 120_000) await new Promise(r => setTimeout(r, 500));
log(`sender ready=${ready} door=${doorPub.slice(0, 16)}`);
const startedAt = Date.now();
let round = 0;
while (!ended && Date.now() - startedAt < (minutes * 60 - 30) * 1000) {
  await sendOne();
  const next = startedAt + ++round * every * 1000;
  while (!ended && Date.now() < next) await new Promise(r => setTimeout(r, 500));
}
await new Promise(r => setTimeout(r, 15_000));   // 늦게 오는 것까지
if (!ended) cargo.kill('SIGINT');
await Promise.race([exited, new Promise(r => setTimeout(r, 10_000))]);

// ── 요약 ──
const lat = sent.sort((a, b) => a.n - b.n).map(s => { const r = recv.get(s.lp); return r ? { n: s.n, ms: r.at - s.at, relay: r.relay, tag: s.tag } : { n: s.n, ms: null, tag: s.tag }; });
const got = lat.filter(l => l.ms !== null).map(l => l.ms).sort((a, b) => a - b);
const p50 = got.length ? got[Math.floor((got.length - 1) / 2)] : null;
const perRelay = {};
for (const e of events) { (perRelay[e.relay] ??= { up: 0, down: 0, fail: 0, kill: 0, reconnectMs: [] })[e.what]++; }
for (const url of Object.keys(perRelay)) {
  const ev = events.filter(e => e.relay === url);
  for (let i = 0; i < ev.length; i++) if (ev[i].what === 'down') { const up = ev.slice(i + 1).find(e => e.what === 'up'); if (up) perRelay[url].reconnectMs.push(up.at - ev[i].at); }
}
const summary = { minutes, every, sent: sent.length, received: got.length, missed: lat.filter(l => l.ms === null).map(l => l.n), p50, max: got.at(-1) ?? null, latencies: lat, relays: perRelay };
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, latencies: undefined }, null, 2));
