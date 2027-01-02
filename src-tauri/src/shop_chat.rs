//! 가게 대화 속 주문 — 손님이 **가게 대화**에서 공동구매에 참여하면 이 컴퓨터가 낼 돈을 알려 주고, 결제·배송 소식을
//! 같은 대화로 보낸다(2027-01-02 · 정본 ravenvault `docs/SHOP-CHAT-ORDER.md`, 폰 `core/market/merchants/shop-chat.ts`).
//!
//! 🔴 주문은 `server::chat_order`(웹 주문과 같은 함수) 한 곳에서만 만든다. 값·남은 수·마감·영업 시간을 여기서 다시 정하지 않는다.
//! 🔴 같은 번호(`id`)의 참여는 한 번만 주문이 된다. 먼저 적고(`asks`) 그다음 만든다 — 중간에 꺼져도 두 번 만들지 않는다.
//! 🔴 받는 곳은 `shop-chat.json` 에도 진단에도 적지 않는다. `order-desk.json` 에만 있다.
//! 🔴 돈을 보내지 않는다. 환불은 사람이 한다.
//! 🔴 먼저 말 건 손님에게만 간다(`talk_dm::shop_dm_send` 의 규칙 그대로).

use crate::talk_dm::Dm;
use serde_json::{json, Map, Value};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

pub(crate) const MARK: &str = "rvshop:v1:";
const OLD_APP_LINE: &str = "새 레이븐볼트에서 카드로 보여요.";
const TEXT_MAX: usize = 3500;
/// 이보다 오래된 참여에는 주소를 만들지 않는다(그사이 값과 남은 수가 바뀌었다).
const ASK_FRESH: i64 = 600;
/// 이보다 오래된 참여에는 답도 하지 않는다.
const ASK_ANSWER: i64 = 7 * 86_400;
/// 한 손님 · 가게 전체가 대화로 만들 수 있는 참여 수. 웹 주문 한도(`ORDERS_PER_MIN`)를 대화가 다 쓰지 못하게 더 작게.
const PER_MIN: usize = 3;
const PER_DAY: usize = 20;
const ALL_PER_MIN: usize = 10;
/// 🔴 웹 주문의 하루 몫(`server::ORDERS_PER_DAY` 2,000)을 같이 쓴다 — 대화가 다 써서 매장 QR 손님이 못 사는 일이 없게 훨씬 작게.
const ALL_PER_DAY: usize = 500;
/// 한 손님이 안 낸 채 열어 둘 수 있는 참여. 남은 수를 여러 개 잡아 두고 안 내는 것을 막는다.
const UNPAID: usize = 2;
/// 기록을 두는 기간 — 돈이 온 주문은 받는 곳 보관(보낸 뒤 90일)보다 길게, 안 낸 주문은 2주(늦게 온 돈을 대화로 알릴 수 있는 만큼),
/// 거절한 것은 다시 답할 일이 없어지는 때(`ASK_ANSWER`)까지만.
const KEEP: i64 = 180 * 86_400;
const KEEP_UNPAID: i64 = 14 * 86_400;
const KEEP_NO: i64 = ASK_ANSWER + 86_400;
const MAX_ASKS: usize = 20_000;
/// 한 손님에게 하루에 거절을 알려 주는 수. 넘으면 적어만 두고 답하지 않는다.
const NO_PER_DAY: usize = 20;
/// 한 바퀴에 보내는 거절 답. 진짜 손님의 소식이 그 뒤에서 기다리지 않게.
const NO_PER_ROUND: usize = 20;
/// 한 바퀴에 새로 처리하는 참여. 남은 것은 소식·답을 보낸 뒤 곧바로 다음 바퀴에.
const ASKS_PER_ROUND: usize = 30;
/// 한꺼번에 나란히 보내는 쪽지.
const SEND_AT_ONCE: usize = 6;

// ── 쪽지 모양(폰과 글자 하나까지 같다 · 시험 벡터 공유) ─────────────────────────────

fn hex(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn hidden(c: char) -> bool {
    matches!(c as u32, 0..=0x1f | 0x7f | 0x200b..=0x200f | 0x202a..=0x202e | 0x2066..=0x2069 | 0xfeff)
}
/// JS `trim` 이 떼는 글자(러스트와 조금 다르다 — U+0085 는 JS 가 안 떼고, U+FEFF 는 뗀다. FEFF 는 숨은 글자로 막힌다).
fn js_trimmed(s: &str) -> bool {
    let ws = |c: char| c.is_whitespace() && c != '\u{85}';
    !s.starts_with(ws) && !s.ends_with(ws)
}
fn line(v: &Value, lo: usize, hi: usize) -> bool {
    v.as_str().is_some_and(|s| js_trimmed(s) && (lo..=hi).contains(&s.encode_utf16().count()) && !s.chars().any(hidden))
}
fn int(v: &Value, lo: i64, hi: i64) -> bool {
    v.as_i64().is_some_and(|n| (lo..=hi).contains(&n))
}
fn atoms(v: &Value) -> Option<u64> {
    let s = v.as_str()?;
    (!s.is_empty() && s.len() <= 16 && s.bytes().all(|b| b.is_ascii_digit()) && (s == "0" || !s.starts_with('0'))).then(|| s.parse().ok()).flatten().filter(|n| *n <= 9_007_199_254_740_991)
}
fn keys(o: &Map<String, Value>, want: &str) -> bool {
    let mut a: Vec<&str> = o.keys().map(String::as_str).collect();
    let mut b: Vec<&str> = want.split(',').collect();
    a.sort_unstable();
    b.sort_unstable();
    a == b
}
fn is_price(s: &str) -> bool {
    let (int, frac) = s.split_once('.').map_or((s, None), |(a, b)| (a, Some(b)));
    (int == "0" || (!int.is_empty() && int.len() <= 12 && !int.starts_with('0') && int.bytes().all(|b| b.is_ascii_digit())))
        && frac.is_none_or(|f| (1..=8).contains(&f.len()) && f.bytes().all(|b| b.is_ascii_digit()))
}
fn is_shop(s: &str) -> bool {
    s.split_once('/').is_some_and(|(a, b)| (25..=40).contains(&a.len()) && a.bytes().all(|c| c.is_ascii_alphanumeric() && !b"0OIl".contains(&c)) && crate::map_format::is_slug(b))
}

fn note_ok(v: &Value) -> bool {
    let Some(o) = v.as_object() else { return false };
    let id = || v["id"].as_str().is_some_and(|s| hex(s, 32));
    let product = || v["shop"].as_str().is_some_and(is_shop) && v["item"].as_str().is_some_and(|s| hex(s, 16)) && line(&v["name"], 1, 80)
        && v["price"].as_str().is_some_and(is_price) && v["cur"].as_str().is_some_and(|c| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase()));
    let addr = |x: &Value| x.as_str().is_some_and(|a| crate::devfee::looks_like_address(a) || cfg!(feature = "regtest-harness"));
    match v["t"].as_str().unwrap_or("") {
        "item" => keys(o, "t,shop,item,name,price,cur") && product(),
        "ask" => keys(o, "t,id,shop,item,name,price,cur,n,to") && id() && product() && int(&v["n"], 1, 999) && match &v["to"] {
            Value::Null => true,
            Value::Object(to) => keys(to, "name,phone,address,memo,refund,agree") && line(&v["to"]["name"], 1, 40) && line(&v["to"]["phone"], 8, 24) && line(&v["to"]["address"], 5, 200)
                && line(&v["to"]["memo"], 0, 100) && (v["to"]["refund"] == "" || addr(&v["to"]["refund"])) && v["to"]["agree"] == true,
            _ => false,
        },
        "pay" => keys(o, "t,id,a,rvn,fee,until,won") && id() && addr(&v["a"]) && atoms(&v["rvn"]).zip(atoms(&v["fee"])).is_some_and(|(t, f)| t > 0 && f < t) && int(&v["until"], 1, 9_999_999_999) && int(&v["won"], 0, 10_000_000_000_000),
        "no" => keys(o, "t,id,why") && id() && matches!(v["why"].as_str(), Some("closed" | "gone" | "changed" | "busy" | "late" | "ship" | "unpaid" | "other")),
        "state" => keys(o, "t,id,v,s,have,min,got,back,ship") && id() && int(&v["v"], 1, 1_000_000) && matches!(v["s"].as_str(), Some("paid" | "short" | "late" | "sent" | "got" | "refund" | "end"))
            && int(&v["have"], 0, 1_000_000) && int(&v["min"], 1, 1_000_000) && atoms(&v["got"]).is_some() && atoms(&v["back"]).is_some() && match &v["ship"] {
                Value::Null => true,
                Value::Object(sh) => keys(sh, "c,no") && line(&v["ship"]["c"], 1, 20) && v["ship"]["no"].as_str().is_some_and(|n| (8..=20).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit())),
                _ => false,
            },
        "got" => keys(o, "t,id") && id(),
        _ => false,
    }
}

