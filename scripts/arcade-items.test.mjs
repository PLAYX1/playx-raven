// 게임 안 「한 번 사면 계속 열리는 것」(rv-app-item v1 · src/arcade-items.ts) — 가짜 창·가짜 시계·일회용 키. 네트워크·노드·실제 결제 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const built = await build({ entryPoints: ['scripts/fixtures/arcade-entry.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const A = mod.exports;
const key = A.secp256k1.utils.randomPrivateKey(), seller = A.addressOfPublicKey(A.secp256k1.getPublicKey(key, true));
const payTo = A.addressOfPublicKey(A.secp256k1.getPublicKey(A.secp256k1.utils.randomPrivateKey(), true));
const CID = 'Qm' + '7'.repeat(44);
const table = A.encodeArcadeItems([{ id: 'gold-sword', priceSats: '150000000', title: '황금 칼' }, { id: 'level-2', priceSats: '50000000', title: 'Level 2' }]);
const game = (over = {}, bytes = table) => {
  const doc = A.signArcadeProductForTest({ format: 'rv-arcade-product', v: 1, kind: 'arcade-game', id: 'star-run', version: 1, title: 'Star Run', description: '', priceSats: '0', seller, payTo, feeBps: 100,
    entry: 'index.html', cid: 'Qm' + '9'.repeat(44), files: [{ path: 'index.html', sha256: A.sha256Hex(A.utf8('h')), size: 1 }, ...(bytes ? [{ path: 'rv-items.json', sha256: A.sha256Hex(bytes), size: bytes.length }] : [])],
    x: { arcade: { mode: 'solo', network: 'none', minutes: 3 } }, ...over }, key);
  return A.productFromSourceItem({ key: `${seller}/star-run`, verified: false, listing: 'open', genre: 'other', docCid: CID, verifiedDoc: A.verifyArcadeProduct(doc) });
};
const tick = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)); };

test('메시지는 id 만 — 값·주소·이름을 실어 보내면 버린다', () => {
  assert.deepEqual(A.parseItemRequest({ type: 'rv-app-item', v: 1, buy: 'gold-sword' }), { kind: 'buy', id: 'gold-sword' });
  assert.deepEqual(A.parseItemRequest({ type: 'rv-app-item', v: 1, owns: 'level-2' }), { kind: 'owns', id: 'level-2' });
  for (const bad of [{ type: 'rv-app-item', v: 1, buy: 'gold-sword', priceSats: '1' }, { type: 'rv-app-item', v: 1, buy: 'gold-sword', payTo }, { type: 'rv-app-item', v: 1, buy: 'gold-sword', title: 'x' },
    { type: 'rv-app-item', v: 1, buy: 'a', owns: 'a' }, { type: 'rv-app-item', v: 2, buy: 'a' }, { type: 'rv-app-item', v: 1, buy: 'A B' }, { type: 'rv-app-item', v: 1, buy: ['a'] }, 'buy', null, []])
    assert.equal(A.parseItemRequest(bad), null, JSON.stringify(bad));
});

test('값표는 서명된 sha256 과 맞을 때만 · 결제 계획의 값·이름·받는 곳은 서명이 덮는 것에서만', () => {
  const p = game(), t = A.tableOf(p, table);
  assert.equal(A.sellsInside(p), true); assert.equal(A.sellsInside(game({}, null)), false);
  assert.equal(A.sellsInside(game({ lock: { scheme: 'rv-lock-v1', keyId: 'ab'.repeat(16), paths: ['rv-items.json'] } })), false, '잠긴 값표는 없는 것');
  assert.equal(A.tableOf(p, A.encodeArcadeItems([{ id: 'gold-sword', priceSats: '1000000', title: '황금 칼' }])), null, '바꿔치기한 값표');
  const plan = A.prepareItemPay(p, t, 'gold-sword');
  assert.deepEqual([plan.priceAtoms, plan.sellerAtoms, plan.feeAtoms, plan.payTo, plan.title, plan.docCid, plan.docHash], ['150000000', '148500000', '1500000', payTo, '황금 칼', CID, A.arcadeDocHash(p.doc)]);
  assert.throws(() => A.prepareItemPay(p, t, 'diamond'));
  assert.throws(() => A.prepareItemPay({ ...p, sellerAddress: seller }, t, 'gold-sword'), /mismatch/);
  assert.throws(() => A.prepareItemPay({ ...p, doc: { ...p.doc, payTo: seller } }, t, 'gold-sword'));
  assert.throws(() => A.prepareItemPay(p, { ...t, bytes: A.utf8('{}') }, 'gold-sword'));
  assert.equal(A.prepareItemPay(game({ priceSats: '100000000' }), t, 'level-2').priceAtoms, '50000000', '유료 한 판 게임에서도 값은 아이템 값');
  assert.deepEqual(A.rangeOf(t.items.values()), { count: 2, min: '50000000', max: '150000000' });
});

