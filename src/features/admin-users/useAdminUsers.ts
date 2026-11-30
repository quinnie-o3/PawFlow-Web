"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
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
import { createAdminUsersController } from "./adminUsersLogic";

export function useAdminUsers() {
  const sessionState = useSession();
  const [controller] = useState(() =>
    createAdminUsersController({
      api: createAdminWorkspaceApi(),
      runBootstrap: bootstrap,
      onInvalidateCache: (userId) => {
        privateCache.invalidate(queryKeys.admin.users());
        if (userId) {
          privateCache.invalidate(queryKeys.admin.userDetail(userId));
        }
        privateCache.invalidate(queryKeys.admin.statistics());
        privateCache.invalidate(queryKeys.admin.activityLogs());
        privateCache.invalidate(queryKeys.admin.providers());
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

  const summaryUser = useMemo(() => {
    if (!state.selectedUserId || !state.listState.data) return null;
    return (
      state.listState.data.find((item) => item.id === state.selectedUserId) ??
      null
    );
  }, [state.listState.data, state.selectedUserId]);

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
    currentAdminUserId: state.currentAdminUserId,
    forbiddenRoleState: state.forbiddenRoleState,
    roleFilter: state.roleFilter,
    statusFilter: state.statusFilter,
    listState: state.listState,
    detailState: state.detailState,
    selectedUserId: state.selectedUserId,
    summaryUser,
    draftState: state.draftState,
    pendingUncertainMap: state.pendingUncertain,
    pendingUncertainList,
    pendingUncertainIds,
    feedback: state.feedback,
    cooldownSeconds,
    retryingSession,
    setRoleFilter: controller.setRoleFilter,
    setStatusFilter: controller.setStatusFilter,
    resetServerFilters: controller.resetServerFilters,
    reloadList: controller.reloadList,
    recheckAfterForbiddenRole: controller.recheckAfterForbiddenRole,
    openUser: controller.openUser,
    closeUser: controller.closeUser,
    retryDetail: controller.retryDetail,
    beginAction: controller.beginAction,
    cancelAction: controller.cancelAction,
    submitAction: controller.submitAction,
    reconcileUnknown: controller.reconcileUnknown,
    retrySession: handleRetrySession,
  };
}
