//! 폰에서 「잠근 곡을 내 데스크탑에 두기」 — 이 컴퓨터와 **연결된 사장 폰**이 이미 잠근 곡(RV-LOCK 암호문)과 공개 곁들이(표지·반복 영상·가사)를 보내면,
//! 이 컴퓨터가 파일창고(IPFS)에 붙잡고(pin) 판매자 게이트웨이(/ipfs/<cid>)로 내준다. (2026-12-07)
//!
//! 길: 폰 → `POST /api/scan/sealed`(가게 봉함 v1 — x25519 + XChaCha20, 토큰은 선에 안 실림) → 안쪽 `POST /api/admin/song-store`.
//!   · 사장 토큰(owner)만 · **봉함으로 온 것만**(SealedInner 확장값). 평문·직원·검표 토큰은 거절 — 게임 올리기(arcade_phone.rs)와 같은 문.
//!   · action = info | start | chunk | finish | status | cancel.
//!     info   {} → { maxBytes, chunkBytes, limits:{songCipher,cover,loop,lyrics}, quotaBytes, usedBytes, freeBytes, statusPubkey? }
//!     start  { kind:'song-cipher'|'public', size, sha256, mime? } → { id, chunkBytes }       (public 이면 mime 필수)
//!     chunk  { id, offset, data(base64) } — 앞에서부터 차례로(offset = 지금까지 받은 크기) · 32KiB
//!     finish { id } → 크기·sha256 다시 확인 · 모양 확인 → 파일창고에 올리기(뒤에서) → { id, status:'working' }
//!     status { id } → { status:'working'|'done'|'failed', cid?, urls?, message? }      cancel { id? }
//! 🔴 열쇠는 받지 않는다. 곡은 폰이 이미 잠근 암호문만 — 평문 소리 파일(ID3·fLaC·RIFF·OggS·ftyp·FORM 머리)은 거절하고, 크기가 RV-LOCK 모양
//!    (평문 + 40 × ceil(평문/64KiB))과 맞지 않으면 거절한다. 상품 열쇠 K 는 폰(지갑)이 가진다 — 이 파일에 K 를 담는 칸은 없다.
//! 🔴 상한: 잠근 곡 = lockCipherSize(80MiB)(무손실 80MB 원본) · 표지 1MiB · 반복 영상 8MiB · 가사 256KiB · 조각 32KiB · 받는 중 일감 하나 · 30분 지나면 버림.
//!    나눔 자리: 기본 20GiB(넘으면 거절) · 디스크 남은 자리 10GiB 아래면 거절(core/creator/upload-limits deskQuotaBytes·deskMinFreeBytes 와 같다).
//! 🔴 돌려주는 주소 = 이 컴퓨터 바깥 주소 중 **그 CID 를 Range(206)로 실제로 내주는 것**만(arcade_gw::origins_serving). 없으면 urls:[] — 공용 서버로 대신 보내지 않는다.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MIB: u64 = 1024 * 1024;
const GIB: u64 = 1024 * MIB;
/// RV-LOCK v1 조각(core/creator/manifest.ts LOCK_CHUNK_BYTES · LOCK_CHUNK_OVERHEAD).
pub const LOCK_CHUNK_BYTES: u64 = 65_536;
pub const LOCK_CHUNK_OVERHEAD: u64 = 40;
pub const fn lock_cipher_size(plain: u64) -> u64 {
    let n = if plain == 0 { 1 } else { (plain + LOCK_CHUNK_BYTES - 1) / LOCK_CHUNK_BYTES };
    plain + LOCK_CHUNK_OVERHEAD * n
}
/// 무손실(WAV·FLAC) 80MB 원본을 잠근 크기까지(core/creator/upload-limits losslessBytes). 책·디지털 파일도 같은 80MB(core/creator/product-file FILE_PRODUCT_MAX_BYTES).
pub const MAX_SONG_CIPHER: u64 = lock_cipher_size(80 * MIB);
pub const MAX_COVER: u64 = MIB;
pub const MAX_LOOP: u64 = 8 * MIB;
/// 12-17 미리듣기 조각(모노 22.05kHz 16bit WAV 최대 30초 ≈ 1.3MB). 잠그지 않는 공개 파일.
pub const MAX_PREVIEW: u64 = 2 * MIB;
pub const MAX_LYRICS: u64 = 256 * 1024;
pub const CHUNK_BYTES: usize = 32 * 1024; // base64 + JSON 이 봉함 평문 한도(shopseal MAX_PLAIN 64 KiB) 안에
pub const SESSION_TTL_SECS: u64 = 30 * 60;
pub const QUOTA_BYTES: u64 = 20 * GIB;
pub const MIN_FREE_BYTES: u64 = 10 * GIB;
const MAX_JOBS: usize = 8;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind { SongCipher, Cover, Loop, Lyrics, Preview }
impl Kind {
    fn name(self) -> &'static str { match self { Kind::SongCipher => "song-cipher", Kind::Cover => "cover", Kind::Loop => "loop", Kind::Lyrics => "lyrics", Kind::Preview => "preview" } }
    fn max(self) -> u64 { match self { Kind::SongCipher => MAX_SONG_CIPHER, Kind::Cover => MAX_COVER, Kind::Loop => MAX_LOOP, Kind::Lyrics => MAX_LYRICS, Kind::Preview => MAX_PREVIEW } }
}

/// 폰이 말한 종류·mime → 받을 갈래. 모르는 것은 None.
pub fn kind_of(kind: &str, mime: &str) -> Option<Kind> {
    match (kind, mime) {
        ("song-cipher", _) => Some(Kind::SongCipher),
        ("public", "image/jpeg" | "image/png" | "image/webp") => Some(Kind::Cover),
        ("public", "video/mp4" | "video/webm") => Some(Kind::Loop),
        ("public", "audio/wav") => Some(Kind::Preview),
        ("public", "text/plain" | "application/lrc" | "text/lrc") => Some(Kind::Lyrics),
        _ => None,
    }
}

