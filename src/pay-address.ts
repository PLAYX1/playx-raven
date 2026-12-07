/* 12-07 받는 주소 「자동」 — 올리기 화면이 발행 직전에 부른다(Rust `song_payto.rs` work_pay_address).
 * 판매자 주소(서명하는 주소)는 그대로 두고 **받는 주소만** 상품마다 다르다 — 곡 결제는 받는 주소로 곡을 가린다.
 * 화면·사전에 기대지 않는 순수 조각이다(올리기 화면 둘과 시험이 같이 쓴다). */
type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
const RVN_ADDRESS = /^R[1-9A-HJ-NP-Za-km-z]{25,34}$/;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e ?? "")).slice(0, 160);

/** 발행 입력의 받는 주소를 이 상품만의 주소로 바꾼다(있으면 다시 쓰고 없을 때만 만든다). 값이 없는(무료) 상품은 그대로.
 *  못 만들면 던진다 — 같은 주소로 조용히 올리지 않는다. */
export async function withOwnPayAddress<T extends { type: string; asset: string; priceAtoms: unknown; receivingAddress: string }>(invoke: Invoke, input: T): Promise<T> {
  if (input.priceAtoms === null || input.priceAtoms === undefined || input.priceAtoms === "invalid") return input;
  let address = "";
  try {
    const r = await invoke<{ address?: string }>("work_pay_address", { kind: input.type, key: input.asset });
    address = String(r?.address ?? "");
    if (!RVN_ADDRESS.test(address)) throw new Error(address ? "address" : "empty");
  } catch (e) {
    throw new Error(`받는 주소를 만들지 못했어요(${errText(e)}) → 지갑과 노드가 켜져 있는지 확인한 뒤 다시 눌러 주세요.`);
  }
  return { ...input, receivingAddress: address };
}
