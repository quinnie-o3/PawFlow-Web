# FE-018 & FE-060 — Ma trận Kiểm kê Màn hình, Hợp đồng BFF/API & Truy vết Đầu–Cuối (`PawFlow Web ↔ PawFlow-API`)

**Phạm vi:** Đóng vai trò bảng kiểm toán chuẩn hợp nhất cho cả **`FE-018`** (UI Screen Inventory → API/DTO → Role) và **`FE-060`** (Final FE Feature `FE-001..FE-060` → BE Dependency → Test Evidence).

**Mốc kiểm kê thực tế trên đĩa:**
- **Frontend (`PawFlow-Web`):** nhánh `fix/fe-032-035-053-reconcile-cache-bigint-qa` (`PR #32`, cập nhật Cụm 11A trên nền `6751690b1dd85964efae686705f5bfdb7f8c7a33`, base `origin/dev = 1c156e2229349f25b8e65ae8b1e7600b4cbe4464`).
- **Backend (`PawFlow-API`, chỉ đọc):** nhánh `dev` (`HEAD = 79696cf8db2a4622c7586e942eb3d3e3ce67d182`, `17` migrations, `31` controllers, `121` endpoints).
- **Xác minh tự động:** Mọi bảng kiểm kê dưới đây được đối soát 1-1 tự động bằng [scripts/verify-traceability-docs.mjs](../scripts/verify-traceability-docs.mjs).

---

## Phần 1 — Kiểm kê Màn hình, Boundaries & Route Guards (`37` `page.tsx` + `4` Boundaries, `5` Shells)

### 1.1. Danh mục đầy đủ `37` tệp `page.tsx` (`35` màn hình live + `2` trang chuyển hướng / điều phối)

| STT | Tệp nguồn (`src/app/...`) | URL Route | Loại | Shell | Vai trò được phép (`routeAccess.ts`) | BFF / Public Operations chính | Trạng thái |
| :-: | :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| 1 | `src/app/page.tsx` | `/` | Smart Dispatcher → `/discover`, `/dashboard`, `/staff/bookings`, `/admin` | Root | Public (`public-other`) + Authenticated (4 roles) | Kiểm tra cookie server-side; nếu có phiên gọi `POST /api/bff/session` rồi điều hướng theo vai trò | 100% Live |
| 2 | `src/app/login/page.tsx` | `/login` | Screen | Auth (`AuthPageLayout`) | Public (Auth) | `POST /api/bff/session`, `POST /api/bff/auth/login` | 100% Live |
| 3 | `src/app/register/page.tsx` | `/register` | Screen | Auth (`AuthPageLayout`) | Public (Auth) | `POST /api/bff/session`, `POST /api/bff/auth/register` | 100% Live |
| 4 | `src/app/register/verify-email/page.tsx` | `/register/verify-email` | Screen | Auth (`AuthPageLayout`) | Public (Auth) | `POST /api/bff/auth/verify-email/resend` | 100% Live |
| 5 | `src/app/forgot-password/page.tsx` | `/forgot-password` | Screen | Root (Recovery) | Public (Auth) | `POST /api/recovery/auth/forgot-password` | 100% Live |
| 6 | `src/app/reset-password/page.tsx` | `/reset-password` | Screen | Root (Recovery) | Public (Auth) | `POST /api/recovery/auth/reset-password` | 100% Live |
| 7 | `src/app/verify-email/page.tsx` | `/verify-email` | Screen | Root (Recovery) | Public (Auth) | `POST /api/recovery/auth/verify-email` | 100% Live |
| 8 | `src/app/security/page.tsx` | `/security` | Screen | Root (4-Role Security) | Any Authenticated (4 roles) | `GET/DELETE /api/bff/auth/sessions*`, `POST /api/bff/auth/change-password`, `POST /api/bff/auth/logout-all`, `GET/PATCH /api/bff/notification-preferences`, `GET/POST/DELETE /api/bff/push-devices*` | 100% Live |
| 9 | `src/app/(customer)/(discovery)/discover/page.tsx` | `/discover` | Screen | Discovery Shell | Public + Authenticated | `GET /service-categories`, `GET /providers/public/search`, `GET /services/public/search`, `GET /api/bff/notifications/unread-count` *(khi CUSTOMER)* | 100% Live |
| 10 | `src/app/(customer)/(discovery)/providers/[providerId]/page.tsx` | `/providers/[providerId]` | Screen | Discovery Shell | Public + Authenticated | `GET /providers/public/:id`, `GET /services/public/search`, `GET /services/public/:id`, `GET /availability/public/search`, `GET /availability/public/:id`, `GET /reviews/provider/:providerId`, `GET /api/bff/pets`, `POST /api/bff/bookings` | 100% Live |
| 11 | `src/app/(customer)/(account-workspace)/account/page.tsx` | `/account` | Screen | Customer Shell | `CUSTOMER` | `GET/PATCH /api/bff/users/me`, `POST /api/bff/providers` *(tự đăng ký mở cơ sở mới + đồng bộ phiên)*, `GET/PATCH /api/bff/notification-preferences`, `GET/POST/DELETE /api/bff/push-devices*` | 100% Live |
| 12 | `src/app/(customer)/(account-workspace)/account/pets/page.tsx` | `/account/pets` | Screen | Customer Shell | `CUSTOMER` | `GET /api/bff/pet-types`, `GET/POST /api/bff/pets`, `GET/PATCH/DELETE /api/bff/pets/:id` | 100% Live |
| 13 | `src/app/(customer)/(account-workspace)/bookings/page.tsx` | `/bookings` | Screen | Customer Shell | `CUSTOMER` | `GET /api/bff/bookings/mine` | 100% Live |
| 14 | `src/app/(customer)/(account-workspace)/bookings/[bookingId]/page.tsx` | `/bookings/[bookingId]` | Screen | Customer Shell | `CUSTOMER` | `GET /api/bff/bookings/mine/:id`, `POST /api/bff/bookings/mine/:id/cancel`, `POST /api/bff/bookings/:id/reviews`, `GET /api/bff/reviews/mine`, `POST /api/bff/bookings/:id/complaints`, `GET /api/bff/complaints/mine`, `GET /api/bff/complaints/mine/:id` | 100% Live |
| 15 | `src/app/(customer)/(account-workspace)/notifications/page.tsx` | `/notifications` | Screen | Customer Shell | `CUSTOMER` | `GET /api/bff/notifications`, `GET /api/bff/notifications/unread-count`, `PATCH /api/bff/notifications/:id/read`, `PATCH /api/bff/notifications/read-all`, `GET/PATCH /api/bff/notification-preferences`, `GET/POST/DELETE /api/bff/push-devices*` | 100% Live |
| 16 | `src/app/(customer)/(account-workspace)/notifications/[notificationId]/page.tsx` | `/notifications/[notificationId]` | Screen | Customer Shell | `CUSTOMER` | `GET /api/bff/notifications/:id`, `PATCH /api/bff/notifications/:id/read` | 100% Live |
| 17 | `src/app/dashboard/page.tsx` | `/dashboard` | Screen | Provider Shell | `PROVIDER_OWNER` | `GET /api/bff/dashboard/provider`, `GET /api/bff/providers/me`, `GET /api/bff/bookings/provider`, `GET /api/bff/notifications/unread-count` | 100% Live |
| 18 | `src/app/dashboard/bookings/page.tsx` | `/dashboard/bookings` | Screen | Provider Shell | `PROVIDER_OWNER` | `GET /api/bff/bookings/provider`, `GET /api/bff/bookings/provider/:id`, `POST /api/bff/bookings/provider/:id/{confirm,reject,complete,no-show}`, `GET /api/bff/payments/provider`, `GET/PUT /api/bff/payments/provider/booking/:id` | 100% Live |
| 19 | `src/app/dashboard/availability/page.tsx` | `/dashboard/availability` | Screen | Provider Shell | `PROVIDER_OWNER` | `GET /api/bff/services/mine`, `GET/POST /api/bff/providers/working-hours`, `PATCH/DELETE /api/bff/providers/working-hours/:id`, `POST /api/bff/availability`, `GET /api/bff/availability/mine`, `GET/PATCH/DELETE /api/bff/availability/mine/:id` | 100% Live |
| 20 | `src/app/dashboard/services/page.tsx` | `/dashboard/services` | Screen | Provider Shell | `PROVIDER_OWNER` | `GET /service-categories`, `POST /api/bff/services`, `GET /api/bff/services/mine`, `GET/PATCH/DELETE /api/bff/services/mine/:id` | 100% Live |
| 21 | `src/app/dashboard/customers/page.tsx` | `/dashboard/customers` | Screen | Provider Shell | `PROVIDER_OWNER` | `GET /api/bff/bookings/provider` *(tổng hợp khách hàng từ dữ liệu lịch hẹn live; xem ghi chú `T9`)* | 100% Live |
| 22 | `src/app/dashboard/notifications/page.tsx` | `/dashboard/notifications` | Screen | Provider Shell | `PROVIDER_OWNER` | `GET /api/bff/notifications`, `GET /api/bff/notifications/unread-count`, `PATCH /api/bff/notifications/:id/read`, `PATCH /api/bff/notifications/read-all`, `GET/PATCH /api/bff/notification-preferences`, `GET/POST/DELETE /api/bff/push-devices*` | 100% Live |
| 23 | `src/app/dashboard/notifications/details/[id]/page.tsx` | `/dashboard/notifications/details/[id]` | Screen | Provider Shell | `PROVIDER_OWNER` | `GET /api/bff/notifications/:id`, `PATCH /api/bff/notifications/:id/read` | 100% Live |
| 24 | `src/app/dashboard/profile/page.tsx` | `/dashboard/profile` | Screen | Provider Shell | `PROVIDER_OWNER` | `GET/PATCH /api/bff/providers/me`, `GET /api/bff/providers/working-hours` *(chỉnh sửa thông tin văn bản + lối vào 1-click Quản lý nhân viên; xem `T8`)* | 100% Live |
| 25 | `src/app/dashboard/reviews/page.tsx` | `/dashboard/reviews` | Screen | Provider Shell | `PROVIDER_OWNER` | `GET /api/bff/providers/me/reviews`, `POST /api/bff/providers/me/reviews/:reviewId/response` | 100% Live |
| 26 | `src/app/dashboard/staff/page.tsx` | `/dashboard/staff` | Screen | Provider Shell | `PROVIDER_OWNER` | `GET/POST /api/bff/providers/staff`, `GET/PATCH/DELETE /api/bff/providers/staff/:id`, `GET /api/bff/providers/me` | 100% Live |
| 27 | `src/app/staff/page.tsx` | `/staff` | Redirect → `/staff/bookings` | Staff Shell | `PROVIDER_STAFF` | Chuyển hướng nội bộ tới `/staff/bookings` | 100% Live |
| 28 | `src/app/staff/bookings/page.tsx` | `/staff/bookings` | Screen | Staff Shell | `PROVIDER_STAFF` | `GET /api/bff/bookings/provider`, `GET /api/bff/bookings/provider/:id`, `POST /api/bff/bookings/provider/:id/{confirm,reject,complete,no-show}` *(tuyệt đối không gọi `/providers/me`)* | 100% Live |
| 29 | `src/app/staff/services/page.tsx` | `/staff/services` | Screen | Staff Shell | `PROVIDER_STAFF` | `GET /api/bff/bookings/provider`, `GET /services/public/:id`, `GET /providers/public/:id`, `GET /services/public/search` *(chỉ-đọc 100%, tuyệt đối không gọi `/providers/me` hay `/services/mine`)* | 100% Live |
| 30 | `src/app/staff/profile/page.tsx` | `/staff/profile` | Screen | Staff Shell | `PROVIDER_STAFF` | `GET/PATCH /api/bff/users/me`, `GET/DELETE /api/bff/auth/sessions*`, `POST /api/bff/auth/change-password`, `POST /api/bff/auth/logout-all`, `GET/PATCH /api/bff/notification-preferences`, `GET/POST/DELETE /api/bff/push-devices*` | 100% Live |
| 31 | `src/app/admin/page.tsx` | `/admin` | Screen | Admin Shell | `ADMIN` | `GET /api/bff/admin/statistics`, `GET /api/bff/admin/providers?status=PENDING` | 100% Live |
| 32 | `src/app/admin/providers/page.tsx` | `/admin/providers` | Screen | Admin Shell | `ADMIN` | `GET /api/bff/admin/providers`, `GET /api/bff/admin/providers/:id`, `PATCH /api/bff/admin/providers/:id/{approve,reject,suspend,reactivate}` | 100% Live |
| 33 | `src/app/admin/users/page.tsx` | `/admin/users` | Screen | Admin Shell | `ADMIN` | `GET /api/bff/admin/users`, `GET /api/bff/admin/users/:id`, `PATCH /api/bff/admin/users/:id/{suspend,reactivate}` | 100% Live |
| 34 | `src/app/admin/categories/page.tsx` | `/admin/categories` | Screen | Admin Shell | `ADMIN` | `GET/POST /api/bff/admin/service-categories`, `GET/PATCH /api/bff/admin/service-categories/:id`, `PATCH .../{activate,deactivate}`, `GET/POST /api/bff/admin/pet-types`, `GET/PATCH /api/bff/admin/pet-types/:id`, `PATCH .../{activate,deactivate}` | 100% Live |
| 35 | `src/app/admin/reviews/page.tsx` | `/admin/reviews` | Screen | Admin Shell | `ADMIN` | `GET /api/bff/admin/reviews`, `GET /api/bff/admin/reviews/:id`, `PATCH /api/bff/admin/reviews/:id/{hide,restore}` | 100% Live |
| 36 | `src/app/admin/complaints/page.tsx` | `/admin/complaints` | Screen | Admin Shell | `ADMIN` | `GET /api/bff/admin/complaints`, `GET /api/bff/admin/complaints/:id`, `PATCH /api/bff/admin/complaints/:id/{review,resolve,reject}` | 100% Live |
| 37 | `src/app/admin/activity-logs/page.tsx` | `/admin/activity-logs` | Screen | Admin Shell | `ADMIN` | `GET /api/bff/admin/activity-logs`, `GET /api/bff/admin/activity-logs/:id` | 100% Live |

