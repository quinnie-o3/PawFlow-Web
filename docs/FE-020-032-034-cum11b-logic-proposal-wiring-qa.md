# FE-020, FE-032 & FE-034 — Báo cáo Nghiệm thu Cụm 11B (Nhịp 1: 7 Mối nối Logic Vận hành, Điều hướng & Dữ liệu Proposal — `0` Đổi Thiết kế UI)

## 1. Phạm vi, Kiến trúc & Provenance

Đợt triển khai **Cụm 11B (Nhịp 1 — Commit #11 trên nhánh `PR #32`)** khóa trọn bộ **7 mối nối Logic Vận hành, Điều hướng & Dữ liệu Proposal** với kỷ luật **`0` đổi thiết kế giao diện** (`0` chỉnh sửa tệp CSS/layout/màu sắc, giữ nguyên `7` mục `Sidebar.tsx`, giữ nguyên `LoginSidePanel.tsx`, giữ nguyên các nút UI hiện có `Ghi nhớ đăng nhập`, `Liên hệ`, `VI / EN` trên Discovery/Customer Header và khung ảnh thú cưng):

1. **`FIX-03` & `FIX-04` — Lối vào `/dashboard/reviews` cho Chủ cơ sở & Modal Thông báo Đánh giá**:
   - Bổ sung mục `{ key: "providerReviews", href: "/dashboard/reviews", icon: Star }` vào `src/components/AccountMenu.tsx` cho vai trò `PROVIDER_OWNER` (`5` liên kết điều hướng, giữ nguyên `7` mục `Sidebar.tsx`).
   - Cập nhật `src/features/provider-notifications/components/NotificationDetailsDialog.tsx` + `locale/vi.json`: rẽ nhánh `destination.href.startsWith("/dashboard/reviews")` hiển thị đúng nút `"Xem đánh giá khách hàng →"` và loại bỏ dòng `reviewTempNote` lỗi thời.
2. **`FIX-05` & `FIX-12` — Bảo toàn `?next=` xuyên luồng Auth & `?returnTo=` sau tạo thú cưng**:
   - `src/features/customer-booking/components/LiveBookingPanel.tsx`: nút Đăng nhập cho Guest sử dụng `buildLoginRedirectUrl(pathname, search)`; liên kết quản lý thú cưng khi `CUSTOMER` có `0` thú cưng truyền `/account/pets?returnTo=<safePath>`.
   - `src/components/auth/LoginForm.tsx` & `src/components/auth/RegisterForm.tsx`: bảo toàn `?next=` qua `sanitizeNextPath` (chống open-redirect) khi chuyển qua lại `/login` ↔ `/register` và khi `router.push` sang `/register/verify-email`.
   - `src/app/register/verify-email/page.tsx` & `src/features/session/VerificationResend.tsx`: khi `useSession()` xác nhận đã đăng nhập, điều hướng tới `resolvePostLoginPath(user.role, next)` thay vì đẩy ngược về `/login`; khi chưa đăng nhập giữ link `/login` kèm `?next=` hợp lệ.
   - `src/features/customer-pets/components/CustomerPetsPage.tsx`: đọc `returnTo` qua `sanitizeNextPath` (chặn vòng lặp `/account/pets`) và hiển thị nút quay lại trang cơ sở vừa chọn (`[data-testid="pets-return-to-link"]`).
3. **`FIX-06` — Nhận diện đủ 4 vai trò trên `DiscoveryHeader` (chống lỗi `403`)**:
   - `src/features/discovery-shell/components/DiscoveryHeader.tsx`: khi `!isDemo && authUser && authUser.role !== "CUSTOMER"`, nút tài khoản hiển thị `authUser.fullName` trỏ về `roleHome(authUser.role)` thay vì `"Đăng ký / Đăng nhập"`, đồng thời các mục điều hướng dành riêng cho `CUSTOMER` (`/bookings`, `/account/pets`) trỏ an toàn về `/dashboard/bookings` hoặc `roleHome(authUser.role)` để đạt `0` lỗi `403`.
4. **`FIX-07` & `FIX-18` (FE) — Đủ `5/5` cảnh báo DSS có `href` hành động & chuẩn hóa ngày `Date.toString()`**:
   - `src/features/provider-dashboard/data/dashboardAnalytics.ts`: gắn đủ `href` & `actionLabel` cho 4 cảnh báo DSS còn thiếu (`PEAK_HOUR_DEMAND` → `/dashboard/availability`, `HIGH_SERVICE_CANCELLATION` → `/dashboard/services`, `UNDERUSED_SERVICE` → `/dashboard/services`, `FREQUENT_RETURNING_CUSTOMER` → `/dashboard/customers`, hoàn chỉnh cùng `LOW_RATING` → `/dashboard/reviews`).
   - `src/features/provider-workspace/liveApi.ts` (`normalizeDssCalendarDate` / `asDssCalendarDate`) & `dashboardAnalytics.ts`: chuẩn hóa chuỗi JS `Date.toString()` tiếng Anh về `YYYY-MM-DD` (múi giờ `Asia/Ho_Chi_Minh`) để hiển thị `DD/MM/YYYY` sạch trên UI, đồng thời tiếp tục từ chối ngày không hợp lệ/rollover (như `2026-02-30`).
5. **`FIX-09` — Việt hóa 6 mẫu thông báo Booking từ Backend (`0` XSS)**:
   - Cài đặt hàm thuần `localizeNotificationText(item)` trong `src/features/notifications/adapter.ts` khớp đúng 6 mẫu tiếng Anh của BE (`BOOKING_CREATED`, `BOOKING_CONFIRMED`, `BOOKING_REJECTED`, `BOOKING_CANCELLED`, `BOOKING_COMPLETED`, `BOOKING_NO_SHOW`), ưu tiên đọc `serviceName`, `petName`, `slotDate`, `startTime` từ `payload` (fallback regex từ `body`), định dạng ngày `DD/MM/YYYY`, render thuần React text (`0` `dangerouslySetInnerHTML`, `0` XSS) và bảo toàn chuỗi tùy chỉnh không khớp mẫu.
   - Áp dụng đồng nhất trên cả 4 bề mặt hiển thị: `CustomerInboxPage.tsx`, `NotificationsList.tsx`, `NotificationDetailsDialog.tsx` và `NotificationDropdown.tsx`.
6. **`FIX-10` & `FIX-11` — Tra cứu chéo Tên Cơ sở & Người dùng trên Admin Reviews & Complaints**:
   - `src/lib/api/queryCache.ts`: giữ nguyên `queryFreshness.admin = 0`, bổ sung `queryFreshness.adminLookup = 60_000` và `queryKeys.admin.providerLookup()` / `queryKeys.admin.userLookup()`.
   - Tạo helper dùng chung `src/features/admin-workspace/adminLookup.ts` tải non-blocking theo phiên (fallback `#ID` an toàn khi lỗi): `/admin/reviews` hiển thị Tên cơ sở + Tên khách cạnh `#ID`; `/admin/complaints` chỉ tải map Người dùng (`createdBy` + `resolvedBy`, `0` lời gọi thừa tới `/admin/providers`).
7. **`FIX-14`, `ADD-08` (`minPrice`), đồng bộ `?status=`, `FIX-08`, màn `403`, `maxLength={500}` & làm sạch tiếng Việt**:
   - `SlotDialog.tsx`, `ProviderAvailabilityPage.tsx` & `availabilityLogic.ts`: chặn chọn/tạo slot mới cho dịch vụ thuộc danh mục `INACTIVE` (giữ ngoại lệ khi chỉ cập nhật `capacity` của slot cũ).
   - `src/features/public-catalog/query.ts` & `src/features/customer-discovery/components/PublicDiscoveryPage.tsx`: bổ sung `minPrice` (`Giá từ (₫)`), chặn biên `minMinor >= maxMinor` cục bộ (`0` BE call) trước khi gọi `/providers/public/search`.
   - Đồng bộ URL `?status=` hai chiều trên `/bookings` (`LiveBookingsPage.tsx`), liên kết hàng đợi chờ duyệt `/admin` → `/admin/providers?status=PENDING` (`adminOverviewLogic.ts`, `AdminOverviewPage.tsx`), và đọc/ghi `?status=` trên `/admin/providers` (`adminProvidersLogic.ts`, `useAdminProviders.ts`).
   - `SessionProvider.tsx`: bọc 2 liên kết màn `403` trong `<div className="flex flex-wrap gap-4">` (tách rõ `16px`, hết dính chữ).
   - `StaffBookingDetails.tsx`: bổ sung `maxLength={500}` cho 2 `<textarea>` lý do (giữ nguyên `buildStaffReasonBody`).
   - `locale/vi.json`: loại bỏ tên biến kỹ thuật `(bookedPrice)`, `(targetId)`, `(adminUserId)`; chuẩn hóa tiêu đề `"DÀNH CHO NHÂN VIÊN"` trên cả 3 màn Staff; bổ sung nhắc quy định `BR-08` vào `provider.bookings.timeNotice.*` & `staff.bookings.timeNotice.*` (giữ nguyên cụm `"Lưu ý thời gian (Asia/Ho_Chi_Minh)"` và không khóa nút `Hoàn thành` / `Không đến` để tương thích 100% E2E `S05`).

Toàn bộ thay đổi tuân thủ nghiêm ngặt Whitelist **50 đường dẫn** (`48` tệp modified gồm `37` mã nguồn + `11` unit tests, `1` helper mới `src/features/admin-workspace/adminLookup.ts` và `1` tài liệu nghiệm thu này; `0` chạm `package.json`, `package-lock.json`, `Sidebar.tsx`, `LoginSidePanel.tsx`, `.env*` và `PawFlow-API/**`). Hai lượt chạy `CODE` và `INSPECT` được thực hiện trong chuỗi phiên làm việc nội bộ của cùng hệ thống công cụ kèm đối soát SHA-256 và gói hiện vật ngoài Git (`QA-runtime-cum11b-20261209-01`), không mô tả như hai tổ chức kiểm định độc lập bên ngoài.

| Thành phần | Giá trị xác minh |
| :-- | :-- |
| Run ID & Ngày thực nghiệm | `cum11b-20261209-01` · 09/12/2026 (`Asia/Ho_Chi_Minh`) |
| Nhánh FE & Commit nền (`PR #32`) | `fix/fe-032-035-053-reconcile-cache-bigint-qa` · Parent Commit #10 `01277611ebdfb470f0a208be704dc35909f49656` · Base `origin/dev` `1c156e2229349f25b8e65ae8b1e7600b4cbe4464` |
| Phạm vi Commit #11 (`50` đường dẫn) | `48` modified (`37` nguồn + `11` unit tests) + `1` helper `src/features/admin-workspace/adminLookup.ts` + `1` tài liệu nghiệm thu này |
| Bản dựng Next.js (`16.3.8`) | `gate7BuildId = aJhiYKbM-IRe95ssIGYOr` (`0` client `.map` trong `.next/static/`) |
| BE (`PawFlow-API`, `0` chỉnh sửa) | `dev @ 79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`17` migrations, `31` controllers, `121` endpoints) |
| Gói bằng chứng QA ngoài Git | `QA-runtime-cum11b-20261209-01` (`final-secret-scan.json`: `secretFindingsCount = 0`) |

## 2. Bất biến Kiểm kê Mã nguồn & Tăng trưởng Unit Tests

| Chỉ số kiểm kê | Trước Cụm 11B (Commit #10) | Sau Cụm 11B (Commit #11) | Biến động |
| :-- | :-: | :-: | :-- |
| Số tệp `page.tsx` (`src/app/`) | `37` | **`37`** | Không đổi (giữ nguyên bất biến) |
| Server Operations (`/api/*`) | `107` (`104` BFF + `3` recovery) | **`107`** (`104` BFF + `3` recovery) | Không đổi |
| BE OpenAPI Endpoints tiêu thụ live | `116 / 121` (`95.9%`) | **`116 / 121` (`95.9%`)** | Không đổi (tận dụng sâu hơn tham số `minPrice` sẵn có của BE) |
| Runtime Dependencies (`package.json`) | `5` | **`5`** | Không đổi (`0` chạm `package.json` / `package-lock.json`) |
| Mục điều hướng `Sidebar.tsx` | `7` | **`7`** | Không đổi (đặt `/dashboard/reviews` vào `AccountMenu`) |
| Tổng Unit Tests tự động (`Gate 1..5`) | `623 / 623` | **`629 / 629`** | `+6` unit tests mới (`207 + 111 + 137 + 59 + 115`) |

## 3. Tổng hợp Kết quả Các Cổng Kiểm chứng (`Gate 1..8`, `Gate 2b`, Verifier & E2E)

| Cổng / Suite | Lệnh thực thi | Kết quả | Chi tiết xác minh |
| :-- | :-- | :-: | :-- |
| **Gate 1** | `node scripts/test-staff-admin.mjs` | **PASS** | `207/207` unit tests PASS (`+3` tests cho Admin lookups, `?status=PENDING`, Staff `maxLength={500}`) |
| **Gate 2** | `npm run test:account-session` | **PASS** | `111/111` unit tests PASS (`0` fail) |
| **Gate 2b** | `BFF_DATABASE_URL=<pg16> npm run test:account-session -- --shared-store` | **PASS** | PG16 tạm `pawflow_qa_gate2b_20261209`: `bff-db.mjs migrate`, `111/111` shared-store + `test-bff-store.mjs` + `test-bff-http.mjs` PASS; xóa container trong `EXIT` trap |
| **Gate 3** | `node scripts/test-provider.mjs` | **PASS** | `137/137` unit tests PASS (`+1` test cho DSS 5 alerts, `normalizeDssCalendarDate`, `isServiceAvailableForNewSlot`) |
| **Gate 4** | `node scripts/test-booking.mjs` | **PASS** | `59/59` unit tests PASS (`0` fail) |
| **Gate 5** | `node scripts/test-search.mjs` | **PASS** | `115/115` unit tests PASS (`+2` tests cho `localizeNotificationText`, `minPrice`/`priceRange`, `AccountMenu` 5 items Owner) |
| **Gate 6** | `npm run lint` | **PASS** | `0` errors, `0` warnings |
| **Verifier** | `node scripts/verify-traceability-docs.mjs` | **PASS** | `19/19` checks PASS (`37` pages, `107` server ops, `116/121` BE endpoints) |
| **E2E 4 Vai trò** | `node scripts/e2e-4roles-smoke.mjs` | **PASS** | `9/9` kịch bản `S01..S09` PASS trên PG16 tạm `pawflow_qa_e2e_20261209` (xác nhận `FIX-08` & `FIX-09` không làm gãy `S05`/`S06`; dọn sạch container trong `finally`) |
| **Gate 7** | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` | **PASS** | `.next/BUILD_ID = aJhiYKbM-IRe95ssIGYOr`, `0` client `.map` trong `.next/static/` |
| **Gate 8** | `npx tsc --noEmit` & `git diff --check` | **PASS** | `0` lỗi TypeScript, `0` lỗi khoảng trắng |
| **Secret Scan** | Quét Commit #11 & gói QA ngoài Git | **PASS** | `secretFindingsCount = 0` (`final-secret-scan.json`) |

## 4. Kết quả 7 Ca Runtime Browser QA (`C11B-01..C11B-07`)

Thực thi bằng Playwright Chromium trên PostgreSQL 16 tạm cô lập (`pawflow_qa_cum11b_20261209`, dọn sạch trong `finally`), lưu tại `QA-runtime-cum11b-20261209-01/qa-summary.json` kèm `18/18` ảnh PNG đã kiểm tra trực quan (`0` console error, `0` pageerror, `0` HTTP 5xx):

| Mã ca | Hạng mục | Bằng chứng thực nghiệm | Ảnh PNG (`screenshots/`) | Kết quả |
| :-: | :-- | :-- | :-- | :-: |
| `C11B-01` | `FIX-03` & `FIX-04` | `Sidebar` giữ `7` mục; `AccountMenu` Owner có `Đánh giá khách hàng` (`/dashboard/reviews`); modal thông báo `REVIEW_RECEIVED` hiện nút `Xem đánh giá khách hàng →` và không còn `reviewTempNote` | `c11b-01-account-menu.png`, `c11b-01-review-notification-modal.png` | **PASS** |
| `C11B-02` | `FIX-05` & `FIX-12` | Guest tại `/providers/1` giữ `?next=%2Fproviders%2F1` xuyên `/login` ↔ `/register` → `/register/verify-email` (trỏ thẳng `/providers/1` khi đã đăng nhập); khách `0` thú cưng sang `/account/pets?returnTo=%2Fproviders%2F1`, tạo pet `Bông` và bấm link quay lại đúng `/providers/1` có `Bông` | `c11b-02-verify-email-next.png`, `c11b-02-pets-return-link.png` | **PASS** |
| `C11B-03` | `FIX-06` | Owner (`Trần Minh Khoa` → `/dashboard`) và Admin (`Quản trị viên PawFlow` → `/admin`) ghé `/discover` không thấy nút `Đăng ký / Đăng nhập`, `0` link customer gây `403`, giữ nguyên `Liên hệ` & `VI / EN` | `c11b-03-owner-discover-header.png`, `c11b-03-admin-discover-header.png` | **PASS** |
| `C11B-04` | `FIX-07` & `FIX-18` | `GET /api/bff/dashboard/provider` trả đủ `5` mã DSS (`PEAK_HOUR_DEMAND`, `HIGH_SERVICE_CANCELLATION`, `UNDERUSED_SERVICE`, `FREQUENT_RETURNING_CUSTOMER`, `LOW_RATING`); đủ link hành động và ngày `09/12/2026` sạch (`0` chuỗi JS Date tiếng Anh) | `c11b-04-dss-alerts.png` | **PASS** |
| `C11B-05` | `FIX-09` | Hộp thư `/notifications` của Customer, `/dashboard/notifications` và chuông `NotificationDropdown` của Provider hiển thị `100%` tiếng Việt (`0` câu tiếng Anh `"Booking completed"` / `"New booking request"`) | `c11b-05-customer-inbox.png`, `c11b-05-provider-notifications.png`, `c11b-05-provider-dropdown.png` | **PASS** |
| `C11B-06` | `FIX-10` & `FIX-11` | `/admin/reviews` hiện `Paw Spa Sài Gòn (#1)` + tên khách `(#ID)`; `/admin/complaints` hiện `Nguyễn Thị Lan (#6)` với `0` lời gọi thừa `/api/bff/admin/providers` | `c11b-06-admin-reviews.png`, `c11b-06-admin-complaints.png` | **PASS** |
| `C11B-07` | `FIX-14`, `ADD-08`, `?status=`, `403`, `FIX-08` & Copy | `SlotDialog` chặn tạo slot cho dịch vụ thuộc danh mục `INACTIVE`; `/discover` chặn cục bộ `minPrice >= maxPrice` (`0` BE call, banner gọn) và lọc `minPrice=320000` trả đúng duy nhất `Paw Spa Sài Gòn`; `/admin` → `/admin/providers?status=PENDING` lọc sẵn `Chờ duyệt`; 2 link màn `403` tách rõ `16px`; cả 3 trang Staff đồng nhất `"DÀNH CHO NHÂN VIÊN"` | `c11b-07a-slot-dialog-inactive-cat.png`, `c11b-07b-discover-minprice-error.png`, `c11b-07b-discover-minprice-filtered.png`, `c11b-07c-admin-providers-pending.png`, `c11b-07d-forbidden-403.png`, `c11b-07e-staff-heading.png` | **PASS** |

## 5. Ranh giới Giữ nguyên

1. **Không thay đổi thiết kế UI ở Cụm 11B**: mọi đề xuất liên quan tới thẩm mỹ giao diện, bố cục mới, biểu đồ mới trên `/admin` hoặc nâng cấp hạ tầng Cloud/Staging (`FE-041..FE-043`, `FE-045`, `FE-047..FE-050`, `FE-056`, `FE-059`) tiếp tục giữ ngoài phạm vi Cụm 11B (Nhịp 1).
2. **Backend `PawFlow-API` khóa chỉ đọc**: toàn bộ giải pháp `FIX-09`, `FIX-10/11`, `FIX-18` được xử lý an toàn ở tầng Frontend theo hợp đồng OpenAPI hiện hành mà không chỉnh sửa bất kỳ tệp nào trong `PawFlow-API`.
