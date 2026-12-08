"use client";

import { RefreshCw } from "lucide-react";
import { formatMessage, vi } from "@/lib/locale";
import {
  PROVIDER_REVIEW_RESPONSE_MAX_LENGTH,
} from "@/features/provider-workspace/liveApi";
import { getProviderErrorMessage } from "@/features/provider-workspace/lifecycle";
import ProviderWorkspaceDialog from "@/features/provider-workspace/components/ProviderWorkspaceDialog";
import {
  getResponseDraftCodePointCount,
  type ProviderReviewDialogState,
} from "../reviewLogic";
import styles from "../reviews.module.css";

export default function ReviewResponseDialog({
  dialogState,
  locked,
  cooldownSeconds,
  onChangeText,
  onSubmit,
  onReconcile,
  onClose,
}: {
  dialogState: Exclude<ProviderReviewDialogState, { phase: "closed" }>;
  locked: boolean;
  cooldownSeconds: number;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  onReconcile: () => void;
  onClose: () => void;
}) {
  const t = vi.provider.reviews.dialog;
  const { review, phase, draftText } = dialogState;
  const busy = phase === "submitting" || phase === "reconciling";
  const isUncertain = phase === "unknown" || phase === "reconciling";
  const charCount = getResponseDraftCodePointCount(draftText);

  return (
    <ProviderWorkspaceDialog
      title={formatMessage(t.title, { id: review.id })}
      subtitle={t.subtitle}
      disableClose={busy}
      restoreFocusFallbackId="provider-reviews-title"
      onClose={onClose}
    >
      <div className={styles.dialogForm}>
        <div className={styles.dialogSummary}>
          <strong>
            {formatMessage(t.reviewSummary, {
              customer: review.customer.fullName,
              rating: review.rating,
              service: review.booking.service.name,
            })}
          </strong>
          {review.comment && (
            <p className={styles.commentText}>{review.comment}</p>
          )}
        </div>

        {isUncertain && (
          <div className={styles.uncertainBox} role="alert">
            <strong>{t.uncertainTitle}</strong>
            <p>{formatMessage(t.uncertainDescription, { id: review.id })}</p>
            {dialogState.reconcileNote && (
              <p role="status">{dialogState.reconcileNote}</p>
            )}
            {dialogState.reconcileError && (
              <p>
                {getProviderErrorMessage(
                  dialogState.reconcileError,
                  cooldownSeconds,
                )}
              </p>
            )}
          </div>
        )}

        <div className={styles.dialogField}>
          <label htmlFor="provider-review-response-text">{t.fieldLabel}</label>
          <textarea
            id="provider-review-response-text"
            value={draftText}
            placeholder={t.placeholder}
            disabled={locked || busy || isUncertain}
            readOnly={isUncertain}
            aria-invalid={Boolean(dialogState.validationError)}
            aria-describedby={
              dialogState.validationError
                ? "provider-review-response-error provider-review-response-counter"
                : "provider-review-response-counter"
            }
            onChange={(event) => onChangeText(event.target.value)}
          />
          <span id="provider-review-response-counter" className={styles.counter}>
            {formatMessage(t.counter, {
              count: charCount,
              max: PROVIDER_REVIEW_RESPONSE_MAX_LENGTH,
            })}
          </span>
        </div>

        {dialogState.validationError && (
          <p
            id="provider-review-response-error"
            className={styles.feedbackError}
            role="alert"
          >
            {dialogState.validationError}
          </p>
        )}

        {!isUncertain && dialogState.submitError && (
          <p className={styles.feedbackError} role="alert">
            {getProviderErrorMessage(dialogState.submitError, cooldownSeconds)}
          </p>
        )}

        <div className={styles.dialogActions}>
          {isUncertain ? (
            <button
              type="button"
              className={styles.primaryButton}
              disabled={locked || busy || cooldownSeconds > 0}
              onClick={onReconcile}
            >
              <RefreshCw aria-hidden="true" size={14} />
              {phase === "reconciling" ? t.reconciling : t.reconcileAction}
            </button>
          ) : (
            <button
              type="button"
              className={styles.primaryButton}
              disabled={locked || busy || cooldownSeconds > 0}
              onClick={onSubmit}
            >
              {phase === "submitting" ? t.submitting : t.submit}
            </button>
          )}
          <button
            type="button"
            className={styles.outlineButton}
            disabled={busy}
            onClick={onClose}
          >
            {t.cancel}
          </button>
        </div>
      </div>
    </ProviderWorkspaceDialog>
  );
}
