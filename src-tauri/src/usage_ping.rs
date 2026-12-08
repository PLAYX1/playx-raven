//! 익명 사용 통계(12-03 대표 승인) — 켜진 날 하루 한 번, 네 칸만: `{platform:"desktop", os, version, day}`.
//! 12-08(대표 승인): 선택 칸 `t` — 화면이 달마다 새로 만드는 무작위 16바이트 hex(32자, 지갑·기기 정보와 무관).
//! 모양(소문자 hex 32자)이 아니면 싣지 않는다. 서버는 sha256 만 남긴다.
//!
//! 주소·공개키·이름·기기 번호·IP 를 몸에 싣지 않는다(서버도 받지 않는다 — ravenvault 저장소 release-site/api/gateway.mjs
//! `parsePing` 이 네 칸 밖의 칸이 있으면 거절). 하루 한 번·켜고 끄기는 화면(src/usage-ping.ts)이 정하고, 여기서는 몸을 만들어 보낸다.
//! 결과는 기다리지 않는다(실패해도 앱은 그대로).

use serde_json::{json, Value};

pub const PING_URL: &str = "https://ravenvault.ex.erci.se/api/rvn/ping";

pub fn os_name() -> &'static str {
    if cfg!(target_os = "windows") { "windows" } else if cfg!(target_os = "macos") { "mac" } else if cfg!(target_os = "linux") { "linux" } else { "other" }
}
fn day_ok(d: &str) -> bool {
    let b = d.as_bytes();
    b.len() == 10 && b[4] == b'-' && b[7] == b'-' && b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}
fn token_ok(t: &str) -> bool {
    t.len() == 32 && t.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
/// 보낼 몸 — 이 네 칸 + 모양이 맞는 t 하나뿐.
pub fn body(day: &str, t: Option<&str>) -> Option<Value> {
    let mut b = day_ok(day).then(|| json!({ "platform": "desktop", "os": os_name(), "version": env!("CARGO_PKG_VERSION"), "day": day }))?;
    if let Some(t) = t.filter(|t| token_ok(t)) { b["t"] = json!(t); }
    Some(b)
}

/// 개발 빌드(디버그)는 보내지 않는다 — 대표·개발 기계의 시험 실행이 「켜진 날」로 세지지 않게.
pub const SENDS: bool = !cfg!(debug_assertions);

/// 보낼 HTTP 손 — 넘겨주기(리다이렉트)를 따라가지 않는다(정해진 한 주소 말고는 몸을 보내지 않는다).
fn client() -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("RavenVault")
        .build()
        .ok()
}

/// 돌려줌: "sent"(보내기 시작함 — 결과는 기다리지 않는다) · "dev"(개발 빌드라 안 보냄).
/// 앱이 잠겨 있으면 이 부름 자체가 거절된다(app_lock) — 화면은 그때 오늘 날짜를 적지 않고 다음에 다시 시도한다.
#[tauri::command]
pub async fn usage_ping(day: String, t: Option<String>) -> Result<String, String> {
    let b = body(&day, t.as_deref()).ok_or("날짜를 확인해 주세요.")?;
    if !SENDS { return Ok("dev".into()); }
    let c = client().ok_or("통계를 보내지 못했어요.")?;
    // 결과는 보지 않는다 — 게이트웨이 계약: 오류여도 다시 보내지 않는다(하루 한 번 시도가 전부).
    tauri::async_runtime::spawn(async move { let _ = c.post(PING_URL).json(&b).send().await; });
    Ok("sent".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dev_builds_do_not_send() {
        // 시험(디버그)에서는 늘 꺼져 있다.
        assert!(!SENDS);
        assert!(client().is_some());
    }

    #[test]
    fn only_four_fields_and_no_identity() {
        let b = body("2026-12-03", None).unwrap();
        let keys: Vec<&String> = b.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 4);
        for k in ["platform", "os", "version", "day"] { assert!(b.get(k).is_some(), "{k}"); }
        assert_eq!(b["platform"], "desktop");
        assert!(["windows", "mac", "linux", "other"].contains(&b["os"].as_str().unwrap()));
        let v = b["version"].as_str().unwrap();
        assert!(v.split('.').count() == 3 && v.split('.').all(|p| !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit())), "서버 PING_VERSION 모양");
        let text = b.to_string();
        for bad in ["address", "pubkey", "R", "bc1", "id\"", "name"] { assert!(!text.contains(&format!("\"{bad}")), "{bad}"); }
    }

    #[test]
    fn day_is_checked() {
        assert!(body("2026-12-03", None).is_some());
        for bad in ["2026-1-03", "20261203", "2026-12-03x", "../etc/pass", ""] { assert!(body(bad, None).is_none(), "{bad}"); }
    }

    #[test]
    fn month_token_is_the_only_extra_field_and_is_checked() {
        let good = "0123456789abcdef0123456789abcdef";
        let b = body("2026-12-08", Some(good)).unwrap();
        assert_eq!(b.as_object().unwrap().len(), 5);
        assert_eq!(b["t"], good);
        for bad in ["", "0123456789ABCDEF0123456789ABCDEF", "0123456789abcdef", "0123456789abcdef0123456789abcdef0", "g123456789abcdef0123456789abcdef", "../../../../../../../../etc/passw"] {
            let b = body("2026-12-08", Some(bad)).unwrap();
            assert!(b.get("t").is_none(), "{bad}");
            assert_eq!(b.as_object().unwrap().len(), 4);
        }
    }
}
