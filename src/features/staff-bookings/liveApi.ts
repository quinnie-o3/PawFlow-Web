import { isRequestCancelled, throwIfCancelled } from "../../lib/api/errors";
import {
  QueryCache,
  type QueryKey,
  queryFreshness,
  queryKeys,
} from "../../lib/api/queryCache";
import { bffRequest, privateCache } from "../session/client";
import { validId } from "../public-catalog/query";
import {
  classifyProviderError,
  decodeProviderBooking,
  decodeProviderBookingDetail,
  decodeProviderBookings,
  normalizeOptionalText,
  ProviderWorkspaceApiError,
  type BffRequester,
  type ProviderApiErrorInfo,
  type ProviderBooking,
  type ProviderBookingDetail,
  type ProviderBookingReasonInput,
  type ProviderWorkspaceOperation,
} from "../provider-workspace/liveApi";

export type StaffBookingOperation = Extract<
  ProviderWorkspaceOperation,
  | "list-bookings"
  | "get-booking"
  | "confirm-booking"
  | "reject-booking"
  | "complete-booking"
  | "no-show-booking"
>;

export type StaffBookingsApiConfig = Readonly<{
  bffRequestImpl?: BffRequester;
  cache?: QueryCache | null;
}>;

export function classifyStaffBookingError(
  error: unknown,
  operation: StaffBookingOperation,
): ProviderApiErrorInfo {
  return classifyProviderError(error, operation);
}

function toStaffBookingApiError(
  error: unknown,
  operation: StaffBookingOperation,
): ProviderWorkspaceApiError {
  if (error instanceof ProviderWorkspaceApiError) return error;
  return new ProviderWorkspaceApiError(
    classifyStaffBookingError(error, operation),
    error,
  );
}

function invalidInputError(): ProviderWorkspaceApiError {
  return new ProviderWorkspaceApiError({
    code: "INVALID_INPUT",
    category: "validation",
    outcome: "definite-failure",
    status: null,
    retryAfterSeconds: null,
    shouldReconcile: false,
  });
}

