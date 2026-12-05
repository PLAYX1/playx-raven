// 「자고 있어도 팔기」 regtest 리허설 — 격리된 임시 ravend(regtest) 한 대로 사고 → 확인 → 자동 전달을 끝까지 돌린다.
//
//   node scripts/regtest-auto-deliver.mjs --approved-regtest --ravend /absolute/path/to/ravend [--keep]
//
// 격리(scripts/regtest-net/README 와 같은 방식): OS 임시 폴더에 새 datadir · 새 RPC 인증값 · -regtest -listen=0 -connect=0 -dnsseed=0 -discover=0 -upnp=0 ·
// 127.0.0.1 만 · 시작 뒤 chain=regtest 확인. 기존 ravend·지갑·키 파일은 건드리지 않는다. 시험 키는 이 실행에서 새로 만든 것뿐(출력하지 않는다).
// 메인넷 형식 주소(R…)는 core 가 스크립트를 만들 때만 쓴다 — 노드에 줄 때는 같은 hash160 의 regtest 주소로 바꾼다. 메인넷·시험망 전송 없음.
//
// 확인하는 것:
//   ① 20 RVN 곡: 이용료 1% 출력이 있는 결제 → 0확인 기다림 → 1블록 → 자동 전달 → 구매자가 열쇠 글을 풀어 곡 암호문을 끝까지 복호(원본과 같은 바이트)
//   ② 이용료 출력 없는 결제 → 「못 줌(fee-missing)」, 열쇠 글 없음
//   ③ 대기열 중간에 꺼짐(저장 실패로 엔진 중단) → 새 엔진(같은 저장 파일) → 남은 주문 전달 · 두 번 안 줌 · 이미 준 글 그대로
//   ④ 12,000 RVN 곡(> 10,000): 1확인에는 기다림 → 6확인에 전달
//   ⑤ 같은 요청 다시 보내기 → 주문 하나
//   ⑥~⑩ Nostr 가 기본 길(12-06): 이 실행 안의 작은 릴레이(127.0.0.1 임의 포트) 한 곳 + 판매자 쪽 = 데스크탑 러스트 문 그대로
//      (`cargo build --features regtest-harness --example ad_door` 의 ad_door — RV_HARNESS_RELAY 한 곳에만 읽고 올린다, 공개 릴레이 없음)
//      + 화면 엔진(src/auto-deliver.ts) · 손님 = core requestAndAwaitGrant. 들어오는 포트 없이 겉봉 → 상태 글로만 주고받는다.
//   ⑥ 손님 요청(겉봉) → 결제 확인 중 0/1 → 1블록 → 전달 받음 → 곡을 풀어 보관함 파일에 저장
//   ⑦ 판매자 컴퓨터 꺼진 채 요청 → 「잠시 꺼져 있어요」 → 컴퓨터 다시 켬(새 프로세스·같은 앱 폴더) → 자동으로 받음
//   ⑧ 손님이 기다리다 나감 → 판매자가 전달하고 꺼짐 → 손님이 다시 와서 요청을 다시 보내지 않고 받음
//   ⑨ 이용료 1% 빠진 결제 → 손님에게 「못 줌(fee-missing)」
//   ⑩ 남의 열쇠로는 릴레이의 상태 글을 못 연다
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import net from 'node:net';
import { build } from 'esbuild';

const args = process.argv.slice(2);
const arg = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
if (!args.includes('--approved-regtest')) { console.error('--approved-regtest 가 없어 실행하지 않았다(격리 regtest 승인 관문).'); process.exit(2); }
const RAVEND = arg('--ravend');
if (!RAVEND || !RAVEND.startsWith('/') || !existsSync(RAVEND)) { console.error('--ravend 절대 경로가 필요하다.'); process.exit(2); }
const KEEP = args.includes('--keep');
const AD_DOOR = arg('--ad-door') ?? new URL('../src-tauri/target/debug/examples/ad_door', import.meta.url).pathname;
if (!existsSync(AD_DOOR)) { console.error(`ad_door 가 없다 — 먼저: (cd src-tauri && cargo build --features regtest-harness --example ad_door)`); process.exit(2); }
const PORT_BASE = Number(arg('--port-base') ?? 28770);

