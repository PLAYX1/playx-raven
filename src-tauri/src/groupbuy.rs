//! 공동구매 · 대기 신청 · 가게 사정 환불 · 송장 조회 — 0.6.0 (설계서 RV7 §16·§17·§18·§22).
//!
//! ## 한 줄로
//!
//! 공동구매 상품은 **메뉴의 한 품목**이다. 품목에 `group` 칸(수령일·마감일·최소 수량)을
//! 붙이고, 최대 수량은 원래 있던 `stock` 을 쓴다. 그래서 「마지막 하나를 두 사람이
//! 같이 사는」 문제는 이미 있는 재고 잡기(`stock.rs`)가 그대로 막는다.
//!
//! ## 대표 결정(2026-09-30)을 코드로 옮긴 것
//!
//! - **결제한 사람이 먼저 확정된다.** 자리는 결제로만 잡힌다(§22).
//! - 결제 없이 줄만 서는 것은 **「대기 신청」**. 돈이 없으므로 마감 전 언제든 취소된다.
//! - **결제한 예약은 손님이 취소·환불을 신청할 수 없다**(§18). 그런 단추를 만들지 않는다.
//! - 환불은 **가게 사정**일 때만: 마감까지 최소 수량이 안 모이면 「환불 대기」에 뜨고,
//!   사장이 미리보기 → 확인으로 보낸다. 자동으로 돈을 보내지 않는다.
//! - 자리가 나면(재고를 늘렸거나 가게 사정 환불로 빠졌거나) **대기 순서대로** 결제 차례가
//!   간다. 정해진 시간(기본 24시간) 안에 결제하지 않으면 다음 사람에게 넘어간다.
//! - 송장번호는 **택배사 조회 링크로 끝낸다**(§17.3-20). 자동 배송 추적은 하지 않는다.
//!
//! ## 🔴 대기 신청의 연락처
//!
//! 알림 서버가 없어서(§23) 결제 차례가 온 것을 사장이 직접 알려야 한다. 그래서 대기
//! 신청에만 연락처를 받는다. **이 파일은 가게 컴퓨터 밖으로 나가지 않는다** — 손님 화면에는
//! 순번과 상태만 돌려준다(남의 연락처가 새지 않게).

use serde_json::{json, Value};
use std::sync::Mutex;

/// 결제 차례가 온 뒤 기다려 주는 시간(시간). 사장이 바꿀 수 있다.
pub const DEFAULT_WINDOW_H: i64 = 24;
/// 한 품목의 대기 신청 상한. 장난으로 수천 줄을 쌓지 못하게.
const MAX_WAIT_PER_ITEM: usize = 500;

static LOCK: Mutex<()> = Mutex::new(());

// ── 날짜 ──────────────────────────────────────────────────────────────

/// "2026-11-05" → 20261105. 모양이 틀리면 None.
pub fn parse_ymd(s: &str) -> Option<i64> {
    let s = s.trim();
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let y: i64 = s[0..4].parse().ok()?;
    let m: i64 = s[5..7].parse().ok()?;
    let d: i64 = s[8..10].parse().ok()?;
    if !(2000..=2999).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    Some(y * 10_000 + m * 100 + d)
}

/// 공동구매 품목의 약속.
#[derive(Debug, Clone, PartialEq)]
pub struct Spec {
    pub pickup: i64,
    pub deadline: i64,
    pub min: i64,
}

/// 메뉴 품목에서 공동구매 약속을 읽는다. 공동구매가 아니면 None.
///
/// 🔴 마감일이 수령일보다 늦으면 약속이 성립하지 않는다 — 그런 품목은 공동구매로 보지
/// 않고, 화면이 사장에게 고치라고 말한다(`spec_problem`).
pub fn spec_of(item: &Value) -> Option<Spec> {
    let g = item.get("group")?;
    let pickup = parse_ymd(g.get("pickup")?.as_str()?)?;
    let deadline = parse_ymd(g.get("deadline")?.as_str()?)?;
    let min = g.get("min").and_then(Value::as_i64).unwrap_or(1).max(1);
    if deadline > pickup {
        return None;
    }
    Some(Spec { pickup, deadline, min })
}

/// 사장이 적은 공동구매 칸에 무엇이 틀렸나. 맞으면 None.
pub fn spec_problem(item: &Value) -> Option<&'static str> {
    let g = item.get("group")?;
    let p = g.get("pickup").and_then(Value::as_str).and_then(parse_ymd);
    let d = g.get("deadline").and_then(Value::as_str).and_then(parse_ymd);
    match (p, d) {
        (None, _) => Some("수령일을 2026-11-05 모양으로 적어 주세요."),
        (_, None) => Some("마감일을 2026-10-25 모양으로 적어 주세요."),
        (Some(p), Some(d)) if d > p => Some("마감일이 수령일보다 늦어요."),
        _ => {
            if item.get("stock").and_then(Value::as_i64).is_none() {
                Some("공동구매는 최대 수량(남은 수량)을 적어야 해요.")
            } else {
                None
            }
        }
    }
}

fn name_of(item: &Value) -> &str {
    item.get("name").and_then(Value::as_str).unwrap_or("")
}

fn find<'a>(menu: &'a Value, name: &str) -> Option<&'a Value> {
    menu.as_array()?.iter().find(|x| name_of(x) == name)
}

/// 주문을 받아도 되나. 마감일이 지난 공동구매 품목이 섞여 있으면 거절한다.
///
/// 🔴 화면만 막으면 이미 열어 둔 탭에서 그대로 주문이 들어온다. 서버에서 막는다.
pub fn can_order(menu: &Value, items: &Value, today: i64) -> Result<(), String> {
    for it in items.as_array().cloned().unwrap_or_default() {
        let name = name_of(&it).to_string();
        if let Some(spec) = find(menu, &name).and_then(spec_of) {
            if today > spec.deadline {
                return Err(format!("「{name}」 공동구매는 마감됐어요."));
            }
        }
    }
    Ok(())
}

// ── 장부(groupbuy.json) ───────────────────────────────────────────────

fn file() -> std::path::PathBuf {
    crate::paths::app_file("groupbuy.json")
}

fn empty() -> Value {
    json!({ "paid": [], "wait": [], "ship": {}, "window_h": DEFAULT_WINDOW_H, "next_id": 1 })
}

fn load() -> Value {
    std::fs::read_to_string(file())
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(Value::is_object)
        .unwrap_or_else(empty)
}

/// 고쳐 쓰기 전에 읽는다. 🔴 깨진 파일을 빈 것으로 보고 덮어쓰면 결제한 사람 명단과 송장이 사라진다 — 옆으로 옮겨 두고 새로 시작한다.
fn load_to_edit() -> Result<Value, String> {
    // 글자로 읽으면 한글 중간에서 잘린 파일이 「못 읽음」이 되어 결제 기록까지 멈춘다 — 바이트로 읽는다.
    match std::fs::read(file()) {
        Ok(t) => match serde_json::from_slice::<Value>(&t).ok().filter(Value::is_object) {
            Some(v) => Ok(v),
            None => {
                let aside = file().with_extension(format!("json.corrupt-{:08x}", rand::random::<u32>()));
                std::fs::rename(file(), &aside).map_err(|_| "공동구매 파일을 읽지 못했어요.".to_string())?;
                let mut db = empty();
                db["broken"] = json!(aside.file_name().and_then(|n| n.to_str()).unwrap_or(""));
                save(&db)?; // 이 요청이 뒤에서 실패해도 사장 화면이 알 수 있게
                Ok(db)
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(empty()),
        Err(_) => Err("공동구매 파일을 읽지 못했어요.".into()),
    }
}

/// 깨져서 옮겨 둔 파일 이름. 사장 화면(주문 책상)이 알린다.
pub fn broken() -> Value {
    load()["broken"].clone()
}

fn save(v: &Value) -> Result<(), String> {
    let p = file();
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(v).unwrap_or_default()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

fn with_db<T>(f: impl FnOnce(&mut Value) -> Result<T, String>) -> Result<T, String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut db = load_to_edit()?;
    let out = f(&mut db)?;
    save(&db)?;
    Ok(out)
}

fn arr<'a>(db: &'a mut Value, key: &str) -> &'a mut Vec<Value> {
    if !db[key].is_array() {
        db[key] = json!([]);
    }
    db[key].as_array_mut().unwrap()
}

