// 「자고 있어도 팔기」 판매 창구(src/auto-deliver.ts) — node, 크롬·네트워크 없음, 시험 키만.
// 엔진을 가짜 Rust 저장소(글자 그대로 저장 — 다시 켜기 흉내)·가짜 노드로 돌린다: 1확인 전달 · 이용료 없는 결제 거절 · 중간에 꺼져도 두 번 안 줌/안 빠뜨림 ·
// 잠긴 앱은 쉬는 중 · 폰 요약. 알려진 답 벡터(lock-vectors.json · auto-deliver-vectors.json)를 데스크탑 복사본으로 다시 만든다.
// 실제 체인(regtest)으로 끝까지 하는 것은 scripts/regtest-auto-deliver.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
globalThis.navigator ??= { language: 'ko' };   // 노드 20 에는 navigator 가 없다(i18n 이 읽는다)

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
const RVN = 100_000_000n;

/* ── 시험 상품 하나(잠긴 곡 · 20 RVN) ── */
const SELLER_KEY = unhex('5a'.repeat(32));
const RECEIVING = 'RCJPGkCQi5NpBgtj8qkjGcSugfWRa3iQiS';
const MP3 = n => { const b = Uint8Array.from({ length: n }, (_, i) => (i * 29 + 11) & 255); b.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 0xff, 0xfb]); return b; };
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const ASSET = 'RV.M.AUTO_SONG', PRICE = 20n * RVN;
function fakeSecrets() {
  const secrets = new Map();
  const invoke = async (cmd, args) => {
    if (cmd === 'lock_secret_get') return { hex: secrets.get(args.name) ?? null };
    if (cmd === 'lock_secret_put') { secrets.set(args.name, args.hex); return { ok: true }; }
    throw new Error('unexpected ' + cmd);
  };
  return { secrets, invoke };
}
const sec = fakeSecrets();
const prep = await ui.lockedInputFor(sec.invoke, { type: 'music', asset: ASSET, title: '밤에 팔린 노래', description: '', priceAtoms: String(PRICE),
  files: [{ path: 'song.mp3', bytes: MP3(90_000), mime: 'audio/mpeg' }, { path: 'cover.png', bytes: PNG, mime: 'image/png', role: 'cover' }],
  creatorAddress: core.addressOf(SELLER_KEY), receivingAddress: RECEIVING, details: { previewFile: null, previewStartMs: null, previewEndMs: null }, now: new Date('2026-12-05T00:00:00Z') });
const pub = await core.legacyManifestForTest(prep.input, new core.MockPinAdapter(), async (_a, m) => core.signMessageForTest(m, SELLER_KEY));
const MANIFEST_CID = 'Qm' + 'M'.repeat(44);
const MINE = [{ asset: ASSET, title: '밤에 팔린 노래', manifestCid: MANIFEST_CID }];
assert.ok(pub.manifest.lock, 'locked manifest');

/* ── 구매자 · 결제 거래 ── */
const memo = () => { const id = Buffer.from(core.bondedItemId(ASSET)); const g = core.OPEN_MARKET_GAME_INDEX; const b = Buffer.from([0x52, 0x56, 0x44, 0x50, 3, g >> 8, g & 255, 1, id.length, ...id, 0, 0]); return '6a' + b.length.toString(16).padStart(2, '0') + b.toString('hex'); };
function buyer(n, opts = {}) {
  const key = unhex(n.toString(16).padStart(2, '0').repeat(32));
  const payer = core.addressOf(key);
  const txid = (n.toString(16).padStart(2, '0')).repeat(32);
  const lock = core.newLockKeypair();
  const fee = core.ownerFeeAtoms(PRICE);
  const outputs = [{ atoms: String(PRICE - fee), scriptHex: core.p2pkhScriptHex(RECEIVING) }];
  if (!opts.noFee) outputs.push({ atoms: String(fee), scriptHex: core.OWNER_FEE_SCRIPT });
  outputs.push({ atoms: '0', scriptHex: memo() }, { atoms: '777', scriptHex: core.p2pkhScriptHex(payer) });
  return { key, payer, txid, lock, tx: conf => ({ txid, confirmations: conf, blockHeight: conf ? 100 : null, inputAddresses: [payer], outputs }),
    request: () => core.createLockRequest({ asset: ASSET, txid, lockPub: lock.pub, at: 1_796_000_000, sign: async m => core.signMessageForTest(m, key) }) };
}

