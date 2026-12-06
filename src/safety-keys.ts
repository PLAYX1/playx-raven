import type { SafetyKey } from "../core/signed-lists/safety-filter";

/*
 * 권장 안전 필터 키(좁은 권한) — 데스크탑 쪽 자리. (대표 위임 판정 2026-12-07)
 *
 * 값은 지갑 저장소 core/creator/operating-keys.ts 의 SAFETY_FILTER_KEYS 와 **같은 두 줄**이어야 한다([0] 쓰는 키 · [1] 오프라인 예비 키).
 * 왜 여기에 따로 두나: 데스크탑의 core/creator/operating-keys.ts 는 지갑에서 바이트 그대로 복사해 SHA 로 고정한 파일(vendor-sha256.json)이라
 * 이 저장소에서 손대지 않는다. 다음 지갑 동기화 때 그 파일이 SAFETY_FILTER_KEYS 를 싣고 오면 이 파일은 그것을 다시 내보내는 한 줄로 바꾼다.
 *
 * 이 키가 하는 일: core/signed-lists/safety-filter.ts 의 공개 숨김 목록(도메인 RAVENVAULT-SAFETY-FILTER-V1) 하나만 검증한다.
 *   범위 = 사기·피싱 · 악성 코드 · 명백한 불법물. 효과 = 이 화면에서 숨기기뿐(돈·수수료·글 데이터·계정에 힘이 없다). 사용자는 설정에서 끌 수 있다.
 *   묶음·수수료 일정·허용 목록(SIGNED_LISTS_PUBLIC_KEYS = OPERATING_LIST_KEYS)과는 다른 키, 다른 배열, 다른 도메인이다.
 *
 * TODO(대표): 아직 **비어 있다** → 출하 데스크탑은 안전 필터 목록을 받지도 믿지도 않는다(전부 보인다).
 *   대표가 자기 기기에서 키를 만들고(지갑 저장소 docs/OPERATING-KEY.md) 공개키 두 줄만 보내 주면 지갑과 같은 값을 여기에 넣는다. 지어낸 키를 넣지 않는다.
 *     { keyId: "<16자리 hex>", publicKey: "<43자리 base64url>" },   // active
 *     { keyId: "<16자리 hex>", publicKey: "<43자리 base64url>" },   // backup (오프라인 보관)
 * 🔴 공개키만. 비밀 키 파일·경로는 어떤 형태로도 넣지 않는다.
 */
export const SAFETY_FILTER_KEYS: readonly SafetyKey[] = Object.freeze([
  // TODO(대표): active · backup 공개키 두 줄
]);
