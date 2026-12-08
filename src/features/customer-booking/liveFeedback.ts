import { formatMessage, vi } from "../../lib/locale";
import {
  COMPLAINT_REASON_MAX_LENGTH,
  normalizeBookingNote,
  type CreateComplaintInput,
  type CreateReviewInput,
  type LiveBookingErrorCode,
  type LiveBookingErrorInfo,
  type LiveBookingStatus,
  type LiveCustomerComplaint,
  type LiveCustomerReview,
} from "./liveApi";
import { actorIdentityKey, type LiveBookingActor } from "./liveSubmission";

export const ACTIVE_COMPLAINT_STATUSES: ReadonlySet<
  LiveCustomerComplaint["status"]
> = new Set(["OPEN", "IN_REVIEW"]);

const RETRYABLE_FEEDBACK_CODES = new Set<LiveBookingErrorCode>([
  "SESSION_BUSY",
  "RATE_LIMITED",
  "RATE_LIMIT_UNAVAILABLE",
  "INVALID_REQUEST",
  "INVALID_INPUT",
]);

const TERMINAL_RECONCILE_CODES = new Set<LiveBookingErrorCode>([
  "BOOKING_NOT_FOUND",
  "SESSION_ENDED",
  "CUSTOMER_REQUIRED",
]);

function computeCooldownUntil(
  error: Pick<LiveBookingErrorInfo, "retryAfterSeconds">,
  failedAt: number,
): number | null {
  if (
    error.retryAfterSeconds === null ||
    !Number.isFinite(error.retryAfterSeconds) ||
    error.retryAfterSeconds <= 0
  ) {
    return null;
  }
  return failedAt + error.retryAfterSeconds * 1000;
}

export function selectReviewForBooking(
  reviews: readonly LiveCustomerReview[],
  bookingId: string,
): LiveCustomerReview | null {
  return reviews.find((review) => review.bookingId === bookingId) ?? null;
}

export function selectComplaintsForBooking(
  complaints: readonly LiveCustomerComplaint[],
  bookingId: string,
): LiveCustomerComplaint[] {
  return complaints
    .filter((complaint) => complaint.bookingId === bookingId)
    .sort((a, b) => {
      if (b.createdAt !== a.createdAt) {
        return b.createdAt < a.createdAt ? -1 : 1;
      }
      const aId = BigInt(a.id);
      const bId = BigInt(b.id);
      return bId > aId ? 1 : bId < aId ? -1 : 0;
    });
}

export type ReviewEligibility =
  | Readonly<{ eligible: true; reason: null }>
  | Readonly<{
      eligible: false;
      reason: "NOT_COMPLETED" | "ALREADY_REVIEWED";
    }>;

export function evaluateReviewEligibility(
  bookingStatus: LiveBookingStatus,
  existingReview: LiveCustomerReview | null,
): ReviewEligibility {
  if (existingReview !== null) {
    return { eligible: false, reason: "ALREADY_REVIEWED" };
  }
  if (bookingStatus !== "COMPLETED") {
    return { eligible: false, reason: "NOT_COMPLETED" };
  }
  return { eligible: true, reason: null };
}

export type ComplaintEligibility =
  | Readonly<{ eligible: true; reason: null; activeComplaint: null }>
  | Readonly<{
      eligible: false;
      reason: "PENDING_BOOKING";
      activeComplaint: null;
    }>
  | Readonly<{
      eligible: false;
      reason: "ACTIVE_COMPLAINT_EXISTS";
      activeComplaint: LiveCustomerComplaint;
    }>;

export function evaluateComplaintEligibility(
  bookingStatus: LiveBookingStatus,
  bookingComplaints: readonly LiveCustomerComplaint[],
): ComplaintEligibility {
  if (bookingStatus === "PENDING_CONFIRMATION") {
    return {
      eligible: false,
      reason: "PENDING_BOOKING",
      activeComplaint: null,
    };
  }
  const active =
    bookingComplaints.find((complaint) =>
      ACTIVE_COMPLAINT_STATUSES.has(complaint.status),
    ) ?? null;
  if (active) {
    return {
      eligible: false,
      reason: "ACTIVE_COMPLAINT_EXISTS",
      activeComplaint: active,
    };
  }
  return { eligible: true, reason: null, activeComplaint: null };
}

