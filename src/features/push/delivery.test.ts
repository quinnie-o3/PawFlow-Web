import test from "node:test";
import assert from "node:assert/strict";
import { QueryCache } from "../../lib/api/queryCache";
import { LiveCustomerInbox } from "../customer-notifications/liveInbox";
import {
  publishInboxRefresh,
  subscribeInboxRefresh,
} from "../notifications/liveApi";
import { canRoleAccessPostLoginPath } from "../session/routeAccess";
import {
  parseColdOpenPushParams,
  parsePushBroadcastMessage,
  parseServiceWorkerPushMessage,
  resolvePushDestination,
  sanitizePushDisplayText,
  sanitizePushMeta,
  shouldYieldToastClaim,
  stripColdOpenPushParams,
  ToastDeduplicator,
} from "./delivery";

test("sanitizePushMeta and parseServiceWorkerPushMessage strictly filter BIGINT/enum and strip URL/XSS/PII keys", () => {
  const valid = sanitizePushMeta({
    notificationId: "9007199254740993",
    type: "BOOKING_CONFIRMED",
    targetType: "BOOKING",
    targetId: "9007199254740995",
    url: "https://evil.example/phish",
    link: "javascript:alert(1)",
    href: "//evil.example",
    token: "secret",
    email: "victim@example.test",
  });
  assert.deepEqual(valid, {
    notificationId: "9007199254740993",
    type: "BOOKING_CONFIRMED",
    targetType: "BOOKING",
    targetId: "9007199254740995",
  });
  assert.equal("url" in (valid as Record<string, unknown>), false);
  assert.equal("link" in (valid as Record<string, unknown>), false);

  // Invalid IDs (0, negative, overflow BIGINT, non-string) rejected
  for (const badId of [
    "0",
    "-1",
    "abc",
    "9223372036854775808",
    123,
    null,
  ]) {
    assert.equal(
      sanitizePushMeta({ notificationId: badId, type: "BOOKING_CONFIRMED" }),
      null,
    );
  }
  assert.equal(
    sanitizePushMeta({ notificationId: "10", type: "UNKNOWN_TYPE" }),
    null,
  );

  // Unpaired targetType/targetId is dropped cleanly while keeping core metadata
  assert.deepEqual(
    sanitizePushMeta({
      notificationId: "10",
      type: "BOOKING_CREATED",
      targetType: "BOOKING",
      targetId: "0",
    }),
    { notificationId: "10", type: "BOOKING_CREATED" },
  );

  const fg = parseServiceWorkerPushMessage({
    type: "foreground-push",
    notification: {
      title: "  Lịch hẹn mới\u0000\n  ",
      body: "Khách vừa đặt lịch\u0007",
    },
    data: {
      notificationId: "42",
      type: "BOOKING_CREATED",
      targetType: "BOOKING",
      targetId: "77",
      url: "https://evil.example",
    },
    claimToast: false,
  });
  assert.deepEqual(fg, {
    kind: "foreground-push",
    title: "Lịch hẹn mới",
    body: "Khách vừa đặt lịch",
    data: {
      notificationId: "42",
      type: "BOOKING_CREATED",
      targetType: "BOOKING",
      targetId: "77",
    },
    claimToast: false,
  });

  const click = parseServiceWorkerPushMessage({
    type: "notification-click",
    data: { notificationId: "42", type: "SYSTEM_ANNOUNCEMENT" },
  });
  assert.deepEqual(click, {
    kind: "notification-click",
    data: { notificationId: "42", type: "SYSTEM_ANNOUNCEMENT" },
  });

  assert.equal(parseServiceWorkerPushMessage({ type: "other" }), null);
  assert.equal(sanitizePushDisplayText("\u0000  ", 50, "Fallback"), "Fallback");
});

