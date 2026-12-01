// 11-30 지갑 탭 「내 돈이 있는 곳」 + 「판매 대금 받을 곳」.
// 대표: 「지갑 탭에서는 어느 지갑에 어디에 돈이 있는지 안 보이잖아」 — 라비+ 결제가 판매 계정으로 갔는데 「보냄」만 보였다.
// - 판매 계정 공개 주소는 러스트(money_places.rs)가 이 컴퓨터 파일에 적고 읽는다. 화면은 읽기만 한다.
// - 받을 곳 설정은 늘 지갑 암호를 다시 확인한 뒤 러스트가 바꾼다(payout_set). 화면 JS 로는 못 바꾼다.
// - 숫자를 못 읽으면 0 이 아니라 정직한 한 줄. 합계는 내지 않는다(이 컴퓨터에서 바로 쓸 수 있는 돈과 섞이지 않게).
import { copyHtml, lang, setCopyText, t, tf } from "./i18n";

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
export type PayoutMode = "wallet" | "sales" | "custom";
export type Payout = { mode: PayoutMode; address: string | null; at: number };
export type Places = { saved: boolean; savedAt: number | null; addresses: string[]; product: string | null; first: number; last: number;
  productIndex: number; payout: Payout; changes: Payout[] };

export const OTHER_WALLET_HINT = "지금 지갑 것이 아니에요";
export const shortAddr = (a: string) => `${a.slice(0, 4)} … ${a.slice(-4)}`;
/** 사토시 글자 → 「12.5」. 부동소수 없이. */
export function satsText(sats: string): string | null {
  if (!/^\d+$/.test(sats)) return null;
  const n = BigInt(sats), whole = n / 100000000n, frac = (n % 100000000n).toString().padStart(8, "0").replace(/0+$/, "");
  return whole.toLocaleString("en-US") + (frac ? "." + frac : "");
}
/** 받을 곳 한 줄(쉬운 말). */
export function payoutLabel(p: Payout): string {
  if (p.mode === "sales" && p.address) return tf("판매 계정 · {0}", shortAddr(p.address));
  if (p.mode === "custom" && p.address) return tf("직접 정한 주소 · {0}", shortAddr(p.address));
  return t("이 컴퓨터 지갑 · 상품마다 새 주소");
}
/** 상품 올리기 화면이 쓰는 기본 받는 주소. null = 예전처럼 이 지갑의 새 주소. */
export async function payoutDefault(invoke: Invoke): Promise<Payout | null> {
  try { const p = await invoke<Places>("money_places_read"); return p?.payout ?? null; } catch { return null; }
}

let cache: Places | null = null;
/** 최근 거래 줄: 이 주소가 내 판매 계정인가(저장해 둔 공개 주소로만 판단). */
export function isMySalesAddress(address: string): boolean {
  return !!cache && !!address && (cache.addresses.includes(address) || cache.product === address);
}

