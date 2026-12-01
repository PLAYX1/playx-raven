//! **라비+ 바로 결제**(11-30 대표: 「데스크탑에서 버튼 누르면 바로 작동」 — 주소 복사·수량 맞추기 없이).
//!
//! 서버는 운영 중인 Supabase 함수 `ravi-plus`(원본 release-site/supabase/ravi-plus/index.ts). 여기서는 **읽고 따르기만** 한다:
//! - `/open {pubkey}`            서명 없이 「이 이야기 이름에게 열려 있나」 참/거짓.
//! - `/start {event}`            이야기 열쇠로 서명한 kind 27235(u = [`START_URL`], method POST, 5분 안, 작업 증명 16비트) → `rvp_…` 열쇠 + 요금제.
//! - `/status`                   Bearer 열쇠 → 요금제(plan·until·rvnPay).
//! - `/rvn/quote`                Bearer 열쇠 → 판매 계정 새 주소 + 15분 견적(3분 넘게 남은 견적은 그대로 돌려준다).
//! - `/rvn/check {id}`           Bearer 열쇠 → 두 체인 출처 대조 → waiting·seen·short·paid.
//!
//! ## 🔴 지키는 것
//! - **돈은 여기서 보내지 않는다.** 보내기는 화면이 기존 지갑 보내기 명령(잠금·암호 확인·payout_guard 그대로)으로만 한다.
//! - 라비+ 열쇠(`rvp_…`)는 이 파일 밖(화면)으로 나가지 않는다. 0600 파일에 이야기 이름(pubkey)과 함께 둔다 —
//!   이야기 열쇠가 바뀌면 옛 열쇠는 쓰지 않는다.
//! - `/start` 는 **사람이 단추를 눌렀을 때만** 부른다. 서버는 이야기 이름 하나에 열쇠 하나라서, 같은 이름을 쓰는
//!   폰의 열쇠가 새것으로 바뀐다(폰은 다시 깨우면 된다). 앱이 켜질 때 저절로 부르지 않는다.
//! - 서버 주소는 고정 두 개뿐([`DIRECT`] 로 보내고, 서명 `u` 태그는 서버가 맞춰 보는 정본 [`START_URL`]). 리다이렉트 안 따라감.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Duration;

/// 폰 앱과 같은 길: Supabase 함수로 바로 간다.
pub const DIRECT: &str = "https://mygroanhychotipukfzt.supabase.co/functions/v1/ravi-plus";
/// 서명 요청의 `u` 태그 — 서버가 이 값과 맞춰 본다(어느 길로 보내든 같다).
pub const START_URL: &str = "https://ravenvault.ex.erci.se/api/ravi-plus/start";
pub const POW_BITS: u32 = 16;
const MAX_BODY: usize = 200_000;

fn now_secs() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// NIP-01 id: `[0, pubkey, created_at, kind, tags, content]` 공백 없는 JSON 의 SHA-256(shopkey::sign_with 와 같은 방식).
pub fn event_id(pubkey: &str, created_at: i64, kind: i64, tags: &Value, content: &str) -> [u8; 32] {
    let pre = serde_json::to_string(&json!([0, pubkey, created_at, kind, tags, content])).unwrap_or_default();
    Sha256::digest(pre.as_bytes()).into()
}

/// NIP-13: 앞자리 0 비트 수.
pub fn leading_zero_bits(id: &[u8; 32]) -> u32 {
    let mut bits = 0;
    for b in id {
        if *b == 0 {
            bits += 8;
            continue;
        }
        bits += b.leading_zeros();
        break;
    }
    bits
}

/// 열쇠 발급 요청(서버 `start` 계약): kind 27235 · u · method · nonce(작업 증명) · content `{"op":"start"}`.
/// 번호(nonce)는 해시만으로 찾고, 맞는 것 하나만 서명한다.
pub fn start_event(sk: &[u8; 32], now: i64, bits: u32) -> Result<Value, String> {
    let pk = crate::shopkey::pubkey_of(sk)?;
    let content = json!({ "op": "start" }).to_string();
    for n in 0u64..8_000_000 {
        let tags = json!([["u", START_URL], ["method", "POST"], ["nonce", n.to_string(), bits.to_string()]]);
        if leading_zero_bits(&event_id(&pk, now, 27235, &tags, &content)) >= bits {
            let ev = crate::shopkey::sign_with(sk, 27235, tags, &content, now)?;
            return Ok(ev);
        }
    }
    Err("잠시 뒤 다시 해 주세요.".into())
}

