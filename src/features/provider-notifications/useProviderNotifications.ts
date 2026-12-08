"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { ApiError, isRequestCancelled } from "../../lib/api/errors";
import { formatMessage, vi } from "../../lib/locale";
import {
  getNotificationById,
  getUnreadNotificationCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  notificationApiMessage,
  subscribeInboxRefresh,
  type NotificationApiDeps,
} from "../notifications/liveApi";
import {
  isValidBigIntId,
  maxNotificationId,
  type InboxNotification,
  type ReadFilter,
} from "../notifications/model";
import {
  evaluateProviderSessionBoundary,
  type ProviderSessionSnapshot,
} from "../provider-workspace/lifecycle";
import { useSession } from "../session/SessionProvider";

const liveText = vi.provider.notifications.live;
const feedbackText = vi.provider.notifications.feedback;
const errorText = vi.provider.notifications.errors;

export type ProviderNotificationCommand =
  | { type: "open" | "read"; id: string }
  | { type: "readAll" };

export type ProviderNotificationFeedback = {
  outcome: "success" | "error";
  message: string;
};

export type ProviderNotificationsSnapshot = {
  identity: string | null;
  canFetch: boolean;
  hidePrivateData: boolean;
  unreadCount: number;
  unreadLoaded: boolean;
  recentItems: InboxNotification[];
  recentHasMore: boolean;
  recentStatus: "idle" | "loading" | "ready" | "error";
  recentError: string | null;
  items: InboxNotification[];
  filter: ReadFilter;
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  maxId: string | null;
  loadStatus: "idle" | "loading" | "ready" | "error";
  pending: ProviderNotificationCommand | null;
  failedCommand: ProviderNotificationCommand | null;
  selected: InboxNotification | null;
  feedback: ProviderNotificationFeedback | null;
};

const DEFAULT_LIMIT = 20;
const DROPDOWN_LIMIT = 5;

function createEmptySnapshot(): ProviderNotificationsSnapshot {
  return {
    identity: null,
    canFetch: false,
    hidePrivateData: true,
    unreadCount: 0,
    unreadLoaded: false,
    recentItems: [],
    recentHasMore: false,
    recentStatus: "idle",
    recentError: null,
    items: [],
    filter: "all",
    page: 1,
    limit: DEFAULT_LIMIT,
    totalItems: 0,
    totalPages: 0,
    hasNextPage: false,
    hasPreviousPage: false,
    maxId: null,
    loadStatus: "idle",
    pending: null,
    failedCommand: null,
    selected: null,
    feedback: null,
  };
}

/**
 * Shared live store synchronizing NotificationDropdown (Header) and
 * ProviderNotificationsPage (/dashboard/notifications) for the active PROVIDER_OWNER.
 */
export class ProviderNotificationsStore {
  private snapshot: ProviderNotificationsSnapshot = createEmptySnapshot();
  private listeners = new Set<() => void>();
  private dropdownController: AbortController | null = null;
  private pageController: AbortController | null = null;
  private unreadController: AbortController | null = null;
  private commandController: AbortController | null = null;
  private lastFailedReadAllUpToId: string | null = null;

  constructor(private readonly deps?: NotificationApiDeps) {}

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private patch(next: Partial<ProviderNotificationsSnapshot>) {
    this.snapshot = { ...this.snapshot, ...next };
    this.listeners.forEach((listener) => listener());
  }

  private abortAll() {
    this.dropdownController?.abort();
    this.dropdownController = null;
    this.pageController?.abort();
    this.pageController = null;
    this.unreadController?.abort();
    this.unreadController = null;
    this.commandController?.abort();
    this.commandController = null;
  }

