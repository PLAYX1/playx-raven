//! 12-06 「내 컴퓨터끼리 서로 보관」 — 폰에 연결된 내 컴퓨터들(같은 지갑)이 서로의 파일을 잠가서 맞춰 둔다. 맥 한 대가 죽어도 되살린다.
//!
//! * 무엇을: (a) 내가 고른 「상품 원본 폴더」(팔 곡의 원본·잠긴 파일) (b) 보관함(산 곡 — 이미 연 것) (c) 문서·초안·대화 첨부 폴더.
//!   🔴 지갑 비밀(12단어·지갑 파일·열쇠 폴더)은 **자동으로 옮기지 않는다**. 이미 암호화된 지갑 백업 파일 하나만, 사람이 켜고 경고를 읽었을 때만.
//! * 어떻게 잠그나: 내 보관 열쇠 = HKDF-SHA256(salt `ravenvault-own-mirror-v1`, ikm = 지갑 씨앗, info `files`) — 같은 지갑의 내 컴퓨터는
//!   각자 **지갑 암호로 한 번** 같은 열쇠를 다시 만든다(열쇠를 컴퓨터 사이로 보내지 않는다). 파일마다 XChaCha20-Poly1305(AAD = `RVOM1\n<이름>`).
//!   목록(어느 파일 · 원래 경로 · 평문 sha256 · 크기 · 잠긴 cid)도 같은 열쇠로 잠근다. 다른 사람·회사 서버는 이름조차 모른다.
//! * 어떻게 옮기나: 잠긴 파일은 IPFS(kubo add · 다른 내 컴퓨터가 pin) · 목록은 Nostr 덮어쓰기 글 31412(d = 이 컴퓨터 번호) —
//!   글쓴이 열쇠도 보관 열쇠에서 뽑는다(내 컴퓨터끼리만 같은 글쓴이).
//! * 되살리기: 다른 내 컴퓨터의 목록에서 「그 컴퓨터가 올린 것」을 골라 cid 로 받고 → sha256 확인 → 열어 → 고른 폴더에.
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub const INDEX_KIND: i64 = 31412;
const SALT: &[u8] = b"ravenvault-own-mirror-v1";
const MAGIC: &[u8; 6] = b"RVOM1\n";
const KEY_FILE: &str = "own-mirror-key.json";
const SETTINGS: &str = "own-mirror.json";
const STATE: &str = "own-mirror-state.json";
pub const FILE_MAX: u64 = 200 * 1024 * 1024;
pub const DEFAULT_CAP_MB: u64 = 20_000;

fn now() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0) }
fn sha_hex(b: &[u8]) -> String { hex::encode(Sha256::digest(b)) }

/* ── 열쇠 ─────────────────────────────────────────────────────── */

/// 씨앗 → (보관 열쇠, 목록 글쓴이 비밀). 둘 다 같은 지갑이면 어느 컴퓨터에서나 같다.
pub fn derive(seed: &[u8]) -> Option<([u8; 32], [u8; 32])> {
    let hk = hkdf::Hkdf::<Sha256>::new(Some(SALT), seed);
    let (mut k, mut a) = ([0u8; 32], [0u8; 32]);
    hk.expand(b"files", &mut k).ok()?;
    hk.expand(b"index-author", &mut a).ok()?;
    secp256k1::SecretKey::from_byte_array(&a).ok()?;
    Some((k, a))
}

pub struct MirrorKey { pub key: [u8; 32], pub author: [u8; 32] }
impl Drop for MirrorKey { fn drop(&mut self) { crate::words::wipe_bytes(&mut self.key); crate::words::wipe_bytes(&mut self.author); } }

