import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '../playx-asset-proof/crypto';
import { decodeBase58Check } from '../wallet-offline/base58check';
import { addressToScriptPubKey } from '../wallet-offline/script';
import { selectRvnUtxos } from '../wallet-offline/coin-select';
import { estimateP2pkhFee } from '../wallet-offline/fee';
import { RVN_DUST_THRESHOLD_SATS } from '../wallet-offline/tx-builder';
import { parseWire, serializeWire, verifyWireInput, type WireTransaction } from '../wallet-offline/transaction';
import { signOwnedTransaction, type PublicCoin } from '../wallet-offline/assets';
import { verifyRvnInputs } from '../chain-gateway/verified';
import { activeGameRegistry, MAX_PRICE_VERSION, gameForRequest, type CompanyAddress, type GameEntry, type GameRegistry, type PlatformInfo, type PriceTable, type PriceVersion } from '../game-registry/registry';
import { splitPrice, PlatformFeeError } from '../game-registry/platform-fee';

/*
 * 게임 직접 결제(direct-pay, 견적 v4·메모 v3) — 지갑 쪽 순수 규칙. 등록부(core/game-registry)의 모든 게임이 같은 코드를 쓴다.
 *
 * 게임 계약: wt-rm-int docs/handoff/direct-pay-wallet-contract.md (견적 v4·메모 v3, 등록부, 플랫폼 수수료 docs/design/platform-fee.md)
 *
 * 지갑은 게임이 보낸 견적을 그대로 믿지 않는다. 판단은 전부 **지갑 내장 등록부의 그 게임 항목**으로 한다:
 *   - 게임: 메시지의 gameId 항목의 등록 origin 에 요청 iframe 의 실제 origin 이 있어야 하고, 견적의 gameId 도 같아야 한다.
 *   - 판매 문: 항목이 active(시험 등록부에서는 test)·enabled·잠금 해제·분류 승인이어야 한다. 아니면 「미설정」.
 *   - 받는 주소: 그 게임의 companyAddresses(기간 포함)에 있어야 한다. 비어 있으면 「미설정」. 다른 게임 주소는 거절.
 *   - 플랫폼 수수료: **한 거래 안에서** 제작자 출력 + 수수료 출력(플랫폼 주소) + 메모. 수수료 주소는 서명된 내장 등록부의
 *     platform.feeAddresses, 율은 그 게임 가격표의 지금 버전 feeBps 에서만 온다. 견적의 feeAtoms 는 대조용일 뿐이며
 *     지갑이 splitPrice 로 다시 계산해 다르면 거절한다. 수수료가 필요한데 수수료 주소가 없거나 feeStatus 가 승인 전이면 「미설정」.
 *   - 금액: 그 게임 RVN 가격표에서 지금 유효한 버전의 가격과 정확히 같아야 한다. 가격표가 승인 전이면 「미설정」.
 *   - 주인 ID: 이 지갑의 **그 게임** 신원 키에서 계산한 값과 같아야 한다(선물 없음).
 *   - 메모: 지갑이 그 게임의 gameIndex 로 직접 다시 만든다. 게임의 memoScript 는 비교용일 뿐 거래에 쓰지 않는다.
 *   시세는 어디서도 읽지 않는다.
 *
 * 거래 생성은 지갑의 기존 부품만 쓴다: verifyRvnInputs(원본 거래로 검증된 RVN 입력), selectRvnUtxos,
 * estimateP2pkhFee, WireTransaction 직렬화, signOwnedTransaction(SIGHASH_ALL, 이 지갑 입력만).
 * 서명 키는 자금 키(m/44'/175'/…)이며 신원 키(m/13'/…)는 주인 ID 계산에만 쓰인다.
 */