async function moduleAt(path) {
  const built = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
  return mod.exports;
}
const ad = await moduleAt('src/auto-deliver.ts');
const ui = await moduleAt('src/lock-ui.ts');
const core = await moduleAt('scripts/fixtures/auto-deliver-entry.ts');
const hex = b => Buffer.from(b).toString('hex');
const unhex = s => Uint8Array.from(Buffer.from(s, 'hex'));
const short = s => String(s).slice(0, 8);
const RVN = 100_000_000n;
const steps = [];
const step = (name, detail = {}) => { steps.push({ name, ...detail }); console.error(`✔ ${name} ${JSON.stringify(detail)}`); };
const check = (cond, msg) => { if (!cond) throw new Error(`확인 실패: ${msg}`); };

/* ── 격리 노드 ── */
const portFree = p => new Promise(res => { const s = net.createServer().once('error', () => res(false)).once('listening', () => s.close(() => res(true))).listen(p, '127.0.0.1'); });
for (const p of [PORT_BASE, PORT_BASE + 1]) if (!(await portFree(p))) { console.error(`포트 ${p} 사용 중 — 시작하지 않았다.`); process.exit(2); }
const dir = mkdtempSync(join(tmpdir(), 'rv-auto-deliver-'));
const datadir = join(dir, 'node'); const store = join(dir, 'app');
for (const d of [datadir, store]) { (await import('node:fs')).mkdirSync(d, { recursive: true }); }
const user = 'u' + randomBytes(6).toString('hex'), pass = randomBytes(18).toString('hex');
writeFileSync(join(datadir, 'raven.conf'), '');
const node = spawn(RAVEND, [`-datadir=${datadir}`, '-regtest=1', '-daemon=0', '-server=1', '-listen=0', '-connect=0', '-dnsseed=0', '-discover=0', '-upnp=0', '-txindex=1',
  `-port=${PORT_BASE}`, `-rpcport=${PORT_BASE + 1}`, '-rpcbind=127.0.0.1', '-rpcallowip=127.0.0.1', `-rpcuser=${user}`, `-rpcpassword=${pass}`, '-printtoconsole=0', '-fallbackfee=0.01'], { stdio: 'ignore' });
