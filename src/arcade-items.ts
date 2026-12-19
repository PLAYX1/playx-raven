/*
 * 게임 안 「한 번 사면 계속 열리는 것」(rv-app-item v1) — 데스크탑의 순수 규칙. 화면·네트워크·키 없음(시험 가능). (2026-12-17)
 *
 * 웹 지갑 phone/ui/arcade/item-host.ts 와 같은 약속이다(폰 전용 부품에 기대서 바이트 복사는 못 한다 — 규칙을 옮겼다).
 *   게임 → 지갑  { type:'rv-app-item', v:1, buy:'<id>' }  사겠다 · { …, owns:'<id>' }  이미 가졌나
 *   지갑 → 게임  { type:'rv-app-item', v:1, item:'<id>', owned:true } 또는 { …, owned:false, reason? }
 * 🔴 게임은 id 만 보낸다. 값·받는 곳·이름은 서명된 문서(payTo)와 그 files[] sha256 이 덮는 값표(rv-items.json)에서만 찾는다.
 *    값·주소·이름 칸이 실려 오면 모양이 틀린 메시지로 조용히 버린다.
 * 🔴 받는 메시지: 그 게임 iframe 의 창 · 불투명 출처('null') · 정확한 모양만.
 * 데스크탑에서 더한 것: 「가졌나」(owns)는 결제 창을 띄우지 않으니 따로 센다(물건 50개를 한 번에 물어도 된다). 사람이 세 번 잇달아 그만두면 1분 동안 결제 창을 띄우지 않는다(게임이 창을 연달아 띄우지 못하게).
 */
import { arcadeDocHash, verifyArcadeProduct, type VerifiedArcadeProduct } from "../core/creator/arcade-product";
import { ARCADE_ITEMS_FILE, ARCADE_ITEMS_LIMITS, ARCADE_ITEM_ID, ArcadeItemsError, arcadeHasItems, arcadeItemsFromFile, encodeArcadeItems, type ArcadeItem, type ArcadeItems } from "../core/creator/arcade-items";
import { sha256Hex, utf8 } from "../core/creator/bytes";
import { MARKET_FEE_ADDRESS, MAX_PRICE_ATOMS } from "../core/creator/trade-primitives";
import { splitPrice } from "../core/game-registry/platform-fee";
import type { ArcadeProduct } from "./arcade-model";

export { ARCADE_ITEMS_FILE, ARCADE_ITEMS_LIMITS, type ArcadeItem, type ArcadeItems };

export const APP_ITEM_TYPE = "rv-app-item";
export type ItemRequest = { kind: "buy" | "owns"; id: string };
export type ItemReason = "unknown" | "declined" | "busy" | "too-fast" | "failed" | "unavailable" | "app-no-purchase";
export type ItemAnswer = { owned: true } | { owned: false; reason?: ItemReason };

/** 게임이 보낸 것 → 요청(아니면 null). 칸은 type·v 와 buy 또는 owns 하나뿐. */
export function parseItemRequest(data: unknown): ItemRequest | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (d.type !== APP_ITEM_TYPE || d.v !== 1) return null;
  const keys = Object.keys(d).sort().join();
  const kind = keys === "buy,type,v" ? "buy" : keys === "owns,type,v" ? "owns" : null;
  const id = kind ? d[kind] : null;
  return kind && typeof id === "string" && ARCADE_ITEM_ID.test(id) ? { kind, id } : null;
}
export const itemReply = (id: string, a: ItemAnswer) =>
  a.owned || !a.reason ? { type: APP_ITEM_TYPE, v: 1, item: id, owned: a.owned } : { type: APP_ITEM_TYPE, v: 1, item: id, owned: false, reason: a.reason };

/** 빈도: 사기는 하나씩 · 1.5초 간격 · 1분 30번(웹과 같다) · 「가졌나」는 답을 기억해 두고 하므로 1분 240번 · 세 번 잇달아 그만두면 1분 쉼(데스크탑). */
export const ITEM_BUY_GAP_MS = 1500, ITEM_MAX_PER_MIN = 30, OWNS_MAX_PER_MIN = 240, ITEM_DECLINES = 3, ITEM_QUIET_MS = 60_000;

