//! 12-07 「내가 산 파일 나눠 주기」 — 산 사람 컴퓨터도 잠긴 파일(RV-LOCK 암호문)을 다른 컴퓨터에 나눠 준다(비트토렌트처럼, IPFS 위에서).
//!
//! 대표 방향(12-07): 파일 전달은 IPFS 위의 비트토렌트처럼 · 바탕은 레이븐코인 + IPFS · 전달 길에 회사 서버 없음.
//!
//! ## 무엇을 하나
//!
//! - **붙잡기**: 구매자 화면(lock-ui)이 잠긴 파일을 이 컴퓨터 IPFS(kubo `cat` = 비트스왑, 가진 컴퓨터 아무 데서나)로 받고
//!   조각 인증 + 평문 해시까지 맞은 뒤 `seed_keep(verified=true)` 를 부른다 → 그 CID 를 pin 한다. 그래서 청소(repo gc)에 안 지워지고,
//!   다음에 열 때 판매자 컴퓨터가 꺼져 있어도 이 컴퓨터에서 바로 읽는다. 열기 전(열쇠 받기 전)에 `verified=false` 로 미리 받아 둘 수도 있다.
//!   CID 자체가 확인이다 — kubo 는 받은 블록마다 해시를 CID 와 맞춰 본다.
//! - **나눠 주기(기본 켜짐)**: 확인된 것만, 켜져 있고 오늘 상한 아래일 때 `routing/provide` 로 「이 컴퓨터도 가지고 있다」를 알린다.
//!   실제로 보내는 것은 kubo 비트스왑(다른 컴퓨터가 달라고 하면 가진 블록을 준다)이다. 대가 없음.
//! - **하루 상한(기본 2GB)**: kubo `stats/bitswap` 의 DataSent(데몬이 켜진 뒤 누적 — 이 컴퓨터 전체가 비트스왑으로 보낸 양)를
//!   하루(UTC) 단위로 센다. 넘으면 그날은 새로 알리지 않는다.
//!
//! ## 🔴 kubo 로 못 하는 것(정직하게)
//!
//! kubo 0.43 에는 **바이트 단위 대역 상한이 없다**. 자원 관리자(Swarm.ResourceMgr)는 연결·스트림·메모리 수만 막는다.
//! 비트스왑이 블록을 내주는 것을 데몬을 다시 켜지 않고 끌 방법도 없다(`Bitswap.ServerEnabled` 는 데몬 전체 설정 — 판매자 자기 곡
//! 전달까지 멈추고, 다시 켜야 적용). 그리고 kubo 기본 Provide.Strategy="all" 은 가진 블록을 22시간마다 스스로 다시 알린다.
//! 그래서 이 파일의 상한·끄기는 **레이븐볼트가 따로 알리는 것만** 멈춘다. 화면에도 그렇게 적는다.
//!
//! ## 하지 않는 것
//!
//! - 열쇠를 다루지 않는다(이 파일에 lockkey 읽기·쓰기 없음 — 시험이 본다). 붙잡는 것은 암호문뿐.
//! - 지우지 않는다. 산 파일은 사람이 고르기 전까지 그대로 둔다(지울 때도 `pin rm` → `repo gc` 만, 블록 폴더를 직접 건드리지 않는다).
//! - 폰·웹은 나눠 주지 않는다 — 이 파일은 데스크탑 앱에만 있다.
use serde_json::{json, Value};

const SETTINGS: &str = "seed-settings.json";
const LEDGER: &str = "seed-buys.json";
const METER: &str = "seed-meter.json";
pub const DEFAULT_CAP_MB: u64 = 2000;
/// 판매자 컴퓨터: 저장 한도는 두지 않는다. 대신 남은 공간이 이 아래면 화면에 알린다.
pub const LOW_DISK_BYTES: u64 = 10 * 1_000_000_000;
const ITEMS_MAX: usize = 5000;
/// 판매자 상태판(31407) 신호가 이 안이면 「지금 영업 중」(손님 쪽 core seller-status 와 같은 12분).
pub const SELLER_OPEN_SEC: i64 = 12 * 60;

fn now() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0) }
fn read_json(name: &str) -> Option<Value> { std::fs::read(crate::paths::app_file(name)).ok().and_then(|b| serde_json::from_slice(&b).ok()) }
fn write_json(name: &str, v: &Value) -> Result<(), String> {
    let p = crate::paths::app_file(name);
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(v).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &p).map_err(|e| e.to_string())
}
fn hex64(s: &str) -> bool { s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }
fn asset_ok(a: &str) -> bool { !a.is_empty() && a.len() <= 120 && a.bytes().all(|b| b.is_ascii_graphic()) }

