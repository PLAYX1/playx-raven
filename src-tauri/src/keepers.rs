//! 12-06 잠긴 파일 함께 보관하기 — 이 컴퓨터가 **보관 컴퓨터**일 때(core/creator/keepers.ts 와 같은 글 모양).
//!
//! - 지정(31409, 판매 창구 열쇠 서명, `#p` = 지정된 컴퓨터): 나를 지정한 판매자 목록의 `files`(암호문 cid·크기)를 저절로 붙잡는다(새 곡도).
//! - 돕기(기본 꺼짐): `#t rv-keepers` 목록에서 남의 암호문을 용량 상한 안에서 골라 붙잡는다. 보상 없음.
//! - 붙잡은 것은 판매자 게이트웨이 길(arcade_gw::set_kept_files → /ipfs/<cid>)로 내준다. 열 수 없다 — 열쇠는 판매 창구의 Nostr 열쇠 글로만.
//! - 보관 신호(31410, 이 컴퓨터 보관 번호 = 폰 연결 키로 서명): gw · 붙잡은 수 · 크기 · 오늘 전달 수.
//! - 「보관 + 자동 전달」 꾸러미(31411, 창구 열쇠가 이 컴퓨터 번호로 잠금): 지정 목록에서 내가 deliver 일 때만 연다 →
//!   창구 열쇠·상품 열쇠를 lock-keys 에 두고(door.<공개키>) 같은 대기열로 받고 올린다(auto_deliver_door::run). 매니페스트 곡 목록은 keeper-state.json.
//! 돈은 보내지 않는다. 지갑 비밀(시드·지갑 열쇠)은 건네받지도 않는다.
use serde_json::{json, Value};

pub const LIST_KIND: i64 = 31409;
pub const BEAT_KIND: i64 = 31410;
pub const BUNDLE_KIND: i64 = 31411;
pub const LIST_D: &str = "rv-keepers:1";
pub const TAG: &str = "rv-keepers";
const SETTINGS: &str = "keeper-settings.json";
const STATE: &str = "keeper-state.json";
const FRESH_LIST_SEC: i64 = 180 * 86_400;
pub const DEFAULT_CAP_MB: u64 = 2000;

