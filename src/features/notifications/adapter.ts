import {
  isValidBigIntId,
  NOTIFICATION_TARGET_TYPES,
  type InboxNotification,
  type NotificationPayload,
  type NotificationPreferences,
  type NotificationTarget,
  type ReadAllResult,
  type ReadFilter,
  type UnreadCountResult,
} from "./model";
import type { ProviderNotification } from "../provider-notifications/types";

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid notification response");
  }
  return value as Record<string, unknown>;
}

function id(value: unknown): string {
  if (!isValidBigIntId(value)) throw new Error("Invalid id");
  return value;
}

function timestamp(value: unknown): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new Error("Invalid timestamp");
  }
  return value;
}

function nonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function decodePayload(value: unknown): NotificationPayload {
  if (value === undefined) return {};
  const raw = record(value);
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (
      entry === null ||
      typeof entry === "string" ||
      typeof entry === "boolean" ||
      (typeof entry === "number" && Number.isFinite(entry))
    ) {
      out[key] = entry;
    } else {
      throw new Error("Invalid payload");
    }
  }
  return out;
}

/** Contract: PawFlow-API notifications DTO. This decoder performs no request. */
export function decodeNotification(value: unknown): InboxNotification {
  const item = record(value);
  if (
    typeof item.type !== "string" ||
    !item.type ||
    typeof item.title !== "string" ||
    !item.title.trim() ||
    typeof item.body !== "string" ||
    typeof item.isRead !== "boolean"
  ) {
    throw new Error("Invalid notification");
  }
  const readAt = item.readAt === null ? null : timestamp(item.readAt);
  if (item.isRead !== (readAt !== null)) {
    throw new Error("Inconsistent read state");
  }
  let target: NotificationTarget | null = null;
  if (item.target !== null && item.target !== undefined) {
    const raw = record(item.target);
    if (
      !NOTIFICATION_TARGET_TYPES.includes(
        String(raw.type) as NotificationTarget["type"],
      )
    ) {
      throw new Error("Invalid target");
    }
    target = { type: raw.type as NotificationTarget["type"], id: id(raw.id) };
  }
  return {
    id: id(item.id),
    type: item.type,
    title: item.title,
    body: item.body,
    payload: decodePayload(item.payload),
    readAt,
    createdAt: timestamp(item.createdAt),
    target,
  };
}

export type InboxPage = {
  items: InboxNotification[];
  meta: {
    page: number;
    limit: number;
    totalItems: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
  query: {
    status: ReadFilter;
    maxId: string | null;
  };
};

export function decodeInboxPage(value: unknown): InboxPage {
  const body = record(value);
  const meta = record(body.meta);
  const query = record(body.query);
  if (
    !Array.isArray(body.items) ||
    !["all", "unread", "read"].includes(String(query.status))
  ) {
    throw new Error("Invalid inbox page");
  }
  for (const key of ["page", "limit", "totalItems", "totalPages"] as const) {
    if (
      typeof meta[key] !== "number" ||
      !Number.isSafeInteger(meta[key]) ||
      Number(meta[key]) < (key === "page" || key === "limit" ? 1 : 0)
    ) {
      throw new Error("Invalid pagination");
    }
  }
  if (
    typeof meta.hasNextPage !== "boolean" ||
    typeof meta.hasPreviousPage !== "boolean"
  ) {
    throw new Error("Invalid pagination");
  }
  return {
    items: body.items.map(decodeNotification),
    meta: {
      page: meta.page as number,
      limit: meta.limit as number,
      totalItems: meta.totalItems as number,
      totalPages: meta.totalPages as number,
      hasNextPage: meta.hasNextPage,
      hasPreviousPage: meta.hasPreviousPage,
    },
    query: {
      status: query.status as ReadFilter,
      maxId: query.maxId === null ? null : id(query.maxId),
    },
  };
}

export function decodeUnreadCount(value: unknown): UnreadCountResult {
  const body = record(value);
  return {
    unreadCount: nonNegativeInt(body.unreadCount, "unreadCount"),
  };
}

export function decodeReadAllResult(value: unknown): ReadAllResult {
  const body = record(value);
  return {
    markedCount: nonNegativeInt(body.markedCount, "markedCount"),
    unreadCount: nonNegativeInt(body.unreadCount, "unreadCount"),
  };
}

export function decodeNotificationPreferences(
  value: unknown,
): NotificationPreferences {
  const body = record(value);
  if (
    typeof body.pushEnabled !== "boolean" ||
    typeof body.pushAvailable !== "boolean"
  ) {
    throw new Error("Invalid notification preferences");
  }
  const pushEnabledAt =
    body.pushEnabledAt === null ? null : timestamp(body.pushEnabledAt);
  const updatedAt = body.updatedAt === null ? null : timestamp(body.updatedAt);
  if (body.pushEnabled !== (pushEnabledAt !== null)) {
    throw new Error("Inconsistent pushEnabledAt state");
  }
  return {
    pushEnabled: body.pushEnabled,
    pushEnabledAt,
    pushAvailable: body.pushAvailable,
    updatedAt,
  };
}

/** Optional migration adapter for legacy ProviderNotification mock tests. */
export function fromProviderNotification(
  item: ProviderNotification,
): InboxNotification {
  const types = {
    newBooking: "BOOKING_CREATED",
    upcomingBooking: "SYSTEM_ANNOUNCEMENT",
    bookingCancelled: "BOOKING_CANCELLED",
    newReview: "REVIEW_RECEIVED",
    profileApproved: "PROVIDER_APPROVED",
    bookingCompleted: "BOOKING_COMPLETED",
  };
  return {
    id: item.id,
    type: types[item.kind] ?? "SYSTEM_ANNOUNCEMENT",
    title: item.title,
    body: item.body,
    createdAt: item.createdAt,
    readAt: item.readAt,
    target: item.bookingId ? { type: "BOOKING", id: item.bookingId } : null,
  };
}
