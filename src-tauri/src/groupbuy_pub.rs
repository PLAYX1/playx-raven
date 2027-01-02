//! 공동구매 열림 쪽지 — Nostr kind 31406 `rv.groupbuy/1` (2026-11-22 대표 결정: 레이븐볼트는 플랫폼).
//!
//! ## 한 줄로
//!
//! 이 가게 메뉴의 공동구매 품목(`group` 칸이 있는 품목, `groupbuy.rs`)마다 서명한 「열림」 쪽지를 공개 릴레이에
//! 올린다. 폰·웹 장터의 「공동구매」 칩이 이것을 읽어 **PLAY X 장터만이 아니라 모든 판매자의** 공동구매를 보인다.
//! 누르면 이 가게의 고정 링크(`/s/…`, `map_format::shop_link_*`)로 가게 페이지(`/`)가 열리고, 손님은 거기서
//! 평소처럼 주문·결제한다(`/api/order`). **새 결제 창구는 없다.**
//!
//! ## 정본은 폰 쪽 문서다
//!
//! `ravenvault/docs/MERCHANT-EVENT-FORMAT.md` §6 (폰 `core/market/merchants/groupbuy.ts`). 한 칸이라도 다르면
//! 폰이 조용히 버린다 — 아래 시험이 문서의 시험 벡터(고정 키 0x15·0x17)를 그대로 대조한다.
//! 두 겹 서명(겉 Nostr · 안 레이븐코인 메시지 서명)과 열쇠는 지도 이름표와 **같은 것**(`map.rs keys`)을 쓴다 —
//! 그래야 폰이 이 쪽지와 그 가게 이름표를 같은 발행 주소로 묶는다.
//!
//! ## 언제 올리나
//!
//! 지도에 가게를 올려 둔 동안, 영업 신호 박동(5분, `map.rs`)마다 살핀다. 칸이 바뀌었거나 이번 실행 첫 박동이거나
//! 1시간이 지났으면 다시 올린다(폰은 24시간 넘게 소식 없는 것을 버린다). 마감·품목 삭제·공동구매 해제·[내리기] 때는
//! 마지막 칸 그대로 `ended` 를 한 번 올린다. 「지금 닫기」 동안에는 올리지 않는다(박동이 멈춘다).
//!
//! 🔴 손님 연락처·대기 명단·결제 장부는 **싣지 않는다**. 실리는 것은 메뉴판에 이미 공개된 것(이름·값·날짜·수량)뿐.

use crate::map_format::{self as fmt, RvnSigner};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicBool, Ordering};

pub const GROUPBUY_NOSTR_KIND: i64 = 31406;
pub const GROUPBUY_TAG: &str = "ravenvault-groupbuy";
pub const GROUPBUY_FORMAT: &str = "rv.groupbuy/1";
/// 칸이 그대로여도 이만큼 지나면 다시 올린다. 폰은 24시간 넘은 것을 버린다.
pub const REFRESH_SECS: i64 = 60 * 60;
/// 한 가게가 한 번에 올리는 최대 품목 수(폰은 판매자당 6개만 보인다 — 넉넉히).
const MAX_ITEMS: usize = 30;
const MAX_STOCK: i64 = 1_000_000;

/// 이번 실행에서 한 번이라도 살폈나 — 켤 때마다 한 번은 새로 올린다.
static FIRST_DONE: AtomicBool = AtomicBool::new(false);

/// 쪽지 한 장(서명 전).
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Gb {
    pub slug: String,
    pub item: String,
    pub state: String,
    pub title: String,
    pub price: String,
    pub currency: String,
    pub pickup: String,
    pub deadline: String,
    pub min: i64,
    pub max: i64,
    pub left: i64,
    pub delivery: Vec<String>,
    #[serde(default)]
    pub image: Option<String>,
    /// 01-02 덧붙인 칸 — 앱 안 상품 화면과 가게 대화가 바로 열리게(문서 §6.1). 따로 서명한다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub more: Option<More>,
    pub at: i64,
}

/// `talk` = 가게 대화 열쇠(공개키) · `info` = [이름, 값]들(INFO_KEYS 순서) · `thumb` = 작은 사진 자료(주소 아님) 또는 빈 글.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct More {
    pub talk: String,
    pub about: String,
    pub info: Vec<(String, String)>,
    pub thumb: String,
    /// 「이 대화 열쇠는 이 가게 것」 — 대화 열쇠로 발행 주소에 서명(`talk_proof`).
    pub proof: String,
}
pub const MORE_FORMAT: &str = "rv.groupbuy-more/1";
pub const INFO_KEYS: [&str; 6] = ["origin", "amount", "maker", "storage", "expiry", "ship"];
const ABOUT_MAX: usize = 600;
const INFO_MAX: usize = 80;
pub const THUMB_MAX: usize = 12_000;

/// 덧붙인 칸의 서명 대상(폰 `groupbuyMoreMessage` 와 글자 하나까지 같다).
pub fn more_message(issuer: &str, g: &Gb, m: &More) -> String {
    serde_json::to_string(&json!([MORE_FORMAT, issuer, g.slug, g.item, g.at, m.talk, m.about, m.info, m.thumb, m.proof])).unwrap_or_default()
}

