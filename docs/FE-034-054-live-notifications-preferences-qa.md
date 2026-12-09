# FE-034 (Phần A) & FE-054 — Báo cáo Kiểm định Cụm 7A (Live Notification Inbox, Chuông `DiscoveryHeader` & Push Preferences)

## 1. Phạm vi, Môi trường & Provenance

Đợt triển khai Cụm 7A (Commit #3 trên nhánh `PR #32`) hoàn thành nửa đầu của hạng mục **`FE-034`** (nối live Notification Inbox, Unread Badge, đánh dấu đã đọc từng mục / đọc tất cả theo `upToId`, điều hướng deep-link theo vai trò trên cả Customer & Provider, và bật nút chuông `<Bell>` trên `DiscoveryHeader`) cùng phần lưu trữ tùy chọn thông báo đẩy và giải thích fallback trung thực của **`FE-054`** (`NotificationPreferencesCard` dùng chung cho cả 4 vai trò `CUSTOMER`, `PROVIDER_OWNER`, `PROVIDER_STAFF`, `ADMIN`).

| Thành phần | Giá trị xác minh |
| :-- | :-- |
| Run ID & Ngày thực nghiệm | `cum7a-20261207-01` · 07/12/2026 (`Asia/Ho_Chi_Minh`) |
| Nhánh FE & Commit nền (`PR #32`) | `fix/fe-032-035-053-reconcile-cache-bigint-qa` · Commit #2 `f6c36866315ee1d60960cdea6872a6f0b697c9b3` · Base `origin/dev` `1c156e2229349f25b8e65ae8b1e7600b4cbe4464` |
| Phạm vi Commit #3 | 24 tệp modified + 5 tệp mới + báo cáo này (tổng 30 tệp; 0 chạm 5 tệp cấm và 0 chạm `PawFlow-API`) |
| SHA-256 `git diff` (24 tệp modified) | `dc6c1030ae03a929a3f1b46940dafb8312e6b84890b051c1e314c15474aac493` |
| Bản dựng Next.js (`16.3.8`) | `gate7BuildId = 5KcW1n-vNMckHcXuNOfO-` (`http://localhost:8000/api`) · `httpsQaBuildId = Njc0ZuiuLg6t4MG1bWLIA` (`https://127.0.0.1:34688/api`) |
| BE (`PawFlow-API`, 0 chỉnh sửa) & CSDL QA | `79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`dist/main.js`) · PostgreSQL `16-alpine` cô lập (`17` migrations BE + runtime role BFF) |

## 2. Kiến trúc Giải pháp trên 29 tệp

1. **7 route BFF mới & hàng rào `privateCache` (`src/lib/server/bff/handler.ts`, `src/lib/api/queryCache.ts`)**:
   - Mở đủ 7 route BFF ủy quyền trực tiếp sang `PawFlow-API`: `GET /api/bff/notifications`, `GET /api/bff/notifications/unread-count`, `GET /api/bff/notifications/:id`, `PATCH /api/bff/notifications/:id/read` (bodyless), `PATCH /api/bff/notifications/read-all` (tùy chọn `{ upToId }`), `GET /api/bff/notification-preferences` và `PATCH /api/bff/notification-preferences`.
   - Kiểm tra chặt đầu vào trước khi gọi upstream: `page` (`1..1000`), `limit` (`1..50`), `status` (`all|unread|read`), `maxId`/`upToId` chuẩn chuỗi dương `BIGINT` (`validBigIntId`), và `pushEnabled` strict JSON boolean không kèm khóa lạ (trả `400 INVALID_QUERY` / `INVALID_INPUT` nếu sai).
   - Áp dụng `publicResponse()` chiếu đúng whitelist trường công khai (tước bỏ `recipientUserId`, `eventKey`, `userId` hay mọi trường lạ từ upstream), map mã lỗi sanitize và gắn `Cache-Control: private, no-store, max-age=0` cùng `Vary: Cookie`.
   - Bổ sung `queryKeys.notifications.preferences()` với `queryFreshness.notifications = 0`; toàn bộ lời gọi đọc trong `src/features/notifications/liveApi.ts` đều dùng `privateCache.ticket(...)` và `privateCache.write(..., 0)` làm commit barrier theo `epoch + scope`.

2. **Customer Live Inbox, `DiscoveryHeader` & `CatalogWorkspace` (`src/features/customer-notifications/*`, `CustomerShell.tsx`, `DiscoveryHeader.tsx`, `CatalogWorkspace.tsx`)**:
   - Thay `MockInbox` mặc định bằng `LiveCustomerInbox` (`src/features/customer-notifications/liveInbox.ts`) bám `useSession()`, chỉ gọi API khi `canFetchPrivate && user.role === "CUSTOMER"`, đồng thời xóa sạch state ngay khi đăng xuất hoặc đổi phiên. Chế độ demo chỉ kích hoạt khi có `?catalog=demo` tường minh.
   - Đưa `sessionReady` và `sessionIdentity` vào snapshot reactive của `LiveCustomerInbox` để khắc phục race `useEffect` cha-con khi người dùng mở lạnh trực tiếp `/notifications` hoặc `/notifications/[id]`.
   - Hỗ trợ lọc `all | unread | read`, phân trang theo mốc `maxId`, đánh dấu đã đọc từng mục, đánh dấu tất cả đã đọc truyền `{ upToId }` chụp từ mục mới nhất đang hiển thị, và điều hướng deep-link bằng `?fromNotification=<id>` kèm `InboxReturnLink` (không dùng `?fromInbox=` hay `?catalog=demo` nên luôn mở màn hình booking live thật).
   - Gỡ `mockNotice` tại `CustomerShell.tsx` và mở rộng `isLiveCustomerRoute(path)` trong `CatalogWorkspace.tsx` để ẩn hoàn toàn `<aside>` `"Công cụ dữ liệu mô phỏng"` trên các đường dẫn live `/discover`, `/providers/*`, `/notifications`, `/notifications/*`, `/bookings`, `/bookings/*`.
   - Bật nút chuông `<Bell>` trên `DiscoveryHeader.tsx` định tuyến an toàn theo `routeAccess.ts` (`CUSTOMER` dẫn `/notifications` kèm `<UnreadBadge hideWhenZero compact />`; `PROVIDER_OWNER` dẫn `/dashboard/notifications`; `PROVIDER_STAFF`/`ADMIN` dẫn `/security`; khách ẩn danh dẫn `/login?next=%2Fnotifications`) và bảo toàn nguyên vẹn `<details onBlur>`, listener `pointerdown` outside-click và `Escape` của `FE037-B01`.

3. **Provider Live Inbox, Header Dropdown & `DashboardDialog` (`src/features/provider-notifications/*`, `DashboardDialog.tsx`)**:
   - Tạo store đồng bộ dùng chung `src/features/provider-notifications/useProviderNotifications.ts` cho cả `NotificationDropdown.tsx` và `ProviderNotificationsPage.tsx` (chỉ kích hoạt khi `canFetchPrivate && user.role === "PROVIDER_OWNER"`), xóa sạch toàn bộ dữ liệu mẫu `"Dane Nguyen"` và `"PawCare Studio"`. Đánh dấu đã đọc 1 mục hoặc tất cả trên trang hay trên dropdown đều cập nhật số chưa đọc và danh sách đồng bộ tức thời hai chiều.
   - Áp dụng quyết định sản phẩm A3 trong `liveNotificationDestination` (`src/features/notifications/model.ts`): `BOOKING` dẫn tới `/dashboard/bookings`, còn `PROVIDER` và `REVIEW` tạm dẫn an toàn tới `/dashboard/profile` cho đến khi Cụm 7B tạo `/dashboard/reviews` để không phát sinh `404`.
   - Mở rộng `DashboardDialog.tsx` thêm prop tùy chọn `subtitle?: string | null` (giữ mặc định khi `undefined` cho caller cũ; truyền `subtitle={null}` từ `NotificationDetailsDialog.tsx` để triệt tiêu chuỗi `"Dữ liệu mô phỏng · PawCare Studio"`), bảo toàn 100% logic focus-trap `getFocusableControls`, vòng xoay `Tab`/`Shift+Tab` và guard `trigger !== document.body` của `FE037-B03`.

4. **Push Preferences `FE-054` (`NotificationPreferencesCard.tsx`, `AccountSecurity.tsx`)**:
   - Xây dựng `NotificationPreferencesCard.tsx` (`role="switch"`, `aria-checked`, hiển thị `pushEnabledAt`/`updatedAt` theo múi giờ `Asia/Ho_Chi_Minh`, khóa khi đang lưu hoặc đang đối soát) và nhúng đồng nhất tại `/notifications`, `/account`, `/dashboard/notifications` và `/security` (thông qua `AccountSecurity.tsx` với guard `c.signal.aborted || request.current !== c` được giữ nguyên 100%).
   - Khi `PATCH /api/bff/notification-preferences` gặp lỗi kết nối/timeout/5xx, `saveNotificationPreferencesWithReconcile` tự động đối soát qua `GET /api/bff/notification-preferences` và thông báo rõ trạng thái thực tế trên máy chủ.
   - Hiển thị hộp giải thích trung thực khi `pushAvailable === false` và cảnh báo fallback khi trình duyệt không hỗ trợ Web Push hoặc đang chặn quyền `Notification` (`FE-037`), nhấn mạnh hộp thư In-App vẫn nhận đầy đủ 100% thông báo.

## 3. Kết quả 8 Cổng Kiểm Thử Bắt Buộc

Toàn bộ log 8 cổng được lưu tại `/Users/tom/Desktop/PawFlow-Workspace/QA-runtime-cum7a-20261207-01/gates/`:

| Cổng | Lệnh kiểm tra | Kết quả | Chi tiết xác minh |
| :-: | :-- | :-: | :-- |
| 1 | `node scripts/test-staff-admin.mjs` | **PASS** | `190/190` tests pass, `0` fail (32 suites) |
| 2 | `npm run test:account-session` (+ `--shared-store` PG16) | **PASS** | `105/105` tests pass + `test-bff-store` & `test-bff-http` (7 route notifications) `PASS` |
| 3 | `node scripts/test-provider.mjs` | **PASS** | `121/121` tests pass, `0` fail (10 suites) |
| 4 | `node scripts/test-booking.mjs` | **PASS** | `55/55` tests pass, `0` fail |
| 5 | `node scripts/test-search.mjs` (gồm `notifications.test.ts`) | **PASS** | `74/74` tests pass, `0` fail (`+5` bộ test live/BFF/reconcile/isolation mới) |
| 6 | `npm run lint` | **PASS** | `0` lỗi, `0` cảnh báo ESLint |
| 7 | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` | **PASS** | `gate7BuildId = 5KcW1n-vNMckHcXuNOfO-` (`httpsQaBuildId = Njc0ZuiuLg6t4MG1bWLIA`) |
| 8 | `npx tsc --noEmit` + `git diff --check` + `git status` | **PASS** | `tsc = 0`, `git diff --check = 0`, tổng **`545/545` unit tests PASS** (`0` fail, `0` skipped) |

## 4. Kết quả QA Runtime Cô lập (`C7A-01`, `C7A-02`, `C7A-03`)

Toàn bộ kịch bản thực thi bằng `run-cum7a-qa.mjs` trên stack cô lập (container tạm `postgres:16-alpine` `pawflow-cum7a-20261207-01`, `17` migrations BE, `TZ=Asia/Ho_Chi_Minh`, BE `PawFlow-API` @ `79696cf8`, proxy TLS loopback, FE production `Njc0ZuiuLg6t4MG1bWLIA`, `0` console/page error, `0` lỗi 5xx BE):

| Ca QA | Đối tượng kiểm chứng | Số liệu thực tế (`runtime/summary.json`) | Kết quả |
| :-: | :-- | :-- | :-: |
| `C7A-01` (Provider) | Booking thật `#1` → `BOOKING_CREATED` → Dropdown, `/dashboard/notifications`, `<dialog open>` & deep-link | Unread `1 → 0` đồng bộ Page + Header Dropdown; `DB read_at` cập nhật; `<dialog open>` và `<main>` có `0` `"Dữ liệu mô phỏng"`, `0` `"PawCare Studio"`, `0` `"Dane Nguyen"`; deep-link tới `/dashboard/bookings`; đủ `Cache-Control: private, no-store, max-age=0` & `Vary: Cookie` | **PASS** |
| `C7A-01` (Customer) | Confirm booking `#1` → `BOOKING_CONFIRMED` → chuông `DiscoveryHeader`, `/notifications`, `/bookings/1?fromNotification=3`, `read-all` | Badge Discover `1`; toàn bộ `document.body` trên `/notifications` và `/bookings/1?fromNotification=3` có `0` `"Công cụ dữ liệu mô phỏng"`, `0` `"Dữ liệu mô phỏng"`, `0` `<aside>` mock tools; `InboxReturnLink` quay về `/notifications`; `PATCH /read-all` `200 OK` gửi `{ upToId: "3" }` → `{ markedCount: 1, unreadCount: 0 }`, DB unread `0` | **PASS** |
| `C7A-02` | `FE-054` Push Preference Persistence & fallback `pushAvailable: false` trên cả 4 vai trò | `CUSTOMER` (`/notifications` + đồng bộ `/account`), `PROVIDER_OWNER` (`/dashboard/notifications`), `PROVIDER_STAFF` (`/security`), `ADMIN` (`/security`): `PATCH` ON/OFF `200 OK`; DB `notification_preferences` khớp (`push_enabled = true`, `push_enabled_at IS NOT NULL` khi bật; `false`, `NULL` khi tắt); hộp fallback `pushAvailable === false` hiển thị trên cả 4 vai trò | **PASS** |
| `C7A-03` | Guest `0` request thừa, cách ly đổi phiên `A → B`, hồi quy `DiscoveryHeader` Chromium & WebKit (`390px` & `1440px`) | Guest `/discover`: `0` request `/api/bff/notification*`, `0` lỗi `401`, bấm chuông → `/login?next=%2Fnotifications`. Đổi phiên `Customer A → Customer B`: `0` tiêu đề/badge rò rỉ (`0 chưa đọc`, badge Discover ẩn). Chromium & WebKit (`390×844`, `1440×1000`): `overflowPx = 0`, chuông `36px`, menu `<details>` `390px` mở/đóng outside-click & `Escape` chuẩn (`FE037-B01`) | **PASS** |

## 5. Tham chiếu Bundle ngoài Git & Ranh giới trung thực

- **Bundle chứng cứ QA ngoài Git**: `/Users/tom/Desktop/PawFlow-Workspace/QA-runtime-cum7a-20261207-01/` (gồm `run-cum7a-qa.mjs`, log 8 cổng + `gate2b-bff-shared-store.log`, `runtime/summary.json`, `provenance.json`, `postcheck-audit.json`, `manifest.json`, `final-secret-scan.json` với `secretFindingsCount = 0`, và 16 ảnh chụp màn hình). Container PostgreSQL 16 tạm và toàn bộ cổng kiểm thử (`5451`, `3188`, `3192`, `34688`, `34692`) đã được dọn sạch hoàn toàn.
- **Ranh giới phạm vi trung thực**:
  - Cụm 7A hoàn thành **Phần A của `FE-034`** (Live Notification Inbox + Unread Badge + Read/Read-All + Deep-links + Chuông `DiscoveryHeader`) và **cài đặt/lưu trữ tùy chọn + fallback của `FE-054`**.
  - Phần **Live Reviews & Complaints** cùng route `/dashboard/reviews` thuộc **Cụm 7B** nối tiếp của `FE-034` (tạm thời trong Cụm 7A mọi target `REVIEW` phía Provider điều hướng an toàn về `/dashboard/profile`).
  - Phần đăng ký/thu hồi **FCM Web Push device token** trên trình duyệt (Service Worker / Firebase Messaging SDK) thuộc phạm vi `FE-048` / `FE-049`; trong môi trường hiện tại khi `pushAvailable === false`, tùy chọn bật/tắt vẫn được lưu bền vững trên bảng `notification_preferences` và hộp thư In-App nhận đầy đủ 100% thông báo.
