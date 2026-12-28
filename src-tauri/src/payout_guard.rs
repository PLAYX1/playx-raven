//! Before money RPCs, persist an exclusive intent. Errors/crashes leave it blocked.
//! Most lanes are reconciled by a person. Payment-QR lanes (`payqr-<ref>`, `btcpay-<ref>`) are reconciled
//! automatically from verified facts only: `pay_qr.rs` finds the payment in the node's own wallet history
//! (two reads ≥30s apart before declaring "not sent"), `btc.rs` asks both Esplora hosts for the txid.
//! Anything unreadable or ambiguous stays blocked (fail closed) — see `settle_pending`.
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};
const BLOCKED: &str = "이전 지급 결과가 미확인입니다. 재송금하지 말고 거래 내역과 지급 기록을 대표에게 확인받아 주세요.";
fn sync_parent(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    fs::File::open(path.parent().ok_or("저장 경로 오류")?)
        .and_then(|f| f.sync_all())
        .map_err(|_| "지급 기록 동기화 실패")?;
    Ok(())
}
fn private_new(path: &Path) -> std::io::Result<fs::File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}
/// 새로 만들기만 한다(있으면 실패 — 덮어쓰지 않는다). 디스크까지 내린 뒤에 돌아온다.
pub fn create_new(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("저장 경로 오류")?;
    fs::create_dir_all(dir).map_err(|_| "저장 폴더 생성 실패")?;
    let mut f = private_new(path).map_err(|_| "기록 생성 실패")?;
    f.write_all(bytes).and_then(|_| f.sync_all()).map_err(|_| "기록 저장 실패")?;
    sync_parent(path)
}
/// 이 칸에 남은 기록이 있나 — 읽지 못해도, 있는지조차 모르면 있다고 본다.
pub fn pending_left(dir: &Path, lane: &str) -> bool {
    !matches!(fs::symlink_metadata(dir.join(format!("{lane}.pending"))), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
}
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("저장 경로 오류")?;
    fs::create_dir_all(dir).map_err(|_| "저장 폴더 생성 실패")?;
    // Exclusive staging; stale staging is never read as a ledger or receipt.
    let tmp = path.with_extension(format!(
        "tmp-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| "시계 오류")?
            .as_nanos()
    ));
    let result = (|| {
        let mut f = private_new(&tmp).map_err(|_| "임시 기록 생성 실패")?;
        f.write_all(bytes)
            .and_then(|_| f.sync_all())
            .map_err(|_| "기록 저장 실패")?;
        drop(f);
        fs::rename(&tmp, path).map_err(|_| "기록 교체 실패")?;
        sync_parent(path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}
// Serialize marker/receipt checks and acknowledgements across processes. A crash
// can leave this short-lived guard behind; recovery must fail closed as for pending.
struct MutationGuard(PathBuf);
impl MutationGuard {
    fn take(dir: &Path, lane: &str) -> Result<Self, String> {
        let path = dir.join(format!("{lane}.guard"));
        // 결제 QR 칸만: 이 표지는 파일 몇 개를 고치는 동안(밀리초)만 쥔다 — 네트워크를 기다리지 않는다.
        // 10분 넘게 남아 있으면 앞 프로세스가 그 사이 죽은 것이다(확인: 파일 시각). 지우고 한 번만 다시 잡는다.
        // 12-17 오락실(한 판 `arcplay-` · 예전 `arcade` · 게임 안 물건 `arcitem-`)도 같은 까닭으로. 두 번 보내기는 이 표지가 아니라 `.pending` 이 막는다.
        // 다른 칸은 예전대로 닫힌 채 둔다(사람이 본다).
        if (lane == "arcade" || lane == "devfee" || ["payqr-", "btcpay-", "arcitem-", "arcplay-"].iter().any(|p| lane.starts_with(p))) && stale_guard(&path) { let _ = fs::remove_file(&path); }
        let f = private_new(&path).map_err(|_| BLOCKED)?;
        f.sync_all().map_err(|_| BLOCKED)?;
        sync_parent(&path)?;
        Ok(Self(path))
    }
}
pub const STALE_GUARD_SECS: u64 = 600;
fn stale_guard(path: &Path) -> bool {
    fs::metadata(path).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age.as_secs() > STALE_GUARD_SECS)
}
impl Drop for MutationGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub enum Begin {
    New(Pending),
    Done(String),
}
pub struct Pending {
    marker: PathBuf,
    receipt: PathBuf,
    intent: Vec<u8>,
}
pub fn begin(dir: &Path, lane: &str, id: &str, intent: &[u8]) -> Result<Begin, String> {
    if [lane, id].iter().any(|s| {
        s.is_empty() || s.len() > 128 || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }) {
        return Err("지급 식별자가 올바르지 않습니다.".into());
    }
    fs::create_dir_all(dir).map_err(|_| "지급 기록 폴더 생성 실패")?;
    let _mutation = MutationGuard::take(dir, lane)?;
    let marker = dir.join(format!("{lane}.pending"));
    let receipt = dir.join(format!("{lane}-{id}.done"));
    // A completed request can replay its receipt even while awaiting UI acknowledgement.
    if let Ok(bytes) = fs::read(&receipt) {
        if bytes.len() == intent.len() + 65
            && &bytes[65..] == intent
            && bytes[64] == b'\n'
            && bytes[..64].iter().all(|b| b.is_ascii_hexdigit())
        {
            return Ok(Begin::Done(
                String::from_utf8(bytes[..64].to_vec()).map_err(|_| "지급 기록 오류")?,
            ));
        }
        return Err("기존 지급 내용과 다릅니다. 대표 확인이 필요합니다.".into());
    }
    let mut f = private_new(&marker).map_err(|_| BLOCKED)?;
    let mut marker_bytes = id.as_bytes().to_vec();
    marker_bytes.push(b'\n');
    marker_bytes.extend(intent);
    f.write_all(&marker_bytes)
        .and_then(|_| f.sync_all())
        .map_err(|_| "지급 기록 저장 실패")?;
    drop(f);
    sync_parent(&marker)?;
    match fs::read(&receipt) {
        Ok(bytes) => {
            if bytes.len() != intent.len() + 65
                || &bytes[65..] != intent
                || bytes[64] != b'\n'
                || !bytes[..64].iter().all(|b| b.is_ascii_hexdigit())
            {
                return Err("기존 지급 내용과 다릅니다. 대표 확인이 필요합니다.".into());
            }
            let txid = String::from_utf8(bytes[..64].to_vec()).map_err(|_| "지급 기록 오류")?;
            fs::remove_file(&marker).map_err(|_| BLOCKED)?;
            sync_parent(&marker)?;
            Ok(Begin::Done(txid))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Begin::New(Pending {
            marker,
            receipt,
            intent: intent.to_vec(),
        })),
        Err(_) => Err(BLOCKED.into()),
    }
}
impl Pending {
    /// Only for a caller that KNOWS nothing reached the network (e.g. signing itself failed,
    /// no broadcast attempted). Anything ambiguous must keep the marker (fail closed).
    pub fn abandon_unsent(self) -> Result<(), String> {
        fs::remove_file(&self.marker).map_err(|_| BLOCKED)?;
        sync_parent(&self.marker)
    }
    pub fn complete_waiting_ack(&self, txid: &str) -> Result<(), String> {
        if txid.len() != 64 || !txid.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(BLOCKED.into());
        }
        let mut bytes = txid.as_bytes().to_vec();
        bytes.push(b'\n');
        bytes.extend(&self.intent);
        atomic_write(&self.receipt, &bytes)
    }
    pub fn complete(self, txid: &str) -> Result<(), String> {
        if txid.len() != 64 || !txid.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(BLOCKED.into());
        }
        let mut bytes = txid.as_bytes().to_vec();
        bytes.push(b'\n');
        bytes.extend(&self.intent);
        atomic_write(&self.receipt, &bytes)?;
        fs::remove_file(&self.marker).map_err(|_| BLOCKED)?;
        sync_parent(&self.marker)
    }
}

