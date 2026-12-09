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
  validateAdminComplaintActionInput,
  type AdminApiErrorCode,
  type AdminApiErrorInfo,
  type AdminComplaint,
  type AdminComplaintActionInput,
  type AdminComplaintQuery,
  type AdminComplaintStatus,
  type AdminWorkspaceOperation,
} from "../admin-workspace/liveApi";
import {
  ADMIN_COMPLAINT_STATUS_META,
  createAbortedAdminMutationError,
  createAdminForbiddenRoleGuard,
  INITIAL_ADMIN_BOUNDARY,
  type AdminForbiddenRoleState,
} from "../admin-workspace/adminLiveCommon";

export type AdminComplaintStatusFilter = "all" | AdminComplaintStatus;

export type AdminComplaintAction = "review" | "resolve" | "reject";

export type AdminComplaintActionOption = Readonly<{
  action: AdminComplaintAction;
  fromStatus: AdminComplaintStatus;
  targetStatus: AdminComplaintStatus;
  label: string;
  confirmText: string;
  tone: "primary" | "danger";
}>;

export const ADMIN_COMPLAINT_STATUS_ORDER: readonly AdminComplaintStatus[] = [
  "OPEN",
  "IN_REVIEW",
  "RESOLVED",
  "REJECTED",
] as const;

export const ADMIN_COMPLAINT_ACTION_LABELS: Readonly<
  Record<AdminComplaintAction, string>
> = {
  review: vi.admin.complaints.live.actions.review,
  resolve: vi.admin.complaints.live.actions.resolve,
  reject: vi.admin.complaints.live.actions.reject,
};

export function getAdminComplaintActions(
  status: AdminComplaintStatus,
): readonly AdminComplaintActionOption[] {
  const actions = vi.admin.complaints.live.actions;
  if (status === "OPEN") {
    return [
      {
        action: "review",
        fromStatus: "OPEN",
        targetStatus: "IN_REVIEW",
        label: actions.review,
        confirmText: actions.confirmReview,
        tone: "primary",
      },
    ];
  }
  if (status === "IN_REVIEW") {
    return [
      {
        action: "resolve",
        fromStatus: "IN_REVIEW",
        targetStatus: "RESOLVED",
        label: actions.resolve,
        confirmText: actions.confirmResolve,
        tone: "primary",
      },
      {
        action: "reject",
        fromStatus: "IN_REVIEW",
        targetStatus: "REJECTED",
        label: actions.reject,
        confirmText: actions.confirmReject,
        tone: "danger",
      },
    ];
  }
  return [];
}

export function filterAdminComplaints(
  complaints: readonly AdminComplaint[],
  query: string,
  lookups?: Readonly<{
    userNames?: ReadonlyMap<string, string>;
  }>,
): AdminComplaint[] {
  const normalized = normalizeSearch(query);
  if (!normalized) return [...complaints];
  return complaints.filter((complaint) =>
    matchesSearch(normalized, [
      complaint.id,
      `#${complaint.id}`,
      complaint.bookingId,
      `#${complaint.bookingId}`,
      complaint.createdBy,
      `#${complaint.createdBy}`,
      lookups?.userNames?.get(complaint.createdBy) ?? "",
      complaint.reason,
      complaint.adminNote ?? "",
      complaint.resolvedBy ?? "",
      complaint.resolvedBy
        ? lookups?.userNames?.get(complaint.resolvedBy) ?? ""
        : "",
    ]),
  );
}

export function isComplaintConflictCode(code: AdminApiErrorCode): boolean {
  return (
    code === "COMPLAINT_NOT_OPEN" ||
    code === "COMPLAINT_NOT_IN_REVIEW" ||
    code === "CONFLICT"
  );
}

export type AdminComplaintListState = RoleResourceState<
  readonly AdminComplaint[],
  AdminApiErrorInfo
>;

export type AdminComplaintDetailState = RoleResourceState<
  AdminComplaint,
  AdminApiErrorInfo
>;

export type AdminComplaintPendingMetadata = Readonly<{
  complaintId: string;
  action: AdminComplaintAction;
  fromStatus: AdminComplaintStatus;
  targetStatus: AdminComplaintStatus;
  submittedAdminNote: string;
}>;

export type AdminComplaintPendingEntry = PendingUncertainEntry<
  AdminComplaintPendingMetadata,
  AdminApiErrorInfo
>;

export type AdminComplaintDraftPhase =
  | "idle"
  | "confirming"
  | "submitting"
  | "unknown"
  | "reconciling";

