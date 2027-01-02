// 라비에게 던진 글 읽기(01-02) — 값을 지어내지 않고, 헷갈리면 비워 둔다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
const root = resolve(import.meta.dirname, '..'), out = join(mkdtempSync(join(tmpdir(), 'rv-drop-')), 'read.mjs');
execFileSync(join(root, 'node_modules/.bin/esbuild'), [join(root, 'src/ravi-drop-read.ts'), '--bundle', '--format=esm', `--outfile=${out}`, '--log-level=error']);
const { readWords, readAnswer, wantsSell, wantsStop, isQuestion } = await import(out);
const T = '2027-01-02'; // 토요일
const r = s => readWords(s, T);

test('한 줄에 다 적은 상품', () => {
  assert.deepEqual(r('청송 꿀사과 5kg 29,000원 20상자 이번 주 금요일까지'), { info: {}, name: '청송 꿀사과 5kg', price: '29000', currency: 'KRW', max: '20', unsure: ['deadline'] }, '토요일에 이번 주 금요일은 이미 지났다 — 비워 둔다');
  assert.equal(r('청송 꿀사과 5kg 29,000원 20상자 금요일까지').deadline, '2027-01-08');
  assert.equal(r('청송 꿀사과 5kg 29,000원 20상자 다음 주 금요일까지').deadline, '2027-01-08');
  assert.deepEqual(r('제주 귤 5kg를 2만5천원에 30개 1월 9일까지 팔아줘'), { info: {}, name: '제주 귤 5kg', price: '25000', currency: 'KRW', max: '30', deadline: '2027-01-09' });
  assert.deepEqual(r('이름: 아카시아꿀 1kg\n가격 18,000원\n수량 15병\n원산지: 강원 홍천\n택배비 포함\n마감 1/10\n받는 날 1/13'), { info: { origin: '강원 홍천', ship: '가격에 포함' }, name: '아카시아꿀 1kg', price: '18000', currency: 'KRW', max: '15', deadline: '2027-01-10', pickup: '2027-01-13' });
  assert.deepEqual(r('드립 커피 500g, 120 RVN, 40팩, 최소 10개 모이면, 일주일 동안'), { info: {}, name: '드립 커피 500g', price: '120', currency: 'RVN', max: '40', min: '10', deadline: '2027-01-09' });
});
test('돈 읽기', () => {
  for (const [s, v] of [['귤 3만원', '30000'], ['귤 3만 5천원', '35000'], ['귤 3만5000원', '35000'], ['귤 5천원', '5000'], ['귤 1.5만원', '15000'], ['귤 29000원', '29000'], ['귤 1,250,000원', '1250000']]) assert.equal(r(s).price, v, s);
  assert.deepEqual([r('coffee $12.50').price, r('coffee $12.50').currency], ['12.5', 'USD']);
});
test('헷갈리면 비워 둔다', () => {
  assert.equal(r('꿀사과 정가 40,000원 할인 29,000원 20상자').price, undefined, '값이 둘');
  assert.equal(r('꿀 2병 3만원 20상자').max, undefined, '수량이 둘');
  assert.equal(r('꿀 2병 3만원 총 20상자').max, '20', '분명하면 그것');
  assert.equal(r('계란 30개입 9,000원 50판').max, '50', '「30개입」은 수량이 아니다');
  assert.equal(r('귤 1만원 10개 1월 1일까지').deadline, undefined, '지난 날');
  assert.equal(r('귤 1만원 10개 2월 30일까지').deadline, undefined, '없는 날');
  assert.equal(r('29,000원').name, undefined);
});
test('택배비는 상품 값으로 읽지 않는다', () => {
  const a = r('귤 5kg 25,000원 30상자 택배비 3,500원'); assert.equal(a.price, '25000'); assert.equal(a.info.ship, '3,500원');
  assert.equal(r('귤 5kg 25,000원, 택배비 4천원 착불').info.ship, '받을 때 4,000원');
  assert.equal(r('귤 25,000원 무료배송').info.ship, '가격에 포함');
});
test('날짜만 적은 것은 표시해 둔다', () => { assert.equal(r('내일 비 온대').loose, true); assert.equal(r('귤 내일까지').loose, undefined); });
test('이름의 끝 글자를 잘라 먹지 않는다', () => {
  assert.equal(r('가을 2만원').name, '가을'); assert.equal(r('햇마늘은 2만원').name, '햇마늘'); assert.equal(r('노을 사진 2만원').name, '노을');
  assert.equal(r('참기름 2만원 10병').name, '참기름'); assert.equal(r('한라봉 3kg 2만원').name, '한라봉 3kg');
});
test('물은 것에 짧게 답하기', () => {
  assert.deepEqual(readAnswer('ship', '가격에 포함', T, 'KRW'), { info: { ship: '가격에 포함' } });
  assert.deepEqual(readAnswer('ship', '3500', T, 'KRW'), { info: { ship: '3,500원' } });
  assert.deepEqual(readAnswer('price', '29,000', T, 'KRW'), { info: {}, price: '29000', currency: 'KRW' });
  assert.deepEqual(readAnswer('max', '20', T, 'KRW'), { info: {}, max: '20' });
  assert.equal(readAnswer('max', '오늘 매출 얼마야?', T, 'KRW'), null);
  assert.equal(readAnswer('name', '오늘 매출 얼마야?', T, 'KRW'), null);
  assert.deepEqual(readAnswer('pickup', '1월 12일', T, 'KRW'), { info: {}, pickup: '2027-01-12' });
});
test('글만으로 올리기는 분명할 때만', () => {
  const yes = s => wantsSell(s, r(s));
  assert.ok(yes('공동구매로 제주 귤 5kg 25,000원 30상자 올려 줘')); assert.ok(yes('참기름 2만원 10병 팔고 싶어'));
  for (const s of ['귤 25,000원에 팔렸어', '귤 5kg 25,000원이면 비싸?', '공동구매 어떻게 올려?', '5000 RVN 보내 줘', '어제 귤 25,000원 환불해 줘']) assert.ok(!yes(s), s);
  assert.ok(wantsStop('그만') && wantsStop('취소할래요') && !wantsStop('취소된 주문 보여 줘')); assert.ok(isQuestion('오늘 주문 몇 건이야'));
});
