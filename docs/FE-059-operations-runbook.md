# FE-059 — Sổ tay Vận hành, Triển khai, Rollback, Xoay Khóa & Service Worker Kill-Switch (PawFlow Web + BFF ↔ API)

**Trạng thái tài liệu:** Soạn thảo đầy đủ và đối soát trực tiếp với mã nguồn thực tế hai kho `PawFlow-Web` và `PawFlow-API`. Các lệnh quản trị CSDL, kiểm tra schema và đóng gói đã được diễn tập trên môi trường QA cục bộ cô lập; **chưa thực thi trên hạ tầng staging/production thật** (diễn tập staging thuộc phạm vi `FE-041` và `P3-BE12`).

**Tài liệu tham chiếu chéo bắt buộc:**

- Quy trình review, chạy hai tiến trình BFF và 15 nhóm concurrency phía FE: `docs/FE-028-031-046-047-review-runbook.md`.
- Quy trình triển khai và rollback phía BE: `PawFlow-API/docs/phase3/p3-be12-deploy-rollback-runbook.md`.
- Quy trình sao lưu và phục hồi PostgreSQL phía BE: `PawFlow-API/docs/phase3/p3-be12-backup-restore-runbook.md`.
- Vòng đời thiết bị FCM và cơ chế thu hồi phía BE: `PawFlow-API/docs/phase3/fcm-device-lifecycle.md`.

## Chương 1 — Kiến trúc Vận hành 4 tầng & Danh mục Biến Môi trường

### 1.1. Kiến trúc vận hành 4 tầng

Hệ thống PawFlow vận hành theo mô hình tách biệt rõ biên tin cậy qua 4 tầng độc lập:

| Tầng | Thành phần thực tế | Trách nhiệm cốt lõi | Cơ chế Fail-Closed |
| :-- | :-- | :-- | :-- |
| Tầng 1 | Ingress HTTPS (Cloudflare / Reverse Proxy) | Chấm dứt TLS (`SSL Full (strict)`), chặn truy cập trực tiếp vào origin, ghi đè `x-pawflow-client-ip` khi bật tin cậy proxy | Chặn plain HTTP; sai `Origin` / `Sec-Fetch-Site` bị BFF từ chối `403` |
| Tầng 2 | FE + BFF Server (Next.js App Router) | Phục vụ UI và 2 Route Handler server-side: `/api/bff/[...path]` (`src/lib/server/bff/handler.ts`) và `/api/recovery/auth/[operation]` (`src/features/auth/recovery/recoveryProxy.ts`) | Giữ JWT/Refresh Token trên server; cookie opaque `__Host-pawflow-session` (`HttpOnly`, `Secure`, `SameSite=Lax`); `Cache-Control: private, no-store, max-age=0`; `Vary: Cookie` |
| Tầng 3 | BFF Session DB (PostgreSQL `pawflow_bff`) | Lưu trạng thái phiên và token mã hóa AES-256-GCM tại bảng `pawflow_bff.sessions` (pool `max: 5`, connect timeout `3000 ms`, statement timeout `5000 ms`, upstream timeout `8000 ms`) | Tách migration-owner role và runtime DML role; `scripts/bff-db.mjs check` xác thực cấu trúc trước khi nhận traffic |
| Tầng 4 | BE API & Business DB (`PawFlow-API` + PostgreSQL) | Nghiệp vụ REST `/api/*`, chuỗi 17 TypeORM migrations (`PawFlow-API/src/database/migrations/`), probe `/api/health/live` và `/api/health/ready`, rate-limit DB `auth_rate_limits`, hộp thư `notifications`, `push_devices` và outbox `notification_deliveries` | `MIGRATIONS_CHECK=enforce` và validator `loadReleaseConfig` từ chối khởi động (`app.startup_refused`, exit `1`) nếu lệch schema hoặc cấu hình không an toàn |

### 1.2. Danh mục 15 biến môi trường FE + BFF

Mọi giá trị bí mật chỉ được cấp từ secret store của môi trường triển khai, tuyệt đối không đưa vào dòng lệnh, ảnh build hay mã nguồn versioned. Cần phân biệt chặt hai nhóm **build-time inline** (được Next.js chèn vào JS bundle phía trình duyệt khi chạy `npm run build`, đổi giá trị bắt buộc build lại) và **server runtime** (chỉ đọc trên tiến trình Node.js phía server hoặc CLI quản trị).