export type AdminComplaintDraftState = Readonly<{
  identity: string | null;
  complaintId: string | null;
  action: AdminComplaintAction | null;
  adminNote: string;
  adminNoteTouched: boolean;
  validationError: string | null;
  phase: AdminComplaintDraftPhase;
  error: AdminApiErrorInfo | null;
  reconcileError: AdminApiErrorInfo | null;
}>;

export type AdminComplaintFeedback = Readonly<{
  tone: "success" | "warning" | "error";
  message: string;
}>;

export const EMPTY_ADMIN_COMPLAINT_DRAFT: AdminComplaintDraftState = {
  identity: null,
  complaintId: null,
  action: null,
  adminNote: "",
  adminNoteTouched: false,
  validationError: null,
  phase: "idle",
  error: null,
  reconcileError: null,
};

export type AdminComplaintsControllerApi = Readonly<{
  listAdminComplaints: (
    query?: AdminComplaintQuery,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminComplaint[]>;
  getAdminComplaint: (
    complaintId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminComplaint>;
  markAdminComplaintInReview: (
    complaintId: string,
    input?: AdminComplaintActionInput,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminComplaint>;
  resolveAdminComplaint: (
    complaintId: string,
    input?: AdminComplaintActionInput,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminComplaint>;
  rejectAdminComplaint: (
    complaintId: string,
    input?: AdminComplaintActionInput,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminComplaint>;
}>;

export type AdminComplaintsControllerSnapshot = Readonly<{
  boundary: RoleSessionBoundaryDecision;
  forbiddenRoleState: AdminForbiddenRoleState;
  statusFilter: AdminComplaintStatusFilter;
  listState: AdminComplaintListState;
  detailState: AdminComplaintDetailState;
  selectedComplaintId: string | null;
  draftState: AdminComplaintDraftState;
  pendingUncertain: PendingUncertainMap<
    AdminComplaintPendingMetadata,
    AdminApiErrorInfo
  >;
  feedback: AdminComplaintFeedback | null;
  cooldownUntilMs: number;
  cooldownSetAtMs: number;
}>;

export type AdminComplaintsControllerDeps = Readonly<{
  api: AdminComplaintsControllerApi;
  runBootstrap: () => Promise<unknown>;
  onInvalidateCache?: (complaintId?: string) => void;
  getLiveSessionSnapshot?: () => RoleSessionSnapshot;
  now?: () => number;
}>;

export type AdminComplaintsController = Readonly<{
  getSnapshot: () => AdminComplaintsControllerSnapshot;
  subscribe: (listener: () => void) => () => void;
  syncBoundary: (sessionSnapshot: RoleSessionSnapshot) => void;
  interruptForHide: () => void;
  setStatusFilter: (next: AdminComplaintStatusFilter) => void;
  reloadList: () => Promise<void>;
  recheckAfterForbiddenRole: () => Promise<void>;
  openComplaint: (complaintId: string) => void;
  closeComplaint: () => void;
  retryDetail: () => Promise<void>;
  beginAction: (action: AdminComplaintAction) => void;
  setAdminNote: (note: string) => void;
  cancelAction: () => void;
  submitAction: (action: AdminComplaintAction) => Promise<void>;
  reconcileUnknown: () => Promise<void>;
}>;

function actionToOperation(
  action: AdminComplaintAction,
): AdminWorkspaceOperation {
  switch (action) {
    case "review":
      return "review-complaint";
    case "resolve":
      return "resolve-complaint";
    case "reject":
      return "reject-complaint";
  }
}

function actionSourceStatus(
  action: AdminComplaintAction,
): AdminComplaintStatus {
  return action === "review" ? "OPEN" : "IN_REVIEW";
}

function actionTargetStatus(
  action: AdminComplaintAction,
): AdminComplaintStatus {
  switch (action) {
    case "review":
      return "IN_REVIEW";
    case "resolve":
      return "RESOLVED";
    case "reject":
      return "REJECTED";
  }
}

function draftFromPendingEntry(
  entry: AdminComplaintPendingEntry,
): AdminComplaintDraftState {
  return {
    identity: entry.identity,
    complaintId: entry.metadata.complaintId,
    action: entry.metadata.action,
    adminNote: entry.metadata.submittedAdminNote,
    adminNoteTouched: false,
    validationError: null,
    phase: "unknown",
    error: entry.error,
    reconcileError: null,
  };
}

export function createAdminComplaintsController(
  deps: AdminComplaintsControllerDeps,
): AdminComplaintsController {
  const now = deps.now ?? (() => Date.now());
  const listeners = new Set<() => void>();

  let previousIdentity: string | null = null;
  let boundary: RoleSessionBoundaryDecision = INITIAL_ADMIN_BOUNDARY;
  let forbiddenRoleState: AdminForbiddenRoleState = "none";
  let statusFilter: AdminComplaintStatusFilter = "all";
  let listState: AdminComplaintListState = createEmptyRoleResourceState();
  let detailState: AdminComplaintDetailState = createEmptyRoleResourceState();
  let selectedComplaintId: string | null = null;
  let draftState: AdminComplaintDraftState = EMPTY_ADMIN_COMPLAINT_DRAFT;
  let pendingUncertain: PendingUncertainMap<
    AdminComplaintPendingMetadata,
    AdminApiErrorInfo
  > = createEmptyPendingUncertainMap();
  let feedback: AdminComplaintFeedback | null = null;
  let cooldownUntilMs = 0;
  let cooldownSetAtMs = 0;
  let reconcileAttempt: { identity: string; key: string } | null = null;
  let suppressEmitDepth = 0;
  let dirtyDuringSuppress = false;

  let cachedSnapshot: AdminComplaintsControllerSnapshot = buildSnapshot();

  function buildSnapshot(): AdminComplaintsControllerSnapshot {
    return {
      boundary,
      forbiddenRoleState,
      statusFilter,
      listState,
      detailState,
      selectedComplaintId,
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
    AdminComplaintPendingMetadata,
    AdminApiErrorInfo
  >();

  function isEffectiveCanFetch(
    decision: RoleSessionBoundaryDecision = boundary,
  ): boolean {
    return decision.canFetch && forbiddenRoleGuard.getState() === "none";
  }

  function purgeAllPrivateState() {
    selectedComplaintId = null;
    draftState = EMPTY_ADMIN_COMPLAINT_DRAFT;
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
    readonly AdminComplaint[],
    AdminApiErrorInfo
  >({
    fetchResource: (targetKey, { signal }) => {
      const query: AdminComplaintQuery =
        targetKey === "all"
          ? {}
          : { status: targetKey as AdminComplaintStatus };
      return deps.api.listAdminComplaints(query, { signal });
    },
    classifyError: (err) => classifyAdminError(err, "list-complaints"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    onStateChange: (next) => {
      listState = next;
      emit();
    },
    onErrorInfo: handleQueryError,
  });

  const detailLoader = createRoleResourceLoader<
    AdminComplaint,
    AdminApiErrorInfo
  >({
    fetchResource: (complaintId, { signal }) =>
      deps.api.getAdminComplaint(complaintId, { signal }),
    classifyError: (err) => classifyAdminError(err, "get-complaint"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    isNotFound: (info) => info.code === "COMPLAINT_NOT_FOUND",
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
      targetKey: selectedComplaintId,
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
          selectedComplaintId === recovered.entry.key
        ) {
          draftState = draftFromPendingEntry(recovered.entry);
        } else if (draftState.phase === "submitting") {
          draftState = EMPTY_ADMIN_COMPLAINT_DRAFT;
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
          selectedComplaintId === recovered.entry.key
        ) {
          draftState = draftFromPendingEntry(recovered.entry);
        } else {
          draftState = EMPTY_ADMIN_COMPLAINT_DRAFT;
        }
      }
      emit();
    });
  }

  function setStatusFilter(next: AdminComplaintStatusFilter) {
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

  function openComplaint(complaintId: string) {
    if (!isEffectiveCanFetch() || !boundary.identity) return;
    const activeIdentity = boundary.identity;
    const existingUncertain = getPendingUncertain(
      pendingUncertain,
      activeIdentity,
      complaintId,
    );
    batch(() => {
      selectedComplaintId = complaintId;
      feedback = null;
      draftState = existingUncertain
        ? draftFromPendingEntry(existingUncertain)
        : EMPTY_ADMIN_COMPLAINT_DRAFT;
      void detailLoader.selectAndLoad(activeIdentity, complaintId);
      emit();
    });
  }

  function closeComplaint() {
    if (
      draftState.phase === "submitting" ||
      draftState.phase === "reconciling"
    ) {
      return;
    }
    batch(() => {
      selectedComplaintId = null;
      draftState = EMPTY_ADMIN_COMPLAINT_DRAFT;
      detailLoader.clearTarget();
      emit();
    });
  }

  async function retryDetail() {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedComplaintId ||
      isCoolingDown()
    ) {
      return;
    }
    await detailLoader.selectAndLoad(boundary.identity, selectedComplaintId);
  }

  function beginAction(action: AdminComplaintAction) {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedComplaintId ||
      mutationCoordinator.isBusy()
    ) {
      return;
    }
    const existingUncertain = getPendingUncertain(
      pendingUncertain,
      boundary.identity,
      selectedComplaintId,
    );
    if (existingUncertain) return;
    const currentRecord =
      detailState.data?.id === selectedComplaintId
        ? detailState.data
        : listState.data?.find((item) => item.id === selectedComplaintId) ??
          null;
    draftState = {
      identity: boundary.identity,
      complaintId: selectedComplaintId,
      action,
      adminNote: currentRecord?.adminNote ?? "",
      adminNoteTouched: false,
      validationError: null,
      phase: "confirming",
      error: null,
      reconcileError: null,
    };
    emit();
  }

  function setAdminNote(note: string) {
    if (draftState.phase !== "confirming") return;
    draftState = {
      ...draftState,
      adminNote: note,
      adminNoteTouched: true,
      validationError: null,
      error: null,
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
    draftState = EMPTY_ADMIN_COMPLAINT_DRAFT;
    emit();
  }

  function executeComplaintMutation(
    action: AdminComplaintAction,
    complaintId: string,
    input: AdminComplaintActionInput,
    signal: AbortSignal,
  ): Promise<AdminComplaint> {
    switch (action) {
      case "review":
        return deps.api.markAdminComplaintInReview(complaintId, input, {
          signal,
        });
      case "resolve":
        return deps.api.resolveAdminComplaint(complaintId, input, { signal });
      case "reject":
        return deps.api.rejectAdminComplaint(complaintId, input, { signal });
    }
  }

  async function submitAction(action: AdminComplaintAction) {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedComplaintId ||
      isCoolingDown()
    ) {
      return;
    }
    const activeIdentity = boundary.identity;
    const complaintId = selectedComplaintId;
    if (getPendingUncertain(pendingUncertain, activeIdentity, complaintId)) {
      return;
    }

    const currentRecord =
      detailState.data?.id === complaintId
        ? detailState.data
        : listState.data?.find((item) => item.id === complaintId) ?? null;

    const rawNote = draftState.complaintId === complaintId ? draftState.adminNote : "";
    const noteTouched =
      draftState.complaintId === complaintId && draftState.adminNoteTouched;

    let actionInput: AdminComplaintActionInput = {};
    if (noteTouched || rawNote.trim().length > 0) {
      const checked = validateAdminComplaintActionInput({ adminNote: rawNote });
      if (!checked.ok) {
        draftState = {
          ...draftState,
          identity: activeIdentity,
          complaintId,
          action,
          phase: "confirming",
          validationError: vi.admin.complaints.live.actions.adminNoteInvalidNul,
        };
        emit();
        return;
      }
      const trimmed = rawNote.trim();
      if (trimmed.length > 0) {
        actionInput = { adminNote: trimmed };
      } else if (currentRecord?.adminNote !== null && noteTouched) {
        actionInput = { adminNote: null };
      }
    }

    const metadata: AdminComplaintPendingMetadata = {
      complaintId,
      action,
      fromStatus: currentRecord?.status ?? actionSourceStatus(action),
      targetStatus: actionTargetStatus(action),
      submittedAdminNote: rawNote,
    };

    const started = mutationCoordinator.begin(
      activeIdentity,
      complaintId,
      metadata,
    );
    if (!started.ok) return;

    draftState = {
      identity: activeIdentity,
      complaintId,
      action,
      adminNote: rawNote,
      adminNoteTouched: noteTouched,
      validationError: null,
      phase: "submitting",
      error: null,
      reconcileError: null,
    };
    feedback = null;
    emit();

    try {
      const updated = await executeComplaintMutation(
        action,
        complaintId,
        actionInput,
        started.signal,
      );
      mutationCoordinator.finish(started.attemptId);
      if (started.signal.aborted || boundary.identity !== activeIdentity) return;

      batch(() => {
        pendingUncertain = clearPendingUncertain(
          pendingUncertain,
          activeIdentity,
          complaintId,
        );
        deps.onInvalidateCache?.(complaintId);
        detailState = {
          identity: activeIdentity,
          targetKey: complaintId,
          status: "ready",
          data: updated,
          error: null,
        };
        draftState = EMPTY_ADMIN_COMPLAINT_DRAFT;
        feedback = {
          tone: "success",
          message: formatMessage(vi.admin.complaints.live.feedback.updated, {
            id: updated.id,
            status: ADMIN_COMPLAINT_STATUS_META[updated.status].label,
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
        const entry: AdminComplaintPendingEntry = {
          key: complaintId,
          identity: activeIdentity,
          metadata,
          error: info,
          recordedAtMs: now(),
        };
        batch(() => {
          pendingUncertain = recordPendingUncertain(pendingUncertain, entry);
          deps.onInvalidateCache?.(complaintId);
          draftState = draftFromPendingEntry(entry);
          emit();
        });
        return;
      }

      if (isComplaintConflictCode(info.code)) {
        batch(() => {
          deps.onInvalidateCache?.(complaintId);
          draftState = EMPTY_ADMIN_COMPLAINT_DRAFT;
          feedback = {
            tone: "warning",
            message: formatMessage(
              vi.admin.complaints.live.feedback.conflictSynced,
              { message: getAdminErrorMessage(info) },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await Promise.all([
            detailLoader.selectAndLoad(activeIdentity, complaintId),
            listLoader.load(statusFilter, activeIdentity),
          ]);
        }
        return;
      }

      if (info.code === "COMPLAINT_NOT_FOUND") {
        batch(() => {
          pendingUncertain = clearPendingUncertain(
            pendingUncertain,
            activeIdentity,
            complaintId,
          );
          deps.onInvalidateCache?.(complaintId);
          detailState = {
            identity: activeIdentity,
            targetKey: complaintId,
            status: "not-found",
            data: null,
            error: info,
          };
          draftState = EMPTY_ADMIN_COMPLAINT_DRAFT;
          feedback = {
            tone: "error",
            message: formatMessage(
              vi.admin.complaints.live.feedback.notFoundSynced,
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
        complaintId,
        action,
        adminNote: rawNote,
        adminNoteTouched: noteTouched,
        validationError: null,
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
      !selectedComplaintId ||
      isCoolingDown()
    ) {
      return;
    }
    const activeIdentity = boundary.identity;
    const complaintId = selectedComplaintId;
    if (reconcileAttempt?.key === complaintId) return;

    const entry = getPendingUncertain(
      pendingUncertain,
      activeIdentity,
      complaintId,
    );
    if (!entry) return;

    const attempt = { identity: activeIdentity, key: complaintId };
    reconcileAttempt = attempt;
    const ownsAttempt = () =>
      reconcileAttempt === attempt &&
      boundary.identity === activeIdentity &&
      getPendingUncertain(pendingUncertain, activeIdentity, complaintId) ===
        entry;
    const ownsDetail = () =>
      ownsAttempt() && selectedComplaintId === complaintId;

    draftState = {
      ...draftFromPendingEntry(entry),
      phase: "reconciling",
      reconcileError: null,
    };
    emit();

    try {
      const serverComplaint = await deps.api.getAdminComplaint(complaintId);
      if (!ownsDetail()) return;

      const outcome = reconcileAdminStatusMutation(
        serverComplaint.status,
        entry.metadata.fromStatus,
        entry.metadata.targetStatus,
      );
      const actionLabel = ADMIN_COMPLAINT_ACTION_LABELS[entry.metadata.action];
      const statusLabel =
        ADMIN_COMPLAINT_STATUS_META[serverComplaint.status].label;

      const fb: AdminComplaintFeedback =
        outcome === "target-observed"
          ? {
              tone: "warning",
              message: formatMessage(
                vi.admin.complaints.live.feedback.reconcileTargetObserved,
                {
                  action: actionLabel,
                  id: complaintId,
                  status: statusLabel,
                },
              ),
            }
          : outcome === "source-observed"
            ? {
                tone: "warning",
                message: formatMessage(
                  vi.admin.complaints.live.feedback.reconcileSourceObserved,
                  {
                    action: actionLabel,
                    id: complaintId,
                    status: statusLabel,
                  },
                ),
              }
            : {
                tone: "warning",
                message: formatMessage(
                  vi.admin.complaints.live.feedback.reconcileOtherObserved,
                  { id: complaintId, status: statusLabel },
                ),
              };

      batch(() => {
        deps.onInvalidateCache?.(complaintId);
        detailState = {
          identity: activeIdentity,
          targetKey: complaintId,
          status: "ready",
          data: serverComplaint,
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

      const info = classifyAdminError(err, "get-complaint");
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

      if (info.code === "COMPLAINT_NOT_FOUND") {
        batch(() => {
          deps.onInvalidateCache?.(complaintId);
          detailState = {
            identity: activeIdentity,
            targetKey: complaintId,
            status: "not-found",
            data: null,
            error: info,
          };
          draftState = draftFromPendingEntry(entry);
          feedback = {
            tone: "error",
            message: formatMessage(
              vi.admin.complaints.live.feedback.reconcileNotFound,
              { id: complaintId },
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
    openComplaint,
    closeComplaint,
    retryDetail,
    beginAction,
    setAdminNote,
    cancelAction,
    submitAction,
    reconcileUnknown,
  };
}
