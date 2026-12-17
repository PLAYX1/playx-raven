//! 장터 「노래」 주간 순위가 읽는 것 — **읽기 전용 GET 뿐**. (2026-12-17)
//!
//! 순위 셈은 화면 쪽 지갑 core(`core/market/music-chart.ts`)가 한다. 여기는 화면 CSP 를 넓히지 않으려고 대신 받아다 주기만 한다.
//!   · 받는 주소의 공개 장부: 출처 a = 공개 Blockbook · 출처 b = 우리 사이트의 Insight 중계(폰 `musicChartSession.ts` 와 같은 두 곳).
//!   · 운영자 곡 목록: `song_payto::CATALOG_URL`.
//! 주소는 여기서 만든다 — 화면이 아무 주소나 부르게 하지 않는다. 보내는 것은 릴레이 글·공개 장부에 이미 있는 주소뿐이고, 내 지갑 정보·돈·서명은 없다.
use serde_json::Value;
use std::time::Duration;

const BOOK: &str = "https://blockbook.ravencoin.org/api/v2";
const INSIGHT: &str = "https://ravenvault.ex.erci.se/api/chain-b";
const MAX_BYTES: usize = 2_000_000;
const MAX_FROM: u32 = 1000;

/// 부를 주소. 주소 모양·출처·쪽 번호가 틀리면 None.
pub fn url_of(address: &str, source: &str, from: u32) -> Option<String> {
    let raw = crate::electrum::base58check(address).ok()?;
    if raw.len() != 21 || !matches!(raw[0], 60 | 122) { return None; }
    match source {
        "a" if from == 0 => Some(format!("{BOOK}/address/{address}?details=txs&pageSize=1000&page=1")),
        "b" if from <= MAX_FROM && from % 50 == 0 => Some(format!("{INSIGHT}/addrs/{address}/txs?from={from}&to={}", from + 50)),
        _ => None,
    }
}

/// 한 주소의 거래들(받은 JSON 그대로 — 모양 확인은 core direct-history normalizeTx 가 한다). 없는 주소(404)는 null.
#[tauri::command]
pub async fn market_chart_address(address: String, source: String, from: Option<u32>) -> Result<Value, String> {
    let url = url_of(address.trim(), &source, from.unwrap_or(0)).ok_or("주소가 올바르지 않아요.")?;
    let mut r = reqwest::Client::builder().timeout(Duration::from_secs(8)).redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|_| "연결을 준비하지 못했어요.")?
        .get(url).header("Accept", "application/json").send().await.map_err(|_| "공개 장부에 닿지 못했어요.")?;
    if r.status().as_u16() == 404 { return Ok(Value::Null); }
    if !r.status().is_success() { return Err("공개 장부를 읽지 못했어요.".into()); }
    let mut body: Vec<u8> = Vec::new();
    while let Some(c) = r.chunk().await.map_err(|_| "받는 중에 끊겼어요.")? {
        if body.len() + c.len() > MAX_BYTES { return Err("공개 장부 답이 너무 커요.".into()); }
        body.extend_from_slice(&c);
    }
    serde_json::from_slice(&body).map_err(|_| "공개 장부 답을 읽지 못했어요.".into())
}

/// 운영자 곡 목록(공개 문서 그대로 — 모양 확인은 core chartSongsFromSongCatalog).
#[tauri::command]
pub async fn market_song_catalog() -> Result<Value, String> { crate::song_payto::fetch_catalog().await }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_two_read_only_places_and_real_addresses() {
        let a = "RNGDRFWckcucuJ3Yurrq34MazDzMX3QjHB";
        assert_eq!(url_of(a, "a", 0).unwrap(), format!("https://blockbook.ravencoin.org/api/v2/address/{a}?details=txs&pageSize=1000&page=1"));
        assert_eq!(url_of(a, "b", 50).unwrap(), format!("https://ravenvault.ex.erci.se/api/chain-b/addrs/{a}/txs?from=50&to=100"));
        for (x, s, f) in [(a, "c", 0), (a, "a", 50), (a, "b", 7), (a, "b", 1050), ("R../../tx", "a", 0), ("", "a", 0), ("RNGDRFWckcucuJ3Yurrq34MazDzMX3QjHC", "a", 0)] {
            assert!(url_of(x, s, f).is_none(), "{x} {s} {f}");
        }
        let me = include_str!("market_chart.rs");
        let body = &me[..me.find("#[cfg(test)]").unwrap()];
        for word in [".post(", "call_rpc", "sign", "broadcast", "sendtx"] { assert!(!body.contains(word), "읽기 전용: {word}"); }
    }
}
