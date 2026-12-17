/**
 * 한 번에 한 곳에서만(12-17) — 두 탭이 같은 상품을 동시에 결제하거나 같은 기록을 동시에 고쳐 쓰지 않게.
 * 브라우저는 Web Locks(같은 출처의 모든 탭), 없으면 이 실행 안에서만 막는다 → 부르는 쪽은 쓰기 직전에 기록을 한 번 더 읽는다.
 */
export type Exclusive = <T>(name: string, run: () => Promise<T>, /** 있으면 기다리지 않고 이 오류를 던진다. */ busy?: () => Error) => Promise<T>;
type Locks = { request<T>(name: string, o: { ifAvailable?: boolean }, f: (lock: unknown) => Promise<T>): Promise<T> };
const held = new Map<string, Promise<unknown>>();
export const exclusive: Exclusive = async (name, run, busy) => {
  const locks = (globalThis as { navigator?: { locks?: Locks } }).navigator?.locks;
  if (locks) return locks.request(name, busy ? { ifAvailable: true } : {}, lock => { if (!lock && busy) throw busy(); return run(); });
  if (busy && held.has(name)) throw busy();
  const before = held.get(name) ?? Promise.resolve(), job = before.catch(() => {}).then(run), mark = job.catch(() => {});
  held.set(name, mark);
  try { return await job; } finally { if (held.get(name) === mark) held.delete(name); }
};
