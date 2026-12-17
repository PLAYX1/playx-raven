import { companionUrl } from './companion';
import { isValidRvnAddressStrict } from '../wallet-offline/base58check';
import { validatePublicCoins, type PublicCoin } from '../wallet-offline/assets';
import { assertInputsAvailable } from '../wallet-offline/tx-builder';
export type VerifiedRvnSnapshot = { address: string; origin: string; takenAt: number; coins: PublicCoin[] };
export const MAX_VERIFIED_AGE = 24 * 60 * 60 * 1000;
export const VERIFIED_CONNECTION_REQUIRED = '송금 입력의 원본 거래를 확인해야 합니다. RavenVault Desktop 또는 Companion에 연결하고 다시 시도해 주세요.';
/**
 * 「조회한 전체 조각 목록」 검증 상한 — 거래 한 건의 입력 상한과 다르다.
 * - 거래 한 건의 입력 수는 크기 상한이 정한다: 보내기 536개(fee.ts maxP2pkhInputs, coin-select assertTxSize),
 *   조각 합치기 400개(consolidate.ts). 서명 진입점(txSigner.signVerifiedRvnTransaction)이 따로 다시 막는다.
 * - 전체 목록은 그보다 훨씬 커야 한다. 목록 상한이 거래 상한보다 작으면, 조각이 많은 지갑(또는 누군가 공개된 받기 주소로
 *   546 sats 먼지를 수백 개 뿌린 지갑)은 검증 단계에서 통째로 거절돼 보내기도 합치기 안내도 못 받는다.
 * - 2000 = 연결 서버 응답(companion.ts)·폰에 보관한 잔액 기록(phone/screens/gateway.ts) 상한과 같은 값.
 *   이보다 많으면 서버가 먼저 거절하므로 여기서 더 키워도 소용이 없다.
 */
export const MAX_VERIFIED_COINS = 2000;
/**
 * 서로 다른 원본 거래 바이트(16진 글자)의 합 상한. 같은 원본 거래에서 나온 조각은 한 번만 센다 —
 * 한 거래로 뿌린 먼지 수백 개가 같은 원본을 수백 번 실어 와도 실제로 해석·보관하는 양은 한 벌이다.
 * 원본 하나는 transactionId 가 200,000자(표준 거래 100KB)로 따로 막는다. 16,000,000자 = 8MB.
 */
export const MAX_VERIFIED_PARENT_HEX = 16_000_000;
export function verifyRvnInputs(coins: PublicCoin[], address: string): PublicCoin[] {
  if (!isValidRvnAddressStrict(address) || !Array.isArray(coins) || coins.length > MAX_VERIFIED_COINS) throw new Error(VERIFIED_CONNECTION_REQUIRED);
  let parentHex = 0;
  for (const raw of new Set(coins.map(coin => coin?.rawTransaction))) {
    if (typeof raw !== 'string') throw new Error(VERIFIED_CONNECTION_REQUIRED);
    parentHex += raw.length;
  }
  if (parentHex > MAX_VERIFIED_PARENT_HEX) throw new Error(VERIFIED_CONNECTION_REQUIRED);
  assertInputsAvailable(coins);
  const checked = validatePublicCoins(coins).map(coin => {
    if (coin.assetName !== undefined || coin.address !== address) throw new Error(VERIFIED_CONNECTION_REQUIRED);
    return coin;
  });
  if (!Number.isSafeInteger(checked.reduce((sum,coin)=>sum+coin.satoshis,0))) throw new Error(VERIFIED_CONNECTION_REQUIRED);
  return checked;
}
export function verifiedRvnSnapshot(raw: unknown, address: string, origin: string, now = Date.now()): VerifiedRvnSnapshot {
  const value = raw as VerifiedRvnSnapshot;
  if (!value || value.address !== address || value.origin !== companionUrl(origin) || !Number.isSafeInteger(value.takenAt) || value.takenAt > now || now - value.takenAt > MAX_VERIFIED_AGE) throw new Error(VERIFIED_CONNECTION_REQUIRED);
  return { address, origin: value.origin, takenAt: value.takenAt, coins: verifyRvnInputs(value.coins, address) };
}
