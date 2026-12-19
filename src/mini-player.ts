/*
 * 우리 모양의 작은 재생기(2026-12-17) — 미리듣기 · 산 노래 · 올리기 미리 보기가 같이 쓴다. 브라우저 기본 재생기(⋮ 메뉴 · 테마와 다른 회색)를 쓰지 않는다.
 * 길이를 읽기 전에는 「재생할 수 있다」고 말하지 않는다: ready 는 실제 길이를 읽은 뒤에만 이루어지고, 못 읽으면 실패한다.
 */
import { setCopyText, t } from "./i18n";

const ICON = { play: "M8 5.5v13l11-6.5z", pause: "M7 5h3.6v14H7zM13.4 5H17v14h-3.6z" };
export const playIcon = (on: boolean): string => `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="${on ? ICON.pause : ICON.play}" fill="currentColor"/></svg>`;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/** 한 번에 한 소리만. */
let now: HTMLAudioElement | null = null;
export function playOnly(a: HTMLAudioElement): Promise<void> { if (now && now !== a) now.pause(); now = a; return a.play(); }

export type MiniPlayer = { node: HTMLElement; audio: HTMLAudioElement; /** 실제 길이(초). 읽지 못하면 실패. */ ready: Promise<number> };
export function miniPlayer(url: string, label: string, audio: HTMLAudioElement = new Audio()): MiniPlayer {
  const node = document.createElement("div"); node.className = "mp"; node.setAttribute("role", "group"); node.setAttribute("aria-label", label);
  node.innerHTML = `<button type="button" class="mp-go" disabled>${playIcon(false)}</button><input class="mp-bar" type="range" min="0" max="1000" value="0" step="1" disabled /><span class="mp-time">0:00</span>`;
  const go = node.querySelector<HTMLButtonElement>(".mp-go")!, bar = node.querySelector<HTMLInputElement>(".mp-bar")!, time = node.querySelector<HTMLElement>(".mp-time")!;
  bar.setAttribute("aria-label", t("재생 위치")); go.setAttribute("aria-label", t("재생"));
  audio.controls = false; audio.preload = "auto"; audio.hidden = true; node.append(audio);
  const paint = () => {
    const d = audio.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    time.textContent = `${clock(audio.currentTime)} / ${clock(Math.max(1, Math.round(d)))}`;
    bar.value = String(Math.round(audio.currentTime / d * 1000)); bar.style.setProperty("--at", `${audio.currentTime / d * 100}%`);
    bar.setAttribute("aria-valuetext", time.textContent);
  };
  const face = () => { go.innerHTML = playIcon(!audio.paused); go.setAttribute("aria-label", t(audio.paused ? "재생" : "잠깐 멈춤")); };
  audio.ontimeupdate = paint; audio.onplay = audio.onpause = audio.onended = () => { face(); paint(); };
  go.onclick = () => { if (audio.paused) void playOnly(audio).catch(() => setCopyText(time, () => t("재생하지 못했어요"))); else audio.pause(); };
  bar.oninput = () => { if (Number.isFinite(audio.duration)) { audio.currentTime = Number(bar.value) / 1000 * audio.duration; paint(); } };
  const ready = new Promise<number>((ok, no) => {
    const bad = () => { clearTimeout(late); setCopyText(time, () => t("재생하지 못했어요")); no(new Error("audio")); };
    const late = setTimeout(bad, 15_000);
    audio.oncanplay = () => { if (!Number.isFinite(audio.duration) || audio.duration <= 0) return; clearTimeout(late); go.disabled = bar.disabled = false; paint(); ok(audio.duration); };
    audio.onerror = bad;
  });
  ready.catch(() => undefined);
  audio.src = url;
  return { node, audio, ready };
}
