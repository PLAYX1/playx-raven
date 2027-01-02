//! 주문 서랍 — 택배 받는 곳 · 「받았어요」 · 손님 질문 (2026-12-28 대표: 레이븐볼트 사용자가 자기 가게에서
//! 결제 → 예약 → 송장 → 받기까지 끝내고, 손님이 판매자에게 물어볼 수 있게).
//!
//! 🔴 받는 곳(이름·전화·주소)과 질문은 **이 컴퓨터의 `order-desk.json` 에만** 있다. 공개 장부·릴레이·진단·라비에
//!    싣지 않는다. 손님 화면으로도 돌려주지 않는다(주문 주소는 체인에 공개되므로 열쇠가 아니다).
//! 🔴 손님이 바꾸는 일(받았어요·질문 이어 쓰기)은 주문·질문마다 만든 비밀 번호(`key`)가 맞아야 한다.
//! 🔴 오래 두지 않는다: 결제하지 않은 주문의 받는 곳은 3일, 보냈거나 받았거나 끝낸 지 90일이 지나면 받는 곳을 지운다.
//!    단, **돈이 한 푼이라도 들어온 주문은 사장이 정할 때까지 안 지운다**(지우기 전에 노드에 물어본다).
//! 결제인지 아닌지는 여기서 정하지 않는다 — `server::judge_payment` 한 곳이다.

use serde_json::{json, Value};
use std::sync::Mutex;

const DAY: i64 = 86_400;
const UNPAID_KEEP: i64 = 3 * DAY;
const SHIPPED_KEEP: i64 = 90 * DAY;
const ASK_KEEP: i64 = 90 * DAY;
const MAX_ASKS: usize = 500;
const MAX_MSGS: usize = 40;
const MAX_TEXT: usize = 500;
/// 한 접속(IP)마다. 한 사람이 도배해도 다른 손님 질문은 막히지 않는다.
const ASKS_PER_MIN: usize = 5;
const ASKS_PER_DAY: usize = 40;

static LOCK: Mutex<()> = Mutex::new(());
static ASK_TIMES: Mutex<Vec<(String, i64)>> = Mutex::new(Vec::new());

fn file() -> std::path::PathBuf {
    crate::paths::app_file("order-desk.json")
}

fn empty() -> Value {
    json!({ "orders": {}, "asks": [], "next_id": 1 })
}

/// 없으면 빈 서랍. 🔴 깨졌으면 지우지 않고 옆으로 옮겨 둔 뒤 새로 시작하고, 사장 화면에 알린다(장사를 멈추지 않는다).
fn load() -> Result<Value, String> {
    match std::fs::read_to_string(file()) {
        Ok(t) => match serde_json::from_str::<Value>(&t).ok().filter(Value::is_object) {
            Some(v) => Ok(v),
            None => {
                let aside = file().with_extension(format!("json.corrupt-{:08x}", rand::random::<u32>()));
                std::fs::rename(file(), &aside).map_err(|_| "주문 서랍 파일을 읽지 못했어요.".to_string())?;
                let mut db = empty();
                db["broken"] = json!(aside.file_name().and_then(|n| n.to_str()).unwrap_or(""));
                save(&db)?;
                Ok(db)
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(empty()),
        Err(_) => Err("주문 서랍 파일을 읽지 못했어요.".into()),
    }
}

fn save(v: &Value) -> Result<(), String> {
    let p = file();
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|_| "주문 서랍을 저장하지 못했어요.".to_string())?;
    }
    crate::ai::write_private(&p, &serde_json::to_vec(v).unwrap_or_default()).map_err(|_| "주문 서랍을 저장하지 못했어요.".to_string())
}

fn with_db<T>(f: impl FnOnce(&mut Value) -> Result<T, String>) -> Result<T, String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut db = load()?;
    let out = f(&mut db)?;
    save(&db)?;
    Ok(out)
}

fn token() -> String {
    hex::encode(rand::random::<[u8; 16]>())
}

/// 길이가 같을 때 끝까지 견준다(어디서 틀렸는지 시간으로 새지 않게).
fn same_key(stored: &Value, given: &str) -> bool {
    let Some(s) = stored.as_str() else { return false };
    s.len() == 32 && s.len() == given.len() && s.bytes().zip(given.bytes()).fold(0u8, |d, (a, b)| d | (a ^ b)) == 0
}

// ── 받는 곳 ───────────────────────────────────────────────────────────

