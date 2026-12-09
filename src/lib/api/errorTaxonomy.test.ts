import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ApiError } from "./errors";
import { createApiClient } from "./transport";
import {
  acceptCorrelationId,
  CORRELATION_ID_HEADER,
  CORRELATION_ID_PATTERN,
  fallbackErrorCodeForStatus,
  REQUEST_ID_HEADER,
  resolveCorrelationId,
} from "../observability/correlation";
import {
  createErrorReport,
  redactSensitiveText,
  sanitizePathname,
} from "../observability/errorReport";
import { apiMessage } from "../../features/session/client";
import { AuthApiError, describeAuthError, postAuthJson } from "../../features/auth/services/authApi";
import { classifyProviderError, ProviderWorkspaceApiError } from "../../features/provider-workspace/liveApi";
import { classifyAdminError, AdminWorkspaceApiError } from "../../features/admin-workspace/liveApi";
import { classifyBookingError, LiveBookingApiError } from "../../features/customer-booking/liveApi";
import { notificationApiMessage } from "../../features/notifications/liveApi";
import { handleBff, type BffHandlerDeps } from "../server/bff/handler";
import type { Session } from "../server/bff/store";

test("resolveCorrelationId enforces exact PawFlow-API P3-BE09 regex and rejects unsafe values", () => {
  const valid = "trace_2026:req-001.abc";
  assert.equal(acceptCorrelationId(valid), valid);
  assert.equal(resolveCorrelationId(valid), valid);

  for (const invalid of [
    "",
    "short12",
    "-starts-with-dash",
    "has space 12345",
    "line\nbreak1234",
    "nonascii-tiếng-việt",
    "a".repeat(129),
    null,
    undefined,
  ]) {
    assert.equal(acceptCorrelationId(invalid), null, `must reject: ${String(invalid)}`);
    const generated = resolveCorrelationId(invalid);
    assert.match(generated, CORRELATION_ID_PATTERN);
  }
});

test("transport auto-generates X-Request-ID and bridges response X-Correlation-Id / X-Request-ID / body / client fallback", async () => {
  const seenHeaders: Array<Record<string, string>> = [];

  // 1. Backend echoes X-Correlation-Id -> stored on ApiError.correlationId
  const client1 = createApiClient({
    apiUrl: "https://api.example/api",
    fetchImpl: async (_url, init) => {
      const hdrs = init.headers as Record<string, string>;
      seenHeaders.push(hdrs);
      assert.match(hdrs[REQUEST_ID_HEADER], CORRELATION_ID_PATTERN);
      return Response.json(
        { message: "Server down", code: "SERVER_ERROR", correlationId: "body-id-9999" },
        {
          status: 503,
          headers: {
            [CORRELATION_ID_HEADER]: "be-corr-12345678",
            [REQUEST_ID_HEADER]: "be-req-12345678",
          },
        },
      );
    },
  });
  await assert.rejects(
    client1.request("/health"),
    (err: unknown) =>
      err instanceof ApiError &&
      err.status === 503 &&
      err.correlationId === "be-corr-12345678",
  );

  // 2. Only X-Request-ID header present -> used
  const client2 = createApiClient({
    apiUrl: "https://api.example/api",
    fetchImpl: async () =>
      Response.json(
        { message: "Not found" },
        { status: 404, headers: { [REQUEST_ID_HEADER]: "be-req-87654321" } },
      ),
  });
  await assert.rejects(
    client2.request("/items/1"),
    (err: unknown) =>
      err instanceof ApiError &&
      err.status === 404 &&
      err.correlationId === "be-req-87654321",
  );

  // 3. Body correlationId fallback when headers lack ID
  const client3 = createApiClient({
    apiUrl: "https://api.example/api",
    fetchImpl: async () =>
      Response.json(
        { message: "Conflict", correlationId: "body-corr-12345678" },
        { status: 409 },
      ),
  });
  await assert.rejects(
    client3.request("/bookings"),
    (err: unknown) =>
      err instanceof ApiError &&
      err.status === 409 &&
      err.correlationId === "body-corr-12345678",
  );

  // 4. Network failure before response -> falls back to client-generated X-Request-ID
  let sentNetworkId = "";
  const client4 = createApiClient({
    apiUrl: "https://api.example/api",
    fetchImpl: async (_url, init) => {
      sentNetworkId = (init.headers as Record<string, string>)[REQUEST_ID_HEADER];
      throw new TypeError("Failed to fetch");
    },
  });
  await assert.rejects(
    client4.request("/offline"),
    (err: unknown) =>
      err instanceof ApiError &&
      err.kind === "network" &&
      err.correlationId === sentNetworkId &&
      CORRELATION_ID_PATTERN.test(sentNetworkId),
  );
});

