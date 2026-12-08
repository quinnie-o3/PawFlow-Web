import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "../../lib/api/errors";
import { createApiClient } from "../../lib/api/transport";
import { createRoleResourceLoader, type RoleSessionSnapshot } from "../../lib/auth/roleBoundary";
import { createAdminProvidersController } from "../admin-providers/adminProvidersLogic";
import { createAdminUsersController } from "../admin-users/adminUsersLogic";
import { snapshot as sessionSnapshot } from "../session/client";
import {
  QueryCache,
  queryFreshness,
  queryKeys,
} from "../../lib/api/queryCache";
import {
  handleBff,
  type BffHandlerDeps,
} from "../../lib/server/bff/handler";
import type { Session } from "../../lib/server/bff/store";
import {
  ADMIN_ACTIVITY_ACTIONS,
  ADMIN_API_ERROR_CODES,
  AdminWorkspaceApiError,
  buildAdminActivityLogsQueryString,
  classifyAdminError,
  createAdminWorkspaceApi,
  decodeAdminActivityLog,
  decodeAdminActivityLogList,
  decodeAdminComplaint,
  decodeAdminPetType,
  decodeAdminProvider,
  decodeAdminReview,
  decodeAdminServiceCategory,
  decodeAdminStatistics,
  decodeAdminUser,
  getAdminErrorMessage,
  getAdminErrorMessageByCode,
  isValidAdminActivityDateTime,
  parseAdminActivityDateTimeMs,
  PUBLIC_REVIEW_CACHE_PREFIXES,
  reconcileAdminReviewVisibility,
  reconcileAdminStatusMutation,
  reconcileMasterDataCreate,
  reconcileMasterDataUpdate,
  validateAdminComplaintActionInput,
  validatePetTypeInput,
  validateServiceCategoryInput,
  type AdminActivityAction,
  type AdminActivityTargetType,
  type AdminBffRequester,
  type AdminApiErrorInfo,
  type AdminStatistics,
  type AdminPetType,
  type AdminServiceCategory,
} from "./liveApi";

const BFF_ORIGIN = "https://app.example";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function queryHarness() {
  const cache = new QueryCache();
  cache.changeSession("admin:1");
  const requests: Array<{
    path: string;
    init: RequestInit;
    response: ReturnType<typeof deferred<Response>>;
  }> = [];
  const transport = createApiClient({
    apiUrl: BFF_ORIGIN + "/api/bff",
    fetchImpl: (path, init) => {
      const response = deferred<Response>();
      requests.push({ path, init, response });
      return response.promise;
    },
  });
  const api = createAdminWorkspaceApi({
    cache,
    bffRequestImpl: (path, options, decode) =>
      decode
        ? transport.request(path, { ...options, decode })
        : transport.request(path, options),
  });
  return { api, cache, requests };
}

describe("F2 Admin current GET cache rejection", () => {
  it("settles the current loader after invalidation instead of leaving orphaned loading", async () => {
    const { api, cache, requests } = queryHarness();
    const loader = createRoleResourceLoader<AdminStatistics, AdminApiErrorInfo>({
      fetchResource: (_key, { signal }) => api.getAdminStatistics({ signal }),
      classifyError: (error) => classifyAdminError(error, "get-statistics"),
      isSessionEnded: (error) => error.code === "SESSION_ENDED",
      onStateChange: () => {},
      initialIdentity: "admin:1",
      initialCanFetch: true,
    });
    const pending = loader.selectAndLoad("admin:1", "statistics");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].init.signal?.aborted, false);
    cache.invalidate(queryKeys.admin.providers());
    requests[0].response.resolve(Response.json(SAMPLE_STATISTICS));
    await pending;
    assert.equal(loader.getSnapshot().state.status, "error",
      "a current GET rejected by cache must not remain loading");
    assert.equal(loader.getSnapshot().state.data, null);
    assert.equal(loader.getSnapshot().state.error?.code, "QUERY_SUPERSEDED");
    assert.equal(loader.getSnapshot().state.error?.status, null);
    assert.equal(loader.getSnapshot().inFlight, false);
    assert.equal(requests.length, 1, "cache rejection must not auto-retry");
  });
});
function adminQueryController(kind: "providers" | "users") {
  const h = queryHarness();
  let bootstraps = 0;
  const deps = { api: h.api, runBootstrap: async () => { bootstraps++; } };
  const providers = kind === "providers" ? createAdminProvidersController(deps) : null;
  const users = kind === "users" ? createAdminUsersController(deps) : null;
  const controller = providers ?? users!;
  const record = kind === "providers" ? SAMPLE_PROVIDER : SAMPLE_USER;
  const session: RoleSessionSnapshot = {
    status: "authenticated",
    session: {
      generation: "admin-query-1",
      user: { id: "9001", role: "ADMIN", fullName: "Admin QA", email: "qa@example.test", phone: null },
    },
  };
  function wait(predicate: (s: ReturnType<typeof controller.getSnapshot>) => boolean) {
    if (predicate(controller.getSnapshot())) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const unsubscribe = controller.subscribe(() => {
        if (predicate(controller.getSnapshot())) { unsubscribe(); resolve(); }
      });
    });
  }
  return {
    ...h, controller, record, session, wait,
    bootstraps: () => bootstraps,
    open: () => providers ? providers.openProvider(record.id) : users!.openUser(record.id),
    submit: () => providers ? providers.submitAction("approve") : users!.submitAction("suspend"),
    async ready() {
      controller.syncBoundary(session);
      h.requests.at(-1)!.response.resolve(Response.json([record]));
      await wait((s) => s.listState.status === "ready");
      this.open();
      h.requests.at(-1)!.response.resolve(Response.json(record));
      await wait((s) => s.detailState.status === "ready");
    },
  };
}