fn one_line(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 손님이 적은 받는 곳을 바로잡는다. 틀리면 손님에게 보일 말.
pub fn clean_ship(raw: &Value) -> Result<Value, String> {
    let (name, phone, address, memo, refund) = (one_line(raw, "name"), one_line(raw, "phone"), one_line(raw, "address"), one_line(raw, "memo"), one_line(raw, "refund"));
    let n = |s: &str| s.chars().count();
    if [&name, &phone, &address, &memo].iter().any(|s| s.chars().any(char::is_control)) {
        return Err("받는 곳에 쓸 수 없는 글자가 있어요.".into());
    }
    if !(1..=40).contains(&n(&name)) {
        return Err("받는 분 이름을 적어 주세요.".into());
    }
    let digits = phone.chars().filter(char::is_ascii_digit).count();
    if !(8..=15).contains(&digits) || n(&phone) > 24 || !phone.chars().all(|c| c.is_ascii_digit() || "+-() ".contains(c)) {
        return Err("받는 분 전화번호를 확인해 주세요.".into());
    }
    if !(5..=200).contains(&n(&address)) {
        return Err("받는 주소를 끝까지 적어 주세요.".into());
    }
    if n(&memo) > 100 {
        return Err("배송 메모는 100자까지 적을 수 있어요.".into());
    }
    if !refund.is_empty() && !cfg!(feature = "regtest-harness") && !crate::devfee::looks_like_address(&refund) {
        return Err("환불받을 RVN 주소를 확인해 주세요. R 로 시작해요. 모르면 비워 두세요.".into());
    }
    if raw.get("agree").and_then(Value::as_bool) != Some(true) {
        return Err("받는 곳을 판매자에게 전하는 데 동의해 주세요.".into());
    }
    Ok(json!({ "name": name, "phone": phone, "address": address, "memo": memo, "refund": refund }))
}

/// 부칠 물건이 있나 — 이용권·예약은 부칠 것이 없다.
fn has_goods(menu: &Value, items: &Value) -> bool {
    items.as_array().is_some_and(|l| {
        l.iter().any(|it| {
            let row = menu.as_array().and_then(|m| m.iter().find(|x| x["name"] == it["name"]));
            let kind = row.and_then(|x| x["kind"].as_str()).unwrap_or("");
            let n = |k: &str| row.and_then(|x| x[k].as_f64()).unwrap_or(0.0);
            // 옛 메뉴에는 kind 가 없는 이용권·예약이 있다 — 기간·시간 칸으로도 본다.
            kind != "pass" && kind != "book" && n("pass_days") <= 0.0 && n("pass_months") <= 0.0 && n("minutes") <= 0.0
        })
    })
}

/// 이 주문의 받는 곳. 택배로 받겠다고 했거나 이 가게가 택배만 하면 꼭 있어야 한다. 가게에서 받으면 None.
pub fn ship_for_order(shop: &Value, items: &Value, raw: Option<&Value>) -> Result<Option<Value>, String> {
    let menu = shop.get("menu").cloned().unwrap_or(Value::Null);
    if !has_goods(&menu, items) {
        return Ok(None);
    }
    let courier = shop.get("delivery").and_then(Value::as_bool) == Some(true);
    let store = shop.get("pickup").and_then(Value::as_bool) != Some(false) || !courier;
    match raw.filter(|v| !v.is_null()) {
        Some(_) if !courier => Err("이 가게는 택배를 보내지 않아요. 가게에서 받아 주세요.".into()),
        Some(v) => clean_ship(v).map(Some),
        None if !store => Err("택배 받는 곳을 적어 주세요. 적는 칸이 안 보이면 새로고침해 주세요.".into()),
        None => Ok(None),
    }
}

// ── 주문 ──────────────────────────────────────────────────────────────

fn order_add(db: &mut Value, order: &str, items: &Value, ship: Option<Value>, now: i64) -> String {
    let key = token();
    if !db["orders"].is_object() {
        db["orders"] = json!({});
    }
    db["orders"][order] = json!({ "key": key, "at": now, "items": items, "ship": ship, "paid": false, "got_at": 0, "closed_at": 0, "money": 0.0, "want": 0.0 });
    key
}

/// 보관 기간이 지난 받는 곳·질문을 지운다. 돈이 안 들어온 주문은 여기서 지우지 않고 `unpaid_old` 로 넘긴다.
fn purge(db: &mut Value, shipped: &std::collections::HashMap<String, i64>, now: i64) {
    if let Some(m) = db["orders"].as_object_mut() {
        for (a, o) in m.iter_mut() {
            let end = [o["got_at"].as_i64().unwrap_or(0), o["closed_at"].as_i64().unwrap_or(0), shipped.get(a).copied().unwrap_or(0)].into_iter().max().unwrap_or(0);
            if end > 0 && now - end >= SHIPPED_KEEP {
                o["ship"] = Value::Null;
                o["over"] = json!(true);
            }
        }
        // 오래된 주문은 비밀 번호만 남긴다 — 줄째 지우면 주소만 아는 사람에게 송장·이용권이 보인다.
        for o in m.values_mut().filter(|o| o["over"] == true && o["items"].is_array() && now - o["at"].as_i64().unwrap_or(0) >= 2 * SHIPPED_KEEP) {
            *o = json!({ "key": o["key"], "at": o["at"], "paid": o["paid"], "closed_at": o["closed_at"], "over": true });
        }
        m.retain(|_, o| !(o["over"] == true && now - o["at"].as_i64().unwrap_or(0) >= 8 * SHIPPED_KEEP));
    }
    if let Some(a) = db["asks"].as_array_mut() {
        a.retain(|q| now - q["last"].as_i64().unwrap_or(0) < ASK_KEEP);
    }
}

fn unpaid_old(db: &Value, now: i64) -> Vec<String> {
    db["orders"].as_object().map(|m| {
        m.iter().filter(|(_, o)| o["paid"] != true && o["money"].as_f64().unwrap_or(0.0) <= 0.0 && now - o["at"].as_i64().unwrap_or(0) >= UNPAID_KEEP)
            .map(|(a, _)| a.clone()).collect()
    }).unwrap_or_default()
}

fn order_at(order: &str) -> i64 {
    load().ok().and_then(|db| db["orders"][order]["at"].as_i64()).unwrap_or(i64::MAX / 2)
}

/// 깨져서 옮겨 둔 파일에도 받는 곳이 들어 있다. 90일이 지나면 지운다.
fn drop_old_corrupt(now: i64) {
    let f = file();
    let (Some(dir), Some(name)) = (f.parent(), f.file_name().and_then(|n| n.to_str())) else { return };
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .is_some_and(|d| now - d.as_secs() as i64 >= SHIPPED_KEEP);
        if old && e.file_name().to_str().is_some_and(|n| n.starts_with(&format!("{name}.corrupt-")) || n.starts_with("order-desk.json.corrupt-") || n.starts_with("groupbuy.json.corrupt-")) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// 1시간마다(`server::order_clock`). 안 낸 주문은 노드에 「정말 0 인가」를 물어본 것만 지운다. 노드가 답을 못 하면 남긴다.
pub async fn housekeep(now: i64) {
    drop_old_corrupt(now);
    let shipped = crate::groupbuy::ship_times();
    let Ok(old) = with_db(|db| {
        purge(db, &shipped, now);
        Ok(unpaid_old(db, now))
    }) else { return };
    let mut empty_orders = Vec::new();
    for a in old.into_iter().take(500) {
        match crate::raven::call_rpc_detailed("getreceivedbyaddress", json!([a, 0])).await {
            Ok(v) => match v.as_f64() {
                Some(got) if got > 0.0 => note_money(&a, got, 0.0),
                Some(_) => empty_orders.push(a),
                None => {}
            },
            // 노드가 이 주소를 모른다(지갑을 바꿈). 90일이 지났으면 지운다.
            Err(e) if e.code.is_some_and(|c| (-8..=-1).contains(&c)) => {
                if now - order_at(&a) >= SHIPPED_KEEP { empty_orders.push(a); }
            }
            Err(_) => break,
        }
    }
    if !empty_orders.is_empty() {
        let _ = with_db(|db| {
            if let Some(m) = db["orders"].as_object_mut() {
                m.retain(|a, o| !(empty_orders.contains(a) && o["paid"] != true && o["money"].as_f64().unwrap_or(0.0) <= 0.0));
            }
            Ok(())
        });
    }
}

/// 돈은 왔는데 모자라거나 늦은 주문 — 사장이 정하게 적어 둔다. 바뀐 것이 있을 때만 쓴다.
pub fn note_money(order: &str, got: f64, want: f64) {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(mut db) = load() else { return };
    let Some(o) = db["orders"].as_object_mut().and_then(|m| m.get_mut(order)) else { return };
    // 받은 돈은 줄지 않는다. 짧은 확인(최근 100줄)이 나눠 낸 돈의 앞부분을 못 보면 적게 보일 뿐이다.
    let got = got.max(o["money"].as_f64().unwrap_or(0.0));
    if o["paid"] == true || (o["money"].as_f64() == Some(got) && (want <= 0.0 || o["want"].as_f64() == Some(want))) {
        return;
    }
    // 목록에서 내린 뒤 돈이 더 왔으면 다시 올린다.
    if got > o["money"].as_f64().unwrap_or(0.0) + 1e-8 {
        o["closed_at"] = json!(0);
    }
    o["money"] = json!(got);
    if want > 0.0 {
        o["want"] = json!(want);
    }
    if let Err(e) = save(&db) {
        eprintln!("[order_desk] {e}");
    }
}

/// 자리나 물건이 다른 손님에게 가서 사장이 정해야 하는 주문. 나중에 물건을 채워도 저절로 팔리지 않는다.
pub fn leave_to_owner(order: &str) {
    let r = with_db(|db| {
        if let Some(o) = db["orders"].as_object_mut().and_then(|m| m.get_mut(order)) {
            o["ask"] = json!(true);
        }
        Ok(())
    });
    if let Err(e) = r {
        eprintln!("[order_desk] {e}");
    }
}
pub fn left_to_owner(order: &str) -> bool {
    load().ok().is_some_and(|db| db["orders"][order]["ask"] == true)
}

/// 이 주문에서 이미 돌려준 돈.
pub fn refunded(order: &str) -> f64 {
    load().ok().and_then(|db| db["orders"][order]["refunded"].as_f64()).unwrap_or(0.0)
}

/// 환불을 **보낸 뒤** 적는다. 받은 돈을 다 돌려줬으면 목록에서 내린다(일부 환불은 그대로 둔다).
/// 결제가 끝난 뒤 같은 주소로 더 들어온 돈까지 센다. 안 그러면 「한 번 더 온 돈」을 돌려준 것이 판 값을 돌려준 것으로 보인다.
pub fn note_received(order: &str, got: f64) {
    if !got.is_finite() || got <= 0.0 {
        return;
    }
    let _ = with_db(|db| {
        if let Some(o) = db["orders"].as_object_mut().and_then(|m| m.get_mut(order)) {
            if got > o["money"].as_f64().unwrap_or(0.0) {
                o["money"] = json!(got);
            }
        }
        Ok(())
    });
}

pub fn note_refund(order: &str, rvn: f64) {
    let r = with_db(|db| {
        if let Some(o) = db["orders"].as_object_mut().and_then(|m| m.get_mut(order)) {
            let back = o["refunded"].as_f64().unwrap_or(0.0) + rvn;
            o["refunded"] = json!((back * 1e8).round() / 1e8);
            let got = o["money"].as_f64().unwrap_or(0.0);
            if got > 0.0 && back + 1e-8 >= got {
                o["closed_at"] = json!(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0));
            }
        }
        Ok(())
    });
    if let Err(e) = r {
        eprintln!("[order_desk] {e}");
    }
}

/// 이 주문으로 들어온 RVN 과 지금까지 돌려준 RVN. 서랍에 없으면 0.
pub fn money_of(order: &str) -> (f64, f64) {
    load().map(|db| (db["orders"][order]["money"].as_f64().unwrap_or(0.0), db["orders"][order]["refunded"].as_f64().unwrap_or(0.0))).unwrap_or((0.0, 0.0))
}

pub fn money_orders() -> std::collections::HashSet<String> {
    load().ok().and_then(|db| db["orders"].as_object().map(|m| {
        m.iter().filter(|(_, o)| o["paid"] != true && o["closed_at"].as_i64().unwrap_or(0) == 0 && o["money"].as_f64().unwrap_or(0.0) > 0.0).map(|(a, _)| a.clone()).collect()
    })).unwrap_or_default()
}

pub fn has_money(order: &str) -> bool {
    money_orders().contains(order)
}

/// 이 주문의 송장·이용권을 보여도 되나. 서랍에 없는 옛 주문은 예전처럼 주소만으로 본다.
pub fn may_see(order: &str, key: &str) -> bool {
    match load() {
        Ok(db) => db["orders"].get(order).is_none_or(|o| same_key(&o["key"], key)),
        Err(_) => false,
    }
}

/// 끝난 주문(전달 완료·환불·사장이 내림). 보낼 곳에서 빠지고 90일 뒤 받는 곳이 지워진다.
pub fn close(order: &str) {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let r = with_db(|db| {
        if let Some(o) = db["orders"].as_object_mut().and_then(|m| m.get_mut(order)) {
            if o["closed_at"].as_i64().unwrap_or(0) == 0 {
                o["closed_at"] = json!(now);
            }
        }
        Ok(())
    });
    if let Err(e) = r {
        eprintln!("[order_desk] {e}");
    }
}

/// 손님이 받았다고 눌렀다. 결제됐고, 판매자가 보냈거나 「나옴」으로 둔 주문만.
fn got(db: &mut Value, order: &str, key: &str, handed: bool, now: i64) -> Result<bool, String> {
    let no = || "그런 주문이 없어요.".to_string();
    let o = db["orders"].as_object_mut().and_then(|m| m.get_mut(order)).ok_or_else(no)?;
    if !same_key(&o["key"], key) {
        return Err(no());
    }
    if o["got_at"].as_i64().unwrap_or(0) > 0 {
        return Ok(false);
    }
    if o["paid"] != true || !handed {
        return Err("판매자가 보낸 뒤에 누를 수 있어요.".into());
    }
    o["got_at"] = json!(now);
    Ok(true)
}

/// 손님이 주문할 때 적어 준 환불 주소(거래소에서 보낸 돈은 보낸 주소로 돌려주면 사라질 수 있다).
pub fn refund_to(order: &str) -> Option<String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load().ok()?["orders"][order]["ship"]["refund"].as_str().filter(|a| !a.is_empty()).map(str::to_string)
}

