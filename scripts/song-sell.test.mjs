// 데스크탑 곡 팔기(src/song-sell-core.ts) — node · 크롬·네트워크·체인 없음 · 시험 키만(진짜 열쇠·12단어 없음).
// 페이블 머지 문(1~8): ① 스위치 꺼짐 ② 앱 잠금(러스트 MUST_DENY 는 cargo 시험 · 여기서는 목록을 다시 읽는다) ③ 폰과 같은 문서(지갑 phone 코드로 기대값 계산)
// ④ 가게 열쇠 아님·취소 ⑤ 열쇠 보관 실패·다른 열쇠 ⑥ 올리기 실패·다시 읽기 어긋남·다시 눌러도 하나 ⑦ 권리 확인 없음 ⑧ 끝까지(올리기 → /r → 손으로 보내기 → 산 사람이 연다).
// 지갑 대조(③)는 RV_WALLET_DIR(지갑 master 체크아웃 · 예: git archive origin/master) 이 있을 때만 돈다 — 없으면 SKIP 으로 적는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

globalThis.navigator ??= { language: 'ko' };
async function moduleOf(opts) {
  const built = await build({ bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.txt': 'text' }, nodePaths: [new URL('../node_modules', import.meta.url).pathname], ...opts });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
  return mod.exports;
}
const S = await moduleOf({ entryPoints: ['scripts/fixtures/song-sell-entry.ts'] });
const hex = b => Buffer.from(b).toString('hex');
const unhex = h => Uint8Array.from(Buffer.from(h, 'hex'));
const sha = b => createHash('sha256').update(b).digest('hex');

/* ── 시험 재료 ── */
const SHOP = unhex('11'.repeat(32));                 // 시험 가게 열쇠(던져 버리는 값)
const SHOP_PUB = S.compressedPubHex(SHOP);
const OTHER = unhex('22'.repeat(32));
const DOOR = S.compressedPubHex(unhex('55'.repeat(32))).slice(2);   // 판매 창구 공개키(시험 값)
const PAY_TO = S.addressOfPublicKey(unhex(S.compressedPubHex(unhex('33'.repeat(32)))));
function wav(seconds = 1, rate = 8000) {
  const n = seconds * rate, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin(i / 8)), 44 + i * 2);
  return new Uint8Array(b);
}
/** 실린 대표 서명 일정의 출시 높이 + 10(이용료 1% 적용 중인 높이 · 폰 견적 높이와 같은 식). */
const LAUNCH = S.EMBEDDED_FEE_TRACK_LAUNCH_HEIGHT, NOW_H = LAUNCH + 10;
const SONG = { name: '밤의신호.wav', mime: 'audio/wav', bytes: wav(2) };
const INPUT = { title: '밤의 신호', priceText: '5', downloadDays: 90, intro: '고요한 창가 위로 밤의 공기가 내려앉아', song: SONG, rights: true };
/** 같은 씨앗 → 같은 바이트(폰·데스크탑 두 쪽에 따로 준다). */
const seededRng = (seed = 'song-sell') => { let i = 0; return n => { const out = new Uint8Array(n); for (let o = 0; o < n; o += 32) { const h = createHash('sha256').update(`${seed}:${i++}`).digest(); out.set(h.subarray(0, Math.min(32, n - o)), o); } return out; }; };

/** Rust store_sign_doc 흉내(storesign.rs sign_doc_flow): 본문 → 다이제스트 → 본문 seller 가 가게 열쇠인지 → compact 64바이트 hex. declined = 확인 창에서 취소. */
function fakeRustSign(key, opts = {}) {
  const calls = [];
  const invoke = async (cmd, args) => {
    if (cmd === 'store_key_info') return { store_key: S.compressedPubHex(key) };
    if (cmd !== 'store_sign_doc') throw new Error('unexpected ' + cmd);
    calls.push(args.kind);
    if (opts.locked) throw new Error('지갑이 잠겨 있어요. 잠금을 푼 뒤 다시 해 주세요.');
    if (opts.declined) throw new Error('사장님이 서명을 허락하지 않았어요.');
    if (args.body.seller !== S.compressedPubHex(key)) throw new Error('이 가게 열쇠의 문서가 아니에요.');
    const digest = S.signMessageDigest(S.productSigningMessage(args.body));
    const raw = S.signDigestWithKeyForTest(digest, key);
    const r = raw instanceof Uint8Array ? hex(raw.subarray(0, 64)) : raw.r.toString(16).padStart(64, '0') + raw.s.toString(16).padStart(64, '0');
    return { sig: r, digest: hex(digest), store_key: S.compressedPubHex(key) };
  };
  return { calls, port: S.tauriStoreKey(invoke) };
}

/** 가짜 데스크탑(보관 자리·열쇠 폴더·판매 목록) + 가짜 공개 창구(/api/publish · /r). */
function fakeDesk(over = {}) {
  const rust = fakeRustSign(over.signKey ?? SHOP, over.sign ?? {});
  const st = { stored: new Map(), dropped: [], refusedDrops: [], keys: new Map(), registered: new Map(), server: new Map(), byId: new Map(), publishes: 0, reads: 0, puts: 0, registers: 0, payToKeys: [], pending: null };
  const ports = {
    seller: async () => over.seller ?? SHOP_PUB,
    signerFor: (kind, body) => rust.port.signerFor(kind, body),
    door: async () => DOOR,
    payTo: async k => { st.payToKeys.push(k); return PAY_TO; },
    // 출하와 같은 길: 앱에 실린 대표 서명 일정(embeddedFee) + 지금 높이. 확인 전이면 올리지 않는 규칙은 아래 시험이 본다.
    fee: async () => (over.fee ? over.fee() : S.embeddedFee(NOW_H)),
    putCipher: async (cipher, lock) => {
      st.puts++;
      // Rust sealed_for_product 와 같이: 열쇠가 먼저 보관돼 있고, 무엇을 잠갔는지 같이 와야 받는다.
      if (!st.keys.has(`p.${lock?.productId}`) || !lock.path || !lock.plainSize || !/^[a-f0-9]{64}$/.test(lock.plainSha256)) throw new Error('잠그지 않은 파일은 올리지 않아요.');
      if (over.putFails) throw new Error('이 컴퓨터 파일창고(IPFS)가 꺼져 있어요.');
      const cid = 'bafkrei' + sha(cipher).slice(0, 52);
      st.stored.set(cid, cipher.slice());
      return { cid, urls: over.noUrls ? [] : [`https://desk-7.tail1a2b.ts.net/ipfs/${cid}`], sha256: over.badSha ? '0'.repeat(64) : sha(cipher), size: cipher.length };
    },
    // Rust song_sell_store drop 과 같은 규칙: 판매 목록 문서에 적힌 곡은 빼지 않는다.
    dropCipher: async cid => { if ([...st.registered.values()].some(d => d.includes(cid))) { st.refusedDrops.push(cid); return; } st.dropped.push(cid); st.stored.delete(cid); },
    keys: {
      get: async name => { if (over.keyGet) return over.keyGet(name, st); const h = st.keys.get(name); return h ? unhex(h) : null; },
      put: async (name, key) => {
        if (over.keyPutFails) throw new Error('열쇠를 쓰지 못했어요. 폴더 권한을 확인해 주세요.');
        const h = hex(key), old = st.keys.get(name);
        if (old && old !== h) throw new Error('EXISTS:이 이름에는 이미 다른 열쇠가 있어요. 덮어쓰지 않았어요.');
        st.keys.set(name, h);
      },
    },
    // Rust register_desk_product 와 같은 규칙(12-14 2차 F1): 같은 상품·같은 판에 다른 글은 거절 · 같은 글은 그대로.
    register: async (id, doc) => {
      const old = st.registered.get(id);
      if (old && old !== doc && !(JSON.parse(doc).rev > JSON.parse(old).rev)) throw new Error('이 상품에는 이미 다른 문서가 있어요. 바꾸지 않았어요.');
      st.registers++; st.registered.set(id, doc);
    },
    registered: async id => st.registered.get(id) ?? null,
    // Rust song_sell_unregister 와 같은 규칙: 장터(/r/<상품 ID>)에 없다고 확인될 때만 뺀다.
    unregister: async id => { st.unregisters = (st.unregisters ?? 0) + 1; if (over.unregister) return over.unregister(id, st); if (st.byId.has(id)) return 'published'; return st.registered.delete(id) ? 'removed' : 'unknown'; },
    pending: { get: () => st.pending, set: p => { st.pending = p; } },
    stale: { get: () => st.stale ?? [], set: l => { st.stale = l; } },
    publish: async doc => {
      st.publishes++;
      if (over.publish) { const r = await over.publish(doc, st); if (r) return r; }
      // 서버 = 서명·상품 ID 를 다시 확인하고 판 해시로 담는다(같은 바이트 = 같은 행).
      let v; try { v = S.verifyProductLock(doc); } catch { return { status: 422, body: { ok: false } }; }
      const h = S.productDocHash(doc), fresh = !st.server.has(h);
      st.server.set(h, JSON.stringify(doc)); st.byId.set(v.productId, h);
      return { status: 200, body: { ok: true, kind: 'product', id: v.productId, tip: h, inserted: fresh ? 1 : 0 } };
    },
    readback: async h => {
      st.reads++;
      if (over.readback) return over.readback(h, st);
      const tip = st.server.has(h) ? h : st.byId.get(h);
      if (!tip) return null;
      const v = S.verifyProductLock(JSON.parse(st.server.get(tip)));
      return { productId: v.productId, tipHash: v.docHash };
    },
    sleep: async () => {},
  };
  return { ports, st, rust };
}
const on = { enabled: true };