export function validateReviewDraft(
  rating: number,
  comment: string,
): string | null {
  if (!Number.isSafeInteger(rating) || rating < 1 || rating > 5) {
    return vi.booking.live.reviews.validationRating;
  }
  if (comment.includes("\u0000")) {
    return vi.booking.live.reviews.validationCommentNul;
  }
  return null;
}

export function validateComplaintReason(rawReason: string): string | null {
  if (rawReason.includes("\u0000")) {
    return vi.booking.live.complaints.validationNul;
  }
  const trimmed = rawReason.trim();
  if (trimmed.length < 1) {
    return vi.booking.live.complaints.validationEmpty;
  }
  if (trimmed.length > COMPLAINT_REASON_MAX_LENGTH) {
    return vi.booking.live.complaints.validationTooLong;
  }
  return null;
}

// ---------- Review write + uncertain reconcile state machine ----------

export type LiveReviewFlowState =
  | Readonly<{ phase: "idle" }>
  | Readonly<{
      phase: "editing";
      bookingId: string;
      identity: string;
      rating: number;
      comment: string;
      validationError: string | null;
    }>
  | Readonly<{
      phase: "submitting";
      bookingId: string;
      identity: string;
      rating: number;
      comment: string;
      requestId: number;
    }>
  | Readonly<{
      phase: "failed";
      bookingId: string;
      identity: string;
      rating: number;
      comment: string;
      error: LiveBookingErrorInfo;
      failedAt: number;
      cooldownUntil: number | null;
      canRetry: boolean;
    }>
  | Readonly<{
      phase: "unknown";
      bookingId: string;
      identity: string;
      rating: number;
      comment: string;
      error: LiveBookingErrorInfo;
      failedAt: number;
      cooldownUntil: number | null;
      reconcileError: LiveBookingErrorInfo | null;
      reconcileNote: string | null;
    }>
  | Readonly<{
      phase: "reconciling";
      bookingId: string;
      identity: string;
      rating: number;
      comment: string;
      originalError: LiveBookingErrorInfo;
      failedAt: number;
      requestId: number;
    }>
  | Readonly<{
      phase: "succeeded";
      bookingId: string;
      identity: string;
      review: LiveCustomerReview;
      viaReconcile: boolean;
    }>;

export function createInitialReviewFlowState(): LiveReviewFlowState {
  return { phase: "idle" };
}

export function isReviewFlowInFlight(state: LiveReviewFlowState): boolean {
  return state.phase === "submitting" || state.phase === "reconciling";
}

export function reviewCooldownRemainingMs(
  state: LiveReviewFlowState,
  now: number,
): number {
  if (state.phase !== "failed" && state.phase !== "unknown") return 0;
  if (state.cooldownUntil === null || !Number.isFinite(state.cooldownUntil)) {
    return 0;
  }
  return Math.max(0, state.cooldownUntil - now);
}

export function openReviewFlow(
  state: LiveReviewFlowState,
  actor: LiveBookingActor | null,
  booking: Readonly<{ id: string; status: LiveBookingStatus }>,
  existingReview: LiveCustomerReview | null,
):
  | Readonly<{ ok: true; state: LiveReviewFlowState }>
  | Readonly<{ ok: false; state: LiveReviewFlowState }> {
  if (isReviewFlowInFlight(state)) return { ok: false, state };
  if (!actor || actor.role !== "CUSTOMER") return { ok: false, state };
  const identity = actorIdentityKey(actor);
  if (
    state.phase === "unknown" &&
    state.identity === identity &&
    state.bookingId === booking.id
  ) {
    return { ok: true, state };
  }
  const eligibility = evaluateReviewEligibility(booking.status, existingReview);
  if (!eligibility.eligible) return { ok: false, state };
  return {
    ok: true,
    state: {
      phase: "editing",
      bookingId: booking.id,
      identity,
      rating: 5,
      comment: "",
      validationError: null,
    },
  };
}

