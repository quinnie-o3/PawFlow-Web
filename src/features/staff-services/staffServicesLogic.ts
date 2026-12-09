import { ApiError, isRequestCancelled, throwIfCancelled } from "@/lib/api/errors";
import { createApiClient, type ApiFetch } from "@/lib/api/transport";
import { matchesSearch, normalizeSearch } from "@/lib/search";
import {
  decodePage,
  decodeProvider,
  decodeService,
  type Provider as PublicProvider,
  type Service as PublicService,
} from "../public-catalog/api";
import { validId } from "../public-catalog/query";
import type { ProviderBooking } from "../provider-workspace/liveApi";
import {
  classifyStaffBookingError,
  listStaffBookings,
} from "../staff-bookings/liveApi";

export type StaffReadonlyServiceItem = Readonly<{
  id: string;
  name: string;
  categoryName: string | null;
  durationMinutes: number;
  price: string;
  description: string | null;
  source: "public-catalog" | "booking-fallback";
}>;

export type StaffServicesResolution =
  | Readonly<{
      kind: "public-ready";
      provider: PublicProvider;
      services: readonly StaffReadonlyServiceItem[];
    }>
  | Readonly<{
      kind: "provider-not-public";
      provider: null;
      services: readonly StaffReadonlyServiceItem[];
    }>
  | Readonly<{
      kind: "no-bookings";
      provider: null;
      services: readonly [];
    }>
  | Readonly<{ kind: "association-required" }>
  | Readonly<{ kind: "forbidden-role" }>
  | Readonly<{ kind: "session-ended" }>;

export function extractDistinctServiceIdsFromBookings(
  bookings: readonly ProviderBooking[],
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const booking of bookings) {
    const serviceId = booking.service.id;
    if (validId(serviceId) && !seen.has(serviceId)) {
      seen.add(serviceId);
      ordered.push(serviceId);
    }
  }
  return ordered;
}

export function extractFallbackServicesFromBookings(
  bookings: readonly ProviderBooking[],
): StaffReadonlyServiceItem[] {
  const byId = new Map<string, StaffReadonlyServiceItem>();
  for (const booking of bookings) {
    if (!byId.has(booking.service.id)) {
      byId.set(booking.service.id, {
        id: booking.service.id,
        name: booking.service.name,
        categoryName: null,
        durationMinutes: booking.service.durationMinutes,
        price: booking.bookedPrice,
        description: null,
        source: "booking-fallback",
      });
    }
  }
  return Array.from(byId.values());
}

export function mapPublicServicesToReadonly(
  services: readonly PublicService[],
): StaffReadonlyServiceItem[] {
  return services.map((service) => ({
    id: service.id,
    name: service.name,
    categoryName: service.category.name,
    durationMinutes: service.durationMinutes,
    price: service.price,
    description: service.description,
    source: "public-catalog",
  }));
}

export function filterStaffServices(
  items: readonly StaffReadonlyServiceItem[],
  query: string,
): StaffReadonlyServiceItem[] {
  const normalized = normalizeSearch(query);
  if (!normalized) return [...items];
  return items.filter((item) =>
    matchesSearch(normalized, [
      item.name,
      item.categoryName ?? "",
      item.description ?? "",
    ]),
  );
}

const PUBLIC_SERVICE_SEARCH_ECHO = [
  "q",
  "categoryId",
  "minPrice",
  "maxPrice",
  "minRating",
  "location",
  "sort",
  "providerId",
];

export type StaffServicesLoaderDeps = Readonly<{
  listBookings?: (options: { signal?: AbortSignal }) => Promise<ProviderBooking[]>;
  fetchPublicService?: (
    serviceId: string,
    signal: AbortSignal,
  ) => Promise<PublicService>;
  fetchPublicProvider?: (
    providerId: string,
    signal: AbortSignal,
  ) => Promise<PublicProvider>;
  fetchPublicProviderServices?: (
    providerId: string,
    signal: AbortSignal,
  ) => Promise<PublicService[]>;
  apiUrl?: string;
  fetchImpl?: ApiFetch;
}>;

/**
 * Loads the staff member's facility and read-only service catalog strictly
 * through permitted endpoints:
 * 1. GET /api/bff/bookings/provider -> collect distinct service IDs.
 * 2. Public GET /services/public/:serviceId (credentials: "omit") -> resolve provider.id.
 * 3. Public GET /providers/public/:providerId &
 *    GET /services/public/search?providerId=:providerId&page=1&limit=50&sort=newest.
 *
 * NEVER calls owner-only /providers/me or /services/mine.
 */