/* ── ① 스위치 ── */
test('① 스위치: 출하 기본은 켜짐(12-17, 화면·러스트 같은 값) · 끄면 아무것도 부르지 않음 · 옛 발행 잠금 그대로', async () => {
  assert.equal(S.SONG_SELL_ENABLED, true, '출하 기본값은 켜짐');
  assert.equal(S.CREATOR_PUBLISH_PAUSED, true, '옛 「내 상품 올리기」 잠금(대표 10-14)은 그대로');
  const d = fakeDesk();
  const sess = S.songSellSession(d.ports, { enabled: false });
  await assert.rejects(sess.post({ ...INPUT, rng: seededRng() }), e => e.code === 'closed');
  assert.equal(d.rust.calls.length + d.st.puts + d.st.publishes + d.st.keys.size + d.st.payToKeys.length, 0, '꺼져 있으면 서명·보관·열쇠·올리기 0');
  // 옛 길(대량 등록 올리기)은 여전히 막힘.
  const bulk = S.storeKeyBulkPublisher(d.rust.port, undefined, true);
  assert.equal(bulk.ready, false);
  assert.deepEqual(await bulk.publish({ body: {} }), { ok: false, say: '지금은 올리기를 잠가 두었어요' });
  assert.equal(d.rust.calls.length, 0);
  // 러스트 명령: 같은 값 · 첫 줄 스위치 확인(cargo 시험이 첫 줄을 본다).
  const rs = readFileSync('src-tauri/src/song_sell.rs', 'utf8');
  assert.match(rs, /^pub const SONG_SELL_ENABLED: bool = true;$/m);
  assert.match(readFileSync('src/song-sell-flag.ts', 'utf8'), /^export const SONG_SELL_ENABLED: boolean = true;$/m);
  // 화면: 입구는 기본 숨김, songSellOpen() 일 때만 보인다 · 곡 팔기 화면도 판매자 기능 + 스위치.
  const html = readFileSync('index.html', 'utf8');
  assert.match(html, /<div class="card ss-entry" id="ss-entry" hidden>/);
  const main = readFileSync('src/main.ts', 'utf8');
  assert.match(main, /\$\("ss-entry"\)\.hidden = !songSellOpen\(\);/);
  assert.match(main, /if \(id === "song-sell" && !songSellOpen\(\)\) return;/);
  // 출하 빌드는 시험 값을 주지 않는다 — build-app.sh 는 그 값이 있으면 멈춘다.
  assert.doesNotMatch(readFileSync('package.json', 'utf8'), /VITE_RV_SONG_SELL_TEST/);
  // vite.config.ts: 출하(production) 빌드에 시험 값이 있으면 멈춘다 · 시험 빌드는 --mode song-sell-test.
  const vite = readFileSync('vite.config.ts', 'utf8');
  assert.match(vite, /if \(command === "build" && mode === "production" && value\) throw new Error/);
  assert.match(vite, /defineConfig\(async \(\{ command, mode \}\) => \(songSellBuildGuard\(command, mode, songSellTest\),/);
  assert.match(readFileSync('scripts/song-sell-browser.test.mjs', 'utf8'), /'build', '--mode', 'song-sell-test'/);
  assert.match(readFileSync('build-app.sh', 'utf8'), /if \[ -n "\$\{VITE_RV_SONG_SELL_TEST:-\}" \]; then echo "[^"]*"; exit 1; fi/);
  assert.ok(readFileSync('build-app.sh', 'utf8').indexOf('VITE_RV_SONG_SELL_TEST') < readFileSync('build-app.sh', 'utf8').indexOf('npx tauri build'), '빌드 전에 멈춘다');
  // 기본(끌어놓기) 모드에서도 입구가 숨겨지지 않는다(아스트라 P1).
  assert.match(readFileSync('src/drop-publish.css', 'utf8'), /:not\(#om-card\):not\(#ss-entry\)/);
});

/* ── ② 앱 잠금 ── */
test('② 앱 잠금: 새 명령 넷 + store_sign_doc 이 MUST_DENY 에 있다 · 잠긴 서명은 올리기 없이 멈춘다', async () => {
  const lock = readFileSync('src-tauri/src/app_lock.rs', 'utf8');
  const deny = lock.slice(lock.indexOf('pub const MUST_DENY'), lock.indexOf('];', lock.indexOf('pub const MUST_DENY')));
  for (const c of ['song_sell_store', 'song_sell_register', 'song_sell_publish', 'song_sell_readback', 'song_sell_unregister', 'store_sign_doc', 'store_key_info', 'lock_secret_put', 'lock_secret_get']) assert.ok(deny.includes(`"${c}"`), c);
  const allowed = lock.slice(lock.indexOf('pub const LOCKED_ALLOWED'), lock.indexOf('];', lock.indexOf('pub const LOCKED_ALLOWED')));
  assert.doesNotMatch(allowed, /song_sell|store_sign_doc/);
  const d = fakeDesk({ sign: { locked: true } });
  await assert.rejects(S.songSellSession({ ...d.ports, rng: seededRng() }, on).post(INPUT), e => e.code === 'sign');
  assert.equal(d.st.publishes, 0); assert.equal(d.st.stored.size, 0, '잠금으로 멈추면 보관한 곡도 뺀다');
});

/* ── 서명 형식 ── */
test('서명 형식: Rust store_sign_doc 은 compact 64바이트 hex(r‖s) → core finishSignature 가 복구 번호를 찾아 65바이트 base64 로 마무리', async () => {
  // storesign.rs 시험 벡터(가짜 12단어 abandon…about · m/44'/175'/7'/1'/0') 그대로.
  const TS_PUBKEY = '037821115dd0aa762d3a393fa861ce8e784403b9e0ec578bc37e72e6e9e70a1c09';
  const DIGEST = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';
  const TS_SIG = '2e638d02c47357cba4160021eb21e518bfbbf5201c87c7f5c2e70c48c72ba10032ee07c72c73826d9cfe997b1a61412d37c8420f3033640bb36b732b0d18dd37';
  const port = S.tauriStoreKey(async cmd => { assert.equal(cmd, 'store_sign_doc'); return { sig: TS_SIG, digest: DIGEST }; });
  const raw = await port.signerFor('product', {})(unhex(DIGEST));
  assert.equal(raw.length, 64);
  const b64 = S.finishSignature(unhex(DIGEST), raw, { publicKey: TS_PUBKEY });
  assert.equal(Buffer.from(b64, 'base64').length, 65);
  assert.throws(() => S.finishSignature(unhex(DIGEST), raw, { publicKey: SHOP_PUB }), '다른 열쇠로는 마무리되지 않는다');
  // 다이제스트가 어긋나면(본문·도메인 다름) 그 서명은 쓰지 않는다.
  const bad = S.tauriStoreKey(async () => ({ sig: TS_SIG, digest: 'ff'.repeat(32) }));
  await assert.rejects(bad.signerFor('product', {})(unhex(DIGEST)), /store-sign-mismatch/);
});

/* ── ③ 폰과 같은 문서 ── */
const W = process.env.RV_WALLET_DIR;
test('③ 데스크탑이 서명한 문서 = 지갑 폰 postSong 순서로 만든 문서(같은 가짜 열쇠·같은 곡·같은 rng) · core verifyProductDoc 통과', { skip: W && existsSync(`${W}/phone/ui/store/music-adapter.ts`) ? false : 'RV_WALLET_DIR(지갑 master 체크아웃)이 없어 폰 대조는 건너뜀 — 데스크탑 쪽 검증은 아래 시험들이 본다' }, async () => {
  // 지갑의 core 와 데스크탑 복사본이 같은 바이트인지 먼저(다르면 대조 자체가 뜻이 없다).
  for (const f of ['core/creator/product-doc.ts', 'core/creator/product-lock.ts', 'core/creator/lock.ts', 'core/creator/fee-policy.ts', 'core/creator/fee-track-v2.ts', 'core/creator/fee-track-embedded.ts', 'core/creator/fee-track-v2.signed.json', 'core/creator/operating-keys.ts', 'core/product-ext/split.ts', 'core/creator/product-translations.ts', 'core/product-ext/ext.ts', 'core/creator/deliver-door.ts'])
    assert.equal(sha(readFileSync(f)), sha(readFileSync(`${W}/${f}`)), `지갑과 다른 core: ${f}`);
  const P = await moduleOf({ stdin: { contents: `export * from '${W}/phone/ui/store/music-adapter.ts'; export { draftProduct, signProduct, readFeeTrack } from '${W}/phone/ui/store/adapter.ts'; export { withDeliverDoor } from '${W}/core/creator/deliver-door.ts'; export { signMessageWithKeyForTest } from '${W}/core/signer/test-key.ts'; export { cidV1RawOf } from '${W}/core/creator/media-ref.ts'; export { sha256Hex } from '${W}/core/creator/bytes.ts'; export { EMBEDDED_FEE_TRACK_ENVELOPE, EMBEDDED_FEE_TRACK_LAUNCH_HEIGHT } from '${W}/core/creator/fee-track-embedded.ts'; export { feeTrackV2Hash } from '${W}/core/creator/fee-track-v2.ts'; export { quoteFee, feeActivation } from '${W}/core/creator/fee-policy.ts';`, resolveDir: process.cwd(), loader: 'ts' } });
  // 폰: musicSession.postSong 의 순서 그대로(번역은 입력으로 준 것 · 곡은 내 데스크탑 보관 자리 · registerSellerLocations 의 cid = cidV1RawOf(암호문 sha256)).
  // 폰 network/real/index.ts feeTrack 바닥 = 지갑에 실린 대표 서명 일정(지갑 #53).
  const fee = P.readFeeTrack({ track: P.EMBEDDED_FEE_TRACK_ENVELOPE.track, signature: P.EMBEDDED_FEE_TRACK_ENVELOPE.signature, launchHeight: P.EMBEDDED_FEE_TRACK_LAUNCH_HEIGHT });
  assert.equal(fee.verified, true, '폰도 운영 키로 확인');
  const c = P.draftProduct({ title: INPUT.title, priceText: INPUT.priceText, kind: 'music', sharePct: 0, media: [] }, { seller: SHOP_PUB, payTo: PAY_TO, fee, locale: 'ko' });
  assert.ok(c.ok, JSON.stringify(c));
  let draft = P.withProductExt(c.value, 'songSource', P.songSourceOf(SONG.bytes));
  draft = P.withProductExt(draft, 'translations', { ko: { title: INPUT.title, description: INPUT.intro } });
  draft = P.withDeliverDoor(draft, DOOR);                     // 판매 창구 공개키(12-17) — 상품 ID 계산 전에
  const productId = P.draftProductId(draft);
  const locked = P.lockSong({ productId, song: SONG, rng: seededRng() });
  const urls = [`https://desk-7.tail1a2b.ts.net/ipfs/bafkrei${sha(locked.sealed.cipher).slice(0, 52)}`];
  const lock = P.songLockSection(locked, P.cidV1RawOf(P.sha256Hex(locked.sealed.cipher)), urls, { downloadDays: INPUT.downloadDays, format: P.songFormatOf(SONG.name, SONG.mime) });
  const phone = await P.signProduct(P.withSongLock(draft, lock), async m => P.signMessageWithKeyForTest(m, SHOP));
  // 데스크탑
  const d = fakeDesk();
  const posted = await S.songSellSession({ ...d.ports, rng: seededRng() }, on).post(INPUT);
  assert.equal(posted.productId, productId, '상품 ID 가 폰 규칙과 같다');
  assert.equal(JSON.stringify(posted.doc), JSON.stringify(phone.verified.doc), '서명된 문서 바이트가 폰과 같다');
  assert.equal(posted.docHash, phone.verified.docHash);
  assert.equal(hex(posted.bytes), hex(phone.bytes));
  assert.equal(S.verifyProductDoc(posted.bytes).productId, productId);
  assert.equal(d.st.keys.get(`p.${productId}`), hex(locked.key), '같은 K 가 p.<상품 ID> 에');
  // 지갑 #53: 데스크탑 문서 feeSchedule = 폰이 쓰는 일정 해시 → 폰 구매 견적(지갑 core quoteFee)이 track-mismatch 없이 1%.
  assert.equal(posted.doc.feeSchedule, P.feeTrackV2Hash(fee.track));
  const q = P.quoteFee({ doc: posted.doc, track: fee.track, height: NOW_H, activation: P.feeActivation({ height: NOW_H, launchHeight: fee.launchHeight }) });
  assert.equal(q.appliedBps, 100, '폰 견적 1% — 데스크탑 판정 바닥(1%)과 같다');
});

test('③ 책·장르 곡도 폰(postFile · postSong)과 같은 문서 바이트', { skip: W && existsSync(`${W}/phone/ui/store/file-adapter.ts`) ? false : '지갑의 책·파일 판매(file-adapter.ts)가 없어 건너뜀' }, async () => {
  for (const f of ['core/creator/product-file.ts', 'core/creator/music-genre.ts', 'core/market/music-chart.ts']) assert.equal(sha(readFileSync(f)), sha(readFileSync(`${W}/${f}`)), `지갑과 다른 core: ${f}`);
  const P = await moduleOf({ stdin: { contents: `export * from '${W}/phone/ui/store/music-adapter.ts'; export { draftProduct, signProduct, readFeeTrack } from '${W}/phone/ui/store/adapter.ts'; export { withDeliverDoor } from '${W}/core/creator/deliver-door.ts'; export { signMessageWithKeyForTest } from '${W}/core/signer/test-key.ts'; export { cidV1RawOf } from '${W}/core/creator/media-ref.ts'; export { sha256Hex } from '${W}/core/creator/bytes.ts'; export { EMBEDDED_FEE_TRACK_ENVELOPE, EMBEDDED_FEE_TRACK_LAUNCH_HEIGHT } from '${W}/core/creator/fee-track-embedded.ts';`, resolveDir: process.cwd(), loader: 'ts' }, nodePaths: [new URL('../node_modules', import.meta.url).pathname] });
  const fee = P.readFeeTrack({ track: P.EMBEDDED_FEE_TRACK_ENVELOPE.track, signature: P.EMBEDDED_FEE_TRACK_ENVELOPE.signature, launchHeight: P.EMBEDDED_FEE_TRACK_LAUNCH_HEIGHT });
  for (const input of [{ ...BOOK, intro: '' }, { ...FILES, intro: '' }, { ...INPUT, intro: '', genre: 'ballad' }]) {
    const file = input.kind === 'book' || input.kind === 'digital';
    const c = P.draftProduct({ title: input.title, priceText: input.priceText, kind: input.kind ?? 'music', sharePct: 0, media: [] }, { seller: SHOP_PUB, payTo: PAY_TO, fee, locale: 'ko' });
    assert.ok(c.ok, JSON.stringify(c));
    const draft = P.withDeliverDoor(P.withProductExt(file ? c.value : P.withMusicGenre(c.value, input.genre), 'songSource', P.songSourceOf(input.song.bytes)), DOOR);
    const productId = P.draftProductId(draft), locked = P.lockSong({ productId, song: input.song, rng: seededRng(), path: file ? P.fileProductPath(input.song.name) : undefined });
    const urls = [`https://desk-7.tail1a2b.ts.net/ipfs/bafkrei${sha(locked.sealed.cipher).slice(0, 52)}`];
    const lock = P.songLockSection(locked, P.cidV1RawOf(P.sha256Hex(locked.sealed.cipher)), urls, { downloadDays: input.downloadDays, format: file ? undefined : P.songFormatOf(input.song.name, input.song.mime) });
    const phone = await P.signProduct(P.withSongLock(draft, lock), async m => P.signMessageWithKeyForTest(m, SHOP));
    const posted = await S.songSellSession({ ...fakeDesk().ports, rng: seededRng() }, on).post(input);
    assert.equal(posted.productId, productId); assert.equal(hex(posted.bytes), hex(phone.bytes), `${input.title}: 폰과 같은 바이트`);
  }
});

test('③ 데스크탑 문서 자체: core verifyProductDoc·verifyProductDocExt·verifyProductLock 통과 · 판매자 = 가게 열쇠 · 잠금은 사람 손 전달 · 미리듣기 칸 없음', async () => {
  const d = fakeDesk();
  const p = await S.songSellSession({ ...d.ports, rng: seededRng() }, on).post(INPUT);
  const v = S.verifyProductDoc(p.bytes);
  assert.equal(v.productId, p.productId); assert.equal(v.docHash, p.docHash);
  assert.notEqual(p.productId, p.docHash, '잠긴 상품: 상품 ID = 잠금 칸을 뺀 본문 해시');
  S.verifyProductDocExt(p.doc, { expectedId: p.productId });
  const L = S.verifyProductLock(p.doc, { expectedId: p.productId, expectedSeller: SHOP_PUB });
  assert.equal(p.doc.seller, SHOP_PUB); assert.equal(p.doc.payTo, PAY_TO); assert.equal(p.doc.kind, 'music'); assert.equal(p.doc.price, '500000000');
  assert.deepEqual(L.holder.lock.deliver, ['manual']);
  assert.equal(L.holder.lock.files[0].cid, S.cidV1RawOf(sha(d.st.stored.get(p.storeCid))));
  assert.deepEqual(p.doc.x.songSource, { sha256: sha(SONG.bytes), size: SONG.bytes.length });
  assert.deepEqual(p.doc.x.translations, { ko: { title: INPUT.title, description: INPUT.intro } });
  assert.equal(p.doc.x.preview, undefined, '폰 postSong 과 같이 미리듣기 칸은 싣지 않는다');
  assert.equal(d.st.payToKeys[0], `desk/${sha(SONG.bytes).slice(0, 24)}`, '곡마다 받는 주소 이름표');
  assert.equal(d.st.registered.get(p.productId), new TextDecoder().decode(p.bytes), '판매 창구 목록(폰 상품과 같은 자리)에 등록');
});

/* ── ④ 가게 열쇠 아님 · 취소 ── */
test('판매 창구 공개키: 노래·책·파일 모두 서명 안에 싣는다 · 못 얻거나 모양이 틀리면 잠그지도 서명하지도 않는다', async () => {
  for (const input of [INPUT, BOOK, FILES]) assert.equal((await S.songSellSession({ ...fakeDesk().ports, rng: seededRng() }, on).post(input)).doc.x.deliverDoor, DOOR);
  for (const door of [async () => null, async () => 'ff'.repeat(32), async () => DOOR.toUpperCase(), async () => { throw new Error('x'); }]) {
    const d = fakeDesk(); d.ports.door = door;
    await assert.rejects(S.songSellSession({ ...d.ports, rng: seededRng() }, on).post(INPUT), e => e.code === 'seller' && e.message === S.SAY.door);
    assert.equal(d.rust.calls.length + d.st.puts + d.st.publishes + d.st.registered.size, 0);
  }
});

test('1 RVN 미만: 창구가 받아 준다 — 이용료 면제선 아래·위, 실제 주문 나누기 → 손으로 보내기 · 자동 판정 둘 다 통과', async () => {
  for (const priceText of ['0.02', '0.5', '0.99999999', '1']) {
    const d = fakeDesk(), p = await S.songSellSession({ ...d.ports, rng: seededRng() }, on).post({ ...INPUT, priceText });
    const pv = S.verifyProductLock(p.doc, { expectedId: p.productId }), { BUYER, order, tx, txid } = buyerPays(pv), kp = S.newLockKeypair();
    const text = S.encodeProductLockRequest(await S.createLockRequest({ asset: pv.holder.asset, txid, lockPub: kp.pub, at: 1_796_000_000, sign: async m => S.signMessageForTest(m, BUYER) }), order);
    const g = S.handDeliver({ requestText: text, product: pv, key: unhex(d.st.keys.get(`p.${p.productId}`)), tx, ledger: realLedger(), now: 1_796_000_100 });
    assert.ok(g.ok, `${priceText}: ${JSON.stringify(g)}`);
    const j = S.judgeProductAuto({ order: { request: text }, product: pv, key: unhex(d.st.keys.get(`p.${p.productId}`)), tx, ledger: realLedger(), now: 1_796_000_100 });
    assert.ok(j.kind === 'judged' && j.verdict.ok, `${priceText}: ${JSON.stringify({ ...j, tx: null })}`);
  }
});

test('④ 문서 판매자 ≠ 가게 열쇠 → 서명 거절 · 취소 → 보관한 곡을 빼고 아무것도 올리지 않음', async () => {
  // Rust 쪽: 본문 seller 가 가게 열쇠가 아니면 거절.
  const a = fakeDesk({ seller: S.compressedPubHex(OTHER) });
  await assert.rejects(S.songSellSession({ ...a.ports, rng: seededRng() }, on).post(INPUT), e => e.code === 'sign');
  assert.equal(a.st.publishes, 0); assert.equal(a.st.registered.size, 0); assert.equal(a.st.stored.size, 0); assert.equal(a.st.dropped.length, 1);
  // core 쪽: Rust 가 다른 열쇠로 서명해 와도 core(signMessageWith publicKey = body.seller)가 받지 않는다.
  const b = fakeDesk({ signKey: OTHER, seller: SHOP_PUB });
  const port = fakeRustSign(OTHER).port;
  b.ports.signerFor = (kind, body) => port.signerFor(kind, { ...body, seller: S.compressedPubHex(OTHER) });
  await assert.rejects(S.songSellSession({ ...b.ports, rng: seededRng() }, on).post(INPUT), e => e.code === 'sign');
  assert.equal(b.st.publishes, 0); assert.equal(b.st.stored.size, 0);
  // 확인 창에서 취소.
  const c = fakeDesk({ sign: { declined: true } });
  await assert.rejects(S.songSellSession({ ...c.ports, rng: seededRng() }, on).post(INPUT), e => e.code === 'sign' && /아무것도 올라가지 않았어요/.test(e.message));
  assert.equal(c.st.publishes + c.st.registered.size + c.st.stored.size, 0);
  assert.deepEqual(c.st.dropped.length, 1, '보관 자리에서 뺐다');
});

/* ── ⑤ 열쇠 보관 ── */
test('⑤ 열쇠 보관 실패 → 서명·올리기 없음 · 같은 상품 ID 에 다른 열쇠 → 거절', async () => {
  const a = fakeDesk({ keyPutFails: true });
  await assert.rejects(S.songSellSession({ ...a.ports, rng: seededRng() }, on).post(INPUT), e => e.code === 'key');
  assert.equal(a.rust.calls.length, 0, '서명 안 함'); assert.equal(a.st.publishes, 0); assert.equal(a.st.stored.size, 0);
  // 다시 읽은 값이 다르면(보관이 조용히 실패) 올리지 않는다.
  const b = fakeDesk({ keyGet: (name, st) => (st.keys.has(name) ? unhex('ee'.repeat(32)) : null) });
  await assert.rejects(S.songSellSession({ ...b.ports, rng: seededRng() }, on).post(INPUT), e => e.code === 'key-exists');
  assert.equal(b.rust.calls.length + b.st.publishes, 0);
  // 처음 읽을 때는 없었는데(경합) 쓰려니 다른 열쇠가 있다 → Rust EXISTS → 거절.
  let first = true;
  const c = fakeDesk({ keyGet: (name, st) => { if (first) { first = false; st.keys.set(name, 'dd'.repeat(32)); return null; } const h = st.keys.get(name); return h ? unhex(h) : null; } });
  await assert.rejects(S.songSellSession({ ...c.ports, rng: seededRng() }, on).post(INPUT), e => e.code === 'key-exists');
  assert.equal(c.rust.calls.length + c.st.publishes, 0);
  assert.equal(c.st.keys.get(`p.${[...c.st.keys.keys()][0].slice(2)}`), 'dd'.repeat(32), '있던 열쇠는 덮어쓰지 않는다');
  // 취소 뒤 다시 누르면 이미 둔 같은 열쇠로 다시 잠근다(새 열쇠로 EXISTS 가 나지 않는다).
  const d = fakeDesk({ sign: { declined: true } });
  await assert.rejects(S.songSellSession({ ...d.ports, rng: seededRng() }, on).post(INPUT));
  const kept = [...d.st.keys.values()][0];
  const again = fakeDesk(); again.st.keys = d.st.keys; again.ports.keys.get = async n => { const h = d.st.keys.get(n); return h ? unhex(h) : null; };
  again.ports.keys.put = async (n, k) => { if (d.st.keys.get(n) && d.st.keys.get(n) !== hex(k)) throw new Error('EXISTS'); d.st.keys.set(n, hex(k)); };
  const p = await S.songSellSession({ ...again.ports, rng: seededRng('other') }, on).post(INPUT);
  assert.equal(d.st.keys.get(`p.${p.productId}`), kept);
});

/* ── ⑥ 올리기 실패 · 다시 읽기 ── */
test('⑥ 올리기 실패(409·422·네트워크)·다시 읽기 어긋남 → 「올라감」 없음 · 다시 눌러도 같은 바이트(서버에 하나)', async () => {
  for (const [status, word] of [[409, /다른 판/], [422, /확인할 수 없어요/], [0, /답을 받지 못했어요/], [429, /잠시 후/], [503, /인터넷/]]) {
    const d = fakeDesk({ publish: async () => ({ status, body: null }) });
    const s = S.songSellSession({ ...d.ports, rng: seededRng() }, on);
    await assert.rejects(s.post(INPUT), e => e.code === 'publish' && word.test(e.message), String(status));
    assert.equal(s.isPublished(), false);
  }
  // 서버가 200 이라 해도 상품 ID·판 해시가 다르면 믿지 않는다.
  const liar = fakeDesk({ publish: async () => ({ status: 200, body: { ok: true, id: 'ab'.repeat(32), tip: 'cd'.repeat(32) } }) });
  await assert.rejects(S.songSellSession({ ...liar.ports, rng: seededRng() }, on).post(INPUT), e => e.code === 'publish');
  // 다시 읽기가 다른 판을 말하면 「올라감」 없음.
  const mis = fakeDesk({ readback: async () => ({ productId: 'ab'.repeat(32), tipHash: 'cd'.repeat(32) }) });
  const ms = S.songSellSession({ ...mis.ports, rng: seededRng() }, on);
  await assert.rejects(ms.post(INPUT), e => e.code === 'readback');
  assert.equal(ms.isPublished(), false); assert.equal(mis.st.reads, 3, '세 번까지 다시 읽는다');
  // 한 번 실패 → 다시 누름: 새로 잠그거나 서명하지 않고 같은 바이트를 다시 보낸다. 서버에는 한 행.
  let fail = true;
  const d = fakeDesk({ publish: async () => (fail ? ((fail = false), { status: 0, body: null }) : null) });
  const s = S.songSellSession({ ...d.ports, rng: seededRng() }, on);
  await assert.rejects(s.post(INPUT));
  const first = s.current();
  const p = await s.post(INPUT);
  assert.equal(p.docHash, first.docHash); assert.equal(hex(p.bytes), hex(first.bytes));
  assert.equal(d.rust.calls.length, 1, '서명은 한 번'); assert.equal(d.st.puts, 1, '보관도 한 번');
  await s.post(INPUT);
  assert.equal(d.st.server.size, 1, '서버에 같은 문서 하나');
  assert.equal(s.isPublished(), true);
});

/* ── ⑦ 권리 확인 ── */
test('⑦ 권리 확인을 안 켜면 서명을 부르지 않는다(보관·열쇠·올리기도 0)', async () => {
  const d = fakeDesk();
  await assert.rejects(S.songSellSession({ ...d.ports, rng: seededRng() }, on).post({ ...INPUT, rights: false }), e => e.code === 'problems' && e.problems.includes(S.RIGHTS_PROBLEM));
  assert.equal(d.rust.calls.length + d.st.puts + d.st.keys.size + d.st.publishes + d.st.payToKeys.length, 0);
  // 곡이 아닌 파일·이름만 바꾼 파일도 아무것도 부르지 않는다.
  await assert.rejects(S.songSellSession(d.ports, on).post({ ...INPUT, song: { name: 'a.wav', mime: 'audio/wav', bytes: new TextEncoder().encode('%PDF-1.4 hello') } }), e => e.code === 'problems');
  await assert.rejects(S.songSellSession(d.ports, on).post({ ...INPUT, song: { name: 'a.pdf', mime: 'application/pdf', bytes: new TextEncoder().encode('%PDF-1.4') } }), e => e.code === 'problems');
  await assert.rejects(S.songSellSession(d.ports, on).post({ ...INPUT, downloadDays: 7 }), e => e.code === 'problems');
  assert.equal(d.rust.calls.length + d.st.puts, 0);
});

/* ── ⑧ 끝까지 ── */
test('⑧ 끝까지: 올리기 → /r/<상품 ID> 읽힘 → (가짜) 결제 → 내가 보고 보내기 → 산 사람이 열어 원본과 같은 바이트 · 자동 보내기는 건드리지 않음', async () => {
  const d = fakeDesk();
  const p = await S.songSellSession({ ...d.ports, rng: seededRng() }, on).post(INPUT);
  // /r/<상품 ID> 와 /r/<판 해시> 둘 다 같은 문서.
  assert.deepEqual(await d.ports.readback(p.productId), { productId: p.productId, tipHash: p.docHash });
  const pv = S.verifyProductLock(JSON.parse(d.st.server.get(p.docHash)), { expectedId: p.productId });
  // 미리듣기: 폰 postSong 처럼 미리듣기 칸이 없다(이 판에서는 건너뜀 — 보고서 참고).
  assert.equal(pv.doc.x.preview, undefined);
  // 산 사람: 주문(판매자 몫 + 이용료 1% + 메모) 결제 → 열람 요청 글(RVPQ1).
  const BUYER = unhex('44'.repeat(32)), payer = S.addressOfPublicKey(unhex(S.compressedPubHex(BUYER)));
  const split = S.productShareSplit(pv, { feeBps: 100, sharer: null, buyer: payer });
  const order = S.shareSplitOrder(pv, split, { buyerKeyHash: sha('bk'), nonce: 'ab'.repeat(16) });
  const outs = S.shareSplitOutputs(pv, split, order, S.encodeOrderMemo(S.orderHash(order)));
  const txid = '5a'.repeat(32);
  const tx = { txid, confirmations: 1, blockHeight: 100, inputAddresses: [payer], outputs: outs.map(o => ({ atoms: o.atoms, scriptHex: o.scriptHex ?? S.p2pkhScriptHex(o.address) })) };
  const kp = S.newLockKeypair();
  const req = S.encodeProductLockRequest(await S.createLockRequest({ asset: pv.holder.asset, txid, lockPub: kp.pub, at: 1_796_000_000, sign: async m => S.signMessageForTest(m, BUYER) }), order);
  const K = unhex(d.st.keys.get(`p.${p.productId}`));
  // 결제 확인 전(거래 없음)에는 보내지 않는다.
  const early = S.handDeliver({ requestText: req, product: pv, key: K, tx: null, ledger: realLedger(), now: 1_796_000_100 });
  assert.equal(early.ok, false); assert.equal(early.wait, true);
  // 이용료 출력이 없는 결제는 못 줌.
  const noFee = S.handDeliver({ requestText: req, product: pv, key: K, tx: { ...tx, outputs: tx.outputs.filter((_, i) => outs[i].role !== 'fee') }, ledger: realLedger(), now: 1_796_000_100 });
  assert.equal(noFee.ok, false);
  const g = S.handDeliver({ requestText: req, product: pv, key: K, tx, ledger: realLedger(), now: 1_796_000_100 });
  assert.ok(g.ok, JSON.stringify(g));
  // 산 사람이 연다: 상품 문서의 잠금 정보 + 판매자 보관 자리의 암호문.
  const k = S.openProductLockGrant({ grantText: g.grant, product: pv, txid, lockPriv: kp.priv });
  const cipher = d.st.stored.get(p.storeCid);
  assert.equal(pv.holder.lock.files[0].cipher.urls[0], `https://desk-7.tail1a2b.ts.net/ipfs/${p.storeCid}`, '산 사람은 문서의 주소로 이 컴퓨터에서 받는다');
  const plain = await S.decryptToMemory({ key: k, asset: pv.holder.asset, file: pv.holder.lock.files[0], read: async (o, n) => cipher.slice(o, o + n) });
  assert.equal(hex(plain), hex(SONG.bytes), '원본과 같은 바이트');
  // 자동 보내기: 흐름(core)에는 켜는 명령이 없고, 화면은 처음 한 번 묻는 창(askSend)에서 사람이 「계속」을 누른 뒤 한 곳에서만 켠다.
  assert.doesNotMatch(readFileSync('src/song-sell-core.ts', 'utf8'), /auto_deliver_set/);
  const ui = readFileSync('src/song-sell.ts', 'utf8'), ask = ui.slice(ui.indexOf('async function askSend'), ui.indexOf('async function goPress'));
  assert.equal(ui.split('auto_deliver_set').length - 1, 1); assert.match(ask, /go\.onclick = async \(\) => \{\s*if \(auto\(\)\) \{[\s\S]*auto_deliver_set", \{ on: true \}/);
});
/* ── 12-17 책·디지털 파일 · 장르 ── */
const enc = new TextEncoder();
/** 압축 안 한 zip(저장 방식) — 시험용. */
function zip(files) {
  const locals = [], centrals = []; let off = 0;
  for (const [name, body] of files) {
    const n = Buffer.from(name), b = Buffer.from(body), head = Buffer.alloc(24);
    head.writeUInt32LE(b.length, 12); head.writeUInt32LE(b.length, 16); head.writeUInt16LE(n.length, 20);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4, 20, 0]), head, n, b]), mid = Buffer.alloc(14); mid.writeUInt32LE(off, 10);
    centrals.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 20, 0, 20, 0]), head, mid, n])); locals.push(local); off += local.length;
  }
  const c = Buffer.concat(centrals), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(c.length, 12); end.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...locals, c, end]));
}
const PDF = { name: '비밀 원고 최종.PDF', mime: 'application/pdf', bytes: enc.encode('%PDF-1.7\n작은 책 한 권') };
const ZIP = { name: 'brushes.zip', mime: 'application/zip', bytes: zip([['그림/1.png', 'x'], ['읽어보기.txt', 'y']]) };
const BOOK = { ...INPUT, kind: 'book', title: '작은 책', intro: '', song: PDF }, FILES = { ...INPUT, kind: 'digital', title: '붓 모음', song: ZIP };

