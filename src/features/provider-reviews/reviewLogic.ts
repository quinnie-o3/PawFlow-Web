import { vi } from "../../lib/locale";
import {
  countUnicodeCodePoints,
  normalizeProviderReviewResponseText,
  PROVIDER_REVIEW_RESPONSE_MAX_LENGTH,
  type ProviderApiErrorInfo,
  type ProviderReview,
  type ProviderReviewListQuery,
  type ProviderReviewRespondedFilter,
  type ProviderReviewSort,
  type ProviderReviewVisibilityFilter,
} from "../provider-workspace/liveApi";
import type { ProviderLifecyclePermissions } from "../provider-workspace/lifecycle";

export const PROVIDER_REVIEWS_DEFAULT_LIMIT = 10;
export const PROVIDER_REVIEWS_TIME_ZONE = "Asia/Ho_Chi_Minh";

export type ProviderReviewFilters = Readonly<{
  rating: number | null;
  visibility: ProviderReviewVisibilityFilter;
  responded: ProviderReviewRespondedFilter;
  sort: ProviderReviewSort;
  page: number;
  limit: number;
  maxId: string | null;
}>;

export const INITIAL_PROVIDER_REVIEW_FILTERS: ProviderReviewFilters = {
  rating: null,
  visibility: "all",
  responded: "all",
  sort: "newest",
  page: 1,
  limit: PROVIDER_REVIEWS_DEFAULT_LIMIT,
  maxId: null,
};

export function applyProviderReviewFilterChange(
  current: ProviderReviewFilters,
  patch: Partial<
    Pick<ProviderReviewFilters, "rating" | "visibility" | "responded" | "sort">
  >,
): ProviderReviewFilters {
  return {
    ...current,
    ...patch,
    page: 1,
    maxId: null,
  };
}

export function buildProviderReviewListQuery(
  filters: ProviderReviewFilters,
): ProviderReviewListQuery {
  return {
    page: filters.page,
    limit: filters.limit,
    visibility: filters.visibility,
    responded: filters.responded,
    sort: filters.sort,
    ...(filters.rating !== null ? { rating: filters.rating } : {}),
    ...(filters.page > 1 && filters.maxId ? { maxId: filters.maxId } : {}),
  };
}

export function hasActiveProviderReviewFilters(
  filters: ProviderReviewFilters,
): boolean {
  return (
    filters.rating !== null ||
    filters.visibility !== "all" ||
    filters.responded !== "all" ||
    filters.sort !== "newest"
  );
}

export type ProviderReviewRespondEligibility =
  | Readonly<{ eligible: true; reason: null }>
  | Readonly<{
      eligible: false;
      reason: "LIFECYCLE_LOCKED" | "REVIEW_HIDDEN" | "ALREADY_RESPONDED";
    }>;

export function evaluateProviderReviewRespondEligibility(
  review: Pick<ProviderReview, "isVisible" | "response">,
  permissions: Pick<ProviderLifecyclePermissions, "canRespondToReviews"> | null,
): ProviderReviewRespondEligibility {
  if (review.response !== null) {
    return { eligible: false, reason: "ALREADY_RESPONDED" };
  }
  if (!review.isVisible) {
    return { eligible: false, reason: "REVIEW_HIDDEN" };
  }
  if (!permissions?.canRespondToReviews) {
    return { eligible: false, reason: "LIFECYCLE_LOCKED" };
  }
  return { eligible: true, reason: null };
}

export function getResponseDraftCodePointCount(rawText: string): number {
  return countUnicodeCodePoints(normalizeProviderReviewResponseText(rawText));
}

export function validateProviderReviewResponseDraft(
  rawText: string,
): string | null {
  if (rawText.includes("\u0000")) {
    return vi.provider.reviews.dialog.validationNul;
  }
  const normalized = normalizeProviderReviewResponseText(rawText);
  const length = countUnicodeCodePoints(normalized);
  if (length < 1) {
    return vi.provider.reviews.dialog.validationEmpty;
  }
  if (length > PROVIDER_REVIEW_RESPONSE_MAX_LENGTH) {
    return vi.provider.reviews.dialog.validationTooLong;
  }
  return null;
}

export type ProviderReviewReconcileOutcome =
  | "saved"
  | "hidden-observed"
  | "source-observed"
  | "not-found";

/**
 * Evaluates authoritative server review state after an uncertain POST
 * `/providers/me/reviews/:reviewId/response` timeout or 5xx.
 * `source-observed` keeps the submit button LOCKED so the UI never auto-retries.
 */
export function reconcileProviderReviewResponse(
  serverReview: ProviderReview | null,
  expectedReviewId: string,
): ProviderReviewReconcileOutcome {
  if (!serverReview || serverReview.id !== expectedReviewId) {
    return "not-found";
  }
  if (serverReview.response !== null) {
    return "saved";
  }
  if (!serverReview.isVisible) {
    return "hidden-observed";
  }
  return "source-observed";
}

export type PendingProviderReviewUncertain = Readonly<{
  identity: string;
  reviewId: string;
  review: ProviderReview;
  draftText: string;
  error: ProviderApiErrorInfo;
  reconcileError: ProviderApiErrorInfo | null;
  reconcileNote: string | null;
}>;

export type ProviderReviewDialogState =
  | Readonly<{
      phase: "closed";
      review: null;
      draftText: string;
      validationError: string | null;
      submitError: ProviderApiErrorInfo | null;
      reconcileError: ProviderApiErrorInfo | null;
      reconcileNote: string | null;
    }>
  | Readonly<{
      phase: "editing" | "submitting" | "unknown" | "reconciling";
      review: ProviderReview;
      draftText: string;
      validationError: string | null;
      submitError: ProviderApiErrorInfo | null;
      reconcileError: ProviderApiErrorInfo | null;
      reconcileNote: string | null;
    }>;

export const CLOSED_REVIEW_DIALOG_STATE: ProviderReviewDialogState = {
  phase: "closed",
  review: null,
  draftText: "",
  validationError: null,
  submitError: null,
  reconcileError: null,
  reconcileNote: null,
};

export function openReviewResponseDialogState(
  review: ProviderReview,
  existingPending: PendingProviderReviewUncertain | null,
): ProviderReviewDialogState {
  if (existingPending && existingPending.reviewId === review.id) {
    return {
      phase: "unknown",
      review,
      draftText: existingPending.draftText,
      validationError: null,
      submitError: existingPending.error,
      reconcileError: existingPending.reconcileError,
      reconcileNote: existingPending.reconcileNote,
    };
  }
  return {
    phase: "editing",
    review,
    draftText: "",
    validationError: null,
    submitError: null,
    reconcileError: null,
    reconcileNote: null,
  };
}

export function buildProviderReviewReconcileQuery(
  reviewId: string,
  page = 1,
): ProviderReviewListQuery {
  return {
    page,
    limit: 20,
    visibility: "all",
    responded: "all",
    sort: "newest",
    maxId: reviewId,
  };
}

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("vi-VN", {
  timeZone: PROVIDER_REVIEWS_TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function formatProviderReviewDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return DATE_TIME_FORMATTER.format(ms);
}

export function formatProviderReviewSlot(slot: {
  slotDate: string;
  startTime: string;
}): string {
  const parts = slot.slotDate.split("-");
  const dateLabel =
    parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : slot.slotDate;
  return `${dateLabel} · ${slot.startTime.slice(0, 5)}`;
}