export function wireMoneyPlaces(deps: { invoke: Invoke; ask: (title: string, message: string) => Promise<string | null> }) {
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  let loaded: Promise<void> = Promise.resolve();
  let balanceSeq = 0, busy = false, phones: string[] = [], moving = false, moveSeq = 0;
  let sales: { kind: "unsaved" } | { kind: "reading" } | { kind: "ok"; sats: string; checked: number; pub: boolean } | { kind: "other" } | { kind: "fail" } = { kind: "reading" };

  function paintSales() {
    const v = $("wp-sales-v"), d = $("wp-sales-d"), acts = $("wp-sales-acts");
    if (!v || !d || !acts) return;
    const btn = (id: string, label: string, ghost = false) => `<button type="button" class="${ghost ? "ghost " : ""}wp-btn" id="${id}">${copyHtml(label)}</button>`;
    if (!cache || !cache.saved || sales.kind === "unsaved") {
      setCopyText(v, () => t("아직 안 봤어요"));
      setCopyText(d, () => t("라비+·게임 판매로 손님이 낸 돈이 여기 들어와요. 지갑 암호로 한 번 보면 다음부터는 암호 없이 보여요."));
      acts.innerHTML = btn("wp-sales-open", "판매 계정 보기 · 지갑 암호 한 번");
    } else if (sales.kind === "reading") {
      setCopyText(v, () => t("읽는 중…")); setCopyText(d, () => t("손님이 낸 돈(라비+·게임 판매)")); acts.innerHTML = "";
    } else if (sales.kind === "ok") {
      const amount = satsText(sales.sats);
      setCopyText(v, () => amount === null ? t("지금은 못 읽었어요") : `${amount} RVN`);
      const pub = sales.pub;
      setCopyText(d, () => tf("손님이 낸 돈(라비+·게임 판매) · 확정된 돈만 · 받는 주소 {0}~{1}번과 상품용 주소까지 읽어요(그 뒤 번호는 여기 안 보여요)", cache!.first, cache!.last)
        + (pub ? " · " + t("공개 조회처(blockbook.ravencoin.org)에서 읽었어요 — 이 컴퓨터 노드는 주소 색인이 꺼져 있어요") : ""));
      acts.innerHTML = (sales.sats !== "0" ? btn("wp-sales-sweep", "내 지갑으로 옮기기") : "")
        + btn("wp-sales-refresh", "새로고침", true) + btn("wp-sales-clear", "이 컴퓨터에서 지우기", true);
    } else if (sales.kind === "other") {
      setCopyText(v, () => t("다시 봐야 해요"));
      setCopyText(d, () => t("저장해 둔 판매 계정 주소가 지금 지갑 것이 아니에요(다른 12단어로 바꾸셨나요?). 숫자는 보이지 않을게요."));
      acts.innerHTML = btn("wp-sales-open", "판매 계정 보기 · 지갑 암호 한 번") + btn("wp-sales-clear", "이 컴퓨터에서 지우기", true);
    } else {
      setCopyText(v, () => t("지금은 못 읽었어요"));
      setCopyText(d, () => t("이 컴퓨터 노드도, 공개 조회처도 지금 답하지 않아요. 돈이 0이라는 뜻은 아니에요. 잠시 뒤 「다시 읽기」를 눌러 주세요."));
      acts.innerHTML = btn("wp-sales-refresh", "다시 읽기", true) + btn("wp-sales-clear", "이 컴퓨터에서 지우기", true);
    }
    const open = document.getElementById("wp-sales-open"), refresh = document.getElementById("wp-sales-refresh"), clear = document.getElementById("wp-sales-clear");
    if (open) open.onclick = () => void reveal();
    if (refresh) refresh.onclick = () => void readBalance();
    if (clear) clear.onclick = () => void forget();
    const sweep = document.getElementById("wp-sales-sweep");
    if (sweep) sweep.onclick = () => void openMove();
    // 12-01 이 컴퓨터에서 바로 옮긴다(sales_sweep.rs) — 폰·웹으로 보내던 안내 줄은 이제 숨긴다.
    const move = $("wp-sales-move");
    if (move) move.hidden = true;
    if ((sales.kind === "unsaved" || sales.kind === "other") && !moving) closeMove();
  }

  // ── 판매 계정 → 내 지갑으로 옮기기(12-01) ──
  // 받는 곳은 러스트가 정한다(이 지갑의 첫 받는 주소) — 화면은 주소를 넘기지 않는다.
  // 「옮기기」는 화면이 본 옮길 돈(사토시 글자)을 같이 보낸다. 러스트가 다시 계산해서 다르면 멈춘다.
  type SweepPreview = { totalSats: string; feeSats: string; sendSats: string; inputs: number; destination: string; more: boolean; source: string };
  const moveBox = () => document.getElementById("wp-move") as HTMLElement | null;
  const errText = (e: unknown) => String((e as Error)?.message ?? e);
  function closeMove() { const box = moveBox(); if (!box) return; moveSeq++; box.hidden = true; box.replaceChildren(); }
  function moveLine(id: string, render: () => string, danger = false) {
    const el = document.getElementById(id); if (!el) return;
    el.classList.toggle("danger", danger); setCopyText(el, render);
  }
  async function openMove() {
    const box = moveBox(); if (!box || moving) return;
    const at = ++moveSeq;
    box.hidden = false;
    box.innerHTML = `<p class="wp-d" id="wpm-say" role="status"></p>`;
    moveLine("wpm-say", () => t("확인하는 중…"));
    try {
      const p = await deps.invoke<SweepPreview>("sales_sweep_preview");
      if (at === moveSeq) paintPreview(p);
    } catch (e) {
      if (at !== moveSeq) return;
      const msg = errText(e);
      box.innerHTML = `<p class="wp-d" id="wpm-say" role="status"></p><div class="wp-acts">${moveBtn("wpm-close", "닫기", true)}</div>`;
      moveLine("wpm-say", () => t(msg), true);
      document.getElementById("wpm-close")!.onclick = closeMove;
    }
  }
  const moveBtn = (id: string, label: string, ghost = false) => `<button type="button" class="${ghost ? "ghost " : ""}wp-btn" id="${id}">${copyHtml(label)}</button>`;
  function paintPreview(p: SweepPreview) {
    const box = moveBox(); if (!box) return;
    const send = satsText(p.sendSats), fee = satsText(p.feeSats), to = String(p.destination || "");
    if (send === null || fee === null || !/^R[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(to)) { closeMove(); return; }
    box.innerHTML = `<dl class="wpm-sum"><dt>${copyHtml("옮길 돈")}</dt><dd id="wpm-send" translate="no"></dd>`
      + `<dt>${copyHtml("수수료")}</dt><dd id="wpm-fee" translate="no"></dd><dt>${copyHtml("받는 곳")}</dt><dd id="wpm-to"></dd></dl>`
      + `<p class="wp-d">${copyHtml("판매 계정에 있는 RVN만 옮겨요. 자산(토큰)은 그대로 있어요.")}</p>`
      + (p.more ? `<p class="wp-d wpm-more">${copyHtml("돈이 여러 번에 나눠 들어와서 한 번에 다 못 옮겨요. 옮긴 뒤 한 번 더 눌러 주세요.")}</p>` : "")
      + (p.source === "public" ? `<p class="wp-d">${copyHtml("공개 조회처에서 찾은 돈을 이 컴퓨터 노드로 하나하나 다시 확인했어요.")}</p>` : "")
      + `<label class="wpm-pass">${copyHtml("지갑 암호")}<input type="password" id="wpm-pass" autocomplete="off" spellcheck="false" /></label>`
      + `<div class="wp-acts">${moveBtn("wpm-go", "옮기기")}${moveBtn("wpm-cancel", "그만두기", true)}</div>`
      + `<p class="wp-d" id="wpm-say" role="status"></p>`;
    document.getElementById("wpm-send")!.textContent = `${send} RVN`;
    document.getElementById("wpm-fee")!.textContent = `${fee} RVN`;
    moveLine("wpm-to", () => tf("이 지갑 ({0}…{1})", to.slice(0, 6), to.slice(-4)));
    const pass = document.getElementById("wpm-pass") as HTMLInputElement, go = document.getElementById("wpm-go") as HTMLButtonElement,
      cancel = document.getElementById("wpm-cancel") as HTMLButtonElement;
    cancel.onclick = closeMove;
    go.onclick = async () => {
      if (moving) return;
      const passphrase = pass.value;
      if (!passphrase) { moveLine("wpm-say", () => t("지갑 암호를 넣어 주세요."), true); pass.focus(); return; }
      moving = true; go.disabled = cancel.disabled = pass.disabled = true;
      moveLine("wpm-say", () => t("옮기는 중…"));
      try {
        const r = await deps.invoke<{ txid: string }>("sales_sweep_send", { passphrase, expectSendSats: p.sendSats });
        pass.value = "";
        paintDone(String(r?.txid ?? ""));
        void readBalance();
      } catch (e) {
        pass.value = "";
        const msg = errText(e);
        go.disabled = cancel.disabled = pass.disabled = false;
        moveLine("wpm-say", () => t(msg), true);
      } finally { moving = false; }
    };
    pass.focus();
  }
  function paintDone(txid: string) {
    const box = moveBox(); if (!box) return;
    box.innerHTML = `<p class="wp-d wpm-ok" id="wpm-say" role="status"></p><p class="wp-d" id="wpm-tx" translate="no"></p>`
      + `<p class="wp-d">${copyHtml("판매 계정 금액은 확정되면 줄어요.")}</p><div class="wp-acts">${moveBtn("wpm-close", "닫기", true)}</div>`;
    moveLine("wpm-say", () => t("옮겼어요. 몇 분 뒤 최근 거래에 보여요."));
    const short = /^[0-9a-f]{64}$/i.test(txid) ? `${txid.slice(0, 8)}…${txid.slice(-6)}` : "";
    moveLine("wpm-tx", () => short ? tf("거래 번호 {0}", short) : "");
    document.getElementById("wpm-close")!.onclick = closeMove;
  }
  function paintPhones() {
    const row = $("wp-phone"), n = $("wp-phone-n");
    if (!row || !n) return;
    row.hidden = phones.length === 0;
    n.textContent = phones.length <= 1 ? (phones[0] ?? "") : tf("{0} 외 {1}대", phones[0], phones.length - 1);
  }
  function paintPayout() {
    const cur = $("wpo-current"), log = $("wpo-log");
    if (!cur || !log || !cache) return;
    setCopyText(cur, () => payoutLabel(cache!.payout));
    const last = cache.changes[0];
    log.hidden = !last;
    if (last) {
      const recent = Date.now() / 1000 - last.at < 7 * 86400;
      log.classList.toggle("wpo-recent", recent);
      const when = new Date(last.at * 1000).toLocaleString(lang, { dateStyle: "short", timeStyle: "short" });
      setCopyText(log, () => recent
        ? tf("판매 대금 받을 곳이 바뀌었어요: {0} · {1}. 내가 바꾼 게 아니면 바로 다시 바꾸고 지갑 암호도 바꿔 주세요.", payoutLabel(last), when)
        : tf("마지막으로 바꾼 때: {0} · {1}", when, payoutLabel(last)));
    }
  }
  function paint() { paintSales(); paintPhones(); paintPayout(); }

  async function load() {
    try { cache = await deps.invoke<Places>("money_places_read"); }
    catch { cache = null; }
    paintPayout();
  }
  async function readBalance() {
    if (!cache?.saved) { sales = { kind: "unsaved" }; paintSales(); return; }
    const at = ++balanceSeq; sales = { kind: "reading" }; paintSales();
    try {
      const r = await deps.invoke<{ saved: boolean; confirmedSats?: string; checked?: number; source?: string }>("money_places_balance");
      if (at !== balanceSeq) return;
      sales = !r.saved ? { kind: "unsaved" } : r.confirmedSats && /^\d+$/.test(r.confirmedSats) ? { kind: "ok", sats: r.confirmedSats, checked: Number(r.checked) || 0, pub: r.source === "public" } : { kind: "fail" };
    } catch (e) {
      if (at !== balanceSeq) return;
      sales = String((e as Error)?.message ?? e).includes(OTHER_WALLET_HINT) ? { kind: "other" } : { kind: "fail" };
    }
    paintSales();
  }
  async function reveal() {
    if (busy) return;
    busy = true;
    try {
      const pass = await deps.ask(t("지갑 비밀번호 재인증"), t("판매 계정의 공개 주소만 이 컴퓨터에 적어 두고 지갑을 바로 잠가요. 다음부터는 암호 없이 금액이 보여요."));
      if (!pass) return;
      cache = await deps.invoke<Places>("money_places_save", { passphrase: pass });
      await readBalance();
    } catch { sales = { kind: "fail" }; paintSales(); setCopyText($("wp-sales-d"), () => t("판매 계정을 열지 못했어요. 암호가 맞는지, 노드가 켜졌는지 확인해 주세요.")); }
    finally { busy = false; }
  }
  async function forget() {
    try { cache = await deps.invoke<Places>("money_places_clear"); sales = { kind: "unsaved" }; balanceSeq++; paint(); }
    catch { /* 다음에 다시 */ }
  }

  // ── 판매 대금 받을 곳 ──
  const edit = () => $("wpo-edit");
  const chosen = (): PayoutMode => ((document.querySelector('input[name="wpo-mode"]:checked') as HTMLInputElement | null)?.value as PayoutMode) || "wallet";
  function syncEdit() {
    const custom = chosen() === "custom", input = $("wpo-addr") as HTMLInputElement, check = $("wpo-check");
    $("wpo-addr-row").hidden = !custom;
    const a = input.value.trim();
    check.classList.remove("danger");
    if (!custom || !a) { check.textContent = ""; return; }
    if (!/^R[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a)) { check.classList.add("danger"); setCopyText(check, () => t("RVN 주소 모양이 아니에요. R 로 시작하는 주소를 그대로 붙여 넣어 주세요.")); return; }
    setCopyText(check, () => tf("앞 4글자 {0} · 뒤 4글자 {1} — 받는 분이 준 주소와 같은지 꼭 맞춰 보세요.", a.slice(0, 4), a.slice(-4)));
  }
  function openEdit() {
    if (!cache) return;
    const box = edit(); box.hidden = false;
    const radio = document.querySelector(`input[name="wpo-mode"][value="${cache.payout.mode}"]`) as HTMLInputElement | null;
    if (radio) radio.checked = true;
    ($("wpo-addr") as HTMLInputElement).value = cache.payout.mode === "custom" ? cache.payout.address ?? "" : "";
    setCopyText($("wpo-say"), () => "");
    syncEdit();
  }
  async function saveEdit() {
    if (busy) return;
    const mode = chosen(), address = ($("wpo-addr") as HTMLInputElement).value.trim();
    const say = $("wpo-say");
    if (mode === "custom" && !/^R[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(address)) { syncEdit(); return; }
    busy = true;
    try {
      const pass = await deps.ask(t("지갑 비밀번호 재확인"), t("판매 대금 받을 곳은 지갑 암호로만 바꿀 수 있어요. 확인한 뒤 지갑을 바로 잠가요."));
      if (!pass) return;
      cache = await deps.invoke<Places>("payout_set", { mode, address: mode === "custom" ? address : null, passphrase: pass });
      edit().hidden = true;
      paint();
      if (cache.saved && sales.kind === "unsaved") void readBalance();
    } catch (e) { say.classList.add("danger"); say.textContent = String((e as Error)?.message ?? e); }
    finally { busy = false; }
  }
  const wire = () => {
    const change = document.getElementById("wpo-change"), cancel = document.getElementById("wpo-cancel"), save = document.getElementById("wpo-save");
    if (change) change.onclick = openEdit;
    if (cancel) cancel.onclick = () => { edit().hidden = true; };
    if (save) save.onclick = () => void saveEdit();
    document.querySelectorAll<HTMLInputElement>('input[name="wpo-mode"]').forEach(r => { r.onchange = syncEdit; });
    const addr = document.getElementById("wpo-addr"); if (addr) addr.oninput = syncEdit;
  };
  wire();
  window.addEventListener("desktop-language-change", paint);

  return {
    /** 지갑 탭을 열 때. 저장 목록(거래 줄 표시용)을 먼저 읽고, 금액은 뒤에서. */
    refresh() { loaded = load().then(() => { void readBalance(); }); return loaded; },
    /** 켤 때 한 번 — 저장 목록만(첫 화면 최근 거래 줄용). 금액은 지갑 탭을 열 때. */
    prime() { loaded = load(); return loaded; },
    /** 거래 줄을 그리기 전에 기다린다(판매 계정 주소 표시). */
    ready() { return loaded; },
    setPhones(names: string[]) { phones = names.filter(Boolean); paintPhones(); },
  };
}
