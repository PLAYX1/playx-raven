/**
 * 12-17 별빛 겉모습(데스크탑) — 폰·웹 지갑의 하늘 머리를 여기에도. 그림만 그린다: 돈·서명·노드·지갑 명령을 부르지 않는다.
 *   · 하늘은 두 곳뿐: 이야기 목록 머리(#tk-sky) · 라비 대화 첫 화면(#ravi-sky, 내가 말하기 전까지). 지갑·보내기·잠금에는 없다.
 *   · 장면은 날짜로만 고른다(src/season/season.ts — 폰과 같은 파일). 위치·날씨를 읽지 않는다. 네트워크 없음.
 *   · 고른 값 하나만 이 컴퓨터에 남는다(설정 「화면」 카드). 끄면 맑은 하늘 — 떨어지는 것·계절 옷 없음.
 *   · 움직임: 30fps 캔버스 한 장. 창이 숨거나 하늘이 안 보이면 멈춘다. 움직임 줄이기면 멈춘 한 장.
 */
import { t, lang } from "./i18n";
import { helloOfHour, parseSeason, sceneFor, SCENE_IDS, SCENES, SEASON_KEY, type Fall, type Scene, type SeasonChoice } from "./season/season";
import { fallCount, SPARK_COLORS } from "./season/fall";
import { WEAR } from "./season/wear";

const SVG = "http://www.w3.org/2000/svg";
const el = (tag: string, cls: string) => { const n = document.createElement(tag); n.className = cls; return n; };
let choice: SeasonChoice = "auto";
const read = (): SeasonChoice => { try { return parseSeason(localStorage.getItem(SEASON_KEY)); } catch { return "auto"; } };

/** 라비(430×602) + 계절 옷(같은 자리 다각형). */
function bird(scene: Scene): HTMLElement {
  const box = el("span", "sl-bird"), img = document.createElement("img");
  img.src = "/ravi/star.webp"; img.alt = ""; img.draggable = false; box.append(img);
  if (scene.wear.length) {
    const svg = document.createElementNS(SVG, "svg"); svg.setAttribute("viewBox", "0 0 430 602");
    for (const id of scene.wear) for (const [points, fill] of WEAR[id]) { const p = document.createElementNS(SVG, "polygon"); p.setAttribute("points", points); p.setAttribute("fill", fill); svg.append(p); }
    box.append(svg);
  }
  return box;
}

type Dot = { x: number; y: number; r: number; v: number; s: number; u?: number; life?: number; c?: string };
/** 눈·비·꽃잎·불꽃. 돌려주는 함수를 부르면 멈추고 치운다. */
function falling(canvas: HTMLCanvasElement, kind: Exclude<Fall, null>): () => void {
  const g = canvas.getContext("2d"); if (!g) return () => {};
  const calm = matchMedia("(prefers-reduced-motion: reduce)"), R = Math.random;
  let frame = 0, last = 0, w = 0, h = 0, seen = false, dots: Dot[] = [];
  const make = (top: boolean): Dot => kind === "snow" ? { x: R() * w, y: top ? -8 : R() * h, r: 1.3 + R() * 2.4, v: 12 + R() * 22, s: R() * 6 }
    : kind === "rain" ? { x: R() * (w + 40), y: top ? -20 : R() * h, r: 8 + R() * 9, v: 320 + R() * 160, s: 0 }
      : { x: R() * w, y: top ? -10 : R() * h, r: 3.5 + R() * 3.5, v: 16 + R() * 18, s: R() * 6 };
  const fit = () => {
    const b = canvas.getBoundingClientRect(), k = Math.min(2, devicePixelRatio || 1); w = b.width; h = b.height;
    canvas.width = Math.round(w * k); canvas.height = Math.round(h * k); g.setTransform(k, 0, 0, k, 0, 0);
    dots = kind === "spark" ? [] : Array.from({ length: fallCount(kind, w, h) }, () => make(false));
  };
  const draw = (now: number, dt: number) => {
    g.clearRect(0, 0, w, h);
    if (kind === "spark") {
      if (dots.length < 80 && R() < 0.045) { const x = w * (0.15 + R() * 0.7), y = h * (0.15 + R() * 0.4), c = SPARK_COLORS[Math.floor(R() * SPARK_COLORS.length)]; for (let i = 0; i < 20; i++) { const a = i / 20 * 6.283, v = 22 + R() * 30; dots.push({ x, y, r: 1.7, v: Math.sin(a) * v, u: Math.cos(a) * v, s: 0, life: 1, c }); } }
      dots = dots.filter((d) => (d.life = (d.life ?? 0) - dt * 0.75) > 0);
      for (const d of dots) { d.x += (d.u ?? 0) * dt; d.y += d.v * dt; d.v += 20 * dt; g.globalAlpha = d.life ?? 0; g.fillStyle = d.c ?? "#fff"; g.beginPath(); g.arc(d.x, d.y, d.r, 0, 7); g.fill(); }
      g.globalAlpha = 1; return;
    }
    dots.forEach((d, i) => {
      d.y += d.v * dt; d.x += kind === "rain" ? -d.v * dt * 0.16 : Math.sin(now / 900 + d.s) * dt * (kind === "petal" ? 26 : 11);
      if (d.y > h + 12) d = dots[i] = make(true);
      if (kind === "rain") { g.globalAlpha = 0.4; g.strokeStyle = "#d5e6ff"; g.lineWidth = 1.2; g.beginPath(); g.moveTo(d.x, d.y); g.lineTo(d.x - d.r * 0.16, d.y + d.r); g.stroke(); }
      else if (kind === "snow") { g.globalAlpha = 0.5 + d.r / 10; g.fillStyle = "#fff"; g.beginPath(); g.arc(d.x, d.y, d.r, 0, 7); g.fill(); }
      else { g.globalAlpha = 0.85; g.save(); g.translate(d.x, d.y); g.rotate(d.s + now / 1400); g.fillStyle = i % 2 ? "#ffc2d8" : "#ffe3ee"; g.beginPath(); g.ellipse(0, 0, d.r, d.r * 0.55, 0, 0, 7); g.fill(); g.restore(); }
    });
    g.globalAlpha = 1;
  };
  const loop = (now: number) => { frame = requestAnimationFrame(loop); if (now - last < 32) return; const dt = Math.min(0.06, (now - last) / 1000); last = now; draw(now, dt); };
  const play = () => { cancelAnimationFrame(frame); frame = 0; if (!calm.matches && seen && !document.hidden) { last = performance.now(); frame = requestAnimationFrame(loop); } };
  const size = new ResizeObserver(() => { fit(); draw(0, 0); }); size.observe(canvas);
  const look = new IntersectionObserver((list) => { seen = list.some((e) => e.isIntersecting); play(); }); look.observe(canvas);
  document.addEventListener("visibilitychange", play); calm.addEventListener("change", play);
  return () => { cancelAnimationFrame(frame); size.disconnect(); look.disconnect(); document.removeEventListener("visibilitychange", play); calm.removeEventListener("change", play); };
}

