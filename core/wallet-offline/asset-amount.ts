const SCALE = 100_000_000n;
export const MAX_ASSET_UNITS = 21_000_000_000n * SCALE;

export function amountToAssetUnits(amount: number | string): bigint {
  // Validate typed decimal text before Number can erase a smallest-unit overflow.
  if (typeof amount === 'string') {
    if (!/^\d+(\.\d{1,8})?$/.test(amount)) throw new Error('자산 수량 형식이 맞지 않아요. 소수점 8자리 이내의 양수를 넣어 주세요.');
    const [whole, fraction = ''] = amount.split('.');
    const units = BigInt(whole) * SCALE + BigInt(fraction.padEnd(8, '0'));
    if (units <= 0n || units > MAX_ASSET_UNITS) throw new Error('자산 수량이 허용 범위를 벗어났어요. 0보다 크고 210억 이하인 수량을 넣어 주세요.');
    return units;
  }
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('자산 수량이 올바르지 않아요. 0보다 큰 수량을 넣어 주세요.');
  // number * 1e8은 안전 정수 경계 전후에서 1 단위 이상 바뀐다.
  // 호출자가 전달한 십진 표현을 bigint로 옮겨 직렬화·합산에 같은 값을 사용한다.
  const [mantissa, exponent = '0'] = String(amount).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const digits = BigInt(whole + fraction);
  const places = 8 + Number(exponent) - fraction.length;
  let units: bigint;
  if (places >= 0) {
    units = digits * 10n ** BigInt(places);
  } else {
    const divisor = 10n ** BigInt(-places);
    units = (digits + divisor / 2n) / divisor;
    // 0.1 + 0.2 같은 1 ULP 미만의 연산 잡음만 허용한다.
    // 고정 1e-9 허용치는 실제 9~10자리 수량을 조용히 반올림/소각했다.
    const rounded = Number(units) / Number(SCALE);
    const tolerance = Math.min(Number.EPSILON * Math.abs(amount), 1e-12);
    if (Math.abs(rounded - amount) > tolerance) throw new Error('자산 수량 형식이 맞지 않아요. 소수점 8자리 이내의 양수를 넣어 주세요.');
  }
  if (units <= 0n || units > MAX_ASSET_UNITS) throw new Error('자산 수량이 허용 범위를 벗어났어요. 0보다 크고 210억 이하인 수량을 넣어 주세요.');
  return units;
}

export function assetUnitsToAmountText(units: bigint): string {
  return `${units / SCALE}.${(units % SCALE).toString().padStart(8, '0')}`.replace(/\.?0+$/, '');
}

export function assetUnitsToAmount(units: bigint): number {
  if (units === 0n) return 0;
  const text = assetUnitsToAmountText(units);
  const amount = Number(text);
  // 기존 number 반환 API로 표현할 수 없는 거스름돈/선택 합계는
  // 근사값으로 내보내 자산 보존을 깨뜨리지 않고 명시적으로 거부한다.
  if (amountToAssetUnits(amount) !== units) throw new Error('이 수량은 앱에서 정확히 표현할 수 없어요. 수량을 나눠서 보내 주세요.');
  return amount;
}

export function supportsAssetPrecision(units: bigint, decimals: number): boolean {
  return Number.isInteger(decimals) && decimals >= 0 && decimals <= 8 && units % 10n ** BigInt(8 - decimals) === 0n;
}

export function maxSendableAssetAmount(coins: readonly { assetAmount: number }[]): number {
  const total = coins.reduce((sum, coin) => sum + amountToAssetUnits(coin.assetAmount), 0n);
  return assetUnitsToAmount(total);
}
