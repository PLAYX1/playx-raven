//! **이 컴퓨터가 릴레이다.**
//!
//! ## 왜 우리가 돌리나
//!
//! 여태 남의 릴레이 세 곳(damus·nos.lol·primal)에 **올리기만** 했다. 그건
//! 남의 호의로 도는 것이고, 언제든 우리를 차단하거나 문을 닫을 수 있다.
//! 그때 모든 가게가 한꺼번에 장터에서 사라진다.
//!
//! 이 프로그램은 이미 노드이고 파일창고이고 계산대다. 릴레이 하나가 더
//! 붙으면 **가게가 늘수록 그물이 촘촘해진다** — 그게 이 판을 벌인 이유다.
//! (11-08 정직하게: 실제로 서로 붙는 것은 「릴레이 나누기」를 켠 컴퓨터끼리뿐이다 — relay_share.rs · docs/RELAY-SHARE.md.)
//!
//! ## 🔴 NAT 뒤에서 어떻게 되나 — 처음엔 안 된다고 생각했다
//!
//! 릴레이는 바깥에서 **들어오는** 연결을 받아야 한다. 가게 컴퓨터는 공유기
//! 뒤에 있으니 안 된다고 판단했었다. 실제로 IPFS 가 정확히 그 이유로
//! 실패했다(ipfs.io 504, p2p-circuit 붙어 있어도 안 됨).
//!
//! 그런데 **우리에게는 이미 터널이 있다.** 「바깥에서 열기」를 켜면
//! `https://xxx.trycloudflare.com` 이 이 컴퓨터로 이어지고, Cloudflare 는
//! 웹소켓을 그대로 통과시킨다. 그러면 `wss://xxx.trycloudflare.com/relay`
//! 가 진짜 릴레이 주소가 된다.
//!
//! 터널을 안 켠 가게는 **가게 안에서만** 릴레이다(같은 와이파이). 그것도
//! 쓸모가 있다 — 인터넷이 끊겨도 가게 안에서는 공지가 돈다.
//!
//! ## 무엇을 지원하나
//!
//! Nostr 릴레이의 최소한(NIP-01)이다. `EVENT` 로 받고 `REQ` 로 준다.
//! 남의 릴레이를 대신하는 것이 아니라 **한 겹 더 두는 것**이라, 없는 기능은
//! 없다고 두고 있는 기능만 정확히 한다.
//!
//! ## 🔴 아무 글이나 받지 않는다
//!
//! 열어 두면 세상의 모든 Nostr 글이 이 컴퓨터로 쏟아진다. 가게 계산대는
//! 그런 것을 감당할 컴퓨터가 아니다. **가게에 관한 종류만** 받는다.

use axum::extract::ws::{Message, WebSocket};
use serde_json::{json, Value};
use std::sync::Mutex;

/// 우리가 받는 글의 종류.
///
/// 🔴 이 목록이 없으면 세상의 모든 글이 들어온다. 가게 계산대 컴퓨터에
/// 남의 소셜 타임라인을 저장할 이유가 없다.
///
///   30078 — 가게가 「지금 여기서 주문받습니다」를 올리는 글
///   30402 — 파는 물건(NIP-99). 장터의 물건 탭이 읽는다.
///      40 — 방 만들기 (NIP-28)
///      41 — 방 이름·설명 수정 (NIP-28). 누가 고칠 수 있는지는 읽는 쪽(talk.rs)이 본다.
///      42 — 방에 쓴 글 (NIP-28)
///       1 — 사람 글
///
/// ## 🔴 왜 대화가 여기 들어왔나 — 그리고 왜 아무 글이나 안 받나
///
/// 대표님: "전세계 사람들이 원하는 방에서 대화도 가능해야지.
/// 이건 레이븐코인을 기반으로 하는 내용들만 저장해 두면 되지 않을까?"
///
/// 그 한 문장이 이 파일의 가장 어려운 문제를 풀었다. 가게 계산대 컴퓨터에
/// **세상의 모든 글을 저장할 수는 없다** — 디스크가 차면 그날 장사가 멈춘다.
/// 그렇다고 대화를 안 받으면 세계와 안 이어진다.
///
/// 답은 「전부냐 아무것도 아니냐」가 아니었다. **레이븐 이야기만 남긴다.**
/// 그 밖의 글은 받지 않는다 — 디스크에 안 쓰고, 열린 구독에 넘겨 주지도 않는다(새로 저장한 글만 밀어 준다, serve_with).
/// 보낸 쪽에는 「OK false」로 돌려보낸다. 그 글은 다른 릴레이에 있다.
/// 우리가 세상의 저장소일 이유는 없지만, 레이븐 이야기의 저장소일 이유는 있다.
///       5 — 지우기 요청(NIP-09). ravencoin 표가 있는 것만(폰·데스크탑이 단다).
///  0·3·10003 — 이름표·팔로우·북마크(NIP-01/02/51). **사람마다 하나만** 남는 글이다.
///       이미 레이븐 이야기를 남긴 사람 것만 받는다(이름표는 ravencoin 표로도) — 남의 SNS 목록 창고가 되지 않게.
///       11-06 GPT 지적: 이걸 안 받아서 우리 릴레이만 읽으면 이름이 안 뜨고 팔로우·북마크가 사라졌다.
///   10002 — 릴레이 목록(NIP-65). 릴레이 나누기(docs/RELAY-SHARE.md §6): 이름표처럼 사람마다 하나 · 같은 규칙.
///   31405 — 오락실 게임 쪽지(11-26). 모양 검사는 arcade_listing::listing_shape. 이게 없어서 키오스크 우체국에 게임이 하나도 안 남았다.
///   31407 — 판매자 상태판 신호(11-28 seller_status.rs). 판매자마다 하나만(d 고정) · 모양 검사는 seller_status::shape.
///       7 — 공감(NIP-25, 12-02). 폰·웹 말풍선 공감이 N100 우체국에서 「가게 글만 받습니다」로 버려졌다(실측).
///           대화 글과 같은 잣대(ravencoin 표 등 — 폰 reactInRoom 이 t=ravencoin 을 단다). 공감 취소는 kind 5(k=7).
///   10050 — 쪽지 받는 곳(NIP-17). 사람마다 하나. 우리 우체국을 받는 곳으로 적은 사람 것은 처음 보는 사람이어도 받는다(12-22).
const KINDS: [i64; 15] = [30078, 30402, 31405, 31407, 40, 41, 42, 1, 7, 5, 0, 3, 10003, 10002, 10050];
/// 이 릴레이가 남기는 종류인가(seller_status 시험용).
#[cfg(test)]
pub(crate) fn accepts_kind(k: i64) -> bool { KINDS.contains(&k) }

/// 사람마다 하나만 남는 글(NIP-01 replaceable: 0·3·10000~19999). 같은 사람·같은 종류면 옛것을 지운다.
const PERSON_KINDS: [i64; 5] = [0, 3, 10003, 10002, 10050];
fn replaceable(kind: i64) -> bool { kind == 0 || kind == 3 || (10000..20000).contains(&kind) }

/// 대화 글의 종류. 이 셋은 위의 가게 규칙(JSON·d 태그)을 적용하면 안 된다 —
/// 사람이 쓴 글은 JSON 이 아니다.
const TALK_KINDS: [i64; 6] = [40, 41, 42, 1, 7, 5];

/// 이 컴퓨터 주인에게 온 쪽지 겉봉(NIP-17 kind 1059)을 들고 있을 최대 수. 남의 글 한도(MAX_EVENTS)와 따로 센다.
const MAX_WRAPS: usize = 5_000;

/// 주인에게 온 겉봉인가: kind 1059 이고 `p` 태그가 주인 공개키. 글쓴이는 1회용 열쇠라 `pubkey` 로는 못 가린다.
fn owner_wrap(e: &Value, me: Option<&str>) -> bool {
    let Some(me) = me else { return false };
    e.get("kind").and_then(Value::as_i64) == Some(1059)
        && e.get("tags").and_then(Value::as_array).is_some_and(|t| {
            t.iter().any(|x| x.get(0).and_then(Value::as_str) == Some("p") && x.get(1).and_then(Value::as_str) == Some(me))
        })
}

/// 들고 있을 글의 최대 수. 넘치면 오래된 것부터 버린다.
///
/// 가게 계산대는 서버가 아니다. 디스크가 차서 장사가 멈추면 그건 우리 잘못이다.
const MAX_EVENTS: usize = 5_000;

/// 글 하나의 최대 크기. 가게 정보를 다 합쳐도 몇 KB 다. 우체국(post_office.rs)도 같은 한도.
pub(crate) const MAX_EVENT_BYTES: usize = 32 * 1024;

static STORE: Mutex<Option<Vec<Value>>> = Mutex::new(None);
/// 저장할 것이 쌓였나. 글 하나마다 파일을 쓰지 않기 위한 표시.
static DIRTY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 모아 둔 것을 디스크에 내린다. 5초에 한 번.
///
/// 서버가 켜질 때 한 번 부른다. 앱이 도는 동안 계속 돈다.
pub fn start_saver() {
    // 11-12: 한 번만 돈다(손님 서버를 껐다 켜거나, 바깥에서 읽은 글을 둘 때 다시 불려도 고리가 겹치지 않게).
    static STARTED: std::sync::Once = std::sync::Once::new();
    if cfg!(test) { return; }
    let mut first = false;
    STARTED.call_once(|| first = true);
    if !first { return; }
    tauri::async_runtime::spawn(async {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            // 우체국 맡은 글은 바뀐 줄만 덧붙여 쓴다(post_office.rs · 제미나이 E2).
            crate::post_office::flush();
            if !DIRTY.swap(false, std::sync::atomic::Ordering::Relaxed) {
                continue;
            }
            // 11-23 제미나이 E2: 통째로 다시 쓰지 않고 바뀐 것만 덧붙인다(save_changes). 실패하면 다음 차례에 다시.
            if !save_changes(false) {
                DIRTY.store(true, std::sync::atomic::Ordering::Relaxed);
            }
        }
    });
}

fn file() -> std::path::PathBuf {
    crate::paths::app_file("relay-events.json")
}

/// 바뀐 것만 덧붙이는 기록(11-23 제미나이 E2). 한 줄 = `{"a": 글}`(더함) 또는 `{"d": 글 번호}`(뺌).
/// `relay-events.json` 은 마지막으로 압축한 바탕이고, 읽을 때 바탕 + 이 기록을 차례로 되짚는다.
fn log_path() -> std::path::PathBuf {
    file().with_file_name("relay-events.log")
}

/// 디스크(바탕 + 기록)에 이미 있는 글 번호들과 기록 줄 수. None = 모른다(다음 저장은 바탕을 새로 쓴다).
static SAVED: Mutex<Option<(std::collections::HashSet<String>, usize)>> = Mutex::new(None);

fn ev_id(e: &Value) -> Option<&str> { e.get("id").and_then(Value::as_str) }

fn load() -> Vec<Value> {
    let mut v: Vec<Value> = std::fs::read_to_string(file())
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.get("events").and_then(Value::as_array).cloned())
        .unwrap_or_default();
    let mut lines = 0usize;
    if let Ok(text) = std::fs::read_to_string(log_path()) {
        let mut gone: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut have: std::collections::HashSet<String> = v.iter().filter_map(ev_id).map(str::to_string).collect();
        for line in text.lines() {
            lines += 1;
            let Ok(x) = serde_json::from_str::<Value>(line) else { continue };
            if let Some(id) = x.get("d").and_then(Value::as_str) {
                if have.remove(id) { gone.insert(id.to_string()); }
            } else if let Some(e) = x.get("a") {
                if let Some(id) = ev_id(e) {
                    if gone.remove(id) { v.retain(|y| ev_id(y) != Some(id)); }
                    if have.insert(id.to_string()) { v.push(e.clone()); }
                }
            }
        }
        if !gone.is_empty() { v.retain(|y| ev_id(y).is_none_or(|id| !gone.contains(id))); }
    }
    let ids = v.iter().filter_map(ev_id).map(str::to_string).collect();
    *SAVED.lock().unwrap_or_else(|e| e.into_inner()) = Some((ids, lines));
    v
}

/// 디스크에 내린다. 보통은 지난번과 달라진 글만 기록 끝에 덧붙이고,
/// 기록이 길어지면(들고 있는 수 + 2000 줄 넘게) 또는 `compact` 면 바탕을 새로 쓰고 기록을 비운다. 성공해야 true.
fn save_changes(compact: bool) -> bool {
    enum Plan { Base(Vec<Value>), Append(Vec<String>, std::collections::HashSet<String>) }
    let plan = {
        let g = STORE.lock().unwrap_or_else(|e| e.into_inner());
        let Some(v) = g.as_ref() else { return true };
        let saved = SAVED.lock().unwrap_or_else(|e| e.into_inner());
        match saved.as_ref() {
            Some((ids, lines)) if !compact => {
                let now: std::collections::HashSet<String> = v.iter().filter_map(ev_id).map(str::to_string).collect();
                let mut out: Vec<String> = ids.iter().filter(|id| !now.contains(*id)).map(|id| json!({ "d": id }).to_string()).collect();
                out.extend(v.iter().filter(|e| ev_id(e).is_some_and(|id| !ids.contains(id))).map(|e| json!({ "a": e }).to_string()));
                if lines + out.len() > v.len() + 2000 { Plan::Base(v.clone()) } else { Plan::Append(out, now) }
            }
            _ => Plan::Base(v.clone()),
        }
    };
    match plan {
        Plan::Append(lines, now) => {
            if lines.is_empty() { return true; }
            let mut body = lines.join("\n");
            body.push('\n');
            let ok = std::fs::OpenOptions::new().create(true).append(true).open(log_path())
                .and_then(|mut f| std::io::Write::write_all(&mut f, body.as_bytes())).is_ok();
            if ok {
                let mut saved = SAVED.lock().unwrap_or_else(|e| e.into_inner());
                let n = saved.as_ref().map(|(_, l)| *l).unwrap_or(0) + lines.len();
                *saved = Some((now, n));
            }
            ok
        }
        Plan::Base(snapshot) => {
            // 11-07: 임시 파일 → 이름 바꾸기. 바탕을 바꾼 뒤에 기록을 비운다(그 사이 꺼져도 되짚기가 같은 결과).
            let tmp = file().with_extension("json.tmp");
            let ok = std::fs::write(&tmp, serde_json::to_vec(&json!({ "events": snapshot })).unwrap_or_default()).is_ok()
                && std::fs::rename(&tmp, file()).is_ok();
            if ok {
                let _ = std::fs::remove_file(log_path());
                let ids = snapshot.iter().filter_map(ev_id).map(str::to_string).collect();
                *SAVED.lock().unwrap_or_else(|e| e.into_inner()) = Some((ids, 0));
            }
            ok
        }
    }
}

fn with<T>(f: impl FnOnce(&mut Vec<Value>) -> T) -> T {
    let mut g = STORE.lock().unwrap_or_else(|e| e.into_inner());
    let v = g.get_or_insert_with(load);
    let out = f(v);
    // 🔴 **글 하나마다 파일 전체를 다시 쓰면 안 된다.** 5,000개를 들고 있는
    // 상태에서 초당 몇 개만 들어와도 디스크가 그것만 한다 — 그리고 그 디스크는
    // 장사하는 컴퓨터의 것이다. 누가 일부러 밀어 넣으면 계산대가 느려진다.
    //
    // 모아 뒀다가 5초에 한 번 쓴다. 그 사이에 전원이 나가면 몇 초치를 잃는데,
    // 잃는 것은 **남의 공지 사본**이고 우리 것은 릴레이에 또 있다.
    DIRTY.store(true, std::sync::atomic::Ordering::Relaxed);
    out
}

/// 읽기만 한다 — 저장할 것이 생긴 게 아니므로 디스크 쓰기 표시를 안 켠다
/// (폰이 몇 초마다 REQ 로 물어도 `relay-events.json` 을 다시 쓰지 않게).
fn peek<T>(f: impl FnOnce(&Vec<Value>) -> T) -> T {
    let mut g = STORE.lock().unwrap_or_else(|e| e.into_inner());
    let v = g.get_or_insert_with(load);
    f(v)
}

// ── 지운 방 묘비(11-10, 페이블 판정) ─────────────────────────────────────────
//
// 대표: 「만든 방 삭제가 안 되던데」. 방을 만든 사람이 지우기 요청(kind 5, NIP-09)을 올리면
// 이 컴퓨터는 그 방 번호를 **영원히** 적어 둔다. 원본 방 글(kind 40)이 다른 릴레이에서 다시
// 흘러와도 되살아나지 않는다 — 받지 않고, 목록에 안 보이고, 다시 올리지도 않는다.
// 🔴 남의 방을 지울 수는 없다: 지우기 요청의 서명자 == 방을 만든 글의 서명자일 때만 적는다.

static TOMBS: Mutex<Option<std::collections::HashSet<String>>> = Mutex::new(None);
fn tomb_file() -> std::path::PathBuf {
    // 시험은 진짜 앱 폴더의 묘비를 건드리지 않는다.
    if cfg!(test) { return std::env::temp_dir().join(format!("rv-test-deleted-rooms-{}.json", std::process::id())); }
    file().with_file_name("deleted-rooms.json")
}
fn tombs<T>(f: impl FnOnce(&mut std::collections::HashSet<String>) -> T) -> T {
    let mut g = TOMBS.lock().unwrap_or_else(|e| e.into_inner());
    let set = g.get_or_insert_with(|| {
        std::fs::read_to_string(tomb_file()).ok()
            .and_then(|t| serde_json::from_str::<Vec<String>>(&t).ok())
            .map(|v| v.into_iter().collect()).unwrap_or_default()
    });
    f(set)
}
/// 지운 방인가.
pub(crate) fn room_deleted(id: &str) -> bool { tombs(|s| s.contains(&id.to_ascii_lowercase())) }
/// 이 방을 지운 방으로 적는다(디스크에 바로 쓴다). 확인은 부르는 쪽이 했다.
pub(crate) fn mark_room_deleted(id: &str) {
    let id = id.to_ascii_lowercase();
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) { return; }
    let list = tombs(|s| if s.insert(id) { let mut v: Vec<String> = s.iter().cloned().collect(); v.sort(); Some(v) } else { None });
    if let Some(v) = list { let _ = std::fs::write(tomb_file(), serde_json::to_vec(&v).unwrap_or_default()); }
}
/// 이 글의 `e` 표들.
fn e_tags(e: &Value) -> Vec<String> {
    e.get("tags").and_then(Value::as_array).map(|ts| ts.iter()
        .filter(|t| t.get(0).and_then(Value::as_str) == Some("e"))
        .filter_map(|t| t.get(1).and_then(Value::as_str).map(str::to_ascii_lowercase)).collect()).unwrap_or_default()
}
/// 공감 취소인가: e 태그가 가리키는 글이 이 릴레이에 있는 **같은 사람의 공감(kind 7)** 이다(하나라도).
fn deletes_own_reaction(d: &Value) -> bool {
    let who = d.get("pubkey").and_then(Value::as_str).unwrap_or("");
    let ids = e_tags(d);
    !who.is_empty() && !ids.is_empty() && peek(|v| v.iter().any(|x| {
        x.get("kind").and_then(Value::as_i64) == Some(7)
            && x.get("pubkey").and_then(Value::as_str) == Some(who)
            && x.get("id").and_then(Value::as_str).is_some_and(|i| ids.iter().any(|t| t == i))
    }))
}
/// 지운 방의 글인가 — 방 글(40) 자체, 그 방을 가리키는 수정(41)·대화(42).
pub(crate) fn in_deleted_room(e: &Value) -> bool {
    match e.get("kind").and_then(Value::as_i64) {
        Some(40) => e.get("id").and_then(Value::as_str).is_some_and(room_deleted),
        Some(41) | Some(42) => e_tags(e).iter().any(|id| room_deleted(id)),
        _ => false,
    }
}
/// 서명을 확인한 지우기 요청(kind 5) 하나와 그 방을 만든 글(kind 40)들 → 지울 방 번호들.
/// 만든 사람이 같을 때만 고른다.
pub(crate) fn rooms_deleted_by(del: &Value, rooms: &[Value]) -> Vec<String> {
    if del.get("kind").and_then(Value::as_i64) != Some(5) || !verify(del) { return vec![]; }
    let who = del.get("pubkey").and_then(Value::as_str).unwrap_or("");
    let want = e_tags(del);
    rooms.iter().filter(|r| r.get("kind").and_then(Value::as_i64) == Some(40)
            && r.get("pubkey").and_then(Value::as_str) == Some(who)
            && r.get("id").and_then(Value::as_str).is_some_and(|id| want.contains(&id.to_ascii_lowercase()))
            && verify(r))
        .filter_map(|r| r.get("id").and_then(Value::as_str).map(str::to_ascii_lowercase)).collect()
}

// ── 지운 글(11-12) ─────────────────────────────────────────────────────────────
//
// 「먼저 그리기」(이 컴퓨터 릴레이 저장분을 바로 보여 주기)를 하면 **지운 글이 되살아날 길**이 생긴다 —
// 저장분에 옛 사본이 남아 있거나, 바깥 릴레이가 지우기 요청을 안 따르고 옛 글을 다시 준다.
// 그래서 서명을 확인한 지우기 요청(kind 5)의 `e` 표를 「글 번호 → 지운 사람」으로 적어 두고,
// **그 글을 쓴 사람이 지운 것만** 모든 길(저장·이 컴퓨터 읽기·바깥 읽기)에서 뺀다. 남의 글은 못 지운다.

static GONE: Mutex<Option<std::collections::HashMap<String, String>>> = Mutex::new(None);
const MAX_GONE: usize = 20_000;
fn gone_file() -> std::path::PathBuf {
    if cfg!(test) { return std::env::temp_dir().join(format!("rv-test-gone-notes-{}.json", std::process::id())); }
    file().with_file_name("deleted-notes.json")
}
fn gone<T>(f: impl FnOnce(&mut std::collections::HashMap<String, String>) -> T) -> T {
    let mut g = GONE.lock().unwrap_or_else(|e| e.into_inner());
    let m = g.get_or_insert_with(|| {
        std::fs::read_to_string(gone_file()).ok()
            .and_then(|t| serde_json::from_str::<Vec<(String, String)>>(&t).ok())
            .map(|v| v.into_iter().collect()).unwrap_or_default()
    });
    f(m)
}
/// 쓴 사람이 지우기를 요청한 글인가.
pub(crate) fn is_gone(e: &Value) -> bool {
    let (Some(id), Some(pk)) = (e.get("id").and_then(Value::as_str), e.get("pubkey").and_then(Value::as_str)) else { return false };
    gone(|m| m.get(id).is_some_and(|who| who == pk))
}
/// 지우기 요청(kind 5)들을 적고, 이 컴퓨터 릴레이에 남은 그 글(같은 사람이 쓴 것)을 지운다. 서명이 맞는 것만.
/// 새로 적은 것이 있으면 true.
pub(crate) fn note_deletions(dels: &[Value]) -> bool {
    let mut fresh: Vec<(String, String)> = vec![];
    for d in dels.iter().filter(|d| d.get("kind").and_then(Value::as_i64) == Some(5) && verify(d)) {
        let who = d.get("pubkey").and_then(Value::as_str).unwrap_or("").to_string();
        for id in e_tags(d).into_iter().filter(|i| i.len() == 64) {
            fresh.push((id, who.clone()));
        }
    }
    if fresh.is_empty() { return false; }
    let changed = gone(|m| {
        let mut changed = false;
        for (id, who) in &fresh {
            if m.get(id) != Some(who) { m.insert(id.clone(), who.clone()); changed = true; }
        }
        if m.len() > MAX_GONE {
            let drop: Vec<String> = m.keys().take(m.len() - MAX_GONE).cloned().collect();
            for k in drop { m.remove(&k); }
        }
        changed.then(|| m.iter().map(|(a, b)| (a.clone(), b.clone())).collect::<Vec<_>>())
    });
    // 우체국이 맡은 그 사람의 「나만·친구만」 글도 뺀다.
    crate::post_office::forget(&fresh);
    let Some(all) = changed else { return false };
    let _ = std::fs::write(gone_file(), serde_json::to_vec(&all).unwrap_or_default());
    // 방 만들기 글(40)은 묘비 규칙(store 안 rooms_deleted_by)이 지운다 — 여기서 먼저 빼면 묘비가 안 적힌다.
    let hit = |x: &Value| !matches!(x.get("kind").and_then(Value::as_i64), Some(5 | 40)) && fresh.iter().any(|(id, who)| {
        x.get("id").and_then(Value::as_str) == Some(id.as_str()) && x.get("pubkey").and_then(Value::as_str) == Some(who.as_str())
    });
    if peek(|v| v.iter().any(hit)) {
        with(|v| v.retain(|x| !hit(x)));
    }
    true
}

/// 11-12 「먼저 그리기」: 이 컴퓨터 릴레이 저장분에서 **곧바로** 읽는다(웹소켓도 안 거친다 · 몇 ms).
/// 필터 뜻은 REQ 와 같다(NIP-01). 지운 글·지운 방 글은 빼고, 새것이 먼저, 필터의 가장 큰 limit(없으면 200, 최대 500)까지.
pub(crate) fn query_local(filters: &[Value]) -> Vec<Value> {
    let cap = filters.iter().filter_map(|f| f.get("limit").and_then(Value::as_u64)).max().unwrap_or(200).min(500) as usize;
    // 지운 것을 뺀 뒤에도 cap 개가 남게 넉넉히 뽑고 거른다.
    let mut hits: Vec<Value> = peek(|v| top_matches(v, filters, cap * 2 + 20));
    hits.retain(|e| !is_gone(e) && !in_deleted_room(e));
    hits.truncate(cap);
    hits
}

/// 필터에 맞는 글 중 새것부터 `cap` 개만 복사한다(맞는 것을 다 복사하지 않는다).
fn top_matches(v: &[Value], filters: &[Value], cap: usize) -> Vec<Value> {
    let mut hits: Vec<&Value> = v.iter().filter(|e| filters.iter().any(|f| matches(e, f))).collect();
    hits.sort_unstable_by_key(|e| std::cmp::Reverse(e.get("created_at").and_then(Value::as_i64).unwrap_or(0)));
    hits.truncate(cap);
    hits.into_iter().cloned().collect()
}

/// 11-12 바깥에서 읽어 온 글을 이 컴퓨터 릴레이에도 둔다 — 다음에 열 때 「먼저 그리기」가 그린다.
/// 받는 규칙은 손님이 올릴 때와 **똑같다**(store: 서명·종류·레이븐 이야기만·크기·나이). 뒤에서 한다(화면을 안 기다리게).
pub(crate) fn absorb(events: Vec<Value>) {
    if events.is_empty() { return; }
    let run = move || {
        let mut any = false;
        for e in events {
            let (ok, why) = store(e.clone());
            if ok && why.is_empty() {
                any = true;
                let _ = live().send(e);
            } else if ok && why == crate::post_office::TOOK {
                deliver_taken(&e);
            }
        }
        if any { start_saver(); }
    };
    match tokio::runtime::Handle::try_current() {
        Ok(h) => { h.spawn_blocking(run); }
        Err(_) => run(),
    }
}