/// 크기가 RV-LOCK v1 암호문 모양인가(평문 크기 p 가 있어 p + 40 × 조각 수 = size).
pub fn lock_size_ok(size: u64) -> bool {
    if size <= LOCK_CHUNK_OVERHEAD { return false; }
    let n = size.div_ceil(LOCK_CHUNK_BYTES + LOCK_CHUNK_OVERHEAD);
    size > LOCK_CHUNK_OVERHEAD * n && lock_cipher_size(size - LOCK_CHUNK_OVERHEAD * n) == size
}

/// 평문 파일 머리(소리·영상·문서·압축·사진 — 4바이트 이상 마법 글자). 잠근 파일은 맨 앞이 무작위 nonce(24바이트)라 우연히 맞을 일이 거의 없다(≈ 2⁻³²).
pub fn looks_plain_media(head: &[u8]) -> bool {
    let at = |i: usize, m: &[u8]| head.len() >= i + m.len() && &head[i..i + m.len()] == m;
    (at(0, b"ID3") && head.len() >= 4 && (2..=4).contains(&head[3]))
        || at(0, b"fLaC") || at(0, b"RIFF") || at(0, b"OggS") || at(0, b"FORM") || at(4, b"ftyp")
        || at(0, &[0x1a, 0x45, 0xdf, 0xa3])
        // 12-17 책·디지털 파일도 같은 자리에 맡긴다 — 팔 수 있는 형식(core/creator/product-file.ts 표)의 평문 머리도 같은 이유로 거른다.
        || at(0, b"%PDF") || at(0, b"PK\x03\x04") || at(0, b"PK\x05\x06") || at(0, &[0x89, b'P', b'N', b'G']) || at(0, b"GIF8")
        || (at(0, &[0xff, 0xd8, 0xff]) && head.len() >= 4 && head[3] >= 0xc0)
}

/// 공개 곁들이의 머리 모양(표지 jpeg·png·webp · 영상 mp4·webm · 가사 UTF-8 글).
pub fn public_ok(kind: Kind, mime: &str, bytes_head: &[u8], whole: Option<&[u8]>) -> bool {
    let at = |i: usize, m: &[u8]| bytes_head.len() >= i + m.len() && &bytes_head[i..i + m.len()] == m;
    match (kind, mime) {
        (Kind::Cover, "image/jpeg") => at(0, &[0xff, 0xd8, 0xff]),
        (Kind::Cover, "image/png") => at(0, &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]),
        (Kind::Cover, "image/webp") => at(0, b"RIFF") && at(8, b"WEBP"),
        (Kind::Loop, "video/mp4") => at(4, b"ftyp"),
        (Kind::Loop, "video/webm") => at(0, &[0x1a, 0x45, 0xdf, 0xa3]),
        (Kind::Preview, "audio/wav") => at(0, b"RIFF") && at(8, b"WAVE"),
        (Kind::Lyrics, _) => whole.is_some_and(|b| std::str::from_utf8(b).is_ok() && !b.contains(&0)),
        _ => false,
    }
}

/// 이 파일이 **이 열쇠로 잠근 암호문**인가 — 조각마다 인증을 확인하고(XChaCha20-Poly1305 · 조각 번호와 파일 정보가 함께 묶여 있다) 푼 내용의 크기와 sha256 까지 맞춰 본다.
/// 형식은 core/creator/lock.ts RV-LOCK v1 그대로(새 암호 아님 · scripts/fixtures/lock-cipher.json 이 core 가 만든 같은 파일을 푼다). 푼 내용은 남기지 않는다.
/// 머리 글자만 보던 예전 검사는 모르는 모양의 원본을 놓칠 수 있었다 — 이 확인을 지난 파일만 파일창고에 올린다(데스크탑에서 만든 상품).
pub fn sealed_with(file: &Path, key: &[u8; 32], asset: &str, path: &str, plain_size: u64, plain_sha256: &str) -> bool {
    use chacha20poly1305::{aead::{Aead, KeyInit, Payload}, XChaCha20Poly1305, XNonce};
    if plain_size == 0 || !is_hex64(plain_sha256) || std::fs::metadata(file).map(|m| m.len()).ok() != Some(lock_cipher_size(plain_size)) { return false; }
    let mut fk = [0u8; 32];
    if hkdf::Hkdf::<Sha256>::new(Some(b"RV-LOCK-V1"), key).expand(format!("rv-lock-file-v1\n{asset}\n{path}").as_bytes(), &mut fk).is_err() { return false; }
    let cipher = XChaCha20Poly1305::new((&fk).into());
    fk.fill(0);
    let Ok(mut f) = std::fs::File::open(file) else { return false };
    let mut h = Sha256::new();
    for i in 0..plain_size.div_ceil(LOCK_CHUNK_BYTES) {
        let n = LOCK_CHUNK_BYTES.min(plain_size - i * LOCK_CHUNK_BYTES) + LOCK_CHUNK_OVERHEAD;
        let mut b = vec![0u8; n as usize];
        if f.read_exact(&mut b).is_err() { return false; }
        let Ok(aad) = crate::lan_proof::canonical_string(&json!(["rv-lock-chunk-v1", asset, path, i, plain_size, plain_sha256])) else { return false };
        let Ok(mut plain) = cipher.decrypt(XNonce::from_slice(&b[..24]), Payload { msg: &b[24..], aad: aad.as_bytes() }) else { return false };
        h.update(&plain);
        plain.fill(0);
    }
    hex(&h.finalize()) == plain_sha256
}
/// 확인에서 떨어진 파일: 받은 것을 지우고 일감을 실패로 적는다.
pub fn refuse(r: &Ready, why: &str) {
    let _ = std::fs::remove_file(&r.file);
    put_job(Job { id: r.id.clone(), status: "failed".into(), cid: String::new(), urls: vec![], message: why.into(), at: now() });
}

#[derive(Clone, Debug)]
struct Session { id: String, kind: Kind, mime: String, size: u64, sha256: String, got: u64, file: PathBuf, at: u64 }

#[derive(Clone, Debug)]
pub struct Job { pub id: String, pub status: String, pub cid: String, pub urls: Vec<String>, pub message: String, pub at: u64 }

