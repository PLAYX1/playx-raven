// 12-07 권장 안전 필터(데스크탑) — 좁은 키·공개 목록·번호 되돌림 거절·만료·실패하면 연다·사용자 스위치·숨기기/신고. 던져 버리는 키만, 네트워크 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const built = await build({ entryPoints: ['scripts/fixtures/safety-entry.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const S = mod.exports;

const memory = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); } }; };
globalThis.localStorage = memory();
const ACTIVE = S.ed25519.utils.randomPrivateKey(), BACKUP = S.ed25519.utils.randomPrivateKey(), THIEF = S.ed25519.utils.randomPrivateKey();
const KEYS = [S.publicSafetyKey(ACTIVE), S.publicSafetyKey(BACKUP)];
const DAY = 86_400_000, NOW = Date.parse('2026-12-07T12:00:00.000Z'), AT = '2026-12-07T00:00:00.000Z';
const SPAMMER = 'd'.repeat(64), EVENT = 'e'.repeat(64), NEIGHBOR = 'c'.repeat(64);
const CID = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
const entries = [
  { kind: 'event', value: EVENT, reason: 'scam', addedAt: AT },
  { kind: 'listing', value: `30402:${SPAMMER}:secret-offer`, reason: 'scam', addedAt: AT, note: 'SECRET OFFER' },
  { kind: 'doc', value: CID, reason: 'malware', addedAt: AT },
];
const text = (over = {}, key = ACTIVE) => JSON.stringify(S.signSafetyList({ listVersion: 1, issuedAt: AT, expiresAt: new Date(Date.parse(AT) + 30 * DAY).toISOString(), scope: S.SAFETY_SCOPE, entries, ...over }, key));
const relay = served => async (cmd, args) => { assert.equal(cmd, 'market_http_get'); assert.equal(args.url, S.SAFETY_FILTER_URL); if (served.text === null) throw new Error('offline'); return { ok: true, status: 200, text: served.text }; };
const listings = [
  { eventId: EVENT, pubkey: NEIGHBOR, d: 'by-event-id', mine: false }, { eventId: '1'.repeat(64), pubkey: SPAMMER, d: 'secret-offer', mine: false },
  { eventId: '2'.repeat(64), pubkey: SPAMMER, d: 'bike', mine: false }, { eventId: '3'.repeat(64), pubkey: NEIGHBOR, d: 'chair', mine: false },
];

test('출하 상태: 믿는 키가 비어 있다 → 묻지도 않고 숨기는 것도 없다 · 좁은 키는 운영 키 배열과 다른 자리', async () => {
  assert.deepEqual([...S.SAFETY_FILTER_KEYS], [], '대표가 공개키를 주기 전에는 비어 있다(지어낸 키 없음)');
  assert.notEqual(S.SAFETY_FILTER_KEYS, S.SIGNED_LISTS_PUBLIC_KEYS);
  let calls = 0;
  const r = await S.refreshSafetyDesk({ invoke: async () => { calls++; return { ok: true, status: 200, text: text() }; }, storage: memory(), now: () => NOW });
  assert.equal(calls, 0); assert.equal(r.fetched, 'skipped'); assert.equal(S.activeSafetyFilter().size, 0);
  const src = readFileSync('src/safety-keys.ts', 'utf8');
  assert.match(src, /TODO\(대표\)/); assert.doesNotMatch(src, /PRIVATE KEY|keyId:\s*"[a-f0-9]{16}"/);
});

test('범위: 사유 코드는 넷뿐 — 가격·경쟁·의견·품질은 서명이 맞아도 목록 전체를 버린다', () => {
  assert.deepEqual([...S.SAFETY_REASONS], ['scam', 'phishing', 'malware', 'illegal']);
  for (const reason of ['price', 'competitor', 'opinion', 'quality', 'other']) {
    const r = S.applySafetyList(S.emptySafetyState(), text({ entries: [...entries, { kind: 'npub', value: NEIGHBOR, reason, addedAt: AT }] }), NOW, KEYS);
    assert.equal(r.applied, false); assert.equal(r.reason, 'reason');
  }
});