### 1.2. Danh mục đầy đủ `4` Error & Not-Found Boundaries

| STT | Tệp nguồn (`src/app/...`) | Phạm vi áp dụng | Tính năng bảo mật & UX (`FE-057`, `FE-058`) |
| :-: | :-- | :-- | :-- |
| 1 | `src/app/error.tsx` | Lỗi runtime toàn cục trong RootLayout | Giao diện tiếng Việt, mã tham chiếu/digest sạch PII, nút thử lại & về trang chủ |
| 2 | `src/app/global-error.tsx` | Lỗi cấp RootLayout fallback | Bao `<html>`/`<body>`, mã tham chiếu an toàn, không lộ stack trace |
| 3 | `src/app/admin/error.tsx` | Lỗi runtime khu vực Admin (`/admin/*`) | Giữ ngữ cảnh Admin, hiển thị mã tham chiếu sạch & nút khôi phục |
| 4 | `src/app/not-found.tsx` | Mọi đường dẫn `404` | Giao diện 404 tiếng Việt, CTA chính `#410075`/`#ffffff` (>12:1 AAA) tới `/discover` & `/login` |

---

## Phần 2 — Kiểm kê Tầng BFF & Server Operations (`107` Server Operations = `104` `/api/bff/*` + `3` `/api/recovery/auth/*`)

Tất cả `104` thao tác BFF đi qua `src/app/api/bff/[...path]/route.ts` → `src/lib/server/bff/handler.ts` (`Cache-Control: private, no-store, max-age=0`, `Vary: Cookie`, CSRF guard trên non-GET gồm `POST`, `PUT`, `PATCH`, `DELETE`, `X-Request-ID` ↔ `X-Correlation-Id`); `3` thao tác khôi phục đi qua `src/app/api/recovery/auth/[operation]/route.ts` → `src/features/auth/recovery/recoveryProxy.ts`.

### 2.1. `104` Thao tác BFF (`/api/bff/*`)

