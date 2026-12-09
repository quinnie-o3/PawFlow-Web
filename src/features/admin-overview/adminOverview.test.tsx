import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "../../lib/locale";
import type { RoleSessionBoundaryDecision, RoleSessionSnapshot } from "../../lib/auth/roleBoundary";
import {
  AdminWorkspaceApiError,
  type AdminApiErrorInfo,
  type AdminProvider,
  type AdminStatistics,
} from "../admin-workspace/liveApi";
import {
  ADMIN_OVERVIEW_QUEUE_LINKS,
  buildAdminOverviewMetrics,
  createAdminOverviewController,
  type AdminOverviewControllerApi,
} from "./adminOverviewLogic";
import { AdminOverviewView } from "./components/AdminOverviewPage";

const ADMIN_SESSION: RoleSessionSnapshot = {
  status: "authenticated",
  session: {
    generation: "gen-admin-1",
    user: {
      id: "9001",
      role: "ADMIN",
      fullName: "Quản trị viên A",
      email: "admin@pawflow.test",
      phone: null,
    },
  },
};

const AUTHORIZED_BOUNDARY: RoleSessionBoundaryDecision = {
  mode: "authorized",
  requiredRole: "ADMIN",
  identity: "gen-admin-1:9001:ADMIN",
  canFetch: true,
  hidePrivateData: false,
  lockActions: false,
  resetPrivateState: false,
  closeDialog: false,
};

const SAMPLE_STATS: AdminStatistics = {
  providers: { total: 14 },
  customers: { total: 280 },
  bookings: { total: 1245 },
  services: { total: 76 },
  ratings: { total: 412 },
};

const SAMPLE_PENDING: AdminProvider[] = [
  {
    id: "9007199254740993",
    businessName: "Mộc Pet Care",
    address: "123 Lê Lợi, Quận 1, TP.HCM",
    phone: "0901234567",
    description: "Chăm sóc thú cưng",
    approvalStatus: "PENDING",
    ratingAvg: "0.00",
    ratingCount: 0,
    createdAt: "2026-11-25T02:30:00.000Z",
    updatedAt: "2026-11-25T02:30:00.000Z",
    owner: {
      id: "8801",
      fullName: "Nguyễn Tuấn Anh",
      email: "tuananh@mocpet.test",
      phone: "0901234567",
      role: "PROVIDER_OWNER",
      status: "ACTIVE",
    },
  },
];

function makeError(code: AdminApiErrorInfo["code"], status: number | null = 500) {
  return new AdminWorkspaceApiError({
    code,
    category: code === "FORBIDDEN_ROLE" ? "permission" : "transient",
    outcome: "definite-failure",
    status,
    retryAfterSeconds: null,
    shouldReconcile: false,
  });
}

