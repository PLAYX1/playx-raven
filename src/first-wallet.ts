/**
 * 완전히 새 컴퓨터의 첫 결정 — 「새 지갑 만들기」 / 「전에 쓰던 지갑이 있어요」.
 *
 * 🔴 12-11 — 새 컴퓨터에서 노드가 영영 안 켜졌다. 러스트는 버릴 무작위 지갑을 먼저 만들지 않으려고
 *    노드 첫 시작을 첫 질문 뒤로 미루는데(설계서 10절 ④), 그 첫 질문 팝업은 10-06 에 없어졌다.
 *    팝업은 되살리지 않는다(대표: 첫 화면에 팝업 없음). 대신 첫 화면 「내 돈」 카드 안에 한 줄로 묻는다.
 *    기다리는 동안에만 보이고(`boot_first_state`), 「새 지갑 만들기」가 기다림을 푼다(`boot_first_go`).
 *    옛 지갑이 있는 사람은 되살리기로 간다 — 지갑 파일이 생기면 러스트가 알아서 기다림을 끝낸다.
 *
 * 시험: src-tauri/src/boot.rs `첫_화면에_새_지갑_만들기가_있다`, scripts/first-wallet.test.mjs.
 */
export type FirstWalletDeps = {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  /** 복구 단어 12개로 되살리기를 연다. */
  words: () => void;
  /** 백업 파일 되돌리기 칸으로 간다. */
  file: () => void;
  /** 새 지갑을 만들기 시작한 뒤(노드가 켜지는 중) 화면을 다시 그린다. */
  started?: () => void;
  t?: (s: string) => string;
  doc?: Document;
  every?: (run: () => void, ms: number) => number;
  stop?: (id: number) => void;
  /** 윈도우면 방화벽 창이 뜨기 전에 이름을 먼저 알려 준다(12-17 대표 「이게 뭐지 하지 않을까」). */
  windows?: boolean;
};

/** 러스트의 답을 읽는다. 못 읽으면 보이지 않는다 — 모를 때 「지갑이 없어요」라고 말하지 않는다. */
export function waitingFrom(answer: unknown): boolean {
  return !!answer && typeof answer === "object" && (answer as { waiting?: unknown }).waiting === true;
}

export function wireFirstWallet(d: FirstWalletDeps): { paint: () => Promise<boolean> } {
  const doc = d.doc ?? document;
  const t = d.t ?? ((s: string) => s);
  const every = d.every ?? ((run, ms) => window.setInterval(run, ms));
  const stop = d.stop ?? ((id) => window.clearInterval(id));
  const box = doc.getElementById("v2-first");
  const go = doc.getElementById("v2-first-new") as HTMLButtonElement | null;
  const say = doc.getElementById("v2-first-say");
  const win = doc.getElementById("v2-first-win");
  if (win) win.hidden = !d.windows;
  let timer: number | null = null;

  const show = (on: boolean) => {
    if (box) box.hidden = !on;
    // 기다리는 동안 「내 돈」 카드의 다른 줄(잔액·받기·보내기·QR…)을 숨긴다 — CSS :has 를 모르는 웹뷰를 위한 같은 표시(desk-v2.css).
    const card = typeof box?.closest === "function" ? box.closest(".overview") : null;
    card?.classList.toggle("v2-first-on", on);
    if (!on && timer !== null) { stop(timer); timer = null; }
  };

  const paint = async (): Promise<boolean> => {
    let waiting = false;
    try { waiting = waitingFrom(await d.invoke("boot_first_state")); } catch { waiting = false; }
    show(waiting);
    // 되살리기로 지갑 파일이 생기면 러스트가 기다림을 끝낸다 — 그때 이 줄도 사라져야 한다(가볍게 5초마다, 보이는 동안만).
    if (waiting && timer === null) timer = every(() => { void paint(); }, 5000);
    return waiting;
  };

  go?.addEventListener("click", async () => {
    go.disabled = true;
    if (say) say.textContent = t("새 지갑을 만들고 있어요. 준비가 끝나면 잔액이 보여요.");
    try {
      await d.invoke("boot_first_go");
      show(false);
      d.started?.();
    } catch {
      go.disabled = false;
      if (say) say.textContent = t("지금은 시작하지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    }
  });
  doc.getElementById("v2-first-words")?.addEventListener("click", () => d.words());
  doc.getElementById("v2-first-file")?.addEventListener("click", () => d.file());
  return { paint };
}