test('러스트와 같은 시험 문서를 똑같이 읽는다', () => {
  const v = JSON.parse(readFileSync('src-tauri/tests/fixtures/arcade-items-vector.json', 'utf8'));
  const d = A.verifyArcadeProduct(A.utf8(v.doc));
  assert.equal(d.key, v.key); assert.equal(d.docHash, v.docHash); assert.equal(d.doc.payTo, v.payTo);
  assert.deepEqual([...A.arcadeItemsFromFile(d, A.utf8(v.table)).items.keys()], ['gold-sword', 'level-2']);
});

test('받는 쪽: 다른 창·다른 출처·모르는 id·연속 요청 · 사람이 누르기 전엔 답이 없다 · 세 번 그만두면 쉰다', async () => {
  const t = A.tableOf(game(), table), sent = [], win = { postMessage: (m, to) => sent.push([m, to]) }, other = { postMessage: () => assert.fail('다른 창') };
  let clock = 1e6, other_pay = false, held = new Map(), buys = [], answer = async () => ({ owned: true });
  const h = A.itemListener({ target: () => win, items: () => t, otherPaying: () => other_pay, holds: async id => held.has(id) ? held.get(id) : false, buy: i => { buys.push(i); return answer(); }, now: () => clock });
  const say = (m, source = win, origin = 'null') => h.handle({ source, origin, data: { type: 'rv-app-item', v: 1, ...m } });
  const last = () => sent.at(-1)?.[0];
  say({ buy: 'gold-sword' }, other); say({ buy: 'gold-sword' }, win, 'https://evil.example'); say({ buy: 'gold-sword', priceSats: '1' }); await tick();
  assert.equal(sent.length + buys.length, 0);
  say({ buy: 'diamond' }); await tick(); assert.equal(last().reason, 'unknown'); assert.equal(buys.length, 0);
  other_pay = true; say({ buy: 'gold-sword' }); await tick(); assert.equal(last().reason, 'busy', '한 판 넣기 창이 열려 있는 동안'); other_pay = false;
  say({ owns: 'gold-sword' }); await tick(); assert.deepEqual(last(), { type: 'rv-app-item', v: 1, item: 'gold-sword', owned: false });
  let tap; answer = () => new Promise(r => { tap = r; });
  const n = sent.length;
  say({ buy: 'gold-sword' }); await tick(); assert.equal(buys.length, 1); assert.equal(sent.length, n, '누르기 전엔 답이 없다'); assert.equal(h.buying, true);
  assert.deepEqual(buys[0], { id: 'gold-sword', priceSats: '150000000', title: '황금 칼' });
  say({ buy: 'level-2' }); await tick(); assert.equal(last().reason, 'busy'); assert.equal(buys.length, 1, '창은 하나');
  clock += 30_000; tap({ owned: false, reason: 'declined' }); await tick(); assert.equal(last().reason, 'declined');
  say({ buy: 'gold-sword' }); await tick(); assert.equal(last().reason, 'too-fast', '닫자마자 또 띄우지 못한다');
  answer = async () => ({ owned: false, reason: 'declined' });
  for (let i = 0; i < 2; i++) { clock += 2000; say({ buy: 'gold-sword' }); await tick(); }
  assert.equal(buys.length, 3);
  clock += 2000; say({ buy: 'gold-sword' }); await tick(); assert.equal(last().reason, 'too-fast', '세 번 그만둔 뒤 1분'); assert.equal(buys.length, 3);
  clock += 61_000; answer = async () => { throw new Error('x'); }; say({ buy: 'gold-sword' }); await tick(); assert.equal(last().reason, 'failed'); assert.equal(h.buying, false);
  held.set('gold-sword', true); clock += 2000; const b = buys.length; say({ buy: 'gold-sword' }); await tick();
  assert.deepEqual(last(), { type: 'rv-app-item', v: 1, item: 'gold-sword', owned: true }); assert.equal(buys.length, b, '가진 것은 결제 창을 띄우지 않는다');
  clock += 61_000; const at = sent.length; for (let i = 0; i < 250; i++) say({ owns: 'level-2' }); await tick();
  assert.equal(sent.slice(at).filter(([m]) => m.reason === 'too-fast').length, 10, '「가졌나」는 1분 240번까지');
  clock += 2000; say({ buy: 'level-2' }); await tick(); assert.notEqual(last().reason, 'too-fast', '「가졌나」를 많이 물어도 사기는 막히지 않는다');
  held.set('level-2', null); clock += 61_000; say({ owns: 'level-2' }); await tick();
  assert.deepEqual(last(), { type: 'rv-app-item', v: 1, item: 'level-2', owned: false, reason: 'unavailable' }, '산 기록이 있는데 확인 못 하면 「미보유」라 하지 않는다');
  h.stop(); const end = sent.length; clock += 61_000; say({ owns: 'level-2' }); await tick(); assert.equal(sent.length, end);
});