/// 대화 열쇠가 발행 주소에 하는 서명. 릴레이에 올리지 않는 쪽지 모양(kind 21406 · 시각 0) — 폰 `shopTalkProofId` 와 같다.
pub fn talk_proof(talk_sk: &[u8; 32], issuer: &str) -> Option<String> {
    crate::shopkey::sign_with(talk_sk, 21406, json!([]), &format!("rv.shop-talk/1:{issuer}"), 0).ok()?["sig"].as_str().map(str::to_string)
}

/// 작은 사진의 한 변 상한. 12KB 라도 펴면 16383×16383 인 그림은 보는 앱을 쓰러뜨린다.
const THUMB_SIDE_MAX: u32 = 512;
/// 머리글에서 읽은 진짜 크기(폰 `thumb-size.ts` 와 같은 규칙 · 시험 자료 공유). 읽지 못하면 None.
fn thumb_size(webp: bool, b: &[u8]) -> Option<(u32, u32)> {
    let at = |i: usize| b.get(i).map(|x| *x as u32);
    if webp {
        if b.len() < 30 || &b[..4] != b"RIFF" || &b[8..12] != b"WEBP" {
            return None;
        }
        let (mut w, mut h, mut pictures, mut i) = (0, 0, 0, 12);
        while i + 8 <= b.len() {
            let n = u32::from_le_bytes(b[i + 4..i + 8].try_into().ok()?) as usize;
            let d = i + 8;
            let size = match &b[i..i + 4] {
                b"ANIM" | b"ANMF" => return None,
                b"VP8 " => {
                    if d + 10 > b.len() || b[d] & 1 == 1 || b[d + 3..d + 6] != [0x9d, 1, 0x2a] {
                        return None;
                    }
                    pictures += 1;
                    (( at(d + 6)? | at(d + 7)? << 8) & 0x3fff, (at(d + 8)? | at(d + 9)? << 8) & 0x3fff)
                }
                b"VP8L" => {
                    if d + 5 > b.len() || b[d] != 0x2f {
                        return None;
                    }
                    pictures += 1;
                    let v = u32::from_le_bytes(b[d + 1..d + 5].try_into().ok()?);
                    (1 + (v & 0x3fff), 1 + (v >> 14 & 0x3fff))
                }
                b"VP8X" => {
                    if d + 10 > b.len() || b[d] & 2 != 0 {
                        return None;
                    }
                    (1 + (at(d + 4)? | at(d + 5)? << 8 | at(d + 6)? << 16), 1 + (at(d + 7)? | at(d + 8)? << 8 | at(d + 9)? << 16))
                }
                _ => (0, 0),
            };
            w = w.max(size.0);
            h = h.max(size.1);
            i = d.checked_add(n)?.checked_add(n % 2)?;
        }
        return (pictures == 1 && w > 0 && h > 0).then_some((w, h));
    }
    if b.get(..2)? != [0xff, 0xd8] {
        return None;
    }
    let (mut size, mut i) = (None, 2);
    while i + 4 <= b.len() {
        if b[i] != 0xff {
            return None;
        }
        let m = b[i + 1];
        if m == 0xff {
            i += 1;
            continue;
        }
        if m == 0xda {
            return size.filter(|s: &(u32, u32)| s.0 > 0 && s.1 > 0);
        }
        let n = (at(i + 2)? << 8 | at(i + 3)?) as usize;
        if n < 2 || m < 0xc0 || (0xd0..=0xd9).contains(&m) {
            return None;
        }
        if (0xc0..=0xcf).contains(&m) && !matches!(m, 0xc4 | 0xc8 | 0xcc) {
            if size.is_some() || i + 9 > b.len() {
                return None;
            }
            size = Some((at(i + 7)? << 8 | at(i + 8)?, at(i + 5)? << 8 | at(i + 6)?));
        }
        i += 2 + n;
    }
    None
}
/// 작은 사진 — webp·jpeg 자료만(주소·svg 는 안 된다), 펼친 크기까지 작은 것만.
pub fn is_thumb(s: &str) -> bool {
    use base64::Engine;
    let (webp, body) = match (s.strip_prefix("data:image/webp;base64,"), s.strip_prefix("data:image/jpeg;base64,")) {
        (Some(b), _) => (true, b),
        (_, Some(b)) => (false, b),
        _ => return false,
    };
    s.len() <= THUMB_MAX && base64::engine::general_purpose::STANDARD.decode(body).ok().and_then(|b| thumb_size(webp, &b)).is_some_and(|(w, h)| w.max(h) <= THUMB_SIDE_MAX)
}

/// 글을 UTF-16 길이로 자르고 숨은 글자를 뺀다. `lines` 면 줄바꿈은 남긴다.
fn clean(s: &str, max: usize, lines: bool) -> String {
    let mut out = String::new();
    let mut n = 0;
    for c in s.trim().replace("\r\n", "\n").chars() {
        let c = if c == '\n' && !lines || c == '\t' { ' ' } else { c };
        if hidden(c) && c != '\n' {
            continue;
        }
        n += c.len_utf16();
        if n > max {
            break;
        }
        out.push(c);
    }
    out.trim().to_string()
}

/// 메뉴 품목 → 덧붙인 칸.
pub fn more_of(item: &Value, talk: &str, thumb: &str, proof: &str) -> More {
    let text = |v: &Value| v.as_str().unwrap_or("").to_string();
    More {
        talk: talk.to_string(),
        about: clean(&text(&item["desc"]), ABOUT_MAX, true),
        info: INFO_KEYS.iter().map(|k| (k.to_string(), clean(&text(&item["info"][k]), INFO_MAX, false))).filter(|(_, v)| !v.is_empty()).collect(),
        thumb: if is_thumb(thumb) { thumb.to_string() } else { String::new() },
        proof: proof.to_string(),
    }
}