fn now() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0) }
fn hex64(s: &str) -> bool { s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }
fn read_json(name: &str) -> Option<Value> { std::fs::read(crate::paths::app_file(name)).ok().and_then(|b| serde_json::from_slice(&b).ok()) }
fn write_json(name: &str, v: &Value) -> Result<(), String> {
    let p = crate::paths::app_file(name);
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(v).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

#[derive(Debug, Clone, PartialEq)]
pub struct KeptList { pub seller: String, pub role: String, pub files: Vec<(String, u64)>, pub at: i64 }

/// 지정 글 하나 → (판매자, 내 역할, 파일). 서명·모양·내가 목록에 있는지 본다.
pub fn read_list(e: &Value, me: &str, now: i64) -> Option<KeptList> {
    if e["kind"].as_i64() != Some(LIST_KIND) || !crate::relay::verify(e) { return None; }
    let seller = e["pubkey"].as_str()?.to_string();
    let tags = e["tags"].as_array()?;
    if !tags.iter().any(|t| t[0].as_str() == Some("d") && t[1].as_str() == Some(LIST_D)) { return None; }
    let at = e["created_at"].as_i64()?;
    if at > now + 600 || now - at > FRESH_LIST_SEC { return None; }
    let c: Value = serde_json::from_str(e["content"].as_str()?).ok()?;
    if c["v"].as_i64() != Some(1) || c["seller"].as_str() != Some(seller.as_str()) { return None; }
    let keepers = c["keepers"].as_array()?;
    if keepers.len() > 16 { return None; }
    let role = if me.is_empty() { "help".to_string() } else {
        keepers.iter().find(|k| k["pub"].as_str() == Some(me)).and_then(|k| k["role"].as_str()).filter(|r| *r == "keep" || *r == "deliver")?.to_string()
    };
    let mut files = Vec::new();
    for f in c["files"].as_array().cloned().unwrap_or_default().iter().take(500) {
        let (Some(cid), Some(size)) = (f["cid"].as_str(), f["size"].as_u64()) else { return None };
        if !crate::arcade::cid_ok(cid) || size == 0 { return None; }
        if !files.iter().any(|(c, _)| c == cid) { files.push((cid.to_string(), size)); }
    }
    Some(KeptList { seller, role, files, at })
}

/// 판매자마다 가장 새 목록.
pub fn latest(lists: Vec<KeptList>) -> Vec<KeptList> {
    let mut out: Vec<KeptList> = Vec::new();
    for l in lists {
        match out.iter_mut().find(|x| x.seller == l.seller) { Some(x) if x.at < l.at => *x = l, Some(_) => {}, None => out.push(l) }
    }
    out.sort_by(|a, b| a.seller.cmp(&b.seller));
    out
}

/// 붙잡을 것: 지정된 것 전부(상한 안 — 넘치면 작은 것부터) → 남은 자리에 돕기(작은 것부터). (지정 cid, 돕기 cid, 쓴 바이트)
pub fn plan(designated: &[KeptList], helping: &[KeptList], help_on: bool, cap_bytes: u64, me_seller: Option<&str>) -> (Vec<String>, Vec<(String, String)>, u64) {
    let mut used = 0u64;
    let mut keep: Vec<(String, u64)> = designated.iter().flat_map(|l| l.files.clone()).collect();
    keep.sort_by(|a, b| a.1.cmp(&b.1).then(a.0.cmp(&b.0)));
    keep.dedup_by(|a, b| a.0 == b.0);
    let mut d = Vec::new();
    for (c, n) in keep { if used + n <= cap_bytes { used += n; d.push(c); } }
    let mut h = Vec::new();
    if help_on {
        let mut offers: Vec<(String, u64, String)> = helping.iter().filter(|l| Some(l.seller.as_str()) != me_seller && !designated.iter().any(|x| x.seller == l.seller))
            .flat_map(|l| l.files.iter().map(move |(c, n)| (c.clone(), *n, l.seller.clone()))).collect();
        offers.sort_by(|a, b| a.1.cmp(&b.1).then(a.0.cmp(&b.0)));
        for (c, n, s) in offers {
            if d.contains(&c) || h.iter().any(|(x, _): &(String, String)| *x == c) { continue; }
            if used + n <= cap_bytes { used += n; h.push((c, s)); }
        }
    }
    (d, h, used)
}

/// 보관 신호(31410) — 이 컴퓨터 보관 번호로 서명.
pub fn beat_event(sk: &[u8; 32], seller: &str, role: &str, gw: Option<&str>, kept: usize, bytes: u64, delivered: u64, at: i64, cids: &[String]) -> Result<Value, String> {
    let mut c = json!({ "v": 1, "seller": seller, "role": role, "gw": gw, "kept": kept, "bytes": bytes, "delivered": delivered, "at": at });
    if role == "help" { c["cids"] = json!(cids.iter().take(200).collect::<Vec<_>>()); }
    let d = format!("{}:{seller}", if role == "help" { "help" } else { "keep" });
    crate::shopkey::sign_with(sk, BEAT_KIND, json!([["d", d], ["p", seller]]), &c.to_string(), at)
}

/// 「보관 + 자동 전달」 꾸러미 열기(내가 그 판매자 목록에서 deliver 일 때만). (창구 비밀 hex, 열쇠들, 매니페스트 곡)
pub fn open_bundle(sk: &[u8; 32], e: &Value, list: &KeptList) -> Option<(String, Vec<(String, String)>, Vec<Value>)> {
    if e["kind"].as_i64() != Some(BUNDLE_KIND) || list.role != "deliver" || e["pubkey"].as_str() != Some(list.seller.as_str()) || !crate::relay::verify(e) { return None; }
    let ck = crate::wallet_link::conv_key(sk, &list.seller)?;
    let plain = crate::wallet_link::nip44_decrypt(e["content"].as_str()?, &ck)?;
    let b: Value = serde_json::from_str(&plain).ok()?;
    let door = b["door"].as_str()?.to_string();
    if b["v"].as_i64() != Some(1) || !hex64(&door) { return None; }
    let mut dk = [0u8; 32];
    dk.copy_from_slice(&hex::decode(&door).ok()?);
    if crate::wallet_link::pubkey_of(&dk).ok()? != list.seller { return None; }
    crate::words::wipe_bytes(&mut dk);
    let mut keys = Vec::new();
    for (n, h) in b["keys"].as_object()? {
        let h = h.as_str()?;
        let ok_name = (n.starts_with("s.") || n.starts_with("p.")) && n.len() <= 122 && n.bytes().all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(&c)) && !n.contains("..");
        if !ok_name || !hex64(h) { return None; }
        keys.push((n.replace(':', "_"), h.to_string()));
    }
    let mine = b["mine"].as_array().cloned().unwrap_or_default().into_iter().take(500)
        .filter(|m| m["asset"].as_str().is_some() && m["manifestCid"].as_str().map(crate::arcade::cid_ok).unwrap_or(false)).collect();
    Some((door, keys, mine))
}

