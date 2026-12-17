import { REGISTRY_SOURCE, REGISTRY_SIGNATURE_SOURCE } from './registry-data';
import { PLATFORM_FEE_BPS_MAX, splitPrice } from './platform-fee';
import { verifyAllowlistSignature, type AllowlistPublicKey } from './allowlist';

/*
 * 레이븐볼트 게임 등록부 — 지갑 쪽 독립 구현.
 *
 * 지갑으로 신원 서명·직접 결제를 하는 모든 게임은 여기 한 줄(항목)로 등록된다. 지갑은 게임 페이지가 보낸 값을
 * 믿지 않고, 이 파일에 내장된 사본(registry-data.ts — 게임 public/commerce/registry.json 과 같아야 하고, 그 사본은
 * SHA-256 으로 고정)만 본다: origin 허용·회사 주소·아이템 분류·RVN 가격표·승인 상태.
 * 게임 쪽 검사기(vendor/game-registry.js)와 같은 규칙을 따로 구현했다(시험이 두 구현을 같은 입력으로 대조).
 *
 * 영구 값: gameId(서명 문구·주인 ID 해시·구매 ID 해시)와 gameIndex(신원 키 경로·메모). 한 번 정하면 바꾸거나
 * 다른 게임에 다시 쓰지 않는다 — 바꾸면 그 게임의 모든 사용자 신원과 구매가 끊긴다. 대장: docs/platform/add-a-game.md.
 */

export const REGISTRY_FORMAT = 'rv-game-registry';
export const REGISTRY_VERSION = 1;
/**
 * 신원 키 m/13'/175'/<IDENTITY_PLATFORM>'/<gameIndex>' (SLIP-0010 ed25519, 전부 hardened).
 * 13' SLIP-13 신원 용도 · 175' RVN · ASCII "RVGM"(RavenVault GaMe) = 0x5256474d = 1381386061 · 게임 번호.
 * 왜 새 상수인가: 옛 값 1380009545('RAFI', 'RAVI' 오타)는 「라비 한 게임」을 뜻하는 자리였다. 게임마다 다른 키가
 * 필요해 넷째 칸을 gameIndex 로 쓰면서, 단일 게임용 값과 섞이지 않게 플랫폼 이름을 새로 정했다. 아무도 결제하기
 * 전(2026-10-10)이라 옮길 사용자가 없다. 이 값은 이제 영구다.
 */
export const IDENTITY_PURPOSE = 13;
export const IDENTITY_COIN = 175;
export const IDENTITY_PLATFORM = 0x5256474d;
export const MAX_GAME_INDEX = 0xffff;
/** 시험 전용 데모 게임 번호. 출하 항목에는 쓸 수 없다. */
export const DEMO_GAME_INDEX = 0xffff;
/** 아이템 하나 가격의 플랫폼 상한(100,000 RVN). 항목은 낮출 수만 있다. */
export const PLATFORM_MAX_ITEM_ATOMS = 100_000 * 100_000_000;
export const MAX_PRICE_VERSION = 0xffff;
export const LANGUAGES = Object.freeze(['ko', 'en', 'ja', 'zh'] as const);
export type GameLanguage = typeof LANGUAGES[number];
export type Approval = 'draft-owner-decides' | 'approved';