/// 다 받고 확인까지 끝난 파일 — 파일창고에 올릴 차례.
#[derive(Clone, Debug)]
pub struct Ready { pub id: String, pub kind: Kind, pub mime: String, pub size: u64, pub sha256: String, pub file: PathBuf }

static SESSION: Mutex<Option<Session>> = Mutex::new(None);
static JOBS: Mutex<Vec<Job>> = Mutex::new(Vec::new());

fn now() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }
fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }
fn new_id() -> String { use rand::RngCore; let mut b = [0u8; 16]; rand::rngs::OsRng.fill_bytes(&mut b); hex(&b) }
fn is_hex64(s: &str) -> bool { s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }
fn err(code: &str, say: &str) -> (u16, Value) { (400, json!({ "code": code, "error": say })) }

pub fn base_dir() -> PathBuf { crate::paths::app_file("song-store") }
fn index_path(base: &Path) -> PathBuf { base.join("index.json") }

/// 맡아 둔 파일 목록 `[{cid, kind, size, sha256, mime, at}]` — 나눔 자리 계산과 다시 켤 때 내주기 목록.
pub fn read_index(base: &Path) -> Vec<Value> {
    std::fs::read_to_string(index_path(base)).ok().and_then(|t| serde_json::from_str::<Vec<Value>>(&t).ok()).unwrap_or_default()
}
pub fn used_bytes(base: &Path) -> u64 { read_index(base).iter().filter_map(|v| v["size"].as_u64()).sum() }
fn index_cids(list: &[Value]) -> HashSet<String> {
    list.iter().filter_map(|v| v["cid"].as_str()).filter(|c| crate::arcade::cid_ok(c)).map(str::to_string).collect()
}

/// 켤 때 한 번 — 맡아 둔 CID 를 판매자 게이트웨이 내주기 목록에 올린다(파일창고 pin 은 다시 켜도 남아 있다).
/// 🔴 시험에서는 읽지 않는다(진짜 자료 폴더를 건드리지 않게).
pub fn load_serving() {
    if cfg!(test) { return; }
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| crate::arcade_gw::set_stored_files(&index_cids(&read_index(&base_dir()))));
}

pub type FreeFn<'a> = &'a (dyn Fn(&Path) -> Option<u64> + Sync);
fn real_free(p: &Path) -> Option<u64> { crate::ravi_voice_pack::free_bytes(p) }

/// 들어온 요청 하나(봉함·사장 확인은 server.rs 가 이미 했다). finish 는 확인까지만 하고 Ready 를 돌려준다 — 올리기는 server.rs 가 뒤에서 `run`.
pub fn handle(body: &Value) -> ((u16, Value), Option<Ready>) { handle_in(&base_dir(), body, &real_free) }

pub fn handle_in(base: &Path, body: &Value, free: FreeFn) -> ((u16, Value), Option<Ready>) {
    let action = body.get("action").and_then(Value::as_str).unwrap_or("");
    match action {
        "info" => (info(base, free), None),
        "start" => (start(base, body, free), None),
        "chunk" => (chunk(body), None),
        "finish" => match finish(body) { Ok(r) => ((200, json!({ "ok": true, "id": r.id, "status": "working" })), Some(r)), Err(e) => (e, None) },
        "status" => (status(body), None),
        "cancel" => { cancel(body); ((200, json!({ "ok": true })), None) }
        _ => (err("bad-action", "알 수 없는 요청이에요."), None),
    }
}

fn info(base: &Path, free: FreeFn) -> (u16, Value) {
    let _ = std::fs::create_dir_all(base);
    let mut v = json!({
        "ok": true, "maxBytes": MAX_SONG_CIPHER, "chunkBytes": CHUNK_BYTES,
        "limits": { "songCipher": MAX_SONG_CIPHER, "cover": MAX_COVER, "loop": MAX_LOOP, "lyrics": MAX_LYRICS },
        "quotaBytes": QUOTA_BYTES, "usedBytes": used_bytes(base), "freeBytes": free(base),
    });
    // 「지금 바로 받기」: 이 컴퓨터가 5분마다 올리는 판매자 신호(kind 31407)의 서명 공개키 — 폰이 이 키로 신호를 찾는다.
    if let Some(pk) = crate::arcade_listing::nostr_key().ok().and_then(|sk| crate::shopkey::pubkey_of(&sk).ok()) {
        v["statusPubkey"] = json!(pk);
        v["statusKind"] = json!(crate::seller_status::SELLER_STATUS_KIND);
    }
    (200, v)
}

fn start(base: &Path, body: &Value, free: FreeFn) -> (u16, Value) {
    let (k, mime) = (body["kind"].as_str().unwrap_or(""), body["mime"].as_str().unwrap_or(""));
    let Some(kind) = kind_of(k, mime) else { return err("bad-kind", "받을 수 없는 파일 종류예요."); };
    let (size, sha) = (body["size"].as_u64().unwrap_or(0), body["sha256"].as_str().unwrap_or(""));
    if !is_hex64(sha) { return err("bad-file", "파일 정보가 올바르지 않아요."); }
    if size == 0 || size > kind.max() {
        return err("too-large", match kind { Kind::SongCipher => "파일이 너무 커요(80MB 까지).", Kind::Cover => "표지 사진은 1MB 까지예요.", Kind::Loop => "표지 영상은 8MB 까지예요.", Kind::Lyrics => "가사가 너무 길어요.", Kind::Preview => "미리듣기는 2MB 까지예요." });
    }
    if kind == Kind::SongCipher && !lock_size_ok(size) { return err("not-locked", "잠근 파일만 받아요. 잠근 뒤 다시 보내 주세요."); }
    let used = used_bytes(base);
    if used.saturating_add(size) > QUOTA_BYTES { return (507, json!({ "code": "quota", "error": "나눔 자리(20GB)가 다 찼어요." })); }
    let _ = std::fs::create_dir_all(base);
    if free(base).is_some_and(|f| f < MIN_FREE_BYTES.saturating_add(size)) { return (507, json!({ "code": "disk-full", "error": "이 컴퓨터 남은 자리가 10GB 보다 적어요." })); }
    let id = new_id();
    let dir = base.join("in");
    if std::fs::create_dir_all(&dir).is_err() { return (500, json!({ "code": "disk", "error": "이 컴퓨터에 받을 자리를 만들지 못했어요." })); }
    let file = dir.join(&id);
    // 받는 중인 일감은 하나 — 새로 시작하면 옛 것은 버린다(같은 사장 폰만 부를 수 있다).
    let old = SESSION.lock().ok().and_then(|mut s| s.replace(Session { id: id.clone(), kind, mime: mime.to_string(), size, sha256: sha.into(), got: 0, file, at: now() }));
    if let Some(o) = old { let _ = std::fs::remove_file(&o.file); }
    (200, json!({ "ok": true, "id": id, "chunkBytes": CHUNK_BYTES }))
}