  syncSession = (session: ProviderSessionSnapshot): void => {
    const boundary = evaluateProviderSessionBoundary(
      this.snapshot.identity,
      session,
    );

    if (boundary.resetPrivateState) {
      this.abortAll();
      this.lastFailedReadAllUpToId = null;
      const wasClean =
        this.snapshot.identity === null &&
        !this.snapshot.canFetch &&
        this.snapshot.items.length === 0 &&
        this.snapshot.recentItems.length === 0 &&
        !this.snapshot.unreadLoaded &&
        this.snapshot.loadStatus === "idle" &&
        this.snapshot.recentStatus === "idle" &&
        this.snapshot.selected === null;

      if (!boundary.canFetchPrivate) {
        if (!wasClean) {
          this.snapshot = createEmptySnapshot();
          this.listeners.forEach((listener) => listener());
        }
        return;
      }

      // Switched directly from one PROVIDER_OWNER identity to another.
      this.snapshot = {
        ...createEmptySnapshot(),
        identity: boundary.identity,
        canFetch: true,
        hidePrivateData: false,
      };
      this.listeners.forEach((listener) => listener());
      void this.loadDropdown();
      return;
    }

    if (!boundary.canFetchPrivate) {
      this.abortAll();
      if (
        this.snapshot.canFetch ||
        !this.snapshot.hidePrivateData ||
        (boundary.closeDialog && this.snapshot.selected !== null)
      ) {
        this.patch({
          canFetch: false,
          hidePrivateData: boundary.hidePrivateData,
          selected: boundary.closeDialog ? null : this.snapshot.selected,
          pending: null,
        });
      }
      return;
    }

    const becameActive =
      this.snapshot.identity !== boundary.identity || !this.snapshot.canFetch;
    if (becameActive) {
      this.patch({
        identity: boundary.identity,
        canFetch: true,
        hidePrivateData: false,
      });
      if (this.snapshot.recentStatus === "idle" && !this.snapshot.unreadLoaded) {
        void this.loadDropdown();
      }
    }
  };

  refreshUnreadCount = async (): Promise<boolean> => {
    const expectedIdentity = this.snapshot.identity;
    if (!this.snapshot.canFetch || !expectedIdentity) return false;
    this.unreadController?.abort();
    const controller = new AbortController();
    this.unreadController = controller;
    try {
      const result = await getUnreadNotificationCount(
        { signal: controller.signal },
        this.deps,
      );
      if (
        controller.signal.aborted ||
        this.unreadController !== controller ||
        this.snapshot.identity !== expectedIdentity
      ) {
        return false;
      }
      this.patch({
        unreadCount: result.unreadCount,
        unreadLoaded: true,
      });
      return true;
    } catch {
      return false;
    } finally {
      if (this.unreadController === controller) {
        this.unreadController = null;
      }
    }
  };

  loadDropdown = async (): Promise<boolean> => {
    const expectedIdentity = this.snapshot.identity;
    if (!this.snapshot.canFetch || !expectedIdentity) return false;
    this.dropdownController?.abort();
    const controller = new AbortController();
    this.dropdownController = controller;

    if (this.snapshot.recentStatus === "idle") {
      this.patch({ recentStatus: "loading", recentError: null });
    } else {
      this.patch({ recentError: null });
    }

    try {
      const [pageData, unreadData] = await Promise.all([
        listNotifications(
          { page: 1, limit: DROPDOWN_LIMIT, status: "all", maxId: null },
          { signal: controller.signal },
          this.deps,
        ),
        getUnreadNotificationCount({ signal: controller.signal }, this.deps),
      ]);

      if (
        controller.signal.aborted ||
        this.dropdownController !== controller ||
        this.snapshot.identity !== expectedIdentity
      ) {
        return false;
      }

      this.patch({
        recentItems: pageData.items,
        recentHasMore: pageData.meta.totalItems > pageData.items.length,
        recentStatus: "ready",
        recentError: null,
        unreadCount: unreadData.unreadCount,
        unreadLoaded: true,
        maxId: maxNotificationId(pageData.items, this.snapshot.maxId),
      });
      return true;
    } catch (error) {
      if (
        controller.signal.aborted ||
        this.dropdownController !== controller ||
        this.snapshot.identity !== expectedIdentity ||
        isRequestCancelled(error)
      ) {
        return false;
      }
      this.patch({
        recentStatus:
          this.snapshot.recentItems.length > 0 ? "ready" : "error",
        recentError: notificationApiMessage(error, liveText.dropdownError),
      });
      return false;
    } finally {
      if (this.dropdownController === controller) {
        this.dropdownController = null;
      }
    }
  };

