import { formatMessage, vi } from "../../lib/locale";
import { matchesSearch, normalizeSearch } from "../../lib/search";
import { isRequestCancelled } from "../../lib/api/errors";
import {
  clearPendingUncertain,
  createEmptyPendingUncertainMap,
  createEmptyRoleResourceState,
  createMutationSubmissionCoordinator,
  createRoleResourceLoader,
  evaluateRoleSessionBoundary,
  getPendingUncertain,
  recordPendingUncertain,
  syncPendingUncertainWithBoundary,
  type PendingUncertainEntry,
  type PendingUncertainMap,
  type RoleResourceState,
  type RoleSessionBoundaryDecision,
  type RoleSessionSnapshot,
} from "../../lib/auth/roleBoundary";
import {
  classifyAdminError,
  getAdminErrorMessage,
  reconcileAdminStatusMutation,
  type AdminApiErrorCode,
  type AdminApiErrorInfo,
  type AdminProvider,
  type AdminProviderApprovalStatus,
  type AdminProviderQuery,
  type AdminWorkspaceOperation,
} from "../admin-workspace/liveApi";
import {
  ADMIN_PROVIDER_STATUS_META,
  createAbortedAdminMutationError,
  createAdminForbiddenRoleGuard,
  formatAdminCount,
  INITIAL_ADMIN_BOUNDARY,
  type AdminForbiddenRoleState,
} from "../admin-workspace/adminLiveCommon";

export type AdminProviderStatusFilter = "all" | AdminProviderApprovalStatus;

export type AdminProviderAction =
  | "approve"
  | "reject"
  | "suspend"
  | "reactivate";

export type AdminProviderActionOption = Readonly<{
  action: AdminProviderAction;
  fromStatus: AdminProviderApprovalStatus;
  targetStatus: AdminProviderApprovalStatus;
  label: string;
  confirmText: string;
  tone: "primary" | "danger";
}>;

export const ADMIN_PROVIDER_STATUS_ORDER: readonly AdminProviderApprovalStatus[] =
  ["PENDING", "APPROVED", "REJECTED", "SUSPENDED"] as const;

export function parseAdminProviderStatusFilter(
  raw: string | null | undefined,
): AdminProviderStatusFilter {
  if (
    raw &&
    (ADMIN_PROVIDER_STATUS_ORDER as readonly string[]).includes(raw)
  ) {
    return raw as AdminProviderApprovalStatus;
  }
  return "all";
}

export const ADMIN_PROVIDER_ACTION_LABELS: Readonly<
  Record<AdminProviderAction, string>
> = {
  approve: vi.admin.providers.live.actions.approve,
  reject: vi.admin.providers.live.actions.reject,
  suspend: vi.admin.providers.live.actions.suspend,
  reactivate: vi.admin.providers.live.actions.reactivate,
};

export function getAdminProviderActions(
  status: AdminProviderApprovalStatus,
): readonly AdminProviderActionOption[] {
  const actions = vi.admin.providers.live.actions;
  if (status === "PENDING") {
    return [
      {
        action: "approve",
        fromStatus: "PENDING",
        targetStatus: "APPROVED",
        label: actions.approve,
        confirmText: actions.confirmApprove,
        tone: "primary",
      },
      {
        action: "reject",
        fromStatus: "PENDING",
        targetStatus: "REJECTED",
        label: actions.reject,
        confirmText: actions.confirmReject,
        tone: "danger",
      },
    ];
  }
  if (status === "APPROVED") {
    return [
      {
        action: "suspend",
        fromStatus: "APPROVED",
        targetStatus: "SUSPENDED",
        label: actions.suspend,
        confirmText: actions.confirmSuspend,
        tone: "danger",
      },
    ];
  }
  if (status === "SUSPENDED") {
    return [
      {
        action: "reactivate",
        fromStatus: "SUSPENDED",
        targetStatus: "APPROVED",
        label: actions.reactivate,
        confirmText: actions.confirmReactivate,
        tone: "primary",
      },
    ];
  }
  return [];
}

/** Exact string ratingAvg formatting with zero floating-point arithmetic. */
export function formatAdminProviderRating(
  ratingAvg: string,
  ratingCount: number,
): string {
  if (ratingCount === 0) {
    return vi.admin.providers.live.noRating;
  }
  return formatMessage(vi.admin.providers.live.ratingSummary, {
    avg: ratingAvg,
    count: formatAdminCount(ratingCount),
  });
}