let exited = false; node.on('exit', () => { exited = true; });
let id = 0;
async function rpc(method, params = []) {
  if (exited) throw new Error('node exited');
  const r = await fetch(`http://127.0.0.1:${PORT_BASE + 1}/`, { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64'), 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '1.0', id: ++id, method, params }) });
  const j = await r.json().catch(() => null);
  if (!j || j.error) throw new Error(`${method}: ${j?.error?.message ?? r.status}`);
  return j.result;
}
/* ── 작은 릴레이(NIP-01: EVENT·REQ·CLOSE · 덮어쓰기 30000–39999 · 서명 검사 없음 — 시험 전용) ── */
const { WebSocketServer } = createRequire(import.meta.url)('ws');
const relayEvents = [];
const match = (f, e) => (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey)) && (!f.ids || f.ids.includes(e.id))
  && Object.entries(f).filter(([k]) => k.startsWith('#')).every(([k, vs]) => e.tags.some(t => t[0] === k.slice(1) && vs.includes(t[1])))
  && (f.since === undefined || e.created_at >= f.since) && (f.until === undefined || e.created_at <= f.until);
const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await new Promise(r => wss.once('listening', r));
const RELAY = `ws://127.0.0.1:${wss.address().port}`;
wss.on('connection', ws => ws.on('message', raw => {
  let m; try { m = JSON.parse(String(raw)); } catch { return; }
  if (m[0] === 'EVENT') {
    const e = m[1];
    if (e.kind >= 30000 && e.kind < 40000) {
      const d = e.tags.find(t => t[0] === 'd')?.[1];
      const i = relayEvents.findIndex(x => x.kind === e.kind && x.pubkey === e.pubkey && x.tags.find(t => t[0] === 'd')?.[1] === d);
      if (i >= 0 && relayEvents[i].created_at >= e.created_at) { ws.send(JSON.stringify(['OK', e.id, false, 'duplicate: older'])); return; }
      if (i >= 0) relayEvents.splice(i, 1);
    }
    if (!relayEvents.some(x => x.id === e.id)) relayEvents.push(e);
    ws.send(JSON.stringify(['OK', e.id, true, '']));
  } else if (m[0] === 'REQ') {
    const [, sub, ...filters] = m;
    const out = relayEvents.filter(e => filters.some(f => match(f, e))).sort((a, b) => b.created_at - a.created_at);
    const lim = Math.max(...filters.map(f => f.limit ?? 500));
    for (const e of out.slice(0, lim)) ws.send(JSON.stringify(['EVENT', sub, e]));
    ws.send(JSON.stringify(['EOSE', sub]));
  }
}));
/** 손님 쪽 릴레이(core DeliverRelay 모양): 한 번 붙어 묻고 닫는다. */
const { default: WebSocket } = await import('ws');
const buyerRelay = {
  down: false,
  async query(filters) {
    if (this.down) throw new Error('offline');
    return await new Promise((res, rej) => { const ws = new WebSocket(RELAY); const events = [];
      ws.on('open', () => ws.send(JSON.stringify(['REQ', 'b', ...filters])));
      ws.on('message', raw => { const m = JSON.parse(String(raw)); if (m[0] === 'EVENT') events.push(m[2]); if (m[0] === 'EOSE') { ws.close(); res({ events }); } });
      ws.on('error', rej); });
  },
  async publish(e) {
    if (this.down) throw new Error('offline');
    return await new Promise((res, rej) => { const ws = new WebSocket(RELAY);
      ws.on('open', () => ws.send(JSON.stringify(['EVENT', e])));
      ws.on('message', raw => { const m = JSON.parse(String(raw)); if (m[0] === 'OK') { ws.close(); res([{ relay: RELAY, ok: m[2], message: m[3] }]); } });
      ws.on('error', rej); });
  },
};
async function cleanup(code) {
  await new Promise(r => wss.close(r));
  try { await rpc('stop'); } catch { /* 이미 멈춤 */ }
  for (let i = 0; i < 60 && !exited; i++) await new Promise(r => setTimeout(r, 500));
  if (!exited) { node.kill('SIGTERM'); await new Promise(r => setTimeout(r, 3000)); }
  if (!exited) node.kill('SIGKILL');
  const removed = exited && !KEEP;
  if (removed) rmSync(dir, { recursive: true, force: true });
  return { pid: node.pid, stopped: exited, retainedDirectory: removed ? null : dir, code };
}
process.on('SIGINT', async () => { console.log(JSON.stringify(await cleanup(130))); process.exit(130); });

let result;
try {
  for (let i = 0; ; i++) { try { await rpc('getblockchaininfo'); break; } catch { if (i > 120) throw new Error('노드가 뜨지 않았다'); await new Promise(r => setTimeout(r, 500)); } }
  const info = await rpc('getblockchaininfo');
  check(info.chain === 'regtest', `chain=${info.chain}`);
  step('isolated regtest node up', { chain: info.chain, pid: node.pid });
  const miner = await rpc('getnewaddress');
  const REGTEST_VERSION = core.decodeBase58Check(miner).version;
  const toRegtest = mainnet => core.encodeBase58Check(REGTEST_VERSION, core.decodeBase58Check(mainnet).hash160);
  const FEE_RT = core.encodeBase58Check(REGTEST_VERSION, unhex(core.OWNER_FEE_SCRIPT.slice(6, 46)));
  const mine = async n => rpc('generatetoaddress', [n, miner]).catch(() => rpc('generate', [n]));
  await mine(230);
  step('mined maturity', { height: (await rpc('getblockchaininfo')).blocks });

  /* ── 판매자 상품 두 개(20 RVN · 12,000 RVN) ── */
  const secrets = new Map();
  const invoke = async (cmd, a) => {
    if (cmd === 'lock_secret_get') return { hex: secrets.get(a.name) ?? null };
    if (cmd === 'lock_secret_put') { secrets.set(a.name, a.hex); return { ok: true }; }
    throw new Error('unexpected ' + cmd);
  };
  const sellerKey = randomBytes(32), RECEIVING = core.addressOf(sellerKey);
  const SONG = Uint8Array.from({ length: 150_000 }, (_, i) => (i * 29 + 11) & 255); SONG.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 0xff, 0xfb]);
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
  const pin = new core.MockPinAdapter();
  async function product(asset, price) {
    const prep = await ui.lockedInputFor(invoke, { type: 'music', asset, title: asset, description: '', priceAtoms: String(price),
      files: [{ path: 'song.mp3', bytes: SONG, mime: 'audio/mpeg' }, { path: 'cover.png', bytes: PNG, mime: 'image/png', role: 'cover' }],
      creatorAddress: RECEIVING, receivingAddress: RECEIVING, details: { previewFile: null, previewStartMs: null, previewEndMs: null }, now: new Date() });
    const r = await core.legacyManifestForTest(prep.input, pin, async (_a, m) => core.signMessageForTest(m, sellerKey));
    return { asset, price, manifest: r.manifest, bytes: r.manifestBytes, cid: 'Qm' + createHash('sha256').update(asset).digest('hex').replace(/[0OIl]/g, 'x').slice(0, 44) };
  }
  const A = await product('RV.M.NIGHT_SONG', 20n * RVN), B = await product('RV.M.BIG_SONG', 12_000n * RVN);
  const MINE = [A, B].map(p => ({ asset: p.asset, title: p.asset, manifestCid: p.cid }));
  step('seller listed two locked songs', { a: { price: '20 RVN', need: core.deliveryConfirmations(A.price) }, b: { price: '12000 RVN', need: core.deliveryConfirmations(B.price) } });

  /* ── 구매자: 새 시험 키 → 같은 hash160 regtest 주소로 자금 · 노드 지갑에 키를 넣어 서명만 맡긴다 ── */
  const wif = key => { const b = Buffer.concat([Buffer.from([0xef]), key, Buffer.from([1])]); const c = createHash('sha256').update(createHash('sha256').update(b).digest()).digest().subarray(0, 4); return b58(Buffer.concat([b, c])); };
  const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function b58(buf) { let n = BigInt('0x' + buf.toString('hex')); let s = ''; while (n > 0n) { s = ALPHA[Number(n % 58n)] + s; n /= 58n; } for (const x of buf) { if (x === 0) s = '1' + s; else break; } return s; }
  const memoOf = asset => { const idb = Buffer.from(core.bondedItemId(asset)); const g = core.OPEN_MARKET_GAME_INDEX; return Buffer.from([0x52, 0x56, 0x44, 0x50, 3, g >> 8, g & 255, 1, idb.length, ...idb, 0, 0]).toString('hex'); };
  const rvnStr = atoms => `${atoms / RVN}.${(atoms % RVN).toString().padStart(8, '0')}`;
  async function buy(p, opts = {}) {
    const key = randomBytes(32), payer = core.addressOf(key), payerRt = toRegtest(payer);
    await rpc('importprivkey', [wif(key), '', false]);
    const fund = p.price + RVN;
    const ftx = await rpc('sendtoaddress', [payerRt, Number(rvnStr(fund))]);
    await mine(1);
    const vout = (await rpc('getrawtransaction', [ftx, true])).vout.find(o => o.scriptPubKey?.addresses?.[0] === payerRt);
    const fee = core.ownerFeeAtoms(p.price), seller = p.price - fee, netFee = 1_000_000n;
    const outs = { [toRegtest(RECEIVING)]: Number(rvnStr(seller)) };
    if (!opts.noFee) outs[FEE_RT] = Number(rvnStr(fee));   // 이용료 = core 고정 수수료 주소(OWNER_FEE_SCRIPT)의 hash160 을 regtest 주소로
    outs.data = memoOf(p.asset);
    outs[payerRt] = Number(rvnStr(fund - seller - (opts.noFee ? 0n : fee) - netFee));
    const raw = await rpc('createrawtransaction', [[{ txid: ftx, vout: vout.n }], outs]);
    const signed = await rpc('signrawtransaction', [raw]);
    check(signed.complete, 'buyer tx signed');
    const txid = await rpc('sendrawtransaction', [signed.hex]);
    const lock = core.newLockKeypair();
    const request = await core.createLockRequest({ asset: p.asset, txid, lockPub: lock.pub, at: Math.floor(Date.now() / 1000), sign: async m => core.signMessageForTest(m, key) });
    key.fill(0);
    return { p, txid, lock, request };
  }

  /* ── 판매자 컴퓨터: 가짜 Rust = 파일 저장(앱 폴더 흉내) · 노드 = 진짜 regtest ── */
  const qFile = join(store, 'auto-deliver-queue.json'), inFile = join(store, 'auto-deliver-inbox.json');
  writeFileSync(inFile, JSON.stringify({ items: [] }));
  const notifies = [], notes = [];
  const fileStore = (failAfter = Infinity) => { let saves = 0; return {
    async load() { return { on: true, queue: existsSync(qFile) ? readFileSync(qFile, 'utf8') : null, inbox: JSON.parse(readFileSync(inFile, 'utf8')).items }; },
    async save(q) { if (saves++ >= failAfter) throw new Error('전원이 꺼졌다(시험)'); writeFileSync(qFile + '.tmp', JSON.stringify(q)); (await import('node:fs')).renameSync(qFile + '.tmp', qFile); },
    async drop(ids) { const items = JSON.parse(readFileSync(inFile, 'utf8')).items.filter(x => !ids.includes(x.id)); writeFileSync(inFile, JSON.stringify({ items })); },
    async note(l) { notes.push(l); }, async notify(s) { notifies.push(s); return 1; },
  }; };
  const post = text => { const items = JSON.parse(readFileSync(inFile, 'utf8')).items; const rid = createHash('sha256').update(text.trim()).digest('hex'); if (!items.some(x => x.id === rid)) items.push({ id: rid, text, at: Date.now() }); writeFileSync(inFile, JSON.stringify({ items })); };
  const p2pkhMain = scriptHex => { const m = /^76a914([0-9a-f]{40})88ac$/.exec(scriptHex); return m ? core.encodeBase58Check(0x3c, unhex(m[1])) : null; };
  const atomsOf = v => BigInt(Math.round(Number(v) * 1e8));
  async function txInfo(txid) {
    let tx; try { tx = await rpc('getrawtransaction', [txid, true]); } catch { return null; }
    const inputAddresses = [];
    for (const vin of tx.vin) { const prev = await rpc('getrawtransaction', [vin.txid, true]); const a = p2pkhMain(prev.vout[vin.vout].scriptPubKey.hex); if (a && !inputAddresses.includes(a)) inputAddresses.push(a); }
    return { txid, confirmations: tx.confirmations ?? 0, blockHeight: null, inputAddresses, outputs: tx.vout.map(o => ({ atoms: String(atomsOf(o.value)), scriptHex: o.scriptPubKey.hex })) };
  }
  const clock = { t: Date.now() };
  const engine = (failAfter) => ad.autoDeliverEngine({ invoke, store: fileStore(failAfter), fetch: async cid => [A, B].find(p => p.cid === cid)?.bytes ?? null, mine: () => MINE, txInfo, now: () => clock.t });
  const order = b => JSON.parse(readFileSync(qFile, 'utf8')).orders.find(o => o.txid === b.txid && o.lockPub === b.lock.pub);
  const later = () => { clock.t += 61_000; };

  // ① 20 RVN · 이용료 포함 · 0확인 → 1확인
  const b1 = await buy(A);
  post(b1.request);
  let e = engine(); await e.tick();
  check(order(b1).state === 'waiting' && order(b1).code === 'confirmations' && order(b1).need === 1, `b1 waits: ${JSON.stringify(order(b1))}`);
  step('① payment seen at 0 conf → waiting', { tx: short(b1.txid), conf: order(b1).conf, need: order(b1).need });
  await mine(1); later(); await e.tick();
  check(order(b1).state === 'delivered', `b1 delivered: ${JSON.stringify({ ...order(b1), grant: undefined, request: undefined })}`);
  const K = core.openLockGrant({ grantText: order(b1).grant, manifest: A.manifest, txid: b1.txid, lockPriv: b1.lock.priv });
  const lf = A.manifest.lock.files[0], cipher = pin.stored.get(lf.cid);
  const plain = await core.decryptToMemory({ key: K, asset: A.asset, file: lf, read: async (o, n) => cipher.slice(o, o + n) });
  check(Buffer.from(plain).equals(Buffer.from(SONG)), 'buyer decrypts the full song');
  step('① 1 block → auto-delivered · buyer opened the grant and decrypted the full song', { tx: short(b1.txid), conf: order(b1).conf, bytes: plain.length, sha: short(createHash('sha256').update(plain).digest('hex')) });

  // ② 이용료 출력 없는 결제
  const b2 = await buy(A, { noFee: true });
  post(b2.request); await mine(1); later(); await e.tick();
  check(order(b2).state === 'refused' && order(b2).code === 'fee-missing' && !order(b2).grant, `b2 refused: ${JSON.stringify(order(b2)?.code)}`);
  step('② payment without the 1% fee output → refused, no grant', { tx: short(b2.txid), code: order(b2).code, why: core.autoReasonText(order(b2).code) });

  // ③ 대기열 중간에 꺼짐 → 다시 켬
  const b3 = await buy(A), b4 = await buy(A), b6 = await buy(A);
  for (const b of [b3, b4, b6]) post(b.request);
  await mine(1); later();
  let crashed = false;
  try { await engine(2).tick(); } catch { crashed = true; }   // 저장 1(옮기기) + 저장 2(첫 주문) 뒤 꺼짐
  const mid = JSON.parse(readFileSync(qFile, 'utf8')).orders.filter(o => [b3, b4, b6].some(b => b.txid === o.txid));
  check(crashed && mid.length === 3 && mid.filter(o => o.state === 'delivered').length === 1, `crash mid-queue: ${mid.map(o => o.state)}`);
  const before = Object.fromEntries(mid.filter(o => o.grant).map(o => [o.id, o.grant]));
  step('③ engine stopped mid-queue (power cut after 1 of 3)', { delivered: 1, waiting: 2 });
  post(b3.request);   // 같은 요청이 문으로 또 옴
  e = engine(); await e.tick(); later(); await e.tick(); later(); await engine().tick();
  const after = JSON.parse(readFileSync(qFile, 'utf8')).orders.filter(o => [b3, b4, b6].some(b => b.txid === o.txid));
  check(after.length === 3 && after.every(o => o.state === 'delivered'), `after restart all delivered: ${after.map(o => o.state)}`);
  check(Object.entries(before).every(([k, g]) => after.find(o => o.id === k).grant === g), 'grant written before the crash unchanged');
  for (const b of [b3, b4, b6]) check(core.lockKeyId(A.asset, core.openLockGrant({ grantText: order(b).grant, manifest: A.manifest, txid: b.txid, lockPriv: b.lock.priv })) === A.manifest.lock.keyId, 'each buyer opens');
  step('③ restart → remaining 2 delivered once · re-posted request did not duplicate · earlier grant unchanged', { orders: after.length, ledger: JSON.parse(readFileSync(qFile, 'utf8')).ledger.length });

  // ④ 12,000 RVN → 6확인
  const b5 = await buy(B);
  post(b5.request); await mine(1); later(); await e.tick();
  check(order(b5).state === 'waiting' && order(b5).need === 6 && order(b5).conf === 1, `b5 waits at 1/6: ${JSON.stringify({ s: order(b5).state, c: order(b5).conf, n: order(b5).need })}`);
  step('④ 12,000 RVN sale waits at 1/6', { tx: short(b5.txid), conf: order(b5).conf, need: order(b5).need });
  await mine(5); later(); await e.tick();
  check(order(b5).state === 'delivered' && order(b5).conf >= 6, 'b5 delivered at 6');
  step('④ 6 confirmations → delivered', { conf: order(b5).conf });

  // ⑤ 요약
  clock.t += 3 * 60_000; await e.tick();
  const q = JSON.parse(readFileSync(qFile, 'utf8'));
  const sum = core.autoSummary(q, clock.t - 86_400_000);
  step('⑤ phone summary', { line: core.autoSummaryLine(sum), notified: notifies.length, last: notifies.at(-1) && { sold: notifies.at(-1).sold, delivered: notifies.at(-1).delivered, problems: notifies.at(-1).problems } });
  check(sum.sold === 5 && sum.delivered === 5 && sum.problems === 1, `summary ${JSON.stringify(sum)}`);

  /* ── ⑥~⑩ Nostr 가 기본 길: 판매자 = 데스크탑 러스트 문(ad_door) + 화면 엔진 · 손님 = core requestAndAwaitGrant ── */
  writeFileSync(join(store, 'auto-deliver.json'), JSON.stringify({ on: true }));
  writeFileSync(join(store, 'shopkey.json'), JSON.stringify({ sk: randomBytes(32).toString('hex') }));   // 이 실행에서 만든 시험 가게 열쇠(출력하지 않는다)
  // 🔴 비동기로 부른다 — 릴레이가 이 프로세스 안에 있어서, 동기 호출로 기다리면 릴레이가 답을 못 한다.
  const execFileP = (await import('node:util')).promisify((await import('node:child_process')).execFile);
  const door = async cmd => JSON.parse((await execFileP(AD_DOOR, [cmd], { env: { ...process.env, PLAYX_RAVEN_HOME: store, RV_HARNESS_RELAY: RELAY }, encoding: 'utf8', timeout: 60_000 })).stdout.trim().split('\n').pop());
  const SELLER_PUB = (await door('pub')).pub;
  check(/^[a-f0-9]{64}$/.test(SELLER_PUB), 'door pub');
  let deskOn = true;
  const deskRound = async () => { if (!deskOn) return null; const a = await door('tick'); later(); await engine().tick(); const b = await door('tick'); return { pulled: a.pulled, pushed: (a.pushed ?? 0) + (b.pushed ?? 0) }; };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const library = join(dir, 'library'); (await import('node:fs')).mkdirSync(library, { recursive: true });
  async function openAndSave(b, grant) {
    const K2 = core.openLockGrant({ grantText: grant, manifest: b.p.manifest, txid: b.txid, lockPriv: b.lock.priv });
    const f = b.p.manifest.lock.files[0], c = pin.stored.get(f.cid);
    const bytes = await core.decryptToMemory({ key: K2, asset: b.p.asset, file: f, read: async (o, n) => c.slice(o, o + n) });
    const out = join(library, `${b.p.asset}-${short(b.txid)}.mp3`); writeFileSync(out, bytes);
    return { bytes, out };
  }
  const buyerOrder = b => ({ sellerPub: SELLER_PUB, txid: b.txid, lockPub: b.lock.pub, requestText: b.request, orderSecret: b.orderSecret ??= core.newOrderSecret() });
  const wraps = () => relayEvents.filter(e => e.kind === 1059).length;

  // ⑥ 켜진 판매자: 겉봉 → 결제 확인 중(0/1) → 1블록 → 전달 받음 → 보관함 저장
  const b7 = await buy(A);
  const seen7 = [];
  const p7 = core.requestAndAwaitGrant(buyerOrder(b7), { relay: buyerRelay, pollMs: 200, offlineAfterMs: 30_000, onState: s => seen7.push(s) });
  await wait(300);
  const r1 = await deskRound();
  check(r1.pulled === 1 && r1.pushed >= 1, `desk pulled the request: ${JSON.stringify(r1)}`);
  await wait(600);
  check(seen7.some(s => s.stage === 'confirming' && s.conf === 0 && s.need === 1), `buyer sees 0/1: ${JSON.stringify(seen7)}`);
  await mine(1); await deskRound();
  const g7 = await Promise.race([p7, wait(15_000).then(() => { throw new Error('⑥ 시간 끝'); })]);
  const s7 = await openAndSave(b7, g7.grant);
  check(Buffer.from(s7.bytes).equals(Buffer.from(SONG)), '⑥ song decrypts');
  step('⑥ Nostr: request wrap → 「결제 확인 중」 0/1 → 1 block → 「전달 받음」 → song saved to Library', { tx: short(b7.txid), stages: [...new Set(seen7.map(s => s.stage))], via: g7.via, saved: s7.out.split('/').slice(-2).join('/'), bytes: s7.bytes.length });

  // ⑦ 판매자 컴퓨터 꺼짐 → 「잠시 꺼져 있어요」 → 다시 켬 → 자동으로 받음
  deskOn = false;
  const b8 = await buy(A); await mine(1);
  const seen8 = [];
  const p8 = core.requestAndAwaitGrant(buyerOrder(b8), { relay: buyerRelay, pollMs: 200, offlineAfterMs: 1500, resendMs: 2500, onState: s => seen8.push(s.stage) });
  await wait(3200);
  check(seen8.includes('seller-offline'), `⑦ offline shown: ${seen8}`);
  check(wraps() >= 3, `⑦ buyer re-sent while seller off: ${wraps()}`);
  deskOn = true;   // 다시 켬: 러스트 문은 매번 새 프로세스 · 같은 앱 폴더(문 기록·대기열 파일)
  await deskRound(); await deskRound();
  const g8 = await Promise.race([p8, wait(15_000).then(() => { throw new Error('⑦ 시간 끝'); })]);
  check(Buffer.from((await openAndSave(b8, g8.grant)).bytes).equals(Buffer.from(SONG)), '⑦ song decrypts');
  const o8 = JSON.parse(readFileSync(qFile, 'utf8')).orders.filter(o => o.txid === b8.txid);
  check(o8.length === 1, `⑦ resent wraps made one order: ${o8.length}`);
  step('⑦ seller computer off → 「판매자 창구가 잠시 꺼져 있어요」 → restart → delivered automatically (resent wraps = one order)', { tx: short(b8.txid), stages: [...new Set(seen8)], orders: o8.length });

  // ⑧ 손님이 나갔다가 다시 옴 · 그사이 판매자는 전달하고 꺼짐
  const b9 = await buy(A);
  let gone = '';
  try { await core.requestAndAwaitGrant(buyerOrder(b9), { relay: buyerRelay, pollMs: 200, timeoutMs: 800 }); } catch (err) { gone = String(err.message); }
  check(gone === 'deliver-timeout', `⑧ buyer left: ${gone}`);
  buyerRelay.down = true;   // 손님 폰 꺼짐
  await deskRound(); await mine(1); await deskRound();
  deskOn = false;           // 판매자 컴퓨터도 꺼짐
  buyerRelay.down = false;  // 손님 다시 옴
  const w0 = wraps();
  const g9 = await core.requestAndAwaitGrant(buyerOrder(b9), { relay: buyerRelay, pollMs: 200, sleep: async () => { throw new Error('기다리면 안 된다'); } });
  check(wraps() === w0, '⑧ no new request sent');
  check(Buffer.from((await openAndSave(b9, g9.grant)).bytes).equals(Buffer.from(SONG)), '⑧ song decrypts');
  step('⑧ buyer offline → seller delivered then went off → buyer back online gets the grant from relays (no resend)', { tx: short(b9.txid) });

  // ⑨ 이용료 빠진 결제 → 손님에게 못 줌
  deskOn = true;
  const b10 = await buy(A, { noFee: true });
  const p10 = core.requestAndAwaitGrant(buyerOrder(b10), { relay: buyerRelay, pollMs: 200 }).then(() => 'granted', err => err.code ?? String(err.message));
  await wait(300); await mine(1); await deskRound(); await deskRound();
  const r10 = await Promise.race([p10, wait(10_000).then(() => 'timeout')]);
  check(r10 === 'fee-missing', `⑨ refused: ${r10}`);
  step('⑨ payment without the 1% fee → buyer told 「못 줌」(fee-missing), no grant', { tx: short(b10.txid), code: r10 });

  // ⑩ 남은 못 연다 · 상태 글은 주문마다 하나(덮어쓰기)
  const st = relayEvents.filter(e => e.kind === core.DELIVER_STATUS_KIND);
  const stranger = core.newOrderSecret();
  check(st.every(e => core.openDeliverStatus(stranger, SELLER_PUB, e, { txid: b7.txid, lockPub: b7.lock.pub }) === null), '⑩ stranger cannot open');
  check(new Set(st.map(e => e.tags.find(t => t[0] === 'd')[1])).size === st.length && st.length === 4, `⑩ one status per order: ${st.length}`);
  step('⑩ status events: one per order (replaceable) · a stranger key opens none', { statusEvents: st.length, wraps: wraps() });
  result = { ok: true, steps };
} catch (err) {
  result = { ok: false, error: String(err?.message ?? err).slice(0, 300), steps };
}
const end = await cleanup(result.ok ? 0 : 1);
console.log(JSON.stringify({ ...result, ...end }, null, 2));
process.exit(result.ok ? 0 : 1);