fn atoms_text(v: &Value) -> String {
    let n = atoms(v).unwrap_or(0);
    let f = format!("{:08}", n % 100_000_000);
    let f = f.trim_end_matches('0');
    if f.is_empty() { (n / 100_000_000).to_string() } else { format!("{}.{f}", n / 100_000_000) }
}

/// 첫 줄(사람 말). 받는 곳은 적지 않는다.
fn first_line(v: &Value) -> String {
    let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
    match v["t"].as_str().unwrap_or("") {
        "item" => format!("「{}」 상품이에요.", s("name")),
        "ask" => format!("「{}」 {}개 참여할게요.", s("name"), v["n"]),
        "pay" => format!("{} RVN을 보내면 참여가 확정돼요.", atoms_text(&v["rvn"])),
        "no" => "지금은 참여를 받을 수 없어요.".into(),
        "got" => "잘 받았어요.".into(),
        "state" => match v["s"].as_str().unwrap_or("") {
            "sent" if !v["ship"].is_null() => format!("보냈어요 · {} {}", v["ship"]["c"].as_str().unwrap_or(""), v["ship"]["no"].as_str().unwrap_or("")),
            "paid" if v["min"].as_i64() > Some(1) && v["have"].as_i64() >= v["min"].as_i64() => "참여했어요. 다 모였어요.".into(),
            "paid" => "참여했어요.".into(),
            "short" => "돈이 모자라게 왔어요.".into(),
            "late" => "정한 시간이 지나 돈이 왔어요.".into(),
            "sent" => "보냈어요.".into(),
            "got" => "받으신 것을 확인했어요.".into(),
            "refund" => "돈을 돌려드렸어요.".into(),
            _ => "이 주문은 끝났어요.".into(),
        },
        _ => String::new(),
    }
}

pub(crate) fn encode(v: &Value) -> Result<String, String> {
    if !note_ok(v) {
        return Err("주문 쪽지를 만들지 못했어요.".into());
    }
    Ok(format!("{}\n{OLD_APP_LINE}\n{MARK}{}", first_line(v), serde_json::to_string(v).map_err(|e| e.to_string())?))
}

pub(crate) fn parse(text: &str) -> Option<Value> {
    if text.encode_utf16().count() > TEXT_MAX {
        return None;
    }
    let rows: Vec<&str> = text.split('\n').collect();
    let [first, old, last] = rows[..] else { return None };
    let v: Value = serde_json::from_str(last.strip_prefix(MARK)?).ok()?;
    (old == OLD_APP_LINE && note_ok(&v) && first_line(&v) == first).then_some(v)
}

/// 화면에 줄 쪽지: 첫 줄과 내용. 🔴 받는 곳은 뺀다(보낼 곳 목록 한 곳에만) — 택배인지만 남긴다. 규격이 아니면 None.
pub(crate) fn for_screen(text: &str) -> Option<(String, Value)> {
    let mut v = parse(text)?;
    let first = first_line(&v);
    if v["t"] == "ask" {
        let courier = !v["to"].is_null();
        if let Some(o) = v.as_object_mut() {
            o.remove("to");
            o.insert("courier".into(), json!(courier));
        }
    }
    Some((first, v))
}
/// 쪽지 JSON(`Dm`) 하나를 화면용으로: 규격 쪽지는 첫 줄만, 깨진 쪽지는 기계 줄만 뺀다.
pub(crate) fn dress(m: &mut Value) {
    let Some(text) = m["text"].as_str().filter(|t| t.contains(MARK)).map(str::to_string) else { return };
    match for_screen(&text) {
        Some((first, note)) => {
            m["text"] = json!(first);
            m["note"] = note;
        }
        None => m["text"] = json!(text.lines().filter(|l| !l.trim_start().starts_with(MARK)).collect::<Vec<_>>().join("\n")),
    }
}

// ── 기록 ────────────────────────────────────────────────────────────────

static LOCK: Mutex<()> = Mutex::new(());

