import test from "node:test";
import assert from "node:assert/strict";
import { vi } from "../../lib/locale";
import type {
  LiveBookingErrorInfo,
  LiveCustomerComplaint,
  LiveCustomerReview,
} from "./liveApi";
import {
  beginComplaintReconcile,
  beginComplaintSubmit,
  beginReviewReconcile,
  beginReviewSubmit,
  closeComplaintFlow,
  closeReviewFlow,
  createInitialComplaintFlowState,
  createInitialReviewFlowState,
  evaluateComplaintEligibility,
  evaluateReviewEligibility,
  openComplaintFlow,
  openReviewFlow,
  recoverAbortedComplaintState,
  recoverAbortedReviewState,
  selectComplaintsForBooking,
  selectReviewForBooking,
  settleComplaintReconcile,
  settleComplaintSubmit,
  settleReviewReconcile,
  settleReviewSubmit,
  updateComplaintReason,
  updateReviewDraft,
  validateComplaintReason,
  validateReviewDraft,
} from "./liveFeedback";

const CUSTOMER_ACTOR = {
  id: "20",
  role: "CUSTOMER" as const,
  generation: "11111111-1111-4111-8111-111111111111",
};
const IDENTITY = `${CUSTOMER_ACTOR.generation}:20:CUSTOMER`;
const OTHER_IDENTITY = "22222222-2222-4222-8222-222222222222:21:CUSTOMER";

function makeReview(
  overrides: Partial<LiveCustomerReview> = {},
): LiveCustomerReview {
  return {
    id: "501",
    bookingId: "9007199254740993",
    rating: 5,
    comment: "Dịch vụ rất chu đáo",
    providerResponse: null,
    respondedAt: null,
    isVisible: true,
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T08:00:00.000Z",
    ...overrides,
  };
}

function makeComplaint(
  overrides: Partial<LiveCustomerComplaint> = {},
): LiveCustomerComplaint {
  return {
    id: "701",
    bookingId: "9007199254740993",
    reason: "Cơ sở bắt đầu trễ 30 phút",
    status: "OPEN",
    adminNote: null,
    resolvedAt: null,
    createdAt: "2026-12-07T09:00:00.000Z",
    updatedAt: "2026-12-07T09:00:00.000Z",
    ...overrides,
  };
}

function makeUnknownError(): LiveBookingErrorInfo {
  return {
    code: "NETWORK_ERROR",
    category: "uncertain",
    outcome: "unknown",
    status: null,
    retryAfterSeconds: null,
    canRetryWithSameKey: false,
    shouldRefreshAvailability: false,
    shouldRefreshBookings: true,
  };
}

