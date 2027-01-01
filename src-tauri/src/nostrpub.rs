//! 릴레이에 글 올리기 — **노드가 대신 나간다.**
//!
//! ## 왜 브라우저가 직접 안 하나
//!
//! 지갑 화면은 `connect-src 'self'` 다. 12단어가 그 페이지의 localStorage 에
//! 있어서, 실수로도 밖으로 새지 못하게 **바깥으로 나가는 길을 아예 막아** 뒀다.
//! 릴레이에 직접 올리려면 그 문을 셋 열어야 하고, 그 순간 이 지갑의 제일 강한
//! 방어가 사라진다. 실제로 그래서 "어느 릴레이도 받지 못했습니다" 가 났다.
//!
//! 그래서 브라우저는 **이미 서명된 글**만 넘기고, 바깥으로 나가는 일은 노드가
//! 한다. 서명은 브라우저에서 끝나므로 **개인키는 여기까지 오지 않는다.**

use serde_json::{json, Value};

const RELAYS: [&str; 4] = [
    // PLAY X 가 늘 켜 두는 릴레이(N100). 새 사용자 글을 지우지 않고 남긴다 —
    // damus·nos.lol 은 새 열쇠의 글을 OK 라 답하고 버리는 일이 있었다(11-05 실측).
    "wss://playx.taile277f6.ts.net/relay",
    "wss://relay.damus.io",
    "wss://nos.lol",
    "wss://relay.primal.net",
];

// 시험 전용 — 공개 우체국을 건드리지 않고 이 컴퓨터 안의 가짜 우체국들로 바꿔 끼운다(이 시험의 실 안에서만).
#[cfg(test)]
thread_local! { static TEST_TARGETS: std::cell::RefCell<Option<Vec<String>>> = const { std::cell::RefCell::new(None) }; }

/// 올릴 곳 전부 — **우리 릴레이를 맨 앞에.**
///
/// 🔴 남의 릴레이 세 곳에만 올리면, 그 셋이 우리를 차단하는 날 모든 가게가
/// 한꺼번에 장터에서 사라진다. 우리 것에도 같이 둔다.
///
/// 공개 릴레이를 **버리지는 않는다.** 우리가 문을 닫아도 공지가 남아야
/// 하고, 그게 이 판이 탈중앙인 이유다. 우리 릴레이는 빠른 길일 뿐
/// 유일한 길이 아니다.
fn targets() -> Vec<String> {
    // regtest 시험 전용(기본 빌드에는 없다): 공개 릴레이에 가짜 사슬 글을 올리지 않게 한 곳만 쓴다.
    #[cfg(feature = "regtest-harness")]
    if let Some(u) = std::env::var("RV_HARNESS_RELAY").ok().filter(|u| !u.is_empty()) {
        return vec![u];
    }
    #[cfg(test)]
    if let Some(u) = TEST_TARGETS.with(|t| t.borrow().clone()) {
        return u;
    }
    let mut out = vec![format!("ws://127.0.0.1:{}/api/relay", crate::server::PORT)];
    out.extend(RELAYS.iter().map(|s| s.to_string()));
    out
}

/// 서명된 이벤트 하나를 여러 릴레이에 올린다.
///
/// 한 곳이라도 받으면 성공으로 친다 — 릴레이는 언제든 하나씩 죽고, 그때마다
/// 사장에게 실패라고 말하면 아무도 안 쓴다.
#[tauri::command]
pub async fn nostr_publish(event: Value) -> Result<Value, String> {
    validate_publish_event(&event)?;
    // 11-12 「보내기 → 내 글 보임」: 이야기 글은 이 컴퓨터 릴레이 저장분에 **곧바로** 둔다(손님 서버가 꺼진 「지갑」 모드여도).
    //   화면의 「먼저 그리기」가 바깥 답을 기다리지 않고 방금 쓴 글을 그린다. 받는 규칙은 store 그대로다.
    if matches!(event.get("kind").and_then(Value::as_i64), Some(0 | 1 | 3 | 5 | 40 | 41 | 42 | 10003)) {
        crate::relay::absorb(vec![event.clone()]);
    }
    // 릴레이 나누기(docs/RELAY-SHARE.md §3): 내 이야기 글이면 이웃에도 같이 보낸다 — 기다리지 않고, 실패는 무시한다.
    crate::relay_share::forward(&event);
    let msg = serde_json::to_string(&json!(["EVENT", event]))
        .map_err(|e| format!("보낼 것을 만들지 못했습니다: {e}"))?;

    let mut ok: Vec<String> = Vec::new();
    let mut failed: Vec<Value> = Vec::new();
    // 🔴 **릴레이는 한꺼번에 묻는다. 줄 세우면 안 된다.**
    //
    //    예전에는 `for url in targets()` 안에서 `.await` 했다. 네 곳을
    //    차례로 돌면서 한 곳당 최대 7초를 기다리니 **최대 28초**다. 이야기
    //    화면은 글·이름표·방 목록을 세 번 읽으므로 **최대 84초**가 된다.
    //    그 화면은 아무도 안 쓴다.
    //
    //    한꺼번에 물으면 최대 7초다 — 제일 느린 한 곳만큼만 기다린다.
    //
    //    🔴 그리고 **전부 끝날 때까지 기다리지도 않는다.** 내 컴퓨터 안 릴레이와
    //    바깥 한 곳이 받으면 바로 "올렸어요" 다. 나머지는 뒤에서 계속 올린다
    //    (폰·웹과 같은 규칙). 느린 한 곳 때문에 글쓰기가 6초씩 멈추지 않는다.
    use futures_util::stream::{FuturesUnordered, StreamExt};
    let local = targets().into_iter().next().unwrap_or_default();
    let mut runs: FuturesUnordered<_> = targets()
        .into_iter()
        .map(|url| {
            let msg = msg.clone();
            async move { let r = send_one(&url, &msg).await; (url, r) }
        })
        .collect();
    let mut outside_ok = false;
    while let Some((url, r)) = runs.next().await {
        match r {
            Ok(()) => {
                if url != local { outside_ok = true; }
                ok.push(url);
            }
            Err(e) => failed.push(json!({ "relay": url, "why": e })),
        }
        if outside_ok { break; }
    }
    if !runs.is_empty() {
        let left = runs.len();
        tokio::spawn(async move { while runs.next().await.is_some() {} });
        failed.push(json!({ "relay": format!("나머지 {left}곳"), "why": "아직 답이 없어요(뒤에서 계속 올리는 중)." }));
    }
    if ok.is_empty() {
        return Err(format!(
            "{}곳 모두 받지 않았습니다. 인터넷이 되는지 확인해 주세요. 마지막 이유: {}",
            RELAYS.len() + 1,
            failed
                .last()
                .and_then(|f| f["why"].as_str())
                .unwrap_or("알 수 없음")
        ));
    }
    Ok(json!({ "ok": ok, "failed": failed }))
}

/// 이 컴퓨터 릴레이 말고 **바깥** 한 곳이라도 받았나. 인터넷이 끊겨도 내 릴레이는 받으므로, 쪽지는 이것으로 「갔다」를 정한다.
pub(crate) fn went_outside(sent: &Value) -> bool {
    outside_in(&targets(), sent)
}
/// 가게 칸으로 올린 것도 같은 규칙(shop_publish 는 진짜 주소로 적어 준다).
pub(crate) fn shop_went_outside(sent: &Value) -> bool {
    outside_in(&shop_targets().iter().map(|u| crate::relay_pool::real_url(u).to_string()).collect::<Vec<_>>(), sent)
}
fn outside_in(all: &[String], sent: &Value) -> bool {
    all.len() < 2 || sent["ok"].as_array().is_some_and(|ok| ok.iter().any(|u| u.as_str() != Some(all[0].as_str())))
}

/// 11-23 대표 결정: PLAY X 릴레이(N100)는 남의 「나만·친구만」을 받지 않는다 → 비공개 글·꾸러미는 **공용 릴레이에만**(폰과 같다).
/// 이 컴퓨터 릴레이(주인 글 지키기)에는 따로 바로 둔다.
fn private_targets() -> Vec<String> {
    RELAYS.iter().filter(|u| !u.contains("playx.")).map(|s| s.to_string()).collect()
}

