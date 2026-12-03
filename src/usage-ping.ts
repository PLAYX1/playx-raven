/* 12-03 익명 사용 통계(대표 승인) — 켜진 날 하루 한 번, 「데스크탑 · 운영체제 · 앱 판 · 날짜」 네 칸만.
 * 주소·공개키·이름·기기 번호는 보내지 않는다. 보내기는 러스트 `usage_ping`(화면 CSP 는 바깥에 못 나간다) — 받는 곳은
 * 레이븐볼트 게이트웨이 POST /api/rvn/ping(ravenvault 저장소 release-site/api/gateway.mjs `parsePing`).
 * 설정 「사용 통계 보내기」(기본 켬)를 끄면 보내지 않는다. 실패해도 다시 보내지 않는다(하루 한 번 시도). */
export const USAGE_KEY = "rv-usage-stats";
export const USAGE_DAY_KEY = "rv-usage-stats-day";
const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* 없어도 된다 */ } },
};
/** 이 컴퓨터의 날짜(YYYY-MM-DD). */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export const usageOn = () => store.get(USAGE_KEY) !== "off";
export function setUsageOn(on: boolean) { store.set(USAGE_KEY, on ? "on" : "off"); }
/** 오늘 보낼 차례인가 — 켜져 있고, 오늘 이미 보낸 적이 없을 때만. */
export function pingDue(on: boolean, lastDay: string | null, today: string): boolean {
  return on && lastDay !== today;
}
/** 앱이 켜진 뒤 한 번 · 그 뒤 한 시간마다 날짜를 본다(자정을 넘겨 켜 둔 컴퓨터도 하루 한 번). */
export function startUsagePing(invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>, now: () => Date = () => new Date(), every = 3_600_000) {
  let sending = false;
  const tick = async () => {
    const day = localDay(now());
    if (sending || !pingDue(usageOn(), store.get(USAGE_DAY_KEY), day)) return;
    sending = true;
    // 하루 한 번 「시도」 — 러스트가 받아 보내기를 시작하면(결과는 기다리지 않는다) 그때 오늘 날짜를 적는다.
    // 네트워크 실패는 러스트가 삼킨다(게이트웨이 계약: 다시 보내지 않는다). 부름 자체가 거절되면(앱 잠김 등) 날짜를 적지 않고
    // 다음 시각(한 시간 뒤)에 다시 본다 — 잠금을 푼 날도 하루 한 번은 세진다.
    try { await invoke("usage_ping", { day }); store.set(USAGE_DAY_KEY, day); } catch { /* 다음 시각에 */ } finally { sending = false; }
  };
  // setInterval 을 두지 않는다(메모리 예산: 살아 있는 interval 수) — 한 번 본 뒤 다음 시각을 setTimeout 하나로 잡는다.
  let timer: ReturnType<typeof setTimeout> | undefined, stopped = false;
  const loop = (wait: number) => { timer = setTimeout(() => { void tick().finally(() => { if (!stopped) loop(every); }); }, wait); };
  loop(20_000);
  return { tick, stop() { stopped = true; if (timer) clearTimeout(timer); } };
}
