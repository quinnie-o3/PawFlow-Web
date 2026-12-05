# FE-035 & FE-053 — Báo cáo QA Runtime (Booking, Phân quyền, Phiên & Admin Audit)

- **Ngày lập báo cáo bàn giao:** 04/12/2026 (`Asia/Ho_Chi_Minh`)
- **Ngày chạy QA thực tế:** 03/12/2026 (`Asia/Ho_Chi_Minh`) — lượt chính (`15:00–15:01`) và lượt bổ sung `supplement-01` (`17:39–17:40`)
- **Baseline QA đã qua INSPECT (2 lượt) & PR base:**
  - **FE (`PawFlow-Web`):** `e4825b3e8e0336b06001f48c4970db1aeb99c7e2` (`origin/dev`, sau khi merge PR #27; cũng là SHA base của PR tài liệu này vì `origin/dev` chưa có commit mới hơn)
  - **BE (`PawFlow-API`):** `79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`origin/dev`)
  - **Nhận diện bản build thực chạy:** Next.js `webBuildId = PDUy1LIn0PMuDqsI7Mlgd`; NestJS `dist/main.js` `sha256 = 6df4b87d37a133413461738c72e8580b0b3074a80838993cdc48767ff0da820c`
- **Phạm vi:** QA runtime cục bộ trên stack production thật (`next start` + NestJS `dist/main.js` + PostgreSQL 15 Docker cô lập + proxy TLS loopback + 1 Chromium headless, `TZ=Asia/Ho_Chi_Minh`) cho các luồng cốt lõi của `FE-035` và `FE-053`.
- **Trạng thái nghiệm thu tổng thể:** Các ca `RT-01`..`RT-06` và `SUP-04A`/`SUP-04B`/`SUP-05` đạt **PASS** trong phạm vi QA local đã nêu; cả `FE-035` và `FE-053` vẫn giữ trạng thái **`In Progress`** do còn các hạng mục ngoài lượt chạy và các quyết định nghiệp vụ đang mở (xem mục [Các mục còn mở và giới hạn](#các-mục-còn-mở-và-giới-hạn)).

---

## Cách tra cứu bằng chứng ngoài repo

Toàn bộ bundle QA, dữ liệu phiên, credential kiểm thử, ảnh chụp màn hình và log thô được lưu **ngoài Git** (không đưa lên repository; đã kiểm tra rò rỉ bí mật với kết quả `0` phát hiện tại `final-secret-scan.json`). Khi cần đối chiếu trên máy chạy QA hoặc bản lưu trữ bàn giao, tra cứu theo cấu trúc sau:

| Thành phần | Giá trị định danh / đường dẫn tương đối trong bundle | Mục JSON / nội dung chính |
| --- | --- | --- |
| **Run ID** | `fe035-fe053-20261203-01` | Khớp tại `runId` ở cả hai báo cáo và hai manifest |
| **Bundle gốc (`RT-01`..`RT-06`)** | `QA-runtime-fe035-fe053-20261203-01/evidence/rt-report.json` | `provenance`, `rt01BookingId`, `conclusions`, `cases[0..5].evidence` |
| **Manifest & hậu kiểm gốc** | `QA-runtime-fe035-fe053-20261203-01/evidence/{manifest,api-runtime-identity,final-secret-scan,postcheck-audit}.json` | Danh mục `42` file, nhận diện tiến trình BE `79696cf8`, kết quả quét bí mật (`0`) và cleanup |
| **Bundle bổ sung (`SUP-04A/04B/05`)** | `QA-runtime-fe035-fe053-20261203-01/supplement-01/evidence/supplement01-report.json` | `supplementId = "supplement-01"`, `provenance`, `cases[0..3].evidence` |
| **Manifest & hậu kiểm bổ sung** | `QA-runtime-fe035-fe053-20261203-01/supplement-01/evidence/{manifest,api-runtime-identity,final-secret-scan,postcheck-audit}.json` | Danh mục `29` file, xác nhận `44/44` file bundle gốc không thay đổi, `0` phát hiện bí mật |
| **Ảnh chụp màn hình** | `evidence/screenshots/*.png` (cả hai thư mục) | Tham chiếu từng ca trong trường `cases[].evidence.screenshots` hoặc `screenshot` |

---

## Tổng hợp kết quả theo phạm vi

| Mã ca | Nhiệm vụ | Phạm vi kiểm chứng | Kết quả | Tham chiếu artifact & mục JSON |
| --- | --- | --- | --- | --- |
| `RT-01` | `FE-035` | Luồng chính Customer đặt lịch (`#16`) → Staff ACTIVE xác nhận → Customer xem lại khớp DB | **PASS** | `rt-report.json` → `cases[0].evidence` (`bookingId: "16"`) |
| `RT-02` | `FE-035` | Owner xác nhận (`#17`), gửi lại cùng yêu cầu (`#18`), slot hết chỗ (`#19`) | **PASS** | `rt-report.json` → `cases[1].evidence` (`rt02a*`, `rt02b*`, `rt02c*`) |
| `RT-03` | `FE-053` | Chưa đăng nhập, sai role, Staff inactive/chưa gắn cơ sở, cách ly cơ sở | **PASS** | `rt-report.json` → `cases[2].evidence` |
| `RT-04` | `FE-053` | Khóa tài khoản Customer (`#33`) giữa phiên; đình chỉ & mở lại cơ sở (`Provider #9`) | **PASS** | `rt-report.json` → `cases[3].evidence` (`partA_*`, `partB_*`) |
| `SUP-04A` | `FE-053` | Khóa giữa phiên, chặn đăng nhập mới lúc `SUSPENDED`, mở khóa cho `Staff #46` & `Owner #47` | **PASS** | `supplement01-report.json` → `cases[0..1].evidence` |
| `SUP-04B` | `FE-053` | Quyền wind-down đơn hiện có khi cơ sở `SUSPENDED` (`Provider #12`: Reject, Complete, No-show) | **PASS** | `supplement01-report.json` → `cases[2].evidence` (`operations[0..2]`) |
| `RT-05` + `SUP-05` | `FE-053` | Đổi tài khoản cùng trình duyệt (`Staff A → Staff B`, `Staff B → Customer`) & giữ GET cũ ở proxy | **PASS** *(mạng & UI)* | `rt-report.json` → `cases[4].evidence`; `supplement01-report.json` → `cases[3].evidence` |
| `RT-06` (`A03/A04`) | `FE-053` | 10 thao tác Admin mới (User suspend/reactivate, Service Category, Pet Type) đối chiếu audit 4 lớp | **PASS** | `rt-report.json` → `cases[5].evidence` (`operations[0..9]`) |
| `SP01 / SP02` | Ngoài lượt | Không chạy trong lượt này | **NOT EXECUTED** | `rt-report.json` → `sp01Sp02Executed: false` |

---

## Chi tiết kiểm chứng

### 1. FE-035 — Luồng đặt lịch cốt lõi (`RT-01`, `RT-02`) — PASS

- **Luồng chính (`RT-01`, `cases[0].evidence`):**
  - Customer `#31` đăng nhập, chọn thú cưng của mình (`#5`), chọn dịch vụ `#7` tại Provider `#7` và slot tương lai `#17` (`2026-12-05 09:00–10:00 Asia/Ho_Chi_Minh`, `capacity = 2`), tạo thành công booking **`#16`** (`PENDING_CONFIRMATION`).
  - Staff ACTIVE cùng cơ sở (`#38`) xác nhận đơn `#16` trước giờ hẹn (`CONFIRMED`).
  - Quay lại phiên Customer `#31`, tải lại cả trang danh sách và chi tiết: trạng thái hiển thị `CONFIRMED`, giá lúc đặt `booked_price = 275000.00`, `booked_count` chuyển `0 → 1 → 1` (`1/2`), `changed_by = 38`, lịch sử `booking_status_logs` khớp DB với bản ghi `#21` (`NULL → PENDING_CONFIRMATION`, `changed_by = 31`) và `#22` (`PENDING_CONFIRMATION → CONFIRMED`, `changed_by = 38`).
  - **Ghi chú kiểu ID & BIGINT:** Booking ID `#16` được quan sát ở dạng chuỗi (`bookingIdType: "string"`) từ biên nhận, API, danh sách đến chi tiết. Lượt này **không** kiểm tra ID vượt `Number.MAX_SAFE_INTEGER` (giữ nguyên sequence DB, `sequencesAlteredWithSetval: false`).
- **Owner xác nhận & đặt trùng (`RT-02`, `cases[1].evidence`):**
  - **Owner xác nhận (`#17`, `rt02aOwnerConfirm`):** Customer `#31` đặt đơn `#17`, Owner `#35` xác nhận thành công (`CONFIRMED`, `booked_price = 275000.00`, `booked_count = 1/2`, `changed_by = 35`).
  - **Gửi lại cùng yêu cầu (`#18`, `rt02bSameRequestRetry`):** Slot `#19` (`capacity = 1`), gửi lại yêu cầu cùng `Idempotency-Key` (hash `97b5c4fa20065a17`): lần đầu trả `201` (`Idempotent-Replayed: false`), lần gửi lại trả `201` (`Idempotent-Replayed: true`), trả cùng booking `#18`; DB chỉ có đúng `1` booking trên slot và `booked_count = 1/1`.
  - **Yêu cầu đặt mới khi slot đã đầy (`#19`, `rt02cFullSlotNewRequest`):** Slot `#20` (`capacity = 1`), đơn thắng `#19` tạo thành công (`201`); yêu cầu đặt mới của khách thứ hai nhận `409` (`SLOT_FULL`), UI giữ nguyên draft pet (`#5`) và ghi chú, bỏ chọn slot đã đầy (`slotValue = ""`) và làm mới danh sách slot không tự chọn slot khác; DB đúng `1` booking và `booked_count = 1/1`.

### 2. FE-053 — Phân quyền và cách ly cơ sở (`RT-03`) — PASS

- **Chưa đăng nhập (`cases[2].evidence.unauthRoutes`, `unauthApi`):** `4/4` route bảo vệ chuyển hướng `307` về `/login?next=...` (header `Cache-Control: private, no-store, max-age=0`, `Vary: Cookie`); `3/3` endpoint BFF trả `401`.
- **Sai role (`wrongRoleUi`, `wrongRoleApi`):** `9/9` truy cập UI chéo role giữ nguyên route và hiển thị thông báo `403`; `6/6` endpoint BFF trả `403`.
- **Staff inactive / chưa gắn cơ sở (`staffAssoc`):** Cả hai tài khoản đều nhận `403` (`STAFF_ASSOCIATION_REQUIRED`), hiển thị thông báo liên kết cơ sở và ở lại đúng route mà không tự logout nhầm.
- **Cách ly cơ sở (`foreignFacilityIsolation`):** Booking `#13` của cơ sở khác không xuất hiện trong danh sách của Staff Main; gọi trực tiếp `GET`, confirm và reject đều trả `404`, trạng thái DB giữ nguyên `PENDING_CONFIRMATION`.

### 3. FE-053 — Khóa tài khoản giữa phiên và đình chỉ cơ sở (`RT-04`, `SUP-04A`, `SUP-04B`) — PASS trong phạm vi đã chạy

Phân tách rõ bằng chứng theo từng vai trò và trạng thái:

- **Khóa tài khoản giữa phiên (`ACTIVE → SUSPENDED → ACTIVE`):**
  - **`Customer #33` (`RT-04`, `cases[3].evidence.partA_accountSuspend`):** Đã kiểm chứng khóa giữa phiên qua luồng Admin (thu hồi `1 → 0` `auth_sessions` với lý do `ACCOUNT_SUSPENDED`, đẩy trình duyệt đang mở về `/login`) và kiểm chứng sau khi mở khóa `SUSPENDED → ACTIVE` phiên cũ không hồi sinh. *(Lượt gốc chưa kiểm thử đăng nhập mới của Customer ngay lúc đang bị khóa.)*
  - **`Staff #46` (`PROVIDER_STAFF`, `SUP-04A-STAFF`) & `Owner #47` (`PROVIDER_OWNER`, `SUP-04A-OWNER`):** Có bằng chứng đầy đủ cho cả chu trình ở `supplement01-report.json` → `cases[0..1].evidence`:
    - Admin khóa tài khoản (`PATCH 200`, `ACTIVE → SUSPENDED`) thu hồi ngay `3 → 0` `auth_sessions` (`ACCOUNT_SUSPENDED`);
    - Lần truy cập tiếp theo bằng phiên cũ nhận `BFF 401` / `BE 401`, trình duyệt tải lại chuyển về `/login`;
    - **Đăng nhập mới ngay lúc tài khoản đang `SUSPENDED`** bị từ chối ở cả BFF và BE (`HTTP 401`, `0` phiên mới được tạo trong `auth_sessions`);
    - Sau khi Admin mở khóa (`PATCH 200`, `SUSPENDED → ACTIVE`), cookie/trình duyệt cũ vẫn trả `401` và chuyển `/login`, còn lần đăng nhập mới thành công (`200`) và tải lại đúng không gian làm việc (`/staff/bookings` với `#20`, `/dashboard/bookings` với `#21`).
- **Đình chỉ cơ sở (`APPROVED → SUSPENDED`, giữ tài khoản Staff/Owner `ACTIVE`):**
  - **Khóa công khai & chặn xác nhận mới (`RT-04B`, `cases[3].evidence.partB_facilityApprovalChange`, `Provider #9`, booking `#15`):** Tài khoản và phiên của Owner/Staff vẫn `ACTIVE`; Staff bị chặn xác nhận đơn (`403 BR-01`); cơ sở ẩn khỏi tìm kiếm công khai và bị chặn đặt lịch mới (`400 PROVIDER_UNAVAILABLE`); khi mở lại (`SUSPENDED → APPROVED`), chính phiên Staff `#42` đang mở xác nhận thành công đơn `#15`.
  - **Xử lý đơn đang tồn tại — wind-down (`SUP-04B`, `supplement01-report.json` → `cases[2].evidence`, `Provider #12`, Owner `#48` & Staff `#49` đều `ACTIVE`):**
    - **`PROVIDER_STAFF #49`** (`/staff/bookings`) thực hiện **Reject** đơn Pending `#22` (có lý do) → `HTTP 201`, `PENDING_CONFIRMATION → REJECTED`, `changed_by = 49`, `booking_status_logs #37`, `booked_count: 1 → 0`.
    - **`PROVIDER_OWNER #48`** (`/dashboard/bookings`) thực hiện **Complete** đơn Confirmed đã qua giờ dịch vụ `#23` → `HTTP 201`, `CONFIRMED → COMPLETED`, `changed_by = 48`, `booking_status_logs #38`, `booked_count: 1 → 1`.
    - **`PROVIDER_STAFF #49`** (`/staff/bookings`) thực hiện **No-show** đơn Confirmed đã qua giờ bắt đầu `#24` (có lý do) → `HTTP 201`, `CONFIRMED → NO_SHOW`, `changed_by = 49`, `booking_status_logs #39`, `booked_count: 1 → 1`.
    - *Ghi chú phạm vi:* `SUP-04B` chỉ kiểm chứng quyền xử lý đơn đang có khi cơ sở ở trạng thái `SUSPENDED`; không dùng làm căn cứ chốt quy tắc biên giờ, lý do bắt buộc hay xác nhận thực tế của Staff.

### 4. FE-053 — Đổi tài khoản cùng trình duyệt & request đang xử lý (`RT-05`, `SUP-05`) — PASS (phạm vi mạng & UI)

- **Dọn UI cơ bản (`RT-05`, `cases[4].evidence`):** Đổi từ `Staff A (#38, #14)` sang `Staff B (#39, #13)` trong cùng browser context: dialog đang mở tự đóng khi logout (`openDialogsAfterLogout = 0`), dữ liệu Staff A bị dọn khỏi cả 2 tab, Staff B chỉ thấy đơn `#13`.
- **Giữ request GET cũ tại QA proxy (`SUP-05`, `supplement01-report.json` → `cases[3].evidence`):**
  - Ba request GET cũ của tài khoản trước được giữ ở `web-proxy` sau khi BE trả `200`:
    1. `seq 991` — List GET `/api/bff/bookings/provider` khi đổi `Staff A (#51) → Staff B (#53)` (`part5A1_heldListGet`);
    2. `seq 1331` — Detail GET `/api/bff/bookings/provider/25` kèm dialog đang mở (`part5A2_heldDetailGetAndOpenDialog`);
    3. `seq 1843` — List GET `/api/bff/bookings/provider` khi đổi chéo role `Staff B (#53) → Customer (#44)` (`part5B_crossRoleStaffToCustomer`).
  - **Kết quả quan sát:** Cả **3 request cũ đều bị hủy khi logout trước khi trình duyệt nhận phản hồi** (`classification: "ABORTED_ON_LOGOUT_BEFORE_DELIVERY"`), được ghi nhận đồng thời ở lớp trình duyệt (Playwright `requestfailed: net::ERR_ABORTED`) và lớp proxy (`clientClosedAt < heldReleasedAt`, `deliveredToClient: false`).
  - Tài khoản mới tải dữ liệu mới của chính mình (`#26` cho Staff B; danh sách đơn của Customer và màn `403` sạch khi Customer mở `/staff/bookings`). Dialog đang mở và draft lý do từ chối đã gõ (`SUP01-DRAFT-STAFF-A-DO-NOT-LEAK`) được dọn sạch (`""`, `part5A3_openDialogWithFilledDraftSwitch`).
- **Giới hạn phạm vi đo lường:** Kết luận PASS chỉ áp dụng cho **tầng mạng và UI/DOM/dialog/draft**. Lượt này **chưa đo trực tiếp** trạng thái bộ nhớ `privateCache` nội bộ và **chưa quan sát** trường hợp phản hồi cũ thực sự truyền tới trình duyệt sau khi đổi phiên rồi bị client loại bỏ.

### 5. FE-053 — Admin Audit `A03 / A04` (`RT-06`) — PASS theo phạm vi gốc

- Thực hiện **10 thao tác mới** trên fixture mới bằng tài khoản Admin `#29` (`cases[5].evidence.operations[0..9]`, `auditId #27..#36`):
  - **A03 (Quản lý người dùng):** `USER_SUSPENDED` (`#27`), `USER_REACTIVATED` (`#28`) trên User `#34`, kèm kiểm tra guard `0` request khóa tài khoản `ADMIN` (`a03AdminGuardZeroSuspendRequests: true`).
  - **A04 (Danh mục dịch vụ & loại thú cưng):** `SERVICE_CATEGORY_CREATED/UPDATED/DEACTIVATED/ACTIVATED` (`#29..#32`) và `PET_TYPE_CREATED/UPDATED/DEACTIVATED/ACTIVATED` (`#33..#36`), kèm double-click chỉ phát `1 POST` và kiểm tra dữ liệu bền vững sau reload (`a04ReloadPersistenceVerified: true`).
- **Cách nối request với audit record:** BFF (`src/lib/server/bff/handler.ts`) không forward header `X-Request-ID` ra HTTP response về trình duyệt. Vì vậy harness chạy tuần tự từng mutation đơn lẻ 1:1 qua cặp proxy cục bộ (`web-proxy` → `api-proxy`), lấy giá trị `X-Request-ID` mà BE `79696cf8` trả về ở `api-proxy` cho đúng mutation đó, rồi đối chiếu khớp `10/10` với `admin_activity_logs.metadata.requestId` trong DB, phản hồi BFF API (`/api/bff/admin/activity-logs` list + detail) và hộp thoại chi tiết trên UI `/admin/activity-logs`.

---

## Finding riêng (ghi nhận, chưa sửa source trong lượt này)

- **Banner Owner `"Tạm khóa · Chỉ đọc"` gây hiểu nhầm khi cơ sở bị đình chỉ (`SUSPENDED`):**
  - **Vị trí nguồn:** `locale/vi.json` (`provider.workspace.lifecycle.statuses.SUSPENDED` — `badge: "Tạm khóa · Chỉ đọc"`, `description: "Tài khoản cơ sở đang ở chế độ chỉ đọc..."`) hiển thị qua `src/features/provider-workspace/components/ProviderLifecycleBanner.tsx` và `src/features/provider-workspace/lifecycle.ts`.
  - **Quan sát thực tế (`SUP-04B`, đơn `#23` trên `/dashboard/bookings`):** Banner gọi toàn bộ trạng thái cơ sở là `"Chỉ đọc"`, trong khi theo contract BE (`PawFlow-API` `79696cf8`) và `LIFECYCLE_MATRIX.SUSPENDED.canWindDownBookings = true`, cơ sở bị đình chỉ vẫn được xử lý đóng các đơn hiện có (`Reject`, `Complete`, `No-show`), chỉ bị khóa cập nhật hồ sơ, quản lý dịch vụ/lịch khả dụng/nhân sự và xác nhận đơn mới.
  - **Hướng xử lý:** Chỉ ghi nhận finding trong báo cáo này; việc chỉnh copy banner thuộc một lượt sửa riêng sau khi được duyệt.

---

## Các mục còn mở và giới hạn

1. **Các ca chưa chạy:** `SP01 / SP02` = **`NOT EXECUTED`** trong lượt QA này.
2. **Quyết định nghiệp vụ còn chờ chốt (`PENDING` Phú/Nhi):** Quy tắc biên giờ của Staff (`Confirm`/`Complete`/`No-show`), lý do bắt buộc cho `Reject`/`No-show`, và xác nhận hoàn tất thực tế (hiện `PROPOSAL.md` §7.5 định nghĩa `BR-08` cho No-show sau giờ hẹn, `docs/FE-014-staff-bookings.md` ghi nhận quyết định UI/mock ngày `28/10/2026`, còn BE `79696cf8` chưa siết biên giờ/lý do bắt buộc trên server).
3. **Phạm vi ngoài `FE-035` / `FE-053`:** Customer Inbox thật, Review và Complaint thuộc phạm vi **`FE-034`** (chưa nghiệm thu trong lượt này).
4. **Giới hạn môi trường QA local:**
   - **Turnstile:** dùng verifier stub cục bộ (`127.0.0.1`), không thay thế nghiệm thu Cloudflare Turnstile thật.
   - **Email:** dùng `MAIL_TRANSPORT=file` (outbox cục bộ), chưa nghiệm thu SMTP thật.
   - **Push notifications:** chạy ở chế độ `PUSH_DELIVERY_MODE=disabled`, chưa nghiệm thu push thật.
   - **Trình duyệt & ID:** 1 phiên bản Chromium headless trên localhost/TLS tự ký; chưa kiểm ID vượt `Number.MAX_SAFE_INTEGER`; chưa đo trực tiếp `privateCache` hay phản hồi cũ đến muộn tới trình duyệt sau đổi phiên.
