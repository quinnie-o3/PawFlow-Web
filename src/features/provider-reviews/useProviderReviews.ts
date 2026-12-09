"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, isRequestCancelled } from "@/lib/api/errors";
import { formatMessage, vi } from "@/lib/locale";
import { snapshot } from "@/features/session/client";
import {
  classifyProviderError,
  listProviderReviews,
  normalizeProviderReviewResponseText,
  respondToProviderReview,
  type ProviderApiErrorInfo,
  type ProviderReview,
  type ProviderReviewListPage,
  type ProviderReviewRespondedFilter,
  type ProviderReviewSort,
  type ProviderReviewVisibilityFilter,
} from "@/features/provider-workspace/liveApi";
import {
  getProviderErrorMessage,
  providerSessionIdentityKey,
} from "@/features/provider-workspace/lifecycle";
import { useProviderProfile } from "@/features/provider-workspace/useProviderProfile";
import {
  applyProviderReviewFilterChange,
  buildProviderReviewListQuery,
  buildProviderReviewReconcileQuery,
  CLOSED_REVIEW_DIALOG_STATE,
  evaluateProviderReviewRespondEligibility,
  INITIAL_PROVIDER_REVIEW_FILTERS,
  openReviewResponseDialogState,
  reconcileProviderReviewResponse,
  validateProviderReviewResponseDraft,
  type PendingProviderReviewUncertain,
  type ProviderReviewDialogState,
  type ProviderReviewFilters,
} from "./reviewLogic";

type ReviewsListState =
  | { status: "loading"; data: ProviderReviewListPage | null; error: null }
  | { status: "ready"; data: ProviderReviewListPage; error: null }
  | {
      status: "error";
      data: ProviderReviewListPage | null;
      error: ProviderApiErrorInfo;
    };

type ScopedFeedback = Readonly<{
  identity: string;
  tone: "success" | "warning" | "error";
  message: string;
}>;

const INITIAL_LIST_STATE: ReviewsListState = {
  status: "loading",
  data: null,
  error: null,
};

