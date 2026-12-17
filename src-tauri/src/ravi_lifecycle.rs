//! Main-window lifecycle. Tracks only operation counts, never arguments or secrets.
use serde_json::{json, Value};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
static REQUESTED: AtomicBool = AtomicBool::new(false);
use tauri::{Emitter, Manager};
#[derive(Default)]
struct Gate { active: usize, closing: bool }
static GATE: Mutex<Gate> = Mutex::new(Gate { active: 0, closing: false });
pub(crate) struct Transfer;
impl Drop for Transfer {
    fn drop(&mut self) { let mut g=GATE.lock().unwrap_or_else(|e|e.into_inner()); g.active=g.active.saturating_sub(1); }
}
pub(crate) fn begin_transfer() -> Result<Transfer, String> {
    let mut g=GATE.lock().unwrap_or_else(|e|e.into_inner());
    if g.closing { return Err("프로그램 종료를 준비하고 있어요.".into()); }
    g.active+=1; Ok(Transfer)
}
pub(crate) fn request_close(app: &tauri::AppHandle) {
    REQUESTED.store(true, Ordering::SeqCst);
    let _=crate::ravi_companion::open_main(app);
    let _=app.emit_to("main", "ravi-close-requested", ());
}
fn lock_word(r: Result<Value, String>) -> &'static str {
    match r {
        Ok(v) if v["encrypted"] == false => "unencrypted",
        Ok(v) if v["unlocked"] == false => "locked",
        Ok(v) if v["encrypted"] == true && v["unlocked"] == true => "open",
        _ => "unknown",
    }
}
async fn lock_state() -> &'static str { lock_word(crate::raven::wallet_lock_state().await) }
/// 종료 창의 상태 질문(12-18). 노드가 바쁘면 보통 부름은 20초 넘게 줄을 서서 「상태를 확인하고 있어요…」에 멈춰 있었다.
async fn lock_state_quick() -> &'static str { lock_word(crate::raven::wallet_lock_state_quick().await) }
/// 종료 직전: 짧게 묻고, 모르면 한 번만 더 길게(끝이 있게) 묻는다. 그래도 모르면 unknown — 지어내지 않는다.
async fn lock_state_bounded() -> &'static str {
    match lock_state_quick().await {
        "unknown" => tokio::time::timeout(std::time::Duration::from_secs(20), lock_state()).await.unwrap_or("unknown"),
        s => s,
    }
}
#[tauri::command]
pub async fn ravi_lifecycle_status(app: tauri::AppHandle) -> Result<Value,String> {
    let lock=lock_state_quick().await;
    let active=GATE.lock().unwrap_or_else(|e|e.into_inner()).active;
    Ok(json!({"lock":lock,"active":active,"tray":app.tray_by_id("main").is_some()}))
}
#[tauri::command]
pub async fn ravi_prepare_quit() -> Result<Value,String> {
    {
        let mut g=GATE.lock().unwrap_or_else(|e|e.into_inner());
        if g.active>0 || g.closing { return Err("진행 중인 전송이 끝난 뒤 종료해 주세요.".into()); }
        g.closing=true;
    }
    let mut lock=lock_state_bounded().await;
    // 모름이면 잠그기를 한 번 해 본다(암호 없는 지갑의 오류·늦은 답은 넘긴다 — 종료를 막지 않는다).
    if lock=="unknown" {
        let _=tokio::time::timeout(std::time::Duration::from_secs(5), crate::wallet::lock_wallet()).await;
        lock=lock_state_quick().await;
    }
    if lock=="open" {
        if crate::wallet::lock_wallet().await.is_err() {
            GATE.lock().unwrap_or_else(|e|e.into_inner()).closing=false;
            return Err("지갑을 잠그지 못했어요. 계속 쓰기로 돌아가 다시 확인해 주세요.".into());
        }
        lock=lock_state().await;
        if lock!="locked" {
            GATE.lock().unwrap_or_else(|e|e.into_inner()).closing=false;
            return Err("지갑 잠금을 확인하지 못했어요.".into());
        }
    }
    Ok(json!({"lock":lock}))
}
#[tauri::command]
pub fn ravi_finish_quit(app: tauri::AppHandle) -> Result<(),String> {
    let g=GATE.lock().unwrap_or_else(|e|e.into_inner());
    if !g.closing || g.active>0 { return Err("종료 준비가 끝나지 않았어요.".into()); }
    app.exit(0); Ok(())
}
#[tauri::command]
pub fn ravi_cancel_quit() { GATE.lock().unwrap_or_else(|e|e.into_inner()).closing=false; }
#[tauri::command]
pub fn ravi_hide_main(app: tauri::AppHandle) -> Result<(),String> {
    if app.tray_by_id("main").is_none() { return Err("트레이를 사용할 수 없어요.".into()); }
    app.get_webview_window("main").ok_or("창을 찾지 못했어요.")?.hide().map_err(|_|"창을 숨기지 못했어요.".into())
}
#[cfg(test)]
mod tests {
    #[test]
    fn transfer_guard_blocks_quit_and_releases_on_drop() {
        let guard=super::begin_transfer().unwrap();
        assert_eq!(super::GATE.lock().unwrap().active,1);
        drop(guard);
        let mut gate=super::GATE.lock().unwrap();assert_eq!(gate.active,0);gate.closing=true;drop(gate);
        assert!(super::begin_transfer().is_err());super::ravi_cancel_quit();
        assert!(super::begin_transfer().is_ok());
    }
}

#[tauri::command]
pub fn ravi_take_close_request() -> bool { REQUESTED.swap(false, Ordering::SeqCst) }
