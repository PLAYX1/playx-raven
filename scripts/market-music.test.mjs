// 장터 「노래」 칸(src/market-music.ts · listing-market.ts) — 장르 거르기 · 지난주 많이 산 곡(셈은 지갑 core) · 복사한 core 가 지갑과 같은 바이트인지. 네트워크 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { musicScene } from './fixtures/market-music-scene.mjs';

globalThis.navigator ??= { language: 'ko' };
globalThis.localStorage ??= { getItem: k => (k === 'rv_lang' || k === 'lang' ? 'ko' : null), setItem() {}, removeItem() {} };
const built = await build({ entryPoints: ['scripts/fixtures/market-music-entry.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.txt': 'text' } });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const M = mod.exports;
const sha = b => createHash('sha256').update(b).digest('hex');
const NOW = Date.UTC(2026, 11, 17, 3);
/** 화면이 부르는 Rust 명령 셋의 가짜. */
const rust = (scene, over = {}) => { const calls = []; return { calls, invoke: async (cmd, args) => {
  calls.push(cmd);
  if (cmd === 'market_music_listings') { if (over.relayDown) throw new Error('down'); return scene.rows; }
  if (cmd === 'market_song_catalog') { if (over.catalogDown) throw new Error('down'); return { version: 1, songs: [] }; }
  if (cmd === 'market_chart_address') { if (args.source === 'a' && !over.aDown) return scene.book(args.address); throw new Error('down'); }
  throw new Error('unexpected ' + cmd);
} }; };

test('차트 core 는 지갑과 같은 바이트(vendor-chart-sha256.json)', () => {
  const { files } = JSON.parse(readFileSync('core/market/vendor-chart-sha256.json', 'utf8'));
  assert.ok(Object.keys(files).length >= 20 && files['core/market/music-chart.ts']);
  const W = process.env.RV_WALLET_DIR;
  for (const [f, h] of Object.entries(files)) {
    assert.equal(sha(readFileSync(f)), h, f);
    if (W && existsSync(`${W}/${f}`)) assert.equal(sha(readFileSync(`${W}/${f}`)), h, `지갑과 다름: ${f}`);
  }
});

test('지난주 순위: 산 사람 10명·5곡을 넘으면 사람 수로 줄 세움 · 장르는 그 장르 안에서 같은 문턱 · 읽기 명령 셋만 부름', async () => {
  const scene = musicScene(M, { now: NOW }), r = rust(scene);
  const none = async () => ({ cards: [], unread: 0, chart: { products: [], taken: [] } }), view = (await M.loadCharts(r.invoke, none, NOW)).music;
  assert.equal(view.mode, 'chart'); assert.equal(view.buyers, 12); assert.equal(view.songs, 5);
  assert.deepEqual(view.rows.map(x => [x.rank, x.song, x.buyers]), [[1, 'RV.M.SONG0', 12], [2, 'RV.M.SONG1', 8], [3, 'RV.M.SONG2', 5], [4, 'RV.M.SONG3', 3], [5, 'RV.M.SONG4', 2]]);
  assert.deepEqual([...new Set(r.calls)].sort(), ['market_chart_address', 'market_music_listings', 'market_song_catalog']);
  const items = scene.listings.map(M.normalizeListing);
  assert.deepEqual(M.itemGenres(items), ['ballad', 'rock', 'trot', 'other']);
  const ballad = M.viewFor(view, items, 'ballad');
  assert.equal(ballad.mode, 'new', '발라드는 3곡 — 문턱 미달이면 순위 대신 새 곡');
  assert.ok(ballad.rows.every(x => ['RV.M.SONG0', 'RV.M.SONG1', 'RV.M.SONG3'].includes(x.song)) && ballad.rows.length === 3);
  const html = M.chartHtml(view, items);
  assert.match(html, /지난주 \d+\/\d+ ~ \d+\/\d+ · 확정/); assert.match(html, />12명</); assert.ok(html.includes(M.MUSIC_CHART_NOTE)); assert.ok(!html.includes(M.GENRE_NOTE));
  assert.equal((html.match(/data-lm-see=/g) ?? []).length, 5);
  const gh = M.chartHtml(ballad, items, 'ballad');
  assert.ok(gh.includes('새로 올라온 곡') && gh.includes('판매자가 선택한 장르예요') && !gh.includes('lm-rank') && !gh.includes('명<'));
  const n = r.calls.length; await M.loadCharts(r.invoke, none, NOW); assert.equal(r.calls.length, n, '끝난 주는 한 번만 센다');
});

