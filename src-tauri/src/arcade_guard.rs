//! 12-07 오락실 게임 WebRTC 막이 — 게임 HTML 을 내줄 때 `<head>` 의 **첫 `<script>`** 로 끼워 넣는 스크립트.
//!
//! 🔴 왜: 게임은 `sandbox allow-scripts`(불투명 출처) + CSP 안에서 돈다. CSP 는 WebRTC 를 못 막는다 — `RTCPeerConnection` 에
//!    STUN/TURN 서버를 적으면 UDP 가 나가 사람의 IP 와 게임 안 값이 샌다(지갑 저장소 P5 브라우저 시험이 크롬·WebKit 에서 확인).
//!    막이는 게임 코드보다 먼저 돌아 RTCPeerConnection·RTCDataChannel·WebTransport·navigator.mediaDevices 등을 undefined 로 못 박고,
//!    막이 없는 새 창(srcdoc iframe · 닫힌 shadow root 안 iframe · 선언형 shadow root)으로 되찾는 길을 닫는다.
//! 🔴 `arcade_guard.js` 는 지갑 저장소 `scripts/arcade-guard.mjs` 의 `ARCADE_GUARD_JS` 와 **같은 바이트**다(끝 줄바꿈 없음 · LF).
//!    한 글자라도 바뀌면 CSP 해시가 바뀐다 — 지갑 쪽을 고치면 이 파일과 `GUARD_SHA256` 을 함께 바꾼다(아래 시험이 지킨다).
//!    공유 사이트(/arcade/ipfs/ — 앱 오락실이 여는 길)는 사이트가 같은 막이를 끼운다. 이 파일은 이 컴퓨터의 미리보기 칸(arcade_preview.rs)용이다.
use base64::Engine;
use sha2::{Digest, Sha256};
use std::sync::OnceLock;

const GUARD_FILE: &str = include_str!("arcade_guard.js");
/// 지갑 저장소 `ARCADE_GUARD_SHA256` 과 같아야 한다.
pub const GUARD_SHA256: &str = "2de9c0d38829c3aadbc1d7f9ee67f123a5bb905258082b3063b14b1c0a260c42";

/// 막이 글자. 브라우저는 스크립트 글자의 줄바꿈을 LF 로 고친 뒤 해시를 내므로(윈도우 체크아웃의 CRLF) 여기서도 LF 로 맞춘다.
pub fn guard_js() -> &'static str {
    static JS: OnceLock<String> = OnceLock::new();
    JS.get_or_init(|| GUARD_FILE.replace("\r\n", "\n"))
}

/// CSP `script-src` 에 적는 해시 — 이 인라인 스크립트 하나만 허용한다('unsafe-inline' 아님).
pub fn csp_hash() -> String {
    format!("'sha256-{}'", base64::engine::general_purpose::STANDARD.encode(Sha256::digest(guard_js().as_bytes())))
}

fn is_space(c: u8) -> bool { matches!(c, 0x09 | 0x0a | 0x0c | 0x0d | 0x20) }

