/* 12-07 판매자 「오늘」 화면(페이블 R3) — 「내 가게」 첫 탭(판매자 기능을 켠 사람만). 판매자의 하루를 한 화면에.
 *
 * 🔴 이 컴퓨터 자료만 읽는다. 새 네트워크 묻기·새 서버 없음 — 부르는 명령은 아래 LOCAL_COMMANDS 다섯뿐이고 전부 이 컴퓨터 안에서 끝난다:
 *   app_lock_state(잠금 파일) · auto_deliver_state(판매 창구 대기열 파일) · shop_dm_threads{local:true}(이 컴퓨터에 모아 둔 가게 쪽지 — shop-talk.ts shopUnreadNow)
 *   · seed_state(나눠 주기 장부·남은 공간) · seller_status_local(마지막으로 올린 판매자 신호 31407 — 메모리 값).
 * 🔴 판매 창구 엔진(auto-deliver.ts)은 건드리지 않는다 — 대기열 글을 읽어 core autoSummary 로 셀 뿐이다(쓰기·열쇠 없음).
 * 🔴 앱이 잠겨 있으면(대기화면·매장용) 아무것도 더 읽지 않고 「쉬는 중」만 보인다.
 *
 * 칸 다섯: ① 오늘 팔림(전달 대기 · 못 줌) ② 안 읽은 가게 쪽지 ③ 받은 가격 제안(곧 열려요) ④ 남은 공간 + 산 파일 나눠 주기 ⑤ 켜짐 상태(판매 창구 + 손님에게 보이는 신호).
 * 칸을 누르면 원래 자세한 화면으로 간다(go).
 */
import './seller-today.css';
import { autoSummary, readAutoQueue } from '../core/creator/auto-deliver';
import { statusParts } from './auto-deliver';
import { seedLine, type SeedState } from './seed-share';

type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
type Tf = (s: string, ...v: unknown[]) => string;

/** 이 화면이 부르는 명령 전부(시험이 이 밖의 부름이 없는지 본다). */
export const LOCAL_COMMANDS = ['app_lock_state', 'auto_deliver_state', 'seed_state', 'seller_status_local', 'shop_dm_threads'] as const;
/** 손님 쪽 「지금 열림」 창과 같은 12분(core seller-status · seed.rs SELLER_OPEN_SEC). */
export const BOARD_FRESH_SEC = 12 * 60;

export type TileGo = 'sales' | 'talk' | 'seed' | 'status';
export type TodayData = {
  locked: boolean;
  /** 판매 창구 — 오늘(이 컴퓨터 시계 자정부터) 센 숫자. null = 못 읽음. */
  sales: { on: boolean; sold: number; waiting: number; problems: number; lastCheck: number } | null;
  unread: number | null;
  seed: SeedState | null;
  board: { running: boolean; open: boolean; lastAt: number } | null;
};
export type Tile = {
  id: 'sales' | 'talk' | 'offers' | 'disk' | 'status';
  label: string; big: string; unit?: string; lines: string[];
  tone: 'ok' | 'warn' | 'idle'; go?: TileGo;
};

/** 화면 문구 한 곳(시험이 금지어를 찾는다 · 번역은 seller-today-copy.ts). */
export const TODAY_COPY = {
  title: '오늘',
  note: '이 컴퓨터에 있는 것만 보여요',
  seen: '{0} 기준',
  resting: '쉬는 중',
  restingWhy: '앱이 잠겨 있어요. 잠금을 풀면 오늘 숫자를 보여 드려요.',
  restingKeep: '받은 요청은 모아 뒀다가 잠금을 풀면 이어서 보내요.',
  sold: '오늘 팔림',
  soldLine: '전달 대기 {0} · 못 줌 {1}',
  talk: '안 읽은 가게 쪽지',
  talkSome: '답할 손님이 있어요',
  talkNone: '다 읽었어요',
  offers: '받은 가격 제안',
  soon: '곧 열려요',
  disk: '남은 공간',
  diskLow: '10GB 아래예요 · 공간을 비워 주세요',
  status: '켜짐 상태',
  on: '켜짐',
  off: '꺼짐',
  boardOpen: '손님에게 열림으로 보여요 · {0}분 전 신호',
  boardNow: '손님에게 열림으로 보여요 · 방금 신호',
  boardStale: '손님에게 보낸 신호가 오래됐어요',
  boardClosed: '손님에게 닫힘으로 보여요',
  boardNone: '손님에게 보낸 신호 없음 · 내줄 파일이 생기면 보내요',
  unknown: '못 읽었어요',
} as const;

