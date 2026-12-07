//! 장터 「중고」 칸 — 폰·웹 지갑이 올린 중고 글(kind 30402 + `ravenvault-used` 표)을 **읽기만** 한다. (2026-12-07)
//!
//! 대표 보고: 「모바일에는 나오는데 데스크탑에는 안 보이네」 — 데스크탑에는 이 글을 읽는 길이 아예 없었다
//! (`market_listing.rs` 는 `rv-swap` 표가 붙은 맞교환 글만 읽는다).
//!
//! ## 🔴 읽기 전용
//!
//! - 서명·결제·올리기·내리기 없음. 지갑·열쇠를 만지지 않는다.
//! - 사진(`used_photo`)은 화면이 카드 첫 사진 하나만 청한다. 운영 지갑과 같은 길(공개 사이트의 사진 창구 → 공용 사진 서버)에서 받아,
//!   **받은 바이트의 sha256 이 글에 적힌 지문과 같을 때만** · 3MB 이하 · JPEG/PNG/WebP 머리 바이트일 때만 `data:` 주소로 돌려준다.
//!   웹뷰 CSP 는 넓히지 않는다(화면은 바깥에 직접 닿지 않는다). `ipfs://` 사진은 지갑도 그리지 않아 여기서도 그리지 않는다.
//! - 묻기·사기는 폰·웹 지갑에서 한다. 화면은 글의 공개 주소(`{SITE}/u/<판매자>/<글 번호>`)를 기본 브라우저로 열 뿐이다.
//!
//! ## 운영 지갑과 같은 규칙 (지갑 저장소 `core/market/used/listing.ts` `parseListingEvent` · `relay.ts` `mergeLatest`)
//!
//! ① 겉봉투 서명(BIP340)·이벤트 번호 확인 → ② (판매자, 글 번호)마다 **가장 새 글 하나**(같은 시각이면 id 작은 쪽)
//! → ③ 모양 검사(표·분류 하나·RVN 값·상태·동네 5자리·정확한 위치 거절·사진 주소 모양·올린 시각)
//! → ④ 「내림(withdrawn)」·「거래 완료(sold)」는 목록에서 뺀다. 판매 중·예약 중만 보인다.
//!
//! 🔴 ②가 ③보다 먼저다 — 가장 새 글이 「내림」이면 그 물건은 내려간 것이다. 옛 「판매 중」 글로 되살리지 않는다.
//! 모양이 틀린 글은 조용히 버린다(지어내 고쳐 보이지 않는다).

use serde_json::{json, Value};

const KIND_LISTING: i64 = 30402;
const USED_TAG: &str = "ravenvault-used";
const SITE: &str = "https://ravenvault.ex.erci.se";
const CATEGORIES: [&str; 12] = [
    "digital", "appliance", "furniture", "living", "kids", "clothing", "beauty", "sports", "hobby", "books", "tickets", "etc",
];
const TITLE_MAX: usize = 80;
const DESCRIPTION_MAX: usize = 2000;
const PHOTOS_MAX: usize = 4;
const AREA_PRECISION: usize = 5;
const BUMP_GAP_SEC: i64 = 24 * 60 * 60;
/// 한 번에 보일 글 수 상한.
const LIST_MAX: usize = 60;

/// 화면이 받는 중고 글 한 줄(공개 값만).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct UsedView {
    pub id: String,
    pub seller: String,
    pub title: String,
    /// RVN 십진 글자(뒤쪽 0 뺌). 나눔이면 "0".
    pub price_rvn: String,
    pub giveaway: bool,
    /// "open" | "reserved"
    pub status: &'static str,
    pub delivery: bool,
    pub category: String,
    pub photos: usize,
    /// 카드에 그릴 첫 사진의 지문(sha256 64자리 hex). 첫 사진이 `ipfs://` 면 없음(지갑도 그리지 않는다).
    pub photo: Option<String>,
    /// 목록 정렬 시각(초) — 끌어올린 글은 끌어올린 때, 아니면 처음 올린 때.
    pub listed_at: i64,
}

fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}
fn is_id(s: &str) -> bool {
    (8..=64).contains(&s.len()) && s.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_'))
}
fn is_geohash(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'b'..=b'h' | b'j' | b'k' | b'm' | b'n' | b'p'..=b'z'))
}
fn digits(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.bytes().all(|b| b.is_ascii_digit())
}

/// "12.5" → 사토시. 지갑 PRICE 모양: `(0|[1-9]\d{0,7})(\.\d{1,8})?` — 지수·쉼표·음수·앞 0·9자리 이상 소수 거절.
fn price_sats(s: &str) -> Option<u64> {
    let (whole, frac) = match s.split_once('.') {
        Some((w, f)) => (w, Some(f)),
        None => (s, None),
    };
    let whole_ok = whole == "0" || (digits(whole, 8) && !whole.starts_with('0'));
    if !whole_ok || frac.is_some_and(|f| !digits(f, 8)) {
        return None;
    }
    let mut f = frac.unwrap_or("").to_string();
    while f.len() < 8 {
        f.push('0');
    }
    whole.parse::<u64>().ok()?.checked_mul(100_000_000)?.checked_add(f.parse::<u64>().ok()?)
}
/// 사토시 → RVN 글자(뒤쪽 0 뺌 — "1.5" · "0.00001" · "2000000").
fn sats_text(sats: u64) -> String {
    let (w, f) = (sats / 100_000_000, sats % 100_000_000);
    if f == 0 {
        return w.to_string();
    }
    format!("{w}.{}", format!("{f:08}").trim_end_matches('0'))
}

