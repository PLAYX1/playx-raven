//! 쪽지를 받는 사람의 우체국에도 넣는다(12-22) — 폰 `core/talk/dm-relays.ts` 의 `deliveryTargets` 와 같은 규칙.
//!
//! 여태 데스크탑 쪽지는 고정 네 곳에만 올라갔다. 받는 사람이 다른 우체국만 보고 있으면 늦거나 못 받는다.
//! - 받는 사람의 「쪽지 받는 곳」(kind 10050) 전부, 없으면 그 사람 우체국(10002 + `rv-post-1`). 사람마다 최대 3곳.
//! - 🔴 남이 적은 주소다: `clean_relay_url` 검사를 통과한 것만, 붙을 때는 `connect_ws` 가 공개 IP 로 확인한 곳에만 붙는다. 5초.
//! - 덤이다. 늘 뒤에서 하고, 실패해도 보낸 쪽지의 결과는 바뀌지 않는다.
//! - 가게 쪽지는 물음도 가게 칸으로 한다. 넣을 때는 한 번 쓰고 닫는 연결이라 사람 열쇠 글과 한 연결에 섞이지 않는다.

use crate::relay_share::{clean_relay_url, is_default, relays_from_list, EXTRA_SECS, LIST_KIND, PER_PERSON};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;

pub(crate) const DM_LIST_KIND: i64 = 10050;
const KNOWN_SECS: i64 = 3600;
const EMPTY_SECS: i64 = 600;
const MEMORY_MAX: usize = 1000;
static MEMORY: Mutex<Option<HashMap<String, (i64, Vec<String>)>>> = Mutex::new(None);
/// 이 길로 동시에 붙는 곳의 상한.
static SEM: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(6);

/// 10050 의 `relay` 표에서 쓸 수 있는 주소(앞 20개 표 · 검사 통과 · 겹침 빼기 · 최대 3).
pub(crate) fn relays_from_dm_list(e: &Value) -> Vec<String> {
    if e["kind"].as_i64() != Some(DM_LIST_KIND) { return vec![]; }
    let mut out: Vec<String> = Vec::new();
    for t in e["tags"].as_array().into_iter().flatten().take(20) {
        if t[0].as_str() != Some("relay") { continue; }
        let Some(u) = t[1].as_str().and_then(clean_relay_url) else { continue };
        if !out.contains(&u) { out.push(u); }
        if out.len() >= PER_PERSON { break; }
    }
    out
}

fn newest(events: &[Value], who: &str, kind: i64) -> Option<Value> {
    events.iter()
        .filter(|e| e["kind"].as_i64() == Some(kind) && e["pubkey"].as_str() == Some(who))
        .max_by(|a, b| {
            let at = |e: &Value| e["created_at"].as_i64().unwrap_or(0);
            at(a).cmp(&at(b)).then_with(|| b["id"].as_str().cmp(&a["id"].as_str()))
        })
        .cloned()
}

/// 이 사람 겉봉을 더 넣을 곳. 이미 늘 올리는 기본 릴레이는 뺀다.
pub(crate) fn targets_for(events: &[Value], who: &str) -> Vec<String> {
    let dm = newest(events, who, DM_LIST_KIND).map(|e| relays_from_dm_list(&e)).unwrap_or_default();
    if !dm.is_empty() { return dm.into_iter().filter(|u| !is_default(u)).collect(); }
    let Some(list) = newest(events, who, LIST_KIND) else { return vec![] };
    let office = list["tags"].as_array().into_iter().flatten()
        .any(|t| t[0].as_str() == Some("t") && t[1].as_str() == Some(crate::post_office::POST_TAG));
    if office { relays_from_list(&list, PER_PERSON, false) } else { vec![] }
}

