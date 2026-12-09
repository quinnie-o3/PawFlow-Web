"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, isRequestCancelled } from "@/lib/api/errors";
import { queryKeys } from "@/lib/api/queryCache";
import { formatMessage, vi } from "@/lib/locale";
import { privateCache, snapshot } from "../session/client";
import {
  classifyProviderError,
  completeProviderBooking,
  confirmProviderBooking,
  getProviderBookingDetail,
  getProviderPaymentByBookingId,
  listProviderBookings,
  listProviderPayments,
  noShowProviderBooking,
  rejectProviderBooking,
  upsertProviderPayment,
  type ProviderApiErrorInfo,
  type ProviderBooking,
  type ProviderPayment,
  type UpsertProviderPaymentInput,
} from "../provider-workspace/liveApi";
import {
  getProviderErrorMessage,
  providerSessionIdentityKey,
} from "../provider-workspace/lifecycle";
import { useProviderProfile } from "../provider-workspace/useProviderProfile";
import {
  ACTION_SOURCE_STATUS,
  BOOKING_STATUS_LABELS,
  EMPTY_BOOKING_DETAIL,
  EMPTY_BOOKING_DRAFT,
  EMPTY_PENDING_UNKNOWN_BOOKINGS,
  applyBookingReconcileOutcome,
  buildReasonPayload,
  clearPendingUnknownBooking,
  createBookingDetailLoader,
  getPendingUnknownBooking,
  isBookingConflictOrNotFoundCode,
  recoverAbortedBookingDraft,
  storePendingUnknownBooking,
  type BookingDetailLoader,
  type FetchBookingDetailResult,
  type PendingUnknownBookingMap,
} from "./bookingLogic";
import type {
  BookingDetailLoadState,
  BookingDraftState,
  BookingFeedback,
  BookingListLoadState,
  ProviderBookingAction,
} from "./types";
import {
  EMPTY_PENDING_UNKNOWN_PAYMENTS,
  PAYMENT_STATUS_LABELS,
  clearPendingUnknownPayment,
  getPendingUnknownPayment,
  indexPaymentsByBookingId,
  mergeUpdatedPayment,
  reconcilePaymentWithServer,
  storePendingUnknownPayment,
  type PendingUnknownPaymentMap,
} from "./paymentLogic";

const EMPTY_LIST: BookingListLoadState = {
  identity: null,
  status: "idle",
  bookings: [],
  error: null,
  reloading: false,
  refreshError: null,
};

const EMPTY_DETAIL: BookingDetailLoadState = EMPTY_BOOKING_DETAIL;

const EMPTY_DRAFT: BookingDraftState = EMPTY_BOOKING_DRAFT;

type ScopedSelection = Readonly<{
  identity: string | null;
  bookingId: string | null;
}>;

type ScopedFeedback = Readonly<{
  identity: string | null;
  feedback: BookingFeedback | null;
}>;

type ScopedDateFilters = Readonly<{
  identity: string | null;
  fromDate: string;
  toDate: string;
}>;

type PaymentsListState = Readonly<{
  identity: string | null;
  status: "idle" | "loading" | "ready" | "error";
  payments: readonly ProviderPayment[];
  error: ProviderApiErrorInfo | null;
  reloading: boolean;
}>;

type ScopedPaymentError = Readonly<{
  identity: string | null;
  bookingId: string | null;
  error: ProviderApiErrorInfo | null;
}>;

const EMPTY_PAYMENTS_LIST: PaymentsListState = {
  identity: null,
  status: "idle",
  payments: [],
  error: null,
  reloading: false,
};

const EMPTY_PAYMENT_ERROR: ScopedPaymentError = {
  identity: null,
  bookingId: null,
  error: null,
};

const EMPTY_SELECTION: ScopedSelection = { identity: null, bookingId: null };
const EMPTY_FEEDBACK: ScopedFeedback = { identity: null, feedback: null };
const EMPTY_DATE_FILTERS: ScopedDateFilters = {
  identity: null,
  fromDate: "",
  toDate: "",
};

function mergeUpdatedBooking(
  bookings: readonly ProviderBooking[],
  updated: ProviderBooking,
): ProviderBooking[] {
  let replaced = false;
  const next = bookings.map((item) => {
    if (item.id === updated.id) {
      replaced = true;
      return updated;
    }
    return item;
  });
  return replaced ? next : [updated, ...next];
}

