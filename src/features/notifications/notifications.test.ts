import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ApiError } from "../../lib/api/errors";
import { QueryCache, queryKeys } from "../../lib/api/queryCache";
import { handleBff, type BffHandlerDeps } from "../../lib/server/bff/handler";
import type { Session } from "../../lib/server/bff/store";
import { MockInbox, inboxDelay, inboxFixtures } from "../customer-notifications/mockInbox";
import { LiveCustomerInbox } from "../customer-notifications/liveInbox";
import {
  NOTIFICATION_TYPES,
  inboxReturnHref,
  liveNotificationDestination,
  maxNotificationId,
  notificationDestination,
  notificationIconKind,
  unreadCount,
  type NotificationPayload,
} from "./model";
import {
  decodeInboxPage,
  decodeNotification,
  decodeNotificationPreferences,
  decodeReadAllResult,
  decodeUnreadCount,
  localizeNotificationText,
} from "./adapter";
import {
  getNotificationById,
  getNotificationPreferences,
  getUnreadNotificationCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  saveNotificationPreferencesWithReconcile,
  updateNotificationPreferences,
} from "./liveApi";

const immediate = async () => {};
function deferred() {
  let release = () => {};
  return { wait: () => new Promise<void>(resolve => { release = resolve; }), resolve: () => release() };
}

test("read one is idempotent and count/list derive from the same source", async () => {
  const inbox = new MockInbox(immediate); await inbox.load();
  assert.equal(unreadCount(inbox.getSnapshot().items), 3);
  await inbox.read("104");
  const readAt = inbox.getSnapshot().items.find(item => item.id === "104")?.readAt;
  await inbox.read("104");
  assert.equal(unreadCount(inbox.getSnapshot().items), 2);
  assert.equal(inbox.getSnapshot().items.find(item => item.id === "104")?.readAt, readAt);
});

test("read-all captures start IDs, blocks duplicate and preserves concurrent arrival", async () => {
  const delay = deferred(); const inbox = new MockInbox(delay.wait);
  const loading = inbox.load(); delay.resolve(); await loading;
  const reading = inbox.read(); assert.equal(await inbox.read(), false);
  inbox.arrive(); const newId = inbox.getSnapshot().items[0].id;
  delay.resolve(); assert.equal(await reading, true);
  assert.equal(unreadCount(inbox.getSnapshot().items), 1);
  assert.equal(inbox.getSnapshot().items.find(item => item.id === newId)?.readAt, null);
  assert.ok(inbox.getSnapshot().items.filter(item => item.readAt).every(item => Date.parse(item.readAt!) >= Date.parse(item.createdAt)));
});

test("mutation failure preserves reads, retry succeeds; load failure is retryable", async () => {
  const inbox = new MockInbox(immediate); await inbox.load();
  inbox.setFailure("update", true);
  assert.equal(await inbox.read(), false); assert.equal(unreadCount(inbox.getSnapshot().items), 3);
  assert.equal(inbox.getSnapshot().notice, null); assert.ok(inbox.getSnapshot().error);
  await inbox.retry(); assert.equal(unreadCount(inbox.getSnapshot().items), 0);
  inbox.setFailure("load", true); await inbox.load(); assert.equal(inbox.getSnapshot().status, "error");
  await inbox.retry(); assert.equal(inbox.getSnapshot().status, "ready");
});

test("cancel/dispose suppress failures and late mutation; a new operation remains independent", async () => {
  const delay = deferred(); const inbox = new MockInbox(delay.wait);
  const first = inbox.load(); inbox.cancel(); delay.resolve(); await first;
  assert.equal(inbox.getSnapshot().error, null); assert.equal(inbox.getSnapshot().status, "idle");
  const second = inbox.load(); delay.resolve(); await second;
  const read = inbox.read(); inbox.dispose(); delay.resolve(); await read;
  assert.equal(unreadCount(inbox.getSnapshot().items), 3); assert.equal(inbox.getSnapshot().error, null);
});

test("real mock timer cancellation rejects promptly", async () => {
  const controller = new AbortController(); const promise = inboxDelay(controller.signal, 1000); controller.abort();
  await assert.rejects(promise, { name: "AbortError" });
});

test("deep links use only verified route IDs, no target grants access", () => {
  const verified = { providerIds: new Set(["1"]), bookingIds: new Set(["PF-DEMO-1"]) };
  assert.deepEqual(notificationDestination({ type: "PROVIDER", id: "1" }, verified), { kind: "available", href: "/providers/1?catalog=demo" });
  assert.deepEqual(notificationDestination({ type: "BOOKING", id: "PF-DEMO-1" }, verified), { kind: "available", href: "/bookings/PF-DEMO-1" });
  assert.deepEqual(notificationDestination({ type: "BOOKING", id: "foreign" }, verified), { kind: "missing" });
  assert.deepEqual(notificationDestination({ type: "REVIEW", id: "1" }, verified), { kind: "unsupported" });
  assert.deepEqual(notificationDestination(null, verified), { kind: "none" });
});

