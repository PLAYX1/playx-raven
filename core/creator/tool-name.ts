/**
 * 12-12 「함께한 도구」 이름 규칙 — 쓰는 쪽(rv-draft.json 읽기 · 상품 본문 x.credit 싣기)이 쓰고, 읽는 쪽은 나쁜 이름만 빼고 보인다(페이블 검토).
 *  · 허용 목록: NFKC 로 정규화한 뒤 글자·숫자·빈칸과 . + - _ # & ' ( ) / 만. 그 밖의 글자(가운뎃점·세로 막대·쌍점 비슷한 글자 전부)는 막는다.
 *  · 한글 아래아·채움 문자처럼 「글자」로 분류되지만 구분 글자·빈칸처럼 보이는 것도 막는다.
 *  · 제목과 같은 주장 단어(인증·공식·보증·검증 … core/store/claim-words) + 운영자·관리자·확인됨·레이븐볼트·official·verified·ravenvault·playx·admin(대소문자·띄어쓰기 무시)
 *  · 「라비」「ravi」는 낱말 단위로만(Gravity 는 된다).
 *  · 조절 글자·방향 바꿈·폭 없는 글자·줄바꿈(CONTROL_CHARS).
 */
import { claimKey, hasClaimWord } from '../store/claim-words';

/** 조절 글자(탭·줄바꿈은 따로 본다) · 폭 없는 글자 · 방향 바꿈 · BOM. 소스에 보이지 않는 글자를 박지 않는다(이스케이프만). */
export const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
const ALLOWED = /^[\p{L}\p{N} .+\-_#&'()/]+$/u;
const LOOKALIKE = /[\u318d\u119e\u3164\u115f\u1160\uffa0\u2800]/;
const IMPERSONATE = /운영자|관리자|확인됨|레이븐볼트|official|verified|ravenvault|playx|admin/;
const RAVI_WORD = /(^|[^\p{L}\p{N}])(라비|ravi)(?=$|[^\p{L}\p{N}])/iu;

/** 도구 이름으로 쓸 수 없으면 true(허용 목록 밖 글자·사칭·조절 글자·줄바꿈). */
export function badToolName(name: string): boolean {
  if (typeof name !== 'string' || CONTROL_CHARS.test(name) || /[\n\r\t]/.test(name)) return true;
  const n = name.normalize('NFKC');
  return !ALLOWED.test(n) || LOOKALIKE.test(n) || LOOKALIKE.test(name) || hasClaimWord(n) || IMPERSONATE.test(claimKey(n)) || RAVI_WORD.test(n);
}
