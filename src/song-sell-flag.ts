/*
 * 데스크탑 곡 팔기(2026-12-14) 스위치 — 「내 상품 올리기」의 옛 발행 잠금(src/creator-pause.ts CREATOR_PUBLISH_PAUSED)과 **별개**다.
 * 2026-12-17 대표 결정 「다 넣어」로 켬(노래 · 책 · 디지털 파일). 끄거나 켜려면 이 줄과 Rust src-tauri/src/song_sell.rs `SONG_SELL_ENABLED` 를 함께 바꾼다(cargo 시험 same_ts_flag_value · scripts/song-sell.test.mjs 가 맞춰 본다).
 * 꺼져 있으면: 화면 입구가 숨고, 곡 팔기 흐름은 서명·보관·올리기를 하나도 부르지 않고, Rust 명령도 거절한다.
 * 시험용 빌드만: VITE_RV_SONG_SELL_TEST=1 은 가짜 이용료 일정 자리(아래 songSellTestFee)를 연다(scripts/song-sell-browser.test.mjs — 가짜 Rust). 출하 빌드는 이 값을 주지 않는다.
 */
export const SONG_SELL_ENABLED: boolean = true;

/** 화면이 입구를 보일지. 출하 빌드에서는 SONG_SELL_ENABLED 그대로. */
export function songSellOpen(): boolean {
  let test = false;
  try { test = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_RV_SONG_SELL_TEST === "1"; } catch { test = false; }
  return SONG_SELL_ENABLED || test;
}

/**
 * 시험 빌드에서만: 가짜 「서명 확인된」 수수료 일정을 넣는 자리(window.__ssTestFee). 출하 빌드에서는 늘 undefined —
 * import.meta.env 값이 빌드 때 비어 있는 글자로 바뀌어 이 길은 통째로 죽은 코드가 된다(vite.config.ts 가 출하 빌드에 시험 값을 막는다).
 */
export function songSellTestFee(): (() => Promise<unknown>) | undefined {
  let test = false;
  try { test = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_RV_SONG_SELL_TEST === "1"; } catch { test = false; }
  if (!test) return undefined;
  const w = globalThis as unknown as { __ssTestFee?: unknown };
  return w.__ssTestFee ? async () => w.__ssTestFee : undefined;
}
