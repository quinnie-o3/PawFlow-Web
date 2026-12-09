# FE-044 — Hồ sơ Bàn giao Kỹ thuật Frontend & BFF (`PawFlow Web`)

- **Hệ thống:** PawFlow — Pet Care Service Booking And Management (Khóa luận tốt nghiệp UIT AEP)
- **Kho mã nguồn:** `PawFlow-Web` (Next.js `16.3.8`, React `19.2.8`, TypeScript `5`, Tailwind CSS `v4`) · **Backend đối xứng:** `PawFlow-API` (`79696cf8`, `17` migrations, `121` OpenAPI endpoints)
- **Tài liệu liên kết trực tiếp:** [README.md](../README.md) · [FE-018-060-screen-contract-traceability-matrix.md](FE-018-060-screen-contract-traceability-matrix.md) · [FE-059-operations-runbook.md](FE-059-operations-runbook.md)

---

## 1. Cấu trúc Thư mục & Phân tầng Trách nhiệm

```text
PawFlow-Web/
├── database/bff/                   # Schema PostgreSQL 16 cho pawflow_bff.sessions (001, 002, check.sql)
├── docs/                           # Bộ tài liệu đặc tả, nghiệm thu từng cụm & sổ tay vận hành
├── locale/vi.json                  # Từ điển bản địa hóa tiếng Việt 100% giao diện & lỗi chuẩn hóa
├── public/
│   ├── firebase-messaging-sw.js    # Zero-package Web Push Service Worker (0 importScripts CDN)
│   └── dashboard/, icons/, ...     # Tài sản tĩnh đã tối ưu hóa (FE-039)
├── scripts/
│   ├── bff-db.mjs                  # CLI migrate / check / cleanup bảng pawflow_bff.sessions
│   ├── e2e-4roles-smoke.mjs        # Automated Multi-Role E2E Suite 9 kịch bản S01..S09 (FE-036)
│   ├── verify-traceability-docs.mjs# Cổng kiểm toán tự động đối soát mã nguồn ↔ tài liệu
│   ├── test-staff-admin.mjs        # Gate 1 (204 unit tests)
│   ├── test-account-session.mjs    # Gate 2 (111 unit tests) + Gate 2b (--shared-store PG16)
│   ├── test-bff-store.mjs          # Kiểm thử lease lock & AES-256-GCM trên PG16 thật
│   ├── test-bff-http.mjs           # Kiểm thử hợp đồng HTTP BFF, CSRF, RBAC projection
│   ├── test-provider.mjs           # Gate 3 (136 unit tests)
│   ├── test-booking.mjs            # Gate 4 (59 unit tests)
│   └── test-search.mjs             # Gate 5 (113 unit tests — Search, Push, CSP, Taxonomy, WCAG)
├── src/
│   ├── proxy.ts                    # Next.js 16 Proxy: Dynamic Nonce CSP + Layer-1 Route Gate
│   ├── app/                        # 37 page.tsx (35 màn hình + 2 điều phối/redirect) + 4 boundaries + 2 API Route Handlers
│   ├── components/                 # Shared Header, Sidebar, AccountMenu (WCAG 2.1 AA), UserAvatar, DashboardDialog, AuthPageLayout
│   ├── features/                   # 20+ module nghiệp vụ theo domain & 4 vai trò (bao gồm thanh toán mô phỏng/QR, onboarding, nhân sự, Staff 3 mục)
│   └── lib/
│       ├── api/                    # config.ts, transport.ts, errors.ts, identity.ts, queryCache.ts
│       ├── observability/          # correlation.ts (X-Request-ID ↔ X-Correlation-Id), errorReport.ts
│       ├── security/               # headers.ts (Dynamic Nonce CSP, HSTS, API/SW security headers)
│       ├── server/bff/             # handler.ts (104 BFF ops, gồm PUT/GET/POST/PATCH/DELETE), store.ts (PG16 AES-256-GCM)
│       └── a11y/                   # accessibility.test.tsx (WCAG 2.1 AA regression tests)
├── .env.example                    # Danh mục mẫu 14 khóa biến môi trường (cùng NODE_ENV = 15 biến)
├── next.config.ts                  # poweredByHeader: false, SW headers (productionBrowserSourceMaps mặc định false của Next.js, 0 .map trong .next/static/)
└── package.json                    # 5 runtime deps: next, react, react-dom, lucide-react, pg
```

---

