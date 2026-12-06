/* 12-07 「내가 산 파일 나눠 주기」 카드(index.html #seed-card) + 받기 상태 한 줄 — Rust seed.rs 의 상태·설정만 그린다.
 *
 * 대표 방향(12-07): 파일 전달은 IPFS 위의 비트토렌트처럼 · 회사 서버 없음. 산 사람 컴퓨터도 잠긴 파일(암호문)을 붙잡아 다른 컴퓨터에 나눠 준다.
 *   · 기본 켜짐 · 하루 상한 기본 2GB(2000MB) · 대가 없음 · 열쇠는 나눠 주지 않는다(암호문만).
 *   · 데스크탑만 — 폰·웹은 나눠 주지 않는다.
 *   · 🔴 kubo 에는 바이트 단위 상한이 없다 → 상한·끄기는 레이븐볼트가 따로 알리는 것만 멈춘다. 화면에도 그렇게 적는다(SEED_COPY.limit).
 * 판매자 컴퓨터는 저장 한도를 두지 않는다. 남은 공간이 10GB 아래면 판매 창구 카드(#ad-disk)에 알린다.
 */
type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
type Tf = (s: string, ...v: unknown[]) => string;
export type SeedState = { on: boolean; capMb: number; todayBytes: number; capped: boolean; files: number; verified: number; diskFree?: number | null; lowDisk?: boolean };

/** 화면 문구 한 곳(시험이 금지어를 찾는다). */
export const SEED_COPY = {
  title: '내가 산 파일 나눠 주기',
  what: '산 파일(잠긴 그대로)을 이 컴퓨터에 두고, 같은 파일을 받으려는 다른 컴퓨터에 나눠 줘요. 대가 없는 일이에요. 열쇠는 나눠 주지 않아요.',
  limit: '하루 상한을 넘거나 끄면 레이븐볼트가 따로 알리지 않아요. 이미 이 컴퓨터를 찾은 컴퓨터는 IPFS 파일창고 설정에 따라 계속 받아 갈 수 있어요.',
  none: '나눠 주는 파일 없음',
  status: '산 파일 {0}개 보관 중 · 오늘 보낸 양 {1}',
  capped: '오늘 상한에 닿았어요 · 내일 다시 알려요',
  off: '꺼짐 · 산 파일은 이 컴퓨터에 그대로 둬요',
  lowDisk: '이 컴퓨터의 남은 공간이 10GB 아래예요({0}). 공간을 비워 주세요. 판매 파일은 지우지 않아요.',
  saveFail: '설정을 저장하지 못했어요. 다시 해 주세요.',
} as const;

/** 받기 상태: 열쇠가 있다 · 판매자 창구가 지금 켜져 있다 · 아니면 켜지면 자동 전달(파일은 다른 컴퓨터에서 먼저 받아 둘 수 있다). */
export type DeliveryStage = 'have' | 'now' | 'later';
export const DELIVERY_TEXT: Record<DeliveryStage, string> = {
  have: '열람 키가 이 컴퓨터에 있어요',
  now: '지금 바로 받기',
  later: '판매자 컴퓨터가 켜지면 자동 전달',
};
export const DELIVERY_PREFETCH = '파일은 다른 컴퓨터에서 먼저 받아 둘 수 있어요. 열쇠는 판매자 컴퓨터에서만 와요.';
export function deliveryState(p: { hasKey: boolean; sellerOpen: boolean | null }): { stage: DeliveryStage; text: string; note: string } {
  const stage: DeliveryStage = p.hasKey ? 'have' : p.sellerOpen ? 'now' : 'later';
  return { stage, text: DELIVERY_TEXT[stage], note: stage === 'later' ? DELIVERY_PREFETCH : '' };
}

const sizeText = (b: number, tf: Tf) => b < 1e6 ? tf('1MB 미만') : b < 1e9 ? `${Math.round(b / 1e6).toLocaleString()}MB` : `${(b / 1e9).toFixed(1)}GB`;

export function seedLine(st: SeedState, tf: Tf): string {
  if (!st.on) return tf(SEED_COPY.off);
  if (st.capped) return tf(SEED_COPY.capped);
  return st.files ? tf(SEED_COPY.status, st.files, sizeText(st.todayBytes || 0, tf)) : tf(SEED_COPY.none);
}

export function wireSeed(deps: { invoke: Invoke; tf?: Tf; doc?: Document }) {
  const doc = deps.doc ?? document, tf: Tf = deps.tf ?? ((s, ...v) => s.replace(/\{(\d)\}/g, (_, i) => String(v[Number(i)])));
  const $ = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T | null;
  const on = $<HTMLInputElement>('seed-on'), cap = $<HTMLInputElement>('seed-cap'), say = $('seed-say');
  const paint = (st: SeedState) => {
    if (on) on.checked = !!st.on;
    if (cap) cap.value = String(st.capMb || 2000);
    const s = $('seed-status'); if (s) s.textContent = seedLine(st, tf);
    // 판매자 컴퓨터는 저장 한도가 없다 — 남은 공간이 10GB 아래면 판매 창구 카드에 알린다.
    const d = $('ad-disk');
    if (d) { d.hidden = !st.lowDisk; if (st.lowDisk) d.textContent = tf(SEED_COPY.lowDisk, sizeText(st.diskFree ?? 0, tf)); }
  };
  const refresh = async () => { try { paint(await deps.invoke<SeedState>('seed_state')); } catch { /* 잠김 등 */ } };
  if (on && cap) {
    const save = async () => {
      const mb = Math.max(100, Math.min(200_000, Math.round(Number(cap.value) || 2000)));
      try { paint(await deps.invoke<SeedState>('seed_settings_set', { on: on.checked, capMb: mb })); if (say) say.textContent = ''; }
      catch { if (say) say.textContent = tf(SEED_COPY.saveFail); }
    };
    on.addEventListener('change', () => void save());
    cap.addEventListener('change', () => void save());
  }
  void refresh();
  return { refresh };
}