export function updateReviewDraft(
  state: LiveReviewFlowState,
  patch: Readonly<{ rating?: number; comment?: string }>,
): LiveReviewFlowState {
  if (state.phase === "editing") {
    return {
      ...state,
      rating: patch.rating ?? state.rating,
      comment: patch.comment ?? state.comment,
      validationError: null,
    };
  }
  if (state.phase === "failed" && state.canRetry) {
    return {
      phase: "editing",
      bookingId: state.bookingId,
      identity: state.identity,
      rating: patch.rating ?? state.rating,
      comment: patch.comment ?? state.comment,
      validationError: null,
    };
  }
  return state;
}

export function closeReviewFlow(
  state: LiveReviewFlowState,
): LiveReviewFlowState {
  if (isReviewFlowInFlight(state)) return state;
  // Preserve uncertain lock across dialog close so the user cannot double-submit.
  if (state.phase === "unknown") return state;
  return { phase: "idle" };
}

export function beginReviewSubmit(
  state: LiveReviewFlowState,
  actor: LiveBookingActor | null,
  booking: Readonly<{ id: string; status: LiveBookingStatus }>,
  existingReview: LiveCustomerReview | null,
  requestId: number,
  now: number,
):
  | Readonly<{ ok: true; state: LiveReviewFlowState; input: CreateReviewInput }>
  | Readonly<{ ok: false; state: LiveReviewFlowState }> {
  if (
    state.phase !== "editing" &&
    !(state.phase === "failed" && state.canRetry)
  ) {
    return { ok: false, state };
  }
  if (
    !actor ||
    actor.role !== "CUSTOMER" ||
    actorIdentityKey(actor) !== state.identity ||
    booking.id !== state.bookingId
  ) {
    return { ok: false, state };
  }
  if (reviewCooldownRemainingMs(state, now) > 0) {
    return { ok: false, state };
  }
  const eligibility = evaluateReviewEligibility(booking.status, existingReview);
  if (!eligibility.eligible) {
    return { ok: false, state };
  }
  const validationError = validateReviewDraft(state.rating, state.comment);
  if (validationError) {
    return {
      ok: false,
      state: {
        phase: "editing",
        bookingId: state.bookingId,
        identity: state.identity,
        rating: state.rating,
        comment: state.comment,
        validationError,
      },
    };
  }
  const normalizedComment = normalizeBookingNote(state.comment);
  return {
    ok: true,
    input:
      normalizedComment === null
        ? { rating: state.rating }
        : { rating: state.rating, comment: normalizedComment },
    state: {
      phase: "submitting",
      bookingId: state.bookingId,
      identity: state.identity,
      rating: state.rating,
      comment: state.comment,
      requestId,
    },
  };
}

export function settleReviewSubmit(
  state: LiveReviewFlowState,
  requestId: number,
  identity: string,
  outcome:
    | Readonly<{ kind: "success"; review: LiveCustomerReview }>
    | Readonly<{
        kind: "error";
        error: LiveBookingErrorInfo;
        failedAt: number;
      }>,
): LiveReviewFlowState {
  if (
    state.phase !== "submitting" ||
    state.requestId !== requestId ||
    state.identity !== identity
  ) {
    return state;
  }
  if (outcome.kind === "success") {
    return {
      phase: "succeeded",
      bookingId: state.bookingId,
      identity: state.identity,
      review: outcome.review,
      viaReconcile: false,
    };
  }
  const { error, failedAt } = outcome;
  const cooldownUntil = computeCooldownUntil(error, failedAt);
  if (error.outcome === "unknown") {
    return {
      phase: "unknown",
      bookingId: state.bookingId,
      identity: state.identity,
      rating: state.rating,
      comment: state.comment,
      error,
      failedAt,
      cooldownUntil,
      reconcileError: null,
      reconcileNote: null,
    };
  }
  return {
    phase: "failed",
    bookingId: state.bookingId,
    identity: state.identity,
    rating: state.rating,
    comment: state.comment,
    error,
    failedAt,
    cooldownUntil,
    canRetry: RETRYABLE_FEEDBACK_CODES.has(error.code),
  };
}

