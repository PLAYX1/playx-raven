// 엑셀 읽는 부품 — 커서 파일을 고를 때만 받는다.
import { readGridFile } from "../src/cert-roster";
(window as any).RVShipSheet = readGridFile;