/// 11-23 비공개 글·열쇠 꾸러미 올리기 — 공용 릴레이 **모든 답**을 기다려 (받은 곳, 안 받은 곳)을 돌려준다(폰 publish {all:true}).
/// 받은 곳·안 받은 곳은 공용 릴레이 기준이다. 이웃 전파(relay_share::forward)는 하지 않는다. 이 컴퓨터 릴레이에는 바로 둔다.
pub(crate) async fn publish_private_all(event: Value) -> Result<(Vec<String>, Vec<String>), String> {
    validate_private_event(&event)?;
    crate::relay::absorb(vec![event.clone()]);
    let msg = serde_json::to_string(&json!(["EVENT", event])).map_err(|e| format!("보낼 것을 만들지 못했습니다: {e}"))?;
    let runs = private_targets().into_iter().map(|url| { let msg = msg.clone(); async move { let r = send_one(&url, &msg).await; (url, r) } });
    let (mut ok, mut refused) = (Vec::new(), Vec::new());
    for (url, r) in futures_util::future::join_all(runs).await {
        if r.is_ok() { ok.push(url) } else { refused.push(url) }
    }
    Ok((ok, refused))
}

/// 11-23 꾸러미 쓰기 직전 읽기 — 지름길 없이 **모든 릴레이 답(또는 시간 끝)**까지(폰 query {all:true}). (글들, 닿은 곳 수).
pub(crate) async fn query_all_wait(filters: Vec<Value>) -> (Vec<Value>, usize) {
    let mut req = vec![json!("REQ"), json!("a1")];
    req.extend(filters);
    let Ok(req) = serde_json::to_string(&Value::Array(req)) else { return (vec![], 0) };
    let runs = targets().into_iter().map(|url| { let req = req.clone(); async move { read_one(&url, &req, "a1").await } });
    let got = futures_util::future::join_all(runs).await;
    let reached = got.iter().filter(|r| r.is_ok()).count();
    let mut seen: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    for e in got.into_iter().flatten().flatten() {
        if let Some(id) = e.get("id").and_then(Value::as_str) { seen.entry(id.to_string()).or_insert(e); }
    }
    (seen.into_values().collect(), reached)
}

