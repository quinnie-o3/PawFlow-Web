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
  type AdminUser,
  type AdminUserQuery,
  type AdminUserRole,
  type AdminUserStatus,
  type AdminWorkspaceOperation,
} from "../admin-workspace/liveApi";
import {
  ADMIN_USER_STATUS_META,
  createAbortedAdminMutationError,
  createAdminForbiddenRoleGuard,
  INITIAL_ADMIN_BOUNDARY,
  type AdminForbiddenRoleState,
} from "../admin-workspace/adminLiveCommon";

export type AdminUserRoleFilter = "all" | AdminUserRole;
export type AdminUserStatusFilter = "all" | AdminUserStatus;
export type AdminUserAction = "suspend" | "reactivate";

export const ADMIN_USER_ROLE_ORDER: readonly AdminUserRole[] = [
  "CUSTOMER",
  "PROVIDER_OWNER",
  "PROVIDER_STAFF",
  "ADMIN",
] as const;

export const ADMIN_USER_STATUS_ORDER: readonly AdminUserStatus[] = [
  "ACTIVE",
  "INACTIVE",
  "SUSPENDED",
] as const;

export const ADMIN_USER_ACTION_LABELS: Readonly<
  Record<AdminUserAction, string>
> = {
  suspend: vi.admin.users.live.actions.suspend,
  reactivate: vi.admin.users.live.actions.reactivate,
};

export type AdminUserActionGuard =
  | Readonly<{
      allowed: true;
      action: AdminUserAction;
      fromStatus: AdminUserStatus;
      targetStatus: AdminUserStatus;
      label: string;
      confirmText: string;
      tone: "primary" | "danger";
    }>
  | Readonly<{
      allowed: false;
      action: null;
      lockReason: "self" | "admin-target" | "inactive";
      lockMessage: string;
    }>;

/**
 * Enforces all 3 Admin User status-change protection rules on the UI layer
 * (backend RBAC & 409 conflicts remain authoritative):
 * 1. INACTIVE accounts cannot be suspended or reactivated via these endpoints.
 * 2. Admins cannot suspend their own account (ADMIN_SELF_SUSPEND_FORBIDDEN).
 * 3. Other ADMIN accounts cannot be suspended (ADMIN_TARGET_SUSPEND_FORBIDDEN, C-07).
 */
export function evaluateAdminUserActionGuard(
  user: Pick<AdminUser, "id" | "role" | "status">,
  currentAdminUserId: string | null,
): AdminUserActionGuard {
  const actions = vi.admin.users.live.actions;

  if (user.status === "INACTIVE") {
    return {
      allowed: false,
      action: null,
      lockReason: "inactive",
      lockMessage: actions.lockedInactive,
    };
  }

  if (user.status === "SUSPENDED") {
    return {
      allowed: true,
      action: "reactivate",
      fromStatus: "SUSPENDED",
      targetStatus: "ACTIVE",
      label: actions.reactivate,
      confirmText: actions.confirmReactivate,
      tone: "primary",
    };
  }

  if (currentAdminUserId !== null && user.id === currentAdminUserId) {
    return {
      allowed: false,
      action: null,
      lockReason: "self",
      lockMessage: actions.lockedSelf,
    };
  }

  if (user.role === "ADMIN") {
    return {
      allowed: false,
      action: null,
      lockReason: "admin-target",
      lockMessage: actions.lockedAdminTarget,
    };
  }

  return {
    allowed: true,
    action: "suspend",
    fromStatus: "ACTIVE",
    targetStatus: "SUSPENDED",
    label: actions.suspend,
    confirmText: actions.confirmSuspend,
    tone: "danger",
  };
}

export function filterAdminUsers(
  users: readonly AdminUser[],
  query: string,
): AdminUser[] {
  const normalized = normalizeSearch(query);
  if (!normalized) return [...users];
  return users.filter((user) =>
    matchesSearch(normalized, [
      user.id,
      `#${user.id}`,
      user.fullName,
      user.email,
      user.phone ?? "",
    ]),
  );
}