export function filterAdminProviders(
  providers: readonly AdminProvider[],
  query: string,
): AdminProvider[] {
  const normalized = normalizeSearch(query);
  if (!normalized) return [...providers];
  return providers.filter((provider) =>
    matchesSearch(normalized, [
      provider.id,
      `#${provider.id}`,
      provider.businessName,
      provider.address,
      provider.phone ?? "",
      provider.owner.fullName,
      provider.owner.email,
      provider.owner.phone ?? "",
    ]),
  );
}

export function isProviderConflictCode(code: AdminApiErrorCode): boolean {
  return (
    code === "PROVIDER_NOT_PENDING" ||
    code === "PROVIDER_NOT_APPROVED" ||
    code === "PROVIDER_NOT_SUSPENDED" ||
    code === "CONFLICT"
  );
}

export type AdminProviderListState = RoleResourceState<
  readonly AdminProvider[],
  AdminApiErrorInfo
>;

export type AdminProviderDetailState = RoleResourceState<
  AdminProvider,
  AdminApiErrorInfo
>;

export type AdminProviderPendingMetadata = Readonly<{
  providerId: string;
  businessName: string;
  action: AdminProviderAction;
  fromStatus: AdminProviderApprovalStatus;
  targetStatus: AdminProviderApprovalStatus;
}>;

export type AdminProviderPendingEntry = PendingUncertainEntry<
  AdminProviderPendingMetadata,
  AdminApiErrorInfo
>;

export type AdminProviderDraftPhase =
  | "idle"
  | "confirming"
  | "submitting"
  | "unknown"
  | "reconciling";

export type AdminProviderDraftState = Readonly<{
  identity: string | null;
  providerId: string | null;
  action: AdminProviderAction | null;
  phase: AdminProviderDraftPhase;
  error: AdminApiErrorInfo | null;
  reconcileError: AdminApiErrorInfo | null;
}>;

export type AdminProviderFeedback = Readonly<{
  tone: "success" | "warning" | "error";
  message: string;
}>;

export const EMPTY_ADMIN_PROVIDER_DRAFT: AdminProviderDraftState = {
  identity: null,
  providerId: null,
  action: null,
  phase: "idle",
  error: null,
  reconcileError: null,
};

