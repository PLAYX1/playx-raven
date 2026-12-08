//! 12-06 이 컴퓨터 안의 주소들(가게 서버 포트 · 파일창고 API · 파일창고 게이트웨이) 한 곳.
//!
//! 기본(출시) 빌드에서는 예전 값 그대로다: http://127.0.0.1:5001 · http://127.0.0.1:8080. (가게 서버 포트는 시험 실행에서 server::serve_test 가 따로 연다.)
//! `test-profile` 기능으로 빌드하고 `RV_TEST_PROFILE` 을 준 시험 실행에서만 다른 값을 쓴다(test_profile.rs) —
//! 같은 맥에서 앱 두 개를 띄워도 대표 앱(8790)·파일창고(5001·8080)에 닿지 않게.
use std::fmt;

pub fn ipfs_api_base() -> String {
    #[cfg(feature = "test-profile")]
    if let Some(p) = crate::test_profile::get() { return p.ipfs_api.clone(); }
    "http://127.0.0.1:5001".to_string()
}
pub fn ipfs_gw_base() -> String {
    #[cfg(feature = "test-profile")]
    if let Some(p) = crate::test_profile::get() { return p.ipfs_gw.clone(); }
    "http://127.0.0.1:8080".to_string()
}

/// 12-09 이 컴퓨터 AI 연결(MCP) 창구 — 127.0.0.1 전용(mcp_local.rs). 빈 번호를 골랐다:
/// 8790 가게 서버(0.0.0.0·터널) · 8791 게임 미리보기 · 8767/8766 노드 · 5001/8080 파일창고 · 4001 파일창고 이웃과 겹치지 않는다.
pub const MCP_LOCAL_PORT: u16 = 8792;

/// `format!("{API}/add")` 처럼 쓰던 상수 자리에 그대로 들어가는 주소(글자로 찍힐 때 값을 읽는다).
#[derive(Clone, Copy)]
pub struct Addr(fn() -> String);
impl fmt::Display for Addr { fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str(&(self.0)()) } }
impl Addr { pub fn get(&self) -> String { (self.0)() } }
fn api_v0() -> String { format!("{}/api/v0", ipfs_api_base()) }
/// 파일창고 API(`…/api/v0`).
pub const IPFS_API: Addr = Addr(api_v0);
/// 파일창고 게이트웨이(`http://127.0.0.1:8080`).
pub const IPFS_GW: Addr = Addr(ipfs_gw_base);

#[cfg(test)]
mod tests {
    #[test]
    fn 기본값은_예전_그대로() {
        assert_eq!(super::IPFS_API.to_string(), "http://127.0.0.1:5001/api/v0");
        assert_eq!(format!("{}/ipfs/x", super::IPFS_GW), "http://127.0.0.1:8080/ipfs/x");
    }

    #[test]
    fn ai_연결_포트는_다른_자리와_겹치지_않는다() {
        let taken = [crate::server::PORT, crate::arcade_preview::PREVIEW_PORT, crate::node_keeper::DEFAULT_PORT, 8766, 5001, 8080, 4001];
        assert!(!taken.contains(&super::MCP_LOCAL_PORT));
    }
}
