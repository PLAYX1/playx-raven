/*
 * 올려 판 상품(/r 링크)을 장터 목록에 알리고, 남이 알린 상품을 장터에 보인다(2026-12-17 페이블 설계).
 *
 * 규칙은 전부 지갑 core(core/market/product-announce.ts) — 태그 만들기·글 고르기·문서 맞춰 보기를 여기서 다시 쓰지 않는다.
 * 열쇠와 네트워크는 Rust(product_announce.rs): 이야기 열쇠로 글 서명 · 바깥 릴레이가 하나 이상 받아야 성공 · 문서는 고정 출처에서 상품 ID 로만.
 *
 * 🔴 글은 「이런 상품이 있다」는 길잡이일 뿐이다. 제목·값·장르·판매자는 **서명된 지금 판 문서**에서만 읽는다. 글의 r 주소는 부르지 않는다.
 * 🔴 문서를 확인하지 못한 상품은 그리지 않는다(404 = 없음 · 503/끊김 = 「지금은 못 읽었어요」).
 * 🔴 여기서 결제하지 않는다 — 사고 받기는 src/product-buy.ts(지금 판을 다시 확인하고 산다).
 */
import {
  ANNOUNCE_MAX_AGE_SEC, ANNOUNCE_REFRESH_SEC, announceMessage, announceTags, matchAnnounce, parseAnnounce, selectAnnounces, type AnnounceStatus, type ProductAnnounce,
} from "../core/market/product-announce";
import type { ChartProduct } from "../core/market/product-chart";
import type { ChartSong } from "../core/market/music-chart";
import { checkEvent, type NostrEvent } from "../core/talk/event";
import { signMessageWith } from "../core/signer/signmessage";
import { musicGenreOfDoc, type MusicGenre } from "../core/creator/music-genre";
import { doorOfDoc } from "../core/creator/deliver-door";
import { imageRefsOf, previewRefOf } from "../core/media/product-media";
import { productShareUrl } from "../core/creator/product-doc";
import type { ProductLockFile } from "../core/creator/product-lock-shape";
import { verifyProductLock, type VerifiedProductLock } from "../core/creator/product-lock";
import { activeArcadeBlock, arcadeBlockHit, type ArcadeBlock } from "../core/signed-lists/arcade-block";
import type { StoreKeyPort } from "./device-connect";

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const HEX64 = /^[a-f0-9]{64}$/;
const unhex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], b => parseInt(b, 16));
const hexOf = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, "0")).join("");

export { doorOfDoc, ANNOUNCE_MAX_AGE_SEC, ANNOUNCE_REFRESH_SEC, productShareUrl };

/* ── 내 상품 알리기 ─────────────────────────────────────────────── */
/** 묶음 서명(가게 열쇠가 「이 상품을 이 이야기 이름이 알린다」에 한 서명). 상태와 상관없어 내리기·다시 알리기에 그대로 다시 쓴다. */
export type Binding = { author: string; sig: string };
type Rec = Binding & { at?: number; status?: AnnounceStatus };
const STORE = "rv-desk-announce-v1", STORE_MAX = 2000;

/** Rust 가 낸 compact 서명 → core 모양(base64 · 복구 번호 · 자기 확인). 다이제스트가 core 것과 다르면 쓰지 않는다. */
export function bindingSig(productId: string, author: string, seller: string, got: { sig: string; digest: string }): Promise<string> {
  return signMessageWith(async digest => {
    if (hexOf(digest) !== got.digest || !/^[0-9a-f]{128}$/.test(got.sig)) throw new Error("announce-digest");
    return unhex(got.sig);
  }, announceMessage(productId, author), { publicKey: seller });
}

export class AnnounceError extends Error { constructor(readonly code: "no-key" | "relay" | "sign" | "shape") { super(code); } }
export type MyAnnounce = { status: AnnounceStatus; at: number };