// ── 정확한 위치로 보이는 글(지갑 containsExactCoordinates 와 같은 다섯 가지) ──────────────

fn run(c: &[char], mut i: usize, ok: impl Fn(char) -> bool) -> usize {
    while i < c.len() && ok(c[i]) {
        i += 1;
    }
    i
}
/// JS `\s` 에 가까운 빈칸(유니코드 빈칸 + BOM).
fn ws(ch: char) -> bool {
    ch.is_whitespace() || ch == '\u{feff}'
}
/// `\d{1,3}\.\d{4,}` 가 i 에서 시작하면 그 끝.
fn decimal_at(c: &[char], i: usize) -> Option<usize> {
    let d = run(c, i, |x| x.is_ascii_digit());
    if d == i || d - i > 3 || c.get(d) != Some(&'.') {
        return None;
    }
    let f = run(c, d + 1, |x| x.is_ascii_digit());
    (f - (d + 1) >= 4).then_some(f)
}
/// 소수 4자리 이상 숫자 둘이 쉼표·빗금·빈칸으로 이어져 있나(위경도 쌍).
fn has_coord_pair(c: &[char]) -> bool {
    for i in 0..c.len() {
        if c[i] != '.' || i == 0 || !c[i - 1].is_ascii_digit() {
            continue;
        }
        // 첫 숫자: 점 앞에 숫자가 하나 이상(1~3자리 꼬리면 된다) · 점 뒤 4자리 이상.
        let end = run(c, i + 1, |x| x.is_ascii_digit());
        if end - (i + 1) < 4 {
            continue;
        }
        // 소수 자리는 4개 이상이면 어디서 끊어도 된다 — 끊는 자리마다 뒤를 본다.
        for cut in (i + 5)..=end {
            let a = run(c, cut, ws);
            let b = if a < c.len() && (c[a] == ',' || c[a] == '/') { a + 1 } else { a };
            if b == cut {
                continue; // 구분 글자가 하나도 없다
            }
            let mut j = run(c, b, ws);
            // 구분이 빈칸뿐일 때는 빈칸 하나가 구분 글자 몫이다 — 어디서 시작해도 같으니 끝까지 넘긴다.
            if c.get(j) == Some(&'-') {
                j += 1;
            }
            if decimal_at(c, j).is_some() {
                return true;
            }
        }
    }
    false
}
/// `\d{1,3}\s*°\s*\d{1,2}\s*['′]` — 도·분 표기.
fn has_degree_minute(c: &[char]) -> bool {
    for i in 0..c.len() {
        if c[i] != '°' {
            continue;
        }
        let mut b = i;
        while b > 0 && ws(c[b - 1]) {
            b -= 1;
        }
        if b == 0 || !c[b - 1].is_ascii_digit() {
            continue;
        }
        let s = run(c, i + 1, ws);
        let d = run(c, s, |x| x.is_ascii_digit());
        if d == s {
            continue;
        }
        // 분은 1~2자리 — 한 자리만 써도, 두 자리를 써도 그 뒤에 빈칸·따옴표가 오면 맞는다.
        for take in 1..=(d - s).min(2) {
            let q = run(c, s + take, ws);
            if matches!(c.get(q), Some('\'') | Some('′')) {
                return true;
            }
        }
    }
    false
}
fn word(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}
/// `\bgeo:\s*-?\d` · `\bgeohash\s*[:=]?\s*[0-9b-hjkmnp-z]{6,}\b` (대소문자 안 가림).
fn has_geo_mark(lower: &[char]) -> bool {
    let starts = |i: usize, w: &str| w.chars().enumerate().all(|(k, ch)| lower.get(i + k) == Some(&ch));
    for i in 0..lower.len() {
        if i > 0 && word(lower[i - 1]) {
            continue;
        }
        if starts(i, "geo:") {
            let mut j = run(lower, i + 4, ws);
            if lower.get(j) == Some(&'-') {
                j += 1;
            }
            if lower.get(j).is_some_and(|x| x.is_ascii_digit()) {
                return true;
            }
        }
        if starts(i, "geohash") {
            let mut j = run(lower, i + 7, ws);
            if matches!(lower.get(j), Some(':') | Some('=')) {
                j += 1;
            }
            j = run(lower, j, ws);
            let e = run(lower, j, |x| x.is_ascii() && is_geohash(&x.to_string()));
            if e - j >= 6 && !lower.get(e).is_some_and(|x| word(*x)) {
                return true;
            }
        }
    }
    false
}
/// 지도 앱 링크.
fn has_map_link(lower: &str) -> bool {
    const HOSTS: [&str; 9] = [
        "maps.google", "goo.gl/maps", "maps.app.goo.gl", "maps.apple", "map.naver", "naver.me", "map.kakao", "kko.to", "place.map.kakao",
    ];
    if HOSTS.iter().any(|h| lower.contains(h)) {
        return true;
    }
    // google.<영문·점>/maps
    let mut from = 0;
    while let Some(p) = lower[from..].find("google.") {
        let rest = &lower[from + p + 7..];
        let n = rest.bytes().take_while(|b| b.is_ascii_lowercase() || *b == b'.').count();
        if n > 0 && rest[n..].starts_with("/maps") {
            return true;
        }
        from += p + 7;
    }
    false
}
/// 정확한 위치로 보이는 글 — 소수 4자리 이상 위경도 쌍, 도·분 표기, geo: 주소, 지도 앱 링크, 6자리 이상 geohash 표기.
pub(crate) fn contains_exact_coordinates(text: &str) -> bool {
    let c: Vec<char> = text.chars().collect();
    let lower_text = text.to_ascii_lowercase();
    let lower: Vec<char> = lower_text.chars().collect();
    has_coord_pair(&c) || has_degree_minute(&c) || has_geo_mark(&lower) || has_map_link(&lower_text)
}

