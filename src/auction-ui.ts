/*
 * 경매 — 데스크탑(12-01, 대표 「데스크탑은 모든 기능이 다 되어야지」). 폰·웹 phone/screens/Auctions.tsx 와 같은 흐름·같은 약속.
 *
 * · 목록은 공개 연결(ravenvault.ex.erci.se/api/auctions?v=3)에서 러스트가 받아 오고, 여기서 core/market/auction.ts(폰 원본 바이트 그대로)로
 *   한 줄씩 서명 확인하며 다시 계산한다 — 서버 판정을 믿지 않고 같은 규칙으로 다시 센다.
 * · 한 묶음 Q개 전량을 한 사람이 낙찰한다(한 점 # 은 Q=1). 등록엔 정확히 Q개만 든 자리가 필요 → 없으면 「묶음 따로 담기」(내 경매 주소로 Q개) 먼저,
 *   확정 뒤 등록. 같은 자리는 두 번 쓰지 않는다(core 가 막는다).
 * · 정산 = 판매자 선서명 + 낙찰자 완성. 결제 기한은 낙찰 확정부터 24시간, 넘기면 판매자가 다음 분에게 새 묶음으로 넘긴다.
 *   이용료: 한 점(#, 1개)만 1% · 수량형 자산은 0(이용료 출력 없음, 12-03 대표 결정).
 * · 시간은 서버 시각 기준(목록 serverTime 과 이 컴퓨터 시계의 차이).
 * · 🔴 열쇠·단어는 이 화면에 오지 않는다. 지갑 암호를 받아 러스트(auction_desk.rs)에 넘기고, 러스트가 서명한 글·제안을
 *   보내기 전에 여기서 core 로 한 번 더 확인한다(verifyAuction · checkAuctionOffer).
 * · 화면에 쓰지 않는 말: UTXO·분할·반쪽 서명·원자 교환. 금색(채운) 단추는 화면에 하나. 단추 글자 두 줄 금지(auction-ui.css nowrap).
 */
import "./auction-ui.css";
import { t, tf, copyHtml, lang } from "./i18n";
import {
  applyAuctionEvent, auctionViews, auctionableAsset, checkAuctionOffer, currentWinner, lotAmount, lotAmountProblem, lotOutpoint, nextInLine,
  payDeadline, usedOutpoints, verifyAuction, winner, assetTradeFeeBps, isUniqueLot, listingFeeSats, AUCTION_FEE_BPS, PLATFORM_ADDRESS,
  type AuctionBody, type AuctionEvent, type AuctionView, type Bid, type Close, type Listing, type ReceivedEvent,
} from "../core/market/auction";
import { computeAlerts, newAlerts, markSeen, encodeSeen, decodeSeen, alertParts, auctionTodoCount, type MarketAlert } from "../core/market/alerts";
import { estimateP2pkhFee } from "../core/wallet-offline/fee";
import { amountToAssetUnits, assetUnitsToAmount } from "../core/wallet-offline/asset-amount";
import { validatePublicCoin, type PublicCoin } from "../core/wallet-offline/assets";
import {
  amountText, closeAtKo, isUnique, liveRow, lotLong, lotShort, payDueLine, perUnitText, priceLine, rvnText, rvnToSats, satsToInput, setAuctionTranslator, summarize, timeLeft,
  type AuctionSummary,
} from "./auction-view";

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export interface AuctionDeps {
  invoke: Invoke;
  errText: (e: unknown) => string;
  /** 지갑 암호를 묻는다(취소하면 null). 받은 암호는 러스트로만 넘긴다. */
  askPassword: (why: string) => Promise<string | null>;
  /** 되돌릴 수 없는 일 앞의 확인(main.ts sure). */
  confirm: (title: string, message: string, ok: string) => Promise<boolean>;
  /** 자산 목록(list_assets) — 올리기에서 고를 자산. */
  listAssets: () => Promise<{ name: string; amount: number; units: number | null }[]>;
  /** 12-02 공통 결제 확인 시트(src/pay-confirm.ts) — 있으면 낙찰 결제 서명 전에 지난다. */
  confirmPay?: (s: import("./pay-confirm").PaySheet) => Promise<boolean>;
}

type Lot = { kind: "list" | "pass"; txid: string; vout: number; asset: string; amount: number; startSats: number; days: number; description: string; madeAt: number; auction?: string };
type Done = { auction: string; txid: string; kind: "purchase" | "withdraw"; at: number };
type Holding = { name: string; total: number; units: number | null };
type View =
  | { at: "row" } | { at: "list"; tab: "browse" | "mine" } | { at: "detail"; id: string }
  | { at: "sell"; step: "pick" | "terms"; prefer?: string };