/** 가짜 Rust(auto_deliver.rs): 대기열은 **글자**로만 둔다 — 새 엔진이 같은 글자를 읽는 것이 「다시 켜기」. */
function fakeRust() {
  const s = { on: false, queue: null, inbox: [], notes: [], notifies: [], saves: 0, failAfter: Infinity };
  const store = {
    async load() { return { on: s.on, queue: s.queue, inbox: s.inbox.map(x => ({ ...x })) }; },
    async save(q) { if (s.saves++ >= s.failAfter) throw new Error('전원이 꺼졌다'); s.queue = JSON.stringify(q); },
    async drop(ids) { s.inbox = s.inbox.filter(x => !ids.includes(x.id)); },
    async note(line) { s.notes.push(line); },
    async notify(sum) { s.notifies.push(sum); return 1; },
  };
  const post = text => { const id = createHash('sha256').update(text.trim()).digest('hex'); if (!s.inbox.some(x => x.id === id)) s.inbox.push({ id, text, at: 0 }); return id; };
  return { s, store, post };
}

function engineOf(rust, chain, clock, over = {}) {
  return ad.autoDeliverEngine({ invoke: async () => { throw new Error('no invoke in this test'); }, store: rust.store, fetch: async cid => cid === MANIFEST_CID ? pub.manifestBytes : null,
    mine: () => MINE, txInfo: async txid => chain.get(txid)?.() ?? null, productKey: async asset => { const h = sec.secrets.get(`s.${asset}`); return h ? unhex(h) : null; },
    now: () => clock.t, ...over });
}
const grantOf = (rust, b) => JSON.parse(rust.s.queue).orders.find(o => o.txid === b.txid && o.lockPub === b.lock.pub);

test('밤새 판매: 0확인 기다림 → 1확인에 전달(20 RVN ≤ 10,000) · 이용료 없는 결제는 이유를 남기고 안 준다 · 구매자가 열어 K 를 얻는다', async () => {
  const rust = fakeRust(), clock = { t: 1_000_000 }, chain = new Map();
  const A = buyer(0x41), B = buyer(0x42, { noFee: true });
  chain.set(A.txid, () => A.tx(0)); chain.set(B.txid, () => B.tx(0));
  const e = engineOf(rust, chain, clock);
  assert.equal((await e.tick()).ran, false, 'off = does nothing');
  rust.s.on = true;
  rust.post(await A.request()); rust.post(await B.request());
  let r = await e.tick();
  assert.equal(r.ran, true);
  assert.equal(rust.s.inbox.length, 0, 'inbox moved into the queue');
  assert.equal(grantOf(rust, A).state, 'waiting'); assert.equal(grantOf(rust, A).code, 'confirmations'); assert.equal(grantOf(rust, A).need, 1);
  assert.equal(grantOf(rust, B).state, 'refused'); assert.equal(grantOf(rust, B).code, 'fee-missing');
  assert.match(ad.AUTO_COPY.rules, /이용료\(1%\) 출력/);
  assert.ok(e.status().recent.some(x => /이용료\(1%\) 출력이 없어요/.test(x.reason)), 'why is shown');
  chain.set(A.txid, () => A.tx(1));
  r = await e.tick();
  assert.equal(r.delivered, 0, 'not due yet (60s poll)');
  clock.t += 61_000;
  r = await e.tick();
  assert.equal(r.delivered, 1);
  const a = grantOf(rust, A);
  assert.equal(a.state, 'delivered'); assert.match(a.grant, /^RVLG1\./); assert.equal(a.sellerAtoms, String(PRICE - core.ownerFeeAtoms(PRICE)));
  const K = core.openLockGrant({ grantText: a.grant, manifest: pub.manifest, txid: A.txid, lockPriv: A.lock.priv });
  assert.equal(core.lockKeyId(ASSET, K), pub.manifest.lock.keyId, 'buyer opens the real product key');
  assert.ok(rust.s.notes.some(n => n.kind === 'delivered') && rust.s.notes.some(n => n.kind === 'refused' && n.code === 'fee-missing'));
  assert.ok(!JSON.stringify(rust.s.notes).includes('RVLG1') && !JSON.stringify(rust.s.notes).includes('RVLQ1'), 'log has no grant/request text');
  // 폰 알림은 바뀐 뒤 2분 간격으로 몰아 보낸다(한 바퀴 더).
  clock.t += 120_000; await e.tick();
  const last = rust.s.notifies.at(-1);
  assert.deepEqual([last.sold, last.delivered, last.waiting, last.problems], [1, 1, 0, 1]);
  assert.equal(ad.statusLine(e.status(), clock.t + 60_000), '파일 보내기 켜짐 · 마지막 확인 1분 전');
  assert.equal(last.checked, clock.t);
  assert.match(e.summaryLine(), /^1곡 팔림 · 전부 전달됨 · 1건 못 줌\(이유 확인\) · \+19\.8 RVN$/);
});

