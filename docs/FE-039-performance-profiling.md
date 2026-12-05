# FE-039 — Báo cáo Đo kiểm & Tối ưu Hiệu năng Frontend (Images, Bundle, Cache, Search Volume)

## 1. Thông tin phiên đo kiểm & bàn giao

| Thuộc tính | Giá trị |
| :--- | :--- |
| **Mã nhiệm vụ / Run ID** | `FE-039` / `perf-fe039-20261204-01` |
| **Ngày chạy đo kiểm** | `04/12/2026` (`Asia/Ho_Chi_Minh`) |
| **Ngày lập báo cáo bàn giao** | `05/12/2026` (`Asia/Ho_Chi_Minh`) |
| **Baseline FE (`origin/dev`)** | `e4825b3e8e0336b06001f48c4970db1aeb99c7e2` |
| **Nhánh tối ưu** | `perf/fe-039-bundle-images-cache-profiling` |
| **Next.js After `webBuildId`** | `iZXrrEPED0Xjl4MqpEVFX` (`route-bundle-stats.json` SHA-256: `399872f39af5679a9b062e69ad5965ccabaf2852b5c7b00fb64de75adee85760`) |
| **BE QA Stack (read-only)** | `79696cf8db2a4622c7586e942eb3d3e3ce67d182` (`dist/main.js`, PostgreSQL 15 tạm cô lập) |
| **Bundle bằng chứng ngoài repo** | `QA-perf-fe039-20261204-01/` (29 tệp đo kiểm gốc + 4 tệp metadata tĩnh) |

---

## 2. Tóm tắt thay đổi trong phạm vi (Whitelist 0 giao nhau PR #28 & PR #29)