/// 이번에 파는 품목의 결제 줄. 끝나서 내린 지난번 것(`past`)은 세지 않는다 — 같은 이름으로 다시 올려도 안 섞이게.
fn rows_of<'a>(db: &'a Value, name: &'a str) -> impl Iterator<Item = &'a Value> {
    db["paid"].as_array().into_iter().flatten().filter(move |x| x["item"] == name && x["past"] != true)
}

/// 지금 돈을 들고 있는 수량(돌려준 것은 뺀다).
/// 마감한 순간의 수. **마감 뒤에** 한 분을 환불했다고 진행한 공동구매가 「미달」로 뒤집혀 모두에게 돈을 돌려주라고 하면 안 된다.
fn qty_at_close(db: &Value, name: &str, deadline: i64) -> i64 {
    rows_of(db, name).filter(|x| x["refunded"] != true || x["refunded_ymd"].as_i64().unwrap_or(0) > deadline).map(|x| x["qty"].as_i64().unwrap_or(0)).sum()
}

pub fn live_qty(db: &Value, name: &str) -> i64 {
    rows_of(db, name).filter(|x| x["refunded"] != true).map(|x| x["qty"].as_i64().unwrap_or(0)).sum()
}

// ── 메뉴를 고쳐 저장할 때 ─────────────────────────────────────────────

/// 결제한 분이 있는 공동구매를 이름 바꾸기·내리기·수량 줄이기로 잃지 않게 막는다. 괜찮으면 **끝나서 내린 이름들**을 준다.
///
/// 🔴 명단과 환불 대기는 상품 이름으로 묶인다. 이름이 바뀌면 0개부터 다시 팔리고, 돌려줄 돈이 화면에서 사라진다.
/// 화면의 잠금은 결제가 방금 들어온 순간을 놓칠 수 있어서 저장하는 자리(`shop_save`·`publish_shop`)에서 또 본다.
pub fn guard_menu(db: &Value, old: &Value, new: &Value, today: i64) -> Result<Vec<String>, String> {
    let mut ended = Vec::new();
    if !new.is_array() {
        return Ok(ended); // 메뉴를 안 보낸 저장
    }
    for it in old.as_array().into_iter().flatten().filter(|i| i.get("group").is_some_and(Value::is_object)) {
        let (name, live) = (name_of(it), live_qty(db, name_of(it)));
        let min = it["group"]["min"].as_i64().unwrap_or(1).max(1);
        let Some(next) = find(new, name).filter(|n| n.get("group").is_some_and(Value::is_object)) else {
            let done = spec_of(it).is_some_and(|s| today > s.deadline && qty_at_close(db, name, s.deadline) >= s.min);
            if live > 0 && !done {
                return Err(format!("「{name}」은 결제한 분이 있어서 이름을 바꾸거나 내릴 수 없어요."));
            }
            ended.push(name.to_string());
            continue;
        };
        // 이 상품의 약속을 안 건드린 저장은 지나간다 — 옛 기록이 어긋난 상품 하나 때문에 가게 전체를 못 고치면 안 된다.
        if live == 0 || (next["stock"] == it["stock"] && next["group"] == it["group"]) {
            continue;
        }
        if spec_problem(next).is_some() {
            return Err(format!("「{name}」의 날짜와 수량을 다시 확인해 주세요."));
        }
        if next.get("stock").and_then(Value::as_i64).unwrap_or(0) < live {
            return Err(format!("「{name}」은 이미 {live}개를 결제해서 그보다 적게 줄일 수 없어요."));
        }
        if next["group"]["min"].as_i64().unwrap_or(1) > min {
            return Err(format!("「{name}」은 결제한 분이 있어서 모여야 하는 수를 늘릴 수 없어요."));
        }
    }
    Ok(ended)
}

/// 끝나서 내린 품목의 줄을 지난 것으로 옮긴다. 지우지 않는다.
fn end_rows(db: &mut Value, names: &[String]) {
    let hit = |x: &Value| names.iter().any(|n| x["item"] == n.as_str());
    for p in arr(db, "paid").iter_mut().filter(|x| hit(x)) {
        p["past"] = json!(true);
    }
    for w in arr(db, "wait").iter_mut().filter(|x| hit(x) && (x["state"] == "waiting" || x["state"] == "offered")) {
        w["state"] = json!("cancelled");
    }
}

pub fn guard_save(old: &Value, new: &Value) -> Result<Vec<String>, String> {
    if !old.as_array().into_iter().flatten().any(|i| i.get("group").is_some()) {
        return Ok(Vec::new()); // 공동구매를 안 하는 가게는 장부를 읽지도 않는다
    }
    guard_paying(old, new, &paying_now(crate::server::now_unix()))?;
    guard_menu(&load(), old, new, crate::server::today_local())
}

/// 결제 화면을 열어 둔 주문의 수량(상품 이름별). 잡아 둔 것과, 앱을 다시 켜도 남는 미결제 주문(30분 안) 가운데 큰 쪽.
fn paying_now(now: i64) -> std::collections::HashMap<String, i64> {
    let mut out: std::collections::HashMap<String, i64> = Default::default();
    // 늦거나 모자란 돈이 사장님 결정을 기다리는 주문은 시간이 지났어도 센다. 이름을 바꾼 뒤 받아 주면 명단에서 빠진다.
    let undecided = crate::order_desk::money_orders();
    for (_, o) in crate::ledger::pending_index().iter().filter(|(a, o)| now - o["quoted_at"].as_i64().unwrap_or(0) < 1_800 || undecided.contains(*a)) {
        for i in o["items"].as_array().into_iter().flatten() {
            *out.entry(name_of(i).to_string()).or_insert(0) += i["qty"].as_i64().unwrap_or(0);
        }
    }
    for (name, n) in out.iter_mut() {
        *n = (*n).max(crate::stock::held_qty(name, now));
    }
    out
}

/// 🔴 손님이 돈을 보내는 사이 이름이 바뀌면, 들어온 돈이 명단·모인 수·환불 대기에서 통째로 빠진다.
fn guard_paying(old: &Value, new: &Value, paying: &std::collections::HashMap<String, i64>) -> Result<(), String> {
    if !new.is_array() {
        return Ok(());
    }
    for it in old.as_array().into_iter().flatten().filter(|i| i.get("group").is_some_and(Value::is_object)) {
        let name = name_of(it);
        if paying.get(name).copied().unwrap_or(0) == 0 {
            continue;
        }
        let next = find(new, name).filter(|n| n.get("group").is_some_and(Value::is_object));
        let less = |n: &Value| n["stock"].as_i64().unwrap_or(0) < it["stock"].as_i64().unwrap_or(0);
        if next.map_or(true, less) {
            return Err(format!("지금 「{name}」을 결제하고 있는 분이 있어요. 「들어온 주문」을 확인하고 30분쯤 뒤에 다시 해 주세요."));
        }
    }
    Ok(())
}

pub fn end_items(names: &[String]) {
    if !names.is_empty() {
        let _ = with_db(|db| {
            end_rows(db, names);
            Ok(())
        });
    }
}

// ── 결제 확정 ─────────────────────────────────────────────────────────