test('한 장르에 10명·5곡이 모이면 그 장르 순위가 열린다', async () => {
  const scene = musicScene(M, { now: NOW, genres: ['ballad', 'ballad', 'ballad', 'ballad', 'ballad', 'rock'] });
  const read = async list => new Map(await Promise.all(list.map(async a => [a, { complete: true, txs: (await norm(scene.book(a))) }])));
  const norm = async b => b.transactions.map(t => ({ txid: t.txid, blockHash: t.blockHash, blockHeight: t.blockHeight, blockTime: t.blockTime * 1000, outputs: t.vout.map(v => ({ n: v.n, atoms: v.value, scriptHex: v.hex })), inputAddresses: t.vin.map(v => v.addresses[0]) }));
  const view = (await M.computeCharts(M.relaySongs(scene.rows), read, NOW)).music, items = scene.listings.map(M.normalizeListing);
  assert.equal(M.viewFor(view, items, 'ballad').mode, 'chart'); assert.equal(M.viewFor(view, items, 'rock').mode, 'new');
});

test('문턱 미달·장부 못 읽음 → 순위 없이 새로 올라온 곡 · 릴레이가 안 되면 던진다(화면은 받아 둔 글로 새 곡만)', async () => {
  const W = 7 * 86_400_000;
  const few = (await M.loadCharts(rust(musicScene(M, { buyers: 9, now: NOW - W })).invoke, async () => null, NOW - W)).music;
  assert.equal(few.mode, 'new'); assert.ok(few.rows.length > 0);
  const blind = (await M.loadCharts(rust(musicScene(M, { now: NOW - 2 * W }), { aDown: true, catalogDown: true }).invoke, async () => null, NOW - 2 * W)).music;
  assert.equal(blind.mode, 'new'); assert.equal(blind.buyers, 0);
  await assert.rejects(M.loadCharts(rust(musicScene(M, { now: NOW - 3 * W }), { relayDown: true }).invoke, async () => null, NOW - 3 * W));
  const items = musicScene(M, { now: NOW }).listings.map(M.normalizeListing), v = M.onlyNew(items, M.weekOf(NOW), 'rock');
  assert.deepEqual(v.rows.map(x => x.title), ['새벽길']);
});

test('장부 주소 읽기: 아는 두 모양만 Rust 로 · 글 모양이 틀리면 버림 · 처음 적은 장르가 이긴다', async () => {
  const calls = [], get = M.chainGet(async (c, a) => { calls.push([c, a]); return null; }), a = M.addressAt(5, M.addressOfPublicKey);
  await get(`https://x/api/v2/address/${a}?details=txs&pageSize=1000&page=1`); await get(`https://x/addrs/${a}/txs?from=50&to=100`);
  assert.deepEqual(calls.map(c => [c[1].source, c[1].from]), [['a', 0], ['b', 50]]);
  for (const u of ['https://evil/x', `https://x/address/${a}/send`, `https://x/addrs/../txs?from=0&to=50`]) await assert.rejects(get(u));
  assert.equal(calls.length, 2);
  assert.deepEqual(M.relaySongs(null), []); assert.deepEqual(M.relaySongs([null, 3, { asset: 'A' }]), []);
  const row = { ...musicScene(M, { now: NOW }).rows[0] };
  const s = M.relaySongs([row, { ...row, createdAt: row.createdAt + 900, genre: 'trot' }]);
  assert.equal(s.length, 1); assert.equal(s[0].genre, 'ballad');
});

test('장르 칸: 음악 글의 아는 값만 · 모르는 값·다른 종류는 칸 없음 · 장르가 하나뿐이면 칩 없음', () => {
  const base = { category: 'music', genre: 'rock', check: { ok: true } };
  assert.equal(M.normalizeListing(base).genre, 'rock');
  assert.ok(!('genre' in M.normalizeListing({ ...base, genre: '<b>' }))); assert.ok(!('genre' in M.normalizeListing({ ...base, category: 'book' })));
  assert.equal(M.genreChipsHtml(['ballad'], null), '');
  assert.equal((M.genreChipsHtml(['ballad', 'rock'], 'rock').match(/<button/g) ?? []).length, 3);
  assert.ok(!M.chartHtml(M.onlyNew([{ asset: 'A#1', pubkey: 'p', title: '<img src=x onerror=1>', pay: 'x', publishedAt: 1, image: '' }], M.weekOf(NOW), null), []).includes('<img'), '남이 적은 제목은 글자로만');
});

