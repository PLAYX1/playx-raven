// 장터 목록 알림(12-17) — node · 네트워크·체인·진짜 열쇠 없음. core 규칙 자체의 시험은 지갑 저장소(core/market/product-announce.test.ts)에 있고,
// 여기서는 ① 복사한 바이트 ② Rust 와 같은 서명 문구·태그 모양 ③ 데스크탑이 올리기·내리기·보이기를 규칙대로 하는지를 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

globalThis.navigator ??= { language: 'ko' };
const built = await build({ entryPoints: ['scripts/fixtures/product-announce-entry.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.txt': 'text' } });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const A = mod.exports;
const unhex = h => Uint8Array.from(Buffer.from(h, 'hex')), hex = b => Buffer.from(b).toString('hex');
const key = l => new Uint8Array(createHash('sha256').update(`ravenvault-test-only-fake-seed:${l}`).digest());
const ONE = unhex('00'.repeat(31) + '01'), AUTHOR = A.pubOf(ONE).slice(2);             // Rust 시험과 같은 이야기 공개키
const SHOP = key('shop'), THIEF_SHOP = key('thief-shop'), THIEF = key('thief-talk');
const NOW = Math.floor(Date.now() / 1000), CID = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
const rng = seed => { let n = seed; return len => Uint8Array.from({ length: len }, () => (n = (n * 1103515245 + 12345) & 0x7fffffff) & 255); };
function product(title, o = {}, shop = SHOP) {
  const draft = { v: 1, kind: 'music', seller: A.pubOf(shop), payTo: A.sellerAddressOf(A.pubOf(shop)), title, price: '250000000', media: [], feeBps: 100, feeSchedule: A.feeTrackHash(A.zeroFeeTrack(4_000_000)), rev: 0, id: null, prev: null, ...o, x: { ...(o.door === null ? {} : { deliverDoor: AUTHOR }), ...o.x } };
  delete draft.door;
  const asset = A.productLockAsset(o.rev ? o.id : A.productIdOf(draft)), K = A.newProductKey(rng(7)), path = 'file.bin';
  const s = A.sealLockedFile({ key: K, asset, path, bytes: rng(3)(500), rng: rng(8) });
  return A.verifyProductLock(A.signProductDocForTest(A.attachProductLock(draft, A.buildLockSection({ asset, key: K, files: [{ path, plainSize: s.plainSize, plainSha256: s.plainSha256, cid: CID }] })), shop));
}
const SONG = product('밤의 신호', { x: { genre: 'ballad' } });
const bind = (v, author, shop = SHOP) => A.signMessageWithKeyForTest(A.announceMessage(v.productId, author), shop);
const note = (v, { status = 'active', at = NOW - 100, talk = ONE, shop = SHOP, edit = t => t } = {}) =>
  A.signEvent(talk, { kind: 30402, created_at: at, content: '', tags: edit(A.announceTags({ product: v, author: A.pubOf(talk).slice(2), sig: bind(v, A.pubOf(talk).slice(2), shop), status, nowSec: at })) });

/** Rust 명령 흉내: 글은 목록에서, 문서는 상품 ID 로만. 부른 것을 전부 적는다. */
function desk({ notes = [], docs = {}, me = AUTHOR, relay = 'ok', mine = null, shop = SHOP, accepted = [], products = [] } = {}) {
  const calls = [];
  const invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === 'product_announce_me') return { author: me };
    if (cmd === 'product_announce_list') return notes;
    if (cmd === 'product_announce_mine') { if (mine === 'down') throw new Error('릴레이'); return mine ?? []; }
    if (cmd === 'product_announce_products') return accepted;
    if (cmd === 'auto_deliver_state') return { on: false, products };
    if (cmd === 'product_announce_doc') { const d = docs[args.productId]; return typeof d === 'number' ? { status: d } : d ? { status: 200, doc: d } : { status: 404 }; }
    if (cmd === 'product_announce_publish') { if (relay !== 'ok') throw new Error(relay); return { at: NOW, eventId: 'e' }; }
    if (cmd === 'store_sign_doc') {
      if (shop === 'declined') throw new Error('사장님이 서명을 허락하지 않았어요.');
      const digest = A.signMessageDigest(A.announceMessage(args.body.productId, args.body.author)), raw = A.signDigestWithKeyForTest(digest, shop);
      return { sig: raw instanceof Uint8Array ? hex(raw.subarray(0, 64)) : raw.r.toString(16).padStart(64, '0') + raw.s.toString(16).padStart(64, '0'), digest: hex(digest) };
    }
    throw new Error('unexpected ' + cmd);
  };
  const box = new Map(), storage = { getItem: k => box.get(k) ?? null, setItem: (k, v) => box.set(k, v), removeItem: k => box.delete(k) };
  return { calls, invoke, storage, box, a: A.announcer(invoke, A.tauriStoreKey(invoke), storage), count: c => calls.filter(x => x.cmd === c).length };
}

