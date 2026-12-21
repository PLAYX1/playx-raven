/*
 * 12-09 「AI 연결(MCP)」 — 화면 규칙(순수). 러스트 창구는 src-tauri/src/mcp_local.rs, 일감 줄은 arcade_phone.rs(source = "mcp").
 *
 * 🔴 AI 초안은 사람이 이 컴퓨터 확인 화면에서 ① 미리보기를 실제로 열어 보고 ② 「내가 만들었거나 팔 권리가 있어요」를 체크해야
 *    「올리기」가 켜진다. 자동 승인·「항상 허용」은 없다. 받는 주소는 확인 화면의 칸(사람)만 정한다 — AI 초안 글에는 칸이 없다.
 */
import type { PhoneMeta } from "./arcade-phone-upload";

import { draftPriceText, priceNeedsCheck, readDraftBundle } from "../core/ravi/draft-bundle";

export function songPrefill(bytes: Uint8Array) {
  const { ok, items, problems } = readDraftBundle(bytes);
  const [item] = items;
  const priceText = draftPriceText(item?.price);
  if (!ok || problems.length || items.length !== 1 || item.file !== "song.mp3" || !item.title ||
      !item.aiMade || !priceText || priceNeedsCheck(priceText)) throw new Error("invalid-song-draft");
  return { title: item.title, intro: item.description ?? "", priceText, aiMade: true, rights: false };
}

export type McpDraft = { id: string; status: "needs-confirm" | "working" | "failed"; meta: (PhoneMeta & { kind?: undefined }) | { kind: "song"; title: string; description: string; price: number; aiMade: true }; scan: unknown; source: "mcp" };
export type McpState = { on: boolean; port: number; url: string; token: string | null; inbox: string };

const ID = /^[a-f0-9]{32}$/;
const TOKEN = /^[a-f0-9]{48}$/;
const URL_OK = /^http:\/\/127\.0\.0\.1:\d{2,5}\/mcp$/;

/** 러스트 arcade_mcp_drafts 답 → 모양이 맞는 초안만. */
export function draftsOf(raw: unknown): McpDraft[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((d): d is McpDraft => !!d && typeof d === "object" && ID.test(String((d as McpDraft).id)) && (d as McpDraft).source === "mcp"
    && ["needs-confirm", "working", "failed"].includes(String((d as McpDraft).status)) && !!(d as McpDraft).meta && typeof (d as McpDraft).meta.title === "string");
}

/** 러스트 mcp_local_state 답 → 화면 값. 토큰·주소 모양이 틀리면 꺼진 것으로 본다. */
export function stateOf(raw: unknown): McpState {
  const r = (raw ?? {}) as Partial<McpState>;
  const token = typeof r.token === "string" && TOKEN.test(r.token) ? r.token : null;
  const url = typeof r.url === "string" && URL_OK.test(r.url) ? r.url : "";
  return { on: r.on === true && !!token && !!url, port: Number(r.port) || 0, url, token: r.on === true ? token : null, inbox: typeof r.inbox === "string" ? r.inbox : "" };
}

/** Claude Code 등록 명령(복사용). 토큰·주소가 모양에 맞을 때만. */
export function claudeAddCommand(s: McpState): string {
  if (!s.on || !s.token || !URL_OK.test(s.url)) return "";
  return `claude mcp add --transport http ravenvault-local ${s.url} --header "Authorization: Bearer ${s.token}"`;
}

/** 확인 화면 「올리기」 단추 — AI 초안이면 미리보기를 연 뒤 + 체크해야, 아니면 체크만(예전 그대로). */
export function goReady(o: { agree: boolean; previewed: boolean; fromAi: boolean }): boolean {
  return o.agree && (!o.fromAi || o.previewed);
}

/** 미리보기 주소 — 러스트 arcade_preview_open 의 base + 시작 파일. 모양이 틀리면 빈 글(열지 않는다). */
export function previewUrl(base: unknown, entry: string): string {
  const b = String(base ?? "");
  if (!/^http:\/\/127\.0\.0\.1:8791\/arcade-preview\/[a-f0-9]{48}\/$/.test(b)) return "";
  if (!/^[A-Za-z0-9_\-./]+$/.test(entry) || entry.split("/").some((s) => !s || s === ".." || s.startsWith("."))) return "";
  return b + entry;
}
