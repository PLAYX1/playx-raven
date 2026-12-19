// 라비+ 듣기 — 사본은 요청 온 곡만 그날 첫 요청 때 만든다. 8MB 곡도 첫 요청 → 허가 1~3초 안 · 폰의 8초(core LISTEN_WAIT_MS) 안.
// + 이 컴퓨터에서 올린 곡도 대상 · 하루 상한 · 날이 바뀌면 지움.
// node, 네트워크 없음, 시험 키만. 가짜 Rust(invoke) · 메모리 IPFS · 메모리 릴레이(Rust 실시간 구독 흉내: 겉봉이 오면 곧바로 받은 칸 + listen-tick).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

globalThis.navigator ??= { language: 'ko' };   // lock-ui 가 화면 말(i18n)을 쓴다

async function moduleAt(path) {
  const built = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
  return mod.exports;
}
const c = await moduleAt('scripts/fixtures/listen-grant-entry.ts');
const lg = await moduleAt('src/listen-grant.ts');
const ad = await moduleAt('scripts/fixtures/auto-deliver-entry.ts');
const ui = await moduleAt('src/lock-ui.ts');
const key = label => Uint8Array.from(createHash('sha256').update(`ravenvault-test-only-fake-seed:${label}`).digest());
const hex = b => Buffer.from(b).toString('hex');
const counter = seed => { let n = seed; return len => Uint8Array.from({ length: len }, () => (n = (n * 1103515245 + 12345) & 0x7fffffff) & 255); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

/* ── 폰이 맡긴 상품 한 개 ── */
const sellerKey = key('rt-seller');
const { secp256k1 } = await import('@noble/curves/secp256k1');
const cpub = k => hex(secp256k1.getPublicKey(k, true));
const draft = { v: 1, kind: 'music', seller: cpub(sellerKey), payTo: c.sellerAddressOf(cpub(sellerKey)), title: '실시간 시험 곡', price: String(20n * 100_000_000n), media: [], feeBps: 100,
  feeSchedule: c.feeTrackHash(c.zeroFeeTrack(4_000_000)), rev: 0, id: null, prev: null };
const productId = c.productIdOf(draft), asset = c.productLockAsset(productId);
const K = c.newProductKey(counter(3)), SONG = counter(5)(8 * 1024 * 1024);   // 실제 곡 크기(8MB) — 진짜 암호
const sealed = c.sealLockedFile({ key: K, asset, path: 'song.mp3', bytes: SONG, rng: counter(8) });
const SONG_CID = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
const lock = c.buildLockSection({ asset, key: K, files: [{ path: 'song.mp3', plainSize: sealed.plainSize, plainSha256: sealed.plainSha256, cid: SONG_CID }] });
const products = [{ productId, doc: JSON.stringify(c.signProductDocForTest(c.attachProductLock(draft, lock), sellerKey)) }];

/* ── 이 컴퓨터에서 올린 곡(매니페스트 · 열쇠 s.<자산>) ── */
const secrets = new Map();
const secInvoke = async (cmd, a) => {
  if (cmd === 'lock_secret_get') return { hex: secrets.get(a.name) ?? null };
  if (cmd === 'lock_secret_put') { secrets.set(a.name, a.hex); return { ok: true }; }
  throw new Error('unexpected ' + cmd);
};
const MP3 = n => { const b = Uint8Array.from({ length: n }, (_, i) => (i * 29 + 11) & 255); b.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 0xff, 0xfb]); return b; };
const DESK_ASSET = 'RV.M.LISTEN_DESK', DESK_SONG = MP3(80_000);
const prep = await ui.lockedInputFor(secInvoke, { type: 'music', asset: DESK_ASSET, title: '데스크탑에서 올린 곡', description: '', priceAtoms: String(20n * 100_000_000n),
  files: [{ path: 'song.mp3', bytes: DESK_SONG, mime: 'audio/mpeg' }], creatorAddress: ad.addressOf(key('rt-desk-creator')), receivingAddress: 'RCJPGkCQi5NpBgtj8qkjGcSugfWRa3iQiS',
  details: { previewFile: null, previewStartMs: null, previewEndMs: null }, now: new Date('2026-12-05T00:00:00Z') });