Toàn bộ chỉnh sửa nằm gọn trong 20 tệp mã nguồn/ảnh đã được INSPECT nghiệm thu cộng tệp báo cáo này (tổng 21 tệp, 0 giao nhau với PR #28 và PR #29, không cài thêm gói mới, không sửa `SessionProvider.tsx`, `queryCache.ts` hay `PawFlow-API`):

1. **Tối ưu hình ảnh & LCP**:
   - Bật `images: { formats: ["image/avif", "image/webp"] }` trong `next.config.ts`.
   - Nén tối ưu 6 ảnh PNG live > 1 MB (`62a5e.png`, `8bac3.png`, `1e174.png`, `login-theme.png`, `signup-theme.png`, `593f2.png`) bằng `sharp` sẵn có (`palette: true, quality: 95, effort: 10, compressionLevel: 9, dither: 1.0`), bảo toàn 100% độ phân giải pixel (`width x height`), kênh alpha (`hasAlpha: true, isOpaque: false`) và độ sắc nét thị giác (0 banding/halo).
   - Thay prop deprecated `priority` sang `preload` trên 4 component auth (`LoginForm.tsx`, `LoginSidePanel.tsx`, `RegisterForm.tsx`, `RegisterSidePanel.tsx`).
   - Bổ sung `"use client"` và state `failedUrl` kèm `onError` fallback sang icon `<PawPrint />` (tự khôi phục khi URL ảnh thay đổi) trên `PetPhoto.tsx`.
2. **Tách nhánh demo khỏi first-load JS đường live**:
   - Tách view demo sang `DemoDiscoveryPage.tsx` và `DemoProviderDetail.tsx`, gọi qua `next/dynamic(..., { ssr: false })` từ `DiscoveryPage.tsx` và `ProviderDetailPage.tsx`, giữ nguyên hành vi khi truy cập `?catalog=demo`.
3. **Triệt tiêu gọi lặp API khi mount trang Provider**:
   - Tách biến boolean `const isProfileNotFound = profileStatus === "not-found"` và thay `profileStatus` trong dependency array các `useEffect` fetch dữ liệu trên `useProviderDashboard.ts` và `useProviderCustomers.ts`, ngăn abort & bắn lặp đợt request thứ 2 khi `profileStatus` chuyển `loading -> ready`.
   - Bổ sung 2 unit test hồi quy mount call count trong `dashboardAnalytics.test.ts` và `customerLogic.test.ts`.

---

## 3. Số liệu thực chứng Before vs After

### 3.1. Dung lượng 6 ảnh PNG mục tiêu, tổng `public/` & truyền tải `/_next/image`

Nguồn: `before/public-assets-before.json`, `after/public-assets-after.json`, `runtime/perf-01-images-lazy.json`.

| Tệp ảnh | Pixel & Alpha | Before | After | Giảm | Runtime `/_next/image` (`image/avif`) |
| :--- | :--- | ---: | ---: | ---: | ---: |
| `public/customer-discovery/62a5e.png` | `2700×1920`, RGBA | 20,743,862 B (19.78 MiB) | 1,310,974 B (1.25 MiB) | **-93.68%** | 35.46 KB (`w=828`) / 131.43 KB (`w=1920`) |
| `public/customer-discovery/8bac3.png` | `1876×1876`, RGBA | 1,992,195 B (1.90 MiB) | 423,256 B (0.40 MiB) | **-78.75%** | 47.49 KB (`w=828`) |
| `public/customer-discovery/1e174.png` | `1055×1165`, RGBA | 1,834,483 B (1.75 MiB) | 566,635 B (0.54 MiB) | **-69.11%** | 64.13 KB (`w=828`) |
| `public/login-theme.png` | `1097×1434`, RGBA | 1,725,672 B (1.65 MiB) | 480,041 B (0.46 MiB) | **-72.18%** | 33.24 KB (`w=640`) |
| `public/signup-theme.png` | `1016×1328`, RGBA | 1,136,294 B (1.08 MiB) | 292,088 B (0.28 MiB) | **-74.29%** | 22.95 KB (`w=640`) |
| `public/customer-provider-detail/593f2.png` | `430×619`, RGBA | 1,065,592 B (1.02 MiB) | 77,279 B (0.07 MiB) | **-92.75%** | 12.97 KB (`w=828`) |
| **Tổng 6 ảnh mục tiêu** | Bảo toàn 100% | **28,498,098 B (27.18 MiB)** | **3,150,273 B (3.00 MiB)** | **-88.95%** | `62a5e.png` WebP `w=1920`: 358.99 KB |
| **Tổng thư mục `public/` (98 tệp)** | — | **35,334,856 B (33.70 MiB)** | **9,987,031 B (9.52 MiB)** | **-71.74%** | Tiết kiệm **25,347,825 B** |

### 3.2. First-Load JS (`route-bundle-stats.json`) & Async Demo Chunks

Nguồn: `before/route-bundle-stats-before.json`, `after/route-bundle-stats-after.json`.

| Route | Raw Before | Raw After | Delta Raw | Gzip Before | Gzip After | Delta Gzip |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `/discover` | 775.95 KB | **764.96 KB** | **-10.99 KB (-1.42%)** | 219.88 KB | **217.71 KB** | **-2.17 KB (-0.99%)** |
| `/providers/[providerId]` | 826.30 KB | **809.34 KB** | **-16.96 KB (-2.05%)** | 232.58 KB | **228.19 KB** | **-4.39 KB (-1.89%)** |
| `/login` | 691.41 KB | 691.41 KB | 0.00 KB | 194.87 KB | 194.87 KB | 0.00 KB |
| `/register` | 691.87 KB | 691.87 KB | 0.00 KB | 194.82 KB | 194.81 KB | -0.01 KB |
| `/dashboard` | 818.18 KB | 818.16 KB | -0.02 KB | 227.24 KB | 227.25 KB | +0.01 KB |
| `/dashboard/customers` | 806.06 KB | 806.06 KB | 0.00 KB | 224.35 KB | 224.36 KB | +0.01 KB |

- 2 chunk nhánh demo được tách thành async chunks riêng, hoàn toàn vắng mặt khỏi `firstLoadChunkPaths` của đường live: `00u1z8ni9witw.js` (**15.79 KB** raw / 5.27 KB gzip — chỉ tải trên `/discover?catalog=demo`) và `3j0x71aj1hgyx.js` (**21.54 KB** raw / 6.35 KB gzip — chỉ tải trên `/providers/1?catalog=demo`).

### 3.3. Số lượng gọi API khi cold-mount trang Provider

Nguồn: `runtime/perf-02-provider-mount-cache.json`.

| Route (Provider Owner APPROVED) | Before | After | Aborted | BFF Cache Policy |
| :--- | :---: | :---: | :---: | :--- |
| `/dashboard` | 9 provider calls | **5 provider calls** (`providers/me`, `dashboard/provider`, `bookings/provider`, `services/mine`, `availability/mine` — 1 lần mỗi endpoint) + 1 `POST /api/bff/session` | **0** | `Cache-Control: private, no-store, max-age=0`; `Vary` chứa `Cookie` |
| `/dashboard/customers` | 3 provider calls | **2 provider calls** (`providers/me`, `bookings/provider` — 1 lần mỗi endpoint) + 1 `POST /api/bff/session` | **0** | `Cache-Control: private, no-store, max-age=0`; `Vary` chứa `Cookie` |

---

## 4. Kết quả 8 cổng kiểm chứng & 4 ca thực chứng Runtime

### 4.1. 8 cổng kiểm chứng tĩnh & unit test (`gates/`)

| Cổng | Lệnh | Kết quả | Log trong `QA-perf-fe039-20261204-01/` |
| :---: | :--- | :--- | :--- |
| 1 | `node scripts/test-staff-admin.mjs` | PASS (189/189 tests, 32 suites) | `gates/01-test-staff-admin.log` |
| 2 | `npm run test:account-session` | PASS (103/103 tests) | `gates/02-test-account-session.log` |
| 3 | `node scripts/test-provider.mjs` | PASS (111/111 tests, 10 suites — gồm 2 regression tests mới) | `gates/03-test-provider.log` |
| 4 | `node scripts/test-booking.mjs` | PASS (55/55 tests) | `gates/04-test-booking.log` |
| 5 | `node scripts/test-search.mjs` | PASS (68/68 tests) | `gates/05-test-search.log` |
| 6 | `npm run lint` | PASS (0 errors, 0 warnings) | `gates/06-lint.log` |
| 7 | `NEXT_PUBLIC_API_URL=http://localhost:8000/api npm run build` | PASS (32/32 routes, `BUILD_ID=iZXrrEPED0Xjl4MqpEVFX`) | `gates/07-build.log`, `after/route-bundle-stats-after.json` |
| 8 | `npx tsc --noEmit` + `git diff --check` + `git status` | PASS (exit 0, 0 lỗi whitespace/type) | `gates/08-typecheck-git.log` |

**Tổng unit tests**: **526 / 526 PASS** (0 fail, 0 skipped).

### 4.2. 4 ca thực chứng Runtime (`runtime/`, tổng hợp tại `runtime/runtime-perf-summary.json`)

| Ca đo | Kết quả | Chứng cứ chính | Tệp bằng chứng |
| :---: | :---: | :--- | :--- |
| **PERF-01** | PASS | 0 thẻ `<img>` raw trên 6 route; `/_next/image` trả `image/avif` & `image/webp`; 4 ảnh thẻ cơ sở below-the-fold trì hoãn tới khi cuộn; nhánh `?catalog=demo` tải chunk dynamic riêng. | `runtime/perf-01-images-lazy.json`, `runtime/perf01-*.png` (6 ảnh) |
| **PERF-02** | PASS | `/dashboard`: 5 provider calls (0 aborted); `/dashboard/customers`: 2 provider calls (0 aborted); 100% phản hồi BFF giữ `private, no-store, max-age=0` và `Vary: Cookie`. | `runtime/perf-02-provider-mount-cache.json`, `runtime/perf02-dashboard*.png` |
| **PERF-03** | PASS | Quay lại `/discover` sau 2.02s (<30s): `providersListDelta=0`, `categoriesDelta=0`; mở lại `/providers/1` sau 2.58s (<30s): `providerDetailDelta=0`, `servicesListDelta=0`, `availabilityDelta=+1` (`staleTime=0`). | `runtime/perf-03-public-cache-freshness.json` |
| **PERF-04** | PASS | Gõ `"Paw Spa"` trong 292ms (<350ms) phát đúng 1 GET search; đổi từ `"AlphaSlow"` sang `"Happy"` hủy request cũ (`net::ERR_ABORTED`); 3 URL guard (`?maxPrice=0`, `?minRating=99&maxPrice=-50`, `?available=true`) phát 0 API call. | `runtime/perf-04-search-volume.json`, `runtime/perf04-search-guard.png` |

---

## 5. Điều kiện đo kiểm, Giới hạn & Hạng mục Follow-up

1. **`PERF-01` (Lazy Loading)**: Bằng chứng tải trễ tới khi cuộn (`deferredUntilScroll: true`, 4 ảnh thẻ cơ sở tại `top: 2719px` giữ `naturalWidth: 0` trước khi cuộn và tải thành công `naturalWidth: 599` sau khi cuộn) được đo trên `/discover?catalog=demo` tại viewport `1280×720` với cấu hình mạng `4G` chuẩn (để Chromium áp dụng ngưỡng lazy-load `1250px` thay vì ngưỡng `unknown/localhost` rộng). Trên đường `/discover` live hiện tại, `PublicDiscoveryPage` đang truyền `<CatalogImage src={null} />` do public API chưa trả URL ảnh cơ sở nên `fetchedOnlyAfterScroll` trên nhánh live là `[]`.
2. **`PERF-02` (Provider Cold-Mount)**: Thực hiện bằng thao tác mở tab mới cold-mount tới `/dashboard` và `/dashboard/customers` sau khi đã thiết lập phiên cookie `__Host-pawflow-session` ở tab riêng trong môi trường QA cô lập (`TURNSTILE_MODE=disabled` phía BE). Toàn bộ phản hồi BFF đều giữ nguyên chính sách bảo mật `Cache-Control: private, no-store, max-age=0` và `Vary` chứa `Cookie`.
3. **`PERF-03` (Public Cache 30s & Freshness = 0)**: Tổng số lời gọi public API ghi nhận trong kịch bản là `totalPublicApiCalls = 8`, bao gồm 6 phản hồi `200 OK` và 2 request bị `aborted` ở pha khởi tạo `109–111 ms` khi hydrate route tĩnh `/discover` (thuộc `usePublicDiscovery`/`usePublicResource`, nằm ngoài phạm vi whitelist). Khi điều hướng SPA quay lại trong cửa sổ `< 30s`, `providersListDelta = 0`, `categoriesDelta = 0`, `providerDetailDelta = 0`, `servicesListDelta = 0`, đồng thời `availability` luôn fetch mới (`availabilityDelta = +1`, `staleTime = 0`).
4. **`PERF-04` (Abort In-Flight & URL Guards)**: Để chứng minh xác định việc `AbortController` hủy request đang bay khi đổi từ khóa nhanh, truy vấn `"AlphaSlow"` được giữ in-flight bằng độ trễ có kiểm soát (`1500 ms`) ở tầng route interceptor của harness trước khi gõ chuyển sang `"Happy"`. Bằng chứng chặn 3 URL guard (`apiCallsFired = 0`, nội dung `alertText` / `emptyHeading`) dựa trên dữ liệu DOM trích xuất trong `runtime/perf-04-search-volume.json`; ảnh `runtime/perf04-search-guard.png` được chụp tại đầu trang (`scrollY = 0`) nên chỉ hiển thị vùng hero, chưa cuộn tới `#results`.
5. **Lưu trữ harness đo kiểm**: Script đo tạm `run-runtime-perf.mjs` không nằm trong 29 tệp bằng chứng của bundle `QA-perf-fe039-20261204-01/` (bản gốc thực thi ở Bước 2/4 chỉ nằm tại thư mục scratch nội bộ phiên chạy với SHA-256 `dd60122d352f357becb2b2b578a82f33934afa7d5859637cd36c47802212cf32`, không dựng lại hoặc sao chép bổ sung vào bundle sau khi 5 tệp JSON runtime đã được xuất).
6. **Hạng mục Follow-up cố ý để dành hậu merge PR #29** (nhằm bảo toàn 0 xung đột với PR #28 & PR #29):
   - Áp dụng cùng mẫu boolean `isProfileNotFound` cho `src/features/provider-bookings/useProviderBookings.ts`.
   - Đánh giá tách nhỏ gói từ điển `src/lib/locale/vi.json` (chunk chia sẻ `2_tjcl_dkoyby.js` hiện chiếm `189.24 KiB` raw / `42.98 KiB` gzip trên `34/34` routes) và `CatalogWorkspace` dùng chung tại `src/app/(customer)/layout.tsx`.
