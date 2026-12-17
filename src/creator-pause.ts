import { songSellOpen } from './song-sell-flag';
/*
 * 「내 상품 올리기」(옛 `RV.<종류>.<이름>` 체인 자산 발행) 임시 잠금 — 대표 결정 2026-10-14.
 * 새 발행 방식(지갑 core publish-route · 새 이름 규칙)으로 옮기는 동안 데스크탑에서 새로 올리기·등록을 막는다.
 * 막는 것: 파일 올리기·서명(준비)·체인 등록(마법사 ⑥⑦, 끌어놓기 「발행」). 그대로 두는 것: 이미 올린 상품 보기·장터 읽기·검증·구매·열람 처리.
 * 되돌리기: 아래 상수 하나를 false 로. (core 쪽 옛 이름 차단 legacyIssueGuard 는 이 상수와 별개로 늘 켜져 있다.)
 */
export const CREATOR_PUBLISH_PAUSED: boolean = true;

/** 사람에게 보이는 안내(어르신도 읽을 수 있게 — 기술 용어 없음). */
export const CREATOR_PAUSE_SAY = '새 발행 방식으로 옮기는 중이라 지금은 상품 올리기를 잠시 사용할 수 없어요. 이미 올린 상품을 보거나 사는 것은 그대로 할 수 있어요.';
/** 새 「올려 팔기」(노래·책·파일)가 열려 있을 때의 안내(12-18). 바로 위에 되는 단추가 있는데 「사용할 수 없어요」라고 말하지 않는다. */
export const CREATOR_MOVED_SAY = '노래·책·파일은 위 「올려 팔기」에서 올려요. 게임은 장터 「게임 올리기」에서 올려요.';
export const CREATOR_PAUSE_NEXT = '준비가 끝나면 다시 열려요.';

/** 잠금 안내 한 줄(마법사·끌어놓기 화면 공용). 잠금이 꺼져 있으면 null. */
export function pauseNotice(doc: Document, id: string, paused: boolean = CREATOR_PUBLISH_PAUSED): HTMLElement | null {
  if (!paused) return null;
  const p = doc.createElement('p');
  const moved = songSellOpen();
  p.id = id; p.className = moved ? 'meta cw-paused' : 'creator-bad cw-paused'; p.setAttribute('role', 'status');
  p.textContent = moved ? CREATOR_MOVED_SAY : `${CREATOR_PAUSE_SAY} ${CREATOR_PAUSE_NEXT}`;
  return p;
}

/**
 * 12-18 화면 정리(대표 「필요없는 파일이나 경로 버튼은 지우고」): 새 「올려 팔기」가 열려 있고 옛 발행이 잠긴 동안에는
 * 눌러도 되지 않는 옛 입구(올리기 마법사·끌어놓기 발행·열린 장터(시험)·상품 대량 등록)를 화면에서 걷는다. 코드와 자료는 그대로다.
 * 옛 방식으로 올린 상품이 있는 컴퓨터(목록 키에 한 건이라도)는 그 상품을 관리해야 하니 예전 화면 그대로 둔다.
 * 시험은 옛 화면을 계속 돌려 보려고 OLD_TOOLS_KEY 를 '1' 로 둔다.
 */
export const OLD_TOOLS_KEY = 'rv-old-sell-tools';
export function oldSellToolsHidden(mineKey: string, store: Pick<Storage, 'getItem'> | null = globalThis.localStorage ?? null): boolean {
  if (!CREATOR_PUBLISH_PAUSED || !songSellOpen()) return false;
  try {
    if (store?.getItem(OLD_TOOLS_KEY) === '1') return false;
    const mine = JSON.parse(store?.getItem(mineKey) ?? '[]');
    const bought = JSON.parse(store?.getItem('rv-market-purchases-v1') ?? '[]'); // 옛 열린 장터에서 산 기록(open-market.ts)
    return ![mine, bought].some((x) => x && typeof x === 'object' && Object.keys(x).length);
  } catch { return false; } // 모르면 걷지 않는다
}