| STT | Method | Đường dẫn BFF | Upstream BE Endpoint | Chính sách RBAC / Data-Minimization / Error Mapping |
| :-: | :-: | :-- | :-- | :-- |
| 1 | `POST` | `/api/bff/session` | *(BFF-local + nội bộ `GET /auth/me`, `POST /auth/refresh`)* | Bootstrap phiên opaque cookie (`__Host-pawflow-session`), trả `{ generation, user }`; `409 SESSION_BUSY` khi lease đang chạy |
| 2 | `POST` | `/api/bff/auth/login` | `POST /auth/login` | Public + CSRF + Turnstile; xoay cookie chống fixation (`002_login_rotation.sql`); `401`/`403`/`429` |
| 3 | `POST` | `/api/bff/auth/register` | `POST /auth/register` | Public + CSRF + Turnstile; whitelist `email,password,fullName,phone,turnstileToken`; trả `201` |
| 4 | `POST` | `/api/bff/auth/logout` | `POST /auth/logout` | Authenticated + CSRF + `x-bff-generation`; thu hồi BFF session + xóa cookie; `200 { revoked }` |
| 5 | `POST` | `/api/bff/auth/logout-all` | `POST /auth/logout-all` | Authenticated + CSRF; thu hồi toàn bộ BFF sessions của `user_id` + xóa cookie (`204`) |
| 6 | `GET` | `/api/bff/auth/sessions` | `GET /auth/sessions` | Authenticated; projection danh sách phiên hiện hoạt |
| 7 | `DELETE` | `/api/bff/auth/sessions/:id` | `DELETE /auth/sessions/:id` | Authenticated + CSRF + UUID check; thu hồi đồng bộ `backend_session_id` (`204`) |
| 8 | `POST` | `/api/bff/auth/change-password` | `POST /auth/change-password` | Authenticated + CSRF; `currentPassword,newPassword`; thu hồi toàn bộ BFF sessions (`204`) |
| 9 | `POST` | `/api/bff/auth/verify-email/resend` | `POST /auth/verify-email/resend` | Authenticated + CSRF; bodyless; `202`/`409`/`429` |
| 10 | `GET` | `/api/bff/users/me` | `GET /users/me` | Authenticated (4 roles); projection hồ sơ người dùng |
| 11 | `PATCH` | `/api/bff/users/me` | `PATCH /users/me` | Authenticated + CSRF; whitelist `fullName,phone` |
| 12 | `GET` | `/api/bff/pet-types` | `GET /pet-types` | Authenticated; danh sách loại thú cưng đang hoạt động |
| 13 | `GET` | `/api/bff/pets` | `GET /pets` | `CUSTOMER`; giữ `id` dạng chuỗi `BIGINT` |
| 14 | `POST` | `/api/bff/pets` | `POST /pets` | `CUSTOMER` + CSRF; whitelist `petTypeId,name,breed,birthDate,weight,healthNote` |
| 15 | `GET` | `/api/bff/pets/:id` | `GET /pets/:id` | `CUSTOMER` + `validBigIntId` |
| 16 | `PATCH` | `/api/bff/pets/:id` | `PATCH /pets/:id` | `CUSTOMER` + CSRF + `validBigIntId` |
| 17 | `DELETE` | `/api/bff/pets/:id` | `DELETE /pets/:id` | `CUSTOMER` + CSRF + `validBigIntId` |
| 18 | `POST` | `/api/bff/bookings` | `POST /bookings` | `CUSTOMER` + CSRF + `Idempotency-Key` regex + echo `Idempotent-Replayed`; `409` xung đột slot |
| 19 | `GET` | `/api/bff/bookings/mine` | `GET /bookings/mine` | `CUSTOMER`; danh sách lịch hẹn cá nhân |
| 20 | `GET` | `/api/bff/bookings/mine/:id` | `GET /bookings/mine/:id` | `CUSTOMER` + `validBigIntId` |
| 21 | `POST` | `/api/bff/bookings/mine/:id/cancel` | `POST /bookings/mine/:id/cancel` | `CUSTOMER` + CSRF + `validBigIntId`; whitelist `reason` |
| 22 | `POST` | `/api/bff/bookings/:id/reviews` | `POST /bookings/:id/reviews` | `CUSTOMER` + CSRF; `rating,comment`; **`projectCustomerReview` (cắt `respondedBy`)** |
| 23 | `GET` | `/api/bff/reviews/mine` | `GET /reviews/mine` | `CUSTOMER`; **`projectCustomerReview` (cắt `respondedBy`)** |
| 24 | `POST` | `/api/bff/bookings/:id/complaints` | `POST /bookings/:id/complaints` | `CUSTOMER` + CSRF; `reason`; **`projectCustomerComplaint` (cắt `createdBy`, `resolvedBy`)** |
| 25 | `GET` | `/api/bff/complaints/mine` | `GET /complaints/mine` | `CUSTOMER`; **`projectCustomerComplaint` (cắt `createdBy`, `resolvedBy`)** |
| 26 | `GET` | `/api/bff/complaints/mine/:id` | `GET /complaints/mine/:id` | `CUSTOMER` + `validBigIntId`; **`projectCustomerComplaint` (cắt `createdBy`, `resolvedBy`)** |
| 27 | `GET` | `/api/bff/providers/me/reviews` | `GET /providers/me/reviews` | `PROVIDER_OWNER`; validate query `page,limit,rating,visibility,responded,sort,maxId`; giữ `respondedBy` |
| 28 | `POST` | `/api/bff/providers/me/reviews/:reviewId/response` | `POST /providers/me/reviews/:reviewId/response` | `PROVIDER_OWNER` + CSRF + `validBigIntId`; `text`; phản hồi 1 lần duy nhất |
| 29 | `GET` | `/api/bff/providers/me` | `GET /providers/me` | `PROVIDER_OWNER` (`PROVIDER_STAFF` nhận `403`) |
| 30 | `PATCH` | `/api/bff/providers/me` | `PATCH /providers/me` | `PROVIDER_OWNER` + CSRF; `businessName,address,phone,description` |
| 31 | `GET` | `/api/bff/providers/working-hours` | `GET /providers/working-hours` | `PROVIDER_OWNER` |
| 32 | `POST` | `/api/bff/providers/working-hours` | `POST /providers/working-hours` | `PROVIDER_OWNER` + CSRF; `dayOfWeek,startTime,endTime,isActive` |
| 33 | `PATCH` | `/api/bff/providers/working-hours/:id` | `PATCH /providers/working-hours/:id` | `PROVIDER_OWNER` + CSRF + `validBigIntId` |
| 34 | `DELETE` | `/api/bff/providers/working-hours/:id` | `DELETE /providers/working-hours/:id` | `PROVIDER_OWNER` + CSRF + `validBigIntId`; `204` |
| 35 | `POST` | `/api/bff/services` | `POST /services` | `PROVIDER_OWNER` + CSRF; `categoryId,name,price,durationMinutes,description` |
| 36 | `GET` | `/api/bff/services/mine` | `GET /services/mine` | `PROVIDER_OWNER` (`PROVIDER_STAFF` nhận `403`) |
| 37 | `GET` | `/api/bff/services/mine/:id` | `GET /services/mine/:id` | `PROVIDER_OWNER` + `validBigIntId` |
| 38 | `PATCH` | `/api/bff/services/mine/:id` | `PATCH /services/mine/:id` | `PROVIDER_OWNER` + CSRF + `validBigIntId`; `categoryId,name,price,durationMinutes,description,status` |
| 39 | `DELETE` | `/api/bff/services/mine/:id` | `DELETE /services/mine/:id` | `PROVIDER_OWNER` + CSRF + `validBigIntId`; `204` |
| 40 | `POST` | `/api/bff/availability` | `POST /availability` | `PROVIDER_OWNER` + CSRF; `serviceId,slotDate,startTime,endTime,capacity` |
| 41 | `GET` | `/api/bff/availability/mine` | `GET /availability/mine` | `PROVIDER_OWNER` |
| 42 | `GET` | `/api/bff/availability/mine/:id` | `GET /availability/mine/:id` | `PROVIDER_OWNER` + `validBigIntId` |
| 43 | `PATCH` | `/api/bff/availability/mine/:id` | `PATCH /availability/mine/:id` | `PROVIDER_OWNER` + CSRF + `validBigIntId` |
| 44 | `DELETE` | `/api/bff/availability/mine/:id` | `DELETE /availability/mine/:id` | `PROVIDER_OWNER` + CSRF + `validBigIntId`; `204` |
| 45 | `GET` | `/api/bff/bookings/provider` | `GET /bookings/provider` | `PROVIDER_OWNER` & `PROVIDER_STAFF` |
| 46 | `GET` | `/api/bff/bookings/provider/:id` | `GET /bookings/provider/:id` | `PROVIDER_OWNER` & `PROVIDER_STAFF` + `validBigIntId` |
| 47 | `POST` | `/api/bff/bookings/provider/:id/confirm` | `POST /bookings/provider/:id/confirm` | `PROVIDER_OWNER` & `PROVIDER_STAFF` + CSRF + `validBigIntId` |
| 48 | `POST` | `/api/bff/bookings/provider/:id/reject` | `POST /bookings/provider/:id/reject` | `PROVIDER_OWNER` & `PROVIDER_STAFF` + CSRF; `reason` |
| 49 | `POST` | `/api/bff/bookings/provider/:id/complete` | `POST /bookings/provider/:id/complete` | `PROVIDER_OWNER` & `PROVIDER_STAFF` + CSRF + `validBigIntId` |
| 50 | `POST` | `/api/bff/bookings/provider/:id/no-show` | `POST /bookings/provider/:id/no-show` | `PROVIDER_OWNER` & `PROVIDER_STAFF` + CSRF; `reason` |
| 51 | `GET` | `/api/bff/dashboard/provider` | `GET /dashboard/provider` | `PROVIDER_OWNER`; kiểm chặt `?from=YYYY-MM-DD&to=YYYY-MM-DD` (`400 INVALID_DATE_RANGE`) |
| 52 | `GET` | `/api/bff/admin/statistics` | `GET /admin/statistics` | `ADMIN`; cấm query params |
| 53 | `GET` | `/api/bff/admin/providers` | `GET /admin/providers` | `ADMIN`; validate `?status=PENDING\|APPROVED\|REJECTED\|SUSPENDED` |
| 54 | `GET` | `/api/bff/admin/providers/:id` | `GET /admin/providers/:id` | `ADMIN` + `validBigIntId` |
| 55 | `PATCH` | `/api/bff/admin/providers/:id/approve` | `PATCH /admin/providers/:id/approve` | `ADMIN` + CSRF + bodyless + audit `X-Request-ID` |
| 56 | `PATCH` | `/api/bff/admin/providers/:id/reject` | `PATCH /admin/providers/:id/reject` | `ADMIN` + CSRF + bodyless + audit `X-Request-ID` |
| 57 | `PATCH` | `/api/bff/admin/providers/:id/suspend` | `PATCH /admin/providers/:id/suspend` | `ADMIN` + CSRF + bodyless + audit `X-Request-ID` |
| 58 | `PATCH` | `/api/bff/admin/providers/:id/reactivate` | `PATCH /admin/providers/:id/reactivate` | `ADMIN` + CSRF + bodyless + audit `X-Request-ID` |
| 59 | `GET` | `/api/bff/admin/users` | `GET /admin/users` | `ADMIN`; validate `?role` & `?status` |
| 60 | `GET` | `/api/bff/admin/users/:id` | `GET /admin/users/:id` | `ADMIN` + `validBigIntId` |
| 61 | `PATCH` | `/api/bff/admin/users/:id/suspend` | `PATCH /admin/users/:id/suspend` | `ADMIN` + CSRF + bodyless + audit `X-Request-ID` |
| 62 | `PATCH` | `/api/bff/admin/users/:id/reactivate` | `PATCH /admin/users/:id/reactivate` | `ADMIN` + CSRF + bodyless + audit `X-Request-ID` |
| 63 | `GET` | `/api/bff/admin/service-categories` | `GET /admin/service-categories` | `ADMIN`; validate `?status=ACTIVE\|INACTIVE` |
| 64 | `POST` | `/api/bff/admin/service-categories` | `POST /admin/service-categories` | `ADMIN` + CSRF; `name,description` + audit `X-Request-ID` |
| 65 | `GET` | `/api/bff/admin/service-categories/:id` | `GET /admin/service-categories/:id` | `ADMIN` + `validBigIntId` |
| 66 | `PATCH` | `/api/bff/admin/service-categories/:id` | `PATCH /admin/service-categories/:id` | `ADMIN` + CSRF; `name,description` + audit `X-Request-ID` |
| 67 | `PATCH` | `/api/bff/admin/service-categories/:id/activate` | `PATCH /admin/service-categories/:id/activate` | `ADMIN` + CSRF + bodyless + audit `X-Request-ID` |
| 68 | `PATCH` | `/api/bff/admin/service-categories/:id/deactivate` | `PATCH /admin/service-categories/:id/deactivate` | `ADMIN` + CSRF + bodyless + audit `X-Request-ID` |
| 69 | `GET` | `/api/bff/admin/pet-types` | `GET /admin/pet-types` | `ADMIN`; validate `?status=ACTIVE\|INACTIVE` |
| 70 | `POST` | `/api/bff/admin/pet-types` | `POST /admin/pet-types` | `ADMIN` + CSRF; `name` + audit `X-Request-ID` |
| 71 | `GET` | `/api/bff/admin/pet-types/:id` | `GET /admin/pet-types/:id` | `ADMIN` + `validBigIntId` |
| 72 | `PATCH` | `/api/bff/admin/pet-types/:id` | `PATCH /admin/pet-types/:id` | `ADMIN` + CSRF; `name` + audit `X-Request-ID` |
| 73 | `PATCH` | `/api/bff/admin/pet-types/:id/activate` | `PATCH /admin/pet-types/:id/activate` | `ADMIN` + CSRF + bodyless + audit `X-Request-ID` |
| 74 | `PATCH` | `/api/bff/admin/pet-types/:id/deactivate` | `PATCH /admin/pet-types/:id/deactivate` | `ADMIN` + CSRF + bodyless + audit `X-Request-ID` |
| 75 | `GET` | `/api/bff/admin/activity-logs` | `GET /admin/activity-logs` | `ADMIN`; validate `action,targetType,targetId,adminId,from,to,page,limit` |
| 76 | `GET` | `/api/bff/admin/activity-logs/:id` | `GET /admin/activity-logs/:id` | `ADMIN` + `validBigIntId` |
| 77 | `GET` | `/api/bff/admin/reviews` | `GET /admin/reviews` | `ADMIN`; `projectAdminReview` (giữ `respondedBy`) |
| 78 | `GET` | `/api/bff/admin/reviews/:id` | `GET /admin/reviews/:id` | `ADMIN` + `validBigIntId`; giữ `respondedBy` |
| 79 | `PATCH` | `/api/bff/admin/reviews/:id/hide` | `PATCH /admin/reviews/:id/hide` | `ADMIN` + CSRF + bodyless + audit `X-Request-ID` |
| 80 | `PATCH` | `/api/bff/admin/reviews/:id/restore` | `PATCH /admin/reviews/:id/restore` | `ADMIN` + CSRF + bodyless + audit `X-Request-ID` |
| 81 | `GET` | `/api/bff/admin/complaints` | `GET /admin/complaints` | `ADMIN`; `?status=OPEN\|IN_REVIEW\|RESOLVED\|REJECTED`; `projectAdminComplaint` (giữ `createdBy,resolvedBy`) |
| 82 | `GET` | `/api/bff/admin/complaints/:id` | `GET /admin/complaints/:id` | `ADMIN` + `validBigIntId`; giữ `createdBy,resolvedBy` |
| 83 | `PATCH` | `/api/bff/admin/complaints/:id/review` | `PATCH /admin/complaints/:id/review` | `ADMIN` + CSRF + optional `adminNote` + audit `X-Request-ID` |
| 84 | `PATCH` | `/api/bff/admin/complaints/:id/resolve` | `PATCH /admin/complaints/:id/resolve` | `ADMIN` + CSRF + optional `adminNote` + audit `X-Request-ID` |
| 85 | `PATCH` | `/api/bff/admin/complaints/:id/reject` | `PATCH /admin/complaints/:id/reject` | `ADMIN` + CSRF + optional `adminNote` + audit `X-Request-ID` |
| 86 | `GET` | `/api/bff/notifications` | `GET /notifications` | Authenticated; validate `page,limit,status,maxId`; tước bỏ `recipientUserId,eventKey` |
| 87 | `GET` | `/api/bff/notifications/unread-count` | `GET /notifications/unread-count` | Authenticated; cấm query params |
| 88 | `PATCH` | `/api/bff/notifications/read-all` | `PATCH /notifications/read-all` | Authenticated + CSRF; optional `{ upToId }` (`validBigIntId`) |
| 89 | `GET` | `/api/bff/notifications/:id` | `GET /notifications/:id` | Authenticated + `validBigIntId` |
| 90 | `PATCH` | `/api/bff/notifications/:id/read` | `PATCH /notifications/:id/read` | Authenticated + CSRF + bodyless + `validBigIntId` |
| 91 | `GET` | `/api/bff/notification-preferences` | `GET /notification-preferences` | Authenticated (4 roles); cấm query params |
| 92 | `PATCH` | `/api/bff/notification-preferences` | `PATCH /notification-preferences` | Authenticated + CSRF; strict boolean `pushEnabled` |
| 93 | `GET` | `/api/bff/push-devices` | `GET /push-devices` | Authenticated (4 roles); `405` sai method; projection 7 khóa (không trả token/hash) |
| 94 | `POST` | `/api/bff/push-devices` | `POST /push-devices` | Authenticated + CSRF; `registrationKind,registrationValue,platform`; bảo toàn `409 REGISTRATION_TRANSFERRED` |
| 95 | `DELETE` | `/api/bff/push-devices/:id` | `DELETE /push-devices/:id` | Authenticated + CSRF + bodyless + `validBigIntId`; `204` |
| 96 | `POST` | `/api/bff/providers` | `POST /providers` | `CUSTOMER` + CSRF; whitelist `businessName,address,phone,description`; `projectProvider` giữ `BIGINT` string; map `409 PROVIDER_ALREADY_EXISTS` |
| 97 | `GET` | `/api/bff/providers/staff` | `GET /providers/staff` | `PROVIDER_OWNER`; `projectProviderStaff` 7 khóa giữ `BIGINT` string |
| 98 | `POST` | `/api/bff/providers/staff` | `POST /providers/staff` | `PROVIDER_OWNER` + CSRF; strict `userId` (`validBigIntId`) + `position`; map `STAFF_*` |
| 99 | `GET` | `/api/bff/providers/staff/:id` | `GET /providers/staff/:id` | `PROVIDER_OWNER` + `validBigIntId`; map `404 STAFF_NOT_FOUND` |
| 100 | `PATCH` | `/api/bff/providers/staff/:id` | `PATCH /providers/staff/:id` | `PROVIDER_OWNER` + CSRF + `validBigIntId`; whitelist `position,status` |
| 101 | `DELETE` | `/api/bff/providers/staff/:id` | `DELETE /providers/staff/:id` | `PROVIDER_OWNER` + CSRF + bodyless + `validBigIntId`; soft-deactivate `204` |
| 102 | `GET` | `/api/bff/payments/provider` | `GET /payments/provider` | `PROVIDER_OWNER`; `projectPayment` giữ `BIGINT` (`id,bookingId,amount`) dạng string |
| 103 | `GET` | `/api/bff/payments/provider/booking/:id` | `GET /payments/provider/booking/:id` | `PROVIDER_OWNER` + `validBigIntId`; map `404 PAYMENT_NOT_FOUND` |
| 104 | `PUT` | `/api/bff/payments/provider/booking/:id` | `PUT /payments/provider/booking/:id` | `PROVIDER_OWNER` + CSRF (`PUT`) + `validBigIntId`; strict `paymentStatus,method`; map `409 PAYMENT_BOOKING_NOT_COMPLETED` & `PAYMENT_DUPLICATE` |