/// The UI received the successful result. A crash before this IPC leaves the lane locked.
pub fn acknowledge(dir: &Path, lane: &str, id: &str) -> Result<(), String> {
    if [lane, id].iter().any(|s| {
        s.is_empty() || s.len() > 128 || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }) {
        return Err("지급 식별자 오류".into());
    }
    let _mutation = MutationGuard::take(dir, lane)?;
    let receipt = fs::read(dir.join(format!("{lane}-{id}.done"))).map_err(|_| BLOCKED)?;
    if receipt.len() < 65
        || receipt[64] != b'\n'
        || !receipt[..64].iter().all(|b| b.is_ascii_hexdigit())
    {
        return Err(BLOCKED.into());
    }
    let mut expected = id.as_bytes().to_vec();
    expected.push(b'\n');
    expected.extend(&receipt[65..]);
    let marker = dir.join(format!("{lane}.pending"));
    let actual = match fs::read(&marker) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(BLOCKED.into()),
    };
    if actual != expected {
        return Err(BLOCKED.into());
    }
    fs::remove_file(&marker).map_err(|_| BLOCKED)?;
    sync_parent(&marker)
}

/// Read only: never creates a pending intent or calls a payment RPC.
pub fn receipt(dir: &Path, lane: &str, id: &str, intent: &[u8]) -> Result<Option<String>, String> {
    if [lane, id].iter().any(|s| {
        s.is_empty() || s.len() > 128 || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }) {
        return Err("지급 식별자 오류".into());
    }
    let bytes = match fs::read(dir.join(format!("{lane}-{id}.done"))) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(BLOCKED.into()),
    };
    if bytes.len() != intent.len() + 65
        || bytes[64] != b'\n'
        || &bytes[65..] != intent
        || !bytes[..64].iter().all(|b| b.is_ascii_hexdigit())
    {
        return Err("기존 지급 내용과 다릅니다.".into());
    }
    Ok(Some(
        String::from_utf8(bytes[..64].to_vec()).map_err(|_| BLOCKED)?,
    ))
}

