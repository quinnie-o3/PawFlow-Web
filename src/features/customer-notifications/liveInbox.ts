import { ApiError, isRequestCancelled } from "../../lib/api/errors";
import { vi } from "../../lib/locale";
import {
  getNotificationById,
  getUnreadNotificationCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  notificationApiMessage,
  type NotificationApiDeps,
} from "../notifications/liveApi";
import {
  isValidBigIntId,
  maxNotificationId,
  unreadCount as countUnreadItems,
  type InboxNotification,
  type ReadFilter,
} from "../notifications/model";
import { MockInbox } from "./mockInbox";

const copy = vi.customerInbox;

export type CustomerInboxMode = "live" | "demo";

export type CustomerInboxPending =
  | { kind: "load" }
  | { kind: "read"; id: string }
  | { kind: "readAll" }
  | { kind: "detail"; id: string };

export type CustomerInboxError = {
  kind: "load" | "read" | "readAll" | "detail";
  id?: string;
  message: string;
};

export type CustomerInboxSnapshot = {
  mode: CustomerInboxMode;
  sessionReady: boolean;
  sessionIdentity: string | null;
  items: InboxNotification[];
  unreadCount: number;
  unreadLoaded: boolean;
  filter: ReadFilter;
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  maxId: string | null;
  detailItem: InboxNotification | null;
  detailStatus: "idle" | "loading" | "ready" | "missing" | "error";
  status: "idle" | "loading" | "ready" | "error";
  pending: CustomerInboxPending | null;
  error: CustomerInboxError | null;
  notice: string | null;
  failLoad: boolean;
  failUpdate: boolean;
};

export interface CustomerInboxStore {
  getSnapshot: () => CustomerInboxSnapshot;
  subscribe: (listener: () => void) => () => void;
  load: (options?: {
    page?: number;
    status?: ReadFilter;
    preserveAnchor?: boolean;
  }) => Promise<boolean>;
  setFilter: (filter: ReadFilter) => Promise<boolean>;
  goToPage: (page: number) => Promise<boolean>;
  openDetail: (id: string) => Promise<boolean>;
  read: (id?: string) => Promise<boolean>;
  retry: () => Promise<boolean>;
  cancel: (announce?: boolean) => void;
  dispose: () => void;
  dismiss: () => void;
  // Demo-only helpers (no-op in live mode):
  setFailure: (kind: "load" | "update", enabled: boolean) => void;
  arrive: (bookingId?: string) => void;
  reset: (empty?: boolean) => void;
}

const DEFAULT_LIMIT = 20;

function createEmptyLiveSnapshot(
  sessionIdentity: string | null = null,
  sessionReady = false,
): CustomerInboxSnapshot {
  return {
    mode: "live",
    sessionReady,
    sessionIdentity,
    items: [],
    unreadCount: 0,
    unreadLoaded: false,
    filter: "all",
    page: 1,
    limit: DEFAULT_LIMIT,
    totalItems: 0,
    totalPages: 0,
    hasNextPage: false,
    hasPreviousPage: false,
    maxId: null,
    detailItem: null,
    detailStatus: "idle",
    status: "idle",
    pending: null,
    error: null,
    notice: null,
    failLoad: false,
    failUpdate: false,
  };
}

/**
 * Live Customer notification store backed by `/api/bff/notifications*`.
 * Strictly session-scoped: fires zero requests when unauthenticated or non-CUSTOMER,
 * and wipes all cached items and badges immediately on logout or identity switch.
 */
export class LiveCustomerInbox implements CustomerInboxStore {
  private snapshot: CustomerInboxSnapshot = createEmptyLiveSnapshot();
  private listeners = new Set<() => void>();
  private identity: string | null = null;
  private canFetch = false;
  private listController: AbortController | null = null;
  private unreadController: AbortController | null = null;
  private detailController: AbortController | null = null;
  private mutationController: AbortController | null = null;
  private lastFailedReadAllUpToId: string | null = null;

