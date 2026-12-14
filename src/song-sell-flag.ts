/*
 * 데스크탑 곡 팔기(2026-12-14) 스위치 — 「내 상품 올리기」의 옛 발행 잠금(src/creator-pause.ts CREATOR_PUBLISH_PAUSED)과 **별개**다.
 * 🔴 출하 기본값 false. 켜려면 이 줄과 Rust src-tauri/src/song_sell.rs `SONG_SELL_ENABLED` 를 함께 바꾼다(cargo 시험 same_ts_flag_value · scripts/song-sell.test.mjs 가 맞춰 본다).
 * 꺼져 있으면: 화면 입구가 숨고, 곡 팔기 흐름은 서명·보관·올리기를 하나도 부르지 않고, Rust 명령도 거절한다.
 * 시험용 빌드만: 빌드할 때 VITE_RV_SONG_SELL_TEST=1 을 주면 화면이 열린다(scripts/song-sell-browser.test.mjs — 가짜 Rust). 출하 빌드는 이 값을 주지 않는다.
 */
export const SONG_SELL_ENABLED: boolean = false;

/** 화면이 입구를 보일지. 출하 빌드에서는 SONG_SELL_ENABLED 그대로. */
export function songSellOpen(): boolean {
  let test = false;
  try { test = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_RV_SONG_SELL_TEST === "1"; } catch { test = false; }
  return SONG_SELL_ENABLED || test;
}