export type CompanyAddress = { readonly address: string; readonly from: string; readonly until: string | null };
/** feeBps = 이 버전에서 플랫폼 몫(0~1500 bps). 수수료율도 가격처럼 **블록 시각**의 버전으로 판정한다. */
export type PriceVersion = { readonly id: number; readonly effectiveFrom: number; readonly feeBps: number; readonly prices: Readonly<Record<string, number>> };
export type PriceTable = { readonly note?: string; readonly draftAssumption?: { readonly krwPerRvn: number; readonly note?: string }; readonly versions: readonly PriceVersion[] };
export type GameEntry = {
  readonly gameId: string; readonly gameIndex: number; readonly status: 'active' | 'retired' | 'test';
  readonly names: Readonly<Record<GameLanguage, string>>; readonly origins: readonly string[];
  readonly enabled: boolean; readonly locked: boolean; readonly network: 'mock-rvn' | 'rvn-mainnet';
  readonly classesStatus: Approval; readonly classesNote?: string; readonly pricesStatus: Approval; readonly pricesNote?: string;
  readonly feeStatus: Approval; readonly feeNote?: string;
  readonly companyAddresses: readonly CompanyAddress[];
  readonly quoteMs: number; readonly quoteGraceMs: number; readonly overpayFlagBps: number;
  readonly confirmationTiers: ReadonlyArray<{ readonly maxAtoms: number; readonly confirmations: number }>;
  readonly maxCandidates: number; readonly maxItems: number; readonly maxItemAtoms: number;
  readonly itemClasses: Readonly<Record<string, 'account' | 'save'>>; readonly itemNames: Readonly<Record<string, string>>;
  readonly prices: PriceTable;
};
/** 플랫폼 자신의 수수료 수신 주소(기간 포함). 비어 있으면 수수료를 걷을 수 없다 → 수수료가 있는 판매는 열리지 않는다. */
export type PlatformInfo = { readonly note?: string; readonly feeAddresses: readonly CompanyAddress[] };
export type GameRegistry = { readonly format: typeof REGISTRY_FORMAT; readonly version: 1; readonly note?: string; readonly platform: PlatformInfo; readonly games: readonly GameEntry[] };
/** 신뢰 등급: unverified(허용 목록 밖: 외부 링크만) / verified(목록 안: 신원·배지, 결제 문은 닫힘) / payment(모든 판매 문이 열림). */
export type GameTier = 'unverified' | 'verified' | 'payment';
export type RegistryOptions = { allowTest?: boolean };

export type GameRegistryErrorCode = 'game-registry' | 'game-unregistered' | 'game-index' | 'direct-prices';
export class GameRegistryError extends Error {
  constructor(readonly code: GameRegistryErrorCode) { super(code); this.name = 'GameRegistryError'; }
}
function fail(code: GameRegistryErrorCode): never { throw new GameRegistryError(code); }

const GAME_ID = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;
const ITEM = /^[A-Za-z0-9_-]{1,16}$/;
const ADDRESS = /^R[1-9A-HJ-NP-Za-km-z]{25,34}$/;
const ENTRY_KEYS = ['gameId', 'gameIndex', 'status', 'names', 'origins', 'enabled', 'locked', 'network', 'classesStatus', 'classesNote',
  'pricesStatus', 'pricesNote', 'feeStatus', 'feeNote', 'companyAddresses', 'quoteMs', 'quoteGraceMs', 'overpayFlagBps', 'confirmationTiers', 'maxCandidates',
  'maxItems', 'maxItemAtoms', 'itemClasses', 'itemNames', 'prices'];
const OPTIONAL = new Set(['classesNote', 'pricesNote', 'feeNote']);
const VERSION_KEYS = ['id', 'effectiveFrom', 'prices', 'feeBps'];
const APPROVAL: readonly string[] = ['draft-owner-decides', 'approved'];
const int = (n: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const plain = (v: unknown): v is Record<string, Loose> => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export const isGameId = (id: unknown): id is string => typeof id === 'string' && GAME_ID.test(id);

/** 신원 키 경로 숫자들(hardened 표시 전). */
export function identityIndexes(gameIndex: number): readonly number[] {
  if (!int(gameIndex, 0, MAX_GAME_INDEX)) fail('game-index');
  return [IDENTITY_PURPOSE, IDENTITY_COIN, IDENTITY_PLATFORM, gameIndex];
}
export const identityPath = (gameIndex: number) => 'm/' + identityIndexes(gameIndex).map(i => i + "'").join('/');

function checkOrigin(origin: unknown, test: boolean) {
  if (typeof origin !== 'string') return fail('game-registry');
  let u: URL;
  try { u = new URL(origin); } catch { return fail('game-registry'); }
  if (u.origin !== origin) fail('game-registry');
  if (u.protocol === 'https:') return;
  if (test && u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)) return;
  fail('game-registry');
}