/** 모든 게임이 쓰는 하나의 메시지 종류. 게임은 gameId 칸으로 구분한다(게임마다 종류를 만들면 목록이 어긋날 수 있다). */
export const DIRECT_PAY_PROTOCOL = 'rv-direct-pay';
export const DIRECT_QUOTE_VERSION = 4;
export const DIRECT_QUOTE_MS = 900_000;
export const DIRECT_SKEW_MS = 5_000;
export const MEMO_VERSION = 3;
const RVN_P2PKH_VERSION = 0x3c;
/** 거래 출력 칸 수(제작자·플랫폼·메모·잔돈 + 여유 1) — 네트워크 수수료를 실제보다 적게 잡지 않는다. */
const DIRECT_OUTPUT_SLOTS = 6;

export type { CompanyAddress, PriceTable, PriceVersion } from '../game-registry/registry';
export type DirectItem = { readonly kind: 'account' | 'save'; readonly name: string };

/** timeMs 에 유효한 버전(없으면 null). */
export function priceVersionAt(t: PriceTable, timeMs: number): PriceVersion | null {
  const sec = Math.floor(timeMs / 1000);
  let found: PriceVersion | null = null;
  for (const v of t.versions) if (v.effectiveFrom <= sec) found = v;
  return found;
}

export type DirectQuote = {
  version: 4; gameId: string; kind: 'account' | 'save'; itemId: string; ownerId: string; saveId: string | null;
  /** atoms = 표시 가격(구매자가 내는 합계). 그 중 feeAtoms 가 플랫폼, 나머지가 address(제작자)로 간다. */
  priceVersion: number; nonce: number; atoms: string; feeAtoms: string; address: string; memoScript: string; createdAt: number; expiresAt: number;
};
export type DirectPayErrorCode = 'invalid-quote' | 'expired' | 'address-untrusted' | 'unconfigured';
export class DirectPayError extends Error {
  constructor(readonly code: DirectPayErrorCode) { super(code); this.name = 'DirectPayError'; }
}
const fail = (code: DirectPayErrorCode): never => { throw new DirectPayError(code); };

const ITEM = /^[A-Za-z0-9_-]{1,16}$/;
const OWNER = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SAVE = /^[a-f0-9]{16}$/;
const ATOMS = /^[1-9]\d{0,15}$/;
const MEMO_SCRIPT = /^6a[0-9a-f]{2}(?:[0-9a-f]{2}){1,75}$/;
export const QUOTE_KEYS = 'address,atoms,createdAt,expiresAt,feeAtoms,gameId,itemId,kind,memoScript,nonce,ownerId,priceVersion,saveId,version';
const FEE_ATOMS = /^(0|[1-9]\d{0,15})$/;
const int = (n: unknown, min: number, max: number): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;

/* ── 메모 v3 (독립 구현 — 게임 direct-memo.js 와 계약 시험 벡터·교차 시험으로 대조) ─────────── */

export type MemoFields = { gameIndex: number; kind: 'account' | 'save'; itemId: string; ownerId: string; saveId: string | null; priceVersion: number; nonce: number };
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n: number) => [(n >>> 8) & 255, n & 255];

/**
 * RVDP v3 메모 → OP_RETURN 스크립트 hex. 큰 끝(big-endian):
 * "RVDP" | 03 | gameIndex u16 | kind | len+itemId | owner16 | save8(save 만) | priceVersion u16 | nonce u32 | sha256(앞)[0..4]
 * 길이 39(account)/47(save)/최대 59 ≤ 75바이트.
 */
export function encodeMemoScript({ gameIndex, kind, itemId, ownerId, saveId, priceVersion, nonce }: MemoFields): string {
  if (!int(gameIndex, 0, 0xffff)) fail('invalid-quote');
  if (kind !== 'account' && kind !== 'save') fail('invalid-quote');
  if (typeof itemId !== 'string' || !ITEM.test(itemId)) fail('invalid-quote');
  if (typeof ownerId !== 'string' || !OWNER.test(ownerId)) fail('invalid-quote');
  if (kind === 'save' ? typeof saveId !== 'string' || !SAVE.test(saveId) : saveId !== null) fail('invalid-quote');
  if (!int(priceVersion, 1, MAX_PRICE_VERSION) || !int(nonce, 0, 0xffffffff)) fail('invalid-quote');
  const body = Uint8Array.from([0x52, 0x56, 0x44, 0x50, MEMO_VERSION, ...u16(gameIndex), kind === 'account' ? 1 : 2, itemId.length, ...Array.from(itemId, c => c.charCodeAt(0)),
    ...hexToBytes(ownerId.replaceAll('-', '')), ...(kind === 'save' ? hexToBytes(saveId as string) : []), ...u16(priceVersion), ...u32(nonce)]);
  const data = Uint8Array.from([...body, ...sha256(body).slice(0, 4)]);
  if (data.length > 75) fail('invalid-quote');
  return '6a' + data.length.toString(16).padStart(2, '0') + bytesToHex(data);
}

