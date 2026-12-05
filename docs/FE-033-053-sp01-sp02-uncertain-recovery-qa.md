# FE-033 & FE-053 — Báo cáo Sửa & QA Runtime DB-Lock (SP01, SP02, Banner SUSPENDED)

- **Ngày thực hiện:** 04/12/2026 (`Asia/Ho_Chi_Minh`)
- **Run ID:** `sp01-sp02-20261204-01`
- **Nhánh làm việc FE (`PawFlow-Web`):** `fix/fe-053-uncertain-recovery-and-suspended-banner`
- **Baseline & nhận diện bản build đã kiểm định (INSPECT ĐẠT 100%):**
  - **FE base (`origin/dev`):** `e4825b3e8e0336b06001f48c4970db1aeb99c7e2`
  - **FE working-tree diff `sha256` (13 tệp code/test/locale):** `e9455950fa14177ebe0e6b60fba4fb3652be29e353f88ecae9c1222dc6b65a8c`
  - **Next.js `webBuildId`:** `OkWj_tWAlqkLza3044QJR`
  - **BE (`PawFlow-API`, `origin/dev`):** `79696cf8db2a4622c7586e942eb3d3e3ce67d182`
  - **BE `dist/main.js` `sha256`:** `6df4b87d37a133413461738c72e8580b0b3074a80838993cdc48767ff0da820c`
- **Môi trường QA thực tế:** `next start` (`NODE_ENV=production`) + NestJS `dist/main.js` + PostgreSQL 15 Docker cô lập (`pawflow_qa_sp01_sp02_20261204`, 17 BE migrations + BFF schema với role tối thiểu `qa_bff_runtime`, `TZ=Asia/Ho_Chi_Minh`) + proxy TLS loopback trong suốt (`0ms` artificial delay) + 1 Chromium headless.

---

## 1. Tóm tắt thay đổi trên FE (13 tệp code/test/locale trong whitelist)

### 1.1. SP01 — Staff & Provider Booking uncertain reconcile (`source-observed`)
- Đổi kết quả đối soát khi `GET /bookings/provider/:id` trả lại đúng `ACTION_SOURCE_STATUS[action]` (`PENDING_CONFIRMATION` cho Confirm/Reject; `CONFIRMED` cho Complete/No-show) từ `"not-applied"` sang `"source-observed"` tại `src/features/provider-bookings/{types.ts,bookingLogic.ts}` và `src/features/staff-bookings/types.ts`.
- Trong `src/features/staff-bookings/staffBookingLogic.ts` và `src/features/provider-bookings/{bookingLogic.ts,useProviderBookings.ts}`: khi nhận `"source-observed"` (có thể do MVCC trước khi transaction trước kịp commit muộn), **không gỡ khóa form** — giữ nguyên `pendingUncertain` / `pendingUnknownState`, giữ `phase: "unknown"`, khóa submit/hủy hành động/ô nhập lý do, chỉ kết thúc trạng thái `reconciling` để người dùng bấm **"Kiểm tra lại với máy chủ"** sau giây lát kèm thông báo quan sát trung tính `sourceObserved` từ `locale/vi.json`.
- Giữ nguyên cơ chế mở khóa & đồng bộ UI khi quan sát thấy trạng thái đích (`"applied"`), trạng thái khác (`"changed-elsewhere"`), `404` và dọn sạch 100% khi đổi identity/logout. Bổ sung unit test cho chuỗi `"source-observed"` → `"applied"` tại `bookingLogic.test.ts` và `staffBookingLogic.test.ts`.

