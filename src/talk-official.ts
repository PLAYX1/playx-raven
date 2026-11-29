/* 0.9.62 공식 방·공식 열쇠 — 공식 표시는 **이름이 아니라 방 번호·공개키**로만 준다. 이름은 누구나 지을 수 있다.
 *
 * 🔴 값의 정본은 폰 저장소 ravenvault `core/talk/safety.ts`(OFFICIAL_PUBKEYS · OFFICIAL_ROOMS · OFFICIAL_MAIN_ROOM).
 *    두 저장소 값이 같아야 한다 — scripts/talk-official.test.mjs 가 폰 파일을 읽을 수 있으면 비교하고, 없으면 아래 고정 값을 본다.
 *    대표 결정 11-29: 공식 열쇠 = 대표 맥 레이븐볼트 지갑 pubkey(개인 열쇠를 공식으로 씀),
 *    공식 방 = 「RavenVault 레이븐볼트」 kind 40. 바꿀 때는 64자 hex 로, 폰과 같이 바꾼다.
 *
 * 이 파일은 시작 묶음에 들어간다 — 작게(상수·판정·배지 글자만).
 */
import { DICT } from "./dict";
import { t } from "./i18n";

// 대표 결정: 맥 레이븐볼트 지갑(bef1b711…) + 폰·웹 지갑(76d07e03…, 11-30 추가). 두 열쇠 모두 공식.
export const OFFICIAL_PUBKEYS: readonly string[] = [
  "bef1b71150f0630fd0149df8f3075cc373f163e00492f281674d5835be753722",
  "76d07e03b75400509a3928a645554fe8248b79b6264e95433ac5e6de38526826",
];
export const OFFICIAL_ROOMS: readonly string[] = ["af407b5ef437e451da60e6185d5bf93a452e66659f27754d339c5119f71e0268"];
/** 대화 목록 맨 위에 늘 고정해 보이는 공식 방(들어간 적 없어도). */
export const OFFICIAL_MAIN_ROOM = OFFICIAL_ROOMS[0];
/** 고정 줄 이름. 방 이름(릴레이가 주는 kind 40 이름)이 아니라 이 글자를 쓴다 — 누가 방 이름을 바꿔도 이 줄은 그대로다. */
export const OFFICIAL_ROOM_TITLE = "레이븐볼트 공식 방";

export const isOfficialPubkey = (pubkey: string): boolean => OFFICIAL_PUBKEYS.includes(String(pubkey || ""));
export const isOfficialRoomId = (roomId: string): boolean => OFFICIAL_ROOMS.includes(String(roomId || ""));

/* ── 이름 규칙(11-30 페이블·네온 토론 + 대표 「너무 통제하면 그것도 문제」 → 가벼운 안) ─────────────
 *  · 이름·사진은 **그대로** 보인다. 숨기기·바꾸기·이름 짓기 막기는 하지 않는다.
 *  · 상표 낱말(레이븐볼트·ravenvault·PLAY X·플레이엑스)이 든 **비공식** 이름·방 이름 → 작은 「공식 아님」.
 *  · 직함 낱말(운영자·관리자·support·공식…)은 평소 표시 없음 — 공식 방 안·처음 온 쪽지·돈/복구 단어/링크 글에서만 「공식 아님」.
 *  · 공식 열쇠(OFFICIAL_PUBKEYS — 여러 개 가능)는 늘 예외: 이름 그대로 + 초록 「공식」.
 *  · 영어 직함은 **낱말 단위**로 본다(badminton·supporter·unofficial 은 아님) · 한글은 「비공식」을 뺀다.
 *  · 정규화: NFKC(전각) · 제로폭/채움 문자 삭제 · 흩어 쓴 자모 합치기 · 닮은 글자(키릴·그리스·1/l/i·0/o…) · 공백.
 *  🔴 낱말 목록·정규화는 폰 core/talk/safety.ts 와 같아야 한다(scripts/talk-official.test.mjs 가 폰 값과 비교). */
