// 12-17 별빛 겉모습 — 하늘이 어디에만 있는지, 무엇을 하지 않는지, 날짜 장면, 번역.   node --test scripts/starlight.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const src = read('src/starlight.ts'), css = read('src/starlight.css'), main = read('src/main.ts');
const load = async (f) => import('data:text/javascript,' + encodeURIComponent(ts.transpileModule(read(f), { compilerOptions: { module: 99, target: 99 } }).outputText));

test('겉모습은 그림만 — 지갑·노드·네트워크를 부르지 않는다', () => {
  assert.doesNotMatch(src, /invoke|fetch\(|WebSocket|XMLHttpRequest|geolocation|innerHTML/);
  assert.match(src, /pointer|aria-hidden/); assert.match(css, /\.sl-sky \{[^}]*pointer-events:none/);
});
test('하늘은 이야기 목록 머리와 라비 첫 화면 두 곳뿐', () => {
  assert.equal([...src.matchAll(/sky\("([\w-]+)"\)/g)].map((m) => m[1]).join(), 'tk-sky,ravi-sky');
  assert.equal((main.match(/startStarlight\(\)/g) || []).length, 1);
  assert.ok(main.indexOf('"./starlight.css"') > main.indexOf('"./responsive.css"'), '맨 뒤에 실린다');
  assert.match(css, /#ravi-panel:has\(#chat-log \.msg\.me\) #ravi-sky, #ravi-panel\.reviewing #ravi-sky, #ravi-sky\[data-full\] \{ display:none/);
});
test('금색은 보내기에만', () => {
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').filter((r) => /background:var\(--sl-gold/.test(r));
  assert.equal(rules.length, 2);
  for (const r of rules) for (const id of r.match(/#[\w-]+/g)) assert.ok(['#page-home', '#rv-home-send', '#overview-send', '#w-send-rvn', '#s-go'].includes(id), id);
});
test('장면은 날짜로만', async () => {
  const s = await load('src/season/season.ts'), at = (y, m, d, l = 'ko', z = 'Asia/Seoul') => s.sceneOfDate(new Date(y, m - 1, d, 12), l, z);
  assert.equal(at(2026, 12, 25), 'christmas'); assert.equal(at(2027, 1, 1), 'newyear'); assert.equal(at(2026, 12, 17), 'snow');
  assert.equal(at(2027, 9, 15), 'fullmoon'); assert.equal(at(2027, 9, 15, 'en'), 'clear'); assert.equal(at(2026, 12, 17, 'en', 'Australia/Sydney'), 'clear');
  assert.equal(s.parseSeason('<b>'), 'auto'); assert.equal(s.parseSeason('constructor'), 'auto'); assert.equal(s.sceneFor('off', new Date(2026, 11, 25), 'ko'), 'clear');
});
test('새 글은 열 나라 말 모두 있다', async () => {
  const { STARLIGHT_COPY } = await load('src/starlight-copy.ts'), s = await load('src/season/season.ts');
  const need = [...Object.values(s.SCENES).flatMap((x) => [x.name, x.hello, x.sub]).filter(Boolean), ...[6, 12, 18, 23].map(s.helloOfHour), '날씨와 특별한 날', '저절로', '끄기'];
  for (const k of need) { assert.equal(STARLIGHT_COPY[k]?.filter(Boolean).length, 3, k); for (const l of ['de', 'es', 'fr', 'it', 'pt-BR', 'ru']) assert.ok(JSON.parse(read(`public/i18n/${l}.json`)).dict[k], l + ' ' + k); }
});