/* ── 회사 주소 허용 목록 ──────────────────────────────────────────── */

/** 표준 P2PKH(R…) 주소만. 스크립트는 Base58Check 를 직접 풀어 만든다. */
export function companyScript(address: string): string {
  let version: number;
  try { version = decodeBase58Check(address).version; } catch { return fail('address-untrusted'); }
  if (version !== RVN_P2PKH_VERSION) fail('address-untrusted');
  return bytesToHex(addressToScriptPubKey(address));
}

/** 목록 형식 자체를 검사한다(잘못 넣은 항목은 결제 전체를 막는다 — 틀린 곳으로 보내느니 못 파는 게 낫다). */
export function validateCompanyAllowlist(list: readonly CompanyAddress[]): readonly CompanyAddress[] {
  if (!Array.isArray(list) || list.length > 16) fail('unconfigured');
  for (const a of list) {
    const from = Date.parse(a?.from), until = a?.until === null ? null : Date.parse(a?.until);
    if (typeof a?.address !== 'string' || !Number.isFinite(from) || (until !== null && !(until > from))) fail('unconfigured');
    try { companyScript(a.address); } catch { fail('unconfigured'); }
  }
  return list;
}

/** 지금 유효한 허용 주소인가. 목록이 비면 'unconfigured', 목록 밖·기간 밖이면 'address-untrusted'. */
export function trustedCompanyScript(list: readonly CompanyAddress[], address: unknown, now: number): string {
  validateCompanyAllowlist(list);
  if (list.length === 0) fail('unconfigured');
  if (typeof address !== 'string') return fail('address-untrusted');
  const entry = list.find(a => a.address === address && Date.parse(a.from) <= now && (a.until === null || now < Date.parse(a.until)));
  if (!entry) fail('address-untrusted');
  return companyScript(address);
}

/**
 * 지금 유효한 플랫폼 수수료 주소(서명된 등록부의 platform.feeAddresses, 기간 포함). 없으면 'unconfigured' — 수수료를 걷을 수 없으니 팔지 않는다.
 * 견적·게임이 보낸 어떤 값도 여기에 들어오지 않는다.
 */
export function platformFeeAddress(platform: PlatformInfo, now: number): string {
  validateCompanyAllowlist(platform.feeAddresses);
  const entry = platform.feeAddresses.find(a => Date.parse(a.from) <= now && (a.until === null || now < Date.parse(a.until)));
  if (!entry) return fail('unconfigured');
  return entry.address;
}
export const platformFeeScript = (platform: PlatformInfo, now: number): string => companyScript(platformFeeAddress(platform, now));

/* ── 견적 검사 ─────────────────────────────────────────────────────── */

export type DirectPolicy = {
  /** 요청을 보낸 게임 iframe 의 실제 origin(event.origin, 껍데기가 확인해 넘긴 값). */
  requestOrigin: string;
  /** 요청 메시지의 gameId. 등록부 항목·견적의 gameId·요청 origin 이 모두 같은 게임이어야 한다. */
  gameId: string;
  now: number;
  /** 이 지갑의 그 게임 신원 키에서 계산한 주인 ID. 견적의 ownerId 와 같아야 한다. */
  ownerId: string;
  /** 시험 전용 등록부. 기본은 지금 쓰는 등록부(activeGameRegistry — 내장본 또는 서명된 최신 목록). */
  registry?: GameRegistry;
};
/**
 * atoms = 표시 가격(합계) · sellerAtoms = 제작자 출력 · feeAtoms = 플랫폼 출력(0 이면 수수료 출력 없음, feeScript null).
 * 모두 지갑이 내장 등록부로 다시 계산한 값이다(견적의 값이 아니다).
 */