const pin = new ad.MockPinAdapter();
const pub = await ad.legacyManifestForTest(prep.input, pin, async (_a, m) => ad.signMessageForTest(m, key('rt-desk-creator')));
const MANIFEST_CID = 'Qm' + 'L'.repeat(44);
const MINE = [{ asset: DESK_ASSET, title: '데스크탑에서 올린 곡', manifestCid: MANIFEST_CID }];

const door = key('rt-door'), doorPub = c.publicKeyOf(door), listener = key('rt-listener'), listenerPub = c.publicKeyOf(listener), issuer = key('rt-issuer-test-only');
const goodPass = c.makeRaviPlusPass(issuer, listenerPub, NOW + 86_400, NOW - 60);

function rig({ publishDelay = 0, mine = [], copiesPerDay, now, jsonInvoke = false } = {}) {
  const ipfs = new Map([[SONG_CID, sealed.cipher], [MANIFEST_CID, pub.manifestBytes], ...pin.stored]);
  const published = [], state = { on: true, inbox: [] };
  let uploads = 0, onPublish = null;
  const invoke = async (cmd, a) => {
    if (cmd === 'listen_state') return { on: state.on, inbox: [...state.inbox] };
    if (cmd === 'auto_deliver_state') return { products };
    if (cmd === 'lock_secret_get') return a.name === `p.${productId}` ? { hex: hex(K) } : secInvoke(cmd, a);
    if (cmd === 'listen_status_publish') { if (publishDelay) await sleep(publishDelay); published.push(a); onPublish?.(a); return true; }
    if (cmd === 'listen_inbox_drop') { state.inbox = state.inbox.filter(x => !a.ids.includes(x.id)); return a.ids.length; }
    throw new Error('unexpected ' + cmd);
  };
  const eng = lg.listenEngine({ invoke, issuers: [c.publicKeyOf(issuer)], rng: counter(21), mine: () => mine, copiesPerDay, now,
    fetch: async cid => ipfs.get(cid) ?? null,
    upload: async (_n, bytes) => { uploads++; if (jsonInvoke) bytes = Uint8Array.from(JSON.parse(JSON.stringify({ file: { name: _n, bytes: Array.from(bytes) } })).file.bytes);   // 실제 ipfs_add_file 은 tauri invoke JSON 배열로 넘긴다 — 그 비용까지
    const cid = 'Qm' + createHash('sha256').update(bytes).digest('hex').slice(0, 44).replace(/[0-9]/g, 'z'); ipfs.set(cid, Uint8Array.from(bytes)); return cid; } });
  return { eng, ipfs, published, state, uploads: () => uploads, set onPublish(f) { onPublish = f; } };
}
function request(n, pid = productId) {
  const lp = c.newLockKeypair(() => key(`rt-lock-${n}`));
  const wrap = c.packListenRequest(listener, doorPub, { productId: pid, pass: goodPass, lockPub: lp.pub }, NOW);
  return { lp, wrap, item: { id: wrap.id, from: listenerPub, p: pid, pass: goodPass, lp: lp.pub } };
}
async function openCopy(r, p, lp, pid) {
  const s = JSON.parse(p.json);
  const opened = c.openListenStatus(listener, doorPub, c.sealListenStatus(door, listenerPub, s), { productId: pid, lockPub: lp.pub });
  assert.equal(opened?.s, 'listen');
  const { key: Ks, copy } = c.openListenKey({ status: opened, lockPriv: lp.priv, nowSec: NOW });
  const h = c.listenHolder(copy), cipher = r.ipfs.get(copy.file.cid);
  return c.decryptToMemory({ key: Ks, asset: h.asset, file: h.file, read: async (o, n) => cipher.slice(o, o + n) });
}