/// 건네받은 창구들(공개키, 비밀) — auto_deliver_door::run 이 같이 돈다. 해제된 판매자 것은 keeper-state 에서 빠진다.
pub fn handed_doors() -> Vec<(String, [u8; 32])> {
    let mut out = Vec::new();
    for d in read_json(STATE).and_then(|v| v["doors"].as_array().cloned()).unwrap_or_default() {
        let Some(p) = d["seller"].as_str() else { continue };
        if !hex64(p) { continue; }
        let Ok(Some(mut h)) = crate::lockkey::get_named_key(&format!("door.{p}")) else { continue };
        if let Ok(b) = hex::decode(&h) { if b.len() == 32 { let mut k = [0u8; 32]; k.copy_from_slice(&b); out.push((p.to_string(), k)); } }
        crate::words::wipe(&mut h);
    }
    out
}
/// 건네받은 매니페스트 곡(화면 엔진의 mine 에 더한다).
pub fn handed_mine() -> Vec<Value> {
    read_json(STATE).and_then(|v| v["doors"].as_array().cloned()).unwrap_or_default().into_iter().flat_map(|d| d["mine"].as_array().cloned().unwrap_or_default()).collect()
}

fn settings() -> (bool, u64) {
    let v = read_json(SETTINGS).unwrap_or(json!({}));
    (v["help"].as_bool().unwrap_or(false), v["capMb"].as_u64().unwrap_or(DEFAULT_CAP_MB).clamp(100, 200_000))
}

/// 화면: 이 컴퓨터 보관 번호 · 돕기 켜짐 · 상한 · 지금 보관 중인 목록.
#[tauri::command(async)]
pub fn keeper_state() -> Result<Value, String> {
    let sk = crate::wallet_link::keeper_secret()?;
    let (help, cap) = settings();
    let st = read_json(STATE).unwrap_or(json!({}));
    Ok(json!({ "me": crate::wallet_link::pubkey_of(&sk)?, "help": help, "capMb": cap,
        "sellers": st["sellers"], "helping": st["helping"], "bytes": st["bytes"], "at": st["at"], "doors": st["doors"].as_array().map(|a| a.iter().map(|d| d["seller"].clone()).collect::<Vec<_>>()) }))
}
/// 돕기 켜기·끄기(기본 꺼짐 · 저절로 켜지지 않는다) · 용량 상한(MB).
#[tauri::command(async)]
pub fn keeper_settings_set(help: bool, cap_mb: u64) -> Result<Value, String> {
    write_json(SETTINGS, &json!({ "help": help, "capMb": cap_mb.clamp(100, 200_000) }))?;
    keeper_state()
}

