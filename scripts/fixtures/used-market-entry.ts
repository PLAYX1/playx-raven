// Test-only entry: 장터 「중고」 칸(src/used-market.ts) — 가짜 Tauri invoke 로 그린다. 릴레이·노드·지갑·네트워크 없음.
import { mountUsedMarket } from '../../src/used-market';
export { normalizeUsed, usedList, usedUrl, usedPriceText } from '../../src/used-market';
import * as U from '../../src/used-market';

type Cfg = { rows?: unknown; fail?: string; openFail?: boolean; now?: number };
declare global { interface Window { __boot: (cfg: Cfg) => Promise<void>; __calls: [string, unknown][]; __opened: string[]; __used: { enter(): void; reload(): void }; __U: typeof U; __now: number } }
window.__U = U;
window.__boot = async (cfg) => {
  window.__calls = []; window.__opened = []; window.__now = cfg.now ?? Date.now();
  const invoke = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    window.__calls.push([cmd, args ?? null]);
    if (cmd !== 'used_browse') throw new Error(`unexpected ${cmd}`);
    if (cfg.fail) throw new Error(cfg.fail);
    return cfg.rows as T;
  };
  window.__used = mountUsedMarket(document.getElementById('um-host')!, {
    invoke, errText: (e) => (e instanceof Error ? e.message : String(e)), now: () => window.__now,
    openUrl: async (url) => { if (cfg.openFail) throw new Error('x'); window.__opened.push(url); },
  });
  window.__used.enter();
  await new Promise((r) => setTimeout(r, 30));
};
