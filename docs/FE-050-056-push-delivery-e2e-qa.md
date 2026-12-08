# FE-050 & FE-056 — Báo cáo Kiểm định Cụm 8B (Push Delivery UX, Chống Trùng Đa Tab, Đồng Bộ Inbox/Badge & Ma Trận E2E Đa Trình Duyệt)

## 1. Phạm vi, Kiến trúc & Provenance

Đợt triển khai **Cụm 8B (Commit #6 trên nhánh `PR #32`)** hoàn tất trải nghiệm nhận & điều hướng thông báo đẩy **`FE-050`**, ma trận kiểm thử tự động E2E đa trình duyệt **`FE-056`** trên PostgreSQL 16 + `PawFlow-API` (`MockPushProvider` + push worker thật), xử lý tối ưu thứ tự đăng ký `transport.ts` từ đợt rà soát Cụm 8A, và cập nhật đồng bộ sổ tay vận hành **`docs/FE-059-operations-runbook.md`** (§1.2 & §5.1–5.2).

Toàn bộ triển khai tiếp tục tuân thủ nghiêm ngặt ranh giới an toàn của hệ thống:
1. **Giữ khóa 100% hạ tầng & 4 Header/Sidebar bảo vệ**: `0` thay đổi đối với `package.json`, `package-lock.json`, `Header.tsx`, `Sidebar.tsx`, `StaffHeader.tsx`, `AdminHeader.tsx`, `DiscoveryHeader.tsx`, `proxy.ts`, `routeAccess.ts`, `database/bff/*`, `scripts/bff-db.mjs`, `.env*`, `src/app/page.tsx` và `PawFlow-API`.
2. **Gắn `PushProvider` + `PushToastHost` tại gốc ứng dụng (`src/app/layout.tsx`)**: bọc `<PushProvider>` bên trong `<SessionProvider>`, đồng bộ `UnreadBadge` và trang 1 Inbox cho cả Customer (`CustomerInboxProvider.tsx` + `liveInbox.ts`) và Provider (`useProviderNotifications.ts`) qua event bus nội bộ `publishInboxRefresh` / `subscribeInboxRefresh` trong `src/features/notifications/liveApi.ts` mà không chạm vào bất kỳ Header nào.
3. **Tối ưu thứ tự `transport.ts` (Ghi chú #1 từ rà soát Cụm 8A)**: gọi `ensurePushSubscription(...)` **trước** `createOrReuseFirebaseInstallation(...)` nên khi `PushManager.subscribe` lỗi (`PUSH_SUBSCRIBE_FAILED`), client không phát sinh `POST` Firebase Installations v1 dư thừa (`0` cuộc gọi FIS).

| Thành phần | Giá trị xác minh |
| :-- | :-- |
| Run ID & Ngày thực nghiệm | `cum8b-20261208-01` · 08/12/2026 (`Asia/Ho_Chi_Minh`) |
| Nhánh FE & Commit nền (`PR #32`) | `fix/fe-032-035-053-reconcile-cache-bigint-qa` · Commit #5 `17e9e1bbac267bfd7469bc56cc4baed0a68c2349` · Base `origin/dev` `1c156e2229349f25b8e65ae8b1e7600b4cbe4464` |
| Phạm vi Commit #6 | 11 tệp modified + 5 tệp mới + báo cáo này (tổng **17 tệp**; `0` phụ thuộc gói mới, `0` chỉnh sửa `PawFlow-API`) |
| SHA-256 `git diff` (11 tệp modified) | `cb345ee2febba11de8d0fe4d30a135b3726ae7cf4c16332657259ce0cdbbf81e` |
| Bản dựng Next.js (`16.3.8`) | `gate7BuildId = bMQoZVUZHZHuv7Domq-BP` (đồng bộ `.next/BUILD_ID` trên đĩa) · `httpsQaBuildId = H78aRcki-2cqs7BpNYzsE` (HTTPS production QA) |
| BE (`PawFlow-API`, `0` chỉnh sửa) & CSDL QA | `79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`dist/main.js`, `PUSH_DELIVERY_MODE=mock`, `PUSH_WORKER_ENABLED=true`, `PUSH_WORKER_POLL_MS=250`) · PostgreSQL `16-alpine` cô lập (`17` migrations BE + runtime role BFF) |
| Gói bằng chứng QA ngoài Git | `QA-runtime-cum8b-20261208-01` (`final-secret-scan.json`: `secretFindingsCount = 0`) |

---

## 2. Kiến trúc Push Delivery UX, Chống Trùng Đa Tab & Deep-Link 4 Vai Trò (`FE-050`)

- **3 lớp chống trùng Foreground Toast đa tab (`public/firebase-messaging-sw.js`, `src/features/push/delivery.ts`, `src/features/push/PushProvider.tsx`)**:
  1. **Lớp 1 — Service Worker `toastOwner`**: khi nhận sự kiện `push` lúc có cửa sổ hiển thị (`visibilityState === "visible"`), SW chọn duy nhất 1 tab đang focus (hoặc tab hiển thị đầu tiên) gắn `claimToast: true`, các tab còn lại nhận `claimToast: false` để chỉ làm tươi Inbox/Badge mà không dựng Toast trùng.
  2. **Lớp 2 — `ToastDeduplicator` trong từng tab**: cửa sổ TTL `60s`, giới hạn LRU `100` khóa `notificationId`, bảo đảm cùng một `notificationId` (kể cả khi gửi lặp) không bao giờ hiển thị quá `1` Toast.
  3. **Lớp 3 — `BroadcastChannel("pawflow-push")` với tie-breaker quyết định**: khi một tab giành hiển thị Toast, tab phát `{ type: "toast-claimed", notificationId, senderId, claimedAt, focused }`; nếu xảy ra tranh chấp đồng thời, `shouldYieldToastClaim` giải hòa quyết định theo thứ tự `focused` → `claimedAt` nhỏ hơn → `senderId` nhỏ hơn và thu hồi ngay Toast thừa trên tab thua.
- **Đồng bộ Live Inbox & `UnreadBadge` không sửa Header (`liveApi.ts`, `liveInbox.ts`, `CustomerInboxProvider.tsx`, `useProviderNotifications.ts`)**:
  - Mỗi sự kiện push hợp lệ phát `publishInboxRefresh()` cục bộ và qua `BroadcastChannel("pawflow-push")` (`{ type: "inbox-refresh" }`).
  - **Customer**: `liveInbox.ts` lắng nghe khi đăng nhập vai trò `CUSTOMER` — tự tải lại trang 1 nếu đang mở trang 1 ở trạng thái `"ready"` (và không có mutation đang chạy), ngược lại tự cập nhật `unreadCount` cho `DiscoveryHeader` & `CustomerInbox`.
  - **Provider**: `useProviderNotifications.ts` lắng nghe và tự làm mới `loadDropdown()` cùng trang 1 danh sách thông báo khi đang mở ở trạng thái `"ready"`.
- **Warm-click & Cold-open Deep-Link an toàn 4 vai trò (`delivery.ts`, `PushProvider.tsx`, `firebase-messaging-sw.js`)**:
  - Loại bỏ 100% trường URL/link từ payload push; chỉ giữ metadata BIGINT & enum đã kiểm định (`notificationId`, `type`, `targetType`, `targetId`).
  - **Warm-click**: SW focus tab hiện có cùng origin và gửi `{ type: "notification-click", data }`; `PushProvider` tính đích nội bộ qua `resolvePushDestination(data, role)` tái sử dụng `liveNotificationDestination` + `canRoleAccessPostLoginPath`, tự gắn `?fromNotification=<id>` cho các trang đích của Customer (`/bookings`, `/bookings/:id`, `/providers/:id`) để hiển thị `InboxReturnLink`.
  - **Cold-open**: Do `src/app/page.tsx` chuyển hướng phía server sang `/dashboard`, SW mở cửa sổ mới tới `/security?pushNotification=<id>&pushType=<type>[&pushTargetType=<t>&pushTargetId=<tid>]` (tuyến bảo vệ duy nhất chấp nhận đủ 4 vai trò mà không redirect phía server). Ngay khi mount trên bất kỳ pathname nào, `PushProvider` phân tích query tạm, xóa sạch ngay khỏi thanh địa chỉ bằng `window.history.replaceState` và điều hướng nội bộ an toàn đúng vai trò hiện tại.
- **Khả năng tiếp cận, Responsive & Cách ly Phiên (`PushToastHost.tsx`, `pushToast.module.css`, `PushProvider.tsx`, `locale/vi.json`)**:
  - Toast dùng `role="region"`, `role="status"`, `aria-live="polite"`, `aria-atomic="true"`, không chiếm focus bàn phím, tự đóng sau `8s` (tạm dừng khi hover/focus), tương thích responsive `390×844` (`overflowPx = 0`).
  - Khi người dùng đăng xuất hoặc đổi danh tính phiên, `PushProvider` xóa tức thì toàn bộ Toast đang hiển thị, bộ nhớ `ToastDeduplicator` và hàng đợi cold-open để chống rò rỉ dữ liệu chéo tài khoản.
- **Đồng bộ Runbook `FE-059` (`docs/FE-059-operations-runbook.md`)**: cập nhật bảng §1.2 lên đủ 15 biến môi trường FE + BFF (bổ sung `NEXT_PUBLIC_ENABLE_PUSH` và 5 biến `NEXT_PUBLIC_FIREBASE_*`) và cập nhật §5.1–5.2 phản ánh đúng hiện trạng mã nguồn đã hoàn tất `FE-048`, `FE-049`, `FE-050`, `FE-054`, `FE-056` cùng bàn giao diễn tập live FCM sang `FE-041`.

---

## 3. Kết quả 8 Cổng Kiểm Chứng Bắt Buộc & `Gate 2b`

Toàn bộ log kiểm chứng lưu tại gói bằng chứng ngoài Git `QA-runtime-cum8b-20261208-01` (`gates/`):

| Cổng | Lệnh kiểm tra | Kết quả | Chi tiết xác minh |
| :-: | :-- | :-: | :-- |
| 1 | `node scripts/test-staff-admin.mjs` | **PASS** | `200/200` tests pass, `0` fail |
| 2 | `node scripts/test-account-session.mjs` | **PASS** | `105/105` tests pass, `0` fail |
| 2b | `node scripts/test-account-session.mjs --shared-store` (PG16) | **PASS** | `bff-db.mjs` (`migrate=0`, `check=0`, `cleanup=0`) + `105/105` shared-store & HTTP policy tests pass (`0` fail) |
| 3 | `node scripts/test-provider.mjs` | **PASS** | `128/128` tests pass, `0` fail |
| 4 | `node scripts/test-booking.mjs` | **PASS** | `59/59` tests pass, `0` fail |
| 5 | `node scripts/test-search.mjs` | **PASS** | `90/90` tests pass, `0` fail (bổ sung 6 test trong `src/features/push/delivery.test.ts` và cập nhật `src/features/push/push.test.ts` kiểm tra thứ tự `PushManager.subscribe` trước FIS v1, phân quyền `claimToast` đa tab và cold-open `/security?pushNotification=...`) |
| 6 | `npm run lint` | **PASS** | `0` lỗi, `0` cảnh báo ESLint |
| 7 | `npm run build` *(chạy cuối cùng sau QA)* | **PASS** | `gate7BuildId = bMQoZVUZHZHuv7Domq-BP` khớp 100% `.next/BUILD_ID` trên đĩa |
| 8 | `npx tsc --noEmit` + `git diff --check` + `git status` | **PASS** | `tsc = 0`, `git diff --check = 0`, tổng **`582/582` unit tests PASS** (`200 + 105 + 128 + 59 + 90`, `0` fail, `0` skipped) |

---

## 4. Ma trận Kiểm thử E2E Push Đa Trình Duyệt trên PG16 Cô Lập (`FE-056`: `C8B-01..C8B-03`)

Toàn bộ kịch bản được thực thi tự động bằng `run-cum8b-qa.mjs` trên stack cô lập (container tạm `postgres:16-alpine` `pawflow-cum8b-20261208-01`, `17` migrations BE, `TZ=Asia/Ho_Chi_Minh`, BE `PawFlow-API` @ `79696cf8` bật `PUSH_DELIVERY_MODE=mock` & `PUSH_WORKER_ENABLED=true`, proxy TLS loopback HTTPS, bản build `httpsQaBuildId = H78aRcki-2cqs7BpNYzsE`, `0` dòng mock trong mã nguồn FE):

| Ca QA | Đối tượng kiểm chứng | Kết quả thực tế (`runtime/summary.json`) | Kết luận |
| :-: | :-- | :-- | :-: |
| `C8B-01` | Booking trigger thật → BE Push Worker → 2-Tab Foreground Toast Dedup & Live Badge/Inbox Sync | Tạo lịch hẹn thật (`bookingId = 1`) → BE tạo `notificationId = 1`, worker giao hàng thành công (`notification_deliveries.status = DONE`, `notification_push_sends.outcome = ACCEPTED`); đẩy CDP foreground push đồng thời tới 2 tab Provider → tổng Toast hiển thị trên cả 2 tab đúng `1` (gửi lặp cùng `notificationId` vẫn đúng `1`), `UnreadBadge` và danh sách Inbox tự cập nhật không cần reload, bấm `Xem chi tiết` điều hướng `/dashboard/bookings`; Provider xác nhận lịch hẹn (`notificationId = 3`, `DONE` / `ACCEPTED`) → Customer đang mở `/discover` tự tăng Badge thành `1`, bấm Toast điều hướng `/bookings/1?fromNotification=3` hiển thị đầy đủ `InboxReturnLink` | **PASS** |
| `C8B-02` | Background OS Notification `tag`, 4-Role Warm/Cold Click, Logout Wipe, `mockUnreg` `markInvalid` & SW Kill-Switch Tầng 2 | Background notification gắn `tag = "pawflow-8888"` và loại bỏ 100% URL độc hại; warm `notificationclick` điều hướng đúng đích; cold-open đủ 4 vai trò đều xóa sạch query tạm ngay và định tuyến đúng đích (`CUSTOMER → /bookings/1?fromNotification=9101`, `PROVIDER_OWNER → /dashboard/reviews`, `PROVIDER_STAFF → /staff/bookings`, `ADMIN → /admin/complaints`); bấm `Đăng xuất` xóa sạch Toast đang hiển thị tức thì; thiết bị đăng ký FID `mockUnreg*` (`deviceId = 4`) khi worker xử lý trả `outcome = INVALID_DESTINATION` (`providerCode = messaging/installation-id-not-registered`), tự động cập nhật PG16 `push_devices.revocation_reason = INVALID_REGISTRATION` trong khi bản ghi In-App Inbox vẫn nguyên vẹn; gửi `PAWFLOW_SW_KILL_SWITCH` nhận `ack = true`, gỡ sạch SW (`remaining = false`) và `/notifications` tiếp tục hoạt động `200 OK` | **PASS** |
| `C8B-03` | Ma trận đa trình duyệt (`Chromium`, `WebKit`, `Firefox`) & Responsive Toast `390×844` | **`chromium`**: `PASS` (`Cache-Control: no-cache, no-store, must-revalidate`, `overflowPx = 0` tại Toast & `/notifications`, deep-link + `InboxReturnLink` + logout wipe OK, `0` lỗi console/page, `0` nhãn mock)<br>**`webkit`**: `PASS` (`Cache-Control: no-cache, no-store, must-revalidate`, `overflowPx = 0` tại Toast & `/notifications`, deep-link + `InboxReturnLink` + logout wipe OK, `0` lỗi console/page, `0` nhãn mock)<br>**`firefox`**: `PASS` (`Cache-Control: no-cache, no-store, must-revalidate`, `overflowPx = 0` tại Toast & `/notifications`, deep-link + `InboxReturnLink` + logout wipe OK, `0` lỗi console/page, `0` nhãn mock) | **PASS** |

- **Tổng kết ảnh chụp & vệ sinh hạ tầng**: `7/7` ảnh PNG (`c8b-01-provider-toast-2tabs-dedup.png`, `c8b-01-customer-discover-toast-badge.png`, `c8b-01-customer-deeplink-return-link.png`, `c8b-02-after-sw-killswitch-inbox-ok.png`, `c8b-03-chromium-390-toast.png`, `c8b-03-webkit-390-toast.png`, `c8b-03-firefox-390-toast.png`) đã rà soát trực quan sạch `0` nhãn mock và `0` tràn ngang; `final-secret-scan.json` đạt `secretFindingsCount = 0`; container Docker tạm `pawflow-cum8b-20261208-01` và toàn bộ 5 cổng QA (`5454`, `3197`, `3199`, `34697`, `34699`) đã được dọn sạch `100%`.

---

## 5. Ranh giới Trung thực & Bàn giao Staging (`FE-041`)

- **Đã hoàn tất & kiểm chứng cục bộ ở Cụm 8A + 8B (Commit #5 & Commit #6)**: toàn bộ chuỗi Web Push zero-package (`FE-048`), vòng đời & cách ly thiết bị 4 vai trò (`FE-049`), cài đặt tùy chọn push (`FE-054`), trải nghiệm Toast chống trùng đa tab / đồng bộ Inbox & Badge / deep-link 4 vai trò (`FE-050`), ma trận E2E 3 trình duyệt + `MockPushProvider` + `markInvalid` + SW Kill-Switch (`FE-056`), và sổ tay vận hành đồng bộ (`FE-059`).
- **Bàn giao sang `FE-041` (Staging)**: diễn tập gửi thông báo đẩy thật qua hạ tầng đám mây Google Firebase Cloud Messaging (live FCM HTTP v1) bằng Firebase project staging và cặp khóa thật của môi trường triển khai.