pub(crate) async fn send_one(url: &str, msg: &str) -> Result<(), String> {
    let expected_id = serde_json::from_str::<Value>(msg).ok().and_then(|v| v[1]["id"].as_str().map(str::to_string)).ok_or("이벤트 ID가 없습니다.")?;
    // 11-12 연결 풀(relay_pool.rs): 이미 열린 연결로 보낸다 — 손잡기(0.5~0.9초)가 빠진다.
    // 릴레이는 ["OK", <id>, true|false, "이유"] 로 답한다. 그 답을 안 기다리면
    // "보냈다" 와 "받아졌다" 를 구별할 수 없다 — 받아지지 않은 글은 없는 글이다.
    // 릴레이 하나가 응답을 안 하면 거기서 멈춘다. 카운터에서 기다릴 시간이 아니다(붙기 포함 6초).
    crate::relay_pool::publish(url, msg, &expected_id, std::time::Duration::from_secs(6)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 11-23 비공개 글(4470)·열쇠 꾸러미는 이 컴퓨터 안 길로만 올린다 — 바깥 중계 검사는 거절한다.
    #[test]
    fn private_events_go_only_to_public_relays() {
        let t = private_targets();
        assert_eq!(t, vec!["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net"]);
        assert!(!t.iter().any(|u| u.contains("playx") || u.starts_with("ws://127.0.0.1")), "PLAY X 릴레이·이 컴퓨터 릴레이는 발행 대상이 아니다(이 컴퓨터는 absorb 로 따로)");
    }
    /// 12-02 점검: N100 릴레이가 꺼져도 글이 올라가야 한다 — 바깥 공용 릴레이가 2곳 이상 같이 있고, 한꺼번에 보내며 한 곳만 받아도 성공.
    #[test]
    fn n100_is_not_a_single_point() {
        let t = targets();
        let public = t.iter().filter(|u| u.starts_with("wss://") && !u.contains("playx.")).count();
        assert!(public >= 2, "공용 예비 릴레이가 모자란다: {t:?}");
        let src = include_str!("nostrpub.rs");
        assert!(src.contains("FuturesUnordered") && src.contains("if outside_ok { break; }"), "한꺼번에 보내고 바깥 한 곳이면 성공");
    }
    /// 가짜 우체국: 받은 것을 맡고, `#p`·종류가 맞으면 내준다.
    async fn fake_office() -> String {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message;
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", l.local_addr().unwrap());
        let kept = std::sync::Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
        tokio::spawn(async move {
            while let Ok((s, _)) = l.accept().await {
                let kept = kept.clone();
                tokio::spawn(async move {
                    let Ok(mut ws) = tokio_tungstenite::accept_async(s).await else { return };
                    while let Some(Ok(m)) = ws.next().await {
                        let Ok(v) = serde_json::from_str::<Value>(&m.to_string()) else { continue };
                        let mut out = vec![];
                        if v[0] == "EVENT" {
                            kept.lock().unwrap().push(v[1].clone());
                            out.push(json!(["OK", v[1]["id"], true, ""]));
                        } else if v[0] == "REQ" {
                            for e in kept.lock().unwrap().iter() {
                                if v[2]["#p"][0] == e["tags"][0][1] && v[2]["until"].as_i64().is_none_or(|u| e["created_at"].as_i64().unwrap() <= u) { out.push(json!(["EVENT", v[1], e])); }
                            }
                            out.push(json!(["EOSE", v[1]]));
                        }
                        for o in out { if ws.send(Message::text(o.to_string())).await.is_err() { return; } }
                    }
                });
            }
        });
        url
    }

    /// 2027-01-02 대표 「N100 꺼졌다고 작동이 꺼지는 건 아니지?」 — 실제로 끄지 않고 잰다.
    /// 꺼짐(붙지 않음)과 더 나쁜 것(붙었는데 대답이 없음) 둘 다에서 쪽지가 가고, 받는 사람이 읽는다.
    #[tokio::test]
    async fn letters_still_travel_when_the_n100_is_off() {
        let shut = { let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap(); format!("ws://{}", l.local_addr().unwrap()) };
        let mute = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mute_url = format!("ws://{}", mute.local_addr().unwrap());
        tokio::spawn(async move { let mut held = vec![]; while let Ok((s, _)) = mute.accept().await { held.push(s); } });
        for (name, n100) in [("꺼짐", shut.clone()), ("대답 없음", mute_url)] {
            let (a, b) = (fake_office().await, fake_office().await);
            // 맨 앞은 이 컴퓨터 우체국 자리 — 그것도 꺼진 채로 둔다(「지갑」 옛 설치).
            TEST_TARGETS.with(|t| *t.borrow_mut() = Some(vec![shut.clone(), n100, a, b]));
            let to = if name == "꺼짐" { "d" } else { "e" }.repeat(64);
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
            let wrap = crate::shopkey::sign_with(&[9u8; 32], 1059, json!([["p", to]]), "봉함", now).unwrap();
            let t = std::time::Instant::now();
            let sent = nostr_publish(wrap.clone()).await.unwrap();
            let sent_in = t.elapsed();
            assert!(went_outside(&sent), "{name}: 바깥으로 나가야 한다 {sent}");
            let t = std::time::Instant::now();
            let (got, done) = nostr_query_inbox(&to, now - 60).await.unwrap();
            let read_in = t.elapsed();
            println!("N100 {name}: 보내기 {}ms · 받기 {}ms", sent_in.as_millis(), read_in.as_millis());
            assert!(got.iter().any(|e| e["id"] == wrap["id"]) && done, "{name}: 받는 사람이 읽어야 한다");
            assert!(sent_in.as_secs_f32() < 2.0 && read_in.as_secs_f32() < 2.5, "{name}: 꺼진 곳을 기다리느라 느려지면 안 된다");
        }
        // 바깥이 모두 꺼졌으면 「갔다」고 하지 않는다.
        TEST_TARGETS.with(|t| *t.borrow_mut() = Some(vec![shut.clone(), shut]));
        let wrap = crate::shopkey::sign_with(&[9u8; 32], 1059, json!([["p", "f".repeat(64)]]), "봉함", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64).unwrap();
        let why = nostr_publish(wrap).await.unwrap_err();
        assert!(why.contains("모두 받지 않았습니다"), "{why}");
        TEST_TARGETS.with(|t| *t.borrow_mut() = None);
    }

    #[test]
    fn private_events_only_through_the_inside_path() {
        let mut sk = [0u8; 32];
        sk[31] = 7;
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
        let note = crate::shopkey::sign_with(&sk, 4470, json!([]), "{\"v\":1,\"a\":\"self\",\"c\":\"x\"}", t).unwrap();
        let circle = crate::shopkey::sign_with(&sk, 30078, json!([["d", crate::relay::CIRCLE_KEYS_D]]), "{}", t).unwrap();
        let backup = crate::shopkey::sign_with(&sk, 30078, json!([["d", "ravenvault/backup/v1"]]), "{}", t).unwrap();
        assert!(validate_publish_event(&note).is_err() && validate_publish_event(&circle).is_err());
        assert_eq!(validate_private_event(&note), Ok(()));
        assert_eq!(validate_private_event(&circle), Ok(()));
        assert!(validate_private_event(&backup).is_err(), "비공개 길은 비공개 글만");
        assert_eq!(validate_publish_event(&backup), Ok(()), "다른 30078 은 그대로");
    }

    fn synthetic(n: i64, at: i64) -> Value { json!({ "id": format!("{n:064x}"), "created_at": at }) }
    /// 가짜 릴레이: until 이하를 새것부터 limit 개.
    fn pager(all: Vec<Value>, eose_from: usize) -> impl FnMut(Option<i64>) -> std::future::Ready<Result<(Vec<Value>, bool), String>> {
        let mut calls = 0usize;
        move |until| {
            calls += 1;
            let mut v: Vec<Value> = all.iter().filter(|e| until.is_none_or(|u| e["created_at"].as_i64().unwrap() <= u)).cloned().collect();
            v.sort_by_key(|e| -e["created_at"].as_i64().unwrap());
            v.truncate(INBOX_PAGE);
            std::future::ready(Ok((v, calls < eose_from)))
        }
    }
    #[tokio::test]
    async fn inbox_pages_past_a_flood_and_reports_incomplete_reads() {
        // 450장(그중 가장 오래된 한 장이 진짜 끊기라고 치자) — 첫 쪽 200장만 읽으면 안 보인다.
        let flood: Vec<Value> = (0..450).map(|i| synthetic(i, 1_000_000 + i)).collect();
        let (got, done) = page_all(pager(flood.clone(), usize::MAX), 50).await.unwrap();
        assert!(done && got.len() == 450 && got.iter().any(|e| e["created_at"] == 1_000_000));
        // 둘째 쪽에서 EOSE 없이 끊김 → 다 읽은 것이 아니다.
        let (_, done) = page_all(pager(flood.clone(), 2), 50).await.unwrap();
        assert!(!done);
        // 쪽 수 상한에 닿아도 다 읽은 것이 아니다.
        let (_, done) = page_all(pager(flood, usize::MAX), 2).await.unwrap();
        assert!(!done);
        // 한 초에 한 쪽 넘게 몰려 더 나아갈 수 없으면 다 읽은 것이 아니다.
        let same: Vec<Value> = (0..300).map(|i| synthetic(i, 5)).collect();
        let (_, done) = page_all(pager(same, usize::MAX), 50).await.unwrap();
        assert!(!done);
        let (got, done) = page_all(pager((0..10).map(|i| synthetic(i, i)).collect(), usize::MAX), 50).await.unwrap();
        assert!(done && got.len() == 10);
    }

    /// 서명이 빠진 것을 넘기면 릴레이가 조용히 버린다 — 사람은 올린 줄 알고
    /// 기다린다. 나가기 전에 우리가 막는다.
    #[tokio::test]
    async fn an_unsigned_event_is_refused_before_it_leaves() {
        let e = json!({ "kind": 30402, "content": "x" });
        let r = nostr_publish(e).await;
        assert!(r.is_err());
        assert!(r.unwrap_err().contains("id"), "무엇이 빠졌는지 안 알려준다");
    }
}

/// 릴레이에서 **읽어다 준다.** 올리는 길만 있고 읽는 길이 없었다.
///
/// 그래서 지갑의 「내가 올린 것」은 한 번도 채워진 적이 없다 — 화면에는 자리가
/// 있는데 채울 방법이 없어서, 자기가 올린 글을 고치지도 지우지도 못했다.
/// 이유는 위와 같다: 지갑은 `connect-src 'self'` 라 릴레이를 못 읽는다.
///
/// 개인키는 여기까지 오지 않는다. **공개키만** 온다 — 누가 썼는지는 원래
/// 릴레이에 공개돼 있는 값이다.
pub async fn nostr_query(
    kinds: Vec<i64>,
    authors: Vec<String>,
    to_me: Vec<String>,
) -> Result<Value, String> {
    // 🔴 글쓴이를 안 적으면 릴레이 전체를 긁는 셈이다. 그런 요청을 계속 보내면
    // 릴레이가 우리를 차단하고, 그러면 모든 가게가 못 쓴다.
    let authors: Vec<String> = authors
        .into_iter()
        .filter(|a| a.len() == 64 && a.chars().all(|c| c.is_ascii_hexdigit()))
        .take(10)
        .collect();
    // 🔴 1:1 문의(겉봉)는 보낸 이가 임시 열쇠라 authors 로 못 찾는다.
    // 받는 이 태그로 찾는다.
    let to_me: Vec<String> = to_me
        .into_iter()
        .filter(|a| a.len() == 64 && a.chars().all(|c| c.is_ascii_hexdigit()))
        .take(3)
        .collect();
    if authors.is_empty() && to_me.is_empty() {
        return Err("누구 글인지 알려 주세요.".into());
    }
    let kinds = if kinds.is_empty() { vec![30402] } else { kinds };

    let sub = "q1";
    let mut f = serde_json::Map::new();
    f.insert("kinds".into(), json!(kinds));
    f.insert("limit".into(), json!(200));
    if !authors.is_empty() {
        f.insert("authors".into(), json!(authors));
    }
    if !to_me.is_empty() {
        f.insert("#p".into(), json!(to_me));
    }
    let req = serde_json::to_string(&json!(["REQ", sub, Value::Object(f)]))
    .map_err(|e| format!("보낼 것을 만들지 못했습니다: {e}"))?;

    let mut seen: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    // 🔴 **릴레이는 한꺼번에 묻는다. 줄 세우면 안 된다.**
    //
    //    예전에는 `for url in targets()` 안에서 `.await` 했다. 네 곳을
    //    차례로 돌면서 한 곳당 최대 7초를 기다리니 **최대 28초**다. 이야기
    //    화면은 글·이름표·방 목록을 세 번 읽으므로 **최대 84초**가 된다.
    //    그 화면은 아무도 안 쓴다.
    //
    //    한꺼번에 물으면 최대 7초다 — 제일 느린 한 곳만큼만 기다린다.
    // 한 곳이 죽어도 나머지에서 읽는다. 릴레이는 늘 하나씩 죽는다.
    let got = read_everywhere(&req, sub).await;
    for r in got {
        if let Ok(events) = r {
            for e in events {
                if let Some(id) = e.get("id").and_then(Value::as_str) {
                    seen.entry(id.to_string()).or_insert(e);
                }
            }
        }
    }
    let mut events: Vec<Value> = seen.into_values().collect();
    events.sort_by_key(|e| -(e.get("created_at").and_then(Value::as_i64).unwrap_or(0)));
    Ok(json!({ "events": events }))
}

/// 표(`t` 태그)로 좁혀 읽는다. **이야기 화면이 쓰는 길.**
///
/// 🔴 위 `nostr_query` 는 글쓴이를 안 적으면 거절한다 — 릴레이 전체를 긁다
///    차단당하지 않으려고 그렇게 해 뒀고, 그 걱정은 맞다. 다만 「레이븐
///    이야기를 보여 달라」는 통째로 긁는 것이 아니라 **좁은 물음**이다.
///    세상의 Nostr 앱이 다 이렇게 읽는다.
///
///    그래도 선은 지킨다: 표가 반드시 있어야 하고, 개수 상한이 있고,
///    종류를 안 적으면 안 읽는다. 「아무거나 다 줘」는 여전히 못 한다.
pub async fn nostr_query_tag(
    kinds: Vec<i64>,
    tag: String,
    tag_values: Vec<String>,
    limit: i64,
) -> Result<Vec<Value>, String> {
    if kinds.is_empty() {
        return Err("무엇을 읽을지 알려 주세요.".into());
    }
    // 한 글자짜리 태그만 쓴다(NIP-01). `t`(표)·`e`(가리키는 글) 같은 것.
    if tag.len() != 1 || !tag.chars().all(|c| c.is_ascii_alphabetic()) {
        return Err("태그가 올바르지 않습니다.".into());
    }
    let vals: Vec<String> = tag_values.into_iter().filter(|v| !v.is_empty()).take(8).collect();
    if vals.is_empty() {
        return Err("무엇으로 좁힐지 알려 주세요.".into());
    }
    let sub = "t1";
    let mut f = serde_json::Map::new();
    f.insert("kinds".into(), json!(kinds));
    f.insert(format!("#{tag}"), json!(vals));
    f.insert("limit".into(), json!(limit.clamp(1, 200)));
    let req = serde_json::to_string(&json!(["REQ", sub, Value::Object(f)]))
        .map_err(|e| format!("보낼 것을 만들지 못했습니다: {e}"))?;

    let mut seen: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    // 🔴 **릴레이는 한꺼번에 묻는다. 줄 세우면 안 된다.**
    //
    //    예전에는 `for url in targets()` 안에서 `.await` 했다. 네 곳을
    //    차례로 돌면서 한 곳당 최대 7초를 기다리니 **최대 28초**다. 이야기
    //    화면은 글·이름표·방 목록을 세 번 읽으므로 **최대 84초**가 된다.
    //    그 화면은 아무도 안 쓴다.
    //
    //    한꺼번에 물으면 최대 7초다 — 제일 느린 한 곳만큼만 기다린다.
    let got = read_everywhere(&req, sub).await;
    for r in got {
        if let Ok(events) = r {
            for e in events {
                if let Some(id) = e.get("id").and_then(Value::as_str) {
                    seen.entry(id.to_string()).or_insert(e);
                }
            }
        }
    }
    let mut out: Vec<Value> = seen.into_values().collect();
    out.sort_by_key(|e| -(e.get("created_at").and_then(Value::as_i64).unwrap_or(0)));
    Ok(out)
}

/// 정해진 사람들의 글을 읽는다. **이름표(프로필)를 찾을 때 쓴다.**
///
/// 🔴 위 `nostr_query` 는 글쓴이를 10명까지만 본다. 대화 한 화면에 서른
///    명이 나오는데 열 명만 물으면 **나머지는 영영 16진수로 남는다.**
///    이름표는 글 하나가 몇백 바이트라 쉰 명을 물어도 가볍다.
pub async fn nostr_query_authors(
    kinds: Vec<i64>,
    authors: Vec<String>,
    limit: i64,
) -> Result<Vec<Value>, String> {
    let authors: Vec<String> = authors
        .into_iter()
        .filter(|a| a.len() == 64 && a.chars().all(|c| c.is_ascii_hexdigit()))
        .take(50)
        .collect();
    if authors.is_empty() || kinds.is_empty() {
        return Ok(vec![]);
    }
    let sub = "a1";
    let req = serde_json::to_string(&json!([
        "REQ",
        sub,
        { "kinds": kinds, "authors": authors, "limit": limit.clamp(1, 200) }
    ]))
    .map_err(|e| format!("보낼 것을 만들지 못했습니다: {e}"))?;

    let mut seen: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    // 🔴 **릴레이는 한꺼번에 묻는다. 줄 세우면 안 된다.**
    //
    //    예전에는 `for url in targets()` 안에서 `.await` 했다. 네 곳을
    //    차례로 돌면서 한 곳당 최대 7초를 기다리니 **최대 28초**다. 이야기
    //    화면은 글·이름표·방 목록을 세 번 읽으므로 **최대 84초**가 된다.
    //    그 화면은 아무도 안 쓴다.
    //
    //    한꺼번에 물으면 최대 7초다 — 제일 느린 한 곳만큼만 기다린다.
    let (got, extra) = read_split(&req, sub).await;
    // 11-07: 한 곳도 답하지 않았으면 「없음」이 아니라 「모름」이다 — 고치기 전에 읽는 쪽(이름표·북마크·팔로우)이 빈 목록으로 덮어쓰지 않게.
    if !got.iter().any(|r| r.is_ok()) {
        return Err("릴레이에 하나도 닿지 못했습니다. 인터넷 연결을 확인해 주세요.".into());
    }
    // 이웃 릴레이는 기본 릴레이가 하나라도 답한 뒤에만 더한다 — 이웃은 글이 덜 있을 수 있어 「없음」의 근거가 되면 안 된다.
    for r in got.into_iter().chain(extra) {
        if let Ok(events) = r {
            for e in events {
                // 이름표는 **한 사람에 하나**다. 새것만 남긴다 — 옛것이
                // 뒤에 오면 바꾼 이름이 다시 옛 이름으로 보인다.
                let (Some(pk), Some(at)) = (
                    e.get("pubkey").and_then(Value::as_str).map(str::to_string),
                    e.get("created_at").and_then(Value::as_i64),
                ) else {
                    continue;
                };
                let keep = seen
                    .get(&pk)
                    .and_then(|o| o.get("created_at").and_then(Value::as_i64))
                    .map(|old| at > old)
                    .unwrap_or(true);
                if keep {
                    seen.insert(pk, e);
                }
            }
        }
    }
    Ok(seen.into_values().collect())
}

/// **내 글 지키기**용: 바깥 릴레이 목록(이 컴퓨터 릴레이는 뺀다 — 거기에 채우려고 읽는다).
pub(crate) fn outside_relays() -> Vec<String> {
    RELAYS.iter().map(|s| s.to_string()).collect()
}

/// **내 글 지키기**용: 릴레이 **한 곳**에서 나(author)의 글 한 쪽(최대 200개)을 읽는다.
/// 반환 (글, EOSE 까지 받았나). 서명은 `read_one_eose` 가 확인한다. 쪽 넘기기는 relay.rs 가 릴레이마다 따로 한다.
pub(crate) async fn read_mine_page(url: &str, author: &str, kinds: &[i64], since: Option<i64>, until: Option<i64>) -> Result<(Vec<Value>, bool), String> {
    if author.len() != 64 || !author.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Ok((vec![], true));
    }
    let sub = "m1";
    let mut f = json!({ "kinds": kinds, "authors": [author], "limit": INBOX_PAGE });
    if let Some(t) = since { f["since"] = json!(t.max(0)); }
    if let Some(t) = until { f["until"] = json!(t.max(0)); }
    let req = serde_json::to_string(&json!(["REQ", sub, f])).map_err(|e| format!("보낼 것을 만들지 못했습니다: {e}"))?;
    let (events, eose) = read_one_eose(url, &req, sub).await?;
    Ok((events.into_iter().filter(|e| e.get("pubkey").and_then(Value::as_str) == Some(author)).collect(), eose))
}

