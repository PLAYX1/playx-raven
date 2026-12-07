// Test-only entry: 장터 「중고」 칸(src/used-market.ts) — 가짜 Tauri invoke 로 그린다. 릴레이·노드·지갑·네트워크 없음.
import { mountUsedMarket } from '../../src/used-market';
export { normalizeUsed, usedList, usedUrl, usedPriceText } from '../../src/used-market';
import * as U from '../../src/used-market';

/** photos: 지문 → 'ok'(합성 사진) | 'fail'(못 받음) | 그 밖의 글자(그대로 돌려줌 — 틀린 주소 시험). */
type Cfg = { rows?: unknown; fail?: string; openFail?: boolean; now?: number; photos?: Record<string, string> };
declare global { interface Window { __boot: (cfg: Cfg) => Promise<void>; __calls: [string, unknown][]; __opened: string[]; __used: { enter(): void; reload(): void }; __U: typeof U; __now: number } }
window.__U = U;
window.__boot = async (cfg) => {
  window.__calls = []; window.__opened = []; window.__now = cfg.now ?? Date.now();
  const invoke = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    window.__calls.push([cmd, args ?? null]);
    if (cmd === 'used_photo') {
      const how = cfg.photos?.[String(args?.hash)];
      if (!how || how === 'fail') throw new Error('사진을 받지 못했어요.');
      if (how !== 'ok') return { dataUrl: how } as T;
      // 합성 사진(시험용 그림 — 진짜 사진 아님).
      const c = document.createElement('canvas'); c.width = 320; c.height = 240;
      const g = c.getContext('2d')!; const grad = g.createLinearGradient(0, 0, 320, 240); grad.addColorStop(0, '#8fb8de'); grad.addColorStop(1, '#f2c66d');
      g.fillStyle = grad; g.fillRect(0, 0, 320, 240); g.fillStyle = '#2b3a55'; g.beginPath(); g.arc(160, 130, 56, 0, 7); g.fill();
      return { dataUrl: c.toDataURL('image/jpeg', 0.8) } as T;
    }
    if (cmd !== 'used_browse') throw new Error(`unexpected ${cmd}`);
    if (cfg.fail) throw new Error(cfg.fail);
    return cfg.rows as T;
  };
  window.__used = mountUsedMarket(document.getElementById('um-host')!, {
    invoke, errText: (e) => (e instanceof Error ? e.message : String(e)), now: () => window.__now,
    openUrl: async (url) => { if (cfg.openFail) throw new Error('x'); window.__opened.push(url); },
  });
  window.__used.enter();
  await new Promise((r) => setTimeout(r, 120));
};