test('⑨ 책·디지털: 같은 길로 올라감 — 문서 kind · 경로 file.<확장자>(파일 이름은 공개되지 않음) · 소리 형식 칸 없음 · 파일 지문 · 열쇠 보관 → 서명 → 올리기 순서 · 이용료 1%', async () => {
  for (const [input, path] of [[BOOK, 'file.pdf'], [FILES, 'file.zip']]) {
    const d = fakeDesk(), order = [];
    const put = d.ports.keys.put, sign = d.ports.signerFor, pub = d.ports.publish;
    d.ports.keys.put = async (n, k) => { order.push('key'); return put(n, k); };
    d.ports.signerFor = (kind, body) => { order.push('sign'); return sign(kind, body); };
    d.ports.publish = async doc => { order.push('publish'); return pub(doc); };
    const p = await S.songSellSession({ ...d.ports, rng: seededRng(input.kind) }, on).post({ ...input, genre: 'rock' });
    assert.deepEqual(order, ['key', 'sign', 'publish']);
    const v = S.verifyProductLock(p.doc, { expectedId: p.productId, expectedSeller: SHOP_PUB });
    assert.equal(v.doc.kind, input.kind); assert.equal(v.doc.feeBps, 100);
    assert.equal(v.holder.lock.files.length, 1);
    const f = v.holder.lock.files[0];
    assert.equal(f.path, path); assert.equal(f.plainSize, input.song.bytes.length); assert.ok(!('format' in f), '소리 형식 칸은 옛 앱이 거절한다');
    assert.deepEqual(v.holder.lock.deliver, ['manual']);
    assert.deepEqual(v.doc.x.songSource, { sha256: sha(input.song.bytes), size: input.song.bytes.length });
    assert.ok(!('genre' in v.doc.x), '장르는 음악에만');
    assert.ok(!JSON.stringify(p.doc).includes(input.song.name), '파일 이름은 문서에 없다');
    assert.ok(!Buffer.from(d.st.stored.get(p.storeCid)).includes(Buffer.from(input.song.bytes)), '보관된 것은 잠긴 바이트');
  }
});