/// 한 바퀴(arcade_keep 처럼 주기적으로): 목록 읽기 → 붙잡기 → 내주기 → 꾸러미 → 신호.
pub async fn tick() -> Result<Value, String> {
    let sk = crate::wallet_link::keeper_secret()?;
    tick_with(&sk, true).await
}
/// 시험(regtest 하네스)은 보관 번호 비밀을 직접 주고 IPFS 붙잡기는 건너뛴다(kubo 없음).
pub async fn tick_with(sk: &[u8; 32], pin: bool) -> Result<Value, String> {
    let sk = *sk;
    let me = crate::wallet_link::pubkey_of(&sk)?;
    let t = now();
    let (help, cap_mb) = settings();
    let mine_door = crate::arcade_listing::nostr_key().ok().and_then(|k| crate::wallet_link::pubkey_of(&k).ok());
    let designated = latest(crate::nostrpub::nostr_query_tag(vec![LIST_KIND], "p".into(), vec![me.clone()], 50).await.unwrap_or_default()
        .iter().filter_map(|e| read_list(e, &me, t)).collect());
    let helping = if help {
        latest(crate::nostrpub::nostr_query_tag(vec![LIST_KIND], "t".into(), vec![TAG.into()], 100).await.unwrap_or_default().iter().filter_map(|e| read_list(e, "", t)).collect())
    } else { vec![] };
    let (d, h, used) = plan(&designated, &helping, help, cap_mb * 1_000_000, mine_door.as_deref());
    let mut pinned = 0usize;
    for c in d.iter().chain(h.iter().map(|(c, _)| c)).take(if pin { 200 } else { 0 }) {
        if tokio::time::timeout(std::time::Duration::from_secs(60), crate::ipfs::pin_add(c.clone())).await.ok().and_then(|r| r.ok()).is_some() { pinned += 1; }
    }
    crate::arcade_gw::set_kept_files(&d.iter().cloned().chain(h.iter().map(|(c, _)| c.clone())).collect());
    // 꾸러미: 내가 deliver 인 판매자만
    let mut doors = Vec::new();
    let deliver: Vec<&KeptList> = designated.iter().filter(|l| l.role == "deliver").collect();
    if !deliver.is_empty() {
        let evs = crate::nostrpub::nostr_query_tag(vec![BUNDLE_KIND], "p".into(), vec![me.clone()], 20).await.unwrap_or_default();
        for l in &deliver {
            let newest = evs.iter().filter(|e| e["pubkey"].as_str() == Some(l.seller.as_str())).max_by_key(|e| e["created_at"].as_i64().unwrap_or(0));
            let Some((mut door, keys, mine)) = newest.and_then(|e| open_bundle(&sk, e, l)) else { continue };
            let _ = crate::lockkey::put_named_key(&format!("door.{}", l.seller), &door);
            crate::words::wipe(&mut door);
            for (n, k) in keys { let _ = crate::lockkey::put_named_key(&n, &k); }
            doors.push(json!({ "seller": l.seller, "mine": mine }));
        }
    }
    let gw = crate::arcade_gw::outside_origin_for_listing().await;
    let delivered_today = crate::auto_deliver::delivered_since(t - 86_400);
    let mut beats = 0;
    for l in &designated {
        let kept = l.files.iter().filter(|(c, _)| d.contains(c)).count();
        let bytes: u64 = l.files.iter().filter(|(c, _)| d.contains(c)).map(|(_, n)| n).sum();
        if let Ok(ev) = beat_event(&sk, &l.seller, &l.role, gw.as_deref(), kept, bytes, if l.role == "deliver" { delivered_today } else { 0 }, t, &[]) {
            if crate::nostrpub::nostr_publish(ev).await.is_ok() { beats += 1; }
        }
    }
    let mut by_seller: std::collections::BTreeMap<String, Vec<String>> = Default::default();
    for (c, s) in &h { by_seller.entry(s.clone()).or_default().push(c.clone()); }
    for (s, cids) in &by_seller {
        let bytes: u64 = helping.iter().filter(|l| &l.seller == s).flat_map(|l| l.files.iter()).filter(|(c, _)| cids.contains(c)).map(|(_, n)| n).sum();
        if let Ok(ev) = beat_event(&sk, s, "help", gw.as_deref(), cids.len(), bytes, 0, t, cids) { if crate::nostrpub::nostr_publish(ev).await.is_ok() { beats += 1; } }
    }
    let sellers: Vec<Value> = designated.iter().map(|l| json!({ "seller": l.seller, "role": l.role, "files": l.files.len(), "kept": l.files.iter().filter(|(c, _)| d.contains(c)).count() })).collect();
    let state = json!({ "at": t, "bytes": used, "sellers": sellers, "helping": by_seller.iter().map(|(s, c)| json!({ "seller": s, "files": c.len() })).collect::<Vec<_>>(), "doors": doors });
    write_json(STATE, &state)?;
    Ok(json!({ "designated": designated.len(), "kept": d.len(), "helped": h.len(), "pinned": pinned, "beats": beats, "doors": state["doors"].as_array().map(|a| a.len()).unwrap_or(0) }))
}