export function beginReviewReconcile(
  state: LiveReviewFlowState,
  actor: LiveBookingActor | null,
  requestId: number,
  now: number,
):
  | Readonly<{ ok: true; state: LiveReviewFlowState; bookingId: string }>
  | Readonly<{ ok: false; state: LiveReviewFlowState }> {
  if (state.phase !== "unknown") return { ok: false, state };
  if (
    !actor ||
    actor.role !== "CUSTOMER" ||
    actorIdentityKey(actor) !== state.identity
  ) {
    return { ok: false, state };
  }
  if (reviewCooldownRemainingMs(state, now) > 0) {
    return { ok: false, state };
  }
  return {
    ok: true,
    bookingId: state.bookingId,
    state: {
      phase: "reconciling",
      bookingId: state.bookingId,
      identity: state.identity,
      rating: state.rating,
      comment: state.comment,
      originalError: state.error,
      failedAt: state.failedAt,
      requestId,
    },
  };
}

export type SettleReviewReconcileResult =
  | Readonly<{ state: LiveReviewFlowState; resolution: "ignored" }>
  | Readonly<{
      state: LiveReviewFlowState;
      resolution: "saved";
      review: LiveCustomerReview;
    }>
  | Readonly<{
      state: LiveReviewFlowState;
      resolution: "no-candidate-observed";
    }>
  | Readonly<{
      state: LiveReviewFlowState;
      resolution: "terminal-error";
      error: LiveBookingErrorInfo;
    }>
  | Readonly<{
      state: LiveReviewFlowState;
      resolution: "reconcile-failed";
      error: LiveBookingErrorInfo;
    }>;

export function settleReviewReconcile(
  state: LiveReviewFlowState,
  requestId: number,
  identity: string,
  outcome:
    | Readonly<{ kind: "reviews"; reviews: readonly LiveCustomerReview[] }>
    | Readonly<{
        kind: "error";
        error: LiveBookingErrorInfo;
        failedAt: number;
      }>,
): SettleReviewReconcileResult {
  if (
    state.phase !== "reconciling" ||
    state.requestId !== requestId ||
    state.identity !== identity
  ) {
    return { state, resolution: "ignored" };
  }

  if (outcome.kind === "reviews") {
    const found = selectReviewForBooking(outcome.reviews, state.bookingId);
    if (found) {
      return {
        resolution: "saved",
        review: found,
        state: {
          phase: "succeeded",
          bookingId: state.bookingId,
          identity: state.identity,
          review: found,
          viaReconcile: true,
        },
      };
    }
    // Keep locked in "unknown" so uncertain POST is never auto-retried blindly.
    return {
      resolution: "no-candidate-observed",
      state: {
        phase: "unknown",
        bookingId: state.bookingId,
        identity: state.identity,
        rating: state.rating,
        comment: state.comment,
        error: state.originalError,
        failedAt: state.failedAt,
        cooldownUntil: null,
        reconcileError: null,
        reconcileNote: formatMessage(
          vi.booking.live.reviews.reconcileNoCandidate,
          { bookingId: state.bookingId },
        ),
      },
    };
  }

  const { error, failedAt } = outcome;
  if (TERMINAL_RECONCILE_CODES.has(error.code)) {
    return {
      resolution: "terminal-error",
      error,
      state: { phase: "idle" },
    };
  }
  return {
    resolution: "reconcile-failed",
    error,
    state: {
      phase: "unknown",
      bookingId: state.bookingId,
      identity: state.identity,
      rating: state.rating,
      comment: state.comment,
      error: state.originalError,
      failedAt: state.failedAt,
      cooldownUntil: computeCooldownUntil(error, failedAt),
      reconcileError: error,
      reconcileNote: null,
    },
  };
}

export function recoverAbortedReviewState(
  state: LiveReviewFlowState,
  liveIdentity: string | null,
  failedAt: number,
): LiveReviewFlowState {
  if (state.phase === "idle" || state.phase === "succeeded") return state;
  if (!liveIdentity || liveIdentity !== state.identity) {
    return { phase: "idle" };
  }
  if (state.phase === "submitting") {
    return {
      phase: "unknown",
      bookingId: state.bookingId,
      identity: state.identity,
      rating: state.rating,
      comment: state.comment,
      error: {
        code: "NETWORK_ERROR",
        category: "uncertain",
        outcome: "unknown",
        status: null,
        retryAfterSeconds: null,
        canRetryWithSameKey: false,
        shouldRefreshAvailability: false,
        shouldRefreshBookings: true,
      },
      failedAt,
      cooldownUntil: null,
      reconcileError: null,
      reconcileNote: null,
    };
  }
  if (state.phase === "reconciling") {
    return {
      phase: "unknown",
      bookingId: state.bookingId,
      identity: state.identity,
      rating: state.rating,
      comment: state.comment,
      error: state.originalError,
      failedAt: state.failedAt,
      cooldownUntil: null,
      reconcileError: null,
      reconcileNote: null,
    };
  }
  return state;
}