/// 서버 오류 말 → 사람 말(폰 phone/ravi/plus.ts MESSAGES 와 같은 뜻).
pub fn message_for(code: &str) -> &'static str {
    match code {
        "pow" => "컴퓨터 시계를 확인하고 다시 해 주세요.",
        "bad-signature" => "서명을 확인하지 못했어요. 컴퓨터 시계를 확인해 주세요.",
        "replay" => "잠시 뒤 다시 해 주세요.",
        "closed" => "라비+ RVN 결제는 아직 시험 중이에요. 곧 열려요.",
        "rate" => "지금 RVN 시세를 읽지 못했어요. 잠시 뒤 다시 해 주세요.",
        "addresses-full" => "지금은 RVN 결제를 받을 수 없어요. 잠시 뒤 다시 해 주세요.",
        "busy" => "잠시 뒤 다시 해 주세요.",
        "order" => "이 주문을 찾지 못했어요.",
        "auth" => "라비+를 다시 시작해 주세요.",
        "xpub-changed" | "unavailable" => "라비+ 서버가 잠시 쉬고 있어요. 잠시 뒤 다시 해 주세요.",
        _ => "라비+ 서버에 닿지 못했어요. 잠시 뒤 다시 해 주세요.",
    }
}

fn error_code(v: &Value) -> String {
    match v.get("error") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Object(o)) => o.get("message").and_then(Value::as_str).unwrap_or("").to_string(),
        _ => String::new(),
    }
}

/* ── 열쇠 파일 ───────────────────────────────────────────────────── */

fn token_file() -> std::path::PathBuf {
    crate::paths::app_file("raviplus-token.json")
}

pub fn is_token(s: &str) -> bool {
    s.starts_with("rvp_") && (44..=64).contains(&s.len()) && s[4..].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// 저장된 열쇠 — 지금 이야기 이름의 것일 때만.
fn saved_token(pubkey: &str) -> Option<String> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(token_file()).ok()?).ok()?;
    let token = v.get("token")?.as_str()?;
    (v.get("pubkey")?.as_str()? == pubkey && is_token(token)).then(|| token.to_string())
}

fn save_token(pubkey: &str, token: &str) -> Result<(), String> {
    let body = json!({ "pubkey": pubkey, "token": token }).to_string();
    crate::payout_guard::atomic_write(&token_file(), body.as_bytes())
}

fn drop_token() {
    let _ = std::fs::remove_file(token_file());
}

/* ── 서버 부르기 ─────────────────────────────────────────────────── */

async fn post(path: &str, token: Option<&str>, body: &Value) -> Result<(u16, Value), String> {
    post_with(path, token, body, Duration::from_secs(20)).await
}

async fn post_with(path: &str, token: Option<&str>, body: &Value, timeout: Duration) -> Result<(u16, Value), String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .map_err(|_| "연결을 준비하지 못했어요.".to_string())?;
    let mut req = client.post(format!("{DIRECT}/{path}")).header("content-type", "application/json").body(body.to_string());
    if let Some(t) = token {
        req = req.header("authorization", format!("Bearer {t}"));
    }
    let r = req.send().await.map_err(|_| message_for("").to_string())?;
    let status = r.status().as_u16();
    let bytes = r.bytes().await.map_err(|_| message_for("").to_string())?;
    if bytes.len() > MAX_BODY {
        return Err(message_for("").into());
    }
    Ok((status, serde_json::from_slice(&bytes).unwrap_or(Value::Null)))
}

/// 이 컴퓨터의 이야기 열쇠(없으면 만들지 않는다 — 라비+는 이야기 이름이 있는 사람만).
fn talk_key() -> Result<([u8; 32], String), String> {
    let (sk, _, _) = crate::talk::key_on_disk().ok_or("이야기 이름이 아직 없어요. 이야기 화면을 한 번 열어 주세요.")?;
    let pk = crate::shopkey::pubkey_of(&sk)?;
    Ok((sk, pk))
}

