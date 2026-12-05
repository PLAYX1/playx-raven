// 12-06 시험 전용 실행(test-profile) 재현 — 같은 맥에 진짜 데스크탑 앱 두 개(A·B).
//   빌드: (cd src-tauri && cargo build --features "test-profile tauri/custom-protocol") → 바이너리를 --bin 으로.
//   regtest 노드 · 시험 IPFS 두 개(공개망 없음) · 시험 릴레이(ws://127.0.0.1) — 대표 앱(8790)·5001·8080·메인넷 무접촉(앱 설정 검사로 거절).
//   결과: <out>/result.json · <out>/shots/*.state.json(실제 앱 상태값 — 화면이 잠겨 있으면 창 캡처는 흰 화면).
// 시험 전용 실행(test-profile)으로 진짜 데스크탑 앱 두 개(A·B)를 같은 맥에 띄워 재현한다 — regtest · 시험 IPFS 두 개 · 시험 릴레이.
// 대표 앱(8790)·파일창고(5001·8080)·메인넷 노드·기본 자료 폴더는 건드리지 않는다(앱이 설정 검사로 스스로 거절).
//   D  : 서로 보관(A 파일을 B 가 붙잡음) → A 디스크 사망(파일·IPFS 저장소·보관 열쇠 삭제) → 새 A 에서 지갑 비밀번호로 열쇠 다시 → B 에서 되살림
//   ⑭  : 판매자 A 가 폰 서명 지정으로 B 를 보관 컴퓨터로 → B 가 잠긴 파일을 진짜 IPFS 로 붙잡고 자기 게이트웨이로 냄 → A 를 끄고 손님이 B 에서 받아 sha256 확인
//   ⑮  : 같은 지정에서 B = 보관 + 자동 전달 → B 가 꾸러미를 열어 창구 열쇠·곡 열쇠를 받음(B 신호 role=deliver)
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
const DESK = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
if (!process.argv.includes('--approved-regtest')) { console.error('사용: node scripts/two-apps-test-profile.mjs --approved-regtest --ravend <절대 경로> --bin <test-profile 로 빌드한 앱> --out <빈 폴더>'); process.exit(2); }
const require = createRequire(DESK + '/package.json');
const { WebSocketServer } = require('ws');
const { build } = require('esbuild');
const W = arg('--out');
const RUN = join(W, 'run'); rmSync(RUN, { recursive: true, force: true }); mkdirSync(RUN, { recursive: true });
const SHOTS = join(W, 'shots'); mkdirSync(SHOTS, { recursive: true });
const BIN = arg('--bin');
const RAVEND = arg('--ravend');
if (!W || !BIN || !RAVEND) { console.error('--out · --bin · --ravend 가 필요하다'); process.exit(2); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const procs = [];
const steps = [];
const step = (name, info = {}) => { steps.push({ name, ...info }); console.error('✔ ' + name + ' ' + JSON.stringify(info)); };
const check = (ok, msg) => { if (!ok) throw new Error(msg); };
const sha = b => createHash('sha256').update(b).digest('hex');

async function moduleAt(path) {
  const built = await build({ entryPoints: [join(DESK, path)], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', built.outputFiles[0].text)(require, mod.exports, mod);
  return mod.exports;
}
const core = await moduleAt('scripts/fixtures/auto-deliver-entry.ts');
const unhex = h => Uint8Array.from(Buffer.from(h, 'hex'));

/* ── regtest 노드(지갑 단어 있음 · 암호 걸림) ── */
const NODE = join(RUN, 'node'); mkdirSync(NODE, { recursive: true });
const user = 'u' + randomBytes(6).toString('hex'), pass = randomBytes(18).toString('hex'), WALLET_PASS = 'synthetic-regtest-' + randomBytes(4).toString('hex');
writeFileSync(join(NODE, 'raven.conf'), `regtest=1\nserver=1\nlisten=0\nconnect=0\ndnsseed=0\ndiscover=0\nupnp=0\nrpcbind=127.0.0.1\nrpcallowip=127.0.0.1\nrpcport=28766\nport=28767\nrpcuser=${user}\nrpcpassword=${pass}\nfallbackfee=0.01\n`);
const startNode = () => { const p = spawn(RAVEND, [`-datadir=${NODE}`, '-bip44=1', '-printtoconsole=0'], { stdio: 'ignore' }); procs.push(p); return p; };
let nodeP = startNode();
let rid = 0;
async function rpc(method, params = []) {
  const r = await fetch('http://127.0.0.1:28766/', { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64'), 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '1.0', id: ++rid, method, params }) });
  const j = await r.json().catch(() => null); if (!j || j.error) throw new Error(`${method}: ${j?.error?.message ?? r.status}`); return j.result;
}
const waitRpc = async () => { for (let i = 0; i < 120; i++) { try { return await rpc('getblockchaininfo'); } catch { await sleep(500); } } throw new Error('노드 안 뜸'); };
await waitRpc();
try { await rpc('encryptwallet', [WALLET_PASS]); } catch {}
await sleep(1500);
if (nodeP.exitCode === null) { try { await rpc('getwalletinfo'); } catch {} }
// 옛 코어는 encryptwallet 뒤 스스로 꺼진다 — 꺼졌으면 다시 켠다.
for (let i = 0; i < 20 && nodeP.exitCode === null; i++) { try { const w = await rpc('getwalletinfo'); if (w.unlocked_until !== undefined) break; } catch { break; } await sleep(500); }
if (nodeP.exitCode !== null || await rpc('getwalletinfo').then(() => false, () => true)) { await sleep(2000); nodeP = startNode(); await waitRpc(); }
const wi = await rpc('getwalletinfo');
check(wi.unlocked_until === 0, '지갑 암호 걸림: ' + JSON.stringify(wi));
await rpc('generate', [1]).catch(() => {});
step('regtest node (bip44 words, encrypted wallet)', { height: (await rpc('getblockchaininfo')).blocks });

/* ── 시험 릴레이 ── */
const relayEvents = [];
const match = (f, e) => (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey)) && (!f.ids || f.ids.includes(e.id))
  && Object.entries(f).filter(([k]) => k.startsWith('#')).every(([k, vs]) => e.tags.some(t => t[0] === k.slice(1) && vs.includes(t[1])))
  && (f.since === undefined || e.created_at >= f.since) && (f.until === undefined || e.created_at <= f.until);
const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await new Promise(r => wss.once('listening', r));
const RELAY = `ws://127.0.0.1:${wss.address().port}`;
wss.on('connection', ws => ws.on('message', raw => {
  let m; try { m = JSON.parse(String(raw)); } catch { return; }
  if (m[0] === 'EVENT') { const e = m[1];
    if (e.kind >= 30000 && e.kind < 40000) { const d = e.tags.find(t => t[0] === 'd')?.[1]; const i = relayEvents.findIndex(x => x.kind === e.kind && x.pubkey === e.pubkey && x.tags.find(t => t[0] === 'd')?.[1] === d);
      if (i >= 0 && relayEvents[i].created_at > e.created_at) { ws.send(JSON.stringify(['OK', e.id, false, 'duplicate: older'])); return; } if (i >= 0) relayEvents.splice(i, 1); }
    if (!relayEvents.some(x => x.id === e.id)) relayEvents.push(e); ws.send(JSON.stringify(['OK', e.id, true, '']));
  } else if (m[0] === 'REQ') { const [, sub, ...filters] = m; const out = relayEvents.filter(e => filters.some(f => match(f, e))).sort((a, b) => b.created_at - a.created_at);
    const lim = Math.max(...filters.map(f => f.limit ?? 500)); for (const e of out.slice(0, lim)) ws.send(JSON.stringify(['EVENT', sub, e])); ws.send(JSON.stringify(['EOSE', sub])); }
}));

/* ── 시험 IPFS 둘(공개망 없음 · 서로만 연결) ── */
const IPFS = { A: { api: 25001, gw: 28080, swarm: 24011 }, B: { api: 35001, gw: 38080, swarm: 34011 } };
const ipfsEnv = n => ({ ...process.env, IPFS_PATH: join(RUN, 'ipfs' + n) });
function ipfsInit(n) {
  const env = ipfsEnv(n); rmSync(env.IPFS_PATH, { recursive: true, force: true });
  execFileSync('ipfs', ['init', '--profile=test'], { env, stdio: 'ignore' });
  const set = (k, v) => execFileSync('ipfs', ['config', '--json', k, JSON.stringify(v)], { env, stdio: 'ignore' });
  set('Addresses.API', `/ip4/127.0.0.1/tcp/${IPFS[n].api}`); set('Addresses.Gateway', `/ip4/127.0.0.1/tcp/${IPFS[n].gw}`);
  set('Addresses.Swarm', [`/ip4/127.0.0.1/tcp/${IPFS[n].swarm}`]); set('Bootstrap', []); set('Discovery.MDNS.Enabled', false); set('Routing.Type', 'none');
  set('Addresses.Announce', []); set('Swarm.RelayClient.Enabled', false); set('AutoNAT.ServiceMode', 'disabled');
}
const ipfsProc = {};
async function ipfsStart(n) {
  const p = spawn('ipfs', ['daemon'], { env: ipfsEnv(n), stdio: 'ignore' }); procs.push(p); ipfsProc[n] = p;
  for (let i = 0; i < 60; i++) { try { const r = await fetch(`http://127.0.0.1:${IPFS[n].api}/api/v0/id`, { method: 'POST' }); if (r.ok) return (await r.json()).ID; } catch {} await sleep(500); }
  throw new Error('ipfs ' + n + ' 안 뜸');
}
const ipfsStop = async n => { ipfsProc[n]?.kill('SIGINT'); for (let i = 0; i < 40 && ipfsProc[n]?.exitCode === null; i++) await sleep(250); };
const connect = async (from, toId, to) => fetch(`http://127.0.0.1:${IPFS[from].api}/api/v0/swarm/connect?arg=/ip4/127.0.0.1/tcp/${IPFS[to].swarm}/p2p/${toId}`, { method: 'POST' }).then(r => r.ok);
ipfsInit('A'); ipfsInit('B');
const idA = await ipfsStart('A'), idB = await ipfsStart('B');
check(await connect('A', idB, 'B'), 'swarm A→B');
step('two test IPFS daemons (no public network, peered only to each other)', { A: IPFS.A.api, B: IPFS.B.api });

/* ── 앱 두 개 ── */
const APPS = { A: { port: 28790, control: 28791, label: 'A' }, B: { port: 38790, control: 38791, label: 'B' } };
const linkSk = { A: randomBytes(32).toString('hex'), B: randomBytes(32).toString('hex') };
const home = n => join(RUN, 'app' + n);
function prepHome(n) {
  mkdirSync(home(n), { recursive: true });
  writeFileSync(join(home(n), 'raven-datadir.txt'), NODE);
  writeFileSync(join(home(n), 'tp-link.key'), linkSk[n], { mode: 0o600 });
  writeFileSync(join(RUN, `profile-${n}.json`), JSON.stringify({ label: n === 'A' ? 'A · 집 맥' : 'B · N100', port: APPS[n].port, control: APPS[n].control, ipfsApi: `http://127.0.0.1:${IPFS[n].api}`, ipfsGw: `http://127.0.0.1:${IPFS[n].gw}` }));
}
const appProc = {};
async function appStart(n) {
  const out = join(RUN, `app${n}.log`);
  const p = spawn(BIN, [], { env: { ...process.env, PLAYX_RAVEN_HOME: home(n), RV_TEST_PROFILE: join(RUN, `profile-${n}.json`), RV_HARNESS_RELAY: RELAY, RV_HARNESS_FEE_ADDRESS: 'n1testfeeaddressxxxxxxxxxxxxxxxxx' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = []; p.stdout.on('data', d => chunks.push(d)); p.stderr.on('data', d => chunks.push(d)); p.on('exit', () => writeFileSync(out, Buffer.concat(chunks)));
  procs.push(p); appProc[n] = p; p._log = chunks;
  for (let i = 0; i < 120; i++) { try { const r = await call(n, 'whoami'); if (r) return r; } catch {} if (p.exitCode !== null) throw new Error(`앱 ${n} 꺼짐: ` + Buffer.concat(chunks).toString().slice(-800)); await sleep(500); }
  throw new Error('앱 ' + n + ' 조종 문 안 열림');
}
const appStop = async n => { appProc[n]?.kill('SIGTERM'); for (let i = 0; i < 40 && appProc[n]?.exitCode === null; i++) await sleep(250); if (appProc[n]?.exitCode === null) appProc[n].kill('SIGKILL'); };
async function call(n, cmd, args = {}) {
  const r = await fetch(`http://127.0.0.1:${APPS[n].control}/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cmd, args }), signal: AbortSignal.timeout(cmd === 'whoami' ? 5000 : 180000) });
  const j = await r.json(); if (!j.ok) throw new Error(`${n}.${cmd}: ${j.error}`); return j.v;
}
async function shot(n, name, js) {
  // 실제 앱 상태값을 남긴다(화면이 잠겨 있으면 창 캡처가 흰 화면이라 — 같은 화면 코드로 이 값을 그린다: render.mjs).
  const st = { app: n, om: await call(n, 'own_mirror_state').catch(() => null), kp: await call(n, 'keeper_state').catch(() => null), at: Math.floor(Date.now() / 1000) };
  writeFileSync(join(SHOTS, `${name}.state.json`), JSON.stringify(st));
  await call(n, 'eval', { js: js ?? `(() => { const p = document.getElementById('page-creator'); if (p) { p.hidden = false; p.inert = false; document.querySelectorAll('section.page').forEach(s => s.classList.toggle('on', s === p)); } document.querySelectorAll('[data-seller-only]').forEach(e => { e.hidden = false; e.inert = false; }); const c = document.getElementById('om-card'); c && c.scrollIntoView({ block: 'start' }); })()` }).catch(() => {});
  await sleep(2500);
  try {
    const wid = execFileSync('swift', [join(DESK, 'scripts', 'fixtures', 'winshot.swift'), String(appProc[n].pid)], { encoding: 'utf8' }).trim();
    if (!wid) return null;
    const f = join(SHOTS, `${name}.png`); execFileSync('screencapture', ['-x', '-o', '-l', wid, f]); return f;
  } catch (e) { return 'shot-failed: ' + String(e.message).slice(0, 120); }
}

let result;
try {
  prepHome('A'); prepHome('B');
  writeFileSync(join(home('A'), 'shopkey.json'), JSON.stringify({ sk: randomBytes(32).toString('hex') }));   // 시험 가게 열쇠(판매 창구 = A)
  const who = { A: await appStart('A'), B: await appStart('B') };
  check(who.A.machine !== who.B.machine && who.A.machine === core.publicKeyOf(unhex(linkSk.A)), 'machines');
  step('two real app instances up (test-profile: own ports, own data folders, Keychain untouched)', { A: who.A.machine.slice(0, 8), B: who.B.machine.slice(0, 8), door: who.A.door?.slice(0, 8) });

  /* ── D 서로 보관 ── */
  const songs = join(RUN, 'A-songs'); mkdirSync(join(songs, 'album'), { recursive: true });
  const files = { 'album/night.wav': randomBytes(300_000), 'cover.png': randomBytes(40_000), 'notes.txt': Buffer.from('가사 초안 — 시험') };
  for (const [k, v] of Object.entries(files)) writeFileSync(join(songs, k), v);
  for (const n of ['A', 'B']) await call(n, 'own_mirror_setup', { passphrase: WALLET_PASS });
  await call('A', 'own_mirror_settings_set', { v: { on: true, sourceFolder: songs, label: '집 맥(시험)', capMb: 20000 } });
  await call('B', 'own_mirror_settings_set', { v: { on: true, label: 'N100(시험)', capMb: 20000 } });
  const tA1 = await call('A', 'own_mirror_tick'); const tB1 = await call('B', 'own_mirror_tick'); const tA2 = await call('A', 'own_mirror_tick');
  check(tA1.mine.length === 3 && tB1.kept === 3 && tB1.pinned === 3 && tA2.others.length === 1, 'D tick ' + JSON.stringify({ a: tA1.mine?.length, kept: tB1.kept, pinned: tB1.pinned, others: tA2.others }));
  const sA = await call('A', 'own_mirror_state'); const sB = await call('B', 'own_mirror_state');
  step('D: both apps derive the same storage key from the wallet password · A seals 3 files → B pins them (real IPFS) · A sees 「보관 중 · 2대」', { mineFiles: sA.mineFiles, others: sA.others.map(o => o.label), keptBytes: sB.keptBytes, shotA: await shot('A', 'D1-A-om-card'), shotB: await shot('B', 'D1-B-om-card') });
  // A 디스크 사망: 앱·IPFS 끄고 원본·IPFS 저장소·보관 열쇠·상태 삭제 → 새 IPFS → 앱 다시 켜고 지갑 비밀번호로 열쇠 다시 → B 에서 되살림
  await appStop('A'); await ipfsStop('A');
  rmSync(songs, { recursive: true, force: true }); rmSync(join(home('A'), 'own-mirror'), { recursive: true, force: true });
  ipfsInit('A'); const idA2 = await ipfsStart('A'); check(await connect('A', idB, 'B'), 'swarm A2→B');
  await appStart('A');
  await call('A', 'own_mirror_setup', { passphrase: WALLET_PASS });
  const to = join(RUN, 'A-restored');
  const rr = await call('A', 'own_mirror_restore', { from: who.A.machine, to });
  const back = Object.entries(files).every(([k, v]) => { const f = join(to, 'source', 'A-songs', k); return existsSync(f) && sha(readFileSync(f)) === sha(v); });
  check(rr.restored === 3 && rr.failed === 0 && back, 'D restore ' + JSON.stringify(rr));
  step('D: A loses its files, IPFS store and key → re-derives the key with the wallet password → restores all 3 files from B (sha256 match)', { restored: rr.restored, newIpfs: idA2 !== idA, shot: await shot('A', 'D2-A-restored') });

  /* ── ⑭⑮ 보관 컴퓨터 B(진짜 앱) ── */
  const PHONE_SK = randomBytes(32).toString('hex');
  const linked = await call('A', 'link_phone', { desk: linkSk.A, phone: PHONE_SK });
  const linkId = linked[0];
  const cipher = randomBytes(150_000);
  const add = await fetch(`http://127.0.0.1:${IPFS.A.api}/api/v0/add?pin=true&cid-version=0&quieter=true`, { method: 'POST', body: (() => { const fd = new FormData(); fd.append('file', new Blob([cipher]), 'c.bin'); return fd; })() }).then(r => r.text());
  const cid = JSON.parse(add.trim().split('\n').pop()).Hash;
  const ASSET = 'RVTESTSONG';
  mkdirSync(join(home('A'), 'lock-keys'), { recursive: true }); writeFileSync(join(home('A'), 'lock-keys', `s.${ASSET}.key`), randomBytes(32).toString('hex'), { mode: 0o600 });
  const keepersMsg = core.signLinkKeepers({ v: 1, linkId, entries: [{ pub: who.B.machine, role: 'deliver', label: 'B · N100' }], confirmDeliver: true, at: Math.floor(Date.now() / 1000) }, unhex(PHONE_SK));
  await call('A', 'gift', { desk: linkSk.A, gift: core.packLinkMessage(unhex(PHONE_SK), linked[1] ?? who.A.machine, { t: 'keepers', s: keepersMsg }) });
  check(existsSync(join(home('A'), 'keeper-designation.json')), 'A stored designation');
  const pubd = await call('A', 'designate', { files: [{ cid, size: cipher.length }], mine: [{ asset: ASSET, title: '밤 노래(시험)', manifestCid: cid }] });
  check(pubd.published && pubd.bundles === 1, 'designate ' + JSON.stringify(pubd));
  const kt = await call('B', 'keeper_tick');
  const served = await call('B', 'served');
  check(served.includes(cid), 'B serves ' + JSON.stringify({ kt, served }));
  // A 끔(앱·IPFS) → 손님이 B 의 게이트웨이(진짜 가게 서버 38790)에서 받는다
  await appStop('A'); await ipfsStop('A');
  const got = await fetch(`http://127.0.0.1:${APPS.B.port}/ipfs/${cid}`).then(async r => ({ status: r.status, b: Buffer.from(await r.arrayBuffer()) }));
  check(got.status === 200 && sha(got.b) === sha(cipher), '⑭ fetch from B ' + got.status);
  const kst = await call('B', 'keeper_state');
  step('⑭ phone-signed designation → seller A publishes list+bundle → keeper app B pins the locked file over real IPFS → A off → buyer gets it from B\'s own gateway (sha256 match)', { cid: cid.slice(0, 10), status: got.status, bytes: got.b.length, shot: await shot('B', '14-B-keeper', `(() => { const p = document.getElementById('page-creator'); if (p) { p.hidden = false; p.inert = false; document.querySelectorAll('section.page').forEach(s => s.classList.toggle('on', s === p)); } const c = document.getElementById('kp-card'); c && c.scrollIntoView({ block: 'start' }); })()`) });
  const doorKey = join(home('B'), 'lock-keys', `door.${who.A.door}.key`);
  const beats = relayEvents.filter(e => e.kind === 31410 && e.pubkey === who.B.machine);
  const songKeyInB = readdirSync(join(home('B'), 'lock-keys')).some(f => f.includes('SONG'));
  check(existsSync(doorKey) && beats.some(e => JSON.parse(e.content).role === 'deliver'), '⑮ door key ' + JSON.stringify({ door: existsSync(doorKey), beats: beats.map(e => e.content.slice(0, 80)), keys: readdirSync(join(home('B'), 'lock-keys')) }));
  step('⑮ same designation with role 「보관 + 자동 전달」: app B opens the bundle sealed to it → holds the sales-window door key (+ song key) and beats role=deliver', { doorKey: true, songKey: songKeyInB, beats: beats.length, state: kst.sellers?.map(s => s.role) });
  result = { ok: true, steps };
} catch (e) {
  result = { ok: false, error: String(e?.message ?? e).slice(0, 600), steps };
}
for (const n of ['A', 'B']) await appStop(n).catch(() => {});
for (const n of ['A', 'B']) await ipfsStop(n).catch(() => {});
try { await rpc('stop'); } catch {}
await sleep(1500);
for (const p of procs) { try { if (p.exitCode === null) p.kill('SIGKILL'); } catch {} }
wss.close();
writeFileSync(join(W, 'result.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