test('중간에 꺼져도: 두 번 주지 않고 빠뜨리지 않는다 · 같은 요청을 다시 보내도 주문은 하나 · 이미 준 열쇠 글은 그대로', async () => {
  const rust = fakeRust(), clock = { t: 5_000_000 }, chain = new Map();
  rust.s.on = true;
  const buyers = [buyer(0x51), buyer(0x52), buyer(0x53)];
  for (const b of buyers) { chain.set(b.txid, () => b.tx(3)); rust.post(await b.request()); }
  // 첫 엔진: 받은 요청 옮기기(저장 1) + 첫 주문 처리(저장 2) 뒤 전원이 나간다.
  rust.s.failAfter = 2;
  await assert.rejects(() => engineOf(rust, chain, clock).tick(), /전원/);
  const mid = JSON.parse(rust.s.queue);
  assert.equal(mid.orders.length, 3); assert.equal(mid.orders.filter(o => o.state === 'delivered').length, 1, 'exactly one was written before the crash');
  const firstGrant = mid.orders.find(o => o.state === 'delivered').grant;
  // 다시 켬(새 엔진 · 같은 저장 글자). 같은 요청이 문으로 또 와도 주문은 늘지 않는다.
  rust.s.failAfter = Infinity;
  rust.post(await buyers[0].request());
  const e2 = engineOf(rust, chain, clock);
  const r = await e2.tick();
  assert.equal(r.delivered, 2, 'the two left are delivered after restart');
  const q = JSON.parse(rust.s.queue);
  assert.equal(q.orders.length, 3, 'no duplicate order');
  assert.ok(q.orders.every(o => o.state === 'delivered'));
  assert.equal(q.orders.find(o => o.grant === firstGrant)?.state, 'delivered', 'the grant written before the crash is unchanged');
  assert.equal(q.ledger.length, 3);
  // 몇 번을 더 돌아도 바뀌지 않는다.
  const snap = rust.s.queue;
  clock.t += 3_600_000; await e2.tick(); await engineOf(rust, chain, clock).tick();
  assert.deepEqual(JSON.parse(rust.s.queue).orders.map(o => o.grant), JSON.parse(snap).orders.map(o => o.grant));
  // 각 구매자가 자기 열쇠로 연다.
  for (const b of buyers) assert.equal(core.lockKeyId(ASSET, core.openLockGrant({ grantText: grantOf(rust, b).grant, manifest: pub.manifest, txid: b.txid, lockPriv: b.lock.priv })), pub.manifest.lock.keyId);
});