  loadPage = async (
    options: {
      page?: number;
      status?: ReadFilter;
      preserveAnchor?: boolean;
    } = {},
  ): Promise<boolean> => {
    const expectedIdentity = this.snapshot.identity;
    if (!this.snapshot.canFetch || !expectedIdentity) return false;
    const nextFilter = options.status ?? this.snapshot.filter;
    const nextPage = options.page ?? 1;
    const anchor =
      options.preserveAnchor && nextPage > 1 ? this.snapshot.maxId : null;

    this.pageController?.abort();
    const controller = new AbortController();
    this.pageController = controller;

    this.patch({
      filter: nextFilter,
      page: nextPage,
      loadStatus: "loading",
      failedCommand: null,
      feedback: null,
    });

    try {
      const [pageData, unreadData] = await Promise.all([
        listNotifications(
          {
            page: nextPage,
            limit: this.snapshot.limit,
            status: nextFilter,
            maxId: anchor,
          },
          { signal: controller.signal },
          this.deps,
        ),
        getUnreadNotificationCount({ signal: controller.signal }, this.deps),
      ]);

      if (
        controller.signal.aborted ||
        this.pageController !== controller ||
        this.snapshot.identity !== expectedIdentity
      ) {
        return false;
      }

      const syncRecent = nextPage === 1 && nextFilter === "all";
      this.patch({
        items: pageData.items,
        filter: pageData.query.status,
        page: pageData.meta.page,
        limit: pageData.meta.limit,
        totalItems: pageData.meta.totalItems,
        totalPages: pageData.meta.totalPages,
        hasNextPage: pageData.meta.hasNextPage,
        hasPreviousPage: pageData.meta.hasPreviousPage,
        maxId: pageData.query.maxId,
        unreadCount: unreadData.unreadCount,
        unreadLoaded: true,
        loadStatus: "ready",
        feedback: null,
        ...(syncRecent
          ? {
              recentItems: pageData.items.slice(0, DROPDOWN_LIMIT),
              recentHasMore: pageData.meta.totalItems > DROPDOWN_LIMIT,
              recentStatus: "ready" as const,
              recentError: null,
            }
          : {}),
      });
      return true;
    } catch (error) {
      if (
        controller.signal.aborted ||
        this.pageController !== controller ||
        this.snapshot.identity !== expectedIdentity ||
        isRequestCancelled(error)
      ) {
        return false;
      }
      this.patch({
        loadStatus: "error",
        feedback: {
          outcome: "error",
          message: notificationApiMessage(error, liveText.loadFailed),
        },
      });
      return false;
    } finally {
      if (this.pageController === controller) {
        this.pageController = null;
      }
    }
  };

  setFilter = (filter: ReadFilter): Promise<boolean> => {
    return this.loadPage({ page: 1, status: filter, preserveAnchor: false });
  };

  goToPage = (page: number): Promise<boolean> => {
    if (page < 1) return Promise.resolve(false);
    return this.loadPage({
      page,
      status: this.snapshot.filter,
      preserveAnchor: page > 1,
    });
  };

  private mergeNotification(updated: InboxNotification) {
    const items = this.snapshot.items.map((item) =>
      item.id === updated.id ? updated : item,
    );
    const recentItems = this.snapshot.recentItems.map((item) =>
      item.id === updated.id ? updated : item,
    );
    const selected =
      this.snapshot.selected?.id === updated.id
        ? updated
        : this.snapshot.selected;
    return { items, recentItems, selected };
  }