/// 품목 id — `sha256("rv.groupbuy/1\n" ‖ 품목 이름)` hex 앞 16자.
pub fn item_id(name: &str) -> String {
    hex::encode(Sha256::digest(format!("{GROUPBUY_FORMAT}\n{name}").as_bytes()))[..16].to_string()
}

/// 서명 대상 — `JSON.stringify(["rv.groupbuy/1", issuer, slug, item, state, title, price, currency, pickup, deadline, min, max, left, delivery.join(","), image ?? "", at])`.
pub fn message(issuer: &str, g: &Gb) -> String {
    serde_json::to_string(&json!([
        GROUPBUY_FORMAT,
        issuer,
        g.slug,
        g.item,
        g.state,
        g.title,
        g.price,
        g.currency,
        g.pickup,
        g.deadline,
        g.min,
        g.max,
        g.left,
        g.delivery.join(","),
        g.image.as_deref().unwrap_or(""),
        g.at
    ]))
    .unwrap_or_default()
}

fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}
fn hidden(c: char) -> bool {
    matches!(c as u32, 0..=0x1f | 0x7f | 0x200b..=0x200f | 0x202a..=0x202e | 0x2066..=0x2069 | 0xfeff)
}
fn is_ymd(s: &str) -> bool {
    s.len() == 10 && s.as_bytes().iter().enumerate().all(|(i, b)| if i == 4 || i == 7 { *b == b'-' } else { b.is_ascii_digit() }) && crate::groupbuy::parse_ymd(s).is_some()
}
fn is_price(s: &str) -> bool {
    let (int, frac) = match s.split_once('.') {
        Some((a, b)) => (a, Some(b)),
        None => (s, None),
    };
    let int_ok = int == "0" || (!int.is_empty() && int.len() <= 12 && !int.starts_with('0') && int.bytes().all(|b| b.is_ascii_digit()));
    int_ok && frac.map_or(true, |f| (1..=8).contains(&f.len()) && f.bytes().all(|b| b.is_ascii_digit()))
}
fn is_cid(s: &str) -> bool {
    (46..=100).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() && b != b'0')
}

/// 폰 `groupbuyProblem` 과 같은 규칙. 맞으면 None.
pub fn problem(issuer_ok: bool, g: &Gb) -> Option<&'static str> {
    if !issuer_ok {
        return Some("issuer");
    }
    if !fmt::is_slug(&g.slug) {
        return Some("slug");
    }
    if g.item.len() != 16 || !g.item.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Some("item");
    }
    if g.state != "open" && g.state != "ended" {
        return Some("state");
    }
    if g.title.trim().is_empty() || g.title.trim() != g.title || js_len(&g.title) > 80 || g.title.chars().any(hidden) {
        return Some("title");
    }
    if !is_price(&g.price) || g.currency.len() != 3 || !g.currency.bytes().all(|b| b.is_ascii_uppercase()) {
        return Some("price");
    }
    if !is_ymd(&g.pickup) || !is_ymd(&g.deadline) || g.deadline > g.pickup {
        return Some("dates");
    }
    if !(1..=MAX_STOCK).contains(&g.min) || !(1..=MAX_STOCK).contains(&g.max) || !(0..=g.max).contains(&g.left) {
        return Some("counts");
    }
    let d = &g.delivery;
    if d.is_empty() || d.len() > 2 || d.iter().any(|m| m != "store" && m != "courier") || (d.len() == 2 && d[0] == d[1]) {
        return Some("delivery");
    }
    if let Some(i) = &g.image {
        let ok = js_len(i) <= 300
            && !i.chars().any(hidden)
            && (i.strip_prefix("ipfs://").is_some_and(is_cid) || (fmt::is_shop_url(i) && !i.contains('?') && !i.contains('#')));
        if !ok {
            return Some("image");
        }
    }
    if g.at <= 0 {
        return Some("at");
    }
    None
}

/// 쪽지 이벤트 — 검사 → 안쪽 서명 → 겉봉투 서명. content 키 순서는 폰 `signGroupbuy` + `pubkey` 와 같다(시험 벡터 id 까지 맞게).
pub fn build_event(signer: &RvnSigner, nostr_sk: &[u8; 32], area: &str, g: &Gb) -> Result<Value, String> {
    if let Some(p) = problem(true, g) {
        return Err(format!("공동구매 칸이 올바르지 않아요({p})."));
    }
    if !fmt::is_area(area) {
        return Err("동네는 5자리 지역 코드만 쓸 수 있어요. 정확한 위치는 받지 않아요.".into());
    }
    let signature = signer.sign(&message(&signer.address, g));
    let mut m = Map::new();
    m.insert("kind".into(), json!(GROUPBUY_FORMAT));
    m.insert("issuer".into(), json!(signer.address));
    m.insert("slug".into(), json!(g.slug));
    m.insert("item".into(), json!(g.item));
    m.insert("state".into(), json!(g.state));
    m.insert("title".into(), json!(g.title));
    m.insert("price".into(), json!(g.price));
    m.insert("currency".into(), json!(g.currency));
    m.insert("pickup".into(), json!(g.pickup));
    m.insert("deadline".into(), json!(g.deadline));
    m.insert("min".into(), json!(g.min));
    m.insert("max".into(), json!(g.max));
    m.insert("left".into(), json!(g.left));
    m.insert("delivery".into(), json!(g.delivery));
    if let Some(i) = &g.image {
        m.insert("image".into(), json!(i));
    }
    m.insert("at".into(), json!(g.at));
    m.insert("signature".into(), json!(signature));
    if let Some(more) = &g.more {
        m.insert("more".into(), json!(more));
        m.insert("moreSignature".into(), json!(signer.sign(&more_message(&signer.address, g, more))));
    }
    m.insert("pubkey".into(), json!(signer.pubkey));
    let content = serde_json::to_string(&Value::Object(m)).unwrap_or_default();
    let tags = json!([
        ["d", format!("{}/{}/{}", signer.address, g.slug, g.item)],
        ["t", GROUPBUY_TAG],
        ["g", area]
    ]);
    crate::shopkey::sign_with(nostr_sk, GROUPBUY_NOSTR_KIND, tags, &content, g.at)
}

