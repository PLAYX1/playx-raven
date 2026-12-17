//! 「자고 있어도 팔기」 Nostr 문 — 판매자 집 컴퓨터가 **나가기만** 해서 인터넷 손님과 주고받는다. (12-06)
//!
//! 왜: 집 컴퓨터는 공유기 뒤(NAT)라 인터넷 손님의 HTTP 가 닿지 않는다. 포트도 열지 않는다. HTTP 문(/lock/request · /lock/grant)은
//! 같은 집 안(LAN)용으로 남기고, 기본 길은 릴레이다.
//!
//! 형식 정본 = 지갑 저장소 `core/creator/auto-deliver-nostr.ts` + 이 파일. 글자 하나까지 같아야 한다 — 시험이 그쪽 벡터 파일로 대조한다.
//!  ① 손님 → 나: NIP-17 겉봉(kind 1059, `p` = 내 창구 열쇠). 안 글 = `{"rvad1":"req","q":"RVLQ1.…"}`. 보낸 열쇠 = 손님의 주문 일회용 열쇠.
//!     → 받은 칸(auto_deliver::inbox_add)에 넣는다. 판정·열쇠 만들기는 화면 엔진(src/auto-deliver.ts)이 하던 그대로.
//!  ② 나 → 손님: 상태 글 kind 31408(덮어쓰기), tags `[["d",D],["expiration",at+30일]]`,
//!     D = sha256("rv-auto-deliver-grant:1\n" + txid + "\n" + lockPub), 내용 = NIP-44(내 창구 열쇠 ↔ 손님 일회용 열쇠)
//!     `{"v":1,"s":"waiting"|"delivered"|"refused","txid","lockPub","at",(conf,need | grant | code)}` (키 순서 고정).
//!     여러 릴레이에 올리고(nostrpub) 다시 올린다: 기다림은 2분마다·확인 수가 바뀌면 곧바로, 전달됨·못 줌은 6시간마다 30일 동안
//!     → 내 컴퓨터가 나중에 꺼져도 손님이 받아 간다.
//!
//! 🔴 열쇠 = 오락실 쪽지·판매자 상태판(31407)과 같은 창구 열쇠(arcade_listing::nostr_key — shopkey.json 에서 뽑음, 지갑 잠김과 무관).
//!    손님은 판매자 상태판·쪽지·곡 링크의 그 공개키로 보낸다. 열쇠 글(grant) 자체가 손님 열람 공개키로 싸여 있어 릴레이가 봐도 곡은 못 연다.
//! 🔴 돈은 보내지 않는다. 지갑 열쇠를 쓰지 않는다. 잠금 화면이어도 받기·알리기만 한다(열쇠 글을 새로 만드는 것은 화면 엔진 — 잠기면 멈춘다).
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};

pub const DELIVER_STATUS_KIND: i64 = 31408;
const MARK: &str = "rvad1";
pub const KEEP_SEC: i64 = 30 * 86_400;
pub const REPUBLISH_SEC: i64 = 6 * 3600;
pub const WAITING_REPUBLISH_SEC: i64 = 120;
const WRAP_SKEW_SEC: i64 = 2 * 86_400;
const FIRST_LOOKBACK_SEC: i64 = 7 * 86_400;
const DOOR: &str = "auto-deliver-door.json";
const QUEUE: &str = "auto-deliver-queue.json";
const SEEN_MAX: usize = 4000;
const BUYERS_PER_ORDER: usize = 4;

static BUSY: AtomicBool = AtomicBool::new(false);

fn now() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0) }
fn path(name: &str) -> std::path::PathBuf { crate::paths::app_file(name) }
fn hex64(s: &str) -> bool { s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }

pub fn deliver_d(txid: &str, lock_pub: &str) -> String {
    hex::encode(Sha256::digest(format!("rv-auto-deliver-grant:1\n{txid}\n{lock_pub}").as_bytes()))
}

