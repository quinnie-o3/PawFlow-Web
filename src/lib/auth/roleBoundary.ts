import { isRequestCancelled } from "../api/errors";
import type { BackendRole } from "../api/identity";

export type RoleBoundaryRequiredRole = "PROVIDER_STAFF" | "ADMIN";

export type RoleSessionStatus =
  | "pending"
  | "anonymous"
  | "authenticated"
  | "error";

export type RoleSessionUser = Readonly<{
  id: string;
  role: BackendRole;
  fullName: string;
  email: string;
  phone: string | null;
}>;

export type RoleSessionSnapshot = Readonly<{
  status: RoleSessionStatus;
  session: Readonly<{
    generation: string;
    user: RoleSessionUser | null;
  }> | null;
}>;

export type RoleSessionMode =
  | "authorized"
  | "session-pending"
  | "session-error"
  | "unauthenticated"
  | "wrong-role";

export type RoleSessionBoundaryDecision = Readonly<{
  mode: RoleSessionMode;
  requiredRole: RoleBoundaryRequiredRole;
  /** Non-null when an active or same-identity revalidating user with requiredRole is known. */
  identity: string | null;
  canFetch: boolean;
  hidePrivateData: boolean;
  lockActions: boolean;
  /** True on 401/logout, role change, or identity switch; false on same-identity 503 revalidate error. */
  resetPrivateState: boolean;
  /** Always closes open modals whenever private UI is hidden (including 503 hide) to release top-layer backdrop/scroll lock. */
  closeDialog: boolean;
}>;

export function roleSessionIdentityKey(
  snapshot: RoleSessionSnapshot,
): string | null {
  const user = snapshot.session?.user;
  if (!user || !snapshot.session) return null;
  return `${snapshot.session.generation}:${user.id}:${user.role}`;
}

/**
 * Shared RBAC + session lifecycle evaluator for /staff/* (PROVIDER_STAFF) and
 * /admin/* (ADMIN), enforcing R1 (same-identity 503 hides UI & locks actions
 * without purging drafts/pendingUncertain) and R2 (401/logout/wrong-role/
 * identity-switch purges 100% of private state). Frontend guards never replace
 * backend RBAC.
 */
export function evaluateRoleSessionBoundary(
  requiredRole: RoleBoundaryRequiredRole,
  previousIdentity: string | null,
  snapshot: RoleSessionSnapshot,
): RoleSessionBoundaryDecision {
  const nextIdentity = roleSessionIdentityKey(snapshot);
  const role = snapshot.session?.user?.role ?? null;

  if (snapshot.status === "authenticated") {
    if (role === requiredRole && nextIdentity !== null) {
      const switched =
        previousIdentity !== null && previousIdentity !== nextIdentity;
      return {
        mode: "authorized",
        requiredRole,
        identity: nextIdentity,
        canFetch: true,
        hidePrivateData: false,
        lockActions: false,
        resetPrivateState: switched,
        closeDialog: switched,
      };
    }
    return {
      mode: snapshot.session?.user ? "wrong-role" : "unauthenticated",
      requiredRole,
      identity: null,
      canFetch: false,
      hidePrivateData: true,
      lockActions: true,
      resetPrivateState: true,
      closeDialog: true,
    };
  }

  if (snapshot.status === "error") {
    const sameIdentityDuringRevalidate =
      role === requiredRole &&
      nextIdentity !== null &&
      (previousIdentity === null || previousIdentity === nextIdentity);

    if (sameIdentityDuringRevalidate) {
      return {
        mode: "session-error",
        requiredRole,
        identity: nextIdentity,
        canFetch: false,
        hidePrivateData: true,
        lockActions: true,
        resetPrivateState: false,
        closeDialog: true,
      };
    }

    return {
      mode: "session-error",
      requiredRole,
      identity: null,
      canFetch: false,
      hidePrivateData: true,
      lockActions: true,
      resetPrivateState: true,
      closeDialog: true,
    };
  }

  if (snapshot.status === "pending") {
    const hadSession = previousIdentity !== null;
    return {
      mode: "session-pending",
      requiredRole,
      identity: null,
      canFetch: false,
      hidePrivateData: true,
      lockActions: true,
      resetPrivateState: hadSession,
      closeDialog: true,
    };
  }

  return {
    mode: "unauthenticated",
    requiredRole,
    identity: null,
    canFetch: false,
    hidePrivateData: true,
    lockActions: true,
    resetPrivateState: true,
    closeDialog: true,
  };
}

