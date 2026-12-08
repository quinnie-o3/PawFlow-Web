# FE-036, FE-018, FE-044 & FE-060 — Báo cáo Kiểm định Cụm 10 (Automated 4-Role E2E Suite, Bàn giao Kỹ thuật Frontend, Ma trận Truy vết 121 BE OpenAPI Endpoints & Cổng Kiểm toán Tài liệu Tự động)

## 1. Phạm vi, Kiến trúc & Provenance

Đợt triển khai **Cụm 10 (Commit #9 trên nhánh `PR #32`)** hoàn tất bộ 4 hạng mục tổng hợp cuối cùng phía Frontend ở mức cục bộ trước khi chuyển sang giai đoạn triển khai Staging thật (`FE-041`):
1. **`FE-036` — Automated Multi-Role E2E Suite (`scripts/e2e-4roles-smoke.mjs`)**: kịch bản kiểm thử đầu–cuối 4 vai trò (**Customer**, **Provider Owner**, **Provider Staff**, **Admin**) + **Negative RBAC** trên dữ liệu PostgreSQL 16 thật (`0` mock UI), hỗ trợ chế độ kép (Attached & Self-contained Ephemeral PG16).
2. **`FE-044` — Chuẩn hóa Tài liệu Gốc & Hồ sơ Bàn giao (`README.md`, `docs/FE-044-frontend-handover.md`)** đồng thời xóa sạch di sản tên cũ `PawPal-Web/README.md` (`12` byte thừa cùng thư mục rỗng `PawPal-Web/`).
3. **`FE-018 + FE-060` — Ma trận Kiểm kê Màn hình, Hợp đồng BFF/API & Truy vết Đầu–Cuối (`docs/FE-018-060-screen-contract-traceability-matrix.md`)**: đối soát đầy đủ `34` `page.tsx`, `4` boundaries, `5` Shells, `98` server ops, độ phủ `107/121` (`88.4%`) BE OpenAPI endpoints live, `14/121` endpoints chưa tiêu thụ công bố minh bạch, và ma trận `FE-001 → FE-060`.
4. **Cổng Kiểm toán Tự động (`scripts/verify-traceability-docs.mjs`)**: tự động kiểm chứng 1-1 (`19/19` tiêu chí) giữa mã nguồn thực tế trên đĩa (cả `PawFlow-Web` và `PawFlow-API`) với bộ tài liệu bàn giao để triệt tiêu sai số báo cáo.

Toàn bộ triển khai tuân thủ tuyệt đối biên Whitelist **7 đường dẫn** (`0` chỉnh sửa `src/**`, `public/**`, `database/**`, `package.json`, `package-lock.json`, `next.config.ts`, `.env*` và `PawFlow-API/**`). Quy trình hiện thực, kiểm tra mã nguồn và nghiệm thu được thực hiện trong chuỗi phiên làm việc nội bộ có lưu vết mã băm SHA-256 và gói hiện vật ngoài Git (`QA-runtime-cum10-20261209-01`), không giả định hai phiên tự động là hai tổ chức độc lập.

| Thành phần | Giá trị xác minh |
| :-- | :-- |
| Run ID & Ngày thực nghiệm | `cum10-20261209-01` · 09/12/2026 (`Asia/Ho_Chi_Minh`) |
| Nhánh FE & Commit nền (`PR #32`) | `fix/fe-032-035-053-reconcile-cache-bigint-qa` · Commit #8 `ca980cf97b946d4e02367763ce08009bc79f119a` · Base `origin/dev` `1c156e2229349f25b8e65ae8b1e7600b4cbe4464` |
| Phạm vi Commit #9 (`7` đường dẫn) | `1` xóa (`PawPal-Web/README.md`) + `1` viết lại (`README.md`) + `2` scripts mới (`scripts/e2e-4roles-smoke.mjs`, `scripts/verify-traceability-docs.mjs`) + `3` docs mới (`docs/FE-044-frontend-handover.md`, `docs/FE-018-060-screen-contract-traceability-matrix.md`, `docs/FE-036-044-060-e2e-handover-qa.md`) |
| Bản dựng Next.js (`16.3.8`) | `gate7BuildId = SndwhGJgqiwuUh4iVcqAg` (khớp 100% `.next/BUILD_ID` trên đĩa, `0` browser `.map` trong `.next/static/`) |
| BE (`PawFlow-API`, `0` chỉnh sửa) | `dev @ 79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`17` migrations, `31` controllers, `121` endpoints, push URL khóa `CHUA_CHO_PHEP_PUSH`) |
| Gói bằng chứng QA ngoài Git | `QA-runtime-cum10-20261209-01` (`final-secret-scan.json`: `secretFindingsCount = 0`) |

---

## 2. Thiết kế & Kết quả Bộ E2E 4 Vai trò (`FE-036` — `scripts/e2e-4roles-smoke.mjs`)

### 2.1 Kiến trúc Dual-Mode, Khóa An toàn DB & Dọn dẹp 100%
- **Chế độ Attached (`E2E_WEB_URL` + `E2E_API_URL`)**: chạy trực tiếp lên stack đang bật sẵn; nếu truyền bất kỳ DB URL nào, script bắt buộc tên DB khớp `/^pawflow_qa_[a-z0-9_]+$/` và từ chối chạy ngay nếu trỏ vào DB dev/prod.
- **Chế độ Self-Contained Ephemeral PG16 (mặc định)**:
  1. Cấp phát động 6 cổng trống trên `127.0.0.1` và sinh chứng chỉ TLS tự ký tạm (tính `spkiHash` cho `--ignore-certificate-errors-spki-list` để Chromium headless kích hoạt đầy đủ `serviceWorker`, `PushManager`, `Notification` và cookie `__Host-pawflow-session` `Secure`).
  2. Khởi tạo container `postgres:16-alpine` cô lập với tên DB khớp `^pawflow_qa_` (`pawflow_qa_e2e_api_<id>`, `pawflow_qa_e2e_bff_<id>`), chạy đủ `17` migrations + `demo-seed.cjs` từ `PAWFLOW_API_DIR` (mặc định `../PawFlow-API`, `0` đường dẫn máy cá nhân) và migrate schema `pawflow_bff.sessions` qua `scripts/bff-db.mjs`.
  3. Khởi động `PawFlow-API` (`PUSH_DELIVERY_MODE=mock`, `PUSH_WORKER_ENABLED=true`) và Next.js production server (`NODE_ENV=production`) sau proxy TLS loopback, phân giải Playwright động (`NODE_PATH` / `PLAYWRIGHT_PATH` / cache người dùng, không sửa `package.json`).
  4. Thực thi tuần tự từng `BrowserContext` tiết kiệm RAM và trong khối `finally` luôn tắt sạch trình duyệt, TLS proxies, tiến trình BE/FE, xóa thư mục tạm và chạy `docker rm -f` container PG16 kể cả khi test thất bại.

### 2.2 Kết quả Chi tiết `9/9` Kịch bản Hành trình `S01..S09` (`runId = e2e-c2a345aa`)

| Kịch bản | Phạm vi & Vai trò | Bằng chứng Thực thi (`runtime/e2e-4roles-summary.json`) | Ảnh chụp | Kết quả |
| :-: | :-- | :-- | :-- | :-: |
| `S01` | Public Discovery, Service Detail & Dynamic Nonce CSP | `/discover` `200 OK`, 2 request liên tiếp xoay `nonce` (`cspNonceRotated = true`), `script-src` không có `'unsafe-inline'`/`'unsafe-eval'`, tìm `"Paw Spa"` → `/providers/1` hiển thị live `"Paw Spa Sài Gòn"`, `cspViolationsCount = 0`, `0` console/page error (`3261 ms`) | `s01-public-discovery-detail.png` | **PASS** |
| `S02` | Customer Auth & Pet Lifecycle (BIGINT string IDs) | Đăng nhập UI `/login` (`lan.customer@pawflow.test`), cookie `__Host-pawflow-session` (`httpOnly = true`), `localStorage`/`sessionStorage` sạch `0` JWT/FIS token (`storageClean = true`); tạo thú cưng `"Bánh Mì E2E"` (`id = "4"`, `typeof === "string"`) & cập nhật cân nặng `7.2 kg` trên `/account/pets` (`4209 ms`) | `s02-customer-pets.png` | **PASS** |
| `S03` | Customer Booking & Duplicate/Conflict `409` Guard | Đặt lịch live `POST /api/bff/bookings` (kèm `Idempotency-Key`) trên slot capacity `1` (`slotId = "5"`) → `201`, `bookingId = "8"`, trạng thái `PENDING_CONFIRMATION` (`"Chờ xác nhận"`); đặt trùng cùng slot với khóa mới bị chặn chính xác `409 SLOT_FULL` (`3939 ms`) | `s03-customer-booking-pending.png` | **PASS** |
| `S04` | Provider Owner Services/Availability & Confirm Booking | `khoa.owner@pawflow.test` xác minh `/dashboard/services` & `/dashboard/availability` live; mở hộp thoại `#8` trên `/dashboard/bookings`, bấm `"Xác nhận lịch hẹn"` → `POST .../confirm` `201`, đồng bộ trạng thái `CONFIRMED` (`5664 ms`) | `s04-provider-confirm-booking.png` | **PASS** |
| `S05` | Provider Staff Operational Execution & Owner Boundary | `ha.staff@pawflow.test` bị chặn trên `/dashboard` và nhận `403` cho `GET /api/bff/services/mine` & `GET /api/bff/providers/me`; trên `/staff/bookings` hoàn thành hợp lệ `#8` → `POST .../complete` `201`, trạng thái `COMPLETED` (`4394 ms`) | `s05-staff-complete-booking.png` | **PASS** |
| `S06` | Cross-Role Live Notification Inbox & Preferences (`FE-034A + FE-054`) | Chuông `/discover` & `/notifications` của Customer hiển thị `4` thông báo live chưa đọc; đánh dấu đã đọc `#25` (`PATCH .../read` `200`); bật/tắt `[data-testid="push-preference-switch"]` (`PATCH /api/bff/notification-preferences` `200`, `[true, false]`) (`4702 ms`) | `s06-notifications-preferences.png` | **PASS** |
| `S07` | Customer Review & Complaint + Data-Minimization (`FE-034B`) | Trên `#8` (`COMPLETED`), gửi Review (`id = "2"`) & Complaint (`id = "2"`) thật; kiểm chứng 6/6 cờ Data-Minimization Customer cắt sạch `respondedBy`, `createdBy`, `resolvedBy`; Provider thấy đánh giá mới live trên `/dashboard/reviews` (`6548 ms`) | `s07-provider-reviews-live.png` | **PASS** |
| `S08` | Admin Governance, Complaint Moderation & Correlation-ID Audit (`FE-033 + FE-034B + FE-058`) | `admin@pawflow.test` xử lý khiếu nại `#2` (`OPEN → IN_REVIEW → RESOLVED` kèm `adminNote`), giữ đầy đủ `createdBy`/`resolvedBy`; header `X-Correlation-Id` & `X-Request-ID` phản hồi khớp `e2e-cum10-audit-c2a345aa` và ghi khớp **`2` bản ghi** vào `admin_activity_logs.metadata->>'requestId'` trên PG16 (`2545 ms`) | `s08-admin-complaints-governance.png` | **PASS** |
| `S09` | Negative RBAC, No-Refresh-on-403 & Logout Cleanup (`FE-053 + FE-055`) | `CUSTOMER` bị Route Guard chặn trên `/dashboard`, `/staff/bookings`, `/admin`; `PROVIDER_STAFF` gọi `GET /api/bff/admin/statistics` nhận `403`, không gọi `/auth/refresh` và phiên vẫn hoạt động (`200` sau đó); `POST /api/bff/auth/logout` xóa cookie, đánh dấu `state = 'revoked'` + `tokens IS NULL` trong `pawflow_bff.sessions` và truy cập `/bookings` chuyển hướng sạch tới `/login?next=%2Fbookings` (`7220 ms`) | `s09-negative-rbac-logout.png` | **PASS** |

Toàn bộ `9/9` ảnh chụp PNG trong `QA-runtime-cum10-20261209-01/screenshots/` đã được kiểm tra trực quan, xác nhận hiển thị rõ ràng, đúng dữ liệu thật và không vỡ bố cục.

---

## 3. Kết quả Cổng Kiểm toán Tự động Tài liệu (`scripts/verify-traceability-docs.mjs`)

Cổng kiểm toán tự động đọc trực tiếp cây mã nguồn `src/app/`, `src/lib/server/bff/handler.ts`, `src/features/auth/recovery/recoveryProxy.ts`, `.env.example` và `31` NestJS controllers của `PawFlow-API`, đối chiếu 1-1 với [README.md](../README.md), [docs/FE-044-frontend-handover.md](FE-044-frontend-handover.md) và [docs/FE-018-060-screen-contract-traceability-matrix.md](FE-018-060-screen-contract-traceability-matrix.md) — đạt **`19/19` PASS**:

- **Vệ sinh mã nguồn & di sản (`11/11` PASS)**: xác nhận `PawPal-Web/` và `PawPal-Web/README.md` đã bị xóa hoàn toàn; `0` tham chiếu `PawPal` trong `README.md`; `0` đường dẫn máy cá nhân và `0` secret literal trong 3 tài liệu và 2 script mới.
- **Kiểm kê giao diện & biến môi trường (`3/3` PASS)**: khớp tuyệt đối **`34`** `page.tsx` (`32` màn hình + `2` redirect), **`4`** boundaries (`error.tsx`, `global-error.tsx`, `admin/error.tsx`, `not-found.tsx`), **`5`** Shells và **`15`** biến môi trường (`7` Server-only/CLI + `8` `NEXT_PUBLIC_*` khớp 100% `.env.example` + `NODE_ENV`).
- **Kiểm kê BFF & Truy vết `FE-001..FE-060` (`3/3` PASS)**: khớp tuyệt đối **`98`** server operations (`95` `/api/bff/*` gồm `1` BFF-local `POST /api/bff/session` + `94` proxy, và `3` `/api/recovery/auth/*`) và đủ **`60/60`** mã tính năng `FE-001 → FE-060`.
- **Đối soát `121` BE OpenAPI Endpoints (`1/1` PASS)**: khớp tập hợp 1-1 trên đĩa `PawFlow-API @ 79696cf8` — **`107/121` (`88.4%`)** endpoints live (`94` BFF proxy + `2` BFF internal `/auth/me`, `/auth/refresh` + `3` recovery + `8` browser-direct public) và **`14/121` (`11.6%`)** endpoints chưa tiêu thụ công bố minh bạch (`0` overlap, `0` thiếu, `0` thừa).
- **Tính toàn vẹn liên kết (`1/1` PASS)**: `100%` tệp `docs/*.md` và `scripts/*.mjs` được viện dẫn trong bộ tài liệu đều tồn tại thật trên đĩa.

---

## 4. Tổng hợp Toàn bộ Cổng Kiểm chứng (`Gate 1..8`, `Gate 2b`, E2E & Verifier)

| Cổng / Suite | Lệnh thực thi | Kết quả | Chi tiết xác minh (`QA-runtime-cum10-20261209-01/gates/`) |
| :-- | :-- | :-: | :-- |
| **Verifier** | `node scripts/verify-traceability-docs.mjs` | **PASS** | `19/19` checks PASS (`0` fail) |
| **E2E (`FE-036`)** | `node scripts/e2e-4roles-smoke.mjs` | **PASS** | `9/9` kịch bản `S01..S09` PASS trên PG16 cô lập + `9/9` PNG |
| **Gate 1** | `node scripts/test-staff-admin.mjs` | **PASS** | `200/200` unit tests PASS (`0` fail) |
| **Gate 2** | `npm run test:account-session` | **PASS** | `106/106` unit tests PASS (`0` fail) |
| **Gate 2b** | `npm run test:account-session -- --shared-store` (PG16) | **PASS** | `bff-db.mjs` (`migrate`, `check`, `cleanup`) + `106/106` + toàn bộ BFF shared-store & HTTP policy checks PASS |
| **Gate 3** | `node scripts/test-provider.mjs` | **PASS** | `128/128` unit tests PASS (`0` fail) |
| **Gate 4** | `node scripts/test-booking.mjs` | **PASS** | `59/59` unit tests PASS (`0` fail) |
| **Gate 5** | `node scripts/test-search.mjs` | **PASS** | `112/112` unit tests PASS (`0` fail) — tổng **`605/605` unit tests PASS** |
| **Gate 6** | `npm run lint` | **PASS** | `0` errors, `0` warnings (bao gồm 2 script `.mjs` mới) |
| **Gate 7** | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` | **PASS** | `gate7BuildId = SndwhGJgqiwuUh4iVcqAg` khớp 100% `.next/BUILD_ID`, `0` browser `.map` trong `.next/static/` |
| **Gate 8** | `npx tsc --noEmit` + `git diff --check` | **PASS** | `tsc = 0`, `git diff --check = 0`, `0` thay đổi trong `src/**` và `PawFlow-API/**` |
| **Secret Scan** | Quét toàn bộ gói QA + Commit #9 | **PASS** | `secretFindingsCount = 0` (`final-secret-scan.json`) |

---

## 5. Giới hạn Môi trường & Ghi nhận Minh bạch cho Phase 4

1. **Hạng mục chờ chốt đồng bộ Backend (`BE P2-10` — `FE-033`, `FE-035`, `FE-053`)**: quy tắc biên giờ & lý do bắt buộc giữa Staff và Owner khi chuyển trạng thái booking, cùng nhóm endpoint quản lý nhân viên `/providers/staff*` chưa có màn hình trong Figma khóa luận (cùng 14/121 BE endpoints chưa tiêu thụ đã giải trình rõ tại [docs/FE-018-060-screen-contract-traceability-matrix.md](FE-018-060-screen-contract-traceability-matrix.md) §3.3).
2. **Hạng mục chờ hạ tầng Staging / Cloud thật (`FE-028`, `FE-041..FE-043`, `FE-045`, `FE-047..FE-050`, `FE-056`, `FE-059`)**: diễn tập triển khai 4 tầng trên HTTPS edge thật kèm Cloudflare WAF, cặp site key/secret Turnstile thật trên hostname triển khai, dự án Firebase FCM thật (`PUSH_DELIVERY_MODE=firebase`), kiểm thử rollback/backup-restore thực tế và cắt release tag Production.
3. **Ghi nhận tinh chỉnh UI nhỏ P3 cho vòng bugfix buffer (`FE-042` / `FE-043`)**: qua kiểm tra trực quan ảnh chụp `s09-negative-rbac-logout.png` (màn hình chặn RBAC `AuthSessionNotice`), hai liên kết hành động `"Bảo mật tài khoản"` và `"Về trang của tôi"` hiển thị sát nhau theo chiều ngang; do Cụm 10 khóa cứng `0` sửa `src/**`, tinh chỉnh khoảng cách (`gap`) giữa 2 liên kết này được ghi nhận minh bạch để xử lý trong vòng `FE-042`/`FE-043`.
