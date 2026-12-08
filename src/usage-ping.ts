/* 12-03 익명 사용 통계(대표 승인) — 켜진 날 하루 한 번, 「데스크탑 · 운영체제 · 앱 판 · 날짜」 네 칸만.
 * 12-08(대표 승인): 주·월 고유 기기 수용 선택 칸 t — 달마다 새로 만드는 무작위 16바이트 hex(getRandomValues 만 ·
 * 지갑·대화 열쇠·기기 정보와 무관). 저장은 {month:'YYYY-MM', token}. 서버는 sha256 만 남긴다. 적지 못하면 t 없이 보낸다.
 * 주소·공개키·이름·기기 번호는 보내지 않는다. 보내기는 러스트 `usage_ping`(화면 CSP 는 바깥에 못 나간다) — 받는 곳은
 * 레이븐볼트 게이트웨이 POST /api/rvn/ping(ravenvault 저장소 release-site/api/gateway.mjs `parsePing`).
 * 설정 「사용 통계 보내기」(기본 켬)를 끄면 보내지 않는다. 실패해도 다시 보내지 않는다(하루 한 번 시도). */
export const USAGE_KEY = "rv-usage-stats";
export const USAGE_DAY_KEY = "rv-usage-stats-day";
export const USAGE_MONTH_KEY = "rv-usage-stats-month";
const TOKEN = /^[0-9a-f]{32}$/;
const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* 없어도 된다 */ } },
};
/** 이 컴퓨터의 날짜(YYYY-MM-DD). */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** 저장된 글 → {month, token}. 모양이 틀리면 null. */
export function parseMonthToken(raw: string | null): { month: string; token: string } | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { month?: unknown; token?: unknown };
    return v && typeof v.month === "string" && /^\d{4}-\d{2}$/.test(v.month) && typeof v.token === "string" && TOKEN.test(v.token) ? { month: v.month, token: v.token } : null;
  } catch { return null; }
}
/** 이번 달 번호. 같은 달이면 그대로, 달이 바뀌었거나 없거나 깨졌으면 새로 만들어 적는다. 적지 못하면 undefined(t 없이 보낸다). */
export function monthToken(now: Date, random: (n: number) => Uint8Array = n => crypto.getRandomValues(new Uint8Array(n))): string | undefined {
  try {
    const month = localDay(now).slice(0, 7);
    const old = parseMonthToken(store.get(USAGE_MONTH_KEY));
    if (old && old.month === month) return old.token;
    const bytes = random(16);
    if (!(bytes instanceof Uint8Array) || bytes.length !== 16) return undefined;
    const raw = JSON.stringify({ month, token: Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("") });
    store.set(USAGE_MONTH_KEY, raw);
    return store.get(USAGE_MONTH_KEY) === raw ? parseMonthToken(raw)!.token : undefined;
  } catch { return undefined; }
}
export const usageOn = () => store.get(USAGE_KEY) !== "off";
export function setUsageOn(on: boolean) { store.set(USAGE_KEY, on ? "on" : "off"); }
/** 오늘 보낼 차례인가 — 켜져 있고, 오늘 이미 보낸 적이 없을 때만. */
export function pingDue(on: boolean, lastDay: string | null, today: string): boolean {
  return on && lastDay !== today;
}
/** 앱이 켜진 뒤 한 번 · 그 뒤 한 시간마다 날짜를 본다(자정을 넘겨 켜 둔 컴퓨터도 하루 한 번). */
export function startUsagePing(invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>, now: () => Date = () => new Date(), every = 3_600_000, random?: (n: number) => Uint8Array) {
  let sending = false;
  const tick = async () => {
    const at = now(), day = localDay(at);
    if (sending || !pingDue(usageOn(), store.get(USAGE_DAY_KEY), day)) return;
    sending = true;
    // 하루 한 번 「시도」 — 러스트가 받아 보내기를 시작하면(결과는 기다리지 않는다) 그때 오늘 날짜를 적는다.
    // 네트워크 실패는 러스트가 삼킨다(게이트웨이 계약: 다시 보내지 않는다). 부름 자체가 거절되면(앱 잠김 등) 날짜를 적지 않고
    // 다음 시각(한 시간 뒤)에 다시 본다 — 잠금을 푼 날도 하루 한 번은 세진다.
    try { const t = monthToken(at, random); await invoke("usage_ping", t ? { day, t } : { day }); store.set(USAGE_DAY_KEY, day); } catch { /* 다음 시각에 */ } finally { sending = false; }
  };
  // setInterval 을 두지 않는다(메모리 예산: 살아 있는 interval 수) — 한 번 본 뒤 다음 시각을 setTimeout 하나로 잡는다.
  let timer: ReturnType<typeof setTimeout> | undefined, stopped = false;
  const loop = (wait: number) => { timer = setTimeout(() => { void tick().finally(() => { if (!stopped) loop(every); }); }, wait); };
  loop(20_000);
  return { tick, stop() { stopped = true; if (timer) clearTimeout(timer); } };
}