fn key_path(dir: &Path) -> PathBuf { dir.join(KEY_FILE) }
pub fn save_key(dir: &Path, k: &MirrorKey) -> Result<(), String> {
    let v = json!({ "v": 1, "key": hex::encode(k.key), "author": hex::encode(k.author) });
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let p = key_path(dir);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; opts.mode(0o600); }
    use std::io::Write;
    let mut f = opts.open(&p).map_err(|e| e.to_string())?;
    f.write_all(v.to_string().as_bytes()).map_err(|e| e.to_string())
}
pub fn load_key(dir: &Path) -> Option<MirrorKey> {
    let v: Value = serde_json::from_slice(&std::fs::read(key_path(dir)).ok()?).ok()?;
    let mut k = MirrorKey { key: [0; 32], author: [0; 32] };
    k.key.copy_from_slice(&hex::decode(v["key"].as_str()?).ok().filter(|b| b.len() == 32)?);
    k.author.copy_from_slice(&hex::decode(v["author"].as_str()?).ok().filter(|b| b.len() == 32)?);
    Some(k)
}

/* ── 잠그기 ─────────────────────────────────────────────────────── */

pub fn seal(key: &[u8; 32], name: &str, plain: &[u8]) -> Result<Vec<u8>, String> {
    let c = XChaCha20Poly1305::new(key.into());
    let nonce = { let r = crate::wallet_link::random32(); let mut n = [0u8; 24]; n.copy_from_slice(&r[..24]); n };
    let aad = [MAGIC.as_slice(), name.as_bytes()].concat();
    let ct = c.encrypt(XNonce::from_slice(&nonce), Payload { msg: plain, aad: &aad }).map_err(|_| "seal")?;
    Ok([MAGIC.as_slice(), &nonce, &ct].concat())
}
pub fn open(key: &[u8; 32], name: &str, blob: &[u8]) -> Result<Vec<u8>, String> {
    if blob.len() < 6 + 24 + 16 || &blob[..6] != MAGIC { return Err("shape".into()); }
    let c = XChaCha20Poly1305::new(key.into());
    let aad = [MAGIC.as_slice(), name.as_bytes()].concat();
    c.decrypt(XNonce::from_slice(&blob[6..30]), Payload { msg: &blob[30..], aad: &aad }).map_err(|_| "open".into())
}

/* ── 목록(31412) ─────────────────────────────────────────────────── */

#[derive(Clone, Debug, PartialEq)]
pub struct Item { pub kind: String, pub rel: String, pub sha: String, pub size: u64, pub cid: String }

pub fn index_event(k: &MirrorKey, machine: &str, label: &str, items: &[Item], at: i64) -> Result<Value, String> {
    let body = json!({ "v": 1, "machine": machine, "label": label, "at": at,
        "items": items.iter().map(|i| json!({ "kind": i.kind, "rel": i.rel, "sha": i.sha, "size": i.size, "cid": i.cid })).collect::<Vec<_>>() });
    let sealed = seal(&k.key, &format!("index:{machine}"), body.to_string().as_bytes())?;
    use base64::Engine;
    let content = base64::engine::general_purpose::STANDARD.encode(sealed);
    crate::shopkey::sign_with(&k.author, INDEX_KIND, json!([["d", format!("rv-own-mirror:{machine}")]]), &content, at)
}
pub fn read_index(k: &MirrorKey, e: &Value) -> Option<(String, String, i64, Vec<Item>)> {
    let author = crate::wallet_link::pubkey_of(&k.author).ok()?;
    if e["kind"].as_i64() != Some(INDEX_KIND) || e["pubkey"].as_str() != Some(author.as_str()) || !crate::relay::verify(e) { return None; }
    let d = e["tags"].as_array()?.iter().find(|t| t[0].as_str() == Some("d"))?[1].as_str()?.strip_prefix("rv-own-mirror:")?.to_string();
    use base64::Engine;
    let blob = base64::engine::general_purpose::STANDARD.decode(e["content"].as_str()?).ok()?;
    let plain = open(&k.key, &format!("index:{d}"), &blob).ok()?;
    let v: Value = serde_json::from_slice(&plain).ok()?;
    if v["machine"].as_str() != Some(d.as_str()) { return None; }
    let items = v["items"].as_array()?.iter().filter_map(|i| Some(Item { kind: i["kind"].as_str()?.into(), rel: i["rel"].as_str()?.into(), sha: i["sha"].as_str()?.into(), size: i["size"].as_u64()?, cid: i["cid"].as_str()?.into() }))
        .filter(|i| safe_rel(&i.rel) && crate::arcade::cid_ok(&i.cid)).collect();
    Some((d, v["label"].as_str().unwrap_or("").to_string(), v["at"].as_i64().unwrap_or(0), items))
}
/// 되살릴 때 쓰는 상대 경로(폴더 밖으로 나가지 않게).
fn safe_rel(r: &str) -> bool { !r.is_empty() && r.len() <= 400 && !r.starts_with('/') && !r.contains('\\') && r.split('/').all(|p| !p.is_empty() && p != ".." && p != ".") }

