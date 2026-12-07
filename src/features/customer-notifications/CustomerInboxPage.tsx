"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Bell, Check, CheckCheck, RefreshCw } from "lucide-react";
import { vi, formatMessage } from "@/lib/locale";
import { FormFeedback } from "@/components/ui/Feedback";
import Skeleton from "@/components/ui/Skeleton";
import Toast from "@/components/ui/Toast";
import { formatNotificationDateTime } from "@/features/provider-notifications/notificationLogic";
import { NotificationIcon } from "@/features/provider-notifications/components/NotificationsList";
import { useCatalogWorkspace } from "@/features/discovery-shell/CatalogWorkspace";
import { listOwnBookings } from "@/features/customer-booking/bookingLogic";
import { useSession } from "@/features/session/SessionProvider";
import NotificationPreferencesCard from "../notifications/NotificationPreferencesCard";
import {
  liveNotificationDestination,
  notificationDestination,
  notificationIconKind,
  selectInbox,
  type InboxNotification,
  type ReadFilter,
} from "../notifications/model";
import { useCustomerInbox } from "./CustomerInboxProvider";
import styles from "./inbox.module.css";

const text = vi.customerInbox;

function buildLiveTargetHref(
  item: InboxNotification,
): string | null {
  const destination = liveNotificationDestination(item, "CUSTOMER");
  if (destination.kind !== "available") return null;
  const parsed = new URL(destination.href, "https://pawflow.invalid");
  parsed.searchParams.set("fromNotification", item.id);
  return parsed.pathname + parsed.search;
}

