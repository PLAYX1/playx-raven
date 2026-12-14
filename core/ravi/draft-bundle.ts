/**
 * 12-12 여러 곡 한꺼번에 올리기 — 곡 묶음 정보 파일 `rv-draft.json` v1 읽기(순수 함수 · 네트워크·시계 없음).
 *
 *   { "v": 1, "items": [ { "file": "곡파일이름.mp3", "title": "…", "description": "…", "price": 12.5, "aiMade": true, "tools": ["…"] } ] }
 *
 *  · file 만 꼭 있어야 한다(곡 파일 이름 · 폴더 없이). 나머지 칸은 없어도 된다 — 없으면 곡 꼬리표·파일 이름·라비 값으로 채운다.
 *  · 모르는 칸(맨 위든 곡 안이든)이 하나라도 있으면 파일 전체를 쓰지 않는다(거절). 판(v)이 1이 아니어도 거절.
 *  · 값이 틀린 칸은 그 칸만 버리고 고칠점 목록에 적는다(곡은 남긴다). file 이 없거나 겹치면 그 곡 줄만 버린다.
 *  · 화면에 쓰지 않는 말(SCREEN_BANNED_WORDS)이 든 제목·설명·도구 이름은 그 칸(도구는 그 이름)만 뺀다.
 * 🔴 이 파일은 아무것도 올리지 않는다. 올리기는 사람이 확인 카드의 「도장 찍고 올리기」를 누른 그 한 번뿐이다.
 */

import { badToolName, CONTROL_CHARS } from '../creator/tool-name';

export const DRAFT_FILE_NAME = 'rv-draft.json';
export const DRAFT_VERSION = 1;
/** 한 번에 올리는 곡 수 · 하루에 올리는 곡 수 · 따로 체크 없이 올라가는 값 범위(RVN). MCP get_draft_rules 도 이 값을 읽는다. */
export const SONG_BATCH_MAX = 20;
export const SONG_DAILY_MAX = 50;
export const SONG_BATCH_PRICE_RANGE = Object.freeze({ min: 1, max: 50 });
export const DRAFT_LIMITS = Object.freeze({
  fileBytes: 256 * 1024, items: 100, fileName: 200, title: 80, description: 300, tools: 8, toolName: 40, priceMax: 1_000_000, priceDecimals: 8,
});
export const DRAFT_TOP_KEYS = Object.freeze(['v', 'items']);
export const DRAFT_ITEM_KEYS = Object.freeze(['file', 'title', 'description', 'price', 'aiMade', 'tools']);
/** 화면에 쓰지 않는 말 — 정보 파일에서 온 글에 있으면 그 칸을 뺀다(대소문자·띄어쓰기 무시). */
export const SCREEN_BANNED_WORDS = Object.freeze([
  '스트리밍', 'streaming', 'suno', '수노', '당근', '에스크로', 'escrow', '안심결제', '안전거래', '보장', '보호', '환불보장', '보상', '수익', '이자', '벌기', '시세', '투자', '토렌트', 'torrent', '앱스토어', '아무파일', '뽑기', '한정이라오른다',
]);

export type DraftItem = { file: string; title?: string; description?: string; price?: number; aiMade?: boolean; tools?: string[] };
export type DraftRead = { ok: boolean; items: DraftItem[]; problems: string[] };

const squash = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s·・.,_-]+/g, '');
export const hasScreenBannedWord = (s: string): boolean => { const k = squash(s); return SCREEN_BANNED_WORDS.some(w => k.includes(squash(w))); };
const plainObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x) && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
const CONTROL = CONTROL_CHARS;
/** 앞뒤 빈칸을 다듬은 한 줄 글. 조절 글자가 있거나 길이를 넘으면 null. */
function line(v: unknown, max: number, allowBreak = false): string | null {
  if (typeof v !== 'string') return null;
  const s = v.normalize('NFC').trim();
  if (CONTROL.test(s) || (!allowBreak && /[\n\r\t]/.test(s))) return null;
  return [...s].length <= max ? s : null;
}
/** 경로를 뺀 파일 이름 — 짝 맞추기용(대소문자·NFC 무시). */
export const draftFileKey = (name: string): string => String(name ?? '').split(/[\\/]/).pop()!.normalize('NFC').trim().toLowerCase();
export const isDraftFileName = (name: string): boolean => draftFileKey(name) === DRAFT_FILE_NAME;