/// **쪽지 보관**용(docs/SYNC-ARCHIVE.md §1): 릴레이 **한 곳**에서 나(`#p`)에게 온 겉봉(1059) 한 쪽을 읽는다. 풀지 않는다.
/// 받는 이 태그가 정말 나인 것만 남긴다(릴레이가 엉뚱한 것을 섞어 줘도 저장하지 않게). 서명은 `read_one_eose` 가 본다.
pub(crate) async fn read_wraps_page(url: &str, to: &str, since: Option<i64>, until: Option<i64>) -> Result<(Vec<Value>, bool), String> {
    if to.len() != 64 || !to.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Ok((vec![], true));
    }
    let sub = "w1";
    let mut f = json!({ "kinds": [1059], "#p": [to], "limit": INBOX_PAGE });
    if let Some(t) = since { f["since"] = json!(t.max(0)); }
    if let Some(t) = until { f["until"] = json!(t.max(0)); }
    let req = serde_json::to_string(&json!(["REQ", sub, f])).map_err(|e| format!("보낼 것을 만들지 못했습니다: {e}"))?;
    let (events, eose) = read_one_eose(url, &req, sub).await?;
    let to_me = |e: &Value| e.get("kind").and_then(Value::as_i64) == Some(1059)
        && e.get("tags").and_then(Value::as_array).is_some_and(|t| t.iter().any(|x| x.get(0).and_then(Value::as_str) == Some("p") && x.get(1).and_then(Value::as_str) == Some(to)));
    Ok((events.into_iter().filter(to_me).collect(), eose))
}

