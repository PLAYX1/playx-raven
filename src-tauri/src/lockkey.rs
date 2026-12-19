//! RV-LOCK v1(구매자 열람권) 열쇠 보관 · 열쇠 파일 내보내기/되돌리기 · 결제 거래 읽기.
//!
//! 암호 계산은 전부 화면(TS) 쪽 `core/creator/lock.ts` 가 한다. 이 파일은 **비밀을 디스크에 두고 꺼내는 일**만 한다.
//!
//! ## 🔴 규칙
//!
//! - **상품 열쇠(판매자)를 잃으면 판매자도 영영 못 연다.** 그래서 `lock_key_export` 로 백업 열쇠(52글자)로 한 번 더 잠근 별도 파일
//!   (`.pxlock`)을 사용자가 고른 폴더에 둔다 — 지갑 파일(`.rvwallet`)과 같은 잠금 방식, 이름·내용은 별개다.
//!   지갑 복구 단어에서 파생하지 않는다(키 분리). 화면은 백업 전에는 등록을 막는다.
//! - 이름 규칙: `s.<자산>` 판매자 상품 열쇠 · `b.<txid>` 구매자 열람 개인키 · `k.<자산>` 구매자가 받은 상품 열쇠. 값은 32바이트(hex 64글자).
//! - **덮어쓰지 않는다.** 같은 이름에 다른 값을 쓰려 하면 거절(`EXISTS`) — 이미 팔고 있는 상품의 열쇠를 실수로 바꾸는 사고를 막는다.
//! - 파일은 앱 폴더 `lock-keys/` 안, 유닉스 0600. 비밀은 로그·오류 문구·반환값(`lock_secret_get` 만 예외)에 넣지 않는다.
//! - 잠긴 동안(대기화면·매장용 읽기 전용)에는 이 명령들이 모두 거부된다 — `app_lock::LOCKED_ALLOWED` 에 넣지 않는다.
//! - `lock_tx_info` 는 노드에서 읽기만 한다(`getrawtransaction`). 돈·서명·전송은 없다.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const KIND: &str = "rv-lock-product-key";
const MAX_FILE: u64 = 4096;

fn store_dir() -> PathBuf {
    crate::paths::app_file("lock-keys")
}

/// 이름 검사: 영문·숫자·`.`·`_`·`-` 만, 1~120자, `..` 금지.
pub fn name_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 120
        && !name.contains("..")
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
}

fn hex_ok(h: &str) -> bool {
    h.len() == 64 && h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn path_of(dir: &Path, name: &str) -> Result<PathBuf, String> {
    if !name_ok(name) {
        return Err("열쇠 이름이 올바르지 않아요.".into());
    }
    Ok(dir.join(format!("{name}.key")))
}

/// 새로 쓴다. 이미 있고 같은 값이면 `Ok(false)`(그대로), 다른 값이면 `EXISTS` 오류.
pub fn put_in(dir: &Path, name: &str, hex: &str) -> Result<bool, String> {
    use std::io::Write;
    if !hex_ok(hex) {
        return Err("열쇠 값이 올바르지 않아요.".into());
    }
    let p = path_of(dir, name)?;
    std::fs::create_dir_all(dir).map_err(|_| "열쇠 폴더를 만들지 못했어요. 폴더 권한을 확인해 주세요.".to_string())?;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    match opts.open(&p) {
        Ok(mut f) => {
            f.write_all(format!("{hex}\n").as_bytes()).map_err(|_| "열쇠를 쓰지 못했어요.".to_string())?;
            f.sync_all().map_err(|_| "열쇠를 쓰지 못했어요.".to_string())?;
            Ok(true)
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => match std::fs::read_to_string(&p) {
            Ok(old) if old.trim() == hex => Ok(false),
            Ok(_) => Err("EXISTS:이 이름에는 이미 다른 열쇠가 있어요. 덮어쓰지 않았어요.".into()),
            Err(_) => Err("EXISTS:이 이름의 열쇠 파일을 읽지 못했어요. 덮어쓰지 않았어요.".into()),
        },
        Err(_) => Err("열쇠를 쓰지 못했어요. 폴더 권한을 확인해 주세요.".into()),
    }
}

pub fn get_in(dir: &Path, name: &str) -> Result<Option<String>, String> {
    let p = path_of(dir, name)?;
    match std::fs::read_to_string(&p) {
        Ok(s) => {
            let h = s.trim().to_string();
            if hex_ok(&h) { Ok(Some(h)) } else { Err("열쇠 파일이 손상됐어요. 지우거나 바꾸지 않았어요.".into()) }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("열쇠 파일을 읽지 못했어요.".into()),
    }
}

/// 열쇠 파일 안에 들어갈 글(잠그기 전의 평문).
pub fn payload(asset: &str, key_hex: &str) -> String {
    json!({ "v": 1, "kind": KIND, "asset": asset, "key": key_hex }).to_string()
}
/// 풀린 글에서 (자산, 열쇠) 를 꺼낸다. 모양이 다르면 오류.
pub fn parse_payload(plain: &[u8]) -> Result<(String, String), String> {
    let v: Value = serde_json::from_slice(plain).map_err(|_| "열쇠 파일 내용이 올바르지 않아요.".to_string())?;
    let bad = || "열쇠 파일 내용이 올바르지 않아요.".to_string();
    if v["v"] != 1 || v["kind"] != KIND || v.as_object().map(|o| o.len()) != Some(4) {
        return Err(bad());
    }
    let asset = v["asset"].as_str().ok_or_else(bad)?.to_string();
    let key = v["key"].as_str().ok_or_else(bad)?.to_string();
    if !hex_ok(&key) || asset.is_empty() || asset.len() > 100 || !asset.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_') {
        return Err(bad());
    }
    Ok((asset, key))
}

/// 12-06 폰이 맡긴 상품 문서 곡의 상품 열쇠(`p.<상품 ID>`). 덮어쓰지 않는다(같은 값이면 그대로, 다르면 EXISTS).
pub(crate) fn put_product_key(product_id: &str, hex: &str) -> Result<bool, String> {
    put_in(&store_dir(), &format!("p.{product_id}"), hex)
}
/// 12-06 보관+자동 전달 꾸러미로 받은 열쇠(이름 그대로 — s.<자산> · p.<상품> · door.<창구>). 이미 같은 값이면 그대로.
pub(crate) fn put_named_key(name: &str, hex: &str) -> Result<bool, String> { put_in(&store_dir(), name, hex) }
/// 꾸러미에 싣는 판매 열쇠 전부(s.<자산> · p.<상품> — 창구 열쇠 door.* 는 빼고). 값은 부르는 쪽이 지운다.
pub(crate) fn all_sale_keys() -> Vec<(String, String)> {
    let dir = store_dir();
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            let Some(name) = n.strip_suffix(".key") else { continue };
            if !(name.starts_with("s.") || name.starts_with("p.")) { continue; }
            if let Ok(Some(h)) = get_in(&dir, name) { out.push((name.to_string(), h)); }
        }
    }
    out.sort();
    out
}
pub(crate) fn get_named_key(name: &str) -> Result<Option<String>, String> { get_in(&store_dir(), name) }