describe("F2 real Admin cache, transport, loaders and controllers", () => {
  for (const kind of ["providers", "users"] as const) {
    for (const priorSnapshot of [false, true]) {
      it(`${kind}: invalidated list/detail settle with ${priorSnapshot ? "the previous" : "no"} snapshot; only explicit retries fetch`, async () => {
        const h = adminQueryController(kind);
        const sessionBefore = sessionSnapshot();
        const retainedKey = queryKeys.admin.activityLogs();
        h.cache.write(h.cache.ticket(retainedKey), "private-snapshot", 60000);
        if (priorSnapshot) await h.ready();
        const accepted = h.controller.getSnapshot();
        const start = h.requests.length;
        if (priorSnapshot) {
          void h.controller.reloadList();
          void h.controller.retryDetail();
        } else {
          h.controller.syncBoundary(h.session);
          h.open();
        }
        assert.equal(h.requests.length, start + 2);
        assert.equal(h.controller.getSnapshot().listState.status, "loading");
        assert.equal(h.controller.getSnapshot().detailState.status, "loading");
        h.cache.invalidate(queryKeys.admin.statistics());
        const rejected = { ...h.record, businessName: "REJECTED PAYLOAD", fullName: "REJECTED PAYLOAD" };
        h.requests[start].response.resolve(Response.json([rejected]));
        h.requests[start + 1].response.resolve(Response.json(rejected));
        await h.wait((s) => s.listState.status === "error" && s.detailState.status === "error");
        const failed = h.controller.getSnapshot();
        assert.deepEqual(failed.listState.data, priorSnapshot ? accepted.listState.data : null);
        assert.deepEqual(failed.detailState.data, priorSnapshot ? accepted.detailState.data : null);
        for (const state of [failed.listState, failed.detailState]) {
          assert.equal(state.error?.code, "QUERY_SUPERSEDED");
          assert.equal(state.error?.status, null);
        }
        assert.equal(failed.boundary.mode, "authorized");
        assert.equal(failed.forbiddenRoleState, "none");
        assert.equal(h.bootstraps(), 0);
        assert.deepEqual(sessionSnapshot(), sessionBefore, "no session 503/logout/bootstrap side effect");
        assert.equal(h.cache.read(retainedKey), "private-snapshot", "no auth-style purge of unrelated private data");
        for (let i = 0; i < 3; i++) h.controller.syncBoundary(h.session);
        assert.equal(h.requests.length, start + 2, "sync must not form a retry loop");
        const retryList = h.controller.reloadList();
        const retryDetail = h.controller.retryDetail();
        assert.equal(h.requests.length, start + 4);
        h.requests[start + 2].response.resolve(Response.json([h.record]));
        h.requests[start + 3].response.resolve(Response.json(h.record));
        await Promise.all([retryList, retryDetail]);
        assert.equal(h.controller.getSnapshot().listState.status, "ready");
        assert.equal(h.controller.getSnapshot().detailState.status, "ready");
        assert.equal(h.controller.getSnapshot().detailState.error, null);
      });
    }

    it(`${kind}: cache rejection during real reconciliation preserves the uncertain mutation`, async () => {
      const h = adminQueryController(kind);
      await h.ready();
      const submit = h.submit();
      h.requests.at(-1)!.response.reject(new TypeError("transport unavailable"));
      await submit;
      const pending = h.controller.getSnapshot().pendingUncertain;
      assert.equal(h.controller.getSnapshot().draftState.phase, "unknown");
      const reconcile = h.controller.reconcileUnknown();
      h.cache.invalidate(queryKeys.admin.statistics());
      h.requests.at(-1)!.response.resolve(Response.json(h.record));
      await reconcile;
      assert.equal(h.controller.getSnapshot().draftState.phase, "unknown");
      assert.equal(h.controller.getSnapshot().draftState.reconcileError?.code, "QUERY_SUPERSEDED");
      assert.equal(h.controller.getSnapshot().pendingUncertain, pending);
      assert.equal(h.bootstraps(), 0);
      const count = h.requests.length;
      h.controller.syncBoundary(h.session);
      assert.equal(h.requests.length, count);
      const retry = h.controller.reconcileUnknown();
      h.requests.at(-1)!.response.resolve(Response.json(h.record));
      await h.wait((s) => s.listState.status === "loading");
      h.requests.at(-1)!.response.resolve(Response.json([h.record]));
      await retry;
      assert.equal(h.requests.length, count + 2, "one manual GET plus its list refresh, no repeated PATCH");
      assert.equal(h.requests.filter((request) => request.init.method === "PATCH").length, 1);
      assert.equal(h.controller.getSnapshot().pendingUncertain, pending);
    });

    it(`${kind}: 503 hides and aborts reads, then restores snapshots with one recovery load each`, async () => {
      const h = adminQueryController(kind);
      await h.ready();
      const accepted = h.controller.getSnapshot();
      const oldList = h.controller.reloadList();
      const oldDetail = h.controller.retryDetail();
      h.controller.syncBoundary({ ...h.session, status: "error" });
      assert.equal(h.requests[2].init.signal?.aborted, true);
      assert.equal(h.requests[3].init.signal?.aborted, true);
      assert.deepEqual(h.controller.getSnapshot().listState.data, accepted.listState.data);
      assert.deepEqual(h.controller.getSnapshot().detailState.data, accepted.detailState.data);
      await h.controller.reloadList();
      await h.controller.retryDetail();
      assert.equal(h.requests.length, 4, "canFetch=false must not fetch");
      h.controller.syncBoundary(h.session);
      assert.equal(h.requests.length, 6);
      h.requests[4].response.resolve(Response.json([h.record]));
      h.requests[5].response.resolve(Response.json(h.record));
      await h.wait((s) => s.listState.status === "ready" && s.detailState.status === "ready");
      const recovered = h.controller.getSnapshot();
      h.requests[2].response.resolve(Response.json([]));
      h.requests[3].response.reject(new TypeError("late failure"));
      await Promise.all([oldList, oldDetail]);
      assert.equal(h.controller.getSnapshot(), recovered);
      h.controller.syncBoundary(h.session);
      assert.equal(h.requests.length, 6);
    });

    for (const boundary of ["logout", "wrong-role", "new-identity"] as const) {
      it(`${kind}: late list/detail responses cannot repopulate after ${boundary}`, async () => {
        const h = adminQueryController(kind);
        await h.ready();
        const oldList = h.controller.reloadList();
        const oldDetail = h.controller.retryDetail();
        const next: RoleSessionSnapshot = boundary === "logout"
          ? { status: "anonymous", session: null }
          : { status: "authenticated", session: {
              ...h.session.session!, generation: "admin-query-2",
              user: { ...h.session.session!.user!, role: boundary === "wrong-role" ? "CUSTOMER" : "ADMIN" },
            } };
        h.cache.changeSession(boundary === "new-identity" ? "admin:2" : null);
        h.controller.syncBoundary(next);
        assert.equal(h.controller.getSnapshot().listState.data, null);
        assert.equal(h.controller.getSnapshot().detailState.data, null);
        if (boundary === "new-identity") {
          h.controller.syncBoundary(next);
          h.requests.at(-1)!.response.resolve(Response.json([]));
          await h.wait((s) => s.listState.status === "ready");
        }
        const current = h.controller.getSnapshot();
        h.requests[2].response.resolve(Response.json([h.record]));
        h.requests[3].response.reject(new TypeError("old identity"));
        await Promise.all([oldList, oldDetail]);
        assert.equal(h.controller.getSnapshot(), current);
        assert.equal(current.detailState.data, null);
        assert.equal(h.bootstraps(), 0);
      });
    }
  }

  for (const rejectOld of [false, true]) {
    it(`A finishing after B by ${rejectOld ? "reject" : "resolve"} leaves B unchanged and keeps true cancellation`, async () => {
      const h = queryHarness();
      const errors: AdminApiErrorInfo[] = [];
      const loader = createRoleResourceLoader<AdminStatistics, AdminApiErrorInfo>({
        fetchResource: (_key, { signal }) => h.api.getAdminStatistics({ signal }),
        classifyError: (error) => classifyAdminError(error, "get-statistics"),
        isSessionEnded: (error) => error.code === "SESSION_ENDED",
        onErrorInfo: (error) => errors.push(error),
        onStateChange: () => {},
        initialIdentity: "admin:1", initialCanFetch: true,
      });
      const a = loader.selectAndLoad("admin:1", "statistics");
      const b = loader.load("statistics", "admin:1");
      assert.equal(h.requests[0].init.signal?.aborted, true);
      h.requests[1].response.resolve(Response.json({ ...SAMPLE_STATISTICS, providers: { total: 99 } }));
      await b;
      const current = loader.getSnapshot().state;
      if (rejectOld) h.requests[0].response.reject(new TypeError("old request"));
      else h.requests[0].response.resolve(Response.json(SAMPLE_STATISTICS));
      await a;
      assert.equal(loader.getSnapshot().state, current);
      assert.equal(current.data?.providers.total, 99);
      assert.deepEqual(errors, []);
      assert.equal(h.requests.length, 2);
    });
  }

  it("uses a local typed error without registering a Backend code, and leaves real AbortError intact", async () => {
    const h = queryHarness();
    const pending = h.api.getAdminStatistics();
    h.cache.invalidate(queryKeys.admin.providers());
    h.requests[0].response.resolve(Response.json(SAMPLE_STATISTICS));
    await assert.rejects(pending, (error: unknown) => {
      assert.ok(error instanceof AdminWorkspaceApiError);
      assert.equal(error.name, "AdminWorkspaceApiError");
      assert.equal(error.code, "QUERY_SUPERSEDED");
      assert.equal(error.status, null);
      assert.equal(error.category, "transient");
      assert.equal(error.shouldReconcile, false);
      assert.ok(getAdminErrorMessage(error).length > 0);
      return true;
    });
    assert.equal((ADMIN_API_ERROR_CODES as readonly string[]).includes("QUERY_SUPERSEDED"), false);
    assert.notEqual(classifyAdminError(new ApiError("http", 409, "QUERY_SUPERSEDED"), "get-statistics").code, "QUERY_SUPERSEDED");
    const abort = new AbortController();
    const cancelled = h.api.getAdminStatistics({ signal: abort.signal });
    abort.abort();
    h.requests[1].response.resolve(Response.json(SAMPLE_STATISTICS));
    await assert.rejects(cancelled, { name: "AbortError" });
    assert.equal(h.requests.length, 2);
  });

  it("a real user mutation invalidates an in-flight Provider GET without replaying either request", async () => {
    const h = queryHarness();
    const list = h.api.listAdminProviders();
    const mutation = h.api.suspendAdminUser("42");
    h.requests[1].response.resolve(Response.json({ ...SAMPLE_USER, status: "SUSPENDED" }));
    await mutation;
    h.requests[0].response.resolve(Response.json([SAMPLE_PROVIDER]));
    await assert.rejects(list, (error: unknown) =>
      error instanceof AdminWorkspaceApiError && error.code === "QUERY_SUPERSEDED");
    assert.equal(h.requests.length, 2);
  });
});

const API_ORIGIN = "https://api.example/api";
const TEST_COOKIE_VALUE = "b".repeat(43);
const TEST_GENERATION = "22222222-2222-4222-8222-222222222222";

const SAMPLE_STATISTICS = {
  providers: { total: 14 },
  customers: { total: 120 },
  bookings: { total: 350 },
  services: { total: 48 },
  ratings: { total: 92 },
};

const SAMPLE_PROVIDER = {
  id: "7",
  businessName: "PawCare District 7",
  address: "123 Nguyen Van Linh, Q7, TP.HCM",
  phone: "0901234567",
  description: "Full pet spa",
  approvalStatus: "PENDING" as const,
  ratingAvg: "4.80",
  ratingCount: 15,
  createdAt: "2026-10-01T02:00:00.000Z",
  updatedAt: "2026-10-02T03:00:00.000Z",
  owner: {
    id: "31",
    fullName: "Nguyen Minh Anh",
    email: "owner@pawflow.test",
    phone: "0909888777",
    role: "PROVIDER_OWNER" as const,
    status: "ACTIVE" as const,
  },
};

const SAMPLE_USER = {
  id: "42",
  fullName: "Tran Thi Hoa",
  email: "hoa@pawflow.test",
  phone: "0912345678",
  role: "CUSTOMER" as const,
  status: "ACTIVE" as const,
  createdAt: "2026-10-01T01:00:00.000Z",
  updatedAt: "2026-10-02T01:00:00.000Z",
};

const SAMPLE_CATEGORY: AdminServiceCategory = {
  id: "3",
  name: "Grooming",
  description: "Bath and haircut",
  status: "ACTIVE",
  createdAt: "2026-10-01T01:00:00.000Z",
  updatedAt: "2026-10-02T01:00:00.000Z",
};

const SAMPLE_PET_TYPE: AdminPetType = {
  id: "5",
  name: "Dog",
  status: "ACTIVE",
  createdAt: "2026-10-01T01:00:00.000Z",
  updatedAt: "2026-10-02T01:00:00.000Z",
};

const SAMPLE_ACTIVITY_LOG = {
  id: "501",
  adminUserId: "1",
  action: "PROVIDER_APPROVED" as const,
  targetType: "PROVIDER" as const,
  targetId: "7",
  metadata: {
    fromStatus: "PENDING",
    toStatus: "APPROVED",
    requestId: "req-admin-0001",
  },
  createdAt: "2026-10-10T08:30:00.000Z",
};

type UpstreamCall = {
  url: string;
  pathname: string;
  search: string;
  method: string;
  body: string | undefined;
  authorization: string | null;
};

function makeActiveSession(userId = "1"): Session {
  return {
    id_hash: "hash-admin",
    generation: TEST_GENERATION,
    state: "active",
    user_id: userId,
    backend_session_id: "33333333-3333-4333-8333-333333333333",
    tokens: "encrypted-placeholder",
    access_expires_at: new Date(Date.now() + 60_000),
    expires_at: new Date(Date.now() + 3_600_000),
    previous_id_hash: null,
    previous_generation: null,
    operation_id: null,
    lease_until: null,
  };
}

function makeDeps(options: { onRevoke?: () => void } = {}): BffHandlerDeps {
  const active = makeActiveSession();
  return {
    store: {
      read: async () => active,
      create: async () => ({ row: active, cookie: TEST_COOKIE_VALUE }),
      access: async () => active,
      open: () => ({
        accessToken: "admin-secret-access-token",
        refreshToken: "r".repeat(43),
      }),
      assertCurrent: async () => {},
      revoke: async () => {
        options.onRevoke?.();
      },
      end: async () => active,
      beginLogin: async () => active,
      activate: async () => ({ row: active, cookie: TEST_COOKIE_VALUE }),
      failLogin: async () => {},
      revokeUser: async () => {},
      revokeBackend: async () => {},
    },
  };
}

async function withMockedBffEnv<T>(
  upstreamResponder: (call: UpstreamCall) => Response | Promise<Response>,
  fn: (calls: UpstreamCall[]) => Promise<T>,
): Promise<T> {
  const prevApiUrl = process.env.PAWFLOW_API_URL;
  const prevOrigin = process.env.BFF_APP_ORIGIN;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevFetch = globalThis.fetch;
  const calls: UpstreamCall[] = [];

  process.env.PAWFLOW_API_URL = API_ORIGIN;
  process.env.BFF_APP_ORIGIN = BFF_ORIGIN;
  (process.env as Record<string, string | undefined>).NODE_ENV = "test";

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(urlStr);
    const headers = new Headers(init?.headers);
    const call: UpstreamCall = {
      url: urlStr,
      pathname: parsed.pathname,
      search: parsed.search,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
      authorization: headers.get("authorization"),
    };
    calls.push(call);
    return await upstreamResponder(call);
  }) as typeof fetch;

  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevApiUrl === undefined) delete process.env.PAWFLOW_API_URL;
    else process.env.PAWFLOW_API_URL = prevApiUrl;
    if (prevOrigin === undefined) delete process.env.BFF_APP_ORIGIN;
    else process.env.BFF_APP_ORIGIN = prevOrigin;
    if (prevNodeEnv === undefined) {
      delete (process.env as Record<string, string | undefined>).NODE_ENV;
    } else {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    }
  }
}

