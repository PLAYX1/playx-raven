// 「RVN 노드」 켜지는 중·장부 받는 중·바빠서 늦음(src/node-start.ts) — 순수 함수·문구 시험. 노드·지갑·네트워크 없음.
// 12-07 신고 「이게 켜진 건가요? 3시간째인데」: 114분째 「켜기 시작」 + 「30분~1시간」. 다 켜져 장부를 받는 노드였다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

async function moduleAt(path) {
  const built = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.txt': 'text' } });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
  return mod.exports;
}
globalThis.navigator ??= { language: 'ko' };
const store = new Map();
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
globalThis.window = globalThis; globalThis.addEventListener ??= () => {};
globalThis.document = { documentElement: {}, addEventListener() {}, querySelectorAll: () => [], getElementById: () => null, body: {} };

const N = await moduleAt('src/node-start.ts');
const NOW = 1_800_000_000_000;
const BUSY = '노드가 바빠서 바로 답하지 못했어요. 켜지는 중이거나 장부를 따라잡는 중일 수 있어요.'; // raven.rs BUSY_SAY
const card = (boot, o = {}) => N.startCard({ boot, msg: BUSY, elapsedSecs: 114 * 60, seen: null, disk: null, nowMs: NOW, ...o });
const SYNC = { known: true, booting: false, syncing: true, sync_stalled: false, progress: 0.372, height: 1_234_567, tip_date: '2020-04-25', quiet_secs: 2, eta_secs: 5 * 3600 };
const BANNED = ['스트리밍', 'Suno', '수노', '당근', '에스크로', '안심 결제', '안전거래', '보장', '보호', '환불 보장', '보상', '수익', '이자', '벌기', '시세', '투자'];

test('신고 그대로: 바빠서 답이 늦고 기록은 장부 받는 중 → 「켜기 시작」이 아니라 진행률·블록·남은 시간', () => {
  const c = card(SYNC);
  assert.equal(c.kind, 'sync');
  assert.equal(c.title, '장부를 받는 중입니다');
  assert.equal(c.lines[0], '장부 받는 중 37.2% · 블록 1,234,567');
  assert.equal(c.lines[1], '2020-04-25 까지의 장부를 받았어요');
  assert.equal(c.lines[2], '남은 시간 약 5시간 (컴퓨터·인터넷에 따라 달라져요)');
  assert.match(c.lines[3], /노드는 켜져 있어요/);
  const all = [c.title, ...c.lines, c.guide].join(' ');
  assert.doesNotMatch(all, /켜기 시작|30분~1시간|켜지는 중/);
  assert.match(c.guide, /몇 시간에서 하루 넘게/);
  assert.match(c.guide, /끄지 말고/);
  assert.equal(c.trouble, null);
  assert.deepEqual(c.warns, []);
});

test('장부 끝 높이: 노드가 답한 값이 먼저 · 없으면 상대가 알려 준 값 · 내 높이보다 작으면 모른다', () => {
  const seen = { at: NOW - 60_000, blocks: 1_200_000, headers: 4_512_000, peers: 8 };
  assert.equal(card(SYNC, { seen }).lines[0], '장부 받는 중 37.2% · 블록 1,234,567 / 4,512,000');
  assert.equal(card({ ...SYNC, peer_height: 4_550_000 }).lines[0], '장부 받는 중 37.2% · 블록 1,234,567 / 4,550,000');
  assert.equal(card({ ...SYNC, peer_height: 4_550_000 }, { seen }).lines[0], '장부 받는 중 37.2% · 블록 1,234,567 / 4,512,000');
  assert.equal(card(SYNC, { seen: { ...seen, headers: 1_000 } }).lines[0], '장부 받는 중 37.2% · 블록 1,234,567');
  assert.equal(card({ ...SYNC, height: null }).lines[0], '장부 받는 중 37.2%');
  // 초반 0.xx% 가 0.0% 로 멈춰 보이지 않게.
  assert.equal(N.pctText(0.00123), '0.12');
  assert.equal(N.pctText(0.5), '50.0');
  assert.equal(N.pctText(7), '100.0');
});

