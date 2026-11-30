"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { queryKeys } from "../../lib/api/queryCache";
import { bootstrap, privateCache, retrySession } from "../session/client";
import { useSession } from "../session/SessionProvider";
import { createAdminWorkspaceApi } from "../admin-workspace/liveApi";
import { createAdminOverviewController } from "./adminOverviewLogic";

export function useAdminOverview() {
  const sessionState = useSession();
  const [controller] = useState(() =>
    createAdminOverviewController({
      api: createAdminWorkspaceApi(),
      runBootstrap: bootstrap,
      onInvalidateCache: () => {
        privateCache.invalidate(queryKeys.admin.all());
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

  const handleRetrySession = useCallback(async () => {
    if (retryingSession) return;
    setRetryingSession(true);
    try {
      await retrySession();
    } catch {
      // SessionProvider handles persistent error status.
    } finally {
      setRetryingSession(false);
    }
  }, [retryingSession]);

  return {
    boundary: state.boundary,
    forbiddenRoleState: state.forbiddenRoleState,
    statsState: state.statsState,
    pendingState: state.pendingState,
    cooldownSeconds,
    retryingSession,
    reloadStats: controller.reloadStats,
    reloadPending: controller.reloadPending,
    reloadAll: controller.reloadAll,
    recheckAfterForbiddenRole: controller.recheckAfterForbiddenRole,
    retrySession: handleRetrySession,
  };
}