test("cold-open query params parse strictly and strip cleanly without disturbing unrelated params", () => {
  const parsed = parseColdOpenPushParams(
    "?pushNotification=55&pushType=BOOKING_CONFIRMED&pushTargetType=BOOKING&pushTargetId=99&url=https://evil.example",
  );
  assert.deepEqual(parsed, {
    notificationId: "55",
    type: "BOOKING_CONFIRMED",
    targetType: "BOOKING",
    targetId: "99",
  });

  // Duplicate params rejected
  assert.equal(
    parseColdOpenPushParams(
      "?pushNotification=55&pushNotification=56&pushType=BOOKING_CONFIRMED",
    ),
    null,
  );
  // Overflow BIGINT rejected
  assert.equal(
    parseColdOpenPushParams(
      "?pushNotification=9223372036854775808&pushType=BOOKING_CONFIRMED",
    ),
    null,
  );

  assert.equal(
    stripColdOpenPushParams(
      "/security",
      "?pushNotification=55&pushType=BOOKING_CONFIRMED&keep=1",
    ),
    "/security?keep=1",
  );
  assert.equal(
    stripColdOpenPushParams("/security", "?pushNotification=55"),
    "/security",
  );
  assert.equal(stripColdOpenPushParams("/security", "?keep=1"), null);
});

test("ToastDeduplicator enforces TTL 60s, LRU capacity 100, cross-tab markSeen, and clear on logout/switch", () => {
  let now = 1_000_000;
  const dedup = new ToastDeduplicator({
    ttlMs: 60_000,
    capacity: 3,
    now: () => now,
  });

  assert.equal(dedup.tryClaim("10"), true);
  assert.equal(dedup.tryClaim("10"), false, "duplicate within TTL blocked");

  // Sibling tab broadcast marks ID seen -> local tab cannot claim duplicate
  dedup.markSeen("11");
  assert.equal(dedup.tryClaim("11"), false);

  // LRU eviction when exceeding capacity=3
  assert.equal(dedup.tryClaim("12"), true);
  assert.equal(dedup.tryClaim("13"), true);
  assert.equal(dedup.size(), 3);
  assert.equal(dedup.has("10"), false, "oldest entry evicted by LRU");
  assert.equal(dedup.has("13"), true);

  // Expiry after 60s TTL allows re-claiming
  now += 60_001;
  assert.equal(dedup.size(), 0);
  assert.equal(dedup.tryClaim("13"), true);

  // Logout/session switch clears immediately
  dedup.clear();
  assert.equal(dedup.size(), 0);
  assert.equal(dedup.tryClaim("13"), true);
});

test("multi-tab BroadcastChannel parser and deterministic tie-breaker select exactly 1 winning tab", () => {
  const claim = parsePushBroadcastMessage({
    type: "toast-claimed",
    identity: "gen1:42:PROVIDER_OWNER",
    senderId: "tab-a",
    notificationId: "88",
    claimedAt: 1000,
    focused: true,
  });
  assert.deepEqual(claim, {
    type: "toast-claimed",
    identity: "gen1:42:PROVIDER_OWNER",
    senderId: "tab-a",
    notificationId: "88",
    claimedAt: 1000,
    focused: true,
  });

  const refresh = parsePushBroadcastMessage({
    type: "inbox-refresh",
    identity: "gen1:42:PROVIDER_OWNER",
    senderId: "tab-a",
    notificationId: "88",
  });
  assert.equal(refresh?.type, "inbox-refresh");
  assert.equal(
    parsePushBroadcastMessage({ type: "toast-claimed", notificationId: "0" }),
    null,
  );

  // Focused beats unfocused
  assert.equal(
    shouldYieldToastClaim(
      { focused: false, claimedAt: 900, senderId: "a" },
      { focused: true, claimedAt: 1000, senderId: "z" },
    ),
    true,
  );
  // Earlier timestamp beats later timestamp when focus matches
  assert.equal(
    shouldYieldToastClaim(
      { focused: true, claimedAt: 1005, senderId: "a" },
      { focused: true, claimedAt: 1000, senderId: "z" },
    ),
    true,
  );
  // Equal timestamp & focus -> smaller senderId wins symmetrically (exactly 1 winner)
  const local = { focused: true, claimedAt: 1000, senderId: "tab-b" };
  const remote = { focused: true, claimedAt: 1000, senderId: "tab-a" };
  assert.equal(shouldYieldToastClaim(local, remote), true);
  assert.equal(shouldYieldToastClaim(remote, local), false);
});

