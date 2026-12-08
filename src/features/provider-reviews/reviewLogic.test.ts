import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { vi } from "../../lib/locale";
import { getProviderLifecyclePermissions } from "../provider-workspace/lifecycle";
import type { ProviderReview } from "../provider-workspace/liveApi";
import {
  applyProviderReviewFilterChange,
  buildProviderReviewListQuery,
  buildProviderReviewReconcileQuery,
  evaluateProviderReviewRespondEligibility,
  formatProviderReviewDateTime,
  formatProviderReviewSlot,
  getResponseDraftCodePointCount,
  hasActiveProviderReviewFilters,
  INITIAL_PROVIDER_REVIEW_FILTERS,
  openReviewResponseDialogState,
  reconcileProviderReviewResponse,
  validateProviderReviewResponseDraft,
} from "./reviewLogic";

function makeProviderReview(
  overrides: Partial<ProviderReview> = {},
): ProviderReview {
  return {
    id: "9007199254740993",
    rating: 5,
    comment: "Dịch vụ rất sạch sẽ",
    isVisible: true,
    createdAt: "2026-12-07T08:30:00.000Z",
    customer: { fullName: "Nguyễn Minh Anh" },
    booking: {
      id: "5001",
      service: { id: "10", name: "Tắm spa toàn diện" },
      slot: {
        slotDate: "2026-12-07",
        startTime: "09:00:00",
      },
    },
    response: null,
    ...overrides,
  };
}

describe("provider-reviews reviewLogic", () => {
  it("normalizes CRLF/CR and counts Unicode code points accurately including emoji", () => {
    assert.equal(getResponseDraftCodePointCount("  Cảm ơn 🐾\r\nHẹn gặp lại!  "), 21);
    assert.equal(validateProviderReviewResponseDraft("   \r\n  "), vi.provider.reviews.dialog.validationEmpty);
    assert.equal(validateProviderReviewResponseDraft("a\u0000b"), vi.provider.reviews.dialog.validationNul);

    // Exactly 1000 emoji code points (2000 UTF-16 code units) MUST pass
    assert.equal(validateProviderReviewResponseDraft("🐾".repeat(1000)), null);
    // 1001 emoji code points MUST fail
    assert.equal(
      validateProviderReviewResponseDraft("🐾".repeat(1001)),
      vi.provider.reviews.dialog.validationTooLong,
    );
    // CRLF collapses to single LF so 999 chars + \r\n (1 char) = 1000 passes
    assert.equal(
      validateProviderReviewResponseDraft(`${"a".repeat(998)}\r\nb`),
      null,
    );
  });

  it("enforces lifecycle, visibility, and single-response eligibility rules", () => {
    const approved = getProviderLifecyclePermissions("APPROVED");
    const pending = getProviderLifecyclePermissions("PENDING");
    const suspended = getProviderLifecyclePermissions("SUSPENDED");
    const rejected = getProviderLifecyclePermissions("REJECTED");

    const visibleUnresponded = makeProviderReview();
    assert.deepEqual(
      evaluateProviderReviewRespondEligibility(visibleUnresponded, approved),
      { eligible: true, reason: null },
    );

    for (const locked of [pending, suspended, rejected, null]) {
      assert.deepEqual(
        evaluateProviderReviewRespondEligibility(visibleUnresponded, locked),
        { eligible: false, reason: "LIFECYCLE_LOCKED" },
      );
    }

    assert.deepEqual(
      evaluateProviderReviewRespondEligibility(
        makeProviderReview({ isVisible: false }),
        approved,
      ),
      { eligible: false, reason: "REVIEW_HIDDEN" },
    );

    assert.deepEqual(
      evaluateProviderReviewRespondEligibility(
        makeProviderReview({
          response: {
            text: "Cảm ơn quý khách",
            respondedAt: "2026-12-07T09:00:00.000Z",
            respondedBy: { id: "30", fullName: "Chủ cơ sở" },
          },
        }),
        approved,
      ),
      { eligible: false, reason: "ALREADY_RESPONDED" },
    );
  });

  it("resets page and maxId anchor on filter changes and omits maxId on page 1", () => {
    const paged = {
      ...INITIAL_PROVIDER_REVIEW_FILTERS,
      page: 2,
      maxId: "9007199254740993",
      rating: 5,
    };
    assert.equal(hasActiveProviderReviewFilters(INITIAL_PROVIDER_REVIEW_FILTERS), false);
    assert.equal(hasActiveProviderReviewFilters(paged), true);

    const qPage2 = buildProviderReviewListQuery(paged);
    assert.equal(qPage2.page, 2);
    assert.equal(qPage2.maxId, "9007199254740993");
    assert.equal(qPage2.rating, 5);

    const changed = applyProviderReviewFilterChange(paged, {
      visibility: "hidden",
    });
    assert.equal(changed.page, 1);
    assert.equal(changed.maxId, null);
    assert.equal(changed.visibility, "hidden");
    const qPage1 = buildProviderReviewListQuery(changed);
    assert.equal(qPage1.maxId, undefined);

    const recQuery = buildProviderReviewReconcileQuery("9007199254740993", 1);
    assert.equal(recQuery.maxId, "9007199254740993");
    assert.equal(recQuery.visibility, "all");
    assert.equal(recQuery.responded, "all");
  });

  it("reconciles uncertain response outcomes accurately and reopens pending uncertain dialog", () => {
    const id = "9007199254740993";
    assert.equal(
      reconcileProviderReviewResponse(makeProviderReview(), id),
      "source-observed",
    );
    assert.equal(
      reconcileProviderReviewResponse(
        makeProviderReview({ isVisible: false }),
        id,
      ),
      "hidden-observed",
    );
    assert.equal(
      reconcileProviderReviewResponse(
        makeProviderReview({
          response: {
            text: "Cảm ơn bạn",
            respondedAt: "2026-12-07T09:00:00.000Z",
            respondedBy: { id: "30", fullName: "Owner" },
          },
        }),
        id,
      ),
      "saved",
    );
    assert.equal(reconcileProviderReviewResponse(null, id), "not-found");
    assert.equal(
      reconcileProviderReviewResponse(makeProviderReview({ id: "999" }), id),
      "not-found",
    );

    const review = makeProviderReview();
    const freshDialog = openReviewResponseDialogState(review, null);
    assert.equal(freshDialog.phase, "editing");
    assert.equal(freshDialog.draftText, "");

    const restoredDialog = openReviewResponseDialogState(review, {
      identity: "gen:30:PROVIDER_OWNER",
      reviewId: review.id,
      review,
      draftText: "Nội dung đã nhập",
      error: {
        code: "NETWORK_ERROR",
        category: "uncertain",
        outcome: "unknown",
        status: null,
        retryAfterSeconds: null,
        shouldReconcile: true,
      },
      reconcileError: null,
      reconcileNote: "Chưa thấy phản hồi",
    });
    assert.equal(restoredDialog.phase, "unknown");
    assert.equal(restoredDialog.draftText, "Nội dung đã nhập");
    assert.equal(restoredDialog.reconcileNote, "Chưa thấy phản hồi");
  });

  it("formats Vietnam timestamps and slot date/time cleanly", () => {
    assert.match(
      formatProviderReviewDateTime("2026-12-07T08:30:00.000Z"),
      /15:30/,
    );
    assert.equal(
      formatProviderReviewSlot({
        slotDate: "2026-12-07",
        startTime: "09:00:00",
      }),
      "07/12/2026 · 09:00",
    );
  });
});
