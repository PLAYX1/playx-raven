//! 클라우드로 나가는 백업을 **우리가 한 번 더 잠근다.**
//!
//! ## 왜 필요한가
//!
//! 클라우드 백업에는 `wallet.dat` 이 들어간다. 그게 있어야 컴퓨터가 죽었을 때
//! 가게가 살아나기 때문이고, **노인은 종이 12단어를 잃어버린다** — 그게 우리가
//! 실제로 겪는 일이다. 클라우드를 빼는 것은 안전해 보이지만, 잃을 확률이 더
//! 높은 쪽을 없애는 것이다.
//!
//! 그런데 지금 그 지갑을 지키는 것은 레이븐코인 지갑 암호 하나뿐이고, 그건
//! **2011년 비트코인 방식** 그대로다 — SHA-512 를 25,000번 돌린다. 실측으로
//! 계산하면 GPU 한 장이 초당 8만 개를 시험한다:
//!
//! | 암호 | 뚫리는 시간 |
//! |---|---|
//! | 영단어 하나(`raven`) | **2.5초** |
//! | 영단어 둘(`ravenshop`) | 6일 |
//! | 무작위 8자 | 87년 |
//!
//! 사장이 무엇을 넣었는지 우리는 모른다. 그리고 알 수도 없다(저장하지 않으니까).
//! 그래서 **암호에 기대지 않는 자물쇠**를 하나 더 건다.
//!
//! ## 어떤 열쇠로 잠그나 — 사람 머리에 기대지 않는다
//!
//! 새 암호를 만들라고 하면 `1234` 를 넣거나 잊어버린다. 그래서 **우리가 무작위
//! 32바이트를 만들어** 컴퓨터에 0600 으로 둔다.
//!
//! 이게 안전한 이유는 위협이 무엇인지 보면 분명하다:
//!
//! | 무슨 일 | 지금 | 이 자물쇠가 있으면 |
//! |---|---|---|
//! | **클라우드 계정이 뚫림**(피싱·비번 재사용) | 가게 돈이 통째로 넘어간다 | 쓸모없는 덩어리다 |
//! | 컴퓨터를 도둑맞음 | 지갑을 그대로 가져간다 | **똑같다** — 이미 지갑을 가졌다 |
//!
//! 즉 열쇠를 컴퓨터에 두는 것이 손해가 아니다. 컴퓨터를 가진 사람은 이미
//! 지갑을 가졌다. 우리가 막으려는 건 **컴퓨터는 못 만졌는데 클라우드만
//! 들여다본 사람**이고, 그게 훨씬 흔하다.
//!
//! ## 🔴 컴퓨터가 죽으면 열쇠도 같이 죽는다
//!
//! 그래서 이 열쇠는 **종이에도 적혀야 한다.** 12단어와 같은 종이에 적고 같이
//! 보관한다. 그것 없이 클라우드 사본만 있으면 아무것도 못 연다 — 그건 백업이
//! 아니라 짐이다.
//!
//! ⚠️ 복구 카드(`recover.rs`)에는 **넣지 않는다.** 그 카드는 일부러 비밀이
//! 없게 만들어져 있고(`the_recovery_card_has_no_secrets`), 아무 데나 두어도
//! 되는 종이라는 것이 그 카드의 값어치다. 여기 열쇠는 12단어와 같은 급이다.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use serde_json::{json, Value};
use std::path::PathBuf;

/// 파일 머리. 나중에 방식을 바꿀 때 옛 파일을 알아보려면 필요하다.
const MAGIC: &[u8; 8] = b"PXRLOCK1";

fn key_path() -> PathBuf {
    crate::paths::app_file("cloud-backup.key")
}

/// 이 컴퓨터의 백업 열쇠. 없으면 만든다.
///
/// ⚠️ 0600 으로 둔다. 같은 컴퓨터의 다른 사용자가 읽으면 이 자물쇠는 없는
/// 것과 같다.
pub fn key_get_or_make() -> Result<[u8; 32], String> {
    let p = key_path();
    match std::fs::read_to_string(&p) {
        Ok(raw) => return from_paper(raw.trim()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("기존 백업 열쇠를 읽지 못했습니다. 파일 권한을 확인하세요. 열쇠는 바꾸지 않았습니다: {e}")),
    }
    ensure_no_existing_envelope()?;
    // Only absence permits creation. create_new prevents another process's key
    // from being overwritten between the read and the write.
    use rand::RngCore;
    use std::io::Write;
    let mut k = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut k);
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|e| format!("백업 열쇠 폴더를 만들지 못했습니다. 폴더 권한을 확인하세요: {e}"))?;
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)] {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = match options.open(&p) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            let raw = std::fs::read_to_string(&p).map_err(|e| format!("다른 백업 작업이 만든 열쇠를 아직 읽지 못했습니다. 잠시 뒤 다시 시도하세요: {e}"))?;
            return from_paper(raw.trim());
        }
        Err(e) => return Err(format!("백업 열쇠를 저장하지 못했습니다. 폴더 권한을 확인하세요: {e}")),
    };
    file.write_all(to_paper(&k).as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|e| format!("새 백업 열쇠를 끝까지 저장하지 못했습니다. 백업을 중단했습니다: {e}"))?;
    drop(file);
    let saved = std::fs::read_to_string(&p).map_err(|e| format!("저장한 백업 열쇠를 확인하지 못했습니다. 백업을 중단했습니다: {e}"))?;
    if from_paper(saved.trim())? != k {
        return Err("저장한 백업 열쇠가 일치하지 않습니다. 백업을 중단했습니다. 파일 권한을 확인하세요.".into());
    }
    Ok(k)
}

