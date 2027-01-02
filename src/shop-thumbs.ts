/* 공동구매 작은 사진 — 손님 폰의 앱 안 상품 화면에 보인다(src-tauri/src/groupbuy_pub.rs `more.thumb` · 12,000자까지).
 * 원본은 러스트가 내 사진만 건네고, 여기서 줄여 돌려준다. 실패하면 사진 없이 올라간다(상품은 그대로). */
type Invoke = <T = any>(name: string, args?: Record<string, unknown>) => Promise<T>;
const MAX = 12_000;

/** 큰 것부터 줄여 가며 처음으로 들어맞는 것. */
export function firstFit(draw: (side: number, quality: number) => string): string | null {
  for (const side of [200, 168, 136, 104]) for (const q of [0.8, 0.62, 0.45]) { const s = draw(side, q); if (s.startsWith("data:image/") && s.length <= MAX) return s; }
  return null;
}
async function shrink(src: string): Promise<string | null> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const w = img.naturalWidth, h = img.naturalHeight, cut = Math.min(w, h);
  if (!cut) return null;
  return firstFit((side, q) => {
    const c = document.createElement("canvas"); c.width = c.height = side;
    const g = c.getContext("2d"); if (!g) return "";
    g.fillStyle = "#fff"; g.fillRect(0, 0, side, side); // 투명한 그림이 까맣게 되지 않게
    g.imageSmoothingQuality = "high";
    g.drawImage(img, (w - cut) / 2, (h - cut) / 2, cut, cut, 0, 0, side, side);
    const webp = c.toDataURL("image/webp", q); // 사파리 엔진은 webp 를 못 만들면 png 로 준다 — 그때는 jpeg
    return webp.startsWith("data:image/webp") ? webp : c.toDataURL("image/jpeg", q);
  });
}
let busy = false;
export async function fillShopThumbs(invoke: Invoke): Promise<number> {
  if (busy) return 0;
  busy = true;
  let done = 0;
  try {
    for (const cid of (await invoke<string[]>("gb_thumb_need")) || []) {
      try { const data = await shrink(await invoke<string>("gb_thumb_src", { cid })); if (data) { await invoke("gb_thumb_set", { cid, data }); done++; } } catch { /* 다음 번에 다시 */ }
    }
  } catch { /* 가게가 없거나 옛 판 */ } finally { busy = false; }
  return done;
}
