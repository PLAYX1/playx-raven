//! 대화에서 하는 일 — 사진 · 공감 · 약속 서명 · 친구 초대장 (01-01 · 폰·웹 지갑과 같은 바이트).
//!
//! 🔴 열쇠는 여기 안에만 있다. 화면은 쪽지 **번호**로 사진을 부르고, 사진 주소·사진 열쇠는 받지 않는다.
//! 🔴 공감은 봉인된 쪽지로만 나간다(공개 kind 7 을 쓰면 「누가 어느 쪽지에」가 드러난다).
//! 🔴 약속 서명은 `ravenvault/promise/v1/say:` 로 시작하는 글의 지문에만 한다 — 화면이 준 아무 글에나 서명하지 않는다.
//! - 약속 카드의 모양·상태는 화면(vendor/promise)이 계산한다. 여기는 서명만.
//! - 초대장 값 = `<만든 때 36진수>.<HMAC-SHA256(이야기 열쇠, "ravenvault friend invite v1:<때>") 앞 16바이트 base64url>`.
//!   어디에도 저장하지 않는다(같은 12단어면 폰에서 만든 초대장도 내 것으로 알아본다). 「초대장을 가졌다」만 말한다.

use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Mutex;

use crate::talk_dm::{clean_receivers, first_time, msg_of, receivers_of, send_from, Body, Inbox, REACTIONS};
use crate::talk_private::DmFile;

const FRIEND_ORIGIN: &str = "https://ravenvault.ex.erci.se";
const INVITE_DAYS: i64 = 30;
const DAY: i64 = 86_400;

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}
fn hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}
/// 이야기 열쇠로 한 일을 마치면 지운다.
fn with_key<T>(f: impl FnOnce(&[u8; 32], &str) -> Result<T, String>) -> Result<T, String> {
    let mut sk = crate::talk::signing_key()?;
    let out = crate::shopkey::pubkey_of(&sk).and_then(|me| f(&sk, &me));
    crate::words::wipe_bytes(&mut sk);
    out
}

// ── 사진 ─────────────────────────────────────────────────────────────

/// 창에 떨어뜨린 사진의 내용(화면이 줄이고 찍은 곳 정보를 떼려고). 떨어뜨린 파일이 아니면 거절.
#[tauri::command]
pub fn talk_dropped_photo(path: String) -> Result<tauri::ipc::Response, String> {
    if !crate::dropbox::was_dropped(&path) {
        return Err("이 파일은 창에 떨어뜨린 것이 아닙니다. 사진을 창에 끌어다 놓거나 「사진 고르기」로 골라 주세요.".into());
    }
    let len = std::fs::metadata(&path).map_err(|e| format!("사진을 읽지 못했습니다: {e}"))?.len();
    if len > 4 * crate::upload::MAX_TALK_PHOTO_BYTES as u64 {
        return Err("사진이 너무 커요. 20MB 아래 사진을 골라 주세요.".into());
    }
    let b = std::fs::read(&path).map_err(|e| format!("사진을 읽지 못했습니다: {e}"))?;
    if !crate::my_photos::is_image(&b) {
        return Err("JPG·PNG·GIF·WebP 사진만 보낼 수 있어요.".into());
    }
    Ok(tauri::ipc::Response::new(b))
}

/// 못 보낸 사진을 다시 보낼 때 같은 암호문을 쓴다 — 첫 번이 사실은 닿았어도 같은 쪽지 번호라 두 번 안 보인다.
/// 열쇠를 돌려쓰지 않게 **같은 사람·같은 시각·같은 사진**일 때만.
/// 여러 장이 밀려 있어도 저마다 제 암호문을 쓴다(최근 16장).
static LAST: Mutex<Vec<(String, DmFile)>> = Mutex::new(Vec::new());
fn tried_file(same: &str) -> Option<DmFile> {
    LAST.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(k, _)| k == same).map(|(_, f)| f.clone())
}
fn keep_tried(same: &str, f: Option<&DmFile>) {
    let mut v = LAST.lock().unwrap_or_else(|e| e.into_inner());
    v.retain(|(k, _)| k != same);
    if let Some(f) = f {
        v.push((same.to_string(), f.clone()));
        if v.len() > 16 { v.remove(0); }
    }
}