fn chunk(body: &Value) -> (u16, Value) {
    use base64::Engine as _;
    let mut g = match SESSION.lock() { Ok(g) => g, Err(_) => return (500, json!({ "code": "state" })) };
    let Some(s) = g.as_mut() else { return err("no-session", "받는 중인 파일이 없어요. 처음부터 다시 보내 주세요."); };
    if body["id"].as_str() != Some(s.id.as_str()) || now().saturating_sub(s.at) > SESSION_TTL_SECS { return err("no-session", "받는 중인 파일이 없어요. 처음부터 다시 보내 주세요."); }
    let data = body["data"].as_str().unwrap_or("");
    if data.len() > CHUNK_BYTES * 4 / 3 + 8 { return err("too-large", "조각이 너무 커요."); }
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data) else { return err("bad-chunk", "조각을 읽지 못했어요."); };
    if bytes.is_empty() || bytes.len() > CHUNK_BYTES { return err("bad-chunk", "조각 크기가 맞지 않아요."); }
    if body["offset"].as_u64() != Some(s.got) { return (409, json!({ "code": "offset", "error": "조각 순서가 맞지 않아요.", "expect": s.got })); }
    if s.got + bytes.len() as u64 > s.size { return err("too-large", "선언한 크기보다 커요."); }
    // 잠근 곡은 첫 조각에서 평문 머리를 바로 거른다(다 받고 나서 버리지 않게).
    if s.got == 0 && s.kind == Kind::SongCipher && looks_plain_media(&bytes) { return err("not-locked", "잠근 파일만 받아요. 잠근 뒤 다시 보내 주세요."); }
    let opened = if s.got == 0 { std::fs::OpenOptions::new().write(true).create_new(true).open(&s.file) } else { std::fs::OpenOptions::new().append(true).open(&s.file) };
    let Ok(mut fh) = opened else { return (500, json!({ "code": "disk", "error": "이 컴퓨터에 쓰지 못했어요." })) };
    if fh.write_all(&bytes).is_err() { return (500, json!({ "code": "disk", "error": "이 컴퓨터에 쓰지 못했어요." })); }
    s.got += bytes.len() as u64;
    s.at = now();
    (200, json!({ "ok": true, "got": s.got }))
}

fn sha256_file(p: &Path) -> Option<(u64, String, Vec<u8>)> {
    let mut f = std::fs::File::open(p).ok()?;
    let mut h = Sha256::new();
    let (mut buf, mut n, mut head) = (vec![0u8; 64 * 1024], 0u64, Vec::new());
    loop {
        let k = f.read(&mut buf).ok()?;
        if k == 0 { break; }
        if head.len() < 16 { head.extend_from_slice(&buf[..k.min(16 - head.len())]); }
        h.update(&buf[..k]);
        n += k as u64;
    }
    Some((n, hex(&h.finalize()), head))
}

fn finish(body: &Value) -> Result<Ready, (u16, Value)> {
    let s = {
        let mut g = SESSION.lock().map_err(|_| (500, json!({ "code": "state" })))?;
        match g.as_ref() {
            Some(s) if body["id"].as_str() == Some(s.id.as_str()) && now().saturating_sub(s.at) <= SESSION_TTL_SECS => g.take().unwrap(),
            _ => return Err(err("no-session", "받는 중인 파일이 없어요. 처음부터 다시 보내 주세요.")),
        }
    };
    let fail = |e: (u16, Value)| { let _ = std::fs::remove_file(&s.file); e };
    if s.got != s.size { return Err(fail(err("incomplete", "파일을 다 받지 못했어요. 처음부터 다시 보내 주세요."))); }
    let Some((n, sha, head)) = sha256_file(&s.file) else { return Err(fail((500, json!({ "code": "disk", "error": "받은 파일을 읽지 못했어요." })))); };
    if n != s.size || sha != s.sha256 { return Err(fail(err("hash", "받은 파일이 보낸 것과 달라요. 다시 보내 주세요."))); }
    let ok = match s.kind {
        Kind::SongCipher => lock_size_ok(n) && !looks_plain_media(&head),
        Kind::Lyrics => public_ok(s.kind, &s.mime, &head, std::fs::read(&s.file).ok().as_deref()),
        _ => public_ok(s.kind, &s.mime, &head, None),
    };
    if !ok { return Err(fail(err(if s.kind == Kind::SongCipher { "not-locked" } else { "bad-file" }, "파일 모양이 종류와 맞지 않아요."))); }
    put_job(Job { id: s.id.clone(), status: "working".into(), cid: String::new(), urls: vec![], message: String::new(), at: now() });
    Ok(Ready { id: s.id, kind: s.kind, mime: s.mime, size: s.size, sha256: s.sha256, file: s.file })
}

fn put_job(j: Job) {
    if let Ok(mut v) = JOBS.lock() {
        v.retain(|x| x.id != j.id);
        v.push(j);
        let n = v.len();
        if n > MAX_JOBS { v.drain(..n - MAX_JOBS); }
    }
}

