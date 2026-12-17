//! 곡 받는 주소 「자동」 — 사람이 「받기 → 새 주소」를 누르지 않는다. (2026-12-07 대표 결정)
//!
//! ## 왜 곡마다 다른 주소인가
//!
//! 곡 결제는 **받는 주소로 곡을 가린다**(지갑 core `song-sale.ts` · `auto-deliver-goods.ts`): 그 주소로 들어온 결제 = 그 곡.
//! 두 곡이 한 주소를 쓰면 결제 하나로 두 곡을 열 수 있어 물건 결제 길이 꺼진다(`payToUnique`). 여태는 올리기 화면이
//! 받는 주소를 다음 상품에도 그대로 들고 가서, 둘째 곡부터 같은 주소가 됐다.
//!
//! ## 하는 일 둘
//!
//! - **올릴 때**(`work_pay_address`): 상품마다 이름표 `song:<등록증 이름>`(음악) · `work:<등록증 이름>`(그 밖)으로 받는 주소를 하나 둔다.
//!   이름표가 붙은 내 주소가 이미 있으면 그것을 다시 쓰고, 없을 때만 `getnewaddress "<이름표>"`.
//! - **집 곡**(`home_song_payto_*`): 공식 열쇠(대표 맥 지갑)를 가진 이 컴퓨터에서만. 사이트 곡 목록(`/songs/catalog.json`)의
//!   운영자 곡마다 `song:<이름표>` 주소를 두고, `{곡: 주소}` 표를 **이야기 열쇠로 서명한 공개 글**(kind 30078,
//!   d = `ravenvault-song-payto`)로 릴레이에 올린다. 사이트 쪽 도구(ravenvault `scripts/song-payto-sync.mjs`)가 서명을
//!   확인한 뒤에만 목록의 payTo 를 채운다. 오가는 것은 **공개 주소뿐**이다.
//!
//! ## 🔴 하지 않는 것
//!
//! - 열쇠를 만들거나 내보내지 않는다. 주소는 이 컴퓨터 노드 지갑이 만든다(`getnewaddress`) — 회사도 다른 프로그램도 대신 만들지 않는다.
//! - 돈을 보내지 않는다. 지갑을 풀지 않는다(`walletpassphrase` 없음 — 잠긴 지갑은 미리 만들어 둔 주소 재고에서 꺼낸다).
//!   이 파일이 노드에 부르는 명령은 [`CALLS`] 넷뿐이고 시험이 그것을 본다.
//! - 수수료 주소·판매 계정(라비+ 결제용) 주소는 곡 받는 주소가 될 수 없다([`FORBIDDEN`]).
//! - 잠긴 동안(대기화면·매장용)에는 거부된다 — `app_lock::LOCKED_ALLOWED` 에 넣지 않는다.
//!
//! ## 12단어로 되살린 뒤
//!
//! 주소는 12단어에서 나온다(`hdkeypath`). 되살리면 그 주소로 받은 돈은 지갑에 그대로 보인다. 사라지는 것은 **이름표**뿐이다
//! (이름표는 지갑 파일에 있다). 그래서 집 곡은 새 주소를 만들기 전에 **내가 올려 둔 서명 글**을 먼저 읽어, 거기 적힌 주소가
//! 이 지갑 것이면 이름표만 다시 붙여 쓴다 — 되살린 뒤에도 곡 주소가 바뀌지 않는다.

use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashSet};
use std::future::Future;
use std::time::Duration;

/// 음악 상품 받는 주소의 이름표 앞머리.
pub const SONG_LABEL: &str = "song:";
/// 그 밖의 상품(책·그림…) 받는 주소의 이름표 앞머리.
pub const WORK_LABEL: &str = "work:";
/// 집 곡 주소 표를 올리는 글(NIP-78 앱 자료 · 주소로 바꿔 끼우는 글).
pub const NOTE_KIND: i64 = 30078;
pub const NOTE_D: &str = "ravenvault-song-payto";
pub const NOTE_FORMAT: &str = "rv-song-payto";
/// 집 곡 주소 표에 서명할 수 있는 열쇠 = 대표 맥 레이븐볼트 지갑(공식 방 · NIP-05 ravenvault@ex.erci.se).
/// 값의 정본은 지갑 저장소 `core/market/song-payto-note.ts` SONG_PAYTO_SIGNER — 두 값이 같아야 한다.
pub const HOME_SIGNER: &str = "bef1b71150f0630fd0149df8f3075cc373f163e00492f281674d5835be753722";
/// 집 곡 목록을 읽는 유일한 곳.
pub const CATALOG_URL: &str = "https://ravenvault.ex.erci.se/songs/catalog.json";
const CATALOG_MAX_BYTES: usize = 512_000;
/// 한 번에 다루는 집 곡 수(글 한 장에 넉넉히 들어가는 만큼).
pub const MAX_HOME_SONGS: usize = 100;
/// 곡 받는 주소가 될 수 없는 주소: 이용료(운영자) 주소 · 판매 계정 100(라비+ 결제용).
pub const FORBIDDEN: [&str; 2] = ["RLFnbkjmf1VCVq7D9TZvRp7fv6W97rm2cB", "RH8VAJT6r1g9vzt82KpU2y3jNiAp74Q12m"];
/// 이 파일이 노드에 부르는 명령 전부. 보내는 명령·지갑 풀기는 없다.
pub(crate) const CALLS: &[&str] = &["getaddressesbyaccount", "validateaddress", "getnewaddress", "setaccount"];