### 1.2. SP02 — Provider Availability slot create uncertain reconcile (`no-candidate-observed`)
- Thêm `ReconcileSlotCreateResult` tại `src/features/provider-availability/types.ts` (giữ nguyên `ReconcileCreateResult` cho `workingHour`), cập nhật `reconcileSlotCreate` trả `"no-candidate-observed"` và bổ sung helper `keepSlotCreateNoCandidateObserved` tại `src/features/provider-availability/availabilityLogic.ts`.
- Tại `src/features/provider-availability/components/ProviderAvailabilityPage.tsx`: ở nhánh `"no-candidate-observed"`, giữ nguyên `pendingUncertain`, `editor.uncertain`, `preSubmitIds`, `expected` và trạng thái khóa của toàn bộ 5 ô nhập + nút `"Tạo khung giờ"` trong `SlotDialog`; chỉ tắt cờ `reconciling` và cập nhật `reconcileNote` trung tính `reconcileNoCandidateObserved` từ `locale/vi.json` (hiển thị cả trên banner khi dialog đóng). Lần đối soát tiếp theo thấy slot mới ngoài `preSubmitIds` sẽ trả `"created"`, đóng dialog và đồng bộ danh sách. Bổ sung unit test tại `availabilityLogic.test.ts`.

### 1.3. Copy Banner Owner khi cơ sở `SUSPENDED`
- Tại `locale/vi.json`:
  - `provider.workspace.lifecycle.statuses.SUSPENDED`: đổi `badge` từ `"Tạm khóa · Chỉ đọc"` thành `"Đang tạm khóa"`, giữ nguyên `title` (`"{facilityName} · Cơ sở đang bị tạm khóa"`), cập nhật `description` phản ánh chính xác quyền xem dữ liệu và xử lý đóng các lịch hẹn hiện có (từ chối đơn chờ, hoàn tất hoặc đánh dấu không đến) thay cho cụm `"chế độ chỉ đọc"`.
  - `staff.workspace.errors.PROVIDER_SUSPENDED_READONLY`: chỉnh thành `"Cơ sở đang bị tạm khóa nên thao tác chỉnh sửa này không khả dụng."`
- Bổ sung kiểm chứng copy và quyền wind-down tại `src/features/provider-workspace/lifecycle.test.ts`.

---

## 2. Kết quả 8 cổng kiểm chứng trên `PawFlow-Web`

