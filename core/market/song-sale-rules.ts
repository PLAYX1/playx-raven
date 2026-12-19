/**
 * 12-05 「X 판매 v1」 — 곡 한 곡을 링크 하나로 파는 규칙(순수 함수, 서버·네트워크·시계 없음).
 * 공유 페이지(release-site/og/song-page.mjs)·웹 지갑(phone/web/song-link.ts)·판매자 열쇠 내주기(phone/ui/store/seller-adapter.ts)가 같이 읽는다.
 * 데스크탑이 바이트 그대로 복사해 갈 수 있게 의존은 base58check 하나뿐이다.
 *
 * 대표 결정(12-05, 페이블 판정 위임):
 *   · 파는 것 = 「곡 파일 + 듣는 권리」(상품). 이용료 1% 는 **상품 값 안에서**: 한 거래 두 출력 [판매자 값−1% · 운영자 1%] — 아무도 돈을 맡지 않는다.
 *     수량형 곡 표(번호표)는 덤이다 — 표를 주고받는 것(교환)에는 이용료를 붙이지 않는다(대체 가능 토큰 교환 수수료 = 가상자산사업자 위험).
 *     그래서 곡 결제 요청에는 자산 칸(asset)을 넣지 않는다(넣으면 수량형 0% 규칙이 걸린다 — btc-pay rvnPaySplit).
 *   · 전달: 값이 10,000 RVN 이하면 1확인, 넘으면 6확인(FINAL).
 *   · 전곡 무료 듣기는 Holy Night Party 한 곡(12-13 「바로 서」는 플네시모 곡이라 레이븐볼트에서 뺌). 나머지는 30~60초 미리듣기.
 *   · 화면 말: 「미리듣기」「산 곡 듣기」. 「스트리밍」은 쓰지 않는다. 곡 만든 도구 이름(외부 AI 음악 서비스)은 어디에도 쓰지 않는다.
 */
import { checkLinkDeliver, type LinkDeliver } from '../creator/auto-deliver-link';
import { isValidRvnAddressStrict } from '../wallet-offline/base58check';
import {
  LARGE_SALE_CONFIRMATIONS, PRODUCT_SALE_FEE_BPS, SATS_PER_RVN, SMALL_SALE_CONFIRMATIONS, SMALL_SALE_MAX_ATOMS, SMALL_SALE_MAX_RVN, isProductSaleKind, productDeliveryConfirmations, type ProductSaleKind,
} from './product-sale-rules';
// 종류 무관 층(product-sale-rules) — 곡은 그 첫 종류(music). 확인 수·이용료는 한 곳.
export { LARGE_SALE_CONFIRMATIONS, SATS_PER_RVN, SMALL_SALE_CONFIRMATIONS, SMALL_SALE_MAX_ATOMS, SMALL_SALE_MAX_RVN };

/** 곡 판매 이용료 1%(값 안에서) = 종류 무관 PRODUCT_SALE_FEE_BPS. 산식은 btc-pay rvnPaySplit → used/deal splitPaymentSats → product-doc feeAmount(내림·상한 500 RVN·0.01 RVN 미만 면제) 하나. */
export const SONG_SALE_FEE_BPS = PRODUCT_SALE_FEE_BPS;
/** 결제 요청 종류 — 토큰이 아닌 디지털 물건의 값은 'goods'(btc-pay 머리말 「허용」). */
export const SONG_SALE_PAY_KIND = 'goods' as const;

/* ── 전달 확인 수(종류 무관 productDeliveryConfirmations 와 같은 함수) ── */
/** 값(atoms) → 곡 파일 열쇠를 내주기 전에 기다릴 확인 수. 10,000 RVN 이하 1 · 넘으면 6 · 읽을 수 없으면 6. */
export const songDeliveryConfirmations = productDeliveryConfirmations;

/* ── 듣기 ─────────────────────────────────────────────────────── */
/** 전곡을 무료로 들려주는 곡(가수마다 1곡 — 판정 §5). 이 목록 밖의 곡이 전곡을 싣으면 목록 검사가 거절한다. */
export const FREE_FULL_SONG_SLUGS: readonly string[] = Object.freeze(['holy-night-party']);
export const PREVIEW_MIN_SECONDS = 30;
export const PREVIEW_MAX_SECONDS = 60;
export type SongListening = { mode: 'full'; seconds: number } | { mode: 'preview'; seconds: number } | { mode: 'none' };