/// 열쇠 받기(서명 + 작업 증명). 받은 요금제도 함께 돌려준다.
async fn start(sk: &[u8; 32], pk: &str) -> Result<(String, Value), String> {
    let sk = *sk;
    let event = tauri::async_runtime::spawn_blocking(move || start_event(&sk, now_secs(), POW_BITS))
        .await
        .map_err(|_| message_for("busy").to_string())??;
    let (status, v) = post("start", None, &json!({ "event": event })).await?;
    let token = v.get("token").and_then(Value::as_str).unwrap_or("");
    if status != 200 || !is_token(token) {
        return Err(message_for(&error_code(&v)).into());
    }
    save_token(pk, token)?;
    let mut plan = v.clone();
    if let Some(o) = plan.as_object_mut() {
        o.remove("token");
    }
    Ok((token.to_string(), plan))
}

/// 열쇠로 부르고, 열쇠가 죽었으면(401) `renew`(= 사람이 누른 길)일 때만 한 번 다시 받아 다시 부른다.
/// 20초 확인 바퀴는 renew 없이 부른다 — 같은 이야기 이름을 쓰는 폰의 열쇠를 저절로 밀어내지 않게.
async fn call_with_token(path: &str, body: &Value, renew: bool) -> Result<Value, String> {
    let (sk, pk) = talk_key()?;
    let mut token = match saved_token(&pk) {
        Some(t) => t,
        None if renew => start(&sk, &pk).await?.0,
        None => return Err(message_for("auth").into()),
    };
    for attempt in 0..2 {
        let (status, v) = post(path, Some(&token), body).await?;
        if status == 200 {
            return Ok(v);
        }
        if status == 401 && !renew {
            drop_token();
            return Err(message_for("auth").into());
        }
        if status == 401 && attempt == 0 {
            drop_token();
            token = start(&sk, &pk).await?.0;
            continue;
        }
        return Err(message_for(&error_code(&v)).into());
    }
    Err(message_for("").into())
}

/// 지금 상태(앱이 켜질 때·화면을 열 때). **서명·열쇠 발급은 하지 않는다.**
/// - 열쇠가 있으면 `/status` → `{ ready, connected: true, status }`
/// - 없으면 `/open` → `{ ready, connected: false, open }`
#[tauri::command]
pub async fn ravi_plus_state() -> Result<Value, String> {
    let Ok((_, pk)) = talk_key() else { return Ok(json!({ "ready": false })) };
    if let Some(token) = saved_token(&pk) {
        let (status, v) = post("status", Some(&token), &json!({})).await?;
        if status == 200 {
            return Ok(json!({ "ready": true, "connected": true, "status": v }));
        }
        if status == 401 {
            drop_token();
        } else {
            return Err(message_for(&error_code(&v)).into());
        }
    }
    let (status, v) = post("open", None, &json!({ "pubkey": pk })).await?;
    if status != 200 {
        return Err(message_for(&error_code(&v)).into());
    }
    Ok(json!({ "ready": true, "connected": false, "open": v.get("open").and_then(Value::as_bool).unwrap_or(false) }))
}

/// 한 달 견적. 열쇠가 없으면 이때(사람이 단추를 누른 때) 받는다. 이미 플러스면 견적을 받지 않고 상태만 돌려준다.
#[tauri::command]
pub async fn ravi_plus_quote() -> Result<Value, String> {
    let (sk, pk) = talk_key()?;
    if saved_token(&pk).is_none() {
        let (_, plan) = start(&sk, &pk).await?;
        if plan.get("plan").and_then(Value::as_str) == Some("plus") {
            return Ok(json!({ "plus": true, "status": plan }));
        }
    }
    let order = call_with_token("rvn/quote", &json!({}), true).await?;
    Ok(json!({ "order": order }))
}