const dto = { id: "15", type: "BOOKING_CONFIRMED", title: "Title", body: "Body", payload: {},
  target: { type: "BOOKING", id: "42" }, isRead: false, readAt: null, createdAt: "2026-11-17T03:00:00Z" };
test("API adapter validates projection, paging anchor and inconsistent read state", () => {
  assert.equal(decodeNotification(dto).target?.id, "42");
});

test("localizeNotificationText translates all 6 backend English booking templates and preserves custom strings", () => {
  const cases: ReadonlyArray<{
    type: string;
    title: string;
    body: string;
    payload: NotificationPayload;
    expectedTitle: string;
    expectedBody: string;
  }> = [
    {
      type: "BOOKING_CREATED",
      title: "New booking request",
      body: "Tắm toàn thân for Miu on 2026-12-15 at 09:30 is waiting for your confirmation.",
      payload: {
        serviceName: "Tắm toàn thân",
        petName: "Miu",
        slotDate: "2026-12-15",
        startTime: "09:30",
      },
      expectedTitle: "Yêu cầu đặt lịch mới",
      expectedBody:
        "Dịch vụ Tắm toàn thân cho Miu vào lúc 09:30 ngày 15/12/2026 đang chờ cơ sở xác nhận.",
    },
    {
      type: "BOOKING_CONFIRMED",
      title: "Booking confirmed",
      body: "Your Tắm toàn thân booking for Miu on 2026-12-15 at 09:30 was confirmed.",
      payload: {},
      expectedTitle: "Lịch hẹn đã được xác nhận",
      expectedBody:
        "Lịch hẹn dịch vụ Tắm toàn thân cho Miu vào lúc 09:30 ngày 15/12/2026 đã được cơ sở xác nhận.",
    },
    {
      type: "BOOKING_REJECTED",
      title: "Booking declined",
      body: "Your Cắt tỉa booking for Bông on 2026-12-16 at 14:00 was declined by the provider.",
      payload: {},
      expectedTitle: "Lịch hẹn đã bị từ chối",
      expectedBody:
        "Lịch hẹn dịch vụ Cắt tỉa cho Bông vào lúc 14:00 ngày 16/12/2026 đã bị cơ sở từ chối.",
    },
    {
      type: "BOOKING_CANCELLED",
      title: "Booking cancelled",
      body: "The Spa booking for Lucky on 2026-12-17 at 10:15 was cancelled by the customer.",
      payload: {},
      expectedTitle: "Lịch hẹn đã bị hủy",
      expectedBody:
        "Lịch hẹn dịch vụ Spa cho Lucky vào lúc 10:15 ngày 17/12/2026 đã bị khách hàng hủy.",
    },
    {
      type: "BOOKING_COMPLETED",
      title: "Booking completed",
      body: "Your Grooming booking for Bánh Mì on 2026-12-18 at 16:00 was completed. You can now leave a review.",
      payload: {
        serviceName: "Grooming nâng cao",
        petName: "Bé Bánh Mì",
        slotDate: "2026-12-18",
        startTime: "16:00:00",
      },
      expectedTitle: "Lịch hẹn đã hoàn thành",
      expectedBody:
        "Lịch hẹn dịch vụ Grooming nâng cao cho Bé Bánh Mì vào lúc 16:00 ngày 18/12/2026 đã hoàn thành. Bạn có thể gửi đánh giá ngay bây giờ.",
    },
    {
      type: "BOOKING_NO_SHOW",
      title: "Booking marked as no-show",
      body: "Your Khám định kỳ booking for Coco on 2026-12-19 at 08:00 was marked as a no-show.",
      payload: {},
      expectedTitle: "Lịch hẹn được đánh dấu không đến",
      expectedBody:
        "Lịch hẹn dịch vụ Khám định kỳ cho Coco vào lúc 08:00 ngày 19/12/2026 đã được đánh dấu không đến.",
    },
  ];

  for (const item of cases) {
    const localized = localizeNotificationText(item);
    assert.equal(localized.title, item.expectedTitle);
    assert.equal(localized.body, item.expectedBody);
  }

  // Custom / non-matching strings remain completely unchanged
  assert.deepEqual(
    localizeNotificationText({
      type: "BOOKING_CONFIRMED",
      title: "A Booking Confirmed",
      body: "Body",
      payload: {},
    }),
    { title: "A Booking Confirmed", body: "Body" },
  );
  assert.deepEqual(
    localizeNotificationText({
      type: "SYSTEM_ANNOUNCEMENT",
      title: "Thông báo bảo trì",
      body: "Hệ thống bảo trì 22:00.",
      payload: {},
    }),
    { title: "Thông báo bảo trì", body: "Hệ thống bảo trì 22:00." },
  );
});

