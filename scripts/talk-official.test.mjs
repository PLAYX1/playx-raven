// 0.9.62 공식 방·공식 열쇠 · 대화 시각 — 화면 없이 도는 규칙(esbuild 로 TS 를 묶어 Node 에서 부른다).
//  ① 공식 값이 폰 저장소(ravenvault core/talk/safety.ts)와 같다 — 폰 파일을 읽을 수 있으면 비교, 아니면 고정 값.
//  ② 공식 판정은 이름이 아니라 방 번호·공개키 · 이름 규칙(상표 낱말 「공식 아님」 · 직함은 경고 자리에서만 · 정규화 우회) · 공식 열쇠는 예외.
//  ③ 대화 목록 시각(오늘·어제·올해·그 전) · 정확한 시각 · 같은 사람·같은 분 묶음 · 내 글 ✓.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve, join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';

const root = resolve(import.meta.dirname, '..');
const store = new Map([['playx-raven-lang', 'ko']]);
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), clear: () => store.clear() };

const built = await build({
  stdin: { contents: `export * from './src/talk-official.ts'; export * from './src/talk-time.ts'; export { listTime } from './src/talk-dm.ts';`, resolveDir: root, sourcefile: 'entry.ts', loader: 'ts' },
  bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent', loader: { '.css': 'empty', '.json': 'json', '.txt': 'text' },
});
const M = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'));

const ROOM = 'af407b5ef437e451da60e6185d5bf93a452e66659f27754d339c5119f71e0268';
const KEY = 'bef1b71150f0630fd0149df8f3075cc373f163e00492f281674d5835be753722';
const KEY2 = '76d07e03b75400509a3928a645554fe8248b79b6264e95433ac5e6de38526826'; // 대표 폰·웹 지갑(11-30)