/// 들어온 돈 확인(서버가 두 체인 출처로 대조). 다 되면 요금제 필드도 함께 온다.
/// `renew` = 사람이 「다시 확인」을 눌렀을 때만 참(열쇠가 죽었으면 그때만 다시 받는다).
#[tauri::command]
pub async fn ravi_plus_check(id: String, renew: Option<bool>, txid: Option<String>) -> Result<Value, String> {
    call_with_token("rvn/check", &check_body(&id, txid.as_deref())?, renew.unwrap_or(false)).await
}

/// rvn/check 몸통. txid(보낸 거래 번호 64자 hex)는 힌트일 뿐 — 모양이 틀리면 빼고 보낸다(서버가 두 출처로 대조한다).
fn check_body(id: &str, txid: Option<&str>) -> Result<Value, String> {
    let ok = id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-');
    if !ok {
        return Err(message_for("order").into());
    }
    let mut body = json!({ "id": id.to_ascii_lowercase() });
    if let Some(t) = txid.map(|t| t.to_ascii_lowercase()) {
        if t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit()) {
            body["txid"] = Value::String(t);
        }
    }
    Ok(body)
}

/* ── 라비 대화(12-01) ────────────────────────────────────────────────
   폰·웹과 같은 길: 라비+ 서버의 OpenAI 방식 `/v1/chat/completions`(Bearer rvp_…, model `ravi-plus` = 대화 1칸).
   서버 한도(index.ts chat()): 메시지 15개까지 · system 12,000자 · 사람 말 한 개 4,000자 · 사람 말 합계 10,000자 ·
   몸통 40,000바이트. 서버는 이어지는 사람 말을 「\n\n」으로 붙이므로, 긴 입력은 줄 경계에서 나눠 여러 개로 보낸다.
   🔴 열쇠는 이 파일 밖으로 나가지 않는다. 실패는 `[RAVIPLUS] 코드` 한 줄만 돌려준다(서버 원문·열쇠 없음). */

/// 화면·ai.rs 가 라비+ 길을 고를 때 쓰는 제공자 이름.
pub const PROVIDER: &str = "raviplus";
pub const CHAT_MODEL: &str = "ravi-plus";
const CHAT_SYSTEM_MAX: usize = 12_000;
const CHAT_PART_MAX: usize = 4_000;
const CHAT_TALK_MAX: usize = 10_000;
const CHAT_MESSAGES_MAX: usize = 15;
const CHAT_BODY_MAX: usize = 39_000; // 서버 MAX_BODY 40,000 바이트보다 조금 아래
/// 대화 오류 꼬리표 — ravi_agent::ai_failure 가 이것만 보고 고정 문구로 바꾼다.
pub const FAIL_TAG: &str = "[RAVIPLUS]";
pub fn chat_error(code: &str) -> String {
    let code = match code {
        "auth" | "closed" | "limit" | "plus-only" | "busy" | "too-long" | "secret" | "messages" | "ai" | "empty" | "unavailable" | "offline" => code,
        _ => "unavailable",
    };
    format!("{FAIL_TAG} {code}")
}
/// 본인 열쇠로 넘겨도 되는 실패인가. 질문 자체가 문제(비밀·너무 김)면 다른 곳에 보내지 않는다.
pub fn chat_error_falls_back(e: &str) -> bool {
    e.starts_with(FAIL_TAG) && !["secret", "too-long", "messages"].iter().any(|c| e.ends_with(c))
}

/// 이 컴퓨터에 지금 이야기 이름의 라비+ 열쇠가 있나(네트워크 없음 · 열쇠는 돌려주지 않는다).
pub fn connected() -> bool {
    talk_key().ok().and_then(|(_, pk)| saved_token(&pk)).is_some()
}