#[tauri::command(async)]
pub fn lock_secret_put(name: String, hex: String) -> Result<Value, String> {
    let created = put_in(&store_dir(), &name, &hex)?;
    Ok(json!({ "ok": true, "created": created }))
}

#[tauri::command(async)]
pub fn lock_secret_get(name: String) -> Result<Value, String> {
    Ok(match get_in(&store_dir(), &name)? {
        Some(h) => json!({ "hex": h }),
        None => json!({ "hex": Value::Null }),
    })
}

/// 상품 열쇠 백업 파일을 사용자가 고른 폴더에 **새 파일**로 둔다(덮어쓰기 없음). 백업 열쇠(52글자)로 잠그고, 쓴 뒤 다시 풀어 같은지 확인한다.
pub fn export_into(dir: &Path, asset: &str, dest_dir: &Path, key: &[u8; 32], stamp: &str) -> Result<(PathBuf, u64), String> {
    let hex = get_in(dir, &format!("s.{asset}"))?.ok_or_else(|| "이 상품의 열쇠가 이 컴퓨터에 없어요.".to_string())?;
    let work = dir.join(format!(".export-{}", rand::random::<u64>()));
    let plain = work.join("plain");
    let sealed = work.join("sealed");
    std::fs::create_dir_all(&work).map_err(|_| "임시 폴더를 만들지 못했어요.".to_string())?;
    let result = (|| -> Result<(PathBuf, u64), String> {
        std::fs::write(&plain, payload(asset, &hex)).map_err(|_| "임시 파일을 쓰지 못했어요.".to_string())?;
        crate::lockbox::lock_file(&plain, &sealed, key)?;
        // 다시 풀어 같은지.
        let back = work.join("back");
        crate::lockbox::unlock_file(&sealed, &back, key)?;
        if std::fs::read(&back).map_err(|_| "확인용 파일을 읽지 못했어요.".to_string())? != std::fs::read(&plain).map_err(|_| "확인용 파일을 읽지 못했어요.".to_string())? {
            return Err("백업 파일을 확인하지 못했어요. 파일을 만들지 않았어요.".into());
        }
        let name = format!("ravenvault-lockkey-{asset}-{stamp}.pxlock");
        let dest = dest_dir.join(&name);
        use std::io::Write;
        let bytes = std::fs::read(&sealed).map_err(|_| "백업 파일을 읽지 못했어요.".to_string())?;
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&dest)
            .map_err(|_| "그 폴더에 새 파일을 만들지 못했어요(같은 이름이 있거나 쓸 수 없는 폴더예요).".to_string())?;
        f.write_all(&bytes).and_then(|_| f.sync_all()).map_err(|_| { let _ = std::fs::remove_file(&dest); "백업 파일을 쓰지 못했어요.".to_string() })?;
        // 쓴 파일을 다시 읽어 푼다.
        let check = work.join("check");
        let again = crate::lockbox::unlock_file(&dest, &check, key).and_then(|_| std::fs::read(&check).map_err(|_| "읽지 못했어요".to_string()));
        if again.map(|b| b == std::fs::read(&plain).unwrap_or_default()) != Ok(true) {
            let _ = std::fs::remove_file(&dest);
            return Err("쓴 파일을 다시 확인하지 못했어요. 파일을 지웠어요.".into());
        }
        Ok((dest, bytes.len() as u64))
    })();
    let _ = std::fs::remove_dir_all(&work);
    result
}

/// 산 파일을 저장할 때 쓸 수 있는 확장자(core product-file.ts SNIFF_OF 와 같은 표) + 나머지 전부 `bin`.
const SAVE_EXT: &[&str] = &["pdf", "epub", "zip", "png", "jpg", "jpeg", "webp", "gif", "mp4", "mp3", "m4a", "wav", "flac", "ogg", "opus", "bin"];
const SAVE_MAX: usize = 210 * 1024 * 1024;

/// 저장할 자리: 확장자는 화면이 실제 내용으로 정한 `ext` 만. 고른 이름이 다르게 끝나면 뒤에 붙인다 —
/// 그 이름은 저장 창이 묻지 않은 이름이라, 이미 있는 파일이면 덮어쓰지 않고 그만둔다.
pub fn received_path(path: &str, ext: &str) -> Result<PathBuf, String> {
    if !SAVE_EXT.contains(&ext) {
        return Err("이 형식으로는 저장하지 않아요.".into());
    }
    let p = PathBuf::from(path);
    if !p.is_absolute() || p.file_name().is_none() {
        return Err("저장할 곳을 다시 골라 주세요.".into());
    }
    if p.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case(ext)) {
        return Ok(p);
    }
    let mut name = p.into_os_string();
    name.push(format!(".{ext}"));
    let p = PathBuf::from(name);
    if p.exists() {
        return Err("같은 이름의 파일이 이미 있어요. 다른 이름으로 저장해 주세요.".into());
    }
    Ok(p)
}

