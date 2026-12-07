/* 12-07 곡 받는 주소 「자동」 — 사람이 「받기 → 새 주소」를 누르지 않는다(Rust `song_payto.rs`).
 *
 * ① 올릴 때: src/pay-address.ts withOwnPayAddress(발행 직전에 그 상품만의 받는 주소).
 * ② 집 곡 카드(#sp-card · 이 파일): 공식 열쇠가 있는 컴퓨터에서만 보인다. 단추 한 번 = 곡마다 주소를 두고 주소 표를 서명해 올린다.
 * 열쇠·돈은 여기서 다루지 않는다. 오가는 것은 공개 주소뿐이다. */
import { t, tf } from "./i18n";

type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e ?? "")).slice(0, 160);

type Row = { slug: string; title: string; state: "linked" | "posted" | "ready" | "none"; address: string | null; fromWords: boolean | null };
type State = { official: boolean; songs?: Row[]; todo?: number; postedAt?: number | null };
const STATE_SAY: Record<Row["state"], string> = { linked: "사이트에 연결됨", posted: "올림 · 사이트 반영 전", ready: "주소 있음 · 올리기 전", none: "주소 만들기 전" };

/** 카드 그림(순수 — 시험이 본다). 공식 컴퓨터가 아니면 null. */
export function homeSongView(s: State | null, busy: boolean, message: string): { status: string; rows: Array<{ title: string; say: string; address: string; state: Row["state"] }>; button: string | null; recovery: string } | null {
  if (!s?.official || !Array.isArray(s.songs) || !s.songs.length) return null;
  const todo = s.songs.filter(r => r.state === "none" || r.state === "ready").length;
  const rows = s.songs.map(r => ({ title: r.title, say: t(STATE_SAY[r.state] ?? STATE_SAY.none), address: r.address ?? "", state: r.state }));
  const withAddress = s.songs.filter(r => r.address);
  const recovery = !withAddress.length ? "" : withAddress.every(r => r.fromWords) ? t("이 주소들은 12단어에서 나와요. 12단어로 되살리면 받은 돈도 다시 보여요.") : t("12단어에서 나오지 않은 주소가 있어요 → 지갑 파일 백업을 꼭 같이 두세요.");
  const status = message || (todo ? tf("{0}곡의 받는 주소가 아직 없어요. 한 번 누르면 곡마다 만들어 올려요.", todo) : t("모든 곡에 받는 주소가 있어요."));
  return { status, rows, button: todo ? t(busy ? "만드는 중…" : "주소 만들기") : null, recovery };
}

export function wireHomeSongPayTo(o: { invoke: Invoke; page: HTMLElement | null }) {
  const card = document.getElementById("sp-card"), status = document.getElementById("sp-status"), list = document.getElementById("sp-list");
  const go = document.getElementById("sp-go") as HTMLButtonElement | null, recovery = document.getElementById("sp-recovery");
  if (!card || !status || !list || !go || !recovery) return { refresh: async () => {} };
  let state: State | null = null, busy = false, message = "", readAt = 0;
  const paint = () => {
    const v = homeSongView(state, busy, message);
    card.hidden = !v;
    if (!v) return;
    status.textContent = v.status;
    list.replaceChildren(...v.rows.map(r => {
      const li = document.createElement("li"); li.dataset.state = r.state;
      const name = document.createElement("strong"); name.textContent = r.title;
      const say = document.createElement("span"); say.className = "sp-say"; say.textContent = r.say;
      li.append(name, say);
      if (r.address) { const a = document.createElement("code"); a.translate = false; a.textContent = r.address; li.append(a); }
      return li;
    }));
    go.hidden = !v.button; go.disabled = busy; go.textContent = v.button ?? "";
    recovery.hidden = !v.recovery; recovery.textContent = v.recovery;
  };
  const refresh = async () => {
    try { state = await o.invoke<State>("home_song_payto_state"); } catch { if (!state?.official) state = null; }
    readAt = Date.now(); paint();
  };
  go.onclick = async () => {
    if (busy) return;
    busy = true; message = ""; paint();
    try {
      const r = await o.invoke<{ songs?: unknown[] }>("home_song_payto_publish");
      message = tf("{0}곡 주소를 올렸어요. 사이트에는 다음 반영 때 들어가요.", Array.isArray(r?.songs) ? r.songs.length : 0);
    } catch (e) { message = tf("지금은 하지 못했어요 → {0}", errText(e)); }
    busy = false;
    await refresh();
  };
  // 「내 상품 올리기」가 열릴 때만 읽는다(1분에 한 번까지). 공식 컴퓨터가 아니면 Rust 가 바로 official:false 를 준다.
  const onShow = () => { if (o.page?.classList.contains("on") && Date.now() - readAt > 60_000) void refresh(); };
  if (o.page) new MutationObserver(onShow).observe(o.page, { attributes: true, attributeFilter: ["class"] });
  window.addEventListener("desktop-language-change", paint);
  onShow();
  return { refresh };
}