type Win = { postMessage: (msg: unknown, targetOrigin: string) => void };
export function itemListener(o: {
  target: () => Win | null;
  /** 확인된 값표. null = 값표 없음(→ 'unknown'). */
  items: () => ArcadeItems | null;
  /** 다른 결제 창(한 판 넣기)이 열려 있나 — 그동안은 'busy'. */
  otherPaying: () => boolean;
  /** 영수증으로만(러스트 arcade_item_owned). null = 산 기록은 있는데 지금 확인하지 못함 → 「미보유」라 하지 않고 'unavailable'. */
  holds: (id: string) => Promise<boolean | null>;
  /** 결제 창을 띄운다(사람이 눌러야 보낸다). */
  buy: (item: ArcadeItem) => Promise<ItemAnswer>;
  now?: () => number;
}) {
  const now = o.now ?? Date.now;
  let live = true, buying = false, lastBuy = -Infinity, declines = 0, quietUntil = -Infinity, recent: Record<ItemRequest["kind"], number[]> = { buy: [], owns: [] };
  const reply = (w: Win, id: string, a: ItemAnswer) => { if (live && o.target() === w) w.postMessage(itemReply(id, a), "*"); };
  const no = (reason: ItemReason): ItemAnswer => ({ owned: false, reason });
  return {
    stop() { live = false; },
    /** 결제 창이 열려 있거나 보내는 중. 한 판 넣기가 겹치지 않게 본다. */
    get buying() { return buying; },
    handle(e: { source: unknown; origin: string; data: unknown }): void {
      const w = o.target();
      if (!live || !w || e.source !== w || e.origin !== "null") return;
      const m = parseItemRequest(e.data);
      if (!m) return;
      const at = now();
      const lately = recent[m.kind] = recent[m.kind].filter((x) => at - x < 60_000);
      if (lately.length >= (m.kind === "buy" ? ITEM_MAX_PER_MIN : OWNS_MAX_PER_MIN)) { reply(w, m.id, no("too-fast")); return; }
      lately.push(at);
      const item = o.items()?.items.get(m.id);
      if (!item) { reply(w, m.id, no("unknown")); return; }
      if (m.kind === "buy") {
        if (buying || o.otherPaying()) { reply(w, m.id, no("busy")); return; }
        if (at - lastBuy < ITEM_BUY_GAP_MS || at < quietUntil) { reply(w, m.id, no("too-fast")); return; }
        buying = true; lastBuy = at;
      }
      void Promise.resolve().then(() => o.holds(item.id))
        .then((has): ItemAnswer | Promise<ItemAnswer> => has ? { owned: true } : m.kind === "buy" ? o.buy(item) : has === null ? no("unavailable") : { owned: false })
        .catch(() => no("failed"))
        .then((a) => {
          if (m.kind === "buy") {
            buying = false;
            // 창을 닫은 때부터 다시 1.5초(창이 오래 열려 있었어도 곧바로 또 뜨지 않게).
            lastBuy = now();
            declines = !a.owned && a.reason === "declined" ? declines + 1 : 0;
            if (declines >= ITEM_DECLINES) { quietUntil = now() + ITEM_QUIET_MS; declines = 0; }
          }
          reply(w, item.id, a);
        });
    },
  };
}

/* ── 값표 ─────────────────────────────────────────────────────────── */

/** 이 게임이 안에서 파는 것이 있나(서명된 files[] 에 값표가 있고 잠기지 않았다). */
export const sellsInside = (p: Pick<ArcadeProduct, "doc">): boolean => { try { return arcadeHasItems(p.doc); } catch { return false; } };
export const docHashOf = (p: Pick<ArcadeProduct, "doc">): string => arcadeDocHash(p.doc);

function verified(p: ArcadeProduct): VerifiedArcadeProduct {
  const v = verifyArcadeProduct(p.doc);
  if (v.key !== p.id || v.doc.payTo !== p.sellerAddress) throw new Error("arcade-item: mismatch");
  return v;
}
/** 러스트가 준 값표 바이트를 서명 문서에 다시 맞춘다. 틀리면 null(아이템 없음으로 본다). */
export function tableOf(p: ArcadeProduct, bytes: Uint8Array): ArcadeItems | null {
  try { return arcadeItemsFromFile(verified(p), bytes); } catch { return null; }
}