test("API adapter validates projection, paging anchor and inconsistent read state (continued)", () => {
  assert.equal(decodeNotification(dto).target?.id, "42");
  assert.throws(() => decodeNotification({ ...dto, isRead: true }));
  assert.throws(() => decodeNotification({ ...dto, id: 15 }));
  assert.throws(() => decodeNotification({ ...dto, id: "9223372036854775808" }));
  assert.throws(() => decodeNotification({ ...dto, target: { type: "BOOKING", id: "//evil" } }));
  assert.throws(() => decodeNotification({ ...dto, createdAt: "bad-date" }));
  assert.throws(() => decodeNotification({ ...dto, payload: { nested: { a: 1 } } }));
  const page = decodeInboxPage({ items: [dto], meta: { page: 1, limit: 20, totalItems: 1, totalPages: 1, hasNextPage: false, hasPreviousPage: false }, query: { status: "all", maxId: "15" } });
  assert.equal(page.query.maxId, "15");
  assert.throws(() => decodeInboxPage({ items: [], meta: {}, query: {} }));

  assert.deepEqual(decodeUnreadCount({ unreadCount: 4 }), { unreadCount: 4 });
  assert.throws(() => decodeUnreadCount({ unreadCount: -1 }));
  assert.throws(() => decodeUnreadCount({ unreadCount: "4" }));

  assert.deepEqual(decodeReadAllResult({ markedCount: 2, unreadCount: 1 }), { markedCount: 2, unreadCount: 1 });
  assert.throws(() => decodeReadAllResult({ markedCount: -1, unreadCount: 0 }));

  assert.deepEqual(
    decodeNotificationPreferences({
      pushEnabled: true,
      pushEnabledAt: "2026-12-07T10:00:00.000Z",
      pushAvailable: false,
      updatedAt: "2026-12-07T10:00:00.000Z",
    }),
    {
      pushEnabled: true,
      pushEnabledAt: "2026-12-07T10:00:00.000Z",
      pushAvailable: false,
      updatedAt: "2026-12-07T10:00:00.000Z",
    },
  );
  assert.deepEqual(
    decodeNotificationPreferences({
      pushEnabled: false,
      pushEnabledAt: null,
      pushAvailable: false,
      updatedAt: null,
    }),
    {
      pushEnabled: false,
      pushEnabledAt: null,
      pushAvailable: false,
      updatedAt: null,
    },
  );
  assert.throws(() =>
    decodeNotificationPreferences({
      pushEnabled: true,
      pushEnabledAt: null,
      pushAvailable: false,
      updatedAt: null,
    }),
  );
  assert.throws(() =>
    decodeNotificationPreferences({
      pushEnabled: false,
      pushEnabledAt: "2026-12-07T10:00:00.000Z",
      pushAvailable: false,
      updatedAt: null,
    }),
  );
});

test("failed read-all retries the original snapshot, leaving later arrivals unread", async () => {
  const delay = deferred(); const inbox = new MockInbox(delay.wait);
  const loading = inbox.load(); delay.resolve(); await loading;
  inbox.setFailure("update", true);
  const reading = inbox.read(); inbox.arrive(); delay.resolve(); await reading;
  assert.equal(unreadCount(inbox.getSnapshot().items), 4);
  const retry = inbox.retry(); delay.resolve(); await retry;
  assert.equal(unreadCount(inbox.getSnapshot().items), 1);
  assert.equal(inbox.getSnapshot().items[0].readAt, null);
});

test("fixed inbox return survives an expired mock notification without granting target access", () => {
  const items = inboxFixtures();
  assert.equal(inboxReturnHref("105", "/bookings/PF-DEMO-1", items), "/notifications");
  assert.equal(inboxReturnHref("105", "/bookings", items), "/notifications");
  assert.equal(inboxReturnHref("105", "/providers/1", items), "/notifications");
  assert.equal(inboxReturnHref("104", "/providers/1", items), "/notifications");
  assert.equal(inboxReturnHref("104", "/bookings/foreign", items), null);
  assert.equal(inboxReturnHref("101", "/providers/1", items), null);
  for (const value of [null, "", "0", "//external.test", "https://external.test"]) assert.equal(inboxReturnHref(value, "/bookings/missing", items), null);
  for (const path of ["/admin", "/providers/1/extra", "//external.test", "https://external.test"]) assert.equal(inboxReturnHref("105", path, items), null);
  assert.deepEqual(notificationDestination({ type: "BOOKING", id: "PF-DEMO-1" }, { providerIds: new Set(), bookingIds: new Set() }), { kind: "missing" });
});