function isValidOptionalReason(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

/**
 * Mirrors PawFlow-API RejectBookingDto & NoShowBookingDto:
 * `reason` is optional with no @MaxLength (PostgreSQL `text` column) and
 * trims whitespace-only input to absent/null.
 */
export function buildStaffReasonBody(
  reason: string | null | undefined,
): Record<string, unknown> {
  const normalized = normalizeOptionalText(reason);
  return normalized !== null ? { reason: normalized } : {};
}

/**
 * Dedicated live API client for PROVIDER_STAFF bookings.
 * - Uses only /api/bff/bookings/provider* endpoints (NEVER calls /providers/me).
 * - Uses isolated queryKeys.staff cache keys with queryFreshness.staff (0).
 */
export function createStaffBookingsApi(config: StaffBookingsApiConfig = {}) {
  const requestBff: BffRequester = config.bffRequestImpl ?? bffRequest;
  const cache = config.cache === undefined ? privateCache : config.cache;

  function invalidateBranches(branches: readonly QueryKey[]) {
    if (!cache) return;
    for (const branch of branches) {
      cache.invalidate(branch);
    }
  }

  async function runQuery<T>(
    operation: StaffBookingOperation,
    key: QueryKey,
    path: string,
    decode: (raw: unknown) => T,
    signal?: AbortSignal,
  ): Promise<T> {
    throwIfCancelled(signal);
    const ticket = cache ? cache.ticket(key) : null;
    try {
      const response = await requestBff(
        path,
        { method: "GET", signal },
        decode,
      );
      throwIfCancelled(signal);
      const data = response.body as T;
      if (
        cache &&
        ticket &&
        !cache.write(ticket, data, queryFreshness.staff)
      ) {
        throw new DOMException("Superseded", "AbortError");
      }
      return data;
    } catch (error) {
      if (isRequestCancelled(error)) throw error;
      throw toStaffBookingApiError(error, operation);
    }
  }

  async function runMutation<T>(
    operation: StaffBookingOperation,
    path: string,
    body: Record<string, unknown>,
    decode: (raw: unknown) => T,
    signal?: AbortSignal,
  ): Promise<T> {
    throwIfCancelled(signal);
    const invalidations = [queryKeys.staff.bookings()];
    try {
      const response = await requestBff(
        path,
        { method: "POST", body, signal },
        decode,
      );
      throwIfCancelled(signal);
      invalidateBranches(invalidations);
      return response.body as T;
    } catch (error) {
      if (isRequestCancelled(error)) throw error;
      const wrapped = toStaffBookingApiError(error, operation);
      if (wrapped.outcome === "unknown") {
        invalidateBranches(invalidations);
      }
      throw wrapped;
    }
  }

  function listStaffBookings(
    options: { signal?: AbortSignal } = {},
  ): Promise<ProviderBooking[]> {
    return runQuery(
      "list-bookings",
      queryKeys.staff.bookings(),
      "/bookings/provider",
      decodeProviderBookings,
      options.signal,
    );
  }

  async function getStaffBookingDetail(
    bookingId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ProviderBookingDetail> {
    throwIfCancelled(options.signal);
    if (!validId(bookingId)) {
      throw invalidInputError();
    }
    return runQuery(
      "get-booking",
      queryKeys.staff.bookingDetail(bookingId),
      `/bookings/provider/${bookingId}`,
      (raw) => decodeProviderBookingDetail(raw, bookingId),
      options.signal,
    );
  }

  async function confirmStaffBooking(
    bookingId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ProviderBooking> {
    throwIfCancelled(options.signal);
    if (!validId(bookingId)) {
      throw invalidInputError();
    }
    return runMutation(
      "confirm-booking",
      `/bookings/provider/${bookingId}/confirm`,
      {},
      (raw) => decodeProviderBooking(raw, bookingId),
      options.signal,
    );
  }

  async function rejectStaffBooking(
    bookingId: string,
    input: ProviderBookingReasonInput = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<ProviderBooking> {
    throwIfCancelled(options.signal);
    if (!validId(bookingId) || !isValidOptionalReason(input.reason)) {
      throw invalidInputError();
    }
    return runMutation(
      "reject-booking",
      `/bookings/provider/${bookingId}/reject`,
      buildStaffReasonBody(input.reason),
      (raw) => decodeProviderBooking(raw, bookingId),
      options.signal,
    );
  }

  async function completeStaffBooking(
    bookingId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ProviderBooking> {
    throwIfCancelled(options.signal);
    if (!validId(bookingId)) {
      throw invalidInputError();
    }
    return runMutation(
      "complete-booking",
      `/bookings/provider/${bookingId}/complete`,
      {},
      (raw) => decodeProviderBooking(raw, bookingId),
      options.signal,
    );
  }

  async function noShowStaffBooking(
    bookingId: string,
    input: ProviderBookingReasonInput = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<ProviderBooking> {
    throwIfCancelled(options.signal);
    if (!validId(bookingId) || !isValidOptionalReason(input.reason)) {
      throw invalidInputError();
    }
    return runMutation(
      "no-show-booking",
      `/bookings/provider/${bookingId}/no-show`,
      buildStaffReasonBody(input.reason),
      (raw) => decodeProviderBooking(raw, bookingId),
      options.signal,
    );
  }

  return {
    listStaffBookings,
    getStaffBookingDetail,
    confirmStaffBooking,
    rejectStaffBooking,
    completeStaffBooking,
    noShowStaffBooking,
  };
}

const defaultApi = createStaffBookingsApi();

export const listStaffBookings = defaultApi.listStaffBookings;
export const getStaffBookingDetail = defaultApi.getStaffBookingDetail;
export const confirmStaffBooking = defaultApi.confirmStaffBooking;
export const rejectStaffBooking = defaultApi.rejectStaffBooking;
export const completeStaffBooking = defaultApi.completeStaffBooking;
export const noShowStaffBooking = defaultApi.noShowStaffBooking;