/// (켜짐, 하루 상한 MB). 켜짐 기본값 = 켜짐.
pub fn settings() -> (bool, u64) {
    let v = read_json(SETTINGS).unwrap_or(json!({}));
    (v["on"].as_bool().unwrap_or(true), v["capMb"].as_u64().unwrap_or(DEFAULT_CAP_MB).clamp(100, 200_000))
}

/* ── 하루 미터 ───────────────────────────────────────────────────── */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Meter { pub day: i64, pub sent: u64, pub last: u64 }

/// kubo DataSent 읽은 값 하나를 미터에 더한다. 값은 데몬이 켜진 뒤 누적이라, 지난 값보다 작으면 데몬이 다시 켜진 것 —
/// 그때는 읽은 값 전체가 새로 보낸 양이다. 날(UTC)이 바뀌면 0 부터.
pub fn meter_step(m: Meter, reading: u64, today: i64) -> Meter {
    let delta = if reading >= m.last { reading - m.last } else { reading };
    let sent = if m.day == today { m.sent.saturating_add(delta) } else { delta };
    Meter { day: today, sent, last: reading }
}
pub fn capped(sent: u64, cap_mb: u64) -> bool { sent >= cap_mb.saturating_mul(1_000_000) }
/// 레이븐볼트가 따로 알릴까: 켜짐 · 확인됨 · 오늘 상한 아래.
pub fn should_announce(on: bool, verified: bool, sent: u64, cap_mb: u64) -> bool { on && verified && !capped(sent, cap_mb) }

fn meter_load() -> Meter {
    let v = read_json(METER).unwrap_or(json!({}));
    Meter { day: v["day"].as_i64().unwrap_or(0), sent: v["sent"].as_u64().unwrap_or(0), last: v["last"].as_u64().unwrap_or(0) }
}
async fn bitswap_sent() -> Option<u64> {
    let r = reqwest::Client::new().post(format!("{}/stats/bitswap", crate::ports::IPFS_API)).timeout(std::time::Duration::from_secs(10)).send().await.ok()?;
    if !r.status().is_success() { return None; }
    r.json::<Value>().await.ok()?.get("DataSent").and_then(Value::as_u64)
}
/// 미터를 지금 값으로. 파일창고가 꺼져 있으면 지난 값 그대로(오늘이 아니면 0).
pub async fn meter_now() -> Meter {
    let m = meter_load();
    let today = now() / 86_400;
    let Some(reading) = bitswap_sent().await else { return if m.day == today { m } else { Meter { day: today, sent: 0, last: m.last } } };
    let next = meter_step(m, reading, today);
    let _ = write_json(METER, &json!({ "day": next.day, "sent": next.sent, "last": next.last }));
    next
}

/* ── 산 파일 목록 ─────────────────────────────────────────────────── */

/// 목록에 한 줄 더한다(같은 CID 는 하나 — 확인됨은 한 번 켜지면 꺼지지 않는다). 상한을 넘으면 오래된 것부터 목록에서만 뺀다(pin 은 그대로).
pub fn ledger_add(items: &mut Vec<Value>, cid: &str, asset: &str, verified: bool, at: i64) {
    if let Some(it) = items.iter_mut().find(|i| i["cid"].as_str() == Some(cid)) {
        if verified { it["verified"] = json!(true); }
        it["at"] = json!(at);
        return;
    }
    items.push(json!({ "cid": cid, "asset": asset, "verified": verified, "at": at }));
    if items.len() > ITEMS_MAX {
        items.sort_by_key(|i| i["at"].as_i64().unwrap_or(0));
        let extra = items.len() - ITEMS_MAX;
        items.drain(..extra);
    }
}
fn ledger() -> Vec<Value> { read_json(LEDGER).and_then(|v| v["items"].as_array().cloned()).unwrap_or_default() }

async fn kubo(path: &str, secs: u64) -> bool {
    match reqwest::Client::new().post(format!("{}/{path}", crate::ports::IPFS_API)).timeout(std::time::Duration::from_secs(secs)).send().await {
        Ok(r) => r.status().is_success(),
        Err(_) => false,
    }
}
/// 「이 컴퓨터도 가지고 있다」 알리기. 새 kubo 는 `routing/provide`, 옛 kubo 는 `dht/provide`(arcade_keep 과 같다).
async fn announce(cid: &str) -> bool {
    let q = format!("arg={cid}&recursive=true");
    kubo(&format!("routing/provide?{q}"), 120).await || kubo(&format!("dht/provide?{q}"), 120).await
}

