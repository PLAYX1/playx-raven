// Test-only entry: 판매자 「오늘」(src/seller-today.ts) — 가짜 Tauri invoke 로 다섯 칸을 그린다. 노드·지갑·네트워크 없음.
import { autoOrderId } from '../../core/creator/auto-deliver';
import { mountSellerToday } from '../../src/seller-today';

type Cfg = { locked?: boolean; on?: boolean; unread?: number; seed?: Record<string, unknown> | null; board?: Record<string, unknown> | null; now: number };
declare global { interface Window { __boot: (cfg: Cfg) => Promise<void>; __calls: [string, unknown][]; __went: string[]; __today: { refresh(): Promise<unknown> } } }

const hex = (n: number) => n.toString(16).padStart(64, '0');
function order(i: number, state: 'waiting' | 'delivered' | 'refused', code: string | undefined, received: number) {
  const asset = `SONG/T${i}`, txid = hex(i + 1), lockPub = `pub${i}`;
  return { id: autoOrderId(asset, txid, lockPub), asset, txid, lockPub, request: 'RVLQ1.x', received, state, code, conf: 0, need: 1,
    ...(state === 'delivered' ? { grant: 'RVLG1.x', deliveredAt: received + 1000, sellerAtoms: '99000000' } : {}) };
}

window.__boot = async (cfg) => {
  window.__calls = []; window.__went = [];
  const today = cfg.now - 60_000, yesterday = cfg.now - 30 * 3600_000;
  const queue = JSON.stringify({ v: 1, ledger: [], lastCheck: cfg.now - 2 * 60_000, orders: [
    order(1, 'delivered', undefined, today), order(2, 'delivered', undefined, today), order(3, 'delivered', undefined, today),
    order(4, 'waiting', 'confirmations', today), order(5, 'refused', 'fee-missing', today),
    order(6, 'delivered', undefined, yesterday), // 어제 것 — 오늘 숫자에 안 든다
  ] });
  const invoke = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    window.__calls.push([cmd, args ?? null]);
    const ok = (v: unknown) => v as T;
    if (cmd === 'app_lock_state') return ok({ locked: !!cfg.locked, reason: cfg.locked ? 'standby' : null });
    if (cfg.locked) throw new Error('앱이 잠겨 있어요');
    if (cmd === 'auto_deliver_state') return ok({ on: cfg.on !== false, queue, inbox: [] });
    if (cmd === 'seed_state') { if (cfg.seed === null) throw new Error('x'); return ok(cfg.seed ?? { on: true, capMb: 2000, todayBytes: 1_500_000_000, capped: false, files: 3, verified: 3, diskFree: 128_400_000_000, lowDisk: false }); }
    if (cmd === 'seller_status_local') return ok(cfg.board ?? { running: true, open: true, lastAt: Math.floor(cfg.now / 1000) - 4 * 60 });
    if (cmd === 'shop_dm_threads') return ok({ threads: [{ unread: cfg.unread ?? 2 }] });
    throw new Error(`unexpected ${cmd}`);
  };
  const host = document.getElementById('shoptab-today')!;
  window.__today = mountSellerToday(host, {
    invoke, now: () => cfg.now,
    unread: async () => { const v = await invoke<{ threads: { unread: number }[] }>('shop_dm_threads', { local: true, read: {} }); return v.threads.reduce((n, t) => n + t.unread, 0); },
    go: (to) => { window.__went.push(to); },
  });
  await window.__today.refresh();
};