export default function CustomerInboxPage({
  notificationId,
}: {
  notificationId?: string;
}) {
  const { store, state } = useCustomerInbox();
  const session = useSession();
  const catalog = useCatalogWorkspace();
  const bookings = listOwnBookings(catalog.state.booking, catalog.actor);
  const [demoFilter, setDemoFilter] = useState<ReadFilter>("all");
  const attempted = useRef<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);

  const isDemo = state.mode === "demo";
  const canFetchLive =
    !isDemo &&
    session.status === "authenticated" &&
    session.session?.user?.role === "CUSTOMER";

  const filter: ReadFilter = isDemo ? demoFilter : state.filter;
  const count = state.unreadCount;
  const item = isDemo
    ? state.items.find((row) => row.id === notificationId)
    : state.detailItem?.id === notificationId
      ? state.detailItem
      : state.items.find((row) => row.id === notificationId);
  const ready = isDemo
    ? state.status === "ready"
    : notificationId
      ? state.detailStatus === "ready" || state.detailStatus === "missing"
      : state.status === "ready";
  const busy = !!state.pending;

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, [notificationId]);

  useEffect(() => {
    if (isDemo || !state.sessionReady || !state.sessionIdentity) return;
    if (notificationId) {
      void store.openDetail(notificationId);
      return;
    }
    void store.load({ page: 1, status: "all", preserveAnchor: false });
  }, [isDemo, state.sessionReady, state.sessionIdentity, notificationId, store]);

  useEffect(() => {
    if (
      isDemo &&
      notificationId &&
      item &&
      ready &&
      !busy &&
      attempted.current !== notificationId
    ) {
      attempted.current = notificationId;
      void store.read(notificationId);
    }
  }, [isDemo, notificationId, item, ready, busy, store]);

  useEffect(() => {
    if (ready && !busy && document.activeElement === document.body) {
      title.current?.focus({ preventScroll: true });
    }
  }, [ready, busy, filter]);

  const demoDestination = notificationDestination(item?.target ?? null, {
    providerIds: new Set(
      catalog.state.catalog.providers
        .filter((provider) => provider.approval === "APPROVED")
        .map((provider) => provider.id),
    ),
    bookingIds: new Set(bookings.map((booking) => booking.id)),
  });
  const demoDestinationHref =
    demoDestination.kind === "available"
      ? new URL(demoDestination.href, "https://pawflow.invalid")
      : null;
  if (demoDestinationHref && item) {
    demoDestinationHref.searchParams.set("fromInbox", item.id);
  }

  const liveDestination = item
    ? liveNotificationDestination(item, "CUSTOMER")
    : { kind: "none" as const };
  const liveDestinationHref = item ? buildLiveTargetHref(item) : null;

  const destination = isDemo ? demoDestination : liveDestination;
  const resolvedDestinationHref = isDemo
    ? demoDestinationHref
      ? demoDestinationHref.pathname + demoDestinationHref.search
      : null
    : liveDestinationHref;

  const visibleItems = isDemo ? selectInbox(state.items, filter) : state.items;
  const listHref = isDemo ? "/notifications?catalog=demo" : "/notifications";

  function handleLoad() {
    if (isDemo) {
      void store.load();
      return;
    }
    if (notificationId) {
      void store.openDetail(notificationId);
      return;
    }
    void store.load({ page: 1, status: filter, preserveAnchor: false });
  }

  function handleFilterChange(next: ReadFilter) {
    if (isDemo) {
      setDemoFilter(next);
      return;
    }
    void store.setFilter(next);
  }

  function read(id?: string) {
    void store.read(id);
  }

  const isLoadingView = notificationId
    ? isDemo
      ? state.status === "loading"
      : state.detailStatus === "loading" ||
        (state.detailStatus === "idle" && canFetchLive)
    : state.status === "loading" ||
      (!isDemo && state.status === "idle" && canFetchLive);

  return (
    <section className={styles.page} aria-labelledby="inbox-title">
      {notificationId && (
        <Link className={styles.back} href={listHref}>
          ← {text.back}
        </Link>
      )}
      <header className={styles.heading}>
        <div>
          <p className={styles.eyebrow}>PawFlow</p>
          <h1 id="inbox-title" ref={title} tabIndex={-1}>
            {notificationId ? text.detailTitle : text.title}
          </h1>
          <p>{text.subtitle}</p>
        </div>
        <span className={styles.unread} role="status" data-testid="inbox-unread-count">
          {state.unreadLoaded || ready
            ? formatMessage(text.unreadCount, { count })
            : text.loading}
        </span>
      </header>

      {isDemo && <p className={styles.mockNote}>{text.mockNote}</p>}

      <div className={styles.card} aria-busy={busy}>
        {!notificationId && (
          <div className={styles.toolbar}>
            <div className={styles.filters} aria-label={text.listLabel}>
              {(["all", "unread", "read"] as const).map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={filter === value}
                  disabled={busy}
                  onClick={() => handleFilterChange(value)}
                >
                  {text[value]}
                </button>
              ))}
            </div>
            <div className={styles.toolbarActions}>
              {!isDemo && (
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={busy}
                  onClick={handleLoad}
                >
                  <RefreshCw size={16} aria-hidden="true" />
                  {text.reloadButton}
                </button>
              )}
              <button
                type="button"
                className={styles.secondary}
                disabled={!ready || busy || count === 0}
                onClick={() => read()}
                data-testid="mark-all-read-button"
              >
                <CheckCheck size={18} aria-hidden="true" />
                {text.readAll}
              </button>
            </div>
          </div>
        )}

        <FormFeedback message={state.error?.message ?? null} className={styles.error}>
          <button
            type="button"
            className={styles.secondary}
            disabled={busy}
            onClick={() => {
              void store.retry();
            }}
          >
            {vi.sharedUi.retry}
          </button>
        </FormFeedback>

        {isLoadingView && <Skeleton label={text.loading} />}

        {isDemo && state.status === "idle" && (
          <div className={styles.empty}>
            <p>{text.cancelled}</p>
            <button type="button" className={styles.primary} onClick={handleLoad}>
              {text.reload}
            </button>
          </div>
        )}

        {busy && state.pending?.kind !== "load" && state.pending?.kind !== "detail" && (
          <p role="status" className={styles.pending}>
            {text.pending}
          </p>
        )}

        {ready &&
          (notificationId ? (
            !item ? (
              <div className={styles.empty}>
                <Bell aria-hidden="true" />
                <h2>{text.missing}</h2>
                <p>{text.missingHelp}</p>
                <Link href={listHref} className={styles.primary}>
                  {text.back}
                </Link>
              </div>
            ) : (
              <article className={styles.detail}>
                <div className={styles.detailHeading}>
                  <NotificationIcon kind={notificationIconKind(item.type)} />
                  <h2>{item.title}</h2>
                </div>
                <span className={styles.readState}>
                  {item.readAt ? (
                    <>
                      <Check size={16} aria-hidden="true" />
                      {text.read}
                    </>
                  ) : (
                    text.unread
                  )}
                </span>
                <time dateTime={item.createdAt}>
                  {formatNotificationDateTime(item.createdAt)} · {text.timeZone}
                </time>
                <p>{item.body}</p>
                {destination.kind === "available" && resolvedDestinationHref ? (
                  <Link
                    className={styles.primary}
                    href={resolvedDestinationHref}
                    data-testid="notification-detail-visit-link"
                  >
                    {text.visit} →
                  </Link>
                ) : (
                  <FormFeedback
                    tone="status"
                    className={styles.notice}
                    message={
                      destination.kind === "none"
                        ? text.noTarget
                        : destination.kind === "missing"
                          ? text.unavailableTarget
                          : text.unsupportedTarget
                    }
                  />
                )}
                {destination.kind === "available" && (
                  <Link className={styles.back} href={listHref}>
                    {text.back}
                  </Link>
                )}
              </article>
            )
          ) : visibleItems.length === 0 ? (
            <div className={styles.empty}>
              <Bell size={36} aria-hidden="true" />
              <h2>
                {filter !== "all" || (isDemo && state.items.length > 0)
                  ? text.noResults
                  : text.empty}
              </h2>
              {filter !== "all" && (
                <button
                  type="button"
                  className={styles.secondary}
                  onClick={() => handleFilterChange("all")}
                >
                  {text.clearFilter}
                </button>
              )}
            </div>
          ) : (
            <>
              <ul className={styles.list} aria-label={text.listLabel}>
                {visibleItems.map((row) => {
                  const rowDetailHref = isDemo
                    ? "/notifications/" +
                      encodeURIComponent(row.id) +
                      "?catalog=demo"
                    : "/notifications/" + encodeURIComponent(row.id);
                  const rowVisitHref = !isDemo ? buildLiveTargetHref(row) : null;
                  return (
                    <li
                      key={row.id}
                      className={row.readAt ? styles.read : styles.unreadRow}
                      data-notification-id={row.id}
                    >
                      <NotificationIcon kind={notificationIconKind(row.type)} />
                      <div className={styles.message}>
                        <Link className={styles.titleLink} href={rowDetailHref}>
                          {row.title}
                        </Link>
                        <p>{row.body}</p>
                        <time dateTime={row.createdAt}>
                          {formatNotificationDateTime(row.createdAt)}
                        </time>
                        <span className={styles.readState}>
                          {row.readAt ? text.read : text.unread}
                        </span>
                      </div>
                      <div className={styles.rowActions}>
                        {rowVisitHref && (
                          <Link
                            className={styles.visitLink}
                            href={rowVisitHref}
                            data-testid={`notification-visit-${row.id}`}
                          >
                            {text.visit}
                          </Link>
                        )}
                        {!row.readAt && (
                          <button
                            type="button"
                            className={styles.readButton}
                            disabled={busy}
                            onClick={() => read(row.id)}
                            aria-label={text.markRead + ": " + row.title}
                            data-testid={`mark-read-${row.id}`}
                          >
                            <Check size={18} aria-hidden="true" />
                            <span>{text.markRead}</span>
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {!isDemo && state.totalPages > 1 && (
                <nav
                  className={styles.pagination}
                  aria-label={text.listLabel}
                >
                  <button
                    type="button"
                    className={styles.secondary}
                    disabled={busy || !state.hasPreviousPage}
                    onClick={() => void store.goToPage(state.page - 1)}
                  >
                    ← {text.prevPage}
                  </button>
                  <span className={styles.pageInfo} role="status">
                    {formatMessage(text.pageSummary, {
                      page: state.page,
                      totalPages: state.totalPages,
                      total: state.totalItems,
                    })}
                  </span>
                  <button
                    type="button"
                    className={styles.secondary}
                    disabled={busy || !state.hasNextPage}
                    onClick={() => void store.goToPage(state.page + 1)}
                  >
                    {text.nextPage} →
                  </button>
                </nav>
              )}
            </>
          ))}
      </div>

      {!isDemo && <NotificationPreferencesCard />}

      {isDemo && (
        <details className={styles.tools}>
          <summary>{text.tools}</summary>
          <p>{text.toolsHelp}</p>
          <div className={styles.toolRow}>
            <label>
              <input
                type="checkbox"
                checked={state.failLoad}
                disabled={busy}
                onChange={(event) =>
                  store.setFailure("load", event.target.checked)
                }
              />
              {text.failLoad}
            </label>
            <label>
              <input
                type="checkbox"
                checked={state.failUpdate}
                disabled={busy}
                onChange={(event) =>
                  store.setFailure("update", event.target.checked)
                }
              />
              {text.failUpdate}
            </label>
          </div>
          <div className={styles.toolRow}>
            <button
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={handleLoad}
            >
              {text.reload}
            </button>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => store.arrive()}
            >
              {text.add}
            </button>
            <button
              type="button"
              className={styles.secondary}
              disabled={!bookings.length}
              onClick={() => store.arrive(bookings[0]?.id)}
            >
              {text.addBooking}
            </button>
            <button
              type="button"
              className={styles.secondary}
              disabled={!busy}
              onClick={() => store.cancel()}
            >
              {text.cancel}
            </button>
            <button
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() => {
                store.reset(true);
              }}
            >
              {text.emptyAction}
            </button>
            <button
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() => {
                store.reset();
                setDemoFilter("all");
                attempted.current = null;
              }}
            >
              {text.reset}
            </button>
          </div>
          {!bookings.length && <p>{text.noBooking}</p>}
        </details>
      )}

      <Toast
        message={state.notice}
        onDismiss={() => {
          store.dismiss();
          title.current?.focus({ preventScroll: true });
        }}
      />
    </section>
  );
}