| Biến môi trường | Pha nạp & Nơi đọc | Yêu cầu Production | Hành vi Fail-Closed khi thiếu / sai |
| :-- | :-- | :-- | :-- |
| `NODE_ENV` | Build & Server runtime (`handler.ts`, `recoveryProxy.ts`, `routeAccess.ts`) | Bắt buộc `"production"` trên môi trường triển khai | Bật cưỡng bức HTTPS cho `BFF_APP_ORIGIN` và `PAWFLOW_API_URL`, đổi tên cookie sang `__Host-pawflow-session` kèm cờ `Secure` |
| `PAWFLOW_API_URL` | Server runtime (`src/lib/server/bff/handler.ts`, `src/features/auth/recovery/recoveryProxy.ts`) | URL gốc BE kết thúc `/api`, bắt buộc `https://` khi `NODE_ENV=production` | Trả `503` (config error), không tự rơi về `NEXT_PUBLIC_API_URL` và không theo `redirect` (`redirect: "error"`) |
| `BFF_APP_ORIGIN` | Server runtime (`trustedOrigin()` trong `handler.ts` và `recoveryProxy.ts`) | Origin tuyệt đối `https://<host>` không có path/trailing slash | Thiếu hoặc dùng `http://` ở production trả `503`; yêu cầu non-GET sai `Origin` hoặc `Sec-Fetch-Site` ngoài `same-origin`/`none` trả `403` (`{"code":"CSRF_REJECTED"}` ở `/api/bff/*`) |
| `BFF_DATABASE_URL` | Server runtime (`store.ts`) & CLI (`scripts/bff-db.mjs`) | URI PostgreSQL dùng runtime role DML cho Web; owner role chỉ dùng trong phiên migration | Thiếu biến hoặc mất kết nối trả `503`, tuyệt đối không ghi connection string hay tham số SQL vào log |
| `BFF_TOKEN_ENCRYPTION_KEY` | Server runtime (`src/lib/server/bff/store.ts`) | Khóa đơn 32 byte base64 khớp `/^[A-Za-z0-9+/]{43}=$/`, giống nhau tuyệt đối giữa mọi Web instance | Thiếu hoặc sai định dạng ném lỗi cấu hình và trả `503`; sai khóa giữa các instance làm giải mã AES-256-GCM thất bại |
| `BFF_TRUST_PROXY_HEADERS` | Server runtime (`clientHeaders()` trong `handler.ts`) | Mặc định tắt; chỉ đặt `"true"` khi ingress ghi đè `x-pawflow-client-ip` và chặn truy cập origin trực tiếp | Khi `"true"` mà thiếu hoặc sai định dạng IP ở `x-pawflow-client-ip` thì ném `ApiError("config")` và trả `503` |
| `BFF_MIGRATION_REVIEWED` | Chỉ CLI migration (`scripts/bff-db.mjs migrate`) | Đặt `"yes"` sau khi operator rà soát target DB và SQL; không cấp cho tiến trình Web runtime | Thiếu hoặc khác `"yes"` khiến lệnh `migrate` thoát lỗi ngay trước khi chạy DDL |
| `NEXT_PUBLIC_API_URL` | Build-time inline (`src/lib/api/config.ts`) | URL public `https://<api-host>/api` khớp `CORS_ORIGINS` phía BE | Nếu build bằng `http://` trong khi FE chạy `https://`, WebKit/Safari chặn các request công khai ở `/discover` do mixed-content; biến này không thay thế `PAWFLOW_API_URL` của BFF |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Build-time inline (`src/features/auth/turnstile/turnstileConfig.ts`) | Site key công khai của Cloudflare Turnstile ứng với hostname FE | Thiếu hoặc rỗng khiến widget không cấp token, các form bảo vệ (`login`, `register`, `forgot_password`, `reset_password`) bị khóa submit fail-closed |
| `NEXT_PUBLIC_ENABLE_PUSH` | Build-time inline (`src/features/push/config.ts`, khai báo tại `.env.example`) | Mặc định `"true"`; đặt `"false"` để kích hoạt kill-switch phía client tắt đăng ký Web Push | Khi `"false"`, trình duyệt không đăng ký SW/FID (`disabled-by-kill-switch`); tùy chọn `pushEnabled` vẫn lưu được trên máy chủ và hộp thư In-App Inbox hoạt động 100% |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | Build-time inline (`src/features/push/config.ts`, `.env.example`) | Web API key công khai của dự án Firebase ứng với môi trường triển khai | Thiếu hoặc sai định dạng chuyển sang trạng thái `unconfigured` (fallback trung thực, không sinh FID giả, không gọi `POST /api/bff/push-devices`) |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | Build-time inline (`src/features/push/config.ts`, `.env.example`) | Project ID khớp `FIREBASE_PROJECT_ID` phía BE (`/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/`) | Thiếu hoặc sai định dạng chuyển về `unconfigured`; lệch dự án giữa FE và BE khiến FCM từ chối gửi |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | Build-time inline (`src/features/push/config.ts`, `.env.example`) | Sender ID dạng số (`5–20` chữ số) của dự án Firebase | Thiếu hoặc sai định dạng chuyển về `unconfigured` an toàn |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | Build-time inline (`src/features/push/config.ts`, `.env.example`) | Web App ID chuẩn Firebase (`1:<senderId>:web:<id>`) | Thiếu hoặc sai định dạng chuyển về `unconfigured` an toàn |
| `NEXT_PUBLIC_FIREBASE_VAPID_KEY` | Build-time inline (`src/features/push/config.ts`, `.env.example`) | Khóa công khai Web Push VAPID (base64url) của dự án Firebase | Thiếu hoặc sai định dạng chuyển về `unconfigured` an toàn; đổi khóa VAPID cần rebuild FE |

### 1.3. Biến môi trường phối hợp phía Backend (`PawFlow-API`)

Trên `NODE_ENV=staging` và `NODE_ENV=production`, `PawFlow-API/src/config/deployment-environment.ts` cùng các module Auth/Turnstile/Push áp dụng quy tắc kiểm tra fail-closed ngay khi khởi động:

| Biến môi trường BE | Mục đích & Giá trị chuẩn | Ràng buộc phối hợp với FE / BFF |
| :-- | :-- | :-- |
| `MIGRATIONS_CHECK` | Mặc định `"enforce"` ở `staging`/`production` (`schema-status.service.ts`) | Từ chối khởi động (`app.startup_refused`) nếu thiếu migration hoặc DB vượt trước build |
| `JWT_SECRET` | Chuỗi ngẫu nhiên tối thiểu 32 ký tự, không phải placeholder | Khóa đơn ký Access Token (`JWT_ACCESS_TOKEN_TTL_SECONDS` mặc định `900s`, `REFRESH_SESSION_TTL_SECONDS` mặc định `2592000s`) |
| `RATE_LIMIT_HASH_SECRET` | Chuỗi tối thiểu 32 ký tự và khác `JWT_SECRET` | Khóa HMAC băm bucket trong `auth_rate_limits`; `AUTH_RATE_LIMIT` và `API_RATE_LIMIT` không được `"disabled"` khi deploy |
| `TURNSTILE_SECRET_KEY` | Khóa bí mật thật (cấm dummy secret); đi kèm `TURNSTILE_MODE=enforce`, `TURNSTILE_EXPECTED_HOSTNAMES`, `TURNSTILE_CHECK_ACTION=true`, `TURNSTILE_TIMEOUT_MS` | Phải khớp cùng widget với `NEXT_PUBLIC_TURNSTILE_SITE_KEY` đã build vào FE và hostname của `BFF_APP_ORIGIN` |
| `PUSH_REGISTRATION_KEYS` | Danh sách `<keyId>:<base64-32B>` phân tách dấu phẩy (`push-registration.crypto.ts`) | Khóa đầu mã hóa AES-256-GCM, mọi khóa đều giải mã được; bắt buộc ở `staging`/`production` |
| `PUSH_REGISTRATION_HASH_KEY` | Khóa HMAC base64 tối thiểu 32 byte (`push-registration.crypto.ts`) | Bắt buộc ở `staging`/`production`; **cấm xoay định kỳ** vì phá hỏng tra cứu và chỉ mục duy nhất `push_devices` |
| `PUSH_WORKER_ENABLED` | `"false"` mặc định; `"true"` trên tối đa 1 instance duy nhất | Bị từ chối khởi động nếu đặt `"true"` khi `PUSH_DELIVERY_MODE=disabled` |
| `PUSH_DELIVERY_MODE` | `"disabled"` hoặc `"firebase"` ở `staging`/`production` (`mock` bị từ chối) | Khi `"disabled"`, hộp thư `notifications` vẫn hoạt động bình thường và không ghi job outbox |
| `STAGING_ALLOW_REAL_PUSH` | Bắt buộc `"true"` nếu `NODE_ENV=staging` và `PUSH_DELIVERY_MODE=firebase` | Rào chắn chống bắn push thật ngoài ý muốn từ môi trường staging |
| `FIREBASE_PROJECT_ID` | ID dự án Firebase hợp lệ (`/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/`) | Bắt buộc khi `PUSH_DELIVERY_MODE=firebase`; dùng tách biệt cho dev/staging/prod |
| `GOOGLE_APPLICATION_CREDENTIALS` | Biến chuẩn ADC do Firebase Admin SDK tự đọc (hoặc Workload Identity nền tảng) | Mã PawFlow không tự đọc file JSON credential; không commit tệp khóa vào repo |