fn file() -> std::path::PathBuf {
    crate::paths::app_file("shop-chat.json")
}
/// 없으면 빈 기록. 못 읽으면 Err.
/// 🔴 깨졌으면 따로 옮겨 두고 새로 시작하되, 그때까지 온 참여(`since`)에는 다시 답하지 않는다 — 같은 참여로 주문을 두 번 만들지 않게.
fn load() -> Result<Value, String> {
    match std::fs::read(file()) {
        Ok(t_raw) => {
            if let Some(v) = serde_json::from_slice::<Value>(&t_raw).ok().filter(|v| v["asks"].is_object()) {
                return Ok(v);
            }
            let t = now();
            // 베껴 둔 뒤 그 자리에 새로 쓴다. 쓰기가 실패하면 깨진 파일이 그대로 남아 다음에 다시 한다(`since` 없이 빈 기록으로 시작하지 않는다).
            let aside = file().with_file_name(format!("shop-chat.broken-{t}.json"));
            crate::ai::write_private(&aside, &t_raw).map_err(|_| "가게 대화 기록이 깨졌어요.".to_string())?;
            let v = json!({ "asks": {}, "since": t, "broken": aside.file_name().and_then(|n| n.to_str()).unwrap_or("") });
            if let Err(e) = crate::ai::write_private(&file(), &serde_json::to_vec(&v).unwrap_or_default()) {
                let _ = std::fs::remove_file(&aside);
                return Err(e);
            }
            Ok(v)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({ "asks": {} })),
        Err(_) => Err("가게 대화 기록을 읽지 못했어요.".into()),
    }
}
/// 기록 파일을 아예 못 읽나. 그러면 대화 주문을 받을 수 없다(상품에서 대화를 뗀다).
pub(crate) fn unreadable() -> bool {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load().is_err()
}
/// 깨져서 새로 시작했으면 옮겨 둔 파일 이름(2주 동안 주문 화면에 알린다).
pub(crate) fn broken() -> Value {
    with_db(|db| if now() - db["since"].as_i64().unwrap_or(0) < 14 * 86_400 { db["broken"].clone() } else { Value::Null }).unwrap_or(Value::Null)
}
fn with_db<T>(f: impl FnOnce(&mut Value) -> T) -> Result<T, String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut db = load()?;
    let before = db.clone();
    let out = f(&mut db);
    if db != before {
        if let Some(d) = file().parent() {
            let _ = std::fs::create_dir_all(d);
        }
        crate::ai::write_private(&file(), &serde_json::to_vec(&db).unwrap_or_default())?;
    }
    Ok(out)
}
fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// 이 참여를 처음 보는 것이면 적고 어떻게 할지 돌려준다.
#[derive(Debug, PartialEq)]
enum Take {
    /// 이미 본 것 · 너무 오래된 것.
    Skip,
    No(&'static str),
    /// 답하지 않는다(같은 사람의 거절이 하루치를 넘었다).
    Mute,
    Make,
}
/// 아직 안 냈고 낼 시간이 남은 참여.
fn unpaid(a: &Value, now: i64) -> bool {
    a["made"] == true && a["last"] == "" && a["answer"]["t"] == "pay" && a["answer"]["until"].as_i64().unwrap_or(0) > now
}
/// 꽉 찼으면 오래된 것부터 비운다 — 거절한 것, 그다음 안 낸 것. 돈이 온 주문은 건드리지 않는다.
/// 비운 것이 다시 새 참여로 보이지 않게 그 시각을 `floor` 에 남긴다.
fn make_room(db: &mut Value, now: i64) {
    let mut old: Vec<(bool, i64, String)> = db["asks"].as_object().into_iter().flatten()
        .filter(|(_, a)| a["last"] == "" && now - a["seen"].as_i64().unwrap_or(0) > ASK_FRESH && now - a["at"].as_i64().unwrap_or(0) > ASK_FRESH)
        .map(|(id, a)| (a["made"] == true, a["seen"].as_i64().unwrap_or(0), id.clone())).collect();
    old.sort();
    let mut floor = db["floor"].as_i64().unwrap_or(0);
    for (_, _, id) in old.into_iter().take(MAX_ASKS / 10) {
        if let Some(a) = db["asks"].as_object_mut().and_then(|m| m.remove(&id)) {
            floor = floor.max(a["at"].as_i64().unwrap_or(0));
        }
    }
    db["floor"] = json!(floor);
}
/// 다시 볼 것 없는 참여 — 너무 오래됐거나 · 너무 앞날이거나 · 기록을 새로 시작하기 전 것이거나 · 이미 비운 것.
fn stale(db: &Value, at: i64, now: i64) -> bool {
    at <= db["since"].as_i64().unwrap_or(0) || now - at > ASK_ANSWER || at - now > 86_400 || (now - at > ASK_FRESH && at <= db["floor"].as_i64().unwrap_or(0))
}
fn take(db: &mut Value, id: &str, from: &str, at: i64, now: i64) -> Take {
    let full = match db["asks"].as_object() {
        Some(m) if !m.contains_key(id) => m.len() >= MAX_ASKS,
        _ => return Take::Skip,
    };
    if stale(db, at, now) {
        return Take::Skip;
    }
    if full {
        make_room(db, now);
    }
    let asks = db["asks"].as_object_mut().expect("asks");
    if asks.len() >= MAX_ASKS {
        return Take::Skip;
    }
    // 한도는 이미 주문을 만들려고 한 것만 센다(거절한 것까지 세면 한 사람이 가게를 막는다).
    let made = |secs: i64, who: Option<&str>| asks.values().filter(|a| a["made"] == true && now - a["seen"].as_i64().unwrap_or(0) < secs && who.is_none_or(|w| a["pub"] == w)).count();
    let out = if now - at > ASK_FRESH || at - now > ASK_FRESH { Take::No("late") }
        else if made(60, Some(from)) >= PER_MIN || made(86_400, Some(from)) >= PER_DAY || made(60, None) >= ALL_PER_MIN || made(86_400, None) >= ALL_PER_DAY { Take::No("busy") }
        else if asks.values().filter(|a| a["pub"] == from && unpaid(a, now)).count() >= UNPAID { Take::No("unpaid") }
        else { Take::Make };
    let out = if matches!(out, Take::No(_)) && asks.values().filter(|a| a["pub"] == from && a["made"] != true && now - a["seen"].as_i64().unwrap_or(0) < 86_400).count() >= NO_PER_DAY { Take::Mute } else { out };
    asks.insert(id.to_string(), json!({ "pub": from, "at": at, "seen": now, "made": out == Take::Make, "order": "", "item": "", "min": 1, "answer": if out == Take::Mute { json!({ "t": "no", "id": id, "why": "busy" }) } else { json!("") }, "told": out == Take::Mute, "v": 0, "last": "" }));
    out
}

/// 손님이 본 상품이 지금 메뉴에 그대로 있나. 맞으면 (이름, 값, 최소 수량).
fn product(menu: &Value, currency: &str, ask: &Value) -> Result<(String, f64, i64), &'static str> {
    let it = menu.as_array().into_iter().flatten()
        .find(|i| crate::groupbuy::spec_of(i).is_some() && i["name"].as_str().map(|n| crate::groupbuy_pub::item_id(n.trim())).as_deref() == ask["item"].as_str())
        .ok_or("gone")?;
    let name = it["name"].as_str().unwrap_or("").to_string();
    let price = it["price"].as_f64().unwrap_or(0.0);
    let cur = it["currency"].as_str().unwrap_or(currency).to_uppercase();
    if crate::groupbuy_pub::price_text(price).as_deref() != ask["price"].as_str() || cur != ask["cur"].as_str().unwrap_or("") || name.trim() != ask["name"].as_str().unwrap_or("") {
        return Err("changed");
    }
    Ok((name, price, crate::groupbuy::spec_of(it).map(|s| s.min).unwrap_or(1).clamp(1, 1_000_000)))
}

fn to_atoms(rvn: f64) -> u64 {
    (rvn * 1e8).round().max(0.0) as u64
}

