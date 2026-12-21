// A PLAY draft is a strict, single-item subset of core/ravi/draft-bundle.ts.
// No paths or arbitrary metadata from the caller reach the desktop upload flow.
use super::*;
use icu_normalizer::ComposingNormalizer;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
};

const MP3: u64 = 25 * 1024 * 1024;
const COVER: u64 = 2 * 1024 * 1024;
const LYRICS: u64 = 64 * 1024;
const JSON_MAX: u64 = 256 * 1024;
const CHANGED: &str = "Song draft files changed or unavailable.";
const INVALID: &str = "Invalid rv-draft.json. See get_rules.";
const BANNED: &[&str] = &[
    "스트리밍",
    "streaming",
    "suno",
    "수노",
    "당근",
    "에스크로",
    "escrow",
    "안심결제",
    "안전거래",
    "보장",
    "보호",
    "환불보장",
    "보상",
    "수익",
    "이자",
    "벌기",
    "시세",
    "투자",
    "토렌트",
    "torrent",
    "앱스토어",
    "아무파일",
    "뽑기",
    "한정이라오른다",
];

pub(super) fn rules() -> Value {
    json!({
        "how":"Call prepare_song_draft with only the name of one inbox subfolder. No links. A person must review and confirm rights in RavenVault.",
        "required":["song.mp3","one square cover.png or cover.jpg","rv-draft.json"],
        "after":"Do not queue the same song again after rejected: a person may still finish a signed upload, and the status can later become uploaded.",
        "optional":["lyrics.lrc (UTF-8)"], "ignored":["manifest.json","master.wav"],
        "mp3Bytes":MP3,"coverBytes":COVER,"lyricsBytes":LYRICS,"draftBytes":JSON_MAX,
        "draft":{"v":1,"items":[{"file":"song.mp3","title":"Song title","description":"","price":1,"aiMade":true}]},
        "limits":"Exactly one item, only the fields shown. Title 1-80 characters, description 0-300, numeric price 1-50 RVN up to 8 decimals.",
        "bannedWords":BANNED
    })
}

fn invisible(c: char) -> bool {
    matches!(c as u32, 0xad|0x61c|0x180e|0x200b..=0x200f|0x202a..=0x202e|0x2060..=0x2064|0x2066..=0x2069|0xfeff)
}