const SAY_KEYPOOL: &str = "미리 만들어 둔 주소가 다 떨어졌어요 → 지갑 잠금을 한 번 풀면 다시 채워져요.";

/// 이름표 뒤에 붙는 이름(등록증 이름 · 곡 이름표). 영문·숫자와 `. _ - / #` 만, 64자까지.
pub fn key_ok(key: &str) -> bool {
    !key.is_empty() && key.len() <= 64 && key.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'/' | b'#'))
}

/// 사이트 곡 이름표(`core/market/song-sale-rules.ts` SONG_SLUG 와 같은 모양).
pub fn slug_ok(s: &str) -> bool {
    let b = s.as_bytes();
    let edge = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    !b.is_empty() && b.len() <= 48 && edge(b[0]) && edge(b[b.len() - 1]) && b.iter().all(|&c| edge(c) || c == b'-')
}

/// 상품 종류·이름 → 이름표. 음악만 `song:`.
pub fn label_of(kind: &str, key: &str) -> Result<String, String> {
    if !key_ok(key) {
        return Err("상품 이름을 다시 확인해 주세요.".into());
    }
    Ok(format!("{}{key}", if kind == "music" { SONG_LABEL } else { WORK_LABEL }))
}

/// 우리가 붙인 받는 주소 이름표인가(주소록에서 사람 이름과 가른다 — `addrbook.rs`).
pub fn is_pay_label(l: &str) -> bool {
    l.starts_with(SONG_LABEL) || l.starts_with(WORK_LABEL)
}

#[derive(Clone, Debug, PartialEq)]
pub struct Made {
    pub address: String,
    pub label: String,
    /// 이번에 새로 만들었나(false = 있던 것을 다시 씀).
    pub made: bool,
    /// 12단어에서 나온 주소의 번호(`m/44'/175'/0'/0/<번호>`). 없으면 12단어로는 되살릴 수 없는 주소다.
    pub hd_index: Option<u64>,
}
impl Made {
    pub fn json(&self) -> Value {
        json!({ "address": self.address, "label": self.label, "made": self.made, "hdIndex": self.hd_index, "fromWords": self.hd_index.is_some() })
    }
}

fn hd_index(v: &Value) -> Option<u64> {
    v.get("hdkeypath").and_then(Value::as_str)?.rsplit('/').next()?.trim_end_matches('\'').parse().ok()
}

