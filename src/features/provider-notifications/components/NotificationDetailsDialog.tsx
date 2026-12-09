import Link from "next/link";
import { vi, formatMessage } from "@/lib/locale";
import DashboardDialog from "@/features/provider-dashboard/components/DashboardDialog";
import { Check } from "lucide-react";
import {
  liveNotificationDestination,
  notificationIconKind,
  type InboxNotification,
} from "@/features/notifications/model";
import { localizeNotificationText } from "@/features/notifications/adapter";
import { formatNotificationDateTime } from "../notificationLogic";
import { NotificationIcon } from "./NotificationsList";
import styles from "../notifications.module.css";

const liveCopy = vi.provider.notifications.live;

function targetSummary(notification: InboxNotification): string | null {
  if (!notification.target) return null;
  const { type, id } = notification.target;
  if (type === "BOOKING") {
    return formatMessage(liveCopy.targetBooking, { id });
  }
  if (type === "PROVIDER") {
    return formatMessage(liveCopy.targetProvider, { id });
  }
  if (type === "REVIEW") {
    return formatMessage(liveCopy.targetReview, { id });
  }
  if (type === "COMPLAINT") {
    return formatMessage(liveCopy.targetComplaint, { id });
  }
  return null;
}

export default function NotificationDetailsDialog({
  notification,
  recipientName,
  onClose,
}: {
  notification: InboxNotification;
  recipientName: string | null;
  onClose: () => void;
}) {
  const destination = liveNotificationDestination(
    notification,
    "PROVIDER_OWNER",
  );
  const localized = localizeNotificationText(notification);
  const targetLabel = targetSummary(notification);
  const visitLabel =
    destination.kind === "available"
      ? destination.href === "/dashboard/bookings"
        ? liveCopy.visitBookings
        : destination.href.startsWith("/dashboard/reviews")
          ? liveCopy.visitReviews
          : liveCopy.visitProfile
      : null;

  return (
    <DashboardDialog
      title={formatMessage(vi.provider.notifications.details.title, {
        notificationId: notification.id,
      })}
      subtitle={null}
      onClose={onClose}
    >
      <div className={styles.details}>
        <div className={styles.detailHeading}>
          <NotificationIcon kind={notificationIconKind(notification.type)} />
          <h3>{localized.title}</h3>
        </div>
        <span className={styles.readBadge}>
          <Check aria-hidden="true" size={14} />
          {notification.readAt
            ? vi.provider.notifications.status.read
            : vi.provider.notifications.status.unread}
        </span>
        <dl className={styles.detailFields}>
          <div>
            <dt>{vi.provider.notifications.details.recipientLabel}</dt>
            <dd>
              {recipientName
                ? formatMessage(liveCopy.recipientValue, {
                    ownerName: recipientName,
                  })
                : liveCopy.recipientFallback}
            </dd>
          </div>
          <div>
            <dt>{vi.provider.notifications.details.timeLabel}</dt>
            <dd>
              <time dateTime={notification.createdAt}>
                {formatNotificationDateTime(notification.createdAt)}
              </time>{" "}
              · Asia/Ho_Chi_Minh (UTC+07:00)
            </dd>
          </div>
          {targetLabel && (
            <div>
              <dt>{liveCopy.targetLabel}</dt>
              <dd>{targetLabel}</dd>
            </div>
          )}
        </dl>
        <p className={styles.detailBody}>{localized.body}</p>
        {destination.kind === "available" && visitLabel ? (
          <Link
            href={destination.href}
            prefetch={false}
            className={styles.primaryLink}
            onClick={onClose}
            data-testid="provider-notification-visit-link"
          >
            {visitLabel} →
          </Link>
        ) : (
          <p className={styles.help}>
            {destination.kind === "none"
              ? liveCopy.noTarget
              : liveCopy.unsupportedTarget}
          </p>
        )}
        <button
          type="button"
          className={styles.softButton}
          onClick={onClose}
        >
          {vi.provider.notifications.details.close}
        </button>
      </div>
    </DashboardDialog>
  );
}