/// Lyrics are shown to the person and become public: no hidden or direction characters.
fn hidden(c: char) -> bool {
    invisible(c) || (c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

fn line(value: &Value, title: bool) -> Result<String, String> {
    let text = ComposingNormalizer::new_nfc().normalize(value.as_str().ok_or(INVALID)?);
    let s = text.trim();
    let bad = s.chars().any(|c| (c.is_control() && (title || !matches!(c,'\n'|'\t'))) ||
        invisible(c));
    let key: String = ComposingNormalizer::new_nfkc()
        .normalize(s)
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace() && !"·・.,_-".contains(*c))
        .collect();
    if bad
        || (title && s.is_empty())
        || s.chars().count() > if title { 80 } else { 300 }
        || BANNED.iter().any(|w| key.contains(w))
    {
        return Err(INVALID.into());
    }
    Ok(s.into())
}

fn metadata(bytes: &[u8]) -> Result<Value, String> {
    let v: Value = serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
        .map_err(|_| INVALID)?;
    let [item] = v["items"].as_array().ok_or(INVALID)?.as_slice() else {
        return Err(INVALID.into());
    };
    if v.as_object().ok_or(INVALID)?.len() != 2
        || v["v"] != 1
        || item.as_object().ok_or(INVALID)?.len() != 5
        || item["file"] != "song.mp3"
        || item["aiMade"] != true
        || !item["price"]
            .as_f64()
            .is_some_and(|p| (1.0..=50.0).contains(&p))
        || price_sats(&item["price"]).is_none()
    {
        return Err(INVALID.into());
    }
    Ok(
        json!({"kind":"song","title":line(&item["title"],true)?,"description":line(&item["description"],false)?,
        "price":item["price"],"aiMade":true}),
    )
}

// PNG IHDR or JPEG start-of-frame. Never decode untrusted pixels in the MCP server.
fn square(b: &[u8], png: bool) -> bool {
    if png {
        return b.len() >= 24
            && b.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
            && b[16..20] != [0; 4]
            && b[16..20] == b[20..24];
    }
    let Some(mut rest) = b.strip_prefix(&[255, 216]) else {
        return false;
    };
    while rest.starts_with(&[255]) {
        while rest.first() == Some(&255) {
            rest = &rest[1..];
        }
        let [marker, hi, lo, ..] = rest else {
            return false;
        };
        let len = u16::from_be_bytes([*hi, *lo]) as usize;
        if len < 2 || len >= rest.len() || matches!(*marker, 0xda | 0xd9) {
            return false;
        }
        if matches!(*marker,0xc0..=0xc3|0xc5..=0xc7|0xc9..=0xcb|0xcd..=0xcf) {
            return len >= 8 && rest[4..6] != [0, 0] && rest[4..6] == rest[6..8];
        }
        rest = &rest[len + 1..];
    }
    false
}

type Files = BTreeMap<String, Vec<u8>>;
fn regular(m: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if m.nlink() != 1 {
            return false;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    m.is_file()
}

fn read(dir: &Path) -> Result<Files, String> {
    let mut files = Files::new();
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
        return Err(CHANGED.into());
    }
    // Pin the parent and child directory handles. A rename between enumeration
    // and opening a file must never redirect reads through a replacement link.
    #[cfg(unix)]
    use rustix::fs::{open, openat, Mode, OFlags};
    #[cfg(unix)]
    let folder = {
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        let parent =
            open(dir.parent().ok_or(CHANGED)?, flags, Mode::empty()).map_err(|_| CHANGED)?;
        openat(
            parent,
            dir.file_name().ok_or(CHANGED)?,
            flags,
            Mode::empty(),
        )
        .map_err(|_| CHANGED)?
    };
    for entry in fs::read_dir(dir).map_err(|_| CHANGED)? {
        let e = entry.map_err(|_| CHANGED)?;
        let name = e.file_name().into_string().map_err(|_| CHANGED)?;
        let m = fs::symlink_metadata(e.path()).map_err(|_| CHANGED)?;
        if !regular(&m) {
            return Err(CHANGED.into());
        }
        let limit = match name.as_str() {
            "song.mp3" => MP3,
            "cover.png" | "cover.jpg" => COVER,
            "lyrics.lrc" => LYRICS,
            "rv-draft.json" => JSON_MAX,
            "master.wav" | "manifest.json" | ".DS_Store" => continue,
            _ => return Err("Unexpected song folder entry.".into()),
        };
        if m.len() == 0 || m.len() > limit {
            return Err(format!("Invalid size: {name}"));
        }
        #[cfg(unix)]
        let f = fs::File::from(
            openat(
                &folder,
                name.as_str(),
                OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
                Mode::empty(),
            )
            .map_err(|_| CHANGED)?,
        );
        #[cfg(not(unix))]
        let f = {
            let mut opts = fs::OpenOptions::new();
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                opts.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
            }
            opts.read(true).open(e.path()).map_err(|_| CHANGED)?
        };
        let opened = f.metadata().map_err(|_| CHANGED)?;
        if !regular(&opened) || opened.len() != m.len() {
            return Err(CHANGED.into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if opened.dev() != m.dev() || opened.ino() != m.ino() {
                return Err(CHANGED.into());
            }
        }
        let mut b = Vec::new();
        f.take(limit + 1).read_to_end(&mut b).map_err(|_| CHANGED)?;
        if b.len() as u64 != m.len() {
            return Err(CHANGED.into());
        }
        files.insert(name, b);
    }
    Ok(files)
}

fn hashes(files: &Files) -> Value {
    Value::Object(
        files
            .iter()
            .map(|(name, b)| (name.clone(), json!(hex(&Sha256::digest(b)))))
            .collect(),
    )
}

fn checked(dir: &Path, expected: &Value) -> Result<Files, String> {
    let files = read(dir)?;
    if hashes(&files) != *expected {
        return Err(CHANGED.into());
    }
    Ok(files)
}

pub(super) fn prepare(ctx: &Ctx, a: &Value) -> Result<Value, String> {
    let _one = PREPARE.lock().unwrap_or_else(|e| e.into_inner());
    if a.as_object().map(|o| o.len()) != Some(1) {
        return Err("Expected only folder.".into());
    }
    let dir = inbox_game(&ctx.inbox, a["folder"].as_str().unwrap_or(""))?;
    if crate::arcade_phone::mcp_waiting_count() >= MAX_WAITING {
        return Err("Waiting queue full (3).".into());
    }
    let files = read(&dir)?;
    let meta = metadata(files.get("rv-draft.json").ok_or(INVALID)?)?;
    let mp3 = files.get("song.mp3").ok_or("Missing song.mp3")?;
    if !(mp3.starts_with(b"ID3") || matches!(mp3.as_slice(),[255,h,..] if h&0xe0==0xe0)) {
        return Err("Invalid MP3.".into());
    }
    match (files.get("cover.png"), files.get("cover.jpg")) {
        (Some(p), None) if square(p, true) => (),
        (None, Some(j)) if square(j, false) => (),
        _ => return Err("Expected one square PNG or JPG cover.".into()),
    }
    if files
        .get("lyrics.lrc")
        .is_some_and(|b| std::str::from_utf8(b).map_or(true, |s| s.trim_start_matches('\u{feff}').chars().any(hidden)))
    {
        return Err("Invalid UTF-8 lyrics.".into());
    }
    let scan = hashes(&files);
    fs::create_dir_all(&ctx.drafts).map_err(|_| CHANGED)?;
    if !fs::symlink_metadata(&ctx.drafts).is_ok_and(|m| m.is_dir()) {
        return Err(CHANGED.into());
    }
    sweep_drafts(&ctx.drafts);
    let id = new_id();
    let root = ctx.drafts.join(&id);
    fs::create_dir(&root).map_err(|_| CHANGED)?;
    let dest = root.join("song");
    let stage = || -> Result<(), String> {
        fs::create_dir(&dest).map_err(|_| CHANGED)?;
        for (name, b) in &files {
            fs::File::create_new(dest.join(name))
                .and_then(|mut f| f.write_all(b))
                .map_err(|_| CHANGED)?;
        }
        checked(&dir, &scan)?;
        checked(&dest, &scan)?;
        crate::arcade_phone::mcp_enqueue(&id, dest, meta, scan)
    };
    if let Err(e) = stage() {
        let _ = fs::remove_dir_all(root);
        return Err(e);
    }
    Ok(
        json!({"id":id,"status":"waiting","files":files.len(),"next":"Confirm in RavenVault. Poll draft_status with this id."}),
    )
}

// Desktop IPC only. Re-read the complete snapshot before review and again on the human button press.
pub(super) fn review(id: &str, begin: bool) -> Result<Value, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let (dir, scan) = crate::arcade_phone::waiting_song(id, false)?;
    let drafts = dir.parent().and_then(Path::parent).ok_or(CHANGED)?;
    if !fs::symlink_metadata(drafts).is_ok_and(|m| m.is_dir()) {
        return Err(CHANGED.into());
    }
    let files = checked(&dir, &scan)?;
    if begin {
        crate::arcade_phone::waiting_song(id, true)?;
        return Ok(Value::Null);
    }
    Ok(Value::Object(
        files
            .into_iter()
            .map(|(name, b)| (name, Value::String(STANDARD.encode(b))))
            .collect(),
    ))
}
