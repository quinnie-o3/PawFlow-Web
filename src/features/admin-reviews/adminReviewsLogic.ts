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
  reconcileAdminReviewVisibility,
  type AdminApiErrorCode,
  type AdminApiErrorInfo,
  type AdminReview,
  type AdminWorkspaceOperation,
} from "../admin-workspace/liveApi";
import {
  ADMIN_REVIEW_VISIBILITY_META,
  createAbortedAdminMutationError,
  createAdminForbiddenRoleGuard,
  INITIAL_ADMIN_BOUNDARY,
  type AdminForbiddenRoleState,
} from "../admin-workspace/adminLiveCommon";

export type AdminReviewVisibilityFilter = "all" | "visible" | "hidden";

export type AdminReviewAction = "hide" | "restore";

export type AdminReviewActionOption = Readonly<{
  action: AdminReviewAction;
  fromVisible: boolean;
  targetVisible: boolean;
  label: string;
  confirmText: string;
  tone: "primary" | "danger";
}>;

export const ADMIN_REVIEW_VISIBILITY_FILTERS: readonly AdminReviewVisibilityFilter[] =
  ["all", "visible", "hidden"] as const;

export const ADMIN_REVIEW_ACTION_LABELS: Readonly<
  Record<AdminReviewAction, string>
> = {
  hide: vi.admin.reviews.live.actions.hide,
  restore: vi.admin.reviews.live.actions.restore,
};

export function getAdminReviewActions(
  isVisible: boolean,
): readonly AdminReviewActionOption[] {
  const actions = vi.admin.reviews.live.actions;
  if (isVisible) {
    return [
      {
        action: "hide",
        fromVisible: true,
        targetVisible: false,
        label: actions.hide,
        confirmText: actions.confirmHide,
        tone: "danger",
      },
    ];
  }
  return [
    {
      action: "restore",
      fromVisible: false,
      targetVisible: true,
      label: actions.restore,
      confirmText: actions.confirmRestore,
      tone: "primary",
    },
  ];
}

export function filterAdminReviews(
  reviews: readonly AdminReview[],
  visibilityFilter: AdminReviewVisibilityFilter,
  query: string,
  lookups?: Readonly<{
    providerNames?: ReadonlyMap<string, string>;
    userNames?: ReadonlyMap<string, string>;
  }>,
): AdminReview[] {
  const byVisibility =
    visibilityFilter === "all"
      ? reviews
      : visibilityFilter === "visible"
        ? reviews.filter((review) => review.isVisible)
        : reviews.filter((review) => !review.isVisible);

  const normalized = normalizeSearch(query);
  if (!normalized) return [...byVisibility];
  return byVisibility.filter((review) =>
    matchesSearch(normalized, [
      review.id,
      `#${review.id}`,
      review.bookingId,
      `#${review.bookingId}`,
      review.booking.providerId,
      `#${review.booking.providerId}`,
      lookups?.providerNames?.get(review.booking.providerId) ?? "",
      review.booking.customerId,
      `#${review.booking.customerId}`,
      lookups?.userNames?.get(review.booking.customerId) ?? "",
      review.booking.serviceId,
      `#${review.booking.serviceId}`,
      review.comment ?? "",
      review.providerResponse ?? "",
      review.respondedBy?.fullName ?? "",
    ]),
  );
}

export function isReviewConflictCode(code: AdminApiErrorCode): boolean {
  return (
    code === "REVIEW_ALREADY_HIDDEN" ||
    code === "REVIEW_ALREADY_VISIBLE" ||
    code === "CONFLICT"
  );
}

export type AdminReviewListState = RoleResourceState<
  readonly AdminReview[],
  AdminApiErrorInfo
>;

export type AdminReviewDetailState = RoleResourceState<
  AdminReview,
  AdminApiErrorInfo
>;

export type AdminReviewPendingMetadata = Readonly<{
  reviewId: string;
  action: AdminReviewAction;
  fromVisible: boolean;
  targetVisible: boolean;
}>;

export type AdminReviewPendingEntry = PendingUncertainEntry<
  AdminReviewPendingMetadata,
  AdminApiErrorInfo
>;

export type AdminReviewDraftPhase =
  | "idle"
  | "confirming"
  | "submitting"
  | "unknown"
  | "reconciling";

