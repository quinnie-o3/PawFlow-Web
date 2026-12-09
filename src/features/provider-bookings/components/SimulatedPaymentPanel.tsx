"use client";

import { useId, useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, QrCode, RefreshCw } from "lucide-react";
import { formatMessage, vi } from "@/lib/locale";
import {
  PROVIDER_PAYMENT_METHODS,
  PROVIDER_PAYMENT_STATUSES,
  type ProviderApiErrorInfo,
  type ProviderPayment,
  type ProviderPaymentMethod,
  type ProviderPaymentStatus,
  type UpsertProviderPaymentInput,
} from "../../provider-workspace/liveApi";
import { getProviderErrorMessage } from "../../provider-workspace/lifecycle";
import { formatBookingTimestamp, formatVndAmount } from "../bookingLogic";
import {
  buildSimulatedQrTransferReference,
  generateDeterministicQrMatrix,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  SIMULATED_QR_SIZE,
  type PendingUnknownPaymentEntry,
} from "../paymentLogic";
import styles from "../bookings.module.css";

type PaymentFeedbackMessage = Readonly<{
  tone: "success" | "warning" | "error";
  message: string;
}>;

export default function SimulatedPaymentPanel({
  bookingId,
  bookedPrice,
  payment,
  paymentLoadError = null,
  pendingUnknown = null,
  busy = false,
  reconciling = false,
  locked = false,
  cooldownSeconds = 0,
  feedback = null,
  submitError = null,
  onSubmit,
  onReconcile,
  onRetryPayments,
}: {
  bookingId: string;
  bookedPrice: string;
  payment: ProviderPayment | null;
  paymentLoadError?: ProviderApiErrorInfo | null;
  pendingUnknown?: PendingUnknownPaymentEntry | null;
  busy?: boolean;
  reconciling?: boolean;
  locked?: boolean;
  cooldownSeconds?: number;
  feedback?: PaymentFeedbackMessage | null;
  submitError?: ProviderApiErrorInfo | null;
  onSubmit: (input: UpsertProviderPaymentInput) => void;
  onReconcile?: () => void;
  onRetryPayments?: () => void;
}) {
  const statusId = useId();
  const methodId = useId();

  const initialStatus: ProviderPaymentStatus =
    pendingUnknown?.expected.paymentStatus ??
    payment?.paymentStatus ??
    "UNPAID";
  const initialMethod: ProviderPaymentMethod | "" =
    pendingUnknown?.expected.method !== undefined
      ? (pendingUnknown.expected.method ?? "")
      : (payment?.method ?? "");

  const [draft, setDraft] = useState<{
    syncKey: string;
    paymentStatus: ProviderPaymentStatus;
    method: ProviderPaymentMethod | "";
  }>(() => ({
    syncKey: `${bookingId}:${payment?.updatedAt ?? "none"}:${pendingUnknown ? "u" : "n"}`,
    paymentStatus: initialStatus,
    method: initialMethod,
  }));

  const currentSyncKey = `${bookingId}:${payment?.updatedAt ?? "none"}:${pendingUnknown ? "u" : "n"}`;
  const effectiveStatus =
    draft.syncKey === currentSyncKey ? draft.paymentStatus : initialStatus;
  const effectiveMethod =
    draft.syncKey === currentSyncKey ? draft.method : initialMethod;

  const isUnknown = pendingUnknown !== null;
  const controlsDisabled =
    busy || reconciling || locked || cooldownSeconds > 0 || isUnknown;

  const qrMatrix = useMemo(
    () => generateDeterministicQrMatrix(bookingId, bookedPrice),
    [bookingId, bookedPrice],
  );
  const transferRef = buildSimulatedQrTransferReference(bookingId);
  const formattedAmount = formatVndAmount(bookedPrice);
  const showQrCard = effectiveMethod === "QR";

  const t = vi.provider.bookings.payment;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (controlsDisabled) return;
    onSubmit({
      paymentStatus: effectiveStatus,
      method: effectiveMethod === "" ? null : effectiveMethod,
    });
  }

  const currentBadgeClass =
    payment?.paymentStatus === "PAID"
      ? styles.paymentPaid
      : payment?.paymentStatus === "FAILED"
        ? styles.paymentFailed
        : styles.paymentUnpaid;

  return (
    <section
      className={styles.paymentPanel}
      aria-labelledby={`payment-panel-title-${bookingId}`}
      aria-busy={busy || reconciling}
    >
      <div className={styles.paymentHeader}>
        <div>
          <h3 id={`payment-panel-title-${bookingId}`}>{t.title}</h3>
          <p className={styles.actionHint}>{t.description}</p>
        </div>
        <span className={`${styles.paymentBadge} ${currentBadgeClass}`}>
          {payment ? PAYMENT_STATUS_LABELS[payment.paymentStatus] : t.notRecorded}
        </span>
      </div>

      {paymentLoadError && !payment && (
        <div className={styles.warning} role="alert">
          <AlertTriangle aria-hidden="true" size={16} />
          <div className={styles.warningBody}>
            <p>{t.loadErrorBanner}</p>
            {onRetryPayments && (
              <div className={styles.inlineActions}>
                <button
                  type="button"
                  className={styles.softButton}
                  disabled={busy || reconciling || locked || cooldownSeconds > 0}
                  onClick={onRetryPayments}
                >
                  <RefreshCw aria-hidden="true" size={14} />
                  {t.retryLoad}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {feedback && (
        <p
          role={feedback.tone === "error" ? "alert" : "status"}
          className={
            feedback.tone === "error"
              ? styles.error
              : feedback.tone === "warning"
                ? styles.warning
                : styles.success
          }
        >
          {feedback.message}
        </p>
      )}

      <dl className={styles.paymentFacts}>
        <div>
          <dt>{t.amountLabel}</dt>
          <dd>
            <strong>{formattedAmount}</strong>
          </dd>
        </div>
        <div>
          <dt>{t.paidAtLabel}</dt>
          <dd>
            {payment?.paidAt
              ? `${formatBookingTimestamp(payment.paidAt)} (Asia/Ho_Chi_Minh)`
              : t.paidAtEmpty}
          </dd>
        </div>
      </dl>

      <form onSubmit={handleSubmit} className={styles.paymentForm}>
        <div className={styles.paymentFieldGrid}>
          <label htmlFor={statusId} className={styles.fieldLabel}>
            <span>{t.statusLabel}</span>
            <select
              id={statusId}
              value={effectiveStatus}
              disabled={controlsDisabled}
              onChange={(event) =>
                setDraft({
                  syncKey: currentSyncKey,
                  paymentStatus: event.target.value as ProviderPaymentStatus,
                  method: effectiveMethod,
                })
              }
            >
              {PROVIDER_PAYMENT_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {PAYMENT_STATUS_LABELS[status]}
                </option>
              ))}
            </select>
          </label>

          <label htmlFor={methodId} className={styles.fieldLabel}>
            <span>{t.methodLabel}</span>
            <select
              id={methodId}
              value={effectiveMethod}
              disabled={controlsDisabled}
              onChange={(event) =>
                setDraft({
                  syncKey: currentSyncKey,
                  paymentStatus: effectiveStatus,
                  method: event.target.value as ProviderPaymentMethod | "",
                })
              }
            >
              <option value="">{t.methods.NONE}</option>
              {PROVIDER_PAYMENT_METHODS.map((method) => (
                <option key={method} value={method}>
                  {PAYMENT_METHOD_LABELS[method]}
                </option>
              ))}
            </select>
          </label>
        </div>

        {showQrCard && (
          <div className={styles.qrCard}>
            <div className={styles.qrCardHeader}>
              <QrCode size={18} aria-hidden="true" />
              <strong>{t.qr.title}</strong>
            </div>
            <div className={styles.qrCardBody}>
              <div className={styles.qrFrame}>
                <svg
                  viewBox={`0 0 ${SIMULATED_QR_SIZE} ${SIMULATED_QR_SIZE}`}
                  width={156}
                  height={156}
                  role="img"
                  aria-label={formatMessage(t.qr.ariaLabel, { bookingId })}
                  shapeRendering="crispEdges"
                >
                  <rect
                    x={0}
                    y={0}
                    width={SIMULATED_QR_SIZE}
                    height={SIMULATED_QR_SIZE}
                    fill="#ffffff"
                  />
                  {qrMatrix.map((row, rowIndex) =>
                    row.map((filled, colIndex) =>
                      filled ? (
                        <rect
                          key={`${rowIndex}-${colIndex}`}
                          x={colIndex}
                          y={rowIndex}
                          width={1}
                          height={1}
                          fill="#1c1130"
                        />
                      ) : null,
                    ),
                  )}
                </svg>
              </div>
              <div className={styles.qrInfo}>
                <dl className={styles.qrMeta}>
                  <div>
                    <dt>{t.qr.referenceLabel}</dt>
                    <dd>
                      <code>{transferRef}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>{t.qr.amountLabel}</dt>
                    <dd>
                      <strong>{formattedAmount}</strong>
                    </dd>
                  </div>
                </dl>
                <p className={styles.actionHint}>{t.qr.caption}</p>
              </div>
            </div>
          </div>
        )}

        {isUnknown ? (
          <div className={styles.warning} role="alert">
            <AlertTriangle aria-hidden="true" size={18} />
            <div className={styles.warningBody}>
              <h4>{t.unknownTitle}</h4>
              <p>{t.unknownDescription}</p>
              {pendingUnknown.reconcileNote && (
                <p role="status">{pendingUnknown.reconcileNote}</p>
              )}
              {pendingUnknown.reconcileError && (
                <p className={styles.errorInline}>
                  {getProviderErrorMessage(
                    pendingUnknown.reconcileError,
                    cooldownSeconds,
                  )}
                </p>
              )}
              {onReconcile && (
                <div className={styles.inlineActions}>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    disabled={busy || reconciling || locked || cooldownSeconds > 0}
                    onClick={onReconcile}
                  >
                    <RefreshCw aria-hidden="true" size={15} />
                    {reconciling ? t.reconciling : t.reconcileButton}
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            {submitError && (
              <p role="alert" className={styles.error}>
                {getProviderErrorMessage(submitError, cooldownSeconds)}
              </p>
            )}
            <button
              type="submit"
              className={styles.primaryButton}
              disabled={controlsDisabled}
            >
              {busy ? t.submitting : t.submit}
            </button>
          </>
        )}
      </form>
    </section>
  );
}