  submit = async (
    command: ProviderNotificationCommand,
    capturedUpToId?: string | null,
  ): Promise<boolean> => {
    const expectedIdentity = this.snapshot.identity;
    if (
      !this.snapshot.canFetch ||
      !expectedIdentity ||
      this.commandController
    ) {
      return false;
    }

    const controller = new AbortController();
    this.commandController = controller;
    this.patch({
      pending: command,
      failedCommand: null,
      feedback: null,
    });

    try {
      if (command.type === "open") {
        if (!isValidBigIntId(command.id)) {
          this.patch({
            pending: null,
            failedCommand: null,
            feedback: { outcome: "error", message: errorText.notFound },
          });
          return false;
        }
        const existing =
          this.snapshot.items.find((item) => item.id === command.id) ??
          this.snapshot.recentItems.find((item) => item.id === command.id) ??
          null;
        let record =
          existing ??
          (await getNotificationById(
            command.id,
            { signal: controller.signal },
            this.deps,
          ));
        if (
          controller.signal.aborted ||
          this.commandController !== controller ||
          this.snapshot.identity !== expectedIdentity
        ) {
          return false;
        }
        const wasUnread = record.readAt === null;
        if (wasUnread) {
          record = await markNotificationRead(
            record.id,
            { signal: controller.signal },
            this.deps,
          );
          if (
            controller.signal.aborted ||
            this.commandController !== controller ||
            this.snapshot.identity !== expectedIdentity
          ) {
            return false;
          }
        }
        const merged = this.mergeNotification(record);
        this.patch({
          items: merged.items,
          recentItems: merged.recentItems,
          selected: record,
          unreadCount: wasUnread
            ? Math.max(0, this.snapshot.unreadCount - 1)
            : this.snapshot.unreadCount,
          unreadLoaded: true,
          pending: null,
          failedCommand: null,
          feedback: {
            outcome: "success",
            message: wasUnread
              ? feedbackText.openedAndRead
              : feedbackText.opened,
          },
        });
        if (wasUnread) {
          void this.refreshUnreadCount();
        }
        return true;
      }

      if (command.type === "read") {
        if (!isValidBigIntId(command.id)) {
          this.patch({
            pending: null,
            failedCommand: null,
            feedback: { outcome: "error", message: errorText.notFound },
          });
          return false;
        }
        const existing =
          this.snapshot.items.find((item) => item.id === command.id) ??
          this.snapshot.recentItems.find((item) => item.id === command.id) ??
          null;
        const wasUnread = !existing || existing.readAt === null;
        const updated = await markNotificationRead(
          command.id,
          { signal: controller.signal },
          this.deps,
        );
        if (
          controller.signal.aborted ||
          this.commandController !== controller ||
          this.snapshot.identity !== expectedIdentity
        ) {
          return false;
        }
        const merged = this.mergeNotification(updated);
        this.patch({
          items: merged.items,
          recentItems: merged.recentItems,
          selected: merged.selected,
          unreadCount: wasUnread
            ? Math.max(0, this.snapshot.unreadCount - 1)
            : this.snapshot.unreadCount,
          unreadLoaded: true,
          pending: null,
          failedCommand: null,
          feedback: {
            outcome: "success",
            message: feedbackText.read,
          },
        });
        void this.refreshUnreadCount();
        return true;
      }

      // command.type === "readAll"
      const upToId =
        capturedUpToId !== undefined
          ? capturedUpToId
          : maxNotificationId(
              [...this.snapshot.items, ...this.snapshot.recentItems],
              this.snapshot.maxId,
            );
      this.lastFailedReadAllUpToId = upToId;
      const result = await markAllNotificationsRead(
        upToId ?? undefined,
        { signal: controller.signal },
        this.deps,
      );
      if (
        controller.signal.aborted ||
        this.commandController !== controller ||
        this.snapshot.identity !== expectedIdentity
      ) {
        return false;
      }
      const nowIso = new Date().toISOString();
      const bound = upToId ? BigInt(upToId) : null;
      const markIfBounded = (item: InboxNotification) =>
        item.readAt === null &&
        (bound === null ||
          (isValidBigIntId(item.id) && BigInt(item.id) <= bound))
          ? { ...item, readAt: nowIso }
          : item;

      this.lastFailedReadAllUpToId = null;
      this.patch({
        items: this.snapshot.items.map(markIfBounded),
        recentItems: this.snapshot.recentItems.map(markIfBounded),
        selected: this.snapshot.selected
          ? markIfBounded(this.snapshot.selected)
          : null,
        unreadCount: result.unreadCount,
        unreadLoaded: true,
        pending: null,
        failedCommand: null,
        feedback: {
          outcome: "success",
          message:
            result.markedCount > 0
              ? formatMessage(liveText.allRead, { count: result.markedCount })
              : liveText.allReadNone,
        },
      });
      return true;
    } catch (error) {
      if (
        controller.signal.aborted ||
        this.commandController !== controller ||
        this.snapshot.identity !== expectedIdentity ||
        isRequestCancelled(error)
      ) {
        return false;
      }
      if (error instanceof ApiError && error.status === 404) {
        this.patch({
          pending: null,
          failedCommand: null,
          feedback: { outcome: "error", message: errorText.notFound },
        });
        return false;
      }
      const fallback =
        command.type === "open" ? liveText.openFailed : liveText.updateFailed;
      this.patch({
        pending: null,
        failedCommand: command,
        feedback: {
          outcome: "error",
          message: notificationApiMessage(error, fallback),
        },
      });
      return false;
    } finally {
      if (this.commandController === controller) {
        this.commandController = null;
      }
    }
  };