/// 이 지갑이 **쓸 수 있는** 주소인가(감시 주소·남의 주소·금지 주소는 아니다). 맞으면 12단어 번호.
async fn checked<R, F>(rpc: &R, address: &str) -> Result<Option<u64>, String>
where
    R: Fn(&'static str, Value) -> F,
    F: Future<Output = Result<Value, String>>,
{
    if FORBIDDEN.contains(&address) {
        return Err("이 주소는 곡 받는 주소로 쓸 수 없어요.".into());
    }
    let v = rpc("validateaddress", json!([address])).await?;
    if !v["isvalid"].as_bool().unwrap_or(false) || !v["ismine"].as_bool().unwrap_or(false) || v["iswatchonly"].as_bool().unwrap_or(false) {
        return Err("이 지갑의 주소가 아니에요.".into());
    }
    Ok(hd_index(&v))
}

/// 이름표가 붙은 내 주소 중 가장 먼저 만든 것(12단어 번호가 가장 작은 것). 만들지 않는다.
pub(crate) async fn labelled<R, F>(rpc: &R, label: &str) -> Result<Option<(String, Option<u64>)>, String>
where
    R: Fn(&'static str, Value) -> F,
    F: Future<Output = Result<Value, String>>,
{
    // 🔴 이름표를 못 읽었으면 「없다」로 읽지 않는다 — 새로 만들면 같은 곡에 주소가 둘이 된다.
    let list = rpc("getaddressesbyaccount", json!([label])).await?;
    let rows = list.as_array().ok_or("지갑의 주소 이름표를 읽지 못했어요.")?;
    let mut best: Option<(String, Option<u64>)> = None;
    for a in rows.iter().filter_map(Value::as_str).take(50) {
        let Ok(index) = checked(rpc, a).await else { continue };
        let key = |i: Option<u64>, a: &str| (i.unwrap_or(u64::MAX), a.to_string());
        if best.as_ref().map_or(true, |(b, bi)| key(index, a) < key(*bi, b)) {
            best = Some((a.to_string(), index));
        }
    }
    Ok(best)
}

/// 이름표 하나의 받는 주소: 있으면 다시 쓰고 · 내가 올려 둔 글의 주소(`hint`)가 이 지갑 것이면 이름표만 다시 붙이고 · 없으면 새로 만든다.
pub(crate) async fn address_for<R, F>(rpc: &R, label: &str, hint: Option<&str>) -> Result<Made, String>
where
    R: Fn(&'static str, Value) -> F,
    F: Future<Output = Result<Value, String>>,
{
    if let Some((address, hd)) = labelled(rpc, label).await? {
        return Ok(Made { address, label: label.into(), made: false, hd_index: hd });
    }
    if let Some(h) = hint.map(str::trim).filter(|h| !h.is_empty()) {
        if let Ok(hd) = checked(rpc, h).await {
            rpc("setaccount", json!([h, label])).await?;
            return Ok(Made { address: h.into(), label: label.into(), made: false, hd_index: hd });
        }
    }
    let made = rpc("getnewaddress", json!([label])).await.map_err(|e| if e.to_lowercase().contains("keypool") { SAY_KEYPOOL.to_string() } else { e })?;
    let address = made.as_str().map(str::trim).unwrap_or_default().to_string();
    if address.is_empty() {
        return Err("주소를 만들지 못했어요.".into());
    }
    let hd = checked(rpc, &address).await?;
    Ok(Made { address, label: label.into(), made: true, hd_index: hd })
}

/// 집 곡 여러 개의 주소. 하나라도 못 만들거나 두 곡이 같은 주소가 되면 전부 실패(반쯤 된 표를 올리지 않는다).
pub(crate) async fn addresses_for_songs<R, F>(rpc: &R, slugs: &[String], hints: &BTreeMap<String, String>) -> Result<Vec<(String, Made)>, String>
where
    R: Fn(&'static str, Value) -> F,
    F: Future<Output = Result<Value, String>>,
{
    if slugs.is_empty() || slugs.len() > MAX_HOME_SONGS || slugs.iter().any(|s| !slug_ok(s)) || slugs.iter().collect::<HashSet<_>>().len() != slugs.len() {
        return Err("곡 목록을 다시 확인해 주세요.".into());
    }
    let mut out: Vec<(String, Made)> = Vec::new();
    let mut used: HashSet<String> = HashSet::new();
    for slug in slugs {
        // 글의 주소를 다른 곡이 이미 쓰고 있으면 그 귀띔은 버린다.
        let hint = hints.get(slug).map(String::as_str).filter(|h| !used.contains(*h));
        let m = address_for(rpc, &format!("{SONG_LABEL}{slug}"), hint).await?;
        if !used.insert(m.address.clone()) {
            return Err("두 곡이 같은 받는 주소가 됐어요. 올리지 않았어요.".into());
        }
        out.push((slug.clone(), m));
    }
    Ok(out)
}

/// 올릴 글의 내용 — 열쇠 순서가 늘 같다(같은 표면 같은 글자).
pub fn note_content(songs: &BTreeMap<String, String>) -> String {
    let mut m = Map::new();
    for (k, v) in songs {
        m.insert(k.clone(), json!(v));
    }
    format!("{{\"format\":\"{NOTE_FORMAT}\",\"v\":1,\"songs\":{}}}", Value::Object(m))
}

/// 글 내용 → `{곡: 주소}`. 모양이 조금이라도 다르면 None.
pub fn read_content(content: &str) -> Option<BTreeMap<String, String>> {
    let v: Value = serde_json::from_str(content).ok()?;
    let o = v.as_object()?;
    if o.len() != 3 || o.get("format")?.as_str()? != NOTE_FORMAT || o.get("v")?.as_u64()? != 1 {
        return None;
    }
    let songs = o.get("songs")?.as_object()?;
    if songs.is_empty() || songs.len() > MAX_HOME_SONGS {
        return None;
    }
    let mut out = BTreeMap::new();
    let mut seen = HashSet::new();
    for (slug, a) in songs {
        let a = a.as_str()?;
        if !slug_ok(slug) || !(26..=35).contains(&a.len()) || !a.starts_with('R') || !a.bytes().all(|b| b.is_ascii_alphanumeric()) || FORBIDDEN.contains(&a) || !seen.insert(a) {
            return None;
        }
        out.insert(slug.clone(), a.to_string());
    }
    Some(out)
}

/// 릴레이가 준 글들 중 **이 열쇠가 서명한** 가장 새 주소 표. 서명이 틀리거나 남의 글이면 버린다.
pub fn latest_note(events: &[Value], signer: &str) -> Option<(i64, BTreeMap<String, String>)> {
    events
        .iter()
        .filter(|e| e["kind"].as_i64() == Some(NOTE_KIND) && e["pubkey"].as_str() == Some(signer))
        .filter(|e| e["tags"].as_array().is_some_and(|t| t.iter().any(|x| x[0] == "d" && x[1] == NOTE_D)))
        .filter(|e| crate::relay::verify(e))
        .filter_map(|e| Some((e["created_at"].as_i64()?, read_content(e["content"].as_str()?)?)))
        .max_by_key(|(at, _)| *at)
}

#[derive(Clone, Debug, PartialEq)]
pub struct HomeSong {
    pub slug: String,
    pub title: String,
    pub pay_to: Option<String>,
}

/// 사이트 곡 목록에서 **운영자 곡**만. 모양이 다르면 Err(반쯤 읽지 않는다).
pub fn home_songs(catalog: &Value) -> Result<Vec<HomeSong>, String> {
    let bad = || "곡 목록을 읽지 못했어요.".to_string();
    if catalog["version"].as_u64() != Some(1) {
        return Err(bad());
    }
    let songs = catalog["songs"].as_array().filter(|s| s.len() <= 500).ok_or_else(bad)?;
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for s in songs {
        let slug = s["slug"].as_str().filter(|x| slug_ok(x)).ok_or_else(bad)?;
        if !seen.insert(slug) {
            return Err(bad());
        }
        if s["byOperator"].as_bool() != Some(true) {
            continue;
        }
        let title: String = s["titleKo"].as_str().unwrap_or(slug).chars().filter(|c| !c.is_control()).take(80).collect();
        let pay_to = match &s["payTo"] {
            Value::Null => None,
            Value::String(a) => Some(a.clone()),
            _ => return Err(bad()),
        };
        out.push(HomeSong { slug: slug.into(), title, pay_to });
    }
    if out.len() > MAX_HOME_SONGS {
        return Err(bad());
    }
    Ok(out)
}

fn my_pubkey() -> Option<String> {
    let (sk, _, _) = crate::talk::key_on_disk()?;
    crate::shopkey::pubkey_of(&sk).ok()
}

pub(crate) async fn fetch_catalog() -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "연결을 준비하지 못했어요.")?;
    let r = client.get(CATALOG_URL).send().await.map_err(|_| "곡 목록 주소에 닿지 못했어요.")?;
    if !r.status().is_success() {
        return Err("곡 목록을 받지 못했어요.".into());
    }
    let bytes = r.bytes().await.map_err(|_| "받는 중에 끊겼어요.")?;
    if bytes.len() > CATALOG_MAX_BYTES {
        return Err("곡 목록이 너무 커요.".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "곡 목록을 읽지 못했어요.".into())
}

async fn my_note(me: &str) -> Result<Option<(i64, BTreeMap<String, String>)>, String> {
    let events = crate::nostrpub::nostr_query_authors(vec![NOTE_KIND], vec![me.to_string()], 50).await?;
    Ok(latest_note(&events, me))
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// 화면이 그릴 줄 하나. `state`: linked(사이트 목록과 같다) · posted(글은 올렸고 사이트 반영 전) · ready(주소는 있고 글 전) · none.
pub fn row_state(catalog: Option<&str>, mine: Option<&str>, posted: Option<&str>) -> &'static str {
    match (mine, posted, catalog) {
        // 사이트 목록이 이미 내 주소면 연결된 것이다(글을 지금 못 읽었어도).
        (Some(m), _, Some(c)) if m == c => "linked",
        (Some(m), Some(p), _) if m == p => "posted",
        (Some(_), _, _) => "ready",
        _ => "none",
    }
}

/// 상품 하나의 받는 주소(올리기 화면이 발행 직전에 부른다). 있으면 다시 쓰고 없을 때만 만든다.
#[tauri::command]
pub async fn work_pay_address(kind: String, key: String) -> Result<Value, String> {
    let label = label_of(kind.trim(), key.trim())?;
    Ok(address_for(&|m, p| crate::raven::call_rpc(m, p), &label, None).await?.json())
}

/// 집 곡 받는 주소 카드의 상태. 공식 열쇠가 아닌 컴퓨터는 `{ official:false }` 만(아무것도 묻지 않는다). 주소를 만들지 않는다.
#[tauri::command]
pub async fn home_song_payto_state() -> Result<Value, String> {
    let Some(me) = my_pubkey().filter(|p| p == HOME_SIGNER) else { return Ok(json!({ "official": false })) };
    let songs = home_songs(&fetch_catalog().await?)?;
    let note = my_note(&me).await.ok().flatten();
    let rpc = |m: &'static str, p: Value| crate::raven::call_rpc(m, p);
    let mut rows = Vec::new();
    let mut todo = 0;
    for s in &songs {
        let mine = labelled(&rpc, &format!("{SONG_LABEL}{}", s.slug)).await?;
        let posted = note.as_ref().and_then(|(_, m)| m.get(&s.slug)).map(String::as_str);
        let state = row_state(s.pay_to.as_deref(), mine.as_ref().map(|(a, _)| a.as_str()), posted);
        if matches!(state, "none" | "ready") {
            todo += 1;
        }
        rows.push(json!({ "slug": s.slug, "title": s.title, "state": state, "address": mine.as_ref().map(|(a, _)| a.clone()),
            "fromWords": mine.as_ref().map(|(_, i)| i.is_some()), "catalog": s.pay_to }));
    }
    Ok(json!({ "official": true, "songs": rows, "todo": todo, "postedAt": note.map(|(at, _)| at) }))
}

/// 집 곡마다 받는 주소를 두고(있으면 그대로), 주소 표를 이야기 열쇠로 서명해 릴레이에 올린다. 사람이 누르는 것은 이 한 번이다.
/// 🔴 곡 목록은 화면이 넘긴 것을 쓰지 않고 사이트에서 다시 읽는다. 공식 열쇠가 아니면 거절.
#[tauri::command]
pub async fn home_song_payto_publish() -> Result<Value, String> {
    let (mut sk, _, _) = crate::talk::key_on_disk().ok_or("이 컴퓨터에는 이야기 열쇠가 아직 없어요.")?;
    let out = publish_with(&sk).await;
    crate::words::wipe_bytes(&mut sk);
    out
}

async fn publish_with(sk: &[u8; 32]) -> Result<Value, String> {
    let me = crate::shopkey::pubkey_of(sk)?;
    if me != HOME_SIGNER {
        return Err("집 곡 받는 주소는 공식 열쇠가 있는 컴퓨터에서만 올려요.".into());
    }
    let songs = home_songs(&fetch_catalog().await?)?;
    if songs.is_empty() {
        return Err("사이트 곡 목록에 운영자 곡이 아직 없어요.".into());
    }
    // 🔴 내 옛 글을 못 읽었으면 멈춘다 — 되살린 지갑이 옛 주소를 두고 새 주소를 또 만드는 일이 없게.
    let hints = my_note(&me).await.map_err(|e| format!("올려 둔 주소 글을 지금 읽지 못해 멈췄어요: {e}"))?.map(|(_, m)| m).unwrap_or_default();
    let slugs: Vec<String> = songs.iter().map(|s| s.slug.clone()).collect();
    let made = addresses_for_songs(&|m, p| crate::raven::call_rpc(m, p), &slugs, &hints).await?;
    let table: BTreeMap<String, String> = made.iter().map(|(s, m)| (s.clone(), m.address.clone())).collect();
    let content = note_content(&table);
    if read_content(&content).as_ref() != Some(&table) {
        return Err("주소 표를 만들지 못했어요.".into());
    }
    let ev = crate::shopkey::sign_with(sk, NOTE_KIND, json!([["d", NOTE_D]]), &content, now())?;
    let sent = crate::nostrpub::nostr_publish(ev.clone()).await?;
    Ok(json!({ "id": ev["id"], "at": ev["created_at"], "sent": sent,
        "songs": made.iter().map(|(s, m)| { let mut j = m.json(); j["slug"] = json!(s); j }).collect::<Vec<_>>() }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    const A1: &str = "RAvenAddrOne1111111111111111111111";
    const A2: &str = "RAvenAddrTwo2222222222222222222222";
    const A3: &str = "RAvenAddrThree33333333333333333333";
    const WATCH: &str = "RAvenWatchOnly44444444444444444444";

    /// 가짜 노드: 이름표 → 주소들, 새로 만들 주소 줄, 부른 명령 기록. 허락하지 않은 명령은 그 자리에서 실패.
    #[derive(Default)]
    struct Node {
        labels: BTreeMap<String, Vec<String>>,
        mine: HashSet<String>,
        watch: HashSet<String>,
        fresh: Vec<String>,
        log: Vec<(String, Value)>,
        fail: Option<(&'static str, &'static str)>,
        index: BTreeMap<String, u64>,
    }
    type Shared = Arc<Mutex<Node>>;
    fn node(n: Node) -> Shared { Arc::new(Mutex::new(n)) }
    fn rpc(n: Shared) -> impl Fn(&'static str, Value) -> std::future::Ready<Result<Value, String>> {
        move |m, p| {
            let mut n = n.lock().unwrap();
            assert!(CALLS.contains(&m), "허락하지 않은 부름: {m}");
            n.log.push((m.to_string(), p.clone()));
            if let Some((cmd, say)) = n.fail {
                if cmd == m {
                    return std::future::ready(Err(say.to_string()));
                }
            }
            std::future::ready(Ok(match m {
                "getaddressesbyaccount" => json!(n.labels.get(p[0].as_str().unwrap()).cloned().unwrap_or_default()),
                "validateaddress" => {
                    let a = p[0].as_str().unwrap();
                    let mut v = json!({ "isvalid": true, "ismine": n.mine.contains(a), "iswatchonly": n.watch.contains(a) });
                    if let Some(i) = n.index.get(a) {
                        v["hdkeypath"] = json!(format!("m/44'/175'/0'/0/{i}"));
                    }
                    v
                }
                "getnewaddress" => {
                    let a = n.fresh.remove(0);
                    n.mine.insert(a.clone());
                    let i = 100 + n.index.len() as u64;
                    n.index.insert(a.clone(), i);
                    n.labels.entry(p[0].as_str().unwrap().to_string()).or_default().push(a.clone());
                    json!(a)
                }
                "setaccount" => {
                    n.labels.entry(p[1].as_str().unwrap().to_string()).or_default().push(p[0].as_str().unwrap().to_string());
                    Value::Null
                }
                _ => unreachable!(),
            }))
        }
    }
    fn run<T>(f: impl Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(f)
    }
    fn calls(n: &Shared, name: &str) -> usize { n.lock().unwrap().log.iter().filter(|(m, _)| m == name).count() }

    /// 처음이면 이름표를 달고 새로 만든다. 지갑을 풀라는 부름은 없다(CALLS 밖이면 가짜 노드가 터진다).
    #[test]
    fn a_new_song_gets_its_own_labelled_address() {
        let n = node(Node { fresh: vec![A1.into()], ..Default::default() });
        let m = run(address_for(&rpc(n.clone()), "song:RV.M.FIRST", None)).unwrap();
        assert_eq!((m.address.as_str(), m.made, m.hd_index), (A1, true, Some(100)));
        let log = n.lock().unwrap().log.clone();
        assert!(log.contains(&("getnewaddress".into(), json!(["song:RV.M.FIRST"]))), "이름표 없이 만들었다");
        assert!(m.json()["fromWords"].as_bool().unwrap());
    }

    /// 같은 곡을 다시 물으면 같은 주소 — 새로 만들지 않는다.
    #[test]
    fn asking_again_reuses_the_labelled_address() {
        let n = node(Node { fresh: vec![A1.into(), A2.into()], ..Default::default() });
        let first = run(address_for(&rpc(n.clone()), "song:holy-night-party", None)).unwrap();
        let again = run(address_for(&rpc(n.clone()), "song:holy-night-party", None)).unwrap();
        assert_eq!(first.address, again.address);
        assert!(!again.made);
        assert_eq!(calls(&n, "getnewaddress"), 1, "있는데 또 만들었다");
    }

    /// 이름표가 붙어 있어도 감시 주소·남의 주소는 다시 쓰지 않는다(그 돈은 이 지갑이 못 쓴다).
    #[test]
    fn a_watch_only_address_under_the_label_is_not_reused() {
        let mut labels = BTreeMap::new();
        labels.insert("song:x".to_string(), vec![WATCH.to_string()]);
        let n = node(Node { labels, mine: [WATCH.to_string()].into(), watch: [WATCH.to_string()].into(), fresh: vec![A1.into()], ..Default::default() });
        assert_eq!(run(address_for(&rpc(n), "song:x", None)).unwrap().address, A1);
    }

    /// 이름표가 여럿이면 먼저 만든 것(12단어 번호가 작은 것)으로 늘 같은 답.
    #[test]
    fn several_labelled_addresses_pick_the_earliest() {
        let mut labels = BTreeMap::new();
        labels.insert("song:x".to_string(), vec![A2.to_string(), A1.to_string()]);
        let n = node(Node { labels, mine: [A1.to_string(), A2.to_string()].into(), index: [(A1.to_string(), 9), (A2.to_string(), 4)].into(), ..Default::default() });
        let m = run(address_for(&rpc(n.clone()), "song:x", None)).unwrap();
        assert_eq!((m.address.as_str(), m.hd_index), (A2, Some(4)));
        assert_eq!(calls(&n, "getnewaddress"), 0);
    }

    /// 이름표를 못 읽으면 새로 만들지 않고 멈춘다 — 같은 곡에 주소가 둘이 되지 않게.
    #[test]
    fn an_unreadable_label_book_stops_instead_of_making_another() {
        let n = node(Node { fresh: vec![A1.into()], fail: Some(("getaddressesbyaccount", "노드가 답하지 않아요")), ..Default::default() });
        assert!(run(address_for(&rpc(n.clone()), "song:x", None)).is_err());
        assert_eq!(calls(&n, "getnewaddress"), 0);
    }

    /// 잠긴 지갑: 주소 재고가 있으면 그대로 나온다(지갑 풀기 부름 없음). 재고가 떨어졌으면 사람 말로 알린다.
    #[test]
    fn a_locked_wallet_still_hands_out_and_says_so_when_the_pool_is_empty() {
        assert!(!CALLS.contains(&"walletpassphrase") && !CALLS.iter().any(|c| c.starts_with("send") || c.starts_with("sign") || c.contains("priv")));
        let n = node(Node { fail: Some(("getnewaddress", "Error: Keypool ran out, please call keypoolrefill first")), fresh: vec![A1.into()], ..Default::default() });
        assert_eq!(run(address_for(&rpc(n), "song:x", None)).unwrap_err(), SAY_KEYPOOL);
    }

    /// 수수료 주소·판매 계정 주소는 이름표가 붙어 있어도, 글에 적혀 있어도 곡 받는 주소가 되지 않는다.
    #[test]
    fn fee_and_sales_account_addresses_are_never_song_addresses() {
        for bad in FORBIDDEN {
            let mut labels = BTreeMap::new();
            labels.insert("song:x".to_string(), vec![bad.to_string()]);
            let n = node(Node { labels, mine: [bad.to_string()].into(), fresh: vec![A1.into()], ..Default::default() });
            assert_eq!(run(address_for(&rpc(n), "song:x", Some(bad))).unwrap().address, A1);
            let mut t = BTreeMap::new();
            t.insert("x".to_string(), bad.to_string());
            assert!(read_content(&note_content(&t)).is_none());
        }
    }

    /// 12단어로 되살린 뒤: 이름표는 없지만 내가 올려 둔 글의 주소가 이 지갑 것이면 이름표만 다시 붙여 그대로 쓴다.
    #[test]
    fn after_a_restore_the_posted_address_is_relabelled_not_replaced() {
        let n = node(Node { mine: [A1.to_string()].into(), index: [(A1.to_string(), 7)].into(), fresh: vec![A2.into()], ..Default::default() });
        let m = run(address_for(&rpc(n.clone()), "song:baro-seo", Some(A1))).unwrap();
        assert_eq!((m.address.as_str(), m.made, m.hd_index), (A1, false, Some(7)));
        assert_eq!(calls(&n, "getnewaddress"), 0);
        assert!(n.lock().unwrap().log.contains(&("setaccount".into(), json!([A1, "song:baro-seo"]))));
        // 글의 주소가 남의 것이면 믿지 않고 새로 만든다.
        let n = node(Node { fresh: vec![A2.into()], ..Default::default() });
        assert_eq!(run(address_for(&rpc(n), "song:baro-seo", Some(A3))).unwrap().address, A2);
    }

    /// 집 곡 다섯: 곡마다 다른 주소, 두 번 불러도 같은 표.
    #[test]
    fn home_songs_get_distinct_addresses_and_the_same_table_twice() {
        let slugs: Vec<String> = ["heart-beats-first", "inevitable", "no-tomorrow", "holy-night-party", "baro-seo"].iter().map(|s| s.to_string()).collect();
        let fresh: Vec<String> = (0..5).map(|i| format!("RAvenHomeSong{i}11111111111111111111")).collect();
        let n = node(Node { fresh, ..Default::default() });
        let one = run(addresses_for_songs(&rpc(n.clone()), &slugs, &BTreeMap::new())).unwrap();
        let two = run(addresses_for_songs(&rpc(n.clone()), &slugs, &BTreeMap::new())).unwrap();
        assert_eq!(one.iter().map(|(_, m)| &m.address).collect::<HashSet<_>>().len(), 5);
        assert_eq!(one.iter().map(|(s, m)| (s, &m.address)).collect::<Vec<_>>(), two.iter().map(|(s, m)| (s, &m.address)).collect::<Vec<_>>());
        assert_eq!(calls(&n, "getnewaddress"), 5);
        assert!(n.lock().unwrap().log.iter().filter(|(m, _)| m == "getnewaddress").all(|(_, p)| p[0].as_str().unwrap().starts_with(SONG_LABEL)));
    }

    /// 두 곡이 같은 주소가 되면 표를 내지 않는다. 같은 곡이 두 번 든 목록·이상한 이름표도 거절.
    #[test]
    fn two_songs_never_share_an_address() {
        let mut labels = BTreeMap::new();
        labels.insert("song:a".to_string(), vec![A1.to_string()]);
        labels.insert("song:b".to_string(), vec![A1.to_string()]);
        let n = node(Node { labels, mine: [A1.to_string()].into(), ..Default::default() });
        assert!(run(addresses_for_songs(&rpc(n), &["a".into(), "b".into()], &BTreeMap::new())).is_err());
        let n = node(Node::default());
        assert!(run(addresses_for_songs(&rpc(n.clone()), &["a".into(), "a".into()], &BTreeMap::new())).is_err());
        assert!(run(addresses_for_songs(&rpc(n.clone()), &["Bad Slug".into()], &BTreeMap::new())).is_err());
        assert!(run(addresses_for_songs(&rpc(n), &[], &BTreeMap::new())).is_err());
        // 글이 두 곡에 같은 주소를 적어 놨어도 둘째 곡은 그 귀띔을 쓰지 않는다.
        let hints: BTreeMap<String, String> = [("a".to_string(), A1.to_string()), ("b".to_string(), A1.to_string())].into();
        let n = node(Node { mine: [A1.to_string()].into(), fresh: vec![A2.into()], ..Default::default() });
        let got = run(addresses_for_songs(&rpc(n), &["a".into(), "b".into()], &hints)).unwrap();
        assert_eq!((got[0].1.address.as_str(), got[1].1.address.as_str()), (A1, A2));
    }

    fn table() -> BTreeMap<String, String> {
        [("baro-seo".to_string(), A2.to_string()), ("holy-night-party".to_string(), A1.to_string())].into()
    }

    /// 글 내용은 열쇠 순서가 늘 같고, 읽으면 같은 표가 나온다. 모양이 다른 글은 읽지 않는다.
    #[test]
    fn the_note_round_trips_and_odd_shapes_are_refused() {
        let c = note_content(&table());
        assert_eq!(c, format!("{{\"format\":\"rv-song-payto\",\"v\":1,\"songs\":{{\"baro-seo\":\"{A2}\",\"holy-night-party\":\"{A1}\"}}}}"));
        assert_eq!(read_content(&c), Some(table()));
        for bad in [
            "{}".to_string(),
            c.replace("\"v\":1", "\"v\":2"),
            c.replace("rv-song-payto", "rv-other"),
            c.replace(A2, A1),                               // 두 곡이 같은 주소
            c.replace(A2, "bc1qnotaravenaddress000000000000"), // R 로 시작하지 않는다
            c.replace("baro-seo", "Baro Seo"),
            c.replace("\"v\":1", "\"v\":1,\"extra\":true"),
            "{\"format\":\"rv-song-payto\",\"v\":1,\"songs\":{}}".to_string(),
        ] {
            assert!(read_content(&bad).is_none(), "읽었다: {bad}");
        }
    }

    /// 남이 서명한 글·서명이 깨진 글·다른 d 의 글은 버리고, 내 글 중 가장 새 것만 읽는다.
    #[test]
    fn only_my_newest_correctly_signed_note_counts() {
        let me = [7u8; 32];
        let other = [8u8; 32];
        let me_pub = crate::shopkey::pubkey_of(&me).unwrap();
        let sign = |sk: &[u8; 32], d: &str, t: &BTreeMap<String, String>, at: i64| crate::shopkey::sign_with(sk, NOTE_KIND, json!([["d", d]]), &note_content(t), at).unwrap();
        let old: BTreeMap<String, String> = [("baro-seo".to_string(), A3.to_string())].into();
        let fake: BTreeMap<String, String> = [("baro-seo".to_string(), WATCH.to_string())].into();
        let mut broken = sign(&me, NOTE_D, &fake, 400);
        broken["content"] = json!(note_content(&old));
        let mut stolen = sign(&other, NOTE_D, &fake, 500);
        stolen["pubkey"] = json!(me_pub);
        let events = vec![sign(&me, NOTE_D, &old, 100), sign(&me, NOTE_D, &table(), 200), sign(&other, NOTE_D, &fake, 300), broken, stolen, sign(&me, "ravenvault/other", &fake, 600)];
        assert_eq!(latest_note(&events, &me_pub), Some((200, table())));
        assert_eq!(latest_note(&events[2..], &me_pub), None);
        // 올리는 문(nostr_publish)의 검사도 통과하는 글이다.
        let live = crate::shopkey::sign_with(&me, NOTE_KIND, json!([["d", NOTE_D]]), &note_content(&table()), now()).unwrap();
        assert_eq!(crate::nostrpub::validate_publish_event(&live), Ok(()));
    }

    /// 사이트 목록에서 운영자 곡만 고른다. 모양이 다르면 통째로 거절.
    #[test]
    fn only_operator_songs_are_home_songs() {
        let c = json!({ "version": 1, "songs": [
            { "slug": "holy-night-party", "titleKo": "Holy Night Party", "byOperator": true, "payTo": null },
            { "slug": "someone-else", "titleKo": "남의 곡", "byOperator": false, "payTo": null },
            { "slug": "baro-seo", "titleKo": "바로 서", "byOperator": true, "payTo": A1 },
        ] });
        let got = home_songs(&c).unwrap();
        assert_eq!(got.iter().map(|s| s.slug.as_str()).collect::<Vec<_>>(), ["holy-night-party", "baro-seo"]);
        assert_eq!(got[1].pay_to.as_deref(), Some(A1));
        assert!(home_songs(&json!({ "version": 2, "songs": [] })).is_err());
        assert!(home_songs(&json!({ "version": 1, "songs": [{ "slug": "Bad Slug", "byOperator": true, "payTo": null }] })).is_err());
        assert!(home_songs(&json!({ "version": 1, "songs": [{ "slug": "a", "byOperator": true, "payTo": 3 }] })).is_err());
        assert!(home_songs(&json!({ "version": 1, "songs": [{ "slug": "a", "byOperator": true, "payTo": null }, { "slug": "a", "byOperator": true, "payTo": null }] })).is_err());
    }

    #[test]
    fn names_labels_and_row_states() {
        assert_eq!(label_of("music", "RV.M.FIRST").unwrap(), "song:RV.M.FIRST");
        assert_eq!(label_of("book", "RV.B.FIRST").unwrap(), "work:RV.B.FIRST");
        for bad in ["", "한글", "a b", "a\"b", &"x".repeat(65)] {
            assert!(label_of("music", bad).is_err(), "{bad}");
        }
        assert!(slug_ok("heart-beats-first") && !slug_ok("-a") && !slug_ok("a-") && !slug_ok("A") && !slug_ok(""));
        assert!(is_pay_label("song:x") && is_pay_label("work:x") && !is_pay_label("가족 바이낸스") && !is_pay_label("songs"));
        assert_eq!(row_state(Some(A1), Some(A1), Some(A1)), "linked");
        assert_eq!(row_state(Some(A1), Some(A1), None), "linked");
        assert_eq!(row_state(None, Some(A1), Some(A1)), "posted");
        assert_eq!(row_state(Some(A2), Some(A1), Some(A1)), "posted");
        assert_eq!(row_state(None, Some(A1), None), "ready");
        assert_eq!(row_state(None, Some(A1), Some(A2)), "ready");
        assert_eq!(row_state(Some(A1), None, Some(A1)), "none");
    }

    /// 이 파일은 돈을 보내지 않고, 지갑을 풀지 않고, 열쇠를 꺼내지 않는다.
    #[test]
    fn this_file_never_sends_unlocks_or_exports() {
        let src = include_str!("song_payto.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        for bad in ["sendtoaddress", "sendmany", "sendfrom", "walletpassphrase", "dumpprivkey", "dumpwallet", "signrawtransaction", "transfer", "importprivkey"] {
            assert!(!body.contains(&format!("\"{bad}\"")), "{bad} 를 부른다");
        }
        assert!(!crate::app_lock::LOCKED_ALLOWED.iter().any(|c| ["work_pay_address", "home_song_payto_state", "home_song_payto_publish"].contains(c)));
    }
}
