/* 계정 확장공개키(xpub, m/84'/0'/0') → bc1q 주소. 열쇠 없이 주소만 만든다(받기 /0/i · 거스름 /1/i).
 * 데스크탑은 러스트 `btc_account_reveal` 이 12단어에서 이 xpub 하나만 꺼내 준다. */
import { HDKey } from '@scure/bip32';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import { p2wpkhAddress, type BtcNet } from './rules';

const VERSIONS = { main: { private: 0x0488ade4, public: 0x0488b21e }, test: { private: 0x04358394, public: 0x043587cf } } as const;

export type BtcAccount = { address(chain: 0 | 1, index: number): string };

export function accountFromXpub(xpub: string, net: BtcNet = 'main'): BtcAccount {
  const node = HDKey.fromExtendedKey(xpub, VERSIONS[net]);
  if (node.depth !== 3 || node.privateKey) throw Error('xpub');
  const cache = new Map<string, string>();
  const chains = [node.deriveChild(0), node.deriveChild(1)];
  return {
    address(chain, index) {
      const k = `${chain}/${index}`;
      let a = cache.get(k);
      if (!a) {
        const pk = chains[chain].deriveChild(index).publicKey;
        if (!pk) throw Error('derive');
        a = p2wpkhAddress(ripemd160(sha256(pk)), net);
        cache.set(k, a);
      }
      return a;
    },
  };
}
