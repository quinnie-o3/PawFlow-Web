# FE-040, FE-055, FE-057 & FE-058 — Báo cáo Kiểm định Cụm 9A (Dynamic Nonce CSP & Security Headers, Gỡ Tàn Dư Demo/Mock Live & FIS RAM Storage, Ma Trận Error Taxonomy `400..5xx` & Cầu Nối `X-Request-ID` ↔ `X-Correlation-Id` + Error Boundaries)

## 1. Phạm vi, Kiến trúc & Provenance

Đợt triển khai **Cụm 9A (Commit #7 trên nhánh `PR #32`)** hoàn tất củng cố bảo mật lớp trình duyệt và tiêu đề phản hồi **`FE-040`**, gỡ sạch tàn dư đường dẫn minh họa/mock trên giao diện live đồng thời chuyển khóa xác thực Firebase Installations v2 vào bộ nhớ RAM **`FE-055`**, chuẩn hóa ma trận phân loại lỗi `400..5xx` kết hợp 4 Error Boundaries / 404 tiếng Việt **`FE-057`**, và thiết lập cầu nối truy vết `X-Request-ID` ↔ `X-Correlation-Id` hai chiều không cần chỉnh sửa backend **`FE-058`**.

Toàn bộ triển khai tuân thủ nghiêm ngặt ranh giới kiến trúc và hình học của hệ thống:
1. **Bảo toàn 100% hạ tầng nền & hình học Shell**: `0` thay đổi đối với `package.json`, `package-lock.json`, `database/bff/*`, `scripts/bff-db.mjs`, `.env*`, `src/app/page.tsx` và `PawFlow-API`. Hình học bảo vệ được kiểm đo thực tế trên trình duyệt desktop `1440×900` (`Header === 68px`, `Sidebar === 285px`, đủ `7` mục điều hướng, `StaffHeader === 68px`) và mobile `390×844` (`overflowPx === 0`).
2. **Bảo mật theo chiều sâu (Defense-in-Depth) ngay tại Next.js 16 Proxy & App Router**: sinh `nonce` mật mã duy nhất cho từng request HTML trong `src/proxy.ts`, truyền xuống `src/app/layout.tsx` (`<meta name="csp-nonce">`) và `loadTurnstileScript.ts` mà không sử dụng `'unsafe-inline'`, `'unsafe-eval'` hay `'strict-dynamic'` trong `script-src` ở môi trường production.
3. **Quan sát lỗi sạch PII & truy vết xuyên tầng tới PostgreSQL 16**: mọi request qua transport, BFF và recovery proxy đều mang mã tương quan tuân thủ đúng biểu thức chính quy `P3-BE09` của `PawFlow-API` (`/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/`), ghi thẳng vào `admin_activity_logs.metadata->>'requestId'` và hiển thị `"Mã tham chiếu: <correlationId>"` trên giao diện khi phát sinh lỗi `5xx` hoặc mất kết nối.

| Thành phần | Giá trị xác minh |
| :-- | :-- |
| Run ID & Ngày thực nghiệm | `cum9a-20261208-01` · 08/12/2026 (`Asia/Ho_Chi_Minh`) |
| Nhánh FE & Commit nền (`PR #32`) | `fix/fe-032-035-053-reconcile-cache-bigint-qa` · Commit #6 `0b9657acea9313c21eedff2c11dfb826961a43cd` · Base `origin/dev` `1c156e2229349f25b8e65ae8b1e7600b4cbe4464` |
| Phạm vi Commit #7 | 46 tệp modified + 8 tệp mới + báo cáo này (tổng **55 tệp**; `0` phụ thuộc gói mới, `0` chỉnh sửa `PawFlow-API`) |
| SHA-256 `git diff` (46 tệp modified) | `1313dfac29c214a9c0c64cbdce563660b89e5a90a0d02f491084d1b3338f7ece` |
| Bản dựng Next.js (`16.3.8`) | `gate7BuildId = 7T55W3WtNNbcdchjOow5M` (đồng bộ `.next/BUILD_ID` trên đĩa, `0` browser sourcemap trong `.next/static`) · `httpsQaBuildId = I-SSCNdedGY70_flbLL-5` (HTTPS production QA) |
| BE (`PawFlow-API`, `0` chỉnh sửa) & CSDL QA | `79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`dist/main.js`) · PostgreSQL `16-alpine` cô lập (`17` migrations BE + runtime role BFF) |
| Gói bằng chứng QA ngoài Git | `QA-runtime-cum9a-20261208-01` (`final-secret-scan.json`: `secretFindingsCount = 0`) |

---

## 2. Dynamic Nonce CSP, Security Headers, Dọn Dẹp Mock Live & FIS RAM Storage (`FE-040` & `FE-055`)

### 2.1 Dynamic Nonce CSP & Bộ Tiêu Đề Bảo Mật (`src/lib/security/headers.ts`, `src/proxy.ts`, `src/app/layout.tsx`, `next.config.ts`, `loadTurnstileScript.ts`)
- **Xoay vòng Nonce trên từng request HTML**: `generateCspNonce()` sinh chuỗi base64 mật mã riêng cho mỗi request đi qua `src/proxy.ts` (`nonce1 !== nonce2`), chuyển vào header nội bộ `x-nonce` để `RootLayout` (`src/app/layout.tsx`) gắn vào `<meta name="csp-nonce">` và `loadTurnstileScript.ts` đọc động khi nạp Cloudflare Turnstile `<script id="cf-turnstile-api">`.
- **Chính sách CSP production nghiêm ngặt**:
  - `script-src 'self' 'nonce-<PER_REQUEST_NONCE>' https://challenges.cloudflare.com` — **0 `'unsafe-inline'`**, **0 `'unsafe-eval'`**, **0 `'strict-dynamic'`** ở production.
  - `connect-src` chỉ mở đúng danh sách cho phép: `'self'`, origin hợp lệ tách từ `NEXT_PUBLIC_API_URL`, `https://firebaseinstallations.googleapis.com`, `https://fcmregistrations.googleapis.com` và `https://challenges.cloudflare.com`.
  - `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`, `worker-src 'self'`, `frame-src https://challenges.cloudflare.com`.
- **Khóa HTTPS & chống giả mạo Proxy Header**: `Strict-Transport-Security: max-age=31536000; includeSubDomains` và chỉ thị `upgrade-insecure-requests` chỉ phát khi thực sự chạy production HTTPS; `isHttpsRequest(...)` chỉ tin `X-Forwarded-Proto` khi biến môi trường `BFF_TRUST_PROXY_HEADERS=true`.
- **Cô lập tuyến API & Service Worker + tắt `X-Powered-By`**:
  - `next.config.ts` đặt `poweredByHeader: false` và `productionBrowserSourceMaps: false`.
  - `/firebase-messaging-sw.js` áp dụng `default-src 'none'; script-src 'self'; connect-src 'self'`, `X-Content-Type-Options: nosniff` và `Cache-Control: no-cache, no-store, must-revalidate`.
  - Toàn bộ phản hồi `/api/bff/*` và `/api/recovery/*` áp dụng `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` và `Cache-Control: no-store`.

### 2.2 Gỡ Sạch Tàn Dư Demo/Mock Live & Bảo Toàn Hình Học Shell (`FE-055`)
- **Vô hiệu hoàn toàn nhánh minh họa ở giao diện live**: loại bỏ nhánh `?catalog=demo`, `?fromInbox=`, thành phần `<SourceNotice />`, `<DemoTools>`, dải cảnh báo mock ở `CustomerShell.tsx`, nhãn mock mặc định ở `DashboardDialog.tsx`, tiêu đề metadata `"Giao diện mô phỏng"` trên `/admin/*` (chuẩn hóa thành `"PawFlow Admin — Quản trị hệ thống"`), nút Google OAuth chết trên `/register`, và 3 liên kết footer cũ dùng `?categoryId=bath|groom|boarding` (chuyển sang `/discover?q=...` trả `200 OK`).
- **Dữ liệu người dùng thật từ `useSession()` & `<UserAvatar />`**: thay thế toàn bộ tên/ảnh mẫu (`"Dane Nguyen"`, `"Ngọc Mai"`, `ngoc-mai.png`) trên `Sidebar.tsx`, `CustomerHeader.tsx`, `CustomerSidebar.tsx`, `StaffHeader.tsx`, `StaffSidebar.tsx` bằng họ tên/vai trò phiên thật và `<UserAvatar />`, giữ nguyên tuyệt đối bố cục và kích thước Shell (`Header === 68px`, `Sidebar === 285px`, đủ `7` mục menu, `StaffHeader === 68px`).

### 2.3 Chuyển FIS Token vào Bộ Nhớ RAM (`src/features/push/transport.ts`, `src/features/push/push.test.ts`)
- `authToken` và `refreshToken` nhận từ Firebase Installations Service (FIS v2) chỉ lưu trong `Map` trên RAM theo khóa `projectId|appId|fid` và bị xóa sạch ngay khi người dùng đăng xuất hoặc chuyển danh tính tài khoản.
- `localStorage["pawflow.push.installation.v1"]` chỉ lưu đúng 5 khóa metadata không nhạy cảm: `projectId`, `appId`, `fid`, `subscriptionEndpoint`, `updatedAt` (`"authToken" in stored === false`, `"refreshToken" in stored === false`).

---

## 3. Ma Trận Error Taxonomy `400..5xx`, Cầu Nối `X-Request-ID` ↔ `X-Correlation-Id` & Error Boundaries (`FE-057` & `FE-058`)

### 3.1 Bảng Ánh Xạ Error Taxonomy Thống Nhất (`src/lib/api/errors.ts`, `src/lib/api/transport.ts`, `authApi.ts` & các domain wrapper)

| Nhóm HTTP / Loại lỗi | Mã chuẩn hóa (`code`) | Hành vi & thông điệp tiếng Việt chuẩn |
| :-: | :-- | :-- |
| `400` | `INVALID_REQUEST` | Thông điệp kiểm định dữ liệu thân thiện; khắc phục hoàn toàn lỗi ghép chuỗi lặp `400` ở `authApi.ts` |
| `401` | `SESSION_ENDED` | Thông báo phiên đăng nhập kết thúc, kích hoạt rào chắn phiên và xóa bộ đệm riêng tư |
| `403` | `FORBIDDEN` / `CSRF_REJECTED` | Từ chối truy cập rõ ràng theo quyền hoặc chính sách CSRF, không tự retry |
| `404` | `NOT_FOUND` (hoặc mã nghiệp vụ như `BOOKING_NOT_FOUND`) | Thông báo không tìm thấy tài nguyên cụ thể |
| `409` | `CONFLICT` (hoặc mã nghiệp vụ như `SERVICE_CATEGORY_NAME_DUPLICATE`) | Giữ nguyên trạng thái biểu mẫu để người dùng xử lý xung đột |
| `422` | `UNPROCESSABLE_ENTITY` | Báo dữ liệu chưa đáp ứng ràng buộc nghiệp vụ |
| `429` | `RATE_LIMITED` | Đọc `Retry-After` (header ưu tiên hơn body) để hiển thị thời gian chờ hợp lệ |
| `5xx` / Mạng | `SERVER_ERROR` / `NETWORK_ERROR` | Thông điệp tiếng Việt thân thiện kèm **`Mã tham chiếu: <correlationId>`** để người dùng báo hỗ trợ |

### 3.2 Cầu Nối Correlation-ID Hai Chiều Khớp `P3-BE09` (`src/lib/observability/correlation.ts`, `handler.ts`, `recoveryProxy.ts`)
- `resolveCorrelationId(...)` xác thực theo đúng regex `P3-BE09` của `PawFlow-API` (`/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/`) và loại bỏ mọi giá trị không an toàn (chứa xuống dòng, khoảng trắng, ký tự điều khiển).
- Luồng xuyên tầng hoàn chỉnh (`0` sửa BE):
  1. Client (`transport.ts` / `session/client.ts`) tự sinh hoặc nhận `correlationId` và gắn header `X-Request-ID` cho mọi request.
  2. Server BFF (`src/lib/server/bff/handler.ts`) và Recovery Proxy (`src/features/auth/recovery/recoveryProxy.ts`) chuyển tiếp `X-Request-ID` lên `PawFlow-API`, đọc lại từ phản hồi upstream và xuất đồng thời cả `X-Correlation-Id` lẫn `X-Request-ID` trên 100% phản hồi thành công & lỗi.
  3. Mọi payload JSON lỗi do BFF/Recovery chuẩn hóa đều có cấu trúc `{ message, code, correlationId }` sạch hoàn toàn (`0` stack trace, `0` câu lệnh SQL, `0` token/cookie).
  4. Kiểm chứng trực tiếp với PostgreSQL 16: thao tác `POST /api/bff/admin/service-categories` với `X-Correlation-Id: qa-cum9a-audit-db8c0c7c` ghi bản ghi thật vào `admin_activity_logs` (`id = 8`, `action = SERVICE_CATEGORY_CREATED`, `metadata->>'requestId' = qa-cum9a-audit-db8c0c7c`).

### 3.3 Lọc PII/Bí Mật & 4 Error Boundaries / 404 Tiếng Việt (`errorReport.ts`, `app/error.tsx`, `global-error.tsx`, `not-found.tsx`, `admin/error.tsx`)
- `src/lib/observability/errorReport.ts` tự động che mờ email, số điện thoại, chuỗi ủy quyền, query chứa khóa nhạy cảm và lược bỏ hoàn toàn stack trace trước khi ghi nhận lỗi phía client.
- 4 giao diện xử lý lỗi tiếng Việt đồng bộ hệ thống thiết kế:
  - `src/app/error.tsx` & `src/app/global-error.tsx`: hiển thị mã tham chiếu/digest đã làm sạch và nút thử lại/quay về trang chủ.
  - `src/app/admin/error.tsx`: kế thừa cơ chế hiển thị mã tham chiếu an toàn trong khu vực quản trị.
  - `src/app/not-found.tsx`: giao diện 404 tiếng Việt với nút CTA chính `"Khám phá cơ sở dịch vụ"` chữ trắng `#ffffff` (`getComputedStyle === rgb(255, 255, 255)`) trên nền tím `#410075` (tương phản AAA > 12:1, vượt ghi đè unlayered `a { color: inherit; }`) và nút phụ `"Đăng nhập"` tương phản cao trên nền sáng.

---

## 4. Kết Quả 8 Cổng Kiểm Chứng Bắt Buộc & `Gate 2b`

Toàn bộ log kiểm chứng lưu tại gói bằng chứng ngoài Git `QA-runtime-cum9a-20261208-01` (`gates/`):

| Cổng | Lệnh kiểm tra | Kết quả | Chi tiết xác minh |
| :-: | :-- | :-: | :-- |
| 1 | `node scripts/test-staff-admin.mjs` | **PASS** | `200/200` tests pass, `0` fail |
| 2 | `node scripts/test-account-session.mjs` | **PASS** | `106/106` tests pass, `0` fail |
| 2b | `node scripts/test-account-session.mjs --shared-store` (PG16) | **PASS** | `bff-db.mjs` (`migrate=0`, `check=0`) + `106/106` shared-store & HTTP BFF policy tests pass (`0` fail) |
| 3 | `node scripts/test-provider.mjs` | **PASS** | `128/128` tests pass, `0` fail |
| 4 | `node scripts/test-booking.mjs` | **PASS** | `59/59` tests pass, `0` fail |
| 5 | `node scripts/test-search.mjs` | **PASS** | `103/103` tests pass, `0` fail (gồm `headers.test.ts`, `errorTaxonomy.test.ts`, `push.test.ts` kiểm tra FIS RAM-only, Nonce CSP, HSTS HTTPS-only, cầu nối correlation-id và redaction) |
| 6 | `npm run lint` | **PASS** | `0` lỗi, `0` cảnh báo ESLint |
| 7 | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` *(chạy cuối cùng sau QA)* | **PASS** | `gate7BuildId = 7T55W3WtNNbcdchjOow5M` khớp 100% `.next/BUILD_ID` trên đĩa, `0` browser sourcemap `.map` trong `.next/static` |
| 8 | `npx tsc --noEmit` + `git diff --check` + `git status` | **PASS** | `tsc = 0`, `git diff --check = 0`, tổng **`596/596` unit tests PASS** (`200 + 106 + 128 + 59 + 103`, `0` fail, `0` skipped) |

---

## 5. Kết Quả QA Runtime HTTPS Cô Lập (`C9A-01..C9A-03`)

Toàn bộ kịch bản được thực thi tự động bằng `run-cum9a-qa.mjs` trên stack cô lập (container tạm `postgres:16-alpine` `pawflow-cum9a-20261208-01`, `17` migrations BE, `TZ=Asia/Ho_Chi_Minh`, `PawFlow-API` @ `79696cf8`, proxy TLS loopback HTTPS, bản build `httpsQaBuildId = I-SSCNdedGY70_flbLL-5`, `0` sửa BE):

| Ca QA | Đối tượng kiểm chứng | Kết quả thực tế (`runtime/summary.json`) | Kết luận |
| :-: | :-- | :-- | :-: |
| `C9A-01` | Dynamic Nonce CSP, Full Security Headers & FIS RAM Storage | 2 request HTML liên tiếp sinh `nonce1 !== nonce2` (`48` ký tự), khớp `<meta name="csp-nonce">`, Turnstile `<script>` nhận đúng `nonce`, `script-src` production `0` `'unsafe-inline'`/`'unsafe-eval'`/`'strict-dynamic'`, HSTS & `upgrade-insecure-requests` bật trên HTTPS, `X-Powered-By` vắng mặt, SW & `/api/bff/*` & `/api/recovery/*` đủ bộ header bảo mật; duyệt `12` tuyến thực tế đạt `cspViolationsCount = 0`, `consoleErrors = 0`, `pageErrors = 0`; đăng ký Web Push trực tiếp trên trình duyệt lưu `localStorage["pawflow.push.installation.v1"]` chỉ chứa `["appId","fid","projectId","subscriptionEndpoint","updatedAt"]` (`hasAuthTokenKey = false`, `hasRefreshTokenKey = false`) | **PASS** |
| `C9A-02` | Vô hiệu `?catalog=demo`, Sạch Mock 100% & Hình học Shell 4 Vai Trò | `?catalog=demo` vô hiệu trên `/discover`, `/bookings`, `/notifications`; `0` `SourceNotice`, `0` `DemoTools`, `0` `"Dane Nguyen"`, `0` `"Ngọc Mai"`, `0` `ngoc-mai.png`, `0` nút Google OAuth chết trên `/register`; tiêu đề Admin sạch `"PawFlow Admin — Quản trị hệ thống"`; `3` liên kết footer `/discover?q=...` trả `200 OK`; desktop `1440×900` khóa chuẩn Provider (`headerHeightPx = 68`, `sidebarWidthPx = 285`, `sidebarNavItemsCount = 7`, tên thật `"Trần Minh Khoa"`) & Staff (`staffHeaderHeightPx = 68`, `<UserAvatar />`, tên thật `"Lê Thu Hà"`); mobile `390×844` đạt `overflowPx = 0` trên `/discover`, `/register`, `/khong-ton-tai-cum9a`, `/account`, `/dashboard`, `/staff/bookings`, `/admin` | **PASS** |
| `C9A-03` | Cầu nối `X-Request-ID` ↔ `X-Correlation-Id` vào PG16, Ma trận Lỗi `400..503` & 404/503 UI | Mutation thật `POST /api/bff/admin/service-categories` với `X-Correlation-Id: qa-cum9a-audit-db8c0c7c` trả `201`, khớp `X-Correlation-Id` + `X-Request-ID`, và ghi chính xác vào PostgreSQL 16 `admin_activity_logs` (`id = 8`, `action = SERVICE_CATEGORY_CREATED`, `metadata->>'requestId' = qa-cum9a-audit-db8c0c7c`); ma trận lỗi BFF thật `400 / 401 / 403 / 404 / 409 / 503` trả đúng `code` & `correlationId`; giao diện 503 hiển thị rõ `"API tạm thời chưa sẵn sàng. Điều kiện tìm kiếm được giữ lại. Mã tham chiếu: qa-cum9a-ui503-20261208."` (`ui503BannerViewportY = 438`); trang 404 tiếng Việt trả `404` với nút CTA chính `rgb(255, 255, 255)` trên nền `#410075` | **PASS** |

- **Tổng kết ảnh chụp & vệ sinh hạ tầng**: `14/14` ảnh PNG desktop và mobile (`01-discover-catalog-demo-live-desktop.png` đến `14-mobile-staff-bookings-390x844.png`) đã kiểm tra hợp lệ (`01` và `09` có SHA-256 khác biệt hoàn toàn, `08` chữ trắng sắc nét trên nền tím, `09` căn giữa khung lỗi 503 + Mã tham chiếu); `final-secret-scan.json` đạt `secretFindingsCount = 0`; container Docker tạm `pawflow-cum9a-20261208-01` và toàn bộ 5 cổng QA (`3091`, `3443`, `8091`, `8443`, `55432`) đã được dọn sạch `100%`.

---

## 6. Ranh Giới Trung Thực & Bàn Giao Staging (`FE-041`)

- **Đã hoàn tất & kiểm chứng cục bộ ở Cụm 9A (Commit #7)**: Dynamic Nonce CSP & bộ security headers đầy đủ (`FE-040`), dọn sạch nhánh demo/mock live + khóa FIS token vào RAM (`FE-055`), chuẩn hóa ma trận Error Taxonomy `400..5xx` + 4 Error Boundaries/404 tiếng Việt (`FE-057`), và cầu nối `X-Request-ID` ↔ `X-Correlation-Id` xuyên tầng vào PostgreSQL 16 `admin_activity_logs` cùng bộ lọc PII phía client (`FE-058`).
- **Bàn giao sang `FE-041` (Staging / Production Edge)**: cấu hình Cloudflare WAF, chứng chỉ TLS edge thật, định tuyến reverse proxy chuẩn với `BFF_TRUST_PROXY_HEADERS=true` tại tầng biên staging, và thu thập telemetry tập trung của môi trường vận hành.