function makeBffRequest(
  path: string,
  options: {
    method?: "GET" | "POST" | "PATCH" | "DELETE";
    query?: string;
    body?: string | null;
    contentType?: string | null;
  } = {},
): Request {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {
    origin: BFF_ORIGIN,
    "sec-fetch-site": "same-origin",
    cookie: `pawflow-session=${TEST_COOKIE_VALUE}`,
    "x-bff-generation": TEST_GENERATION,
  };
  if (options.contentType !== null) {
    if (options.contentType !== undefined) {
      headers["content-type"] = options.contentType;
    } else if (method !== "GET" && options.body !== null) {
      headers["content-type"] = "application/json";
    }
  }
  const init: RequestInit = { method, headers };
  if (method !== "GET" && options.body !== null && options.body !== undefined) {
    init.body = options.body;
  }
  return new Request(
    `${BFF_ORIGIN}/api/bff/${path}${options.query ? `?${options.query}` : ""}`,
    init,
  );
}

describe("BFF Admin core routes, bodyless PATCH, query validation & projections", () => {
  it("supports all 10 bodyless PATCH routes with 0-byte empty body (no Content-Type) AND {}, rejecting extra fields with 400 INVALID_INPUT", async () => {
    const bodylessRoutes: readonly {
      path: string;
      response: unknown;
    }[] = [
      {
        path: "admin/providers/7/approve",
        response: { ...SAMPLE_PROVIDER, approvalStatus: "APPROVED" },
      },
      {
        path: "admin/providers/7/reject",
        response: { ...SAMPLE_PROVIDER, approvalStatus: "REJECTED" },
      },
      {
        path: "admin/providers/7/suspend",
        response: { ...SAMPLE_PROVIDER, approvalStatus: "SUSPENDED" },
      },
      {
        path: "admin/providers/7/reactivate",
        response: { ...SAMPLE_PROVIDER, approvalStatus: "APPROVED" },
      },
      {
        path: "admin/users/42/suspend",
        response: { ...SAMPLE_USER, status: "SUSPENDED" },
      },
      {
        path: "admin/users/42/reactivate",
        response: { ...SAMPLE_USER, status: "ACTIVE" },
      },
      {
        path: "admin/service-categories/3/activate",
        response: { ...SAMPLE_CATEGORY, status: "ACTIVE" },
      },
      {
        path: "admin/service-categories/3/deactivate",
        response: { ...SAMPLE_CATEGORY, status: "INACTIVE" },
      },
      {
        path: "admin/pet-types/5/activate",
        response: { ...SAMPLE_PET_TYPE, status: "ACTIVE" },
      },
      {
        path: "admin/pet-types/5/deactivate",
        response: { ...SAMPLE_PET_TYPE, status: "INACTIVE" },
      },
    ];

    for (const route of bodylessRoutes) {
      await withMockedBffEnv(
        () => Response.json(route.response, { status: 200 }),
        async (calls) => {
          // Form 1: 0-byte body WITHOUT Content-Type header (never 415)
          const resEmpty = await handleBff(
            makeBffRequest(route.path, {
              method: "PATCH",
              body: null,
              contentType: null,
            }),
            route.path,
            makeDeps(),
          );
          assert.equal(
            resEmpty.status,
            200,
            `${route.path} empty body should return 200`,
          );
          assert.equal(calls.length, 1);
          assert.equal(calls[0].body, undefined);
          assert.equal(calls[0].pathname, `/api/${route.path}`);

          // Form 2: {} WITH Content-Type: application/json
          const resBrace = await handleBff(
            makeBffRequest(route.path, {
              method: "PATCH",
              body: "{}",
              contentType: "application/json",
            }),
            route.path,
            makeDeps(),
          );
          assert.equal(resBrace.status, 200);
          assert.equal(calls.length, 2);
          assert.equal(calls[1].body, undefined);

          // Form 3: Extra field rejected with 400 INVALID_INPUT before upstream
          const resExtra = await handleBff(
            makeBffRequest(route.path, {
              method: "PATCH",
              body: JSON.stringify({ reason: "x" }),
              contentType: "application/json",
            }),
            route.path,
            makeDeps(),
          );
          assert.equal(resExtra.status, 400);
          const extraBody = (await resExtra.json()) as { code: string };
          assert.equal(extraBody.code, "INVALID_INPUT");
          assert.equal(calls.length, 2);

          // Form 4: Non-plain-object JSON rejected with 400 INVALID_INPUT
          const resArray = await handleBff(
            makeBffRequest(route.path, {
              method: "PATCH",
              body: "[]",
              contentType: "application/json",
            }),
            route.path,
            makeDeps(),
          );
          assert.equal(resArray.status, 400);
          assert.equal(((await resArray.json()) as { code: string }).code, "INVALID_INPUT");

          // Form 5: Non-empty text/plain rejected with 415
          const resPlain = await handleBff(
            makeBffRequest(route.path, {
              method: "PATCH",
              body: "hello",
              contentType: "text/plain",
            }),
            route.path,
            makeDeps(),
          );
          assert.equal(resPlain.status, 415);
          assert.equal(calls.length, 2);
        },
      );
    }
  });

  it("enforces UpdateAdminMasterDataDto rules on PATCH service-categories/:id and pet-types/:id", async () => {
    await withMockedBffEnv(
      (call) => {
        if (call.pathname.includes("service-categories")) {
          return Response.json(SAMPLE_CATEGORY, { status: 200 });
        }
        return Response.json(SAMPLE_PET_TYPE, { status: 200 });
      },
      async (calls) => {
        // Empty {} accepted for both (matches update-admin-master-data.dto.spec.ts)
        const catEmpty = await handleBff(
          makeBffRequest("admin/service-categories/3", {
            method: "PATCH",
            body: "{}",
          }),
          "admin/service-categories/3",
          makeDeps(),
        );
        assert.equal(catEmpty.status, 200);

        const petEmpty = await handleBff(
          makeBffRequest("admin/pet-types/5", {
            method: "PATCH",
            body: "{}",
          }),
          "admin/pet-types/5",
          makeDeps(),
        );
        assert.equal(petEmpty.status, 200);

        // description: null allowed for service-category
        const catClearDesc = await handleBff(
          makeBffRequest("admin/service-categories/3", {
            method: "PATCH",
            body: JSON.stringify({ description: null }),
          }),
          "admin/service-categories/3",
          makeDeps(),
        );
        assert.equal(catClearDesc.status, 200);
        assert.equal(calls.length, 3);

        // Invalid payloads rejected before upstream with 400 INVALID_INPUT
        const badCases: readonly { path: string; body: unknown }[] = [
          { path: "admin/service-categories/3", body: { name: null } },
          { path: "admin/service-categories/3", body: { name: "   " } },
          { path: "admin/service-categories/3", body: { name: 42 } },
          { path: "admin/service-categories/3", body: { name: "a".repeat(151) } },
          {
            path: "admin/service-categories/3",
            body: { name: "Spa", status: "INACTIVE" },
          },
          { path: "admin/pet-types/5", body: { name: null } },
          { path: "admin/pet-types/5", body: { name: "" } },
          { path: "admin/pet-types/5", body: { name: "a".repeat(101) } },
          {
            path: "admin/pet-types/5",
            body: { name: "Cat", description: "not allowed on pet-type" },
          },
        ];

        for (const testCase of badCases) {
          const res = await handleBff(
            makeBffRequest(testCase.path, {
              method: "PATCH",
              body: JSON.stringify(testCase.body),
            }),
            testCase.path,
            makeDeps(),
          );
          assert.equal(res.status, 400);
          assert.equal(
            ((await res.json()) as { code: string }).code,
            "INVALID_INPUT",
          );
        }
        assert.equal(calls.length, 3);
      },
    );
  });

  it("blocks query params on statistics/detail/mutations, rejects unknown or repeated params, and rejects unknown admin paths with 404", async () => {
    await withMockedBffEnv(
      () => Response.json(SAMPLE_STATISTICS, { status: 200 }),
      async (calls) => {
        const statWithQuery = await handleBff(
          makeBffRequest("admin/statistics", { query: "from=2026-10-01" }),
          "admin/statistics",
          makeDeps(),
        );
        assert.equal(statWithQuery.status, 400);
        assert.equal(
          ((await statWithQuery.json()) as { code: string }).code,
          "INVALID_QUERY",
        );

        const repeatedStatus = await handleBff(
          makeBffRequest("admin/providers", {
            query: "status=PENDING&status=APPROVED",
          }),
          "admin/providers",
          makeDeps(),
        );
        assert.equal(repeatedStatus.status, 400);
        assert.equal(
          ((await repeatedStatus.json()) as { code: string }).code,
          "INVALID_QUERY",
        );

        const unknownUserParam = await handleBff(
          makeBffRequest("admin/users", { query: "role=ADMIN&extra=1" }),
          "admin/users",
          makeDeps(),
        );
        assert.equal(unknownUserParam.status, 400);
        assert.equal(
          ((await unknownUserParam.json()) as { code: string }).code,
          "INVALID_QUERY",
        );

        const overflowId = await handleBff(
          makeBffRequest("admin/providers/9223372036854775808"),
          "admin/providers/9223372036854775808",
          makeDeps(),
        );
        assert.equal(overflowId.status, 404);

        const unknownAdminRoute = await handleBff(
          makeBffRequest("admin/unknown-resource"),
          "admin/unknown-resource",
          makeDeps(),
        );
        assert.equal(unknownAdminRoute.status, 404);

        assert.equal(calls.length, 0);

        const statOk = await handleBff(
          makeBffRequest("admin/statistics"),
          "admin/statistics",
          makeDeps(),
        );
        assert.equal(statOk.status, 200);
        assert.deepEqual(await statOk.json(), SAMPLE_STATISTICS);
        assert.equal(calls.length, 1);
      },
    );
  });

  it("matches PawFlow-API from/to date-time range conversion exactly on mixed YYYY-MM-DD and +07:00 inputs", async () => {
    await withMockedBffEnv(
      () =>
        Response.json(
          {
            items: [SAMPLE_ACTIVITY_LOG],
            pagination: { limit: 50, offset: 0, total: 1 },
          },
          { status: 200 },
        ),
      async (calls) => {
        // 2026-10-01 = 00:00:00Z = 07:00:00+07:00, which is AFTER 00:30:00+07:00 (2026-09-30T17:30:00Z)
        const invertedMixed = await handleBff(
          makeBffRequest("admin/activity-logs", {
            query: `from=2026-10-01&to=${encodeURIComponent("2026-10-01T00:30:00+07:00")}`,
          }),
          "admin/activity-logs",
          makeDeps(),
        );
        assert.equal(invertedMixed.status, 400);
        assert.equal(
          ((await invertedMixed.json()) as { code: string }).code,
          "INVALID_DATE_RANGE",
        );

        const invertedJustBefore7 = await handleBff(
          makeBffRequest("admin/activity-logs", {
            query: `from=2026-10-01&to=${encodeURIComponent("2026-10-01T06:59:59+07:00")}`,
          }),
          "admin/activity-logs",
          makeDeps(),
        );
        assert.equal(invertedJustBefore7.status, 400);
        assert.equal(
          ((await invertedJustBefore7.json()) as { code: string }).code,
          "INVALID_DATE_RANGE",
        );

        // Inverted across Z vs +07:00: 12:00+07:00 (05:00Z) > 04:59:59Z
        const invertedCrossZone = await handleBff(
          makeBffRequest("admin/activity-logs", {
            query: `from=${encodeURIComponent("2026-10-01T12:00:00+07:00")}&to=2026-10-01T04:59:59Z`,
          }),
          "admin/activity-logs",
          makeDeps(),
        );
        assert.equal(invertedCrossZone.status, 400);
        assert.equal(
          ((await invertedCrossZone.json()) as { code: string }).code,
          "INVALID_DATE_RANGE",
        );

        // Malformed calendar dates -> 400 INVALID_QUERY
        for (const badDate of [
          "2026-02-30",
          "2027-02-29T10:00:00Z",
          "2026-10-01T10:00:00+15:00",
          "2026-10-01 10:00:00",
          "yesterday",
        ]) {
          const badRes = await handleBff(
            makeBffRequest("admin/activity-logs", {
              query: `from=${encodeURIComponent(badDate)}`,
            }),
            "admin/activity-logs",
            makeDeps(),
          );
          assert.equal(badRes.status, 400);
          assert.equal(
            ((await badRes.json()) as { code: string }).code,
            "INVALID_QUERY",
          );
        }
        assert.equal(calls.length, 0);

        // Valid mixed: 00:30+07:00 (2026-09-30T17:30Z) <= 2026-10-01 (2026-10-01T00:00Z)
        const validMixedEarlier = await handleBff(
          makeBffRequest("admin/activity-logs", {
            query: `from=${encodeURIComponent("2026-10-01T00:30:00+07:00")}&to=2026-10-01`,
          }),
          "admin/activity-logs",
          makeDeps(),
        );
        assert.equal(validMixedEarlier.status, 200);
        // Verify URLSearchParams properly encoded '+' as '%2B'
        assert.match(calls[0].search, /from=2026-10-01T00%3A30%3A00%2B07%3A00/);

        // Valid exact instant equality: 2026-10-01 (00:00Z) === 2026-10-01T07:00:00+07:00 (00:00Z)
        const validExactEqual = await handleBff(
          makeBffRequest("admin/activity-logs", {
            query: `from=2026-10-01&to=${encodeURIComponent("2026-10-01T07:00:00+07:00")}`,
          }),
          "admin/activity-logs",
          makeDeps(),
        );
        assert.equal(validExactEqual.status, 200);

        // Valid cross-zone: 10:00+07:00 (03:00Z) <= 05:00Z
        const validCrossZone = await handleBff(
          makeBffRequest("admin/activity-logs", {
            query: `from=${encodeURIComponent("2026-10-01T10:00:00+07:00")}&to=2026-10-01T05:00:00Z&limit=25&offset=5&targetId=7&adminUserId=1`,
          }),
          "admin/activity-logs",
          makeDeps(),
        );
        assert.equal(validCrossZone.status, 200);
        assert.equal(calls.length, 3);
      },
    );
  });

  it("projects all 19 activity actions, preserves resilient ratingAvg (string|number|null), allows metadata:null, and strips secrets", async () => {
    const sampleByAction: Record<
      AdminActivityAction,
      { targetType: AdminActivityTargetType; metadata: Record<string, unknown> | null }
    > = {
      PROVIDER_APPROVED: {
        targetType: "PROVIDER",
        metadata: { fromStatus: "PENDING", toStatus: "APPROVED", requestId: "req-1", passwordHash: "LEAK" },
      },
      PROVIDER_REJECTED: {
        targetType: "PROVIDER",
        metadata: { fromStatus: "PENDING", toStatus: "REJECTED" },
      },
      PROVIDER_SUSPENDED: {
        targetType: "PROVIDER",
        metadata: { fromStatus: "APPROVED", toStatus: "SUSPENDED" },
      },
      PROVIDER_REACTIVATED: {
        targetType: "PROVIDER",
        metadata: { fromStatus: "SUSPENDED", toStatus: "APPROVED" },
      },
      REVIEW_HIDDEN: {
        targetType: "REVIEW",
        metadata: {
          fromVisible: true,
          toVisible: false,
          ratingCount: 3,
          ratingAvg: 4.5,
          requestId: "req-rev-1",
          secret: "LEAK",
        },
      },
      REVIEW_RESTORED: {
        targetType: "REVIEW",
        metadata: {
          fromVisible: false,
          toVisible: true,
          ratingCount: 0,
          ratingAvg: null,
        },
      },
      COMPLAINT_MARKED_IN_REVIEW: {
        targetType: "COMPLAINT",
        metadata: { fromStatus: "OPEN", toStatus: "IN_REVIEW", adminNoteChanged: true },
      },
      COMPLAINT_RESOLVED: {
        targetType: "COMPLAINT",
        metadata: { fromStatus: "IN_REVIEW", toStatus: "RESOLVED", adminNoteChanged: false },
      },
      COMPLAINT_REJECTED: {
        targetType: "COMPLAINT",
        metadata: { fromStatus: "IN_REVIEW", toStatus: "REJECTED", adminNoteChanged: true },
      },
      SERVICE_CATEGORY_CREATED: {
        targetType: "SERVICE_CATEGORY",
        metadata: { initialStatus: "ACTIVE" },
      },
      SERVICE_CATEGORY_UPDATED: {
        targetType: "SERVICE_CATEGORY",
        metadata: { changedFields: ["name", "description"] },
      },
      SERVICE_CATEGORY_ACTIVATED: {
        targetType: "SERVICE_CATEGORY",
        metadata: { fromStatus: "INACTIVE", toStatus: "ACTIVE" },
      },
      SERVICE_CATEGORY_DEACTIVATED: {
        targetType: "SERVICE_CATEGORY",
        metadata: { fromStatus: "ACTIVE", toStatus: "INACTIVE" },
      },
      PET_TYPE_CREATED: {
        targetType: "PET_TYPE",
        metadata: { initialStatus: "ACTIVE" },
      },
      PET_TYPE_UPDATED: {
        targetType: "PET_TYPE",
        metadata: { changedFields: ["name"] },
      },
      PET_TYPE_ACTIVATED: {
        targetType: "PET_TYPE",
        metadata: { fromStatus: "INACTIVE", toStatus: "ACTIVE" },
      },
      PET_TYPE_DEACTIVATED: {
        targetType: "PET_TYPE",
        metadata: { fromStatus: "ACTIVE", toStatus: "INACTIVE" },
      },
      USER_SUSPENDED: {
        targetType: "USER",
        metadata: {
          fromStatus: "ACTIVE",
          toStatus: "SUSPENDED",
          targetRole: "CUSTOMER",
          accessToken: "LEAK",
        },
      },
      USER_REACTIVATED: {
        targetType: "USER",
        metadata: null,
      },
    };

    const items = ADMIN_ACTIVITY_ACTIONS.map((action, index) => ({
      id: String(1000 + index),
      adminUserId: "1",
      action,
      targetType: sampleByAction[action].targetType,
      targetId: String(2000 + index),
      metadata: sampleByAction[action].metadata,
      createdAt: "2026-10-10T08:30:00.000Z",
      passwordHash: "MUST_NOT_LEAK",
    }));

    await withMockedBffEnv(
      (call) => {
        if (call.pathname.endsWith("/admin/providers/7")) {
          return Response.json({
            ...SAMPLE_PROVIDER,
            secretField: "LEAK",
            owner: {
              ...SAMPLE_PROVIDER.owner,
              passwordHash: "HASH_LEAK",
              refreshToken: "TOKEN_LEAK",
            },
          });
        }
        if (call.pathname.endsWith("/admin/users/42")) {
          return Response.json({
            ...SAMPLE_USER,
            passwordHash: "USER_HASH_LEAK",
          });
        }
        return Response.json({
          items,
          pagination: { limit: 50, offset: 0, total: items.length },
        });
      },
      async () => {
        const logsRes = await handleBff(
          makeBffRequest("admin/activity-logs"),
          "admin/activity-logs",
          makeDeps(),
        );
        assert.equal(logsRes.status, 200);
        const text = await logsRes.text();
        assert.equal(text.includes("LEAK"), false);
        assert.equal(text.includes("passwordHash"), false);
        assert.equal(text.includes("accessToken"), false);
        const decodedList = decodeAdminActivityLogList(JSON.parse(text));
        assert.equal(decodedList.items.length, 19);

        const reviewHidden = decodedList.items.find(
          (item) => item.action === "REVIEW_HIDDEN",
        );
        assert.equal(reviewHidden?.metadata?.ratingAvg, "4.50");
        assert.equal(reviewHidden?.metadata?.ratingCount, 3);

        const reviewRestored = decodedList.items.find(
          (item) => item.action === "REVIEW_RESTORED",
        );
        assert.equal(reviewRestored?.metadata?.ratingAvg, null);

        const userReactivated = decodedList.items.find(
          (item) => item.action === "USER_REACTIVATED",
        );
        assert.equal(userReactivated?.metadata, null);

        // Provider & user detail also strip secrets
        const provText = await (
          await handleBff(
            makeBffRequest("admin/providers/7"),
            "admin/providers/7",
            makeDeps(),
          )
        ).text();
        assert.equal(provText.includes("LEAK"), false);
        assert.equal(provText.includes("passwordHash"), false);

        const userText = await (
          await handleBff(
            makeBffRequest("admin/users/42"),
            "admin/users/42",
            makeDeps(),
          )
        ).text();
        assert.equal(userText.includes("LEAK"), false);
        assert.equal(userText.includes("passwordHash"), false);
      },
    );
  });

  it("maps adminErrorCode across 400/401/403/404/409/429/5xx without leaking raw English or 5xx strings", async () => {
    const cases: readonly {
      path: string;
      method: "GET" | "POST" | "PATCH";
      body?: string;
      upstreamStatus: number;
      upstreamBody: Record<string, unknown>;
      upstreamHeaders?: Record<string, string>;
      expectedCode: string;
      expectRevoke?: boolean;
    }[] = [
      {
        path: "admin/activity-logs",
        method: "GET",
        upstreamStatus: 400,
        upstreamBody: { message: "from must be before or equal to to" },
        expectedCode: "INVALID_DATE_RANGE",
      },
      {
        path: "admin/users/42",
        method: "GET",
        upstreamStatus: 401,
        upstreamBody: { message: "Unauthorized token expired" },
        expectedCode: "SESSION_ENDED",
        expectRevoke: true,
      },
      {
        path: "admin/statistics",
        method: "GET",
        upstreamStatus: 403,
        upstreamBody: {
          message: "You do not have permission to access this resource",
        },
        expectedCode: "FORBIDDEN_ROLE",
      },
      {
        path: "admin/providers/99",
        method: "GET",
        upstreamStatus: 404,
        upstreamBody: { message: "Provider not found" },
        expectedCode: "PROVIDER_NOT_FOUND",
      },
      {
        path: "admin/activity-logs/99",
        method: "GET",
        upstreamStatus: 404,
        upstreamBody: { message: "Admin activity log not found" },
        expectedCode: "ACTIVITY_LOG_NOT_FOUND",
      },
      {
        path: "admin/users/1/suspend",
        method: "PATCH",
        body: "{}",
        upstreamStatus: 409,
        upstreamBody: {
          message: "Administrators cannot suspend their own account",
        },
        expectedCode: "ADMIN_SELF_SUSPEND_FORBIDDEN",
      },
      {
        path: "admin/users/2/suspend",
        method: "PATCH",
        body: "{}",
        upstreamStatus: 409,
        upstreamBody: {
          message: "Administrator accounts cannot be suspended",
        },
        expectedCode: "ADMIN_TARGET_SUSPEND_FORBIDDEN",
      },
      {
        path: "admin/providers/7/approve",
        method: "PATCH",
        body: "{}",
        upstreamStatus: 409,
        upstreamBody: { message: "Provider must be PENDING to approve" },
        expectedCode: "PROVIDER_NOT_PENDING",
      },
      {
        path: "admin/service-categories",
        method: "POST",
        body: JSON.stringify({ name: "Grooming" }),
        upstreamStatus: 409,
        upstreamBody: { message: "Service category name already exists" },
        expectedCode: "SERVICE_CATEGORY_NAME_DUPLICATE",
      },
      {
        path: "admin/pet-types/5/deactivate",
        method: "PATCH",
        body: "{}",
        upstreamStatus: 409,
        upstreamBody: { message: "Pet type must be ACTIVE for this action" },
        expectedCode: "PET_TYPE_NOT_ACTIVE",
      },
      {
        path: "admin/users",
        method: "GET",
        upstreamStatus: 429,
        upstreamBody: { message: "Too Many Requests" },
        upstreamHeaders: { "Retry-After": "12" },
        expectedCode: "RATE_LIMITED",
      },
      {
        path: "admin/providers/7/suspend",
        method: "PATCH",
        body: "{}",
        upstreamStatus: 500,
        upstreamBody: { message: "Internal PostgreSQL deadlock secret trace" },
        expectedCode: "SERVER_ERROR",
      },
    ];

    for (const scenario of cases) {
      let revoked = false;
      await withMockedBffEnv(
        () =>
          Response.json(scenario.upstreamBody, {
            status: scenario.upstreamStatus,
            headers: scenario.upstreamHeaders,
          }),
        async () => {
          const res = await handleBff(
            makeBffRequest(scenario.path, {
              method: scenario.method,
              body: scenario.body,
            }),
            scenario.path,
            makeDeps({
              onRevoke: () => {
                revoked = true;
              },
            }),
          );
          assert.equal(res.status, scenario.upstreamStatus);
          const text = await res.text();
          assert.equal(text.includes("PostgreSQL"), false);
          assert.equal(text.includes("deadlock"), false);
          assert.equal(text.includes("Unauthorized token"), false);
          const parsed = JSON.parse(text) as {
            code: string | null;
            retryAfterSeconds?: number;
          };
          assert.equal(parsed.code, scenario.expectedCode);
          if (scenario.upstreamStatus === 429) {
            assert.equal(res.headers.get("retry-after"), "12");
            assert.equal(parsed.retryAfterSeconds, 12);
          }
          if (scenario.expectRevoke) {
            assert.equal(revoked, true);
          }
        },
      );
    }
  });
});