export type CheckedQuote = { quote: DirectQuote; game: GameEntry; memoScript: string; companyScript: string; feeScript: string | null; feeAddress: string | null; item: DirectItem;
  atoms: number; sellerAtoms: number; feeAtoms: number; feeBps: number; priceVersion: number };

/** 요청이 가리키는 게임(gameId ↔ 실제 origin). 등록되지 않았거나 어긋나면 'invalid-quote'. */
export function directGame(gameId: unknown, requestOrigin: unknown, registry: GameRegistry = activeGameRegistry()): GameEntry {
  try { return gameForRequest(gameId, requestOrigin, registry); } catch { return fail('invalid-quote'); }
}

/**
 * 판매 문(게임 directSaleState 와 같은 조건): 활성(시험 등록부의 test 포함)·enabled·잠금 해제·실제 RVN 망(rvn-mainnet)·분류 승인.
 * 아니면 'unconfigured'(아무것도 만들지 않는다). 지갑은 실제 망으로만 보내므로 mock-rvn 항목에는 절대 보내지 않는다.
 */
export function saleOpen(game: GameEntry): void {
  if (!(game.status === 'active' || game.status === 'test') || game.enabled !== true || game.locked !== false || game.network !== 'rvn-mainnet' ||
      game.classesStatus !== 'approved') fail('unconfigured');
}

/**
 * 서명 전에 반드시 통과해야 하는 전부. 순서가 곧 응답 우선순위다:
 * 게임·origin·형식 → 판매 문(닫혔으면 unconfigured) → 받는 주소(비었으면 unconfigured) → 가격표(초안이면 unconfigured)
 * → 수수료 승인(초안이면 unconfigured) → 아이템·RVN 가격·버전 → 수수료 분할·수수료 주소 → 주인 → 메모 재계산(gameIndex 포함) → 만료.
 */