/// 저절로 실행되거나 사람 눈에 안 보이는 자리. 폴더 링크를 다 푼 **진짜 경로**로 본다.
fn place_ok(dir: &Path) -> bool {
    const AUTO: &[&str] = &["launchagents", "launchdaemons", "startupitems", "startup", "autostart", "login items"];
    !dir.components().any(|c| { let n = c.as_os_str().to_string_lossy().to_lowercase(); (n.starts_with('.') && n.len() > 1) || AUTO.contains(&n.as_str()) })
        && !crate::paths::app_file("x").parent().and_then(|p| p.canonicalize().ok()).is_some_and(|home| dir.starts_with(home))
}
/// 고른 자리에 쓴다: 링크는 따라가지 않고(그 이름이 링크면 그만둔다), 옆에 다 쓴 뒤 이름만 바꾼다. 저장 창에서 이미 있는 이름을 고르면 창이 덮어쓸지 먼저 묻는다.
pub fn received_write(path: &Path, ext: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    use std::io::Write;
    let fail = || "이 자리에 저장하지 못했어요. 다른 폴더를 골라 주세요.".to_string();
    let to = received_path(&path.to_string_lossy(), ext)?;
    let dir = to.parent().and_then(|d| d.canonicalize().ok()).ok_or_else(fail)?;
    let name = to.file_name().ok_or_else(fail)?;
    if !place_ok(&dir) || name.to_string_lossy().starts_with('.') { return Err("이 폴더에는 저장하지 않아요. 문서나 다운로드 같은 폴더를 골라 주세요.".into()); }
    let to = dir.join(name);
    if std::fs::symlink_metadata(&to).is_ok_and(|m| !m.file_type().is_file()) { return Err("같은 이름의 바로가기나 폴더가 있어요. 다른 이름으로 저장해 주세요.".into()); }
    let tmp = dir.join(format!("ravenvault-{}.part", hex::encode(rand::random::<[u8; 8]>())));
    let done = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp).and_then(|mut f| { f.write_all(bytes)?; f.sync_all() }).and_then(|_| std::fs::rename(&tmp, &to));
    if done.is_err() { let _ = std::fs::remove_file(&tmp); return Err(fail()); }
    Ok(to)
}
pub const ERR_SAVE_LOCKED: &str = "앱이 잠겨서 저장하지 않았어요. 잠금을 풀고 다시 저장해 주세요.";
/// 저장 창을 띄운 뒤의 쓰기: 창이 떠 있는 동안 **한 번이라도 잠겼으면**(다시 풀었어도) 쓰지 않는다.
fn picked_write(epoch: u64, path: &Path, ext: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    if !crate::app_lock::still_unlocked(epoch) { return Err(ERR_SAVE_LOCKED.into()); }
    received_write(path, ext, bytes)
}
/// 이번에 저장한 파일들(「폴더에서 보기」가 여는 것은 이 목록뿐 — 화면은 경로를 넘기지 못한다).
static SAVED: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

/// 산 파일(화면이 풀고 내용까지 확인한 것)을 저장한다. **저장 창은 여기서 열고, 사람이 고른 자리에만 쓴다**(화면은 이름만 권한다). 실행하거나 열지 않는다.
/// 답: 그만두면 null, 저장하면 { saved: 번호, size }.
#[tauri::command]
pub async fn received_file_save(app: tauri::AppHandle, name: String, ext: String, data: String) -> Result<Value, String> {
    use tauri_plugin_dialog::DialogExt;
    let epoch = crate::app_lock::unlocked_epoch().ok_or(ERR_SAVE_LOCKED)?;
    if !SAVE_EXT.contains(&ext.as_str()) { return Err("이 형식으로는 저장하지 않아요.".into()); }
    if data.len() > SAVE_MAX / 3 * 4 { return Err("파일이 너무 커요.".into()); }
    let bytes = crate::cert_assets::b64_decode(&data).ok_or("파일을 읽지 못했어요.")?;
    drop(data);
    let hint: String = name.chars().filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':')).take(120).collect();
    let e = ext.clone();
    let picked = tokio::task::spawn_blocking(move || app.dialog().file().set_file_name(hint.trim_start_matches('.')).add_filter(e.to_uppercase(), &[e.as_str()]).blocking_save_file())
        .await.map_err(|_| "저장 창을 열지 못했어요.".to_string())?;
    let Some(p) = picked else { return Ok(Value::Null) };
    let p = p.into_path().map_err(|_| "저장할 곳을 다시 골라 주세요.".to_string())?;
    let size = bytes.len();
    let to = tokio::task::spawn_blocking(move || picked_write(epoch, &p, &ext, &bytes)).await.map_err(|_| "이 자리에 저장하지 못했어요. 다른 폴더를 골라 주세요.".to_string())??;
    let mut l = SAVED.lock().map_err(|_| "저장 목록 오류")?;
    l.push(to);
    Ok(json!({ "saved": l.len() - 1, "size": size }))
}
/// 저장한 파일이 있는 폴더를 연다(파일은 열지 않는다).
#[tauri::command]
pub async fn received_file_reveal(saved: usize) -> Result<(), String> {
    let p = SAVED.lock().ok().and_then(|l| l.get(saved).cloned()).ok_or("저장한 파일을 찾지 못했어요.")?;
    if !p.is_file() { return Err("파일이 옮겨졌거나 지워졌어요.".into()); }
    tauri_plugin_opener::reveal_item_in_dir(p).map_err(|_| "폴더를 열지 못했어요.".to_string())
}

#[tauri::command(async)]
pub fn lock_key_export(asset: String, dest: String) -> Result<Value, String> {
    if !name_ok(&asset) {
        return Err("상품 이름이 올바르지 않아요.".into());
    }
    let dest_dir = crate::walletfile::check_dest(&dest)?;
    let key = crate::lockbox::key_get_or_make()?;
    let stamp = crate::walletfile::stamp_name(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0));
    let (path, size) = export_into(&store_dir(), &asset, &dest_dir, &key, &stamp)?;
    Ok(json!({ "ok": true, "path": path.to_string_lossy(), "folder": dest_dir.to_string_lossy(), "size": size, "verified": true }))
}

