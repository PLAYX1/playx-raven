//! Putting files into IPFS so an asset can point at them.
//!
//! Everything added here is pinned immediately. An unpinned file survives only
//! until the next garbage collection, and an asset pointing at a collected file
//! is an asset whose picture is gone — which is the exact failure this whole
//! app exists to prevent.
//!
//! One hard constraint from the chain: Ravencoin stores a 34-byte IPFS hash and
//! validates that it re-encodes to a 46-character `Qm…` string
//! (assets/assets.cpp: `CheckEncoded`). That is CIDv0. A CIDv1 hash is longer,
//! will not fit, and the node rejects the issue transaction — so every add here
//! forces `cid-version=0` rather than trusting the daemon's default, which a
//! user's own IPFS config can change.

use serde::Deserialize;
use serde_json::{json, Value};

const API: crate::ports::Addr = crate::ports::IPFS_API;

/// One file on its way into IPFS.
#[derive(Deserialize)]
pub struct Incoming {
    pub name: String,
    pub bytes: Vec<u8>,
}

#[derive(Deserialize)]
struct AddedLine {
    #[serde(rename = "Name")]
    name: String,
    #[serde(rename = "Hash")]
    hash: String,
}

/// The add endpoint answers with newline-delimited JSON, one line per object it
/// created — every file, then every enclosing directory, deepest first.
fn parse_added(body: &str) -> Vec<AddedLine> {
    body.lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str::<AddedLine>(l).ok())
        .collect()
}

async fn post_multipart(query: &str, form: reqwest::multipart::Form) -> Result<String, String> {
    let response = reqwest::Client::new()
        .post(format!("{API}/add?{query}"))
        .multipart(form)
        // Large files over localhost are still not instant, and a timeout that
        // fires mid-upload leaves a half-added file the user cannot see.
        .timeout(std::time::Duration::from_secs(600))
        .send()
        .await
        .map_err(|e| format!("IPFS 파일창고에 올리지 못했습니다: {e}"))?;

    if !response.status().is_success() {
        return Err(format!("IPFS 파일창고가 거부했습니다: {}", response.status()));
    }

    response
        .text()
        .await
        .map_err(|e| format!("IPFS 파일창고 응답을 읽지 못했습니다: {e}"))
}

/// Adds a single file and returns its CIDv0.
#[tauri::command]
pub async fn ipfs_add_file(file: Incoming) -> Result<Value, String> {
    let size = file.bytes.len() as u64;
    let part = reqwest::multipart::Part::bytes(file.bytes).file_name(file.name.clone());
    let form = reqwest::multipart::Form::new().part("file", part);

    let body = post_multipart("pin=true&cid-version=0", form).await?;
    let added = parse_added(&body);
    let hash = added
        .last()
        .map(|a| a.hash.clone())
        .ok_or_else(|| "IPFS 파일창고가 해시를 돌려주지 않았습니다".to_string())?;

    Ok(json!({ "cid": hash, "name": file.name, "size": size }))
}