| Cổng | Lệnh kiểm chứng | Kết quả | Chi tiết |
| --- | --- | --- | --- |
| 1 | `node scripts/test-staff-admin.mjs` | **PASS** | `190/190` tests pass, `0` fail |
| 2 | `npm run test:account-session` | **PASS** | `103/103` tests pass, `0` fail |
| 3 | `node scripts/test-provider.mjs` | **PASS** | `112/112` tests pass, `0` fail |
| 4 | `node scripts/test-booking.mjs` | **PASS** | `55/55` tests pass, `0` fail |
| 5 | `node scripts/test-search.mjs` | **PASS** | `68/68` tests pass, `0` fail |
| 6 | `npm run lint` | **PASS** | `0` errors, `0` warnings |
| 7 | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` | **PASS** | `32/32` routes, `BUILD_ID = OkWj_tWAlqkLza3044QJR` |
| 8 | `npx tsc --noEmit` & `git diff --check` | **PASS** | `0` lỗi kiểu, `0` lỗi whitespace, tổng `528/528` unit tests pass |

---

## 3. Kết quả 4 ca Runtime DB-Lock thật (PostgreSQL MVCC, `0ms` proxy delay)

Mọi ca đều sử dụng kết nối PostgreSQL riêng (`T_blocker`, `pid=88`) khóa dòng thật và xác minh trực tiếp qua `pg_stat_activity` (`wait_event_type = "Lock"`, `wait_event = "transactionid"`), **không** dùng delay giả lập ở proxy.

| Mã ca | Màn hình & thao tác | Khóa dòng thật trên `T_blocker` | Quan sát Check #1 (khi còn lock) | Sau `ROLLBACK` & Check #2 | Kết quả |
| --- | --- | --- | --- | --- | --- |
| `SP01-STAFF` | `/staff/bookings` · Confirm đơn `#1` | `SELECT id FROM providers WHERE id = 1 FOR UPDATE` (chặn `FOR SHARE` của `pid=87`) | `GET /bookings/provider/1` → `200` (`PENDING_CONFIRMATION`); hiện thông báo `source-observed`, giữ khóa nút gửi/quay lại (`count = 0`) | `POST .../confirm` hoàn tất `201` sau `8862.5ms`; Check #2 đồng bộ `CONFIRMED`, xóa `pendingUncertain`, `postCount = 1`, khớp DB + `booking_status_logs` | **PASS** |
| `SP01-OWNER` | `/dashboard/bookings` · Reject đơn `#2` kèm lý do | `SELECT id FROM bookings WHERE id = 2 FOR UPDATE` (chặn `FOR UPDATE` của `pid=90`) | `GET /bookings/provider/2` → `200` (`PENDING_CONFIRMATION`); hiện `source-observed`, textarea vẫn `disabled` giữ nguyên lý do | `POST .../reject` hoàn tất `201` sau `8766.4ms`; Check #2 đồng bộ `REJECTED` + nhật ký lý do, xóa `pendingUnknownState`, `postCount = 1`, khớp DB | **PASS** |
| `SP02-AVAIL` | `/dashboard/availability` · Tạo slot `2026-12-06 14:00–15:00` | `SELECT id FROM services WHERE id = 1 FOR UPDATE` (chặn `FOR SHARE` của `pid=93`) | `GET /availability/mine` → `200` (`21.0ms`, trước khi POST commit); hiện `reconcileNote` trung tính, 5 input + nút `"Tạo khung giờ"` vẫn `disabled`, giữ `preSubmitIds` | `POST /availability` hoàn tất `201` sau `8692.1ms`; Check #2 (`11.0ms`) trả `"created"`, đóng dialog, `postCount = 1`, DB có đúng `1` dòng `availability_slots` (`id=3`) | **PASS** |
| `BANNER-SUSPENDED` | `/dashboard/bookings` & `/dashboard/profile` · Cơ sở `#2` `SUSPENDED` | Không áp dụng (trạng thái `SUSPENDED` thật qua Admin API) | Badge `"Đang tạm khóa"`, mô tả nêu rõ quyền wind-down, `0` cụm `"chỉ đọc"` trong banner; đơn `#3` khóa Confirm, mở Reject | Khớp trên cả `/dashboard/bookings` và `/dashboard/profile` | **PASS** |

### Cách tra cứu bằng chứng ngoài repo
Bundle bằng chứng được lưu ngoài Git tại thư mục `QA-runtime-sp01-sp02-20261204-01/` (không commit vào repo, đã quét rò rỉ bí mật `secretFindingsCount = 0`):
- **Metadata đóng gói:** `provenance.json`, `manifest.json`, `final-secret-scan.json`, `postcheck-audit.json`
- **Log 8 cổng:** `gates/gate1-*.log` .. `gates/gate8-*.log`
- **Log & tổng hợp runtime:** `runtime/{qa-results.json,qa-run.log,be.log,fe.log}` và kịch bản `run-qa.mjs`
- **Ảnh chụp màn hình (12 ảnh):** `screenshots/{sp01-staff-01..03,sp01-owner-01..03,sp02-avail-01..03,banner-suspended-01..03}.png`

---

## 4. Giới hạn & Hạng mục còn mở

1. **Vòng đời khóa `pendingUncertain`:** Khóa chống thao tác trùng (`SP01`, `SP02`) sống trong bộ nhớ của phiên/controller hiện hành (bền qua đóng/mở dialog và lỗi revalidate cùng danh tính, dọn sạch khi đổi identity/logout), chưa bền qua full browser reload hoặc mở tab mới — nhất quán với thiết kế hiện tại của toàn bộ workspace.
2. **Ngoài phạm vi lượt sửa này:** Luồng hủy đơn phía Customer (`liveCancel.ts`) và tạo khung giờ làm việc tuần (`workingHour`) không nằm trong whitelist của lượt sửa này nên được giữ nguyên.
3. **Nghiệp vụ chờ chốt contract (BE `P2-10` / `FE-033`):** Quy tắc biên giờ, lý do bắt buộc cho Reject/No-show và xác nhận hoàn tất thực tế của Staff & Owner vẫn đang chờ chốt thống nhất giữa nghiệp vụ và Backend contract trước khi đóng hoàn toàn `FE-033` / `FE-053`.