test("resolvePushDestination routes safely across all 4 roles with RBAC check and Customer fromNotification", () => {
  // CUSTOMER
  assert.equal(
    resolvePushDestination(
      {
        notificationId: "50",
        type: "BOOKING_CONFIRMED",
        targetType: "BOOKING",
        targetId: "123",
      },
      "CUSTOMER",
    ),
    "/bookings/123?fromNotification=50",
  );
  assert.equal(
    resolvePushDestination(
      {
        notificationId: "51",
        type: "COMPLAINT_STATUS_CHANGED",
        targetType: "COMPLAINT",
        targetId: "12",
      },
      "CUSTOMER",
    ),
    "/bookings?fromNotification=51",
  );
  assert.equal(
    resolvePushDestination(
      {
        notificationId: "52",
        type: "PROVIDER_APPROVED",
        targetType: "PROVIDER",
        targetId: "7",
      },
      "CUSTOMER",
    ),
    "/providers/7?fromNotification=52",
  );
  assert.equal(
    resolvePushDestination(
      { notificationId: "53", type: "SYSTEM_ANNOUNCEMENT" },
      "CUSTOMER",
    ),
    "/notifications",
  );

  // PROVIDER_OWNER
  assert.equal(
    resolvePushDestination(
      {
        notificationId: "60",
        type: "BOOKING_CREATED",
        targetType: "BOOKING",
        targetId: "99",
      },
      "PROVIDER_OWNER",
    ),
    "/dashboard/bookings",
  );
  assert.equal(
    resolvePushDestination(
      {
        notificationId: "61",
        type: "REVIEW_RECEIVED",
        targetType: "REVIEW",
        targetId: "18",
      },
      "PROVIDER_OWNER",
    ),
    "/dashboard/reviews",
  );
  assert.equal(
    resolvePushDestination(
      {
        notificationId: "62",
        type: "PROVIDER_APPROVED",
        targetType: "PROVIDER",
        targetId: "5",
      },
      "PROVIDER_OWNER",
    ),
    "/dashboard/profile",
  );
  assert.equal(
    resolvePushDestination(
      {
        notificationId: "63",
        type: "COMPLAINT_CREATED",
        targetType: "COMPLAINT",
        targetId: "4",
      },
      "PROVIDER_OWNER",
    ),
    "/dashboard/notifications",
  );

  // PROVIDER_STAFF
  assert.equal(
    resolvePushDestination(
      {
        notificationId: "70",
        type: "BOOKING_CREATED",
        targetType: "BOOKING",
        targetId: "99",
      },
      "PROVIDER_STAFF",
    ),
    "/staff/bookings",
  );
  assert.equal(
    resolvePushDestination(
      { notificationId: "71", type: "SYSTEM_ANNOUNCEMENT" },
      "PROVIDER_STAFF",
    ),
    "/staff",
  );

  // ADMIN
  assert.equal(
    resolvePushDestination(
      {
        notificationId: "80",
        type: "PROVIDER_APPROVED",
        targetType: "PROVIDER",
        targetId: "5",
      },
      "ADMIN",
    ),
    "/admin/providers",
  );
  assert.equal(
    resolvePushDestination(
      {
        notificationId: "81",
        type: "REVIEW_RECEIVED",
        targetType: "REVIEW",
        targetId: "8",
      },
      "ADMIN",
    ),
    "/admin/reviews",
  );
  assert.equal(
    resolvePushDestination(
      {
        notificationId: "82",
        type: "COMPLAINT_CREATED",
        targetType: "COMPLAINT",
        targetId: "12",
      },
      "ADMIN",
    ),
    "/admin/complaints",
  );
  assert.equal(
    resolvePushDestination(
      {
        notificationId: "83",
        type: "BOOKING_CREATED",
        targetType: "BOOKING",
        targetId: "99",
      },
      "ADMIN",
    ),
    "/admin",
  );

  // Verify every role destination passes canRoleAccessPostLoginPath
  for (const [role, meta] of [
    ["CUSTOMER", { notificationId: "1", type: "BOOKING_CONFIRMED", targetType: "BOOKING", targetId: "9" }],
    ["PROVIDER_OWNER", { notificationId: "2", type: "BOOKING_CREATED", targetType: "BOOKING", targetId: "9" }],
    ["PROVIDER_STAFF", { notificationId: "3", type: "BOOKING_CREATED", targetType: "BOOKING", targetId: "9" }],
    ["ADMIN", { notificationId: "4", type: "COMPLAINT_CREATED", targetType: "COMPLAINT", targetId: "9" }],
  ] as const) {
    const href = resolvePushDestination(meta, role);
    const pathname = new URL(href, "https://pawflow.invalid").pathname;
    assert.equal(canRoleAccessPostLoginPath(role, pathname), true);
  }
});

