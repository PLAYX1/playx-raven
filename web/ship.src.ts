/**
 * 폰으로 송장 찍기(/ship) — 데스크탑이 띄운 QR 로 열린다. 서버 쪽은 src-tauri/src/ship_box.rs.
 *
 * 흐름: 맨 위에 「지금 이 상자는 누구 것」이 크게 보인다 → 바코드를 비추면 삑 소리와 함께 다음 사람으로 넘어간다 → 마지막에 한 번에 넣는다.
 * 🔴 이름은 이 화면 메모리에만 있다. 새로 고쳐도 남기는 것은 「주문 → 송장번호」뿐이다(탭을 닫으면 사라진다).
 * 🔴 손님이 적은 글은 전부 esc 를 거친다.
 */
// 부품 하나씩 부른다 — 통째로 부르면 QR·PDF417 까지 딸려 와 네 배가 된다.
import BinaryBitmap from "@zxing/library/esm/core/BinaryBitmap";
import HybridBinarizer from "@zxing/library/esm/core/common/HybridBinarizer";
import DecodeHintType from "@zxing/library/esm/core/DecodeHintType";
import BarcodeFormat from "@zxing/library/esm/core/BarcodeFormat";
import { HTMLCanvasElementLuminanceSource } from "@zxing/library/esm/browser/HTMLCanvasElementLuminanceSource";
import Code128Reader from "@zxing/library/esm/core/oned/Code128Reader";
import ITFReader from "@zxing/library/esm/core/oned/ITFReader";
import Code39Reader from "@zxing/library/esm/core/oned/Code39Reader";
import CodaBarReader from "@zxing/library/esm/core/oned/CodaBarReader";
import { SHIP_COPY } from "../src/ship-copy";
import { carrierFor, samePerson, type WaitOrder } from "../src/ship-fill";
import { failText, mountBulk, rememberCarrier, rememberedCarrier, who, type ShipAnswer, type ShipRow } from "../src/ship-preview";

const LANG = ({ en: 0, ja: 1, zh: 2 } as Record<string, number>)[(navigator.language || "ko").slice(0, 2)] ?? (/^ko/i.test(navigator.language || "ko") ? -1 : 0);
document.documentElement.lang = LANG < 0 ? "ko" : ["en", "ja", "zh"][LANG];
const t = (s: string) => (LANG < 0 ? s : SHIP_COPY[s]?.[LANG] ?? s);
const tf = (s: string, ...v: unknown[]) => t(s).replace(/\{(\d)\}/g, (_, i) => String(v[+i] ?? ""));
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const app = document.getElementById("app")!;
const seal = (window as any).RVShopSeal as { connection: () => { token: string; desk: string }; sealedFetch: (path: string, o: RequestInit, c: unknown, send: typeof fetch) => Promise<Response> };

class Away extends Error {}
class Closed extends Error {}
let creds: { token: string; desk: string } | null = null;
async function ask(path: string, body?: unknown): Promise<any> {
  let shut = false, r: Response;
  try {
    r = await seal.sealedFetch(path, body ? { method: "POST", body: JSON.stringify(body) } : {}, creds, async (_u, init) => { const x = await fetch("/ship/box", init); if (x.status === 404) shut = true; return x; });
  } catch { throw shut ? new Closed() : new Away(); }
  const v = await r.json().catch(() => ({}));
  if (r.status === 404) throw new Closed();
  if (v.code === "SEAL_CLOCK") throw new Error(t("폰의 시계가 맞지 않아요. 시간을 자동으로 맞춘 뒤 다시 열어 주세요."));
  if (!r.ok) throw v.error ? new Error(String(v.error)) : new Away();
  return v;
}

let orders: WaitOrder[] = [], carriers: string[] = [], carrier = "", at = "", mode: "cam" | "bulk" = "cam";
/** 찍은 순서대로. */
let got: ShipRow[] = [];
const KEEP = () => "rv-ship:" + (creds?.token.slice(0, 16) || "");
const keep = () => { try { sessionStorage.setItem(KEEP(), JSON.stringify(got)); } catch { /* 저장 못 하는 창 */ } };
const has = (id: string) => got.some((g) => g.order === id);
const next = (from = "") => { const i = orders.findIndex((o) => o.order === from), ring = [...orders.slice(i + 1), ...orders.slice(0, i + 1)]; return ring.find((o) => !has(o.order) && o.order !== from)?.order || (from && !has(from) ? from : ""); };
const person = (id: string) => orders.find((o) => o.order === id);