export type PendingUncertainEntry<TMetadata = unknown, TError = unknown> =
  Readonly<{
    key: string;
    identity: string;
    metadata: TMetadata;
    error: TError;
    recordedAtMs: number;
  }>;

export type PendingUncertainMap<TMetadata = unknown, TError = unknown> =
  Readonly<{
    identity: string | null;
    entries: Readonly<
      Record<string, PendingUncertainEntry<TMetadata, TError>>
    >;
  }>;

export function createEmptyPendingUncertainMap<
  TMetadata = unknown,
  TError = unknown,
>(): PendingUncertainMap<TMetadata, TError> {
  return {
    identity: null,
    entries: {},
  };
}

/**
 * R2: Stores an uncertain mutation keyed by target and bound to identity,
 * completely decoupled from <dialog> open/close state.
 */
export function recordPendingUncertain<TMetadata, TError>(
  map: PendingUncertainMap<TMetadata, TError>,
  entry: PendingUncertainEntry<TMetadata, TError>,
): PendingUncertainMap<TMetadata, TError> {
  if (!entry.identity || !entry.key) return map;
  const base = map.identity === entry.identity ? map.entries : {};
  return {
    identity: entry.identity,
    entries: {
      ...base,
      [entry.key]: entry,
    },
  };
}

export function getPendingUncertain<TMetadata, TError>(
  map: PendingUncertainMap<TMetadata, TError>,
  identity: string | null,
  key: string | null,
): PendingUncertainEntry<TMetadata, TError> | null {
  if (!identity || !key || map.identity !== identity) return null;
  return Object.hasOwn(map.entries, key) ? map.entries[key] : null;
}

export function listPendingUncertain<TMetadata, TError>(
  map: PendingUncertainMap<TMetadata, TError>,
  identity: string | null,
): PendingUncertainEntry<TMetadata, TError>[] {
  if (!identity || map.identity !== identity) return [];
  return Object.values(map.entries);
}

export function clearPendingUncertain<TMetadata, TError>(
  map: PendingUncertainMap<TMetadata, TError>,
  identity: string | null,
  key: string | null,
): PendingUncertainMap<TMetadata, TError> {
  if (!identity || !key || map.identity !== identity) return map;
  if (!Object.hasOwn(map.entries, key)) return map;
  const next = { ...map.entries };
  delete next[key];
  return {
    identity: Object.keys(next).length > 0 ? identity : null,
    entries: next,
  };
}

/**
 * R2 boundary sync: purges 100% of pendingUncertain entries whenever
 * resetPrivateState is true (401/logout/wrong-role/identity-switch), while
 * preserving them intact across same-identity 503 hides and dialog closes.
 */
export function syncPendingUncertainWithBoundary<TMetadata, TError>(
  map: PendingUncertainMap<TMetadata, TError>,
  decision: Pick<RoleSessionBoundaryDecision, "identity" | "resetPrivateState">,
): PendingUncertainMap<TMetadata, TError> {
  if (
    decision.resetPrivateState ||
    decision.identity === null ||
    (map.identity !== null && map.identity !== decision.identity)
  ) {
    return createEmptyPendingUncertainMap<TMetadata, TError>();
  }
  return map;
}

export type InFlightMutationRecord<TMetadata = unknown> = Readonly<{
  identity: string;
  key: string;
  metadata: TMetadata;
}>;

