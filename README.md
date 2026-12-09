# PawFlow Web — Pet Care Service Booking And Management

Ứng dụng Frontend + Backend-for-Frontend (BFF) chính thức của hệ thống **PawFlow — Pet Care Service Booking And Management** (Khóa luận tốt nghiệp **UIT AEP**), phục vụ khép kín 4 vai trò người dùng (**Customer**, **Provider Owner**, **Provider Staff**, **Admin**) trên dữ liệu thời gian thực cùng `PawFlow-API`.

---

## 1. Kiến trúc Tổng quan

PawFlow Web được xây dựng trên **Next.js 16 (App Router)**, **React 19**, **TypeScript 5** và **Tailwind CSS v4** với mô hình phòng thủ nhiều lớp (**Defense-in-Depth**) và không phụ thuộc thêm gói bên thứ ba cho xác thực hay Web Push:

- **Tầng BFF & Phiên an toàn (`src/lib/server/bff/`)**:
  - Giữ hoàn toàn Access/Refresh JWT trên máy chủ tại bảng PostgreSQL `pawflow_bff.sessions` (mã hóa đối xứng **AES-256-GCM** với `AAD = id_hash`).
  - Trình duyệt chỉ giữ cookie phiên opaque `HttpOnly` (`__Host-pawflow-session` có cờ `Secure` trên production HTTPS; `pawflow-session` ở môi trường phát triển), `SameSite=Lax`, tuyệt đối không lưu JWT hay token phiên trong `localStorage`/`sessionStorage`.
  - Hỗ trợ khóa làm mới phiên liên tiến trình (`refresh` lease lock), xoay cookie chống fixation sau đăng nhập, bảo vệ CSRF (`Origin` / `Sec-Fetch-Site`), cùng chính sách **RBAC Data-Minimization** tước bỏ mã định danh nội bộ (`respondedBy`, `createdBy`, `resolvedBy`) khỏi payload trả về phía Customer.
- **Dynamic Nonce CSP & Security Headers (`src/proxy.ts`, `src/lib/security/headers.ts`, `next.config.ts`)**:
  - Next.js 16 Proxy (`src/proxy.ts`) sinh `nonce` mật mã riêng cho từng request HTML (`script-src 'self' 'nonce-...' https://challenges.cloudflare.com`, `0` `'unsafe-inline'`, `0` `'unsafe-eval'`, `0` `'strict-dynamic'` trên production).
  - Bảo vệ đường dẫn 2 lớp: Layer-1 server proxy redirect tới `/login` cho tuyến bảo vệ không có cookie hợp lệ, và Layer-2 `SessionProvider` + `routeAccess.ts` kiểm soát ranh giới vai trò (`CUSTOMER`, `PROVIDER_OWNER`, `PROVIDER_STAFF`, `ADMIN`), đồng thời giữ backend RBAC là nguồn thẩm quyền duy nhất.
- **Zero-Package Web Push Service Worker (`public/firebase-messaging-sw.js`, `src/features/push/`)**:
  - Service Worker thuần chuẩn Web API (`0` `importScripts` ngoài origin, tương thích CSP `script-src 'self'`) gọi trực tiếp Firebase Installations v1 & FCM Web Registration v1 (`registrationKind: "FID"`), giữ FIS `authToken`/`refreshToken` chỉ trên RAM, đồng bộ Inbox/Badge đa tab và hỗ trợ Kill-Switch Tầng 2 (`PAWFLOW_SW_KILL_SWITCH`).
- **Chuẩn tiếp cận WCAG 2.1 AA (`FE-038`) & Quan sát lỗi (`FE-057`, `FE-058`)**:
  - Tương phản màu đo trên DOM thực đạt chuẩn WCAG 2.1 AA, `@layer base` cho reset link trong Tailwind v4, Skip-Link đồng bộ trên cả **5 Shells**, vòng bẫy focus chuẩn trên `<dialog>`, không dùng `window.alert`.
  - Error Taxonomy thống nhất `400..5xx` tiếng Việt kèm cầu nối **`X-Request-ID` ↔ `X-Correlation-Id`** ghi trực tiếp vào `admin_activity_logs` trên PostgreSQL 16.
