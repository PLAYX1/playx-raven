/**
 * 「보냈어요 + 송장」 — 판매자가 택배사와 송장 번호를 쪽지 카드로 보낸다(12-05 2차 시안). 서버 없음.
 *
 * 카드 태그(쪽지 안): ["rvused_ship", <택배사 코드>, <송장 번호>]
 * 「배송 조회」 = 그 택배사의 공개 조회 화면 주소(열쇠·계정 없이 누구나 여는 주소)만 만든다.
 * 앱 안에서 「지금 어디쯤」을 그리려면 택배사 조회 API(대부분 열쇠가 필요)나 회사 서버가 필요하다 — 열쇠 없는 무료 길이 없어 링크만 둔다.
 * 순수 함수 — 읽기·네트워크 없음.
 */

export const SHIP_TAG = 'rvused_ship';
export type CarrierCode = 'cj' | 'epost' | 'hanjin' | 'lotte' | 'logen' | 'dhl' | 'fedex' | 'ups' | 'ems';
export type Carrier = { code: CarrierCode; name: string; abroad: boolean; url: (n: string) => string };

/** 국내 다섯 곳 + 해외 넷. 이름은 회사가 쓰는 표기 그대로(번역하지 않는다). */
export const CARRIERS: readonly Carrier[] = [
  { code: 'cj', name: 'CJ대한통운', abroad: false, url: n => `https://trace.cjlogistics.com/next/tracking.html?wblNo=${n}` },
  { code: 'epost', name: '우체국택배', abroad: false, url: n => `https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?sid1=${n}` },
  { code: 'hanjin', name: '한진택배', abroad: false, url: n => `https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&schLang=KR&wblnumText2=${n}` },
  { code: 'lotte', name: '롯데택배', abroad: false, url: n => `https://www.lotteglogis.com/home/reservation/tracking/linkView?InvNo=${n}` },
  { code: 'logen', name: '로젠택배', abroad: false, url: n => `https://www.ilogen.com/web/personal/trace/${n}` },
  { code: 'dhl', name: 'DHL', abroad: true, url: n => `https://www.dhl.com/global-en/home/tracking/tracking-express.html?submit=1&tracking-id=${n}` },
  { code: 'fedex', name: 'FedEx', abroad: true, url: n => `https://www.fedex.com/fedextrack/?trknbr=${n}` },
  { code: 'ups', name: 'UPS', abroad: true, url: n => `https://www.ups.com/track?tracknum=${n}` },
  { code: 'ems', name: 'EMS', abroad: true, url: n => `https://service.epost.go.kr/trace.RetrieveEmsRigiTraceList.comm?POST_CODE=${n}` },
];
const BY_CODE = new Map(CARRIERS.map(c => [c.code, c] as const));
export const carrierOf = (code: string): Carrier | undefined => BY_CODE.get(code as CarrierCode);

/** 송장 번호 정리 — 공백·하이픈을 지우고 영문 대문자·숫자만 6~30자. 틀리면 null. */
export function cleanTracking(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const n = raw.replace(/[\s-]/g, '').toUpperCase();
  return /^[A-Z0-9]{6,30}$/.test(n) ? n : null;
}

export type ShipNote = { carrier: CarrierCode; number: string };
export function checkShip(value: unknown): ShipNote | null {
  const v = value as Partial<ShipNote> | null;
  if (!v || typeof v !== 'object' || typeof v.carrier !== 'string' || !carrierOf(v.carrier)) return null;
  const number = cleanTracking(v.number);
  return number ? { carrier: v.carrier as CarrierCode, number } : null;
}
export function shipTag(note: ShipNote): string[] {
  const c = checkShip(note);
  if (!c) throw new Error('택배사와 송장 번호를 확인해 주세요.');
  return [SHIP_TAG, c.carrier, c.number];
}
export function shipFromTags(tags: readonly string[][]): ShipNote | undefined {
  const rows = tags.filter(t => Array.isArray(t) && t[0] === SHIP_TAG);
  if (rows.length !== 1) return undefined;
  return checkShip({ carrier: rows[0][1], number: rows[0][2] }) ?? undefined;
}
/** 공개 조회 화면 주소. 번호는 정리한 것만 넣는다(주소에 다른 글자가 끼지 않게). */
export function trackingUrl(note: ShipNote): string | null {
  const c = checkShip(note);
  const carrier = c && carrierOf(c.carrier);
  return c && carrier ? carrier.url(encodeURIComponent(c.number)) : null;
}
/** 화면용 번호 띄어쓰기(4자리씩) — 읽기 쉽게만, 저장값은 그대로. */
export const spacedTracking = (n: string): string => n.replace(/(.{4})(?=.)/g, '$1 ');

// ── 「받고 나서 넘기기」 쪽지 카드(문서를 대화로 주고받는다 · 열쇠·돈은 각 기기에만) ──────────────────────
export const HOLD_DM_TAG = 'rvused_hold';
/**
 * 단계: ask(구매자 → 판매자: 함께 잠그자) · agree(판매자: 조건 + 판매자 입력) · fund(구매자: 구매자 서명한 잠금 문서)
 *   · locked(판매자: 두 서명 모아 보낸 잠금 거래 번호) · settle(어느 쪽이든: 한쪽 서명한 풀기 문서) · done(다른 쪽: 보낸 풀기 거래 번호) · no(그만두기)
 */
export const HOLD_STEPS = ['ask', 'agree', 'fund', 'locked', 'settle', 'done', 'no'] as const;
export type HoldStep = typeof HOLD_STEPS[number];
export type HoldNote = { step: HoldStep; data: string };
/** 문서 글자 상한(쪽지 하나 — 암호화 두 겹을 지나도 65,535 바이트 안). */
export const HOLD_DM_DATA_MAX = 40_000;
export function holdTag(note: HoldNote): string[] {
  if (!HOLD_STEPS.includes(note.step) || typeof note.data !== 'string' || note.data.length > HOLD_DM_DATA_MAX) throw new Error('잠금 문서를 확인해 주세요.');
  return [HOLD_DM_TAG, note.step, note.data];
}
export function holdFromTags(tags: readonly string[][]): HoldNote | undefined {
  const rows = tags.filter(t => Array.isArray(t) && t[0] === HOLD_DM_TAG);
  if (rows.length !== 1) return undefined;
  const [, step, data] = rows[0];
  if (!HOLD_STEPS.includes(step as HoldStep) || typeof data !== 'string' || data.length > HOLD_DM_DATA_MAX) return undefined;
  return { step: step as HoldStep, data };
}

// ── 사진 한 장(공용 Blossom 지문 · 글과 같은 길) ─────────────────────
export const PHOTO_TAG = 'rvused_photo';
export function photoTag(sha256: string): string[] {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('사진을 다시 골라 주세요.');
  return [PHOTO_TAG, sha256];
}
export function photoFromTags(tags: readonly string[][]): string | undefined {
  const rows = tags.filter(t => Array.isArray(t) && t[0] === PHOTO_TAG);
  return rows.length === 1 && typeof rows[0][1] === 'string' && /^[a-f0-9]{64}$/.test(rows[0][1]) ? rows[0][1] : undefined;
}
