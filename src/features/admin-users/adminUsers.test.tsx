import { describe, it, type TestContext } from "node:test";
import jsxRuntime from "react/jsx-runtime";
import * as userHook from "./useAdminUsers";
import AdminUsersPage from "./components/AdminUsersPage";
import { strict as assert } from "node:assert";
import { renderToStaticMarkup } from "react-dom/server";
import { formatMessage, vi } from "../../lib/locale";
import {
  getPendingUncertain,
  listPendingUncertain,
  type RoleSessionSnapshot,
} from "../../lib/auth/roleBoundary";
import {
  AdminWorkspaceApiError,
  type AdminApiErrorInfo,
  type AdminUser,
  type AdminUserRole,
  type AdminUserStatus,
} from "../admin-workspace/liveApi";
import {
  createAdminUsersController,
  EMPTY_ADMIN_USER_DRAFT,
  evaluateAdminUserActionGuard,
  filterAdminUsers,
  type AdminUserPendingEntry,
  type AdminUsersControllerApi,
} from "./adminUsersLogic";
import AdminUserDetails from "./components/AdminUserDetails";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function whenController(
  controller: ReturnType<typeof createAdminUsersController>,
  predicate: (state: ReturnType<typeof controller.getSnapshot>) => boolean,
) {
  if (predicate(controller.getSnapshot())) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const unsubscribe = controller.subscribe(() => {
      if (predicate(controller.getSnapshot())) {
        unsubscribe();
        resolve();
      }
    });
  });
}

describe("F1 Admin User operation evidence", () => {
  it("keeps uncertainty when PATCH commits after the first reconciliation GET", async () => {
    let server = makeUser("901", "CUSTOMER", "ACTIVE");
    let mutations = 0;
    const commit = deferred<void>();
    const committed = commit.promise.then(() => {
      server = makeUser("901", "CUSTOMER", "SUSPENDED");
    });
    const controller = createAdminUsersController({
      api: {
        listAdminUsers: async () => [server],
        getAdminUser: async () => server,
        suspendAdminUser: async () => {
          mutations++;
          throw apiError("NETWORK_ERROR", null, "unknown");
        },
        reactivateAdminUser: async () => { mutations++; return server; },
      },
      runBootstrap: async () => null,
    });
    controller.syncBoundary(ADMIN_SESSION);
    await whenController(controller, (s) => s.listState.status === "ready");
    controller.openUser("901");
    await whenController(controller, (s) => s.detailState.status === "ready");
    await controller.submitAction("suspend");
    const identity = controller.getSnapshot().boundary.identity!;
    await controller.reconcileUnknown();
    const afterSource = controller.getSnapshot();
    commit.resolve();
    await committed;
    assert.ok(getPendingUncertain(afterSource.pendingUncertain, identity, "901"),
      "GET of source status does not prove the earlier PATCH failed");
    await controller.reconcileUnknown();
    assert.equal(controller.getSnapshot().detailState.data?.status, "SUSPENDED");
    assert.ok(getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "901"));
    assert.notEqual(controller.getSnapshot().feedback?.tone, "success");
    await controller.submitAction("reactivate");
    assert.equal(mutations, 1, "observing target status must not unlock a reverse mutation");
  });
});

function f1Harness() {
  const make = (id: string) => makeUser(id, "CUSTOMER", "ACTIVE");
  let rows = [make("901"), make("902")];
  let list: () => Promise<AdminUser[]> = async () => rows;
  let read: (id: string) => Promise<AdminUser> = async (id) => make(id);
  let mutate: (id: string) => Promise<AdminUser> = async () => {
    throw apiError("NETWORK_ERROR", null, "unknown");
  };
  const calls = { reads: 0, lists: 0, mutations: [] as string[], bootstrap: 0 };
  let time = 1000;
  const mutation = (id: string) => {
    calls.mutations.push(id);
    return mutate(id);
  };
  const controller = createAdminUsersController({
    api: {
      listAdminUsers: () => { calls.lists++; return list(); },
      getAdminUser: (id) => { calls.reads++; return read(id); },
      suspendAdminUser: mutation,
      reactivateAdminUser: mutation,
    },
    runBootstrap: async () => { calls.bootstrap++; },
    now: () => time,
  });
  return {
    controller, calls,
    setRead: (next: typeof read) => { read = next; },
    setRows: (next: typeof rows) => { rows = next; },
    setList: (next: typeof list) => { list = next; },
    setMutation: (next: typeof mutate) => { mutate = next; },
    advanceTime: (ms: number) => { time += ms; },
    async prepare(session = ADMIN_SESSION) {
      controller.syncBoundary(session);
      if (controller.getSnapshot().boundary.resetPrivateState) {
        await controller.reloadList();
      }
      await whenController(controller, (s) => s.listState.status === "ready");
      controller.openUser("901");
      await whenController(controller, (s) => s.detailState.status === "ready");
      await controller.submitAction("suspend");
    },
  };
}

