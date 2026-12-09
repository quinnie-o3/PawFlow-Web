"use client";

import { useId, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, RefreshCw, Search } from "lucide-react";
import { useDebouncedSearch } from "../../../hooks/useDebouncedSearch";
import { formatMessage, vi } from "../../../lib/locale";
import { getPendingUncertain } from "../../../lib/auth/roleBoundary";
import { getAdminErrorMessage } from "../../admin-workspace/liveApi";
import { formatAdminEntityWithId } from "../../admin-workspace/adminLookup";
import {
  ADMIN_REVIEW_VISIBILITY_META,
  formatAdminDateTime,
} from "../../admin-workspace/adminLiveCommon";
import { AdminStatus } from "../../admin-workspace/components/AdminPrimitives";
import AdminLiveDialog from "../../admin-workspace/components/AdminLiveDialog";
import AdminSessionStatus from "../../admin-workspace/components/AdminSessionStatus";
import styles from "../../admin-workspace/admin.module.css";
import {
  ADMIN_REVIEW_VISIBILITY_FILTERS,
  filterAdminReviews,
  type AdminReviewVisibilityFilter,
} from "../adminReviewsLogic";
import { useAdminReviews } from "../useAdminReviews";
import AdminReviewDetails from "./AdminReviewDetails";

export default function AdminReviewsPage() {
  const {
    boundary,
    forbiddenRoleState,
    visibilityFilter,
    listState,
    detailState,
    selectedReviewId,
    summaryReview,
    draftState,
    pendingUncertainMap,
    pendingUncertainList,
    pendingUncertainIds,
    feedback,
    providerNames,
    userNames,
    cooldownSeconds,
    retryingSession,
    setVisibilityFilter,
    reloadList,
    recheckAfterForbiddenRole,
    openReview,
    closeReview,
    retryDetail,
    beginAction,
    cancelAction,
    submitAction,
    reconcileUnknown,
    retrySession,
  } = useAdminReviews();

  const headingId = useId();
  const composingRef = useRef(false);
  const [scopedSearch, setScopedSearch] = useState<{
    identity: string | null;
    query: string;
    draft: string;
  }>({ identity: null, query: "", draft: "" });

  const activeQuery =
    boundary.identity !== null && scopedSearch.identity === boundary.identity
      ? scopedSearch.query
      : "";
  const inputValue =
    boundary.identity !== null && scopedSearch.identity === boundary.identity
      ? scopedSearch.draft
      : "";

  const debouncedQuery = useDebouncedSearch(activeQuery);

  if (boundary.mode !== "authorized" || forbiddenRoleState !== "none") {
    return (
      <AdminSessionStatus
        boundary={boundary}
        forbiddenRoleState={forbiddenRoleState}
        retryingSession={retryingSession}
        cooldownSeconds={cooldownSeconds}
        onRetrySession={() => void retrySession()}
        onRecheckForbiddenRole={() => void recheckAfterForbiddenRole()}
      />
    );
  }

  const t = vi.admin.reviews;
  const live = t.live;
  const allRows = listState.data ?? [];
  const visibleRows = filterAdminReviews(
    allRows,
    visibilityFilter,
    debouncedQuery,
    { providerNames, userNames },
  );
  const isDialogBusy =
    draftState.phase === "submitting" || draftState.phase === "reconciling";
  const showDialog =
    !boundary.closeDialog &&
    selectedReviewId !== null &&
    boundary.identity !== null;

  const selectedUncertain =
    selectedReviewId !== null
      ? getPendingUncertain(
          pendingUncertainMap,
          boundary.identity,
          selectedReviewId,
        )
      : null;

  const dialogTitle = selectedReviewId
    ? formatMessage(live.dialogTitle, { id: selectedReviewId })
    : "";

  function clearFilters() {
    composingRef.current = false;
    setScopedSearch({ identity: boundary.identity, query: "", draft: "" });
    setVisibilityFilter("all");
  }

  return (
    <div className={styles.page}>
      <header className={styles.intro}>
        <div>
          <h1 id={headingId} tabIndex={-1}>
            {t.title}
          </h1>
          <p>{live.description}</p>
        </div>
        <button
          type="button"
          className={styles.secondaryButton}
          disabled={
            boundary.lockActions ||
            cooldownSeconds > 0 ||
            listState.status === "loading"
          }
          onClick={() => void reloadList()}
        >
          <RefreshCw size={14} aria-hidden="true" /> {live.reloadList}
        </button>
      </header>

      {pendingUncertainList.length > 0 && (
        <div className={styles.feedbackWarning} role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <p>
              {formatMessage(live.uncertain.pageBanner, {
                count: pendingUncertainList.length,
              })}
            </p>
            <div className={styles.inlineActions}>
              {pendingUncertainList.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  className={styles.secondaryButton}
                  disabled={isDialogBusy}
                  onClick={() => openReview(entry.key)}
                >
                  {formatMessage(live.uncertain.openPending, {
                    id: entry.key,
                  })}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {feedback && !showDialog && (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          className={
            feedback.tone === "success"
              ? styles.feedbackSuccess
              : feedback.tone === "warning"
                ? styles.feedbackWarning
                : styles.feedbackError
          }
        >
          <p>{feedback.message}</p>
        </div>
      )}

      <div className={styles.filterBar}>
        <div
          className={styles.tabs}
          role="group"
          aria-label={live.filterVisibilityLabel}
        >
          {ADMIN_REVIEW_VISIBILITY_FILTERS.map(
            (filter: AdminReviewVisibilityFilter) => (
              <button
                key={filter}
                type="button"
                aria-pressed={visibilityFilter === filter}
                onClick={() => setVisibilityFilter(filter)}
              >
                {live.visibility[filter]}
              </button>
            ),
          )}
        </div>

        <label className={styles.search}>
          <Search size={15} aria-hidden="true" />
          <span className={styles.srOnly}>{live.searchLabel}</span>
          <input
            type="search"
            placeholder={live.searchPlaceholder}
            value={inputValue}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              const next = event.currentTarget.value;
              setScopedSearch({
                identity: boundary.identity,
                query: next,
                draft: next,
              });
            }}
            onChange={(event) => {
              const next = event.target.value;
              const native = event.nativeEvent as Event & {
                isComposing?: boolean;
              };
              const composing =
                composingRef.current || Boolean(native.isComposing);
              if (composing) {
                setScopedSearch({
                  identity: boundary.identity,
                  query: activeQuery,
                  draft: next,
                });
                return;
              }
              setScopedSearch({
                identity: boundary.identity,
                query: next,
                draft: next,
              });
            }}
          />
        </label>
      </div>

      <section
        className={styles.card}
        aria-labelledby="reviews-list-title"
        aria-busy={listState.status === "loading"}
      >
        <div className={styles.sectionHeading}>
          <div>
            <h2 id="reviews-list-title">{live.listTitle}</h2>
            <p>{live.listDescription}</p>
          </div>
          <p role="status">
            {listState.status === "ready"
              ? formatMessage(live.resultCount, {
                  visible: visibleRows.length,
                  total: allRows.length,
                })
              : ""}
          </p>
        </div>

        {listState.status === "loading" && !listState.data ? (
          <div className={styles.state} role="status">
            <span className={styles.spinner} aria-hidden="true" />
            {live.loading}
          </div>
        ) : listState.status === "error" && !listState.data ? (
          <div className={styles.state}>
            <h3 role="alert">{live.loadErrorTitle}</h3>
            {listState.error && (
              <p>{getAdminErrorMessage(listState.error, cooldownSeconds)}</p>
            )}
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={boundary.lockActions || cooldownSeconds > 0}
              onClick={() => void reloadList()}
            >
              {vi.common.actions.retry}
            </button>
          </div>
        ) : visibleRows.length === 0 ? (
          <div className={styles.state}>
            <h3>
              {allRows.length > 0 ? live.noResultsTitle : live.emptyTitle}
            </h3>
            <p>
              {allRows.length > 0 ? live.noResultsHint : live.emptyDescription}
            </p>
            {(visibilityFilter !== "all" || inputValue.trim() !== "") && (
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={clearFilters}
              >
                {live.clearFilters}
              </button>
            )}
          </div>
        ) : (
          <>
            {listState.status === "error" && listState.error && (
              <div className={styles.feedbackError} role="alert">
                <p>{getAdminErrorMessage(listState.error, cooldownSeconds)}</p>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={boundary.lockActions || cooldownSeconds > 0}
                  onClick={() => void reloadList()}
                >
                  {vi.common.actions.retry}
                </button>
              </div>
            )}
            <div
              className={styles.tableFrame}
              tabIndex={0}
              role="region"
              aria-label={live.tableLabel}
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">{live.columns.id}</th>
                    <th scope="col">{live.columns.booking}</th>
                    <th scope="col">{live.columns.rating}</th>
                    <th scope="col">{live.columns.comment}</th>
                    <th scope="col">{live.columns.createdAt}</th>
                    <th scope="col">{live.columns.visibility}</th>
                    <th scope="col">{live.columns.action}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((review) => (
                    <tr key={review.id}>
                      <td>
                        <span className={styles.idTag}>#{review.id}</span>
                      </td>
                      <th scope="row">
                        #{review.bookingId}
                        <span className={styles.subText}>
                          Cơ sở{" "}
                          {formatAdminEntityWithId(
                            review.booking.providerId,
                            providerNames,
                          )}{" "}
                          · Khách{" "}
                          {formatAdminEntityWithId(
                            review.booking.customerId,
                            userNames,
                          )}
                        </span>
                      </th>
                      <td>
                        {formatMessage(t.starCount, { count: review.rating })}
                      </td>
                      <td>
                        {review.comment ?? live.noComment}
                        <span className={styles.subText}>
                          {review.providerResponse
                            ? live.hasResponse
                            : live.noResponse}
                        </span>
                      </td>
                      <td>{formatAdminDateTime(review.createdAt)}</td>
                      <td>
                        <span className={styles.badgeStack}>
                          <AdminStatus
                            status={
                              review.isVisible
                                ? ADMIN_REVIEW_VISIBILITY_META.visible
                                : ADMIN_REVIEW_VISIBILITY_META.hidden
                            }
                          />
                          {pendingUncertainIds.has(review.id) && (
                            <span
                              className={`${styles.badge} ${styles.warning}`}
                            >
                              {vi.admin.workspace.common.uncertainBadge}
                            </span>
                          )}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className={styles.textButton}
                          aria-label={formatMessage(live.viewDetailsLabel, {
                            id: review.id,
                          })}
                          onClick={() => openReview(review.id)}
                        >
                          {live.viewDetails}{" "}
                          <ArrowRight size={13} aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <p className={styles.listFooter}>{live.footerNotice}</p>
      </section>

      {showDialog && selectedReviewId && (
        <AdminLiveDialog
          title={dialogTitle}
          subtitle={live.dialogSubtitle}
          disableClose={isDialogBusy}
          restoreFocusFallbackId={headingId}
          onClose={closeReview}
        >
          <AdminReviewDetails
            reviewId={selectedReviewId}
            summaryReview={
              detailState.status === "not-found" ? null : summaryReview
            }
            detailState={detailState}
            draftState={draftState}
            pendingUncertainEntry={selectedUncertain}
            feedback={feedback}
            providerNames={providerNames}
            userNames={userNames}
            cooldownSeconds={cooldownSeconds}
            locked={boundary.lockActions}
            onRetryDetail={() => void retryDetail()}
            onBeginAction={beginAction}
            onCancelAction={cancelAction}
            onSubmitAction={(action) => void submitAction(action)}
            onReconcileUnknown={() => void reconcileUnknown()}
          />
        </AdminLiveDialog>
      )}
    </div>
  );
}