export function useProviderBookings() {
  const profileState = useProviderProfile();
  const {
    sessionBoundary,
    status: profileStatus,
    markNotFound,
    reload: reloadProfile,
  } = profileState;
  const { canFetchPrivate, identity, resetPrivateState, hidePrivateData } =
    sessionBoundary;
  const isProfileNotFound = profileStatus === "not-found";

  const [listState, setListState] = useState<BookingListLoadState>(EMPTY_LIST);
  const [selectionState, setSelectionState] =
    useState<ScopedSelection>(EMPTY_SELECTION);
  const [detailState, setDetailState] =
    useState<BookingDetailLoadState>(EMPTY_DETAIL);
  const [draftState, setDraftState] = useState<BookingDraftState>(EMPTY_DRAFT);
  const [pendingUnknownState, setPendingUnknownState] =
    useState<PendingUnknownBookingMap>(EMPTY_PENDING_UNKNOWN_BOOKINGS);
  const [feedbackState, setFeedbackState] =
    useState<ScopedFeedback>(EMPTY_FEEDBACK);
  const [dateFilterState, setDateFilterState] =
    useState<ScopedDateFilters>(EMPTY_DATE_FILTERS);
  const [paymentsState, setPaymentsState] =
    useState<PaymentsListState>(EMPTY_PAYMENTS_LIST);
  const [pendingUnknownPayments, setPendingUnknownPayments] =
    useState<PendingUnknownPaymentMap>(EMPTY_PENDING_UNKNOWN_PAYMENTS);
  const [paymentSubmitting, setPaymentSubmitting] = useState(false);
  const [paymentReconciling, setPaymentReconciling] = useState(false);
  const [paymentSubmitError, setPaymentSubmitError] =
    useState<ScopedPaymentError>(EMPTY_PAYMENT_ERROR);
  const [paymentFeedbackState, setPaymentFeedbackState] =
    useState<ScopedFeedback>(EMPTY_FEEDBACK);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  const listControllerRef = useRef<AbortController | null>(null);
  const paymentsControllerRef = useRef<AbortController | null>(null);
  const detailLoaderRef = useRef<BookingDetailLoader | null>(null);
  const mutationControllerRef = useRef<AbortController | null>(null);
  const paymentMutationControllerRef = useRef<AbortController | null>(null);
  const pendingUnknownRef = useRef<PendingUnknownBookingMap>(
    EMPTY_PENDING_UNKNOWN_BOOKINGS,
  );
  const pendingUnknownPaymentsRef = useRef<PendingUnknownPaymentMap>(
    EMPTY_PENDING_UNKNOWN_PAYMENTS,
  );
  const listRequestIdRef = useRef(0);
  const paymentsRequestIdRef = useRef(0);
  const submittingRef = useRef(false);
  const paymentSubmittingRef = useRef(false);
  const currentIdentityRef = useRef<string | null>(identity);
  const canFetchRef = useRef(canFetchPrivate);
  const lockActionsRef = useRef(sessionBoundary.lockActions);
  const selectedBookingIdRef = useRef<string | null>(null);
  const profileStatusRef = useRef(profileStatus);

  const preservedIdentity = !resetPrivateState && identity !== null;

  const selectedBookingId =
    preservedIdentity && selectionState.identity === identity
      ? selectionState.bookingId
      : null;

  useEffect(() => {
    pendingUnknownRef.current = pendingUnknownState;
  }, [pendingUnknownState]);

  useEffect(() => {
    pendingUnknownPaymentsRef.current = pendingUnknownPayments;
  }, [pendingUnknownPayments]);

  useEffect(() => {
    currentIdentityRef.current = identity;
    canFetchRef.current = canFetchPrivate;
    lockActionsRef.current = sessionBoundary.lockActions;
    selectedBookingIdRef.current = selectedBookingId;
    profileStatusRef.current = profileStatus;
  }, [
    identity,
    canFetchPrivate,
    sessionBoundary.lockActions,
    selectedBookingId,
    profileStatus,
  ]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const applyCooldown = useCallback((info: ProviderApiErrorInfo) => {
    if (
      info.outcome === "rate-limited" &&
      info.retryAfterSeconds &&
      info.retryAfterSeconds > 0
    ) {
      setCooldownSeconds((prev) =>
        Math.max(prev, info.retryAfterSeconds ?? 0),
      );
    }
  }, []);

  const getDetailLoader = useCallback((): BookingDetailLoader => {
    if (!detailLoaderRef.current) {
      detailLoaderRef.current = createBookingDetailLoader({
        fetchDetail: (id, options) => getProviderBookingDetail(id, options),
        classifyError: (err) => classifyProviderError(err, "get-booking"),
        onStateChange: setDetailState,
        onDetailLoaded: (targetIdentity, detail) => {
          setListState((current) =>
            current.identity === targetIdentity && current.status === "ready"
              ? {
                  ...current,
                  bookings: mergeUpdatedBooking(current.bookings, detail),
                }
              : current,
          );
        },
        onErrorInfo: applyCooldown,
        onProfileNotFound: markNotFound,
        initialIdentity: currentIdentityRef.current,
        initialCanFetch: canFetchRef.current,
      });
    }
    return detailLoaderRef.current;
  }, [applyCooldown, markNotFound]);

  // Manage <Activity mode="hidden"> cleanup and automatic same-identity recovery
  // when returning to <Activity mode="visible"> after a transient 503 revalidate.
  useEffect(() => {
    const loader = getDetailLoader();
    void loader.syncSession({
      identity: currentIdentityRef.current,
      canFetch: canFetchRef.current,
      selectedBookingId: selectedBookingIdRef.current,
      profileNotFound: profileStatusRef.current === "not-found",
    });
    return () => {
      loader.interruptForHide();
      listControllerRef.current?.abort();
      listControllerRef.current = null;
      paymentsControllerRef.current?.abort();
      paymentsControllerRef.current = null;
      mutationControllerRef.current?.abort();
      mutationControllerRef.current = null;
      paymentMutationControllerRef.current?.abort();
      paymentMutationControllerRef.current = null;
    };
  }, [getDetailLoader]);

  // Keep detail loader synchronized with reactive session/selection transitions.
  useEffect(() => {
    const loader = getDetailLoader();
    void loader.syncSession({
      identity,
      canFetch: canFetchPrivate,
      selectedBookingId,
      profileNotFound: isProfileNotFound,
    });
  }, [
    canFetchPrivate,
    getDetailLoader,
    identity,
    isProfileNotFound,
    selectedBookingId,
  ]);

  // Purge all private state asynchronously on 401/logout/role change/identity switch.
  // On same-identity session revalidate error (resetPrivateState === false),
  // preserve date filters, selected booking, action draft & reason in memory.
  useEffect(() => {
    if (!resetPrivateState) return;
    listRequestIdRef.current++;
    paymentsRequestIdRef.current++;
    listControllerRef.current?.abort();
    paymentsControllerRef.current?.abort();
    detailLoaderRef.current?.resetPrivate();
    mutationControllerRef.current?.abort();
    paymentMutationControllerRef.current?.abort();
    listControllerRef.current = null;
    paymentsControllerRef.current = null;
    mutationControllerRef.current = null;
    paymentMutationControllerRef.current = null;
    submittingRef.current = false;
    paymentSubmittingRef.current = false;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setListState(EMPTY_LIST);
      setPaymentsState(EMPTY_PAYMENTS_LIST);
      setSelectionState(EMPTY_SELECTION);
      setDetailState(EMPTY_DETAIL);
      setDraftState(EMPTY_DRAFT);
      setPendingUnknownState(EMPTY_PENDING_UNKNOWN_BOOKINGS);
      setPendingUnknownPayments(EMPTY_PENDING_UNKNOWN_PAYMENTS);
      setPaymentSubmitting(false);
      setPaymentReconciling(false);
      setPaymentSubmitError(EMPTY_PAYMENT_ERROR);
      setPaymentFeedbackState(EMPTY_FEEDBACK);
      setFeedbackState(EMPTY_FEEDBACK);
      setDateFilterState(EMPTY_DATE_FILTERS);
      setCooldownSeconds(0);
    });
    return () => {
      cancelled = true;
    };
  }, [resetPrivateState]);

  const fetchBookingsList = useCallback(
    async (mode: "initial" | "refresh"): Promise<ProviderBooking[] | null> => {
      const targetIdentity = currentIdentityRef.current;
      if (!canFetchRef.current || !targetIdentity) return null;

      const controller = new AbortController();
      listControllerRef.current?.abort();
      listControllerRef.current = controller;
      const requestId = ++listRequestIdRef.current;

      if (mode === "refresh") {
        setListState((current) =>
          current.identity === targetIdentity
            ? { ...current, reloading: true, refreshError: null }
            : {
                identity: targetIdentity,
                status: "loading",
                bookings: [],
                error: null,
                reloading: true,
                refreshError: null,
              },
        );
      }

      try {
        const bookings = await listProviderBookings({
          signal: controller.signal,
        });
        if (
          controller.signal.aborted ||
          listRequestIdRef.current !== requestId ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return null;
        }
        setListState({
          identity: targetIdentity,
          status: "ready",
          bookings,
          error: null,
          reloading: false,
          refreshError: null,
        });
        return bookings;
      } catch (err) {
        if (
          isRequestCancelled(err) ||
          controller.signal.aborted ||
          listRequestIdRef.current !== requestId ||
          currentIdentityRef.current !== targetIdentity
        ) {
          if (
            currentIdentityRef.current === targetIdentity &&
            listRequestIdRef.current === requestId
          ) {
            setListState((current) =>
              current.identity === targetIdentity
                ? {
                    ...current,
                    status:
                      current.status === "loading" ? "idle" : current.status,
                    reloading: false,
                  }
                : current,
            );
          }
          return null;
        }
        const info = classifyProviderError(err, "list-bookings");
        applyCooldown(info);
        if (info.outcome === "session-ended") {
          setListState(EMPTY_LIST);
          return null;
        }
        if (info.code === "PROVIDER_PROFILE_NOT_FOUND") {
          markNotFound();
          setListState({
            identity: targetIdentity,
            status: "idle",
            bookings: [],
            error: info,
            reloading: false,
            refreshError: null,
          });
          return null;
        }
        setListState((current) =>
          current.identity === targetIdentity && current.status === "ready"
            ? { ...current, reloading: false, refreshError: info }
            : {
                identity: targetIdentity,
                status: "error",
                bookings: [],
                error: info,
                reloading: false,
                refreshError: null,
              },
        );
        return null;
      } finally {
        if (listControllerRef.current === controller) {
          listControllerRef.current = null;
        }
      }
    },
    [applyCooldown, markNotFound],
  );

  const fetchPaymentsList = useCallback(
    async (mode: "initial" | "refresh"): Promise<ProviderPayment[] | null> => {
      const targetIdentity = currentIdentityRef.current;
      if (!canFetchRef.current || !targetIdentity) return null;

      const controller = new AbortController();
      paymentsControllerRef.current?.abort();
      paymentsControllerRef.current = controller;
      const requestId = ++paymentsRequestIdRef.current;

      if (mode === "refresh") {
        setPaymentsState((current) =>
          current.identity === targetIdentity
            ? { ...current, reloading: true, error: null }
            : {
                identity: targetIdentity,
                status: "loading",
                payments: [],
                error: null,
                reloading: true,
              },
        );
      }

      try {
        const payments = await listProviderPayments({
          signal: controller.signal,
        });
        if (
          controller.signal.aborted ||
          paymentsRequestIdRef.current !== requestId ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return null;
        }
        setPaymentsState({
          identity: targetIdentity,
          status: "ready",
          payments,
          error: null,
          reloading: false,
        });
        return payments;
      } catch (err) {
        if (
          isRequestCancelled(err) ||
          controller.signal.aborted ||
          paymentsRequestIdRef.current !== requestId ||
          currentIdentityRef.current !== targetIdentity
        ) {
          if (
            currentIdentityRef.current === targetIdentity &&
            paymentsRequestIdRef.current === requestId
          ) {
            setPaymentsState((current) =>
              current.identity === targetIdentity
                ? { ...current, reloading: false }
                : current,
            );
          }
          return null;
        }
        const info = classifyProviderError(err, "list-payments");
        applyCooldown(info);
        if (info.outcome === "session-ended") {
          setPaymentsState(EMPTY_PAYMENTS_LIST);
          return null;
        }
        setPaymentsState((current) =>
          current.identity === targetIdentity && current.status === "ready"
            ? { ...current, reloading: false, error: info }
            : {
                identity: targetIdentity,
                status: "error",
                payments: [],
                error: info,
                reloading: false,
              },
        );
        return null;
      } finally {
        if (paymentsControllerRef.current === controller) {
          paymentsControllerRef.current = null;
        }
      }
    },
    [applyCooldown],
  );

  // Initial list fetch when an owner session is ready and profile is not missing.
  useEffect(() => {
    if (!canFetchPrivate || !identity || isProfileNotFound) {
      listControllerRef.current?.abort();
      listControllerRef.current = null;
      return;
    }

    const controller = new AbortController();
    listControllerRef.current?.abort();
    listControllerRef.current = controller;
    const requestId = ++listRequestIdRef.current;
    const targetIdentity = identity;

    listProviderBookings({ signal: controller.signal }).then(
      (bookings) => {
        if (
          controller.signal.aborted ||
          listRequestIdRef.current !== requestId ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return;
        }
        setListState({
          identity: targetIdentity,
          status: "ready",
          bookings,
          error: null,
          reloading: false,
          refreshError: null,
        });
      },
      (err) => {
        if (
          isRequestCancelled(err) ||
          controller.signal.aborted ||
          listRequestIdRef.current !== requestId ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return;
        }
        const info = classifyProviderError(err, "list-bookings");
        applyCooldown(info);
        if (info.outcome === "session-ended") {
          setListState(EMPTY_LIST);
          return;
        }
        if (info.code === "PROVIDER_PROFILE_NOT_FOUND") {
          markNotFound();
          setListState({
            identity: targetIdentity,
            status: "idle",
            bookings: [],
            error: info,
            reloading: false,
            refreshError: null,
          });
          return;
        }
        setListState((current) =>
          current.identity === targetIdentity && current.status === "ready"
            ? { ...current, reloading: false, refreshError: info }
            : {
                identity: targetIdentity,
                status: "error",
                bookings: [],
                error: info,
                reloading: false,
                refreshError: null,
              },
        );
      },
    );

    return () => {
      controller.abort();
      if (listControllerRef.current === controller) {
        listControllerRef.current = null;
      }
    };
  }, [canFetchPrivate, identity, isProfileNotFound, markNotFound, applyCooldown]);

  // Parallel payment list fetch (errors remain isolated and never break bookings list).
  useEffect(() => {
    if (!canFetchPrivate || !identity || isProfileNotFound) {
      paymentsControllerRef.current?.abort();
      paymentsControllerRef.current = null;
      return;
    }

    const controller = new AbortController();
    paymentsControllerRef.current?.abort();
    paymentsControllerRef.current = controller;
    const requestId = ++paymentsRequestIdRef.current;
    const targetIdentity = identity;

    listProviderPayments({ signal: controller.signal }).then(
      (payments) => {
        if (
          controller.signal.aborted ||
          paymentsRequestIdRef.current !== requestId ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return;
        }
        setPaymentsState({
          identity: targetIdentity,
          status: "ready",
          payments,
          error: null,
          reloading: false,
        });
      },
      (err) => {
        if (
          isRequestCancelled(err) ||
          controller.signal.aborted ||
          paymentsRequestIdRef.current !== requestId ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return;
        }
        const info = classifyProviderError(err, "list-payments");
        applyCooldown(info);
        if (info.outcome === "session-ended") {
          setPaymentsState(EMPTY_PAYMENTS_LIST);
          return;
        }
        setPaymentsState((current) =>
          current.identity === targetIdentity && current.status === "ready"
            ? { ...current, reloading: false, error: info }
            : {
                identity: targetIdentity,
                status: "error",
                payments: [],
                error: info,
                reloading: false,
              },
        );
      },
    );

    return () => {
      controller.abort();
      if (paymentsControllerRef.current === controller) {
        paymentsControllerRef.current = null;
      }
    };
  }, [canFetchPrivate, identity, isProfileNotFound, applyCooldown]);

  const fetchBookingDetail = useCallback(
    (bookingId: string): Promise<FetchBookingDetailResult> => {
      return getDetailLoader().load(bookingId);
    },
    [getDetailLoader],
  );

  const openBooking = useCallback(
    (bookingId: string) => {
      const targetIdentity = currentIdentityRef.current;
      if (!targetIdentity || lockActionsRef.current) return;
      selectedBookingIdRef.current = bookingId;
      setSelectionState({ identity: targetIdentity, bookingId });
      setFeedbackState(EMPTY_FEEDBACK);
      setPaymentFeedbackState(EMPTY_FEEDBACK);
      setPaymentSubmitError(EMPTY_PAYMENT_ERROR);
      const preservedUnknown = getPendingUnknownBooking(
        pendingUnknownRef.current,
        targetIdentity,
        bookingId,
      );
      setDraftState((current) => {
        if (preservedUnknown) return preservedUnknown;
        return current.identity === targetIdentity &&
          current.bookingId === bookingId
          ? current
          : {
              identity: targetIdentity,
              bookingId,
              action: null,
              reason: "",
              openedAtMs: null,
              phase: "idle",
              error: null,
              reconcileError: null,
            };
      });
      void getDetailLoader().selectAndLoad(targetIdentity, bookingId);
    },
    [getDetailLoader],
  );

  const closeBooking = useCallback(() => {
    if (submittingRef.current || paymentSubmittingRef.current) return;
    selectedBookingIdRef.current = null;
    detailLoaderRef.current?.closeSelection();
    setSelectionState(EMPTY_SELECTION);
    setDetailState(EMPTY_DETAIL);
    setPaymentSubmitError(EMPTY_PAYMENT_ERROR);
    // R2: preserve any unknown draft in pendingUnknownState & pendingUnknownPayments.
    setDraftState((current) =>
      current.phase === "unknown" ? current : EMPTY_DRAFT,
    );
  }, []);

  const beginAction = useCallback((bookingId: string, action: ProviderBookingAction) => {
    const targetIdentity = currentIdentityRef.current;
    if (!targetIdentity || submittingRef.current || lockActionsRef.current) return;
    const preservedUnknown = getPendingUnknownBooking(
      pendingUnknownRef.current,
      targetIdentity,
      bookingId,
    );
    if (preservedUnknown) {
      setDraftState(preservedUnknown);
      return;
    }
    setDraftState({
      identity: targetIdentity,
      bookingId,
      action,
      reason: "",
      openedAtMs: Date.now(),
      phase: "idle",
      error: null,
      reconcileError: null,
    });
  }, []);

  const cancelAction = useCallback(() => {
    if (submittingRef.current) return;
    const targetIdentity = currentIdentityRef.current;
    setDraftState((current) => {
      if (current.phase === "unknown" || current.phase === "reconciling") {
        return current;
      }
      return {
        identity: targetIdentity,
        bookingId: current.bookingId,
        action: null,
        reason: "",
        openedAtMs: null,
        phase: "idle",
        error: null,
        reconcileError: null,
      };
    });
  }, []);

  const updateReason = useCallback((nextReason: string) => {
    setDraftState((current) => {
      if (
        current.phase === "submitting" ||
        current.phase === "unknown" ||
        current.phase === "reconciling"
      ) {
        return current;
      }
      return {
        ...current,
        reason: nextReason,
        error: null,
      };
    });
  }, []);

  const setDateRange = useCallback((fromDate: string, toDate: string) => {
    const targetIdentity = currentIdentityRef.current;
    setDateFilterState({
      identity: targetIdentity,
      fromDate,
      toDate,
    });
  }, []);

  const submitAction = useCallback(
    async (bookingId: string, action: ProviderBookingAction, reason: string) => {
      const targetIdentity = currentIdentityRef.current;
      if (
        !targetIdentity ||
        !canFetchRef.current ||
        lockActionsRef.current ||
        submittingRef.current ||
        getPendingUnknownBooking(
          pendingUnknownRef.current,
          targetIdentity,
          bookingId,
        ) !== null
      ) {
        return;
      }

      submittingRef.current = true;
      const controller = new AbortController();
      mutationControllerRef.current?.abort();
      mutationControllerRef.current = controller;

      setDraftState((current) => ({
        identity: targetIdentity,
        bookingId,
        action,
        reason,
        openedAtMs: current.openedAtMs ?? Date.now(),
        phase: "submitting",
        error: null,
        reconcileError: null,
      }));

      const operation =
        action === "confirm"
          ? "confirm-booking"
          : action === "reject"
            ? "reject-booking"
            : action === "complete"
              ? "complete-booking"
              : "no-show-booking";

      try {
        let updated: ProviderBooking;
        if (action === "confirm") {
          updated = await confirmProviderBooking(bookingId, {
            signal: controller.signal,
          });
        } else if (action === "reject") {
          updated = await rejectProviderBooking(
            bookingId,
            buildReasonPayload(reason),
            { signal: controller.signal },
          );
        } else if (action === "complete") {
          updated = await completeProviderBooking(bookingId, {
            signal: controller.signal,
          });
        } else {
          updated = await noShowProviderBooking(
            bookingId,
            buildReasonPayload(reason),
            { signal: controller.signal },
          );
        }

        const liveIdentity = providerSessionIdentityKey(snapshot());
        if (
          liveIdentity !== targetIdentity ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return;
        }
        if (controller.signal.aborted) {
          const fallbackError = classifyProviderError(
            new ApiError("network"),
            operation,
          );
          const recovered: BookingDraftState = {
            identity: targetIdentity,
            bookingId,
            action,
            reason,
            openedAtMs: Date.now(),
            phase: "unknown",
            error: fallbackError,
            reconcileError: null,
          };
          setDraftState((current) =>
            recoverAbortedBookingDraft(
              current,
              targetIdentity,
              liveIdentity,
              fallbackError,
            ),
          );
          setPendingUnknownState((map) =>
            storePendingUnknownBooking(map, recovered),
          );
          return;
        }

        setListState((current) =>
          current.identity === targetIdentity
            ? {
                ...current,
                bookings: mergeUpdatedBooking(current.bookings, updated),
              }
            : current,
        );
        setPendingUnknownState((map) =>
          clearPendingUnknownBooking(map, targetIdentity, bookingId),
        );
        setDraftState({
          identity: targetIdentity,
          bookingId,
          action: null,
          reason: "",
          openedAtMs: null,
          phase: "idle",
          error: null,
          reconcileError: null,
        });
        setFeedbackState({
          identity: targetIdentity,
          feedback: {
            bookingId,
            tone: "success",
            message: formatMessage(vi.provider.bookings.feedback.statusUpdated, {
              bookingId: updated.id,
              status: BOOKING_STATUS_LABELS[updated.status],
            }),
          },
        });

        await Promise.all([
          fetchBookingDetail(bookingId),
          fetchBookingsList("refresh"),
        ]);
      } catch (err) {
        if (isRequestCancelled(err) || controller.signal.aborted) {
          const liveIdentity = providerSessionIdentityKey(snapshot());
          const fallbackError = classifyProviderError(
            new ApiError("network"),
            operation,
          );
          if (liveIdentity !== targetIdentity) {
            setDraftState(EMPTY_DRAFT);
            setPendingUnknownState(EMPTY_PENDING_UNKNOWN_BOOKINGS);
            return;
          }
          const recoveredSnapshot: BookingDraftState = {
            identity: targetIdentity,
            bookingId,
            action,
            reason,
            openedAtMs: Date.now(),
            phase: "unknown",
            error: fallbackError,
            reconcileError: null,
          };
          setDraftState((current) =>
            recoverAbortedBookingDraft(
              current,
              targetIdentity,
              liveIdentity,
              fallbackError,
            ),
          );
          setPendingUnknownState((map) =>
            storePendingUnknownBooking(map, recoveredSnapshot),
          );
          return;
        }
        if (
          providerSessionIdentityKey(snapshot()) !== targetIdentity ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return;
        }
        const info = classifyProviderError(err, operation);
        applyCooldown(info);

        if (info.outcome === "session-ended") {
          setDraftState(EMPTY_DRAFT);
          setPendingUnknownState(EMPTY_PENDING_UNKNOWN_BOOKINGS);
          return;
        }

        if (info.outcome === "unknown") {
          // NEVER auto-retry POST; preserve reason draft and require explicit server reconciliation.
          const unknownSnapshot: BookingDraftState = {
            identity: targetIdentity,
            bookingId,
            action,
            reason,
            openedAtMs: Date.now(),
            phase: "unknown",
            error: info,
            reconcileError: null,
          };
          setDraftState((current) => ({
            identity: targetIdentity,
            bookingId,
            action,
            reason,
            openedAtMs: current.openedAtMs,
            phase: "unknown",
            error: info,
            reconcileError: null,
          }));
          setPendingUnknownState((map) =>
            storePendingUnknownBooking(map, unknownSnapshot),
          );
          return;
        }

        if (info.code === "PROVIDER_CONFIRM_FORBIDDEN") {
          setDraftState({
            identity: targetIdentity,
            bookingId,
            action: null,
            reason: "",
            openedAtMs: null,
            phase: "idle",
            error: null,
            reconcileError: null,
          });
          setFeedbackState({
            identity: targetIdentity,
            feedback: {
              bookingId,
              tone: "error",
              message: getProviderErrorMessage(info),
            },
          });
          await Promise.all([
            reloadProfile(),
            fetchBookingDetail(bookingId),
            fetchBookingsList("refresh"),
          ]);
          return;
        }

        if (info.code === "PROVIDER_PROFILE_NOT_FOUND") {
          markNotFound();
          setDraftState(EMPTY_DRAFT);
          return;
        }

        if (isBookingConflictOrNotFoundCode(info.code)) {
          // Auto-reconcile both detail and list on 409 / 404 (e.g., customer just cancelled).
          const [detailResult] = await Promise.all([
            fetchBookingDetail(bookingId),
            fetchBookingsList("refresh"),
          ]);
          if (currentIdentityRef.current !== targetIdentity) return;

          const baseMessage = getProviderErrorMessage(info);
          const stillInSourceStatus =
            detailResult.ok &&
            detailResult.detail.status === ACTION_SOURCE_STATUS[action];

          if (stillInSourceStatus) {
            setDraftState((current) => ({
              identity: targetIdentity,
              bookingId,
              action,
              reason,
              openedAtMs: current.openedAtMs,
              phase: "idle",
              error: info,
              reconcileError: null,
            }));
          } else {
            setDraftState({
              identity: targetIdentity,
              bookingId,
              action: null,
              reason: "",
              openedAtMs: null,
              phase: "idle",
              error: null,
              reconcileError: null,
            });
            setFeedbackState({
              identity: targetIdentity,
              feedback: {
                bookingId,
                tone: "error",
                message: formatMessage(
                  vi.provider.bookings.feedback.conflictSynced,
                  { message: baseMessage },
                ),
              },
            });
          }
          return;
        }

        setDraftState((current) => ({
          identity: targetIdentity,
          bookingId,
          action,
          reason,
          openedAtMs: current.openedAtMs,
          phase: "idle",
          error: info,
          reconcileError: null,
        }));
      } finally {
        if (mutationControllerRef.current === controller) {
          mutationControllerRef.current = null;
        }
        submittingRef.current = false;
      }
    },
    [applyCooldown, fetchBookingDetail, fetchBookingsList, markNotFound, reloadProfile],
  );

  const reconcileUnknown = useCallback(async () => {
    const targetIdentity = currentIdentityRef.current;
    if (
      !targetIdentity ||
      !canFetchRef.current ||
      lockActionsRef.current ||
      submittingRef.current
    ) {
      return;
    }
    const targetBookingId = draftState.bookingId;
    const targetAction = draftState.action;
    if (!targetBookingId || !targetAction) return;

    submittingRef.current = true;
    setFeedbackState(EMPTY_FEEDBACK);
    setDraftState((current) => ({
      ...current,
      phase: "reconciling",
      reconcileError: null,
    }));

    try {
      const [detailResult] = await Promise.all([
        fetchBookingDetail(targetBookingId),
        fetchBookingsList("refresh"),
        reloadProfile(),
      ]);

      const liveIdentity = providerSessionIdentityKey(snapshot());
      if (
        liveIdentity !== targetIdentity ||
        currentIdentityRef.current !== targetIdentity
      ) {
        return;
      }

      if (!detailResult.ok) {
        if (detailResult.aborted) {
          const fallbackError = classifyProviderError(
            new ApiError("network"),
            "get-booking",
          );
          setDraftState((current) =>
            recoverAbortedBookingDraft(
              current,
              targetIdentity,
              liveIdentity,
              current.error ?? fallbackError,
            ),
          );
          return;
        }
        if (detailResult.notFound) {
          setPendingUnknownState((map) =>
            clearPendingUnknownBooking(map, targetIdentity, targetBookingId),
          );
          setDraftState({
            identity: targetIdentity,
            bookingId: targetBookingId,
            action: null,
            reason: "",
            openedAtMs: null,
            phase: "idle",
            error: null,
            reconcileError: null,
          });
          setFeedbackState({
            identity: targetIdentity,
            feedback: {
              bookingId: targetBookingId,
              tone: "error",
              message: formatMessage(vi.provider.bookings.unknown.notFound, {
                bookingId: targetBookingId,
              }),
            },
          });
          return;
        }
        setDraftState((current) => ({
          ...current,
          phase: "unknown",
          reconcileError: detailResult.error,
        }));
        setPendingUnknownState((map) => {
          const existing = getPendingUnknownBooking(
            map,
            targetIdentity,
            targetBookingId,
          );
          if (!existing) return map;
          return storePendingUnknownBooking(map, {
            ...existing,
            reconcileError: detailResult.error,
          });
        });
        return;
      }

      const preservedBase =
        getPendingUnknownBooking(
          pendingUnknownRef.current,
          targetIdentity,
          targetBookingId,
        ) ?? draftState;
      const transition = applyBookingReconcileOutcome({
        identity: targetIdentity,
        bookingId: targetBookingId,
        action: targetAction,
        serverStatus: detailResult.detail.status,
        currentDraft: preservedBase,
        pendingUnknown: pendingUnknownRef.current,
      });
      pendingUnknownRef.current = transition.pendingUnknown;
      setPendingUnknownState(transition.pendingUnknown);
      setDraftState(transition.draft);
      setFeedbackState({
        identity: targetIdentity,
        feedback: transition.feedback,
      });
    } finally {
      submittingRef.current = false;
    }
  }, [draftState, fetchBookingDetail, fetchBookingsList, reloadProfile]);

  const submitPayment = useCallback(
    async (bookingId: string, input: UpsertProviderPaymentInput) => {
      const targetIdentity = currentIdentityRef.current;
      if (
        !targetIdentity ||
        !canFetchRef.current ||
        lockActionsRef.current ||
        paymentSubmittingRef.current ||
        getPendingUnknownPayment(
          pendingUnknownPaymentsRef.current,
          targetIdentity,
          bookingId,
        ) !== null
      ) {
        return;
      }

      paymentSubmittingRef.current = true;
      setPaymentSubmitting(true);
      setPaymentSubmitError(EMPTY_PAYMENT_ERROR);
      setPaymentFeedbackState(EMPTY_FEEDBACK);

      const controller = new AbortController();
      paymentMutationControllerRef.current?.abort();
      paymentMutationControllerRef.current = controller;

      try {
        const updated = await upsertProviderPayment(bookingId, input, {
          signal: controller.signal,
        });
        const liveIdentity = providerSessionIdentityKey(snapshot());
        if (
          liveIdentity !== targetIdentity ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return;
        }
        if (controller.signal.aborted) {
          const fallbackError = classifyProviderError(
            new ApiError("network"),
            "upsert-payment",
          );
          setPendingUnknownPayments((map) =>
            storePendingUnknownPayment(map, {
              identity: targetIdentity,
              bookingId,
              expected: input,
              error: fallbackError,
              reconcileError: null,
              reconcileNote: null,
            }),
          );
          return;
        }

        setPaymentsState((current) => ({
          identity: targetIdentity,
          status: "ready",
          payments:
            current.identity === targetIdentity
              ? mergeUpdatedPayment(current.payments, updated)
              : [updated],
          error: null,
          reloading: false,
        }));
        setPendingUnknownPayments((map) =>
          clearPendingUnknownPayment(map, targetIdentity, bookingId),
        );
        setPaymentFeedbackState({
          identity: targetIdentity,
          feedback: {
            bookingId,
            tone: "success",
            message: formatMessage(
              vi.provider.bookings.payment.updatedSuccess,
              {
                bookingId,
                status: PAYMENT_STATUS_LABELS[updated.paymentStatus],
              },
            ),
          },
        });
        void fetchPaymentsList("refresh");
      } catch (err) {
        if (isRequestCancelled(err) || controller.signal.aborted) {
          const liveIdentity = providerSessionIdentityKey(snapshot());
          if (liveIdentity !== targetIdentity) {
            setPendingUnknownPayments(EMPTY_PENDING_UNKNOWN_PAYMENTS);
            return;
          }
          const fallbackError = classifyProviderError(
            new ApiError("network"),
            "upsert-payment",
          );
          setPendingUnknownPayments((map) =>
            storePendingUnknownPayment(map, {
              identity: targetIdentity,
              bookingId,
              expected: input,
              error: fallbackError,
              reconcileError: null,
              reconcileNote: null,
            }),
          );
          return;
        }
        if (
          providerSessionIdentityKey(snapshot()) !== targetIdentity ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return;
        }
        const info = classifyProviderError(err, "upsert-payment");
        applyCooldown(info);
        if (info.outcome === "session-ended") {
          setPendingUnknownPayments(EMPTY_PENDING_UNKNOWN_PAYMENTS);
          return;
        }
        if (info.outcome === "unknown") {
          setPendingUnknownPayments((map) =>
            storePendingUnknownPayment(map, {
              identity: targetIdentity,
              bookingId,
              expected: input,
              error: info,
              reconcileError: null,
              reconcileNote: null,
            }),
          );
          return;
        }
        if (info.code === "PROVIDER_PROFILE_NOT_FOUND") {
          markNotFound();
          return;
        }
        setPaymentSubmitError({
          identity: targetIdentity,
          bookingId,
          error: info,
        });
        if (info.shouldReconcile) {
          void Promise.all([
            fetchBookingDetail(bookingId),
            fetchPaymentsList("refresh"),
          ]);
        }
      } finally {
        if (paymentMutationControllerRef.current === controller) {
          paymentMutationControllerRef.current = null;
        }
        paymentSubmittingRef.current = false;
        setPaymentSubmitting(false);
      }
    },
    [applyCooldown, fetchBookingDetail, fetchPaymentsList, markNotFound],
  );

  const reconcilePaymentUnknown = useCallback(
    async (bookingId: string) => {
      const targetIdentity = currentIdentityRef.current;
      const pending = getPendingUnknownPayment(
        pendingUnknownPaymentsRef.current,
        targetIdentity,
        bookingId,
      );
      if (
        !targetIdentity ||
        !pending ||
        !canFetchRef.current ||
        lockActionsRef.current ||
        paymentSubmittingRef.current
      ) {
        return;
      }

      paymentSubmittingRef.current = true;
      setPaymentReconciling(true);
      setPaymentFeedbackState(EMPTY_FEEDBACK);

      try {
        let observed: ProviderPayment | null = null;
        try {
          observed = await getProviderPaymentByBookingId(bookingId);
        } catch (err) {
          const info = classifyProviderError(err, "get-payment");
          if (info.code !== "PAYMENT_NOT_FOUND") {
            applyCooldown(info);
            if (info.outcome === "session-ended") {
              setPendingUnknownPayments(EMPTY_PENDING_UNKNOWN_PAYMENTS);
              return;
            }
            setPendingUnknownPayments((map) =>
              storePendingUnknownPayment(map, {
                ...pending,
                reconcileError: info,
              }),
            );
            return;
          }
          observed = null;
        }

        const liveIdentity = providerSessionIdentityKey(snapshot());
        if (
          liveIdentity !== targetIdentity ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return;
        }

        if (observed) {
          setPaymentsState((current) => ({
            identity: targetIdentity,
            status: "ready",
            payments:
              current.identity === targetIdentity
                ? mergeUpdatedPayment(current.payments, observed)
                : [observed],
            error: null,
            reloading: false,
          }));
        }

        const outcome = reconcilePaymentWithServer(pending.expected, observed);
        if (outcome === "applied" && observed) {
          privateCache.invalidate(queryKeys.provider.payments());
          privateCache.invalidate(queryKeys.provider.paymentByBooking(bookingId));
          privateCache.invalidate(queryKeys.provider.bookings());
          privateCache.invalidate(queryKeys.provider.dashboardAll());
          setPendingUnknownPayments((map) =>
            clearPendingUnknownPayment(map, targetIdentity, bookingId),
          );
          setPaymentFeedbackState({
            identity: targetIdentity,
            feedback: {
              bookingId,
              tone: "success",
              message: formatMessage(
                vi.provider.bookings.payment.reconcileApplied,
                {
                  bookingId,
                  status: PAYMENT_STATUS_LABELS[observed.paymentStatus],
                },
              ),
            },
          });
          void fetchPaymentsList("refresh");
          return;
        }

        if (outcome === "source-observed" && observed) {
          setPendingUnknownPayments((map) =>
            storePendingUnknownPayment(map, {
              ...pending,
              reconcileError: null,
              reconcileNote: formatMessage(
                vi.provider.bookings.payment.reconcileSourceObserved,
                { observed: PAYMENT_STATUS_LABELS[observed.paymentStatus] },
              ),
            }),
          );
          return;
        }

        setPendingUnknownPayments((map) =>
          storePendingUnknownPayment(map, {
            ...pending,
            reconcileError: null,
            reconcileNote: formatMessage(
              vi.provider.bookings.payment.reconcileNotFound,
              { bookingId },
            ),
          }),
        );
      } finally {
        paymentSubmittingRef.current = false;
        setPaymentReconciling(false);
      }
    },
    [applyCooldown, fetchPaymentsList],
  );

  const reloadAll = useCallback(async () => {
    if (cooldownSeconds > 0 || lockActionsRef.current) return;
    await Promise.all([
      reloadProfile(),
      fetchBookingsList("refresh"),
      fetchPaymentsList("refresh"),
    ]);
  }, [cooldownSeconds, fetchBookingsList, fetchPaymentsList, reloadProfile]);

  const matchesVisibleIdentity =
    !hidePrivateData &&
    !resetPrivateState &&
    identity !== null &&
    listState.identity === identity;

  const listStatus: "idle" | "loading" | "ready" | "error" =
    hidePrivateData || resetPrivateState
      ? "idle"
      : !matchesVisibleIdentity || listState.status === "idle"
        ? profileStatus === "not-found"
          ? "idle"
          : "loading"
        : listState.status;

  const bookings =
    matchesVisibleIdentity && listState.status === "ready"
      ? listState.bookings
      : [];

  const paymentsVisible =
    !hidePrivateData &&
    !resetPrivateState &&
    identity !== null &&
    paymentsState.identity === identity;

  const paymentsByBookingId = useMemo(
    () =>
      paymentsVisible && paymentsState.status === "ready"
        ? indexPaymentsByBookingId(paymentsState.payments)
        : {},
    [paymentsVisible, paymentsState.status, paymentsState.payments],
  );

  const paymentsError =
    paymentsVisible && paymentsState.error ? paymentsState.error : null;

  const selectedPaymentPendingUnknown =
    preservedIdentity && selectedBookingId
      ? getPendingUnknownPayment(
          pendingUnknownPayments,
          identity,
          selectedBookingId,
        )
      : null;

  const activePaymentSubmitError =
    preservedIdentity &&
    selectedBookingId &&
    paymentSubmitError.identity === identity &&
    paymentSubmitError.bookingId === selectedBookingId
      ? paymentSubmitError.error
      : null;

  const activePaymentFeedback =
    matchesVisibleIdentity &&
    selectedBookingId &&
    paymentFeedbackState.identity === identity &&
    paymentFeedbackState.feedback?.bookingId === selectedBookingId
      ? paymentFeedbackState.feedback
      : null;

  const activeDraft: BookingDraftState =
    preservedIdentity && draftState.identity === identity
      ? draftState
      : EMPTY_DRAFT;

  const activeDetail: BookingDetailLoadState =
    !hidePrivateData &&
    !resetPrivateState &&
    identity !== null &&
    detailState.identity === identity
      ? detailState
      : EMPTY_DETAIL;

  const activeFeedback =
    matchesVisibleIdentity && feedbackState.identity === identity
      ? feedbackState.feedback
      : null;

  const activeDateFilters =
    preservedIdentity && dateFilterState.identity === identity
      ? { fromDate: dateFilterState.fromDate, toDate: dateFilterState.toDate }
      : { fromDate: "", toDate: "" };

  // Unmount <dialog> whenever private data is hidden (including same-identity revalidate error)
  // to release top-layer backdrop while keeping selectedBookingId & draft preserved in memory.
  const showDetailDialog =
    Boolean(selectedBookingId) &&
    !sessionBoundary.closeDialog &&
    !sessionBoundary.hidePrivateData &&
    profileState.status !== "not-found";

  return {
    profileState,
    sessionBoundary,
    listStatus,
    bookings,
    paymentsByBookingId,
    paymentsError,
    paymentsReloading: paymentsVisible ? paymentsState.reloading : false,
    paymentSubmitting,
    paymentReconciling,
    selectedPaymentPendingUnknown,
    paymentSubmitError: activePaymentSubmitError,
    paymentFeedback: activePaymentFeedback,
    listError: matchesVisibleIdentity ? listState.error : null,
    refreshError: matchesVisibleIdentity ? listState.refreshError : null,
    reloading: matchesVisibleIdentity ? listState.reloading : false,
    cooldownSeconds,
    selectedBookingId,
    showDetailDialog,
    detailState: activeDetail,
    draftState: activeDraft,
    feedback: activeFeedback,
    dateFilters: activeDateFilters,
    setDateRange,
    reloadAll,
    retryList: () => void fetchBookingsList("refresh"),
    retryPayments: () => void fetchPaymentsList("refresh"),
    openBooking,
    closeBooking,
    retryDetail: (id: string) => void fetchBookingDetail(id),
    beginAction,
    cancelAction,
    updateReason,
    submitAction,
    reconcileUnknown,
    submitPayment,
    reconcilePaymentUnknown,
  };
}