/// 이 글이 진짜인가. **서명을 우리가 확인한다.**
///
/// 🔴 안 하면 아무나 남의 이름으로 「이 가게는 여기서 주문받습니다」를 올릴
/// 수 있고, 우리가 그것을 손님에게 나른다. 릴레이가 하는 일 중 이것만은
/// 빠뜨리면 안 된다.
pub(crate) fn verify(e: &Value) -> bool {
    use secp256k1::{schnorr::Signature, Secp256k1, XOnlyPublicKey};
    use sha2::{Digest, Sha256};

    let (Some(pk), Some(sig), Some(id)) = (
        e.get("pubkey").and_then(Value::as_str),
        e.get("sig").and_then(Value::as_str),
        e.get("id").and_then(Value::as_str),
    ) else {
        return false;
    };

    // id 는 `[0, pubkey, created_at, kind, tags, content]` 를 **공백 없이** 이은
    // JSON 의 SHA-256 이다(NIP-01). `to_string` 은 공백을 안 넣는다.
    let pre = match serde_json::to_string(&json!([
        0,
        pk,
        e.get("created_at").and_then(Value::as_i64).unwrap_or(0),
        e.get("kind").and_then(Value::as_i64).unwrap_or(0),
        e.get("tags").cloned().unwrap_or(json!([])),
        e.get("content").and_then(Value::as_str).unwrap_or(""),
    ])) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let hash = Sha256::digest(pre.as_bytes());
    // 릴레이가 내용을 바꾸고 옛 id 를 붙일 수 있다. 다시 센다.
    // 11-07 GPT P1: 대소문자만 바꾼 id 가 「다른 글」로 쌓였다(중복 검사는 원래 문자열을 본다) — id 는 소문자 그대로만 받는다.
    if hex::encode(hash) != id {
        return false;
    }

    let (Ok(pkb), Ok(sigb)) = (hex::decode(pk), hex::decode(sig)) else {
        return false;
    };
    let (Ok(xpk), Ok(s)) = (
        XOnlyPublicKey::from_slice(&pkb),
        Signature::from_slice(&sigb),
    ) else {
        return false;
    };
    let msg: [u8; 32] = hash.into();
    // 11-28 부하 시험: 확인할 때마다 문맥을 새로 만들던 것을 한 번만(겉봉이 쏟아질 때 CPU 가 여기서 샌다).
    static CTX: std::sync::OnceLock<Secp256k1<secp256k1::VerifyOnly>> = std::sync::OnceLock::new();
    CTX.get_or_init(Secp256k1::verification_only)
        .verify_schnorr(&s, &msg, &xpk)
        .is_ok()
}

/// 우체국(post_office.rs)이 같은 필터 뜻을 쓴다.
pub(crate) fn filter_matches(e: &Value, f: &Value) -> bool { matches(e, f) }

/// 이 글이 걸러진 조건에 맞나. NIP-01 의 필터 중 **우리가 쓰는 것만.**
fn matches(e: &Value, f: &Value) -> bool {
    let want = |key: &str, val: Option<&str>| -> bool {
        match f.get(key).and_then(Value::as_array) {
            None => true, // 안 적었으면 안 따진다
            Some(list) => val
                .map(|v| list.iter().any(|x| x.as_str() == Some(v)))
                .unwrap_or(false),
        }
    };
    if let Some(kinds) = f.get("kinds").and_then(Value::as_array) {
        let k = e.get("kind").and_then(Value::as_i64).unwrap_or(-1);
        if !kinds.iter().any(|x| x.as_i64() == Some(k)) {
            return false;
        }
    }
    if !want("authors", e.get("pubkey").and_then(Value::as_str)) {
        return false;
    }
    if !want("ids", e.get("id").and_then(Value::as_str)) {
        return false;
    }
    // 11-12 NIP-01 since·until — 「새 글만」 물음(마지막 받은 시각 이후)이 이 컴퓨터 릴레이에서도 맞게.
    let at = e.get("created_at").and_then(Value::as_i64).unwrap_or(0);
    if f.get("since").and_then(Value::as_i64).is_some_and(|t| at < t) || f.get("until").and_then(Value::as_i64).is_some_and(|t| at > t) {
        return false;
    }
    // `#d`·`#p` 같은 태그 조건.
    // 11-12 부하 시험: 예전에는 글 하나마다 필터 전체를 복사했다(1000곳 × 3000개 = 300만 번) — 빌려 읽는다.
    for (key, vals) in f.as_object().into_iter().flatten() {
        let Some(name) = key.strip_prefix('#') else { continue };
        let Some(vals) = vals.as_array() else { continue };
        let hit = e
            .get("tags")
            .and_then(Value::as_array)
            .map(|tags| {
                tags.iter().any(|t| {
                    t.get(0).and_then(Value::as_str) == Some(name)
                        && vals.iter().any(|v| v == &t[1])
                })
            })
            .unwrap_or(false);
        if !hit {
            return false;
        }
    }
    true
}

/// 지킴이 표시(NIP-58) — 확인 서버 열쇠가 서명한 정의(kind 30009)와 수여(kind 8)만.
/// 노드 지킴이(d=rv-node-keeper)·릴레이 지킴이(d=rv-relay-keeper, docs/KEEPER-THANKS.md §1) 둘.
/// 다른 열쇠가 쓴 같은 종류는 여전히 안 받는다(스팸 길을 열지 않는다). 서명은 store 가 따로 본다.
const KEEPER_BADGE_DS: [&str; 2] = [crate::node_keeper::AWARD_A, crate::relay_keeper::AWARD_A];
fn node_keeper_badge(e: &Value) -> bool {
    let kind = e.get("kind").and_then(Value::as_i64).unwrap_or(-1);
    if !matches!(kind, 8 | 30009) || e.get("pubkey").and_then(Value::as_str) != Some(crate::node_keeper::NODE_KEEPER_PUB) {
        return false;
    }
    let pk = crate::node_keeper::NODE_KEEPER_PUB;
    e.get("tags").and_then(Value::as_array).is_some_and(|t| {
        t.iter().any(|x| {
            let (Some(name), Some(val)) = (x.get(0).and_then(Value::as_str), x.get(1).and_then(Value::as_str)) else { return false };
            KEEPER_BADGE_DS.iter().any(|d| if kind == 8 { name == "a" && val == format!("30009:{pk}:{d}") } else { name == "d" && val == *d })
        })
    })
}

/// 이 글이 가게 공지가 **아닌** 무엇인가.
///
/// 껍데기가 맞아도 안을 봐야 한다. 판단은 셋뿐이고, 셋 다 「이게 정말
/// 가게 정보인가」를 묻는다. 글의 옳고 그름을 판정하지 않는다 — 그건
/// 우리가 할 일도 아니고, 하겠다고 나서면 그 열쇠를 우리가 갖게 된다.
fn smells_bad(e: &Value) -> Option<String> {
    // 대화 글은 다른 잣대로 본다. 아래 규칙은 전부 **가게 공지** 것이라
    // 사람이 쓴 글에 대면 전부 걸린다.
    if node_keeper_badge(e) {
        return None;
    }
    let kind = e.get("kind").and_then(Value::as_i64).unwrap_or(-1);
    if TALK_KINDS.contains(&kind) {
        return talk_smells_bad(e);
    }
    if PERSON_KINDS.contains(&kind) {
        return person_smells_bad(e);
    }
    // 0.9.17 맞교환 물건(kind 30402 + `rv-swap` 표)은 가게 공지가 아니다 — 본문은 설명 글이고
    // `d` 는 `rvswap:<txid>:<vout>` 이다. 아래 ②③ 에 대면 **우리 릴레이가 장터 물건을 전부 버린다**
    // (regtest 실측 11-07: 「가게 글의 모양이 아닙니다」). 대신 사는 쪽과 같은 모양 검사
    // (`market_listing::parse_listing`)를 통과한 것만 받는다. 체인 확인은 읽는 쪽이 한다.
    if kind == crate::arcade_listing::ARCADE_LISTING_KIND {
        return crate::arcade_listing::listing_shape(e).err();
    }
    if kind == crate::seller_status::SELLER_STATUS_KIND {
        return crate::seller_status::shape(e).err();
    }
    // 11-28 「서로 지켜 주기」 지킴이 알림(kind 30078 · d=ravenvault/keeper/v1) — 가게 공지가 아니다. 아래 ③(d=자산 이름)에 대면
    //   우리 릴레이가 전부 버린다. 같은 모양 검사(`keep_together::heartbeat_shape`)를 통과한 것만 받는다. 서명은 store 가 본다.
    if kind == crate::keep_together::HEARTBEAT_KIND && has_d(e, crate::keep_together::KEEPER_D) {
        return crate::keep_together::heartbeat_shape(e).err();
    }
    if kind == 30402 && has_t(e, "rv-swap") {
        let size = serde_json::to_string(e).map(|s| s.len()).unwrap_or(0);
        if size > MAX_EVENT_BYTES {
            return Some(format!("물건 글이 너무 큽니다({size}바이트)"));
        }
        return crate::market_listing::parse_listing(e).err().map(|why| format!("맞교환 물건 모양이 아닙니다: {why}"));
    }
    // ① 통째로 너무 크다. 가게 이름·전화·좌표·영업시간·메뉴를 다 합쳐도
    //    몇 KB 다. 그보다 크면 이건 정보가 아니라 짐이다.
    let size = serde_json::to_string(e).map(|s| s.len()).unwrap_or(0);
    if size > MAX_EVENT_BYTES {
        return Some(format!("가게 글이 너무 큽니다({size}바이트)"));
    }
    let content = e.get("content").and_then(Value::as_str).unwrap_or("");
    // ② 가게 공지는 JSON 이다. 글줄이 아니다. 아무 글이나 담아 보내는
    //    가장 쉬운 길이 이것이라 여기서 막힌다.
    if !content.trim().is_empty() && serde_json::from_str::<Value>(content).is_err() {
        return Some("가게 글의 모양이 아닙니다".into());
    }
    // ③ `d` 태그는 가게 자산 이름이다. 체인에 있는 이름의 모양이어야 한다.
    //    이걸 요구하면 아무 글이나 올리려면 **자산을 먼저 발행**해야 하고,
    //    그건 돈이 들고 체인에 영구히 남는다 — 지울 수 없는 흔적이 남는
    //    쪽이 익명으로 던지고 사라지는 것보다 훨씬 낫다.
    let d = e
        .get("tags")
        .and_then(Value::as_array)
        .and_then(|t| {
            t.iter()
                .find(|x| x.get(0).and_then(Value::as_str) == Some("d"))
                .and_then(|x| x.get(1).and_then(Value::as_str))
        })
        .unwrap_or("");
    if !looks_like_asset(d) {
        return Some("어느 가게 것인지 적혀 있지 않습니다".into());
    }
    None
}

fn has_d(e: &Value, val: &str) -> bool {
    e.get("tags").and_then(Value::as_array).is_some_and(|t| {
        t.iter().any(|x| x.get(0).and_then(Value::as_str) == Some("d") && x.get(1).and_then(Value::as_str) == Some(val))
    })
}

fn has_t(e: &Value, val: &str) -> bool {
    e.get("tags").and_then(Value::as_array).is_some_and(|t| {
        t.iter().any(|x| x.get(0).and_then(Value::as_str) == Some("t") && x.get(1).and_then(Value::as_str) == Some(val))
    })
}

/// 대화 글을 **저장할** 것인가.
///
/// ## 무엇을 레이븐 이야기로 보나 — 셋 중 하나면 된다
///
/// ① 우리가 아는 방에 쓴 글. 방 하나가 통째로 레이븐 이야기라면 그 안의
///    글도 그렇다. 방 주인이 정하고 우리는 따른다.
/// ② `#ravencoin` · `#rvn` · `#playx` 같은 표를 단 글.
/// ③ 본문에 레이븐 주소(`R…`)나 자산 이름이 들어 있는 글.
///
/// 이 셋에 안 걸리면 **버리는 게 아니라 저장만 안 한다.** 그 글은 다른
/// 릴레이에 있고, 우리 화면은 거기서 읽는다. 계산대 디스크만 안 쓴다.
///
/// ⚠️ 글의 옳고 그름은 여전히 판정하지 않는다. 「레이븐 이야기인가」만 본다.
///    무엇이 좋은 글인지 정하는 열쇠를 우리가 가지면 안 된다.
fn talk_smells_bad(e: &Value) -> Option<String> {
    let size = serde_json::to_string(e).map(|s| s.len()).unwrap_or(0);
    if size > MAX_EVENT_BYTES {
        return Some(format!("글이 너무 큽니다({size}바이트)"));
    }
    // 방을 만드는 글(40)은 그 자체로 우리가 아는 방이 된다.
    if e.get("kind").and_then(Value::as_i64) == Some(40) {
        return None;
    }
    if about_ravencoin(e) {
        return None;
    }
    Some("레이븐 이야기가 아니라서 저장하지 않습니다".into())
}

/// 이름표·팔로우·북마크를 **저장할** 것인가. 크기 한도 + 이미 레이븐 이야기를 남긴 사람(이름표는 ravencoin 표도 된다).
fn person_smells_bad(e: &Value) -> Option<String> {
    let size = serde_json::to_string(e).map(|s| s.len()).unwrap_or(0);
    if size > MAX_EVENT_BYTES {
        return Some(format!("글이 너무 큽니다({size}바이트)"));
    }
    let pk = e.get("pubkey").and_then(Value::as_str).unwrap_or("");
    if known_author(pk) {
        return None;
    }
    let tagged = e.get("tags").and_then(Value::as_array).map(|t| {
        t.iter().any(|x| x.get(0).and_then(Value::as_str) == Some("t") && x.get(1).and_then(Value::as_str) == Some("ravencoin"))
    }).unwrap_or(false);
    if e.get("kind").and_then(Value::as_i64) == Some(0) && tagged {
        return None;
    }
    // 릴레이 목록(10002)은 레이븐 표(ravencoin) 또는 릴레이 나누기 표(ravenvault-relay)가 있으면 처음 보는 사람이어도 받는다 —
    // 이웃 데스크탑이 서로를 찾는 글이다. 사람마다 하나만 남고(덮어쓰기), 크기 한도는 위에서 봤다.
    if e.get("kind").and_then(Value::as_i64) == Some(10002) && (tagged || has_t(e, crate::relay_share::SHARE_TAG)) {
        return None;
    }
    // 쪽지 받는 곳(10050): 폰은 표 없이 `relay` 줄만 적는다. PLAY X 우체국이나 이 컴퓨터를 받는 곳으로 적은 사람은 우리 손님이다.
    if e.get("kind").and_then(Value::as_i64) == Some(crate::dm_relays::DM_LIST_KIND) {
        let ours = [crate::relay_share::clean_relay_url(crate::relay_share::DEFAULT_RELAYS[0]), crate::relay_share::current_outside_url()];
        if tagged || crate::dm_relays::relays_from_dm_list(e).iter().any(|u| ours.iter().flatten().any(|o| o == u)) {
            return None;
        }
    }
    Some("레이븐 이야기를 남긴 사람 것만 저장합니다".into())
}

/// 이 사람이 남긴 레이븐 이야기(글·방·이름표)가 이미 있나.
fn known_author(pk: &str) -> bool {
    if pk.is_empty() {
        return false;
    }
    STORE
        .lock()
        .ok()
        .and_then(|g| {
            g.as_ref().map(|v| {
                v.iter().any(|x| {
                    x.get("pubkey").and_then(Value::as_str) == Some(pk)
                        && matches!(x.get("kind").and_then(Value::as_i64), Some(0 | 1 | 40 | 41 | 42))
                })
            })
        })
        .unwrap_or(false)
}

/// 레이븐 이야기인가. 위 셋을 순서대로 본다.
fn about_ravencoin(e: &Value) -> bool {
    const MARKS: [&str; 6] = ["ravencoin", "rvn", "playx", "레이븐", "raven", "asset"];
    let tags = e.get("tags").and_then(Value::as_array).cloned().unwrap_or_default();

    // ① 방에 쓴 글이면 그 방을 아는지 본다. `e` 태그의 첫 값이 방 id 다.
    if e.get("kind").and_then(Value::as_i64) == Some(42) && known_room(&tags) {
        return true;
    }
    // ② 표(`t` 태그).
    for t in &tags {
        if t.get(0).and_then(Value::as_str) == Some("t") {
            let v = t.get(1).and_then(Value::as_str).unwrap_or("").to_lowercase();
            if MARKS.iter().any(|m| v.contains(m)) {
                return true;
            }
        }
    }
    // ③ 본문. 주소는 `R` 로 시작하고 34자다 — 그 모양이 있으면 레이븐 이야기다.
    let c = e.get("content").and_then(Value::as_str).unwrap_or("");
    let low = c.to_lowercase();
    if MARKS.iter().any(|m| low.contains(m)) {
        return true;
    }
    c.split(|ch: char| !ch.is_ascii_alphanumeric())
        .any(|w| w.len() == 34 && w.starts_with('R'))
}

/// 우리가 저장해 둔 방인가. 방을 만드는 글(40)을 받아 뒀으면 그 방을 안다.
fn known_room(tags: &[Value]) -> bool {
    let Some(room) = tags
        .iter()
        .find(|t| t.get(0).and_then(Value::as_str) == Some("e"))
        .and_then(|t| t.get(1).and_then(Value::as_str))
    else {
        return false;
    };
    STORE
        .lock()
        .ok()
        .and_then(|g| {
            g.as_ref().map(|v| {
                v.iter().any(|x| {
                    x.get("kind").and_then(Value::as_i64) == Some(40)
                        && x.get("id").and_then(Value::as_str) == Some(room)
                })
            })
        })
        .unwrap_or(false)
}

/// 레이븐코인 자산 이름의 모양인가.
///
/// 체인에 정말 있는지까지는 여기서 안 본다 — 릴레이는 노드가 따라잡는
/// 중에도 돌아야 하고, 글 하나마다 체인을 물으면 느려진다. 모양만 본다.
fn looks_like_asset(d: &str) -> bool {
    // `shop:` 접두는 우리가 붙인 것이라 벗긴다.
    let name = d.strip_prefix("shop:").unwrap_or(d);
    let core = name.split(['/', '#', '~']).next().unwrap_or("");
    (3..=31).contains(&core.len())
        && core
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '.' || c == '_')
        && core.chars().next().map(|c| c.is_ascii_uppercase()).unwrap_or(false)
}

/// 글 하나를 받아 둔다.
///
/// 🔴 **덮어쓰기 가능한 글**(30000–39999)은 같은 글쓴이·같은 `d` 태그면
/// 옛것을 지운다(NIP-33). 안 그러면 가게가 주소를 바꿀 때마다 글이 쌓이고,
/// 손님 화면이 어느 것이 최신인지 골라야 한다.
fn store(e: Value) -> (bool, String) {
    // 11-08 쪽지 보관(docs/SYNC-ARCHIVE.md §1): 겉봉(1059)은 **주인에게 온 것만** 받는다. 남의 겉봉은 디스크를 채울 뿐이다.
    let me = owner();
    // 11-28 가게 간판 열쇠에게 온 겉봉(손님이 가게에 보낸 쪽지)도 주인 것처럼 영원히 지킨다 — 우체국 칸(시한·한도)이 아니다.
    let shop = shop_owner();
    let shop_wrap = owner_wrap(&e, shop.as_deref());
    // 11-23 우체국: 남의 겉봉·「나만·친구만」 글·열쇠 꾸러미는 따로 센 「맡은 글」 칸으로(post_office.rs). 꺼져 있으면 예전처럼 거절.
    if !shop_wrap {
        if let Some(k) = crate::post_office::classify(&e, me.as_deref()) {
            return crate::post_office::take(e, k);
        }
    }
    let person_wrap = owner_wrap(&e, me.as_deref());
    let wrap = person_wrap || shop_wrap;
    // 11-23 비공개 글(4470)은 **주인 글만** 받는다(남의 비공개 글을 이 디스크에 쌓지 않는다).
    let owner_private = e.get("kind").and_then(Value::as_i64) == Some(KIND_PRIVATE_NOTE)
        && me.as_deref().is_some_and(|o| e.get("pubkey").and_then(Value::as_str) == Some(o));
    if !wrap && !owner_private && !KINDS.contains(&e.get("kind").and_then(Value::as_i64).unwrap_or(-1)) && !node_keeper_badge(&e) {
        return (false, "이 릴레이는 가게 글만 받습니다".into());
    }
    if !verify(&e) {
        return (false, "invalid: 서명이 맞지 않습니다".into());
    }
    // 11-12 지운 글(NIP-09): 지우기 요청은 저장 여부와 상관없이 기억하고(쓴 사람이 지운 것만 친다),
    //   이미 지운 글은 다시 받지 않는다 — 바깥 릴레이가 옛 사본을 다시 흘려도 되살아나지 않는다.
    // 12-02 공감 취소(kind 5 · k=7): 표가 없어도, 이 릴레이에 있는 **같은 사람의 공감(7)** 을 지우는 요청이면 저장한다
    //   (지우기를 적은 뒤에는 대상이 빠지므로 먼저 본다). 남의 공감을 가리키는 요청은 아래 기존 규칙 그대로.
    let undo_own_reaction = e.get("kind").and_then(Value::as_i64) == Some(5) && deletes_own_reaction(&e);
    if e.get("kind").and_then(Value::as_i64) == Some(5) {
        note_deletions(std::slice::from_ref(&e));
    } else if e.get("kind").and_then(Value::as_i64) != Some(40) && is_gone(&e) {
        // 방 만들기 글(40)은 아래 묘비 규칙(만든 사람의 요청 → 영원히)이 맡는다.
        return (false, "blocked: 지운 글입니다".into());
    }
    // 11-10 지운 방의 글은 받지 않는다(묘비가 이긴다).
    if in_deleted_room(&e) {
        return (false, "blocked: 지운 방입니다".into());
    }
    // 11-07 GPT P1: 서명이 덮는 일곱 칸만 남긴다 — 서명 밖에 큰 칸을 붙여 디스크를 채우지 못하게. 크기 검사는 주인 글에도 건다.
    let e = json!({
        "id": e["id"], "pubkey": e["pubkey"], "created_at": e["created_at"], "kind": e["kind"],
        "tags": e.get("tags").cloned().unwrap_or(json!([])), "content": e.get("content").cloned().unwrap_or(json!("")), "sig": e["sig"],
    });
    if serde_json::to_vec(&e).map(|b| b.len()).unwrap_or(usize::MAX) > MAX_EVENT_BYTES {
        return (false, "invalid: 글이 너무 큽니다".into());
    }
    // 🔴 **종류만 막고 내용은 안 막고 있었다**(제미나이 지적, 코드로 확인).
    //    「가게 공지」라는 껍데기만 맞으면 그 안의 글자는 자유였고, 누구든
    //    **사장 컴퓨터에 아무 글이나 남길 수** 있었다. 릴레이는 사장 집에서
    //    도는데, 남이 올린 것이 사장 디스크에 쌓이고 사장은 그걸 모른다.
    //
    //    세 가지로 좁힌다. 완전히 막을 수는 없지만 — 가게 공지에는 이름과
    //    설명이 있어야 하니까 — **비싸고 눈에 띄게** 만든다.
    // 11-07 대표: 「자기 글도 지키려면 자기 릴레이에 올려야」 — **이 컴퓨터 주인의 글은 내용·나이·자리 규칙을 받지 않는다.**
    //    서명은 위에서 확인했다. 주인 열쇠로 서명된 글은 주인이 쓴 것이고, 주인 디스크에 주인 글을 남기는 것은 막을 이유가 없다.
    // 주인 겉봉은 봉한 내용이라 글 모양 규칙을 대지 않는다(풀지 않는다). 크기 한도는 위에서 봤다.
    let mine = wrap || me.as_deref().is_some_and(|o| e.get("pubkey").and_then(Value::as_str) == Some(o));
    if !mine && !undo_own_reaction {
        if let Some(why) = smells_bad(&e) {
            return (false, why);
        }
    }
    // 🔴 시각이 터무니없는 글은 안 받는다. 미래로 적으면 **덮어쓰기 규칙에서
    // 영원히 이기고**, 진짜 가게가 새 주소를 올려도 그 가짜가 계속 최신이 된다.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let at = e.get("created_at").and_then(Value::as_i64).unwrap_or(0);
    if at > now + 900 {
        return (false, "invalid: 시각이 미래입니다".into());
    }
    // 이름표·팔로우·북마크는 몇 달 안 고치는 게 보통이라 오래돼도 받는다(사람마다 하나라 쌓이지 않는다).
    let person = PERSON_KINDS.contains(&e.get("kind").and_then(Value::as_i64).unwrap_or(-1));
    if !person && !mine && at < now - 90 * 86_400 {
        return (false, "invalid: 너무 오래된 글입니다".into());
    }
    let kind = e.get("kind").and_then(Value::as_i64).unwrap_or(0);
    let pk = e.get("pubkey").and_then(Value::as_str).unwrap_or("").to_string();
    let d = e
        .get("tags")
        .and_then(Value::as_array)
        .and_then(|t| {
            t.iter()
                .find(|x| x.get(0).and_then(Value::as_str) == Some("d"))
                .and_then(|x| x.get(1).and_then(Value::as_str))
        })
        .unwrap_or("")
        .to_string();
    let at = e.get("created_at").and_then(Value::as_i64).unwrap_or(0);

    with(|v| {
        if replaceable(kind) {
            // 같은 사람의 더 새 이름표·목록이 있으면 이 글은 옛것이다.
            let same = |x: &Value| x.get("kind").and_then(Value::as_i64) == Some(kind) && x.get("pubkey").and_then(Value::as_str) == Some(pk.as_str());
            // NIP-01: 더 늦은 것이 이기고, 같은 시각이면 id 가 사전순으로 작은 것이 이긴다(GPT 2차 지적 — 도착 순서로 정하면 릴레이마다 달라진다).
            let my_id = e.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let wins_over_me = |x: &Value| {
                let xa = x.get("created_at").and_then(Value::as_i64).unwrap_or(0);
                xa > at || (xa == at && x.get("id").and_then(Value::as_str).unwrap_or("") < my_id.as_str())
            };
            if v.iter().any(|x| same(x) && wins_over_me(x)) {
                return (true, "옛 글입니다".into());
            }
            if v.iter().any(|x| x.get("id") == e.get("id")) {
                return (true, "이미 있습니다".into());
            }
            v.retain(|x| !same(x));
        } else if (30000..40000).contains(&kind) {
            // 같은 자리에 더 새 글이 이미 있으면 이 글은 옛것이다.
            let newer = v.iter().any(|x| {
                x.get("kind").and_then(Value::as_i64) == Some(kind)
                    && x.get("pubkey").and_then(Value::as_str) == Some(pk.as_str())
                    && x.get("created_at").and_then(Value::as_i64).unwrap_or(0) > at
                    && x.get("tags")
                        .and_then(Value::as_array)
                        .map(|t| {
                            t.iter().any(|y| {
                                y.get(0).and_then(Value::as_str) == Some("d")
                                    && y.get(1).and_then(Value::as_str) == Some(d.as_str())
                            })
                        })
                        .unwrap_or(false)
            });
            if newer {
                return (true, "옛 글입니다".into());
            }
            v.retain(|x| {
                !(x.get("kind").and_then(Value::as_i64) == Some(kind)
                    && x.get("pubkey").and_then(Value::as_str) == Some(pk.as_str())
                    && x.get("tags")
                        .and_then(Value::as_array)
                        .map(|t| {
                            t.iter().any(|y| {
                                y.get(0).and_then(Value::as_str) == Some("d")
                                    && y.get(1).and_then(Value::as_str) == Some(d.as_str())
                            })
                        })
                        .unwrap_or(false))
            });
        } else if v
            .iter()
            .any(|x| x.get("id") == e.get("id"))
        {
            return (true, "이미 있습니다".into());
        }
        // 11-10 방 지우기: 같은 사람이 만든 방이면 묘비를 적고 그 방 글(40·41·42)을 이 컴퓨터에서 지운다.
        //   반대로 방 글(40)이 지우기 요청보다 늦게 와도, 이미 받아 둔 요청이 있으면 받지 않는다.
        if kind == 5 {
            let gone = rooms_deleted_by(&e, v);
            for id in &gone { mark_room_deleted(id); }
            if !gone.is_empty() { v.retain(|x| !in_deleted_room(x)); }
        } else if kind == 40 {
            let dels: Vec<Value> = v.iter().filter(|x| x.get("kind").and_then(Value::as_i64) == Some(5) && x.get("pubkey").and_then(Value::as_str) == Some(pk.as_str())).cloned().collect();
            if dels.iter().any(|d| !rooms_deleted_by(d, std::slice::from_ref(&e)).is_empty()) {
                if let Some(id) = e.get("id").and_then(Value::as_str) { mark_room_deleted(id); }
                return (false, "blocked: 지운 방입니다".into());
            }
        }
        v.push(e.clone());
        // 11-07 감사: 오래된 것부터 자르면 한 사람이 재접속하며 5,000개를 채워 남의 글(가게 공지 포함)을 모두 밀어낸다.
        //   → 넘칠 때는 **가장 많이 쓴 사람의 가장 오래된 글**부터 뺀다. 한 열쇠의 도배는 자기 글만 밀어낸다.
        //   11-07: **주인 글은 밀어내지 않는다** — 주인이 가장 많이 쓴 사람이어도 남의 글부터 뺀다. 한도는 남의 글에만 걸린다.
        let is_mine = |x: &Value| me.as_deref().is_some_and(|o| x.get("pubkey").and_then(Value::as_str) == Some(o))
            || owner_wrap(x, me.as_deref()) || owner_wrap(x, shop.as_deref());
        // 주인 겉봉은 따로 한도(MAX_WRAPS) — 넘치면 가장 오래된 겉봉부터. 남이 주인에게 쪽지를 쏟아도 이 칸만 찬다.
        // 11-28 가게 겉봉은 **가게 칸 따로**(같은 한도) — 가게 공개키는 체인에 공개돼 있어 누구나 쏟을 수 있다. 그래도 내 쪽지는 안 밀린다.
        for (hit, who) in [(person_wrap, me.as_deref()), (shop_wrap, shop.as_deref())] {
            if !hit { continue; }
            while v.iter().filter(|x| owner_wrap(x, who)).count() > MAX_WRAPS {
                let oldest = v.iter().enumerate().filter(|(_, x)| owner_wrap(x, who))
                    .min_by_key(|(_, x)| x.get("created_at").and_then(Value::as_i64).unwrap_or(0)).map(|(i, _)| i);
                match oldest { Some(i) => { v.remove(i); } None => break }
            }
        }
        while v.iter().filter(|x| !is_mine(x)).count() > MAX_EVENTS {
            let mut counts: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
            for x in v.iter().filter(|x| !is_mine(x)) {
                *counts.entry(x.get("pubkey").and_then(Value::as_str).unwrap_or("")).or_default() += 1;
            }
            let top = counts.into_iter().max_by_key(|(_, n)| *n).map(|(k, _)| k.to_string()).unwrap_or_default();
            match v.iter().position(|x| !is_mine(x) && x.get("pubkey").and_then(Value::as_str).unwrap_or("") == top) {
                Some(i) => { v.remove(i); }
                None => break,
            }
        }
        (true, String::new())
    })
}

