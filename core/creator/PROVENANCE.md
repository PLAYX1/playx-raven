# core/creator — 지갑 저장소에서 복사

원본: `ravenvault` 저장소 `core/creator/*` (브랜치 `claude/rv-wallet-lock` = `claude/rv-wallet-mainnet-integrated` 위에 구매자 열람권(RV-LOCK v1)을 얹은 것; 그 아래 통합 브랜치 `claude/rv-wallet-mainnet-integrated` — 메인넷 발행·판매 준비 통합 2026-10-12, 그 아래로 `claude/rv-asset-name-rv`·`claude/rv-signed-lists-core` 의 규칙 포함).
아래 파일은 원본과 **바이트가 같아야** 한다. SHA-256 은 `vendor-sha256.json` 에 고정했고 `scripts/creator-publish.test.mjs` 가 확인한다
(원본 체크아웃이 있으면 원본과도 직접 비교하고, 없으면 그 시험만 SKIP 으로 명시한다).

- `core/creator/bytes.ts` · `limits.ts` · `asset-name.ts` · `manifest.ts` · `publish.ts` · `fee-schedule.ts` · `listing.ts` · `open-market.ts` · `ticket.ts` · `lock.ts` · `lock-payment.ts` · `clip.ts`
  (`fee-schedule.ts` = 장터 수수료 일정 — 지갑 브랜치 `claude/rv-signed-lists-core` 위 2026-10-11, docs/fee-schedule.md)
- 통합(2026-10-12) 새 파일: `core/creator/mainnet-switches.ts` · `operating-keys.ts` · `payment-allowlist.ts` · `purchase-plan.ts` + `purchase-plan-vectors.json` · `owner-id.ts` + `owner-id-vectors.json`, `core/signed-lists/market-catalog.ts`(서명된 상품 목록 클라이언트 — 아직 화면에 연결하지 않음).
  `publish.ts`·`open-market.ts` 는 스위치 값을 `mainnet-switches.ts` 에서 다시 내보내는 지갑 원본 그대로다 — **패치 없음**(이전 0.9.2 의 「스위치 두 줄 패치」는 사라졌다).
  `core/creator/mainnet-switch.json` 도 지갑 원본과 같은 파일이지만 enable 커밋이 바꾸는 파일이라 `vendor-sha256.json` 에 해시를 고정하지 않는다(지갑 `scripts/check-mainnet-switches.mjs --desktop` 가 확인).
- 열람권(RV-LOCK v1, 2026-10-13) 새 파일: `core/creator/lock.ts`(조각 암호화·열람 요청/허가·판매자 처리) · `core/creator/lock-payment.ts`(판매자 몫 검사기) · `core/creator/clip.ts`(미리듣기 클립 PCM→WAV).
  `manifest.ts`(선택 `lock` 칸·음악 미리듣기 끔)·`publish.ts`(`lock` 옵션)는 같은 원본의 갱신본이다 — **패치 없음**. 시험(`lock.test.ts` · `lock-vectors.json`)은 지갑 저장소에서 돈다.
  🔴 암호 조합은 독립 검수 전이다(lock.ts 머리 주석).
- `core/game-registry/platform-fee.ts` (수수료 분할 — 지갑 v4 와 같은 파일)
- `core/signed-lists/envelope.ts` · `creator-parts.ts` · `sources.ts` (서명된 허용·차단 목록 실행 중 갱신 — 지갑 브랜치 `claude/rv-signed-lists-core`. 지갑 쪽 `wallet.ts`·`boot.ts`(게임 등록부 연결)는 복사하지 않았다)

- 동기화(2026-10-14, 지갑 통합 브랜치 `claude/rv-real-integ` 커밋 `25329eb` — 리뷰 수리 fix1·fix2·fix3 이후): `publish.ts`·`market-catalog.ts` 갱신본 + 새 파일 `core/creator/asset-testnet.ts`(노드 망 확인 `confirmNodeChain` — `planIssue` 의 `chain` 은 이제 확인 결과만 받는다) · `core/creator/manifest-assemble.ts` · `core/brand/brand.ts` · `core/brand/legacy-asset.ts` — 패치 없음, `vendor-sha256.json` 갱신.
  옛 `RV.` 이름 새 발행은 core 가 막는다(`legacyIssueGuard`, 우회 칸 없음). 데스크탑 화면은 그와 별개로 `src/creator-pause.ts` 의 `CREATOR_PUBLISH_PAUSED` 로 올리기·등록 단추를 잠근다(대표 결정 2026-10-14).
  `core/creator/legacy-manifest-fixture.ts` 도 같은 원본에서 복사했다 — **시험 전용**(이미 있는 옛 상품을 시험 안에서 재현해 읽기·검증·구매·열람 경로를 시험). 앱 코드(`src/**`)는 이것과 `manifest-assemble.ts` 를 import 하지 않는다(`scripts/creator-publish.test.mjs` 가 확인).

