import {
  ApiError,
  isRequestCancelled,
  throwIfCancelled,
} from "../../lib/api/errors";
import {
  QueryCache,
  queryFreshness,
  queryKeys,
} from "../../lib/api/queryCache";
import type { ApiResponse, RequestOptions } from "../../lib/api/transport";
import { formatMessage, vi } from "../../lib/locale";
import { bffRequest, privateCache } from "../session/client";
import {
  decodeInboxPage,
  decodeNotification,
  decodeNotificationPreferences,
  decodeReadAllResult,
  decodeUnreadCount,
  type InboxPage,
} from "./adapter";
import {
  isValidBigIntId,
  type InboxNotification,
  type NotificationPreferences,
  type ReadAllResult,
  type ReadFilter,
  type UnreadCountResult,
} from "./model";

export type NotificationBffRequester = (
  path: string,
  options?: RequestOptions,
  decode?: (body: unknown) => unknown,
) => Promise<ApiResponse<unknown>>;

export type NotificationApiDeps = Readonly<{
  request?: NotificationBffRequester;
  cache?: QueryCache | null;
}>;

export type ListNotificationsQuery = Readonly<{
  page?: number;
  limit?: number;
  status?: ReadFilter;
  maxId?: string | null;
}>;

export type SavePreferencesOutcome =
  | Readonly<{ kind: "saved"; preferences: NotificationPreferences }>
  | Readonly<{
      kind: "reconciled-applied";
      preferences: NotificationPreferences;
    }>
  | Readonly<{
      kind: "reconciled-unchanged";
      preferences: NotificationPreferences;
    }>
  | Readonly<{ kind: "uncertain"; error: unknown }>
  | Readonly<{ kind: "failed"; error: unknown }>;

function resolveDeps(deps?: NotificationApiDeps) {
  return {
    request: deps?.request ?? bffRequest,
    cache: deps?.cache === undefined ? privateCache : deps.cache,
  };
}

function isUncertainMutationError(error: unknown): boolean {
  if (isRequestCancelled(error)) return false;
  if (!(error instanceof ApiError)) return true;
  if (error.kind === "network" || error.kind === "invalid-response") {
    return true;
  }
  if (error.kind === "http") {
    return error.status === null || error.status >= 500 || error.status === 408;
  }
  return false;
}

export function notificationApiMessage(
  error: unknown,
  fallback = vi.notifications.errors.serverError,
): string {
  if (error instanceof ApiError) {
    const reference = error.correlationId
      ? ` Mã tham chiếu: ${error.correlationId}.`
      : "";
    if (error.status === 401 || error.code === "SESSION_ENDED") {
      return vi.notifications.errors.sessionEnded;
    }
    if (error.status === 403 || error.code === "FORBIDDEN_ROLE") {
      return vi.notifications.errors.forbidden;
    }
    if (error.status === 404 || error.code === "NOTIFICATION_NOT_FOUND") {
      return vi.notifications.errors.notFound;
    }
    if (error.status === 409) {
      return "Trạng thái thông báo đã thay đổi. Vui lòng tải lại và kiểm tra trước khi thử lại.";
    }
    if (error.status === 429 || error.code === "RATE_LIMITED") {
      return error.retryAfterSeconds
        ? formatMessage(vi.notifications.errors.rateLimited, {
            seconds: error.retryAfterSeconds,
          })
        : "Bạn đang thao tác quá nhanh. Vui lòng chờ ít phút rồi thử lại.";
    }
    if (error.status === 400 || error.status === 422) {
      return vi.notifications.errors.invalidRequest;
    }
    if (error.kind === "network") {
      return `${vi.notifications.errors.network}${reference}`;
    }
    if (error.status !== null && error.status >= 500) {
      return `${vi.notifications.errors.serverError}${reference}`;
    }
  }
  return fallback;
}