### 2.2. `3` Thao tác Recovery Proxy (`/api/recovery/auth/*`)

| STT | Method | Đường dẫn Next.js | Upstream BE Endpoint | Chính sách bảo mật (`recoveryProxy.ts`) |
| :-: | :-: | :-- | :-- | :-- |
| 105 | `POST` | `/api/recovery/auth/forgot-password` | `POST /auth/forgot-password` | Public + CSRF + Turnstile; `email,turnstileToken`; phản hồi sanitize tránh dò tài khoản; `X-Correlation-Id` |
| 106 | `POST` | `/api/recovery/auth/reset-password` | `POST /auth/reset-password` | Public + CSRF + Turnstile; `token,newPassword,turnstileToken`; `204`/`400`/`403`/`429` |
| 107 | `POST` | `/api/recovery/auth/verify-email` | `POST /auth/verify-email` | Public + CSRF; `token`; phản hồi sanitize + `Cache-Control: no-store` |

---

## Phần 3 — Đối soát Độ phủ `121` BE OpenAPI Endpoints (`PawFlow-API @ 79696cf8`)

### 3.1. Tổng hợp độ phủ thực tế

| Nhóm tiêu thụ | Số lượng | Tỷ lệ | Chi tiết |
| :-- | :-: | :-: | :-- |
| **BFF Proxy (`/api/bff/*`)** | **103** | 85.1% | 104 BFF server ops trừ `POST /api/bff/session` (BFF-local) |
| **BFF Internal (`handler.ts`)** | **2** | 1.7% | `GET /auth/me`, `POST /auth/refresh` (gọi nội bộ trong `session`, `login`, `register`, `access()`, `logout`) |
| **Recovery Proxy (`/api/recovery/auth/*`)** | **3** | 2.5% | `POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /auth/verify-email` |
| **Browser-Direct Public (`public-catalog/api.ts`, `customer-booking/liveApi.ts`, `staff-services/staffServicesLogic.ts`)** | **8** | 6.6% | `GET /service-categories`, `GET /providers/public/search`, `GET /providers/public/:id`, `GET /services/public/search`, `GET /services/public/:id`, `GET /availability/public/search`, `GET /availability/public/:id`, `GET /reviews/provider/:providerId` |
| **Tổng BE Endpoints FE tiêu thụ live** | **116 / 121** | **95.9%** | Đã nối live và kiểm chứng trên PG16 + `PawFlow-API` |
| **BE Endpoints chưa tiêu thụ trực tiếp trên UI** | **5 / 121** | **4.1%** | Công bố minh bạch toàn bộ bên dưới (chỉ còn 3 operational probes + 2 legacy non-paginated routes) |
| **Tổng BE OpenAPI Endpoints (`31` controllers)** | **121** | **100.0%** | Khớp 100% mã nguồn `PawFlow-API @ 79696cf8` |

