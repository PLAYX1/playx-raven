/**
 * 12-06 상품 문서 확장 칸 두 개(페이블 판정 「지금 자리만 잡아 둔다」) — 서명 본문 x 안(product-doc 는 x 를 그대로 서명·확인한다 ·
 * product-ext 「그 밖의 x 칸은 건드리지 않는다(확장형)」 → 옛 지갑·데스크탑도 그대로 읽는다). product-doc.ts 는 고치지 않는다(데스크탑과 같은 파일).
 *
 *  x.translations : { [언어]: { title, description } } — 선택. 비어 있으면 칸을 넣지 않는다.
 *  x.songSource   : { sha256, size } — 잠그기 전 곡 파일(평문)의 지문·크기. 뒤에 내림 요청·차단 목록과 맞춰 볼 때 쓴다(곡 자체는 드러나지 않는다).
 *  x.credit       : { aiMade, tools } — 12-12 만든 이 표시(선택). aiMade = AI 로 만든 곡인가 · tools = 함께한 도구 이름(8개 · 40자까지).
 *                   상품 보기 화면이 「AI로 만듦 · 함께한 도구: …」 한 줄로 보여 준다. 서명 본문 안이라 판매자가 서명한다.
 */
import { plain, sha256Hex, type Loose } from './bytes';
import { hasScreenBannedWord } from '../ravi/draft-bundle';
import { badToolName, CONTROL_CHARS } from './tool-name';

export const TRANSLATION_LANGS = ['ko', 'en', 'ja', 'zh', 'de', 'es', 'fr', 'it', 'pt-BR', 'ru'] as const;
export type ProductTranslations = Partial<Record<typeof TRANSLATION_LANGS[number], { title: string; description: string }>>;
const text = (s: unknown, max: number) => typeof s === 'string' && s === s.trim() && [...s].length <= max && !/[\u0000-\u0009\u000b-\u001f\u007f]/.test(s);
/** 12-12 크레딧 칸 글자: text() + 방향 바꿈·폭 없는 글자(CONTROL_CHARS — 직접 서명한 문서도 거른다). */
const creditText = (v: unknown, max: number) => text(v, max) && !CONTROL_CHARS.test(v as string);

export function translationsProblem(x: unknown): string | null {
  if (!plain(x)) return 'shape';
  const keys = Object.keys(x);
  if (!keys.length || keys.length > TRANSLATION_LANGS.length) return 'keys';
  for (const k of keys) {
    if (!(TRANSLATION_LANGS as readonly string[]).includes(k)) return 'lang';
    const v = (x as Record<string, Loose>)[k];
    if (!plain(v) || Object.keys(v).sort().join() !== 'description,title' || !text(v.title, 80) || !(v.title as string).length || !text(v.description, 300)) return `entry-${k}`;
  }
  return null;
}
export type SongSource = { sha256: string; size: number };
export const songSourceOf = (bytes: Uint8Array): SongSource => ({ sha256: sha256Hex(bytes), size: bytes.length });
export function songSourceProblem(x: unknown): string | null {
  if (!plain(x) || Object.keys(x).sort().join() !== 'sha256,size') return 'shape';
  const v = x as Record<string, Loose>;
  return typeof v.sha256 === 'string' && /^[a-f0-9]{64}$/.test(v.sha256) && Number.isSafeInteger(v.size) && (v.size as number) > 0 ? null : 'value';
}
export type SongCredit = { aiMade: boolean; tools: string[] };
export const CREDIT_LIMITS = Object.freeze({ tools: 8, toolName: 40 });
/** 읽는 쪽 모양 검사 — 모양·개수·길이·조절 글자만 엄격히. 도구 이름의 낱말 규칙은 보지 않는다(나쁜 이름은 creditOf 가 그 이름만 뺀다). */
export function creditShapeProblem(x: unknown): string | null {
  if (!plain(x) || Object.keys(x).sort().join() !== 'aiMade,tools') return 'shape';
  const v = x as Record<string, Loose>;
  if (typeof v.aiMade !== 'boolean') return 'aiMade';
  if (!Array.isArray(v.tools) || v.tools.length > CREDIT_LIMITS.tools || new Set(v.tools).size !== v.tools.length) return 'tools';
  return v.tools.every((t: unknown) => creditText(t, CREDIT_LIMITS.toolName) && (t as string).length > 0 && !/[\n\t]/.test(t as string)) ? null : 'tools';
}
/** 쓰는 쪽(withProductExt) 검사 — 모양 + 도구 이름 규칙(core/creator/tool-name)까지 엄격히. 하나라도 걸리면 싣지 않는다. */
export function creditProblem(x: unknown): string | null {
  return creditShapeProblem(x) ?? ((x as { tools: string[] }).tools.some(t => badToolName(t)) ? 'tools' : null);
}
/**
 * 상품 본문 x 에서 만든 이 표시를 읽는다. 모양이 틀리면 null. 사칭·허용 밖 도구 이름은 그 이름만 빼고 aiMade 는 남긴다
 * (앱을 거치지 않고 직접 서명한 문서에 나쁜 이름 하나가 있어도 「AI로 만듦」이 통째로 사라지지 않게 — 12-12 페이블).
 */
export function creditOf(x: unknown): SongCredit | null {
  const c = plain(x) ? (x as Record<string, Loose>).credit : undefined;
  return c !== undefined && creditShapeProblem(c) === null ? { aiMade: c.aiMade, tools: (c.tools as string[]).filter(t => !badToolName(t)) } : null;
}
/**
 * 상품 보기의 크레딧 한 줄 — 「AI로 만듦 · 함께한 도구: {도구}」(문장 열쇠 + 값).
 * 12-12 페이블: 「고르고 빚은 이」 칸은 판매자 이름 칸이 생길 때까지 뺀다(받는 주소 줄임이 「받는 사람」 줄과 겹친다).
 * 화면에 쓰지 않는 말·사칭 도구 이름은 빼고 보인다. AI 로 만들지 않았고 도구도 없으면 null.
 */
export function songCreditLine(credit: SongCredit | null | undefined): { key: string; args: string[] } | null {
  if (!credit) return null;
  const tools = credit.tools.filter(t => !hasScreenBannedWord(t) && !badToolName(t)).join(', ');
  if (credit.aiMade) return tools ? { key: 'AI로 만듦 · 함께한 도구: {0}', args: [tools] } : { key: 'AI로 만듦', args: [] };
  return tools ? { key: '함께한 도구: {0}', args: [tools] } : null;
}
/** 본문 x 에 칸 하나를 더한다(없으면 그대로). 다른 x 칸은 건드리지 않는다. */
export function withProductExt<T extends { x?: Record<string, Loose> }>(body: T, key: 'translations' | 'songSource' | 'credit', value: unknown): T {
  if (value === undefined || value === null) return body;
  const p = key === 'translations' ? translationsProblem(value) : key === 'credit' ? creditProblem(value) : songSourceProblem(value);
  if (p) throw new Error(`product-ext ${key}: ${p}`);
  return { ...body, x: { ...(body.x ?? {}), [key]: value as Loose } };
}