/* ── 판매 창구 쪽: 폰이 서명한 지정 → 지정 글(31409) · 꾸러미(31411) ─────────────── */
const DESIGNATION: &str = "keeper-designation.json";

/// 폰이 보낸 지정(서명 확인은 wallet_link). 모양: { v:1, linkId, entries:[{pub, role, label?}], confirmDeliver, at }.
/// deliver 는 confirmDeliver 가 있을 때만(폰이 「내 컴퓨터만」을 이미 거른다 — 폰에 연결된 컴퓨터 = 내 지갑이 있는 컴퓨터).
pub fn accept_designation(b: &Value, me: &str) -> Result<(), String> {
    let entries = b["entries"].as_array().ok_or("entries")?;
    if b["v"].as_i64() != Some(1) || entries.len() > 16 || b["at"].as_i64().unwrap_or(0) < 1 { return Err("shape".into()); }
    let confirm = b["confirmDeliver"].as_bool().unwrap_or(false);
    // 폰은 연결된 모든 컴퓨터에 같은 지정을 보낸다 — 받는 컴퓨터는 자기 번호를 뺀다(자기 창구를 자기가 보관하지 않게).
    let mut out = Vec::new();
    for e in entries {
        let (Some(p), Some(r)) = (e["pub"].as_str(), e["role"].as_str()) else { return Err("entry".into()) };
        if !hex64(p) || !(r == "keep" || (r == "deliver" && confirm)) { return Err("entry".into()); }
        if p == me { continue; }
        out.push(json!({ "pub": p, "role": r, "label": e["label"].as_str().map(|l| l.chars().take(40).collect::<String>()) }));
    }
    let prev = read_json(DESIGNATION).unwrap_or(json!({}));
    if prev["at"].as_i64().unwrap_or(0) > b["at"].as_i64().unwrap_or(0) { return Ok(()); }   // 옛 지정은 무시
    write_json(DESIGNATION, &json!({ "entries": out, "at": b["at"], "published": null }))
}

/// 지정 글 본문(core buildKeeperList 와 같은 칸 순서).
pub fn list_event(door: &[u8; 32], entries: &[Value], files: &[(String, u64)], at: i64) -> Result<Value, String> {
    let seller = crate::wallet_link::pubkey_of(door)?;
    let keepers: Vec<Value> = entries.iter().map(|e| { let mut k = json!({ "pub": e["pub"], "role": e["role"] }); if let Some(l) = e["label"].as_str() { k["label"] = json!(l); } k }).collect();
    let mut c = json!({ "v": 1, "seller": seller, "keepers": keepers });
    if !files.is_empty() { c["files"] = json!(files.iter().take(500).map(|(cid, n)| json!({ "cid": cid, "size": n })).collect::<Vec<_>>()); }
    c["at"] = json!(at);
    let mut tags = vec![json!(["d", LIST_D]), json!(["t", TAG])];
    for e in entries { tags.push(json!(["p", e["pub"]])); }
    crate::shopkey::sign_with(door, LIST_KIND, Value::Array(tags), &c.to_string(), at)
}
/// 꾸러미(내 창구 열쇠 + 상품 열쇠들 + 매니페스트 곡) — 받는 컴퓨터 번호로 잠금.
pub fn bundle_event(door: &[u8; 32], keeper: &str, keys: &[(String, String)], mine: &[Value], at: i64) -> Result<Value, String> {
    let mut k = serde_json::Map::new();
    for (n, h) in keys { k.insert(n.clone(), json!(h)); }
    let mut body = json!({ "v": 1, "door": hex::encode(door), "keys": k });
    if !mine.is_empty() { body["mine"] = json!(mine.iter().take(500).collect::<Vec<_>>()); }
    body["at"] = json!(at);
    let ck = crate::wallet_link::conv_key(door, keeper).ok_or("keeper")?;
    let mut text = body.to_string();
    let content = crate::wallet_link::nip44_encrypt(&text, &ck, crate::wallet_link::random32()).ok_or("seal");
    crate::words::wipe(&mut text);
    crate::shopkey::sign_with(door, BUNDLE_KIND, json!([["d", format!("bundle:{keeper}")], ["p", keeper]]), &content?, at)
}