const stops = new Map<HTMLElement, () => void>();
let painted = "";
function paint(force = false) {
  const now = new Date(), id = sceneFor(choice, now, lang), scene = SCENES[id];
  const hello = t(scene.hello || helloOfHour(now.getHours())), sub = scene.sub ? t(scene.sub) : "";
  const key = [id, hello, sub].join("|");
  if (!force && key === painted) return;
  painted = key;
  for (const sky of document.querySelectorAll<HTMLElement>(".sl-sky")) {
    stops.get(sky)?.(); stops.delete(sky);
    sky.dataset.scene = id; sky.replaceChildren();
    sky.append(el("span", "sl-tint"));
    if (scene.moon) sky.append(el("span", "sl-moon"));
    if (scene.lights) { const row = el("span", "sl-lights"); for (let i = 0; i < 9; i++) row.append(el("i", "")); sky.append(row); }
    sky.append(bird(scene));
    if (scene.fall) { const c = document.createElement("canvas"); c.className = "sl-fall"; sky.append(c); stops.set(sky, falling(c, scene.fall)); }
    const words = el("span", "sl-words"), b = el("b", ""); b.textContent = hello; words.append(b);
    if (sub) { const s = el("span", ""); s.textContent = sub; words.append(s); }
    // 번역은 위에서 끝났다 — 화면 번역기가 다시 건드리지 않게.
    words.setAttribute("translate", "no"); sky.append(words);
  }
}

/** 라비 대화 글이 칸을 넘치면 하늘이 비켜 난다(첫 안내를 가리거나 자르지 않게). 대화를 비우면 돌아온다. */
function yieldToChat(sky: HTMLElement) {
  const log = document.getElementById("chat-log"); if (!log) return;
  const check = () => {
    if (!log.childElementCount) { delete sky.dataset.full; return; }
    if (log.clientHeight > 0 && sky.offsetHeight > 0 && log.scrollHeight > log.clientHeight + 4) sky.dataset.full = "1";
  };
  new MutationObserver(check).observe(log, { childList: true, subtree: true, characterData: true });
  new ResizeObserver(check).observe(log);
}

/** 설정 「화면」 카드의 고르기. */
function settingsRow() {
  const card = document.querySelector("#page-settings .rv-view-card");
  if (!card || document.getElementById("sl-season")) return;
  const label = document.createElement("label"); label.htmlFor = "sl-season"; label.textContent = "날씨와 특별한 날";
  const select = document.createElement("select"); select.id = "sl-season";
  for (const [value, name] of [["auto", "저절로"], ...SCENE_IDS.map((x) => [x, SCENES[x].name]), ["off", "끄기"]]) { const o = document.createElement("option"); o.value = value; o.textContent = name; select.append(o); }
  select.value = choice;
  select.onchange = () => { choice = parseSeason(select.value); try { localStorage.setItem(SEASON_KEY, choice); } catch { /* 이번 실행만 */ } paint(true); };
  const note = el("p", "sl-note"); note.textContent = "「저절로」는 날짜에 맞춰 바뀌어요. 내 위치나 진짜 날씨는 보지 않아요.";
  card.append(label, select, note);
}

export function startStarlight() {
  choice = read();
  const sky = (id: string) => { const n = el("div", "sl-sky"); n.id = id; n.setAttribute("aria-hidden", "true"); return n; };
  document.querySelector("#page-talk .rooms")?.prepend(sky("tk-sky"));
  const chatSky = sky("ravi-sky");
  document.querySelector("#ravi-panel > .ravi-panel-head")?.after(chatSky); yieldToChat(chatSky);
  settingsRow();
  paint();
  // 날짜·때가 바뀌면 창을 다시 볼 때 바뀐다(시계를 돌리지 않는다). 말을 바꾸면 화면이 다시 그려질 때 함께.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) paint(); });
  window.addEventListener("focus", () => paint());
  new MutationObserver(() => paint()).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
}