/** RVN 가격표: 날짜가 붙은 버전을 뒤에 추가만 한다. 형식이 틀리면 'direct-prices'. */
export function validatePriceTable(t: unknown, maxItemAtoms = PLATFORM_MAX_ITEM_ATOMS): PriceTable {
  if (!plain(t) || Object.keys(t).some(k => !['versions', 'draftAssumption', 'note'].includes(k)) ||
      !Array.isArray(t.versions) || t.versions.length < 1 || t.versions.length > 256 ||
      (t.note !== undefined && (typeof t.note !== 'string' || t.note.length > 2000))) fail('direct-prices');
  if (t.draftAssumption !== undefined && (!plain(t.draftAssumption) ||
      !(typeof t.draftAssumption.krwPerRvn === 'number' && Number.isFinite(t.draftAssumption.krwPerRvn) &&
        t.draftAssumption.krwPerRvn > 0 && t.draftAssumption.krwPerRvn <= 100_000_000))) fail('direct-prices');
  let id = 0, from = 0;
  for (const v of t.versions as Loose[]) {
    if (!v || !int(v.id, id + 1, MAX_PRICE_VERSION) || !int(v.effectiveFrom, Math.max(from + 1, 1_500_000_000), 4_102_444_800) || !plain(v.prices) ||
        !plain(v) || Object.keys(v).some(k => !VERSION_KEYS.includes(k)) || !int(v.feeBps, 0, PLATFORM_FEE_BPS_MAX)) fail('direct-prices');
    for (const [item, atoms] of Object.entries(v.prices)) {
      if (!ITEM.test(item) || !int(atoms, 1, maxItemAtoms)) fail('direct-prices');
      // 수수료가 있으면 모든 가격이 먼지 아닌 두 출력으로 나뉘어야 한다(작은 가격으로 수수료를 피하거나 거래를 깨지 못한다).
      if (v.feeBps > 0) { try { splitPrice(atoms, v.feeBps); } catch { fail('direct-prices'); } }
    }
    id = v.id; from = v.effectiveFrom;
  }
  return t as PriceTable;
}

/** 수신 주소 목록 {address, from, until}: 표준 모양·중복 없음. 게임 제작자 주소와 플랫폼 수수료 주소가 같이 쓴다. */
function checkAddressList(list: unknown): void {
  if (!Array.isArray(list)) return fail('game-registry');
  const seen = new Set<string>();
  for (const a of list as Loose[]) {
    if (!plain(a) || Object.keys(a).sort().join() !== 'address,from,until' || typeof a.address !== 'string' || !ADDRESS.test(a.address) ||
        seen.has(a.address) || !Number.isFinite(Date.parse(a.from)) ||
        (a.until !== null && !(Date.parse(a.until) > Date.parse(a.from)))) fail('game-registry');
    seen.add(a.address);
  }
}

/** 등록부의 platform 블록: 플랫폼 자신의 수수료 수신 주소(비어 있으면 아직 수수료를 걷을 수 없다). */
export function validatePlatform(p: unknown): PlatformInfo {
  if (!plain(p) || Object.keys(p).some(k => !['feeAddresses', 'note'].includes(k)) || !Array.isArray(p.feeAddresses) || p.feeAddresses.length > 8 ||
      (p.note !== undefined && (typeof p.note !== 'string' || p.note.length > 2000))) fail('game-registry');
  checkAddressList(p.feeAddresses);
  return p as PlatformInfo;
}

