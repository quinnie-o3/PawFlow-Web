"use client";

import { AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";
import { formatMessage, vi } from "../../../lib/locale";
import {
  getAdminErrorMessage,
  type AdminReview,
} from "../../admin-workspace/liveApi";
import {
  formatAdminEntityWithId,
  type AdminEntityNameMap,
} from "../../admin-workspace/adminLookup";
import {
  ADMIN_REVIEW_VISIBILITY_META,
  formatAdminDateTime,
} from "../../admin-workspace/adminLiveCommon";
import { AdminStatus } from "../../admin-workspace/components/AdminPrimitives";
import styles from "../../admin-workspace/admin.module.css";
import {
  ADMIN_REVIEW_ACTION_LABELS,
  getAdminReviewActions,
  type AdminReviewAction,
  type AdminReviewDetailState,
  type AdminReviewDraftState,
  type AdminReviewFeedback,
  type AdminReviewPendingEntry,
} from "../adminReviewsLogic";

export default function AdminReviewDetails({
  reviewId,
  summaryReview,
  detailState,
  draftState,
  pendingUncertainEntry,
  feedback,
  providerNames,
  userNames,
  cooldownSeconds,
  locked,
  onRetryDetail,
  onBeginAction,
  onCancelAction,
  onSubmitAction,
  onReconcileUnknown,
}: {
  reviewId: string;
  summaryReview: AdminReview | null;
  detailState: AdminReviewDetailState;
  draftState: AdminReviewDraftState;
  pendingUncertainEntry: AdminReviewPendingEntry | null;
  feedback: AdminReviewFeedback | null;
  providerNames?: AdminEntityNameMap;
  userNames?: AdminEntityNameMap;
  cooldownSeconds: number;
  locked: boolean;
  onRetryDetail: () => void;
  onBeginAction: (action: AdminReviewAction) => void;
  onCancelAction: () => void;
  onSubmitAction: (action: AdminReviewAction) => void;
  onReconcileUnknown: () => void;
}) {
  const live = vi.admin.reviews.live;
  const emptyValue = vi.admin.workspace.common.emptyValue;
  const isBusy =
    draftState.phase === "submitting" || draftState.phase === "reconciling";
  const record = detailState.data ?? summaryReview;
  const actions = record ? getAdminReviewActions(record.isVisible) : [];
  const activeOption =
    draftState.action !== null
      ? actions.find((opt) => opt.action === draftState.action) ?? null
      : null;

  return (
    <div>
      {feedback && (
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
          <CheckCircle2 size={16} aria-hidden="true" />
          <p>{feedback.message}</p>
        </div>
      )}

      {pendingUncertainEntry && (
        <section className={styles.uncertainBox} role="alert">
          <h3>
            <AlertTriangle size={16} aria-hidden="true" />
            {formatMessage(live.uncertain.title, {
              action:
                ADMIN_REVIEW_ACTION_LABELS[
                  pendingUncertainEntry.metadata.action
                ],
            })}
          </h3>
          <p>
            {formatMessage(live.uncertain.description, {
              id: reviewId,
            })}
          </p>
          {draftState.reconcileError && (
            <p>
              {formatMessage(live.uncertain.reconcileFailedPrefix, {
                message: getAdminErrorMessage(
                  draftState.reconcileError,
                  cooldownSeconds,
                ),
              })}
            </p>
          )}
          <div className={styles.inlineActions}>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={locked || isBusy || cooldownSeconds > 0}
              onClick={onReconcileUnknown}
            >
              <RefreshCw size={14} aria-hidden="true" />
              {draftState.phase === "reconciling"
                ? live.uncertain.reconciling
                : live.uncertain.reconcileButton}
            </button>
          </div>
        </section>
      )}

      {detailState.status === "loading" && !detailState.data && (
        <div className={styles.state} role="status">
          <span className={styles.spinner} aria-hidden="true" />
          {live.detailLoading}
        </div>
      )}

      {detailState.status === "not-found" && (
        <div className={styles.state} role="alert">
          <h3>{live.detailNotFoundTitle}</h3>
          <p>{formatMessage(live.detailNotFoundDescription, { id: reviewId })}</p>
        </div>
      )}

      {detailState.status === "error" && (
        <div className={styles.feedbackError} role="alert">
          <div>
            <p>
              <strong>{live.detailErrorTitle}</strong>
            </p>
            {detailState.error && (
              <p>{getAdminErrorMessage(detailState.error, cooldownSeconds)}</p>
            )}
          </div>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={locked || isBusy || cooldownSeconds > 0}
            onClick={onRetryDetail}
          >
            {live.retryDetail}
          </button>
        </div>
      )}

      {record && (
        <>
          <dl className={styles.fields}>
            <div>
              <dt>{live.fields.id}</dt>
              <dd className={styles.idTag}>#{record.id}</dd>
            </div>
            <div>
              <dt>{live.fields.visibility}</dt>
              <dd>
                <AdminStatus
                  status={
                    record.isVisible
                      ? ADMIN_REVIEW_VISIBILITY_META.visible
                      : ADMIN_REVIEW_VISIBILITY_META.hidden
                  }
                />
              </dd>
            </div>
            <div>
              <dt>{live.fields.rating}</dt>
              <dd>
                {formatMessage(vi.admin.reviews.starCount, {
                  count: record.rating,
                })}
              </dd>
            </div>
            <div>
              <dt>{live.fields.bookingId}</dt>
              <dd className={styles.idTag}>#{record.bookingId}</dd>
            </div>
            <div>
              <dt>{live.fields.bookingStatus}</dt>
              <dd>{vi.booking.statuses[record.booking.status]}</dd>
            </div>
            <div>
              <dt>{live.fields.customerId}</dt>
              <dd
                className={
                  userNames?.has(record.booking.customerId)
                    ? undefined
                    : styles.idTag
                }
              >
                {formatAdminEntityWithId(record.booking.customerId, userNames)}
              </dd>
            </div>
            <div>
              <dt>{live.fields.providerId}</dt>
              <dd
                className={
                  providerNames?.has(record.booking.providerId)
                    ? undefined
                    : styles.idTag
                }
              >
                {formatAdminEntityWithId(
                  record.booking.providerId,
                  providerNames,
                )}
              </dd>
            </div>
            <div>
              <dt>{live.fields.serviceId}</dt>
              <dd className={styles.idTag}>#{record.booking.serviceId}</dd>
            </div>
            <div>
              <dt>{live.fields.comment}</dt>
              <dd className={styles.multilineValue}>
                {record.comment ?? live.noComment}
              </dd>
            </div>
            <div>
              <dt>{live.fields.providerResponse}</dt>
              <dd className={styles.multilineValue}>
                {record.providerResponse ?? live.noResponse}
              </dd>
            </div>
            <div>
              <dt>{live.fields.respondedBy}</dt>
              <dd>
                {record.respondedBy
                  ? `${record.respondedBy.fullName} (#${record.respondedBy.id})`
                  : emptyValue}
              </dd>
            </div>
            <div>
              <dt>{live.fields.respondedAt}</dt>
              <dd>
                {record.respondedAt
                  ? formatAdminDateTime(record.respondedAt)
                  : emptyValue}
              </dd>
            </div>
            <div>
              <dt>{live.fields.createdAt}</dt>
              <dd>{formatAdminDateTime(record.createdAt)}</dd>
            </div>
            <div>
              <dt>{live.fields.updatedAt}</dt>
              <dd>{formatAdminDateTime(record.updatedAt)}</dd>
            </div>
          </dl>

          {detailState.status === "ready" && (
            <section className={styles.sectionDivider}>
              <h3>{live.actions.sectionTitle}</h3>
              <div className={styles.inlineActions}>
                {actions.map((option) => (
                  <button
                    key={option.action}
                    type="button"
                    className={
                      option.tone === "danger"
                        ? styles.dangerButton
                        : styles.primaryButton
                    }
                    disabled={
                      locked ||
                      isBusy ||
                      cooldownSeconds > 0 ||
                      Boolean(pendingUncertainEntry)
                    }
                    onClick={() => onBeginAction(option.action)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              {activeOption &&
                (draftState.phase === "confirming" ||
                  draftState.phase === "submitting") && (
                  <div className={styles.confirmBox}>
                    <h3>
                      {formatMessage(live.actions.confirmHeading, {
                        action: activeOption.label,
                      })}
                    </h3>
                    <p>{activeOption.confirmText}</p>
                    {draftState.error && (
                      <div className={styles.feedbackError} role="alert">
                        <p>
                          {getAdminErrorMessage(
                            draftState.error,
                            cooldownSeconds,
                          )}
                        </p>
                      </div>
                    )}
                    <div className={styles.inlineActions}>
                      <button
                        type="button"
                        className={
                          activeOption.tone === "danger"
                            ? styles.dangerButton
                            : styles.primaryButton
                        }
                        disabled={locked || isBusy || cooldownSeconds > 0}
                        onClick={() => onSubmitAction(activeOption.action)}
                      >
                        {draftState.phase === "submitting"
                          ? live.actions.submitting
                          : live.actions.confirmSubmit}
                      </button>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        disabled={isBusy}
                        onClick={onCancelAction}
                      >
                        {vi.common.actions.cancel}
                      </button>
                    </div>
                  </div>
                )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