fn ensure_no_existing_envelope() -> Result<(), String> {
    // An existing envelope wraps the previous key. Generating another key
    // would produce backups that local verification can open but the user's
    // saved password cannot recover on another computer. Even an unreadable,
    // empty, or dangling-link envelope must not be treated as absent.
    match std::fs::symlink_metadata(wrap_path()) {
        Ok(_) => Err("기존 백업 암호 정보는 남아 있지만 백업 열쇠가 없습니다. 새 열쇠를 만들지 않았습니다. 기존 백업 파일과 암호 정보를 보존하고, 종이에 적어 둔 백업 열쇠 또는 기존 백업 암호로 복구해 주세요.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("기존 백업 암호 정보가 있는지 확인하지 못했습니다. 새 열쇠를 만들지 않았습니다. 폴더 권한을 확인한 뒤 다시 시도하세요: {e}")),
    }
}

/// 사람이 종이에 적고 다시 칠 수 있는 모양으로.
///
/// 🔴 Base64 를 쓰지 않는다. `l`·`I`·`1`, `O`·`0` 이 섞여 있어서 손으로
/// 옮겨 적을 때 틀린다 — 그리고 이건 **한 글자만 틀려도 아무것도 못 여는**
/// 값이다. 그래서 헷갈리는 글자를 뺀 32글자만 쓴다.
/// Crockford Base32 — 손으로 옮겨 적는 값을 위해 만들어진 표준이다.
/// 정확히 **32글자**여야 한다(5비트 = 32가지). 여기서 하나라도 모자라면
/// 서로 다른 값 둘이 같은 글자가 되고, 그러면 **적어 둔 열쇠로 안 열린다.**
/// 처음에 31글자를 써서 실제로 그 시험이 깨졌다.
///
/// `I`·`L`·`O`·`U` 를 뺐다. 앞의 셋은 `1`·`0` 과 헷갈리고, `U` 는 뜻하지 않은
/// 낱말이 만들어지는 것을 막으려고 뺀다(Crockford 의 원래 이유).
const ALPHABET: &[u8] = b"0123456789abcdefghjkmnpqrstvwxyz";

pub(crate) fn to_paper(k: &[u8; 32]) -> String {
    // 5비트씩 끊어 52글자. 네 글자마다 띄어 읽기 쉽게.
    let mut bits = 0u32;
    let mut n = 0;
    let mut out = String::new();
    for b in k {
        bits = (bits << 8) | *b as u32;
        n += 8;
        while n >= 5 {
            n -= 5;
            let idx = ((bits >> n) & 0x1f) as usize;
            out.push(ALPHABET[idx] as char);
        }
    }
    if n > 0 {
        let idx = ((bits << (5 - n)) & 0x1f) as usize;
        out.push(ALPHABET[idx] as char);
    }
    out.as_bytes()
        .chunks(4)
        .map(|c| std::str::from_utf8(c).unwrap_or(""))
        .collect::<Vec<_>>()
        .join("-")
}

pub(crate) fn from_paper(s: &str) -> Result<[u8; 32], String> {
    // 띄어쓰기·줄표는 무시하고, 대문자로 적었어도 받아 준다.
    // 🔴 사람은 `0` 을 `O` 로, `1` 을 `l`·`I` 로 적는다. Crockford 는 그걸
    // 받아 주게 되어 있고, 안 받아 주면 종이를 보고 그대로 쳤는데 "안 맞습니다"
    // 가 뜬다 — 컴퓨터가 죽은 날 그 화면을 보는 것이 제일 나쁘다.
    let clean: Vec<u8> = s
        .to_lowercase()
        .bytes()
        .map(|c| match c {
            b'o' => b'0',
            b'i' | b'l' => b'1',
            other => other,
        })
        .filter(|c| ALPHABET.contains(c))
        .collect();
    let mut bits = 0u32;
    let mut n = 0;
    let mut out = Vec::with_capacity(32);
    for c in clean {
        let Some(v) = ALPHABET.iter().position(|a| *a == c) else {
            continue;
        };
        bits = (bits << 5) | v as u32;
        n += 5;
        if n >= 8 {
            n -= 8;
            out.push(((bits >> n) & 0xff) as u8);
        }
    }
    if out.len() < 32 {
        return Err("열쇠가 짧습니다. 종이에 적힌 것을 다시 봐 주세요.".into());
    }
    let mut k = [0u8; 32];
    k.copy_from_slice(&out[..32]);
    Ok(k)
}

/// 파일 하나를 잠근다. 원본은 그대로 두고 잠근 파일을 새로 만든다.
///
/// ⚠️ 열쇠를 그대로 쓰지 않고 Argon2id 를 한 번 지난다. 열쇠 파일이 새더라도
/// 곧바로 열리지 않게 하는 값은 아니지만(무작위 32바이트라 어차피 못 맞춘다),
/// **사람이 종이에 적은 값을 잘못 옮겨 적었을 때** 조용히 다른 열쇠가 되는
/// 대신 확실히 실패하게 만든다.
/* ══ 암호로도 여는 길 ═══════════════════════════════════════════════════
   🔴 여태 백업을 여는 길이 **이 컴퓨터의 열쇠 파일 하나**뿐이었다. 그런데
   백업이 필요한 순간은 대개 **그 컴퓨터가 죽었을 때**다. 그때 열쇠도 같이
   죽는다. 종이에 적어 두는 길을 만들어 뒀지만, 사장은 12단어도 이미
   적어야 한다 — 외울 것을 하나 더 얹는 것은 안 하는 쪽으로 흐른다.

   그래서 **문에 열쇠구멍을 하나 더 낸다.** 자물쇠 자체는 그대로 두고,
   컴퓨터 열쇠를 사장이 정한 암호로 한 번 더 싸서 파일 안에 같이 넣는다.

     같은 컴퓨터   → 열쇠 파일로 그냥 열린다 (아무것도 안 물어봄)
     새 컴퓨터     → 암호를 치면 열린다

   ⚠️ 레이븐코인 지갑 암호를 **그대로 쓰면 안 된다.** 그건 2011년 방식이라
      (SHA-512 25,000회) 그래픽카드가 초당 8만 개를 시험한다. 여기서는
      **Argon2id** 를 지난다 — 메모리를 많이 먹게 만들어 그 이점을 없앤다.
   ⚠️ 그래도 짧은 암호는 짧은 암호다. 최소 길이를 강제한다.
*/

/// 암호로 싼 열쇠. 파일 뒤에 붙는다.
const WRAP_MAGIC: &[u8; 4] = b"PXW1";
/// 너무 짧은 암호는 받지 않는다. 이 자물쇠는 가게 전부를 지킨다.
///
/// 🔴 지갑 암호는 10자를 요구하는데 여기만 8자였다. 같은 암호를 쓰라고
/// 해 놓고 기준이 다르면, 사장은 8자를 넣고 「지갑에서는 왜 안 되지」를 겪는다.
pub const MIN_PASS: usize = 10;

/// 암호로 컴퓨터 열쇠를 싼다.
fn wrap_key(key: &[u8; 32], pass: &str) -> Result<Vec<u8>, String> {
    use argon2::Argon2;
    use rand::RngCore;
    if pass.chars().count() < MIN_PASS {
        return Err(format!("암호는 {MIN_PASS}글자 이상이어야 합니다."));
    }
    let mut salt = [0u8; 16];
    let mut nonce_b = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut nonce_b);
    let mut derived = [0u8; 32];
    Argon2::default()
        .hash_password_into(pass.as_bytes(), &salt, &mut derived)
        .map_err(|e| format!("암호를 늘리지 못했습니다: {e}"))?;
    let cipher = Aes256Gcm::new_from_slice(&derived).map_err(|e| format!("자물쇠 오류: {e}"))?;
    let sealed = cipher
        .encrypt(Nonce::from_slice(&nonce_b), key.as_ref())
        .map_err(|_| "암호로 싸지 못했습니다".to_string())?;
    let mut out = Vec::with_capacity(4 + 16 + 12 + sealed.len());
    out.extend_from_slice(WRAP_MAGIC);
    out.extend_from_slice(&salt);
    out.extend_from_slice(&nonce_b);
    out.extend_from_slice(&sealed);
    Ok(out)
}