test('첫 요청에 그 곡만 만든다(8MB · 진짜 암호): 요청 → 허가 1~3초 안 · 같은 날 두 번째는 다시 안 만듦', async () => {
  const r = rig({ mine: MINE, jsonInvoke: true });
  assert.equal(r.eng.status().copies, 0, '켜 두기만 해서는 아무 사본도 안 만듦');
  const a = request(1);
  r.state.inbox.push(a.item);
  const t0 = performance.now();
  assert.deepEqual(await r.eng.tick(), { ran: true, published: 1 });
  const ms = performance.now() - t0;
  console.log(`# 첫 요청(사본 없음, 8MB · invoke JSON 비용 포함, IPFS 쓰기·읽기 제외) → 허가 올리기: ${ms.toFixed(0)}ms`);
  assert.ok(ms < 3000, `${ms}ms`);
  assert.equal(r.uploads(), 1); assert.equal(r.eng.status().copies, 1, '요청 온 곡 하나만(데스크탑 곡은 안 만듦)');
  assert.equal(hex(await openCopy(r, r.published[0], a.lp, productId)), hex(SONG));
  const b = request(2);
  r.state.inbox.push(b.item);
  const t1 = performance.now();
  await r.eng.tick();
  console.log(`# 같은 날 두 번째 요청 → 허가: ${(performance.now() - t1).toFixed(1)}ms`);
  assert.equal(r.uploads(), 1, '같은 날 다시 안 만듦');
});

test('만드는 중에 같은 곡 요청이 또 오면(listen-tick) 하나를 같이 쓴다 · 겹쳐 돌지 않는다', async () => {
  const r = rig({ publishDelay: 150 });
  const a = request(2), b = request(3);
  r.state.inbox.push(a.item);
  const first = r.eng.tick();
  await sleep(40);
  r.state.inbox.push(b.item);
  assert.deepEqual(await r.eng.tick(), { ran: false, published: 0 }, '겹쳐 돌지 않음');
  assert.deepEqual(await first, { ran: true, published: 2 });
  assert.deepEqual(r.published.map(p => p.lockPub), [a.lp.pub, b.lp.pub]);
  assert.equal(r.uploads(), 1, '같은 곡 사본 하나');
});

test('이용권이 틀리면 사본을 만들지 않고 거절 · 하루 상한을 넘으면 「붐빔」 · 날이 바뀌면 지우고 새 요청 때 새로', async () => {
  const r = rig({ mine: MINE, copiesPerDay: 1 });
  const fake = c.makeRaviPlusPass(key('not-issuer'), listenerPub, NOW + 86_400, NOW - 60);
  const lp0 = c.newLockKeypair(() => key('rt-lock-fake'));
  r.state.inbox.push({ id: 'f'.repeat(64), from: listenerPub, p: productId, pass: fake, lp: lp0.pub });
  await r.eng.tick();
  assert.equal(JSON.parse(r.published[0].json).code, 'not-plus'); assert.equal(r.uploads(), 0, '이용권이 틀리면 안 만듦');
  const pid = lg.listenProductId(DESK_ASSET);
  r.state.inbox.push(request(10).item, request(11, pid).item);
  await r.eng.tick();
  assert.deepEqual(r.published.slice(1).map(p => JSON.parse(p.json).s + ':' + (JSON.parse(p.json).code ?? '')), ['listen:', 'refused:busy'], '상한 1 → 둘째 곡은 붐빔');
  assert.equal(r.uploads(), 1);
  // 다음 날
  let t = Date.now();
  const next = rig({ now: () => t });
  next.state.inbox.push(request(12).item);
  await next.eng.tick();
  assert.equal(next.eng.status().copies, 1);
  t += 86_400_000;
  next.state.inbox.length = 0;
  await next.eng.tick();
  assert.equal(next.eng.status().copies, 0, '날이 바뀌면 사본 열쇠를 지운다');
});