test('⑨ 책·디지털 거절: 형식·위장·압축 안 프로그램·80MB·권리·종류 밖 → 서명·보관·올리기 0', async () => {
  const big = new Uint8Array(80 * 1024 * 1024 + 1); big.set(enc.encode('%PDF-1.7'));
  const bad = [
    [{ ...BOOK, song: ZIP }, /책은 PDF·EPUB/], [{ ...BOOK, song: SONG }, /책은 PDF·EPUB/], [{ ...BOOK, song: { ...PDF, bytes: enc.encode('<!doctype html>') } }, /실제 내용이 달라요/],
    [{ ...BOOK, song: { ...PDF, bytes: enc.encode('MZ' + ' '.repeat(80)) } }, /실행 파일/], [{ ...BOOK, song: { ...PDF, bytes: big } }, /80MB/],
    [{ ...FILES, song: { ...ZIP, bytes: zip([['a/설치.EXE', 'x']]) } }, /실행 파일/], [{ ...FILES, song: { ...ZIP, bytes: zip([['go.url', 'x']]) } }, /실행 파일/],
    [{ ...FILES, song: { name: 'a.html', mime: 'text/html', bytes: enc.encode('<p>') } }, /파일만 올릴 수 있어요/],
    [{ ...BOOK, rights: false }, /./], [{ ...BOOK, kind: 'game' }, /./], [{ ...BOOK, downloadDays: 7 }, /./],
  ];
  for (const [input, word] of bad) {
    const d = fakeDesk();
    await assert.rejects(S.songSellSession({ ...d.ports, rng: seededRng() }, on).post(input), e => e.code === 'problems' && word.test(e.problems.join(' ')), String(word));
    assert.equal(d.rust.calls.length + d.st.puts + d.st.keys.size + d.st.publishes + d.st.payToKeys.length, 0);
  }
  const no = fakeDesk();
  await assert.rejects(S.songSellSession({ ...no.ports, rng: seededRng() }, on).post({ ...BOOK, rights: false }), e => e.problems.includes(S.FILE_RIGHTS_PROBLEM));
});

test('⑨ 장르: 고르면 서명 본문 x.genre · 안 고르면 칸 없음(옛 곡과 같은 바이트) · 모르는 값 거절', async () => {
  const run = async genre => S.songSellSession({ ...fakeDesk().ports, rng: seededRng() }, on).post({ ...INPUT, ...genre });
  const none = await run({}), nul = await run({ genre: null }), bal = await run({ genre: 'ballad' });
  assert.equal(hex(none.bytes), hex(nul.bytes)); assert.ok(!('genre' in none.doc.x));
  assert.equal(bal.doc.x.genre, 'ballad'); assert.notEqual(bal.productId, none.productId);
  S.verifyProductLock(bal.doc, { expectedId: bal.productId, expectedSeller: SHOP_PUB });
  await assert.rejects(run({ genre: 'polka' }), e => e.code === 'problems');
});

test('⑨ 책·디지털 전달: 결제 1% → 손으로 보내기 · 판매 창구 자동 보내기 둘 다 열람 글 → 산 사람이 연 바이트 = 원본', async () => {
  for (const input of [BOOK, FILES]) {
    const d = fakeDesk();
    const p = await S.songSellSession({ ...d.ports, rng: seededRng(input.title) }, on).post(input);
    const doc = d.st.registered.get(p.productId), pv = S.verifyProductLock(JSON.parse(doc), { expectedId: p.productId }), key = unhex(d.st.keys.get(`p.${p.productId}`));
    const b = await buy5(pv, input.title);
    const open = async grantText => {
      const k = S.openProductLockGrant({ grantText, product: pv, txid: b.txid, lockPriv: LOCK5.priv }), cipher = d.st.stored.get(p.storeCid);
      const plain = await S.decryptToMemory({ key: k, asset: pv.holder.asset, file: pv.holder.lock.files[0], read: async (o, n) => cipher.slice(o, o + n) });
      assert.equal(hex(plain), hex(input.song.bytes), '원본과 같은 바이트');
    };
    const hand = S.handDeliver({ requestText: b.text, product: pv, key, tx: b.tx(6), ledger: realLedger(), now: 1_796_000_100 });
    assert.ok(hand.ok, JSON.stringify(hand)); await open(hand.grant);
    const eng = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }], on: true, key });
    eng.chain.set(b.txid, () => b.tx(6)); eng.post(b.text);
    await eng.e.tick();
    const o = eng.q().orders.find(x => x.txid === b.txid);
    assert.equal(o?.state, 'delivered', JSON.stringify(o)); await open(o.grant);
    // 결제가 없으면 어느 쪽도 보내지 않는다.
    const wait = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }], on: true, key }); wait.post(b.text); await wait.e.tick();
    assert.equal(wait.q().orders[0].grant, undefined);
  }
});

function realLedger() {
  const list = [];
  return { list: (asset, txid) => list.filter(e => e.asset === asset && e.txid === txid), add: e => list.push(e) };
}

