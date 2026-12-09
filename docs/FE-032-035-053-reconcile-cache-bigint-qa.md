# FE-032, FE-035 & FE-053 — Báo cáo Đồng bộ Reconcile, Kiểm chứng Late-Response Cache & BIGINT ID (Cụm 5)

## 1. Phạm vi, Môi trường & Provenance

Đợt triển khai và kiểm định Cụm 5 đóng nối tiếp đầy đủ các hạng mục ngoài phạm vi và giới hạn đã ghi nhận minh bạch tại **PR #28** (`docs/FE-035-053-runtime-qa-handover.md`) và **PR #29** (`docs/FE-033-053-sp01-sp02-uncertain-recovery-qa.md`):

- Đồng bộ cơ chế giữ khóa đối soát trung tính (`no-candidate-observed` và `source-observed`) cho hai module `provider-services` và `provider-profile` theo đúng chuẩn `provider-availability`.
- Khóa hiển thị trực quan (`disabled`) cho các nút phụ của `ServiceDialog`, `WeeklyHoursDialog` và `SlotDialog` khi đang trong trạng thái chưa rõ kết quả (`uncertain`), đồng bộ 100% với guard chặn no-op ở tầng trang.
- Bổ sung rào chắn hủy yêu cầu muộn tại `AccountSecurity.tsx`, unit/integration test `bffRequest` + `privateCache`, và kiểm định runtime thực nghiệm cho kịch bản phản hồi `200 OK` giao muộn sau đổi phiên (`FE-053` `RT-05`) cùng chuỗi định danh `BIGINT > Number.MAX_SAFE_INTEGER` trên cả 4 vai trò (`FE-035` `RT-01`).

### Provenance & Môi trường thực nghiệm

