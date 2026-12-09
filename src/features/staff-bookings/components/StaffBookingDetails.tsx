"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { formatMessage, vi } from "@/lib/locale";
import {
  evaluateStaffTimeNotice,
  formatBookingSlotRange,
  formatBookingTimestamp,
  formatCalendarDate,
  formatVndAmount,
  getStaffBookingActions,
  getStaffErrorMessage,
  STAFF_ACTION_LABELS,
  STAFF_ACTION_TARGET_STATUS,
  STAFF_STATUS_LABELS,
} from "../staffBookingLogic";
import type {
  StaffBooking,
  StaffBookingAction,
  StaffBookingDetailState,
  StaffBookingDraftState,
  StaffBookingFeedback,
} from "../types";
import StaffDialog from "./StaffDialog";
import StaffStatusBadge from "./StaffStatusBadge";
import styles from "../staffBookings.module.css";

type Props = {
  bookingId: string;
  summaryBooking: StaffBooking | null;
  detailState: StaffBookingDetailState;
  draftState: StaffBookingDraftState;
  feedback: StaffBookingFeedback | null;
  cooldownSeconds: number;
  locked: boolean;
  onRetryDetail: () => void;
  onReloadList: () => void;
  onBeginAction: (action: StaffBookingAction) => void;
  onCancelAction: () => void;
  onReasonChange: (value: string) => void;
  onSubmitAction: (action: StaffBookingAction, reason: string) => void;
  onReconcileUnknown: () => void;
  onClose: () => void;
};

