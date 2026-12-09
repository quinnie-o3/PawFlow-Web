"use client";

import Link from "next/link";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Bell, CheckCheck } from "lucide-react";
import { vi } from "@/lib/locale";
import { notificationIconKind } from "@/features/notifications/model";
import { localizeNotificationText } from "@/features/notifications/adapter";
import { formatNotificationDateTime } from "../notificationLogic";
import { useProviderNotificationsDropdown } from "../useProviderNotifications";
import { NotificationIcon } from "./NotificationsList";
import styles from "../notificationDropdown.module.css";

const viewportGutter = 16;
const copy = vi.provider.notifications.live;

export default function NotificationDropdown() {
  const id = useId();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const {
    state,
    unreadCount,
    unreadLoaded,
    recentItems,
    recentStatus,
    recentError,
    busy,
    refresh,
    markAllRead,
  } = useProviderNotificationsDropdown();

  const visibleOpen = open && !state.hidePrivateData;

  useEffect(() => {
    if (!visibleOpen) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) {
        setOpen(false);
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (root.current?.contains(document.activeElement)) {
        trigger.current?.focus();
      }
      setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [visibleOpen]);

  // Right-aligned to the bell by default; shift right only when the panel would leave the viewport.
  useLayoutEffect(() => {
    if (!visibleOpen) return;
    function place() {
      const element = panel.current;
      const anchor = root.current;
      if (!element || !anchor) return;
      const anchorRight = anchor.getBoundingClientRect().right;
      const overflow = viewportGutter - (anchorRight - element.offsetWidth);
      const room =
        document.documentElement.clientWidth - viewportGutter - anchorRight;
      element.style.setProperty(
        "--panel-shift",
        `${Math.max(0, Math.min(overflow, room))}px`,
      );
    }
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [visibleOpen]);

  function handleToggle() {
    const nextOpen = !visibleOpen;
    setOpen(nextOpen);
    if (nextOpen && state.canFetch) {
      refresh();
    }
  }

  return (
    <div
      ref={root}
      className={styles.root}
      onBlur={(event) => {
        if (
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setOpen(false);
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={styles.trigger}
        aria-label={
          unreadLoaded && unreadCount > 0
            ? `${copy.dropdownTitle}, ${unreadCount} chưa đọc`
            : copy.dropdownTitle
        }
        aria-haspopup="dialog"
        aria-expanded={visibleOpen}
        aria-controls={visibleOpen ? `${id}-panel` : undefined}
        onClick={handleToggle}
        data-testid="provider-notification-bell"
      >
        <Bell aria-hidden="true" focusable="false" size={20} strokeWidth={2} />
        {!state.hidePrivateData && unreadLoaded && unreadCount > 0 && (
          <span
            className={styles.badge}
            aria-hidden="true"
            data-testid="provider-unread-badge"
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>
      {visibleOpen && (
        <div
          ref={panel}
          id={`${id}-panel`}
          role="dialog"
          aria-modal="false"
          aria-labelledby={`${id}-title`}
          className={styles.panel}
          data-testid="provider-notification-dropdown"
        >
          <div className={styles.heading}>
            <h2 id={`${id}-title`}>{copy.dropdownTitle}</h2>
            <button
              type="button"
              className={styles.readAll}
              disabled={busy || unreadCount === 0}
              onClick={markAllRead}
            >
              <CheckCheck
                aria-hidden="true"
                focusable="false"
                size={18}
                strokeWidth={2}
              />
              {copy.dropdownReadAll}
            </button>
          </div>
          {recentStatus === "loading" && recentItems.length === 0 ? (
            <p className={styles.empty} role="status">
              {copy.dropdownLoading}
            </p>
          ) : recentStatus === "error" && recentItems.length === 0 ? (
            <div className={styles.empty}>
              <p role="alert">{recentError ?? copy.dropdownError}</p>
              <button
                type="button"
                className={styles.retryLink}
                onClick={refresh}
              >
                {copy.dropdownRetry}
              </button>
            </div>
          ) : recentItems.length === 0 ? (
            <p className={styles.empty}>{copy.dropdownEmpty}</p>
          ) : (
            <ul className={styles.list} aria-label={copy.dropdownRecentLabel}>
              {recentItems.map((item) => {
                const localized = localizeNotificationText(item);
                return (
                <li key={item.id}>
                  <Link
                    href={`/dashboard/notifications/details/${encodeURIComponent(item.id)}`}
                    prefetch={false}
                    className={`${styles.item}${item.readAt === null ? ` ${styles.unread}` : ""}`}
                    onClick={() => setOpen(false)}
                  >
                    <span className={styles.dot} aria-hidden="true" />
                    <span className={styles.icon}>
                      <NotificationIcon kind={notificationIconKind(item.type)} />
                    </span>
                    <span className={styles.text}>
                      <span className={styles.title}>
                        {localized.title}
                        {item.readAt === null && (
                          <span className={styles.srOnly}> · Chưa đọc</span>
                        )}
                      </span>
                      <span className={styles.body}>{localized.body}</span>
                    </span>
                    <time className={styles.time} dateTime={item.createdAt}>
                      {formatNotificationDateTime(item.createdAt)}
                    </time>
                  </Link>
                </li>
                );
              })}
            </ul>
          )}
          <Link
            href="/dashboard/notifications"
            prefetch={false}
            className={styles.viewAll}
            onClick={() => setOpen(false)}
            data-testid="provider-dropdown-view-all"
          >
            {copy.dropdownViewAll}
          </Link>
          <p className={styles.srOnly} role="status">
            {unreadLoaded && unreadCount === 0 ? copy.dropdownAllRead : ""}
          </p>
        </div>
      )}
    </div>
  );
}
