import { MAX_ORDER_QTY, MIN_FEE_OUTPUT_ATOMS } from '../creator/product-doc';

/*
 * 상품 문서 확장(x 칸) 숫자 — 한 곳. 결정문 §21·§25·§26·§28 (2026-10-13).
 * 🔶 아래 값은 전부 **대표 결정 전 잠정값**이다. 바꾸려면 이 파일만 고친다(다른 파일은 여기서 읽는다).
 */

/** 공유 수익 기본값 = 0%(제작자가 켤 때만, §28 7/7). */
export const SHARE_RATE_DEFAULT_PCT = 0;
/** 공유 수익 상한. 🔶 권고 30%(5/7). 50% 안(2/7)은 대표 결정. 함수 인자로 바꿀 수 있다. */
export const SHARE_RATE_MAX_PCT = 30;
/** 권장값 안내(화면 표시만, 저장·기본값 아님). */
export const SHARE_RATE_RECOMMENDED_PCT = 10;
/** 이 값을 넘으면 저장 전 금액 예시 확인 창(§28 Opus 20%, Fable 30%). 🔶 대표 결정. */
export const SHARE_RATE_CONFIRM_ABOVE_PCT = 20;
/**
 * 공유 몫 먼지 한도(atoms). 이 값 미만이면 공유 출력을 만들지 않고 제작자 몫에 합친다(「공유 몫 생략됨」).
 * = 수수료 면제선 MIN_FEE_OUTPUT_ATOMS(0.01 RVN, 시험망 실측 반영 대표 승인 10-14 — docs/testnet-measure).
 */
export const SHARE_DUST_ATOMS: bigint = MIN_FEE_OUTPUT_ATOMS;
/**
 * 자기 추천 정책. 'zero' = 공유자 주소가 구매자 주소와 같으면 몫 0(제작자에게 합침).
 * 'allow' = 그대로 지급하되 표시값 selfReferral 을 켠다(§28 「구매자가 자기 주소를 넣으면 할인과 같다」). (이름의 referral 은 공유자 = 구매자 표시일 뿐, 삭제된 추천 몫 R 과 무관.)
 * 공유자 = 제작자(payTo·판매자 주소)는 정책과 무관하게 제작자 출력 하나로 합친다(돈은 같다).
 * 🔶 기본 'zero'. 구매자가 다른 주소를 쓰면 막을 수 없으니 실효는 표시용 — 대표 결정.
 */
export type SelfReferralPolicy = 'zero' | 'allow';
export const SELF_REFERRAL_POLICY: SelfReferralPolicy = 'zero';
/** 한 번에 사는 수량 상한(공동구매 등). 값은 product-doc.ts 한 곳(주문 원문 qty 검사와 같은 수). */
export { MAX_ORDER_QTY };

/** 공유 수익을 켤 수 있는 상품 종류(디지털만, §28 첫날 범위). 수수료 종류 'digital' 로 가는 kind 와 같다. */
export const SHARE_ALLOWED_KINDS: readonly string[] = Object.freeze(['digital', 'music', 'book']);

/** 티켓 입장·수령 확인 챌린지 유효 시간(§25 「30초 안팎」). */
export const CHALLENGE_TTL_MS = 30_000;
/** 검표기 시계와 폰 시계 차이 허용(챌린지 발급 시각이 미래로 이만큼까지). */
export const CHALLENGE_CLOCK_SKEW_MS = 5_000;
/** 티켓 한 행사 최대 수량. */
export const MAX_TICKET_QUANTITY = 100_000;
/** 공동구매 최대 재고. */
export const MAX_GROUPBUY_STOCK = 1_000_000;

/* ── 화면 문구(한국어, §28 표시 합의). 금지 문구 없음. ── */
export const SHARE_TEXT_KO = Object.freeze({
  linkNotice: '공유자가 판매 대금의 일부를 받습니다',
  sharerAdLabel: '대가 받은 광고',
  creatorSelfNote: '구매자가 자기 주소를 넣으면 그만큼 할인과 같습니다',
  omitted: '공유 몫 생략됨',
  selfReferral: '공유자 주소가 구매자 주소와 같아 공유 몫을 제작자에게 합쳤습니다',
  refundNotice: '이미 나간 플랫폼 수수료와 공유 몫은 되돌려지지 않습니다. 환불은 판매자가 자기가 받은 몫에서 합니다',
});