/* ── 화면 문구 ── */
test('화면 문구: 금지어 0 · 단추 줄바꿈 금지 · 「올라감」 문구는 확인 뒤에만', () => {
  const ui = readFileSync('src/song-sell.ts', 'utf8'), copy = readFileSync('src/song-sell-copy.ts', 'utf8'), css = readFileSync('src/song-sell.css', 'utf8');
  const shown = [...ui.matchAll(/"([^"\n]*[가-힣][^"\n]*)"/g)].map(m => m[1]).concat(Object.keys(S.SAY).map(k => S.SAY[k]));
  for (const word of ['열쇠', '스트리밍', '에스크로', '보장', '보호', '안전', '수익', '투자', '시세']) {
    for (const s of shown) assert.ok(!s.includes(word), `${word}: ${s}`);
  }
  assert.match(css, /\.ss-page button[^{]*\{[^}]*white-space:\s*nowrap/);
  assert.ok(copy.includes('도장 완료 · 장터에 올라감'));
  // 「도장 완료」는 post() 가 끝난 뒤 + 도장이 내려앉은 뒤에만.
  assert.match(ui, /const posted = await session\.post\(/);
  assert.ok(ui.indexOf('await landed') > ui.indexOf('const posted = await session.post('), '도장 착지를 기다린 뒤에만 완료 문구');
});

/* ── 12-14 2차(페이블 F1 · P2 · 아스트라 P1) ── */
function buyerPays(pv) {
  const BUYER = unhex('44'.repeat(32)), payer = S.addressOfPublicKey(unhex(S.compressedPubHex(BUYER)));
  const split = S.productShareSplit(pv, { feeBps: 100, sharer: null, buyer: payer });
  const order = S.shareSplitOrder(pv, split, { buyerKeyHash: sha('bk'), nonce: 'cd'.repeat(16) });
  const outs = S.shareSplitOutputs(pv, split, order, S.encodeOrderMemo(S.orderHash(order)));
  const txid = '6b'.repeat(32);
  const tx = { txid, confirmations: 1, blockHeight: 100, inputAddresses: [payer], outputs: outs.map(o => ({ atoms: o.atoms, scriptHex: o.scriptHex ?? S.p2pkhScriptHex(o.address) })) };
  return { BUYER, order, tx, txid };
}

test('F1 다시 켠 뒤 같은 곡을 다시 올려도: 다시 잠그거나 서명하지 않고 등록된 문서 바이트 그대로 · 옛 주문은 그대로 전달된다', async () => {
  const d = fakeDesk();
  const p1 = await S.songSellSession({ ...d.ports, rng: seededRng() }, on).post(INPUT);
  const registered = d.st.registered.get(p1.productId);
  // 옛 판으로 산 사람(다시 켜기 전 주문).
  const pv1 = S.verifyProductLock(JSON.parse(registered), { expectedId: p1.productId });
  const { BUYER, order, tx, txid } = buyerPays(pv1);
  const kp = S.newLockKeypair();
  const req = S.encodeProductLockRequest(await S.createLockRequest({ asset: pv1.holder.asset, txid, lockPub: kp.pub, at: 1_796_000_000, sign: async m => S.signMessageForTest(m, BUYER) }), order);
  // 다시 켬 = 새 세션(같은 컴퓨터 · 다른 무작위). 예전에는 같은 열쇠로 다시 잠가 새 문서가 목록을 덮었다.
  const p2 = await S.songSellSession({ ...d.ports, rng: seededRng('restart') }, on).post(INPUT);
  assert.equal(p2.reused, true);
  assert.equal(p2.docHash, p1.docHash, '같은 문서');
  assert.equal(d.rust.calls.length, 1, '서명은 처음 한 번뿐'); assert.equal(d.st.puts, 1, '다시 잠그지 않음'); assert.equal(d.st.registers, 1, '목록을 다시 쓰지 않음');
  assert.equal(d.st.registered.get(p1.productId), registered, '등록된 글 그대로');
  assert.equal(d.st.server.size, 1);
  // 옛 주문: 목록의 문서(= 처음 판)로 판정 → 전곡이 열린다.
  const pv = S.verifyProductLock(JSON.parse(d.st.registered.get(p1.productId)), { expectedId: p1.productId });
  const g = S.handDeliver({ requestText: req, product: pv, key: unhex(d.st.keys.get(`p.${p1.productId}`)), tx, ledger: realLedger(), now: 1_796_000_100 });
  assert.ok(g.ok, JSON.stringify(g));
  const k = S.openProductLockGrant({ grantText: g.grant, product: pv, txid, lockPriv: kp.priv });
  const cipher = d.st.stored.get(p1.storeCid);
  const plain = await S.decryptToMemory({ key: k, asset: pv.holder.asset, file: pv.holder.lock.files[0], read: async (o, n) => cipher.slice(o, o + n) });
  assert.equal(hex(plain), hex(SONG.bytes));
  // Rust 규칙: 같은 상품·같은 판에 다른 글은 거절(목록 그대로).
  const other = JSON.parse(registered); other.sig = 'x';
  await assert.rejects(d.ports.register(p1.productId, JSON.stringify(other)), /다른 문서/);
  assert.equal(d.st.registered.get(p1.productId), registered);
  // 기간이 다르면(상품 ID 는 같다) 다른 문서를 만들지 않고 알려 준다.
  await assert.rejects(S.songSellSession({ ...d.ports, rng: seededRng('x') }, on).post({ ...INPUT, downloadDays: 365 }), e => e.code === 'problems' && e.message === S.SAY.days);
  assert.equal(d.rust.calls.length, 1);
});

test('같은 상품을 다시 올릴 때: 이 컴퓨터의 열쇠가 등록된 문서를 잠근 그 열쇠가 아니면(또는 없으면) 올리지 않는다 · 서명·목록·올리기 0', async () => {
  for (const [swap, code, say] of [['ab'.repeat(32), 'key-exists', S.SAY.keyWrong], ['ab'.repeat(16), 'key-exists', S.SAY.keyWrong], [null, 'key', S.SAY.keyLost]]) {
    const d = fakeDesk();
    const p1 = await S.songSellSession({ ...d.ports, rng: seededRng() }, on).post(INPUT);
    const name = `p.${p1.productId}`, before = d.st.registered.get(p1.productId);
    if (swap) d.st.keys.set(name, swap); else d.st.keys.delete(name);
    let sent = 0;
    const s2 = S.songSellSession({ ...d.ports, rng: seededRng('again'), publish: async () => { sent++; return { status: 200, body: {} }; } }, on);
    await assert.rejects(s2.post(INPUT), e => e.code === code && e.message === say);
    assert.equal(sent, 0); assert.equal(d.rust.calls.length, 1); assert.equal(d.st.puts, 1);
    assert.equal(d.st.registered.get(p1.productId), before); assert.equal(d.st.keys.get(name), swap ?? undefined, '열쇠를 덮어쓰지 않는다');
  }
});

test('F1 등록 뒤 올리기 실패 → 다시 켬 → 다시 누름: 같은 문서로 끝난다(서명 한 번) · 실패는 「서명 뒤 실패」로 표시', async () => {
  let fail = true;
  const d = fakeDesk({ publish: async () => (fail ? { status: 503, body: null } : null) });
  const s1 = S.songSellSession({ ...d.ports, rng: seededRng() }, on);
  await assert.rejects(s1.post(INPUT), e => e.code === 'publish' && e.signed === true);
  const first = s1.current();
  assert.deepEqual({ productId: d.st.pending.productId, storeCid: d.st.pending.storeCid }, { productId: first.productId, storeCid: first.storeCid }, '못 올린 판을 기억(재시작해도)');
  fail = false;
  const s2 = S.songSellSession({ ...d.ports, rng: seededRng('restart') }, on);
  const p = await s2.post(INPUT);
  assert.equal(p.docHash, first.docHash); assert.equal(hex(p.bytes), hex(first.bytes));
  assert.equal(d.rust.calls.length, 1, '서명 한 번'); assert.equal(d.st.puts, 1);
  assert.equal(d.st.server.size, 1); assert.equal(d.st.pending, null, '올라가면 기억을 지운다');
  // 같은 세션에서 칸을 바꿔 다시 누르면(화면은 잠그지만) 새로 잠그지 않는다.
  const d2 = fakeDesk({ publish: async () => ({ status: 0, body: null }) });
  const s3 = S.songSellSession({ ...d2.ports, rng: seededRng() }, on);
  await assert.rejects(s3.post(INPUT));
  await assert.rejects(s3.post({ ...INPUT, priceText: '12.5' }), e => e.code === 'signed');
  assert.equal(d2.rust.calls.length, 1); assert.equal(d2.st.puts, 1);
});

test('P2 못 올린 판 치우기: 다른 곡을 준비할 때 · 「처음부터 다시」 — 장터에 없다고 확인될 때만 목록·보관 곡을 뺀다', async () => {
  // 지난번 못 올린 판 A → 다음 곡 B 준비 때: 장터에 A 없음 → A 를 빼고 A 의 곡도 뺀다.
  let fail = true;
  const d = fakeDesk({ publish: async () => (fail ? { status: 503, body: null } : null) });
  await assert.rejects(S.songSellSession({ ...d.ports, rng: seededRng() }, on).post(INPUT));
  const A = { ...d.st.pending };
  fail = false;
  const pB = await S.songSellSession({ ...d.ports, rng: seededRng('b') }, on).post({ ...INPUT, title: '새벽 신호' });
  assert.notEqual(pB.productId, A.productId);
  assert.equal(d.st.registered.has(A.productId), false, 'A 는 목록에서 뺐다');
  assert.ok(d.st.dropped.includes(A.storeCid), 'A 의 곡도 뺐다');
  assert.ok(d.st.registered.has(pB.productId)); assert.equal(d.st.pending, null);
  // 확인 못 함(unknown) → 아무것도 바꾸지 않는다.
  let fail2 = true;
  const e = fakeDesk({ publish: async () => (fail2 ? { status: 503, body: null } : null), unregister: async () => 'unknown' });
  await assert.rejects(S.songSellSession({ ...e.ports, rng: seededRng() }, on).post(INPUT));
  const A2 = { ...e.st.pending }; fail2 = false;
  await S.songSellSession({ ...e.ports, rng: seededRng('b') }, on).post({ ...INPUT, title: '새벽 신호' });
  assert.ok(e.st.registered.has(A2.productId), '모르면 그대로'); assert.ok(!e.st.dropped.includes(A2.storeCid));
  // 「처음부터 다시」: 장터에 없음 → 목록·곡 빼기 · 세션 비움.
  const f = fakeDesk({ publish: async () => ({ status: 503, body: null }) });
  const sf = S.songSellSession({ ...f.ports, rng: seededRng() }, on);
  await assert.rejects(sf.post(INPUT));
  const c = sf.current();
  assert.equal(await sf.discard(), 'removed');
  assert.equal(f.st.registered.size, 0); assert.ok(f.st.dropped.includes(c.storeCid)); assert.equal(sf.current(), null); assert.equal(f.st.pending, null);
  // 장터에 이미 있으면 버리지 않는다.
  const g = fakeDesk({ readback: async () => null });
  const sg = S.songSellSession({ ...g.ports, rng: seededRng() }, on);
  await assert.rejects(sg.post(INPUT), e2 => e2.code === 'readback');
  assert.equal(await sg.discard(), 'published');
  assert.ok(g.st.registered.size === 1 && g.st.dropped.length === 0);
  // 올라간 곡의 암호문은 빼지 못한다(문서에 적혀 있다).
  await g.ports.dropCipher(sg.current().storeCid);
  assert.ok(g.st.refusedDrops.includes(sg.current().storeCid));
});

test('가격: 「12,5」 는 125 가 아니다(쉼표 거절) · 정산 줄은 확인 전 일정이면 숫자를 만들지 않는다', async () => {
  assert.equal(S.priceAtoms('12,5'), null); assert.equal(S.priceAtoms('1,000'), null);
  assert.equal(S.priceAtoms('12.5'), '1250000000'); assert.equal(S.priceAtoms('5'), '500000000');
  assert.equal(S.priceProblem('12,5'), S.PRICE_COMMA_PROBLEM); assert.equal(S.priceProblem('abc'), S.PRICE_PROBLEM); assert.equal(S.priceProblem('12.5'), null);
  const d = fakeDesk();
  await assert.rejects(S.songSellSession({ ...d.ports, rng: seededRng() }, on).post({ ...INPUT, priceText: '12,5' }), e => e.code === 'problems' && e.problems.includes(S.PRICE_COMMA_PROBLEM));
  assert.equal(d.rust.calls.length + d.st.puts, 0);
  assert.deepEqual(S.settlementOf(S.unsignedZeroFee(), '500000000'), { verified: false }, '확인 전');
  // 확인 표시만 켠 일정(core 표식 없음)은 확인된 것이 아니다 — 숫자를 만들지 않는다.
  const flagOnly = { ...S.unsignedZeroFee(), verified: true, height: 10, track: { ...S.unsignedZeroFee().track, steps: [{ kind: 'digital', bps: 100, announcedHeight: 1, effectiveHeight: 1 }] } };
  assert.deepEqual(S.settlementOf(flagOnly, '500000000'), { verified: false }, '표시만 켠 일정');
  // 실린 대표 서명 일정 + 지금 높이 → 그 높이에 적용 중인 단계 = 1%(core kindAppliedBps).
  const st = S.settlementOf(S.embeddedFee(NOW_H), '500000000');
  assert.deepEqual(st, { verified: true, feeBps: 100, feeAtoms: '5000000', sellerAtoms: '495000000' }, '5 RVN → 이용료 0.05 · 받을 금액 4.95');
  assert.equal(st.feeBps, S.kindAppliedBps({ kind: 'digital', track: S.EMBEDDED_FEE_TRACK, height: NOW_H, activation: S.feeActivation({ height: NOW_H, launchHeight: LAUNCH }) }));
  // 출시 높이 전이면 그 높이의 적용 요율(0) 그대로 — 지어내지 않는다.
  assert.equal(S.settlementOf(S.embeddedFee(LAUNCH - 5), '500000000').feeBps, 0);
});

/* ── 12-14 3차 ── */
test('아스트라 P1-1 이용료: 확인 전 일정이면 올리지 않는다(아무것도 부르지 않음) — 폰 0% 주문을 데스크탑 판정(1%)이 거절하는 어긋남을 재현', async () => {
  const d = fakeDesk({ fee: async () => S.unsignedZeroFee() });
  await assert.rejects(S.songSellSession({ ...d.ports, rng: seededRng() }, on).post(INPUT), e => e.code === 'fee' && e.message === '이용료 규칙이 확인된 뒤 올릴 수 있어요.');
  assert.equal(d.rust.calls.length + d.st.puts + d.st.keys.size + d.st.publishes + d.st.payToKeys.length + d.st.registers, 0);
  // 어긋남 재현(core 그대로): 확인 전 일정에서 폰 구매 견적(kindAppliedBps)은 0% → 그 주문을 데스크탑 판정은 이용료 부족으로 거절.
  const ok = fakeDesk();
  const p = await S.songSellSession({ ...ok.ports, rng: seededRng() }, on).post(INPUT);
  const pv = S.verifyProductLock(JSON.parse(ok.st.registered.get(p.productId)), { expectedId: p.productId });
  assert.equal(S.kindAppliedBps({ kind: 'digital', track: S.unsignedZeroFee().track, height: 10, activation: S.feeActivation({ height: 10, launchHeight: 1 }) }), 0, '확인 전 일정 → 폰 견적 0%');
  const BUYER = unhex('44'.repeat(32)), payer = S.addressOfPublicKey(unhex(S.compressedPubHex(BUYER)));
  const split = S.productShareSplit(pv, { feeBps: 0, sharer: null, buyer: payer });
  const order = S.shareSplitOrder(pv, split, { buyerKeyHash: sha('bk'), nonce: 'ef'.repeat(16) });
  const outs = S.shareSplitOutputs(pv, split, order, S.encodeOrderMemo(S.orderHash(order)));
  const txid = '7c'.repeat(32);
  const tx = { txid, confirmations: 6, blockHeight: 100, inputAddresses: [payer], outputs: outs.map(o => ({ atoms: o.atoms, scriptHex: o.scriptHex ?? S.p2pkhScriptHex(o.address) })) };
  const kp = S.newLockKeypair();
  const req = S.encodeProductLockRequest(await S.createLockRequest({ asset: pv.holder.asset, txid, lockPub: kp.pub, at: 1_796_000_000, sign: async m => S.signMessageForTest(m, BUYER) }), order);
  const g = S.handDeliver({ requestText: req, product: pv, key: unhex(ok.st.keys.get(`p.${p.productId}`)), tx, ledger: realLedger(), now: 1_796_000_100 });
  assert.equal(g.ok, false, '0% 주문은 데스크탑 판정이 받지 않는다 — 그래서 확인 전에는 올리지 않는다');
  assert.equal(S.feeCeilingBps(), JSON.parse(ok.st.registered.get(p.productId)).feeBps, '화면 「이용료 최대 N%」 = 서명 문서 feeBps');
  assert.deepEqual(S.settlementOf({ ...S.unsignedZeroFee(), verified: true }, '500000000'), { verified: false }, '높이를 모르면 숫자를 만들지 않는다');
  assert.deepEqual(S.settlementOf(S.embeddedFee(), '500000000'), { verified: false }, '실린 일정이라도 높이를 모르면 숫자를 만들지 않는다');
  // 확인 표시만 켠 일정(운영 키 서명 확인 없음)도 올리지 않는다.
  const f = fakeDesk({ fee: async () => ({ ...S.unsignedZeroFee(), verified: true }) });
  await assert.rejects(S.songSellSession({ ...f.ports, rng: seededRng() }, on).post(INPUT), e => e.code === 'fee');
  assert.equal(f.st.puts + f.st.publishes + f.st.registers, 0);
});

/* ── 12-14 지갑 #53: 실린 대표 서명 일정 ── */
test('실린 서명 일정: 운영 키로 확인됨 · 문서 feeSchedule = 그 일정 해시 · feeBps = 1% · 폰 견적(quoteFee)은 track-mismatch 없이 1% · 그 1% 결제를 데스크탑 판정이 받는다', async () => {
  assert.ok(S.EMBEDDED_FEE_TRACK && S.isVerifiedFeeTrackV2(S.EMBEDDED_FEE_TRACK), '운영 키(637b441883754c03)로 확인된 일정');
  assert.equal(S.embeddedFee(NOW_H).verified, true); assert.equal(S.embeddedFee(NOW_H).launchHeight, LAUNCH);
  assert.equal(S.feeCeilingBps(), 100, '화면 「이용료 최대 1%」');
  const d = fakeDesk();
  const p = await S.songSellSession({ ...d.ports, rng: seededRng('emb') }, on).post(INPUT);
  assert.equal(p.doc.feeSchedule, S.feeTrackV2Hash(S.EMBEDDED_FEE_TRACK), '문서는 실린 서명 일정을 가리킨다');
  assert.notEqual(p.doc.feeSchedule, S.feeTrackV2Hash(S.unsignedZeroFee().track));
  assert.equal(p.doc.feeBps, 100);
  const pv = S.verifyProductLock(p.doc, { expectedId: p.productId });
  // 폰 구매 견적(core quoteFee — 폰 adapter.ts 와 같은 함수 · 같은 실린 일정 · 높이 = 팁 + 1).
  const q = S.quoteFee({ doc: pv.doc, track: S.EMBEDDED_FEE_TRACK, height: NOW_H, activation: S.feeActivation({ height: NOW_H, launchHeight: LAUNCH }) });
  assert.equal(q.appliedBps, 100); assert.equal(q.fee.feeAtoms, '5000000');
  assert.deepEqual(S.settlementOf(S.embeddedFee(NOW_H), pv.doc.price), { verified: true, feeBps: 100, feeAtoms: q.fee.feeAtoms, sellerAtoms: String(500000000n - 5000000n) }, '정산 줄 = 폰 견적');
  // 그 1% 결제 → 데스크탑 판정(judgeProductAuto 1% 바닥)이 받아 열람 허가를 만든다.
  const BUYER = unhex('55'.repeat(32)), payer = S.addressOfPublicKey(unhex(S.compressedPubHex(BUYER)));
  const split = S.productShareSplit(pv, { feeBps: q.appliedBps, sharer: null, buyer: payer });
  const order = S.shareSplitOrder(pv, split, { buyerKeyHash: sha('bk-emb'), nonce: 'ab'.repeat(16) });
  const outs = S.shareSplitOutputs(pv, split, order, S.encodeOrderMemo(S.orderHash(order)));
  const txid = '7d'.repeat(32);
  const tx = { txid, confirmations: 6, blockHeight: NOW_H, inputAddresses: [payer], outputs: outs.map(o => ({ atoms: o.atoms, scriptHex: o.scriptHex ?? S.p2pkhScriptHex(o.address) })) };
  const kp = S.newLockKeypair();
  const req = S.encodeProductLockRequest(await S.createLockRequest({ asset: pv.holder.asset, txid, lockPub: kp.pub, at: 1_796_000_000, sign: async m => S.signMessageForTest(m, BUYER) }), order);
  const g = S.handDeliver({ requestText: req, product: pv, key: unhex(d.st.keys.get(`p.${p.productId}`)), tx, ledger: realLedger(), now: 1_796_000_100 });
  assert.equal(g.ok, true, JSON.stringify(g));
});

test('「통신판매 당사자 아님」 + 운영자 정보: core 글자 그대로 · 곡 팔기 화면 · 장터 화면 · 번역 있음', () => {
  const html = S.intermediaryFooterHtml({}, 'x-legal');
  assert.ok(html.includes(S.INTERMEDIARY_NOTICE_KO) && html.includes(S.OPERATOR_INFO_KO), '두 줄');
  assert.match(html, /^<footer class="rv-legal" id="x-legal" role="note">/);
  // 12-18 페이블: 판매 화면은 접힌 한 줄(당사자 아님 문장은 그대로 늘) · 장터 첫 화면은 전부.
  assert.match(readFileSync('src/song-sell.ts', 'utf8'), /intermediaryFooterHtml\(\{\}, "ss-legal", true\)/);
  const small = S.intermediaryFooterHtml({}, 'y-legal', true);
  assert.ok(small.includes(S.INTERMEDIARY_NOTICE_KO) && small.includes(S.OPERATOR_INFO_KO) && small.includes('운영 PLAY X(엑서사이즈)'), '접힌 판도 당사자 아님 + 펼치면 전부');
  assert.match(small, /<details class="rv-legal-more"><summary>.*운영 PLAY X\(엑서사이즈\).* · .*사업자 정보.*<\/summary><p>/);
  assert.ok(S.OPERATOR_INFO_KO.startsWith('운영: PLAY X(엑서사이즈) · '), '상호 병기');
  assert.match(readFileSync('src/open-market.ts', 'utf8'), /intermediaryFooterHtml\(\{\}, 'mk-legal'\)/);
  const copy = readFileSync('src/song-sell-copy.ts', 'utf8');
  for (const k of [S.INTERMEDIARY_NOTICE_KO, S.OPERATOR_INFO_KO, S.OPERATOR_SHORT_KO, S.OPERATOR_MORE_KO]) assert.ok(copy.includes(JSON.stringify(k) + ': ['), `번역: ${k.slice(0, 12)}`);
});

test('페이블 P1 장터가 받은 판(200 ok): 다시 읽기가 늦어도 「받았어요 · 늦어지고 있어요」 · 치우지 않음 · 다시 누르면 올리지 않고 읽기만', async () => {
  let readable = false;
  const d = fakeDesk({ readback: async (h, st) => (readable && st.server.has(h) ? { productId: [...st.byId.keys()][0], tipHash: h } : null) });
  const s1 = S.songSellSession({ ...d.ports, rng: seededRng() }, on);
  await assert.rejects(s1.post(INPUT), e => e.code === 'readback' && e.accepted === true && e.signed === true && e.message === S.SAY.accepted);
  assert.equal(d.st.pending.accepted, true, '받은 즉시 accepted');
  assert.equal(s1.isAccepted(), true);
  // 「처음부터 다시」도, 다음 곡 준비도 받은 판을 치우지 않는다(unregister 자체를 부르지 않음).
  assert.equal(await s1.discard(), 'published');
  await S.songSellSession({ ...d.ports, rng: seededRng('b') }, on).post({ ...INPUT, title: '새벽 신호' }).catch(() => {});
  assert.equal(d.st.unregisters ?? 0, 0);
  assert.ok(d.st.registered.has(s1.current().productId)); assert.equal(d.st.dropped.length, 0);
  // 다시 누름: POST 없이 다시 읽기만 → 확인되면 올라감.
  const before = d.st.publishes;
  readable = true;
  const p = await s1.post(INPUT);
  assert.equal(d.st.publishes, before, '다시 올리지 않음');
  assert.equal(p.docHash, s1.current().docHash); assert.equal(s1.isPublished(), true);
  // 재시작 뒤에도(pending.accepted) 같은 규칙.
  const e = fakeDesk({ readback: async () => null });
  await assert.rejects(S.songSellSession({ ...e.ports, rng: seededRng() }, on).post(INPUT));
  const pubs = e.st.publishes;
  const s2 = S.songSellSession({ ...e.ports, rng: seededRng('restart') }, on);
  await assert.rejects(s2.post(INPUT), x => x.accepted === true);
  assert.equal(e.st.publishes, pubs, '재시작 뒤에도 다시 올리지 않고 읽기만');
  assert.equal(await s2.discard(), 'published'); assert.equal(e.st.unregisters ?? 0, 0);
});

/* ── 12-14 4차 ── */
test('아스트라 P2 받을 금액 = 장터 주문 분할 식(orderFee: 최소 출력 0.01 RVN 미만이면 이용료 0 · 올림) — 0.5 RVN·1% 는 0.5 를 받는다', async () => {
  const half = S.settlementAtBps('50000000', 100);
  assert.equal(half.feeAtoms, '0', '0.005 RVN < 최소 출력 0.01 RVN → 이용료 없음');
  assert.equal(half.sellerAtoms, '50000000', '0.495 가 아니라 0.5');
  assert.deepEqual(S.settlementAtBps('500000000', 100), { feeBps: 100, feeAtoms: '5000000', sellerAtoms: '495000000' }, '5 RVN → 0.05 · 4.95');
  // 같은 값이 core 주문 분할(산 사람이 실제로 내는 출력)과 칸 하나까지 같다.
  for (const price of ['0.5', '0.99', '1', '5', '12.34567891', '100000']) {
    const d = fakeDesk();
    const p = await S.songSellSession({ ...d.ports, rng: seededRng(price) }, on).post({ ...INPUT, priceText: price });
    const pv = S.verifyProductLock(p.doc, { expectedId: p.productId });
    for (const bps of [0, 100]) {
      const split = S.productShareSplit(pv, { feeBps: bps, sharer: null, buyer: null });
      const st = S.settlementAtBps(S.priceAtoms(price), bps);
      assert.equal(st.feeAtoms, split.feeAtoms, `${price} RVN · ${bps} 이용료`);
      assert.equal(st.sellerAtoms, split.creatorAtoms, `${price} RVN · ${bps} 받을 금액`);
    }
  }
  // settlementOf 는 이 식을 쓴다(실린 서명 일정 = 1% · 0.5 RVN 이면 이용료 0).
  const z = S.settlementOf(S.embeddedFee(NOW_H), '50000000');
  assert.deepEqual(z, { verified: true, ...S.settlementAtBps('50000000', 100) });
});

test('아스트라 P2 올리기 답을 잃음(서버는 담음) → 다시 누르면 먼저 읽어 보고, 있으면 다시 보내지 않는다', async () => {
  let lose = true;
  // 서버는 담고 나서 답이 끊긴다(연결 끊김 = 던짐).
  const d = fakeDesk({ publish: async (doc, st) => { if (!lose) return null; const v = S.verifyProductLock(doc); const h = S.productDocHash(doc); st.server.set(h, JSON.stringify(doc)); st.byId.set(v.productId, h); throw new Error('network'); } });
  const s1 = S.songSellSession({ ...d.ports, rng: seededRng() }, on);
  await assert.rejects(s1.post(INPUT), e => e.code === 'publish' && e.signed === true);
  assert.equal(d.st.publishes, 1);
  lose = false;
  const p = await s1.post(INPUT);
  assert.equal(d.st.publishes, 1, '다시 POST 하지 않음 — 읽어 보니 이미 있다');
  assert.equal(p.docHash, s1.current().docHash); assert.equal(s1.isPublished(), true); assert.equal(d.st.pending, null);
  // 재시작 뒤(같은 문서를 목록에서 다시 씀)에도 먼저 읽는다.
  lose = true;
  const e = fakeDesk({ publish: async (doc, st) => { if (!lose) return null; const v = S.verifyProductLock(doc); const h = S.productDocHash(doc); st.server.set(h, JSON.stringify(doc)); st.byId.set(v.productId, h); throw new Error('network'); } });
  await assert.rejects(S.songSellSession({ ...e.ports, rng: seededRng() }, on).post(INPUT));
  lose = false;
  await S.songSellSession({ ...e.ports, rng: seededRng('restart') }, on).post(INPUT);
  assert.equal(e.st.publishes, 1, '재시작 뒤에도 POST 한 번');
  // 서버에 없으면(정말 못 감) 읽어 본 뒤 그대로 보낸다.
  const f = fakeDesk({ publish: async () => (lose ? { status: 503, body: null } : null) });
  lose = true;
  const sf = S.songSellSession({ ...f.ports, rng: seededRng() }, on);
  await assert.rejects(sf.post(INPUT));
  lose = false;
  await sf.post(INPUT);
  assert.equal(f.st.publishes, 2); assert.equal(f.st.server.size, 1);
});

test('아스트라 P2 503 → 재시작 → 503 → 「처음부터 다시」: 처음 보관한 암호문도 치운다(하나도 남지 않음)', async () => {
  const d = fakeDesk({ publish: async () => ({ status: 503, body: null }) });
  await assert.rejects(S.songSellSession({ ...d.ports, rng: seededRng() }, on).post(INPUT));
  const A = { ...d.st.pending };
  assert.ok(A.storeCid && d.st.stored.has(A.storeCid));
  const s2 = S.songSellSession({ ...d.ports, rng: seededRng('restart') }, on);
  await assert.rejects(s2.post(INPUT), e => e.code === 'publish');
  assert.equal(d.st.puts, 1, '재시작 뒤에는 다시 보관하지 않음');
  assert.equal(s2.current().storeCid, A.storeCid, '지난번 보관 자리를 이어받음');
  assert.equal(await s2.discard(), 'removed');
  assert.ok(d.st.dropped.includes(A.storeCid)); assert.equal(d.st.stored.size, 0, '암호문 0개');
  assert.equal(d.st.registered.size, 0); assert.equal(d.st.pending, null);
});

/* ── 12-14 5차 ── */
test('페이블 2 올리기 시간 초과(status 0) → 「보냄(모름)」 기록 · 5분 동안 「처음부터 다시」가 지우지 않음 · 그 뒤에도 장터(/r/)를 먼저 본다', async () => {
  const clock = { t: 1_800_000_000_000 };
  let lost = true, landed = false;
  // 서버가 늦게 담는 경우(landed) · 정말 못 간 경우를 둘 다.
  const d = fakeDesk({ publish: async (doc, st) => { if (!lost) return null; if (landed) { const v = S.verifyProductLock(doc); const h = S.productDocHash(doc); st.server.set(h, JSON.stringify(doc)); st.byId.set(v.productId, h); } return { status: 0, body: null }; } });
  const s = S.songSellSession({ ...d.ports, now: () => clock.t, rng: seededRng() }, on);
  await assert.rejects(s.post(INPUT), e => e.code === 'publish' && e.sent === true && e.signed === true && e.message === S.SAY.sent);
  assert.equal(d.st.pending.sentAt, clock.t, '보낸 시각을 적는다(재시작해도 남는다)');
  assert.equal(s.isSent(), true);
  assert.equal(await s.discard(), 'recent', '방금 보낸 판은 지우지 않는다');
  assert.equal(d.st.unregisters ?? 0, 0); assert.equal(d.st.dropped.length, 0);
  // 다음 곡 준비도 그 판을 치우지 않는다(5분 안).
  await S.songSellSession({ ...d.ports, now: () => clock.t, rng: seededRng('b') }, on).prepare({ ...INPUT, title: '새벽 신호' });
  assert.ok(d.st.registered.has(s.current().productId)); assert.equal(d.st.unregisters ?? 0, 0);
  // 6분 뒤 · 장터에 없음(/r/ 404) → 그때 Rust 확인(두 번 404)을 거쳐 지운다 · 암호문도.
  clock.t += S.SENT_HOLD_MS + 60_000;
  const reads = d.st.reads;
  assert.equal(await s.discard(), 'removed');
  assert.ok(d.st.reads > reads, '지우기 전에 /r/<판 해시> 를 다시 봤다');
  assert.ok(d.st.dropped.length >= 1);
  // 늦게 담긴 경우: 6분 뒤 「처음부터 다시」 → /r/ 에 있다 → 지우지 않고 올라간 것으로.
  landed = true;
  const e = fakeDesk({ publish: async (doc, st) => { const v = S.verifyProductLock(doc); const h = S.productDocHash(doc); st.server.set(h, JSON.stringify(doc)); st.byId.set(v.productId, h); return { status: 0, body: null }; } });
  const se = S.songSellSession({ ...e.ports, now: () => clock.t, rng: seededRng() }, on);
  await assert.rejects(se.post(INPUT), x => x.sent === true);
  clock.t += S.SENT_HOLD_MS + 1;
  assert.equal(await se.discard(), 'published');
  assert.equal(e.st.unregisters ?? 0, 0); assert.equal(e.st.dropped.length, 0); assert.ok(e.st.registered.size === 1);
});

test('아스트라 P2 다시 읽기를 확인하지 못하면(연결 끊김) 다시 보내지 않는다 — POST 는 장터에 없다고 확인된 때만', async () => {
  let readOk = false;
  const d = fakeDesk({ publish: async () => ({ status: 0, body: null }), readback: async (h, st) => { if (!readOk) throw new Error('offline'); return st.server.has(h) ? { productId: [...st.byId.keys()][0], tipHash: h } : null; } });
  const s = S.songSellSession({ ...d.ports, rng: seededRng() }, on);
  await assert.rejects(s.post(INPUT), e => e.sent === true);
  assert.equal(d.st.publishes, 1);
  await assert.rejects(s.post(INPUT), e => e.code === 'publish' && e.message === S.SAY.checkFailed && e.sent === true);
  await assert.rejects(s.post(INPUT));
  assert.equal(d.st.publishes, 1, '읽기를 모르는 동안 POST 1회 그대로');
  readOk = true;
  await assert.rejects(s.post(INPUT), e => e.sent === true);   // 장터에 없다고 확인 → 그때 다시 보냄(또 답 없음)
  assert.equal(d.st.publishes, 2);
});

test('아스트라 P2 A 확인 못 함 → B 올림 → 나중에 A 치움: 암호문이 하나도 남지 않는다(A 를 잃지 않는다)', async () => {
  let unknown = true, failA = true;
  const d = fakeDesk({ publish: async (doc) => (failA && doc.title === INPUT.title ? { status: 503, body: null } : null), unregister: async (id, st) => (unknown ? 'unknown' : (st.byId.has(id) ? 'published' : (st.registered.delete(id) ? 'removed' : 'unknown'))) });
  const sA = S.songSellSession({ ...d.ports, rng: seededRng() }, on);
  await assert.rejects(sA.post(INPUT));
  const A = sA.current();
  // B 준비 때 A 를 확인 못 함 → A 는 「치울 차례」로 남는다(지금 판 자리는 B).
  const pB = await S.songSellSession({ ...d.ports, rng: seededRng('b') }, on).post({ ...INPUT, title: '새벽 신호' });
  assert.ok(d.st.stored.has(A.storeCid), 'A 암호문은 아직(확인 못 함)');
  // A 를 다시 누름 → 또 실패 → 처음부터 다시: 이제 장터 확인이 된다 → A 목록·암호문 다 뺀다.
  unknown = false;
  await assert.rejects(sA.post(INPUT));
  assert.equal(await sA.discard(), 'removed');
  assert.ok(!d.st.stored.has(A.storeCid), 'A 암호문 치움');
  const left = [...d.st.stored.keys()];
  assert.deepEqual(left, [pB.storeCid], '남은 암호문 = 올라간 B 하나');
  // 다른 길: A 를 버리지 않고 다음 곡 C 준비 때 치운다.
  unknown = true; failA = true;
  const e = fakeDesk({ publish: async (doc) => (doc.title === INPUT.title ? { status: 503, body: null } : null), unregister: async (id, st) => (unknown ? 'unknown' : (st.byId.has(id) ? 'published' : (st.registered.delete(id) ? 'removed' : 'unknown'))) });
  await assert.rejects(S.songSellSession({ ...e.ports, rng: seededRng() }, on).post(INPUT));
  const A2 = e.st.pending.storeCid;
  const B2 = await S.songSellSession({ ...e.ports, rng: seededRng('b') }, on).post({ ...INPUT, title: '새벽 신호' });
  unknown = false;
  const C2 = await S.songSellSession({ ...e.ports, rng: seededRng('c') }, on).post({ ...INPUT, title: '아침 신호' });
  assert.ok(!e.st.stored.has(A2), 'C 준비 때 A 를 치웠다');
  assert.deepEqual([...e.st.stored.keys()].sort(), [B2.storeCid, C2.storeCid].sort());
});

/* ── 12-14 5차: 자동 꺼짐 + 내 곡(desk) 판매 창구 엔진 ── */
async function deskShop(title = INPUT.title) {
  const d = fakeDesk();
  const p = await S.songSellSession({ ...d.ports, rng: seededRng(title) }, on).post({ ...INPUT, title });
  const doc = d.st.registered.get(p.productId);
  return { d, p, doc, pv: S.verifyProductLock(JSON.parse(doc), { expectedId: p.productId }), key: unhex(d.st.keys.get(`p.${p.productId}`)) };
}
const BUYER5 = unhex('44'.repeat(32));
const PAYER5 = S.addressOfPublicKey(unhex(S.compressedPubHex(BUYER5)));
const LOCK5 = S.newLockKeypair();
/** 산 사람 요청(시험 키). tx(conf) = 그 결제 거래. badSig = 서명을 망가뜨린 요청. */
async function buy5(pv, n, { badSig = false } = {}) {
  const split = S.productShareSplit(pv, { feeBps: 100, sharer: null, buyer: PAYER5 });
  const order = S.shareSplitOrder(pv, split, { buyerKeyHash: sha('bk'), nonce: 'ab'.repeat(16) });
  const outs = S.shareSplitOutputs(pv, split, order, S.encodeOrderMemo(S.orderHash(order)));
  const txid = sha(`tx${n}`);
  // badSig = 결제한 주소가 아닌 다른 열쇠로 서명(사칭 요청).
  const lr = await S.createLockRequest({ asset: pv.holder.asset, txid, lockPub: LOCK5.pub, at: 1_796_000_000, sign: async m => S.signMessageForTest(m, badSig ? unhex('66'.repeat(32)) : BUYER5) });
  return { txid, text: S.encodeProductLockRequest(lr, order), tx: conf => ({ txid, confirmations: conf, blockHeight: conf ? 100 : null, inputAddresses: [PAYER5], outputs: outs.map(o => ({ atoms: o.atoms, scriptHex: o.scriptHex ?? S.p2pkhScriptHex(o.address) })) }) };
}
/** 옛 폰이 받는 「sold」 요약 칸(이 밖의 칸은 넣지 않는다 — core wallet-link soldShapeOk). */
const SOLD_KEYS = ['checked', 'delivered', 'ids', 'problems', 'sellerAtoms', 'since', 'sold', 'waiting'];
function deskEngine({ products, chain = new Map(), clock = { t: 1_800_000_000_000 }, on: isOn = false, key = null, mine = [] }) {
  const s = { on: isOn, queue: null, inbox: [], notifies: [], notes: [], saves: 0 };
  const store = {
    async load() { return { on: s.on, queue: s.queue, inbox: s.inbox.map(x => ({ ...x })), products }; },
    async save(q) { s.saves++; s.queue = JSON.stringify(q); },
    async drop(ids) { s.inbox = s.inbox.filter(x => !ids.includes(x.id)); },
    async note(l) { s.notes.push(l); }, async notify(sum) { s.notifies.push(sum); return 1; },
  };
  const changes = { n: 0 };
  const e = S.autoDeliverEngine({ invoke: async () => { throw new Error('no invoke'); }, store, fetch: async () => null, mine: () => mine, txInfo: async txid => chain.get(txid)?.() ?? null,
    productKey: async () => (key ? key.slice() : null), now: () => clock.t, onQueueChange: () => { changes.n++; } });
  let n = 0;
  return { e, s, clock, chain, changes, post: (text, at = clock.t) => s.inbox.push({ id: `in${n++}`, text, at }), q: () => JSON.parse(s.queue ?? '{"orders":[]}') };
}

test('페이블 P1-a: 꺼짐 + 내 곡(desk) 없음(폰이 맡긴 상품만) → 옮기지 않고 알리지 않음 · desk 가 있으면 그때만 옮긴다', async () => {
  const { p, doc, pv } = await deskShop();
  const A = await buy5(pv, 1);
  const phone = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'phone-1' }] });
  phone.post(A.text); phone.chain.set(A.txid, () => A.tx(6));
  await phone.e.tick();
  assert.equal(phone.s.inbox.length, 1); assert.equal(phone.s.saves, 0); assert.equal(phone.s.notifies.length, 0);
  const none = deskEngine({ products: [] }); none.post(A.text); await none.e.tick();
  assert.equal(none.s.inbox.length, 1); assert.equal(none.s.saves, 0); assert.equal(none.s.notifies.length, 0);
  const desk = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }] });
  desk.post(A.text); desk.chain.set(A.txid, () => A.tx(6));
  await desk.e.tick();
  assert.equal(desk.s.inbox.length, 0); assert.equal(desk.q().orders.length, 1);
});

