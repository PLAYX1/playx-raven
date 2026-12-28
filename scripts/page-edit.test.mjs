import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const js = (await build({ entryPoints: [new URL('../src/page-edit.ts', import.meta.url).pathname], bundle: true, write: false, format: 'esm' })).outputFiles[0].text;
const { COVER_HOLD, settleCover, swapCover, swapName } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
const page = (src) => `<main>\n<img class="cv" src="${src}" alt=""><h1>가</h1><p class="as">OLD</p></main>`;
test('아직 안 올린 표지는 올린 주소로 바뀌고, 다른 그림은 그대로다', () => {
  for (const src of ['blob:http://x/1', COVER_HOLD]) assert.match(settleCover(page(src), 'https://g/ipfs/C?a=1&b=$&'), /src="https:\/\/g\/ipfs\/C\?a=1&amp;b=\$&amp;"/);
  assert.equal(settleCover(page('https://a/b.png'), 'https://g/C'), page('https://a/b.png'));
});
test('올린 표지가 없으면 깨진 그림을 남기지 않는다', () => assert.doesNotMatch(settleCover(page('blob:x'), ''), /<img/));
test('고친 뒤 표지를 바꾸거나 처음 고르면 표지만 바뀐다', () => {
  assert.equal(swapCover(page('https://a/b.png'), 'blob:2'), page('blob:2'));
  assert.match(swapCover('<main><h1>가</h1></main>', 'blob:3'), /<main>\n<img class="cv" src="blob:3" alt=""><h1>가<\/h1>/);
});
test('자산 이름 줄만 바뀐다', () => assert.equal(swapName(page('x'), 'A$1'), page('x').replace('OLD', 'A$1')));