test("review and complaint eligibility, selectors, and draft validation enforce exact business rules", () => {
  // Review eligibility: COMPLETED and no existing review
  assert.deepEqual(evaluateReviewEligibility("COMPLETED", null), {
    eligible: true,
    reason: null,
  });
  assert.deepEqual(evaluateReviewEligibility("CONFIRMED", null), {
    eligible: false,
    reason: "NOT_COMPLETED",
  });
  assert.deepEqual(evaluateReviewEligibility("COMPLETED", makeReview()), {
    eligible: false,
    reason: "ALREADY_REVIEWED",
  });

  // Review draft validation
  assert.equal(validateReviewDraft(5, "Rất hài lòng"), null);
  assert.equal(validateReviewDraft(0, ""), vi.booking.live.reviews.validationRating);
  assert.equal(validateReviewDraft(6, ""), vi.booking.live.reviews.validationRating);
  assert.equal(validateReviewDraft(4.5, ""), vi.booking.live.reviews.validationRating);
  assert.equal(
    validateReviewDraft(5, "bad\u0000text"),
    vi.booking.live.reviews.validationCommentNul,
  );

  // Complaint eligibility: non-PENDING_CONFIRMATION & no active OPEN/IN_REVIEW complaint
  assert.deepEqual(evaluateComplaintEligibility("PENDING_CONFIRMATION", []), {
    eligible: false,
    reason: "PENDING_BOOKING",
    activeComplaint: null,
  });
  for (const status of [
    "CONFIRMED",
    "COMPLETED",
    "CANCELLED",
    "REJECTED",
    "NO_SHOW",
  ] as const) {
    assert.deepEqual(evaluateComplaintEligibility(status, []), {
      eligible: true,
      reason: null,
      activeComplaint: null,
    });
  }
  const activeOpen = makeComplaint({ status: "OPEN" });
  assert.equal(
    evaluateComplaintEligibility("COMPLETED", [activeOpen]).eligible,
    false,
  );
  const activeInReview = makeComplaint({ id: "702", status: "IN_REVIEW" });
  assert.equal(
    evaluateComplaintEligibility("COMPLETED", [activeInReview]).eligible,
    false,
  );
  // Resolved/Rejected history permits submitting a new complaint
  assert.deepEqual(
    evaluateComplaintEligibility("COMPLETED", [
      makeComplaint({ id: "701", status: "RESOLVED" }),
      makeComplaint({ id: "702", status: "REJECTED" }),
    ]),
    { eligible: true, reason: null, activeComplaint: null },
  );

  // Complaint reason validation (trimmed 1..2000, no NUL)
  assert.equal(validateComplaintReason("  Lý do hợp lệ  "), null);
  assert.equal(
    validateComplaintReason("   "),
    vi.booking.live.complaints.validationEmpty,
  );
  assert.equal(
    validateComplaintReason("a".repeat(2001)),
    vi.booking.live.complaints.validationTooLong,
  );
  assert.equal(validateComplaintReason("a".repeat(2000)), null);
  assert.equal(
    validateComplaintReason("abc\u0000def"),
    vi.booking.live.complaints.validationNul,
  );

  // Selectors sort complaints newest first with BIGINT tie-breaker
  const sorted = selectComplaintsForBooking(
    [
      makeComplaint({ id: "9007199254740993", createdAt: "2026-12-07T09:00:00.000Z" }),
      makeComplaint({ id: "9007199254740995", createdAt: "2026-12-07T09:00:00.000Z" }),
      makeComplaint({ id: "10", bookingId: "999", createdAt: "2026-12-08T09:00:00.000Z" }),
    ],
    "9007199254740993",
  );
  assert.deepEqual(
    sorted.map((item) => item.id),
    ["9007199254740995", "9007199254740993"],
  );
  assert.equal(
    selectReviewForBooking([makeReview()], "9007199254740993")?.id,
    "501",
  );
  assert.equal(selectReviewForBooking([makeReview()], "999"), null);
});

test("review flow locks submit on uncertain timeout, keeps lock on no-candidate-observed, and resolves on saved", () => {
  const booking = { id: "9007199254740993", status: "COMPLETED" as const };
  const now = 1_700_000_000_000;

  let state = createInitialReviewFlowState();
  const opened = openReviewFlow(state, CUSTOMER_ACTOR, booking, null);
  assert.equal(opened.ok, true);
  state = updateReviewDraft(opened.state, { rating: 4, comment: "  Tốt lắm  " });

  const started = beginReviewSubmit(state, CUSTOMER_ACTOR, booking, null, 1, now);
  assert.equal(started.ok, true);
  if (!started.ok) return;
  assert.deepEqual(started.input, { rating: 4, comment: "Tốt lắm" });

  // Uncertain error locks state in "unknown" and survives closeReviewFlow
  state = settleReviewSubmit(started.state, 1, IDENTITY, {
    kind: "error",
    error: makeUnknownError(),
    failedAt: now + 100,
  });
  assert.equal(state.phase, "unknown");
  assert.equal(closeReviewFlow(state).phase, "unknown");
  // Cannot submit directly while locked in unknown
  assert.equal(
    beginReviewSubmit(state, CUSTOMER_ACTOR, booking, null, 2, now + 200).ok,
    false,
  );

  // Reconcile Check #1: server has no review yet -> no-candidate-observed keeps lock
  const rec1 = beginReviewReconcile(state, CUSTOMER_ACTOR, 2, now + 300);
  assert.equal(rec1.ok, true);
  const res1 = settleReviewReconcile(rec1.state, 2, IDENTITY, {
    kind: "reviews",
    reviews: [],
  });
  assert.equal(res1.resolution, "no-candidate-observed");
  assert.equal(res1.state.phase, "unknown");
  if (res1.state.phase === "unknown") {
    assert.ok(res1.state.reconcileNote?.includes("9007199254740993"));
  }

  // Reconcile Check #2: server now has the review -> saved
  const rec2 = beginReviewReconcile(res1.state, CUSTOMER_ACTOR, 3, now + 400);
  assert.equal(rec2.ok, true);
  const savedReview = makeReview({ rating: 4, comment: "Tốt lắm" });
  const res2 = settleReviewReconcile(rec2.state, 3, IDENTITY, {
    kind: "reviews",
    reviews: [savedReview],
  });
  assert.equal(res2.resolution, "saved");
  assert.equal(res2.state.phase, "succeeded");
  if (res2.state.phase === "succeeded") {
    assert.equal(res2.state.viaReconcile, true);
    assert.equal(res2.state.review.id, "501");
  }

  // Abort recovery: same identity promotes submitting -> unknown; logout/switch purges to idle
  const submitting = beginReviewSubmit(
    updateReviewDraft(opened.state, { rating: 5, comment: "Nice" }),
    CUSTOMER_ACTOR,
    booking,
    null,
    4,
    now + 500,
  );
  assert.equal(submitting.ok, true);
  if (!submitting.ok) return;
  assert.equal(
    recoverAbortedReviewState(submitting.state, IDENTITY, now + 600).phase,
    "unknown",
  );
  assert.deepEqual(
    recoverAbortedReviewState(submitting.state, OTHER_IDENTITY, now + 600),
    { phase: "idle" },
  );
  assert.deepEqual(
    recoverAbortedReviewState(submitting.state, null, now + 600),
    { phase: "idle" },
  );
});