/// 화면이 「라비+ 로 대화할 수 있나」를 묻는다. 참/거짓만.
#[tauri::command(async)]
pub fn ravi_plus_ready() -> bool {
    connected()
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// 긴 입력을 서버 한도(사람 말 한 개 4,000자, JS 글자 수 = UTF-16) 안 조각으로. 줄 경계를 먼저 찾는다.
pub fn split_parts(input: &str, max: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = input;
    while utf16_len(rest) > max {
        // max 단위 안에 들어가는 마지막 바이트 위치
        let mut units = 0;
        let mut cut = 0;
        for (i, c) in rest.char_indices() {
            if units + c.len_utf16() > max { break; }
            units += c.len_utf16();
            cut = i + c.len_utf8();
        }
        let at = rest[..cut].rfind('\n').filter(|&n| n > 0).map(|n| n + 1).unwrap_or(cut);
        out.push(rest[..at].to_string());
        rest = &rest[at..];
    }
    if !rest.is_empty() { out.push(rest.to_string()); }
    out.retain(|p| !p.trim().is_empty());
    out
}

/// 서버 계약대로 몸통을 만든다. 한도를 넘으면 보내지 않는다(칸을 쓰지 않게).
pub fn chat_body(system: &str, input: &str) -> Result<Value, String> {
    if utf16_len(system) > CHAT_SYSTEM_MAX || utf16_len(input) > CHAT_TALK_MAX || input.trim().is_empty() {
        return Err(chat_error(if input.trim().is_empty() { "messages" } else { "too-long" }));
    }
    let parts = split_parts(input, CHAT_PART_MAX);
    if parts.is_empty() || parts.len() + 1 > CHAT_MESSAGES_MAX {
        return Err(chat_error("too-long"));
    }
    let mut messages = vec![json!({ "role": "system", "content": system })];
    messages.extend(parts.iter().map(|p| json!({ "role": "user", "content": p })));
    let body = json!({ "model": CHAT_MODEL, "messages": messages });
    if body.to_string().len() > CHAT_BODY_MAX {
        return Err(chat_error("too-long"));
    }
    Ok(body)
}

/// 서버 답 → 글 또는 꼬리표 오류. 상태 코드와 `error.message` 코드만 본다(원문은 버린다).
pub fn chat_reply(status: u16, v: &Value) -> Result<String, String> {
    if status == 200 {
        let mut text = v.pointer("/choices/0/message/content").and_then(Value::as_str).unwrap_or("").trim().to_string();
        // 라비 JSON 한 줄을 ```json … ``` 으로 감싸 오는 일이 있다 — 울타리만 벗긴다(안의 글은 그대로).
        if let Some(inner) = text.strip_prefix("```").and_then(|t| t.strip_suffix("```")) {
            text = inner.trim_start_matches("json").trim().to_string();
        }
        return if text.is_empty() { Err(chat_error("empty")) } else { Ok(text) };
    }
    let code = error_code(v);
    Err(chat_error(match (status, code.as_str()) {
        (401, _) => "auth",
        (403, _) => "closed",
        (413, _) => "too-long",
        (429, "busy") => "busy",
        (429, "plus-only") => "plus-only",
        (429, _) => "limit",
        (_, c) => c,
    }))
}

/// 라비+ 로 한 번 묻는다. 열쇠가 없거나 죽었으면 다시 받지 않는다(같은 이야기 이름을 쓰는 폰 열쇠를 밀어내지 않게 —
/// 다시 깨우기는 라비+ 화면에서 사람이 누른다).
pub async fn chat(system: &str, input: &str, timeout: Duration) -> Result<String, String> {
    let (_, pk) = talk_key().map_err(|_| chat_error("auth"))?;
    let token = saved_token(&pk).ok_or_else(|| chat_error("auth"))?;
    let body = chat_body(system, input)?;
    let (status, v) = post_with("v1/chat/completions", Some(&token), &body, timeout).await.map_err(|_| chat_error("offline"))?;
    chat_reply(status, &v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sk(b: u8) -> [u8; 32] {
        let mut k = [0u8; 32];
        k[31] = b.max(1);
        k
    }

    #[test]
    fn check_body_passes_only_valid_txid() {
        let id = "0f8a2c1e-5b7d-4c3a-9e21-6d4b8a7c1f00";
        let tx = "AB".repeat(32);
        assert_eq!(check_body(id, Some(&tx)).unwrap(), json!({ "id": id, "txid": "ab".repeat(32) }));
        assert_eq!(check_body(id, Some("zz")).unwrap(), json!({ "id": id }));
        assert_eq!(check_body(id, None).unwrap(), json!({ "id": id }));
        assert!(check_body("nope", Some(&tx)).is_err());
    }

    #[test]
    fn start_event_matches_server_contract() {
        let now = 1_790_000_000;
        let ev = start_event(&sk(7), now, POW_BITS).unwrap();
        assert_eq!(ev["kind"], 27235);
        assert_eq!(ev["created_at"], now);
        assert_eq!(ev["content"], "{\"op\":\"start\"}");
        let tags = ev["tags"].as_array().unwrap();
        assert!(tags.iter().any(|t| t[0] == "u" && t[1] == START_URL));
        assert!(tags.iter().any(|t| t[0] == "method" && t[1] == "POST"));
        let nonce = tags.iter().find(|t| t[0] == "nonce").unwrap();
        assert!(nonce[2].as_str().unwrap().parse::<u32>().unwrap() >= POW_BITS);
        // id 는 서버가 다시 계산하는 값과 같고, 앞 16비트가 0 이다.
        let id = event_id(ev["pubkey"].as_str().unwrap(), now, 27235, &ev["tags"], ev["content"].as_str().unwrap());
        assert_eq!(hex::encode(id), ev["id"].as_str().unwrap());
        assert!(leading_zero_bits(&id) >= POW_BITS);
        // 서명이 맞다(BIP-340).
        let secp = secp256k1::Secp256k1::verification_only();
        let sig = secp256k1::schnorr::Signature::from_slice(&hex::decode(ev["sig"].as_str().unwrap()).unwrap()).unwrap();
        let pk = secp256k1::XOnlyPublicKey::from_slice(&hex::decode(ev["pubkey"].as_str().unwrap()).unwrap()).unwrap();
        secp.verify_schnorr(&sig, &id, &pk).unwrap();
    }

    #[test]
    fn leading_bits_count() {
        let mut id = [0xffu8; 32];
        assert_eq!(leading_zero_bits(&id), 0);
        id[0] = 0;
        id[1] = 0x0f;
        assert_eq!(leading_zero_bits(&id), 12);
    }

    #[test]
    fn token_shape_and_messages() {
        assert!(is_token(&format!("rvp_{}", "A".repeat(43))));
        assert!(!is_token("rvp_short"));
        assert!(!is_token(&format!("sk-{}", "A".repeat(43))));
        assert!(!is_token(&format!("rvp_{}/", "A".repeat(43))));
        assert_eq!(message_for("closed"), "라비+ RVN 결제는 아직 시험 중이에요. 곧 열려요.");
        assert_eq!(error_code(&json!({ "error": { "message": "limit" } })), "limit");
        assert_eq!(error_code(&json!({ "error": "auth" })), "auth");
    }

    /// 🔴 이 모듈은 돈을 보내지 않는다 — 보내기 명령·지갑 RPC 를 부르는 줄이 없어야 한다.
    #[test]
    fn never_sends_money() {
        let src = include_str!("ravi_plus.rs");
        let body = src.split("#[cfg(test)]").next().unwrap();
        for bad in ["call_rpc", "sendtoaddress", "send_rvn", "walletpassphrase", "sendrawtransaction"] {
            assert!(!body.contains(bad), "ravi_plus 가 {bad} 를 부른다");
        }
    }
    #[test]
    fn chat_body_matches_server_limits() {
        let b = chat_body("sys", "hello").unwrap();
        assert_eq!(b["model"], CHAT_MODEL);
        assert_eq!(b["messages"][0]["role"], "system");
        assert_eq!(b["messages"][1], json!({ "role": "user", "content": "hello" }));
        // 4,000자가 넘으면 줄 경계에서 나눈다. 한국어도 글자 수(UTF-16)로 센다.
        let line = format!("{}\n", "가".repeat(999));
        let long = line.repeat(6); // 6,000자
        let b = chat_body("sys", &long).unwrap();
        let parts = b["messages"].as_array().unwrap();
        assert!(parts.len() >= 3);
        for m in &parts[1..] {
            let c = m["content"].as_str().unwrap();
            assert!(c.encode_utf16().count() <= CHAT_PART_MAX);
            assert!(c.ends_with('\n') || m == parts.last().unwrap());
        }
        let joined: String = parts[1..].iter().map(|m| m["content"].as_str().unwrap()).collect();
        assert_eq!(joined, long);
        // 줄바꿈 없는 긴 글은 그냥 자른다.
        let flat = "a".repeat(9_000);
        let ps = split_parts(&flat, CHAT_PART_MAX);
        assert_eq!(ps.len(), 3);
        assert_eq!(ps.concat(), flat);
        // 한도 넘으면 보내지 않는다.
        assert_eq!(chat_body("sys", &"a".repeat(10_001)).unwrap_err(), "[RAVIPLUS] too-long");
        assert_eq!(chat_body(&"s".repeat(12_001), "q").unwrap_err(), "[RAVIPLUS] too-long");
        assert_eq!(chat_body("sys", "  ").unwrap_err(), "[RAVIPLUS] messages");
        // 바이트 한도(한국어 3바이트): 글자 수는 맞아도 몸통이 40,000 바이트에 닿으면 보내지 않는다.
        assert!(chat_body("sys", &"가".repeat(10_000)).is_ok());
        assert_eq!(chat_body(&"s".repeat(9_500), &"가".repeat(10_000)).unwrap_err(), "[RAVIPLUS] too-long");
    }

    #[test]
    fn chat_reply_maps_server_codes() {
        let ok = json!({ "choices": [{ "index": 0, "message": { "role": "assistant", "content": " {\"reply\":\"안녕\"} " } }] });
        assert_eq!(chat_reply(200, &ok).unwrap(), "{\"reply\":\"안녕\"}");
        assert_eq!(chat_reply(200, &json!({ "choices": [] })).unwrap_err(), "[RAVIPLUS] empty");
        let fenced = json!({ "choices": [{ "message": { "content": "```json\n{\"reply\":\"안녕\"}\n```" } }] });
        assert_eq!(chat_reply(200, &fenced).unwrap(), "{\"reply\":\"안녕\"}");
        let e = |m: &str| json!({ "error": { "message": m } });
        assert_eq!(chat_reply(401, &e("auth")).unwrap_err(), "[RAVIPLUS] auth");
        assert_eq!(chat_reply(403, &e("closed")).unwrap_err(), "[RAVIPLUS] closed");
        assert_eq!(chat_reply(429, &e("limit")).unwrap_err(), "[RAVIPLUS] limit");
        assert_eq!(chat_reply(429, &e("busy")).unwrap_err(), "[RAVIPLUS] busy");
        assert_eq!(chat_reply(429, &e("plus-only")).unwrap_err(), "[RAVIPLUS] plus-only");
        assert_eq!(chat_reply(413, &e("too-long")).unwrap_err(), "[RAVIPLUS] too-long");
        assert_eq!(chat_reply(400, &e("secret")).unwrap_err(), "[RAVIPLUS] secret");
        assert_eq!(chat_reply(502, &e("ai")).unwrap_err(), "[RAVIPLUS] ai");
        assert_eq!(chat_reply(503, &json!({ "error": "unavailable" })).unwrap_err(), "[RAVIPLUS] unavailable");
        // 모르는 코드·원문은 그대로 내보내지 않는다.
        assert_eq!(chat_reply(500, &e("sk-ant-LEAK something")).unwrap_err(), "[RAVIPLUS] unavailable");
        assert!(chat_error_falls_back("[RAVIPLUS] limit"));
        assert!(chat_error_falls_back("[RAVIPLUS] closed"));
        assert!(!chat_error_falls_back("[RAVIPLUS] secret"));
        assert!(!chat_error_falls_back("[RAVIPLUS] too-long"));
        assert!(!chat_error_falls_back("제공자 오류: x"));
    }

    /// 라비+ 열쇠는 대화 길에서도 오류·답으로 나가지 않는다 — chat_error 는 코드만 담는다.
    #[test]
    fn chat_errors_never_carry_token() {
        for code in ["auth", "rvp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "", "limit"] {
            let e = chat_error(code);
            assert!(!e.contains("rvp_"));
            assert!(e.starts_with(FAIL_TAG));
        }
    }

}