export type AdminProvidersControllerApi = Readonly<{
  listAdminProviders: (
    query?: AdminProviderQuery,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminProvider[]>;
  getAdminProvider: (
    providerId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminProvider>;
  approveAdminProvider: (
    providerId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminProvider>;
  rejectAdminProvider: (
    providerId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminProvider>;
  suspendAdminProvider: (
    providerId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminProvider>;
  reactivateAdminProvider: (
    providerId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminProvider>;
}>;

export type AdminProvidersControllerSnapshot = Readonly<{
  boundary: RoleSessionBoundaryDecision;
  forbiddenRoleState: AdminForbiddenRoleState;
  statusFilter: AdminProviderStatusFilter;
  listState: AdminProviderListState;
  detailState: AdminProviderDetailState;
  selectedProviderId: string | null;
  draftState: AdminProviderDraftState;
  pendingUncertain: PendingUncertainMap<
    AdminProviderPendingMetadata,
    AdminApiErrorInfo
  >;
  feedback: AdminProviderFeedback | null;
  cooldownUntilMs: number;
  cooldownSetAtMs: number;
}>;

export type AdminProvidersControllerDeps = Readonly<{
  api: AdminProvidersControllerApi;
  runBootstrap: () => Promise<unknown>;
  initialStatusFilter?: AdminProviderStatusFilter;
  onInvalidateCache?: (providerId?: string) => void;
  getLiveSessionSnapshot?: () => RoleSessionSnapshot;
  now?: () => number;
}>;

export type AdminProvidersController = Readonly<{
  getSnapshot: () => AdminProvidersControllerSnapshot;
  subscribe: (listener: () => void) => () => void;
  syncBoundary: (sessionSnapshot: RoleSessionSnapshot) => void;
  interruptForHide: () => void;
  setStatusFilter: (next: AdminProviderStatusFilter) => void;
  reloadList: () => Promise<void>;
  recheckAfterForbiddenRole: () => Promise<void>;
  openProvider: (providerId: string) => void;
  closeProvider: () => void;
  retryDetail: () => Promise<void>;
  beginAction: (action: AdminProviderAction) => void;
  cancelAction: () => void;
  submitAction: (action: AdminProviderAction) => Promise<void>;
  reconcileUnknown: () => Promise<void>;
}>;

function actionToOperation(
  action: AdminProviderAction,
): AdminWorkspaceOperation {
  switch (action) {
    case "approve":
      return "approve-provider";
    case "reject":
      return "reject-provider";
    case "suspend":
      return "suspend-provider";
    case "reactivate":
      return "reactivate-provider";
  }
}

function actionSourceStatus(
  action: AdminProviderAction,
): AdminProviderApprovalStatus {
  switch (action) {
    case "approve":
    case "reject":
      return "PENDING";
    case "suspend":
      return "APPROVED";
    case "reactivate":
      return "SUSPENDED";
  }
}

function actionTargetStatus(
  action: AdminProviderAction,
): AdminProviderApprovalStatus {
  switch (action) {
    case "approve":
    case "reactivate":
      return "APPROVED";
    case "reject":
      return "REJECTED";
    case "suspend":
      return "SUSPENDED";
  }
}

function draftFromPendingEntry(
  entry: AdminProviderPendingEntry,
): AdminProviderDraftState {
  return {
    identity: entry.identity,
    providerId: entry.metadata.providerId,
    action: entry.metadata.action,
    phase: "unknown",
    error: entry.error,
    reconcileError: null,
  };
}

/**
 * R1/R2 stateful coordinator for /admin/providers:
 * - List & detail loaders use real AbortController, abort stale filter changes,
 *   and auto-recover from same-identity 503 hides.
 * - PendingUncertainMap survives dialog close and failed network reconciles;
 *   only clears on authoritative GET reconciliation, 404 PROVIDER_NOT_FOUND,
 *   or boundary.resetPrivateState.
 */
export function createAdminProvidersController(
  deps: AdminProvidersControllerDeps,
): AdminProvidersController {
  const now = deps.now ?? (() => Date.now());
  const listeners = new Set<() => void>();

  let previousIdentity: string | null = null;
  let boundary: RoleSessionBoundaryDecision = INITIAL_ADMIN_BOUNDARY;
  let forbiddenRoleState: AdminForbiddenRoleState = "none";
  let statusFilter: AdminProviderStatusFilter =
    deps.initialStatusFilter ?? "all";
  let listState: AdminProviderListState = createEmptyRoleResourceState();
  let detailState: AdminProviderDetailState = createEmptyRoleResourceState();
  let selectedProviderId: string | null = null;
  let draftState: AdminProviderDraftState = EMPTY_ADMIN_PROVIDER_DRAFT;
  let pendingUncertain: PendingUncertainMap<
    AdminProviderPendingMetadata,
    AdminApiErrorInfo
  > = createEmptyPendingUncertainMap();
  let feedback: AdminProviderFeedback | null = null;
  let cooldownUntilMs = 0;
  let cooldownSetAtMs = 0;
  let reconcileAttempt: { identity: string; key: string } | null = null;
  let suppressEmitDepth = 0;
  let dirtyDuringSuppress = false;

  let cachedSnapshot: AdminProvidersControllerSnapshot = buildSnapshot();

  function buildSnapshot(): AdminProvidersControllerSnapshot {
    return {
      boundary,
      forbiddenRoleState,
      statusFilter,
      listState,
      detailState,
      selectedProviderId,
      draftState,
      pendingUncertain,
      feedback,
      cooldownUntilMs,
      cooldownSetAtMs,
    };
  }

  function emit() {
    if (suppressEmitDepth > 0) {
      dirtyDuringSuppress = true;
      return;
    }
    cachedSnapshot = buildSnapshot();
    listeners.forEach((listener) => listener());
  }

  function batch(fn: () => void) {
    suppressEmitDepth++;
    try {
      fn();
    } finally {
      suppressEmitDepth--;
      if (suppressEmitDepth === 0 && dirtyDuringSuppress) {
        dirtyDuringSuppress = false;
        emit();
      }
    }
  }

  function isCoolingDown(): boolean {
    return cooldownUntilMs > now();
  }

  function applyCooldown(info: AdminApiErrorInfo) {
    if (info.retryAfterSeconds && info.retryAfterSeconds > 0) {
      const current = now();
      const nextUntil = current + info.retryAfterSeconds * 1000;
      if (nextUntil > cooldownUntilMs) {
        cooldownSetAtMs = current;
        cooldownUntilMs = nextUntil;
      }
    }
  }

  const forbiddenRoleGuard = createAdminForbiddenRoleGuard((next) => {
    forbiddenRoleState = next;
    emit();
  });

  const mutationCoordinator = createMutationSubmissionCoordinator<
    AdminProviderPendingMetadata,
    AdminApiErrorInfo
  >();

  function isEffectiveCanFetch(
    decision: RoleSessionBoundaryDecision = boundary,
  ): boolean {
    return decision.canFetch && forbiddenRoleGuard.getState() === "none";
  }

  function purgeAllPrivateState() {
    selectedProviderId = null;
    draftState = EMPTY_ADMIN_PROVIDER_DRAFT;
    pendingUncertain = mutationCoordinator.abortAndPurge();
    feedback = null;
    reconcileAttempt = null;
    cooldownUntilMs = 0;
    cooldownSetAtMs = 0;
    deps.onInvalidateCache?.();
    listLoader.resetPrivate();
    detailLoader.resetPrivate();
  }

  function handleForbiddenRole() {
    const identity = boundary.identity;
    batch(() => {
      purgeAllPrivateState();
    });
    if (identity) {
      void forbiddenRoleGuard.trigger(identity, deps.runBootstrap);
    }
  }

  function handleQueryError(info: AdminApiErrorInfo) {
    applyCooldown(info);
    if (info.code === "FORBIDDEN_ROLE") {
      handleForbiddenRole();
    }
  }

  const listLoader = createRoleResourceLoader<
    readonly AdminProvider[],
    AdminApiErrorInfo
  >({
    fetchResource: (targetKey, { signal }) => {
      const query: AdminProviderQuery =
        targetKey === "all"
          ? {}
          : { status: targetKey as AdminProviderApprovalStatus };
      return deps.api.listAdminProviders(query, { signal });
    },
    classifyError: (err) => classifyAdminError(err, "list-providers"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    onStateChange: (next) => {
      listState = next;
      emit();
    },
    onErrorInfo: handleQueryError,
  });

  const detailLoader = createRoleResourceLoader<
    AdminProvider,
    AdminApiErrorInfo
  >({
    fetchResource: (providerId, { signal }) =>
      deps.api.getAdminProvider(providerId, { signal }),
    classifyError: (err) => classifyAdminError(err, "get-provider"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    isNotFound: (info) => info.code === "PROVIDER_NOT_FOUND",
    onStateChange: (next) => {
      detailState = next;
      emit();
    },
    onErrorInfo: handleQueryError,
  });

  function syncLoaders(decision: RoleSessionBoundaryDecision) {
    const effective = {
      identity: decision.identity,
      canFetch: isEffectiveCanFetch(decision),
      resetPrivateState: decision.resetPrivateState,
    };
    listLoader.syncBoundary({
      decision: effective,
      targetKey: statusFilter,
      autoLoadWhenIdle: true,
    });
    detailLoader.syncBoundary({
      decision: effective,
      targetKey: selectedProviderId,
      autoLoadWhenIdle: false,
    });
  }

  function resolveLiveIdentity(): string | null {
    if (deps.getLiveSessionSnapshot) {
      const liveDecision = evaluateRoleSessionBoundary(
        "ADMIN",
        previousIdentity,
        deps.getLiveSessionSnapshot(),
      );
      return liveDecision.identity;
    }
    return boundary.identity;
  }

  function syncBoundary(sessionSnapshot: RoleSessionSnapshot) {
    const decision = evaluateRoleSessionBoundary(
      "ADMIN",
      previousIdentity,
      sessionSnapshot,
    );
    batch(() => {
      previousIdentity = decision.identity;
      boundary = decision;
      forbiddenRoleGuard.syncBoundary(decision);

      if (decision.resetPrivateState) {
        statusFilter = "all";
        purgeAllPrivateState();
        syncLoaders(decision);
        emit();
        return;
      }

      pendingUncertain = syncPendingUncertainWithBoundary(
        pendingUncertain,
        decision,
      );

      if (decision.closeDialog && mutationCoordinator.isBusy()) {
        const recovered = mutationCoordinator.abortForHide(
          decision.identity,
          createAbortedAdminMutationError(),
          pendingUncertain,
          now(),
        );
        pendingUncertain = recovered.map;
        if (
          recovered.promoted &&
          recovered.entry &&
          selectedProviderId === recovered.entry.key
        ) {
          draftState = draftFromPendingEntry(recovered.entry);
        } else if (draftState.phase === "submitting") {
          draftState = EMPTY_ADMIN_PROVIDER_DRAFT;
        }
      }

      syncLoaders(decision);
      emit();
    });
  }

  function interruptForHide() {
    batch(() => {
      listLoader.interruptForHide();
      detailLoader.interruptForHide();
      if (mutationCoordinator.isBusy()) {
        const recovered = mutationCoordinator.abortForHide(
          resolveLiveIdentity(),
          createAbortedAdminMutationError(),
          pendingUncertain,
          now(),
        );
        pendingUncertain = recovered.map;
        if (
          recovered.promoted &&
          recovered.entry &&
          selectedProviderId === recovered.entry.key
        ) {
          draftState = draftFromPendingEntry(recovered.entry);
        } else {
          draftState = EMPTY_ADMIN_PROVIDER_DRAFT;
        }
      }
      emit();
    });
  }

  function setStatusFilter(next: AdminProviderStatusFilter) {
    if (statusFilter === next) return;
    batch(() => {
      statusFilter = next;
      feedback = null;
      syncLoaders(boundary);
      emit();
    });
  }

  async function reloadList() {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    await listLoader.load(statusFilter, boundary.identity);
  }

  async function recheckAfterForbiddenRole() {
    if (!boundary.canFetch || !boundary.identity || isCoolingDown()) return;
    batch(() => {
      forbiddenRoleGuard.resetForManualRetry();
      syncLoaders(boundary);
    });
  }

  function openProvider(providerId: string) {
    if (!isEffectiveCanFetch() || !boundary.identity) return;
    const activeIdentity = boundary.identity;
    const existingUncertain = getPendingUncertain(
      pendingUncertain,
      activeIdentity,
      providerId,
    );
    batch(() => {
      selectedProviderId = providerId;
      feedback = null;
      draftState = existingUncertain
        ? draftFromPendingEntry(existingUncertain)
        : EMPTY_ADMIN_PROVIDER_DRAFT;
      void detailLoader.selectAndLoad(activeIdentity, providerId);
      emit();
    });
  }

  function closeProvider() {
    if (
      draftState.phase === "submitting" ||
      draftState.phase === "reconciling"
    ) {
      return;
    }
    batch(() => {
      selectedProviderId = null;
      draftState = EMPTY_ADMIN_PROVIDER_DRAFT;
      detailLoader.clearTarget();
      emit();
    });
  }

  async function retryDetail() {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedProviderId ||
      isCoolingDown()
    ) {
      return;
    }
    await detailLoader.selectAndLoad(boundary.identity, selectedProviderId);
  }

  function beginAction(action: AdminProviderAction) {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedProviderId ||
      mutationCoordinator.isBusy()
    ) {
      return;
    }
    const existingUncertain = getPendingUncertain(
      pendingUncertain,
      boundary.identity,
      selectedProviderId,
    );
    if (existingUncertain) return;
    draftState = {
      identity: boundary.identity,
      providerId: selectedProviderId,
      action,
      phase: "confirming",
      error: null,
      reconcileError: null,
    };
    emit();
  }

  function cancelAction() {
    if (
      draftState.phase === "submitting" ||
      draftState.phase === "reconciling" ||
      draftState.phase === "unknown"
    ) {
      return;
    }
    draftState = EMPTY_ADMIN_PROVIDER_DRAFT;
    emit();
  }

  function executeProviderMutation(
    action: AdminProviderAction,
    providerId: string,
    signal: AbortSignal,
  ): Promise<AdminProvider> {
    switch (action) {
      case "approve":
        return deps.api.approveAdminProvider(providerId, { signal });
      case "reject":
        return deps.api.rejectAdminProvider(providerId, { signal });
      case "suspend":
        return deps.api.suspendAdminProvider(providerId, { signal });
      case "reactivate":
        return deps.api.reactivateAdminProvider(providerId, { signal });
    }
  }

  async function submitAction(action: AdminProviderAction) {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedProviderId ||
      isCoolingDown()
    ) {
      return;
    }
    const activeIdentity = boundary.identity;
    const providerId = selectedProviderId;
    if (getPendingUncertain(pendingUncertain, activeIdentity, providerId)) {
      return;
    }

    const currentRecord =
      detailState.data?.id === providerId
        ? detailState.data
        : listState.data?.find((item) => item.id === providerId) ?? null;

    const metadata: AdminProviderPendingMetadata = {
      providerId,
      businessName: currentRecord?.businessName ?? `#${providerId}`,
      action,
      fromStatus: currentRecord?.approvalStatus ?? actionSourceStatus(action),
      targetStatus: actionTargetStatus(action),
    };

    const started = mutationCoordinator.begin(
      activeIdentity,
      providerId,
      metadata,
    );
    if (!started.ok) return;

    draftState = {
      identity: activeIdentity,
      providerId,
      action,
      phase: "submitting",
      error: null,
      reconcileError: null,
    };
    feedback = null;
    emit();

    try {
      const updated = await executeProviderMutation(
        action,
        providerId,
        started.signal,
      );
      mutationCoordinator.finish(started.attemptId);
      if (started.signal.aborted || boundary.identity !== activeIdentity) return;

      batch(() => {
        pendingUncertain = clearPendingUncertain(
          pendingUncertain,
          activeIdentity,
          providerId,
        );
        deps.onInvalidateCache?.(providerId);
        detailState = {
          identity: activeIdentity,
          targetKey: providerId,
          status: "ready",
          data: updated,
          error: null,
        };
        draftState = EMPTY_ADMIN_PROVIDER_DRAFT;
        feedback = {
          tone: "success",
          message: formatMessage(vi.admin.providers.live.feedback.updated, {
            id: updated.id,
            status: ADMIN_PROVIDER_STATUS_META[updated.approvalStatus].label,
          }),
        };
        emit();
      });

      if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
        await listLoader.load(statusFilter, activeIdentity);
      }
    } catch (err) {
      mutationCoordinator.finish(started.attemptId);
      if (isRequestCancelled(err) || started.signal.aborted) {
        return;
      }
      if (boundary.identity !== activeIdentity) return;

      const info = classifyAdminError(err, actionToOperation(action));
      applyCooldown(info);

      if (info.code === "SESSION_ENDED") {
        batch(() => {
          purgeAllPrivateState();
          emit();
        });
        return;
      }

      if (info.code === "FORBIDDEN_ROLE") {
        handleForbiddenRole();
        return;
      }

      if (info.outcome === "unknown") {
        const entry: AdminProviderPendingEntry = {
          key: providerId,
          identity: activeIdentity,
          metadata,
          error: info,
          recordedAtMs: now(),
        };
        batch(() => {
          pendingUncertain = recordPendingUncertain(pendingUncertain, entry);
          deps.onInvalidateCache?.(providerId);
          draftState = draftFromPendingEntry(entry);
          emit();
        });
        return;
      }

      if (isProviderConflictCode(info.code)) {
        batch(() => {
          deps.onInvalidateCache?.(providerId);
          draftState = EMPTY_ADMIN_PROVIDER_DRAFT;
          feedback = {
            tone: "warning",
            message: formatMessage(
              vi.admin.providers.live.feedback.conflictSynced,
              { message: getAdminErrorMessage(info) },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await Promise.all([
            detailLoader.selectAndLoad(activeIdentity, providerId),
            listLoader.load(statusFilter, activeIdentity),
          ]);
        }
        return;
      }

      if (info.code === "PROVIDER_NOT_FOUND") {
        batch(() => {
          pendingUncertain = clearPendingUncertain(
            pendingUncertain,
            activeIdentity,
            providerId,
          );
          deps.onInvalidateCache?.(providerId);
          detailState = {
            identity: activeIdentity,
            targetKey: providerId,
            status: "not-found",
            data: null,
            error: info,
          };
          draftState = EMPTY_ADMIN_PROVIDER_DRAFT;
          feedback = {
            tone: "error",
            message: formatMessage(
              vi.admin.providers.live.feedback.notFoundSynced,
              { message: getAdminErrorMessage(info) },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await listLoader.load(statusFilter, activeIdentity);
        }
        return;
      }

      draftState = {
        identity: activeIdentity,
        providerId,
        action,
        phase: "confirming",
        error: info,
        reconcileError: null,
      };
      emit();
    }
  }

  async function reconcileUnknown() {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedProviderId ||
      isCoolingDown()
    ) {
      return;
    }
    const activeIdentity = boundary.identity;
    const providerId = selectedProviderId;
    if (reconcileAttempt?.key === providerId) return;

    const entry = getPendingUncertain(
      pendingUncertain,
      activeIdentity,
      providerId,
    );
    if (!entry) return;

    const attempt = { identity: activeIdentity, key: providerId };
    reconcileAttempt = attempt;
    const ownsAttempt = () =>
      reconcileAttempt === attempt &&
      boundary.identity === activeIdentity &&
      getPendingUncertain(pendingUncertain, activeIdentity, providerId) === entry;
    const ownsDetail = () =>
      ownsAttempt() && selectedProviderId === providerId;
    draftState = {
      ...draftFromPendingEntry(entry),
      phase: "reconciling",
      reconcileError: null,
    };
    emit();

    try {
      const serverProvider = await deps.api.getAdminProvider(providerId);
      if (!ownsDetail()) return;

      const outcome = reconcileAdminStatusMutation(
        serverProvider.approvalStatus,
        entry.metadata.fromStatus,
        entry.metadata.targetStatus,
      );
      const actionLabel = ADMIN_PROVIDER_ACTION_LABELS[entry.metadata.action];
      const statusLabel =
        ADMIN_PROVIDER_STATUS_META[serverProvider.approvalStatus].label;

      const fb: AdminProviderFeedback =
        outcome === "target-observed"
          ? {
              tone: "warning",
              message: formatMessage(
                vi.admin.providers.live.feedback.reconcileTargetObserved,
                {
                  action: actionLabel,
                  id: providerId,
                  status: statusLabel,
                },
              ),
            }
          : outcome === "source-observed"
            ? {
                tone: "warning",
                message: formatMessage(
                  vi.admin.providers.live.feedback.reconcileSourceObserved,
                  {
                    action: actionLabel,
                    id: providerId,
                    status: statusLabel,
                  },
                ),
              }
            : {
                tone: "warning",
                message: formatMessage(
                  vi.admin.providers.live.feedback.reconcileOtherObserved,
                  { id: providerId, status: statusLabel },
                ),
              };

      batch(() => {
        // shortcut: uncertainty lasts in this controller until Backend can confirm the operation.
        deps.onInvalidateCache?.(providerId);
        detailState = {
          identity: activeIdentity,
          targetKey: providerId,
          status: "ready",
          data: serverProvider,
          error: null,
        };
        draftState = draftFromPendingEntry(entry);
        feedback = fb;
        emit();
      });

      if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
        await listLoader.load(statusFilter, activeIdentity);
      }
    } catch (err) {
      if (!ownsDetail()) return;
      if (isRequestCancelled(err)) {
        draftState = draftFromPendingEntry(entry);
        emit();
        return;
      }

      const info = classifyAdminError(err, "get-provider");
      applyCooldown(info);

      if (info.code === "SESSION_ENDED") {
        batch(() => {
          purgeAllPrivateState();
          emit();
        });
        return;
      }

      if (info.code === "FORBIDDEN_ROLE") {
        handleForbiddenRole();
        return;
      }

      if (info.code === "PROVIDER_NOT_FOUND") {
        batch(() => {
          deps.onInvalidateCache?.(providerId);
          detailState = {
            identity: activeIdentity,
            targetKey: providerId,
            status: "not-found",
            data: null,
            error: info,
          };
          draftState = draftFromPendingEntry(entry);
          feedback = {
            tone: "error",
            message: formatMessage(
              vi.admin.providers.live.feedback.reconcileNotFound,
              { id: providerId },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await listLoader.load(statusFilter, activeIdentity);
        }
        return;
      }

      // Network / 5xx / transient error: KEEP pendingUncertain entry intact.
      draftState = {
        ...draftFromPendingEntry(entry),
        phase: "unknown",
        reconcileError: info,
      };
      emit();
    } finally {
      if (ownsAttempt()) {
        reconcileAttempt = null;
      }
    }
  }

  return {
    getSnapshot: () => cachedSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    syncBoundary,
    interruptForHide,
    setStatusFilter,
    reloadList,
    recheckAfterForbiddenRole,
    openProvider,
    closeProvider,
    retryDetail,
    beginAction,
    cancelAction,
    submitAction,
    reconcileUnknown,
  };
}