- **Quy mô kiểm kê thực tế trên mã nguồn**:
  - **37** tệp `page.tsx` (**35** màn hình + **2** trang chuyển hướng / điều phối `/` và `/staff`) + **4** error/not-found boundaries + **5** Shells (tích hợp AccountMenu WCAG 2.1 AA cho Owner/Staff/Admin, cổng `/` thông minh, thanh toán mô phỏng + QR SVG nội bộ, tự đăng ký mở cơ sở, quản lý nhân viên `/dashboard/staff`, cùng Staff Shell 3 mục `/staff/bookings`, `/staff/services`, `/staff/profile`).
  - **107** server operations phía Next.js (**104** dưới `/api/bff/*` + **3** dưới `/api/recovery/auth/*`).
  - Tiêu thụ live **116/121 (95.9%)** endpoints OpenAPI của `PawFlow-API` (`5/121` endpoints chưa tiêu thụ gồm 3 operational probes + 2 legacy non-paginated routes được công bố minh bạch trong [docs/FE-018-060-screen-contract-traceability-matrix.md](docs/FE-018-060-screen-contract-traceability-matrix.md)).

---

## 2. Yêu cầu Môi trường

- **Node.js**: `20+` (khuyến nghị `22.x LTS`) và `npm`
- **PostgreSQL 16** (hoặc Docker Desktop để chạy container `postgres:16-alpine` cô lập cho QA/E2E)
- **Backend repository**: `PawFlow-API` (mặc định đặt ngang hàng tại `../PawFlow-API`, đã chạy `npm install && npm run build`)
- **Playwright Chromium** *(tùy chọn, dùng cho suite E2E `scripts/e2e-4roles-smoke.mjs`)*

Kiểm tra nhanh môi trường:

```bash
node -v
npm -v
docker --version
```

---

## 3. Danh mục 15 Biến Môi trường FE + BFF

Khớp 100% với [.env.example](.env.example) (`14` khóa cấu hình) và [docs/FE-059-operations-runbook.md](docs/FE-059-operations-runbook.md) §1.2 (bổ sung `NODE_ENV` chuẩn runtime/build, tổng **15 biến**). Tuyệt đối không commit `.env` / `.env.local` và **không bao giờ** gắn tiền tố `NEXT_PUBLIC_` cho biến Server-only.

### 3.1. Nhóm Server-only & Runtime/CLI (`7` biến — chỉ đọc phía Server hoặc CLI)

| STT | Biến môi trường | Pha đọc | Bắt buộc Production | Mô tả & Hành vi Fail-Closed |
| :-: | :-- | :-- | :-: | :-- |
| 1 | `NODE_ENV` | Build & Server runtime | Có (`production`) | Kích hoạt cưỡng bức HTTPS cho `PAWFLOW_API_URL`/`BFF_APP_ORIGIN`, cookie `__Host-pawflow-session` (`Secure`) và CSP production nghiêm ngặt. |
| 2 | `PAWFLOW_API_URL` | Server runtime (`handler.ts`, `recoveryProxy.ts`) | Có (`https://.../api`) | URL gốc `PawFlow-API` phía server BFF. Thiếu hoặc dùng `http://` ở production trả `503`. |
| 3 | `BFF_APP_ORIGIN` | Server runtime (`trustedOrigin()`) | Có (`https://<host>`) | Origin tuyệt đối của ứng dụng Web để kiểm tra CSRF `Origin`/`Sec-Fetch-Site`. Thiếu trả `503`; lệch origin trả `403 CSRF_REJECTED`. |
| 4 | `BFF_DATABASE_URL` | Server runtime (`store.ts`) & `scripts/bff-db.mjs` | Có | Chuỗi kết nối PostgreSQL chứa bảng `pawflow_bff.sessions` (dùng runtime role DML khi chạy Web; owner role chỉ dùng lúc migrate). |
| 5 | `BFF_TOKEN_ENCRYPTION_KEY` | Server runtime (`store.ts`) | Có | Khóa 32 byte mã hóa base64 (`/^[A-Za-z0-9+/]{43}=$/`) dùng chung giữa mọi Web instance cho AES-256-GCM. Thiếu/sai trả `503`. |
| 6 | `BFF_MIGRATION_REVIEWED` | Chỉ CLI (`scripts/bff-db.mjs migrate`) | Chỉ khi migrate (`yes`) | Cờ xác nhận operator đã kiểm tra target DB trước khi chạy DDL. Không cấp cho Web runtime. |
| 7 | `BFF_TRUST_PROXY_HEADERS` | Server runtime (`handler.ts`, `headers.ts`) | Tùy chọn (`false`) | Chỉ đặt `true` khi ingress chặn truy cập trực tiếp và ghi đè `x-pawflow-client-ip` / `X-Forwarded-Proto`. |