/* ── 목록(release-site/songs/catalog.json) ─────────────────────── */
export const SONG_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
const SHA256 = /^[a-f0-9]{64}$/;
const FILE_PATH = /^\/songs\/(cover|preview)\/[a-z0-9-]{1,64}\.(jpg|png|mp3|m4a)$/;
/** 화면·카드·글 어디에도 나오면 안 되는 말. 대소문자·띄어쓰기 무시. */
// 외부 AI 음악 서비스 이름은 글자 그대로 적지 않는다(배포 묶음에도 그 이름이 보이지 않게) — 글자 번호로 만든다.
export const FORBIDDEN_SONG_WORDS: readonly string[] = Object.freeze(['스트리밍', 'streaming', String.fromCharCode(115, 117, 110, 111), String.fromCharCode(0xc218, 0xb178)]);
export function forbiddenSongWord(text: unknown): string | null {
  const t = String(text ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, '');
  return FORBIDDEN_SONG_WORDS.find(w => t.includes(w.replace(/\s+/g, ''))) ?? null;
}

export type SongFile = { path: string; sha256: string };
/** startSec(선택, 12-06 music2) = 미리듣기 클립이 곡 안에서 시작하는 자리(초). 같이 듣는 방이 방장 위치를 클립 위치로 옮길 때 쓴다. 없으면 0. */
export type SongPreview = SongFile & { seconds: number; full: boolean; startSec?: number };
export type SongEntry = {
  slug: string;
  /** 상품 종류(없으면 'music'). 지금 페이지·카드가 미리보기를 그리는 종류는 music 뿐 — 다른 종류는 설명만(product-sale-rules). */
  kind?: ProductSaleKind;
  /** draft = 페이지는 보이지만(검색 제외) 사기 단추가 없다. live = 판매 중. */
  status: 'draft' | 'live';
  titleKo: string; titleEn: string; singerKo: string; singerEn: string;
  aboutKo: string; aboutEn: string;
  priceRvn: number;
  /** 대표(운영자)가 만든 곡이면 true — 카드·페이지에 「운영자가 만든 곡」. */
  byOperator: boolean;
  /** 장르(선택, 12-17 — core/creator/music-genre 의 id). 없거나 모르는 값이면 화면은 「기타」로 본다 — 장르 때문에 목록 전체를 거절하지 않는다. */
  genre?: string;
  /** 덤으로 함께 가는 곡 표(수량형 자산). 없으면 null. 결제 요청에는 싣지 않는다. */
  asset: string | null;
  /** 이 곡 값을 받는 판매자 주소 — 곡마다 다른 주소(데스크탑이 받은 주소로 어느 곡인지 안다). 대표가 채우기 전에는 null(= 사기 단추 없음). */
  payTo: string | null;
  cover: SongFile | null;
  preview: SongPreview | null;
  /**
   * 12-06 자고 있어도 팔기: 산 뒤 전곡을 받는 길(공개 값만 — core/creator/auto-deliver-link LinkDeliver).
   * 잠긴 전곡은 판매자 레이븐볼트 데스크탑 IPFS 에만(cid · sha256 · 크기) · 열쇠는 판매 창구(door)의 Nostr 열쇠 글로만. 없으면 이 곡은 아직 자동 전달 전.
   */
  deliver?: LinkDeliver | null;
};
export type SongRates = { krwPerRvn: number; usdPerRvn: number; asOf: string; source: string };
export type SongCatalog = { version: 1; reviewed: string; feeAddress: string; rates: SongRates | null; songs: SongEntry[] };

