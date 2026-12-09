import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "../../lib/locale";
import {
  getPendingUncertain,
  type RoleSessionSnapshot,
} from "../../lib/auth/roleBoundary";
import {
  AdminWorkspaceApiError,
  type AdminApiErrorCode,
  type AdminReview,
} from "../admin-workspace/liveApi";
import { QueryCache, queryFreshness, queryKeys } from "../../lib/api/queryCache";
import {
  formatAdminEntityWithId,
  loadAdminProviderNameMap,
  loadAdminUserNameMap,
} from "../admin-workspace/adminLookup";
import {
  createAdminReviewsController,
  EMPTY_ADMIN_REVIEW_DRAFT,
  filterAdminReviews,
  getAdminReviewActions,
  type AdminReviewsControllerApi,
} from "./adminReviewsLogic";
import AdminReviewDetails from "./components/AdminReviewDetails";

const ADMIN_SESSION: RoleSessionSnapshot = {
  status: "authenticated",
  session: {
    generation: "gen-admin-reviews-1",
    user: {
      id: "1",
      role: "ADMIN",
      fullName: "Admin QA",
      email: "admin@pawflow.test",
      phone: null,
    },
  },
};

function makeReview(
  id: string,
  isVisible = true,
  overrides: Partial<AdminReview> = {},
): AdminReview {
  return {
    id,
    bookingId: "5001",
    rating: 5,
    comment: "Dịch vụ tốt, nhân viên nhiệt tình",
    providerResponse: "Cảm ơn quý khách đã tin tưởng!",
    respondedBy: { id: "30", fullName: "Chủ cơ sở A" },
    respondedAt: "2026-12-07T09:00:00.000Z",
    isVisible,
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T09:00:00.000Z",
    booking: {
      id: "5001",
      customerId: "20",
      providerId: "7",
      serviceId: "12",
      status: "COMPLETED",
    },
    ...overrides,
  };
}

function apiError(
  code: AdminApiErrorCode,
  status: number | null,
  outcome: "definite-failure" | "unknown" | "rate-limited" = "definite-failure",
) {
  return new AdminWorkspaceApiError({
    code,
    category:
      outcome === "unknown"
        ? "uncertain"
        : code === "FORBIDDEN_ROLE" || code === "SESSION_ENDED"
          ? "auth"
          : "conflict",
    outcome,
    status,
    retryAfterSeconds: null,
    shouldReconcile: outcome === "unknown",
  });
}