export const BRAND_WORDS: readonly string[] = ["레이븐볼트", "ravenvault", "playx", "플레이엑스"];
export const TITLE_WORDS: readonly string[] = ["운영자", "운영팀", "관리자", "고객센터", "공식", "admin", "official", "support", "moderator"];

const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠎​-‏‪-‮⁠-⁤⁪-⁯ㅤ︀-️﻿ﾠ]/g;
/** 닮은 글자 → 라틴 소문자. i·l·1·|·! 는 모두 l 로 접는다(낱말 쪽도 같이 접으므로 admin→admln 끼리 비교). */
const LOOKALIKE: Record<string, string> = {
  "а": "a", "в": "b", "е": "e", "ё": "e", "к": "k", "м": "m", "н": "h", "о": "o", "р": "p", "с": "c", "т": "t", "у": "y", "х": "x", "ѕ": "s", "і": "l", "ї": "l", "ј": "j", "ԁ": "d", "ԛ": "q", "ԝ": "w",
  "α": "a", "β": "b", "ε": "e", "η": "n", "ι": "l", "κ": "k", "ν": "v", "ο": "o", "ρ": "p", "τ": "t", "υ": "u", "χ": "x", "ω": "w",
  "0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "|": "l", "!": "l", "i": "l", "ı": "l",
};
// 흩어 쓴 한글 자모(ㅇㅜㄴ…) → 음절. 호환 자모 → 초성·중성·종성 번호.
const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ", JUNG = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ", JONG = " ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ";
function composeJamo(s: string): string {
  const c = [...s];
  let out = "";
  for (let i = 0; i < c.length; i++) {
    const l = CHO.indexOf(c[i]), v = i + 1 < c.length ? JUNG.indexOf(c[i + 1]) : -1;
    if (l < 0 || v < 0) { out += c[i]; continue; }
    const tc = c[i + 2], after = c[i + 3];
    const tIdx = tc && JONG.indexOf(tc) > 0 && !(after && JUNG.includes(after)) ? JONG.indexOf(tc) : 0;
    out += String.fromCharCode(0xac00 + (l * 21 + v) * 28 + tIdx);
    i += tIdx ? 2 : 1;
  }
  return out;
}
/** 비교용 정규화(공백은 남긴다 — 낱말 경계를 보려고). */
export function normalizeName(s: string): string {
  // 자모 합치기를 NFKC 앞에 한다 — NFKC 는 호환 자모(ㄴ)를 초성으로만 바꿔 받침을 잃는다.
  const base = composeJamo(String(s || "").replace(INVISIBLE, "")).normalize("NFKC").replace(INVISIBLE, "").toLowerCase();
  return [...base].map((ch) => LOOKALIKE[ch] ?? ch).join("");
}
const flatOf = (s: string) => normalizeName(s).replace(/[^\p{L}\p{N}]/gu, "");
const BRAND_F = BRAND_WORDS.map(flatOf);
const TITLE_LATIN = TITLE_WORDS.filter((w) => /^[a-z]+$/.test(w)).map(flatOf);
const TITLE_HANGUL = TITLE_WORDS.filter((w) => !/^[a-z]+$/.test(w));