test('노드·열쇠·잠금 문제는 거절이 아니라 다시 시도 · 잠긴 앱은 「쉬는 중」', async () => {
  const rust = fakeRust(), clock = { t: 9_000_000 }, chain = new Map();
  rust.s.on = true;
  const C = buyer(0x61);
  rust.post(await C.request());
  // 잠긴 앱: 열쇠 읽기 거부
  const lockedEngine = engineOf(rust, chain, clock, { productKey: async () => { throw new Error('지갑이 잠겨 있어요. 잠금을 푼 뒤 다시 해 주세요.'); } });
  await lockedEngine.tick();
  assert.equal(grantOf(rust, C).state, 'waiting'); assert.equal(grantOf(rust, C).code, 'app-locked');
  assert.equal(lockedEngine.status().locked, true);
  assert.equal(ad.statusLine(lockedEngine.status(), clock.t), '파일 보내기 쉬는 중(앱 잠김)');
  // 열쇠가 이 컴퓨터에 없음 → 판매자 쪽 문제(천천히 다시) · 거래 없음 → 기다림
  clock.t += 3_600_000;
  await engineOf(rust, chain, clock, { productKey: async () => null }).tick();
  assert.equal(grantOf(rust, C).state, 'waiting'); assert.equal(grantOf(rust, C).code, 'key-missing');
  clock.t += 3_600_000;
  await engineOf(rust, chain, clock).tick();
  assert.equal(grantOf(rust, C).code, 'tx-missing');
  chain.set(C.txid, () => C.tx(1));
  clock.t += 3_600_000;
  await engineOf(rust, chain, clock).tick();
  assert.equal(grantOf(rust, C).state, 'delivered', 'delivered once the problems clear');
  // 내 상품이 아닌 요청은 못 줌
  const other = await core.createLockRequest({ asset: 'RV.M.NOT_MINE', txid: 'ee'.repeat(32), lockPub: core.newLockKeypair().pub, at: 1, sign: async m => core.signMessageForTest(m, unhex('77'.repeat(32))) });
  rust.post(other);
  await engineOf(rust, chain, clock).tick();
  assert.equal(JSON.parse(rust.s.queue).orders.find(o => o.asset === 'RV.M.NOT_MINE').code, 'not-mine');
});

test('알려진 답: 데스크탑 복사본 lock.ts 가 지갑 벡터(lock-vectors.json)와 자동 전달 벡터(auto-deliver-vectors.json)를 바이트 그대로 다시 만든다', async () => {
  const V = JSON.parse(readFileSync('core/creator/lock-vectors.json', 'utf8'));
  const K = unhex(V.key);
  assert.equal(core.lockKeyId(V.asset, K), V.keyId);
  assert.equal(hex(core.fileKeyOf(K, V.asset, V.path)), V.fileKey);
  for (const c of V.chunks) {
    const bytes = Uint8Array.from({ length: c.plainLen }, (_, i) => (i * c.mul + c.add) & 255);
    let n = 0;
    const sealed = core.sealLockedFile({ key: K, asset: V.asset, path: V.path, bytes, rng: len => new Uint8Array(len).fill(0xa0 + n++) });
    assert.equal(sealed.plainSha256, c.plainSha256); assert.equal(sealed.cipher.length, c.cipherLen);
    if (c.cipherHex) assert.equal(hex(sealed.cipher), c.cipherHex);
  }
  const g = V.grant, seq = [unhex(g.ephPriv), unhex(g.nonce)]; let i = 0;
  const holder = { asset: V.asset, lock: { keyId: V.keyId } };
  assert.equal(core.createLockGrant({ manifest: holder, key: K, request: { asset: V.asset, txid: g.txid, lockPub: hex(core.x25519Pub(unhex(g.lockPriv))) }, rng: () => seq[i++] }), g.text);
  assert.equal(hex(core.openLockGrant({ grantText: g.text, manifest: holder, txid: g.txid, lockPriv: unhex(g.lockPriv) })), V.key);
  assert.equal(core.lockRequestMessage({ asset: V.asset, txid: g.txid, lockPub: g.lockPub, at: 1790000000 }), V.requestMessage);

  const A = JSON.parse(readFileSync('core/creator/auto-deliver-vectors.json', 'utf8'));
  const req = await core.createLockRequest({ asset: A.asset, txid: A.txid, lockPub: A.lockPub, at: A.at, sign: async m => core.signMessageForTest(m, unhex(A.buyerPriv)) });
  assert.equal(req, A.request, 'request signature (RFC6979) vector');
  assert.equal(core.autoOrderId(A.asset, A.txid, A.lockPub), A.orderId);
  const m = { asset: A.asset, lock: { keyId: A.keyId }, price: { atoms: String(5n * RVN) }, creator: { receivingAddress: A.seller } };
  const fee = core.ownerFeeAtoms(5n * RVN);
  const tx = { txid: A.txid, confirmations: 1, blockHeight: 1, inputAddresses: [A.payer], outputs: [
    { atoms: String(5n * RVN - fee), scriptHex: core.p2pkhScriptHex(A.seller) }, { atoms: String(fee), scriptHex: A.ownerFeeScript }, { atoms: '0', scriptHex: A.memo }] };
  const s2 = [unhex(A.ephPriv), unhex(A.nonce)]; let j = 0;
  const v = core.processLockRequest({ requestText: req, manifest: m, key: unhex(A.key), tx, verifyPayment: core.autoSalePayment({ manifest: m, gameIndexes: [core.OPEN_MARKET_GAME_INDEX] }),
    ledger: { list: () => [] }, now: A.at + 60, minConfirmations: core.deliveryConfirmations(5n * RVN), rng: () => s2[j++] });
  assert.ok(v.ok); assert.equal(v.grant, A.grant, 'grant envelope vector');
  for (const [p, n] of A.confirmations) assert.equal(core.deliveryConfirmations(p), n);
  for (const [p, f] of A.ownerFee) assert.equal(String(core.ownerFeeAtoms(p)), f);
});

