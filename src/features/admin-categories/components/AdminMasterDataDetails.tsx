"use client";

import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { AlertTriangle, CheckCircle2, Pencil, RefreshCw } from "lucide-react";
import { formatMessage, vi } from "../../../lib/locale";
import { getAdminErrorMessage } from "../../admin-workspace/liveApi";
import { formatAdminDateTime } from "../../admin-workspace/adminLiveCommon";
import { AdminStatus } from "../../admin-workspace/components/AdminPrimitives";
import styles from "../../admin-workspace/admin.module.css";
import localStyles from "../adminCategories.module.css";
import {
  ADMIN_MASTER_DATA_STATUS_META,
  buildPetTypeUpdatePayload,
  buildServiceCategoryUpdatePayload,
  getMasterDataStatusActionOption,
  masterDataKindLabel,
  validateMasterDataNameDraft,
  type MasterDataDetailRecord,
  type MasterDataDetailState,
  type MasterDataFeedback,
  type MasterDataKind,
  type MasterDataRecordDraftState,
  type MasterDataRecordLockReason,
  type MasterDataRecordPendingEntry,
  type MasterDataStatusAction,
  type PendingMasterDataCreateEntry,
} from "../adminCategoriesLogic";

function isComposingEnterKey(
  event: KeyboardEvent<HTMLInputElement>,
  isComposing: boolean,
): boolean {
  if (event.key !== "Enter") return false;
  const native = event.nativeEvent as globalThis.KeyboardEvent & {
    keyCode?: number;
  };
  return (
    isComposing ||
    Boolean(native?.isComposing) ||
    native?.keyCode === 229 ||
    event.keyCode === 229
  );
}