test('페이블 P1-b·c·d: 결제 확인 전 요청은 「팔림」이 아니라 requests · 2분 안에 온 둘째 요청도 다음 바퀴에 알림 · 열쇠 없이 결제 확인 · 쓰레기는 못 줌', async () => {
  const { p, doc, pv, key } = await deskShop();
  const other = await deskShop('남의 곡');
  const k = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }] });
  const A = await buy5(pv, 1), B = await buy5(pv, 2), J = await buy5(other.pv, 3), X = await buy5(pv, 4, { badSig: true });
  // A: 거래가 아직 안 보임 → 요청 1(결제 확인 전) · 팔림 0.
  k.post(A.text);
  await k.e.tick();
  assert.equal(k.s.notifies.length, 1);
  assert.deepEqual([k.s.notifies[0].sold, k.s.notifies[0].waiting], [0, 0], '결제 전 요청은 팔림이 아니다');
  assert.deepEqual(Object.keys(k.s.notifies[0]).sort(), SOLD_KEYS, '「sold」 본문 모양은 예전 그대로(옛 폰이 버리지 않게)');
  // 60초 뒤 B(결제 확인됨) → 2분 간격 안이라 이번 바퀴는 조용 → 다음 바퀴(2분 지남)에 알림.
  k.clock.t += 60_000; k.chain.set(B.txid, () => B.tx(6)); k.post(B.text);
  await k.e.tick();
  assert.equal(k.s.notifies.length, 1, '2분 안 — 아직');
  assert.equal(k.q().orders.find(o => o.txid === B.txid).code, 'paid', '열쇠 없이 결제 확인됨');
  assert.equal(k.q().orders.find(o => o.txid === B.txid).grant, undefined, '열쇠 글은 만들지 않는다');
  k.clock.t += 61_000;
  await k.e.tick();
  assert.equal(k.s.notifies.length, 2, '다음 바퀴에 알림(새 요청이 1시간 묻히지 않는다)');
  assert.deepEqual([k.s.notifies[1].sold, k.s.notifies[1].waiting], [1, 1]);
  assert.deepEqual(Object.keys(k.s.notifies[1]).sort(), SOLD_KEYS);
  // 쓰레기: 내 상품이 아닌 요청 · 서명이 틀린 요청 → 못 줌(기다림에서 빠진다).
  k.chain.set(X.txid, () => X.tx(6));   // 남의 결제 거래를 들고 와 자기 열쇠로 서명한 요청
  k.post(J.text); k.post(X.text);
  k.clock.t += 60_000;
  await k.e.tick();
  const q = k.q();
  assert.equal(q.orders.find(o => o.txid === J.txid).state, 'refused'); assert.equal(q.orders.find(o => o.txid === J.txid).code, 'not-mine');
  assert.equal(q.orders.find(o => o.txid === X.txid).state, 'refused'); assert.match(q.orders.find(o => o.txid === X.txid).code, /^(signature|not-payer|tx-missing)$/);
  // 내가 보고 보내면(B) 다음 알림에서 기다림이 줄어든다.
  const r = S.manualDeliverQueue({ queue: S.readAutoQueue(k.s.queue), requestText: B.text, product: pv, key, tx: B.tx(6), nowMs: k.clock.t });
  assert.ok(r.grant); k.s.queue = JSON.stringify(r.queue);
  k.clock.t += S.NOTIFY_MIN_GAP_MS;
  await k.e.tick();
  const last = k.s.notifies.at(-1);
  assert.deepEqual([last.sold, last.delivered, last.waiting], [1, 1, 0], '보낸 뒤 기다림 0');
  assert.deepEqual(Object.keys(last).sort(), SOLD_KEYS);
  // 거래가 끝내 안 보이는 요청은 core 규칙(7일)대로 못 줌.
  k.clock.t += 8 * 86_400_000;
  for (let i = 0; i < 3; i++) { k.clock.t += 31 * 60_000; await k.e.tick(); }
  assert.equal(k.q().orders.find(o => o.txid === A.txid).state, 'refused');
  assert.equal(k.q().orders.find(o => o.txid === A.txid).code, 'tx-missing');
  assert.ok(k.s.notes.some(l => l.kind === 'expired' && l.code === 'tx-missing' && A.txid.length && l.order.length === 16), '기한이 지나 못 줌이 되면 기록 한 줄(kind: expired)');
});