function whenController(
  controller: ReturnType<typeof createAdminReviewsController>,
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

describe("admin-reviews controller & SSR", () => {
  it("filters by visibility and search query and returns correct hide/restore actions", () => {
    const rows = [
      makeReview("101", true, { comment: "Sạch sẽ tuyệt vời" }),
      makeReview("102", false, {
        bookingId: "5002",
        comment: "Bình luận vi phạm",
        providerResponse: null,
        respondedBy: null,
        respondedAt: null,
      }),
    ];
    assert.equal(filterAdminReviews(rows, "all", "").length, 2);
    assert.deepEqual(
      filterAdminReviews(rows, "visible", "").map((r) => r.id),
      ["101"],
    );
    assert.deepEqual(
      filterAdminReviews(rows, "hidden", "").map((r) => r.id),
      ["102"],
    );
    assert.deepEqual(
      filterAdminReviews(rows, "all", "#5002").map((r) => r.id),
      ["102"],
    );

    assert.equal(getAdminReviewActions(true)[0].action, "hide");
    assert.equal(getAdminReviewActions(false)[0].action, "restore");
  });

  it("hides and restores reviews, invalidates caches, and syncs 409 conflicts", async () => {
    let current = makeReview("101", true);
    const invalidated: Array<string | undefined> = [];
    const api: AdminReviewsControllerApi = {
      listAdminReviews: async () => [current],
      getAdminReview: async () => current,
      hideAdminReview: async () => {
        current = makeReview("101", false);
        return current;
      },
      restoreAdminReview: async () => {
        current = makeReview("101", true);
        return current;
      },
    };
    const controller = createAdminReviewsController({
      api,
      runBootstrap: async () => null,
      onInvalidateCache: (id) => invalidated.push(id),
    });

    controller.syncBoundary(ADMIN_SESSION);
    await whenController(controller, (s) => s.listState.status === "ready");
    controller.openReview("101");
    await whenController(controller, (s) => s.detailState.status === "ready");

    controller.beginAction("hide");
    assert.equal(controller.getSnapshot().draftState.phase, "confirming");
    await controller.submitAction("hide");
    assert.equal(controller.getSnapshot().detailState.data?.isVisible, false);
    assert.equal(controller.getSnapshot().feedback?.tone, "success");
    assert.ok(invalidated.includes("101"));

    await controller.submitAction("restore");
    assert.equal(controller.getSnapshot().detailState.data?.isVisible, true);
    assert.equal(controller.getSnapshot().feedback?.tone, "success");

    // 409 REVIEW_ALREADY_HIDDEN syncs detail + list
    let conflictTriggered = false;
    const conflictController = createAdminReviewsController({
      api: {
        listAdminReviews: async () => [makeReview("101", false)],
        getAdminReview: async () => makeReview("101", false),
        hideAdminReview: async () => {
          conflictTriggered = true;
          throw apiError("REVIEW_ALREADY_HIDDEN", 409);
        },
        restoreAdminReview: async () => makeReview("101", true),
      },
      runBootstrap: async () => null,
    });
    conflictController.syncBoundary(ADMIN_SESSION);
    await whenController(conflictController, (s) => s.listState.status === "ready");
    conflictController.openReview("101");
    await whenController(conflictController, (s) => s.detailState.status === "ready");
    await conflictController.submitAction("hide");
    assert.equal(conflictTriggered, true);
    assert.equal(conflictController.getSnapshot().feedback?.tone, "warning");
    assert.equal(conflictController.getSnapshot().draftState.phase, "idle");
  });

  it("handles uncertain hide timeout with source-observed lock and target-observed observation without auto-retry", async () => {
    let server = makeReview("901", true);
    let mutations = 0;
    const controller = createAdminReviewsController({
      api: {
        listAdminReviews: async () => [server],
        getAdminReview: async () => server,
        hideAdminReview: async () => {
          mutations++;
          throw apiError("NETWORK_ERROR", null, "unknown");
        },
        restoreAdminReview: async () => {
          mutations++;
          return server;
        },
      },
      runBootstrap: async () => null,
    });

    controller.syncBoundary(ADMIN_SESSION);
    await whenController(controller, (s) => s.listState.status === "ready");
    controller.openReview("901");
    await whenController(controller, (s) => s.detailState.status === "ready");

    await controller.submitAction("hide");
    const identity = controller.getSnapshot().boundary.identity!;
    assert.equal(mutations, 1);
    assert.ok(getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "901"));

    // Check #1 while still visible -> source-observed, stays locked
    await controller.reconcileUnknown();
    assert.equal(controller.getSnapshot().detailState.data?.isVisible, true);
    assert.equal(controller.getSnapshot().feedback?.tone, "warning");
    assert.ok(getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "901"));

    // Server commits hide -> Check #2 observes target-observed, no second write allowed
    server = makeReview("901", false);
    await controller.reconcileUnknown();
    assert.equal(controller.getSnapshot().detailState.data?.isVisible, false);
    assert.equal(controller.getSnapshot().feedback?.tone, "warning");
    await controller.submitAction("restore");
    assert.equal(mutations, 1);
  });

  it("renders AdminReviewDetails cleanly with zero mock or read-only leakage", () => {
    const review = makeReview("101", true);
    const html = renderToStaticMarkup(
      <AdminReviewDetails
        reviewId="101"
        summaryReview={review}
        detailState={{
          identity: "gen:1:ADMIN",
          targetKey: "101",
          status: "ready",
          data: review,
          error: null,
        }}
        draftState={EMPTY_ADMIN_REVIEW_DRAFT}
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
    assert.ok(html.includes("#101"));
    assert.ok(html.includes(vi.admin.reviews.live.actions.hide));
    assert.equal(html.includes("Dữ liệu mô phỏng"), false);
    assert.equal(html.includes("Công cụ dữ liệu mô phỏng"), false);
    assert.equal(html.includes("Chỉ đọc"), false);
    assert.equal(html.toLowerCase().includes("chỉ đọc"), false);
  });

  it("caches non-blocking provider/user name lookups for 60s, enriches review search/details, and falls back to #ID on failure", async () => {
    assert.equal(queryFreshness.admin, 0);
    assert.equal(queryFreshness.adminLookup, 60_000);
    assert.deepEqual(queryKeys.admin.providerLookup(), ["v1", "admin", "lookup", "providers"]);
    assert.deepEqual(queryKeys.admin.userLookup(), ["v1", "admin", "lookup", "users"]);

    const cache = new QueryCache();
    cache.changeSession("gen-admin-reviews-1:1:ADMIN");

    let providerCalls = 0;
    let userCalls = 0;
    const providerMap = await loadAdminProviderNameMap({
      cache,
      listProviders: async () => {
        providerCalls++;
        return [{ id: "7", businessName: "Paw Spa Sài Gòn" }];
      },
    });
    const providerMapCached = await loadAdminProviderNameMap({
      cache,
      listProviders: async () => {
        providerCalls++;
        return [{ id: "7", businessName: "Should Not Call" }];
      },
    });
    assert.equal(providerCalls, 1);
    assert.equal(providerMapCached, providerMap);

    const userMap = await loadAdminUserNameMap({
      cache,
      listUsers: async () => {
        userCalls++;
        return [{ id: "20", fullName: "Nguyễn Minh Anh" }];
      },
    });
    assert.equal(userCalls, 1);
    assert.equal(formatAdminEntityWithId("7", providerMap), "Paw Spa Sài Gòn (#7)");
    assert.equal(formatAdminEntityWithId("999", providerMap), "#999");

    // Fallback safely to empty map on error without throwing
    const failCache = new QueryCache();
    failCache.changeSession("gen-admin-reviews-1:1:ADMIN");
    const failedMap = await loadAdminProviderNameMap({
      cache: failCache,
      listProviders: async () => {
        throw new Error("network");
      },
    });
    assert.equal(failedMap.size, 0);
    assert.equal(formatAdminEntityWithId("7", failedMap), "#7");

    // Search matches by resolved provider/customer name
    const review = makeReview("101", true);
    assert.deepEqual(
      filterAdminReviews([review], "all", "Paw Spa", {
        providerNames: providerMap,
        userNames: userMap,
      }).map((r) => r.id),
      ["101"],
    );
    assert.deepEqual(
      filterAdminReviews([review], "all", "Minh Anh", {
        providerNames: providerMap,
        userNames: userMap,
      }).map((r) => r.id),
      ["101"],
    );

    const enrichedHtml = renderToStaticMarkup(
      <AdminReviewDetails
        reviewId="101"
        summaryReview={review}
        detailState={{
          identity: "gen:1:ADMIN",
          targetKey: "101",
          status: "ready",
          data: review,
          error: null,
        }}
        draftState={EMPTY_ADMIN_REVIEW_DRAFT}
        pendingUncertainEntry={null}
        feedback={null}
        providerNames={providerMap}
        userNames={userMap}
        cooldownSeconds={0}
        locked={false}
        onRetryDetail={() => {}}
        onBeginAction={() => {}}
        onCancelAction={() => {}}
        onSubmitAction={() => {}}
        onReconcileUnknown={() => {}}
      />,
    );
    assert.ok(enrichedHtml.includes("Paw Spa Sài Gòn (#7)"));
    assert.ok(enrichedHtml.includes("Nguyễn Minh Anh (#20)"));
  });
});