Ngoài bảng trên, operator vẫn phải cấu hình đầy đủ nhóm kết nối và bảo mật nền của BE theo `PawFlow-API/docs/phase3/p3-be12-deploy-rollback-runbook.md`: `DB_HOST`, `DB_PORT`, `DB_USERNAME` (role quyền tối thiểu, không dùng `postgres`/`root`/`admin`), `DB_PASSWORD`, `DB_DATABASE` (không dùng `pet_care_db`), `DB_SSL=require`, `CORS_ORIGINS` (khớp chính xác `BFF_APP_ORIGIN`), `TRUST_PROXY`, `MAIL_TRANSPORT`, `MAIL_LINK_BASE_URL` / `FRONTEND_URL`, `SWAGGER_ENABLED=false` và `HEALTH_DB_TIMEOUT_MS`.

## Chương 2 — Quy trình Triển khai chuẩn (Go/No-Go 4 tầng) & Khôi phục Sự cố (Deploy Recovery)

### 2.1. Thứ tự triển khai chuẩn và Cổng Go/No-Go 4 tầng

Triển khai bắt buộc đi theo thứ tự từ đáy lên trên: **BE DB → BE API → BFF DB → FE Next.js**. Bất kỳ cổng nào thất bại phải dừng ngay lập tức và chuyển sang Chương 3.

| Bước | Tầng | Thao tác chuẩn | Tiêu chí Go (đạt 100% mới qua bước tiếp theo) |
| :-- | :-- | :-- | :-- |
| 1 | BE DB | Dừng writer nếu có migration mới, xác nhận danh tính DB (`SELECT current_database(), current_user, version()`), sao lưu `pg_dump --format=custom` ngoài repo + `sha256sum` + `pg_restore --list`, rồi chạy `typeorm migration:run` dưới owner role | `npm run typeorm -- migration:show -d database/data-source.ts` báo đủ `17 [X]` và `0 [ ]`; quyền runtime role không có DDL (`CREATE TABLE` trả `42501`) |
| 2 | BE API | Khởi động instance đầu tiên `node dist/main.js` với `MIGRATIONS_CHECK=enforce` và `PUSH_WORKER_ENABLED=false` | `GET /api/health/live` trả `200 {"status":"ok"}`; `GET /api/health/ready` trả `200 {"status":"ready","checks":{"database":"up","schema":"current"}}`; hoàn tất smoke `S1..S12` rồi mới cân nhắc bật `PUSH_WORKER_ENABLED=true` trên tối đa 1 instance |
| 3 | BFF DB | Sao lưu DB BFF, rà soát `database/bff/001_sessions.sql`, `database/bff/002_login_rotation.sql`, `database/bff/check.sql`; chạy `migrate` và `check` bằng owner role; đổi `BFF_DATABASE_URL` sang runtime DML role rồi chạy lại `check` | `node scripts/bff-db.mjs check` thoát mã `0` dưới cả owner role và runtime role; lịch nền `node scripts/bff-db.mjs cleanup` (mỗi 5 phút) đang hoạt động |
| 4 | FE Next.js | Build với đúng `NEXT_PUBLIC_API_URL` (`https://.../api`) và `NEXT_PUBLIC_TURNSTILE_SITE_KEY`; nạp đủ 6 biến server runtime đồng bộ giữa mọi instance rồi `npm run start` | Smoke HTTPS qua ingress: `POST /api/bff/session` trả `200` + cookie `__Host-pawflow-session` + `Cache-Control: private, no-store, max-age=0` + `Vary: Cookie`; đăng nhập, điều hướng `/dashboard/bookings`, đăng xuất và kiểm tra `/discover` trên WebKit không lỗi mixed-content |

#### Lệnh triển khai Tầng 1 (BE DB — 17 migrations)

Chạy từ thư mục bản phát hành `PawFlow-API` dưới vai trò `migration-owner` (nhập mật khẩu qua biến môi trường phiên, không truyền trên dòng lệnh):

```sh
npm run typeorm -- migration:show -d database/data-source.ts
npm run typeorm -- migration:run -d database/data-source.ts
npm run typeorm -- migration:show -d database/data-source.ts
```

Danh mục đầy đủ 17 migration đã đóng băng trong `PawFlow-API/src/database/migrations/` và tính đảo ngược của `down()` khi có dữ liệu thật:

| STT | Tên lớp Migration (`migrations.name`) | Tệp nguồn | Đảo ngược `down()` khi có dữ liệu |
| :-- | :-- | :-- | :-- |
| 1 | `CreateUsers1789872733739` | `1789872733739-CreateUsers.ts` | Cấm (mất dữ liệu lõi người dùng) |
| 2 | `CreatePetTypesAndPets1789873768008` | `1789873768008-CreatePetTypesAndPets.ts` | Cấm (mất hồ sơ thú cưng) |
| 3 | `CreateProviders1789874921794` | `1789874921794-CreateProviders.ts` | Cấm (mất hồ sơ cơ sở cung cấp) |
| 4 | `CreateServices1789875356682` | `1789875356682-CreateServices.ts` | Cấm (mất danh mục dịch vụ) |
| 5 | `CreateAvailabilitySlots1789875959693` | `1789875959693-CreateAvailabilitySlots.ts` | Cấm (mất khung giờ khả dụng) |
| 6 | `CreateBookings1789876260241` | `1789876260241-CreateBookings.ts` | Cấm (mất lịch hẹn khách hàng) |
| 7 | `CreatePaymentsAndFeedback1789876572501` | `1789876572501-CreatePaymentsAndFeedback.ts` | Cấm (mất thanh toán, đánh giá, khiếu nại) |
| 8 | `CreateAdminActivityLogs1792598599145` | `1792598599145-CreateAdminActivityLogs.ts` | Cấm (mất nhật ký kiểm toán quản trị) |
| 9 | `CreateBookingIdempotencyKeys1793624455115` | `1793624455115-CreateBookingIdempotencyKeys.ts` | Cấm (mất khóa chống trùng đặt lịch) |
| 10 | `CreateAuthSessions1794103044835` | `1794103044835-CreateAuthSessions.ts` | Cấm (mất toàn bộ phiên đăng nhập) |
| 11 | `AddAccountRecovery1794690000000` | `1794690000000-AddAccountRecovery.ts` | Tránh (mất trạng thái xác minh email và token khôi phục) |
| 12 | `CreateAuthRateLimits1795000000000` | `1795000000000-CreateAuthRateLimits.ts` | Chỉ xóa bộ đếm nhưng ứng dụng cần bảng để chạy |
| 13 | `CreateNotifications1795500000000` | `1795500000000-CreateNotifications.ts` | Cấm (mất toàn bộ hộp thư thông báo) |
| 14 | `CreatePushDevices1796000000000` | `1796000000000-CreatePushDevices.ts` | Mất đăng ký thiết bị và trigger thu hồi |
| 15 | `CreateNotificationDeliveries1796500000000` | `1796500000000-CreateNotificationDeliveries.ts` | Cấm (mất outbox và lịch sử gửi push) |
| 16 | `CreateNotificationPreferences1797000000000` | `1797000000000-CreateNotificationPreferences.ts` | Cấm (mất cấu hình nhận thông báo người dùng) |
| 17 | `AddReviewResponseConstraints1797500000000` | `1797500000000-AddReviewResponseConstraints.ts` | Không mất dữ liệu (chỉ gỡ 2 CHECK constraint sau khi sao lưu) |

