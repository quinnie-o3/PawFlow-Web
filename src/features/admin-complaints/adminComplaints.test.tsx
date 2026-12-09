import fs from "node:fs";
import path from "node:path";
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
  type AdminComplaint,
  type AdminComplaintActionInput,
  type AdminComplaintStatus,
} from "../admin-workspace/liveApi";
import {
  createAdminComplaintsController,
  EMPTY_ADMIN_COMPLAINT_DRAFT,
  filterAdminComplaints,
  getAdminComplaintActions,
} from "./adminComplaintsLogic";
import AdminComplaintDetails from "./components/AdminComplaintDetails";

const ADMIN_SESSION: RoleSessionSnapshot = {
  status: "authenticated",
  session: {
    generation: "gen-admin-complaints-1",
    user: {
      id: "1",
      role: "ADMIN",
      fullName: "Admin QA",
      email: "admin@pawflow.test",
      phone: null,
    },
  },
};

function makeComplaint(
  id: string,
  status: AdminComplaintStatus = "OPEN",
  overrides: Partial<AdminComplaint> = {},
): AdminComplaint {
  return {
    id,
    bookingId: "5001",
    createdBy: "20",
    reason: "Dịch vụ bị trễ lịch 40 phút",
    status,
    adminNote: status === "OPEN" ? null : "Đang xác minh với cơ sở",
    resolvedBy: status === "RESOLVED" || status === "REJECTED" ? "1" : null,
    resolvedAt:
      status === "RESOLVED" || status === "REJECTED"
        ? "2026-12-07T11:00:00.000Z"
        : null,
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T10:00:00.000Z",
    ...overrides,
  };
}

function apiError(
  code: AdminApiErrorCode,
  status: number | null,
  outcome: "definite-failure" | "unknown" = "definite-failure",
) {
  return new AdminWorkspaceApiError({
    code,
    category: outcome === "unknown" ? "uncertain" : "conflict",
    outcome,
    status,
    retryAfterSeconds: null,
    shouldReconcile: outcome === "unknown",
  });
}