test("error taxonomy covers 400 / 401 / 403 / 404 / 409 / 422 / 429 (with & without Retry-After) / 5xx / network in Vietnamese", () => {
  const corr = "corr-tax-90001";
  assert.match(apiMessage(new ApiError("http", 400, "INVALID_REQUEST", null, null, corr)), /chưa hợp lệ/i);
  assert.match(apiMessage(new ApiError("http", 422, "UNPROCESSABLE_ENTITY", null, null, corr)), /định dạng|điều kiện/i);
  assert.match(apiMessage(new ApiError("http", 401, "SESSION_ENDED", null, null, corr)), /Phiên đăng nhập đã kết thúc/);
  assert.match(apiMessage(new ApiError("http", 403, "FORBIDDEN", null, null, corr)), /không có quyền/);
  assert.match(apiMessage(new ApiError("http", 404, "NOT_FOUND", null, null, corr)), /không tồn tại/);
  assert.match(apiMessage(new ApiError("http", 409, "CONFLICT", null, null, corr)), /thay đổi/);
  assert.match(apiMessage(new ApiError("http", 429, "RATE_LIMITED", null, 15, corr)), /15 giây/);
  assert.match(apiMessage(new ApiError("http", 429, "RATE_LIMITED", null, null, corr)), /ít phút/);

  const msg500 = apiMessage(new ApiError("http", 500, "SERVER_ERROR", null, null, corr));
  assert.match(msg500, /gián đoạn/);
  assert.ok(msg500.includes(`Mã tham chiếu: ${corr}`));

  const msgNet = apiMessage(new ApiError("network", null, null, null, null, corr));
  assert.match(msgNet, /Không thể kết nối/);
  assert.ok(msgNet.includes(`Mã tham chiếu: ${corr}`));

  // Deterministic status fallback codes
  assert.equal(fallbackErrorCodeForStatus(400), "INVALID_REQUEST");
  assert.equal(fallbackErrorCodeForStatus(401), "SESSION_ENDED");
  assert.equal(fallbackErrorCodeForStatus(403), "FORBIDDEN");
  assert.equal(fallbackErrorCodeForStatus(404), "NOT_FOUND");
  assert.equal(fallbackErrorCodeForStatus(409), "CONFLICT");
  assert.equal(fallbackErrorCodeForStatus(422), "UNPROCESSABLE_ENTITY");
  assert.equal(fallbackErrorCodeForStatus(429), "RATE_LIMITED");
  assert.equal(fallbackErrorCodeForStatus(500), "SERVER_ERROR");
  assert.equal(fallbackErrorCodeForStatus(503), "SERVER_ERROR");
});

test("domain wrappers (Auth, Provider, Admin, Booking, Notifications) propagate correlationId and avoid duplicate auth strings", async () => {
  const corr = "req-domain-7777";
  const base500 = new ApiError("http", 500, "SERVER_ERROR", "SQLSTATE boom", null, corr);

  const provInfo = classifyProviderError(base500, "list-bookings");
  assert.equal(provInfo.correlationId, corr);
  assert.equal(new ProviderWorkspaceApiError(provInfo, base500).correlationId, corr);

  const adminInfo = classifyAdminError(base500, "list-users");
  assert.equal(adminInfo.correlationId, corr);
  assert.equal(new AdminWorkspaceApiError(adminInfo, base500).correlationId, corr);

  const bookingInfo = classifyBookingError(base500, "list-bookings");
  assert.equal(bookingInfo.correlationId, corr);
  assert.equal(new LiveBookingApiError(bookingInfo, base500).correlationId, corr);

  const notif500 = notificationApiMessage(base500);
  assert.ok(notif500.includes(`Mã tham chiếu: ${corr}`));
  const notif429NoRetry = notificationApiMessage(new ApiError("http", 429, "RATE_LIMITED", null, null, corr));
  assert.match(notif429NoRetry, /ít phút/);

  // authApi.ts: no duplicate "Thông tin chưa hợp lệ: Không thể hoàn tất yêu cầu."
  const bff400 = new AuthApiError("", {
    kind: "http",
    status: 400,
    serverMessage: "Không thể hoàn tất yêu cầu.",
    correlationId: corr,
  });
  assert.equal(
    describeAuthError(bff400, "login"),
    "Thông tin chưa hợp lệ. Vui lòng kiểm tra lại.",
  );

  // authApi.ts: 500 includes correlationId reference and preserves it on AuthApiError
  await assert.rejects(
    postAuthJson(
      "login",
      { email: "a@b.test", password: "x", turnstileToken: "t" },
      {
        apiUrl: "https://api.example/api",
        fetchImpl: async () =>
          Response.json(
            { message: "boom", code: "SERVER_ERROR" },
            { status: 500, headers: { [CORRELATION_ID_HEADER]: corr } },
          ),
      },
    ),
    (err: unknown) =>
      err instanceof AuthApiError &&
      err.correlationId === corr &&
      err.message.includes(`Mã tham chiếu: ${corr}`),
  );
});

