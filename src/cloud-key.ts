import { invoke } from "@tauri-apps/api/core";

let askPassword: () => Promise<string | null> = async () => null;
export function bindCloudKeyPrompt(prompt: typeof askPassword) {
  askPassword = prompt;
}

export async function readCloudKey() {
  // 🔴 인쇄와 같이 노드가 꺼져도 볼 수 있고, 암호가 있으면 풀린 지갑도 다시 묻는다.
  const state = await invoke<{ encrypted: boolean }>("wallet_lock_state").catch(() => null);
  let walletPass = state?.encrypted ? await askPassword() : "";
  if (walletPass === null) return null;
  try {
    return invoke<{ key?: string }>("cloud_key_show", { walletPass });
  } finally {
    walletPass = "";
  }
}