/// OS-owned lock is released on process death. The file is never deleted: removing
/// it would permit two processes to lock different inodes for the same journal.
pub struct ProcessLock(std::fs::File);
impl ProcessLock {
    pub fn take(dir: &Path, name: &str) -> Result<Self, String> {
        fs::create_dir_all(dir).map_err(|_| "원장 폴더 생성 실패")?;
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options
            .open(dir.join(format!("{name}.lock")))
            .map_err(|_| "원장 잠금 파일 오류")?;
        file.try_lock()
            .map_err(|_| "다른 프로세스가 원장을 처리 중입니다.")?;
        Ok(Self(file))
    }
}
impl Drop for ProcessLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

fn name_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// 이 칸(lane)에 결과를 모르는 지급이 남아 있으면 (기록 내용 = id\n내용, 남은 지 얼마나). 읽기만 한다.
/// 결제 QR(`pay_qr.rs` · `btc.rs`)은 결제마다 칸을 따로 쓴다 — 한 결제가 막혀도 다른 결제는 막지 않는다.
pub fn pending(dir: &Path, lane: &str) -> Option<(Vec<u8>, std::time::Duration)> {
    if !name_ok(lane) { return None; }
    let path = dir.join(format!("{lane}.pending"));
    let bytes = fs::read(&path).ok()?;
    let age = fs::metadata(&path).ok()?.modified().ok()?.elapsed().unwrap_or_default();
    Some((bytes, age))
}

/// 결과를 모르던 지급을 **확인한 사실로** 닫는다. Some(txid) = 나갔다(영수증을 남긴다) · None = 안 나갔다(기록을 지운다).
/// 남은 기록이 바로 이 결제(id·내용이 같다)일 때만 — 다르면 손대지 않는다.
pub fn settle_pending(dir: &Path, lane: &str, id: &str, intent: &[u8], txid: Option<&str>) -> Result<(), String> {
    if !name_ok(lane) || !name_ok(id) { return Err("지급 식별자 오류".into()); }
    let _mutation = MutationGuard::take(dir, lane)?;
    let marker = dir.join(format!("{lane}.pending"));
    let mut expected = id.as_bytes().to_vec();
    expected.push(b'\n');
    expected.extend(intent);
    if fs::read(&marker).map_err(|_| BLOCKED)? != expected { return Err(BLOCKED.into()); }
    if let Some(txid) = txid {
        if txid.len() != 64 || !txid.bytes().all(|b| b.is_ascii_hexdigit()) { return Err(BLOCKED.into()); }
        let mut bytes = txid.as_bytes().to_vec();
        bytes.push(b'\n');
        bytes.extend(intent);
        atomic_write(&dir.join(format!("{lane}-{id}.done")), &bytes)?;
    }
    fs::remove_file(&marker).map_err(|_| BLOCKED)?;
    sync_parent(&marker)
}

/// 거래 번호도 없는 예전 기록을 **사람이 확인하고** 옆으로 치운다(지우지 않는다 — `….set-aside-<초>`). 저절로 부르지 않는다.
pub fn set_aside(dir: &Path, lane: &str) -> Result<(), String> {
    if !name_ok(lane) { return Err("지급 식별자 오류".into()); }
    let _mutation = MutationGuard::take(dir, lane)?;
    let marker = dir.join(format!("{lane}.pending"));
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_| "시계 오류")?.as_secs();
    fs::rename(&marker, dir.join(format!("{lane}.set-aside-{secs}"))).map_err(|_| BLOCKED)?;
    sync_parent(&marker)
}