export function isUserConflictCode(code: AdminApiErrorCode): boolean {
  return (
    code === "ADMIN_SELF_SUSPEND_FORBIDDEN" ||
    code === "ADMIN_TARGET_SUSPEND_FORBIDDEN" ||
    code === "USER_NOT_ACTIVE" ||
    code === "USER_NOT_SUSPENDED" ||
    code === "CONFLICT"
  );
}

export type AdminUserListState = RoleResourceState<
  readonly AdminUser[],
  AdminApiErrorInfo
>;

export type AdminUserDetailState = RoleResourceState<
  AdminUser,
  AdminApiErrorInfo
>;

export type AdminUserPendingMetadata = Readonly<{
  userId: string;
  fullName: string;
  action: AdminUserAction;
  fromStatus: AdminUserStatus;
  targetStatus: AdminUserStatus;
}>;

export type AdminUserPendingEntry = PendingUncertainEntry<
  AdminUserPendingMetadata,
  AdminApiErrorInfo
>;

export type AdminUserDraftPhase =
  | "idle"
  | "confirming"
  | "submitting"
  | "unknown"
  | "reconciling";

export type AdminUserDraftState = Readonly<{
  identity: string | null;
  userId: string | null;
  action: AdminUserAction | null;
  phase: AdminUserDraftPhase;
  error: AdminApiErrorInfo | null;
  reconcileError: AdminApiErrorInfo | null;
}>;

export type AdminUserFeedback = Readonly<{
  tone: "success" | "warning" | "error";
  message: string;
}>;

export const EMPTY_ADMIN_USER_DRAFT: AdminUserDraftState = {
  identity: null,
  userId: null,
  action: null,
  phase: "idle",
  error: null,
  reconcileError: null,
};

