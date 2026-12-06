/*
 * 장터 「바로 해 보는 게임」(오락실) — 데스크탑의 순수 규칙. 화면·네트워크·키 없음(시험 가능).
 *
 * 폰·웹과 같은 자료 모양·같은 규칙이다(지갑 저장소 phone/ui/arcade/product.ts · pay.ts 를 옮김 — 폰 전용 부품에 기대서 바이트 복사는 못 한다).
 *   · 상품은 판매자가 서명한 문서(rv-arcade-product v1, core/creator/arcade-product.ts)에서만 온다. 받는 주소 = 문서 payTo.
 *   · 목록 = core/creator/arcade-catalog.ts buildArcadeCatalog(체인 `RVLT/*` 자산 ↔ 문서). 「확인 판매자」 = 체인 자산이 그 문서를 가리킨다.
 *   · 예시(가짜) 상품은 데스크탑에 두지 않는다 — 올라온 게임이 없으면 「아직 올라온 게임이 없어요」(대표 지시: 가짜 대신 정직한 빈 화면).
 *   · 게임 주소 = 레이븐볼트 공유 사이트의 확인된 게임 길(/arcade/ipfs/<문서 CID>/<시작 파일>) — 사이트가 문서 sha256·크기를 맞추고
 *     게임 CSP(밖으로 연결 없음)를 붙여 내준다(폰 「링크로 연 게임」과 같은 길). 앱 창 안 iframe sandbox="allow-scripts" 로만 연다.
 *   · 결제 직전 문서를 다시 확인하고(checkArcadeDoc) 나누기는 splitPrice(1%, 올림·먼지 1000) — 러스트 arcade_pay 가 한 번 더 나눠 맞춘다.
 */
import { ARCADE_GENRES, ARCADE_GENRE_LABELS, arcadeSplit, verifyArcadeProduct, type ArcadeGenre, type ArcadeProductDoc } from "../core/creator/arcade-product";
import { type ChainAssetEntry } from "../core/creator/arcade-catalog";
import { mergeArcadeSources, parseArcadeHidden, pickArcadeListings, type ArcadeSourceItem } from "../core/creator/arcade-listing";
import { activeArcadeBlock, arcadeBlockHit, type ArcadeBlock } from "../core/signed-lists/arcade-block";
import { activeSafetyFilter, safetyFilterOn, safetyHit, type SafetyFilter } from "../core/signed-lists/safety-filter";
import { MARKET_FEE_ADDRESS } from "../core/creator/trade-primitives";

export const ARCADE_SITE = "https://ravenvault.ex.erci.se";
/** 게임 iframe 이 열 수 있는 유일한 길 — tauri.conf.json CSP frame-src 와 같아야 한다(시험). */
export const ARCADE_LINK_BASE = `${ARCADE_SITE}/arcade/ipfs/`;
export const ARCADE_FEE_ADDRESS = MARKET_FEE_ADDRESS;

export type ArcadeProduct = {
  /** 판매자 주소 + 문서 id (arcadeKeyOf). */
  id: string;
  title: string;
  description: string;
  priceSats: number;
  sellerName: string;
  sellerAddress: string;
  assetName?: string;
  verified: boolean;
  /** 'verified' = 체인 RVLT/<가게> 자산(확인 판매자) · 'open' = Nostr 알림 쪽지(일반 판매자, 누구나 0 RVN 으로 올림). */
  listing: "verified" | "open";
  minutes: number;
  genre: ArcadeGenre;
  /** 상품 문서가 있는 CID(체인 자산의 ipfs_hash) — 게임 길·결제 기록이 이것으로 묶인다. */
  docCid: string;
  entry: string;
  /** 시작 파일이 잠긴 게임(열쇠 전달 방식 대표 결정 대기) — 아직 열 수 없다. */
  locked: boolean;
  doc: ArcadeProductDoc;
  /** 12-07 일반 판매자 알림 쪽지의 겉봉투 Nostr 공개키(64자 hex) — 서명된 오락실 차단 목록(npub)·신고 글. 확인 판매자는 없음. */
  sellerNpub?: string;
};

/**
 * 12-07 P5 — 서명된 오락실 차단 목록(core/signed-lists/arcade-block.ts, 지갑과 같은 파일)에 걸렸나: 문서 CID · 판매자 주소·받는 주소 · 알림 쪽지 npub.
 * 걸리면 목록에 넣지 않고(productsFromSources) 게임 주소도 만들지 않는다(gameUrl). 확인 판매자도 막는다.
 */
