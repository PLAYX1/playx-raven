import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const load = async (f) => import('data:text/javascript;base64,' + Buffer.from((await build({ entryPoints: [new URL('../src/' + f, import.meta.url).pathname], bundle: true, write: false, format: 'esm' })).outputFiles[0].text).toString('base64'));
const m = await load('ship-fill.ts');
const O = [
  { order: 'A', name: '홍길동', phone: '010-1234-5678', items: [{ name: '제주 귤', qty: 2 }] },
  { order: 'B', name: '김하늘', phone: '01022223333', items: [{ name: '사과', qty: 1 }] },
  { order: 'C', name: '김하', phone: '01044445555', items: [{ name: '배', qty: 1 }] },
  { order: 'D', name: 'John Smith', phone: '01066667777', items: [] },
];
const got = (r) => r.fills.map((f) => [f.number, f.carrier, f.orders.join('+') || f.why]);
const CJ = 'CJ대한통운';

test('택배사 엑셀: 보내는 분 칸은 보지 않고 받는 분으로 맞춘다', () => {
  const r = m.fillFromGrid([['발송 내역'], ['No', '운송장번호', '보내는분', '보내는분 전화', '받는분', '받는분 전화', '주소'],
    ['1', '6012-3456-7890', '김하늘', '010-2222-3333', '홍길동', '010-1234-5678', '의왕시'], ['2', '601234567891', '김하늘', '01022223333', '김하', '010-4444-5555', '서울']], O, CJ);
  assert.deepEqual(got(r), [['601234567890', CJ, 'A'], ['601234567891', CJ, 'C']]);
});
test('가린 이름·전화도 둘이 같이 맞으면 맞춘다, 하나만으로는 묻는다', () => {
  assert.deepEqual(got(m.fillFromGrid([['송장번호', '수하인', '연락처'], ['601234567890', '홍*동', '010-****-5678'], ['601234567891', '김*늘', '']], O, CJ)), [['601234567890', CJ, 'A'], ['601234567891', CJ, 'many']]);
});
test('이름이 같아도 전화가 다르면 저절로 넣지 않는다', () => assert.deepEqual(got(m.fillFromGrid([['송장번호', '받는분', '전화'], ['601234567890', '홍길동', '010-9999-0000']], O, CJ)), [['601234567890', CJ, 'phone']]));
test('이름의 일부만 같은 사람과 섞지 않는다', () => assert.deepEqual(got(m.fillFromText('김하늘 601234567890\n김하 601234567891', O, CJ)), [['601234567890', CJ, 'B'], ['601234567891', CJ, 'C']]));
test('택배사는 적힌 것 · 자릿수 · 고른 것 차례', () => {
  assert.deepEqual(got(m.fillFromText('홍길동님 한진택배 601234567890\n김하늘님 6890123456789\nJohn Smith 12345678901', O, CJ)).map((x) => x[1]), ['한진택배', '우체국', '로젠택배']);
  assert.equal(m.fillFromText('[롯데택배]\n홍길동 601234567890', O, CJ).fills[0].carrier, '롯데택배');
});
test('문자 모양 셋: 이름 뒤 번호 · 번호 뒤 이름 · 한 줄', () => {
  assert.deepEqual(got(m.fillFromText('홍길동\n601234567890\n\n김하늘\n601234567891', O, CJ)).map((x) => x[2]), ['A', 'B']);
  assert.deepEqual(got(m.fillFromText('601234567890\n홍길동\n601234567891\n김하늘', O, CJ)).map((x) => x[2]), ['A', 'B']);
  assert.deepEqual(got(m.fillFromText('홍길동 601234567890, 김하늘 601234567891', O, CJ)).map((x) => x[2]), ['A', 'B']);
  assert.deepEqual(got(m.fillFromText('601234567890 홍길동 010-1234-5678 의왕시 1로 2', O, CJ)).map((x) => x[2]), ['A']);
});
test('띄어 쓴 번호 · 외국식 전화 · 전화는 송장이 아니다', () => {
  assert.deepEqual(got(m.fillFromText('6012 3456 7890 홍길동 +82 10-1234-5678', O, CJ)), [['601234567890', CJ, 'A']]);
  assert.equal(m.fillFromText('홍길동 010-1234-5678 20261229', O, CJ).fills.length, 0);
});
test('같은 사람 주문이 둘이면 묻고, 물건 이름이 적혀 있으면 그것으로 고른다', () => {
  const two = [...O, { order: 'A2', name: '홍길동', phone: '01012345678', items: [{ name: '사과즙', qty: 1 }] }];
  assert.deepEqual(got(m.fillFromText('홍길동 601234567890', two, CJ)), [['601234567890', CJ, 'many']]);
  assert.deepEqual(got(m.fillFromText('홍길동 사과즙 601234567890', two, CJ)), [['601234567890', CJ, 'A2']]);
  assert.deepEqual(m.samePerson(two, 'A'), ['A', 'A2']);
});
test('한 주문에 다른 송장 둘이면 둘 다 묻고, 같은 송장이 두 번이면 한 번만', () => {
  assert.deepEqual(got(m.fillFromText('홍길동 601234567890\n홍길동 601234567899', O, CJ)).map((x) => x[2]), ['twice', 'twice']);
  assert.equal(m.fillFromText('홍길동 601234567890\n홍길동 601234567890', O, CJ).fills.length, 1);
});
test('번호만 있으면 저절로 안 맞추고, 누르면 차례로', () => {
  const r = m.fillFromText('601234567890\n601234567891', O, CJ);
  assert.ok(m.onlyNumbers(r)); assert.deepEqual(m.inOrder(r.fills, O).map((f) => f.orders[0]), ['A', 'B']);
});
test('엑셀이 줄여 버린 번호는 넣지 않고 센다', () => { const r = m.fillFromGrid([['송장번호', '받는분'], ['6.01235E+11', '홍길동']], O, CJ); assert.deepEqual([r.fills.length, r.cut], [0, 1]); });
test('엑셀에서 복사한 탭 글 — 줄바꿈 든 칸과 앞의 따옴표', () => assert.deepEqual(got(m.fillFromText('송장번호\t받는분\t주소\n\'601234567890\t홍길동\t"의왕시\n1호"\n601234567891\t김하늘\t서울', O, CJ)).map((x) => x[2]), ['A', 'B']));
test('끝 네 자리만 아는 폰에서도 이름과 함께 맞춘다', () => {
  const P = O.map((o) => ({ ...o, phone: o.phone.slice(-4) }));
  assert.deepEqual(got(m.fillFromText('홍길동 010-1234-5678 601234567890', P, CJ)).map((x) => x[2]), ['A']);
  assert.deepEqual(got(m.fillFromText('홍길동 010-1234-9999 601234567890', P, CJ)).map((x) => x[2]), ['phone']);
});