// ── 글 읽기 ─────────────────────────────────────────────────────────────

/// 태그를 `[이름, 값…]` 글자 줄로. 모양이 지갑 한도(64줄 · 줄마다 1~8칸 · 칸마다 1024자)를 넘으면 None.
fn tag_rows(ev: &Value) -> Option<Vec<Vec<&str>>> {
    let tags = ev.get("tags")?.as_array()?;
    if tags.len() > 64 {
        return None;
    }
    let mut out = Vec::with_capacity(tags.len());
    for t in tags {
        let row = t.as_array()?;
        if row.is_empty() || row.len() > 8 {
            return None;
        }
        let mut cells = Vec::with_capacity(row.len());
        for x in row {
            let s = x.as_str()?;
            if s.encode_utf16().count() > 1024 {
                return None;
            }
            cells.push(s);
        }
        out.push(cells);
    }
    Some(out)
}

/// 서명이 확인된 kind 30402 이벤트 → 중고 글. 모양이 하나라도 틀리면 None(조용히 버린다).
/// 🔴 서명 확인(`relay::verify`)은 부르는 쪽(`select_used`)이 먼저 한다.
pub(crate) fn parse_used(ev: &Value, now: i64) -> Option<(UsedView, &'static str)> {
    if ev.get("kind").and_then(Value::as_i64) != Some(KIND_LISTING) {
        return None;
    }
    let seller = ev.get("pubkey")?.as_str()?;
    let created_at = ev.get("created_at")?.as_i64()?;
    let content = ev.get("content")?.as_str()?;
    if !is_hex64(seller) || created_at < 0 || content.encode_utf16().count() > 16_384 {
        return None;
    }
    let rows = tag_rows(ev)?;
    let all = |name: &str| rows.iter().filter(|r| r[0] == name).collect::<Vec<_>>();
    // 하나만 있어야 하는 태그(값 칸이 꼭 있다).
    let one = |name: &str| -> Option<&Vec<&str>> {
        let r = all(name);
        (r.len() == 1 && r[0].len() >= 2).then(|| r[0])
    };

    let ts: Vec<&str> = all("t").iter().filter_map(|r| r.get(1).copied()).collect();
    if !ts.contains(&USED_TAG) {
        return None;
    }
    let cats: Vec<&str> = ts.iter().copied().filter(|t| CATEGORIES.contains(t)).collect();
    if cats.len() != 1 {
        return None;
    }
    let price = one("price")?;
    if price.get(2) != Some(&"RVN") {
        return None;
    }
    let status = match one("status")?[1] {
        "active" => "open",
        "reserved" => "reserved",
        "sold" => "sold",
        "withdrawn" => "withdrawn",
        _ => return None,
    };
    // 동네: 5자리 하나 · 더 긴 것(정확한 위치) 거절 · 짧은 것은 그 5자리의 앞머리.
    let geos: Vec<&str> = all("g").iter().map(|r| r.get(1).copied().unwrap_or("")).collect();
    if geos.iter().any(|g| g.chars().count() > AREA_PRECISION) {
        return None;
    }
    let areas: Vec<&str> = geos.iter().copied().filter(|g| g.len() == AREA_PRECISION).collect();
    if areas.len() != 1 || !is_geohash(areas[0]) || geos.iter().any(|g| !areas[0].starts_with(g)) {
        return None;
    }
    if !all("location").is_empty() {
        return None;
    }
    // 사진: 주소 모양만 본다(받지 않는다) · 4장까지 · 같은 사진은 한 번.
    let mut photos: Vec<&str> = Vec::new();
    for r in all("image") {
        let v = r.get(1).copied().unwrap_or("");
        let p = if let Some(h) = v.strip_prefix("sha256:") {
            is_hex64(h).then_some(h)?
        } else {
            let cid = v.strip_prefix("ipfs://")?;
            let v0 = cid.len() == 46 && cid.starts_with("Qm") && cid.bytes().all(|b| b.is_ascii_alphanumeric() && !matches!(b, b'0' | b'O' | b'I' | b'l'));
            let v1 = (51..=101).contains(&cid.len()) && cid.starts_with('b') && cid.bytes().all(|b| matches!(b, b'a'..=b'z' | b'2'..=b'7'));
            (v0 || v1).then_some(cid)?
        };
        if photos.contains(&p) {
            return None;
        }
        photos.push(p);
    }
    if photos.len() > PHOTOS_MAX {
        return None;
    }
    let published = one("published_at")?[1];
    if !digits(published, 11) {
        return None;
    }
    let published: i64 = published.parse().ok()?;
    if !(1_600_000_000..=99_999_999_999).contains(&published) || created_at < published {
        return None;
    }
    let id = one("d")?[1];
    if !is_id(id) {
        return None;
    }
    // 제목: 제어 문자 없음 · 다듬어 1자 이상 · 80자 이하 · 정확한 위치 없음.
    let title = one("title")?[1];
    if title.chars().any(|ch| ch <= '\u{1f}' || ch == '\u{7f}')
        || title.trim().is_empty()
        || title.chars().count() > TITLE_MAX
        || contains_exact_coordinates(title)
    {
        return None;
    }
    // 설명: 줄바꿈·탭 말고 제어 문자 없음 · 2000자 이하 · 정확한 위치 없음.
    if content.chars().any(|ch| matches!(ch, '\u{0}'..='\u{8}' | '\u{b}'..='\u{1f}' | '\u{7f}'))
        || content.chars().count() > DESCRIPTION_MAX
        || contains_exact_coordinates(content)
    {
        return None;
    }
    // 값: 나눔은 꼭 "0", 나머지는 0보다 큰 RVN.
    let giveaway = rows.iter().any(|r| r[0] == "giveaway" && r.get(1) == Some(&"1"));
    let price_rvn = if giveaway {
        if price[1] != "0" {
            return None;
        }
        "0".to_string()
    } else {
        let sats = price_sats(price[1])?;
        if sats == 0 || sats > 9_007_199_254_740_991 {
            return None;
        }
        sats_text(sats)
    };
    let delivery = rows.iter().any(|r| r[0] == "delivery" && r.get(1) == Some(&"1"));

    // 목록 정렬 시각(지갑 listedAt): 판매 중인 글의, 규칙을 지킨 끌어올림만 센다.
    let mut listed_at = published;
    let bumps = all("bumped_at");
    if status == "open" && bumps.len() == 1 {
        let num = |v: Option<&&str>| v.filter(|s| digits(s, 16)).and_then(|s| s.parse::<i64>().ok());
        if let (Some(at), Some(prev)) = (num(bumps[0].get(1)), num(bumps[0].get(2))) {
            let shape = at <= created_at && at >= published && prev >= published && at <= 99_999_999_999 && at > prev;
            if shape && at - prev >= BUMP_GAP_SEC && at <= now + 600 {
                listed_at = at;
            }
        }
    }
    Some((
        UsedView {
            id: id.to_string(),
            seller: seller.to_string(),
            title: title.trim().to_string(),
            price_rvn,
            giveaway,
            status: if status == "reserved" { "reserved" } else { "open" },
            delivery,
            category: cats[0].to_string(),
            photos: photos.len(),
            photo: photos.first().filter(|p| is_hex64(p)).map(|p| p.to_string()),
            listed_at,
        },
        status,
    ))
}