/// Turns a menu document into a page anyone can open.
///
/// Deliberately one file with no scripts and no external anything: it has to
/// render from an IPFS gateway on a phone with no network beyond the shop's
/// wifi, and anything fetched from elsewhere would simply not arrive.
///
/// Image paths are relative — `./QmXXX` resolves inside the same directory when
/// the pictures were uploaded with the menu, and falls back to the gateway path
/// otherwise. Returns `None` for anything that is not a menu, so other kinds of
/// bundle are unaffected.
/// 자산 한 장. 주소를 열면 **표지와 내용이 보이게** 한다.
///
/// 🔴 왜 필요한가(실측 2026-09-08): 먼저 낸 곡 셋은 체인에 그림조차 없어서
///    (`has_ipfs:0`) 산 사람 지갑에는 `PLAYX/SONG/INEVITABLE 100` 이라는
///    **글자만** 보인다. 대표: "자산으로 주면 노래도 나오고 앨범 표지도 있고
///    가사도 있고 좀 뭐가 있어야 하는 거 아냐?"
///
/// 🔴 **우리가 없어져도 남아야 한다.** 이 프로젝트가 수수료를 가르는 기준이
///    「우리가 빠져도 되는가」다. 그래서 표지·내용을 **IPFS 폴더 안에** 두고,
///    우리 페이지 주소는 「있는 동안 더 볼 수 있는 곳」으로만 덧붙인다.
///
/// 🔴 **직접 고친 것이 있으면 그것을 그대로 쓴다**(`html`). 대표: "내 마음대로
///    수정도 가능하고" — 템플릿은 시작점이지 감옥이 아니다.
///
/// ⚠️ 노래·책 파일 자체는 안 넣는다. 곡당 3~5MB 를 영구히 드는 것은 별도 결정이다.
fn render_song(doc: &Value) -> Option<String> {
    let a = doc.get("playx_asset").or_else(|| doc.get("playx_song"))?;
    let g = |k: &str| a.get(k).and_then(Value::as_str).unwrap_or("").to_string();

    // 손으로 고친 것이 있으면 템플릿을 건너뛴다.
    let 손질 = g("html");
    if !손질.trim().is_empty() {
        return Some(손질);
    }

    let esc = |s: &str| {
        s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
    };
    let title = g("title");
    if title.is_empty() {
        return None;
    }
    let kind = g("kind");
    let maker = g("maker");
    let cover = g("cover");
    let body = g("body");          // 가사·소개·설명 — 종류마다 부르는 이름이 다르다
    let credits = g("credits");
    let listen = g("listen");
    let asset = g("asset");
    let note = g("note");          // 티켓의 날짜·장소 같은 한 줄

    /* 🔴 화면에서 고른 것과 여기서 굽는 것이 **같은 표**를 써야 한다 —
       미리보기와 실제가 다르면 미리보기가 거짓말이 된다.
       (같은 네 가지가 `main.ts` 의 `느낌표` 에도 있다. 하나를 고치면 둘 다 고친다.) */
    let (bg, fg, dim, accent) = match g("theme").as_str() {
        "paper" => ("#f4f1ea", "#1c1b18", "#6b675e", "#8a5a2b"),
        "warm"  => ("#241a17", "#f2e6dc", "#b79a86", "#e2915c"),
        "mint"  => ("#0f1f1c", "#e4f2ec", "#8fb3a8", "#5fd0a8"),
        _       => ("#12141c", "#e9e5da", "#9fb3ad", "#7fd6c0"),
    };

    // 종류마다 부르는 이름이 다르다. 「가사」라고 적힌 책은 이상하다.
    let (본문제목, 만든이제목, 표지비율) = match kind.as_str() {
        "book"   => ("소개", "지은이", "3 / 4"),
        "ticket" => ("안내", "여는 곳", "16 / 9"),
        "game"   => ("설명", "만든 사람", "1 / 1"),
        _        => ("가사", "만든 사람", "1 / 1"),
    };

    let 본문 = if body.trim().is_empty() {
        String::new()
    } else {
        format!("<h2>{}</h2><pre class=\"ly\">{}</pre>", 본문제목, esc(&body))
    };
    let 크레딧 = if credits.trim().is_empty() {
        String::new()
    } else {
        format!("<h2>{}</h2><pre class=\"ly\">{}</pre>", 만든이제목, esc(&credits))
    };
    let 한줄 = if note.trim().is_empty() {
        String::new()
    } else {
        format!("<p class=\"nt\">{}</p>", esc(&note))
    };
    let 표지 = if cover.trim().is_empty() {
        String::new()
    } else {
        format!("<img class=\"cv\" src=\"{}\" alt=\"\">", esc(&cover))
    };
    let 들으러 = if listen.trim().is_empty() {
        String::new()
    } else {
        let 말 = match kind.as_str() {
            "book"   => "책 보러 가기",
            "ticket" => "자세히 보기",
            "game"   => "레이븐홀드에서 보기",
            _        => "노래 듣기 · 악보 보기",
        };
        format!(
            "<p class=\"go\"><a href=\"{}\" target=\"_blank\" rel=\"noopener noreferrer\">{}</a><br>\
             <small>이 주소는 만든 곳이 살아 있는 동안 열립니다. 위의 표지와 내용은 이 폴더 안에 있어 그와 무관하게 남습니다.</small></p>",
            esc(&listen), 말
        )
    };
    let 이름표 = if asset.trim().is_empty() { String::new() } else { format!("<p class=\"as\">{}</p>", esc(&asset)) };
    let 만든이줄 = if maker.trim().is_empty() { String::new() } else { format!("<p class=\"ar\">{}</p>", esc(&maker)) };

    Some(format!(
        "<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\">\
<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
<title>{t}</title>\
<style>\
:root{{color-scheme:light dark}}\
body{{margin:0;background:{bg};color:{fg};font:16px/1.7 -apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Noto Sans KR',system-ui,sans-serif}}\
main{{max-width:640px;margin:0 auto;padding:28px 18px 72px}}\
.cv{{width:100%;aspect-ratio:{ratio};object-fit:cover;border-radius:14px;display:block;margin-bottom:22px}}\
h1{{font-size:28px;line-height:1.3;margin:0 0 6px;letter-spacing:-.01em}}\
.ar{{color:{dim};margin:0 0 6px;font-size:16px}}\
.nt{{color:{accent};margin:0 0 6px;font-size:15px}}\
.as{{color:{dim};opacity:.72;font-size:13px;margin:0 0 22px;word-break:break-all}}\
h2{{font-size:13px;color:{dim};margin:28px 0 8px;letter-spacing:.1em;text-transform:none}}\
.ly{{white-space:pre-wrap;font:15px/1.9 inherit;margin:0}}\
.go{{margin-top:30px;padding-top:18px;border-top:1px solid {dim}44}}\
.go a{{color:{accent};font-size:16px}}\
.go small{{color:{dim};opacity:.8;font-size:13px;line-height:1.6;display:block;margin-top:8px}}\
</style></head><body><main>{cv}<h1>{t}</h1>{ar}{nt}{as}{ly}{cr}{go}</main></body></html>",
        t = esc(&title), cv = 표지, ar = 만든이줄, nt = 한줄, as = 이름표,
        ly = 본문, cr = 크레딧, go = 들으러,
        bg = bg, fg = fg, dim = dim, accent = accent, ratio = 표지비율
    ))
}

fn render_page(doc: &Value) -> Option<String> {
    // 곡이면 곡 화면으로. 없으면 아래 메뉴판으로 떨어진다.
    if let Some(page) = render_song(doc) {
        return Some(page);
    }
    let menu = doc.get("playx_menu")?;
    let currency = menu.get("currency").and_then(Value::as_str).unwrap_or("KRW");
    let unit = match currency {
        "KRW" => "원",
        "USD" => "$",
        _ => "RVN",
    };
    let items = menu.get("items")?.as_array()?;

    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
    };

    let rows: String = items
        .iter()
        .map(|it| {
            let name = it.get("name").and_then(Value::as_str).unwrap_or("");
            let price = it.get("price").and_then(Value::as_f64);
            let img = it.get("image").and_then(Value::as_str).unwrap_or("");
            let pic = if img.is_empty() {
                String::new()
            } else {
                format!("<img src=\"/ipfs/{}\" alt=\"\" loading=\"lazy\">", esc(img))
            };
            // 가격이 없는 줄은 빈칸이 아니라 그렇게 적는다. 빈칸은 고장으로 읽힌다.
            let cost = match price {
                Some(p) if p > 0.0 => format!("{} {unit}", (p as i64)),
                _ => "가격 문의".to_string(),
            };
            format!(
                "<li>{pic}<div><b>{}</b><span>{cost}</span></div></li>",
                esc(name)
            )
        })
        .collect();

    Some(format!(
        "<!doctype html><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
         <title>메뉴</title><style>\
         body{{font:16px/1.6 -apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo',sans-serif;\
         margin:0;padding:24px;background:#fbfbfe;color:#161d2b}}\
         h1{{font-size:22px;margin:0 0 18px}}\
         ul{{list-style:none;margin:0;padding:0;max-width:560px}}\
         li{{display:flex;gap:14px;align-items:center;padding:14px 0;border-bottom:1px solid #e6eaf4}}\
         li img{{width:64px;height:64px;object-fit:cover;border-radius:10px;flex:none;background:#eef1f8}}\
         li div{{display:flex;justify-content:space-between;flex:1;gap:12px}}\
         li b{{font-weight:600}} li span{{color:#5b6478;white-space:nowrap}}\
         @media(prefers-color-scheme:dark){{body{{background:#0b1018;color:#dde3f2}}\
         li{{border-color:#2f3b57}}li span{{color:#8f9bb3}}}}\
         </style><h1>메뉴</h1><ul>{rows}</ul>"
    ))
}

/// Adds several files as one directory and returns the directory's CIDv0.
///
/// This is how an asset points at more than one thing without needing anything
/// added to the chain: the asset stores one hash, and that hash is a folder
/// holding the model, the preview image, and the metadata.
///
/// `metadata` is written into the folder as `metadata.json` when provided, so
/// the description travels with the files rather than living somewhere else
/// that can be lost separately.
/// 끌어다 놓은 **파일 경로**를 읽어 파일창고에 올린다.
///
/// ## 🔴 왜 경로로 받나
///
/// 창에 파일을 떨어뜨리면 Tauri 가 그걸 가로채서 **경로**를 준다(브라우저의
/// `File` 객체가 아니다). 그래서 화면 쪽에서는 내용을 읽을 수가 없고,
/// 여기서 읽어야 한다.
///
/// ⚠️ **아무 경로나 읽어 주면 안 된다.** 화면이 뚫리면 그 순간
///    `wallet.dat` 이든 `shopkey.json` 이든 읽어서 올릴 수 있게 된다.
///    그래서 사람이 **방금 떨어뜨린 파일만** 받는다 — 그 목록은 러스트가
///    들고 있고 화면은 못 만든다.
#[tauri::command]
pub async fn ipfs_add_dropped(path: String) -> Result<Value, String> {
    if !crate::dropbox::was_dropped(&path) {
        return Err("이 파일은 창에 떨어뜨린 것이 아닙니다.".into());
    }
    let p = std::path::Path::new(&path);
    let name = p
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".into());
    let bytes = std::fs::read(p).map_err(|e| format!("파일을 읽지 못했습니다: {e}"))?;
    ipfs_add_file(Incoming { name, bytes }).await
}

#[tauri::command]
pub async fn ipfs_add_bundle(
    files: Vec<Incoming>,
    metadata: Option<Value>,
) -> Result<Value, String> {
    if files.is_empty() && metadata.is_none() {
        return Err("올릴 파일이 없습니다".into());
    }

    let mut form = reqwest::multipart::Form::new();
    let mut listed: Vec<Value> = Vec::new();

    for f in files {
        let size = f.bytes.len() as u64;
        // The filename carries the path inside the wrapper directory. Slashes
        // in a user-supplied name would create unexpected nesting, so flatten.
        let safe = f.name.replace(['/', '\\'], "_");
        let part = reqwest::multipart::Part::bytes(f.bytes).file_name(safe.clone());
        form = form.part("file", part);
        listed.push(json!({ "name": safe, "size": size }));
    }

    if let Some(doc) = &metadata {
        let text = serde_json::to_vec_pretty(doc).map_err(|e| e.to_string())?;
        let size = text.len() as u64;
        let part = reqwest::multipart::Part::bytes(text).file_name("metadata.json".to_string());
        form = form.part("file", part);
        listed.push(json!({ "name": "metadata.json", "size": size }));

        // 사람이 볼 수 있는 화면도 같이 넣는다.
        //
        // 여기 metadata.json 만 있던 동안, "메뉴판을 올렸습니다"를 누른 사장이
        // 그 주소를 열면 파일 목록 한 줄이 나왔다. 자기가 올린 메뉴를 자기가
        // 못 보는 것이고, 손님에게 그 주소를 줘도 마찬가지다.
        //
        // 게이트웨이는 디렉터리에 index.html 이 있으면 그것을 그린다. 그러니
        // 같은 폴더 안에 한 장을 넣어 두면, 주소 하나가 곧 메뉴판이 된다 —
        // 우리 앱도, 브라우저도, 손님 폰도 같은 것을 본다.
        if let Some(page) = render_page(doc) {
            let bytes = page.into_bytes();
            let size = bytes.len() as u64;
            let part = reqwest::multipart::Part::bytes(bytes).file_name("index.html".to_string());
            form = form.part("file", part);
            listed.push(json!({ "name": "index.html", "size": size }));
        }
    }

    let body = post_multipart("pin=true&cid-version=0&wrap-with-directory=true", form).await?;
    let added = parse_added(&body);

    // The wrapper directory is the entry with an empty name; it is emitted last,
    // but match on the name rather than the position — relying on ordering here
    // would silently point the asset at one file inside the folder instead.
    let dir = added
        .iter()
        .find(|a| a.name.is_empty())
        .or_else(|| added.last())
        .ok_or_else(|| "IPFS 파일창고가 폴더 해시를 돌려주지 않았습니다".to_string())?;

    Ok(json!({ "cid": dir.hash, "files": listed }))
}

/// Builds a RIP-0014 metadata document.
///
/// The standard has one `name` and one `description`, both single strings, and
/// no concept of other languages. Korean and Japanese names therefore go into
/// `other_data`, which the spec leaves open for issuer-defined keys. A wallet
/// that has never heard of `name_ko` reads `asset_data.name` and shows the
/// English one — so adding a Korean name can never make the asset look broken
/// somewhere else.
#[tauri::command(async)]
pub fn build_metadata(
    name: String,
    description: String,
    names: Value,
    descriptions: Value,
    website: Option<String>,
    issuer: Option<String>,
    keywords: Option<String>,
) -> Value {
    let mut other = serde_json::Map::new();
    for (lang, value) in names.as_object().cloned().unwrap_or_default() {
        if let Some(s) = value.as_str().filter(|s| !s.trim().is_empty()) {
            other.insert(format!("name_{lang}"), json!(s));
        }
    }
    for (lang, value) in descriptions.as_object().cloned().unwrap_or_default() {
        if let Some(s) = value.as_str().filter(|s| !s.trim().is_empty()) {
            other.insert(format!("description_{lang}"), json!(s));
        }
    }

    let mut asset_data = serde_json::Map::new();
    asset_data.insert("name".into(), json!(name));
    asset_data.insert("description".into(), json!(description));
    if let Some(k) = keywords.filter(|s| !s.trim().is_empty()) {
        asset_data.insert("keywords".into(), json!(k));
    }

    let mut admin = serde_json::Map::new();
    if let Some(w) = website.filter(|s| !s.trim().is_empty()) {
        admin.insert("website_url".into(), json!(w));
    }
    if let Some(i) = issuer.filter(|s| !s.trim().is_empty()) {
        admin.insert("issuer".into(), json!(i));
    }

    let mut metadata = serde_json::Map::new();
    metadata.insert("asset_data".into(), Value::Object(asset_data));
    if !admin.is_empty() {
        metadata.insert("admin_data".into(), Value::Object(admin));
    }
    if !other.is_empty() {
        metadata.insert("other_data".into(), Value::Object(other));
    }

    json!({ "rip0014": { "metadata": Value::Object(metadata) } })
}

/// 남의 사진 서버에 올라간 사진을 **받아서 이 컴퓨터에도 한 부 둔다.**
///
/// ## 왜
///
/// 장터 사진은 Nostr 미디어 서버(nostr.build 등)에 올라간다. 우리가 갖고
/// 있지 않아서, **그곳이 문을 닫으면 사진이 사라진다.** 우리도 못 되살린다.
///
/// 대표님 물음: *"Nostr 이거는 노드 돌리는 사람들이 같이 안 돌려주나?
/// 우리 시스템에서 안 돌려주나?"* — 안 돌려준다. Nostr 릴레이는 **글**을
/// 나르지 사진을 보관하지 않는다.
///
/// 그래서 **사본을 하나 더 둔다.** 남의 서버가 닫혀도 노드 하나가 살아
/// 있으면 사진이 남는다.
///
/// ## 🔴 우리가 사진 서버가 되는 것과는 다르다
///
/// 남의 사진을 받아 **인터넷에 내주는 것**(NIP-96 서버)은 하지 않는다.
/// 디스크가 계속 늘고, 대역폭이 나가고, 노드가 바깥에 열려 있어야 하고,
/// 누가 불법 사진을 올리면 그게 우리 디스크에 남는다. 그 노드는 손님 결제를
/// 확인해야 하는 노드다.
///
/// 여기서 하는 것은 **내가 올린 내 사진 한 부**를 내 컴퓨터에 두는 것뿐이다.
///
/// ⚠️ 실패해도 오류를 던지지 않는다. 사본은 덤이다 — 이것 때문에 물건
///    올리기가 막히면 안 된다.
#[tauri::command]
pub async fn ipfs_keep_url(url: String) -> Value {
    let bytes = match download_photo(&url).await {
        Ok(b) => b,
        Err(why) => return json!({ "kept": false, "why": why }),
    };
    let name = url.rsplit('/').next().unwrap_or("photo").to_string();
    let part = reqwest::multipart::Part::bytes(bytes.to_vec()).file_name(name);
    let form = reqwest::multipart::Form::new().part("file", part);
    let Ok(body) = post_multipart("pin=true&cid-version=0", form).await else {
        return json!({ "kept": false, "why": "IPFS 파일창고가 꺼져 있습니다" });
    };
    match parse_added(&body).last() {
        Some(a) => json!({ "kept": true, "cid": a.hash, "bytes": bytes.len() }),
        None => json!({ "kept": false, "why": "IPFS 파일창고가 답을 안 했습니다" }),
    }
}

/// Validate every DNS result and pin that exact set for the TLS connection.
/// Proxies and redirects cannot turn a public media URL into a LAN request.
const MAX_PHOTO_BYTES: usize = 12 * 1024 * 1024;
fn photo_url(text: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(text).map_err(|_| "사진 HTTPS 주소를 확인해 주세요.")?;
    if text.len() > 2048 || url.scheme() != "https" || !url.username().is_empty()
        || url.password().is_some() || url.fragment().is_some()
        || url.port_or_known_default() != Some(443) || url.host_str().is_none() {
        return Err("인증정보 없는 공개 HTTPS 사진 주소(443 포트)를 사용해 주세요.".into());
    }
    Ok(url)
}
fn public_photo_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v) => {
            let [a,b,_,_] = v.octets();
            !(v.is_private() || v.is_loopback() || v.is_link_local() || v.is_multicast()
                || v.is_broadcast() || v.is_documentation() || v.is_unspecified()
                || a == 0 || a >= 240 || (a == 100 && (64..=127).contains(&b))
                || (a == 192 && b == 0) || (a == 198 && (18..=19).contains(&b)))
        }
        std::net::IpAddr::V6(v) => {
            // Include mapped IPv4; require global-unicast IPv6 and exclude
            // translation/tunnel/documentation space rather than trusting it.
            if let Some(v4) = v.to_ipv4_mapped() { return public_photo_ip(v4.into()); }
            let seg = v.segments();
            (seg[0] & 0xe000) == 0x2000
                && !(seg[0] == 0x2001 && (seg[1] < 0x200 || seg[1] == 0xdb8))
                && seg[0] != 0x2002
        }
    }
}
fn photo_addresses(addresses: Vec<std::net::SocketAddr>) -> Result<Vec<std::net::SocketAddr>, String> {
    if addresses.is_empty() || addresses.len() > 32 || addresses.iter().any(|a| !public_photo_ip(a.ip())) {
        return Err("로컬·사설 주소는 보관하지 않습니다. 공개 사진 서버의 HTTPS 주소를 사용해 주세요.".into());
    }
    Ok(addresses)
}
fn photo_magic(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xff, 0xd8, 0xff]) || bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")
        || (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"))
        || (bytes.get(4..8) == Some(b"ftyp") && matches!(bytes.get(8..12), Some(b"avif") | Some(b"avis")))
}
#[cfg(test)]
async fn photo_body(response: reqwest::Response) -> Result<Vec<u8>, String> {
    capped_body(response, MAX_PHOTO_BYTES, true).await
}
/// 받은 몸통을 상한까지만 읽는다. `image` 면 사진 종류(헤더)·첫 바이트(매직)를 본다 — 쪽지 사진 **암호문**은 사진처럼 안 생겼으니 끈다.
async fn capped_body(mut response: reqwest::Response, max: usize, image: bool) -> Result<Vec<u8>, String> {
    if !response.status().is_success() { return Err("사진 서버가 거절했습니다. 원래 사진 주소를 확인해 주세요.".into()); }
    if image {
        let mime = response.headers().get(reqwest::header::CONTENT_TYPE).and_then(|h| h.to_str().ok())
            .unwrap_or("").split(';').next().unwrap_or("").trim();
        if !matches!(mime, "image/jpeg" | "image/png" | "image/gif" | "image/webp" | "image/avif") {
            return Err("JPG·PNG·GIF·WebP·AVIF 사진만 보관합니다. 사진 파일의 직접 주소를 사용해 주세요.".into());
        }
    }
    let too_big = || format!("사진이 {} MB를 넘습니다. 사진을 줄여 다시 올려 주세요.", max / (1024 * 1024));
    if response.content_length().is_some_and(|n| n > max as u64) { return Err(too_big()); }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "사진을 다 받지 못했습니다. 다시 시도해 주세요.")? {
        if chunk.len() > max.saturating_sub(bytes.len()) { return Err(too_big()); }
        bytes.extend_from_slice(&chunk);
    }
    if image && !photo_magic(&bytes) { return Err("사진 내용이 JPG·PNG·GIF·WebP·AVIF 형식과 다릅니다. 원래 사진 파일을 다시 올려 주세요.".into()); }
    Ok(bytes)
}
async fn download_photo(text: &str) -> Result<Vec<u8>, String> {
    // 장터 쪽은 예전 그대로 — 다시 보내기(redirect)를 따라가지 않는다.
    fetch_public(text, MAX_PHOTO_BYTES, true, 0).await
}
/// 다시 보내기 최대 수(release-site/api/blob.mjs fetchFollow 와 같다).
const MAX_HOPS: usize = 3;
/// 다시 보내기 주소 검사: https·443·인증정보 없음(photo_url) + **이름 주소만**(IP 주소 금지 — blob.mjs 와 같다).
fn hop_url(base: &reqwest::Url, location: &str) -> Result<reqwest::Url, String> {
    let next = base.join(location).map_err(|_| "사진 서버가 이상한 곳으로 보냈습니다.".to_string())?;
    let next = photo_url(next.as_str())?;
    let host = next.host_str().unwrap_or("");
    if host.starts_with('[') || host.parse::<std::net::IpAddr>().is_ok() { return Err("사진 서버가 IP 주소로 보냈습니다. 받지 않습니다.".into()); }
    Ok(next)
}
/// 공개 HTTPS 주소 하나를 받는다 — 단계마다 DNS 결과를 모두 검사해 그 주소로만 붙고(사설·내부 IP 금지), 프록시 금지, 상한까지만.
/// `hops` = 따라갈 다시 보내기 수(0 = 따라가지 않음). 따라갈 때도 매 단계 자동 따라가기는 끄고(Policy::none) Location 을 직접 검사한다.
/// 🔴 진짜 안전장치는 부르는 쪽의 sha256 대조다(어디서 받았든 지문이 같아야 저장).
async fn fetch_public(text: &str, max: usize, image: bool, hops: usize) -> Result<Vec<u8>, String> {
    let mut url = photo_url(text)?;
    for hop in 0..=hops {
        let host = url.host_str().ok_or("사진 서버 주소가 없습니다.")?.to_string();
        let addresses = tokio::time::timeout(std::time::Duration::from_secs(5), tokio::net::lookup_host((host.as_str(), 443)))
            .await.map_err(|_| "사진 서버 주소 확인이 오래 걸립니다.")?
            .map_err(|_| "사진 서버 주소를 확인하지 못했습니다.")?.collect();
        let addresses = photo_addresses(addresses)?;
        let client = reqwest::Client::builder().no_proxy()
            .redirect(reqwest::redirect::Policy::none()).resolve_to_addrs(&host, &addresses)
            .timeout(std::time::Duration::from_secs(if max > MAX_PHOTO_BYTES { 60 } else { 30 })).connect_timeout(std::time::Duration::from_secs(5))
            .build().map_err(|_| "안전한 사진 연결을 준비하지 못했습니다.")?;
        let response = client.get(url.clone()).send().await.map_err(|_| "사진을 받지 못했습니다. 공개 HTTPS 직접 주소인지 확인해 주세요.")?;
        if hops > 0 && response.status().is_redirection() {
            if hop == hops { return Err("사진 서버가 너무 여러 번 다른 곳으로 보냈습니다.".into()); }
            let location = response.headers().get(reqwest::header::LOCATION).and_then(|h| h.to_str().ok())
                .ok_or("사진 서버가 보낸 곳을 알 수 없습니다.")?;
            url = hop_url(&url, location)?;
            continue;
        }
        return capped_body(response, max, image).await;
    }
    Err("사진 서버가 너무 여러 번 다른 곳으로 보냈습니다.".into())
}