export type RecoverAbortedMutationParams<TMetadata, TError> = Readonly<{
  inFlight: InFlightMutationRecord<TMetadata> | null;
  liveIdentity: string | null;
  fallbackError: TError;
  currentMap: PendingUncertainMap<TMetadata, TError>;
  nowMs?: number;
}>;

export type RecoverAbortedMutationResult<TMetadata, TError> = Readonly<{
  busy: false;
  inFlight: null;
  promoted: boolean;
  entry: PendingUncertainEntry<TMetadata, TError> | null;
  map: PendingUncertainMap<TMetadata, TError>;
}>;

/**
 * R1 helper: when an already-dispatched mutation is aborted (e.g. under
 * <Activity mode="hidden"> on same-identity 503), releases busy/submitting
 * state and promotes it to pendingUncertain on the same identity. If identity
 * changed or ended (401/logout/wrong-role), purges everything instead.
 */
export function recoverAbortedMutation<TMetadata, TError>(
  params: RecoverAbortedMutationParams<TMetadata, TError>,
): RecoverAbortedMutationResult<TMetadata, TError> {
  const { inFlight, liveIdentity, fallbackError, currentMap } = params;
  if (!inFlight) {
    const map =
      liveIdentity !== null &&
      (currentMap.identity === null || currentMap.identity === liveIdentity)
        ? currentMap
        : createEmptyPendingUncertainMap<TMetadata, TError>();
    return {
      busy: false,
      inFlight: null,
      promoted: false,
      entry: null,
      map,
    };
  }

  if (liveIdentity === null || liveIdentity !== inFlight.identity) {
    return {
      busy: false,
      inFlight: null,
      promoted: false,
      entry: null,
      map: createEmptyPendingUncertainMap<TMetadata, TError>(),
    };
  }

  const entry: PendingUncertainEntry<TMetadata, TError> = {
    key: inFlight.key,
    identity: inFlight.identity,
    metadata: inFlight.metadata,
    error: fallbackError,
    recordedAtMs: params.nowMs ?? Date.now(),
  };

  return {
    busy: false,
    inFlight: null,
    promoted: true,
    entry,
    map: recordPendingUncertain(currentMap, entry),
  };
}

export type MutationAttemptStart =
  | Readonly<{ ok: true; attemptId: number; signal: AbortSignal }>
  | Readonly<{ ok: false; reason: "busy" }>;

export type MutationSubmissionCoordinator<TMetadata, TError> = Readonly<{
  begin: (
    identity: string,
    key: string,
    metadata: TMetadata,
  ) => MutationAttemptStart;
  finish: (attemptId: number) => void;
  abortForHide: (
    liveIdentity: string | null,
    fallbackError: TError,
    currentMap: PendingUncertainMap<TMetadata, TError>,
    nowMs?: number,
  ) => RecoverAbortedMutationResult<TMetadata, TError>;
  abortAndPurge: () => PendingUncertainMap<TMetadata, TError>;
  isBusy: () => boolean;
  getInFlight: () => InFlightMutationRecord<TMetadata> | null;
}>;

/**
 * Atomic single-flight guard + real AbortController owner for role mutations.
 * Prevents double-submit while busy and guarantees R1 cleanup releases busy and
 * promotes aborted in-flight mutations to pendingUncertain on same-identity 503.
 */
export function createMutationSubmissionCoordinator<
  TMetadata,
  TError,