export type AdminUsersControllerApi = Readonly<{
  listAdminUsers: (
    query?: AdminUserQuery,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminUser[]>;
  getAdminUser: (
    userId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminUser>;
  suspendAdminUser: (
    userId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminUser>;
  reactivateAdminUser: (
    userId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminUser>;
}>;

export type AdminUsersControllerSnapshot = Readonly<{
  boundary: RoleSessionBoundaryDecision;
  currentAdminUserId: string | null;
  forbiddenRoleState: AdminForbiddenRoleState;
  roleFilter: AdminUserRoleFilter;
  statusFilter: AdminUserStatusFilter;
  listState: AdminUserListState;
  detailState: AdminUserDetailState;
  selectedUserId: string | null;
  draftState: AdminUserDraftState;
  pendingUncertain: PendingUncertainMap<
    AdminUserPendingMetadata,
    AdminApiErrorInfo
  >;
  feedback: AdminUserFeedback | null;
  cooldownUntilMs: number;
  cooldownSetAtMs: number;
}>;

export type AdminUsersControllerDeps = Readonly<{
  api: AdminUsersControllerApi;
  runBootstrap: () => Promise<unknown>;
  onInvalidateCache?: (userId?: string) => void;
  getLiveSessionSnapshot?: () => RoleSessionSnapshot;
  now?: () => number;
}>;

export type AdminUsersController = Readonly<{
  getSnapshot: () => AdminUsersControllerSnapshot;
  subscribe: (listener: () => void) => () => void;
  syncBoundary: (sessionSnapshot: RoleSessionSnapshot) => void;
  interruptForHide: () => void;
  setRoleFilter: (next: AdminUserRoleFilter) => void;
  setStatusFilter: (next: AdminUserStatusFilter) => void;
  resetServerFilters: () => void;
  reloadList: () => Promise<void>;
  recheckAfterForbiddenRole: () => Promise<void>;
  openUser: (userId: string) => void;
  closeUser: () => void;
  retryDetail: () => Promise<void>;
  beginAction: (action: AdminUserAction) => void;
  cancelAction: () => void;
  submitAction: (action: AdminUserAction) => Promise<void>;
  reconcileUnknown: () => Promise<void>;
}>;

function encodeUserListKey(
  roleFilter: AdminUserRoleFilter,
  statusFilter: AdminUserStatusFilter,
): string {
  return `${roleFilter}|${statusFilter}`;
}

function decodeUserListQuery(targetKey: string): AdminUserQuery {
  const [rolePart, statusPart] = targetKey.split("|");
  const query: { role?: AdminUserRole; status?: AdminUserStatus } = {};
  if (rolePart && rolePart !== "all") {
    query.role = rolePart as AdminUserRole;
  }
  if (statusPart && statusPart !== "all") {
    query.status = statusPart as AdminUserStatus;
  }
  return query;
}

function actionToOperation(action: AdminUserAction): AdminWorkspaceOperation {
  return action === "suspend" ? "suspend-user" : "reactivate-user";
}

function draftFromPendingEntry(
  entry: AdminUserPendingEntry,
): AdminUserDraftState {
  return {
    identity: entry.identity,
    userId: entry.metadata.userId,
    action: entry.metadata.action,
    phase: "unknown",
    error: entry.error,
    reconcileError: null,
  };
}

/**
 * R1/R2 stateful coordinator for /admin/users:
 * - List & detail loaders use real AbortController, abort stale role/status
 *   filter changes, and auto-recover from same-identity 503 hides.
 * - Enforces self-suspend, target-ADMIN, and INACTIVE locks on both UI & 409.
 * - Preserves PendingUncertainMap across dialog closes and failed reconciles.
 */
export function createAdminUsersController(
  deps: AdminUsersControllerDeps,
): AdminUsersController {
  const now = deps.now ?? (() => Date.now());
  const listeners = new Set<() => void>();

  let previousIdentity: string | null = null;
  let boundary: RoleSessionBoundaryDecision = INITIAL_ADMIN_BOUNDARY;
  let currentAdminUserId: string | null = null;
  let forbiddenRoleState: AdminForbiddenRoleState = "none";
  let roleFilter: AdminUserRoleFilter = "all";
  let statusFilter: AdminUserStatusFilter = "all";
  let listState: AdminUserListState = createEmptyRoleResourceState();
  let detailState: AdminUserDetailState = createEmptyRoleResourceState();
  let selectedUserId: string | null = null;
  let draftState: AdminUserDraftState = EMPTY_ADMIN_USER_DRAFT;
  let pendingUncertain: PendingUncertainMap<
    AdminUserPendingMetadata,
    AdminApiErrorInfo
  > = createEmptyPendingUncertainMap();
  let feedback: AdminUserFeedback | null = null;
  let cooldownUntilMs = 0;
  let cooldownSetAtMs = 0;
  let reconcileAttempt: { identity: string; key: string } | null = null;
  let suppressEmitDepth = 0;
  let dirtyDuringSuppress = false;

  let cachedSnapshot: AdminUsersControllerSnapshot = buildSnapshot();

  function buildSnapshot(): AdminUsersControllerSnapshot {
    return {
      boundary,
      currentAdminUserId,
      forbiddenRoleState,
      roleFilter,
      statusFilter,
      listState,
      detailState,
      selectedUserId,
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
    AdminUserPendingMetadata,
    AdminApiErrorInfo
  >();

  function isEffectiveCanFetch(
    decision: RoleSessionBoundaryDecision = boundary,
  ): boolean {
    return decision.canFetch && forbiddenRoleGuard.getState() === "none";
  }

  function purgeAllPrivateState() {
    selectedUserId = null;
    draftState = EMPTY_ADMIN_USER_DRAFT;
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
    readonly AdminUser[],
    AdminApiErrorInfo
  >({
    fetchResource: (targetKey, { signal }) =>
      deps.api.listAdminUsers(decodeUserListQuery(targetKey), { signal }),
    classifyError: (err) => classifyAdminError(err, "list-users"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    onStateChange: (next) => {
      listState = next;
      emit();
    },
    onErrorInfo: handleQueryError,
  });

  const detailLoader = createRoleResourceLoader<AdminUser, AdminApiErrorInfo>({
    fetchResource: (userId, { signal }) =>
      deps.api.getAdminUser(userId, { signal }),
    classifyError: (err) => classifyAdminError(err, "get-user"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    isNotFound: (info) => info.code === "USER_NOT_FOUND",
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
      targetKey: encodeUserListKey(roleFilter, statusFilter),
      autoLoadWhenIdle: true,
    });
    detailLoader.syncBoundary({
      decision: effective,
      targetKey: selectedUserId,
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
      currentAdminUserId =
        decision.identity !== null
          ? (sessionSnapshot.session?.user?.id ?? null)
          : null;
      forbiddenRoleGuard.syncBoundary(decision);

      if (decision.resetPrivateState) {
        roleFilter = "all";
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
          selectedUserId === recovered.entry.key
        ) {
          draftState = draftFromPendingEntry(recovered.entry);
        } else if (draftState.phase === "submitting") {
          draftState = EMPTY_ADMIN_USER_DRAFT;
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
          selectedUserId === recovered.entry.key
        ) {
          draftState = draftFromPendingEntry(recovered.entry);
        } else {
          draftState = EMPTY_ADMIN_USER_DRAFT;
        }
      }
      emit();
    });
  }

  function setRoleFilter(next: AdminUserRoleFilter) {
    if (roleFilter === next) return;
    batch(() => {
      roleFilter = next;
      feedback = null;
      syncLoaders(boundary);
      emit();
    });
  }

  function setStatusFilter(next: AdminUserStatusFilter) {
    if (statusFilter === next) return;
    batch(() => {
      statusFilter = next;
      feedback = null;
      syncLoaders(boundary);
      emit();
    });
  }

  function resetServerFilters() {
    if (roleFilter === "all" && statusFilter === "all") return;
    batch(() => {
      roleFilter = "all";
      statusFilter = "all";
      feedback = null;
      syncLoaders(boundary);
      emit();
    });
  }

  async function reloadList() {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    await listLoader.load(
      encodeUserListKey(roleFilter, statusFilter),
      boundary.identity,
    );
  }

  async function recheckAfterForbiddenRole() {
    if (!boundary.canFetch || !boundary.identity || isCoolingDown()) return;
    batch(() => {
      forbiddenRoleGuard.resetForManualRetry();
      syncLoaders(boundary);
    });
  }

  function openUser(userId: string) {
    if (!isEffectiveCanFetch() || !boundary.identity) return;
    const activeIdentity = boundary.identity;
    const existingUncertain = getPendingUncertain(
      pendingUncertain,
      activeIdentity,
      userId,
    );
    batch(() => {
      selectedUserId = userId;
      feedback = null;
      draftState = existingUncertain
        ? draftFromPendingEntry(existingUncertain)
        : EMPTY_ADMIN_USER_DRAFT;
      void detailLoader.selectAndLoad(activeIdentity, userId);
      emit();
    });
  }

  function closeUser() {
    if (
      draftState.phase === "submitting" ||
      draftState.phase === "reconciling"
    ) {
      return;
    }
    batch(() => {
      selectedUserId = null;
      draftState = EMPTY_ADMIN_USER_DRAFT;
      detailLoader.clearTarget();
      emit();
    });
  }

  async function retryDetail() {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedUserId ||
      isCoolingDown()
    ) {
      return;
    }
    await detailLoader.selectAndLoad(boundary.identity, selectedUserId);
  }

  function beginAction(action: AdminUserAction) {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedUserId ||
      mutationCoordinator.isBusy()
    ) {
      return;
    }
    if (getPendingUncertain(pendingUncertain, boundary.identity, selectedUserId)) {
      return;
    }
    const targetUser =
      detailState.data?.id === selectedUserId
        ? detailState.data
        : listState.data?.find((item) => item.id === selectedUserId) ?? null;
    if (targetUser) {
      const guard = evaluateAdminUserActionGuard(
        targetUser,
        currentAdminUserId,
      );
      if (!guard.allowed || guard.action !== action) {
        return;
      }
    }
    draftState = {
      identity: boundary.identity,
      userId: selectedUserId,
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
    draftState = EMPTY_ADMIN_USER_DRAFT;
    emit();
  }

  async function submitAction(action: AdminUserAction) {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedUserId ||
      isCoolingDown()
    ) {
      return;
    }
    const activeIdentity = boundary.identity;
    const userId = selectedUserId;
    if (getPendingUncertain(pendingUncertain, activeIdentity, userId)) {
      return;
    }

    const currentRecord =
      detailState.data?.id === userId
        ? detailState.data
        : listState.data?.find((item) => item.id === userId) ?? null;

    if (currentRecord) {
      const guard = evaluateAdminUserActionGuard(
        currentRecord,
        currentAdminUserId,
      );
      if (!guard.allowed || guard.action !== action) {
        return;
      }
    }

    const metadata: AdminUserPendingMetadata = {
      userId,
      fullName: currentRecord?.fullName ?? `#${userId}`,
      action,
      fromStatus:
        currentRecord?.status ??
        (action === "suspend" ? "ACTIVE" : "SUSPENDED"),
      targetStatus: action === "suspend" ? "SUSPENDED" : "ACTIVE",
    };

    const started = mutationCoordinator.begin(activeIdentity, userId, metadata);
    if (!started.ok) return;

    draftState = {
      identity: activeIdentity,
      userId,
      action,
      phase: "submitting",
      error: null,
      reconcileError: null,
    };
    feedback = null;
    emit();

    try {
      const updated =
        action === "suspend"
          ? await deps.api.suspendAdminUser(userId, { signal: started.signal })
          : await deps.api.reactivateAdminUser(userId, {
              signal: started.signal,
            });
      mutationCoordinator.finish(started.attemptId);
      if (started.signal.aborted || boundary.identity !== activeIdentity) return;

      batch(() => {
        pendingUncertain = clearPendingUncertain(
          pendingUncertain,
          activeIdentity,
          userId,
        );
        deps.onInvalidateCache?.(userId);
        detailState = {
          identity: activeIdentity,
          targetKey: userId,
          status: "ready",
          data: updated,
          error: null,
        };
        draftState = EMPTY_ADMIN_USER_DRAFT;
        feedback = {
          tone: "success",
          message: formatMessage(vi.admin.users.live.feedback.updated, {
            id: updated.id,
            status: ADMIN_USER_STATUS_META[updated.status].label,
          }),
        };
        emit();
      });

      if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
        await listLoader.load(
          encodeUserListKey(roleFilter, statusFilter),
          activeIdentity,
        );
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
        const entry: AdminUserPendingEntry = {
          key: userId,
          identity: activeIdentity,
          metadata,
          error: info,
          recordedAtMs: now(),
        };
        batch(() => {
          pendingUncertain = recordPendingUncertain(pendingUncertain, entry);
          deps.onInvalidateCache?.(userId);
          draftState = draftFromPendingEntry(entry);
          emit();
        });
        return;
      }

      if (isUserConflictCode(info.code)) {
        batch(() => {
          deps.onInvalidateCache?.(userId);
          draftState = EMPTY_ADMIN_USER_DRAFT;
          feedback = {
            tone: "warning",
            message: formatMessage(
              vi.admin.users.live.feedback.conflictSynced,
              { message: getAdminErrorMessage(info) },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await Promise.all([
            detailLoader.selectAndLoad(activeIdentity, userId),
            listLoader.load(
              encodeUserListKey(roleFilter, statusFilter),
              activeIdentity,
            ),
          ]);
        }
        return;
      }

      if (info.code === "USER_NOT_FOUND") {
        batch(() => {
          pendingUncertain = clearPendingUncertain(
            pendingUncertain,
            activeIdentity,
            userId,
          );
          deps.onInvalidateCache?.(userId);
          detailState = {
            identity: activeIdentity,
            targetKey: userId,
            status: "not-found",
            data: null,
            error: info,
          };
          draftState = EMPTY_ADMIN_USER_DRAFT;
          feedback = {
            tone: "error",
            message: formatMessage(
              vi.admin.users.live.feedback.notFoundSynced,
              { message: getAdminErrorMessage(info) },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await listLoader.load(
            encodeUserListKey(roleFilter, statusFilter),
            activeIdentity,
          );
        }
        return;
      }

      draftState = {
        identity: activeIdentity,
        userId,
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
      !selectedUserId ||
      isCoolingDown()
    ) {
      return;
    }
    const activeIdentity = boundary.identity;
    const userId = selectedUserId;
    if (reconcileAttempt?.key === userId) return;

    const entry = getPendingUncertain(pendingUncertain, activeIdentity, userId);
    if (!entry) return;

    const attempt = { identity: activeIdentity, key: userId };
    reconcileAttempt = attempt;
    const ownsAttempt = () =>
      reconcileAttempt === attempt &&
      boundary.identity === activeIdentity &&
      getPendingUncertain(pendingUncertain, activeIdentity, userId) === entry;
    const ownsDetail = () =>
      ownsAttempt() && selectedUserId === userId;
    draftState = {
      ...draftFromPendingEntry(entry),
      phase: "reconciling",
      reconcileError: null,
    };
    emit();

    try {
      const serverUser = await deps.api.getAdminUser(userId);
      if (!ownsDetail()) return;

      const outcome = reconcileAdminStatusMutation(
        serverUser.status,
        entry.metadata.fromStatus,
        entry.metadata.targetStatus,
      );
      const actionLabel = ADMIN_USER_ACTION_LABELS[entry.metadata.action];
      const statusLabel = ADMIN_USER_STATUS_META[serverUser.status].label;

      const fb: AdminUserFeedback =
        outcome === "target-observed"
          ? {
              tone: "warning",
              message: formatMessage(
                vi.admin.users.live.feedback.reconcileTargetObserved,
                {
                  action: actionLabel,
                  id: userId,
                  status: statusLabel,
                },
              ),
            }
          : outcome === "source-observed"
            ? {
                tone: "warning",
                message: formatMessage(
                  vi.admin.users.live.feedback.reconcileSourceObserved,
                  {
                    action: actionLabel,
                    id: userId,
                    status: statusLabel,
                  },
                ),
              }
            : {
                tone: "warning",
                message: formatMessage(
                  vi.admin.users.live.feedback.reconcileOtherObserved,
                  { id: userId, status: statusLabel },
                ),
              };

      batch(() => {
        // shortcut: uncertainty lasts in this controller until Backend can confirm the operation.
        deps.onInvalidateCache?.(userId);
        detailState = {
          identity: activeIdentity,
          targetKey: userId,
          status: "ready",
          data: serverUser,
          error: null,
        };
        draftState = draftFromPendingEntry(entry);
        feedback = fb;
        emit();
      });

      if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
        await listLoader.load(
          encodeUserListKey(roleFilter, statusFilter),
          activeIdentity,
        );
      }
    } catch (err) {
      if (!ownsDetail()) return;
      if (isRequestCancelled(err)) {
        draftState = draftFromPendingEntry(entry);
        emit();
        return;
      }

      const info = classifyAdminError(err, "get-user");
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

      if (info.code === "USER_NOT_FOUND") {
        batch(() => {
          deps.onInvalidateCache?.(userId);
          detailState = {
            identity: activeIdentity,
            targetKey: userId,
            status: "not-found",
            data: null,
            error: info,
          };
          draftState = draftFromPendingEntry(entry);
          feedback = {
            tone: "error",
            message: formatMessage(
              vi.admin.users.live.feedback.reconcileNotFound,
              { id: userId },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await listLoader.load(
            encodeUserListKey(roleFilter, statusFilter),
            activeIdentity,
          );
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
    setRoleFilter,
    setStatusFilter,
    resetServerFilters,
    reloadList,
    recheckAfterForbiddenRole,
    openUser,
    closeUser,
    retryDetail,
    beginAction,
    cancelAction,
    submitAction,
    reconcileUnknown,
  };
}