test("publishInboxRefresh / subscribeInboxRefresh refreshes LiveCustomerInbox badge and page 1 only when authenticated", async () => {
  const cache = new QueryCache();
  let serverUnread = 1;
  const calls: string[] = [];

  const inbox = new LiveCustomerInbox({
    cache,
    request: async (reqPath, _opts, decode) => {
      calls.push(reqPath);
      if (reqPath === "/notifications/unread-count") {
        const raw = { unreadCount: serverUnread };
        return {
          status: 200,
          headers: new Headers(),
          body: decode ? decode(raw) : raw,
        };
      }
      if (reqPath.startsWith("/notifications?")) {
        const raw = {
          items: [
            {
              id: String(100 + serverUnread),
              type: "BOOKING_CONFIRMED",
              title: `Xác nhận #${serverUnread}`,
              body: "Đã xác nhận",
              payload: {},
              target: { type: "BOOKING", id: "50" },
              isRead: false,
              readAt: null,
              createdAt: "2026-12-08T08:00:00.000Z",
            },
          ],
          meta: {
            page: 1,
            limit: 20,
            totalItems: serverUnread,
            totalPages: 1,
            hasNextPage: false,
            hasPreviousPage: false,
          },
          query: { status: "all", maxId: String(100 + serverUnread) },
        };
        return {
          status: 200,
          headers: new Headers(),
          body: decode ? decode(raw) : raw,
        };
      }
      throw new Error(`Unexpected path: ${reqPath}`);
    },
  });

  const unsub = subscribeInboxRefresh(() => inbox.handlePushRefresh());
  try {
    // Unauthenticated: publishInboxRefresh triggers 0 requests
    publishInboxRefresh("foreground-push");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls.length, 0);

    // Authenticated on /discover (status === "idle"): refreshes unread count only
    cache.changeSession("user-1");
    inbox.syncSession("gen1:1:CUSTOMER", true);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(inbox.getSnapshot().unreadCount, 1);

    serverUnread = 2;
    publishInboxRefresh("foreground-push");
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(inbox.getSnapshot().unreadCount, 2);

    // On /notifications (status === "ready", page 1): reloads page 1 + unread count
    await inbox.load();
    assert.equal(inbox.getSnapshot().items[0].id, "102");
    serverUnread = 3;
    publishInboxRefresh("foreground-push");
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(inbox.getSnapshot().unreadCount, 3);
    assert.equal(inbox.getSnapshot().items[0].id, "103");
  } finally {
    unsub();
    inbox.dispose();
  }
});