/// (판매자, 글 번호)마다 가장 새 글 하나. 같은 시각이면 id 가 작은 쪽(NIP-01 교체 규칙 — 지갑 mergeLatest).
fn newest_per_d(events: Vec<Value>) -> Vec<Value> {
    let mut best: std::collections::HashMap<(String, String), Value> = std::collections::HashMap::new();
    for e in events {
        let pk = e.get("pubkey").and_then(Value::as_str).unwrap_or("").to_string();
        let d = e
            .get("tags")
            .and_then(Value::as_array)
            .and_then(|t| t.iter().filter_map(Value::as_array).find(|r| r.first().and_then(Value::as_str) == Some("d")))
            .and_then(|r| r.get(1))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let at = e.get("created_at").and_then(Value::as_i64).unwrap_or(0);
        let id = e.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let replace = match best.get(&(pk.clone(), d.clone())) {
            None => true,
            Some(o) => {
                let oat = o.get("created_at").and_then(Value::as_i64).unwrap_or(0);
                at > oat || (at == oat && id.as_str() < o.get("id").and_then(Value::as_str).unwrap_or(""))
            }
        };
        if replace {
            best.insert((pk, d), e);
        }
    }
    best.into_values().collect()
}

/// 릴레이가 준 글 묶음 → 장터에 보일 중고 글. 서명 확인 → 가장 새 글 → 모양 검사 → 내림·거래 완료 제외 → 최신순.
pub(crate) fn select_used(events: Vec<Value>, now: i64, limit: usize) -> Vec<UsedView> {
    let verified: Vec<Value> = events
        .into_iter()
        .filter(|e| e.get("kind").and_then(Value::as_i64) == Some(KIND_LISTING))
        .filter(crate::relay::verify)
        .collect();
    let mut out: Vec<UsedView> = newest_per_d(verified)
        .iter()
        .filter_map(|e| parse_used(e, now))
        .filter(|(_, status)| matches!(*status, "open" | "reserved"))
        .map(|(v, _)| v)
        .collect();
    out.sort_by(|a, b| b.listed_at.cmp(&a.listed_at).then_with(|| a.id.cmp(&b.id)));
    out.truncate(limit);
    out
}

pub(crate) fn view_json(v: &UsedView) -> Value {
    json!({
        "id": v.id, "seller": v.seller, "title": v.title, "priceRvn": v.price_rvn, "giveaway": v.giveaway,
        "status": v.status, "delivery": v.delivery, "category": v.category, "photos": v.photos, "photo": v.photo, "listedAt": v.listed_at,
        // 폰·웹 지갑의 공개 글 주소(release-site `/u/<판매자>/<글 번호>`). 화면은 이 주소만 기본 브라우저로 연다.
        "url": format!("{SITE}/u/{}/{}", v.seller, v.id),
    })
}

/// 장터 「중고」 칸 — 판매 중·예약 중인 중고 글(최신순, 60개까지). 읽기 전용: 릴레이에 묻기만 한다.
#[tauri::command]
pub async fn used_browse(limit: Option<u32>) -> Result<Value, String> {
    let limit = limit.unwrap_or(LIST_MAX as u32).clamp(1, LIST_MAX as u32) as usize;
    let events = crate::nostrpub::nostr_query_tag(vec![KIND_LISTING], "t".into(), vec![USED_TAG.into()], 200).await?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    Ok(json!(select_used(events, now, limit).iter().map(view_json).collect::<Vec<_>>()))
}