function whenController(
  controller: ReturnType<typeof createAdminComplaintsController>,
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

describe("admin-complaints controller & SSR", () => {
  it("maps valid transitions and filters complaint rows accurately", () => {
    assert.deepEqual(
      getAdminComplaintActions("OPEN").map((a) => a.action),
      ["review"],
    );
    assert.deepEqual(
      getAdminComplaintActions("IN_REVIEW").map((a) => a.action),
      ["resolve", "reject"],
    );
    assert.deepEqual(getAdminComplaintActions("RESOLVED"), []);
    assert.deepEqual(getAdminComplaintActions("REJECTED"), []);

    const rows = [
      makeComplaint("801", "OPEN", { reason: "Chậm giờ tắm" }),
      makeComplaint("802", "RESOLVED", {
        bookingId: "5099",
        reason: "Sai giá",
        adminNote: "Đã hoàn tiền",
      }),
    ];
    assert.deepEqual(
      filterAdminComplaints(rows, "hoàn tiền").map((r) => r.id),
      ["802"],
    );
    assert.deepEqual(
      filterAdminComplaints(rows, "#5099").map((r) => r.id),
      ["802"],
    );
  });

  it("drives OPEN -> IN_REVIEW -> RESOLVED with adminNote, statusFilter queries, and local NUL validation", async () => {
    let current = makeComplaint("801", "OPEN");
    const listQueries: Array<AdminComplaintStatus | undefined> = [];
    const receivedInputs: AdminComplaintActionInput[] = [];

    const controller = createAdminComplaintsController({
      api: {
        listAdminComplaints: async (query) => {
          listQueries.push(query?.status);
          return !query?.status || current.status === query.status
            ? [current]
            : [];
        },
        getAdminComplaint: async () => current,
        markAdminComplaintInReview: async (_id, input) => {
          receivedInputs.push(input ?? {});
          current = makeComplaint("801", "IN_REVIEW", {
            adminNote: input?.adminNote ?? null,
          });
          return current;
        },
        resolveAdminComplaint: async (_id, input) => {
          receivedInputs.push(input ?? {});
          current = makeComplaint("801", "RESOLVED", {
            adminNote: input?.adminNote ?? current.adminNote,
          });
          return current;
        },
        rejectAdminComplaint: async () => current,
      },
      runBootstrap: async () => null,
    });

    controller.syncBoundary(ADMIN_SESSION);
    await whenController(controller, (s) => s.listState.status === "ready");
    assert.deepEqual(listQueries, [undefined]);

    // Filter by OPEN triggers server-side query
    controller.setStatusFilter("OPEN");
    await whenController(controller, (s) => s.listState.status === "ready");
    assert.equal(listQueries.at(-1), "OPEN");

    controller.openComplaint("801");
    await whenController(controller, (s) => s.detailState.status === "ready");

    // Local NUL validation blocks API call
    controller.beginAction("review");
    controller.setAdminNote("bad\u0000note");
    await controller.submitAction("review");
    assert.equal(receivedInputs.length, 0);
    assert.equal(
      controller.getSnapshot().draftState.validationError,
      vi.admin.complaints.live.actions.adminNoteInvalidNul,
    );

    // Valid note trims and transitions OPEN -> IN_REVIEW
    controller.setAdminNote("  Đã tiếp nhận xác minh  ");
    await controller.submitAction("review");
    assert.deepEqual(receivedInputs[0], { adminNote: "Đã tiếp nhận xác minh" });
    assert.equal(controller.getSnapshot().detailState.data?.status, "IN_REVIEW");
    assert.equal(controller.getSnapshot().feedback?.tone, "success");

    // Resolve with new note -> RESOLVED
    controller.beginAction("resolve");
    controller.setAdminNote("  Đã giải quyết ổn thỏa  ");
    await controller.submitAction("resolve");
    assert.deepEqual(receivedInputs[1], { adminNote: "Đã giải quyết ổn thỏa" });
    assert.equal(controller.getSnapshot().detailState.data?.status, "RESOLVED");
    assert.equal(controller.getSnapshot().detailState.data?.resolvedBy, "1");
  });

  it("keeps uncertain lock across source-observed and target-observed checks without auto-retrying", async () => {
    let server = makeComplaint("805", "IN_REVIEW");
    let mutations = 0;

    const controller = createAdminComplaintsController({
      api: {
        listAdminComplaints: async () => [server],
        getAdminComplaint: async () => server,
        markAdminComplaintInReview: async () => server,
        resolveAdminComplaint: async () => {
          mutations++;
          throw apiError("NETWORK_ERROR", null, "unknown");
        },
        rejectAdminComplaint: async () => {
          mutations++;
          return server;
        },
      },
      runBootstrap: async () => null,
    });

    controller.syncBoundary(ADMIN_SESSION);
    await whenController(controller, (s) => s.listState.status === "ready");
    controller.openComplaint("805");
    await whenController(controller, (s) => s.detailState.status === "ready");

    controller.beginAction("resolve");
    controller.setAdminNote("Ghi chú đang chờ");
    await controller.submitAction("resolve");
    const identity = controller.getSnapshot().boundary.identity!;
    assert.equal(mutations, 1);
    assert.ok(getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "805"));

    // Check #1: still IN_REVIEW -> source-observed, locked
    await controller.reconcileUnknown();
    assert.equal(controller.getSnapshot().detailState.data?.status, "IN_REVIEW");
    assert.equal(controller.getSnapshot().feedback?.tone, "warning");
    assert.ok(getPendingUncertain(controller.getSnapshot().pendingUncertain, identity, "805"));

    // Check #2: committed as RESOLVED -> target-observed, no second write
    server = makeComplaint("805", "RESOLVED", { adminNote: "Ghi chú đang chờ" });
    await controller.reconcileUnknown();
    assert.equal(controller.getSnapshot().detailState.data?.status, "RESOLVED");
    assert.equal(controller.getSnapshot().feedback?.tone, "warning");
    await controller.submitAction("reject");
    assert.equal(mutations, 1);
  });

  it("renders AdminComplaintDetails for active and terminal states with zero mock or read-only text", () => {
    for (const status of ["OPEN", "IN_REVIEW", "RESOLVED", "REJECTED"] as const) {
      const complaint = makeComplaint("801", status);
      const html = renderToStaticMarkup(
        <AdminComplaintDetails
          complaintId="801"
          summaryComplaint={complaint}
          detailState={{
            identity: "gen:1:ADMIN",
            targetKey: "801",
            status: "ready",
            data: complaint,
            error: null,
          }}
          draftState={EMPTY_ADMIN_COMPLAINT_DRAFT}
          pendingUncertainEntry={null}
          feedback={null}
          cooldownSeconds={0}
          locked={false}
          onRetryDetail={() => {}}
          onBeginAction={() => {}}
          onChangeAdminNote={() => {}}
          onCancelAction={() => {}}
          onSubmitAction={() => {}}
          onReconcileUnknown={() => {}}
        />,
      );
      assert.ok(html.includes("#801"));
      assert.equal(html.includes("Dữ liệu mô phỏng"), false);
      assert.equal(html.includes("Công cụ dữ liệu mô phỏng"), false);
      assert.equal(html.includes("Chỉ đọc"), false);
      assert.equal(html.toLowerCase().includes("chỉ đọc"), false);
      if (status === "RESOLVED" || status === "REJECTED") {
        assert.ok(html.includes(vi.admin.complaints.live.actions.terminalNotice));
      }
    }
  });

  it("enriches complaint search and details with resolved user names and avoids calling /admin/providers", () => {
    const userNames = new Map([
      ["20", "Trần Bảo Ngọc"],
      ["1", "Quản trị viên A"],
    ]);
    const complaint = makeComplaint("801", "RESOLVED");
    assert.deepEqual(
      filterAdminComplaints([complaint], "Bảo Ngọc", { userNames }).map((r) => r.id),
      ["801"],
    );

    const html = renderToStaticMarkup(
      <AdminComplaintDetails
        complaintId="801"
        summaryComplaint={complaint}
        detailState={{
          identity: "gen:1:ADMIN",
          targetKey: "801",
          status: "ready",
          data: complaint,
          error: null,
        }}
        draftState={EMPTY_ADMIN_COMPLAINT_DRAFT}
        pendingUncertainEntry={null}
        feedback={null}
        userNames={userNames}
        cooldownSeconds={0}
        locked={false}
        onRetryDetail={() => {}}
        onBeginAction={() => {}}
        onChangeAdminNote={() => {}}
        onCancelAction={() => {}}
        onSubmitAction={() => {}}
        onReconcileUnknown={() => {}}
      />,
    );
    assert.ok(html.includes("Trần Bảo Ngọc (#20)"));
    assert.ok(html.includes("Quản trị viên A (#1)"));

    const hookSource = fs.readFileSync(
      path.join(process.cwd(), "src/features/admin-complaints/useAdminComplaints.ts"),
      "utf8",
    );
    assert.match(hookSource, /includeProviders:\s*false/);
    assert.match(hookSource, /includeUsers:\s*true/);
  });
});
