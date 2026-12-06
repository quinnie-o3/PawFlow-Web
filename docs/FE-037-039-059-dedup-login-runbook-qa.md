# FE-037, FE-039 & FE-059 — Báo cáo Kiểm định Cụm 6 (Mount Dedup, Layout `/login` & `/register`, Runbook Vận hành)

## 1. Phạm vi, Môi trường & Provenance

Đợt triển khai Cụm 6 (Commit #2 trên nhánh `PR #32`) đóng trọn vẹn 2 hạng mục kỹ thuật chủ động hoãn sau khi hợp nhất PR #29/#30 cùng tài liệu sổ tay vận hành `FE-059`:

- **`FE-039` (Mount Dedup trên `/dashboard/bookings`)**: tách biến boolean `isProfileNotFound = profileStatus === "not-found"` trong `src/features/provider-bookings/useProviderBookings.ts` cho cả effect đồng bộ `detailLoader` lẫn effect tải danh sách ban đầu, triệt tiêu tình trạng hủy và bắn lặp `GET /api/bff/bookings/provider` khi `profileStatus` chuyển `loading → ready`, đồng thời bảo toàn 100% rào chắn đổi phiên `FE-053` và khóa đối soát `SP01`. Bổ sung 2 bộ unit tests kiểm chứng đủ 6 kịch bản `(a)..(f)` trong `src/features/provider-bookings/bookingLogic.test.ts`.
- **`FE-037` (`FE037-O02` & Đồng bộ chiều cao SidePanel)**: cập nhật `src/components/auth/LoginForm.tsx` (`pr-16 sm:pr-12 lg:pr-16 xl:pr-12` trên `<h1>` và `right-0 sm:right-[60px] lg:right-0 xl:right-[60px]` trên `/union.png`) nhằm triệt tiêu chồng lấn chữ `"TRỞ"` ở `390px` và ngưỡng hẹp `1024px` trong khi giữ nguyên tuyệt đối vị trí Figma `right-[60px]` tại `768px` và `1440px`; đồng thời chuyển `LoginSidePanel.tsx` và `RegisterSidePanel.tsx` sang `lg:h-auto lg:min-h-[min(770px,calc(100vh-48px))]` để tự co giãn khớp chiều cao thẻ form trên desktop khi hiện lỗi.
- **`FE-059` (Runbook vận hành chuẩn)**: phát hành `docs/FE-059-operations-runbook.md` gồm 5 chương (kiến trúc 4 tầng và biến môi trường FE/BFF ↔ BE, quy trình Go/No-Go 4 tầng & Deploy Recovery, ma trận Rollback Case A/B/C, ma trận xoay khóa & cảnh báo cấm xoay `PUSH_REGISTRATION_HASH_KEY`, chuẩn `Cache-Control` & Kill-Switch 2 tầng cho `firebase-messaging-sw.js` kèm In-App Inbox fallback).

| Thành phần | Giá trị xác minh |
| :-- | :-- |
| Run ID & Ngày thực nghiệm | `cum6-20261206-01` · 06/12/2026 (`Asia/Ho_Chi_Minh`) |
| Nhánh FE & Commit nền (`PR #32`) | `fix/fe-032-035-053-reconcile-cache-bigint-qa` · Commit #1 `64d078efbe65391054afee7a4b4077e06c807b55` · Base `origin/dev` `1c156e2229349f25b8e65ae8b1e7600b4cbe4464` |
| Phạm vi Commit #2 & Giao cắt Commit #1 | 5 tệp code/test + `docs/FE-059-operations-runbook.md` + báo cáo này (tổng 7 tệp; giao với 14 tệp Commit #1 = **`0/14`**) |
| SHA-256 `git diff` (5 tệp modified) | `ab027c3e58754f751d65b628410f03adbe0786081f8220ce04729e7640f0df4b` |
| SHA-256 `docs/FE-059-operations-runbook.md` | `b0cbd9beccff9365b2f3f1f5b4b4067861b0872c51d979b821060b6a8f1b95ac` |
| Bản dựng Next.js (`16.3.8`) | `gate7BuildId = W1kP6_QjnbkFmwDuKzAZ0` (`http://localhost:8000/api`) · `httpsQaBuildId = AJz8DQjricehYOzuCb9jr` (`https://127.0.0.1:34678/api`) |
| BE (`PawFlow-API`, 0 chỉnh sửa) & CSDL QA | `79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`dist/main.js`) · PostgreSQL `16-alpine` cô lập (17 migrations BE + runtime role BFF) |

## 2. Kết quả 8 Cổng Kiểm Thử Bắt Buộc

Toàn bộ log 8 cổng được lưu nguyên vẹn tại `QA-runtime-cum6-20261206-01/gates/`:

| Cổng | Lệnh kiểm tra | Kết quả | Chi tiết xác minh |
| :-: | :-- | :-: | :-- |
| 1 | `node scripts/test-staff-admin.mjs` | **PASS** | `190/190` tests pass, `0` fail (32 suites) |
| 2 | `npm run test:account-session` | **PASS** | `105/105` tests pass, `0` fail |
| 3 | `node scripts/test-provider.mjs` | **PASS** | `121/121` tests pass, `0` fail (10 suites; gồm `+2` tests mới cho `useProviderBookings`) |
| 4 | `node scripts/test-booking.mjs` | **PASS** | `55/55` tests pass, `0` fail |
| 5 | `node scripts/test-search.mjs` | **PASS** | `69/69` tests pass, `0` fail |
| 6 | `npm run lint` | **PASS** | `0` lỗi, `0` cảnh báo ESLint |
| 7 | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` | **PASS** | `gate7BuildId = W1kP6_QjnbkFmwDuKzAZ0` (HTTPS QA: `httpsQaBuildId = AJz8DQjricehYOzuCb9jr`) |
| 8 | `npx tsc --noEmit` + `git diff --check` + `git status` | **PASS** | `tsc = 0`, `git diff --check = 0`, tổng **`540/540` unit tests PASS** (`0` fail, `0` skipped) |

## 3. Kết quả QA Runtime & Đối soát Tự động (`C6-01`, `C6-02`, `C6-03`)

Toàn bộ 3 bài kiểm định thực thi trên stack cô lập (PostgreSQL `16-alpine` `Asia/Ho_Chi_Minh`, BE `PawFlow-API`, proxy TLS loopback 0 ms độ trễ, FE production build `AJz8DQjricehYOzuCb9jr`, `0` lỗi 5xx BE, `0` console/page error):

### 3.1. `C6-01` — Network Mount Dedup trên `/dashboard/bookings` (`FE-039`)

Mở tab cold-mount mới tới `/dashboard/bookings` dưới phiên `PROVIDER_OWNER` (`APPROVED`, cookie `HttpOnly` `Secure` `__Host-pawflow-session`) đã có lịch hẹn thực trong DB:

| Chỉ số mạng `/api/bff/*` | Trước bản vá | Sau bản vá (Cụm 6) | Header & Trạng thái |
| :-- | :-: | :-: | :-- |
| `POST /api/bff/session` | `1` | **`1`** | `200`, `Cache-Control: private, no-store, max-age=0`, `Vary` chứa `Cookie` |
| `GET /api/bff/providers/me` | `1` | **`1`** | `200`, `Cache-Control: private, no-store, max-age=0`, `Vary` chứa `Cookie` |
| `GET /api/bff/bookings/provider` | `2` (1 aborted) | **`1`** (`0` aborted) | `200`, `Cache-Control: private, no-store, max-age=0`, `Vary` chứa `Cookie` |
| Tổng lệnh gọi provider / Request bị hủy | `3` / `1` | **`2` / `0`** | **PASS** (`screenshots/c6-01-dashboard-bookings-1440.png`) |

### 3.2. `C6-02` — Kiểm định chéo trình duyệt 3 Engine × 4 Viewport (`24/24 PASS`)

Chạy tuần tự trên từng worker trình duyệt độc lập (`chromium` `159.0.8154.6`, `webkit` `27.2`, `firefox` `159.0`) qua 4 khung nhìn `1440×1000`, `1024×768`, `768×1024`, `390×844` ở trạng thái hiển thị thông báo lỗi trên `/login` và `/register`.

**Ma trận `/login` (`FE037-O02` — truy vấn `form.querySelector('img[src*="union.png"]')`, giao nhau 2D `range.getClientRects()` và `LoginSidePanel`):**

| Engine (Phiên bản) | `pawFound` & `overlapW/H` (4 VP) | `rightOffset` (`1440 / 1024 / 768 / 390`) | `aside == card` (`1440` / `1024`) | `maxBottomOverflow` & `overflowPx` |
| :-- | :-: | :-: | :-: | :-: |
| Chromium (`159.0.8154.6`) | `true` · `0 / 0` px | `60 / 0 / 60 / 0` px | `770 == 770` / `720 == 720` | `0` / `0` |
| WebKit (`27.2`) | `true` · `0 / 0` px | `60 / 0 / 60 / 0` px | `770 == 770` / `720 == 720` | `0` / `0` |
| Firefox (`159.0`) | `true` · `0 / 0` px | `60 / 0 / 60 / 0` px | `770 == 770` / `720 == 720` | `0` / `0` |

**Ma trận `/register` (đồng bộ `RegisterSidePanel` theo thẻ form khi hiện lỗi):**

| Engine (Phiên bản) | `1440×1000` (`aside == card`) | `1024×768` (`aside == card`) | `768` / `390` `cardHeight` | `maxBottomOverflow` & `overflowPx` |
| :-- | :-: | :-: | :-: | :-: |
| Chromium (`159.0.8154.6`) | **`836 == 836`** (`diff = 0`) | **`817.88 == 817.88`** (`diff = 0`) | `804` / `822` px | `0` / `0` |
| WebKit (`27.2`) | **`836 == 836`** (`diff = 0`) | **`817.88 == 817.88`** (`diff = 0`) | `804` / `822` px | `0` / `0` |
| Firefox (`159.0`) | **`836 == 836`** (`diff = 0`) | **`817.9 == 817.9`** (`diff = 0`) | `804` / `822` px | `0` / `0` |

### 3.3. `C6-03` — Đối soát tự động Runbook `docs/FE-059-operations-runbook.md` (`FE-059`)

Kịch bản `verify-runbook-fe059.mjs` quét trực tiếp mã nguồn cả hai kho `PawFlow-Web` và `PawFlow-API`:

| Hạng mục đối soát | Kết quả thực tế | Trạng thái |
| :-- | :-- | :-: |
| Biến môi trường trích dẫn (FE/BFF & BE) | `43/43` khớp mã nguồn (`20/20` biến bắt buộc đủ mặt, `0` biến ma) | **PASS** |
| Đường dẫn tệp trích dẫn | `17/17` tồn tại trên đĩa (`0` tệp ma; `public/firebase-messaging-sw.js` được đánh dấu rõ chưa triển khai) | **PASS** |
| Chuỗi migration BE & Route `/api/*` | `17/17` lớp migration BE khớp `src/database/migrations/*.ts`; `17/17` route `/api/*` khớp mã nguồn (`0` ma) | **PASS** |
| Lệnh `scripts/bff-db.mjs` & bất biến `check.sql` | Đủ 3 lệnh `migrate`, `check`, `cleanup` (chạy thực exit `0` trên runtime role); khớp 13 cột, 3 ràng buộc, 4 chỉ mục, `clock_timestamp()` | **PASS** |
| Định dạng & Rò rỉ bí mật | `10` bảng (`maxTableColumns = 5`), `0` thẻ xuống dòng HTML, `0` đường kẻ ngang ba gạch nối, `secretFindingsCount = 0` | **PASS** |

## 4. Tham chiếu Bundle ngoài Git & Ranh giới trung thực

- **Thư mục bằng chứng ngoài Git**: `/Users/tom/Desktop/PawFlow-Workspace/QA-runtime-cum6-20261206-01/` (không commit vào repo; quét toàn bộ tệp văn bản/log/JSON/script với `secretFindingsCount = 0` tại `final-secret-scan.json`, danh mục SHA-256 đầy đủ tại `manifest.json`, siêu dữ liệu tại `provenance.json` và `postcheck-audit.json`):
  - Kịch bản kiểm định lưu nguyên vẹn: `run-cum6-qa.mjs` (`sha256 = 02ec2b909657d0d9edc1eed36ef59eebdfc622faec63c3a2df8fec08b6ea1263`) và `verify-runbook-fe059.mjs` (`sha256 = 77dd622ecb87a8d60530a834a0a738f5cd329c2c1ea06d41ebb30650b6fdf28e`).
  - Log 8 cổng + build HTTPS QA: `gates/01-test-staff-admin.log` .. `gates/08-tsc-git.log`, `gates/https-qa-build.log`, `gates/gate7-BUILD_ID.txt`, `gates/httpsQa-BUILD_ID.txt`.
  - Kết quả & log runtime: `runtime/{cum6-summary.json,c6-01-mount-dedup.json,c6-02-chromium.json,c6-02-webkit.json,c6-02-firefox.json,c6-03-runbook-audit.json,qa-runner.log,be.log,fe.log}`.
  - Ảnh chụp minh chứng (`19` tệp PNG): `screenshots/c6-01-dashboard-bookings-1440.png` và `screenshots/c6-02-{chromium,webkit,firefox}-{login,register}-{390,1024,1440}.png`.
- **Ranh giới trung thực (Scope Boundaries)**:
  - Các lệnh vận hành DB, triển khai, rollback và xoay khóa trong `docs/FE-059-operations-runbook.md` mới được diễn tập trên môi trường QA cục bộ cô lập; diễn tập triển khai trên hạ tầng staging/production thực tế thuộc phạm vi **`FE-041`** (phối hợp BE `P3-BE12`).
  - Kho FE hiện tại chưa gắn tệp `public/firebase-messaging-sw.js`, Firebase Web SDK hay proxy BFF cho `/api/push-devices` và `/api/notifications`; phần tích hợp này thuộc phạm vi **`FE-048..050`** và kiểm định E2E live FCM thuộc **`FE-056`**.