/// 이 칸·이 결제의 영수증이 있나 — 내용(intent)을 모를 때(BTC 는 거래 번호가 내용에 들어 있다).
/// Ok(None) = 영수증 없음(파일이 없다) · Ok(Some(txid)) · Err = 읽지 못함·망가짐(부르는 쪽은 「모름」으로 닫는다).
pub fn receipt_any(dir: &Path, lane: &str, id: &str) -> Result<Option<String>, String> {
    if !name_ok(lane) || !name_ok(id) { return Err("지급 식별자 오류".into()); }
    let bytes = match fs::read(dir.join(format!("{lane}-{id}.done"))) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(BLOCKED.into()),
    };
    if bytes.len() < 65 || bytes[64] != b'\n' || !bytes[..64].iter().all(|b| b.is_ascii_hexdigit()) { return Err(BLOCKED.into()); }
    Ok(Some(String::from_utf8(bytes[..64].to_vec()).map_err(|_| BLOCKED)?))
}
/// 같은 결제 QR 을 지금 내고 있는 한 사람 자리 — 상대 수단 기록을 보고 내 기록을 남기기까지 사이에 다른 수단(BTC·RVN)이 끼어들지 못하게.
/// 명령 처음(`touched` 보다 먼저)에 잡아 끝까지 쥔다. 운영체제 파일 잠금이라 앱이 두 개 떠 있어도 막고, 앱이 죽으면 저절로 풀린다.
/// 잡지 못했거나 잠금 파일을 만들 수 없으면 None — 부르는 쪽은 보내지 않는다. 잠금 파일은 지우지 않는다(지우면 서로 다른 파일을 잠글 수 있다).
pub struct PayTurn(#[allow(dead_code)] fs::File);
impl PayTurn {
    pub fn take(dir: &Path, pay_ref: &str) -> Option<PayTurn> {
        if !name_ok(pay_ref) { return None; }
        fs::create_dir_all(dir).ok()?;
        let f = OpenOptions::new().create(true).truncate(false).write(true).open(dir.join(format!("turn-{pay_ref}.lock"))).ok()?;
        f.try_lock().ok()?;
        Some(PayTurn(f))
    }
}

/// 이 결제(id)가 다른 칸(`lanes`)에 기록이 있나 — 대기 중이거나 영수증이 있으면(또는 읽지 못하면) true.
/// 같은 결제 QR 을 BTC·RVN 두 수단으로 두 번 내지 않게 한다.
pub fn touched(dir: &Path, lanes: &[String], id: &str) -> bool {
    lanes.iter().any(|lane| pending(dir, lane).is_some() || dir.join(format!("{lane}.pending")).exists() || !matches!(receipt_any(dir, lane, id), Ok(None)))
}

/// 칸 이름이 `prefix` 로 시작하는 영수증들의 거래 번호(이미 어느 결제로 친 거래 — 다른 결제의 증거로 다시 쓰지 않는다).
pub fn receipt_txids(dir: &Path, prefix: &str) -> Vec<String> {
    let Ok(rd) = fs::read_dir(dir) else { return Vec::new() };
    rd.filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_str().is_some_and(|n| n.starts_with(prefix) && n.ends_with(".done")))
        .filter_map(|e| fs::read(e.path()).ok())
        .filter(|b| b.len() >= 65 && b[64] == b'\n' && b[..64].iter().all(|c| c.is_ascii_hexdigit()))
        .filter_map(|b| String::from_utf8(b[..64].to_vec()).ok())
        .collect()
}

#[cfg(test)]
mod pending_tests {
    use super::*;

    fn dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("rv-guard-{tag}-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn 같은_결제는_한_번에_한_수단만_낸다() {
        let d = dir("turn");
        let a = PayTurn::take(&d, "turn-a").unwrap();
        assert!(PayTurn::take(&d, "turn-a").is_none(), "다른 수단이 끼어들지 못한다");
        assert!(PayTurn::take(&d, "turn-b").is_some(), "다른 결제는 막지 않는다");
        drop(a);
        assert!(PayTurn::take(&d, "turn-a").is_some(), "끝나면 풀린다");
    }

