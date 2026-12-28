//! 「폰으로 송장 찍기」 — 송장만 넣을 수 있는 임시 문(12-29).
//!
//! 택배로 파는 가게는 손님 화면이 이미 https 터널로 열려 있다. 그 주소의 `/ship` 을 QR 로 열면
//! 아이폰·안드로이드 모두 앱 없이 카메라로 송장을 찍을 수 있다(카메라는 https 에서만 열린다).
//!
//! 🔴 사장·직원 열쇠와 섞지 않는다. 이 문의 열쇠로 할 수 있는 일은 둘뿐이다:
//!    안 보낸 주문의 **이름·전화 끝 네 자리·물건** 보기, 그 주문에 송장 넣기.
//!    받는 곳(주소)·전화 전체·돈·지갑은 이 문으로 나가지 않는다.
//! 🔴 이 컴퓨터는 열쇠를 메모리에만 둔다(폰은 그 탭의 sessionStorage — 탭을 닫으면 없어진다). QR 을 닫거나 두 시간이 지나거나 앱을 끄면 사라진다. 연결된 폰을 끊으면 그 폰이 받아 간 문도 닫는다.
//! 🔴 오가는 글은 봉함(shopseal)이다 — 터널 회사도 이름을 읽지 못한다. 열쇠는 주소의 `#` 뒤에 있어 서버로 가지 않는다.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;

pub const KEEP_SECS: i64 = 2 * 60 * 60;
const CLOCK: u64 = 300;

struct Session { token: String, until: i64, seen: HashMap<String, i64>, /** 이 문의 주소를 받아 간 폰 연결. */ links: Vec<String> }
static NOW_OPEN: Mutex<Option<Session>> = Mutex::new(None);

/// 바깥에서 닿아도 되는 길. 화면과 글자·카메라 부품은 빈 껍데기이고, 자료는 `/ship/box` 의 봉함 안에서만 나간다.
pub fn door_path(path: &str) -> bool {
    matches!(path, "/ship" | "/ship.bundle.js" | "/ship-sheet.bundle.js" | "/ship/box")
}

fn fresh(now: i64) -> Session {
    let b: [u8; 32] = rand::random();
    Session { token: hex::encode(b), until: now + KEEP_SECS, seen: HashMap::new(), links: Vec::new() }
}

/// 열려 있으면 그 문, 아니면 새 문. 확인과 열기를 한 잠금에서 한다(QR 과 폰이 함께 열어도 한쪽이 끊기지 않게).
fn ensure(now: i64, link: Option<&str>) -> (String, i64) {
    let mut g = NOW_OPEN.lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref().is_some_and(|s| now >= s.until) { *g = None; }
    let s = g.get_or_insert_with(|| fresh(now));
    if let Some(l) = link.filter(|l| !s.links.iter().any(|x| x == l)) { s.links.push(l.into()); }
    (s.token.clone(), s.until)
}

/// 폰 연결을 끊었다. 그 폰이 이 문을 받아 갔으면 닫는다.
pub fn close_for_link(link: &str) {
    let mut g = NOW_OPEN.lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref().is_some_and(|s| s.links.iter().any(|l| l == link)) { *g = None; }
}

#[cfg(test)]
fn open_at(now: i64) -> String {
    *NOW_OPEN.lock().unwrap_or_else(|e| e.into_inner()) = Some(fresh(now));
    ensure(now, None).0
}
#[cfg(test)]
pub fn open_for_test(now: i64) -> String { open_at(now) }

fn token_at(now: i64) -> Option<String> {
    let mut g = NOW_OPEN.lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref().is_some_and(|s| now >= s.until) { *g = None; }
    g.as_ref().map(|s| s.token.clone())
}

/// 같은 요청을 두 번 받지 않는다. 그 사이 문이 닫히거나 새 QR 로 바뀌었어도 거절한다.
fn first_time(token: &str, nonce: &str, ts: i64, now: i64) -> Result<(), (u16, &'static str)> {
    if now.abs_diff(ts) > CLOCK { return Err((401, "SEAL_CLOCK")); }
    let mut g = NOW_OPEN.lock().unwrap_or_else(|e| e.into_inner());
    let Some(s) = g.as_mut().filter(|s| s.token == token && now < s.until) else { return Err((404, "SHIP_CLOSED")) };
    s.seen.retain(|_, at| now - *at <= 2 * CLOCK as i64);
    if s.seen.contains_key(nonce) { return Err((409, "SEAL_REPLAY")); }
    if s.seen.len() >= 2048 { return Err((429, "SEAL_BUSY")); }
    s.seen.insert(nonce.into(), now);
    Ok(())
}

/// 폰에 보일 만큼만 남긴다.
fn for_phone(desk: &Value) -> Value {
    let rows: Vec<Value> = desk["orders"].as_array().into_iter().flatten().filter(|o| o["sent"].is_null()).map(|o| {
        let digits: String = o["ship"]["phone"].as_str().unwrap_or("").chars().filter(char::is_ascii_digit).collect();
        let items: Vec<Value> = o["items"].as_array().into_iter().flatten().map(|i| json!({ "name": i["name"], "qty": i["qty"] })).collect();
        json!({ "order": o["order"], "name": o["ship"]["name"], "phone": digits[digits.len().saturating_sub(4)..].to_string(), "items": items })
    }).collect();
    json!({ "orders": rows, "carriers": desk["carriers"] })
}