### 3.2. Nhóm `NEXT_PUBLIC_*` Build-time Inline (`8` biến — nhúng vào client bundle khi build)

| STT | Biến môi trường | Pha đọc | Mặc định mẫu (`.env.example`) | Mô tả & Hành vi Fallback |
| :-: | :-- | :-- | :-- | :-- |
| 8 | `NEXT_PUBLIC_API_URL` | Build-time (`config.ts`, `proxy.ts`) | `http://localhost:8000/api` | URL công khai của `PawFlow-API` cho tìm kiếm/danh mục public và danh sách `connect-src` trong CSP. Đổi giá trị cần build lại. |
| 9 | `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Build-time (`turnstileConfig.ts`) | Khóa công khai Cloudflare Turnstile | Site key công khai cho form `login`, `register`, `forgot_password`, `reset_password`. Thiếu sẽ khóa submit fail-closed. |
| 10 | `NEXT_PUBLIC_ENABLE_PUSH` | Build-time (`push/config.ts`) | `true` | Kill-switch phía client cho Web Push. Đặt `false` để tắt đăng ký SW/FID trong khi In-App Inbox vẫn hoạt động 100%. |
| 11 | `NEXT_PUBLIC_FIREBASE_API_KEY` | Build-time (`push/config.ts`) | *(rỗng ở local)* | Web API key công khai của Firebase. Thiếu chuyển sang trạng thái `unconfigured` an toàn (không sinh FID giả). |
| 12 | `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | Build-time (`push/config.ts`) | *(rỗng ở local)* | Project ID Firebase (phải khớp `FIREBASE_PROJECT_ID` phía BE khi bật push thật). |
| 13 | `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | Build-time (`push/config.ts`) | *(rỗng ở local)* | Sender ID dạng số (`5–20` chữ số) của dự án Firebase. |
| 14 | `NEXT_PUBLIC_FIREBASE_APP_ID` | Build-time (`push/config.ts`) | *(rỗng ở local)* | Web App ID chuẩn Firebase (`1:<senderId>:web:<id>`). |
| 15 | `NEXT_PUBLIC_FIREBASE_VAPID_KEY` | Build-time (`push/config.ts`) | *(rỗng ở local)* | Khóa công khai Web Push VAPID (base64url). Đổi khóa cần rebuild FE. |

---

## 4. Hướng dẫn Khởi chạy Local

### Bước 1: Cài đặt phụ thuộc & cấu hình biến môi trường

```bash
npm install
cp .env.example .env.local
```

Điền tối thiểu các biến server-only trong `.env.local` cho môi trường phát triển cục bộ:
- `PAWFLOW_API_URL=http://localhost:8000/api`
- `BFF_APP_ORIGIN=http://localhost:3000`
- `BFF_DATABASE_URL=postgres://<user>:<password>@127.0.0.1:5432/<bff_db>`
- `BFF_TOKEN_ENCRYPTION_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")`

