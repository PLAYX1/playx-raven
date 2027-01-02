/** 송장 바코드 읽기 — 폰 화면(web/ship.src.ts)과 라비에게 던진 사진(ravi-drop.ts)이 같이 쓴다. 전부 기기 안에서 읽는다. */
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

const WANT = ["code_128", "itf", "code_39", "codabar"];
const hints = new Map<DecodeHintType, unknown>([[DecodeHintType.TRY_HARDER, true]]);
const READERS = [new Code128Reader(), new ITFReader(), new Code39Reader(), new CodaBarReader()];
/** 송장으로 보이는 것만. 물건 상자의 바코드(EAN·ITF-14)와 글자 섞인 코드는 버린다. */
const waybill = (raw: string, itf: boolean) => { const d = raw.replace(/^[ABCD]|[ABCD]$/gi, "").replace(/[-\s]/g, ""); return /^\d{10,14}$/.test(d) && !(itf && d.length === 14) ? d : ""; };
let native: { detect: (s: CanvasImageSource) => Promise<{ rawValue: string; format: string }[]> } | null = null;
const ready = (async () => { try { const B = (window as any).BarcodeDetector; if (B && ((await B.getSupportedFormats()) as string[]).includes("code_128")) native = new B({ formats: WANT }); } catch { native = null; } })();
/** 그림 한 장에서 송장번호. 없으면 "". */
export async function decode(c: HTMLCanvasElement): Promise<string> {
  await ready;
  if (native) { try { for (const r of await native.detect(c)) { const w = waybill(r.rawValue, r.format === "itf"); if (w) return w; } return ""; } catch { native = null; } }
  const map = new BinaryBitmap(new HybridBinarizer(new HTMLCanvasElementLuminanceSource(c)));
  for (const reader of READERS) try { const r = reader.decode(map, hints as any), w = waybill(r.getText(), r.getBarcodeFormat() === BarcodeFormat.ITF); if (w) return w; } catch { /* 다음 모양 */ }
  return "";
}
/** 사진 파일에서 송장번호. 눕혀 찍은 것도 본다. 못 읽으면 "". */
export async function waybillIn(f: Blob): Promise<string> {
  const img = await createImageBitmap(f);
  try {
    const c = document.createElement("canvas"), g = c.getContext("2d", { willReadFrequently: true })!;
    const k = Math.min(1, 2000 / Math.max(img.width, img.height)), w = Math.round(img.width * k), h = Math.round(img.height * k);
    for (const turnBy of [0, 1]) {
      c.width = turnBy ? h : w; c.height = turnBy ? w : h;
      if (turnBy) { g.translate(h, 0); g.rotate(Math.PI / 2); }
      g.drawImage(img, 0, 0, w, h);
      const n = await decode(c);
      if (n) return n;
    }
    return "";
  } finally { img.close(); }
}