export default function AdminMasterDataDetails({
  kind,
  recordId,
  summaryRecord,
  detailState,
  draftState,
  pendingUncertainEntry,
  pendingCreateForCandidate,
  writeLockReason,
  feedback,
  cooldownSeconds,
  locked,
  onRetryDetail,
  onBeginEdit,
  onUpdateEditField,
  onCancelDraft,
  onSubmitUpdate,
  onBeginStatusAction,
  onSubmitStatusAction,
  onReconcileUnknown,
}: {
  kind: MasterDataKind;
  recordId: string;
  summaryRecord: MasterDataDetailRecord | null;
  detailState: MasterDataDetailState;
  draftState: MasterDataRecordDraftState;
  pendingUncertainEntry: MasterDataRecordPendingEntry | null;
  pendingCreateForCandidate: PendingMasterDataCreateEntry | null;
  writeLockReason: MasterDataRecordLockReason | null;
  feedback: MasterDataFeedback | null;
  cooldownSeconds: number;
  locked: boolean;
  onRetryDetail: () => void;
  onBeginEdit: () => void;
  onUpdateEditField: (field: "name" | "description", value: string) => void;
  onCancelDraft: () => void;
  onSubmitUpdate: () => void;
  onBeginStatusAction: (action: MasterDataStatusAction) => void;
  onSubmitStatusAction: (action: MasterDataStatusAction) => void;
  onReconcileUnknown: () => void;
}) {
  const editNameId = useId();
  const editNameHintId = useId();
  const editNameErrorId = useId();
  const editDescId = useId();
  const editDescHintId = useId();
  const editComposingRef = useRef(false);

  const live = vi.admin.categories.live;
  const kindCopy =
    kind === "service-category" ? live.serviceCategories : live.petTypes;
  const kindLabel = masterDataKindLabel(kind);
  const emptyValue = vi.admin.workspace.common.emptyValue;

  const isBusy =
    draftState.phase === "submitting-update" ||
    draftState.phase === "submitting-status" ||
    draftState.phase === "reconciling";
  const record =
    detailState.status === "not-found"
      ? null
      : (detailState.data ?? summaryRecord);
  const statusOption = record
    ? getMasterDataStatusActionOption(record.item.status)
    : null;
  const isWriteLocked = writeLockReason !== null;

  const isEditingThis =
    draftState.recordId === recordId &&
    (draftState.phase === "editing" ||
      draftState.phase === "submitting-update");
  const editEditorSessionKey =
    record !== null &&
    detailState.status === "ready" &&
    !isWriteLocked &&
    isEditingThis
      ? `${draftState.identity ?? ""}:${kind}:${recordId}`
      : null;

  useEffect(() => {
    editComposingRef.current = false;
  }, [editEditorSessionKey]);
  const isConfirmingStatusThis =
    draftState.recordId === recordId &&
    (draftState.phase === "confirming-status" ||
      draftState.phase === "submitting-status");

  const nameValidation = isEditingThis
    ? validateMasterDataNameDraft(kind, draftState.name)
    : null;
  const updateBuild =
    isEditingThis && record
      ? record.kind === "service-category"
        ? buildServiceCategoryUpdatePayload(
            record.item,
            draftState.name,
            draftState.description,
          )
        : buildPetTypeUpdatePayload(record.item, draftState.name)
      : null;

  const liveNameError =
    nameValidation && !nameValidation.valid
      ? nameValidation.reason === "too-long"
        ? formatMessage(live.form.nameTooLongDetail, { max: nameValidation.max })
        : nameValidation.message
      : draftState.validationError;

  const canSubmitEdit =
    !locked &&
    !isBusy &&
    cooldownSeconds === 0 &&
    !isWriteLocked &&
    Boolean(updateBuild?.ok);

  const uncertainActionLabel = pendingUncertainEntry
    ? pendingUncertainEntry.metadata.operationType === "update"
      ? live.uncertain.recordUpdateAction
      : pendingUncertainEntry.metadata.statusAction === "activate"
        ? live.actions.activate
        : live.actions.deactivate
    : "";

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

      {/* Always render uncertain recovery block even when detail is loading, error, or 404 */}
      {pendingUncertainEntry && (
        <section className={styles.uncertainBox} role="alert">
          <h3>
            <AlertTriangle size={16} aria-hidden="true" />
            {formatMessage(live.uncertain.recordTitle, {
              action: uncertainActionLabel,
            })}
          </h3>
          <p>
            {formatMessage(live.uncertain.recordDescription, {
              kind: kindLabel,
              id: recordId,
            })}
          </p>
          <div className={localStyles.payloadSummary}>
            <strong>{live.uncertain.submittedPayloadHeading}</strong>
            {pendingUncertainEntry.metadata.operationType === "update" ? (
              <>
                {pendingUncertainEntry.metadata.submittedPayload.name !==
                  undefined && (
                  <span>
                    {live.uncertain.submittedName}:{" "}
                    {pendingUncertainEntry.metadata.submittedPayload.name}
                  </span>
                )}
                {Object.hasOwn(
                  pendingUncertainEntry.metadata.submittedPayload,
                  "description",
                ) && (
                  <span>
                    {live.uncertain.submittedDescription}:{" "}
                    {pendingUncertainEntry.metadata.submittedPayload
                      .description === null
                      ? live.uncertain.submittedDescriptionCleared
                      : pendingUncertainEntry.metadata.submittedPayload
                          .description}
                  </span>
                )}
              </>
            ) : (
              <span>
                {live.uncertain.submittedStatusTransition}:{" "}
                {
                  ADMIN_MASTER_DATA_STATUS_META[
                    pendingUncertainEntry.metadata.fromStatus
                  ].label
                }{" "}
                →{" "}
                {
                  ADMIN_MASTER_DATA_STATUS_META[
                    pendingUncertainEntry.metadata.targetStatus
                  ].label
                }
              </span>
            )}
          </div>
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

      {pendingCreateForCandidate && (
        <section className={styles.uncertainBox} role="alert">
          <h3>
            <AlertTriangle size={16} aria-hidden="true" />
            {live.uncertain.candidateReadOnlyTitle}
          </h3>
          <p>
            {formatMessage(live.uncertain.candidateReadOnlyDescription, {
              id: recordId,
              kind: kindLabel,
              name: pendingCreateForCandidate.payload.name,
            })}
          </p>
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
          <h3>{kindCopy.detailNotFoundTitle}</h3>
          <p>
            {formatMessage(kindCopy.detailNotFoundDescription, {
              id: recordId,
            })}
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
              <dd className={styles.idTag}>#{record.item.id}</dd>
            </div>
            <div>
              <dt>{live.fields.kind}</dt>
              <dd>{kindLabel}</dd>
            </div>
            <div>
              <dt>{live.fields.status}</dt>
              <dd>
                <AdminStatus
                  status={ADMIN_MASTER_DATA_STATUS_META[record.item.status]}
                />
              </dd>
            </div>
            <div>
              <dt>{live.fields.name}</dt>
              <dd>{record.item.name}</dd>
            </div>
            {record.kind === "service-category" && (
              <div>
                <dt>{live.fields.description}</dt>
                <dd>{record.item.description ?? emptyValue}</dd>
              </div>
            )}
            <div>
              <dt>{live.fields.createdAt}</dt>
              <dd>{formatAdminDateTime(record.item.createdAt)}</dd>
            </div>
            <div>
              <dt>{live.fields.updatedAt}</dt>
              <dd>{formatAdminDateTime(record.item.updatedAt)}</dd>
            </div>
          </dl>

          {detailState.status === "ready" && !isWriteLocked && (
            <>
              <section className={styles.sectionDivider}>
                <h3>{live.form.editSectionTitle}</h3>
                {!isEditingThis ? (
                  <div className={styles.inlineActions}>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      disabled={
                        locked ||
                        isBusy ||
                        cooldownSeconds > 0 ||
                        isConfirmingStatusThis
                      }
                      onClick={onBeginEdit}
                    >
                      <Pencil size={14} aria-hidden="true" />
                      {live.form.editButton}
                    </button>
                  </div>
                ) : (
                  <form
                    className={localStyles.formStack}
                    noValidate
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (editComposingRef.current) return;
                      onSubmitUpdate();
                    }}
                  >
                    <div className={localStyles.field}>
                      <label htmlFor={editNameId}>{live.form.nameLabel}</label>
                      <input
                        id={editNameId}
                        type="text"
                        value={draftState.name}
                        disabled={locked || isBusy}
                        aria-invalid={Boolean(liveNameError)}
                        aria-describedby={
                          liveNameError
                            ? `${editNameErrorId} ${editNameHintId}`
                            : editNameHintId
                        }
                        onCompositionStart={() => {
                          editComposingRef.current = true;
                        }}
                        onCompositionEnd={() => {
                          editComposingRef.current = false;
                        }}
                        onKeyDown={(event) => {
                          if (
                            isComposingEnterKey(event, editComposingRef.current)
                          ) {
                            event.preventDefault();
                          }
                        }}
                        onChange={(event) =>
                          onUpdateEditField("name", event.target.value)
                        }
                      />
                      {nameValidation && (
                        <div className={localStyles.fieldMeta}>
                          <span id={editNameHintId}>
                            {live.form.charCountNote}
                          </span>
                          <span
                            className={
                              nameValidation.count > nameValidation.max
                                ? localStyles.charCounterOver
                                : localStyles.charCounter
                            }
                          >
                            {formatMessage(live.form.charCount, {
                              count: nameValidation.count,
                              max: nameValidation.max,
                            })}
                          </span>
                        </div>
                      )}
                      {liveNameError && (
                        <p
                          id={editNameErrorId}
                          className={localStyles.fieldError}
                          role="alert"
                        >
                          {liveNameError}
                        </p>
                      )}
                    </div>

                    {kind === "service-category" && (
                      <div className={localStyles.field}>
                        <label htmlFor={editDescId}>
                          {live.form.descriptionLabel}
                        </label>
                        <textarea
                          id={editDescId}
                          value={draftState.description}
                          disabled={locked || isBusy}
                          placeholder={live.form.descriptionPlaceholder}
                          aria-describedby={editDescHintId}
                          onCompositionStart={() => {
                            editComposingRef.current = true;
                          }}
                          onCompositionEnd={() => {
                            editComposingRef.current = false;
                          }}
                          onChange={(event) =>
                            onUpdateEditField("description", event.target.value)
                          }
                        />
                        <p id={editDescHintId} className={localStyles.fieldHint}>
                          {live.form.descriptionClearHint}
                        </p>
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

                    {updateBuild &&
                      !updateBuild.ok &&
                      updateBuild.reason === "no-changes" && (
                        <p className={localStyles.fieldHint}>
                          {live.form.noChanges}
                        </p>
                      )}

                    <div className={styles.inlineActions}>
                      <button
                        type="submit"
                        className={styles.primaryButton}
                        disabled={!canSubmitEdit}
                      >
                        {draftState.phase === "submitting-update"
                          ? live.form.savingChanges
                          : live.form.saveChanges}
                      </button>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        disabled={isBusy}
                        onClick={onCancelDraft}
                      >
                        {vi.common.actions.cancel}
                      </button>
                    </div>
                  </form>
                )}
              </section>

              {statusOption && (
                <section className={styles.sectionDivider}>
                  <h3>{live.actions.statusSectionTitle}</h3>
                  <div className={styles.inlineActions}>
                    <button
                      type="button"
                      className={
                        statusOption.tone === "danger"
                          ? styles.dangerButton
                          : styles.primaryButton
                      }
                      disabled={
                        locked ||
                        isBusy ||
                        cooldownSeconds > 0 ||
                        isEditingThis
                      }
                      onClick={() => onBeginStatusAction(statusOption.action)}
                    >
                      {statusOption.label}
                    </button>
                  </div>

                  {isConfirmingStatusThis &&
                    draftState.statusAction === statusOption.action && (
                      <div className={styles.confirmBox}>
                        <h3>
                          {formatMessage(live.actions.confirmHeading, {
                            action: statusOption.label,
                          })}
                        </h3>
                        <p>{statusOption.confirmText}</p>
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
                              statusOption.tone === "danger"
                                ? styles.dangerButton
                                : styles.primaryButton
                            }
                            disabled={locked || isBusy || cooldownSeconds > 0}
                            onClick={() =>
                              onSubmitStatusAction(statusOption.action)
                            }
                          >
                            {draftState.phase === "submitting-status"
                              ? live.actions.submitting
                              : live.actions.confirmSubmit}
                          </button>
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            disabled={isBusy}
                            onClick={onCancelDraft}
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
        </>
      )}
    </div>
  );
}