/// `make_order` 의 답 → 손님에게 보낼 쪽지.
fn answer_of(id: &str, won: i64, code: u16, v: &Value, had_ship: bool) -> Value {
    let no = |why: &str| json!({ "t": "no", "id": id, "why": why });
    match code {
        200 => {
            let (total, fee) = (to_atoms(v["quote"]["rvn"].as_f64().unwrap_or(0.0)), to_atoms(v["fee"]["fee"].as_f64().unwrap_or(0.0)));
            let n = json!({ "t": "pay", "id": id, "a": v["address"], "rvn": total.to_string(), "fee": fee.to_string(), "until": v["quote"]["expires_at"], "won": won });
            if note_ok(&n) { n } else { no("other") }
        }
        409 if v["closed"] == true => no("closed"),
        409 => no("gone"),
        429 => no("busy"),
        400 if had_ship => no("ship"),
        _ => no("other"),
    }
}

/// 이 주문이 지금 어디까지 왔나 → (단계, 들어온 돈, 돌려준 돈). 알릴 것이 없으면 None.
fn step_of(o: &Value, ship: Option<&Value>) -> Option<(&'static str, u64, u64)> {
    let f = |k: &str| o[k].as_f64().unwrap_or(0.0);
    let at = |k: &str| o[k].as_i64().unwrap_or(0) > 0;
    let (money, back) = (f("money"), f("refunded"));
    let s = if back > 0.0 && back + 1e-8 >= money { "refund" }
        else if o["paid"] == true { if at("got_at") { "got" } else if ship.is_some() { "sent" } else if at("closed_at") { "end" } else { "paid" } }
        else if money > 0.0 { if at("closed_at") { "end" } else if f("want") > 0.0 && money - back + 1e-8 < f("want") { "short" } else { "late" } }
        else { return None };
    Some((s, to_atoms(money), to_atoms(back)))
}

/// 지금 상태 쪽지와 「같은 소식인가」 표. 모인 수가 늘 때마다 보내지 않는다 — 다 모였을 때 한 번만.
fn state_note(id: &str, v: i64, step: (&str, u64, u64), have: i64, min: i64, ship: Option<&Value>) -> (Value, String) {
    let sent = ship.filter(|_| matches!(step.0, "sent" | "got")).map(|s| json!({ "c": s["carrier"], "no": s["number"] }));
    let full = step.0 == "paid" && min > 1 && have >= min;
    let same = format!("{}|{full}|{}|{}", step.0, step.2, sent.as_ref().map(|s| s["no"].as_str().unwrap_or("").to_string()).unwrap_or_default());
    (json!({ "t": "state", "id": id, "v": v, "s": step.0, "have": have.clamp(0, 1_000_000), "min": min, "got": step.1.to_string(), "back": step.2.to_string(), "ship": sent }), same)
}

/// 주문 서랍과 공동구매 명단을 한 번만 읽어 둔 것 — 주문 수만큼 파일을 다시 읽지 않게.
struct Book { orders: Value, group: Value }
impl Book {
    fn read() -> Self {
        Self { orders: crate::order_desk::chat_views(), group: crate::groupbuy::snapshot() }
    }
    fn order(&self, a: &str) -> Option<Value> {
        self.orders.get(a).cloned()
    }
    fn ship(&self, a: &str) -> Option<Value> {
        crate::groupbuy::ship_for(&self.group, a)
    }
    fn joined(&self, name: &str) -> i64 {
        crate::groupbuy::live_qty(&self.group, name)
    }
}

/// 이 손님이 대화로 한 참여들 — 화면의 주문 카드(번호 → 어디까지 왔나). 받는 곳은 없다.
pub(crate) fn orders_of(who: &str) -> Value {
    let asks = with_db(|db| db["asks"].as_object().cloned().unwrap_or_default()).unwrap_or_default();
    let t = now();
    let book = Book::read();
    let out: Map<String, Value> = asks.into_iter().filter(|(_, a)| a["pub"] == who).map(|(id, a)| {
        let order = a["order"].as_str().unwrap_or("");
        let ship = if order.is_empty() { None } else { book.ship(order) };
        let step = if order.is_empty() { None } else { book.order(order).and_then(|o| step_of(&o, ship.as_ref())) };
        let s = match step {
            Some((s, _, _)) => s,
            None if a["answer"]["t"] == "pay" => if a["answer"]["until"].as_i64().unwrap_or(0) < t { "over" } else { "pay" },
            None if a["answer"]["t"] == "no" => "no",
            None => "new",
        };
        let min = a["min"].as_i64().unwrap_or(1);
        (id, json!({ "order": order, "s": s, "why": a["answer"]["why"], "rvn": atoms(&a["answer"]["rvn"]).zip(atoms(&a["answer"]["fee"])).map(|(t, f)| (t - f).to_string()), "got": step.map(|x| x.1.to_string()), "back": step.map(|x| x.2.to_string()), "min": min,
            "have": if min > 1 && s == "paid" { book.joined(a["item"].as_str().unwrap_or("")) } else { 0 },
            "ship": ship.map(|x| json!({ "c": x["carrier"], "no": x["number"] })) }))
    }).collect();
    Value::Object(out)
}
/// 손님마다 대화에서 마지막으로 이야기한 상품 이름(대화 목록에서 누구와 무슨 이야기인지).
pub(crate) fn about<'a>(msgs: impl Iterator<Item = &'a Dm>, shop: &str) -> std::collections::HashMap<String, String> {
    let mut out: std::collections::HashMap<String, (i64, String)> = Default::default();
    for m in msgs.filter(|m| m.text.contains(MARK)) {
        let who = if m.from == shop { &m.to } else { &m.from };
        if out.get(who).is_some_and(|x| x.0 > m.at) { continue }
        if let Some(name) = parse(&m.text).and_then(|v| v["name"].as_str().map(str::to_string)) {
            out.insert(who.clone(), (m.at, name));
        }
    }
    out.into_iter().map(|(k, v)| (k, v.1)).collect()
}
/// 주문 주소 → 그 손님의 대화 열쇠(「대화하기」 단추). 대화로 온 주문만.
pub(crate) fn chats() -> Value {
    let asks = with_db(|db| db["asks"].as_object().cloned().unwrap_or_default()).unwrap_or_default();
    Value::Object(asks.into_iter().filter(|(_, a)| a["order"].as_str().is_some_and(|o| !o.is_empty())).map(|(_, a)| (a["order"].as_str().unwrap_or("").to_string(), a["pub"].clone())).collect())
}

