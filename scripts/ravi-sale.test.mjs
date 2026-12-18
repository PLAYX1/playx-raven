// 12-18 라비 올려 팔기 초안(prepare_sale) — 라비는 칸만 채우고, 권리 확인·파일·올리기·서명은 사람이.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const main = readFileSync('src/main.ts', 'utf8'), sell = readFileSync('src/song-sell.ts', 'utf8'), rust = readFileSync('src-tauri/src/ravi_agent.rs', 'utf8');
const body = (src, start) => { const i = src.indexOf(start); assert.ok(i >= 0, start); let d = 0, j = src.indexOf('{\n', i); for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}' && --d === 0) return src.slice(i, k + 1); } };

test('초안 채우기는 권리 확인을 늘 끄고, 올리기·서명을 부르지 않는다', () => {
  const f = body(sell, 'async prefill(');
  assert.match(f, /\$<HTMLInputElement>\("ss-rights"\)\.checked = false/);
  assert.doesNotMatch(f, /checked = true|goPress|session\.post|signerFor|ensureUnlocked/);
  assert.equal(f.match(/if \(busy \|\| signed\(\)\) return false/g)?.length, 2, '올리는 중·서명한 초안은 앞뒤로 두 번 막는다');
  assert.match(f, /if \(done\) resetDraft\(\);[\s\S]*await pickKind/, '다 올린 뒤엔 새 초안부터');
  assert.match(f, /hasScreenBannedWord\(x\)/, '화면 금지어(수익·투자·보장 …)가 든 칸은 채우지 않는다');
  assert.match(f, /introProblem\(x\)/, '링크·연락처·사칭이 든 칸은 채우지 않는다');
});
test('라비 응답은 초안 화면을 열 뿐 — 「올렸다」고 말하지 않는다', () => {
  const f = body(main, 'async function raviPrepareSale(');
  assert.match(f, /아직 올라가지 않았어요/);
  assert.doesNotMatch(f, /올렸어요|올라갔어요|song_sell_publish|store_sign_doc|invoke\(/);
  assert.match(f, /sellerModeOn\(\)/, '판매자 모드에서만');
  assert.match(f, /한 번 사서 계속/); assert.match(f, /한 판마다 내기/);
  assert.match(main, /p\.name === "prepare_sale"\) await raviPrepareSale\(p\.args\)/);
});
test('Rust: prepare_sale 는 준비 도구 · 가격은 사람이 적은 숫자만 · 시스템 글에 권리·서명 금지', () => {
  assert.match(rust, /"prepare_node", "prepare_setting", "prepare_sale"\]/);
  assert.match(rust, /never the rights checkbox, never signing or posting/);
  assert.match(rust, /Some\(price\) => said_price\(original, price\)/, '가격은 「숫자+RVN」만');
  assert.match(rust, /sale_args_from_words\(&v\["args"\], original\)/, '말하지 않은 가격·방식은 뺀다');
});
