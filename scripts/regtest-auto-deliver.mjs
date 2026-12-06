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
    if (cmd === 'lock_secret_get') {
      // 폰이 맡긴 상품 열쇠(p.<상품 ID>)는 러스트(auto_deliver::accept_product)가 앱 폴더 lock-keys/ 에 둔 파일을 그대로 읽는다(lockkey.rs 와 같은 자리).
      if (a.name.startsWith('p.')) { const f = join(store, 'lock-keys', `${a.name}.key`); return { hex: existsSync(f) ? readFileSync(f, 'utf8').trim() : null }; }
      return { hex: secrets.get(a.name) ?? null };
    }
    if (cmd === 'lock_secret_put') { secrets.set(a.name, a.hex); return { ok: true }; }
    throw new Error('unexpected ' + cmd);
  };
  const sellerKey = randomBytes(32), RECEIVING = core.addressOf(sellerKey);
  const SONG = Uint8Array.from({ length: 150_000 }, (_, i) => (i * 29 + 11) & 255); SONG.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 0xff, 0xfb]);
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
  const pin = new core.MockPinAdapter();
  async function product(asset, price, receiving = RECEIVING) {
    const prep = await ui.lockedInputFor(invoke, { type: 'music', asset, title: asset, description: '', priceAtoms: String(price),
      files: [{ path: 'song.mp3', bytes: SONG, mime: 'audio/mpeg' }, { path: 'cover.png', bytes: PNG, mime: 'image/png', role: 'cover' }],
      creatorAddress: RECEIVING, receivingAddress: receiving, details: { previewFile: null, previewStartMs: null, previewEndMs: null }, now: new Date() });
    const r = await core.legacyManifestForTest(prep.input, pin, async (_a, m) => core.signMessageForTest(m, sellerKey));
    return { asset, price, manifest: r.manifest, bytes: r.manifestBytes, cid: 'Qm' + createHash('sha256').update(asset).digest('hex').replace(/[0OIl]/g, 'x').slice(0, 44) };
  }
  const A = await product('RV.M.NIGHT_SONG', 20n * RVN), B = await product('RV.M.BIG_SONG', 12_000n * RVN);
  const SOLD = [A, B];
  const MINE = SOLD.map(p => ({ asset: p.asset, title: p.asset, manifestCid: p.cid }));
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
    async load() { const pf = join(store, 'auto-deliver-products.json');
      return { on: true, queue: existsSync(qFile) ? readFileSync(qFile, 'utf8') : null, inbox: JSON.parse(readFileSync(inFile, 'utf8')).items, products: existsSync(pf) ? JSON.parse(readFileSync(pf, 'utf8')).products : [] }; },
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
  const engine = (failAfter) => ad.autoDeliverEngine({ invoke, store: fileStore(failAfter), fetch: async cid => SOLD.find(p => p.cid === cid)?.bytes ?? null, mine: () => MINE, txInfo, now: () => clock.t });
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
  const door = async (cmd, ...rest) => JSON.parse((await execFileP(AD_DOOR, [cmd, ...rest], { env: { ...process.env, PLAYX_RAVEN_HOME: store, RV_HARNESS_RELAY: RELAY }, encoding: 'utf8', timeout: 60_000 })).stdout.trim().split('\n').pop());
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

  /* ── ⑪⑫ X 판매 /m/ 물건 결제 QR 길: 곡 받는 주소(곡마다 다름) + 운영자 1% · 메모 없음 → 판매 창구가 알아봄 → Nostr 열쇠 ── */
  const recvC = core.addressOf(randomBytes(32));
  const C = await product('RV.M.LINK_SONG', 40n * RVN, recvC);
  SOLD.push(C); MINE.push({ asset: C.asset, title: C.asset, manifestCid: C.cid });
  async function payGoods(p, opts = {}) {
    // 웹 지갑 물건 결제 QR 과 같은 두 출력(core goodsSplit = btc-pay rvnPaySplit — core 시험이 산식을 맞춰 본다) + 거스름. 메모·자산 칸 없음.
    const key = randomBytes(32), payer = core.addressOf(key), payerRt = toRegtest(payer);
    await rpc('importprivkey', [wif(key), '', false]);
    const price = BigInt(p.manifest.price.atoms), { toSeller, devFee } = core.goodsSplit(price);
    const ftx = await rpc('sendtoaddress', [payerRt, Number(rvnStr(price + RVN))]); await mine(1);
    const vout = (await rpc('getrawtransaction', [ftx, true])).vout.find(o => o.scriptPubKey?.addresses?.[0] === payerRt);
    const outs = { [toRegtest(p.manifest.creator.receivingAddress)]: Number(rvnStr(opts.noFee ? price : toSeller)) };
    if (!opts.noFee && devFee > 0n) outs[FEE_RT] = Number(rvnStr(devFee));
    outs[payerRt] = Number(rvnStr(RVN - 1_000_000n));
    const signed = await rpc('signrawtransaction', [await rpc('createrawtransaction', [[{ txid: ftx, vout: vout.n }], outs])]);
    check(signed.complete, 'goods tx signed');
    return { p, txid: await rpc('sendrawtransaction', [signed.hex]), key };
  }
  deskOn = true;
  const g1 = await payGoods(C);
  const o11 = await core.prepareDeliverOrder({ asset: C.asset, txid: g1.txid, sellerPub: SELLER_PUB, sign: async m => core.signMessageForTest(m, g1.key) });
  const seen11 = [];
  const p11 = core.requestAndAwaitGrant(o11, { relay: buyerRelay, pollMs: 200, onState: s => seen11.push(s.stage) });
  await wait(300); await deskRound(); await mine(1); await deskRound();
  const r11 = await Promise.race([p11, wait(15_000).then(() => { throw new Error('⑪ 시간 끝'); })]);
  const K11 = core.openLockGrant({ grantText: r11.grant, manifest: C.manifest, txid: g1.txid, lockPriv: o11.lockPriv });
  const f11 = C.manifest.lock.files[0], c11 = pin.stored.get(f11.cid);
  const song11 = await core.decryptToMemory({ key: K11, asset: C.asset, file: f11, read: async (o, n) => c11.slice(o, o + n) });
  check(Buffer.from(song11).equals(Buffer.from(SONG)), '⑪ song decrypts');
  const fee11 = core.goodsSplit(BigInt(C.manifest.price.atoms)).devFee;
  step('⑪ X-sell goods QR payment (song payTo 99% + operator 1%, no memo) → desktop recognises → Nostr grant → buyer unlocks', { tx: short(g1.txid), price: '40 RVN', fee: rvnStr(fee11), stages: [...new Set(seen11)] });
  const g2 = await payGoods(C, { noFee: true });
  const o12 = await core.prepareDeliverOrder({ asset: C.asset, txid: g2.txid, sellerPub: SELLER_PUB, sign: async m => core.signMessageForTest(m, g2.key) });
  const p12 = core.requestAndAwaitGrant(o12, { relay: buyerRelay, pollMs: 200 }).then(() => 'granted', err => err.code ?? String(err.message));
  await wait(300); await mine(1); await deskRound(); await deskRound();
  const r12 = await Promise.race([p12, wait(10_000).then(() => 'timeout')]);
  check(r12 === 'fee-missing', `⑫ refused: ${r12}`);
  step('⑫ goods payment with everything to the song address and no 1% output → 「못 줌」(fee-missing)', { tx: short(g2.txid), code: r12 });

  /* ── ⑬ 폰에서 올린 상품 문서 곡(RVPQ1): 폰이 컴퓨터에 맡김('pkey' · 러스트가 받음) → 손님 결제(주문 메모 + 1%) → Nostr 열쇠 ── */
  const PHONE_SK = randomBytes(32).toString('hex'), DESK_SK = randomBytes(32).toString('hex');
  const linked = await door('link', DESK_SK, PHONE_SK);
  const phoneSellerKey = randomBytes(32), phonePub = core.compressedPubHex(phoneSellerKey);
  const draft = { v: 1, kind: 'music', seller: phonePub, payTo: core.sellerAddressOf(phonePub), title: '폰에서 올린 곡', price: String(30n * RVN), media: [], feeBps: 100,
    feeSchedule: core.feeTrackHash(core.zeroFeeTrack(1)), rev: 0, id: null, prev: null };
  const pid = core.productIdOf(draft), passet = core.productLockAsset(pid), PK = core.newProductKey();
  const psealed = core.sealLockedFile({ key: PK, asset: passet, path: 'song.mp3', bytes: SONG });
  const PCID = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
  const pdoc = core.signProductDocForTest(core.attachProductLock(draft, core.buildLockSection({ asset: passet, key: PK, files: [{ path: 'song.mp3', plainSize: psealed.plainSize, plainSha256: psealed.plainSha256, cid: PCID }] })), phoneSellerKey);
  const pv = core.verifyProductLock(core.encodeProductDoc(pdoc));
  const pkey = core.signLinkProductKey({ v: 1, linkId: linked.linkId, productId: pid, doc: JSON.stringify(pdoc), key: Buffer.from(PK).toString('hex'), at: Date.now() }, unhex(PHONE_SK));
  const giftFile = join(dir, 'pkey-gift.json');
  writeFileSync(giftFile, JSON.stringify(core.packLinkMessage(unhex(PHONE_SK), linked.desk, { t: 'pkey', s: pkey })));
  await door('gift', DESK_SK, giftFile);
  const handed = JSON.parse(readFileSync(join(store, 'auto-deliver-products.json'), 'utf8')).products;
  check(handed.length === 1 && handed[0].productId === pid && existsSync(join(store, 'lock-keys', `p.${pid}.key`)), '⑬ desktop stored the phone product + key');
  const bkey = randomBytes(32), bpayer = core.addressOf(bkey), bpayerRt = toRegtest(bpayer);
  await rpc('importprivkey', [wif(bkey), '', false]);
  const split = core.productShareSplit(pv, { feeBps: 100, sharer: null, buyer: bpayer });
  const porder = core.shareSplitOrder(pv, split, { buyerKeyHash: createHash('sha256').update('bk13').digest('hex'), nonce: randomBytes(16).toString('hex') });
  const pouts = core.shareSplitOutputs(pv, split, porder, core.encodeOrderMemo(core.orderHash(porder)));
  const ftx13 = await rpc('sendtoaddress', [bpayerRt, Number(rvnStr(31n * RVN))]); await mine(1);
  const v13 = (await rpc('getrawtransaction', [ftx13, true])).vout.find(o => o.scriptPubKey?.addresses?.[0] === bpayerRt);
  const outs13 = {};
  let spent = 0n;
  for (const o of pouts) {
    if (o.address) { outs13[toRegtest(o.address)] = Number(rvnStr(BigInt(o.atoms))); spent += BigInt(o.atoms); }
    else outs13.data = o.scriptHex.slice(4);   // 6a <길이> <메모>
  }
  outs13[bpayerRt] = Number(rvnStr(31n * RVN - spent - 1_000_000n));
  const s13 = await rpc('signrawtransaction', [await rpc('createrawtransaction', [[{ txid: ftx13, vout: v13.n }], outs13])]);
  const tx13 = await rpc('sendrawtransaction', [s13.hex]);
  const kp13 = core.newLockKeypair();
  const req13 = core.encodeProductLockRequest(await core.createLockRequest({ asset: passet, txid: tx13, lockPub: kp13.pub, at: Math.floor(Date.now() / 1000), sign: async m => core.signMessageForTest(m, bkey) }), porder);
  const p13 = core.requestAndAwaitGrant({ sellerPub: SELLER_PUB, txid: tx13, lockPub: kp13.pub, requestText: req13, orderSecret: core.newOrderSecret() }, { relay: buyerRelay, pollMs: 200 });
  await wait(300); await deskRound(); await mine(1); await deskRound();
  const r13 = await Promise.race([p13, wait(15_000).then(() => { throw new Error('⑬ 시간 끝'); })]);
  const K13 = core.openLockGrant({ grantText: r13.grant, manifest: pv.holder, txid: tx13, lockPriv: kp13.priv });
  const song13 = await core.decryptToMemory({ key: K13, asset: passet, file: pv.holder.lock.files[0], read: async (o, n) => psealed.cipher.slice(o, o + n) });
  check(Buffer.from(song13).equals(Buffer.from(SONG)), '⑬ song decrypts');
  step('⑬ phone-listed product (RVPQ1): phone hands doc+key to desktop (pkey, Rust) → buyer pays order memo + 1% → Nostr grant → unlock', { tx: short(tx13), product: short(pid), reqChars: req13.length });

  /* ── ⑭⑮ 보관 컴퓨터: 판매자 컴퓨터가 꺼져 있어도 ─ 지정 보관 컴퓨터(키오스크)가 잠긴 파일을 내주고, 「보관+자동 전달」 내 컴퓨터가 열쇠 글을 낸다 ── */
  const http = await import('node:http');
  // 게이트웨이 = 데스크탑 server.rs 와 같은 규칙: /ipfs/<cid> 중 붙잡아 내주는 CID 만 200(arcade_gw::serves) · 나머지 404 · 꺼지면 연결 거절.
  async function gateway(served) {
    const srv = http.createServer((q, r) => { const m = /^\/ipfs\/([A-Za-z0-9]+)$/.exec(q.url ?? ''); const b = m && served.get(m[1]); if (!b) { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'content-type': 'application/octet-stream' }); r.end(Buffer.from(b)); });
    await new Promise(r => srv.listen(0, '127.0.0.1', r)); return { srv, port: srv.address().port };
  }
  const D2 = randomBytes(32), DOOR2 = core.publicKeyOf(D2);           // 판매자 컴퓨터 A 의 창구 열쇠(시험용)
  const MAC_B = randomBytes(32), KIOSK = randomBytes(32), HELPER = randomBytes(32);
  const cidC = C.manifest.lock.files[0].cid, cipherC = pin.stored.get(cidC);
  const deliverC = core.linkDeliverEntry({ asset: C.asset, lock: C.manifest.lock, cipher: cipherC, door: DOOR2 });
  const kioskGw = await gateway(new Map([[cidC, cipherC]])), helperGw = await gateway(new Map([[cidC, cipherC]])), sellerGw = await gateway(new Map([[cidC, cipherC]]));
  const hostPort = { 'https://seller.example': sellerGw.port, 'https://kiosk.example': kioskGw.port, 'https://helper.example': helperGw.port };
  await new Promise(r => sellerGw.srv.close(r));                       // 판매자 컴퓨터 A 꺼짐
  const list14 = core.buildKeeperList({ seller: DOOR2, linkedDesks: new Set([core.publicKeyOf(MAC_B), core.publicKeyOf(KIOSK)]), confirmDeliver: true, at: Math.floor(Date.now() / 1000),
    entries: [{ pub: core.publicKeyOf(MAC_B), role: 'deliver', label: '집 맥' }, { pub: core.publicKeyOf(KIOSK), role: 'keep', label: 'N100' }] });
  await buyerRelay.publish(core.signKeeperList(D2, list14));
  const nowS = Math.floor(Date.now() / 1000);
  for (const [sk, role, gw, cids] of [[KIOSK, 'keep', 'https://kiosk.example'], [MAC_B, 'deliver', null], [HELPER, 'help', 'https://helper.example', [cidC]]])
    await buyerRelay.publish(core.signKeeperBeat(sk, { v: 1, seller: DOOR2, role, gw, kept: 1, bytes: cipherC.length, delivered: 0, at: nowS, cids }));
  // A 가 꺼지기 전에 내 맥(B)에 건넨 꾸러미(창구 열쇠 + 곡 열쇠 — B 열쇠로 잠금)
  const bundle = core.sealDeliverBundle(D2, list14, core.publicKeyOf(MAC_B), { [`s.${C.asset}`]: secrets.get(`s.${C.asset}`) }, nowS);
  await buyerRelay.publish(bundle);
  // 손님: 물건 결제 QR 로 C 를 산다 → 창구(DOOR2)로 요청
  const g14 = await payGoods(C);
  const o14 = await core.prepareDeliverOrder({ asset: C.asset, txid: g14.txid, sellerPub: DOOR2, sign: async m => core.signMessageForTest(m, g14.key) });
  const p14 = core.requestAndAwaitGrant(o14, { relay: buyerRelay, pollMs: 200 });
  await wait(300); await mine(1);
  // 내 맥 B: 릴레이에서 지정 글·꾸러미를 읽고 → 요청을 열어 → 판정 → 같은 창구 열쇠로 상태 글
  const evs = (await buyerRelay.query([{ kinds: [core.KEEPER_LIST_KIND, core.KEEPER_BUNDLE_KIND, 1059] }])).events;
  const listB = core.latestKeeperList(evs, DOOR2);
  const got = evs.filter(e => e.kind === core.KEEPER_BUNDLE_KIND).map(e => core.openDeliverBundle(MAC_B, e, listB)).find(Boolean);
  check(!!got && core.openDeliverBundle(KIOSK, bundle, listB) === null, '⑮ only my deliver-role machine opens the bundle');
  const doorB = unhex(got.door), KB = unhex(got.keys[`s.${C.asset}`]);
  let deliveredB = 0;
  for (const w of evs.filter(e => e.kind === 1059)) {
    const req = core.openDeliverRequest(doorB, w); if (!req) continue;
    const r = core.decodeLockRequest?.(req.text) ?? null; if (r && r.txid !== g14.txid) continue;
    const v = core.processLockRequest({ requestText: req.text, manifest: C.manifest, key: KB, tx: await txInfo(g14.txid), ledger: core.ledgerOfQueue(core.EMPTY_AUTO_QUEUE), now: Math.floor(Date.now() / 1000),
      verifyPayment: core.manifestSalePayment({ manifest: C.manifest, gameIndexes: [], goodsOk: true }), minConfirmations: core.deliveryConfirmations(C.manifest.price.atoms) });
    if (!v.ok) continue;
    await buyerRelay.publish(core.sealDeliverStatus(doorB, req.from, { s: 'delivered', txid: g14.txid, lockPub: o14.lockPub, at: Math.floor(Date.now() / 1000), grant: v.grant }));
    deliveredB++;
  }
  check(deliveredB === 1, `⑮ machine B delivered ${deliveredB}`);
  const r14 = await Promise.race([p14, wait(15_000).then(() => { throw new Error('⑭ 시간 끝'); })]);
  // 손님: 받을 곳 순서(판매자 → 지정 → 돕기) → 판매자 꺼짐 → 키오스크에서 받기 → sha256 → 열기 → 보관함
  const beats = (await buyerRelay.query([{ kinds: [core.KEEPER_BEAT_KIND], '#p': [DOOR2] }])).events.map(core.readKeeperBeat).filter(Boolean);
  const gws = core.buyerGateways({ sellerGw: 'https://seller.example', list: core.latestKeeperList((await buyerRelay.query([{ kinds: [core.KEEPER_LIST_KIND], authors: [DOOR2] }])).events, DOOR2), beats, cid: cidC, now: Math.floor(Date.now() / 1000) });
  const tried = [];
  const viaLocal = async url => { const o = Object.keys(hostPort).find(h => url.startsWith(h)); tried.push(o); const res = await fetch(url.replace(o, `http://127.0.0.1:${hostPort[o]}`)); return { status: res.status, bytes: async () => new Uint8Array(await res.arrayBuffer()) }; };
  const song14 = await core.openLinkSong({ deliver: deliverC, grant: r14.grant, txid: g14.txid, lockPriv: o14.lockPriv, fetchBytes: file => core.fetchSellerFile({ file, gateways: gws, fetch: viaLocal }) });
  check(Buffer.from(song14).equals(Buffer.from(SONG)), '⑭ song decrypts from keeper copy');
  const out14 = join(library, `${C.asset}-${short(g14.txid)}-keeper.mp3`); writeFileSync(out14, song14);
  // 키오스크도 꺼짐 → 돕기 컴퓨터
  await new Promise(r => kioskGw.srv.close(r)); tried.length = 0;
  const again = await core.fetchSellerFile({ file: deliverC.file, gateways: gws, fetch: viaLocal });
  check(again.length === cipherC.length && tried.at(-1) === 'https://helper.example', `⑭ helper served after kiosk off: ${tried}`);
  await new Promise(r => helperGw.srv.close(r));
  const line = core.keeperSummaryLine(core.keeperSummary(listB, beats, Math.floor(Date.now() / 1000)), Math.floor(Date.now() / 1000));
  step('⑭ seller desktop off → designated keeper (kiosk) serves the locked file over the gateway path → sha256 → unlock → Library; kiosk off → opt-in helper serves', { tx: short(g14.txid), order: gws, cid: short(cidC), saved: out14.split('/').slice(-2).join('/'), phoneLine: line });
  step('⑮ own-machine keeper (보관+자동 전달): opens bundle (door + song key) sealed to it → judges goods payment → grant under the same door → buyer unlocks', { tx: short(g14.txid), delivered: deliveredB, kioskOpensBundle: false });

  /* ── ⑯ 데스크탑 두 대(같은 앱 · 다른 데이터 폴더): 폰이 서명한 지정 → A(판매 창구)가 지정 글·꾸러미 → B(내 다른 컴퓨터, 보관+자동 전달)·K(키오스크, 보관만)가
         러스트 바퀴로 붙잡음 → A 꺼짐 → B 가 같은 창구로 열쇠 글 · 파일은 B/K 게이트웨이 → 손님이 엶 → A 가 다시 켜져도 한 번으로 셈 ── */
  const storeB = join(dir, 'app-b'), storeK = join(dir, 'app-k');
  for (const d of [storeB, storeK]) { (await import('node:fs')).mkdirSync(d, { recursive: true }); }
  writeFileSync(join(storeB, 'auto-deliver.json'), JSON.stringify({ on: true, changed: Date.now() }));
  writeFileSync(join(storeB, 'auto-deliver-inbox.json'), JSON.stringify({ items: [] }));
  const doorAt = async (home, cmd, ...rest) => JSON.parse((await execFileP(AD_DOOR, [cmd, ...rest], { env: { ...process.env, PLAYX_RAVEN_HOME: home, RV_HARNESS_RELAY: RELAY }, encoding: 'utf8', timeout: 120_000 })).stdout.trim().split('\n').pop());
  const B_SK = randomBytes(32).toString('hex'), K_SK = randomBytes(32).toString('hex');
  const B_PUB = core.publicKeyOf(unhex(B_SK)), K_PUB = core.publicKeyOf(unhex(K_SK));
  // 폰: 지정(보관+자동 전달 = 폰에 연결된 내 컴퓨터만 · 두 번째 확인) — 폰 연결 키 서명 → 판매 창구 컴퓨터 A
  const keepersMsg = core.signLinkKeepers({ v: 1, linkId: linked.linkId, entries: [{ pub: B_PUB, role: 'deliver', label: '집 맥' }, { pub: K_PUB, role: 'keep', label: 'N100' }], confirmDeliver: true, at: Math.floor(Date.now() / 1000) }, unhex(PHONE_SK));
  const kFile = join(dir, 'keepers-gift.json');
  writeFileSync(kFile, JSON.stringify(core.packLinkMessage(unhex(PHONE_SK), linked.desk, { t: 'keepers', s: keepersMsg })));
  await door('gift', DESK_SK, kFile);
  check(existsSync(join(store, 'keeper-designation.json')), '⑯ A stored the phone designation');
  const cidC16 = C.manifest.lock.files[0].cid, cipherC16 = pin.stored.get(cidC16);
  const dFile = join(dir, 'designate.json');
  writeFileSync(dFile, JSON.stringify({ files: [{ cid: cidC16, size: cipherC16.length }], mine: [{ asset: C.asset, title: C.asset, manifestCid: C.cid }] }));
  // 앱에서는 곡 열쇠가 러스트 lock-keys 에 있다(lock_secret_put) — 이 시험의 가짜 Rust(secrets 표)를 같은 자리에 옮겨 둔다.
  (await import('node:fs')).mkdirSync(join(store, 'lock-keys'), { recursive: true });
  writeFileSync(join(store, 'lock-keys', `s.${C.asset}.key`), secrets.get(`s.${C.asset}`), { mode: 0o600 });
  const pubd = await door('designate', dFile).catch(e => ({ error: String(e.stdout ?? e.message).slice(0, 300) }));
  check(pubd.published && pubd.bundles === 1, `⑯ A published list + bundle: ${JSON.stringify(pubd)}`);
  const kb = await doorAt(storeB, 'keeper-tick', B_SK), kk = await doorAt(storeK, 'keeper-tick', K_SK);
  check(kb.doors === 1 && kb.served.includes(cidC16) && kk.doors === 0 && kk.served.includes(cidC16), `⑯ keepers: B ${JSON.stringify(kb)} K ${JSON.stringify(kk)}`);
  check(existsSync(join(storeB, 'lock-keys', `door.${SELLER_PUB}.key`)) && !existsSync(join(storeK, 'lock-keys', `door.${SELLER_PUB}.key`)), '⑯ only B holds the door key');
  // A 꺼짐 → 손님이 물건 결제로 C 를 산다 → B 가 받고 판정하고 올린다
  deskOn = false;
  const g16 = await payGoods(C);
  const o16 = await core.prepareDeliverOrder({ asset: C.asset, txid: g16.txid, sellerPub: SELLER_PUB, sign: async m => core.signMessageForTest(m, g16.key) });
  const seen16 = [];
  const p16 = core.requestAndAwaitGrant(o16, { relay: buyerRelay, pollMs: 200, onState: s => seen16.push(s.stage) });
  const qB = join(storeB, 'auto-deliver-queue.json'), inB = join(storeB, 'auto-deliver-inbox.json');
  const storeOfB = { async load() { const st = existsSync(join(storeB, 'keeper-state.json')) ? JSON.parse(readFileSync(join(storeB, 'keeper-state.json'), 'utf8')) : {};
      return { on: true, queue: existsSync(qB) ? readFileSync(qB, 'utf8') : null, inbox: JSON.parse(readFileSync(inB, 'utf8')).items, products: [], handedMine: (st.doors ?? []).flatMap(d => d.mine ?? []) }; },
    async save(q) { writeFileSync(qB, JSON.stringify(q)); }, async drop(ids) { writeFileSync(inB, JSON.stringify({ items: JSON.parse(readFileSync(inB, 'utf8')).items.filter(x => !ids.includes(x.id)) })); },
    async note() {}, async notify() { return 0; } };
  const invokeB = async (cmd, a) => { if (cmd === 'lock_secret_get') { const f = join(storeB, 'lock-keys', `${a.name}.key`); return { hex: existsSync(f) ? readFileSync(f, 'utf8').trim() : null }; } return null; };
  const engineB = ad.autoDeliverEngine({ invoke: invokeB, store: storeOfB, fetch: async cid => SOLD.find(p => p.cid === cid)?.bytes ?? null, mine: () => [], txInfo, now: () => clock.t });
  const roundB = async () => { const a = await doorAt(storeB, 'tick'); later(); await engineB.tick(); const b = await doorAt(storeB, 'tick'); return { pulled: a.pulled, pushed: (a.pushed ?? 0) + (b.pushed ?? 0) }; };
  await wait(300); const rb1 = await roundB(); await mine(1); const rb2 = await roundB();
  const r16 = await Promise.race([p16, wait(20_000).then(() => { const q = existsSync(qB) ? JSON.parse(readFileSync(qB, 'utf8')).orders.map(o => ({ s: o.state, c: o.code, a: o.asset })) : null;
    throw new Error('⑯ 시간 끝 ' + JSON.stringify({ rb1, rb2, q, inbox: JSON.parse(readFileSync(inB, 'utf8')).items.length, seen16: [...new Set(seen16)], st: existsSync(join(storeB, 'keeper-state.json')) ? JSON.parse(readFileSync(join(storeB, 'keeper-state.json'), 'utf8')).doors?.length : null })); })]);
  check(rb1.pulled >= 1 && rb2.pushed >= 1, `⑯ B door: ${JSON.stringify([rb1, rb2])}`);
  // 손님: 받을 곳 = 판매자(꺼짐) → 지정 보관 컴퓨터 B·K(러스트 신호의 gw — 시험 주소) → sha256 → 열기
  const http16 = await import('node:http');
  const gwOf = async served => { const srv = http16.createServer((q, r) => { const m = /^\/ipfs\/([A-Za-z0-9]+)$/.exec(q.url ?? ''); if (!m || !served.includes(m[1])) { r.writeHead(404); r.end(); return; } r.writeHead(200); r.end(Buffer.from(cipherC16)); }); await new Promise(r => srv.listen(0, '127.0.0.1', r)); return srv; };
  const sB = await gwOf(kb.served), sK = await gwOf(kk.served);
  const ports16 = { 'https://mac-b.example': sB.address().port, 'https://kiosk.example': sK.address().port };
  const list16 = core.latestKeeperList((await buyerRelay.query([{ kinds: [core.KEEPER_LIST_KIND], authors: [SELLER_PUB] }])).events, SELLER_PUB);
  check(list16 && list16.files?.[0]?.cid === cidC16, '⑯ signed keeper list carries the file');
  const beats16 = [[B_PUB, 'https://mac-b.example'], [K_PUB, 'https://kiosk.example']].map(([pub, gw]) => ({ pub, beat: { v: 1, seller: SELLER_PUB, role: 'keep', gw, kept: 1, bytes: cipherC16.length, delivered: 0, at: Math.floor(Date.now() / 1000) } }));
  const gws16 = core.buyerGateways({ sellerGw: 'https://seller-a.example', list: list16, beats: beats16, cid: cidC16, now: Math.floor(Date.now() / 1000) });
  const tried16 = [];
  const song16 = await core.openLinkSong({ deliver: core.linkDeliverEntry({ asset: C.asset, lock: C.manifest.lock, cipher: cipherC16, door: SELLER_PUB }), grant: r16.grant, txid: g16.txid, lockPriv: o16.lockPriv,
    fetchBytes: file => core.fetchSellerFile({ file, gateways: gws16, fetch: async url => { const o = Object.keys(ports16).find(h => url.startsWith(h)); tried16.push(o ?? 'seller-a(off)'); if (!o) throw new Error('down'); const res = await fetch(url.replace(o, `http://127.0.0.1:${ports16[o]}`)); return { status: res.status, bytes: async () => new Uint8Array(await res.arrayBuffer()) }; } }) });
  check(Buffer.from(song16).equals(Buffer.from(SONG)), '⑯ song decrypts');
  for (const s of [sB, sK]) await new Promise(r => s.close(r));
  // A 다시 켬 → 같은 주문을 A 도 본다 → 손님 쪽 상태 글은 (창구, d) 하나 · 판매 집계는 한 번
  deskOn = true; await deskRound(); await deskRound();
  const dd = core.deliverD(g16.txid, o16.lockPub);
  const statuses = relayEvents.filter(e => e.kind === 31408 && e.pubkey === SELLER_PUB && e.tags.some(t => t[0] === 'd' && t[1] === dd));
  const qa = JSON.parse(readFileSync(qFile, 'utf8')).orders, qb = JSON.parse(readFileSync(qB, 'utf8')).orders;
  const counted = core.salesDedupe([qa, qb]).filter(o => o.txid === g16.txid);
  check(statuses.length === 1 && counted.length === 1 && counted[0].state === 'delivered', `⑯ exactly once: statuses ${statuses.length} counted ${counted.length}`);
  step('⑯ two desktops (separate data folders, real Rust): phone-signed designation → A publishes list+bundle → B (own, keep+deliver) & K (keep) pick up by Rust keeper tick → A off → B grants under the same door → file from B/K gateway → unlock → A back on: one status, counted once', {
    tx: short(g16.txid), stages: [...new Set(seen16)], bServed: kb.served.length, kServed: kk.served.length, tried: tried16, statusEvents: statuses.length, counted: counted.length });
  result = { ok: true, steps };
} catch (err) {
  result = { ok: false, error: String(err?.message ?? err).slice(0, 300), steps };
}
const end = await cleanup(result.ok ? 0 : 1);
console.log(JSON.stringify({ ...result, ...end }, null, 2));
process.exit(result.ok ? 0 : 1);
