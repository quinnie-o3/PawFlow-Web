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
import {
  createAdminCategoriesController,
  type MasterDataDetailRecord,
  type MasterDataKind,
  type PendingMasterDataCreateEntry,
} from "./adminCategoriesLogic";

export function useAdminCategories() {
  const sessionState = useSession();
  const [controller] = useState(() =>
    createAdminCategoriesController({
      api: createAdminWorkspaceApi(),
      runBootstrap: bootstrap,
      onInvalidateCache: (kind, id) => {
        if (!kind || kind === "service-category") {
          privateCache.invalidate(queryKeys.admin.serviceCategories());
          if (kind === "service-category" && id) {
            privateCache.invalidate(queryKeys.admin.serviceCategoryDetail(id));
          }
        }
        if (!kind || kind === "pet-type") {
          privateCache.invalidate(queryKeys.admin.petTypes());
          if (kind === "pet-type" && id) {
            privateCache.invalidate(queryKeys.admin.petTypeDetail(id));
          }
        }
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

  const pendingRecordList = useMemo(
    () =>
      listPendingUncertain(
        state.pendingRecordUncertain,
        state.boundary.identity,
      ),
    [state.pendingRecordUncertain, state.boundary.identity],
  );

  const pendingRecordKeys = useMemo(
    () => new Set(pendingRecordList.map((entry) => entry.key)),
    [pendingRecordList],
  );

  const pendingCreateList = useMemo(() => {
    const out: PendingMasterDataCreateEntry[] = [];
    const identity = state.boundary.identity;
    if (!identity) return out;
    const cat = state.pendingCreates["service-category"];
    if (cat && cat.identity === identity) out.push(cat);
    const pet = state.pendingCreates["pet-type"];
    if (pet && pet.identity === identity) out.push(pet);
    return out;
  }, [state.pendingCreates, state.boundary.identity]);

  const summaryRecord = useMemo<MasterDataDetailRecord | null>(() => {
    if (!state.selectedTarget) return null;
    if (state.selectedTarget.kind === "service-category") {
      const found =
        state.serviceCategoriesState.data?.find(
          (item) => item.id === state.selectedTarget?.id,
        ) ?? null;
      return found ? { kind: "service-category", item: found } : null;
    }
    const found =
      state.petTypesState.data?.find(
        (item) => item.id === state.selectedTarget?.id,
      ) ?? null;
    return found ? { kind: "pet-type", item: found } : null;
  }, [
    state.selectedTarget,
    state.serviceCategoriesState.data,
    state.petTypesState.data,
  ]);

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

  const getCandidateIds = useCallback(
    (kind: MasterDataKind): ReadonlySet<string> => {
      const entry = state.pendingCreates[kind];
      if (!entry || entry.identity !== state.boundary.identity) {
        return new Set<string>();
      }
      return entry.candidateIds;
    },
    [state.pendingCreates, state.boundary.identity],
  );

  return {
    boundary: state.boundary,
    forbiddenRoleState: state.forbiddenRoleState,
    statusFilters: state.statusFilters,
    serviceCategoriesState: state.serviceCategoriesState,
    petTypesState: state.petTypesState,
    selectedTarget: state.selectedTarget,
    detailState: state.detailState,
    summaryRecord,
    activeCreateDialogKind: state.activeCreateDialogKind,
    createDrafts: state.createDrafts,
    recordDrafts: state.recordDrafts,
    pendingRecordUncertainMap: state.pendingRecordUncertain,
    pendingRecordList,
    pendingRecordKeys,
    recordObservations: state.recordObservations,
    pendingCreates: state.pendingCreates,
    pendingCreateList,
    getCandidateIds,
    feedback: state.feedback,
    cooldownSeconds,
    retryingSession,
    setStatusFilter: controller.setStatusFilter,
    reloadList: controller.reloadList,
    reloadAll: controller.reloadAll,
    recheckAfterForbiddenRole: controller.recheckAfterForbiddenRole,
    getRecordWriteLock: controller.getRecordWriteLock,
    openCreateDialog: controller.openCreateDialog,
    closeCreateDialog: controller.closeCreateDialog,
    updateCreateDraftField: controller.updateCreateDraftField,
    submitCreate: controller.submitCreate,
    reconcileCreateUnknown: controller.reconcileCreateUnknown,
    openRecord: controller.openRecord,
    closeRecord: controller.closeRecord,
    retryDetail: controller.retryDetail,
    beginEdit: controller.beginEdit,
    updateEditDraftField: controller.updateEditDraftField,
    cancelRecordDraft: controller.cancelRecordDraft,
    submitUpdate: controller.submitUpdate,
    beginStatusAction: controller.beginStatusAction,
    submitStatusAction: controller.submitStatusAction,
    reconcileRecordUnknown: controller.reconcileRecordUnknown,
    retrySession: handleRetrySession,
  };
}