## 2. Kiến trúc 5 Shells & Bất biến Hình học Giao diện

Mọi tuyến giao diện được phân nhóm vào đúng **5 Shells** độc lập, áp dụng chuẩn WCAG 2.1 AA (`FE-038`), skip-link đồng bộ và bất biến kích thước kiểm đo trên `1440×900` và `390×844`:

| STT | Shell | Thành phần Layout | Landmark `<main>` & Skip-Link | Bất biến Hình học & Vai trò |
| :-: | :-- | :-- | :-- | :-- |
| 1 | **Public / Discovery Shell** | `src/app/(customer)/(discovery)/layout.tsx` (`DiscoveryHeader`, `DiscoveryFooter`) | `#discovery-content` | Public + nút chuông `<Bell>` định tuyến theo vai trò; `overflowPx === 0` ở `390×844` |
| 2 | **Customer Account Shell** | `src/app/(customer)/(account-workspace)/layout.tsx` (`CustomerShell`, `CustomerHeader`, `CustomerSidebar`) | `#customer-content` | `CUSTOMER` (`/account`, `/account/pets`, `/bookings*`, `/notifications*`); lề responsive `32/24/16px` |
| 3 | **Provider Dashboard Shell** | `src/app/dashboard/layout.tsx` (`Header`, `Sidebar`, `AccountMenu`) | `#dashboard-main` | `PROVIDER_OWNER` (`/dashboard/*`, gồm `/dashboard/staff`); **`Header = 68px`**, **`Sidebar = 285px`** (thu gọn `80px`, `7` mục điều hướng), lề `32/24/16px` (`xl:px-8 sm:px-6 px-4`) |
| 4 | **Staff Shell** | `src/app/staff/layout.tsx` (`StaffShell`, `StaffHeader`, `StaffSidebar`, `AccountMenu`) | `#staff-main` | `PROVIDER_STAFF` (`/staff/bookings`, `/staff/services`, `/staff/profile`); **`Header = 68px`**, **`Sidebar = 285px`**, `<UserAvatar />` dữ liệu phiên thật |
| 5 | **Admin Shell** | `src/app/admin/layout.tsx` (`AdminShell`, `AdminHeader`, `AdminSidebar`, `AccountMenu`) | `#admin-main` | `ADMIN` (`/admin/*`); **`Header = 68px`**, **`Sidebar = 285px`**, lề đồng bộ, tiêu đề sạch `"PawFlow Admin — Quản trị hệ thống"` |

*(Các trang xác thực `/login`, `/register`, `/register/verify-email` sử dụng `AuthPageLayout` với cân bằng chiều cao 2 cột `heightDiffPx === 0` trên `1440×900` và `1024×768`; trang `/security` phục vụ chung cả 4 vai trò đã đăng nhập.)*

---

## 3. Luồng Auth, Session BFF, CSRF & Refresh Lock Liên tiến trình

