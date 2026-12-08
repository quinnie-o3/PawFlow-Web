import type { BackendRole } from "../../lib/api/identity";
import {
  isValidBigIntId,
  liveNotificationDestination,
  NOTIFICATION_TARGET_TYPES,
  NOTIFICATION_TYPES,
  type NotificationTargetType,
  type NotificationType,
} from "../notifications/model";
import { roleHome } from "../session/model";
import { canRoleAccessPostLoginPath } from "../session/routeAccess";

export const PUSH_BROADCAST_CHANNEL = "pawflow-push";
export const DEFAULT_TOAST_DEDUP_TTL_MS = 60_000;
export const DEFAULT_TOAST_DEDUP_CAPACITY = 100;

export const COLD_OPEN_PARAM_KEYS = [
  "pushNotification",
  "pushType",
  "pushTargetType",
  "pushTargetId",
] as const;

const NOTIFICATION_TYPE_SET = new Set<string>(NOTIFICATION_TYPES);
const TARGET_TYPE_SET = new Set<string>(NOTIFICATION_TARGET_TYPES);
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/g;
const DEFAULT_PUSH_TITLE = "Thông báo mới từ PawFlow";

export type PushNotificationMeta = Readonly<{
  notificationId: string;
  type: NotificationType;
  targetType?: NotificationTargetType;
  targetId?: string;
}>;

export type ForegroundPushEvent = Readonly<{
  kind: "foreground-push";
  title: string;
  body: string;
  data: PushNotificationMeta;
  claimToast: boolean;
}>;

export type NotificationClickEvent = Readonly<{
  kind: "notification-click";
  data: PushNotificationMeta;
}>;

export type ParsedServiceWorkerPushEvent =
  | ForegroundPushEvent
  | NotificationClickEvent;

export type PushBroadcastMessage =
  | Readonly<{
      type: "inbox-refresh";
      identity: string;
      senderId: string;
      notificationId?: string;
    }>
  | Readonly<{
      type: "toast-claimed";
      identity: string;
      senderId: string;
      notificationId: string;
      claimedAt: number;
      focused: boolean;
    }>;

export type PushToastItem = Readonly<{
  notificationId: string;
  title: string;
  body: string;
  href: string;
  claimedAt: number;
  focused: boolean;
  senderId: string;
}>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function sanitizePushDisplayText(
  value: unknown,
  maxLength: number,
  fallback: string,
): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.replace(CONTROL_CHAR_PATTERN, " ").trim();
  if (!cleaned) return fallback;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

/**
 * Strictly extracts ONLY validated PawFlow BIGINT/enum metadata.
 * Drops 100% of URLs, links, hrefs, tokens, credentials, PII, and unknown keys.
 */
export function sanitizePushMeta(raw: unknown): PushNotificationMeta | null {
  if (!isPlainRecord(raw)) return null;

  const notificationId = isValidBigIntId(raw.notificationId)
    ? raw.notificationId
    : null;
  const type =
    typeof raw.type === "string" && NOTIFICATION_TYPE_SET.has(raw.type)
      ? (raw.type as NotificationType)
      : null;

  if (!notificationId || !type) return null;

  const targetType =
    typeof raw.targetType === "string" && TARGET_TYPE_SET.has(raw.targetType)
      ? (raw.targetType as NotificationTargetType)
      : null;
  const targetId = isValidBigIntId(raw.targetId) ? raw.targetId : null;

  if (targetType && targetId) {
    return {
      notificationId,
      type,
      targetType,
      targetId,
    };
  }

  return { notificationId, type };
}

export function parseServiceWorkerPushMessage(
  raw: unknown,
): ParsedServiceWorkerPushEvent | null {
  if (!isPlainRecord(raw) || typeof raw.type !== "string") return null;

  if (raw.type === "foreground-push") {
    const data = sanitizePushMeta(raw.data);
    if (!data) return null;
    const notif = isPlainRecord(raw.notification) ? raw.notification : {};
    const title = sanitizePushDisplayText(notif.title, 150, DEFAULT_PUSH_TITLE);
    const body = sanitizePushDisplayText(notif.body, 1000, "");
    const claimToast = raw.claimToast !== false;
    return {
      kind: "foreground-push",
      title,
      body,
      data,
      claimToast,
    };
  }

  if (raw.type === "notification-click") {
    const data = sanitizePushMeta(raw.data);
    if (!data) return null;
    return {
      kind: "notification-click",
      data,
    };
  }

  return null;
}

function readSingleParam(params: URLSearchParams, key: string): string | null {
  const all = params.getAll(key);
  if (all.length !== 1) return null;
  return all[0];
}

export function parseColdOpenPushParams(
  search: string | URLSearchParams,
): PushNotificationMeta | null {
  const params =
    typeof search === "string"
      ? new URLSearchParams(search.startsWith("?") ? search.slice(1) : search)
      : search;

  const notificationId = readSingleParam(params, "pushNotification");
  const type = readSingleParam(params, "pushType");
  if (!notificationId || !type) return null;

  const targetType = readSingleParam(params, "pushTargetType");
  const targetId = readSingleParam(params, "pushTargetId");

  return sanitizePushMeta({
    notificationId,
    type,
    ...(targetType && targetId ? { targetType, targetId } : {}),
  });
}

export function stripColdOpenPushParams(
  pathname: string,
  search: string,
): string | null {
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  let mutated = false;
  for (const key of COLD_OPEN_PARAM_KEYS) {
    if (params.has(key)) {
      params.delete(key);
      mutated = true;
    }
  }
  if (!mutated) return null;
  const remaining = params.toString();
  return remaining ? `${pathname}?${remaining}` : pathname;
}