  retry = (): Promise<boolean> => {
    const failed = this.snapshot.failedCommand;
    if (!failed) return Promise.resolve(false);
    if (failed.type === "readAll") {
      return this.submit(failed, this.lastFailedReadAllUpToId);
    }
    return this.submit(failed);
  };

  closeDialog = () => {
    if (this.snapshot.selected !== null) {
      this.patch({ selected: null });
    }
  };

  /**
   * Live refresh triggered by foreground push / cross-tab BroadcastChannel.
   * Always refreshes Header dropdown/badge and reloads page 1 when /dashboard/notifications is active.
   */
  handlePushRefresh = (): void => {
    if (!this.snapshot.canFetch || !this.snapshot.identity) return;
    if (
      this.snapshot.loadStatus === "ready" &&
      this.snapshot.page === 1 &&
      !this.commandController
    ) {
      void this.loadPage({
        page: 1,
        status: this.snapshot.filter,
        preserveAnchor: false,
      });
      if (this.snapshot.filter !== "all") {
        void this.loadDropdown();
      }
      return;
    }
    void this.loadDropdown();
  };
}

const sharedStore = new ProviderNotificationsStore();

function useSyncedProviderNotificationsStore() {
  const session = useSession();
  const state = useSyncExternalStore(
    sharedStore.subscribe,
    sharedStore.getSnapshot,
    sharedStore.getSnapshot,
  );

  useEffect(() => {
    sharedStore.syncSession(session);
  }, [session]);

  useEffect(() => {
    if (!state.canFetch || !state.identity) return;
    return subscribeInboxRefresh(() => {
      sharedStore.handlePushRefresh();
    });
  }, [state.canFetch, state.identity]);

  return { store: sharedStore, state, session };
}

export function useProviderNotificationsDropdown() {
  const { store, state } = useSyncedProviderNotificationsStore();

  const refresh = useCallback(() => {
    void store.loadDropdown();
  }, [store]);

  const markAllRead = useCallback(() => {
    void store.submit({ type: "readAll" });
  }, [store]);

  return {
    state,
    unreadCount: state.unreadCount,
    unreadLoaded: state.unreadLoaded,
    recentItems: state.recentItems,
    recentStatus: state.recentStatus,
    recentError: state.recentError,
    busy: state.pending !== null,
    refresh,
    markAllRead,
  };
}

export function useProviderNotifications() {
  const { store, state, session } = useSyncedProviderNotificationsStore();
  const ownerName =
    session.status === "authenticated"
      ? (session.session?.user?.fullName ?? null)
      : null;

  useEffect(() => {
    if (!state.canFetch || !state.identity) return;
    void store.loadPage({ page: 1, status: "all", preserveAnchor: false });
  }, [store, state.canFetch, state.identity]);

  const reload = useCallback(() => {
    void store.loadPage({
      page: 1,
      status: store.getSnapshot().filter,
      preserveAnchor: false,
    });
  }, [store]);

  const setFilter = useCallback(
    (filter: ReadFilter) => {
      void store.setFilter(filter);
    },
    [store],
  );

  const goToPage = useCallback(
    (page: number) => {
      void store.goToPage(page);
    },
    [store],
  );

  const submit = useCallback(
    (command: ProviderNotificationCommand) => {
      void store.submit(command);
    },
    [store],
  );

  const retry = useCallback(() => {
    void store.retry();
  }, [store]);

  const close = useCallback(() => {
    store.closeDialog();
  }, [store]);

  return {
    state,
    ownerName,
    unreadCount: state.unreadCount,
    filter: state.filter,
    items: state.items,
    selected: state.selected,
    reload,
    setFilter,
    goToPage,
    submit,
    retry,
    close,
  };
}