/// 11-23 이야기 사진 한 장(공용 사진 서버 Blossom 은 한 장 20MiB 까지 — 폰 core/talk/photo.ts MAX_PHOTO_BYTES).
/// 장터 쪽 12MB(`download_photo`)는 그대로 둔다.
pub(crate) const MAX_TALK_PHOTO_BYTES: usize = 20 * 1024 * 1024;
/// 이야기 사진(내 글의 사진) 받기 — 사진 종류·매직바이트까지 본다. 공용 사진 서버는 지문 주소에서 307 로 넘기므로 3번까지 따라간다(11-23 실측).
pub(crate) async fn download_talk_photo(text: &str) -> Result<Vec<u8>, String> {
    fetch_public(text, MAX_TALK_PHOTO_BYTES, true, MAX_HOPS).await
}
/// 쪽지 사진 **암호문** 받기 — 암호문은 사진처럼 생기지 않았으니 종류·매직바이트는 안 본다(지문은 부르는 쪽이 맞춘다).
pub(crate) async fn download_talk_cipher(text: &str) -> Result<Vec<u8>, String> {
    fetch_public(text, MAX_TALK_PHOTO_BYTES, false, MAX_HOPS).await
}
#[cfg(test)]
mod photo_security_tests {
    use super::*;
    #[test]
    fn photo_urls_and_every_resolved_address_are_restricted() {
        for bad in ["http://media.example/x", "https://user:pass@media.example/x", "https://media.example:5001/x", "https://media.example/x#fragment", "file:///synthetic"] {
            assert!(photo_url(bad).is_err(), "{bad}");
        }
        assert!(photo_url("https://image.nostr.build/photo.jpg").is_ok());
        for bad in ["127.0.0.1", "10.2.3.4", "172.16.0.1", "192.168.1.2", "169.254.169.254", "100.64.0.1", "198.18.0.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "fc00::1", "fe80::1", "2001:db8::1", "2002:7f00:1::"] {
            assert_eq!(public_photo_ip(bad.parse().unwrap()), false, "{bad}");
        }
        assert!(public_photo_ip("8.8.8.8".parse().unwrap()));
        assert!(public_photo_ip("2606:4700:4700::1111".parse().unwrap()));
        assert!(photo_addresses(vec!["8.8.8.8:443".parse().unwrap(), "127.0.0.1:443".parse().unwrap()]).is_err());
    }
    #[test]
    fn redirects_go_only_to_https_names() {
        let base = reqwest::Url::parse("https://blossom.nostr.build/a.png").unwrap();
        assert_eq!(hop_url(&base, "https://i.nostr.build/resp/orig/x.png").unwrap().as_str(), "https://i.nostr.build/resp/orig/x.png");
        assert_eq!(hop_url(&base, "/resp/orig/x.png").unwrap().as_str(), "https://blossom.nostr.build/resp/orig/x.png");
        for bad in ["http://i.nostr.build/x.png", "https://127.0.0.1/x.png", "https://[::1]/x.png", "https://8.8.8.8/x.png", "https://a.example:8443/x", "https://u:p@a.example/x", "file:///etc/passwd"] {
            assert!(hop_url(&base, bad).is_err(), "{bad}");
        }
    }
    /// 실제 공용 사진 서버(307 → i.nostr.build)에서 받아 지문이 맞는지. 네트워크가 필요해 손으로 돌린다:
    /// `cargo test --lib real_blossom_redirect -- --ignored`
    #[tokio::test]
    #[ignore]
    async fn real_blossom_redirect_follows_and_hash_matches() {
        use sha2::{Digest, Sha256};
        let h = "435f767d626e896c7bf1615e1313a2a25c32085ab353cf1c711561478a999fce";
        let url = format!("https://blossom.nostr.build/{h}.png");
        assert!(fetch_public(&url, MAX_TALK_PHOTO_BYTES, true, 0).await.is_err(), "따라가지 않으면 307 에서 멈춘다(장터 쪽 동작)");
        let bytes = download_talk_photo(&url).await.expect("다시 보내기를 따라가 받는다");
        assert_eq!(hex::encode(Sha256::digest(&bytes)), h);
    }
    #[tokio::test]
    async fn streaming_size_mime_and_magic_are_checked_without_length() {
        use axum::{routing::get, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = Router::new().route("/ok", get(|| async { ([("content-type", "image/png")], b"\x89PNG\r\n\x1a\nfixture".to_vec()) }))
            .route("/bad", get(|| async { ([("content-type", "image/png")], b"<html>fixture</html>".to_vec()) }))
            .route("/large", get(|| async {
                let chunks = futures_util::stream::iter((0..13).map(|_| Ok::<_, std::io::Error>(vec![0u8; 1024*1024])));
                ([("content-type", "image/png")], axum::body::Body::from_stream(chunks))
            }))
            .route("/huge", get(|| async {
                let chunks = futures_util::stream::iter((0..21).map(|_| Ok::<_, std::io::Error>(vec![0u8; 1024*1024])));
                ([("content-type", "application/octet-stream")], axum::body::Body::from_stream(chunks))
            }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::new();
        assert!(photo_body(client.get(format!("http://{address}/ok")).send().await.unwrap()).await.is_ok());
        assert!(photo_body(client.get(format!("http://{address}/bad")).send().await.unwrap()).await.is_err());
        let response = client.get(format!("http://{address}/large")).send().await.unwrap();
        assert_eq!(response.content_length(), None);
        assert!(photo_body(response).await.unwrap_err().contains("12 MB"));
        // 이야기 사진·암호문은 20MiB 까지 — 13MiB 는 받고, 암호문은 사진 모양이 아니어도 받는다.
        let response = client.get(format!("http://{address}/large")).send().await.unwrap();
        assert_eq!(capped_body(response, MAX_TALK_PHOTO_BYTES, true).await.unwrap_err(), "사진 내용이 JPG·PNG·GIF·WebP·AVIF 형식과 다릅니다. 원래 사진 파일을 다시 올려 주세요.");
        let response = client.get(format!("http://{address}/large")).send().await.unwrap();
        assert_eq!(capped_body(response, MAX_TALK_PHOTO_BYTES, false).await.unwrap().len(), 13 * 1024 * 1024);
        let response = client.get(format!("http://{address}/huge")).send().await.unwrap();
        assert!(capped_body(response, MAX_TALK_PHOTO_BYTES, false).await.unwrap_err().contains("20 MB"));
        let response = client.get(format!("http://{address}/bad")).send().await.unwrap();
        assert!(capped_body(response, MAX_TALK_PHOTO_BYTES, false).await.is_ok(), "암호문 길은 매직바이트를 안 본다");
        server.abort();
    }
}
