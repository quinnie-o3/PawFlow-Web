import { vi } from "../../lib/locale";
import {
  createEmptyRoleResourceState,
  createRoleResourceLoader,
  evaluateRoleSessionBoundary,
  type RoleResourceState,
  type RoleSessionBoundaryDecision,
  type RoleSessionSnapshot,
} from "../../lib/auth/roleBoundary";
import {
  classifyAdminError,
  type AdminApiErrorInfo,
  type AdminProvider,
  type AdminStatistics,
} from "../admin-workspace/liveApi";
import {
  createAdminForbiddenRoleGuard,
  INITIAL_ADMIN_BOUNDARY,
  type AdminForbiddenRoleState,
} from "../admin-workspace/adminLiveCommon";

export type AdminOverviewMetricCard = Readonly<{
  key: "providers" | "customers" | "bookings" | "services" | "ratings";
  label: string;
  hint: string;
  total: number;
}>;

export const ADMIN_OVERVIEW_QUEUE_LINKS = [
  {
    href: "/admin/providers?status=PENDING",
    label: vi.admin.labels.pendingFacilities,
  },
  { href: "/admin/users", label: vi.admin.overview.live.queueUsers },
  { href: "/admin/categories", label: vi.admin.overview.live.queueCategories },
  {
    href: "/admin/activity-logs",
    label: vi.admin.overview.live.queueActivityLogs,
  },
  { href: "/admin/complaints", label: vi.admin.labels.unresolvedComplaints },
  { href: "/admin/reviews", label: vi.admin.labels.reportedReviews },
] as const;

/** Maps GET /admin/statistics into the exact 5 platform total KPI cards. */
export function buildAdminOverviewMetrics(
  statistics: AdminStatistics,
): readonly AdminOverviewMetricCard[] {
  const m = vi.admin.overview.live.metrics;
  return [
    {
      key: "providers",
      label: m.providers.label,
      hint: m.providers.hint,
      total: statistics.providers.total,
    },
    {
      key: "customers",
      label: m.customers.label,
      hint: m.customers.hint,
      total: statistics.customers.total,
    },
    {
      key: "bookings",
      label: m.bookings.label,
      hint: m.bookings.hint,
      total: statistics.bookings.total,
    },
    {
      key: "services",
      label: m.services.label,
      hint: m.services.hint,
      total: statistics.services.total,
    },
    {
      key: "ratings",
      label: m.ratings.label,
      hint: m.ratings.hint,
      total: statistics.ratings.total,
    },
  ];
}

export type AdminOverviewStatsState = RoleResourceState<
  AdminStatistics,
  AdminApiErrorInfo
>;

export type AdminOverviewPendingState = RoleResourceState<
  readonly AdminProvider[],
  AdminApiErrorInfo
>;

export type AdminOverviewControllerApi = Readonly<{
  getAdminStatistics: (options?: {
    signal?: AbortSignal;
  }) => Promise<AdminStatistics>;
  listAdminProviders: (
    query?: { status?: "PENDING" },
    options?: { signal?: AbortSignal },
  ) => Promise<AdminProvider[]>;
}>;

export type AdminOverviewControllerSnapshot = Readonly<{
  boundary: RoleSessionBoundaryDecision;
  forbiddenRoleState: AdminForbiddenRoleState;
  statsState: AdminOverviewStatsState;
  pendingState: AdminOverviewPendingState;
  cooldownUntilMs: number;
  cooldownSetAtMs: number;
}>;

export type AdminOverviewControllerDeps = Readonly<{
  api: AdminOverviewControllerApi;
  runBootstrap: () => Promise<unknown>;
  onInvalidateCache?: () => void;
  now?: () => number;
}>;

export type AdminOverviewController = Readonly<{
  getSnapshot: () => AdminOverviewControllerSnapshot;
  subscribe: (listener: () => void) => () => void;
  syncBoundary: (sessionSnapshot: RoleSessionSnapshot) => void;
  interruptForHide: () => void;
  reloadStats: () => Promise<void>;
  reloadPending: () => Promise<void>;
  reloadAll: () => Promise<void>;
  recheckAfterForbiddenRole: () => Promise<void>;
}>;

const STATS_TARGET_KEY = "admin-statistics";
const PENDING_PROVIDERS_TARGET_KEY = "admin-pending-providers";