/// 장부에 결제가 적힌 순간 부른다(`server.rs` 가 `ledger::settle` 결과로).
/// 공동구매 품목이 들어 있으면 확정자 명단에 적는다. 같은 주문은 두 번 안 적는다.
pub fn paid_rows(db: &mut Value, menu: &Value, row: &Value) {
    let order = row.get("address").and_then(Value::as_str).unwrap_or("").to_string();
    if order.is_empty() {
        return;
    }
    let at = row.get("at").and_then(Value::as_i64).unwrap_or(0);
    let rvn = row.get("rvn").and_then(Value::as_f64).unwrap_or(0.0);
    let items = row.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
    let total_qty: i64 = items.iter().map(|i| i.get("qty").and_then(Value::as_i64).unwrap_or(1).max(0)).sum();
    // 같은 품목이 여러 줄이면(고른 것이 다르면) 합쳐서 한 번 적는다.
    let mut names: Vec<String> = Vec::new();
    for it in &items {
        let n = name_of(it).to_string();
        if !names.contains(&n) {
            names.push(n);
        }
    }
    for name in names {
        if find(menu, &name).and_then(spec_of).is_none() {
            continue;
        }
        let qty: i64 = items.iter().filter(|i| name_of(i) == name).map(|i| i.get("qty").and_then(Value::as_i64).unwrap_or(1).max(0)).sum();
        let paid = arr(db, "paid");
        if paid.iter().any(|p| p["order"] == order.as_str() && p["item"] == name.as_str()) {
            continue;
        }
        // 한 주문에 여러 품목이 섞였으면 RVN 은 수량 비율로 나눠 적는다(환불 미리보기용 어림).
        let share = if total_qty > 0 { rvn * qty as f64 / total_qty as f64 } else { 0.0 };
        paid.push(json!({ "order": order, "item": name, "qty": qty, "rvn": (share * 1e8).round() / 1e8, "at": at, "refunded": false }));
    }
    // 이 결제가 대기 신청의 결제 차례였다면 그 줄을 「결제함」으로 닫는다.
    // 주문할 때 대기 번호·열쇠를 붙여 왔으면(`link_order`) 정확히 그 줄을 닫는다.
    let linked = row.get("wait_id").and_then(Value::as_i64).or_else(|| db["links"].get(order.as_str()).and_then(Value::as_i64));
    if let Some(wid) = linked {
        for w in arr(db, "wait").iter_mut() {
            if w["id"] == wid && w["state"] == "offered" {
                w["state"] = json!("paid");
                w["order"] = json!(order);
            }
        }
    }
}

/// 차례를 받은 손님의 주문 주소를 그 대기 줄에 묶어 둔다. 열쇠가 맞고 차례(offered)일 때만.
pub fn link_rows(db: &mut Value, order: &str, id: i64, key: &str) -> bool {
    let ok = db["wait"].as_array().map(|w| w.iter().any(|x| x["id"] == id && x["key"].as_str() == Some(key) && x["state"] == "offered")).unwrap_or(false);
    if ok {
        if !db["links"].is_object() {
            db["links"] = json!({});
        }
        db["links"][order] = json!(id);
    }
    ok
}

pub fn link_order(order: &str, id: i64, key: &str) {
    let _ = with_db(|db| Ok(link_rows(db, order, id, key)));
}

pub fn record_paid(menu: &Value, row: &Value) {
    let _ = with_db(|db| {
        paid_rows(db, menu, row);
        Ok(())
    });
}

// ── 대기 신청 ─────────────────────────────────────────────────────────

/// 대기 신청을 받는다. 결제가 없으니 자리를 잡지 않는다.
pub fn wait_add(db: &mut Value, menu: &Value, item: &str, qty: i64, name: &str, contact: &str, today: i64, now: i64) -> Result<Value, String> {
    let spec = find(menu, item).and_then(spec_of).ok_or("공동구매 품목이 아니에요.")?;
    if today > spec.deadline {
        return Err("마감된 공동구매예요.".into());
    }
    if !(1..=99).contains(&qty) {
        return Err("수량을 1~99 사이로 적어 주세요.".into());
    }
    let contact = contact.trim();
    if contact.chars().count() < 3 || contact.chars().count() > 60 || contact.chars().any(char::is_control) {
        return Err("결제 차례를 알려 드릴 연락처를 적어 주세요.".into());
    }
    let name: String = name.trim().chars().filter(|c| !c.is_control()).take(30).collect();
    let live = db["wait"].as_array().map(|w| w.iter().filter(|x| x["item"] == item && (x["state"] == "waiting" || x["state"] == "offered")).count()).unwrap_or(0);
    if live >= MAX_WAIT_PER_ITEM {
        return Err("대기 신청이 너무 많아요. 가게에 직접 물어봐 주세요.".into());
    }
    let id = db["next_id"].as_i64().unwrap_or(1).max(1);
    db["next_id"] = json!(id + 1);
    // 손님이 제 신청을 다시 보거나 취소할 때 쓰는 열쇠. 순번(id)만으로는 남의 것을 취소할 수 있다.
    let key = token();
    arr(db, "wait").push(json!({ "id": id, "key": key, "item": item, "qty": qty, "name": name, "contact": contact, "at": now, "state": "waiting" }));
    Ok(json!({ "id": id, "key": key }))
}

/// 대기 순번(1부터). 기다리는 중이 아니면 None.
pub fn position(db: &Value, id: i64) -> Option<usize> {
    let list = db["wait"].as_array()?;
    let me = list.iter().find(|w| w["id"] == id)?;
    if me["state"] != "waiting" && me["state"] != "offered" {
        return None;
    }
    let item = me["item"].clone();
    Some(list.iter().filter(|w| w["item"] == item && (w["state"] == "waiting" || w["state"] == "offered")).take_while(|w| w["id"] != id).count() + 1)
}

/// 손님이 제 대기를 취소한다. **열쇠가 맞아야 한다.** 결제한 예약은 이 길로 못 없앤다.
pub fn wait_cancel(db: &mut Value, id: i64, key: Option<&str>) -> Result<(), String> {
    let w = arr(db, "wait").iter_mut().find(|w| w["id"] == id).ok_or("그런 대기 신청이 없어요.")?;
    if let Some(k) = key {
        if w["key"].as_str() != Some(k) {
            return Err("그런 대기 신청이 없어요.".into());
        }
    }
    match w["state"].as_str() {
        Some("waiting") | Some("offered") => {
            w["state"] = json!("cancelled");
            Ok(())
        }
        Some("paid") => Err("결제한 예약은 취소할 수 없어요. 못 가시면 다른 분께 넘길 수 있어요.".into()),
        _ => Ok(()),
    }
}

/// 차례를 받은 분 몫으로 더 비워 둘 수. 그분이 이미 결제 화면을 열었으면 그 주문이 잡은 만큼은 뺀다 —
/// 세 개 차례에 한 개만 주문해도 나머지 둘이 남에게 갔다가 다시 막히지 않게.
fn kept_for(db: &Value, w: &Value, now: i64) -> i64 {
    let held = db["links"].as_object().into_iter().flatten().filter(|(_, id)| **id == w["id"])
        .map(|(o, _)| crate::stock::held_by(o, w["item"].as_str().unwrap_or(""), now)).sum::<i64>();
    (w["qty"].as_i64().unwrap_or(1) - held).max(0)
}

/// 대기 번호가 이 주문에 든 상품의 것인가. 다른 상품 주문에 붙어 오면 그분의 차례가 엉뚱하게 닫힌다.
pub fn wait_is_for(id: i64, items: &Value) -> bool {
    load()["wait"].as_array().into_iter().flatten().any(|w| w["id"] == id && find(items, w["item"].as_str().unwrap_or("")).is_some())
}

/// 가게가 방금 내리거나 이름을 바꾼 공동구매 상품인가. 손님 화면에 옛 메뉴가 몇 초 남아 있을 때 옛 이름으로 팔리지 않게.
pub fn just_changed(menu: &Value, items: &Value) -> bool {
    let saved = menu_now();
    saved.as_array().is_some_and(|m| !m.is_empty()) && items.as_array().into_iter().flatten().map(name_of)
        .any(|n| find(menu, n).and_then(spec_of).is_some() && find(&saved, n).and_then(spec_of).is_none())
}

