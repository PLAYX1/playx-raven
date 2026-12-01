// 12-02 암호 걸기/바꾸기 창: 상황에 맞는 경고 하나만 보인다(바꾸기 경고는 여태 한 번도 안 켜졌다).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const main = readFileSync('src/main.ts', 'utf8');
const html = readFileSync('index.html', 'utf8');
const ast = ts.createSourceFile('main.ts', main, ts.ScriptTarget.Latest, true);
const fn = name => ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === name).getText(ast);
const compile = code => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

async function open(encrypted) {
  const els = {};
  const el = id => (els[id] ??= { id, style: { display: html.includes(`id="${id}" style="display:none"`) ? 'none' : '' }, textContent: '', innerHTML: '', value: 'x' });
  const ctx = vm.createContext({ $: el, invoke: async () => ({ encrypted }), gateEnc() {}, encMode: 'new' });
  vm.runInContext(compile(fn('openEncrypt')), ctx);
  await ctx.openEncrypt();
  return els;
}

test('두 경고 칸이 화면에 있다', () => {
  assert.match(html, /id="enc-warn-new"/);
  assert.match(html, /id="enc-warn-change"/);
});

test('처음 걸기: 걸기 경고만', async () => {
  const els = await open(false);
  assert.equal(els['enc-warn-new'].style.display, '');
  assert.equal(els['enc-warn-change'].style.display, 'none');
  assert.equal(els['enc-old-row'].style.display, 'none');
});

test('바꾸기: 바꾸기 경고만(새 암호를 잊으면 사라진다)', async () => {
  const els = await open(true);
  assert.equal(els['enc-warn-change'].style.display, '');
  assert.equal(els['enc-warn-new'].style.display, 'none');
  assert.equal(els['enc-old-row'].style.display, '');
});