test('화면·문구·잠금: 금지어 없음 · 「검수 전」이 보인다 · 돈 보내는 명령 없음 · 명령은 등록됐고 잠긴 동안 허용 목록에 없다', () => {
  const html = readFileSync('index.html', 'utf8');
  const card = html.slice(html.indexOf('id="ad-card"'), html.indexOf('id="lk-s-toggle"'));
  for (const k of ['what', 'rules', 'needOn', 'locked']) assert.ok(card.includes(ad.AUTO_COPY[k]), `카드에 문구 ${k}`);
  assert.ok(card.includes(ad.AUTO_COPY.review) && card.includes(ad.AUTO_COPY.limits) && card.includes(ad.AUTO_COPY.login) && card.includes('자고 있어도 팔기'));
  const all = Object.values(ad.AUTO_COPY).join('\n') + card;
  for (const w of ['복사 방지', 'DRM', '구매자만 열람', '완전 비공개', '즉시 열림', '24시간 자동', '영구 보관', '환불 가능', '스트리밍', '탈중앙', '보장']) assert.ok(!all.includes(w), `금지어 「${w}」`);
  const src = readFileSync('src/auto-deliver.ts', 'utf8');
  for (const bad of ['send_', "'sign_message'", 'walletpassphrase', 'wallet_link_approve', 'issue_asset']) assert.ok(!src.includes(bad), `엔진에 ${bad}`);
  const lib = readFileSync('src-tauri/src/lib.rs', 'utf8'), lock = readFileSync('src-tauri/src/app_lock.rs', 'utf8');
  const allowed = lock.slice(lock.indexOf('pub const LOCKED_ALLOWED'), lock.indexOf('];', lock.indexOf('pub const LOCKED_ALLOWED')));
  for (const c of ['auto_deliver_state', 'auto_deliver_set', 'auto_deliver_store', 'auto_deliver_inbox_add', 'auto_deliver_inbox_drop', 'auto_deliver_note', 'auto_deliver_notify']) {
    assert.ok(lib.includes(`auto_deliver::${c},`), `lib.rs 에 ${c}`);
    assert.ok(!allowed.includes(`"${c}"`), `${c} 가 잠긴 동안 허용 목록에 있다 — 잠금을 우회하지 않는다`);
  }
  assert.match(readFileSync('src-tauri/src/server.rs', 'utf8'), /\.route\("\/lock\/request"/);
  assert.match(readFileSync('src-tauri/src/awake.rs', 'utf8'), /crate::auto_deliver::is_on\(\)/);
  assert.match(readFileSync('src/main.ts', 'utf8'), /wireAutoDeliver\(/);
});

test('12-14 5차(페이블 P1-a): 꺼져 있고 이 컴퓨터에서 올린 곡(desk)이 없으면 3차 이전과 똑같다 — 옮기지 않고 · 쓰지 않고 · 알리지 않는다', async () => {
  const rust = fakeRust(), clock = { t: 5_000_000 }, chain = new Map();
  const A = buyer(0x51);
  chain.set(A.txid, () => A.tx(6));
  const e = engineOf(rust, chain, clock);
  rust.post(await A.request());
  for (let i = 0; i < 3; i++) { clock.t += ad.NOTIFY_MIN_GAP_MS; assert.equal((await e.tick()).ran, false); }
  assert.equal(rust.s.inbox.length, 1, '받은 함 그대로(산 사람 상태 = 접수됨 · on:false)');
  assert.equal(rust.s.queue, null); assert.equal(rust.s.saves, 0); assert.equal(rust.s.notifies.length, 0);
  // 켜면 예전처럼 옮겨서 판정한다.
  rust.s.on = true;
  assert.equal((await e.tick()).delivered, 1);
});

test('거절된 주문에 같은 요청이 다시 오면 다시 보고, 그 대기열이 파일에 남아 껐다 켜도 이어진다(added 가 false 여도)', async () => {
  const rust = fakeRust(), clock = { t: 1_000_000 }, chain = new Map(), A = buyer(0x51), at = () => grantOf(rust, A);
  rust.s.on = true; rust.post(await A.request());
  await engineOf(rust, chain, clock).tick(); assert.equal(at().state, 'waiting');
  // 거래가 끝내 안 보여 못 줌(대기열이 차서 밀려난 것도 같은 글자다).
  const q = JSON.parse(rust.s.queue); Object.assign(q.orders[0], { state: 'refused', code: 'tx-missing' }); rust.s.queue = JSON.stringify(q);
  clock.t += 3_600_000; rust.post(await A.request());
  const r = core.enqueueAutoRequest(core.readAutoQueue(rust.s.queue), await A.request(), clock.t);
  assert.deepEqual([r.added, r.queue.orders[0].state, r.queue.orders[0].againAt], [false, 'waiting', clock.t], 'core 는 새 주문이 아니라고 답한다');
  // 판정 중에 꺼짐: 첫 저장(대기로 되돌린 것)만 남는다.
  rust.s.failAfter = rust.s.saves + 1; await assert.rejects(engineOf(rust, chain, clock).tick()); rust.s.failAfter = Infinity;
  assert.deepEqual([at().state, at().againAt], ['waiting', clock.t]);
  // 켜면 이어서 — 이제 거래가 보인다.
  chain.set(A.txid, () => A.tx(1)); clock.t += 60_000; await engineOf(rust, chain, clock).tick();
  assert.equal(at().state, 'delivered'); assert.equal(JSON.parse(rust.s.queue).orders.length, 1);
});

test('다시 봐도 또 거절되면 againAt 이 남는다(Rust 문이 이 시각으로 같은 거절을 새로 올린다) · 10분 안에는 다시 보지 않는다 · 확정 거절은 그대로', async () => {
  const rust = fakeRust(), clock = { t: 1_000_000 }, A = buyer(0x52), at = () => grantOf(rust, A), chain = new Map([[A.txid, () => A.tx(1)]]);
  rust.s.on = true; rust.post(await A.request());
  const none = { mine: () => [] };
  await engineOf(rust, chain, clock, none).tick(); assert.deepEqual([at().state, at().code, at().againAt], ['refused', 'not-mine', undefined]);
  clock.t += 1000; rust.post(await A.request()); await engineOf(rust, chain, clock, none).tick();
  const first = at().againAt; assert.deepEqual([at().state, first], ['refused', clock.t]);
  clock.t += 60_000; rust.post(await A.request()); await engineOf(rust, chain, clock, none).tick(); assert.equal(at().againAt, first);
  clock.t += 600_000; rust.post(await A.request()); await engineOf(rust, chain, clock, none).tick(); assert.equal(at().againAt, clock.t);
  const B2 = buyer(0x53, { noFee: true }); chain.set(B2.txid, () => B2.tx(1)); rust.post(await B2.request()); await engineOf(rust, chain, clock).tick();
  assert.equal(grantOf(rust, B2).state, 'refused'); clock.t += 3_600_000; rust.post(await B2.request()); await engineOf(rust, chain, clock).tick(); assert.equal(grantOf(rust, B2).againAt, undefined);
});