### 3.1. Lưu trữ phiên trên PostgreSQL 16 (`pawflow_bff.sessions`)
- `src/lib/server/bff/store.ts` mã hóa cặp `{ accessToken, refreshToken }` bằng **AES-256-GCM** (IV ngẫu nhiên 12 byte, `AAD = id_hash` là SHA-256 của cookie opaque 43 ký tự base64url) bằng khóa `BFF_TOKEN_ENCRYPTION_KEY`.
- Mọi phản hồi từ `/api/bff/*` đều gắn `Cache-Control: private, no-store, max-age=0`, `Vary: Cookie`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`.
- Xoay cookie chống Session Fixation (`002_login_rotation.sql`): sau khi `POST /api/bff/auth/login` hoặc `/register` xác thực thành công với `PawFlow-API`, BFF phát hành cookie mới, lưu liên kết `previous_id_hash`/`previous_generation`, và vô hiệu hóa cookie cũ.

### 3.2. Chống CSRF & Lease Lock làm mới token đa tiến trình
- **CSRF (`trustedOrigin()` trong `handler.ts` & `recoveryProxy.ts`)**: mọi request non-GET (`POST`, `PUT`, `PATCH`, `DELETE`) bắt buộc có `Origin` khớp chính xác `BFF_APP_ORIGIN` và `Sec-Fetch-Site` thuộc `same-origin` hoặc `none` (vi phạm trả ngay `403 CSRF_REJECTED`).
- **Refresh Lock liên tiến trình (`store.access()`)**: khi access token hết hạn (`JWT_ACCESS_TOKEN_TTL_SECONDS = 900s`), đúng **1** Web worker giành được lease `state = 'refreshing'` (`lease_until = +20s`, `authenticating = +25s`), gọi `POST /auth/refresh` một lần duy nhất lên `PawFlow-API`, đối chiếu `GET /auth/me` khớp `user_id`, rồi giải phóng lease cho các request đang chờ. Nếu worker chết giữa chừng (`SIGKILL`), `store.read()` tự fail-closed thu hồi row sau khi hết cửa sổ lease, tuyệt đối không tái sử dụng refresh token đã quay vòng.
- **Không refresh khi `403`**: mã lỗi `403 FORBIDDEN` từ BE giữ nguyên phiên hiện hành và không kích hoạt `refresh` hay `revoke`; chỉ `401` mới kích hoạt thu hồi phiên BFF (`store.revoke()`).

### 3.3. Cách ly danh tính & Bảo vệ đường dẫn 2 lớp
- **Layer 1 (`src/proxy.ts`)**: kiểm tra hình thức cookie phiên (`BFF_SESSION_COOKIE_PATTERN`) trước khi render layout bảo vệ; nếu thiếu/hỏng thì redirect `307` về `/login?next=<sanitized>` (`sanitizeNextPath` chặn Open-Redirect CWE-601, path traversal và auth loops).
- **Layer 2 (`SessionProvider` + `evaluateSessionGuard` trong `src/features/session/routeAccess.ts`)**: xác thực thật qua `POST /api/bff/session`, kiểm tra vai trò đích (`CUSTOMER`, `PROVIDER_OWNER`, `PROVIDER_STAFF`, `ADMIN`), hiển thị màn hình `403` + link `roleHome` khi sai vai trò (không đá về `/login` gây mất phiên).

---

## 4. Quản trị Trạng thái Client: `privateCache`, BroadcastChannel, `uncertain reconcile` & Bảo toàn `BIGINT`

- **`privateCache` Epoch + Scope (`src/lib/api/queryCache.ts`)**:
  - Mỗi phiên đăng nhập gắn cặp `(epoch, scope = userId:role)`. Mọi lời gọi đọc riêng tư lấy `ticket = privateCache.ticket(key)` trước khi fetch và chỉ ghi vào cache qua `privateCache.write(ticket, value, freshness)` nếu `epoch` & `scope` chưa đổi (ngăn hoàn toàn rò rỉ phản hồi trễ khi chuyển tài khoản hoặc đăng xuất).
  - Các tab đồng bộ trạng thái phiên tức thời qua `BroadcastChannel` (`src/features/session/client.ts`): đăng xuất, đổi mật khẩu (`POST /api/bff/auth/change-password`), đăng xuất mọi thiết bị (`POST /api/bff/auth/logout-all`) hoặc thu hồi phiên hiện tại xóa sạch `privateCache` và dọn sạch state Web Push trên mọi tab.
- **Cơ chế `uncertain reconcile` sống qua đóng/mở dialog (`FE-032`, `FE-033`, `FE-034`, `FE-052`, `FE-053`)**:
  - Khi thao tác ghi không có `Idempotency-Key` (tạo/sửa dịch vụ, cập nhật hồ sơ, duyệt/từ chối/hoàn thành lịch hẹn, quản trị admin, phản hồi đánh giá, gửi đánh giá/khiếu nại) gặp lỗi mạng/timeout/5xx, UI **tuyệt đối không tự retry mù quáng**.
  - Trạng thái khóa `uncertain` được lưu ở cấp feature store (sống sót kể cả khi người dùng đóng và mở lại `<dialog>`), buộc người dùng đối soát trực tiếp từ nguồn thật (`source-observed` → `saved` hoặc `no-candidate-observed`) trước khi mở lại quyền gửi.
  - Với `POST /api/bff/bookings`, client gắn `Idempotency-Key` hợp lệ (`/^[A-Za-z0-9_-]{16,128}$/`) cho phép gửi lại cùng một yêu cầu an toàn mà không tạo trùng lịch hẹn.
- **Bảo toàn `BIGINT` dạng `string` (`validBigIntId`)**:
  - Toàn bộ khóa chính từ PostgreSQL (`id`, `userId`, `petId`, `slotId`, `bookingId`, `reviewId`, `complaintId`, `notificationId`, `pushDeviceId`) được kiểm định bằng `/^[1-9]\d{0,18}$/` (`<= 9223372036854775807`) và truyền/lưu hoàn toàn dưới dạng `string` ở cả BFF lẫn client decoders để không bao giờ mất độ chính xác vượt `Number.MAX_SAFE_INTEGER`.

---

## 5. Dynamic Nonce CSP, Error Taxonomy `400..5xx` & Cầu nối Correlation-ID

- **Dynamic Nonce CSP (`src/proxy.ts`, `src/lib/security/headers.ts`, `src/app/layout.tsx`)**:
  - Mỗi request HTML sinh `nonce` ngẫu nhiên gắn vào header `Content-Security-Policy` và `x-nonce` → `RootLayout` xuất `<meta name="csp-nonce">` để `loadTurnstileScript.ts` nạp `https://challenges.cloudflare.com/turnstile/v0/api.js` đúng `nonce`.
  - Production `script-src`: `'self' 'nonce-<PER_REQUEST>' https://challenges.cloudflare.com` (cấm `'unsafe-inline'`, `'unsafe-eval'`, `'strict-dynamic'`).
  - `Strict-Transport-Security` và `upgrade-insecure-requests` chỉ phát khi thực sự chạy HTTPS production (`isHttpsRequest` chỉ tin `X-Forwarded-Proto` khi `BFF_TRUST_PROXY_HEADERS=true`).
  - `next.config.ts` khai báo tường minh `poweredByHeader: false`, còn browser sourcemaps tắt theo mặc định của Next.js (`productionBrowserSourceMaps` mặc định `false`, kiểm chứng thực tế `0` tệp `.map` trong `.next/static/`).
