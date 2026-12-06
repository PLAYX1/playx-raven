import {
  activeSafetyFilter, listingCoord, refreshSafetyFilter, safetyFilterOn, safetyHit, setSafetyFilterOn,
  type SafetyEntry, type SafetyFetch, type SafetyFilter, type SafetyKey, type SafetyRefresh, type SafetyStore,
} from "../core/signed-lists/safety-filter";
import { SAFETY_FILTER_KEYS } from "./safety-keys";

/*
 * 권장 안전 필터(core/signed-lists/safety-filter.ts — 지갑과 같은 파일)를 데스크탑에 잇는다. (대표 위임 판정 2026-12-07)
 *   · 목록은 공개 파일 하나: SAFETY_FILTER_URL. 웹뷰 CSP 때문에 러스트 중계(market_http_get — 고정 주소만 받는다)로 받는다.
 *   · 믿는 키는 고정 공개키 두 개(src/safety-keys.ts). 비어 있으면 묻지도 않는다.
 *   · 번호가 낮아진 목록은 거절, 만료(약 30일)·서명 오류·못 받음이면 **숨기는 것 없음**(실패하면 연다).
 *   · 사용자 스위치: 처음 켜짐(권장). 설정 「권장 안전 필터」 한 줄(#sf-on)로 끈다 — 끄면 오락실 차단 목록까지 포함해 아무것도 숨기지 않는다.
 *   · 효과는 화면에서 숨기기뿐이다. 글·게임은 릴레이·IPFS 에 그대로 있고, 내 글은 숨기지 않는다.
 */
export const SAFETY_FILTER_URL = "https://ravenvault.ex.erci.se/lists/safety-filter.json";
export const SAFETY_REFRESH_EVERY_MS = 6 * 3600 * 1000;
const STATE_KEY = "rv-safety-filter-state-v1", OFF_KEY = "rv-safety-filter-off-v1";
/** 맞교환 장터 글의 Nostr kind(market_listing.rs KIND_LISTING). */
export const LISTING_KIND = 30402;

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
type Box = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const box = (): Box | null => { try { return window.localStorage; } catch { return null; } };

export function readSafetySwitch(storage: Box | null = box()): boolean { try { return storage?.getItem(OFF_KEY) !== "1"; } catch { return true; } }
export function writeSafetySwitch(on: boolean, storage: Box | null = box()): void {
  setSafetyFilterOn(on);
  try { if (on) storage?.removeItem(OFF_KEY); else storage?.setItem(OFF_KEY, "1"); } catch { /* 저장 못 해도 이번 실행은 그대로 */ }
}

export const safetyStore = (storage: Box | null = box()): SafetyStore => ({
  load() { try { return storage?.getItem(STATE_KEY) ?? null; } catch { return null; } },
  save(text) { try { storage?.setItem(STATE_KEY, text); } catch { /* 저장 못 해도 이번 실행은 계속 */ } },
});
export const safetyFetch = (invoke: Invoke): SafetyFetch => async (url) => {
  const r = await invoke<{ ok: boolean; status: number; text: string }>("market_http_get", { url });
  return { ok: !!r?.ok, status: Number(r?.status ?? 0), text: async () => String(r?.text ?? "") };
};

export type SafetyDeskDeps = { invoke: Invoke; storage?: Box | null; keys?: readonly SafetyKey[]; now?: () => number; onChange?: () => void };
/** 한 번 받아 본다. 던지지 않는다. */
export function refreshSafetyDesk(d: SafetyDeskDeps): Promise<SafetyRefresh> {
  const storage = d.storage === undefined ? box() : d.storage;
  return refreshSafetyFilter({ keys: d.keys ?? SAFETY_FILTER_KEYS, url: SAFETY_FILTER_URL, fetch: safetyFetch(d.invoke), store: safetyStore(storage), now: d.now })
    .then((r) => { d.onChange?.(); return r; });
}

/** 앱 시작 때 한 번: 스위치를 읽어 올리고, 설정의 체크 칸(#sf-on)을 잇고, 목록을 받아 본다(6시간마다 다시). 던지지 않는다. */
export function startSafetyFilterDesk(d: SafetyDeskDeps): void {
  try {
    const storage = d.storage === undefined ? box() : d.storage;
    setSafetyFilterOn(readSafetySwitch(storage));
    const input = typeof document === "undefined" ? null : document.getElementById("sf-on") as HTMLInputElement | null;
    if (input) {
      input.checked = safetyFilterOn();
      input.onchange = () => { writeSafetySwitch(input.checked, storage); d.onChange?.(); };
    }
    void refreshSafetyDesk(d);
    setInterval(() => { void refreshSafetyDesk(d); }, SAFETY_REFRESH_EVERY_MS);
  } catch { /* 필터가 없어도 앱은 그대로 — 전부 보인다 */ }
}

/** 맞교환 장터 글: 이벤트 id · 글 주소(kind:올린 사람:d) · 올린 사람 열쇠 중 하나라도 목록에 있나. */
export function listingSafetyHit(l: { eventId?: string; pubkey?: string; d?: string }, filter: SafetyFilter = activeSafetyFilter()): SafetyEntry | null {
  return safetyHit(filter, {
    eventId: l.eventId || null, npub: l.pubkey || null,
    listing: l.pubkey && l.d ? listingCoord(LISTING_KIND, l.pubkey, l.d) : null,
  });
}
/** 목록에 걸린 글을 뺀다(내 글은 그대로). */
export function withoutSafetyHidden<T extends { eventId?: string; pubkey?: string; d?: string; mine?: boolean }>(items: readonly T[], filter: SafetyFilter = activeSafetyFilter()): T[] {
  if (!filter.size) return [...items];
  return items.filter((l) => l.mine || !listingSafetyHit(l, filter));
}