export async function loadStaffReadonlyServices(
  signal: AbortSignal,
  deps: StaffServicesLoaderDeps = {},
): Promise<StaffServicesResolution> {
  throwIfCancelled(signal);

  const client = createApiClient({
    apiUrl: deps.apiUrl,
    fetchImpl: deps.fetchImpl,
  });

  const fetchPublicService =
    deps.fetchPublicService ??
    (async (serviceId: string, sig: AbortSignal): Promise<PublicService> => {
      if (!validId(serviceId)) throw new ApiError("http", 400);
      const res = await client.request(`/services/public/${serviceId}`, {
        credentials: "omit",
        signal: sig,
        decode: (raw) => {
          const svc = decodeService(raw);
          if (svc.id !== serviceId) throw new Error("Service ID mismatch");
          return svc;
        },
      });
      return res.body as PublicService;
    });

  const fetchPublicProvider =
    deps.fetchPublicProvider ??
    (async (providerId: string, sig: AbortSignal): Promise<PublicProvider> => {
      if (!validId(providerId)) throw new ApiError("http", 400);
      const res = await client.request(`/providers/public/${providerId}`, {
        credentials: "omit",
        signal: sig,
        decode: (raw) => {
          const prov = decodeProvider(raw);
          if (prov.id !== providerId) throw new Error("Provider ID mismatch");
          return prov;
        },
      });
      return res.body as PublicProvider;
    });

  const fetchPublicProviderServices =
    deps.fetchPublicProviderServices ??
    (async (
      providerId: string,
      sig: AbortSignal,
    ): Promise<PublicService[]> => {
      if (!validId(providerId)) throw new ApiError("http", 400);
      const wire = new URLSearchParams({
        providerId,
        page: "1",
        limit: "50",
        sort: "newest",
      });
      const res = await client.request(`/services/public/search?${wire}`, {
        credentials: "omit",
        signal: sig,
        decode: (raw) => {
          const page = decodePage(
            raw,
            decodeService,
            wire,
            PUBLIC_SERVICE_SEARCH_ECHO,
          );
          if (page.items.some((item) => item.provider.id !== providerId)) {
            throw new Error("Cross-provider service leak");
          }
          return page;
        },
      });
      return (res.body as { items: PublicService[] }).items;
    });

  let bookings: ProviderBooking[];
  try {
    bookings = await (deps.listBookings ?? listStaffBookings)({ signal });
  } catch (err) {
    if (isRequestCancelled(err) || signal.aborted) throw err;
    const info = classifyStaffBookingError(err, "list-bookings");
    if (info.outcome === "session-ended") {
      return { kind: "session-ended" };
    }
    if (info.code === "STAFF_ASSOCIATION_REQUIRED") {
      return { kind: "association-required" };
    }
    if (info.code === "FORBIDDEN_ROLE") {
      return { kind: "forbidden-role" };
    }
    throw err;
  }

  throwIfCancelled(signal);

  if (bookings.length === 0) {
    return { kind: "no-bookings", provider: null, services: [] };
  }

  const serviceIds = extractDistinctServiceIdsFromBookings(bookings);
  let resolvedProviderId: string | null = null;

  for (const serviceId of serviceIds) {
    throwIfCancelled(signal);
    try {
      const publicService = await fetchPublicService(serviceId, signal);
      resolvedProviderId = publicService.provider.id;
      break;
    } catch (err) {
      if (isRequestCancelled(err) || signal.aborted) throw err;
      if (err instanceof ApiError && err.status === 404) {
        continue;
      }
      throw err;
    }
  }

  if (!resolvedProviderId) {
    return {
      kind: "provider-not-public",
      provider: null,
      services: extractFallbackServicesFromBookings(bookings),
    };
  }

  try {
    const [provider, publicServices] = await Promise.all([
      fetchPublicProvider(resolvedProviderId, signal),
      fetchPublicProviderServices(resolvedProviderId, signal),
    ]);
    throwIfCancelled(signal);
    return {
      kind: "public-ready",
      provider,
      services: mapPublicServicesToReadonly(publicServices),
    };
  } catch (err) {
    if (isRequestCancelled(err) || signal.aborted) throw err;
    if (err instanceof ApiError && err.status === 404) {
      return {
        kind: "provider-not-public",
        provider: null,
        services: extractFallbackServicesFromBookings(bookings),
      };
    }
    throw err;
  }
}