/// 암호로 싼 것을 푼다. 컴퓨터 열쇠가 나온다.
pub fn unwrap_key(blob: &[u8], pass: &str) -> Result<[u8; 32], String> {
    use argon2::Argon2;
    if blob.len() < 4 + 16 + 12 || &blob[..4] != WRAP_MAGIC {
        return Err("이 백업에는 암호로 여는 길이 없습니다.".into());
    }
    let mut derived = [0u8; 32];
    Argon2::default()
        .hash_password_into(pass.as_bytes(), &blob[4..20], &mut derived)
        .map_err(|e| format!("암호를 늘리지 못했습니다: {e}"))?;
    let cipher = Aes256Gcm::new_from_slice(&derived).map_err(|e| format!("자물쇠 오류: {e}"))?;
    let out = cipher
        .decrypt(Nonce::from_slice(&blob[20..32]), &blob[32..])
        .map_err(|_| "암호가 맞지 않습니다.".to_string())?;
    let mut k = [0u8; 32];
    if out.len() != 32 {
        return Err("이 백업의 열쇠가 손상됐습니다.".into());
    }
    k.copy_from_slice(&out);
    Ok(k)
}

/// 파일에서 「본문」과 「암호 열쇠구멍」을 갈라낸다.
pub fn strip_wrap(raw: &[u8]) -> (&[u8], Option<&[u8]>) {
    const TAIL: &[u8; 8] = b"PXWEND12";
    if raw.len() < 12 + TAIL.len() || &raw[raw.len() - 8..] != TAIL {
        return (raw, None);
    }
    let n_at = raw.len() - 8 - 4;
    let n = u32::from_le_bytes([raw[n_at], raw[n_at + 1], raw[n_at + 2], raw[n_at + 3]]) as usize;
    if n == 0 || n > n_at {
        return (raw, None);
    }
    (&raw[..n_at - n], Some(&raw[n_at - n..n_at]))
}