function closed() {
  stop();
  app.innerHTML = `<div class="warnbox" role="alert">${esc(t("이 화면은 닫혔어요. 컴퓨터에서 「폰으로 송장 찍기」를 다시 눌러 새 QR을 찍어 주세요."))}</div>`;
}
const wrong = (e: unknown) => (e instanceof Away ? t("컴퓨터에 닿지 못했어요. 찍은 송장은 그대로 있어요. 잠시 뒤 다시 눌러 주세요.") : e instanceof Error ? e.message : String(e));

let saying = ["", ""];
const say = (text: string, tone = "") => { saying = [text, tone]; const el = document.getElementById("say"); if (el) { el.textContent = text; el.className = "say " + tone; } };

function draw() {
  if (mode === "bulk") return;
  const o = person(at), last = got[got.length - 1], sameBox = !!o && !!last && samePerson(orders, at).includes(last.order);
  const head = document.getElementById("head")!, list = document.getElementById("list")!, foot = document.getElementById("foot")!;
  head.innerHTML = !orders.length ? `<div class="card">${esc(t("보낼 곳이 없어요. 주문이 들어오면 여기에 보여요."))}</div>`
    : `<div class="card">${o ? `<div class="meta" style="margin-top:0">${esc(t("이 상자의 송장을 찍으세요"))}</div><div class="now">${esc(o.name)}</div>
      <div>${esc((o.items || []).map((i) => `${i.name || ""} × ${i.qty ?? 1}`).join(", "))}${o.phone ? ` · ${esc(tf("전화 끝 {0}", o.phone))}` : ""}</div>
      <div class="row">${sameBox ? `<button data-a="same">${esc(t("앞 상자에 같이 담았어요"))}</button>` : ""}<button data-a="skip">${esc(t("건너뛰기"))}</button>${last ? `<button data-a="undo">${esc(t("방금 찍은 것 취소"))}</button>` : ""}</div>
      <div class="row"><select id="pick" aria-label="${esc(t("다른 상자 고르기"))}"><option value="">${esc(t("다른 상자 고르기"))}</option>${orders.filter((x) => !has(x.order) && x.order !== at).map((x) => `<option value="${esc(x.order)}">${esc(who(x))}${x.phone ? " · " + esc(x.phone) : ""}</option>`).join("")}</select></div>`
      : `<b>${esc(t("모두 찍었어요. 아래 단추를 눌러 컴퓨터에 넣어 주세요."))}</b>${last ? `<div class="row"><button data-a="undo">${esc(t("방금 찍은 것 취소"))}</button></div>` : ""}`}</div>`;
  document.getElementById("count")!.textContent = tf("보낼 곳 {0} · 찍은 송장 {1}", orders.length, got.length);
  list.innerHTML = got.length ? `<div class="card"><b>${esc(t("찍은 송장"))}</b>${[...new Set(got.map((g) => g.number))].reverse().map((n) => { const g = got.filter((x) => x.number === n); return `<div class="got"><span><b>${esc([...new Set(g.map((x) => person(x.order)?.name || ""))].join(", "))}</b>${g.length > 1 ? ` · ${esc(t("한 상자"))} ${g.length}` : ""}<br>${esc(g[0].carrier)} ${esc(n)}</span><button data-del="${esc(n)}">${esc(t("지우기"))}</button></div>`; }).join("")}</div>` : "";
  foot.hidden = !got.length;
  foot.innerHTML = `<button class="go" data-a="save">${esc(tf("컴퓨터에 {0}건 넣기", got.length))}</button>`;
  const pick = document.getElementById("pick") as HTMLSelectElement | null;
  if (pick) pick.onchange = () => { if (pick.value) { at = pick.value; draw(); } };
}