/// 판매 창구 바퀴가 부른다: 지정이 있으면 지정 글을(바뀌었거나 6시간 지났으면) 올리고, deliver 컴퓨터에 꾸러미를 건넨다.
/// files = 지금 내주는 잠긴 파일(cid·크기) · mine = 매니페스트 곡.
#[tauri::command]
pub async fn keeper_designation_publish(files: Vec<Value>, mine: Vec<Value>) -> Result<Value, String> {
    let Some(mut d) = read_json(DESIGNATION) else { return Ok(json!({ "published": false })) };
    let entries = d["entries"].as_array().cloned().unwrap_or_default();
    let door = crate::arcade_listing::nostr_key()?;
    let files: Vec<(String, u64)> = files.iter().filter_map(|f| Some((f["cid"].as_str().filter(|c| crate::arcade::cid_ok(c))?.to_string(), f["size"].as_u64().filter(|n| *n > 0)?))).collect();
    let mine: Vec<Value> = mine.into_iter().filter(|m| m["asset"].as_str().is_some() && m["manifestCid"].as_str().map(crate::arcade::cid_ok).unwrap_or(false)).collect();
    let sig = hex::encode(sha2::Sha256::digest(serde_json::to_vec(&json!([entries, files, mine])).unwrap_or_default()));
    let t = now();
    if d["published"]["sig"].as_str() == Some(sig.as_str()) && t - d["published"]["at"].as_i64().unwrap_or(0) < 6 * 3600 { return Ok(json!({ "published": false, "same": true })); }
    crate::nostrpub::nostr_publish(list_event(&door, &entries, &files, t)?).await?;
    let mut bundles = 0;
    let deliver: Vec<&str> = entries.iter().filter(|e| e["role"].as_str() == Some("deliver")).filter_map(|e| e["pub"].as_str()).collect();
    if !deliver.is_empty() {
        let mut keys = crate::lockkey::all_sale_keys();
        for k in &deliver { if crate::nostrpub::nostr_publish(bundle_event(&door, k, &keys, &mine, t)?).await.is_ok() { bundles += 1; } }
        for (_, h) in keys.iter_mut() { crate::words::wipe(h); }
    }
    d["published"] = json!({ "sig": sig, "at": t });
    write_json(DESIGNATION, &d)?;
    Ok(json!({ "published": true, "keepers": entries.len(), "files": files.len(), "bundles": bundles }))
}
use sha2::Digest;

#[cfg(test)]
mod tests {
    use super::*;
    fn key(b: u8) -> [u8; 32] { [b; 32] }
    fn list_ev(door: &[u8; 32], keepers: Value, files: Value, at: i64) -> Value {
        let seller = crate::wallet_link::pubkey_of(door).unwrap();
        let c = json!({ "v": 1, "seller": seller, "keepers": keepers, "files": files, "at": at });
        crate::shopkey::sign_with(door, LIST_KIND, json!([["d", LIST_D], ["t", TAG]]), &c.to_string(), at).unwrap()
    }
    const A: &str = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
    const B: &str = "QmT78zSuBmuS4z925WZfrqQ1qHaJ56DQaTfyMUF7F8ff5o";

