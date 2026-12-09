import { describe, it, type TestContext } from "node:test";
import jsxRuntime from "react/jsx-runtime";
import * as providerHook from "./useAdminProviders";
import AdminProvidersPage from "./components/AdminProvidersPage";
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
  type AdminProvider,
  type AdminProviderApprovalStatus,
} from "../admin-workspace/liveApi";
import {
  createAdminProvidersController,
  EMPTY_ADMIN_PROVIDER_DRAFT,
  filterAdminProviders,
  formatAdminProviderRating,
  getAdminProviderActions,
  parseAdminProviderStatusFilter,
  type AdminProviderPendingEntry,
  type AdminProvidersControllerApi,
} from "./adminProvidersLogic";
import AdminProviderDetails from "./components/AdminProviderDetails";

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
  controller: ReturnType<typeof createAdminProvidersController>,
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

describe("F1 Admin Provider operation evidence", () => {
  it("keeps uncertainty when PATCH commits after the first reconciliation GET", async () => {
    let server = makeProvider("901", "PENDING");
    let mutations = 0;
    const commit = deferred<void>();
    const committed = commit.promise.then(() => {
      server = makeProvider("901", "APPROVED");
    });
    const controller = createAdminProvidersController({
      api: {
        listAdminProviders: async () => [server],
        getAdminProvider: async () => server,
        approveAdminProvider: async () => {
          mutations++;
          throw apiError("NETWORK_ERROR", null, "unknown");
        },
        rejectAdminProvider: async () => server,
        suspendAdminProvider: async () => { mutations++; return server; },
        reactivateAdminProvider: async () => server,
      },
      runBootstrap: async () => null,
    });
    controller.syncBoundary(ADMIN_SESSION);
    await whenController(controller, (s) => s.listState.status === "ready");
    controller.openProvider("901");
    await whenController(controller, (s) => s.detailState.status === "ready");
    await controller.submitAction("approve");
    const identity = controller.getSnapshot().boundary.identity!;
    await controller.reconcileUnknown();
    const afterSource = controller.getSnapshot();
    commit.resolve();
    await committed;
    assert.ok(getPendingUncertain(afterSource.pendingUncertain, identity, "901"),
      "GET of source status does not prove the earlier PATCH failed");
    await controller.reconcileUnknown();
    assert.equal(controller.getSnapshot().detailState.data?.approvalStatus, "APPROVED");
    assert.ok(getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "901"));
    assert.notEqual(controller.getSnapshot().feedback?.tone, "success");
    await controller.submitAction("suspend");
    assert.equal(mutations, 1, "observing target status must not unlock a reverse mutation");
  });
});