let sound: AudioContext | null = null;
function beep(good: boolean) {
  try { navigator.vibrate?.(good ? 60 : [80, 60, 80]); } catch { /* 아이폰은 진동 없음 */ }
  if (!sound || sound.state !== "running") return;
  const o = sound.createOscillator(), g = sound.createGain(), s = sound.currentTime;
  o.frequency.value = good ? 1040 : 240; g.gain.setValueAtTime(0.18, s); g.gain.exponentialRampToValueAtTime(0.001, s + 0.16);
  o.connect(g).connect(sound.destination); o.start(s); o.stop(s + 0.17);
}
const wake = () => { try { sound ??= new AudioContext(); void sound.resume(); } catch { /* 소리 없는 기기 */ } };

let refused = "";
/** 읽은 번호 하나. 같은 송장을 계속 비추고 있어도 다음 사람에게 넣지 않는다. */
function take(number: string, byHand = false): boolean {
  const used = got.find((g) => g.number === number);
  if (used) { if (refused !== number || byHand) { refused = number; if (byHand || used !== got[got.length - 1]) { say(tf("이미 찍은 송장이에요 · {0}", person(used.order)?.name || ""), "bad"); beep(false); } } return false; }
  if (!at) return false;
  refused = "";
  const o = person(at)!, c = carrierFor(number, carrier);
  got.push({ order: at, carrier: carriers.includes(c) ? c : carrier, number }); keep();
  say(tf("찍었어요 · {0}", `${o.name} · ${c} ${number}`), "good"); beep(true);
  const cam = document.getElementById("cam"); cam?.classList.add("hit"); setTimeout(() => cam?.classList.remove("hit"), 500);
  at = next(at); draw();
  return true;
}

// ── 바코드 읽기 ──
const WANT = ["code_128", "itf", "code_39", "codabar"];
const hints = new Map<DecodeHintType, unknown>([[DecodeHintType.TRY_HARDER, true]]);
const READERS = [new Code128Reader(), new ITFReader(), new Code39Reader(), new CodaBarReader()];
/** 송장으로 보이는 것만. 물건 상자의 바코드(EAN·ITF-14)와 글자 섞인 코드는 버린다. */
const waybill = (raw: string, itf: boolean) => { const d = raw.replace(/^[ABCD]|[ABCD]$/gi, "").replace(/[-\s]/g, ""); return /^\d{10,14}$/.test(d) && !(itf && d.length === 14) ? d : ""; };
let native: { detect: (s: CanvasImageSource) => Promise<{ rawValue: string; format: string }[]> } | null = null;
const ready = (async () => { try { const B = (window as any).BarcodeDetector; if (B && ((await B.getSupportedFormats()) as string[]).includes("code_128")) native = new B({ formats: WANT }); } catch { native = null; } })();
async function decode(c: HTMLCanvasElement): Promise<string> {
  await ready;
  if (native) { try { for (const r of await native.detect(c)) { const w = waybill(r.rawValue, r.format === "itf"); if (w) return w; } return ""; } catch { native = null; } }
  const map = new BinaryBitmap(new HybridBinarizer(new HTMLCanvasElementLuminanceSource(c)));
  for (const reader of READERS) try { const r = reader.decode(map, hints as any), w = waybill(r.getText(), r.getBarcodeFormat() === BarcodeFormat.ITF); if (w) return w; } catch { /* 다음 모양 */ }
  return "";
}
let stream: MediaStream | null = null, turn = 0;
function stop() { turn++; stream?.getTracks().forEach((x) => x.stop()); stream = null; }
async function camera() {
  stop(); wake();
  const mine = turn, video = document.getElementById("video") as HTMLVideoElement, on = document.getElementById("camon")!;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    if (mine !== turn) { s.getTracks().forEach((x) => x.stop()); return; }
    stream = s; video.srcObject = s; await video.play(); on.hidden = true;
  } catch { on.hidden = false; document.getElementById("ways")!.hidden = false; say(t("카메라를 열지 못했어요. 「사진으로 찍기」를 눌러도 돼요."), "bad"); return; }
  const c = document.createElement("canvas"), g = c.getContext("2d", { willReadFrequently: true })!;
  let before = "", idle = 0;
  while (mine === turn) {
    await new Promise((r) => setTimeout(r, idle++ > 400 ? 260 : 110));
    if (mine !== turn) return;
    if (document.hidden || !at || video.videoWidth < 2) continue;
    // 화면에 보이는 네모(가운데 띠)만 읽는다 — 옆 상자의 바코드를 집지 않게.
    const vw = video.videoWidth, vh = video.videoHeight, k = Math.min(vw / 4, vh / 3), w = k * 4 * 0.9, h = k * 3 * 0.4;
    c.width = Math.min(1280, Math.round(w)); c.height = Math.round((c.width * h) / w);
    g.drawImage(video, (vw - w) / 2, (vh - h) / 2, w, h, 0, 0, c.width, c.height);
    const n = await decode(c);
    if (mine !== turn) return;
    // 같은 번호를 연달아 두 번 읽어야 믿는다.
    if (n && n === before) { if (take(n)) idle = 0; before = ""; } else before = n;
  }
}
async function photo(f: File) {
  try {
    const img = await createImageBitmap(f), c = document.createElement("canvas"), g = c.getContext("2d", { willReadFrequently: true })!;
    const k = Math.min(1, 2000 / Math.max(img.width, img.height)), w = Math.round(img.width * k), h = Math.round(img.height * k);
    for (const turnBy of [0, 1]) {
      c.width = turnBy ? h : w; c.height = turnBy ? w : h;
      if (turnBy) { g.translate(h, 0); g.rotate(Math.PI / 2); }
      g.drawImage(img, 0, 0, w, h);
      const n = await decode(c);
      if (n) { take(n, true); return; }
    }
  } catch { /* 아래에서 같은 말로 알린다 */ }
  say(t("사진에서 송장 바코드를 찾지 못했어요. 바코드를 크게, 흔들리지 않게 찍어 주세요."), "bad"); beep(false);
}