- **Error Taxonomy thống nhất (`src/lib/api/errors.ts`, `src/lib/api/transport.ts`)**:
  - Chuẩn hóa toàn bộ dải mã lỗi `400 INVALID_REQUEST`, `401 SESSION_ENDED`, `403 FORBIDDEN / CSRF_REJECTED`, `404 NOT_FOUND`, `409 CONFLICT`, `422 UNPROCESSABLE_ENTITY`, `429 RATE_LIMITED` (đọc `Retry-After`), và `5xx SERVER_ERROR / NETWORK_ERROR` (kèm `Mã tham chiếu: <correlationId>`).
  - `src/lib/observability/errorReport.ts` lọc sạch email, số điện thoại, token và stack trace trước khi ghi nhận phía client.
  - 4 Error Boundaries tiếng Việt (`src/app/error.tsx`, `src/app/global-error.tsx`, `src/app/admin/error.tsx`, `src/app/not-found.tsx`).
- **Cầu nối Correlation-ID (`src/lib/observability/correlation.ts`)**:
  - Khớp biểu thức `P3-BE09` của `PawFlow-API` (`/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/`).
  - Client gửi `X-Request-ID` / `X-Correlation-Id` → BFF/Recovery chuyển tiếp `X-Request-ID` lên BE → BE lưu vào `admin_activity_logs.metadata->>'requestId'` và phản hồi ngược lại cho client trên cả `X-Correlation-Id` lẫn `X-Request-ID`.

---

## 6. Kiến trúc Web Push (`FE-048`, `FE-049`, `FE-050`, `FE-054`, `FE-056`) & Push Fallback 3 Trình duyệt

- **Zero-Package REST Adapter (`src/features/push/transport.ts`)**:
  - Sinh `FID` 22 ký tự base64url chuẩn Firebase Installations (`/^[c-f][A-Za-z0-9_-]{21}$/`).
  - Thực thi đúng thứ tự: `ensurePushSubscription(...)` **trước** `createOrReuseFirebaseInstallation(...)` để không tạo cuộc gọi FIS thừa khi `PushManager.subscribe` thất bại.
  - **Bảo mật FIS RAM-only (`FE-055`)**: `authToken` và `refreshToken` của FIS v2 chỉ lưu trong `Map` trên RAM (xóa ngay khi logout/đổi tài khoản); `localStorage["pawflow.push.installation.v1"]` chỉ lưu đúng 5 khóa metadata không nhạy cảm (`projectId`, `appId`, `fid`, `subscriptionEndpoint`, `updatedAt`).