/** RVN 숫자 → 화면·상품 칸 글자(지수 표기 없이 · 소수 8자리까지 · 끝 0 없이). 틀리면 null. */
export function draftPriceText(price: unknown): string | null {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0 || price > DRAFT_LIMITS.priceMax) return null;
  const fixed = price.toFixed(DRAFT_LIMITS.priceDecimals);
  if (Math.abs(Number(fixed) - price) > 1e-12) return null;
  return fixed.replace(/\.?0+$/, '');
}

const P = {
  json: '정보 파일을 읽지 못했어요(JSON 모양이 아니에요).',
  big: '정보 파일은 256KB 까지예요.',
  version: '정보 파일 판(v)은 1이어야 해요.',
  unknownTop: '모르는 칸이 있어서 정보 파일을 쓰지 않았어요.',
  items: '곡 목록(items)이 없어요.',
  tooMany: '정보 파일의 곡은 100개까지예요.',
  shape: '곡 줄 모양이 틀려서 뺐어요.',
  file: '곡 파일 이름(file)을 적어 주세요.',
  dup: '같은 곡 파일이 두 번 적혀 있어서 뒤 줄을 뺐어요.',
  title: '제목은 1~80자 한 줄로 적어 주세요.',
  description: '설명은 300자까지예요.',
  price: '값은 0보다 큰 RVN 숫자로 적어 주세요(소수 8자리까지).',
  aiMade: 'aiMade 는 true 나 false 로 적어 주세요.',
  tools: '도구는 8개까지, 이름은 1~40자로 적어 주세요.',
  banned: '화면에 쓰지 않는 말이 있어서 그 칸을 뺐어요.',
  toolName: '도구 이름에 공식·인증·운영자 같은 말이나 구분 글자(· • | :)는 쓸 수 없어서 뺐어요.',
} as const;
export const DRAFT_PROBLEM_TEXT = P;

/**
 * rv-draft.json 바이트(또는 글) → 곡 정보 목록 + 고칠점(「rv-draft.json #3: 까닭」 · 「파일이름: 까닭」 모양 — 화면이 까닭만 번역한다).
 * ok = false 면 파일 전체를 쓰지 않는다(items 는 빈 목록).
 */