    #[test]
    fn 지정_목록에서_내_역할과_파일을_읽는다() {
        let door = key(3); let me = crate::wallet_link::pubkey_of(&key(4)).unwrap();
        let ev = list_ev(&door, json!([{ "pub": me, "role": "keep" }]), json!([{ "cid": A, "size": 500 }]), 1_800_000_000);
        let l = read_list(&ev, &me, 1_800_000_100).unwrap();
        assert_eq!((l.role.as_str(), l.files.clone()), ("keep", vec![(A.to_string(), 500)]));
        assert!(read_list(&ev, &crate::wallet_link::pubkey_of(&key(5)).unwrap(), 1_800_000_100).is_none(), "목록 밖");
        let mut bad = ev.clone(); bad["content"] = json!(ev["content"].as_str().unwrap().replace("500", "501"));
        assert!(read_list(&bad, &me, 1_800_000_100).is_none(), "서명 깨짐");
        assert_eq!(read_list(&ev, "", 1_800_000_100).unwrap().role, "help");
    }
    #[test]
    fn 상한_안에서_지정_먼저_돕기는_켰을_때만() {
        let l = |s: &str, f: Vec<(&str, u64)>, at| KeptList { seller: s.into(), role: "keep".into(), files: f.into_iter().map(|(c, n)| (c.into(), n)).collect(), at };
        let d = vec![l("aa", vec![(A, 600)], 1)];
        let h = vec![l("bb", vec![(B, 300)], 1)];
        assert_eq!(plan(&d, &h, false, 1000, None), (vec![A.to_string()], vec![], 600));
        assert_eq!(plan(&d, &h, true, 1000, None), (vec![A.to_string()], vec![(B.to_string(), "bb".to_string())], 900));
        assert_eq!(plan(&d, &h, true, 800, None).1, vec![], "상한 넘으면 돕기 안 함");
        assert_eq!(plan(&[], &h, true, 1000, Some("bb")).1, vec![], "내 것은 돕기에서 뺌");
        assert_eq!(latest(vec![l("aa", vec![], 1), l("aa", vec![(A, 1)], 5)])[0].at, 5);
    }
    #[test]
    fn 꾸러미는_deliver_인_내_컴퓨터만_연다() {
        let door = key(7); let seller = crate::wallet_link::pubkey_of(&door).unwrap();
        let me_sk = key(8); let me = crate::wallet_link::pubkey_of(&me_sk).unwrap();
        let body = json!({ "v": 1, "door": hex::encode(door), "keys": { "s.RV.M.SONG": "ab".repeat(32) }, "mine": [{ "asset": "RV.M.SONG", "title": "밤", "manifestCid": A }], "at": 1 });
        let ck = crate::wallet_link::conv_key(&door, &me).unwrap();
        let content = crate::wallet_link::nip44_encrypt(&body.to_string(), &ck, [9; 32]).unwrap();
        let ev = crate::shopkey::sign_with(&door, BUNDLE_KIND, json!([["d", format!("bundle:{me}")], ["p", me]]), &content, 1).unwrap();
        let deliver = KeptList { seller: seller.clone(), role: "deliver".into(), files: vec![], at: 1 };
        let (d, keys, mine) = open_bundle(&me_sk, &ev, &deliver).unwrap();
        assert_eq!((d, keys, mine.len()), (hex::encode(door), vec![("s.RV.M.SONG".to_string(), "ab".repeat(32))], 1));
        assert!(open_bundle(&me_sk, &ev, &KeptList { role: "keep".into(), ..deliver.clone() }).is_none(), "보관만이면 안 엶");
        assert!(open_bundle(&key(9), &ev, &deliver).is_none(), "남의 컴퓨터는 못 엶");
        let b = beat_event(&me_sk, &seller, "keep", Some("https://kiosk.example"), 1, 500, 0, 2, &[]).unwrap();
        assert!(crate::relay::verify(&b));
        // 판매 창구가 만든 꾸러미·지정 글을 받는 쪽이 그대로 읽는다
        let ev2 = bundle_event(&door, &me, &[("s.RV.M.SONG".into(), "cd".repeat(32))], &[], 3).unwrap();
        assert_eq!(open_bundle(&me_sk, &ev2, &deliver).unwrap().1, vec![("s.RV.M.SONG".to_string(), "cd".repeat(32))]);
        let le = list_event(&door, &[json!({ "pub": me, "role": "deliver", "label": "집 맥" })], &[(A.to_string(), 10)], 1_800_000_000).unwrap();
        let l = read_list(&le, &me, 1_800_000_000).unwrap();
        assert_eq!((l.role.as_str(), l.files.len()), ("deliver", 1));
    }
    #[test]
    fn 폰_지정은_두번째_확인_없이는_자동_전달이_안_된다() {
        let p = "ab".repeat(32);
        assert!(accept_designation(&json!({ "v": 1, "linkId": "x", "entries": [{ "pub": p, "role": "deliver" }], "confirmDeliver": false, "at": 5 }), "").is_err());
    }
}