test("liveNotificationDestination resolves all 14 types & 4 targets cleanly without ?catalog=demo", () => {
  assert.equal(NOTIFICATION_TYPES.length, 14);
  for (const type of NOTIFICATION_TYPES) {
    assert.ok(notificationIconKind(type));
  }

  // CUSTOMER routes (zero ?catalog=demo)
  for (const bookingType of [
    "BOOKING_CREATED",
    "BOOKING_CONFIRMED",
    "BOOKING_REJECTED",
    "BOOKING_CANCELLED",
    "BOOKING_COMPLETED",
    "BOOKING_NO_SHOW",
    "PAYMENT_STATUS_CHANGED",
  ] as const) {
    const dest = liveNotificationDestination(
      { type: bookingType, target: { type: "BOOKING", id: "99" } },
      "CUSTOMER",
    );
    assert.deepEqual(dest, { kind: "available", href: "/bookings/99" });
    assert.ok(!dest.href.includes("catalog=demo"));
  }
  assert.deepEqual(
    liveNotificationDestination(
      { type: "COMPLAINT_STATUS_CHANGED", target: { type: "COMPLAINT", id: "12" }, payload: { bookingId: "77" } },
      "CUSTOMER",
    ),
    { kind: "available", href: "/bookings/77" },
  );
  assert.deepEqual(
    liveNotificationDestination(
      { type: "COMPLAINT_CREATED", target: { type: "COMPLAINT", id: "12" } },
      "CUSTOMER",
    ),
    { kind: "available", href: "/bookings" },
  );
  assert.deepEqual(
    liveNotificationDestination(
      { type: "REVIEW_RECEIVED", target: { type: "REVIEW", id: "8" } },
      "CUSTOMER",
    ),
    { kind: "available", href: "/bookings" },
  );
  assert.deepEqual(
    liveNotificationDestination(
      { type: "PROVIDER_APPROVED", target: { type: "PROVIDER", id: "5" } },
      "CUSTOMER",
    ),
    { kind: "available", href: "/providers/5" },
  );
  assert.deepEqual(
    liveNotificationDestination(
      { type: "SYSTEM_ANNOUNCEMENT", target: null },
      "CUSTOMER",
    ),
    { kind: "none" },
  );

  // PROVIDER_OWNER routes (Cluster 7B: REVIEW deep-links directly to /dashboard/reviews)
  assert.deepEqual(
    liveNotificationDestination(
      { type: "BOOKING_CREATED", target: { type: "BOOKING", id: "99" } },
      "PROVIDER_OWNER",
    ),
    { kind: "available", href: "/dashboard/bookings" },
  );
  assert.deepEqual(
    liveNotificationDestination(
      { type: "REVIEW_RECEIVED", target: { type: "REVIEW", id: "8" } },
      "PROVIDER_OWNER",
    ),
    { kind: "available", href: "/dashboard/reviews" },
  );
  for (const providerType of ["PROVIDER_APPROVED", "PROVIDER_REJECTED", "PROVIDER_SUSPENDED"] as const) {
    assert.deepEqual(
      liveNotificationDestination(
        { type: providerType, target: { type: "PROVIDER", id: "5" } },
        "PROVIDER_OWNER",
      ),
      { kind: "available", href: "/dashboard/profile" },
    );
  }
  assert.deepEqual(
    liveNotificationDestination(
      { type: "COMPLAINT_CREATED", target: { type: "COMPLAINT", id: "12" } },
      "PROVIDER_OWNER",
    ),
    { kind: "unsupported" },
  );
  assert.deepEqual(
    liveNotificationDestination(
      { type: "BOOKING_CREATED", target: { type: "BOOKING", id: "99" } },
      "PROVIDER_STAFF",
    ),
    { kind: "available", href: "/staff/bookings" },
  );
  assert.deepEqual(
    liveNotificationDestination(
      { type: "PROVIDER_APPROVED", target: { type: "PROVIDER", id: "5" } },
      "ADMIN",
    ),
    { kind: "available", href: "/admin/providers" },
  );
  assert.deepEqual(
    liveNotificationDestination(
      { type: "REVIEW_RECEIVED", target: { type: "REVIEW", id: "8" } },
      "ADMIN",
    ),
    { kind: "available", href: "/admin/reviews" },
  );
  assert.deepEqual(
    liveNotificationDestination(
      { type: "COMPLAINT_CREATED", target: { type: "COMPLAINT", id: "12" } },
      "ADMIN",
    ),
    { kind: "available", href: "/admin/complaints" },
  );

  // BIGINT max helper handles numeric order ("30" > "9")
  assert.equal(maxNotificationId([{ id: "9" }, { id: "30" }, { id: "2" }]), "30");
  assert.equal(maxNotificationId([{ id: "9" }], "9007199254740993"), "9007199254740993");
});