---

# Phần 2 — Mở rộng Hướng B (05/12/2026): Customer Booking Cancel & Provider Availability Mutations

- **Ngày thực hiện:** 05/12/2026 (`Asia/Ho_Chi_Minh`)
- **Run ID:** `huong-b-20261205-01`
- **Nhánh làm việc FE (`PawFlow-Web`):** `fix/fe-053-uncertain-recovery-and-suspended-banner` (commit nối tiếp thứ 2 trên PR #29)
- **Baseline & nhận diện bản build đã kiểm định (INSPECT ĐẠT 100%):**
  - **FE parent commit trên nhánh PR #29:** `d97a1fabf99545bea60919c8dba3e01d69452e6a`
  - **FE `origin/dev` base:** `e4825b3e8e0336b06001f48c4970db1aeb99c7e2`
  - **FE diff `sha256` (8 tệp code/test/locale so với `d97a1fab`):** `3949211ea9316612cd343067d9d1b00444b121796acc0579b1a62a59f9e195a5`
  - **Next.js `webBuildId`:** `HsRlM7R_AnZ41PvD16nBI`
  - **BE (`PawFlow-API`, `origin/dev`):** `79696cf8db2a4622c7586e942eb3d3e3ce67d182`
- **Môi trường QA thực tế:** `next start` (`NODE_ENV=production`) + NestJS `dist/main.js` + PostgreSQL 15 Docker cô lập (`pawflow_qa_huong_b_20261205`, 17 BE migrations + BFF schema với role tối thiểu `qa_bff_runtime`, `TZ=Asia/Ho_Chi_Minh`) + proxy TLS loopback trong suốt (`0ms` artificial delay) + 1 Chromium headless.

---

## 2.1. Tóm tắt thay đổi trên FE (8 tệp whitelist — 0 giao nhau PR #28 & PR #30)

### Customer Booking Cancel (`FE-032` / `FE-053`)
- **`src/features/customer-booking/liveCancel.ts`**:
  - Trong `settleCancelReconcile`: giữ nguyên kết quả `"cancelled"` (giải phóng khóa và đồng bộ) khi `detail.status === "CANCELLED"`, giữ nguyên `"no-longer-cancellable"` (về `idle`) cho các trạng thái kết thúc `"REJECTED"`, `"COMPLETED"`, `"NO_SHOW"`.
  - Khi `detail.status` vẫn là `"PENDING_CONFIRMATION"` hoặc `"CONFIRMED"` (kể cả khi đồng hồ client lúc bấm kiểm tra đã chạm/quá `slotStartMs`, vì BE chụp `captureSchedulingClock` trước khi chờ lock DB nên POST trước giờ hẹn vẫn có thể commit `CANCELLED` muộn): đổi kết quả từ `"still-cancellable"` sang `"source-observed"`, **giữ nguyên** `phase: "unknown"`, `bookingId`, `identity`, `reason`, `error`, `failedAt`, tắt cờ `reconciling` và ghi `reconcileNote` trung tính (từ `locale/vi.json`), không reset về `phase: "confirming"`.
- **`src/features/customer-booking/components/LiveBookingsPage.tsx`**:
  - Khi nhận `"source-observed"`, giữ nguyên khóa `phase: "unknown"` bền qua đóng/mở dialog hủy đơn; hiển thị `reconcileNote` trung tính cả bên trong dialog hủy (khi mở) lẫn trên banner `pendingUnknownCancel` ngoài trang chi tiết (khi đóng dialog), đồng thời giữ banner trong lúc đang `reconciling`.
  - Ở nhánh `"terminal-error"` (401/403/404), đảm bảo gọi `setCancelDialogOpen(false)` và xóa `dialogNotice` sạch sẽ cho mọi mã lỗi kết thúc.
- **`src/features/customer-booking/liveCancel.test.ts`** & **`locale/vi.json`** (`booking.live.cancelReconcileSourceObserved`): cập nhật chuỗi tiếng Việt trung tính và bổ sung unit test đầy đủ cho chuỗi `unknown` → `source-observed` (bao gồm `CONFIRMED` chạm/quá `slotStartMs`, đóng/mở dialog giữ khóa) → `cancelled` ở Check #2, cùng các biên `REJECTED`/`COMPLETED`/`NO_SHOW`/503/404/401/403.

### Provider Availability — Working Hours & Slot Update/Cancel (`FE-052` / `FE-053`)
- **`src/features/provider-availability/types.ts`** & **`src/features/provider-availability/availabilityLogic.ts`**:
  - `reconcileWorkingHourCreate`: đổi nhánh chưa thấy ca mới từ `"not-created"` sang `"no-candidate-observed"`; bổ sung helper `keepWorkingHoursUncertainOnObserved` giữ nguyên `pendingUncertain`, `dialog.uncertain`, `preSubmitIds` và `expected`, không mở khóa fieldset hay các nút thao tác trong `WeeklyHoursDialog`.
  - `reconcileWorkingHourUpdate`, `reconcileWorkingHourDeactivate`, `reconcileSlotUpdate`, `reconcileSlotCancel`: đổi nhánh chưa thấy thay đổi từ `"not-saved"` sang `"source-observed"`; dùng `keepWorkingHoursUncertainOnObserved` và bổ sung `keepSlotUncertainOnSourceObserved` để giữ nguyên `pendingUncertain` và `dialog.uncertain` / `editor.uncertain` (chỉ tắt `reconciling`, cập nhật `reconcileNote` trung tính), giữ khóa hoàn toàn qua đóng/mở modal cho đến khi thấy trạng thái đích, trạng thái khác hoặc 404/`session-ended`. Giữ nguyên hành vi an toàn của nhánh `"forbidden-lifecycle"` (`SUSPENDED`/`REJECTED`).
- **`src/features/provider-availability/components/ProviderAvailabilityPage.tsx`**:
  - Nối toàn bộ các nhánh `no-candidate-observed` / `source-observed` vào hai helper giữ khóa; bổ sung render `activePendingWorkingUncertain.reconcileNote` trên banner giờ làm việc ngoài trang khi `WeeklyHoursDialog` đóng (đồng bộ với banner của Slot); đóng `WeeklyHoursDialog` khi `reconcileWorkingHourCreate` nhận `"created"`; chặn no-op ở các handler `handleCancelEditWorkingHour`, `onCancelDeactivate`, `handleCancelSlotStatusAction` khi đang `uncertain`.
- **`src/features/provider-availability/availabilityLogic.test.ts`** & **`locale/vi.json`** (`provider.availability.weekly.*`, `provider.availability.slot.*`): cập nhật chuỗi tiếng Việt trung tính và bổ sung unit test đầy đủ cho workingHour create/update/reactivate/deactivate và slot update/status/cancel.

---

## 2.2. Kết quả 8 cổng kiểm chứng trên `PawFlow-Web` (Hướng B)

| Cổng | Lệnh kiểm chứng | Kết quả | Chi tiết |
| --- | --- | --- | --- |
| 1 | `node scripts/test-staff-admin.mjs` | **PASS** | `190/190` tests pass, `0` fail |
| 2 | `npm run test:account-session` | **PASS** | `103/103` tests pass, `0` fail |
| 3 | `node scripts/test-provider.mjs` | **PASS** | `114/114` tests pass, `0` fail |
| 4 | `node scripts/test-booking.mjs` | **PASS** | `55/55` tests pass, `0` fail |
| 5 | `node scripts/test-search.mjs` | **PASS** | `68/68` tests pass, `0` fail |
| 6 | `npm run lint` | **PASS** | `0` errors, `0` warnings |
| 7 | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` | **PASS** | `BUILD_ID = HsRlM7R_AnZ41PvD16nBI` |
| 8 | `npx tsc --noEmit` & `git diff --check` | **PASS** | `0` lỗi kiểu, `0` lỗi whitespace, tổng `530/530` unit tests pass |

---

## 2.3. Kết quả 6 kịch bản Runtime DB-Lock thật (HB-01..HB-04, `0ms` proxy delay)

Mọi kịch bản đều chạy với kết nối PostgreSQL riêng (`T_blocker`, `pid=87`) khóa dòng thật, xác minh `wait_event_type = "Lock"` (`wait_event = "transactionid"`) trên `pg_stat_activity`, và bảo đảm `Check #1 GET < ROLLBACK < DB Commit` (không dùng proxy delay giả lập).

| Mã ca | Màn hình & thao tác | Khóa dòng thật trên `T_blocker` | Mốc UTC (`Check #1 GET` → `ROLLBACK` → `Commit`) | Quan sát Check #1 & Check #2 | Request mutation | Kết quả |
| --- | --- | --- | --- | --- | --- | --- |
| `HB-01` | `/bookings/1` · Customer hủy đơn kèm lý do | `SELECT id FROM bookings WHERE id = 1 FOR UPDATE` (chặn `pid=86`) | `07:28:26.684Z` → `07:28:26.929Z` → `07:28:27.039Z` | Check #1 (`200`): `source-observed`, 0 nút xác nhận hủy, textarea `disabled`+`readOnly` giữ nguyên lý do, banner ngoài hiện `reconcileNote`, mở lại vẫn khóa; Check #2 đóng dialog, đồng bộ `Đã hủy`, `booked_count` `1→0`, `booking_status_logs` khớp lý do | `POST /cancel` = `1` | **PASS** |
| `HB-02` | `/dashboard/availability` · Tạo ca làm việc Thứ Ba `18:00–20:00` | `SELECT id FROM providers WHERE id = 1 FOR UPDATE` (chặn `pid=86`) | `07:28:38.354Z` → `07:28:38.550Z` → `07:28:38.658Z` | Check #1 (`200`): `no-candidate-observed`, khóa toàn bộ form + nút Sửa/Tắt ca, giữ `preSubmitIds`, hiện `reconcileNote` cả trong `WeeklyHoursDialog` lẫn banner ngoài; Check #2 nhận `created`, đóng dialog, đồng bộ danh sách, DB đúng 1 dòng mới (`id=8`) | `POST /working-hours` = `1` | **PASS** |
| `HB-03a` | `/dashboard/availability` · Sửa ca Thứ Tư `08:00–18:00` → `08:00–17:30` | `SELECT id FROM providers WHERE id = 1 FOR UPDATE` (chặn `pid=86`) | `07:28:47.438Z` → `07:28:47.615Z` → `07:28:47.721Z` | Check #1 (`200`): `source-observed`, giữ khóa form & nút danh sách, hiện `reconcileNote` cả dialog & banner; Check #2 đồng bộ `08:00–17:30` khớp DB (`id=4`) | `PATCH /working-hours/4` = `1` | **PASS** |
| `HB-03b` | `/dashboard/availability` · Tắt ca Thứ Tư (`id=4`) | `SELECT id FROM providers WHERE id = 1 FOR UPDATE` (chặn `pid=86`) | `07:28:56.463Z` → `07:28:56.565Z` → `07:28:56.672Z` | Check #1 (`200`): `source-observed`, giữ khóa form & nút Tắt ca, hiện `reconcileNote`; Check #2 đồng bộ tắt ca khớp DB (`is_active=false`) | `DELETE /working-hours/4` = `1` | **PASS** |
| `HB-04a` | `/dashboard/availability` · Cập nhật slot `id=2` (`capacity` `3→5`) | `SELECT id FROM availability_slots WHERE id = 2 FOR UPDATE` (chặn `pid=93`) | `07:29:05.501Z` → `07:29:05.668Z` → `07:29:05.793Z` | Check #1 (`200`): `source-observed`, giữ khóa `SlotDialog` (input capacity & các nút Lưu/Đóng/Hủy slot), hiện `reconcileNote` cả dialog & banner; Check #2 đóng dialog, đồng bộ `0/5 chỗ` khớp DB | `PATCH /availability/mine/2` = `1` | **PASS** |
| `HB-04b` | `/dashboard/availability` · Hủy slot `id=2` (`DELETE` → `CANCELLED`) | `SELECT id FROM availability_slots WHERE id = 2 FOR UPDATE` (chặn `pid=93`) | `07:29:14.590Z` → `07:29:14.660Z` → `07:29:14.771Z` | Check #1 (`200`): `source-observed`, giữ khóa `SlotDialog` và nút xác nhận hủy, hiện `reconcileNote`; Check #2 đồng bộ `Đã hủy` khớp DB (`status="CANCELLED"`) | `DELETE /availability/mine/2` = `1` | **PASS** |

### Cách tra cứu bằng chứng ngoài repo (Hướng B)
Bundle bằng chứng được lưu ngoài Git tại thư mục `QA-runtime-huong-b-20261205-01/` (tổng 32 tệp, không commit vào repo, đã quét rò rỉ bí mật `secretFindingsCount = 0`):
- **Metadata đóng gói (4 tệp):** `provenance.json`, `manifest.json`, `final-secret-scan.json`, `postcheck-audit.json`
- **Kịch bản kiểm chứng được lưu nguyên vẹn (1 tệp):** `run-qa.mjs`
- **Log 8 cổng (8 tệp):** `gates/01-test-staff-admin.log` .. `gates/08-tsc-git.log`
- **Log & tổng hợp runtime (3 tệp):** `runtime/{qa-results.json,be.log,fe.log}`
- **Ảnh chụp màn hình (16 ảnh):** `screenshots/{hb01-cancel-01..04,hb02-wh-create-01..04,hb03a-wh-update-01..02,hb03b-wh-deactivate-01..02,hb04a-slot-update-01..02,hb04b-slot-cancel-01..02}.png`

---

## 2.4. Giới hạn & Hạng mục ngoài phạm vi (cập nhật 05/12/2026)

1. **Nhánh reconcile ngoài whitelist lượt này:** Các nhánh reconcile `"not-saved"` của `provider-services` (update/status) và `provider-profile` (update/suspended) chưa nằm trong whitelist 8 tệp của lượt sửa Hướng B nên được giữ nguyên cho vòng tiếp theo.
2. **Nút phụ trong dialog giờ làm việc & slot:** Hai nút phụ `"Hủy sửa"` (`WeeklyHoursDialog.tsx`) và `"Quay lại"` (`SlotDialog.tsx`) chưa bổ sung style mờ/disabled vì hai tệp dialog nằm ngoài whitelist, nhưng handler tương ứng tại `ProviderAvailabilityPage.tsx` đã chặn no-op an toàn tuyệt đối khi đang `uncertain`.
3. **Vòng đời khóa `pendingUncertain`:** Khóa chống thao tác trùng sống trong bộ nhớ của phiên hiện tại (bền qua đóng/mở dialog và lỗi revalidate cùng danh tính, dọn sạch khi đổi identity/logout), chưa bền qua full browser reload hoặc mở tab mới.
4. **Nghiệp vụ chờ chốt contract (`BE P2-10` / `FE-033`):** Quy tắc biên giờ và lý do bắt buộc cho thao tác của Staff/Owner vẫn đang chờ chốt thống nhất giữa nghiệp vụ và Backend contract trước khi đóng hoàn toàn `FE-033` / `FE-053`.