pub fn public_order_add(order: &str, items: &Value, ship: Option<Value>, now: i64) -> Result<String, String> {
    with_db(|db| Ok(order_add(db, order, items, ship, now)))
}

pub fn mark_paid(order: &str, got: f64) {
    let r = with_db(|db| {
        if let Some(o) = db["orders"].as_object_mut().and_then(|m| m.get_mut(order)) {
            o["paid"] = json!(true);
            o["money"] = json!(got + o["refunded"].as_f64().unwrap_or(0.0));
        }
        Ok(())
    });
    if let Err(e) = r {
        eprintln!("[order_desk] {e}");
    }
}

/// 가게 대화가 손님에게 알릴 것(`shop_chat.rs`). 받는 곳은 넘기지 않는다. 없는 주문이면 None.
pub(crate) fn chat_view(order: &str) -> Option<Value> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let db = load().ok()?;
    let o = db["orders"].get(order)?;
    Some(json!({ "key": o["key"], "paid": o["paid"], "got_at": o["got_at"], "closed_at": o["closed_at"], "money": o["money"], "want": o["want"], "refunded": o["refunded"] }))
}

/// 위와 같은 것을 모든 주문에 대해 한 번에(주문 주소 → 내용). 못 읽으면 빈 것.
pub(crate) fn chat_views() -> Value {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let db = load().unwrap_or_else(|_| empty());
    Value::Object(db["orders"].as_object().into_iter().flatten().map(|(a, o)| (a.clone(), json!({ "paid": o["paid"], "got_at": o["got_at"], "closed_at": o["closed_at"], "money": o["money"], "want": o["want"], "refunded": o["refunded"] }))).collect())
}

