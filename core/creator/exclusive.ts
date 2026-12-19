/**
 * 한 번에 한 곳에서만(12-17) — 두 탭이 같은 상품을 동시에 결제하거나 같은 기록을 동시에 고쳐 쓰지 않게.
 * 브라우저에서는 Web Locks(같은 출처의 모든 탭 · 탭이 죽으면 저절로 풀린다)만 쓴다. 없는 옛 브라우저에서는 하지 않는다(던진다) —
 * 시간을 정해 빌리는 방식은 오래 잠든 탭이 깨어나 낡은 기록으로 덮어쓰는 틈을 다 막지 못한다(12-17 검토).
 * 브라우저가 아닌 곳(앱·노드)은 실행이 하나뿐이라 이 실행 안에서만 막는다.
 */
export type Still = () => Promise<boolean>;
export type Exclusive = <T>(name: string, run: (/** 아직도 내 차례인가 — 돈을 보내기 직전처럼 늦으면 안 되는 자리에서 다시 묻는다. */ still: Still) => Promise<T>, /** 있으면 기다리지 않고 이 오류를 던진다. */ busy?: () => Error) => Promise<T>;
type Locks = { request<T>(name: string, o: { ifAvailable?: boolean }, f: (lock: unknown) => Promise<T>): Promise<T> };
export const NO_LOCK_TEXT = '이 브라우저에서는 두 번 결제되는 것을 막을 수 없어 결제를 멈췄어요. 돈은 나가지 않았어요. 다른 브라우저에서 해 주세요.';

const held = new Map<string, Promise<unknown>>();
const always: Still = async () => true;
export const exclusive: Exclusive = async (name, run, busy) => {
  const g = globalThis as { navigator?: { locks?: Locks }; document?: unknown }, locks = g.navigator?.locks;
  if (typeof locks?.request === 'function') return locks.request(name, busy ? { ifAvailable: true } : {}, lock => { if (!lock && busy) throw busy(); return run(always); });
  if (g.document !== undefined && g.document !== null) throw new Error(NO_LOCK_TEXT);
  if (busy && held.has(name)) throw busy();
  const before = held.get(name) ?? Promise.resolve(), job = before.catch(() => {}).then(() => run(always)), mark = job.catch(() => {});
  held.set(name, mark);
  try { return await job; } finally { if (held.get(name) === mark) held.delete(name); }
};