/// 값 → 10진 글자(소수 8자리까지, 끝 0 없음). 음수·NaN·너무 큰 값은 None.
pub fn price_text(p: f64) -> Option<String> {
    if !p.is_finite() || p <= 0.0 || p >= 1e12 {
        return None;
    }
    let s = format!("{p:.8}");
    let s = s.trim_end_matches('0').trim_end_matches('.').to_string();
    is_price(&s).then_some(s)
}

/// 메뉴 → 지금 열린 공동구매 쪽지들(순수 함수 · 시험).
///
/// - `menu` = 사장이 적은 메뉴(최대 수량 = `stock`), `left` = 품목 이름 → 지금 남은 수(결제 확정·잡아 둔 것을 뺀 값).
/// - 값 없는 품목·약속이 틀린 품목(`spec_problem`)·마감이 지난 품목(`today > deadline`)은 싣지 않는다.
/// - 통화는 품목에 적힌 것, 없으면 가게 통화.
pub fn open_items(menu: &Value, left: &Value, shop_currency: &str, delivery: &[&str], slug: &str, today: i64, at: i64) -> Vec<Gb> {
    let mut out = Vec::new();
    for it in menu.as_array().cloned().unwrap_or_default() {
        let Some(spec) = crate::groupbuy::spec_of(&it) else { continue };
        if crate::groupbuy::spec_problem(&it).is_some() || today > spec.deadline {
            continue;
        }
        let name = it.get("name").and_then(Value::as_str).unwrap_or("").trim().to_string();
        let Some(price) = it.get("price").and_then(Value::as_f64).and_then(price_text) else { continue };
        let Some(max) = it.get("stock").and_then(Value::as_i64).filter(|n| (1..=MAX_STOCK).contains(n)) else { continue };
        let currency = it
            .get("currency")
            .and_then(Value::as_str)
            .map(str::to_uppercase)
            .filter(|c| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase()))
            .unwrap_or_else(|| shop_currency.to_uppercase());
        let g = it.get("group").cloned().unwrap_or(Value::Null);
        let ymd = |k: &str| g.get(k).and_then(Value::as_str).map(str::trim).unwrap_or("").to_string();
        let left_now = left.get(&name).and_then(Value::as_i64).unwrap_or(max).clamp(0, max);
        let image = it
            .get("image")
            .and_then(Value::as_str)
            .map(|s| s.chars().filter(char::is_ascii_alphanumeric).collect::<String>())
            .filter(|c| is_cid(c))
            .map(|c| format!("ipfs://{c}"));
        let gb = Gb {
            slug: slug.to_string(),
            item: item_id(&name),
            state: "open".into(),
            title: name,
            price,
            currency,
            pickup: ymd("pickup"),
            deadline: ymd("deadline"),
            min: spec.min.min(MAX_STOCK),
            max,
            left: left_now,
            delivery: delivery.iter().map(|s| s.to_string()).collect(),
            image,
            more: None,
            at,
        };
        if problem(true, &gb).is_none() {
            out.push(gb);
        }
        if out.len() >= MAX_ITEMS {
            break;
        }
    }
    out
}

/// 가게가 받는 방법 → 쪽지의 `delivery`. 가게에서 받기(기본 켬) · 배달·택배. 둘 다 꺼져 있으면 가게에서 받기.
pub fn delivery_of(shop: &Value) -> Vec<&'static str> {
    let pickup = shop.get("pickup").and_then(Value::as_bool) != Some(false);
    let courier = shop.get("delivery").and_then(Value::as_bool) == Some(true);
    match (pickup, courier) {
        (_, false) => vec!["store"],
        (true, true) => vec!["store", "courier"],
        (false, true) => vec!["courier"],
    }
}

// ── 무엇을 다시 올릴까(순수) ─────────────────────────────────────────────

/// `groupbuy_pub.json` — 마지막으로 올린 쪽지(품목 id → 쪽지). 비밀 없음.
pub type Sent = std::collections::BTreeMap<String, Gb>;

/// 시각을 뺀 칸이 같나.
fn same_fields(a: &Gb, b: &Gb) -> bool {
    Gb { at: 0, ..a.clone() } == Gb { at: 0, ..b.clone() }
}

