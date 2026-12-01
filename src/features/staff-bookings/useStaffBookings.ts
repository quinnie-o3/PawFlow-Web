"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { queryKeys } from "../../lib/api/queryCache";
import {
  evaluateRoleSessionBoundary,
  listPendingUncertain,
} from "../../lib/auth/roleBoundary";
import {
  bootstrap,
  privateCache,
  retrySession,
  snapshot as getLiveClientSnapshot,
} from "../session/client";
import { useSession } from "../session/SessionProvider";
import { createStaffBookingsApi } from "./liveApi";
import { createStaffBookingsController } from "./staffBookingLogic";
import type { StaffBookingAction } from "./types";

export function useStaffBookings() {
  const sessionState = useSession();
  const [controller] = useState(() =>
    createStaffBookingsController({
      api: createStaffBookingsApi(),
      runBootstrap: bootstrap,
      onInvalidateCache: () => {
        privateCache.invalidate(queryKeys.staff.all());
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

  const submittingRef = useRef(false);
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
      submittingRef.current = false;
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

  const submitAction = useCallback(
    async (action: StaffBookingAction, reason: string) => {
      if (submittingRef.current) return;
      submittingRef.current = true;
      try {
        await controller.submitAction(action, reason);
      } finally {
        submittingRef.current = false;
      }
    },
    [controller],
  );

  const reconcileUnknown = useCallback(async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    try {
      await controller.reconcileUnknown();
    } finally {
      submittingRef.current = false;
    }
  }, [controller]);

  const handleRetrySession = useCallback(async () => {
    if (retryingSession) return;
    setRetryingSession(true);
    try {
      await retrySession();
    } finally {
      setRetryingSession(false);
    }
  }, [retryingSession]);

  const liveBoundary = useMemo(
    () =>
      evaluateRoleSessionBoundary("PROVIDER_STAFF", state.boundary.identity, {
        status: sessionState.status,
        session: sessionState.session,
      }),
    [state.boundary.identity, sessionState.status, sessionState.session],
  );

  const pendingUncertainList = useMemo(
    () => listPendingUncertain(state.pendingUncertain, liveBoundary.identity),
    [state.pendingUncertain, liveBoundary.identity],
  );

  const pendingUncertainIds = useMemo(
    () => new Set(pendingUncertainList.map((entry) => entry.key)),
    [pendingUncertainList],
  );

  const summaryBooking = useMemo(() => {
    if (!state.selectedBookingId || !state.listState.data) return null;
    return (
      state.listState.data.find(
        (item) => item.id === state.selectedBookingId,
      ) ?? null
    );
  }, [state.listState.data, state.selectedBookingId]);

  const staffName =
    sessionState.status === "authenticated" &&
    sessionState.session?.user?.role === "PROVIDER_STAFF" &&
    sessionState.session.user.fullName.trim()
      ? sessionState.session.user.fullName.trim()
      : null;

  return {
    boundary: liveBoundary,
    staffName,
    listState: state.listState,
    detailState: state.detailState,
    selectedBookingId: state.selectedBookingId,
    summaryBooking,
    draftState: state.draftState,
    pendingUncertainList,
    pendingUncertainIds,
    feedback: state.feedback,
    associationRequired: state.associationRequired,
    forbiddenRoleState: state.forbiddenRoleState,
    cooldownSeconds,
    retryingSession,
    reloadList: controller.reloadList,
    recheckAssociation: controller.recheckAssociation,
    recheckAfterForbiddenRole: controller.recheckAfterForbiddenRole,
    openBooking: controller.openBooking,
    closeBooking: controller.closeBooking,
    retryDetail: controller.retryDetail,
    beginAction: controller.beginAction,
    cancelAction: controller.cancelAction,
    setDraftReason: controller.setDraftReason,
    submitAction,
    reconcileUnknown,
    retrySession: handleRetrySession,
  };
}