describe("queryKeys, cache invalidation (privateCache + publicCache) & typed Admin liveApi", () => {
  it("defines staff and admin queryKeys with freshness 0 and invalidates both privateCache and publicCache on master-data mutations", async () => {
    assert.equal(queryFreshness.staff, 0);
    assert.equal(queryFreshness.admin, 0);
    assert.deepEqual(queryKeys.staff.all(), ["v1", "staff"]);
    assert.deepEqual(queryKeys.staff.bookings(), ["v1", "staff", "bookings"]);
    assert.deepEqual(queryKeys.staff.bookingDetail("12"), [
      "v1",
      "staff",
      "bookings",
      "detail",
      "12",
    ]);
    assert.deepEqual(queryKeys.admin.statistics(), [
      "v1",
      "admin",
      "statistics",
    ]);
    assert.deepEqual(queryKeys.admin.providerDetail("7"), [
      "v1",
      "admin",
      "providers",
      "detail",
      "7",
    ]);
    assert.deepEqual(queryKeys.admin.userDetail("42"), [
      "v1",
      "admin",
      "users",
      "detail",
      "42",
    ]);
    assert.deepEqual(queryKeys.admin.activityLogDetail("501"), [
      "v1",
      "admin",
      "activity-logs",
      "detail",
      "501",
    ]);

    const priv = new QueryCache();
    priv.changeSession("admin:1");
    const pub = new QueryCache();
    pub.changeSession("public-catalog:live");

    // Seed caches with positive stale time to verify explicit invalidation
    priv.write(
      priv.ticket(queryKeys.admin.serviceCategories("ACTIVE")),
      [SAMPLE_CATEGORY],
      60_000,
    );
    priv.write(
      priv.ticket(queryKeys.admin.petTypes("ACTIVE")),
      [SAMPLE_PET_TYPE],
      60_000,
    );
    priv.write(priv.ticket(queryKeys.admin.activityLogs("limit=20")), {}, 60_000);
    pub.write(
      pub.ticket(["v1", "public-catalog", "live", "categories", "active"]),
      [{ id: "3", name: "Grooming" }],
      60_000,
    );
    pub.write(
      pub.ticket(["v1", "public-catalog", "live", "pet-types", "active"]),
      [{ id: "5", name: "Dog" }],
      60_000,
    );

    const calls: { path: string; method?: string; body?: unknown }[] = [];
    const mockBff: AdminBffRequester = async (path, options, decode) => {
      calls.push({ path, method: options?.method, body: options?.body });
      const raw = path.startsWith("/admin/service-categories")
        ? SAMPLE_CATEGORY
        : SAMPLE_PET_TYPE;
      return {
        status: options?.method === "POST" ? 201 : 200,
        headers: new Headers(),
        body: decode ? decode(raw) : raw,
      };
    };

    const api = createAdminWorkspaceApi({
      bffRequestImpl: mockBff,
      cache: priv,
      publicCache: pub,
    });

    await api.createAdminServiceCategory({
      name: "  Grooming  ",
      description: "   ",
    });
    assert.deepEqual(calls[0], {
      path: "/admin/service-categories",
      method: "POST",
      body: { name: "Grooming", description: null },
    });
    assert.equal(priv.read(queryKeys.admin.serviceCategories("ACTIVE")), undefined);
    assert.equal(priv.read(queryKeys.admin.activityLogs("limit=20")), undefined);
    assert.equal(
      pub.read(["v1", "public-catalog", "live", "categories", "active"]),
      undefined,
    );
    // Pet types unaffected by category mutation
    assert.ok(priv.read(queryKeys.admin.petTypes("ACTIVE")));
    assert.ok(pub.read(["v1", "public-catalog", "live", "pet-types", "active"]));

    await api.deactivateAdminPetType("5");
    assert.equal(priv.read(queryKeys.admin.petTypes("ACTIVE")), undefined);
    assert.equal(
      pub.read(["v1", "public-catalog", "live", "pet-types", "active"]),
      undefined,
    );
  });

  it("propagates AbortSignal cancellation and classifies uncertain 5xx/network mutation failures as outcome='unknown'", async () => {
    const controller = new AbortController();
    controller.abort();

    const api = createAdminWorkspaceApi({
      bffRequestImpl: async () => {
        throw new Error("Should not be called when already aborted");
      },
      cache: null,
    });

    await assert.rejects(
      () => api.getAdminStatistics({ signal: controller.signal }),
      { name: "AbortError" },
    );

    const failingApi = createAdminWorkspaceApi({
      bffRequestImpl: async () => {
        throw new ApiError("http", 503, "SERVER_ERROR");
      },
      cache: null,
    });

    await assert.rejects(
      () => failingApi.approveAdminProvider("7"),
      (err: unknown) => {
        assert.ok(err instanceof AdminWorkspaceApiError);
        assert.equal(err.code, "SERVER_ERROR");
        assert.equal(err.outcome, "unknown");
        assert.equal(err.shouldReconcile, true);
        return true;
      },
    );

    const queryErr = classifyAdminError(
      new ApiError("network"),
      "list-providers",
    );
    assert.equal(queryErr.outcome, "definite-failure");
    assert.equal(queryErr.shouldReconcile, false);
  });
});