### Bước 2: Khởi tạo schema BFF trên PostgreSQL 16

```bash
BFF_MIGRATION_REVIEWED=yes node scripts/bff-db.mjs migrate
node scripts/bff-db.mjs check
```

*(Dọn dẹp định kỳ các phiên quá hạn / lease treo trên môi trường chạy dài hạn: `node scripts/bff-db.mjs cleanup`.)*

### Bước 3: Chạy song song Backend (`PawFlow-API`) và Frontend

Terminal 1 — Backend (`http://localhost:8000/api`):

```bash
cd ../PawFlow-API
npm run start:dev
```

Terminal 2 — Frontend (`http://localhost:3000`):

```bash
npm run dev
```

Hoặc chạy bản dựng production cục bộ:

```bash
NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build
npm run start
```

---

## 5. Danh mục Lệnh Kiểm thử & Kiểm toán (`Gate 1..8`, `Gate 2b`, E2E & Traceability)

| Cổng / Suite | Lệnh thực thi | Phạm vi xác minh |
| :-- | :-- | :-- |
| **Gate 1** | `node scripts/test-staff-admin.mjs` | Unit tests Staff & Admin live workflows, RBAC, uncertain reconcile (`204` tests) |
| **Gate 2** | `npm run test:account-session` | Unit tests Auth, Recovery, Turnstile, Account, Provider Onboarding, Pets, Route Guards (`111` tests) |
| **Gate 2b** | `BFF_DATABASE_URL=<qa_pg16_url> npm run test:account-session -- --shared-store` | Kiểm thử BFF PostgreSQL shared-store, concurrency lease lock & HTTP policy (`scripts/test-bff-store.mjs`, `scripts/test-bff-http.mjs`) |
| **Gate 3** | `node scripts/test-provider.mjs` | Unit tests Provider Dashboard, Bookings, Payments/QR, Staff Mgmt, Services, Availability, Reviews, Profile (`136` tests) |
| **Gate 4** | `node scripts/test-booking.mjs` | Unit tests Customer Booking, Idempotency, 409 Conflict, Reviews & Complaints (`59` tests) |
| **Gate 5** | `node scripts/test-search.mjs` | Unit tests Search, Public Catalog, Notifications, Push Lifecycle/Delivery, Security Headers, Error Taxonomy & WCAG 2.1 AA (`113` tests) |
| **Gate 6** | `npm run lint` | Kiểm tra ESLint (`0` errors, `0` warnings) |
| **Gate 7** | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` | Build production Next.js 16 (kiểm `.next/BUILD_ID` & `0` browser sourcemaps) |
| **Gate 8** | `npx tsc --noEmit` | Kiểm tra kiểu TypeScript nghiêm ngặt (`0` errors) |
| **E2E 4 Vai trò (`FE-036`)** | `node scripts/e2e-4roles-smoke.mjs` | 9 kịch bản đầu–cuối `S01..S09` trên PostgreSQL 16 cô lập (`^pawflow_qa_`), BE + FE thật và Negative RBAC |
| **Kiểm toán Tài liệu** | `node scripts/verify-traceability-docs.mjs` | Đối soát tự động 1-1 giữa mã nguồn thực tế (`37` pages, `4` boundaries, `107` server ops, `15` env vars, `121` BE endpoints — `116/121` live) và bộ tài liệu |

---

## 6. Sơ đồ Liên kết Tài liệu (`docs/`)

### Hồ sơ Kiến trúc, Bàn giao & Truy vết Chính
- [docs/FE-044-frontend-handover.md](docs/FE-044-frontend-handover.md) — Hồ sơ bàn giao kỹ thuật toàn diện Frontend + BFF (`FE-044`).
- [docs/FE-018-060-screen-contract-traceability-matrix.md](docs/FE-018-060-screen-contract-traceability-matrix.md) — Ma trận kiểm kê màn hình (`37` pages), `107` server operations, độ phủ `116/121` (`95.9%`) BE OpenAPI endpoints và truy vết `FE-001 → FE-060` (`FE-018` + `FE-060`).
- [docs/FE-059-operations-runbook.md](docs/FE-059-operations-runbook.md) — Sổ tay vận hành, triển khai 4 tầng, Rollback Case A/B/C, xoay khóa bí mật và SW Kill-Switch (`FE-059`).
- [docs/PAWFLOW_RULES.md](docs/PAWFLOW_RULES.md) · [docs/PROJECT_SHEET.csv](docs/PROJECT_SHEET.csv) · [docs/PROPOSAL.md](docs/PROPOSAL.md) · [docs/locale-vi.md](docs/locale-vi.md) — Quy chuẩn phát triển, kế hoạch 60 hạng mục FE và đặc tả ngôn ngữ tiếng Việt.

### Tài liệu Nghiệm thu & QA Theo Giai đoạn (`FE-007 → FE-058`)
- **Nền tảng & Dashboard UI (`P0–P1`)**: [FE-007](docs/FE-007-provider-bookings.md) · [FE-008](docs/FE-008-provider-availability.md) · [FE-009](docs/FE-009-provider-services.md) · [FE-010](docs/FE-010-provider-customers.md) · [FE-011](docs/FE-011-provider-notifications.md) · [FE-012](docs/FE-012-provider-profile.md) · [FE-013](docs/FE-013-admin-dashboard.md) · [FE-014](docs/FE-014-staff-bookings.md) · [FE-015](docs/FE-015-provider-navigation.md) · [FE-015..017 QA](docs/FE-015-016-017-dashboard-qa.md) · [FE-020..021](docs/FE-020-021-discovery-detail.md) · [FE-022..024](docs/FE-022-024-customer-bookings.md) · [FE-023](docs/FE-023-customer-account-pets.md) · [FE-025..027](docs/FE-025-026-027-shared-ui-api-foundation.md) · [FE-026](docs/FE-026-customer-ui-regression.md) · [P3-FE-turnstile](docs/P3-FE-turnstile.md).
- **Tích hợp Live & Độ tin cậy (`P2`)**: [FE-028/031/046/047 Runbook](docs/FE-028-031-046-047-review-runbook.md) · [FE-029/051 Search](docs/FE-029-051-search-step3.md) · [FE-030/052 Booking](docs/FE-030-052-booking-step3.md) · [FE-032 Provider](docs/FE-032-provider-step3.md) · [FE-035/053 Runtime Handover](docs/FE-035-053-runtime-qa-handover.md) · [FE-033/053 Uncertain Recovery](docs/FE-033-053-sp01-sp02-uncertain-recovery-qa.md) · [FE-032/035/053 Reconcile & BIGINT](docs/FE-032-035-053-reconcile-cache-bigint-qa.md).
- **Thông báo Live, Web Push, Bảo mật, Hiệu năng & WCAG (`P3–P4`)**: [FE-034A/054 Notifications](docs/FE-034-054-live-notifications-preferences-qa.md) · [FE-034B Reviews/Complaints](docs/FE-034-live-reviews-complaints-qa.md) · [FE-037 Cross-Browser](docs/FE-037-cross-browser-responsive-qa.md) · [FE-037/039/059 Dedup & Runbook](docs/FE-037-039-059-dedup-login-runbook-qa.md) · [FE-038 WCAG 2.1 AA](docs/FE-038-accessibility-qa.md) · [FE-039 Performance](docs/FE-039-performance-profiling.md) · [FE-040/055/057/058 Hardening](docs/FE-040-055-057-058-hardening-observability-qa.md) · [FE-048/049/054 Web Push Lifecycle](docs/FE-048-049-054-web-push-lifecycle-qa.md) · [FE-050/056 Push Delivery E2E](docs/FE-050-056-push-delivery-e2e-qa.md).
