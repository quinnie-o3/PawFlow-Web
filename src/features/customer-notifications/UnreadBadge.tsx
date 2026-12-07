"use client";

import { vi, formatMessage } from "@/lib/locale";
import { useCustomerInbox } from "./CustomerInboxProvider";
import styles from "./inbox.module.css";

export default function UnreadBadge({
  hideWhenZero = false,
  compact = false,
}: {
  hideWhenZero?: boolean;
  compact?: boolean;
}) {
  const { state } = useCustomerInbox();
  if (!state.unreadLoaded) return null;
  const count = state.unreadCount;
  if (hideWhenZero && count === 0) return null;
  const display = count > 99 ? "99+" : String(count);
  return (
    <span
      className={compact ? styles.badgeCompact : styles.badge}
      aria-label={formatMessage(vi.customerInbox.badgeLabel, { count })}
      data-testid="unread-badge"
    >
      {display}
    </span>
  );
}