/// 글 번호로 글을 읽는다(북마크 화면). 번호는 64자리 16진수만, 50개까지. 릴레이는 한꺼번에 묻는다.
pub(crate) async fn nostr_query_ids(kinds: Vec<i64>, ids: Vec<String>) -> Result<Vec<Value>, String> {
    let ids: Vec<String> = ids
        .into_iter()
        .filter(|a| a.len() == 64 && a.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
        .take(50)
        .collect();
    if ids.is_empty() || kinds.is_empty() {
        return Ok(vec![]);
    }
    let sub = "i1";
    let req = serde_json::to_string(&json!(["REQ", sub, { "ids": ids, "kinds": kinds, "limit": ids.len() }]))
        .map_err(|e| format!("보낼 것을 만들지 못했습니다: {e}"))?;
    let got = read_everywhere(&req, sub).await;
    let mut seen: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    for events in got.into_iter().flatten() {
        for e in events {
            if let Some(id) = e.get("id").and_then(Value::as_str) {
                if ids.iter().any(|i| i == id) {
                    seen.entry(id.to_string()).or_insert(e);
                }
            }
        }
    }
    Ok(seen.into_values().collect())
}

/// 한 열쇠에게 온 겉봉(NIP-17 kind 1059)만 읽는다 — 지갑 연결의 받은 쪽지함(wallet_link.rs).
/// 겉봉 시각은 최대 이틀 앞당겨지므로 `since` 는 부르는 쪽이 이미 이틀 뺀 값을 준다.
///
/// 🔴 끝까지 넘겨 읽는다. 연결 공개키는 공개돼 있어 누구나 그 키로 겉봉 수백 장을 쌓을 수 있다 —
///    한 번 200장만 읽으면 진짜 「끊기」가 밀려나 안 보인다. 그래서 `until` 로 페이지를 넘기고,
///    어느 릴레이에서든 끝(EOSE)까지 못 읽었으면 「다 읽음」이 아니라고 돌려준다(부르는 쪽은 커서를 안 옮긴다).
/// 돌려주는 값: (겉봉들, 끝까지 읽은 릴레이가 있나). 한 곳도 안 닿으면 Err.
pub(crate) async fn nostr_query_inbox(pubkey: &str, since: i64) -> Result<(Vec<Value>, bool), String> {
    inbox_from(targets(), pubkey, since).await
}

/// 11-28 가게 간판 열쇠의 받은 쪽지함 — 같은 읽기를 **가게 칸 연결**로(relay_pool::LANE_SHOP · 사람 열쇠 물음과 한 연결에 안 섞인다).
pub(crate) async fn shop_query_inbox(pubkey: &str, since: i64) -> Result<(Vec<Value>, bool), String> {
    inbox_from(shop_targets(), pubkey, since).await
}

/// 가게 칸 주소들 — 기본 릴레이(+이 컴퓨터) 앞에 칸 표. 붙는 곳은 같다.
pub(crate) fn shop_targets() -> Vec<String> {
    targets().into_iter().map(|u| format!("{}{u}", crate::relay_pool::LANE_SHOP)).collect()
}

/// 가게 칸으로 올린다(가게 공지 방·공지·가게 쪽지 겉봉). 이 컴퓨터 릴레이에는 곧바로 둔다(40·41·42 · 겉봉은 부르는 쪽이 absorb).
/// 🔴 이웃 전파(relay_share::forward)는 하지 않는다 — 이웃 연결은 사람 열쇠 글과 같은 길이다.
/// 한 곳이라도 받으면 성공(nostr_publish 와 같은 규칙 · 바깥 한 곳 받으면 나머지는 뒤에서).
pub(crate) async fn shop_publish(event: Value) -> Result<Value, String> {
    validate_publish_event(&event)?;
    if matches!(event.get("kind").and_then(Value::as_i64), Some(5 | 40 | 41 | 42)) {
        crate::relay::absorb(vec![event.clone()]);
    }
    let msg = serde_json::to_string(&json!(["EVENT", event])).map_err(|e| format!("보낼 것을 만들지 못했습니다: {e}"))?;
    use futures_util::stream::{FuturesUnordered, StreamExt};
    let all = shop_targets();
    let local = all.first().cloned().unwrap_or_default();
    let mut runs: FuturesUnordered<_> = all.into_iter().map(|url| { let msg = msg.clone(); async move { let r = send_one(&url, &msg).await; (url, r) } }).collect();
    let (mut ok, mut why) = (Vec::new(), String::new());
    let mut outside_ok = false;
    while let Some((url, r)) = runs.next().await {
        match r {
            Ok(()) => { if url != local { outside_ok = true; } ok.push(crate::relay_pool::real_url(&url).to_string()); }
            Err(e) => why = e,
        }
        if outside_ok { break; }
    }
    if !runs.is_empty() {
        tokio::spawn(async move { while runs.next().await.is_some() {} });
    }
    if ok.is_empty() {
        return Err(format!("릴레이가 받지 않았습니다. 인터넷이 되는지 확인해 주세요. 마지막 이유: {}", if why.is_empty() { "알 수 없음" } else { &why }));
    }
    Ok(json!({ "ok": ok }))
}

/// 가게 칸으로 묻는다(가게 공지 방·공지 읽기). 닿은 곳이 하나도 없으면 Err. 같은 번호는 한 번 · 새 글이 앞.
pub(crate) async fn shop_query(filters: Vec<Value>) -> Result<Vec<Value>, String> {
    if filters.is_empty() || filters.iter().any(|f| f.get("kinds").and_then(Value::as_array).is_none_or(|k| k.is_empty())) {
        return Err("무엇을 읽을지 알려 주세요.".into());
    }
    let mut req = vec![json!("REQ"), json!("s1")];
    req.extend(filters);
    let req = serde_json::to_string(&Value::Array(req)).map_err(|e| format!("보낼 것을 만들지 못했습니다: {e}"))?;
    let runs = shop_targets().into_iter().map(|url| { let req = req.clone(); async move { read_one(&url, &req, "s1").await } });
    let got = futures_util::future::join_all(runs).await;
    if got.iter().all(|r| r.is_err()) {
        return Err("릴레이에 닿지 못했습니다. 인터넷을 확인해 주세요.".into());
    }
    let mut seen: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    for e in got.into_iter().flatten().flatten() {
        if let Some(id) = e.get("id").and_then(Value::as_str) { seen.entry(id.to_string()).or_insert(e); }
    }
    let mut out: Vec<Value> = seen.into_values().collect();
    out.sort_by_key(|e| -(e.get("created_at").and_then(Value::as_i64).unwrap_or(0)));
    Ok(out)
}

async fn inbox_from(urls: Vec<String>, pubkey: &str, since: i64) -> Result<(Vec<Value>, bool), String> {
    if pubkey.len() != 64 || !pubkey.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err("받는 열쇠가 올바르지 않습니다.".into());
    }
    let pubkey = pubkey.to_string();
    use futures_util::stream::{FuturesUnordered, StreamExt};
    let mut runs: FuturesUnordered<_> = urls.into_iter().map(|url| {
        let pubkey = pubkey.clone();
        async move {
            page_all(|until| {
                let mut f = json!({ "kinds": [1059], "#p": [pubkey], "since": since.max(0), "limit": INBOX_PAGE });
                if let Some(u) = until { f["until"] = json!(u); }
                let req = serde_json::to_string(&json!(["REQ", "wl1", f])).unwrap_or_default();
                let url = url.clone();
                async move { read_one_eose(&url, &req, "wl1").await }
            }, INBOX_MAX_PAGES).await
        }
    }).collect();
    // 11-03 감사 B1: 가장 느린 릴레이(연결 7초+읽기 10초)까지 기다리지 않는다. 한 곳이라도 끝(EOSE)까지 다 읽으면
    // 짧은 유예(INBOX_GRACE) 동안 들어온 것만 더 합치고 돌려준다. 늦은 곳의 겉봉은 다음 확인(이틀 창을 다시 읽는다)에서 잡힌다.
    // 「다 읽음」(커서 이동)은 끝까지 읽은 릴레이가 하나라도 있을 때만 — 그 곳이 본 범위는 빠짐없이 읽은 것이다.
    let (mut any, mut complete) = (false, false);
    let mut seen: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    let mut take = |r: Result<(Vec<Value>, bool), String>, any: &mut bool, complete: &mut bool| {
        let Ok((events, done)) = r else { return };
        *any = true;
        *complete |= done;
        for e in events {
            if let Some(id) = e.get("id").and_then(Value::as_str) { seen.entry(id.to_string()).or_insert(e); }
        }
    };
    while let Some(r) = runs.next().await {
        take(r, &mut any, &mut complete);
        if complete { break; }
    }
    if complete {
        let grace = tokio::time::Instant::now() + INBOX_GRACE;
        while let Ok(Some(r)) = tokio::time::timeout_at(grace, runs.next()).await { take(r, &mut any, &mut complete); }
    }
    if !any {
        return Err("릴레이에 닿지 못했습니다. 인터넷을 확인해 주세요.".into());
    }
    Ok((seen.into_values().collect(), complete))
}
const INBOX_GRACE: std::time::Duration = std::time::Duration::from_millis(800);
pub(crate) const INBOX_PAGE: usize = 200;
const INBOX_MAX_PAGES: usize = 50;

/// `until` 을 오래된 쪽으로 옮기며 끝까지 읽는다. `page(until)` = (그 쪽 글, EOSE 를 받았나).
/// 다 읽었으면 true. 첫 쪽부터 실패하면 Err, 중간에 끊기거나·EOSE 없이 끝나거나·더 못 나아가면(같은 초에 한 쪽 넘게) false.
pub(crate) async fn page_all<F, Fut>(mut page: F, max_pages: usize) -> Result<(Vec<Value>, bool), String>
where
    F: FnMut(Option<i64>) -> Fut,
    Fut: std::future::Future<Output = Result<(Vec<Value>, bool), String>>,
{
    let mut all: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    let mut until: Option<i64> = None;
    for n in 0..max_pages {
        let (events, eose) = match page(until).await {
            Ok(v) => v,
            Err(e) if n == 0 => return Err(e),
            Err(_) => return Ok((all.into_values().collect(), false)),
        };
        let count = events.len();
        let oldest = events.iter().filter_map(|e| e.get("created_at").and_then(Value::as_i64)).min();
        let mut fresh = 0;
        for e in events {
            if let Some(id) = e.get("id").and_then(Value::as_str).map(str::to_string) {
                if !all.contains_key(&id) { all.insert(id, e); fresh += 1; }
            }
        }
        if !eose { return Ok((all.into_values().collect(), false)); }
        if count < INBOX_PAGE { return Ok((all.into_values().collect(), true)); }
        match oldest {
            // until 은 그 초를 포함한다 — 새 글이 하나도 없으면 더 나아갈 수 없다.
            Some(o) if fresh > 0 => until = Some(o),
            _ => return Ok((all.into_values().collect(), false)),
        }
    }
    Ok((all.into_values().collect(), false))
}