test('아스트라 P1: 기다림 500건일 때 501번째 진짜 요청은 사라지지 않는다 — 쓰레기부터 빼고 넣고, 그래도 가득이면 받은 함에 남긴다', async () => {
  const { p, doc, pv } = await deskShop();
  const other = await deskShop('남의 곡');
  const reqs = [];
  for (let i = 0; i < S.AUTO_MAX_WAITING + 1; i++) reqs.push((await buy5(pv, 1000 + i)).text);
  const junk = await buy5(other.pv, 9);
  // ① 500 칸이 모두 진짜 요청 → 501번째는 받은 함에 그대로(대기열에도 받은 함에도 없는 일 없음).
  const k = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }] });
  let q = S.readAutoQueue(null);
  for (const t of reqs.slice(0, 500)) q = S.enqueueAutoRequest(q, t, k.clock.t).queue;
  k.s.queue = JSON.stringify(q);
  k.post(reqs[500]);
  await k.e.tick();
  const in1 = k.s.inbox.map(x => x.text), q1 = k.q();
  assert.ok(in1.includes(reqs[500]) || q1.orders.some(o => o.request === reqs[500].trim()), '501번째가 어딘가에 남아 있다');
  assert.ok(in1.includes(reqs[500]), '가득 → 받은 함에 남김');
  // ② 그중 하나가 쓰레기(남의 상품)였다면 → 쓰레기를 못 줌으로 빼고 501번째를 넣는다.
  const k2 = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }] });
  let q2 = S.readAutoQueue(null);
  for (const t of [...reqs.slice(0, 499), junk.text]) q2 = S.enqueueAutoRequest(q2, t, k2.clock.t).queue;
  assert.equal(q2.orders.length, 500);
  k2.s.queue = JSON.stringify(q2);
  k2.post(reqs[500]);
  await k2.e.tick();
  assert.equal(k2.s.inbox.length, 0, '받은 함에서 대기열로');
  const after = k2.q();
  assert.ok(after.orders.some(o => o.request === reqs[500].trim() && o.state === 'waiting'), '501번째가 대기열에');
  assert.equal(after.orders.find(o => o.txid === junk.txid).state, 'refused');
});

/* ── 12-14 6차 ── */
test('페이블 7차 P1: 꺼짐 + 내 곡 — 남의 몫 요청은 Rust 문이 503 off 로 막고(rust 시험), 켜져 있을 때 들어와 남은 것은 손대지 않는다(7일 보관 없음) · 진짜 내 곡 요청은 그대로 받힌다', async () => {
  const { p, doc, pv } = await deskShop();
  const phoneShop = await deskShop('폰 곡');
  const k = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }, { productId: phoneShop.p.productId, doc: phoneShop.doc, linkId: 'phone-1' }], mine: [{ asset: 'RV.M.MINE' }] });
  const mineReq = await S.createLockRequest({ asset: 'RV.M.MINE', txid: sha('mine'), lockPub: LOCK5.pub, at: 1_796_000_000, sign: async m => S.signMessageForTest(m, BUYER5) });
  const phoneReq = (await buy5(phoneShop.pv, 77)).text;
  k.post(mineReq, k.clock.t - 30 * 86_400_000); k.post(phoneReq, k.clock.t - 30 * 86_400_000);
  const real = await buy5(pv, 1); k.chain.set(real.txid, () => real.tx(6));
  k.post(real.text);
  await k.e.tick();
  assert.deepEqual(k.s.inbox.map(x => x.text).sort(), [mineReq, phoneReq].sort(), '남은 남의 몫은 그대로(켜지면 본다) · 기간으로 지우지 않는다');
  assert.equal(k.q().orders.find(o => o.txid === real.txid).code, 'paid', '진짜 요청은 받힌다');
});

test('페이블 P2-3: 쓰레기를 빼도 가득이면 거래가 한 번도 안 보인 가장 오래된 주문부터 「못 줌」 · 결제가 보인 주문은 그대로', async () => {
  const { p, doc, pv } = await deskShop();
  const k = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }] });
  let q = S.readAutoQueue(null);
  const reqs = [];
  for (let i = 0; i < S.AUTO_MAX_WAITING; i++) { const r = await buy5(pv, 3000 + i); reqs.push(r); q = S.enqueueAutoRequest(q, r.text, k.clock.t - 1000 + i).queue; }
  // 첫 주문만 결제가 보였다(paid) · 나머지는 거래가 안 보임(tx-missing).
  q = { ...q, orders: q.orders.map((o, i) => ({ ...o, code: i === 0 ? 'paid' : 'tx-missing', conf: i === 0 ? 6 : 0, nextAt: k.clock.t + 3_600_000 })) };
  k.s.queue = JSON.stringify(q);
  const fresh = await buy5(pv, 9999);
  k.post(fresh.text);
  await k.e.tick();
  const after = k.q();
  assert.equal(k.s.inbox.length, 0, '새 요청이 들어갔다');
  assert.equal(after.orders.find(o => o.txid === reqs[0].txid).state, 'waiting', '결제가 보인 주문은 그대로');
  assert.equal(after.orders.find(o => o.txid === reqs[1].txid).state, 'refused', '거래가 안 보인 가장 오래된 주문을 뺐다');
  assert.ok(after.orders.some(o => o.txid === fresh.txid && o.state === 'waiting'));
});

test('아스트라 P2: 열쇠 없이 보는 차례는 가장 오래 안 본 주문부터 — 확인 수 기다림 20건이 새 결제(21번째)를 굶기지 않는다 · 대기열이 바뀌면 알림 훅', async () => {
  const { p, doc, pv } = await deskShop();
  const k = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }] });
  const zero = [];
  for (let i = 0; i < S.PROBE_PER_TICK; i++) { const r = await buy5(pv, 5000 + i); zero.push(r); k.chain.set(r.txid, () => r.tx(0)); k.post(r.text); }
  await k.e.tick();
  assert.ok(zero.every(r => k.q().orders.find(o => o.txid === r.txid).code === 'confirmations'));
  assert.ok(k.changes.n >= 1, '대기열이 바뀌면 훅을 부른다');
  k.clock.t += 10_000;
  const paid = await buy5(pv, 6000); k.chain.set(paid.txid, () => paid.tx(6)); k.post(paid.text);
  k.clock.t += 60_000;
  await k.e.tick();
  assert.equal(k.q().orders.find(o => o.txid === paid.txid).code, 'paid', '21번째도 이번 바퀴에 결제 확인');
});

