fn main() {
    name_the_windows_exe();
    tauri_build::build()
}

/// 윈도우 방화벽 알림창의 「게시자」에 나오는 이름. 비어 있으면 앱 식별자의 가운데 조각(erci)이 나온다.
/// tauri.conf.json 의 bundle.publisher 로 바꾸면 설치 파일의 레지스트리 자리까지 바뀌어
/// 다른 폴더에 깐 사람이 업데이트할 때 두 벌이 되므로, 실행 파일에만 적는다.
fn name_the_windows_exe() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let mut config: serde_json::Value = std::env::var("TAURI_CONFIG")
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    config["bundle"]["publisher"] = "RavenVault".into();
    std::env::set_var("TAURI_CONFIG", config.to_string());
}