/// 정해진 물음(필터 여럿) 그대로 읽는다 — **이야기 SNS**(talk_social.rs: 팔로우 피드·알림·해시태그)가 쓴다.
/// 필터는 우리 코드가 만든 것만 넘긴다(종류·개수가 늘 있다). 기본 릴레이가 한 곳도 답하지 않으면 「없음」이 아니라 Err.
/// 돌려줌 (글들 — id 로 하나씩 · 최신이 앞, 답한 기본 릴레이 수).
/// 11-10 「공유 = 재방송」(페이블): **이미 서명된 옛 글**을 모든 릴레이에 다시 올린다. 새로 서명하지 않는다.
/// `nostr_publish` 의 7일 시각 검사는 새 글용이라 여기선 서명·모양만 본다. 방 만들기(40)·방 정보 수정(41)만 받는다.
pub(crate) async fn rebroadcast(event: &Value) -> Vec<String> {
    let kind = event.get("kind").and_then(Value::as_i64).unwrap_or(-1);
    if !(kind == 40 || kind == 41) || !crate::relay::verify(event) || crate::relay::in_deleted_room(event) { return vec![]; }
    let Ok(msg) = serde_json::to_string(&json!(["EVENT", event])) else { return vec![] };
    let runs = targets().into_iter().map(|url| { let msg = msg.clone(); async move { let r = send_one(&url, &msg).await; (url, r) } });
    futures_util::future::join_all(runs).await.into_iter().filter_map(|(u, r)| r.ok().map(|_| u)).collect()
}

pub(crate) async fn query_filters(filters: Vec<Value>) -> Result<(Vec<Value>, usize), String> {
    if filters.is_empty() || filters.iter().any(|f| f.get("kinds").and_then(Value::as_array).is_none_or(|k| k.is_empty())) {
        return Err("무엇을 읽을지 알려 주세요.".into());
    }
    let sub = "f1";
    let mut req = vec![json!("REQ"), json!(sub)];
    req.extend(filters);
    let req = serde_json::to_string(&Value::Array(req)).map_err(|e| format!("보낼 것을 만들지 못했습니다: {e}"))?;
    let (base, extra) = read_split(&req, sub).await;
    let reached = base.iter().filter(|r| r.is_ok()).count();
    if reached == 0 {
        return Err("릴레이에 하나도 닿지 못했습니다. 인터넷 연결을 확인해 주세요.".into());
    }
    let mut seen: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    for events in base.into_iter().chain(extra).flatten() {
        for e in events {
            if let Some(id) = e.get("id").and_then(Value::as_str) {
                seen.entry(id.to_string()).or_insert(e);
            }
        }
    }
    let mut out: Vec<Value> = seen.into_values().collect();
    out.sort_by_key(|e| -(e.get("created_at").and_then(Value::as_i64).unwrap_or(0)));
    Ok((out, reached))
}

/// 바깥 기본 릴레이 하나가 답한 뒤, 나머지를 더 기다리는 시간.
///
/// 11-10 「레이븐볼트가 빠른가?」: 여태 **가장 느린 릴레이까지** 기다렸다(한 곳이 막히면 매번 7초).
/// 바깥 릴레이는 같은 글을 서로 나눠 가지므로, 한 곳이 답하면 나머지는 잠깐만 더 기다리고 있는 것만 쓴다.
const GRACE_AFTER_FIRST: std::time::Duration = std::time::Duration::from_millis(1500);
/// 11-12 연결 풀: 남은 곳이 모두 이미 열린 연결이면 이만큼만 — 붙는 시간이 없으니 늦는 곳은 정말 늦는 곳이다.
const GRACE_WARM: std::time::Duration = std::time::Duration::from_millis(300);
const LATE: &str = "늦어서 기다리지 않았습니다";

/// 기본 릴레이(+이 컴퓨터) 와 릴레이 나누기 이웃·더한 곳을 **한꺼번에** 묻는다.
/// 이웃은 5초 제한이라(relay_share::read_extra) 기본 릴레이(최대 7초)보다 늦게 붙잡지 않는다.
/// **바깥** 기본 릴레이(0번 = 이 컴퓨터 릴레이는 빼고) 하나가 답하면 그때부터 GRACE_AFTER_FIRST 만 더 기다린다 —
/// 이 컴퓨터 릴레이는 곧바로 (거의 빈) 답을 주므로 그걸 신호로 삼으면 바깥 글을 놓친다.
async fn read_split(req: &str, sub: &str) -> (Vec<Result<Vec<Value>, String>>, Vec<Result<Vec<Value>, String>>) {
    use futures_util::future::FutureExt;
    use futures_util::stream::{FuturesUnordered, StreamExt};
    let base = targets();
    let extra = crate::relay_share::extra_relays();
    let n_base = base.len();
    let mut futs = FuturesUnordered::new();
    for (i, u) in base.iter().enumerate() {
        futs.push(async move { (i, read_one(u, req, sub).await) }.boxed());
    }
    for (j, u) in extra.iter().enumerate() {
        futs.push(async move { (n_base + j, crate::relay_share::read_extra(u, req, sub).await) }.boxed());
    }
    let mut slots: Vec<Option<Result<Vec<Value>, String>>> = (0..n_base + extra.len()).map(|_| None).collect();
    let mut cutoff: Option<tokio::time::Instant> = None;
    loop {
        let next = match cutoff {
            None => futs.next().await,
            Some(c) => match tokio::time::timeout_at(c, futs.next()).await {
                Ok(x) => x,
                Err(_) => break,
            },
        };
        let Some((i, r)) = next else { break };
        slots[i] = Some(r);
        if cutoff.is_none() && is_outside_base(i, n_base) && slots[i].as_ref().is_some_and(|r| r.is_ok()) {
            // 11-12: 아직 답하지 않은 바깥 기본 릴레이가 모두 **이미 열린 연결**이면 손잡기가 없다 — 짧게만 더 기다린다.
            let waiting_open = base.iter().enumerate().filter(|(k, _)| is_outside_base(*k, n_base) && slots[*k].is_none()).all(|(_, u)| crate::relay_pool::is_open(u));
            cutoff = Some(tokio::time::Instant::now() + if waiting_open { GRACE_WARM } else { GRACE_AFTER_FIRST });
        }
    }
    let mut all: Vec<Result<Vec<Value>, String>> = slots.into_iter().map(|s| s.unwrap_or_else(|| Err(LATE.into()))).collect();
    let extra_out = all.split_off(n_base);
    (all, extra_out)
}

/// 11-12 정해진 물음 그대로 읽는다 — `nostr_query_tag` 와 같은 뜻(닿은 곳이 없어도 빈 목록) · since·until 을 쓸 수 있다.
pub(crate) async fn query_any(filters: Vec<Value>, sub: &str) -> Result<Vec<Value>, String> {
    if filters.is_empty() || filters.iter().any(|f| f.get("kinds").and_then(Value::as_array).is_none_or(|k| k.is_empty())) {
        return Err("무엇을 읽을지 알려 주세요.".into());
    }
    let mut req = vec![json!("REQ"), json!(sub)];
    req.extend(filters);
    let req = serde_json::to_string(&Value::Array(req)).map_err(|e| format!("보낼 것을 만들지 못했습니다: {e}"))?;
    let mut seen: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    for events in read_everywhere(&req, sub).await.into_iter().flatten() {
        for e in events {
            if let Some(id) = e.get("id").and_then(Value::as_str) {
                seen.entry(id.to_string()).or_insert(e);
            }
        }
    }
    let mut out: Vec<Value> = seen.into_values().collect();
    out.sort_by_key(|e| -(e.get("created_at").and_then(Value::as_i64).unwrap_or(0)));
    Ok(out)
}

/// 11-12 미리 붙어 둔다: 기본 릴레이(+이 컴퓨터). 앱 시작 때·이야기 화면을 열 때.
/// 🔴 릴레이 나누기 이웃은 미리 붙지 않는다 — 이웃 주소는 읽을 때마다 공개 주소인지 보고(relay_share::read_extra) 붙는다.
pub(crate) fn warm_all() {
    crate::relay_pool::warm(&targets());
}

/// 0번은 이 컴퓨터 릴레이. 시험용 단일 릴레이(regtest)는 한 곳뿐이라 0번도 바깥으로 친다.
fn is_outside_base(i: usize, n_base: usize) -> bool {
    i < n_base && (i > 0 || n_base == 1)
}