/// 대화에서 보낼 수 있는 상품 — 지금 참여를 받는 공동구매.
#[tauri::command(async)]
pub fn shop_chat_items() -> Vec<Value> {
    let Some((_, slug)) = crate::map::own_shop_id().and_then(|s| s.split_once('/').map(|(a, b)| (a.to_string(), b.to_string()))) else { return Vec::new() };
    crate::groupbuy_pub::current(&slug, now()).into_iter().filter(|g| g.state == "open" && g.left > 0)
        .map(|g| json!({ "item": g.item, "name": g.title, "price": g.price, "cur": g.currency, "image": g.image })).collect()
}
/// 상품 카드 한 장 보내기 — 손님은 대화에서 바로 「참여하기」를 누른다.
#[tauri::command]
pub async fn shop_chat_send_item(to: String, item: String) -> Result<Value, String> {
    let shop = crate::map::own_shop_id().ok_or("가게를 지도에 올린 뒤 보낼 수 있어요.")?;
    let it = shop_chat_items().into_iter().find(|i| i["item"] == item.as_str()).ok_or("지금 모으는 상품이 아니에요.")?;
    let note = json!({ "t": "item", "shop": shop, "item": it["item"], "name": it["name"], "price": it["price"], "cur": it["cur"] });
    crate::talk_dm::shop_dm_send(to, encode(&note)?).await
}

// ── 돌기 ────────────────────────────────────────────────────────────────

async fn send(to: &str, note: &Value) -> Result<(), String> {
    crate::talk_dm::shop_dm_send(to.to_string(), encode(note)?).await.map(|_| ())
}

/// 새로 적은 참여면 true.
async fn on_ask(st: &crate::server::ServerState, dm: &Dm, ask: &Value) -> bool {
    let id = ask["id"].as_str().unwrap_or_default().to_string();
    let t = now();
    let Ok(what) = with_db(|db| take(db, &id, &dm.from, dm.at, t)) else { return false };
    let no = |why: &str| json!({ "t": "no", "id": id, "why": why });
    let (mut order, mut name, mut min) = (String::new(), String::new(), 1);
    let answer = match what {
        Take::Skip => return false,
        Take::Mute => return true,
        Take::No(why) => no(why),
        Take::Make => {
            let shop = crate::shop::shop_load();
            if crate::map::own_shop_id().as_deref() != ask["shop"].as_str() {
                no("gone")
            } else {
                match product(&shop["menu"], &crate::shop::currency(), ask) {
                    Err(why) => no(why),
                    Ok((n, price, m)) => {
                        let qty = ask["n"].as_i64().unwrap_or(1);
                        let total = price * qty as f64;
                        let to = Some(ask["to"].clone()).filter(|v| !v.is_null());
                        let had = to.is_some();
                        let (code, v) = crate::server::chat_order(st, &n, qty, total, to).await;
                        let won = if ask["cur"] == "KRW" { total.round() as i64 } else { 0 };
                        let a = answer_of(&id, won, code, &v, had || v["error"].as_str().is_some_and(|e| e.contains("택배")));
                        if a["t"] == "pay" {
                            order = v["address"].as_str().unwrap_or("").to_string();
                            name = n;
                            min = m;
                        }
                        a
                    }
                }
            }
        }
    };
    let _ = with_db(|db| {
        let a = &mut db["asks"][&id];
        a["order"] = json!(order);
        a["item"] = json!(name);
        a["min"] = json!(min);
        a["answer"] = answer.clone();
    });
    true
}

/// 오래된 기록을 지운다.
fn prune(asks: &mut Map<String, Value>, t: i64) {
    asks.retain(|_, a| t - a["seen"].as_i64().unwrap_or(0) < if a["last"] != "" { KEEP } else if a["made"] == true { KEEP_UNPAID } else { KEEP_NO });
}
/// 먼저 보낼 답부터: 낼 돈 → 거절(한 바퀴 `NO_PER_ROUND` 개까지). 먼저 온 참여 먼저.
fn answers(asks: &Map<String, Value>) -> Vec<(String, String, Value)> {
    let mut list: Vec<(bool, i64, &String, &Value)> = asks.iter().filter(|(_, a)| a["told"] != true && a["answer"] != "").map(|(id, a)| (a["answer"]["t"] != "pay", a["seen"].as_i64().unwrap_or(0), id, a)).collect();
    list.sort_by(|a, b| (a.0, a.1, a.2).cmp(&(b.0, b.1, b.2)));
    let mut no = 0;
    list.into_iter().filter(|x| !x.0 || { no += 1; no <= NO_PER_ROUND }).map(|(_, _, id, a)| (id.clone(), a["pub"].as_str().unwrap_or("").to_string(), a["answer"].clone())).collect()
}
/// 여럿을 나란히 보내고, 간 것만 `done` 으로 적는다. 실패하면 적지 않는다 — 다음 바퀴에 다시.
async fn send_all<T: Clone>(list: &[(String, String, Value, T)], done: impl Fn(&mut Value, &T)) {
    for part in list.chunks(SEND_AT_ONCE) {
        let sent = futures_util::future::join_all(part.iter().map(|(_, to, note, _)| send(to, note))).await;
        let _ = with_db(|db| for ((id, _, _, x), r) in part.iter().zip(sent) {
            if r.is_ok() && db["asks"][id].is_object() {
                done(&mut db["asks"][id], x);
            }
        });
    }
}

/// 바뀐 상태(돈 받음·보냄)를 먼저, 그다음 낼 돈과 거절을 보낸다.
async fn tell() {
    let t = now();
    let Ok(asks) = with_db(|db| {
        let m = db["asks"].as_object_mut().expect("asks");
        prune(m, t);
        // 주문을 만들다 꺼졌다. 주소를 모르니 낼 돈을 지어내지 않는다.
        for (id, a) in m.iter_mut().filter(|(_, a)| a["answer"] == "" && t - a["seen"].as_i64().unwrap_or(0) > 120) {
            a["answer"] = json!({ "t": "no", "id": id, "why": "other" });
        }
        m.clone()
    }) else { return };
    let pays: Vec<_> = answers(&asks).into_iter().map(|(id, to, n)| (id, to, n, ())).collect();
    let book = Book::read();
    let mut news = Vec::new();
    for (id, a) in &asks {
        let order = a["order"].as_str().unwrap_or("");
        // 끝난 주문은 더 볼 것이 없다(받았어요 뒤의 환불은 본다).
        if a["told"] != true || order.is_empty() || a["last"].as_str().is_some_and(|l| l.starts_with("refund|") || l.starts_with("end|")) {
            continue;
        }
        let Some(o) = book.order(order) else { continue };
        let ship = book.ship(order);
        let Some(step) = step_of(&o, ship.as_ref()) else { continue };
        let v = a["v"].as_i64().unwrap_or(0) + 1;
        let (note, same) = state_note(id, v, step, book.joined(a["item"].as_str().unwrap_or("")), a["min"].as_i64().unwrap_or(1), ship.as_ref());
        if a["last"] != same.as_str() {
            news.push((id.clone(), a["pub"].as_str().unwrap_or("").to_string(), note, same));
        }
    }
    // 번호를 먼저 올려 적는다 — 갔는데 답만 끊긴 소식과 그다음 소식이 같은 번호면 손님 폰이 뒤의 것을 버린다.
    if !news.is_empty() && with_db(|db| for (id, _, note, _) in &news { db["asks"][id]["v"] = note["v"].clone(); }).is_err() {
        return;
    }
    send_all(&news, |a, same| a["last"] = json!(same)).await;
    send_all(&pays, |a, _| a["told"] = json!(true)).await;
}