/**
 * Dual-loader R1 controller for /admin:
 * - Statistics (GET /admin/statistics) and pending providers
 *   (GET /admin/providers?status=PENDING) load, fail, and retry independently.
 * - Real AbortController cancels in-flight fetches on same-identity 503 hide
 *   and auto-reloads when canFetch recovers.
 * - 403 FORBIDDEN_ROLE purges both loaders + cache and invokes bootstrap()
 *   at most once per cycle (zero infinite loop).
 */
export function createAdminOverviewController(
  deps: AdminOverviewControllerDeps,
): AdminOverviewController {
  const now = deps.now ?? (() => Date.now());
  const listeners = new Set<() => void>();

  let previousIdentity: string | null = null;
  let boundary: RoleSessionBoundaryDecision = INITIAL_ADMIN_BOUNDARY;
  let forbiddenRoleState: AdminForbiddenRoleState = "none";
  let statsState: AdminOverviewStatsState = createEmptyRoleResourceState();
  let pendingState: AdminOverviewPendingState = createEmptyRoleResourceState();
  let cooldownUntilMs = 0;
  let cooldownSetAtMs = 0;
  let suppressEmitDepth = 0;
  let dirtyDuringSuppress = false;

  let cachedSnapshot: AdminOverviewControllerSnapshot = buildSnapshot();

  function buildSnapshot(): AdminOverviewControllerSnapshot {
    return {
      boundary,
      forbiddenRoleState,
      statsState,
      pendingState,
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

  function isEffectiveCanFetch(
    decision: RoleSessionBoundaryDecision = boundary,
  ): boolean {
    return decision.canFetch && forbiddenRoleGuard.getState() === "none";
  }

  function handleForbiddenRole() {
    const identity = boundary.identity;
    batch(() => {
      deps.onInvalidateCache?.();
      statsLoader.resetPrivate();
      pendingLoader.resetPrivate();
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

  const statsLoader = createRoleResourceLoader<
    AdminStatistics,
    AdminApiErrorInfo
  >({
    fetchResource: (_targetKey, { signal }) =>
      deps.api.getAdminStatistics({ signal }),
    classifyError: (err) => classifyAdminError(err, "get-statistics"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    onStateChange: (next) => {
      statsState = next;
      emit();
    },
    onErrorInfo: handleQueryError,
  });

  const pendingLoader = createRoleResourceLoader<
    readonly AdminProvider[],
    AdminApiErrorInfo
  >({
    fetchResource: (_targetKey, { signal }) =>
      deps.api.listAdminProviders({ status: "PENDING" }, { signal }),
    classifyError: (err) => classifyAdminError(err, "list-providers"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    onStateChange: (next) => {
      pendingState = next;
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
    statsLoader.syncBoundary({
      decision: effective,
      targetKey: STATS_TARGET_KEY,
      autoLoadWhenIdle: true,
    });
    pendingLoader.syncBoundary({
      decision: effective,
      targetKey: PENDING_PROVIDERS_TARGET_KEY,
      autoLoadWhenIdle: true,
    });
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
        cooldownUntilMs = 0;
        cooldownSetAtMs = 0;
        deps.onInvalidateCache?.();
      }
      syncLoaders(decision);
      emit();
    });
  }

  function interruptForHide() {
    batch(() => {
      statsLoader.interruptForHide();
      pendingLoader.interruptForHide();
    });
  }

  async function reloadStats() {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    await statsLoader.load(STATS_TARGET_KEY, boundary.identity);
  }

  async function reloadPending() {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    await pendingLoader.load(PENDING_PROVIDERS_TARGET_KEY, boundary.identity);
  }

  async function reloadAll() {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    await Promise.all([
      statsLoader.load(STATS_TARGET_KEY, boundary.identity),
      pendingLoader.load(PENDING_PROVIDERS_TARGET_KEY, boundary.identity),
    ]);
  }

  async function recheckAfterForbiddenRole() {
    if (!boundary.canFetch || !boundary.identity || isCoolingDown()) return;
    batch(() => {
      forbiddenRoleGuard.resetForManualRetry();
      syncLoaders(boundary);
    });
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
    reloadStats,
    reloadPending,
    reloadAll,
    recheckAfterForbiddenRole,
  };
}
