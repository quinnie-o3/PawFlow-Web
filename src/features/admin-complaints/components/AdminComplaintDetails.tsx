"use client";

import { useId } from "react";
import { AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";
import { formatMessage, vi } from "../../../lib/locale";
import {
  getAdminErrorMessage,
  type AdminComplaint,
} from "../../admin-workspace/liveApi";
import {
  formatAdminEntityWithId,
  type AdminEntityNameMap,
} from "../../admin-workspace/adminLookup";
import {
  ADMIN_COMPLAINT_STATUS_META,
  formatAdminDateTime,
} from "../../admin-workspace/adminLiveCommon";
import { AdminStatus } from "../../admin-workspace/components/AdminPrimitives";
import styles from "../../admin-workspace/admin.module.css";
import {
  ADMIN_COMPLAINT_ACTION_LABELS,
  getAdminComplaintActions,
  type AdminComplaintAction,
  type AdminComplaintDetailState,
  type AdminComplaintDraftState,
  type AdminComplaintFeedback,
  type AdminComplaintPendingEntry,
} from "../adminComplaintsLogic";

export default function AdminComplaintDetails({
  complaintId,
  summaryComplaint,
  detailState,
  draftState,
  pendingUncertainEntry,
  feedback,
  userNames,
  cooldownSeconds,
  locked,
  onRetryDetail,
  onBeginAction,
  onChangeAdminNote,
  onCancelAction,
  onSubmitAction,
  onReconcileUnknown,
}: {
  complaintId: string;
  summaryComplaint: AdminComplaint | null;
  detailState: AdminComplaintDetailState;
  draftState: AdminComplaintDraftState;
  pendingUncertainEntry: AdminComplaintPendingEntry | null;
  feedback: AdminComplaintFeedback | null;
  userNames?: AdminEntityNameMap;
  cooldownSeconds: number;
  locked: boolean;
  onRetryDetail: () => void;
  onBeginAction: (action: AdminComplaintAction) => void;
  onChangeAdminNote: (note: string) => void;
  onCancelAction: () => void;
  onSubmitAction: (action: AdminComplaintAction) => void;
  onReconcileUnknown: () => void;
}) {
  const noteFieldId = useId();
  const live = vi.admin.complaints.live;
  const emptyValue = vi.admin.workspace.common.emptyValue;
  const isBusy =
    draftState.phase === "submitting" || draftState.phase === "reconciling";
  const record = detailState.data ?? summaryComplaint;
  const actions = record ? getAdminComplaintActions(record.status) : [];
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
                ADMIN_COMPLAINT_ACTION_LABELS[
                  pendingUncertainEntry.metadata.action
                ],
            })}
          </h3>
          <p>
            {formatMessage(live.uncertain.description, {
              id: complaintId,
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
          <p>
            {formatMessage(live.detailNotFoundDescription, { id: complaintId })}
          </p>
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
                <AdminStatus
                  status={ADMIN_COMPLAINT_STATUS_META[record.status]}
                />
              </dd>
            </div>
            <div>
              <dt>{live.fields.bookingId}</dt>
              <dd className={styles.idTag}>#{record.bookingId}</dd>
            </div>
            <div>
              <dt>{live.fields.createdBy}</dt>
              <dd
                className={
                  userNames?.has(record.createdBy) ? undefined : styles.idTag
                }
              >
                {formatAdminEntityWithId(record.createdBy, userNames)}
              </dd>
            </div>
            <div>
              <dt>{live.fields.reason}</dt>
              <dd className={styles.multilineValue}>{record.reason}</dd>
            </div>
            <div>
              <dt>{live.fields.adminNote}</dt>
              <dd className={styles.multilineValue}>
                {record.adminNote ?? emptyValue}
              </dd>
            </div>
            <div>
              <dt>{live.fields.resolvedBy}</dt>
              <dd
                className={
                  record.resolvedBy && userNames?.has(record.resolvedBy)
                    ? undefined
                    : styles.idTag
                }
              >
                {record.resolvedBy
                  ? formatAdminEntityWithId(record.resolvedBy, userNames)
                  : emptyValue}
              </dd>
            </div>
            <div>
              <dt>{live.fields.resolvedAt}</dt>
              <dd>
                {record.resolvedAt
                  ? formatAdminDateTime(record.resolvedAt)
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
              {actions.length === 0 ? (
                <p className={styles.lockNote}>{live.actions.terminalNotice}</p>
              ) : (
                <>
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
                        <div className={styles.noteField}>
                          <label htmlFor={noteFieldId}>
                            {live.actions.adminNoteLabel}
                          </label>
                          <textarea
                            id={noteFieldId}
                            rows={3}
                            value={draftState.adminNote}
                            placeholder={live.actions.adminNotePlaceholder}
                            disabled={isBusy}
                            onChange={(event) =>
                              onChangeAdminNote(event.target.value)
                            }
                          />
                        </div>
                        {draftState.validationError && (
                          <div className={styles.feedbackError} role="alert">
                            <p>{draftState.validationError}</p>
                          </div>
                        )}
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
                </>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
