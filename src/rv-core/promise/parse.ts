/**
 * 대화 글에서 약속 찾기 — 이 기기 안에서만, 규칙으로만(AI·통신 없음). 한국어만 알아듣는다.
 * 날짜와 「하자·할게」가 함께 있을 때만 찾는다. 헷갈리면 찾지 않거나, 오전·오후를 사람에게 묻게 한다.
 */
import { cleanWhat, talksMoney, WHAT_MAX } from './chat';

export type Guess = Readonly<{ what: string; by: 'both' | 'me'; y: number; m: number; d: number; /** 없으면 「그날까지」 */ h?: number; min?: number; /** 오전·오후를 짐작했다 — 보내기 전에 고르게 한다 */ ask?: true }>;
const DAYS = '일월화수목금토';
const AM = '오전|아침|새벽', PM = '오후|점심|낮|저녁|밤';
const NUM: Record<string, number> = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 열한: 11, 열두: 12 };
const TIME = new RegExp(`(?:(${AM}|${PM})\\s*(?:에)?\\s*)?(?:(\\d{1,2})|(열한|열두|열|한|두|세|네|다섯|여섯|일곱|여덟|아홉))\\s*시(?!간)\\s*(?:(\\d{1,2})\\s*분|(반))?\\s*(?:쯤|정도)?\\s*(?:까지|에)?`);
const CLOCK = new RegExp(`(?:(${AM}|${PM})\\s*)?(?<!\\d)(\\d{1,2}):(\\d{2})(?!\\d)\\s*(?:까지|에)?`);
const DATE: [RegExp, (x: RegExpMatchArray, now: Date) => [number, number, number] | null][] = [
  [/(?:(\d{4})년\s*)?(\d{1,2})월\s*(\d{1,2})일(?:\s*[일월화수목금토]요일)?\s*(?:까지|에|날)?/, (x, n) => {
    const m = +x[2], d = +x[3];
    if (x[1]) return [+x[1], m, d];
    const past = m < n.getMonth() + 1 || (m === n.getMonth() + 1 && d < n.getDate());
    return [n.getFullYear() + (past ? 1 : 0), m, d];
  }],
  [/(오늘|내일|모레|글피)\s*(?:까지|에)?/, (x, n) => plus(n, { 오늘: 0, 내일: 1, 모레: 2, 글피: 3 }[x[1]]!)],
  [/(이번\s*주|다음\s*주|담\s*주)?\s*([일월화수목금토])요일(?:날)?\s*(?:까지|에)?/, (x, n) => {
    const today = n.getDay(), want = DAYS.indexOf(x[2]), monday = (k: number) => (k + 6) % 7;
    if (!x[1]) return plus(n, (want - today + 7) % 7);
    const diff = monday(want) - monday(today) + (/다음|담/.test(x[1]) ? 7 : 0);
    return diff < 0 ? null : plus(n, diff);
  }],
];
const plus = (n: Date, days: number): [number, number, number] => { const d = new Date(n.getFullYear(), n.getMonth(), n.getDate() + days); return [d.getFullYear(), d.getMonth() + 1, d.getDate()]; };
const real = (y: number, m: number, d: number): boolean => { const x = new Date(y, m - 1, d); return x.getFullYear() === y && x.getMonth() === m - 1 && x.getDate() === d; };
/** 끝말 → 카드에 적을 말. 함께 하는 것과 내가 해 주는 것을 가른다. */
const PLACE = '(?:^|에서|에|앞|뒤|옆|역|이따|그때|꼭|같이|한번|한 번|오늘|내일|모레|글피|요일|\\d일|시|분|반)';
const ENDS: [RegExp, string, 'both' | 'me'][] = [
  [/만(?:나(?:자고|자|아요|죠|요|면 돼요|면 돼|기로 해요|기로 해)?|날까요?|날래요?|납시다)$/, '만나요', 'both'], [/(?:봬요|뵈요|뵐게요|뵐까요|뵙겠습니다)$/, '만나요', 'both'],
  // 「도서관 앞에서 보자」는 만나는 것, 「영화 보자」는 보는 것. 「해보자·물어봐·시험 잘 봐」는 찾지 않는다.
  [new RegExp(`(?<=${PLACE}\\s*)(?:보자고|보자|봐요|봐|볼까요|볼까|볼래요|볼래|보죠)$`), '만나요', 'both'], [/(?<=\s)(?:보자|볼까요|볼까|볼래요|볼래)$/, '봐요', 'both'],
  [/(?:가자|갈까요?|갈래요?|갑시다)$/, '가요', 'both'], [/(?:먹자|먹을까요?|먹을래요?|먹읍시다)$/, '먹어요', 'both'], [/(?:하자|할까요?|할래요?|합시다)$/, '해요', 'both'],
  [/(?:놀자|놀까요?)$/, '놀아요', 'both'], [/(?:마시자|마실까요?)$/, '마셔요', 'both'], [/(?:달리자|달릴까요?)$/, '달려요', 'both'], [/(?:뛰자|뛸까요?)$/, '뛰어요', 'both'], [/(?:걷자|걸을까요?)$/, '걸어요', 'both'],
  [/줄게요?$/, '줘요', 'me'], [/드릴게요?$/, '드려요', 'me'], [/할게요?$/, '해요', 'me'], [/갈게요?$/, '가요', 'me'], [/올게요?$/, '와요', 'me'], [/보낼게요?$/, '보내요', 'me'],
  [/어때요?$/, '', 'both'],
];
/** 하나로 정해지지 않은 말·묻는 말·되풀이하는 말·안 한다는 말은 찾지 않는다. */
const UNSURE = /말고|아니고|아니면|다다음|마다|매주|매일(?!유업|경제)|매달|부터(?!미널)|(?:시|분|일)\s*전에|안으로|혹은|또는|뭐|뭘|무엇|무슨|어디|어느|(?<!몇)몇(?!몇)|언제|누구|누가(?!복음)|왜(?!관)|\d\s*\/\s*\d|\d\s*[-~]\s*\d|(?:안|못)\s*\S+$|말자$|취소|못\s/;
const TAIL = /(?:[\s,~^;:)(]|[ㄱ-ㅎㅏ-ㅣ]|\p{Extended_Pictographic}|[\u{1f3fb}-\u{1f3ff}\ufe0f\u200d])+$/u;