/// 상태 내용 JSON(키 순서 고정 — core deliverStatusJson 과 같은 바이트).
pub fn status_json(s: &str, txid: &str, lock_pub: &str, at: i64, extra: &Value) -> Option<String> {
    let q = |v: &str| serde_json::to_string(v).unwrap_or_default();
    let head = format!("{{\"v\":1,\"s\":{},\"txid\":{},\"lockPub\":{},\"at\":{at}", q(s), q(txid), q(lock_pub));
    match s {
        "waiting" => Some(format!("{head},\"conf\":{},\"need\":{}}}", extra["conf"].as_i64()?.max(0), extra["need"].as_i64()?.max(0))),
        "delivered" => Some(format!("{head},\"grant\":{}}}", q(extra["grant"].as_str().filter(|g| g.starts_with("RVLG1."))?))),
        "refused" => Some(format!("{head},\"code\":{}}}", q(extra["code"].as_str().filter(|c| !c.is_empty() && c.len() <= 40 && c.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))?))),
        _ => None,
    }
}

/// 상태 글 하나(서명까지). nonce 는 시험만 고정한다.
pub fn seal_status(sk: &[u8; 32], buyer: &str, d: &str, json_text: &str, at: i64, nonce: [u8; 32]) -> Result<Value, String> {
    let ck = crate::wallet_link::conv_key(sk, buyer).ok_or("손님 열쇠가 올바르지 않습니다.")?;
    let content = crate::wallet_link::nip44_encrypt(json_text, &ck, nonce).ok_or("봉인하지 못했습니다.")?;
    crate::shopkey::sign_with(sk, DELIVER_STATUS_KIND, json!([["d", d], ["expiration", (at + KEEP_SEC).to_string()]]), &content, at)
}

/// 요청 겉봉 → (손님 일회용 열쇠, 요청 글). 남의 것·모양 틀림은 None.
pub fn open_request(sk: &[u8; 32], gift: &Value) -> Option<(String, String)> {
    let (from, text) = crate::wallet_link::unwrap(sk, gift)?;
    let v: Value = serde_json::from_str(&text).ok()?;
    if v.get(MARK)?.as_str()? != "req" { return None; }
    let q = v.get("q")?.as_str()?.to_string();
    if !crate::auto_deliver::request_shape_ok(&q) { return None; }
    Some((from, q))
}

/// 12-06 「내 컴퓨터 여러 대가 함께 자동 전달」: 같은 창구 열쇠를 쓰는 다른 내 컴퓨터가 이 주문을 이미 「전달됨」으로 올렸는가.
/// 상태 글은 (창구 공개키, d) 로 덮어쓰는 글이라, 늦은 컴퓨터가 「기다리는 중」을 올리면 전달됨을 덮는다 — 그래서 먼저 본다.
/// 내 글이면 손님 열쇠와의 대화 열쇠로 내가 다시 열 수 있다. 전달됨이면 그 열쇠 글.
pub fn peer_delivered(sk: &[u8; 32], buyer: &str, d: &str, events: &[Value]) -> Option<String> {
    let me = crate::wallet_link::pubkey_of(sk).ok()?;
    let ck = crate::wallet_link::conv_key(sk, buyer)?;
    for e in events {
        if e["kind"].as_i64() != Some(DELIVER_STATUS_KIND) || e["pubkey"].as_str() != Some(me.as_str()) { continue; }
        let tags = e["tags"].as_array().cloned().unwrap_or_default();
        if !tags.iter().any(|t| t[0].as_str() == Some("d") && t[1].as_str() == Some(d)) { continue; }
        let Some(plain) = e["content"].as_str().and_then(|c| crate::wallet_link::nip44_decrypt(c, &ck)) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&plain) else { continue };
        if v["s"].as_str() == Some("delivered") { if let Some(g) = v["grant"].as_str() { return Some(g.to_string()); } }
    }
    None
}

/* ── 문 기록(auto-deliver-door.json) ─────────────────────────────────── */

