/**
 * 「이 컴퓨터 → RVN 노드」가 **아직 제대로 답하지 못할 때** 화면에 할 말을 정한다(순수 함수 — 시험: scripts/node-start.test.mjs).
 *
 * ## 🔴 12-07 신고 「이게 켜진 건가요? 3시간째인데」 (0.9.80)
 *
 * 화면은 114분째 「노드가 켜지는 중 · 켜기 시작」 + 「30분~1시간 넘게 걸릴 수 있어요」였다. 노드는 이미 다 켜져서
 * 장부를 받는 중이었다. 틀린 것이 셋이었다:
 *
 * 1. **「바쁨」을 「켜지는 중」으로 읽었다.** 장부를 받는 동안 코어는 화면의 짧은 물음(3초)에 늦게 답한다. 그 답
 *    (「노드가 바빠서…」)을 켜지는 중으로 묶어 같은 카드를 그렸다.
 * 2. **단계가 비면 「켜기 시작」을 적었다.** 켜기는 이미 끝났으니 켜기 단계가 없다. 진행률은 노드 기록에 있었다.
 * 3. **「30분~1시간」은 장부를 여는 시간이지 받는 시간이 아니다.** 처음 받는 데는 몇 시간에서 하루 넘게 걸린다.
 *
 * 이제 셋으로 가른다 — 켜지는 중(boot) · 장부 받는 중(sync) · 바빠서 답이 늦음(busy) — 그리고 각각 아는 만큼만 말한다.
 */
import { t, tf } from "./i18n";

export type NodeBoot = {
  known?: boolean; booting?: boolean; stalled?: boolean; exited?: boolean; done?: boolean;
  phase?: string; say?: string; elapsed_secs?: number | null; quiet_secs?: number | null;
  error?: string | null; error_say?: string | null;
  /** 0~1. 노드 기록의 마지막 `UpdateTip`. */
  progress?: number | null;
  height?: number | null; tip_date?: string | null; peer_height?: number | null;
  /** 다 켜진 뒤 장부를 받는 중(진행률이 99.99% 아래). */
  syncing?: boolean; sync_stalled?: boolean; eta_secs?: number | null;
};
/** 노드가 마지막으로 제대로 답했을 때 읽은 값(이번 실행 동안만 기억한다). */
export type NodeSeen = { at: number; blocks: number; headers: number; peers: number | null };
export type DiskNow = { known?: boolean; free_gb?: number | null } | null;

export type StartKind = "boot" | "sync" | "busy";
/** quiet = 기록이 한참 그대로다(멈춘 것 같다) · heal = 장부 여는 중에 30분 넘게 멈춤(장부 다시 만들기를 내민다). */
export type StartTrouble = null | "exited" | "boot" | "heal" | "quiet";
export type StartCard = {
  kind: StartKind; title: string;
  /** 지금 상태 — 위에서부터 한 줄씩. */
  lines: string[];
  /** 얼마나 걸리는지·무엇을 하면 되는지. */
  guide: string;
  /** 눈에 띄게 적을 것(디스크·연결). */
  warns: string[];
  trouble: StartTrouble;
  /** 멈춤 설명 한 줄(trouble 이 quiet·boot·heal 일 때). */
  troubleSay: string;
};

/** 이보다 남은 공간이 적으면 미리 말한다(GB). 장부는 받을수록 커진다. */
export const DISK_WARN_GB = 10;
/** 「장부 여는 중」에서 이만큼 기록이 없으면 「장부 다시 만들기」를 내민다. */
export const BOOT_HEAL_SECS = 30 * 60;
/** 받는 중이 아닌데 노드가 답도 안 하고 기록도 이만큼 그대로면 「멈춘 것 같다」. 다 받은 노드도 1분쯤마다 한 줄은 적는다. */
export const BUSY_QUIET_SECS = 30 * 60;
/** 마지막으로 읽은 연결 수를 이만큼만 믿는다. */
export const SEEN_FRESH_MS = 10 * 60 * 1000;