/* ── 어디서 무엇을 ────────────────────────────────────────────────── */

pub struct Settings { pub folders: Vec<(String, PathBuf)>, pub wallet_backup: Option<PathBuf>, pub cap_mb: u64, pub on: bool, pub label: String }
pub fn settings(dir: &Path) -> Settings {
    let v: Value = std::fs::read(dir.join(SETTINGS)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(json!({}));
    let mut folders: Vec<(String, PathBuf)> = Vec::new();
    for (kind, key) in [("source", "sourceFolder"), ("library", "libraryFolder"), ("docs", "docsFolder")] {
        if let Some(p) = v[key].as_str().filter(|p| !p.is_empty()) { folders.push((kind.into(), PathBuf::from(p))); }
    }
    // 앱이 아는 자리(있을 때만): 보관함·초안·대화 첨부
    for (kind, name) in [("library", "library"), ("docs", "drafts"), ("docs", "talk-files")] {
        let p = dir.join(name);
        if p.is_dir() && !folders.iter().any(|(_, f)| f == &p) { folders.push((kind.into(), p)); }
    }
    Settings { folders, wallet_backup: v["walletBackup"].as_str().filter(|_| v["walletBackupOn"].as_bool() == Some(true)).map(PathBuf::from),
        cap_mb: v["capMb"].as_u64().unwrap_or(DEFAULT_CAP_MB).clamp(100, 2_000_000), on: v["on"].as_bool().unwrap_or(false), label: v["label"].as_str().unwrap_or("").chars().take(40).collect() }
}
/// 폴더 안 파일들(숨김·열쇠 이름 빼고 · 하나 200MB 까지 · 깊이 6).
pub fn walk(kind: &str, root: &Path) -> Vec<(String, String, PathBuf)> {
    fn go(kind: &str, root: &Path, at: &Path, depth: usize, out: &mut Vec<(String, String, PathBuf)>) {
        if depth > 6 || out.len() > 20_000 { return; }
        let Ok(rd) = std::fs::read_dir(at) else { return };
        for e in rd.flatten() {
            let p = e.path();
            let n = e.file_name().to_string_lossy().to_string();
            if n.starts_with('.') || n.ends_with(".key") || n.contains("wallet.dat") || n.contains("seed") { continue; }
            if p.is_dir() { go(kind, root, &p, depth + 1, out); continue; }
            let Ok(m) = e.metadata() else { continue };
            if m.len() == 0 || m.len() > FILE_MAX { continue; }
            let Ok(rel) = p.strip_prefix(root) else { continue };
            let rel = rel.to_string_lossy().replace('\\', "/");
            let root_name = root.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            out.push((kind.to_string(), format!("{kind}/{root_name}/{rel}"), p));
        }
    }
    let mut out = Vec::new();
    go(kind, root, root, 0, &mut out);
    out.sort_by(|a, b| a.1.cmp(&b.1));
    out
}

/* ── 저장소·게시판 추상(시험은 메모리) ─────────────────────────────── */

pub trait Blobs { fn add(&self, bytes: Vec<u8>) -> impl std::future::Future<Output = Result<String, String>> + Send; fn get(&self, cid: &str) -> impl std::future::Future<Output = Result<Vec<u8>, String>> + Send; fn pin(&self, cid: &str) -> impl std::future::Future<Output = bool> + Send; }
pub trait Board { fn publish(&self, e: Value) -> impl std::future::Future<Output = bool> + Send; fn query(&self, author: &str) -> impl std::future::Future<Output = Vec<Value>> + Send; }

/// 한 바퀴: 내 파일을 잠가 올리고(바뀐 것만) 내 목록을 올린다 → 다른 내 컴퓨터 목록의 cid 를 붙잡는다(상한 안). 상태 JSON.
pub async fn tick_with(dir: &Path, machine: &str, k: &MirrorKey, blobs: &impl Blobs, board: &impl Board, at: i64) -> Result<Value, String> {
    let st = settings(dir);
    let prev: Value = std::fs::read(dir.join(STATE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(json!({}));
    let mut known: std::collections::HashMap<String, (String, String)> = prev["mine"].as_array().cloned().unwrap_or_default().iter()
        .filter_map(|i| Some((i["rel"].as_str()?.to_string(), (i["sha"].as_str()?.to_string(), i["cid"].as_str()?.to_string())))).collect();
    let mut items = Vec::new();
    let mut files: Vec<(String, String, PathBuf)> = st.folders.iter().flat_map(|(kind, p)| walk(kind, p)).collect();
    if let Some(w) = &st.wallet_backup { if w.is_file() { files.push(("wallet-backup".into(), format!("wallet-backup/{}", w.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()), w.clone())); } }
    for (kind, rel, path) in files {
        let Ok(mut plain) = std::fs::read(&path) else { continue };
        let sha = sha_hex(&plain);
        let cid = match known.remove(&rel) { Some((s, c)) if s == sha => c, _ => { let blob = seal(&k.key, &rel, &plain)?; blobs.add(blob).await? } };
        crate::words::wipe_bytes(&mut plain);
        items.push(Item { kind, rel, sha, size: std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0), cid });
    }
    let author = crate::wallet_link::pubkey_of(&k.author)?;
    board.publish(index_event(k, machine, &st.label, &items, at)?).await;
    // 다른 내 컴퓨터들
    let mut others = Vec::new();
    let cap = st.cap_mb * 1_000_000;
    let mut used = 0u64;
    let (mut kept, mut pinned) = (0usize, 0usize);
    for e in board.query(&author).await {
        let Some((m, label, mat, its)) = read_index(k, &e) else { continue };
        if m == machine { continue; }
        let mut mine_bytes = 0u64;
        for i in &its { if used + i.size <= cap { used += i.size; mine_bytes += i.size; kept += 1; if blobs.pin(&i.cid).await { pinned += 1; } } }
        others.push(json!({ "machine": m, "label": label, "at": mat, "files": its.len(), "bytes": mine_bytes }));
    }
    let state = json!({ "at": at, "mine": items.iter().map(|i| json!({ "rel": i.rel, "sha": i.sha, "cid": i.cid, "size": i.size, "kind": i.kind })).collect::<Vec<_>>(),
        "mineBytes": items.iter().map(|i| i.size).sum::<u64>(), "others": others, "kept": kept, "pinned": pinned, "keptBytes": used });
    std::fs::write(dir.join(STATE), state.to_string()).map_err(|e| e.to_string())?;
    Ok(state)
}

/// 되살리기: 다른 내 컴퓨터들이 들고 있는 목록에서 `from`(보통 죽은 이 컴퓨터 번호)이 올린 파일을 `to` 폴더 밑에 되살린다.
/// 이미 같은 내용이 있으면 건너뛴다. 돌려주는 값 = (되살린 수, 건너뛴 수, 실패 수).
pub async fn restore_with(k: &MirrorKey, from: &str, to: &Path, blobs: &impl Blobs, board: &impl Board) -> Result<(usize, usize, usize), String> {
    let author = crate::wallet_link::pubkey_of(&k.author)?;
    let idx = board.query(&author).await.iter().filter_map(|e| read_index(k, e)).filter(|(m, ..)| m == from).max_by_key(|x| x.2).ok_or("목록 없음")?;
    let (mut ok, mut same, mut bad) = (0, 0, 0);
    for i in idx.3 {
        let dst = to.join(&i.rel);
        if std::fs::read(&dst).map(|b| sha_hex(&b) == i.sha).unwrap_or(false) { same += 1; continue; }
        let r = async {
            let blob = blobs.get(&i.cid).await?;
            let mut plain = open(&k.key, &i.rel, &blob)?;
            if sha_hex(&plain) != i.sha { return Err("sha".to_string()); }
            if let Some(p) = dst.parent() { std::fs::create_dir_all(p).map_err(|e| e.to_string())?; }
            std::fs::write(&dst, &plain).map_err(|e| e.to_string())?;
            crate::words::wipe_bytes(&mut plain);
            Ok::<(), String>(())
        }.await;
        if r.is_ok() { ok += 1 } else { bad += 1 }
    }
    Ok((ok, same, bad))
}

/* ── 앱(kubo + Nostr) ─────────────────────────────────────────────── */

pub struct Kubo;
impl Blobs for Kubo {
    async fn add(&self, bytes: Vec<u8>) -> Result<String, String> {
        let part = reqwest::multipart::Part::bytes(bytes).file_name("m.rvom".to_string());
        let r = reqwest::Client::new().post(format!("{}/add?pin=true&cid-version=0&quieter=true", crate::ports::IPFS_API)).multipart(reqwest::multipart::Form::new().part("file", part))
            .timeout(std::time::Duration::from_secs(120)).send().await.map_err(|e| e.to_string())?;
        let t = r.text().await.map_err(|e| e.to_string())?;
        t.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter_map(|v| v["Hash"].as_str().map(str::to_string)).next_back().ok_or("hash".into())
    }
    async fn get(&self, cid: &str) -> Result<Vec<u8>, String> {
        if !crate::arcade::cid_ok(cid) { return Err("cid".into()); }
        let r = reqwest::Client::new().post(format!("{}/cat?arg=/ipfs/{cid}", crate::ports::IPFS_API)).timeout(std::time::Duration::from_secs(300)).send().await.map_err(|e| e.to_string())?;
        if !r.status().is_success() { return Err("cat".into()); }
        Ok(r.bytes().await.map_err(|e| e.to_string())?.to_vec())
    }
    async fn pin(&self, cid: &str) -> bool { tokio::time::timeout(std::time::Duration::from_secs(60), crate::ipfs::pin_add(cid.to_string())).await.ok().and_then(|r| r.ok()).is_some() }
}
pub struct Relays;
impl Board for Relays {
    async fn publish(&self, e: Value) -> bool { crate::nostrpub::nostr_publish(e).await.is_ok() }
    async fn query(&self, author: &str) -> Vec<Value> { // 🔴 nostr_query_authors 는 글쓴이마다 **최신 하나만** 남긴다 — 내 컴퓨터들은 글쓴이(보관 열쇠)가 같아서 한 대 것만 보였다(12-06 앱 두 개 재현에서 발견). 다 받는다.
        crate::nostrpub::nostr_query(vec![INDEX_KIND], vec![author.to_string()], vec![]).await.ok().and_then(|v| v["events"].as_array().cloned()).unwrap_or_default() }
}

fn app_dir() -> PathBuf { crate::paths::app_file("own-mirror") }
fn machine() -> Result<String, String> { crate::wallet_link::pubkey_of(&crate::wallet_link::keeper_secret()?) }

/// 처음 한 번(내 컴퓨터마다): 지갑 암호로 다시 인증 → 같은 지갑의 보관 열쇠를 만든다(씨앗은 이 함수 밖으로 나가지 않는다).
#[tauri::command]
pub async fn own_mirror_setup(passphrase: String) -> Result<Value, String> {
    let k = crate::sales_account::with_seed(&crate::sales_account::NativeRpc, crate::sales_account::Text(passphrase), |seed| derive(seed)).await?;
    let mk = MirrorKey { key: k.0, author: k.1 };
    save_key(&app_dir(), &mk)?;
    own_mirror_state()
}
/// 설정: 켜기 · 상품 원본 폴더 · 보관함·문서 폴더 · 용량 상한 · 이 컴퓨터 이름 · 지갑 백업 파일(경고 읽고 켰을 때만).
#[tauri::command(async)]
pub fn own_mirror_settings_set(v: Value) -> Result<Value, String> {
    let keep = ["on", "sourceFolder", "libraryFolder", "docsFolder", "capMb", "label", "walletBackup", "walletBackupOn"];
    let o: serde_json::Map<String, Value> = v.as_object().ok_or("shape")?.iter().filter(|(k, _)| keep.contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect();
    std::fs::create_dir_all(app_dir()).map_err(|e| e.to_string())?;
    std::fs::write(app_dir().join(SETTINGS), Value::Object(o).to_string()).map_err(|e| e.to_string())?;
    own_mirror_state()
}
#[tauri::command(async)]
pub fn own_mirror_state() -> Result<Value, String> {
    let d = app_dir();
    let s: Value = std::fs::read(d.join(SETTINGS)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(json!({}));
    let st: Value = std::fs::read(d.join(STATE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(json!({}));
    Ok(json!({ "ready": load_key(&d).is_some(), "machine": machine().ok(), "settings": s, "at": st["at"], "mineFiles": st["mine"].as_array().map(|a| a.len()), "mineBytes": st["mineBytes"], "others": st["others"], "keptBytes": st["keptBytes"] }))
}
/// 폰 관제 칸 한 줄(판매 요약에 붙여 보냄): 몇 대가 서로 맞추는지 · 내 파일 수·크기 · 마지막 맞춤. 켜지 않았으면 None.
pub fn summary() -> Option<Value> {
    let d = app_dir();
    if !settings(&d).on || load_key(&d).is_none() { return None; }
    let st: Value = serde_json::from_slice(&std::fs::read(d.join(STATE)).ok()?).ok()?;
    let at = st["at"].as_i64().filter(|a| *a > 0)?;
    Some(json!({ "devices": st["others"].as_array().map(|a| a.len()).unwrap_or(0).min(50) + 1, "files": st["mine"].as_array().map(|a| a.len()).unwrap_or(0).min(1_000_000),
        "bytes": st["mineBytes"].as_u64().unwrap_or(0).min(1u64 << 50), "at": at }))
}

#[tauri::command]
pub async fn own_mirror_tick() -> Result<Value, String> {
    let d = app_dir();
    if !settings(&d).on { return Ok(json!({ "off": true })); }
    let k = load_key(&d).ok_or("보관 열쇠를 먼저 만들어 주세요.")?;
    tick_with(&d, &machine()?, &k, &Kubo, &Relays, now()).await
}
/// 「다른 내 컴퓨터에서 되살리기」: from = 되살릴 컴퓨터 번호(보통 이 컴퓨터 자신 · 새 컴퓨터면 옛 컴퓨터 번호) · to = 되살릴 폴더.
#[tauri::command]
pub async fn own_mirror_restore(from: String, to: String) -> Result<Value, String> {
    let k = load_key(&app_dir()).ok_or("보관 열쇠를 먼저 만들어 주세요.")?;
    let (ok, same, bad) = restore_with(&k, &from, Path::new(&to), &Kubo, &Relays).await?;
    Ok(json!({ "restored": ok, "same": same, "failed": bad }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    #[derive(Default)] struct Mem { blobs: Mutex<std::collections::HashMap<String, Vec<u8>>>, pins: Mutex<Vec<String>>, events: Mutex<Vec<Value>> }
    impl Blobs for &Mem {
        async fn add(&self, b: Vec<u8>) -> Result<String, String> { let h = sha_hex(&b); let cid = format!("b{}", h.bytes().map(|c| (b'a' + if c.is_ascii_digit() { c - b'0' } else { c - b'a' + 10 }) as char).collect::<String>()); self.blobs.lock().unwrap().insert(cid.clone(), b); Ok(cid) }
        async fn get(&self, cid: &str) -> Result<Vec<u8>, String> { self.blobs.lock().unwrap().get(cid).cloned().ok_or("missing".into()) }
        async fn pin(&self, cid: &str) -> bool { self.pins.lock().unwrap().push(cid.into()); true }
    }
    impl Board for &Mem {
        async fn publish(&self, e: Value) -> bool { let mut ev = self.events.lock().unwrap(); let d = e["tags"][0][1].clone(); ev.retain(|x| x["tags"][0][1] != d); ev.push(e); true }
        async fn query(&self, a: &str) -> Vec<Value> { self.events.lock().unwrap().iter().filter(|e| e["pubkey"].as_str() == Some(a)).cloned().collect() }
    }

    #[test]
    fn 같은_지갑이면_같은_열쇠_남의_지갑은_못_연다() {
        let (k1, a1) = derive(&[7u8; 64]).unwrap();
        let (k2, a2) = derive(&[7u8; 64]).unwrap();
        assert_eq!((k1, a1), (k2, a2));
        let blob = seal(&k1, "source/x/song.wav", b"master").unwrap();
        assert_eq!(open(&k2, "source/x/song.wav", &blob).unwrap(), b"master");
        assert!(open(&derive(&[8u8; 64]).unwrap().0, "source/x/song.wav", &blob).is_err());
        assert!(open(&k1, "source/x/other.wav", &blob).is_err(), "이름 바꿔치기");
        assert!(!blob.windows(6).any(|w| w == b"master"));
    }

    #[test]
    fn 두_컴퓨터_한쪽_지우고_다른쪽에서_되살린다() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let base = std::env::temp_dir().join(format!("rv-own-mirror-{}", hex::encode(crate::wallet_link::random32())));
            let (da, db) = (base.join("a"), base.join("b"));
            let src = base.join("songs");
            std::fs::create_dir_all(src.join("album")).unwrap();
            std::fs::write(src.join("album/night.wav"), b"RIFF master night").unwrap();
            std::fs::write(src.join("cover.png"), b"\x89PNG cover").unwrap();
            std::fs::write(src.join("wallet.dat"), b"never").unwrap();
            for d in [&da, &db] { std::fs::create_dir_all(d).unwrap(); }
            std::fs::write(da.join(SETTINGS), json!({ "on": true, "sourceFolder": src.to_string_lossy(), "label": "집 맥" }).to_string()).unwrap();
            std::fs::write(db.join(SETTINGS), json!({ "on": true, "label": "N100" }).to_string()).unwrap();
            let seed = [3u8; 64];
            let mk = || { let (k, a) = derive(&seed).unwrap(); MirrorKey { key: k, author: a } };
            let mem = Mem::default();
            let (ma, mb) = ("aa".repeat(32), "bb".repeat(32));
            let sa = tick_with(&da, &ma, &mk(), &&mem, &&mem, 100).await.unwrap();
            assert_eq!(sa["mine"].as_array().unwrap().len(), 2, "wallet.dat 은 빼고 두 파일");
            let sb = tick_with(&db, &mb, &mk(), &&mem, &&mem, 101).await.unwrap();
            assert_eq!(sb["kept"], 2, "B 가 A 의 잠긴 파일 둘을 붙잡음");
            // 남의 지갑은 목록을 못 읽는다
            let other = { let (k, a) = derive(&[9u8; 64]).unwrap(); MirrorKey { key: k, author: a } };
            assert!(mem.events.lock().unwrap().iter().all(|e| read_index(&other, e).is_none()));
            // 저장소에 평문 없음
            assert!(mem.blobs.lock().unwrap().values().all(|b| !b.windows(6).any(|w| w == b"master")));
            // A 의 파일이 날아감 → 새 폴더에 되살리기
            std::fs::remove_dir_all(&src).unwrap();
            let to = base.join("restored");
            let r = restore_with(&mk(), &ma, &to, &&mem, &&mem).await.unwrap();
            assert_eq!(r, (2, 0, 0));
            assert_eq!(std::fs::read(to.join("source/songs/album/night.wav")).unwrap(), b"RIFF master night");
            // 다시 하면 같은 것은 건너뜀
            assert_eq!(restore_with(&mk(), &ma, &to, &&mem, &&mem).await.unwrap(), (0, 2, 0));
            let _ = std::fs::remove_dir_all(&base);
        });
    }
}