async fn read_everywhere(req: &str, sub: &str) -> Vec<Result<Vec<Value>, String>> {
    let (a, b) = read_split(req, sub).await;
    a.into_iter().chain(b).collect()
}

/// read_one 과 같되, 개수로 끊지 않고 EOSE 를 받았는지까지 돌려준다(쪽 넘기기용).
async fn read_one_eose(url: &str, req: &str, _sub: &str) -> Result<(Vec<Value>, bool), String> {
    pooled_read(url, req, std::time::Duration::from_secs(10), 4 * INBOX_PAGE + 1).await
}

pub(crate) async fn read_one(url: &str, req: &str, _sub: &str) -> Result<Vec<Value>, String> {
    // 사람이 화면 앞에서 기다린다. 오래 붙잡느니 있는 것만 주고 끝낸다.
    pooled_read(url, req, std::time::Duration::from_secs(7), 200).await.map(|(v, _)| v)
}

/// 11-12 연결 풀(relay_pool.rs)로 묻는다 — 릴레이마다 연결 하나를 나눠 쓰고, 구독 번호는 풀이 새로 붙인다.
/// EOSE(= 이 릴레이가 가진 것을 다 보냈다)·CLOSED·끊김·시간 끝·`max` 개 중 먼저 오는 것에서 멈춘다. 끝나면 CLOSE 한다.
/// 🔴 받은 글은 **여기서 서명을 본다**(예전과 같다). 맞지 않는 글은 버린다.
/// 하나도 못 받고 붙지 못했거나·끊겼으면 Err — 「없음」이 아니라 「모름」이다.
async fn pooled_read(url: &str, req: &str, wait: std::time::Duration, max: usize) -> Result<(Vec<Value>, bool), String> {
    use crate::relay_pool::Incoming;
    let deadline = tokio::time::Instant::now() + wait;
    let mut sub = crate::relay_pool::subscribe(url, req, deadline).await?;
    let mut out = Vec::new();
    loop {
        if out.len() >= max {
            return Ok((out, false));
        }
        match tokio::time::timeout_at(deadline, sub.rx.recv()).await {
            Err(_) => return Ok((out, false)),
            Ok(Some(Incoming::Event(e))) => {
                if crate::relay::verify(&e) {
                    out.push(e);
                }
            }
            Ok(Some(Incoming::Eose)) => return Ok((out, true)),
            // 릴레이가 구독을 닫았다(auth-required 등) — 예전처럼 「닿았지만 다 못 읽음」.
            Ok(Some(Incoming::Closed(_))) => return Ok((out, false)),
            Ok(Some(Incoming::Gone(why))) => return if out.is_empty() { Err(why) } else { Ok((out, false)) },
            Ok(None) => return if out.is_empty() { Err("연결이 끊겼습니다".into()) } else { Ok((out, false)) },
        }
    }
}

/// The public proxy supports only the event types used by this wallet/shop.
/// Reject malformed fields before hashing, and verify both NIP-01 id and BIP340.
pub(crate) const MAX_PUBLISH_BYTES: usize = 32 * 1024;
pub(crate) fn validate_publish_event(event: &Value) -> Result<(), String> {
    validate_event(event, false)
}

/// 11-23 「나만·친구만」: 비공개 글(4470)·열쇠 꾸러미(30078 d=ravenvault/circle-keys/v1)는 **이 컴퓨터 안 요청만** 올린다
/// (talk_private.rs 가 부른다). 바깥 중계(server.rs /api/publish)는 `validate_publish_event` 그대로 — 이 둘을 안 받는다.
pub(crate) fn validate_private_event(event: &Value) -> Result<(), String> {
    if !crate::relay::private_event(event) { return Err("비공개 글이 아닙니다.".into()); }
    validate_event(event, true)
}

fn validate_event(event: &Value, private_ok: bool) -> Result<(), String> {
    let o = event.as_object().ok_or("이벤트 모양이 올바르지 않습니다.")?;
    for k in ["id", "sig", "pubkey", "kind", "created_at", "content", "tags"] {
        if !o.contains_key(k) { return Err(format!("이벤트에 {k} 가 없습니다.")); }
    }
    if o.len() != 7 || serde_json::to_vec(event).map_err(|_| "이벤트를 읽지 못했습니다.")?.len() > MAX_PUBLISH_BYTES {
        return Err("이벤트가 32 KB를 넘거나 지원하지 않는 필드가 있습니다.".into());
    }
    let hex_field = |key: &str, size: usize| o[key].as_str().is_some_and(|s| s.len() == size && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
    if !hex_field("id",64) || !hex_field("pubkey",64) || !hex_field("sig",128) { return Err("이벤트 ID·공개키·서명 모양이 올바르지 않습니다.".into()); }
    // 31402 지도 이름표 · 31403 영업 중 신호 · 31404 고정 링크(map.rs) · 31405 오락실 일반 판매자(arcade_listing.rs) · 31406 공동구매 열림(groupbuy_pub.rs, 11-22) · 31407 판매자 상태판 신호(seller_status.rs, 11-28) · 31408 자고 있어도 팔기 상태 글(auto_deliver_door.rs, 12-06) · 31409 보관 컴퓨터 지정 · 31410 보관 신호 · 31411 자동 전달 꾸러미(keepers.rs, 12-06) · 31412 내 컴퓨터끼리 보관 목록(own_mirror.rs, 잠긴 내용) — 11-13 앞 셋이 빠져 데스크탑 지도·/s/ 링크가 못 올라갔다.
    if !private_ok && crate::relay::private_event(event) {
        return Err("비공개 글은 이 컴퓨터에서만 올립니다.".into());
    }
    let kind = o["kind"].as_u64().filter(|k| [0,1,5,40,41,42,1059,30078,30402,31402,31403,31404,31405,31406,31407,31408,31409,31410,31411,31412].contains(k) || (private_ok && *k == 4470)).ok_or("이 가게는 프로필·레이븐 이야기(방 만들기·방 정보 수정 포함)·상품·가게 공지·지도 이름표·영업 신호·고정 링크·오락실 게임·공동구매 알림·판매자 신호·쪽지·삭제 요청만 중계합니다.")?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
    if !o["created_at"].as_u64().is_some_and(|t| t >= now.saturating_sub(7 * 86_400) && t <= now.saturating_add(300) && t <= 9_007_199_254_740_991) { return Err("이벤트 시각이 올바르지 않습니다. 기기 시계를 확인해 주세요.".into()); }
    let content = o["content"].as_str().ok_or("이벤트 내용은 글자여야 합니다.")?;
    let tags = o["tags"].as_array().filter(|t| t.len() <= 128).ok_or("태그가 너무 많거나 모양이 다릅니다.")?;
    if tags.iter().any(|t| !t.as_array().is_some_and(|items| !items.is_empty() && items.len() <= 8 && items.iter().all(|x| x.as_str().is_some_and(|s| s.len() <= 2048)))) {
        return Err("태그는 짧은 글자 목록이어야 합니다.".into());
    }
    let tag = |name: &str| tags.iter().any(|t| t[0] == name && t.get(1).and_then(Value::as_str).is_some_and(|s| !s.is_empty()));
    match kind {
        0 | 40 | 30078 => { if !serde_json::from_str::<Value>(content).is_ok_and(|v| v.is_object()) { return Err("프로필·방·가게 내용은 JSON 객체여야 합니다.".into()); } },
        // 방 정보 수정(NIP-28): 어느 방인지(`e`)와 JSON 내용이 둘 다 있어야 한다. 누가 고칠 수 있는지는 읽는 쪽(talk.rs)이 본다.
        41 => if !tag("e") || !serde_json::from_str::<Value>(content).is_ok_and(|v| v.is_object()) { return Err("방 정보 수정에는 방 번호와 JSON 내용이 있어야 합니다.".into()); },
        5 => if !tag("e") && !tag("a") { return Err("삭제할 이벤트를 지정해 주세요.".into()); },
        42 => if !tag("e") { return Err("대화방 이벤트를 지정해 주세요.".into()); },
        1059 => if !tag("p") || content.is_empty() { return Err("쪽지의 받는 사람과 봉함 내용을 확인해 주세요.".into()); },
        _ => (),
    }
    if matches!(kind,30078|30402|31402|31403|31404|31405|31406|31407|31408|31409|31410|31411|31412) && !tag("d") { return Err("가게·상품 식별자가 없습니다.".into()); }
    if !crate::relay::verify(event) { return Err("이벤트 ID 또는 서명이 맞지 않습니다. 지갑에서 다시 서명해 주세요.".into()); }
    // 11-10 지운 방(묘비)의 방 글·수정·대화는 내보내지 않는다.
    if crate::relay::in_deleted_room(event) { return Err("지운 방입니다. 이 방에는 더 쓸 수 없어요.".into()); }
    Ok(())
}
/// Bounded process-wide budget; changing key/address cannot bypass global cap.
#[derive(Default)]
pub(crate) struct PublishBudget { times: Vec<(u64, String)> }
impl PublishBudget {
    pub(crate) fn take(&mut self, now: u64, pubkey: &str) -> Result<(), &'static str> {
        self.times.retain(|(at,_)| now.saturating_sub(*at) < 60);
        if self.times.len() >= 20 || self.times.iter().filter(|(_,key)| key == pubkey).count() >= 4 {
            return Err("릴레이 중계 요청이 많습니다. 1분 뒤 다시 올려 주세요.");
        }
        self.times.push((now,pubkey.to_string())); Ok(())
    }
}
#[cfg(test)]
mod publish_kind_regression_tests {
    use serde_json::{json, Value};
    /// 11-13 회귀: 데스크탑이 실제로 만드는 이벤트(지도 이름표·영업 신호·고정 링크·가게 지도 지우기·오락실 일반 판매자)가 모두 중계 검사를 지나야 한다.
    /// 예전에는 31402~31404 가 빠져 map.rs 의 올리기가 늘 거절됐다.
    #[test]
    fn 데스크탑_발행기의_종류는_모두_받는다() {
        use crate::map_format as fmt;
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
        let signer = fmt::RvnSigner::new(&[0x15; 32]).unwrap();
        let nk = [0x17u8; 32];
        let card = fmt::Card { slug: "playx-gym".into(), name: "PLAY X 체육관".into(), category: "fitness".into(), area: "wydk3".into(), contact: None, shop_url: Some("https://shop.example.com/playx".into()), created_at: now };
        let npub = crate::shopkey::pubkey_of(&nk).unwrap();
        let listing = crate::arcade_listing::build_events(&nk, &serde_json::to_string(&json!({
            "kind": "rv.arcade-listing/1", "seller": "RHMKPy3Ana5NyzTgo6qWXXMiHAxzPyMgG1", "id": "star-run", "version": 1,
            "docCid": format!("Qm{}", "D".repeat(44)), "docHash": "a".repeat(64), "at": now, "state": "open", "signature": "A".repeat(87) + "=",
        })).unwrap(), now, Some("https://kiosk.tail1234.ts.net")).unwrap();
        let events: Vec<(i64, Value)> = vec![
            (31402, fmt::build_card_event(&card, &signer, &nk).unwrap()),
            (31403, fmt::build_beat_event(&signer, &nk, "playx-gym", "wydk3", now, None).unwrap()),
            (31404, fmt::build_shop_link_event(&signer, &nk, "playx-gym", "https://a-b.trycloudflare.com", now).unwrap()),
            (5, fmt::build_delete_event(&nk, &npub, &signer.address, "playx-gym", true, now).unwrap()),
            (31405, listing[0].clone()),
        ];
        for (kind, ev) in events {
            assert_eq!(ev["kind"], kind);
            assert_eq!(super::validate_publish_event(&ev), Ok(()), "kind {kind} 가 중계 검사에서 거절됐다");
        }
        // d 가 없으면 여전히 거절
        let mut no_d = fmt::build_beat_event(&signer, &nk, "playx-gym", "wydk3", now, None).unwrap();
        no_d["tags"] = json!([["t", "ravenvault-presence"]]);
        assert!(super::validate_publish_event(&no_d).is_err());
    }
}
#[cfg(test)]
mod publish_security_tests {
    /// 11-10: 이 컴퓨터 릴레이(0번)는 「첫 답」 신호가 아니다 — 바로 빈 답을 줘서 바깥 글을 놓친다.
    #[test]
    fn 첫_답_신호는_바깥_릴레이만() {
        assert!(!super::is_outside_base(0, 5));
        assert!(super::is_outside_base(1, 5));
        assert!(!super::is_outside_base(5, 5), "이웃 릴레이는 신호가 아니다");
        assert!(super::is_outside_base(0, 1), "시험용 단일 릴레이");
        assert!(super::GRACE_AFTER_FIRST.as_millis() <= 2000);
        assert!((300..=500).contains(&super::GRACE_WARM.as_millis()), "열린 연결이면 300~500ms");
    }

