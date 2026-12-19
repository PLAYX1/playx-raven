/**
 * 날씨와 특별한 날(12-16 대표 「크리스마스나 이벤트 날에는 날씨와 관련된 화면」 · 페이블 이식 판정).
 * - 날짜(new Date())로만 고른다. 위치·날씨 서버·네트워크를 보지 않는다 → 진짜 날씨처럼 「눈이 와요」라고 말하지 않는다.
 * - 저장하는 것은 고른 값 하나(끔 · 저절로 · 장면 이름)뿐이다.
 * - 폰·웹 지갑(ravenvault phone/ui/season)과 같은 파일이다 — 고칠 때 둘 다 고친다.
 * - 장면은 이야기 목록 머리와 라비 대화 첫 화면에만 그린다(scripts/starlight.test.mjs 가 쓰는 곳을 고정한다) — 돈·서명·잠금·대화방 안에는 없다.
 */
import type { WearId } from './wear';
export type SceneId = 'clear' | 'snow' | 'rain' | 'blossom' | 'christmas' | 'newyear' | 'fullmoon';
export type SeasonChoice = 'auto' | 'off' | SceneId;
export type Fall = 'snow' | 'rain' | 'petal' | 'spark' | null;
export interface Scene { name: string; hello: string; sub: string; wear: readonly WearId[]; fall: Fall; tint: string; lights?: boolean; moon?: boolean }
export const SCENES: Readonly<Record<SceneId, Scene>> = {
  clear: { name: '맑은 하늘', hello: '', sub: '', wear: [], fall: null, tint: 'transparent' },
  snow: { name: '눈', hello: '포근한 겨울이에요', sub: '따뜻하게 입고 나가요', wear: ['scarf'], fall: 'snow', tint: 'rgba(143,180,255,0.18)' },
  rain: { name: '비', hello: '빗소리가 좋아요', sub: '노래 한 곡 들어 볼까요?', wear: ['rain'], fall: 'rain', tint: 'rgba(39,64,107,0.4)' },
  blossom: { name: '봄꽃', hello: '봄이 왔어요', sub: '잠깐 걸어 볼까요?', wear: ['flower'], fall: 'petal', tint: 'rgba(255,182,210,0.16)' },
  christmas: { name: '크리스마스', hello: '메리 크리스마스', sub: '고마운 사람에게 한마디 보내요', wear: ['santa', 'scarf'], fall: 'snow', tint: 'rgba(36,48,90,0.3)', lights: true },
  newyear: { name: '새해', hello: '새해 복 많이 받으세요', sub: '올해도 잘 부탁해요', wear: ['party'], fall: 'spark', tint: 'rgba(26,22,64,0.4)' },
  fullmoon: { name: '추석 보름달', hello: '풍성한 추석 보내세요', sub: '소원 하나 빌어 봐요', wear: [], fall: null, tint: 'rgba(36,26,82,0.34)', moon: true },
};
export const SCENE_IDS = Object.keys(SCENES) as SceneId[];
export const SEASON_KEY = 'ravenvault.season.v1';
export const parseSeason = (raw: string | null): SeasonChoice => raw === 'off' || (raw !== null && Object.prototype.hasOwnProperty.call(SCENES, raw)) ? raw as SeasonChoice : 'auto';

/** 추석(음력 8월 15일)의 양력 날짜 — 하루 앞뒤까지 보름달. 표가 끝난 해는 그리지 않는다. */
const CHUSEOK: Readonly<Record<number, readonly [month: number, day: number]>> = { 2026: [9, 25], 2027: [9, 15], 2028: [10, 3], 2029: [9, 22], 2030: [9, 12] };
/** 남반구 시간대 — 12월이 여름이라 겨울·봄 장면을 저절로 고르지 않는다(위치가 아니라 기기 시계 설정 이름만 본다). */
const SOUTH = /^(?:Australia\/(?!Darwin)|Antarctica\/|Pacific\/(?:Auckland|Chatham)|Africa\/(?:Johannesburg|Maputo|Harare|Windhoek|Gaborone|Maseru|Mbabane)|America\/(?:Argentina|Buenos_Aires|Santiago|Montevideo|Asuncion|Sao_Paulo|Punta_Arenas)|Indian\/(?:Mauritius|Reunion|Antananarivo))/;
const deviceZone = (): string => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone ?? ''; } catch { return ''; } };

export function sceneOfDate(now: Date, language: string, zone: string = deviceZone()): SceneId {
  const m = now.getMonth() + 1, d = now.getDate();
  if (m === 12 && (d === 24 || d === 25)) return 'christmas';
  if (m === 1 && d === 1) return 'newyear';
  const moon = language === 'ko' ? CHUSEOK[now.getFullYear()] : undefined;
  if (moon) { const gap = Math.round((new Date(now.getFullYear(), m - 1, d).getTime() - new Date(now.getFullYear(), moon[0] - 1, moon[1]).getTime()) / 86_400_000); if (Math.abs(gap) <= 1) return 'fullmoon'; }
  if (SOUTH.test(zone)) return 'clear';
  if (m === 12 || m <= 2) return 'snow';
  return m === 4 ? 'blossom' : 'clear';
}
export const sceneFor = (choice: SeasonChoice, now: Date, language: string, zone?: string): SceneId => choice === 'off' ? 'clear' : choice === 'auto' ? sceneOfDate(now, language, zone) : choice;

/** 맑은 하늘일 때의 인사 — 시각으로만. */
export function helloOfHour(hour: number): string {
  return hour >= 5 && hour < 11 ? '좋은 아침이에요' : hour >= 11 && hour < 17 ? '좋은 오후예요' : hour >= 17 && hour < 21 ? '편안한 저녁이에요' : '고요한 밤이에요';
}