- 2차 동기화(2026-10-14, 지갑 통합 브랜치 `claude/rv-real-integ` 커밋 `91aef5a`): `lock.ts` 갱신(열람 함수가 `LockHolder` = asset+lock 두 칸만 받음 · 확인 수 6 을 `FINAL_MIN_CONFIRMATIONS` 로) + 새 의존 파일 `core/receipts/params.ts`, `core/game-registry/platform-fee.ts` 주석 갱신 — 패치 없음, `vendor-sha256.json` 갱신.
  상품 문서(`RAVENVAULT-PRODUCT-V1`, 지갑 `core/creator/product-doc.ts` — §38 새 선택 칸 lock·lock.files[].cipher·format·downloadDays·media 객체 항목)는 **데스크탑이 읽지 않는다**(Rust·TS 어디에도 파서 없음) — 복사하지 않았다.
  데스크탑이 읽는 것은 제작자 매니페스트(`rv-creator-manifest` v2, 위 `manifest.ts`)뿐이고, 그 lock 칸은 지갑 원본과 같게 정확한 키만 받는다. `scripts/lock-ui.test.mjs` 가 둘 다 고정한다.

- 3차 동기화(2026-10-14, 지갑 통합 브랜치 `claude/rv-real-integ` 커밋 `6c923e2`): 기기 증서 `core/device/*`(cert · revoke · data-key · index) · CSV 대량 등록 `core/creator/bulk-products.ts` · 상점 주문 `core/shop-order/*`(직원 권한 확대) · 영수증 `core/receipts/*`(기간 합계 CSV · 복원 연습) 과 이들이 import 하는 파일 전부(`core/brand/*` · `core/store/*` · `core/signer/*` · `core/creator/{product-doc,media-ref,download-terms,fee-policy,fee-track-v2,product-lock-shape,product-preview,trade-primitives}.ts`)를 바이트 그대로 복사 — 패치 없음. 방식: 이전 동기화와 같다(지갑 체크아웃에서 복사 → `vendor-sha256.json` 갱신 → `scripts/creator-publish.test.mjs` 가 고정 수와 원본 일치 확인; 별도 동기화 스크립트는 없다).
  데스크탑 전용 어댑터 `core/crypto-backend.ts` · `core/playx-asset-proof/crypto.ts` 는 지갑 본문이 아니라 고정하지 않는다 — 후자에 `hexToBytes` · `utf8Bytes` 두 함수를 지갑 본문 그대로 더했다. `tsconfig.json` 의 lib 를 ES2022 로 올렸다(`Object.hasOwn` 타입).

- 4차 동기화(2026-10-14, 지갑 통합 브랜치 `claude/rv-real-integ` 커밋 `0334229`): 가게 문서 `core/store/{store-doc,limits,photo,store-key}.ts` 를 바이트 그대로 복사 — 패치 없음. 가게 문서는 시험과 「가게 문서 만들기」 화면(`src/store-doc-ui.ts`)에서만 import 한다(올리기·공개 길 없음).
  `store-key.ts` 가 쓰는 hardened 경로 파생(`HardenedKeyPath` · `derivePrivateKeyAtHardenedPath` 등) 때문에 `core/wallet-keys/derive.ts` 를 통합 원본과 같은 파일로 바꿨다(옛 파일에 함수 3개와 타입 하나를 더한 것뿐 — 기존 함수 불변; 데스크탑 전용 어댑터 `crypto-backend.ts`·`playx-asset-proof/crypto.ts` 는 건드리지 않았다). 앱의 가게 키 파생은 여전히 Rust(`storesign.rs`)이고, TS 쪽 `store-key.ts` 는 시험에서 Rust 와 바이트가 같은지 확인하는 데만 쓴다.
  시험 파일(`store.test.ts` · `store-vectors.json` · `fixtures.ts` · `store-key.test.ts`)은 복사하지 않았다 — 지갑 저장소에서 돈다.

- 오락실 동기화(2026-11-12, 지갑 저장소 브랜치 `claude/rv-buy-phone` 커밋 `380bc12`): 게임 상품 문서 `core/creator/arcade-product.ts`(rv-arcade-product v1 · 서명 확인 · 1% 나누기) · 목록 `core/creator/arcade-catalog.ts`(체인 `RVLT/*` 자산 ↔ 문서) 와 그 의존 `core/creator/asset-name-v3.ts` · `core/creator/asset-name-v2.ts` 를 바이트 그대로 복사 — 패치 없음, `vendor-sha256.json` 갱신.
  데스크탑 장터 「바로 해 보는 게임」(`src/arcade-market.ts`)이 이 둘만 믿는다. 폰 화면 쪽(`phone/ui/arcade/*`)은 복사하지 않고 같은 규칙을 `src/arcade-model.ts` 에 옮겼다(폰 전용 부품에 기대서).