test('올려 판 책도 센다(받는 주소 = 파일마다 따로) · 같은 파일을 두 번 올려 주소가 겹치면 둘 다 안 센다 · 값이 다른 돈은 안 센다', async () => {
  const addr = i => M.addressAt(i, M.addressOfPublicKey), week = M.weekOf(NOW), id = i => String(i).padStart(64, '0');
  const book = (i, payTo = addr(300 + i)) => ({ productId: id(i), kind: 'book', title: `책 ${i}`, author: String(i).repeat(64).slice(0, 64), seller: `s${i}`, sellerAddress: addr(400 + i), payTo, prices: ['300000000'], publishedAt: week.start / 1000 - 1000 });
  let n = 0;
  const tx = (to, buyer, sats = 297000000) => ({ txid: (++n).toString(16).padStart(64, '0'), blockHash: 'b'.repeat(64), blockHeight: 900000 + n, blockTime: week.start + 3600_000 * n, outputs: [{ n: 0, atoms: String(sats), scriptHex: M.p2pkhScriptHex(to) }, { n: 1, atoms: '3000000', scriptHex: M.p2pkhScriptHex(M.PLATFORM_ADDRESS) }], inputAddresses: [addr(buyer)] });
  const view = async (books, txs) => (await M.computeCharts(M.chartSongsFromProducts(books), async l => new Map(l.map(a => [a, { complete: true, txs: txs.filter(t => t.outputs[0].scriptHex === M.p2pkhScriptHex(a) || t.inputAddresses.includes(a)) }])), NOW)).book;
  const books = [1, 2, 3, 4, 5].map(i => book(i)), txs = Array.from({ length: 12 }, (_, b) => tx(books[b < 5 ? 0 : b % 5].payTo, 2000 + b));
  const v = await view(books, txs); assert.equal(v.mode, 'chart'); assert.equal(v.rows[0].song, M.chartKeyOfProduct(id(1))); assert.equal(v.buyers, 12);
  const twin = await view([...books, book(6, books[0].payTo)], txs); assert.ok(!(twin.rows ?? []).some(r => 'buyers' in r && [id(1), id(6)].map(M.chartKeyOfProduct).includes(r.song)), '주소가 겹친 둘은 세지 않는다');
  assert.equal((await view(books, books.map((b, i) => tx(b.payTo, 2100 + i, 100000000)))).buyers, 0, '값과 다른 돈');
});

test('화면 문구 금지어 0 · 순위에 상·혜택 없음', () => {
  const BAN = ['스트리밍', 'streaming', 'suno', '수노', '당근', '에스크로', 'escrow', '안심결제', '안전거래', '보장', '보호', '환불보장', '보상', '수익', '이자', '벌기', '시세', '투자', '토렌트', 'torrent', '앱스토어', '아무파일', '뽑기', '열쇠'];
  for (const f of ['src/market-music.ts', 'src/listing-market.ts', 'src/song-sell.ts', 'src/product-look.ts', 'src/product-public.ts', 'src/product-buy.ts', 'src/sell-all-copy.ts']) {
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
    const shown = [...src.matchAll(/"([^"\n]*[가-힣][^"\n]*)"/g)].map(m => m[1]);
    for (const w of BAN) for (const s of shown) assert.ok(!s.toLowerCase().includes(w), `${f} ${w}: ${s}`);
  }
});

test('장터 추천 곡은 공식 판매자의 최신 곡 하나만 고른다', () => {
  const song = { kind: 'music', productId: 'key', seller: M.OFFICIAL_SELLER_KEYS[0], at: 1 };
  const paid = { ...song, productId: 'address', seller: 'other', at: 2 };
  const book = { ...song, productId: 'book', kind: 'book', at: 3 };
  const other = { ...paid, productId: 'other', at: 4 };
  const shelf = { cards: [book, paid, other, song], chart: { products: [{ productId: 'address', payTo: M.OFFICIAL_SELLER_ADDRESSES[0] }] } };
  const all = M.marketSelection(shelf, 'all');
  // 12-21 페이블: 남의 키로 서명하고 payTo 만 공식 주소로 적은 곡('address')은 공식이 아니다 — 상품은 서명 키로만.
  assert.equal(all.newest, song);
  assert.deepEqual([...all.official].sort(), ['book', 'key']);
  assert.equal(M.marketSelection(shelf, 'book').newest, undefined);
  assert.equal(M.marketSelection({ ...shelf, cards: [other] }, 'music').newest, undefined);
  assert.equal(M.marketSelection(null, 'all').newest, undefined);
});