export async function listNotifications(
  query: ListNotificationsQuery = {},
  options: { signal?: AbortSignal } = {},
  deps?: NotificationApiDeps,
): Promise<InboxPage> {
  throwIfCancelled(options.signal);
  const page = query.page ?? 1;
  const limit = query.limit ?? 20;
  const status: ReadFilter = query.status ?? "all";
  const maxId = query.maxId ?? null;

  if (!Number.isSafeInteger(page) || page < 1 || page > 1000) {
    throw new ApiError("http", 400, "INVALID_QUERY");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    throw new ApiError("http", 400, "INVALID_QUERY");
  }
  if (maxId !== null && !isValidBigIntId(maxId)) {
    throw new ApiError("http", 400, "INVALID_QUERY");
  }

  const params = new URLSearchParams();
  params.set("page", String(page));
  params.set("limit", String(limit));
  params.set("status", status);
  if (maxId !== null) params.set("maxId", maxId);

  const { request, cache } = resolveDeps(deps);
  const ticket = cache
    ? cache.ticket(queryKeys.notifications.list(status, page, limit, maxId))
    : null;

  const response = await request(
    `/notifications?${params.toString()}`,
    { method: "GET", signal: options.signal },
    decodeInboxPage,
  );
  throwIfCancelled(options.signal);
  const decoded = response.body as InboxPage;
  if (
    cache &&
    ticket &&
    !cache.write(ticket, decoded, queryFreshness.notifications)
  ) {
    throw new DOMException("Superseded notification list", "AbortError");
  }
  return decoded;
}

export async function getUnreadNotificationCount(
  options: { signal?: AbortSignal } = {},
  deps?: NotificationApiDeps,
): Promise<UnreadCountResult> {
  throwIfCancelled(options.signal);
  const { request, cache } = resolveDeps(deps);
  const ticket = cache ? cache.ticket(queryKeys.notifications.unread()) : null;

  const response = await request(
    "/notifications/unread-count",
    { method: "GET", signal: options.signal },
    decodeUnreadCount,
  );
  throwIfCancelled(options.signal);
  const decoded = response.body as UnreadCountResult;
  if (
    cache &&
    ticket &&
    !cache.write(ticket, decoded, queryFreshness.notifications)
  ) {
    throw new DOMException("Superseded unread count", "AbortError");
  }
  return decoded;
}

export async function getNotificationById(
  id: string,
  options: { signal?: AbortSignal } = {},
  deps?: NotificationApiDeps,
): Promise<InboxNotification> {
  throwIfCancelled(options.signal);
  if (!isValidBigIntId(id)) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const { request, cache } = resolveDeps(deps);
  const ticket = cache
    ? cache.ticket(queryKeys.notifications.detail(id))
    : null;

  const response = await request(
    `/notifications/${encodeURIComponent(id)}`,
    { method: "GET", signal: options.signal },
    decodeNotification,
  );
  throwIfCancelled(options.signal);
  const decoded = response.body as InboxNotification;
  if (
    cache &&
    ticket &&
    !cache.write(ticket, decoded, queryFreshness.notifications)
  ) {
    throw new DOMException("Superseded notification detail", "AbortError");
  }
  return decoded;
}

export async function markNotificationRead(
  id: string,
  options: { signal?: AbortSignal } = {},
  deps?: NotificationApiDeps,
): Promise<InboxNotification> {
  throwIfCancelled(options.signal);
  if (!isValidBigIntId(id)) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const { request, cache } = resolveDeps(deps);
  const response = await request(
    `/notifications/${encodeURIComponent(id)}/read`,
    { method: "PATCH", signal: options.signal },
    decodeNotification,
  );
  throwIfCancelled(options.signal);
  cache?.invalidate(queryKeys.notifications.all());
  return response.body as InboxNotification;
}

export async function markAllNotificationsRead(
  upToId?: string,
  options: { signal?: AbortSignal } = {},
  deps?: NotificationApiDeps,
): Promise<ReadAllResult> {
  throwIfCancelled(options.signal);
  if (upToId !== undefined && !isValidBigIntId(upToId)) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const { request, cache } = resolveDeps(deps);
  const body = upToId !== undefined ? { upToId } : {};
  const response = await request(
    "/notifications/read-all",
    { method: "PATCH", body, signal: options.signal },
    decodeReadAllResult,
  );
  throwIfCancelled(options.signal);
  cache?.invalidate(queryKeys.notifications.all());
  return response.body as ReadAllResult;
}