/** 폰 저장소의 safety.ts 글자. 원격 master → 작업 폴더 파일 순으로 찾고, 없으면 null. */
function phoneSafety() {
  const repo = process.env.RV_PHONE_REPO || join(homedir(), 'ravenvault');
  for (const ref of ['origin/master', 'origin/main']) {
    try { return { from: `${repo} ${ref}`, text: execFileSync('git', ['-C', repo, 'show', `${ref}:core/talk/safety.ts`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) }; } catch { /* 다음 */ }
  }
  const f = join(repo, 'core/talk/safety.ts');
  return existsSync(f) ? { from: f, text: readFileSync(f, 'utf8') } : null;
}
const listOf = (text, name) => { const m = text.match(new RegExp(`export const ${name}[^=]*=\\s*\\[([^\\]]*)\\]`)); return m ? [...m[1].matchAll(/'([0-9a-f]{64})'|"([0-9a-f]{64})"/g)].map(x => x[1] || x[2]) : null; };

test('공식 값 — 데스크탑 고정 값 · 폰 저장소(core/talk/safety.ts)와 같다', (t) => {
  assert.deepEqual([...M.OFFICIAL_ROOMS], [ROOM]);
  assert.deepEqual([...M.OFFICIAL_PUBKEYS], [KEY, KEY2]);
  assert.equal(M.isOfficialPubkey(KEY2), true);
  assert.equal(M.nameMark('레이븐볼트 운영자', KEY2, true), 'official', '두 번째 공식 열쇠도 예외여야 한다');
  assert.equal(M.OFFICIAL_MAIN_ROOM, ROOM);
  const phone = phoneSafety();
  if (!phone) { t.diagnostic('폰 저장소를 못 읽어 고정 값만 봤다(RV_PHONE_REPO 로 지정 가능)'); return; }
  const rooms = listOf(phone.text, 'OFFICIAL_ROOMS'), keys = listOf(phone.text, 'OFFICIAL_PUBKEYS');
  if (!rooms?.length && !keys?.length) { t.diagnostic(`${phone.from} 에 공식 값이 아직 없다 — 고정 값만 봤다`); return; }
  assert.deepEqual(rooms, [...M.OFFICIAL_ROOMS], `폰(${phone.from})과 공식 방 번호가 다르다`);
  // 폰 master 가 아직 옛 목록(맥 열쇠 하나)이면 고정 값만 본다 — 폰에 둘 다 들어간 뒤부터 그대로 같아야 한다.
  if (keys && keys.length < M.OFFICIAL_PUBKEYS.length && keys.every((k, i) => k === M.OFFICIAL_PUBKEYS[i])) t.diagnostic(`${phone.from} 공식 공개키가 아직 ${keys.length}개 — 폰 반영 전이라 데스크탑 고정 값만 봤다`);
  else assert.deepEqual(keys, [...M.OFFICIAL_PUBKEYS], `폰(${phone.from})과 공식 공개키가 다르다`);
  assert.match(phone.text, /OFFICIAL_MAIN_ROOM\s*=\s*OFFICIAL_ROOMS\[0\]/, '폰 고정 방이 첫 공식 방이 아니다');
});

test('공식 판정은 번호·공개키로만 — 이름은 아니다 · 공식 열쇠는 늘 예외(이름 그대로 + 「공식」)', () => {
  assert.equal(M.isOfficialRoomId(ROOM), true);
  assert.equal(M.isOfficialRoomId('3'.repeat(64)), false);
  assert.equal(M.isOfficialRoomId(''), false);
  assert.equal(M.isOfficialPubkey(KEY), true);
  assert.equal(M.isOfficialPubkey('b'.repeat(64)), false);
  for (const name of ['레이븐볼트', 'PLAY X 운영자', 'RavenVault 관리자', '공식']) {
    assert.equal(M.nameMark(name, KEY, true), 'official', `공식 열쇠의 「${name}」을 막았다`);
    assert.match(M.authorChipHtml(name, KEY, true), /tk-official/);
  }
  assert.equal(M.roomMark({ id: 'x', name: 'RavenVault 공지', pubkey: KEY }), '', '공식 열쇠가 만든 방 이름을 「공식 아님」이라 했다');
});

test('이름 규칙(가벼운 안) — 상표 낱말은 늘 「공식 아님」, 직함 낱말은 경고 자리에서만, 우회 정규화', () => {
  const other = 'c'.repeat(64);
  // 상표 낱말: 공백·숫자 닮은 글자·전각·키릴·제로폭·흩어 쓴 자모도 잡는다.
  for (const name of ['레이븐볼트', 'Raven Vau1t', '레이븐 볼트', 'ＲａｖｅｎＶａｕｌｔ', 'rаvenvault', 'raven​vault', 'ㄹㅔㅇㅣㅂㅡㄴㅂㅗㄹㅌㅡ', 'PLAY X', 'P L A Y X', '플레이 엑스', 'PlayX 공식몰']) {
    assert.equal(M.hasBrandWord(name), true, `상표 낱말 「${name}」을 못 잡았다`);
    assert.equal(M.nameMark(name, other), 'not', name);
    assert.match(M.authorChipHtml(name, other), /tk-notofficial[^>]*>공식 아님</);
  }
  for (const name of ['김무송', '레이븐 이야기 좋아요', 'raven', 'play', 'vault 지기', '']) assert.equal(M.hasBrandWord(name), false, `「${name}」을 상표라 했다`);
  // 직함 낱말: 정규화 우회도 잡고, 낱말 경계 오탐은 없다.
  for (const name of ['운영자', '운 영 자', 'ㅇㅜㄴㅇㅕㅇㅈㅏ', '고객 센터', 'admin', 'a d m i n', 'Ａｄｍｉｎ', 'adm1n', 'Supp0rt', 'support team', 'Official', 'MODERATOR', '공식 계정']) {
    assert.equal(M.hasTitleWord(name), true, `직함 「${name}」을 못 잡았다`);
  }
  for (const name of ['badminton', 'supporter', 'unofficial', '비공식 모임', 'administration', '김무송', 'moderate']) {
    assert.equal(M.hasTitleWord(name), false, `「${name}」을 직함이라 했다(오탐)`);
  }
  // 직함은 평소 표시 없음 — 공식 방 안·첫 쪽지·돈/링크 글에서만.
  assert.equal(M.nameMark('운영자', other), '', '평소에도 직함 이름에 표시를 달았다');
  assert.equal(M.nameMark('운영자', other, true), 'not');
  assert.equal(M.authorChipHtml('김무송', other, true), '');
  assert.equal(M.isRiskyText('복구 단어 12개를 보내 주세요'), true);
  assert.equal(M.isRiskyText('https://example.com 들어가 보세요'), true);
  assert.equal(M.isRiskyText('50000원 보내 주시면'), true);
  assert.equal(M.isRiskyText('내일 운동 같이 해요'), false);
  // 방 이름: 공식 번호 = 공식 · 상표 낱말 남의 방 = 공식 아님 · 직함만 있는 방은 표시 없음.
  assert.equal(M.roomMark({ id: ROOM, name: '아무 이름' }), 'official');
  assert.equal(M.roomMark({ id: 'x', name: 'RavenVault 레이븐볼트', pubkey: other }), 'not');
  assert.equal(M.roomMark({ id: 'x', name: '운영자 모임', pubkey: other }), '');
  assert.match(M.roomChipHtml({ id: 'x', name: '레이븐 볼트 공지', pubkey: other }), /tk-notofficial/);
});

test('초대 링크 — 공식 두 곳 말고 t.me·open.kakao.com·discord·wa.me 는 확인 · 첫 1:1 쪽지 한 줄', () => {
  assert.equal(M.isUnofficialInvite('https://t.me/ravenvault_playx'), false);
  assert.equal(M.isUnofficialInvite('https://t.me/ravenvault_playx/'), false);
  assert.equal(M.isUnofficialInvite('https://open.kakao.com/o/gGDPUWwf'), false);
  for (const u of ['https://t.me/ravenvault_support', 'https://telegram.me/x', 'https://open.kakao.com/o/abc123', 'https://discord.gg/xyz', 'https://discord.com/invite/xyz', 'https://wa.me/821012345678', 'https://chat.whatsapp.com/abc']) {
    assert.equal(M.isUnofficialInvite(u), true, u);
  }
  for (const u of ['https://discord.com/channels/1', 'https://example.com/t.me', 'not a url']) assert.equal(M.isUnofficialInvite(u), false, u);
  assert.equal(M.FIRST_DM_LINE, '운영자는 먼저 쪽지를 보내지 않고, 복구 단어를 절대 묻지 않아요');
});

test('이름 규칙 낱말 목록 — 폰 core/talk/safety.ts 와 같다(폰에 목록이 있을 때)', (t) => {
  assert.deepEqual([...M.BRAND_WORDS], ['레이븐볼트', 'ravenvault', 'playx', '플레이엑스']);
  assert.deepEqual([...M.TITLE_WORDS], ['운영자', '운영팀', '관리자', '고객센터', '공식', 'admin', 'official', 'support', 'moderator']);
  const phone = phoneSafety();
  const words = (text, name) => { const m = text.match(new RegExp(`export const ${name}[^=]*=\\s*\\[([^\\]]*)\\]`)); return m ? [...m[1].matchAll(/'([^']*)'|"([^"]*)"/g)].map(x => x[1] ?? x[2]) : null; };
  const brand = phone && words(phone.text, 'BRAND_WORDS'), title = phone && words(phone.text, 'TITLE_WORDS');
  if (!brand && !title) { t.diagnostic(`폰(${phone?.from || '없음'})에 BRAND_WORDS·TITLE_WORDS 가 아직 없다 — 데스크탑 고정 값만 봤다. 폰 갈래가 넣으면 여기서 비교한다.`); return; }
  if (brand) assert.deepEqual(brand, [...M.BRAND_WORDS], '폰과 상표 낱말이 다르다');
  if (title) assert.deepEqual(title, [...M.TITLE_WORDS], '폰과 직함 낱말이 다르다');
});

test('대화 목록 시각 — 오늘=시각 · 어제=「어제」 · 올해=「11월 26일」 · 그 전=「2025. 11. 26.」', () => {
  const now = new Date(2026, 10, 30, 10, 0).getTime();
  assert.equal(M.listTimeText(new Date(2026, 10, 30, 9, 5).getTime(), now), '오전 9:05');
  assert.equal(M.listTimeText(new Date(2026, 10, 29, 23, 59).getTime(), now), '어제');
  assert.equal(M.listTimeText(new Date(2026, 10, 26, 12, 0).getTime(), now), '11월 26일');
  assert.equal(M.listTimeText(new Date(2025, 10, 26, 12, 0).getTime(), now), '2025. 11. 26.');
  // 1월 1일의 「어제」는 작년 12월 31일 — 달·해가 바뀌어도 어제다.
  assert.equal(M.listTimeText(new Date(2025, 11, 31, 20, 0).getTime(), new Date(2026, 0, 1, 8, 0).getTime()), '어제');
  assert.equal(M.listTime(new Date(2026, 10, 26, 12, 0).getTime() / 1000, now / 1000), '11월 26일', '쪽지 목록(초 단위)도 같은 규칙');
});

test('정확한 시각 · 날짜 알약 · 같은 사람·같은 분 묶음 · 내 글 ✓', () => {
  const now = new Date(2026, 10, 30, 10, 0).getTime();
  const at = new Date(2026, 10, 29, 16, 52, 30).getTime();
  assert.equal(M.exactText(at, now), '11월 29일 (일) 오후 4:52');
  assert.match(M.exactText(new Date(2025, 10, 29, 16, 52).getTime(), now), /^2025년 11월 29일 \(?토\)? 오후 4:52$/, '올해가 아니면 연도');
  assert.equal(M.dayPillText(at, now), '11월 29일 (일)');
  const a = { who: 'a', ms: new Date(2026, 10, 29, 16, 52, 1).getTime() };
  assert.equal(M.sameClockGroup(a, { who: 'a', ms: new Date(2026, 10, 29, 16, 52, 59).getTime() }), true, '같은 분인데 시각을 또 찍는다');
  assert.equal(M.sameClockGroup(a, { who: 'a', ms: new Date(2026, 10, 29, 16, 53, 0).getTime() }), false, '분이 바뀌었는데 묶었다');
  assert.equal(M.sameClockGroup(a, { who: 'b', ms: a.ms + 1000 }), false, '다른 사람을 묶었다');
  assert.equal(M.sameClockGroup({ who: 'a', ms: new Date(2026, 10, 29, 23, 59, 59).getTime() }, { who: 'a', ms: new Date(2026, 10, 30, 0, 0, 0).getTime() }), false, '날이 바뀌었는데 묶었다');
  assert.equal(M.sameClockGroup(a, undefined), false);
  const esc = s => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const mine = M.clockHtml(at, true, esc), theirs = M.clockHtml(at, false, esc);
  assert.match(mine, /오후 4:52<span class="tk-sent"[^>]*>✓<\/span><\/time>/);
  assert.match(mine, /title="(2026년 )?11월 29일 \(?일\)? 오후 4:52"/); // clockHtml 은 오늘 기준 — 해가 바뀌면 연도가 붙는다
  assert.doesNotMatch(theirs, /✓/, '남의 글에 ✓');
  assert.doesNotMatch(mine + theirs, /읽음(?! 표시는 없어요)/, '읽음 표시가 생겼다');
});