/// 자리가 나면 대기 순서대로 결제 차례를 준다. 시간이 지난 차례는 다음 사람에게 넘어간다.
///
/// `left` 는 지금 살 수 있는 수(메뉴의 `stock`). 이미 차례를 받은 사람 몫만큼 빼고 준다 —
/// 그래야 자리 하나에 두 사람이 동시에 결제하러 오지 않는다.
pub fn tick(db: &mut Value, menu: &Value, today: i64, now: i64) -> Vec<Value> {
    let window = db["window_h"].as_i64().unwrap_or(DEFAULT_WINDOW_H).clamp(1, 24 * 14) * 3600;
    let mut newly = Vec::new();
    for w in arr(db, "wait").iter_mut() {
        if w["state"] == "offered" && w["until"].as_i64().unwrap_or(0) <= now {
            w["state"] = json!("expired");
        }
    }
    // 차례를 받아 결제 화면까지 간 분은 `left` 에서 이미 빠졌다(결제 자리). 두 번 빼지 않는다.
    let seen = db.clone();
    for item in menu.as_array().cloned().unwrap_or_default() {
        let Some(spec) = spec_of(&item) else { continue };
        if today > spec.deadline {
            continue;
        }
        let name = name_of(&item).to_string();
        let left = item.get("stock").and_then(Value::as_i64).unwrap_or(0).max(0);
        let list = arr(db, "wait");
        let offered: i64 = list.iter().filter(|w| w["item"] == name.as_str() && w["state"] == "offered").map(|w| kept_for(&seen, w, now)).sum();
        let mut free = left - offered;
        for w in list.iter_mut() {
            if free <= 0 {
                break;
            }
            if w["item"] != name.as_str() || w["state"] != "waiting" {
                continue;
            }
            let q = w["qty"].as_i64().unwrap_or(1);
            if q > free {
                // 순서를 건너뛰지 않는다. 앞사람 몫이 안 되면 뒷사람도 기다린다.
                break;
            }
            w["state"] = json!("offered");
            w["until"] = json!(now + window);
            free -= q;
            newly.push(w.clone());
        }
    }
    newly
}

// ── 마감 뒤: 성사·미달·환불 대기 ───────────────────────────────────────

/// 품목 하나의 지금 모습. 사장 화면 한 칸.
pub fn item_view(db: &Value, item: &Value, today: i64) -> Option<Value> {
    let spec = spec_of(item)?;
    let name = name_of(item);
    let paid: Vec<&Value> = rows_of(db, name).collect();
    // 돌려준 수량은 모인 수가 아니다 — 세면 덜 모였는데도 「진행」이 되고 환불 대기에서 빠진다.
    let paid_qty = live_qty(db, name);
    let left = item.get("stock").and_then(Value::as_i64).unwrap_or(0).max(0);
    let closed = today > spec.deadline;
    let state = match (closed, qty_at_close(db, name, spec.deadline) >= spec.min, left == 0) {
        (false, _, true) => "full",
        (false, _, false) => "open",
        (true, true, _) => "done",
        (true, false, _) => "short",
    };
    // 🔴 가게 사정 환불은 **미달일 때만** 목록에 오른다. 결제한 손님이 마음을 바꾼 것은
    //    여기 오지 않는다(§18) — 그 단추는 어디에도 없다.
    let refund_due: Vec<Value> = if state == "short" {
        paid.iter().filter(|p| p["refunded"] != true).map(|p| json!({ "order": p["order"], "qty": p["qty"], "rvn": p["rvn"] })).collect()
    } else {
        Vec::new()
    };
    let waiting: Vec<Value> = db["wait"].as_array().map(|w| {
        w.iter().filter(|x| x["item"] == name && (x["state"] == "waiting" || x["state"] == "offered"))
            .map(|x| json!({ "id": x["id"], "qty": x["qty"], "name": x["name"], "contact": x["contact"], "state": x["state"], "until": x["until"] }))
            .collect()
    }).unwrap_or_default();
    let orders: Vec<Value> = paid.iter().map(|p| {
        let o = p["order"].as_str().unwrap_or("");
        json!({ "order": o, "qty": p["qty"], "rvn": p["rvn"], "refunded": p["refunded"], "ship": db["ship"].get(o).cloned().unwrap_or(Value::Null) })
    }).collect();
    Some(json!({
        "item": name, "pickup": spec.pickup, "deadline": spec.deadline, "min": spec.min,
        "paid_qty": paid_qty, "left": left, "state": state,
        "waiting": waiting, "refund_due": refund_due, "orders": orders,
        "locked": paid_qty > 0 && state != "done", "all_back": paid_qty == 0 && !paid.is_empty(),
    }))
}

/// 환불을 **보낸 뒤** 사장 화면이 부른다. 보내기 전에 표시하지 않는다.
#[cfg(test)]
pub fn mark_refunded(db: &mut Value, order: &str, item: &str) -> bool {
    mark_refunded_on(db, order, Some(item), 0)
}

/// `item` 이 없으면 그 주문의 공동구매 상품 모두. 이미 표시한 줄은 처음 날짜를 그대로 둔다.
pub fn mark_refunded_on(db: &mut Value, order: &str, item: Option<&str>, today: i64) -> bool {
    let mut hit = false;
    for p in arr(db, "paid").iter_mut() {
        if p["order"] == order && item.map_or(true, |i| p["item"] == i) {
            if p["refunded"] != true {
                p["refunded"] = json!(true);
                p["refunded_ymd"] = json!(today);
            }
            hit = true;
        }
    }
    hit
}

// ── 송장 ──────────────────────────────────────────────────────────────

/// 택배사 조회 페이지 주소. 모르는 택배사는 None — 번호만 보여 준다.
///
/// ⚠️ 택배사가 조회 주소를 바꾸면 이 표도 고쳐야 한다(링크가 깨져도 번호는 보인다).
pub fn tracking_url(carrier: &str, number: &str) -> Option<String> {
    let n: String = number.chars().filter(|c| c.is_ascii_digit()).collect();
    if n.len() < 8 || n.len() > 20 {
        return None;
    }
    let base = match carrier.trim() {
        "CJ대한통운" => "https://trace.cjlogistics.com/next/tracking.html?wblNo=",
        "우체국" => "https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?sid1=",
        "롯데택배" => "https://www.lotteglogis.com/home/reservation/tracking/linkView?InvNo=",
        "한진택배" => "https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&schLang=KR&wblnumText2=",
        "로젠택배" => "https://www.ilogen.com/web/personal/trace/",
        _ => return None,
    };
    Some(format!("{base}{n}"))
}

pub const CARRIERS: [&str; 5] = ["CJ대한통운", "우체국", "롯데택배", "한진택배", "로젠택배"];

pub fn ship_set(db: &mut Value, order: &str, carrier: &str, number: &str, now: i64) -> Result<Value, String> {
    if order.trim().is_empty() {
        return Err("주문이 없어요.".into());
    }
    let digits: String = number.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() < 8 || digits.len() > 20 {
        return Err("송장번호는 숫자 8~20자리예요.".into());
    }
    if !db["ship"].is_object() {
        db["ship"] = json!({});
    }
    let row = json!({ "carrier": carrier.trim(), "number": digits, "at": now, "url": tracking_url(carrier, &digits) });
    db["ship"][order.trim()] = row.clone();
    Ok(row)
}

/// 손님이 제 주문 주소로 묻는다. 주문 주소가 곧 열쇠다(`api_order_state` 와 같은 규칙).
pub fn ship_for(db: &Value, order: &str) -> Option<Value> {
    db["ship"].get(order).cloned()
}