/// 백업 파일을 풀어 이 컴퓨터에 되돌린다. 같은 상품에 다른 열쇠가 이미 있으면 거절한다.
pub fn import_from(dir: &Path, file: &Path, paper: &str) -> Result<String, String> {
    let meta = std::fs::metadata(file).map_err(|_| "파일을 열 수 없어요.".to_string())?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return Err("열쇠 백업 파일이 아니에요.".into());
    }
    let k = crate::lockbox::from_paper(paper)?;
    let work = dir.join(format!(".import-{}", rand::random::<u64>()));
    std::fs::create_dir_all(&work).map_err(|_| "임시 폴더를 만들지 못했어요.".to_string())?;
    let out = work.join("plain");
    let r = crate::lockbox::unlock_file(file, &out, &k)
        .and_then(|_| std::fs::read(&out).map_err(|_| "읽지 못했어요".to_string()))
        .and_then(|b| parse_payload(&b));
    let _ = std::fs::remove_dir_all(&work);
    let (asset, key) = r?;
    put_in(dir, &format!("s.{asset}"), &key)?;
    Ok(asset)
}

#[tauri::command(async)]
pub fn lock_key_import(file: String, key: String) -> Result<Value, String> {
    let asset = import_from(&store_dir(), Path::new(&file), &key)?;
    Ok(json!({ "ok": true, "asset": asset }))
}

/* ── 결제 거래 읽기(판매자 검사·구매자 서명 주소 찾기) ─────────────────────── */

fn sats(v: &Value) -> Option<i64> {
    // 노드는 금액을 RVN 소수로 준다. 부동소수 오차를 반올림으로 없앤다(1 RVN = 1e8 atoms).
    v.as_f64().map(|f| (f * 1e8).round() as i64).filter(|n| *n >= 0)
}

/// 입력 서명에서 낸 사람 주소 — 가장 흔한 모양(`<서명> <공개키>` 딱 두 조각 · P2PKH)일 때만. 12-17 장터 구매 가짜 코인 시험에서 드러남:
/// 이 앱의 노드는 txindex 를 켜지 않는다 → 이전 거래의 출력이 다 쓰이면 노드가 그 거래를 못 찾아 **결제를 확인 못 하고 파일을 영영 못 보냈다.**
///
/// ## 속일 수 있나(12-17 검토)
/// 노드가 받아 준 거래라도 이전 출력이 P2PKH 가 **아닐 수는 있다**: 거래를 만든 사람이 `OP_2DROP OP_1` 같은 맨 스크립트 동전을 쓰면서 `<아무 글> <남의 공개키>` 를 적으면
/// 여기서는 「남」이 낸 것처럼 읽힌다. 그래도 남의 결제로 물건을 받지는 못한다:
///   ① 입력 서명 칸은 **그 거래를 만든(=돈을 낸) 사람**이 적는다. 다른 사람이 확정된 거래의 칸을 바꿀 수 없다 — 잘못 적으면 자기 돈으로 남에게 물건을 주는 것뿐이다.
///   ② 열람 요청에는 여기서 나온 주소의 **메시지 서명**이 따로 필요하다(core checkProductLockRequest). 산 사람의 거래 번호만 알아서는 그 주소로 서명할 수 없다.
///   ③ 보통 지갑의 P2SH·여러 서명·P2PK 입력은 이 모양이 아니라 여기서 걸러진다(여러 서명은 빈 조각으로 시작, P2PK 는 조각 하나, P2SH 는 마지막 조각이 스크립트).
/// 그래서 순서는: 노드·내 지갑의 이전 거래 → 주소 색인(이 앱 노드는 켜 둔다) → 둘 다 없을 때만 이 모양. 색인이 「아니다」라고 하면 거절한다.
/// 돈을 **내보내는** 길(원격 판매 전달·직원 환불)은 이 모양만으로 믿지 않는다(`input_owner`).
fn payer_of_script_sig(hexs: &str) -> Option<String> {
    let b = hex::decode(hexs).ok()?;
    let n = *b.first()? as usize;
    if !(9..=73).contains(&n) { return None; }
    let sig = b.get(1..1 + n)?;
    if sig[0] != 0x30 { return None; }
    let rest = b.get(1 + n..)?;
    let m = *rest.first()? as usize;
    let key = rest.get(1..)?;
    let shape = matches!((m, key.first()), (33, Some(2 | 3)) | (65, Some(4)));
    (shape && key.len() == m).then(|| crate::words::base58check(crate::words::MAINNET, &crate::btc::hash160(key)))
}

