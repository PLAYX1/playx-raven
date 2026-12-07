// 12-07 곡 받는 주소 「자동」(src/song-payto.ts · Rust song_payto.rs) — DOM 없이:
// 상품마다 받는 주소 · 못 만들면 멈춤 · 카드 그림 · 문구 금지어·번역 · 명령 등록·잠금 · 공식 열쇠 값.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { language: 'ko-KR' }, configurable: true });
const entry = `export * from ${JSON.stringify(resolve(root, 'src/song-payto.ts'))}; export * from ${JSON.stringify(resolve(root, 'src/pay-address.ts'))};`;
const built = await build({ stdin: { contents: entry, resolveDir: root, loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const S = mod.exports;

const SELLER = 'RCJPGkCQi5NpBgtj8qkjGcSugfWRa3iQiS', PAY = 'RLFnbkjmf1VCVq7D9TZvRp7fv6W97rm2cA';
const BANNED = ['스트리밍', 'streaming', 'suno', '수노', '당근', '에스크로', '안심 결제', '안전거래', '보장', '보호', '환불 보장', '보상', '수익', '이자', '벌기', '시세', '투자'];

test('값이 있는 상품은 발행 직전에 그 상품만의 받는 주소를 받는다 — 판매자 주소는 그대로', async () => {
  const calls = [];
  const invoke = async (cmd, args) => { calls.push([cmd, args]); return { address: PAY, made: true }; };
  const input = { type: 'music', asset: 'RV.M.FOREST', priceAtoms: '1500000000', creatorAddress: SELLER, receivingAddress: SELLER };
  const out = await S.withOwnPayAddress(invoke, input);
  assert.equal(out.receivingAddress, PAY);
  assert.equal(out.creatorAddress, SELLER);
  assert.equal(input.receivingAddress, SELLER, '넘겨받은 입력은 고치지 않는다');
  assert.deepEqual(calls, [['work_pay_address', { kind: 'music', key: 'RV.M.FOREST' }]]);
});

test('무료 상품·값이 틀린 입력은 주소를 만들지 않는다', async () => {
  let n = 0; const invoke = async () => { n++; return { address: PAY }; };
  for (const priceAtoms of [null, undefined, 'invalid']) {
    const input = { type: 'book', asset: 'RV.B.FREE', priceAtoms, receivingAddress: SELLER };
    assert.equal(await S.withOwnPayAddress(invoke, input), input);
  }
  assert.equal(n, 0);
});

test('주소를 못 받으면 던진다 — 같은 주소로 조용히 올리지 않는다', async () => {
  const input = { type: 'music', asset: 'RV.M.X', priceAtoms: '100000000', receivingAddress: SELLER };
  for (const invoke of [async () => { throw new Error('노드가 답하지 않아요'); }, async () => ({ address: '' }), async () => ({ address: 'bc1qnotraven' }), async () => undefined]) {
    await assert.rejects(S.withOwnPayAddress(invoke, input), /받는 주소를 만들지 못했어요/);
  }
});

test('집 곡 카드: 공식 컴퓨터가 아니면 없다 · 할 일이 있으면 단추 하나 · 다 됐으면 단추 없음', () => {
  assert.equal(S.homeSongView(null, false, ''), null);
  assert.equal(S.homeSongView({ official: false }, false, ''), null);
  assert.equal(S.homeSongView({ official: true, songs: [] }, false, ''), null);
  const songs = [
    { slug: 'holy-night-party', title: 'Holy Night Party', state: 'none', address: null, fromWords: null },
    { slug: 'baro-seo', title: '바로 서', state: 'posted', address: PAY, fromWords: true },
  ];
  const v = S.homeSongView({ official: true, songs }, false, '');
  assert.equal(v.button, '주소 만들기');
  assert.match(v.status, /^1곡의 받는 주소가 아직 없어요/);
  assert.deepEqual(v.rows.map(r => r.say), ['주소 만들기 전', '올림 · 사이트 반영 전']);
  assert.match(v.recovery, /12단어로 되살리면/);
  assert.equal(S.homeSongView({ official: true, songs }, true, '').button, '만드는 중…');
  const done = S.homeSongView({ official: true, songs: songs.map(s => ({ ...s, state: 'linked', address: PAY, fromWords: true })) }, false, '');
  assert.equal(done.button, null);
  assert.equal(done.status, '모든 곡에 받는 주소가 있어요.');
  const legacy = S.homeSongView({ official: true, songs: [{ ...songs[1], fromWords: false }] }, false, '');
  assert.match(legacy.recovery, /지갑 파일 백업/);
});

test('문구: 금지어 없음 · 모든 문구에 영·일·중 번역 · 고정 글은 사전에 있다', () => {
  const src = read('src/song-payto.ts'), copy = read('src/song-payto-copy.ts'), html = read('index.html');
  const card = html.slice(html.indexOf('id="sp-card"'), html.indexOf('id="ad-card"'));
  assert.ok(card.length > 100 && card.length < 2000);
  for (const w of BANNED) for (const [name, text] of [['song-payto.ts', src], ['copy', copy], ['카드', card]]) assert.ok(!text.toLowerCase().includes(w), `${name} 금지어 「${w}」`);
  const said = [...src.matchAll(/\bt[f]?\(\s*(?:busy \? )?"([^"]+)"/g)].map(m => m[1]);
  const fixed = [...card.matchAll(/>([^<>]*[가-힣][^<>]*)</g)].map(m => m[1].trim());
  const states = [...src.matchAll(/(?:linked|posted|ready|none): "([^"]+)"/g)].map(m => m[1]);
  assert.ok(said.length >= 6 && fixed.length >= 4 && states.length === 4);
  for (const k of [...said, ...fixed, ...states, '만드는 중…', '주소 만들기']) assert.ok(copy.includes(`"${k}": [`), `번역 없음: ${k}`);
  assert.match(read('src/dict.ts'), /SONG_PAYTO_COPY/);
});

test('Rust 명령 등록 · 잠긴 동안 거부 · 공식 열쇠와 글 이름이 화면·지갑 저장소 값과 같다', () => {
  const lib = read('src-tauri/src/lib.rs'), lock = read('src-tauri/src/app_lock.rs'), rs = read('src-tauri/src/song_payto.rs');
  const allowed = lock.slice(lock.indexOf('pub const LOCKED_ALLOWED'), lock.indexOf('];', lock.indexOf('pub const LOCKED_ALLOWED')));
  for (const c of ['work_pay_address', 'home_song_payto_state', 'home_song_payto_publish']) {
    assert.ok(lib.includes(`song_payto::${c},`), `lib.rs 에 ${c}`);
    assert.ok(!allowed.includes(`"${c}"`), `${c} 는 잠긴 동안 거부`);
    assert.ok(lock.includes(`"${c}"`), `${c} 가 MUST_DENY 에 있다`);
  }
  const signer = rs.match(/HOME_SIGNER: &str = "([a-f0-9]{64})"/)[1];
  assert.equal(signer, read('src/talk-official.ts').match(/OFFICIAL_PUBKEYS[^=]*=\s*\[\s*"([a-f0-9]{64})"/)[1], '공식 열쇠 첫 값(대표 맥 지갑)');
  assert.match(rs, /NOTE_D: &str = "ravenvault-song-payto"/);
  assert.match(rs, /NOTE_FORMAT: &str = "rv-song-payto"/);
  assert.match(rs, /CATALOG_URL: &str = "https:\/\/ravenvault\.ex\.erci\.se\/songs\/catalog\.json"/);
});

test('올리기 화면 두 곳이 발행 직전에 받는 주소를 받는다 · 화면은 이 컴퓨터 명령만 부른다', () => {
  const drop = read('src/drop-publish.ts'), wiz = read('src/creator-publish.ts'), src = read('src/song-payto.ts') + read('src/pay-address.ts');
  assert.match(drop, /if \(!published\) \{\n[^\n]*\n\s*try \{ inp = await withOwnPayAddress\(deps\.invoke, inp\); \}/);
  assert.ok(wiz.indexOf('withOwnPayAddress(deps.invoke, inp)') < wiz.indexOf('await publishContent(inp, pin, sign'));
  const called = [...src.matchAll(/invoke(?:<[^>]*>)?\("([a-z_]+)"/g)].map(m => m[1]);
  assert.deepEqual([...new Set(called)].sort(), ['home_song_payto_publish', 'home_song_payto_state', 'work_pay_address']);
  for (const bad of ['fetch(', 'WebSocket', 'XMLHttpRequest', 'sign_message', 'send_']) assert.ok(!src.includes(bad), bad);
  // 올리기 화면이 쓰는 조각은 화면 사전에 기대지 않는다(DOM 없는 시험·묶음에서도 돈다).
  assert.ok(!/from "\.\/(i18n|dict)"/.test(read('src/pay-address.ts')));
  for (const lang of ['ko', 'en', 'de', 'ru']) assert.ok(read('src/drop-copy.ts').split('payAuto:').length === 5, `올리기 화면 안내 한 줄(${lang})`);
});