/// 손님의 「받았어요」. 그 참여를 한 손님이 보낸 것만.
fn on_got(st: &crate::server::ServerState, dm: &Dm, id: &str) {
    let Ok(a) = with_db(|db| db["asks"][id].clone()) else { return };
    let order = a["order"].as_str().unwrap_or("");
    if order.is_empty() || a["pub"] != dm.from.as_str() {
        return;
    }
    let Some(o) = crate::order_desk::chat_view(order) else { return };
    if o["got_at"].as_i64().unwrap_or(0) == 0 {
        let _ = crate::server::take_got(st, order, o["key"].as_str().unwrap_or(""));
    }
}

/// 손님마다 돌아가며 하나씩(첫째 것들 먼저, 그다음 둘째…). 한 사람이 수천 통을 쏟아도 남의 참여가 그 뒤에 서지 않는다.
fn by_turns(list: Vec<(&Dm, Value)>) -> Vec<(&Dm, Value)> {
    let mut seen: std::collections::HashMap<String, usize> = Default::default();
    let mut out: Vec<(usize, (&Dm, Value))> = list.into_iter().map(|x| {
        let n = seen.entry(x.0.from.clone()).or_insert(0);
        *n += 1;
        (*n, x)
    }).collect();
    out.sort_by_key(|x| x.0);
    out.into_iter().map(|x| x.1).collect()
}

/// 한 바퀴: 새 쪽지를 보고, 답하고, 바뀐 것을 알린다.
pub(crate) async fn round(st: &crate::server::ServerState, far: bool) {
    let Some((shop, msgs)) = crate::talk_dm::shop_msgs(far).await else { return };
    let mut list: Vec<(&Dm, Value)> = msgs.iter().filter(|m| m.from != shop && m.to == shop).filter_map(|m| parse(&m.text).map(|v| (m, v))).collect();
    list.sort_by(|a, b| a.0.at.cmp(&b.0.at).then(a.0.id.cmp(&b.0.id)));
    let list = by_turns(list);
    // 기록은 한 번만 읽고, 이미 본 참여·끝난 주문은 건너뛴다(쪽지가 쌓여도 바퀴마다 파일을 수천 번 읽지 않게).
    let Ok(seen) = with_db(|db| db.clone()) else { return };
    let (t, mut new) = (now(), 0);
    for (m, v) in list {
        let id = v["id"].as_str().unwrap_or("");
        let old = seen["asks"].get(id);
        match v["t"].as_str() {
            Some("ask") if old.is_none() && !stale(&seen, m.at, t) => {
                if new >= ASKS_PER_ROUND {
                    WAKE.notify_one();
                    break;
                }
                new += on_ask(st, m, &v).await as usize;
            }
            Some("got") if old.is_some_and(|a| !a["last"].as_str().is_some_and(|l| ["got|", "end|", "refund|"].iter().any(|x| l.starts_with(x)))) => on_got(st, m, id),
            _ => {}
        }
    }
    // 낼 돈을 기다리는 주문이 있으면 장부를 먼저 본다(웹 주문 화면이 하는 것과 같다).
    let waiting = with_db(|db| db["asks"].as_object().is_some_and(|m| m.values().any(|a| a["order"] != "" && a["last"] == "" && now() - a["seen"].as_i64().unwrap_or(0) < 3_600))).unwrap_or(false);
    if waiting {
        crate::server::sweep_payments(st).await;
    }
    tell().await;
}

/// 대화로 받을 것이 있나 — 지도에 올린 가게이고 공동구매가 있거나, 아직 안 끝난 참여가 있을 때만 바깥에 묻는다.
fn busy() -> bool {
    let open = crate::map::own_shop_id().is_some() && crate::shop::shop_load()["menu"].as_array().is_some_and(|m| m.iter().any(|i| crate::groupbuy::spec_of(i).is_some()));
    open || with_db(|db| db["asks"].as_object().is_some_and(|m| m.values().any(|a| a["order"] != "" && !a["last"].as_str().is_some_and(|l| l.starts_with("refund|") || l.starts_with("end|") || l.starts_with("got|"))))).unwrap_or(false)
}

static WAKE: tokio::sync::Notify = tokio::sync::Notify::const_new();

pub fn start(app: tauri::AppHandle) {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        for url in crate::nostrpub::outside_relays() {
            tauri::async_runtime::spawn(watch(format!("{}{url}", crate::relay_pool::LANE_SHOP)));
        }
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(12)).await;
            let mut n: u32 = 0;
            loop {
                if busy() {
                    // 켰을 때와 5분마다 바깥까지, 나머지는 실시간으로 받아 둔 것만.
                    round(&app.state::<crate::server::ServerState>(), n % 20 == 0).await;
                    n = n.wrapping_add(1);
                } else {
                    n = 0;
                }
                let _ = tokio::time::timeout(Duration::from_secs(15), WAKE.notified()).await;
            }
        });
    });
}

