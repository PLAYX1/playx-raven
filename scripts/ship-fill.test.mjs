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
// 12-29 독립 검토에서 나온 것들
const whose = (r) => got(r).map((x) => x[2]);
test('번호가 먼저든 이름이 먼저든, 모르는 사람이 끝에 있어도 한 칸 밀리지 않는다', () => {
  for (const [s, want] of [['601111111111\n홍길동\n602222222222\n김하늘\n603333333333\n박다른', ['A', 'B', 'none']], ['송장번호 601111111111\n받는분 홍길동 010-1234-5678\n송장번호 602222222222\n받는분 박다른 010-9876-0000', ['A', 'none']],
    ['박다른\n601111111111\n홍길동\n602222222222', ['none', 'A']], ['601111111111 홍길동, 602222222222 김하늘, 603333333333 박다른', ['A', 'B', 'none']],
    ['601111111111 박다른 고객\n602222222222 홍길동 고객', ['none', 'A']], ['601111111111 박다른\n아직 안 보낸 분 홍길동', ['none']],
    ['보내는분: 홍길동\n받는분: 박다른\n송장번호: 601111111111', ['none']], ['홍길동님의 상품이 접수되었습니다.\n운송장번호: 601111111111', ['A']]]) assert.deepEqual(whose(m.fillFromText(s, O, CJ)), want, s);
  const both = m.fillFromText('김하늘 대표님 발송내역\n601111111111\n홍길동\n602222222222\n박다른', O, CJ);
  assert.deepEqual(whose(both), ['side', 'side'], '앞뒤에 다 이름이 있으면 묻는다'); assert.deepEqual(both.fills[0].near.sort(), ['A', 'B']);
  assert.deepEqual(whose(m.fillFromText('601111111111 홍길동\n602222222222 김하늘\n603333333333 박다른', O, CJ)), ['A', 'B', 'none'], '한 줄에 같이 있으면 그대로 맞춘다');
  assert.deepEqual(whose(m.fillFromText('601111111111\n홍길동\n602222222222\n김하늘', O, CJ)), ['A', 'B']);
});
test('이미 다른 주문에 넣은 송장은 빼고 센다', () => {
  const r = m.fillFromGrid([['운송장번호', '받는분', '전화'], ['601111111111', '홍길동', '010-1234-5678'], ['602222222222', '홍길동', '010-1234-5678']], O, CJ, new Set(['601111111111']));
  assert.deepEqual([got(r), r.old], [[['602222222222', CJ, 'A']], 1]);
});
test('전화가 같아도 이름이 다르면 묻고, 이름이 아예 없으면 전화로 맞춘다', () => {
  assert.deepEqual(whose(m.fillFromGrid([['운송장번호', '받는분', '전화'], ['601111111111', '홍길순', '010-1234-5678']], O, CJ)), ['name']);
  assert.deepEqual(whose(m.fillFromGrid([['운송장번호', '전화'], ['601111111111', '010-1234-5678']], O, CJ)), ['A']);
});
test('송화인 칸은 받는 사람이 아니다', () => assert.deepEqual(whose(m.fillFromGrid([['운송장번호', '송화인명', '송화인전화번호', '수화인명', '수화인전화번호'], ['601111111111', '홍길동', '010-1234-5678', '김*늘', '010-****-3333']], O, CJ)), ['B']));
test('엑셀이 전화의 앞 0 을 지워도 다른 사람인 것을 안다, 전화가 다 가려졌으면 이름만이라고 알린다', () => {
  const r = (p) => m.fillFromGrid([['운송장번호', '받는분', '전화'], ['601111111111', '홍길동', p]], O, CJ).fills[0];
  assert.equal(r('1099990000').why, 'phone'); assert.deepEqual([r('1012345678').orders, r('1012345678').byName], [['A'], false]);
  assert.deepEqual([r('010-****-****').orders, r('010-****-****').byName], [['A'], true]);
});
test('주문번호·사업자번호를 송장으로 읽지 않는다', () => {
  assert.deepEqual(got(m.fillFromGrid([['사업자번호', '123-45-67890'], ['주문번호', '운송장번호', '받는분'], ['202612291234', '601111111111', '홍길동']], O, CJ)), [['601111111111', CJ, 'A']]);
  assert.deepEqual(got(m.fillFromText('주문번호 202612291234 홍길동 송장 601111111111', O, CJ)), [['601111111111', CJ, 'A']]);
  const two = m.fillFromGrid([['202612291234', '홍길동', '601111111111']], O, CJ);
  assert.deepEqual(two.fills.map((f) => [f.why, f.near[0]]), [['two', 'A'], ['two', 'A']], '머리글이 없으면 어느 번호인지 묻는다');
});
test('쉼표가 찍힌 숫자 칸도 읽는다', () => assert.deepEqual(got(m.fillFromGrid([['운송장번호', '받는분'], ['601,111,111,111', '홍길동']], O, CJ)), [['601111111111', CJ, 'A']]));
test('고른 택배사를 쓴 줄만 표시한다', () => assert.deepEqual(m.fillFromText('홍길동 한진택배 601111111111\n김하늘 602222222222\n김하 6890123456789', O, CJ).fills.map((f) => f.guess), [false, true, false]));
test('제목 줄이 있는 엑셀에서 주문번호·날짜를 송장으로 읽지 않는다, 주소 속 남의 이름에 속지 않는다', () => {
  for (const [title, first, a] of [['송장 출력 내역', '주문번호', '2026122912345671'], ['운송장번호 조회 결과', '접수일', '2026-12-29'], ['운송장 목록', 'No', '1']])
    assert.deepEqual(got(m.fillFromGrid([[title], [first, '운송장번호', '받는분', '주소'], [a, '601111111111', '홍길동', '김하늘 빌딩'], [a, '602222222222', '박다른', '김하늘 빌딩']], O, CJ)), [['601111111111', CJ, 'A'], ['602222222222', CJ, 'none']], title);
});
// 되풀이되지 않는 난수(mulberry32). 곱셈이 정확한 정수 범위를 넘는 식을 쓰면 같은 모양만 돈다.
const dice = (seed) => (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n); };
test('마구 만든 글과 표 4천 가지에서 남의 송장이 저절로 들어가지 않는다', () => {
  const rnd = dice(+process.env.SHIP_SEED || 7), one = (l) => l[rnd(l.length)];
  const known = [...'가나다라마바사'].map((c, i) => ({ order: 'K' + i, name: '손' + c + '람', phone: '010123400' + (10 + i), items: [{ name: '귤', qty: 1 }] }));
  const strangers = [...'아자차카타파'].map((c, i) => ({ order: '', name: '남' + c + '림', phone: '010987600' + (10 + i) }));
  let right = 0, total = 0;
  for (let k = 0; k < 4000; k++) {
    const pool = [...known, ...strangers].sort(() => rnd(3) - 1).slice(0, 1 + rnd(5)), rows = pool.map((p, i) => ({ ...p, n: String(601000000000 + k * 10 + i) }));
    const tail = one(['', '', ' 고객', ' 귤', ' 상품', ' 주문']), nim = one(['', '님', ' 고객님']), tel = one([(p) => '', (p) => ' ' + p.phone, (p) => ' 010-****-' + p.phone.slice(-4)]);
    const head = one(['', '', '[CJ대한통운] 접수 결과\n', '오늘 주문\n', one(known).name + ' 대표님 발송내역\n', '안녕하세요\n']), foot = one(['', '', '\n감사합니다', '\n아직 안 보낸 분 ' + one(known).name, '\n문의 1588-1255', '\n' + one(known).name + '님은 내일']);
    const who = (p) => p.name + nim + tel(p) + tail, shape = rnd(6);
    let r;
    if (shape === 5) {
      const cols = [['주문번호', (p) => '20261229' + p.n.slice(-8)], ['운송장번호', (p) => p.n], ['받는분', (p) => p.name], ['전화', (p) => p.phone.slice(rnd(2))], ['보내는분', () => one(known).name], ['주소', () => one(known).name + ' 빌딩']].sort(() => rnd(3) - 1);
      r = m.fillFromGrid([...(rnd(2) ? [['송장 출력 내역']] : []), cols.map((c) => c[0]), ...rows.map((p) => cols.map((c) => c[1](p)))], known, CJ);
    } else r = m.fillFromText(head + rows.map((p) => [`${p.n} ${who(p)}`, `${who(p)} ${p.n}`, `${p.n}\n${who(p)}`, `${who(p)}\n${p.n}`, `송장번호: ${p.n}\n보내는분: ${one(known).name}\n받는분: ${who(p)}`][shape]).join(one(['\n', '\n\n'])) + foot, known, CJ);
    const truth = new Map(rows.map((p) => [p.n, p.order]));
    for (const f of r.fills) { if (f.orders.length) assert.deepEqual([f.number, f.orders], [f.number, [truth.get(f.number)]], JSON.stringify({ shape, head, foot, rows: rows.map((p) => p.name), tail, nim, tel: tel(rows[0]) })); }
    assert.equal(r.fills.length, rows.length, '말없이 사라지는 번호가 없다 ' + shape + head + foot + tail);
    total += rows.filter((p) => p.order).length; right += r.fills.filter((f) => f.orders.length).length;
  }
  assert.ok(right / total > 0.8, `저절로 맞춘 비율 ${right}/${total}`);
  console.log('저절로 맞춘 비율', Math.round((right / total) * 100) + '%');
});
test('상호·상태·주소가 붙고 이름이 택배사·칸 이름과 닮아도 남의 송장이 저절로 들어가지 않는다 (8천 가지)', () => {
  const rnd = dice(+process.env.SHIP_SEED || 11), one = (l) => l[rnd(l.length)];
  const K = ['홍길동', '김하늘', 'John Smith', '山田太郎', '한솔', '남궁민수'].map((name, i) => ({ order: 'K' + i, name, phone: '010123400' + (10 + i), items: [{ name: '귤 5kg' }] }));
  const S = ['박다른', '최모름', '한진우', '송장현', 'Mary Lee', '佐藤花子', '전화영', '김하', '이완료', '우체국', '한진'].map((name, i) => ({ order: '', name, phone: one(['010987600', '010123400']) + (10 + i) }));
  let ok = 0, all = 0;
  for (let k = 0; k < 8000; k++) {
    const rows = [...K, ...S].map((p) => [rnd(1e9), p]).sort((a, b) => a[0] - b[0]).slice(0, 1 + rnd(4)).map(([, p], i) => ({ ...p, n: String(601000000000 + k * 10 + i) }));
    const head = one(['', '', '의왕대리점\n', '안녕하세요 택배입니다\n', '안녕하세요 플레이엑스입니다\n발송 내역\n', '한진택배\n', one(K).name + '님 안녕하세요\n']), foot = one(['', '', '\n의왕대리점 드림', '\n감사합니다', '\n아직 안 보낸 분 ' + one(K).name, '\n고객센터 1588-1255']);
    const st = one(['', '', '배송완료', '1건', '12월 29일', '오늘 출고']), ph = rnd(3) === 0, ad = one([0, 0, 1, 2]), lab = one(['', '송장번호: ', '운송장 ', 'Tracking No: ']), from = one(['', '', '보내시는 분: ' + one(K).name + '\n', '보내는 분\n' + one(K).name + '\n받는 분\n']);
    const person = (p) => from + [p.name + (st ? ' ' + st : ''), ph && p.phone, ad && '경기 의왕시 내손로 1', ad === 2 && '롯데캐슬 101동 우편번호 16012'].filter(Boolean).join('\n'), shape = rnd(4);
    const text = head + rows.map((p) => [`${lab}${p.n}\n${person(p)}`, `${person(p)}\n${lab}${p.n}`, `${p.name}\n${lab}${p.n}\n${st || '귤 1박스'}`, `${lab}${p.n} ${person({ ...p }).slice(from.length).replace(/\n/g, ' ')}`][shape]).join(one(['\n', '\n\n', '\n---\n', '\nEG123456789KR\n박모름\n'])) + foot;
    const r = m.fillFromText(text, K, CJ), truth = new Map(rows.map((p) => [p.n, p.order]));
    for (const f of r.fills) { if (f.orders.length) { assert.equal(f.orders[0], truth.get(f.number), text); ok++; } if (!/우체국|한진(?!택배|우)/.test(text)) assert.equal(f.carrier, /^한진택배/.test(head) ? '한진택배' : CJ, '택배사 ' + text); }
    assert.equal(r.fills.length, rows.length, text); all += rows.filter((p) => p.order).length;
  }
  console.log('저절로 맞춘 비율', Math.round((ok / all) * 100) + '%');
});
test('한 건짜리 접수 문자는 받는 분 줄을 믿는다', () => {
  const sms = (to, more = '') => `고객님의 상품이 접수되었습니다\n운송장번호: 601111111111\n보내는 분: 김하늘\n받는 분: ${to}\n${more}상품명: 귤 1박스\n담당기사: 김하\n한진택배`;
  assert.deepEqual(got(m.fillFromText(sms('홍길동'), O, CJ)), [['601111111111', '한진택배', 'A']]);
  assert.deepEqual(whose(m.fillFromText(sms('박다른'), O, CJ)), ['none']);
  assert.deepEqual(whose(m.fillFromText(sms('홍길동', '받는 분 연락처: 010-9999-0000\n'), O, CJ)), ['phone']);
  assert.deepEqual(whose(m.fillFromText('받는분: 홍길동\n상품: 귤\n운송장번호: 601111111111\n받는분: 박다른\n상품: 귤\n운송장번호: 602222222222', O, CJ)).filter((x) => x === 'B'), []);
});
test('「받는곳」 칸이 있어도 「이름」 칸을 본다', () => assert.deepEqual(whose(m.fillFromGrid([['이름', '받는곳', '송장번호'], ['홍길동', '의왕시 1', '601111111111'], ['박다른', '의왕시 2', '602222222222']], O, CJ)), ['A', 'none']));