test('올리기 표 ⇄ rv-items.json: 지갑 core 와 같은 파일 · 틀린 표는 쉬운 말 · 폴더 검사가 막는다', () => {
  const made = A.itemsTextOf([{ title: ' 황금 칼 ', id: 'gold-sword', price: '1.5' }, { title: '', id: '', price: '' }, { title: 'Level 2', id: 'level-2', price: '0.5' }]);
  assert.equal(made.text, new TextDecoder().decode(table));
  assert.deepEqual(A.readItemsText(made.text).items.map(i => [i.title, i.id, A.rvnField(i.priceSats)]), [['황금 칼', 'gold-sword', '1.5'], ['Level 2', 'level-2', '0.5']]);
  assert.deepEqual(A.itemsTextOf([]), { text: '' });
  const row = (title, id, price) => A.itemsTextOf([{ title: 'ok', id: 'ok', price: '1' }, { title, id, price }]);
  for (const [r, re] of [[['', 'a', '1'], /이름/], [['x'.repeat(61), 'a', '1'], /이름/], [['a', 'A B', '1'], /상품 코드/], [['a', 'ok', '1'], /같은 상품 코드/], [['a', 'a', 'x'], /숫자/], [['a', 'a', '0'], /0보다/], [['a', 'a', '100001'], /10만/], [['a', 'a', '0.00001'], /너무 작/]]) {
    const x = row(...r); assert.equal(x.row, 2); assert.match(x.problem, re);
  }
  assert.equal(A.itemsTextOf(Array.from({ length: 51 }, (_, i) => ({ title: 'a', id: `i${i}`, price: '1' }))).row, 51);
  assert.equal(A.suggestItemId('Gold Sword!', 1), 'gold-sword'); assert.equal(A.suggestItemId('황금 칼', 2), 'item-2'); assert.equal(A.suggestItemId('Gold', 3, ['gold']), 'gold-2');
  // 폴더 검사(사람이 고른 폴더 · 폰 · AI 초안이 모두 지나는 곳)
  const scan = text => A.scanOf({ folder: 'g', files: [{ path: 'index.html', sha256: 'a'.repeat(64), size: 1 }, { path: 'rv-items.json', sha256: 'b'.repeat(64), size: 9 }], htmlTexts: { 'index.html': '<p>' }, itemsText: text });
  assert.deepEqual(A.checkFolder(scan(made.text), 'index.html').problems, []);
  assert.match(A.checkFolder(scan('{"format":"rv-arcade-items","v":1,"items":[{"id":"a","priceSats":"0","title":"a"}]}'), 'index.html').problems[0].say, /값이 맞지 않/);
  for (const bad of ['{}', 'x', null, undefined]) assert.equal(A.checkFolder(scan(bad), 'index.html').problems[0].code, 'items', String(bad));
});

test('물건 50개를 한꺼번에 물어도 모두 답한다', async () => {
  const items = new Map(Array.from({ length: 50 }, (_, i) => [`i${i}`, { id: `i${i}`, priceSats: '100000000', title: 'a' }])), got = [], w = { postMessage: m => got.push(m) };
  const h = A.itemListener({ target: () => w, items: () => ({ items }), otherPaying: () => false, holds: async id => id === 'i7', buy: async () => ({ owned: true }) });
  for (const id of items.keys()) h.handle({ source: w, origin: 'null', data: { type: 'rv-app-item', v: 1, owns: id } });
  await tick();
  assert.equal(got.length, 50); assert.deepEqual(got.filter(m => m.reason), []); assert.deepEqual(got.filter(m => m.owned).map(m => m.item), ['i7']);
});

test('보내는 길은 하나 — 확인 창 뒤 · 값은 다시 만든 계획에서 · 게임이 준 값을 쓰지 않는다 · 금지어 없음', () => {
  const ui = readFileSync('src/arcade-items-ui.ts', 'utf8');
  assert.doesNotMatch(ui + readFileSync('src/arcade-market.ts', 'utf8') + readFileSync('src/arcade-items.ts', 'utf8') + readFileSync('src/arcade-items-editor.ts', 'utf8'), /"arcade_pay"|"arcade_quote"|arcade_item_pay/, '보내기는 arcade-pay.ts 에만');
  assert.ok(ui.indexOf('prepareItemPay(p') < ui.indexOf('await payArcade(plan'));
  for (const f of ['arcade-pay', 'pay-confirm']) assert.doesNotMatch(readFileSync(`src/${f}.ts`, 'utf8'), /localStorage\.|indexedDB|sessionStorage/);
  assert.doesNotMatch(ui + readFileSync('src/arcade-items.ts', 'utf8'), /localStorage\.|indexedDB|sessionStorage/, '산 기록은 화면 저장소가 아니라 실제 결제 영수증(러스트)에만');
  const copy = readFileSync('src/arcade-items-copy.ts', 'utf8') + readFileSync('src/arcade-copy.ts', 'utf8').split('\n').slice(-40).join('\n');
  for (const w of ['스트리밍', 'suno', '수노', '당근', '에스크로', '안심결제', '안전거래', '보장', '보호', '보상', '수익', '이자', '벌기', '시세', '투자', '토렌트', '앱스토어', '뽑기']) assert.ok(!copy.toLowerCase().includes(w), w);
});
