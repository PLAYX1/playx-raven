// Raven Core wallet.h DEFAULT_TRANSACTION_MINFEE = 1_000_000 sats per kB.
// https://github.com/RavenProject/Ravencoin/blob/master/src/wallet/wallet.h
// Offline fallback, not a live congestion estimate. Quote before signing.
export const RVN_FALLBACK_SATS_PER_KB = 1_000_000;

/**
 * 서명된 P2PKH 거래 한 건의 크기 위쪽 한계(바이트). 레이븐코인은 비트코인과 같은 옛 거래 형식(세그윗 없음)이다.
 * - 고정: 버전 4 + 입력 수 CompactSize 최대 3 + 출력 수 CompactSize 최대 3 + locktime 4 = 14
 * - 입력 1개 = 이전 출력 36(txid 32 + vout 4) + 스크립트 길이 1 + 스크립트 108(서명 push 1+72+1 · 공개키 push 1+33) + sequence 4 = 149
 *   (흔히 말하는 148 은 서명이 71바이트일 때. 위쪽 한계로 149 를 쓴다)
 * - 출력 1개(P2PKH) = 금액 8 + 스크립트 길이 1 + 스크립트 25 = 34
 */
export const P2PKH_TX_OVERHEAD_BYTES = 14;
export const P2PKH_INPUT_BYTES = 149;
export const P2PKH_OUTPUT_BYTES = 34;

export function estimateP2pkhBytes(inputCount: number, outputCount = 2): number {
  if (!Number.isInteger(inputCount) || inputCount < 1 || !Number.isInteger(outputCount) || outputCount < 1 || outputCount > 1000) throw new Error('거래 크기를 확인할 수 없습니다.');
  return P2PKH_TX_OVERHEAD_BYTES + inputCount * P2PKH_INPUT_BYTES + outputCount * P2PKH_OUTPUT_BYTES;
}

export function estimateP2pkhFee(inputCount: number, outputCount = 2): number {
  if (!Number.isInteger(inputCount) || inputCount < 1 || inputCount > 1000 || !Number.isInteger(outputCount) || outputCount < 1 || outputCount > 1000) throw new Error('거래 크기를 확인할 수 없습니다.');
  // 4 version + up to 3 each CompactSize + 4 locktime; 149 includes DER signature upper bound.
  return Math.ceil(estimateP2pkhBytes(inputCount, outputCount) * RVN_FALLBACK_SATS_PER_KB / 1000);
}

/**
 * 노드가 「표준 거래」로 중계하는 최대 크기. 레이븐 코어 policy.h MAX_STANDARD_TX_WEIGHT = 400,000(무게) = 100,000바이트(세그윗 없는 거래).
 * https://github.com/RavenProject/Ravencoin/blob/master/src/policy/policy.h
 */
export const RVN_STANDARD_TX_MAX_BYTES = 100_000;
/** 이 지갑이 만드는 거래의 크기 상한. 표준 한도보다 20% 낮춰 서명 길이·노드 정책 차이에 여유를 둔다. */
export const RVN_WALLET_TX_MAX_BYTES = 80_000;

/** 크기 상한 안에 들어가는 최대 입력 수(출력 outputCount 개 기준). 출력 2개면 536개. */
export function maxP2pkhInputs(outputCount = 2, maxBytes = RVN_WALLET_TX_MAX_BYTES): number {
  return Math.floor((maxBytes - P2PKH_TX_OVERHEAD_BYTES - outputCount * P2PKH_OUTPUT_BYTES) / P2PKH_INPUT_BYTES);
}