export function productBlocked(p: Partial<Pick<ArcadeProduct, "docCid" | "doc" | "sellerAddress" | "sellerNpub">>, block: ArcadeBlock = activeArcadeBlock(), safety: SafetyFilter = activeSafetyFilter()): boolean {
  // 12-07 권장 안전 필터(core/signed-lists/safety-filter.ts — 좁은 키·공개 목록·사유 코드)도 같은 자리에서 본다.
  // 사용자가 설정에서 필터를 끄면 둘 다 보지 않는다(숨김은 권장이지 강제가 아니다 — 대표 위임 판정 12-07).
  if (!safetyFilterOn()) return false;
  const target = { docCid: p.docCid ?? null, seller: p.doc?.seller ?? null, payTo: p.doc?.payTo ?? p.sellerAddress ?? null, npub: p.sellerNpub ?? null };
  return arcadeBlockHit(block, target) !== null || safetyHit(safety, target) !== null;
}

const shopOf = (d: ArcadeProductDoc) => d.assetName ? d.assetName.replace(/^RVLT\//, "").split(/[/#]/)[0] : `${d.seller.slice(0, 6)}…${d.seller.slice(-4)}`;

/** 목록 한 줄(서명 확인 끝 — core mergeArcadeSources) → 화면이 받는 상품. docCid = 그 문서의 CID(체인 자산 ipfs_hash 또는 알림 쪽지 docCid). */
export function productFromSourceItem(item: Pick<ArcadeSourceItem, "key" | "verified" | "listing" | "genre" | "docCid" | "verifiedDoc">): ArcadeProduct {
  const d = item.verifiedDoc.doc, price = Number(d.priceSats);
  if (!Number.isSafeInteger(price) || price < 0) throw new Error("arcade-price");
  return {
    id: item.key, title: d.title, description: d.description, priceSats: price, sellerName: shopOf(d), sellerAddress: d.payTo,
    ...(d.assetName ? { assetName: d.assetName } : {}), verified: item.verified, listing: item.listing, minutes: d.x.arcade.minutes, genre: item.genre,
    docCid: item.docCid, entry: d.entry, locked: !!d.lock?.paths.includes(d.entry), doc: d,
  };
}

/** base64 → 바이트(러스트 arcade_catalog_sources 의 docs 값). 틀리면 null. */
export function bytesOfBase64(b64: unknown): Uint8Array | null {
  if (typeof b64 !== "string" || b64.length > 800_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
  try { return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); } catch { return null; }
}

/**
 * 러스트 답 { assets:[{name, ipfsHash}], docs:{cid: base64}, open:{ events:[…], docs:{cid: base64}, hidden } } → 상품 목록. 답의 모양을 믿지 않는다(틀린 칸은 버린다).
 * 두 출처를 core mergeArcadeSources 로 합친다: 확인 판매자(체인 자산 → 문서, 「문서의 assetName = 그 자산」) 먼저, 그다음 일반 판매자
 * (Nostr kind 31405 쪽지 — 겉봉투·판매자 서명·docHash·문서 서명을 모두 다시 확인). 숨김 목록은 일반 판매자에만. hide = 내가 신고한 게임(이 컴퓨터).
 */
export function productsFromSources(raw: unknown, o: { now?: number; hide?: readonly string[]; block?: ArcadeBlock } = {}): { items: ArcadeProduct[]; dropped: number; openCount: number } {
  const r = raw && typeof raw === "object" ? raw as { assets?: unknown; docs?: unknown; open?: unknown } : {};
  const assets: ChainAssetEntry[] = (Array.isArray(r.assets) ? r.assets : [])
    .filter((a): a is { name: string; ipfsHash?: unknown } => !!a && typeof a === "object" && typeof (a as any).name === "string")
    .map((a) => ({ name: a.name, ipfsHash: typeof a.ipfsHash === "string" ? a.ipfsHash : null }));
  const bytesMap = (m: unknown) => {
    const out: Record<string, Uint8Array> = {};
    if (m && typeof m === "object") for (const [cid, b64] of Object.entries(m as Record<string, unknown>)) { const b = bytesOfBase64(b64); if (b) out[cid] = b; }
    return out;
  };
  const open = r.open && typeof r.open === "object" ? r.open as { events?: unknown; docs?: unknown; hidden?: unknown } : {};
  const merged = mergeArcadeSources({
    assets, docsByCid: bytesMap(r.docs), listings: Array.isArray(open.events) ? open.events : [], listingDocs: bytesMap(open.docs),
    hidden: parseArcadeHidden(open.hidden), ...(o.now ? { now: o.now } : {}),
  });
  const hide = new Set(o.hide ?? []);
  // 알림 쪽지 겉봉투 npub — 차단 목록(kind npub)과 신고 글이 쓴다(서명 확인은 pickArcadeListings 가 한다).
  const npubOf = new Map(pickArcadeListings(Array.isArray(open.events) ? open.events : [], o.now ?? Math.floor(Date.now() / 1000)).map((l) => [l.key, l.nostrPubkey]));
  const block = o.block ?? activeArcadeBlock();
  const items: ArcadeProduct[] = [];
  for (const it of merged.items) {
    if (hide.has(it.key)) continue;
    try {
      const p = productFromSourceItem(it), npub = it.listing === "open" ? npubOf.get(it.key) : undefined;
      const item = npub ? { ...p, sellerNpub: npub } : p;
      if (productBlocked(item, block)) continue;
      items.push(item);
    } catch { /* 값이 틀린 문서는 그리지 않는다 */ }
  }
  return { items, dropped: merged.dropped.length, openCount: merged.openCount };
}

/** 게임 시작 주소. 확인된 게임 길 아래의 https 주소만, 아니면 null(iframe 을 만들지 않는다). */
export function gameUrl(p: Pick<ArcadeProduct, "docCid" | "entry" | "locked"> & Partial<Pick<ArcadeProduct, "doc" | "sellerAddress" | "sellerNpub">>, block?: ArcadeBlock): string | null {
  if (p.locked) return null;
  // 12-07 차단 목록에 걸린 게임은 주소를 만들지 않는다(목록이 늦게 와도 · 열린 페이지에서 눌러도).
  if (productBlocked(p, block)) return null;
  if (!/^[A-Za-z0-9]{46,100}$/.test(p.docCid)) return null;
  if (!/^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(p.entry)) return null;
  if (p.entry.split("/").some((s) => s === "." || s === "..")) return null;
  const href = `${ARCADE_LINK_BASE}${p.docCid}/${p.entry}`;
  return href.startsWith(ARCADE_LINK_BASE) ? href : null;
}

/** 표지 그림 — 게임 폴더 맨 위의 cover.png/jpg/webp(파일 목록에 있고 잠기지 않은 것만). 없으면 null(색 칸 그대로). */
export const COVER_FILES = ["cover.png", "cover.webp", "cover.jpg"] as const;
export function coverUrl(p: Pick<ArcadeProduct, "docCid" | "doc">): string | null {
  if (!/^[A-Za-z0-9]{46,100}$/.test(p.docCid)) return null;
  const files = Array.isArray((p.doc as { files?: unknown })?.files) ? (p.doc as { files: { path?: unknown }[] }).files : [];
  const locked = new Set(Array.isArray(p.doc?.lock?.paths) ? p.doc.lock!.paths : []);
  const hit = COVER_FILES.find((name) => files.some((f) => f?.path === name) && !locked.has(name));
  return hit ? `${ARCADE_LINK_BASE}${p.docCid}/${hit}` : null;
}

/** 11-27 미리보기 영상 — 맨 위 preview.mp4/webm(라비가 올리기 때 떠 둔 몇 초). 규칙은 표지와 같다(파일 목록에 있고 잠기지 않은 것만). */
export const PREVIEW_FILES = ["preview.mp4", "preview.webm"] as const;
export function previewUrl(p: Pick<ArcadeProduct, "docCid" | "doc">): string | null {
  if (!/^[A-Za-z0-9]{46,100}$/.test(p.docCid)) return null;
  const files = Array.isArray((p.doc as { files?: unknown })?.files) ? (p.doc as { files: { path?: unknown }[] }).files : [];
  const locked = new Set(Array.isArray(p.doc?.lock?.paths) ? p.doc.lock!.paths : []);
  const hit = PREVIEW_FILES.find((name) => files.some((f) => f?.path === name) && !locked.has(name));
  return hit ? `${ARCADE_LINK_BASE}${p.docCid}/${hit}` : null;
}

/** 무료 게임만 결제 없이 연다. 한 판마다 내는 게임이라 「이미 산 게임」은 없다(폰과 같은 규칙, 대표 11-03). */
export const playsWithoutPay = (p: Pick<ArcadeProduct, "priceSats">) => p.priceSats === 0;

export const genreLabel = (g: ArcadeGenre): string => ARCADE_GENRE_LABELS[g];
export function genresPresent(items: readonly Pick<ArcadeProduct, "genre">[]): ArcadeGenre[] {
  const have = new Set(items.map((i) => i.genre));
  return ARCADE_GENRES.filter((g) => have.has(g));
}
export const filterByGenre = <T extends Pick<ArcadeProduct, "genre">>(items: readonly T[], g: ArcadeGenre | "all"): T[] =>
  g === "all" ? [...items] : items.filter((i) => i.genre === g);
export function filterProducts<T extends Pick<ArcadeProduct, "title" | "sellerName">>(items: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  return q ? items.filter((i) => i.title.toLowerCase().includes(q) || i.sellerName.toLowerCase().includes(q)) : [...items];
}
/** 확인 판매자 먼저 → 제목(목록 정렬과 같게). */
export const sortProducts = <T extends Pick<ArcadeProduct, "verified" | "title" | "id">>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => Number(b.verified) - Number(a.verified) || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

export class ArcadeDocError extends Error { constructor(readonly code: "no-doc" | "invalid" | "mismatch" | "free" | "split") { super(code); this.name = "ArcadeDocError"; } }
export type ArcadePayPlan = { productId: string; docCid: string; payTo: string; priceAtoms: number; sellerAtoms: number; feeAtoms: number; feeAddress: string };

/**
 * 결제 준비(앱이 준비하고 사람이 보낸다). 서명 문서를 **다시** 확인하고, 화면의 받는 곳·가격이 문서와 정확히 같을 때만 계획을 낸다.
 * 수수료 주소는 코드 고정(문서·목록에서 받지 않는다). 무료 게임은 결제 계획이 없다.
 */
export function prepareArcadePay(p: ArcadeProduct): ArcadePayPlan {
  if (!p.doc) throw new ArcadeDocError("no-doc");
  let v;
  try { v = verifyArcadeProduct(p.doc); } catch { throw new ArcadeDocError("invalid"); }
  if (v.key !== p.id || v.doc.payTo !== p.sellerAddress || v.doc.priceSats !== String(p.priceSats)) throw new ArcadeDocError("mismatch");
  const s = arcadeSplit(v);
  if (s.free) throw new ArcadeDocError("free");
  if (s.payTo !== p.sellerAddress || s.feeAddress !== ARCADE_FEE_ADDRESS || s.payTo === ARCADE_FEE_ADDRESS) throw new ArcadeDocError("split");
  const sellerAtoms = Number(s.sellerAtoms), feeAtoms = Number(s.feeAtoms);
  if (sellerAtoms + feeAtoms !== p.priceSats) throw new ArcadeDocError("split");
  return { productId: p.id, docCid: p.docCid, payTo: p.sellerAddress, priceAtoms: p.priceSats, sellerAtoms, feeAtoms, feeAddress: ARCADE_FEE_ADDRESS };
}

/** atoms → RVN 숫자(화면 글자는 amount-ui fmtRvn 이 만든다). */
export const atomsToRvn = (a: number): number => a / 100_000_000;

/*
 * 「지금 쉬는 중」 — 게임은 판매자 컴퓨터에 산다(11-13 대표). 최근 「지금 할 수 있나」 확인이 실패한 게임은 목록·페이지에 표시하고,
 * 돈을 받기 전에는 늘 다시 확인한다(표시는 참고일 뿐 결제를 막는 것은 그 자리의 확인이다).
 */
export const REST_MS = 10 * 60_000;
export type ReachLog = Map<string, { ok: boolean; at: number }>;
export function noteReach(log: ReachLog, docCid: string, ok: boolean, now: number): void {
  log.set(docCid, { ok, at: now });
  if (log.size > 500) { const first = log.keys().next().value; if (first !== undefined) log.delete(first); }
}
/** 최근(REST_MS 안) 확인이 실패했다. 확인한 적 없거나 오래됐으면 거짓(모르는 것을 쉬는 중이라 하지 않는다). */
export function isResting(log: ReachLog, docCid: string, now: number): boolean {
  const r = log.get(docCid);
  return !!r && !r.ok && now - r.at < REST_MS;
}