describe("Runtime decoders, DTO validators, R3 reconcileMasterDataCreate & Vietnamese errors", () => {
  it("validates DTO inputs for service-categories, pet-types, and activity-logs identically to PawFlow-API", () => {
    assert.deepEqual(
      validateServiceCategoryInput({ name: "  Spa  ", description: "   " }, "create"),
      { ok: true, payload: { name: "Spa", description: null } },
    );
    assert.deepEqual(
      validateServiceCategoryInput({ name: "a".repeat(151) }, "create"),
      { ok: false, code: "INVALID_INPUT" },
    );
    assert.deepEqual(validateServiceCategoryInput({}, "update"), {
      ok: true,
      payload: {},
    });
    assert.deepEqual(
      validateServiceCategoryInput({ name: null }, "update"),
      { ok: false, code: "INVALID_INPUT" },
    );
    assert.deepEqual(
      validateServiceCategoryInput({ description: null }, "update"),
      { ok: true, payload: { description: null } },
    );

    assert.deepEqual(validatePetTypeInput({ name: "  Cat  " }, "create"), {
      ok: true,
      payload: { name: "Cat" },
    });
    assert.deepEqual(validatePetTypeInput({ name: "a".repeat(101) }, "create"), {
      ok: false,
      code: "INVALID_INPUT",
    });
    assert.deepEqual(validatePetTypeInput({}, "update"), {
      ok: true,
      payload: {},
    });
    assert.deepEqual(validatePetTypeInput({ name: null }, "update"), {
      ok: false,
      code: "INVALID_INPUT",
    });

    // Mixed YYYY-MM-DD and +07:00 date-time parity
    assert.equal(isValidAdminActivityDateTime("2026-10-01T00:30:00+07:00"), true);
    assert.equal(isValidAdminActivityDateTime("2026-02-30"), false);
    assert.ok(
      (parseAdminActivityDateTimeMs("2026-10-01") ?? 0) >
        (parseAdminActivityDateTimeMs("2026-10-01T00:30:00+07:00") ?? 0),
    );
    assert.deepEqual(
      buildAdminActivityLogsQueryString({
        from: "2026-10-01",
        to: "2026-10-01T00:30:00+07:00",
      }),
      { ok: false, code: "INVALID_DATE_RANGE" },
    );
    assert.deepEqual(
      buildAdminActivityLogsQueryString({
        from: "2026-10-01T00:30:00+07:00",
        to: "2026-10-01",
        limit: 50,
        offset: 0,
      }),
      {
        ok: true,
        wire: "from=2026-10-01T00%3A30%3A00%2B07%3A00&to=2026-10-01&limit=50&offset=0",
      },
    );
  });

  it("enforces strict runtime decoding and resilient metadata.ratingAvg parsing", () => {
    assert.deepEqual(decodeAdminStatistics(SAMPLE_STATISTICS), SAMPLE_STATISTICS);
    assert.throws(() =>
      decodeAdminStatistics({
        ...SAMPLE_STATISTICS,
        ratings: { total: -1 },
      }),
    );

    assert.equal(decodeAdminProvider(SAMPLE_PROVIDER, "7").id, "7");
    assert.throws(() => decodeAdminProvider(SAMPLE_PROVIDER, "8"));
    assert.throws(() =>
      decodeAdminProvider({ ...SAMPLE_PROVIDER, ratingAvg: "5.50" }),
    );
    assert.equal(decodeAdminUser(SAMPLE_USER, "42").id, "42");
    assert.equal(decodeAdminServiceCategory(SAMPLE_CATEGORY, "3").id, "3");
    assert.equal(decodeAdminPetType(SAMPLE_PET_TYPE, "5").id, "5");

    // REVIEW_HIDDEN accepts string, number, or null ratingAvg
    for (const [rawAvg, expectedAvg] of [
      ["4.25", "4.25"],
      [4.5, "4.50"],
      [0, "0.00"],
      [null, null],
    ] as const) {
      const decoded = decodeAdminActivityLog({
        ...SAMPLE_ACTIVITY_LOG,
        action: "REVIEW_HIDDEN",
        targetType: "REVIEW",
        metadata: {
          fromVisible: true,
          toVisible: false,
          ratingCount: 2,
          ratingAvg: rawAvg,
        },
      });
      assert.equal(decoded.metadata?.ratingAvg, expectedAvg);
    }
  });

  it("enforces observation-only reconcileMasterDataCreate (matches new ID + trimmed name, records descriptionMatches without hiding candidates, and returns no-candidate-observed when missing)", () => {
    const existing: AdminServiceCategory = {
      ...SAMPLE_CATEGORY,
      id: "10",
      name: "Grooming",
      description: "Bath",
    };
    const newlyCreated: AdminServiceCategory = {
      ...SAMPLE_CATEGORY,
      id: "11",
      name: "Dental Care",
      description: null,
    };
    const preSubmitIds = new Set(["10"]);

    // Found candidate service category with matching normalized description
    const foundCategory = reconcileMasterDataCreate(
      [existing, newlyCreated],
      preSubmitIds,
      "  Dental Care  ",
      "   ",
    );
    assert.deepEqual(foundCategory, {
      outcome: "candidate-observed",
      item: newlyCreated,
      candidates: [newlyCreated],
      descriptionMatches: true,
    });

    // Must NOT match a pre-existing ID in preSubmitIds
    const preExistingOnly = reconcileMasterDataCreate(
      [existing],
      preSubmitIds,
      "Grooming",
      "Bath",
    );
    assert.deepEqual(preExistingOnly, {
      outcome: "no-candidate-observed",
      item: null,
      candidates: [],
      descriptionMatches: null,
    });

    // Different description is STILL observed as a candidate with descriptionMatches=false
    const wrongDescription = reconcileMasterDataCreate(
      [existing, newlyCreated],
      preSubmitIds,
      "Dental Care",
      "Different description",
    );
    assert.deepEqual(wrongDescription, {
      outcome: "candidate-observed",
      item: newlyCreated,
      candidates: [newlyCreated],
      descriptionMatches: false,
    });

    // Not found on empty or unchanged list -> no-candidate-observed (never not-created!)
    const missingPetType = reconcileMasterDataCreate(
      [SAMPLE_PET_TYPE],
      new Set(["5"]),
      "Rabbit",
    );
    assert.deepEqual(missingPetType, {
      outcome: "no-candidate-observed",
      item: null,
      candidates: [],
      descriptionMatches: null,
    });

    // Status & update reconcilers
    assert.equal(
      reconcileAdminStatusMutation("APPROVED", "PENDING", "APPROVED"),
      "target-observed",
    );
    assert.equal(
      reconcileAdminStatusMutation("PENDING", "PENDING", "APPROVED"),
      "source-observed",
    );
    assert.equal(
      reconcileAdminStatusMutation("REJECTED", "PENDING", "APPROVED"),
      "other-observed",
    );
    assert.equal(
      reconcileAdminStatusMutation(null, "PENDING", "APPROVED"),
      "not-found",
    );

    assert.equal(
      reconcileMasterDataUpdate(
        newlyCreated,
        {
          name: "  Dental Care ",
          description: "  ",
        },
        { name: "Old Name", description: "Old desc" },
      ),
      "target-observed",
    );
    assert.equal(
      reconcileMasterDataUpdate(
        { ...newlyCreated, name: "Old Name", description: "Old desc" },
        { name: "Dental Care", description: null },
        { name: "Old Name", description: "Old desc" },
      ),
      "source-observed",
    );
    assert.equal(
      reconcileMasterDataUpdate(
        { ...newlyCreated, name: "Dental Care", description: "Old desc" },
        { name: "Dental Care", description: null },
        { name: "Old Name", description: "Old desc" },
      ),
      "other-observed",
    );
    // Intended-fields scoping: updating only description ignores unrelated name changes
    assert.equal(
      reconcileMasterDataUpdate(
        { ...newlyCreated, name: "Renamed By Other", description: null },
        { description: null },
        { name: "Old Name", description: "Old desc" },
      ),
      "target-observed",
    );
    assert.equal(
      reconcileMasterDataUpdate(
        { ...newlyCreated, name: "Renamed By Other", description: "Old desc" },
        { description: null },
        { name: "Old Name", description: "Old desc" },
      ),
      "source-observed",
    );
    assert.equal(
      reconcileMasterDataUpdate(
        { ...newlyCreated, name: "Old Name", description: "Third desc" },
        { description: null },
        { name: "Old Name", description: "Old desc" },
      ),
      "other-observed",
    );
    assert.equal(reconcileMasterDataUpdate(null, { name: "Other" }), "not-found");
  });

  it("provides localized Vietnamese messages for every AdminApiErrorCode without raw placeholders", () => {
    for (const code of ADMIN_API_ERROR_CODES) {
      const msg = getAdminErrorMessageByCode(code);
      assert.equal(typeof msg, "string");
      assert.ok(msg.trim().length > 0, `Empty message for ${code}`);
      assert.equal(msg.includes("{"), false, `Uninterpolated placeholder in ${code}`);
    }
    const rateMsg = getAdminErrorMessage(
      { code: "RATE_LIMITED", retryAfterSeconds: 15 },
      undefined,
    );
    assert.match(rateMsg, /15 giây/);
  });
});