>(): MutationSubmissionCoordinator<TMetadata, TError> {
  let attemptSeq = 0;
  let activeAttemptId: number | null = null;
  let activeController: AbortController | null = null;
  let activeRecord: InFlightMutationRecord<TMetadata> | null = null;

  function begin(
    identity: string,
    key: string,
    metadata: TMetadata,
  ): MutationAttemptStart {
    if (activeAttemptId !== null) {
      return { ok: false, reason: "busy" };
    }
    const attemptId = ++attemptSeq;
    const controller = new AbortController();
    activeAttemptId = attemptId;
    activeController = controller;
    activeRecord = { identity, key, metadata };
    return { ok: true, attemptId, signal: controller.signal };
  }

  function finish(attemptId: number): void {
    if (activeAttemptId !== attemptId) return;
    activeAttemptId = null;
    activeController = null;
    activeRecord = null;
  }

  function abortForHide(
    liveIdentity: string | null,
    fallbackError: TError,
    currentMap: PendingUncertainMap<TMetadata, TError>,
    nowMs?: number,
  ): RecoverAbortedMutationResult<TMetadata, TError> {
    const inFlight = activeRecord;
    const controllerToAbort = activeController;
    activeAttemptId = null;
    activeController = null;
    activeRecord = null;
    controllerToAbort?.abort();
    return recoverAbortedMutation({
      inFlight,
      liveIdentity,
      fallbackError,
      currentMap,
      nowMs,
    });
  }

  function abortAndPurge(): PendingUncertainMap<TMetadata, TError> {
    const controllerToAbort = activeController;
    activeAttemptId = null;
    activeController = null;
    activeRecord = null;
    controllerToAbort?.abort();
    return createEmptyPendingUncertainMap<TMetadata, TError>();
  }

  return {
    begin,
    finish,
    abortForHide,
    abortAndPurge,
    isBusy: () => activeAttemptId !== null,
    getInFlight: () => activeRecord,
  };
}

export type RoleResourceStatus =
  | "idle"
  | "loading"
  | "ready"
  | "error"
  | "not-found";

export type RoleResourceState<TData, TError> = Readonly<{
  identity: string | null;
  targetKey: string | null;
  status: RoleResourceStatus;
  data: TData | null;
  error: TError | null;
}>;

export function createEmptyRoleResourceState<
  TData,
  TError,
>(): RoleResourceState<TData, TError> {
  return {
    identity: null,
    targetKey: null,
    status: "idle",
    data: null,
    error: null,
  };
}

export type RoleResourceFetchResult<TData, TError> =
  | Readonly<{ ok: true; data: TData }>
  | Readonly<{
      ok: false;
      notFound: boolean;
      error: TError;
      aborted?: false;
    }>
  | Readonly<{ ok: false; aborted: true }>;

export type RoleResourceSyncParams = Readonly<{
  decision: Pick<
    RoleSessionBoundaryDecision,
    "identity" | "canFetch" | "resetPrivateState"
  >;
  targetKey: string | null;
  /** When true (typically for lists), triggers an initial or filter-change load automatically when idle/target changed. */
  autoLoadWhenIdle?: boolean;
}>;

export type RoleResourceLoaderSnapshot<TData, TError> = Readonly<{
  state: RoleResourceState<TData, TError>;
  interrupted: boolean;
  inFlight: boolean;
}>;

export type RoleResourceLoader<TData, TError> = Readonly<{
  load: (
    targetKey: string,
    explicitIdentity?: string,
  ) => Promise<RoleResourceFetchResult<TData, TError>>;
  selectAndLoad: (
    identity: string,
    targetKey: string,
  ) => Promise<RoleResourceFetchResult<TData, TError>>;
  interruptForHide: () => void;
  clearTarget: () => void;
  resetPrivate: () => void;
  syncBoundary: (
    params: RoleResourceSyncParams,
  ) => Promise<RoleResourceFetchResult<TData, TError>> | null;
  getSnapshot: () => RoleResourceLoaderSnapshot<TData, TError>;
}>;

/**
 * R1 GET coordinator using real AbortController for both list and detail views.
 * - On same-identity 503 hide (interruptForHide or syncBoundary with canFetch=false):
 *   aborts in-flight fetch, exits any orphaned "loading" status immediately
 *   (preserving previously loaded data if present), records interruptedTarget,
 *   and automatically reloads as soon as canFetch returns to true on the same
 *   identity with the same targetKey active.
 * - On resetPrivate / identity switch / 401 / logout / wrong-role: aborts and
 *   purges all state & interruption markers so late responses never leak.
 */
