import type { NotificationKind } from "../provider-notifications/types";

/** UI model mirrors the inbox projection; mock records are explicitly separate from API DTO validation. */
export const NOTIFICATION_TARGET_TYPES = [
  "BOOKING",
  "COMPLAINT",
  "REVIEW",
  "PROVIDER",
] as const;
export type NotificationTargetType = (typeof NOTIFICATION_TARGET_TYPES)[number];

export const NOTIFICATION_TYPES = [
  "BOOKING_CREATED",
  "BOOKING_CONFIRMED",
  "BOOKING_REJECTED",
  "BOOKING_CANCELLED",
  "BOOKING_COMPLETED",
  "BOOKING_NO_SHOW",
  "PAYMENT_STATUS_CHANGED",
  "REVIEW_RECEIVED",
  "COMPLAINT_CREATED",
  "COMPLAINT_STATUS_CHANGED",
  "PROVIDER_APPROVED",
  "PROVIDER_REJECTED",
  "PROVIDER_SUSPENDED",
  "SYSTEM_ANNOUNCEMENT",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export type NotificationPayloadValue = string | number | boolean | null;
export type NotificationPayload = Readonly<Record<string, NotificationPayloadValue>>;

export type NotificationTarget = {
  type: NotificationTargetType;
  id: string;
};

export type InboxNotification = {
  id: string;
  type: string;
  title: string;
  body: string;
  payload?: NotificationPayload;
  createdAt: string;
  readAt: string | null;
  target: NotificationTarget | null;
};

export type ReadFilter = "all" | "unread" | "read";

export type UnreadCountResult = Readonly<{
  unreadCount: number;
}>;

export type ReadAllResult = Readonly<{
  markedCount: number;
  unreadCount: number;
}>;

export type NotificationPreferences = Readonly<{
  pushEnabled: boolean;
  pushEnabledAt: string | null;
  pushAvailable: boolean;
  updatedAt: string | null;
}>;

export type LiveNotificationRole =
  | "CUSTOMER"
  | "PROVIDER_OWNER"
  | "PROVIDER_STAFF"
  | "ADMIN";

export type LiveNotificationDestination =
  | { kind: "available"; href: string }
  | { kind: "none" }
  | { kind: "unsupported" };

const MAX_BIGINT_ID = BigInt("9223372036854775807");

export function isValidBigIntId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[1-9]\d{0,18}$/.test(value) &&
    BigInt(value) <= MAX_BIGINT_ID
  );
}

/** Returns the largest BIGINT ID among items, or null if none are valid BIGINT IDs. */
export function maxNotificationId(
  items: readonly Pick<InboxNotification, "id">[],
  fallback?: string | null,
): string | null {
  let max: bigint | null =
    fallback && isValidBigIntId(fallback) ? BigInt(fallback) : null;
  for (const item of items) {
    if (!isValidBigIntId(item.id)) continue;
    const current = BigInt(item.id);
    if (max === null || current > max) max = current;
  }
  return max === null ? null : max.toString();
}

export const unreadCount = (items: readonly InboxNotification[]) =>
  items.filter((item) => item.readAt === null).length;

export function selectInbox(
  items: readonly InboxNotification[],
  filter: ReadFilter,
) {
  return items.filter(
    (item) =>
      filter === "all" ||
      (filter === "unread" ? item.readAt === null : item.readAt !== null),
  );
}

/** Capture IDs when the action starts: arrivals during read-all remain unread. */
export function markCapturedRead(
  items: readonly InboxNotification[],
  ids: ReadonlySet<string>,
  readAt: string,
) {
  return items.map((item) =>
    ids.has(item.id) && item.readAt === null ? { ...item, readAt } : item,
  );
}

/** Maps all 14 backend notification types to semantic UI icon kinds. */
export function notificationIconKind(type: string): NotificationKind {
  switch (type) {
    case "BOOKING_CREATED":
      return "newBooking";
    case "BOOKING_CONFIRMED":
    case "BOOKING_COMPLETED":
      return "bookingCompleted";
    case "BOOKING_REJECTED":
    case "BOOKING_CANCELLED":
    case "BOOKING_NO_SHOW":
    case "PROVIDER_REJECTED":
    case "PROVIDER_SUSPENDED":
      return "bookingCancelled";
    case "REVIEW_RECEIVED":
      return "newReview";
    case "PROVIDER_APPROVED":
      return "profileApproved";
    case "PAYMENT_STATUS_CHANGED":
    case "COMPLAINT_CREATED":
    case "COMPLAINT_STATUS_CHANGED":
    case "SYSTEM_ANNOUNCEMENT":
    default:
      return "upcomingBooking";
  }
}