test('아스트라 P2: 꺼짐→켜짐 — 「결제 확인됨」 주문은 켜자마자 보낸다(10분 안 기다림) · 팔림 수가 1→0→1 로 흔들리지 않는다', async () => {
  const { p, doc, pv, key } = await deskShop();
  const k = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }], key });
  const A = await buy5(pv, 1); k.chain.set(A.txid, () => A.tx(6)); k.post(A.text);
  await k.e.tick();
  assert.equal(k.q().orders[0].code, 'paid');
  k.s.on = true; k.clock.t += S.NOTIFY_MIN_GAP_MS;
  const r = await k.e.tick();
  assert.equal(r.delivered, 1, '켜자마자 전달');
  k.clock.t += S.NOTIFY_MIN_GAP_MS; k.s.on = false; await k.e.tick();
  assert.deepEqual(k.s.notifies.map(n => n.sold), k.s.notifies.map(() => 1), `팔림 수 ${k.s.notifies.map(n => n.sold)}`);
  for (const n of k.s.notifies) assert.deepEqual(Object.keys(n).sort(), SOLD_KEYS);
});

test('아스트라 P2: 올리기 200 인데 본문을 잃음 → 「보냄(모름)」(5분 보호) · 장터 확인 전에는 다시 보내지 않음 · 판 해시로 없고 상품 ID 로 있으면 올라간 것(단추·문구 같게)', async () => {
  const clock = { t: 1_800_000_000_000 };
  let readOk = false;
  const d = fakeDesk({ publish: async () => ({ status: 200, body: null }), readback: async (h, st) => { if (!readOk) throw new Error('offline'); return null; } });
  const s = S.songSellSession({ ...d.ports, now: () => clock.t, rng: seededRng() }, on);
  await assert.rejects(s.post(INPUT), e => e.sent === true && e.message === S.SAY.sent);
  assert.equal(await s.discard(), 'recent');
  await assert.rejects(s.post(INPUT), e => e.message === S.SAY.checkFailed);
  assert.equal(d.st.publishes, 1, '본문을 잃은 뒤 다시 보내지 않음');
  // 7차(아스트라 P1-1): 판 해시 404 · 상품 ID 로는 장터에 **다른 판**이 있음 → 올라간 것으로 보지 않는다(어긋남) · 지우지도 다시 보내지도 않는다.
  const e = fakeDesk({ publish: async () => ({ status: 503, body: null }), unregister: async () => 'published' });
  let pid = null;
  e.ports.readback = async h => (pid && h === pid ? { productId: pid, tipHash: 'ff'.repeat(32) } : null);
  const se = S.songSellSession({ ...e.ports, rng: seededRng() }, on);
  await assert.rejects(se.post(INPUT));
  pid = se.current().productId;
  const pubs = e.st.publishes;
  assert.equal(await se.discard(), 'conflict');
  assert.equal(se.isAccepted(), false); assert.equal(se.isConflict(), true);
  await assert.rejects(se.post(INPUT), x => x.message === S.SAY.conflict);
  await assert.rejects(se.post(INPUT), x => x.message === S.SAY.conflict);
  assert.equal(e.st.publishes, pubs, '어긋난 판은 다시 보내지 않는다(POST 두 번 없음)');
  assert.equal(se.isPublished(), false); assert.equal(e.st.dropped.length, 0);
  // 같은 판(장터 지금 판 = 내 판 해시)이면 상품 ID 로 찾아도 올라간 것.
  const f = fakeDesk({ publish: async () => ({ status: 503, body: null }), unregister: async () => 'published' });
  let fid = null, fhash = null;
  f.ports.readback = async h => (fid && h === fid ? { productId: fid, tipHash: fhash } : null);
  const sf = S.songSellSession({ ...f.ports, rng: seededRng() }, on);
  await assert.rejects(sf.post(INPUT));
  fid = sf.current().productId; fhash = sf.current().docHash;
  assert.equal(await sf.discard(), 'published');
  assert.equal(sf.isAccepted(), true);
  const done = await sf.post(INPUT);
  assert.equal(sf.isPublished(), true); assert.equal(done.productId, fid);
});

test('네온 7차: 곡 팔기 CSS 는 괄호가 맞다(남는 「}」 하나가 다음 규칙 .ss-ring 을 지웠다) · 도장 링 규칙이 살아 있다', () => {
  for (const f of ['src/song-sell.css', 'src/drop-publish.css']) {
    const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
    let depth = 0, line = 1;
    for (const ch of css) {
      if (ch === '\n') line++;
      if (ch === '{') depth++;
      if (ch === '}') { depth--; assert.ok(depth >= 0, `${f}: ${line}째 줄에 남는 「}」`); }
    }
    assert.equal(depth, 0, `${f}: 닫히지 않은 「{」`);
  }
  const css = readFileSync('src/song-sell.css', 'utf8');
  assert.match(css, /\n\.ss-ring \{ position: absolute;/);
});

test('아스트라 7차 P1-2: 결제 확인된 주문 500건 중 하나가 조회 실패 + 501번째 도착 → 결제 확인된 주문은 절대 빠지지 않는다(조회 실패 = 다시 시도)', async () => {
  const { p, doc, pv } = await deskShop();
  const chain = new Map(); let broken = null;
  const k = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }], chain });
  let q = S.readAutoQueue(null);
  const reqs = [];
  for (let i = 0; i < S.AUTO_MAX_WAITING; i++) { const r = await buy5(pv, 7000 + i); reqs.push(r); chain.set(r.txid, () => (r.txid === broken ? null : r.tx(6))); q = S.enqueueAutoRequest(q, r.text, k.clock.t).queue; }
  q = { ...q, orders: q.orders.map(o => ({ ...o, code: 'paid', conf: 6, nextAt: k.clock.t + 3_600_000 })) };
  // 하나는 지금 다시 볼 차례이고 · 그 조회가 실패한다(거래 없음으로 돌아옴).
  broken = reqs[3].txid;
  q = { ...q, orders: q.orders.map(o => (o.txid === broken ? { ...o, nextAt: k.clock.t - 1 } : o)) };
  k.s.queue = JSON.stringify(q);
  const fresh = await buy5(pv, 9998); chain.set(fresh.txid, () => fresh.tx(6));
  k.post(fresh.text);
  await k.e.tick();
  const b = k.q().orders.find(o => o.txid === broken);
  assert.equal(b.state, 'waiting'); assert.equal(b.code, 'paid', '조회 실패로 결제 확인됨을 잃지 않는다');
  await k.e.tick();   // 다음 바퀴에 501번째가 다시 들어오려 해도
  assert.equal(k.q().orders.filter(o => o.state === 'refused').length, 0, '결제 확인된 주문은 하나도 「못 줌」이 되지 않는다');
  assert.equal(k.s.inbox.length, 1, '501번째는 받은 함에 그대로(잃지 않음)');
});

test('아스트라 7차 P2: 손으로 보낸 것이 알림 간격(2분) 안이어도 간격이 지나면 다음 바퀴에 팔림 1 · 새 요청이 몰려도 결제 확인된 주문 다시 보기 몫이 있다', async () => {
  const { p, doc, pv, key } = await deskShop();
  const k = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }] });
  const A = await buy5(pv, 1); k.chain.set(A.txid, () => A.tx(6)); k.post(A.text);
  await k.e.tick();
  const n0 = k.s.notifies.length;
  k.clock.t += 30_000;
  const r = S.manualDeliverQueue({ queue: S.readAutoQueue(k.s.queue), requestText: A.text, product: pv, key, tx: A.tx(6), nowMs: k.clock.t });
  k.s.queue = JSON.stringify(r.queue);
  await k.e.tick();
  assert.equal(k.s.notifies.length, n0, '2분 안 — 아직');
  k.clock.t += S.NOTIFY_MIN_GAP_MS;
  await k.e.tick();
  assert.equal(k.s.notifies.at(-1).delivered, 1, '간격이 지나면 보낸 것이 바로 보인다(61분 기다리지 않음)');
  // 다시 보기 몫: 결제 확인된 주문 하나가 다시 볼 차례 + 새 요청 30건이 한 번에 → 이번 바퀴에 그 주문도 본다.
  const B = await buy5(pv, 2); k.chain.set(B.txid, () => B.tx(6)); k.post(B.text);
  k.clock.t += 60_000; await k.e.tick();
  const reads = [];
  k.chain.set(B.txid, () => { reads.push(B.txid); return B.tx(6); });
  const qb = k.q(); k.s.queue = JSON.stringify({ ...qb, orders: qb.orders.map(o => (o.txid === B.txid ? { ...o, nextAt: k.clock.t - 1 } : o)) });
  for (let i = 0; i < 30; i++) { const r2 = await buy5(pv, 8000 + i); k.chain.set(r2.txid, () => r2.tx(0)); k.post(r2.text); }
  await k.e.tick();
  assert.deepEqual(reads, [B.txid], '새 요청 30건이 와도 결제 확인된 주문을 다시 봤다');
});

test('잠근 파일 시험 자료: Rust(song_store::sealed_with)가 보는 것과 core sealLockedFile 이 만드는 것이 같은 바이트', async () => {
  const f = JSON.parse(readFileSync('scripts/fixtures/lock-cipher.json', 'utf8')), b64 = x => new Uint8Array(Buffer.from(x, 'base64'));
  const s = S.sealLockedFile({ key: unhex(f.key), asset: f.asset, path: f.path, bytes: b64(f.plain), rng: n => new Uint8Array(n).fill(7) });
  assert.deepEqual([s.plainSize, s.plainSha256, Buffer.from(s.cipher).toString('base64')], [f.plainSize, f.plainSha256, f.cipher]);
});

/* ── 12-17 3차(아스트라 B): 노드가 못 읽은 시간은 「거래 없음」 7일에 넣지 않는다 ── */
const DAY = 86_400_000;
for (const isOn of [false, true]) test(`노드 조회 실패가 8일 이어져도 거절하지 않고, 노드가 돌아오면 ${isOn ? '보낸다' : '결제를 확인한다'}`, async () => {
  const { p, doc, pv, key } = await deskShop();
  const A = await buy5(pv, 1), k = deskEngine({ products: [{ productId: p.productId, doc, linkId: 'desk' }], on: isOn, key });
  const one = () => k.q().orders.find(o => o.txid === A.txid);
  k.post(A.text); k.chain.set(A.txid, () => { throw new Error('노드가 답하지 않아요'); });
  for (let i = 0; i < 16; i++) { await k.e.tick(); k.clock.t += DAY / 2; }
  assert.deepEqual([one().state, one().code], ['waiting', 'node'], '조회 실패 = 잠깐의 실패');
  // 노드가 돌아왔지만 아직 거래가 안 보인다 → 이제부터 7일을 센다.
  k.chain.delete(A.txid);
  for (let i = 0; i < 12; i++) { await k.e.tick(); k.clock.t += DAY / 2; }
  assert.deepEqual([one().state, one().code], ['waiting', 'tx-missing'], '조회된 시간 6일');
  k.chain.set(A.txid, () => A.tx(6));
  await k.e.tick();
  assert.equal(isOn ? one().state : one().code, isOn ? 'delivered' : 'paid');
  // 조회가 되는데 정말 없으면 7일 뒤 거절한다(중간의 실패 시간은 뺀다).
  const B = await buy5(pv, 2), b = () => k.q().orders.find(o => o.txid === B.txid);
  k.post(B.text);
  const look = async (days, fail) => { if (fail) k.chain.set(B.txid, () => { throw new Error('x'); }); else k.chain.delete(B.txid); for (let i = 0; i < days * 2; i++) { await k.e.tick(); k.clock.t += DAY / 2; } };
  await look(4); await look(5, true); await look(3); assert.equal(b().state, 'waiting', '4일 + 3일 안쪽');
  await look(2); assert.deepEqual([b().state, b().code], ['refused', 'tx-missing']);
  assert.equal(b().received < k.clock.t - 13 * DAY, true, '받은 시각은 그대로 남는다');
});

test('거래 조회: 「없음」(null)만 없음이고 나머지 실패는 던진다', async () => {
  const txid = 'ab'.repeat(32);
  assert.equal(await S.invokeTxInfo(async () => null)(txid), null);
  await assert.rejects(S.invokeTxInfo(async () => { throw new Error('노드가 켜지지 않았어요'); })(txid));
  await assert.rejects(S.invokeTxInfo(async () => ({ txid: 'cd'.repeat(32) }))(txid), '다른 거래의 답');
  const out = await S.invokeTxInfo(async () => ({ txid, confirmations: 2, outputs: [] }))(txid);
  assert.equal(out.confirmations, 2);
});

test('직접 보내기: 거래가 안 보여 거절됐던 주문은 다시 확인하고, 확정 거절은 그대로', async () => {
  const { pv, key } = await deskShop(), A = await buy5(pv, 1), now = 1_800_000_000_000;
  const en = S.enqueueAutoRequest(S.readAutoQueue(null), A.text, now - 9 * DAY);
  const refused = code => ({ ...en.queue, orders: en.queue.orders.map(o => ({ ...o, state: 'refused', code })) });
  const send = (code, tx) => S.manualDeliverQueue({ queue: refused(code), requestText: A.text, product: pv, key, tx, nowMs: now });
  assert.ok(send('tx-missing', A.tx(6)).grant);
  const still = send('tx-missing', null);
  assert.deepEqual([still.grant, still.wait, still.queue.orders[0].state], [null, true, 'waiting'], '아직 안 보이면 기다림으로');
  for (const code of ['signature', 'not-payer', 'fee-missing']) assert.deepEqual([send(code, A.tx(6)).grant, send(code, A.tx(6)).code], [null, code]);
});

test('AI song uses the existing rights gate and only public lyrics and AI credit reach the product', async () => {
  const lyrics = new TextEncoder().encode('[00:01.00]Hello');
  const calls = [];
  const session = S.songSellSession({ ...fakeDesk().ports, rng: seededRng(), putPublic: async (bytes, mime) => {
    calls.push(mime);
    assert.deepEqual(bytes, lyrics);
    return { cid: S.cidV1RawOf(sha(bytes)), urls: [] };
  } }, on);
  const input = { ...INPUT, lyrics, aiMade: true, playTrackId: 'local-only' };
  await assert.rejects(session.post({ ...input, rights: false }), e => e.code === 'problems');
  assert.deepEqual(calls, []);
  const { doc } = await session.post(input);
  assert.deepEqual(calls, ['text/plain']);
  assert.deepEqual(doc.x.credit, { aiMade: true, tools: [] });
  assert.equal(doc.x.songMedia.lyrics.sha256, sha(lyrics));
  assert.doesNotMatch(JSON.stringify(doc), /playTrackId|local-only/);
});