/** 항목 하나를 엄격히 검사한다(모르는 키도 거절). allowTest 는 시험 전용 status 'test' 를 허용한다 — 출하 경로는 주지 않는다. */
export function validateGameEntry(e: unknown, { allowTest = false }: RegistryOptions = {}): GameEntry {
  if (!plain(e) || Object.keys(e).some(k => !ENTRY_KEYS.includes(k)) || ENTRY_KEYS.some(k => !OPTIONAL.has(k) && !own(e, k))) fail('game-registry');
  const g = e as Loose;
  const test = g.status === 'test';
  if (!isGameId(g.gameId) || !int(g.gameIndex, 0, MAX_GAME_INDEX) ||
      !(['active', 'retired'].includes(g.status) || (allowTest && test)) ||
      (!test && g.gameIndex === DEMO_GAME_INDEX) ||
      !plain(g.names) || Object.keys(g.names).sort().join() !== [...LANGUAGES].sort().join() ||
      LANGUAGES.some(l => typeof g.names[l] !== 'string' || !g.names[l].trim() || g.names[l].length > 80) ||
      !Array.isArray(g.origins) || g.origins.length < 1 || g.origins.length > 8 || new Set(g.origins).size !== g.origins.length) fail('game-registry');
  for (const o of g.origins) checkOrigin(o, test);
  for (const k of ['classesNote', 'pricesNote', 'feeNote']) if (g[k] !== undefined && (typeof g[k] !== 'string' || g[k].length > 2000)) fail('game-registry');
  if (typeof g.enabled !== 'boolean' || typeof g.locked !== 'boolean' || !['mock-rvn', 'rvn-mainnet'].includes(g.network) ||
      !APPROVAL.includes(g.classesStatus) || !APPROVAL.includes(g.pricesStatus) || !APPROVAL.includes(g.feeStatus) ||
      !Array.isArray(g.companyAddresses) || g.companyAddresses.length > 16 ||
      g.quoteMs !== 900_000 || !int(g.quoteGraceMs, 0, 3_600_000) || !int(g.overpayFlagBps, 0, 10_000) ||
      !Array.isArray(g.confirmationTiers) || g.confirmationTiers.length < 1 ||
      !int(g.maxCandidates, 1, 5000) || !int(g.maxItems, 1, 4096) || !int(g.maxItemAtoms, 1, PLATFORM_MAX_ITEM_ATOMS) ||
      !plain(g.itemClasses) || !plain(g.itemNames)) fail('game-registry');
  // 은퇴한 게임은 아무것도 팔지 않는다(지난 구매는 계속 검증된다).
  if (g.status === 'retired' && (g.enabled || !g.locked)) fail('game-registry');
  let last = 0;
  for (const t of g.confirmationTiers) {
    if (!t || !int(t.maxAtoms, last + 1, g.maxItemAtoms) || !int(t.confirmations, 6, 1000)) fail('game-registry');
    last = t.maxAtoms;
  }
  checkAddressList(g.companyAddresses);
  const items = Object.entries(g.itemClasses);
  if (items.length > g.maxItems) fail('game-registry');
  for (const [id, kind] of items) if (!ITEM.test(id) || !['account', 'save'].includes(kind as string)) fail('game-registry');
  if (Object.keys(g.itemNames).sort().join() !== Object.keys(g.itemClasses).sort().join() ||
      Object.values(g.itemNames).some(n => typeof n !== 'string' || !n.trim() || n.length > 80)) fail('game-registry');
  validatePriceTable(g.prices, g.maxItemAtoms);
  for (const v of g.prices.versions) for (const id of Object.keys(v.prices)) if (!own(g.itemClasses, id)) fail('game-registry');
  return g as GameEntry;
}

/** 등록부 전체: gameId·gameIndex·origin·회사 주소는 게임끼리 겹치지 않는다. */
export function validateRegistry(doc: unknown, options: RegistryOptions = {}): GameRegistry {
  if (!plain(doc) || doc.format !== REGISTRY_FORMAT || doc.version !== REGISTRY_VERSION ||
      Object.keys(doc).some(k => !['format', 'version', 'note', 'platform', 'games'].includes(k)) ||
      !Array.isArray(doc.games) || doc.games.length < 1 || doc.games.length > 1024) fail('game-registry');
  const platform = validatePlatform(doc.platform);
  const ids = new Set(), indexes = new Set(), origins = new Set(), addresses = new Set();
  for (const e of doc.games as Loose[]) {
    validateGameEntry(e, options);
    if (ids.has(e.gameId) || indexes.has(e.gameIndex)) fail('game-registry');
    ids.add(e.gameId); indexes.add(e.gameIndex);
    for (const o of e.origins) { if (origins.has(o)) fail('game-registry'); origins.add(o); }
    for (const a of e.companyAddresses) { if (addresses.has(a.address)) fail('game-registry'); addresses.add(a.address); }
  }
  // 플랫폼 수수료 주소는 어떤 게임의 수신 주소도 될 수 없고(게임이 자기에게 수수료를 내는 길 차단),
  // 수수료가 승인된 0 초과 게임이 있으면 수수료 주소가 하나 이상 있어야 한다.
  for (const a of platform.feeAddresses) if (addresses.has(a.address)) fail('game-registry');
  for (const e of doc.games as Loose[]) {
    if (e.feeStatus === 'approved' && e.prices.versions.some((v: Loose) => v.feeBps > 0) && platform.feeAddresses.length === 0) fail('game-registry');
  }
  return doc as GameRegistry;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') { for (const v of Object.values(value)) deepFreeze(v); Object.freeze(value); }
  return value;
}

/**
 * 서명을 먼저 확인하고(공개키는 allowlist.ts 에 내장) 그다음에야 내용을 검사해 등록부를 만든다.
 * 서명이 맞지 않으면 던진다 — 서명 없는 등록부로는 지갑이 어떤 게임에도 서명·결제하지 않는다.
 */
