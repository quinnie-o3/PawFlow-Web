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
  assert.equal(
    (await request("session", "POST", {}, { origin: "https://evil.example" }))
      .status,
    403,
  );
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