    use super::*;
    fn signed() -> Value {
        use sha2::{Digest,Sha256};
        let secp=secp256k1::Secp256k1::new();
        let key=secp256k1::Keypair::from_seckey_slice(&secp,&[7u8;32]).unwrap();
        let pk=key.x_only_public_key().0.to_string();
        let created=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
        let tags=json!([["d","synthetic-listing"]]); let content="{\"title\":\"synthetic\"}";
        let hash:[u8;32]=Sha256::digest(serde_json::to_vec(&json!([0,pk,created,30402,tags,content])).unwrap()).into();
        json!({"id":hex::encode(hash),"pubkey":pk,"sig":secp.sign_schnorr_no_aux_rand(&hash,&key).to_string(),"kind":30402,"created_at":created,"tags":tags,"content":content})
    }
    #[test]
    fn valid_signature_is_required_for_supported_bounded_event() {
        let event=signed(); assert!(validate_publish_event(&event).is_ok());
        for key in ["id","sig","pubkey"] { let mut bad=event.clone();bad[key]=json!("0".repeat(if key=="sig" {128}else{64}));assert_eq!(validate_publish_event(&bad).is_err(),true,"{key}"); }
        let mut bad=event.clone();bad["content"]=json!("changed");assert!(validate_publish_event(&bad).is_err());
        let mut bad=event.clone();bad["kind"]=json!(27235);assert!(validate_publish_event(&bad).is_err());
        let mut bad=event.clone();bad["tags"]=json!([["x",7]]);assert!(validate_publish_event(&bad).is_err());
        let mut bad=event.clone();bad["content"]=json!("x".repeat(MAX_PUBLISH_BYTES));assert!(validate_publish_event(&bad).is_err());
        let mut bad=event.clone();bad["created_at"]=json!(-1);assert!(validate_publish_event(&bad).is_err());
    }
    #[test]
    fn quota_cannot_be_bypassed_with_distinct_signers_and_recovers_after_window() {
        let mut budget=PublishBudget::default();
        for _ in 0..4 {assert!(budget.take(100,"same").is_ok());}
        assert!(budget.take(100,"same").is_err());
        for i in 0..16 {assert!(budget.take(100,&format!("key{i}")).is_ok());}
        assert!(budget.take(100,"new-key").is_err());assert_eq!(budget.times.len(),20);
        assert!(budget.take(160,"same").is_ok());assert_eq!(budget.times.len(),1);
    }
}

#[cfg(test)]
pub(crate) fn synthetic_signed_event(kind:u64, tags:Value, content:&str, key_byte:u8)->Value {
    use sha2::{Digest,Sha256};
    let secp=secp256k1::Secp256k1::new();
    let key=secp256k1::Keypair::from_seckey_slice(&secp,&[key_byte;32]).unwrap();
    let pubkey=key.x_only_public_key().0.to_string();
    let at=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    let hash:[u8;32]=Sha256::digest(serde_json::to_vec(&json!([0,pubkey,at,kind,tags,content])).unwrap()).into();
    json!({"id":hex::encode(hash),"pubkey":pubkey,"sig":secp.sign_schnorr_no_aux_rand(&hash,&key).to_string(),"kind":kind,"created_at":at,"tags":tags,"content":content})
}
#[cfg(test)]
pub(crate) fn synthetic_product(content:&str,key_byte:u8)->Value {
    let at=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    let tags=json!([["d","playx-synthetic"],["title","Synthetic bicycle"],["price","25","USD"],["published_at",at.to_string()],["t","playx"],["status","active"],["location","Synthetic town"]]);
    synthetic_signed_event(30402,tags,content,key_byte)
}
#[cfg(test)]
mod product_usability_tests {
    use super::*;
    #[test]
    fn signed_wallet_product_plain_text_and_edits_are_supported_without_weakening_checks() {
        assert!(include_str!("../../web/wallet.src.ts").contains("content: desc"));
        for content in ["A synthetic bicycle with new brakes.", "Edited: collection after 5 pm.", ""] {
            let event = synthetic_product(content, 41);
            assert_eq!(validate_publish_event(&event), Ok(()), "wallet listing descriptions are plain text");
            let mut bad = event.clone(); bad["sig"] = json!("0".repeat(128)); assert!(validate_publish_event(&bad).is_err());
            let mut bad = event.clone(); bad["id"] = json!("0".repeat(64)); assert!(validate_publish_event(&bad).is_err());
        }
        assert!(validate_publish_event(&synthetic_product(&"x".repeat(MAX_PUBLISH_BYTES),41)).is_err());
    }
}