export default function StaffBookingDetails({
  bookingId,
  summaryBooking,
  detailState,
  draftState,
  feedback,
  cooldownSeconds,
  locked,
  onRetryDetail,
  onReloadList,
  onBeginAction,
  onCancelAction,
  onReasonChange,
  onSubmitAction,
  onReconcileUnknown,
  onClose,
}: Props) {
  const feedbackRef = useRef<HTMLDivElement>(null);
  const confirmationRef = useRef<HTMLHeadingElement>(null);
  const composingRef = useRef(false);
  const [localReason, setLocalReason] = useState<{
    synced: string;
    draft: string;
  }>({ synced: draftState.reason, draft: draftState.reason });

  const reasonValue =
    localReason.synced === draftState.reason
      ? localReason.draft
      : draftState.reason;

  const busy =
    draftState.phase === "submitting" || draftState.phase === "reconciling";
  const booking = detailState.data ?? summaryBooking;
  const isDetailReady =
    detailState.status === "ready" && detailState.data !== null;
  const actions = booking ? getStaffBookingActions(booking) : [];

  const activeAction =
    draftState.bookingId === bookingId ? draftState.action : null;
  const isUnknown =
    activeAction !== null &&
    (draftState.phase === "unknown" || draftState.phase === "reconciling");

  useEffect(() => {
    if (feedback && feedback.bookingId === bookingId) {
      feedbackRef.current?.focus();
    }
  }, [feedback, bookingId]);

  const timeNoticeKind =
    booking && activeAction && draftState.openedAtMs !== null
      ? evaluateStaffTimeNotice(booking.slot, activeAction, draftState.openedAtMs)
      : null;

  const slotRangeText = booking ? formatBookingSlotRange(booking.slot) : "";
  const timeNoticeMessage =
    timeNoticeKind === "no-show-before-start"
      ? formatMessage(vi.staff.bookings.timeNotice.noShowBeforeStart, {
          slotRange: slotRangeText,
        })
      : timeNoticeKind === "complete-before-start"
        ? formatMessage(vi.staff.bookings.timeNotice.completeBeforeStart, {
            slotRange: slotRangeText,
          })
        : timeNoticeKind === "complete-before-end"
          ? formatMessage(vi.staff.bookings.timeNotice.completeBeforeEnd, {
              slotRange: slotRangeText,
            })
          : null;

  function handleBeginAction(action: StaffBookingAction) {
    composingRef.current = false;
    setLocalReason({ synced: "", draft: "" });
    onBeginAction(action);
    window.requestAnimationFrame(() => confirmationRef.current?.focus());
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      composingRef.current ||
      !activeAction ||
      busy ||
      locked ||
      cooldownSeconds > 0 ||
      isUnknown
    ) {
      return;
    }
    onSubmitAction(activeAction, reasonValue);
  }

  return (
    <StaffDialog
      title={formatMessage(vi.staff.bookings.details.title, { bookingId })}
      subtitle={vi.staff.bookings.details.subtitle}
      disableClose={busy}
      restoreFocusFallbackId="staff-bookings-title"
      onClose={onClose}
    >
      <div className={styles.dialogContent}>
        {feedback && feedback.bookingId === bookingId && (
          <div
            ref={feedbackRef}
            tabIndex={-1}
            role={feedback.tone === "error" ? "alert" : "status"}
            className={
              feedback.tone === "error"
                ? styles.operationError
                : feedback.tone === "warning"
                  ? styles.operationWarning
                  : styles.operationSuccess
            }
          >
            {feedback.message}
          </div>
        )}

        {detailState.status === "loading" && !detailState.data && (
          <div className={styles.feedback} role="status" aria-busy="true">
            <p>{vi.staff.bookings.details.loading}</p>
          </div>
        )}

        {detailState.status === "not-found" && (
          <div className={styles.error} role="alert">
            <h3>{vi.staff.bookings.details.notFoundTitle}</h3>
            <p>{vi.staff.bookings.details.notFoundDescription}</p>
            <div className={styles.inlineActions}>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={busy || locked || cooldownSeconds > 0}
                onClick={() => {
                  onReloadList();
                  onClose();
                }}
              >
                {vi.staff.bookings.details.reloadList}
              </button>
            </div>
          </div>
        )}

        {detailState.status === "error" && (
          <div className={styles.error} role="alert">
            <h3>{vi.staff.bookings.details.errorTitle}</h3>
            <p>
              {detailState.error
                ? getStaffErrorMessage(detailState.error, cooldownSeconds)
                : vi.staff.workspace.errors.UNKNOWN_ERROR}
            </p>
            <div className={styles.inlineActions}>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={busy || locked || cooldownSeconds > 0}
                onClick={onRetryDetail}
              >
                <RefreshCw aria-hidden="true" size={14} />
                {vi.staff.bookings.details.retryDetail}
              </button>
            </div>
          </div>
        )}

        {isUnknown &&
          activeAction &&
          !isDetailReady &&
          detailState.status !== "not-found" && (
            <section className={styles.confirmation} aria-busy={busy}>
              <h3 ref={confirmationRef} tabIndex={-1}>
                {formatMessage(vi.staff.bookings.confirmation.heading, {
                  action: STAFF_ACTION_LABELS[activeAction],
                })}
              </h3>
              {booking && (
                <p className={styles.transitionSummary}>
                  {formatMessage(vi.staff.bookings.confirmation.transition, {
                    from: STAFF_STATUS_LABELS[booking.status],
                    to: STAFF_STATUS_LABELS[
                      STAFF_ACTION_TARGET_STATUS[activeAction]
                    ],
                  })}
                </p>
              )}
              {(activeAction === "reject" || activeAction === "no-show") && (
                <label className={styles.field}>
                  <span>
                    {activeAction === "reject"
                      ? vi.staff.bookings.confirmation.rejectReasonLabel
                      : vi.staff.bookings.confirmation.noShowReasonLabel}
                  </span>
                  <textarea
                    value={draftState.reason}
                    readOnly
                    disabled
                    maxLength={500}
                    rows={3}
                    placeholder={
                      activeAction === "reject"
                        ? vi.staff.bookings.confirmation.rejectReasonPlaceholder
                        : vi.staff.bookings.confirmation.noShowReasonPlaceholder
                    }
                  />
                </label>
              )}
              <div className={styles.warning} role="alert">
                <AlertTriangle aria-hidden="true" size={18} />
                <div className={styles.warningBody}>
                  <h4>{vi.staff.bookings.unknown.title}</h4>
                  <p>{vi.staff.bookings.unknown.description}</p>
                  {draftState.reconcileError && (
                    <p className={styles.errorInline}>
                      {getStaffErrorMessage(
                        draftState.reconcileError,
                        cooldownSeconds,
                      )}
                    </p>
                  )}
                  <div className={styles.inlineActions}>
                    <button
                      type="button"
                      className={styles.primaryButton}
                      disabled={busy || locked || cooldownSeconds > 0}
                      onClick={onReconcileUnknown}
                    >
                      <RefreshCw aria-hidden="true" size={15} />
                      {draftState.phase === "reconciling"
                        ? vi.staff.bookings.unknown.reconciling
                        : vi.staff.bookings.unknown.reconcileButton}
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}

        {booking && detailState.status !== "not-found" && (
          <>
            <h3 className={styles.detailHeading}>
              {vi.staff.bookings.details.informationTitle}
            </h3>
            <dl className={styles.facts}>
              <div>
                <dt>{vi.staff.bookings.details.statusLabel}</dt>
                <dd>
                  <StaffStatusBadge status={booking.status} />
                </dd>
              </div>

              <div>
                <dt>{vi.staff.bookings.details.customerLabel}</dt>
                <dd>
                  <strong>{booking.customer.fullName}</strong>{" "}
                  <span className={styles.mutedInline}>
                    (#{booking.customer.id})
                  </span>
                  <small>{vi.staff.bookings.details.piiNote}</small>
                </dd>
              </div>

              <div>
                <dt>{vi.staff.bookings.details.petLabel}</dt>
                <dd>
                  <strong>{booking.pet.name}</strong> ({booking.pet.petType.name}
                  {booking.pet.breed ? ` · ${booking.pet.breed}` : ""})
                  {(booking.pet.birthDate || booking.pet.weight) && (
                    <div className={styles.petMeta}>
                      {booking.pet.birthDate && (
                        <span>
                          {formatMessage(
                            vi.staff.bookings.details.petBirthDate,
                            {
                              date: formatCalendarDate(booking.pet.birthDate),
                            },
                          )}
                        </span>
                      )}
                      {booking.pet.weight && (
                        <span>
                          {formatMessage(vi.staff.bookings.details.petWeight, {
                            weight: booking.pet.weight,
                          })}
                        </span>
                      )}
                    </div>
                  )}
                  <small>
                    {vi.staff.bookings.details.petHealthLabel}:{" "}
                    {booking.pet.healthNote ??
                      vi.staff.bookings.details.noHealthNote}
                  </small>
                </dd>
              </div>

              <div>
                <dt>{vi.staff.bookings.details.serviceLabel}</dt>
                <dd>{booking.service.name}</dd>
              </div>

              <div>
                <dt>{vi.staff.bookings.details.slotTimeLabel}</dt>
                <dd>
                  {slotRangeText}
                  <small>{vi.staff.bookings.logs.timezoneLabel}</small>
                </dd>
              </div>

              <div>
                <dt>{vi.staff.bookings.details.durationLabel}</dt>
                <dd>
                  {formatMessage(vi.staff.bookings.details.durationMinutes, {
                    count: booking.service.durationMinutes,
                  })}
                  <small>{vi.staff.bookings.details.durationCurrentHint}</small>
                </dd>
              </div>

              <div>
                <dt>{vi.staff.bookings.details.priceLabel}</dt>
                <dd>
                  <strong>{formatVndAmount(booking.bookedPrice)}</strong>
                  <small>{vi.staff.bookings.details.bookedPriceHint}</small>
                </dd>
              </div>

              <div>
                <dt>{vi.staff.bookings.details.notesLabel}</dt>
                <dd className={styles.notes}>
                  {booking.customerNote || vi.staff.bookings.details.noNotes}
                </dd>
              </div>

              <div>
                <dt>{vi.staff.bookings.details.createdAtLabel}</dt>
                <dd>{formatBookingTimestamp(booking.createdAt)}</dd>
              </div>

              <div>
                <dt>{vi.staff.bookings.details.updatedAtLabel}</dt>
                <dd>{formatBookingTimestamp(booking.updatedAt)}</dd>
              </div>
            </dl>

            {isDetailReady && activeAction ? (
              <form
                onSubmit={handleSubmit}
                className={styles.confirmation}
                aria-busy={busy}
              >
                <h3 ref={confirmationRef} tabIndex={-1}>
                  {formatMessage(vi.staff.bookings.confirmation.heading, {
                    action: STAFF_ACTION_LABELS[activeAction],
                  })}
                </h3>
                <p className={styles.transitionSummary}>
                  {formatMessage(vi.staff.bookings.confirmation.transition, {
                    from: STAFF_STATUS_LABELS[booking.status],
                    to: STAFF_STATUS_LABELS[
                      STAFF_ACTION_TARGET_STATUS[activeAction]
                    ],
                  })}
                </p>

                {activeAction === "confirm" && (
                  <p className={styles.actionHint}>
                    {vi.staff.bookings.confirmation.confirmHint}
                  </p>
                )}
                {activeAction === "complete" && (
                  <p className={styles.actionHint}>
                    {vi.staff.bookings.confirmation.completeHint}
                  </p>
                )}

                {timeNoticeMessage && (
                  <div className={styles.warning} role="note">
                    <AlertTriangle aria-hidden="true" size={16} />
                    <span>{timeNoticeMessage}</span>
                  </div>
                )}

                {(activeAction === "reject" || activeAction === "no-show") && (
                  <label className={styles.field}>
                    <span>
                      {activeAction === "reject"
                        ? vi.staff.bookings.confirmation.rejectReasonLabel
                        : vi.staff.bookings.confirmation.noShowReasonLabel}
                    </span>
                    <textarea
                      value={reasonValue}
                      disabled={busy || isUnknown || locked}
                      maxLength={500}
                      rows={3}
                      placeholder={
                        activeAction === "reject"
                          ? vi.staff.bookings.confirmation
                              .rejectReasonPlaceholder
                          : vi.staff.bookings.confirmation
                              .noShowReasonPlaceholder
                      }
                      onCompositionStart={() => {
                        composingRef.current = true;
                      }}
                      onCompositionEnd={(event) => {
                        composingRef.current = false;
                        const next = event.currentTarget.value;
                        setLocalReason({ synced: next, draft: next });
                        onReasonChange(next);
                      }}
                      onChange={(event) => {
                        const next = event.target.value;
                        const native = event.nativeEvent as Event & {
                          isComposing?: boolean;
                        };
                        const composing =
                          composingRef.current || Boolean(native.isComposing);
                        if (composing) {
                          setLocalReason({
                            synced: draftState.reason,
                            draft: next,
                          });
                          return;
                        }
                        setLocalReason({ synced: next, draft: next });
                        onReasonChange(next);
                      }}
                    />
                  </label>
                )}

                {isUnknown ? (
                  <div className={styles.warning} role="alert">
                    <AlertTriangle aria-hidden="true" size={18} />
                    <div className={styles.warningBody}>
                      <h4>{vi.staff.bookings.unknown.title}</h4>
                      <p>{vi.staff.bookings.unknown.description}</p>
                      {draftState.reconcileError && (
                        <p className={styles.errorInline}>
                          {getStaffErrorMessage(
                            draftState.reconcileError,
                            cooldownSeconds,
                          )}
                        </p>
                      )}
                      <div className={styles.inlineActions}>
                        <button
                          type="button"
                          className={styles.primaryButton}
                          disabled={busy || locked || cooldownSeconds > 0}
                          onClick={onReconcileUnknown}
                        >
                          <RefreshCw aria-hidden="true" size={15} />
                          {draftState.phase === "reconciling"
                            ? vi.staff.bookings.unknown.reconciling
                            : vi.staff.bookings.unknown.reconcileButton}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    {draftState.error && (
                      <p role="alert" className={styles.operationError}>
                        {getStaffErrorMessage(
                          draftState.error,
                          cooldownSeconds,
                        )}
                      </p>
                    )}
                    <div className={styles.formButtons}>
                      <button
                        type="submit"
                        className={styles.primaryButton}
                        disabled={busy || locked || cooldownSeconds > 0}
                      >
                        {draftState.phase === "submitting"
                          ? vi.staff.bookings.confirmation.pending
                          : vi.staff.bookings.confirmation.submit}
                      </button>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        disabled={busy}
                        onClick={onCancelAction}
                      >
                        {vi.staff.bookings.confirmation.back}
                      </button>
                    </div>
                  </>
                )}
              </form>
            ) : isDetailReady ? (
              <div className={styles.actionBlock}>
                {actions.length > 0 ? (
                  <>
                    <p className={styles.permissionNote}>
                      {vi.staff.bookings.details.actionRules}
                    </p>
                    <div className={styles.actions}>
                      {actions.map((option) => (
                        <button
                          key={option.action}
                          type="button"
                          className={
                            option.action === "reject" ||
                            option.action === "no-show"
                              ? styles.secondaryButton
                              : styles.primaryButton
                          }
                          disabled={busy || locked || cooldownSeconds > 0}
                          onClick={() => handleBeginAction(option.action)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className={styles.permissionNote}>
                    {vi.staff.bookings.details.terminalNotice}
                  </p>
                )}
              </div>
            ) : null}

            {isDetailReady && detailState.data && (
              <details className={styles.log} open>
                <summary>
                  {formatMessage(vi.staff.bookings.logs.title, {
                    count: detailState.data.statusLogs.length,
                  })}
                </summary>
                {detailState.data.statusLogs.length > 0 ? (
                  <ol>
                    {detailState.data.statusLogs.map((entry) => (
                      <li key={entry.id}>
                        <p className={styles.logStatus}>
                          {entry.oldStatus === null
                            ? formatMessage(
                                vi.staff.bookings.logs.initialStatus,
                                {
                                  status: STAFF_STATUS_LABELS[entry.newStatus],
                                },
                              )
                            : formatMessage(
                                vi.staff.bookings.logs.transitionStatus,
                                {
                                  from: STAFF_STATUS_LABELS[entry.oldStatus],
                                  to: STAFF_STATUS_LABELS[entry.newStatus],
                                },
                              )}
                        </p>
                        <p className={styles.logTime}>
                          <time dateTime={entry.createdAt}>
                            {formatBookingTimestamp(entry.createdAt)}
                          </time>{" "}
                          · {vi.staff.bookings.logs.timezoneLabel}
                        </p>
                        <p className={styles.logReason}>
                          {formatMessage(vi.staff.bookings.logs.reason, {
                            reason:
                              entry.reason || vi.staff.bookings.logs.noReason,
                          })}
                        </p>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className={styles.actionHint}>
                    {vi.staff.bookings.logs.empty}
                  </p>
                )}
              </details>
            )}

            <p className={styles.actionHint}>
              {vi.staff.bookings.details.ownerPaymentNotice}
            </p>
          </>
        )}
      </div>
    </StaffDialog>
  );
}