> **Ghi chú đối soát với tài liệu cũ bên kho Backend (`PawFlow-API/docs/phase3/p3-be12-fe-be-traceability.md`):** Tài liệu `p3-be12-fe-be-traceability.md` bên kho `PawFlow-API` được sinh vào mốc cũ khi FE mới ở nhánh `dev @ b70d18b` (`FE-015`, chỉ có 2 lời gọi login/register chưa kiểm định). Kho `PawFlow-API` đang khóa chỉ đọc nên tài liệu bên BE chưa cập nhật lại; tài liệu `FE-018/FE-060` này là nguồn sự thật mới nhất phản ánh đúng `116/121 (95.9%)` tích hợp live trên `PR #32` (sau Cụm 11A).

### 3.2. Danh mục tường minh `10` Endpoints tiêu thụ ngoài BFF Proxy (`2` BFF Internal + `8` Browser-Direct Public)

*(Cùng với `103` BE endpoints tại §2.1 và `3` BE endpoints tại §2.2 tạo đủ `116/121` endpoints live.)*

| Nhóm | Method | BE Endpoint | Nơi tiêu thụ phía FE |
| :-- | :-: | :-- | :-- |
| BFF Internal | `GET` | `/auth/me` | `src/lib/server/bff/handler.ts` (`session`, `login`, `register`, `access()`) |
| BFF Internal | `POST` | `/auth/refresh` | `src/lib/server/bff/handler.ts` (`access()`, `logout`) |
| Browser-Direct Public | `GET` | `/service-categories` | `src/features/public-catalog/api.ts`, `src/features/provider-services/useProviderServices.ts` |
| Browser-Direct Public | `GET` | `/providers/public/search` | `src/features/public-catalog/api.ts` (`/discover`) |
| Browser-Direct Public | `GET` | `/providers/public/:id` | `src/features/public-catalog/api.ts` (`/providers/[providerId]`), `src/features/staff-services/staffServicesLogic.ts` (`/staff/services`) |
| Browser-Direct Public | `GET` | `/services/public/search` | `src/features/public-catalog/api.ts` (`/discover`, `/providers/[providerId]`), `src/features/staff-services/staffServicesLogic.ts` (`/staff/services`) |
| Browser-Direct Public | `GET` | `/services/public/:id` | `src/features/public-catalog/api.ts` (`/providers/[providerId]`), `src/features/staff-services/staffServicesLogic.ts` (`/staff/services`) |
| Browser-Direct Public | `GET` | `/availability/public/search` | `src/features/public-catalog/api.ts` (`/providers/[providerId]`) |
| Browser-Direct Public | `GET` | `/availability/public/:id` | `src/features/customer-booking/liveApi.ts` (xác thực slot thời gian thực trước khi đặt) |
| Browser-Direct Public | `GET` | `/reviews/provider/:providerId` | `src/features/public-catalog/api.ts` (`/providers/[providerId]`, không gửi credential) |