| Thành phần | Giá trị xác minh |
| --- | --- |
| Run ID & Ngày thực hiện | `cum5-20261206-01` · 06/12/2026 (`Asia/Ho_Chi_Minh`) |
| Nhánh làm việc FE (`PawFlow-Web`) | `fix/fe-032-035-053-reconcile-cache-bigint-qa` |
| Base FE (`origin/dev`, đã gồm PR #27..#31) | `1c156e2229349f25b8e65ae8b1e7600b4cbe4464` |
| Diff SHA-256 của 13 tệp code/test/locale | `57a18194152e1a3107bbef90bff9222bfbfe781686e7f70ca0440934df4f340a` |
| Next.js Production Build | Next.js `16.3.8` (`next start`), `BUILD_ID = mNG-eONjUjJHHnL2u04BM` |
| BE (`PawFlow-API`, `origin/dev`, 0 sửa BE) | `79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`dist/main.js`) |
| CSDL & Trình duyệt QA cô lập | PostgreSQL `16.16` Docker tạm (`pawflow-cum5-20261206-01`, 17 BE migrations + BFF least-privilege role), Playwright Chromium headless |

## 2. Chi tiết Giải pháp Kỹ thuật trên 13 tệp mã nguồn & test

### Nhóm A — `provider-services` (`FE-032` / `FE-053`)

- **`src/features/provider-services/serviceLogic.ts`**:
  - Đổi nhánh kết quả của `ReconcileCreateResult` từ `"still-unknown"` sang `"no-candidate-observed"` (giữ nguyên tập `preSubmitIds` thông qua `keepServiceCreateNoCandidateObserved` kèm alias tương thích `keepServiceCreateStillUnknown`).
  - Đổi nhánh chưa phản ánh thay đổi của `ReconcileUpdateResult` từ `"not-saved"` sang `"source-observed"`.
  - Bổ sung helper `keepServiceUncertainOnSourceObserved(state, attemptIdentity, note)` giữ nguyên `dialogOpen`, `pendingUncertain`, `editor.uncertain` và `confirmStatus`, tắt cờ `reconciling`, xóa `saveError`/`statusError` cũ và ghi `reconcileNote` đồng bộ vào cả `pendingUncertain` lẫn `editor`.
  - Bổ sung helper thuần `cancelServiceStatusConfirmation(state)` chặn thao tác thoát bước xác nhận đổi trạng thái khi đang bận hoặc có trạng thái `uncertain`/`pendingUncertain`.
- **`src/features/provider-services/components/ProviderServicesPage.tsx`**:
  - Nối cả hai nhánh `source-observed` của cập nhật dịch vụ (`update`) và đổi trạng thái dịch vụ (`status`) vào `keepServiceUncertainOnSourceObserved`, tuyệt đối không xóa sớm `pendingUncertain` hay `editor.uncertain` khi transaction BE còn giữ lock DB.
  - Cập nhật caller nhánh tạo dịch vụ sang `keepServiceCreateNoCandidateObserved` và chặn `cancelStatusChange()` thành no-op khi `current.editor.uncertain !== null || current.pendingUncertain !== null`.
- **`src/features/provider-services/components/ServiceDialog.tsx`**:
  - Cập nhật nút phụ `"Quay lại"` trong vùng xác nhận đổi trạng thái từ `disabled={busy}` sang `disabled={busy || hasUncertain || locked}`, đồng thời giữ nút đóng dialog (`×` và `"Đóng"`) chỉ phụ thuộc `busy` để người dùng vẫn có thể đóng modal về banner chờ đối soát ngoài trang.
- **`src/features/provider-services/serviceLogic.test.ts`**:
  - Cập nhật bài kiểm thử `no-candidate-observed` và bổ sung đầy đủ unit tests cho chuỗi `unknown → source-observed → saved` (cả Update và Status Toggle, kể cả đóng/mở dialog và đối soát từ banner ngoài) cùng kiểm định chặn `cancelServiceStatusConfirmation` khi đang `uncertain`.

### Nhóm B — `provider-profile` (`FE-032` / `FE-053`)

- **`src/features/provider-profile/types.ts`** & **`src/features/provider-profile/profileLogic.ts`**:
  - Đổi kiểu `ProfileReconcileOutcome` từ `"saved" | "suspended" | "not-saved"` sang `"saved" | "suspended" | "source-observed"`, đồng bộ giá trị trả về trong `reconcileProfileUpdate`.
  - Bổ sung hai helper `keepProfileUncertainOnSourceObserved(state, attemptIdentity, note)` và `keepProfileUncertainOnLifecycleLock(state, attemptIdentity, error, note)` bảo toàn hoàn toàn `dialogOpen`, `pendingUncertain` và `editor.uncertain` qua cả trường hợp dữ liệu nguồn chưa đổi lẫn khi cơ sở tạm chuyển sang `SUSPENDED`.
- **`src/features/provider-profile/components/ProviderProfilePage.tsx`**:
  - Nối nhánh `"source-observed"` vào `keepProfileUncertainOnSourceObserved` và nhánh `"suspended"` vào `keepProfileUncertainOnLifecycleLock` (kèm mã lỗi `PROVIDER_SUSPENDED_READONLY`).
  - Bổ sung hiển thị `activePendingUncertain.reconcileNote` với `role="status"` ngay trong banner pending ngoài trang khi modal đóng, đồng bộ cấu trúc với `ProviderServicesPage.tsx` và `ProviderAvailabilityPage.tsx`.
- **`src/features/provider-profile/profileLogic.test.ts`**:
  - Bổ sung unit tests cho chuỗi `unknown → source-observed → saved` (bao gồm đóng modal, kiểm tra từ banner ngoài và mở lại) và kịch bản giữ khóa xuyên suốt chu kỳ `APPROVED → SUSPENDED → APPROVED`.

### Nhóm C — `WeeklyHoursDialog.tsx` & `SlotDialog.tsx` (`FE-032`)

- **`src/features/provider-availability/components/WeeklyHoursDialog.tsx`**:
  - Bổ sung điều kiện `disabled={busy || locked || editor.uncertain !== null}` cho nút phụ `"Hủy sửa"` và nút `"Giữ ca này"`, khớp 100% với guard no-op sẵn có ở `ProviderAvailabilityPage.tsx`.
- **`src/features/provider-availability/components/SlotDialog.tsx`**:
  - Bổ sung điều kiện `disabled={busy || locked || editor.uncertain !== null}` cho nút phụ `"Quay lại"` trong vùng xác nhận đóng/mở lại/hủy slot, khớp 100% với `handleCancelSlotStatusAction`.
- Ở cả hai dialog, nút `"Đóng"` vẫn chỉ phụ thuộc `busy` để không chặn luồng thu gọn về banner pending ngoài trang.

### Nhóm D — `locale/vi.json`, `AccountSecurity.tsx` & `foundation.test.ts` (`FE-053`)

- **`locale/vi.json`**:
  - Cập nhật 7 chuỗi thông điệp reconcile của `provider.services.dialog.*` (`reconcileNoCandidateObserved`, `reconcileNoCandidateObservedLifecycle`, `reconcileUpdateLifecycleObserved`, `reconcileUpdateSourceObserved`, `reconcileStatusSourceObserved`) và `provider.profile.dialog.*` (`reconcileSourceObserved`, `reconcileSuspendedLifecycleObserved`) sang văn phong quan sát trung tính giữ khóa, nêu rõ máy chủ đang phản hồi dữ liệu hiện tại chưa ghi nhận thay đổi và hệ thống giữ nguyên khóa đối soát để tránh gửi trùng.
- **`src/features/session/AccountSecurity.tsx`**:
  - Bổ sung guard `if (c.signal.aborted || request.current !== c) return;` ngay trước `setDevices(decodeDevices(result.body))` (và đồng bộ trong `catch`/`finally` với `!c.signal.aborted && request.current === c`) để chặn hoàn toàn việc gói phản hồi cũ ghi đè state hay tắt spinner sai nhịp.
- **`src/lib/api/foundation.test.ts`**:
  - Bổ sung bài test tích hợp `FE-053` kiểm định rào chắn `bffRequest` + `privateCache` khi deferred `fetch` trả gói `200 OK` của Phiên A về sau `logout()` và sau `acceptSession(userB)`: xác nhận ném `AbortError`, `decode` không chạy (`0` lần), `privateCache.write(ticketA, ...)` trả `false`, không rò rỉ dữ liệu Phiên A và bảo toàn nguyên vẹn dữ liệu Phiên B.

## 3. Kết quả 8 Cổng Kiểm Thử Bắt Buộc

| Cổng | Lệnh kiểm tra | Kết quả | Chi tiết xác minh |
| --- | --- | --- | --- |
| 1 | `node scripts/test-staff-admin.mjs` | **PASS** | `190/190` tests pass, `0` fail |
| 2 | `npm run test:account-session` | **PASS** | `105/105` tests pass, `0` fail (gồm test `FE-053` mới) |
| 3 | `node scripts/test-provider.mjs` | **PASS** | `119/119` tests pass, `0` fail (gồm tests Nhóm A & B mới) |
| 4 | `node scripts/test-booking.mjs` | **PASS** | `55/55` tests pass, `0` fail |
| 5 | `node scripts/test-search.mjs` | **PASS** | `69/69` tests pass, `0` fail |
| 6 | `npm run lint` | **PASS** | `0` lỗi, `0` cảnh báo ESLint |
| 7 | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` | **PASS** | `32/32` routes, `BUILD_ID = mNG-eONjUjJHHnL2u04BM` |
| 8 | `npx tsc --noEmit` + `git diff --check` | **PASS** | `tsc` exit `0`, `git diff --check` exit `0`, tổng `538/538` unit tests pass |

## 4. Kết quả QA Runtime Thực Nghiệm Cô Lập (`C5-01..C5-06`)

Toàn bộ 7 kịch bản runtime chạy bằng `run-cum5-qa.mjs` trên PostgreSQL `16.16` tạm cô lập, BE `PawFlow-API` (`0` lỗi 5xx BE trên toàn phiên), reverse-proxy QA, Next.js production build `mNG-eONjUjJHHnL2u04BM` và Playwright Chromium. Các ca DB-lock (`C5-01`, `C5-02`, `C5-03`) khóa dòng thật bằng kết nối PostgreSQL riêng (`T_blocker`, `blockerPid = 80`) và xác minh trực tiếp qua `pg_stat_activity` (`wait_event_type = "Lock"`, `wait_event = "transactionid"`).

| Mã ca | Kịch bản & Màn hình | Cơ chế kiểm chứng thực | Quan sát & Chỉ số xác minh | Kết quả |
| --- | --- | --- | --- | --- |
| `C5-01` | Service Update DB Lock (`/dashboard/services`) | `SELECT id FROM services WHERE id = 1 FOR UPDATE` chặn `pid=78` | Check #1 (`13:48:46.279Z` < rollback `13:48:46.382Z`) trả `source-observed`, giữ khóa input/submit và hiện `reconcileNote`; Check #2 `saved` (`295000.00`); `PATCH` count = `1` | **PASS** |
| `C5-02` | Service Status Toggle + `disabled` 3 nút phụ (`/dashboard/services`, `/dashboard/availability`) | Row lock thật trên `services` (`pid=78`), `providers` (`pid=84`), `availability_slots` (`pid=84`) | `DELETE /services/mine/1` count = `1`; Check #1 giữ khóa `source-observed`, Check #2 `saved`; xác nhận DOM `disabled = true` trên `ServiceDialog` `"Quay lại"` (trước & sau Check #1), `WeeklyHoursDialog` `"Hủy sửa"` và `SlotDialog` `"Quay lại"` | **PASS** |
| `C5-03` | Profile Update DB Lock + Banner ngoài (`/dashboard/profile`) | `SELECT id FROM providers WHERE id = 1 FOR UPDATE` chặn `pid=84` | Đóng modal, Check #1 từ banner ngoài (`13:49:24.438Z` < rollback `13:49:24.535Z`) giữ modal đóng (`dialogOpen = 0`), giữ khóa `source-observed`, hiện `reconcileNote` (`role="status"`); Check #2 `saved` (`PawCare Cum5 Updated`); `PATCH` count = `1` | **PASS** |
| `C5-04` | Profile Update chu kỳ `APPROVED → SUSPENDED → APPROVED` (`/dashboard/profile`) | Proxy QA giữ `PATCH /providers/me`, Admin suspend rồi reactivate qua BE API thật | Check #1 khi `SUSPENDED` giữ nguyên `pendingUncertain` + hiện `PROVIDER_SUSPENDED_READONLY` & `reconcileNote`; sau reactivate vẫn khóa submit (`saveStillDisabledAfterReactivate = true`); nhả `PATCH` (`200 OK`) → Check #2 `saved` (`PawCare Cum5 Cycle OK`); `PATCH` count = `1` | **PASS** |
| `C5-05a` | Late-Response & `privateCache` Isolation — Cùng 1 tab (`FE-053` `RT-05`) | Proxy giữ `200 OK` thật của User A `4201ms` (`13:49:36.191Z` → `13:49:40.393Z`), User B qua `0ms` | Giữ nguyên 1 JS realm (`sameJsRealmPreserved = true`); User B render xong tại `13:49:36.979Z` trước khi xả gói User A; `0` chuỗi/ID User A trên DOM và `privateCache` kể cả sau SPA revisit `/account → /bookings` | **PASS** |
| `C5-05b` | Late-Response & `privateCache` Isolation — Đa tab `BroadcastChannel` (`FE-053` `RT-05`) | Tab 1 treo `GET` User A bị giữ `4202ms` (`13:49:43.787Z` → `13:49:47.990Z`), Tab 2 đổi sang User B | Giữ nguyên JS realm Tab 1 (`tab1SameJsRealmPreserved = true`); Tab 2 render User B tại `13:49:44.581Z` trước khi xả gói User A; `0` rò rỉ trên cả Tab 1 và Tab 2 kể cả sau revisit | **PASS** |
| `C5-06` | `BIGINT > Number.MAX_SAFE_INTEGER` E2E (`FE-035` `RT-01`) | `setval` 6 sequence trên Postgres tạm lên 8 ID lẻ `9007199254740993..9007199254741043` | Khớp chuỗi 100% qua DB, URL, payload mạng và DOM trên cả 4 vai trò: Customer tạo Pet (`/account/pets`) → `/discover` → `/providers/9007199254741003` → Receipt & `/bookings/9007199254741043` → Owner confirm (`/dashboard/bookings`) → Staff (`/staff/bookings`) → Admin (`/admin/providers`, `/admin/activity-logs`, `/admin/users`, `/admin`) | **PASS** |

### Ghi chú đối chiếu kỹ thuật bổ sung

- **Nút `"Giữ ca này"` trong `WeeklyHoursDialog.tsx`**: Sử dụng cùng biểu thức `disabled={busy || locked || editor.uncertain !== null}` với nút `"Hủy sửa"` và đã được xác minh đồng bộ ở mức mã nguồn lẫn bản build `.next` (`BUILD_ID = mNG-eONjUjJHHnL2u04BM`).
- **8 định danh số lẻ vượt `Number.MAX_SAFE_INTEGER` trong `C5-06`**: `users` (`9007199254740993`, `9007199254740995`, `9007199254740997`), `providers` (`9007199254741003`), `services` (`9007199254741013`), `pets` (`9007199254741023`), `availability_slots` (`9007199254741033`) và `bookings` (`9007199254741043`) — tất cả đều sẽ bị làm tròn sai thành số chẵn nếu đi qua `Number()`, nhưng được bảo toàn nguyên vẹn từng chữ số xuyên suốt toàn bộ luồng.

## 5. Tham chiếu Bundle ngoài Git & Các phụ thuộc bên ngoài còn chờ

- **Thư mục bằng chứng ngoài Git**: `/Users/tom/Desktop/PawFlow-Workspace/QA-runtime-cum5-20261206-01/` (không commit vào repo, đã quét rò rỉ bí mật với `secretFindingsCount = 0`):
  - Metadata đóng gói: `provenance.json`, `manifest.json`, `final-secret-scan.json`, `postcheck-audit.json`
  - Kịch bản kiểm định giữ nguyên vẹn: `run-cum5-qa.mjs` (`sha256 = 57092839cf94fba9a5eaf425d7fda24fce4cea097b37790248de7f4d3a3c1f0d`)
  - Log 8 cổng: `gates/01-test-staff-admin.log` .. `gates/08-tsc-git.log` và `gates/BUILD_ID.txt`
  - Dữ liệu & log runtime: `runtime/{qa-results.json,proxy-events.json,qa-runner.log,be.log,fe.log}` và `secret-scan.json`
  - Ảnh chụp màn hình (19 tệp PNG): `screenshots/c5-01-*` .. `screenshots/c5-06-*`
- **Các phụ thuộc nghiệp vụ / hạng mục ngoài phạm vi còn chờ nhánh riêng theo kế hoạch**:
  - **Quy tắc biên giờ & lý do bắt buộc của Staff/Owner (`BE P2-10` / `FE-033`)**: tiếp tục chờ chốt đồng bộ contract giữa nghiệp vụ và Backend trên nhánh riêng.
  - **Tích hợp live Customer Inbox, Review & Complaint (`FE-034`)**: thuộc phạm vi đợt triển khai tiếp theo sau khi BE mở rộng endpoint tương ứng.