- 한 판 넣기 통로(2026-11-13, 지갑 저장소 `claude/rv-buy-phone` 의 새 파일 — 같은 바이트): `core/creator/arcade-credit.ts`(게임 iframe ⇄ 지갑 postMessage v1 · 빈도 제한 · 미리 넣은 돈 없음). `vendor-sha256.json` 갱신.

- 게임 안에서 파는 것(2026-12-17, 지갑 저장소 `claude/rv-sell-all` 작업 폴더의 파일 — 같은 바이트): `core/creator/arcade-items.ts`(값표 `rv-items.json` · rv-app-item v1). 화면 쪽(`phone/ui/arcade/item-host.ts`)은 같은 규칙을 `src/arcade-items.ts` 에 옮겼다. `vendor-sha256.json` 갱신.

복사하지 않은 것: `core/creator/purchase.ts`(구매자 거래 — 지갑의 직접 결제 부품에 기댄다)와 시험 파일. 구매자 쪽 거래 시험은 지갑 저장소에서 돈다. 데스크탑은 `purchase.ts` 대신 공통 순수 부품(`purchase-plan.ts`·`payment-allowlist.ts`·`owner-id.ts`)을 쓰고, 러스트 거래 검사는 같은 공유 벡터로 시험한다.

`manifest.ts` 는 `core/wallet-offline/base58check.ts`(이미 같은 바이트로 복사돼 있음)와 `core/playx-asset-proof/crypto.ts` 의 `concatBytes` 를 쓴다.
규칙을 고칠 때는 지갑 저장소에서 고치고 시험한 뒤 다시 복사하고 `vendor-sha256.json` 을 갱신한다. 이 폴더에서 직접 고치지 않는다.

- 자고 있어도 팔기(2026-12-05, 지갑 저장소 `claude/auto-deliver-core`): `core/creator/auto-deliver.ts`(확인 수 1/6 · 이용료 1% 출력 검사 · 대기열 규칙 · 요약 — 순수, 새 암호 없음)와
  알려진 답 벡터 `auto-deliver-vectors.json`, 그리고 지갑 RV-LOCK 벡터 `lock-vectors.json`(데스크탑 복사본 lock.ts 가 같은 바이트를 만드는지 `scripts/auto-deliver.test.mjs` 가 본다)을 바이트 그대로 복사.
  `core/wallet-link/link.ts`·`transport.ts` 에 「팔렸어요」 요약(LinkSold · 'sold')이 같이 들어왔다(wallet-link/vendor-sha256.json). 🔴 암호 조합은 여전히 독립 검수 전.