pub fn public_got(order: &str, key: &str, handed: bool, now: i64) -> Result<bool, String> {
    with_db(|db| got(db, order, key, handed, now))
}

// ── 질문 ──────────────────────────────────────────────────────────────

fn clean_text(s: &str) -> Result<String, String> {
    let t: String = s.trim().chars().filter(|c| *c == '\n' || !c.is_control()).collect();
    match t.chars().count() {
        0 => Err("내용을 적어 주세요.".into()),
        n if n > MAX_TEXT => Err("한 번에 500자까지 적을 수 있어요.".into()),
        _ => Ok(t),
    }
}

/// 새 질문이거나(id 없음) 하던 질문에 이어 쓰기(id + key).
fn ask(db: &mut Value, item: &str, text: &str, prev: Option<(i64, &str)>, now: i64) -> Result<Value, String> {
    let text = clean_text(text)?;
    if !db["asks"].is_array() {
        db["asks"] = json!([]);
    }
    let next = db["next_id"].as_i64().unwrap_or(1).max(1);
    let list = db["asks"].as_array_mut().unwrap();
    let msg = json!({ "who": "c", "text": text, "at": now });
    if let Some((id, key)) = prev {
        let q = list.iter_mut().find(|q| q["id"] == id && same_key(&q["key"], key)).ok_or("그런 질문이 없어요.")?;
        let msgs = q["msgs"].as_array_mut().ok_or("그런 질문이 없어요.")?;
        if msgs.len() >= MAX_MSGS {
            return Err("이 질문은 길어졌어요. 새 질문으로 남겨 주세요.".into());
        }
        msgs.push(msg);
        q["last"] = json!(now);
        q["open"] = json!(true);
        return Ok(json!({ "id": id, "key": key }));
    }
    if list.len() >= MAX_ASKS {
        // 답이 끝난 것 중 가장 오래된 것을 내보낸다. 답 안 한 질문은 지우지 않는다.
        let old = list.iter().enumerate().filter(|(_, q)| q["open"] != true).min_by_key(|(_, q)| q["last"].as_i64().unwrap_or(0)).map(|(i, _)| i);
        match old {
            Some(i) => { list.remove(i); }
            None => return Err("질문이 너무 많이 밀려 있어요. 잠시 뒤에 다시 남겨 주세요.".into()),
        }
    }
    let key = token();
    let item: String = item.trim().chars().filter(|c| !c.is_control()).take(80).collect();
    list.push(json!({ "id": next, "key": key, "item": item, "at": now, "last": now, "open": true, "msgs": [msg] }));
    db["next_id"] = json!(next + 1);
    Ok(json!({ "id": next, "key": key }))
}