#### Lệnh triển khai Tầng 3 (BFF DB — `pawflow_bff.sessions`)

Chạy từ thư mục gốc `PawFlow-Web` dưới `BFF_DATABASE_URL` của **migration-owner**, sau đó xác minh lại dưới **runtime DML role** (`CONNECT`, `USAGE` schema `pawflow_bff`, `SELECT/INSERT/UPDATE/DELETE` trên `pawflow_bff.sessions`):

```sh
BFF_MIGRATION_REVIEWED=yes node scripts/bff-db.mjs migrate
node scripts/bff-db.mjs check
```

Kịch bản `database/bff/check.sql` xác thực read-only đủ 4 thành phần cấu trúc trước khi cho phép mở traffic:

- **13 cột** khớp chính xác tên, kiểu dữ liệu và nullability (`id_hash`, `generation`, `state`, `user_id`, `backend_session_id`, `tokens`, `access_expires_at`, `expires_at`, `operation_id`, `lease_until`, `updated_at`, `previous_id_hash`, `previous_generation`).
- **3 ràng buộc đã validate** (`PRIMARY KEY (id_hash)`, `CHECK ((length(id_hash) = 64))`, và `CHECK` 5 trạng thái `anonymous`, `authenticating`, `active`, `refreshing`, `revoked`).
- **4 chỉ mục hợp lệ và sẵn sàng**: `bff_session_expiry` (`expires_at`), `bff_session_user` (`user_id`), `bff_session_backend` (`backend_session_id`), và unique index `bff_session_previous` (`previous_id_hash`).
- **Giá trị mặc định**: cột `updated_at` có default `clock_timestamp()`.

### 2.2. Playbook chẩn đoán & khôi phục sự cố nhanh (Deploy Recovery)

