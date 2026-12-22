import { invoke } from "@tauri-apps/api/core";

let askPassword: (offline: boolean) => Promise<string | null> = async () => null;
export function bindCloudKeyPrompt(prompt: typeof askPassword) {
  askPassword = prompt;
}

export async function readCloudKey() {
  // 🔴 인쇄와 같이 노드가 꺼져도 볼 수 있고, 암호가 있으면 풀린 지갑도 다시 묻는다.
  const state = await invoke<{ encrypted: boolean }>("wallet_lock_state").catch(() => null);
  // 노드가 꺼졌으면 백업 암호 봉투로 확인한다(lockbox.rs cloud_key_show 와 같은 판단).
  const envelope = state ? false : !!(await invoke<{ set?: boolean }>("backup_pass_state").catch(() => null))?.set;
  let walletPass = state?.encrypted || envelope ? await askPassword(!state) : "";
  if (walletPass === null) return null;
  try {
    return invoke<{ key?: string }>("cloud_key_show", { walletPass });
  } finally {
    walletPass = "";
  }
}