describe("D1 Master-data create/update observation-only reconciliation", () => {
  it("D1-red: create helper observes matching new candidate without confirming POST as created", () => {
    const existing: AdminServiceCategory = {
      ...SAMPLE_CATEGORY,
      id: "10",
      name: "Grooming",
      description: "Bath",
    };
    const candidate: AdminServiceCategory = {
      ...SAMPLE_CATEGORY,
      id: "11",
      name: "Dental Care",
      description: "Bath",
    };
    const result = reconcileMasterDataCreate(
      [existing, candidate],
      new Set(["10"]),
      "  Dental Care  ",
      "Bath",
    );
    const outcome: string = result.outcome;
    assert.notEqual(
      outcome,
      "created",
      "GET observation must never confirm POST as created",
    );
    assert.equal(outcome, "candidate-observed");
    assert.deepEqual(result.item, candidate);
  });

  it("D1-red: create helper still observes candidate when description differs (observation only, never unlocks writes)", () => {
    const candidateDiffDesc: AdminServiceCategory = {
      ...SAMPLE_CATEGORY,
      id: "12",
      name: "Dental Care",
      description: "Changed by another admin",
    };
    const result = reconcileMasterDataCreate(
      [candidateDiffDesc],
      new Set(["10"]),
      "Dental Care",
      "Original description",
    );
    const outcome: string = result.outcome;
    assert.equal(
      outcome,
      "candidate-observed",
      "Different description must still register candidate observation rather than hiding it",
    );
    assert.deepEqual(result.item, candidateDiffDesc);
  });

  it("D1-red: update helper returns observation-only outcomes instead of applied/not-applied", () => {
    const item: AdminServiceCategory = {
      ...SAMPLE_CATEGORY,
      id: "11",
      name: "Dental Care",
      description: null,
    };
    const targetOutcome: string = reconcileMasterDataUpdate(item, {
      name: "  Dental Care ",
      description: "   ",
    });
    assert.notEqual(
      targetOutcome,
      "applied",
      "GET observation must never confirm PATCH as applied",
    );
    assert.equal(targetOutcome, "target-observed");

    const nonMatchingOutcome: string = reconcileMasterDataUpdate(item, {
      name: "Other Name",
    });
    assert.notEqual(
      nonMatchingOutcome,
      "not-applied",
      "GET observation must never confirm PATCH as not-applied",
    );
    assert.equal(nonMatchingOutcome, "other-observed");
    assert.equal(
      reconcileMasterDataUpdate(null, { name: "Other Name" }),
      "not-found",
    );
  });
});

