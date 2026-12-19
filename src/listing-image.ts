/*
 * 장터 글의 그림 주소 → 그릴 주소. (listing-market.ts · market-music.ts 공용)
 * 🔴 남이 적은 https 주소를 저절로 열면 그 서버가 읽는 사람의 IP·시각을 안다(이야기 사진과 같은 규칙).
 *    IPFS(이 컴퓨터의 파일창고)와 nostr.build 만 저절로 그리고(auto), 나머지는 「그림 보기」를 눌러야 연다.
 */
export function imageInfo(raw: unknown): { src: string; auto: boolean } | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  const cid = s.match(/^ipfs:\/\/([A-Za-z0-9]{20,100}(?:\/[\w.-]+)*)$/)?.[1] || s.match(/^https?:\/\/[^\s"'<>]+\/ipfs\/([A-Za-z0-9]{20,100}(?:\/[\w.-]+)*)$/)?.[1];
  if (cid) return { src: `http://127.0.0.1:8080/ipfs/${cid}`, auto: true };
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || s.length > 500) return null;
    const h = u.hostname;
    return { src: u.href, auto: h === "nostr.build" || h.endsWith(".nostr.build") };
  } catch { return null; }
}