/// `POST /ship/box` 의 몸. (상태, 봉한 답 또는 평문 오류)
pub fn answer(state: &crate::server::ServerState, body: &[u8], now: i64) -> (u16, Value) {
    let closed = || (404, json!({ "code": "SHIP_CLOSED" }));
    let Some(token) = token_at(now) else { return closed() };
    let Ok(env) = serde_json::from_slice::<Value>(body) else { return (400, json!({ "code": "SEAL_BAD" })) };
    let Ok(desk) = crate::shopseal::desk_key() else { return (500, json!({ "code": "SEAL_UNAVAILABLE" })) };
    let opened = match crate::shopseal::open_request(desk.secret(), &[("ship".into(), token.clone())], &env) {
        Ok(o) => o,
        Err(crate::shopseal::OpenFail::NoToken) => return closed(),
        Err(_) => return (400, json!({ "code": "SEAL_BAD" })),
    };
    let (status, out) = match first_time(&token, &opened.nonce, opened.ts, now) {
        Err((s, code)) => (s, json!({ "code": code })),
        Ok(()) => match (opened.method.as_str(), opened.path.as_str()) {
            ("GET", "/api/ship-box/list") => match crate::order_desk::desk_for(state) {
                Ok(v) => (200, for_phone(&v)),
                Err(_) => (503, json!({ "code": "DESK_BUSY" })),
            },
            ("POST", "/api/ship-box/set") => match serde_json::from_value(opened.body["rows"].clone()).map_err(|_| String::new()).and_then(|r| crate::order_desk::ship_many(r, now)) {
                Ok(v) => (200, v),
                Err(e) => (400, json!({ "code": "BAD_ROWS", "error": e })),
            },
            _ => (404, json!({ "code": "SEAL_PATH" })),
        },
    };
    (200, crate::shopseal::seal_response(&opened.ctx, status, Some(&out), None))
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// 지금 열린 문의 주소(없으면 새로 연다). 밖에서 열리는 https 주소가 없으면 None.
/// QR 과 연결된 폰(wallet_link 의 `ship`)이 같은 문을 쓴다 — 하나가 열 때 다른 하나가 끊기지 않게.
pub fn door_url(t: i64, link: Option<&str>) -> Result<Option<(String, i64)>, String> {
    let at = crate::tunnel::public_base(String::new(), 0);
    let base = at["base"].as_str().unwrap_or("").trim_end_matches('/');
    if at["public"] != true || !base.starts_with("https://") { return Ok(None); }
    let key = crate::shopseal::desk_key()?.public_hex();
    let (token, until) = ensure(t, link);
    Ok(Some((format!("{base}/ship#t={token}&k={key}"), until)))
}

/// 문을 열고 QR 을 준다. 밖에서 열리는 https 주소가 없으면 카메라가 안 열리므로 문도 열지 않는다.
#[tauri::command(async)]
pub fn ship_box_open() -> Result<Value, String> {
    let Some((url, until)) = door_url(now(), None)? else { return Ok(json!({ "public": false })) };
    Ok(json!({ "public": true, "svg": crate::server::qr_svg(url)?, "until": until }))
}

#[tauri::command(async)]
pub fn ship_box_close() {
    *NOW_OPEN.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 폰에는_이름_끝번호_물건만_간다() {
        let v = for_phone(&json!({ "carriers": ["우체국"], "check": [{ "order": "Rz" }], "orders": [
            { "order": "Ra", "items": [{ "name": "귤", "qty": 2, "price": 9 }], "ship": { "name": "홍길동", "phone": "010-1234-5678", "address": "비밀 주소", "memo": "비밀 메모", "refund": "Rx" }, "sent": null },
            { "order": "Rb", "items": [], "ship": { "name": "보낸사람", "phone": "", "address": "" }, "sent": { "number": "1" } } ] }));
        assert_eq!(v, json!({ "carriers": ["우체국"], "orders": [{ "order": "Ra", "name": "홍길동", "phone": "5678", "items": [{ "name": "귤", "qty": 2 }] }] }));
    }

    #[test]
    fn 문은_시간이_지나거나_새_qr_이면_닫힌다() {
        let _g = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner()); // 라우터 시험과 같은 문을 쓴다
        ship_box_close();
        assert!(token_at(100).is_none());
        let a = open_at(100);
        assert_eq!(a.len(), 64);
        assert_eq!(first_time(&a, "n1", 100, 100), Ok(()));
        assert_eq!(first_time(&a, "n1", 100, 101), Err((409, "SEAL_REPLAY")));
        assert_eq!(first_time(&a, "n2", 100, 100 + CLOCK as i64 + 1), Err((401, "SEAL_CLOCK")));
        assert_eq!(ensure(101, Some("폰1")).0, a, "열려 있으면 같은 문을 준다");
        close_for_link("폰2");
        assert_eq!(token_at(102).as_deref(), Some(a.as_str()), "받아 간 적 없는 연결을 끊어도 그대로");
        close_for_link("폰1");
        assert!(token_at(102).is_none(), "받아 간 폰을 끊으면 닫힌다");
        let b = open_at(200);
        assert_eq!(first_time(&a, "n3", 200, 200), Err((404, "SHIP_CLOSED")), "옛 QR 은 안 열린다");
        assert_eq!(first_time(&b, "n3", 200, 200), Ok(()));
        assert!(token_at(200 + KEEP_SECS).is_none());
        ship_box_close();
    }

    #[test]
    fn 여는_길은_네_개뿐이다() {
        for p in ["/ship", "/ship/box", "/ship.bundle.js", "/ship-sheet.bundle.js"] { assert!(door_path(p)); }
        for p in ["/ship/", "/ship/box/", "/ship/../admin", "/admin", "/api/scan/sealed", "/api/admin/orders", "/shipping"] { assert!(!door_path(p)); }
    }
}