fn status(body: &Value) -> (u16, Value) {
    let id = body["id"].as_str().unwrap_or("");
    let j = JOBS.lock().ok().and_then(|v| v.iter().find(|j| j.id == id).cloned());
    match j {
        Some(j) if j.status == "done" => (200, json!({ "ok": true, "status": "done", "cid": j.cid, "urls": j.urls })),
        Some(j) => (200, json!({ "ok": true, "status": j.status, "message": j.message })),
        None => err("no-job", "그런 일감이 없어요."),
    }
}

fn cancel(body: &Value) {
    if let Ok(mut g) = SESSION.lock() {
        let hit = g.as_ref().is_some_and(|s| body["id"].as_str().is_none_or(|i| i == s.id));
        if hit { if let Some(s) = g.take() { let _ = std::fs::remove_file(&s.file); } }
    }
}

/// 올리기 결과를 적는다(순수 — 시험이 파일창고 없이 부른다). 성공이면 목록에 넣고 내주기 목록을 새로 만든다.
pub fn complete(base: &Path, r: &Ready, added: Result<String, String>, urls: Vec<String>) {
    let _ = std::fs::remove_file(&r.file);
    match added {
        Ok(cid) if crate::arcade::cid_ok(&cid) => {
            let mut list = read_index(base);
            if !list.iter().any(|v| v["cid"].as_str() == Some(cid.as_str())) {
                list.push(json!({ "cid": cid, "kind": r.kind.name(), "size": r.size, "sha256": r.sha256, "mime": r.mime, "at": now() }));
                let _ = std::fs::create_dir_all(base);
                let tmp = base.join("index.json.tmp");
                if std::fs::write(&tmp, serde_json::to_vec_pretty(&list).unwrap_or_default()).is_ok() { let _ = std::fs::rename(&tmp, index_path(base)); }
            }
            crate::arcade_gw::set_stored_files(&index_cids(&list));
            // 그림·영상·가사는 CID 만 쓴다(상품 문서 칸) — 주소는 문서에 주소를 적는 곡과 미리듣기에만 돌려준다.
            let urls = if matches!(r.kind, Kind::SongCipher | Kind::Preview) { urls } else { vec![] };
            put_job(Job { id: r.id.clone(), status: "done".into(), cid, urls, message: String::new(), at: now() });
        }
        Ok(_) => put_job(Job { id: r.id.clone(), status: "failed".into(), cid: String::new(), urls: vec![], message: "파일창고가 이상한 해시를 돌려줬어요.".into(), at: now() }),
        Err(e) => put_job(Job { id: r.id.clone(), status: "failed".into(), cid: String::new(), urls: vec![], message: e, at: now() }),
    }
}

/// 12-14 데스크탑 곡 팔기: 서명을 취소했거나 열쇠 보관에 실패해 **올리지 않기로 한** 잠근 곡을 목록·내주기에서 뺀다(순수 — 시험이 부른다).
/// 목록에 있던 곡(song-cipher)만 뺀다. 뺐으면 true. 파일창고 pin 풀기는 부르는 쪽(song_sell.rs)이 뒤에서 한다.
pub fn forget_in(base: &Path, cid: &str) -> bool {
    let mut list = read_index(base);
    let before = list.len();
    list.retain(|v| !(v["cid"].as_str() == Some(cid) && v["kind"].as_str() == Some(Kind::SongCipher.name())));
    if list.len() == before { return false; }
    let tmp = base.join("index.json.tmp");
    if std::fs::write(&tmp, serde_json::to_vec_pretty(&list).unwrap_or_default()).is_err() || std::fs::rename(&tmp, index_path(base)).is_err() { return false; }
    if !cfg!(test) { crate::arcade_gw::set_stored_files(&index_cids(&list)); }
    true
}
/// 목록에서 한 CID 의 (크기, sha256) — 화면이 자기가 만든 암호문과 다시 맞춰 본다.
pub fn indexed_in(base: &Path, cid: &str) -> Option<(u64, String)> {
    read_index(base).into_iter().find(|v| v["cid"].as_str() == Some(cid)).and_then(|v| Some((v["size"].as_u64()?, v["sha256"].as_str()?.to_string())))
}

/// 파일창고에 올리기 — CIDv1 · raw-leaves · pin. 그림은 1MiB 까지 블록 하나로 담는다(문서에 주소 칸이 없어 지문에서 나온 CID 로 찾는다). 답(줄마다 JSON)의 마지막 Hash.
async fn ipfs_add(file: &Path, kind: Kind) -> Result<String, String> {
    let bytes = tokio::fs::read(file).await.map_err(|_| "받은 파일을 읽지 못했어요.".to_string())?;
    let form = reqwest::multipart::Form::new().part("file", reqwest::multipart::Part::bytes(bytes).file_name("f"));
    let r = reqwest::Client::new()
        .post(format!("{}/add?pin=true&cid-version=1&raw-leaves=true&quieter=true{}", crate::ports::IPFS_API, if kind == Kind::Cover { "&chunker=size-1048576" } else { "" }))
        .multipart(form).timeout(std::time::Duration::from_secs(600)).send().await
        .map_err(|_| "이 컴퓨터 파일창고(IPFS)가 꺼져 있어요.".to_string())?;
    if !r.status().is_success() { return Err(format!("파일창고가 거부했어요({}).", r.status().as_u16())); }
    let body = r.text().await.map_err(|_| "파일창고 답을 읽지 못했어요.".to_string())?;
    added_cid(&body).ok_or_else(|| "파일창고가 해시를 돌려주지 않았어요.".to_string())
}

/// kubo add 답(줄마다 JSON)의 마지막 Hash.
pub fn added_cid(body: &str) -> Option<String> {
    body.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter_map(|v| v["Hash"].as_str().map(str::to_string)).last()
}