fn answer(db: &mut Value, id: i64, text: &str, now: i64) -> Result<(), String> {
    let text = clean_text(text)?;
    let q = db["asks"].as_array_mut().and_then(|l| l.iter_mut().find(|q| q["id"] == id)).ok_or("그런 질문이 없어요.")?;
    q["msgs"].as_array_mut().ok_or("그런 질문이 없어요.")?.push(json!({ "who": "s", "text": text, "at": now }));
    q["last"] = json!(now);
    q["open"] = json!(false);
    Ok(())
}

pub fn public_ask(who: &str, item: &str, text: &str, prev: Option<(i64, &str)>, now: i64) -> Result<Value, String> {
    clean_text(text)?;
    {
        let mut t = ASK_TIMES.lock().unwrap_or_else(|e| e.into_inner());
        t.retain(|(_, x)| now - x < DAY);
        let mine = t.iter().filter(|(w, _)| w == who);
        if mine.clone().filter(|(_, x)| now - x < 60).count() >= ASKS_PER_MIN || mine.count() >= ASKS_PER_DAY {
            return Err("질문을 너무 자주 보냈어요. 잠시 뒤에 다시 남겨 주세요.".into());
        }
    }
    let out = with_db(|db| ask(db, item, text, prev, now))?;
    ASK_TIMES.lock().unwrap_or_else(|e| e.into_inner()).push((who.to_string(), now));
    Ok(out)
}

pub fn public_ask_view(id: i64, key: &str) -> Option<Value> {
    let db = load().ok()?;
    let q = db["asks"].as_array()?.iter().find(|q| q["id"] == id && same_key(&q["key"], key))?;
    Some(json!({ "id": id, "item": q["item"], "msgs": q["msgs"] }))
}

// ── 판매자 화면(이 컴퓨터) ──────────────────────────────────────────────

/// 돈이 온 주문과 질문. 손님 비밀 번호는 화면에도 내보내지 않는다.
/// - `orders` = 결제된 택배 주문 · `check` = 모자라거나 늦게 온 돈(사장이 정할 것).
fn desk_view(db: &Value, ship_of: impl Fn(&str) -> Option<Value>) -> Value {
    let open = |o: &Value| o["closed_at"].as_i64().unwrap_or(0) == 0;
    let all = || db["orders"].as_object().into_iter().flatten();
    let mut orders: Vec<Value> = all().filter(|(_, o)| o["paid"] == true && !o["ship"].is_null())
        .map(|(a, o)| (o, json!({ "order": a, "at": o["at"], "items": o["items"], "ship": o["ship"], "got_at": o["got_at"], "sent": ship_of(a) })))
        .filter(|(o, v)| open(o) || !v["sent"].is_null()).map(|(_, v)| v).collect();
    // 아직 안 보낸 것 먼저, 그 안에서는 먼저 산 사람 먼저.
    orders.sort_by_key(|o| (!o["sent"].is_null(), o["at"].as_i64().unwrap_or(0)));
    let mut check: Vec<Value> = all().filter(|(_, o)| o["paid"] != true && open(o) && o["money"].as_f64().unwrap_or(0.0) > 0.0)
        .map(|(a, o)| {
            let (got, want) = (o["money"].as_f64().unwrap_or(0.0) - o["refunded"].as_f64().unwrap_or(0.0), o["want"].as_f64().unwrap_or(0.0));
            json!({ "order": a, "at": o["at"], "items": o["items"], "ship": o["ship"], "got": got, "want": want, "short": want > 0.0 && got + 1e-8 < want, "gone": o["ask"] == true })
        }).collect();
    check.sort_by_key(|o| o["at"].as_i64().unwrap_or(0));
    let mut asks: Vec<Value> = db["asks"].as_array().map(|l| {
        l.iter().map(|q| json!({ "id": q["id"], "item": q["item"], "last": q["last"], "open": q["open"], "msgs": q["msgs"] })).collect()
    }).unwrap_or_default();
    asks.sort_by_key(|q| (q["open"] != true, -q["last"].as_i64().unwrap_or(0)));
    json!({ "orders": orders, "check": check, "asks": asks, "broken": if db["broken"].is_null() { crate::groupbuy::broken() } else { db["broken"].clone() }, "carriers": crate::groupbuy::CARRIERS })
}