/* ── 판매자 컴퓨터가 지금 켜져 있나(31407) ─────────────────────────── */

/// 판매자 상태판 글 하나 → 그 신호 시각(지금 영업 중일 때만). 서명·작성자·모양·12분을 본다.
pub fn seller_open_at(e: &Value, door: &str, now: i64) -> Option<i64> {
    if e["kind"].as_i64() != Some(crate::seller_status::SELLER_STATUS_KIND) || e["pubkey"].as_str() != Some(door) || !crate::relay::verify(e) { return None; }
    let at = e["created_at"].as_i64()?;
    let c: Value = serde_json::from_str(e["content"].as_str()?).ok()?;
    if c["kind"].as_str() != Some(crate::seller_status::SELLER_STATUS_FORMAT) || c["state"].as_str() != Some("open") || c["at"].as_i64() != Some(at) { return None; }
    (at <= now + 120 && now - at <= SELLER_OPEN_SEC).then_some(at)
}

/* ── 화면 명령 ───────────────────────────────────────────────────── */

/// 상태: 켜짐 · 상한 · 오늘 보낸 양 · 산 파일 수 · 남은 공간(10GB 아래면 lowDisk).
#[tauri::command]
pub async fn seed_state() -> Result<Value, String> {
    let (on, cap_mb) = settings();
    let m = meter_now().await;
    let items = ledger();
    let verified = items.iter().filter(|i| i["verified"].as_bool() == Some(true)).count();
    let disk = crate::post_core::disk_free_total();
    Ok(json!({
        "on": on, "capMb": cap_mb, "todayBytes": m.sent, "capped": capped(m.sent, cap_mb),
        "files": items.len(), "verified": verified,
        "diskFree": disk.map(|d| d.0), "lowDisk": disk.map(|d| d.0 < LOW_DISK_BYTES).unwrap_or(false),
    }))
}

#[tauri::command]
pub async fn seed_settings_set(on: bool, cap_mb: u64) -> Result<Value, String> {
    write_json(SETTINGS, &json!({ "on": on, "capMb": cap_mb.clamp(100, 200_000) }))?;
    seed_state().await
}

/// 산 파일 하나를 이 컴퓨터에 붙잡는다(없으면 가진 컴퓨터 아무 데서나 받아 온다 — kubo 가 블록마다 CID 를 확인).
/// verified = 화면이 조각 인증·평문 해시까지 맞췄다. 그때만 (켜짐·상한 아래면) 알린다.
#[tauri::command]
pub async fn seed_keep(cid: String, asset: String, verified: bool) -> Result<Value, String> {
    let cid = cid.trim().to_string();
    if !crate::arcade::cid_ok(&cid) { return Err("CID 모양이 아니에요.".into()); }
    if !asset_ok(&asset) { return Err("상품 이름이 올바르지 않아요.".into()); }
    let pinned = crate::ipfs::pin_add(cid.clone()).await.is_ok();
    if pinned {
        let mut items = ledger();
        ledger_add(&mut items, &cid, &asset, verified, now());
        write_json(LEDGER, &json!({ "v": 1, "items": items }))?;
    }
    let (on, cap_mb) = settings();
    let m = meter_now().await;
    let announced = pinned && should_announce(on, verified, m.sent, cap_mb) && announce(&cid).await;
    Ok(json!({ "pinned": pinned, "announced": announced, "capped": capped(m.sent, cap_mb) }))
}

/// 판매자 창구(열쇠 내주는 컴퓨터)가 지금 켜져 있나 — 판매자 상태판(31407) 신호가 12분 안이면 open.
/// door = 판매자 창구 공개키(곡 링크 deliver.door · 상태판 작성자와 같은 열쇠).
#[tauri::command]
pub async fn seed_seller_open(door: String) -> Result<Value, String> {
    if !hex64(&door) { return Err("판매자 번호 모양이 아니에요.".into()); }
    let evs = crate::nostrpub::nostr_query_authors(vec![crate::seller_status::SELLER_STATUS_KIND], vec![door.clone()], 5).await.unwrap_or_default();
    let t = now();
    let at = evs.iter().filter_map(|e| seller_open_at(e, &door, t)).max();
    Ok(json!({ "open": at.is_some(), "at": at }))
}