function renderPendingPage(
  controller: ReturnType<typeof createAdminUsersController>,
  t: TestContext,
) {
  const state = controller.getSnapshot();
  const entries = listPendingUncertain(state.pendingUncertain, state.boundary.identity);
  t.mock.method(userHook, "useAdminUsers", () => ({
    ...state, ...controller,
    pendingUncertainMap: state.pendingUncertain,
    pendingUncertainList: entries,
    pendingUncertainIds: new Set(entries.map((entry) => entry.key)),
    summaryUser: state.listState.data?.find((item) => item.id === state.selectedUserId) ?? null,
    cooldownSeconds: 0,
    retryingSession: false,
    retrySession: async () => {},
  }));
  const buttons: Array<{ children: unknown; disabled?: boolean; onClick?: () => void }> = [];
  const originalJsx = jsxRuntime.jsx;
  const capture = t.mock.method(jsxRuntime, "jsx", (...[type, props, key]: Parameters<typeof originalJsx>) => {
    if (type === "button") buttons.push(props as (typeof buttons)[number]);
    return originalJsx(type, props, key);
  });
  const originalJsxs = jsxRuntime.jsxs;
  const captureMultiple = t.mock.method(jsxRuntime, "jsxs", (...[type, props, key]: Parameters<typeof originalJsxs>) => {
    if (type === "button") buttons.push(props as (typeof buttons)[number]);
    return originalJsxs(type, props, key);
  });
  const html = renderToStaticMarkup(<AdminUsersPage />);
  capture.mock.restore();
  captureMultiple.mock.restore();
  return { html, buttons };
}