const fill: Tf = (s, ...v) => s.replace(/\{(\d+)\}/g, (_, i) => String(v[Number(i)] ?? ''));
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** 이 컴퓨터 시계의 오늘 자정(ms). */
export function startOfDay(now: number): number { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); }

/** 남은 공간 글자 — 큰 숫자와 단위를 나눠 준다(숫자를 크게). */
export function diskParts(bytes: number | null | undefined): [string, string] {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return ['—', ''];
  const gb = bytes / 1e9;
  if (gb >= 1000) return [(gb / 1000).toFixed(gb >= 10_000 ? 0 : 1), 'TB'];
  if (gb >= 10) return [String(Math.floor(gb)), 'GB'];
  if (gb >= 1) return [gb.toFixed(1), 'GB'];
  return [String(Math.max(0, Math.floor(bytes / 1e6))), 'MB'];
}

/** 이 컴퓨터 자료만 읽는다. 잠겨 있으면 잠금 상태 말고는 묻지 않는다. 하나가 실패해도 나머지는 그린다. */
export async function readToday(invoke: Invoke, unread: () => Promise<number>, now = Date.now()): Promise<TodayData> {
  const lock = await invoke<{ locked?: boolean }>('app_lock_state').catch(() => null);
  if (lock?.locked) return { locked: true, sales: null, unread: null, seed: null, board: null };
  const [ad, un, seed, board] = await Promise.allSettled([
    invoke<{ on?: boolean; queue?: string | null }>('auto_deliver_state'),
    unread(),
    invoke<SeedState>('seed_state'),
    invoke<{ running?: boolean; open?: boolean; lastAt?: number }>('seller_status_local'),
  ]);
  // 판매 창구 대기열이 잠금으로 거절되면 그것도 쉬는 중이다(auto-deliver 엔진과 같은 판정).
  if (ad.status === 'rejected' && /잠겨|locked/i.test(String((ad.reason as Error)?.message ?? ad.reason))) return { locked: true, sales: null, unread: null, seed: null, board: null };
  let sales: TodayData['sales'] = null;
  if (ad.status === 'fulfilled' && ad.value) {
    const q = readAutoQueue(ad.value.queue ?? null);
    const s = autoSummary(q, startOfDay(now));
    sales = { on: !!ad.value.on, sold: s.sold, waiting: s.waiting, problems: s.problems, lastCheck: q.lastCheck };
  }
  return {
    locked: false, sales,
    unread: un.status === 'fulfilled' ? Math.max(0, n(un.value)) : null,
    seed: seed.status === 'fulfilled' && seed.value ? seed.value : null,
    board: board.status === 'fulfilled' && board.value ? { running: !!board.value.running, open: !!board.value.open, lastAt: n(board.value.lastAt) } : null,
  };
}

