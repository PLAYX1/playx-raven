/*
 * 🔴 데스크탑 전용 — 지갑 core/talk/relay.ts 의 **타입 두 개만**(글자 그대로). 실제 릴레이 통신은 Rust(nostrpub.rs)가 한다.
 * auto-deliver-nostr.ts 가 이 두 타입을 import type 으로만 쓰므로 실행되는 코드는 없다(릴레이 부품 여덟 개를 따라 들이지 않으려고 둔 얇은 파일).
 */
export type TalkFilter = { ids?: string[]; kinds?: number[]; authors?: string[]; '#d'?: string[]; '#e'?: string[]; '#k'?: string[]; '#p'?: string[]; '#t'?: string[]; since?: number; until?: number; limit?: number; search?: string };
export type PublishResult = { relay: string; ok: boolean; message: string };