test("privateCache barrier rejects stale in-flight GET after session switch or invalidation", async () => {
  const cache = new QueryCache();
  cache.changeSession("user-A");

  const gate = deferred();
  const pendingList = listNotifications(
    { page: 1, limit: 20, status: "all" },
    {},
    {
      cache,
      request: async () => {
        await gate.wait();
        return {
          status: 200,
          headers: new Headers(),
          body: decodeInboxPage({
            items: [dto],
            meta: { page: 1, limit: 20, totalItems: 1, totalPages: 1, hasNextPage: false, hasPreviousPage: false },
            query: { status: "all", maxId: "15" },
          }),
        };
      },
    },
  );

  // Switch session before GET resolves
  cache.changeSession("user-B");
  gate.resolve();
  await assert.rejects(pendingList, { name: "AbortError" });
  assert.equal(cache.read(queryKeys.notifications.list("all", 1, 20, null)), undefined);

  // Also test invalidation during unread-count
  const gate2 = deferred();
  const pendingUnread = getUnreadNotificationCount(
    {},
    {
      cache,
      request: async () => {
        await gate2.wait();
        return { status: 200, headers: new Headers(), body: { unreadCount: 5 } };
      },
    },
  );
  await markNotificationRead(
    "15",
    {},
    {
      cache,
      request: async () => ({
        status: 200,
        headers: new Headers(),
        body: decodeNotification({ ...dto, isRead: true, readAt: "2026-11-17T04:00:00Z" }),
      }),
    },
  );
  gate2.resolve();
  await assert.rejects(pendingUnread, { name: "AbortError" });

  // Normal read succeeds and freshness is 0
  const freshDetail = await getNotificationById(
    "15",
    {},
    {
      cache,
      request: async () => ({ status: 200, headers: new Headers(), body: decodeNotification(dto) }),
    },
  );
  assert.equal(freshDetail.id, "15");
  assert.equal(cache.read(queryKeys.notifications.detail("15")), undefined);
});

test("FE-054 saveNotificationPreferencesWithReconcile reconciles uncertain/timeout errors via GET", async () => {
  const cache = new QueryCache();
  cache.changeSession("user-1");

  const enabledPrefs = {
    pushEnabled: true,
    pushEnabledAt: "2026-12-07T10:00:00.000Z",
    pushAvailable: false,
    updatedAt: "2026-12-07T10:00:00.000Z",
  };
  const disabledPrefs = {
    pushEnabled: false,
    pushEnabledAt: null,
    pushAvailable: false,
    updatedAt: "2026-12-07T10:05:00.000Z",
  };

  // 1. Direct save succeeds
  const direct = await saveNotificationPreferencesWithReconcile(
    true,
    {},
    {
      cache,
      request: async (path, options) => {
        assert.equal(path, "/notification-preferences");
        assert.equal(options?.method, "PATCH");
        assert.deepEqual(options?.body, { pushEnabled: true });
        return { status: 200, headers: new Headers(), body: enabledPrefs };
      },
    },
  );
  assert.equal(direct.kind, "saved");
  if (direct.kind === "saved") assert.equal(direct.preferences.pushEnabled, true);

  // 2. Network timeout on PATCH -> GET shows server applied true
  let reconcilingCalls = 0;
  const reconciledApplied = await saveNotificationPreferencesWithReconcile(
    true,
    { onReconciling: () => { reconcilingCalls++; } },
    {
      cache,
      request: async (_path, options) => {
        if (options?.method === "PATCH") throw new ApiError("network");
        return { status: 200, headers: new Headers(), body: enabledPrefs };
      },
    },
  );
  assert.equal(reconcilingCalls, 1);
  assert.equal(reconciledApplied.kind, "reconciled-applied");

  // 3. 503 on PATCH -> GET shows server still false
  const reconciledUnchanged = await saveNotificationPreferencesWithReconcile(
    true,
    {},
    {
      cache,
      request: async (_path, options) => {
        if (options?.method === "PATCH") throw new ApiError("http", 503, "SERVER_ERROR");
        return { status: 200, headers: new Headers(), body: disabledPrefs };
      },
    },
  );
  assert.equal(reconciledUnchanged.kind, "reconciled-unchanged");
  if (reconciledUnchanged.kind === "reconciled-unchanged") {
    assert.equal(reconciledUnchanged.preferences.pushEnabled, false);
  }

  // 4. Network error on BOTH PATCH and GET -> uncertain
  const uncertain = await saveNotificationPreferencesWithReconcile(
    true,
    {},
    {
      cache,
      request: async () => {
        throw new ApiError("network");
      },
    },
  );
  assert.equal(uncertain.kind, "uncertain");

  // 5. Definite 400 error -> failed without extra GET
  const calledMethods: string[] = [];
  const definite = await saveNotificationPreferencesWithReconcile(
    false,
    {},
    {
      cache,
      request: async (_path, options) => {
        calledMethods.push(options?.method ?? "GET");
        throw new ApiError("http", 400, "INVALID_INPUT");
      },
    },
  );
  assert.equal(definite.kind, "failed");
  assert.deepEqual(calledMethods, ["PATCH"]);

  // Direct get + update work with cache
  const fetched = await getNotificationPreferences(
    {},
    { cache, request: async () => ({ status: 200, headers: new Headers(), body: disabledPrefs }) },
  );
  assert.equal(fetched.pushAvailable, false);
  const updated = await updateNotificationPreferences(
    true,
    {},
    { cache, request: async () => ({ status: 200, headers: new Headers(), body: enabledPrefs }) },
  );
  assert.equal(updated.pushEnabled, true);
  const readAllRes = await markAllNotificationsRead(
    "42",
    {},
    {
      cache,
      request: async (_path, options) => {
        assert.deepEqual(options?.body, { upToId: "42" });
        return { status: 200, headers: new Headers(), body: { markedCount: 2, unreadCount: 0 } };
      },
    },
  );
  assert.deepEqual(readAllRes, { markedCount: 2, unreadCount: 0 });
});