/// 이번에 올릴 것 — 열린 것 중 바뀐 것·처음·오래된 것, 그리고 사라진 것의 `ended`.
/// `at` 은 언제나 지난번보다 크게(같은 `d` 는 가장 새 것이 이긴다).
pub fn plan(sent: &Sent, now_open: &[Gb], now: i64, first: bool) -> Vec<Gb> {
    let mut out = Vec::new();
    let next_at = |id: &str| sent.get(id).map(|p| now.max(p.at + 1)).unwrap_or(now);
    for g in now_open {
        let due = match sent.get(&g.item) {
            None => true,
            Some(p) => first || p.state != "open" || !same_fields(p, g) || now - p.at >= REFRESH_SECS,
        };
        if due {
            out.push(Gb { at: next_at(&g.item), ..g.clone() });
        }
    }
    for (id, p) in sent {
        if p.state == "open" && !now_open.iter().any(|g| &g.item == id) {
            out.push(Gb { state: "ended".into(), at: next_at(id), ..p.clone() });
        }
    }
    out
}

// ── 저장·게시(파일·네트워크) ───────────────────────────────────────────

fn file() -> std::path::PathBuf {
    crate::paths::app_file("groupbuy_pub.json")
}

fn load() -> Sent {
    std::fs::read_to_string(file()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn save(s: &Sent) {
    let p = file();
    if let Some(d) = p.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    let tmp = p.with_extension("json.tmp");
    if std::fs::write(&tmp, serde_json::to_vec_pretty(s).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&tmp, &p);
    }
}

fn now_unix() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// 지금 열린 공동구매(이 가게 메뉴 · 결제 장부 · 잡아 둔 재고 기준).
pub(crate) fn current(slug: &str, now: i64) -> Vec<Gb> {
    let shop = crate::shop::shop_load();
    let menu = shop.get("menu").cloned().unwrap_or(json!([]));
    let adjusted = crate::groupbuy::customer_menu(&menu, None, crate::ledger::local_ymd(now, crate::server::local_tz_offset_min()), now);
    let left = crate::stock::stock_left(adjusted, now);
    let today = crate::ledger::local_ymd(now, crate::server::local_tz_offset_min());
    let delivery = delivery_of(&shop);
    let mut open = open_items(&menu, &left, &crate::shop::currency(), &delivery, slug, today, now);
    // 가게 대화 열쇠가 있을 때만 대화로 잇는다. 없으면 예전처럼 가게 웹 화면으로 열린다.
    // 🔴 대화 주문 기록을 못 읽으면 답할 수 없다 — 그때도 대화로 잇지 않는다(손님이 기다리기만 하게 된다).
    let signed = crate::map::own_shop_id().and_then(|id| {
        let mut sk = crate::shopkey::key_on_disk()?;
        let proof = talk_proof(&sk, id.split('/').next().unwrap_or(""));
        crate::words::wipe_bytes(&mut sk);
        crate::shopkey::pubkey_on_disk().zip(proof)
    });
    if let Some((talk, proof)) = signed.filter(|_| !crate::shop_chat::unreadable()) {
        let thumbs = thumbs();
        for g in open.iter_mut() {
            let Some(it) = menu.as_array().and_then(|m| m.iter().find(|x| x["name"].as_str().map(str::trim) == Some(g.title.as_str()))) else { continue };
            let cid = it["image"].as_str().unwrap_or("");
            g.more = Some(more_of(it, &talk, thumbs[cid].as_str().unwrap_or(""), &proof));
        }
    }
    open
}

// ── 작은 사진(장터에 바로 보이는 그림) ─────────────────────────────────────
// 웹 지갑은 바깥 사진을 그리지 않는다(쫓는 길). 그래서 화면이 줄인 그림 자료를 쪽지에 같이 싣는다.

fn thumb_file() -> std::path::PathBuf {
    crate::paths::app_file("groupbuy_thumbs.json")
}
fn thumbs() -> Value {
    std::fs::read_to_string(thumb_file()).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).filter(Value::is_object).unwrap_or(json!({}))
}
fn group_cids(menu: &Value) -> Vec<String> {
    menu.as_array().into_iter().flatten().filter(|i| crate::groupbuy::spec_of(i).is_some())
        .filter_map(|i| i["image"].as_str().filter(|c| is_cid(c)).map(str::to_string)).take(MAX_ITEMS).collect()
}

/// 아직 작은 그림이 없는 공동구매 사진들.
#[tauri::command(async)]
pub fn gb_thumb_need() -> Vec<String> {
    let have = thumbs();
    group_cids(&crate::shop::shop_load()["menu"]).into_iter().filter(|c| have[c].is_null()).collect()
}

