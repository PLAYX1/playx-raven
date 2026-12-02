/**
 * 12-02 「라비 요약」 카드 — 이야기 글 목록(광장 피드·방) 바로 위 한 장(#tk-rvs).
 * 규칙은 ./talk-ravi-summary.ts(순수 조각)에 있다. 여기는 「마지막으로 본 때」 기억·그리기·누르기만.
 *
 * · 「마지막으로 본 때」 = 이 컴퓨터 localStorage(방마다 가장 새 글 시각 하나). 방을 열면 그때의 값으로 「새 글」을 세고,
 *   곧바로 지금 가장 새 글 시각을 적어 둔다(다음에 열 때의 기준). 처음 여는 방은 기준이 없어 카드를 띄우지 않는다.
 * · 새 공개 글(남의 것) 5개 이상일 때만 카드. 누를 때만 라비를 부른다(자동으로 칸을 쓰지 않는다). 닫으면 이번 방문 동안 숨김.
 * · 라비가 잠들어 있거나(AI 없음) 앱이 잠겨 있으면 숨김.
 * · 「글 보기」 = 그 글로 스크롤·잠깐 강조. 「라비와 답 정하기」 = 1단계 판을 그 글 아래에 바로 연다. 자동 전송 없음.
 */
import { newestAt, newPublicPosts, parseSummary, shouldOfferSummary, summaryRequest, type SummaryPost, type SummaryRef, type SummaryTodo } from "./talk-ravi-summary";

export const SEEN_KEY = "rv-talk-seen-v1";
const SEEN_KEEP = 200;
const AWAY_MS = 15 * 60_000;

export type SummaryDeps = {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  provider: () => string | null;
  lang: () => string;
  t: (s: string) => string;
  tf: (s: string, ...v: unknown[]) => string;
  errText: (e: unknown) => string;
  me: () => string;
  locked: () => boolean;
  /** 이름표(우리 쪽에서만 쓴다 — 라비에게는 A·B·C 만 간다). */
  name: (pubkey: string) => string;
  /** 「1칸 · 오늘 M칸 남음」(라비+ 가 아니면 빈 글). */
  cost: () => string;
  /** 라비를 한 번 부른 뒤(칸 표시를 줄인다). */
  spent: () => void;
  /** 그 글로 스크롤·강조. 지금 목록에 없으면 false. */
  showPost: (id: string) => boolean;
  /** 1단계 「라비와 답 정하기」를 그 글 아래에 연다. 못 열면 false. */
  discuss: (id: string, text: string) => boolean;
  store?: Pick<Storage, "getItem" | "setItem">;
};

type Visit = {
  key: string;
  baseline: number | null;
  posts: SummaryPost[];
  dismissed: boolean;
  phase: "offer" | "loading" | "done" | "error";
  todo: SummaryTodo[];
  news: string[];
  refs: SummaryRef[];
  error?: string;
  note?: { id: string; text: string };
};

const ICON = `<svg class="rvs-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 5h14M5 10h14M5 15h8"/><path d="M17.5 14l1 2.2 2.2 1-2.2 1-1 2.3-1-2.3-2.3-1 2.3-1z"/></svg>`;
const CLOSE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`;
const WARN = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9.5 17h-19z"/><path d="M12 10v4.5M12 17.5v.01"/></svg>`;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

function readSeen(store: SummaryDeps["store"]): Record<string, number> {
  try { const v = JSON.parse(store?.getItem(SEEN_KEY) || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}
function writeSeen(store: SummaryDeps["store"], key: string, at: number) {
  try {
    const all = readSeen(store);
    if ((all[key] ?? 0) >= at) return;
    delete all[key];
    all[key] = at;
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - SEEN_KEEP))) delete all[k];
    store?.setItem(SEEN_KEY, JSON.stringify(all));
  } catch { /* 저장 못 하면 다음에 카드가 안 뜰 뿐 */ }
}

