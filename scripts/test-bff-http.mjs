// HTTP policy tests with real isolated PostgreSQL and simulated upstream responses.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
const url = process.env.BFF_DATABASE_URL;
if (
  !url ||
  !/^pawflow_bff_qa(?:_|$)/.test(new URL(url).pathname.slice(1)) ||
  !["localhost", "127.0.0.1"].includes(new URL(url).hostname)
)
  throw new Error("Use an isolated local pawflow_bff_qa database");
process.env.NODE_ENV = "production";
process.env.BFF_APP_ORIGIN = "https://app.example";
process.env.PAWFLOW_API_URL = "https://api.example/api";
process.env.BFF_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
const root = process.env.BFF_HTTP_BUILD || "/tmp/pawflow-account-tests/src";
const { handleBff, clientHeaders } = await import(
  path.resolve(root, "lib/server/bff/handler.js")
);
const { sessionStore } = await import(
  path.resolve(root, "lib/server/bff/store.js")
);
let calls = [],
  mode = "ok",
  release,
  entered;
const original = globalThis.fetch;
const user = {
  id: "42",
  role: "CUSTOMER",
  status: "ACTIVE",
  fullName: "HTTP QA",
  email: "qa@example.test",
  phone: null,
  emailVerified: false,
};
const backendId = randomUUID();
globalThis.fetch = async (url, init) => {
  const endpoint = new URL(url).pathname;
  calls.push([endpoint, init.method]);
  assert.equal(init.cache, "no-store");
  assert.equal(init.redirect, "error");
  if (endpoint.endsWith("/auth/login"))
    return Response.json({
      accessToken: "private-access",
      refreshToken: "a".repeat(43),
      tokenType: "Bearer",
      expiresIn: 60,
      refreshTokenExpiresAt: new Date(Date.now() + 120000).toISOString(),
      user,
    });
  if (endpoint.endsWith("/auth/me")) return Response.json({ user });
  if (endpoint.endsWith("/auth/sessions"))
    return Response.json([{ id: backendId, current: true }]);
  if (endpoint.endsWith("/users/me") && mode === "late") {
    entered();
    await new Promise((resolve) => {
      release = resolve;
    });
  }
  if (endpoint.endsWith("/users/me") && mode === "reject")
    return Response.json(
      { message: "backend private detail" },
      { status: 401 },
    );
  if (endpoint.endsWith("/users/me"))
    return Response.json({ ...user, accessToken: "must never reach browser" });
  if (endpoint.endsWith("/notifications/unread-count"))
    return Response.json({ unreadCount: 2, recipientUserId: "42" });
  if (endpoint.endsWith("/notifications/read-all"))
    return Response.json({ markedCount: 2, unreadCount: 0, internal: true });
  if (endpoint.endsWith("/notifications/15/read"))
    return Response.json({
      id: "15",
      type: "BOOKING_CONFIRMED",
      title: "Booking confirmed",
      body: "Confirmed",
      payload: {},
      target: { type: "BOOKING", id: "42" },
      isRead: true,
      readAt: "2026-12-07T10:00:00.000Z",
      createdAt: "2026-12-07T09:00:00.000Z",
      recipientUserId: "42",
    });
  if (endpoint.endsWith("/notifications/15"))
    return Response.json({
      id: "15",
      type: "BOOKING_CONFIRMED",
      title: "Booking confirmed",
      body: "Confirmed",
      payload: {},
      target: { type: "BOOKING", id: "42" },
      isRead: false,
      readAt: null,
      createdAt: "2026-12-07T09:00:00.000Z",
      recipientUserId: "42",
    });
  if (endpoint.endsWith("/notifications"))
    return Response.json({
      items: [
        {
          id: "15",
          type: "BOOKING_CONFIRMED",
          title: "Booking confirmed",
          body: "Confirmed",
          payload: {},
          target: { type: "BOOKING", id: "42" },
          isRead: false,
          readAt: null,
          createdAt: "2026-12-07T09:00:00.000Z",
          recipientUserId: "42",
          eventKey: "secret-event",
        },
      ],
      meta: {
        page: 1,
        limit: 20,
        totalItems: 1,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
      query: { status: "all", maxId: "15" },
    });
  if (endpoint.endsWith("/notification-preferences")) {
    const parsed = init.body ? JSON.parse(String(init.body)) : {};
    const enabled = init.method === "PATCH" ? parsed.pushEnabled === true : false;
    return Response.json({
      pushEnabled: enabled,
      pushEnabledAt: enabled ? "2026-12-07T10:00:00.000Z" : null,
      pushAvailable: false,
      updatedAt: enabled ? "2026-12-07T10:00:00.000Z" : null,
      userId: "42",
    });
  }
  if (endpoint.endsWith("/push-devices") && init.method === "GET") {
    return Response.json([
      {
        id: "901",
        platform: "WEB",
        registrationKind: "FID",
        current: true,
        stale: false,
        registeredAt: "2026-12-08T01:00:00.000Z",
        lastSeenAt: "2026-12-08T01:05:00.000Z",
        registrationHash: "SECRET_HASH",
        registrationCiphertext: "v1:k1:SECRET_CIPHER",
        authSessionId: backendId,
        userId: "42",
      },
    ]);
  }
  if (endpoint.endsWith("/push-devices") && init.method === "POST") {
    const parsed = init.body ? JSON.parse(String(init.body)) : {};
    if (parsed.registrationValue === "cTransferredFidValue12") {
      return Response.json(
        {
          statusCode: 409,
          error: "Conflict",
          message:
            "This installation was registered by another account since; log in again to use it",
          code: "REGISTRATION_TRANSFERRED",
        },
        { status: 409 },
      );
    }
    return Response.json(
      {
        result: "CREATED",
        device: {
          id: "901",
          platform: parsed.platform,
          registrationKind: parsed.registrationKind,
          current: true,
          stale: false,
          registeredAt: "2026-12-08T01:00:00.000Z",
          lastSeenAt: "2026-12-08T01:05:00.000Z",
          registrationHash: "SECRET_HASH",
          userId: "42",
        },
        internalLeak: "SECRET",
      },
      { status: 200 },
    );
  }
  if (endpoint.endsWith("/push-devices/901") && init.method === "DELETE") {
    assert.equal(init.body, undefined);
    return new Response(null, { status: 204 });
  }
  // Cluster 7B: 16 private Reviews & Complaints routes
  if (endpoint.endsWith("/bookings/501/reviews") && init.method === "POST")
    return Response.json(
      {
        id: "701",
        bookingId: "501",
        rating: 5,
        comment: "Rất tốt",
        providerResponse: null,
        respondedBy: null,
        respondedAt: null,
        isVisible: true,
        createdAt: "2026-12-07T08:00:00.000Z",
        updatedAt: "2026-12-07T08:00:00.000Z",
        internalLeak: "SECRET",
      },
      { status: 201 },
    );
  if (endpoint.endsWith("/reviews/mine"))
    return Response.json([
      {
        id: "701",
        bookingId: "501",
        rating: 5,
        comment: "Rất tốt",
        providerResponse: null,
        respondedBy: null,
        respondedAt: null,
        isVisible: true,
        createdAt: "2026-12-07T08:00:00.000Z",
        updatedAt: "2026-12-07T08:00:00.000Z",
        internalLeak: "SECRET",
      },
      {
        id: "702",
        bookingId: "502",
        rating: 4,
        comment: "Sạch sẽ",
        providerResponse: "Cảm ơn bạn rất nhiều",
        respondedBy: "30",
        respondedAt: "2026-12-07T09:15:00.000Z",
        isVisible: true,
        createdAt: "2026-12-07T08:15:00.000Z",
        updatedAt: "2026-12-07T09:15:00.000Z",
        internalLeak: "SECRET",
      },
    ]);
  if (endpoint.endsWith("/bookings/501/complaints") && init.method === "POST")
    return Response.json(
      {
        id: "801",
        bookingId: "501",
        createdBy: "42",
        reason: "Trễ lịch",
        status: "OPEN",
        adminNote: null,
        resolvedBy: null,
        resolvedAt: null,
        createdAt: "2026-12-07T09:00:00.000Z",
        updatedAt: "2026-12-07T09:00:00.000Z",
        internalLeak: "SECRET",
      },
      { status: 201 },
    );
  if (endpoint.endsWith("/complaints/mine/801"))
    return Response.json({
      id: "801",
      bookingId: "501",
      createdBy: "42",
      reason: "Trễ lịch",
      status: "OPEN",
      adminNote: null,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: "2026-12-07T09:00:00.000Z",
      updatedAt: "2026-12-07T09:00:00.000Z",
      internalLeak: "SECRET",
    });
  if (endpoint.endsWith("/complaints/mine/802"))
    return Response.json({
      id: "802",
      bookingId: "502",
      createdBy: "42",
      reason: "Phản ánh cũ",
      status: "RESOLVED",
      adminNote: "Đã giải quyết ổn thỏa",
      resolvedBy: "1",
      resolvedAt: "2026-12-07T10:30:00.000Z",
      createdAt: "2026-12-07T09:00:00.000Z",
      updatedAt: "2026-12-07T10:30:00.000Z",
      internalLeak: "SECRET",
    });
  if (endpoint.endsWith("/complaints/mine"))
    return Response.json([
      {
        id: "801",
        bookingId: "501",
        createdBy: "42",
        reason: "Trễ lịch",
        status: "OPEN",
        adminNote: null,
        resolvedBy: null,
        resolvedAt: null,
        createdAt: "2026-12-07T09:00:00.000Z",
        updatedAt: "2026-12-07T09:00:00.000Z",
        internalLeak: "SECRET",
      },
      {
        id: "802",
        bookingId: "502",
        createdBy: "42",
        reason: "Phản ánh cũ",
        status: "RESOLVED",
        adminNote: "Đã giải quyết ổn thỏa",
        resolvedBy: "1",
        resolvedAt: "2026-12-07T10:30:00.000Z",
        createdAt: "2026-12-07T09:00:00.000Z",
        updatedAt: "2026-12-07T10:30:00.000Z",
        internalLeak: "SECRET",
      },
    ]);
  if (endpoint.endsWith("/providers/me/reviews/701/response") && init.method === "POST")
    return Response.json(
      {
        id: "701",
        bookingId: "501",
        rating: 5,
        comment: "Rất tốt",
        isVisible: true,
        createdAt: "2026-12-07T08:00:00.000Z",
        updatedAt: "2026-12-07T09:00:00.000Z",
        customer: { id: "42", fullName: "Khách A", email: "pii@leak.test" },
        booking: {
          id: "501",
          service: { id: "10", name: "Tắm spa" },
          slot: { id: "20", slotDate: "2026-12-07", startTime: "09:00:00", endTime: "10:00:00" },
        },
        response: {
          text: "Cảm ơn bạn",
          respondedAt: "2026-12-07T09:00:00.000Z",
          respondedBy: { id: "30", fullName: "Owner" },
        },
      },
      { status: 201 },
    );
  if (endpoint.endsWith("/providers/me/reviews"))
    return Response.json({
      items: [
        {
          id: "701",
          bookingId: "501",
          rating: 5,
          comment: "Rất tốt",
          isVisible: true,
          createdAt: "2026-12-07T08:00:00.000Z",
          updatedAt: "2026-12-07T08:00:00.000Z",
          customer: { id: "42", fullName: "Khách A", phone: "0900000000" },
          booking: {
            id: "501",
            service: { id: "10", name: "Tắm spa" },
            slot: { id: "20", slotDate: "2026-12-07", startTime: "09:00:00", endTime: "10:00:00" },
          },
          response: null,
        },
      ],
      meta: { page: 1, limit: 10, totalItems: 1, totalPages: 1, hasNextPage: false, hasPreviousPage: false },
      query: { maxId: "701", rating: null, visibility: "all", responded: "all", sort: "newest" },
    });
  if (endpoint.endsWith("/admin/reviews/701/hide"))
    return Response.json({
      id: "701",
      bookingId: "501",
      rating: 5,
      comment: "Rất tốt",
      providerResponse: null,
      respondedBy: null,
      respondedAt: null,
      isVisible: false,
      createdAt: "2026-12-07T08:00:00.000Z",
      updatedAt: "2026-12-07T09:00:00.000Z",
      booking: { id: "501", customerId: "42", providerId: "7", serviceId: "10", status: "COMPLETED" },
      internalLeak: "SECRET",
    });
  if (endpoint.endsWith("/admin/reviews/701/restore"))
    return Response.json({
      id: "701",
      bookingId: "501",
      rating: 5,
      comment: "Rất tốt",
      providerResponse: null,
      respondedBy: null,
      respondedAt: null,
      isVisible: true,
      createdAt: "2026-12-07T08:00:00.000Z",
      updatedAt: "2026-12-07T09:05:00.000Z",
      booking: { id: "501", customerId: "42", providerId: "7", serviceId: "10", status: "COMPLETED" },
    });
  if (endpoint.endsWith("/admin/reviews/701"))
    return Response.json({
      id: "701",
      bookingId: "501",
      rating: 5,
      comment: "Rất tốt",
      providerResponse: null,
      respondedBy: null,
      respondedAt: null,
      isVisible: true,
      createdAt: "2026-12-07T08:00:00.000Z",
      updatedAt: "2026-12-07T08:00:00.000Z",
      booking: { id: "501", customerId: "42", providerId: "7", serviceId: "10", status: "COMPLETED" },
      internalLeak: "SECRET",
    });
  if (endpoint.endsWith("/admin/reviews"))
    return Response.json([
      {
        id: "701",
        bookingId: "501",
        rating: 5,
        comment: "Rất tốt",
        providerResponse: null,
        respondedBy: null,
        respondedAt: null,
        isVisible: true,
        createdAt: "2026-12-07T08:00:00.000Z",
        updatedAt: "2026-12-07T08:00:00.000Z",
        booking: { id: "501", customerId: "42", providerId: "7", serviceId: "10", status: "COMPLETED" },
        internalLeak: "SECRET",
      },
    ]);
  if (endpoint.endsWith("/admin/complaints/801/review"))
    return Response.json({
      id: "801",
      bookingId: "501",
      createdBy: "42",
      reason: "Trễ lịch",
      status: "IN_REVIEW",
      adminNote: "Đang kiểm tra",
      resolvedBy: null,
      resolvedAt: null,
      createdAt: "2026-12-07T09:00:00.000Z",
      updatedAt: "2026-12-07T09:10:00.000Z",
    });
  if (endpoint.endsWith("/admin/complaints/801/resolve"))
    return Response.json({
      id: "801",
      bookingId: "501",
      createdBy: "42",
      reason: "Trễ lịch",
      status: "RESOLVED",
      adminNote: "Đã xử lý",
      resolvedBy: "1",
      resolvedAt: "2026-12-07T10:00:00.000Z",
      createdAt: "2026-12-07T09:00:00.000Z",
      updatedAt: "2026-12-07T10:00:00.000Z",
    });
  if (endpoint.endsWith("/admin/complaints/801/reject"))
    return Response.json({
      id: "801",
      bookingId: "501",
      createdBy: "42",
      reason: "Trễ lịch",
      status: "REJECTED",
      adminNote: null,
      resolvedBy: "1",
      resolvedAt: "2026-12-07T10:00:00.000Z",
      createdAt: "2026-12-07T09:00:00.000Z",
      updatedAt: "2026-12-07T10:00:00.000Z",
    });
  if (endpoint.endsWith("/admin/complaints/801"))
    return Response.json({
      id: "801",
      bookingId: "501",
      createdBy: "42",
      reason: "Trễ lịch",
      status: "OPEN",
      adminNote: null,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: "2026-12-07T09:00:00.000Z",
      updatedAt: "2026-12-07T09:00:00.000Z",
      internalLeak: "SECRET",
    });
  if (endpoint.endsWith("/admin/complaints"))
    return Response.json([
      {
        id: "801",
        bookingId: "501",
        createdBy: "42",
        reason: "Trễ lịch",
        status: "OPEN",
        adminNote: null,
        resolvedBy: null,
        resolvedAt: null,
        createdAt: "2026-12-07T09:00:00.000Z",
        updatedAt: "2026-12-07T09:00:00.000Z",
        internalLeak: "SECRET",
      },
    ]);
  // Cluster 11A: 9 Proposal Business APIs (Payments, Provider Onboarding, Provider Staff)
  if (endpoint.endsWith("/payments/provider") && init.method === "GET") {
    return Response.json([
      {
        id: "9007199254740999",
        bookingId: "9007199254740993",
        amount: "250000.00",
        method: "QR",
        paymentStatus: "PAID",
        paidAt: "2026-12-09T08:30:00.000Z",
        createdAt: "2026-12-09T08:30:00.000Z",
        updatedAt: "2026-12-09T08:30:00.000Z",
        internalSecret: "SECRET_PAY",
      },
    ]);
  }
  if (endpoint.endsWith("/payments/provider/booking/9007199254740993") && init.method === "GET") {
    return Response.json({
      id: "9007199254740999",
      bookingId: "9007199254740993",
      amount: "250000.00",
      method: "QR",
      paymentStatus: "PAID",
      paidAt: "2026-12-09T08:30:00.000Z",
      createdAt: "2026-12-09T08:30:00.000Z",
      updatedAt: "2026-12-09T08:30:00.000Z",
      internalSecret: "SECRET_PAY",
    });
  }
  if (endpoint.endsWith("/payments/provider/booking/999999") && init.method === "GET") {
    return Response.json(
      { statusCode: 404, message: "Payment record was not found for this booking" },
      { status: 404 },
    );
  }
  if (endpoint.endsWith("/payments/provider/booking/9007199254740993") && init.method === "PUT") {
    const parsed = init.body ? JSON.parse(String(init.body)) : {};
    return Response.json({
      id: "9007199254740999",
      bookingId: "9007199254740993",
      amount: "250000.00",
      method: parsed.method ?? null,
      paymentStatus: parsed.paymentStatus,
      paidAt: parsed.paymentStatus === "PAID" ? "2026-12-09T08:30:00.000Z" : null,
      createdAt: "2026-12-09T08:30:00.000Z",
      updatedAt: "2026-12-09T08:35:00.000Z",
      internalSecret: "SECRET_PAY",
    });
  }
  if (endpoint.endsWith("/payments/provider/booking/777777") && init.method === "PUT") {
    return Response.json(
      { statusCode: 409, message: "Payment status can only be managed for completed bookings" },
      { status: 409 },
    );
  }
  if (endpoint.endsWith("/payments/provider/booking/777778") && init.method === "PUT") {
    return Response.json(
      { statusCode: 409, message: "A payment record already exists for this booking" },
      { status: 409 },
    );
  }
  if (endpoint.endsWith("/providers") && init.method === "POST") {
    const parsed = init.body ? JSON.parse(String(init.body)) : {};
    if (parsed.businessName === "Duplicate Clinic") {
      return Response.json(
        { statusCode: 409, message: "Provider profile already exists for this account" },
        { status: 409 },
      );
    }
    return Response.json(
      {
        id: "9007199254740995",
        ownerId: "9007199254740997",
        businessName: parsed.businessName,
        address: parsed.address,
        phone: parsed.phone ?? null,
        description: parsed.description ?? null,
        approvalStatus: "PENDING",
        ratingAvg: "0",
        ratingCount: 0,
        createdAt: "2026-12-09T09:00:00.000Z",
        updatedAt: "2026-12-09T09:00:00.000Z",
        internalSecret: "SECRET_PROV",
      },
      { status: 201 },
    );
  }
  if (endpoint.endsWith("/providers/staff") && init.method === "GET") {
    return Response.json([
      {
        id: "9007199254740993",
        providerId: "9007199254740995",
        userId: "9007199254740999",
        position: "Chuyên viên Spa",
        status: "ACTIVE",
        createdAt: "2026-12-09T09:00:00.000Z",
        updatedAt: "2026-12-09T09:00:00.000Z",
        internalSecret: "SECRET_STAFF",
      },
    ]);
  }
  if (endpoint.endsWith("/providers/staff") && init.method === "POST") {
    const parsed = init.body ? JSON.parse(String(init.body)) : {};
    if (parsed.userId === "888881") {
      return Response.json(
        { statusCode: 409, message: "Only customer accounts can be assigned as provider staff" },
        { status: 409 },
      );
    }
    if (parsed.userId === "888882") {
      return Response.json(
        { statusCode: 400, message: "Provider owner cannot be added as provider staff" },
        { status: 400 },
      );
    }
    return Response.json(
      {
        id: "9007199254740993",
        providerId: "9007199254740995",
        userId: parsed.userId,
        position: parsed.position ?? null,
        status: "ACTIVE",
        createdAt: "2026-12-09T09:00:00.000Z",
        updatedAt: "2026-12-09T09:00:00.000Z",
        internalSecret: "SECRET_STAFF",
      },
      { status: 201 },
    );
  }
  if (endpoint.endsWith("/providers/staff/9007199254740993") && init.method === "GET") {
    return Response.json({
      id: "9007199254740993",
      providerId: "9007199254740995",
      userId: "9007199254740999",
      position: "Chuyên viên Spa",
      status: "ACTIVE",
      createdAt: "2026-12-09T09:00:00.000Z",
      updatedAt: "2026-12-09T09:00:00.000Z",
      internalSecret: "SECRET_STAFF",
    });
  }
  if (endpoint.endsWith("/providers/staff/999998") && init.method === "GET") {
    return Response.json(
      { statusCode: 404, message: "Provider staff record not found" },
      { status: 404 },
    );
  }
  if (endpoint.endsWith("/providers/staff/9007199254740993") && init.method === "PATCH") {
    const parsed = init.body ? JSON.parse(String(init.body)) : {};
    return Response.json({
      id: "9007199254740993",
      providerId: "9007199254740995",
      userId: "9007199254740999",
      position: parsed.position !== undefined ? parsed.position : "Chuyên viên Spa",
      status: parsed.status ?? "ACTIVE",
      createdAt: "2026-12-09T09:00:00.000Z",
      updatedAt: "2026-12-09T09:10:00.000Z",
      internalSecret: "SECRET_STAFF",
    });
  }
  if (endpoint.endsWith("/providers/staff/9007199254740993") && init.method === "DELETE") {
    assert.equal(init.body, undefined);
    return new Response(null, { status: 204 });
  }
  if (endpoint.endsWith("/auth/logout"))
    return new Response(null, { status: 204 });
  throw new Error("Unexpected upstream operation");
};
let cookie = "",
  generation = "";
function request(path, method = "POST", body = {}, headers = {}) {
  return handleBff(
    new Request("https://app.example/api/bff/" + path, {
      method,
      headers: {
        origin: "https://app.example",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        cookie,
        "x-bff-generation": generation,
        ...headers,
      },
      ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
    }),
    path,
  );
}
async function login() {
  const init = await request("session");
  cookie = init.headers.get("set-cookie").split(";")[0];
  assert.match(init.headers.get("set-cookie"), /HttpOnly/);
  assert.match(init.headers.get("set-cookie"), /Secure/);
  assert.match(init.headers.get("set-cookie"), /SameSite=Lax/);
  assert(cookie.startsWith("__Host-"));
  generation = (await init.json()).generation;
  const auth = await request("auth/login", "POST", {
    email: "qa@example.test",
    password: "not-a-real-password",
    turnstileToken: "single-use",
  });
  assert.equal(auth.status, 200);
  const value = await auth.text();
  assert(!value.includes("accessToken"));
  assert(!value.includes("refreshToken"));
  assert(!value.includes("private-access"));
  const previousCookie = cookie, previousGeneration = generation;
  cookie = auth.headers.get("set-cookie").split(";")[0];
  generation = JSON.parse(value).generation;
  assert.notEqual(cookie, previousCookie);
  assert.notEqual(generation, previousGeneration);
  assert.equal((await request("users/me", "GET", {}, { cookie: previousCookie, "x-bff-generation": previousGeneration })).status, 401);
  return { value, previousCookie, previousGeneration };
}
try {
  const forged = new Request("https://app.example", {
    headers: {
      "x-forwarded-for": "203.0.113.8",
      "x-pawflow-client-ip": "203.0.113.9",
    },
  });
  assert.equal(clientHeaders(forged)["X-Forwarded-For"], undefined);
  process.env.BFF_TRUST_PROXY_HEADERS = "true";
  assert.equal(clientHeaders(forged)["X-Forwarded-For"], "203.0.113.9");
  assert.throws(() =>
    clientHeaders(
      new Request("https://app.example", {
        headers: { "x-pawflow-client-ip": "203.0.113.9, 203.0.113.8" },
      }),
    ),
  );
  delete process.env.BFF_TRUST_PROXY_HEADERS;
  console.log(
    "PASS client-IP forwarding is opt-in and accepts one ingress-normalized IP",
  );
  const csrfCheck = await request("session", "POST", {}, { origin: "https://evil.example", "x-correlation-id": "corr-csrf-http-01" });
  assert.equal(csrfCheck.status, 403);
  assert.equal(csrfCheck.headers.get("x-correlation-id"), "corr-csrf-http-01");
  assert.equal(csrfCheck.headers.get("x-request-id"), "corr-csrf-http-01");
  assert.ok(csrfCheck.headers.get("content-security-policy")?.includes("default-src 'none'"));
  assert.equal(csrfCheck.headers.get("x-content-type-options"), "nosniff");
  assert.equal(csrfCheck.headers.get("x-frame-options"), "DENY");
  assert.equal(csrfCheck.headers.get("referrer-policy"), "no-referrer");
  const csrfJson = await csrfCheck.json();
  assert.equal(csrfJson.code, "CSRF_REJECTED");
  assert.equal(csrfJson.correlationId, "corr-csrf-http-01");
  assert.equal(typeof csrfJson.message, "string");
  assert.equal(
    (await request("session", "POST", {}, { "sec-fetch-site": "cross-site" }))
      .status,
    403,
  );
  assert.equal(
    (await request("session", "POST", { large: "x".repeat(17000) })).status,
    413,
  );
  assert.equal(calls.length, 0);
  console.log("PASS origin, Fetch Metadata and body bounds before upstream");
  await login();
  console.log(
    "PASS opaque secure cookie and login identity projection without tokens",
  );
  let result = await request("users/me", "GET");
  assert.equal(result.status, 200);
  assert.match(result.headers.get("cache-control"), /no-store/);
  assert(!(await result.text()).includes("accessToken"));
  const count = calls.length;
  assert.equal((await request("arbitrary-host", "GET")).status, 404);
  assert.equal(
    (await request("users/me", "PATCH", { role: "ADMIN" })).status,
    400,
  );
  assert.equal(
    (await request("users/me", "GET", {}, { "x-bff-generation": randomUUID() }))
      .status,
    401,
  );
  assert.equal(calls.length, count);
  console.log(
    "PASS response projection, operation/field allowlist and generation fence",
  );
  // Notifications & Push Preferences (Cluster 7A) BFF policy checks
  const notifList = await handleBff(
    new Request("https://app.example/api/bff/notifications?page=1&limit=20&status=all", {
      method: "GET",
      headers: { cookie, "x-bff-generation": generation },
    }),
    "notifications",
  );
  assert.equal(notifList.status, 200);
  assert.match(notifList.headers.get("cache-control"), /no-store/);
  assert.equal(notifList.headers.get("vary"), "Cookie");
  const notifListText = await notifList.text();
  assert(!notifListText.includes("recipientUserId"));
  assert(!notifListText.includes("eventKey"));

  assert.equal(
    (
      await handleBff(
        new Request("https://app.example/api/bff/notifications?page=0", {
          method: "GET",
          headers: { cookie, "x-bff-generation": generation },
        }),
        "notifications",
      )
    ).status,
    400,
  );
  const unreadRes = await request("notifications/unread-count", "GET");
  assert.equal(unreadRes.status, 200);
  assert.deepEqual(await unreadRes.json(), { unreadCount: 2 });

  const detailRes = await request("notifications/15", "GET");
  assert.equal(detailRes.status, 200);
  assert(!(await detailRes.text()).includes("recipientUserId"));

  const markReadRes = await handleBff(
    new Request("https://app.example/api/bff/notifications/15/read", {
      method: "PATCH",
      headers: {
        origin: "https://app.example",
        "sec-fetch-site": "same-origin",
        cookie,
        "x-bff-generation": generation,
      },
    }),
    "notifications/15/read",
  );
  assert.equal(markReadRes.status, 200);
  assert.equal((await markReadRes.json()).isRead, true);

  assert.equal(
    (
      await request(
        "notifications/15/read",
        "PATCH",
        {},
        { origin: "https://evil.example" },
      )
    ).status,
    403,
  );

  const readAllRes = await request("notifications/read-all", "PATCH", {
    upToId: "15",
  });
  assert.equal(readAllRes.status, 200);
  assert.deepEqual(await readAllRes.json(), { markedCount: 2, unreadCount: 0 });
  assert.equal(
    (await request("notifications/read-all", "PATCH", { upToId: "0" })).status,
    400,
  );

  const prefGet = await request("notification-preferences", "GET");
  assert.equal(prefGet.status, 200);
  assert.deepEqual(await prefGet.json(), {
    pushEnabled: false,
    pushEnabledAt: null,
    pushAvailable: false,
    updatedAt: null,
  });
  const prefPatch = await request("notification-preferences", "PATCH", {
    pushEnabled: true,
  });
  assert.equal(prefPatch.status, 200);
  const prefPatchJson = await prefPatch.json();
  assert.equal(prefPatchJson.pushEnabled, true);
  assert.equal(prefPatchJson.userId, undefined);
  assert.equal(
    (
      await request("notification-preferences", "PATCH", {
        pushEnabled: "true",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request("notification-preferences", "PATCH", {
        pushEnabled: true,
        userId: "99",
      })
    ).status,
    400,
  );
  console.log(
    "PASS 7 notification & preference BFF routes enforce validation, CSRF and projection",
  );
  // Cluster 8A: 3 Push Devices BFF routes (GET/POST/DELETE) + auth, CSRF, 405, strict DTO, projection, 409 REGISTRATION_TRANSFERRED
  const c8aList = await request("push-devices", "GET");
  assert.equal(c8aList.status, 200);
  assert.match(c8aList.headers.get("cache-control"), /no-store/);
  assert.equal(c8aList.headers.get("vary"), "Cookie");
  const c8aListText = await c8aList.text();
  assert(!c8aListText.includes("SECRET_HASH"));
  assert(!c8aListText.includes("SECRET_CIPHER"));
  assert(!c8aListText.includes("authSessionId"));
  assert.deepEqual(JSON.parse(c8aListText), [
    {
      id: "901",
      platform: "WEB",
      registrationKind: "FID",
      current: true,
      stale: false,
      registeredAt: "2026-12-08T01:00:00.000Z",
      lastSeenAt: "2026-12-08T01:05:00.000Z",
    },
  ]);

  const c8aRegister = await request("push-devices", "POST", {
    registrationKind: "FID",
    registrationValue: "cVxq3f8mT0uYhL2s9pQ1zA",
    platform: "WEB",
  });
  assert.equal(c8aRegister.status, 200);
  assert.match(c8aRegister.headers.get("cache-control"), /no-store/);
  assert.equal(c8aRegister.headers.get("vary"), "Cookie");
  const c8aRegisterText = await c8aRegister.text();
  assert(!c8aRegisterText.includes("SECRET"));
  assert.equal(JSON.parse(c8aRegisterText).result, "CREATED");
  assert.equal(JSON.parse(c8aRegisterText).device.id, "901");

  // Strict DTO validation: reject extra fields & bad regex BEFORE upstream
  for (const badPayload of [
    { registrationKind: "FID", registrationValue: "cVxq3f8mT0uYhL2s9pQ1zA", platform: "WEB", token: "bad" },
    { registrationKind: "FID", registrationValue: "cVxq3f8mT0uYhL2s9pQ1zA", platform: "WEB", userAgent: "Mozilla" },
    { registrationKind: "FID", registrationValue: "short", platform: "WEB" },
    { registrationKind: "FCM_TOKEN", registrationValue: "short_token", platform: "WEB" },
    { registrationKind: "FID", registrationValue: "cVxq3f8mT0uYhL2s9pQ1zA", platform: "DESKTOP" },
  ]) {
    assert.equal((await request("push-devices", "POST", badPayload)).status, 400);
  }
  assert.equal(
    (
      await request(
        "push-devices",
        "POST",
        {
          registrationKind: "FID",
          registrationValue: "cVxq3f8mT0uYhL2s9pQ1zA",
          platform: "WEB",
        },
        { origin: "https://evil.example" },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handleBff(
        new Request("https://app.example/api/bff/push-devices", {
          method: "GET",
          headers: { cookie: "" },
        }),
        "push-devices",
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await handleBff(
        new Request("https://app.example/api/bff/push-devices", {
          method: "DELETE",
          headers: {
            origin: "https://app.example",
            "sec-fetch-site": "same-origin",
            cookie,
            "x-bff-generation": generation,
          },
        }),
        "push-devices",
      )
    ).status,
    405,
  );
  assert.equal(
    (
      await handleBff(
        new Request("https://app.example/api/bff/push-devices/901", {
          method: "GET",
          headers: { cookie, "x-bff-generation": generation },
        }),
        "push-devices/901",
      )
    ).status,
    405,
  );

  // Preserve 409 REGISTRATION_TRANSFERRED without revoking BFF session
  const c8aConflict = await request("push-devices", "POST", {
    registrationKind: "FID",
    registrationValue: "cTransferredFidValue12",
    platform: "WEB",
  });
  assert.equal(c8aConflict.status, 409);
  assert.equal((await c8aConflict.json()).code, "REGISTRATION_TRANSFERRED");

  // Bodyless DELETE -> 204 No Content with no-store + Vary: Cookie
  const c8aDelete = await handleBff(
    new Request("https://app.example/api/bff/push-devices/901", {
      method: "DELETE",
      headers: {
        origin: "https://app.example",
        "sec-fetch-site": "same-origin",
        cookie,
        "x-bff-generation": generation,
        "x-correlation-id": "corr-c8a-delete-01",
      },
    }),
    "push-devices/901",
  );
  assert.equal(c8aDelete.status, 204);
  assert.match(c8aDelete.headers.get("cache-control"), /no-store/);
  assert.equal(c8aDelete.headers.get("vary"), "Cookie");
  assert.equal(c8aDelete.headers.get("x-correlation-id"), "corr-c8a-delete-01");
  assert.equal(c8aDelete.headers.get("x-request-id"), "corr-c8a-delete-01");
  assert.ok(c8aDelete.headers.get("content-security-policy")?.includes("default-src 'none'"));
  assert.equal(c8aDelete.headers.get("x-content-type-options"), "nosniff");
  assert.equal(c8aDelete.headers.get("x-frame-options"), "DENY");
  assert.equal(c8aDelete.headers.get("referrer-policy"), "no-referrer");
  assert.equal(
    (
      await handleBff(
        new Request("https://app.example/api/bff/push-devices/0", {
          method: "DELETE",
          headers: {
            origin: "https://app.example",
            "sec-fetch-site": "same-origin",
            cookie,
            "x-bff-generation": generation,
          },
        }),
        "push-devices/0",
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await handleBff(
        new Request("https://app.example/api/bff/push-devices/901", {
          method: "DELETE",
          headers: {
            origin: "https://evil.example",
            "sec-fetch-site": "same-origin",
            cookie,
            "x-bff-generation": generation,
          },
        }),
        "push-devices/901",
      )
    ).status,
    403,
  );
  console.log(
    "PASS 3 Cluster 8A push-devices BFF routes enforce auth, CSRF, 405, strict DTO, projection, bodyless DELETE 204 and 409 REGISTRATION_TRANSFERRED",
  );
  // Cluster 7B: 16 private Reviews & Complaints BFF policy checks + Role Data Minimization
  const c7bPostReview = await request("bookings/501/reviews", "POST", { rating: 5, comment: "Rất tốt" });
  assert.equal(c7bPostReview.status, 201);
  assert.match(c7bPostReview.headers.get("cache-control"), /no-store/);
  assert.equal(c7bPostReview.headers.get("vary"), "Cookie");
  const c7bPostReviewText = await c7bPostReview.text();
  assert(!c7bPostReviewText.includes("SECRET"));
  const c7bPostReviewJson = JSON.parse(c7bPostReviewText);
  assert.equal("respondedBy" in c7bPostReviewJson, false);
  assert.equal((await request("bookings/501/reviews", "POST", { rating: 6 })).status, 400);
  assert.equal((await request("bookings/501/reviews", "POST", { rating: 5 }, { origin: "https://evil.example" })).status, 403);

  const c7bMyReviews = await request("reviews/mine", "GET");
  assert.equal(c7bMyReviews.status, 200);
  const c7bMyReviewsText = await c7bMyReviews.text();
  assert(!c7bMyReviewsText.includes("SECRET"));
  const c7bMyReviewsJson = JSON.parse(c7bMyReviewsText);
  assert.equal(c7bMyReviewsJson.length, 2);
  for (const revItem of c7bMyReviewsJson) {
    assert.equal("respondedBy" in revItem, false);
  }
  assert.equal(c7bMyReviewsJson[1].providerResponse, "Cảm ơn bạn rất nhiều");
  assert.equal(c7bMyReviewsJson[1].respondedAt, "2026-12-07T09:15:00.000Z");

  const c7bPostComplaint = await request("bookings/501/complaints", "POST", { reason: "Trễ lịch" });
  assert.equal(c7bPostComplaint.status, 201);
  const c7bPostComplaintText = await c7bPostComplaint.text();
  assert(!c7bPostComplaintText.includes("SECRET"));
  const c7bPostComplaintJson = JSON.parse(c7bPostComplaintText);
  assert.equal("createdBy" in c7bPostComplaintJson, false);
  assert.equal("resolvedBy" in c7bPostComplaintJson, false);
  assert.equal((await request("bookings/501/complaints", "POST", { reason: "   " })).status, 400);

  const c7bMyComplaints = await request("complaints/mine", "GET");
  assert.equal(c7bMyComplaints.status, 200);
  const c7bMyComplaintsText = await c7bMyComplaints.text();
  assert(!c7bMyComplaintsText.includes("SECRET"));
  const c7bMyComplaintsJson = JSON.parse(c7bMyComplaintsText);
  assert.equal(c7bMyComplaintsJson.length, 2);
  for (const compItem of c7bMyComplaintsJson) {
    assert.equal("createdBy" in compItem, false);
    assert.equal("resolvedBy" in compItem, false);
  }
  assert.equal(c7bMyComplaintsJson[1].status, "RESOLVED");
  assert.equal(c7bMyComplaintsJson[1].adminNote, "Đã giải quyết ổn thỏa");
  assert.equal(c7bMyComplaintsJson[1].resolvedAt, "2026-12-07T10:30:00.000Z");

  const c7bMyComplaintDetail = await request("complaints/mine/801", "GET");
  assert.equal(c7bMyComplaintDetail.status, 200);
  const c7bMyComplaintDetailJson = JSON.parse(await c7bMyComplaintDetail.text());
  assert.equal("createdBy" in c7bMyComplaintDetailJson, false);
  assert.equal("resolvedBy" in c7bMyComplaintDetailJson, false);

  const c7bMyComplaintResolvedDetail = await request("complaints/mine/802", "GET");
  assert.equal(c7bMyComplaintResolvedDetail.status, 200);
  const c7bMyComplaintResolvedJson = JSON.parse(await c7bMyComplaintResolvedDetail.text());
  assert.equal("createdBy" in c7bMyComplaintResolvedJson, false);
  assert.equal("resolvedBy" in c7bMyComplaintResolvedJson, false);
  assert.equal(c7bMyComplaintResolvedJson.status, "RESOLVED");
  assert.equal(c7bMyComplaintResolvedJson.adminNote, "Đã giải quyết ổn thỏa");

  const c7bProvReviews = await handleBff(
    new Request("https://app.example/api/bff/providers/me/reviews?page=1&limit=10&visibility=all&responded=all&sort=newest", {
      method: "GET",
      headers: { cookie, "x-bff-generation": generation },
    }),
    "providers/me/reviews",
  );
  assert.equal(c7bProvReviews.status, 200);
  assert(!(await c7bProvReviews.text()).includes("0900000000"));
  assert.equal(
    (
      await handleBff(
        new Request("https://app.example/api/bff/providers/me/reviews?rating=9", {
          method: "GET",
          headers: { cookie, "x-bff-generation": generation },
        }),
        "providers/me/reviews",
      )
    ).status,
    400,
  );

  const c7bProvRespond = await request("providers/me/reviews/701/response", "POST", { text: "Cảm ơn bạn" });
  assert.equal(c7bProvRespond.status, 201);
  assert(!(await c7bProvRespond.text()).includes("pii@leak.test"));
  assert.equal((await request("providers/me/reviews/701/response", "POST", { text: "🐾".repeat(1001) })).status, 400);

  const c7bAdminReviews = await request("admin/reviews", "GET");
  assert.equal(c7bAdminReviews.status, 200);
  assert(!(await c7bAdminReviews.text()).includes("SECRET"));

  const c7bAdminReviewDetail = await request("admin/reviews/701", "GET");
  assert.equal(c7bAdminReviewDetail.status, 200);
  assert(!(await c7bAdminReviewDetail.text()).includes("SECRET"));

  const c7bAdminHide = await handleBff(
    new Request("https://app.example/api/bff/admin/reviews/701/hide", {
      method: "PATCH",
      headers: { origin: "https://app.example", "sec-fetch-site": "same-origin", cookie, "x-bff-generation": generation },
    }),
    "admin/reviews/701/hide",
  );
  assert.equal(c7bAdminHide.status, 200);
  assert.equal((await c7bAdminHide.json()).isVisible, false);
  assert.equal((await request("admin/reviews/701/hide", "PATCH", { extra: 1 })).status, 400);

  const c7bAdminRestore = await request("admin/reviews/701/restore", "PATCH", {});
  assert.equal(c7bAdminRestore.status, 200);
  assert.equal((await c7bAdminRestore.json()).isVisible, true);

  const c7bAdminComplaints = await handleBff(
    new Request("https://app.example/api/bff/admin/complaints?status=OPEN", {
      method: "GET",
      headers: { cookie, "x-bff-generation": generation },
    }),
    "admin/complaints",
  );
  assert.equal(c7bAdminComplaints.status, 200);
  const c7bAdminComplaintsText = await c7bAdminComplaints.text();
  assert(!c7bAdminComplaintsText.includes("SECRET"));
  const c7bAdminComplaintsJson = JSON.parse(c7bAdminComplaintsText);
  assert.equal("createdBy" in c7bAdminComplaintsJson[0], true);
  assert.equal("resolvedBy" in c7bAdminComplaintsJson[0], true);
  assert.equal(
    (
      await handleBff(
        new Request("https://app.example/api/bff/admin/complaints?status=INVALID", {
          method: "GET",
          headers: { cookie, "x-bff-generation": generation },
        }),
        "admin/complaints",
      )
    ).status,
    400,
  );

  const c7bAdminComplaintDetail = await request("admin/complaints/801", "GET");
  assert.equal(c7bAdminComplaintDetail.status, 200);
  const c7bAdminComplaintDetailText = await c7bAdminComplaintDetail.text();
  assert(!c7bAdminComplaintDetailText.includes("SECRET"));
  const c7bAdminComplaintDetailJson = JSON.parse(c7bAdminComplaintDetailText);
  assert.equal("createdBy" in c7bAdminComplaintDetailJson, true);
  assert.equal("resolvedBy" in c7bAdminComplaintDetailJson, true);

  const c7bAdminReviewComp = await request("admin/complaints/801/review", "PATCH", { adminNote: "Đang kiểm tra" });
  assert.equal(c7bAdminReviewComp.status, 200);
  const c7bAdminReviewCompJson = await c7bAdminReviewComp.json();
  assert.equal("createdBy" in c7bAdminReviewCompJson, true);
  assert.equal("resolvedBy" in c7bAdminReviewCompJson, true);

  const c7bAdminResolveComp = await request("admin/complaints/801/resolve", "PATCH", { adminNote: "Đã xử lý" });
  assert.equal(c7bAdminResolveComp.status, 200);
  const c7bAdminResolveCompJson = await c7bAdminResolveComp.json();
  assert.equal("createdBy" in c7bAdminResolveCompJson, true);
  assert.equal("resolvedBy" in c7bAdminResolveCompJson, true);
  assert.equal(c7bAdminResolveCompJson.resolvedBy, "1");

  const c7bAdminRejectComp = await handleBff(
    new Request("https://app.example/api/bff/admin/complaints/801/reject", {
      method: "PATCH",
      headers: { origin: "https://app.example", "sec-fetch-site": "same-origin", cookie, "x-bff-generation": generation },
    }),
    "admin/complaints/801/reject",
  );
  assert.equal(c7bAdminRejectComp.status, 200);
  const c7bAdminRejectCompJson = await c7bAdminRejectComp.json();
  assert.equal("createdBy" in c7bAdminRejectCompJson, true);
  assert.equal("resolvedBy" in c7bAdminRejectCompJson, true);
  assert.equal(c7bAdminRejectCompJson.resolvedBy, "1");
  assert.equal((await request("admin/complaints/801/resolve", "PATCH", { adminNote: "bad\u0000" })).status, 400);
  console.log(
    "PASS 16 Cluster 7B reviews & complaints BFF routes enforce validation, CSRF, no-store and projection",
  );
  // Cluster 11A: 9 Proposal Business APIs (Payments PUT/GET, Provider Onboarding POST, Provider Staff CRUD)
  const c11aPayments = await request("payments/provider", "GET");
  assert.equal(c11aPayments.status, 200);
  assert.match(c11aPayments.headers.get("cache-control"), /no-store/);
  assert.equal(c11aPayments.headers.get("vary"), "Cookie");
  const c11aPaymentsText = await c11aPayments.text();
  assert(!c11aPaymentsText.includes("SECRET_PAY"));
  const c11aPaymentsJson = JSON.parse(c11aPaymentsText);
  assert.equal(c11aPaymentsJson[0].id, "9007199254740999");
  assert.equal(c11aPaymentsJson[0].bookingId, "9007199254740993");

  const c11aPaymentOne = await request("payments/provider/booking/9007199254740993", "GET");
  assert.equal(c11aPaymentOne.status, 200);
  assert.equal((await c11aPaymentOne.json()).amount, "250000.00");
  const callsBeforeBadPayId = calls.length;
  assert.equal((await request("payments/provider/booking/0", "GET")).status, 404);
  assert.equal(calls.length, callsBeforeBadPayId);

  const c11aPayment404 = await request("payments/provider/booking/999999", "GET");
  assert.equal(c11aPayment404.status, 404);
  assert.equal((await c11aPayment404.json()).code, "PAYMENT_NOT_FOUND");

  const c11aPaymentPut = await request("payments/provider/booking/9007199254740993", "PUT", {
    paymentStatus: "PAID",
    method: "QR",
  });
  assert.equal(c11aPaymentPut.status, 200);
  assert.match(c11aPaymentPut.headers.get("cache-control"), /no-store/);
  assert.equal(c11aPaymentPut.headers.get("vary"), "Cookie");
  const c11aPaymentPutText = await c11aPaymentPut.text();
  assert(!c11aPaymentPutText.includes("SECRET_PAY"));
  assert.equal(JSON.parse(c11aPaymentPutText).paymentStatus, "PAID");

  assert.equal(
    (
      await request(
        "payments/provider/booking/9007199254740993",
        "PUT",
        { paymentStatus: "PAID", method: "QR" },
        { origin: "https://evil.example" },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await request("payments/provider/booking/9007199254740993", "PUT", {
        paymentStatus: "INVALID",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request("payments/provider/booking/9007199254740993", "PUT", {
        paymentStatus: "PAID",
        amount: "1.00",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await (
        await request("payments/provider/booking/777777", "PUT", {
          paymentStatus: "PAID",
          method: "CASH",
        })
      ).json()
    ).code,
    "PAYMENT_BOOKING_NOT_COMPLETED",
  );
  assert.equal(
    (
      await (
        await request("payments/provider/booking/777778", "PUT", {
          paymentStatus: "PAID",
          method: "CASH",
        })
      ).json()
    ).code,
    "PAYMENT_DUPLICATE",
  );

  const c11aCreateProvider = await request("providers", "POST", {
    businessName: "PawCare Onboarding Q7",
    address: "123 Nguyễn Văn Linh, Quận 7",
    phone: "   ",
    description: "",
  });
  assert.equal(c11aCreateProvider.status, 201);
  assert.match(c11aCreateProvider.headers.get("cache-control"), /no-store/);
  const c11aCreateProvText = await c11aCreateProvider.text();
  assert(!c11aCreateProvText.includes("SECRET_PROV"));
  const c11aCreateProvJson = JSON.parse(c11aCreateProvText);
  assert.equal(c11aCreateProvJson.id, "9007199254740995");
  assert.equal(c11aCreateProvJson.ownerId, "9007199254740997");
  assert.equal(c11aCreateProvJson.approvalStatus, "PENDING");
  assert.equal(
    (
      await request("providers", "POST", {
        businessName: "PawCare",
        address: "12345",
        approvalStatus: "APPROVED",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request(
        "providers",
        "POST",
        { businessName: "PawCare", address: "12345" },
        { origin: "https://evil.example" },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await (
        await request("providers", "POST", {
          businessName: "Duplicate Clinic",
          address: "123 Nguyễn Huệ, Q1",
        })
      ).json()
    ).code,
    "PROVIDER_ALREADY_EXISTS",
  );

  const c11aStaffList = await request("providers/staff", "GET");
  assert.equal(c11aStaffList.status, 200);
  const c11aStaffListText = await c11aStaffList.text();
  assert(!c11aStaffListText.includes("SECRET_STAFF"));
  const c11aStaffListJson = JSON.parse(c11aStaffListText);
  assert.deepEqual(Object.keys(c11aStaffListJson[0]).sort(), [
    "createdAt",
    "id",
    "position",
    "providerId",
    "status",
    "updatedAt",
    "userId",
  ]);
  assert.equal(c11aStaffListJson[0].userId, "9007199254740999");

  const c11aStaffCreate = await request("providers/staff", "POST", {
    userId: "9007199254740999",
    position: "Chuyên viên Spa",
  });
  assert.equal(c11aStaffCreate.status, 201);
  assert.equal((await c11aStaffCreate.json()).userId, "9007199254740999");
  assert.equal((await request("providers/staff", "POST", { userId: "0" })).status, 400);
  assert.equal(
    (await request("providers/staff", "POST", { userId: "9007199254740999", role: "ADMIN" })).status,
    400,
  );
  assert.equal(
    (
      await request(
        "providers/staff",
        "POST",
        { userId: "9007199254740999" },
        { origin: "https://evil.example" },
      )
    ).status,
    403,
  );
  assert.equal(
    (await (await request("providers/staff", "POST", { userId: "888881" })).json()).code,
    "STAFF_USER_NOT_CUSTOMER",
  );
  assert.equal(
    (await (await request("providers/staff", "POST", { userId: "888882" })).json()).code,
    "STAFF_OWNER_SELF_FORBIDDEN",
  );

  const c11aStaffDetail = await request("providers/staff/9007199254740993", "GET");
  assert.equal(c11aStaffDetail.status, 200);
  assert.equal((await c11aStaffDetail.json()).id, "9007199254740993");
  assert.equal(
    (await (await request("providers/staff/999998", "GET")).json()).code,
    "STAFF_NOT_FOUND",
  );

  const c11aStaffPatch = await request("providers/staff/9007199254740993", "PATCH", {
    position: "Trưởng nhóm Spa",
    status: "ACTIVE",
  });
  assert.equal(c11aStaffPatch.status, 200);
  const c11aStaffPatchJson = await c11aStaffPatch.json();
  assert.equal(c11aStaffPatchJson.position, "Trưởng nhóm Spa");
  assert.equal(c11aStaffPatchJson.status, "ACTIVE");
  assert.equal(
    (await request("providers/staff/9007199254740993", "PATCH", { status: "DELETED" })).status,
    400,
  );

  const c11aStaffDelete = await handleBff(
    new Request("https://app.example/api/bff/providers/staff/9007199254740993", {
      method: "DELETE",
      headers: {
        origin: "https://app.example",
        "sec-fetch-site": "same-origin",
        cookie,
        "x-bff-generation": generation,
        "x-correlation-id": "corr-c11a-staff-del-01",
      },
    }),
    "providers/staff/9007199254740993",
  );
  assert.equal(c11aStaffDelete.status, 204);
  assert.match(c11aStaffDelete.headers.get("cache-control"), /no-store/);
  assert.equal(c11aStaffDelete.headers.get("vary"), "Cookie");
  assert.equal(c11aStaffDelete.headers.get("x-correlation-id"), "corr-c11a-staff-del-01");
  const callsBeforeBadStaffId = calls.length;
  assert.equal((await request("providers/staff/0", "DELETE", {})).status, 404);
  assert.equal(calls.length, callsBeforeBadStaffId);
  assert.equal(
    (
      await handleBff(
        new Request("https://app.example/api/bff/providers/staff/9007199254740993", {
          method: "DELETE",
          headers: {
            origin: "https://evil.example",
            "sec-fetch-site": "same-origin",
            cookie,
            "x-bff-generation": generation,
          },
        }),
        "providers/staff/9007199254740993",
      )
    ).status,
    403,
  );
  console.log(
    "PASS 9 Cluster 11A payments, provider onboarding & staff BFF routes enforce PUT CSRF, BIGINT, strict DTO, 204 DELETE and projections",
  );
  mode = "reject";
  const before = calls.length;
  result = await request("users/me", "PATCH", { fullName: "Draft kept" });
  assert.equal(result.status, 401);
  assert.equal(calls.length, before + 1);
  assert(!(await result.text()).includes("private detail"));
  console.log(
    "PASS failed mutation has one upstream call, no retry and sanitized error",
  );
  mode = "ok";
  const rotation = await login();
  assert.equal((await request("auth/logout", "POST", {}, { cookie: rotation.previousCookie, "x-bff-generation": rotation.previousGeneration })).status, 200);
  assert.equal((await request("users/me", "GET")).status, 401);
  console.log("PASS pre-login logout fences rotated successor without authorizing old cookie");
  await login();
  mode = "late";
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const late = request("users/me", "GET");
  await started;
  assert.equal((await request("auth/logout")).status, 200);
  assert.equal((await (await request("auth/logout")).json()).revoked, false);
  release();
  assert.equal((await late).status, 401);
  console.log("PASS late private response rejected after logout");
} finally {
  globalThis.fetch = original;
  await sessionStore().pool.end();
}