fn wrap_path() -> PathBuf {
    crate::paths::app_file("backup-key-envelope")
}

/// 🔴 **암호를 적어 두지 않는다. 암호로 싼 봉투를 적어 둔다.**
///
/// 처음엔 암호를 프로그램이 도는 동안만 기억하게 했는데, 그러면 밤에 도는
/// 자동 백업에는 안 붙는다 — 정작 컴퓨터가 죽는 밤에 만들어진 백업이
/// 암호로 안 열린다. 그건 있으나 마나다.
///
/// 그래서 암호를 정하는 **그 순간에** 컴퓨터 열쇠를 암호로 싸서 그 결과만
/// 파일로 남긴다. 봉투는 암호 없이는 못 여는 덩어리라, 이 컴퓨터를
/// 가져가도 클라우드 백업이 열리지 않는다. 그리고 그 뒤로는 **암호를 안
/// 물어봐도** 모든 백업에 열쇠구멍이 붙는다.
fn pass_read() -> Option<Vec<u8>> {
    std::fs::read(wrap_path()).ok().filter(|v| !v.is_empty())
}

// Absence is allowed for legacy key-only backups; an unreadable or malformed
// existing envelope must not silently remove the user's password recovery path.
fn pass_read_checked() -> Result<Option<Vec<u8>>, String> {
    match std::fs::read(wrap_path()) {
        Ok(bytes) if bytes.len() == 4 + 16 + 12 + 32 + 16 && bytes.starts_with(WRAP_MAGIC) => Ok(Some(bytes)),
        Ok(_) => Err("저장된 백업 암호 정보가 손상됐습니다. 기존 백업 열쇠와 파일을 보존하고 암호 설정을 확인하세요.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("저장된 백업 암호 정보를 읽지 못했습니다. 폴더 권한을 확인한 뒤 다시 백업하세요: {e}")),
    }
}

/// 암호를 정한다. 한 번 정하면 **그 뒤 모든 백업**에 붙는다.
#[tauri::command]
pub async fn backup_pass_set(pass: String, wallet_pass: Option<String>) -> Result<Value, String> {
    if pass.chars().count() < MIN_PASS {
        return Err(format!("암호는 {MIN_PASS}글자 이상이어야 합니다."));
    }
    // 🔴 **이미 정해진 것을 바꿀 때는 본인인지 확인한다.**
    //
    // 잠깐 자리를 비운 사이 누가 이 암호를 바꿔 놓으면, 사장은 **그걸 모른다.**
    // 컴퓨터가 죽는 날에야 「내 백업이 안 열린다」를 알게 된다 — 훔쳐 갈
    // 필요조차 없는 조용한 공격이다.
    //
    // 확인은 **지갑 암호**로 받는다. 옛 백업 암호를 물으면, 잊어버려서
    // 바꾸려는 사람을 막게 된다 — 그게 바꾸는 이유의 절반이다.
    // 지갑에 암호가 없으면 확인할 것이 없으므로 그냥 통과시킨다.
    if pass_read_checked()?.is_some() {
        let encrypted = crate::raven::wallet_lock_state()
            .await
            .ok()
            .and_then(|v| v["encrypted"].as_bool())
            .unwrap_or(false);
        if encrypted {
            let wp = wallet_pass.unwrap_or_default();
            if wp.trim().is_empty() {
                return Err("이미 정해진 암호를 바꾸려면 지갑 암호를 넣어 주세요.".into());
            }
            crate::raven::call_rpc("walletpassphrase", json!([wp, 2]))
                .await
                .map_err(|_| "지갑 암호가 맞지 않습니다.".to_string())?;
            let _ = crate::raven::call_rpc("walletlock", json!([])).await;
        }
    }
    let k = key_get_or_make()?;
    let envelope = wrap_key(&k, &pass)?;
    // 바로 열어 봐서 정말 되는지 확인한다. 안 해 보고 「됐습니다」 하면 안 된다.
    let back = unwrap_key(&envelope, &pass)?;
    if back != k {
        return Err("암호를 확인하지 못했습니다. 다시 해 주세요.".into());
    }
    std::fs::write(wrap_path(), &envelope).map_err(|e| format!("저장하지 못했습니다: {e}"))?;
    Ok(json!({ "ok": true }))
}

/// 넣은 암호가 백업 암호 봉투를 여나 — 봉투가 없거나 읽을 수 없으면 None.
/// 지갑 잠금 풀기(`app_lock::app_unlock`)가 노드가 꺼져 있을 때만 쓴다. 열쇠는 곧바로 버린다.
pub fn pass_matches(pass: &str) -> Option<bool> {
    let blob = pass_read_checked().ok().flatten()?;
    Some(unwrap_key(&blob, pass).map(|mut k| k.fill(0)).is_ok())
}

/// 암호가 정해져 있나.
#[tauri::command(async)]
pub fn backup_pass_state() -> Value {
    json!({ "set": pass_read().is_some(), "min": MIN_PASS })
}

pub fn lock_file(src: &std::path::Path, dst: &std::path::Path, key: &[u8; 32]) -> Result<(), String> {
    use argon2::Argon2;
    use rand::RngCore;

    let wrap = pass_read_checked()?;
    let plain = std::fs::read(src).map_err(|e| format!("읽지 못했습니다: {e}"))?;

    let mut salt = [0u8; 16];
    let mut nonce_b = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut nonce_b);

    let mut derived = [0u8; 32];
    Argon2::default()
        .hash_password_into(key, &salt, &mut derived)
        .map_err(|e| format!("열쇠를 만들지 못했습니다: {e}"))?;

    let cipher = Aes256Gcm::new_from_slice(&derived).map_err(|e| format!("자물쇠 오류: {e}"))?;
    let sealed = cipher
        .encrypt(Nonce::from_slice(&nonce_b), plain.as_ref())
        .map_err(|_| "잠그지 못했습니다".to_string())?;

    // 머리 + 소금 + 논스 + 잠긴 내용. 한 파일로 둔다 — 옆 파일이 따로 있으면
    // 하나만 옮겨지고 나머지가 남는 일이 생긴다.
    // 🔴 암호가 정해져 있으면 **열쇠구멍을 하나 더** 넣는다. 파일 뒤에 붙고,
    //    없으면 예전과 똑같은 파일이라 옛 백업도 그대로 열린다.
    let mut out = Vec::with_capacity(8 + 16 + 12 + sealed.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&salt);
    out.extend_from_slice(&nonce_b);
    out.extend_from_slice(&sealed);
        // 열쇠구멍은 **맨 뒤**에 붙인다. 앞을 안 건드려야 옛 파일과 같은 모양이다.
    if let Some(w) = wrap {
        out.extend_from_slice(&w);
        out.extend_from_slice(&(w.len() as u32).to_le_bytes());
        out.extend_from_slice(b"PXWEND12");
    }
std::fs::write(dst, out).map_err(|e| format!("쓰지 못했습니다: {e}"))?;
    Ok(())
}