export type AdminReviewDraftState = Readonly<{
  identity: string | null;
  reviewId: string | null;
  action: AdminReviewAction | null;
  phase: AdminReviewDraftPhase;
  error: AdminApiErrorInfo | null;
  reconcileError: AdminApiErrorInfo | null;
}>;

export type AdminReviewFeedback = Readonly<{
  tone: "success" | "warning" | "error";
  message: string;
}>;

export const EMPTY_ADMIN_REVIEW_DRAFT: AdminReviewDraftState = {
  identity: null,
  reviewId: null,
  action: null,
  phase: "idle",
  error: null,
  reconcileError: null,
};

export type AdminReviewsControllerApi = Readonly<{
  listAdminReviews: (options?: {
    signal?: AbortSignal;
  }) => Promise<AdminReview[]>;
  getAdminReview: (
    reviewId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminReview>;
  hideAdminReview: (
    reviewId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminReview>;
  restoreAdminReview: (
    reviewId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminReview>;
}>;

export type AdminReviewsControllerSnapshot = Readonly<{
  boundary: RoleSessionBoundaryDecision;
  forbiddenRoleState: AdminForbiddenRoleState;
  visibilityFilter: AdminReviewVisibilityFilter;
  listState: AdminReviewListState;
  detailState: AdminReviewDetailState;
  selectedReviewId: string | null;
  draftState: AdminReviewDraftState;
  pendingUncertain: PendingUncertainMap<
    AdminReviewPendingMetadata,
    AdminApiErrorInfo
  >;
  feedback: AdminReviewFeedback | null;
  cooldownUntilMs: number;
  cooldownSetAtMs: number;
}>;

export type AdminReviewsControllerDeps = Readonly<{
  api: AdminReviewsControllerApi;
  runBootstrap: () => Promise<unknown>;
  onInvalidateCache?: (reviewId?: string) => void;
  getLiveSessionSnapshot?: () => RoleSessionSnapshot;
  now?: () => number;
}>;

export type AdminReviewsController = Readonly<{
  getSnapshot: () => AdminReviewsControllerSnapshot;
  subscribe: (listener: () => void) => () => void;
  syncBoundary: (sessionSnapshot: RoleSessionSnapshot) => void;
  interruptForHide: () => void;
  setVisibilityFilter: (next: AdminReviewVisibilityFilter) => void;
  reloadList: () => Promise<void>;
  recheckAfterForbiddenRole: () => Promise<void>;
  openReview: (reviewId: string) => void;
  closeReview: () => void;
  retryDetail: () => Promise<void>;
  beginAction: (action: AdminReviewAction) => void;
  cancelAction: () => void;
  submitAction: (action: AdminReviewAction) => Promise<void>;
  reconcileUnknown: () => Promise<void>;
}>;

const LIST_TARGET_KEY = "all";

function actionToOperation(
  action: AdminReviewAction,
): AdminWorkspaceOperation {
  return action === "hide" ? "hide-review" : "restore-review";
}

function draftFromPendingEntry(
  entry: AdminReviewPendingEntry,
): AdminReviewDraftState {
  return {
    identity: entry.identity,
    reviewId: entry.metadata.reviewId,
    action: entry.metadata.action,
    phase: "unknown",
    error: entry.error,
    reconcileError: null,
  };
}

function visibilityLabel(isVisible: boolean): string {
  return isVisible
    ? ADMIN_REVIEW_VISIBILITY_META.visible.label
    : ADMIN_REVIEW_VISIBILITY_META.hidden.label;
}

export function createAdminReviewsController(
  deps: AdminReviewsControllerDeps,
): AdminReviewsController {
  const now = deps.now ?? (() => Date.now());
  const listeners = new Set<() => void>();

  let previousIdentity: string | null = null;
  let boundary: RoleSessionBoundaryDecision = INITIAL_ADMIN_BOUNDARY;
  let forbiddenRoleState: AdminForbiddenRoleState = "none";
  let visibilityFilter: AdminReviewVisibilityFilter = "all";
  let listState: AdminReviewListState = createEmptyRoleResourceState();
  let detailState: AdminReviewDetailState = createEmptyRoleResourceState();
  let selectedReviewId: string | null = null;
  let draftState: AdminReviewDraftState = EMPTY_ADMIN_REVIEW_DRAFT;
  let pendingUncertain: PendingUncertainMap<
    AdminReviewPendingMetadata,
    AdminApiErrorInfo
  > = createEmptyPendingUncertainMap();
  let feedback: AdminReviewFeedback | null = null;
  let cooldownUntilMs = 0;
  let cooldownSetAtMs = 0;
  let reconcileAttempt: { identity: string; key: string } | null = null;
  let suppressEmitDepth = 0;
  let dirtyDuringSuppress = false;

  let cachedSnapshot: AdminReviewsControllerSnapshot = buildSnapshot();

  function buildSnapshot(): AdminReviewsControllerSnapshot {
    return {
      boundary,
      forbiddenRoleState,
      visibilityFilter,
      listState,
      detailState,
      selectedReviewId,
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
    AdminReviewPendingMetadata,
    AdminApiErrorInfo
  >();

  function isEffectiveCanFetch(
    decision: RoleSessionBoundaryDecision = boundary,
  ): boolean {
    return decision.canFetch && forbiddenRoleGuard.getState() === "none";
  }

  function purgeAllPrivateState() {
    selectedReviewId = null;
    draftState = EMPTY_ADMIN_REVIEW_DRAFT;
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
    readonly AdminReview[],
    AdminApiErrorInfo
  >({
    fetchResource: (_targetKey, { signal }) =>
      deps.api.listAdminReviews({ signal }),
    classifyError: (err) => classifyAdminError(err, "list-reviews"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    onStateChange: (next) => {
      listState = next;
      emit();
    },
    onErrorInfo: handleQueryError,
  });

  const detailLoader = createRoleResourceLoader<AdminReview, AdminApiErrorInfo>(
    {
      fetchResource: (reviewId, { signal }) =>
        deps.api.getAdminReview(reviewId, { signal }),
      classifyError: (err) => classifyAdminError(err, "get-review"),
      isSessionEnded: (info) => info.code === "SESSION_ENDED",
      isNotFound: (info) => info.code === "REVIEW_NOT_FOUND",
      onStateChange: (next) => {
        detailState = next;
        emit();
      },
      onErrorInfo: handleQueryError,
    },
  );

  function syncLoaders(decision: RoleSessionBoundaryDecision) {
    const effective = {
      identity: decision.identity,
      canFetch: isEffectiveCanFetch(decision),
      resetPrivateState: decision.resetPrivateState,
    };
    listLoader.syncBoundary({
      decision: effective,
      targetKey: LIST_TARGET_KEY,
      autoLoadWhenIdle: true,
    });
    detailLoader.syncBoundary({
      decision: effective,
      targetKey: selectedReviewId,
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
        visibilityFilter = "all";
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
          selectedReviewId === recovered.entry.key
        ) {
          draftState = draftFromPendingEntry(recovered.entry);
        } else if (draftState.phase === "submitting") {
          draftState = EMPTY_ADMIN_REVIEW_DRAFT;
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
          selectedReviewId === recovered.entry.key
        ) {
          draftState = draftFromPendingEntry(recovered.entry);
        } else {
          draftState = EMPTY_ADMIN_REVIEW_DRAFT;
        }
      }
      emit();
    });
  }

  function setVisibilityFilter(next: AdminReviewVisibilityFilter) {
    if (visibilityFilter === next) return;
    visibilityFilter = next;
    feedback = null;
    emit();
  }

  async function reloadList() {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    await listLoader.load(LIST_TARGET_KEY, boundary.identity);
  }

  async function recheckAfterForbiddenRole() {
    if (!boundary.canFetch || !boundary.identity || isCoolingDown()) return;
    batch(() => {
      forbiddenRoleGuard.resetForManualRetry();
      syncLoaders(boundary);
    });
  }

  function openReview(reviewId: string) {
    if (!isEffectiveCanFetch() || !boundary.identity) return;
    const activeIdentity = boundary.identity;
    const existingUncertain = getPendingUncertain(
      pendingUncertain,
      activeIdentity,
      reviewId,
    );
    batch(() => {
      selectedReviewId = reviewId;
      feedback = null;
      draftState = existingUncertain
        ? draftFromPendingEntry(existingUncertain)
        : EMPTY_ADMIN_REVIEW_DRAFT;
      void detailLoader.selectAndLoad(activeIdentity, reviewId);
      emit();
    });
  }

  function closeReview() {
    if (
      draftState.phase === "submitting" ||
      draftState.phase === "reconciling"
    ) {
      return;
    }
    batch(() => {
      selectedReviewId = null;
      draftState = EMPTY_ADMIN_REVIEW_DRAFT;
      detailLoader.clearTarget();
      emit();
    });
  }

  async function retryDetail() {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedReviewId ||
      isCoolingDown()
    ) {
      return;
    }
    await detailLoader.selectAndLoad(boundary.identity, selectedReviewId);
  }

  function beginAction(action: AdminReviewAction) {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedReviewId ||
      mutationCoordinator.isBusy()
    ) {
      return;
    }
    const existingUncertain = getPendingUncertain(
      pendingUncertain,
      boundary.identity,
      selectedReviewId,
    );
    if (existingUncertain) return;
    draftState = {
      identity: boundary.identity,
      reviewId: selectedReviewId,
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
    draftState = EMPTY_ADMIN_REVIEW_DRAFT;
    emit();
  }

  async function submitAction(action: AdminReviewAction) {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedReviewId ||
      isCoolingDown()
    ) {
      return;
    }
    const activeIdentity = boundary.identity;
    const reviewId = selectedReviewId;
    if (getPendingUncertain(pendingUncertain, activeIdentity, reviewId)) {
      return;
    }

    const currentRecord =
      detailState.data?.id === reviewId
        ? detailState.data
        : listState.data?.find((item) => item.id === reviewId) ?? null;

    const fromVisible = currentRecord
      ? currentRecord.isVisible
      : action === "hide";
    const targetVisible = action === "restore";

    const metadata: AdminReviewPendingMetadata = {
      reviewId,
      action,
      fromVisible,
      targetVisible,
    };

    const started = mutationCoordinator.begin(
      activeIdentity,
      reviewId,
      metadata,
    );
    if (!started.ok) return;

    draftState = {
      identity: activeIdentity,
      reviewId,
      action,
      phase: "submitting",
      error: null,
      reconcileError: null,
    };
    feedback = null;
    emit();

    try {
      const updated =
        action === "hide"
          ? await deps.api.hideAdminReview(reviewId, { signal: started.signal })
          : await deps.api.restoreAdminReview(reviewId, {
              signal: started.signal,
            });
      mutationCoordinator.finish(started.attemptId);
      if (started.signal.aborted || boundary.identity !== activeIdentity) return;

      batch(() => {
        pendingUncertain = clearPendingUncertain(
          pendingUncertain,
          activeIdentity,
          reviewId,
        );
        deps.onInvalidateCache?.(reviewId);
        detailState = {
          identity: activeIdentity,
          targetKey: reviewId,
          status: "ready",
          data: updated,
          error: null,
        };
        draftState = EMPTY_ADMIN_REVIEW_DRAFT;
        feedback = {
          tone: "success",
          message: formatMessage(
            action === "hide"
              ? vi.admin.reviews.live.feedback.hidden
              : vi.admin.reviews.live.feedback.restored,
            { id: updated.id },
          ),
        };
        emit();
      });

      if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
        await listLoader.load(LIST_TARGET_KEY, activeIdentity);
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
        const entry: AdminReviewPendingEntry = {
          key: reviewId,
          identity: activeIdentity,
          metadata,
          error: info,
          recordedAtMs: now(),
        };
        batch(() => {
          pendingUncertain = recordPendingUncertain(pendingUncertain, entry);
          deps.onInvalidateCache?.(reviewId);
          draftState = draftFromPendingEntry(entry);
          emit();
        });
        return;
      }

      if (isReviewConflictCode(info.code)) {
        batch(() => {
          deps.onInvalidateCache?.(reviewId);
          draftState = EMPTY_ADMIN_REVIEW_DRAFT;
          feedback = {
            tone: "warning",
            message: formatMessage(
              vi.admin.reviews.live.feedback.conflictSynced,
              { message: getAdminErrorMessage(info) },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await Promise.all([
            detailLoader.selectAndLoad(activeIdentity, reviewId),
            listLoader.load(LIST_TARGET_KEY, activeIdentity),
          ]);
        }
        return;
      }

      if (info.code === "REVIEW_NOT_FOUND") {
        batch(() => {
          pendingUncertain = clearPendingUncertain(
            pendingUncertain,
            activeIdentity,
            reviewId,
          );
          deps.onInvalidateCache?.(reviewId);
          detailState = {
            identity: activeIdentity,
            targetKey: reviewId,
            status: "not-found",
            data: null,
            error: info,
          };
          draftState = EMPTY_ADMIN_REVIEW_DRAFT;
          feedback = {
            tone: "error",
            message: formatMessage(
              vi.admin.reviews.live.feedback.notFoundSynced,
              { message: getAdminErrorMessage(info) },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await listLoader.load(LIST_TARGET_KEY, activeIdentity);
        }
        return;
      }

      draftState = {
        identity: activeIdentity,
        reviewId,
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
      !selectedReviewId ||
      isCoolingDown()
    ) {
      return;
    }
    const activeIdentity = boundary.identity;
    const reviewId = selectedReviewId;
    if (reconcileAttempt?.key === reviewId) return;

    const entry = getPendingUncertain(
      pendingUncertain,
      activeIdentity,
      reviewId,
    );
    if (!entry) return;

    const attempt = { identity: activeIdentity, key: reviewId };
    reconcileAttempt = attempt;
    const ownsAttempt = () =>
      reconcileAttempt === attempt &&
      boundary.identity === activeIdentity &&
      getPendingUncertain(pendingUncertain, activeIdentity, reviewId) === entry;
    const ownsDetail = () => ownsAttempt() && selectedReviewId === reviewId;

    draftState = {
      ...draftFromPendingEntry(entry),
      phase: "reconciling",
      reconcileError: null,
    };
    emit();

    try {
      const serverReview = await deps.api.getAdminReview(reviewId);
      if (!ownsDetail()) return;

      const outcome = reconcileAdminReviewVisibility(
        serverReview.isVisible,
        entry.metadata.fromVisible,
        entry.metadata.targetVisible,
      );
      const actionLabel = ADMIN_REVIEW_ACTION_LABELS[entry.metadata.action];
      const statusText = visibilityLabel(serverReview.isVisible);

      const fb: AdminReviewFeedback =
        outcome === "target-observed"
          ? {
              tone: "warning",
              message: formatMessage(
                vi.admin.reviews.live.feedback.reconcileTargetObserved,
                {
                  action: actionLabel,
                  id: reviewId,
                  status: statusText,
                },
              ),
            }
          : outcome === "source-observed"
            ? {
                tone: "warning",
                message: formatMessage(
                  vi.admin.reviews.live.feedback.reconcileSourceObserved,
                  {
                    action: actionLabel,
                    id: reviewId,
                    status: statusText,
                  },
                ),
              }
            : {
                tone: "warning",
                message: formatMessage(
                  vi.admin.reviews.live.feedback.reconcileOtherObserved,
                  { id: reviewId, status: statusText },
                ),
              };

      batch(() => {
        deps.onInvalidateCache?.(reviewId);
        detailState = {
          identity: activeIdentity,
          targetKey: reviewId,
          status: "ready",
          data: serverReview,
          error: null,
        };
        draftState = draftFromPendingEntry(entry);
        feedback = fb;
        emit();
      });

      if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
        await listLoader.load(LIST_TARGET_KEY, activeIdentity);
      }
    } catch (err) {
      if (!ownsDetail()) return;
      if (isRequestCancelled(err)) {
        draftState = draftFromPendingEntry(entry);
        emit();
        return;
      }

      const info = classifyAdminError(err, "get-review");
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

      if (info.code === "REVIEW_NOT_FOUND") {
        batch(() => {
          deps.onInvalidateCache?.(reviewId);
          detailState = {
            identity: activeIdentity,
            targetKey: reviewId,
            status: "not-found",
            data: null,
            error: info,
          };
          draftState = draftFromPendingEntry(entry);
          feedback = {
            tone: "error",
            message: formatMessage(
              vi.admin.reviews.live.feedback.reconcileNotFound,
              { id: reviewId },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await listLoader.load(LIST_TARGET_KEY, activeIdentity);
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
    setVisibilityFilter,
    reloadList,
    recheckAfterForbiddenRole,
    openReview,
    closeReview,
    retryDetail,
    beginAction,
    cancelAction,
    submitAction,
    reconcileUnknown,
  };
}
