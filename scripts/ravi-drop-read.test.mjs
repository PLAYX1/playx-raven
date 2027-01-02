// 라비에게 던진 글 읽기(01-02) — 값을 지어내지 않고, 헷갈리면 비워 둔다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
const root = resolve(import.meta.dirname, '..'), out = join(mkdtempSync(join(tmpdir(), 'rv-drop-')), 'read.mjs');
execFileSync(join(root, 'node_modules/.bin/esbuild'), [join(root, 'src/ravi-drop-read.ts'), '--bundle', '--format=esm', `--outfile=${out}`, '--log-level=error']);
const R = await import(out);
const { readWords, readAnswer, wantsSell, wantsStop, isQuestion } = R;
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
test('「까지」 없는 날짜는 마감으로 넘겨짚지 않는다', () => {
  const a = r('내일 비 온대'); assert.equal(a.deadline, undefined); assert.ok(a.day); assert.deepEqual(a.unsure, ['deadline']); assert.ok(r('귤 내일까지').deadline);
  const b = r('오늘 딴 딸기 1만원 20상자 올려줘'); assert.equal(b.name, '오늘 딴 딸기'); assert.equal(b.deadline, undefined); assert.equal(b.unsure, undefined);
  assert.equal(r('금요일에 수확한 배추 3천원').name, '금요일에 수확한 배추'); const c = r('한우 1/2마리 3만원 5개'); assert.equal(c.name, '한우 1/2마리'); assert.equal(c.max, '5'); assert.equal(c.deadline, undefined);
  assert.match(r('사과 1만원 이번 달 말까지').deadline, /-(28|29|30|31)$/); assert.deepEqual(r('사과 1만원 연말까지').unsure, ['deadline']); assert.equal(r('사과 1만원 연말까지').name, '사과');
});
test('배송비를 공짜라고 잘못 약속하지 않는다', () => {
  for (const x of ['사과 1만원 5만원 이상 무료배송', '사과 1만원 택배비 별도', '사과 1만원 배송비 미포함']) { const w = r(x); assert.equal(w.info.ship, undefined, x); assert.equal(w.price, '10000', x); assert.equal(w.name, '사과', x); }
  for (const x of ['무료 아니야', '포함 안 돼', '5만원 이상 무료배송']) assert.deepEqual(R.readAnswer('ship', x, '2027-01-02', 'KRW'), { info: {}, unsure: ['ship'] }, x);
});
test('범위·묶음·단위는 넘겨짚지 않는다', () => {
  for (const x of ['사과 25,000~29,000원', '사과 2~3만원', '사과 10개에 3만원']) { assert.equal(r(x).price, undefined, x); assert.equal(r(x).name, '사과', x); }
  assert.equal(r('사과 1개에 3만원').price, '30000'); assert.equal(r('사과 10~20상자').max, undefined); assert.equal(r('사과 29.000원').price, '29000'); assert.equal(r('3만 명이 본 소설책 9천원').price, '9000'); assert.equal(R.readAnswer('max', '1만 개', '2027-01-02', 'KRW').max, '10000');
});
test('돈 이야기·잡담은 상품 칸이 아니다', () => {
  for (const x of ['민수한테 500 RVN 이체해 줘', '500 RVN 전송해 줘', '5000원 부쳐줘', '친구에게 29,000 RVN 보내 줄래?', '친구에게 보내']) assert.ok(R.moneyTalk(x), x);
  for (const x of ['고마워', '점심에 5만원 썼어', '어제 커피 2병 마셨어', '안녕 라비야']) { assert.ok(R.isChat(x), x); assert.ok(!R.wantsEdit(x), x); assert.equal(R.readAnswer('price', x, '2027-01-02', 'KRW'), null, x); }
  for (const x of ['가격 27,000원으로 바꿔', '수량 30개', '원산지 청송']) assert.ok(R.wantsEdit(x) && !R.moneyTalk(x), x);
  for (const x of ['내 노래 5000원에 팔고 싶어', '내 레이븐코인 500 RVN 팔아 줘', 'PLAYX 자산 100 RVN에 장터에 올려 줘']) assert.ok(!R.wantsSell(x, r(x)), x);
});
test('손님 정보가 든 글', () => {
  for (const x of ['박서준 6012-3456-7890', '박서준 010-7777-1234 서울시 마포구 12 송장 12345678901234', '김하늘 EE123456789KR', '김하늘 010-1234-5678 612345678901', '+82 10 1234 5678 김하늘']) assert.ok(R.carriesPersonal(x), x);
  for (const x of ['가게 전화번호 010-1234-5678로 바꿔 줘', '2027-01-02 2027-01-09 일정', 'RFcq8pKQVtP4bk9yqsDhUJgpaVjetvaV9k 봐 줘', '1,234,567,890원', '잔액 3456789 맞아']) assert.ok(!R.carriesPersonal(x), x);
  const t = Date.now(); r('1'.repeat(190000)); R.carriesPersonal('1 '.repeat(90000)); assert.ok(Date.now() - t < 500);
});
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
const A = (asked, x) => R.readAnswer(asked, x, T, 'KRW');
test('2차 검토: 손님 정보의 여러 모양', () => {
  for (const x of ['박서준,010-1234-9999,서울시 마포구 월드컵로 12', '김하늘,010-1234-5678,612345678901', '박서준 (010)7777-1234 서울 마포구', '박서준 010)1234-5678', '박서준 010 - 1234 - 5678', '박서준 010–1234–5678', '박서준 ０１０－１２３４－５６７８', 'TEL010-1234-5678', '김하늘 010-****-5678', '제 친구 번호 010-1234-5678 김하늘', '김하늘 안내 전화 010-1234-5678', '어제 전화 010-1234-5678', '김하늘 서울시 마포구 월드컵로 12 101동 202호', '김하늘 02-123-4567']) assert.ok(R.carriesPersonal(x), x);
  for (const x of ['노드 IP 192.168.0.100 이거 맞아', '로또 3 12 24 33 40 45', '우리 가게 전화번호 010-1234-5678로 바꿔 줘', '우리 가게 주소 서울시 마포구 월드컵로 12로 바꿔 줘', '1,234,567원이면 얼마야', '오늘 서울시 날씨', '가격 29,000원 20개']) assert.ok(!R.carriesPersonal(x), x);
  assert.ok(!/010|문의/.test(R.withoutPhone('꿀사과 5kg 29,000원 20상자 문의 010-1234-5678')));
});
test('2차 검토: 물은 말에 평범하게 답하면 알아듣는다', () => {
  for (const x of ['그래놀라', '예가체프', '네스프레소', '응원봉', '함께 먹는 쿠키', '오케이 티셔츠']) assert.equal(A('name', x)?.name, x, x);
  for (const x of ['3만원으로 해 줘', '3만원 받고 싶어', '3만원이요', '만원']) assert.ok(A('price', x)?.price, x);
  for (const x of ['20개 있어요', '20상자 남았어', '20개로 해 줘']) assert.equal(A('max', x)?.max, '20', x);
  for (const x of ['금요일까지 해 줘', '금요일까지 주문 받아요', '주문은 1월 9일까지']) assert.ok(A('deadline', x)?.deadline, x);
  assert.equal(A('pickup', '1월 12일에 보내요').pickup, '2027-01-12');
  for (const x of ['고마워', '고마워 라비야', '네 감사합니다', '친구에게 29,000 RVN 보내 줄래', '500 RVN 보내', '5000원 보내 줘', '점심에 5만원 썼어']) assert.equal(A('price', x), null, x);
  assert.ok(R.wantsEdit('주문 마감일 1월 10일로 바꿔')); const w = r('꿀사과 5kg 29,000원 20상자 있어요'); assert.equal(w.name, '꿀사과 5kg'); assert.ok(!R.isChat('꿀사과 5kg 29,000원 20상자 있어요'));
});
test('2차 검토: 택배비 별도 금액 · 제외 · 공동구매라고 말한 물건', () => {
  const a = r('귤 10상자, 택배비 별도 4천원'); assert.equal(a.price, undefined); assert.equal(a.info.ship, '4,000원'); const b = r('귤 1만원 무료배송 도서산간 제외'); assert.equal(b.info.ship, undefined); assert.equal(b.name, '귤'); assert.equal(b.price, '10000');
  for (const x of ['충전기', '함께 먹는 쿠키', '게임 의자', '코인 티셔츠']) { const q = `${x} 2만원 10개 공동구매 올려 줘`; assert.equal(r(q).name, x); assert.ok(R.wantsSell(q, r(q)), q); }
  assert.equal(r('귤 만원 10개').price, '10000'); assert.equal(r('귤 만원 10개').name, '귤');
});
test('3차 검토: 길게 되풀이한 글에도 멈추지 않는다', () => {
  const B = ['ㅋ', 'ㅎ', '안녕 ', '네', '?', ' ', '.', '~', '1', '1 ', '1,', '1-', '010-', '만', '님 ', '서울 ', '동', '가', '가 ', '까지 ', '원 ', '12일 ', '무료 ', '보내 ', '*', '(', '/1', 'a', 'AB'];
  for (const b of B) for (const tail of ['', ' 웃기다', ' 뭐 해']) {
    const x = b.repeat(Math.ceil(4000 / b.length)) + tail;
    for (const k of ['isChat', 'isQuestion', 'sendsMoney', 'moneyTalk', 'wantsEdit', 'wantsStop', 'withoutPhone', 'carriesPersonal', 'namesCustomer', 'read', 'answer']) { const t = performance.now(); k === 'read' ? r(x) : k === 'answer' ? A('price', x.slice(0, 199)) : R[k](x); const ms = performance.now() - t; assert.ok(ms < 250, `${k} 「${b}」 ${Math.round(ms)}ms`); }
  }
  for (const x of ['ㅋㅋㅋㅋ', 'ㅋㅋㅋ 고마워', '안녕 라비야', '고마워라비야', 'thank you', '네, 감사합니다!']) assert.ok(R.isChat(x), x);
  assert.ok(!R.isChat('라비') && !R.isChat('그래놀라') && !R.isChat(''));
});
test('3차 검토: 남은 손님 정보 모양과 지나친 막음', () => {
  for (const x of ['박서준 6012.3456.7890', '우리 가게 온 박서준 010-7777-1234', '김하늘 010_1234_5678', '김하늘 010/1234/5678', '김하늘 010·1234·5678', '김하늘 021234567', '김하늘 CJ601234567890', '사업자 김하늘 010-1234-5678', '김하늘 세종 한누리대로 2130']) assert.ok(R.carriesPersonal(x), x);
  for (const x of ['블록 시간 1735689600', '해시율 12345678901234', '2018 2019 2020 2021 가격 비교', '가게 전화번호 010-1234-5678로 바꿔 줘', '사업자 번호 123-45-67890 넣어 줘', '노드 IP 192.168.0.100', '원주율 3.1415926535', '1/9 사과', '제주 귤 5kg 25,000원 30상자', '비율 0.025123456']) assert.ok(!R.carriesPersonal(x), x);
  const c = R.withoutPhone('김하늘님 010-1234-5678 101동 202호 꿀사과 2상자 29,000원 공동구매 올려 줘'); assert.ok(R.namesCustomer(c));
  for (const x of ['꿀사과 29,000원 고객님 감사합니다', '받는 날 1월 12일 꿀사과']) assert.ok(!R.namesCustomer(x), x);
});
test('3차 검토: 값을 묻는 중의 송금 말', () => {
  for (const x of ['500 RVN 좀 보내 줘', '500 RVN 지금 보내줘', '500 RVN 민수 주소로 보내줘', '5만원 민수에게 줘', '500 RVN 보낼래']) for (const k of ['price', 'max', 'ship']) assert.equal(A(k, x), null, `${k} ${x}`);
  for (const x of ['3만원이고 12일에 보내요', '3만원으로 해 줘']) assert.ok(A('price', x)?.price, x);
  for (const x of ['무료로 해 줘', '무료', '포함', '공짜로 해요']) assert.equal(A('ship', x)?.info.ship, '가격에 포함', x);
});
