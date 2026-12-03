//! 익명 사용 통계(12-03 대표 승인) — 켜진 날 하루 한 번, 네 칸만: `{platform:"desktop", os, version, day}`.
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
/// 보낼 몸 — 이 네 칸뿐.
pub fn body(day: &str) -> Option<Value> {
    day_ok(day).then(|| json!({ "platform": "desktop", "os": os_name(), "version": env!("CARGO_PKG_VERSION"), "day": day }))
}

#[tauri::command]
pub async fn usage_ping(day: String) -> Result<(), String> {
    let b = body(&day).ok_or("날짜를 확인해 주세요.")?;
    let c = reqwest::Client::builder().timeout(std::time::Duration::from_secs(8)).user_agent("RavenVault").build().map_err(|_| "통계를 보내지 못했어요.")?;
    // 결과는 보지 않는다 — 게이트웨이 계약: 오류여도 다시 보내지 않는다(하루 한 번 시도가 전부).
    let _ = c.post(PING_URL).json(&b).send().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_four_fields_and_no_identity() {
        let b = body("2026-12-03").unwrap();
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
        assert!(body("2026-12-03").is_some());
        for bad in ["2026-1-03", "20261203", "2026-12-03x", "../etc/pass", ""] { assert!(body(bad).is_none(), "{bad}"); }
    }
}
