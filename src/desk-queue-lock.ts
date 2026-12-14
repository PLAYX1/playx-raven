/*
 * 판매 창구 대기열(auto-deliver-queue.json) 한 줄 서기 — 12-14 3차(페이블 P2).
 * 자동 보내기 엔진(src/auto-deliver.ts tick)과 곡 팔기 화면의 「내가 보고 보내기」(src/song-sell.ts)가 같은 대기열·장부를 읽고 쓴다.
 * 둘이 겹쳐 쓰면 한쪽 기록이 사라질 수 있어서, 둘 다 이 자물쇠 안에서만 읽고 → 판정하고 → 쓴다(한 번에 하나).
 */
let tail: Promise<unknown> = Promise.resolve();
export function withDeskQueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(fn, fn);
  tail = run.catch(() => undefined);
  return run;
}
/** 12-14 6차: 판매 창구 엔진이 대기열을 바꾸면 document 에 쏘는 이벤트 — 곡 팔기 요청함이 묻지 않고(폴링 없이) 다시 그린다. */
export const DESK_QUEUE_EVENT = 'rv-desk-queue';