/// 거래 한 건: 노드에서, 없으면(색인 없는 노드 · 출력이 다 쓰임) 내 지갑에서.
pub(crate) async fn read_tx(txid: &str) -> Option<Value> { find_tx(txid).await.ok().flatten() }
const ERR_TX_READ: &str = "노드에서 거래를 읽지 못했어요. 노드가 켜져 있는지 확인해 주세요.";
/// 노드의 답이 「그런 거래가 없다」(-5)인가. 꺼짐·바쁨·켜지는 중·그 밖의 오류는 아니다. 순수(시험).
fn says_none(e: &crate::raven::RpcFailure) -> bool { e.code == Some(-5) }
/// `read_tx` 와 같되 **「없다」(Ok(None))와 「못 읽었다」(Err)를 가른다.**
async fn find_tx(txid: &str) -> Result<Option<Value>, String> {
    use crate::raven::call_rpc_detailed;
    let raw = match call_rpc_detailed("getrawtransaction", json!([txid, true])).await { Ok(t) => return Ok(Some(t)), Err(e) => says_none(&e) };
    let w = match call_rpc_detailed("gettransaction", json!([txid, true])).await {
        Ok(w) => w,
        Err(e) if raw && says_none(&e) => return Ok(None),
        Err(_) => return Err(ERR_TX_READ.into()),
    };
    let mut t = call_rpc_detailed("decoderawtransaction", json!([w["hex"].as_str().ok_or(ERR_TX_READ)?])).await.map_err(|_| ERR_TX_READ)?;
    if t["txid"] != txid { return Err(ERR_TX_READ.into()); }
    t["confirmations"] = w["confirmations"].clone();
    t["blockhash"] = w["blockhash"].clone();
    Ok(Some(t))
}
pub(crate) async fn height_of(tx: &Value) -> Option<i64> {
    crate::raven::call_rpc("getblockheader", json!([tx["blockhash"].as_str()?])).await.ok().and_then(|b| b["height"].as_i64())
}
/// 주소 색인 답에 「이 거래의 i 번째 입력이 이 주소의 동전을 썼다」가 있나. 순수(시험).
fn index_row(rows: &Value, txid: &str, i: usize) -> bool {
    rows.as_array().is_some_and(|l| l.iter().any(|r| r["txid"] == txid && r["index"].as_u64() == Some(i as u64) && r["satoshis"].as_i64().is_some_and(|s| s < 0)))
}
/// 주소 색인에 묻는다. None = 색인이 없거나 아직 확정 전이라 모름.
async fn index_says(tx: &Value, i: usize, address: &str, height: Option<i64>) -> Option<bool> {
    let h = height?;
    let a = crate::product_buy::node_addr(address);
    let rows = crate::raven::call_rpc("getaddressdeltas", json!([{ "addresses": [a], "start": h, "end": h }])).await.ok()?;
    Some(index_row(&rows, tx["txid"].as_str()?, i))
}
/// 이 입력이 쓴 동전의 주인(보통 주소 하나일 때만). **확인된 기록**(이전 거래 · 주소 색인)에서만 — 입력 서명의 모양만으로는 None.
pub(crate) async fn input_owner(tx: &Value, i: usize, height: Option<i64>) -> Option<String> {
    let vin = &tx["vin"][i];
    let (prev, n) = (vin["txid"].as_str()?, vin["vout"].as_u64()?);
    if let Some(p) = read_tx(prev).await {
        let o = p["vout"].as_array()?.iter().find(|o| o["n"].as_u64() == Some(n))?;
        let a = o["scriptPubKey"]["addresses"].as_array().filter(|a| a.len() == 1)?;
        return (o["scriptPubKey"]["type"] == "pubkeyhash").then(|| a[0].as_str().map(str::to_string)).flatten();
    }
    let a = payer_of_script_sig(vin["scriptSig"]["hex"].as_str()?)?;
    (index_says(tx, i, &a, height).await == Some(true)).then(|| crate::product_buy::node_addr(&a))
}

/// `getrawtransaction <txid> true` 결과와 입력이 쓴 이전 거래들 → 화면이 쓰는 요약. 순수 함수 — 시험.
pub fn tx_info_from(tx: &Value, prevs: &std::collections::HashMap<String, Value>, block_height: Option<i64>) -> Result<Value, String> {
    let bad = || "거래를 읽지 못했어요.".to_string();
    let txid = tx["txid"].as_str().ok_or_else(bad)?;
    let mut inputs: Vec<String> = Vec::new();
    for vin in tx["vin"].as_array().ok_or_else(bad)? {
        if vin.get("coinbase").is_some() {
            continue;
        }
        let prev = vin["txid"].as_str().ok_or_else(bad)?;
        let n = vin["vout"].as_u64().ok_or_else(bad)? as usize;
        let a = match prevs.get(prev) {
            Some(ptx) => ptx["vout"][n]["scriptPubKey"]["addresses"][0].as_str().or_else(|| ptx["vout"][n]["scriptPubKey"]["address"].as_str()).map(str::to_string),
            None => Some(vin["scriptSig"]["hex"].as_str().and_then(payer_of_script_sig).ok_or_else(bad)?),
        };
        if let Some(a) = a {
            if !inputs.contains(&a) {
                inputs.push(a);
            }
        }
    }
    let mut outputs = Vec::new();
    for o in tx["vout"].as_array().ok_or_else(bad)? {
        let atoms = sats(&o["value"]).ok_or_else(bad)?;
        let script = o["scriptPubKey"]["hex"].as_str().ok_or_else(bad)?;
        outputs.push(json!({ "atoms": atoms.to_string(), "scriptHex": script }));
    }
    Ok(json!({
        "txid": txid,
        "confirmations": tx["confirmations"].as_i64().unwrap_or(0).max(0),
        "blockHeight": block_height,
        "inputAddresses": inputs,
        "outputs": outputs,
    }))
}

#[tauri::command]
pub async fn lock_tx_info(txid: String) -> Result<Value, String> {
    if txid.len() != 64 || !txid.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err("거래 번호가 올바르지 않아요.".into());
    }
    // 받은 돈을 벌써 옮겨 출력이 다 쓰인 거래도 내 지갑에는 있다(find_tx).
    let Some(tx) = find_tx(&txid).await? else {
        // 「없다」(null)는 다 따라잡은 노드가 답했을 때만. 따라잡는 중이면 아직 못 본 것일 수 있다.
        return if crate::product_buy::synced().await { Ok(Value::Null) } else { Err("노드가 아직 공개 장부를 따라잡는 중이에요. 잠시 뒤 다시 해 주세요.".into()) };
    };
    let height = height_of(&tx).await;
    let mut prevs = std::collections::HashMap::new();
    if let Some(vins) = tx["vin"].as_array() {
        if vins.len() > 50 {
            return Err("입력이 너무 많은 거래라 읽지 않아요.".into());
        }
        for (i, vin) in vins.iter().enumerate() {
            let Some(p) = vin["txid"].as_str() else { continue };
            if prevs.contains_key(p) { continue; }
            if let Some(ptx) = read_tx(p).await { prevs.insert(p.to_string(), ptx); continue; }
            // 이전 거래가 없다 → 주소 색인에 묻는다. 「그 주소 동전이 아니다」면 거절, 색인이 없으면 tx_info_from 이 입력 서명에서 주소를 읽는다.
            let a = vin["scriptSig"]["hex"].as_str().and_then(payer_of_script_sig).ok_or("거래를 읽지 못했어요.")?;
            if index_says(&tx, i, &a, height).await == Some(false) { return Err("돈을 보낸 주소를 확인하지 못했어요. 거래를 직접 확인해 주세요.".into()); }
        }
    }
    tx_info_from(&tx, &prevs, height)
}