describe("D2 Master-data Unicode code-point name validation (FE + BFF)", () => {
  it("D2-red (bug fix): accepts surrogate pairs at 150/100 code-point limits in FE validators without truncation", () => {
    const catAtLimit = `${"a".repeat(149)}🐾`; // 150 code points, 151 UTF-16 units
    const catAllSurrogates = "🐾".repeat(150); // 150 code points, 300 UTF-16 units
    const catSurrogateWithVS = `${"a".repeat(147)}🐾❤️`; // 147 + 1 + 2 = 150 code points, 151 UTF-16 units
    const petAtLimit = `${"a".repeat(99)}🐾`; // 100 code points, 101 UTF-16 units
    const petAllSurrogates = "🐾".repeat(100); // 100 code points, 200 UTF-16 units
    const petSurrogateWithVS = `${"a".repeat(97)}🐾❤️`; // 97 + 1 + 2 = 100 code points, 101 UTF-16 units

    for (const mode of ["create", "update"] as const) {
      for (const name of [catAtLimit, catAllSurrogates, catSurrogateWithVS]) {
        assert.deepEqual(
          validateServiceCategoryInput({ name: `  ${name}  ` }, mode),
          { ok: true, payload: { name } },
          `service-category ${mode} must accept 150-code-point name`,
        );
      }
      for (const name of [petAtLimit, petAllSurrogates, petSurrogateWithVS]) {
        assert.deepEqual(
          validatePetTypeInput({ name: `  ${name}  ` }, mode),
          { ok: true, payload: { name } },
          `pet-type ${mode} must accept 100-code-point name`,
        );
      }
    }
  });

  it("D2-red (bug fix): accepts surrogate pairs at 150/100 code-point limits in BFF create/update and forwards to upstream", async () => {
    const catAtLimit = `${"a".repeat(149)}🐾`;
    const petAtLimit = `${"a".repeat(99)}🐾`;
    const catSurrogateWithVS = `${"a".repeat(147)}🐾❤️`;
    const petSurrogateWithVS = `${"a".repeat(97)}🐾❤️`;

    const cases: readonly {
      path: string;
      method: "POST" | "PATCH";
      name: string;
      response: unknown;
    }[] = [
      {
        path: "admin/service-categories",
        method: "POST",
        name: `  ${catAtLimit}  `,
        response: { ...SAMPLE_CATEGORY, name: catAtLimit },
      },
      {
        path: "admin/service-categories/3",
        method: "PATCH",
        name: catSurrogateWithVS,
        response: { ...SAMPLE_CATEGORY, name: catSurrogateWithVS },
      },
      {
        path: "admin/pet-types",
        method: "POST",
        name: `  ${petAtLimit}  `,
        response: { ...SAMPLE_PET_TYPE, name: petAtLimit },
      },
      {
        path: "admin/pet-types/5",
        method: "PATCH",
        name: petSurrogateWithVS,
        response: { ...SAMPLE_PET_TYPE, name: petSurrogateWithVS },
      },
    ];

    for (const tc of cases) {
      await withMockedBffEnv(
        () =>
          Response.json(tc.response, {
            status: tc.method === "POST" ? 201 : 200,
          }),
        async (calls) => {
          const res = await handleBff(
            makeBffRequest(tc.path, {
              method: tc.method,
              body: JSON.stringify({ name: tc.name }),
            }),
            tc.path,
            makeDeps(),
          );
          assert.equal(
            res.status,
            tc.method === "POST" ? 201 : 200,
            `BFF ${tc.method} ${tc.path} must accept code-point valid name`,
          );
          assert.equal(calls.length, 1, "Valid BFF request must reach upstream");
          assert.equal(
            JSON.parse(calls[0].body ?? "{}").name,
            tc.name,
            "BFF must forward name without normalizing or truncating",
          );
        },
      );
    }
  });

  it("D2-regression (stricter rule & preservation): enforces code-point bounds on ASCII, Vietnamese, combining marks, surrogate overflow, variation selectors, and preserves exact trim/null/type rules", async () => {
    // 1. ASCII, precomposed Vietnamese, combining marks (preserved as-is without NFC/NFD)
    const nfcViCat = "ệ".repeat(150);
    const nfcViCatOver = "ệ".repeat(151);
    const combiningCatAt = `${"a".repeat(148)}e\u0301`; // 148 + 2 = 150 code points
    const combiningCatOver = `${"a".repeat(149)}e\u0301`; // 149 + 2 = 151 code points
    const vsCatAt = `${"a".repeat(148)}❤️`; // 148 + 2 = 150 code points
    const vsCatOver = `${"a".repeat(149)}❤️`; // 149 + 2 = 151 code points (stricter than class-validator DTO)
    const surrogateCatOver = `${"a".repeat(150)}🐾`; // 151 code points

    const nfcViPet = "ệ".repeat(100);
    const nfcViPetOver = "ệ".repeat(101);
    const combiningPetAt = `${"a".repeat(98)}e\u0301`; // 100 code points
    const combiningPetOver = `${"a".repeat(99)}e\u0301`; // 101 code points
    const vsPetAt = `${"a".repeat(98)}❤️`; // 100 code points
    const vsPetOver = `${"a".repeat(99)}❤️`; // 101 code points (stricter than class-validator DTO)
    const surrogatePetOver = `${"a".repeat(100)}🐾`; // 101 code points

    // Preserve exact code units (no NFC/NFD, no case folding, no diacritic/VS stripping)
    const mixedRaw = "  Chăm Sóc e\u0301 ❤️ 🐾  ";
    const catRes = validateServiceCategoryInput({ name: mixedRaw }, "create");
    assert.deepEqual(catRes, {
      ok: true,
      payload: { name: "Chăm Sóc e\u0301 ❤️ 🐾" },
    });

    for (const mode of ["create", "update"] as const) {
      for (const okName of [nfcViCat, combiningCatAt, vsCatAt]) {
        assert.deepEqual(validateServiceCategoryInput({ name: okName }, mode), {
          ok: true,
          payload: { name: okName },
        });
      }
      for (const badName of [
        nfcViCatOver,
        combiningCatOver,
        vsCatOver,
        surrogateCatOver,
        "   ",
        "",
      ]) {
        assert.deepEqual(validateServiceCategoryInput({ name: badName }, mode), {
          ok: false,
          code: "INVALID_INPUT",
        });
      }

      for (const okName of [nfcViPet, combiningPetAt, vsPetAt]) {
        assert.deepEqual(validatePetTypeInput({ name: okName }, mode), {
          ok: true,
          payload: { name: okName },
        });
      }
      for (const badName of [
        nfcViPetOver,
        combiningPetOver,
        vsPetOver,
        surrogatePetOver,
        "   ",
        "",
      ]) {
        assert.deepEqual(validatePetTypeInput({ name: badName }, mode), {
          ok: false,
          code: "INVALID_INPUT",
        });
      }
    }

    // Create vs update omitted/undefined/null/type rules
    assert.deepEqual(validateServiceCategoryInput({}, "create"), {
      ok: false,
      code: "INVALID_INPUT",
    });
    assert.deepEqual(validateServiceCategoryInput({ name: undefined }, "create"), {
      ok: false,
      code: "INVALID_INPUT",
    });
    assert.deepEqual(validateServiceCategoryInput({ name: null }, "create"), {
      ok: false,
      code: "INVALID_INPUT",
    });
    assert.deepEqual(validateServiceCategoryInput({ name: 123 }, "create"), {
      ok: false,
      code: "INVALID_INPUT",
    });
    assert.deepEqual(validateServiceCategoryInput({ name: undefined }, "update"), {
      ok: true,
      payload: {},
    });
    assert.deepEqual(validatePetTypeInput({}, "create"), {
      ok: false,
      code: "INVALID_INPUT",
    });
    assert.deepEqual(validatePetTypeInput({ name: undefined }, "update"), {
      ok: true,
      payload: {},
    });
    assert.deepEqual(validatePetTypeInput({ name: 42 }, "update"), {
      ok: false,
      code: "INVALID_INPUT",
    });

    // BFF stricter-rule & overflow rejection (never reaches upstream)
    await withMockedBffEnv(
      () => Response.json(SAMPLE_CATEGORY, { status: 200 }),
      async (calls) => {
        const bffRejects: readonly {
          path: string;
          method: "POST" | "PATCH";
          body: Record<string, unknown>;
        }[] = [
          { path: "admin/service-categories", method: "POST", body: { name: vsCatOver } },
          { path: "admin/service-categories/3", method: "PATCH", body: { name: vsCatOver } },
          { path: "admin/service-categories", method: "POST", body: { name: combiningCatOver } },
          { path: "admin/service-categories/3", method: "PATCH", body: { name: surrogateCatOver } },
          { path: "admin/pet-types", method: "POST", body: { name: vsPetOver } },
          { path: "admin/pet-types/5", method: "PATCH", body: { name: vsPetOver } },
          { path: "admin/pet-types", method: "POST", body: { name: combiningPetOver } },
          { path: "admin/pet-types/5", method: "PATCH", body: { name: surrogatePetOver } },
        ];
        for (const tc of bffRejects) {
          const res = await handleBff(
            makeBffRequest(tc.path, {
              method: tc.method,
              body: JSON.stringify(tc.body),
            }),
            tc.path,
            makeDeps(),
          );
          assert.equal(res.status, 400);
          assert.equal(((await res.json()) as { code: string }).code, "INVALID_INPUT");
        }
        assert.equal(calls.length, 0, "Rejected names must not hit upstream");

        // Variation selector at threshold succeeds and hits upstream
        const okRes = await handleBff(
          makeBffRequest("admin/pet-types", {
            method: "POST",
            body: JSON.stringify({ name: vsPetAt }),
          }),
          "admin/pet-types",
          makeDeps(),
        );
        assert.equal(okRes.status, 200);
        assert.equal(calls.length, 1);
      },
    );
  });
});