  constructor(private readonly deps?: NotificationApiDeps) {}

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private patch(patch: Partial<CustomerInboxSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private abortAll() {
    this.listController?.abort();
    this.listController = null;
    this.unreadController?.abort();
    this.unreadController = null;
    this.detailController?.abort();
    this.detailController = null;
    this.mutationController?.abort();
    this.mutationController = null;
  }

  /** Synchronizes store lifecycle with SessionProvider; immediately wipes on session change. */
  syncSession = (identity: string | null, canFetch: boolean): void => {
    if (!canFetch || !identity) {
      const hadState =
        this.identity !== null ||
        this.canFetch ||
        this.snapshot.items.length > 0 ||
        this.snapshot.unreadLoaded ||
        this.snapshot.status !== "idle" ||
        this.snapshot.detailItem !== null;
      this.abortAll();
      this.identity = null;
      this.canFetch = false;
      this.lastFailedReadAllUpToId = null;
      if (hadState) {
        this.snapshot = createEmptyLiveSnapshot();
        this.listeners.forEach((listener) => listener());
      }
      return;
    }

    if (this.identity === identity && this.canFetch) {
      return;
    }

    this.abortAll();
    this.identity = identity;
    this.canFetch = true;
    this.lastFailedReadAllUpToId = null;
    this.snapshot = createEmptyLiveSnapshot(identity, true);
    this.listeners.forEach((listener) => listener());
    void this.refreshUnreadCount();
  };

  refreshUnreadCount = async (): Promise<boolean> => {
    if (!this.canFetch || !this.identity) return false;
    const expectedIdentity = this.identity;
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
        this.identity !== expectedIdentity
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

  /**
   * Live refresh triggered by foreground push / cross-tab BroadcastChannel.
   * Refreshes unread badge immediately and reloads page 1 when inbox is ready.
   */
  handlePushRefresh = (): void => {
    if (!this.canFetch || !this.identity) return;
    if (
      this.snapshot.status === "ready" &&
      this.snapshot.page === 1 &&
      !this.mutationController
    ) {
      void this.load({
        page: 1,
        status: this.snapshot.filter,
        preserveAnchor: false,
      });
      return;
    }
    void this.refreshUnreadCount();
  };

  load = async (
    options: {
      page?: number;
      status?: ReadFilter;
      preserveAnchor?: boolean;
    } = {},
  ): Promise<boolean> => {
    if (!this.canFetch || !this.identity) return false;
    const expectedIdentity = this.identity;
    const nextFilter = options.status ?? this.snapshot.filter;
    const nextPage = options.page ?? 1;
    const anchor =
      options.preserveAnchor && nextPage > 1 ? this.snapshot.maxId : null;

    this.listController?.abort();
    const controller = new AbortController();
    this.listController = controller;

    this.patch({
      filter: nextFilter,
      page: nextPage,
      status: "loading",
      pending: { kind: "load" },
      error: null,
      notice: null,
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
        this.listController !== controller ||
        this.identity !== expectedIdentity
      ) {
        return false;
      }

      this.patch({
        items: pageData.items,
        unreadCount: unreadData.unreadCount,
        unreadLoaded: true,
        filter: pageData.query.status,
        page: pageData.meta.page,
        limit: pageData.meta.limit,
        totalItems: pageData.meta.totalItems,
        totalPages: pageData.meta.totalPages,
        hasNextPage: pageData.meta.hasNextPage,
        hasPreviousPage: pageData.meta.hasPreviousPage,
        maxId: pageData.query.maxId,
        status: "ready",
        pending: null,
        error: null,
      });
      return true;
    } catch (error) {
      if (
        controller.signal.aborted ||
        this.listController !== controller ||
        this.identity !== expectedIdentity ||
        isRequestCancelled(error)
      ) {
        return false;
      }
      this.patch({
        status: "error",
        pending: null,
        error: {
          kind: "load",
          message: notificationApiMessage(error, copy.loadError),
        },
      });
      return false;
    } finally {
      if (this.listController === controller) {
        this.listController = null;
      }
    }
  };

  setFilter = (filter: ReadFilter): Promise<boolean> => {
    return this.load({ page: 1, status: filter, preserveAnchor: false });
  };

  goToPage = (page: number): Promise<boolean> => {
    if (page < 1) return Promise.resolve(false);
    return this.load({
      page,
      status: this.snapshot.filter,
      preserveAnchor: page > 1,
    });
  };

  openDetail = async (id: string): Promise<boolean> => {
    if (!this.canFetch || !this.identity) return false;
    if (!isValidBigIntId(id)) {
      this.patch({
        detailItem: null,
        detailStatus: "missing",
        error: null,
      });
      return false;
    }

    const expectedIdentity = this.identity;
    this.detailController?.abort();
    const controller = new AbortController();
    this.detailController = controller;

    const existing = this.snapshot.items.find((row) => row.id === id) ?? null;
    this.patch({
      detailItem: existing,
      detailStatus: existing ? "ready" : "loading",
      pending: existing ? this.snapshot.pending : { kind: "detail", id },
      error: null,
    });

    try {
      const fetched =
        existing ??
        (await getNotificationById(
          id,
          { signal: controller.signal },
          this.deps,
        ));
      if (
        controller.signal.aborted ||
        this.detailController !== controller ||
        this.identity !== expectedIdentity
      ) {
        return false;
      }
      this.patch({
        detailItem: fetched,
        detailStatus: "ready",
        pending:
          this.snapshot.pending?.kind === "detail"
            ? null
            : this.snapshot.pending,
      });
      if (fetched.readAt === null) {
        await this.read(fetched.id);
      }
      return true;
    } catch (error) {
      if (
        controller.signal.aborted ||
        this.detailController !== controller ||
        this.identity !== expectedIdentity ||
        isRequestCancelled(error)
      ) {
        return false;
      }
      if (error instanceof ApiError && error.status === 404) {
        this.patch({
          detailItem: null,
          detailStatus: "missing",
          pending: null,
          error: null,
        });
        return false;
      }
      this.patch({
        detailStatus: "error",
        pending: null,
        error: {
          kind: "detail",
          id,
          message: notificationApiMessage(error, copy.loadError),
        },
      });
      return false;
    } finally {
      if (this.detailController === controller) {
        this.detailController = null;
      }
    }
  };

  read = async (id?: string, capturedUpToId?: string | null): Promise<boolean> => {
    if (!this.canFetch || !this.identity || this.mutationController) {
      return false;
    }
    const expectedIdentity = this.identity;
    const controller = new AbortController();
    this.mutationController = controller;

    if (id !== undefined) {
      if (!isValidBigIntId(id)) {
        this.mutationController = null;
        return false;
      }
      const existing =
        this.snapshot.items.find((row) => row.id === id) ??
        (this.snapshot.detailItem?.id === id ? this.snapshot.detailItem : null);
      if (existing && existing.readAt !== null) {
        this.mutationController = null;
        return true;
      }
      const wasUnread = !existing || existing.readAt === null;
      this.patch({
        pending: { kind: "read", id },
        error: null,
        notice: null,
      });

      try {
        const updated = await markNotificationRead(
          id,
          { signal: controller.signal },
          this.deps,
        );
        if (
          controller.signal.aborted ||
          this.mutationController !== controller ||
          this.identity !== expectedIdentity
        ) {
          return false;
        }
        const nextItems = this.snapshot.items.map((row) =>
          row.id === updated.id ? updated : row,
        );
        const nextDetail =
          this.snapshot.detailItem?.id === updated.id
            ? updated
            : this.snapshot.detailItem;
        const nextUnread = wasUnread
          ? Math.max(0, this.snapshot.unreadCount - 1)
          : this.snapshot.unreadCount;

        this.patch({
          items: nextItems,
          detailItem: nextDetail,
          unreadCount: nextUnread,
          unreadLoaded: true,
          pending: null,
          notice: copy.readSuccess,
        });
        void this.refreshUnreadCount();
        return true;
      } catch (error) {
        if (
          controller.signal.aborted ||
          this.mutationController !== controller ||
          this.identity !== expectedIdentity ||
          isRequestCancelled(error)
        ) {
          return false;
        }
        this.patch({
          pending: null,
          error: {
            kind: "read",
            id,
            message: notificationApiMessage(error, copy.updateError),
          },
        });
        return false;
      } finally {
        if (this.mutationController === controller) {
          this.mutationController = null;
        }
      }
    }

    // Mark all read with captured upper bound (`upToId`) from currently visible snapshot.
    const upToId =
      capturedUpToId !== undefined
        ? capturedUpToId
        : maxNotificationId(this.snapshot.items, this.snapshot.maxId);
    this.lastFailedReadAllUpToId = upToId;
    this.patch({
      pending: { kind: "readAll" },
      error: null,
      notice: null,
    });

    try {
      const result = await markAllNotificationsRead(
        upToId ?? undefined,
        { signal: controller.signal },
        this.deps,
      );
      if (
        controller.signal.aborted ||
        this.mutationController !== controller ||
        this.identity !== expectedIdentity
      ) {
        return false;
      }
      const nowIso = new Date().toISOString();
      const bound = upToId ? BigInt(upToId) : null;
      const shouldMark = (item: InboxNotification) =>
        item.readAt === null &&
        (bound === null ||
          (isValidBigIntId(item.id) && BigInt(item.id) <= bound));

      const nextItems = this.snapshot.items.map((item) =>
        shouldMark(item) ? { ...item, readAt: nowIso } : item,
      );
      const nextDetail =
        this.snapshot.detailItem && shouldMark(this.snapshot.detailItem)
          ? { ...this.snapshot.detailItem, readAt: nowIso }
          : this.snapshot.detailItem;

      this.lastFailedReadAllUpToId = null;
      this.patch({
        items: nextItems,
        detailItem: nextDetail,
        unreadCount: result.unreadCount,
        unreadLoaded: true,
        pending: null,
        notice: copy.allSuccess,
      });
      return true;
    } catch (error) {
      if (
        controller.signal.aborted ||
        this.mutationController !== controller ||
        this.identity !== expectedIdentity ||
        isRequestCancelled(error)
      ) {
        return false;
      }
      this.patch({
        pending: null,
        error: {
          kind: "readAll",
          message: notificationApiMessage(error, copy.updateError),
        },
      });
      return false;
    } finally {
      if (this.mutationController === controller) {
        this.mutationController = null;
      }
    }
  };

  retry = (): Promise<boolean> => {
    const err = this.snapshot.error;
    if (!err) return Promise.resolve(false);
    if (err.kind === "load") {
      return this.load({
        page: this.snapshot.page,
        status: this.snapshot.filter,
        preserveAnchor: this.snapshot.page > 1,
      });
    }
    if (err.kind === "detail" && err.id) {
      return this.openDetail(err.id);
    }
    if (err.kind === "read" && err.id) {
      return this.read(err.id);
    }
    if (err.kind === "readAll") {
      return this.read(undefined, this.lastFailedReadAllUpToId);
    }
    return Promise.resolve(false);
  };

  cancel = (announce = true) => {
    const hadPending = this.snapshot.pending !== null;
    this.abortAll();
    if (!hadPending) return;
    this.patch({
      pending: null,
      status: this.snapshot.status === "loading" ? "idle" : this.snapshot.status,
      error: null,
      notice: announce ? copy.cancelled : null,
    });
  };

  dispose = () => {
    this.abortAll();
  };

  dismiss = () => {
    this.patch({ notice: null });
  };

  setFailure = () => {};
  arrive = () => {};
  reset = () => {};
}

/** Wraps legacy MockInbox only when `?catalog=demo` is explicitly requested. */
export class DemoCustomerInboxAdapter implements CustomerInboxStore {
  private readonly mock = new MockInbox();
  private filter: ReadFilter = "all";
  private listeners = new Set<() => void>();
  private cached: CustomerInboxSnapshot;

  constructor() {
    this.cached = this.buildSnapshot();
    this.mock.subscribe(() => {
      this.cached = this.buildSnapshot();
      this.listeners.forEach((listener) => listener());
    });
  }

  private buildSnapshot(): CustomerInboxSnapshot {
    const raw = this.mock.getSnapshot();
    const count = countUnreadItems(raw.items);
    return {
      mode: "demo",
      sessionReady: true,
      sessionIdentity: "demo",
      items: raw.items,
      unreadCount: count,
      unreadLoaded: raw.status === "ready",
      filter: this.filter,
      page: 1,
      limit: DEFAULT_LIMIT,
      totalItems: raw.items.length,
      totalPages: raw.items.length > 0 ? 1 : 0,
      hasNextPage: false,
      hasPreviousPage: false,
      maxId: null,
      detailItem: null,
      detailStatus: raw.status === "ready" ? "ready" : "idle",
      status: raw.status,
      pending: raw.pending,
      error: raw.error,
      notice: raw.notice,
      failLoad: raw.failLoad,
      failUpdate: raw.failUpdate,
    };
  }

  getSnapshot = () => this.cached;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  load = () => this.mock.load();

  setFilter = (filter: ReadFilter) => {
    this.filter = filter;
    this.cached = this.buildSnapshot();
    this.listeners.forEach((listener) => listener());
    return Promise.resolve(true);
  };

  goToPage = () => Promise.resolve(true);

  openDetail = async (id: string) => {
    if (this.mock.getSnapshot().status === "ready") {
      await this.mock.read(id);
    }
    return true;
  };

  read = (id?: string) => this.mock.read(id);
  retry = () => this.mock.retry();
  cancel = (announce = true) => this.mock.cancel(announce);
  dispose = () => this.mock.dispose();
  dismiss = () => this.mock.dismiss();
  setFailure = (kind: "load" | "update", enabled: boolean) =>
    this.mock.setFailure(kind, enabled);
  arrive = (bookingId?: string) => this.mock.arrive(bookingId);
  reset = (empty = false) => {
    this.filter = "all";
    this.mock.reset(empty);
  };
}