// ── 내 글 지키기(11-07) ─────────────────────────────────────────────────────
//
// 대표: 「자기 글도 지키려면 자기 릴레이에 올려야 되는 거 아냐?」
//   데스크탑에서 쓴 글은 `nostrpub::targets()` 가 맨 먼저 이 컴퓨터 릴레이에 둔다.
//   **폰·웹에서 쓴 글은 여기 오지 않았다** — 공용 릴레이가 지우고 N100 이 꺼지면 사라질 수 있었다.
//   같은 12단어면 폰과 데스크탑은 같은 이름(열쇠)이다. 그래서 데스크탑이 바깥 릴레이에서
//   **내 이름으로 서명된 글**을 주기적으로 모아 여기 남긴다. 폰은 아무것도 안 해도 된다.
//   남에게 이 컴퓨터를 열어 주는 것이 아니다 — 이 컴퓨터가 바깥에 묻기만 한다.

/// 주인(이 컴퓨터의 이야기 이름) 공개 열쇠. 파일만 읽는다 — 여기서 열쇠를 **만들지 않는다**.
/// 1분 동안 기억한다(글 하나 받을 때마다 파일을 읽지 않게, 「같은 이름으로 바꾸기」 뒤에는 곧 따라가게).
static OWNER: Mutex<(Option<String>, i64)> = Mutex::new((None, 0));
#[cfg(test)]
static TEST_OWNER: Mutex<Option<String>> = Mutex::new(None);
fn owner() -> Option<String> {
    #[cfg(test)]
    if let Some(o) = TEST_OWNER.lock().unwrap_or_else(|e| e.into_inner()).clone() { return Some(o); }
    let now = now_secs();
    let mut g = OWNER.lock().unwrap_or_else(|e| e.into_inner());
    if now - g.1 >= 60 || (g.0.is_none() && now - g.1 >= 5) {
        g.0 = crate::talk::key_on_disk().and_then(|(sk, _, _)| crate::shopkey::pubkey_of(&sk).ok());
        g.1 = now;
    }
    g.0.clone()
}

/// 11-28 이 컴퓨터 가게 간판 열쇠 공개키(shopkey.json 이 있을 때만 · 만들지 않는다). 1분 기억(owner 와 같다).
#[cfg_attr(test, allow(dead_code))]
static SHOP_OWNER: Mutex<(Option<String>, i64)> = Mutex::new((None, 0));
#[cfg(test)]
static TEST_SHOP_OWNER: Mutex<Option<String>> = Mutex::new(None);
pub(crate) fn shop_owner() -> Option<String> {
    #[cfg(test)]
    return TEST_SHOP_OWNER.lock().unwrap_or_else(|e| e.into_inner()).clone();
    #[cfg(not(test))]
    {
        let now = now_secs();
        let mut g = SHOP_OWNER.lock().unwrap_or_else(|e| e.into_inner());
        if now - g.1 >= 60 || (g.0.is_none() && now - g.1 >= 5) {
            g.0 = crate::shopkey::pubkey_on_disk();
            g.1 = now;
        }
        g.0.clone()
    }
}
/// 가게 쪽지함(talk_dm.rs)이 쓴다: 이 컴퓨터가 지켜 둔 가게 간판 열쇠에게 온 겉봉(봉한 그대로).
pub(crate) fn shop_wraps(shop: &str) -> Vec<Value> {
    peek(|v| v.iter().filter(|x| owner_wrap(x, Some(shop))).cloned().collect())
}

/// 내 글 서랍(my_drawer.rs)이 쓴다: 주인 공개키.
pub(crate) fn owner_pub() -> Option<String> { owner() }
/// 11-23 내 사진 사본(my_photos.rs)이 쓴다: 이 컴퓨터가 지켜 둔 「나에게 온」 겉봉 전부(봉한 그대로 · 내가 보낸 쪽지의 내 사본 포함).
pub(crate) fn owner_wraps(me: &str) -> Vec<Value> {
    peek(|v| v.iter().filter(|x| owner_wrap(x, Some(me))).cloned().collect())
}
/// 한 사람의 글(종류 지정), 새 글이 먼저 + 그 사람이 지운 글 번호들.
/// 잠금 안에서는 그 사람 글만 복사하고, 거르기·정렬은 잠금 밖에서 한다(GPT P2 — 릴레이가 기다리지 않게).
pub(crate) fn events_of(pubkey: &str, kinds: &[i64]) -> (Vec<Value>, Vec<String>) {
    let mine: Vec<Value> = peek(|v| v.iter().filter(|x| x.get("pubkey").and_then(Value::as_str) == Some(pubkey)).cloned().collect());
    let deleted: std::collections::HashSet<String> = mine.iter()
        .filter(|x| x.get("kind").and_then(Value::as_i64) == Some(5))
        .flat_map(|x| x.get("tags").and_then(Value::as_array).cloned().unwrap_or_default())
        .filter(|t| t.get(0).and_then(Value::as_str) == Some("e"))
        .filter_map(|t| t.get(1).and_then(Value::as_str).map(str::to_string))
        .collect();
    let mut out: Vec<Value> = mine.into_iter()
        .filter(|x| x.get("kind").and_then(Value::as_i64).is_some_and(|k| kinds.contains(&k)))
        .filter(|x| x.get("id").and_then(Value::as_str).is_some_and(|id| !deleted.contains(id)))
        .collect();
    out.sort_by_key(|x| std::cmp::Reverse(x.get("created_at").and_then(Value::as_i64).unwrap_or(0)));
    (out, deleted.into_iter().collect())
}

/// 지킬 내 글의 종류: 글·방·방 글·지우기 요청·이름표·팔로우·북마크 · 11-23 「나만·친구만」 비공개 글(4470)·열쇠 꾸러미(30078).
/// 비공개 글·꾸러미는 **암호문 그대로** 둔다(풀지 않는다) · 바깥(터널) REQ 에는 안 내준다(`private_event`).
const MINE_KINDS: [i64; 10] = [1, 40, 41, 42, 5, 0, 3, 10003, KIND_PRIVATE_NOTE, 30078];

/// 11-23 「나만·친구만」 비공개 글(폰 core/talk/private-note.ts KIND_PRIVATE_NOTE). 주인 글로만 받는다.
pub(crate) const KIND_PRIVATE_NOTE: i64 = 4470;
/// 11-23 「친구만」 열쇠 꾸러미 자리(kind 30078 의 d · 폰 core/talk/circle.ts).
pub(crate) const CIRCLE_KEYS_D: &str = "ravenvault/circle-keys/v1";
/// 바깥에 내주지 않는 비공개 글인가: 4470 · 열쇠 꾸러미(30078 d=ravenvault/circle-keys/v1).
pub(crate) fn private_event(e: &Value) -> bool {
    match e.get("kind").and_then(Value::as_i64) {
        Some(KIND_PRIVATE_NOTE) => true,
        Some(30078) => e.get("tags").and_then(Value::as_array).is_some_and(|t| t.iter().any(|x|
            x.get(0).and_then(Value::as_str) == Some("d") && x.get(1).and_then(Value::as_str) == Some(CIRCLE_KEYS_D))),
        _ => false,
    }
}
/// 11-23 「사람을 적은 물음」인가(우체국·주인 비공개 글 공통 규칙): 1059 는 `#p` 를, 4470·열쇠 꾸러미는 `authors` 를 적어야 한다.
/// 그 밖의 글은 따지지 않는다(true). 친구가 내 데스크탑에서 내 「친구만」 글을 받아 가려면 authors=[나] 로 물으면 된다 —
/// 넓은 물음(사람을 안 적은 것)·그런 구독에는 안 나간다.
pub(crate) fn named_for(e: &Value, f: &Value) -> bool {
    let has = |k: &str| f.get(k).and_then(Value::as_array).is_some_and(|a| !a.is_empty());
    match e.get("kind").and_then(Value::as_i64) {
        Some(1059) => has("#p"),
        _ if private_event(e) => has("authors"),
        _ => true,
    }
}

/// 바깥(터널) 연결에 이 글을 이 물음의 답으로 내줘도 되나: 주인 비공개 글(4470·꾸러미)은 authors 를, 겉봉(1059)은 `#p` 를 적은 물음에만.
/// 01-02: 겉봉은 여태 막지 않았다 — `{kinds:[1059]}` 한 번이면 주인에게 온 겉봉이 줄줄이 나와, 받는 사람 표로 「누구 집 컴퓨터인가」가 드러났다.
/// 이름은 우체국이 맡은 글과 똑같이 앞 64개까지만(`post_office::list`) 본다 — 사용자 수천 명을 한꺼번에 적어 물으면 주인 것만 나와 누구인지 드러나던 길.
fn outside_ok(e: &Value, f: &Value) -> bool {
    if !named_for(e, f) { return false; }
    let in_first = |k: &str, hit: &dyn Fn(&str) -> bool| crate::post_office::list(f, k).into_iter().any(hit);
    match e.get("kind").and_then(Value::as_i64) {
        Some(1059) => in_first("#p", &|who| owner_wrap(e, Some(who))),
        // 꾸러미·「친구만」 글
        _ if private_event(e) => in_first("authors", &|who| e.get("pubkey").and_then(Value::as_str) == Some(who)),
        _ => true,
    }
}
/// 겉봉을 받았다는 답 — 주인 것이든 남의 것이든 같은 말로 한다(답이 다르면 맡겨 보는 것만으로 주인인지 안다).
fn same_answer(why: String) -> String {
    if why.is_empty() || why == crate::post_office::TOOK { crate::post_office::TOOK.into() } else { "duplicate: 이미 맡았습니다".into() }
}

/// 시험 전용 — 터널 없이 「창구만 열렸다」로 친다(이 시험의 실 안에서만).
#[cfg(test)]
thread_local! { static TEST_NAMELESS: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }

/// 창구만 연 컴퓨터에서 바깥에 가릴 사람들 = 이야기 주인과 가게 간판. 이 릴레이는 주인 글을 다 모아 두므로(내 글 지키기),
/// 아무나 넓게 물으면 「이 주소는 누구 집」이 드러난다. 그 사람을 적어 물은 것에는 답한다(다른 릴레이와 같다).
fn hidden_people(private_ok: bool) -> Vec<String> {
    if private_ok { return vec![]; }
    #[cfg(test)]
    if TEST_NAMELESS.with(|t| t.get()) { return owner().into_iter().chain(shop_owner()).collect(); }
    // 글 하나를 밀 때마다 연결 수만큼 묻는다 — 설정 파일을 매번 읽지 않게 10초 기억한다.
    static C: Mutex<(i64, bool)> = Mutex::new((0, false));
    let now = now_secs();
    let hide = {
        let mut g = C.lock().unwrap_or_else(|e| e.into_inner());
        if now - g.0 >= 10 { *g = (now, crate::relay_share::nameless_post()); }
        g.1
    };
    if hide { owner().into_iter().chain(shop_owner()).collect() } else { vec![] }
}
/// 이 답이 가릴 사람을 드러내나. 그 사람이 쓴 글은 그 사람(authors)이나 그 글(ids)을 콕 집은 물음에만,
/// 그 사람을 가리키는 남의 글(공감·답글)은 넓은 물음이 아닐 때만(#p 로 그 사람을 · 쓴 사람 · 글 번호를 적은 때) 준다.
fn gives_away(e: &Value, f: &Value, hide: &[String]) -> bool {
    if hide.is_empty() { return false; }
    let list = |k: &str| f.get(k).and_then(Value::as_array);
    let some = |k: &str| list(k).is_some_and(|a| !a.is_empty());
    let names = |k: &str, who: &str| list(k).is_some_and(|a| a.iter().any(|x| x.as_str() == Some(who)));
    let by = e.get("pubkey").and_then(Value::as_str).unwrap_or("");
    hide.iter().any(|me| {
        if by == me { return !names("authors", me) && !some("ids"); }
        let to = e.get("tags").and_then(Value::as_array).is_some_and(|t| t.iter().any(|x|
            x.get(0).and_then(Value::as_str) == Some("p") && x.get(1).and_then(Value::as_str) == Some(me.as_str())));
        to && !names("#p", me) && !some("authors") && !some("ids") && !some("#e")
    })
}

/// 창구만 연 컴퓨터가 바깥에 이 겉봉을 가려야 하나: 남의 겉봉은 30일만 맡으므로, 더 오래된 것이 나오면 그 사람이 주인이다.
/// `near`(같은 와이파이의 내 폰)에는 안 가린다 — 공개 릴레이가 벌써 지운 옛 쪽지를 내 데스크탑에서 찾는 길이다.
fn stale_wrap(e: &Value, hide: &[String], near: bool) -> bool {
    !near && !hide.is_empty() && e.get("kind").and_then(Value::as_i64) == Some(1059) && crate::post_office::wrap_too_old(e, now_secs())
}

/// 마지막으로 **끝까지** 모은 (주인 공개키, 시각). 주인이 바뀌면 처음부터 다시 모은다(GPT P2).
static OWN_BACKUP: Mutex<Option<(String, i64)>> = Mutex::new(None);
/// 마지막 시도의 문제(없으면 None) — 화면이 「지키는 중」이라고 거짓말하지 않게.
static OWN_BACKUP_PROBLEM: Mutex<Option<String>> = Mutex::new(None);
fn own_backup_at() -> Option<i64> {
    let me = owner()?;
    OWN_BACKUP.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|(p, _)| *p == me).map(|(_, t)| *t)
}
fn own_backup_file() -> std::path::PathBuf {
    file().with_file_name("my-notes-backup.json")
}
/// 이 컴퓨터 이야기 이름이 폰·웹 지갑(같은 12단어)과 같은 이름인가. 다르면 폰 글은 모을 수 없다(GPT P2).
fn owner_same_as_wallet() -> bool {
    crate::talk::key_on_disk().is_some_and(|(_, from, path)| from == "seed" && path == crate::identity::PATH_PERSON)
}

/// 지금 들고 있는 글을 **바로** 디스크에 쓴다(임시 파일 → 이름 바꾸기). 성공해야 true.
fn flush_now() -> bool {
    peek(|_| ());
    save_changes(false)
}

/// 한 릴레이에서 쪽을 넘기며 끝까지 읽는다(내 글 또는 나에게 온 겉봉). 릴레이마다 따로 넘긴다(합친 뒤 넘기면 가운데가 빠진다 — GPT P2).
/// 같은 초의 글이 쪽 경계에 걸려도 빠지지 않게 `until` 은 그 초를 **포함**하고, 이미 본 id 로 진전을 잰다.
/// 11-08: 쪽마다 바로 저장한다 — 오래 걸리는 첫 모으기 동안에도 모은 수가 화면에 늘어난다(진행 표시, docs/SYNC-ARCHIVE.md §2).
/// 반환: (새로 저장한 수, 끝까지 읽었나).
async fn read_from<F, Fut>(mut page: F) -> Result<(usize, bool), String>
where
    F: FnMut(Option<i64>) -> Fut,
    Fut: std::future::Future<Output = Result<(Vec<Value>, bool), String>>,
{
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut added = 0usize;
    let mut until: Option<i64> = None;
    for _ in 0..60 {
        let (events, eose) = page(until).await?;
        if !eose { return Ok((added, false)); }
        let mut fresh = 0usize;
        let mut oldest = i64::MAX;
        for e in events.iter() {
            if let Some(at) = e.get("created_at").and_then(Value::as_i64) { oldest = oldest.min(at); }
            if let Some(id) = e.get("id").and_then(Value::as_str) {
                if seen.insert(id.to_string()) {
                    fresh += 1;
                    if keep_one(e.clone()) { added += 1; }
                }
            }
        }
        if events.len() < crate::nostrpub::INBOX_PAGE { return Ok((added, true)); }
        if fresh == 0 {
            // 한 초에 한 쪽보다 많은 글 — 그 초를 건너뛰면 빠지니 끝까지 못 읽은 것으로 남긴다.
            return Ok((added, false));
        }
        until = Some(oldest);
    }
    Ok((added, false))
}

/// 하나 저장하고, **새로** 들어왔으면 true.
fn keep_one(e: Value) -> bool {
    let had = e.get("id").and_then(Value::as_str).map(|id| peek(|v| v.iter().any(|x| x.get("id").and_then(Value::as_str) == Some(id)))).unwrap_or(true);
    store(e).0 && !had
}

/// 마지막으로 **끝까지** 모은 쪽지(겉봉) (주인 공개키, 시각). 글과 따로 — 0.9.25 까지 글만 모았으니 첫 쪽지 모으기는 처음부터.
static OWN_DM_BACKUP: Mutex<Option<(String, i64)>> = Mutex::new(None);
fn own_dm_backup_at() -> Option<i64> {
    let me = owner()?;
    OWN_DM_BACKUP.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|(p, _)| *p == me).map(|(_, t)| *t)
}
/// 지난 글 모으기(처음·이름이 바뀐 뒤·사흘 넘게 꺼져 있던 뒤) 중인가. 화면이 「모으는 중」을 띄운다.
static BACKFILL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// 사흘 넘게 못 모았으면 「지난 글 모으기」로 본다(화면 표시만 다르다 — 읽는 범위는 늘 지난번 끝 이틀 전부터).
const BACKFILL_GAP_SECS: i64 = 3 * 86_400;
/// 겉봉 시각은 최대 이틀 앞당겨진다(NIP-59) — 지난번 끝에서 사흘 전부터 다시 읽는다.
const WRAP_OVERLAP_SECS: i64 = 3 * 86_400;
fn is_backfill(notes_at: Option<i64>, dms_at: Option<i64>, now: i64) -> bool {
    [notes_at, dms_at].iter().any(|t| t.is_none_or(|t| now - t > BACKFILL_GAP_SECS))
}

/// 이 컴퓨터에 보관된 (내 글 kind 1 수, 나에게 온 쪽지 겉봉 수).
fn kept_counts() -> (usize, usize) {
    let Some(me) = owner() else { return (0, 0) };
    peek(|v| {
        let notes = v.iter().filter(|x| x.get("pubkey").and_then(Value::as_str) == Some(me.as_str()) && x.get("kind").and_then(Value::as_i64) == Some(1)).count();
        let dms = v.iter().filter(|x| owner_wrap(x, Some(&me))).count();
        (notes, dms)
    })
}

fn save_backup_marks(me: &str, notes_at: Option<i64>, dms_at: Option<i64>) {
    let tmp = own_backup_file().with_extension("json.tmp");
    let body = json!({ "at": notes_at, "dm_at": dms_at, "pubkey": me });
    if std::fs::write(&tmp, serde_json::to_vec(&body).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&tmp, own_backup_file());
    }
}

/// 한 번 모으기. 처음(또는 주인이 바뀐 뒤)에는 옛 글까지, 그다음부터는 지난번 끝낸 시각 이틀(쪽지는 사흘) 전부터.
/// 내 글과 **나에게 온 쪽지 겉봉**(봉한 그대로, 풀지 않는다)을 함께 모은다.
/// 모든 닿은 릴레이를 끝까지 읽고 **디스크에 쓴 뒤에만** 「끝냄」을 남긴다(GPT P2).
pub(crate) async fn backup_my_notes_once() -> Result<usize, String> {
    let Some(me) = owner() else { return Ok(0) };
    let (notes_at, dms_at) = (own_backup_at(), own_dm_backup_at());
    let since = notes_at.map(|t| t - 2 * 86_400);
    let dm_since = dms_at.map(|t| t - WRAP_OVERLAP_SECS);
    let started = now_secs();
    BACKFILL.store(is_backfill(notes_at, dms_at, started), std::sync::atomic::Ordering::Relaxed);
    struct Done;
    impl Drop for Done { fn drop(&mut self) { BACKFILL.store(false, std::sync::atomic::Ordering::Relaxed); } }
    let _done = Done;
    use futures_util::future::join_all;
    let urls = crate::nostrpub::outside_relays();
    let (got, got_dm) = tokio::join!(
        join_all(urls.iter().map(|u| read_from(|until| crate::nostrpub::read_mine_page(u, &me, &MINE_KINDS, since, until)))),
        join_all(urls.iter().map(|u| read_from(|until| crate::nostrpub::read_wraps_page(u, &me, dm_since, until)))),
    );
    let reached = got.iter().chain(got_dm.iter()).filter(|r| r.is_ok()).count();
    if reached == 0 {
        *OWN_BACKUP_PROBLEM.lock().unwrap_or_else(|e| e.into_inner()) = Some("바깥 릴레이에 닿지 못했습니다".into());
        return Err("바깥 릴레이에 닿지 못했습니다".into());
    }
    let all_done = |rs: &[Result<(usize, bool), String>]| rs.iter().any(|r| r.is_ok()) && rs.iter().all(|r| match r { Ok((_, done)) => *done, Err(_) => true });
    let (complete, dm_complete) = (all_done(&got), all_done(&got_dm));
    let added: usize = got.iter().chain(got_dm.iter()).filter_map(|r| r.as_ref().ok().map(|(n, _)| *n)).sum();
    if !flush_now() {
        *OWN_BACKUP_PROBLEM.lock().unwrap_or_else(|e| e.into_inner()) = Some("디스크에 쓰지 못했습니다".into());
        return Err("디스크에 쓰지 못했습니다".into());
    }
    if complete { *OWN_BACKUP.lock().unwrap_or_else(|e| e.into_inner()) = Some((me.clone(), started)); }
    if dm_complete { *OWN_DM_BACKUP.lock().unwrap_or_else(|e| e.into_inner()) = Some((me.clone(), started)); }
    if complete || dm_complete { save_backup_marks(&me, own_backup_at(), own_dm_backup_at()); }
    *OWN_BACKUP_PROBLEM.lock().unwrap_or_else(|e| e.into_inner()) =
        if complete && dm_complete { None } else { Some("아직 다 모으지 못했습니다(다음에 이어서)".into()) };
    Ok(added)
}

/// 11-28 가게 쪽지 모으기 — 가게 간판 열쇠에게 온 겉봉을 바깥 릴레이에서 모아 이 컴퓨터에 남긴다(풀지 않는다 · 영원히).
/// 🔴 사람 열쇠 모으기와 **따로**(다른 차례 · 가게 칸 연결 relay_pool::LANE_SHOP) — 한 물음·한 연결에 두 공개키를 싣지 않는다.
/// (가게 공개키, 끝까지 모은 시각). 가게 열쇠가 바뀌면 처음부터.
static SHOP_DM_BACKUP: Mutex<Option<(String, i64)>> = Mutex::new(None);
fn shop_backup_file() -> std::path::PathBuf {
    file().with_file_name("shop-dm-backup.json")
}
pub(crate) async fn backup_shop_wraps_once() -> Result<usize, String> {
    let Some(shop) = shop_owner() else { return Ok(0) };
    let at = SHOP_DM_BACKUP.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|(p, _)| *p == shop).map(|(_, t)| *t);
    let since = at.map(|t| t - WRAP_OVERLAP_SECS);
    let started = now_secs();
    let lane = crate::relay_pool::LANE_SHOP;
    let urls: Vec<String> = crate::nostrpub::outside_relays().into_iter().map(|u| format!("{lane}{u}")).collect();
    let got = futures_util::future::join_all(urls.iter().map(|u| read_from(|until| crate::nostrpub::read_wraps_page(u, &shop, since, until)))).await;
    if got.iter().all(|r| r.is_err()) {
        return Err("바깥 릴레이에 닿지 못했습니다".into());
    }
    let done = got.iter().all(|r| match r { Ok((_, d)) => *d, Err(_) => true });
    let added: usize = got.iter().filter_map(|r| r.as_ref().ok().map(|(n, _)| *n)).sum();
    if !flush_now() {
        return Err("디스크에 쓰지 못했습니다".into());
    }
    if done {
        *SHOP_DM_BACKUP.lock().unwrap_or_else(|e| e.into_inner()) = Some((shop.clone(), started));
        let tmp = shop_backup_file().with_extension("json.tmp");
        if std::fs::write(&tmp, serde_json::to_vec(&json!({ "pubkey": shop, "at": started })).unwrap_or_default()).is_ok() {
            let _ = std::fs::rename(&tmp, shop_backup_file());
        }
    }
    Ok(added)
}

/// 앱이 켜져 있는 동안: 30초 뒤 한 번, 그다음 15분마다 내 글을 모은다. 프로세스마다 한 번만 시작한다(GPT P2).
pub fn start_own_backup() {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        if let Ok(s) = std::fs::read_to_string(own_backup_file()) {
            if let Ok(v) = serde_json::from_str::<Value>(&s) {
                if let Some(p) = v.get("pubkey").and_then(Value::as_str) {
                    if let Some(t) = v.get("at").and_then(Value::as_i64) {
                        *OWN_BACKUP.lock().unwrap_or_else(|e| e.into_inner()) = Some((p.to_string(), t));
                    }
                    if let Some(t) = v.get("dm_at").and_then(Value::as_i64) {
                        *OWN_DM_BACKUP.lock().unwrap_or_else(|e| e.into_inner()) = Some((p.to_string(), t));
                    }
                }
            }
        }
        if let Ok(s) = std::fs::read_to_string(shop_backup_file()) {
            if let Ok(v) = serde_json::from_str::<Value>(&s) {
                if let (Some(p), Some(t)) = (v.get("pubkey").and_then(Value::as_str), v.get("at").and_then(Value::as_i64)) {
                    *SHOP_DM_BACKUP.lock().unwrap_or_else(|e| e.into_inner()) = Some((p.to_string(), t));
                }
            }
        }
        tauri::async_runtime::spawn(async {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            loop {
                let _ = backup_my_notes_once().await;
                // 11-28 가게 쪽지 — 사람 열쇠 모으기가 끝난 **뒤에** 따로(가게 칸 연결).
                let _ = backup_shop_wraps_once().await;
                // 11-23 내 사진 사본 — 모은 글·쪽지의 사진을 이 컴퓨터 일반 폴더에(my_photos.rs).
                crate::my_photos::sync_once().await;
                tokio::time::sleep(std::time::Duration::from_secs(15 * 60)).await;
            }
        });
    });
}

