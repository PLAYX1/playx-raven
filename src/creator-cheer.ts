/* 12-06 「만든 분께 응원 보내기」(페이블 판정 12-06 · docs/KEEPER-THANKS.md §3 의 같은 길).
 *
 * 놓는 곳: ① 자산 상세(가진 물건 · 「팔기 · 보내기」 옆) ② 되팔기 완료 화면(맞교환 「제안을 만들었습니다」 카드).
 *
 * 🔴 지키는 것
 *  - 누르는 사람 **자기 지갑**에서 만든 분 주소로 가는 보통 RVN 보내기다. 새 보내기 길을 만들지 않는다 —
 *    keeper-thanks-ui.ts startCreatorCheer 가 기존 보내기 화면(검토 → 확인 → 보내기)을 주소만 채워 연다.
 *    금액은 사람이 고르고, 저절로 나가는 것은 없다. 레이븐볼트 몫 없음. 운영 지갑은 아무것도 보내지 않는다.
 *  - 만든 분 주소는 체인에서만(src-tauri asset_verify.rs asset_creator): 주인 표가 **정확히 한 주소**에 있고,
 *    그 주소가 내 것·운영 주소가 아니며, 노드가 올바른 주소라고 할 때만. 모르면 단추를 숨긴다(짐작 금지).
 *  - 만든 분 몫(로열티)은 만들지 않는다(보류).
 *  - 화면 금지어: 보상·수익·이자·벌기·시세·투자·보장·보호·에스크로·스트리밍·당근.
 */
import { copyHtml } from "./i18n";
import { chainAddressShape, startCreatorCheer } from "./keeper-thanks-ui";

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
type CreatorAnswer = { address?: string | null; reason?: string | null } | null;

/** 이 화면을 띄운 동안만 기억한다(주인 표는 옮겨질 수 있다 — 앱을 다시 열면 다시 묻는다). */
const cache = new Map<string, Promise<string | null>>();

/** 만든 분 주소 또는 null. 노드 답이 이상하거나 오류면 null(숨김). */
export function creatorAddress(invoke: Invoke, asset: string): Promise<string | null> {
  const name = String(asset || "").trim();
  if (!name || name.endsWith("!")) return Promise.resolve(null);
  let p = cache.get(name);
  if (!p) {
    p = invoke<CreatorAnswer>("asset_creator", { name })
      .then((r) => {
        const a = typeof r?.address === "string" ? r.address.trim() : "";
        return chainAddressShape(a) ? a : null;
      })
      .catch(() => null);
    cache.set(name, p);
    // 모름(null)은 오래 붙잡지 않는다 — 노드가 따라잡으면 다음에 다시 묻는다.
    void p.then((a) => { if (!a) cache.delete(name); });
  }
  return p;
}

/**
 * host 안 맨 끝(또는 after=true 면 host 바로 뒤)에 「만든 분께 응원 보내기」 칸을 붙인다.
 * 주소를 못 찾으면 아무것도 붙이지 않는다. 같은 자리에 이미 있으면 바꿔 단다.
 * still() 이 false 를 돌려주면(그 사이 다른 자산을 골랐다) 붙이지 않는다.
 */
export async function mountCreatorCheer(host: HTMLElement, asset: string, o: { invoke: Invoke; place: "detail" | "resale"; after?: boolean; still?: () => boolean }): Promise<boolean> {
  const id = `cc-${o.place}`;
  document.getElementById(id)?.remove();
  const address = await creatorAddress(o.invoke, asset);
  if (!address || (o.still && !o.still()) || !host.isConnected) return false;
  document.getElementById(id)?.remove();
  const box = document.createElement("div");
  box.id = id;
  box.className = "kt-tip-open cc-box";
  box.dataset.asset = asset;
  box.innerHTML = `<button type="button" class="ghost" data-cc-go>${copyHtml("만든 분께 응원 보내기")}</button>
    <p class="tk-badge-note">${copyHtml("내 RVN에서 만든 분께 바로 가요 · 레이븐볼트는 떼지 않아요")}</p>`;
  box.querySelector<HTMLButtonElement>("[data-cc-go]")!.onclick = () => void startCreatorCheer(asset, address);
  if (o.after) host.insertAdjacentElement("afterend", box); else host.append(box);
  return true;
}

/** 숨긴다(다른 자산을 고르거나 패널을 닫을 때). */
export function unmountCreatorCheer(place: "detail" | "resale"): void {
  document.getElementById(`cc-${place}`)?.remove();
}