export function useProviderReviews() {
  const profileState = useProviderProfile();
  const {
    sessionBoundary,
    status: profileStatus,
    profile,
    permissions,
    markNotFound,
    reload: reloadProfile,
  } = profileState;

  const [filters, setFilters] = useState<ProviderReviewFilters>(
    INITIAL_PROVIDER_REVIEW_FILTERS,
  );
  const [listState, setListState] =
    useState<ReviewsListState>(INITIAL_LIST_STATE);
  const [dialogState, setDialogState] = useState<ProviderReviewDialogState>(
    CLOSED_REVIEW_DIALOG_STATE,
  );
  const [pendingMap, setPendingMap] = useState<
    Readonly<Record<string, PendingProviderReviewUncertain>>
  >({});
  const [feedback, setFeedback] = useState<ScopedFeedback | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(0);

  const listControllerRef = useRef<AbortController | null>(null);
  const mutationControllerRef = useRef<AbortController | null>(null);
  const submittingRef = useRef(false);
  const reconcilingRef = useRef(false);
  const identityRef = useRef<string | null>(null);
  const anchorRef = useRef<string | null>(null);

  useEffect(() => {
    identityRef.current = sessionBoundary.identity;
  }, [sessionBoundary.identity]);

  useEffect(() => {
    return () => {
      listControllerRef.current?.abort();
      mutationControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!sessionBoundary.resetPrivateState) return;
    listControllerRef.current?.abort();
    mutationControllerRef.current?.abort();
    submittingRef.current = false;
    reconcilingRef.current = false;
    anchorRef.current = null;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setFilters(INITIAL_PROVIDER_REVIEW_FILTERS);
      setListState(INITIAL_LIST_STATE);
      setDialogState(CLOSED_REVIEW_DIALOG_STATE);
      setPendingMap({});
      setFeedback(null);
      setCooldownUntil(null);
    });
    return () => {
      cancelled = true;
    };
  }, [sessionBoundary.resetPrivateState]);

  useEffect(() => {
    if (cooldownUntil === null) return;
    const target = cooldownUntil;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= target) window.clearInterval(timer);
    }, 500);
    return () => window.clearInterval(timer);
  }, [cooldownUntil]);

  const startCooldown = useCallback((seconds: number | null) => {
    if (!seconds || seconds <= 0) return;
    const now = Date.now();
    setNowMs(now);
    setCooldownUntil(now + seconds * 1000);
  }, []);

  const cooldownSeconds =
    cooldownUntil !== null && cooldownUntil > nowMs
      ? Math.ceil((cooldownUntil - nowMs) / 1000)
      : 0;

  const canFetch =
    sessionBoundary.canFetchPrivate &&
    !sessionBoundary.hidePrivateData &&
    profileStatus !== "not-found" &&
    sessionBoundary.identity !== null;

  useEffect(() => {
    if (!canFetch || !sessionBoundary.identity) {
      listControllerRef.current?.abort();
      return;
    }

    listControllerRef.current?.abort();
    const controller = new AbortController();
    listControllerRef.current = controller;
    const targetIdentity = sessionBoundary.identity;
    const query = buildProviderReviewListQuery(filters);

    let cancelled = false;
    Promise.resolve().then(async () => {
      if (cancelled || controller.signal.aborted) return;
      setListState((current) => ({
        status: "loading",
        data: current.data,
        error: null,
      }));

      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const page = await listProviderReviews(query, {
            signal: controller.signal,
          });
          if (
            cancelled ||
            controller.signal.aborted ||
            providerSessionIdentityKey(snapshot()) !== targetIdentity ||
            identityRef.current !== targetIdentity
          ) {
            return;
          }
          anchorRef.current = page.query.maxId;
          setListState({ status: "ready", data: page, error: null });
          return;
        } catch (err) {
          if (
            cancelled ||
            controller.signal.aborted ||
            providerSessionIdentityKey(snapshot()) !== targetIdentity ||
            identityRef.current !== targetIdentity
          ) {
            return;
          }
          if (isRequestCancelled(err)) {
            if (attempt === 0) continue;
            setListState((current) => ({
              status: "error",
              data: current.data,
              error: classifyProviderError(
                new ApiError("network"),
                "list-reviews",
              ),
            }));
            return;
          }
          const info = classifyProviderError(err, "list-reviews");
          if (info.code === "PROVIDER_PROFILE_NOT_FOUND") {
            markNotFound();
            return;
          }
          startCooldown(info.retryAfterSeconds);
          setListState((current) => ({
            status: "error",
            data: current.data,
            error: info,
          }));
          return;
        }
      }
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [canFetch, sessionBoundary.identity, filters, reloadNonce, markNotFound, startCooldown]);

  const activePendingList = useMemo(() => {
    if (!sessionBoundary.identity || sessionBoundary.resetPrivateState) {
      return [] as PendingProviderReviewUncertain[];
    }
    return Object.values(pendingMap).filter(
      (entry) => entry.identity === sessionBoundary.identity,
    );
  }, [pendingMap, sessionBoundary.identity, sessionBoundary.resetPrivateState]);

  const activePendingIds = useMemo(
    () => new Set(activePendingList.map((entry) => entry.reviewId)),
    [activePendingList],
  );

  const activeFeedback =
    feedback !== null &&
    !sessionBoundary.hidePrivateData &&
    !sessionBoundary.resetPrivateState &&
    sessionBoundary.identity !== null &&
    feedback.identity === sessionBoundary.identity
      ? feedback
      : null;

  const setRatingFilter = useCallback((rating: number | null) => {
    anchorRef.current = null;
    setFilters((current) =>
      applyProviderReviewFilterChange(current, { rating }),
    );
  }, []);

  const setVisibilityFilter = useCallback(
    (visibility: ProviderReviewVisibilityFilter) => {
      anchorRef.current = null;
      setFilters((current) =>
        applyProviderReviewFilterChange(current, { visibility }),
      );
    },
    [],
  );

  const setRespondedFilter = useCallback(
    (responded: ProviderReviewRespondedFilter) => {
      anchorRef.current = null;
      setFilters((current) =>
        applyProviderReviewFilterChange(current, { responded }),
      );
    },
    [],
  );

  const setSort = useCallback((sort: ProviderReviewSort) => {
    anchorRef.current = null;
    setFilters((current) => applyProviderReviewFilterChange(current, { sort }));
  }, []);

  const resetFilters = useCallback(() => {
    anchorRef.current = null;
    setFilters(INITIAL_PROVIDER_REVIEW_FILTERS);
  }, []);

  const goToPage = useCallback((nextPage: number) => {
    if (nextPage < 1) return;
    setFilters((current) => ({
      ...current,
      page: nextPage,
      maxId: nextPage === 1 ? null : (current.maxId ?? anchorRef.current),
    }));
  }, []);

  const reload = useCallback(() => {
    if (sessionBoundary.lockActions || cooldownSeconds > 0) return;
    anchorRef.current = null;
    setFilters((current) => ({ ...current, page: 1, maxId: null }));
    setReloadNonce((n) => n + 1);
  }, [sessionBoundary.lockActions, cooldownSeconds]);

  const openRespondDialog = useCallback(
    (review: ProviderReview) => {
      if (
        submittingRef.current ||
        reconcilingRef.current ||
        sessionBoundary.lockActions ||
        !sessionBoundary.identity
      ) {
        return;
      }
      const existing = pendingMap[review.id] ?? null;
      const scopedPending =
        existing && existing.identity === sessionBoundary.identity
          ? existing
          : null;
      if (!scopedPending) {
        const eligibility = evaluateProviderReviewRespondEligibility(
          review,
          permissions,
        );
        if (!eligibility.eligible) return;
      }
      setFeedback(null);
      setDialogState(openReviewResponseDialogState(review, scopedPending));
    },
    [pendingMap, permissions, sessionBoundary.identity, sessionBoundary.lockActions],
  );

  const closeRespondDialog = useCallback(() => {
    if (submittingRef.current || reconcilingRef.current) return;
    setDialogState(CLOSED_REVIEW_DIALOG_STATE);
  }, []);

  const changeDraftText = useCallback((text: string) => {
    setDialogState((current) => {
      if (current.phase !== "editing") return current;
      return {
        ...current,
        draftText: text,
        validationError: null,
        submitError: null,
      };
    });
  }, []);

  const submitResponse = useCallback(async () => {
    if (
      submittingRef.current ||
      reconcilingRef.current ||
      sessionBoundary.lockActions ||
      cooldownSeconds > 0 ||
      !sessionBoundary.identity ||
      dialogState.phase !== "editing"
    ) {
      return;
    }

    const review = dialogState.review;
    const eligibility = evaluateProviderReviewRespondEligibility(
      review,
      permissions,
    );
    if (!eligibility.eligible) return;

    const validationError = validateProviderReviewResponseDraft(
      dialogState.draftText,
    );
    if (validationError) {
      setDialogState((current) =>
        current.phase === "editing"
          ? { ...current, validationError }
          : current,
      );
      return;
    }

    submittingRef.current = true;
    const attemptIdentity = sessionBoundary.identity;
    const draftText = dialogState.draftText;
    const normalizedText = normalizeProviderReviewResponseText(draftText);

    mutationControllerRef.current?.abort();
    const controller = new AbortController();
    mutationControllerRef.current = controller;

    setDialogState({
      phase: "submitting",
      review,
      draftText,
      validationError: null,
      submitError: null,
      reconcileError: null,
      reconcileNote: null,
    });

    try {
      const updated = await respondToProviderReview(
        review.id,
        { text: normalizedText },
        { signal: controller.signal },
      );
      const liveIdentity = providerSessionIdentityKey(snapshot());
      if (
        liveIdentity !== attemptIdentity ||
        identityRef.current !== attemptIdentity
      ) {
        return;
      }
      if (controller.signal.aborted) {
        const err = classifyProviderError(
          new ApiError("network"),
          "respond-review",
        );
        const pendingEntry: PendingProviderReviewUncertain = {
          identity: attemptIdentity,
          reviewId: review.id,
          review,
          draftText,
          error: err,
          reconcileError: null,
          reconcileNote: null,
        };
        setPendingMap((prev) => ({ ...prev, [review.id]: pendingEntry }));
        setDialogState({
          phase: "unknown",
          review,
          draftText,
          validationError: null,
          submitError: err,
          reconcileError: null,
          reconcileNote: null,
        });
        return;
      }

      setPendingMap((prev) => {
        if (!Object.hasOwn(prev, review.id)) return prev;
        const copy = { ...prev };
        delete copy[review.id];
        return copy;
      });
      setListState((current) =>
        current.data
          ? {
              status: "ready",
              data: {
                ...current.data,
                items: current.data.items.map((item) =>
                  item.id === updated.id ? updated : item,
                ),
              },
              error: null,
            }
          : current,
      );
      setDialogState(CLOSED_REVIEW_DIALOG_STATE);
      setFeedback({
        identity: attemptIdentity,
        tone: "success",
        message: formatMessage(vi.provider.reviews.feedback.responded, {
          id: updated.id,
        }),
      });
      setReloadNonce((n) => n + 1);
    } catch (err) {
      if (isRequestCancelled(err) || controller.signal.aborted) {
        const liveIdentity = providerSessionIdentityKey(snapshot());
        if (
          liveIdentity === attemptIdentity &&
          identityRef.current === attemptIdentity
        ) {
          const unknownErr = classifyProviderError(
            new ApiError("network"),
            "respond-review",
          );
          const pendingEntry: PendingProviderReviewUncertain = {
            identity: attemptIdentity,
            reviewId: review.id,
            review,
            draftText,
            error: unknownErr,
            reconcileError: null,
            reconcileNote: null,
          };
          setPendingMap((prev) => ({ ...prev, [review.id]: pendingEntry }));
          setDialogState({
            phase: "unknown",
            review,
            draftText,
            validationError: null,
            submitError: unknownErr,
            reconcileError: null,
            reconcileNote: null,
          });
        }
        return;
      }

      if (
        providerSessionIdentityKey(snapshot()) !== attemptIdentity ||
        identityRef.current !== attemptIdentity
      ) {
        return;
      }

      const info = classifyProviderError(err, "respond-review");
      if (info.outcome === "session-ended") {
        setDialogState(CLOSED_REVIEW_DIALOG_STATE);
        return;
      }

      startCooldown(info.retryAfterSeconds);

      if (info.outcome === "unknown") {
        const pendingEntry: PendingProviderReviewUncertain = {
          identity: attemptIdentity,
          reviewId: review.id,
          review,
          draftText,
          error: info,
          reconcileError: null,
          reconcileNote: null,
        };
        setPendingMap((prev) => ({ ...prev, [review.id]: pendingEntry }));
        setDialogState({
          phase: "unknown",
          review,
          draftText,
          validationError: null,
          submitError: info,
          reconcileError: null,
          reconcileNote: null,
        });
        return;
      }

      if (
        info.code === "REVIEW_ALREADY_RESPONDED" ||
        info.code === "REVIEW_HIDDEN" ||
        info.code === "REVIEW_NOT_FOUND" ||
        info.code === "PROVIDER_REVIEW_RESPOND_FORBIDDEN"
      ) {
        setDialogState(CLOSED_REVIEW_DIALOG_STATE);
        setFeedback({
          identity: attemptIdentity,
          tone: "warning",
          message: formatMessage(vi.provider.reviews.feedback.conflictSynced, {
            message: getProviderErrorMessage(info),
          }),
        });
        if (info.code === "PROVIDER_REVIEW_RESPOND_FORBIDDEN") {
          void reloadProfile();
        }
        setReloadNonce((n) => n + 1);
        return;
      }

      setDialogState({
        phase: "editing",
        review,
        draftText,
        validationError: null,
        submitError: info,
        reconcileError: null,
        reconcileNote: null,
      });
    } finally {
      submittingRef.current = false;
      if (mutationControllerRef.current === controller) {
        mutationControllerRef.current = null;
      }
    }
  }, [
    cooldownSeconds,
    dialogState,
    permissions,
    reloadProfile,
    sessionBoundary.identity,
    sessionBoundary.lockActions,
    startCooldown,
  ]);

  const reconcileResponse = useCallback(async () => {
    if (
      submittingRef.current ||
      reconcilingRef.current ||
      sessionBoundary.lockActions ||
      cooldownSeconds > 0 ||
      !sessionBoundary.identity ||
      dialogState.phase !== "unknown"
    ) {
      return;
    }

    reconcilingRef.current = true;
    const attemptIdentity = sessionBoundary.identity;
    const targetReview = dialogState.review;
    const draftText = dialogState.draftText;
    const originalError =
      dialogState.submitError ??
      classifyProviderError(new ApiError("network"), "respond-review");

    mutationControllerRef.current?.abort();
    const controller = new AbortController();
    mutationControllerRef.current = controller;

    setDialogState({
      phase: "reconciling",
      review: targetReview,
      draftText,
      validationError: null,
      submitError: originalError,
      reconcileError: null,
      reconcileNote: null,
    });

    try {
      let found: ProviderReview | null = null;
      for (let pageNum = 1; pageNum <= 3; pageNum += 1) {
        const page = await listProviderReviews(
          buildProviderReviewReconcileQuery(targetReview.id, pageNum),
          { signal: controller.signal },
        );
        const match =
          page.items.find((item) => item.id === targetReview.id) ?? null;
        if (match) {
          found = match;
          break;
        }
        if (!page.meta.hasNextPage) break;
      }

      if (
        controller.signal.aborted ||
        providerSessionIdentityKey(snapshot()) !== attemptIdentity ||
        identityRef.current !== attemptIdentity
      ) {
        return;
      }

      const outcome = reconcileProviderReviewResponse(found, targetReview.id);

      if (outcome === "saved" && found) {
        setPendingMap((prev) => {
          const copy = { ...prev };
          delete copy[targetReview.id];
          return copy;
        });
        setListState((current) =>
          current.data
            ? {
                status: "ready",
                data: {
                  ...current.data,
                  items: current.data.items.map((item) =>
                    item.id === found.id ? found : item,
                  ),
                },
                error: null,
              }
            : current,
        );
        setDialogState(CLOSED_REVIEW_DIALOG_STATE);
        setFeedback({
          identity: attemptIdentity,
          tone: "success",
          message: formatMessage(vi.provider.reviews.feedback.reconciledSaved, {
            id: found.id,
          }),
        });
        setReloadNonce((n) => n + 1);
        return;
      }

      if (outcome === "hidden-observed" && found) {
        setPendingMap((prev) => {
          const copy = { ...prev };
          delete copy[targetReview.id];
          return copy;
        });
        setDialogState(CLOSED_REVIEW_DIALOG_STATE);
        setFeedback({
          identity: attemptIdentity,
          tone: "warning",
          message: formatMessage(
            vi.provider.reviews.dialog.reconcileHiddenObserved,
            { id: found.id },
          ),
        });
        setReloadNonce((n) => n + 1);
        return;
      }

      if (outcome === "not-found") {
        setPendingMap((prev) => {
          const copy = { ...prev };
          delete copy[targetReview.id];
          return copy;
        });
        setDialogState(CLOSED_REVIEW_DIALOG_STATE);
        setFeedback({
          identity: attemptIdentity,
          tone: "warning",
          message: formatMessage(vi.provider.reviews.dialog.reconcileNotFound, {
            id: targetReview.id,
          }),
        });
        setReloadNonce((n) => n + 1);
        return;
      }

      // source-observed: keep submit LOCKED in unknown state with neutral note.
      const note = formatMessage(
        vi.provider.reviews.dialog.reconcileSourceObserved,
        { id: targetReview.id },
      );
      const updatedPending: PendingProviderReviewUncertain = {
        identity: attemptIdentity,
        reviewId: targetReview.id,
        review: found ?? targetReview,
        draftText,
        error: originalError,
        reconcileError: null,
        reconcileNote: note,
      };
      setPendingMap((prev) => ({ ...prev, [targetReview.id]: updatedPending }));
      setDialogState({
        phase: "unknown",
        review: found ?? targetReview,
        draftText,
        validationError: null,
        submitError: originalError,
        reconcileError: null,
        reconcileNote: note,
      });
    } catch (err) {
      if (isRequestCancelled(err) || controller.signal.aborted) {
        if (
          providerSessionIdentityKey(snapshot()) === attemptIdentity &&
          identityRef.current === attemptIdentity
        ) {
          setDialogState({
            phase: "unknown",
            review: targetReview,
            draftText,
            validationError: null,
            submitError: originalError,
            reconcileError: null,
            reconcileNote: null,
          });
        }
        return;
      }
      if (
        providerSessionIdentityKey(snapshot()) !== attemptIdentity ||
        identityRef.current !== attemptIdentity
      ) {
        return;
      }
      const info = classifyProviderError(err, "list-reviews");
      startCooldown(info.retryAfterSeconds);
      if (info.outcome === "session-ended") {
        setDialogState(CLOSED_REVIEW_DIALOG_STATE);
        return;
      }
      setPendingMap((prev) => {
        const existing = prev[targetReview.id];
        if (!existing) return prev;
        return {
          ...prev,
          [targetReview.id]: { ...existing, reconcileError: info },
        };
      });
      setDialogState({
        phase: "unknown",
        review: targetReview,
        draftText,
        validationError: null,
        submitError: originalError,
        reconcileError: info,
        reconcileNote: null,
      });
    } finally {
      reconcilingRef.current = false;
      if (mutationControllerRef.current === controller) {
        mutationControllerRef.current = null;
      }
    }
  }, [
    cooldownSeconds,
    dialogState,
    sessionBoundary.identity,
    sessionBoundary.lockActions,
    startCooldown,
  ]);

  return {
    profileState,
    sessionBoundary,
    profileStatus,
    profile,
    permissions,
    filters,
    listState,
    dialogState,
    activePendingList,
    activePendingIds,
    activeFeedback,
    cooldownSeconds,
    setRatingFilter,
    setVisibilityFilter,
    setRespondedFilter,
    setSort,
    resetFilters,
    goToPage,
    reload,
    openRespondDialog,
    closeRespondDialog,
    changeDraftText,
    submitResponse,
    reconcileResponse,
  };
}
