// 12-28 「보낼 곳 모두 복사」(src/order-desk.ts shipTable) — 엑셀에 붙였을 때 손님 줄이 섞이거나 전화번호 앞 0 이 지워지지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { transformSync } from 'esbuild';
const src = readFileSync(resolve(import.meta.dirname, '../src/order-desk.ts'), 'utf8');
const from = src.indexOf('export const shipTable'), to = src.indexOf('\n};\n', from) + 4;
const { code } = transformSync(src.slice(from, to), { loader: 'ts', format: 'esm' });
const { shipTable } = await import('data:text/javascript,' + encodeURIComponent(code));
const row = (ship) => shipTable([{ items: [{ name: '귤', qty: 2 }], ship }]).split('\t');

test('따옴표로 시작하는 이름이 다음 줄을 삼키지 않는다', () => {
  const r = row({ name: '"홍" 길동', phone: '010-1', address: '가\n나', memo: '=1+1' });
  assert.deepEqual(r, ['"""홍"" 길동"', '010-1', '가 나', '귤 x2', "'=1+1"]);
});
test('숫자만 적은 전화번호는 글자로 남는다', () => {
  for (const [a, b] of [['01012345678', '010-1234-5678'], ['0212345678', '02-1234-5678'], ['021234567', '02-123-4567'], ['0311234567', '031-123-4567'], ['15881234', '1588-1234'], ['010 1234 5678', '010-1234-5678'], ['+82 10-1234-5678', "'+82 10-1234-5678"]])
    assert.equal(row({ name: '가', phone: a, address: '나', memo: '' })[1], b);
});