test('받은 블록이 아직 없으면 「아직 다른 노드와 연결 중」(연결 수는 방금 읽었을 때만) · 남은 시간은 말하지 않는다', () => {
  const fresh = { ...SYNC, progress: 0, height: 0, tip_date: '2018-01-03', eta_secs: null };
  const c = card(fresh);
  assert.equal(c.lines[0], '아직 다른 노드와 연결 중이에요');
  assert.ok(!c.lines.some(l => /남은 시간|까지의 장부/.test(l)));
  assert.equal(card(fresh, { seen: { at: NOW - 30_000, blocks: 0, headers: 0, peers: 3 } }).lines[0], '아직 다른 노드와 연결 중이에요 (연결 3곳)');
  assert.equal(card(fresh, { seen: { at: NOW - N.SEEN_FRESH_MS - 1, blocks: 0, headers: 0, peers: 3 } }).lines[0], '아직 다른 노드와 연결 중이에요');
  // 연결이 0곳이면 인터넷을 보라고 한다(오래된 값으로는 말하지 않는다).
  assert.match(card(fresh, { seen: { at: NOW - 30_000, blocks: 0, headers: 0, peers: 0 } }).warns[0], /연결이 0곳/);
  assert.deepEqual(card(fresh, { seen: { at: NOW - N.SEEN_FRESH_MS - 1, blocks: 0, headers: 0, peers: 0 } }).warns, []);
});

test('남은 시간: 못 쟀으면 「재는 중」 · 분·시간·일', () => {
  assert.equal(card({ ...SYNC, eta_secs: null }).lines[2], '남은 시간은 재는 중이에요');
  assert.equal(N.etaWords(20), '약 1분');
  assert.equal(N.etaWords(40 * 60), '약 40분');
  assert.equal(N.etaWords(5.4 * 3600), '약 5시간');
  assert.equal(N.etaWords(47 * 3600), '약 47시간');
  assert.equal(N.etaWords(3 * 86400), '약 3일');
  assert.equal(N.durLong(114 * 60), '114분');
  assert.equal(N.durLong(3 * 3600 + 5 * 60), '3시간 5분');
  assert.equal(N.durLong(40), '40초');
});

test('진짜 막힘: 받는 중인데 기록이 그대로 → 이유 한 줄 + 껐다 켜기 · 남은 시간은 지운다', () => {
  const c = card({ ...SYNC, sync_stalled: true, quiet_secs: 16 * 60, eta_secs: null });
  assert.equal(c.trouble, 'quiet');
  assert.equal(c.troubleSay, '노드 기록이 16분째 그대로예요 · 블록 1,234,567 에서 멈춘 것 같아요');
  assert.ok(!c.lines.some(l => /남은 시간/.test(l)));
  // 디스크가 모자라면 미리 말한다. 넉넉하거나 못 쟀으면 말하지 않는다.
  assert.match(card(SYNC, { disk: { known: true, free_gb: 3 } }).warns[0], /디스크 남은 공간이 3GB/);
  assert.deepEqual(card(SYNC, { disk: { known: true, free_gb: N.DISK_WARN_GB } }).warns, []);
  assert.deepEqual(card(SYNC, { disk: { known: false } }).warns, []);
  assert.deepEqual(card(SYNC, { disk: { known: true, free_gb: null } }).warns, []);
});

