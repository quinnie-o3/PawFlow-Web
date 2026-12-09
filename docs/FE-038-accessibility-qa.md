# FE-038 — Báo cáo Kiểm định Cụm 9B (Khắc phục Toàn diện Accessibility WCAG 2.1 AA: Tương phản Màu & CSS Cascade Layer `@layer base`, Focus Ring, Skip-Link 5 Shells, Form ARIA, Live Regions & Dialogs trên 3 Trình duyệt)

## 1. Phạm vi, Kiến trúc & Provenance

Đợt triển khai **Cụm 9B (Commit #8 trên nhánh `PR #32`)** khắc phục toàn diện các tiêu chuẩn truy cập **WCAG 2.1 mức AA (`FE-038`)** xuyên suốt toàn bộ 5 khung giao diện (Public/Discovery, Customer Account, Provider, Staff, Admin), các biểu mẫu xác thực & bảo mật, bảng trạng thái, vùng cập nhật động (`aria-live`) và hệ thống hộp thoại `<dialog>`.

Toàn bộ triển khai tuân thủ nghiêm ngặt biên Whitelist và các bất biến kiến trúc đã khóa từ các cụm trước:
1. **Bảo toàn 100% hạ tầng nền & hình học Shell**: `0` thay đổi đối với `package.json`, `package-lock.json`, `database/bff/*`, `scripts/bff-db.mjs`, `src/proxy.ts`, `src/features/session/routeAccess.ts`, `src/lib/server/bff/handler.ts`, `src/components/Sidebar.tsx`, `.env*` và `PawFlow-API`. Hình học bảo vệ đo thực tế trên desktop `1440×900` giữ nguyên `Header === 68px`, `Sidebar === 285px` (đủ `7` mục điều hướng Provider, thu gọn đáp ứng chuẩn), `C6-02` `/login` & `/register` `heightDiffPx === 0` (`1440×900` và `1024×768`) kèm `0` chồng lấn `/union.png` trên `1440/1024/768/390`, và mobile `390×844` đạt `overflowPx === 0`.
2. **Bảo toàn 100% các chốt chặn bảo mật & trạng thái**: giữ nguyên guard chống ghi đè phản hồi trễ `c.signal.aborted || request.current !== c` (`C5-05`) và `await cleanupLocalPushSession()` (`C8A`) trong `AccountSecurity.tsx`, giữ nguyên vòng bẫy tiêu điểm `FE037-B03` trên toàn bộ `<dialog>`, và giữ nguyên Dynamic Nonce CSP (`cspViolationsCount === 0` trên toàn bộ `18` tuyến live).
3. **Minh bạch phương pháp kiểm định**: toàn bộ quá trình hiện thực, đối soát mã nguồn, kiểm thử đơn vị và kiểm định thực nghiệm 3 trình duyệt được thực thi theo quy trình nội bộ có dấu vết SHA-256 và gói bằng chứng lưu bền vững ngoài Git (`QA-runtime-cum9b-20261208-01`), không giả định độc lập giữa các phiên chạy tự động.

| Thành phần | Giá trị xác minh |
| :-- | :-- |
| Run ID & Ngày thực nghiệm | `cum9b-20261208-01` · 08–09/12/2026 (`Asia/Ho_Chi_Minh`) |
| Nhánh FE & Commit nền (`PR #32`) | `fix/fe-032-035-053-reconcile-cache-bigint-qa` · Commit #7 `11dfc8255d1da462eac2316468f8f28db78ee562` · Base `origin/dev` `1c156e2229349f25b8e65ae8b1e7600b4cbe4464` |
| Phạm vi Commit #8 | `35` tệp modified + `1` tệp unit test mới (`src/lib/a11y/accessibility.test.tsx`) + báo cáo này (tổng **`37` tệp**; `0` phụ thuộc mới, `0` chỉnh sửa `PawFlow-API`) |
| SHA-256 `git diff` (`35` tệp code/CSS/locale) | `c944f93e9629037c15dd3a98acf276064db1d0afa8a33ea0397b359d2c15d9d6` |
| SHA-256 `src/lib/a11y/accessibility.test.tsx` | `d3a9f0da86aa574a7e6901e90c3435847aaa22c80a09585124402dddbf1023a0` |
| Bản dựng Next.js (`16.3.8`) | `gate7BuildId = 8osjSnmNsJoV-kmJNQJHO` (khớp 100% `.next/BUILD_ID` trên đĩa, `0` browser sourcemap trong `.next/static`) · `httpsQaBuildId = DHB3_0m-1YDk7iKIow52h` (HTTPS production QA) |
| BE (`PawFlow-API`, `0` chỉnh sửa) & CSDL QA | `79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`dist/main.js`) · PostgreSQL `16-alpine` cô lập (`17` migrations BE + BFF schema) |
| Gói bằng chứng QA ngoài Git | `QA-runtime-cum9b-20261208-01` (`final-secret-scan.json`: `secretFindingsCount = 0`) |

---

## 2. Chi tiết Cải thiện WCAG 2.1 AA (`FE-038`)

### 2.1 Tương phản Màu (SC 1.4.3 `>= 4.5:1`), Thành phần Phi văn bản (SC 1.4.11 `>= 3.0:1`) & CSS Cascade Layer `@layer base`
- **Vá tận gốc CSS Cascade Layer trong Tailwind CSS v4 (`src/app/globals.css`)**:
  - Bọc riêng quy tắc reset `a { color: inherit; text-decoration: none; }` vào `@layer base { ... }`. Trước đây quy tắc unlayered nằm ngoài `@layer` đã ghi đè mọi lớp màu trong `@layer utilities` của Tailwind v4, khiến nút `<Link>` `"Xử lý tại trang Lịch hẹn"` trong hộp thoại `BookingRequestsPreview` bị đổi chữ trắng thành `#252525` trên nền `#410075` (`1.08:1`), đồng thời làm mất màu thiết kế của `"Quên mật khẩu?"`, `"Xem & phản hồi đánh giá"` và icon chuông `DiscoveryHeader`.
  - Sau khi đưa vào `@layer base` (kèm unit test chống tái diễn trong `src/lib/a11y/accessibility.test.tsx`), kết quả đo thực tế bằng `getComputedStyle` trên DOM live:
    - Nút CTA `<Link>` `"Xử lý tại trang Lịch hẹn"` trong `<dialog open>` của `BookingRequestsPreview`: `rgb(255, 255, 255)` trên nền `rgb(65, 0, 117)` (`#410075`) → **`14.17:1`**.
    - Liên kết `"Quên mật khẩu?"` trên `/login`: `rgb(0, 26, 255)` trên `#fbf6ff` → **`7.61:1`**.
    - Liên kết `"Xem & phản hồi đánh giá"` trên `/dashboard`: `rgb(65, 0, 117)` kèm `underline` trên `#ffffff` → **`14.17:1`**.
    - Nút chuông `<Link>` trên `DiscoveryHeader`: `rgb(65, 0, 117)` trên `rgb(251, 246, 255)` → **`13.32:1`**.
- **Chuẩn hóa Token, Focus Indicator & 5 Shells**:
  - `src/app/globals.css`: nâng vòng tiêu điểm `:focus-visible` từ `#e5c3ff` (`1.55:1`) lên `3px solid var(--accent)` (`#8f00ff`, đạt **`5.81:1`** trên `#ffffff`, `5.46:1` trên `#fbf6ff`, `4.73:1` trên `#f2e2ff`); đậm hóa `--text-muted` / `--color-neutral-600` từ `#727272` lên `#636363` (`>= 4.94:1` trên mọi nền sáng/pastel).
  - `Header.tsx`, `adminShell.module.css`, `customerShell.module.css`, `discovery-shell/shell.module.css`: thay thế toàn bộ chữ nav/tab inactive xám nhạt (`#999999` / `--color-neutral-300`) sang `var(--text-secondary)` (`#595959`, đạt `7.0:1` trên trắng và `5.70:1` trên `#f2e2ff`); nâng `--catalog-green` trên Discovery hero từ `#a1be97` (`2.03:1`) lên `#35632d` (`7.06:1` trên trắng).
- **Auth Side Panels & Status Badges 3 Vai trò**:
  - `LoginSidePanel.tsx` & `RegisterSidePanel.tsx`: chuyển chữ tiêu đề/mô tả trực tiếp trên nền pastel `#70b2c0` / `#a1be97` sang màu tối đậm `#132a30` (`6.29:1`) và `#162913` (`7.59:1`); đậm hóa thẻ kính mờ lên `bg-[rgb(22_22_26_/_78%)] text-white` (`>= 8.9:1` trên mọi nền ảnh) mà giữ nguyên 100% cân bằng chiều cao `C6-02`.
  - `bookings.module.css`, `availability.module.css`, `staffBookings.module.css`, `admin.module.css`: đậm hóa toàn bộ màu chữ status badges (`.pending`, `.confirmed`, `.completed`, `.ended`, `.open`, `.closed`, `.slotBadge*`, `.success`, `.warning`, `.danger`, `.info`, `.feedback*`) đạt `>= 5.58:1` trên cả nền thẻ trắng `#ffffff` lẫn nền dòng `#f9f6fc`; tăng cường viền tiêu điểm `.search:focus-within` (`3px solid var(--accent-hover)` trên Staff và `2px solid var(--accent-hover)` trên Admin).

### 2.2 Landmarks, Skip-Link 5 Shells, Form Validation ARIA, Live Regions & Dialogs
- **Skip-Link đồng bộ trên `5/5` Shells**: bổ sung liên kết bỏ qua điều hướng `.skip-link` tới `<main id="dashboard-main" tabIndex={-1}>` trong `src/app/dashboard/layout.tsx`, đồng bộ cùng Discovery (`#discovery-content`), Customer (`#customer-content`), Staff (`#staff-main`) và Admin (`#admin-main`); áp dụng `:focus:not(:focus-visible) { outline: none; }` cho các landmark `<main>`.
- **Sửa ngữ nghĩa Header**:
  - `Header.tsx`: chuyển `aria-label="Dashboard navigation"` sang tiếng Việt (`"Điều hướng bảng điều khiển"`), bỏ `tabIndex={0}` bao ngoài `<button disabled>` (`VI / EN`).
  - `AdminHeader.tsx`: thay `aria-label` gắn trên `<span>` không role bằng `<span className={styles.srOnly}>`.
  - `CustomerHeader.tsx`: tính động `aria-current="page"` và trạng thái active theo `usePathname()`.
  - `DiscoveryHeader.tsx`: bổ sung `type="button"` và `aria-label` tiếng Việt cho các nút tiện ích bị vô hiệu hóa, giữ nguyên chuông live & `<UnreadBadge />`.
- **Biểu mẫu, Inline Alerts & Loại bỏ hoàn toàn `window.alert`**:
  - `AuthInput.tsx`, `LoginForm.tsx`, `RegisterForm.tsx`, `RecoveryPage.tsx`, `Feedback.tsx`: kết nối đầy đủ `id`/`htmlFor`, `aria-invalid`, `aria-describedby` nối tới thông báo lỗi trường/form và `role="alert"`; chuẩn hóa `FieldError` gắn `role="alert"`; sửa dấu bước đăng ký thành `role="img"`.
  - `AccountSecurity.tsx`: gắn `type="button"` cho toàn bộ nút không phải submit, thay thế hoàn toàn `2/2` lệnh `window.alert(...)` bằng thông báo inline `role="alert"` / `role="status"`, và nối đầy đủ `aria-invalid` + `aria-describedby` tới `#security-password-error` cho biểu mẫu đổi mật khẩu.
  - `VerificationResend.tsx`: tách rõ `role="alert"` cho lỗi và `role="status"` cho kết quả gửi lại thành công.
- **Live Regions, Filter Groups & Dialogs**:
  - `ProviderProfilePage.tsx`: gắn `role="status" aria-live="polite" aria-busy="true"` kèm văn bản `.sr-only` cho trạng thái skeleton loading.
  - `ProviderNotificationsPage.tsx` & `ProviderReviewsPage.tsx`: gắn `role="status" aria-live="polite"` cho tóm tắt phân trang và số lượng kết quả.
  - `ReviewResponseDialog.tsx`: nối `aria-describedby` từ `<textarea>` tới bộ đếm ký tự và thông báo lỗi kiểm định.
  - `CustomerInboxPage.tsx` & `PublicDiscoveryPage.tsx`: gắn `role="group"` cho vùng bộ lọc có `aria-label`.
  - `ProviderWorkspaceDialog.tsx`, `AdminLiveDialog.tsx`, `StaffDialog.tsx`, `DashboardDialog.tsx`: nối động `aria-describedby` tới `subtitle` khi có nội dung mô tả (giữ nguyên `showModal()`, focus-trap `FE037-B03` và khôi phục focus); `NotificationDropdown.tsx` gắn `aria-modal="false"` hợp chuẩn popover.

---

## 3. Kết Quả 8 Cổng Kiểm Chứng Bắt Buộc & `Gate 2b`

Toàn bộ 9 log cổng được lưu trong gói bằng chứng ngoài Git `QA-runtime-cum9b-20261208-01/gates/`:

| Cổng | Lệnh kiểm tra | Kết quả | Chi tiết xác minh |
| :-: | :-- | :-: | :-- |
| 1 | `node scripts/test-staff-admin.mjs` | **PASS** | `200/200` tests pass, `0` fail |
| 2 | `npm run test:account-session` | **PASS** | `106/106` tests pass, `0` fail |
| 2b | `npm run test:account-session -- --shared-store` (PG16) | **PASS** | `106/106` tests + toàn bộ BFF shared-store & HTTP policy checks pass (`0` fail) |
| 3 | `node scripts/test-provider.mjs` | **PASS** | `128/128` tests pass, `0` fail |
| 4 | `node scripts/test-booking.mjs` | **PASS** | `59/59` tests pass, `0` fail |
| 5 | `node scripts/test-search.mjs` | **PASS** | `112/112` tests pass, `0` fail (gồm bộ unit test mới `src/lib/a11y/accessibility.test.tsx`: WCAG luminance/contrast, `@layer base` regression, `AuthInput`, `FieldError`, `AccountSecurity` 0 `window.alert`, `aria-labelledby`/`aria-describedby` của 4 Dialog, và cấu trúc 5 Shells) |
| 6 | `npm run lint` | **PASS** | `0` lỗi, `0` cảnh báo ESLint |
| 7 | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` *(chạy cuối cùng)* | **PASS** | `gate7BuildId = 8osjSnmNsJoV-kmJNQJHO` khớp 100% `.next/BUILD_ID` trên đĩa, `0` browser sourcemap `.map` trong `.next/static` |
| 8 | `npx tsc --noEmit` + `git diff --check` | **PASS** | `tsc = 0`, `git diff --check = 0`, tổng **`605/605` unit tests PASS** (`200 + 106 + 128 + 59 + 112`, `0` fail, `0` skipped) |

---

## 4. Kết Quả QA Accessibility Đa Trình Duyệt (`C9B-01..C9B-02`)

Thực thi bằng `run-cum9b-qa.mjs` trên stack cô lập (Docker `postgres:16-alpine` tạm thời với `17` migrations BE + BFF schema, `PawFlow-API` @ `79696cf8`, proxy TLS loopback HTTPS, bản build `httpsQaBuildId = DHB3_0m-1YDk7iKIow52h`):

### 4.1 `C9B-01` — Quét Tương phản Computed-Style, Dialog CTA, Liên kết Tailwind, CSP & Hình học Shell
- **Tổng phần tử DOM live đo thực tế (`getComputedStyle` có alpha-compositing qua mọi lớp nền cha)**: **`1060` phần tử** (`1037` phần tử trên `18` tuyến live: `/discover`, `/providers/1`, `/login`, `/register`, `/forgot-password`, `/bookings`, `/notifications`, `/account`, `/security`, `/dashboard`, `/dashboard/bookings`, `/dashboard/availability`, `/dashboard/reviews`, `/dashboard/profile`, `/dashboard/notifications`, `/staff/bookings`, `/admin`, `/admin/complaints` + `23` phần tử trong `<dialog open>` của `BookingRequestsPreview`) → **`contrastFailuresCount = 0`**, **`cspViolationsCount = 0`**, `<html lang="vi">` đạt `18/18`.
- **Kiểm định hộp thoại `BookingRequestsPreview` & 3 liên kết Tailwind**:
  - Nút CTA `"Xử lý tại trang Lịch hẹn"`: `rgb(255, 255, 255)` trên `rgb(65, 0, 117)` → **`14.17:1`**, `aria-labelledby` & `aria-describedby` hợp lệ, `0` lỗi tương phản trong toàn bộ `<dialog open>`.
  - `"Quên mật khẩu?"` (`/login`): `rgb(0, 26, 255)` → **`7.61:1`**; `"Xem & phản hồi đánh giá"` (`/dashboard`): `rgb(65, 0, 117)` + `underline` → **`14.17:1`**; chuông `DiscoveryHeader` (`/discover`): `rgb(65, 0, 117)` trên `rgb(251, 246, 255)` → **`13.32:1`**.
- **Hình học Shell & `C6-02`**: Provider (`Header = 68px`, `Sidebar = 285px`, `7` mục menu, `aria-label = "Điều hướng bảng điều khiển"`), Staff (`68px`/`285px`), Admin (`68px`/`285px`, `0` `span[aria-label]` không role); `/login` & `/register` `heightDiffPx = 0` ở `1440×900` và `1024×768`, `overlapUnion = false` & `overflowPx = 0` trên đủ `4` viewport (`1440`, `1024`, `768`, `390`).

### 4.2 `C9B-02` — Ma trận 3 Trình duyệt (`Chromium`, `WebKit`, `Firefox`), 5-Shell Skip-Link & Form ARIA

| Hạng mục kiểm chứng | Chromium | WebKit | Firefox |
| :-- | :-: | :-: | :-: |
| Skip-link `#dashboard-main` + vòng focus `#8f00ff` `3px` (`5.81:1`) + `Enter` chuyển tiêu điểm vào `<main>` | **PASS** (`Tab`) | **PASS** (`Alt+Tab` macOS Safari) | **PASS** (`Tab`) |
| `<dialog>` `/discover` & `/staff/bookings`: `aria-labelledby`, `aria-describedby`, vòng bẫy `Tab`/`Shift+Tab`, `Escape` khôi phục focus | **PASS** (`2/2`) | **PASS** (`2/2`) | **PASS** (`2/2`) |
| Mobile `390×844` `overflowPx === 0` (`/discover`, `/providers/1`, `/login`, `/register`, `/dashboard`) | **PASS** (`5/5`) | **PASS** (`5/5`) | **PASS** (`5/5`) |
| `consoleErrors` / `pageErrors` / `nativeAlertsCount` | `0 / 0 / 0` | `0 / 0 / 0` | `0 / 0 / 0` |

- **5/5 Shell Skip-Links (Chromium)**: Discovery (`#discovery-content`), Customer (`#customer-content`), Provider (`#dashboard-main`), Staff (`#staff-main`), Admin (`#admin-main`) đều hiển thị rõ ràng khi nhận tiêu điểm (vòng tím `3px solid rgb(143, 0, 255)`, `5.81:1`) và chuyển tiêu điểm chính xác vào `<main>`.
- **Form ARIA & `0` `window.alert`**: kích hoạt lỗi trên `/login`, `/register` (mật khẩu xác nhận không khớp) và hộp thoại đổi mật khẩu sai trên `/security` (`AccountSecurity`) xác nhận `aria-invalid="true"`, `aria-describedby` trỏ đúng phần tử lỗi tiếng Việt, `role="alert"` hiển thị inline và `nativeAlertsCount = 0`.

### 4.3 Danh mục `14` ảnh chụp bằng chứng (`QA-runtime-cum9b-20261208-01/screenshots/`)
Toàn bộ `14` ảnh PNG đã được kiểm tra trực quan (`0` lỗi thị giác, `0` vỡ bố cục):
1. `01-dashboard-skiplink-focus-ring.png` — Skip-link & vòng focus `#8f00ff` trên `/dashboard` (`Header 68px`, `Sidebar 285px`, `7` mục menu, link đánh giá màu tím)
2. `02-login-sidepanel-contrast-desktop.png` — `/login` desktop: Side Panel tương phản cao, cân bằng `C6-02`, link `"Quên mật khẩu?"` xanh `#001aff`
3. `03-login-inline-aria-alert.png` — `/login` hiển thị lỗi inline `role="alert"` & thông báo từng trường
4. `04-register-sidepanel-contrast-desktop.png` — `/register` desktop: Side Panel xanh tương phản cao & cân bằng `C6-02`
5. `05-register-mismatch-aria-alert.png` — `/register` lỗi không khớp mật khẩu nối `aria-invalid` / `aria-describedby`
6. `06-security-change-password-inline-alert.png` — `/security` hộp thoại đổi mật khẩu báo lỗi inline `role="alert"`, `0` `window.alert`
7. `07-discover-header-hero-contrast.png` — `/discover` với `--catalog-green: #35632d`, nav tương phản cao & chuông `DiscoveryHeader` màu tím `#410075`
8. `08-provider-bookings-badges-contrast.png` — `/dashboard/bookings` bảng & status badges tương phản cao
9. `09-provider-availability-badges-contrast.png` — `/dashboard/availability` badges `• Mở` sắc nét trên nền hàng `#f9f6fc`
10. `10-staff-bookings-badges-search-focus.png` — `/staff/bookings` status badges tương phản cao & viền focus `.search:focus-within`
11. `11-admin-complaints-badges-contrast.png` — `/admin/complaints` status badges & Admin header tương phản cao
12. `12-mobile-390x844-login.png` — Mobile `390×844` `/login` (`overflowPx = 0`, không chồng `/union.png`, link `"Quên mật khẩu?"` xanh)
13. `13-mobile-390x844-discover.png` — Mobile `390×844` `/discover` (`overflowPx = 0`)
14. `14-dashboard-request-dialog-cta-contrast.png` — Hộp thoại `BookingRequestsPreview` trên `/dashboard` với nút CTA `"Xử lý tại trang Lịch hẹn"` chữ trắng sắc nét trên nền `#410075` (`14.17:1`)

---

## 5. Giới Hạn Môi Trường Công Bố Minh Bạch & Bàn Giao (`FE-041`)

- **Đã hoàn tất & kiểm định thực nghiệm tại Cụm 9B (Commit #8)**: tương phản WCAG 2.1 AA (`0` lỗi trên `1060` phần tử thuộc `18` tuyến live + hộp thoại), `@layer base` cho reset thẻ `a` kèm unit test chống tái diễn, skip-link `5/5` shells, vòng focus `>= 3:1`, biểu mẫu `aria-invalid`/`aria-describedby`/`role="alert"`, loại bỏ hoàn toàn `window.alert`, hộp thoại focus-trap & restore focus trên 3 engine (`Chromium`, `WebKit`, `Firefox`).
- **Hạng mục ngoài phạm vi tự động hóa cục bộ (chuyển tiếp sang giai đoạn `FE-041` / kiểm thử chấp nhận thủ công)**:
  1. Kiểm thử tương tác thủ công bằng trình đọc màn hình phần cứng/hệ điều hành (Apple VoiceOver trên macOS/iOS và NVDA trên Windows) để đánh giá nhịp đọc tự nhiên bằng tiếng Việt.
  2. Kiểm chứng toàn diện trên hostname Staging HTTPS thật cùng Cloudflare WAF và cấu hình edge thật (`FE-041`).