test('받기 → 숨기기: 이벤트 id · 글 주소 · 게임 문서. 같은 사람의 다른 글·내 글은 그대로', async () => {
  const storage = memory(), served = { text: text({ listVersion: 3 }) };
  const r = await S.refreshSafetyDesk({ invoke: relay(served), storage, keys: KEYS, now: () => NOW });
  assert.equal(r.fetched, 'ok'); assert.equal(r.listVersion, 3); assert.equal(r.size, 3);
  assert.deepEqual(S.visibleListings(listings, []).map(l => l.d), ['bike', 'chair']);
  assert.equal(S.listingSafetyHit(listings[1]).reason, 'scam');
  assert.deepEqual(S.visibleListings([{ ...listings[1], mine: true }], []).length, 1, '내 글은 숨기지 않는다');
  assert.equal(S.productBlocked({ docCid: CID }), true);
  assert.equal(S.productBlocked({ docCid: 'Qm' + 'z'.repeat(44) }), false);

  // 사용자 스위치(설정 한 줄): 끄면 전부 보인다. 다시 켜면 숨긴다. 선택은 이 컴퓨터에 남는다.
  assert.equal(S.readSafetySwitch(storage), true, '처음 켜짐(권장)');
  S.writeSafetySwitch(false, storage);
  assert.equal(S.visibleListings(listings, []).length, 4); assert.equal(S.productBlocked({ docCid: CID }), false);
  assert.equal(S.readSafetySwitch(storage), false);
  S.writeSafetySwitch(true, storage);
  assert.equal(S.visibleListings(listings, []).length, 2);

  // 도난·되돌림: 낮은 번호 · 모르는 키 · 쓰레기 → 거절하고 지금 목록 유지.
  served.text = text({ listVersion: 2, entries: [] });
  assert.equal((await S.refreshSafetyDesk({ invoke: relay(served), storage, keys: KEYS, now: () => NOW })).fetched, 'rollback');
  served.text = text({ listVersion: 9, entries: [] }, THIEF);
  assert.equal((await S.refreshSafetyDesk({ invoke: relay(served), storage, keys: KEYS, now: () => NOW })).fetched, 'unknown-key');
  served.text = '<html>';
  assert.equal((await S.refreshSafetyDesk({ invoke: relay(served), storage, keys: KEYS, now: () => NOW })).size, 3);
  // 예비 키로 더 높은 번호 → 적용.
  served.text = text({ listVersion: 4, entries: entries.slice(0, 1) }, BACKUP);
  const next = await S.refreshSafetyDesk({ invoke: relay(served), storage, keys: KEYS, now: () => NOW });
  assert.equal(next.fetched, 'ok'); assert.equal(next.size, 1);
  // 실패하면 연다: 새 목록 없이 만료가 지나면 전부 보인다.
  served.text = null;
  const lapsed = await S.refreshSafetyDesk({ invoke: relay(served), storage, keys: KEYS, now: () => NOW + 40 * DAY });
  assert.equal(lapsed.source, 'expired'); assert.equal(S.visibleListings(listings, []).length, 4);
  S.installSafetyFilter(null);
});

test('숨기기(이 컴퓨터만): 내가 숨긴 글은 빠지고, 필터 스위치와 무관하다', () => {
  globalThis.localStorage = memory();
  assert.deepEqual(S.readHiddenListings(), []);
  S.hideListing(listings[3]); S.hideListing(listings[3]);
  assert.deepEqual(S.readHiddenListings(), [S.listingHideKey(listings[3])]);
  assert.deepEqual(S.visibleListings(listings).map(l => l.d), ['by-event-id', 'secret-offer', 'bike']);
  assert.equal(S.visibleListings([{ ...listings[3], mine: true }]).length, 1);
});

test('코드 고정: 장터 카드에 숨기기·신고 · 설정 한 줄 · 러스트 중계 주소 · 지갑과 같은 core 파일', () => {
  const lm = readFileSync('src/listing-market.ts', 'utf8');
  assert.match(lm, /data-lm-hide=/); assert.match(lm, /data-lm-report=/); assert.match(lm, /report_send/); assert.match(lm, /visibleListings\(items\)/);
  assert.match(readFileSync('src/arcade-market.ts', 'utf8'), /data-ar-card-report/, '오락실 카드 신고는 그대로');
  const html = readFileSync('index.html', 'utf8');
  assert.equal((html.match(/id="sf-on"/g) || []).length, 1); assert.match(html, /id="sf-on" checked/, '처음 켜짐');
  const rs = readFileSync('src-tauri/src/market.rs', 'utf8');
  assert.ok(rs.includes(`pub const SAFETY_FILTER_URL: &str = "${S.SAFETY_FILTER_URL}";`), '러스트가 받는 주소 = 화면이 묻는 주소');
  assert.match(readFileSync('src/main.ts', 'utf8'), /startSafetyFilterDesk\(/);
  // 지갑 저장소 core/signed-lists/safety-filter.ts 와 바이트가 같아야 한다(고친다면 지갑에서 고치고 다시 복사 — 이 해시도 함께).
  const here = readFileSync('core/signed-lists/safety-filter.ts');
  assert.equal(createHash('sha256').update(here).digest('hex'), 'b2e9fc3bf2d871618a9b143d2d954c033b669dcafca779ff4c1c3b2401733708');
  const wallet = (process.env.RV_WALLET_REPO || '') + '/core/signed-lists/safety-filter.ts';
  if (process.env.RV_WALLET_REPO && existsSync(wallet)) assert.ok(readFileSync(wallet).equals(here), '지갑 원본과 같다');
});