// ── 사진(카드 첫 장) ────────────────────────────────────────────────────────

/// 운영 지갑의 공용 사진 서버(지갑 `core/talk/photo.ts` BLOSSOM_SERVER) — 사진 주소는 `<서버>/<지문>.jpg`.
const BLOSSOM_SERVER: &str = "https://blossom.nostr.build";
/// 공개 사이트의 사진 창구(웹 지갑이 쓰는 길 — 저장하지 않고 넘긴다 · release-site/api/blob.mjs). 먼저 여기에 묻는다.
const PHOTO_GATE: &str = "https://ravenvault.ex.erci.se/api/blob";
/// 사진 한 장 상한. 넘으면 받다가 끊는다.
pub(crate) const PHOTO_MAX: usize = 3 * 1024 * 1024;
/// 받아 둔 사진 수(메모리만 · 앱을 끄면 사라진다).
const PHOTO_KEEP: usize = 24;

/// 받은 바이트가 그 지문의 사진인가 → MIME. 지문(sha256)이 다르거나 · 너무 크거나 · 사진 머리 바이트가 아니면 거절.
pub(crate) fn check_photo(hash: &str, bytes: &[u8]) -> Result<&'static str, String> {
    use sha2::{Digest, Sha256};
    if !is_hex64(hash) {
        return Err("사진 지문이 맞지 않아요.".into());
    }
    if bytes.is_empty() || bytes.len() > PHOTO_MAX {
        return Err("사진이 너무 커요.".into());
    }
    if hex::encode(Sha256::digest(bytes)) != hash {
        return Err("받은 사진이 글에 적힌 것과 달라요.".into());
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Ok("image/jpeg")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        Ok("image/png")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Ok("image/webp")
    } else {
        Err("사진 파일이 아니에요.".into())
    }
}

/// 한 주소에서 상한까지만 받는다(넘으면 끊고 None). 성공 답(2xx)만.
async fn get_photo_bytes(client: &reqwest::Client, url: reqwest::Url) -> Option<Vec<u8>> {
    let mut r = client.get(url).send().await.ok()?;
    if !r.status().is_success() || r.content_length().is_some_and(|n| n as usize > PHOTO_MAX) {
        return None;
    }
    let mut body: Vec<u8> = Vec::new();
    while let Some(c) = r.chunk().await.ok()? {
        if body.len() + c.len() > PHOTO_MAX {
            return None;
        }
        body.extend_from_slice(&c);
    }
    Some(body)
}