/// 가게 대화 열쇠로 온 겉봉을 실시간으로 받는다(가게 칸 연결 — 사람 열쇠 물음과 섞이지 않는다).
async fn watch(url: String) {
    use crate::relay_pool::Incoming;
    let mut wait = Duration::from_secs(5);
    loop {
        let Some(shop) = crate::shopkey::pubkey_on_disk().filter(|_| busy()) else {
            tokio::time::sleep(Duration::from_secs(30)).await;
            continue;
        };
        let req = json!(["REQ", "sc", { "kinds": [1059], "#p": [shop], "since": now() - 2 * 86_400 - 600, "limit": 0 }]).to_string();
        if let Ok(mut sub) = crate::relay_pool::subscribe(&url, &req, tokio::time::Instant::now() + Duration::from_secs(10)).await {
            wait = Duration::from_secs(5);
            while let Some(m) = sub.rx.recv().await {
                match m {
                    Incoming::Event(e) => {
                        let mine = e["kind"] == 1059 && e["tags"].as_array().is_some_and(|t| t.iter().any(|x| x[0] == "p" && x[1] == shop.as_str()));
                        if mine && crate::relay::verify(&e) {
                            crate::relay::absorb(vec![e]);
                            WAKE.notify_one();
                        }
                        if crate::shopkey::pubkey_on_disk().as_deref() != Some(shop.as_str()) { break; }
                    }
                    Incoming::Eose => {}
                    Incoming::Closed(_) | Incoming::Gone(_) => break,
                }
            }
            // 끊긴 사이 온 것은 다음 바퀴가 바깥에서 줍는다.
        }
        tokio::time::sleep(wait).await;
        wait = (wait * 2).min(Duration::from_secs(120));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 화면으로 나가는 쪽지에 받는 곳(이름·전화·주소·환불 주소)과 기계 줄이 없다.
    #[test]
    fn screen_note_hides_address() {
        let to = json!({ "name": "김하늘", "phone": "010-1234-5678", "address": "경기 의왕시 시험로 12", "memo": "문 앞", "refund": "RFcq8pKQVtP4bk9yqsDhUJgpaVjetvaV9k", "agree": true });
        let ask = json!({ "t": "ask", "id": "1".repeat(32), "shop": "RFcq8pKQVtP4bk9yqsDhUJgpaVjetvaV9k/honey", "item": "0123456789abcdef", "name": "꿀", "price": "100", "cur": "RVN", "n": 2, "to": to });
        let mut m = json!({ "id": "a", "text": encode(&ask).unwrap() });
        dress(&mut m);
        assert_eq!(m["text"], "「꿀」 2개 참여할게요.");
        assert_eq!((m["note"]["courier"].clone(), m["note"]["n"].clone()), (json!(true), json!(2)));
        let all = m.to_string();
        for bad in ["김하늘", "010-", "시험로", "문 앞", "refund", MARK, OLD_APP_LINE] {
            assert!(!all.contains(bad), "{bad}");
        }
        // 첫 줄을 바꾼 쪽지는 카드로 믿지 않지만, 기계 줄(주소가 들어 있다)은 그래도 뺀다.
        let mut fake = json!({ "text": encode(&ask).unwrap().replace("2개", "1개") });
        dress(&mut fake);
        assert!(fake["note"].is_null() && !fake.to_string().contains("시험로"));
        let mut plain = json!({ "text": "안녕하세요\n둘째 줄" });
        dress(&mut plain);
        assert_eq!(plain["text"], "안녕하세요\n둘째 줄");
    }

    fn vectors() -> Vec<Value> {
        serde_json::from_str(include_str!("../../scripts/fixtures/shop-chat-vectors.json")).unwrap()
    }

    #[test]
    fn 폰과_글자_하나까지_같은_쪽지다() {
        for v in vectors() {
            let text = v["text"].as_str().unwrap();
            assert_eq!(encode(&v["note"]).unwrap(), text);
            assert_eq!(parse(text).as_ref(), Some(&v["note"]));
        }
    }

    #[test]
    fn 숨긴_글이나_다른_말이_섞이면_쪽지가_아니다() {
        let pay = vectors()[2]["text"].as_str().unwrap().to_string();
        for bad in [pay.replace("25 RVN", "1 RVN"), format!("{pay}\n더"), pay.replace("\"t\":\"pay\"", "\"t\":\"pay\",\"x\":1"), pay.replace("\"2500000000\"", "\"02500000000\"")] {
            assert!(parse(&bad).is_none(), "{bad}");
        }
        let ask = vectors()[1]["note"].clone();
        for (k, v) in [("agree", json!(false)), ("address", json!("가\n나다라마바")), ("phone", json!("12")), ("refund", json!("Rabc"))] {
            let mut a = ask.clone();
            a["to"][k] = v;
            assert!(!note_ok(&a), "{k}");
        }
        assert!(!note_ok(&json!({ "t": "ask" })) && !note_ok(&json!([])));
    }

    #[test]
    fn 같은_참여는_한_번만_주문이_되고_한도를_넘으면_거절한다() {
        let mut db = json!({ "asks": {} });
        let id = |n: usize| format!("{n:032x}");
        assert_eq!(take(&mut db, &id(1), "a", 1000, 1000), Take::Make);
        assert_eq!(take(&mut db, &id(1), "a", 1000, 1000), Take::Skip, "릴레이 여러 곳이 같은 것을 준다");
        assert_eq!(take(&mut db, &id(1), "b", 1000, 1000), Take::Skip, "남이 같은 번호를 써도 새 주문이 안 된다");
        assert_eq!(take(&mut db, &id(2), "a", 1000, 1000 + ASK_FRESH + 1), Take::No("late"));
        assert_eq!(take(&mut db, &id(3), "a", 1000, 1000 + ASK_ANSWER + 1), Take::Skip);
        for n in 10..12 { assert_eq!(take(&mut db, &id(n), "a", 1010, 1010), Take::Make); }
        assert_eq!(take(&mut db, &id(12), "a", 1010, 1010), Take::No("busy"), "한 사람");
        for n in 20..27 { assert_eq!(take(&mut db, &id(n), &format!("p{n}"), 1010, 1010), Take::Make); }
        assert_eq!(take(&mut db, &id(30), "새 사람", 1010, 1010), Take::No("busy"), "대화가 웹 주문 몫까지 쓰지 못한다");
        assert_eq!(take(&mut db, &id(31), "새 사람", 1100, 1100), Take::Make, "1분 뒤에는 된다");
    }

    #[test]
    fn 안_낸_참여는_둘까지_거절_답은_하루_스무_번까지() {
        let mut db = json!({ "asks": {} });
        let id = |n: usize| format!("{n:032x}");
        for n in 0..2 {
            assert_eq!(take(&mut db, &id(n), "a", 1000, 1000), Take::Make);
            db["asks"][id(n)]["answer"] = json!({ "t": "pay", "until": 1300 });
        }
        assert_eq!(take(&mut db, &id(2), "a", 1100, 1100), Take::No("unpaid"));
        assert_eq!(take(&mut db, &id(3), "b", 1100, 1100), Take::Make, "남은 상관없다");
        db["asks"][id(0)]["last"] = json!("paid|");
        assert_eq!(take(&mut db, &id(4), "a", 1200, 1200), Take::Make, "하나를 내면 된다");
        db["asks"][id(4)]["answer"] = json!({ "t": "pay", "until": 1500 });
        for n in 10..29 { assert_eq!(take(&mut db, &id(n), "a", 1210, 1210), Take::No("unpaid"), "{n}"); }
        assert_eq!(take(&mut db, &id(29), "a", 1210, 1210), Take::Mute);
        assert_eq!((db["asks"][id(29)]["told"].clone(), take(&mut db, &id(29), "a", 1210, 1210)), (json!(true), Take::Skip), "적어 두고 답하지 않는다");
        assert_eq!(take(&mut db, &id(30), "a", 1600, 1600), Take::Make, "낼 시간이 지나면 다시 된다");
    }

    #[test]
    fn 꽉_차도_새_손님을_받고_비운_참여가_되살아나지_않는다() {
        let mut m = Map::new();
        for n in 0..MAX_ASKS { m.insert(format!("{n:032x}"), json!({ "pub": "x", "at": 1000 + n as i64 / 100, "seen": 1000 + n as i64 / 100, "made": n % 2 == 0, "answer": {}, "last": if n < 10 { "sent|" } else { "" } })); }
        let mut db = json!({ "asks": m });
        assert_eq!(take(&mut db, &"f".repeat(32), "새 손님", 300_000, 300_000), Take::Make);
        let left = db["asks"].as_object().unwrap();
        assert!(left.len() <= MAX_ASKS * 9 / 10 + 1);
        assert!((0..10).all(|n| left.contains_key(&format!("{n:032x}"))), "돈이 온 주문은 남는다");
        assert!(left.contains_key(&format!("{:032x}", 20)), "안 낸 것보다 거절한 것을 먼저 비운다");
        assert_eq!(take(&mut db, &format!("{:032x}", 11), "x", 1000, 300_000), Take::Skip, "비운 것에 다시 답하지 않는다");
    }

    #[test]
    fn 깨진_기록은_옮겨_두고_지난_참여에는_다시_답하지_않는다() {
        let _lock = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let dir = crate::paths::test_fixture_root().join(format!("test-shop-chat-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::env::set_var("PLAYX_RAVEN_HOME", &dir);
        std::fs::create_dir_all(file().parent().unwrap()).unwrap();
        std::fs::write(file(), b"{\xff").unwrap();
        assert!(broken().as_str().unwrap().starts_with("shop-chat.broken-"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let copy = file().with_file_name(broken().as_str().unwrap());
            assert_eq!(std::fs::metadata(copy).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert!(!unreadable() && std::fs::read_dir(file().parent().unwrap()).unwrap().flatten().any(|f| f.file_name().to_string_lossy().contains("broken-")));
        let t = now();
        let mut two = [Take::Make, Take::Make];
        with_db(|db| two = [take(db, &"1".repeat(32), "a", t - 5, t), take(db, &"2".repeat(32), "a", t + 5, t + 5)]).unwrap();
        std::env::remove_var("PLAYX_RAVEN_HOME");
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(two, [Take::Skip, Take::Make]);
    }

    #[test]
    fn 한_사람이_쏟아도_남의_참여가_먼저_처리된다() {
        let dm = |from: &str, at: i64| Dm { id: format!("{from}{at}"), from: from.into(), to: "s".into(), at, ..Default::default() };
        let all: Vec<Dm> = (0..100).map(|n| dm("a", n)).chain([dm("b", 500), dm("b", 501)]).collect();
        let got: Vec<String> = by_turns(all.iter().map(|d| (d, json!({}))).collect()).into_iter().take(4).map(|x| x.0.id.clone()).collect();
        assert_eq!(got, ["a0", "b500", "a1", "b501"]);
        assert!(stale(&json!({ "since": 50 }), 50, 60) && !stale(&json!({ "since": 50 }), 51, 60));
        assert!(stale(&json!({}), 90_000, 0), "앞날 시각으로 줄을 막지 못한다");
    }

    #[test]
    fn 낼_돈을_거절보다_먼저_알린다() {
        let mut m = Map::new();
        for n in 0..50 { m.insert(format!("no{n:02}"), json!({ "pub": "x", "seen": n, "made": false, "told": false, "answer": { "t": "no" }, "last": "" })); }
        m.insert("pay".into(), json!({ "pub": "y", "seen": 99, "made": true, "told": false, "answer": { "t": "pay" }, "last": "" }));
        m.insert("new".into(), json!({ "pub": "y", "seen": 99, "made": true, "told": false, "answer": "", "last": "" }));
        let a = answers(&m);
        assert_eq!((a.len(), a[0].0.as_str(), a[1].0.as_str()), (1 + NO_PER_ROUND, "pay", "no00"));
        let t = 100 + KEEP_UNPAID;
        prune(&mut m, t);
        assert!(!m.contains_key("no00") && !m.contains_key("pay"));
    }

    #[test]
    fn 손님이_본_값과_다르면_주문하지_않는다() {
        let menu = json!([{ "name": "꿀", "price": 12.5, "currency": "RVN", "stock": 5, "group": { "pickup": "2027-02-01", "deadline": "2027-01-20", "min": 3 } }, { "name": "커피", "price": 1 }]);
        let ask = |name: &str, price: &str, cur: &str| json!({ "item": crate::groupbuy_pub::item_id(name), "name": name, "price": price, "cur": cur });
        assert_eq!(product(&menu, "KRW", &ask("꿀", "12.5", "RVN")), Ok(("꿀".into(), 12.5, 3)));
        assert_eq!(product(&menu, "KRW", &ask("꿀", "1", "RVN")), Err("changed"));
        assert_eq!(product(&menu, "KRW", &ask("꿀", "12.5", "KRW")), Err("changed"));
        assert_eq!(product(&menu, "KRW", &ask("커피", "1", "KRW")), Err("gone"), "공동구매가 아닌 품목");
    }

    #[test]
    fn 주문_답을_손님_쪽지로_바꾼다() {
        let addr = vectors()[2]["note"]["a"].clone();
        let id = "0123456789abcdef0123456789abcdef";
        let ok = json!({ "address": addr, "quote": { "rvn": 25.0, "expires_at": 2000 }, "fee": { "fee": 0.25 } });
        assert_eq!(answer_of(id, 21000, 200, &ok, true), vectors()[2]["note"], "낼 돈 벡터와 같다");
        assert_eq!(answer_of(id, 0, 200, &json!({ "address": "", "quote": {}, "fee": {} }), false)["why"], "other");
        for (code, v, ship, why) in [(409, json!({ "closed": true }), false, "closed"), (409, json!({}), false, "gone"), (429, json!({}), false, "busy"), (400, json!({}), true, "ship"), (503, json!({}), false, "other")] {
            assert_eq!(answer_of(id, 0, code, &v, ship)["why"], why);
        }
    }

    #[test]
    fn 상태는_바뀐_때만_알린다() {
        let o = |x: Value| { let mut b = json!({ "paid": false, "got_at": 0, "closed_at": 0, "money": 0.0, "want": 24.75, "refunded": 0.0 }); for (k, v) in x.as_object().unwrap() { b[k] = v.clone(); } b };
        let ship = json!({ "carrier": "우체국", "number": "123412341234" });
        let s = |x: Value, sh: Option<&Value>| step_of(&o(x), sh).map(|s| s.0);
        assert_eq!(s(json!({}), None), None);
        assert_eq!(s(json!({ "money": 1.0 }), None), Some("short"));
        assert_eq!(s(json!({ "money": 24.75 }), None), Some("late"));
        assert_eq!(s(json!({ "paid": true, "money": 24.75 }), None), Some("paid"));
        assert_eq!(s(json!({ "paid": true, "money": 24.75 }), Some(&ship)), Some("sent"));
        assert_eq!(s(json!({ "paid": true, "money": 24.75, "got_at": 9 }), Some(&ship)), Some("got"));
        assert_eq!(s(json!({ "paid": true, "money": 24.75, "refunded": 24.75, "closed_at": 9 }), None), Some("refund"));
        assert_eq!(s(json!({ "paid": true, "money": 24.75, "refunded": 5.0 }), None), Some("paid"), "일부 환불");
        let id = "0123456789abcdef0123456789abcdef";
        let n = |have, step| state_note(id, 1, step, have, 20, None).1;
        assert_eq!(n(3, ("paid", 5, 0)), n(19, ("paid", 5, 0)), "한 명 늘 때마다 보내지 않는다");
        assert_ne!(n(19, ("paid", 5, 0)), n(20, ("paid", 5, 0)), "다 모이면 한 번");
        assert_ne!(n(3, ("paid", 5, 0)), n(3, ("paid", 5, 2)), "일부 환불도 알린다");
        for step in ["paid", "short", "late", "sent", "got", "refund", "end"] { assert!(note_ok(&state_note(id, 1, (step, 5, 0), 3, 20, Some(&ship)).0), "{step}"); }
    }
}
