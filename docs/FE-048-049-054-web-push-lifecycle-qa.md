# FE-048, FE-049 & FE-054 — Báo cáo Kiểm định Cụm 8A (Zero-Package Web Push Foundation, BFF `/push-devices*` & Vòng đời Thiết bị 4 Vai trò)

## 1. Phạm vi, Quyết định Kiến trúc & Provenance

Đợt triển khai **Cụm 8A (Commit #5 trên nhánh `PR #32`)** hoàn tất nền tảng **Web Push không phụ thuộc gói ngoài (Zero-Package)** cho **`FE-048`**, vòng đời đăng ký / làm mới / thu hồi & cách ly phiên đa tài khoản **`FE-049`**, và **đóng trọn 100% `FE-054`** (Permission Gate trước khi `PATCH true`, lưu bền vững kèm fallback trung thực khi môi trường local chưa cấu hình Firebase env, tự gỡ thiết bị khi quyền bị thu hồi ngoài trình duyệt, và khu vực quản lý danh sách thiết bị push dùng chung cho cả 4 vai trò trên `NotificationPreferencesCard`).

3 quyết định kiến trúc đã chốt và tuân thủ nghiêm ngặt:
1. **Zero-Package 100%**: giữ khóa nguyên vẹn `package.json`, `package-lock.json`, `database/bff/*`, `scripts/bff-db.mjs` và toàn bộ 4 Header/Sidebar bảo vệ (`Header.tsx`, `Sidebar.tsx`, `StaffHeader.tsx`, `AdminHeader.tsx`, `DiscoveryHeader.tsx`). Sử dụng Web Service Worker thuần chuẩn (`/firebase-messaging-sw.js`, `0` `importScripts` từ CDN ngoài để tuân thủ CSP `script-src 'self'`) kết hợp REST adapter gọi **Firebase Installations v1** và **FCM Web Registration v1** (`registrationKind: "FID"`, `platform: "WEB"`).
2. **Tách rõ biên Cụm 8A / Cụm 8B**: Cụm 8A hoàn tất nền tảng SW, 3 route BFF `/api/bff/push-devices*`, client push transport/lifecycle manager, móc dọn dẹp phiên trên `client.ts` & `AccountSecurity.tsx`, và UI Preferences + Thiết bị push 4 vai trò; phần foreground toast dedup, Inbox refresh event bus và ma trận E2E push delivery thuộc **Cụm 8B (`FE-050 + FE-056`)**.
3. **Permission Gate & Fallback trung thực trên `NotificationPreferencesCard`**: luôn yêu cầu `Notification.requestPermission()` trước khi `PATCH { pushEnabled: true }` (chặn `PATCH true` khi trình duyệt không hỗ trợ hoặc quyền `denied`); khi `granted` luôn lưu bền vững `pushEnabled: true` trên máy chủ (đăng ký SW + `POST /api/bff/push-devices` khi đủ 5 biến `NEXT_PUBLIC_FIREBASE_*` và `NEXT_PUBLIC_ENABLE_PUSH !== "false"`; hiển thị fallback trung thực và tuyệt đối không sinh FID giả khi môi trường local chưa cấu hình Firebase env).

| Thành phần | Giá trị xác minh |
| :-- | :-- |
| Run ID & Ngày thực nghiệm | `cum8a-20261208-01` · 08/12/2026 (`Asia/Ho_Chi_Minh`) |
| Nhánh FE & Commit nền (`PR #32`) | `fix/fe-032-035-053-reconcile-cache-bigint-qa` · Commit #4 `8c15189f3548b75293f4d580a0b6078950be0729` · Base `origin/dev` `1c156e2229349f25b8e65ae8b1e7600b4cbe4464` |
| Phạm vi Commit #5 | 11 tệp modified + 7 tệp mới + báo cáo này (tổng **19 tệp**; `0` chạm `package.json`, `package-lock.json`, 4 Header/Sidebar, `proxy.ts`, `routeAccess.ts`, `database/bff/*`, `scripts/bff-db.mjs`, `.env*` ngoài `.env.example`, hay `PawFlow-API`) |
| SHA-256 `git diff` (11 tệp modified) | `34356894e40a90df6139ee7d9f57f0a79a1c598cb2c9bca3a9eced3a265dcb85` |
| Bản dựng Next.js (`16.3.8`) | `gate7BuildId = CKzgfoN0GhLXiN8V1vacA` (đồng bộ `.next/BUILD_ID` trên đĩa) · `httpsQaBuildId = ILzv-jzEBkMIxh6p2fG9s` (Firebase configured QA) · `localFallbackBuildId = WUosMAQr6fH63mEwismS2` (local unconfigured QA) |
| BE (`PawFlow-API`, `0` chỉnh sửa) & CSDL QA | `79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`dist/main.js`) · PostgreSQL `16-alpine` cô lập (`17` migrations BE + runtime role BFF) |
| Gói bằng chứng QA ngoài Git | `QA-runtime-cum8a-20261208-01` (`final-secret-scan.json`: `secretFindingsCount = 0`) |

---

## 2. Hợp đồng 3 Route BFF `/api/bff/push-devices*` & Service Worker (`FE-048`, `FE-049`)

Toàn bộ 3 route `/api/bff/push-devices*` trong `src/lib/server/bff/handler.ts` phục vụ đủ 4 vai trò đã đăng nhập (`CUSTOMER`, `PROVIDER_OWNER`, `PROVIDER_STAFF`, `ADMIN`), gắn cố định `Cache-Control: private, no-store, max-age=0`, `Referrer-Policy: no-referrer` và `Vary: Cookie`, áp dụng CSRF/Origin guard cho `POST` & `DELETE`, trả `405 Method Not Allowed` (kèm header `Allow`) cho method sai, gọi `store.revoke()` khi BE trả `401`, và không bao giờ ghi log hay trả về `registrationValue`, `registrationHash`, `registrationCiphertext`, `authSessionId`, hoặc `userId`.

| STT | Route BFF | Upstream BE (`P3-BE05`) | Kiểm tra Đầu vào / Bảo mật | Phản hồi & Projection Nghiêm ngặt |
| :-: | :-- | :-- | :-- | :-- |
| 1 | `GET /api/bff/push-devices` | `GET /api/push-devices` | Opaque cookie + `x-bff-generation`; cấm query params (`400 INVALID_QUERY`); `405` cho `PATCH`/`DELETE` (`Allow: GET, POST`) | `200 OK` mảng phần tử đúng 7 khóa `{ id, platform, registrationKind, current, stale, registeredAt, lastSeenAt }` (`id` BIGINT dương, `platform ∈ WEB\|ANDROID\|IOS`, `registrationKind ∈ FID\|FCM_TOKEN`, ISO timestamp) |
| 2 | `POST /api/bff/push-devices` | `POST /api/push-devices` | CSRF/Origin guard (`403`); cấm query params; whitelist đúng 3 trường `registrationKind`, `registrationValue`, `platform` (`400 INVALID_INPUT` nếu dư trường lạ như `token`/`userAgent`/`userId` hoặc sai regex `FID` `/^[A-Za-z0-9_-]{16,64}$/` / `FCM_TOKEN` `/^[A-Za-z0-9_:-]{64,4096}$/`) | `200 OK` `{ result, device }` (`result ∈ CREATED\|REFRESHED\|ROTATED\|TRANSFERRED`); **bảo toàn nguyên vẹn `409`** kèm `code: "REGISTRATION_TRANSFERRED"` khi phiên cũ cố giành lại thiết bị (không nuốt lỗi, không revoke nhầm phiên BFF) |
| 3 | `DELETE /api/bff/push-devices/:id` | `DELETE /api/push-devices/:id` | CSRF/Origin guard (`403`); kiểm `:id` BIGINT dương (`400 INVALID_INPUT` nếu sai); **bodyless DELETE** (chấp nhận 0-byte không cần `Content-Type: application/json`, truyền `undefined` lên BE; từ chối body chứa khóa lạ `400`); `405` cho `GET`/`POST`/`PATCH` (`Allow: DELETE`) | `204 No Content` kèm `Cache-Control: private, no-store, max-age=0` và `Vary: Cookie` |

### Quy chuẩn Service Worker & Vòng đời Thiết bị Client
- **`next.config.ts` & `public/firebase-messaging-sw.js`**:
  - Phục vụ `/firebase-messaging-sw.js` kèm `Cache-Control: no-cache, no-store, must-revalidate` (khớp Runbook `FE-059` Chương 5).
  - Thuần Web Service Worker API (`0` `importScripts` từ CDN ngoài), **không** gọi `skipWaiting()` mù quáng trong `install`; hỗ trợ Kill-Switch Tầng 2 qua message `{ type: "PAWFLOW_SW_KILL_SWITCH" }` tự `unsubscribe()` + `unregister()`.
  - Sự kiện `push` lọc chỉ giữ metadata BIGINT hợp lệ (`notificationId`, `type`, `targetType`, `targetId`), loại bỏ tuyệt đối URL/link/token/PII; chống lặp foreground/background bằng `clients.matchAll({ type: "window", includeUncontrolled: true })` (nếu có tab `visibilityState === "visible"` thì gửi `"foreground-push"`, ngược lại gọi `showNotification(..., { tag: "pawflow-" + notificationId })`).
  - Sự kiện `notificationclick` đóng thông báo, chỉ focus tab cùng origin + gửi `"notification-click"`, hoặc `clients.openWindow` về đường dẫn nội bộ an toàn xây dựng từ BIGINT hợp lệ (tuyệt đối không mở URL từ payload).
- **Client Transport, Lifecycle Manager & Cách ly Phiên (`src/features/push/*`, `client.ts`, `AccountSecurity.tsx`, `queryCache.ts`)**:
  - `config.ts`: phân biệt rành mạch 3 trạng thái `configured`, `unconfigured` và `disabled-by-kill-switch` (`NEXT_PUBLIC_ENABLE_PUSH=false`).
  - `transport.ts`: phát hiện năng lực trình duyệt (`isSecureContext`, `Notification`, `serviceWorker`, `PushManager`), sinh `FID` 22 ký tự base64url chuẩn Firebase Installations (`bytes[0] = 0x70 + (bytes[0] % 0x10)`, khớp `/^[c-f][A-Za-z0-9_-]{21}$/`), đăng ký SW với `updateViaCache: "none"`, gọi REST FIS v1 + `PushManager.subscribe` + FCM Web Registration v1, và `unregisterLocalPush()` dọn sạch state cục bộ đồng bộ + best-effort `unsubscribe()` + `DELETE` FIS mà không bao giờ làm kẹt logout.
  - `api.ts` & `queryCache.ts`: thêm `queryKeys.notifications.pushDevices()` với commit barrier chống rò rỉ phản hồi trễ khi chuyển phiên.
  - `manager.ts`, `client.ts`, `AccountSecurity.tsx`: gắn `registerLogoutCleanup` gọn nhẹ (không circular dependency) để mọi thao tác `logout()`, đổi tài khoản (`acceptSession`), `logout-all`, `change-password`, hoặc `DELETE` phiên hiện tại đều dọn sạch state FID cục bộ (bảo toàn 100% các chốt chặn `if (c.signal.aborted || request.current !== c) return` của C5-05 trong `AccountSecurity.tsx`). Khi gặp `409 REGISTRATION_TRANSFERRED`, lập tức chạy `unregisterLocalPush()`, `clearClient()`, `notifySessionChange()` và điều hướng về `/login`.
  - `NotificationPreferencesCard.tsx` (dùng chung cho Customer `/notifications`, Provider `/dashboard/notifications`, Staff `/security`, Admin `/security`): Permission Gate trước `PATCH true`, lưu fallback trung thực khi local chưa cấu hình Firebase env, tự động gọi `DELETE /api/bff/push-devices/:id` + `unregisterLocalPush()` khi phát hiện quyền bị thu hồi ngoài trình duyệt (giữ nguyên `pushEnabled: true` trên server và hiển thị cảnh báo mismatch), gỡ thiết bị hiện tại khi tắt push, và hiển thị danh sách thiết bị đang hoạt động kèm huy hiệu `Thiết bị hiện tại` / `Cần đồng bộ lại`, mốc giờ `Asia/Ho_Chi_Minh` và nút `Gỡ thiết bị` khóa theo từng dòng.

---

## 3. Kết quả 8 Cổng Kiểm Chứng Bắt Buộc & `Gate 2b`

Toàn bộ log kiểm thử lưu tại gói bằng chứng ngoài Git `QA-runtime-cum8a-20261208-01` (`gates/`):

| Cổng | Lệnh kiểm tra | Kết quả | Chi tiết xác minh |
| :-: | :-- | :-: | :-- |
| 1 | `node scripts/test-staff-admin.mjs` | **PASS** | `200/200` tests pass, `0` fail |
| 2 | `node scripts/test-account-session.mjs` | **PASS** | `105/105` tests pass, `0` fail |
| 2b | `node scripts/test-account-session.mjs --shared-store` (PG16) | **PASS** | `105/105` + `21` PASS BFF shared-store & HTTP policy (`test-bff-store.mjs` + `test-bff-http.mjs`, gồm đủ 3 route `/api/bff/push-devices*`, auth `401`, CSRF `403`, method `405`, strict DTO `400`, projection `200 OK`, bodyless `DELETE 204`, `409 REGISTRATION_TRANSFERRED`, `no-store` + `Vary: Cookie`) |
| 3 | `node scripts/test-provider.mjs` | **PASS** | `128/128` tests pass, `0` fail |
| 4 | `node scripts/test-booking.mjs` | **PASS** | `59/59` tests pass, `0` fail |
| 5 | `node scripts/test-search.mjs` | **PASS** | `84/84` tests pass, `0` fail (gồm 9 test mới trong `src/features/push/push.test.ts` phủ config, model, FID generator, FIS/FCM REST transport, QueryCache barrier, manager 409/mismatch/disable, `registerLogoutCleanup`, BFF `/push-devices*` và VM kiểm tra `firebase-messaging-sw.js`) |
| 6 | `npm run lint` | **PASS** | `0` lỗi, `0` cảnh báo ESLint |
| 7 | `npm run build` *(chạy cuối cùng sau QA)* | **PASS** | `gate7BuildId = CKzgfoN0GhLXiN8V1vacA` khớp 100% `.next/BUILD_ID` trên đĩa |
| 8 | `npx tsc --noEmit` + `git diff --check` + `git status` | **PASS** | `tsc = 0`, `git diff --check = 0`, tổng **`576/576` unit tests PASS** (`200 + 105 + 128 + 59 + 84`, `0` fail, `0` skipped) |

---

## 4. Kết quả QA Runtime PG16 Cô lập (`C8A-01`, `C8A-02`, `C8A-03`)

Toàn bộ 3 kịch bản được thực thi tự động bằng `run-cum8a-qa.mjs` trên stack cô lập (container tạm `postgres:16-alpine` `pawflow-cum8a-20261208-01`, `17` migrations BE, `TZ=Asia/Ho_Chi_Minh`, BE `PawFlow-API` @ `79696cf8`, proxy TLS loopback HTTPS, Chromium đầy đủ `--ignore-certificate-errors-spki-list`, `0` dòng mock trong mã nguồn FE):

| Ca QA | Đối tượng kiểm chứng | Số liệu thực tế (`runtime/summary.json`) | Kết quả |
| :-: | :-- | :-- | :-: |
| `C8A-01` | SW `no-cache` + Permission Gate + Vòng đời Thiết bị 4 vai trò (`httpsQaBuildId = ILzv-jzEBkMIxh6p2fG9s`) | `GET /firebase-messaging-sw.js` trả `200` & `Cache-Control: no-cache, no-store, must-revalidate`; quyền `denied` chặn `PATCH true` (`0` call); cả 4 vai trò (`CUSTOMER` `/notifications`, `PROVIDER_OWNER` `/dashboard/notifications`, `PROVIDER_STAFF` `/security`, `ADMIN` `/security`) cài SW `activated`, đi qua FIS v1 + FCM v1 (intercept tại Playwright network layer) → `POST /api/bff/push-devices` (`CREATED`) → đối chiếu trực tiếp bảng PG16 `push_devices` (bản ghi active, `registration_hash` 64-hex, `registration_ciphertext` dạng `v1:...` không chứa FID rõ) → hiện huy hiệu `Thiết bị hiện tại`; reload kích hoạt `REFRESHED` cập nhật `last_seen_at`; bấm `Gỡ thiết bị` gửi bodyless `DELETE 204` chuyển PG16 sang `revocation_reason = 'USER_REVOKED'` và xóa sạch FID cục bộ | **PASS** |
| `C8A-02` | Cách ly chéo tài khoản, Thu hồi nguyên tử khi Logout & Phòng vệ `409 REGISTRATION_TRANSFERRED` | User A đăng ký thiết bị rồi bấm `Đăng xuất` trên `/security` → bảng `push_devices` chuyển sang `revocation_reason = 'SESSION_REVOKED'` qua trigger `trg_auth_sessions_revoke_push_devices` VÀ `localStorage` FID bị xóa sạch (`null`); User B đăng nhập ngay trên cùng context nhận `0` thiết bị của A; User B giành cùng FID trên BE (`TRANSFERRED`) → phiên cũ User A reload nhận `409 REGISTRATION_TRANSFERRED` thật từ BE/BFF → lập tức xóa FID cục bộ, xóa phiên và chuyển hướng về `/login` | **PASS** |
| `C8A-03` | Permission Revoked Mismatch, Local Unconfigured Fallback (`localFallbackBuildId = WUosMAQr6fH63mEwismS2`) & Responsive `390×844` | Thu hồi quyền trình duyệt sang `denied` khi `pushEnabled: true` → reload tự động gửi `DELETE /api/bff/push-devices/:id` (`USER_REVOKED`), `patchCallsCount = 0` (`push_enabled` vẫn `true` trong PG16), hiển thị cảnh báo mismatch; trên bản build local không có `NEXT_PUBLIC_FIREBASE_*`: bật switch lưu bền vững `push_enabled = true` trong PG16, `postPushDevicesCalls = 0`, `fakeFidsInStorage = 0`, `fakeRowsInPg = 0`, hiển thị fallback trung thực; đo `390×844` cả 4 vai trò (`/notifications`, `/dashboard/notifications`, `/security` Staff, `/security` Admin): `4/4` đạt `overflowPx = 0`, `0` nhãn mock trên `<main>`/`<dialog open>`/`document.body`, `consoleErrors = 0`, `pageErrors = 0` | **PASS** |

- **Tổng kết ảnh chụp & vệ sinh hạ tầng**: `14/14` ảnh PNG sạch `0` nhãn mock, `final-secret-scan.json` ghi nhận `secretFindingsCount = 0`, container Docker tạm `pawflow-cum8a-20261208-01` và toàn bộ cổng QA (`5453`, `3196`, `3198`, `34696`, `34698`) đã được dọn sạch 100%.

---

## 5. Ranh giới Trung thực & Bàn giao Cụm 8B / Staging

- **Hoàn tất ở Cụm 8A (`Commit #5`)**: trọn vẹn nền tảng Web Push zero-package (`FE-048`), vòng đời đăng ký/làm mới/thu hồi & cách ly thiết bị đa tài khoản (`FE-049`), và đóng trọn 100% cài đặt tùy chọn thông báo đẩy (`FE-054`) cho đủ 4 vai trò.
- **Bàn giao sang Cụm 8B (`FE-050 + FE-056`)**: `PushProvider`, `PushToastHost` (chống lặp foreground toast với `notificationId`), event bus đồng bộ Inbox/Badge khi có thông báo mới, và ma trận E2E kiểm thử nhận/điều hướng push delivery trên đa trình duyệt.
- **Bàn giao sang `FE-041` (Staging)**: kiểm thử gửi thông báo đẩy thật qua hạ tầng Google Firebase Cloud Messaging (với Firebase project staging và credential thật của môi trường triển khai).