/// 잠긴 파일을 연다. 종이에 적힌 열쇠로도 열 수 있다.
pub fn unlock_file(
    src: &std::path::Path,
    dst: &std::path::Path,
    key: &[u8; 32],
) -> Result<(), String> {
    use argon2::Argon2;

    let raw = std::fs::read(src).map_err(|e| format!("읽지 못했습니다: {e}"))?;
    if raw.len() < 8 + 16 + 12 || &raw[..8] != MAGIC {
        return Err("이 프로그램이 잠근 파일이 아닙니다.".into());
    }
    // 뒤에 붙은 열쇠구멍을 떼어낸다. 없으면 예전 파일이다.
    let raw = strip_wrap(&raw).0;
    // A crafted trailer can strip nearly the entire file. Re-check after it,
    // before any slice; the AES-GCM authentication tag is also required.
    if raw.len() < 8 + 16 + 12 + 16 || &raw[..8] != MAGIC {
        return Err("백업 파일이 잘렸거나 손상됐습니다. 이전 백업 파일을 골라 주세요.".into());
    }
    let salt = &raw[8..24];
    let nonce_b = &raw[24..36];
    let body = &raw[36..];

    let mut derived = [0u8; 32];
    Argon2::default()
        .hash_password_into(key, salt, &mut derived)
        .map_err(|e| format!("열쇠를 만들지 못했습니다: {e}"))?;

    let cipher = Aes256Gcm::new_from_slice(&derived).map_err(|e| format!("자물쇠 오류: {e}"))?;
    let plain = cipher
        .decrypt(Nonce::from_slice(nonce_b), body)
        .map_err(|_| "열쇠가 맞지 않습니다. 종이에 적힌 것을 다시 봐 주세요.".to_string())?;
    std::fs::write(dst, plain).map_err(|e| format!("쓰지 못했습니다: {e}"))?;
    Ok(())
}

/// 화면에 보여 줄 열쇠. **인쇄해서 12단어와 같이 두라고 말한다.**
#[tauri::command]
pub async fn cloud_key_show(wallet_pass: String) -> Result<Value, String> {
    // 🔴 인쇄처럼 노드가 꺼진 비상 때도 종이에 옮겨 적을 수 있어야 한다.
    // 그때는 백업 암호 봉투로 확인한다. 봉투도 없으면 확인할 길이 없어 그대로 보여 준다(백업을 영영 못 여는 것보다 낫다).
    match crate::raven::wallet_lock_state().await {
        Ok(st) if st["encrypted"].as_bool() == Some(true) => { crate::walletfile::reauth(&wallet_pass).await?; }
        Ok(_) => {}
        Err(_) if pass_read().is_some() => { crate::walletfile::reauth_for_restore(&wallet_pass).await?; }
        Err(_) => {}
    }
    drop(wallet_pass);
    let k = key_get_or_make()?;
    Ok(json!({
        "key": to_paper(&k),
        "where": key_path().to_string_lossy(),
    }))
}