// ---------- Complaint write + uncertain reconcile state machine ----------

export type LiveComplaintFlowState =
  | Readonly<{ phase: "idle" }>
  | Readonly<{
      phase: "editing";
      bookingId: string;
      identity: string;
      reason: string;
      validationError: string | null;
    }>
  | Readonly<{
      phase: "submitting";
      bookingId: string;
      identity: string;
      reason: string;
      preSubmitComplaintIds: readonly string[];
      requestId: number;
    }>
  | Readonly<{
      phase: "failed";
      bookingId: string;
      identity: string;
      reason: string;
      error: LiveBookingErrorInfo;
      failedAt: number;
      cooldownUntil: number | null;
      canRetry: boolean;
    }>
  | Readonly<{
      phase: "unknown";
      bookingId: string;
      identity: string;
      reason: string;
      preSubmitComplaintIds: readonly string[];
      error: LiveBookingErrorInfo;
      failedAt: number;
      cooldownUntil: number | null;
      reconcileError: LiveBookingErrorInfo | null;
      reconcileNote: string | null;
    }>
  | Readonly<{
      phase: "reconciling";
      bookingId: string;
      identity: string;
      reason: string;
      preSubmitComplaintIds: readonly string[];
      originalError: LiveBookingErrorInfo;
      failedAt: number;
      requestId: number;
    }>
  | Readonly<{
      phase: "succeeded";
      bookingId: string;
      identity: string;
      complaint: LiveCustomerComplaint;
      viaReconcile: boolean;
    }>;

export function createInitialComplaintFlowState(): LiveComplaintFlowState {
  return { phase: "idle" };
}

export function isComplaintFlowInFlight(
  state: LiveComplaintFlowState,
): boolean {
  return state.phase === "submitting" || state.phase === "reconciling";
}

export function complaintCooldownRemainingMs(
  state: LiveComplaintFlowState,
  now: number,
): number {
  if (state.phase !== "failed" && state.phase !== "unknown") return 0;
  if (state.cooldownUntil === null || !Number.isFinite(state.cooldownUntil)) {
    return 0;
  }
  return Math.max(0, state.cooldownUntil - now);
}

export function openComplaintFlow(
  state: LiveComplaintFlowState,
  actor: LiveBookingActor | null,
  booking: Readonly<{ id: string; status: LiveBookingStatus }>,
  bookingComplaints: readonly LiveCustomerComplaint[],
):
  | Readonly<{ ok: true; state: LiveComplaintFlowState }>
  | Readonly<{ ok: false; state: LiveComplaintFlowState }> {
  if (isComplaintFlowInFlight(state)) return { ok: false, state };
  if (!actor || actor.role !== "CUSTOMER") return { ok: false, state };
  const identity = actorIdentityKey(actor);
  if (
    state.phase === "unknown" &&
    state.identity === identity &&
    state.bookingId === booking.id
  ) {
    return { ok: true, state };
  }
  const eligibility = evaluateComplaintEligibility(
    booking.status,
    bookingComplaints,
  );
  if (!eligibility.eligible) return { ok: false, state };
  return {
    ok: true,
    state: {
      phase: "editing",
      bookingId: booking.id,
      identity,
      reason: "",
      validationError: null,
    },
  };
}

export function updateComplaintReason(
  state: LiveComplaintFlowState,
  reason: string,
): LiveComplaintFlowState {
  if (state.phase === "editing") {
    return { ...state, reason, validationError: null };
  }
  if (state.phase === "failed" && state.canRetry) {
    return {
      phase: "editing",
      bookingId: state.bookingId,
      identity: state.identity,
      reason,
      validationError: null,
    };
  }
  return state;
}

export function closeComplaintFlow(
  state: LiveComplaintFlowState,
): LiveComplaintFlowState {
  if (isComplaintFlowInFlight(state)) return state;
  if (state.phase === "unknown") return state;
  return { phase: "idle" };
}