#[derive(Default, Clone, Debug, PartialEq)]
pub struct Door {
    pub cursor: i64,
    pub seen: Vec<String>,
    /// "txid|lockPub" → 손님 일회용 열쇠들
    pub replies: BTreeMap<String, Vec<String>>,
    /// "d|buyer" → (상태, 확인 수, 마지막으로 올린 시각)
    pub pushed: BTreeMap<String, (String, i64, i64)>,
    /// "txid|lockPub" → 손님이 마지막으로 요청한 시각(초). 늦게 다시 켠 손님에게 이미 만든 열쇠 글을 다시 올린다.
    pub asked: BTreeMap<String, i64>,
}
impl Door {
    fn from_value(v: &Value) -> Door {
        let mut d = Door { cursor: v["cursor"].as_i64().unwrap_or(0), ..Door::default() };
        d.seen = v["seen"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().filter(|s| hex64(s)).map(String::from)).collect()).unwrap_or_default();
        if let Some(m) = v["replies"].as_object() {
            for (k, list) in m {
                let l: Vec<String> = list.as_array().map(|a| a.iter().filter_map(|x| x.as_str().filter(|s| hex64(s)).map(String::from)).take(BUYERS_PER_ORDER).collect()).unwrap_or_default();
                if !l.is_empty() { d.replies.insert(k.clone(), l); }
            }
        }
        if let Some(m) = v["pushed"].as_object() {
            for (k, p) in m {
                if let (Some(s), Some(c), Some(at)) = (p["s"].as_str(), p["conf"].as_i64(), p["at"].as_i64()) { d.pushed.insert(k.clone(), (s.into(), c, at)); }
            }
        }
        d.asked = v["asked"].as_object().map(|m| m.iter().filter_map(|(k, t)| Some((k.clone(), t.as_i64()?))).collect()).unwrap_or_default();
        d
    }
    fn to_value(&self) -> Value {
        let pushed: serde_json::Map<String, Value> = self.pushed.iter().map(|(k, (s, c, at))| (k.clone(), json!({ "s": s, "conf": c, "at": at }))).collect();
        json!({ "cursor": self.cursor, "seen": self.seen, "replies": self.replies, "pushed": pushed, "asked": self.asked })
    }
    pub fn add_reply(&mut self, txid: &str, lock_pub: &str, buyer: &str) {
        let l = self.replies.entry(format!("{txid}|{lock_pub}")).or_default();
        if !l.iter().any(|b| b == buyer) {
            if l.len() >= BUYERS_PER_ORDER { l.remove(0); }
            l.push(buyer.to_string());
        }
    }
    fn mark_seen(&mut self, id: &str) {
        if !self.seen.iter().any(|s| s == id) { self.seen.push(id.to_string()); }
        if self.seen.len() > SEEN_MAX { let cut = self.seen.len() - SEEN_MAX; self.seen.drain(..cut); }
    }
}
fn load() -> Door { load_at(DOOR) }
fn save(d: &Door) -> Result<(), String> { save_at(DOOR, d) }
/// 12-06 「보관 + 자동 전달」로 건네받은 다른 내 컴퓨터의 창구 — 창구마다 따로 기록(auto-deliver-door.<공개키 앞 16>.json).
fn door_file(pubkey: &str) -> String { format!("auto-deliver-door.{}.json", &pubkey[..16.min(pubkey.len())]) }
fn load_at(name: &str) -> Door { std::fs::read(path(name)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).map(|v| Door::from_value(&v)).unwrap_or_default() }
fn save_at(name: &str, d: &Door) -> Result<(), String> {
    let p = path(name);
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(&d.to_value()).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

/// 요청 글 안의 (txid, lockPub). 서명은 보지 않는다(판정은 엔진이 한다).
pub fn request_ref(text: &str) -> Option<(String, String)> {
    let v = crate::auto_deliver::request_inner(text)?;
    let (t, l) = (v["txid"].as_str()?, v["lockPub"].as_str()?);
    (hex64(t) && hex64(l)).then(|| (t.to_string(), l.to_string()))
}

/// 무엇을 올릴지(순수). (pushed 열쇠, 손님, d, 상태 이름, 확인 수, 상태 JSON, 시각)
pub type Planned = (String, String, String, String, i64, String, i64);
pub fn plan_push(queue: &Value, door: &Door, now: i64) -> Vec<Planned> {
    let mut out = Vec::new();
    let Some(orders) = queue["orders"].as_array() else { return out };
    for o in orders {
        let (Some(txid), Some(lp)) = (o["txid"].as_str(), o["lockPub"].as_str()) else { continue };
        let Some(buyers) = door.replies.get(&format!("{txid}|{lp}")) else { continue };
        let s = o["state"].as_str().unwrap_or("waiting");
        let conf = o["conf"].as_i64().unwrap_or(0);
        // 오래 끝난 주문은 더 올리지 않는다(릴레이 만료와 같은 30일). 손님이 그 뒤에 다시 요청하면 그때부터 다시 30일.
        let done_ms = o["deliveredAt"].as_i64().or_else(|| o["received"].as_i64()).unwrap_or(0);
        let last = (done_ms / 1000).max(door.asked.get(&format!("{txid}|{lp}")).copied().unwrap_or(0));
        if s != "waiting" && now - last > KEEP_SEC { continue; }
        let extra = match s {
            "waiting" => json!({ "conf": conf, "need": o["need"].as_i64().unwrap_or(0) }),
            "delivered" => json!({ "grant": o["grant"] }),
            "refused" => json!({ "code": o["code"].as_str().unwrap_or("refused") }),
            _ => continue,
        };
        let d = deliver_d(txid, lp);
        for b in buyers {
            let key = format!("{d}|{b}");
            let prev = door.pushed.get(&key);
            let due = match prev {
                None => true,
                Some((ps, pc, pat)) => ps != s || (s == "waiting" && (*pc != conf || now - pat >= WAITING_REPUBLISH_SEC)) || (s != "waiting" && now - pat >= REPUBLISH_SEC)
                    // 거절된 주문을 다시 판정해 또 거절했다(againAt = core 가 다시 보기 시작한 때) — 사는 쪽은 지난 거절을 건너뛰고 기다리므로 새 시각으로 다시 올린다.
                    || (s == "refused" && o["againAt"].as_i64().is_some_and(|t| t / 1000 >= *pat)),
            };
            if !due { continue; }
            // 덮어쓰기 글은 더 새 시각이어야 바뀐다 — 손님도 「새 소식」을 시각으로 안다.
            let at = prev.map(|p| p.2 + 1).unwrap_or(0).max(now);
            let Some(j) = status_json(s, txid, lp, at, &extra) else { continue };
            out.push((key, b.clone(), d.clone(), s.to_string(), conf, j, at));
        }
    }
    out
}

/* ── 한 바퀴: 받기 → 올리기 ──────────────────────────────────────────── */

/// 켜져 있을 때 1분마다(그리고 대기열이 바뀔 때) 부른다. 돌려주는 값 = { pulled, pushed }.
pub async fn tick() -> Result<Value, String> {
    // 12-14 3차: 받기는 자동 보내기와 따로(auto_deliver::receiving_on — 켜짐 또는 이 컴퓨터에서 올린 곡이 있을 때).
    if !crate::auto_deliver::receiving_on() { return Ok(json!({ "pulled": 0, "pushed": 0, "off": true })); }
    if BUSY.swap(true, Ordering::SeqCst) { return Ok(json!({ "busy": true })); }
    let r = run().await;
    BUSY.store(false, Ordering::SeqCst);
    r
}
async fn run() -> Result<Value, String> {
    // 이 컴퓨터에 가게 열쇠가 없어도(보관 컴퓨터만 하는 내 다른 컴퓨터) 건네받은 창구는 돈다.
    let mut out = match crate::arcade_listing::nostr_key() { Ok(sk) => run_door(&sk, DOOR).await?, Err(_) => json!({ "pulled": 0, "pushed": 0 }) };
    // 건네받은 창구(내 다른 컴퓨터의 창구 열쇠 — keepers.rs 가 lock-keys/door.<공개키> 에 둔 것)도 같은 대기열로 받고 올린다.
    let (mut pulled, mut pushed) = (out["pulled"].as_u64().unwrap_or(0), out["pushed"].as_u64().unwrap_or(0));
    for (pubkey, dsk) in crate::keepers::handed_doors() {
        if let Ok(r) = run_door_as(&dsk, &door_file(&pubkey), true).await { pulled += r["pulled"].as_u64().unwrap_or(0); pushed += r["pushed"].as_u64().unwrap_or(0); }
    }
    out = json!({ "pulled": pulled, "pushed": pushed });
    Ok(out)
}
async fn run_door(sk: &[u8; 32], file: &str) -> Result<Value, String> { run_door_as(sk, file, false).await }
/// handed = 건네받은 창구(내 다른 컴퓨터의 창구). 이 컴퓨터에 없는 곡이라 「못 줌」(not-mine·key-missing·no-lock)이 된 주문은
/// 손님에게 올리지 않는다 — 원래 창구 컴퓨터가 켜지면 그쪽이 낸다(같은 덮어쓰기 글을 잘못된 「못 줌」으로 덮지 않게).
async fn run_door_as(sk: &[u8; 32], file: &str, handed: bool) -> Result<Value, String> {
    let sk = *sk;
    let me = crate::wallet_link::pubkey_of(&sk)?;
    let mut door = load_at(file);
    let t0 = now();
    let since = if door.cursor > 0 { door.cursor - WRAP_SKEW_SEC } else { t0 - FIRST_LOOKBACK_SEC };
    let mut pulled = 0usize;
    if let Ok((gifts, complete)) = crate::nostrpub::nostr_query_inbox(&me, since).await {
        let mut stuck = false;
        for g in &gifts {
            let Some(id) = g["id"].as_str() else { continue };
            if door.seen.iter().any(|s| s == id) { continue; }
            let Some((from, q)) = open_request(&sk, g) else {
                // 12-06 라비+ 듣기 요청(내 창구만 — 건네받은 창구는 원래 컴퓨터가 답한다). 켜져 있을 때만 받은 칸에 넣는다.
                if !handed { let _ = crate::listen_door::take(&sk, g); }
                door.mark_seen(id);
                continue
            };
            match crate::auto_deliver::inbox_add(&q, &format!("nostr:{}", &from[..16])) {
                Ok(_) => {
                    if let Some((t, l)) = request_ref(&q) { door.add_reply(&t, &l, &from); door.asked.insert(format!("{t}|{l}"), t0); }
                    door.mark_seen(id);
                    pulled += 1;
                }
                Err((400, _)) => door.mark_seen(id),
                Err(_) => stuck = true,   // 꺼짐·가득·한도 — 다음 바퀴에 다시
            }
        }
        if complete && !stuck { door.cursor = t0; }
    }
    save_at(file, &door)?;
    let pushed = push_with_as(&sk, &mut door, handed).await;
    save_at(file, &door)?;
    Ok(json!({ "pulled": pulled, "pushed": pushed }))
}
async fn push_with(sk: &[u8; 32], door: &mut Door) -> usize { push_with_as(sk, door, false).await }
async fn push_with_as(sk: &[u8; 32], door: &mut Door, handed: bool) -> usize {
    let Some(queue) = std::fs::read(path(QUEUE)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { return 0 };
    let mut n = 0;
    for (key, buyer, d, s, conf, j, at) in plan_push(&queue, door, now()) {
        if handed && s == "refused" && ["not-mine", "key-missing", "no-lock"].iter().any(|c| j.contains(&format!("\"code\":\"{c}\""))) { continue; }
        // 다른 내 컴퓨터가 이미 전달했으면 「기다리는 중·못 줌」으로 덮지 않는다(정확히 한 번 보이게).
        if s != "delivered" {
            if let Ok(evs) = crate::nostrpub::nostr_query_tag(vec![DELIVER_STATUS_KIND], "d".into(), vec![d.clone()], 10).await {
                if peer_delivered(sk, &buyer, &d, &evs).is_some() { door.pushed.insert(key, ("delivered".into(), conf, at)); continue; }
            }
        }
        let Ok(ev) = seal_status(sk, &buyer, &d, &j, at, crate::wallet_link::random32()) else { continue };
        if crate::nostrpub::nostr_publish(ev).await.is_ok() {
            door.pushed.insert(key, (s, conf, at));
            n += 1;
        }
    }
    n
}
/// 대기열이 막 바뀌었을 때(화면 엔진이 저장한 직후) 기다리지 않고 올리기만 한다(받기는 1분 바퀴).
/// 다른 바퀴가 돌고 있으면 건너뛴다 — 그 바퀴 또는 다음 바퀴(1분)가 올린다.
pub fn kick() {
    if !crate::auto_deliver::receiving_on() || load().replies.is_empty() { return; }
    tauri::async_runtime::spawn(async {
        if BUSY.swap(true, Ordering::SeqCst) { return; }
        if let Ok(sk) = crate::arcade_listing::nostr_key() {
            let mut door = load();
            if push_with(&sk, &mut door).await > 0 {
                // 그사이 받기 바퀴가 바꾼 칸을 지우지 않게 다시 읽어 올린 기록만 합친다.
                let mut now_door = load();
                for (k, v) in door.pushed { now_door.pushed.insert(k, v); }
                let _ = save(&now_door);
            }
        }
        BUSY.store(false, Ordering::SeqCst);
    });
}

/// 손님에게 알려 줄 내 창구 공개키(만들지 않는다 — 가게 열쇠가 이미 있을 때만).
pub fn door_pub() -> Option<String> {
    crate::shopkey::key_on_disk().map(|k| crate::arcade_listing::derive_arcade_key(&k)).and_then(|sk| crate::wallet_link::pubkey_of(&sk).ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    const V: &str = include_str!("../../core/creator/auto-deliver-nostr-vectors.json");
    fn v() -> Value { serde_json::from_str(V).unwrap() }
    fn key(h: &str) -> [u8; 32] { hex::decode(h).unwrap().try_into().unwrap() }

    #[test]
    fn 지갑_저장소_벡터와_같은_바이트() {
        let v = v();
        let (seller, buyer) = (key(v["sellerSecret"].as_str().unwrap()), v["buyerPub"].as_str().unwrap());
        let (txid, lp) = (v["txid"].as_str().unwrap(), v["lockPub"].as_str().unwrap());
        assert_eq!(deliver_d(txid, lp), v["d"].as_str().unwrap());
        assert_eq!(crate::wallet_link::pubkey_of(&seller).unwrap(), v["sellerPub"].as_str().unwrap());
        let nonce = key(v["nonce"].as_str().unwrap());
        let grant: Value = serde_json::from_str::<Value>(v["statuses"][1]["json"].as_str().unwrap()).unwrap();
        let extras = [json!({ "conf": 0, "need": 1 }), json!({ "grant": grant["grant"] }), json!({ "code": "fee-missing" })];
        for (i, s) in ["waiting", "delivered", "refused"].iter().enumerate() {
            let want = &v["statuses"][i];
            let at = want["at"].as_i64().unwrap();
            let j = status_json(s, txid, lp, at, &extras[i]).unwrap();
            assert_eq!(j, want["json"].as_str().unwrap(), "{s} JSON");
            let ev = seal_status(&seller, buyer, &deliver_d(txid, lp), &j, at, nonce).unwrap();
            assert_eq!(ev["content"], want["content"], "{s} 암호문");
            assert!(crate::relay::verify(&ev));
            assert_eq!(ev["kind"], DELIVER_STATUS_KIND);
            assert_eq!(ev["tags"], json!([["d", v["d"]], ["expiration", (at + KEEP_SEC).to_string()]]));
            // 손님만 연다
            let bk = key(v["buyerSecret"].as_str().unwrap());
            let ck = crate::wallet_link::conv_key(&bk, v["sellerPub"].as_str().unwrap()).unwrap();
            assert_eq!(crate::wallet_link::nip44_decrypt(ev["content"].as_str().unwrap(), &ck).unwrap(), j);
            let other = crate::wallet_link::conv_key(&[0x77; 32], v["sellerPub"].as_str().unwrap()).unwrap();
            assert!(crate::wallet_link::nip44_decrypt(ev["content"].as_str().unwrap(), &other).is_none());
        }
        // 지갑 저장소가 만든 요청 겉봉을 연다
        let (from, q) = open_request(&seller, &v["requestWrap"]).expect("요청 겉봉");
        assert_eq!(from, buyer);
        assert_eq!(q, v["requestText"].as_str().unwrap());
        assert_eq!(request_ref(&q), Some((txid.to_string(), lp.to_string())));
        assert!(open_request(&[0x77; 32], &v["requestWrap"]).is_none(), "남은 못 연다");
        // 모양이 틀린 상태는 만들지 않는다
        assert!(status_json("delivered", txid, lp, 1, &json!({ "grant": "x" })).is_none());
        assert!(status_json("refused", txid, lp, 1, &json!({ "code": "Bad Code" })).is_none());
    }

    #[test]
    fn 올릴_것_정하기_한_번_주고_때가_되면_다시() {
        let (t, l, b) = ("ab".repeat(32), "cd".repeat(32), "ef".repeat(32));
        let mut door = Door::default();
        let q = |state: &str, conf: i64| json!({ "orders": [{ "txid": t, "lockPub": l, "state": state, "conf": conf, "need": 1, "grant": "RVLG1.x", "code": "fee-missing", "received": 1_000_000_000_000i64, "deliveredAt": 1_000_000_000_000i64 }] });
        assert!(plan_push(&q("waiting", 0), &door, 1_000_000_000).is_empty(), "답할 손님을 모르면 안 올린다");
        door.add_reply(&t, &l, &b);
        let now = 1_000_000_000;
        let p = plan_push(&q("waiting", 0), &door, now);
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].5, format!("{{\"v\":1,\"s\":\"waiting\",\"txid\":\"{t}\",\"lockPub\":\"{l}\",\"at\":{now},\"conf\":0,\"need\":1}}"));
        door.pushed.insert(p[0].0.clone(), ("waiting".into(), 0, now));
        assert!(plan_push(&q("waiting", 0), &door, now + 60).is_empty(), "2분 안에는 같은 기다림을 다시 안 올림");
        assert_eq!(plan_push(&q("waiting", 1), &door, now + 60).len(), 1, "확인 수가 바뀌면 곧바로");
        assert_eq!(plan_push(&q("waiting", 0), &door, now + 120).len(), 1, "2분마다 살아 있음");
        let d = plan_push(&q("delivered", 1), &door, now);
        assert_eq!((d.len(), d[0].3.as_str(), d[0].6), (1, "delivered", now + 1), "같은 초여도 더 새 시각");
        door.pushed.insert(d[0].0.clone(), ("delivered".into(), 1, now + 1));
        assert!(plan_push(&q("delivered", 1), &door, now + 3600).is_empty());
        assert_eq!(plan_push(&q("delivered", 1), &door, now + 1 + REPUBLISH_SEC).len(), 1, "6시간마다 다시");
        assert!(plan_push(&q("delivered", 1), &door, 1_000_000_000 + KEEP_SEC + 10).is_empty(), "30일 지나면 그만");
        // 산 사람이 40일 뒤에 처음 켜서 다시 요청했다 → 이미 만든 열쇠 글을 다시 올린다(저장했다 읽어도).
        let late = 1_000_000_000 + 40 * 86_400; door.asked.insert(format!("{t}|{l}"), late);
        let mut door = Door::from_value(&door.to_value());
        assert_eq!(plan_push(&q("delivered", 1), &door, late).len(), 1, "다시 요청하면 다시 30일");
        assert!(plan_push(&q("delivered", 1), &door, late + KEEP_SEC + 10).is_empty());
        // 손님은 한 주문에 넷까지(오래된 것부터 밀림)
        for i in 0..6 { door.add_reply(&t, &l, &format!("{:02x}", i).repeat(32)); }
        assert_eq!(door.replies[&format!("{t}|{l}")].len(), 4);
        // 저장 모양 왕복
        assert_eq!(Door::from_value(&door.to_value()), door);
    }

    #[test]
    fn 다시_판정해_또_거절되면_새_시각으로_바로_올린다() {
        // 사는 쪽은 「다시 요청하기」 뒤 지난 거절(at 이 같거나 앞)을 건너뛴다 — 같은 이유로 또 거절돼도 새 글이 나가야 기다리지 않는다.
        let (t, l, b, now) = ("ab".repeat(32), "cd".repeat(32), "ef".repeat(32), 1_800_000_000i64);
        let mut door = Door::default(); door.add_reply(&t, &l, &b);
        let q = |again: Option<i64>| { let mut o = json!({ "txid": t, "lockPub": l, "state": "refused", "conf": 0, "need": 1, "code": "tx-missing", "received": now * 1000 }); if let Some(x) = again { o["againAt"] = json!(x * 1000); } json!({ "orders": [o] }) };
        let p = plan_push(&q(None), &door, now); assert_eq!((p.len(), p[0].6), (1, now));
        door.pushed.insert(p[0].0.clone(), ("refused".into(), 0, now));
        assert!(plan_push(&q(None), &door, now + 900).is_empty(), "다시 보지 않았으면 그대로");
        let r = plan_push(&q(Some(now + 900)), &door, now + 901); assert_eq!((r.len(), r[0].3.as_str()), (1, "refused"));
        assert!(r[0].6 > now && r[0].5.contains("\"code\":\"tx-missing\""));
        door.pushed.insert(r[0].0.clone(), ("refused".into(), 0, r[0].6));
        assert!(plan_push(&q(Some(now + 900)), &door, now + 960).is_empty(), "한 번만");
        // 같은 초에 다시 거절돼도 시각은 앞으로만 간다.
        let same = plan_push(&q(Some(now + 901)), &door, now + 901); assert_eq!((same.len(), same[0].6), (1, now + 902));
    }

    #[test]
    fn 다른_내_컴퓨터가_전달한_주문은_덮지_않는다() {
        let sk = key("0101010101010101010101010101010101010101010101010101010101010101");
        let buyer_sk = key("0202020202020202020202020202020202020202020202020202020202020202");
        let buyer = crate::wallet_link::pubkey_of(&buyer_sk).unwrap();
        let (txid, lp) = ("ab".repeat(32), "02".to_string() + &"cd".repeat(32));
        let d = deliver_d(&txid, &lp);
        let w = status_json("waiting", &txid, &lp, 1_800_000_000, &json!({"conf":0,"need":1})).unwrap();
        let ev_w = seal_status(&sk, &buyer, &d, &w, 1_800_000_000, [7; 32]).unwrap();
        assert_eq!(peer_delivered(&sk, &buyer, &d, &[ev_w.clone()]), None);
        let g = status_json("delivered", &txid, &lp, 1_800_000_001, &json!({"grant":"RVLG1.x"})).unwrap();
        let ev_g = seal_status(&sk, &buyer, &d, &g, 1_800_000_001, [8; 32]).unwrap();
        assert_eq!(peer_delivered(&sk, &buyer, &d, &[ev_w.clone(), ev_g.clone()]).as_deref(), Some("RVLG1.x"));
        // 남의 창구 열쇠로 쓴 글·다른 주문 d 는 보지 않는다
        let other = seal_status(&buyer_sk, &crate::wallet_link::pubkey_of(&sk).unwrap(), &d, &g, 1_800_000_001, [9; 32]).unwrap();
        assert_eq!(peer_delivered(&sk, &buyer, &d, &[other]), None);
        assert_eq!(peer_delivered(&sk, &buyer, &deliver_d(&txid, &("03".to_string() + &"cd".repeat(32))), &[ev_g]), None);
    }
    #[test]
    fn 돈과_지갑_열쇠를_쓰지_않는다() {
        let src = include_str!("auto_deliver_door.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        for bad in ["sendtoaddress", "sendrawtransaction", "sendmany", "signrawtransaction", "call_rpc", "walletpassphrase", "lock_secret", "signmessage"] {
            assert!(!body.contains(bad), "{bad}");
        }
    }
}
