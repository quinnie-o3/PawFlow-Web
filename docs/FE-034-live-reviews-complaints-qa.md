# FE-034 (Phần B — Hoàn tất 100%) — Báo cáo Kiểm định Cụm 7B (Live Reviews & Complaints 4 Vai trò + BFF RBAC Data-Minimization)

## 1. Phạm vi, Hoàn tất `FE-034` & Provenance

Đợt triển khai **Cụm 7B (Commit #4 trên nhánh `PR #32`)** hoàn tất trọn vẹn **100% hạng mục `FE-034`**, nối tiếp **Phần A** đã giao ở Commit #3 (`66871384` — Live Notification Inbox Customer/Provider, nút chuông `DiscoveryHeader` & Push Preferences `FE-054`) bằng **Phần B**: nối live toàn bộ luồng **Reviews & Complaints** trên đủ **4 bề mặt** (**Public**, **Customer**, **Provider `/dashboard/reviews`**, **Admin `/admin/reviews` & `/admin/complaints`**) mà không còn bất kỳ luồng mock nào trên các trang production.

Toàn bộ **17 endpoint Backend** của Cụm 7B (`1` route public không gửi credential + `16` route private đi qua BFF) được tích hợp trực tiếp vào `PawFlow-API` (`0` chỉnh sửa phía Backend), kết hợp cơ chế **RBAC Data-Minimization** ở tầng BFF nhằm tước bỏ các mã định danh người dùng nội bộ khỏi payload trả về cho Customer trong khi bảo toàn đầy đủ thông tin kiểm toán cho Provider và Admin.

| Thành phần | Giá trị xác minh |
| :-- | :-- |
| Run ID & Ngày thực nghiệm | `cum7b-20261207-01` · 07/12/2026 (`Asia/Ho_Chi_Minh`) |
| Nhánh FE & Commit nền (`PR #32`) | `fix/fe-032-035-053-reconcile-cache-bigint-qa` · Commit #3 `6687138442972c675aafbc9403b0efd7b46046ae` · Base `origin/dev` `1c156e2229349f25b8e65ae8b1e7600b4cbe4464` |
| Phạm vi Commit #4 | 35 tệp modified + 17 tệp mới + báo cáo này (tổng **53 tệp**; `0` chạm `Sidebar.tsx`, `Header.tsx`, `StaffHeader.tsx`, `AdminHeader.tsx`, `DiscoveryHeader.tsx`, `routeAccess.ts`, `proxy.ts`, `package.json`/lockfile hay `PawFlow-API`) |
| SHA-256 `git diff` (35 tệp modified) | `9d98131099a6e044d274309a61a4340b582a5965666f4282f0d65ef9a0abcc63` |
| Bản dựng Next.js (`16.3.8`) | `gate7BuildId = 0slVMoLDcSKd4WqioOq7e` (`http://localhost:8000/api`) · `httpsQaBuildId = tZCpHhZXl-qFzQNKKITMm` (`https://127.0.0.1:34689/api`) |
| BE (`PawFlow-API`, `0` chỉnh sửa) & CSDL QA | `79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`dist/main.js`) · PostgreSQL `16-alpine` cô lập (`17` migrations BE + runtime role BFF) |
| Gói bằng chứng QA ngoài Git | `QA-runtime-cum7b-20261207-01` (`final-secret-scan.json`: `secretFindingsCount = 0`) |

---

## 2. Bảng Ánh xạ 16 Route BFF (+ 1 Route Public) & Cơ chế RBAC Data-Minimization

Toàn bộ `16` route private đi qua `src/lib/server/bff/handler.ts` đều bắt buộc kiểm tra phiên opaque cookie hợp lệ, xác thực `BIGINT` (`validBigIntId`) + whitelist trường đầu vào, áp dụng hàng rào chống CSRF (`Origin` / `Fetch Metadata`) cho mọi thao tác `POST`/`PATCH`, gắn header `Cache-Control: private, no-store, max-age=0` cùng `Vary: Cookie`, dùng khóa `queryCache` với `freshness = 0` và thực thi commit barrier qua `privateCache.ticket(...)` / `privateCache.write(..., 0)`.

| STT | Bề mặt UI | Route BFF / Public | Upstream BE Endpoint | Auth / CSRF / Cache Tag & RBAC Projection |
| :-: | :-- | :-- | :-- | :-- |
| P0 | Public `/providers/[slug]` | `GET /api/reviews/provider/:providerId` *(public trực tiếp)* | `GET /api/reviews/provider/:providerId` | Không cookie, không header `Authorization`; `public-catalog/api.ts` chỉ nhận các đánh giá `isVisible = true` cùng `providerResponse`/`respondedAt` công khai |
| 1 | Customer `/bookings` | `POST /api/bff/bookings/:id/reviews` | `POST /bookings/:id/reviews` | `CUSTOMER` · CSRF · `fields: ["rating", "comment"]` · invalidate `queryKeys.reviews.mine()` · **`projectCustomerReview` (cắt `respondedBy`)** |
| 2 | Customer `/bookings` | `GET /api/bff/reviews/mine` | `GET /reviews/mine` | `CUSTOMER` · `private, no-store` · `queryKeys.reviews.mine()` (`freshness: 0`) · **`projectCustomerReview` (cắt `respondedBy`)** |
| 3 | Customer `/bookings` | `POST /api/bff/bookings/:id/complaints` | `POST /bookings/:id/complaints` | `CUSTOMER` · CSRF · `fields: ["reason"]` · invalidate `queryKeys.complaints.all()` · **`projectCustomerComplaint` (cắt `createdBy`, `resolvedBy`)** |
| 4 | Customer `/bookings` | `GET /api/bff/complaints/mine` | `GET /complaints/mine` | `CUSTOMER` · `private, no-store` · `queryKeys.complaints.mine()` (`freshness: 0`) · **`projectCustomerComplaint` (cắt `createdBy`, `resolvedBy`)** |
| 5 | Customer `/bookings` | `GET /api/bff/complaints/mine/:id` | `GET /complaints/mine/:id` | `CUSTOMER` · `private, no-store` · `queryKeys.complaints.detail(id)` · **`projectCustomerComplaint` (cắt `createdBy`, `resolvedBy`)** |
| 6 | Provider `/dashboard/reviews` | `GET /api/bff/providers/me/reviews` | `GET /providers/me/reviews` | `PROVIDER_OWNER` · validate `page`, `limit`, `rating`, `visibility`, `responded`, `sort`, `maxId` · `queryKeys.provider.reviews(canonicalQuery)` · `projectProviderReviewsList` (giữ `respondedBy`, `customer.fullName`, `service.name`, `booking`) |
| 7 | Provider `/dashboard/reviews` | `POST /api/bff/providers/me/reviews/:id/response` | `POST /providers/me/reviews/:id/response` | `PROVIDER_OWNER` · CSRF · `fields: ["text"]` · invalidate `provider.reviewsAll`, `dashboardAll`, `profile` · `projectProviderReview` (giữ `respondedBy`) |
| 8 | Admin `/admin/reviews` | `GET /api/bff/admin/reviews` | `GET /admin/reviews` | `ADMIN` · `private, no-store` · `queryKeys.admin.reviews()` · `projectAdminReview` (giữ `respondedBy: { id, fullName }` & `booking`) |
| 9 | Admin `/admin/reviews` | `GET /api/bff/admin/reviews/:id` | `GET /admin/reviews/:id` | `ADMIN` · `private, no-store` · `queryKeys.admin.reviewDetail(id)` · `projectAdminReview` (giữ `respondedBy` & `booking`) |
| 10 | Admin `/admin/reviews` | `PATCH /api/bff/admin/reviews/:id/hide` | `PATCH /admin/reviews/:id/hide` | `ADMIN` · CSRF · bodyless (`fields: []`) · invalidate `admin.reviews`, `reviewDetail`, `providers`, `statistics`, `activityLogs` · `projectAdminReview` |
| 11 | Admin `/admin/reviews` | `PATCH /api/bff/admin/reviews/:id/restore` | `PATCH /admin/reviews/:id/restore` | `ADMIN` · CSRF · bodyless (`fields: []`) · invalidate `admin.reviews`, `reviewDetail`, `providers`, `statistics`, `activityLogs` · `projectAdminReview` |
| 12 | Admin `/admin/complaints` | `GET /api/bff/admin/complaints` | `GET /admin/complaints` | `ADMIN` · validate `?status=OPEN\|IN_REVIEW\|RESOLVED\|REJECTED` · `queryKeys.admin.complaints(status)` · **`projectAdminComplaint` (giữ `createdBy`, `resolvedBy`)** |
| 13 | Admin `/admin/complaints` | `GET /api/bff/admin/complaints/:id` | `GET /admin/complaints/:id` | `ADMIN` · `private, no-store` · `queryKeys.admin.complaintDetail(id)` · **`projectAdminComplaint` (giữ `createdBy`, `resolvedBy`)** |
| 14 | Admin `/admin/complaints` | `PATCH /api/bff/admin/complaints/:id/review` | `PATCH /admin/complaints/:id/review` | `ADMIN` · CSRF · `fields: ["adminNote"]` · invalidate `admin.complaints`, `complaintDetail`, `activityLogs` · **`projectAdminComplaint` (giữ `createdBy`, `resolvedBy`)** |
| 15 | Admin `/admin/complaints` | `PATCH /api/bff/admin/complaints/:id/resolve` | `PATCH /admin/complaints/:id/resolve` | `ADMIN` · CSRF · `fields: ["adminNote"]` · invalidate `admin.complaints`, `complaintDetail`, `activityLogs` · **`projectAdminComplaint` (giữ `createdBy`, `resolvedBy`)** |
| 16 | Admin `/admin/complaints` | `PATCH /api/bff/admin/complaints/:id/reject` | `PATCH /admin/complaints/:id/reject` | `ADMIN` · CSRF · `fields: ["adminNote"]` · invalidate `admin.complaints`, `complaintDetail`, `activityLogs` · **`projectAdminComplaint` (giữ `createdBy`, `resolvedBy`)** |

### Siết chặt RBAC Data-Minimization tại BFF & Decoder Customer
- **`projectCustomerReview`** (`src/lib/server/bff/handler.ts`) và **`LiveCustomerReview` / `decodeCustomerReview`** (`src/features/customer-booking/liveApi.ts`): loại bỏ hoàn toàn `respondedBy` (mã người dùng nội bộ của Provider) khỏi JSON trả về cho Customer trên cả `POST /api/bff/bookings/:id/reviews` và `GET /api/bff/reviews/mine`, vẫn giữ nguyên `providerResponse` và `respondedAt`.
- **`projectCustomerComplaint`** (tách riêng khỏi **`projectAdminComplaint`**) và **`LiveCustomerComplaint` / `decodeCustomerComplaint`**: loại bỏ hoàn toàn `createdBy` và `resolvedBy` (mã người dùng nội bộ của Admin) khỏi JSON trả về cho Customer trên cả 3 route `/api/bff/bookings/:id/complaints`, `/api/bff/complaints/mine`, `/api/bff/complaints/mine/:id`, vẫn giữ đầy đủ `id`, `bookingId`, `providerId`, `reason`, `status`, `adminNote`, `resolvedAt`, `createdAt`, `updatedAt`.
- Các route Provider (`/api/bff/providers/me/reviews*`) và Admin (`/api/bff/admin/reviews*`, `/api/bff/admin/complaints*`) giữ nguyên `respondedBy`, `createdBy`, `resolvedBy` phục vụ kiểm toán quản trị.

---

## 3. Kiến trúc UI & State trên 4 Bề mặt

1. **Public `/providers/[slug]` (`src/features/public-catalog/api.ts`, `src/features/customer-provider-detail/components/PublicProviderDetail.tsx`)**:
   - Đọc danh sách đánh giá công khai qua `GET /api/reviews/provider/:providerId` không kèm cookie hay `Authorization` header.
   - Hiển thị điểm sao, nội dung nhận xét và khối phản hồi chính thức của chủ cơ sở (`providerResponse`, `respondedAt`); đồng bộ tức thì theo thao tác ẩn/khôi phục từ Admin.
2. **Customer `/bookings` (`src/features/customer-booking/liveFeedback.ts`, `liveApi.ts`, `components/LiveBookingsPage.tsx`)**:
   - Sử dụng `CustomerDialog` cùng bộ khóa mới `vi.booking.live.*` (tách hoàn toàn khỏi dữ liệu mẫu, `0` chuỗi `"Dữ liệu mô phỏng"` / `"Công cụ dữ liệu mô phỏng"` / `"Chỉ đọc"`).
   - **Đánh giá**: chỉ mở cho đơn `COMPLETED` chưa có review; validate số sao `1..5` và nhận xét; khi gặp timeout/uncertain tuyệt đối không tự gửi lại mà khóa nút gửi, hiển thị đối soát trực tiếp từ `GET /api/bff/reviews/mine` (`no-candidate-observed` / `saved`).
   - **Khiếu nại**: cho phép tạo khiếu nại theo quy tắc trạng thái đơn, chặn gửi trùng khi đang có khiếu nại `OPEN`/`IN_REVIEW`, cho phép gửi khiếu nại mới sau khi khiếu nại trước đã `RESOLVED`/`REJECTED`; chụp `preSubmitComplaintIds` trước khi gửi để phân biệt rõ bản ghi mới với khiếu nại cũ đã đóng khi đối soát uncertain; mở chi tiết khiếu nại từ `GET /api/bff/complaints/mine/:id` hiển thị trạng thái và ghi chú `adminNote`.
3. **Provider `/dashboard/reviews` (`P3-BE08` — `src/app/dashboard/reviews/page.tsx`, `src/features/provider-reviews/*`)**:
   - Được `routeAccess.ts` (`/^\/dashboard(\/|$)/`) và `proxy.ts` tự động bảo vệ cho `PROVIDER_OWNER`, giữ nguyên `Sidebar.tsx` (7 mục) và `Header.tsx`.
   - Cung cấp lọc theo số sao (`1..5`), trạng thái hiển thị (`all | visible | hidden`), trạng thái phản hồi (`all | responded | unresponded`), sắp xếp (`newest | oldest | rating_desc | rating_asc`) và phân trang ổn định theo `maxId`.
   - `ReviewResponseDialog.tsx` (`ProviderWorkspaceDialog`) hỗ trợ phản hồi **1 lần duy nhất** trên từng đánh giá hiển thị: khóa ghi theo vòng đời cơ sở khi `SUSPENDED` / chưa được duyệt (`src/features/provider-workspace/lifecycle.ts`), và khi timeout/uncertain sẽ giữ khóa theo từng `reviewId` để người dùng bấm đối soát trạng thái thực từ máy chủ (`source-observed` → `saved`) mà không bao giờ auto-retry.
   - Điều hướng liền mạch từ KPI đánh giá & cảnh báo `LOW_RATING` trên `/dashboard` (`MetricCard.tsx`, `OperationalAlerts.tsx`, `dashboardAnalytics.ts`), liên kết trên `/dashboard/profile` (`ProfileInformation.tsx`, `ProfileModulesOverview.tsx`, `ProviderProfilePage.tsx`) và deep-link thông báo `REVIEW` trong `src/features/notifications/model.ts`.
4. **Admin `/admin/reviews` & `/admin/complaints` (`src/features/admin-reviews/*`, `src/features/admin-complaints/*`, `src/features/admin-workspace/*`)**:
   - Thay thế hoàn toàn 2 trang Admin sang live trên `AdminLiveDialog` (các tệp fixture cũ được giữ nguyên để không gãy tham chiếu lịch sử, nhưng `0` trang production nào còn import chúng).
   - **`/admin/reviews`**: lọc `all | visible | hidden` + tìm kiếm cục bộ, xem chi tiết đánh giá (kèm `respondedBy` và thông tin booking), xác nhận thao tác `Ẩn đánh giá` (`PATCH .../hide`) hoặc `Khôi phục hiển thị` (`PATCH .../restore`, bodyless theo đúng hợp đồng BE — backend cập nhật `isVisible`, tính lại điểm trung bình/tổng số đánh giá của cơ sở và ghi nhật ký `REVIEW_HIDDEN` / `REVIEW_RESTORED`), khóa dòng `uncertain` + đối soát `GET /api/bff/admin/reviews/:id`.
   - **`/admin/complaints`**: lọc theo trạng thái (`OPEN`, `IN_REVIEW`, `RESOLVED`, `REJECTED`), thực hiện chuyển trạng thái `OPEN → IN_REVIEW → RESOLVED/REJECTED` (hoặc `OPEN → RESOLVED/REJECTED`) kèm `adminNote` và thông tin kiểm toán `createdBy` / `resolvedBy`, khóa dòng `uncertain` + đối soát `GET /api/bff/admin/complaints/:id`.

---

## 4. Kết quả 8 Cổng Kiểm Thử Bắt Buộc

Toàn bộ log 8 cổng cùng `Gate 2b` được lưu trong gói bằng chứng ngoài Git `QA-runtime-cum7b-20261207-01` (`gates/`):

| Cổng | Lệnh kiểm tra | Kết quả | Chi tiết xác minh |
| :-: | :-- | :-: | :-- |
| 1 | `node scripts/test-staff-admin.mjs` | **PASS** | `200/200` tests pass, `0` fail (`35` suites — gồm `adminReviews.test.tsx`, `adminComplaints.test.tsx`, `admin-workspace/liveApi.test.ts`) |
| 2 | `npm run test:account-session` | **PASS** | `105/105` tests pass, `0` fail (gồm `routeAccess.test.ts` cho `/dashboard/reviews`) |
| 2b | `test-bff-store` + `test-bff-http.mjs` (`--shared-store` PG16) | **PASS** | Đủ `16` route BFF Cụm 7B: CSRF, `private, no-store`, assert âm tính Customer (`!("respondedBy" in item)`, `!("createdBy" in item)`, `!("resolvedBy" in item)`) và assert dương tính Admin (`"createdBy" in item`, `"resolvedBy" in item`) |
| 3 | `node scripts/test-provider.mjs` | **PASS** | `128/128` tests pass, `0` fail (`12` suites — gồm `reviewLogic.test.ts`, `dashboardAnalytics.test.ts`, `provider-workspace/liveApi.test.ts`) |
| 4 | `node scripts/test-booking.mjs` | **PASS** | `59/59` tests pass, `0` fail (gồm `liveFeedback.test.ts`, `customer-booking/liveApi.test.ts` kiểm chứng decoder/BFF Customer lược bỏ ID nội bộ) |
| 5 | `node scripts/test-search.mjs` | **PASS** | `75/75` tests pass, `0` fail (gồm `catalog.test.ts` & `notifications.test.ts` deep-link `/dashboard/reviews`) |
| 6 | `npm run lint` | **PASS** | `0` lỗi, `0` cảnh báo ESLint |
| 7 | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` | **PASS** | Chạy cuối cùng sau QA: `gate7BuildId = 0slVMoLDcSKd4WqioOq7e` khớp `.next/BUILD_ID` trên đĩa (`diskBuildIdMatchesGate7 = true`) |
| 8 | `npx tsc --noEmit` + `git diff --check` + `git status` | **PASS** | `tsc = 0`, `git diff --check = 0`, tổng **`567/567` unit tests PASS** (`0` fail, `0` skipped) |

---

## 5. Kết quả QA Runtime Cô lập (`C7B-01`, `C7B-02`, `C7B-03`)

Toàn bộ kịch bản thực thi bằng `run-cum7b-qa.mjs` trên stack cô lập (container tạm `postgres:16-alpine` `pawflow-cum7b-20261207-01`, `17` migrations BE, `TZ=Asia/Ho_Chi_Minh`, BE `PawFlow-API` @ `79696cf8`, proxy TLS loopback, bản dựng Next production HTTPS `httpsQaBuildId = tZCpHhZXl-qFzQNKKITMm`):

| Ca QA | Đối tượng kiểm chứng | Số liệu thực tế (`runtime/summary.json`) | Kết quả |
| :-: | :-- | :-- | :-: |
| `C7B-01` | Luồng Review khép kín 4 bên (Customer → Public → Provider `/dashboard/reviews` → Admin Hide/Restore) + Data-Minimization | `POST /bookings/:id/reviews` `201` (`Cache-Control: private, no-store, max-age=0`, `Vary` chứa `Cookie`); Public `GET /api/reviews/provider/:id` `200` với `publicReviewApiSawAuthHeader = false`; `sidebarNavCount = 7`; Provider `POST .../response` `201`; Admin `hide` `200` (`hiddenLogCount = 1`, `providerRatingAfterHide = 0`) → `restore` `200` (`restoredLogCount = 1`, `providerRatingAfterRestore = 1`); Data-Minimization `3/3` khớp (`customerPostReviewHasRespondedBy = false`, `customerMineReviewHasRespondedBy = false`, `adminReviewDetailHasRespondedBy = true`) | **PASS** |
| `C7B-02` | Luồng Complaint khép kín (`OPEN → IN_REVIEW → RESOLVED`, sau đó Khiếu nại #2 → `REJECTED`) + Data-Minimization | Complaint #1 (`id = 1`) mở chi tiết `200`, chốt `RESOLVED` (`resolvedBy = "1"`), chặn gửi trùng khi đang mở, mở lại quyền khiếu nại sau khi đóng; Complaint #2 (`id = 2`) chốt `REJECTED`; Data-Minimization `8/8` khớp (`customer*HasCreatedBy = false`, `customer*HasResolvedBy = false`, `adminResolveHasCreatedBy = true`, `adminResolveHasResolvedBy = true`) | **PASS** |
| `C7B-03` | Khóa dòng DB Row-Lock Uncertain Reconcile, Negative RBAC, `SUSPENDED` Write-Lock & Responsive `390×844` | Khóa dòng DB tạo timeout `POST .../response` (`reviewId = 3`): `respondPostCount = 1` (không auto-retry), lần đối soát 1 `check1SourceObserved = true` giữ khóa, mở khóa DB ghi `dbSavedAfterUnlock = true`, lần đối soát 2 `check2ReconciledSaved = true`; Negative RBAC trên `/dashboard/reviews`, `/admin/reviews`, `/admin/complaints`: `leaked200Count = 0`; Provider `SUSPENDED`: `suspendedProviderReviewsLocked = true`; `5/5` bề mặt `390×844` (`public-provider-reviews`, `customer-booking-detail`, `provider-reviews`, `admin-reviews`, `admin-complaints`) đều đạt `overflowPx = 0`, `consoleErrors = 0`, `pageErrors = 0` | **PASS** |

- **Tổng kết ảnh chụp & vệ sinh runtime**: `15/15` ảnh PNG trong gói `QA-runtime-cum7b-20261207-01` có `0` chuỗi mock (`"Dữ liệu mô phỏng"`, `"Công cụ dữ liệu mô phỏng"`, `"Chỉ đọc"`), `11/11` cờ `dataMinimization` đạt đúng đặc tả, `0` lỗi console/page, `0` lỗi 5xx BE, container `postgres:16-alpine` và toàn bộ cổng kiểm thử (`5452`, `3189`, `3193`, `34689`, `34693`) đã được dọn sạch hoàn toàn.

---

## 6. Ranh giới Trung thực & Xác nhận Hoàn tất `FE-034`

- Kết hợp **Commit #3 (Cụm 7A — Live Notification Inbox & Chuông `DiscoveryHeader`)** và **Commit #4 (Cụm 7B — Live Reviews & Complaints 4 bề mặt + BFF RBAC Data-Minimization)**, hạng mục **`FE-034`** đã được hoàn tất **100%** trên nhánh `PR #32`.
- Các tệp fixture lịch sử (`AdminCollection.tsx`, `AdminDialog.tsx`, `admin-reviews/data/mock.ts`, `admin-complaints/data/mock.ts`) được giữ nguyên trên kho để tránh ảnh hưởng tham chiếu cũ nhưng không còn bất kỳ trang production nào import; phần đăng ký/thu hồi **FCM Web Push device token** trên trình duyệt vẫn thuộc phạm vi tách biệt của `FE-048` / `FE-049` như đã nêu tại `docs/FE-034-054-live-notifications-preferences-qa.md`.