test('core 는 지갑과 같은 바이트 · 데스크탑 문의 글 종류 번호도 같다', () => {
  const { files } = JSON.parse(readFileSync('core/market/vendor-announce-sha256.json', 'utf8'));
  for (const [f, want] of Object.entries(files)) assert.equal(createHash('sha256').update(readFileSync(f)).digest('hex'), want, f);
  assert.equal(A.KIND_LISTING, 30402);
  assert.match(readFileSync('src-tauri/src/market_listing.rs', 'utf8'), /^const KIND_LISTING: i64 = 30402;$/m);
});

test('서명 문구·상품 번호·태그가 Rust 시험에 적힌 값과 같은 바이트', () => {
  const rs = readFileSync('src-tauri/src/storesign.rs', 'utf8');
  const digest = hex(A.signMessageDigest(A.announceMessage('ab'.repeat(32), AUTHOR)));
  const song = JSON.parse(/const SONG: &str = r#"(.+)"#;/.exec(rs)[1]), tags = JSON.stringify(A.announceTags({ product: SONG, author: AUTHOR, sig: bind(SONG, AUTHOR), status: 'active', nowSec: 1_797_500_000 }));
  if (process.env.RV_WRITE_FIXTURE) {
    writeFileSync('src-tauri/src/storesign.rs', rs.replace('@@ANNOUNCE_D@@', digest).replace('@@SONG_ID@@', A.productIdOf(song)));
    writeFileSync('scripts/fixtures/product-announce-tags.json', tags + '\n');
    return;
  }
  assert.ok(rs.includes(`assert_eq!(out["digest"], "${digest}");`)); assert.ok(rs.includes(`assert_eq!(id, "${A.productIdOf(song)}");`));
  assert.equal(readFileSync('scripts/fixtures/product-announce-tags.json', 'utf8').trim(), tags);
});

test('올리기: 묶음은 한 번만 서명받고 다시 쓴다 · 내리기는 상태만 다르고 새 글이 더 새 글 · 태그는 문서에서만', async () => {
  const d = desk();
  const up = await d.a.put(SONG, 'active');
  assert.deepEqual(up, { status: 'active', at: NOW });
  const down = await d.a.put(SONG, 'cancelled');
  assert.equal(down.status, 'cancelled');
  assert.equal(d.count('store_sign_doc'), 1, '내리기는 가게 서명을 다시 묻지 않는다');
  const [p1, p2] = d.calls.filter(c => c.cmd === 'product_announce_publish').map(c => c.args);
  assert.equal(p1.after, null); assert.equal(p2.after, NOW);
  const get = (t, n) => t.find(r => r[0] === n);
  assert.deepEqual([get(p1.tags, 'status')[1], get(p2.tags, 'status')[1]], ['active', 'cancelled']);
  assert.deepEqual(get(p1.tags, 'd'), ['d', `rvproduct:${SONG.productId}`]); assert.deepEqual(get(p1.tags, 'seller'), get(p2.tags, 'seller'));
  assert.ok(A.parseAnnounce(A.signEvent(ONE, { kind: 30402, created_at: NOW, content: '', tags: p1.tags })), '읽는 쪽 규칙을 통과한다');
});

test('이야기 열쇠 없음 · 릴레이가 아무도 안 받음 · 확인 창 취소 — 올렸다고 하지 않는다', async () => {
  const none = desk({ me: null });
  await assert.rejects(none.a.put(SONG, 'active'), e => e.code === 'no-key');
  assert.equal(none.count('store_sign_doc') + none.count('product_announce_publish'), 0, '열쇠가 없으면 서명도 올리기도 없다');
  const dead = desk({ relay: 'RELAY_NONE' });
  await assert.rejects(dead.a.put(SONG, 'active'), e => e.code === 'relay');
  assert.equal((await dead.a.mine()).size, 0, '못 올린 것은 올린 것으로 적지 않는다');
  const no = desk({ shop: 'declined' });
  await assert.rejects(no.a.put(SONG, 'active'), e => e.code === 'sign'); assert.equal(no.count('product_announce_publish'), 0);
  const thief = desk({ shop: THIEF_SHOP });
  await assert.rejects(thief.a.put(SONG, 'active'), e => e.code === 'sign', '다른 가게 열쇠의 서명은 쓰지 않는다'); assert.equal(thief.count('product_announce_publish'), 0);
});

test('내 상태: 릴레이의 내 글과 이 컴퓨터 기록 중 더 새것 · 남의 글은 세지 않음 · 릴레이가 죽어도 기록으로', async () => {
  const d = desk({ mine: [note(SONG, { at: NOW - 500 }), note(SONG, { at: NOW - 50, status: 'cancelled' })] });
  assert.deepEqual((await d.a.mine()).get(SONG.productId), { status: 'cancelled', at: NOW - 50 });
  const other = desk({ mine: [note(SONG, { talk: THIEF })] });
  assert.equal((await other.a.mine()).size, 0);
  const dead = desk({ mine: 'down' }); await dead.a.put(SONG, 'active');
  assert.equal((await dead.a.mine()).get(SONG.productId).status, 'active');
});

test('내 상품 목록: 상품 창구가 받은 것만 · 서명이 안 맞는 문서는 뺀다', async () => {
  const B = product('책', { kind: 'book' }), doc = v => ({ productId: v.productId, doc: JSON.stringify(v.doc) });
  const d = desk({ accepted: [SONG.productId, B.productId], products: [doc(SONG), { productId: B.productId, doc: JSON.stringify({ ...B.doc, title: '바꿈' }) }, doc(product('안 올라간 것'))] });
  assert.deepEqual((await d.a.products()).map(v => v.doc.title), ['밤의 신호']);
});

test('장터: 지금 판과 맞는 것만 · 위조·내림·옛 판·없는 문서는 그리지 않음 · 503 은 「못 읽음」으로 센다 · 글의 주소는 부르지 않음', async () => {
  const book = product('작은 책', { kind: 'book' }), gone = product('숨긴 것'), cancelled = product('내린 것'), slow = product('못 읽은 것'), doorless = product('창구 없는 옛 상품', { door: null }), old = product('옛 판'), forged = product('위조');
  const next = product('옛 판 · 고침', { rev: 1, id: old.productId, prev: old.docHash });
  const stolen = A.signEvent(THIEF, { kind: 30402, created_at: NOW - 5, content: '', tags: note(forged).tags });
  const broken = { ...note(forged), content: 'x' };
  const d = desk({
    notes: [note(SONG, { at: NOW - 10 }), note(book, { at: NOW - 20, edit: t => t.map(r => (r[0] === 'title' ? ['title', '가짜 제목'] : r[0] === 'price' ? ['price', '0.00000001', 'RVN'] : r[0] === 'r' ? ['r', 'https://evil.example/r/x'] : r)) }),
      note(gone), note(doorless), note(slow), note(old), stolen, broken, note(cancelled, { at: NOW - 300 }), note(cancelled, { at: NOW - 200, status: 'cancelled' }), note(product('너무 옛날'), { at: NOW - 61 * 86400 })],
    docs: { [SONG.productId]: SONG.doc, [book.productId]: book.doc, [gone.productId]: 404, [doorless.productId]: doorless.doc, [slow.productId]: 503, [old.productId]: next.doc, [forged.productId]: forged.doc, [cancelled.productId]: cancelled.doc },
  });
  const s = await A.readShelf(d.invoke);
  assert.deepEqual(s.cards.map(c => [c.title, c.priceAtoms, c.kind, c.genre]), [['밤의 신호', '250000000', 'music', 'ballad'], ['작은 책', '250000000', 'book', undefined]], '제목·값은 문서에서');
  assert.equal(s.unread, 1);
  const asked = d.calls.filter(c => c.cmd === 'product_announce_doc').map(c => c.args.productId);
  assert.ok(!asked.includes(cancelled.productId) && !asked.includes(forged.productId), '내린 것·위조는 문서도 받지 않는다');
  assert.ok(!JSON.stringify(d.calls).includes('evil.example'));
});

test('장터: 서명된 차단 목록 적용 · 한꺼번에 4개까지 · 열 때 한 번만 읽고 「새로 읽기」에서만 다시', async () => {
  const many = Array.from({ length: 9 }, (_, i) => product(`곡 ${i}`)), docs = Object.fromEntries(many.map(v => [v.productId, v.doc]));
  const d = desk({ notes: many.map(v => note(v)), docs });
  let live = 0, top = 0;
  const slow = async (cmd, args) => { if (cmd !== 'product_announce_doc') return d.invoke(cmd, args); live++; top = Math.max(top, live); await new Promise(r => setTimeout(r, 5)); live--; return d.invoke(cmd, args); };
  assert.equal((await A.readShelf(slow)).cards.length, 9); assert.equal(top, 4);
  A.forgetShelf();
  const before = d.count('product_announce_list');
  await A.loadShelf(d.invoke); await A.loadShelf(d.invoke);
  assert.equal(d.count('product_announce_list'), before + 1);
  await A.loadShelf(d.invoke, true); assert.equal(d.count('product_announce_list'), before + 2);
  const src = readFileSync('src/product-announce.ts', 'utf8');
  assert.doesNotMatch(src, /setInterval|fetch\(/);
  assert.match(src, /arcadeBlockHit\(block, \{ docCid: null, seller: v\.doc\.seller, payTo: v\.doc\.payTo, npub: author \}\)/);
});