function f1Harness() {
  const make = (id: string) => makeProvider(id, "PENDING");
  let rows = [make("901"), make("902")];
  let list: () => Promise<AdminProvider[]> = async () => rows;
  let read: (id: string) => Promise<AdminProvider> = async (id) => make(id);
  let mutate: (id: string) => Promise<AdminProvider> = async () => {
    throw apiError("NETWORK_ERROR", null, "unknown");
  };
  const calls = { reads: 0, lists: 0, mutations: [] as string[], bootstrap: 0 };
  let time = 1000;
  const mutation = (id: string) => {
    calls.mutations.push(id);
    return mutate(id);
  };
  const controller = createAdminProvidersController({
    api: {
      listAdminProviders: () => { calls.lists++; return list(); },
      getAdminProvider: (id) => { calls.reads++; return read(id); },
      approveAdminProvider: mutation,
      rejectAdminProvider: mutation,
      suspendAdminProvider: mutation,
      reactivateAdminProvider: mutation,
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
      controller.openProvider("901");
      await whenController(controller, (s) => s.detailState.status === "ready");
      await controller.submitAction("approve");
    },
  };
}

function renderPendingPage(
  controller: ReturnType<typeof createAdminProvidersController>,
  t: TestContext,
) {
  const state = controller.getSnapshot();
  const entries = listPendingUncertain(state.pendingUncertain, state.boundary.identity);
  t.mock.method(providerHook, "useAdminProviders", () => ({
    ...state, ...controller,
    pendingUncertainMap: state.pendingUncertain,
    pendingUncertainList: entries,
    pendingUncertainIds: new Set(entries.map((entry) => entry.key)),
    summaryProvider: state.listState.data?.find((item) => item.id === state.selectedProviderId) ?? null,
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
  const html = renderToStaticMarkup(<AdminProvidersPage />);
  capture.mock.restore();
  captureMultiple.mock.restore();
  return { html, buttons };
}

describe("F1 Admin Provider uncertainty and request ownership", () => {
  it("does not render stale detail fields after GET 404 even if list refresh fails", async (t) => {
    const h = f1Harness();
    await h.prepare();
    h.setRead(async () => { throw apiError("PROVIDER_NOT_FOUND", 404); });
    h.setList(async () => { throw apiError("NETWORK_ERROR", null); });
    await h.controller.reconcileUnknown();
    assert.equal(h.controller.getSnapshot().detailState.data, null);
    assert.equal(h.controller.getSnapshot().listState.status, "error");
    assert.equal(h.controller.getSnapshot().listState.data?.length, 2);
    const page = renderPendingPage(h.controller, t);
    const dialog = page.html.split("<dialog")[1].split("</dialog>")[0];
    assert.ok(dialog.includes(vi.admin.providers.live.detailNotFoundTitle));
    assert.equal(dialog.includes(makeProvider("901", "PENDING").address), false);
    assert.ok(dialog.includes(vi.admin.providers.live.uncertain.reconcileButton));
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
    h.setRead(async () => makeProvider("901", "PENDING"));
    await h.controller.reconcileUnknown();
    assert.equal(h.calls.reads, 3);
  });

  it("observes other status, blocks the uncertain resource, and permits another resource", async () => {
    const h = f1Harness();
    await h.prepare();
    const pending = h.controller.getSnapshot().pendingUncertain;
    h.setRead(async () => makeProvider("901", "REJECTED"));
    await h.controller.reconcileUnknown();
    assert.equal(h.controller.getSnapshot().detailState.data?.approvalStatus, "REJECTED");
    assert.equal(h.controller.getSnapshot().pendingUncertain, pending);
    assert.equal(h.controller.getSnapshot().draftState.phase, "unknown");
    assert.equal(h.controller.getSnapshot().feedback?.tone, "warning");
    await h.controller.submitAction("approve");
    await h.controller.submitAction("suspend");
    assert.deepEqual(h.calls.mutations, ["901"]);
    h.controller.closeProvider();
    h.setRead(async (id) => makeProvider(id, "PENDING"));
    h.setMutation(async (id) => makeProvider(id, "APPROVED"));
    h.controller.openProvider("902");
    await whenController(h.controller, (s) => s.detailState.status === "ready");
    await h.controller.submitAction("approve");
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
        if (missing) throw apiError("PROVIDER_NOT_FOUND", 404);
        return makeProvider("901", "APPROVED");
      });
      await h.controller.reconcileUnknown();
      assert.equal(h.controller.getSnapshot().detailState.status, missing ? "not-found" : "ready");
      if (missing) assert.equal(h.controller.getSnapshot().detailState.data, null);
      assert.deepEqual(h.controller.getSnapshot().listState.data, []);
      h.controller.closeProvider();
      assert.equal(h.controller.getSnapshot().selectedProviderId, null);
      const page = renderPendingPage(h.controller, t);
      const label = formatMessage(vi.admin.providers.live.uncertain.openPending, {
        id: "901", name: makeProvider("901", "PENDING").businessName,
      });
      assert.ok(page.html.includes(label));
      const button = page.buttons.find((item) => item.children === label);
      assert.ok(button?.onClick, "the rendered banner must expose a real reopen button");
      assert.equal(button.disabled, false);
      const before = h.calls.reads;
      button.onClick();
      await whenController(h.controller, (s) => s.detailState.status === (missing ? "not-found" : "ready"));
      assert.equal(h.controller.getSnapshot().selectedProviderId, "901");
      const reopened = renderPendingPage(h.controller, t);
      assert.ok(reopened.html.includes(vi.admin.providers.live.uncertain.reconcileButton));
      const reconcile = reopened.buttons.find((item) =>
        Array.isArray(item.children) &&
        item.children.includes(vi.admin.providers.live.uncertain.reconcileButton));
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
      h.setRead(async () => makeProvider("901", "PENDING"));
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
      const oldRead = deferred<AdminProvider>();
      h.setRead(() => oldRead.promise);
      const oldAttempt = h.controller.reconcileUnknown();
      const nextSession = {
        ...ADMIN_SESSION,
        session: { ...ADMIN_SESSION.session!, generation: "gen-admin-2" },
      };
      h.setRead(async (id) => makeProvider(id, "PENDING"));
      await h.prepare(nextSession);
      const newRead = deferred<AdminProvider>();
      h.setRead(() => newRead.promise);
      const newAttempt = h.controller.reconcileUnknown();
      const current = h.controller.getSnapshot();
      if (rejectOld) oldRead.reject(apiError("FORBIDDEN_ROLE", 403));
      else oldRead.resolve(makeProvider("901", "APPROVED"));
      await oldAttempt;
      assert.equal(h.controller.getSnapshot(), current, "old callbacks must not emit or purge the new identity");
      assert.equal(h.calls.bootstrap, 0);
      const reads = h.calls.reads;
      await h.controller.reconcileUnknown();
      assert.equal(h.calls.reads, reads, "old finally must not unlock duplicate reconciliation");
      newRead.resolve(makeProvider("901", "APPROVED"));
      await newAttempt;
      assert.equal(h.controller.getSnapshot().draftState.phase, "unknown");
      assert.ok(getPendingUncertain(h.controller.getSnapshot().pendingUncertain, current.boundary.identity, "901"));
    });
  }

  it("preserves uncertainty through same-identity 503 and blocks GET while canFetch=false", async () => {
    const h = f1Harness();
    await h.prepare();
    const pending = h.controller.getSnapshot().pendingUncertain;
    const read = deferred<AdminProvider>();
    h.setRead(() => read.promise);
    const attempt = h.controller.reconcileUnknown();
    h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
    const reads = h.calls.reads;
    await h.controller.reconcileUnknown();
    assert.equal(h.calls.reads, reads);
    read.resolve(makeProvider("901", "APPROVED"));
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
      const read = deferred<AdminProvider>();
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
    const response = deferred<AdminProvider>();
    const prepare = h.prepare();
    await whenController(h.controller, (s) => s.draftState.phase === "submitting");
    h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
    const pending = h.controller.getSnapshot().pendingUncertain;
    response.resolve(makeProvider("901", "APPROVED"));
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

function makeProvider(
  id: string,
  approvalStatus: AdminProviderApprovalStatus,
  overrides: Partial<AdminProvider> = {},
): AdminProvider {
  return {
    id,
    businessName: `Cơ sở ${id}`,
    address: "12 Nguyễn Huệ, Quận 1, TP.HCM",
    phone: "0909123456",
    description: "Dịch vụ spa thú cưng",
    approvalStatus,
    ratingAvg: "4.75",
    ratingCount: 18,
    createdAt: "2026-11-20T03:00:00.000Z",
    updatedAt: "2026-11-22T08:00:00.000Z",
    owner: {
      id: "7001",
      fullName: "Lê Minh Quân",
      email: "quan@provider.test",
      phone: "0912345678",
      role: "PROVIDER_OWNER",
      status: "ACTIVE",
    },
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

describe("Admin Providers (/admin/providers) logic, R1/R2 lifecycle & SSR", () => {
  it("enforces exact 4-status action matrix, exact string rating formatting, and Vietnamese/BIGINT search", () => {
    assert.deepEqual(
      getAdminProviderActions("PENDING").map((a) => a.action),
      ["approve", "reject"],
    );
    assert.deepEqual(
      getAdminProviderActions("APPROVED").map((a) => a.action),
      ["suspend"],
    );
    assert.deepEqual(
      getAdminProviderActions("SUSPENDED").map((a) => a.action),
      ["reactivate"],
    );
    assert.deepEqual(getAdminProviderActions("REJECTED"), []);

    assert.equal(
      formatAdminProviderRating("0.00", 0),
      vi.admin.providers.live.noRating,
    );
    assert.equal(
      formatAdminProviderRating("4.85", 12),
      "4.85 / 5 (12 lượt đánh giá)",
    );

    const rows = [
      makeProvider("9007199254740999", "PENDING", {
        businessName: "Mộc Pet Care",
        owner: {
          id: "7002",
          fullName: "Đỗ Thảo Vy",
          email: "vy@mocpet.test",
          phone: "0988777666",
          role: "PROVIDER_OWNER",
          status: "ACTIVE",
        },
      }),
    ];
    assert.equal(filterAdminProviders(rows, "#9007199254740999").length, 1);
    assert.equal(filterAdminProviders(rows, "do thao vy").length, 1);
    assert.equal(filterAdminProviders(rows, "0988777666").length, 1);
    assert.equal(filterAdminProviders(rows, "không khớp").length, 0);
  });

  it("R1/R2: preserves PendingUncertainMap across dialog close and failed network reconcile, retains uncertainty after observed GET", async () => {
    let serverProvider = makeProvider("501", "PENDING");
    let detailCall = 0;
    let invalidations: Array<string | undefined> = [];

    const api: AdminProvidersControllerApi = {
      listAdminProviders: async () => [serverProvider],
      getAdminProvider: async () => {
        detailCall++;
        if (detailCall === 2) {
          throw apiError("NETWORK_ERROR", null, "unknown");
        }
        return serverProvider;
      },
      approveAdminProvider: async () => {
        // Simulates server applying mutation while response times out (uncertain)
        serverProvider = makeProvider("501", "APPROVED");
        throw apiError("SERVER_ERROR", 504, "unknown");
      },
      rejectAdminProvider: async () => serverProvider,
      suspendAdminProvider: async () => serverProvider,
      reactivateAdminProvider: async () => serverProvider,
    };

    const controller = createAdminProvidersController({
      api,
      runBootstrap: async () => null,
      onInvalidateCache: (id) => {
        invalidations.push(id);
      },
    });

    controller.syncBoundary(ADMIN_SESSION);
    await whenController(controller, (s) => s.listState.status === "ready");

    controller.openProvider("501");
    await whenController(controller, (s) => s.detailState.status === "ready");
    assert.equal(detailCall, 1);

    controller.beginAction("approve");
    await controller.submitAction("approve");

    const identity = controller.getSnapshot().boundary.identity;
    assert.ok(identity);
    assert.ok(
      getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "501"),
      "uncertain mutation must be recorded in PendingUncertainMap",
    );
    assert.equal(controller.getSnapshot().draftState.phase, "unknown");

    // Closing & reopening dialog preserves pendingUncertain entry
    controller.closeProvider();
    assert.equal(controller.getSnapshot().selectedProviderId, null);
    assert.ok(
      getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "501"),
      "closing dialog must NEVER delete PendingUncertainMap entry",
    );

    controller.openProvider("501");
    assert.equal(controller.getSnapshot().draftState.phase, "unknown");
    await whenController(controller, (s) => s.detailState.status === "error");
    // Note: detailCall 2 failed with network error while opening detail
    assert.equal(controller.getSnapshot().detailState.status, "error");
    assert.ok(
      getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "501"),
    );

    // Reconcile GET observes APPROVED while uncertainty remains
    invalidations = [];
    await controller.reconcileUnknown();
    assert.ok(
      getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "501"),
    );
    assert.equal(controller.getSnapshot().detailState.data?.approvalStatus, "APPROVED");
    assert.equal(controller.getSnapshot().feedback?.tone, "warning");
    assert.ok(invalidations.includes("501"));
  });

  it("R1: aborts in-flight list/detail/mutation on same-identity 503 hide, promotes mutation to pendingUncertain, and auto-reloads on recovery", async () => {
    let listAborted = false;
    let mutationAborted = false;
    let listCalls = 0;

    const api: AdminProvidersControllerApi = {
      listAdminProviders: (_query, { signal } = {}) => {
        listCalls++;
        if (listCalls === 1) {
          return Promise.resolve([makeProvider("601", "PENDING")]);
        }
        if (listCalls === 2) {
          return new Promise<AdminProvider[]>((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              listAborted = true;
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        return Promise.resolve([makeProvider("601", "PENDING")]);
      },
      getAdminProvider: async () => makeProvider("601", "PENDING"),
      approveAdminProvider: (_id, { signal } = {}) =>
        new Promise<AdminProvider>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            mutationAborted = true;
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
      rejectAdminProvider: async () => makeProvider("601", "REJECTED"),
      suspendAdminProvider: async () => makeProvider("601", "SUSPENDED"),
      reactivateAdminProvider: async () => makeProvider("601", "APPROVED"),
    };

    const controller = createAdminProvidersController({
      api,
      runBootstrap: async () => null,
    });

    controller.syncBoundary(ADMIN_SESSION);
    await new Promise((r) => setTimeout(r, 10));

    // Change filter triggers listCall 2 (stays in-flight), open detail and start mutation
    controller.setStatusFilter("PENDING");
    controller.openProvider("601");
    await new Promise((r) => setTimeout(r, 10));
    const submitPromise = controller.submitAction("approve");

    // Same-identity 503 hide aborts both listCall 2 & in-flight mutation
    controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
    await submitPromise;

    assert.equal(listAborted, true);
    assert.equal(mutationAborted, true);
    const identity = controller.getSnapshot().boundary.identity;
    assert.ok(identity);
    assert.ok(
      getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "601"),
      "in-flight mutation aborted on same-identity 503 must promote to pendingUncertain",
    );

    // Recovery on same identity automatically reloads interrupted list (listCall 3)
    controller.syncBoundary(ADMIN_SESSION);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(listCalls, 3);
    assert.equal(controller.getSnapshot().listState.status, "ready");
    assert.ok(
      getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "601"),
    );

    // 401 / logout purges 100% of private state including pendingUncertain
    controller.syncBoundary({ status: "anonymous", session: null });
    assert.equal(controller.getSnapshot().listState.data, null);
    assert.deepEqual(controller.getSnapshot().pendingUncertain.entries, {});
  });

  it("handles 409 conflict & 404 PROVIDER_NOT_FOUND with cache invalidation + reload, and 403 FORBIDDEN_ROLE single-shot bootstrap", async () => {
    let bootstrapCalls = 0;
    let detailCalls = 0;
    let listCalls = 0;
    let invalidations = 0;
    let mode: "conflict" | "not-found" | "forbidden" = "conflict";

    const api: AdminProvidersControllerApi = {
      listAdminProviders: async () => {
        listCalls++;
        return [makeProvider("701", "PENDING")];
      },
      getAdminProvider: async () => {
        detailCalls++;
        return makeProvider("701", "APPROVED");
      },
      approveAdminProvider: async () => {
        if (mode === "conflict") throw apiError("PROVIDER_NOT_PENDING", 409);
        if (mode === "not-found") throw apiError("PROVIDER_NOT_FOUND", 404);
        throw apiError("FORBIDDEN_ROLE", 403);
      },
      rejectAdminProvider: async () => makeProvider("701", "REJECTED"),
      suspendAdminProvider: async () => makeProvider("701", "SUSPENDED"),
      reactivateAdminProvider: async () => makeProvider("701", "APPROVED"),
    };

    const controller = createAdminProvidersController({
      api,
      runBootstrap: async () => {
        bootstrapCalls++;
      },
      onInvalidateCache: () => {
        invalidations++;
      },
    });

    controller.syncBoundary(ADMIN_SESSION);
    await new Promise((r) => setTimeout(r, 10));
    controller.openProvider("701");
    await new Promise((r) => setTimeout(r, 10));

    // 409 conflict reloads detail + list and invalidates cache
    const prevDetail = detailCalls;
    const prevList = listCalls;
    await controller.submitAction("approve");
    assert.equal(detailCalls, prevDetail + 1);
    assert.equal(listCalls, prevList + 1);
    assert.ok(invalidations >= 1);
    assert.equal(controller.getSnapshot().feedback?.tone, "warning");

    // 404 PROVIDER_NOT_FOUND marks detail not-found & reloads list
    mode = "not-found";
    await controller.submitAction("approve");
    assert.equal(controller.getSnapshot().detailState.status, "not-found");
    assert.equal(controller.getSnapshot().feedback?.tone, "error");

    // 403 FORBIDDEN_ROLE purges private state & calls bootstrap at most once
    mode = "forbidden";
    controller.openProvider("701");
    await new Promise((r) => setTimeout(r, 10));
    await controller.submitAction("approve");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(bootstrapCalls, 1);
    assert.equal(controller.getSnapshot().forbiddenRoleState, "stuck");
    assert.equal(controller.getSnapshot().listState.data, null);
  });

  it("SSR AdminProviderDetails renders uncertain reconcile block even during loading/error and omits fake reason inputs", () => {
    const uncertainEntry: AdminProviderPendingEntry = {
      key: "501",
      identity: "gen-admin-1:9001:ADMIN",
      metadata: {
        providerId: "501",
        businessName: "Mộc Pet Care",
        action: "approve",
        fromStatus: "PENDING",
        targetStatus: "APPROVED",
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
        <AdminProviderDetails
          providerId="501"
          summaryProvider={null}
          detailState={{
            identity: uncertainEntry.identity,
            targetKey: "501",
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
            providerId: "501",
            action: "approve",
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
        html.includes(vi.admin.providers.live.uncertain.reconcileButton),
        true,
        `reconcile button must render when detailState.status is ${detailStatus}`,
      );
    }

    // Confirming reject shows irreversible warning and ZERO <textarea> fake reason input
    const pendingProvider = makeProvider("502", "PENDING", {
      ratingAvg: "0.00",
      ratingCount: 0,
    });
    const confirmRejectHtml = renderToStaticMarkup(
      <AdminProviderDetails
        providerId="502"
        summaryProvider={pendingProvider}
        detailState={{
          identity: "gen-admin-1:9001:ADMIN",
          targetKey: "502",
          status: "ready",
          data: pendingProvider,
          error: null,
        }}
        draftState={{
          identity: "gen-admin-1:9001:ADMIN",
          providerId: "502",
          action: "reject",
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
    assert.equal(confirmRejectHtml.includes(vi.admin.providers.live.noRating), true);
    assert.equal(
      confirmRejectHtml.includes(vi.admin.providers.live.actions.confirmReject),
      true,
    );
    assert.equal(confirmRejectHtml.includes("<textarea"), false);

    // REJECTED provider is strictly read-only
    const rejectedProvider = makeProvider("503", "REJECTED");
    const rejectedHtml = renderToStaticMarkup(
      <AdminProviderDetails
        providerId="503"
        summaryProvider={rejectedProvider}
        detailState={{
          identity: "gen-admin-1:9001:ADMIN",
          targetKey: "503",
          status: "ready",
          data: rejectedProvider,
          error: null,
        }}
        draftState={EMPTY_ADMIN_PROVIDER_DRAFT}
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
      rejectedHtml.includes(vi.admin.providers.live.actions.rejectedReadOnly),
      true,
    );
  });

  it("parses ?status= query values and honors initialStatusFilter on initial controller load", async () => {
    assert.equal(parseAdminProviderStatusFilter("PENDING"), "PENDING");
    assert.equal(parseAdminProviderStatusFilter("APPROVED"), "APPROVED");
    assert.equal(parseAdminProviderStatusFilter("INVALID"), "all");
    assert.equal(parseAdminProviderStatusFilter(null), "all");

    const queries: Array<AdminProviderApprovalStatus | undefined> = [];
    const controller = createAdminProvidersController({
      api: {
        listAdminProviders: async (query) => {
          queries.push(query?.status);
          return [makeProvider("701", "PENDING")];
        },
        getAdminProvider: async () => makeProvider("701", "PENDING"),
        approveAdminProvider: async () => makeProvider("701", "APPROVED"),
        rejectAdminProvider: async () => makeProvider("701", "REJECTED"),
        suspendAdminProvider: async () => makeProvider("701", "SUSPENDED"),
        reactivateAdminProvider: async () => makeProvider("701", "APPROVED"),
      },
      runBootstrap: async () => null,
      initialStatusFilter: "PENDING",
    });

    assert.equal(controller.getSnapshot().statusFilter, "PENDING");
    controller.syncBoundary(ADMIN_SESSION);
    await whenController(controller, (s) => s.listState.status === "ready");
    assert.deepEqual(queries, ["PENDING"]);
    assert.equal(controller.getSnapshot().statusFilter, "PENDING");
  });
});