export function findPromise(text: string, now: Date): Guess | null {
  if (text.length > 200 || talksMoney(text) || /https?:|www\./i.test(text)) return null;
  // 문장마다 본다. 「좋아. 토요일 3시에 만나자」
  for (const part of text.split(/[\n.!?~]+/).map(s => cleanWhat(s.replace(TAIL, '')))) {
    const end = ENDS.find(([r]) => r.test(part));
    if (!end || UNSURE.test(part)) continue;
    let rest = part.replace(end[0], end[1]);
    let date: [number, number, number] | null = null, seen = false;
    for (const [r, f] of DATE) { const x = rest.match(r); if (x) { seen = true; date = f(x, now); rest = rest.replace(x[0], ' '); break; } }
    if (seen && (!date || !real(...date))) continue;
    const t = rest.match(CLOCK) ?? rest.match(TIME);
    if (!date && !t) continue;
    let h: number | undefined, min = 0, ask = false;
    if (t) {
      const colon = t[0].includes(':');
      h = colon ? +t[2] : t[2] ? +t[2] : NUM[t[3]]; min = colon ? +t[3] : t[5] ? 30 : +(t[4] ?? 0);
      if (h > 24 || min > 59) continue;
      if (t[1] && new RegExp(PM).test(t[1])) { if (h < 12 && !(t[1] === '밤' && h < 5)) h += 12; }
      else if (t[1]) { if (h === 12) h = 0; }
      else if (h >= 1 && h <= 6) h += 12; // 「3시에 만나자」는 낮이다(카드에 「오후」로 보이고 고칠 수 있다)
      else if (h >= 7 && h <= 11) ask = true; // 아침인지 저녁인지 모른다 — 사람이 고른다
      if (h === 24) h = 0;
      rest = rest.replace(t[0], ' ');
    }
    // 날짜나 시각이 또 있으면 어느 쪽인지 모른다.
    if (TIME.test(rest) || CLOCK.test(rest) || DATE.some(([r]) => r.test(rest))) continue;
    date ??= plus(now, 0);
    const at = new Date(date[0], date[1] - 1, date[2], h ?? 23, h === undefined ? 59 : min);
    if (at <= now) continue;
    let what = cleanWhat(rest.replace(/^(?:그럼|그러면|좋아|응|어|네|그래|우리|내가|제가)[,\s]+/, '').replace(/^(?:그럼|우리|내가|제가)\s+/, '').replace(/[,·]/g, ' '));
    // 「토요일 3시 어때?」는 만나자는 말. 「내일 하자」처럼 무엇인지 모르면 찾지 않는다.
    if (!end[1]) { if (what) continue; what = '만나요'; }
    if (!what || (what === end[1] && what !== '만나요' && !(h !== undefined && /^[가와]요$/.test(what))) || [...what].length > WHAT_MAX) continue;
    return { what, by: end[2], y: date[0], m: date[1], d: date[2], ...(h === undefined ? {} : { h, min }), ...(ask ? { ask: true as const } : {}) };
  }
  return null;
}
