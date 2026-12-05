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
  type RoleSessionBoundaryDecision,
  type RoleSessionSnapshot,
} from "../../lib/auth/roleBoundary";
import {
  isValidCalendarDate,
  type ProviderApiErrorCode,
  type ProviderApiErrorInfo,
  type ProviderBooking,
  type ProviderBookingDetail,
  type ProviderBookingReasonInput,
  type ProviderBookingSlot,
} from "../provider-workspace/liveApi";
import {
  buildReasonPayload,
  evaluateBookingTimeNotice,
  formatBookingSlotRange,
  formatBookingTimestamp,
  formatCalendarDate,
  formatSlotTimeShort,
  formatVndAmount,
  isBookingConflictOrNotFoundCode,
  reconcileUnknownMutation,
} from "../provider-bookings/bookingLogic";
import {
  classifyStaffBookingError,
  type StaffBookingOperation,
} from "./liveApi";
import type {
  StaffBooking,
  StaffBookingAction,
  StaffBookingActionOption,
  StaffBookingDetail,
  StaffBookingDetailState,
  StaffBookingDraftState,
  StaffBookingFeedback,
  StaffBookingFilters,
  StaffBookingListState,
  StaffBookingReconcileOutcome,
  StaffBookingStatus,
  StaffBookingTimeNoticeKind,
  StaffForbiddenRoleState,
  StaffPendingMutationMetadata,
} from "./types";

export const STAFF_BOOKING_TIME_ZONE = "Asia/Ho_Chi_Minh";

export const STAFF_BOOKING_STATUS_ORDER: readonly StaffBookingStatus[] = [
  "PENDING_CONFIRMATION",
  "CONFIRMED",
  "COMPLETED",
  "CANCELLED",
  "REJECTED",
  "NO_SHOW",
] as const;

export const STAFF_STATUS_LABELS: Readonly<Record<StaffBookingStatus, string>> =
  {
    PENDING_CONFIRMATION: vi.staff.bookings.status.PENDING_CONFIRMATION,
    CONFIRMED: vi.staff.bookings.status.CONFIRMED,
    REJECTED: vi.staff.bookings.status.REJECTED,
    CANCELLED: vi.staff.bookings.status.CANCELLED,
    COMPLETED: vi.staff.bookings.status.COMPLETED,
    NO_SHOW: vi.staff.bookings.status.NO_SHOW,
  };

export const STAFF_ACTION_LABELS: Readonly<Record<StaffBookingAction, string>> =
  {
    confirm: vi.staff.bookings.actions.confirm,
    reject: vi.staff.bookings.actions.reject,
    complete: vi.staff.bookings.actions.complete,
    "no-show": vi.staff.bookings.actions["no-show"],
  };

export const STAFF_ACTION_TARGET_STATUS: Readonly<
  Record<StaffBookingAction, StaffBookingStatus>
> = {
  confirm: "CONFIRMED",
  reject: "REJECTED",
  complete: "COMPLETED",
  "no-show": "NO_SHOW",
};

export const STAFF_ACTION_SOURCE_STATUS: Readonly<
  Record<StaffBookingAction, StaffBookingStatus>
> = {
  confirm: "PENDING_CONFIRMATION",
  reject: "PENDING_CONFIRMATION",
  complete: "CONFIRMED",
  "no-show": "CONFIRMED",
};

export const DEFAULT_STAFF_FILTERS: StaffBookingFilters = {
  query: "",
  status: "all",
  fromDate: "",
  toDate: "",
};

export const EMPTY_STAFF_DRAFT: StaffBookingDraftState = {
  identity: null,
  bookingId: null,
  action: null,
  reason: "",
  openedAtMs: null,
  phase: "idle",
  error: null,
  reconcileError: null,
};

export {
  formatBookingSlotRange,
  formatBookingTimestamp,
  formatCalendarDate,
  formatSlotTimeShort,
  formatVndAmount,
};

export function validateStaffDateFilter(
  fromDate: string,
  toDate: string,
): string | null {
  if (fromDate && !isValidCalendarDate(fromDate)) {
    return vi.staff.bookings.toolbar.invalidDateRange;
  }
  if (toDate && !isValidCalendarDate(toDate)) {
    return vi.staff.bookings.toolbar.invalidDateRange;
  }
  if (fromDate && toDate && fromDate > toDate) {
    return vi.staff.bookings.toolbar.invalidDateRange;
  }
  return null;
}