// ── 연결 방(RV6) — 디스크에 안 쓰는 이벤트 ─────────────────────────────────
//
// 🔴 폰↔데스크톱 연결 이벤트는 `relay-events.json` 에 **남기지 않는다.** 내용은 봉해져
//    있지만 「언제 어느 기기끼리」는 남기 때문이다. 메모리에만, 24시간, 최대 2,000개.

const EPHEMERAL_MAX: usize = 2_000;
const EPHEMERAL_TTL_SECS: i64 = 24 * 3600;
/// 한 연결이 1분에 올릴 수 있는 연결 이벤트(규격 §7: 1분 180개).
const PAIR_PER_MINUTE: usize = 180;
/// 한 연결이 동시에 열어 둘 수 있는 구독.
const MAX_SUBS: usize = 16;

static EPHEMERAL: Mutex<std::collections::VecDeque<Value>> = Mutex::new(std::collections::VecDeque::new());
static LIVE: std::sync::OnceLock<tokio::sync::broadcast::Sender<Value>> = std::sync::OnceLock::new();

/// 열린 구독에 바로 밀어 주는 방송. 느린 연결은 밀린 것을 잃는다(최대 256개 뒤처짐) —
/// 그래도 다음 REQ 에서 저장분·메모리분으로 다시 받는다.
fn live() -> &'static tokio::sync::broadcast::Sender<Value> {
    LIVE.get_or_init(|| tokio::sync::broadcast::channel(256).0)
}

/// 11-23 우체국: 새로 맡은 글의 방송 — 사람을 적은 열린 구독(1059=#p · 4470·꾸러미=authors)에만 민다(named_for). 넓은 구독은 제외.
/// 폰이 「내 우체국」을 듣고 있으면 맡기자마자 받는다.
static POST_LIVE: std::sync::OnceLock<tokio::sync::broadcast::Sender<Value>> = std::sync::OnceLock::new();
fn post_live() -> &'static tokio::sync::broadcast::Sender<Value> {
    POST_LIVE.get_or_init(|| tokio::sync::broadcast::channel(256).0)
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 연결 방 이벤트를 메모리에 두고 열린 구독에 밀어 준다. 디스크에는 안 쓴다.
pub fn publish_ephemeral(e: Value) {
    {
        let mut g = EPHEMERAL.lock().unwrap_or_else(|x| x.into_inner());
        let cut = now_secs() - EPHEMERAL_TTL_SECS;
        g.retain(|x| x.get("created_at").and_then(Value::as_i64).unwrap_or(0) >= cut);
        if g.iter().any(|x| x.get("id") == e.get("id")) {
            return;
        }
        g.push_back(e.clone());
        while g.len() > EPHEMERAL_MAX {
            g.pop_front();
        }
    }
    let _ = live().send(e);
}

fn room_of(e: &Value) -> &str {
    e.get("tags").and_then(|t| t.get(0)).and_then(|t| t.get(1)).and_then(Value::as_str).unwrap_or("")
}

/// 연결 방 글이면 서명을 확인하고(메모리에 두고·연결 쪽에 넘기고) 답을 준다. 아니면 None.
fn take_pairing_event(e: &Value) -> Option<(bool, String)> {
    if e.get("kind").and_then(Value::as_i64) != Some(42) || !crate::pairing::net::is_pairing_room(room_of(e)) {
        return None;
    }
    if crate::pairing::proto::verify_chat_event(e).is_err() {
        return Some((false, "invalid: 서명이 맞지 않습니다".into()));
    }
    publish_ephemeral(e.clone());
    crate::pairing::net::on_event(e.clone());
    Some((true, String::new()))
}

/// 손님·다른 가게가 붙는 자리. `wss://…/relay`
///
/// REQ 에는 저장분(+연결 방 메모리분)을 주고 EOSE 를 보낸 뒤, **구독을 열어 둔다** —
/// 그 뒤로 들어오는 맞는 글을 바로 밀어 준다(CLOSE 하거나 연결이 끊길 때까지).
/// 한꺼번에 붙어 있을 수 있는 연결 수. 폰 몇 대·손님 화면·다른 가게면 넉넉하다.
/// 🔴 없으면 같은 Wi-Fi(또는 터널)의 누군가가 소켓을 수천 개 열어 계산대 메모리를 다 쓴다.
/// 11-12 대표 N100 처럼 늘 켜 두고 바깥(터널)에서 많이 붙는 컴퓨터를 위해 64 → 2000(부하 시험: relay_load 시험, 1000 연결).
/// 한 곳(IP)이 다 차지하지 못하게 IP 당 20 개를 따로 센다(IP_CONNS).
const MAX_CONNS: usize = 2000;
static OPEN_CONNS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
/// 한 IP 가 한꺼번에 붙어 있을 수 있는 수. 폰 몇 대·화면 몇 개면 넉넉하다.
const MAX_CONNS_PER_IP: usize = 20;
static IP_CONNS: Mutex<Option<std::collections::HashMap<std::net::IpAddr, usize>>> = Mutex::new(None);

/// 11-23 제미나이 E3: 우체국을 기본으로 켜면 보통 집 PC·노트북도 릴레이가 된다 — 2000 연결은 과하다.
/// 큰 릴레이(가게 컴퓨터 · 고정 바깥 주소를 적은 컴퓨터 · 알림 지킴이를 켠 늘 켜 둔 컴퓨터, 예: N100)만 2000·IP 당 20,
/// 나머지는 128·IP 당 10.
const SMALL_CONNS: usize = 128;
const SMALL_CONNS_PER_IP: usize = 10;
fn big_relay() -> bool {
    #[cfg(test)]
    { return crate::server::shop_mode(); }
    #[allow(unreachable_code)]
    static CACHE: Mutex<(bool, i64)> = Mutex::new((true, 0));
    let now = now_secs();
    let mut g = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if g.1 == 0 || now - g.1 >= 60 {
        let own = crate::relay_share::load_from(&crate::paths::app_file("relay-share.json")).own_url.is_some_and(|u| !u.trim().is_empty());
        let push = std::fs::read_to_string(crate::paths::app_file("talk-push.json")).ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["enabled"].as_bool()).unwrap_or(false);
        *g = (crate::server::shop_mode() || own || push, now);
    }
    g.0
}
/// (전체 연결 상한, IP 당 상한). 11-28 핵심 우체국은 2만·IP 당 64(post_office::CORE_CAPS — 통신사 NAT 뒤 폰들).
fn conn_caps() -> (usize, usize) {
    if crate::post_office::setting().role == crate::post_office::Role::Core {
        let c = crate::post_office::CORE_CAPS;
        return (c.conns, c.conns_per_ip);
    }
    if big_relay() { (MAX_CONNS, MAX_CONNS_PER_IP) } else { (SMALL_CONNS, SMALL_CONNS_PER_IP) }
}

/// 열린 구독 `n` 개에 이 글을 밀어도 되나 — 되면 센다. 몫을 다 쓴 곳에는 밀지 않는다(글은 남아 있어 나중에 물으면 받는다).
fn push_ok(private_ok: bool, ip: Option<std::net::IpAddr>, n: usize, e: &Value) -> bool {
    if n == 0 || !counted(private_ok, ip) { return true; }
    let now = now_secs();
    let mut g = home_out();
    if g.full(now, ip) { return false; }
    g.add(now, ip, n * e.to_string().len());
    true
}

/// 건강 상태(post_core::health_json)용: 지금 붙은 연결 수.
pub(crate) fn open_conns() -> usize { OPEN_CONNS.load(std::sync::atomic::Ordering::Relaxed) }
/// 건강 상태용: (전체 연결 상한, IP 당 상한).
pub(crate) fn conn_limits() -> (usize, usize) { conn_caps() }
/// 건강 상태용: 이 컴퓨터 릴레이가 들고 있는 (우체국 말고) 글 수.
pub(crate) fn stored_count() -> usize { peek(|v| v.len()) }

// ── 11-28 겉봉 바로 배달(받는 사람별 길) ──────────────────────────────────────
//
// 전에는 새로 맡은 겉봉을 **모든 연결**에 방송했다(POST_LIVE · 256개 뒤처지면 잃음). 연결 1만 개면 겉봉 하나에 1만 번 비교하고,
// 바쁜 때 느린 폰은 쪽지를 놓쳤다. 이제 `#p` 를 적어 듣는 연결만 받는 사람(p)별로 적어 두고 그 연결에만 넣는다(O(그 사람의 기기 수)).
// 「나만·친구만」 글·꾸러미는 수가 적어 예전 방송(POST_LIVE) 그대로.

type MailTx = tokio::sync::mpsc::Sender<Value>;
static MAIL_ROUTES: Mutex<Option<std::collections::HashMap<String, Vec<(u64, MailTx)>>>> = Mutex::new(None);
static NEXT_CONN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
/// 한 연결이 듣는 받는 사람 수 상한.
const MAIL_KEYS_PER_CONN: usize = 256;

/// 한 연결의 길. 끊기면(떨어지면) 지운다.
struct MailRoute {
    id: u64,
    tx: MailTx,
    keys: Vec<String>,
}

impl MailRoute {
    fn new(tx: MailTx) -> Self {
        MailRoute { id: NEXT_CONN.fetch_add(1, std::sync::atomic::Ordering::Relaxed), tx, keys: vec![] }
    }
    /// 지금 열린 구독에서 겉봉을 들을 받는 사람들.
    fn keys_of(subs: &[(String, Vec<Value>)]) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for (_, fs) in subs {
            for f in fs {
                let kinds_ok = f.get("kinds").and_then(Value::as_array).is_none_or(|a| a.iter().any(|k| k.as_i64() == Some(1059)));
                if !kinds_ok { continue; }
                for p in f.get("#p").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
                    let p = p.to_ascii_lowercase();
                    if p.len() == 64 && !out.contains(&p) && out.len() < MAIL_KEYS_PER_CONN { out.push(p); }
                }
            }
        }
        out
    }
    fn set(&mut self, keys: Vec<String>) {
        if keys == self.keys { return; }
        let mut g = MAIL_ROUTES.lock().unwrap_or_else(|e| e.into_inner());
        let m = g.get_or_insert_with(Default::default);
        for k in &self.keys {
            if let Some(v) = m.get_mut(k) { v.retain(|(i, _)| *i != self.id); if v.is_empty() { m.remove(k); } }
        }
        for k in &keys { m.entry(k.clone()).or_default().push((self.id, self.tx.clone())); }
        self.keys = keys;
    }
}
impl Drop for MailRoute {
    fn drop(&mut self) { self.set(vec![]); }
}

/// 새로 맡은 우체국 글을 듣는 연결에 넣는다. 겉봉은 받는 사람별 길로, 나머지는 방송.
pub(crate) fn deliver_taken(e: &Value) {
    if e.get("kind").and_then(Value::as_i64) != Some(crate::post_office::KIND_WRAP) {
        let _ = post_live().send(e.clone());
        return;
    }
    let Some(p) = crate::post_office::wrap_recipient(e) else { return };
    let txs: Vec<MailTx> = MAIL_ROUTES.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        .and_then(|m| m.get(&p)).map(|v| v.iter().map(|(_, t)| t.clone()).collect()).unwrap_or_default();
    for t in txs { let _ = t.try_send(e.clone()); }
}

/// 핵심 우체국 상대에게서 받은 겉봉(맞추기)을 맡는다 — 이 컴퓨터를 듣는 폰에도 바로 넣는다. 다시 다른 핵심에 보내지는 않는다(모두가 서로 맞춘다).
pub(crate) fn take_from_peer(e: Value) -> bool {
    let (ok, why) = store(e.clone());
    if ok && why == crate::post_office::TOOK {
        deliver_taken(&e);
        return true;
    }
    if ok && why.is_empty() {
        let _ = live().send(e);
        return true;
    }
    false
}

/// 웹소켓 읽기·쓰기 버퍼(연결마다). 기본 128KB 는 연결 1만 개에 2GB 였다(11-28 부하 시험).
pub(crate) const WS_BUFFER: usize = 16 * 1024;
/// 읽지 않는 상대에게 밀린 쓰기 상한 — 넘으면 그 연결 보내기가 실패해 끊는다.
pub(crate) const WS_MAX_BACKLOG: usize = 4 * 1024 * 1024;

/// 한 연결이 1분에 올릴 수 있는 글(연결 방 글 빼고). 11-28: 「한 번 붙어 200개」는 오래 붙어 있는 메신저 폰을 막았다 → 1분 창으로.
const EVENTS_PER_MINUTE: usize = 120;
/// 한 연결이 동시에 열어 둘 수 있는 NIP-77 맞추기.
const MAX_NEGS: usize = 4;
/// 한 연결이 1분에 보낼 수 있는 물음(REQ) 수와 받아 갈 수 있는 답 크기.
const REQ_PER_MINUTE: usize = 120;
const OUT_BYTES_PER_MINUTE: usize = 16 * 1024 * 1024;
/// 집 컴퓨터(큰 릴레이가 아닌 곳)가 **모두 합쳐** 바깥에 내주는 양: 1분 30MB(초당 약 4Mb) · 하루 3GB. 넘으면 잠시 쉰다.
const HOME_BYTES_PER_MINUTE: u64 = 30 * 1024 * 1024;
const HOME_BYTES_PER_DAY: u64 = 3 * 1024 * 1024 * 1024;

/// 한 곳(IP)이 그 몫을 다 쓰지 못하게: 1분 10MB · 하루 500MB.
const HOME_IP_PER_MINUTE: u64 = 10 * 1024 * 1024;
const HOME_IP_PER_DAY: u64 = 500 * 1024 * 1024;

/// 바깥에 내준 양을 1분 창·하루 창으로 센다(전체 · IP 마다).
#[derive(Default)]
struct HomeOut { minute: i64, in_minute: u64, day: i64, in_day: u64, ips: std::collections::BTreeMap<std::net::IpAddr, (u64, u64)> }
impl HomeOut {
    fn roll(&mut self, now: i64) {
        if now / 60 != self.minute { self.minute = now / 60; self.in_minute = 0; for v in self.ips.values_mut() { v.0 = 0; } }
        if now / 86_400 != self.day { self.day = now / 86_400; self.in_day = 0; self.ips.clear(); }
    }
    fn full(&mut self, now: i64, ip: Option<std::net::IpAddr>) -> bool {
        self.roll(now);
        self.in_minute >= HOME_BYTES_PER_MINUTE || self.in_day >= HOME_BYTES_PER_DAY
            || ip.and_then(|i| self.ips.get(&i)).is_some_and(|v| v.0 >= HOME_IP_PER_MINUTE || v.1 >= HOME_IP_PER_DAY)
    }
    fn add(&mut self, now: i64, ip: Option<std::net::IpAddr>, n: usize) {
        self.roll(now);
        self.in_minute += n as u64;
        self.in_day += n as u64;
        if let Some(i) = ip { let v = self.ips.entry(i).or_default(); v.0 += n as u64; v.1 += n as u64; }
    }
}
static HOME_OUT: Mutex<HomeOut> = Mutex::new(HomeOut { minute: 0, in_minute: 0, day: 0, in_day: 0, ips: std::collections::BTreeMap::new() });
fn home_out() -> std::sync::MutexGuard<'static, HomeOut> { HOME_OUT.lock().unwrap_or_else(|e| e.into_inner()) }
/// 이 연결에 내주는 것을 세나: 집 컴퓨터이고 인터넷으로 온 상대일 때만. 이 컴퓨터 안·같은 와이파이는 인터넷을 안 쓴다.
fn counted(private_ok: bool, ip: Option<std::net::IpAddr>) -> bool {
    !private_ok && ip.is_none_or(crate::relay_share::ip_is_public) && !big_relay()
}
/// 오늘 몫을 다 썼나 — 그러면 우체국 알리기도 쉰다(post_core.rs). 맡기기만 되고 찾아가지 못하는 곳을 알리지 않는다.
pub(crate) fn home_day_spent() -> bool {
    !big_relay() && { let mut g = home_out(); g.roll(now_secs()); g.in_day >= HOME_BYTES_PER_DAY }
}

/// IP 한 자리. 끊길 때 돌려준다.
struct IpSlot(std::net::IpAddr);
impl IpSlot {
    fn take(ip: std::net::IpAddr) -> Option<Self> {
        let mut g = IP_CONNS.lock().unwrap_or_else(|e| e.into_inner());
        let n = g.get_or_insert_with(Default::default).entry(ip).or_insert(0);
        if *n >= conn_caps().1 { return None; }
        *n += 1;
        Some(IpSlot(ip))
    }
}
impl Drop for IpSlot {
    fn drop(&mut self) {
        let mut g = IP_CONNS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(m) = g.as_mut() {
            if let Some(n) = m.get_mut(&self.0) { *n = n.saturating_sub(1); if *n == 0 { m.remove(&self.0); } }
        }
    }
}

/// 누가 붙었나(IP 당 상한용). 🔴 전달 머리말(CF-Connecting-IP · X-Forwarded-For)은 **이 컴퓨터 안(터널)에서 온 연결에서만** 믿는다 —
/// 같은 와이파이의 누군가가 머리말을 꾸며 남의 자리를 쓰지 못하게. 이 컴퓨터 안에서 머리말 없이 온 연결(앱 자신·머리말 안 주는 터널)은 None(IP 상한 없음, 전체 상한만).
pub(crate) fn client_ip(peer: Option<std::net::SocketAddr>, headers: &axum::http::HeaderMap) -> Option<std::net::IpAddr> {
    let peer = peer?;
    if !peer.ip().is_loopback() { return Some(peer.ip()); }
    let h = |k: &str| headers.get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
    h("cf-connecting-ip").or_else(|| h("x-forwarded-for").and_then(|v| v.split(',').next().map(|x| x.trim().to_string())))
        .and_then(|v| v.parse::<std::net::IpAddr>().ok())
}

