"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { queryKeys } from "../../lib/api/queryCache";
import { bootstrap, privateCache, retrySession } from "../session/client";
import { useSession } from "../session/SessionProvider";
import { createAdminWorkspaceApi } from "../admin-workspace/liveApi";
import { createAdminActivityLogsController } from "./adminActivityLogsLogic";

export function useAdminActivityLogs() {
  const sessionState = useSession();
  const [controller] = useState(() =>
    createAdminActivityLogsController({
      api: createAdminWorkspaceApi(),
      runBootstrap: bootstrap,
      onInvalidateCache: () => {
        privateCache.invalidate(queryKeys.admin.activityLogs());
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

  const summaryLog = useMemo(() => {
    if (!state.selectedLogId || !state.listState.data) return null;
    return (
      state.listState.data.items.find(
        (item) => item.id === state.selectedLogId,
      ) ?? null
    );
  }, [state.listState.data, state.selectedLogId]);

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
    filterDraft: state.filterDraft,
    filterErrors: state.filterErrors,
    appliedQuery: state.appliedQuery,
    appliedWire: state.appliedWire,
    listState: state.listState,
    selectedLogId: state.selectedLogId,
    summaryLog,
    detailState: state.detailState,
    cooldownSeconds,
    retryingSession,
    updateDraft: controller.updateDraft,
    clearDateBound: controller.clearDateBound,
    applyFilters: controller.applyFilters,
    setLimit: controller.setLimit,
    resetFilters: controller.resetFilters,
    goToPreviousPage: controller.goToPreviousPage,
    goToNextPage: controller.goToNextPage,
    goToFirstPage: controller.goToFirstPage,
    reloadList: controller.reloadList,
    recheckAfterForbiddenRole: controller.recheckAfterForbiddenRole,
    openLog: controller.openLog,
    closeLog: controller.closeLog,
    retryDetail: controller.retryDetail,
    retrySession: handleRetrySession,
  };
}