/// 사진 한 장 보내기(1:1·단톡 · NIP-17 kind 15). 사진은 이 안에서 잠근 뒤 올라간다.
#[tauri::command]
pub async fn talk_dm_photo_send(to: Vec<String>, subject: Option<String>, bytes: Vec<u8>, width: Option<u64>, height: Option<u64>, at: Option<i64>) -> Result<Value, String> {
    let receivers = clean_receivers(&to)?;
    if bytes.len() > crate::upload::MAX_TALK_PHOTO_BYTES {
        return Err("사진이 너무 커요. 20MB 아래 사진을 골라 주세요.".into());
    }
    let mime = crate::my_photos::image_mime(&bytes).filter(|m| *m != "image/avif").ok_or("JPG·PNG·GIF·WebP 사진만 보낼 수 있어요.")?;
    let t = first_time(at, now());
    let mut who = receivers.clone();
    who.sort_unstable();
    let same = format!("{}|{t}|{}", who.join(","), hex::encode(Sha256::digest(&bytes)));
    let mut sk = crate::talk::signing_key()?;
    let out = async {
        let file = match tried_file(&same) {
            Some(f) => f,
            None => {
                let mut f = crate::talk_private::upload_sealed(&sk, &bytes, mime).await?;
                let fit = |n: Option<u64>| n.filter(|n| (1..=20_000).contains(n)).unwrap_or(0);
                (f.width, f.height) = (fit(width), fit(height));
                keep_tried(&same, Some(&f));
                f
            }
        };
        send_from(Inbox::Person, &sk, &receivers, &Body::Photo(&file), subject.as_deref().unwrap_or(""), t).await
    }
    .await;
    crate::words::wipe_bytes(&mut sk);
    if out.is_ok() {
        keep_tried(&same, None);
    }
    out
}

/// 대화 속 사진 → data: 주소(메모리에서만 푼다). 쪽지 번호로만 부른다 — 화면이 아무 주소나 받아 오게 하지 못한다.
#[tauri::command]
pub async fn talk_dm_photo(id: String) -> Result<Option<String>, String> {
    if !hex64(&id) {
        return Ok(None);
    }
    let me = with_key(|_, me| Ok(me.to_string()))?;
    let Some(f) = msg_of(&me, &id).and_then(|m| m.file) else { return Ok(None) };
    crate::talk_private::data_url(&f).await
}

// ── 공감 ─────────────────────────────────────────────────────────────

/// 쪽지 하나에 공감. 받는 사람은 **그 쪽지의 대화 사람들**로 여기서 정한다(화면이 고르지 못한다).
#[tauri::command]
pub async fn talk_dm_react(id: String, emoji: String) -> Result<Value, String> {
    if !REACTIONS.contains(&emoji.as_str()) {
        return Err("고를 수 없는 공감이에요.".into());
    }
    let mut sk = crate::talk::signing_key()?;
    let me = crate::shopkey::pubkey_of(&sk)?;
    let out = match msg_of(&me, &id) {
        None => Err("공감할 글을 찾지 못했어요.".to_string()),
        Some(m) => send_from(Inbox::Person, &sk, &receivers_of(&m, &me), &Body::React { emoji: &emoji, target: &m.id }, &m.subject, now()).await,
    };
    crate::words::wipe_bytes(&mut sk);
    out
}

// ── 약속 서명 ─────────────────────────────────────────────────────────

