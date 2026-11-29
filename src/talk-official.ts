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

export const OFFICIAL_PUBKEYS: readonly string[] = ["bef1b71150f0630fd0149df8f3075cc373f163e00492f281674d5835be753722"];
export const OFFICIAL_ROOMS: readonly string[] = ["af407b5ef437e451da60e6185d5bf93a452e66659f27754d339c5119f71e0268"];
/** 대화 목록 맨 위에 늘 고정해 보이는 공식 방(들어간 적 없어도). */
export const OFFICIAL_MAIN_ROOM = OFFICIAL_ROOMS[0];
/** 고정 줄 이름. 방 이름(릴레이가 주는 kind 40 이름)이 아니라 이 글자를 쓴다 — 누가 방 이름을 바꿔도 이 줄은 그대로다. */
export const OFFICIAL_ROOM_TITLE = "레이븐볼트 공식 방";

export const isOfficialPubkey = (pubkey: string): boolean => OFFICIAL_PUBKEYS.includes(String(pubkey || ""));
export const isOfficialRoomId = (roomId: string): boolean => OFFICIAL_ROOMS.includes(String(roomId || ""));

/** 운영자처럼 보이는 이름(폰 safety.ts STAFF_WORDS 와 같은 목록). */
const STAFF_WORDS = ["운영자", "운영팀", "관리자", "고객센터", "레이븐볼트", "ravenvault", "admin", "official", "support", "moderator"];
/** 글자·숫자만 남기고 소문자로(「Raven Vault」「관 리 자」·한글 채움 문자·전각 글자도 잡는다). */
const squash = (s: string) => String(s || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]|ㅤ|ᅟ|ᅠ|ﾠ/gu, "");

/** 공식 열쇠가 아닌데 이름이 운영자·레이븐볼트처럼 보이면 true. 공식 열쇠는 늘 false. */
export function looksImpersonating(name: string, pubkey: string): boolean {
  if (isOfficialPubkey(pubkey)) return false;
  const flat = squash(name);
  return !!flat && STAFF_WORDS.some((w) => flat.includes(squash(w)));
}

const COPY: Record<string, [string, string, string]> = {
  "공식": ["Official", "公式", "官方"],
  [OFFICIAL_ROOM_TITLE]: ["RavenVault official room", "RavenVault 公式ルーム", "RavenVault 官方房间"],
  "레이븐볼트 소식과 공지를 여기서 알려 드려요.": ["RavenVault news and notices are posted here.", "RavenVault のお知らせとニュースはここでお伝えします。", "RavenVault 的消息和公告会在这里发布。"],
  "공식 아님 · 사칭 주의": ["Not official · possible impersonation", "公式ではありません · なりすまし注意", "非官方 · 谨防冒充"],
  "레이븐볼트 공식 열쇠로 서명된 글이에요.": ["Signed with RavenVault’s official key.", "RavenVault の公式キーで署名された投稿です。", "此消息由 RavenVault 官方密钥签名。"],
  "레이븐볼트가 정한 공식 방이에요(방 번호로 확인).": ["RavenVault’s official room (checked by room number).", "RavenVault の公式ルームです（ルーム番号で確認）。", "RavenVault 的官方房间（已按房间编号确认）。"],
  "운영자처럼 보이는 이름이지만 공식 열쇠가 아니에요. 운영자는 복구 단어·돈을 묻지 않아요.": ["This name looks like staff, but it is not the official key. Staff never ask for recovery words or money.", "運営者のように見える名前ですが、公式キーではありません。運営者は復元ワードやお金を尋ねません。", "这个名字看起来像运营人员，但不是官方密钥。运营人员不会索要恢复词或钱。"],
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
/** 주황 「공식 아님 · 사칭 주의」 배지. */
export function impersonationChipHtml(): string {
  return `<span class="tk-fakeofficial" title="${esc(t("운영자처럼 보이는 이름이지만 공식 열쇠가 아니에요. 운영자는 복구 단어·돈을 묻지 않아요."))}">${esc(t("공식 아님 · 사칭 주의"))}</span>`;
}
/** 글쓴이 이름 옆 — 공식 열쇠면 「공식」, 이름이 운영자처럼 보이면 「사칭 주의」, 아니면 없음. */
export function authorChipHtml(name: string, pubkey: string): string {
  if (isOfficialPubkey(pubkey)) return officialChipHtml("key");
  return looksImpersonating(name, pubkey) ? impersonationChipHtml() : "";
}
