"use client";

import { AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";
import { formatMessage, vi } from "../../../lib/locale";
import { getAdminErrorMessage, type AdminProvider } from "../../admin-workspace/liveApi";
import {
  ADMIN_PROVIDER_STATUS_META,
  ADMIN_USER_ROLE_LABELS,
  ADMIN_USER_STATUS_META,
  formatAdminDateTime,
} from "../../admin-workspace/adminLiveCommon";
import { AdminStatus } from "../../admin-workspace/components/AdminPrimitives";
import styles from "../../admin-workspace/admin.module.css";
import {
  ADMIN_PROVIDER_ACTION_LABELS,
  formatAdminProviderRating,
  getAdminProviderActions,
  type AdminProviderAction,
  type AdminProviderDetailState,
  type AdminProviderDraftState,
  type AdminProviderFeedback,
  type AdminProviderPendingEntry,
} from "../adminProvidersLogic";

export default function AdminProviderDetails({
  providerId,
  summaryProvider,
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
  providerId: string;
  summaryProvider: AdminProvider | null;
  detailState: AdminProviderDetailState;
  draftState: AdminProviderDraftState;
  pendingUncertainEntry: AdminProviderPendingEntry | null;
  feedback: AdminProviderFeedback | null;
  cooldownSeconds: number;
  locked: boolean;
  onRetryDetail: () => void;
  onBeginAction: (action: AdminProviderAction) => void;
  onCancelAction: () => void;
  onSubmitAction: (action: AdminProviderAction) => void;
  onReconcileUnknown: () => void;
}) {
  const live = vi.admin.providers.live;
  const emptyValue = vi.admin.workspace.common.emptyValue;
  const isBusy =
    draftState.phase === "submitting" || draftState.phase === "reconciling";
  const record = detailState.data ?? summaryProvider;
  const actions = record ? getAdminProviderActions(record.approvalStatus) : [];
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

      {/* R2 Detail Recovery: ALWAYS render uncertain block & reconcile action even when detailState is loading or error */}
      {pendingUncertainEntry && (
        <section className={styles.uncertainBox} role="alert">
          <h3>
            <AlertTriangle size={16} aria-hidden="true" />
            {formatMessage(live.uncertain.title, {
              action:
                ADMIN_PROVIDER_ACTION_LABELS[
                  pendingUncertainEntry.metadata.action
                ],
            })}
          </h3>
          <p>
            {formatMessage(live.uncertain.description, {
              id: providerId,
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
          <p>{formatMessage(live.detailNotFoundDescription, { id: providerId })}</p>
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
                  status={ADMIN_PROVIDER_STATUS_META[record.approvalStatus]}
                />
              </dd>
            </div>
            <div>
              <dt>{live.fields.businessName}</dt>
              <dd>{record.businessName}</dd>
            </div>
            <div>
              <dt>{live.fields.phone}</dt>
              <dd>{record.phone ?? emptyValue}</dd>
            </div>
            <div>
              <dt>{live.fields.address}</dt>
              <dd>{record.address}</dd>
            </div>
            <div>
              <dt>{live.fields.rating}</dt>
              <dd>
                {formatAdminProviderRating(record.ratingAvg, record.ratingCount)}
              </dd>
            </div>
            <div>
              <dt>{live.fields.description}</dt>
              <dd>{record.description ?? emptyValue}</dd>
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

          <section className={styles.sectionDivider}>
            <h3>{live.fields.ownerSection}</h3>
            <dl className={styles.fields}>
              <div>
                <dt>{live.fields.ownerId}</dt>
                <dd className={styles.idTag}>#{record.owner.id}</dd>
              </div>
              <div>
                <dt>{live.fields.ownerName}</dt>
                <dd>{record.owner.fullName}</dd>
              </div>
              <div>
                <dt>{live.fields.ownerEmail}</dt>
                <dd>{record.owner.email}</dd>
              </div>
              <div>
                <dt>{live.fields.ownerPhone}</dt>
                <dd>{record.owner.phone ?? emptyValue}</dd>
              </div>
              <div>
                <dt>{live.fields.ownerRole}</dt>
                <dd>{ADMIN_USER_ROLE_LABELS[record.owner.role]}</dd>
              </div>
              <div>
                <dt>{live.fields.ownerStatus}</dt>
                <dd>
                  <AdminStatus
                    status={ADMIN_USER_STATUS_META[record.owner.status]}
                  />
                </dd>
              </div>
            </dl>
          </section>

          {detailState.status === "ready" && (
            <section className={styles.sectionDivider}>
              <h3>{live.actions.sectionTitle}</h3>
              {record.approvalStatus === "REJECTED" ? (
                <p className={styles.lockNote}>
                  {live.actions.rejectedReadOnly}
                </p>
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