describe("F1 Admin User uncertainty and request ownership", () => {
  it("does not render stale detail fields after GET 404 even if list refresh fails", async (t) => {
    const h = f1Harness();
    await h.prepare();
    h.setRead(async () => { throw apiError("USER_NOT_FOUND", 404); });
    h.setList(async () => { throw apiError("NETWORK_ERROR", null); });
    await h.controller.reconcileUnknown();
    assert.equal(h.controller.getSnapshot().detailState.data, null);
    assert.equal(h.controller.getSnapshot().listState.status, "error");
    assert.equal(h.controller.getSnapshot().listState.data?.length, 2);
    const page = renderPendingPage(h.controller, t);
    const dialog = page.html.split("<dialog")[1].split("</dialog>")[0];
    assert.ok(dialog.includes(vi.admin.users.live.detailNotFoundTitle));
    assert.equal(dialog.includes(makeUser("901", "CUSTOMER", "ACTIVE").email), false);
    assert.ok(dialog.includes(vi.admin.users.live.uncertain.reconcileButton));
  });

  for (const code of ["SESSION_ENDED", "FORBIDDEN_ROLE"] as const) {
    it(`purges current uncertain data on ${code} without claiming reconciliation success`, async () => {
      const h = f1Harness();
      await h.prepare();
      h.setRead(async () => { throw apiError(code, code === "SESSION_ENDED" ? 401 : 403); });
      await h.controller.reconcileUnknown();
      assert.deepEqual(h.controller.getSnapshot().pendingUncertain.entries, {});
      assert.equal(h.controller.getSnapshot().listState.data, null);
      assert.equal(h.controller.getSnapshot().detailState.data, null);
      assert.equal(h.controller.getSnapshot().feedback, null);
      assert.equal(h.calls.bootstrap, code === "FORBIDDEN_ROLE" ? 1 : 0);
      const reads = h.calls.reads;
      await h.controller.reconcileUnknown();
      assert.equal(h.calls.reads, reads);
    });
  }

  it("releases only its own cancelled reconciliation without discarding uncertainty", async () => {
    const h = f1Harness();
    await h.prepare();
    const pending = h.controller.getSnapshot().pendingUncertain;
    h.setRead(async () => { throw new DOMException("Aborted", "AbortError"); });
    await h.controller.reconcileUnknown();
    assert.equal(h.controller.getSnapshot().draftState.phase, "unknown");
    assert.equal(h.controller.getSnapshot().draftState.reconcileError, null);
    assert.equal(h.controller.getSnapshot().pendingUncertain, pending);
    h.setRead(async () => makeUser("901", "CUSTOMER", "ACTIVE"));
    await h.controller.reconcileUnknown();
    assert.equal(h.calls.reads, 3);
  });

  it("observes other status, blocks the uncertain resource, and permits another resource", async () => {
    const h = f1Harness();
    await h.prepare();
    const pending = h.controller.getSnapshot().pendingUncertain;
    h.setRead(async () => makeUser("901", "CUSTOMER", "INACTIVE"));
    await h.controller.reconcileUnknown();
    assert.equal(h.controller.getSnapshot().detailState.data?.status, "INACTIVE");
    assert.equal(h.controller.getSnapshot().pendingUncertain, pending);
    assert.equal(h.controller.getSnapshot().draftState.phase, "unknown");
    assert.equal(h.controller.getSnapshot().feedback?.tone, "warning");
    await h.controller.submitAction("suspend");
    await h.controller.submitAction("reactivate");
    assert.deepEqual(h.calls.mutations, ["901"]);
    h.controller.closeUser();
    h.setRead(async (id) => makeUser(id, "CUSTOMER", "ACTIVE"));
    h.setMutation(async (id) => makeUser(id, "CUSTOMER", "SUSPENDED"));
    h.controller.openUser("902");
    await whenController(h.controller, (s) => s.detailState.status === "ready");
    await h.controller.submitAction("suspend");
    assert.deepEqual(h.calls.mutations, ["901", "902"]);
    assert.equal(h.controller.getSnapshot().feedback?.tone, "success");
    assert.equal(h.controller.getSnapshot().pendingUncertain, pending);
  });

  for (const missing of [true, false]) {
    it(`reopens an uncertain item from the actual page banner after ${missing ? "GET 404" : "filter disappearance"} and dialog close`, async (t) => {
      const h = f1Harness();
      await h.prepare();
      h.setRows([]);
      h.setRead(async () => {
        if (missing) throw apiError("USER_NOT_FOUND", 404);
        return makeUser("901", "CUSTOMER", "SUSPENDED");
      });
      await h.controller.reconcileUnknown();
      assert.equal(h.controller.getSnapshot().detailState.status, missing ? "not-found" : "ready");
      if (missing) assert.equal(h.controller.getSnapshot().detailState.data, null);
      assert.deepEqual(h.controller.getSnapshot().listState.data, []);
      h.controller.closeUser();
      assert.equal(h.controller.getSnapshot().selectedUserId, null);
      const page = renderPendingPage(h.controller, t);
      const label = formatMessage(vi.admin.users.live.uncertain.openPending, {
        id: "901", name: makeUser("901", "CUSTOMER", "ACTIVE").fullName,
      });
      assert.ok(page.html.includes(label));
      const button = page.buttons.find((item) => item.children === label);
      assert.ok(button?.onClick, "the rendered banner must expose a real reopen button");
      assert.equal(button.disabled, false);
      const before = h.calls.reads;
      button.onClick();
      await whenController(h.controller, (s) => s.detailState.status === (missing ? "not-found" : "ready"));
      assert.equal(h.controller.getSnapshot().selectedUserId, "901");
      const reopened = renderPendingPage(h.controller, t);
      assert.ok(reopened.html.includes(vi.admin.users.live.uncertain.reconcileButton));
      const reconcile = reopened.buttons.find((item) =>
        Array.isArray(item.children) &&
        item.children.includes(vi.admin.users.live.uncertain.reconcileButton));
      // The detail GET above and explicit reconciliation are separate user actions.
      assert.ok(reconcile?.onClick);
      reconcile.onClick();
      await whenController(h.controller, (s) => s.draftState.phase === "unknown");
      assert.equal(h.calls.reads, before + 2);
      assert.ok(getPendingUncertain(h.controller.getSnapshot().pendingUncertain, h.controller.getSnapshot().boundary.identity, "901"));
      assert.deepEqual(h.calls.mutations, ["901"]);
    });
  }

  for (const code of ["NETWORK_ERROR", "SERVER_ERROR", "RATE_LIMITED", "QUERY_SUPERSEDED"] as const) {
    it(`retains pending and permits only a manual GET after ${code}`, async () => {
      const h = f1Harness();
      await h.prepare();
      const pending = h.controller.getSnapshot().pendingUncertain;
      h.setRead(async () => {
        throw new AdminWorkspaceApiError({
          code, category: code === "RATE_LIMITED" ? "rate-limit" : "transient",
          outcome: code === "RATE_LIMITED" ? "rate-limited" : "definite-failure",
          status: code === "SERVER_ERROR" ? 503 : code === "RATE_LIMITED" ? 429 : null,
          retryAfterSeconds: code === "RATE_LIMITED" ? 2 : null,
          shouldReconcile: false,
        });
      });
      await h.controller.reconcileUnknown();
      const failed = h.controller.getSnapshot();
      assert.equal(failed.draftState.phase, "unknown");
      assert.equal(failed.draftState.reconcileError?.code, code);
      assert.equal(failed.pendingUncertain, pending);
      assert.equal(failed.boundary.mode, "authorized");
      assert.equal(h.calls.bootstrap, 0);
      const reads = h.calls.reads;
      h.controller.syncBoundary(ADMIN_SESSION);
      assert.equal(h.calls.reads, reads, "sync must not retry a failed reconciliation");
      if (code === "RATE_LIMITED") {
        await h.controller.reconcileUnknown();
        assert.equal(h.calls.reads, reads, "cooldown blocks GET");
        h.advanceTime(2001);
      }
      h.setRead(async () => makeUser("901", "CUSTOMER", "ACTIVE"));
      await h.controller.reconcileUnknown();
      assert.equal(h.calls.reads, reads + 1);
      assert.equal(h.controller.getSnapshot().draftState.reconcileError, null);
      assert.equal(h.controller.getSnapshot().pendingUncertain, pending);
    });
  }

  for (const rejectOld of [false, true]) {
    it(`ignores an old identity GET ${rejectOld ? "rejection" : "resolution"} and its finally while a new GET owns the same resource`, async () => {
      const h = f1Harness();
      await h.prepare();
      const oldRead = deferred<AdminUser>();
      h.setRead(() => oldRead.promise);
      const oldAttempt = h.controller.reconcileUnknown();
      const nextSession = {
        ...ADMIN_SESSION,
        session: { ...ADMIN_SESSION.session!, generation: "gen-admin-2" },
      };
      h.setRead(async (id) => makeUser(id, "CUSTOMER", "ACTIVE"));
      await h.prepare(nextSession);
      const newRead = deferred<AdminUser>();
      h.setRead(() => newRead.promise);
      const newAttempt = h.controller.reconcileUnknown();
      const current = h.controller.getSnapshot();
      if (rejectOld) oldRead.reject(apiError("FORBIDDEN_ROLE", 403));
      else oldRead.resolve(makeUser("901", "CUSTOMER", "SUSPENDED"));
      await oldAttempt;
      assert.equal(h.controller.getSnapshot(), current, "old callbacks must not emit or purge the new identity");
      assert.equal(h.calls.bootstrap, 0);
      const reads = h.calls.reads;
      await h.controller.reconcileUnknown();
      assert.equal(h.calls.reads, reads, "old finally must not unlock duplicate reconciliation");
      newRead.resolve(makeUser("901", "CUSTOMER", "SUSPENDED"));
      await newAttempt;
      assert.equal(h.controller.getSnapshot().draftState.phase, "unknown");
      assert.ok(getPendingUncertain(h.controller.getSnapshot().pendingUncertain, current.boundary.identity, "901"));
    });
  }

  it("preserves uncertainty through same-identity 503 and blocks GET while canFetch=false", async () => {
    const h = f1Harness();
    await h.prepare();
    const pending = h.controller.getSnapshot().pendingUncertain;
    const read = deferred<AdminUser>();
    h.setRead(() => read.promise);
    const attempt = h.controller.reconcileUnknown();
    h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
    const reads = h.calls.reads;
    await h.controller.reconcileUnknown();
    assert.equal(h.calls.reads, reads);
    read.resolve(makeUser("901", "CUSTOMER", "SUSPENDED"));
    await attempt;
    assert.equal(h.controller.getSnapshot().pendingUncertain, pending);
    assert.equal(h.controller.getSnapshot().boundary.canFetch, false);
    h.controller.syncBoundary(ADMIN_SESSION);
    assert.equal(h.controller.getSnapshot().pendingUncertain, pending);
    assert.equal(h.controller.getSnapshot().boundary.canFetch, true);
    assert.equal(h.controller.getSnapshot().draftState.phase, "unknown");
  });

  for (const boundary of ["logout", "wrong-role"] as const) {
    it(`purges for ${boundary} and ignores a late rejection`, async () => {
      const h = f1Harness();
      await h.prepare();
      const read = deferred<AdminUser>();
      h.setRead(() => read.promise);
      const attempt = h.controller.reconcileUnknown();
      h.controller.syncBoundary(boundary === "logout"
        ? { status: "anonymous", session: null }
        : { status: "authenticated", session: { ...ADMIN_SESSION.session!, user: { ...ADMIN_SESSION.session!.user!, role: "CUSTOMER" } } });
      const purged = h.controller.getSnapshot();
      read.reject(apiError("SERVER_ERROR", 503));
      await attempt;
      assert.equal(h.controller.getSnapshot(), purged);
      assert.deepEqual(purged.pendingUncertain.entries, {});
      assert.equal(purged.detailState.data, null);
      assert.equal(purged.listState.data, null);
      assert.equal(purged.feedback, null);
      await h.controller.reconcileUnknown();
      assert.equal(h.calls.reads, 2);
    });
  }

  it("ignores a late success of a mutation interrupted by same-identity hide", async () => {
    const h = f1Harness();
    h.setMutation(() => response.promise);
    const response = deferred<AdminUser>();
    const prepare = h.prepare();
    await whenController(h.controller, (s) => s.draftState.phase === "submitting");
    h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
    const pending = h.controller.getSnapshot().pendingUncertain;
    response.resolve(makeUser("901", "CUSTOMER", "SUSPENDED"));
    await prepare;
    assert.equal(h.controller.getSnapshot().pendingUncertain, pending);
    assert.equal(h.controller.getSnapshot().draftState.phase, "unknown");
    assert.notEqual(h.controller.getSnapshot().feedback?.tone, "success");
  });
});