/* ── 암호문 구간 읽기(구매자 복호용) ────────────────────────────────────────
 * 기존 `creator_cid_read` 는 통째로 25MB 까지만 읽는다. 곡 하나가 최대 200MB 라 구간으로 읽는다(IPFS `cat?offset=&length=`).
 * 읽기 전용 — 평문은 여기를 지나지 않는다(암호문 그대로). 한 번에 8MB 까지. */
const IPFS_API: crate::ports::Addr = crate::ports::IPFS_API;
pub const RANGE_MAX: u64 = 8 * 1024 * 1024;
pub const RANGE_OFFSET_MAX: u64 = 520 * 1024 * 1024;

/// 요청 구간이 허용 범위인가(순수 — 시험).
pub fn range_ok(cid: &str, offset: u64, length: u64) -> Result<(), String> {
    if !(cid.len() == 46 && cid.starts_with("Qm") && cid.bytes().all(|b| b.is_ascii_alphanumeric())) {
        return Err("CID 모양이 아니에요(Qm… 46자).".into());
    }
    if length == 0 || length > RANGE_MAX || offset > RANGE_OFFSET_MAX {
        return Err("읽을 구간이 허용 범위를 넘었어요.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn lock_cid_range(cid: String, offset: u64, length: u64) -> Result<Value, String> {
    let cid = cid.trim().to_string();
    range_ok(&cid, offset, length)?;
    let r = reqwest::Client::new()
        .post(format!("{IPFS_API}/cat?arg={cid}&offset={offset}&length={length}"))
        .timeout(std::time::Duration::from_secs(60))
        .send()
        .await
        .map_err(|_| "IPFS 에 닿지 못했어요. IPFS 가 켜져 있는지 확인해 주세요.".to_string())?;
    if !r.status().is_success() {
        return Err("이 파일을 지금 받을 수 없어요.".into());
    }
    let bytes = r.bytes().await.map_err(|_| "받는 중에 끊겼어요.".to_string())?;
    if bytes.len() as u64 > length {
        return Err("받은 크기가 요청보다 커요.".into());
    }
    Ok(json!({ "size": bytes.len(), "data": crate::cert_assets::b64_encode(&bytes) }))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);
    impl Dir {
        fn new(tag: &str) -> Self {
            let p = crate::paths::test_fixture_root().join(format!("lockkey-{tag}-{}", rand::random::<u32>()));
            std::fs::create_dir_all(&p).unwrap();
            Dir(p)
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    const K1: &str = "0101010101010101010101010101010101010101010101010101010101010101";
    const K2: &str = "0202020202020202020202020202020202020202020202020202020202020202";

    #[test]
    fn names_are_restricted() {
        for ok in ["s.RV.M.SONG", "b.ab12", "k.RV.X.A_B-1"] {
            assert!(name_ok(ok), "{ok}");
        }
        for bad in ["", "a/b", "..", "a..b", "a b", "한글", &"x".repeat(121), "a\\b"] {
            assert!(!name_ok(bad), "{bad}");
        }
    }

    #[test]
    fn put_get_never_overwrites_a_different_key() {
        let d = Dir::new("put");
        assert_eq!(put_in(&d.0, "s.RV.M.SONG", K1).unwrap(), true);
        assert_eq!(get_in(&d.0, "s.RV.M.SONG").unwrap().as_deref(), Some(K1));
        assert_eq!(put_in(&d.0, "s.RV.M.SONG", K1).unwrap(), false, "same value is a no-op");
        let e = put_in(&d.0, "s.RV.M.SONG", K2).unwrap_err();
        assert!(e.starts_with("EXISTS:"), "{e}");
        assert_eq!(get_in(&d.0, "s.RV.M.SONG").unwrap().as_deref(), Some(K1), "old key untouched");
        assert_eq!(get_in(&d.0, "s.none").unwrap(), None);
        assert!(put_in(&d.0, "s.bad", "zz").is_err());
        assert!(put_in(&d.0, "../escape", K1).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(d.0.join("s.RV.M.SONG.key")).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        // 손상된 파일은 읽지 못하고, 덮어쓰지도 않는다.
        std::fs::write(d.0.join("s.broken.key"), "not hex").unwrap();
        assert!(get_in(&d.0, "s.broken").is_err());
        assert!(put_in(&d.0, "s.broken", K1).unwrap_err().starts_with("EXISTS:"));
    }

    #[test]
    fn payload_round_trip_and_strict_shape() {
        let p = payload("RV.M.SONG", K1);
        assert_eq!(parse_payload(p.as_bytes()).unwrap(), ("RV.M.SONG".to_string(), K1.to_string()));
        for bad in [
            r#"{"v":2,"kind":"rv-lock-product-key","asset":"RV.M.A","key":"0101010101010101010101010101010101010101010101010101010101010101"}"#,
            r#"{"v":1,"kind":"other","asset":"RV.M.A","key":"0101010101010101010101010101010101010101010101010101010101010101"}"#,
            r#"{"v":1,"kind":"rv-lock-product-key","asset":"RV.M.A","key":"short"}"#,
            r#"{"v":1,"kind":"rv-lock-product-key","asset":"RV.M.A","key":"0101010101010101010101010101010101010101010101010101010101010101","x":1}"#,
            r#"{"v":1,"kind":"rv-lock-product-key","asset":"../x","key":"0101010101010101010101010101010101010101010101010101010101010101"}"#,
            "[]", "",
        ] {
            assert!(parse_payload(bad.as_bytes()).is_err(), "{bad}");
        }
    }

    #[test]
    fn export_then_import_restores_the_key_and_refuses_wrong_paper_key() {
        let _env = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());   // 앱 자료 폴더를 바꾸는 다른 시험과 겹치지 않게(백업 암호 정보를 거기서 읽는다)
        let d = Dir::new("export");
        let store = d.0.join("store");
        let dest = d.0.join("dest");
        std::fs::create_dir_all(&dest).unwrap();
        put_in(&store, "s.RV.M.SONG", K1).unwrap();
        let backup_key = [9u8; 32];
        let (path, size) = export_into(&store, "RV.M.SONG", &dest, &backup_key, "20261013-000000").unwrap();
        assert!(path.file_name().unwrap().to_string_lossy().ends_with(".pxlock"));
        assert!(size > 0 && size < MAX_FILE);
        // 파일에는 열쇠 글자가 평문으로 없다.
        let raw = std::fs::read(&path).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains(K1));
        // 같은 이름으로 다시 내보내면 덮어쓰지 않고 거절.
        assert!(export_into(&store, "RV.M.SONG", &dest, &backup_key, "20261013-000000").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), raw, "existing backup untouched");
        // 다른 컴퓨터(빈 저장소)로 되돌린다.
        let fresh = d.0.join("fresh");
        let paper = crate::lockbox::to_paper(&backup_key);
        assert_eq!(import_from(&fresh, &path, &paper).unwrap(), "RV.M.SONG");
        assert_eq!(get_in(&fresh, "s.RV.M.SONG").unwrap().as_deref(), Some(K1));
        // 틀린 52글자 열쇠 → 거절, 아무것도 안 둠.
        let other = d.0.join("other");
        assert!(import_from(&other, &path, &crate::lockbox::to_paper(&[8u8; 32])).is_err());
        assert_eq!(get_in(&other, "s.RV.M.SONG").unwrap(), None);
        // 이미 다른 열쇠가 있는 상품에는 덮어쓰지 않는다.
        let clash = d.0.join("clash");
        put_in(&clash, "s.RV.M.SONG", K2).unwrap();
        assert!(import_from(&clash, &path, &paper).unwrap_err().starts_with("EXISTS:"));
        assert_eq!(get_in(&clash, "s.RV.M.SONG").unwrap().as_deref(), Some(K2));
        // 임시 평문은 남지 않는다.
        for sub in [&store, &fresh, &other, &clash] {
            for e in std::fs::read_dir(sub).unwrap().flatten() {
                assert!(!e.file_name().to_string_lossy().starts_with('.'), "temp left: {:?}", e.file_name());
            }
        }
        // 열쇠 없는 상품은 내보낼 수 없다.
        assert!(export_into(&store, "RV.M.NONE", &dest, &backup_key, "x").is_err());
        // 큰 파일·가짜 파일.
        let junk = d.0.join("junk.pxlock");
        std::fs::write(&junk, vec![0u8; 5000]).unwrap();
        assert!(import_from(&fresh, &junk, &paper).is_err());
    }

    #[test]
    fn range_requests_are_bounded() {
        let cid = format!("Qm{}", "a".repeat(44));
        assert!(range_ok(&cid, 0, 65576).is_ok());
        assert!(range_ok(&cid, RANGE_OFFSET_MAX, RANGE_MAX).is_ok());
        for (c, o, l) in [("x", 0, 10), (cid.as_str(), 0, 0), (cid.as_str(), 0, RANGE_MAX + 1), (cid.as_str(), RANGE_OFFSET_MAX + 1, 10)] {
            assert!(range_ok(c, o, l).is_err(), "{c} {o} {l}");
        }
        assert!(range_ok(&format!("Qm{}/../x", "a".repeat(40)), 0, 10).is_err());
    }

    #[test]
    fn tx_info_reads_inputs_outputs_and_confirmations() {
        let tx = json!({ "txid": "aa", "confirmations": 7,
            "vin": [{ "txid": "p1", "vout": 1 }, { "txid": "p1", "vout": 0 }, { "coinbase": "00" }],
            "vout": [{ "value": 285.0, "scriptPubKey": { "hex": "76a914aa88ac" } }, { "value": 0.00000001, "scriptPubKey": { "hex": "6a02aabb" } }] });
        let mut prevs = std::collections::HashMap::new();
        prevs.insert("p1".to_string(), json!({ "vout": [{ "scriptPubKey": { "addresses": ["RAAA"] } }, { "scriptPubKey": { "addresses": ["RBBB"] } }] }));
        let info = tx_info_from(&tx, &prevs, Some(2000)).unwrap();
        assert_eq!(info["confirmations"], 7);
        assert_eq!(info["blockHeight"], 2000);
        assert_eq!(info["inputAddresses"], json!(["RBBB", "RAAA"]));
        assert_eq!(info["outputs"][0]["atoms"], "28500000000");
        assert_eq!(info["outputs"][1]["atoms"], "1");
        // 이전 거래를 못 읽으면 지어내지 않고 오류.
        assert!(tx_info_from(&tx, &std::collections::HashMap::new(), None).is_err());
        // 멤풀 거래: confirmations 없음 → 0, 블록 높이 null.
        let mem = json!({ "txid": "bb", "vin": [], "vout": [] });
        let m = tx_info_from(&mem, &std::collections::HashMap::new(), None).unwrap();
        assert_eq!((m["confirmations"].as_i64(), m["blockHeight"].is_null()), (Some(0), true));
    }

    #[test]
    fn 이전_거래가_없으면_입력_서명에서_낸_주소를_읽는다() {
        let key = hex::decode("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798").unwrap();   // 비밀키 1 의 공개키(공개된 값)
        let want = crate::words::base58check(crate::words::MAINNET, &crate::btc::hash160(&key));
        let sig = |first: u8| { let mut v = vec![71u8, first]; v.extend([1u8; 70]); v };
        let with = |mut s: Vec<u8>, k: &[u8]| { s.push(k.len() as u8); s.extend(k); hex::encode(s) };
        let good = with(sig(0x30), &key);
        let tx = |h: &str| json!({ "txid": "aa", "confirmations": 1, "vin": [{ "txid": "p1", "vout": 0, "scriptSig": { "hex": h } }, { "txid": "p2", "vout": 3, "scriptSig": { "hex": h } }], "vout": [] });
        let none = std::collections::HashMap::new();
        assert_eq!(tx_info_from(&tx(&good), &none, None).unwrap()["inputAddresses"], json!([want]));
        // 다른 모양(여러 사람 서명·꼬리 글자·공개키 아님·빈 칸)은 지어내지 않고 오류.
        for bad in [String::new(), "00".into(), with(sig(0x31), &key), with(sig(0x30), &key[..32]), with(sig(0x30), &[5u8; 33]), format!("{good}00"), format!("00{good}"), hex::encode(sig(0x30))] {
            assert!(tx_info_from(&tx(&bad), &none, None).is_err(), "{bad}");
        }
    }

    #[test]
    fn 산_파일은_정해진_확장자로만_저장한다() {
        let d = Dir::new("save");
        let at = |n: &str| d.0.join(n).to_string_lossy().to_string();
        assert_eq!(received_path(&at("책.pdf"), "pdf").unwrap(), d.0.join("책.pdf"));
        assert_eq!(received_path(&at("책.PDF"), "pdf").unwrap(), d.0.join("책.PDF"));
        // 사람이 이름을 exe 로 바꿔 적어도 실제 내용의 확장자가 뒤에 붙는다.
        assert_eq!(received_path(&at("책.exe"), "bin").unwrap(), d.0.join("책.exe.bin"));
        for bad in ["exe", "html", "lnk", "PDF", "", "pdf/../x"] { assert!(received_path(&at("책"), bad).is_err(), "{bad}"); }
        assert!(received_path("책.pdf", "pdf").is_err());
        std::fs::write(d.0.join("책.pdf"), b"old").unwrap();
        assert!(received_path(&at("책"), "pdf").is_err(), "묻지 않은 이름으로 덮어쓰지 않는다");
        let to = received_write(&d.0.join("새 책.pdf"), "pdf", b"%PDF").unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), b"%PDF");
        assert!(std::fs::read_dir(&d.0).unwrap().all(|f| !f.unwrap().file_name().to_string_lossy().ends_with(".part")), "쓰던 조각이 남지 않는다");
        // 저장 창이 덮어쓰기를 물어본 이름은 바꿔 쓴다.
        received_write(&d.0.join("새 책.pdf"), "pdf", b"%PDF2").unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), b"%PDF2");
    }
    #[cfg(unix)]
    #[test]
    fn 링크와_숨김_폴더와_저절로_실행되는_폴더에는_저장하지_않는다() {
        let d = Dir::new("save-link");
        let victim = d.0.join("victim.pdf");
        std::fs::write(&victim, b"mine").unwrap();
        std::os::unix::fs::symlink(&victim, d.0.join("책.pdf")).unwrap();
        assert!(received_write(&d.0.join("책.pdf"), "pdf", b"%PDF").is_err());
        assert_eq!(std::fs::read(&victim).unwrap(), b"mine", "링크가 가리키는 파일은 그대로");
        for bad in [".config", "LaunchAgents", "Startup", "autostart"] {
            let dir = d.0.join(bad); std::fs::create_dir_all(&dir).unwrap();
            assert!(received_write(&dir.join("책.pdf"), "pdf", b"%PDF").is_err(), "{bad}");
        }
        // 겉 이름은 멀쩡해도 숨김 폴더로 이어진 바로가기 폴더면 거절.
        std::os::unix::fs::symlink(d.0.join(".config"), d.0.join("문서")).unwrap();
        assert!(received_write(&d.0.join("문서/책.pdf"), "pdf", b"%PDF").is_err());
        assert!(received_write(&d.0.join(".숨김.pdf"), "pdf", b"%PDF").is_err());
    }
    #[test]
    fn 저장_명령은_경로를_받지_않는다() {
        let me = include_str!("lockkey.rs");
        let f = &me[me.find("pub async fn received_file_save").unwrap()..];
        assert!(!f.lines().next().unwrap().contains("path") && f.find("blocking_save_file").unwrap() < f.find("picked_write").unwrap());
        assert!(f.find("unlocked_epoch").unwrap() < f.find("blocking_save_file").unwrap(), "잠금 차례는 저장 창을 열기 전에 적는다");
    }
    #[test]
    fn 저장_창이_떠_있는_동안_잠갔다_풀면_쓰지_않는다() {
        let d = Dir::new("epoch");
        let to = d.0.join("책.pdf");
        let epoch = crate::app_lock::unlocked_epoch().unwrap();
        crate::app_lock::lock_in_memory_for_test();
        assert_eq!(picked_write(epoch, &to, "pdf", b"%PDF").unwrap_err(), ERR_SAVE_LOCKED);
        crate::app_lock::unlock_in_memory_for_test();
        assert!(!crate::app_lock::is_locked());
        assert_eq!(picked_write(epoch, &to, "pdf", b"%PDF").unwrap_err(), ERR_SAVE_LOCKED, "풀었어도 그 창은 무효");
        assert!(!to.exists());
        assert!(picked_write(crate::app_lock::unlocked_epoch().unwrap(), &to, "pdf", b"%PDF").is_ok());
    }
    #[test]
    fn 거래_없음은_노드가_없다고_답한_것뿐이다() {
        let e = |code| crate::raven::RpcFailure { code, message: "x".into() };
        assert!(says_none(&e(Some(-5))));
        for c in [None, Some(-28), Some(-1), Some(crate::raven::CODE_BUSY), Some(crate::raven::CODE_DOWN)] { assert!(!says_none(&e(c)), "{c:?}"); }
    }
    #[test]
    fn 주소_색인은_그_입력이_쓴_것만_증거로_본다() {
        let t = "ab".repeat(32);
        let row = |txid: &str, i: u64, s: i64| json!([{ "txid": txid, "index": i, "satoshis": s }]);
        assert!(index_row(&row(&t, 1, -5), &t, 1));
        assert!(!index_row(&row(&t, 1, 5), &t, 1), "받은 줄");
        assert!(!index_row(&row(&t, 0, -5), &t, 1) && !index_row(&row(&"cd".repeat(32), 1, -5), &t, 1) && !index_row(&json!([]), &t, 1));
    }
}