/** 상표 낱말이 들었나(공백·기호를 다 지우고 본다 — 「Raven Vau1t」「레이븐 볼트」「P L A Y X」). */
export function hasBrandWord(name: string): boolean {
  const flat = flatOf(name);
  return !!flat && BRAND_F.some((w) => flat.includes(w));
}
/** 직함 낱말이 들었나. 영어는 낱말 단위(한 글자씩 띄운 「a d m i n」은 붙여 본다), 한글은 한글만 남겨서 「비공식」은 뺀다. */
export function hasTitleWord(name: string): boolean {
  const n = normalizeName(name);
  const raw = n.split(/[^a-z]+/).filter(Boolean);
  const tokens: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i].length !== 1) { tokens.push(raw[i]); continue; }
    let j = i, w = "";
    while (j < raw.length && raw[j].length === 1) w += raw[j++];
    tokens.push(w);
    i = j - 1;
  }
  if (tokens.some((tk) => TITLE_LATIN.includes(tk))) return true;
  const hangul = n.replace(/[^가-힣]/g, "").replace(/비공식/g, "");
  return TITLE_HANGUL.some((w) => hangul.includes(w));
}
/** 돈·복구 단어·링크 이야기 — 이런 글에서만 직함 이름에 경고를 단다. */
export function isRiskyText(text: string): boolean {
  const s = String(text || "");
  return /https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|io|me|gg|kr|org|app|xyz)\b/i.test(s)
    || /복구\s*단어|시드|니모닉|비밀\s*번호|개인\s*키|송금|입금|환불|에어드랍|seed|mnemonic|recovery|private\s*key|password|airdrop|\brvn\b|코인|지갑|계좌|\d+\s*(원|만원)/i.test(s);
}
/** 이름 옆 표시: 공식 열쇠 = "official" · 상표 낱말(또는 warnTitle 일 때 직함 낱말) = "not" · 그 밖 = "". */
export function nameMark(name: string, pubkey: string, warnTitle = false): "official" | "not" | "" {
  if (isOfficialPubkey(pubkey)) return "official";
  if (hasBrandWord(name) || (warnTitle && hasTitleWord(name))) return "not";
  return "";
}
/** 방 이름 옆 표시: 공식 방 번호 = "official" · 공식 열쇠가 아닌 사람이 만든 방 이름에 상표 낱말 = "not". */
export function roomMark(room: { id?: string; name?: string; pubkey?: string } | undefined): "official" | "not" | "" {
  if (!room) return "";
  if (isOfficialRoomId(String(room.id || ""))) return "official";
  return hasBrandWord(String(room.name || "")) && !isOfficialPubkey(String(room.pubkey || "")) ? "not" : "";
}

