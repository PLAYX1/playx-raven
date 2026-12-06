/* 12-06 「곡 파일 보관 컴퓨터」 카드(index.html #kp-card) — 러스트 keepers.rs 의 상태·설정만 그린다.
 * 돕기는 기본 꺼짐(사람이 눌러야 켜진다) · 용량 상한 MB · 보관 번호(= 폰 연결 키 공개키 — 판매자가 지정할 때 넣는 번호). */
type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
type KeeperState = { me: string; help: boolean; capMb: number; sellers?: { seller: string; role: string; files: number; kept: number }[] | null; helping?: { seller: string; files: number }[] | null; bytes?: number | null; at?: number | null };

export function keeperLines(st: KeeperState, tf: (s: string, ...v: unknown[]) => string): { status: string; rows: string[] } {
  const sellers = st.sellers ?? [], helping = st.helping ?? [];
  const kept = sellers.reduce((n, s) => n + s.kept, 0) + helping.reduce((n, h) => n + h.files, 0);
  const b = st.bytes ?? 0, size = b < 1e6 ? tf('1MB 미만') : `${Math.round(b / 1e6).toLocaleString()}MB`;
  const status = kept ? tf('보관 중 · 곡 파일 {0}개 · {1}', kept, size) : tf('보관 중인 곡 파일 없음');
  const rows = [
    ...sellers.map(s => tf(s.role === 'deliver' ? '내 다른 컴퓨터 {0}… · 보관 + 자동 전달 · {1}개' : '판매자 {0}… · 보관만 · {1}개', s.seller.slice(0, 8), s.kept)),
    ...helping.map(h => tf('돕기 · 판매자 {0}… · {1}개', h.seller.slice(0, 8), h.files)),
  ];
  return { status, rows };
}

export function wireKeeper(deps: { invoke: Invoke; tf?: (s: string, ...v: unknown[]) => string; doc?: Document; copy?: (t: string) => Promise<void> }) {
  const doc = deps.doc ?? document, tf = deps.tf ?? ((s: string, ...v: unknown[]) => s.replace(/\{(\d)\}/g, (_, i) => String(v[Number(i)])));
  const $ = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T | null;
  const help = $<HTMLInputElement>('kp-help'), cap = $<HTMLInputElement>('kp-cap'), say = $('kp-say');
  if (!help || !cap) return { refresh: async () => {} };
  let me = '';
  const paint = (st: KeeperState) => {
    me = st.me;
    const meEl = $('kp-me'); if (meEl) meEl.textContent = st.me ? `${st.me.slice(0, 8)}…${st.me.slice(-6)}` : '—';
    help.checked = !!st.help; cap.value = String(st.capMb || 2000);
    const { status, rows } = keeperLines(st, tf);
    const s = $('kp-status'); if (s) s.textContent = status;
    const ul = $('kp-list'); if (ul) { ul.replaceChildren(...rows.map(r => { const li = doc.createElement('li'); li.textContent = r; return li; })); }
  };
  const refresh = async () => { try { paint(await deps.invoke<KeeperState>('keeper_state')); } catch { /* 잠김 등 */ } };
  const save = async () => {
    const mb = Math.max(100, Math.min(200_000, Math.round(Number(cap.value) || 2000)));
    try { paint(await deps.invoke<KeeperState>('keeper_settings_set', { help: help.checked, capMb: mb })); if (say) say.textContent = ''; }
    catch { if (say) say.textContent = tf('설정을 저장하지 못했어요. 다시 해 주세요.'); }
  };
  help.addEventListener('change', () => void save());
  cap.addEventListener('change', () => void save());
  $('kp-copy')?.addEventListener('click', () => { if (me) void (deps.copy ?? (t => navigator.clipboard.writeText(t)))(me).then(() => { if (say) say.textContent = tf('번호를 복사했어요'); }, () => {}); });
  void refresh();
  return { refresh };
}