/**
 * Role-aware live deep-link resolver covering all 14 notification types and 4 target types.
 * Never appends `?catalog=demo`. Targets are navigation hints only and never grant access.
 */
export function liveNotificationDestination(
  item: Pick<InboxNotification, "type" | "target" | "payload"> | null | undefined,
  role: LiveNotificationRole,
): LiveNotificationDestination {
  if (!item || !item.target) return { kind: "none" };
  const { target, payload } = item;
  if (!isValidBigIntId(target.id)) return { kind: "none" };

  const payloadBookingId =
    payload && isValidBigIntId(payload.bookingId) ? payload.bookingId : null;

  if (role === "CUSTOMER") {
    if (target.type === "BOOKING") {
      return {
        kind: "available",
        href: "/bookings/" + encodeURIComponent(target.id),
      };
    }
    if (target.type === "COMPLAINT" || target.type === "REVIEW") {
      return {
        kind: "available",
        href: payloadBookingId
          ? "/bookings/" + encodeURIComponent(payloadBookingId)
          : "/bookings",
      };
    }
    if (target.type === "PROVIDER") {
      return {
        kind: "available",
        href: "/providers/" + encodeURIComponent(target.id),
      };
    }
    return { kind: "unsupported" };
  }

  if (role === "PROVIDER_OWNER") {
    if (target.type === "BOOKING") {
      return { kind: "available", href: "/dashboard/bookings" };
    }
    if (target.type === "REVIEW") {
      return { kind: "available", href: "/dashboard/reviews" };
    }
    if (target.type === "PROVIDER") {
      return { kind: "available", href: "/dashboard/profile" };
    }
    return { kind: "unsupported" };
  }

  if (role === "PROVIDER_STAFF") {
    if (target.type === "BOOKING") {
      return { kind: "available", href: "/staff/bookings" };
    }
    return { kind: "unsupported" };
  }

  if (role === "ADMIN") {
    if (target.type === "PROVIDER") {
      return { kind: "available", href: "/admin/providers" };
    }
    if (target.type === "REVIEW") {
      return { kind: "available", href: "/admin/reviews" };
    }
    if (target.type === "COMPLAINT") {
      return { kind: "available", href: "/admin/complaints" };
    }
    return { kind: "unsupported" };
  }

  return { kind: "unsupported" };
}

/** Demo-mode destination resolver; requires explicit verified mock IDs. */
export type VerifiedTargets = {
  providerIds: ReadonlySet<string>;
  bookingIds: ReadonlySet<string>;
};
export function notificationDestination(
  target: NotificationTarget | null,
  verified: VerifiedTargets,
):
  | { kind: "available"; href: string }
  | { kind: "none" | "missing" | "unsupported" } {
  if (!target) return { kind: "none" };
  if (target.type === "PROVIDER")
    return verified.providerIds.has(target.id)
      ? {
          kind: "available",
          href: "/providers/" + encodeURIComponent(target.id) + "?catalog=demo",
        }
      : { kind: "missing" };
  if (target.type === "BOOKING")
    return verified.bookingIds.has(target.id)
      ? { kind: "available", href: "/bookings/" + encodeURIComponent(target.id) }
      : { kind: "missing" };
  return { kind: "unsupported" };
}

/** A fixed inbox backlink is safe even after the notification is not in the current loaded page. */
export function inboxReturnHref(
  notificationId: string | null,
  pathname: string,
  items: readonly InboxNotification[],
): string | null {
  if (!notificationId || !/^[1-9]\d*$/.test(notificationId)) return null;
  const item = items.find((row) => row.id === notificationId);
  if (!item) {
    if (
      pathname === "/bookings" ||
      /^\/(bookings|providers)\/[^/?#]+$/.test(pathname)
    ) {
      return "/notifications";
    }
    return null;
  }
  const target = item.target;
  if (!target) return null;
  if (target.type === "BOOKING") {
    return pathname === "/bookings/" + encodeURIComponent(target.id)
      ? "/notifications"
      : null;
  }
  if (target.type === "PROVIDER") {
    return pathname === "/providers/" + encodeURIComponent(target.id)
      ? "/notifications"
      : null;
  }
  if (target.type === "COMPLAINT" || target.type === "REVIEW") {
    const payloadBookingId =
      item.payload && isValidBigIntId(item.payload.bookingId)
        ? item.payload.bookingId
        : null;
    if (
      pathname === "/bookings" ||
      (payloadBookingId &&
        pathname === "/bookings/" + encodeURIComponent(payloadBookingId))
    ) {
      return "/notifications";
    }
  }
  return null;
}