/// 종이에 적힌 열쇠로 잠긴 백업을 연다. 컴퓨터가 죽었을 때 쓰는 길이다.
#[tauri::command(async)]
pub fn cloud_unlock(locked: String, out: String, key: String) -> Result<Value, String> {
    let k = from_paper(&key)?;
    unlock_file(std::path::Path::new(&locked), std::path::Path::new(&out), &k)?;
    Ok(json!({ "ok": true, "path": out }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 종이에 적었다가 다시 친 값이 같아야 한다. 여기서 한 글자라도 어긋나면
    /// 컴퓨터가 죽은 날 백업이 열리지 않는다.
    #[test]
    fn what_goes_on_paper_comes_back() {
        let k = [7u8; 32];
        let paper = to_paper(&k);
        assert_eq!(from_paper(&paper).unwrap(), k);
    }

    /// 사람은 대문자로 적고, 띄어 쓰고, 줄표를 빼먹는다. 다 받아 줘야 한다.
    #[test]
    fn a_human_can_retype_it_sloppily() {
        let mut k = [0u8; 32];
        for (i, b) in k.iter_mut().enumerate() {
            *b = (i * 7 % 251) as u8;
        }
        let paper = to_paper(&k);
        for messy in [
            paper.to_uppercase(),
            paper.replace('-', " "),
            paper.replace('-', ""),
            format!("  {paper}  "),
        ] {
            assert_eq!(from_paper(&messy).unwrap(), k, "이렇게 적으면 못 읽는다: {messy}");
        }
    }

    /// 🔴 헷갈리는 글자가 섞여 있으면 손으로 옮겨 적을 때 틀린다. 그리고 이건
    /// 한 글자만 틀려도 아무것도 못 여는 값이다.
    #[test]
    fn the_alphabet_has_no_lookalikes() {
        assert_eq!(ALPHABET.len(), 32, "32글자가 아니면 값 하나가 뭉개진다");
        for c in [b'i', b'l', b'o', b'u'] {
            assert!(!ALPHABET.contains(&c), "헷갈리는 글자가 있다: {}", c as char);
        }
        // 그리고 사람이 헷갈려 적은 것을 받아 줘야 한다.
        let k = [9u8; 32];
        let paper = to_paper(&k);
        let swapped = paper.replace('0', "O").replace('1', "l");
        assert_eq!(from_paper(&swapped).unwrap(), k, "O·l 로 적으면 못 읽는다");
    }

    /// 잠그고 여는 것이 실제로 되는지. 그리고 **틀린 열쇠로는 안 열리는지.**
    #[test]
    fn it_locks_and_only_the_right_key_opens_it() {
        let dir = crate::paths::test_fixture_root().join("playx-lockbox-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("plain.bin");
        let locked = dir.join("locked.bin");
        let back = dir.join("back.bin");
        let body = b"wallet.dat pretend contents";
        std::fs::write(&src, body).unwrap();

        let good = [1u8; 32];
        let bad = [2u8; 32];
        lock_file(&src, &locked, &good).unwrap();

        // 잠긴 파일 안에 원문이 그대로 보이면 안 된다.
        let raw = std::fs::read(&locked).unwrap();
        assert!(
            !raw.windows(body.len()).any(|w| w == body),
            "잠갔는데 원문이 그대로 보인다"
        );

        assert!(unlock_file(&locked, &back, &bad).is_err(), "틀린 열쇠로 열렸다");
        unlock_file(&locked, &back, &good).unwrap();
        assert_eq!(std::fs::read(&back).unwrap(), body);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 같은 내용을 두 번 잠가도 결과가 달라야 한다. 같으면 "어제와 오늘이
    /// 같은 파일" 이라는 사실이 밖에서 보인다.
    #[test]
    fn locking_twice_does_not_give_the_same_file() {
        let dir = crate::paths::test_fixture_root().join("playx-lockbox-test2");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("p.bin");
        std::fs::write(&src, b"same content").unwrap();
        let k = [3u8; 32];
        lock_file(&src, &dir.join("a.bin"), &k).unwrap();
        lock_file(&src, &dir.join("b.bin"), &k).unwrap();
        assert_ne!(
            std::fs::read(dir.join("a.bin")).unwrap(),
            std::fs::read(dir.join("b.bin")).unwrap()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod pass_tests {
    use super::*;

    /// 🔴 **백업이 필요한 순간은 대개 그 컴퓨터가 죽었을 때다.** 그때
    /// 열쇠 파일도 같이 죽는다. 암호로 여는 길이 없으면 백업은 있으나 마나다.
    #[test]
    fn 다른_컴퓨터에서_암호로_열린다() {
        let key = [7u8; 32];
        let pass = "우리가게2026년봄";  // 10자
        let envelope = wrap_key(&key, pass).unwrap();
        // 새 컴퓨터에는 열쇠 파일이 없다. 암호만 있다.
        assert_eq!(unwrap_key(&envelope, pass).unwrap(), key);
        // 틀린 암호로는 안 열린다.
        assert!(unwrap_key(&envelope, "틀린암호입니다요오").is_err());
    }

    /// 짧은 암호는 안 받는다. 이 자물쇠는 가게 전부를 지킨다.
    #[test]
    fn 짧은_암호는_안_받는다() {
        assert!(wrap_key(&[1u8; 32], "1234").is_err());
        assert!(wrap_key(&[1u8; 32], "1234567890").is_ok());
    }

    /// 🔴 열쇠구멍을 뒤에 붙여도 **본문은 한 바이트도 안 달라져야** 한다.
    /// 달라지면 옛 백업을 못 열고, 그건 돈이 잠기는 일이다.
    #[test]
    fn 열쇠구멍을_붙여도_본문은_그대로다() {
        let body = "PXRLOCK1____본문이라고 치자____".as_bytes().to_vec();
        let env = wrap_key(&[9u8; 32], "암호암호암호암호열개").unwrap();
        let mut whole = body.clone();
        whole.extend_from_slice(&env);
        whole.extend_from_slice(&(env.len() as u32).to_le_bytes());
        whole.extend_from_slice(b"PXWEND12");
        let (got_body, got_env) = strip_wrap(&whole);
        assert_eq!(got_body, &body[..], "본문이 달라졌다");
        assert_eq!(got_env.unwrap(), &env[..], "열쇠구멍을 못 찾았다");
        // 열쇠구멍이 없는 옛 파일은 통째로 본문이다.
        let (only, none) = strip_wrap(&body);
        assert_eq!(only, &body[..]);
        assert!(none.is_none());
    }
}

#[cfg(test)]
mod backup_safety_tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct Fixture {
        path: PathBuf,
        old: Option<std::ffi::OsString>,
        _guard: std::sync::MutexGuard<'static, ()>,
    }
    impl Fixture {
        fn new() -> Self {
            let guard = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());
            let root = crate::paths::test_fixture_root();
            assert!(root.is_absolute() && root.is_dir());
            let path = root.join(format!("lockbox-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            std::fs::create_dir(&path).unwrap();
            let old = std::env::var_os("PLAYX_RAVEN_HOME");
            std::env::set_var("PLAYX_RAVEN_HOME", &path);
            Self { path, old, _guard: guard }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            if let Some(old) = &self.old { std::env::set_var("PLAYX_RAVEN_HOME", old); }
            else { std::env::remove_var("PLAYX_RAVEN_HOME"); }
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn key_read_failure_preserves_existing_bytes() {
        let fixture = Fixture::new();
        let path = fixture.path.join("cloud-backup.key");
        let invalid_utf8 = [0xff, 0xfe, 0xfd, 0x00];
        std::fs::write(&path, invalid_utf8).unwrap();
        assert!(key_get_or_make().is_err(), "A read error must not replace the existing key");
        assert_eq!(std::fs::read(path).unwrap(), invalid_utf8);
    }

    #[test]
    fn missing_key_with_existing_envelope_never_creates_a_mismatched_key() {
        let fixture = Fixture::new();
        let key_path = fixture.path.join("cloud-backup.key");
        let envelope_path = fixture.path.join("backup-key-envelope");
        let backup_path = fixture.path.join("existing.pxlock");
        let envelope = hex::decode(ENVELOPE).unwrap();
        let backup = hex::decode(LEGACY).unwrap();
        std::fs::write(&envelope_path, &envelope).unwrap();
        std::fs::write(&backup_path, &backup).unwrap();
        assert!(!key_path.exists());
        assert!(key_get_or_make().is_err(), "An orphaned password envelope must never be paired with a newly generated key");
        assert!(!key_path.exists(), "The missing key must remain missing until explicitly recovered");
        assert_eq!(std::fs::read(&envelope_path).unwrap(), envelope);
        assert_eq!(std::fs::read(&backup_path).unwrap(), backup);
        // Restoring the original synthetic key preserves the existing format
        // and lets the password envelope recover that same key again.
        std::fs::write(&key_path, to_paper(&[7u8; 32])).unwrap();
        assert_eq!(key_get_or_make().unwrap(), [7u8; 32]);
        assert_eq!(unwrap_key(&envelope, "synthetic-only-passphrase").unwrap(), [7u8; 32]);
    }

    #[test]
    fn missing_key_does_not_ignore_an_empty_directory_or_link_envelope() {
        let fixture = Fixture::new();
        let key = fixture.path.join("cloud-backup.key");
        let envelope = fixture.path.join("backup-key-envelope");
        std::fs::write(&envelope, b"").unwrap();
        assert!(key_get_or_make().is_err());
        assert!(!key.exists());
        assert_eq!(std::fs::read(&envelope).unwrap(), b"");
        std::fs::remove_file(&envelope).unwrap();
        std::fs::create_dir(&envelope).unwrap();
        assert!(key_get_or_make().is_err());
        assert!(!key.exists());
        assert!(envelope.is_dir());
        std::fs::remove_dir(&envelope).unwrap();
        #[cfg(unix)] {
            std::os::unix::fs::symlink(fixture.path.join("missing-envelope-target"), &envelope).unwrap();
            assert!(key_get_or_make().is_err());
            assert!(!key.exists());
            assert!(std::fs::symlink_metadata(envelope).unwrap().file_type().is_symlink());
        }
    }

    #[test]
    fn malformed_envelope_returns_error_without_panic_or_destination_change() {
        let fixture = Fixture::new();
        let input = fixture.path.join("malformed.pxlock");
        let output = fixture.path.join("existing.bin");
        let mut raw = b"PXRLOCK1".to_vec();
        raw.extend_from_slice(&[0u8; 28]);
        raw.extend_from_slice(&28u32.to_le_bytes());
        raw.extend_from_slice(b"PXWEND12");
        assert_eq!(raw.len(), 48);
        std::fs::write(&input, raw).unwrap();
        std::fs::write(&output, b"previous synthetic bytes").unwrap();
        let result = std::panic::catch_unwind(|| unlock_file(&input, &output, &[7u8; 32]));
        assert!(result.is_ok(), "Malformed envelope must return Err instead of panicking");
        assert!(result.unwrap().is_err());
        assert_eq!(std::fs::read(output).unwrap(), b"previous synthetic bytes");
    }

    // Generated once by the unmodified released lock_file/wrap_key functions
    // from the synthetic plaintext below and the explicit test key [7; 32].
    // Keeping ciphertext bytes fixed detects format/KDF compatibility changes.
    const LEGACY: &str = "5058524c4f434b312ced56544b055a13d82f2d5f3d29b79e40423aac0290fc4f8aae7b9d209ec9546876a7fface78dc6d45bc5d643c13c6c48aa932091227e538cb73e3955f42047ad17a66a855122bf3a45605545408e1e0ad0";
    const ENVELOPE: &str = "505857312ab6c176a59df3725a46a8c33f443bde13641d0d62967026fb644833e0a93ef1e906cef9e6afde78b444ae112b9b3c4a879e712da4fc227afd60a5e1000ad65f20a46c92ae9ecea48a5c5157";

    #[test]
    fn released_plain_and_password_envelope_formats_still_open() {
        let fixture = Fixture::new();
        let expected = b"RavenVault synthetic legacy backup v1\n";
        let legacy = hex::decode(LEGACY).unwrap();
        let envelope = hex::decode(ENVELOPE).unwrap();
        let key = unwrap_key(&envelope, "synthetic-only-passphrase").unwrap();
        assert_eq!(key, [7u8; 32]);
        assert!(unwrap_key(&envelope, "wrong synthetic passphrase").is_err());
        let mut wrapped = legacy.clone();
        wrapped.extend_from_slice(&envelope);
        wrapped.extend_from_slice(&(envelope.len() as u32).to_le_bytes());
        wrapped.extend_from_slice(b"PXWEND12");
        for (name, bytes) in [("legacy.zip.잠김", legacy), ("wrapped.zip.pxlock", wrapped)] {
            let source = fixture.path.join(name);
            let output = fixture.path.join("opened.bin");
            std::fs::write(&source, bytes).unwrap();
            std::fs::write(&output, b"original destination").unwrap();
            assert!(unlock_file(&source, &output, &[8u8; 32]).is_err());
            assert_eq!(std::fs::read(&output).unwrap(), b"original destination");
            unlock_file(&source, &output, &key).unwrap();
            assert_eq!(std::fs::read(output).unwrap(), expected);
        }
    }

    #[test]
    fn new_files_roundtrip_and_tampering_never_overwrites_destination() {
        let fixture = Fixture::new();
        let input = fixture.path.join("plain.bin");
        let encrypted = fixture.path.join("new.pxlock");
        let output = fixture.path.join("output.bin");
        let key = [7u8; 32];
        std::fs::write(&input, b"new synthetic contents").unwrap();
        std::fs::write(fixture.path.join("backup-key-envelope"), hex::decode(ENVELOPE).unwrap()).unwrap();
        lock_file(&input, &encrypted, &key).unwrap();
        let raw = std::fs::read(&encrypted).unwrap();
        let (body, envelope) = strip_wrap(&raw);
        assert_eq!(unwrap_key(envelope.unwrap(), "synthetic-only-passphrase").unwrap(), key);
        unlock_file(&encrypted, &output, &key).unwrap();
        assert_eq!(std::fs::read(&output).unwrap(), b"new synthetic contents");
        for position in [8, 24, 36, body.len() - 1] {
            let mut broken = raw.clone(); broken[position] ^= 1;
            std::fs::write(&encrypted, broken).unwrap();
            std::fs::write(&output, b"keep this destination").unwrap();
            assert!(unlock_file(&encrypted, &output, &key).is_err());
            assert_eq!(std::fs::read(&output).unwrap(), b"keep this destination");
        }
    }

    #[test]
    fn missing_key_is_created_once_and_existing_invalid_keys_are_never_replaced() {
        let fixture = Fixture::new();
        let key = key_get_or_make().unwrap();
        let path = fixture.path.join("cloud-backup.key");
        let saved = std::fs::read(&path).unwrap();
        assert_eq!(key_get_or_make().unwrap(), key);
        assert_eq!(std::fs::read(&path).unwrap(), saved);
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        for invalid in [b"".as_slice(), b"invalid synthetic key".as_slice()] {
            std::fs::write(&path, invalid).unwrap();
            assert!(key_get_or_make().is_err());
            assert_eq!(std::fs::read(&path).unwrap(), invalid);
        }
    }

    #[test]
    fn unreadable_or_malformed_password_envelope_preserves_existing_backup() {
        let fixture = Fixture::new();
        let source = fixture.path.join("plain.bin");
        let output = fixture.path.join("existing.pxlock");
        let envelope = fixture.path.join("backup-key-envelope");
        std::fs::write(&source, b"synthetic source").unwrap();
        std::fs::write(&output, b"previous encrypted synthetic backup").unwrap();
        std::fs::create_dir(&envelope).unwrap();
        assert!(lock_file(&source, &output, &[7u8; 32]).is_err());
        assert_eq!(std::fs::read(&output).unwrap(), b"previous encrypted synthetic backup");
        std::fs::remove_dir(&envelope).unwrap();
        for invalid in [b"".as_slice(), b"PXW1 incomplete".as_slice()] {
            std::fs::write(&envelope, invalid).unwrap();
            assert!(lock_file(&source, &output, &[7u8; 32]).is_err());
            assert_eq!(std::fs::read(&output).unwrap(), b"previous encrypted synthetic backup");
        }
    }
}