async function load() { const v = await ask("/api/ship-box/list"); orders = v.orders; carriers = v.carriers; const live = new Set(orders.map((o) => o.order)); got = got.filter((g) => live.has(g.order)); keep(); if (!at || !person(at) || has(at)) at = next(); }

function shell() {
  app.innerHTML = `<h1>${esc(t("송장 찍기"))}</h1><div class="meta" id="count"></div>
    <div id="camview"><div id="head"></div>
      <div class="cam" id="cam"><video id="video" playsinline muted></video><i></i><button id="camon">${esc(t("카메라 켜기"))}</button></div>
      <div class="say" id="say" role="status" aria-live="assertive"></div>
      <div class="row"><select id="carrier" aria-label="${esc(t("택배사"))}">${carriers.map((c) => `<option ${c === carrier ? "selected" : ""}>${esc(c)}</option>`).join("")}</select><button data-a="more" aria-controls="ways" aria-expanded="false">${esc(t("다른 방법으로 넣기"))}</button></div>
      <div class="row" id="ways" hidden><button data-a="photo">${esc(t("사진으로 찍기"))}</button><button data-a="type">${esc(t("번호 직접 적기"))}</button><button data-a="bulk">${esc(t("엑셀·문자로 넣기"))}</button></div>
      <input type="file" id="shot" accept="image/*" capture="environment" hidden>
      <form id="hand" class="row" hidden><input id="handn" inputmode="numeric" autocomplete="off" style="flex:1;min-width:0"><button>${esc(t("넣기"))}</button></form>
      <div id="list"></div></div>
    <div id="bulkview" hidden><button data-a="back">${esc(t("카메라로 돌아가기"))}</button><div class="card" id="bulk"></div></div>
    <div class="foot" id="foot" hidden></div>`;
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  $("camon").onclick = () => void camera();
  $<HTMLSelectElement>("carrier").onchange = (e) => { carrier = (e.target as HTMLSelectElement).value; rememberCarrier(carrier); };
  $<HTMLInputElement>("shot").onchange = (e) => { const el = e.target as HTMLInputElement, f = el.files?.[0]; el.value = ""; if (f) void photo(f); };
  $<HTMLFormElement>("hand").onsubmit = (e) => { e.preventDefault(); const el = $<HTMLInputElement>("handn"), n = el.value.replace(/\D/g, ""); if (!/^\d{10,14}$/.test(n)) { say(t("송장번호는 숫자 10~14자리예요."), "bad"); return; } if (take(n, true)) el.value = ""; };
  app.onclick = async (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>("button[data-a],button[data-del]");
    if (!b) return;
    wake();
    if (b.dataset.del) { got = got.filter((g) => g.number !== b.dataset.del); refused = ""; keep(); if (!at) at = next(); draw(); return; }
    switch (b.dataset.a) {
      case "skip": at = next(at); draw(); break;
      case "undo": { const g = got.pop(); if (g) { at = g.order; refused = g.number; say(""); keep(); draw(); } break; }
      case "same": { const g = got[got.length - 1]; if (g && at) { got.push({ ...g, order: at }); keep(); at = next(at); beep(true); draw(); } break; }
      case "more": { const w = $("ways"); w.hidden = !w.hidden; b.setAttribute("aria-expanded", String(!w.hidden)); break; }
      case "photo": $("shot").click(); break;
      case "type": { const f = $("hand"); f.hidden = !f.hidden; if (!f.hidden) $("handn").focus(); break; }
      case "bulk": case "back": {
        mode = b.dataset.a === "bulk" ? "bulk" : "cam";
        $("camview").hidden = mode === "bulk"; $("bulkview").hidden = mode !== "bulk"; $("foot").hidden = mode === "bulk" || !got.length;
        if (mode === "bulk") { stop(); $("camon").hidden = false; bulk($("bulk")); } else { try { await load(); } catch (x) { if (x instanceof Closed) return closed(); } draw(); void camera(); }
        break;
      }
      case "save": {
        b.disabled = true;
        try { const a: ShipAnswer = await ask("/api/ship-box/set", { rows: got }); got = got.filter((g) => !a.done.includes(g.order)); at = ""; keep(); await load().catch(() => { orders = orders.filter((o) => !a.done.includes(o.order)); at = next(); }); say(tf("{0}건 넣었어요", a.done.length) + failText(t, a), a.failed.length ? "bad" : "good"); beep(!a.failed.length); draw(); }
        catch (x) { if (x instanceof Closed) return closed(); say(wrong(x), "bad"); b.disabled = false; }
      }
    }
  };
  say(saying[0], saying[1]);
  draw();
}
function bulk(box: HTMLElement) {
  mountBulk(box, {
    t, errText: wrong, carriers: () => carriers, orders: () => orders.filter((o) => !has(o.order)),
    readSheet: async (name, bytes) => {
      const w = window as any;
      if (!w.RVShipSheet) await new Promise<void>((ok, no) => { const s = document.createElement("script"); s.src = "/ship-sheet.bundle.js"; s.onload = () => ok(); s.onerror = () => no(new Away()); document.head.append(s); });
      return w.RVShipSheet(name, bytes);
    },
    save: async (rows) => { try { const a = await ask("/api/ship-box/set", { rows }); await load().catch(() => { orders = orders.filter((o) => !a.done.includes(o.order)); }); return a; } catch (x) { if (x instanceof Closed) closed(); throw x; } },
  });
}

(async () => {
  try { creds = seal.connection(); } catch { return closed(); }
  document.querySelectorAll('body > p[role="alert"]').forEach((p) => p.remove());
  try { got = JSON.parse(sessionStorage.getItem(KEEP()) || "[]"); } catch { got = []; }
  try { await load(); } catch (e) {
    if (e instanceof Closed) return closed();
    app.innerHTML = `<div class="warnbox" role="alert">${esc(wrong(e))}</div>`; return;
  }
  carrier = rememberedCarrier(carriers);
  shell();
  document.addEventListener("visibilitychange", () => { if (document.hidden) { stop(); } else if (mode === "cam" && document.getElementById("video")) void camera(); });
  if (orders.length) void camera();
})();
