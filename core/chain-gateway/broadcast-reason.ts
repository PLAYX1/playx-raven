export type BroadcastReason = 'fee' | 'conflict' | 'asset' | 'dust' | 'chain' | 'script' | 'refused' | 'inputs';

export function parseBroadcastReason(reason: unknown): BroadcastReason {
  switch (reason) {
    case 'fee': case 'conflict': case 'asset': case 'dust': case 'chain': case 'script': case 'inputs': return reason;
    default: return 'refused';
  }
}

export function broadcastRejectMessage(reason: BroadcastReason): string {
  switch (reason) {
    case 'inputs': return '보내려던 동전이 이미 쓰였을 수 있어요. 다른 기기에서 보냈는지 확인해 주세요. 이 기록을 지우면 남은 잔액을 다시 쓸 수 있어요.';
    case 'fee': return '수수료가 너무 낮다고 거절됐어요. 잠시 뒤 다시 보내 주세요.';
    case 'conflict': return '서버가 거절했습니다. 같은 입력으로 새 거래를 만들지 말고 기존 거래를 확인해 주세요.';
    case 'asset': return '자산 규칙에 맞지 않아 거절됐어요. 수량과 자산 이름을 확인해 주세요.';
    case 'dust': return '금액이 너무 작아 보낼 수 없어요.';
    case 'chain': return '앞선 거래가 아직 완료되지 않았어요. 몇 분 뒤 다시 보내 주세요.';
    case 'script': return '서명이 맞지 않아 거절됐어요. 앱을 다시 열고 처음부터 해 주세요.';
    case 'refused': return '서버가 이 거래를 거절했습니다. 보관 기록을 유지하고 입력과 수수료를 확인해 주세요.';
  }
}
