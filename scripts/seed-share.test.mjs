// 12-07 내가 산 파일 나눠 주기(src/seed-share.ts · Rust seed.rs) — 받기 상태 한 줄 · 카드 문구 · 배선을 DOM 없이 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
const root = resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
const load = (p, ctx = {}) => {
  const js = ts.transpileModule(read(p).replace(/^import .*;\n/gm, ''), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} }; vm.runInNewContext(js, { module: mod, exports: mod.exports, ...ctx }); return mod.exports;
};
const tf = (s, ...v) => s.replace(/\{(\d)\}/g, (_, i) => String(v[Number(i)]));
const BANNED = ['스트리밍', '보상', '수익', '투자', '시세', '보장', '보호', '에스크로', '당근', '탈중앙', '영구 보관'];

test('받기 상태: 열쇠 있음 → 지금 바로 받기(판매자 창구 켜짐) → 켜지면 자동 전달(+ 파일은 먼저 받아 둘 수 있음)', () => {
  const m = load('src/seed-share.ts');
  assert.equal(m.deliveryState({ hasKey: true, sellerOpen: false }).stage, 'have');
  const now = m.deliveryState({ hasKey: false, sellerOpen: true });
  assert.equal(now.text, '지금 바로 받기'); assert.equal(now.note, '');
  for (const open of [false, null]) {
    const later = m.deliveryState({ hasKey: false, sellerOpen: open });
    assert.equal(later.text, '판매자 컴퓨터가 켜지면 자동 전달');
    assert.match(later.note, /열쇠는 판매자 컴퓨터에서만/);
  }
});

test('카드 한 줄: 꺼짐 · 상한 닿음 · 보관 수와 오늘 보낸 양', () => {
  const m = load('src/seed-share.ts');
  const base = { on: true, capMb: 2000, todayBytes: 0, capped: false, files: 0, verified: 0 };
  assert.equal(m.seedLine(base, tf), '나눠 주는 파일 없음');
  assert.equal(m.seedLine({ ...base, files: 3, todayBytes: 1_500_000_000 }, tf), '산 파일 3개 보관 중 · 오늘 보낸 양 1.5GB');
  assert.match(m.seedLine({ ...base, capped: true }, tf), /오늘 상한/);
  assert.match(m.seedLine({ ...base, on: false }, tf), /산 파일은 이 컴퓨터에 그대로/);
});

test('문구: 금지어 없음 · 대가 없음 · 열쇠는 나눠 주지 않음 · kubo 한계를 같이 말한다', () => {
  const m = load('src/seed-share.ts');
  const all = [...Object.values(m.SEED_COPY), ...Object.values(m.DELIVERY_TEXT), m.DELIVERY_PREFETCH].join('\n');
  const html = read('index.html');
  const card = html.slice(html.indexOf('id="seed-card"'), html.indexOf('</div>', html.indexOf('id="seed-card"')));
  for (const w of BANNED) { assert.ok(!all.includes(w), `금지어 「${w}」`); assert.ok(!card.includes(w), `카드 금지어 「${w}」`); }
  assert.match(all, /대가 없는/); assert.match(all, /열쇠는 나눠 주지 않아요/); assert.match(all, /따로 알리지 않아요/);
  assert.match(card, /id="seed-on" checked/, '기본 켜짐'); assert.match(card, /value="2000"/, '기본 2GB');
  assert.match(html, /id="ad-disk"[^>]*hidden/, '남은 공간 알림은 판매 창구 카드에 · 기본 숨김');
});

test('배선: 구매자 화면은 미리 받기(verified=false) · 연 뒤에만 확인됨 · Rust 명령 등록 · 열쇠는 seed.rs 에 없음', () => {
  const ui = read('src/lock-ui.ts');
  assert.match(ui, /seedKeep\(lf\.cid, p\.asset, false\)/);
  const i = ui.indexOf('await decryptToMemory({'); assert.ok(i > 0 && ui.indexOf('seedKeep(entry.cid, p.asset, true)') > i, '평문 해시가 맞은 뒤에만 확인됨');
  const lib = read('src-tauri/src/lib.rs');
  for (const c of ['seed_state', 'seed_settings_set', 'seed_keep', 'seed_seller_open']) assert.ok(lib.includes(`seed::${c},`), c);
  const lock = read('src-tauri/src/app_lock.rs');
  assert.ok(!/"seed_keep"/.test(lock), '잠긴 동안은 붙잡지 않는다');
  const rs = read('src-tauri/src/seed.rs').split('#[cfg(test)]')[0];
  for (const bad of ['lockkey::', 'lock_secret', 'put_named_key', 'repo/gc', 'remove_dir']) assert.ok(!rs.includes(bad), bad);
  assert.match(rs, /unwrap_or\(true\)/, '기본 켜짐'); assert.match(rs, /DEFAULT_CAP_MB: u64 = 2000/);
});