export function filterStaffBookings(
  bookings: readonly StaffBooking[],
  filters: StaffBookingFilters,
): StaffBooking[] {
  const normalizedQuery = normalizeSearch(filters.query);
  const validFrom =
    filters.fromDate && isValidCalendarDate(filters.fromDate)
      ? filters.fromDate
      : null;
  const validTo =
    filters.toDate && isValidCalendarDate(filters.toDate)
      ? filters.toDate
      : null;
  const dateFilterValid = !validFrom || !validTo || validFrom <= validTo;

  return bookings.filter((booking) => {
    if (filters.status !== "all" && booking.status !== filters.status) {
      return false;
    }
    if (dateFilterValid) {
      if (validFrom && booking.slot.slotDate < validFrom) return false;
      if (validTo && booking.slot.slotDate > validTo) return false;
    }
    return matchesSearch(normalizedQuery, [
      booking.id,
      booking.customer.fullName,
      booking.pet.name,
      booking.service.name,
    ]);
  });
}

/**
 * Mirrors backend BookingsService for PROVIDER_STAFF:
 * - No staff/provider cancel endpoint exists.
 * - Staff cannot call GET /providers/me, so confirm is available on
 *   PENDING_CONFIRMATION and backend enforces BR-01 (403 PROVIDER_CONFIRM_FORBIDDEN).
 * - reject / complete / no-show stay available across all provider approval states
 *   and are never hard-locked by client clock (PA-StaffTiming PA1).
 */
export function getStaffBookingActions(
  booking: Pick<StaffBooking, "status">,
): StaffBookingActionOption[] {
  if (booking.status === "PENDING_CONFIRMATION") {
    return [
      {
        action: "confirm",
        targetStatus: "CONFIRMED",
        label: STAFF_ACTION_LABELS.confirm,
        hasReasonField: false,
      },
      {
        action: "reject",
        targetStatus: "REJECTED",
        label: STAFF_ACTION_LABELS.reject,
        hasReasonField: true,
      },
    ];
  }
  if (booking.status === "CONFIRMED") {
    return [
      {
        action: "complete",
        targetStatus: "COMPLETED",
        label: STAFF_ACTION_LABELS.complete,
        hasReasonField: false,
      },
      {
        action: "no-show",
        targetStatus: "NO_SHOW",
        label: STAFF_ACTION_LABELS["no-show"],
        hasReasonField: true,
      },
    ];
  }
  return [];
}

/**
 * Advisory time notice in Asia/Ho_Chi_Minh for complete/no-show (PA-StaffTiming PA1).
 * Never blocks submission so client clock skew cannot lock valid server transitions.
 */
export function evaluateStaffTimeNotice(
  slot: Pick<ProviderBookingSlot, "slotDate" | "startTime" | "endTime">,
  action: StaffBookingAction,
  nowMs: number,
): StaffBookingTimeNoticeKind {
  return evaluateBookingTimeNotice(slot, action, nowMs);
}

export function buildStaffReasonPayload(
  reason: string,
): ProviderBookingReasonInput {
  return buildReasonPayload(reason);
}

export function reconcileStaffUnknownMutation(
  serverStatus: StaffBookingStatus,
  action: StaffBookingAction,
): StaffBookingReconcileOutcome {
  return reconcileUnknownMutation(serverStatus, action);
}

export function isStaffConflictOrNotFoundCode(code: string): boolean {
  return isBookingConflictOrNotFoundCode(code);
}

const STAFF_ERROR_MESSAGES: Readonly<Record<ProviderApiErrorCode, string>> =
  vi.staff.workspace.errors;

export function getStaffErrorMessage(
  error: ProviderApiErrorInfo,
  cooldownSeconds = 0,
): string {
  const base =
    STAFF_ERROR_MESSAGES[error.code] ?? vi.staff.workspace.errors.UNKNOWN_ERROR;
  const waitSeconds =
    cooldownSeconds > 0
      ? cooldownSeconds
      : error.retryAfterSeconds && error.retryAfterSeconds > 0
        ? error.retryAfterSeconds
        : 0;
  if (
    waitSeconds > 0 &&
    (error.outcome === "rate-limited" || error.outcome === "session-busy")
  ) {
    return `${base} ${formatMessage(vi.staff.workspace.errors.retryAfterWait, {
      seconds: waitSeconds,
    })}`;
  }
  return base;
}

export function draftFromPendingUncertain(
  entry: PendingUncertainEntry<
    StaffPendingMutationMetadata,
    ProviderApiErrorInfo
  >,
): StaffBookingDraftState {
  return {
    identity: entry.identity,
    bookingId: entry.metadata.bookingId,
    action: entry.metadata.action,
    reason: entry.metadata.reason,
    openedAtMs: entry.metadata.openedAtMs,
    phase: "unknown",
    error: entry.error,
    reconcileError: null,
  };
}

export function createAbortedMutationFallbackError(): ProviderApiErrorInfo {
  return {
    code: "NETWORK_ERROR",
    category: "uncertain",
    outcome: "unknown",
    status: null,
    retryAfterSeconds: null,
    shouldReconcile: true,
  };
}

