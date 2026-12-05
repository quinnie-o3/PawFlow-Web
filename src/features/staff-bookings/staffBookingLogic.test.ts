import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { ApiError } from "../../lib/api/errors";
import {
  getPendingUncertain,
  type RoleSessionSnapshot,
} from "../../lib/auth/roleBoundary";
import {
  buildStaffReasonPayload,
  createStaffBookingsController,
  createStaffForbiddenRoleGuard,
  DEFAULT_STAFF_FILTERS,
  evaluateStaffTimeNotice,
  filterStaffBookings,
  getStaffBookingActions,
  getStaffErrorMessage,
  reconcileStaffUnknownMutation,
  validateStaffDateFilter,
  type StaffBookingsControllerApi,
} from "./staffBookingLogic";
import type {
  StaffBooking,
  StaffBookingDetail,
  StaffBookingStatus,
} from "./types";

function makeSession(
  overrides: Partial<{
    status: RoleSessionSnapshot["status"];
    generation: string;
    userId: string;
    role: "CUSTOMER" | "PROVIDER_OWNER" | "PROVIDER_STAFF" | "ADMIN";
    fullName: string;
  }> = {},
): RoleSessionSnapshot {
  const status = overrides.status ?? "authenticated";
  if (status === "anonymous") {
    return { status: "anonymous", session: null };
  }
  return {
    status,
    session: {
      generation: overrides.generation ?? "gen-1",
      user: {
        id: overrides.userId ?? "42",
        role: overrides.role ?? "PROVIDER_STAFF",
        fullName: overrides.fullName ?? "Trần Minh Anh",
        email: "staff@pawflow.test",
        phone: null,
      },
    },
  };
}

function makeBooking(overrides: Partial<StaffBooking> = {}): StaffBooking {
  return {
    id: "5001",
    status: "PENDING_CONFIRMATION",
    bookedPrice: "350000.00",
    customerNote: "Bé Miu nhạy cảm tiếng máy sấy",
    createdAt: "2026-11-20T02:00:00.000Z",
    updatedAt: "2026-11-20T02:00:00.000Z",
    service: {
      id: "101",
      name: "Grooming toàn diện",
      durationMinutes: 90,
    },
    slot: {
      id: "201",
      slotDate: "2026-11-25",
      startTime: "09:00:00",
      endTime: "10:30:00",
    },
    customer: {
      id: "301",
      fullName: "Nguyễn Đức Huy",
    },
    pet: {
      id: "401",
      name: "Miu",
      breed: "Anh lông ngắn",
      birthDate: "2024-03-10",
      weight: "4.20",
      healthNote: null,
      petType: { id: "1", name: "Mèo" },
    },
    ...overrides,
  };
}

