/**
 * IPFS 게이트웨이 한 곳(12-02). 여태 17곳이 `https://ipfs.io/ipfs/…` 를 직접 적었고, ipfs.io 는 자주 429(요청 제한)를 낸다.
 *
 * - 남에게 보이는 주소(쪽지 본문·자산 metadata·프로필 사진)는 **바꾸지 않는다** — 다른 지갑·Nostr 앱이 읽는 표준 주소라서
 *   `ipfsPublicUrl` 은 계속 ipfs.io 를 준다(src-tauri/src/ipfs.rs `public_url` 과 같다).
 * - 우리 화면에서 그 그림이 안 뜨면(429·시간 초과) `installIpfsFallback` 이 **다음 게이트웨이로 차례대로** 바꿔 다시 그린다.
 *   순서: 이 컴퓨터 파일창고 → 우리 게이트웨이(rvn.ex.erci.se) → dweb.link → ipfs.io. 다 실패하면 그대로 둔다.
 *   (cloudflare-ipfs.com 은 2024년에 문을 닫아 넣지 않는다.)
 */
export const IPFS_GATEWAYS = ["http://127.0.0.1:8080", "https://rvn.ex.erci.se", "https://dweb.link", "https://ipfs.io"] as const;
export const IPFS_PUBLIC = "https://ipfs.io";

const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,100})$/;
export function ipfsCidOk(cid: string): boolean { return CID.test(cid); }

/** 남에게 보내는·저장하는 주소(표준). CID 가 이상하면 "". */
export function ipfsPublicUrl(cid: string): string { return ipfsCidOk(cid) ? `${IPFS_PUBLIC}/ipfs/${cid}` : ""; }

/** 우리 화면이 그릴 때 시도할 주소들(앞에서부터). */
export function ipfsUrls(cid: string): string[] {
  return ipfsCidOk(cid) ? IPFS_GATEWAYS.map(g => `${g}/ipfs/${cid}`) : [];
}

/** 게이트웨이 주소면 (CID, 나머지 경로)를, 아니면 null. 알려진 게이트웨이만 본다. */
export function ipfsParse(url: string): { cid: string; rest: string; at: number } | null {
  for (let i = 0; i < IPFS_GATEWAYS.length; i++) {
    const head = `${IPFS_GATEWAYS[i]}/ipfs/`;
    if (!url.startsWith(head)) continue;
    const tail = url.slice(head.length);
    const m = /^([A-Za-z0-9]+)(.*)$/.exec(tail);
    if (m && ipfsCidOk(m[1])) return { cid: m[1], rest: m[2], at: i };
  }
  return null;
}

/** 이 주소가 실패했을 때 다음으로 시도할 주소. 이미 해 본 게이트웨이(tried, 쉼표)는 건너뛴다. 없으면 null. */
export function ipfsNext(url: string, tried: string[]): string | null {
  const p = ipfsParse(url);
  if (!p) return null;
  for (const g of IPFS_GATEWAYS) {
    if (g === IPFS_GATEWAYS[p.at] || tried.includes(g)) continue;
    return `${g}/ipfs/${p.cid}${p.rest}`;
  }
  return null;
}

/** 문서 전체의 <img> 실패를 한 번에 잡는다(캡처 단계 — error 는 거품이 안 올라온다). 두 번 불러도 한 번만 건다. */
export function installIpfsFallback(doc: Pick<Document, "addEventListener"> = document): void {
  const marked = doc as unknown as { __ipfsFallback?: boolean };
  if (marked.__ipfsFallback) return;
  marked.__ipfsFallback = true;
  doc.addEventListener("error", (ev: Event) => {
    const img = ev.target as HTMLImageElement | null;
    if (!img || img.tagName !== "IMG" || !img.src) return;
    const p = ipfsParse(img.src);
    if (!p) return;
    const tried = (img.dataset.ipfsTried || "").split(",").filter(Boolean);
    tried.push(IPFS_GATEWAYS[p.at]);
    const next = ipfsNext(img.src, tried);
    if (!next) return;
    img.dataset.ipfsTried = tried.join(",");
    img.src = next;
  }, true);
}