test("LiveCustomerInbox fires 0 requests when unauthenticated and isolates Customer A -> Customer B", async () => {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  const cache = new QueryCache();

  let currentUser = "A";
  const inbox = new LiveCustomerInbox({
    cache,
    request: async (path, options, decode) => {
      calls.push({ path, method: options?.method ?? "GET", body: options?.body });
      if (path === "/notifications/unread-count") {
        const raw = { unreadCount: currentUser === "A" ? 2 : 0 };
        return { status: 200, headers: new Headers(), body: decode ? decode(raw) : raw };
      }
      if (path.startsWith("/notifications?")) {
        const raw =
          currentUser === "A"
            ? {
                items: [
                  { ...dto, id: "200", title: "A Booking Confirmed" },
                  { ...dto, id: "199", title: "A Earlier Notice" },
                ],
                meta: { page: 1, limit: 20, totalItems: 2, totalPages: 1, hasNextPage: false, hasPreviousPage: false },
                query: { status: "all", maxId: "200" },
              }
            : {
                items: [],
                meta: { page: 1, limit: 20, totalItems: 0, totalPages: 0, hasNextPage: false, hasPreviousPage: false },
                query: { status: "all", maxId: null },
              };
        return { status: 200, headers: new Headers(), body: decode ? decode(raw) : raw };
      }
      if (path === "/notifications/read-all") {
        const raw = { markedCount: 2, unreadCount: 0 };
        return { status: 200, headers: new Headers(), body: decode ? decode(raw) : raw };
      }
      throw new Error("Unexpected path: " + path);
    },
  });

  // Anonymous guest -> 0 requests
  inbox.syncSession(null, false);
  assert.equal(calls.length, 0);
  assert.equal(inbox.getSnapshot().unreadLoaded, false);
  assert.equal(inbox.getSnapshot().sessionReady, false);
  assert.equal(inbox.getSnapshot().sessionIdentity, null);

  // Customer A authenticates
  cache.changeSession("A");
  inbox.syncSession("genA:1:CUSTOMER", true);
  assert.equal(inbox.getSnapshot().sessionReady, true);
  assert.equal(inbox.getSnapshot().sessionIdentity, "genA:1:CUSTOMER");
  await inbox.load();
  assert.equal(inbox.getSnapshot().unreadCount, 2);
  assert.equal(inbox.getSnapshot().items[0].title, "A Booking Confirmed");

  // Read-all sends captured upToId = "200"
  await inbox.read();
  const readAllCall = calls.find((c) => c.path === "/notifications/read-all");
  assert.deepEqual(readAllCall?.body, { upToId: "200" });
  assert.equal(inbox.getSnapshot().unreadCount, 0);

  // Logout immediately wipes A's items and badge
  inbox.syncSession(null, false);
  assert.equal(inbox.getSnapshot().items.length, 0);
  assert.equal(inbox.getSnapshot().unreadCount, 0);
  assert.equal(inbox.getSnapshot().unreadLoaded, false);

  // Customer B logs in -> 0 leakage of A
  currentUser = "B";
  cache.changeSession("B");
  inbox.syncSession("genB:2:CUSTOMER", true);
  await inbox.load();
  assert.equal(inbox.getSnapshot().items.length, 0);
  assert.equal(inbox.getSnapshot().unreadCount, 0);
});

