"use client";

import { vi, formatMessage } from "@/lib/locale";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { LoaderCircle } from "lucide-react";
import NotificationPreferencesCard from "@/features/notifications/NotificationPreferencesCard";
import {
  useProviderNotifications,
  type ProviderNotificationCommand,
} from "../useProviderNotifications";
import NotificationDetailsDialog from "./NotificationDetailsDialog";
import NotificationsFeedback from "./NotificationsFeedback";
import NotificationsList from "./NotificationsList";
import NotificationsToolbar from "./NotificationsToolbar";
import styles from "../notifications.module.css";

const liveCopy = vi.provider.notifications.live;

/** `openId` comes from /dashboard/notifications/details/[id] and opens that notification once data is ready. */
export default function ProviderNotificationsPage({
  openId,
}: {
  openId?: string;
}) {
  const router = useRouter();
  const notifications = useProviderNotifications();
  const { state } = notifications;
  const trigger = useRef<HTMLElement | null>(null);
  const openRequested = useRef<string | null>(null);
  const busy = state.loadStatus === "loading" || !!state.pending;

  useEffect(() => {
    if (state.pending || !state.feedback || state.selected) return;
    const frame = window.requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        document.getElementById("notifications-title")?.focus();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [state.pending, state.feedback, state.selected]);

  useEffect(() => {
    if (
      !openId ||
      !state.canFetch ||
      state.loadStatus !== "ready" ||
      state.pending ||
      openRequested.current === openId
    ) {
      return;
    }
    openRequested.current = openId;
    notifications.submit({ type: "open", id: openId });
  }, [openId, state.canFetch, state.loadStatus, state.pending, notifications]);

  function submit(command: ProviderNotificationCommand) {
    trigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    notifications.submit(command);
  }

  function closeDialog() {
    notifications.close();
    if (openId) {
      router.replace("/dashboard/notifications", { scroll: false });
      return;
    }
    window.requestAnimationFrame(() => {
      const target = trigger.current;
      if (target?.isConnected && !target.matches(":disabled")) target.focus();
      else document.getElementById("notifications-title")?.focus();
    });
  }

  const showLoading =
    state.loadStatus === "loading" ||
    (state.loadStatus === "idle" && state.canFetch);

  return (
    <div className={styles.page} lang="vi">
      <div className={styles.providerTab}>
        {vi.provider.notifications.page.providerTab}
      </div>
      <header className={styles.intro}>
        <div>
          <h1 id="notifications-title" tabIndex={-1}>
            {vi.provider.notifications.page.title}
          </h1>
          <p>{liveCopy.description}</p>
        </div>
        <p
          className={styles.unreadCount}
          role="status"
          aria-label={vi.provider.notifications.page.unreadLabel}
          data-testid="provider-page-unread-count"
        >
          {state.unreadLoaded || state.loadStatus === "ready"
            ? formatMessage(vi.provider.notifications.page.unreadCount, {
                count: String(notifications.unreadCount).padStart(2, "0"),
              })
            : showLoading
              ? vi.provider.notifications.page.loadingShort
              : vi.provider.notifications.page.loadUnavailable}
        </p>
      </header>

      <section
        className={styles.listCard}
        aria-labelledby="notifications-list-title"
        aria-busy={busy}
      >
        <div className={styles.listHeading}>
          <h2 id="notifications-list-title">
            {vi.provider.notifications.page.listTitle}
          </h2>
          <p>{liveCopy.scopeDescription}</p>
        </div>
        <NotificationsToolbar
          filter={notifications.filter}
          onFilter={notifications.setFilter}
          unreadCount={notifications.unreadCount}
          disabled={busy || state.loadStatus !== "ready"}
          onReadAll={() => submit({ type: "readAll" })}
        />
        {showLoading ? (
          <p className={styles.loading} role="status">
            <LoaderCircle aria-hidden="true" size={22} />
            {vi.provider.notifications.page.loading}
          </p>
        ) : state.loadStatus === "error" ? (
          <div className={styles.empty}>
            <h3>{vi.provider.notifications.page.loadFailed}</h3>
            <p role="alert">{state.feedback?.message}</p>
            <button
              type="button"
              className={styles.softButton}
              onClick={notifications.reload}
            >
              {vi.provider.notifications.page.retryLoad}
            </button>
          </div>
        ) : (
          <>
            {state.feedback && (
              <NotificationsFeedback
                feedback={state.feedback}
                canRetry={!!state.failedCommand && !busy}
                onRetry={notifications.retry}
              />
            )}
            {state.pending && (
              <p className={styles.pending} role="status">
                {state.pending.type === "open"
                  ? vi.provider.notifications.page.opening
                  : vi.provider.notifications.page.updatingRead}
              </p>
            )}
            <NotificationsList
              notifications={notifications.items}
              hasActiveFilter={notifications.filter !== "all"}
              disabled={busy}
              pendingId={
                state.pending?.type === "readAll"
                  ? undefined
                  : state.pending?.id
              }
              onOpen={(id) => submit({ type: "open", id })}
              onRead={(id) => submit({ type: "read", id })}
              onClear={() => notifications.setFilter("all")}
            />
            {state.totalPages > 1 && (
              <nav className={styles.pagination} aria-label={liveCopy.listLabel}>
                <button
                  type="button"
                  className={styles.outlineButton}
                  disabled={busy || !state.hasPreviousPage}
                  onClick={() => notifications.goToPage(state.page - 1)}
                >
                  ← {vi.customerInbox.prevPage}
                </button>
                <span className={styles.pageMeta} role="status" aria-live="polite">
                  {formatMessage(liveCopy.resultCount, {
                    page: state.page,
                    totalPages: state.totalPages,
                    visible: notifications.items.length,
                    total: state.totalItems,
                  })}
                </span>
                <button
                  type="button"
                  className={styles.outlineButton}
                  disabled={busy || !state.hasNextPage}
                  onClick={() => notifications.goToPage(state.page + 1)}
                >
                  {vi.customerInbox.nextPage} →
                </button>
              </nav>
            )}
            {state.totalPages <= 1 && (
              <p className={styles.resultCount} role="status" aria-live="polite">
                {formatMessage(liveCopy.resultCount, {
                  page: state.totalPages === 0 ? 1 : state.page,
                  totalPages: Math.max(1, state.totalPages),
                  visible: notifications.items.length,
                  total: state.totalItems,
                })}
              </p>
            )}
          </>
        )}
      </section>

      <NotificationPreferencesCard />

      <section
        className={styles.guidance}
        aria-labelledby="notifications-scope-title"
      >
        <h2 id="notifications-scope-title">
          {vi.provider.notifications.page.accessTitle}
        </h2>
        <p>{liveCopy.accessDescription}</p>
        <p>{liveCopy.toolbarHint}</p>
      </section>

      {notifications.selected && (
        <NotificationDetailsDialog
          notification={notifications.selected}
          recipientName={notifications.ownerName}
          onClose={closeDialog}
        />
      )}
    </div>
  );
}