| Tình huống sự cố | Triệu chứng quan sát | Nguyên nhân phổ biến | Thao tác chẩn đoán & khôi phục |
| :-- | :-- | :-- | :-- |
| Lỗi `503` cấu hình BFF | Mọi yêu cầu `/api/bff/*` hoặc `/api/recovery/auth/*` trả `503` (`Không thể hoàn tất yêu cầu.` / `Service unavailable`) | Thiếu/sai `PAWFLOW_API_URL`, `BFF_APP_ORIGIN` không phải `https://`, `BFF_TOKEN_ENCRYPTION_KEY` sai định dạng 32 byte base64, mất kết nối `BFF_DATABASE_URL`, hoặc bật `BFF_TRUST_PROXY_HEADERS=true` nhưng ingress chưa gắn `x-pawflow-client-ip` hợp lệ | Rà soát đúng 6 biến server runtime trong secret store, chạy `node scripts/bff-db.mjs check` bằng runtime role, kiểm tra header từ ingress, rồi restart đồng bộ Web instances |
| Kẹt lease `authenticating` (`25s`) / `refreshing` (`20s`) | `POST /api/bff/session` trả `409 SESSION_BUSY` (hoặc chờ tối đa `22s` trong `store.access()` rồi trả `409`) sau khi một Web process bị SIGKILL giữa chừng | Worker giữ lease chết trước khi commit; `store.read()` tự fail-closed thu hồi row khi `lease_until <= clock_timestamp()`, tuyệt đối không reclaim refresh token đã có thể bị tiêu thụ | Đợi hết cửa sổ lease (`25s` với `authenticating`, `20s` với `refreshing`) và chạy `node scripts/bff-db.mjs cleanup` để cưỡng bức thu hồi hàng quá hạn lease cùng tombstone `revoked` quá 1 ngày; không tăng timeout để che lỗi |
| Sự cố Cloudflare Turnstile | Nút gửi trên `/login`, `/register`, `/forgot-password`, `/reset-password` bị khóa, hoặc API từ chối token xác thực bot (`400`/`503`) | Lệch cặp `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (build-time) với `TURNSTILE_SECRET_KEY` (BE), sai `TURNSTILE_EXPECTED_HOSTNAMES`, dùng dummy secret ở `staging`/`production`, hoặc quá `TURNSTILE_TIMEOUT_MS` (`3000 ms`) | Đối chiếu hostname trên Cloudflare khớp `BFF_APP_ORIGIN`; nếu đổi site key phải rebuild FE; xác nhận `TURNSTILE_MODE=enforce` và `TURNSTILE_CHECK_ACTION=true` trên BE |
| Lệch schema BE (`app.startup_refused`) | Tiến trình `PawFlow-API` thoát mã `1`, stderr ghi JSON `{"level":"fatal","event":"app.startup_refused","message":"..."}` | DB thiếu migration (`N pending`), DB vượt trước mã nguồn (`not in this build`), hoặc thiếu/sai biến cấu hình triển khai | Đọc tên biến/lỗi trong `message` (log đã lọc sạch giá trị bí mật); chạy `migration:show` đối chiếu 17 migration; nếu thiếu thì chạy `migration:run`, nếu DB vượt trước build thì chuyển sang Rollback Case B/C (không tắt `MIGRATIONS_CHECK=off` khi chưa được owner phê duyệt) |

## Chương 3 — Ma trận Rollback phối hợp FE + BFF ↔ BE (Case A / Case B / Case C)

Mọi quyết định chuyển nhánh giữa Case A, Case B và Case C phải do chủ sở hữu phát hành phê duyệt và ghi nhận vào nhật ký triển khai. Nguyên tắc bất biến: **không bao giờ quay về lưu token ở `localStorage` của trình duyệt** và **không bao giờ chạy `DROP` bảng/cột đang chứa dữ liệu thực để rollback**.

| Nhánh | Phạm vi ảnh hưởng | Bảo toàn phiên `pawflow_bff.sessions` | Ràng buộc CSDL |
| :-- | :-- | :-- | :-- |
| Case A | Chỉ lùi release FE / UI (schema BFF và BE giữ nguyên) | Bảo toàn 100% phiên đang hoạt động | Không chạy DDL trên BE DB lẫn BFF DB |
| Case B | Lùi mã BFF có migration additive (ví dụ `002_login_rotation.sql`) | Dừng nhận phiên mới và drain writers trước cutover | Giữ nguyên cột/chỉ mục additive; tuyệt đối không `DROP` bảng/cột trên DB sống |
| Case C | Rollback khẩn cấp toàn hệ thống kèm restore BE DB về mốc trước | **Bắt buộc thu hồi/xóa đồng bộ cả `auth_sessions` BE lẫn `pawflow_bff.sessions`** | Restore BE vào DB mới (`--single-transaction --exit-on-error`), tắt `PUSH_WORKER_ENABLED=false` |

### 3.1. Case A — Rollback chỉ bản phát hành FE / UI

Áp dụng khi sự cố chỉ nằm ở giao diện hoặc logic client-side, schema `pawflow_bff.sessions` và `BFF_TOKEN_ENCRYPTION_KEY` không thay đổi, và contract API phía BE vẫn tương thích.

1. Lấy đúng artifact bản build FE ổn định trước đó (đã build với cùng `NEXT_PUBLIC_API_URL` và `NEXT_PUBLIC_TURNSTILE_SITE_KEY`).
2. Triển khai luân phiên từng Web instance (`rolling redeploy`) giữ nguyên toàn bộ biến server runtime (`BFF_DATABASE_URL`, `BFF_TOKEN_ENCRYPTION_KEY`, `PAWFLOW_API_URL`, `BFF_APP_ORIGIN`).
3. Không đụng tới bảng `pawflow_bff.sessions` nên phiên đăng nhập hợp lệ của người dùng được giữ nguyên liên tục.
4. Chạy smoke check: `POST /api/bff/session`, tải trang `/login`, `/discover`, `/dashboard/bookings` và xác nhận header `Cache-Control: private, no-store, max-age=0` cùng `Vary: Cookie`.

### 3.2. Case B — Rollback mã BFF có migration additive (như `002_login_rotation.sql`)

Áp dụng khi bản BFF mới phát sinh lỗi nhưng schema BFF chỉ mở rộng theo kiểu additive (ví dụ bổ sung cột `previous_id_hash`, `previous_generation` và chỉ mục `bff_session_previous`), hoặc khi chuỗi `migrate` dừng giữa chừng sau `001_sessions.sql` mà `002_login_rotation.sql` / `check.sql` báo lỗi.

1. Bật chế độ bảo trì tại Ingress hoặc chặn traffic ghi để **drain toàn bộ Next.js writers** hiện tại.
2. Kiểm tra trạng thái thực tế bảng `pawflow_bff.sessions` bằng `node scripts/bff-db.mjs check` (không giả định cả chuỗi đã tự rollback vì mỗi tệp `.sql` chạy trong một transaction riêng).
3. Triển khai lại **bản BFF tương thích đã được review** có thể chạy an toàn trên schema hiện tại. Nếu bản BFF cũ không tương thích với quy tắc xoay cookie sau login của bản mới, kết thúc sạch các phiên BFF cũ trong cửa sổ bảo trì để buộc người dùng đăng nhập lại an toàn.
4. **Tuyệt đối không chạy `DROP SCHEMA pawflow_bff`, `DROP TABLE pawflow_bff.sessions` hay `ALTER TABLE ... DROP COLUMN`** trên cơ sở dữ liệu đang phục vụ người dùng. Nếu cần xử lý lệch cấu trúc, sao lưu và kiểm chứng trên QA clone trước khi mở lại traffic.

### 3.3. Case C — Rollback khẩn cấp toàn hệ thống & Restore DB khớp `P3-BE12`

Áp dụng khi phải khôi phục dữ liệu BE về điểm sao lưu trước phát hành (logical `pg_restore` theo `PawFlow-API/docs/phase3/p3-be12-backup-restore-runbook.md` hoặc PITR quản lý của nền tảng). Thực hiện nghiêm ngặt theo **thứ tự ngược 6 bước**:

1. **Chặn ghi tại Ingress:** Chặn toàn bộ yêu cầu non-GET (`POST`, `PATCH`, `DELETE`) hoặc bật maintenance mode trên toàn hệ thống để ngăn phát sinh ghi mới trong lúc khôi phục.
2. **Tắt Push Worker BE:** Đặt `PUSH_WORKER_ENABLED=false` và dừng mọi instance BE đang chạy worker để ngăn outbox `notification_deliveries` phát lặp thông báo sau khi khôi phục.
3. **Dừng và lùi FE + BFF:** Drain và dừng các instance Next.js mới; chuẩn bị sẵn artifact FE + BFF phiên bản tương thích với bản BE mục tiêu (chưa mở traffic).
4. **Restore BE DB vào database mới & lùi BE API:**
   - Kiểm toàn vẹn bản sao lưu bằng `sha256sum -c <backup>.sha256`.
   - Tạo database đích mới hoàn toàn (không dùng `pg_restore --clean` đè lên DB sống) và phục hồi nguyên tử bằng `pg_restore --exit-on-error --single-transaction --no-owner --no-privileges`.
   - Cấp lại quyền cho runtime application role; kiểm tra `SELECT count(*) FROM migrations` (đủ `17` hoặc đúng mốc bản BE lùi về), `pg_constraint` (`0` ràng buộc chưa validate), số dòng từng bảng và `pg_sequences`.
   - Khởi động lại bản BE API khớp chuỗi migration với `MIGRATIONS_CHECK=enforce` và **`PUSH_WORKER_ENABLED=false`**; xác nhận `GET /api/health/ready` trả `200` (`schema: current`).
5. **Thu hồi đồng bộ bắt buộc hai tầng phiên (chống lệch Refresh Token / Generation):**
   - Trên BE DB vừa restore, thu hồi toàn bộ phiên được hồi sinh từ bản sao lưu (trigger `trg_auth_sessions_revoke_push_devices` sẽ tự thu hồi `push_devices` tương ứng trong cùng transaction):
     ```sql
     UPDATE auth_sessions
        SET revoked_at = now(),
            revoked_reason = 'SESSION_REVOKED'
      WHERE revoked_at IS NULL;
     ```
   - Trên BFF DB, **BẮT BUỘC thu hồi hoặc làm sạch đồng bộ `pawflow_bff.sessions`** trước khi khởi động lại FE + BFF để ngăn BFF gửi refresh token hoặc generation đã quay vòng sau mốc backup (nếu bỏ qua bước này, `auth_sessions` ở BE sẽ bị lệch family và gây lỗi từ chối hàng loạt):
     ```sql
     UPDATE pawflow_bff.sessions
        SET state = 'revoked',
            tokens = NULL,
            operation_id = NULL,
            lease_until = NULL,
            updated_at = clock_timestamp()
      WHERE state <> 'revoked';
     ```
   - Chạy `node scripts/bff-db.mjs check` và `node scripts/bff-db.mjs cleanup` xác nhận bảng BFF sạch, đúng schema.
6. **Mở lại FE + BFF & Kiểm định hậu phục hồi:** Khởi động các instance FE + BFF đã lùi bản, chạy smoke đăng nhập mới sạch, mở lại traffic tại Ingress và đối soát thủ công các giao dịch phát sinh sau mốc sao lưu cùng hàng chờ `PENDING` trong `notification_deliveries` trước khi bật lại `PUSH_WORKER_ENABLED=true`.

## Chương 4 — Ma trận Xoay Khóa & Bí mật (Secret Rotation Playbook)

### 4.1. Tổng hợp chiến lược xoay khóa

| Khóa / Bí mật | Tầng & Cơ chế lưu | Hỗ trợ Zero-Downtime | Tác động phiên người dùng | Lưu ý đặc biệt |
| :-- | :-- | :-- | :-- | :-- |
| `BFF_TOKEN_ENCRYPTION_KEY` | BFF (`store.ts`), khóa đơn 32 byte base64 AES-256-GCM, AAD = `id_hash` | Không (cần cửa sổ bảo trì ngắn) | Buộc đăng nhập lại toàn bộ phiên BFF | Chưa hỗ trợ keyring đa khóa; mọi Web instance phải đổi đồng thời |
| `BFF_DATABASE_URL` | BFF (`store.ts`, `scripts/bff-db.mjs`), credential role PostgreSQL | Có (Dual-Role) | Không gián đoạn phiên | Luôn xác minh role mới bằng `node scripts/bff-db.mjs check` trước khi đổi |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` ↔ `TURNSTILE_SECRET_KEY` | FE build-time inline ↔ BE runtime enforce | Cutover ngắn đồng bộ build FE + restart BE | Không hủy phiên đang đăng nhập; chỉ ảnh hưởng form auth công khai | Bắt buộc rebuild FE vì `NEXT_PUBLIC_*` được inline khi build |
| `JWT_SECRET` | BE (`auth.module.ts`, `jwt.strategy.ts`), khóa đơn TTL `900s` | Không khuyến nghị pha trộn lâu; cutover đồng bộ | Access token cũ lập tức `401`, BFF thu hồi row và buộc login lại | Khi lộ khóa phải thu hồi toàn bộ `auth_sessions` và `pawflow_bff.sessions` |
| `RATE_LIMIT_HASH_SECRET` | BE (`auth-rate-limit.config.ts`), HMAC bucket `auth_rate_limits` | Có (khuyến nghị giờ thấp điểm) | Không ảnh hưởng phiên | Phải tối thiểu 32 ký tự và khác `JWT_SECRET` |
| `PUSH_REGISTRATION_KEYS` | BE (`push-registration.crypto.ts`), keyring đa khóa `id2:...,id1:...` | Có (Prepend 3 pha) | Không mất đăng ký thiết bị | Khóa đầu mã hóa, mọi khóa trong chuỗi đều giải mã |
| `PUSH_REGISTRATION_HASH_KEY` | BE (`push-registration.crypto.ts`), HMAC-SHA256 `registration_hash` | **CẤM XOAY ĐỊNH KỲ** | Đổi khóa phá vỡ mọi tra cứu và khóa duy nhất `push_devices` | Chỉ đổi khi buộc xử lý sự cố rò rỉ kèm thu hồi toàn bộ `push_devices` |

