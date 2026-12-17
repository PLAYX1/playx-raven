// 장터 상품 팔고 사기 — 가짜 사슬 끝까지(tests/product_buy_regtest.rs 가 자식으로 띄운다). 화면 코드는 실제 TS, 명령은 실제 Rust(다리).
//   node product-buy.mjs seller          가짜 공유 창구·파일 주소를 열고 책·노래를 올린 뒤 자동 보내기를 계속 돌린다
//   node product-buy.mjs <단계>           사는 사람 한 번 실행 = 앱을 한 번 켠 것
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const env = process.env, DIR = env.RV_T_DIR, role = process.argv[2];
globalThis.navigator ??= { language: 'ko' };
const mem = new Map(); globalThis.localStorage ??= { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
const built = await build({ entryPoints: ['scripts/fixtures/product-regtest-entry.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.txt': 'text' } });
const mod = { exports: {} }; new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const T = mod.exports, sha = b => createHash('sha256').update(b).digest('hex'), wait = ms => new Promise(r => setTimeout(r, ms));
const bridge = actor => async (cmd, args = {}) => {
  const r = await (await fetch(`${env.RV_T_BRIDGE}/${actor}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cmd, args }) })).json();
  if ('err' in r) throw new Error(r.err);
  return r.ok;
};
/** 팔 파일(시험 글자뿐): 책 = PDF 머리 + 70KB · 노래 = WAV 머리 + 120KB. */
const BOOK = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(70_000, 65), Buffer.from('\n%%EOF')]);
const RACE = Buffer.concat([BOOK, Buffer.from('\nrace')]);
const pcm = Buffer.alloc(120_000); for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(Math.round(9000 * Math.sin(i / 37)), i);
const head = Buffer.alloc(44); head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(22050, 24); head.writeUInt32LE(44100, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
const SONG = Buffer.concat([head, pcm]);
/** 공개 파일: 표지(PNG 모양) · 미리듣기(노래 앞부분 WAV). */
const COVER = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.alloc(900, 5)]);
const HEAR = Buffer.concat([head, pcm.subarray(0, 44100)]); HEAR.writeUInt32LE(36 + 44100, 4); HEAR.writeUInt32LE(44100, 40);
const log = (...a) => console.log(`  [${role}]`, ...a);

if (role === 'seller') {
  const rust = bridge('seller'), files = new Map(), docs = new Map(), tip = new Map();
  // 가짜 사이트(/api/publish · /r/<해시|상품>[/doc.json]) — 문서는 core 로 확인한 것만 담는다.
  createServer((q, s) => {
    const send = (c, t, b) => { s.writeHead(c, { 'content-type': t, 'content-length': Buffer.byteLength(b) }); s.end(b); }, chunks = [];
    q.on('data', c => chunks.push(c)).on('end', () => {
      if (q.method === 'POST' && q.url === '/api/publish') { const doc = JSON.parse(Buffer.concat(chunks)).chain[0], v = T.verifyProductLock(doc); docs.set(v.docHash, doc); tip.set(v.productId, v.docHash); return send(200, 'application/json', JSON.stringify({ ok: true, kind: 'product', id: v.productId, tip: v.docHash, inserted: 1 })); }
      const m = /^\/r\/([0-9a-f]{64})(\/doc\.json)?(?:\?.*)?$/.exec(q.url), h = m && (docs.has(m[1]) ? m[1] : tip.get(m[1])), doc = h && docs.get(h);
      if (!doc) return send(404, 'text/plain', 'none');
      return m[2] ? send(200, 'application/json', JSON.stringify(doc)) : send(200, 'text/html', `<a href="ravenvault://product/${T.verifyProductLock(doc).productId}?hash=${h}">`);
    });
  }).listen(Number(env.RV_T_SITE_PORT), '127.0.0.1');
  // 판매자 게이트웨이(/ipfs/<cid>, 구간 읽기).
  createServer((q, s) => {
    const b = files.get(/^\/ipfs\/([a-z0-9]+)$/.exec(q.url)?.[1]); if (!b) { s.writeHead(404); return s.end(); }
    const r = /^bytes=(\d+)-(\d+)$/.exec(q.headers.range ?? ''), p = r ? b.subarray(Number(r[1]), Number(r[2]) + 1) : b;
    s.writeHead(r ? 206 : 200, { 'content-type': 'application/octet-stream', 'content-length': p.length, ...(r ? { 'content-range': `bytes ${r[1]}-${Number(r[1]) + p.length - 1}/${b.length}` } : {}) }); s.end(p);
  }).listen(Number(env.RV_T_FILE_PORT), '127.0.0.1');
  // 보관 자리만 흉내(이 맥의 진짜 IPFS 를 건드리지 않는다) — 나머지 명령은 전부 다리로.
  const up = new Map(); let n = 0;
  const invoke = async (cmd, a = {}) => {
    if (cmd === 'song_sell_store') {
      const b = a.body, ok = body => ({ status: 200, body: { ok: true, ...body } });
      if (b.action === 'start') { const id = `s${++n}`; up.set(id, []); return ok({ id, chunkBytes: 262144 }); }
      if (b.action === 'chunk') { up.get(b.id).push(Buffer.from(b.data, 'base64')); return ok({}); }
      if (b.action === 'finish') return ok({ id: b.id, status: 'working' });
      if (b.action === 'status') { const all = Buffer.concat(up.get(b.id)), cid = T.cidV1RawOf(sha(all)); files.set(cid, all); return ok({ status: 'done', cid, urls: [`https://desk-7.tail1a2b.ts.net/ipfs/${cid}`], size: all.length, sha256: sha(all) }); }
      return ok({});
    }
    if (cmd === 'auto_deliver_serve' || cmd === 'auto_deliver_notify') return 0;
    return rust(cmd, a);
  };
  const ports = T.tauriSongSellPorts(invoke, T.tauriStoreKey(invoke), { pollMs: 5 }), session = T.songSellSession(ports, { enabled: true }), out = {};
  for (const [kind, name, title, priceText, bytes, mime, slot = kind] of [['book', 'walk.pdf', '동네 산책 안내서', '7', BOOK, 'application/pdf'], ['music', 'bus.wav', '늦은 버스', '4.5', SONG, 'audio/wav'], ['book', 'race.pdf', '동전 하나', '2', RACE, 'application/pdf', 'race']]) {
    const p = await session.post({ kind, title, priceText, downloadDays: 90, rights: true, intro: '시험 소개', images: [new Uint8Array(COVER)], ...(kind === 'music' ? { genre: 'ballad', preview: { bytes: new Uint8Array(HEAR), seconds: 1 } } : {}), song: { name, mime, bytes: new Uint8Array(bytes) } });
    await ports.announce.put(p.verified, 'active');
    out[slot] = { id: p.productId, payTo: p.doc.payTo, price: p.doc.price }; log('올림', slot, p.productId.slice(0, 12), p.doc.payTo);
    session.reset();
  }
  assert.notEqual(out.book.payTo, out.music.payTo, '상품마다 받는 주소가 다르다');
  await rust('auto_deliver_set', { on: true });
  const engine = T.autoDeliverEngine({ invoke, fetch: async () => null, mine: () => [] });
  writeFileSync(`${DIR}/shop.json`, JSON.stringify(out));
  // 처음에는 자동 보내기를 멈춰 둔다(stop 파일) — 사는 쪽이 꺼졌다 켜지는 동안 「판매자 컴퓨터가 꺼짐」도 함께 본다.
  let said = '';
  for (;;) {
    let off = false; try { readFileSync(`${DIR}/seller-off`); off = true; } catch { /* 켜짐 */ }
    if (!off) {
      const d = await rust('harness_door_tick').catch(e => e.message), e = await engine.tick().catch(x => x.message); await rust('harness_door_tick').catch(() => {});
      const line = JSON.stringify([d, e, engine.status().recent?.map(r => [r.title, r.state, r.reason])]); if (line !== said) { said = line; log('바퀴', line); }
    }
    await wait(700);
  }
}

const rust = bridge('buyer'), shop = JSON.parse(readFileSync(`${DIR}/shop.json`, 'utf8')), PLAIN = { book: BOOK, music: SONG };
await rust('harness_restart');                                                        // 앱을 새로 켬(메모리 비움)
const die = () => { process.kill(process.pid, 'SIGKILL'); return new Promise(() => {}); };
const kill = env.RV_T_KILL, sends = [];
const invoke = async (cmd, a = {}) => {
  if (cmd === 'product_buy_send') sends.push(a.orderHash);
  if (cmd === 'product_buy_send' && kill === 'before-send') await die();
  const r = await rust(cmd, a);
  if (cmd === 'product_buy_send' && kill === 'after-send') await die();
  return r;
};
const api = T.productBuyer(invoke, { timing: { timeoutMs: 150_000, pollMs: 500, offlineAfterMs: 5000 } });
const open = async (b, kind) => { const { bytes } = await api.open(b); assert.equal(sha(bytes), sha(PLAIN[kind]), `${kind} 원본과 같음`); log(kind, '연 파일 = 원본', bytes.length, sha(bytes).slice(0, 12)); };
const buy = async kind => {
  const q = await api.quote(shop[kind].id);
  assert.equal(q.priceAtoms, shop[kind].price); assert.equal(BigInt(q.feeAtoms) * 100n, BigInt(q.priceAtoms)); assert.equal(BigInt(q.totalAtoms), BigInt(q.priceAtoms) + BigInt(q.netAtoms));
  log(kind, '확인', q.priceAtoms, '이용료', q.feeAtoms, '장부', q.netAtoms, '창구', q.live);
  return api.pay(q);
};
if (role === 'book') {
  const s = await T.readShelf(invoke); assert.equal(s.unread, 0);
  assert.deepEqual(s.cards.map(c => c.title).sort(), ['늦은 버스', '동네 산책 안내서', '동전 하나'].sort()); log('목록', s.cards.map(c => c.title).join(', '));
  assert.ok(s.cards.every(c => c.cover), '표지가 서명된 문서에 있다');
  for (const [kind, what, want] of [['book', 'image', COVER], ['music', 'preview', HEAR]]) { const f = await invoke('product_public_file', { productId: shop[kind].id, what, index: 0 }); assert.equal(sha(Buffer.from(f.data, 'base64')), sha(want)); log('공개', what, f.mime); }
  const b = await buy('book'); await api.receive(b, st => log('상태', st.stage)); await open(b, 'book');
} else if (role === 'swap') {
  const q = await api.quote(shop.book.id);
  writeFileSync(`${DIR}/swap-ready`, '1');
  for (;;) { try { readFileSync(`${DIR}/swap-done`); break; } catch { await wait(200); } }
  await assert.rejects(api.pay(q), e => /지갑이 바뀌어서/.test(e.message)); assert.deepEqual(sends, []); log('지갑이 바뀌면 서명하지 않는다');
} else if (role === 'song') { await buy('music'); throw new Error('여기까지 오면 안 됨'); }
else if (role === 'song-not-paid') { assert.equal((await api.status(shop.music.id)).state, 'none'); log('서명만 하고 꺼짐 → 아직 안 샀다'); await buy('music'); throw new Error('여기까지 오면 안 됨'); }
else if (role === 'song-resume') {
  const s = await api.status(shop.music.id); assert.equal(s.state, 'bought', '보낸 거래를 노드에서 찾아 이어 간다');
  assert.equal(await api.resume(), 1);
  for (let i = 0; i < 180 && !(await api.list()).find(b => b.productId === shop.music.id)?.hasKey; i++) await wait(500);
  const b = (await api.list()).find(x => x.productId === shop.music.id); await open(b, 'music');
  assert.equal((await api.list()).length, 2);
  // 다시 「구매」 해도 두 번 내지 않는다(견적 자체가 안 만들어지거나 같은 거래를 돌려준다).
  const again = await buy('music').catch(e => e); assert.ok(again instanceof Error || again.txid === b.txid, String(again)); assert.deepEqual(sends, []); log('다시 사기 →', again.message ?? again.txid);
} else if (role.startsWith('race-')) {
  // 지갑의 동전은 하나뿐이다(Rust 쪽이 모아 둔다). 두 확인 창이 같은 동전을 골라 놓고, 한쪽만 나간다.
  const bill = { kind: 'item', key: 'RTestSe11erAddressForKeyOn1yxxxxx/race', item: role, title: '파란 옷', doc: 'cid', pay_to: readFileSync(`${DIR}/game-pay-to`, 'utf8'), price: 50_000_000 };
  const coins = async () => (await rust('harness_rpc', { method: 'listunspent', params: [0] })).length;
  assert.equal(await coins(), 1, '동전 하나');
  if (role === 'race-game-first') {
    const q = await api.quote(shop.race.id), g = await rust('harness_arcade_quote', { bill }); assert.equal(g.state, 'ready');
    const paid = await rust('harness_arcade_pay', { token: g.token }); log('게임 결제', paid.txid);
    await assert.rejects(api.pay(q), e => { log('상품 구매 →', e.message); return /RVN은 나가지 않았어요/.test(e.message) && !/확인하지 못/.test(e.message); });
    assert.equal((await api.status(shop.race.id)).state, 'none', '상품은 「안 나감」'); assert.equal((await rust('product_buy_ledger')).find(x => x.productId === shop.race.id).state, 'dead');
    assert.ok(!(await api.list()).some(b => b.productId === shop.race.id), '산 것으로 남지 않는다');
  } else {
    const g = await rust('harness_arcade_quote', { bill }), b = await buy('race'); assert.equal(g.state, 'ready'); log('상품 결제', b.txid);   // 앞에서 진 상품을 다시 살 수 있다
    await assert.rejects(rust('harness_arcade_pay', { token: g.token }), e => { log('게임 결제 →', e.message); return /RVN은 나가지 않았어요/.test(e.message); });
    assert.equal((await rust('harness_arcade_quote', { bill })).state, 'ready', '게임 쪽도 「모름」으로 막히지 않는다');
  }
} else if (role === 'own') {
  const mine = T.productBuyer(bridge('seller'), {}); await assert.rejects(async () => { await mine.quote(shop.book.id); }, e => /내 상품/.test(e.message)); log('내 상품은 못 산다');
} else throw new Error(role);
process.exit(0);
