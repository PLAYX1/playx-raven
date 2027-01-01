/**
 * 약속 증명 — 맞도장(yaksok.ex.erci.se)의 lib/dojang/engine.ts 와 바이트까지 같은 형식.
 * 어느 쪽에서 한 약속이든 같은 확인 화면이 읽는다. 규칙을 바꾸면 양쪽이 함께 바뀌어야 한다.
 *   지문(leaf) = SHA-256(0x00 || 소금 32 || SHA-256(키 순서를 고정한 JSON))
 *   묶음(root) = 머클 나무(마디 접두어 0x01, 홀수 마지막은 복제하지 않고 그대로 올림)
 *   거래 메모  = OP_RETURN "PDJ1" || root  (36바이트)
 * 거래에는 root 만 들어간다. 내용·이름·장소는 넣지 않는다. 지갑·열쇠·통신은 여기 없다.
 */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';

export const PROOF_KIND = 'dojang-proof';
export const PROOF_VERSION = 1;
const PREFIX_HEX = '50444a31'; // PDJ1
const HEX32 = /^[0-9a-f]{64}$/;
const LEAF = Uint8Array.of(0), NODE = Uint8Array.of(1);

export type PathStep = { side: 'L' | 'R'; hash: string };
export type Anchor = {
  chain: 'rvn'; network: 'main' | 'test' | 'regtest' | 'fake'; txid: string;
  block?: number; time?: string; by: 'company' | 'party';
};
export type ProofFile = {
  kind: typeof PROOF_KIND; v: typeof PROOF_VERSION;
  doc: unknown; salt: string; leaf: string; path: PathStep[]; root: string; anchors: Anchor[]; howto: string;
};

const bytes32 = (hex: string, what: string): Uint8Array => {
  if (typeof hex !== 'string' || !HEX32.test(hex)) throw new Error(`${what}: 32바이트 값이 아닙니다`);
  return hexToBytes(hex);
};

export function canonicalize(v: unknown): string {
  if (v === undefined) throw new Error('undefined 는 약속에 넣을 수 없습니다');
  if (v === null || typeof v !== 'object') {
    if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('유한하지 않은 숫자');
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return '[' + v.map(canonicalize).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).filter(k => o[k] !== undefined).sort()
    .map(k => JSON.stringify(k) + ':' + canonicalize(o[k])).join(',') + '}';
}

export const docDigest = (doc: unknown): string => bytesToHex(sha256(utf8ToBytes(canonicalize(doc))));
export const leafHash = (doc: unknown, salt: string): string =>
  bytesToHex(sha256(concatBytes(LEAF, bytes32(salt, '소금'), hexToBytes(docDigest(doc)))));
const nodeHash = (l: Uint8Array, r: Uint8Array): Uint8Array => sha256(concatBytes(NODE, l, r));

export function buildBatch(leaves: readonly string[]): { root: string; paths: PathStep[][] } {
  if (leaves.length === 0) throw new Error('빈 묶음은 새기지 않습니다');
  let level = leaves.map(l => bytes32(l, '지문'));
  const paths: PathStep[][] = leaves.map(() => []);
  const at = leaves.map((_, i) => i);
  while (level.length > 1) {
    for (let k = 0; k < at.length; k++) {
      const left = at[k] % 2 === 0, sib = left ? at[k] + 1 : at[k] - 1;
      if (sib < level.length) paths[k].push({ side: left ? 'R' : 'L', hash: bytesToHex(level[sib]) });
      at[k] = Math.floor(at[k] / 2);
    }
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? nodeHash(level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return { root: bytesToHex(level[0]), paths };
}

export function rootFromPath(leaf: string, path: readonly PathStep[]): string {
  let h = bytes32(leaf, '지문');
  for (const s of path) {
    if (s.side !== 'L' && s.side !== 'R') throw new Error('경로 방향이 틀렸습니다');
    const sib = bytes32(s.hash, '경로');
    h = s.side === 'L' ? nodeHash(sib, h) : nodeHash(h, sib);
  }
  return bytesToHex(h);
}

/** 거래 출력 스크립트: 6a 24 "PDJ1" root */
export const anchorScript = (root: string): string => '6a24' + PREFIX_HEX + bytesToHex(bytes32(root, '묶음 지문'));
export function rootFromScript(script: string | undefined): string | null {
  const m = /^6a2450444a31([0-9a-f]{64})$/.exec((script ?? '').toLowerCase());
  return m ? m[1] : null;
}

export type FileCheck = { ok: true; root: string } | { ok: false; reason: 'format' | 'leaf-mismatch' | 'root-mismatch' };
/** 파일 안의 값만 다시 계산한다. 이것만 맞으면 「증명됨」이 아니다 — 반드시 judgeAnchor 까지 본다. */
export function checkFile(p: unknown): FileCheck {
  const f = p as Partial<ProofFile> | null;
  if (!f || f.kind !== PROOF_KIND || f.v !== PROOF_VERSION || typeof f.salt !== 'string' || typeof f.leaf !== 'string'
    || !Array.isArray(f.path) || f.path.length > 64 || typeof f.root !== 'string') return { ok: false, reason: 'format' };
  try {
    const leaf = leafHash(f.doc, f.salt);
    if (leaf !== f.leaf) return { ok: false, reason: 'leaf-mismatch' };
    return rootFromPath(leaf, f.path) === f.root ? { ok: true, root: f.root } : { ok: false, reason: 'root-mismatch' };
  } catch { return { ok: false, reason: 'format' }; }
}

/** 노드에서 직접 읽은 거래 사실. 증명 파일에 적힌 값을 그대로 옮겨 오면 안 된다. null = 물어보지 못함. */
export type TxFact = { txid: string; scripts: readonly string[]; senders: readonly string[]; confirmations: number } | 'missing' | null;
/** ok 맞음 · pending 아직 블록 전 · missing 거래 없음 · other 다른 사람이 새김 · mismatch 적힌 지문이 다름 · unknown 못 물어봄 */
export type AnchorVerdict = 'ok' | 'pending' | 'missing' | 'other' | 'mismatch' | 'unknown';
export function judgeAnchor(root: string, txid: string, fact: TxFact, trusted: readonly string[]): AnchorVerdict {
  if (fact === 'missing') return 'missing';
  if (!fact || fact.txid !== txid || !Array.isArray(fact.scripts) || !Array.isArray(fact.senders)) return 'unknown';
  const roots = fact.scripts.map(rootFromScript).filter((r): r is string => r !== null);
  if (roots.length !== 1 || roots[0] !== root) return 'mismatch';
  if (fact.senders.length === 0 || !fact.senders.every(a => trusted.includes(a))) return 'other';
  return Number.isInteger(fact.confirmations) && fact.confirmations >= 1 ? 'ok' : 'pending';
}
