import { secp256k1 } from '@noble/curves/secp256k1';

/**
 * 판매자 창구 공개키(12-17 확정) — 「산 뒤 열쇠를 누구에게 받나」를 상품 문서의 판매자 서명 안에 묶는 칸. 데스크탑이 바이트 그대로 복사한다.
 *
 * 실리는 곳: 잠긴 파일 상품(music·book·digital) 문서(rv-product v1) 서명 본문 x.deliverDoor = 창구 공개키(x-only, 소문자 64 hex).
 *   x 는 확장형이라 옛 앱·/api/publish 는 이 칸을 모른 채 그대로 확인한다. rev 0 이면 상품 ID 에도 들어간다.
 * 창구 공개키는 판매자 컴퓨터의 가게 열쇠에서 나와 고정이다 → 창구가 지금 켜져 있는지와 상관없이 늘 넣는다(켜짐은 문서에 적지 않는다).
 * 수정본에서도 그대로 이어 적는다(doorOfDoc 로 앞 판에서 읽어 넣는다). 판마다 다르면 지금 판의 값이 맞다.
 * 🔴 사는 쪽: 값은 서명이 확인된 **지금 판** 문서에서만 읽는다. 없거나 모양이 틀리면 null = 자동으로 받을 길이 증명되지 않음 → 목록에 그리지 않고 결제도 막는다.
 * 🔴 알림 글·상태판·링크에 적힌 창구 공개키로 이 칸을 대신하지 않는다(판매자 서명으로 이 상품에 묶이지 않았다).
 * 순수 함수 — 네트워크·열쇠·송금 없음.
 */
export const DELIVER_DOOR_KEY = 'deliverDoor';
const KINDS: readonly string[] = ['music', 'book', 'digital'];

/** 창구 공개키 모양: 소문자 64 hex 이고 곡선 위 점의 x 좌표여야 한다(BIP-340 lift_x). */
export function isDeliverDoor(v: unknown): v is string {
  if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v)) return false;
  try { secp256k1.ProjectivePoint.fromHex('02' + v).assertValidity(); return true; } catch { return false; }
}

const own = (o: unknown, k: string): unknown => (o !== null && typeof o === 'object' && !Array.isArray(o) && Object.prototype.hasOwnProperty.call(o, k) ? (o as Record<string, unknown>)[k] : undefined);
/** 서명이 확인된 상품 문서 → 창구 공개키. 잠긴 파일 상품이 아니거나, 칸이 없거나, 모양이 틀리면 null(던지지 않는다). */
export function doorOfDoc(doc: unknown): string | null {
  const kind = own(doc, 'kind'), door = own(own(doc, 'x'), DELIVER_DOOR_KEY);
  return typeof kind === 'string' && KINDS.includes(kind) && isDeliverDoor(door) ? door : null;
}

/** 서명 전 상품 본문에 창구 공개키를 싣는다(상품 ID 가 정해지기 전에). 모르면(null·undefined) 본문 그대로. 모양이 틀리거나 잠긴 파일 상품이 아니면 거절. */
export function withDeliverDoor<T extends { kind: string; x?: Record<string, any> }>(body: T, door: string | null | undefined): T {
  if (door === null || door === undefined) return body;
  if (!KINDS.includes(body.kind) || !isDeliverDoor(door)) throw new Error('deliver-door');
  return { ...body, x: { ...(body.x ?? {}), [DELIVER_DOOR_KEY]: door } };
}