export function createRoleResourceLoader<TData, TError>(
  deps: Readonly<{
    fetchResource: (
      targetKey: string,
      options: { signal: AbortSignal },
    ) => Promise<TData>;
    classifyError: (err: unknown) => TError;
    isSessionEnded: (info: TError) => boolean;
    isNotFound?: (info: TError) => boolean;
    onStateChange: (next: RoleResourceState<TData, TError>) => void;
    onLoaded?: (identity: string, targetKey: string, data: TData) => void;
    onErrorInfo?: (info: TError) => void;
    initialIdentity?: string | null;
    initialCanFetch?: boolean;
  }>,
): RoleResourceLoader<TData, TError> {
  const emptyState = createEmptyRoleResourceState<TData, TError>();
  let state: RoleResourceState<TData, TError> = emptyState;
  let activeController: AbortController | null = null;
  let activeTarget: { identity: string; targetKey: string } | null = null;
  let interruptedTarget: { identity: string; targetKey: string } | null = null;
  let requestId = 0;
  let liveIdentity: string | null = deps.initialIdentity ?? null;
  let canFetch = deps.initialCanFetch ?? false;
  let selectedTargetKey: string | null = null;

  function emit(next: RoleResourceState<TData, TError>) {
    state = next;
    deps.onStateChange(next);
  }

  function hasMatchingInterrupted(identity: string, targetKey: string): boolean {
    return (
      interruptedTarget !== null &&
      interruptedTarget.identity === identity &&
      interruptedTarget.targetKey === targetKey
    );
  }

  function hasMatchingActive(identity: string, targetKey: string): boolean {
    return (
      activeController !== null &&
      activeTarget !== null &&
      activeTarget.identity === identity &&
      activeTarget.targetKey === targetKey
    );
  }

  async function load(
    targetKey: string,
    explicitIdentity?: string,
  ): Promise<RoleResourceFetchResult<TData, TError>> {
    const targetIdentity = explicitIdentity ?? liveIdentity;
    if (!canFetch || !targetIdentity) {
      if (targetIdentity && selectedTargetKey === targetKey) {
        interruptedTarget = { identity: targetIdentity, targetKey };
      }
      return { ok: false, aborted: true };
    }

    const reqId = ++requestId;
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    activeTarget = { identity: targetIdentity, targetKey };
    interruptedTarget = null;

    const preservedData =
      state.identity === targetIdentity && state.targetKey === targetKey
        ? state.data
        : null;

    emit({
      identity: targetIdentity,
      targetKey,
      status: "loading",
      data: preservedData,
      error: null,
    });

    try {
      const data = await deps.fetchResource(targetKey, {
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        requestId !== reqId ||
        liveIdentity !== targetIdentity
      ) {
        return { ok: false, aborted: true };
      }
      interruptedTarget = null;
      emit({
        identity: targetIdentity,
        targetKey,
        status: "ready",
        data,
        error: null,
      });
      deps.onLoaded?.(targetIdentity, targetKey, data);
      return { ok: true, data };
    } catch (err) {
      if (
        isRequestCancelled(err) ||
        controller.signal.aborted ||
        requestId !== reqId ||
        liveIdentity !== targetIdentity
      ) {
        return { ok: false, aborted: true };
      }
      const info = deps.classifyError(err);
      deps.onErrorInfo?.(info);
      if (deps.isSessionEnded(info)) {
        interruptedTarget = null;
        emit(emptyState);
        return { ok: false, notFound: false, error: info };
      }
      if (deps.isNotFound?.(info)) {
        interruptedTarget = null;
        emit({
          identity: targetIdentity,
          targetKey,
          status: "not-found",
          data: null,
          error: info,
        });
        return { ok: false, notFound: true, error: info };
      }
      const retainedData =
        state.identity === targetIdentity && state.targetKey === targetKey
          ? state.data
          : null;
      interruptedTarget = null;
      emit({
        identity: targetIdentity,
        targetKey,
        status: "error",
        data: retainedData,
        error: info,
      });
      return { ok: false, notFound: false, error: info };
    } finally {
      if (activeController === controller) {
        activeController = null;
        activeTarget = null;
      }
    }
  }

  function interruptForHide(): void {
    const target =
      activeTarget ??
      (liveIdentity !== null &&
      selectedTargetKey !== null &&
      state.identity === liveIdentity &&
      state.targetKey === selectedTargetKey &&
      state.status === "loading"
        ? { identity: liveIdentity, targetKey: selectedTargetKey }
        : null);

    requestId++;
    const controllerToAbort = activeController;
    activeController = null;
    activeTarget = null;

    if (
      target !== null &&
      target.identity === liveIdentity &&
      target.targetKey === selectedTargetKey
    ) {
      interruptedTarget = target;
      if (
        state.identity === target.identity &&
        state.targetKey === target.targetKey &&
        state.status === "loading"
      ) {
        emit({
          ...state,
          status: state.data !== null ? "ready" : "idle",
        });
      }
    }

    controllerToAbort?.abort();
  }

  function selectAndLoad(identity: string, targetKey: string) {
    liveIdentity = identity;
    selectedTargetKey = targetKey;
    return load(targetKey, identity);
  }

  function clearTarget(): void {
    selectedTargetKey = null;
    interruptedTarget = null;
    requestId++;
    const controllerToAbort = activeController;
    activeController = null;
    activeTarget = null;
    controllerToAbort?.abort();
    emit(emptyState);
  }

  function resetPrivate(): void {
    liveIdentity = null;
    canFetch = false;
    selectedTargetKey = null;
    interruptedTarget = null;
    requestId++;
    const controllerToAbort = activeController;
    activeController = null;
    activeTarget = null;
    controllerToAbort?.abort();
    emit(emptyState);
  }

  function syncBoundary(
    params: RoleResourceSyncParams,
  ): Promise<RoleResourceFetchResult<TData, TError>> | null {
    const { decision, targetKey, autoLoadWhenIdle = false } = params;
    const identityChanged =
      liveIdentity !== null &&
      decision.identity !== null &&
      liveIdentity !== decision.identity;

    liveIdentity = decision.identity;
    canFetch = decision.canFetch;
    selectedTargetKey = targetKey;

    if (
      decision.resetPrivateState ||
      identityChanged ||
      decision.identity === null
    ) {
      interruptedTarget = null;
      if (activeController) {
        requestId++;
        const controllerToAbort = activeController;
        activeController = null;
        activeTarget = null;
        controllerToAbort.abort();
      }
      if (state.identity !== null || state.status !== "idle") {
        emit(emptyState);
      }
      return null;
    }

    if (targetKey === null) {
      if (
        interruptedTarget !== null &&
        (interruptedTarget.identity !== decision.identity ||
          interruptedTarget.targetKey !== targetKey)
      ) {
        interruptedTarget = null;
      }
      return null;
    }

    if (!decision.canFetch) {
      if (
        hasMatchingActive(decision.identity, targetKey) ||
        (state.identity === decision.identity &&
          state.targetKey === targetKey &&
          state.status === "loading")
      ) {
        interruptForHide();
      }
      return null;
    }

    const orphanedLoading =
      state.identity === decision.identity &&
      state.targetKey === targetKey &&
      state.status === "loading" &&
      activeController === null;

    const needsInitialOrTargetLoad =
      autoLoadWhenIdle &&
      (state.identity !== decision.identity ||
        state.targetKey !== targetKey ||
        state.status === "idle");

    if (
      !hasMatchingActive(decision.identity, targetKey) &&
      (hasMatchingInterrupted(decision.identity, targetKey) ||
        orphanedLoading ||
        needsInitialOrTargetLoad)
    ) {
      return load(targetKey, decision.identity);
    }

    return null;
  }

  return {
    load,
    selectAndLoad,
    interruptForHide,
    clearTarget,
    resetPrivate,
    syncBoundary,
    getSnapshot: () => ({
      state,
      interrupted: interruptedTarget !== null,
      inFlight: activeController !== null,
    }),
  };
}