export function loadSignedRegistry(source: unknown, signature: unknown, publicKeys?: readonly AllowlistPublicKey[], options: RegistryOptions = {}): GameRegistry {
  const copy = JSON.parse(JSON.stringify(source));
  verifyAllowlistSignature(copy, signature, publicKeys);
  return validateRegistry(copy, options);
}

/**
 * 내장 등록부 서명이 틀렸을 때 무엇을 하나(🔶 대표 결정 — docs/signed-lists-hot-update.md §7).
 *   'halt'    : 지금까지의 동작. 모듈을 불러오는 순간 던진다 → 이 모듈을 import 하는 화면(phone/App.tsx)이 시작하지 못한다.
 *   'degrade' : 던지지 않고 「게임이 하나도 없는 등록부」로 낮춘다 → 모든 게임이 미검증(신원·결제 없음, 외부 링크만), 지갑은 열린다.
 *               이때 서명된 최신 목록(core/signed-lists)이 받아지면 그 목록의 게임만 「검증됨」(결제는 잠긴 채)으로 돌아온다.
 * 기본값은 대표가 정하기 전까지 기존 동작 그대로 'halt'.
 */
export type BuiltinFailurePolicy = 'halt' | 'degrade';
export const BUILTIN_REGISTRY_FAILURE_POLICY: BuiltinFailurePolicy = 'halt';

/** 'degrade' 일 때 쓰는 빈 등록부. 게임이 없어 gameTier 는 늘 unverified, gameById 는 game-unregistered. */
const EMPTY_REGISTRY: GameRegistry = deepFreeze({ format: REGISTRY_FORMAT, version: 1, platform: { feeAddresses: [] }, games: [] } as GameRegistry);

export type BuiltinRegistry = { readonly registry: GameRegistry; readonly degraded: boolean; readonly listVersion: number };
/** 내장 등록부를 서명 검사와 함께 읽는다. 실패하면 policy 에 따라 던지거나(halt) 빈 등록부로 낮춘다(degrade). 시험이 직접 부른다. */
export function loadBuiltinRegistry(source: unknown, signature: unknown, publicKeys?: readonly AllowlistPublicKey[],
  policy: BuiltinFailurePolicy = BUILTIN_REGISTRY_FAILURE_POLICY): BuiltinRegistry {
  try {
    const registry = deepFreeze(loadSignedRegistry(source, signature, publicKeys));
    return { registry, degraded: false, listVersion: (signature as { listVersion: number }).listVersion };
  } catch (error) {
    if (policy === 'halt') throw error;
    return { registry: EMPTY_REGISTRY, degraded: true, listVersion: 0 };
  }
}

const BUILTIN = loadBuiltinRegistry(REGISTRY_SOURCE, REGISTRY_SIGNATURE_SOURCE);
/**
 * 🔴 지갑 내장 등록부(출하) = **서명된 허용 목록**. 시험 항목(status 'test')은 들어갈 수 없다(allowTest 없이 검사).
 * 항목·주소·가격·수수료율을 바꾸는 절차는 docs/platform/add-a-game.md — 게임 파일과 같아야 하고 시험이 해시로 확인한다.
 * 이것은 「기본값(최소 시작 목록)」이다. 실행 중에 받은 서명된 최신 목록이 있으면 activeGameRegistry() 가 그것을 돌려준다(core/signed-lists).
 */
export const GAME_REGISTRY: GameRegistry = BUILTIN.registry;
/** 내장 등록부 서명이 틀려 빈 등록부로 낮췄는가('degrade' 정책에서만 true 가 될 수 있다). */
export const GAME_REGISTRY_DEGRADED: boolean = BUILTIN.degraded;
/** 내장 등록부 서명의 listVersion(낮췄으면 0). 받은 목록의 등록부가 이보다 옛것이면 내장본을 쓴다(지갑 업데이트 뒤 되돌림 방지). */
export const GAME_REGISTRY_LIST_VERSION: number = BUILTIN.listVersion;

/*
 * 실행 중 갱신(서명된 최신 목록). 서명·내용 검사를 통과한 등록부만 adoptVerifiedRegistry 로 들어오고(allowTest 없이 다시 검사),
 * 그렇게 들어온 것만 setActiveGameRegistry 로 「지금 쓰는 등록부」가 될 수 있다. 조회 함수의 기본값이 이것이다.
 */
