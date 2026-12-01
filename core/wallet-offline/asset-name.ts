export function validateAssetName(assetName: string): void {
  // rvnq root/sub는 뒤에 붙는 ! 공간을 남겨 30자, unique는 31자다.
  // 하나의 느슨한 정규식은 잘못된 구분자를 허용하고 유효한 unique 태그를 거부했다.
  if (typeof assetName !== 'string') throw new Error('자산명은 문자열이어야 합니다');
  const parts = assetName.split('#');
  if (parts.length > 2 || assetName.length > (parts.length === 2 ? 31 : 30)) throw new Error('자산명 길이 또는 # 구분자가 올바르지 않습니다');
  const segments = parts[0].split('/');
  const root = segments[0];
  if (!/^[A-Z0-9._]{3,}$/.test(root) || /^(RVN|RAVEN|RAVENCOIN)$/.test(root)) throw new Error('루트 자산명이 올바르지 않습니다');
  for (const segment of segments) {
    if (!/^[A-Z0-9._]+$/.test(segment) || /^[._]|[._]$|[._]{2}/.test(segment)) throw new Error('자산명 구간이 올바르지 않습니다');
  }
  if (parts.length === 2 && !/^[-A-Za-z0-9@$%&*()[\]{}_.?:]+$/.test(parts[1])) throw new Error('unique 태그가 올바르지 않습니다');
}
