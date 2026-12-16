/** 떨어지는 것의 자리 계산 — 웹(캔버스)과 앱(Animated)이 같은 수를 쓴다. */
import type { Fall } from './season';
export const fallCount = (kind: Fall, w: number, h: number): number => !kind ? 0 : kind === 'spark' ? 26 : Math.min(kind === 'rain' ? 60 : kind === 'snow' ? 48 : 18, Math.floor(w * h / (kind === 'petal' ? 5200 : 1500)));
/** 씨앗 있는 난수(0~1) — 같은 번호는 늘 같은 자리(그림이 다시 그려져도 튀지 않게). */
export const seeded = (n: number): number => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
export const SPARK_COLORS = ['#ffd257', '#ff8fa8', '#9fd0ff', '#c3a6ff', '#9be8b8'] as const;