const ADOPTED = new WeakSet<object>([GAME_REGISTRY, EMPTY_REGISTRY]);
/** 이미 서명 검사를 마친 등록부 문서를 출하 규칙(시험 항목 금지)으로 다시 검사하고 얼려서 받아들인다. */
export function adoptVerifiedRegistry(doc: unknown): GameRegistry {
  const copy = JSON.parse(JSON.stringify(doc));
  const r = deepFreeze(validateRegistry(copy));
  ADOPTED.add(r);
  return r;
}
let active: GameRegistry = GAME_REGISTRY;
/** 지금 쓰는 등록부: 서명된 최신 목록이 적용됐으면 그것, 아니면 내장본. */
export const activeGameRegistry = (): GameRegistry => active;
/** null 이면 내장본으로 되돌린다. adoptVerifiedRegistry 를 거치지 않은 등록부는 받지 않는다. */
export function setActiveGameRegistry(registry: GameRegistry | null): void {
  if (registry !== null && !ADOPTED.has(registry)) fail('game-registry');
  active = registry ?? GAME_REGISTRY;
}

/** 주입된(시험) 등록부는 allowTest 로, 내장·받아들인 등록부는 그대로 검사한다. */
function checked(registry: GameRegistry): GameRegistry {
  return ADOPTED.has(registry) ? registry : validateRegistry(registry, { allowTest: true });
}

export function gameById(gameId: unknown, registry: GameRegistry = activeGameRegistry()): GameEntry {
  const r = checked(registry);
  const e = isGameId(gameId) ? r.games.find(g => g.gameId === gameId) : undefined;
  return e ?? fail('game-unregistered');
}

export function gameForOrigin(origin: unknown, registry: GameRegistry = activeGameRegistry()): GameEntry {
  const r = checked(registry);
  const e = typeof origin === 'string' ? r.games.find(g => g.origins.includes(origin)) : undefined;
  return e ?? fail('game-unregistered');
}

/**
 * 요청 하나의 게임을 정한다: 메시지의 gameId 로 찾은 항목과, 요청을 보낸 iframe 의 실제 origin(event.origin)으로 찾은
 * 항목이 **같은 게임**이어야 한다. 한 게임 페이지가 다른 게임 이름으로 서명·결제를 받아 가는 길을 막는다.
 */
export function gameForRequest(gameId: unknown, requestOrigin: unknown, registry: GameRegistry = activeGameRegistry()): GameEntry {
  const byId = gameById(gameId, registry);
  if (typeof requestOrigin !== 'string' || !byId.origins.includes(requestOrigin)) fail('game-unregistered');
  return byId;
}

/** 화면에 보일 게임 이름(지갑 내장 사본의 것 — 게임 페이지가 보낸 이름은 쓰지 않는다). */
export function gameName(game: Pick<GameEntry, 'names'>, lang: string): string {
  return (LANGUAGES as readonly string[]).includes(lang) ? game.names[lang as GameLanguage] : game.names.ko;
}

/**
 * 요청의 신뢰 등급(게임 gameTier 와 같은 규칙):
 *   unverified — 서명된 목록에 없거나 origin 이 목록에 없음: 외부 링크만. 신원 서명·결제·배지 없음.
 *   verified   — 목록에 있음: 신원 서명·「검증됨」 배지. 결제 문은 아직 닫혀 있음.
 *   payment    — 목록에 있고 모든 판매 문(스위치·망·분류·가격·수수료 승인·수신 주소·수수료 주소)이 열림.
 */
export function gameTier(gameId: unknown, requestOrigin: unknown, registry: GameRegistry = activeGameRegistry()): GameTier {
  const r = checked(registry);
  const e = isGameId(gameId) ? r.games.find(g => g.gameId === gameId) : undefined;
  if (!e || (requestOrigin !== undefined && (typeof requestOrigin !== 'string' || !e.origins.includes(requestOrigin)))) return 'unverified';
  const open = (e.status === 'active' || e.status === 'test') && e.enabled === true && e.locked === false && e.network === 'rvn-mainnet' &&
    e.classesStatus === 'approved' && e.pricesStatus === 'approved' && e.feeStatus === 'approved' && e.companyAddresses.length > 0 &&
    (!e.prices.versions.some(v => v.feeBps > 0) || r.platform.feeAddresses.length > 0);
  return open ? 'payment' : 'verified';
}