export function readDraftBundle(input: Uint8Array | string): DraftRead {
  const reject = (why: string): DraftRead => ({ ok: false, items: [], problems: [`${DRAFT_FILE_NAME}: ${why}`] });
  let text: string;
  if (typeof input === 'string') text = input;
  else {
    if (input.length > DRAFT_LIMITS.fileBytes) return reject(P.big);
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(input); } catch { return reject(P.json); }
  }
  if (text.length > DRAFT_LIMITS.fileBytes) return reject(P.big);
  let raw: unknown;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return reject(P.json); }
  if (!plainObject(raw)) return reject(P.json);
  if (Object.keys(raw).some(k => !DRAFT_TOP_KEYS.includes(k))) return reject(P.unknownTop);
  if (raw.v !== DRAFT_VERSION) return reject(P.version);
  if (!Array.isArray(raw.items)) return reject(P.items);
  if (raw.items.length > DRAFT_LIMITS.items) return reject(P.tooMany);
  // 곡 줄 안의 모르는 칸도 파일 전체 거절(오타 칸이 조용히 버려지지 않게).
  if (raw.items.some(it => plainObject(it) && Object.keys(it).some(k => !DRAFT_ITEM_KEYS.includes(k)))) return reject(P.unknownTop);

  const items: DraftItem[] = [], problems: string[] = [], seen = new Set<string>();
  raw.items.forEach((it, i) => {
    const at = `${DRAFT_FILE_NAME} #${i + 1}`;
    if (!plainObject(it)) { problems.push(`${at}: ${P.shape}`); return; }
    const file = line(it.file, DRAFT_LIMITS.fileName);
    if (!file || /[\\/]/.test(file)) { problems.push(`${at}: ${P.file}`); return; }
    const key = draftFileKey(file);
    if (seen.has(key)) { problems.push(`${file}: ${P.dup}`); return; }
    seen.add(key);
    const out: DraftItem = { file };
    if ('title' in it) {
      const t = line(it.title, DRAFT_LIMITS.title);
      if (!t) problems.push(`${file}: ${P.title}`); else if (hasScreenBannedWord(t)) problems.push(`${file}: ${P.banned}`); else out.title = t;
    }
    if ('description' in it) {
      const d = line(it.description, DRAFT_LIMITS.description, true);
      if (d === null) problems.push(`${file}: ${P.description}`); else if (hasScreenBannedWord(d)) problems.push(`${file}: ${P.banned}`); else if (d) out.description = d;
    }
    if ('price' in it) { if (draftPriceText(it.price) === null) problems.push(`${file}: ${P.price}`); else out.price = it.price as number; }
    if ('aiMade' in it) { if (typeof it.aiMade !== 'boolean') problems.push(`${file}: ${P.aiMade}`); else out.aiMade = it.aiMade; }
    if ('tools' in it) {
      const list = Array.isArray(it.tools) && it.tools.length <= DRAFT_LIMITS.tools ? it.tools.map(x => line(x, DRAFT_LIMITS.toolName)) : null;
      if (!list || list.some(x => !x)) problems.push(`${file}: ${P.tools}`);
      else {
        const all = [...new Set(list as string[])];
        const kept = all.filter(x => !hasScreenBannedWord(x) && !badToolName(x));
        if (all.some(x => hasScreenBannedWord(x))) problems.push(`${file}: ${P.banned}`);
        if (all.some(x => !hasScreenBannedWord(x) && badToolName(x))) problems.push(`${file}: ${P.toolName}`);
        out.tools = kept;
      }
    }
    items.push(out);
  });
  return { ok: true, items, problems };
}

/** 곡 파일 이름에 맞는 정보 줄(없으면 null). */
export function draftFor(items: readonly DraftItem[], fileName: string): DraftItem | null {
  const key = draftFileKey(fileName);
  return items.find(x => draftFileKey(x.file) === key) ?? null;
}

/** 값이 따로 체크 없이 올라가는 범위(1~50 RVN) 밖인가. 숫자로 못 읽으면 밖으로 본다. */
export function priceNeedsCheck(priceText: string): boolean {
  const n = Number(String(priceText ?? '').trim());
  return !Number.isFinite(n) || n < SONG_BATCH_PRICE_RANGE.min || n > SONG_BATCH_PRICE_RANGE.max;
}

/** 하루 올린 곡 수 기록(기기 저장 글 「YYYY-MM-DD:n」) — 오늘 것이 아니면 0. */
export function songDailyCount(raw: string | null | undefined, day: string): number {
  const m = /^(\d{4}-\d{2}-\d{2}):(\d{1,4})$/.exec(String(raw ?? '').trim());
  return m && m[1] === day ? Number(m[2]) : 0;
}
export const songDailyLeft = (raw: string | null | undefined, day: string): number => Math.max(0, SONG_DAILY_MAX - songDailyCount(raw, day));
export const songDailyAdd = (raw: string | null | undefined, day: string, n: number): string => `${day}:${Math.min(9999, songDailyCount(raw, day) + Math.max(0, Math.floor(n)))}`;
export const SONG_DAILY_FULL = '오늘은 50곡까지 올렸어요. 내일 이어서 올려 주세요.';