export function checkDirectQuote(raw: unknown, policy: DirectPolicy): CheckedQuote {
  // 한 번 고른 등록부(받은 최신 목록이 도중에 바뀌어도)로 끝까지 판단한다.
  const registry = policy.registry ?? activeGameRegistry();
  const game = directGame(policy.gameId, policy.requestOrigin, registry);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).sort().join() !== QUOTE_KEYS) fail('invalid-quote');
  const q = raw as DirectQuote;
  if (q.version !== DIRECT_QUOTE_VERSION || q.gameId !== game.gameId || (q.kind !== 'account' && q.kind !== 'save') || typeof q.itemId !== 'string' || !ITEM.test(q.itemId) ||
      typeof q.ownerId !== 'string' || !OWNER.test(q.ownerId) || !int(q.priceVersion, 1, MAX_PRICE_VERSION) || !int(q.nonce, 0, 0xffffffff) ||
      typeof q.atoms !== 'string' || !ATOMS.test(q.atoms) || !Number.isSafeInteger(Number(q.atoms)) ||
      typeof q.feeAtoms !== 'string' || !FEE_ATOMS.test(q.feeAtoms) ||
      typeof q.memoScript !== 'string' || !MEMO_SCRIPT.test(q.memoScript) ||
      !int(q.createdAt, 1, 8_640_000_000_000_000) || !int(q.expiresAt, 1, 8_640_000_000_000_000) ||
      (q.saveId !== null && (typeof q.saveId !== 'string' || !SAVE.test(q.saveId)))) fail('invalid-quote');
  saleOpen(game);
  const script = trustedCompanyScript(game.companyAddresses, q.address, policy.now);
  // 대표가 가격을 승인하기 전(초안)에는 어떤 금액으로도 팔지 않는다.
  if (game.pricesStatus !== 'approved') fail('unconfigured');
  // 수수료율도 대표가 승인하기 전(초안)에는 팔지 않는다(수수료가 확실히 걷히는 것이 판매의 조건).
  if (game.feeStatus !== 'approved') fail('unconfigured');
  const platform = registry.platform;
  const table = game.prices;
  const kind = Object.hasOwn(game.itemClasses, q.itemId) ? game.itemClasses[q.itemId] : undefined;
  if (!kind || kind !== q.kind) fail('invalid-quote');
  const item: DirectItem = { kind: kind as DirectItem['kind'], name: game.itemNames[q.itemId] };
  if (item.kind === 'account' ? q.saveId !== null : q.saveId === null) fail('invalid-quote');
  // 금액 = 지갑 시계로 본 지금 유효한 버전의 가격, 버전 번호도 같아야 한다. 시세 비교는 없다.
  if (!Number.isFinite(policy.now)) fail('expired');
  const current = priceVersionAt(table, policy.now);
  if (!current || current.id !== q.priceVersion || !Object.hasOwn(current.prices, q.itemId) || String(current.prices[q.itemId]) !== q.atoms) return fail('invalid-quote');
  // 이 견적이 살아 있는 동안(+유예) 이 아이템 가격이 다른 버전이 시작되면 거절(게임 price-change-pending 과 같은 창).
  // 가격뿐 아니라 수수료율이 다른 버전이 곧 시작해도 거절한다(견적한 결제가 다른 조건으로 확정되는 일이 없게).
  const horizon = q.expiresAt + game.quoteGraceMs;
  if (table.versions.some(v => v.effectiveFrom * 1000 > policy.now && v.effectiveFrom * 1000 <= horizon && (String(v.prices[q.itemId]) !== q.atoms || v.feeBps !== current.feeBps))) fail('invalid-quote');
  // 수수료 분할: 지갑이 자기 내장 값(가격·그 버전 feeBps)으로 다시 계산한다. 견적의 feeAtoms 는 대조용 — 다르면 거절.
  let split;
  try { split = splitPrice(q.atoms, current.feeBps); } catch (error) { return fail(error instanceof PlatformFeeError && error.code === 'price-too-small' ? 'unconfigured' : 'invalid-quote'); }
  if (String(split.feeAtoms) !== q.feeAtoms) fail('invalid-quote');
  // 수수료 주소는 서명된 등록부의 플랫폼 주소뿐. 수수료가 없으면(feeBps 0) 수수료 출력도 없다(같은 코드 경로).
  const feeAddress = split.feeAtoms > 0n ? platformFeeAddress(platform, policy.now) : null;
  const feeScript = feeAddress === null ? null : companyScript(feeAddress);
  if (feeScript !== null && feeScript === script) fail('unconfigured');
  // 선물 없음: 다른 주인 ID 로는 결제하지 않는다.
  if (q.ownerId !== policy.ownerId) fail('invalid-quote');
  const memoScript = encodeMemoScript({ gameIndex: game.gameIndex, kind: q.kind, itemId: q.itemId, ownerId: policy.ownerId, saveId: q.saveId, priceVersion: current.id, nonce: q.nonce });
  if (memoScript !== q.memoScript) fail('invalid-quote');
  if (q.expiresAt - q.createdAt !== DIRECT_QUOTE_MS || game.quoteMs !== DIRECT_QUOTE_MS) fail('expired');
  if (policy.now >= q.expiresAt || q.createdAt > policy.now + DIRECT_SKEW_MS) fail('expired');
  return { quote: { ...q }, game, memoScript, companyScript: script, feeScript, feeAddress, item, atoms: Number(q.atoms), sellerAtoms: Number(split.sellerAtoms), feeAtoms: Number(split.feeAtoms), feeBps: current.feeBps, priceVersion: current.id };
}

/* ── 거래 만들기 (기존 송금 부품 재사용) ─────────────────────────────── */