- **3 Lớp Chống Trùng Toast & Đồng bộ Inbox (`public/firebase-messaging-sw.js`, `src/features/push/delivery.ts`, `PushProvider.tsx`)**:
  1. SW chọn duy nhất 1 tab đang focus gắn `claimToast: true`.
  2. `ToastDeduplicator` trong từng tab (TTL `60s`, LRU `100` khóa `notificationId`).
  3. `BroadcastChannel("pawflow-push")` với tie-breaker (`focused → claimedAt → senderId`) thu hồi ngay Toast thừa.
  - Cold-open deep-link định tuyến an toàn qua `/security?pushNotification=...` (tuyến duy nhất nhận đủ 4 vai trò) rồi xóa query bằng `history.replaceState` và điều hướng nội bộ; không bao giờ tin URL từ payload push.
- **Permission Gate & Fallback 3 Trình duyệt (`Chromium`, `WebKit/Safari`, `Firefox`)**:
  - Luôn gọi `Notification.requestPermission()` trước khi `PATCH /api/bff/notification-preferences { pushEnabled: true }`.
  - Khi trình duyệt không hỗ trợ Web Push, quyền bị từ chối (`denied`), biến `NEXT_PUBLIC_FIREBASE_*` chưa cấu hình (`unconfigured`), hoặc bật kill-switch (`NEXT_PUBLIC_ENABLE_PUSH=false`), giao diện giải thích trung thực trạng thái và đảm bảo **In-App Notification Inbox hoạt động 100%**.
  - Lưu ý riêng WebKit/Safari: chỉ đăng ký push trên HTTPS hợp lệ và yêu cầu tương tác người dùng trực tiếp cho `requestPermission()`; đã kiểm định đầy đủ trên ma trận 3 trình duyệt (`docs/FE-050-056-push-delivery-e2e-qa.md`).

---

## 7. Quy trình Chạy E2E, Kiểm toán Tài liệu & Đối chiếu Vận hành

### 7.1. Chạy E2E 4 Vai trò (`scripts/e2e-4roles-smoke.mjs`)
- **Chế độ Ephemeral PG16 tự chứa (mặc định)**: tự khởi tạo container `postgres:16-alpine` với tên DB khớp `^pawflow_qa_`, chạy 17 migrations + `demo-seed.cjs` từ `PAWFLOW_API_DIR` (mặc định `../PawFlow-API`), migrate `pawflow_bff.sessions`, bật BE (`MockPushProvider`) và FE production server qua loopback TLS, chạy đủ **9 kịch bản `S01..S09`** trên Chromium rồi dọn sạch 100% tiến trình, cổng và container trong khối `finally`:
  ```bash
  node scripts/e2e-4roles-smoke.mjs \
    --output-json ../QA-e2e-summary.json \
    --screenshots-dir ../QA-e2e-shots \
    --runtime-dir ../QA-e2e-runtime
  ```
- **Chế độ Attached**: chỉ định `E2E_WEB_URL` và `E2E_API_URL` (hoặc `--web-url`, `--api-url`) để chạy lên stack đang bật sẵn (mọi DB URL truyền kèm vẫn bị khóa bắt buộc khớp `^pawflow_qa_`):
  ```bash
  E2E_WEB_URL=https://localhost:3443 E2E_API_URL=https://localhost:8443 \
    node scripts/e2e-4roles-smoke.mjs --output-json ../QA-e2e-summary.json
  ```

### 7.2. Kiểm toán Tự động Tài liệu ↔ Mã nguồn
```bash
node scripts/verify-traceability-docs.mjs
```
Kiểm chứng tự động 1-1: đã xóa sạch `PawPal-Web`, không rò rỉ đường dẫn máy cá nhân/secret, khớp chính xác `37` `page.tsx`, `4` boundaries, `107` server ops (`104` BFF + `3` recovery), `15` biến môi trường và `121` BE OpenAPI endpoints (`116` consumed + `5` unconsumed).

### 7.3. Đối chiếu chéo với Sổ tay Vận hành (`FE-059`)
Toàn bộ quy trình triển khai 4 tầng (**BE DB → BE API → BFF DB → FE Next.js**), bảng 15 biến môi trường & biến BE đối xứng, ma trận **Rollback Case A / Case B / Case C** (gồm thu hồi đồng bộ `auth_sessions` ↔ `pawflow_bff.sessions`), **Secret Rotation Playbook** (đặc biệt lưu ý **cấm xoay định kỳ `PUSH_REGISTRATION_HASH_KEY`** và xoay bảo trì ngắn `BFF_TOKEN_ENCRYPTION_KEY`), và **Service Worker Kill-Switch 2 tầng** được quy định chi tiết tại [docs/FE-059-operations-runbook.md](FE-059-operations-runbook.md).
