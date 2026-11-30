/* 11-30 「내 프로필」 창 — 카톡처럼 **내 얼굴을 누르면** 바로 사진·이름·한 줄 소개를 바꾼다(대표 요청).
 *  · 새 길을 만들지 않는다: 저장은 talk-identity.ts saveTalkName(서명 확인한 것만 성공), 사진은 talk-picture.ts openPictureEditor 그대로.
 *  · 큰 내 사진을 누르면 「이름표 그림」 창(라비 이모티콘·내 사진) — 거기서 올린 그림을 이 창이 이어받는다.
 *  · 지갑이 잠겨 서명하지 못하면 정직한 한 줄. 복구 단어·암호는 이 창이 다루지 않는다.
 *  · 남의 얼굴은 그대로(오른쪽 정보 칸). 이 창은 내 것만.
 * 🔴 글자는 textContent/value 로만 넣는다(이름·소개는 사람이 쓴 글).
 */
import { copyHtml, t } from "./i18n";
import { personPictureSrc, setAvatarPicture } from "./talk-media";
import { saveTalkName } from "./talk-identity";
import { openPictureEditor } from "./talk-picture";
import { seedErrorKind } from "./seed-recovery";

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export type MyProfile = { pubkey: string; name: string; about: string; picture: string };
export type MyProfileDeps = {
  invoke: Invoke;
  me: () => MyProfile;
  hue: (pk: string) => number;
  /** 저장이 확인된 뒤에만 불린다(머리줄·글 목록 다시 그리기). */
  onSaved: (p: { name: string; about: string; picture: string }) => void;
};

const ABOUT_MAX = 150;
let wrap: HTMLElement | null = null;
export const myProfileOpen = () => !!wrap && !wrap.hidden;
export function closeMyProfile() { if (wrap) wrap.hidden = true; }

/** 저장 실패를 사람 말로. 잠긴 지갑은 기계 표지([SEED_LOCKED])로 알아본다. */
export function profileSaveError(error: string): string {
  if (seedErrorKind(error) === "LOCKED" || /잠겨|locked/i.test(error)) return t("지갑이 잠겨 있어 이름표에 서명하지 못했어요. 지갑을 연 뒤 다시 저장해 주세요.");
  return error.replace(/^\[SEED_[A-Z_]+\] /, "");
}

export function openMyProfile(d: MyProfileDeps): void {
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.className = "tk-lsheet-wrap"; wrap.id = "tk-mysheet"; wrap.hidden = true;
    wrap.addEventListener("mousedown", (e) => { if (e.target === wrap) closeMyProfile(); });
    wrap.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); closeMyProfile(); } });
    document.body.append(wrap);
  }
  const me = d.me();
  let picture = me.picture;
  wrap.innerHTML =
    `<div class="tk-lsheet tk-mysheet" role="dialog" aria-modal="true" aria-labelledby="tk-my-h">` +
    `<h3 id="tk-my-h">${copyHtml("내 프로필")}</h3>` +
    `<button type="button" class="tk-my-face" data-my="photo"><span class="rv-avatar tk-my-av" aria-hidden="true"></span><span class="tk-my-cam">${copyHtml("사진 바꾸기")}</span></button>` +
    `<label class="tk-my-lbl" for="tk-my-name">${copyHtml("이름")}</label>` +
    `<input id="tk-my-name" class="tk-my-in" maxlength="40" autocomplete="off" translate="no" />` +
    `<label class="tk-my-lbl" for="tk-my-about">${copyHtml("한 줄 소개 (없어도 됩니다)")}</label>` +
    `<input id="tk-my-about" class="tk-my-in" maxlength="${ABOUT_MAX}" autocomplete="off" translate="no" />` +
    `<p class="tk-ls-tip">${copyHtml("이름표는 공개예요. 누구나 이 이름과 사진을 볼 수 있어요.")}</p>` +
    `<p class="tk-ls-say" role="status"></p>` +
    `<div class="tk-ls-acts"><button type="button" class="ghost" data-my="close">${copyHtml("닫기")}</button><button type="button" data-my="save">${copyHtml("저장")}</button></div></div>`;
  const w = wrap;
  const av = w.querySelector<HTMLElement>(".tk-my-av")!;
  const nameIn = w.querySelector<HTMLInputElement>("#tk-my-name")!;
  const aboutIn = w.querySelector<HTMLInputElement>("#tk-my-about")!;
  const say = w.querySelector<HTMLElement>(".tk-ls-say")!;
  const save = w.querySelector<HTMLButtonElement>('[data-my="save"]')!;
  nameIn.value = me.name;
  aboutIn.value = me.about;
  av.style.setProperty("--h", String(d.hue(me.pubkey || "me")));
  const paintFace = () => {
    av.dataset.initial = Array.from(nameIn.value.trim() || t("나"))[0] || "나";
    setAvatarPicture(av, personPictureSrc(picture));
  };
  paintFace();
  nameIn.addEventListener("input", paintFace);
  const sayIt = (kind: "" | "ok" | "bad", text: string) => {
    say.textContent = text;
    say.className = "tk-ls-say" + (kind ? " " + kind : "");
    say.setAttribute("role", kind === "bad" ? "alert" : "status");
  };
  w.querySelector<HTMLElement>('[data-my="close"]')!.onclick = closeMyProfile;
  // 큰 사진 → 「이름표 그림」 창(이미 있는 것). 그 창이 올린 그림을 여기서 이어받는다.
  w.querySelector<HTMLElement>('[data-my="photo"]')!.onclick = () => {
    openPictureEditor({
      invoke: d.invoke,
      me: () => ({ ...d.me(), picture }),
      hue: d.hue,
      onSaved: (p) => { picture = p; paintFace(); const now = d.me(); d.onSaved({ name: now.name, about: now.about, picture: p }); },
    });
    // 그림 창이 이 창보다 먼저 만들어졌으면 뒤에 깔린다 — 맨 위로 올린다.
    const pic = document.getElementById("tk-picsheet");
    if (pic) document.body.append(pic);
    pic?.querySelector<HTMLElement>(".tk-pic-cell.on, .tk-pic-cell")?.focus();
  };
  const go = async () => {
    const name = nameIn.value.trim(), about = aboutIn.value.trim();
    if (!name) { sayIt("bad", t("이름을 적어 주세요")); nameIn.focus(); return; }
    const now = d.me();
    if (name === now.name.trim() && about === now.about.trim() && picture === now.picture) { sayIt("", t("바뀐 것이 없어요.")); return; }
    save.disabled = true;
    sayIt("", t("올리는 중…"));
    const r = await saveTalkName(d.invoke, name, about, picture);
    save.disabled = false;
    if (!r.ok) { sayIt("bad", profileSaveError(String(r.error))); return; }
    sayIt("ok", t("프로필을 저장했어요."));
    d.onSaved({ name: r.name, about, picture });
    setTimeout(() => { if (say.textContent === t("프로필을 저장했어요.")) closeMyProfile(); }, 700);
  };
  save.onclick = () => void go();
  for (const el of [nameIn, aboutIn]) el.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); void go(); } });
  w.hidden = false;
  nameIn.focus();
}