export type StaffForbiddenRoleGuard = Readonly<{
  getState: () => StaffForbiddenRoleState;
  trigger: (
    identity: string,
    runBootstrap: () => Promise<unknown>,
  ) => Promise<"triggered" | "ignored">;
  syncBoundary: (
    decision: Pick<
      RoleSessionBoundaryDecision,
      "mode" | "identity" | "resetPrivateState"
    >,
  ) => void;
  resetForManualRetry: () => void;
}>;

/**
 * Guards 403 FORBIDDEN_ROLE recovery so bootstrap() is invoked at most once
 * per check cycle. If bootstrap() resolves while session still reports
 * PROVIDER_STAFF on the same identity, stops in "stuck" (manual recheck only)
 * to guarantee zero infinite GET -> 403 -> bootstrap() loops.
 */
export function createStaffForbiddenRoleGuard(
  onStateChange?: (next: StaffForbiddenRoleState) => void,
): StaffForbiddenRoleGuard {
  let state: StaffForbiddenRoleState = "none";
  let guardedIdentity: string | null = null;
  let epoch = 0;

  function setState(next: StaffForbiddenRoleState) {
    if (state === next) return;
    state = next;
    onStateChange?.(next);
  }

  async function trigger(
    identity: string,
    runBootstrap: () => Promise<unknown>,
  ): Promise<"triggered" | "ignored"> {
    if (!identity) return "ignored";
    if (state !== "none" && guardedIdentity === identity) {
      return "ignored";
    }
    const callEpoch = ++epoch;
    guardedIdentity = identity;
    setState("syncing");
    try {
      await runBootstrap();
    } catch {
      // Bootstrap handles its own error state; keep guard safe below.
    }
    if (
      epoch === callEpoch &&
      guardedIdentity === identity &&
      state === "syncing"
    ) {
      setState("stuck");
    }
    return "triggered";
  }

  function syncBoundary(
    decision: Pick<
      RoleSessionBoundaryDecision,
      "mode" | "identity" | "resetPrivateState"
    >,
  ): void {
    const identityChanged =
      guardedIdentity !== null && decision.identity !== guardedIdentity;
    if (
      decision.resetPrivateState ||
      identityChanged ||
      decision.mode === "wrong-role" ||
      decision.mode === "unauthenticated" ||
      decision.mode === "session-pending"
    ) {
      epoch++;
      guardedIdentity = null;
      setState("none");
    }
  }

  function resetForManualRetry(): void {
    epoch++;
    guardedIdentity = null;
    setState("none");
  }

  return {
    getState: () => state,
    trigger,
    syncBoundary,
    resetForManualRetry,
  };
}

const STAFF_LIST_TARGET_KEY = "staff-bookings-list";

const INITIAL_BOUNDARY: RoleSessionBoundaryDecision = {
  mode: "session-pending",
  requiredRole: "PROVIDER_STAFF",
  identity: null,
  canFetch: false,
  hidePrivateData: true,
  lockActions: true,
  resetPrivateState: false,
  closeDialog: true,
};

