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
async function cleanup(code) {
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
  result = { ok: true, steps };
} catch (err) {
  result = { ok: false, error: String(err?.message ?? err).slice(0, 300), steps };
}
const end = await cleanup(result.ok ? 0 : 1);
console.log(JSON.stringify({ ...result, ...end }, null, 2));
process.exit(result.ok ? 0 : 1);