export function parsePushBroadcastMessage(
  raw: unknown,
): PushBroadcastMessage | null {
  if (!isPlainRecord(raw) || typeof raw.type !== "string") return null;
  if (
    typeof raw.identity !== "string" ||
    !raw.identity ||
    typeof raw.senderId !== "string" ||
    !raw.senderId
  ) {
    return null;
  }

  if (raw.type === "inbox-refresh") {
    const notificationId = isValidBigIntId(raw.notificationId)
      ? raw.notificationId
      : undefined;
    return {
      type: "inbox-refresh",
      identity: raw.identity,
      senderId: raw.senderId,
      ...(notificationId ? { notificationId } : {}),
    };
  }

  if (raw.type === "toast-claimed") {
    if (
      !isValidBigIntId(raw.notificationId) ||
      typeof raw.claimedAt !== "number" ||
      !Number.isFinite(raw.claimedAt) ||
      typeof raw.focused !== "boolean"
    ) {
      return null;
    }
    return {
      type: "toast-claimed",
      identity: raw.identity,
      senderId: raw.senderId,
      notificationId: raw.notificationId,
      claimedAt: raw.claimedAt,
      focused: raw.focused,
    };
  }

  return null;
}

/**
 * Deterministic multi-tab tie-breaker when two visible tabs simultaneously
 * claim the same notificationId before BroadcastChannel propagates:
 * 1) Focused tab wins over unfocused tab.
 * 2) Earlier claimedAt wins.
 * 3) Lexicographically smaller senderId wins.
 */
export function shouldYieldToastClaim(
  local: Readonly<{ focused: boolean; claimedAt: number; senderId: string }>,
  remote: Readonly<{ focused: boolean; claimedAt: number; senderId: string }>,
): boolean {
  if (local.senderId === remote.senderId) return false;
  if (remote.focused !== local.focused) return remote.focused;
  if (remote.claimedAt !== local.claimedAt) return remote.claimedAt < local.claimedAt;
  return remote.senderId < local.senderId;
}

/**
 * Bounded LRU + TTL deduplicator for displayed push notificationIds.
 * Cleared immediately on logout or session/account switch.
 */
export class ToastDeduplicator {
  private readonly ttlMs: number;
  private readonly capacity: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, number>();

  constructor(options?: {
    ttlMs?: number;
    capacity?: number;
    now?: () => number;
  }) {
    this.ttlMs = options?.ttlMs ?? DEFAULT_TOAST_DEDUP_TTL_MS;
    this.capacity = options?.capacity ?? DEFAULT_TOAST_DEDUP_CAPACITY;
    this.now = options?.now ?? (() => Date.now());
    if (!Number.isSafeInteger(this.capacity) || this.capacity < 1) {
      throw new RangeError("Invalid ToastDeduplicator capacity");
    }
    if (!Number.isFinite(this.ttlMs) || this.ttlMs < 1) {
      throw new RangeError("Invalid ToastDeduplicator ttlMs");
    }
  }

  private prune(currentNow: number): void {
    for (const [key, expiresAt] of this.entries) {
      if (expiresAt <= currentNow) {
        this.entries.delete(key);
      }
    }
  }

  tryClaim(notificationId: string): boolean {
    if (!isValidBigIntId(notificationId)) return false;
    const currentNow = this.now();
    this.prune(currentNow);
    const existing = this.entries.get(notificationId);
    if (existing !== undefined && existing > currentNow) {
      return false;
    }
    this.entries.delete(notificationId);
    this.entries.set(notificationId, currentNow + this.ttlMs);
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return true;
  }

  markSeen(notificationId: string): void {
    if (!isValidBigIntId(notificationId)) return;
    const currentNow = this.now();
    this.prune(currentNow);
    this.entries.delete(notificationId);
    this.entries.set(notificationId, currentNow + this.ttlMs);
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  has(notificationId: string): boolean {
    const currentNow = this.now();
    this.prune(currentNow);
    const existing = this.entries.get(notificationId);
    return existing !== undefined && existing > currentNow;
  }

  clear(): void {
    this.entries.clear();
  }

  size(): number {
    this.prune(this.now());
    return this.entries.size;
  }
}

function roleFallbackHref(role: BackendRole): string {
  if (role === "CUSTOMER") return "/notifications";
  if (role === "PROVIDER_OWNER") return "/dashboard/notifications";
  if (role === "PROVIDER_STAFF") return "/staff";
  return "/admin";
}

/**
 * Resolves a role-authorized internal destination exclusively from validated
 * push metadata. Verifies path access with `canRoleAccessPostLoginPath` and
 * preserves `InboxReturnLink` via `?fromNotification=<id>` for CUSTOMER targets.
 */
export function resolvePushDestination(
  data: PushNotificationMeta,
  role: BackendRole,
): string {
  const dest = liveNotificationDestination(
    {
      type: data.type,
      target:
        data.targetType && data.targetId
          ? { type: data.targetType, id: data.targetId }
          : null,
    },
    role,
  );

  const candidateHref =
    dest.kind === "available" ? dest.href : roleFallbackHref(role);

  let parsed: URL;
  try {
    parsed = new URL(candidateHref, "https://pawflow.invalid");
  } catch {
    return roleHome(role);
  }

  if (
    parsed.origin !== "https://pawflow.invalid" ||
    !canRoleAccessPostLoginPath(role, parsed.pathname)
  ) {
    return roleHome(role);
  }

  if (
    role === "CUSTOMER" &&
    (parsed.pathname === "/bookings" ||
      /^\/(?:bookings|providers)\/[1-9]\d{0,18}$/.test(parsed.pathname))
  ) {
    parsed.searchParams.set("fromNotification", data.notificationId);
  }

  return `${parsed.pathname}${parsed.search}`;
}