const KEY = { lots: "rv.auction.lots.v1", pending: "rv.auction.pending.v1", done: "rv.auction.done.v1", seen: "rv.auction.seen.v1" };
const op = (o: { txid: string; vout: number }) => `${o.txid}:${o.vout}`;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const loc = () => (lang === "zh" ? "zh-CN" : lang === "ko" ? "ko-KR" : lang);
function read<T>(key: string, fallback: T): T { try { const v = JSON.parse(localStorage.getItem(key) ?? "null"); return v ?? fallback; } catch { return fallback; } }
function write(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 보관 못 해도 화면은 돈다 */ } }
const sameAmount = (a: number | undefined, b: number) => { try { return a !== undefined && amountToAssetUnits(a) === amountToAssetUnits(b); } catch { return false; } };
/** 사람이 친 수량 → 수(소수 8자리 이내). 쉼표 묶음(1,000)은 받는다. */
function readQty(text: string): number | null {
  let s = text.trim().replace(/\s/g, "");
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
  if (!/^\d+(\.\d{1,8})?$/.test(s)) return null;
  try { return assetUnitsToAmount(amountToAssetUnits(s)); } catch { return null; }
}
const ICON = {
  gavel: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 4.5l5 5M12 7l5 5M9.5 9.5l5 5-2 2-5-5zM4 20l6.5-6.5"/><path d="M3 21h8"/></svg>`,
  token: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 8l4 2.3v4.4L12 17l-4-2.3v-4.4z"/></svg>`,
  lot: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="7" height="7" rx="1.5"/><rect x="13" y="11" width="7" height="7" rx="1.5"/><rect x="8.5" y="4" width="7" height="7" rx="1.5"/></svg>`,
  reload: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  alert: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5L21.5 20h-19z"/><path d="M12 10v4.5"/><path d="M12 17.5v.01"/></svg>`,
  bell: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>`,
};

export function mountAuction(page: HTMLElement, host: HTMLElement, deps: AuctionDeps) {
  setAuctionTranslator((ko, ...values) => tf(ko, ...values), loc());
  let view: View = { at: "row" };
  let me: string | null = null, rows: ReceivedEvent[] = [], skew = 0, loaded = false, loadError = "";
  let busy = false, notice = "", timer: number | null = null, lotTimer: number | null = null;
  // 상세·올리기 안의 단계(확인 칸)
  let bidOpen = false, bidAmount = "", bidReview: Bid | null = null;
  type FundNeed = { need: number; have: number; amountSats: number; fee: number; netFee: number; wallet: number | null };
  let fundNeed: FundNeed | null = null, fundWait: { auction: string; amount: string } | null = null, fundTimer: number | null = null;
  let closeReview = false, purchase: { view: AuctionView; asset: PublicCoin; funding: PublicCoin[]; price: number; networkFee: number; total: number; amount: number } | null = null;
  let holdings: Holding[] | null = null, chosen: Holding | null = null, qty = "", price = "", days: 1 | 3 | 7 = 3, description = "";
  /** 올릴 자산이 하나뿐이거나 자산 화면에서 바로 왔으면 고르기 단계를 건너뛴다(그때는 2단계). */
  let skippedPick = false;
  let bundle: { asset: string; amount: number; startSats: number; days: number; description: string } | null = null;
  let listingReview: { asset: string; amount: number; at: { txid: string; vout: number }; startSats: number; days: number; description: string; lot?: Lot } | null = null;
  let ready: Record<string, boolean> = {};

  const serverNow = () => Date.now() + skew;
  const lots = (): Lot[] => read<Lot[]>(KEY.lots, []).filter((l) => l && typeof l.txid === "string");
  const pending = (): string[] => read<string[]>(KEY.pending, []).filter((s) => typeof s === "string");
  const done = (): Done[] => read<Done[]>(KEY.done, []).filter((d) => d && typeof d.txid === "string");
  const views = () => auctionViews(rows);
  const focus = (on: boolean) => page.classList.toggle("au-focus", on);

  // ── 서버·체인 ────────────────────────────────────────────────
  async function refresh(): Promise<{ rows: ReceivedEvent[]; serverTime: number }> {
    const text = await deps.invoke<string>("auction_list");
    const v = JSON.parse(text);
    if (!Array.isArray(v.rows) || v.rows.length > 2000 || !Number.isSafeInteger(v.serverTime)) throw new Error(t("경매 목록 응답을 확인해 주세요."));
    let next: ReceivedEvent[] = [], last = 0;
    for (const row of v.rows) {
      if (!Number.isSafeInteger(row.sequence) || row.sequence <= last || !Number.isSafeInteger(row.receivedAt)) throw new Error(t("접수 순서가 일치하지 않습니다."));
      last = row.sequence;
      next = applyAuctionEvent(next, verifyAuction(row.event), row.receivedAt);
    }
    rows = next; skew = v.serverTime - Date.now(); loaded = true; loadError = "";
    void hold();
    return { rows, serverTime: v.serverTime };
  }
  async function coins(address: string): Promise<PublicCoin[]> {
    const v = await deps.invoke<any>("auction_chain", { kind: "coins", address });
    if (v?.address !== address || !Array.isArray(v.coins)) throw new Error(t("공개 장부를 읽지 못했어요. 노드와 인터넷 연결을 확인해 주세요."));
    return v.coins.map((c: PublicCoin) => { if (c?.address !== address) throw new Error(t("다른 지갑의 입력입니다.")); return validatePublicCoin(c); });
  }
  async function coin(txid: string, vout: number): Promise<PublicCoin | null> {
    const v = await deps.invoke<any>("auction_chain", { kind: "coin", txid, vout });
    if (v === null) return null;
    if (v?.txid !== txid || v?.vout !== vout) throw new Error(t("조회한 거래 위치가 다릅니다."));
    return validatePublicCoin(v);
  }
  /** 낙찰자 주소의 RVN 목록에서 입찰에 잡아 둔 RVN 을 찾는다. */
  async function fundingFor(bid: ReceivedEvent): Promise<PublicCoin[]> {
    const owned = new Map((await coins(bid.event.address)).map((c) => [op(c), c]));
    return (bid.event.body as Bid).funding.map((f) => {
      const c = owned.get(op(f));
      if (!c || c.assetName || c.address !== bid.event.address) throw new Error(t("입찰에 예약한 RVN을 찾지 못했습니다. 경매 기록을 다시 확인해 주세요."));
      return c;
    });
  }

  // ── 내 것·잡아 둔 자리 ──────────────────────────────────────
  /** 경매가 잡아 둔 내 자리(다른 송금·다른 경매에 쓰면 안 되는 것). replaceBidFor = 그 경매의 내 지난 입찰 RVN 은 새 입찰에 다시 써도 된다. */
  function reservations(replaceBidFor?: string): Set<string> {
    const out = new Set<string>();
    if (!me) return out;
    for (const v of views()) {
      if (v.settlement) continue;
      if (v.listing.event.address === me && !(v.cancel && !v.close)) for (const at of usedOutpoints(v)) out.add(at);
      if (v.cancel || v.listing.event.id === replaceBidFor) continue;
      const top = (() => { try { return winner(v); } catch { return undefined; } })();
      for (const b of v.bids) {
        if (b.event.address !== me) continue;
        const amount = (b.event.body as Bid).amountSats;
        // 낙찰 확정 뒤에는 차례가 넘어올 수 있으니 계속 잡아 둔다. 그 전에는 밀려난 입찰은 푼다.
        if (!v.close && top && (top.event.body as Bid).amountSats > amount) continue;
        for (const f of (b.event.body as Bid).funding) out.add(op(f));
      }
    }
    for (const l of lots()) out.add(op(l));
    for (const raw of pending()) {
      try { const e = JSON.parse(raw) as AuctionEvent; if (e.body.type === "bid") e.body.funding.forEach((f) => out.add(op(f))); if (e.body.type === "listing") out.add(op(e.body)); } catch { /* 깨진 보관본은 건너뛴다 */ }
    }
    return out;
  }
  const opsJson = (set: Set<string>) => [...set].map((s) => { const [txid, vout] = s.split(":"); return { txid, vout: Number(vout) }; });
  async function hold() { if (me) try { await deps.invoke("auction_hold", { outpointsNow: opsJson(reservations()) }); } catch { /* 노드가 꺼져 있으면 다음 읽기 때 다시 */ } }
  function usedHere(): Set<string> {
    const used = new Set<string>();
    for (const v of views()) for (const at of usedOutpoints(v)) used.add(at);
    return used;
  }

  /** 지갑 암호를 받고(경매 지갑을 아직 안 열었으면 같은 암호로 연다). 취소면 null. */
  async function pass(why: string): Promise<string | null> {
    const p = await deps.askPassword(t(why));
    if (!p) return null;
    if (!me) { const r = await deps.invoke<{ address: string }>("auction_open", { passphrase: p }); me = r.address; }
    return p;
  }
  /** 서명(러스트) → core 로 다시 확인 → 창구에 전함. 못 전하면 이 컴퓨터에 보관(「다시 전달」). */
  async function signAndPublish(p: string, body: AuctionBody): Promise<boolean> {
    const text = await deps.invoke<string>("auction_sign", { passphrase: p, body, createdAt: serverNow() });
    const event = verifyAuction(JSON.parse(text));
    if (event.address !== me || JSON.stringify(event.body) !== JSON.stringify(body)) throw new Error(t("서명한 내용이 고른 것과 달라요. 아무것도 보내지 않았어요."));
    return publish(text, event);
  }
  async function publish(text: string, event: AuctionEvent): Promise<boolean> {
    try {
      const r = JSON.parse(await deps.invoke<string>("auction_publish", { event: text }));
      if (verifyAuction(r?.received?.event).id !== event.id) throw new Error("mismatch");
      write(KEY.pending, pending().filter((s) => s !== text));
      await refresh();
      return true;
    } catch (e) {
      const why = deps.errText(e);
      if (!pending().includes(text)) write(KEY.pending, [...pending(), text].slice(-50));
      notice = `${t("서명한 내용을 이 컴퓨터에 보관했어요. 서버가 접수하기 전에는 유효한 입찰이나 낙찰이 아니에요. 마감 전에 「다시 전달」을 눌러 주세요.")} (${why})`;
      return false;
    }
  }
  async function resend() {
    await run(async () => {
      let ok = 0;
      for (const text of pending()) { try { const e = verifyAuction(JSON.parse(text)); if (await publish(text, e)) ok++; } catch { /* 하나 실패해도 나머지 */ } }
      notice = ok ? tf("{0}건을 전달했어요.", ok) : notice;
    });
  }

  /** 한 번에 하나만. 끝나면 다시 그린다. */
  async function run(work: () => Promise<void>) {
    if (busy) return;
    busy = true; notice = ""; paint();
    try { await work(); } catch (e) { notice = deps.errText(e); } finally { busy = false; paint(); }
  }

  // ── 입찰 ────────────────────────────────────────────────────
  /** 입찰 비용 확인: 경매 주소에 따로 담아 둔 RVN 으로 입찰 자금을 고른다. 모자라면 「따로 담기」 칸. quiet = 담기 확인 뒤 자동으로 부를 때. */
  /** 이 경매의 최소 입찰가(다음 입찰가). 읽지 못하면 0 — 그때는 1 RVN 하한만 본다. */
  function minBid(v: AuctionView) { try { const s = summarize(v); return s.nextSats ?? s.priceSats; } catch { return 0; } }
  async function prepareBid(v: AuctionView, quiet = false) {
    const work = async () => {
      const amountSats = rvnToSats(bidAmount);
      const least = minBid(v);
      if (amountSats === null || amountSats < Math.max(100_000_000, least)) throw new Error(tf("다음 입찰 {0}부터예요.", rvnText(Math.max(100_000_000, least))));
      if (!me) { const p = await pass("경매에 쓸 지갑을 열어요"); if (!p) return; }
      const free = reservations(v.listing.event.id);
      const mine = (await coins(me!)).filter((c) => !c.assetName && !free.has(op(c))).sort((a, b) => b.satoshis - a.satoshis);
      // 12-03 대표 결정: 수량형 자산은 이용료 0(출력 없음) — 한 점(#)만 1%. 등록에 적힌 feeBps 가 아니라 자산 종류로 정한다.
      const fee = listingFeeSats(v.listing.event.body as Listing, amountSats), want = amountSats + fee;
      let networkFeeSats = estimateP2pkhFee(2, 4) + 300_000, funding: PublicCoin[] = [];
      for (let i = 0; i <= mine.length; i++) {
        funding = []; let have = 0;
        for (const c of mine) { if (have >= want + networkFeeSats) break; funding.push(c); have += c.satoshis; }
        if (have < want + networkFeeSats) {
          if (quiet) return;
          let wallet: number | null = null;
          try { const w = await deps.invoke<{ confirmed?: number }>("wallet_balance"); wallet = typeof w?.confirmed === "number" ? w.confirmed : null; } catch { wallet = null; }
          fundNeed = { need: want + networkFeeSats, have: mine.reduce((n, c) => n + c.satoshis, 0), amountSats, fee, netFee: networkFeeSats, wallet }; bidReview = null; return;
        }
        const next = estimateP2pkhFee(funding.length + 1, 4) + 300_000; if (next <= networkFeeSats) break; networkFeeSats = next;
      }
      fundNeed = null; fundWait = null; stopFundWatch();
      bidReview = { type: "bid", auction: v.listing.event.id, amountSats, funding: funding.map(({ txid, vout }) => ({ txid, vout })), networkFeeSats };
    };
    if (quiet) { try { await work(); } catch { /* 다음에 다시 본다 */ } paint(); } else await run(work);
  }
  /** 실제로 옮길 금액: 모자란 만큼 + 여유 0.2 RVN(수수료가 조금 늘어도 다시 담지 않게), 최소 1 RVN. */
  const fundMove = (f: FundNeed) => Math.max(100_000_000, f.need - f.have + 20_000_000);
  async function fund(v: AuctionView) {
    const need = fundNeed;
    if (!need) return;
    await run(async () => {
      const p = await pass("입찰에 쓸 RVN을 따로 담아요"); if (!p) return;
      await deps.invoke("auction_fund", { passphrase: p, sats: fundMove(need), keep: opsJson(reservations()) });
      fundNeed = null; fundWait = { auction: v.listing.event.id, amount: bidAmount };
      startFundWatch(v);
    });
  }
  /** 담기가 블록에 들어가면 바로 입찰 확인으로 넘어간다(20초마다 확인). */
  function startFundWatch(v: AuctionView) {
    stopFundWatch();
    fundTimer = window.setInterval(() => {
      if (busy || !fundWait) return;
      if (view.at !== "detail" || view.id !== fundWait.auction) { stopFundWatch(); return; }
      bidAmount = fundWait.amount;
      void prepareBid(v, true);
    }, 20_000);
  }
  function stopFundWatch() { if (fundTimer !== null) { clearInterval(fundTimer); fundTimer = null; } }
  async function submitBid() {
    const body = bidReview; if (!body) return;
    await run(async () => {
      const p = await pass("입찰 내용에 서명해요"); if (!p) return;
      if (await signAndPublish(p, body)) { bidReview = null; bidOpen = false; notice = t("입찰했어요. 입찰만으로는 돈이 나가지 않아요."); }
    });
  }

  // ── 판매자: 낙찰 확정 · 다음 분에게 넘기기 · 제안 회수 · 내리기 ─────
  async function closeAuction(id: string) {
    await run(async () => {
      const fresh = await refresh(), current = auctionViews(fresh.rows).find((x) => x.listing.event.id === id), top = current && winner(current);
      if (!current || current.close || !top || fresh.serverTime < (current.listing.event.body as Listing).closesAt) throw new Error(t("최신 최고 입찰과 마감 시각을 다시 확인해 주세요."));
      const listing = current.listing.event.body as Listing, amount = lotAmount(listing), input = await coin(listing.txid, listing.vout);
      if (!input || input.assetName !== listing.asset || !sameAmount(input.assetAmount, amount)) throw new Error(t("경매 자산을 공개 장부에서 다시 확인해 주세요."));
      const funding = await fundingFor(top);
      const p = await pass("낙찰 확정에 서명해요"); if (!p) return;
      await offerAndClose(p, current, top, input, funding, amount);
      closeReview = false;
    });
  }
  async function offerAndClose(p: string, v: AuctionView, to: ReceivedEvent, input: PublicCoin, funding: PublicCoin[], amount: number, lot?: { txid: string; vout: number }) {
    const b = to.event.body as Bid;
    const terms = { asset: input, seller: me!, price: b.amountSats, buyer: to.event.address, funding, networkFee: b.networkFeeSats, amount };
    const offer = await deps.invoke<string>("auction_offer", { passphrase: p, terms: {
      asset: { txid: input.txid, vout: input.vout }, seller: me, price: b.amountSats, buyer: to.event.address,
      funding: funding.map(({ txid, vout }) => ({ txid, vout })), networkFee: b.networkFeeSats, amountUnits: Number(amountToAssetUnits(amount)),
    } });
    // 폰·웹 낙찰자가 받아들일 모양인지 같은 core 로 다시 본다(다르면 보내지 않는다).
    checkAuctionOffer(offer, terms);
    const body: Close = { type: "close", auction: v.listing.event.id, winningBid: to.event.id, offer, ...(lot ? { lot } : {}) };
    return signAndPublish(p, body);
  }
  async function passPrepare(v: AuctionView) {
    const listing = v.listing.event.body as Listing, amount = lotAmount(listing), at = lotOutpoint(v);
    if (!(await deps.confirm(t("다음 분에게 넘기기"), t("경매 자산을 내 지갑 안에서 새로 담아요. 지난 낙찰 제안은 이 거래가 끝나면 쓸 수 없어요. 담기가 끝나면 다음 분께 같은 묶음을 제안해요."), t("묶고 계속하기")))) return;
    await run(async () => {
      const due = payDeadline(v);
      if (!v.close || due === null || serverNow() < due || !nextInLine(v)) throw new Error(t("결제 기한이 지난 뒤 다음 분에게 넘길 수 있어요."));
      const p = await pass("새 묶음을 담아요"); if (!p) return;
      const keep = reservations(); keep.delete(op(at));
      const r = await deps.invoke<{ txid: string; vout: number }>("auction_lot", { passphrase: p, asset: listing.asset, amountUnits: Number(amountToAssetUnits(amount)), from: at, keep: opsJson(keep) });
      write(KEY.lots, [...lots(), { kind: "pass", txid: r.txid, vout: r.vout, asset: listing.asset, amount, startSats: listing.startSats, days: 3, description: listing.description, madeAt: Date.now(), auction: v.listing.event.id } satisfies Lot]);
      notice = t("새 묶음을 담는 중이에요. 블록에 들어가면 「다음 분에게 제안하기」가 열려요.");
      startLotWatch();
    });
  }
  async function passTo(draft: Lot) {
    await run(async () => {
      const fresh = await refresh(), v = auctionViews(fresh.rows).find((x) => x.listing.event.id === draft.auction), next = v && nextInLine(v);
      if (!v || v.settlement || v.cancel) { write(KEY.lots, lots().filter((l) => op(l) !== op(draft))); throw new Error(t("이미 끝난 경매예요. 준비한 묶음은 내 지갑에 그대로 있어요.")); }
      if (!next || !v.close || fresh.serverTime < payDeadline(v)!) throw new Error(t("결제 기한이 지난 뒤 다음 분에게 넘길 수 있어요."));
      const c = await coin(draft.txid, draft.vout);
      if (!c || c.confirmations < 1 || c.assetName !== draft.asset || !sameAmount(c.assetAmount, draft.amount)) throw new Error(t("묶음이 아직 준비되지 않았어요. 잠시 뒤 다시 눌러 주세요."));
      const funding = await fundingFor(next);
      const p = await pass("다음 분에게 낙찰 제안을 서명해요"); if (!p) return;
      if (await offerAndClose(p, v, next, c, funding, draft.amount, { txid: draft.txid, vout: draft.vout })) {
        write(KEY.lots, lots().filter((l) => op(l) !== op(draft)));
        notice = t("다음 분에게 넘겼어요. 그분의 결제 기한이 지금부터 24시간이에요.");
      }
    });
  }
  async function withdraw(v: AuctionView) {
    const listing = v.listing.event.body as Listing, amount = lotAmount(listing), at = lotOutpoint(v);
    if (!(await deps.confirm(t("낙찰 제안 회수"), t("자산을 내 주소로 옮겨 기존 제안을 무효화합니다. 회수 거래가 먼저 블록에 들어가야 합니다. 그전에 낙찰자가 구매하면 회수되지 않습니다."), t("인증하고 제안 회수")))) return;
    await run(async () => {
      const p = await pass("제안 회수 거래에 서명해요"); if (!p) return;
      const keep = reservations(); keep.delete(op(at));
      const r = await deps.invoke<{ txid: string; vout: number }>("auction_lot", { passphrase: p, asset: listing.asset, amountUnits: Number(amountToAssetUnits(amount)), from: at, keep: opsJson(keep) });
      write(KEY.done, [...done(), { auction: v.listing.event.id, txid: r.txid, kind: "withdraw", at: Date.now() } satisfies Done].slice(-100));
      notice = t("회수 거래를 전달했어요. 블록 완료 전에는 기존 제안으로 구매될 수 있어요. 완료 후 「회수 확인」을 눌러 주세요.");
    });
  }
  async function cancelListing(v: AuctionView) {
    if (!(await deps.confirm(t("경매 내리기"), t("이 경매를 내려요. 지금까지 들어온 입찰은 모두 끝나요."), t("경매 내리기")))) return;
    await run(async () => { const p = await pass("경매 내리기에 서명해요"); if (!p) return; if (await signAndPublish(p, { type: "cancel", auction: v.listing.event.id })) notice = t("경매를 내렸어요."); });
  }
  async function confirmDone(d: Done) {
    await run(async () => {
      const p = await pass(d.kind === "withdraw" ? "회수 확인에 서명해요" : "정산 확인에 서명해요"); if (!p) return;
      if (await signAndPublish(p, { type: d.kind === "withdraw" ? "cancel" : "settlement", auction: d.auction, txid: d.txid })) write(KEY.done, done().filter((x) => x.txid !== d.txid));
    });
  }

  // ── 낙찰자: 결제 ─────────────────────────────────────────────
  async function preparePurchase(v: AuctionView) {
    await run(async () => {
      const payer = currentWinner(v), listing = v.listing.event.body as Listing, offer = v.close?.event.body as Close | undefined, amount = lotAmount(listing);
      if (!offer || !payer || payer.event.address !== me) throw new Error(t("낙찰자 지갑에서 구매를 진행해 주세요."));
      const at = lotOutpoint(v), asset = await coin(at.txid, at.vout);
      if (!asset || asset.assetName !== listing.asset) throw new Error(t("이미 사용된 자산 제안입니다. 다시 조회해 주세요."));
      const b = payer.event.body as Bid, funding = await fundingFor(payer);
      const checked = checkAuctionOffer(offer.offer, { asset, seller: v.listing.event.address, price: b.amountSats, buyer: me!, funding, networkFee: b.networkFeeSats, amount });
      purchase = { view: v, asset, funding, price: b.amountSats, networkFee: checked.networkFee, total: b.amountSats + listingFeeSats(listing, b.amountSats) + checked.networkFee, amount };
    });
  }
  async function buy() {
    const pp = purchase; if (!pp) return;
    await run(async () => {
      const payer = currentWinner(pp.view)!, b = payer.event.body as Bid, offer = (pp.view.close!.event.body as Close).offer;
      const lotName = (pp.view.listing.event.body as Listing).asset;
      if (deps.confirmPay && !(await deps.confirmPay({ receive: pp.amount === 1 ? lotName : `${lotName} × ${pp.amount}`, priceAtoms: pp.price, feeAtoms: listingFeeSats(pp.view.listing.event.body as Listing, pp.price), feeIncluded: false, payTo: pp.view.listing.event.address, networkFeeAtoms: pp.networkFee, ok: "결제하기" }))) return;
      const p = await pass("결제 거래에 서명해요"); if (!p) return;
      const r = await deps.invoke<{ txid: string }>("auction_pay", { passphrase: p, offer, terms: {
        asset: { txid: pp.asset.txid, vout: pp.asset.vout }, seller: pp.view.listing.event.address, price: pp.price, buyer: me,
        funding: pp.funding.map(({ txid, vout }) => ({ txid, vout })), networkFee: b.networkFeeSats, amountUnits: Number(amountToAssetUnits(pp.amount)),
      } });
      const d: Done = { auction: pp.view.listing.event.id, txid: r.txid, kind: "purchase", at: Date.now() };
      write(KEY.done, [...done(), d].slice(-100));
      purchase = null;
      // 정산 기록은 폰·웹처럼 블록에 들어간 뒤 「정산 확인」으로 올린다(보낸 거래가 끝내 안 들어가면 거짓 기록이 된다).
      notice = t("결제 거래를 보냈어요. 블록에 들어가면 자산이 내 지갑에 보여요. 그다음 「정산 확인」을 눌러 주세요.");
    });
  }

  // ── 올리기 ───────────────────────────────────────────────────
  async function loadHoldings(prefer?: string) {
    view = { at: "sell", step: "pick", prefer }; chosen = null; bundle = null; listingReview = null;
    await run(async () => {
      const list = (await deps.listAssets()).filter((a) => a.amount > 0 && auctionableAsset(a.name)).map((a) => ({ name: a.name, total: a.amount, units: a.units }))
        .sort((a, b) => a.name.localeCompare(b.name));
      holdings = list;
      const pick = prefer ? list.find((h) => h.name === prefer) : list.length === 1 ? list[0] : undefined;
      skippedPick = !!pick;
      if (pick) choose(pick);
      else if (prefer) notice = t("이 지갑에서 경매에 올릴 수 있는 수량을 찾지 못했어요. 이미 올린 자산이거나 발행 권한일 수 있어요.");
    });
  }
  function choose(h: Holding) {
    chosen = h; qty = isUnique(h.name) ? "1" : String(h.total); price = ""; days = 3; description = "";
    view = { at: "sell", step: "terms" };
  }
  async function next() {
    const h = chosen; if (!h) return;
    await run(async () => {
      const amount = isUnique(h.name) ? 1 : readQty(qty);
      if (amount === null) throw new Error(t("수량을 확인해 주세요."));
      const problem = lotAmountProblem(amount, h.units ?? undefined); if (problem) throw new Error(tf(problem, h.units ?? 8));
      if (amountToAssetUnits(amount) > amountToAssetUnits(h.total)) throw new Error(t("가진 수량보다 많아요."));
      const startSats = rvnToSats(price); if (startSats === null || startSats < 100_000_000) throw new Error(t("시작가는 1 RVN 이상으로 정해 주세요."));
      if (!me) { const p = await pass("경매에 쓸 지갑을 열어요"); if (!p) return; }
      const reserved = reservations(), used = usedHere();
      const exact = (await coins(me!)).find((c) => c.assetName === h.name && sameAmount(c.assetAmount, amount) && !reserved.has(op(c)) && !used.has(op(c)));
      const terms = { startSats, days, description: description.trim() };
      if (exact) listingReview = { asset: h.name, amount, at: { txid: exact.txid, vout: exact.vout }, ...terms };
      else bundle = { asset: h.name, amount, ...terms };
    });
  }
  async function makeBundle() {
    const b = bundle; if (!b) return;
    await run(async () => {
      const p = await pass("경매에 올릴 묶음을 담아요"); if (!p) return;
      const r = await deps.invoke<{ txid: string; vout: number }>("auction_lot", { passphrase: p, asset: b.asset, amountUnits: Number(amountToAssetUnits(b.amount)), from: null, keep: opsJson(reservations()) });
      write(KEY.lots, [...lots(), { kind: "list", txid: r.txid, vout: r.vout, asset: b.asset, amount: b.amount, startSats: b.startSats, days: b.days, description: b.description, madeAt: Date.now() } satisfies Lot].slice(-20));
      bundle = null; chosen = null; view = { at: "list", tab: "mine" };
      notice = t("묶음을 담는 중이에요. 블록에 들어가면(보통 1~2분) 바로 올릴 수 있어요.");
      startLotWatch();
    });
  }
  async function publishListing() {
    const r = listingReview; if (!r) return;
    await run(async () => {
      const p = await pass("경매 등록에 서명해요"); if (!p) return;
      // 마감은 올리는 순간(서버 시각)부터 고른 기간 — 확인 칸을 오래 열어 둬도 기간이 줄지 않는다.
      const body: Listing = { type: "listing", asset: r.asset, description: r.description, startSats: r.startSats, closesAt: serverNow() + r.days * 86_400_000, txid: r.at.txid, vout: r.at.vout, feeBps: assetTradeFeeBps(r.asset, r.amount) ? AUCTION_FEE_BPS : 0, feeAddress: PLATFORM_ADDRESS, ...(isUnique(r.asset) ? {} : { assetAmount: r.amount }) };
      const ok = await signAndPublish(p, body);
      if (r.lot) write(KEY.lots, lots().filter((l) => op(l) !== op(r.lot!)));
      listingReview = null; chosen = null;
      if (ok) { notice = t("경매에 올렸어요."); const v = views().find((x) => x.listing.event.address === me && op(x.listing.event.body as Listing) === op(r.at)); view = v ? { at: "detail", id: v.listing.event.id } : { at: "list", tab: "mine" }; }
    });
  }
  /** 준비 중 묶음이 확정됐는지 본다(20초마다). 올리기 묶음이 확정되면 확인 칸으로 이어 간다. */
  async function checkLots() {
    const list = lots(); if (!list.length) { stopLotWatch(); return; }
    const seen: Record<string, boolean> = {};
    for (const l of list) { try { const c = await coin(l.txid, l.vout); seen[op(l)] = !!c && c.confirmations >= 1 && c.assetName === l.asset && sameAmount(c.assetAmount, l.amount) && c.address === me; } catch { seen[op(l)] = false; } }
    ready = seen;
    const first = list.find((l) => l.kind === "list" && seen[op(l)]);
    if (first && !listingReview && !busy && view.at !== "row") { listingReview = { asset: first.asset, amount: first.amount, at: { txid: first.txid, vout: first.vout }, startSats: first.startSats, days: first.days, description: first.description, lot: first }; view = { at: "sell", step: "terms" }; }
    paint();
  }
  function startLotWatch() { if (lotTimer === null && lots().length) { void checkLots(); lotTimer = window.setInterval(() => void checkLots(), 20_000); } }
  function stopLotWatch() { if (lotTimer !== null) { clearInterval(lotTimer); lotTimer = null; } }

  // ── 알림 ─────────────────────────────────────────────────────
  function freshAlerts(): MarketAlert[] {
    if (!me) return [];
    // 같은 경매의 알림은 하나만(같은 말을 두 번 보이지 않는다) — 할 일이 큰 것부터.
    const rank: Record<string, number> = { pay_due: 0, my_turn: 0, pass_ready: 1, outbid: 2, won: 3, my_listing_sold: 3, ending_soon: 4, my_auction_bid: 5, lost: 6, auction_closed_unsold: 6 };
    try {
      const fresh = newAlerts(computeAlerts({ me, views: views(), now: serverNow() }), decodeSeen(localStorage.getItem(KEY.seen) ?? "")).sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9));
      const seenAuction = new Set<string>();
      return fresh.filter((a) => { const k = a.auction ?? a.id; if (seenAuction.has(k)) return false; seenAuction.add(k); return true; }).slice(0, 3);
    } catch { return []; }
  }
  function allFresh(): MarketAlert[] { if (!me) return []; try { return newAlerts(computeAlerts({ me, views: views(), now: serverNow() }), decodeSeen(localStorage.getItem(KEY.seen) ?? "")); } catch { return []; } }
  function seeAlerts(list: MarketAlert[]) { try { localStorage.setItem(KEY.seen, encodeSeen(markSeen(decodeSeen(localStorage.getItem(KEY.seen) ?? ""), list))); } catch { /* 다음에 다시 보인다 */ } }
  /** core 알림 문장의 「53 RVN 을」 띄어쓰기를 한국어 화면에서만 붙인다(core 파일은 원본 그대로 둔다). */
  const tidy = (s: string) => (lang === "ko" ? s.replace(/RVN (을|으로|에)(?=\s|[.,]|$)/g, "RVN$1") : s);
  const alertLine = (a: MarketAlert) => { const p = alertParts(a, (n) => amountText(n / 1e8, 8)); return { title: t(p.titleKo), body: tidy(tf(p.bodyKo, ...p.values)) }; };
  /** 알림 띠의 단추는 그 일을 하는 말로(「보기」 대신). */
  const alertAction: Partial<Record<MarketAlert["kind"], string>> = { outbid: "다시 입찰", ending_soon: "다시 입찰", pay_due: "결제하기", my_turn: "결제하기", pass_ready: "넘기기", my_listing_sold: "낙찰 확정", won: "보기", my_auction_bid: "보기", lost: "보기", auction_closed_unsold: "보기" };
  function alertsHtml(list: MarketAlert[]) {
    return list.map((a) => { const l = alertLine(a); return `<div class="au-band${a.kind === "outbid" || a.kind === "pay_due" || a.kind === "my_turn" || a.kind === "pass_ready" ? " warn" : ""}" role="status">${ICON.bell}<span class="au-band-text"><b>${esc(l.title)}</b> · <span translate="no">${esc(l.body)}</span></span>${a.auction ? `<button type="button" class="ghost au-small" data-au-open="${esc(a.auction)}">${copyHtml(alertAction[a.kind] ?? "보기")}</button>` : ""}</div>`; }).join("");
  }

  // ── 그리기 ───────────────────────────────────────────────────
  const noticeHtml = () => (notice ? `<p class="au-notice" role="status">${esc(notice)}</p>` : "");
  let backTo: View = { at: "row" };
  const backLink = (label: string, to: View) => { backTo = to; return `<button type="button" class="au-backlink" data-au-back="1">${esc(`← ${t(label)}`)}</button>`; };
  const rvn2 = (sats: number) => sats === 0 ? "0 RVN" : tf("약 {0} RVN", new Intl.NumberFormat(loc(), { maximumFractionDigits: 2 }).format(sats / 1e8));
  const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
  /** 대체 그림: 자산 이름 첫 글자 + 자산마다 다른 옅은 색(--h 는 그린 뒤 CSSOM 으로 — style 속성은 CSP 가 막는다). */
  function hue(name: string) { let h = 7; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
  /** 그림 글자: # 또는 / 뒤 첫 글자(PLAYX#LIVE001 → L, PLAYX/GOLD → G), 없으면 이름 첫 글자. 「한 점」은 부제에만 적는다. */
  const artLetter = (asset: string) => { const tail = asset.split(/[#/]/).pop() || asset; return (tail.match(/[\p{L}\p{N}]/u)?.[0] ?? asset.match(/[\p{L}\p{N}]/u)?.[0] ?? "#").toUpperCase(); };
  const art = (asset: string, cls = "") => `<span class="au-art${cls}" data-h="${hue(asset)}" aria-hidden="true">${esc(artLetter(asset))}</span>`;
  /** 「오늘 오후 3시 40분 마감」·「내일 새벽 0시 49분 마감」.
   *  「오전 12시」 오독을 막으려고 한국어는 0~5시를 「새벽 N시」로 적는다. 다른 말은 24시간제. */
  function closeAtText(ms: number) {
    if (lang === "ko") return closeAtKo(ms, serverNow());
    const n = new Date(serverNow()), real = new Date(ms), dayKey = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`, tomorrow = new Date(n.getTime() + 86_400_000);
    const day = dayKey(real) === dayKey(n) ? t("오늘") : dayKey(real) === dayKey(tomorrow) ? t("내일") : real.toLocaleDateString(loc(), { month: "short", day: "numeric" });
    return tf("{0} {1} 마감", day, real.toLocaleTimeString(loc(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
  }
  function card(s: AuctionSummary, now: number) {
    const left = timeLeft(s.closesAt - now);
    return `<li><button type="button" class="au-card" data-au-open="${esc(s.id)}" aria-label="${esc([s.asset, lotShort(s.asset, s.amount), priceLine(s), left.text].join(" · "))}">` +
      art(s.asset) +
      `<span class="au-cbody"><span class="au-cname" translate="no" title="${esc(s.asset)}">${esc(s.asset).replace(/([#/])/g, "$1<wbr>")}</span><span class="au-csub">${esc(lotShort(s.asset, s.amount))}</span>` +
      `<span class="au-cprice">${esc(s.state === "live" ? priceLine(s) : rvnText(s.priceSats))}</span><span class="au-cleft${left.urgent && s.state === "live" ? " urgent" : ""}">${esc(s.state === "live" ? left.text : stateText(s.state))}</span></span></button></li>`;
  }
  const stateText = (s: AuctionSummary["state"]) => t(s === "cancelled" ? "내림" : s === "settled" ? "거래 끝" : s === "closed" ? "결제 기다리는 중" : "마감");
  const todoCount = () => (me ? auctionTodoCount(me, views(), serverNow()) : 0);
  /** 끝난(진행 중이 아닌) 경매가 하나라도 있으면 빈 칸 입구를 「지난 경매 보기」로. */
  const pastAny = () => { const now = serverNow(); return views().some((v) => { try { const s = summarize(v); return !(s.state === "live" && s.closesAt > now); } catch { return false; } }); };

  function paintRow() {
    focus(false);
    if (!loaded && !loadError) { host.hidden = true; return; }
    host.hidden = false;
    const now = serverNow(), live = liveRow(rows, now), alerts = freshAlerts(), todo = todoCount();
    const todoBadge = todo ? `<span class="au-todo">${esc(tf("할 일 {0}", todo))}</span>` : "";
    // 진행 중이 있으면 카드 줄, 없으면 카드 한 칸(머리 「경매」 · 없어요 · 올리기 · 보러 가기) — 입구는 한 번씩만.
    host.innerHTML = alertsHtml(alerts) + (live.length
      ? `<div class="au-sec-head"><h3>${copyHtml("진행 중인 경매")}</h3>${todoBadge}<button type="button" class="au-textlink" data-au-all="1">${copyHtml("모두 보기")} ›</button></div>` +
        `<ul class="au-strip">${live.map((s) => card(s, now)).join("")}</ul>`
      : `<div class="au-empty${loadError ? " warn" : ""}"${loadError ? ' role="alert"' : ""}>${loadError ? ICON.alert : ""}<div class="au-empty-text"><h3>${copyHtml("경매")}</h3><p class="meta">${(loadError ? esc(t("경매 목록을 읽지 못했어요. 「다시 읽기」를 눌러 주세요.")).replace(/「[^」]*」/g, (m) => `<span class="au-nb">${m}</span>`) : copyHtml("지금 진행 중인 경매가 없어요."))}</p></div>` +
        `<div class="au-empty-acts">${todoBadge}` + (loadError ? `<button type="button" class="au-main au-mid" data-au-reload="1" ${busy ? "disabled" : ""}>${copyHtml("다시 읽기")}</button></div></div>` :
        `<button type="button" class="au-main au-mid" data-au-sell="1">${copyHtml("+ 경매 올리기")}</button>` +
        (pastAny() ? `<button type="button" class="au-textlink" data-au-all="browse">${copyHtml("지난 경매 보기")} ›</button>` : `<button type="button" class="au-textlink" data-au-all="mine">${copyHtml("내 경매")} ›</button>`) + `</div></div>`));
    if (alerts.length) seeAlerts(allFresh());
  }

  function paintList(tab: "browse" | "mine") {
    focus(true);
    const now = serverNow(), all: { v: AuctionView; s: AuctionSummary }[] = [];
    for (const v of views()) { try { all.push({ v, s: summarize(v) }); } catch { /* 깨진 기록은 건너뛴다 */ } }
    const mineOf = (x: { v: AuctionView; s: AuctionSummary }) => !!me && (x.s.seller === me || x.v.bids.some((b) => b.event.address === me));
    const pool = tab === "mine" ? all.filter(mineOf) : all;
    const live = pool.filter((x) => x.s.state === "live" && x.s.closesAt > now).sort((a, b) => a.s.closesAt - b.s.closesAt);
    const ended = pool.filter((x) => !(x.s.state === "live" && x.s.closesAt > now)).sort((a, b) => b.s.closesAt - a.s.closesAt).slice(0, 40);
    const myLots = tab === "mine" ? lots().filter((l) => l.kind === "list") : [];
    const waiting = pending().length, todo = todoCount();
    host.innerHTML =
      `<div class="au-top">${backLink("장터", { at: "row" })}<h3>${copyHtml("경매")}</h3>` +
      `<button type="button" class="au-main" data-au-sell="1">${copyHtml("+ 경매 올리기")}</button>` +
      `<button type="button" class="au-icon" data-au-reload="1" aria-label="${esc(t("새로 읽기"))}" title="${esc(t("새로 읽기"))}" ${busy ? "disabled" : ""}>${ICON.reload}<span class="au-icon-label" aria-hidden="true">${esc(t("새로 읽기"))}</span></button></div>` +
      `<div class="au-tabs" role="tablist">${(["browse", "mine"] as const).map((k) => `<button type="button" role="tab" aria-selected="${k === tab}" class="${k === tab ? "on" : ""}" data-au-tab="${k}">${copyHtml(k === "browse" ? "둘러보기" : "내 경매")}${k === "mine" && todo ? `<span class="au-count" aria-label="${esc(tf("할 일 {0}", todo))}">${todo}</span>` : ""}</button>`).join("")}</div>` +
      alertsHtml(freshAlerts()) + noticeHtml() + (loadError ? `<p class="danger" role="alert">${esc(loadError)}</p>` : "") +
      (waiting ? `<div class="au-band warn">${ICON.bell}<span class="au-band-text">${esc(tf("서버에 아직 전하지 못한 경매 서명 {0}건", waiting))}</span><button type="button" class="ghost au-small" data-au-resend="1" ${busy ? "disabled" : ""}>${copyHtml("다시 전달")}</button></div>` : "") +
      (myLots.length ? `<h4 class="au-sub">${copyHtml("준비 중")}</h4><ul class="au-lots">${myLots.map((l) => `<li><span translate="no">${esc(l.asset)}</span> · ${esc(lotShort(l.asset, l.amount))} · ${esc(ready[op(l)] ? t("올릴 준비가 됐어요") : t("묶음 준비 중"))}</li>`).join("")}</ul>` : "") +
      `<h4 class="au-sub">${copyHtml("진행 중")}</h4>` +
      (live.length ? `<ul class="au-grid">${live.map((x) => card(x.s, now)).join("")}</ul>` : `<p class="meta">${copyHtml(tab === "mine" ? "참여 중인 경매가 없어요." : "지금 진행 중인 경매가 없어요.")}</p>`) +
      (ended.length ? `<h4 class="au-sub">${copyHtml("끝난 경매")}</h4><ul class="au-grid">${ended.map((x) => card(x.s, now)).join("")}</ul>` : "");
  }

  function paintDetail(id: string) {
    focus(true);
    const v = views().find((x) => x.listing.event.id === id);
    if (!v) { host.innerHTML = `<div class="au-top">${backLink("경매 목록", { at: "list", tab: "browse" })}</div>` + noticeHtml() + `<p class="meta">${copyHtml("이 경매를 목록에서 찾지 못했어요. 새로 읽어 주세요.")}</p>`; return; }
    let s: AuctionSummary; try { s = summarize(v); } catch { host.innerHTML = `<div class="au-top">${backLink("경매 목록", { at: "list", tab: "browse" })}</div><p class="meta">${copyHtml("경매 기록을 읽지 못했어요.")}</p>`; return; }
    const now = serverNow(), listing = v.listing.event.body as Listing, mine = !!me && s.seller === me, top = winner(v), payer = currentWinner(v), nxt = nextInLine(v);
    const ended = now >= s.closesAt, due = payDeadline(v), afterDue = due !== null && now >= due;
    const iPay = !!v.close && !v.settlement && !v.cancel && !!me && payer?.event.address === me;
    const iTop = !v.close && !!top && !!me && top.event.address === me;
    const left = timeLeft(s.closesAt - now), per = perUnitText(s.priceSats, s.amount);
    // 12-03: 수량형 자산은 이용료 0 — 「이용료 1%」 줄·문구를 아예 보이지 않는다(한 점 # 만).
    const feeOf = (price: number) => listingFeeSats(listing, price), charged = assetTradeFeeBps(listing.asset, lotAmount(listing)) > 0;
    const passDraft = lots().find((l) => l.kind === "pass" && l.auction === s.id);
    const canBid = !ended && !mine && !v.close && !v.cancel && !v.settlement;
    if (canBid && !bidAmount) bidAmount = satsToInput(s.nextSats ?? s.priceSats);
    const typed = rvnToSats(bidAmount), least = Math.max(100_000_000, s.nextSats ?? s.priceSats);
    const tooLow = canBid && (typed === null || typed < least);
    /** 입력한 금액의 개당 가격 · 낙찰 시 이용료 1% 포함 금액(실시간). */
    /** 「내 입찰가로 개당 약 0.059 RVN · 낙찰 시 이용료 포함 <b>약 59.59 RVN</b>」(HTML — 금액만 굵게). */
    const bidCalc = (n: number | null) => {
      if (n === null) return "";
      const per = perUnitText(n, s.amount), total = `<b>${esc(rvn2(n + feeOf(n)))}</b>`;
      if (!charged) return per ? esc(tf("내 입찰가로 {0}", "\u0001")).replace("\u0001", esc(per)) : "";
      const text = per ? tf("내 입찰가로 {0} · 낙찰 시 이용료 포함 {1}", "\u0001", "\u0002") : tf("낙찰 시 이용료 포함 {0}", "\u0002");
      return esc(text).replace("\u0001", esc(per ?? "")).replace("\u0002", total);
    };
    let band: { text: string; warn: boolean } | null = null;
    if (v.cancel || v.settlement) band = null;
    else if (ended && iPay) { const p = payDueLine(due! - now); band = { text: v.closes.length > 1 ? tf("내 차례가 왔어요 · {0}", p.text) : p.text, warn: p.urgent }; }
    else if (ended && mine && !v.close && top) band = { text: t("마감됐어요 · 낙찰 확정하기"), warn: true };
    else if (ended && mine && afterDue && nxt) band = { text: t("결제 기한이 지났어요 · 다음 분에게 넘길 수 있어요"), warn: true };
    else if (ended && iTop) band = { text: t("내가 최고가예요"), warn: false };
    // 채운 단추는 하나 — 지금 할 일. 「RVN 담기」는 담기 칸 안에 있다.
    let main: { label: string; act: string } | null = null;
    if (!v.cancel && !v.settlement) {
      if (canBid && fundWait) main = null;
      else if (canBid && fundNeed) main = null;
      else if (canBid && bidReview) main = { label: t("인증하고 입찰하기"), act: "bid-submit" };
      else if (canBid) main = { label: tf("{0} 입찰하기", typed !== null ? rvnText(typed) : "—"), act: "bid-check" };
      else if (iPay && !purchase) main = { label: t("지금 결제하기"), act: "pay-check" };
      else if (iPay && purchase) main = { label: t("인증하고 결제하기"), act: "pay" };
      else if (ended && mine && !v.close && top && !closeReview) main = { label: t("낙찰 확정하기"), act: "close-open" };
      else if (ended && mine && !v.close && top && closeReview) main = { label: t("인증하고 낙찰 확정"), act: "close" };
      else if (mine && afterDue && nxt && !passDraft) main = { label: t("다음 분에게 넘기기"), act: "pass-prep" };
      else if (mine && passDraft && ready[op(passDraft)]) main = { label: t("다음 분에게 제안하기"), act: "pass-to" };
    }
    const status = v.cancel ? "내림" : v.settlement ? "거래 끝" : v.close ? "결제 기다리는 중" : ended ? "마감" : "진행 중";
    const validBids = v.bids.filter((r) => r.receivedAt < listing.closesAt && (r.event.body as Bid).amountSats >= listing.startSats).sort((a, b) => b.sequence - a.sequence);
    const myDone = done().filter((d) => d.auction === s.id);
    const row = (label: string, value: string, strong = false) => `<div class="au-kv${strong ? " strong" : ""}"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;
    const bigPrice = v.close ? tf("낙찰가 {0}", rvnText(s.priceSats)) : priceLine(s);
    // 안심 문구는 단추 아래 한 줄만(담기 칸에는 두지 않는다).
    const calm = fundNeed || fundWait ? "" : canBid ? t(charged ? "입찰만으로는 돈이 나가지 않아요 · 낙찰되면 이용료 1%를 더해 한 번에 맞바꿔요." : "입찰만으로는 돈이 나가지 않아요 · 낙찰되면 한 번에 맞바꿔요.") : !v.cancel && !v.settlement && !closeReview ? t("돈과 자산이 한 번에 맞바꿔져요. 한쪽만 가는 일은 없어요.") : "";
    const fundBox = fundNeed ? (() => {
      const f = fundNeed, move = fundMove(f), short = Math.max(0, f.need - f.have), lacks = f.wallet !== null && f.wallet * 1e8 < move;
      return `<div class="au-box"><h4>${copyHtml("입찰에 쓸 RVN을 따로 담아 둘게요")}</h4>` +
        row(t("입찰가"), rvnText(f.amountSats)) +
        `<div class="au-kv strong"><span>${esc(t("이번에 담을 금액"))}</span><b>${esc(rvn2(move))}</b></div><p class="au-kvnote">${t(charged ? "이용료 1% · 네트워크 수수료 · 여유 0.2 RVN 포함" : "네트워크 수수료 · 여유 0.2 RVN 포함").split(" · ").map((x) => `<span class="au-nb">${esc(x)}</span>`).join("")}</p>` +
        (f.wallet !== null ? `<div class="au-kv au-sub2"><span>${esc(t("내 지갑 잔액"))}</span><b>${esc(rvn2(Math.round(f.wallet * 1e8)))}</b></div>` : "") +
        `<div class="au-morewrap"><details class="au-more"><summary>${copyHtml("금액 내역")}</summary>${row(t("필요한 금액"), rvn2(f.need))}${row(t("입찰가"), rvnText(f.amountSats))}${f.fee ? row(t("이용료 1%"), rvnText(f.fee)) : ""}${row(t("예상 네트워크 수수료"), rvnText(f.netFee))}` +
        `${f.have > 0 ? row(t("따로 담아 둔 금액"), rvn2(f.have)) : ""}${row(t("모자란 금액"), rvn2(short))}${row(t("여유"), "0.2 RVN")}</details></div>` +
        `<p class="au-plan">${copyHtml("내 지갑 안에서만 옮겨요. 보통 1~2분 걸리고, 끝나면 자동으로 이어져요.")}</p>` +
        (lacks ? `<p class="danger">${copyHtml("지갑 잔액이 모자라요. RVN을 먼저 받아 주세요.")}</p>` : "") +
        `<div class="au-row"><button type="button" class="au-main" data-au-x="fund" ${busy || lacks ? "disabled" : ""}>${esc(busy ? t("처리 중…") : tf("{0} 담기", rvn2(move)))}</button><button type="button" class="ghost" data-au-x="fund-cancel">${copyHtml("그만두기")}</button></div></div>`;
    })() : "";
    host.innerHTML = `<div class="au-top">${backLink("경매 목록", { at: "list", tab: "browse" })}</div>` +
      (band ? `<div class="au-band${band.warn ? " warn" : ""}" role="status">${ICON.bell}<span class="au-band-text">${esc(band.text)}</span></div>` : "") +
      `<article class="au-page">${art(s.asset, " big")}<div class="au-info">` +
      `<div class="au-namerow"><h3 translate="no">${esc(s.asset)}</h3><span class="au-state${status === "진행 중" ? " ok" : status === "결제 기다리는 중" ? " warn" : ""}">${copyHtml(status)}</span></div>` +
      `<p class="meta au-lot">${esc(lotLong(s.asset, s.amount))}</p>` +
      `<p class="au-seller">${mine ? copyHtml("내 경매") : `${esc(t("판매자 지갑"))} · <span translate="no" title="${esc(s.seller)}">${esc(short(s.seller))}</span>`}</p>` +
      (s.description ? `<section class="au-desc"><h4>${copyHtml("판매자 설명")}</h4><p translate="no">${esc(s.description)}</p></section>` : "") +
      `<div class="au-priceline"><span class="au-big">${esc(bigPrice)}</span>${!ended ? `<span class="au-left${left.urgent ? " urgent" : ""}">${esc(left.text)}</span>` : ""}</div>` +
      `<p class="meta">${esc([!ended ? closeAtText(s.closesAt) : "", per ?? ""].filter(Boolean).join(" · "))}</p>` +
      (canBid && !bidReview && !fundNeed && !fundWait && bidOpen
        ? `<div class="au-labelrow"><label for="au-bid">${copyHtml("입찰 금액")}</label><button type="button" class="au-textlink" data-au-x="bid-close">${copyHtml("닫기")}</button></div>` +
          `<div class="au-inwrap"><input id="au-bid" inputmode="decimal" autocomplete="off" value="${esc(bidAmount)}" aria-describedby="au-bid-help" aria-invalid="${tooLow}" /><span class="au-suffix">RVN</span></div>` +
          `<div class="au-chips"><button type="button" class="ghost au-chip" data-au-add="3">+3</button><button type="button" class="ghost au-chip" data-au-add="10">+10</button><button type="button" class="ghost au-chip" data-au-x="bid-reset">${copyHtml("추천가로")}</button></div>` +
          `<p class="meta au-help${tooLow ? " bad" : ""}" id="au-bid-help">${esc(tf(tooLow ? "다음 입찰 {0}부터예요." : "다음 입찰 {0}부터", rvnText(least)))}</p>` +
          `<p class="meta au-calc" id="au-bid-calc">${bidCalc(typed)}</p>` : "") +
      fundBox +
      (fundWait ? `<div class="au-box au-progress" role="status"><span class="au-spin" aria-hidden="true"></span><b>${copyHtml("담는 중 · 보통 1~2분")}</b><span class="meta">${copyHtml("끝나면 바로 입찰 확인으로 넘어가요.")}</span></div>` : "") +
      (bidReview ? `<div class="au-box"><h4>${copyHtml("입찰 비용 확인")}</h4>${row(t("입찰가"), rvnText(bidReview.amountSats))}${charged ? row(t("이용료 1%"), rvnText(feeOf(bidReview.amountSats))) : ""}${row(t("예상 네트워크 수수료"), rvnText(bidReview.networkFeeSats))}${row(t("낙찰되면 모두"), rvnText(bidReview.amountSats + feeOf(bidReview.amountSats) + bidReview.networkFeeSats), true)}<p class="meta">${copyHtml("입찰에 쓸 RVN은 다른 송금에 쓰이지 않게 잡아 둬요. 더 높은 입찰이 들어오거나 경매가 끝나면 풀려요.")}</p><button type="button" class="ghost" data-au-x="bid-cancel">${copyHtml("그만두기")}</button></div>` : "") +
      (purchase && purchase.view.listing.event.id === s.id ? `<div class="au-box"><h4>${copyHtml("결제 전 확인")}</h4><p class="meta">${esc(lotLong(s.asset, purchase.amount))}</p>${row(t("낙찰가"), rvnText(purchase.price))}${charged ? row(t("이용료 1%"), rvnText(feeOf(purchase.price))) : ""}${row(t("네트워크 수수료"), rvnText(purchase.networkFee))}${row(t("모두"), rvnText(purchase.total), true)}<button type="button" class="ghost" data-au-x="pay-cancel">${copyHtml("그만두기")}</button></div>` : "") +
      (closeReview && top ? `<div class="au-box"><h4>${copyHtml("낙찰 확정")}</h4><p class="meta">${esc(lotLong(s.asset, s.amount))}</p>${row(t("판매 대금"), rvnText((top.event.body as Bid).amountSats), true)}<p class="meta">${copyHtml("확정하면 낙찰자가 24시간 안에 결제할 수 있어요.")}</p><button type="button" class="ghost" data-au-x="close-cancel">${copyHtml("그만두기")}</button></div>` : "") +
      (passDraft && !ready[op(passDraft)] ? `<p class="meta au-wait">${copyHtml("묶음 준비 중")}</p>` : "") +
      noticeHtml() +
      (main ? `<div class="au-acts"><button type="button" class="au-main" data-au-x="${main.act}" ${busy || (main.act === "bid-check" && tooLow) ? "disabled" : ""}>${esc(busy ? t("처리 중…") : main.label)}</button>` +
        (main.act === "bid-check" && !bidOpen ? `<button type="button" class="ghost au-other" data-au-x="bid-open">${copyHtml("다른 금액으로")}</button>` : "") + `</div>` : "") +
      (calm ? `<p class="meta au-calm">${esc(calm)}</p>` : "") +
      (validBids.length ? `<details class="au-bids"><summary>${esc(tf("입찰 {0}번", validBids.length))}</summary><ul>${validBids.map((r) => `<li>${esc(rvnText((r.event.body as Bid).amountSats))} · ${esc(new Date(r.receivedAt).toLocaleString(loc(), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}${me && r.event.address === me ? ` · ${esc(t("내 입찰"))}` : ""}</li>`).join("")}</ul></details>` : "") +
      `<div class="au-tools">` +
      (mine && !v.close && !v.cancel && !v.settlement ? `<button type="button" class="ghost" data-au-x="cancel" ${busy ? "disabled" : ""}>${copyHtml("경매 내리기")}</button>` : "") +
      (mine && v.close && !v.cancel && !v.settlement ? `<button type="button" class="ghost" data-au-x="withdraw" ${busy ? "disabled" : ""}>${copyHtml("낙찰 제안 회수")}</button>` : "") +
      (v.close && !v.cancel && !v.settlement ? myDone.map((d) => `<button type="button" class="ghost" data-au-done="${esc(d.txid)}" ${busy ? "disabled" : ""}>${copyHtml(d.kind === "withdraw" ? "회수 확인" : "정산 확인")}</button>`).join("") : "") +
      (mine && v.cancel ? `<button type="button" class="ghost" data-au-x="relist">${copyHtml("다시 올리기")}</button>` : "") +
      `</div></div></article>`;
    const input = host.querySelector<HTMLInputElement>("#au-bid");
    const mainBtn = host.querySelector<HTMLButtonElement>('.au-main[data-au-x="bid-check"]');
    // 입력이 바뀔 때마다: 단추 금액을 따라가고, 최소 입찰가보다 낮으면 바로 알리고 단추를 잠근다.
    const relabel = () => {
      const n = rvnToSats(bidAmount), low = n === null || n < least;
      if (mainBtn) { mainBtn.textContent = tf("{0} 입찰하기", n !== null ? rvnText(n) : "—"); mainBtn.disabled = busy || low; }
      const help = host.querySelector<HTMLElement>("#au-bid-help");
      if (help) { help.textContent = tf(low ? "다음 입찰 {0}부터예요." : "다음 입찰 {0}부터", rvnText(least)); help.classList.toggle("bad", low); }
      input?.setAttribute("aria-invalid", String(low));
      const calc = host.querySelector<HTMLElement>("#au-bid-calc"); if (calc) calc.innerHTML = bidCalc(n);
    };
    if (input) input.oninput = () => { bidAmount = input.value; relabel(); };
    host.querySelectorAll<HTMLElement>("[data-au-add]").forEach((b) => { b.onclick = () => { const n = rvnToSats(bidAmount) ?? (s.nextSats ?? s.priceSats); bidAmount = satsToInput(n + Number(b.dataset.auAdd) * 1e8); if (input) input.value = bidAmount; relabel(); }; });
    host.querySelectorAll<HTMLElement>("[data-au-done]").forEach((b) => { b.onclick = () => { const d = myDone.find((x) => x.txid === b.dataset.auDone); if (d) void confirmDone(d); }; });
    host.querySelectorAll<HTMLElement>("[data-au-x]").forEach((b) => {
      b.onclick = () => {
        switch (b.dataset.auX) {
          case "bid-open": bidOpen = true; paint(); host.querySelector<HTMLInputElement>("#au-bid")?.focus(); break;
          case "bid-close": bidOpen = false; bidAmount = satsToInput(s.nextSats ?? s.priceSats); paint(); break;
          case "bid-reset": bidAmount = satsToInput(s.nextSats ?? s.priceSats); if (input) input.value = bidAmount; relabel(); break;
          case "bid-check": void prepareBid(v); break;
          case "bid-cancel": bidReview = null; paint(); break;
          case "bid-submit": void submitBid(); break;
          case "fund": void fund(v); break;
          case "fund-cancel": fundNeed = null; paint(); break;
          case "pay-check": void preparePurchase(v); break;
          case "pay": void buy(); break;
          case "pay-cancel": purchase = null; paint(); break;
          case "close-open": closeReview = true; paint(); break;
          case "close": void closeAuction(s.id); break;
          case "close-cancel": closeReview = false; paint(); break;
          case "pass-prep": void passPrepare(v); break;
          case "pass-to": if (passDraft) void passTo(passDraft); break;
          case "withdraw": void withdraw(v); break;
          case "cancel": void cancelListing(v); break;
          case "relist": void loadHoldings(s.asset).then(paint); break;
        }
      };
    });
  }

  const atMax = () => !!chosen && readQty(qty) !== null && amountToAssetUnits(readQty(qty)!) >= amountToAssetUnits(chosen.total);
  /** 수량 문제(없으면 ""): 숫자 아님 · 자릿수 · 가진 수량 초과. */
  const qtyProblem = () => {
    if (!chosen || isUnique(chosen.name)) return "";
    const a = readQty(qty); if (a === null) return t("수량을 확인해 주세요.");
    const p = lotAmountProblem(a, chosen.units ?? undefined); if (p) return tf(p, chosen.units ?? 8);
    return amountToAssetUnits(a) > amountToAssetUnits(chosen.total) ? t("가진 수량보다 많아요.") : "";
  };
  const priceProblem = () => { const v = rvnToSats(price); return v === null || v < 100_000_000; };
  const priceHelp = () => !price.trim() ? t("시작가를 정하면 다음으로 넘어갈 수 있어요.") : priceProblem() ? t("시작가는 1 RVN 이상으로 정해 주세요.") : chosen && isUniqueLot(chosen.name, 1) ? t("낙찰자가 이용료 1%를 더 내요.") : t("이용료는 없어요. 낙찰자는 네트워크 수수료만 따로 내요.");
  function paintSell(step: "pick" | "terms") {
    focus(true);
    // 실제 흐름: 1 자산 고르기 → 2 조건 → 3 확인(수량을 따로 묶어야 하면 확인 앞에서 묶기 — 필요 없으면 건너뛴다).
    const total = skippedPick ? 2 : 3, n = (listingReview || bundle ? 3 : step === "terms" && chosen ? 2 : 1) - (skippedPick ? 1 : 0);
    const head = `<div class="au-top">${backLink("경매 목록", { at: "list", tab: "mine" })}<h3>${copyHtml("경매 올리기")}</h3><span class="au-step">${esc(tf("{0} / {1} 단계", n, total))}</span></div>`;
    if (listingReview) {
      const r = listingReview;
      host.innerHTML = head + `<div class="au-box"><h4>${copyHtml("올리기 전 확인")}</h4><p translate="no"><b>${esc(r.asset)}</b></p><p class="meta">${esc(lotLong(r.asset, r.amount))}</p>` +
        `<div class="au-kv"><span>${esc(t("시작가"))}</span><b>${esc(rvnText(r.startSats))}</b></div><div class="au-kv"><span>${esc(t("기간"))}</span><b>${esc(tf("{0}일", r.days))}</b></div>` +
        `<p class="meta">${copyHtml(assetTradeFeeBps(r.asset, r.amount) ? "낙찰자는 낙찰가에 이용료 1%를 더해 내요. 판매 대금은 낙찰가 그대로 내 지갑으로 와요." : "이용료는 없어요. 판매 대금은 낙찰가 그대로 내 지갑으로 와요.")}</p></div>` + noticeHtml() +
        `<div class="au-acts"><button type="button" class="au-main" data-au-s="publish" ${busy ? "disabled" : ""}>${copyHtml(busy ? "처리 중…" : "인증하고 올리기")}</button><button type="button" class="ghost" data-au-s="review-cancel">${copyHtml("그만두기")}</button></div>`;
    } else if (bundle) {
      const b = bundle;
      host.innerHTML = head + `<div class="au-box"><h4>${esc(tf("{0} 한 묶음으로 따로 담기", lotShort(b.asset, b.amount)))}</h4><p translate="no"><b>${esc(b.asset)}</b></p>` +
        `<p class="meta">${copyHtml("경매에 올릴 수량만 내 지갑 안에서 따로 담아 둬요.")}</p><p class="meta">${copyHtml("나머지는 그대로 내 지갑에 남아요. 담기가 끝나면 바로 올릴 수 있어요.")}</p>` +
        `<p class="meta">${copyHtml("네트워크 수수료가 조금 나가요. 담는 데 보통 1~2분 걸려요.")}</p></div>` + noticeHtml() +
        `<div class="au-acts"><button type="button" class="au-main" data-au-s="bundle" ${busy ? "disabled" : ""}>${copyHtml(busy ? "처리 중…" : "묶고 계속하기")}</button><button type="button" class="ghost" data-au-s="bundle-cancel">${copyHtml("그만두기")}</button></div>`;
    } else if (step === "terms" && chosen) {
      const h = chosen, unique = isUnique(h.name);
      host.innerHTML = head + `<div class="au-sellhead">${art(h.name, " small")}<div class="au-sellname"><p translate="no"><b>${esc(h.name)}</b></p><p class="meta">${esc(unique ? t("한 점") : tf("가진 수량 {0}", amountText(h.total)))}</p></div>${(holdings?.length ?? 0) > 1 ? `<button type="button" class="ghost au-small" data-au-s="pick">${copyHtml("‹ 자산 바꾸기")}</button>` : ""}</div>` +
        (unique ? "" : `<label class="au-field" for="au-qty"><span>${copyHtml("올릴 수량 · 한 사람이 전부 낙찰해요")}</span></label><div class="au-inrow"><div class="au-inwrap"><input id="au-qty" inputmode="decimal" autocomplete="off" value="${esc(qty)}" /></div><button type="button" class="ghost au-all" data-au-s="all" ${atMax() ? "disabled" : ""}>${copyHtml("전부")}</button></div><p class="meta au-help bad" id="au-qty-help" ${qtyProblem() ? "" : "hidden"}>${esc(qtyProblem())}</p>`) +
        `<label class="au-field" for="au-price"><span>${copyHtml("시작가 · 1 RVN 이상")}</span></label><div class="au-inwrap"><input id="au-price" inputmode="decimal" autocomplete="off" placeholder="${esc(t("예: 50"))}" value="${esc(price)}" /><span class="au-suffix">RVN</span></div>` +
        `<p class="meta au-help${priceProblem() && price.trim() ? " bad" : ""}" id="au-price-help">${esc(priceHelp())}</p>` +
        `<div class="au-field"><span>${copyHtml("기간")}</span><div class="au-seg" role="radiogroup">${([1, 3, 7] as const).map((d) => `<button type="button" role="radio" aria-checked="${d === days}" class="${d === days ? "on" : ""}" data-au-days="${d}">${d === days ? ICON.check : ""}${esc(tf("{0}일", d))}</button>`).join("")}</div></div>` +
        `<label class="au-field" for="au-desc"><span>${copyHtml("설명 (선택)")}</span></label><textarea id="au-desc" class="au-text" rows="3" maxlength="600" placeholder="${esc(t("예: 첫 공연 기념으로 만든 한정 묶음이에요."))}">${esc(description)}</textarea><p class="meta au-countline" id="au-desc-count">${description.length}/600</p>` + noticeHtml() +
        `<div class="au-acts"><button type="button" class="au-main au-wide" data-au-s="next" ${busy || priceProblem() || !!qtyProblem() ? "disabled" : ""}>${copyHtml(busy ? "처리 중…" : "내용 확인하기")}</button></div>`;
      const q = host.querySelector<HTMLInputElement>("#au-qty"), pr = host.querySelector<HTMLInputElement>("#au-price"), ds = host.querySelector<HTMLTextAreaElement>("#au-desc");
      // 입력할 때마다: 최대 수량이면 「전부」 잠금, 시작가가 비었거나 잘못이면 「내용 확인하기」 잠금 + 안내.
      const recheck = () => {
        const all = host.querySelector<HTMLButtonElement>('[data-au-s="all"]'); if (all) all.disabled = atMax();
        const nx = host.querySelector<HTMLButtonElement>('[data-au-s="next"]'); if (nx) nx.disabled = busy || priceProblem() || !!qtyProblem();
        const qh = host.querySelector<HTMLElement>("#au-qty-help"); if (qh) { const m = qtyProblem(); qh.textContent = m; qh.hidden = !m; }
        q?.setAttribute("aria-invalid", String(!!qtyProblem()));
        const hp = host.querySelector<HTMLElement>("#au-price-help"); if (hp) { hp.textContent = priceHelp(); hp.classList.toggle("bad", priceProblem() && !!price.trim()); }
      };
      if (q) q.oninput = () => { qty = q.value; recheck(); };
      if (pr) pr.oninput = () => { price = pr.value; recheck(); };
      if (ds) ds.oninput = () => { description = ds.value; const c = host.querySelector("#au-desc-count"); if (c) c.textContent = `${ds.value.length}/600`; };
      host.querySelectorAll<HTMLElement>("[data-au-days]").forEach((b) => { b.onclick = () => { days = Number(b.dataset.auDays) as 1 | 3 | 7; paint(); }; });
    } else {
      const list = holdings ?? [];
      host.innerHTML = head + noticeHtml() + (holdings === null ? `<p class="meta">${copyHtml("자산을 불러오는 중…")}</p>`
        : list.length ? `<p class="meta">${copyHtml("경매에 올릴 자산을 골라 주세요.")}</p><ul class="au-pick">${list.map((h) => `<li><button type="button" class="au-pickbtn" data-au-pick="${esc(h.name)}">${art(h.name, " small")}<span translate="no">${esc(h.name)}</span><span class="meta">${esc(isUnique(h.name) ? t("한 점") : tf("가진 수량 {0}", amountText(h.total)))}</span></button></li>`).join("")}</ul>`
        : `<p class="meta">${copyHtml("경매에 올릴 수 있는 자산이 없어요. 발행 권한(!)은 경매에 올릴 수 없어요.")}</p>`);
      host.querySelectorAll<HTMLElement>("[data-au-pick]").forEach((b) => { b.onclick = () => { const h = list.find((x) => x.name === b.dataset.auPick); if (h) { choose(h); paint(); } }; });
    }
    host.querySelectorAll<HTMLElement>("[data-au-s]").forEach((b) => {
      b.onclick = () => {
        switch (b.dataset.auS) {
          case "next": void next(); break;
          case "pick": chosen = null; skippedPick = false; view = { at: "sell", step: "pick" }; paint(); break;
          case "all": if (chosen) { qty = String(chosen.total); paint(); } break;
          case "bundle": void makeBundle(); break;
          case "bundle-cancel": bundle = null; paint(); break;
          case "publish": void publishListing(); break;
          case "review-cancel": listingReview = null; paint(); break;
        }
      };
    });
  }

  function paint() {
    switch (view.at) {
      case "row": paintRow(); break;
      case "list": paintList(view.tab); break;
      case "detail": paintDetail(view.id); break;
      case "sell": paintSell(view.step); break;
    }
    host.classList.toggle("au-sellmode", view.at === "sell");
    host.querySelectorAll<HTMLElement>(".au-art[data-h]").forEach((e) => e.style.setProperty("--h", e.dataset.h!));
    wire();
  }
  function go(next: View) {
    view = next; notice = "";
    if (next.at !== "detail") { bidOpen = false; bidAmount = ""; bidReview = null; fundNeed = null; fundWait = null; stopFundWatch(); purchase = null; closeReview = false; }
    paint();
    if (next.at !== "row") host.scrollIntoView({ block: "start" });
  }
  function wire() {
    host.querySelector<HTMLElement>("[data-au-back]")?.addEventListener("click", () => go(backTo));
    host.querySelectorAll<HTMLElement>("[data-au-all]").forEach((b) => { b.onclick = () => go({ at: "list", tab: b.dataset.auAll === "mine" ? "mine" : "browse" }); });
    host.querySelectorAll<HTMLElement>("[data-au-open]").forEach((b) => { b.onclick = () => { const id = b.dataset.auOpen!; if (!(view.at === "detail" && view.id === id)) { bidOpen = false; bidAmount = ""; bidReview = null; fundNeed = null; fundWait = null; stopFundWatch(); purchase = null; closeReview = false; } go({ at: "detail", id }); }; });
    host.querySelectorAll<HTMLElement>("[data-au-tab]").forEach((b) => { b.onclick = () => go({ at: "list", tab: b.dataset.auTab as "browse" | "mine" }); });
    host.querySelectorAll<HTMLElement>("[data-au-sell]").forEach((b) => { b.onclick = () => { void loadHoldings().then(paint); }; });
    host.querySelector<HTMLElement>("[data-au-reload]")?.addEventListener("click", () => { void run(async () => { try { await refresh(); } catch (e) { loadError = deps.errText(e); throw e; } }); });
    host.querySelector<HTMLElement>("[data-au-resend]")?.addEventListener("click", () => { void resend(); });
  }

  async function load() {
    try { me = (await deps.invoke<{ address: string | null }>("auction_me")).address ?? null; } catch { me = null; }
    try { await refresh(); } catch (e) { loadError = deps.errText(e); }
    startLotWatch();
    paint();
  }
  function startPoll() { if (timer === null) timer = window.setInterval(() => { if (!busy) void refresh().then(paint).catch(() => {}); }, 60_000); }

  return {
    /** 장터를 열 때: 목록을 읽고(경매 줄 · 0건이면 카드 한 칸) 1분마다 다시 읽는다. */
    enter() { if (view.at === "detail" || view.at === "sell" || view.at === "list") { focus(true); } else view = { at: "row" }; void load(); startPoll(); },
    /** 장터를 떠날 때 타이머를 끈다. */
    leave() { if (timer !== null) { clearInterval(timer); timer = null; } stopLotWatch(); stopFundWatch(); focus(false); view = { at: "row" }; },
    /** 자산 상세 「경매」 — 그 자산으로 올리기 조건 화면을 연다. */
    sell(asset: string) { void load().then(() => loadHoldings(asset)).then(paint); startPoll(); },
    /** 대화·공유 카드에서 연 경매. */
    open(id: string) { view = { at: "detail", id }; void load(); startPoll(); },
  };
}