/** 노드가 「아직 준비 중」(-28)이라며 알려 준 단계를 사람 말로. 모르면 빈 글. */
export function warmPhase(msg: string): string {
  if (/Loading block index/i.test(msg)) return "블록 목록을 읽는 중";
  if (/Verifying wallet/i.test(msg)) return "지갑 파일 확인하는 중";
  if (/Verifying/i.test(msg)) return "블록을 확인하는 중";
  if (/Rewinding|Activating/i.test(msg)) return "장부를 정리하는 중";
  if (/Rescanning/i.test(msg)) return "지갑 기록 다시 훑는 중";
  if (/Loading wallet/i.test(msg)) return "지갑을 여는 중";
  if (/Pruning/i.test(msg)) return "오래된 블록 정리하는 중";
  if (/Loading P2P addresses|Loading banlist|Starting network/i.test(msg)) return "네트워크 연결 준비하는 중";
  return "";
}

/** 지금 어느 경우인가. 노드가 살아 있다(답했거나 바쁘다)는 것은 부르는 쪽이 이미 확인했다. */
export function startKind(boot: NodeBoot | null, msg = ""): StartKind {
  if (boot?.booting) return "boot";
  if (warmPhase(msg) || /warming up|Upgrading|Replaying|Reindexing|Loading addresses/i.test(msg)) return "boot";
  if (boot?.syncing && typeof boot.progress === "number") return "sync";
  return "busy";
}

/**
 * 12-23 키오스크: 장부를 다 받은 노드도 컴퓨터가 바쁘면 3초 안에 답을 못 한다. 그것을 「장부 여는 중」으로 말해서
 * 「장부 다 받으면 켜져요」가 계속 남았다. 답만 늦었고(바쁨), 최근 기록이 끝까지 따라잡았다고 하면 다 받은 것이다.
 */
export function busyButSynced(boot: NodeBoot | null, msg = ""): boolean {
  return /노드가 바빠/.test(msg) && !!boot && !boot.booting && !boot.exited && !boot.syncing && boot.phase !== "stopping"
    && typeof boot.progress === "number" && boot.progress > 0.9999
    && typeof boot.quiet_secs === "number" && boot.quiet_secs < 30 * 60;
}