export type StaffBookingsControllerApi = Readonly<{
  listStaffBookings: (options?: {
    signal?: AbortSignal;
  }) => Promise<ProviderBooking[]>;
  getStaffBookingDetail: (
    bookingId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<ProviderBookingDetail>;
  confirmStaffBooking: (
    bookingId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<ProviderBooking>;
  rejectStaffBooking: (
    bookingId: string,
    input?: ProviderBookingReasonInput,
    options?: { signal?: AbortSignal },
  ) => Promise<ProviderBooking>;
  completeStaffBooking: (
    bookingId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<ProviderBooking>;
  noShowStaffBooking: (
    bookingId: string,
    input?: ProviderBookingReasonInput,
    options?: { signal?: AbortSignal },
  ) => Promise<ProviderBooking>;
}>;

export type StaffBookingsControllerSnapshot = Readonly<{
  boundary: RoleSessionBoundaryDecision;
  listState: StaffBookingListState;
  detailState: StaffBookingDetailState;
  selectedBookingId: string | null;
  draftState: StaffBookingDraftState;
  pendingUncertain: PendingUncertainMap<
    StaffPendingMutationMetadata,
    ProviderApiErrorInfo
  >;
  feedback: StaffBookingFeedback | null;
  associationRequired: boolean;
  forbiddenRoleState: StaffForbiddenRoleState;
  confirmForbiddenBookingId: string | null;
  cooldownUntilMs: number;
  cooldownSetAtMs: number;
}>;

export type StaffBookingsControllerDeps = Readonly<{
  api: StaffBookingsControllerApi;
  runBootstrap: () => Promise<unknown>;
  onInvalidateCache?: () => void;
  getLiveSessionSnapshot?: () => RoleSessionSnapshot;
  now?: () => number;
}>;

export type StaffBookingsController = Readonly<{
  getSnapshot: () => StaffBookingsControllerSnapshot;
  subscribe: (listener: () => void) => () => void;
  syncBoundary: (sessionSnapshot: RoleSessionSnapshot) => void;
  interruptForHide: () => void;
  reloadList: () => Promise<void>;
  recheckAssociation: () => Promise<void>;
  recheckAfterForbiddenRole: () => Promise<void>;
  openBooking: (bookingId: string) => void;
  closeBooking: () => void;
  retryDetail: () => Promise<void>;
  beginAction: (action: StaffBookingAction) => void;
  cancelAction: () => void;
  setDraftReason: (reason: string) => void;
  submitAction: (action: StaffBookingAction, reason: string) => Promise<void>;
  reconcileUnknown: () => Promise<void>;
}>;

function actionToOperation(action: StaffBookingAction): StaffBookingOperation {
  switch (action) {
    case "confirm":
      return "confirm-booking";
    case "reject":
      return "reject-booking";
    case "complete":
      return "complete-booking";
    case "no-show":
      return "no-show-booking";
  }
}

/**
 * R1/R2/R3 stateful coordinator for /staff/bookings:
 * - Coordinates list & detail loaders (real AbortController, exits orphaned
 *   "loading" and auto-reloads after same-identity 503 hide).
 * - Coordinates single-flight mutations via createMutationSubmissionCoordinator
 *   and preserves PendingUncertainMap across dialog closes, same-identity 503
 *   hides, and 403 STAFF_ASSOCIATION_REQUIRED.
 * - Handles 403 FORBIDDEN_ROLE by purging private state/cache and calling
 *   bootstrap() at most once (zero infinite loop if role stays PROVIDER_STAFF).
 * - Handles 403 PROVIDER_CONFIRM_FORBIDDEN (BR-01), 409 conflicts, and
 *   404 BOOKING_NOT_FOUND (VT-05) by re-syncing both detail and list.
 */
export function createStaffBookingsController(
  deps: StaffBookingsControllerDeps,
): StaffBookingsController {
  const now = deps.now ?? (() => Date.now());
  const listeners = new Set<() => void>();

  let previousIdentity: string | null = null;
  let boundary: RoleSessionBoundaryDecision = INITIAL_BOUNDARY;
  let listState: StaffBookingListState = createEmptyRoleResourceState();
  let detailState: StaffBookingDetailState = createEmptyRoleResourceState();
  let selectedBookingId: string | null = null;
  let draftState: StaffBookingDraftState = EMPTY_STAFF_DRAFT;
  let pendingUncertain: PendingUncertainMap<
    StaffPendingMutationMetadata,
    ProviderApiErrorInfo
  > = createEmptyPendingUncertainMap();
  let feedback: StaffBookingFeedback | null = null;
  let associationRequired = false;
  let forbiddenRoleState: StaffForbiddenRoleState = "none";
  let confirmForbiddenBookingId: string | null = null;
  let cooldownUntilMs = 0;
  let cooldownSetAtMs = 0;
  let reconcilingBookingId: string | null = null;
  let suppressEmitDepth = 0;
  let dirtyDuringSuppress = false;

  let cachedSnapshot: StaffBookingsControllerSnapshot = buildSnapshot();

  function buildSnapshot(): StaffBookingsControllerSnapshot {
    return {
      boundary,
      listState,
      detailState,
      selectedBookingId,
      draftState,
      pendingUncertain,
      feedback,
      associationRequired,
      forbiddenRoleState,
      confirmForbiddenBookingId,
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

  function applyCooldown(info: ProviderApiErrorInfo) {
    if (info.retryAfterSeconds && info.retryAfterSeconds > 0) {
      const current = now();
      const nextUntil = current + info.retryAfterSeconds * 1000;
      if (nextUntil > cooldownUntilMs) {
        cooldownSetAtMs = current;
        cooldownUntilMs = nextUntil;
      }
    }
  }

  function isEffectiveCanFetch(
    decision: RoleSessionBoundaryDecision = boundary,
  ): boolean {
    return (
      decision.canFetch &&
      !associationRequired &&
      forbiddenRoleGuard.getState() === "none"
    );
  }

  const forbiddenRoleGuard = createStaffForbiddenRoleGuard((next) => {
    forbiddenRoleState = next;
    emit();
  });

  const mutationCoordinator = createMutationSubmissionCoordinator<
    StaffPendingMutationMetadata,
    ProviderApiErrorInfo
  >();

  function handleStaffAssociationRequired() {
    batch(() => {
      associationRequired = true;
      selectedBookingId = null;
      reconcilingBookingId = null;
      draftState = EMPTY_STAFF_DRAFT;
      feedback = null;
      confirmForbiddenBookingId = null;
      // R3: clear stale list/detail while PRESERVING pendingUncertain intact.
      listLoader.clearTarget();
      detailLoader.clearTarget();
      syncLoaders(false);
      emit();
    });
  }

  function purgeAllPrivateState() {
    batch(() => {
      selectedBookingId = null;
      reconcilingBookingId = null;
      draftState = EMPTY_STAFF_DRAFT;
      pendingUncertain = mutationCoordinator.abortAndPurge();
      feedback = null;
      associationRequired = false;
      confirmForbiddenBookingId = null;
      cooldownUntilMs = 0;
      cooldownSetAtMs = 0;
      listLoader.resetPrivate();
      detailLoader.resetPrivate();
      deps.onInvalidateCache?.();
      emit();
    });
  }

  function handleForbiddenRole(identity: string | null) {
    const targetIdentity = identity ?? boundary.identity;
    purgeAllPrivateState();
    if (targetIdentity) {
      void forbiddenRoleGuard.trigger(targetIdentity, deps.runBootstrap);
    }
  }

  function handleResourceError(info: ProviderApiErrorInfo) {
    applyCooldown(info);
    if (info.code === "STAFF_ASSOCIATION_REQUIRED") {
      handleStaffAssociationRequired();
      return;
    }
    if (info.code === "FORBIDDEN_ROLE") {
      handleForbiddenRole(boundary.identity);
    }
  }

  const listLoader = createRoleResourceLoader<
    readonly StaffBooking[],
    ProviderApiErrorInfo
  >({
    fetchResource: (_targetKey, { signal }) =>
      deps.api.listStaffBookings({ signal }),
    classifyError: (err) => classifyStaffBookingError(err, "list-bookings"),
    isSessionEnded: (info) => info.outcome === "session-ended",
    onStateChange: (next) => {
      listState = next;
      emit();
    },
    onLoaded: () => {
      if (associationRequired) {
        associationRequired = false;
        emit();
      }
    },
    onErrorInfo: handleResourceError,
  });

  const detailLoader = createRoleResourceLoader<
    StaffBookingDetail,
    ProviderApiErrorInfo
  >({
    fetchResource: (bookingId, { signal }) =>
      deps.api.getStaffBookingDetail(bookingId, { signal }),
    classifyError: (err) => classifyStaffBookingError(err, "get-booking"),
    isSessionEnded: (info) => info.outcome === "session-ended",
    isNotFound: (info) => info.code === "BOOKING_NOT_FOUND",
    onStateChange: (next) => {
      detailState = next;
      emit();
    },
    onErrorInfo: handleResourceError,
  });

  function syncLoaders(autoLoadList: boolean) {
    const loaderDecision = {
      identity: boundary.identity,
      canFetch: isEffectiveCanFetch(),
      resetPrivateState: boundary.resetPrivateState,
    };
    void listLoader.syncBoundary({
      decision: loaderDecision,
      targetKey: STAFF_LIST_TARGET_KEY,
      autoLoadWhenIdle: autoLoadList,
    });
    void detailLoader.syncBoundary({
      decision: loaderDecision,
      targetKey: selectedBookingId,
      autoLoadWhenIdle: false,
    });
  }

  function abortInFlightMutationAndReconcileForHide(
    liveIdentity: string | null,
  ) {
    batch(() => {
      if (mutationCoordinator.isBusy()) {
        const recovered = mutationCoordinator.abortForHide(
          liveIdentity,
          createAbortedMutationFallbackError(),
          pendingUncertain,
          now(),
        );
        pendingUncertain = recovered.map;
        if (recovered.promoted && recovered.entry) {
          draftState = draftFromPendingUncertain(recovered.entry);
        } else if (liveIdentity === null) {
          draftState = EMPTY_STAFF_DRAFT;
        }
        emit();
      }
      if (reconcilingBookingId !== null) {
        reconcilingBookingId = null;
        if (
          liveIdentity !== null &&
          draftState.identity === liveIdentity &&
          draftState.phase === "reconciling"
        ) {
          draftState = {
            ...draftState,
            phase: "unknown",
            reconcileError: null,
          };
          emit();
        } else if (liveIdentity === null) {
          draftState = EMPTY_STAFF_DRAFT;
          emit();
        }
      }
    });
  }

  function syncBoundary(sessionSnapshot: RoleSessionSnapshot) {
    batch(() => {
      const decision = evaluateRoleSessionBoundary(
        "PROVIDER_STAFF",
        previousIdentity,
        sessionSnapshot,
      );
      boundary = decision;

      if (decision.resetPrivateState) {
        previousIdentity = decision.identity;
        forbiddenRoleGuard.syncBoundary(decision);
        purgeAllPrivateState();
        if (decision.mode === "authorized" && decision.identity !== null) {
          // Direct identity switch Staff A -> Staff B: load Staff B immediately.
          syncLoaders(true);
        }
        emit();
        return;
      }

      if (decision.mode === "authorized" && decision.identity !== null) {
        previousIdentity = decision.identity;
      }

      forbiddenRoleGuard.syncBoundary(decision);
      pendingUncertain = syncPendingUncertainWithBoundary(
        pendingUncertain,
        decision,
      );

      if (!isEffectiveCanFetch(decision)) {
        abortInFlightMutationAndReconcileForHide(decision.identity);
      }

      syncLoaders(true);
      emit();
    });
  }

  function interruptForHide() {
    const liveDecision = deps.getLiveSessionSnapshot
      ? evaluateRoleSessionBoundary(
          "PROVIDER_STAFF",
          previousIdentity,
          deps.getLiveSessionSnapshot(),
        )
      : boundary;

    if (liveDecision.resetPrivateState || liveDecision.identity === null) {
      purgeAllPrivateState();
      return;
    }

    batch(() => {
      listLoader.interruptForHide();
      detailLoader.interruptForHide();
      abortInFlightMutationAndReconcileForHide(liveDecision.identity);
    });
  }

  async function reloadList() {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    await listLoader.load(STAFF_LIST_TARGET_KEY, boundary.identity);
  }

  async function recheckAssociation() {
    if (
      !boundary.canFetch ||
      !boundary.identity ||
      isCoolingDown() ||
      forbiddenRoleGuard.getState() !== "none"
    ) {
      return;
    }
    batch(() => {
      associationRequired = false;
      feedback = null;
      syncLoaders(false);
      emit();
    });
    await listLoader.load(STAFF_LIST_TARGET_KEY, boundary.identity);
  }

  async function recheckAfterForbiddenRole() {
    if (!boundary.canFetch || !boundary.identity || isCoolingDown()) return;
    batch(() => {
      forbiddenRoleGuard.resetForManualRetry();
      associationRequired = false;
      feedback = null;
      syncLoaders(false);
      emit();
    });
    await listLoader.load(STAFF_LIST_TARGET_KEY, boundary.identity);
  }

  function openBooking(bookingId: string) {
    if (!isEffectiveCanFetch() || !boundary.identity) return;
    if (mutationCoordinator.isBusy() || reconcilingBookingId !== null) return;
    const identity = boundary.identity;
    const pendingEntry = getPendingUncertain(
      pendingUncertain,
      identity,
      bookingId,
    );
    batch(() => {
      selectedBookingId = bookingId;
      feedback = null;
      draftState = pendingEntry
        ? draftFromPendingUncertain(pendingEntry)
        : EMPTY_STAFF_DRAFT;
      emit();
    });
    void detailLoader.selectAndLoad(identity, bookingId);
  }

  function closeBooking() {
    if (mutationCoordinator.isBusy() || reconcilingBookingId !== null) return;
    batch(() => {
      selectedBookingId = null;
      feedback = null;
      draftState = EMPTY_STAFF_DRAFT;
      // R2: closing <StaffDialog> clears active selection/detail only,
      // preserving PendingUncertainMap bound to identity.
      detailLoader.clearTarget();
      emit();
    });
  }

  async function retryDetail() {
    if (
      !selectedBookingId ||
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      isCoolingDown()
    ) {
      return;
    }
    await detailLoader.load(selectedBookingId, boundary.identity);
  }

  function beginAction(action: StaffBookingAction) {
    if (
      !selectedBookingId ||
      !boundary.identity ||
      !isEffectiveCanFetch() ||
      mutationCoordinator.isBusy() ||
      reconcilingBookingId !== null
    ) {
      return;
    }
    const existing = getPendingUncertain(
      pendingUncertain,
      boundary.identity,
      selectedBookingId,
    );
    if (existing) {
      draftState = draftFromPendingUncertain(existing);
      emit();
      return;
    }
    batch(() => {
      feedback = null;
      draftState = {
        identity: boundary.identity,
        bookingId: selectedBookingId,
        action,
        reason: "",
        openedAtMs: now(),
        phase: "confirming",
        error: null,
        reconcileError: null,
      };
      emit();
    });
  }

  function cancelAction() {
    if (mutationCoordinator.isBusy() || reconcilingBookingId !== null) return;
    if (draftState.phase === "unknown") return;
    draftState = EMPTY_STAFF_DRAFT;
    emit();
  }

  function setDraftReason(reason: string) {
    if (
      draftState.phase === "submitting" ||
      draftState.phase === "reconciling" ||
      draftState.phase === "unknown"
    ) {
      return;
    }
    if (draftState.reason === reason) return;
    draftState = {
      ...draftState,
      reason,
      error: null,
    };
    emit();
  }

  async function executeBookingMutation(
    bookingId: string,
    action: StaffBookingAction,
    reason: string,
    signal: AbortSignal,
  ): Promise<ProviderBooking> {
    switch (action) {
      case "confirm":
        return deps.api.confirmStaffBooking(bookingId, { signal });
      case "reject":
        return deps.api.rejectStaffBooking(
          bookingId,
          buildStaffReasonPayload(reason),
          { signal },
        );
      case "complete":
        return deps.api.completeStaffBooking(bookingId, { signal });
      case "no-show":
        return deps.api.noShowStaffBooking(
          bookingId,
          buildStaffReasonPayload(reason),
          { signal },
        );
    }
  }

  async function submitAction(action: StaffBookingAction, reason: string) {
    const identity = boundary.identity;
    const bookingId = selectedBookingId;
    if (
      !identity ||
      !bookingId ||
      !isEffectiveCanFetch() ||
      isCoolingDown() ||
      reconcilingBookingId !== null
    ) {
      return;
    }
    if (getPendingUncertain(pendingUncertain, identity, bookingId)) {
      return;
    }

    const openedAtMs = draftState.openedAtMs ?? now();
    const attempt = mutationCoordinator.begin(identity, bookingId, {
      bookingId,
      action,
      reason,
      openedAtMs,
    });
    if (!attempt.ok) return;

    batch(() => {
      feedback = null;
      draftState = {
        identity,
        bookingId,
        action,
        reason,
        openedAtMs,
        phase: "submitting",
        error: null,
        reconcileError: null,
      };
      emit();
    });

    try {
      const updated = await executeBookingMutation(
        bookingId,
        action,
        reason,
        attempt.signal,
      );
      if (attempt.signal.aborted || boundary.identity !== identity) {
        return;
      }
      mutationCoordinator.finish(attempt.attemptId);
      batch(() => {
        pendingUncertain = clearPendingUncertain(
          pendingUncertain,
          identity,
          bookingId,
        );
        draftState = EMPTY_STAFF_DRAFT;
        if (confirmForbiddenBookingId === bookingId) {
          confirmForbiddenBookingId = null;
        }
        feedback = {
          bookingId,
          tone: "success",
          message: formatMessage(vi.staff.bookings.feedback.statusUpdated, {
            bookingId,
            status: STAFF_STATUS_LABELS[updated.status],
          }),
        };
        emit();
      });
      await Promise.all([
        detailLoader.load(bookingId, identity),
        listLoader.load(STAFF_LIST_TARGET_KEY, identity),
      ]);
    } catch (error) {
      if (
        isRequestCancelled(error) ||
        attempt.signal.aborted ||
        boundary.identity !== identity
      ) {
        mutationCoordinator.finish(attempt.attemptId);
        return;
      }

      mutationCoordinator.finish(attempt.attemptId);
      const info = classifyStaffBookingError(error, actionToOperation(action));
      applyCooldown(info);

      if (info.outcome === "session-ended") {
        purgeAllPrivateState();
        return;
      }
      if (info.code === "FORBIDDEN_ROLE") {
        handleForbiddenRole(identity);
        return;
      }
      if (info.code === "STAFF_ASSOCIATION_REQUIRED") {
        handleStaffAssociationRequired();
        return;
      }
      if (info.outcome === "unknown") {
        const entry: PendingUncertainEntry<
          StaffPendingMutationMetadata,
          ProviderApiErrorInfo
        > = {
          key: bookingId,
          identity,
          metadata: { bookingId, action, reason, openedAtMs },
          error: info,
          recordedAtMs: now(),
        };
        batch(() => {
          pendingUncertain = recordPendingUncertain(pendingUncertain, entry);
          draftState = draftFromPendingUncertain(entry);
          emit();
        });
        return;
      }
      if (info.code === "PROVIDER_CONFIRM_FORBIDDEN") {
        batch(() => {
          confirmForbiddenBookingId = bookingId;
          draftState = EMPTY_STAFF_DRAFT;
          feedback = {
            bookingId,
            tone: "warning",
            message: formatMessage(
              vi.staff.bookings.feedback.confirmForbiddenSynced,
              {
                message: getStaffErrorMessage(info),
              },
            ),
          };
          emit();
        });
        await Promise.all([
          detailLoader.load(bookingId, identity),
          listLoader.load(STAFF_LIST_TARGET_KEY, identity),
        ]);
        return;
      }
      if (isStaffConflictOrNotFoundCode(info.code)) {
        batch(() => {
          draftState = EMPTY_STAFF_DRAFT;
          feedback = {
            bookingId,
            tone: "warning",
            message: formatMessage(vi.staff.bookings.feedback.conflictSynced, {
              message: getStaffErrorMessage(info),
            }),
          };
          emit();
        });
        await Promise.all([
          detailLoader.load(bookingId, identity),
          listLoader.load(STAFF_LIST_TARGET_KEY, identity),
        ]);
        return;
      }

      draftState = {
        identity,
        bookingId,
        action,
        reason,
        openedAtMs,
        phase: "confirming",
        error: info,
        reconcileError: null,
      };
      emit();
    }
  }

  async function reconcileUnknown() {
    const identity = boundary.identity;
    const bookingId = selectedBookingId;
    if (
      !identity ||
      !bookingId ||
      !isEffectiveCanFetch() ||
      isCoolingDown() ||
      mutationCoordinator.isBusy() ||
      reconcilingBookingId !== null
    ) {
      return;
    }
    const pendingEntry = getPendingUncertain(
      pendingUncertain,
      identity,
      bookingId,
    );
    if (!pendingEntry) return;

    const { action, reason, openedAtMs } = pendingEntry.metadata;
    reconcilingBookingId = bookingId;
    batch(() => {
      feedback = null;
      draftState = {
        identity,
        bookingId,
        action,
        reason,
        openedAtMs,
        phase: "reconciling",
        error: pendingEntry.error,
        reconcileError: null,
      };
      emit();
    });

    const result = await detailLoader.load(bookingId, identity);

    if (reconcilingBookingId !== bookingId || boundary.identity !== identity) {
      return;
    }
    reconcilingBookingId = null;

    if (!result.ok) {
      if (result.aborted) {
        draftState = {
          ...draftState,
          phase: "unknown",
          reconcileError: null,
        };
        emit();
        return;
      }
      if (result.notFound) {
        batch(() => {
          pendingUncertain = clearPendingUncertain(
            pendingUncertain,
            identity,
            bookingId,
          );
          draftState = EMPTY_STAFF_DRAFT;
          feedback = {
            bookingId,
            tone: "warning",
            message: formatMessage(vi.staff.bookings.unknown.notFound, {
              bookingId,
            }),
          };
          emit();
        });
        void listLoader.load(STAFF_LIST_TARGET_KEY, identity);
        return;
      }
      if (
        result.error.outcome === "session-ended" ||
        result.error.code === "FORBIDDEN_ROLE" ||
        result.error.code === "STAFF_ASSOCIATION_REQUIRED"
      ) {
        // Already handled in detailLoader's onErrorInfo (purged for 401/FORBIDDEN_ROLE,
        // preserved pendingUncertain for STAFF_ASSOCIATION_REQUIRED).
        return;
      }
      // Network/5xx/429 error during reconcile: keep pendingUncertain intact.
      draftState = {
        ...draftState,
        phase: "unknown",
        reconcileError: result.error,
      };
      emit();
      return;
    }

    const detail = result.data;
    const outcome = reconcileStaffUnknownMutation(detail.status, action);
    batch(() => {
      if (outcome === "applied") {
        pendingUncertain = clearPendingUncertain(
          pendingUncertain,
          identity,
          bookingId,
        );
        draftState = EMPTY_STAFF_DRAFT;
        feedback = {
          bookingId,
          tone: "success",
          message: formatMessage(vi.staff.bookings.unknown.applied, {
            bookingId,
            status: STAFF_STATUS_LABELS[detail.status],
          }),
        };
      } else if (outcome === "source-observed") {
        // Observation GET seeing source status under MVCC never proves the earlier
        // mutation failed or rolled back; keep pendingUncertain & phase="unknown" locked.
        draftState = draftFromPendingUncertain(pendingEntry);
        feedback = {
          bookingId,
          tone: "warning",
          message: formatMessage(vi.staff.bookings.unknown.sourceObserved, {
            bookingId,
            status: STAFF_STATUS_LABELS[detail.status],
          }),
        };
      } else {
        pendingUncertain = clearPendingUncertain(
          pendingUncertain,
          identity,
          bookingId,
        );
        draftState = EMPTY_STAFF_DRAFT;
        feedback = {
          bookingId,
          tone: "warning",
          message: formatMessage(vi.staff.bookings.unknown.changedElsewhere, {
            bookingId,
            status: STAFF_STATUS_LABELS[detail.status],
          }),
        };
      }
      emit();
    });
    void listLoader.load(STAFF_LIST_TARGET_KEY, identity);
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
    reloadList,
    recheckAssociation,
    recheckAfterForbiddenRole,
    openBooking,
    closeBooking,
    retryDetail,
    beginAction,
    cancelAction,
    setDraftReason,
    submitAction,
    reconcileUnknown,
  };
}