test('켜지는 중은 그대로 단계를 말한다 · 5분 멈춤 → 알리기 · 장부 여는 중 30분 → 장부 다시 만들기', () => {
  const boot = { known: true, booting: true, phase: 'chainstate', say: '장부(코인 상태) 여는 중', elapsed_secs: 200, quiet_secs: 30, stalled: false };
  const c = N.startCard({ boot, msg: 'getblockchaininfo: Loading block index...', elapsedSecs: 200, seen: null, disk: null, nowMs: NOW });
  assert.equal(c.kind, 'boot');
  assert.equal(c.title, '노드가 시작하는 중입니다');
  assert.equal(c.lines[0], '노드가 켜지는 중 · 장부(코인 상태) 여는 중 (디스크가 느리면 몇 분 걸려요)');
  assert.equal(c.lines[1], '켜진 지 3분째 · 마지막 기록 30초 전');
  assert.doesNotMatch(c.guide, /30분~1시간/);
  assert.match(c.guide, /몇 시간에서 하루 넘게/);
  assert.equal(c.trouble, null);
  assert.equal(card({ ...boot, stalled: true, quiet_secs: 6 * 60 }).trouble, 'boot');
  assert.equal(card({ ...boot, stalled: true, quiet_secs: N.BOOT_HEAL_SECS }).trouble, 'heal');
  assert.equal(card({ ...boot, phase: 'block_index', stalled: true, quiet_secs: N.BOOT_HEAL_SECS }).trouble, 'boot');
  // 기록이 없어도 노드가 「준비 중(-28)」이라고 답했으면 켜지는 중이다 — 그 말에서 단계를 읽는다.
  const w = N.startCard({ boot: null, msg: 'getblockchaininfo: Rescanning...', elapsedSecs: 10, seen: null, disk: null, nowMs: NOW });
  assert.equal(w.kind, 'boot');
  assert.match(w.lines[0], /지갑 기록 다시 훑는 중/);
  assert.equal(N.startKind({ booting: false, syncing: true, progress: 0.3 }, 'x: Verifying blocks... (-28)'), 'boot');
});

test('바쁨: 기록도 받는 중도 아니면 켜져 있다고만 말한다 · 30분 넘게 조용하면 멈춘 것 같다', () => {
  const full = { known: true, booting: false, done: true, syncing: false, progress: 0.99999, height: 4_512_345, quiet_secs: 40 };
  const c = card(full);
  assert.equal(c.kind, 'busy');
  assert.equal(c.title, '노드가 바빠서 답이 늦어요');
  assert.deepEqual(c.lines, ['노드는 켜져 있어요. 하던 일을 마치면 잔액과 상태가 다시 나와요.', '마지막 기록 40초 전']);
  assert.equal(c.trouble, null);
  assert.equal(card({ ...full, quiet_secs: N.BUSY_QUIET_SECS - 1 }).trouble, null);
  assert.equal(card({ ...full, quiet_secs: N.BUSY_QUIET_SECS }).trouble, 'quiet');
  // 기록을 못 읽었으면(known 아님) 아는 척하지 않는다.
  const none = card({ known: false, booting: false });
  assert.equal(none.kind, 'busy');
  assert.equal(none.lines.length, 1);
  assert.equal(none.trouble, null);
  assert.equal(card(null).kind, 'busy');
  // 오류를 남기고 꺼진 기록이 있으면 그것이 먼저다.
  assert.equal(card({ ...full, exited: true, error_say: '디스크 공간이 모자라서 노드가 멈췄어요. 공간을 비운 뒤 다시 켜 주세요.' }).trouble, 'exited');
});

test('지갑 화면 한 줄: 받는 중이면 받는 중이라고 한다', () => {
  assert.equal(N.walletWaitText(SYNC, BUSY, null, NOW), '잔액은 장부를 다 받으면 나와요 · 지금: 장부 받는 중 37.2% · 블록 1,234,567');
  assert.equal(N.walletWaitText({ known: true, booting: true, say: '지갑 여는 중', elapsed_secs: 190 }, '', null, NOW), '지갑은 노드가 켜지면 열려요 · 지금: 지갑 여는 중 · 3분째');
  assert.equal(N.walletWaitText(null, BUSY, null, NOW), '노드가 바빠서 답이 늦어요. 잠시 뒤 다시 읽어요.');
});