### 3.3. Công bố minh bạch toàn bộ `5/121` BE Endpoints chưa tiêu thụ trực tiếp trên UI

| STT | Method | BE Endpoint | Controller nguồn (`PawFlow-API`) | Phân loại | Lý do minh bạch |
| :-: | :-: | :-- | :-- | :-- | :-- |
| 1 | `GET` | `/` | `src/app.controller.ts` | `FE-041` | Endpoint kiểm tra sống nền (operational probe / deploy smoke), không phục vụ trình duyệt người dùng. |
| 2 | `GET` | `/health/live` | `src/health/health.controller.ts` | `FE-041` | Liveness probe cho hạ tầng staging/production (Runbook `FE-059` §2.1), không gọi từ trình duyệt. |
| 3 | `GET` | `/health/ready` | `src/health/health.controller.ts` | `FE-041` | Readiness probe kiểm tra DB + `17` migrations trước khi mở traffic (`FE-041` / `FE-059`). |
| 4 | `GET` | `/services/public` | `src/services/public-services.controller.ts` | `date-exception` | Danh sách public không phân trang kế thừa; FE tiêu thụ phiên bản chuẩn có phân trang/lọc `GET /services/public/search` (`FE-029`/`FE-051`). |
| 5 | `GET` | `/availability/public` | `src/availability/public-availability.controller.ts` | `date-exception` | Danh sách slot public không phân trang kế thừa; FE tiêu thụ `GET /availability/public/search` (kèm ngày `Asia/Ho_Chi_Minh`) và `GET /availability/public/:id`. |

*(Ghi chú bổ sung về `T7–T9` và `Y2` đã thống nhất giữa FE & BE: `T7` `upcomingBooking` không có reminder job phía BE; `T8` tải ảnh logo/cover hồ sơ cơ sở chưa có upload endpoint phía BE; `T9` màn hình `/dashboard/customers` được FE tổng hợp live từ `GET /bookings/provider`; `Y2` mốc cắt ngày báo cáo trong `PawFlow-API/src/dashboard/dashboard.service.ts` dùng UTC `00:00Z` thay vì `+07:00` và được ghi nhận minh bạch do BE đang khóa.)*

---

## Phần 4 — Ma trận Truy vết Đầu–Cuối `FE-001 → FE-060` (Feature → BE Dependency → Test Evidence → PR & Trạng thái)

Tổng nền kiểm thử tự động hiện tại trên `PR #32`: **`623/623` unit tests PASS** (`Gate 1: 204`, `Gate 2: 111`, `Gate 3: 136`, `Gate 4: 59`, `Gate 5: 113`), **`Gate 2b` PG16 shared-store PASS**, **`scripts/e2e-4roles-smoke.mjs` (`S01..S09`) PASS**, **`scripts/verify-traceability-docs.mjs` PASS**.