function makeDetail(
  overrides: Partial<StaffBookingDetail> = {},
): StaffBookingDetail {
  return {
    ...makeBooking(overrides),
    statusLogs: [
      {
        id: "9001",
        oldStatus: null,
        newStatus: "PENDING_CONFIRMATION",
        reason: null,
        createdAt: "2026-11-20T02:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function abortableDeferred<T>(signal?: AbortSignal) {
  const d = deferred<T>();
  if (signal) {
    const onAbort = () => d.reject(new DOMException("Aborted", "AbortError"));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return d;
}

function flushMicrotasks() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

function makeStubApi(
  overrides: Partial<StaffBookingsControllerApi> = {},
): StaffBookingsControllerApi {
  return {
    listStaffBookings: async () => [makeBooking()],
    getStaffBookingDetail: async (id) => makeDetail({ id }),
    confirmStaffBooking: async (id) =>
      makeBooking({ id, status: "CONFIRMED" }),
    rejectStaffBooking: async (id) => makeBooking({ id, status: "REJECTED" }),
    completeStaffBooking: async (id) =>
      makeBooking({ id, status: "COMPLETED" }),
    noShowStaffBooking: async (id) => makeBooking({ id, status: "NO_SHOW" }),
    ...overrides,
  };
}

describe("staff-bookings/staffBookingLogic pure rules", () => {
  it("filters by BIGINT id, customer name (Vietnamese accents & Đ/đ), pet name, service name, status, and Asia/Ho_Chi_Minh date range", () => {
    const bookings: StaffBooking[] = [
      makeBooking({
        id: "9007199254740993",
        status: "PENDING_CONFIRMATION",
        customer: { id: "301", fullName: "Nguyễn Đức Huy" },
        pet: { ...makeBooking().pet, name: "Mít" },
        service: { id: "101", name: "Tắm thảo dược", durationMinutes: 60 },
        slot: {
          id: "201",
          slotDate: "2026-11-25",
          startTime: "09:00:00",
          endTime: "10:00:00",
        },
      }),
      makeBooking({
        id: "5002",
        status: "CONFIRMED",
        customer: { id: "302", fullName: "Hà Linh" },
        pet: { ...makeBooking().pet, name: "Bắp" },
        service: { id: "102", name: "Cắt tỉa lông", durationMinutes: 90 },
        slot: {
          id: "202",
          slotDate: "2026-11-28",
          startTime: "14:00:00",
          endTime: "15:30:00",
        },
      }),
    ];

    assert.deepEqual(
      filterStaffBookings(bookings, {
        ...DEFAULT_STAFF_FILTERS,
        query: "9007199254740993",
      }).map((b) => b.id),
      ["9007199254740993"],
    );
    assert.deepEqual(
      filterStaffBookings(bookings, {
        ...DEFAULT_STAFF_FILTERS,
        query: "DUC HUY",
      }).map((b) => b.id),
      ["9007199254740993"],
    );
    assert.deepEqual(
      filterStaffBookings(bookings, {
        ...DEFAULT_STAFF_FILTERS,
        query: "cắt tỉa",
      }).map((b) => b.id),
      ["5002"],
    );
    assert.deepEqual(
      filterStaffBookings(bookings, {
        ...DEFAULT_STAFF_FILTERS,
        query: "bap",
        status: "CONFIRMED",
      }).map((b) => b.id),
      ["5002"],
    );
    assert.deepEqual(
      filterStaffBookings(bookings, {
        ...DEFAULT_STAFF_FILTERS,
        fromDate: "2026-11-26",
        toDate: "2026-11-30",
      }).map((b) => b.id),
      ["5002"],
    );
    assert.ok(validateStaffDateFilter("2026-11-29", "2026-11-25"));
    assert.equal(validateStaffDateFilter("2026-11-25", "2026-11-29"), null);
  });

  it("exposes exact 4 live actions without cancel and computes PA-StaffTiming advisory notices in Asia/Ho_Chi_Minh", () => {
    assert.deepEqual(
      getStaffBookingActions({ status: "PENDING_CONFIRMATION" }).map(
        (a) => a.action,
      ),
      ["confirm", "reject"],
    );
    assert.deepEqual(
      getStaffBookingActions({ status: "CONFIRMED" }).map((a) => a.action),
      ["complete", "no-show"],
    );
    for (const terminal of [
      "COMPLETED",
      "CANCELLED",
      "REJECTED",
      "NO_SHOW",
    ] as StaffBookingStatus[]) {
      assert.deepEqual(getStaffBookingActions({ status: terminal }), []);
    }

    const slot = {
      slotDate: "2026-11-25",
      startTime: "09:00:00",
      endTime: "10:30:00",
    };
    const beforeStart = Date.parse("2026-11-25T08:59:00+07:00");
    const duringSlot = Date.parse("2026-11-25T09:30:00+07:00");
    const atEnd = Date.parse("2026-11-25T10:30:00+07:00");

    assert.equal(
      evaluateStaffTimeNotice(slot, "no-show", beforeStart),
      "no-show-before-start",
    );
    assert.equal(evaluateStaffTimeNotice(slot, "no-show", duringSlot), null);
    assert.equal(
      evaluateStaffTimeNotice(slot, "complete", beforeStart),
      "complete-before-start",
    );
    assert.equal(
      evaluateStaffTimeNotice(slot, "complete", duringSlot),
      "complete-before-end",
    );
    assert.equal(evaluateStaffTimeNotice(slot, "complete", atEnd), null);
    assert.equal(evaluateStaffTimeNotice(slot, "confirm", beforeStart), null);

    assert.deepEqual(buildStaffReasonPayload("  Lý do  "), { reason: "Lý do" });
    assert.deepEqual(buildStaffReasonPayload("   "), {});
    assert.equal(reconcileStaffUnknownMutation("CONFIRMED", "confirm"), "applied");
    assert.equal(
      reconcileStaffUnknownMutation("PENDING_CONFIRMATION", "confirm"),
      "source-observed",
    );
    assert.equal(
      reconcileStaffUnknownMutation("PENDING_CONFIRMATION", "reject"),
      "source-observed",
    );
    assert.equal(
      reconcileStaffUnknownMutation("CONFIRMED", "complete"),
      "source-observed",
    );
    assert.equal(
      reconcileStaffUnknownMutation("CONFIRMED", "no-show"),
      "source-observed",
    );
    assert.equal(
      reconcileStaffUnknownMutation("CANCELLED", "confirm"),
      "changed-elsewhere",
    );
  });
});

describe("staff-bookings/controller R1/R2/R3 & 403 lifecycle", () => {
  it("R1: aborts in-flight list & detail GET on same-identity 503 hide, exits orphaned loading, and auto-reloads on recovery", async () => {
    let listCalls = 0;
    let detailCalls = 0;
    const listSignals: AbortSignal[] = [];
    const detailSignals: AbortSignal[] = [];
    const listFirst = deferred<StaffBooking[]>();
    const detailFirst = deferred<StaffBookingDetail>();

    const controller = createStaffBookingsController({
      api: makeStubApi({
        listStaffBookings: ({ signal } = {}) => {
          listCalls++;
          if (signal) listSignals.push(signal);
          if (listCalls === 1) return listFirst.promise;
          return Promise.resolve([makeBooking({ id: "5001" })]);
        },
        getStaffBookingDetail: (id, { signal } = {}) => {
          detailCalls++;
          if (signal) detailSignals.push(signal);
          if (detailCalls === 1) return detailFirst.promise;
          return Promise.resolve(makeDetail({ id }));
        },
      }),
      runBootstrap: async () => null,
    });

    const auth = makeSession();
    controller.syncBoundary(auth);
    assert.equal(listCalls, 1);
    assert.equal(controller.getSnapshot().listState.status, "loading");

    controller.openBooking("5001");
    assert.equal(detailCalls, 1);
    assert.equal(controller.getSnapshot().detailState.status, "loading");

    // Simulate <Activity mode="hidden"> on same-identity 503
    controller.interruptForHide();
    controller.syncBoundary(makeSession({ status: "error" }));

    assert.equal(listSignals[0].aborted, true);
    assert.equal(detailSignals[0].aborted, true);
    assert.notEqual(controller.getSnapshot().listState.status, "loading");
    assert.notEqual(controller.getSnapshot().detailState.status, "loading");
    assert.equal(controller.getSnapshot().boundary.closeDialog, true);
    assert.equal(controller.getSnapshot().boundary.resetPrivateState, false);
    assert.equal(controller.getSnapshot().selectedBookingId, "5001");

    // Same identity recovers -> auto-reloads both list and detail!
    controller.syncBoundary(auth);
    await flushMicrotasks();

    assert.equal(listCalls, 2);
    assert.equal(detailCalls, 2);
    assert.equal(controller.getSnapshot().listState.status, "ready");
    assert.equal(controller.getSnapshot().detailState.status, "ready");
    assert.equal(controller.getSnapshot().boundary.closeDialog, false);
  });

  it("R1+R2+SP01: promotes aborted mutation on 503 hide, keeps pendingUncertain locked on source-observed (check 1), unlocks on applied (check 2), and purges on resetPrivateState", async () => {
    let mutationSignal: AbortSignal | undefined;
    const mutationDeferred = deferred<StaffBooking>();
    let detailStatus: StaffBookingStatus = "PENDING_CONFIRMATION";
    let rejectCalls = 0;
    let invalidatedCount = 0;

    const controller = createStaffBookingsController({
      api: makeStubApi({
        listStaffBookings: async () => [makeBooking({ status: detailStatus })],
        getStaffBookingDetail: async (id) =>
          makeDetail({ id, status: detailStatus }),
        rejectStaffBooking: (_id, _input, { signal } = {}) => {
          rejectCalls++;
          mutationSignal = signal;
          const d = abortableDeferred<StaffBooking>(signal);
          void mutationDeferred.promise.then(d.resolve, d.reject);
          return d.promise;
        },
      }),
      runBootstrap: async () => null,
      onInvalidateCache: () => {
        invalidatedCount++;
      },
    });

    const auth = makeSession();
    controller.syncBoundary(auth);
    await flushMicrotasks();

    controller.openBooking("5001");
    await flushMicrotasks();

    controller.beginAction("reject");
    controller.setDraftReason("Kín khung giờ");
    const submitPromise = controller.submitAction("reject", "Kín khung giờ");

    assert.equal(controller.getSnapshot().draftState.phase, "submitting");

    // Same-identity 503 hides <Activity>: aborts mutation, releases busy, promotes to pendingUncertain
    controller.interruptForHide();
    controller.syncBoundary(makeSession({ status: "error" }));
    await submitPromise;

    assert.equal(mutationSignal?.aborted, true);
    assert.equal(controller.getSnapshot().draftState.phase, "unknown");
    assert.equal(controller.getSnapshot().draftState.reason, "Kín khung giờ");
    assert.ok(
      getPendingUncertain(
        controller.getSnapshot().pendingUncertain,
        controller.getSnapshot().boundary.identity,
        "5001",
      ),
    );

    // Recover same identity, then close & reopen dialog -> PendingUncertainMap survives!
    controller.syncBoundary(auth);
    await flushMicrotasks();
    controller.closeBooking();
    assert.equal(controller.getSnapshot().selectedBookingId, null);
    assert.ok(
      getPendingUncertain(
        controller.getSnapshot().pendingUncertain,
        controller.getSnapshot().boundary.identity,
        "5001",
      ),
    );

    controller.openBooking("5001");
    assert.equal(controller.getSnapshot().draftState.phase, "unknown");
    assert.equal(controller.getSnapshot().draftState.reason, "Kín khung giờ");
    await flushMicrotasks();

    // SP01 Check 1: server still returns PENDING_CONFIRMATION (MVCC snapshot) -> source-observed MUST stay locked!
    await controller.reconcileUnknown();
    assert.equal(controller.getSnapshot().draftState.phase, "unknown");
    assert.equal(controller.getSnapshot().draftState.reason, "Kín khung giờ");
    assert.equal(controller.getSnapshot().feedback?.tone, "warning");
    assert.match(
      controller.getSnapshot().feedback?.message ?? "",
      /Chờ xác nhận/,
    );
    assert.ok(
      getPendingUncertain(
        controller.getSnapshot().pendingUncertain,
        controller.getSnapshot().boundary.identity,
        "5001",
      ),
    );

    // Cancel, edit reason, and duplicate submit remain strictly locked while source-observed.
    controller.cancelAction();
    controller.setDraftReason("Thử sửa khi đang khóa");
    await controller.submitAction("reject", "Thử gửi lặp");
    assert.equal(rejectCalls, 1);
    assert.equal(controller.getSnapshot().draftState.phase, "unknown");
    assert.equal(controller.getSnapshot().draftState.reason, "Kín khung giờ");

    // SP01 Check 2: earlier transaction late-commits to REJECTED -> applied unlocks & syncs!
    detailStatus = "REJECTED";
    await controller.reconcileUnknown();
    assert.equal(controller.getSnapshot().draftState.phase, "idle");
    assert.equal(controller.getSnapshot().detailState.data?.status, "REJECTED");
    assert.equal(controller.getSnapshot().feedback?.tone, "success");
    assert.equal(
      getPendingUncertain(
        controller.getSnapshot().pendingUncertain,
        controller.getSnapshot().boundary.identity,
        "5001",
      ),
      null,
    );

    // Logout -> 100% purge
    controller.syncBoundary(makeSession({ status: "anonymous" }));
    assert.equal(controller.getSnapshot().listState.data, null);
    assert.equal(controller.getSnapshot().selectedBookingId, null);
    assert.deepEqual(
      controller.getSnapshot().pendingUncertain.entries,
      {},
    );
    assert.ok(invalidatedCount >= 1);
  });

  it("SP01: clears pendingUncertain and syncs UI when reconcile observes changed-elsewhere or 404 BOOKING_NOT_FOUND", async () => {
    let detailMode: "source" | "cancelled" | "not-found" = "source";

    const controller = createStaffBookingsController({
      api: makeStubApi({
        listStaffBookings: async () => [
          makeBooking({
            id: "5001",
            status:
              detailMode === "cancelled"
                ? "CANCELLED"
                : "PENDING_CONFIRMATION",
          }),
          makeBooking({ id: "5002", status: "PENDING_CONFIRMATION" }),
        ],
        getStaffBookingDetail: async (id) => {
          if (detailMode === "not-found") {
            throw new ApiError("http", 404, "BOOKING_NOT_FOUND");
          }
          return makeDetail({
            id,
            status:
              detailMode === "cancelled"
                ? "CANCELLED"
                : "PENDING_CONFIRMATION",
          });
        },
        confirmStaffBooking: async () => {
          throw new ApiError("network");
        },
      }),
      runBootstrap: async () => null,
    });

    controller.syncBoundary(makeSession());
    await flushMicrotasks();

    // Case A: source-observed -> changed-elsewhere (CANCELLED) unlocks & clears pendingUncertain.
    controller.openBooking("5001");
    await flushMicrotasks();
    controller.beginAction("confirm");
    await controller.submitAction("confirm", "");
    assert.equal(controller.getSnapshot().draftState.phase, "unknown");

    await controller.reconcileUnknown();
    assert.equal(controller.getSnapshot().draftState.phase, "unknown");
    assert.ok(
      getPendingUncertain(
        controller.getSnapshot().pendingUncertain,
        controller.getSnapshot().boundary.identity,
        "5001",
      ),
    );

    detailMode = "cancelled";
    await controller.reconcileUnknown();
    assert.equal(controller.getSnapshot().draftState.phase, "idle");
    assert.equal(controller.getSnapshot().detailState.data?.status, "CANCELLED");
    assert.equal(controller.getSnapshot().feedback?.tone, "warning");
    assert.equal(
      getPendingUncertain(
        controller.getSnapshot().pendingUncertain,
        controller.getSnapshot().boundary.identity,
        "5001",
      ),
      null,
    );

    // Case B: 404 BOOKING_NOT_FOUND clears pendingUncertain & updates detailState.
    detailMode = "source";
    controller.openBooking("5002");
    await flushMicrotasks();
    controller.beginAction("confirm");
    await controller.submitAction("confirm", "");
    assert.equal(controller.getSnapshot().draftState.phase, "unknown");

    detailMode = "not-found";
    await controller.reconcileUnknown();
    assert.equal(controller.getSnapshot().draftState.phase, "idle");
    assert.equal(controller.getSnapshot().detailState.status, "not-found");
    assert.equal(
      getPendingUncertain(
        controller.getSnapshot().pendingUncertain,
        controller.getSnapshot().boundary.identity,
        "5002",
      ),
      null,
    );
  });

  it("403 STAFF_ASSOCIATION_REQUIRED closes dialog, clears stale data, PRESERVES PendingUncertainMap, and supports manual recheck", async () => {
    let assocActive = true;
    let rejectCall = 0;

    const controller = createStaffBookingsController({
      api: makeStubApi({
        listStaffBookings: async () => {
          if (!assocActive) {
            throw new ApiError("http", 403, "STAFF_ASSOCIATION_REQUIRED");
          }
          return [makeBooking({ id: "5001" })];
        },
        getStaffBookingDetail: async (id) => {
          if (!assocActive) {
            throw new ApiError("http", 403, "STAFF_ASSOCIATION_REQUIRED");
          }
          return makeDetail({ id });
        },
        rejectStaffBooking: async () => {
          rejectCall++;
          if (rejectCall === 1) throw new ApiError("network");
          return makeBooking({ id: "5001", status: "REJECTED" });
        },
      }),
      runBootstrap: async () => null,
    });

    controller.syncBoundary(makeSession());
    await flushMicrotasks();

    controller.openBooking("5001");
    await flushMicrotasks();

    controller.beginAction("reject");
    await controller.submitAction("reject", "Cơ sở bảo trì");
    assert.equal(controller.getSnapshot().draftState.phase, "unknown");

    // Staff link becomes inactive before reconcile runs
    assocActive = false;
    await controller.reconcileUnknown();

    const snapAfterAssocLost = controller.getSnapshot();
    assert.equal(snapAfterAssocLost.associationRequired, true);
    assert.equal(snapAfterAssocLost.selectedBookingId, null);
    assert.equal(snapAfterAssocLost.listState.data, null);
    // CRITICAL R3 requirement: PendingUncertainMap MUST remain preserved!
    const preserved = getPendingUncertain(
      snapAfterAssocLost.pendingUncertain,
      snapAfterAssocLost.boundary.identity,
      "5001",
    );
    assert.ok(preserved);
    assert.equal(preserved.metadata.reason, "Cơ sở bảo trì");

    // Owner reactivates staff association -> manual recheck restores list & preserved uncertain item
    assocActive = true;
    await controller.recheckAssociation();
    assert.equal(controller.getSnapshot().associationRequired, false);
    assert.equal(controller.getSnapshot().listState.status, "ready");
    assert.ok(
      getPendingUncertain(
        controller.getSnapshot().pendingUncertain,
        controller.getSnapshot().boundary.identity,
        "5001",
      ),
    );
  });

  it("403 FORBIDDEN_ROLE purges state/cache and calls bootstrap() at most once (zero infinite loop if role stays PROVIDER_STAFF)", async () => {
    let bootstrapCalls = 0;
    let listCalls = 0;
    let invalidated = 0;

    const controller = createStaffBookingsController({
      api: makeStubApi({
        listStaffBookings: async () => {
          listCalls++;
          throw new ApiError("http", 403, "FORBIDDEN_ROLE");
        },
      }),
      runBootstrap: async () => {
        bootstrapCalls++;
        // Simulate server /auth/me still returning PROVIDER_STAFF (worst-case loop test)
        return null;
      },
      onInvalidateCache: () => {
        invalidated++;
      },
    });

    const staffSession = makeSession();
    controller.syncBoundary(staffSession);
    await flushMicrotasks();

    assert.equal(listCalls, 1);
    assert.equal(bootstrapCalls, 1);
    assert.equal(invalidated >= 1, true);
    assert.equal(controller.getSnapshot().forbiddenRoleState, "stuck");

    // Re-syncing the same PROVIDER_STAFF session must NOT trigger another GET or bootstrap()!
    controller.syncBoundary(staffSession);
    await flushMicrotasks();
    assert.equal(listCalls, 1);
    assert.equal(bootstrapCalls, 1);

    // When bootstrap transitions user to CUSTOMER -> standard wrong-role boundary takes over
    controller.syncBoundary(makeSession({ role: "CUSTOMER" }));
    assert.equal(controller.getSnapshot().boundary.mode, "wrong-role");
    assert.equal(controller.getSnapshot().forbiddenRoleState, "none");
  });

  it("403 PROVIDER_CONFIRM_FORBIDDEN explains BR-01, syncs detail & list, and keeps reject/complete/no-show usable", async () => {
    let listCalls = 0;
    let detailCalls = 0;
    let rejectCalls = 0;
    let currentStatus: StaffBookingStatus = "PENDING_CONFIRMATION";

    const controller = createStaffBookingsController({
      api: makeStubApi({
        listStaffBookings: async () => {
          listCalls++;
          return [makeBooking({ id: "5001", status: currentStatus })];
        },
        getStaffBookingDetail: async (id) => {
          detailCalls++;
          return makeDetail({ id, status: currentStatus });
        },
        confirmStaffBooking: async () => {
          throw new ApiError("http", 403, "PROVIDER_CONFIRM_FORBIDDEN");
        },
        rejectStaffBooking: async (id) => {
          rejectCalls++;
          currentStatus = "REJECTED";
          return makeBooking({ id, status: "REJECTED" });
        },
      }),
      runBootstrap: async () => null,
    });

    controller.syncBoundary(makeSession());
    await flushMicrotasks();
    controller.openBooking("5001");
    await flushMicrotasks();

    const listBefore = listCalls;
    const detailBefore = detailCalls;

    controller.beginAction("confirm");
    await controller.submitAction("confirm", "");

    const snap = controller.getSnapshot();
    assert.equal(snap.draftState.phase, "idle");
    assert.equal(snap.feedback?.tone, "warning");
    assert.match(snap.feedback?.message ?? "", /BR-01/);
    assert.match(snap.feedback?.message ?? "", /từ chối/i);
    assert.equal(detailCalls, detailBefore + 1);
    assert.equal(listCalls, listBefore + 1);

    // Staff can still execute reject on the same pending booking
    controller.beginAction("reject");
    await controller.submitAction("reject", "Cơ sở chưa mở lại");
    assert.equal(rejectCalls, 1);
    assert.equal(controller.getSnapshot().detailState.data?.status, "REJECTED");
  });

  it("409 conflicts and 404 BOOKING_NOT_FOUND (VT-05) re-sync both detail and list, and single-flight blocks double-submit", async () => {
    let confirmCalls = 0;
    let detailCalls = 0;
    let listCalls = 0;
    const confirmHold = deferred<StaffBooking>();

    const controller = createStaffBookingsController({
      api: makeStubApi({
        listStaffBookings: async () => {
          listCalls++;
          return [makeBooking({ id: "5001" })];
        },
        getStaffBookingDetail: async (id) => {
          detailCalls++;
          if (detailCalls >= 2) {
            throw new ApiError("http", 404, "BOOKING_NOT_FOUND");
          }
          return makeDetail({ id });
        },
        confirmStaffBooking: () => {
          confirmCalls++;
          return confirmHold.promise;
        },
      }),
      runBootstrap: async () => null,
    });

    controller.syncBoundary(makeSession());
    await flushMicrotasks();
    controller.openBooking("5001");
    await flushMicrotasks();

    controller.beginAction("confirm");
    const first = controller.submitAction("confirm", "");
    const duplicate = controller.submitAction("confirm", "");
    assert.equal(confirmCalls, 1);

    confirmHold.reject(new ApiError("http", 404, "BOOKING_NOT_FOUND"));
    await Promise.all([first, duplicate]);

    assert.equal(detailCalls, 2);
    assert.equal(listCalls, 2);
    assert.equal(controller.getSnapshot().detailState.status, "not-found");
    assert.equal(controller.getSnapshot().feedback?.tone, "warning");
  });

  it("createStaffForbiddenRoleGuard deduplicates concurrent calls and allows manual retry", async () => {
    let calls = 0;
    const guard = createStaffForbiddenRoleGuard();
    const first = guard.trigger("gen-1:42:PROVIDER_STAFF", async () => {
      calls++;
    });
    const second = guard.trigger("gen-1:42:PROVIDER_STAFF", async () => {
      calls++;
    });
    assert.equal(await second, "ignored");
    assert.equal(await first, "triggered");
    assert.equal(calls, 1);
    assert.equal(guard.getState(), "stuck");

    guard.resetForManualRetry();
    assert.equal(guard.getState(), "none");
    assert.match(
      getStaffErrorMessage(
        {
          code: "RATE_LIMITED",
          category: "rate-limit",
          outcome: "rate-limited",
          status: 429,
          retryAfterSeconds: 15,
          shouldReconcile: false,
        },
        12,
      ),
      /12 giây/,
    );
  });
});