/// 게임 HTML 바이트에 막이를 끼운다(지갑 저장소 `injectArcadeGuard` 와 같은 규칙). 못 끼우는 문서(UTF-16 BOM)는 `None` — 내주지 않는다.
///  · 자리: doctype 바로 뒤(없으면 맨 앞). 그 앞에는 공백밖에 없으므로 게임의 어떤 태그·스크립트도 막이보다 앞설 수 없다.
///    (주석은 건너뛰지 않는다 — `<!-->` 같은 주석 끝 규칙 차이로 게임 스크립트 뒤에 끼워질 수 있다.)
///  · UTF-8 BOM 은 뗀다. UTF-16 BOM 은 브라우저가 머리(charset)보다 BOM 을 믿어 막이 글자가 깨진다 → 거절.
///  · `adowroot`(대소문자 무관 — shadowrootmode · 옛 shadowroot 속성의 토막)는 한 바이트를 바꿔 무디게 한다:
///    닫힌 선언형 shadow root 안의 iframe 은 막이 눈에 안 보인다.
pub fn inject(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut b = bytes;
    if b.len() >= 2 && ((b[0] == 0xff && b[1] == 0xfe) || (b[0] == 0xfe && b[1] == 0xff)) { return None; }
    if b.len() >= 3 && b[0] == 0xef && b[1] == 0xbb && b[2] == 0xbf { b = &b[3..]; }
    let mut at = 0;
    while at < b.len() && is_space(b[at]) { at += 1; }
    const DOCTYPE: &[u8] = b"<!doctype";
    let mut head = 0;
    if b.len() >= at + DOCTYPE.len() && b[at..at + DOCTYPE.len()].eq_ignore_ascii_case(DOCTYPE) {
        if let Some(end) = b[at + DOCTYPE.len()..].iter().position(|c| *c == b'>') { head = at + DOCTYPE.len() + end + 1; }
    }
    const FRAGMENT: &[u8] = b"adowroot";
    let mut rest = b[head..].to_vec();
    let mut i = 0;
    while i + FRAGMENT.len() <= rest.len() {
        if rest[i..i + FRAGMENT.len()].eq_ignore_ascii_case(FRAGMENT) { rest[i + 5] = b'-'; }
        i += 1;
    }
    let js = guard_js();
    let mut out = Vec::with_capacity(b.len() + js.len() + 17);
    out.extend_from_slice(&b[..head]);
    out.extend_from_slice(b"<script>");
    out.extend_from_slice(js.as_bytes());
    out.extend_from_slice(b"</script>");
    out.extend_from_slice(&rest);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tag() -> String { format!("<script>{}</script>", guard_js()) }
    fn inj(s: &str) -> String { String::from_utf8(inject(s.as_bytes()).unwrap()).unwrap() }

    #[test]
    fn 막이_글자는_지갑_저장소와_같은_바이트() {
        assert_eq!(hex::encode(Sha256::digest(guard_js().as_bytes())), GUARD_SHA256);
        assert_eq!(csp_hash(), "'sha256-LenA04gpw6rbwdf57mfxI6W7kFJYCCswY7FLHAomDEI='");
        let js = guard_js();
        assert!(js.is_ascii() && !js.contains('\r') && !js.to_ascii_lowercase().contains("</script") && !js.contains("<!--") && !js.contains('\\') && !js.contains('`'));
        for name in ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription", "RTCIceCandidate", "WebTransport", "mediaDevices", "getUserMedia"] {
            assert!(js.contains(&format!("\"{name}\"")), "{name}");
        }
    }

    #[test]
    fn 막이는_doctype_바로_뒤_게임의_어떤_태그보다_먼저() {
        let t = tag();
        assert_eq!(inj("<!doctype html><html><head><script src=\"game.js\"></script></head></html>"), format!("<!doctype html>{t}<html><head><script src=\"game.js\"></script></head></html>"));
        assert_eq!(inj(" \r\n\t<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 4.01//EN\">\n<script src=a.js></script>"), format!(" \r\n\t<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 4.01//EN\">{t}\n<script src=a.js></script>"));
        assert_eq!(inj("<script src=a.js></script>"), format!("{t}<script src=a.js></script>"));
        assert_eq!(inj(""), t);
        for evil in ["<!--><script src=evil.js></script>--><!doctype html>", "<!doctypx html><script src=evil.js></script>", "<script src=evil.js></script><!doctype html>", "<!doctype html", "x<!doctype html><script src=evil.js></script>"] {
            assert!(inj(evil).starts_with(&t), "{evil}");
        }
        assert!(inj("<!doctype html SYSTEM \"a>b\"><script src=evil.js></script>").starts_with(&format!("<!doctype html SYSTEM \"a>{t}")));
    }

    #[test]
    fn bom_과_선언형_shadow_root() {
        let t = tag();
        assert_eq!(String::from_utf8(inject(b"\xef\xbb\xbf<!doctype html><p>").unwrap()).unwrap(), format!("<!doctype html>{t}<p>"));
        assert!(inject(&[0xff, 0xfe, 0x3c, 0x00]).is_none());
        assert!(inject(&[0xfe, 0xff, 0x00, 0x3c]).is_none());
        let src = "<!doctype html><div><template shadowrootmode=\"closed\"><iframe srcdoc=\"x\"></iframe></template></div><template ShadowRoot=open></template><p>hadowrootmode</p>";
        let out = inj(src);
        assert!(!out.replace(&t, "").to_ascii_lowercase().contains("adowroot"));
        assert_eq!(out.len(), src.len() + t.len());
        assert!(out.contains("<template shadowr-otmode=\"closed\">") && out.contains("<template ShadowR-ot=open>"));
        assert_eq!(inj("<!doctype html><p style=\"box-shadow:0 0 1px\">shadow root</p>"), format!("<!doctype html>{t}<p style=\"box-shadow:0 0 1px\">shadow root</p>"));
    }
}