/// 맡아 둔 잠근 파일을 파일창고에서 꺼내 임시 파일로(확인용 · 바깥에서 찾지 않는다 offline). 못 꺼내면 None.
pub(crate) async fn take_out(base: &Path, cid: &str) -> Option<PathBuf> {
    let (size, _) = indexed_in(base, cid).filter(|(n, _)| *n <= MAX_SONG_CIPHER)?;
    let r = reqwest::Client::new().post(format!("{}/cat?arg={cid}&offline=true&length={}", crate::ports::IPFS_API, size + 1))
        .timeout(std::time::Duration::from_secs(120)).send().await.ok().filter(|r| r.status().is_success())?;
    let bytes = r.bytes().await.ok()?;
    let dir = base.join("in");
    tokio::fs::create_dir_all(&dir).await.ok()?;
    let file = dir.join(new_id());
    tokio::fs::write(&file, &bytes).await.ok()?;
    Some(file)
}
pub(crate) async fn unpin(cid: &str) {
    let _ = reqwest::Client::new().post(format!("{}/pin/rm?arg={cid}", crate::ports::IPFS_API)).timeout(std::time::Duration::from_secs(30)).send().await;
}

/// finish 뒤(뒤에서): 올리기 → 바깥 주소 확인 → 결과 적기.
pub async fn run(r: Ready) {
    if r.kind == Kind::SongCipher {
        let x = r.clone();
        if !tokio::task::spawn_blocking(move || crate::auto_deliver::arrival_ok(&x.sha256, &x.file)).await.unwrap_or(false) { refuse(&r, crate::song_sell::ERR_NOT_SEALED); return; }
    }
    let added = ipfs_add(&r.file, r.kind).await;
    let urls = match (&added, r.kind) {
        (Ok(cid), Kind::SongCipher | Kind::Preview) => {
            // 먼저 내주기 목록에 올려야 바깥 주소 확인(Range 206)이 통과한다.
            let mut cur: HashSet<String> = index_cids(&read_index(&base_dir()));
            cur.insert(cid.clone());
            crate::arcade_gw::set_stored_files(&cur);
            crate::arcade_gw::origins_serving(cid).await.into_iter().map(|o| format!("{o}/ipfs/{cid}")).collect()
        }
        _ => vec![],
    };
    complete(&base_dir(), &r, added, urls);
    crate::seller_status::kick();
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine as _;

    fn free_lots(_: &Path) -> Option<u64> { Some(500 * GIB) }
    fn free_none(_: &Path) -> Option<u64> { Some(GIB) }
    fn sha(b: &[u8]) -> String { hex(&Sha256::digest(b)) }
    fn call(base: &Path, v: Value) -> ((u16, Value), Option<Ready>) { handle_in(base, &v, &free_lots) }
    static LOCK: Mutex<()> = Mutex::new(());
    struct Tmp(PathBuf);
    impl Tmp { fn path(&self) -> &Path { &self.0 } }
    impl Drop for Tmp { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
    fn tmp() -> Tmp {
        use rand::RngCore;
        let mut b = [0u8; 6]; rand::rngs::OsRng.fill_bytes(&mut b);
        let d = std::env::temp_dir().join(format!("rv-song-store-{}-{}", std::process::id(), hex(&b)));
        std::fs::create_dir_all(&d).unwrap();
        Tmp(d)
    }

    /// 잠근 곡 모양의 가짜 암호문(앞은 무작위 nonce 같은 글자).
    fn fake_cipher(plain: u64) -> Vec<u8> { (0..lock_cipher_size(plain)).map(|i| ((i * 7919 + 13) % 251) as u8).collect() }

    fn send_all(base: &Path, kind: &str, mime: &str, bytes: &[u8]) -> Result<Ready, Value> {
        let ((s, v), _) = call(base, json!({ "action": "start", "kind": kind, "mime": mime, "size": bytes.len(), "sha256": sha(bytes) }));
        if s != 200 { return Err(v); }
        let id = v["id"].as_str().unwrap().to_string();
        let mut off = 0usize;
        for c in bytes.chunks(CHUNK_BYTES) {
            let ((s, v), _) = call(base, json!({ "action": "chunk", "id": id, "offset": off, "data": base64::engine::general_purpose::STANDARD.encode(c) }));
            if s != 200 { return Err(v); }
            off += c.len();
        }
        let ((s, v), r) = call(base, json!({ "action": "finish", "id": id }));
        if s != 200 { return Err(v); }
        assert_eq!(v["status"], "working");
        Ok(r.unwrap())
    }

    #[test]
    fn 잠금_크기_모양은_core_lockCipherSize_와_같다() {
        assert_eq!(lock_cipher_size(0), 40);
        assert_eq!(lock_cipher_size(65_536), 65_576);
        assert_eq!(lock_cipher_size(65_537), 65_537 + 80);
        assert_eq!(MAX_SONG_CIPHER, 80 * MIB + 40 * 1280);
        for p in [1u64, 100, 65_535, 65_536, 65_537, 3 * 65_536 + 5, 80 * MIB] { assert!(lock_size_ok(lock_cipher_size(p)), "{p}"); }
        // 마지막 조각이 40바이트 이하로 남는 크기는 잠근 모양이 될 수 없다
        assert!(!lock_size_ok(65_576 + 40) && !lock_size_ok(40) && !lock_size_ok(0));
    }

    #[test]
    fn 이_열쇠로_잠근_파일만_통과한다() {
        use chacha20poly1305::{aead::{Aead, KeyInit, Payload}, XChaCha20Poly1305, XNonce};
        let d = tmp();
        let put = |n: &str, b: &[u8]| { let p = d.path().join(n); std::fs::write(&p, b).unwrap(); p };
        // core sealLockedFile 이 만든 파일(scripts/song-sell.test.mjs 가 같은 자료를 다시 만들어 맞춰 본다).
        let f: Value = serde_json::from_str(include_str!("../../scripts/fixtures/lock-cipher.json")).unwrap();
        let s = |k: &str| f[k].as_str().unwrap();
        let key: [u8; 32] = ::hex::decode(s("key")).unwrap().try_into().unwrap();
        let cipher = base64::engine::general_purpose::STANDARD.decode(s("cipher")).unwrap();
        let (size, sha_p) = (f["plainSize"].as_u64().unwrap(), s("plainSha256"));
        let good = put("good", &cipher);
        assert!(sealed_with(&good, &key, s("asset"), s("path"), size, sha_p));
        assert!(!sealed_with(&good, &[9; 32], s("asset"), s("path"), size, sha_p), "다른 열쇠");
        assert!(!sealed_with(&good, &key, "RVP1:x", s("path"), size, sha_p), "다른 상품");
        assert!(!sealed_with(&good, &key, s("asset"), s("path"), size, &"0".repeat(64)), "다른 원본");
        let mut bad = cipher.clone(); bad[40] ^= 1;
        assert!(!sealed_with(&put("bad", &bad), &key, s("asset"), s("path"), size, sha_p), "한 글자 바뀜");
        // 원본이 잠근 크기로 들어와도(머리를 모르는 형식) 통과하지 못한다 — 예전 검사는 통과시켰다.
        let plain = vec![b'x'; lock_cipher_size(100) as usize];
        assert!(lock_size_ok(plain.len() as u64) && !looks_plain_media(&plain));
        assert!(!sealed_with(&put("plain", &plain), &key, s("asset"), s("path"), 100, &sha(&plain)));
        // 조각 두 개: 앞뒤를 바꾸면 조각 번호가 맞지 않는다.
        let body: Vec<u8> = (0..LOCK_CHUNK_BYTES as usize * 2).map(|i| (i % 251) as u8).collect();
        let mut fk = [0u8; 32];
        hkdf::Hkdf::<Sha256>::new(Some(b"RV-LOCK-V1"), &key).expand(b"rv-lock-file-v1\nA\nfile.zip", &mut fk).unwrap();
        let parts: Vec<Vec<u8>> = body.chunks(LOCK_CHUNK_BYTES as usize).enumerate().map(|(i, c)| {
            let aad = crate::lan_proof::canonical_string(&json!(["rv-lock-chunk-v1", "A", "file.zip", i, body.len(), sha(&body)])).unwrap();
            let nonce = [i as u8 + 1; 24];
            let mut o = nonce.to_vec();
            o.extend(XChaCha20Poly1305::new((&fk).into()).encrypt(XNonce::from_slice(&nonce), Payload { msg: c, aad: aad.as_bytes() }).unwrap());
            o
        }).collect();
        assert!(sealed_with(&put("two", &parts.concat()), &key, "A", "file.zip", body.len() as u64, &sha(&body)));
        assert!(!sealed_with(&put("swap", &[parts[1].clone(), parts[0].clone()].concat()), &key, "A", "file.zip", body.len() as u64, &sha(&body)));
    }

    #[test]
    fn 평문_소리_머리는_거른다() {
        for head in [&b"ID3\x04\0\0\0\0"[..], b"fLaC\0\0\0\x22", b"RIFF\0\0\0\0WAVE", b"OggS\0\x02", b"\0\0\0\x20ftypM4A ", b"FORM\0\0\0\0AIFF", &[0x1a, 0x45, 0xdf, 0xa3, 1]] {
            assert!(looks_plain_media(head), "{head:?}");
        }
        // 12-17 책·디지털 파일: 팔 수 있는 형식의 평문 머리
        for head in [&b"%PDF-1.7\n"[..], b"PK\x03\x04\x14\0", b"\x89PNG\r\n\x1a\n", b"GIF89a", b"\xff\xd8\xff\xe0\0\x10JFIF"] { assert!(looks_plain_media(head), "{head:?}"); }
        assert!(!looks_plain_media(&fake_cipher(10)[..16]));
        assert!(!looks_plain_media(b"ID3\x09"), "ID3 판 번호가 이상하면 평문으로 보지 않는다");
    }

    #[test]
    fn 잠근_곡을_끝까지_받으면_확인하고_올릴_차례가_된다() {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let d = tmp();
        let cipher = fake_cipher(100_000);
        let r = send_all(d.path(), "song-cipher", "", &cipher).unwrap();
        assert_eq!((r.kind, r.size, r.sha256.clone()), (Kind::SongCipher, cipher.len() as u64, sha(&cipher)));
        assert_eq!(std::fs::read(&r.file).unwrap(), cipher);
        // 파일창고 없이 결과만 적어 본다 → 목록·내주기·상태
        let cid = format!("b{}", "a".repeat(58));
        complete(d.path(), &r, Ok(cid.clone()), vec![format!("https://kiosk.tail1234.ts.net/ipfs/{cid}")]);
        assert!(!r.file.exists(), "올린 뒤 받은 파일은 지운다(파일창고에만 남는다)");
        let ((s, v), _) = call(d.path(), json!({ "action": "status", "id": r.id }));
        assert_eq!(s, 200);
        assert_eq!(v["status"], "done");
        assert_eq!(v["cid"], cid.as_str());
        assert_eq!(v["urls"][0], format!("https://kiosk.tail1234.ts.net/ipfs/{cid}"));
        assert_eq!(used_bytes(d.path()), cipher.len() as u64);
        assert!(crate::arcade_gw::serves(&cid), "맡은 CID 는 판매자 게이트웨이가 내준다");
        let idx = std::fs::read_to_string(index_path(d.path())).unwrap();
        for word in ["\"key\"", "\"k\"", "secret", "grant"] { assert!(!idx.contains(word), "열쇠 칸 없음: {word}"); }
        crate::arcade_gw::set_stored_files(&HashSet::new());
    }

    #[test]
    fn 평문_곡_모양이_다른_크기_해시_틀림_순서_틀림은_거절() {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let d = tmp();
        // 평문 mp3(ID3) — 크기가 잠근 모양이어도 첫 조각에서 막는다
        let mut plain = fake_cipher(5000);
        plain[..4].copy_from_slice(b"ID3\x03");
        assert_eq!(send_all(d.path(), "song-cipher", "", &plain).unwrap_err()["code"], "not-locked");
        // 잠근 모양이 아닌 크기
        let odd = vec![7u8; 65_576 + 30];
        assert_eq!(send_all(d.path(), "song-cipher", "", &odd).unwrap_err()["code"], "not-locked");
        // 너무 큼 · 모르는 종류
        let ((_, v), _) = call(d.path(), json!({ "action": "start", "kind": "song-cipher", "size": MAX_SONG_CIPHER + 1, "sha256": "a".repeat(64) }));
        assert_eq!(v["code"], "too-large");
        let ((_, v), _) = call(d.path(), json!({ "action": "start", "kind": "public", "mime": "application/x-msdownload", "size": 10, "sha256": "a".repeat(64) }));
        assert_eq!(v["code"], "bad-kind");
        let ((_, v), _) = call(d.path(), json!({ "action": "start", "kind": "public", "mime": "image/png", "size": MAX_COVER + 1, "sha256": "a".repeat(64) }));
        assert_eq!(v["code"], "too-large");
        // 해시가 다르면 finish 에서 거절하고 받은 파일을 지운다
        let c = fake_cipher(1000);
        let ((_, v), _) = call(d.path(), json!({ "action": "start", "kind": "song-cipher", "size": c.len(), "sha256": sha(b"other") }));
        let id = v["id"].as_str().unwrap().to_string();
        let ((s, v), _) = call(d.path(), json!({ "action": "chunk", "id": id, "offset": 5, "data": base64::engine::general_purpose::STANDARD.encode(&c) }));
        assert_eq!((s, v["code"].as_str()), (409, Some("offset")));
        call(d.path(), json!({ "action": "chunk", "id": id, "offset": 0, "data": base64::engine::general_purpose::STANDARD.encode(&c) }));
        let ((_, v), r) = call(d.path(), json!({ "action": "finish", "id": id }));
        assert_eq!(v["code"], "hash");
        assert!(r.is_none());
        assert_eq!(std::fs::read_dir(d.path().join("in")).unwrap().count(), 0);
        // 다른 id · 받는 중 없음
        let ((_, v), _) = call(d.path(), json!({ "action": "chunk", "id": "zz", "offset": 0, "data": "AA==" }));
        assert_eq!(v["code"], "no-session");
    }

    #[test]
    fn 곁들이는_종류마다_머리와_크기를_본다() {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let d = tmp();
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        png.extend(vec![1u8; 500]);
        assert_eq!(send_all(d.path(), "public", "image/png", &png).unwrap().kind, Kind::Cover);
        let mut mp4 = b"\0\0\0\x18ftypisom".to_vec();
        mp4.extend(vec![2u8; 2000]);
        assert_eq!(send_all(d.path(), "public", "video/mp4", &mp4).unwrap().kind, Kind::Loop);
        let mut wav = b"RIFF\x24\0\0\0WAVEfmt ".to_vec();
        wav.extend(vec![3u8; 2000]);
        assert_eq!(send_all(d.path(), "public", "audio/wav", &wav).unwrap().kind, Kind::Preview);
        assert_eq!(send_all(d.path(), "public", "audio/wav", &vec![0u8; MAX_PREVIEW as usize + 1]).unwrap_err()["code"], "too-large");
        assert!(send_all(d.path(), "public", "audio/wav", &wav[4..]).is_err(), "머리가 다르면 거절");
        assert_eq!(send_all(d.path(), "public", "text/plain", "[00:01.00]안녕\n".as_bytes()).unwrap().kind, Kind::Lyrics);
        // 이름만 바꾼 것: png 라면서 실행 파일 머리 · 가사라면서 이진
        let mut exe = b"MZ\x90\0".to_vec();
        exe.extend(vec![0u8; 100]);
        assert_eq!(send_all(d.path(), "public", "image/png", &exe).unwrap_err()["code"], "bad-file");
        assert_eq!(send_all(d.path(), "public", "text/plain", &[0xff, 0xfe, 0, 0]).unwrap_err()["code"], "bad-file");
    }

    #[test]
    fn 나눔_자리와_디스크_남은_자리를_지킨다() {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let d = tmp();
        let c = fake_cipher(1000);
        let ((s, v), _) = handle_in(d.path(), &json!({ "action": "start", "kind": "song-cipher", "size": c.len(), "sha256": sha(&c) }), &free_none);
        assert_eq!((s, v["code"].as_str()), (507, Some("disk-full")));
        std::fs::write(index_path(d.path()), serde_json::to_vec(&json!([{ "cid": format!("b{}", "c".repeat(58)), "size": QUOTA_BYTES - 10 }])).unwrap()).unwrap();
        let ((s, v), _) = call(d.path(), json!({ "action": "start", "kind": "song-cipher", "size": c.len(), "sha256": sha(&c) }));
        assert_eq!((s, v["code"].as_str()), (507, Some("quota")));
        let ((_, v), _) = call(d.path(), json!({ "action": "info" }));
        assert_eq!(v["usedBytes"], QUOTA_BYTES - 10);
        assert_eq!(v["quotaBytes"], QUOTA_BYTES);
        assert_eq!(v["chunkBytes"], CHUNK_BYTES);
        assert_eq!(v["limits"]["cover"], MAX_COVER);
    }

    #[test]
    fn 실패한_올리기는_목록에_넣지_않는다() {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let d = tmp();
        let r = send_all(d.path(), "song-cipher", "", &fake_cipher(300)).unwrap();
        complete(d.path(), &r, Err("이 컴퓨터 파일창고(IPFS)가 꺼져 있어요.".into()), vec![]);
        let ((_, v), _) = call(d.path(), json!({ "action": "status", "id": r.id }));
        assert_eq!(v["status"], "failed");
        assert!(v["message"].as_str().unwrap().contains("IPFS"));
        assert_eq!(used_bytes(d.path()), 0);
    }

    #[test]
    fn kubo_add_답의_마지막_해시() {
        let body = "{\"Name\":\"f\",\"Hash\":\"bafkreiaaa\",\"Size\":\"3\"}\n";
        assert_eq!(added_cid(body).as_deref(), Some("bafkreiaaa"));
        assert_eq!(added_cid("nope"), None);
    }

    #[test]
    fn 열쇠를_받거나_적는_칸이_없다() {
        let src = include_str!("song_store.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        for word in ["lock_secret", "\"key\"", "productKey", "grant"] { assert!(!body.contains(word), "{word}"); }
    }
}