/** 자료 → 칸 다섯(순수 · DOM 없음). */
export function todayTiles(d: TodayData, now: number, tf: Tf = fill): Tile[] {
  const C = TODAY_COPY;
  const s = d.sales;
  const sales: Tile = s
    ? { id: 'sales', label: tf(C.sold), big: String(s.sold), go: 'sales',
        lines: [tf(C.soldLine, s.waiting, s.problems), ...(s.on ? [] : [tf('파일 보내기 꺼짐')])],
        tone: s.problems > 0 ? 'warn' : s.on ? 'ok' : 'idle' }
    : { id: 'sales', label: tf(C.sold), big: '—', lines: [tf(C.unknown)], tone: 'idle', go: 'sales' };
  const talk: Tile = { id: 'talk', label: tf(C.talk), big: d.unread == null ? '—' : d.unread > 99 ? '99+' : String(d.unread), go: 'talk',
    lines: [d.unread == null ? tf(C.unknown) : d.unread > 0 ? tf(C.talkSome) : tf(C.talkNone)], tone: d.unread ? 'warn' : 'idle' };
  const offers: Tile = { id: 'offers', label: tf(C.offers), big: '—', lines: [tf(C.soon)], tone: 'idle' };
  const [num, unit] = diskParts(d.seed?.diskFree);
  const disk: Tile = { id: 'disk', label: tf(C.disk), big: num, unit, go: 'seed',
    lines: d.seed ? [...(d.seed.lowDisk ? [tf(C.diskLow)] : []), seedLine(d.seed, tf)] : [tf(C.unknown)],
    tone: d.seed?.lowDisk ? 'warn' : d.seed ? 'ok' : 'idle' };
  const on = !!s?.on;
  const nowSec = Math.floor(now / 1000);
  const b = d.board;
  const age = b && b.lastAt > 0 ? Math.max(0, nowSec - b.lastAt) : -1;
  const boardLine = !b ? tf(C.unknown)
    : b.open && age >= 0 && age <= BOARD_FRESH_SEC ? (age < 60 ? tf(C.boardNow) : tf(C.boardOpen, Math.floor(age / 60)))
    : b.open && age > BOARD_FRESH_SEC ? tf(C.boardStale)
    : b.lastAt > 0 ? tf(C.boardClosed) : tf(C.boardNone);
  const status: Tile = { id: 'status', label: tf(C.status), big: on ? tf(C.on) : tf(C.off), go: 'status',
    lines: [s ? tf(...statusParts({ on, locked: false, lastCheck: s.lastCheck }, now)) : tf(C.unknown), boardLine],
    tone: !on ? 'idle' : b?.open && age > BOARD_FRESH_SEC ? 'warn' : 'ok' };
  return [sales, talk, offers, disk, status];
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const timeText = (now: number) => new Date(now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** 칸 다섯(또는 쉬는 중)을 HTML 로. 손님 글은 싣지 않는다(숫자·우리 문구뿐) — 그래도 전부 escape. */
export function todayHtml(d: TodayData, now: number, tf: Tf = fill): string {
  const C = TODAY_COPY;
  // 탭 이름이 이미 「오늘」이다 — 제목을 한 번 더 쓰지 않고 어디서 온 숫자인지만 한 줄(화면 읽기 도구에는 제목을 준다).
  const head = `<div class="tdy-head"><h3 class="tdy-title">${esc(tf(C.title))}</h3><span class="tdy-note">${esc(tf(C.note))} · ${esc(tf(C.seen, timeText(now)))}</span></div>`;
  if (d.locked) {
    return head + `<div class="tdy-rest" role="status" data-state="locked"><span class="tdy-big">${esc(tf(C.resting))}</span>`
      + `<p>${esc(tf(C.restingWhy))}</p><p class="tdy-sub">${esc(tf(C.restingKeep))}</p></div>`;
  }
  const tiles = todayTiles(d, now, tf).map((t) => {
    const body = `<span class="tdy-label">${esc(t.label)}</span>`
      + `<span class="tdy-num"><span class="tdy-big">${esc(t.big)}</span>${t.unit ? `<span class="tdy-unit">${esc(t.unit)}</span>` : ''}</span>`
      + `<span class="tdy-lines">${t.lines.map((l) => `<span class="tdy-sub">${esc(l)}</span>`).join('')}</span>`;
    const aria = esc([t.label, t.big + (t.unit ?? ''), ...t.lines].join(', '));
    return t.go
      ? `<button type="button" class="tdy-tile" data-tile="${t.id}" data-go="${t.go}" data-tone="${t.tone}" aria-label="${aria}">${body}<span class="tdy-chev" aria-hidden="true"></span></button>`
      : `<div class="tdy-tile is-soon" data-tile="${t.id}" data-tone="${t.tone}" role="group" aria-disabled="true" aria-label="${aria}">${body}</div>`;
  }).join('');
  return head + `<div class="tdy-grid">${tiles}</div>`;
}

export type SellerTodayDeps = {
  invoke: Invoke;
  /** 안 읽은 가게 쪽지 수(이 컴퓨터 저장분 — shop-talk.ts shopUnreadNow). */
  unread: () => Promise<number>;
  go: (to: TileGo) => void;
  tf?: Tf;
  now?: () => number;
};

export function mountSellerToday(host: HTMLElement, deps: SellerTodayDeps) {
  const tf = deps.tf ?? fill, now = () => deps.now?.() ?? Date.now();
  let busy = false, last: TodayData | null = null;
  host.classList.add('tdy');
  host.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button[data-go]');
    if (b && host.contains(b)) deps.go(b.dataset.go as TileGo);
  });
  async function refresh(): Promise<TodayData | null> {
    if (busy) return last;
    busy = true;
    try {
      const t = now();
      last = await readToday(deps.invoke, deps.unread, t);
      host.innerHTML = todayHtml(last, t, tf);
      host.dataset.state = last.locked ? 'locked' : 'ready';
      return last;
    } finally { busy = false; }
  }
  return { refresh, data: () => last };
}