test("handleBff bridges X-Correlation-Id <-> X-Request-ID and sanitizes 100% of error & success responses", async () => {
  const prevOrigin = process.env.BFF_APP_ORIGIN;
  const prevApi = process.env.PAWFLOW_API_URL;
  const prevFetch = globalThis.fetch;

  const generation = randomUUID();
  const cookieVal = "z".repeat(43);
  const sessionRow: Session = {
    id_hash: "hash-corr",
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

  process.env.BFF_APP_ORIGIN = "http://localhost:3000";
  process.env.PAWFLOW_API_URL = "http://api.local/api";

  let seenUpstreamRequestId = "";
  globalThis.fetch = async (_input, init) => {
    seenUpstreamRequestId = (init?.headers as Record<string, string>)[REQUEST_ID_HEADER];
    return Response.json(
      { message: "SELECT * FROM users WHERE password='secret'", statusCode: 500 },
      { status: 500, headers: { [REQUEST_ID_HEADER]: "be-authoritative-999" } },
    );
  };

  try {
    // 1. CSRF 403 includes both headers + sanitized body with correlationId + API CSP
    const csrfRes = await handleBff(
      new Request("http://localhost:3000/api/bff/users/me", {
        method: "PATCH",
        headers: {
          origin: "https://evil.example",
          "content-type": "application/json",
          [CORRELATION_ID_HEADER]: "client-csrf-1234",
        },
        body: JSON.stringify({ fullName: "Test" }),
      }),
      "users/me",
      deps,
    );
    assert.equal(csrfRes.status, 403);
    assert.equal(csrfRes.headers.get(CORRELATION_ID_HEADER), "client-csrf-1234");
    assert.equal(csrfRes.headers.get(REQUEST_ID_HEADER), "client-csrf-1234");
    assert.ok(csrfRes.headers.get("content-security-policy")?.includes("default-src 'none'"));
    assert.equal(csrfRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(csrfRes.headers.get("x-frame-options"), "DENY");
    assert.equal(csrfRes.headers.get("referrer-policy"), "no-referrer");
    const csrfBody = (await csrfRes.json()) as Record<string, unknown>;
    assert.equal(csrfBody.code, "CSRF_REJECTED");
    assert.equal(csrfBody.correlationId, "client-csrf-1234");
    assert.equal(typeof csrfBody.message, "string");

    // 2. Upstream 500 bridges client -> X-Request-ID -> BE authoritative X-Request-ID -> response headers + body, zero SQL leak
    const err500 = await handleBff(
      new Request("http://localhost:3000/api/bff/users/me", {
        method: "GET",
        headers: {
          cookie: `pawflow-session=${cookieVal}`,
          "x-bff-generation": generation,
          [CORRELATION_ID_HEADER]: "client-trace-5555",
        },
      }),
      "users/me",
      deps,
    );
    assert.equal(seenUpstreamRequestId, "client-trace-5555");
    assert.equal(err500.status, 500);
    assert.equal(err500.headers.get(CORRELATION_ID_HEADER), "be-authoritative-999");
    assert.equal(err500.headers.get(REQUEST_ID_HEADER), "be-authoritative-999");
    const text500 = await err500.text();
    assert.equal(text500.includes("SELECT"), false);
    assert.equal(text500.includes("password"), false);
    const body500 = JSON.parse(text500) as Record<string, unknown>;
    assert.equal(body500.code, "SERVER_ERROR");
    assert.equal(body500.correlationId, "be-authoritative-999");
  } finally {
    globalThis.fetch = prevFetch;
    if (prevOrigin === undefined) delete process.env.BFF_APP_ORIGIN;
    else process.env.BFF_APP_ORIGIN = prevOrigin;
    if (prevApi === undefined) delete process.env.PAWFLOW_API_URL;
    else process.env.PAWFLOW_API_URL = prevApi;
  }
});

test("errorReport redacts PII, tokens, query secrets, and omits stack traces", () => {
  const dirty =
    "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig12345678 user alice@pawflow.vn 0901234567 ?token=secret123";
  const redacted = redactSensitiveText(dirty);
  assert.equal(redacted.includes("alice@pawflow.vn"), false);
  assert.equal(redacted.includes("0901234567"), false);
  assert.equal(redacted.includes("eyJhbGciOiJIUzI1NiJ9"), false);
  assert.equal(redacted.includes("secret123"), false);

  assert.equal(sanitizePathname("/reset-password?token=abc#frag"), "/reset-password");
  assert.equal(sanitizePathname("https://evil.example/a"), null);

  const err = new Error("SELECT * FROM users; email=bob@test.com");
  err.stack = "Error: stack\n    at /Users/secret/app.ts:10:5";
  const report = createErrorReport(err, {
    boundary: "app-root",
    pathname: "/bookings/42?token=leaked",
    correlationId: "corr-boundary-1234",
  });
  const serialized = JSON.stringify(report);
  assert.equal(report.correlationId, "corr-boundary-1234");
  assert.equal(report.pathname, "/bookings/42");
  assert.equal(serialized.includes("SELECT"), false);
  assert.equal(serialized.includes("bob@test.com"), false);
  assert.equal(serialized.includes("/Users/secret"), false);
  assert.equal(serialized.includes("leaked"), false);
});