test('문구: 금지어 없음 · 거짓 「30분~1시간」 없음 · 화면이 쓰는 한국어가 모두 사전에 있다(값 자리 수가 같다)', async () => {
  const { NODE_START_COPY } = await moduleAt('src/node-start-copy.ts');
  const ts = readFileSync('src/node-start.ts', 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const used = new Set([...ts.matchAll(/\b(?:t|tf)\(\s*"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]));
  for (const k of [...ts.matchAll(/return "([^"]*[가-힣][^"]*)";/g)].map(m => m[1])) used.add(k);
  assert.ok(used.size >= 30, String(used.size));
  const known = new Set([...Object.keys(NODE_START_COPY), '노드가 시작하는 중입니다', '블록 목록을 읽는 중', '{0}분']);
  assert.deepEqual([...used].filter(k => !known.has(k)), []);
  const vars = s => [...s.matchAll(/\{(\d+)\}/g)].map(m => m[1]).sort().join(',');
  for (const [k, v] of Object.entries(NODE_START_COPY)) {
    assert.equal(v.length, 3, k);
    for (const x of v) { assert.ok(x.trim(), k); assert.equal(vars(x), vars(k), k); assert.doesNotMatch(x, /[가-힣]/, k); }
    for (const b of BANNED) assert.ok(!k.includes(b), `${b}: ${k}`);
  }
  // 러스트가 말하는 단계 이름도 사전에 있다.
  const rs = readFileSync('src-tauri/src/node_boot.rs', 'utf8');
  const phases = [...rs.slice(rs.indexOf('fn phase_of'), rs.indexOf('fn is_error_line')).matchAll(/Some\(\("[a-z_]+", "([^"]+)"\)\)/g)].map(m => m[1]);
  assert.ok(phases.length >= 10);
  assert.deepEqual(phases.filter(p => !(p in NODE_START_COPY)), []);
  for (const f of ['src/main.ts', 'src/desktop-copy.ts', 'src/node-start-copy.ts']) assert.doesNotMatch(readFileSync(f, 'utf8'), /30분~1시간/, f);
  // 화면은 판단을 node-start.ts 에 맡긴다(두 벌로 두면 한쪽만 고쳐진다).
  const main = readFileSync('src/main.ts', 'utf8');
  assert.match(main, /startCard\(\{ boot, msg, elapsedSecs: elapsed, seen: nodeSeen, disk: await diskNow\(\), nowMs: Date\.now\(\) \}\)/);
  assert.doesNotMatch(main, /function warmPhase|function bootLine/);
});

test('12-23 다 받은 노드가 바빠서 답만 늦으면 「장부 여는 중」이 아니다', () => {
  const busy = '노드가 바빠서 바로 답하지 못했어요. 켜지는 중이거나 장부를 따라잡는 중일 수 있어요.';
  const done = { booting: false, exited: false, syncing: false, phase: 'ready', progress: 0.999985, quiet_secs: 40 };
  assert.equal(N.busyButSynced(done, busy), true);
  // 진짜로 여는 중·받는 중·꺼짐·기록이 오래됨·모름은 그대로 — 다 받았다고 말하지 않는다.
  assert.equal(N.busyButSynced({ ...done, booting: true }, busy), false);
  assert.equal(N.busyButSynced({ ...done, syncing: true, progress: 0.98 }, busy), false);
  assert.equal(N.busyButSynced({ ...done, exited: true }, busy), false);
  assert.equal(N.busyButSynced({ ...done, phase: 'stopping' }, busy), false);
  assert.equal(N.busyButSynced({ ...done, quiet_secs: 3600 }, busy), false);
  assert.equal(N.busyButSynced({ ...done, progress: null }, busy), false);
  assert.equal(N.busyButSynced(null, busy), false);
  assert.equal(N.busyButSynced(done, 'Loading block index... (-28)'), false);
  assert.equal(N.busyButSynced(done, 'connection refused'), false);
});