export class SongCatalogError extends Error {
  constructor(readonly code: string, readonly slug: string | null = null) { super(slug ? `${code}:${slug}` : code); this.name = 'SongCatalogError'; }
}
const str = (v: unknown, max: number, min = 1): v is string => typeof v === 'string' && [...v].length >= min && [...v].length <= max && !/[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(v) && v.trim() === v;
const fileOk = (f: unknown, kind: 'cover' | 'preview'): f is SongFile => {
  const x = f as SongFile | null;
  return !!x && typeof x === 'object' && typeof x.path === 'string' && FILE_PATH.test(x.path) && x.path.startsWith(`/songs/${kind}/`) && typeof x.sha256 === 'string' && SHA256.test(x.sha256)
    // 파일 이름에 내용 지문 앞 8자 — 바뀐 파일은 새 주소(오래 캐시해도 안전)
    && x.path.includes(x.sha256.slice(0, 8));
};

/**
 * 목록 검사 — 하나라도 틀리면 던진다(조용히 빼지 않는다: 대표가 고친 목록이 반쯤 적용되는 일이 없게).
 * feeAddress 는 코드가 아는 운영자 주소와 같아야 하고, 판매자 주소는 그 주소일 수 없으며 곡마다 달라야 한다.
 */
export function checkSongCatalog(value: unknown, operatorAddress: string): SongCatalog {
  const c = value as SongCatalog | null;
  if (!c || typeof c !== 'object' || c.version !== 1 || !str(c.reviewed, 10, 10) || !Array.isArray(c.songs) || c.songs.length > 500) throw new SongCatalogError('shape');
  if (c.feeAddress !== operatorAddress) throw new SongCatalogError('fee-address');
  if (c.rates !== null) {
    const r = c.rates;
    if (!r || typeof r !== 'object' || !(r.krwPerRvn > 0 && r.krwPerRvn < 1e6) || !(r.usdPerRvn > 0 && r.usdPerRvn < 1e4) || !str(r.asOf, 10, 10) || !str(r.source, 120)) throw new SongCatalogError('rates');
  }
  const slugs = new Set<string>(), payTos = new Set<string>();
  for (const s of c.songs) {
    const slug = typeof s?.slug === 'string' ? s.slug : null;
    const bad = (code: string): never => { throw new SongCatalogError(code, slug); };
    if (!s || typeof s !== 'object' || !slug || !SONG_SLUG.test(slug)) bad('slug');
    if (slugs.has(slug!)) bad('slug-duplicate');
    slugs.add(slug!);
    if (s.status !== 'draft' && s.status !== 'live') bad('status');
    if (s.kind !== undefined && !isProductSaleKind(s.kind)) bad('kind');
    // 소리 미리듣기는 곡에만(책·그림 미리보기 파일 칸은 다음 판 — product-sale-rules productPreviewRule).
    if ((s.kind ?? 'music') !== 'music' && s.preview !== null) bad('preview-kind');
    if (!str(s.titleKo, 80) || !str(s.titleEn, 80) || !str(s.singerKo, 40) || !str(s.singerEn, 40) || !str(s.aboutKo, 200, 0) || !str(s.aboutEn, 200, 0)) bad('text');
    for (const t of [s.titleKo, s.titleEn, s.singerKo, s.singerEn, s.aboutKo, s.aboutEn]) if (forbiddenSongWord(t)) bad('forbidden-word');
    if (!Number.isSafeInteger(s.priceRvn) || s.priceRvn < 1 || s.priceRvn > 1_000_000) bad('price');
    if (typeof s.byOperator !== 'boolean') bad('by-operator');
    if (s.asset !== null && (typeof s.asset !== 'string' || !/^[A-Z0-9._/]{3,32}$/.test(s.asset))) bad('asset');
    if (s.payTo !== null) {
      if (typeof s.payTo !== 'string' || !s.payTo.startsWith('R') || !isValidRvnAddressStrict(s.payTo)) bad('pay-to');
      if (s.payTo === operatorAddress) bad('pay-to-fee-address');
      if (payTos.has(s.payTo!)) bad('pay-to-duplicate');
      payTos.add(s.payTo!);
    }
    if (s.status === 'live' && s.payTo === null) bad('live-without-pay-to');
    if (s.cover !== null && !fileOk(s.cover, 'cover')) bad('cover');
    if (s.deliver !== undefined && s.deliver !== null && (!checkLinkDeliver(s.deliver) || s.payTo === null)) bad('deliver');
    if (s.preview !== null) {
      const p = s.preview;
      if (!fileOk(p, 'preview') || typeof p.full !== 'boolean' || !Number.isSafeInteger(p.seconds)) bad('preview');
      if (p.full && !FREE_FULL_SONG_SLUGS.includes(slug!)) bad('preview-full-not-free');
      if (!p.full && (p.seconds < PREVIEW_MIN_SECONDS || p.seconds > PREVIEW_MAX_SECONDS)) bad('preview-seconds');
      if (p.full && (p.seconds < 1 || p.seconds > 15 * 60)) bad('preview-seconds');
      if (p.startSec !== undefined && (!Number.isSafeInteger(p.startSec) || p.startSec < 0 || p.startSec > 15 * 60 || (p.full && p.startSec !== 0))) bad('preview-start');
    }
  }
  return c;
}

export function songListening(s: Pick<SongEntry, 'slug' | 'preview'>): SongListening {
  if (!s.preview) return { mode: 'none' };
  return s.preview.full && FREE_FULL_SONG_SLUGS.includes(s.slug) ? { mode: 'full', seconds: s.preview.seconds } : { mode: 'preview', seconds: Math.min(s.preview.seconds, PREVIEW_MAX_SECONDS) };
}
/** 사기 단추를 보여도 되나: 판매 중 + 받을 주소가 있다. */
export const songBuyable = (s: Pick<SongEntry, 'status' | 'payTo'>): boolean => s.status === 'live' && s.payTo !== null;

/* ── 값 표시 ───────────────────────────────────────────────────── */
export type SongLang = 'ko' | 'en';
const comma = (n: number) => Math.round(n).toLocaleString('en-US');
/** 「4,000 RVN」 */
export const rvnText = (rvn: number): string => `${comma(rvn)} RVN`;
/**
 * 참고 환산(표시만 — 결제·계산에는 쓰지 않는다). ko = 「≈ 2,920원」(10원 단위), en = 「≈ $2.22」(센트). 시세가 없으면 ''.
 * 1원·1센트보다 작으면 「≈ 1원 미만」이 아니라 빈칸 — 0 처럼 보이는 표시를 하지 않는다.
 */
export function approxFiatText(rvn: number, rates: SongRates | null, lang: SongLang): string {
  if (!rates || !(rvn > 0)) return '';
  if (lang === 'ko') {
    const won = rvn * rates.krwPerRvn;
    if (won < 10) return '';
    return `≈ ${comma(Math.round(won / 10) * 10)}원`;
  }
  const usd = rvn * rates.usdPerRvn;
  if (usd < 0.01) return '';
  return `≈ $${usd >= 100 ? comma(usd) : usd.toFixed(2)}`;
}

/* ── 공유 주소 · X 글 ─────────────────────────────────────────── */
export const SONG_ORIGIN = 'https://ravenvault.ex.erci.se';
export const songPath = (slug: string, lang: SongLang = 'ko'): string => `/m/${slug}${lang === 'en' ? '?l=en' : ''}`;
export const songUrl = (slug: string, lang: SongLang = 'ko'): string => SONG_ORIGIN + songPath(slug, lang);
/** 웹 지갑의 곡 사기 입구(phone/web/entry-intent ?song=). 결제는 웹에서(넷플릭스 방식 — 앱은 보기만). */
export const songBuyPath = (slug: string): string => `/wallet/?song=${slug}`;

export type SongPostKit = { url: string; urlEn: string; postKo: string; postEn: string; replyKo: string; replyEn: string };
/**
 * X 에 올릴 글 묶음. 본문에는 링크를 넣지 않는다(링크 글은 덜 퍼진다) — 링크는 첫 답글.
 * 해시태그는 #RVN 하나(+#RavenVault). 「$RVN」(가격 기호)·투자·수익 말은 쓰지 않는다. 길이·금지어는 core/share/x-share 로 시험이 본다.
 */
export function songPostKit(s: SongEntry, rates: SongRates | null): SongPostKit {
  const listen = songListening(s);
  const fiatKo = approxFiatText(s.priceRvn, rates, 'ko'), fiatEn = approxFiatText(s.priceRvn, rates, 'en');
  const priceKo = `${rvnText(s.priceRvn)}${fiatKo ? ` (${fiatKo})` : ''}`, priceEn = `${rvnText(s.priceRvn)}${fiatEn ? ` (${fiatEn})` : ''}`;
  const hearKo = listen.mode === 'full' ? '전곡을 무료로 들을 수 있어요.' : listen.mode === 'preview' ? `${listen.seconds}초 미리듣기를 눌러 보세요.` : '';
  const hearEn = listen.mode === 'full' ? 'The full song is free to listen to.' : listen.mode === 'preview' ? `Tap for a ${listen.seconds}-second preview.` : '';
  const postKo = [`「${s.titleKo}」 — ${s.singerKo}`, hearKo, `갖고 싶으면 ${priceKo}. 값의 99%는 가수 지갑으로 바로 가요.`, '#RVN #RavenVault'].filter(Boolean).join('\n');
  const postEn = [`"${s.titleEn}" — ${s.singerEn}`, hearEn, `Own it for ${priceEn}. 99% goes straight to the artist's wallet.`, '#RVN #RavenVault'].filter(Boolean).join('\n');
  const url = songUrl(s.slug, 'ko'), urlEn = songUrl(s.slug, 'en');
  return { url, urlEn, postKo, postEn, replyKo: `듣기·사기: ${url}`, replyEn: `Listen & buy: ${urlEn}` };
}
