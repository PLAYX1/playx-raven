import ENVELOPE from './fee-track-v2.signed.json';
import { verifyFeeTrackV2, type FeeTrackV2 } from './fee-track-v2';

/*
 * 대표가 서명한 이용료 일정(rv-fee-track v2) — 앱 안에 그대로 싣는다(12-14 페이블 판정).
 * fee-track-v2.signed.json 은 대표 서명 도구가 낸 봉투 파일을 **바이트 그대로** 복사한 공개 문서다(일정 + 서명, keyId 637b441883754c03).
 * 사이트(/fee/track.json)도 같은 파일을 싣는다. 앱은 이 일정을 바닥으로 쓴다:
 *   · 사이트에서 받은 일정은 서명 확인 + 되돌림 검사를 통과할 때만 이것을 대신한다.
 *   · 받지 못함·서명 틀림·되돌림 = 이 일정 그대로(0% 로 내려가지 않는다 — 판매자가 서명한 상품 문서와 어긋나는 결제를 만들지 않는다).
 * 운영 키(FEE_TRACK_KEYS)로 확인되지 않으면 null — 그때 앱은 예전처럼 「확인된 일정 없음」으로 동작하고 상품 올리기를 막는다.
 */

export type FeeTrackEnvelope = { track: unknown; signature: unknown };

/** 실린 봉투 원문(파싱한 값). 사이트 문서·시험 비교용. */
export const EMBEDDED_FEE_TRACK_ENVELOPE: Readonly<FeeTrackEnvelope> = Object.freeze({ track: ENVELOPE.track, signature: ENVELOPE.signature });

function load(): FeeTrackV2 | null {
  try { return verifyFeeTrackV2(ENVELOPE.track, ENVELOPE.signature); } catch { return null; }
}

/** 운영 키로 서명 확인된 실린 일정(core 표식이 붙은 얼린 객체). 확인 실패면 null. */
export const EMBEDDED_FEE_TRACK: FeeTrackV2 | null = load();
/** 실린 일정의 출시 공지 높이(첫 단계 announcedHeight). */
export const EMBEDDED_FEE_TRACK_LAUNCH_HEIGHT: number | null = EMBEDDED_FEE_TRACK ? EMBEDDED_FEE_TRACK.steps[0].announcedHeight : null;
