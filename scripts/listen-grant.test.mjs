// 라비+ 듣기 사본(src/listen-grant.ts) — node, 네트워크 없음, 시험 키만. 가짜 Rust(invoke)·메모리 IPFS 로 엔진을 돌린다.
// + core 복사본 맞춤: song-sale-rules·product-sale-rules 확인 수 == 데스크탑 deliveryConfirmations · listen-grant 벡터 다시 열기.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

async function moduleAt(path) {
  const built = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
  return mod.exports;
}
const c = await moduleAt('scripts/fixtures/listen-grant-entry.ts');
const lg = await moduleAt('src/listen-grant.ts');
const key = label => Uint8Array.from(createHash('sha256').update(`ravenvault-test-only-fake-seed:${label}`).digest());
const hex = b => Buffer.from(b).toString('hex');
const counter = seed => { let n = seed; return len => Uint8Array.from({ length: len }, () => (n = (n * 1103515245 + 12345) & 0x7fffffff) & 255); };
const pubOf = k => c.publicKeyOf(k);
const NOW = 1_800_000_000;

/* 폰이 맡긴 상품 한 개(잠긴 곡) */
const sellerKey = key('ls-seller');
const { secp256k1 } = await import('@noble/curves/secp256k1');
const cpub = k => hex(secp256k1.getPublicKey(k, true));
const draft = { v: 1, kind: 'music', seller: cpub(sellerKey), payTo: c.sellerAddressOf(cpub(sellerKey)), title: '듣기 시험 곡', price: String(20n * 100_000_000n), media: [], feeBps: 100,
  feeSchedule: c.feeTrackHash(c.zeroFeeTrack(4_000_000)), rev: 0, id: null, prev: null };
const productId = c.productIdOf(draft), asset = c.productLockAsset(productId);
const K = c.newProductKey(counter(3));
const SONG = counter(5)(70_000);
const sealed = c.sealLockedFile({ key: K, asset, path: 'song.mp3', bytes: SONG, rng: counter(8) });
const SONG_CID = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
const lock = c.buildLockSection({ asset, key: K, files: [{ path: 'song.mp3', plainSize: sealed.plainSize, plainSha256: sealed.plainSha256, cid: SONG_CID }] });
const doc = c.signProductDocForTest(c.attachProductLock(draft, lock), sellerKey);
const products = [{ productId, doc: JSON.stringify(doc) }];

const door = key('ls-door'), listener = key('ls-listener'), issuer = key('ls-issuer-test-only');
const listenerPub = pubOf(listener), issuerPub = pubOf(issuer);

function rig({ on = true, inbox = [] } = {}) {
  const ipfs = new Map([[SONG_CID, sealed.cipher]]), published = [], dropped = [], keysHanded = [];
  let state = { on, inbox: [...inbox] };
  const invoke = async (cmd, a) => {
    if (cmd === 'listen_state') return { on: state.on, inbox: state.inbox };
    if (cmd === 'auto_deliver_state') return { products };
    if (cmd === 'listen_status_publish') { published.push(a); return true; }
    if (cmd === 'listen_inbox_drop') { dropped.push(...a.ids); state.inbox = state.inbox.filter(x => !a.ids.includes(x.id)); return a.ids.length; }
    throw new Error('unexpected ' + cmd);
  };
  let uploads = 0;
  const eng = lg.listenEngine({ invoke, issuers: [issuerPub], now: () => NOW * 1000, rng: counter(21),
    fetch: async cid => ipfs.get(cid) ?? null,
    upload: async (_n, bytes) => { uploads++; const cid = 'Qm' + createHash('sha256').update(bytes).digest('hex').slice(0, 44).replace(/[0-9]/g, 'z'); ipfs.set(cid, Uint8Array.from(bytes)); return cid; },
    productKey: async id => { assert.equal(id, productId); const k = Uint8Array.from(K); keysHanded.push(k); return k; } });
  return { eng, ipfs, published, dropped, keysHanded, uploads: () => uploads, setInbox: v => { state.inbox = v; } };
}
function request(n, pass) {
  const lp = c.newLockKeypair(() => key(`ls-lock-${n}`));
  const wrap = c.packListenRequest(listener, pubOf(door), { productId, pass, lockPub: lp.pub }, NOW);
  return { lp, item: { id: wrap.id, from: listenerPub, p: productId, pass, lp: lp.pub } };
}
const goodPass = c.makeRaviPlusPass(issuer, listenerPub, NOW + 86_400, NOW - 60);

test('꺼져 있으면 아무것도 안 한다', async () => {
  const r = rig({ on: false, inbox: [request(1, goodPass).item] });
  assert.deepEqual(await r.eng.tick(), { ran: false, published: 0 });
  assert.equal(r.published.length + r.uploads() + r.keysHanded.length, 0);
});