fn say_digest(hash: &str, say: &str, t: i64) -> Result<[u8; 32], String> {
    if !hex64(hash) || !["agree", "decline", "cancel", "yes", "no", "close"].contains(&say) || t <= 0 || t > 9_007_199_254_740_991 {
        return Err("카드를 다시 열어 주세요.".into());
    }
    Ok(Sha256::digest(format!("ravenvault/promise/v1/say:{hash}:{say}:{t}").as_bytes()).into())
}
fn sign_say(sk: &[u8; 32], hash: &str, say: &str, t: i64) -> Result<String, String> {
    let d = say_digest(hash, say, t)?;
    let secp = secp256k1::Secp256k1::new();
    let kp = secp256k1::Keypair::from_seckey_slice(&secp, sk).map_err(|_| "서명하지 못했어요.")?;
    Ok(hex::encode(secp.sign_schnorr_no_aux_rand(&d, &kp).to_byte_array()))
}
/// 약속 카드의 답 한 마디에 서명(카드를 만드는 것도 「agree」 한 마디다).
#[tauri::command]
pub fn talk_promise_sign(hash: String, say: String, t: i64) -> Result<Value, String> {
    with_key(|sk, me| Ok(json!({ "p": me, "s": sign_say(sk, &hash, &say, t)? })))
}

// ── 친구 초대장 ────────────────────────────────────────────────────────

fn base36(mut n: u64) -> String {
    let mut v = Vec::new();
    loop {
        v.push(b"0123456789abcdefghijklmnopqrstuvwxyz"[(n % 36) as usize]);
        n /= 36;
        if n == 0 { break; }
    }
    v.reverse();
    String::from_utf8(v).unwrap_or_default()
}
fn invite_seal(sk: &[u8; 32], at: i64) -> String {
    use hmac::{Hmac, Mac};
    let mut m = <Hmac<Sha256> as Mac>::new_from_slice(sk).expect("hmac key");
    m.update(format!("ravenvault friend invite v1:{at}").as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&m.finalize().into_bytes()[..16])
}
/// 지금 나눠 줄 값 — 하루 동안 같다(QR 이 그릴 때마다 안 바뀌게). since = 「새로 만들기」를 누른 때.
fn invite_token(sk: &[u8; 32], now: i64, since: i64) -> String {
    let at = (now / DAY * DAY).max(if since <= now { since } else { 0 });
    format!("{}.{}", base36(at.max(0) as u64), invite_seal(sk, at))
}
/// 내가 만든, 아직 살아 있는 초대장인가.
fn is_my_invite(sk: &[u8; 32], token: &str, now: i64, since: i64) -> bool {
    let Some((head, tail)) = token.split_once('.') else { return false };
    if !(6..=8).contains(&head.len()) || tail.len() != 22 {
        return false;
    }
    let Ok(at) = i64::from_str_radix(head, 36) else { return false };
    if at < 0 || base36(at as u64) != head || at < since || at > now + DAY || now - at > INVITE_DAYS * DAY {
        return false;
    }
    invite_seal(sk, at).bytes().zip(tail.bytes()).fold(0u8, |d, (a, b)| d | (a ^ b)) == 0
}
fn invite_link(npub: &str, token: &str) -> String {
    // 값은 # 뒤에 — 서버 기록·미리보기 로봇에 남지 않는다.
    format!("{FRIEND_ORIGIN}/me/{npub}#k={token}")
}