export function announcer(invoke: Invoke, storeKey: StoreKeyPort, storage: Storage | null) {
  const all = (): Record<string, Rec> => { try { const v = JSON.parse(storage?.getItem(STORE) ?? "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; } };
  const save = (id: string, r: Rec) => { try { storage?.setItem(STORE, JSON.stringify(Object.fromEntries([...Object.entries(all()).filter(([k]) => k !== id), [id, r]].slice(-STORE_MAX)))); } catch { /* 다음에 다시 서명하면 된다 */ } };
  const author = async (): Promise<string | null> => { const a = String((await invoke<{ author?: string | null }>("product_announce_me"))?.author ?? ""); return HEX64.test(a) ? a : null; };
  return {
    author,
    keep: (productId: string, b: Binding) => save(productId, { ...all()[productId], ...b }),
    /**
     * 알림 글을 올린다(status = active 올리기·다시 알리기 / cancelled 내리기). 바깥 릴레이가 하나 이상 받은 뒤에만 돌아온다.
     * 묶음 서명이 없거나 안 맞으면(다른 이야기 이름으로 바뀜) 가게 열쇠로 다시 받는다 — Rust 가 확인 창을 띄운다.
     */
    async put(product: VerifiedProductLock, status: AnnounceStatus, prevAt = 0): Promise<MyAnnounce> {
      const me = await author();
      if (!me) throw new AnnounceError("no-key");
      const id = product.productId, rec = all()[id], nowSec = Math.floor(Date.now() / 1000);
      const tagsWith = (sig: string) => announceTags({ product, author: me, sig, status, nowSec });
      let tags: string[][] | null = null, sig = rec?.author === me ? rec.sig : "";
      if (sig) { try { tags = tagsWith(sig); } catch { tags = null; } }
      if (!tags) {
        try {
          sig = await signMessageWith(storeKey.signerFor("product-announce", { author: me, productId: id }), announceMessage(id, me), { publicKey: product.doc.seller });
          tags = tagsWith(sig);
        } catch { throw new AnnounceError("sign"); }
        save(id, { ...rec, author: me, sig });
      }
      let r: { at?: number };
      try { r = await invoke<{ at?: number }>("product_announce_publish", { tags, after: Math.max(rec?.at ?? 0, prevAt) || null }); }
      catch (e) { const m = String((e as Error)?.message ?? e); throw new AnnounceError(/NO_TALK_KEY/.test(m) ? "no-key" : /RELAY_NONE/.test(m) ? "relay" : "shape"); }
      const at = Number(r?.at) || nowSec;
      save(id, { author: me, sig, at, status });
      return { status, at };
    },
    /** 내 알림들의 지금 상태 — 릴레이의 내 글과 이 컴퓨터 기록 중 더 새것. 릴레이를 못 읽으면 기록만. */
    async mine(): Promise<Map<string, MyAnnounce>> {
      const out = new Map<string, MyAnnounce>();
      const add = (id: string, m: MyAnnounce) => { const o = out.get(id); if (!o || m.at > o.at || (m.at === o.at && m.status === "cancelled")) out.set(id, m); };
      for (const [id, r] of Object.entries(all())) if (r.at && (r.status === "active" || r.status === "cancelled")) add(id, { status: r.status, at: r.at });
      const me = await author().catch(() => null);
      const raw = me ? await invoke<unknown>("product_announce_mine").catch(() => []) : [];
      for (const ev of events(raw)) { const a = ev.pubkey === me ? parseAnnounce(ev) : null; if (a) add(a.productId, { status: a.status, at: a.createdAt }); }
      return out;
    },
    /** 이 컴퓨터에서 올려 링크가 만들어진 상품들(서명 확인한 것만, 새것이 위). */
    async products(): Promise<VerifiedProductLock[]> {
      const [ids, state] = await Promise.all([invoke<unknown>("product_announce_products"), invoke<{ products?: Array<{ productId?: unknown; doc?: unknown }> }>("auto_deliver_state")]);
      const mine = new Set((Array.isArray(ids) ? ids : []).map(String)), out: VerifiedProductLock[] = [];
      for (const p of Array.isArray(state?.products) ? state.products : []) {
        if (typeof p?.doc !== "string" || !mine.has(String(p.productId))) continue;
        try { out.push(verifyProductLock(JSON.parse(p.doc), { expectedId: String(p.productId) })); } catch { /* 확인 안 되는 문서는 보이지 않는다 */ }
      }
      return out.reverse();
    },
  };
}
export type Announcer = ReturnType<typeof announcer>;

/* ── 장터에 보이기 ──────────────────────────────────────────────── */
export type ProductCard = { door?: string; fileType?: string; productId: string; title: string; /** 표지 그림이 있나(서명 문서 media 칸). */ cover?: boolean; /** 미리듣기 조각이 있나(서명 문서 preview 칸). */ preview?: boolean; priceAtoms: string; kind: "music" | "book" | "digital"; genre?: MusicGenre; seller: string; /** 알린 이야기 이름(가게 열쇠가 서명으로 묶음). */ author: string; at: number; intro: string };
/** 순위에 넣을 것: products = 화면에 그린 상품 · taken = 확인은 됐지만 그리지 않은 상품의 받는 주소(주소가 겹치는지 보는 데만 쓴다). */
export type ProductShelf = { cards: ProductCard[]; /** 글은 있는데 문서를 지금 못 읽은 수. */ unread: number; chart: { products: ChartProduct[]; taken: ChartSong[] } };
const PARALLEL = 4;
const events = (raw: unknown): NostrEvent[] => (Array.isArray(raw) ? raw : []).map(e => { try { return checkEvent(e); } catch { return null; } }).filter((e): e is NostrEvent => !!e);

/** 서명된 차단 목록(오락실·장터가 쓰는 것과 같은 목록)에 걸렸나. */
const blocked = (v: VerifiedProductLock, author: string, block: ArcadeBlock) =>
  arcadeBlockHit(block, { docCid: null, seller: v.doc.seller, payTo: v.doc.payTo, npub: author }) !== null;

export function cardOf(a: ProductAnnounce, v: VerifiedProductLock): ProductCard {
  const g = v.doc.kind === "music" ? musicGenreOfDoc(v.doc) : "other";
  const file: ProductLockFile | undefined = v.holder.lock.files[0];
  const fileType = file?.format && file.format !== "other" ? file.format.toUpperCase()
    : /\.(mp3|wav|m4a|flac|aac|ogg|opus|aiff)$/i.exec(file?.path ?? "")?.[1].toUpperCase();
  return { door: doorOfDoc(v.doc) ?? undefined, fileType, productId: v.productId, title: v.doc.title, priceAtoms: v.doc.price, kind: v.doc.kind as ProductCard["kind"], ...(v.doc.kind === "music" && g !== "other" ? { genre: g } : {}), seller: v.doc.seller, author: a.author, at: a.createdAt, ...(imageRefsOf(v.doc).length ? { cover: true } : {}), ...(previewRefOf(v.doc) ? { preview: true } : {}),
    intro: String((v.doc as { x?: { translations?: { ko?: { description?: unknown } } } }).x?.translations?.ko?.description ?? "") };
}
export async function readShelf(invoke: Invoke, o: { now?: number; block?: ArcadeBlock } = {}): Promise<ProductShelf> {
  const picked = selectAnnounces(events(await invoke<unknown>("product_announce_list")), { nowSec: Math.floor((o.now ?? Date.now()) / 1000) });
  const cards: (ProductCard | null)[] = picked.map(() => null), paid = new Map<string, ChartProduct>(), taken: ChartSong[] = [];
  let next = 0, unread = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, picked.length) }, async () => {
    while (next < picked.length) {
      const i = next++, a = picked[i];
      const r = await invoke<{ status?: number; doc?: unknown }>("product_announce_doc", { productId: a.productId }).catch(() => null);
      if (Number(r?.status) === 404) continue;
      if (Number(r?.status) !== 200) { unread++; continue; }
      const v = matchAnnounce(a, r!.doc);                       // 옛 판·다른 가게·위조 = null → 그리지 않는다
      // 받을 창구가 서명 안에 없는 상품은 사도 못 받는다 — 지갑과 같이 그리지 않는다.
      if (!v) continue;
      if (!doorOfDoc(v.doc) || blocked(v, a.author, o.block ?? activeArcadeBlock())) { taken.push({ song: `taken:${v.productId}`, issuer: a.author, title: "", payTo: [], productPayTo: [v.doc.payTo], publishedAt: 0 }); continue; }
      const c = cards[i] = cardOf(a, v);
      paid.set(c.productId, { productId: c.productId, kind: c.kind, title: c.title, author: a.author, seller: c.seller, sellerAddress: v.sellerAddress, payTo: v.doc.payTo, prices: [c.priceAtoms], publishedAt: a.createdAt, ...(c.genre ? { genre: c.genre } : {}) });
    }
  }));
  const seen = new Set<string>();
  const shown = cards.filter((c): c is ProductCard => !!c && !seen.has(c.productId) && !!seen.add(c.productId));
  return { cards: shown, unread, chart: { products: shown.map(c => paid.get(c.productId)!), taken } };
}

const FRESH_MS = 10 * 60_000;
let held: { at: number; shelf: Promise<ProductShelf> } | null = null;
/** 장터를 열 때 한 번. 10분 안에는 받아 둔 것을 쓰고, 저절로 다시 읽지 않는다(fresh = 사람이 「새로 읽기」를 눌렀을 때). */
export function loadShelf(invoke: Invoke, fresh = false): Promise<ProductShelf> {
  if (!fresh && held && Date.now() - held.at < FRESH_MS) return held.shelf;
  const shelf = readShelf(invoke), mine = { at: Date.now(), shelf };
  held = mine;
  // 못 읽은 것이 있으면 기억하지 않는다 — 다음에 열 때 다시 읽는다.
  shelf.then(s => { if (s.unread && held === mine) held = null; }, () => { if (held === mine) held = null; });
  return shelf;
}
export const forgetShelf = () => { held = null; };
