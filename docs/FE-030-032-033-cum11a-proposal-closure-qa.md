# FE-030, FE-032 & FE-033 — Báo cáo Nghiệm thu Cụm 11A (Thanh toán Mô phỏng & QR SVG, Tự đăng ký Mở cơ sở, Quản lý Nhân viên, Staff Shell 3 Mục, Cổng `/` Thông minh & AccountMenu 3 Shells)

## 1. Phạm vi, Kiến trúc & Provenance

Đợt triển khai **Cụm 11A (Commit #10 trên nhánh `PR #32`)** hoàn thiện tích hợp **9 API nghiệp vụ Proposal** còn lại của `PawFlow-API`, mở rộng không gian Staff đúng Bảng 6 Proposal, đồng thời khắc phục triệt để trải nghiệm điều phối cổng gốc `/` và menu tài khoản cho cả 3 Shell nội bộ (`Provider Owner`, `Provider Staff`, `Admin`):

1. **`FIX-01` — Cổng gốc `/` thông minh & xóa `href="/"` cứng**:
   - `src/features/session/routeAccess.ts` phân loại `/` thành `{ kind: "public-other" }` (bảo toàn `sanitizeNextPath("/") === null` và `buildLoginRedirectUrl("/", "") === "/login"`) và cung cấp hàm thuần `resolveRootDestination(role)` (`null`/`CUSTOMER` → `/discover`, `PROVIDER_OWNER` → `/dashboard`, `PROVIDER_STAFF` → `/staff/bookings`, `ADMIN` → `/admin`).
   - `src/app/page.tsx` (`force-dynamic`) kiểm tra cookie BFF phía server (`hasValidBffSessionCookieValue`): không có cookie hợp lệ sẽ `redirect("/discover")` ngay; có cookie sẽ render `src/features/session/RootHomeRedirect.tsx` chờ `useSession()` settle rồi điều hướng đúng đích theo vai trò (kèm fallback Thử lại & `/discover` khi lỗi phiên).
   - Thay toàn bộ `href="/"` cứng tại `StaffBookingsPage.tsx` và `AdminSessionStatus.tsx` sang `roleHome(role)` (fallback `"/discover"`).
2. **`FIX-02` — `AccountMenu` chuẩn WCAG 2.1 AA cho 3 Shells & dọn nút `VI / EN`**:
   - Xây dựng `src/components/AccountMenu.tsx` + `src/components/AccountMenu.module.css` đạt WCAG 2.1 AA (`aria-haspopup="menu"`, `aria-expanded`, `aria-controls`, `role="menu"`, `role="menuitem"`, đóng bằng `Escape` khôi phục focus về trigger, click ngoài, blur ra ngoài, điều hướng bàn phím `ArrowDown`/`ArrowUp`/`Home`/`End`, tương phản >= `4.5:1`).
   - Tích hợp vào `Header.tsx` (`PROVIDER_OWNER`, giữ nguyên `h-[68px]` và 7 mục `Sidebar.tsx`), `StaffHeader.tsx` (`PROVIDER_STAFF`) và `AdminHeader.tsx` (`ADMIN`, giữ nguyên bất biến `styles.adminIdentity` & `styles.srOnly`). Gỡ bỏ nút `VI / EN` disabled trên cả 3 Header.
   - Nút **Đăng xuất** áp dụng khóa single-flight, thực thi `cleanupLocalPushSession()` trước `logout()` rồi `router.replace("/login")`, hiển thị lỗi inline (`0` `window.alert`/`window.confirm`).
3. **`ADD-01` — Thanh toán mô phỏng & Mã QR SVG nội bộ (`3` API `PUT/GET /payments/provider*`)**:
   - Mở method `PUT` trong `src/app/api/bff/[...path]/route.ts` và `src/lib/server/bff/handler.ts` đi qua đầy đủ kiểm tra CSRF (`trustedOrigin()`), `Cache-Control: private, no-store`, `Vary: Cookie`, strict DTO, strict projection `projectPayment` bảo toàn `BIGINT` (`id`, `bookingId`, `amount` dạng `string`) và ánh xạ chuẩn `404 PAYMENT_NOT_FOUND`, `409 PAYMENT_BOOKING_NOT_COMPLETED`, `409 PAYMENT_DUPLICATE`.
   - Tải song song `listProviderPayments()` cô lập lỗi trên `/dashboard/bookings`; nhúng `SimulatedPaymentPanel.tsx` vào `BookingDetailsDialog.tsx` (100% props mới optional tương thích ngược) cho đơn `COMPLETED` (hỗ trợ cả khi cơ sở ở trạng thái `SUSPENDED` đúng chính sách BE).
   - Sinh mã QR SVG thuần vector tất định nội bộ từ `bookingId + bookedPrice` (`0` ảnh ngoài, `0` vi phạm CSP) kèm mã tham chiếu `PAWFLOW #<bookingId>`. Lưu thành công hoặc đối soát `uncertain reconcile` tự xóa cache `payments`, `paymentByBooking`, `bookings`, `dashboardAll` để KPI `Doanh thu ghi nhận` trên `/dashboard` cập nhật tức thời.
4. **`ADD-02` — Tự đăng ký mở cơ sở dịch vụ mới (`POST /providers`)**:
   - Mở `POST /api/bff/providers` với strict validation khớp `CreateProviderDto` và map `409 PROVIDER_ALREADY_EXISTS`.
   - Nhúng `ProviderOnboardingSection.tsx` vào `CustomerAccountPage.tsx` (`/account`). Khi `POST` trả `201`, tự động gọi `bootstrap(); notifySessionChange();` để đồng bộ chuyển vai trò `CUSTOMER → PROVIDER_OWNER`, xóa `privateCache` của `CUSTOMER` và chuyển thẳng sang `/dashboard` hiển thị banner vàng `Đang chờ Admin phê duyệt` (`0` lỗi 403), kèm cơ chế đối soát `bootstrap()` khi gặp lỗi không chắc chắn.
5. **`ADD-03` — Quản lý nhân viên cơ sở cho Chủ cơ sở (`5` API `/providers/staff*` & `/dashboard/staff`)**:
   - Mở đủ 5 route BFF `GET/POST /api/bff/providers/staff`, `GET/PATCH/DELETE /api/bff/providers/staff/:id` (`204 No Content` an toàn, strict `userId` `BIGINT` string, `projectProviderStaff` 7 khóa, ánh xạ đầy đủ `STAFF_*` và `USER_NOT_FOUND`).
   - Giữ nguyên 7 mục `Sidebar.tsx`; mở lối vào 1-click tới `/dashboard/staff` từ `ProfileModulesOverview.tsx` (`/dashboard/profile`) và `AccountMenu`.
   - Hỗ trợ gán nhân viên mới, sửa chức vụ, tạm ngưng (`DELETE`), kích hoạt lại (`PATCH ACTIVE`), khóa thao tác ghi khi cơ sở ở `REJECTED`/`SUSPENDED` (`!permissions.canManageResources`), kèm khóa single-flight và `uncertain reconcile` sống qua đóng/mở dialog.
6. **`ADD-04` — Mở rộng Staff Shell đúng 3 mục (`/staff/bookings`, `/staff/services`, `/staff/profile`)**:
   - Cập nhật `StaffNavigation.tsx` dùng `usePathname()` gắn `aria-current="page"` cho 3 mục trên cả thanh điều hướng và sidebar.
   - `/staff/profile`: đọc/cập nhật Họ tên & SĐT qua `GET/PATCH /api/bff/users/me`, gọi `bootstrap()` đồng bộ ngay tên hiển thị trên `StaffHeader`/`StaffSidebar`, kèm `uncertain reconcile` và nhúng `<AccountSecurity />`.
   - `/staff/services`: chế độ **chỉ-đọc 100%** (tuyệt đối `0` lời gọi `/providers/me` hay `/services/mine`), truy xuất dịch vụ công khai từ `GET /api/bff/bookings/provider` → `GET /services/public/:id` (`credentials: "omit"`) → `GET /providers/public/:id` + `GET /services/public/search?providerId=:id&page=1&limit=50`, xử lý mượt 3 trường hợp biên (cơ sở chưa public `404` fallback từ lịch hẹn, `0` lịch hẹn, `403` mất liên kết nhân sự).

Toàn bộ triển khai tuân thủ tuyệt đối Whitelist **59 đường dẫn** (`34` tệp modified + `24` tệp mới + `1` tài liệu nghiệm thu này; `0` chỉnh sửa `package.json`, `package-lock.json`, `Sidebar.tsx`, `src/proxy.ts`, `.env*` và `PawFlow-API/**`). Quy trình viết mã (`CODE`) và kiểm tra đối soát (`INSPECT`) được thực hiện trong chuỗi phiên làm việc nội bộ của cùng hệ thống công cụ với bằng chứng mã băm SHA-256 và gói hiện vật ngoài Git (`QA-runtime-cum11a-20261209-01`), không mô tả hai lượt chạy này như hai tổ chức kiểm định độc lập bên ngoài.

| Thành phần | Giá trị xác minh |
| :-- | :-- |
| Run ID & Ngày thực nghiệm | `cum11a-20261209-01` · 09/12/2026 (`Asia/Ho_Chi_Minh`) |
| Nhánh FE & Commit nền (`PR #32`) | `fix/fe-032-035-053-reconcile-cache-bigint-qa` · Parent Commit #9 `6751690b1dd85964efae686705f5bfdb7f8c7a33` · Base `origin/dev` `1c156e2229349f25b8e65ae8b1e7600b4cbe4464` |
| Phạm vi Commit #10 (`59` đường dẫn) | `34` modified + `24` tệp nguồn/test mới + `1` tài liệu nghiệm thu `docs/FE-030-032-033-cum11a-proposal-closure-qa.md` |
| Bản dựng Next.js (`16.3.8`) | `gate7BuildId = QOztrTq8jnms2mkcHCH9B` (khớp `.next/BUILD_ID` trên đĩa, `0` browser `.map` trong `.next/static/`) |
| BE (`PawFlow-API`, `0` chỉnh sửa) | `dev @ 79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`17` migrations, `31` controllers, `121` endpoints) |
| Gói bằng chứng QA ngoài Git | `QA-runtime-cum11a-20261209-01` (`final-secret-scan.json`: `secretFindingsCount = 0`) |

## 2. Bước nhảy Độ phủ API Backend & Kiểm kê Mã nguồn

Sau Cụm 11A, Frontend hoàn tất tiêu thụ **100% API nghiệp vụ** của `PawFlow-API` (`116/121` endpoints = `95.9%`), được kiểm toán tự động 1-1 bởi [scripts/verify-traceability-docs.mjs](../scripts/verify-traceability-docs.mjs) và đối chiếu trong [docs/FE-018-060-screen-contract-traceability-matrix.md](FE-018-060-screen-contract-traceability-matrix.md):

| Chỉ số kiểm kê | Trước Cụm 11A (Commit #9) | Sau Cụm 11A (Commit #10) | Biến động |
| :-- | :-: | :-: | :-- |
| Số tệp `page.tsx` (`src/app/`) | `34` (`32` màn hình + `2` redirect) | **`37`** (`35` màn hình + `2` điều phối/redirect) | `+3` (`/dashboard/staff`, `/staff/services`, `/staff/profile`) |
| Server Operations (`/api/*`) | `98` (`95` BFF + `3` recovery) | **`107`** (`104` BFF + `3` recovery) | `+9` BFF proxy routes (bao gồm mở method `PUT`) |
| BE OpenAPI Endpoints tiêu thụ live | `107 / 121` (`88.4%`) | **`116 / 121` (`95.9%`)** | `+9` (`3` payments + `1` onboarding + `5` staff) |
| BE OpenAPI Endpoints chưa tiêu thụ UI | `14 / 121` (`11.6%`) | **`5 / 121` (`4.1%`)** | Chỉ còn `3` operational probes (`/`, `/health/live`, `/health/ready`) + `2` legacy non-paginated routes |
| Tổng Unit Tests tự động (`Gate 1..5`) | `605 / 605` | **`623 / 623`** | `+18` unit tests (gồm BIGINT `> 2^53-1`, reconcile, WCAG 2.1 AA) |

## 3. Tổng hợp Kết quả Các Cổng Kiểm chứng (`Gate 1..8`, `Gate 2b`, Verifier & E2E)

| Cổng / Suite | Lệnh thực thi | Kết quả | Chi tiết xác minh |
| :-- | :-- | :-: | :-- |
| **Gate 1** | `node scripts/test-staff-admin.mjs` | **PASS** | `204/204` unit tests PASS (`0` fail) |
| **Gate 2** | `npm run test:account-session` | **PASS** | `111/111` unit tests PASS (`0` fail) |
| **Gate 2b** | `BFF_DATABASE_URL=<pg16> npm run test:account-session -- --shared-store` | **PASS** | `bff-db.mjs` (`migrate`, `check`, `cleanup`) + lease lock đa tiến trình + `scripts/test-bff-http.mjs` bao phủ `PUT` CSRF, BIGINT, 9 route mới & `204 DELETE` trên PG16 tạm `pawflow_qa_bff_20261209` |
| **Gate 3** | `node scripts/test-provider.mjs` | **PASS** | `136/136` unit tests PASS (`0` fail; giữ nguyên `PROVIDER_API_ERROR_CODES.length === 45`) |
| **Gate 4** | `node scripts/test-booking.mjs` | **PASS** | `59/59` unit tests PASS (`0` fail) |
| **Gate 5** | `node scripts/test-search.mjs` | **PASS** | `113/113` unit tests PASS (`0` fail; gồm WCAG 2.1 AA cho `AccountMenu` & 3 Shell Headers) |
| **Gate 6** | `npm run lint` | **PASS** | `0` errors, `0` warnings |
| **Verifier** | `node scripts/verify-traceability-docs.mjs` | **PASS** | `19/19` checks PASS (`0` fail) |
| **E2E 4 Vai trò** | `node scripts/e2e-4roles-smoke.mjs` | **PASS** | `9/9` kịch bản `S01..S09` PASS trên PG16 cô lập (`0` container tồn dư) |
| **Gate 7** | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` | **PASS** | `.next/BUILD_ID = QOztrTq8jnms2mkcHCH9B`, `0` `.map` trong `.next/static/` |
| **Gate 8** | `npx tsc --noEmit` & `git diff --check` | **PASS** | `0` lỗi TypeScript, `0` lỗi khoảng trắng |
| **Secret Scan** | Quét Commit #10 & gói QA ngoài Git | **PASS** | `secretFindingsCount = 0` (`final-secret-scan.json`) |

## 4. Kết quả 6 Ca Runtime Browser QA (`C11A-01..C11A-06`)

Thực thi bằng Playwright Chromium trên PostgreSQL 16 tạm cô lập (`pawflow_qa_cum11a_20261209`, dọn sạch trong `finally`), lưu tại `QA-runtime-cum11a-20261209-01/qa-summary.json` kèm `14/14` ảnh PNG đã kiểm tra trực quan (`0` console error, `0` pageerror, `0` HTTP 5xx, `0` native dialog, `0` CSP violation):

| Mã ca | Hạng mục | Bằng chứng thực nghiệm | Ảnh PNG (`screenshots/`) | Kết quả |
| :-: | :-- | :-- | :-- | :-: |
| `C11A-01` | `FIX-01` Cổng `/` thông minh | Guest → `/discover`; `CUSTOMER` → `/discover` (`0` lỗi 403); `PROVIDER_OWNER` → `/dashboard`; `PROVIDER_STAFF` → `/staff/bookings`; `ADMIN` → `/admin` | `01-c11a01-customer-root-to-discover.png` | **PASS** |
| `C11A-02` | `FIX-02` `AccountMenu` 3 Shells | Mở menu trên Owner/Staff/Admin (`0` nút `VI / EN`), `Escape` đóng & trả focus về trigger (`true`), đi tới `/security`, bấm **Đăng xuất** trực tiếp từ Header trả `200` về `/login` | `02-c11a02-owner-account-menu.png`, `03-c11a02-staff-account-menu.png`, `04-c11a02-admin-account-menu.png` | **PASS** |
| `C11A-03` | `ADD-01` Thanh toán & QR SVG | Đơn `#2` (`150.000 ₫`) chọn `Mã QR mô phỏng` hiển thị QR SVG + `PAWFLOW #2` → `PUT PAID` (`200`) → `Doanh thu ghi nhận` trên `/dashboard` nhảy **`350.000 ₫ → 500.000 ₫`** (`+150.000 ₫`); cơ sở `SUSPENDED` (đơn `#7`) vẫn cập nhật `PAID` (`200`) | `05-c11a03-dashboard-revenue-before.png`, `06-c11a03-payment-qr-dialog.png`, `07-c11a03-dashboard-revenue-after.png` | **PASS** |
| `C11A-04` | `ADD-02` Tự đăng ký mở cơ sở | Khách hàng mới gửi `POST /api/bff/providers` (`201`, `#4` `"Tiệm Thú Cưng Minh Anh"`) → tự đồng bộ role **`CUSTOMER → PROVIDER_OWNER`** → `/dashboard` hiện banner vàng `Đang chờ Admin phê duyệt` (`0` lỗi 403) → Admin duyệt trên `/admin/providers` → hiển thị công khai trên `/discover` | `08-c11a04-onboarding-dialog.png`, `09-c11a04-onboarding-dashboard-pending.png`, `10-c11a04-approved-on-discover.png` | **PASS** |
| `C11A-05` | `ADD-03` Quản lý nhân viên | Chủ cơ sở `APPROVED` vào `/dashboard/staff` từ `/dashboard/profile` → gán user `#9` làm nhân viên `#2` (`"Chuyên viên Spa"`, `201`) → sửa chức vụ `"Chuyên viên Spa Cao Cấp"` (`200`) → tạm ngưng (`DELETE 204`) → kích hoạt lại (`PATCH ACTIVE 200`); cơ sở `SUSPENDED` khóa nút `Gán nhân viên mới` (`disabled = true`) | `11-c11a05-owner-staff-assigned.png`, `12-c11a05-suspended-staff-locked.png` | **PASS** |
| `C11A-06` | `ADD-04` Staff Shell 3 mục | Nhân viên vừa kích hoạt thấy đủ 3 mục (`Lịch hẹn`, `Dịch vụ cơ sở`, `Hồ sơ & Bảo mật`) với `aria-current="page"`; `/staff/services` hiển thị `Paw Spa Sài Gòn` + `3` dịch vụ chỉ-đọc với `0` lời gọi `/providers/me` hoặc `/services/mine`; `/staff/profile` cập nhật họ tên `"Nguyễn Minh Tuấn Spa"` & SĐT `"0908777666"` đồng bộ tức thì lên `StaffHeader` & `StaffSidebar` | `13-c11a06-staff-services-readonly.png`, `14-c11a06-staff-profile-updated.png` | **PASS** |

## 5. Ranh giới Còn lại (Minh bạch 100%)

1. **Hạng mục hạ tầng Staging / Cloud thật (`FE-041..FE-043`, `FE-045`, `FE-047..FE-050`, `FE-056`, `FE-059`)**: giữ nguyên trạng thái chờ diễn tập trên môi trường Staging/Production thật (TLS edge, Cloudflare Turnstile site key/secret thật, Firebase FCM `PUSH_DELIVERY_MODE=firebase`, diễn tập rollback & cắt release tag).
2. **Hạng mục chốt đồng bộ phía Backend (`BE P2-10` — biên giờ/lý do bắt buộc giữa Staff và Owner khi chuyển trạng thái booking)**: giữ ghi chú minh bạch do `PawFlow-API` đang khóa chỉ đọc; toàn bộ 9 API nghiệp vụ còn lại (`payments`, `providers`, `providers/staff`) đã khép kín 100% ở Cụm 11A.