describe("Cluster 7B admin reviews & complaints BFF + client", () => {
  const SAMPLE_REVIEW = {
    id: "9007199254740993",
    bookingId: "5001",
    rating: 5,
    comment: "Dịch vụ chu đáo",
    providerResponse: "Cảm ơn bạn",
    respondedBy: { id: "30", fullName: "Chủ cơ sở" },
    respondedAt: "2026-12-07T09:00:00.000Z",
    isVisible: true,
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T09:00:00.000Z",
    booking: {
      id: "5001",
      customerId: "20",
      providerId: "7",
      serviceId: "12",
      status: "COMPLETED" as const,
    },
  };

  const SAMPLE_COMPLAINT = {
    id: "9007199254740994",
    bookingId: "5001",
    createdBy: "20",
    reason: "Dịch vụ chậm 30 phút",
    status: "OPEN" as const,
    adminNote: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: "2026-12-07T09:30:00.000Z",
    updatedAt: "2026-12-07T09:30:00.000Z",
  };

  it("validates decoders, complaint note input, and review visibility reconciliation", () => {
    assert.equal(decodeAdminReview(SAMPLE_REVIEW).id, SAMPLE_REVIEW.id);
    assert.throws(() => decodeAdminReview({ ...SAMPLE_REVIEW, rating: 6 }));
    assert.equal(decodeAdminComplaint(SAMPLE_COMPLAINT).id, SAMPLE_COMPLAINT.id);
    assert.throws(() =>
      decodeAdminComplaint({ ...SAMPLE_COMPLAINT, status: "CLOSED" }),
    );
    assert.deepEqual(validateAdminComplaintActionInput({}), {
      ok: true,
      payload: {},
    });
    assert.deepEqual(validateAdminComplaintActionInput({ adminNote: "  OK  " }), {
      ok: true,
      payload: { adminNote: "OK" },
    });
    assert.deepEqual(validateAdminComplaintActionInput({ adminNote: "   " }), {
      ok: true,
      payload: { adminNote: null },
    });
    assert.deepEqual(
      validateAdminComplaintActionInput({ adminNote: "bad\u0000" }),
      { ok: false, code: "INVALID_INPUT" },
    );

    assert.equal(reconcileAdminReviewVisibility(false, true, false), "target-observed");
    assert.equal(reconcileAdminReviewVisibility(true, true, false), "source-observed");
    assert.equal(reconcileAdminReviewVisibility(null, true, false), "not-found");
  });

  it("handles all 9 admin reviews & complaints BFF routes with strict validation, projection, and error sanitization", async () => {
    await withMockedBffEnv(
      (call) => {
        if (call.pathname.endsWith("/admin/reviews")) {
          return Response.json([
            {
              ...SAMPLE_REVIEW,
              secretLeak: "STRIP_ME",
              respondedBy: { ...SAMPLE_REVIEW.respondedBy, passwordHash: "LEAK" },
            },
          ]);
        }
        if (call.pathname.endsWith(`/admin/reviews/${SAMPLE_REVIEW.id}/hide`)) {
          return Response.json({ ...SAMPLE_REVIEW, isVisible: false, secretLeak: "STRIP_ME" });
        }
        if (call.pathname.endsWith(`/admin/reviews/${SAMPLE_REVIEW.id}/restore`)) {
          return Response.json({ ...SAMPLE_REVIEW, isVisible: true, secretLeak: "STRIP_ME" });
        }
        if (call.pathname.endsWith(`/admin/reviews/${SAMPLE_REVIEW.id}`)) {
          return Response.json({ ...SAMPLE_REVIEW, secretLeak: "STRIP_ME" });
        }
        if (call.pathname.endsWith("/admin/complaints")) {
          return Response.json([{ ...SAMPLE_COMPLAINT, secretLeak: "STRIP_ME" }]);
        }
        if (call.pathname.endsWith(`/admin/complaints/${SAMPLE_COMPLAINT.id}/review`)) {
          return Response.json({
            ...SAMPLE_COMPLAINT,
            status: "IN_REVIEW",
            adminNote: "Đang kiểm tra",
            secretLeak: "STRIP_ME",
          });
        }
        if (call.pathname.endsWith(`/admin/complaints/${SAMPLE_COMPLAINT.id}/resolve`)) {
          return Response.json({
            ...SAMPLE_COMPLAINT,
            status: "RESOLVED",
            adminNote: "Đã xử lý",
            resolvedBy: "1",
            resolvedAt: "2026-12-07T11:00:00.000Z",
          });
        }
        if (call.pathname.endsWith(`/admin/complaints/${SAMPLE_COMPLAINT.id}/reject`)) {
          return Response.json({
            ...SAMPLE_COMPLAINT,
            status: "REJECTED",
            adminNote: "Không đủ cơ sở",
            resolvedBy: "1",
            resolvedAt: "2026-12-07T11:00:00.000Z",
          });
        }
        if (call.pathname.endsWith(`/admin/complaints/${SAMPLE_COMPLAINT.id}`)) {
          return Response.json({ ...SAMPLE_COMPLAINT, secretLeak: "STRIP_ME" });
        }
        throw new Error(`Unexpected upstream ${call.method} ${call.pathname}`);
      },
      async (calls) => {
        // 1. Reviews list & detail + bodyless hide/restore
        const revList = await handleBff(makeBffRequest("admin/reviews"), "admin/reviews", makeDeps());
        assert.equal(revList.status, 200);
        assert.equal(revList.headers.get("cache-control"), "private, no-store, max-age=0");
        assert.equal(revList.headers.get("vary"), "Cookie");
        const revListText = await revList.text();
        assert.equal(revListText.includes("STRIP_ME"), false);
        assert.equal(revListText.includes("passwordHash"), false);

        const revDetail = await handleBff(
          makeBffRequest(`admin/reviews/${SAMPLE_REVIEW.id}`),
          `admin/reviews/${SAMPLE_REVIEW.id}`,
          makeDeps(),
        );
        assert.equal(revDetail.status, 200);

        // Hide accepts bodyless PATCH and rejects non-empty body
        const hideOk = await handleBff(
          makeBffRequest(`admin/reviews/${SAMPLE_REVIEW.id}/hide`, { method: "PATCH" }),
          `admin/reviews/${SAMPLE_REVIEW.id}/hide`,
          makeDeps(),
        );
        assert.equal(hideOk.status, 200);
        assert.equal((await hideOk.json()).isVisible, false);

        const hideBadBody = await handleBff(
          makeBffRequest(`admin/reviews/${SAMPLE_REVIEW.id}/hide`, {
            method: "PATCH",
            body: JSON.stringify({ reason: "not allowed" }),
          }),
          `admin/reviews/${SAMPLE_REVIEW.id}/hide`,
          makeDeps(),
        );
        assert.equal(hideBadBody.status, 400);

        const restoreOk = await handleBff(
          makeBffRequest(`admin/reviews/${SAMPLE_REVIEW.id}/restore`, {
            method: "PATCH",
            body: "{}",
          }),
          `admin/reviews/${SAMPLE_REVIEW.id}/restore`,
          makeDeps(),
        );
        assert.equal(restoreOk.status, 200);
        assert.equal((await restoreOk.json()).isVisible, true);

        // 2. Complaints list + status query + detail + review/resolve/reject
        const badStatus = await handleBff(
          makeBffRequest("admin/complaints", { query: "status=CLOSED" }),
          "admin/complaints",
          makeDeps(),
        );
        assert.equal(badStatus.status, 400);
        assert.equal((await badStatus.json()).code, "INVALID_QUERY");

        const compList = await handleBff(
          makeBffRequest("admin/complaints", { query: "status=OPEN" }),
          "admin/complaints",
          makeDeps(),
        );
        assert.equal(compList.status, 200);
        assert.equal((await compList.text()).includes("STRIP_ME"), false);

        const compDetail = await handleBff(
          makeBffRequest(`admin/complaints/${SAMPLE_COMPLAINT.id}`),
          `admin/complaints/${SAMPLE_COMPLAINT.id}`,
          makeDeps(),
        );
        assert.equal(compDetail.status, 200);

        const reviewPatch = await handleBff(
          makeBffRequest(`admin/complaints/${SAMPLE_COMPLAINT.id}/review`, {
            method: "PATCH",
            body: JSON.stringify({ adminNote: "  Đang kiểm tra  " }),
          }),
          `admin/complaints/${SAMPLE_COMPLAINT.id}/review`,
          makeDeps(),
        );
        assert.equal(reviewPatch.status, 200);
        assert.equal((await reviewPatch.json()).status, "IN_REVIEW");

        const resolvePatch = await handleBff(
          makeBffRequest(`admin/complaints/${SAMPLE_COMPLAINT.id}/resolve`, {
            method: "PATCH",
            body: JSON.stringify({ adminNote: "Đã xử lý" }),
          }),
          `admin/complaints/${SAMPLE_COMPLAINT.id}/resolve`,
          makeDeps(),
        );
        assert.equal(resolvePatch.status, 200);
        assert.equal((await resolvePatch.json()).status, "RESOLVED");

        const rejectPatch = await handleBff(
          makeBffRequest(`admin/complaints/${SAMPLE_COMPLAINT.id}/reject`, {
            method: "PATCH",
          }),
          `admin/complaints/${SAMPLE_COMPLAINT.id}/reject`,
          makeDeps(),
        );
        assert.equal(rejectPatch.status, 200);
        assert.equal((await rejectPatch.json()).status, "REJECTED");

        // Reject NUL or unknown fields on complaint PATCH
        for (const badBody of [{ adminNote: "a\u0000b" }, { status: "RESOLVED" }]) {
          const badRes = await handleBff(
            makeBffRequest(`admin/complaints/${SAMPLE_COMPLAINT.id}/resolve`, {
              method: "PATCH",
              body: JSON.stringify(badBody),
            }),
            `admin/complaints/${SAMPLE_COMPLAINT.id}/resolve`,
            makeDeps(),
          );
          assert.equal(badRes.status, 400);
        }
        assert.equal(calls.length, 9);
      },
    );

    // Sanitized error codes
    const errorMapCases = [
      { path: `admin/reviews/${SAMPLE_REVIEW.id}`, method: "GET" as const, status: 404, msg: "Review not found", code: "REVIEW_NOT_FOUND" },
      { path: `admin/reviews/${SAMPLE_REVIEW.id}/hide`, method: "PATCH" as const, status: 409, msg: "Review is already hidden", code: "REVIEW_ALREADY_HIDDEN" },
      { path: `admin/reviews/${SAMPLE_REVIEW.id}/restore`, method: "PATCH" as const, status: 409, msg: "Review is already visible", code: "REVIEW_ALREADY_VISIBLE" },
      { path: `admin/complaints/${SAMPLE_COMPLAINT.id}`, method: "GET" as const, status: 404, msg: "Complaint not found", code: "COMPLAINT_NOT_FOUND" },
      { path: `admin/complaints/${SAMPLE_COMPLAINT.id}/review`, method: "PATCH" as const, status: 409, msg: "Complaint must be OPEN for this action", code: "COMPLAINT_NOT_OPEN" },
      { path: `admin/complaints/${SAMPLE_COMPLAINT.id}/resolve`, method: "PATCH" as const, status: 409, msg: "Complaint must be IN_REVIEW for this action", code: "COMPLAINT_NOT_IN_REVIEW" },
    ];
    for (const tc of errorMapCases) {
      await withMockedBffEnv(
        () => Response.json({ message: tc.msg }, { status: tc.status }),
        async () => {
          const res = await handleBff(
            makeBffRequest(tc.path, { method: tc.method }),
            tc.path,
            makeDeps(),
          );
          assert.equal(res.status, tc.status);
          const raw = await res.text();
          assert.equal(raw.includes(tc.msg), false);
          assert.equal((JSON.parse(raw) as { code: string }).code, tc.code);
        },
      );
    }

    // Public cache invalidation on hideAdminReview / restoreAdminReview
    const invalidatedPublic: string[] = [];
    const publicCache = new QueryCache();
    const origInvalidate = publicCache.invalidate.bind(publicCache);
    publicCache.invalidate = (prefix) => {
      invalidatedPublic.push(JSON.stringify(prefix));
      origInvalidate(prefix);
    };
    const api = createAdminWorkspaceApi({
      cache: null,
      publicCache,
      bffRequestImpl: async (_path, _options, decode) => {
        const raw = { ...SAMPLE_REVIEW, isVisible: false };
        return { status: 200, body: decode ? decode(raw) : raw, headers: new Headers() };
      },
    });
    await api.hideAdminReview(SAMPLE_REVIEW.id);
    for (const prefix of PUBLIC_REVIEW_CACHE_PREFIXES) {
      assert.ok(invalidatedPublic.includes(JSON.stringify(prefix)));
    }
  });
});