test("handleBff supports all 7 notification routes with strict validation, CSRF, projection and no-store headers", async () => {
  const prevOrigin = process.env.BFF_APP_ORIGIN;
  const prevApi = process.env.PAWFLOW_API_URL;
  const prevFetch = globalThis.fetch;

  const generation = randomUUID();
  const cookieVal = "a".repeat(43);
  const sessionRow: Session = {
    id_hash: "hash",
    generation,
    previous_id_hash: null,
    previous_generation: null,
    state: "active",
    user_id: "42",
    backend_session_id: randomUUID(),
    tokens: "encrypted",
    expires_at: new Date(Date.now() + 60_000),
    access_expires_at: new Date(Date.now() + 60_000),
    operation_id: null,
    lease_until: null,
  };
  const deps: BffHandlerDeps = {
    store: {
      read: async () => sessionRow,
      create: async () => { throw new Error("unused"); },
      access: async () => sessionRow,
      open: () => ({ accessToken: "tok", refreshToken: "r".repeat(43) }),
      assertCurrent: async () => {},
      revoke: async () => {},
      end: async () => sessionRow,
      beginLogin: async () => sessionRow,
      activate: async () => { throw new Error("unused"); },
      failLogin: async () => {},
      revokeUser: async () => {},
      revokeBackend: async () => {},
    },
  };

  const upstreamCalls: Array<{ url: string; method: string; body: string | null }> = [];
  process.env.BFF_APP_ORIGIN = "http://localhost:3000";
  process.env.PAWFLOW_API_URL = "http://api.local/api";

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : null;
    upstreamCalls.push({ url, method, body });

    if (url.includes("/notifications/unread-count")) {
      return Response.json({ unreadCount: 3, internalLeak: "secret" });
    }
    if (url.includes("/notifications/read-all")) {
      return Response.json({ markedCount: 2, unreadCount: 1, secret: "strip" });
    }
    if (url.endsWith("/notifications/15/read")) {
      return Response.json({
        ...dto,
        isRead: true,
        readAt: "2026-11-17T04:00:00.000Z",
        recipientUserId: "42",
        eventKey: "booking:42:CONFIRMED",
      });
    }
    if (url.endsWith("/notifications/404")) {
      return Response.json({ message: "Notification not found" }, { status: 404 });
    }
    if (url.endsWith("/notifications/15")) {
      return Response.json({
        ...dto,
        recipientUserId: "42",
        eventKey: "booking:42:CONFIRMED",
      });
    }
    if (url.includes("/notifications")) {
      return Response.json({
        items: [{ ...dto, recipientUserId: "42", eventKey: "secret-key" }],
        meta: { page: 1, limit: 20, totalItems: 1, totalPages: 1, hasNextPage: false, hasPreviousPage: false, extraMeta: true },
        query: { status: "unread", maxId: "15", extraQuery: true },
        leaked: "no",
      });
    }
    if (url.endsWith("/notification-preferences")) {
      if (method === "PATCH") {
        const parsed = body ? JSON.parse(body) : {};
        return Response.json({
          pushEnabled: parsed.pushEnabled,
          pushEnabledAt: parsed.pushEnabled ? "2026-12-07T10:00:00.000Z" : null,
          pushAvailable: false,
          updatedAt: "2026-12-07T10:00:00.000Z",
          userId: "42",
        });
      }
      return Response.json({
        pushEnabled: false,
        pushEnabledAt: null,
        pushAvailable: false,
        updatedAt: null,
        userId: "42",
      });
    }
    throw new Error("Unexpected upstream: " + url);
  };

  function makeReq(
    pathWithQuery: string,
    method: "GET" | "PATCH" = "GET",
    rawBody?: string,
    extraHeaders: Record<string, string> = {},
  ) {
    const cookieName = process.env.NODE_ENV === "production" ? "__Host-pawflow-session" : "pawflow-session";
    const headers: Record<string, string> = {
      origin: "http://localhost:3000",
      "sec-fetch-site": "same-origin",
      cookie: `${cookieName}=${cookieVal}`,
      "x-bff-generation": generation,
      ...extraHeaders,
    };
    if (rawBody !== undefined && !("content-type" in headers)) {
      headers["content-type"] = "application/json";
    }
    return new Request(`http://localhost:3000/api/bff/${pathWithQuery}`, {
      method,
      headers,
      ...(rawBody !== undefined ? { body: rawBody } : {}),
    });
  }

  try {
    // 1. GET notifications with valid query -> projects whitelist & no-store + Vary: Cookie
    const listRes = await handleBff(makeReq("notifications?page=1&limit=20&status=unread&maxId=15"), "notifications", deps);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(listRes.headers.get("vary"), "Cookie");
    const listText = await listRes.text();
    assert.ok(!listText.includes("recipientUserId"));
    assert.ok(!listText.includes("eventKey"));
    assert.ok(!listText.includes("extraMeta"));
    assert.ok(!listText.includes("leaked"));

    // Invalid query params rejected before upstream
    const beforeInvalid = upstreamCalls.length;
    for (const badQuery of [
      "notifications?page=0",
      "notifications?page=1001",
      "notifications?limit=0",
      "notifications?limit=51",
      "notifications?status=archived",
      "notifications?maxId=0",
      "notifications?maxId=9223372036854775808",
      "notifications?unknown=1",
      "notifications?page=1&page=2",
    ]) {
      const res = await handleBff(makeReq(badQuery), "notifications", deps);
      assert.equal(res.status, 400, `Expected 400 for ${badQuery}`);
      assert.equal((await res.json()).code, "INVALID_QUERY");
    }
    assert.equal(upstreamCalls.length, beforeInvalid);

    // 2. GET unread-count
    const unreadRes = await handleBff(makeReq("notifications/unread-count"), "notifications/unread-count", deps);
    assert.equal(unreadRes.status, 200);
    assert.deepEqual(await unreadRes.json(), { unreadCount: 3 });
    assert.equal((await handleBff(makeReq("notifications/unread-count?x=1"), "notifications/unread-count", deps)).status, 400);

    // 3. GET notifications/:id
    const detailRes = await handleBff(makeReq("notifications/15"), "notifications/15", deps);
    assert.equal(detailRes.status, 200);
    const detailJson = await detailRes.json();
    assert.equal(detailJson.id, "15");
    assert.equal(detailJson.recipientUserId, undefined);

    const notFoundRes = await handleBff(makeReq("notifications/404"), "notifications/404", deps);
    assert.equal(notFoundRes.status, 404);
    assert.equal((await notFoundRes.json()).code, "NOTIFICATION_NOT_FOUND");

    assert.equal((await handleBff(makeReq("notifications/0"), "notifications/0", deps)).status, 400);
    assert.equal((await handleBff(makeReq("notifications/abc"), "notifications/abc", deps)).status, 400);

    // 4. PATCH notifications/:id/read (bodyless 0-byte, {}, rejects extra keys, rejects CSRF)
    const readRes = await handleBff(makeReq("notifications/15/read", "PATCH"), "notifications/15/read", deps);
    assert.equal(readRes.status, 200);
    assert.equal((await readRes.json()).isRead, true);
    assert.equal((await handleBff(makeReq("notifications/15/read", "PATCH", "{}"), "notifications/15/read", deps)).status, 200);
    assert.equal((await handleBff(makeReq("notifications/15/read", "PATCH", JSON.stringify({ extra: 1 })), "notifications/15/read", deps)).status, 400);
    assert.equal((await handleBff(makeReq("notifications/15/read", "PATCH", undefined, { origin: "https://evil.example" }), "notifications/15/read", deps)).status, 403);

    // 5. PATCH notifications/read-all
    const readAllEmpty = await handleBff(makeReq("notifications/read-all", "PATCH"), "notifications/read-all", deps);
    assert.equal(readAllEmpty.status, 200);
    assert.deepEqual(await readAllEmpty.json(), { markedCount: 2, unreadCount: 1 });
    const readAllUpTo = await handleBff(makeReq("notifications/read-all", "PATCH", JSON.stringify({ upToId: "15" })), "notifications/read-all", deps);
    assert.equal(readAllUpTo.status, 200);
    assert.equal(upstreamCalls[upstreamCalls.length - 1].body, JSON.stringify({ upToId: "15" }));
    for (const badBody of [{ upToId: 15 }, { upToId: "0" }, { upToId: "15", extra: true }]) {
      const res = await handleBff(makeReq("notifications/read-all", "PATCH", JSON.stringify(badBody)), "notifications/read-all", deps);
      assert.equal(res.status, 400);
    }

    // 6. GET notification-preferences
    const prefGet = await handleBff(makeReq("notification-preferences"), "notification-preferences", deps);
    assert.equal(prefGet.status, 200);
    const prefGetBody = await prefGet.json();
    assert.deepEqual(prefGetBody, { pushEnabled: false, pushEnabledAt: null, pushAvailable: false, updatedAt: null });

    // 7. PATCH notification-preferences (strict boolean, no unknown keys)
    const prefPatch = await handleBff(makeReq("notification-preferences", "PATCH", JSON.stringify({ pushEnabled: true })), "notification-preferences", deps);
    assert.equal(prefPatch.status, 200);
    const prefPatchBody = await prefPatch.json();
    assert.equal(prefPatchBody.pushEnabled, true);
    assert.equal(prefPatchBody.userId, undefined);

    for (const badPref of [{}, { pushEnabled: "true" }, { pushEnabled: 1 }, { pushEnabled: null }, { pushEnabled: true, userId: "1" }]) {
      const res = await handleBff(makeReq("notification-preferences", "PATCH", JSON.stringify(badPref)), "notification-preferences", deps);
      assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(badPref)}`);
      assert.equal((await res.json()).code, "INVALID_INPUT");
    }

    // Auth required (wrong generation -> 401)
    assert.equal(
      (await handleBff(makeReq("notification-preferences", "GET", undefined, { "x-bff-generation": randomUUID() }), "notification-preferences", deps)).status,
      401,
    );
  } finally {
    globalThis.fetch = prevFetch;
    if (prevOrigin === undefined) delete process.env.BFF_APP_ORIGIN;
    else process.env.BFF_APP_ORIGIN = prevOrigin;
    if (prevApi === undefined) delete process.env.PAWFLOW_API_URL;
    else process.env.PAWFLOW_API_URL = prevApi;
  }
});