export type DirectPlan = {
  unsignedHex: string; coins: PublicCoin[]; feeSats: number; changeSats: number;
  /** 표시 가격(= sellerAtoms + platformFeeAtoms). 지갑에서 나가는 RVN 의 상품 몫. */
  atoms: number; sellerAtoms: number; platformFeeAtoms: number;
  companyScript: string; feeScript: string | null; memoScript: string; walletAddress: string;
};

/**
 * 제작자 1개 + (플랫폼 수수료 1개) + 메모 1개 + 잔돈 0~1개. 네트워크 수수료(feeSats)는 입력에서 따로 낸다.
 * 제작자·플랫폼 금액은 지갑이 내장 등록부로 계산한 값이다(견적 그대로가 아니다).
 * 네트워크 수수료 추정은 송금 화면과 같은 estimateP2pkhFee 이며, 출력 칸을 6개로 잡는다:
 * 제작자 34 + 플랫폼 34 + 메모 최대 86(8+1+77) + 잔돈 34 = 188바이트 ≤ 6×34 = 204바이트. 그래서 실제보다 적게 잡지 않는다.
 * 출력 순서: 0 제작자 · 1 메모 · 2 플랫폼 수수료(있을 때) · 마지막 잔돈.
 */
export function planDirectPayment(params: { checked: CheckedQuote; coins: PublicCoin[]; walletAddress: string; reserved: ReadonlySet<string> }): DirectPlan {
  const { checked, walletAddress } = params;
  const verified = verifyRvnInputs(params.coins, walletAddress);
  const pending = new Set(params.reserved);
  let fee = estimateP2pkhFee(1, DIRECT_OUTPUT_SLOTS), inputs: PublicCoin[] = [];
  for (let i = 0; i <= verified.length; i++) {
    inputs = selectRvnUtxos({ utxos: verified, targetSats: checked.atoms, feeSats: fee, spentPending: pending }).selected as PublicCoin[];
    const next = estimateP2pkhFee(inputs.length, DIRECT_OUTPUT_SLOTS);
    if (next <= fee) break;
    fee = next;
  }
  const total = inputs.reduce((n, c) => n + c.satoshis, 0);
  const remainder = total - checked.atoms - fee;
  if (!Number.isSafeInteger(remainder) || remainder < 0) throw new Error('잔액 계산을 다시 확인해 주세요.');
  const changeSats = remainder >= RVN_DUST_THRESHOLD_SATS ? remainder : 0;
  const tx: WireTransaction = {
    version: 2, locktime: 0,
    inputs: inputs.map(c => ({ txid: c.txid, vout: c.vout, script: new Uint8Array(), sequence: 0xffffffff })),
    outputs: [{ sats: checked.sellerAtoms, script: hexToBytes(checked.companyScript) }, { sats: 0, script: hexToBytes(checked.memoScript) }],
  };
  if (checked.feeAtoms > 0) {
    if (!checked.feeScript) throw new Error('direct-pay-fee-output');
    tx.outputs.push({ sats: checked.feeAtoms, script: hexToBytes(checked.feeScript) });
  }
  if (changeSats) tx.outputs.push({ sats: changeSats, script: addressToScriptPubKey(walletAddress) });
  return { unsignedHex: serializeWire(tx), coins: inputs, feeSats: fee + remainder - changeSats, changeSats, atoms: checked.atoms,
    sellerAtoms: checked.sellerAtoms, platformFeeAtoms: checked.feeAtoms,
    companyScript: checked.companyScript, feeScript: checked.feeScript, memoScript: checked.memoScript, walletAddress };
}

/** 지갑의 기존 서명기(signOwnedTransaction: 입력마다 SIGHASH_ALL, 이 지갑 주소의 입력만)로 서명하고 결과를 다시 검사한다. */
export function signDirectPayment(plan: DirectPlan, fundingKey: Uint8Array): string {
  const raw = signOwnedTransaction(plan.unsignedHex, plan.coins, fundingKey);
  inspectDirectPayment(raw, plan);
  return raw;
}