export function beginComplaintSubmit(
  state: LiveComplaintFlowState,
  actor: LiveBookingActor | null,
  booking: Readonly<{ id: string; status: LiveBookingStatus }>,
  bookingComplaints: readonly LiveCustomerComplaint[],
  requestId: number,
  now: number,
):
  | Readonly<{
      ok: true;
      state: LiveComplaintFlowState;
      input: CreateComplaintInput;
    }>
  | Readonly<{ ok: false; state: LiveComplaintFlowState }> {
  if (
    state.phase !== "editing" &&
    !(state.phase === "failed" && state.canRetry)
  ) {
    return { ok: false, state };
  }
  if (
    !actor ||
    actor.role !== "CUSTOMER" ||
    actorIdentityKey(actor) !== state.identity ||
    booking.id !== state.bookingId
  ) {
    return { ok: false, state };
  }
  if (complaintCooldownRemainingMs(state, now) > 0) {
    return { ok: false, state };
  }
  const eligibility = evaluateComplaintEligibility(
    booking.status,
    bookingComplaints,
  );
  if (!eligibility.eligible) {
    return { ok: false, state };
  }
  const validationError = validateComplaintReason(state.reason);
  if (validationError) {
    return {
      ok: false,
      state: {
        phase: "editing",
        bookingId: state.bookingId,
        identity: state.identity,
        reason: state.reason,
        validationError,
      },
    };
  }
  return {
    ok: true,
    input: { reason: state.reason.trim() },
    state: {
      phase: "submitting",
      bookingId: state.bookingId,
      identity: state.identity,
      reason: state.reason,
      preSubmitComplaintIds: bookingComplaints.map((c) => c.id),
      requestId,
    },
  };
}

export function settleComplaintSubmit(
  state: LiveComplaintFlowState,
  requestId: number,
  identity: string,
  outcome:
    | Readonly<{ kind: "success"; complaint: LiveCustomerComplaint }>
    | Readonly<{
        kind: "error";
        error: LiveBookingErrorInfo;
        failedAt: number;
      }>,
): LiveComplaintFlowState {
  if (
    state.phase !== "submitting" ||
    state.requestId !== requestId ||
    state.identity !== identity
  ) {
    return state;
  }
  if (outcome.kind === "success") {
    return {
      phase: "succeeded",
      bookingId: state.bookingId,
      identity: state.identity,
      complaint: outcome.complaint,
      viaReconcile: false,
    };
  }
  const { error, failedAt } = outcome;
  const cooldownUntil = computeCooldownUntil(error, failedAt);
  if (error.outcome === "unknown") {
    return {
      phase: "unknown",
      bookingId: state.bookingId,
      identity: state.identity,
      reason: state.reason,
      preSubmitComplaintIds: state.preSubmitComplaintIds,
      error,
      failedAt,
      cooldownUntil,
      reconcileError: null,
      reconcileNote: null,
    };
  }
  return {
    phase: "failed",
    bookingId: state.bookingId,
    identity: state.identity,
    reason: state.reason,
    error,
    failedAt,
    cooldownUntil,
    canRetry: RETRYABLE_FEEDBACK_CODES.has(error.code),
  };
}

export function beginComplaintReconcile(
  state: LiveComplaintFlowState,
  actor: LiveBookingActor | null,
  requestId: number,
  now: number,
):
  | Readonly<{ ok: true; state: LiveComplaintFlowState; bookingId: string }>
  | Readonly<{ ok: false; state: LiveComplaintFlowState }> {
  if (state.phase !== "unknown") return { ok: false, state };
  if (
    !actor ||
    actor.role !== "CUSTOMER" ||
    actorIdentityKey(actor) !== state.identity
  ) {
    return { ok: false, state };
  }
  if (complaintCooldownRemainingMs(state, now) > 0) {
    return { ok: false, state };
  }
  return {
    ok: true,
    bookingId: state.bookingId,
    state: {
      phase: "reconciling",
      bookingId: state.bookingId,
      identity: state.identity,
      reason: state.reason,
      preSubmitComplaintIds: state.preSubmitComplaintIds,
      originalError: state.error,
      failedAt: state.failedAt,
      requestId,
    },
  };
}