export async function getNotificationPreferences(
  options: { signal?: AbortSignal } = {},
  deps?: NotificationApiDeps,
): Promise<NotificationPreferences> {
  throwIfCancelled(options.signal);
  const { request, cache } = resolveDeps(deps);
  const ticket = cache
    ? cache.ticket(queryKeys.notifications.preferences())
    : null;

  const response = await request(
    "/notification-preferences",
    { method: "GET", signal: options.signal },
    decodeNotificationPreferences,
  );
  throwIfCancelled(options.signal);
  const decoded = response.body as NotificationPreferences;
  if (
    cache &&
    ticket &&
    !cache.write(ticket, decoded, queryFreshness.notifications)
  ) {
    throw new DOMException("Superseded notification preferences", "AbortError");
  }
  return decoded;
}

export async function updateNotificationPreferences(
  pushEnabled: boolean,
  options: { signal?: AbortSignal } = {},
  deps?: NotificationApiDeps,
): Promise<NotificationPreferences> {
  throwIfCancelled(options.signal);
  if (typeof pushEnabled !== "boolean") {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const { request, cache } = resolveDeps(deps);
  const response = await request(
    "/notification-preferences",
    {
      method: "PATCH",
      body: { pushEnabled },
      signal: options.signal,
    },
    decodeNotificationPreferences,
  );
  throwIfCancelled(options.signal);
  cache?.invalidate(queryKeys.notifications.preferences());
  return response.body as NotificationPreferences;
}

/**
 * FE-054 save helper: PATCH /notification-preferences, and on uncertain/timeout
 * errors immediately reconciles authoritative state via GET /notification-preferences.
 */
export async function saveNotificationPreferencesWithReconcile(
  targetPushEnabled: boolean,
  options: {
    signal?: AbortSignal;
    onReconciling?: () => void;
  } = {},
  deps?: NotificationApiDeps,
): Promise<SavePreferencesOutcome> {
  throwIfCancelled(options.signal);
  try {
    const preferences = await updateNotificationPreferences(
      targetPushEnabled,
      { signal: options.signal },
      deps,
    );
    return { kind: "saved", preferences };
  } catch (error) {
    if (isRequestCancelled(error)) throw error;
    if (!isUncertainMutationError(error)) {
      return { kind: "failed", error };
    }
    options.onReconciling?.();
    try {
      const reconciled = await getNotificationPreferences(
        { signal: options.signal },
        deps,
      );
      if (reconciled.pushEnabled === targetPushEnabled) {
        return { kind: "reconciled-applied", preferences: reconciled };
      }
      return { kind: "reconciled-unchanged", preferences: reconciled };
    } catch (reconcileError) {
      if (isRequestCancelled(reconcileError)) throw reconcileError;
      return { kind: "uncertain", error: reconcileError };
    }
  }
}

type PreferenceSyncListener = (
  identity: string,
  preferences: NotificationPreferences,
) => void;
const preferenceSyncListeners = new Set<PreferenceSyncListener>();

export function subscribePreferenceSync(
  listener: PreferenceSyncListener,
): () => void {
  preferenceSyncListeners.add(listener);
  return () => {
    preferenceSyncListeners.delete(listener);
  };
}

export function publishPreferenceSync(
  identity: string,
  preferences: NotificationPreferences,
): void {
  preferenceSyncListeners.forEach((listener) =>
    listener(identity, preferences),
  );
}

type InboxRefreshListener = (reason?: string) => void;
const inboxRefreshListeners = new Set<InboxRefreshListener>();

export function subscribeInboxRefresh(
  listener: InboxRefreshListener,
): () => void {
  inboxRefreshListeners.add(listener);
  return () => {
    inboxRefreshListeners.delete(listener);
  };
}

export function publishInboxRefresh(reason = "push"): void {
  inboxRefreshListeners.forEach((listener) => listener(reason));
}
