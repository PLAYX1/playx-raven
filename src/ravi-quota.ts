/**
 * 12-02 라비 「칸」 표시 — 누르기 전에 「1칸 · 오늘 M칸 남음」(라비+ 면 이번 달).
 * 숫자는 이미 있는 명령 ravi_plus_state(라비+ /status: plan·limit·used·per·costs)를 그대로 읽는다. 서버는 고치지 않는다.
 * · 라비+ 길이 아닐 때(내 열쇠만)는 아무것도 붙이지 않는다.
 * · /status 는 칸을 쓰지 않는다. 그래도 자주 묻지 않게 1분 동안은 기억한 값을 쓰고, 라비를 부른 뒤에는 그 자리에서 1칸 뺀다.
 * · 못 읽으면 「1칸」만 — 틀린 숫자는 없는 숫자보다 나쁘다.
 */
import { parseQuota, quotaText, type RaviQuota } from "./talk-ravi-summary";

export type QuotaDeps = {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  /** 라비+ 열쇠가 이 컴퓨터에 있나(= 라비 부름이 라비+ 로 먼저 간다 · ai.rs ravi_agent_raw). */
  plus: () => boolean;
  tf: (s: string, ...v: unknown[]) => string;
  now?: () => number;
};
const FRESH_MS = 60_000;

export function createRaviQuota(d: QuotaDeps) {
  let q: RaviQuota | null = null, at = 0, busy: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const now = () => (d.now ? d.now() : Date.now());
  const tell = () => listeners.forEach((f) => { try { f(); } catch { /* 한 곳이 깨져도 나머지는 그린다 */ } });
  return {
    /** 지금 붙일 한 줄(빈 글 = 붙이지 않음). */
    text: () => quotaText(d.plus(), q, d.tf),
    /** 라비+ 면 상태를 (1분 지났을 때만) 다시 읽는다. 다 읽으면 듣는 곳들이 다시 그린다. */
    refresh(force = false): Promise<void> {
      if (!d.plus()) { if (q) { q = null; tell(); } return Promise.resolve(); }
      if (busy) return busy;
      if (!force && q && now() - at < FRESH_MS) return Promise.resolve();
      busy = d.invoke<unknown>("ravi_plus_state")
        .then((s) => { const next = parseQuota(s); if (next) { q = next; at = now(); } })
        .catch(() => { /* 모르면 「1칸」만 */ })
        .finally(() => { busy = null; tell(); });
      return busy;
    },
    /** 라비를 한 번 부른 뒤 — 서버를 다시 묻지 않고 1칸 뺀다(다음 refresh 가 바로잡는다). */
    spent() {
      if (!d.plus() || !q) return;
      q = { ...q, left: Math.max(0, q.left - q.cost) };
      at = 0; // 다음 열 때는 서버 숫자로 바로잡는다
      tell();
    },
    onChange(f: () => void) { listeners.add(f); return () => listeners.delete(f); },
  };
}
export type RaviQuotaStore = ReturnType<typeof createRaviQuota>;
