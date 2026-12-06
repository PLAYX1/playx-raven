/* 12-06 「내 컴퓨터끼리 서로 보관」 카드(index.html #om-card) — 러스트 own_mirror.rs 의 상태·설정·되살리기만 그린다.
 * 열쇠는 각 컴퓨터가 지갑 암호로 한 번 다시 만든다(옮기지 않음) · 12단어·지갑 파일은 자동으로 옮기지 않는다.
 * 지갑 백업 파일 함께 맞추기는 경고를 읽고 사람이 켰을 때만. */
type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
type Tf = (s: string, ...v: unknown[]) => string;
type Other = { machine: string; label?: string; at?: number; files?: number; bytes?: number };
export type MirrorState = { ready: boolean; machine?: string | null; settings?: Record<string, unknown>; at?: number | null; mineFiles?: number | null; mineBytes?: number | null; others?: Other[] | null; keptBytes?: number | null };

const ago = (at: number | null | undefined, now: number, tf: Tf) => {
  if (!at) return tf('아직 맞춘 적 없음');
  const m = Math.max(0, Math.floor((now - at) / 60));
  return m < 1 ? tf('마지막 맞춤 방금') : m < 60 ? tf('마지막 맞춤 {0}분 전', m) : m < 1440 ? tf('마지막 맞춤 {0}시간 전', Math.floor(m / 60)) : tf('마지막 맞춤 {0}일 전', Math.floor(m / 1440));
};

/** 상태 한 줄 + 다른 컴퓨터마다 한 줄. */
export function mirrorLines(st: MirrorState, now: number, tf: Tf): { status: string; rows: string[] } {
  if (!st.ready) return { status: tf('아직 켜지 않았어요'), rows: [] };
  const others = st.others ?? [];
  const size = (b?: number | null) => (b ?? 0) < 1e6 ? tf('1MB 미만') : `${Math.round((b ?? 0) / 1e6).toLocaleString()}MB`;
  const status = others.length
    ? [tf('보관 중 · {0}대', others.length + 1), (st.mineFiles ? tf('내 파일 {0}개 · {1}', st.mineFiles, size(st.mineBytes)) : tf('올린 파일 없음')), ago(st.at, now, tf)].join(' · ')
    : [tf('다른 내 컴퓨터 없음'), ago(st.at, now, tf)].join(' · ');
  // 다른 컴퓨터마다: 그 컴퓨터가 올린 파일 수 · 그 컴퓨터가 마지막으로 맞춘 때(이 컴퓨터가 그 파일을 붙잡는 중).
  const rows = others.map(o => [o.label || `${o.machine.slice(0, 8)}…`, tf('그 컴퓨터 파일 {0}개', o.files ?? 0), ago(o.at, now, tf)].join(' · '));
  return { status, rows };
}

export function wireOwnMirror(deps: { invoke: Invoke; tf?: Tf; doc?: Document; askPassword: () => Promise<string | null>; pickFolder: (title: string, file?: boolean) => Promise<string | null>; now?: () => number }) {
  const doc = deps.doc ?? document, tf = deps.tf ?? ((s: string, ...v: unknown[]) => s.replace(/\{(\d)\}/g, (_, i) => String(v[Number(i)])));
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const $ = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T | null;
  const on = $<HTMLInputElement>('om-on'), cap = $<HTMLInputElement>('om-cap'), label = $<HTMLInputElement>('om-label'), wb = $<HTMLInputElement>('om-wallet'), say = $('om-say');
  if (!on || !cap || !label) return { refresh: async () => {} };
  let st: MirrorState = { ready: false };
  const tell = (t: string) => { if (say) say.textContent = t; };
  const paint = (next: MirrorState) => {
    st = next;
    const s = next.settings ?? {};
    on.checked = s.on === true; cap.value = String(s.capMb ?? 20000); label.value = String(s.label ?? '');
    if (wb) wb.checked = s.walletBackupOn === true;
    for (const k of ['source', 'library', 'docs'] as const) { const el = $(`om-${k}`); if (el) el.textContent = String(s[`${k}Folder`] ?? '') || tf('고르지 않음'); }
    const { status, rows } = mirrorLines(next, now(), tf);
    const se = $('om-status'); if (se) se.textContent = status;
    const ul = $('om-list'); if (ul) ul.replaceChildren(...rows.map(r => { const li = doc.createElement('li'); li.textContent = r; return li; }));
    const sel = $<HTMLSelectElement>('om-from');
    if (sel) {
      const opts = [...(next.machine ? [{ machine: next.machine, label: tf('이 컴퓨터(전에 올린 것)') }] : []), ...(next.others ?? [])];
      sel.replaceChildren(...opts.map(o => { const op = doc.createElement('option'); op.value = o.machine; op.textContent = o.label || `${o.machine.slice(0, 8)}…`; return op; }));
    }
    const setup = $('om-setup'); if (setup) setup.hidden = next.ready;
  };
  const refresh = async () => { try { paint(await deps.invoke<MirrorState>('own_mirror_state')); } catch { /* 잠김 등 */ } };
  const save = async (patch: Record<string, unknown> = {}) => {
    const s = { ...(st.settings ?? {}), on: on.checked, capMb: Math.max(100, Math.min(2_000_000, Math.round(Number(cap.value) || 20000))), label: label.value.slice(0, 40), walletBackupOn: !!wb?.checked, ...patch };
    try { paint(await deps.invoke<MirrorState>('own_mirror_settings_set', { v: s })); tell(''); } catch { tell(tf('설정을 저장하지 못했어요. 다시 해 주세요.')); }
  };
  on.addEventListener('change', () => void save());
  cap.addEventListener('change', () => void save());
  label.addEventListener('change', () => void save());
  wb?.addEventListener('change', () => void save());
  $('om-setup')?.addEventListener('click', async () => {
    const pw = await deps.askPassword(); if (!pw) return;
    try { paint(await deps.invoke<MirrorState>('own_mirror_setup', { passphrase: pw })); tell(tf('이 컴퓨터에 보관 열쇠를 만들었어요')); } catch { tell(tf('지갑 비밀번호를 확인해 주세요.')); }
  });
  for (const k of ['source', 'library', 'docs'] as const) {
    $(`om-${k}-pick`)?.addEventListener('click', async () => { const p = await deps.pickFolder(tf('폴더를 고르세요')); if (p) await save({ [`${k}Folder`]: p }); });
  }
  $('om-wallet-pick')?.addEventListener('click', async () => { const p = await deps.pickFolder(tf('암호화된 지갑 백업 파일을 고르세요'), true); if (p) await save({ walletBackup: p }); });
  $('om-sync')?.addEventListener('click', async () => {
    tell(tf('맞추는 중…'));
    try { await deps.invoke('own_mirror_tick'); await refresh(); tell(''); } catch { tell(tf('맞추지 못했어요. 잠시 뒤 다시 해 주세요.')); }
  });
  $('om-restore')?.addEventListener('click', async () => {
    const from = $<HTMLSelectElement>('om-from')?.value; if (!from) return;
    const to = await deps.pickFolder(tf('되살릴 폴더를 고르세요')); if (!to) return;
    tell(tf('되살리는 중…'));
    try { const r = await deps.invoke<{ restored: number; same: number; failed: number }>('own_mirror_restore', { from, to }); tell(tf('되살림 {0}개 · 이미 있음 {1}개 · 실패 {2}개', r.restored, r.same, r.failed)); }
    catch { tell(tf('되살리지 못했어요. 다른 내 컴퓨터가 켜져 있는지 확인해 주세요.')); }
  });
  void refresh();
  return { refresh };
}