describe("Admin Overview (/admin) controller & SSR view", () => {
  it("maps 5 platform total KPI cards with ratings.total labeled Tổng lượt đánh giá", () => {
    const cards = buildAdminOverviewMetrics(SAMPLE_STATS);
    assert.equal(cards.length, 5);
    assert.deepEqual(
      cards.map((c) => [c.key, c.label, c.total]),
      [
        ["providers", "Tổng cơ sở", 14],
        ["customers", "Tổng khách hàng", 280],
        ["bookings", "Tổng lịch hẹn", 1245],
        ["services", "Tổng dịch vụ", 76],
        ["ratings", "Tổng lượt đánh giá", 412],
      ],
    );
  });

  it("isolates errors and retries independently between statistics and pending providers", async () => {
    let statsFail = true;
    let pendingFail = false;
    let statsCalls = 0;
    let pendingCalls = 0;

    const api: AdminOverviewControllerApi = {
      getAdminStatistics: async () => {
        statsCalls++;
        if (statsFail) throw makeError("SERVER_ERROR", 503);
        return SAMPLE_STATS;
      },
      listAdminProviders: async (query) => {
        assert.deepEqual(query, { status: "PENDING" });
        pendingCalls++;
        if (pendingFail) throw makeError("NETWORK_ERROR", null);
        return SAMPLE_PENDING;
      },
    };

    const controller = createAdminOverviewController({
      api,
      runBootstrap: async () => null,
    });

    controller.syncBoundary(ADMIN_SESSION);
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(statsCalls, 1);
    assert.equal(pendingCalls, 1);
    assert.equal(controller.getSnapshot().statsState.status, "error");
    assert.equal(controller.getSnapshot().statsState.data, null);
    assert.equal(controller.getSnapshot().pendingState.status, "ready");
    assert.equal(controller.getSnapshot().pendingState.data?.length, 1);

    // Retry ONLY statistics -> pending providers is NOT refetched
    statsFail = false;
    await controller.reloadStats();
    assert.equal(statsCalls, 2);
    assert.equal(pendingCalls, 1);
    assert.equal(controller.getSnapshot().statsState.status, "ready");
    assert.equal(controller.getSnapshot().statsState.data?.ratings.total, 412);

    // Pending fails independently while statistics remains ready
    pendingFail = true;
    await controller.reloadPending();
    assert.equal(controller.getSnapshot().pendingState.status, "error");
    assert.equal(controller.getSnapshot().statsState.status, "ready");
  });

  it("aborts in-flight loaders on same-identity 503 hide and auto-reloads on recovery, while 403 triggers single-shot bootstrap", async () => {
    let statsAborted = false;
    let pendingAborted = false;
    let statsAttempt = 0;
    let pendingAttempt = 0;
    let bootstrapCalls = 0;
    let invalidated = 0;

    const api: AdminOverviewControllerApi = {
      getAdminStatistics: ({ signal } = {}) => {
        statsAttempt++;
        if (statsAttempt === 1) {
          return new Promise<AdminStatistics>((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              statsAborted = true;
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        if (statsAttempt === 3) {
          return Promise.reject(makeError("FORBIDDEN_ROLE", 403));
        }
        return Promise.resolve(SAMPLE_STATS);
      },
      listAdminProviders: (_query, { signal } = {}) => {
        pendingAttempt++;
        if (pendingAttempt === 1) {
          return new Promise<AdminProvider[]>((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              pendingAborted = true;
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        return Promise.resolve(SAMPLE_PENDING);
      },
    };

    const controller = createAdminOverviewController({
      api,
      runBootstrap: async () => {
        bootstrapCalls++;
      },
      onInvalidateCache: () => {
        invalidated++;
      },
    });

    controller.syncBoundary(ADMIN_SESSION);
    assert.equal(controller.getSnapshot().statsState.status, "loading");
    assert.equal(controller.getSnapshot().pendingState.status, "loading");

    // Same-identity 503 hide aborts both in-flight requests and exits orphaned loading
    controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
    assert.equal(statsAborted, true);
    assert.equal(pendingAborted, true);
    assert.notEqual(controller.getSnapshot().statsState.status, "loading");
    assert.notEqual(controller.getSnapshot().pendingState.status, "loading");

    // Recovery on same identity automatically reloads both loaders
    controller.syncBoundary(ADMIN_SESSION);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(statsAttempt, 2);
    assert.equal(pendingAttempt, 2);
    assert.equal(controller.getSnapshot().statsState.status, "ready");
    assert.equal(controller.getSnapshot().pendingState.status, "ready");

    // 403 FORBIDDEN_ROLE purges state/cache and triggers bootstrap at most once (stops in stuck)
    await controller.reloadStats();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(bootstrapCalls, 1);
    assert.ok(invalidated >= 1);
    assert.equal(controller.getSnapshot().forbiddenRoleState, "stuck");
    assert.equal(controller.getSnapshot().statsState.data, null);
    assert.equal(controller.getSnapshot().pendingState.data, null);
  });

  it("SSR view renders 5 real KPI cards, BIGINT pending provider row, truthful chart notice, and no mockTools or fallback zeros", () => {
    const readyHtml = renderToStaticMarkup(
      <AdminOverviewView
        boundary={AUTHORIZED_BOUNDARY}
        forbiddenRoleState="none"
        statsState={{
          identity: AUTHORIZED_BOUNDARY.identity,
          targetKey: "admin-statistics",
          status: "ready",
          data: SAMPLE_STATS,
          error: null,
        }}
        pendingState={{
          identity: AUTHORIZED_BOUNDARY.identity,
          targetKey: "admin-pending-providers",
          status: "ready",
          data: SAMPLE_PENDING,
          error: null,
        }}
        cooldownSeconds={0}
        retryingSession={false}
        onReloadStats={() => {}}
        onReloadPending={() => {}}
        onReloadAll={() => {}}
        onRetrySession={() => {}}
        onRecheckForbiddenRole={() => {}}
      />,
    );

    assert.equal(readyHtml.includes("Tổng cơ sở"), true);
    assert.equal(readyHtml.includes("Tổng khách hàng"), true);
    assert.equal(readyHtml.includes("Tổng lịch hẹn"), true);
    assert.equal(readyHtml.includes("Tổng dịch vụ"), true);
    assert.equal(readyHtml.includes("Tổng lượt đánh giá"), true);
    assert.equal(readyHtml.includes("Điểm đánh giá trung bình"), false);
    assert.equal(readyHtml.includes("412"), true);
    assert.equal(readyHtml.includes("#9007199254740993"), true);
    assert.equal(readyHtml.includes("Mộc Pet Care"), true);
    assert.equal(readyHtml.includes("tuananh@mocpet.test"), true);
    assert.equal(
      readyHtml.includes(vi.admin.overview.live.chartUnsupported),
      true,
    );
    assert.equal(readyHtml.includes("Dữ liệu mô phỏng"), false);
    assert.equal(ADMIN_OVERVIEW_QUEUE_LINKS[0].href, "/admin/providers?status=PENDING");
    assert.equal(readyHtml.includes('href="/admin/providers?status=PENDING"'), true);

    // Statistics error must NOT fall back to 0 while pending table still renders independently
    const statsErrorHtml = renderToStaticMarkup(
      <AdminOverviewView
        boundary={AUTHORIZED_BOUNDARY}
        forbiddenRoleState="none"
        statsState={{
          identity: AUTHORIZED_BOUNDARY.identity,
          targetKey: "admin-statistics",
          status: "error",
          data: null,
          error: {
            code: "SERVER_ERROR",
            category: "transient",
            outcome: "definite-failure",
            status: 503,
            retryAfterSeconds: null,
            shouldReconcile: false,
          },
        }}
        pendingState={{
          identity: AUTHORIZED_BOUNDARY.identity,
          targetKey: "admin-pending-providers",
          status: "ready",
          data: SAMPLE_PENDING,
          error: null,
        }}
        cooldownSeconds={0}
        retryingSession={false}
        onReloadStats={() => {}}
        onReloadPending={() => {}}
        onReloadAll={() => {}}
        onRetrySession={() => {}}
        onRecheckForbiddenRole={() => {}}
      />,
    );

    assert.equal(
      statsErrorHtml.includes(vi.admin.overview.live.statsErrorTitle),
      true,
    );
    assert.equal(
      statsErrorHtml.includes(vi.admin.overview.live.retryStats),
      true,
    );
    assert.equal(statsErrorHtml.includes("Tổng lượt đánh giá"), false);
    assert.equal(statsErrorHtml.includes("Mộc Pet Care"), true);
  });
});