test('데스크탑에서 올린 곡(매니페스트 · s.<자산> 열쇠)도 요청이 오면 듣기 사본 — 상품 ID = 지갑 songOrderProductId 규칙', async () => {
  const pid = createHash('sha256').update(`rv-song-link:1\n${DESK_ASSET}`).digest('hex');
  assert.equal(lg.listenProductId(DESK_ASSET), pid);
  assert.equal(lg.listenProductId('RVP1:' + 'd'.repeat(64)), 'd'.repeat(64));
  assert.equal(lg.listenProductId('e'.repeat(64)), 'e'.repeat(64));
  assert.notEqual(lg.listenProductId('RV.M.A'), lg.listenProductId('RV.M.B'));
  const r = rig({ mine: MINE });
  const a = request(4, pid);
  r.state.inbox.push(a.item);
  await r.eng.tick();
  assert.equal(JSON.parse(r.published[0].json).s, 'listen');
  assert.equal(hex(await openCopy(r, r.published[0], a.lp, pid)), hex(DESK_SONG), '듣기 사본 = 데스크탑 곡 원본');
  // 자산 이름이 매니페스트와 다르면 대상 아님(거절 = 미리듣기)
  const bad = rig({ mine: [{ asset: 'RV.M.OTHER', manifestCid: MANIFEST_CID }] });
  const b = request(5, lg.listenProductId('RV.M.OTHER'));
  bad.state.inbox.push(b.item);
  await bad.eng.tick();
  assert.equal(JSON.parse(bad.published[0].json).s, 'refused');
});

test('끝까지(core requestListen ↔ 엔진, 사본 없는 첫 요청): 실시간 받기면 폰의 8초 안에 허가', async () => {
  const r = rig();
  const events = [];
  const relay = {
    async publish(ev) {
      events.push(ev);
      // Rust listen_door 실시간 구독 흉내: 내 창구로 온 겉봉 → 받은 칸 → listen-tick(듣기 단계만)
      if (ev.kind === 1059 && ev.tags.some(t => t[0] === 'p' && t[1] === doorPub)) {
        const req = c.openListenRequest(door, ev);
        if (req) { r.state.inbox.push({ id: req.wrapId, from: req.from, p: req.productId, pass: req.pass, lp: req.lockPub }); setTimeout(() => { void r.eng.tick(); }, 5); }
      }
      return [{ ok: true }];
    },
    async query(filters) {
      const f = filters[0];
      return { events: events.filter(e => f.kinds.includes(e.kind) && (!f.authors || f.authors.includes(e.pubkey)) && (!f['#d'] || e.tags.some(t => t[0] === 'd' && f['#d'].includes(t[1])))) };
    },
  };
  // Rust listen_status_publish 흉내: 창구 열쇠로 봉인해 릴레이에
  r.onPublish = a => { events.push(c.sealListenStatus(door, a.buyer, JSON.parse(a.json))); };
  const lp = c.newLockKeypair(() => key('rt-lock-e2e'));
  const t0 = Date.now();
  const out = await c.requestListen({ listenerSecret: listener, doorPub, productId, pass: goodPass, lockPub: lp.pub, relay });
  const ms = Date.now() - t0;
  console.log(`# 폰 요청 → 허가 받음(끝까지 · 사본 없는 첫 요청 8MB): ${ms}ms (한도 ${c.LISTEN_WAIT_MS}ms)`);
  assert.equal(out.kind, 'listen');
  assert.ok(ms < c.LISTEN_WAIT_MS, `${ms}ms`);
  const { key: Ks, copy } = c.openListenKey({ status: out.status, lockPriv: lp.priv, nowSec: Math.floor(Date.now() / 1000) });
  const h = c.listenHolder(copy), cipher = r.ipfs.get(copy.file.cid);
  assert.equal(hex(await c.decryptToMemory({ key: Ks, asset: h.asset, file: h.file, read: async (o, n) => cipher.slice(o, o + n) })), hex(SONG));
});