### 4.2. Quy trình xoay từng khóa chi tiết

#### 1. Xoay `BFF_TOKEN_ENCRYPTION_KEY` (Cửa sổ bảo trì ngắn)

Vì `src/lib/server/bff/store.ts` sử dụng khóa đối xứng đơn 32 byte base64 (AES-256-GCM với `AAD = id_hash`), hai Web instance chạy hai khóa khác nhau sẽ không thể giải mã phiên của nhau.

1. Thông báo cửa sổ bảo trì ngắn và chặn traffic mới tại Ingress; drain toàn bộ tiến trình Next.js hiện tại.
2. Sinh khóa 32 byte base64 mới trực tiếp trong môi trường secret store an toàn (ví dụ `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` — tuyệt đối không ghi ra log hay tệp trong repo).
3. Nếu xoay do nghi ngờ lộ khóa, thu hồi trước toàn bộ phiên phía BE (`UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'SESSION_REVOKED' WHERE revoked_at IS NULL;`).
4. Thu hồi sạch toàn bộ phiên trong `pawflow_bff.sessions` (`UPDATE pawflow_bff.sessions SET state = 'revoked', tokens = NULL, operation_id = NULL, lease_until = NULL, updated_at = clock_timestamp() WHERE state <> 'revoked';`) để không còn bản mã dùng khóa cũ.
5. Cập nhật `BFF_TOKEN_ENCRYPTION_KEY` mới cho tất cả Next.js instances, khởi động đồng loạt, mở lại traffic và xác nhận smoke login/logout đa tab (các tab cũ tự đồng bộ về `/login` nhờ `401` và `BroadcastChannel`).

#### 2. Xoay `BFF_DATABASE_URL` (Zero-Downtime Dual-Role)

1. Tạo role PostgreSQL runtime mới (Role B) với mật khẩu mới và cấp đúng quyền tối thiểu: `CONNECT` trên database BFF, `USAGE` trên schema `pawflow_bff`, và `SELECT, INSERT, UPDATE, DELETE` trên `pawflow_bff.sessions` (không cấp quyền DDL).
2. Kiểm tra Role B bằng `BFF_DATABASE_URL=<uri-role-B> node scripts/bff-db.mjs check` (bắt buộc thoát mã `0`).
3. Cập nhật `BFF_DATABASE_URL` sang Role B trong secret store và rolling restart lần lượt từng Web instance (cùng scheduler chạy `node scripts/bff-db.mjs cleanup`).
4. Quan sát `pg_stat_activity` xác nhận không còn kết nối nào thuộc Role A, sau đó thu hồi quyền và xóa Role A. Áp dụng cùng quy trình dual-role khi xoay `DB_USERNAME`/`DB_PASSWORD` phía BE.

#### 3. Xoay cặp `NEXT_PUBLIC_TURNSTILE_SITE_KEY` ↔ `TURNSTILE_SECRET_KEY`

