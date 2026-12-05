# Báo cáo QA chéo trình duyệt, Responsive & Push Fallback (FE-037)

Tài liệu tổng hợp quá trình kiểm định thực nghiệm Before, phân tích nguyên nhân gốc, triển khai bản vá trên 18 tệp mã nguồn/kiểm thử FE (0/39 xung đột với PR #28, PR #29, PR #30), xác minh 8 cổng chuẩn và kiểm chứng lại ma trận After trên 3 engine trình duyệt cho hạng mục **FE-037**.

## 1. Phạm vi, Môi trường & Provenance

| Thông số | Giá trị xác thực |
| :--- | :--- |
| Nhánh thực thi FE | `fix/fe-037-cross-browser-responsive-qa` |
| Base FE (`origin/dev`, đã gồm PR #27) | `e4825b3e8e0336b06001f48c4970db1aeb99c7e2` |
| SHA-256 diff 18 tệp mã nguồn/test FE | `9d53a9c12cc4692b747c054d00aab088a9f517102f7e73315a8625d4bd6b371c` |
| Repo BE (`PawFlow-API`, 0 chỉnh sửa) | `79696cf8db2a4622c7586e942eb3d3e3ce67d182` |
| Hệ điều hành & phần cứng | macOS `27.2` (Apple Silicon M2, 8 GB RAM) |

Chi tiết stack vận hành thực tế và định danh bản dựng:

1. **Cơ sở dữ liệu & mạng cục bộ**: PostgreSQL thực tế chạy trong container cô lập (`postgres:15-alpine`, múi giờ `Asia/Ho_Chi_Minh`, áp dụng đủ 17 migrations TypeORM của BE cùng schema BFF quyền tối thiểu `pawflow_bff.sessions`), kết hợp proxy TLS loopback cho cả FE (`https://127.0.0.1:34482`) và API (`https://127.0.0.1:34478/api`, 0 ms độ trễ nhân tạo) nhằm kiểm chứng đúng ngữ cảnh bảo mật Secure Context và cookie `__Host-pawflow-session`.
2. **Trình duyệt & kích thước khung nhìn**: Playwright `1.65.1` chạy tuần tự từng worker độc lập trên 3 engine đại diện cho 4 trình duyệt mục tiêu của `FE-037`:
   - **Chromium `159.0.8154.6`** (engine Blink, đại diện Google Chrome và Microsoft Edge).
   - **WebKit `27.2`** (đại diện Apple Safari).
   - **Firefox `159.0`** (engine Gecko).
   - Qua 3 viewport chuẩn: `1440×1000` (desktop), `768×1024` (tablet) và `390×844` (mobile).
3. **Hai mã định danh bản dựng (Build ID)**:
   - Bản dựng cổng 7 chuẩn (`NEXT_PUBLIC_API_URL=http://localhost:8000/api`): `gate7BuildId = SztavtYTD7FZWg332Ij1l`.
   - Bản dựng HTTPS QA (`NEXT_PUBLIC_API_URL=https://127.0.0.1:34478/api`, khớp cổng proxy TLS API và `CORS_ORIGINS` trên BE QA): `httpsQaBuildId = 18Jmdsj_IX0HEy4qh-XqN` (loại bỏ lỗi chặn mixed-content `https://` gọi `http://localhost:8000` trên WebKit — mã `FE037-B05`).
   - Bản dựng Baseline Before: `-9D_PimiW84_6M4FkHnuZ`.

## 2. Phân tích Root Cause & Giải pháp kỹ thuật trên 18 tệp (5 nhóm)

Toàn bộ 18 tệp sửa đổi nằm ngoài danh sách 39 tệp của PR #28 (1 tệp), PR #29 (17 tệp tại `f4827340`) và PR #30 (21 tệp tại `26b3b2de`), đạt tỷ lệ giao nhau `0/39`.

### 2.1. `FE037-B01` — Menu `<details>` mobile bị đóng sập trước khi click link trên WebKit (5 tệp Header)

- **Tệp sửa**: `src/components/Header.tsx`, `src/features/customer-shell/components/CustomerHeader.tsx`, `src/features/staff-shell/components/StaffHeader.tsx`, `src/features/admin-shell/components/AdminHeader.tsx`, `src/features/discovery-shell/components/DiscoveryHeader.tsx`.
- **Nguyên nhân gốc**: Trên WebKit (macOS/Safari), khi người dùng mở `<details>` rồi nhấn chuột thật vào liên kết điều hướng bên trong, sự kiện `blur`/`focusout` bắn ra ở pha `mousedown` với `event.relatedTarget === null`. Biểu thức cũ `if (!event.currentTarget.contains(event.relatedTarget))` đánh giá là `true`, lập tức gán `open = false` khiến panel biến mất trước pha `mouseup`/`click` (Before trên WebKit đạt `0/8 PASS`). Ngoài ra, `DiscoveryHeader.tsx` trước đó chưa có bộ lắng nghe click ra ngoài (`pointerdown`) trên `document`.
- **Giải pháp**: Đổi điều kiện `onBlur` ở cả 5 Header sang `if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))` (giữ nguyên toàn bộ lớp CSS, kích thước và giao diện Header). Riêng `DiscoveryHeader.tsx` bổ sung `useEffect` đăng ký lắng nghe `pointerdown` trên `document` (đóng menu khi nhấn ngoài `details`) và phím `Escape` kèm hàm dọn dẹp `removeEventListener` đầy đủ.
- **Kết quả After**: `10/10 PASS` trên cả Chromium, WebKit và Firefox (`detailsOpenAfterMouseDown = true`, `clickFiredOnLink = true`; riêng `DiscoveryHeader` xác thực thêm `outsideClick = true` và `escapeClose = true` ở cả 768px và 390px).

### 2.2. `FE037-B02` — Tràn đáy thẻ `/register` và `/login` khi hiển thị lỗi (2 tệp Auth wrapper)

- **Tệp sửa**: `src/app/login/page.tsx`, `src/app/register/page.tsx`.
- **Nguyên nhân gốc**: Khung thẻ bọc form đặt chiều cao cứng `h-[770px]` và `lg:h-[min(770px,calc(100vh-48px))]` trong khi `RegisterForm` khi hiển thị thông báo lỗi chống bot/xác thực cần chiều cao nội dung lên tới `836px` tại 1440px (tràn nội bộ form `66px` so với `formClientHeight = 692px`, đẩy nút đáy Google vượt biên dưới thẻ `27px` ở 1440px, `2px` ở 768px và `20px` ở 390px trên cả 3 engine).
- **Giải pháp**: Đổi chiều cao cứng sang `flex min-h-[770px]` và `lg:min-h-[min(770px,calc(100vh-48px))]`, đồng thời bỏ `lg:py-0` trên `<main>` để giữ đệm dọc `py-6` (`24px` trên/dưới) khi thẻ giãn cao. Không chạm bất kỳ tệp `LoginForm`, `RegisterForm` hay `SidePanel` nào thuộc PR #30.
- **Kết quả After**: `/login` giữ nguyên chiều cao `770px`; `/register` giãn tự nhiên (`836px` tại 1440px, `804px` tại 768px, `822px` tại 390px) với `maxBottomOverflowPx = 0` và `cardScrollHeight === cardClientHeight` trên cả 3 engine (`6/6 PASS` mỗi engine).

### 2.3. `FE037-B03` — Focus Trap phím Tab rơi ra `<body>` trên WebKit (8 tệp `<dialog>`)

- **Tệp sửa**: `src/features/provider-workspace/components/ProviderWorkspaceDialog.tsx`, `src/features/staff-bookings/components/StaffDialog.tsx`, `src/features/admin-workspace/components/AdminLiveDialog.tsx`, `src/features/customer-shell/components/CustomerDialog.tsx`, `src/features/admin-workspace/components/AdminDialog.tsx`, `src/features/provider-dashboard/components/DashboardDialog.tsx`, `src/features/customer-discovery/components/DiscoveryFiltersDialog.tsx`, `src/features/customer-discovery/components/PublicDiscoveryPage.tsx`.
- **Nguyên nhân gốc**: Hành vi phím Tab mặc định trên WebKit macOS bỏ qua các phần tử `<button>` và `<a>`. Các dialog cũ chỉ chặn `event.preventDefault()` ở hai biên `first`/`last` nên khi nhấn Tab từ trường nhập cuối cùng, WebKit nhảy qua các nút `<button>` và đánh rơi tiêu điểm ra `document.body` (Before WebKit thất bại `5/6` ca dialog). Một số dialog cũng chưa kiểm tra `trigger !== document.body` khi khôi phục tiêu điểm lúc đóng.
- **Giải pháp**: Chuẩn hóa hàm `getFocusableControls(root)` an toàn cho cả trình duyệt thật lẫn JSDOM unit test (không phụ thuộc `offsetParent`, kiểm tra tường minh `disabled`, `aria-hidden="true"`, `tabIndex >= 0`, `!el.closest("[hidden], [inert]")`, `getComputedStyle(el).display !== "none"` và `visibility !== "hidden"`). Trong `onKeyDown` với phím `Tab`, luôn gọi `event.preventDefault()` và quay vòng modulo `(idx + (event.shiftKey ? -1 : 1) + controls.length) % controls.length`. Bổ sung điều kiện `trigger !== document.body` ở bước trả tiêu điểm khi đóng dialog.
- **Kết quả After**: Khi nhấn `Tab` và `Shift+Tab` đủ `controls.length + 2` vòng trên toàn bộ dialog trong ma trận (`CustomerDialog`, `ProviderWorkspaceDialog`, `StaffDialog`, `AdminLiveDialog`), cả 3 engine đều đạt `focusTrapped = true`, `visitedButton = true`, `wrappedForward = true`, `wrappedBackward = true`, `fellToBody = false` (`6/6 PASS` mỗi engine).

### 2.4. `FE037-B04` — Race giữa `BroadcastChannel` và Firefox LSNG khi đăng xuất đa tab (2 tệp Session)

- **Tệp sửa**: `src/features/session/client.ts`, `src/features/session/client.test.ts`.
- **Nguyên nhân gốc**: Trong `logout()`, Tab 1 gọi `rememberLogout(null)` (`localStorage.removeItem`) rồi phát `"changed"` qua `BroadcastChannel`. Trên Firefox `159` sử dụng LocalStorage Next Generation (LSNG), thao tác xóa `localStorage` chỉ được flush IPC sang tiến trình Tab 2 ở cuối JS turn trong khi thông điệp `BroadcastChannel` đến trước. Khi Tab 2 đọc lại `localStorage.getItem("pawflow.pending-logout")`, giá trị cũ vẫn còn nên Tab 2 giữ `ending = true`, kẹt ở trạng thái `error` thay vì gọi `bootstrap()` để đăng xuất về `/login`.
- **Giải pháp**: Phát thông điệp chuyên biệt `"logout-cleared"` qua `BroadcastChannel` chỉ tại nhánh `logout()` hoàn tất thành công ngay sau `rememberLogout(null)` và `clearClient(...)`. Tại listener `BroadcastChannel`, khi nhận `"logout-cleared"` thì gán trực tiếp `pendingLogout = null; ending = false; clearClient("pending"); void bootstrap(); return;` mà không đọc lại `localStorage` đang bị trễ flush. Bảo toàn nguyên vẹn 100% logic chặn fail-closed đối với thông điệp `"changed"` khi đăng xuất lỗi mạng/timeout/uncertain. Bổ sung fallback listener `window.addEventListener("storage", ...)` cho khóa `pawflow.pending-logout` kèm gỡ sạch trong hàm `disconnect()`, và viết unit test hồi quy mô phỏng đúng kịch bản LSNG trong `client.test.ts`.
- **Kết quả After**: `c1_broadcast_channel_logout_sync` đạt `PASS` trên cả 3 engine (Firefox Tab 2 tự đồng bộ về `/login` và chụp ảnh xác nhận trước khi đóng Tab 2).

### 2.5. `FE037-O01` — Bố cục ô `datetime-local step="0.001"` (1 tệp CSS)

- **Tệp sửa**: `src/features/admin-activity-logs/adminActivityLogs.module.css`.
- **Nguyên nhân gốc**: Lưới bộ lọc 3 cột cố định khiến hai trường `Từ thời điểm` và `Đến thời điểm` kèm nút xóa nhỏ chỉ còn `184–234px`, cắt khuất phần giây/mili-giây trên Firefox (cần `>= 258px`) và Chromium (cần `>= 246px`).
- **Giải pháp**: Chuyển `.filterGrid` trên desktop (`>= 1100px`) sang lưới 6 cột với `.field` chiếm 2 cột và `.field:has(.dateInputRow)` chiếm 3 cột; trên tablet (`<= 1099px`) mở rộng hai trường ngày thành trọn hàng (`grid-column: 1 / -1`); trên mobile (`<= 699px`) cho `.dateInputRow` xếp dọc (`flex-direction: column; align-items: stretch;`), `input` đặt `flex: none` để ăn trọn 100% bề rộng cột và `.clearSmallButton` căn trái (`align-self: flex-start`).
- **Kết quả After**: Bề rộng hiển thị thực tế của 2 ô `datetime-local` trên cả 3 engine đạt `402.0px / 392.6px` (1440px), `555.5px / 546.1px` (768px) và `284.0px / 284.0px` (390px), toàn bộ `>= 260px` với phép kiểm giao nhau 2D `intersects2D = false`.

### 2.6. `FE037-B05` — Kiểm chứng HTTPS → HTTPS trên WebKit (cấu hình bản dựng QA)

- **Nguyên nhân gốc**: Bản dựng Before dùng `NEXT_PUBLIC_API_URL=http://localhost:8000/api` nên khi trang mở qua `https://127.0.0.1:34482`, WebKit chặn các request công khai tới `http://localhost:8000/api/*` ở `/discover` và `/dashboard/services` do chính sách mixed-content (`6/6 FAIL` trên WebKit).
- **Xác minh After**: Build HTTPS QA với `NEXT_PUBLIC_API_URL=https://127.0.0.1:34478/api` (`httpsQaBuildId = 18Jmdsj_IX0HEy4qh-XqN`) và `CORS_ORIGINS=https://127.0.0.1:34482` trên BE QA cho kết quả `0` lỗi console và `0` lỗi trang trên cả `/discover` và `/dashboard/services` ở mọi viewport (`6/6 PASS` trên cả 3 engine).

## 3. Ma trận kết quả thực nghiệm Before vs After (Cluster 1 → Cluster 5)

### 3.1. Tổng hợp theo Engine

| Engine (Phiên bản) | Before (`-9D_PimiW84_6M4FkHnuZ`) | After (`18Jmdsj_IX0HEy4qh-XqN`) | Biến động |
| :--- | :---: | :---: | :--- |
| Chromium (`159.0.8154.6`) | `89/92` PASS (`3` FAIL) | **`94/94` PASS (`0` FAIL)** | Xóa sạch 3 FAIL, bổ sung 2 check DiscoveryHeader |
| WebKit (`27.2`) | `70/92` PASS (`22` FAIL) | **`94/94` PASS (`0` FAIL)** | Xóa sạch 22 FAIL, bổ sung 2 check DiscoveryHeader |
| Firefox (`159.0`) | `88/92` PASS (`4` FAIL) | **`94/94` PASS (`0` FAIL)** | Xóa sạch 4 FAIL, bổ sung 2 check DiscoveryHeader |
| **Tổng cộng 3 Engine** | **`247/276` PASS (`29` FAIL)** | **`282/282` PASS (`0` FAIL)** | **100% PASS trên toàn bộ ma trận** |

### 3.2. Chi tiết theo Cluster (Before → After)

| Cluster | Phạm vi kiểm chứng | Chromium | WebKit | Firefox |
| :--- | :--- | :---: | :---: | :---: |
| Cluster 1 | `/discover`, DiscoveryHeader, `/login`, `/register`, HTTPS cookie, proxy reload, BroadcastChannel logout, `navigator.locks` | `10/13` → **`15/15`** | `7/13` → **`15/15`** | `9/13` → **`15/15`** |
| Cluster 2 | Customer 5 tuyến, CustomerHeader `<details>`, `PetFormDialog` date + focus trap, Push Fallback Customer | `23/23` → **`23/23`** | `21/23` → **`23/23`** | `23/23` → **`23/23`** |
| Cluster 3 | Provider 5 tuyến, Header `68px` / Sidebar `285→80px`, sticky tab, `SlotDialog`, ProviderHeader `<details>`, Push Fallback Provider | `26/26` → **`26/26`** | `20/26` → **`26/26`** | `26/26` → **`26/26`** |
| Cluster 4 | Staff `/staff/bookings` bảng rộng `.tableFrame`, StaffHeader `<details>`, bộ lọc ngày + IME tiếng Việt, `StaffDialog` | `9/9` → **`9/9`** | `5/9` → **`9/9`** | `9/9` → **`9/9`** |
| Cluster 5 | Admin 4 tuyến, AdminHeader `<details>`, `datetime-local step="0.001"` + BFF `+07:00`, `AdminLiveDialog` IME Enter & focus trap | `21/21` → **`21/21`** | `17/21` → **`21/21`** | `21/21` → **`21/21`** |

### 3.3. Đối chiếu theo từng mã vấn đề FE-037

| Mã vấn đề | Chromium (B → A) | WebKit (B → A) | Firefox (B → A) | Trạng thái |
| :--- | :---: | :---: | :---: | :---: |
| `FE037-B01` (5 Header mobile `<details>`) | `8/8` → `10/10` | `0/8` → `10/10` | `8/8` → `10/10` | Đã xử lý triệt để |
| `FE037-B02` (`/register` & `/login` card) | `3/6` → `6/6` | `3/6` → `6/6` | `3/6` → `6/6` | Đã xử lý triệt để |
| `FE037-B03` (Dialog Tab focus trap & restore) | `6/6` → `6/6` | `1/6` → `6/6` | `6/6` → `6/6` | Đã xử lý triệt để |
| `FE037-B04` (BroadcastChannel cross-tab logout) | `1/1` → `1/1` | `1/1` → `1/1` | `0/1` → `1/1` | Đã xử lý triệt để |
| `FE037-B05` (WebKit HTTPS → HTTPS API) | `6/6` → `6/6` | `0/6` → `6/6` | `6/6` → `6/6` | Xác nhận sạch trên HTTPS QA |
| `FE037-O01` (`datetime-local step="0.001"`) | `3/3` → `3/3` | `3/3` → `3/3` | `3/3` → `3/3` | Đủ `>= 260px` ở 1440/768/390 |

### 3.4. Kiểm định Push Notification Fallback (`24/24 PASS`)

Trên cả 3 engine (Chromium, WebKit, Firefox) × 2 viewport (`1440×1000`, `390×844`) × 2 vai trò (Customer `/notifications` và Provider `NotificationDropdown` + `/dashboard/notifications`) × 2 trạng thái môi trường trình duyệt:

- **Trạng thái `unsupported`** (gỡ bỏ `window.Notification`, `window.PushManager`, `navigator.serviceWorker` qua `addInitScript`): **12/12 PASS**.
- **Trạng thái `denied`** (`Notification.permission === "denied"` và `requestPermission()` trả `"denied"`): **12/12 PASS**.
- **Tổng hợp**: **`24/24 PASS`**, hộp thư thông báo in-app (lọc chưa đọc, đánh dấu đã đọc, đánh dấu tất cả đã đọc, xem chi tiết, dropdown không tràn biên ngang) và badge đếm hoạt động ổn định với `0` console error và `0` page error.

## 4. Kết quả 8 Cổng kiểm thử bắt buộc

| Cổng | Lệnh kiểm thử | Kết quả | Số liệu xác thực |
| :--- | :--- | :---: | :--- |
| Gate 1 | `node scripts/test-staff-admin.mjs` | PASS | `189/189` tests pass, `0` fail (32 suites) |
| Gate 2 | `npm run test:account-session` | PASS | `104/104` tests pass, `0` fail (gồm test hồi quy Firefox LSNG) |
| Gate 3 | `node scripts/test-provider.mjs` | PASS | `109/109` tests pass, `0` fail (10 suites) |
| Gate 4 | `node scripts/test-booking.mjs` | PASS | `55/55` tests pass, `0` fail |
| Gate 5 | `node scripts/test-search.mjs` | PASS | `69/69` tests pass, `0` fail |
| Gate 6 | `npm run lint` | PASS | `0` errors, `0` warnings |
| Gate 7 | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` | PASS | `gate7BuildId = SztavtYTD7FZWg332Ij1l` |
| Gate 8 | `npx tsc --noEmit`, `git diff --check`, `git status` | PASS | `tsc = 0`, `diff --check = 0`, đúng 18 tệp code/test + báo cáo này |

Tổng cộng 5 bộ unit test đạt **`526/526` tests PASS** (`189 + 104 + 109 + 55 + 69`).

## 5. Tham chiếu Bundle hiện vật ngoài Git & Giới hạn trung thực

### 5.1. Bundle hiện vật ngoài Git

- Đường dẫn lưu trữ: `/Users/tom/Desktop/PawFlow-Workspace/QA-cross-browser-fe037-20261205-01/`.
- Cấu trúc giữ nguyên vẹn hai pha đối chiếu tách biệt:
  - Hiện vật Before: `run-fe037-qa.mjs`, `runtime/` (`fe037-summary.json`, `{chromium,webkit,firefox}-results.json`, `be.log`, `fe.log`), `screenshots/` (47 ảnh).
  - Log 8 cổng chuẩn và build HTTPS QA: `gates/` (`gate1..gate8`, `https-qa-build.log`).
  - Hiện vật After: `run-fe037-qa-after.mjs`, `after/runtime/` (`fe037-after-summary.json`, `{chromium,webkit,firefox}-results.json`, `be.log`, `fe.log`), `after/screenshots/` (33 ảnh).
  - Siêu dữ liệu đóng gói: `provenance.json`, `final-secret-scan.json` (`secretFindingsCount = 0`), `postcheck-audit.json`, `manifest.json`.

### 5.2. Giới hạn trung thực (Scope Boundaries)

1. **Môi trường engine so với thiết bị vật lý**: Kiểm thử tự động chạy trên 3 engine Playwright (`chromium`, `webkit`, `firefox`) trên macOS `27.2`. Kết quả chứng minh tính tương thích đa engine cốt lõi (Blink/WebKit/Gecko) và responsive ở `1440`/`768`/`390`, nhưng chưa thay thế hoàn toàn lượt rà soát thủ công trên thiết bị di động iOS/Android vật lý cũng như bản cài thương mại độc lập của Safari và Microsoft Edge.
2. **Tách bạch luồng live FCM với `FE-056`**: Hạng mục `FE-037` chỉ kiểm chứng khả năng fallback an toàn của giao diện thông báo in-app khi trình duyệt không hỗ trợ Push API hoặc bị từ chối quyền (`24/24 PASS`). Toàn bộ luồng live Firebase Cloud Messaging (FCM) E2E (đăng ký Service Worker thật, vòng đời token refresh/revoke, nhận thông báo foreground/background) thuộc phạm vi **`FE-056`** (phụ thuộc `FE-048`, `FE-049`, `FE-050`).
3. **Các tinh chỉnh thẩm mỹ hoãn sau `PR #30`**: Hai chi tiết thẩm mỹ nhỏ (`FE037-O02`: biểu tượng dấu chân trang trí `/union.png` ở tiêu đề `/login` tại khung nhìn hẹp `390px`, và đồng bộ chiều cao `RegisterSidePanel.tsx` khi thẻ `/register` giãn lên `836px` lúc hiện thông báo lỗi) chạm vào các component thuộc phạm vi `PR #30`, do đó chủ động hoãn sang sau khi `PR #30` hợp nhất để đảm bảo `0/39` xung đột tệp.