#[tauri::command(async)]
pub fn od_list(state: tauri::State<'_, crate::server::ServerState>) -> Result<Value, String> {
    let mut v = desk_for(&state)?;
    v["chats"] = crate::shop_chat::chats();
    v["chat_broken"] = crate::shop_chat::broken();
    Ok(v)
}

pub(crate) fn desk_for(state: &crate::server::ServerState) -> Result<Value, String> {
    // 결제 표시를 적기 직전에 앱이 꺼졌을 때를 맞춘다. 주문 상태만 본다(매출 장부만 보면 모자란 돈도 결제가 된다).
    let paid = crate::server::paid_orders(state);
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut db = load()?;
    let mut changed = false;
    if let Some(m) = db["orders"].as_object_mut() {
        for (a, o) in m.iter_mut() {
            if o["paid"] != true && paid.contains(a) {
                o["paid"] = json!(true);
                changed = true;
            }
        }
    }
    if changed {
        save(&db)?;
    }
    Ok(desk_view(&db, crate::groupbuy::public_ship))
}

#[tauri::command(async)]
pub fn od_ship(order: String, carrier: String, number: String, now_unix: i64) -> Result<Value, String> {
    crate::groupbuy::gb_ship_set(order, carrier, number, now_unix)
}

#[derive(serde::Deserialize, Clone)]
pub struct ShipRow { pub order: String, pub carrier: String, pub number: String }

/// 보낼 곳에 있는 주문인가 — 돈이 확인됐고, 택배 받는 곳이 있고, 목록에서 내리지 않았다.
fn may_ship(db: &Value, order: &str) -> bool {
    db["orders"].get(order).is_some_and(|o| o["paid"] == true && !o["ship"].is_null() && o["closed_at"].as_i64().unwrap_or(0) == 0)
}

/// 송장 여러 장(엑셀·붙여 넣기·폰으로 찍기). 이미 보낸 주문은 덮어쓰지 않는다 — 고치기는 한 건씩.
pub fn ship_many(rows: Vec<ShipRow>, now: i64) -> Result<Value, String> {
    if rows.is_empty() || rows.len() > 500 {
        return Err("송장은 한 번에 1건에서 500건까지 넣을 수 있어요.".into());
    }
    let db = { let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner()); load()? };
    let mut seen = std::collections::HashSet::new();
    let (mut good, mut failed) = (Vec::new(), Vec::new());
    for r in rows {
        let order = r.order.trim().to_string();
        let why = if !may_ship(&db, &order) { Some("보낼 곳에 없는 주문이에요.") }
            else if !crate::groupbuy::CARRIERS.contains(&r.carrier.trim()) { Some("택배사를 골라 주세요.") }
            else if !seen.insert(order.clone()) { Some("같은 주문이 두 번 들어 있어요.") }
            else { None };
        match why {
            Some(w) => failed.push(json!({ "order": order, "why": w })),
            None => good.push((order, r.carrier, r.number)),
        }
    }
    let mut done = Vec::new();
    if !good.is_empty() {
        for ((order, ..), r) in good.iter().zip(crate::groupbuy::ship_set_many(&good, now)?) {
            match r { Ok(()) => done.push(json!(order)), Err(w) => failed.push(json!({ "order": order, "why": w })) }
        }
    }
    Ok(json!({ "done": done, "failed": failed }))
}

#[tauri::command(async)]
pub fn od_ship_many(rows: Vec<ShipRow>, now_unix: i64) -> Result<Value, String> {
    ship_many(rows, now_unix)
}

#[tauri::command(async)]
pub fn od_close(order: String) -> Result<(), String> {
    close(&order);
    Ok(())
}

/// 질문을 한꺼번에 지운다(도배를 받았을 때).
#[tauri::command(async)]
pub fn od_ask_clear() -> Result<(), String> {
    with_db(|db| {
        db["asks"] = json!([]);
        Ok(())
    })
}

#[tauri::command(async)]
pub fn od_answer(id: i64, text: String, now_unix: i64) -> Result<(), String> {
    with_db(|db| answer(db, id, &text, now_unix))
}