test("complaint flow captures preSubmitComplaintIds, reconciles new complaint vs old resolved ones, and recovers aborts", () => {
  const booking = { id: "9007199254740993", status: "COMPLETED" as const };
  const oldResolved = makeComplaint({
    id: "700",
    status: "RESOLVED",
    adminNote: "Đã xử lý lần 1",
    resolvedAt: "2026-12-06T10:00:00.000Z",
  });
  const now = 1_700_000_000_000;

  let state = createInitialComplaintFlowState();
  const opened = openComplaintFlow(state, CUSTOMER_ACTOR, booking, [oldResolved]);
  assert.equal(opened.ok, true);
  state = updateComplaintReason(opened.state, "  Khiếu nại lần 2  ");

  const started = beginComplaintSubmit(
    state,
    CUSTOMER_ACTOR,
    booking,
    [oldResolved],
    1,
    now,
  );
  assert.equal(started.ok, true);
  if (!started.ok) return;
  assert.deepEqual(started.input, { reason: "Khiếu nại lần 2" });
  if (started.state.phase !== "submitting") return;
  assert.deepEqual(started.state.preSubmitComplaintIds, ["700"]);

  // Uncertain timeout -> unknown, survives close
  state = settleComplaintSubmit(started.state, 1, IDENTITY, {
    kind: "error",
    error: makeUnknownError(),
    failedAt: now + 100,
  });
  assert.equal(state.phase, "unknown");
  assert.equal(closeComplaintFlow(state).phase, "unknown");

  // Reconcile Check #1: only pre-existing resolved complaint #700 exists -> no-candidate-observed!
  const rec1 = beginComplaintReconcile(state, CUSTOMER_ACTOR, 2, now + 200);
  assert.equal(rec1.ok, true);
  const res1 = settleComplaintReconcile(rec1.state, 2, IDENTITY, {
    kind: "complaints",
    complaints: [oldResolved],
  });
  assert.equal(res1.resolution, "no-candidate-observed");
  assert.equal(res1.state.phase, "unknown");

  // Reconcile Check #2: new complaint #701 appears -> saved!
  const rec2 = beginComplaintReconcile(res1.state, CUSTOMER_ACTOR, 3, now + 300);
  assert.equal(rec2.ok, true);
  const newComplaint = makeComplaint({ id: "701", reason: "Khiếu nại lần 2" });
  const res2 = settleComplaintReconcile(rec2.state, 3, IDENTITY, {
    kind: "complaints",
    complaints: [oldResolved, newComplaint],
  });
  assert.equal(res2.resolution, "saved");
  assert.equal(res2.state.phase, "succeeded");
  if (res2.state.phase === "succeeded") {
    assert.equal(res2.state.complaint.id, "701");
    assert.equal(res2.state.viaReconcile, true);
  }

  // Abort recovery preserves preSubmitComplaintIds for same identity and purges on logout
  const recovered = recoverAbortedComplaintState(
    started.state,
    IDENTITY,
    now + 400,
  );
  assert.equal(recovered.phase, "unknown");
  if (recovered.phase === "unknown") {
    assert.deepEqual(recovered.preSubmitComplaintIds, ["700"]);
  }
  assert.deepEqual(
    recoverAbortedComplaintState(started.state, null, now + 400),
    { phase: "idle" },
  );
});
