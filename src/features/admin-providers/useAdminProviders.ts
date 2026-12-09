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
import {
  createAdminProvidersController,
  parseAdminProviderStatusFilter,
  type AdminProviderStatusFilter,
} from "./adminProvidersLogic";

function readStatusFilterFromUrl(): AdminProviderStatusFilter {
  if (typeof window === "undefined") return "all";
  return parseAdminProviderStatusFilter(
    new URLSearchParams(window.location.search).get("status"),
  );
}

function writeStatusFilterToUrl(next: AdminProviderStatusFilter) {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (next === "all") {
    params.delete("status");
  } else {
    params.set("status", next);
  }
  const query = params.toString();
  const href =
    window.location.pathname +
    (query ? `?${query}` : "") +
    window.location.hash;
  if (
    window.location.pathname + window.location.search + window.location.hash !==
    href
  ) {
    window.history.replaceState(null, "", href);
  }
}

export function useAdminProviders() {
  const sessionState = useSession();
  const [controller] = useState(() =>
    createAdminProvidersController({
      api: createAdminWorkspaceApi(),
      runBootstrap: bootstrap,
      initialStatusFilter: readStatusFilterFromUrl(),
      onInvalidateCache: (providerId) => {
        privateCache.invalidate(queryKeys.admin.providers());
        if (providerId) {
          privateCache.invalidate(queryKeys.admin.providerDetail(providerId));
        }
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
    const handlePopState = () => {
      controller.setStatusFilter(readStatusFilterFromUrl());
    };
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [controller]);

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

  const summaryProvider = useMemo(() => {
    if (!state.selectedProviderId || !state.listState.data) return null;
    return (
      state.listState.data.find(
        (item) => item.id === state.selectedProviderId,
      ) ?? null
    );
  }, [state.listState.data, state.selectedProviderId]);

  const handleSetStatusFilter = useCallback(
    (next: AdminProviderStatusFilter) => {
      controller.setStatusFilter(next);
      writeStatusFilterToUrl(next);
    },
    [controller],
  );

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
    statusFilter: state.statusFilter,
    listState: state.listState,
    detailState: state.detailState,
    selectedProviderId: state.selectedProviderId,
    summaryProvider,
    draftState: state.draftState,
    pendingUncertainMap: state.pendingUncertain,
    pendingUncertainList,
    pendingUncertainIds,
    feedback: state.feedback,
    cooldownSeconds,
    retryingSession,
    setStatusFilter: handleSetStatusFilter,
    reloadList: controller.reloadList,
    recheckAfterForbiddenRole: controller.recheckAfterForbiddenRole,
    openProvider: controller.openProvider,
    closeProvider: controller.closeProvider,
    retryDetail: controller.retryDetail,
    beginAction: controller.beginAction,
    cancelAction: controller.cancelAction,
    submitAction: controller.submitAction,
    reconcileUnknown: controller.reconcileUnknown,
    retrySession: handleRetrySession,
  };
}