/// 30분 바퀴(auto_deliver::start 의 보관 바퀴)에서: 미터만 맞춘다(데몬이 다시 켜지기 전 값을 놓치지 않게).
pub async fn tick() { let _ = meter_now().await; }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 미터는_하루마다_새로_데몬이_다시_켜지면_읽은_값_전체() {
        let m = meter_step(Meter::default(), 500, 10);
        assert_eq!(m, Meter { day: 10, sent: 500, last: 500 });
        let m = meter_step(m, 800, 10);
        assert_eq!(m.sent, 800);
        let m = meter_step(m, 100, 10);
        assert_eq!((m.sent, m.last), (900, 100), "데몬 재시작 — 100 전체가 새로 보낸 양");
        let m = meter_step(m, 150, 11);
        assert_eq!((m.day, m.sent), (11, 50), "날이 바뀌면 그날 보낸 것만");
    }
    #[test]
    fn 알리기는_켜짐_확인됨_상한_아래일_때만() {
        assert!(should_announce(true, true, 0, 2000));
        assert!(!should_announce(false, true, 0, 2000), "꺼짐");
        assert!(!should_announce(true, false, 0, 2000), "확인 전(미리 받기)은 알리지 않음");
        assert!(!should_announce(true, true, 2_000_000_000, 2000), "2GB 넘음");
        assert!(should_announce(true, true, 1_999_999_999, 2000));
    }
    #[test]
    fn 기본은_켜짐_2gb() {
        let _lock = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let dir = crate::paths::test_fixture_root().join(format!("test-seed-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::env::set_var("PLAYX_RAVEN_HOME", &dir);
        assert_eq!(settings(), (true, 2000));
        write_json(SETTINGS, &json!({ "on": false, "capMb": 5 })).unwrap();
        assert_eq!(settings(), (false, 100), "상한은 100MB 아래로 안 내려간다");
        std::env::remove_var("PLAYX_RAVEN_HOME");
        let _ = std::fs::remove_dir_all(&dir);
    }
    #[test]
    fn 목록은_cid_하나에_한_줄_확인됨은_유지() {
        let mut v = Vec::new();
        ledger_add(&mut v, "QmA", "RV.M.A", false, 1);
        ledger_add(&mut v, "QmA", "RV.M.A", true, 2);
        ledger_add(&mut v, "QmA", "RV.M.A", false, 3);
        assert_eq!(v.len(), 1);
        assert_eq!(v[0]["verified"], json!(true));
        for i in 0..(ITEMS_MAX + 3) { ledger_add(&mut v, &format!("Qm{i}"), "X", true, 10 + i as i64); }
        assert_eq!(v.len(), ITEMS_MAX);
        assert!(!v.iter().any(|i| i["cid"] == json!("QmA")), "넘치면 오래된 줄부터 목록에서만 뺀다");
    }
    #[test]
    fn 판매자_신호는_12분_안의_open_만() {
        let sk = [7u8; 32];
        let door = crate::wallet_link::pubkey_of(&sk).unwrap();
        let ev = |state: &str, at: i64| {
            let c = json!({ "kind": crate::seller_status::SELLER_STATUS_FORMAT, "state": state, "at": at });
            crate::shopkey::sign_with(&sk, crate::seller_status::SELLER_STATUS_KIND, json!([["d", "rv.seller-status"]]), &c.to_string(), at).unwrap()
        };
        let t = 1_800_000_000;
        assert_eq!(seller_open_at(&ev("open", t - 60), &door, t), Some(t - 60));
        assert_eq!(seller_open_at(&ev("open", t - SELLER_OPEN_SEC - 1), &door, t), None, "오래된 신호");
        assert_eq!(seller_open_at(&ev("closed", t - 60), &door, t), None);
        assert_eq!(seller_open_at(&ev("open", t - 60), &"ab".repeat(32), t), None, "다른 판매자");
        let mut bad = ev("open", t - 60); bad["content"] = json!(bad["content"].as_str().unwrap().replace("open", "opeN"));
        assert_eq!(seller_open_at(&bad, &door, t), None, "서명 깨짐");
    }
    #[test]
    fn 열쇠는_건드리지_않는다() {
        let src = include_str!("seed.rs");
        let body = src.split("#[cfg(test)]").next().unwrap();
        for bad in ["lockkey::", "lock_secret", "put_named_key", "get_named_key", "send_to_address", "sendtoaddress", "repo/gc", "remove_dir"] {
            assert!(!body.contains(bad), "{bad}");
        }
    }
}