fn remembered(who: &str, at: i64) -> Option<Vec<String>> {
    let g = MEMORY.lock().unwrap_or_else(|e| e.into_inner());
    let (seen, list) = g.as_ref()?.get(who)?;
    let keep = if list.is_empty() { EMPTY_SECS } else { KNOWN_SECS };
    (at - seen < keep).then(|| list.clone())
}
fn remember(who: &str, at: i64, list: Vec<String>) {
    let mut g = MEMORY.lock().unwrap_or_else(|e| e.into_inner());
    let m = g.get_or_insert_with(HashMap::new);
    if m.len() >= MEMORY_MAX { m.clear(); }
    m.insert(who.to_string(), (at, list));
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// 이미 기본 릴레이가 받은 겉봉들을 받는 사람의 우체국에도 넣는다. 기다리지 않는다.
pub(crate) fn deliver_later(shop: bool, wraps: Vec<(String, Value)>) {
    // 시험·regtest 에서는 바깥으로 나가지 않는다.
    if cfg!(test) || (cfg!(feature = "regtest-harness") && std::env::var("RV_HARNESS_RELAY").is_ok_and(|u| !u.is_empty())) { return; }
    if wraps.is_empty() { return; }
    tauri::async_runtime::spawn(async move {
        let at = now();
        let mut ask: Vec<&str> = wraps.iter().map(|(w, _)| w.as_str()).filter(|w| remembered(w, at).is_none()).collect();
        ask.sort_unstable();
        ask.dedup();
        ask.truncate(100);
        if !ask.is_empty() {
            let filter = vec![json!({ "kinds": [DM_LIST_KIND, LIST_KIND], "authors": ask, "limit": ask.len() * 4 })];
            let got = if shop { crate::nostrpub::shop_query(filter).await } else { crate::nostrpub::query_filters(filter).await.map(|(e, _)| e) };
            // 못 물었으면 기억하지 않는다. 서명이 틀린 목록은 릴레이가 지어낸 것이다.
            let Ok(events) = got else { return };
            let events: Vec<Value> = events.into_iter().filter(crate::relay::verify).collect();
            for who in ask { remember(who, at, targets_for(&events, who)); }
        }
        let runs = wraps.iter().flat_map(|(who, wrap)| {
            remembered(who, at).unwrap_or_default().into_iter().map(move |url| put(url, wrap))
        });
        futures_util::future::join_all(runs).await;
    });
}

async fn put(url: String, wrap: &Value) {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    let Ok(_permit) = SEM.acquire().await else { return };
    let id = wrap["id"].as_str().unwrap_or_default();
    let run = async {
        let Ok(mut ws) = crate::relay_share::connect_ws(&url).await else { return };
        if ws.send(Message::Text(json!(["EVENT", wrap]).to_string().into())).await.is_err() { return; }
        // 받았다는 답까지 보고 닫는다 — 먼저 닫으면 못 읽고 버리는 릴레이가 있다.
        for _ in 0..20 {
            let Some(Ok(m)) = ws.next().await else { return };
            let Message::Text(t) = m else { continue };
            let Ok(v) = serde_json::from_str::<Value>(&t) else { continue };
            if v[0].as_str() == Some("OK") && v[1].as_str() == Some(id) { break; }
        }
        let _ = ws.close(None).await;
    };
    let _ = tokio::time::timeout(std::time::Duration::from_secs(EXTRA_SECS), run).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(kind: i64, who: &str, at: i64, tags: Value) -> Value {
        json!({ "id": format!("{at:064x}"), "kind": kind, "pubkey": who, "created_at": at, "tags": tags })
    }

    #[test]
    fn the_inbox_list_wins_and_strange_addresses_are_dropped() {
        let e = ev(DM_LIST_KIND, "a", 10, json!([
            ["relay", "ws://plain.example.com"], ["relay", "wss://127.0.0.1"], ["relay", "wss://box.local"], ["relay", "wss://h.example.com:8443"],
            ["r", "wss://not-a-relay-tag.example.com"],
            ["relay", "wss://One.example.com/"], ["relay", "wss://one.example.com"], ["relay", "wss://nos.lol"], ["relay", "wss://two.example.com/api/relay"], ["relay", "wss://three.example.com"]
        ]));
        let office = ev(LIST_KIND, "a", 99, json!([["r", "wss://office.example.com"], ["t", crate::post_office::POST_TAG]]));
        // 기본 릴레이(nos.lol)는 이미 올렸으니 뺀다. 세 곳까지만 본다.
        assert_eq!(targets_for(&[e, office], "a"), vec!["wss://one.example.com", "wss://two.example.com/api/relay"]);
    }

    #[test]
    fn without_an_inbox_list_only_a_real_office_is_used() {
        let plain = ev(LIST_KIND, "a", 5, json!([["r", "wss://plain.example.com"]]));
        assert!(targets_for(&[plain.clone()], "a").is_empty(), "우체국 표가 없는 릴레이에는 쪽지를 맡기지 않는다");
        let office = ev(LIST_KIND, "a", 6, json!([["r", "wss://office.example.com"], ["t", crate::post_office::POST_TAG]]));
        assert_eq!(targets_for(&[plain, office.clone()], "a"), vec!["wss://office.example.com"]);
        assert!(targets_for(&[office], "b").is_empty(), "남의 목록을 쓰지 않는다");
    }

    #[test]
    fn the_newest_list_is_used_and_empty_answers_are_asked_again_sooner() {
        let old = ev(DM_LIST_KIND, "a", 1, json!([["relay", "wss://old.example.com"]]));
        let new = ev(DM_LIST_KIND, "a", 2, json!([["relay", "wss://new.example.com"]]));
        assert_eq!(targets_for(&[new, old], "a"), vec!["wss://new.example.com"]);
        remember("full", 0, vec!["wss://x.example.com".into()]);
        remember("none", 0, vec![]);
        assert!(remembered("full", EMPTY_SECS + 1).is_some() && remembered("full", KNOWN_SECS).is_none());
        assert!(remembered("none", EMPTY_SECS - 1).is_some() && remembered("none", EMPTY_SECS).is_none());
    }

    #[test]
    fn addresses_go_through_the_pinned_connection_only() {
        let src = include_str!("dm_relays.rs").split("#[cfg(test)]").next().unwrap();
        assert!(src.contains("relay_share::connect_ws(") && !src.contains("connect_async"));
        assert!(crate::relay_share::needs_pinning("wss://one.example.com"));
    }
}