/// 내 초대장 `{ link, qr, tail }`. tail = 이름표 번호(아이디 끝 6자).
#[tauri::command]
pub fn talk_friend_invite(since: Option<i64>) -> Result<Value, String> {
    let (npub, token) = with_key(|sk, me| {
        let npub = crate::talk_social::npub_of(me).ok_or("내 이름표를 읽지 못했어요.")?;
        Ok((npub, invite_token(sk, now(), since.unwrap_or(0))))
    })?;
    let link = invite_link(&npub, &token);
    let qr = crate::server::qr_svg(link.clone())?;
    let tail = npub[npub.len().saturating_sub(6)..].to_string();
    Ok(json!({ "link": link, "qr": qr, "tail": tail }))
}
/// 이 값들이 내 초대장인가(친구 요청에 붙어 온 것).
#[tauri::command]
pub fn talk_friend_mine(tokens: Vec<String>, since: Option<i64>) -> Result<Vec<bool>, String> {
    if tokens.len() > 2000 {
        return Err("요청이 너무 많아요.".into());
    }
    with_key(|sk, _| Ok(tokens.iter().map(|k| is_my_invite(sk, k, now(), since.unwrap_or(0))).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(n: u8) -> [u8; 32] {
        let mut b = [7u8; 32];
        b[31] = n;
        b
    }
    fn vectors() -> Value {
        serde_json::from_str(include_str!("../../scripts/fixtures/talk-chat-vectors.json")).unwrap()
    }
    fn secret(v: &Value, k: &str) -> [u8; 32] {
        hex::decode(v[k].as_str().unwrap()).unwrap().try_into().unwrap()
    }

    #[test]
    fn 초대장_값이_폰과_한_글자도_안_다르다() {
        let v = vectors();
        let a = secret(&v, "aliceSecret");
        for c in v["invites"].as_array().unwrap() {
            let (now, since, k) = (c["now"].as_i64().unwrap(), c["since"].as_i64().unwrap(), c["token"].as_str().unwrap());
            assert_eq!(invite_token(&a, now, since), k);
            assert!(is_my_invite(&a, k, now, since));
            assert!(is_my_invite(&a, k, now + 29 * DAY, since));
            assert!(!is_my_invite(&a, k, now + 32 * DAY, since), "30일이 지나면 내 것으로 안 친다");
            assert!(!is_my_invite(&a, k, now + DAY, now + DAY), "새로 만들면 옛 초대장은 끝난다");
            assert!(!is_my_invite(&key(9), k, now, since), "남의 열쇠");
        }
        let t = v["now"].as_i64().unwrap();
        for bad in ["", ".", "abc", "t8h1c0.", "한글한글한글.AAAAAAAAAAAAAAAAAAAAAA", "-t8h1c0.AAAAAAAAAAAAAAAAAAAAAA", "T8H1C0.AAAAAAAAAAAAAAAAAAAAAA"] {
            assert!(!is_my_invite(&a, bad, t, 0), "{bad}");
        }
    }

    #[test]
    fn 약속_서명은_정해진_글에만_하고_맞다() {
        let h = "a".repeat(64);
        let sig = sign_say(&key(1), &h, "agree", 1_800_000_000).unwrap();
        let secp = secp256k1::Secp256k1::new();
        let kp = secp256k1::Keypair::from_seckey_slice(&secp, &key(1)).unwrap();
        let s = secp256k1::schnorr::Signature::from_byte_array(hex::decode(sig).unwrap().try_into().unwrap());
        assert!(secp.verify_schnorr(&s, &say_digest(&h, "agree", 1_800_000_000).unwrap(), &kp.x_only_public_key().0).is_ok());
        assert!(sign_say(&key(1), &h, "pay", 1).is_err());
        assert!(sign_say(&key(1), "짧은 글", "agree", 1).is_err());
        assert!(sign_say(&key(1), &h, "agree", 0).is_err());
    }

    /// 01-01 밀린 사진이 여러 장이어도 저마다 제 암호문으로 다시 간다 · 보낸 것만 잊는다.
    #[test]
    fn each_waiting_photo_keeps_its_cipher() {
        let f = |w: u64| DmFile { width: w, ..Default::default() };
        keep_tried("t-a", Some(&f(1)));
        keep_tried("t-b", Some(&f(2)));
        keep_tried("t-b", None);
        assert_eq!(tried_file("t-a").map(|x| x.width), Some(1));
        assert!(tried_file("t-b").is_none());
        for i in 0..20 { keep_tried(&format!("t-{i}"), Some(&f(i))); }
        assert!(tried_file("t-a").is_none() && tried_file("t-19").is_some());
        assert!(LAST.lock().unwrap_or_else(|e| e.into_inner()).len() <= 16);
    }
}
