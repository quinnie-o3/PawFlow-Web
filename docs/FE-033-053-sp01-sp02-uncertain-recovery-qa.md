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
