// 12-07 판매자 「오늘」(src/seller-today.ts) — DOM 없이: 문구 금지어 · 번역 · 이 컴퓨터 명령만 · 판매 창구 엔진 손대지 않음 · Rust 명령 등록.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
const BANNED = ['스트리밍', '보상', '수익', '투자', '시세', '보장', '보호', '에스크로', '안심', '안전거래', '당근'];

test('문구: 금지어 없음 · 모든 문구에 영·일·중 번역', () => {
  const src = read('src/seller-today.ts'), copy = read('src/seller-today-copy.ts').replace(/\/\*[\s\S]*?\*\//g, '');
  const body = src.slice(src.indexOf('export const TODAY_COPY'), src.indexOf('} as const;'));
  const values = [...body.matchAll(/:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(values.length >= 20);
  for (const w of BANNED) { assert.ok(!body.includes(w), `금지어 「${w}」`); assert.ok(!copy.includes(w), `번역 금지어 「${w}」`); }
  for (const v of values) assert.ok(copy.includes(`"${v}": [`), `번역 없음: ${v}`);
  assert.match(read('src/dict.ts'), /SELLER_TODAY_COPY/);
});

test('이 컴퓨터 명령만 부른다 · fetch·소켓 없음 · 판매 창구 엔진은 읽기만', () => {
  const src = read('src/seller-today.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const called = [...src.matchAll(/invoke(?:<[^>]*>)?\('([a-z_]+)'/g)].map((m) => m[1]);
  const allowed = ['app_lock_state', 'auto_deliver_state', 'seed_state', 'seller_status_local'];
  assert.deepEqual([...new Set(called)].sort(), allowed.sort());
  for (const bad of ['fetch(', 'WebSocket', 'XMLHttpRequest', 'nostr', 'auto_deliver_set', 'auto_deliver_store', 'wireAutoDeliver', 'autoDeliverEngine']) assert.ok(!src.includes(bad), bad);
  // 안 읽은 쪽지는 shop-talk 의 이 컴퓨터 저장분 읽기(local:true) 를 그대로 쓴다.
  assert.match(read('src/shop-talk.ts'), /shop_dm_threads", \{ local: true/);
  assert.match(read('src/main.ts'), /unread: \(\) => import\("\.\/shop-talk"\)\.then\(\(st\) => st\.shopUnreadNow/);
});

test('배선: 「내 가게」 첫 탭(판매자만) · 처음 열 때 「오늘」 · Rust 명령 등록(메모리 값만)', () => {
  const html = read('index.html');
  const tabs = html.slice(html.indexOf('<div class="tabs">', html.indexOf('id="page-shop"')));
  const first = tabs.match(/<button class="tab[^"]*"[^>]*>/)[0];
  assert.match(first, /data-shoptab="today"/); assert.match(first, /data-seller-only hidden inert/);
  assert.match(html, /<div class="shoptab" id="shoptab-today"><\/div>/);
  const main = read('src/main.ts');
  assert.match(main, /if \(which === "today" && !sellerModeOn\(\)\) which = "orders";/);
  assert.match(main, /if \(sellerTodayFirst\) \{ sellerTodayFirst = false; shopTab\("today"\); \}/);
  assert.ok(read('src-tauri/src/lib.rs').includes('seller_status::seller_status_local,'));
  const rs = read('src-tauri/src/seller_status.rs');
  const fn = rs.slice(rs.indexOf('pub fn seller_status_local'), rs.indexOf('#[cfg(test)]'));
  for (const bad of ['await', 'nostr', 'fs::', 'reqwest']) assert.ok(!fn.includes(bad), bad);
  // 판매 창구 엔진 파일은 이 일에서 바뀌지 않는다(읽기만) — statusParts 만 가져다 쓴다.
  assert.match(read('src/seller-today.ts'), /import \{ statusParts \} from '\.\/auto-deliver';/);
});