export type ItemPayPlan = { productKey: string; docCid: string; docHash: string; itemId: string; title: string; payTo: string; priceAtoms: string; sellerAtoms: string; feeAtoms: string };
/** 결제 준비: 문서 서명·값표를 다시 확인하고, 값·이름·받는 곳을 거기서만 꺼낸다. 나누기·수수료 주소는 한 판 결제와 같다. */
export function prepareItemPay(p: ArcadeProduct, table: ArcadeItems, itemId: string): ItemPayPlan {
  const v = verified(p), it = arcadeItemsFromFile(v, table.bytes).items.get(itemId);
  if (!it) throw new Error("arcade-item: unknown");
  if (v.doc.payTo === MARKET_FEE_ADDRESS) throw new Error("arcade-item: address");
  const s = splitPrice(it.priceSats, v.doc.feeBps);
  return { productKey: v.key, docCid: p.docCid, docHash: v.docHash, itemId: it.id, title: it.title, payTo: v.doc.payTo,
    priceAtoms: it.priceSats, sellerAtoms: String(s.sellerAtoms), feeAtoms: String(s.feeAtoms) };
}

export type ItemRange = { count: number; min: string; max: string };
export function rangeOf(items: Iterable<Pick<ArcadeItem, "priceSats">>): ItemRange | null {
  const all = [...items].map((i) => BigInt(i.priceSats)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return all.length ? { count: all.length, min: String(all[0]), max: String(all[all.length - 1]) } : null;
}

/* ── 올리기: 표 ⇄ rv-items.json ─────────────────────────────────────── */

export type ItemRow = { title: string; id: string; price: string };
/** 폴더에 있는 값표 글 → 줄들. 틀리면 사람 말로 된 이유. (서명 전이라 자기 크기·해시로 만든 자리 문서에 맞춰 core 의 같은 검사를 쓴다.) */
export function readItemsText(text: string): { items: ArcadeItem[] } | { problem: string } {
  const bytes = utf8(text);
  const v = { key: "", docHash: "", doc: { feeBps: 100, files: [{ path: ARCADE_ITEMS_FILE, size: bytes.length, sha256: sha256Hex(bytes) }] } } as unknown as VerifiedArcadeProduct;
  try { return { items: [...arcadeItemsFromFile(v, bytes).items.values()] }; } catch (e) {
    const code = e instanceof ArcadeItemsError ? e.code : "";
    return { problem: code === "items-price" ? "rv-items.json 의 값이 맞지 않아요(0보다 크고 10만 RVN 까지)."
      : code === "items-id" ? "rv-items.json 의 상품 코드(id)가 맞지 않거나 겹쳐요(영문 소문자·숫자·빼기, 32자까지)."
      : code === "items-title" ? "rv-items.json 의 이름이 맞지 않아요(1~60자, 앞뒤 빈칸 없이)."
      : "rv-items.json 을 읽지 못했어요. 아래 표에 다시 적으면 새로 만들어 드려요." };
  }
}
/** atoms → 칸에 적는 RVN 글(끝의 0 없이). */
export function rvnField(atoms: string): string {
  const b = BigInt(atoms), f = String(b % 100_000_000n).padStart(8, "0").replace(/0+$/, "");
  return `${b / 100_000_000n}${f ? "." + f : ""}`;
}
/** 이름에서 id 제안: 영문·숫자가 있으면 그것으로, 없으면 item-N(뜻을 지어내지 않는다). */
export function suggestItemId(title: string, n: number, used: readonly string[] = []): string {
  const base = title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 28).replace(/^-+|-+$/g, "") || `item-${n}`;
  let id = base;
  for (let i = 2; used.includes(id); i++) id = `${base}-${i}`;
  return id;
}
const atomsOf = (s: string): bigint | null => {
  const m = /^\s*(\d{1,11})(?:\.(\d{1,8}))?\s*$/.exec(s);
  return m ? BigInt(m[1]) * 100_000_000n + BigInt((m[2] ?? "").padEnd(8, "0") || "0") : null;
};
export type ItemField = "title" | "id" | "price";
/** 값 칸 하나의 문제(없으면 null). 비어 있는 것은 「확인하기」를 누른 뒤에만 문제다. */
export function priceProblem(price: string): string | null {
  const atoms = atomsOf(price);
  if (atoms === null) return "값은 숫자로 적어 주세요(예: 0.5).";
  if (atoms === 0n) return "값은 0보다 커야 해요. 공짜로 줄 것은 적지 않아도 돼요.";
  if (atoms > MAX_PRICE_ATOMS) return "값은 10만 RVN 까지 적을 수 있어요.";
  try { splitPrice(atoms, 100); } catch { return "값이 너무 작아요."; }
  return null;
}
/** 표 → 값표 파일 글. 다 비운 줄은 건너뛴다. 줄이 없으면 text "". 문제가 있으면 줄 번호(1부터)·칸·이유. */
export function itemsTextOf(rows: readonly ItemRow[]): { text: string } | { row: number; field: ItemField; problem: string } {
  const out: ArcadeItem[] = [];
  for (let i = 0; i < rows.length; i++) {
    const title = rows[i].title.normalize("NFC").trim(), id = rows[i].id.trim(), price = rows[i].price.trim();
    if (!title && !price) continue;
    const bad = (field: ItemField, problem: string) => ({ row: i + 1, field, problem });
    if (!title || title.length > ARCADE_ITEMS_LIMITS.title) return bad("title", "이름을 1~60자로 적어 주세요.");
    if (!ARCADE_ITEM_ID.test(id)) return bad("id", "상품 코드는 영문 소문자·숫자·빼기로 32자까지 적어 주세요.");
    if (out.some((x) => x.id === id)) return bad("id", "같은 상품 코드가 두 번 있어요.");
    const wrong = priceProblem(price);
    if (wrong) return bad("price", wrong);
    out.push({ id, priceSats: String(atomsOf(price)), title });
  }
  if (!out.length) return { text: "" };
  if (out.length > ARCADE_ITEMS_LIMITS.items) return { row: ARCADE_ITEMS_LIMITS.items + 1, field: "title", problem: "50개까지 적을 수 있어요." };
  const text = new TextDecoder().decode(encodeArcadeItems(out)), back = readItemsText(text);
  return "problem" in back ? { row: 1, field: "title", problem: back.problem } : { text };
}