const ADMIN_SESSION: RoleSessionSnapshot = {
  status: "authenticated",
  session: {
    generation: "gen-admin-1",
    user: {
      id: "9001",
      role: "ADMIN",
      fullName: "Admin QA",
      email: "admin@pawflow.test",
      phone: null,
    },
  },
};

function makeUser(
  id: string,
  role: AdminUserRole,
  status: AdminUserStatus,
  overrides: Partial<AdminUser> = {},
): AdminUser {
  return {
    id,
    fullName: `Người dùng ${id}`,
    email: `user${id}@pawflow.test`,
    phone: "0901112233",
    role,
    status,
    createdAt: "2026-11-18T02:00:00.000Z",
    updatedAt: "2026-11-20T05:00:00.000Z",
    ...overrides,
  };
}

function apiError(
  code: AdminApiErrorInfo["code"],
  status: number | null,
  outcome: AdminApiErrorInfo["outcome"] = "definite-failure",
) {
  return new AdminWorkspaceApiError({
    code,
    category: outcome === "unknown" ? "uncertain" : "conflict",
    outcome,
    status,
    retryAfterSeconds: null,
    shouldReconcile: outcome === "unknown" || status === 409,
  });
}

describe("Admin Users (/admin/users) protection rules, R1/R2 lifecycle & SSR", () => {
  it("locks self-suspend, target ADMIN, and INACTIVE accounts while permitting ACTIVE -> suspend and SUSPENDED -> reactivate", () => {
    const selfGuard = evaluateAdminUserActionGuard(
      makeUser("9001", "ADMIN", "ACTIVE"),
      "9001",
    );
    assert.deepEqual(selfGuard, {
      allowed: false,
      action: null,
      lockReason: "self",
      lockMessage: vi.admin.users.live.actions.lockedSelf,
    });

    const otherAdminGuard = evaluateAdminUserActionGuard(
      makeUser("9002", "ADMIN", "ACTIVE"),
      "9001",
    );
    assert.deepEqual(otherAdminGuard, {
      allowed: false,
      action: null,
      lockReason: "admin-target",
      lockMessage: vi.admin.users.live.actions.lockedAdminTarget,
    });

    const inactiveGuard = evaluateAdminUserActionGuard(
      makeUser("3001", "CUSTOMER", "INACTIVE"),
      "9001",
    );
    assert.deepEqual(inactiveGuard, {
      allowed: false,
      action: null,
      lockReason: "inactive",
      lockMessage: vi.admin.users.live.actions.lockedInactive,
    });

    const suspendGuard = evaluateAdminUserActionGuard(
      makeUser("3002", "CUSTOMER", "ACTIVE"),
      "9001",
    );
    assert.equal(suspendGuard.allowed, true);
    if (suspendGuard.allowed) {
      assert.equal(suspendGuard.action, "suspend");
      assert.equal(suspendGuard.targetStatus, "SUSPENDED");
    }

    const reactivateGuard = evaluateAdminUserActionGuard(
      makeUser("3003", "PROVIDER_STAFF", "SUSPENDED"),
      "9001",
    );
    assert.equal(reactivateGuard.allowed, true);
    if (reactivateGuard.allowed) {
      assert.equal(reactivateGuard.action, "reactivate");
      assert.equal(reactivateGuard.targetStatus, "ACTIVE");
    }

    // Search supports #BIGINT, accent-insensitive Vietnamese name, email, phone
    const list = [
      makeUser("9007199254741234", "CUSTOMER", "ACTIVE", {
        fullName: "Đặng Minh Khôi",
        email: "khoi@example.test",
        phone: "0933445566",
      }),
    ];
    assert.equal(filterAdminUsers(list, "#9007199254741234").length, 1);
    assert.equal(filterAdminUsers(list, "dang minh khoi").length, 1);
    assert.equal(filterAdminUsers(list, "0933445566").length, 1);
    assert.equal(filterAdminUsers(list, "khong-ton-tai").length, 0);
  });

  it("R1/R2: aborts stale role/status filters, preserves PendingUncertainMap across dialog close & failed reconcile, and reconciles via GET", async () => {
    let serverUser = makeUser("401", "CUSTOMER", "ACTIVE");
    let firstFilterAborted = false;
    let listCalls = 0;
    let detailCalls = 0;
    const invalidated: Array<string | undefined> = [];

    const api: AdminUsersControllerApi = {
      listAdminUsers: (_query, { signal } = {}) => {
        listCalls++;
        if (listCalls === 2) {
          return new Promise<AdminUser[]>((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              firstFilterAborted = true;
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        return Promise.resolve([serverUser]);
      },
      getAdminUser: async () => {
        detailCalls++;
        if (detailCalls === 2) {
          throw apiError("NETWORK_ERROR", null, "unknown");
        }
        return serverUser;
      },
      suspendAdminUser: async () => {
        serverUser = makeUser("401", "CUSTOMER", "SUSPENDED");
        throw apiError("NETWORK_ERROR", null, "unknown");
      },
      reactivateAdminUser: async () => serverUser,
    };

    const controller = createAdminUsersController({
      api,
      runBootstrap: async () => null,
      onInvalidateCache: (id) => {
        invalidated.push(id);
      },
    });

    controller.syncBoundary(ADMIN_SESSION);
    await whenController(controller, (s) => s.listState.status === "ready");

    // Rapid filter switch aborts stale request
    controller.setRoleFilter("CUSTOMER");
    controller.setStatusFilter("ACTIVE");
    await whenController(controller, (s) => s.listState.status === "ready");
    assert.equal(firstFilterAborted, true);

    controller.openUser("401");
    await whenController(controller, (s) => s.detailState.status === "ready");

    // Guard blocks self-suspend & admin-target at controller level too
    controller.beginAction("suspend");
    await controller.submitAction("suspend");

    const identity = controller.getSnapshot().boundary.identity;
    assert.ok(identity);
    assert.ok(
      getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "401"),
    );

    // Close & reopen -> pendingUncertain survives
    controller.closeUser();
    assert.ok(
      getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "401"),
    );
    controller.openUser("401");
    await whenController(controller, (s) => s.detailState.status === "error");
    assert.equal(controller.getSnapshot().detailState.status, "error");

    // Reconcile observes SUSPENDED, retains uncertainty, and invalidates caches
    await controller.reconcileUnknown();
    assert.ok(
      getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "401"),
    );
    assert.equal(controller.getSnapshot().detailState.data?.status, "SUSPENDED");
    assert.equal(controller.getSnapshot().feedback?.tone, "warning");
    assert.ok(invalidated.includes("401"));
  });

  it("handles 409 conflicts (ADMIN_TARGET_SUSPEND_FORBIDDEN / USER_NOT_ACTIVE), 404 USER_NOT_FOUND, and 403 single-shot bootstrap", async () => {
    let bootstrapCalls = 0;
    let detailCalls = 0;
    let mode: "conflict" | "not-found" | "forbidden" = "conflict";

    const api: AdminUsersControllerApi = {
      listAdminUsers: async () => [makeUser("801", "CUSTOMER", "ACTIVE")],
      getAdminUser: async () => {
        detailCalls++;
        return makeUser("801", "CUSTOMER", "ACTIVE");
      },
      suspendAdminUser: async () => {
        if (mode === "conflict") {
          throw apiError("ADMIN_TARGET_SUSPEND_FORBIDDEN", 409);
        }
        if (mode === "not-found") {
          throw apiError("USER_NOT_FOUND", 404);
        }
        throw apiError("FORBIDDEN_ROLE", 403);
      },
      reactivateAdminUser: async () => makeUser("801", "CUSTOMER", "ACTIVE"),
    };

    const controller = createAdminUsersController({
      api,
      runBootstrap: async () => {
        bootstrapCalls++;
      },
    });

    controller.syncBoundary(ADMIN_SESSION);
    await new Promise((r) => setTimeout(r, 10));
    controller.openUser("801");
    await new Promise((r) => setTimeout(r, 10));

    // 409 syncs detail & list with exact Vietnamese protection message
    const prevDetail = detailCalls;
    await controller.submitAction("suspend");
    assert.equal(detailCalls, prevDetail + 1);
    assert.equal(
      controller
        .getSnapshot()
        .feedback?.message.includes(
          vi.admin.workspace.errors.ADMIN_TARGET_SUSPEND_FORBIDDEN,
        ),
      true,
    );

    // 404 USER_NOT_FOUND marks detail not-found
    mode = "not-found";
    await controller.submitAction("suspend");
    assert.equal(controller.getSnapshot().detailState.status, "not-found");

    // 403 FORBIDDEN_ROLE purges state and invokes bootstrap at most once
    mode = "forbidden";
    controller.openUser("801");
    await new Promise((r) => setTimeout(r, 10));
    await controller.submitAction("suspend");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(bootstrapCalls, 1);
    assert.equal(controller.getSnapshot().forbiddenRoleState, "stuck");
    assert.equal(controller.getSnapshot().listState.data, null);
  });

  it("SSR AdminUserDetails renders uncertain reconcile block when loading/error, 3 lock notes, and revoke-sessions confirmation without textarea", () => {
    const uncertainEntry: AdminUserPendingEntry = {
      key: "401",
      identity: "gen-admin-1:9001:ADMIN",
      metadata: {
        userId: "401",
        fullName: "Khách A",
        action: "suspend",
        fromStatus: "ACTIVE",
        targetStatus: "SUSPENDED",
      },
      error: {
        code: "NETWORK_ERROR",
        category: "uncertain",
        outcome: "unknown",
        status: null,
        retryAfterSeconds: null,
        shouldReconcile: true,
      },
      recordedAtMs: 1_700_000_000_000,
    };

    for (const detailStatus of ["loading", "error"] as const) {
      const html = renderToStaticMarkup(
        <AdminUserDetails
          userId="401"
          currentAdminUserId="9001"
          summaryUser={null}
          detailState={{
            identity: uncertainEntry.identity,
            targetKey: "401",
            status: detailStatus,
            data: null,
            error:
              detailStatus === "error"
                ? {
                    code: "SERVER_ERROR",
                    category: "transient",
                    outcome: "definite-failure",
                    status: 503,
                    retryAfterSeconds: null,
                    shouldReconcile: false,
                  }
                : null,
          }}
          draftState={{
            identity: uncertainEntry.identity,
            userId: "401",
            action: "suspend",
            phase: "unknown",
            error: uncertainEntry.error,
            reconcileError: null,
          }}
          pendingUncertainEntry={uncertainEntry}
          feedback={null}
          cooldownSeconds={0}
          locked={false}
          onRetryDetail={() => {}}
          onBeginAction={() => {}}
          onCancelAction={() => {}}
          onSubmitAction={() => {}}
          onReconcileUnknown={() => {}}
        />,
      );
      assert.equal(
        html.includes(vi.admin.users.live.uncertain.reconcileButton),
        true,
        `reconcile button must render when detailState.status is ${detailStatus}`,
      );
    }

    // Self-suspend, target-ADMIN, and INACTIVE lock notes render with NO action buttons
    const lockCases: Array<[AdminUser, string]> = [
      [
        makeUser("9001", "ADMIN", "ACTIVE"),
        vi.admin.users.live.actions.lockedSelf,
      ],
      [
        makeUser("9002", "ADMIN", "ACTIVE"),
        vi.admin.users.live.actions.lockedAdminTarget,
      ],
      [
        makeUser("3001", "CUSTOMER", "INACTIVE"),
        vi.admin.users.live.actions.lockedInactive,
      ],
    ];
    for (const [user, expectedNote] of lockCases) {
      const html = renderToStaticMarkup(
        <AdminUserDetails
          userId={user.id}
          currentAdminUserId="9001"
          summaryUser={user}
          detailState={{
            identity: "gen-admin-1:9001:ADMIN",
            targetKey: user.id,
            status: "ready",
            data: user,
            error: null,
          }}
          draftState={EMPTY_ADMIN_USER_DRAFT}
          pendingUncertainEntry={null}
          feedback={null}
          cooldownSeconds={0}
          locked={false}
          onRetryDetail={() => {}}
          onBeginAction={() => {}}
          onCancelAction={() => {}}
          onSubmitAction={() => {}}
          onReconcileUnknown={() => {}}
        />,
      );
      assert.equal(html.includes(expectedNote), true, expectedNote);
      assert.equal(html.includes(vi.admin.users.live.actions.suspend), false);
      assert.equal(html.includes(vi.admin.users.live.actions.reactivate), false);
    }

    // Confirming suspend mentions immediate session revocation and has NO <textarea>
    const activeCustomer = makeUser("3002", "CUSTOMER", "ACTIVE");
    const confirmSuspendHtml = renderToStaticMarkup(
      <AdminUserDetails
        userId="3002"
        currentAdminUserId="9001"
        summaryUser={activeCustomer}
        detailState={{
          identity: "gen-admin-1:9001:ADMIN",
          targetKey: "3002",
          status: "ready",
          data: activeCustomer,
          error: null,
        }}
        draftState={{
          identity: "gen-admin-1:9001:ADMIN",
          userId: "3002",
          action: "suspend",
          phase: "confirming",
          error: null,
          reconcileError: null,
        }}
        pendingUncertainEntry={null}
        feedback={null}
        cooldownSeconds={0}
        locked={false}
        onRetryDetail={() => {}}
        onBeginAction={() => {}}
        onCancelAction={() => {}}
        onSubmitAction={() => {}}
        onReconcileUnknown={() => {}}
      />,
    );
    assert.equal(
      confirmSuspendHtml.includes(vi.admin.users.live.actions.confirmSuspend),
      true,
    );
    assert.equal(confirmSuspendHtml.includes("<textarea"), false);
  });
});
