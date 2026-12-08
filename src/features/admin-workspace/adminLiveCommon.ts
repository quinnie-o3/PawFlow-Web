import { vi } from "../../lib/locale";
import type { RoleSessionBoundaryDecision } from "../../lib/auth/roleBoundary";
import type {
  AdminApiErrorInfo,
  AdminComplaintStatus,
  AdminProviderApprovalStatus,
  AdminUserRole,
  AdminUserStatus,
} from "./liveApi";
import type { AdminTone } from "./types";

export const ADMIN_TIME_ZONE = "Asia/Ho_Chi_Minh";

export type AdminForbiddenRoleState = "none" | "syncing" | "stuck";

export const INITIAL_ADMIN_BOUNDARY: RoleSessionBoundaryDecision = {
  mode: "session-pending",
  requiredRole: "ADMIN",
  identity: null,
  canFetch: false,
  hidePrivateData: true,
  lockActions: true,
  resetPrivateState: false,
  closeDialog: true,
};

export const ADMIN_PROVIDER_STATUS_META: Readonly<
  Record<AdminProviderApprovalStatus, Readonly<{ label: string; tone: AdminTone }>>
> = {
  PENDING: {
    label: vi.admin.workspace.common.providerStatuses.PENDING,
    tone: "warning",
  },
  APPROVED: {
    label: vi.admin.workspace.common.providerStatuses.APPROVED,
    tone: "success",
  },
  REJECTED: {
    label: vi.admin.workspace.common.providerStatuses.REJECTED,
    tone: "danger",
  },
  SUSPENDED: {
    label: vi.admin.workspace.common.providerStatuses.SUSPENDED,
    tone: "danger",
  },
};

export const ADMIN_USER_STATUS_META: Readonly<
  Record<AdminUserStatus, Readonly<{ label: string; tone: AdminTone }>>
> = {
  ACTIVE: {
    label: vi.admin.workspace.common.userStatuses.ACTIVE,
    tone: "success",
  },
  INACTIVE: {
    label: vi.admin.workspace.common.userStatuses.INACTIVE,
    tone: "warning",
  },
  SUSPENDED: {
    label: vi.admin.workspace.common.userStatuses.SUSPENDED,
    tone: "danger",
  },
};

export const ADMIN_USER_ROLE_LABELS: Readonly<Record<AdminUserRole, string>> = {
  CUSTOMER: vi.admin.workspace.common.roles.CUSTOMER,
  PROVIDER_OWNER: vi.admin.workspace.common.roles.PROVIDER_OWNER,
  PROVIDER_STAFF: vi.admin.workspace.common.roles.PROVIDER_STAFF,
  ADMIN: vi.admin.workspace.common.roles.ADMIN,
};

export const ADMIN_REVIEW_VISIBILITY_META: Readonly<{
  visible: Readonly<{ label: string; tone: AdminTone }>;
  hidden: Readonly<{ label: string; tone: AdminTone }>;
}> = {
  visible: {
    label: vi.admin.workspace.common.reviewVisibility.visible,
    tone: "success",
  },
  hidden: {
    label: vi.admin.workspace.common.reviewVisibility.hidden,
    tone: "danger",
  },
};

export const ADMIN_COMPLAINT_STATUS_META: Readonly<
  Record<AdminComplaintStatus, Readonly<{ label: string; tone: AdminTone }>>
> = {
  OPEN: {
    label: vi.admin.workspace.common.complaintStatuses.OPEN,
    tone: "warning",
  },
  IN_REVIEW: {
    label: vi.admin.workspace.common.complaintStatuses.IN_REVIEW,
    tone: "info",
  },
  RESOLVED: {
    label: vi.admin.workspace.common.complaintStatuses.RESOLVED,
    tone: "success",
  },
  REJECTED: {
    label: vi.admin.workspace.common.complaintStatuses.REJECTED,
    tone: "danger",
  },
};

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("vi-VN", {
  timeZone: ADMIN_TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const DATE_FORMATTER = new Intl.DateTimeFormat("vi-VN", {
  timeZone: ADMIN_TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

const COUNT_FORMATTER = new Intl.NumberFormat("vi-VN");

export function formatAdminDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return vi.admin.workspace.common.emptyValue;
  return DATE_TIME_FORMATTER.format(new Date(ms));
}

export function formatAdminDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return vi.admin.workspace.common.emptyValue;
  return DATE_FORMATTER.format(new Date(ms));
}

export function formatAdminCount(value: number): string {
  return COUNT_FORMATTER.format(value);
}

export function createAbortedAdminMutationError(): AdminApiErrorInfo {
  return {
    code: "NETWORK_ERROR",
    category: "uncertain",
    outcome: "unknown",
    status: null,
    retryAfterSeconds: null,
    shouldReconcile: true,
  };
}

export type AdminForbiddenRoleGuard = Readonly<{
  getState: () => AdminForbiddenRoleState;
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
 * Single-shot 403 FORBIDDEN_ROLE guard for Admin screens:
 * purges private state/cache and calls bootstrap() at most once per identity
 * check cycle; if session still reports ADMIN on the same identity, stops in
 * "stuck" (manual recheck only) so GET -> 403 -> bootstrap() can never loop.
 */
export function createAdminForbiddenRoleGuard(
  onStateChange?: (next: AdminForbiddenRoleState) => void,
): AdminForbiddenRoleGuard {
  let state: AdminForbiddenRoleState = "none";
  let guardedIdentity: string | null = null;
  let epoch = 0;

  function setState(next: AdminForbiddenRoleState) {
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
      // bootstrap handles its own error status; keep guard fail-closed below.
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
