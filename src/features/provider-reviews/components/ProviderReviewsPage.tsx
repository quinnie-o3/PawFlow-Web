"use client";

import { MessageSquareReply, RefreshCw } from "lucide-react";
import { formatMessage, vi } from "@/lib/locale";
import {
  PROVIDER_REVIEW_RESPONDED_FILTERS,
  PROVIDER_REVIEW_SORTS,
  PROVIDER_REVIEW_VISIBILITY_FILTERS,
  type ProviderReviewRespondedFilter,
  type ProviderReviewSort,
  type ProviderReviewVisibilityFilter,
} from "@/features/provider-workspace/liveApi";
import { getProviderErrorMessage } from "@/features/provider-workspace/lifecycle";
import ProviderLifecycleBanner from "@/features/provider-workspace/components/ProviderLifecycleBanner";
import {
  evaluateProviderReviewRespondEligibility,
  formatProviderReviewDateTime,
  formatProviderReviewSlot,
  hasActiveProviderReviewFilters,
  PROVIDER_REVIEWS_TIME_ZONE,
} from "../reviewLogic";
import { useProviderReviews } from "../useProviderReviews";
import ReviewResponseDialog from "./ReviewResponseDialog";
import styles from "../reviews.module.css";

export default function ProviderReviewsPage() {
  const {
    profileState,
    sessionBoundary,
    profileStatus,
    profile,
    permissions,
    filters,
    listState,
    dialogState,
    activePendingList,
    activePendingIds,
    activeFeedback,
    cooldownSeconds,
    setRatingFilter,
    setVisibilityFilter,
    setRespondedFilter,
    setSort,
    resetFilters,
    goToPage,
    reload,
    openRespondDialog,
    closeRespondDialog,
    changeDraftText,
    submitResponse,
    reconcileResponse,
  } = useProviderReviews();

  const t = vi.provider.reviews;
  const sessionLocale = vi.provider.workspace.session;
  const showDialog =
    dialogState.phase !== "closed" &&
    !sessionBoundary.closeDialog &&
    !sessionBoundary.hidePrivateData;

  const pageData = listState.data;
  const items = pageData?.items ?? [];
  const meta = pageData?.meta ?? null;
  const hasFilters = hasActiveProviderReviewFilters(filters);

  return (
    <div className={styles.page} lang="vi">
      <div className={styles.providerTab}>{t.providerTab}</div>

      <header className={styles.intro}>
        <div>
          <h1 id="provider-reviews-title" tabIndex={-1}>
            {t.title}
          </h1>
          <p>{t.description}</p>
        </div>

        {sessionBoundary.mode === "owner" && !sessionBoundary.hidePrivateData && (
          <button
            type="button"
            className={styles.outlineButton}
            disabled={
              listState.status === "loading" ||
              cooldownSeconds > 0 ||
              sessionBoundary.lockActions
            }
            onClick={reload}
          >
            <RefreshCw aria-hidden="true" size={14} />
            {t.reload}
          </button>
        )}
      </header>

      {sessionBoundary.mode === "session-pending" ? (
        <section className={styles.sessionNotice} role="status" aria-busy="true">
          <p>{sessionLocale.pending}</p>
        </section>
      ) : sessionBoundary.mode === "session-error" ? (
        <section className={styles.sessionNotice} role="alert">
          <h2>{sessionLocale.errorTitle}</h2>
          <p>{sessionLocale.errorDescription}</p>
        </section>
      ) : sessionBoundary.mode === "unauthenticated" ? (
        <section className={styles.sessionNotice} role="status">
          <p>{sessionLocale.unauthenticated}</p>
        </section>
      ) : sessionBoundary.mode === "wrong-role" ? (
        <section className={styles.sessionNotice} role="alert">
          <p>{sessionLocale.wrongRole}</p>
        </section>
      ) : (
        <>
          <p className={styles.help}>{t.liveHint}</p>

          <ProviderLifecycleBanner
            status={profileStatus}
            profile={profile}
            error={profileState.error}
            refreshError={profileState.refreshError}
            reloading={profileState.reloading}
            cooldownSeconds={cooldownSeconds}
            onReload={() => void profileState.reload()}
          />

          {activePendingList.length > 0 && !showDialog && (
            <section className={styles.uncertainBox} role="alert">
              <strong>
                {formatMessage(t.dialog.pendingBannerTitle, {
                  count: activePendingList.length,
                })}
              </strong>
              <p>{t.dialog.pendingBannerDescription}</p>
              <div className={styles.cardActions}>
                {activePendingList.map((entry) => (
                  <button
                    key={entry.reviewId}
                    type="button"
                    className={styles.outlineButton}
                    onClick={() => openRespondDialog(entry.review)}
                  >
                    {formatMessage(t.dialog.openPending, {
                      id: entry.reviewId,
                    })}
                  </button>
                ))}
              </div>
            </section>
          )}

          {activeFeedback && (
            <div
              role={activeFeedback.tone === "error" ? "alert" : "status"}
              className={
                activeFeedback.tone === "success"
                  ? styles.feedbackSuccess
                  : activeFeedback.tone === "warning"
                    ? styles.feedbackWarning
                    : styles.feedbackError
              }
            >
              <p>{activeFeedback.message}</p>
            </div>
          )}

          {profileStatus !== "not-found" && (
            <>
              <section
                className={styles.filterCard}
                aria-label={t.filters.regionLabel}
              >
                <div className={styles.filterGrid}>
                  <label className={styles.filterField}>
                    {t.filters.ratingLabel}
                    <select
                      value={filters.rating === null ? "" : String(filters.rating)}
                      onChange={(event) => {
                        const raw = event.target.value;
                        setRatingFilter(raw === "" ? null : Number(raw));
                      }}
                    >
                      <option value="">{t.filters.ratingAll}</option>
                      {[5, 4, 3, 2, 1].map((rating) => (
                        <option key={rating} value={rating}>
                          {formatMessage(t.filters.ratingOption, { rating })}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className={styles.filterField}>
                    {t.filters.visibilityLabel}
                    <select
                      value={filters.visibility}
                      onChange={(event) =>
                        setVisibilityFilter(
                          event.target.value as ProviderReviewVisibilityFilter,
                        )
                      }
                    >
                      {PROVIDER_REVIEW_VISIBILITY_FILTERS.map((vis) => (
                        <option key={vis} value={vis}>
                          {t.filters.visibility[vis]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className={styles.filterField}>
                    {t.filters.respondedLabel}
                    <select
                      value={filters.responded}
                      onChange={(event) =>
                        setRespondedFilter(
                          event.target.value as ProviderReviewRespondedFilter,
                        )
                      }
                    >
                      {PROVIDER_REVIEW_RESPONDED_FILTERS.map((resp) => (
                        <option key={resp} value={resp}>
                          {t.filters.responded[resp]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className={styles.filterField}>
                    {t.filters.sortLabel}
                    <select
                      value={filters.sort}
                      onChange={(event) =>
                        setSort(event.target.value as ProviderReviewSort)
                      }
                    >
                      {PROVIDER_REVIEW_SORTS.map((sort) => (
                        <option key={sort} value={sort}>
                          {t.filters.sort[sort]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className={styles.filterMeta}>
                  <p className={styles.help} role="status" aria-live="polite">
                    {meta
                      ? formatMessage(t.resultCount, {
                          visible: items.length,
                          total: meta.totalItems,
                          page: meta.page,
                          totalPages: Math.max(1, meta.totalPages),
                        })
                      : ""}
                  </p>
                  {hasFilters && (
                    <button
                      type="button"
                      className={styles.outlineButton}
                      onClick={resetFilters}
                    >
                      {t.resetFilters}
                    </button>
                  )}
                </div>
              </section>

              <section
                className={styles.card}
                aria-busy={listState.status === "loading"}
              >
                {listState.status === "loading" && !pageData ? (
                  <p role="status">{t.loading}</p>
                ) : listState.status === "error" && !pageData ? (
                  <div className={styles.feedbackError} role="alert">
                    <strong>{t.errorTitle}</strong>
                    <p>
                      {getProviderErrorMessage(
                        listState.error,
                        cooldownSeconds,
                      )}
                    </p>
                    <div>
                      <button
                        type="button"
                        className={styles.outlineButton}
                        disabled={cooldownSeconds > 0}
                        onClick={reload}
                      >
                        <RefreshCw aria-hidden="true" size={14} />
                        {t.retry}
                      </button>
                    </div>
                  </div>
                ) : items.length === 0 ? (
                  <div className={styles.emptyState}>
                    <h2>{hasFilters ? t.noResultsTitle : t.emptyTitle}</h2>
                    <p>
                      {hasFilters
                        ? t.noResultsDescription
                        : t.emptyDescription}
                    </p>
                    {hasFilters && (
                      <button
                        type="button"
                        className={styles.outlineButton}
                        onClick={resetFilters}
                      >
                        {t.resetFilters}
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    {listState.status === "error" && listState.error && (
                      <div className={styles.feedbackError} role="alert">
                        <p>
                          {getProviderErrorMessage(
                            listState.error,
                            cooldownSeconds,
                          )}
                        </p>
                      </div>
                    )}

                    <ul className={styles.reviewList}>
                      {items.map((review) => {
                        const eligibility =
                          evaluateProviderReviewRespondEligibility(
                            review,
                            permissions,
                          );
                        const hasPending = activePendingIds.has(review.id);

                        return (
                          <li
                            key={review.id}
                            className={styles.reviewCard}
                            data-review-id={review.id}
                          >
                            <div className={styles.reviewHeader}>
                              <div className={styles.reviewTitleGroup}>
                                <span
                                  className={styles.stars}
                                  aria-label={formatMessage(t.card.ratingLabel, {
                                    rating: review.rating,
                                  })}
                                >
                                  {"★".repeat(review.rating)}
                                  {"☆".repeat(5 - review.rating)}{" "}
                                  <strong>
                                    {formatMessage(t.card.ratingText, {
                                      rating: review.rating,
                                    })}
                                  </strong>
                                </span>
                                <span
                                  className={
                                    review.isVisible
                                      ? styles.badgeVisible
                                      : styles.badgeHidden
                                  }
                                >
                                  {review.isVisible
                                    ? t.card.visibleBadge
                                    : t.card.hiddenBadge}
                                </span>
                                {hasPending && (
                                  <span className={styles.badgeUncertain}>
                                    {t.card.uncertainLockedBadge}
                                  </span>
                                )}
                              </div>
                              <span className={styles.help} role="status" aria-live="polite">
                                {formatMessage(t.card.bookingRef, {
                                  bookingId: review.booking.id,
                                })}
                              </span>
                            </div>

                            <dl className={styles.reviewMeta}>
                              <div>
                                <dt>{t.card.customerLabel}</dt>
                                <dd>{review.customer.fullName}</dd>
                              </div>
                              <div>
                                <dt>{t.card.serviceLabel}</dt>
                                <dd>{review.booking.service.name}</dd>
                              </div>
                              <div>
                                <dt>{t.card.slotLabel}</dt>
                                <dd>
                                  {formatProviderReviewSlot(
                                    review.booking.slot,
                                  )}
                                </dd>
                              </div>
                              <div>
                                <dt>{t.card.createdAtLabel}</dt>
                                <dd>
                                  {formatProviderReviewDateTime(
                                    review.createdAt,
                                  )}{" "}
                                  · {PROVIDER_REVIEWS_TIME_ZONE}
                                </dd>
                              </div>
                            </dl>

                            <p className={styles.commentText}>
                              {review.comment ?? t.card.noComment}
                            </p>

                            {!review.isVisible && (
                              <p className={styles.hiddenNote}>
                                {t.card.hiddenNote}
                              </p>
                            )}

                            {review.response !== null ? (
                              <div className={styles.responseBox}>
                                <div className={styles.responseHeader}>
                                  <strong>{t.card.responseHeading}</strong>
                                  <span>
                                    {review.response.respondedBy
                                      ? `${formatMessage(t.card.respondedBy, {
                                          name: review.response.respondedBy
                                            .fullName,
                                        })} · `
                                      : ""}
                                    {formatMessage(t.card.respondedAt, {
                                      time: `${formatProviderReviewDateTime(
                                        review.response.respondedAt,
                                      )} · ${PROVIDER_REVIEWS_TIME_ZONE}`,
                                    })}
                                  </span>
                                </div>
                                <p className={styles.commentText}>
                                  {review.response.text}
                                </p>
                              </div>
                            ) : (
                              <div className={styles.cardActions}>
                                {hasPending ? (
                                  <button
                                    type="button"
                                    className={styles.primaryButton}
                                    onClick={() => openRespondDialog(review)}
                                  >
                                    {t.card.reopenUncertainAction}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className={styles.primaryButton}
                                    disabled={
                                      !eligibility.eligible ||
                                      sessionBoundary.lockActions
                                    }
                                    onClick={() => openRespondDialog(review)}
                                  >
                                    <MessageSquareReply
                                      aria-hidden="true"
                                      size={14}
                                    />
                                    {t.card.respondAction}
                                  </button>
                                )}
                                {!hasPending &&
                                  eligibility.reason === "LIFECYCLE_LOCKED" && (
                                    <span className={styles.lockHint}>
                                      {t.card.lifecycleLockedHint}
                                    </span>
                                  )}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>

                    {meta && meta.totalPages > 1 && (
                      <nav
                        className={styles.pagination}
                        aria-label={t.pagination.label}
                      >
                        <button
                          type="button"
                          className={styles.outlineButton}
                          disabled={!meta.hasPreviousPage}
                          onClick={() => goToPage(meta.page - 1)}
                        >
                          {t.pagination.previous}
                        </button>
                        <span className={styles.help} role="status" aria-live="polite">
                          {formatMessage(t.pagination.summary, {
                            page: meta.page,
                            totalPages: meta.totalPages,
                          })}
                        </span>
                        <button
                          type="button"
                          className={styles.outlineButton}
                          disabled={!meta.hasNextPage}
                          onClick={() => goToPage(meta.page + 1)}
                        >
                          {t.pagination.next}
                        </button>
                      </nav>
                    )}
                  </>
                )}
              </section>
            </>
          )}
        </>
      )}

      {showDialog && (
        <ReviewResponseDialog
          dialogState={dialogState}
          locked={sessionBoundary.lockActions}
          cooldownSeconds={cooldownSeconds}
          onChangeText={changeDraftText}
          onSubmit={() => void submitResponse()}
          onReconcile={() => void reconcileResponse()}
          onClose={closeRespondDialog}
        />
      )}
    </div>
  );
}
