import { vi, formatMessage } from "@/lib/locale";
import {
  Bell,
  CalendarCheck,
  CalendarClock,
  CalendarPlus,
  CalendarX,
  Check,
  Circle,
  FileCheck,
  Star,
} from "lucide-react";
import {
  notificationIconKind,
  type InboxNotification,
} from "@/features/notifications/model";
import { localizeNotificationText } from "@/features/notifications/adapter";
import { formatNotificationDateTime } from "../notificationLogic";
import type { NotificationKind } from "../types";
import styles from "../notifications.module.css";

const kindIcons = {
  newBooking: CalendarPlus,
  upcomingBooking: CalendarClock,
  bookingCancelled: CalendarX,
  newReview: Star,
  profileApproved: FileCheck,
  bookingCompleted: CalendarCheck,
};

const liveCopy = vi.provider.notifications.live;

export function NotificationIcon({ kind }: { kind: NotificationKind }) {
  const Icon = kindIcons[kind];
  return (
    <span className={`${styles.categoryIcon} ${styles[kind]}`}>
      <Icon aria-hidden="true" focusable="false" size={22} strokeWidth={2} />
    </span>
  );
}

export default function NotificationsList({
  notifications,
  hasActiveFilter,
  disabled,
  pendingId,
  onOpen,
  onRead,
  onClear,
}: {
  notifications: InboxNotification[];
  hasActiveFilter: boolean;
  disabled: boolean;
  pendingId?: string;
  onOpen: (id: string) => void;
  onRead: (id: string) => void;
  onClear: () => void;
}) {
  if (notifications.length === 0) {
    return (
      <div className={styles.empty}>
        <Bell aria-hidden="true" size={32} />
        <h3>
          {hasActiveFilter
            ? vi.provider.notifications.list.noResultsTitle
            : vi.provider.notifications.list.emptyTitle}
        </h3>
        <p>
          {hasActiveFilter
            ? liveCopy.noResultsDescription
            : liveCopy.emptyDescription}
        </p>
        {hasActiveFilter && (
          <button
            type="button"
            className={styles.softButton}
            onClick={onClear}
          >
            {vi.provider.notifications.list.clearFilters}
          </button>
        )}
      </div>
    );
  }

  return (
    <ul className={styles.list} aria-label={liveCopy.listLabel}>
      {notifications.map((item) => {
        const localized = localizeNotificationText(item);
        return (
        <li
          key={item.id}
          className={`${styles.row} ${item.readAt === null ? styles.unread : styles.read}`}
          data-notification-id={item.id}
        >
          <NotificationIcon kind={notificationIconKind(item.type)} />
          <div className={styles.message}>
            <div className={styles.messageHeading}>
              <h3>{localized.title}</h3>
              <span className={styles.readBadge}>
                {item.readAt === null ? (
                  <Circle aria-hidden="true" size={8} fill="currentColor" />
                ) : (
                  <Check aria-hidden="true" size={13} />
                )}
                {item.readAt === null
                  ? vi.provider.notifications.status.unread
                  : vi.provider.notifications.status.read}
              </span>
            </div>
            <p className={styles.body}>{localized.body}</p>
            <time dateTime={item.createdAt}>
              {formatMessage(vi.provider.notifications.list.dateTime, {
                dateTime: formatNotificationDateTime(item.createdAt),
              })}
            </time>
          </div>
          <div className={styles.rowActions}>
            <button
              type="button"
              className={styles.outlineButton}
              disabled={disabled}
              aria-label={formatMessage(
                vi.provider.notifications.list.detailLabel,
                { notificationId: item.id, title: localized.title },
              )}
              onClick={() => onOpen(item.id)}
              data-testid={`provider-open-${item.id}`}
            >
              {pendingId === item.id
                ? vi.provider.notifications.list.processing
                : vi.provider.notifications.list.details}
            </button>
            {item.readAt === null && (
              <button
                type="button"
                className={styles.textButton}
                disabled={disabled}
                aria-label={formatMessage(
                  vi.provider.notifications.list.markReadLabel,
                  { notificationId: item.id },
                )}
                onClick={() => onRead(item.id)}
                data-testid={`provider-mark-read-${item.id}`}
              >
                {vi.provider.notifications.list.markRead}
              </button>
            )}
          </div>
        </li>
        );
      })}
    </ul>
  );
}