/** 게임 만드는 사람이 그대로 복사해 쓰는 코드(정본 규격 rv-app-item v1). 브라우저 시험의 시험 게임이 이 글을 그대로 돌린다. */
export const GAME_SNIPPET = `// RavenVault in-game items (rv-app-item v1). Send the item id only.
// kind: 'buy' opens the payment sheet, 'owns' asks whether it was already bought.
function rvItem(kind, id) {
  return new Promise(function (done) {
    addEventListener('message', function on(e) {
      var m = e.data;
      if (e.source !== parent || !m || m.type !== 'rv-app-item' || m.v !== 1 || m.item !== id) return;
      removeEventListener('message', on);
      done(m); // { owned: true } or { owned: false, reason: 'declined' | 'busy' | ... }
    });
    parent.postMessage({ type: 'rv-app-item', v: 1, [kind]: id }, '*');
  });
}

// Pay-per-play games: the moment you receive a credit ({ credit: true, playId }), tell RavenVault you got it.
// Until you do (or send 'over' for that playId), the paid play is kept and handed back with the SAME playId
// the next time the player inserts a coin. If a game never sends 'got', RavenVault asks the player whether it arrived.
// parent.postMessage({ type: 'rv-arcade', v: 1, event: 'got', playId: m.playId }, '*');

// When the game starts: unlock what the player already has.
// rvItem('owns', 'gold-sword').then(function (m) { if (m.owned) unlockSword(); });
// On your buy button:
// rvItem('buy', 'gold-sword').then(function (m) { if (m.owned) unlockSword(); });
`;