/**
 * 서명된 거래가 계획과 정확히 같은지:
 * 제작자 출력 정확히 1개(sellerAtoms) · 플랫폼 수수료 출력 정확히 1개(feeAtoms, 수수료가 있을 때만 — 없으면 0개) ·
 * 메모 1개(지갑이 만든 것, 0) · 나머지는 내 주소 잔돈 · 모든 입력 SIGHASH_ALL.
 * 중복 출력은 합치지 않고 거절한다(게임 검증기와 같은 규칙 — 같은 주소로 두 번 나누어 보내는 거래는 만들지 않는다).
 */
export function inspectDirectPayment(raw: string, plan: Pick<DirectPlan, 'coins' | 'sellerAtoms' | 'platformFeeAtoms' | 'companyScript' | 'feeScript' | 'memoScript' | 'walletAddress'>): void {
  const tx = parseWire(raw);
  const own = bytesToHex(addressToScriptPubKey(plan.walletAddress));
  const scripts = tx.outputs.map(o => bytesToHex(o.script));
  const seller = tx.outputs.filter((_, i) => scripts[i] === plan.companyScript);
  const fee = plan.feeScript === null ? [] : tx.outputs.filter((_, i) => scripts[i] === plan.feeScript);
  const nullData = tx.outputs.filter(o => o.script[0] === 0x6a);
  if (plan.platformFeeAtoms > 0 ? plan.feeScript === null || plan.feeScript === plan.companyScript : plan.feeScript !== null || plan.platformFeeAtoms !== 0) throw new Error('direct-pay-fee-output');
  if (seller.length !== 1 || seller[0].sats !== plan.sellerAtoms) throw new Error('direct-pay-company-output');
  if (plan.platformFeeAtoms > 0 && (fee.length !== 1 || fee[0].sats !== plan.platformFeeAtoms)) throw new Error('direct-pay-fee-output');
  if (nullData.length !== 1 || bytesToHex(nullData[0].script) !== plan.memoScript || nullData[0].sats !== 0) throw new Error('direct-pay-memo-output');
  if (scripts.some((s, i) => s !== plan.companyScript && s !== plan.memoScript && s !== plan.feeScript && !(s === own && tx.outputs[i].sats >= RVN_DUST_THRESHOLD_SATS))) throw new Error('direct-pay-extra-output');
  if (tx.inputs.length !== plan.coins.length) throw new Error('direct-pay-inputs');
  tx.inputs.forEach((input, i) => {
    const coin = plan.coins[i];
    if (input.txid !== coin.txid || input.vout !== coin.vout || !verifyWireInput(tx, i, hexToBytes(coin.scriptPubKey), 1)) throw new Error('direct-pay-signature');
  });
}

/** 보관함(outbox)의 거래 중 같은 메모(= 같은 주인·nonce·아이템)를 이미 담은 것이 있으면 true. 같은 견적으로 두 번 내지 않는다. */
export function memoAlreadyPaid(rawTransactions: readonly string[], memoScript: string): boolean {
  for (const raw of rawTransactions) {
    try { if (parseWire(raw).outputs.some(o => o.script[0] === 0x6a && bytesToHex(o.script) === memoScript)) return true; }
    catch { /* 보관함의 깨진 기록은 다른 화면이 다룬다 */ }
  }
  return false;
}

/** memo v3 OP_RETURN 의 앞부분: 6a <len> "RVDP" 03 <gameIndex u16>. 이 게임 메모만 고른다. */
export const memoPrefix = (gameIndex: number) => '52564450' + '03' + gameIndex.toString(16).padStart(4, '0');

/** 거래 안에 이 게임의 회사 주소 출력과 이 게임(gameIndex)의 RVDP v3 메모가 있는가(이력 후보 판정). 다른 게임 결제는 고르지 않는다. */
export function isDirectPayment(outputs: ReadonlyArray<{ scriptHex: string }>, companyScripts: ReadonlySet<string>, gameIndex: number): boolean {
  const prefix = memoPrefix(gameIndex);
  return outputs.some(o => companyScripts.has(o.scriptHex)) && outputs.some(o => o.scriptHex.startsWith('6a') && o.scriptHex.slice(4, 4 + prefix.length) === prefix);
}