fn token() -> String {
    let b: [u8; 16] = rand::random();
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// 공동구매 품목의 **진짜 남은 수** = 적어 둔 최대 수량 − 결제로 확정된 수.
///
/// 🔴 메뉴의 `stock` 은 화면이 가게를 다시 올릴 때마다(`publish_shop`) 원래 숫자로
///    돌아가고, 앱을 다시 켜도 돌아간다. 보통 품목이면 하루 장사라 괜찮지만, 한 달짜리
///    공동구매에서는 그대로 **초과 판매**가 된다. 그래서 공동구매 품목은 재고 차감을
///    `stock.rs` 가 하지 않고(거기서 건너뛴다), 여기 결제 장부로 센다.
pub fn adjusted_menu_with(db: &Value, menu: &Value) -> Value {
    let mut out = menu.clone();
    if let Some(list) = out.as_array_mut() {
        for it in list.iter_mut() {
            if spec_of(it).is_none() {
                continue;
            }
            let name = name_of(it).to_string();
            let paid = live_qty(db, &name);
            if let Some(max) = it.get("stock").and_then(Value::as_i64) {
                it["stock"] = json!((max - paid).max(0));
            }
        }
    }
    out
}

/// 공동구매 품목마다 결제한 수량(돌려준 것은 뺀다). 🔴 숫자만 — 주문 번호·이름·연락처는 싣지 않는다.
pub fn joined_with(db: &Value, menu: &Value) -> Value {
    let mut out = serde_json::Map::new();
    for it in menu.as_array().into_iter().flatten().filter(|i| spec_of(i).is_some()) {
        let name = name_of(it);
        out.insert(name.to_string(), json!(live_qty(db, name)));
    }
    Value::Object(out)
}

/// 이 품목에 지금까지 결제한 수(가게 대화가 「다 모였어요」를 알릴 때).
/// 명단 전체를 한 번 읽는다(`shop_chat.rs` 가 주문마다 다시 읽지 않게).
pub(crate) fn snapshot() -> Value {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load()
}

pub fn joined(menu: &Value) -> Value {
    joined_with(&load(), menu)
}

pub fn adjusted_menu(menu: &Value) -> Value {
    adjusted_menu_with(&load(), menu)
}

/// 손님이 지금 살 수 있는 수 — 결제한 수에 더해 **결제 차례를 받은 손님 몫**도 뺀다. 그 손님 자신에게는 빼지 않는다.
///
/// 🔴 12-30 모의 장사에서 찾았다: 자리가 나 차례를 받은 손님이 있는데 새 손님이 그 자리를 먼저 샀다.
pub fn customer_menu_with(db: &Value, menu: &Value, me: Option<(i64, &str)>, now: i64) -> Value {
    customer_menu_of(db, adjusted_menu_with(db, menu), me, now)
}

/// 이미 뺄 것을 뺀 메뉴에서 차례를 받은 분들 몫을 더 뺀다.
fn customer_menu_of(db: &Value, mut out: Value, me: Option<(i64, &str)>, now: i64) -> Value {
    for it in out.as_array_mut().into_iter().flatten().filter(|i| spec_of(i).is_some()) {
        let name = name_of(it).to_string();
        let kept: i64 = db["wait"].as_array().into_iter().flatten()
            .filter(|w| w["item"] == name.as_str() && w["state"] == "offered" && w["until"].as_i64().unwrap_or(0) > now)
            .filter(|w| !me.is_some_and(|(id, key)| w["id"] == id && w["key"].as_str() == Some(key)))
            .map(|w| kept_for(db, w, now)).sum();
        if let Some(left) = it.get("stock").and_then(Value::as_i64) {
            it["stock"] = json!((left - kept).max(0));
        }
    }
    out
}

/// 결제한 수와 지금 결제 중인 수를 뺀 메뉴. 대기 차례는 이 수로 준다 — 남이 결제하고 있는 자리를 또 주지 않게.
fn free_menu(db: &Value, menu: &Value, now: i64) -> Value {
    let mut out = adjusted_menu_with(db, menu);
    for it in out.as_array_mut().into_iter().flatten().filter(|i| spec_of(i).is_some()) {
        let held = crate::stock::held_qty(name_of(it), now);
        if let Some(left) = it.get("stock").and_then(Value::as_i64) {
            it["stock"] = json!((left - held).max(0));
        }
    }
    out
}

/// 손님 화면·주문이 쓰는 메뉴. 기다리는 분이 있으면 **먼저** 차례를 준 뒤 남은 수를 센다 —
/// 자리가 난 직후 들어온 새 손님이 줄을 앞지르지 못하게.
pub fn customer_menu(menu: &Value, me: Option<(i64, &str)>, today: i64, now: i64) -> Value {
    let queued = |db: &Value| db["wait"].as_array().is_some_and(|l| l.iter().any(|w| w["state"] == "waiting" || w["state"] == "offered"));
    let seen = load();
    if queued(&seen) {
        // 바뀔 것이 있을 때만 쓴다 — 손님이 화면을 열 때마다 파일을 다시 쓰지 않는다.
        let mut trial = seen.clone();
        tick(&mut trial, &free_menu(&seen, menu, now), today, now);
        if trial != seen {
            let _ = with_db(|db| {
                let live = free_menu(db, menu, now);
                tick(db, &live, today, now);
                Ok(())
            });
        }
    }
    customer_menu_with(&load(), menu, me, now)
}

// ── 명령 ──────────────────────────────────────────────────────────────

fn menu_now() -> Value {
    crate::shop::shop_load().get("menu").cloned().unwrap_or(json!([]))
}

#[tauri::command(async)]
pub fn gb_overview(today_ymd: i64, now_unix: i64) -> Result<Value, String> {
    let menu = menu_now();
    with_db(|db| {
        let offered = tick(db, &free_menu(db, &menu, now_unix), today_ymd, now_unix);
        let live = adjusted_menu_with(db, &menu);
        let items: Vec<Value> = live.as_array().cloned().unwrap_or_default().iter().filter_map(|i| item_view(db, i, today_ymd)).collect();
        let problems: Vec<Value> = menu.as_array().cloned().unwrap_or_default().iter()
            .filter_map(|i| spec_problem(i).map(|p| json!({ "item": name_of(i), "why": p }))).collect();
        let to_ship = db["paid"].as_array().map(|p| p.iter().filter(|x| x["refunded"] != true && db["ship"].get(x["order"].as_str().unwrap_or("")).is_none()).count()).unwrap_or(0);
        let refunds: usize = items.iter().map(|i| i["refund_due"].as_array().map(Vec::len).unwrap_or(0)).sum();
        Ok(json!({ "items": items, "problems": problems, "newly_offered": offered, "to_ship": to_ship, "refund_due": refunds, "window_h": db["window_h"], "carriers": CARRIERS }))
    })
}

#[tauri::command(async)]
pub fn gb_window_set(hours: i64) -> Result<Value, String> {
    if !(1..=24 * 14).contains(&hours) {
        return Err("1시간에서 14일 사이로 정해 주세요.".into());
    }
    with_db(|db| { db["window_h"] = json!(hours); Ok(json!({ "window_h": hours })) })
}

#[tauri::command(async)]
pub fn gb_wait_cancel(id: i64) -> Result<(), String> {
    with_db(|db| wait_cancel(db, id, None))
}

#[tauri::command(async)]
pub fn gb_refund_mark(order: String, item: String) -> Result<bool, String> {
    with_db(|db| Ok(mark_refunded_on(db, &order, Some(&item), crate::server::today_local())))
}

/// 받은 돈을 다 돌려준 주문(`refund.rs`). 자리가 나고, 「돌려줄 돈」에 다시 뜨지 않는다.
pub fn order_refunded(order: &str) {
    if rows_has(&load(), order) {
        let _ = with_db(|db| Ok(mark_refunded_on(db, order, None, crate::server::today_local())));
    }
}

fn rows_has(db: &Value, order: &str) -> bool {
    db["paid"].as_array().into_iter().flatten().any(|p| p["order"] == order && p["refunded"] != true)
}

#[tauri::command(async)]
pub fn gb_ship_set(order: String, carrier: String, number: String, now_unix: i64) -> Result<Value, String> {
    with_db(|db| ship_set(db, &order, &carrier, &number, now_unix))
}

/// 송장 여러 장을 한 번에 적는다(파일은 한 번만 쓴다). 줄마다 됐는지 따로 답한다.
/// 이번에 같이 온 줄끼리는 같은 번호를 쓸 수 있다(한 상자). 전에 다른 주문에 넣은 번호는 안 받는다 —
/// 어제 엑셀의 옛 송장이 같은 손님의 새 주문에 들어가 「보냄」이 되면 물건이 안 나간다. 나중에 더한 한 상자는 한 건씩 넣는다.
pub fn ship_set_many(rows: &[(String, String, String)], now: i64) -> Result<Vec<Result<(), String>>, String> {
    let digits = |n: &str| n.chars().filter(char::is_ascii_digit).collect::<String>();
    with_db(|db| {
        let used: std::collections::HashSet<String> = db["ship"].as_object().into_iter().flatten().filter_map(|(_, s)| s["number"].as_str().map(digits)).collect();
        Ok(rows.iter().map(|(order, carrier, number)| {
        if ship_for(db, order.trim()).is_some() { return Err("이미 송장을 넣은 주문이에요.".into()); }
        if used.contains(&digits(number)) { return Err("이미 다른 주문에 넣은 송장번호예요.".into()); }
        ship_set(db, order, carrier, number, now).map(|_| ())
        }).collect())
    })
}

/// 손님 쪽(서버 경로)에서 쓰는 것들.
/// 한 분이 한 번에 신청할 수 있는 대기 수량.
const MAX_WAIT_QTY: i64 = 10;
/// 지금 살 수 있어서 대기를 받지 않을 때의 말. 손님 화면이 이 말을 보고 상품을 다시 불러온다.
pub const SEAT_FREE: &str = "지금 바로 살 수 있어요. 대기 없이 주문해 주세요.";

/// 🔴 자리가 있는데 대기를 받으면 그 자리에서 차례가 되어 **돈 한 푼 없이 24시간 자리를 잠근다.**
/// 99개를 적으면 가게가 하루 문을 닫는 셈이다. 그래서 살 수 있으면 사게 하고, 한 분이 여러 줄을 서지 못하게 한다.
fn public_wait_check(db: &Value, free: &Value, item: &str, qty: i64, contact: &str, now: i64) -> Result<(), String> {
    if qty > MAX_WAIT_QTY {
        return Err(format!("대기는 한 분이 {MAX_WAIT_QTY}개까지 신청할 수 있어요. 더 필요하시면 가게에 물어봐 주세요."));
    }
    let same = |a: &str| a.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase();
    let mut live = db["wait"].as_array().into_iter().flatten().filter(|w| w["item"] == item && (w["state"] == "waiting" || w["state"] == "offered"));
    if live.any(|w| same(w["contact"].as_str().unwrap_or("")) == same(contact)) {
        return Err("이미 이 연락처로 대기하고 있어요. 아래 「내 예약」에서 순번을 볼 수 있어요.".into());
    }
    let left = customer_menu_of(db, free.clone(), None, now);
    if find(&left, item).and_then(|i| i["stock"].as_i64()).unwrap_or(0) >= qty.max(1) {
        return Err(SEAT_FREE.into());
    }
    Ok(())
}

pub fn public_wait_add(menu: &Value, item: &str, qty: i64, name: &str, contact: &str, today: i64, now: i64) -> Result<Value, String> {
    with_db(|db| {
        let live = free_menu(db, menu, now);
        tick(db, &live, today, now);
        public_wait_check(db, &live, item, qty, contact, now)?;
        let r = wait_add(db, menu, item, qty, name, contact, today, now)?;
        tick(db, &live, today, now);
        Ok(r)
    })
}

pub fn public_wait_state(id: i64, key: &str) -> Option<Value> {
    let db = load();
    let w = db["wait"].as_array()?.iter().find(|w| w["id"] == id && w["key"].as_str() == Some(key))?.clone();
    Some(json!({ "item": w["item"], "qty": w["qty"], "state": w["state"], "until": w["until"], "position": position(&db, id) }))
}

pub fn public_wait_cancel(id: i64, key: &str) -> Result<(), String> {
    with_db(|db| wait_cancel(db, id, Some(key)))
}

/// 송장을 넣은 시각(주문 주소 → 시각). 받는 곳 보관 기간을 센다.
pub fn ship_times() -> std::collections::HashMap<String, i64> {
    load()["ship"].as_object().map(|m| m.iter().map(|(a, s)| (a.clone(), s["at"].as_i64().unwrap_or(0))).collect()).unwrap_or_default()
}

pub fn public_ship(order: &str) -> Option<Value> {
    ship_for(&load(), order)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn menu(stock: i64) -> Value {
        json!([
            { "name": "샤인머스캣", "price": 35000, "stock": stock, "group": { "pickup": "2026-11-05", "deadline": "2026-10-25", "min": 3 } },
            { "name": "아메리카노", "price": 4000 }
        ])
    }
    fn paid(db: &mut Value, m: &Value, order: &str, qty: i64) {
        paid_rows(db, m, &json!({ "address": order, "at": 1, "rvn": 10.0 * qty as f64, "items": [{ "name": "샤인머스캣", "qty": qty }] }));
    }

    #[test]
    fn 손님에게는_결제한_수량만_준다() {
        let m = menu(40);
        let mut db = empty();
        paid(&mut db, &m, "RaSecret", 4);
        paid(&mut db, &m, "RbSecret", 3);
        assert_eq!(joined_with(&db, &m), json!({ "샤인머스캣": 7 }), "보통 품목은 없고 주문 번호도 없다");
        assert!(mark_refunded(&mut db, "RbSecret", "샤인머스캣"));
        assert_eq!(joined_with(&db, &m), json!({ "샤인머스캣": 4 }), "돌려준 것은 빼고 센다");
    }

    #[test]
    fn 결제한_분이_있으면_이름도_수량도_못_잃는다() {
        let m = menu(5);
        let mut db = empty();
        let with = |f: &dyn Fn(&mut Value)| { let mut n = m.clone(); f(&mut n[0]); n };
        let renamed = with(&|i| i["name"] = json!("포도"));
        let gone = json!([m[1].clone()]);
        let plain = with(&|i| { i.as_object_mut().unwrap().remove("group"); });
        for n in [&renamed, &gone, &plain] {
            assert_eq!(guard_menu(&db, &m, n, 20261020).unwrap(), vec!["샤인머스캣"], "아무도 안 냈으면 마음대로");
        }
        paid(&mut db, &m, "Ra", 2);
        for n in [&renamed, &gone, &plain] {
            assert!(guard_menu(&db, &m, n, 20261020).unwrap_err().contains("결제한 분"), "모으는 중");
            assert!(guard_menu(&db, &m, n, 20261026).is_err(), "미달이면 돌려줄 돈이 남아 있다");
        }
        assert!(guard_menu(&db, &m, &json!([]), 20261020).is_err(), "빈 메뉴로도 못 지운다");
        assert!(guard_menu(&db, &m, &Value::Null, 20261020).unwrap().is_empty(), "메뉴를 안 보낸 저장은 지나간다");
        assert!(guard_menu(&db, &m, &with(&|i| i["stock"] = json!(1)), 20261020).unwrap_err().contains("2개"));
        assert!(guard_menu(&db, &m, &with(&|i| i["stock"] = Value::Null), 20261020).is_err());
        assert!(guard_menu(&db, &m, &with(&|i| i["group"]["min"] = json!(4)), 20261020).unwrap_err().contains("늘릴 수"));
        assert!(guard_menu(&db, &m, &with(&|i| i["group"]["pickup"] = json!("x")), 20261020).is_err());
        assert!(guard_menu(&db, &m, &with(&|i| { i["group"]["min"] = json!(2); i["stock"] = json!(2); i["price"] = json!(1) }), 20261020).unwrap().is_empty());
        mark_refunded(&mut db, "Ra", "샤인머스캣");
        assert_eq!(guard_menu(&db, &m, &gone, 20261026).unwrap(), vec!["샤인머스캣"], "다 돌려줬으면 내릴 수 있다");
        paid(&mut db, &m, "Rb", 3);
        assert_eq!(guard_menu(&db, &m, &gone, 20261026).unwrap(), vec!["샤인머스캣"], "모여서 끝난 것도 내릴 수 있다");
    }

    #[test]
    fn 차례를_받은_분의_자리는_새_손님이_못_산다() {
        let m = json!([{ "name": "감", "price": 1, "stock": 2, "group": { "pickup": "2030-01-09", "deadline": "2030-01-05", "min": 1 } }]);
        let db = json!({ "paid": [{ "order": "a", "item": "감", "qty": 1 }], "wait": [{ "id": 7, "key": "k", "item": "감", "qty": 1, "state": "offered", "until": 100 }] });
        let left = |me, now| customer_menu_with(&db, &m, me, now)[0]["stock"].as_i64().unwrap();
        assert_eq!(left(None, 50), 0, "새 손님에게는 다 팔린 것");
        assert_eq!(left(Some((7, "k")), 50), 1, "차례를 받은 분은 산다");
        assert_eq!(left(Some((7, "틀린")), 50), 0, "열쇠가 틀리면 남의 자리");
        assert_eq!(left(None, 100), 1, "시간이 지나면 풀린다");
    }
    #[test]
    fn 돌려준_수량은_모인_수가_아니다() {
        let m = menu(9);
        let mut db = empty();
        paid(&mut db, &m, "Ra", 2);
        mark_refunded(&mut db, "Ra", "샤인머스캣");
        paid(&mut db, &m, "Rb", 2);
        let v = item_view(&db, &m[0], 20261026).unwrap();
        assert_eq!((v["paid_qty"].as_i64(), v["state"].as_str(), v["refund_due"].as_array().unwrap().len()), (Some(2), Some("short"), 1), "{v}");
        mark_refunded(&mut db, "Rb", "샤인머스캣");
        let v = item_view(&db, &m[0], 20261026).unwrap();
        assert_eq!((v["all_back"].clone(), v["locked"].clone()), (json!(true), json!(false)));
    }

    #[test]
    fn 같은_이름으로_다시_올리면_0개부터_센다() {
        let m = menu(5);
        let mut db = empty();
        paid(&mut db, &m, "Ra", 3);
        let w = wait_add(&mut db, &m, "샤인머스캣", 1, "", "010-1111-2222", 20261020, 0).unwrap()["id"].as_i64().unwrap();
        end_rows(&mut db, &["샤인머스캣".into()]);
        assert_eq!(joined_with(&db, &m), json!({ "샤인머스캣": 0 }));
        assert_eq!(adjusted_menu_with(&db, &m)[0]["stock"], 5);
        assert!(item_view(&db, &m[0], 20261020).unwrap()["orders"].as_array().unwrap().is_empty());
        assert_eq!(db["paid"].as_array().unwrap().len(), 1, "지난 기록은 남는다");
        assert_eq!(position(&db, w), None);
    }

    #[test]
    fn 날짜는_모양이_맞아야_읽는다() {
        assert_eq!(parse_ymd("2026-11-05"), Some(20261105));
        for bad in ["2026-1-5", "26-11-05", "2026/11/05", "2026-13-01", "", "2026-11-05x"] {
            assert_eq!(parse_ymd(bad), None, "{bad}");
        }
    }

    #[test]
    fn 마감이_수령보다_늦으면_공동구매가_아니다() {
        let it = json!({ "name": "x", "stock": 5, "group": { "pickup": "2026-10-01", "deadline": "2026-10-05" } });
        assert!(spec_of(&it).is_none());
        assert_eq!(spec_problem(&it), Some("마감일이 수령일보다 늦어요."));
        let no_max = json!({ "name": "x", "group": { "pickup": "2026-11-05", "deadline": "2026-10-25" } });
        assert!(spec_problem(&no_max).unwrap().contains("최대 수량"));
        assert_eq!(spec_problem(&menu(5)[0]), None);
        assert_eq!(spec_problem(&menu(5)[1]), None, "공동구매가 아닌 품목은 문제 없음");
    }

    #[test]
    fn 마감_다음날부터_주문을_거절한다() {
        let m = menu(5);
        let items = json!([{ "name": "샤인머스캣", "qty": 1 }]);
        assert!(can_order(&m, &items, 20261025).is_ok(), "마감일 당일은 받는다");
        assert!(can_order(&m, &items, 20261026).is_err());
        assert!(can_order(&m, &json!([{ "name": "아메리카노", "qty": 1 }]), 20261226).is_ok(), "보통 품목은 상관없다");
    }

    #[test]
    fn 결제는_한_번만_적히고_보통_품목은_안_적힌다() {
        let m = menu(5);
        let mut db = empty();
        paid(&mut db, &m, "Ra", 2);
        paid(&mut db, &m, "Ra", 2);
        paid_rows(&mut db, &m, &json!({ "address": "Rb", "items": [{ "name": "아메리카노", "qty": 1 }] }));
        assert_eq!(db["paid"].as_array().unwrap().len(), 1);
        assert_eq!(db["paid"][0]["qty"], 2);
    }

    #[test]
    fn 미달이면_마감_뒤에만_환불_대기에_뜬다() {
        let m = menu(5);
        let mut db = empty();
        paid(&mut db, &m, "Ra", 1);
        let before = item_view(&db, &m[0], 20261025).unwrap();
        assert_eq!(before["state"], "open");
        assert!(before["refund_due"].as_array().unwrap().is_empty(), "마감 전에는 환불 목록이 없다");
        let after = item_view(&db, &m[0], 20261026).unwrap();
        assert_eq!(after["state"], "short");
        assert_eq!(after["refund_due"].as_array().unwrap().len(), 1);
        assert!(mark_refunded(&mut db, "Ra", "샤인머스캣"));
        assert!(item_view(&db, &m[0], 20261026).unwrap()["refund_due"].as_array().unwrap().is_empty(), "보낸 뒤에는 빠진다");
    }

    #[test]
    fn 성사되면_환불_목록이_없다() {
        let m = menu(0);
        let mut db = empty();
        paid(&mut db, &m, "Ra", 2);
        paid(&mut db, &m, "Rb", 1);
        assert_eq!(item_view(&db, &m[0], 20261020).unwrap()["state"], "full");
        let v = item_view(&db, &m[0], 20261026).unwrap();
        assert_eq!(v["state"], "done");
        assert!(v["refund_due"].as_array().unwrap().is_empty());
    }

    #[test]
    fn 대기는_연락처가_있어야_하고_마감_뒤엔_안_받는다() {
        let m = menu(0);
        let mut db = empty();
        assert!(wait_add(&mut db, &m, "샤인머스캣", 1, "", "", 20261020, 0).is_err());
        assert!(wait_add(&mut db, &m, "아메리카노", 1, "", "010-1111-2222", 20261020, 0).is_err());
        assert!(wait_add(&mut db, &m, "샤인머스캣", 0, "", "010-1111-2222", 20261020, 0).is_err());
        assert!(wait_add(&mut db, &m, "샤인머스캣", 1, "", "010-1111-2222", 20261026, 0).is_err());
        let a = wait_add(&mut db, &m, "샤인머스캣", 1, "가", "010-1111-2222", 20261020, 0).unwrap();
        let b = wait_add(&mut db, &m, "샤인머스캣", 1, "나", "010-3333-4444", 20261020, 0).unwrap();
        assert_eq!(position(&db, a["id"].as_i64().unwrap()), Some(1));
        assert_eq!(position(&db, b["id"].as_i64().unwrap()), Some(2));
        assert_ne!(a["key"], b["key"]);
    }

    #[test]
    fn 남의_열쇠로는_취소가_안_되고_결제한_것은_취소가_안_된다() {
        let m = menu(0);
        let mut db = empty();
        let a = wait_add(&mut db, &m, "샤인머스캣", 1, "", "010-1111-2222", 20261020, 0).unwrap();
        let id = a["id"].as_i64().unwrap();
        assert!(wait_cancel(&mut db, id, Some("wrong")).is_err());
        assert_eq!(db["wait"][0]["state"], "waiting");
        db["wait"][0]["state"] = json!("paid");
        assert!(wait_cancel(&mut db, id, a["key"].as_str()).unwrap_err().contains("넘길 수"));
        db["wait"][0]["state"] = json!("waiting");
        wait_cancel(&mut db, id, a["key"].as_str()).unwrap();
        assert_eq!(db["wait"][0]["state"], "cancelled");
        assert_eq!(position(&db, id), None);
    }

    #[test]
    fn 자리가_나면_순서대로_차례가_가고_시간이_지나면_다음_사람() {
        let mut db = empty();
        let full = menu(0);
        let a = wait_add(&mut db, &full, "샤인머스캣", 2, "", "010-1111-2222", 20261020, 0).unwrap()["id"].as_i64().unwrap();
        let b = wait_add(&mut db, &full, "샤인머스캣", 1, "", "010-3333-4444", 20261020, 0).unwrap()["id"].as_i64().unwrap();
        assert!(tick(&mut db, &full, 20261020, 10).is_empty(), "자리가 없으면 아무도 차례가 아니다");
        // 자리가 하나 났다: 앞사람(2개)이 안 되면 뒷사람도 기다린다 — 새치기 없음.
        assert!(tick(&mut db, &menu(1), 20261020, 20).is_empty());
        // 둘 났다: 앞사람 차례.
        let got = tick(&mut db, &menu(2), 20261020, 30);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0]["id"], a);
        assert_eq!(got[0]["until"], 30 + 24 * 3600);
        // 같은 두 자리로 또 부르면 이미 차례 받은 몫이 있어 아무도 추가되지 않는다.
        assert!(tick(&mut db, &menu(2), 20261020, 40).is_empty());
        // 24시간 안에 결제하지 않았다 → 만료, 뒷사람 차례.
        let got = tick(&mut db, &menu(2), 20261021, 30 + 24 * 3600);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0]["id"], b);
        assert_eq!(db["wait"].as_array().unwrap().iter().find(|w| w["id"] == a).unwrap()["state"], "expired");
    }

    #[test]
    fn 차례를_받고_결제하면_그_줄이_닫힌다() {
        let mut db = empty();
        let m0 = menu(0);
        let a = wait_add(&mut db, &m0, "샤인머스캣", 1, "", "010-1111-2222", 20261020, 0).unwrap()["id"].as_i64().unwrap();
        tick(&mut db, &menu(1), 20261020, 5);
        let key = db["wait"][0]["key"].as_str().unwrap().to_string();
        assert!(!link_rows(&mut db, "Rw", a, "wrong"), "열쇠가 틀리면 묶지 않는다");
        assert!(link_rows(&mut db, "Rw", a, &key));
        paid_rows(&mut db, &m0, &json!({ "address": "Rw", "items": [{ "name": "샤인머스캣", "qty": 1 }] }));
        assert_eq!(db["wait"][0]["state"], "paid");
        assert_eq!(db["paid"][0]["order"], "Rw");
    }

    #[test]
    fn 마감된_품목은_차례를_주지_않는다() {
        let mut db = empty();
        wait_add(&mut db, &menu(0), "샤인머스캣", 1, "", "010-1111-2222", 20261020, 0).unwrap();
        assert!(tick(&mut db, &menu(5), 20261026, 5).is_empty());
    }

    #[test]
    fn 송장은_숫자만_받고_아는_택배사는_조회_링크를_준다() {
        let mut db = empty();
        assert!(ship_set(&mut db, "Ra", "CJ대한통운", "12-34", 0).is_err());
        let r = ship_set(&mut db, "Ra", "CJ대한통운", "6012-3456-7890", 0).unwrap();
        assert_eq!(r["number"], "601234567890");
        assert!(r["url"].as_str().unwrap().ends_with("601234567890"));
        assert!(r["url"].as_str().unwrap().starts_with("https://"));
        let other = ship_set(&mut db, "Rb", "동네택배", "601234567890", 0).unwrap();
        assert!(other["url"].is_null(), "모르는 택배사는 링크 없이 번호만");
        assert_eq!(ship_for(&db, "Ra").unwrap()["carrier"], "CJ대한통운");
        for c in CARRIERS { assert!(tracking_url(c, "601234567890").unwrap().starts_with("https://")); }
    }

    #[test]
    fn 남은_수는_결제_장부로_세고_환불하면_돌아온다() {
        let m = menu(5);
        let mut db = empty();
        paid(&mut db, &m, "Ra", 2);
        assert_eq!(adjusted_menu_with(&db, &m)[0]["stock"], 3);
        assert!(adjusted_menu_with(&db, &m)[1].get("stock").is_none(), "보통 품목은 그대로");
        mark_refunded(&mut db, "Ra", "샤인머스캣");
        assert_eq!(adjusted_menu_with(&db, &m)[0]["stock"], 5);
    }

    #[test]
    fn 손님_화면에는_남의_연락처가_안_나간다() {
        let src = include_str!("groupbuy.rs");
        let body = src.split("pub fn public_wait_state").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(!body.contains("contact"), "손님 쪽 응답에 연락처가 섞였다");
    }

    #[test]
    fn 자리가_있으면_대기로_잠그지_못한다() {
        let mut db = json!({});
        assert_eq!(public_wait_check(&db, &menu(5), "샤인머스캣", 1, "010-1111-2222", 10).unwrap_err(), SEAT_FREE);
        assert!(public_wait_check(&db, &menu(5), "샤인머스캣", 99, "010-1111-2222", 10).is_err(), "99개로 가게를 잠글 수 없다");
        // 세 개가 필요한데 두 개만 남았으면 기다릴 수 있다.
        assert!(public_wait_check(&db, &menu(2), "샤인머스캣", 3, "010-1111-2222", 10).is_ok());
        wait_add(&mut db, &menu(0), "샤인머스캣", 1, "", "010-1111-2222", 20261020, 0).unwrap();
        assert!(public_wait_check(&db, &menu(0), "샤인머스캣", 1, "01011112222", 10).is_err(), "같은 연락처로 두 번 서지 못한다");
        assert!(public_wait_check(&db, &menu(0), "샤인머스캣", 1, "010-9999-0000", 10).is_ok());
        // 앞분이 차례를 받아 둔 한 자리는 비어 있는 자리가 아니다.
        assert_eq!(tick(&mut db, &menu(1), 20261020, 20).len(), 1);
        assert!(public_wait_check(&db, &menu(1), "샤인머스캣", 1, "010-9999-0000", 30).is_ok());
    }

    #[test]
    fn 결제하는_동안_이름과_수량을_못_바꾼다() {
        let old = menu(5);
        let paying = |n: i64| std::collections::HashMap::from([("샤인머스캣".to_string(), n)]);
        assert!(guard_paying(&old, &old, &paying(1)).is_ok());
        assert!(guard_paying(&old, &json!([]), &paying(1)).is_err(), "지우면 들어온 돈이 명단에서 빠진다");
        let mut renamed = old.clone();
        renamed[0]["name"] = json!("샤인머스캣 특");
        assert!(guard_paying(&old, &renamed, &paying(1)).is_err());
        assert!(guard_paying(&old, &renamed, &paying(0)).is_ok());
        assert!(guard_paying(&old, &menu(4), &paying(1)).is_err());
        assert!(guard_paying(&old, &menu(6), &paying(1)).is_ok(), "늘리는 것은 된다");
    }

    #[test]
    fn 마감_뒤_한_분을_환불해도_진행한_공동구매는_미달이_아니다() {
        let mut db = json!({ "paid": [
            { "order": "Ra", "item": "샤인머스캣", "qty": 2, "rvn": 1.0, "refunded": false },
            { "order": "Rb", "item": "샤인머스캣", "qty": 1, "rvn": 1.0, "refunded": false }] });
        let state = |db: &Value| item_view(db, &menu(5)[0], 20261026).unwrap();
        assert_eq!(state(&db)["state"], "done");
        assert!(mark_refunded_on(&mut db, "Rb", None, 20261026));
        assert_eq!(state(&db)["state"], "done");
        assert!(state(&db)["refund_due"].as_array().unwrap().is_empty(), "나머지 분들 돈을 돌려주라고 하면 안 된다");
        // 마감 전에 환불했으면 그 수는 모인 것이 아니다.
        db["paid"][1]["refunded_ymd"] = json!(20261020);
        assert_eq!(state(&db)["state"], "short");
        assert_eq!(state(&db)["refund_due"].as_array().unwrap().len(), 1, "이미 돌려준 분은 다시 안 뜬다");
    }

    #[test]
    fn 차례보다_적게_주문해도_나머지는_그분_몫이다() {
        let db = json!({ "wait": [{ "id": 7, "item": "차례시험", "qty": 3, "state": "offered", "until": 9_999 }], "links": { "Rkept": 7 } });
        let m = json!([{ "name": "차례시험", "price": 1, "stock": 3, "group": { "pickup": "2026-11-05", "deadline": "2026-10-25", "min": 1 } }]);
        assert_eq!(kept_for(&db, &db["wait"][0], 100), 3);
        crate::stock::hold("Rkept", &m, &json!([{ "name": "차례시험", "qty": 1 }]), 100).unwrap();
        assert_eq!(kept_for(&db, &db["wait"][0], 110), 2);
        assert_eq!(kept_for(&db, &db["wait"][0], 100 + 9 * 60), 3, "안 낸 주문이 풀리면 다시 그분 몫");
    }
}
