"use client";

import { AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";
import { formatMessage, vi } from "../../../lib/locale";
import { getAdminErrorMessage, type AdminUser } from "../../admin-workspace/liveApi";
import {
  ADMIN_USER_ROLE_LABELS,
  ADMIN_USER_STATUS_META,
  formatAdminDateTime,
} from "../../admin-workspace/adminLiveCommon";
import { AdminStatus } from "../../admin-workspace/components/AdminPrimitives";
import styles from "../../admin-workspace/admin.module.css";
import {
  ADMIN_USER_ACTION_LABELS,
  evaluateAdminUserActionGuard,
  type AdminUserAction,
  type AdminUserDetailState,
  type AdminUserDraftState,
  type AdminUserFeedback,
  type AdminUserPendingEntry,
} from "../adminUsersLogic";

export default function AdminUserDetails({
  userId,
  currentAdminUserId,
  summaryUser,
  detailState,
  draftState,
  pendingUncertainEntry,
  feedback,
  cooldownSeconds,
  locked,
  onRetryDetail,
  onBeginAction,
  onCancelAction,
  onSubmitAction,
  onReconcileUnknown,
}: {
  userId: string;
  currentAdminUserId: string | null;
  summaryUser: AdminUser | null;
  detailState: AdminUserDetailState;
  draftState: AdminUserDraftState;
  pendingUncertainEntry: AdminUserPendingEntry | null;
  feedback: AdminUserFeedback | null;
  cooldownSeconds: number;
  locked: boolean;
  onRetryDetail: () => void;
  onBeginAction: (action: AdminUserAction) => void;
  onCancelAction: () => void;
  onSubmitAction: (action: AdminUserAction) => void;
  onReconcileUnknown: () => void;
}) {
  const live = vi.admin.users.live;
  const emptyValue = vi.admin.workspace.common.emptyValue;
  const isBusy =
    draftState.phase === "submitting" || draftState.phase === "reconciling";
  const record = detailState.data ?? summaryUser;
  const actionGuard = record
    ? evaluateAdminUserActionGuard(record, currentAdminUserId)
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

      {/* R2 Detail Recovery: ALWAYS render uncertain block & reconcile button even when detailState is loading or error */}
      {pendingUncertainEntry && (
        <section className={styles.uncertainBox} role="alert">
          <h3>
            <AlertTriangle size={16} aria-hidden="true" />
            {formatMessage(live.uncertain.title, {
              action:
                ADMIN_USER_ACTION_LABELS[pendingUncertainEntry.metadata.action],
            })}
          </h3>
          <p>{formatMessage(live.uncertain.description, { id: userId })}</p>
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
          <p>{formatMessage(live.detailNotFoundDescription, { id: userId })}</p>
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
              <dt>{live.fields.status}</dt>
              <dd>
                <AdminStatus status={ADMIN_USER_STATUS_META[record.status]} />
              </dd>
            </div>
            <div>
              <dt>{live.fields.fullName}</dt>
              <dd>
                {record.fullName}
                {currentAdminUserId !== null &&
                  record.id === currentAdminUserId && (
                    <span className={styles.subText}>{live.selfBadge}</span>
                  )}
              </dd>
            </div>
            <div>
              <dt>{live.fields.email}</dt>
              <dd>{record.email}</dd>
            </div>
            <div>
              <dt>{live.fields.phone}</dt>
              <dd>{record.phone ?? emptyValue}</dd>
            </div>
            <div>
              <dt>{live.fields.role}</dt>
              <dd>{ADMIN_USER_ROLE_LABELS[record.role]}</dd>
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

          {detailState.status === "ready" && actionGuard && (
            <section className={styles.sectionDivider}>
              <h3>{live.actions.sectionTitle}</h3>
              {!actionGuard.allowed ? (
                <p className={styles.lockNote}>{actionGuard.lockMessage}</p>
              ) : (
                <>
                  <div className={styles.inlineActions}>
                    <button
                      type="button"
                      className={
                        actionGuard.tone === "danger"
                          ? styles.dangerButton
                          : styles.primaryButton
                      }
                      disabled={
                        locked ||
                        isBusy ||
                        cooldownSeconds > 0 ||
                        Boolean(pendingUncertainEntry)
                      }
                      onClick={() => onBeginAction(actionGuard.action)}
                    >
                      {actionGuard.label}
                    </button>
                  </div>

                  {draftState.action === actionGuard.action &&
                    (draftState.phase === "confirming" ||
                      draftState.phase === "submitting") && (
                      <div className={styles.confirmBox}>
                        <h3>
                          {formatMessage(live.actions.confirmHeading, {
                            action: actionGuard.label,
                          })}
                        </h3>
                        <p>{actionGuard.confirmText}</p>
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
                              actionGuard.tone === "danger"
                                ? styles.dangerButton
                                : styles.primaryButton
                            }
                            disabled={locked || isBusy || cooldownSeconds > 0}
                            onClick={() => onSubmitAction(actionGuard.action)}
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
                </>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