test('라비+ 손님: 하루 사본 한 번 · 허가로 사본을 끝까지 연다 · 산 곡 열쇠는 0 으로 지워짐', async () => {
  const a = request(2, goodPass), b = request(3, goodPass);
  const r = rig({ inbox: [a.item, b.item] });
  const t = await r.eng.tick();
  assert.deepEqual(t, { ran: true, published: 2 });
  assert.equal(r.uploads(), 1, '그날 사본은 한 번만');
  assert.deepEqual(r.dropped.sort(), [a.item.id, b.item.id].sort());
  assert.ok(r.keysHanded.every(k => k.every(x => x === 0)), '상품 열쇠 0');
  assert.equal(r.eng.cids().length, 1);
  for (const [i, who] of [a, b].entries()) {
    const p = r.published[i];
    const s = JSON.parse(p.json);
    assert.equal(s.s, 'listen'); assert.equal(p.buyer, listenerPub); assert.equal(p.exp, s.exp);
    assert.equal(c.canonicalJson(s), p.json);
    // Rust 가 하는 봉인을 core 로 흉내 → 손님이 연다
    const ev = c.sealListenStatus(door, listenerPub, s);
    const opened = c.openListenStatus(listener, pubOf(door), ev, { productId, lockPub: who.lp.pub });
    assert.equal(opened?.s, 'listen');
    const { key: Ks, copy } = c.openListenKey({ status: opened, lockPriv: who.lp.priv, nowSec: NOW });
    assert.notEqual(hex(Ks), hex(K), '산 곡 열쇠와 다른 열쇠');
    const h = c.listenHolder(copy);
    const cipher = r.ipfs.get(copy.file.cid);
    const plain = await c.decryptToMemory({ key: Ks, asset: h.asset, file: h.file, read: async (o, n) => cipher.slice(o, o + n) });
    assert.equal(hex(plain), hex(SONG), '듣기 사본 = 원곡');
    // 듣기 열쇠로 산 곡 파일은 못 연다
    await assert.rejects(c.decryptToMemory({ key: Ks, asset, file: lock.files[0], read: async (o, n) => sealed.cipher.slice(o, o + n) }));
  }
  // 같은 날 다음 바퀴: 새 요청이 와도 사본을 다시 만들지 않는다
  r.setInbox([request(4, goodPass).item]);
  await r.eng.tick();
  assert.equal(r.uploads(), 1);
});

test('이용권이 아니면 거절 · 사본을 만들지 않는다', async () => {
  const fake = c.makeRaviPlusPass(key('ls-not-issuer'), listenerPub, NOW + 86_400, NOW - 60);
  const r = rig({ inbox: [request(5, fake).item, request(6, { nope: 1 }).item] });
  await r.eng.tick();
  assert.equal(r.uploads(), 0); assert.equal(r.keysHanded.length, 0);
  assert.deepEqual(r.published.map(p => JSON.parse(p.json).code), ['not-plus', 'not-plus']);
  assert.ok(r.published.every(p => p.exp === p.at + 3600));
});

test('core 그대로: RAVI_PLUS_PASS_ISSUERS = 라비+ 서버 발급 열쇠 하나(12-06)', () => {
  assert.deepEqual([...c.RAVI_PLUS_PASS_ISSUERS], ['2b9188f2ee927be1a26cfdad23dc5ea37b71f7d385e144d01c15157f4c1f2133']);
});

test('wallet core 벡터(Rust 시험과 같은 파일)를 core 복사본이 연다', () => {
  const v = JSON.parse(readFileSync('core/media/listen-grant-vectors.json', 'utf8'));
  const doorSk = Uint8Array.from(Buffer.from(v.doorSecret, 'hex'));
  const req = c.openListenRequest(doorSk, v.requestWrap);
  assert.equal(req.from, v.listenerPub); assert.equal(req.lockPub, v.lockPub);
  assert.equal(c.listenD(v.productId, v.lockPub), v.d);
  for (const s of v.statuses) {
    const ev = c.sealListenStatus(doorSk, v.listenerPub, JSON.parse(s.json), Uint8Array.from(Buffer.from(v.nonce, 'hex')));
    assert.deepEqual([ev.id, ev.content, ev.tags], [s.event.id, s.event.content, s.event.tags]);   // 서명은 보조 난수라 다를 수 있다
  }
});

test('확인 수 한 규칙: 데스크탑 deliveryConfirmations == product/song-sale-rules', () => {
  const RVN = 100_000_000n;
  for (const p of [0n, 1n, 10_000n * RVN, 10_000n * RVN + 1n, 50_000n * RVN, -5n, '0', '1000000000000', 'abc', '', '12.5']) {
    assert.equal(c.deliveryConfirmations(p), c.productDeliveryConfirmations(p), String(p));
    assert.equal(c.songDeliveryConfirmations(p), c.productDeliveryConfirmations(p));
  }
});

test('core 복사본은 지갑 저장소와 같은 바이트(고정 sha256)', () => {
  const pins = JSON.parse(readFileSync('core/media/vendor-sha256.json', 'utf8'));
  for (const [f, h] of Object.entries(pins)) assert.equal(createHash('sha256').update(readFileSync(f)).digest('hex'), h, f);
});

test('돈·서명 명령이 없다 · 화면 금지어 없음', () => {
  const src = readFileSync('src/listen-grant.ts', 'utf8');
  for (const bad of ['send_rvn', 'send_asset', 'sign_message', 'btc_send', 'pay_order', 'wallet_send']) assert.ok(!src.includes(bad), bad);
  const html = readFileSync('index.html', 'utf8');
  const card = html.slice(html.indexOf('id="ls-on"') - 200, html.indexOf('id="ls-what"') + 400);
  for (const w of ['스트리밍', 'Suno', '수노', '당근', '보장', '보호', '안심', '보관']) assert.ok(!card.includes(w) && !Object.values(lg.LISTEN_COPY_TEXT).join().includes(w), w);
  assert.equal(lg.LISTEN_COPY_TEXT.toggle, '라비+ 손님에게 하루짜리 듣기 사본 내주기');
});
