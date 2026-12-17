/**
 * 이름표(kind 0)에 레이븐코인 받기 주소를 건다 — 「이 Nostr 열쇠의 주인이 이 주소의 열쇠도 가졌다」는 증명.
 *
 *   kind 0 content: { …, "rvn_address": "R…", "rvn_proof": "<base64 65바이트 복구형 서명>" }
 *   서명 문구(Ravencoin signmessage, "\x16Raven Signed Message:\n"):
 *     RAVENVAULT-NOSTR-ADDR-V1\nmainnet\n<주소>\n<그 kind 0 이벤트의 pubkey hex>
 *
 * 🔴 문구의 공개키는 content 가 아니라 **이벤트 pubkey** 로 만든다 — 남의 증명을 복사해 자기 이름표에 붙이면 문구가 달라 실패한다.
 * 🔴 이것은 「믿을 사람」 증명이 아니다. 화면 표시는 「주소 연결 서명 확인」까지만(11-06 GPT·그록 합의).
 * 메인넷 P2PKH(R…)만. 데스크탑은 같은 문구를 talk.rs 에서 같은 규칙으로 확인한다(시험 벡터 공유).
 */
import { recoverMessageAddress } from '../creator/manifest';
import type { NostrEvent } from './event';

export const RVN_LINK_PREFIX = 'RAVENVAULT-NOSTR-ADDR-V1';
const P2PKH = /^R[1-9A-HJ-NP-Za-km-z]{33}$/;

export function rvnLinkMessage(address: string, nostrPub: string): string {
  return `${RVN_LINK_PREFIX}\nmainnet\n${address}\n${nostrPub}`;
}

/** 이름표 이벤트에서 서명으로 확인된 받기 주소. 없거나 틀리면 ''. */
export function verifiedRvnAddress(e: Pick<NostrEvent, 'pubkey' | 'content'>): string {
  let body: Record<string, unknown>;
  try { const v = JSON.parse(e.content); if (!v || typeof v !== 'object' || Array.isArray(v)) return ''; body = v as Record<string, unknown>; } catch { return ''; }
  const address = body.rvn_address, proof = body.rvn_proof;
  if (typeof address !== 'string' || typeof proof !== 'string' || !P2PKH.test(address) || proof.length > 200 || !/^[a-f0-9]{64}$/.test(e.pubkey)) return '';
  return recoverMessageAddress(rvnLinkMessage(address, e.pubkey), proof) === address ? address : '';
}