1. Tạo widget Turnstile mới trên Cloudflare với danh sách hostname khớp chính xác `TURNSTILE_EXPECTED_HOSTNAMES` và `BFF_APP_ORIGIN`.
2. Build trước artifact FE mới với `NEXT_PUBLIC_TURNSTILE_SITE_KEY` mới (giữ nguyên `NEXT_PUBLIC_API_URL` HTTPS).
3. Thực hiện cutover đồng nhịp: cập nhật `TURNSTILE_SECRET_KEY` và restart BE API song song với việc chuyển Ingress sang bản FE mới để thu hẹp tối đa cửa sổ lệch khóa.
4. Kiểm thử thực tế cả 4 action `login`, `register`, `forgot_password`, `reset_password` qua hostname thật.

#### 4. Xoay `JWT_SECRET` và `RATE_LIMIT_HASH_SECRET`

- **Với `JWT_SECRET`:** access token có tuổi thọ mặc định `900s` (`JWT_ACCESS_TOKEN_TTL_SECONDS`). Khi thay `JWT_SECRET` và rolling restart BE, các access token ký bằng khóa cũ lập tức nhận `401`; tại BFF (`src/lib/server/bff/handler.ts`), phản hồi `401` từ upstream tự động gọi `store.revoke(...)` nên người dùng sẽ được chuyển về `/login` để đăng nhập lại sạch. Trường hợp xoay khẩn do lộ khóa, thực hiện đồng thời thu hồi `auth_sessions` BE và `pawflow_bff.sessions` BFF trong cửa sổ bảo trì ngắn.
- **Với `RATE_LIMIT_HASH_SECRET`:** chọn khóa ngẫu nhiên tối thiểu 32 ký tự và khác `JWT_SECRET`, cập nhật đồng loạt các instance BE vào khung giờ thấp điểm để tránh phân mảnh bộ đếm cố định trong `auth_rate_limits`.

#### 5. Xoay `PUSH_REGISTRATION_KEYS` (Zero-Downtime 3 pha) & Cấm xoay `PUSH_REGISTRATION_HASH_KEY`

- **Pha 1 (Prepend khóa mới):** Sinh khóa 32 byte base64 mới với định danh `id2`, đặt lên đầu danh sách `PUSH_REGISTRATION_KEYS="id2:<new-key>,id1:<old-key>"` rồi rolling restart BE. Mọi đăng ký mới được mã hóa bằng `id2` (`v1:id2:...`), mọi bản ghi cũ (`v1:id1:...`) vẫn giải mã bình thường.
- **Pha 2 (Đợi hội tụ):** Chờ các thiết bị re-register khi khởi động lại ứng dụng hoặc quá ngưỡng `PUSH_DEVICE_STALE_DAYS` (`30` ngày), kiểm tra truy vấn:
  ```sql
  SELECT count(*) FROM push_devices
   WHERE revoked_at IS NULL
     AND registration_ciphertext LIKE 'v1:id1:%';
  ```
- **Pha 3 (Gỡ khóa cũ):** Khi số bản ghi đang hoạt động dùng `id1` bằng `0`, rút gọn `PUSH_REGISTRATION_KEYS="id2:<new-key>"` và rolling restart BE.
- **Cảnh báo nghiêm ngặt về `PUSH_REGISTRATION_HASH_KEY`:** Khóa này tạo `registration_hash = HMAC-SHA256(hashKey, kind + ":" + value)` cho chỉ mục duy nhất `uq_push_devices_active_registration` và cơ chế chống giành lại thiết bị (`409 REGISTRATION_TRANSFERRED`). **TUYỆT ĐỐI KHÔNG xoay định kỳ `PUSH_REGISTRATION_HASH_KEY`.** Chỉ thay đổi trong sự cố rò rỉ nghiêm trọng có phê duyệt, kèm thu hồi toàn bộ `push_devices` đang hoạt động để mọi thiết bị đăng ký lại từ đầu.

## Chương 5 — Quy trình Cập nhật, Cache-Control & Kill-Switch cho Push Service Worker (`firebase-messaging-sw.js`) + BE Inbox Fallback

### 5.1. Ranh giới hiện trạng mã nguồn (Trung thực phạm vi)

Operator và đội kiểm thử cần phân biệt rõ những gì **đã có trong mã nguồn** và những gì **thuộc đợt tích hợp tiếp theo**:

| Thành phần | Trạng thái hiện tại | Phạm vi nhiệm vụ tương ứng |
| :-- | :-- | :-- |
| BE Notification Inbox (`/api/notifications`, `/api/notifications/unread-count`, `/api/notifications/:id`, `/api/notifications/:id/read`, `/api/notifications/read-all`) | Đã hoàn tất & kiểm chứng | `P3-BE04` (sẵn sàng phục vụ nguồn sự thật inbox) |
| BE Push Devices (`/api/push-devices`, `/api/push-devices/:id`, trigger `trg_auth_sessions_revoke_push_devices`) | Đã hoàn tất & kiểm chứng | `P3-BE05` |
| BE Push Outbox, Worker, Firebase Provider & Preferences (`notification_deliveries`, `PUSH_WORKER_ENABLED`, `PUSH_DELIVERY_MODE`, `markInvalid`, `/api/notification-preferences`) | Đã hoàn tất & kiểm chứng cục bộ | `P3-BE06`, `P3-BE07` |
| FE BFF Proxy cho Inbox, Preferences & Push Devices (`/api/bff/notifications*`, `/api/bff/notification-preferences`, `/api/bff/push-devices*` tại `src/lib/server/bff/handler.ts`) | Đã hoàn tất & kiểm chứng (`Gate 2b` + PG16 runtime QA) | `FE-034`, `FE-048`, `FE-049`, `FE-054` |
| FE Service Worker `public/firebase-messaging-sw.js` (`Cache-Control: no-cache, no-store, must-revalidate` trong `next.config.ts`), Zero-Package Push Transport/Lifecycle (`src/features/push/*`), Foreground Toast Dedup đa tab & Inbox/Badge Sync (`PushProvider.tsx`, `PushToastHost.tsx`) | Đã hoàn tất & kiểm chứng cục bộ đa trình duyệt (`Chromium`, `WebKit`, `Firefox`) | `FE-048`, `FE-049`, `FE-050`, `FE-056` |
| Diễn tập gửi thông báo đẩy thật qua hạ tầng Google Firebase Cloud Messaging trên môi trường staging | Thuộc đợt diễn tập hạ tầng triển khai tiếp theo | `FE-041` (diễn tập staging với Firebase project thật) |

Chương này chuẩn hóa quy trình vận hành, cập nhật và Kill-Switch 2 tầng đang áp dụng trực tiếp cho `public/firebase-messaging-sw.js` và bộ điều phối push phía FE/BFF.