export type SettleComplaintReconcileResult =
  | Readonly<{ state: LiveComplaintFlowState; resolution: "ignored" }>
  | Readonly<{
      state: LiveComplaintFlowState;
      resolution: "saved";
      complaint: LiveCustomerComplaint;
    }>
  | Readonly<{
      state: LiveComplaintFlowState;
      resolution: "no-candidate-observed";
    }>
  | Readonly<{
      state: LiveComplaintFlowState;
      resolution: "terminal-error";
      error: LiveBookingErrorInfo;
    }>
  | Readonly<{
      state: LiveComplaintFlowState;
      resolution: "reconcile-failed";
      error: LiveBookingErrorInfo;
    }>;

export function settleComplaintReconcile(
  state: LiveComplaintFlowState,
  requestId: number,
  identity: string,
  outcome:
    | Readonly<{
        kind: "complaints";
        complaints: readonly LiveCustomerComplaint[];
      }>
    | Readonly<{
        kind: "error";
        error: LiveBookingErrorInfo;
        failedAt: number;
      }>,
): SettleComplaintReconcileResult {
  if (
    state.phase !== "reconciling" ||
    state.requestId !== requestId ||
    state.identity !== identity
  ) {
    return { state, resolution: "ignored" };
  }

  if (outcome.kind === "complaints") {
    const preIds = new Set(state.preSubmitComplaintIds);
    const forBooking = selectComplaintsForBooking(
      outcome.complaints,
      state.bookingId,
    );
    const created = forBooking.find((item) => !preIds.has(item.id)) ?? null;
    if (created) {
      return {
        resolution: "saved",
        complaint: created,
        state: {
          phase: "succeeded",
          bookingId: state.bookingId,
          identity: state.identity,
          complaint: created,
          viaReconcile: true,
        },
      };
    }
    return {
      resolution: "no-candidate-observed",
      state: {
        phase: "unknown",
        bookingId: state.bookingId,
        identity: state.identity,
        reason: state.reason,
        preSubmitComplaintIds: state.preSubmitComplaintIds,
        error: state.originalError,
        failedAt: state.failedAt,
        cooldownUntil: null,
        reconcileError: null,
        reconcileNote: formatMessage(
          vi.booking.live.complaints.reconcileNoCandidate,
          { bookingId: state.bookingId },
        ),
      },
    };
  }

  const { error, failedAt } = outcome;
  if (TERMINAL_RECONCILE_CODES.has(error.code)) {
    return {
      resolution: "terminal-error",
      error,
      state: { phase: "idle" },
    };
  }
  return {
    resolution: "reconcile-failed",
    error,
    state: {
      phase: "unknown",
      bookingId: state.bookingId,
      identity: state.identity,
      reason: state.reason,
      preSubmitComplaintIds: state.preSubmitComplaintIds,
      error: state.originalError,
      failedAt: state.failedAt,
      cooldownUntil: computeCooldownUntil(error, failedAt),
      reconcileError: error,
      reconcileNote: null,
    },
  };
}

export function recoverAbortedComplaintState(
  state: LiveComplaintFlowState,
  liveIdentity: string | null,
  failedAt: number,
): LiveComplaintFlowState {
  if (state.phase === "idle" || state.phase === "succeeded") return state;
  if (!liveIdentity || liveIdentity !== state.identity) {
    return { phase: "idle" };
  }
  if (state.phase === "submitting") {
    return {
      phase: "unknown",
      bookingId: state.bookingId,
      identity: state.identity,
      reason: state.reason,
      preSubmitComplaintIds: state.preSubmitComplaintIds,
      error: {
        code: "NETWORK_ERROR",
        category: "uncertain",
        outcome: "unknown",
        status: null,
        retryAfterSeconds: null,
        canRetryWithSameKey: false,
        shouldRefreshAvailability: false,
        shouldRefreshBookings: true,
      },
      failedAt,
      cooldownUntil: null,
      reconcileError: null,
      reconcileNote: null,
    };
  }
  if (state.phase === "reconciling") {
    return {
      phase: "unknown",
      bookingId: state.bookingId,
      identity: state.identity,
      reason: state.reason,
      preSubmitComplaintIds: state.preSubmitComplaintIds,
      error: state.originalError,
      failedAt: state.failedAt,
      cooldownUntil: null,
      reconcileError: null,
      reconcileNote: null,
    };
  }
  return state;
}