export function createRaviSummary(d: SummaryDeps) {
  const store = d.store ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  let visit: Visit | null = null, lastUpdate = 0;
  let el: HTMLElement | null = null;
  const tx = (s: string) => esc(d.t(s));

  const host = () => (el && el.isConnected ? el : (el = document.getElementById("tk-rvs")));

  /** 글 목록을 그린 뒤 부른다. key = 방 id(광장은 "feed"). list = 화면에 그린 글(안 보기 한 사람 뺀 것). */
  function update(key: string, list: readonly SummaryPost[]) {
    const me = d.me();
    // 같은 방이라도 한동안(15분) 글 목록을 안 그렸으면 자리를 비웠던 것 — 새 방문으로 다시 센다(닫은 카드도 다시 셀 수 있게).
    const away = Date.now() - lastUpdate > AWAY_MS && visit?.phase !== "loading";
    lastUpdate = Date.now();
    if (!visit || visit.key !== key || away) {
      const seen = readSeen(store)[key];
      visit = { key, baseline: typeof seen === "number" ? seen : null, posts: [], dismissed: false, phase: "offer", todo: [], news: [], refs: [] };
    }
    // 이번 방문 동안 새로 들어온 글도 센다(기준은 방에 들어올 때의 값 그대로). 정리 중·정리 뒤에는 묶음을 바꾸지 않는다.
    if (visit.phase === "offer") visit.posts = newPublicPosts(list, me, visit.baseline);
    const top = newestAt(list);
    if (top > 0) writeSeen(store, key, top);
    paint();
  }

  function hide() {
    const h = host();
    if (h) { h.hidden = true; h.innerHTML = ""; }
  }
  /** 쪽지를 열었거나 글이 없을 때 — 카드를 치운다(방문 기록은 그대로). */
  function leave() { visit = null; hide(); }

  async function run() {
    const v = visit;
    if (!v || v.phase === "loading") return;
    const provider = d.provider();
    if (!provider || d.locked()) { paint(); return; }
    let req;
    try { req = summaryRequest(v.posts, d.me(), d.lang()); }
    catch (e) { v.phase = "error"; v.error = e instanceof Error ? e.message : String(e); paint(); return; }
    v.phase = "loading"; v.error = undefined; v.refs = req.refs;
    paint();
    let raw: string | null = null, failed = "";
    try {
      // 보내는 것: 공개 글 본문 + A·B·C 이름표 + 안내뿐(talk-ravi-summary.ts). 1단계와 같은 길(라비+ 먼저 · 하루 한도 공유).
      raw = String((await d.invoke<string>("talk_ravi_reply", { provider, system: req.system, input: req.input })) ?? "");
      d.spent();
    } catch (e) { failed = d.errText(e); }
    if (visit !== v) return; // 그 사이 다른 방으로 갔다
    if (raw === null) { v.phase = "error"; v.error = failed || "라비 정리를 읽지 못했어요. 잠시 뒤 다시 해 주세요."; paint(); return; }
    const parsed = parseSummary(raw, req.refs);
    if (!parsed.ok) {
      v.phase = "error";
      v.error = parsed.reason === "unsafe" ? "라비가 안전하게 정리하지 못했어요. 글을 직접 읽어 주세요." : "라비 정리를 읽지 못했어요. 잠시 뒤 다시 해 주세요.";
    } else { v.phase = "done"; v.todo = parsed.todo; v.news = parsed.news; }
    paint();
  }

  function html(v: Visit): string {
    const n = v.posts.length;
    const cost = d.cost();
    const head = `<div class="rvs-head">${ICON}<strong>${esc(d.tf("새 글 {0}개 — 라비가 정리해 줄까요?", n))}</strong>` +
      `<button type="button" class="rvs-x" data-rvs-close aria-label="${tx("닫기")}" title="${tx("닫기")}">${CLOSE}</button></div>`;
    const go = (label: string) => `<div class="rvs-row"><button type="button" class="primary" data-rvs-go>${tx(label)}</button>` +
      (cost ? `<span class="rvs-cost">${esc(cost)}</span>` : "") + `</div>`;
    if (v.phase === "offer") return head + `<p class="rvs-note">${tx("공개 글만 라비에게 보내요. 친구만·나만 글과 쪽지는 보내지 않아요.")}</p>` + go("정리 받기");
    if (v.phase === "loading") return head + `<p class="rvs-wait" role="status">${tx("라비가 정리하는 중…")}</p>`;
    if (v.phase === "error") return head + `<p class="rvs-err" role="alert">${esc(d.t(v.error || "라비 정리를 읽지 못했어요. 잠시 뒤 다시 해 주세요."))}</p>` + go("다시 해 보기");
    const todo = v.todo.length
      ? `<ol class="rvs-todo">${v.todo.map((x) => {
          const ref = v.refs[x.n - 1];
          const who = ref ? d.name(ref.pubkey) : "";
          const note = v.note && v.note.id === x.id ? `<p class="rvs-ok" role="status">${tx(v.note.text)}</p>` : "";
          return `<li class="rvs-item">` +
            `<p class="rvs-line">${who ? `<span class="rvs-who" translate="no">${esc(who)}</span> · ` : ""}<span translate="no">${esc(x.text)}</span></p>` +
            (x.money ? `<p class="rvs-money">${WARN}<span>${tx("돈 이야기 — 직접 확인하세요")}</span></p>` : "") +
            `<div class="rvs-row"><button type="button" class="ghost" data-rvs-show="${esc(x.id)}">${tx("글 보기")}</button>` +
            `<button type="button" class="ghost" data-rvs-discuss="${esc(x.id)}">${tx("라비와 답 정하기")}</button></div>${note}</li>`;
        }).join("")}</ol>`
      : `<p class="rvs-note">${tx("답해야 할 글은 없었어요.")}</p>`;
    const news = v.news.length ? `<h4 class="rvs-sub">${tx("그 밖의 소식")}</h4><ul class="rvs-news">${v.news.map((x) => `<li translate="no">${esc(x)}</li>`).join("")}</ul>` : "";
    return `<div class="rvs-head">${ICON}<strong>${esc(d.tf("라비가 새 글 {0}개를 정리했어요", v.refs.length || n))}</strong>` +
      `<button type="button" class="rvs-x" data-rvs-close aria-label="${tx("닫기")}" title="${tx("닫기")}">${CLOSE}</button></div>` +
      `<h4 class="rvs-sub">${tx("답해야 할 것")}</h4>${todo}${news}` +
      `<p class="rvs-note">${tx("라비가 쓴 요약이에요. 답은 내가 직접 보내요.")}</p>`;
  }

  function paint() {
    const h = host();
    if (!h) return;
    const v = visit;
    const show = !!v && !v.dismissed && !d.locked() && !!d.provider() && (v.phase !== "offer" || shouldOfferSummary(v.posts.length));
    if (!show) { hide(); return; }
    h.hidden = false;
    h.innerHTML = html(v!);
    h.onclick = (ev) => {
      const t = ev.target as HTMLElement;
      const cur = visit;
      if (!cur) return;
      if (t.closest("[data-rvs-close]")) { cur.dismissed = true; hide(); return; }
      if (t.closest("[data-rvs-go]")) { void run(); return; }
      const s = t.closest<HTMLElement>("[data-rvs-show]");
      if (s) { const id = String(s.dataset.rvsShow || ""); cur.note = d.showPost(id) ? undefined : { id, text: "이 글을 지금 목록에서 찾지 못했어요." }; paint(); return; }
      const q = t.closest<HTMLElement>("[data-rvs-discuss]");
      if (q) {
        const id = String(q.dataset.rvsDiscuss || "");
        const ref = cur.refs.find((r) => r.id === id);
        cur.note = ref && d.discuss(id, ref.text) ? undefined : { id, text: "이 글을 지금 목록에서 찾지 못했어요." };
        paint();
      }
    };
  }

  return { update, leave, paint, state: () => visit };
}