    #[test]
    fn per_payment_lanes_do_not_block_each_other_and_settle_both_ways() {
        let d = dir("lanes");
        let a = match begin(&d, "payqr-aaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaa", b"[1]").unwrap() { Begin::New(g) => g, _ => panic!() };
        // 다른 결제는 다른 칸 — 막히지 않는다.
        let b = match begin(&d, "payqr-bbbbbbbbbbbbbbbb", "bbbbbbbbbbbbbbbb", b"[2]").unwrap() { Begin::New(g) => g, _ => panic!() };
        // 같은 결제는 결과를 모르는 동안 막힌다.
        assert!(begin(&d, "payqr-aaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaa", b"[1]").is_err());
        assert!(pending(&d, "payqr-aaaaaaaaaaaaaaaa").is_some());
        // 다른 내용으로는 닫지 못한다.
        assert!(settle_pending(&d, "payqr-aaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaa", b"[9]", None).is_err());
        // 나갔다 → 영수증 · 다시 부르면 같은 거래 번호.
        let tx = "ab".repeat(32);
        settle_pending(&d, "payqr-aaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaa", b"[1]", Some(&tx)).unwrap();
        assert!(matches!(begin(&d, "payqr-aaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaa", b"[1]").unwrap(), Begin::Done(t) if t == tx));
        assert_eq!(receipt_txids(&d, "payqr-"), vec![tx.clone()]);
        // 안 나갔다 → 기록을 지우고 다시 낼 수 있다.
        settle_pending(&d, "payqr-bbbbbbbbbbbbbbbb", "bbbbbbbbbbbbbbbb", b"[2]", None).unwrap();
        assert!(pending(&d, "payqr-bbbbbbbbbbbbbbbb").is_none());
        assert!(matches!(begin(&d, "payqr-bbbbbbbbbbbbbbbb", "bbbbbbbbbbbbbbbb", b"[2]").unwrap(), Begin::New(_)));
        drop((a, b));
        // 내용을 몰라도 영수증을 읽는다 · 망가지면 오류(모름).
        assert_eq!(receipt_any(&d, "payqr-aaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaa").unwrap(), Some(tx.clone()));
        assert_eq!(receipt_any(&d, "payqr-cccccccccccccccc", "cccccccccccccccc").unwrap(), None);
        fs::write(d.join("payqr-cccccccccccccccc-cccccccccccccccc.done"), b"zz").unwrap();
        assert!(receipt_any(&d, "payqr-cccccccccccccccc", "cccccccccccccccc").is_err());
        // 다른 수단(칸)의 기록: 영수증·대기·망가짐 모두 「건드렸다」.
        assert!(touched(&d, &["payqr-aaaaaaaaaaaaaaaa".into()], "aaaaaaaaaaaaaaaa"));
        assert!(touched(&d, &["payqr-cccccccccccccccc".into()], "cccccccccccccccc"));
        assert!(!touched(&d, &["btcpay-aaaaaaaaaaaaaaaa".into()], "aaaaaaaaaaaaaaaa"));
        let _pend = match begin(&d, "btcpay-dddddddddddddddd", "dddddddddddddddd", b"[3]").unwrap() { Begin::New(g) => g, _ => panic!() };
        assert!(touched(&d, &["btcpay-dddddddddddddddd".into()], "dddddddddddddddd"));
        // 죽은 프로세스가 남긴 표지(.guard): 결제 QR 칸은 10분 넘으면 풀고, 새 것·다른 칸은 그대로 막힌다.
        let g = d.join("payqr-eeeeeeeeeeeeeeee.guard");
        fs::write(&g, b"").unwrap();
        assert!(begin(&d, "payqr-eeeeeeeeeeeeeeee", "eeeeeeeeeeeeeeee", b"[5]").is_err(), "갓 생긴 표지는 그대로 막는다");
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(STALE_GUARD_SECS + 5);
        fs::File::options().write(true).open(&g).unwrap().set_modified(old).unwrap();
        assert!(matches!(begin(&d, "payqr-eeeeeeeeeeeeeeee", "eeeeeeeeeeeeeeee", b"[5]").unwrap(), Begin::New(_)), "10분 넘은 표지는 풀린다");
        let g3 = d.join("arcade.guard");
        fs::write(&g3, b"").unwrap();
        assert!(begin(&d, "arcade", "x1", b"[6]").is_err());
        fs::File::options().write(true).open(&g3).unwrap().set_modified(old).unwrap();
        assert!(matches!(begin(&d, "arcade", "x1", b"[6]").unwrap(), Begin::New(_)), "오락실 칸도 10분 넘은 표지는 풀린다");
        assert!(begin(&d, "arcade", "x2", b"[6]").is_err(), "그래도 결과를 모르는 기록(.pending)은 그대로 막는다");
        let g2 = d.join("send.guard");
        fs::write(&g2, b"").unwrap();
        fs::File::options().write(true).open(&g2).unwrap().set_modified(old).unwrap();
        assert!(begin(&d, "send", "x1", b"[6]").is_err(), "다른 칸은 사람이 본다");
        let _ = fs::remove_dir_all(&d);
    }
}