/** 초 → 「40초」·「3분」. */
export function durText(secs: number | null | undefined): string {
  const n = Math.max(0, Math.floor(Number(secs) || 0));
  return n >= 60 ? tf("{0}분", Math.floor(n / 60)) : tf("{0}초", n);
}
/** 긴 시간은 시간으로 — 「114분」이 아니라 「1시간 54분」. */
export function durLong(secs: number | null | undefined): string {
  const n = Math.max(0, Math.floor(Number(secs) || 0));
  if (n < 2 * 3600) return durText(n);
  return tf("{0}시간 {1}분", Math.floor(n / 3600), Math.floor((n % 3600) / 60));
}
/** 남은 시간 어림 — 「약 40분」·「약 5시간」·「약 2일」. */
export function etaWords(secs: number): string {
  const hour = secs / 3600;
  if (hour < 1) return tf("약 {0}분", Math.max(1, Math.round(secs / 60)));
  if (hour < 48) return tf("약 {0}시간", Math.round(hour));
  return tf("약 {0}일", Math.round(hour / 24));
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const count = (n: number) => Math.floor(n).toLocaleString("en-US");

/** 진행률 글자 — 초반 0.xx% 가 「0.0%」로 멈춰 보이지 않게 1% 아래는 둘째 자리까지. */
export function pctText(progress: number): string {
  const p = Math.max(0, Math.min(1, progress)) * 100;
  return p < 1 ? p.toFixed(2) : p.toFixed(1);
}

/** 장부 끝 높이(아는 만큼). 노드가 직접 답한 값이 먼저, 없으면 연결된 상대가 알려 준 값. 내 높이보다 작으면 모르는 것이다. */
export function totalBlocks(boot: NodeBoot | null, seen: NodeSeen | null): number | null {
  const mine = num(boot?.height) ?? 0;
  const own = num(seen?.headers);
  if (own !== null && own > 0 && own >= mine) return own;
  const peer = num(boot?.peer_height);
  return peer !== null && peer > 0 && peer >= mine ? peer : null;
}

/** 방금 읽은 연결 수(오래됐으면 모른다). */
export function freshPeers(seen: NodeSeen | null, nowMs: number): number | null {
  if (!seen || nowMs - seen.at > SEEN_FRESH_MS) return null;
  return num(seen.peers);
}

/** 「장부 받는 중 37.2% · 블록 1,234,567 / 4,512,000」. 받은 블록이 아직 없으면 「아직 다른 노드와 연결 중」. */
export function syncLine(boot: NodeBoot | null, seen: NodeSeen | null, nowMs: number): string {
  const height = num(boot?.height);
  const peers = freshPeers(seen, nowMs);
  if ((height ?? 0) <= 0 && (num(boot?.progress) ?? 0) < 0.0001) {
    return peers !== null ? tf("아직 다른 노드와 연결 중이에요 (연결 {0}곳)", peers) : t("아직 다른 노드와 연결 중이에요");
  }
  const pct = pctText(num(boot?.progress) ?? 0);
  if (height === null) return tf("장부 받는 중 {0}%", pct);
  const total = totalBlocks(boot, seen);
  return total !== null
    ? tf("장부 받는 중 {0}% · 블록 {1} / {2}", pct, count(height), count(total))
    : tf("장부 받는 중 {0}% · 블록 {1}", pct, count(height));
}

export function startCard(a: {
  boot: NodeBoot | null; msg?: string; elapsedSecs: number; seen: NodeSeen | null; disk: DiskNow; nowMs: number;
}): StartCard {
  const { boot, seen, nowMs } = a;
  const msg = a.msg || "";
  const kind = startKind(boot, msg);
  const quiet = num(boot?.quiet_secs);
  const lines: string[] = [];
  const warns: string[] = [];
  let title: string, guide: string;
  let trouble: StartTrouble = null;
  let troubleSay = "";

  if (kind === "boot") {
    const phase = boot?.booting && boot.say ? t(boot.say) : t(warmPhase(msg) || "켜기 시작");
    title = t("노드가 시작하는 중입니다");
    lines.push(tf("노드가 켜지는 중 · {0} (디스크가 느리면 몇 분 걸려요)", phase));
    lines.push(tf("켜진 지 {0}째", durLong(a.elapsedSecs)) + (quiet !== null && boot?.booting ? ` · ${tf("마지막 기록 {0} 전", durLong(quiet))}` : ""));
    guide = t("이미 받아 둔 장부를 여는 데는 보통 몇 분이고, 느린 디스크는 더 걸려요. 처음 켠 컴퓨터는 그다음에 장부 전체(40GB 넘음)를 내려받는데, 컴퓨터와 인터넷에 따라 몇 시간에서 하루 넘게 걸려요. 컴퓨터를 끄지 말고 이 앱을 켜 두세요.");
    if (boot?.booting && boot.stalled) {
      trouble = boot.phase === "chainstate" && (quiet ?? 0) >= BOOT_HEAL_SECS ? "heal" : "boot";
      troubleSay = tf("노드 기록이 {0}째 그대로예요 · 마지막 단계: {1}", durLong(quiet), t(boot.say || "켜기 시작"));
    }
  } else if (kind === "sync") {
    title = t("장부를 받는 중입니다");
    lines.push(syncLine(boot, seen, nowMs));
    const date = boot?.tip_date && (num(boot.height) ?? 0) > 0 ? String(boot.tip_date) : "";
    if (date) lines.push(tf("{0} 까지의 장부를 받았어요", date));
    const eta = num(boot?.eta_secs);
    if (!boot?.sync_stalled && (num(boot?.height) ?? 0) > 0) {
      lines.push(eta !== null ? tf("남은 시간 {0} (컴퓨터·인터넷에 따라 달라져요)", etaWords(eta)) : t("남은 시간은 재는 중이에요"));
    }
    lines.push(t("노드는 켜져 있어요. 장부를 받느라 바빠서 화면 물음에 답이 늦을 뿐이에요."));
    guide = t("처음에는 레이븐코인 장부 전체(40GB 넘음)를 내려받아 하나씩 확인해요. 컴퓨터와 인터넷에 따라 몇 시간에서 하루 넘게 걸려요. 컴퓨터를 끄지 말고 이 앱을 켜 두세요. 다 받으면 잔액이 나옵니다. 껐다 켜도 받은 데서 이어서 받아요.");
    if (boot?.sync_stalled) {
      trouble = "quiet";
      troubleSay = num(boot.height) !== null
        ? tf("노드 기록이 {0}째 그대로예요 · 블록 {1} 에서 멈춘 것 같아요", durLong(quiet), count(num(boot.height)!))
        : tf("노드 기록이 {0}째 그대로예요", durLong(quiet));
    }
    if (freshPeers(seen, nowMs) === 0) warns.push(t("다른 노드와 연결이 0곳이에요. 인터넷 연결을 확인해 주세요."));
  } else {
    title = t("노드가 바빠서 답이 늦어요");
    lines.push(t("노드는 켜져 있어요. 하던 일을 마치면 잔액과 상태가 다시 나와요."));
    if (quiet !== null && boot?.known) lines.push(tf("마지막 기록 {0} 전", durLong(quiet)));
    guide = t("컴퓨터를 끄지 말고 이 앱을 켜 두세요.");
    if (boot?.known && !boot.exited && quiet !== null && quiet >= BUSY_QUIET_SECS) {
      trouble = "quiet";
      troubleSay = tf("노드 기록이 {0}째 그대로예요", durLong(quiet));
    }
  }
  // 오류를 남기고 꺼졌다는 기록이 있으면 그것이 먼저다(이유가 적혀 있다).
  if (boot?.exited && boot.error_say) trouble = "exited";

  const free = a.disk?.known ? num(a.disk.free_gb) : null;
  if (free !== null && free < DISK_WARN_GB) {
    warns.push(tf("디스크 남은 공간이 {0}GB예요. 장부를 받다가 모자라면 노드가 멈춰요. 공간을 비워 주세요.", free));
  }
  return { kind, title, lines, guide, warns, trouble, troubleSay };
}

/** 지갑 화면 한 줄 — 「지갑은 노드가 켜지면 열려요 · 지금: …」. 받는 중이면 받는 중이라고 한다. */
export function walletWaitText(boot: NodeBoot | null, msg: string, seen: NodeSeen | null, nowMs: number): string {
  const kind = startKind(boot, msg);
  if (kind === "sync") return tf("잔액은 장부를 다 받으면 나와요 · 지금: {0}", syncLine(boot, seen, nowMs));
  if (kind === "busy") return t("노드가 바빠서 답이 늦어요. 잠시 뒤 다시 읽어요.");
  const phase = boot?.booting && boot.say ? t(boot.say) : t(warmPhase(msg) || "켜기 시작");
  const elapsed = boot?.booting && typeof boot.elapsed_secs === "number" ? ` · ${tf("{0}째", durLong(boot.elapsed_secs))}` : "";
  const stuck = boot?.booting && boot.stalled ? ` · ${t("기록이 5분 넘게 멈춰 있어요 — 「이 컴퓨터 → RVN 노드」에서 알려 주세요")}` : "";
  return `${tf("지갑은 노드가 켜지면 열려요 · 지금: {0}", phase)}${elapsed}${stuck}`;
}
