"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { queryKeys } from "../../lib/api/queryCache";
import { listPendingUncertain } from "../../lib/auth/roleBoundary";
import {
  bootstrap,
  privateCache,
  retrySession,
  snapshot as getLiveClientSnapshot,
} from "../session/client";
import { useSession } from "../session/SessionProvider";
import { createAdminWorkspaceApi } from "../admin-workspace/liveApi";
import { useAdminNameLookups } from "../admin-workspace/adminLookup";
import { createAdminReviewsController } from "./adminReviewsLogic";

export function useAdminReviews() {
  const sessionState = useSession();
  const [controller] = useState(() =>
    createAdminReviewsController({
      api: createAdminWorkspaceApi(),
      runBootstrap: bootstrap,
      onInvalidateCache: (reviewId) => {
        privateCache.invalidate(queryKeys.admin.reviews());
        if (reviewId) {
          privateCache.invalidate(queryKeys.admin.reviewDetail(reviewId));
        }
        privateCache.invalidate(queryKeys.admin.providers());
        privateCache.invalidate(queryKeys.admin.statistics());
        privateCache.invalidate(queryKeys.admin.activityLogs());
      },
      getLiveSessionSnapshot: () => {
        const live = getLiveClientSnapshot();
        return { status: live.status, session: live.session };
      },
    }),
  );

  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  const [retryingSession, setRetryingSession] = useState(false);
  const [cooldownTrack, setCooldownTrack] = useState<{
    untilMs: number;
    remaining: number;
  }>({ untilMs: 0, remaining: 0 });

  useEffect(() => {
    controller.syncBoundary({
      status: sessionState.status,
      session: sessionState.session,
    });
  }, [controller, sessionState.status, sessionState.session]);

  useEffect(() => {
    return () => {
      controller.interruptForHide();
    };
  }, [controller]);

  useEffect(() => {
    const untilMs = state.cooldownUntilMs;
    if (untilMs <= 0) return;

    const readRemaining = () =>
      untilMs > Date.now()
        ? Math.max(1, Math.ceil((untilMs - Date.now()) / 1000))
        : 0;

    const initialTimer = window.setTimeout(() => {
      setCooldownTrack({ untilMs, remaining: readRemaining() });
    }, 0);

    const interval = window.setInterval(() => {
      const remaining = readRemaining();
      setCooldownTrack({ untilMs, remaining });
      if (remaining <= 0) {
        window.clearInterval(interval);
      }
    }, 1000);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [state.cooldownUntilMs]);

  const cooldownSeconds =
    state.cooldownUntilMs <= 0
      ? 0
      : cooldownTrack.untilMs === state.cooldownUntilMs
        ? cooldownTrack.remaining
        : Math.max(
            1,
            Math.ceil((state.cooldownUntilMs - state.cooldownSetAtMs) / 1000),
          );

  const pendingUncertainList = useMemo(
    () => listPendingUncertain(state.pendingUncertain, state.boundary.identity),
    [state.pendingUncertain, state.boundary.identity],
  );

  const pendingUncertainIds = useMemo(
    () => new Set(pendingUncertainList.map((entry) => entry.key)),
    [pendingUncertainList],
  );

  const summaryReview = useMemo(() => {
    if (!state.selectedReviewId || !state.listState.data) return null;
    return (
      state.listState.data.find((item) => item.id === state.selectedReviewId) ??
      null
    );
  }, [state.listState.data, state.selectedReviewId]);

  const { providerNames, userNames } = useAdminNameLookups({
    identity: state.boundary.identity,
    canFetch: state.boundary.canFetch && state.forbiddenRoleState === "none",
    includeProviders: true,
    includeUsers: true,
  });

  const handleRetrySession = useCallback(async () => {
    if (retryingSession) return;
    setRetryingSession(true);
    try {
      await retrySession();
    } catch {
      // SessionProvider retains persistent error UI.
    } finally {
      setRetryingSession(false);
    }
  }, [retryingSession]);

  return {
    boundary: state.boundary,
    forbiddenRoleState: state.forbiddenRoleState,
    visibilityFilter: state.visibilityFilter,
    listState: state.listState,
    detailState: state.detailState,
    selectedReviewId: state.selectedReviewId,
    summaryReview,
    draftState: state.draftState,
    pendingUncertainMap: state.pendingUncertain,
    pendingUncertainList,
    pendingUncertainIds,
    feedback: state.feedback,
    providerNames,
    userNames,
    cooldownSeconds,
    retryingSession,
    setVisibilityFilter: controller.setVisibilityFilter,
    reloadList: controller.reloadList,
    recheckAfterForbiddenRole: controller.recheckAfterForbiddenRole,
    openReview: controller.openReview,
    closeReview: controller.closeReview,
    retryDetail: controller.retryDetail,
    beginAction: controller.beginAction,
    cancelAction: controller.cancelAction,
    submitAction: controller.submitAction,
    reconcileUnknown: controller.reconcileUnknown,
    retrySession: handleRetrySession,
  };
}