- 코인 사고파는 글 막기(2026-12-11, 지갑 `master` PR #46 · 페이블 판정): `core/store/coin-trade.ts`(새 파일) · `core/creator/product-doc.ts`(제목 검사 한 줄)를 바이트 그대로 복사 — 패치 없음. 고정 수 88 → 89.
- 데스크탑 곡 팔기(2026-12-14, 지갑 `master` 커밋 `ca47ccf` — 폰 `musicSession.postSong` 이 쓰는 그대로): 새 파일 `core/creator/product-translations.ts`(x.songSource·withProductExt) · `core/creator/tool-name.ts` · `core/creator/upload-limits.ts`(곡 크기·머리 검사) · `core/media/song-extras.ts` · `core/ravi/draft-bundle.ts`(product-translations 의존), 갱신 `core/creator/lock.ts`(오류 문구 한 줄) · `core/product-ext/params.ts`(문구 한 줄) · `core/store/coin-trade.ts`(에어드롭·주소 수집 규칙) — 바이트 그대로, 패치 없음. 고정 수 89 → 94.
  🔶 수수료 일정 1% 브랜치(`claude/fee-1pct-1213`, master 미병합)의 `fee-policy.ts`·`fee-track-v2.ts`·`operating-keys.ts` 는 **가져오지 않았다** — 데스크탑 복사본은 지갑 master 와 같은 판 그대로다.
- 대표 서명 이용료 일정(2026-12-14, 지갑 PR #53 브랜치 `claude/fee-track-embed-1214` 머리 `b798eb0` — master 의 #51·#52 포함): 새 파일 `core/creator/fee-track-v2.signed.json`(대표 서명 도구가 낸 봉투 · keyId 637b441883754c03 · 공개 문서) · `core/creator/fee-track-embedded.ts`(실린 일정 · 운영 키로 확인) · `core/market/unique-lot.ts`(fee-track-v2 의존 · secondary-fungible) · `core/store/intermediary-notice.ts`(「통신판매 당사자 아님」 + 운영자 정보), 갱신 `core/creator/operating-keys.ts`(FEE_TRACK_KEYS) · `core/creator/fee-track-v2.ts`(secondary-fungible · EXCHANGE_KINDS) · `core/creator/fee-policy.ts`(9종 상한 1% · 부가세 문구) · `core/product-ext/split.ts`(feeKindOf(kind, x) 한 줄 — 폰 견적과 같은 종류 판정) — 바이트 그대로, 패치 없음. 고정 수 94 → 98.
  위 🔶(1% 브랜치 미반영)은 이 동기화로 풀렸다. 곡 팔기(`src/song-sell-core.ts` embeddedFee)는 실린 서명 일정을 쓴다 — 폰 `network/real/index.ts` feeTrack 바닥과 같은 일정이라 문서 feeSchedule 이 폰 구매 때 확인하는 일정과 같다.
  지갑 원본과 바이트가 다른 옛 고정 파일(manifest-assemble · device · receipts · shop-order 의 문구·LAN v2 변경)은 이번 일과 무관해 손대지 않았다(다음 전체 동기화 때).
- 노래·책·파일 팔기와 음악 장르(2026-12-17, 지갑 `claude/sell-all-kinds-1217` ba3f623): 새 파일 `core/creator/product-file.ts`(책·디지털 파일 검사·경로·받은 파일 확인) · `core/creator/music-genre.ts`(장르 13개 · `x.genre` · `["genre", id]`), 갱신 `core/market/song-sale-rules.ts`(선택 칸 genre — `core/media/vendor-sha256.json`). 바이트 그대로, 패치 없음. 고정 수 98 → 100.
  음악 주간 차트 `core/market/music-chart.ts` 와 그 의존 전부(`core/market/{listing-translations,used/*}` · `core/game-pay/*` · `core/game-registry/{registry,registry-data,allowlist}` · `core/chain-gateway/*` · `core/mesh/chat.ts` · `core/talk/rvn-link.ts`)는 `core/market/vendor-chart-sha256.json` 에 따로 고정한다(`scripts/market-music.test.mjs` 가 확인).
  데스크탑이 실제로 부르는 것은 차트 셈(music-chart)과 공개 장부 읽기 모양(direct-history 의 blockbookReader·insightReader)뿐이다 — 게임 등록부·게임 결제는 화면에 연결하지 않았다(차트가 타입으로만 기댄다).
- 사고 받기 2차(2026-12-17, 지갑 `1a3c98d`): 새 파일 `held-file.ts`(파일 전체를 먼저 받아 확인) · `exclusive.ts`(한 번에 한 곳), 갱신 `door-buyer.ts` · `door-orders.ts` · `product-file.ts` · `product-receive.ts` · `auto-deliver-nostr.ts` · `bulk-products.ts` — 바이트 그대로, 패치 없음. 고정 수 109 → 111.
  데스크탑은 주문 기록을 Rust 명령 한 건씩으로(`src/product-buy.ts` deskOrders), 잠긴 파일을 Rust 가 디스크에 둔다.
- 사고 받기 3차(2026-12-17, 지갑 `4bd1343`): 새 파일 `order-trace.ts`, 갱신 `door-buyer.ts` · `door-orders.ts` · `exclusive.ts` · `held-file.ts` · `product-file.ts` · `seller-status.ts` · `auto-deliver.ts` · `auto-deliver-nostr.ts` · `core/product-ext/params.ts` — 바이트 그대로, 패치 없음. 고정 수 112 → 113.
  🔴 `order-trace.ts` 의 바깥 장부 조회(`traceOrder`)는 데스크탑에 붙이지 않는다 — 자기 노드와 Rust 원장으로만 판정하고, 원장이 사라진 주문은 「확인 못 함」으로 둔다(모양 `SignedRef` · `TraceAsk` 만 쓴다).
- 장터 상품 사고 받기(2026-12-17, 지갑 `claude/sell-all-kinds-1217` 91fddd7 · 5569f03): 폰·웹과 같이 쓰는 한 벌 — `product-buy.ts`(구매 확인 값·보내기 전 문) · `product-receive.ts`(열람 요청·열쇠 확인·열기) · `door-buyer.ts`·`door-orders.ts`(순서·이중 결제 막기·주문 기록) · `file-check.ts` · `seller-status.ts` · `core/product-ext/share-link.ts` · `core/media/product-media.ts` · `core/market/{music-chart,product-chart,product-info}.ts` 를 바이트 그대로 복사 — 패치 없음.
  `core/talk/relay.ts` 는 **데스크탑 전용**이다(지갑 파일의 타입 두 개만 — 실제 통신은 Rust). 그래서 고정하지 않는다.