| ID | Phase | Hạng mục FE | Phụ thuộc BE | Test Suites & Kiểm chứng | Tài liệu Bằng chứng (`docs/`) | PR / Trạng thái & Phần chờ |
| :-: | :-: | :-- | :-- | :-- | :-- | :-- |
| `FE-001` | P0 | Audit Figma, route & screen inventory | — | Gate 6, 7, 8 | [docs/PAWFLOW_RULES.md](PAWFLOW_RULES.md) | Merged (`dev`) — Hoàn tất |
| `FE-002` | P0 | Design tokens, fonts, `globals.css` | — | Gate 5 (`accessibility.test.tsx`), Gate 6–8 | [docs/FE-015-016-017-dashboard-qa.md](FE-015-016-017-dashboard-qa.md) | Merged (`dev`) + nâng cấp WCAG ở `PR #32` |
| `FE-003` | P0 | Shared Dashboard Header (`68px`) | — | Gate 3, Gate 5, E2E | [docs/FE-015-provider-navigation.md](FE-015-provider-navigation.md) | Merged (`dev`) — Hoàn tất |
| `FE-004` | P0 | Shared Dashboard Sidebar (`285px`/`80px`) | — | Gate 3, Gate 5, E2E | [docs/FE-015-provider-navigation.md](FE-015-provider-navigation.md) | Merged (`dev`) — Hoàn tất |
| `FE-005` | P0 | Dashboard Shell/Layout & responsive | — | Gate 3, Gate 5, `FE-037` | [docs/FE-015-016-017-dashboard-qa.md](FE-015-016-017-dashboard-qa.md) | Merged (`dev`) — Hoàn tất |
| `FE-006` | P0 | Provider — Tổng quan (`/dashboard`) | P2 Dashboard API | Gate 3 (`test-provider.mjs`) | [docs/FE-032-provider-step3.md](FE-032-provider-step3.md) | Merged (`dev`) — Hoàn tất |
| `FE-007` | P0 | Provider — Lịch hẹn (`/dashboard/bookings`) | P2 Provider Bookings | Gate 3, E2E `S04` | [docs/FE-007-provider-bookings.md](FE-007-provider-bookings.md) | Merged (`dev`) — Hoàn tất |
| `FE-008` | P0 | Provider — Lịch khả dụng (`/dashboard/availability`) | P2 Availability & Hours | Gate 3, E2E `S04` | [docs/FE-008-provider-availability.md](FE-008-provider-availability.md) | Merged (`dev`) — Hoàn tất |
| `FE-009` | P0 | Provider — Dịch vụ (`/dashboard/services`) | P2 Services API | Gate 3, E2E `S04` | [docs/FE-009-provider-services.md](FE-009-provider-services.md) | Merged (`dev`) — Hoàn tất |
| `FE-010` | P0 | Provider — Khách hàng (`/dashboard/customers`) | P2 Bookings (`T9`) | Gate 3 | [docs/FE-010-provider-customers.md](FE-010-provider-customers.md) | Merged (`dev`) — Hoàn tất (live derived) |
| `FE-011` | P0 | Provider — Thông báo (`/dashboard/notifications`) | P3 Notifications | Gate 3, Gate 5, E2E `S06` | [docs/FE-011-provider-notifications.md](FE-011-provider-notifications.md) | Merged (`dev`) + nối live ở `PR #32` |
| `FE-012` | P0 | Provider — Hồ sơ cơ sở (`/dashboard/profile`) | P2 Providers API (`T8`) | Gate 3 | [docs/FE-012-provider-profile.md](FE-012-provider-profile.md) | Merged (`dev`) — Hoàn tất |
| `FE-013` | P0 | Admin Dashboard UI (`/admin/*`) | P2/P3 Admin APIs | Gate 1 (`test-staff-admin.mjs`) | [docs/FE-013-admin-dashboard.md](FE-013-admin-dashboard.md) | Merged (`dev`) + nối live `PR #27..#32` |
| `FE-014` | P0 | Staff Dashboard UI (`/staff/bookings`) | P2 Staff Bookings | Gate 1, E2E `S05` | [docs/FE-014-staff-bookings.md](FE-014-staff-bookings.md) | Merged (`dev`) + nối live `PR #27` |
| `FE-015` | P0 | Responsive Dashboard QA & Navigation | — | Gate 1–5, `FE-037` | [docs/FE-015-016-017-dashboard-qa.md](FE-015-016-017-dashboard-qa.md) | Merged (`dev`) — Hoàn tất |
| `FE-016` | P0 | Visual QA dashboard & tokens | — | Gate 5, `FE-038` | [docs/FE-015-016-017-dashboard-qa.md](FE-015-016-017-dashboard-qa.md) | Merged (`dev`) — Hoàn tất |
| `FE-017` | P0 | Dashboard regression, build/lint & merge | — | Gate 6, 7, 8 | [docs/FE-015-016-017-dashboard-qa.md](FE-015-016-017-dashboard-qa.md) | Merged (`dev`) — Hoàn tất |
| `FE-018` | P1 | FE/BE audit: screen inventory, API contract, roles | P1–P3 OpenAPI (`121` routes) | `scripts/verify-traceability-docs.mjs` | [docs/FE-018-060-screen-contract-traceability-matrix.md](FE-018-060-screen-contract-traceability-matrix.md) | Hoàn tất đồng bộ tại `PR #32` (Cụm 10) |
| `FE-019` | P1 | Auth UI (login/register/verify/forgot/reset) | P1/P3 Auth + Turnstile | Gate 2 (`test-account-session.mjs`), E2E `S02` | [docs/P3-FE-turnstile.md](P3-FE-turnstile.md) | Merged (`dev`) — Hoàn tất |
| `FE-020` | P1 | Discovery/search UI + debounce/URL state | P2 Public Search | Gate 5 (`test-search.mjs`), E2E `S01` | [docs/FE-020-021-discovery-detail.md](FE-020-021-discovery-detail.md) | Merged (`dev`) — Hoàn tất |
| `FE-021` | P1 | Provider/service detail UI + availability | P2 Public Catalog | Gate 5, E2E `S01` | [docs/FE-020-021-qa.md](FE-020-021-qa.md) | Merged (`dev`) — Hoàn tất |
| `FE-022` | P1 | Booking UI + duplicate-submit guard | P2 Bookings & Slots | Gate 4 (`test-booking.mjs`), E2E `S03` | [docs/FE-022-024-customer-bookings.md](FE-022-024-customer-bookings.md) | Merged (`dev`) — Hoàn tất |
| `FE-023` | P1 | Account/Pet UI + security settings | P2 Users & Pets | Gate 2, E2E `S02` | [docs/FE-023-customer-account-pets.md](FE-023-customer-account-pets.md) | Merged (`dev`) — Hoàn tất |
| `FE-024` | P1 | Booking history/detail + review/complaint UI | P2/P3 Feedback APIs | Gate 4, E2E `S07` | [docs/FE-022-024-booking-qa.md](FE-022-024-booking-qa.md) | Merged (`dev`) + live feedback `PR #32` |
| `FE-025` | P1 | Shared notification UI + async/error feedback | P3 Notifications | Gate 5, E2E `S06` | [docs/FE-025-026-027-shared-ui-api-foundation.md](FE-025-026-027-shared-ui-api-foundation.md) | Merged (`dev`) — Hoàn tất |
| `FE-026` | P2 | Non-dashboard responsive/keyboard regression | — | Gate 5, `FE-037`, `FE-038` | [docs/FE-026-customer-ui-regression.md](FE-026-customer-ui-regression.md) | Merged (`dev`) — Hoàn tất |
| `FE-027` | P1 | FE architecture: typed API client, guards, cache, env | P1–P3 Contracts | Gate 2 (`foundation.test.ts`), Gate 2b | [docs/FE-025-026-027-shared-ui-api-foundation.md](FE-025-026-027-shared-ui-api-foundation.md) | Merged (`dev`) — Hoàn tất |
| `FE-028` | P2 | Auth API + BFF session lifecycle + anti-bot | P1/P3 Auth & Turnstile | Gate 2, Gate 2b (PG16), E2E `S02`/`S09` | [docs/FE-028-031-046-047-account-session-step3.md](FE-028-031-046-047-account-session-step3.md) | Core xong (`dev`); chờ diễn tập Turnstile cloud thật (`FE-041`) |
| `FE-029` | P2 | Search API integration + query UX | P2 Public Search | Gate 5 (`test-search.mjs`), E2E `S01` | [docs/FE-029-051-search-step3.md](FE-029-051-search-step3.md) | Merged (`dev`) — Hoàn tất |
| `FE-030` | P2 | Booking & availability API + conflict UX | P2 Bookings & Concurrency | Gate 4 (`test-booking.mjs`), E2E `S03` | [docs/FE-030-052-booking-step3.md](FE-030-052-booking-step3.md) | Merged (`dev`) — Hoàn tất |
| `FE-031` | P2 | Profile & Pet API integration + ownership | P2 Users & Pets | Gate 2, E2E `S02` | [docs/FE-028-031-046-047-account-session-step3.md](FE-028-031-046-047-account-session-step3.md) | Merged (`dev`) — Hoàn tất |
| `FE-032` | P2 | Provider dashboard live APIs + mutations | P2 Provider APIs | Gate 3 (`136` tests), E2E `S04` | [docs/FE-032-provider-step3.md](FE-032-provider-step3.md) · [docs/FE-032-035-053-reconcile-cache-bigint-qa.md](FE-032-035-053-reconcile-cache-bigint-qa.md) | `PR #26`, `PR #29`, `PR #32` — Hoàn tất (`Y2` ghi nhận minh bạch) |
| `FE-033` | P2 | Staff/Admin live dashboards + RBAC/account-state | P2 Staff/Admin APIs (`BE P2-10`) | Gate 1 (`204` tests), E2E `S05`/`S08` | [docs/FE-033-053-sp01-sp02-uncertain-recovery-qa.md](FE-033-053-sp01-sp02-uncertain-recovery-qa.md) | `PR #27`, `PR #29`, `PR #32` — Core xong; chờ chốt biên giờ/lý do Staff/Owner (`BE P2-10`) |
| `FE-034` | P3 | Live Notification Inbox + Reviews & Complaints | P3-BE04, P3-BE08 | Gate 1, 2b, 3, 4, 5, E2E `S06`/`S07`/`S08` | [docs/FE-034-054-live-notifications-preferences-qa.md](FE-034-054-live-notifications-preferences-qa.md) · [docs/FE-034-live-reviews-complaints-qa.md](FE-034-live-reviews-complaints-qa.md) | `PR #32` (Cụm 7A + 7B) — Hoàn tất 100% |
| `FE-035` | P2 | Contract/integration QA (auth, booking, search, dashboards) | P2 Full API (`BE P2-10`) | Gate 1–8 + Gate 2b, E2E `S01..S09` | [docs/FE-035-053-runtime-qa-handover.md](FE-035-053-runtime-qa-handover.md) · [docs/FE-032-035-053-reconcile-cache-bigint-qa.md](FE-032-035-053-reconcile-cache-bigint-qa.md) | `PR #28`, `PR #32` — Xong cục bộ; biên `BE P2-10` chờ BE |
| `FE-036` | P3 | Automated 4-role E2E + negative RBAC | P1–P3 Full BE (`121` routes) | `scripts/e2e-4roles-smoke.mjs` (`S01..S09`) | `PR #32` (Cụm 10 — script + gói QA PG16 cô lập) | `PR #32` (Cụm 10) — Hoàn tất cục bộ trên PG16 |
| `FE-037` | P3 | Cross-browser / responsive / push fallback QA | P3 Push & Responsive | 3-browser QA (`Chromium`/`WebKit`/`Firefox`) | [docs/FE-037-cross-browser-responsive-qa.md](FE-037-cross-browser-responsive-qa.md) · [docs/FE-037-039-059-dedup-login-runbook-qa.md](FE-037-039-059-dedup-login-runbook-qa.md) | `PR #31`, `PR #32` — Hoàn tất |
| `FE-038` | P3 | Accessibility WCAG 2.1 AA (5 Shells, ARIA, dialogs) | — | Gate 5 (`accessibility.test.tsx`), 3-browser QA | [docs/FE-038-accessibility-qa.md](FE-038-accessibility-qa.md) | `PR #32` (Cụm 9B) — Hoàn tất 100% (`0` contrast failures) |
| `FE-039` | P3 | Performance: images, bundle, cache, mount dedup | — | Gate 6–8, profiling QA | [docs/FE-039-performance-profiling.md](FE-039-performance-profiling.md) · [docs/FE-037-039-059-dedup-login-runbook-qa.md](FE-037-039-059-dedup-login-runbook-qa.md) | `PR #30`, `PR #32` — Hoàn tất |
| `FE-040` | P3 | FE hardening: Dynamic Nonce CSP, headers, XSS, config | P3-BE11 Security | Gate 5 (`headers.test.ts`), E2E `S01` | [docs/FE-040-055-057-058-hardening-observability-qa.md](FE-040-055-057-058-hardening-observability-qa.md) | `PR #32` (Cụm 9A) — Hoàn tất cục bộ |
| `FE-041` | P4 | Staging deploy + Cloudflare/CAPTCHA/FCM smoke | P3-BE11/BE12 Staging | Chờ hạ tầng Staging/Cloud thật | [docs/FE-059-operations-runbook.md](FE-059-operations-runbook.md) | **Chờ hạ tầng Staging/Cloud thật** |
| `FE-042` | P4 | Bugfix buffer 1 (post-staging security & blockers) | `FE-041` | Chờ kết quả diễn tập Staging | — | **Chờ sau `FE-041` Staging** |
| `FE-043` | P4 | Final integration regression + bugfix buffer 2 | `FE-042` | Gate 1–8 + E2E trên Staging | — | **Chờ sau `FE-042` Staging** |
| `FE-044` | P4 | FE handover: README, env, SW, auth, search, E2E | `FE-040`, `FE-059` | `scripts/verify-traceability-docs.mjs` | [README.md](../README.md) · [docs/FE-044-frontend-handover.md](FE-044-frontend-handover.md) | `PR #32` (Cụm 10) — Hoàn tất |
| `FE-045` | P4 | Production readiness, release checklist & tag | `FE-043`, `FE-044`, P3-BE12 | Chờ cắt bản phát hành Production | [docs/FE-059-operations-runbook.md](FE-059-operations-runbook.md) | **Chờ hạ tầng Production & tag phát hành** |
| `FE-046` | P3 | Password change revoke, refresh rotation, logout-all | P3-BE01 Auth Sessions | Gate 2, Gate 2b (PG16), E2E `S09` | [docs/FE-028-031-046-047-review-runbook.md](FE-028-031-046-047-review-runbook.md) | Merged (`dev`) — Hoàn tất |
| `FE-047` | P3 | Cloudflare Turnstile challenge states | P3-BE03 Bot Protection | Gate 2 (`turnstile.test.ts`) | [docs/P3-FE-turnstile.md](P3-FE-turnstile.md) | Core xong (`dev`); chờ diễn tập widget/secret cloud thật (`FE-041`) |
| `FE-048` | P3 | Zero-package Web Push SW + permissions + BFF | P3-BE05 Push Devices | Gate 2b, Gate 5 (`push.test.ts`) | [docs/FE-048-049-054-web-push-lifecycle-qa.md](FE-048-049-054-web-push-lifecycle-qa.md) | `PR #32` (Cụm 8A) — Xong cục bộ; chờ Firebase project Staging (`FE-041`) |
| `FE-049` | P3 | FCM token refresh/revoke, logout/switch isolation | P3-BE05 Push Devices | Gate 2b, Gate 5 (`push.test.ts`) | [docs/FE-048-049-054-web-push-lifecycle-qa.md](FE-048-049-054-web-push-lifecycle-qa.md) | `PR #32` (Cụm 8A) — Xong cục bộ; chờ Firebase project Staging (`FE-041`) |
| `FE-050` | P3 | Push→Inbox sync, 3-layer toast dedup, deep-links | P3-BE06 Push Outbox | Gate 5 (`delivery.test.ts`), 3-browser QA | [docs/FE-050-056-push-delivery-e2e-qa.md](FE-050-056-push-delivery-e2e-qa.md) | `PR #32` (Cụm 8B) — Xong cục bộ (`MockPushProvider`); chờ FCM thật (`FE-041`) |
| `FE-051` | P2 | Search reliability: debounce/abort/race/URL state | P2 Public Search | Gate 5 (`test-search.mjs`), E2E `S01` | [docs/FE-029-051-search-step3.md](FE-029-051-search-step3.md) | Merged (`dev`) — Hoàn tất |
| `FE-052` | P2 | Booking reliability: 409, idempotency, uncertain | P2 Booking Concurrency | Gate 4 (`test-booking.mjs`), E2E `S03` | [docs/FE-030-052-booking-step3.md](FE-030-052-booking-step3.md) | Merged (`dev`) + `PR #29` — Hoàn tất |
| `FE-053` | P2 | Cross-role RBAC, suspend/approval, cache isolation | P2 RBAC (`BE P2-10`) | Gate 1, Gate 2, E2E `S05`/`S09` | [docs/FE-035-053-runtime-qa-handover.md](FE-035-053-runtime-qa-handover.md) · [docs/FE-032-035-053-reconcile-cache-bigint-qa.md](FE-032-035-053-reconcile-cache-bigint-qa.md) | `PR #28`, `PR #29`, `PR #32` — Core xong; chờ `BE P2-10` |
| `FE-054` | P3 | Notification preferences/consent + inbox fallback | P3-BE07 Preferences | Gate 2b, Gate 5, E2E `S06` | [docs/FE-034-054-live-notifications-preferences-qa.md](FE-034-054-live-notifications-preferences-qa.md) · [docs/FE-048-049-054-web-push-lifecycle-qa.md](FE-048-049-054-web-push-lifecycle-qa.md) | `PR #32` (Cụm 7A + 8A) — Hoàn tất 100% |
| `FE-055` | P3 | FE security matrix: 0 live mocks, FIS RAM, headers | P3-BE11 Security | Gate 5, E2E `S01`/`S02`/`S09` | [docs/FE-040-055-057-058-hardening-observability-qa.md](FE-040-055-057-058-hardening-observability-qa.md) | `PR #32` (Cụm 9A) — Hoàn tất |
| `FE-056` | P3 | Push E2E QA matrix (3 browsers, logout, fallback) | P3-BE05/BE06 Push | 3-browser Push QA (`MockPushProvider`) | [docs/FE-050-056-push-delivery-e2e-qa.md](FE-050-056-push-delivery-e2e-qa.md) | `PR #32` (Cụm 8B) — Xong cục bộ; chờ diễn tập FCM cloud thật (`FE-041`) |
| `FE-057` | P2 | Unified API error taxonomy `400..5xx` & Boundaries | P2/P3 Error Contract | Gate 5 (`errorTaxonomy.test.ts`), Gate 2b | [docs/FE-040-055-057-058-hardening-observability-qa.md](FE-040-055-057-058-hardening-observability-qa.md) | `PR #32` (Cụm 9A) — Hoàn tất |
| `FE-058` | P3 | Safe error reporting, PII redaction & Correlation-ID | P3-BE09 Audit & Tracing | Gate 5, E2E `S08` (PG16 `admin_activity_logs`) | [docs/FE-040-055-057-058-hardening-observability-qa.md](FE-040-055-057-058-hardening-observability-qa.md) | `PR #32` (Cụm 9A) — Hoàn tất |
| `FE-059` | P4 | Operations Runbook: deploy, rollback, rotation, SW | P3-BE12 Runbooks | Kiểm toán cục bộ + đối chiếu `bff-db.mjs` | [docs/FE-059-operations-runbook.md](FE-059-operations-runbook.md) | `PR #32` (Cụm 6 + 8B) — Tài liệu xong; chờ diễn tập Staging thật (`FE-041`) |
| `FE-060` | P4 | Final FE feature → BE dependency → test traceability | P3-BE12 Freeze (`121` routes) | `scripts/verify-traceability-docs.mjs` + `623/623` unit + E2E `S01..S09` | [docs/FE-018-060-screen-contract-traceability-matrix.md](FE-018-060-screen-contract-traceability-matrix.md) | `PR #32` (Cụm 10 + 11A) — Hoàn tất mức cục bộ & sẵn sàng nghiệm thu Staging (`FE-041`) |

### Tóm tắt Ranh giới Mở còn lại (Minh bạch 100%)
1. **Chờ chốt đồng bộ phía Backend (`BE P2-10` — `FE-033`, `FE-035`, `FE-053`):** quy tắc biên giờ & lý do bắt buộc giữa Staff/Owner khi thao tác booking (toàn bộ 5 endpoint quản lý nhân viên `/providers/staff*`, 3 endpoint thanh toán mô phỏng `/payments/provider*` và tự đăng ký mở cơ sở `POST /providers` đã hoàn tất tích hợp live tại Cụm 11A trên `PR #32`).
2. **Chờ hạ tầng Staging / Cloud thật (`FE-028`, `FE-041..FE-043`, `FE-045`, `FE-047..FE-050`, `FE-056`, `FE-059`):** triển khai TLS edge + Cloudflare WAF, widget/secret Turnstile thật trên hostname triển khai, dự án Firebase FCM thật (`PUSH_DELIVERY_MODE=firebase`), diễn tập rollback/backup-restore thực tế trên Staging, và cắt version tag Production.