fn photo_cache() -> &'static std::sync::Mutex<Vec<(String, String)>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Vec<(String, String)>>> = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// 장터 「중고」 카드의 사진 한 장 → `{ dataUrl }`. 지문이 맞는 사진 바이트만 돌려준다(못 받으면 오류 — 화면은 사진 없는 카드로 둔다).
#[tauri::command]
pub async fn used_photo(hash: String) -> Result<Value, String> {
    use base64::Engine as _;
    if !is_hex64(&hash) {
        return Err("사진 지문이 맞지 않아요.".into());
    }
    if let Some(hit) = photo_cache().lock().ok().and_then(|c| c.iter().find(|(h, _)| *h == hash).map(|(_, d)| d.clone())) {
        return Ok(json!({ "dataUrl": hit }));
    }
    let direct = format!("{BLOSSOM_SERVER}/{hash}.jpg");
    let mut gate = reqwest::Url::parse(PHOTO_GATE).map_err(|_| "사진 주소 오류")?;
    gate.query_pairs_mut().append_pair("u", &direct);
    // 창구는 다시 보내기 없이 · 사진 서버는 세 번까지(창구가 하는 것과 같다). 어느 길로 받든 지문을 다시 잰다.
    let build = |hops: usize| {
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(12))
            .redirect(if hops == 0 { reqwest::redirect::Policy::none() } else { reqwest::redirect::Policy::limited(hops) })
            .https_only(true)
            .build()
            .map_err(|_| "사진을 받을 준비를 하지 못했어요.".to_string())
    };
    let mut why = "사진을 받지 못했어요.".to_string();
    for (client, url) in [(build(0)?, gate), (build(3)?, reqwest::Url::parse(&direct).map_err(|_| "사진 주소 오류")?)] {
        let Some(bytes) = get_photo_bytes(&client, url).await else { continue };
        match check_photo(&hash, &bytes) {
            Ok(mime) => {
                let data = format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes));
                if let Ok(mut c) = photo_cache().lock() {
                    if c.len() >= PHOTO_KEEP {
                        c.remove(0);
                    }
                    c.push((hash.clone(), data.clone()));
                }
                return Ok(json!({ "dataUrl": data }));
            }
            Err(e) => why = e,
        }
    }
    Err(why)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PUBLISHED: i64 = 1_796_000_000;

    fn tags(over: &[(&str, Option<Value>)]) -> Value {
        let mut base = vec![
            json!(["d", "c2637e897844aee4"]),
            json!(["title", "자전거 팝니다"]),
            json!(["price", "12.50", "RVN"]),
            json!(["status", "active"]),
            json!(["published_at", PUBLISHED.to_string()]),
            json!(["t", "ravenvault-used"]),
            json!(["t", "sports"]),
            json!(["g", "wyd"]),
            json!(["g", "wydm"]),
            json!(["g", "wydm9"]),
        ];
        for (name, row) in over {
            base.retain(|r| r[0].as_str() != Some(name));
            if let Some(r) = row {
                match r.as_array().filter(|a| a.first().is_some_and(Value::is_array)) {
                    Some(many) => base.extend(many.iter().cloned()),
                    None => base.push(r.clone()),
                }
            }
        }
        Value::Array(base)
    }
    /// 던져 버리는 키로 서명한 글(서명 시각 = 지금).
    fn signed(tags: Value, content: &str, key: u8) -> Value {
        crate::nostrpub::synthetic_signed_event(30402, tags, content, key)
    }
    fn now() -> i64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
    }
    fn titles(events: Vec<Value>) -> Vec<String> {
        select_used(events, now(), 60).into_iter().map(|v| v.title).collect()
    }

    #[test]
    fn 판매_중인_글을_읽는다() {
        let e = signed(tags(&[]), "거의 새것", 1);
        let got = select_used(vec![e.clone()], now(), 60);
        assert_eq!(got.len(), 1);
        let v = &got[0];
        assert_eq!((v.title.as_str(), v.price_rvn.as_str(), v.status, v.giveaway, v.delivery), ("자전거 팝니다", "12.5", "open", false, false));
        assert_eq!((v.category.as_str(), v.photos, v.listed_at), ("sports", 0, PUBLISHED));
        let j = view_json(v);
        assert_eq!(j["url"], format!("https://ravenvault.ex.erci.se/u/{}/c2637e897844aee4", e["pubkey"].as_str().unwrap()));
        assert_eq!(j["priceRvn"], "12.5");
    }

    #[test]
    fn 나눔_예약_택배_사진_수() {
        let e = signed(
            tags(&[
                ("price", Some(json!(["price", "0", "RVN"]))),
                ("status", Some(json!(["status", "reserved"]))),
                ("giveaway", Some(json!(["giveaway", "1"]))),
                ("delivery", Some(json!(["delivery", "1"]))),
                ("image", Some(json!([["image", format!("sha256:{}", "a".repeat(64))], ["image", format!("ipfs://Qm{}", "W".repeat(44))]]))),
            ]),
            "",
            2,
        );
        let got = select_used(vec![e], now(), 60);
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].price_rvn.as_str(), got[0].giveaway, got[0].status, got[0].delivery, got[0].photos), ("0", true, "reserved", true, 2));
        assert_eq!(got[0].photo.as_deref(), Some("a".repeat(64).as_str()), "카드에는 첫 사진의 지문");
        assert_eq!(view_json(&got[0])["photo"], "a".repeat(64));
        // 첫 사진이 ipfs:// 면 그리지 않는다(지갑과 같다) — 장수는 그대로 센다.
        let ipfs_first = signed(
            tags(&[("image", Some(json!([["image", format!("ipfs://Qm{}", "W".repeat(44))], ["image", format!("sha256:{}", "a".repeat(64))]])))]),
            "",
            2,
        );
        let got = select_used(vec![ipfs_first], now(), 60);
        assert_eq!((got[0].photo.clone(), got[0].photos), (None, 2));
        assert!(view_json(&got[0])["photo"].is_null());
    }

    fn sha(b: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        hex::encode(Sha256::digest(b))
    }
    #[test]
    fn 사진은_지문이_같을_때만_받는다() {
        let jpeg = [&[0xff, 0xd8, 0xff, 0xe0][..], b"synthetic jpeg body"].concat();
        assert_eq!(check_photo(&sha(&jpeg), &jpeg), Ok("image/jpeg"));
        let png = [&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a][..], b"x"].concat();
        assert_eq!(check_photo(&sha(&png), &png), Ok("image/png"));
        let webp = [&b"RIFF"[..], &[1, 0, 0, 0], b"WEBPVP8 "].concat();
        assert_eq!(check_photo(&sha(&webp), &webp), Ok("image/webp"));
        // 지문이 다르면 거절 — 한 바이트만 달라도.
        let mut other = jpeg.clone();
        *other.last_mut().unwrap() ^= 1;
        assert!(check_photo(&sha(&jpeg), &other).is_err(), "바꿔치기한 사진을 받았다");
        assert!(check_photo(&"0".repeat(64), &jpeg).is_err());
        // 지문 모양이 틀리면 거절(대문자·길이).
        assert!(check_photo(&sha(&jpeg).to_uppercase(), &jpeg).is_err());
        assert!(check_photo("abc", &jpeg).is_err());
    }
    #[test]
    fn 사진_크기와_종류() {
        // 상한을 1바이트 넘으면 지문이 맞아도 거절, 딱 상한이면 통과.
        let mut big = vec![0u8; PHOTO_MAX + 1];
        big[..3].copy_from_slice(&[0xff, 0xd8, 0xff]);
        assert!(check_photo(&sha(&big), &big).is_err(), "너무 큰 사진을 받았다");
        assert_eq!(check_photo(&sha(&big[..PHOTO_MAX]), &big[..PHOTO_MAX]), Ok("image/jpeg"));
        assert!(check_photo(&sha(b""), b"").is_err());
        // 지문이 맞아도 사진 머리 바이트가 아니면 거절(HTML·SVG·GIF·아무 바이트).
        for body in [&b"<!doctype html><script>alert(1)</script>"[..], b"<svg xmlns='http://www.w3.org/2000/svg'/>", b"GIF89a....", b"RIFF\x01\x00\x00\x00WAVEfmt ", b"\x00\x01\x02"] {
            assert!(check_photo(&sha(body), body).is_err(), "{body:?}");
        }
    }
    #[test]
    fn 사진은_정해진_두_곳에서만_받는다() {
        let src = include_str!("used_listing.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        let hosts: Vec<&str> = body.match_indices("https://").map(|(i, _)| body[i..].split('"').next().unwrap()).collect();
        for h in &hosts {
            assert!(h.starts_with("https://ravenvault.ex.erci.se") || h.starts_with("https://blossom.nostr.build"), "모르는 주소 {h}");
        }
        let f = &body[body.find("pub async fn used_photo").unwrap()..];
        assert!(f.find("check_photo(&hash, &bytes)").unwrap() < f.find("dataUrl\": data").unwrap(), "지문 확인 뒤에만 돌려준다");
        assert!(f.contains("https_only(true)"));
    }

    #[test]
    fn 내린_글과_거래_완료_글은_안_보인다() {
        for st in ["withdrawn", "sold"] {
            let e = signed(tags(&[("status", Some(json!(["status", st])))]), "", 3);
            assert!(titles(vec![e]).is_empty(), "{st} 글이 보인다");
        }
    }

    #[test]
    fn 가장_새_글이_내림이면_옛_판매_중_글로_되살리지_않는다() {
        let mut old = signed(tags(&[]), "", 4);
        let newer = signed(tags(&[("status", Some(json!(["status", "withdrawn"])))]), "", 4);
        // 옛 글은 한 시간 전에 서명한 것으로 다시 만든다(서명은 내용에 묶여 있어 그대로 못 바꾼다).
        old = resign(&old, now() - 3600, 4);
        assert_eq!(titles(vec![old.clone()]), vec!["자전거 팝니다"], "옛 글만 있으면 보인다");
        assert!(titles(vec![old.clone(), newer.clone()]).is_empty());
        assert!(titles(vec![newer, old]).is_empty(), "순서와 상관없다");
    }
    /// 같은 내용을 다른 시각으로 다시 서명한다(시험 전용 · 던져 버리는 키).
    fn resign(e: &Value, at: i64, key: u8) -> Value {
        use sha2::{Digest, Sha256};
        let secp = secp256k1::Secp256k1::new();
        let kp = secp256k1::Keypair::from_seckey_slice(&secp, &[key; 32]).unwrap();
        let pk = kp.x_only_public_key().0.to_string();
        let hash: [u8; 32] = Sha256::digest(serde_json::to_vec(&json!([0, pk, at, 30402, e["tags"], e["content"]])).unwrap()).into();
        json!({ "id": hex::encode(hash), "pubkey": pk, "sig": secp.sign_schnorr_no_aux_rand(&hash, &kp).to_string(), "kind": 30402, "created_at": at, "tags": e["tags"], "content": e["content"] })
    }

    #[test]
    fn 다른_판매자의_같은_글_번호는_따로_센다() {
        let a = signed(tags(&[]), "", 5);
        let b = signed(tags(&[("title", Some(json!(["title", "의자"])))]), "", 6);
        let mut got = titles(vec![a, b]);
        got.sort();
        assert_eq!(got, vec!["의자", "자전거 팝니다"]);
    }

    #[test]
    fn 서명이_틀린_글은_버린다() {
        let mut e = signed(tags(&[]), "", 7);
        e["content"] = json!("바꿔치기");
        assert!(titles(vec![e]).is_empty());
        let mut e = signed(tags(&[]), "", 7);
        e["tags"][1][1] = json!("남이 고친 제목");
        assert!(titles(vec![e]).is_empty());
    }

    #[test]
    fn 모양이_틀린_글은_버린다() {
        let bad: Vec<(&str, Vec<(&str, Option<Value>)>)> = vec![
            ("표 없음", vec![("t", Some(json!(["t", "sports"])))]),
            ("분류 없음", vec![("t", Some(json!(["t", "ravenvault-used"])))]),
            ("분류 둘", vec![("t", Some(json!([["t", "ravenvault-used"], ["t", "sports"], ["t", "books"]])))]),
            ("RVN 아님", vec![("price", Some(json!(["price", "25", "USD"])))]),
            ("값 0", vec![("price", Some(json!(["price", "0", "RVN"])))]),
            ("값 모양", vec![("price", Some(json!(["price", "1e3", "RVN"])))]),
            ("앞 0", vec![("price", Some(json!(["price", "012", "RVN"])))]),
            ("소수 9자리", vec![("price", Some(json!(["price", "1.123456789", "RVN"])))]),
            ("모르는 상태", vec![("status", Some(json!(["status", "paused"])))]),
            ("상태 없음", vec![("status", None)]),
            ("제목 없음", vec![("title", None)]),
            ("빈 제목", vec![("title", Some(json!(["title", "   "])))]),
            ("긴 제목", vec![("title", Some(json!(["title", "가".repeat(81)])))]),
            ("제목에 줄바꿈", vec![("title", Some(json!(["title", "한\n줄"])))]),
            ("제목에 좌표", vec![("title", Some(json!(["title", "37.39421, 126.95683 앞"])))]),
            ("글 번호 모양", vec![("d", Some(json!(["d", "ABC"])))]),
            ("동네 6자리", vec![("g", Some(json!([["g", "wydm9"], ["g", "wydm9q"]])))]),
            ("동네 없음", vec![("g", None)]),
            ("동네 둘", vec![("g", Some(json!([["g", "wydm9"], ["g", "wydm8"]])))]),
            ("앞머리 아님", vec![("g", Some(json!([["g", "abc"], ["g", "wydm9"]])))]),
            ("정확한 위치 태그", vec![("location", Some(json!(["location", "어느 아파트 101동"])))]),
            ("사진 주소 모양", vec![("image", Some(json!(["image", "https://example.com/a.jpg"])))]),
            ("같은 사진 둘", vec![("image", Some(json!([["image", format!("sha256:{}", "a".repeat(64))], ["image", format!("sha256:{}", "a".repeat(64))]])))]),
            ("올린 때 모양", vec![("published_at", Some(json!(["published_at", "어제"])))]),
            ("올린 때가 서명보다 뒤", vec![("published_at", Some(json!(["published_at", "99999999999"])))]),
            ("나눔인데 값 있음", vec![("giveaway", Some(json!(["giveaway", "1"])))]),
        ];
        for (why, over) in bad {
            let e = signed(tags(&over), "", 8);
            assert!(titles(vec![e]).is_empty(), "{why}: 받아들였다");
        }
        // 설명에 지도 링크·제어 문자.
        for content in ["여기서 봐요 https://map.naver.com/p/123", "벨\u{7}"] {
            assert!(titles(vec![signed(tags(&[]), content, 8)]).is_empty(), "설명 {content:?}");
        }
        // 맞교환 글(rv-swap)·다른 종류는 중고가 아니다.
        let swap = signed(json!([["d", "rvswap:x:1"], ["t", "rv-swap"], ["title", "x"]]), "", 8);
        assert!(titles(vec![swap]).is_empty());
        let other = crate::nostrpub::synthetic_signed_event(1, tags(&[]), "", 8);
        assert!(titles(vec![other]).is_empty());
    }

    #[test]
    fn 정확한_위치_글자() {
        for s in [
            "37.39421, 126.95683", "위치 37.3942/126.9568", "37.3942 126.9568", "-33.8688,151.2093", "37°23'", "37 ° 23 ′", "geo:37.39", "GEO: -1",
            "https://maps.google.com/?q=1", "www.google.co.kr/maps/place", "goo.gl/maps/x", "maps.app.goo.gl/abc", "maps.apple.com", "map.naver.com",
            "naver.me/xyz", "map.kakao.com", "kko.to/abc", "place.map.kakao.com/1", "geohash: wydm9q", "Geohash=wydm9qxyz",
        ] {
            assert!(contains_exact_coordinates(s), "{s:?} 를 놓쳤다");
        }
        for s in [
            "자전거 팝니다", "12.5 RVN", "1.5, 2.5", "무게 3.2kg / 길이 1.75m", "버전 1.2345", "37.39 126.95", "geology 책", "geohash 가 뭔지 설명", "google.com 검색",
            "二手苹果手机", "가격 2000000.1234 RVN",
        ] {
            assert!(!contains_exact_coordinates(s), "{s:?} 를 잘못 막았다");
        }
    }

    #[test]
    fn 값_글자() {
        assert_eq!(price_sats("12.5"), Some(1_250_000_000));
        assert_eq!(price_sats("0.00001"), Some(1000));
        assert_eq!(price_sats("2000000"), Some(200_000_000_000_000));
        for bad in ["", "1.", ".5", "-1", "1,000", "1e3", "01", "123456789", "1.123456789", " 1"] {
            assert_eq!(price_sats(bad), None, "{bad:?}");
        }
        assert_eq!(sats_text(1_250_000_000), "12.5");
        assert_eq!(sats_text(1000), "0.00001");
        assert_eq!(sats_text(200_000_000_000_000), "2000000");
    }

    #[test]
    fn 끌어올린_글은_끌어올린_때로_줄_선다() {
        let n = now();
        let bumped = signed(tags(&[("bumped_at", Some(json!(["bumped_at", (n - 60).to_string(), PUBLISHED.to_string()])))]), "", 9);
        assert_eq!(select_used(vec![bumped], n, 60)[0].listed_at, n - 60);
        // 24시간이 안 된 끌어올림 · 미래 끌어올림 · 예약 중인 글의 끌어올림은 세지 않는다.
        let short = signed(tags(&[("bumped_at", Some(json!(["bumped_at", (n - 60).to_string(), (n - 3600).to_string()])))]), "", 9);
        assert_eq!(select_used(vec![short], n, 60)[0].listed_at, PUBLISHED);
        let reserved = signed(
            tags(&[("status", Some(json!(["status", "reserved"]))), ("bumped_at", Some(json!(["bumped_at", (n - 60).to_string(), PUBLISHED.to_string()])))]),
            "",
            9,
        );
        assert_eq!(select_used(vec![reserved], n, 60)[0].listed_at, PUBLISHED);
    }

    #[test]
    fn 최신순으로_정해진_개수까지() {
        let a = signed(tags(&[("d", Some(json!(["d", "aaaaaaaa"]))), ("title", Some(json!(["title", "옛 글"])))]), "", 10);
        let b = signed(
            tags(&[("d", Some(json!(["d", "bbbbbbbb"]))), ("title", Some(json!(["title", "새 글"]))), ("published_at", Some(json!(["published_at", (PUBLISHED + 10).to_string()])))]),
            "",
            10,
        );
        assert_eq!(titles(vec![a.clone(), b.clone()]), vec!["새 글", "옛 글"]);
        assert_eq!(select_used(vec![a, b], now(), 1).len(), 1);
    }

    #[test]
    fn 읽는_길은_돈과_열쇠를_만지지_않는다() {
        let src = include_str!("used_listing.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        for word in ["call_rpc", "sign_", "passphrase", "sendmany", "sendtoaddress", "nostr_publish", "shopkey", "wallet"] {
            assert!(!body.contains(word), "읽기 전용 길에 {word} 가 있다");
        }
    }
}
