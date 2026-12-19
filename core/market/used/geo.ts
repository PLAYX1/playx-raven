/**
 * 동네 칸 — geohash. 판매글에는 앞 5자리(가로·세로 약 4.9km 칸)만 싣는다.
 * 정확한 좌표는 이 파일 밖으로 나가지 않는다: coarseArea 가 곧바로 5자리로 낮춘다.
 * 거리는 「칸 중심 사이」 대략값이라 같은 칸이면 0km, 이웃 칸이면 약 5km 로 나온다.
 */
const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';
const INDEX = new Map([...BASE32].map((c, i) => [c, i] as const));
/** 판매글에 싣는 자릿수. 5자리 ≈ 4.9km × 4.9km(적도 기준, 위도가 높으면 가로가 좁아진다). */
export const AREA_PRECISION = 5;
export type GeohashBox = { lat: number; lon: number; latErr: number; lonErr: number };

function checkCoord(lat: number, lon: number) {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180)
    throw new Error('위치 값을 확인해 주세요.');
}

/** 좌표 → geohash(기본 9자리). 판매글에는 쓰지 말고 coarseArea 를 쓴다. */
export function encodeGeohash(lat: number, lon: number, precision = 9): string {
  checkCoord(lat, lon);
  if (!Number.isInteger(precision) || precision < 1 || precision > 12) throw new Error('geohash 자릿수는 1~12입니다.');
  let latMin = -90, latMax = 90, lonMin = -180, lonMax = 180, even = true, bit = 0, ch = 0, out = '';
  while (out.length < precision) {
    if (even) { const mid = (lonMin + lonMax) / 2; if (lon >= mid) { ch = (ch << 1) | 1; lonMin = mid; } else { ch <<= 1; lonMax = mid; } }
    else { const mid = (latMin + latMax) / 2; if (lat >= mid) { ch = (ch << 1) | 1; latMin = mid; } else { ch <<= 1; latMax = mid; } }
    even = !even;
    if (++bit === 5) { out += BASE32[ch]; bit = 0; ch = 0; }
  }
  return out;
}

/** geohash → 칸 중심과 반폭(오차). */
export function decodeGeohash(hash: string): GeohashBox {
  if (typeof hash !== 'string' || !/^[0-9b-hjkmnp-z]{1,12}$/.test(hash)) throw new Error('동네 코드를 확인해 주세요.');
  let latMin = -90, latMax = 90, lonMin = -180, lonMax = 180, even = true;
  for (const c of hash) {
    const v = INDEX.get(c)!;
    for (let b = 4; b >= 0; b--) {
      const on = (v >> b) & 1;
      if (even) { const mid = (lonMin + lonMax) / 2; if (on) lonMin = mid; else lonMax = mid; }
      else { const mid = (latMin + latMax) / 2; if (on) latMin = mid; else latMax = mid; }
      even = !even;
    }
  }
  return { lat: (latMin + latMax) / 2, lon: (lonMin + lonMax) / 2, latErr: (latMax - latMin) / 2, lonErr: (lonMax - lonMin) / 2 };
}

/** 기기 위치 → 판매글용 동네 칸(정확히 5자리). 원래 좌표는 돌려주지 않는다. */
export function coarseArea(lat: number, lon: number): string {
  return encodeGeohash(lat, lon, AREA_PRECISION);
}

/** 판매글에 실을 수 있는 동네 칸인가 — 정확히 5자리만 허용(더 길면 정확 좌표에 가까워 거절). */
export function isArea(value: unknown): value is string {
  return typeof value === 'string' && value.length === AREA_PRECISION && /^[0-9b-hjkmnp-z]+$/.test(value);
}

function needArea(area: string) { if (!isArea(area)) throw new Error('동네 코드는 5자리여야 해요.'); }

/** 두 동네 칸 중심 사이 대략 거리(km, 소수 첫째 자리 반올림). 정확한 거리가 아니다. */
export function areaDistanceKm(a: string, b: string): number {
  needArea(a); needArea(b);
  const p = decodeGeohash(a), q = decodeGeohash(b), R = 6371.0088, rad = Math.PI / 180;
  const dLat = (q.lat - p.lat) * rad, dLon = (q.lon - p.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(p.lat * rad) * Math.cos(q.lat * rad) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))) * 10) / 10;
}

/** 둘레 8칸(자기 칸 제외). 극지방에서 겹치는 칸은 한 번만, 경도 ±180 은 반대편으로 넘어간다. */
export function areaNeighbors(area: string): string[] {
  needArea(area);
  const c = decodeGeohash(area), out: string[] = [];
  for (const dy of [1, 0, -1]) for (const dx of [-1, 0, 1]) {
    if (!dx && !dy) continue;
    const lat = c.lat + dy * 2 * c.latErr;
    if (lat > 90 || lat < -90) continue;
    let lon = c.lon + dx * 2 * c.lonErr;
    if (lon > 180) lon -= 360; else if (lon < -180) lon += 360;
    const h = coarseArea(lat, lon);
    if (h !== area && !out.includes(h)) out.push(h);
  }
  return out;
}

/** 내 칸 + 둘레. ring=1 → 최대 9칸(대략 반경 5~7km), ring=2 → 최대 25칸(대략 반경 10~14km). */
export function nearbyAreas(area: string, ring: 1 | 2 = 1): string[] {
  needArea(area);
  const seen = [area, ...areaNeighbors(area)];
  if (ring === 2) for (const n of seen.slice(1)) for (const m of areaNeighbors(n)) if (!seen.includes(m)) seen.push(m);
  return seen;
}