/// 도배·욕설 질문을 지운다.
#[tauri::command(async)]
pub fn od_ask_delete(id: i64) -> Result<(), String> {
    with_db(|db| {
        if let Some(l) = db["asks"].as_array_mut() {
            l.retain(|q| q["id"] != id);
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestHome { dir: std::path::PathBuf, _lock: std::sync::MutexGuard<'static, ()> }
    impl TestHome {
        fn new() -> Self {
            let lock = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());
            let dir = crate::paths::test_fixture_root().join(format!("test-order-desk-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            std::env::set_var("PLAYX_RAVEN_HOME", &dir);
            Self { dir, _lock: lock }
        }
    }
    impl Drop for TestHome {
        fn drop(&mut self) {
            std::env::remove_var("PLAYX_RAVEN_HOME");
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn 송장_여러_장은_보낼_곳에만_한_번씩_들어간다() {
        let _h = TestHome::new();
        with_db(|db| {
            db["orders"] = json!({
                "Ra": { "paid": true, "ship": { "name": "가" }, "items": [] }, "Rb": { "paid": true, "ship": { "name": "나" }, "items": [] },
                "Rc": { "paid": false, "ship": { "name": "다" }, "items": [] }, "Rd": { "paid": true, "ship": null, "items": [] },
                "Re": { "paid": true, "ship": { "name": "마" }, "items": [], "closed_at": 5 } });
            Ok(())
        }).unwrap();
        let row = |o: &str, c: &str, n: &str| ShipRow { order: o.into(), carrier: c.into(), number: n.into() };
        let v = ship_many(vec![row("Ra", "우체국", "6012-3456-78901"), row("Ra", "우체국", "111122223333"), row("Rb", "우체국", "12"), row("Rc", "우체국", "111122223333"),
            row("Rd", "우체국", "111122223333"), row("Re", "우체국", "111122223333"), row("없음", "우체국", "111122223333")], 9).unwrap();
        assert_eq!(v["done"], json!(["Ra"]));
        assert_eq!(v["failed"].as_array().unwrap().len(), 6);
        assert_eq!(crate::groupbuy::public_ship("Ra").unwrap()["number"], "6012345678901");
        assert!(crate::groupbuy::public_ship("Rb").is_none());
        let again = ship_many(vec![row("Ra", "한진택배", "999988887777"), row("Rb", "아무 택배", "999988887777")], 10).unwrap();
        assert_eq!(again["done"], json!([]), "이미 보낸 것은 덮어쓰지 않고, 모르는 택배사는 안 받는다");
        assert_eq!(crate::groupbuy::public_ship("Ra").unwrap()["carrier"], "우체국");
        let old = ship_many(vec![row("Rb", "우체국", "6012-3456-78901")], 11).unwrap();
        assert_eq!((&old["done"], old["failed"][0]["why"].as_str().unwrap()), (&json!([]), "이미 다른 주문에 넣은 송장번호예요."));
        with_db(|db| { db["orders"]["Rf"] = json!({ "paid": true, "ship": { "name": "나" }, "items": [] }); Ok(()) }).unwrap();
        let one_box = ship_many(vec![row("Rb", "우체국", "7012345678901"), row("Rf", "우체국", "7012345678901")], 12).unwrap();
        assert_eq!(one_box["done"], json!(["Rb", "Rf"]), "같이 넣은 한 상자는 된다");
        // 깨진 공동구매 파일은 덮어쓰지 않고 옆에 남긴다.
        let gb = crate::paths::app_file("groupbuy.json");
        let cut = &"{\"paid\":\"깨짐".as_bytes()[..13]; // 한글 중간에서 잘린 파일
        assert!(std::str::from_utf8(cut).is_err());
        std::fs::write(&gb, cut).unwrap();
        assert_eq!(ship_many(vec![row("Rb", "우체국", "7012345678902")], 13).unwrap()["done"], json!(["Rb"]));
        let name = crate::groupbuy::broken().as_str().unwrap().to_string();
        assert_eq!(std::fs::read(gb.with_file_name(name)).unwrap(), cut);
        assert!(ship_many(vec![], 1).is_err() && ship_many(vec![row("Rb", "우체국", "111122223333"); 501], 1).is_err());
    }

    fn place() -> Value {
        json!({ "name": " 홍길동 ", "phone": "010-0000-0000", "address": "시험시 시험로 1,\n 101호", "memo": "", "agree": true })
    }
    fn shop(pickup: bool, delivery: bool) -> Value {
        json!({ "pickup": pickup, "delivery": delivery, "menu": [{ "name": "귤", "price": 1 }, { "name": "한달권", "price": 1, "kind": "pass" }] })
    }

    #[test]
    fn 받는_곳은_빠진_칸과_동의를_본다() {
        let ok = clean_ship(&place()).unwrap();
        assert_eq!(ok["name"], "홍길동");
        assert_eq!(ok["address"], "시험시 시험로 1, 101호");
        assert!(ok.get("agree").is_none());
        for (k, v) in [("name", json!("")), ("phone", json!("12")), ("phone", json!("010-0000-0000<b>")), ("address", json!("집")), ("agree", json!(false)), ("memo", json!("가".repeat(101)))] {
            let mut p = place();
            p[k] = v;
            assert!(clean_ship(&p).is_err(), "{k}");
        }
    }

    #[test]
    fn 택배만_하는_가게는_받는_곳이_꼭_있어야_한다() {
        let goods = json!([{ "name": "귤", "qty": 1 }]);
        let pass = json!([{ "name": "한달권", "qty": 1 }]);
        assert!(ship_for_order(&shop(false, true), &goods, None).is_err());
        assert!(ship_for_order(&shop(true, true), &goods, None).unwrap().is_none());
        assert!(ship_for_order(&shop(true, true), &goods, Some(&place())).unwrap().is_some());
        assert!(ship_for_order(&shop(true, false), &goods, Some(&place())).is_err());
        assert!(ship_for_order(&shop(false, false), &goods, None).unwrap().is_none());
        assert!(ship_for_order(&shop(false, true), &pass, None).unwrap().is_none());
    }

    #[test]
    fn 받았어요는_비밀_번호가_맞고_보낸_뒤에만_된다() {
        let mut db = empty();
        let k = order_add(&mut db, "Rorder", &json!([]), None, 100);
        assert!(got(&mut db, "Rorder", &k, true, 200).is_err(), "결제 전");
        db["orders"]["Rorder"]["paid"] = json!(true);
        assert!(got(&mut db, "Rorder", &k, false, 200).is_err(), "보내기 전");
        assert!(got(&mut db, "Rorder", "", true, 200).is_err());
        assert!(got(&mut db, "Rorder", &"0".repeat(32), true, 200).is_err());
        assert!(got(&mut db, "Rother", &k, true, 200).is_err());
        assert_eq!(got(&mut db, "Rorder", &k, true, 200), Ok(true));
        assert_eq!(got(&mut db, "Rorder", &k, true, 300), Ok(false), "두 번 눌러도 처음 시각 그대로");
        assert_eq!(db["orders"]["Rorder"]["got_at"], 200);
    }

    #[test]
    fn 오래된_받는_곳은_지우되_돈이_온_주문은_남긴다() {
        let mut db = empty();
        for a in ["unpaid", "money", "sent", "closed", "waiting"] {
            order_add(&mut db, a, &json!([]), Some(json!({ "name": "가" })), 0);
            db["orders"][a]["paid"] = json!(a != "unpaid" && a != "money");
        }
        db["orders"]["money"]["money"] = json!(0.5);
        db["orders"]["closed"]["closed_at"] = json!(DAY);
        let shipped = std::collections::HashMap::from([("sent".to_string(), DAY)]);
        assert_eq!(unpaid_old(&db, 2 * DAY), Vec::<String>::new());
        assert_eq!(unpaid_old(&db, 4 * DAY), vec!["unpaid".to_string()]);
        purge(&mut db, &shipped, 4 * DAY);
        assert!(["unpaid", "money", "sent", "closed", "waiting"].iter().all(|a| !db["orders"][*a]["ship"].is_null()));
        purge(&mut db, &shipped, 92 * DAY);
        assert!(db["orders"]["sent"]["ship"].is_null() && db["orders"]["closed"]["ship"].is_null());
        assert!(!db["orders"]["waiting"]["ship"].is_null() && !db["orders"]["money"]["ship"].is_null());
    }

    #[test]
    fn 모자란_돈은_보낼_곳이_아니라_확인할_곳에_뜬다() {
        let mut db = empty();
        order_add(&mut db, "Rshort", &json!([]), Some(json!({ "name": "가" })), 1);
        db["orders"]["Rshort"]["money"] = json!(0.01);
        db["orders"]["Rshort"]["want"] = json!(100.0);
        let v = desk_view(&db, |_| None);
        assert!(v["orders"].as_array().unwrap().is_empty());
        assert_eq!((v["check"][0]["short"].clone(), v["check"][0]["got"].clone()), (json!(true), json!(0.01)));
        db["orders"]["Rshort"]["closed_at"] = json!(5);
        assert!(desk_view(&db, |_| None)["check"].as_array().unwrap().is_empty());
    }

    #[test]
    fn 한_사람이_도배해도_다른_손님은_물을_수_있다() {
        let _home = TestHome::new();
        for _ in 0..3 {
            assert!(public_ask("ip:a", "", "  ", None, 10).is_err(), "빈 글은 세지 않는다");
        }
        for _ in 0..ASKS_PER_MIN {
            public_ask("ip:a", "", "질문", None, 10).unwrap();
        }
        assert!(public_ask("ip:a", "", "질문", None, 11).is_err());
        assert!(public_ask("ip:b", "", "질문", None, 11).is_ok());
    }

    #[test]
    fn 깨진_파일은_옆에_두고_새로_시작한다() {
        let _home = TestHome::new();
        std::fs::create_dir_all(file().parent().unwrap()).unwrap();
        std::fs::write(file(), "{깨짐").unwrap();
        let k = public_order_add("Rnew", &json!([]), None, 1).unwrap();
        assert!(may_see("Rnew", &k) && !may_see("Rnew", "") && may_see("Rold", ""));
        assert!(!load().unwrap()["broken"].as_str().unwrap().is_empty());
        assert!(std::fs::read_dir(file().parent().unwrap()).unwrap().flatten().any(|f| f.file_name().to_string_lossy().contains("corrupt-")));
    }

    #[test]
    fn 질문은_제_열쇠로만_이어_쓰고_답하면_닫힌다() {
        let mut db = empty();
        let q = ask(&mut db, "귤", "언제 와요?", None, 10).unwrap();
        let (id, key) = (q["id"].as_i64().unwrap(), q["key"].as_str().unwrap().to_string());
        assert!(ask(&mut db, "", "남의 것", Some((id, "x")), 11).is_err());
        assert!(ask(&mut db, "", "  ", None, 11).is_err());
        assert!(ask(&mut db, "", &"가".repeat(501), None, 11).is_err());
        answer(&mut db, id, "내일 보내요", 12).unwrap();
        assert_eq!(db["asks"][0]["open"], false);
        ask(&mut db, "", "고맙습니다", Some((id, &key)), 13).unwrap();
        assert_eq!(db["asks"][0]["open"], true);
        assert_eq!(db["asks"][0]["msgs"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn 질문이_꽉_차도_답_안_한_것은_안_지운다() {
        let mut db = empty();
        for i in 0..MAX_ASKS as i64 {
            ask(&mut db, "", "질문", None, i).unwrap();
        }
        assert!(ask(&mut db, "", "하나 더", None, 9_999).is_err());
        answer(&mut db, 7, "답", 9_999).unwrap();
        ask(&mut db, "", "하나 더", None, 10_000).unwrap();
        assert!(!db["asks"].as_array().unwrap().iter().any(|q| q["id"] == 7));
    }

    #[test]
    fn 판매자_화면에는_결제한_것만_비밀_번호_없이_나간다() {
        let mut db = empty();
        let k = order_add(&mut db, "Rpaid", &json!([]), Some(json!({ "name": "가" })), 1);
        order_add(&mut db, "Runpaid", &json!([]), Some(json!({ "name": "나" })), 1);
        db["orders"]["Rpaid"]["paid"] = json!(true);
        let q = ask(&mut db, "", "질문", None, 1).unwrap();
        let v = desk_view(&db, |_| None);
        assert_eq!(v["orders"].as_array().unwrap().len(), 1);
        let s = v.to_string();
        assert!(!s.contains(&k) && !s.contains(q["key"].as_str().unwrap()));
    }
}