/// 연결 한 자리. 떨어질 때(연결이 끝날 때) 자리를 돌려준다.
struct ConnSlot;
impl ConnSlot {
    fn take() -> Option<Self> {
        use std::sync::atomic::Ordering::SeqCst;
        OPEN_CONNS
            .fetch_update(SeqCst, SeqCst, |n| (n < conn_caps().0).then_some(n + 1))
            .ok()
            .map(|_| ConnSlot)
    }
}
impl Drop for ConnSlot {
    fn drop(&mut self) {
        OPEN_CONNS.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

/// 11-07 감사: 연결마다 200개 제한은 다시 붙으면 풀린다 → 열쇠마다 한 시간 200개를 연결과 상관없이 센다.
const AUTHOR_PER_HOUR: u32 = 200;
fn author_budget_ok(pubkey: &str) -> bool {
    use std::sync::Mutex;
    static BUDGET: std::sync::OnceLock<Mutex<std::collections::HashMap<String, (std::time::Instant, u32)>>> = std::sync::OnceLock::new();
    let mut m = BUDGET.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    let now = std::time::Instant::now();
    if m.len() > 20_000 {
        m.retain(|_, (at, _)| now.duration_since(*at).as_secs() < 3600);
    }
    let slot = m.entry(pubkey.to_string()).or_insert((now, 0));
    if now.duration_since(slot.0).as_secs() >= 3600 {
        *slot = (now, 0);
    }
    slot.1 += 1;
    slot.1 <= AUTHOR_PER_HOUR
}

/// 11-07 감사: 말 없는 연결이 자리 64개를 영영 붙잡지 않게 — 60초마다 ping, 150초 동안 아무것도(pong 포함) 안 오면 끊는다.
const PING_EVERY_SECS: u64 = 60;
const SILENT_CLOSE_SECS: u64 = 150;

enum NegRefuse {
    Auth,
    Why(String),
}

/// NIP-77 열기: 겉봉(1059)만 · `#p`(≤64명)를 적었거나 인증한 핵심이면 전부. 첫 답(hex)까지 만든다.
/// `hide` = 창구만 연 컴퓨터가 가릴 사람들. 주인 겉봉은 따로 두므로, 빼놓으면 REQ 와 견주어 주인이 드러난다 → 남의 것처럼 같이 넣는다.
fn neg_open(filter: &Value, first_hex: &str, peer: bool, hide: &[String]) -> Result<(negentropy::Negentropy<'static, negentropy::NegentropyStorageVector>, String), NegRefuse> {
    use negentropy::{Id, Negentropy, NegentropyStorageVector};
    let kinds_ok = filter.get("kinds").and_then(Value::as_array).is_some_and(|k| !k.is_empty() && k.iter().all(|x| x.as_i64() == Some(1059)));
    if !kinds_ok {
        return Err(NegRefuse::Why("blocked: 이 우체국은 겉봉(kind 1059)만 맞춥니다".into()));
    }
    let ps: Option<Vec<String>> = filter.get("#p").and_then(Value::as_array)
        .map(|_| crate::post_office::list(filter, "#p").into_iter().map(|p| p.to_ascii_lowercase()).filter(|p| p.len() == 64).collect());
    if ps.as_ref().is_some_and(|p| p.is_empty()) {
        return Err(NegRefuse::Why("invalid: #p".into()));
    }
    if ps.is_none() && !peer {
        return Err(NegRefuse::Auth);
    }
    let since = filter.get("since").and_then(Value::as_i64).unwrap_or(0);
    let until = filter.get("until").and_then(Value::as_i64).unwrap_or(i64::MAX);
    let too_many = |n: usize| NegRefuse::Why(format!("blocked: 너무 많습니다({n}) — since 를 좁혀 주세요"));
    let mut items = crate::post_wraps::neg_items(ps.as_deref(), since, until, crate::post_core::NEG_MAX_ITEMS).map_err(too_many)?;
    let asked_owner: Vec<&String> = hide.iter().filter(|me| ps.as_ref().is_some_and(|p| p.contains(me))).collect();
    if !asked_owner.is_empty() {
        items.extend(peek(|v| v.iter().filter(|e| asked_owner.iter().any(|me| owner_wrap(e, Some(me))) && !stale_wrap(e, hide, false)).filter_map(|e| {
            let at = e.get("created_at").and_then(Value::as_i64)?;
            if at < since || at > until { return None; }
            Some((at.max(0) as u64, crate::post_wraps::id_of(e.get("id").and_then(Value::as_str)?)?))
        }).collect::<Vec<_>>()));
        items.sort_unstable();
        items.dedup();
        if items.len() > crate::post_core::NEG_MAX_ITEMS { return Err(too_many(items.len())); }
    }
    let mut st = NegentropyStorageVector::with_capacity(items.len());
    for (at, id) in items {
        st.insert(at, Id::from_byte_array(id)).map_err(|e| NegRefuse::Why(format!("error: {e}")))?;
    }
    st.seal().map_err(|e| NegRefuse::Why(format!("error: {e}")))?;
    let mut neg = Negentropy::owned(st, crate::post_core::NEG_FRAME).map_err(|e| NegRefuse::Why(format!("error: {e}")))?;
    let first = hex::decode(first_hex).map_err(|_| NegRefuse::Why("error: 첫 메시지가 hex 가 아닙니다".into()))?;
    let out = neg.reconcile(&first).map_err(|e| NegRefuse::Why(format!("error: {e}")))?;
    Ok((neg, hex::encode(out)))
}

/// IP 상한 없이(시험·regtest 가 쓴다). 앱의 /api/relay 는 serve_from 을 쓴다.
#[allow(dead_code)]
pub async fn serve(ws: WebSocket) {
    serve_from(ws, None).await
}

/// `ip` = client_ip 가 가린 상대(없으면 IP 상한을 안 건다). 비공개 글(4470·열쇠 꾸러미)은 authors 를 적은 물음에만.
pub async fn serve_from(ws: WebSocket, ip: Option<std::net::IpAddr>) {
    serve_with(ws, ip, false).await
}

/// `private_ok` = 이 컴퓨터 안에서 붙은 연결(터널·같은 와이파이 아님)이라 비공개 글도 내줘도 되나.
/// 🔴 바깥(터널)에는 4470·열쇠 꾸러미를 **사람(authors)을 적은 물음·구독에만** 보인다(11-23 — 친구가 내 「친구만」 글을 받아 가게).
///    넓은 물음·넓은 구독에는 REQ 답과 실시간 밀어주기 모두에서 뺀다.
#[allow(dead_code)]
pub async fn serve_with(ws: WebSocket, ip: Option<std::net::IpAddr>, private_ok: bool) {
    serve_near(ws, ip, private_ok, false).await
}

/// `near` = 같은 와이파이의 기기가 이 컴퓨터 주소로 곧바로 붙었다(server.rs `same_wifi`).
pub async fn serve_near(mut ws: WebSocket, ip: Option<std::net::IpAddr>, private_ok: bool, near: bool) {
    let _ip_slot = match ip {
        None => None,
        Some(ip) => match IpSlot::take(ip) {
            Some(s) => Some(s),
            None => {
                let _ = ws.send(Message::Text(json!(["NOTICE", "이 주소에서 붙은 연결이 너무 많습니다."]).to_string().into())).await;
                let _ = ws.send(Message::Close(None)).await;
                return;
            }
        },
    };
    let Some(_slot) = ConnSlot::take() else {
        let _ = ws
            .send(Message::Text(json!(["NOTICE", "지금 연결이 너무 많습니다. 잠시 뒤에 다시 붙어 주세요."]).to_string().into()))
            .await;
        let _ = ws.send(Message::Close(None)).await;
        return;
    };
    // 🔴 **한 연결이 쏟아붓는 것을 막는다.** 서명이 맞는 글은 누구나 얼마든지
    // 만들 수 있다(열쇠 하나면 된다). 막지 않으면 한 사람이 5,000개를 채워
    // **이 가게의 진짜 공지를 밀어내고**, 그 사이 디스크와 CPU 를 다 쓴다.
    //
    // 한 번 붙어서 200개까지. 더 보내려면 다시 붙어야 하고, 그건 눈에 띈다.
    // (연결 방 글은 오래 붙어 있는 폰이 쓰므로 따로 1분 180개로 센다.)
    let mut event_times: std::collections::VecDeque<std::time::Instant> = Default::default();
    let mut pair_times: std::collections::VecDeque<std::time::Instant> = Default::default();
    // 11-28 받는 사람별 겉봉 길 · NIP-42 인증(핵심끼리) · NIP-77 맞추기.
    let (mail_tx, mut mail_rx) = tokio::sync::mpsc::channel::<Value>(1024);
    let mut mail = MailRoute::new(mail_tx);
    let mut challenge: Option<String> = None;
    let mut authed: Option<String> = None;
    let mut negs: std::collections::HashMap<String, negentropy::Negentropy<'static, negentropy::NegentropyStorageVector>> = Default::default();
    let mut subs: Vec<(String, Vec<Value>)> = Vec::new();
    // 제미나이 E3: 연결마다 1분 물음 수·답 크기.
    let mut req_times: std::collections::VecDeque<std::time::Instant> = Default::default();
    let mut out_window = (std::time::Instant::now(), 0usize);
    let mut rx = live().subscribe();
    let mut post_rx = post_live().subscribe();
    let mut heard = std::time::Instant::now();
    let mut ping = tokio::time::interval(std::time::Duration::from_secs(PING_EVERY_SECS));
    ping.tick().await;
    loop {
        let msg = tokio::select! {
            m = ws.recv() => { heard = std::time::Instant::now(); m },
            _ = ping.tick() => {
                let pinged = tokio::time::timeout(std::time::Duration::from_secs(10), ws.send(Message::Ping(Vec::new().into()))).await;
                if heard.elapsed().as_secs() >= SILENT_CLOSE_SECS || !matches!(pinged, Ok(Ok(()))) {
                    let _ = ws.send(Message::Close(None)).await;
                    return;
                }
                continue;
            }
            got = mail_rx.recv() => {
                if let Some(e) = got {
                    // 창구만 연 컴퓨터에서는 맡은 겉봉도 주인 것과 똑같이 앞 64개 이름에만 민다.
                    let quiet = !hidden_people(private_ok).is_empty();
                    let hits: Vec<String> = subs.iter().filter(|(_, fs)| fs.iter().any(|f| matches(&e, f) && named_for(&e, f) && (!quiet || outside_ok(&e, f)))).map(|(id, _)| id.clone()).collect();
                    if !push_ok(private_ok, ip, hits.len(), &e) { continue; }
                    for id in hits {
                        let pushed = tokio::time::timeout(std::time::Duration::from_secs(10), ws.send(Message::Text(json!(["EVENT", id, e]).to_string().into()))).await;
                        if !matches!(pushed, Ok(Ok(()))) { return; }
                    }
                }
                continue;
            }
            held = post_rx.recv() => {
                if let Ok(e) = held {
                    let quiet = !hidden_people(private_ok).is_empty();
                    let hits: Vec<String> = subs.iter().filter(|(_, fs)| fs.iter().any(|f| matches(&e, f) && named_for(&e, f) && (!quiet || outside_ok(&e, f)))).map(|(id, _)| id.clone()).collect();
                    if !push_ok(private_ok, ip, hits.len(), &e) { continue; }
                    for id in hits {
                        let pushed = tokio::time::timeout(std::time::Duration::from_secs(10), ws.send(Message::Text(json!(["EVENT", id, e]).to_string().into()))).await;
                        if !matches!(pushed, Ok(Ok(()))) { return; }
                    }
                }
                continue;
            }
            pushed = rx.recv() => {
                match pushed {
                    Ok(e) => {
                        // 주인 비공개 글은 바깥에 authors 를 적은 구독에만(넓은 구독에는 안 민다).
                        let hide = hidden_people(private_ok);
                        // 남의 겉봉은 이 연결이 듣는 사람(mail.keys · 상한 있음)에게 온 것만 온다 — 주인 것도 같은 줄을 지난다.
                        if !hide.is_empty() && e.get("kind").and_then(Value::as_i64) == Some(1059)
                            && !mail.keys.iter().any(|k| owner_wrap(&e, Some(k))) { continue; }
                        let hits: Vec<String> = subs.iter().filter(|(_, fs)| fs.iter().any(|f| matches(&e, f) && (private_ok || outside_ok(&e, f)) && !gives_away(&e, f, &hide)) && !stale_wrap(&e, &hide, near)).map(|(id, _)| id.clone()).collect();
                        if !push_ok(private_ok, ip, hits.len(), &e) { continue; }
                        for id in hits {
                            // 읽지 않는 상대에게 밀다가 영영 멈추지 않게 10초 제한.
                            let pushed = tokio::time::timeout(std::time::Duration::from_secs(10), ws.send(Message::Text(json!(["EVENT", id, e]).to_string().into()))).await;
                            if !matches!(pushed, Ok(Ok(()))) {
                                return;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                    Err(_) => {}
                }
                continue;
            }
        };
        let Some(Ok(msg)) = msg else { break };
        let Message::Text(txt) = msg else { continue };
        // 아주 큰 글은 안 받는다. 사진을 통째로 밀어 넣는 길이 된다.
        if txt.len() > 256 * 1024 {
            let _ = ws
                .send(Message::Text(
                    json!(["NOTICE", "글이 너무 큽니다"]).to_string().into(),
                ))
                .await;
            continue;
        }
        let Ok(a) = serde_json::from_str::<Value>(&txt) else { continue };
        let Some(cmd) = a.get(0).and_then(Value::as_str) else { continue };

        match cmd {
            "EVENT" => {
                let Some(e) = a.get(1).cloned() else { continue };
                let peer = authed.as_deref().is_some_and(crate::post_core::is_core_peer);
                let id = e.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                let pairing = e.get("kind").and_then(Value::as_i64) == Some(42)
                    && crate::pairing::net::is_pairing_room(room_of(&e));
                let limited = if pairing {
                    let now = std::time::Instant::now();
                    while pair_times.front().map(|t| now.duration_since(*t).as_secs() >= 60).unwrap_or(false) {
                        pair_times.pop_front();
                    }
                    pair_times.push_back(now);
                    pair_times.len() > PAIR_PER_MINUTE
                } else if peer {
                    // 인증한 핵심 우체국(맞추기·바로 보내기) — 상대가 대역폭을 스스로 묶는다(post_core PEER_BYTES_PER_MIN).
                    false
                } else {
                    let now = std::time::Instant::now();
                    while event_times.front().is_some_and(|t| now.duration_since(*t).as_secs() >= 60) { event_times.pop_front(); }
                    event_times.push_back(now);
                    // 우체국: 겉봉 글쓴이는 1회용 열쇠라 열쇠별 예산이 안 든다 → 바깥 IP 마다 한 시간 예산(post_office.rs).
                    let wrap_over = e.get("kind").and_then(Value::as_i64) == Some(crate::post_office::KIND_WRAP)
                        && ip.is_some_and(|ip| !crate::post_office::ip_wrap_budget_ok(ip));
                    wrap_over ||
                    // 열쇠별 예산은 **서명이 맞는 글만** 센다(11-07 재검사: 남의 공개키를 적은 가짜 글로 그 사람을 막을 수 있었다).
                    event_times.len() > EVENTS_PER_MINUTE || (verify(&e) && !author_budget_ok(e.get("pubkey").and_then(Value::as_str).unwrap_or("")))
                };
                if limited {
                    let _ = ws
                        .send(Message::Text(
                            json!(["OK", id, false, "rate-limited: 한 번에 너무 많습니다"])
                                .to_string()
                                .into(),
                        ))
                        .await;
                    continue;
                }
                let quiet = e.get("kind").and_then(Value::as_i64) == Some(1059) && !hidden_people(private_ok).is_empty();
                // 창구만 연 컴퓨터는 주인에게 온 것도 남의 것과 같은 잣대로 본다(받는 사람 하나 · 30일).
                let refused = if quiet { crate::post_office::wrap_refused(&e) } else { None };
                let (ok, why) = match refused.map(|w| (false, w.to_string())).or_else(|| take_pairing_event(&e)) {
                    Some(r) => r,
                    None => {
                        let r = store(e.clone());
                        // 새로 저장한 것만 열린 구독에 민다(「이미 있습니다」·「옛 글」은 안 민다).
                        if r.0 && r.1.is_empty() {
                            let _ = live().send(e);
                        } else if r.0 && r.1 == crate::post_office::TOOK {
                            // 손님·폰이 맡긴 겉봉은 다른 핵심 우체국에도 곧바로(핵심일 때만 줄이 있다). 상대에게서 온 것은 다시 안 보낸다.
                            if !peer { crate::post_core::forward_new(&e); }
                            // 핵심 우체국이면 알림 서버에 (p, 번호)만 알린다(post_bridge · 200ms 모아서 · 평문 없음).
                            if !peer { crate::post_bridge::note(&e); }
                            deliver_taken(&e);
                        }
                        r
                    }
                };
                let why = if quiet && ok { same_answer(why) } else { why };
                let _ = ws
                    .send(Message::Text(
                        json!(["OK", id, ok, why]).to_string().into(),
                    ))
                    .await;
            }
            "REQ" => {
                let Some(sub) = a.get(1).and_then(Value::as_str) else { continue };
                let sub = sub.chars().take(64).collect::<String>();
                let now_i = std::time::Instant::now();
                while req_times.front().is_some_and(|t| now_i.duration_since(*t).as_secs() >= 60) { req_times.pop_front(); }
                req_times.push_back(now_i);
                if now_i.duration_since(out_window.0).as_secs() >= 60 { out_window = (now_i, 0); }
                // 인증한 핵심 우체국은 맞추기에서 빠진 것을 100개씩 연달아 묻는다 — 연결별 물음 상한을 안 건다(상대가 분당 바이트로 스스로 묶는다).
                let peer_req = authed.as_deref().is_some_and(crate::post_core::is_core_peer);
                let home = counted(private_ok, ip);
                let home_full = home && home_out().full(now_secs(), ip);
                if !peer_req && (home_full || req_times.len() > REQ_PER_MINUTE || out_window.1 > OUT_BYTES_PER_MINUTE) {
                    let _ = ws.send(Message::Text(json!(["CLOSED", sub, "rate-limited: 잠시 뒤에 다시 물어 주세요"]).to_string().into())).await;
                    continue;
                }
                // 걸러 낼 조건이 여럿 올 수 있다. 하나라도 맞으면 보낸다.
                let filters: Vec<Value> = a.as_array().map(|x| x.iter().skip(2).take(10).cloned().collect()).unwrap_or_default();
                let cap = filters
                    .iter()
                    .filter_map(|f| f.get("limit").and_then(Value::as_u64))
                    .max()
                    .unwrap_or(200)
                    .min(500) as usize;
                // 11-12 부하 시험: 맞는 것을 다 복사하던 것을 — 가리키기만 해서 새것부터 cap 개만 복사한다(잠금 시간이 짧아진다).
                let hide = hidden_people(private_ok);
                let mut hits = peek(|v| if private_ok { top_matches(v, &filters, cap) } else {
                    // 비공개 글을 뺀 뒤에도 cap 개가 차게 — 가리키기만 하는 top_matches 와 같은 방식으로 거른다.
                    // 11-23: 주인 비공개 글(4470·꾸러미)도 남의 것(우체국)과 같은 규칙 — authors 를 적은 물음에만.
                    let mut h: Vec<&Value> = v.iter().filter(|e| filters.iter().any(|f| matches(e, f) && outside_ok(e, f) && !gives_away(e, f, &hide)) && !stale_wrap(e, &hide, near)).collect();
                    h.sort_unstable_by_key(|e| std::cmp::Reverse(e.get("created_at").and_then(Value::as_i64).unwrap_or(0)));
                    h.truncate(cap);
                    h.into_iter().cloned().collect()
                });
                // 우체국 맡은 글 — 사람을 적은 물음(4470·꾸러미=authors, 1059=#p)에만. 넓은 물음에는 안 섞인다.
                hits.extend(crate::post_office::answer(&filters, cap));
                // 11-28 인증한 핵심 우체국만: 사람을 안 적은 겉봉 물음(ids · 시각 범위) — 맞추기에서 빠진 것을 받아 간다.
                if authed.as_deref().is_some_and(crate::post_core::is_core_peer) {
                    for f in &filters {
                        let only_wraps = f.get("kinds").and_then(Value::as_array).is_some_and(|k| !k.is_empty() && k.iter().all(|x| x.as_i64() == Some(1059)));
                        if !only_wraps || f.get("#p").is_some() { continue; }
                        if let Some(ids) = f.get("ids").and_then(Value::as_array) {
                            let ids: Vec<[u8; 32]> = ids.iter().filter_map(Value::as_str).filter_map(crate::post_wraps::id_of).take(cap).collect();
                            hits.extend(crate::post_wraps::by_ids(&ids));
                        } else {
                            let since = f.get("since").and_then(Value::as_i64).unwrap_or(0);
                            let until = f.get("until").and_then(Value::as_i64).unwrap_or(i64::MAX);
                            hits.extend(crate::post_wraps::by_time(since, until, cap));
                        }
                    }
                }
                {
                    let g = EPHEMERAL.lock().unwrap_or_else(|x| x.into_inner());
                    let cut = now_secs() - EPHEMERAL_TTL_SECS;
                    hits.extend(
                        g.iter()
                            .filter(|e| e.get("created_at").and_then(Value::as_i64).unwrap_or(0) >= cut)
                            .filter(|e| filters.iter().any(|f| matches(e, f)))
                            .cloned(),
                    );
                }
                // 최신이 먼저. 손님 화면이 첫 줄만 봐도 맞게.
                hits.sort_by_key(|e| -(e.get("created_at").and_then(Value::as_i64).unwrap_or(0)));
                hits.truncate(cap);
                // 11-12 부하 시험: 글마다 내보내기(flush)하지 않고 쌓았다가 EOSE 와 함께 한 번에 내보낸다.
                let sent_before = out_window.1;
                for e in hits {
                    let line = json!(["EVENT", sub, e]).to_string();
                    out_window.1 += line.len();
                    let _ = futures_util::SinkExt::feed(&mut ws, Message::Text(line.into())).await;
                }
                if home { home_out().add(now_secs(), ip, out_window.1 - sent_before); }
                // 🔴 EOSE 를 안 보내면 부르는 쪽이 **영원히 기다린다.**
                let _ = ws
                    .send(Message::Text(json!(["EOSE", sub]).to_string().into()))
                    .await;
                // 구독을 열어 둔다(같은 이름이면 바꾼다). 한 연결에 16개까지 — 넘으면 가장 옛것을 닫는다.
                subs.retain(|(id, _)| *id != sub);
                subs.push((sub, filters));
                while subs.len() > MAX_SUBS {
                    subs.remove(0);
                }
                mail.set(MailRoute::keys_of(&subs));
            }
            // 구독을 끊는다.
            "CLOSE" => {
                if let Some(sub) = a.get(1).and_then(Value::as_str) {
                    subs.retain(|(id, _)| id != sub);
                }
                mail.set(MailRoute::keys_of(&subs));
            }
            // NIP-42 — 핵심 우체국끼리만 쓴다(도전은 넓은 겉봉 맞추기를 물을 때 보낸다).
            "AUTH" => {
                let Some(e) = a.get(1) else { continue };
                let id = e.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                let who = challenge.as_deref().and_then(|c| crate::post_core::check_auth(e, c));
                let ok = who.is_some();
                if ok { authed = who; }
                let why = if ok { "" } else { "auth-required: 인증이 맞지 않습니다" };
                let _ = ws.send(Message::Text(json!(["OK", id, ok, why]).to_string().into())).await;
            }
            // NIP-77 negentropy — 겉봉(1059)만. `#p` 를 적은 것은 누구나(REQ 와 같은 노출), 안 적은 것은 인증한 핵심 우체국만.
            "NEG-OPEN" => {
                let Some(sub) = a.get(1).and_then(Value::as_str).map(|x| x.chars().take(64).collect::<String>()) else { continue };
                let now_i = std::time::Instant::now();
                while req_times.front().is_some_and(|t| now_i.duration_since(*t).as_secs() >= 60) { req_times.pop_front(); }
                req_times.push_back(now_i);
                if req_times.len() > REQ_PER_MINUTE || (counted(private_ok, ip) && home_out().full(now_secs(), ip)) {
                    let _ = ws.send(Message::Text(json!(["NEG-ERR", sub, "rate-limited: 잠시 뒤에 다시"]).to_string().into())).await;
                    continue;
                }
                let filter = a.get(2).cloned().unwrap_or(json!({}));
                let peer = authed.as_deref().is_some_and(crate::post_core::is_core_peer);
                let reply = match neg_open(&filter, a.get(3).and_then(Value::as_str).unwrap_or(""), peer, &hidden_people(private_ok)) {
                    Ok((neg, msg)) => {
                        negs.remove(&sub);
                        if negs.len() >= MAX_NEGS {
                            if let Some(k) = negs.keys().next().cloned() { negs.remove(&k); }
                        }
                        negs.insert(sub.clone(), neg);
                        json!(["NEG-MSG", sub, msg])
                    }
                    Err(NegRefuse::Auth) => {
                        let c = challenge.get_or_insert_with(crate::post_core::new_challenge).clone();
                        let _ = ws.send(Message::Text(json!(["AUTH", c]).to_string().into())).await;
                        json!(["NEG-ERR", sub, "auth-required: 핵심 우체국만 전체를 맞춥니다"])
                    }
                    Err(NegRefuse::Why(w)) => json!(["NEG-ERR", sub, w]),
                };
                let line = reply.to_string();
                out_window.1 += line.len();
                if counted(private_ok, ip) { home_out().add(now_secs(), ip, line.len()); }
                let _ = ws.send(Message::Text(line.into())).await;
            }
            "NEG-MSG" => {
                let Some(sub) = a.get(1).and_then(Value::as_str).map(str::to_string) else { continue };
                if counted(private_ok, ip) && home_out().full(now_secs(), ip) {
                    negs.remove(&sub);
                    let _ = ws.send(Message::Text(json!(["NEG-ERR", sub, "rate-limited: 잠시 뒤에 다시"]).to_string().into())).await;
                    continue;
                }
                let msg = a.get(2).and_then(Value::as_str).and_then(|h| hex::decode(h).ok());
                let reply = match (negs.get_mut(&sub), msg) {
                    (Some(neg), Some(m)) => match neg.reconcile(&m) {
                        Ok(out) => json!(["NEG-MSG", sub, hex::encode(out)]),
                        Err(e) => { negs.remove(&sub); json!(["NEG-ERR", sub, format!("error: {e}")]) }
                    },
                    (None, _) => json!(["NEG-ERR", sub, "closed: 열린 맞추기가 없습니다"]),
                    (_, None) => { negs.remove(&sub); json!(["NEG-ERR", sub, "error: 메시지가 hex 가 아닙니다"]) }
                };
                let line = reply.to_string();
                out_window.1 += line.len();
                if counted(private_ok, ip) { home_out().add(now_secs(), ip, line.len()); }
                let _ = ws.send(Message::Text(line.into())).await;
            }
            "NEG-CLOSE" => {
                if let Some(sub) = a.get(1).and_then(Value::as_str) { negs.remove(sub); }
            }
            _ => {}
        }
    }
}

/// 지금 몇 개를 들고 있나. 화면의 표시등이 읽는다.
#[tauri::command(async)]
pub fn relay_status() -> Value {
    let n = with(|v| v.len());
    let (mine, dms) = kept_counts();
    json!({
        // 내 글 지키기: 이 컴퓨터에 남은 내 글 수 · 마지막으로 바깥 릴레이에서 모아 온 시각(초, 없으면 null).
        "my_notes": mine,
        // 11-08 쪽지 보관·지난 글 모으기 진행(docs/SYNC-ARCHIVE.md §2). 전체 수는 모르므로 모은 수만.
        "my_dms": dms,
        "my_backfill": BACKFILL.load(std::sync::atomic::Ordering::Relaxed),
        "my_backup_at": own_backup_at(),
        "my_same_as_wallet": owner_same_as_wallet(),
        "my_backup_problem": OWN_BACKUP_PROBLEM.lock().unwrap_or_else(|e| e.into_inner()).clone(),
        // 🔴 `true` 를 박아 두면 안 된다. 8790 을 **옛 앱이나 남의 프로그램**이
        // 쥐고 있으면 손님 화면은 도는데 릴레이는 우리 것이 아니다. 그때
        // [릴레이 켜짐] 이라고 적으면 거짓말이고, 실제로 이 거짓말에
        // 세 번 속아서 멀쩡한 코드를 고장 났다고 판단했다.
        "running": crate::server::relay_live(),
        "events": n,
        // 11-23 우체국 맡은 글(내 글·남의 공개 글과 따로 센다).
        "post_count": crate::post_office::counts().0,
        "post_bytes": crate::post_office::counts().1,
        // 바깥에서 붙을 수 있는 주소. 터널이 꺼져 있으면 가게 안에서만이다.
        "url": crate::tunnel::alive_url()
            .map(|u| format!("{}/api/relay", u.replace("https://", "wss://"))),
    })
}

#[cfg(test)]
mod tests {

    /// 11-26 키오스크 우체국에 오락실 쪽지(31405)가 하나도 안 남았다 — 받는 종류에 없어서 「가게 글만 받습니다」로 버렸다.
    #[test]
    fn 오락실_쪽지를_받는다_모양이_틀리면_거절() {
        assert!(super::KINDS.contains(&31405));
        let c = serde_json::json!({ "kind": "rv.arcade-listing/1", "seller": "RHMKPy3Ana5NyzTgo6qWXXMiHAxzPyMgG1", "id": "star-run", "version": 2,
            "docCid": format!("Qm{}", "W".repeat(44)), "docHash": "a".repeat(64), "at": 1_790_000_000i64, "state": "open", "signature": "A".repeat(87) + "=" }).to_string();
        let ev = crate::arcade_listing::build_events(&[7u8; 32], &c, 1_790_000_000, Some("https://playx.taile277f6.ts.net")).unwrap().remove(0);
        assert_eq!(super::smells_bad(&ev), None, "가게 공지 규칙(JSON d=자산 이름)에 대지 않는다");
        let mut bad = ev.clone();
        bad["content"] = serde_json::json!("{\"kind\":\"x\"}");
        assert!(super::smells_bad(&bad).is_some());
    }

    /// 주인·저장소 전역값을 만지는 시험은 하나씩 돈다.
    static OWNER_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// 11-12 IP 당 상한: 21번째는 거절, 끊기면 자리가 돌아온다. 전달 머리말은 이 컴퓨터 안(터널)에서 온 연결에서만 믿는다.
    #[test]
    fn per_ip_slots_and_forwarded_headers_are_trusted_only_from_loopback() {
        use super::*;
        let ip: std::net::IpAddr = "203.0.113.7".parse().unwrap();
        let held: Vec<IpSlot> = (0..MAX_CONNS_PER_IP).map(|_| IpSlot::take(ip).expect("자리")).collect();
        assert!(IpSlot::take(ip).is_none(), "한 IP 가 상한을 넘었다");
        assert!(IpSlot::take("203.0.113.8".parse().unwrap()).is_some(), "다른 IP 는 따로 센다");
        drop(held);
        assert!(IpSlot::take(ip).is_some(), "끊긴 자리가 안 돌아왔다");
        let mut h = axum::http::HeaderMap::new();
        h.insert("cf-connecting-ip", "198.51.100.9".parse().unwrap());
        let lan: std::net::SocketAddr = "192.168.0.5:5000".parse().unwrap();
        let lo: std::net::SocketAddr = "127.0.0.1:5000".parse().unwrap();
        assert_eq!(client_ip(Some(lan), &h), Some(lan.ip()), "같은 와이파이가 꾸민 머리말을 믿었다");
        assert_eq!(client_ip(Some(lo), &h), Some("198.51.100.9".parse().unwrap()), "터널 머리말");
        assert_eq!(client_ip(Some(lo), &axum::http::HeaderMap::new()), None, "앱 자신은 IP 상한 밖");
        assert!(MAX_CONNS >= 1000 && MAX_SUBS <= 16);
    }

    /// 11-23 제미나이 E3: 보통 PC 는 128 연결·IP 당 10, 큰 릴레이(가게 등)는 2000·20. 물음은 연결마다 1분 120번까지.
    #[tokio::test]
    async fn small_computers_get_small_caps_and_req_floods_are_closed() {
        use super::*;
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as M;
        assert_eq!(conn_caps(), (MAX_CONNS, MAX_CONNS_PER_IP));
        crate::server::TEST_NOT_SHOP.with(|c| c.set(true));
        assert_eq!(conn_caps(), (SMALL_CONNS, SMALL_CONNS_PER_IP));
        let ip: std::net::IpAddr = "203.0.113.77".parse().unwrap();
        let held: Vec<IpSlot> = (0..SMALL_CONNS_PER_IP).map(|_| IpSlot::take(ip).expect("자리")).collect();
        assert!(IpSlot::take(ip).is_none(), "보통 PC 에서 IP 당 10 을 넘었다");
        drop(held);
        crate::server::TEST_NOT_SHOP.with(|c| c.set(false));
        let app = axum::Router::new().route("/r", axum::routing::get(|ws: axum::extract::ws::WebSocketUpgrade| async move { ws.on_upgrade(|s| serve_with(s, None, false)) }));
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        let srv = tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        let (mut a, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/r")).await.unwrap();
        let mut closed = 0;
        for i in 0..(REQ_PER_MINUTE + 3) {
            a.send(M::Text(json!(["REQ", format!("q{i}"), { "kinds": [7777], "limit": 1 }]).to_string().into())).await.unwrap();
            let v: Value = serde_json::from_str(&a.next().await.unwrap().unwrap().into_text().unwrap()).unwrap();
            if v[0] == "CLOSED" { closed += 1; }
        }
        assert_eq!(closed, 3, "1분 120번을 넘은 물음을 닫지 않았다");
        srv.abort();
    }

    /// 11-12 부하 시험(손으로 돌린다): 이 컴퓨터 릴레이에 소켓 1000개를 **한꺼번에** 붙여 두고 동시에 REQ → EOSE 시간 p50/p95.
    /// `cargo test --release --lib relay_load_1000 -- --ignored --nocapture`
    #[tokio::test(flavor = "multi_thread", worker_threads = 8)]
    #[ignore]
    async fn relay_load_1000() {
        use super::*;
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as M;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // 저장분 3000개(레이븐 이야기 글).
        let now = now_secs();
        let evs: Vec<Value> = (0..3000).map(|i| crate::shopkey::sign_with(&[(i % 200 + 1) as u8; 32], 1, json!([["t", "ravencoin"]]), &format!("글 {i}"), now - i as i64).unwrap()).collect();
        *STORE.lock().unwrap() = Some(evs);
        async fn up(ws: axum::extract::ws::WebSocketUpgrade) -> axum::response::Response {
            use axum::response::IntoResponse;
            ws.max_message_size(512 * 1024).on_upgrade(|s| serve_from(s, None)).into_response()
        }
        let app = axum::Router::new().route("/api/relay", axum::routing::get(up));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/api/relay", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await.unwrap() });
        const N: usize = 1000;
        let rss0 = rss_kb();
        // ① 붙기(동시에).
        let t = std::time::Instant::now();
        let conns = futures_util::future::join_all((0..N).map(|_| { let u = url.clone(); async move {
            let s = std::time::Instant::now();
            let r = tokio_tungstenite::connect_async(u.as_str()).await.map(|(ws, _)| ws);
            (r, s.elapsed())
        }})).await;
        let connect_all = t.elapsed();
        let mut connect_ms: Vec<f64> = conns.iter().map(|(_, d)| d.as_secs_f64() * 1000.0).collect();
        let mut socks: Vec<_> = conns.into_iter().filter_map(|(r, _)| r.ok()).collect();
        let open = socks.len();
        assert_eq!(OPEN_CONNS.load(std::sync::atomic::Ordering::SeqCst), open, "다 붙어 있어야 한다");
        let rss1 = rss_kb();
        // ② 1000곳이 동시에 REQ(최근 50개) → EOSE.
        let t = std::time::Instant::now();
        let res = futures_util::future::join_all(socks.iter_mut().enumerate().map(|(i, ws)| async move {
            let s = std::time::Instant::now();
            ws.send(M::Text(json!(["REQ", format!("s{i}"), {"kinds": [1], "#t": ["ravencoin"], "limit": 50}]).to_string().into())).await.ok()?;
            let mut n = 0;
            while let Some(Ok(m)) = ws.next().await {
                let M::Text(t) = m else { continue };
                if t.starts_with("[\"EOSE\"") { return Some((s.elapsed(), n)); }
                n += 1;
            }
            None
        })).await;
        let req_all = t.elapsed();
        let ok: Vec<_> = res.into_iter().flatten().collect();
        assert!(ok.iter().all(|(_, n)| *n == 50));
        let mut req_ms: Vec<f64> = ok.iter().map(|(d, _)| d.as_secs_f64() * 1000.0).collect();
        let pct = |v: &mut Vec<f64>, p: f64| { v.sort_by(|a, b| a.partial_cmp(b).unwrap()); v[((v.len() as f64 - 1.0) * p).round() as usize] };
        println!("[릴레이 부하] 연결 {open}/{N} (전부 {:.0}ms · 하나 p50 {:.1}ms p95 {:.1}ms) · REQ→EOSE {}/{open} (전부 {:.0}ms · p50 {:.1}ms p95 {:.1}ms) · 메모리 {}MB → {}MB",
            connect_all.as_secs_f64() * 1000.0, pct(&mut connect_ms, 0.5), pct(&mut connect_ms, 0.95),
            ok.len(), req_all.as_secs_f64() * 1000.0, pct(&mut req_ms, 0.5), pct(&mut req_ms, 0.95), rss0 / 1024, rss1 / 1024);
        assert_eq!(open, N);
        assert_eq!(ok.len(), N);
        drop(socks);
        *STORE.lock().unwrap() = Some(vec![]);
    }

    fn rss_kb() -> u64 {
        std::process::Command::new("ps").args(["-o", "rss=", "-p", &std::process::id().to_string()]).output().ok()
            .and_then(|o| String::from_utf8(o.stdout).ok()).and_then(|s| s.trim().parse().ok()).unwrap_or(0)
    }

    /// 11-12 먼저 그리기 + 지운 글: 쓴 사람의 지우기 요청만 글을 지우고, 지운 글은 다시 받지도·보이지도 않는다. since·until 은 REQ 와 같다.
    #[test]
    fn deleted_notes_stay_gone_and_local_reads_follow_since() {
        use super::*;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        *TEST_OWNER.lock().unwrap() = Some(crate::shopkey::pubkey_of(&[33u8; 32]).unwrap());
        *STORE.lock().unwrap() = Some(vec![]);
        *GONE.lock().unwrap() = Some(Default::default());
        let (a, b) = ([31u8; 32], [32u8; 32]);
        let t = json!([["t", "ravencoin"]]);
        let now = now_secs();
        let old = crate::shopkey::sign_with(&a, 1, t.clone(), "옛 글", now - 100).unwrap();
        let new = crate::shopkey::sign_with(&a, 1, t.clone(), "새 글", now).unwrap();
        assert!(store(old.clone()).0 && store(new.clone()).0);
        let f = json!({ "kinds": [1], "#t": ["ravencoin"], "limit": 60 });
        assert_eq!(query_local(std::slice::from_ref(&f)).len(), 2);
        let mut since = f.clone(); since["since"] = json!(now - 10);
        let got = query_local(&[since]);
        assert!(got.len() == 1 && got[0]["id"] == new["id"], "since 뒤 글만");
        // 남(b)의 지우기 요청은 a 의 글을 못 지운다.
        let fake = crate::shopkey::sign_with(&b, 5, json!([["e", new["id"]]]), "", now).unwrap();
        note_deletions(&[fake]);
        assert!(!is_gone(&new) && query_local(std::slice::from_ref(&f)).len() == 2, "남이 내 글을 지웠다");
        // 쓴 사람(a)의 요청 — 저장 규칙에 안 맞아(표 없음) 저장은 안 돼도 기억한다.
        let del = crate::shopkey::sign_with(&a, 5, json!([["e", new["id"]]]), "", now).unwrap();
        store(del);
        assert!(is_gone(&new));
        let left = query_local(std::slice::from_ref(&f));
        assert!(left.len() == 1 && left[0]["id"] == old["id"], "지운 글이 먼저 그리기에 남았다");
        assert!(peek(|v| !v.iter().any(|x| x["id"] == new["id"])), "지운 글이 저장분에 남았다");
        assert!(!store(new.clone()).0, "지운 글이 다시 들어왔다");
        *TEST_OWNER.lock().unwrap() = None;
    }

    /// 12-02 공감(kind 7): 폰·웹 말풍선 공감(t=ravencoin)을 받는다 · 표 없는 남의 공감은 대화 규칙대로 버린다 ·
    /// 공감 취소(kind 5, k=7)는 쓴 사람 것만 공감을 지우고, 표가 없어도 같은 사람 공감을 지우는 요청이면 저장한다.
    #[test]
    fn reactions_kind7_and_unreact_kind5() {
        use super::*;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        *TEST_OWNER.lock().unwrap() = Some(crate::shopkey::pubkey_of(&[43u8; 32]).unwrap());
        *STORE.lock().unwrap() = Some(vec![]);
        *GONE.lock().unwrap() = Some(Default::default());
        let (a, b) = ([41u8; 32], [42u8; 32]);
        let now = now_secs();
        let msg = crate::shopkey::sign_with(&b, 1, json!([["t", "ravencoin"]]), "레이븐 이야기", now - 10).unwrap();
        assert!(store(msg.clone()).0);
        let pb = msg["pubkey"].as_str().unwrap();
        // ① 폰 reactInRoom 모양: e·p·k=42 + t=ravencoin → 받는다(전에는 「가게 글만 받습니다」).
        let like = crate::shopkey::sign_with(&a, 7, json!([["e", msg["id"]], ["p", pb], ["k", "1"], ["t", "ravencoin"]]), "👍", now).unwrap();
        let (ok, why) = store(like.clone());
        assert!(ok, "공감을 버렸다: {why}");
        assert!(super::accepts_kind(7));
        assert_eq!(query_local(&[json!({ "kinds": [7], "#e": [msg["id"]] })]).len(), 1);
        // ② 레이븐 표·본문이 없는 바깥 공감은 기존 대화 규칙대로 저장하지 않는다.
        let stray = crate::shopkey::sign_with(&a, 7, json!([["e", "ab".repeat(32)], ["k", "1"]]), "+", now).unwrap();
        let (ok, why) = store(stray);
        assert!(!ok && why.contains("레이븐 이야기가 아니라서"), "{why}");
        // ③ 남(b)의 지우기 요청은 a 의 공감을 못 지운다(표 없음 → 저장도 안 함).
        let fake = crate::shopkey::sign_with(&b, 5, json!([["e", like["id"]], ["k", "7"]]), "", now).unwrap();
        assert!(!store(fake).0);
        assert!(!is_gone(&like) && query_local(&[json!({ "kinds": [7] })]).len() == 1, "남이 내 공감을 지웠다");
        // ④ 쓴 사람(a)의 공감 취소(k=7, 표 없음) → 공감이 지워지고, 취소 글은 저장돼 다른 기기에도 전해진다.
        let undo = crate::shopkey::sign_with(&a, 5, json!([["e", like["id"]], ["k", "7"]]), "", now).unwrap();
        let (ok, why) = store(undo.clone());
        assert!(ok, "공감 취소를 버렸다: {why}");
        assert!(is_gone(&like));
        assert!(query_local(&[json!({ "kinds": [7] })]).is_empty(), "취소한 공감이 남았다");
        assert_eq!(query_local(&[json!({ "kinds": [5] })]).len(), 1, "취소 글이 저장되지 않았다");
        assert!(!store(like).0, "취소한 공감이 다시 들어왔다");
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = Some(vec![]);
        *GONE.lock().unwrap() = Some(Default::default());
    }

    /// 11-10 방 지우기: 만든 사람의 지우기 요청만 묘비가 되고, 묘비가 다시 온 방 글을 이긴다. 남은 못 지운다.
    #[test]
    fn room_delete_tombstone() {
        use super::*;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        *TEST_OWNER.lock().unwrap() = Some(crate::shopkey::pubkey_of(&[23u8; 32]).unwrap());
        *STORE.lock().unwrap() = Some(vec![]);
        *TOMBS.lock().unwrap() = Some(Default::default());
        let (a, b) = ([21u8; 32], [22u8; 32]);
        let t = json!([["t", "ravencoin"]]);
        let room = crate::shopkey::sign_with(&a, 40, t.clone(), r#"{"name":"???"}"#, now_secs()).unwrap();
        let rid = room["id"].as_str().unwrap().to_string();
        assert!(store(room.clone()).0);
        let msg = crate::shopkey::sign_with(&b, 42, json!([["e", rid, "", "root"], ["t", "ravencoin"]]), "안녕", now_secs()).unwrap();
        assert!(store(msg.clone()).0);
        // 남(b)의 지우기 요청은 묘비가 안 된다.
        let fake = crate::shopkey::sign_with(&b, 5, json!([["e", rid], ["t", "ravencoin"]]), "", now_secs()).unwrap();
        store(fake);
        assert!(!room_deleted(&rid), "남이 내 방을 지웠다");
        // 만든 사람(a)의 요청 → 묘비 + 방 글·대화가 사라진다.
        let del = crate::shopkey::sign_with(&a, 5, json!([["e", rid], ["k", "40"], ["t", "ravencoin"]]), "", now_secs()).unwrap();
        assert!(store(del).0);
        assert!(room_deleted(&rid));
        assert!(peek(|v| !v.iter().any(|x| x["id"] == room["id"] || x["id"] == msg["id"])), "지운 방 글이 남았다");
        // 원본이 다시 흘러와도 안 받는다.
        assert!(!store(room.clone()).0, "지운 방이 되살아났다");
        assert!(!store(msg).0);
        assert!(crate::nostrpub::validate_publish_event(&room).is_err(), "지운 방을 다시 올렸다");
        // 묘비보다 원본이 늦게 오는 경우: 지우기 요청을 먼저 받아 둔 방.
        let room2 = crate::shopkey::sign_with(&a, 40, t, r#"{"name":"둘"}"#, now_secs()).unwrap();
        let rid2 = room2["id"].as_str().unwrap().to_string();
        let del2 = crate::shopkey::sign_with(&a, 5, json!([["e", rid2], ["t", "ravencoin"]]), "", now_secs()).unwrap();
        store(del2);
        assert!(!store(room2).0, "먼저 온 지우기 요청을 무시했다");
        assert!(room_deleted(&rid2));
        let _ = std::fs::remove_file(tomb_file());
    }

    /// 11-07 GPT P1: 주인 글이라도 ① 대소문자만 바꾼 id 는 안 받고 ② 서명 밖 칸은 버리고 ③ 크기 한도는 그대로다.
    #[test]
    fn owner_exception_keeps_id_and_size_rules() {
        use super::*;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let me_sk = [11u8; 32];
        let me = crate::shopkey::pubkey_of(&me_sk).unwrap();
        *TEST_OWNER.lock().unwrap() = Some(me.clone());
        *STORE.lock().unwrap() = Some(vec![]);
        let tags = json!([["t", "ravencoin"]]);
        let e = crate::shopkey::sign_with(&me_sk, 1, tags.clone(), "내 글", now_secs()).unwrap();
        let mut upper = e.clone();
        upper["id"] = json!(e["id"].as_str().unwrap().to_uppercase());
        assert!(!store(upper).0, "대문자 id 를 받았다");
        let mut padded = e.clone();
        padded["junk"] = json!("x".repeat(1_000_000));
        assert!(store(padded).0, "서명이 맞는 주인 글을 버렸다");
        assert!(peek(|v| v.iter().all(|x| x.get("junk").is_none())), "서명 밖 칸이 저장됐다");
        let big = crate::shopkey::sign_with(&me_sk, 1, tags, &"가".repeat(MAX_EVENT_BYTES), now_secs()).unwrap();
        assert!(!store(big).0, "크기 한도를 넘는 주인 글을 받았다");
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = None;
    }

    /// 11-07 내 글 지키기: 주인 글은 90일이 지나도 받고, 남의 글이 넘쳐도 밀려나지 않는다. 남의 옛 글은 여전히 안 받는다.
    #[test]
    fn owner_notes_are_kept_old_and_never_evicted() {
        use super::*;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let me_sk = [7u8; 32];
        let other_sk = [9u8; 32];
        let me = crate::shopkey::pubkey_of(&me_sk).unwrap();
        *TEST_OWNER.lock().unwrap() = Some(me.clone());
        *STORE.lock().unwrap() = Some(vec![]);
        let old = now_secs() - 200 * 86_400;
        let tags = json!([["t", "ravencoin"]]);
        let mine_old = crate::shopkey::sign_with(&me_sk, 1, tags.clone(), "옛날에 쓴 내 글", old).unwrap();
        assert!(store(mine_old.clone()).0, "주인의 200일 된 글을 버렸다");
        let other_old = crate::shopkey::sign_with(&other_sk, 1, tags.clone(), "남의 옛 글", old).unwrap();
        assert!(!store(other_old).0, "남의 200일 된 글을 받았다");
        // 주인이 남보다 많이 써도, 넘칠 때는 남의 글부터 빠진다.
        with(|v| {
            for i in 0..MAX_EVENTS {
                v.push(json!({ "id": format!("o{i}"), "pubkey": "b".repeat(64), "kind": 1, "created_at": now_secs() }));
            }
            for i in 0..(MAX_EVENTS + 10) {
                v.push(json!({ "id": format!("m{i}"), "pubkey": me.clone(), "kind": 1, "created_at": now_secs() }));
            }
        });
        let fresh = crate::shopkey::sign_with(&other_sk, 1, tags, "남의 새 글", now_secs()).unwrap();
        let _ = store(fresh);
        let (mine_n, others_n, has_old) = peek(|v| (
            v.iter().filter(|x| x.get("pubkey").and_then(Value::as_str) == Some(me.as_str())).count(),
            v.iter().filter(|x| x.get("pubkey").and_then(Value::as_str) != Some(me.as_str())).count(),
            v.iter().any(|x| x.get("id") == mine_old.get("id")),
        ));
        assert_eq!(mine_n, MAX_EVENTS + 11, "주인 글이 밀려났다");
        assert!(has_old, "주인 옛 글이 밀려났다");
        assert_eq!(others_n, MAX_EVENTS, "남의 글 한도가 지켜지지 않았다");
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = None;
    }

    /// 집 컴퓨터가 모두 합쳐 바깥에 내주는 양은 1분·하루로 묶인다.
    #[test]
    fn a_home_computer_has_a_total_upload_limit() {
        use super::*;
        let mut h = HomeOut::default();
        let t = 1_800_000_000;
        let (a, b): (std::net::IpAddr, std::net::IpAddr) = ("1.1.1.1".parse().unwrap(), "8.8.8.8".parse().unwrap());
        h.add(t, Some(a), HOME_IP_PER_MINUTE as usize);
        assert!(h.full(t, Some(a)) && !h.full(t, Some(b)) && !h.full(t, None), "한 곳이 다 써도 다른 사람은 받는다");
        assert!(!h.full(t + 60, Some(a)), "다음 1분에는 다시 준다");
        for _ in 0..(HOME_IP_PER_DAY / HOME_IP_PER_MINUTE) { h.add(t + 60, Some(a), HOME_IP_PER_MINUTE as usize); }
        assert!(h.full(t + 120, Some(a)) && !h.full(t + 120, Some(b)), "한 곳의 하루 몫");
        let mut h = HomeOut::default();
        assert!(!h.full(t, None));
        h.add(t, None, HOME_BYTES_PER_MINUTE as usize);
        assert!(h.full(t, None), "1분 몫을 다 썼다");
        assert!(!h.full(t + 60, None), "다음 1분에는 다시 준다");
        let mut now = t;
        for _ in 0..(HOME_BYTES_PER_DAY / HOME_BYTES_PER_MINUTE + 1) { h.add(now, None, HOME_BYTES_PER_MINUTE as usize); now += 60; }
        assert!(h.full(now, None), "하루 몫을 다 썼다");
        assert!(!h.full(now + 86_400, None));
        // 같은 와이파이·이 컴퓨터 안은 세지 않는다.
        assert!(!counted(true, None) && !counted(false, Some("192.168.0.7".parse().unwrap())));
    }

    /// 창구만 연 컴퓨터의 넓은 물음에는 주인 글이 안 섞인다. 그 사람을 적어 물으면 답한다.
    #[test]
    fn a_post_window_does_not_say_whose_computer_it_is() {
        use super::*;
        let (me, you) = ("a".repeat(64), "b".repeat(64));
        let hide = vec![me.clone()];
        let mine = json!({ "pubkey": me, "kind": 1 });
        for f in [json!({ "kinds": [1] }), json!({ "authors": [you] }), json!({ "authors": [] }), json!({ "#e": ["방"] })] { assert!(gives_away(&mine, &f, &hide), "{f}"); }
        for f in [json!({ "authors": [me] }), json!({ "ids": ["x"] })] { assert!(!gives_away(&mine, &f, &hide), "{f}"); }
        // 나를 가리키는 남의 글(공감·답글)
        let like = json!({ "pubkey": you, "kind": 7, "tags": [["e", "x"], ["p", me]] });
        for f in [json!({ "kinds": [7] }), json!({ "#p": [you] })] { assert!(gives_away(&like, &f, &hide), "{f}"); }
        for f in [json!({ "#p": [me] }), json!({ "authors": [you] }), json!({ "#e": ["x"] })] { assert!(!gives_away(&like, &f, &hide), "{f}"); }
        assert!(!gives_away(&mine, &json!({ "kinds": [1] }), &[]), "가게·릴레이 나누기를 켠 컴퓨터는 예전 그대로");
        assert!(!gives_away(&json!({ "pubkey": you }), &json!({}), &hide));
        assert!(hidden_people(true).is_empty(), "이 컴퓨터 안에서는 안 가린다");
        // 나에게 온 겉봉: 받는 사람을 적지 않은 바깥 물음에는 어느 컴퓨터도 답하지 않는다.
        let wrap = json!({ "pubkey": you, "kind": 1059, "tags": [["p", me]] });
        for f in [json!({ "kinds": [1059] }), json!({}), json!({ "ids": ["x"] }), json!({ "#p": [] })] { assert!(!outside_ok(&wrap, &f), "{f}"); }
        assert!(outside_ok(&wrap, &json!({ "kinds": [1059], "#p": [me] })));
        // 이름을 잔뜩 적어 누가 주인인지 골라내지 못한다 — 앞 64개까지만 본다.
        let mut many: Vec<String> = (0..64).map(|i| format!("{i:064x}")).collect(); many.push(me.clone());
        let note = json!({ "pubkey": me, "kind": KIND_PRIVATE_NOTE });
        assert!(!outside_ok(&wrap, &json!({ "kinds": [1059], "#p": many })) && !outside_ok(&note, &json!({ "authors": many })));
        assert!(outside_ok(&note, &json!({ "authors": [me] })));
        // 맡겼을 때의 답도 주인·남이 같다.
        assert_eq!(same_answer(String::new()), same_answer(crate::post_office::TOOK.into()));
        // 남의 것이면 벌써 지웠을 오래된 겉봉은 이름을 적어도 안 나온다.
        let t = now_secs();
        let old = |at: i64| json!({ "pubkey": you, "kind": 1059, "created_at": at, "tags": [["p", me]] });
        let f = json!({ "#p": [me] });
        assert!(!gives_away(&old(t), &f, &hide));
        assert!(stale_wrap(&old(t - 40 * 86_400), &hide, false) && !stale_wrap(&old(t - 10 * 86_400), &hide, false) && !stale_wrap(&old(t - 40 * 86_400), &[], false));
        assert!(!stale_wrap(&old(t - 40 * 86_400), &hide, true), "같은 와이파이의 내 폰은 옛 쪽지를 찾는다");
    }

    /// 진짜 릴레이에 붙어: 주인에게 온 겉봉은 넓은 바깥 물음에 하나도 안 나온다.
    #[tokio::test]
    async fn owner_mail_never_answers_a_broad_outside_question() {
        use super::*;
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as M;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let me = crate::shopkey::pubkey_of(&[7u8; 32]).unwrap();
        let wrap = crate::shopkey::sign_with(&[9u8; 32], 1059, json!([["p", me]]), "봉함", now_secs()).unwrap();
        *TEST_OWNER.lock().unwrap() = Some(me.clone());
        *STORE.lock().unwrap() = Some(vec![wrap]);
        async fn ask(private_ok: bool, f: Value) -> usize {
            let app = axum::Router::new().route("/r", axum::routing::get(move |ws: axum::extract::ws::WebSocketUpgrade| async move { ws.on_upgrade(move |s| serve_with(s, None, private_ok)) }));
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let at = l.local_addr().unwrap();
            let srv = tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
            let (mut a, _) = tokio_tungstenite::connect_async(format!("ws://{at}/r")).await.unwrap();
            a.send(M::Text(json!(["REQ", "s", f]).to_string().into())).await.unwrap();
            let mut n = 0;
            while let Ok(Some(Ok(M::Text(t)))) = tokio::time::timeout(std::time::Duration::from_secs(3), a.next()).await {
                let v: Value = serde_json::from_str(&t).unwrap();
                if v[0] == "EOSE" { break; }
                // 보관함은 시험들이 같이 쓴다 — 같은 때 다른 시험이 둔 공개 글은 세지 않고, 겉봉만 센다.
                if v[2]["kind"] == 1059 { n += 1; } else { println!("겉봉 아님: {} {}", v[0], v[2]["kind"]); }
            }
            srv.abort();
            n
        }
        assert_eq!(ask(false, json!({ "kinds": [1059] })).await, 0);
        assert_eq!(ask(false, json!({ "limit": 500 })).await, 0);
        assert_eq!(ask(false, json!({ "kinds": [1059], "#p": [me] })).await, 1, "내 폰이 내 쪽지를 못 찾는다");
        assert_eq!(ask(true, json!({ "kinds": [1059] })).await, 1);
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = Some(vec![]);
    }

    /// 11-23 「나만·친구만」: 주인 비공개 글(4470)·열쇠 꾸러미는 지켜 두되 바깥(터널) REQ 에는 안 내준다. 남의 4470 은 안 받는다.
    #[tokio::test]
    async fn private_notes_are_kept_but_never_served_outside() {
        use super::*;
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as M;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let me_sk = [7u8; 32];
        let me = crate::shopkey::pubkey_of(&me_sk).unwrap();
        *TEST_OWNER.lock().unwrap() = Some(me.clone());
        *STORE.lock().unwrap() = Some(vec![]);
        assert!(MINE_KINDS.contains(&KIND_PRIVATE_NOTE) && MINE_KINDS.contains(&30078));
        let t = now_secs();
        let note = crate::shopkey::sign_with(&me_sk, KIND_PRIVATE_NOTE, json!([]), "{\"v\":1,\"a\":\"self\",\"c\":\"x\"}", t).unwrap();
        let circle = crate::shopkey::sign_with(&me_sk, 30078, json!([["d", CIRCLE_KEYS_D]]), "{\"v\":1}", t).unwrap();
        let public = crate::shopkey::sign_with(&me_sk, 1, json!([["t", "ravencoin"]]), "공개 글", t).unwrap();
        for e in [&note, &circle, &public] { assert!(store(e.clone()).0, "주인 글을 버렸다: {e}"); }
        let theirs = crate::shopkey::sign_with(&[9u8; 32], KIND_PRIVATE_NOTE, json!([]), "{}", t).unwrap();
        assert!(!store(theirs).0, "남의 비공개 글을 받았다");
        assert!(private_event(&note) && private_event(&circle) && !private_event(&public));
        let backup = json!({ "kind": 30078, "tags": [["d", "ravenvault/backup/v1"]] });
        assert!(!private_event(&backup), "다른 30078 은 그대로");

        async fn ask(private_ok: bool, me: &str) -> Vec<i64> { ask_f(private_ok, json!({ "authors": [me], "limit": 50 })).await }
        async fn ask_f(private_ok: bool, filter: Value) -> Vec<i64> {
            let app = axum::Router::new().route("/r", axum::routing::get(move |ws: axum::extract::ws::WebSocketUpgrade| async move {
                ws.on_upgrade(move |s| serve_with(s, None, private_ok))
            }));
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = l.local_addr().unwrap();
            let srv = tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
            let (mut a, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/r")).await.unwrap();
            a.send(M::Text(json!(["REQ", "s", filter]).to_string().into())).await.unwrap();
            let mut kinds = vec![];
            while let Ok(Some(Ok(M::Text(t)))) = tokio::time::timeout(std::time::Duration::from_secs(3), a.next()).await {
                let v: Value = serde_json::from_str(&t).unwrap();
                if v[0] == "EOSE" { break; }
                kinds.push(v[2]["kind"].as_i64().unwrap());
            }
            srv.abort();
            kinds.sort();
            kinds
        }
        // 11-23: 바깥에도 authors 를 적은 물음에는 준다(친구가 내 「친구만」 글을 받아 가게) · 넓은 물음에는 안 준다.
        assert_eq!(ask(false, &me).await, vec![1, KIND_PRIVATE_NOTE, 30078], "authors 를 적은 바깥 물음에 비공개 글을 안 줬다");
        assert_eq!(ask_f(false, json!({ "kinds": [1, KIND_PRIVATE_NOTE, 30078], "limit": 50 })).await, vec![1], "넓은 바깥 물음에 비공개 글이 나갔다");
        assert_eq!(ask(true, &me).await, vec![1, KIND_PRIVATE_NOTE, 30078]);
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = None;
    }

    /// 11-23 우체국: 켜면 남의 겉봉·「나만·친구만」·꾸러미를 맡되(남의 글 한도와 따로) 사람을 적은 물음에만 내주고,
    /// 넓은 물음·열린 구독에는 안 섞는다. 주인 글 지키기는 그대로. 끄면 예전처럼 거절한다.
    #[tokio::test]
    async fn post_office_holds_locked_mail_and_hands_it_only_to_named_questions() {
        use super::*;
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as M;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _p = crate::post_office::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let me = crate::shopkey::pubkey_of(&[7u8; 32]).unwrap();
        *TEST_OWNER.lock().unwrap() = Some(me.clone());
        *STORE.lock().unwrap() = Some(vec![]);
        crate::post_office::set_on(true);
        let t = now_secs();
        let friend_sk = [0x41u8; 32];
        let friend = crate::shopkey::pubkey_of(&friend_sk).unwrap();
        let bob = crate::shopkey::pubkey_of(&[0x42u8; 32]).unwrap();
        let note = crate::shopkey::sign_with(&friend_sk, KIND_PRIVATE_NOTE, json!([]), "{\"v\":1}", t).unwrap();
        let circle = crate::shopkey::sign_with(&friend_sk, 30078, json!([["d", CIRCLE_KEYS_D]]), "{\"v\":1}", t).unwrap();
        let wrap = crate::shopkey::sign_with(&[0x43u8; 32], 1059, json!([["p", bob.clone()]]), "sealed", t).unwrap();
        for e in [&note, &circle, &wrap] {
            assert_eq!(store(e.clone()), (true, crate::post_office::TOOK.to_string()), "우체국이 안 맡았다: {e}");
        }
        assert_eq!(peek(|v| v.len()), 0, "맡은 글이 남의 글 칸에 섞였다");
        assert_eq!(crate::post_office::counts().0, 3);

        async fn ask(filter: Value, push: Option<Value>) -> (Vec<String>, Vec<String>) {
            let app = axum::Router::new().route("/r", axum::routing::get(|ws: axum::extract::ws::WebSocketUpgrade| async move {
                ws.on_upgrade(|s| serve_with(s, None, false))
            }));
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = l.local_addr().unwrap();
            let srv = tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
            let (mut a, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/r")).await.unwrap();
            a.send(M::Text(json!(["REQ", "s", filter]).to_string().into())).await.unwrap();
            let mut ids = vec![];
            while let Ok(Some(Ok(M::Text(x)))) = tokio::time::timeout(std::time::Duration::from_secs(3), a.next()).await {
                let v: Value = serde_json::from_str(&x).unwrap();
                if v[0] == "EOSE" { break; }
                ids.push(v[2]["id"].as_str().unwrap().to_string());
            }
            let mut pushed = vec![];
            if let Some(e) = push {
                let (mut b, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/r")).await.unwrap();
                b.send(M::Text(json!(["EVENT", e]).to_string().into())).await.unwrap();
                let ok = tokio::time::timeout(std::time::Duration::from_secs(3), b.next()).await.unwrap().unwrap().unwrap();
                assert!(ok.to_string().contains("true"), "{ok}");
                while let Ok(Some(Ok(M::Text(x)))) = tokio::time::timeout(std::time::Duration::from_millis(300), a.next()).await {
                    let v: Value = serde_json::from_str(&x).unwrap();
                    pushed.push(v[2]["id"].as_str().unwrap_or("").to_string());
                }
            }
            srv.abort();
            ids.sort();
            (ids, pushed)
        }
        let id = |e: &Value| e["id"].as_str().unwrap().to_string();
        let mut want = vec![id(&note), id(&circle)];
        want.sort();
        assert_eq!(ask(json!({ "authors": [friend] }), None).await.0, want, "authors 를 적은 물음에 맡은 글을 안 줬다");
        assert_eq!(ask(json!({ "#p": [bob] }), None).await.0, vec![id(&wrap)]);
        assert!(ask(json!({ "kinds": [1059, 4470, 30078] }), None).await.0.is_empty(), "넓은 물음에 맡은 글이 나갔다");
        // 받는 사람을 적은 열린 구독에는 새로 맡은 글을 바로 민다(폰이 「내 우체국」을 들을 때) · 넓은 구독에는 안 민다.
        let wrap2 = crate::shopkey::sign_with(&[0x44u8; 32], 1059, json!([["p", bob.clone()]]), "sealed-2", t).unwrap();
        let (_, pushed) = ask(json!({ "#p": [bob] }), Some(wrap2.clone())).await;
        assert_eq!(pushed, vec![id(&wrap2)], "#p 를 적은 구독에 맡은 글을 안 밀었다");
        let wrap3 = crate::shopkey::sign_with(&[0x45u8; 32], 1059, json!([["p", bob.clone()]]), "sealed-3", t).unwrap();
        let (_, pushed) = ask(json!({ "kinds": [1059] }), Some(wrap3)).await;
        assert!(pushed.is_empty(), "넓은 구독에 맡은 글을 밀었다: {pushed:?}");
        let note2 = crate::shopkey::sign_with(&friend_sk, KIND_PRIVATE_NOTE, json!([]), "{\"v\":2}", t + 1).unwrap();
        let (_, pushed) = ask(json!({ "authors": [friend], "since": t + 1 }), Some(note2.clone())).await;
        assert_eq!(pushed, vec![id(&note2)], "authors 를 적은 구독에 맡은 4470 을 안 밀었다");
        assert_eq!(crate::post_office::counts().0, 6);
        // 주인 글은 주인 칸 — 바깥에도 authors 를 적은 물음에는 준다(11-23 · 남의 것과 같은 규칙).
        let mine = crate::shopkey::sign_with(&[7u8; 32], KIND_PRIVATE_NOTE, json!([]), "{}", t).unwrap();
        assert_eq!(store(mine.clone()), (true, String::new()));
        assert!(peek(|v| v.iter().any(|x| x["id"] == mine["id"])));
        assert_eq!(ask(json!({ "authors": [me] }), None).await.0, vec![id(&mine)]);
        assert!(ask(json!({ "kinds": [4470] }), None).await.0.is_empty(), "넓은 물음에 주인 비공개 글이 나갔다");
        // 끄면 맡은 글을 지우고 예전처럼 거절한다. 내 글은 남는다.
        crate::post_office::set_on(false);
        assert_eq!(crate::post_office::counts().0, 0);
        assert!(!store(note).0, "끈 뒤에도 맡았다");
        assert!(peek(|v| v.iter().any(|x| x["id"] == mine["id"])), "끄면서 내 글을 지웠다");
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = None;
    }

    /// 11-23 제미나이 E2: 저장은 바뀐 것만 기록 끝에 덧붙이고(바탕을 다시 안 쓴다), 다시 켜면 바탕 + 기록을 되짚어 같은 글이 된다.
    #[test]
    fn saves_append_changes_and_reload_the_same_events() {
        use super::*;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _e = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let home = crate::paths::test_fixture_root().join(format!("relay-append-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        std::env::set_var("PLAYX_RAVEN_HOME", &home);
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = None;
        *SAVED.lock().unwrap() = None;
        let t = json!([["t", "ravencoin"]]);
        let evs: Vec<Value> = (0..5).map(|i| crate::shopkey::sign_with(&[0x51u8; 32], 1, t.clone(), &format!("글 {i}"), now_secs() - i).unwrap()).collect();
        for e in &evs[..3] { assert!(store(e.clone()).0); }
        assert!(save_changes(false));
        assert_eq!(std::fs::read_to_string(log_path()).unwrap().lines().count(), 3, "처음에도 덧붙인다");
        assert!(save_changes(true), "압축 = 바탕");
        let base = std::fs::read(file()).unwrap();
        assert!(!log_path().exists());
        assert!(store(evs[3].clone()).0 && store(evs[4].clone()).0);
        with(|v| v.retain(|x| x["id"] != evs[0]["id"]));
        assert!(save_changes(false));
        assert_eq!(std::fs::read(file()).unwrap(), base, "바탕을 다시 썼다");
        assert_eq!(std::fs::read_to_string(log_path()).unwrap().lines().count(), 3, "더함 2 + 뺌 1");
        let before: Vec<Value> = peek(|v| v.clone());
        *STORE.lock().unwrap() = None;
        let after: Vec<Value> = peek(|v| v.clone());
        assert_eq!(after, before, "다시 켜면 같은 글이어야 한다");
        // 압축하면 기록이 없어지고 바탕에 다 들어간다.
        assert!(save_changes(true));
        assert!(!log_path().exists());
        *STORE.lock().unwrap() = None;
        assert_eq!(peek(|v| v.clone()), before);
        *STORE.lock().unwrap() = None;
        *SAVED.lock().unwrap() = None;
        std::env::remove_var("PLAYX_RAVEN_HOME");
    }

    /// 방 이름·설명 수정(kind 41)도 레이븐 이야기다 — 우리 릴레이가 안 남기면 이 컴퓨터는
    /// 공개 릴레이가 다 막힌 날 고친 이름을 못 본다. 누가 고칠 수 있는지는 talk.rs 가 본다.
    #[test]
    fn room_meta_edits_are_kept_as_talk() {
        assert!(KINDS.contains(&41) && TALK_KINDS.contains(&41));
        let e = json!({ "kind": 41, "content": "{\"name\":\"방\"}", "tags": [["e", "a".repeat(64), "", "root"], ["t", "ravencoin"]] });
        assert_eq!(super::smells_bad(&e), None, "레이븐 표가 붙은 방 수정 글을 버린다");
    }
    /// 11-06: 이름표·팔로우·북마크·지우기 요청도 받는다 — 단 레이븐 이야기를 남긴 사람 것만, 사람마다 하나만.
    #[test]
    fn person_lists_are_kept_only_for_raven_people() {
        use super::*;
        for k in [0, 3, 5, 10003] { assert!(KINDS.contains(&k), "kind {k} 를 받는다"); }
    }

    /// 11-28 「서로 지켜 주기」 지킴이 알림은 받고(가게 공지 잣대로 버리지 않는다), 모양이 틀린 것은 버린다.
    #[test]
    fn 지킴이_알림은_받고_이상한_것은_버린다() {
        let tags = json!([["d", crate::keep_together::KEEPER_D], ["t", crate::keep_together::KEEPER_TAG]]);
        let ok = json!({ "kind": 30078, "pubkey": "a".repeat(64), "tags": tags, "content": crate::keep_together::heartbeat_content(true, None, false) });
        assert!(smells_bad(&ok).is_none());
        let bad = json!({ "kind": 30078, "pubkey": "a".repeat(64), "tags": tags, "content": "아무 글" });
        assert!(smells_bad(&bad).is_some());
        let big = json!({ "kind": 30078, "pubkey": "a".repeat(64), "tags": tags, "content": format!(r#"{{"v":1,"mode":"all","x":"{}"}}"#, "x".repeat(2000)) });
        assert!(smells_bad(&big).is_some(), "크기 상한");
    }

    #[test]
    fn node_keeper_badge_only_from_check_server() {
        let pk = crate::node_keeper::NODE_KEEPER_PUB;
        let a = format!("30009:{pk}:rv-node-keeper");
        assert!(node_keeper_badge(&json!({ "kind": 30009, "pubkey": pk, "tags": [["d", "rv-node-keeper"]], "content": "" })));
        assert!(node_keeper_badge(&json!({ "kind": 8, "pubkey": pk, "tags": [["a", a], ["p", "b".repeat(64)]], "content": "" })));
        assert!(smells_bad(&json!({ "kind": 30009, "pubkey": pk, "tags": [["d", "rv-node-keeper"]], "content": "" })).is_none());
        // 다른 열쇠 · 다른 배지 · 다른 종류는 안 된다
        assert!(!node_keeper_badge(&json!({ "kind": 30009, "pubkey": "c".repeat(64), "tags": [["d", "rv-node-keeper"]], "content": "" })));
        assert!(!node_keeper_badge(&json!({ "kind": 30009, "pubkey": pk, "tags": [["d", "other"]], "content": "" })));
        assert!(!node_keeper_badge(&json!({ "kind": 1, "pubkey": pk, "tags": [["d", "rv-node-keeper"]], "content": "" })));
        // 릴레이 지킴이(docs/KEEPER-THANKS.md §1)도 같은 열쇠 것만 받는다.
        let ra = format!("30009:{pk}:rv-relay-keeper");
        assert!(node_keeper_badge(&json!({ "kind": 30009, "pubkey": pk, "tags": [["d", "rv-relay-keeper"]], "content": "" })));
        assert!(node_keeper_badge(&json!({ "kind": 8, "pubkey": pk, "tags": [["a", ra], ["p", "b".repeat(64)]], "content": "" })));
        assert!(smells_bad(&json!({ "kind": 8, "pubkey": pk, "tags": [["a", format!("30009:{pk}:rv-relay-keeper")]], "content": "" })).is_none());
        assert!(!node_keeper_badge(&json!({ "kind": 30009, "pubkey": "c".repeat(64), "tags": [["d", "rv-relay-keeper"]], "content": "" })));
        assert!(!node_keeper_badge(&json!({ "kind": 8, "pubkey": pk, "tags": [["a", "30009:x:rv-relay-keeper"]], "content": "" })));
        // kind 8 에 d 만 · kind 30009 에 a 만 달린 것은 안 된다.
        assert!(!node_keeper_badge(&json!({ "kind": 8, "pubkey": pk, "tags": [["d", "rv-relay-keeper"]], "content": "" })));
        assert!(!node_keeper_badge(&json!({ "kind": 30009, "pubkey": pk, "tags": [["a", format!("30009:{pk}:rv-relay-keeper")]], "content": "" })));
        assert!(replaceable(0) && replaceable(3) && replaceable(10003) && !replaceable(1) && !replaceable(30402));
        let stranger = "9".repeat(64);
        // 처음 보는 사람의 팔로우·북마크는 저장하지 않는다(남의 SNS 창고가 되지 않게).
        assert!(person_smells_bad(&json!({ "kind": 3, "pubkey": stranger, "tags": [["p", "a".repeat(64)]], "content": "" })).is_some());
        assert!(person_smells_bad(&json!({ "kind": 10003, "pubkey": stranger, "tags": [], "content": "x" })).is_some());
        // 이름표는 ravencoin 표가 있으면 처음 보는 사람이어도 받는다(폰·데스크탑이 단다).
        assert!(person_smells_bad(&json!({ "kind": 0, "pubkey": stranger, "tags": [["t", "ravencoin"]], "content": "{}" })).is_none());
        assert!(person_smells_bad(&json!({ "kind": 0, "pubkey": stranger, "tags": [], "content": "{}" })).is_some());
        // 지우기 요청은 대화 잣대 — ravencoin 표가 있어야 한다.
        assert!(smells_bad(&json!({ "kind": 5, "pubkey": stranger, "tags": [["e", "a".repeat(64)], ["t", "ravencoin"]], "content": "" })).is_none());
        assert!(smells_bad(&json!({ "kind": 5, "pubkey": stranger, "tags": [["e", "a".repeat(64)]], "content": "" })).is_some());
    }
    /// 릴레이 나누기 §6: 10002 는 레이븐·릴레이 나누기 표가 있을 때만, 사람마다 가장 새 것 하나만 남는다.
    #[test]
    fn relay_lists_are_kept_with_raven_tags_and_replaced() {
        use super::*;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = Some(vec![]);
        assert!(KINDS.contains(&10002) && PERSON_KINDS.contains(&10002) && replaceable(10002));
        let sk = [0x31u8; 32];
        let at = now_secs();
        let first = crate::relay_share::build_list(&sk, Some("wss://a.trycloudflare.com/api/relay"), at - 100).unwrap();
        assert_eq!(store(first.clone()), (true, String::new()), "레이븐볼트 릴레이 목록을 버린다");
        let second = crate::relay_share::build_list(&sk, Some("wss://b.trycloudflare.com/api/relay"), at).unwrap();
        assert_eq!(store(second.clone()), (true, String::new()));
        let kept = peek(|v| v.iter().filter(|x| x["kind"] == 10002).cloned().collect::<Vec<_>>());
        assert_eq!(kept.len(), 1, "사람마다 하나만 남아야 한다");
        assert_eq!(kept[0]["id"], second["id"]);
        // 옛 목록이 뒤늦게 와도 새 것을 덮지 않는다.
        assert!(store(first).0);
        assert_eq!(peek(|v| v.iter().filter(|x| x["kind"] == 10002).count()), 1);
        assert_eq!(peek(|v| v.iter().find(|x| x["kind"] == 10002).unwrap()["id"].clone()), second["id"]);
        // 표 없는 남의 10002 는 저장하지 않는다(남의 SNS 창고가 되지 않게).
        let plain = crate::shopkey::sign_with(&[0x32u8; 32], 10002, json!([["r", "wss://relay.example.com"]]), "", at).unwrap();
        assert!(!store(plain).0);
        // 릴레이 나누기 표만 있어도 받는다.
        let only_share = crate::shopkey::sign_with(&[0x33u8; 32], 10002, json!([["r", "wss://relay.example.com"], ["t", "ravenvault-relay"]]), "", at).unwrap();
        assert!(store(only_share).0);
        *STORE.lock().unwrap() = None;
    }
    /// 12-22 쪽지 받는 곳(10050)을 우리 우체국이 거절해서, 폰이 올려도 보내는 사람이 못 찾았다.
    #[test]
    fn inbox_lists_naming_our_office_are_kept_once_per_person() {
        use super::*;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = Some(vec![]);
        let at = now_secs();
        let list = |key: u8, urls: &[&str], at: i64| {
            let tags: Vec<Value> = urls.iter().map(|u| json!(["relay", u])).collect();
            crate::shopkey::sign_with(&[key; 32], 10050, json!(tags), "", at).unwrap()
        };
        let office = crate::relay_share::DEFAULT_RELAYS[0];
        assert_eq!(store(list(0x41, &[office, "wss://nos.lol"], at - 10)), (true, String::new()));
        let second = list(0x41, &["wss://nos.lol", office], at);
        assert!(store(second.clone()).0);
        let kept = peek(|v| v.iter().filter(|x| x["kind"] == 10050).cloned().collect::<Vec<_>>());
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0]["id"], second["id"]);
        assert!(!store(list(0x42, &["wss://nos.lol"], at)).0, "우리와 상관없는 사람 목록은 안 맡는다");
        *STORE.lock().unwrap() = None;
    }
    /// 🔴 0.9.17 장터 물건(30402 + rv-swap)을 우리 릴레이가 버리고 있었다(regtest 실측 11-07) —
    /// 본문이 JSON 이 아니고 d 가 자산 이름이 아니라서. 모양이 맞는 물건만 받고, 가게 공지 규칙은 그대로.
    #[test]
    fn swap_listings_are_kept_but_only_well_formed() {
        use super::*;
        let tx = "ab".repeat(32);
        let good = json!({ "kind": 30402, "content": "설명 글", "tags": [
            ["d", format!("rvswap:{tx}:1")], ["title", "물건"], ["summary", "설명"], ["published_at", "1"],
            ["price", "2.50000000", "RVN"], ["t", "playx"], ["t", "ravencoin"], ["t", "rv-swap"], ["t", "game"],
            ["status", "active"], ["asset", "RVTESTGAME", "1"], ["outpoint", tx, "1"], ["pay", "mPayAddr111"],
            ["swap", "0200aa", "v1"],
        ]});
        assert_eq!(smells_bad(&good), None, "모양이 맞는 맞교환 물건을 버린다");
        let mut bad = good.clone();
        bad["tags"][0] = json!(["d", format!("rvswap:{tx}:0")]);
        assert!(smells_bad(&bad).is_some(), "d 와 동전이 다른 물건을 받는다");
        let mut big = good.clone();
        big["content"] = json!("x".repeat(MAX_EVENT_BYTES));
        assert!(smells_bad(&big).is_some(), "너무 큰 물건 글을 받는다");
        // rv-swap 표가 없는 30402 는 여전히 가게 공지 규칙(본문 JSON·d 자산 이름).
        let mut shop = good.clone();
        shop["tags"].as_array_mut().unwrap().retain(|t| t[1] != "rv-swap");
        assert!(smells_bad(&shop).is_some(), "가게 공지 규칙이 풀렸다");
    }

    /// 🔴 종류만 막고 **내용은 안 막고 있었다**(제미나이 지적). 껍데기가
    /// 맞으면 누구든 사장 컴퓨터에 아무 글이나 남길 수 있었다.
    #[test]
    fn 가게_글이_아닌_것은_안_받는다() {
        use super::*;
        let base = |content: &str, d: &str| {
            json!({
                "kind": 30078, "created_at": 0, "content": content,
                "tags": [["d", d]]
            })
        };
        // 진짜 가게 공지 — 통과해야 한다.
        assert!(smells_bad(&base(r#"{"name":"플레이엑스"}"#, "shop:SHOP.PLAYX")).is_none());
        assert!(smells_bad(&base("", "SHOP.PLAYX")).is_none(), "빈 것도 모양은 맞다");
        // 🔴 그냥 글줄을 담아 보내는 것 — 가장 쉬운 길이라 여기서 막는다.
        assert!(smells_bad(&base("여기에 아무 말이나 적는다", "shop:SHOP.PLAYX")).is_some());
        // 🔴 어느 가게 것인지 안 적힌 것.
        assert!(smells_bad(&base("{}", "")).is_some());
        assert!(smells_bad(&base("{}", "아무거나")).is_some());
        assert!(smells_bad(&base("{}", "ab")).is_some(), "너무 짧은 이름");
        // 🔴 짐 싣기 — 32KB 를 넘기면 안 받는다.
        let big = format!(r#"{{"x":"{}"}}"#, "가".repeat(40_000));
        assert!(smells_bad(&base(&big, "shop:SHOP.PLAYX")).is_some());
    }


    use super::*;

    /// 🔴 서명이 틀린 글을 받아 두면, 아무나 남의 이름으로 「이 가게는 여기서
    /// 주문받습니다」를 올리고 우리가 그것을 손님에게 나른다.
    #[test]
    fn connection_slots_are_capped_and_returned() {
        let before = OPEN_CONNS.load(std::sync::atomic::Ordering::SeqCst);
        let mut held = Vec::new();
        while let Some(s) = ConnSlot::take() {
            held.push(s);
            assert!(held.len() <= MAX_CONNS);
        }
        assert_eq!(OPEN_CONNS.load(std::sync::atomic::Ordering::SeqCst), MAX_CONNS);
        drop(held.pop());
        assert!(ConnSlot::take().is_some(), "끝난 연결의 자리는 돌아온다");
        drop(held);
        assert_eq!(OPEN_CONNS.load(std::sync::atomic::Ordering::SeqCst), before);
    }

    #[test]
    fn a_forged_event_is_refused() {
        let e = json!({
            "id": "0".repeat(64),
            "pubkey": "1".repeat(64),
            "sig": "2".repeat(128),
            "kind": 30078,
            "created_at": 1_800_000_000,
            "tags": [["d", "SHOP.X"]],
            "content": "{}",
        });
        assert!(!verify(&e));
    }

    /// 가게 글이 아닌 것은 안 받는다. 열어 두면 세상의 모든 글이 쏟아진다.
    #[test]

    /// 🔴 대화를 받되 **세상의 모든 글을 저장하지는 않는다.**
    ///    가게 계산대 컴퓨터의 디스크가 차면 그날 장사가 멈춘다.
    ///    「레이븐 이야기만」이 그 선이다.
    #[test]
    fn 레이븐_이야기만_저장한다() {
        let mine = json!({ "kind": 1, "content": "RVN 자산 발행 해봤는데 잘 되네요", "tags": [] });
        assert!(super::talk_smells_bad(&mine).is_none(), "레이븐 이야기를 버렸다");

        let tagged = json!({ "kind": 1, "content": "hello", "tags": [["t", "ravencoin"]] });
        assert!(super::talk_smells_bad(&tagged).is_none(), "표가 붙은 글을 버렸다");

        let addr = json!({
            "kind": 1,
            "content": "보내주세요 RLFnbkjmf1VCVq7D9TZvRp7fv6W97rm2cB 로",
            "tags": []
        });
        assert!(super::talk_smells_bad(&addr).is_none(), "주소가 든 글을 버렸다");

        let other = json!({ "kind": 1, "content": "오늘 점심 뭐 먹지", "tags": [] });
        assert!(
            super::talk_smells_bad(&other).is_some(),
            "상관없는 글까지 저장하고 있다 — 계산대 디스크가 찬다"
        );
    }

    /// 사람이 쓴 글에 가게 공지 잣대(JSON·d 태그)를 대면 **전부 걸린다.**
    /// 두 갈래가 섞이면 대화가 통째로 막힌다.
    #[test]
    fn 대화에는_가게_잣대를_대지_않는다() {
        let talk = json!({ "kind": 42, "content": "안녕하세요", "tags": [] });
        let why = super::smells_bad(&talk);
        assert!(
            why.as_deref() != Some("가게 글의 모양이 아닙니다"),
            "사람 글에 가게 공지 규칙을 대고 있다"
        );
    }

    fn only_shop_kinds_are_taken() {
        let mut e = json!({ "kind": 1 });
        let (ok, why) = store(e.take());
        assert!(!ok);
        assert!(why.contains("가게 글만"), "{why}");
    }

    /// 걸러 내기가 종류·글쓴이·`d` 태그를 다 본다.
    #[test]
    fn the_filter_looks_at_what_it_should() {
        let e = json!({
            "kind": 30078,
            "pubkey": "aa",
            "id": "bb",
            "tags": [["d", "SHOP.PLAYX"]],
        });
        assert!(matches(&e, &json!({ "kinds": [30078] })));
        assert!(!matches(&e, &json!({ "kinds": [30402] })));
        assert!(matches(&e, &json!({ "authors": ["aa"] })));
        assert!(!matches(&e, &json!({ "authors": ["zz"] })));
        assert!(matches(&e, &json!({ "#d": ["SHOP.PLAYX"] })));
        assert!(!matches(&e, &json!({ "#d": ["SHOP.OTHER"] })));
        // 아무 조건도 없으면 다 맞는다.
        assert!(matches(&e, &json!({})));
    }

    /// RV6: 열린 구독은 새 글을 **바로** 받는다(REQ→EOSE 뒤에도). 연결 방 글은 디스크
    /// 저장소에 안 들어가고 메모리에만 있다. CLOSE 한 구독에는 안 간다.
    #[tokio::test]
    async fn live_push_and_pairing_rooms_stay_off_disk() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as M;
        // 저장소(STORE)를 비우는 다른 시험과 겹치지 않게 같은 잠금을 먼저 잡는다(OWNER → ENV 순서).
        let _o = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _g = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let home = crate::paths::test_fixture_root().join(format!("rv6-relay-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        std::env::set_var("PLAYX_RAVEN_HOME", &home);

        let app = axum::Router::new().route(
            "/api/relay",
            axum::routing::get(|ws: axum::extract::ws::WebSocketUpgrade| async { ws.max_message_size(512 * 1024).max_frame_size(512 * 1024).on_upgrade(serve) }),
        );
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        let url = format!("ws://{addr}/api/relay");

        use crate::pairing::proto::*;
        let keys = DeviceKeys::generate().unwrap();
        let pair = Room { key: [5u8; 32], id: "ab".repeat(32) };
        let chat = Room { key: [6u8; 32], id: "cd".repeat(32) };
        crate::pairing::net::test_mark_room(&pair.id);
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
        let pe = seal_text(&pair, &keys, "{\"v\":1}", now, SealOpts::default()).unwrap().to_value();
        let ce = seal_text(&chat, &keys, "hello raven", now, SealOpts::default()).unwrap().to_value();

        let (mut a, _) = tokio_tungstenite::connect_async(url.as_str()).await.unwrap();
        a.send(M::Text(json!(["REQ", "s1", { "kinds": [42], "#e": [pair.id, chat.id] }]).to_string().into())).await.unwrap();
        type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;
        async fn next(a: &mut Ws) -> Option<Value> {
            match tokio::time::timeout(std::time::Duration::from_secs(3), a.next()).await {
                Ok(Some(Ok(M::Text(t)))) => Some(serde_json::from_str::<Value>(&t).unwrap()),
                _ => None,
            }
        }
        assert_eq!(next(&mut a).await.unwrap(), json!(["EOSE", "s1"]));

        let (mut b, _) = tokio_tungstenite::connect_async(url.as_str()).await.unwrap();
        for e in [&pe, &ce] {
            b.send(M::Text(json!(["EVENT", e]).to_string().into())).await.unwrap();
            let ok = next(&mut b).await.unwrap();
            assert_eq!(ok[2], true, "{ok}");
        }
        // A 는 둘 다 바로 받는다.
        let got1 = next(&mut a).await.expect("live push 1");
        let got2 = next(&mut a).await.expect("live push 2");
        let ids: Vec<Value> = vec![got1[2]["id"].clone(), got2[2]["id"].clone()];
        assert!(ids.contains(&pe["id"]) && ids.contains(&ce["id"]), "{ids:?}");

        // 연결 방 글: 디스크 저장소에는 없고 메모리에만. 대화 방 글: 저장소에 있다.
        assert!(!peek(|v| v.iter().any(|x| x["id"] == pe["id"])), "pairing event must not be persisted");
        assert!(peek(|v| v.iter().any(|x| x["id"] == ce["id"])));
        assert!(EPHEMERAL.lock().unwrap().iter().any(|x| x["id"] == pe["id"]));

        // 새로 붙은 C 가 REQ 하면 메모리분도 받는다.
        let (mut c, _) = tokio_tungstenite::connect_async(url.as_str()).await.unwrap();
        c.send(M::Text(json!(["REQ", "s2", { "#e": [pair.id] }]).to_string().into())).await.unwrap();
        assert_eq!(next(&mut c).await.unwrap()[2]["id"], pe["id"]);
        assert_eq!(next(&mut c).await.unwrap(), json!(["EOSE", "s2"]));

        // CLOSE 한 구독에는 더 안 간다.
        a.send(M::Text(json!(["CLOSE", "s1"]).to_string().into())).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        let pe2 = seal_text(&pair, &keys, "{\"v\":2}", now, SealOpts::default()).unwrap().to_value();
        b.send(M::Text(json!(["EVENT", pe2]).to_string().into())).await.unwrap();
        assert_eq!(next(&mut b).await.unwrap()[2], true);
        assert_eq!(next(&mut c).await.unwrap()[2]["id"], pe2["id"], "open sub still gets it");
        assert!(next(&mut a).await.is_none(), "closed sub gets nothing");
        // 서명 틀린 연결 방 글은 거절.
        let mut bad = pe2.clone();
        bad["sig"] = json!("0".repeat(128));
        b.send(M::Text(json!(["EVENT", bad]).to_string().into())).await.unwrap();
        assert_eq!(next(&mut b).await.unwrap()[2], false);
        std::env::remove_var("PLAYX_RAVEN_HOME");
    }

    /// 11-08 쪽지 보관: 겉봉(1059)은 p 가 주인일 때만 받는다 — 이틀 앞당긴 시각·오래된 겉봉도. 남에게 가는 겉봉·주인 없음은 거절.
    #[test]
    fn relay_accepts_gift_wraps_only_for_owner() {
        use super::*;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let me = crate::shopkey::pubkey_of(&[7u8; 32]).unwrap();
        let stranger = crate::shopkey::pubkey_of(&[8u8; 32]).unwrap();
        let once = [11u8; 32];
        *TEST_OWNER.lock().unwrap() = Some(me.clone());
        *STORE.lock().unwrap() = Some(vec![]);
        let fuzzed = now_secs() - 2 * 86_400 + 5;
        let to_me = crate::shopkey::sign_with(&once, 1059, json!([["p", me.clone()]]), "sealed-1", fuzzed).unwrap();
        assert!(store(to_me.clone()).0, "주인에게 온 겉봉을 버렸다");
        let old = crate::shopkey::sign_with(&once, 1059, json!([["p", me.clone()]]), "sealed-old", now_secs() - 400 * 86_400).unwrap();
        assert!(store(old).0, "주인에게 온 옛 겉봉을 버렸다(보관)");
        let to_other = crate::shopkey::sign_with(&once, 1059, json!([["p", stranger.clone()]]), "sealed-2", now_secs()).unwrap();
        assert!(!store(to_other).0, "남에게 가는 겉봉을 저장했다");
        let no_p = crate::shopkey::sign_with(&once, 1059, json!([]), "sealed-3", now_secs()).unwrap();
        assert!(!store(no_p).0, "받는 이 없는 겉봉을 저장했다");
        let big = crate::shopkey::sign_with(&once, 1059, json!([["p", me.clone()]]), &"x".repeat(MAX_EVENT_BYTES), now_secs()).unwrap();
        assert!(!store(big).0, "크기 한도를 넘는 겉봉을 받았다");
        let mut forged = to_me.clone();
        forged["content"] = json!("changed");
        assert!(!store(forged).0, "서명이 안 맞는 겉봉을 받았다");
        assert_eq!(kept_counts(), (0, 2));
        // 주인이 없으면(이야기 이름 아직 없음) 어떤 겉봉도 안 받는다.
        *TEST_OWNER.lock().unwrap() = None;
        assert!(!owner_wrap(&to_me, None));
        *TEST_OWNER.lock().unwrap() = Some(me.clone());
        // 겉봉 한도: 넘치면 가장 오래된 겉봉부터 빠지고, 내 글·남의 글은 건드리지 않는다.
        with(|v| {
            for i in 0..MAX_WRAPS {
                v.push(json!({ "id": format!("w{i}"), "pubkey": "c".repeat(64), "kind": 1059, "created_at": 1_000 + i as i64, "tags": [["p", me.clone()]] }));
            }
        });
        let newest = crate::shopkey::sign_with(&once, 1059, json!([["p", me.clone()]]), "sealed-new", now_secs()).unwrap();
        assert!(store(newest.clone()).0);
        let (n, has_new, has_first) = peek(|v| (
            v.iter().filter(|x| owner_wrap(x, Some(&me))).count(),
            v.iter().any(|x| x.get("id") == newest.get("id")),
            v.iter().any(|x| x.get("id") == Some(&json!("w0"))),
        ));
        assert_eq!(n, MAX_WRAPS, "겉봉 한도가 지켜지지 않았다");
        assert!(has_new && !has_first, "가장 오래된 겉봉부터 빠져야 한다");
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = None;
    }

    /// 11-28 가게 쪽지: 가게 간판 열쇠에게 온 겉봉도 주인 것처럼 남긴다(우체국 칸이 아니다) · 오래된 것도 · 가게 칸 한도는 따로 —
    /// 가게에 쪽지를 쏟아도 내 쪽지는 안 밀린다. 가게 열쇠가 없으면(가게 안 연 컴퓨터) 예전 그대로 거절.
    #[test]
    fn relay_keeps_shop_key_wraps_like_owner_wraps() {
        use super::*;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let me = crate::shopkey::pubkey_of(&[7u8; 32]).unwrap();
        let shop = crate::shopkey::pubkey_of(&[9u8; 32]).unwrap();
        let once = [12u8; 32];
        *TEST_OWNER.lock().unwrap() = Some(me.clone());
        *TEST_SHOP_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = Some(vec![]);
        let to_shop = crate::shopkey::sign_with(&once, 1059, json!([["p", shop.clone()]]), "to-shop", now_secs()).unwrap();
        assert_eq!(crate::post_office::classify(&to_shop, Some(&me)), Some(crate::post_office::Kind::Wrap), "가게 열쇠 없으면 남의 겉봉");
        *TEST_SHOP_OWNER.lock().unwrap() = Some(shop.clone());
        assert!(store(to_shop.clone()).0, "가게에 온 겉봉을 버렸다");
        let old = crate::shopkey::sign_with(&once, 1059, json!([["p", shop.clone()]]), "to-shop-old", now_secs() - 500 * 86_400).unwrap();
        assert!(store(old).0, "가게에 온 옛 겉봉을 버렸다(영원 보관)");
        assert_eq!(shop_wraps(&shop).len(), 2);
        assert!(owner_wraps(&me).is_empty(), "가게 겉봉이 사람 쪽지함에 섞였다");
        let to_me = crate::shopkey::sign_with(&once, 1059, json!([["p", me.clone()]]), "to-me", now_secs() - 100).unwrap();
        assert!(store(to_me.clone()).0);
        // 가게 칸이 넘쳐도 가게 겉봉만 빠지고 내 쪽지는 남는다.
        with(|v| {
            for i in 0..MAX_WRAPS {
                v.push(json!({ "id": format!("s{i}"), "pubkey": "c".repeat(64), "kind": 1059, "created_at": 2_000 + i as i64, "tags": [["p", shop.clone()]] }));
            }
        });
        let newest = crate::shopkey::sign_with(&once, 1059, json!([["p", shop.clone()]]), "to-shop-new", now_secs()).unwrap();
        assert!(store(newest).0);
        assert_eq!(shop_wraps(&shop).len(), MAX_WRAPS);
        assert_eq!(owner_wraps(&me).len(), 1, "가게 칸 한도가 내 쪽지를 밀어냈다");
        // 남의 글 한도(MAX_EVENTS)는 가게 겉봉을 밀어내지 않는다(주인 것).
        let first = crate::shopkey::sign_with(&[13u8; 32], 1, json!([["t", "ravencoin"]]), "hi", now_secs()).unwrap();
        assert!(store(first).0);
        assert_eq!(shop_wraps(&shop).len(), MAX_WRAPS);
        *TEST_SHOP_OWNER.lock().unwrap() = None;
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = None;
    }

    /// 11-08 지킴이가 겉봉을 쪽 넘기며 모은다: 쪽마다 바로 저장하고, 새로 저장한 수만 센다. 남의 겉봉이 섞여 와도 저장하지 않는다.
    #[tokio::test]
    async fn keeper_collects_gift_wraps_page_by_page() {
        use super::*;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let me = crate::shopkey::pubkey_of(&[7u8; 32]).unwrap();
        let other = crate::shopkey::pubkey_of(&[8u8; 32]).unwrap();
        *TEST_OWNER.lock().unwrap() = Some(me.clone());
        *STORE.lock().unwrap() = Some(vec![]);
        let base = now_secs() - 10 * 86_400;
        let page_n = crate::nostrpub::INBOX_PAGE;
        // 첫 쪽: 꽉 찬 200장(내 것) · 둘째 쪽: 3장(내 것 2 + 남의 것 1, 남의 것은 거절).
        let first: Vec<Value> = (0..page_n).map(|i| crate::shopkey::sign_with(&[12u8; 32], 1059, json!([["p", me.clone()]]), &format!("s{i}"), base + 1_000 + i as i64).unwrap()).collect();
        let second: Vec<Value> = vec![
            crate::shopkey::sign_with(&[13u8; 32], 1059, json!([["p", me.clone()]]), "a", base + 10).unwrap(),
            crate::shopkey::sign_with(&[13u8; 32], 1059, json!([["p", me.clone()]]), "b", base + 11).unwrap(),
            crate::shopkey::sign_with(&[13u8; 32], 1059, json!([["p", other.clone()]]), "c", base + 12).unwrap(),
        ];
        let calls = std::sync::Mutex::new(Vec::<Option<i64>>::new());
        let (added, done) = read_from(|until| {
            calls.lock().unwrap().push(until);
            let out = if until.is_none() { first.clone() } else { second.clone() };
            async move { Ok((out, true)) }
        }).await.unwrap();
        assert!(done, "끝까지 읽었는데 덜 읽었다고 했다");
        assert_eq!(added, page_n + 2, "새로 저장한 수가 틀렸다");
        assert_eq!(calls.lock().unwrap().clone(), vec![None, Some(base + 1_000)], "until 로 쪽을 넘겨야 한다");
        assert_eq!(kept_counts().1, page_n + 2);
        // 다시 모으면 이미 있는 것은 새로 센 수에 안 들어간다.
        let (again, _) = read_from(|_| { let out = second.clone(); async move { Ok((out, true)) } }).await.unwrap();
        assert_eq!(again, 0);
        // EOSE 없이 끊기면 「덜 읽음」.
        let (_, partial) = read_from(|_| async { Ok((vec![], false)) }).await.unwrap();
        assert!(!partial);
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = None;
    }

    /// 11-08 진행 표시: 처음·사흘 넘게 못 모은 뒤면 「지난 글 모으는 중」, 아니면 아니다. 수는 보관된 것만 센다.
    #[test]
    fn backfill_progress_counts() {
        use super::*;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let now = 2_000_000_000;
        assert!(is_backfill(None, None, now), "처음은 지난 글 모으기");
        assert!(is_backfill(Some(now - 60), None, now), "쪽지를 아직 한 번도 안 모았다(0.9.25 에서 올라온 컴퓨터)");
        assert!(is_backfill(Some(now - 4 * 86_400), Some(now - 60), now), "나흘 꺼져 있었다");
        assert!(!is_backfill(Some(now - 900), Some(now - 900), now), "15분마다 도는 평소 모으기");
        let me_sk = [7u8; 32];
        let me = crate::shopkey::pubkey_of(&me_sk).unwrap();
        *TEST_OWNER.lock().unwrap() = Some(me.clone());
        *STORE.lock().unwrap() = Some(vec![]);
        let tags = json!([["t", "ravencoin"]]);
        for i in 0..3 { assert!(store(crate::shopkey::sign_with(&me_sk, 1, tags.clone(), &format!("글 {i}"), now_secs() - i).unwrap()).0); }
        assert!(store(crate::shopkey::sign_with(&me_sk, 3, json!([]), "", now_secs()).unwrap()).0);
        assert!(store(crate::shopkey::sign_with(&[14u8; 32], 1059, json!([["p", me.clone()]]), "x", now_secs()).unwrap()).0);
        assert_eq!(kept_counts(), (3, 1), "글은 kind 1 만, 쪽지는 나에게 온 겉봉만");
        let st = relay_status();
        assert_eq!(st["my_notes"], 3);
        assert_eq!(st["my_dms"], 1);
        assert_eq!(st["my_backfill"], false);
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = None;
    }

    async fn spawn_relay() -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        let app = axum::Router::new().route("/r", axum::routing::get(|ws: axum::extract::ws::WebSocketUpgrade| async move {
            ws.on_upgrade(|s| super::serve_with(s, None, false))
        }));
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        (addr, tokio::spawn(async move { axum::serve(l, app).await.unwrap() }))
    }

    async fn next_v(ws: &mut (impl futures_util::Stream<Item = Result<tokio_tungstenite::tungstenite::Message, tokio_tungstenite::tungstenite::Error>> + Unpin)) -> Value {
        use futures_util::StreamExt;
        loop {
            let m = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next()).await.expect("답이 없다").unwrap().unwrap();
            if let tokio_tungstenite::tungstenite::Message::Text(t) = m { return serde_json::from_str(&t).unwrap(); }
        }
    }

    /// 11-28 NIP-77: 폰이 「내 겉봉 중 빠진 것만」 받는다 — `#p` 를 적으면 누구나(REQ 와 같은 노출).
    #[tokio::test]
    async fn negentropy_by_p_finds_exactly_the_missing_wraps() {
        use futures_util::SinkExt;
        use negentropy::{Id, Negentropy, NegentropyStorageVector};
        use tokio_tungstenite::tungstenite::Message as M;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _p = crate::post_office::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        *TEST_OWNER.lock().unwrap() = None;
        crate::post_wraps::reset();
        crate::post_office::set_on(true);
        let t = now_secs();
        let bob = crate::shopkey::pubkey_of(&[0x52u8; 32]).unwrap();
        let ws_: Vec<Value> = (0..5u8).map(|i| crate::shopkey::sign_with(&[0x60 + i; 32], 1059, json!([["p", bob.clone()]]), &format!("w{i}"), t - i as i64).unwrap()).collect();
        for e in &ws_ { assert_eq!(store(e.clone()).1, crate::post_office::TOOK); }
        // 다른 사람 겉봉은 맞추기에 안 섞인다.
        let other = crate::shopkey::pubkey_of(&[0x53u8; 32]).unwrap();
        store(crate::shopkey::sign_with(&[0x70; 32], 1059, json!([["p", other]]), "x", t).unwrap());
        // 폰은 0·1 번을 이미 가졌고, 우체국에 없는 것 하나(가짜 id)를 가졌다.
        let idb = |e: &Value| crate::post_wraps::id_of(e["id"].as_str().unwrap()).unwrap();
        let mut st = NegentropyStorageVector::new();
        st.insert(ws_[0]["created_at"].as_u64().unwrap(), Id::from_byte_array(idb(&ws_[0]))).unwrap();
        st.insert(ws_[1]["created_at"].as_u64().unwrap(), Id::from_byte_array(idb(&ws_[1]))).unwrap();
        st.insert(t as u64, Id::from_byte_array([9u8; 32])).unwrap();
        st.seal().unwrap();
        let mut neg = Negentropy::owned(st, 0).unwrap();
        let first = neg.initiate().unwrap();
        let (addr, srv) = spawn_relay().await;
        let (mut a, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/r")).await.unwrap();
        a.send(M::Text(json!(["NEG-OPEN", "n1", { "kinds": [1059], "#p": [bob] }, hex::encode(first)]).to_string().into())).await.unwrap();
        let (mut have, mut need) = (vec![], vec![]);
        loop {
            let v = next_v(&mut a).await;
            assert_eq!(v[0], "NEG-MSG", "{v}");
            let msg = hex::decode(v[2].as_str().unwrap()).unwrap();
            match neg.reconcile_with_ids(&msg, &mut have, &mut need).unwrap() {
                Some(next) => a.send(M::Text(json!(["NEG-MSG", "n1", hex::encode(next)]).to_string().into())).await.unwrap(),
                None => break,
            }
        }
        a.send(M::Text(json!(["NEG-CLOSE", "n1"]).to_string().into())).await.unwrap();
        let mut need: Vec<[u8; 32]> = need.iter().map(|i| *i.as_bytes()).collect();
        need.sort();
        let mut want: Vec<[u8; 32]> = ws_[2..].iter().map(idb).collect();
        want.sort();
        assert_eq!(need, want, "빠진 겉봉 셋만");
        assert_eq!(have.len(), 1, "우체국에 없는 것 하나");
        // 겉봉 말고 다른 종류는 안 맞춘다.
        a.send(M::Text(json!(["NEG-OPEN", "n2", { "kinds": [1] }, "61"]).to_string().into())).await.unwrap();
        let v = next_v(&mut a).await;
        assert_eq!(v[0], "NEG-ERR");
        srv.abort();
        crate::post_office::set_on(false);
    }

    /// 창구만 연 컴퓨터에 무엇을 맡기고 물어도 **주인과 남의 답이 똑같다** — 다르면 그 차이로 누구 집인지 안다(01-02 검토 1~3번).
    /// 같은 실험을 주인 이름과 남의 이름으로 한 번씩 하고 답을 통째로 견준다.
    #[tokio::test]
    async fn owner_and_stranger_get_the_same_answers_at_a_post_window() {
        use futures_util::{SinkExt, StreamExt};
        use negentropy::{Negentropy, NegentropyStorageVector};
        use tokio_tungstenite::tungstenite::Message as M;
        type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _p = crate::post_office::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let key = |n: u8| crate::shopkey::pubkey_of(&[n; 32]).unwrap();
        let (me, you) = (key(0x31), key(0x32));
        *TEST_OWNER.lock().unwrap() = Some(me.clone());
        *STORE.lock().unwrap() = Some(vec![]);
        crate::post_wraps::reset();
        crate::post_office::set_on(true);
        TEST_NAMELESS.with(|t| t.set(true));
        let t = now_secs();
        let note = crate::shopkey::sign_with(&[0x31; 32], 1, json!([["t", "ravencoin"]]), "주인이 쓴 글", t).unwrap();
        assert!(store(note.clone()).0);
        // 주인 보관함에만 남아 있는 40일 전 쪽지(전에 모아 둔 것).
        let old_mine = crate::shopkey::sign_with(&[0x33; 32], 1059, json!([["p", me]]), "옛것", t - 40 * 86_400).unwrap();
        assert!(store(old_mine.clone()).0);

        async fn say(a: &mut Ws, v: Value) { a.send(M::Text(v.to_string().into())).await.unwrap(); }
        async fn put(a: &mut Ws, e: &Value) -> Value { say(a, json!(["EVENT", e])).await; let v = next_v(a).await; assert_eq!(v[0], "OK", "{v}"); json!([v[2], v[3]]) }
        async fn ids(a: &mut Ws, f: Value) -> Vec<String> {
            say(a, json!(["REQ", "q", f])).await;
            let mut out = vec![];
            loop { let v = next_v(a).await; if v[0] == "EOSE" { break; } out.push(v[2]["id"].as_str().unwrap().to_string()); }
            say(a, json!(["CLOSE", "q"])).await;
            out.sort(); out
        }
        async fn neg(a: &mut Ws, ps: Value) -> Vec<String> {
            let mut st = NegentropyStorageVector::new(); st.seal().unwrap();
            let mut n = Negentropy::owned(st, 0).unwrap();
            let first = n.initiate().unwrap();
            say(a, json!(["NEG-OPEN", "n", { "kinds": [1059], "#p": ps }, hex::encode(first)])).await;
            let (mut have, mut need) = (vec![], vec![]);
            loop {
                let v = next_v(a).await; assert_eq!(v[0], "NEG-MSG", "{v}");
                match n.reconcile_with_ids(&hex::decode(v[2].as_str().unwrap()).unwrap(), &mut have, &mut need).unwrap() {
                    Some(next) => say(a, json!(["NEG-MSG", "n", hex::encode(next)])).await, None => break,
                }
            }
            say(a, json!(["NEG-CLOSE", "n"])).await;
            let mut out: Vec<String> = need.iter().map(|i| hex::encode(i.as_bytes())).collect(); out.sort(); out
        }
        async fn pushed(a: &mut Ws, id: &Value) -> bool {
            while let Ok(Some(Ok(M::Text(x)))) = tokio::time::timeout(std::time::Duration::from_millis(400), a.next()).await {
                if serde_json::from_str::<Value>(&x).unwrap()[2]["id"] == *id { return true; }
            }
            false
        }

        let (addr, srv) = spawn_relay().await;
        let url = format!("ws://{addr}/r");
        let (mut a, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
        let mut seen: Vec<Vec<Value>> = vec![];
        for (n, who) in [(0u8, &me), (1, &you)] {
            let wrap = |k: u8, tags: Value, at: i64| crate::shopkey::sign_with(&[0x80 + n * 16 + k; 32], 1059, tags, "봉함", at).unwrap();
            let crowd = |last: bool| { let mut v: Vec<String> = (0..64).map(|i| format!("{i:064x}")).collect(); if last { v.push(who.clone()) } else { v[63] = who.clone() } json!(v) };
            let first = wrap(1, json!([["p", who]]), t);
            let mut got = vec![put(&mut a, &first).await, put(&mut a, &first).await];
            got.push(put(&mut a, &wrap(2, json!([["p", who], ["p", key(0x34)]]), t)).await);
            got.push(put(&mut a, &wrap(3, json!([["p", who]]), t - 40 * 86_400)).await);
            got.push(put(&mut a, &wrap(4, json!([["p", who]]), t + 3600)).await);
            got.push(json!(ids(&mut a, json!({ "kinds": [1059] })).await.len()));
            let named = ids(&mut a, json!({ "kinds": [1059], "#p": [who] })).await;
            assert_eq!(named, vec![first["id"].as_str().unwrap().to_string()], "방금 맡긴 한 통만");
            assert_eq!(neg(&mut a, json!([who])).await, named, "맞추기와 물음의 답이 같아야 한다");
            for last in [false, true] { got.push(json!([ids(&mut a, json!({ "kinds": [1059], "#p": crowd(last) })).await.len(), neg(&mut a, crowd(last)).await.len()])); }
            // 열어 둔 구독: 이름 64개 안이면 밀고, 밖이면 안 민다.
            for (k, last) in [(5, false), (6, true)] {
                let (mut b, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
                say(&mut b, json!(["REQ", "s", { "kinds": [1059], "since": t + 1, "#p": crowd(last) }])).await;
                assert_eq!(next_v(&mut b).await[0], "EOSE");
                let e = wrap(k, json!([["p", who]]), t + 60);
                got.push(put(&mut a, &e).await);
                got.push(json!(pushed(&mut b, &e["id"]).await));
            }
            seen.push(got);
        }
        let broad = ids(&mut a, json!({ "kinds": [1] })).await;
        let asked = ids(&mut a, json!({ "kinds": [1], "authors": [me] })).await;
        srv.abort();
        TEST_NAMELESS.with(|t| t.set(false));
        *TEST_OWNER.lock().unwrap() = None;
        *STORE.lock().unwrap() = Some(vec![]);
        crate::post_wraps::reset();
        crate::post_office::set_on(false);
        assert_eq!(seen[0], seen[1], "주인과 남의 답이 다르다");
        assert_eq!(seen[1][5..8], [json!(0), json!([1, 1]), json!([0, 0])]);
        assert_eq!([&seen[1][9], &seen[1][11]], [&json!(true), &json!(false)]);
        let id = note["id"].as_str().unwrap().to_string();
        assert!(!broad.contains(&id) && asked.contains(&id), "주인 글은 이름을 적은 물음에만");
    }

    /// 11-28 핵심끼리: 사람을 안 적은 맞추기·물음은 NIP-42 로 인증한 핵심 우체국만. 다른 사람에게는 AUTH 도전 + 거절.
    #[tokio::test]
    async fn broad_wrap_sync_is_only_for_authenticated_core_peers() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as M;
        let _g = OWNER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _p = crate::post_office::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        *TEST_OWNER.lock().unwrap() = None;
        crate::post_wraps::reset();
        crate::post_office::set_on(true);
        crate::post_office::set_role(crate::post_office::Role::Core, None, None);
        let t = now_secs();
        let carol = crate::shopkey::pubkey_of(&[0x54u8; 32]).unwrap();
        let w = crate::shopkey::sign_with(&[0x71; 32], 1059, json!([["p", carol]]), "c", t).unwrap();
        assert_eq!(store(w.clone()).1, crate::post_office::TOOK);
        let (addr, srv) = spawn_relay().await;
        // 모르는 사람: 넓은 맞추기 → AUTH 도전 + 거절 · 넓은 물음(ids) → 아무것도.
        let (mut x, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/r")).await.unwrap();
        x.send(M::Text(json!(["NEG-OPEN", "b", { "kinds": [1059] }, "61"]).to_string().into())).await.unwrap();
        assert_eq!(next_v(&mut x).await[0], "AUTH");
        let v = next_v(&mut x).await;
        assert!(v[0] == "NEG-ERR" && v[2].as_str().unwrap().starts_with("auth-required"), "{v}");
        x.send(M::Text(json!(["REQ", "q", { "kinds": [1059], "ids": [w["id"]] }]).to_string().into())).await.unwrap();
        assert_eq!(next_v(&mut x).await[0], "EOSE", "인증 없이 남의 겉봉을 ids 로 받아 갔다");
        // 믿지 않는 열쇠로 인증해도 안 된다.
        let mut stranger = crate::post_core::Peer::new(tokio_tungstenite::connect_async(format!("ws://{addr}/r")).await.unwrap().0, "ws://x");
        stranger.auth(&[0x99u8; 32]).await.unwrap();
        // (인증은 맞아도) 상대 목록에 없으면 넓은 물음은 여전히 빈손.
        stranger.ws.send(M::Text(json!(["REQ", "q", { "kinds": [1059], "ids": [w["id"]] }]).to_string().into())).await.unwrap();
        assert_eq!(next_v(&mut stranger.ws).await[0], "EOSE");
        // 믿는 핵심 열쇠: 인증 → ids 로 받아 가고, 넓은 맞추기가 열린다.
        let peer_sk = [0x77u8; 32];
        crate::post_core::TEST_PEERS.with(|c| c.borrow_mut().push(crate::shopkey::pubkey_of(&peer_sk).unwrap()));
        let mut peer = crate::post_core::Peer::new(tokio_tungstenite::connect_async(format!("ws://{addr}/r")).await.unwrap().0, "ws://x");
        peer.auth(&peer_sk).await.unwrap();
        peer.ws.send(M::Text(json!(["REQ", "q", { "kinds": [1059], "ids": [w["id"]] }]).to_string().into())).await.unwrap();
        let v = next_v(&mut peer.ws).await;
        assert_eq!(v[0], "EVENT");
        assert_eq!(v[2]["id"], w["id"]);
        assert_eq!(next_v(&mut peer.ws).await[0], "EOSE");
        // 같은 창고끼리 맞추면 오갈 것이 없다(맞추기 길이 끝까지 도는지).
        assert_eq!(peer.reconcile(t - 3600).await.unwrap(), (0, 0));
        srv.abort();
        crate::post_core::TEST_PEERS.with(|c| c.borrow_mut().clear());
        crate::post_office::set_role(crate::post_office::Role::Helper, None, None);
        crate::post_office::set_on(false);
    }

    #[test]
    fn nip11_has_the_post_office_block() {
        let v = crate::post_core::nip11_json();
        assert_eq!(v["rv_post_office"]["v"], 1);
        assert!(v["rv_post_office"]["role"] == "helper" || v["rv_post_office"]["role"] == "core");
        assert_eq!(v["rv_post_office"]["nip77"], true);
        assert!(v["supported_nips"].as_array().unwrap().iter().any(|n| n == 77));
        let mut h = axum::http::HeaderMap::new();
        h.insert("accept", "application/nostr+json".parse().unwrap());
        assert!(crate::server::wants_nip11(&h));
        h.insert("upgrade", "websocket".parse().unwrap());
        assert!(!crate::server::wants_nip11(&h), "웹소켓 올라타기는 릴레이로");
        let h = crate::post_core::health_json();
        for k in ["ok", "version", "uptime_secs", "connections", "events_stored", "held", "held_bytes", "disk_free", "role"] {
            assert!(h.get(k).is_some(), "건강 상태에 {k} 가 없다");
        }
        let text = h.to_string();
        assert!(!text.contains("pubkey") && !text.contains("wss://"), "건강 상태에 사람·주소 정보: {text}");
    }

    /// 부하 시험용 릴레이 서버(기본은 건너뜀). scripts/relay-loadtest.mjs 가 여기에 붙는다.
    /// 환경: RV_BENCH_PORT(18790) · RV_BENCH_SECS(120) · RV_BENCH_ROLE(core|helper) · RV_BENCH_SK(hex, 핵심끼리 인증 열쇠)
    ///       RV_BENCH_TRUST(믿는 상대 공개키, 쉼표) · RV_BENCH_PEERS(맞출 상대 ws://127.0.0.1:…/r, 쉼표).
    /// 예: `RV_BENCH_PORT=18790 cargo test --release --lib relay_bench_server -- --ignored --nocapture`
    #[tokio::test(flavor = "multi_thread", worker_threads = 8)]
    #[ignore]
    async fn relay_bench_server() {
        let env = |k: &str, d: &str| std::env::var(k).unwrap_or_else(|_| d.to_string());
        let port: u16 = env("RV_BENCH_PORT", "18790").parse().unwrap();
        let secs: u64 = env("RV_BENCH_SECS", "120").parse().unwrap();
        let role = crate::post_office::Role::parse(&env("RV_BENCH_ROLE", "core"));
        let _ = crate::post_office::BENCH.set(crate::post_office::Setting { on: true, notice: false, role, region: "bench".into(), peers: vec![] });
        if let Ok(h) = std::env::var("RV_BENCH_SK") {
            let mut k = [0u8; 32];
            hex::decode_to_slice(h, &mut k).unwrap();
            let _ = crate::post_core::BENCH_SK.set(k);
        }
        for pk in env("RV_BENCH_TRUST", "").split(',').filter(|x| x.len() == 64) {
            crate::post_core::BENCH_TRUST.lock().unwrap().push(pk.to_string());
        }
        crate::post_wraps::reset();
        crate::post_core::raise_nofile();
        let app = axum::Router::new()
            .route("/r", axum::routing::get(|ws: axum::extract::ws::WebSocketUpgrade| async move {
                ws.max_message_size(512 * 1024).max_frame_size(512 * 1024)
                    .read_buffer_size(super::WS_BUFFER).write_buffer_size(super::WS_BUFFER).max_write_buffer_size(super::WS_MAX_BACKLOG)
                    .on_upgrade(|s| super::serve_with(s, None, false))
            }))
            .route("/relay/health", axum::routing::get(|| async { axum::Json(crate::post_core::health_json()) }))
            // 11-28 앱 맞물림 시험(scripts/neg-interop.mts)이 NIP-11 rv_post_office 를 앱 해석기로 읽어 본다.
            .route("/nip11", axum::routing::get(|| async { axum::Json(crate::post_core::nip11_json()) }));
        let l = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
        eprintln!("[bench] relay ws://127.0.0.1:{port}/r role={} secs={secs}", role.as_str());
        let srv = tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        for u in env("RV_BENCH_PEERS", "").split(',').filter(|x| x.starts_with("ws://127.0.0.1:")) {
            crate::post_core::bench_peer(u.to_string());
        }
        tokio::time::sleep(std::time::Duration::from_secs(secs)).await;
        eprintln!("[bench] done held={:?} sync={}", crate::post_wraps::counts(), crate::post_core::sync_state());
        srv.abort();
        crate::post_wraps::reset();
    }
}
