export type QueryKey = readonly (string | number | null)[];
const serialize = (key: QueryKey) => JSON.stringify(key);
const prefixOf = (prefix: QueryKey, key: QueryKey) => prefix.every((part, index) => key[index] === part);

export const queryKeys = {
  identity: () => ["v1", "identity"] as const,
  notifications: {
    all: () => ["v1", "notifications"] as const,
    list: (status: "all" | "unread" | "read", page: number, limit: number, maxId: string | null) => ["v1", "notifications", "list", status, page, limit, maxId] as const,
    unread: () => ["v1", "notifications", "unread"] as const,
    detail: (id: string) => ["v1", "notifications", "detail", id] as const,
    preferences: () => ["v1", "notifications", "preferences"] as const,
    pushDevices: () => ["notifications", "push-devices"] as const,
  },
  bookings: {
    all: () => ["v1", "bookings"] as const,
    mine: () => ["v1", "bookings", "mine", "list"] as const,
    detail: (id: string) => ["v1", "bookings", "mine", "detail", id] as const,
  },
  reviews: {
    all: () => ["v1", "reviews"] as const,
    mine: () => ["v1", "reviews", "mine"] as const,
  },
  complaints: {
    all: () => ["v1", "complaints"] as const,
    mine: () => ["v1", "complaints", "mine"] as const,
    detail: (id: string) => ["v1", "complaints", "mine", "detail", id] as const,
  },
  provider: {
    all: () => ["v1", "provider"] as const,
    profile: () => ["v1", "provider", "profile"] as const,
    workingHours: () => ["v1", "provider", "working-hours"] as const,
    services: () => ["v1", "provider", "services"] as const,
    availability: () => ["v1", "provider", "availability"] as const,
    bookings: () => ["v1", "provider", "bookings"] as const,
    bookingDetail: (id: string) =>
      ["v1", "provider", "bookings", "detail", id] as const,
    payments: () => ["v1", "provider", "payments"] as const,
    paymentByBooking: (bookingId: string) =>
      ["v1", "provider", "payments", "booking", bookingId] as const,
    staff: () => ["v1", "provider", "staff"] as const,
    staffDetail: (staffId: string) =>
      ["v1", "provider", "staff", "detail", staffId] as const,
    reviewsAll: () => ["v1", "provider", "reviews"] as const,
    reviews: (canonicalQuery: string) =>
      ["v1", "provider", "reviews", "list", canonicalQuery] as const,
    dashboardAll: () => ["v1", "provider", "dashboard"] as const,
    dashboard: (from: string, to: string) =>
      ["v1", "provider", "dashboard", from, to] as const,
  },
  staff: {
    all: () => ["v1", "staff"] as const,
    profile: () => ["v1", "staff", "profile"] as const,
    bookings: () => ["v1", "staff", "bookings"] as const,
    bookingDetail: (id: string) =>
      ["v1", "staff", "bookings", "detail", id] as const,
  },
  admin: {
    all: () => ["v1", "admin"] as const,
    statistics: () => ["v1", "admin", "statistics"] as const,
    providers: (status?: string | null) =>
      status
        ? (["v1", "admin", "providers", "list", status] as const)
        : (["v1", "admin", "providers"] as const),
    providerDetail: (id: string) =>
      ["v1", "admin", "providers", "detail", id] as const,
    users: (role?: string | null, status?: string | null) =>
      role || status
        ? (["v1", "admin", "users", "list", role ?? null, status ?? null] as const)
        : (["v1", "admin", "users"] as const),
    userDetail: (id: string) =>
      ["v1", "admin", "users", "detail", id] as const,
    serviceCategories: (status?: string | null) =>
      status
        ? (["v1", "admin", "service-categories", "list", status] as const)
        : (["v1", "admin", "service-categories"] as const),
    serviceCategoryDetail: (id: string) =>
      ["v1", "admin", "service-categories", "detail", id] as const,
    petTypes: (status?: string | null) =>
      status
        ? (["v1", "admin", "pet-types", "list", status] as const)
        : (["v1", "admin", "pet-types"] as const),
    petTypeDetail: (id: string) =>
      ["v1", "admin", "pet-types", "detail", id] as const,
    activityLogs: (canonicalQuery?: string) =>
      canonicalQuery
        ? (["v1", "admin", "activity-logs", "list", canonicalQuery] as const)
        : (["v1", "admin", "activity-logs"] as const),
    activityLogDetail: (id: string) =>
      ["v1", "admin", "activity-logs", "detail", id] as const,
    reviews: () => ["v1", "admin", "reviews"] as const,
    reviewDetail: (id: string) =>
      ["v1", "admin", "reviews", "detail", id] as const,
    complaints: (status?: string | null) =>
      status
        ? (["v1", "admin", "complaints", "list", status] as const)
        : (["v1", "admin", "complaints"] as const),
    complaintDetail: (id: string) =>
      ["v1", "admin", "complaints", "detail", id] as const,
    providerLookup: () => ["v1", "admin", "lookup", "providers"] as const,
    userLookup: () => ["v1", "admin", "lookup", "users"] as const,
  },
  // Pass canonical wire query strings, never draft input or credentials.
  search: (resource: "providers" | "services" | "availability", canonicalQuery: string) => ["v1", "search", resource, canonicalQuery] as const,
};
export const queryFreshness = { identity: 0, notifications: 0, availability: 0, bookings: 0, reviews: 0, complaints: 0, provider: 0, staff: 0, admin: 0, adminLookup: 60_000, publicSearch: 30_000 } as const;

/** Per app/session instance, never a server singleton. No automatic fetch or persistence. */
export class QueryCache {
  private epoch = 0;
  private scope: string | null = null;
  private entries = new Map<string, { key: QueryKey; value: unknown; expiresAt: number }>();
  constructor(private readonly capacity = 100) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError("Invalid cache capacity");
  }
  /** Call on every confirmed login/account switch/logout, even when the user id repeats. */
  changeSession(scope: string | null) { this.scope = scope; this.epoch++; this.entries.clear(); }
  ticket(key: QueryKey) { return { key, epoch: this.epoch, scope: this.scope }; }
  write<T>(ticket: ReturnType<QueryCache["ticket"]>, value: T, staleTime: number, now = Date.now()): boolean {
    if (ticket.epoch !== this.epoch || ticket.scope !== this.scope || !this.scope) return false;
    const id = serialize(ticket.key);
    this.entries.delete(id);
    this.entries.set(id, { key: [...ticket.key], value, expiresAt: now + Math.max(0, staleTime) });
    while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
    return true;
  }
  read<T>(key: QueryKey, now = Date.now()): T | undefined {
    const id = serialize(key); const entry = this.entries.get(id);
    if (!entry || entry.expiresAt <= now) { this.entries.delete(id); return undefined; }
    return entry.value as T;
  }
  invalidate(prefix: QueryKey) {
    this.epoch++; // A response started before a mutation cannot repopulate stale data.
    for (const [id, entry] of this.entries) if (prefixOf(prefix, entry.key)) this.entries.delete(id);
  }
}