### 5.2. Quy chuẩn `Cache-Control`, Cập nhật SW & Đồng bộ Thu hồi khi Đăng xuất

1. **Header `Cache-Control` bắt buộc cho `/firebase-messaging-sw.js`:**
   - Phải phục vụ trực tiếp tại gốc HTTPS `/firebase-messaging-sw.js` với phản hồi:
     ```text
     Cache-Control: no-cache, no-store, must-revalidate
     ```
   - Cấu hình đồng bộ tại cả tầng ứng dụng (`headers()` đã cấu hình trong `next.config.ts`) lẫn tầng Edge/CDN (Cloudflare Cache Rule: Bypass Cache cho đường dẫn `/firebase-messaging-sw.js`) để trình duyệt luôn kiểm tra được bản cập nhật mới nhất và bản Kill-Switch khẩn cấp có hiệu lực ngay.
2. **Quy tắc cập nhật `registration.update()` — không dùng `skipWaiting()` mù quáng:**
   - Khi ứng dụng khởi động hoặc chuyển lại trạng thái hiển thị (`visibilitychange`), gọi `registration.update()` để trình duyệt tải kiểm tra byte-diff của `/firebase-messaging-sw.js`.
   - **Không gọi `self.skipWaiting()` một cách mù quáng** trong các bản cập nhật có thay đổi schema payload push hoặc định tuyến deep-link (tránh việc SW mới chiếm quyền điều khiển các tab đang chạy bundle JS cũ). Ưu tiên giữ tương thích ngược cho payload và chỉ cho SW mới kích hoạt tự nhiên khi tab cũ đóng/tải lại (ngoại lệ duy nhất là bản Kill-Switch tự hủy ở mục 5.3).
3. **Đồng bộ vòng đời đăng ký FID & thu hồi khi đăng xuất:**
   - Triển khai `FE-048` / `FE-049` (`src/features/push/transport.ts`, `src/features/push/manager.ts`) sử dụng Firebase Installation ID (`registrationKind: "FID"`, `platform: "WEB"`) trực tiếp qua Web Push API + FIS v1 / FCM Web Registration v1 (zero-package, không dùng song song `getToken()` trên cùng trình duyệt).
   - Gọi `DELETE /api/bff/push-devices/:id` (chuyển tiếp BE `DELETE /api/push-devices/:id`) và thu hồi đăng ký local khi người dùng gỡ thiết bị, tắt tùy chọn push, đổi/xóa phiên hoặc nhận `409 REGISTRATION_TRANSFERRED`.
   - Khi người dùng đăng xuất (`POST /api/bff/auth/logout` → BE `POST /api/auth/logout`), thu hồi phiên từ thiết bị khác (`DELETE /api/auth/sessions/:id`), đăng xuất tất cả (`POST /api/auth/logout-all`), đổi/đặt lại mật khẩu hoặc bị khóa tài khoản, trigger cơ sở dữ liệu `trg_auth_sessions_revoke_push_devices` tự động chuyển trạng thái mọi bản ghi `push_devices` gắn với phiên đó sang `revocation_reason = 'SESSION_REVOKED'` **trong cùng transaction**, đảm bảo không bao giờ rò rỉ thông báo chéo tài khoản kể cả khi trình duyệt không kịp gỡ cục bộ.

### 5.3. Quy trình Kill-Switch 2 tầng & BE In-App Inbox Fallback

Khi phát sinh sự cố gửi push (bão thông báo, sai cấu hình Firebase project, lỗi vòng lặp Service Worker hoặc lỗi điều hướng khi click thông báo), kích hoạt **Kill-Switch 2 tầng** theo thứ tự ưu tiên:

| Tầng Kill-Switch | Vị trí tác động | Thao tác thực hiện | Hiệu lực & Cơ chế Fallback |
| :-- | :-- | :-- | :-- |
| Tầng 1 (Tức thì trên BE) | `PawFlow-API` | Đặt `PUSH_WORKER_ENABLED=false` (dừng gửi ngay lập tức); nếu cần chặn ghi mới vào outbox thì đặt thêm `PUSH_DELIVERY_MODE=disabled` rồi restart BE | Cắt 100% lưu lượng FCM trong vài giây; toàn bộ thông báo tiếp tục lưu vào bảng `notifications` và hiển thị đầy đủ qua **In-App Inbox** (`GET /api/notifications`, `GET /api/notifications/unread-count`, `PATCH /api/notifications/:id/read`, `PATCH /api/notifications/read-all`) |
| Tầng 2 (Trên trình duyệt) | `public/firebase-messaging-sw.js` | Phát hành tệp `firebase-messaging-sw.js` ở chế độ **self-unregistering** kèm `Cache-Control: no-cache, no-store, must-revalidate` | Mọi trình duyệt đang cài worker lỗi tự kích hoạt `self.skipWaiting()`, gọi `self.registration.unregister()`, dọn sạch cache riêng của SW (nếu có) và quay về chế độ chỉ dùng In-App Inbox |

#### Mẫu tối thiểu cho bản `firebase-messaging-sw.js` tự hủy (Kill-Switch Tầng 2)

```js
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    self.registration.unregister().then(() => self.clients.matchAll({ type: "window" })),
  );
});
```

#### Cơ chế xử lý lỗi FCM và thu hồi thiết bị hỏng phía BE (`markInvalid`)

Trong trạng thái vận hành bình thường hoặc sau khi kích hoạt lại push hậu sự cố, worker BE (`PawFlow-API/src/push-delivery/`) tự bảo vệ trước thiết bị đã hủy đăng ký mà không làm hỏng thiết bị hợp lệ:

- Khi FCM HTTP v1 trả `UNREGISTERED` (`404`): worker gọi `markInvalid(deviceId, attemptedAt)` chuyển bản ghi sang `revocation_reason = 'INVALID_REGISTRATION'` **chỉ khi** thiết bị vẫn đang hoạt động và chưa được re-register sau thời điểm `attemptedAt` (an toàn trước race điều kiện xoay vòng).
- Khi FCM trả `SENDER_ID_MISMATCH`, `THIRD_PARTY_AUTH_ERROR`, `INVALID_ARGUMENT`, `QUOTA_EXCEEDED`, `UNAVAILABLE` hoặc `INTERNAL`: **tuyệt đối không thu hồi thiết bị**; lỗi cấu hình kích hoạt cảnh báo cho operator và giãn nhịp thử lại, lỗi tạm thời retry theo exponential backoff cho tới hạn `PUSH_DELIVERY_TTL_SECONDS` (`86400s`), đồng thời người dùng luôn đọc được bản ghi gốc trong hộp thư In-App Inbox.