/* ── 초대 링크(메신저 방) — 공식 두 곳 말고는 열기 전에 한 번 확인 ─────────────────────── */
export const OFFICIAL_INVITES: readonly string[] = ["https://t.me/ravenvault_playx", "https://open.kakao.com/o/gGDPUWwf"];
const INVITE_HOSTS = ["t.me", "telegram.me", "open.kakao.com", "discord.gg", "discord.com", "wa.me", "chat.whatsapp.com"];
/** 공식이 아닌 메신저 초대 링크면 true. */
export function isUnofficialInvite(href: string): boolean {
  let u: URL;
  try { u = new URL(href); } catch { return false; }
  const host = u.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (!INVITE_HOSTS.includes(host)) return false;
  if (host === "discord.com" && !/^\/invite\//i.test(u.pathname)) return false;
  const path = u.pathname.replace(/\/+$/, "");
  return !OFFICIAL_INVITES.some((o) => { const ou = new URL(o); return ou.hostname === host && ou.pathname === path; });
}
export const INVITE_WARN = "레이븐볼트 공식 방이 아닌 메신저 초대 링크예요. 공식 방은 t.me/ravenvault_playx 와 open.kakao.com/o/gGDPUWwf 두 곳뿐이에요.";
/** 모르는 사람이 보낸 첫 1:1 쪽지 위 고정 한 줄. */
export const FIRST_DM_LINE = "운영자는 먼저 쪽지를 보내지 않고, 복구 단어를 절대 묻지 않아요";

const COPY: Record<string, [string, string, string]> = {
  "공식": ["Official", "公式", "官方"],
  [OFFICIAL_ROOM_TITLE]: ["RavenVault official room", "RavenVault 公式ルーム", "RavenVault 官方房间"],
  "레이븐볼트 소식과 공지를 여기서 알려 드려요.": ["RavenVault news and notices are posted here.", "RavenVault のお知らせとニュースはここでお伝えします。", "RavenVault 的消息和公告会在这里发布。"],
  "공식 아님": ["Not official", "公式ではありません", "非官方"],
  [INVITE_WARN]: ["This is a messenger invite link, not an official RavenVault room. The only official rooms are t.me/ravenvault_playx and open.kakao.com/o/gGDPUWwf.", "RavenVault 公式ルームではないメッセンジャー招待リンクです。公式ルームは t.me/ravenvault_playx と open.kakao.com/o/gGDPUWwf の2つだけです。", "这不是 RavenVault 官方房间的聊天邀请链接。官方房间只有 t.me/ravenvault_playx 和 open.kakao.com/o/gGDPUWwf 两个。"],
  [FIRST_DM_LINE]: ["Staff never message you first and will never ask for your recovery words", "運営者から先にメッセージを送ることはなく、復元ワードを尋ねることも絶対にありません", "运营人员不会先给你发消息，也绝不会索要恢复词"],
  "레이븐볼트 공식 열쇠가 아니에요. 이름은 누구나 지을 수 있어요 — 운영자는 복구 단어·돈을 묻지 않아요.": ["Not RavenVault’s official key. Anyone can choose a name — staff never ask for recovery words or money.", "RavenVault の公式キーではありません。名前は誰でも付けられます — 運営者は復元ワードやお金を尋ねません。", "不是 RavenVault 官方密钥。任何人都可以起这个名字 — 运营人员不会索要恢复词或钱。"],
  "레이븐볼트 공식 방이 아니에요(공식 방은 방 번호로 확인해요).": ["Not RavenVault’s official room (the official room is checked by its number).", "RavenVault の公式ルームではありません（公式ルームは番号で確認します）。", "不是 RavenVault 官方房间（官方房间按编号确认）。"],
  "레이븐볼트 공식 열쇠로 서명된 글이에요.": ["Signed with RavenVault’s official key.", "RavenVault の公式キーで署名された投稿です。", "此消息由 RavenVault 官方密钥签名。"],
  "레이븐볼트가 정한 공식 방이에요(방 번호로 확인).": ["RavenVault’s official room (checked by room number).", "RavenVault の公式ルームです（ルーム番号で確認）。", "RavenVault 的官方房间（已按房间编号确认）。"],
};
for (const [source, values] of Object.entries(COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** 초록 「공식」 배지. why = 얹으면 나오는 한 줄. */
export function officialChipHtml(kind: "room" | "key"): string {
  const why = t(kind === "room" ? "레이븐볼트가 정한 공식 방이에요(방 번호로 확인)." : "레이븐볼트 공식 열쇠로 서명된 글이에요.");
  return `<span class="tk-official" title="${esc(why)}">${esc(t("공식"))}</span>`;
}
/** 작은 「공식 아님」 표. kind = 사람 이름·방 이름. */
export function notOfficialChipHtml(kind: "key" | "room" = "key"): string {
  const why = t(kind === "room" ? "레이븐볼트 공식 방이 아니에요(공식 방은 방 번호로 확인해요)." : "레이븐볼트 공식 열쇠가 아니에요. 이름은 누구나 지을 수 있어요 — 운영자는 복구 단어·돈을 묻지 않아요.");
  return `<span class="tk-notofficial" title="${esc(why)}">${esc(t("공식 아님"))}</span>`;
}
/** 글쓴이 이름 옆 — 공식 열쇠면 초록 「공식」, 상표 낱말(또는 warnTitle 일 때 직함 낱말)이면 「공식 아님」, 아니면 없음. */
export function authorChipHtml(name: string, pubkey: string, warnTitle = false): string {
  const m = nameMark(name, pubkey, warnTitle);
  return m === "official" ? officialChipHtml("key") : m === "not" ? notOfficialChipHtml("key") : "";
}
/** 방 이름 옆. */
export function roomChipHtml(room: { id?: string; name?: string; pubkey?: string } | undefined): string {
  const m = roomMark(room);
  return m === "official" ? officialChipHtml("room") : m === "not" ? notOfficialChipHtml("room") : "";
}