/// 줄일 원본 사진(자료 주소로). 지금 공동구매에 쓰는 내 사진만 — 화면은 이 컴퓨터 서버를 직접 읽어 그림을 줄일 수 없다(출처가 달라 막힌다).
#[tauri::command]
pub async fn gb_thumb_src(cid: String) -> Result<String, String> {
    use base64::Engine;
    const MAX: usize = 15_000_000;
    let none = || "사진을 읽지 못했어요.".to_string();
    if !group_cids(&crate::shop::shop_load()["menu"]).contains(&cid) {
        return Err(none());
    }
    let c = reqwest::Client::builder().timeout(std::time::Duration::from_secs(20)).build().map_err(|_| none())?;
    let r = c.get(format!("{}/ipfs/{cid}", crate::ports::IPFS_GW)).send().await.map_err(|_| none())?;
    let kind = r.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").split(';').next().unwrap_or("").to_string();
    if !r.status().is_success() || !matches!(kind.as_str(), "image/jpeg" | "image/png" | "image/webp" | "image/gif") || r.content_length().is_some_and(|n| n as usize > MAX) {
        return Err(none());
    }
    let b = r.bytes().await.map_err(|_| none())?;
    if b.len() > MAX {
        return Err(none());
    }
    Ok(format!("data:{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(&b)))
}

/// 화면이 줄인 그림 하나를 적는다. 지금 공동구매에 쓰는 사진만 — 안 쓰는 것은 이때 지운다.
#[tauri::command(async)]
pub fn gb_thumb_set(cid: String, data: String) -> Result<(), String> {
    let using = group_cids(&crate::shop::shop_load()["menu"]);
    if !using.contains(&cid) {
        return Ok(());
    }
    if !is_thumb(&data) {
        return Err("작은 사진을 만들지 못했어요.".into());
    }
    let mut all = thumbs();
    if let Some(m) = all.as_object_mut() {
        m.retain(|k, _| using.contains(k));
        m.insert(cid, json!(data));
    }
    crate::ai::write_private(&thumb_file(), &serde_json::to_vec(&all).unwrap_or_default())
}

/// 한 박동(`map.rs tick`) — 바뀐 것만 올리고, 올린 것을 적어 둔다. `end_all` 이면 열린 것을 모두 `ended` 로 닫는다([내리기]).
/// 실패는 다음 박동에 다시 한다(적지 않았으므로).
pub async fn sync(signer: &RvnSigner, nostr_sk: &[u8; 32], slug: &str, area: &str, end_all: bool) {
    if !fmt::is_slug(slug) || !fmt::is_area(area) {
        return;
    }
    let now = now_unix();
    let mut sent = load();
    let open = if end_all { Vec::new() } else { current(slug, now) };
    let first = !FIRST_DONE.swap(true, Ordering::SeqCst);
    for g in plan(&sent, &open, now, first) {
        let ev = match build_event(signer, nostr_sk, area, &g) {
            Ok(ev) => ev,
            Err(e) => {
                eprintln!("[groupbuy_pub] {e}");
                continue;
            }
        };
        match crate::nostrpub::nostr_publish(ev).await {
            Ok(_) => {
                if g.state == "ended" {
                    sent.remove(&g.item);
                } else {
                    sent.insert(g.item.clone(), g);
                }
                save(&sent);
            }
            Err(e) => eprintln!("[groupbuy_pub] {e}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VEC_ISSUER: &str = "RMem8GvhCRTBMi7Gr1ZaC4xfEr1RFCRBbR";
    /// 문서 §6 시험 벡터(폰 `core/market/merchants/groupbuy.test.ts` 가 만든 값).
    const VEC_ITEM: &str = "69d2a861f76bbfb7";
    const VEC_MESSAGE: &str = r#"["rv.groupbuy/1","RMem8GvhCRTBMi7Gr1ZaC4xfEr1RFCRBbR","playx-gym","69d2a861f76bbfb7","open","제주 귤 5kg","25000","KRW","2026-09-30","2026-09-25",10,40,28,"store,courier","ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG",1790000300]"#;
    const VEC_SIGNATURE: &str = "1Uznc+Hj7ahs6UW4weqWbkKgxybyf6CwbpXWCw+gO1U8ZE4clpJuuuLhPmTwu20PRKrqHysTn0pXaBIrtig8EA==";
    const VEC_ID: &str = "455dc6967ef58d01090879a5a0a9fdfc87c7e5a35f391497cab4f35aa9de14ef";

    fn vec_gb() -> Gb {
        Gb {
            slug: "playx-gym".into(),
            item: item_id("제주 귤 5kg"),
            state: "open".into(),
            title: "제주 귤 5kg".into(),
            price: "25000".into(),
            currency: "KRW".into(),
            pickup: "2026-09-30".into(),
            deadline: "2026-09-25".into(),
            min: 10,
            max: 40,
            left: 28,
            delivery: vec!["store".into(), "courier".into()],
            image: Some("ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG".into()),
            more: None,
            at: 1_790_000_300,
        }
    }

    #[test]
    fn 문서_시험_벡터와_글자_하나까지_같다() {
        assert_eq!(item_id("제주 귤 5kg"), VEC_ITEM);
        let signer = RvnSigner::new(&[0x15; 32]).unwrap();
        assert_eq!(signer.address, VEC_ISSUER);
        assert_eq!(message(&signer.address, &vec_gb()), VEC_MESSAGE);
        assert_eq!(signer.sign(VEC_MESSAGE), VEC_SIGNATURE, "안쪽 서명(RFC6979)이 폰과 같다");
        let ev = build_event(&signer, &[0x17; 32], "wydk3", &vec_gb()).unwrap();
        assert_eq!(ev["kind"], 31406);
        assert_eq!(ev["id"], VEC_ID, "content 키 순서까지 같다");
        assert_eq!(ev["tags"], json!([["d", format!("{VEC_ISSUER}/playx-gym/{VEC_ITEM}")], ["t", "ravenvault-groupbuy"], ["g", "wydk3"]]));
        assert!(crate::relay::verify(&ev), "겉봉투 서명");
        let now = now_unix();
        let fresh = build_event(&signer, &[0x17; 32], "wydk3", &Gb { at: now, ..vec_gb() }).unwrap();
        assert_eq!(crate::nostrpub::validate_publish_event(&fresh), Ok(()), "중계 검사가 31406 을 받는다");
    }

    #[test]
    fn 덧붙인_칸도_폰과_같은_서명이고_첫_서명은_그대로다() {
        let signer = RvnSigner::new(&[0x15; 32]).unwrap();
        let more = More { talk: crate::shopkey::pubkey_of(&[0x18; 32]).unwrap(), about: "제주 서귀포 귤.\n\"껍질이 얇아요\"".into(), info: vec![("origin".into(), "제주 서귀포".into()), ("ship".into(), "가격에 포함".into())], thumb: THUMB1.into(), proof: PROOF.into() };
        assert!(is_thumb(THUMB1));
        let g = Gb { more: Some(more.clone()), ..vec_gb() };
        let ev = build_event(&signer, &[0x17; 32], "wydk3", &g).unwrap();
        let c: Value = serde_json::from_str(ev["content"].as_str().unwrap()).unwrap();
        assert_eq!(c["signature"], VEC_SIGNATURE, "옛 앱이 보는 서명은 안 바뀐다");
        assert_eq!(c["moreSignature"], "dE5Mqmk4OyILg/IfqepKzMfpXRoWy0Bc0y+7tDaQb9hxukhg+eXijCLXjkDXpc0IjU1s2Z6mpvaNjbshGt6tuw==", "폰 groupbuy.test.ts 와 같은 값");
        // 메뉴 → 칸: 숨은 글자를 빼고 길이를 자른다
        let it = json!({ "desc": format!("  꿀\u{202e}이에요\r\n{}", "가".repeat(700)), "info": { "ship": " 포함\n됨 ", "origin": "", "maker": "한라", "몰라": "x" } });
        let m = more_of(&it, &"ab".repeat(32), "https://x.example.com/a.webp", "");
        assert!(m.about.starts_with("꿀이에요\n가") && js_len(&m.about) == ABOUT_MAX);
        assert_eq!(m.info, vec![("maker".to_string(), "한라".to_string()), ("ship".to_string(), "포함 됨".to_string())]);
        assert_eq!(m.thumb, "");
        assert!(!is_thumb("data:image/svg+xml;base64,AAAA") && !is_thumb("data:image/webp;base64,") && !is_thumb(&format!("data:image/webp;base64,{}", "A".repeat(THUMB_MAX))));
        // 사진을 가득 채워도 릴레이 한도(32 KB) 안이다
        let full = Gb { at: now_unix(), more: Some(More { about: "가".repeat(600), info: INFO_KEYS.iter().map(|k| (k.to_string(), "가".repeat(80))).collect(), thumb: format!("data:image/webp;base64,{}", "A".repeat(THUMB_MAX - 24)), talk: "ab".repeat(32), proof: "a".repeat(128) }), ..vec_gb() };
        assert_eq!(crate::nostrpub::validate_publish_event(&build_event(&signer, &[0x17; 32], "wydk3", &full).unwrap()), Ok(()));
    }

    const THUMB1: &str = "data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=";
    /// 폰이 만든 증명(폰 groupbuy.test.ts 의 PROOF). 서명은 만들 때마다 달라질 수 있어 확인으로 견준다.
    const PROOF: &str = "a8de614ac97b1bedba6553b871ec31d21c644d6d52759b49509f652d767d7b4fdd13f64fdcaa631cf2bc0c545c42f49cd6cd90f85017841d4873c4913f573a08";

    #[test]
    fn 대화_열쇠_증명은_폰과_같은_것에_서명한다() {
        let talk = crate::shopkey::pubkey_of(&[0x18; 32]).unwrap();
        for (sig, ok) in [(PROOF.to_string(), true), (talk_proof(&[0x18; 32], VEC_ISSUER).unwrap(), true), (talk_proof(&[0x18; 32], "Rother").unwrap(), false), (talk_proof(&[0x17; 32], VEC_ISSUER).unwrap(), false)] {
            let mut ev = crate::shopkey::sign_with(&[0x18; 32], 21406, json!([]), &format!("rv.shop-talk/1:{VEC_ISSUER}"), 0).unwrap();
            assert_eq!(ev["pubkey"], talk.as_str());
            ev["sig"] = json!(sig);
            assert_eq!(crate::relay::verify(&ev), ok);
        }
        assert_eq!(talk_proof(&[0x18; 32], VEC_ISSUER), talk_proof(&[0x18; 32], VEC_ISSUER), "늘 같아야 바뀐 것만 올린다");
    }

    #[test]
    fn 펴면_어마어마한_사진은_받지_않는다() {
        use base64::Engine;
        let rows: Vec<Value> = serde_json::from_str(include_str!("../../scripts/fixtures/thumb-vectors.json")).unwrap();
        for r in rows {
            let b = base64::engine::general_purpose::STANDARD.decode(r["data"].as_str().unwrap()).unwrap();
            let want = r["size"].as_array().map(|s| (s[0].as_u64().unwrap() as u32, s[1].as_u64().unwrap() as u32));
            assert_eq!(thumb_size(r["kind"] == "webp", &b), want, "{}", r["name"]);
            for n in 0..b.len().min(200) { let _ = thumb_size(r["kind"] == "webp", &b[..n]); }
            let uri = format!("data:image/{};base64,{}", r["kind"].as_str().unwrap(), r["data"].as_str().unwrap());
            assert_eq!(is_thumb(&uri), want.is_some_and(|(w, h)| w.max(h) <= 512), "{}", r["name"]);
        }
    }

    #[test]
    fn 틀린_칸은_거절한다() {
        let ok = vec_gb();
        assert_eq!(problem(true, &ok), None);
        let bad = |f: &dyn Fn(&mut Gb)| {
            let mut g = ok.clone();
            f(&mut g);
            problem(true, &g)
        };
        assert_eq!(bad(&|g| g.deadline = "2026-10-01".into()), Some("dates"));
        assert_eq!(bad(&|g| g.left = 41), Some("counts"));
        assert_eq!(bad(&|g| g.price = "1.123456789".into()), Some("price"));
        assert_eq!(bad(&|g| g.price = "01".into()), Some("price"));
        assert_eq!(bad(&|g| g.title = " 귤 ".into()), Some("title"));
        assert_eq!(bad(&|g| g.title = "귤\u{202e}".into()), Some("title"));
        assert_eq!(bad(&|g| g.delivery = vec!["store".into(), "store".into()]), Some("delivery"));
        assert_eq!(bad(&|g| g.image = Some("http://x.example.com/a.png".into())), Some("image"));
        assert_eq!(bad(&|g| g.state = "paused".into()), Some("state"));
        assert!(build_event(&RvnSigner::new(&[0x15; 32]).unwrap(), &[0x17; 32], "wydk3x", &ok).is_err(), "동네는 5자리만");
    }

    #[test]
    fn 메뉴에서_열린_공동구매만_뽑는다() {
        let menu = json!([
            { "name": "제주 귤 5kg", "price": 25000.0, "stock": 40, "image": "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG",
              "group": { "pickup": "2026-09-30", "deadline": "2026-09-25", "min": 10 } },
            { "name": "아메리카노", "price": 4000, "stock": 10 },
            { "name": "마감 지난 사과", "price": 1000, "stock": 5, "group": { "pickup": "2026-09-10", "deadline": "2026-09-05" } },
            { "name": "수량 없는 배", "price": 1000, "group": { "pickup": "2026-09-30", "deadline": "2026-09-25" } },
            { "name": "공짜 감", "price": 0, "stock": 5, "group": { "pickup": "2026-09-30", "deadline": "2026-09-25" } },
            { "name": "달러 꿀", "price": 12.5, "currency": "usd", "stock": 3, "group": { "pickup": "2026-09-30", "deadline": "2026-09-30" } }
        ]);
        let left = json!({ "제주 귤 5kg": 28, "달러 꿀": 9 });
        let got = open_items(&menu, &left, "KRW", &["store", "courier"], "playx-gym", 20260920, 1_790_000_300);
        assert_eq!(got.len(), 2, "{got:?}");
        assert_eq!(got[0], vec_gb(), "벡터와 같은 쪽지");
        assert_eq!((got[1].price.as_str(), got[1].currency.as_str(), got[1].left, got[1].min), ("12.5", "USD", 3, 1), "남은 수는 최대를 넘지 않는다");
        assert!(open_items(&menu, &left, "KRW", &["store"], "playx-gym", 20260926, 1).iter().all(|g| g.title == "달러 꿀"), "마감 지남");
        assert_eq!(delivery_of(&json!({})), vec!["store"]);
        assert_eq!(delivery_of(&json!({ "delivery": true })), vec!["store", "courier"]);
        assert_eq!(delivery_of(&json!({ "pickup": false, "delivery": true })), vec!["courier"]);
        assert_eq!(price_text(25000.0).as_deref(), Some("25000"));
        assert_eq!(price_text(0.1 + 0.2).as_deref(), Some("0.3"));
        assert_eq!(price_text(-1.0), None);
    }

    #[test]
    fn 바뀐_것만_다시_올리고_사라진_것은_닫는다() {
        let g = vec_gb();
        let mut sent = Sent::new();
        let p = plan(&sent, std::slice::from_ref(&g), 100, false);
        assert_eq!(p.len(), 1, "처음은 올린다");
        sent.insert(g.item.clone(), p[0].clone());
        assert!(plan(&sent, std::slice::from_ref(&g), 200, false).is_empty(), "그대로면 안 올린다");
        assert_eq!(plan(&sent, std::slice::from_ref(&g), 200, true).len(), 1, "이번 실행 첫 박동은 올린다");
        assert_eq!(plan(&sent, std::slice::from_ref(&g), 100 + REFRESH_SECS, false).len(), 1, "1시간 지나면 다시");
        let changed = Gb { left: 27, ..g.clone() };
        let p2 = plan(&sent, std::slice::from_ref(&changed), 100, false);
        assert_eq!((p2.len(), p2[0].at), (1, 101), "바뀌면 올리고, 시각은 지난번보다 크게");
        let ended = plan(&sent, &[], 300, false);
        assert_eq!((ended.len(), ended[0].state.as_str(), ended[0].left, ended[0].at), (1, "ended", 28, 300), "사라지면 마지막 칸 그대로 ended");
        let signer = RvnSigner::new(&[0x15; 32]).unwrap();
        assert!(build_event(&signer, &[0x17; 32], "wydk3", &ended[0]).is_ok());
    }
}
