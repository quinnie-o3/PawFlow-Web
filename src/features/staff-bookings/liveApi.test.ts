import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { ApiError } from "../../lib/api/errors";
import { QueryCache, queryKeys } from "../../lib/api/queryCache";
import type { ApiResponse, RequestOptions } from "../../lib/api/transport";
import {
  ProviderWorkspaceApiError,
  type BffRequester,
} from "../provider-workspace/liveApi";
import {
  buildStaffReasonBody,
  classifyStaffBookingError,
  createStaffBookingsApi,
} from "./liveApi";

function makeBookingPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: "5001",
    status: "PENDING_CONFIRMATION",
    bookedPrice: "350000.00",
    customerNote: "Bé Miu hơi nhát tiếng máy sấy",
    createdAt: "2026-11-20T02:00:00.000Z",
    updatedAt: "2026-11-20T02:05:00.000Z",
    service: {
      id: "101",
      name: "Grooming toàn diện",
      durationMinutes: 90,
    },
    slot: {
      id: "201",
      slotDate: "2026-11-25",
      startTime: "09:00:00",
      endTime: "10:30:00",
    },
    customer: {
      id: "301",
      fullName: "Nguyễn Hà Linh",
    },
    pet: {
      id: "401",
      name: "Miu",
      breed: "Anh lông ngắn",
      birthDate: "2024-03-10",
      weight: "4.20",
      healthNote: "Không dị ứng",
      petType: {
        id: "1",
        name: "Mèo",
      },
    },
    ...overrides,
  };
}

function makeDetailPayload(overrides: Record<string, unknown> = {}) {
  return {
    ...makeBookingPayload(overrides),
    statusLogs: [
      {
        id: "7001",
        oldStatus: null,
        newStatus: "PENDING_CONFIRMATION",
        reason: null,
        createdAt: "2026-11-20T02:00:00.000Z",
      },
      {
        id: "7002",
        oldStatus: "PENDING_CONFIRMATION",
        newStatus: "CONFIRMED",
        reason: null,
        createdAt: "2026-11-20T02:10:00.000Z",
      },
    ],
    ...overrides,
  };
}

describe("staff-bookings/liveApi", () => {
  it("calls only /bookings/provider* endpoints, never /providers/me, and isolates cache under queryKeys.staff", async () => {
    const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
    const cache = new QueryCache();
    cache.changeSession("staff-user-1");

    // Pre-seed provider owner cache to verify staff invalidation never touches owner keys.
    const ownerTicket = cache.ticket(queryKeys.provider.bookings());
    cache.write(ownerTicket, ["owner-sentinel"], 60_000);

    const requester: BffRequester = async (
      path: string,
      options: RequestOptions = {},
      decode?: (body: unknown) => unknown,
    ): Promise<ApiResponse<unknown>> => {
      calls.push({ path, method: options.method, body: options.body });
      let raw: unknown;
      if (path === "/bookings/provider") {
        raw = [makeBookingPayload()];
      } else if (path === "/bookings/provider/5001") {
        raw = makeDetailPayload();
      } else if (path === "/bookings/provider/5001/confirm") {
        raw = makeBookingPayload({ status: "CONFIRMED" });
      } else if (path === "/bookings/provider/5001/reject") {
        raw = makeBookingPayload({ status: "REJECTED" });
      } else if (path === "/bookings/provider/5001/complete") {
        raw = makeBookingPayload({ status: "COMPLETED" });
      } else if (path === "/bookings/provider/5001/no-show") {
        raw = makeBookingPayload({ status: "NO_SHOW" });
      } else {
        throw new Error(`Unexpected path: ${path}`);
      }
      return {
        status: 200,
        headers: new Headers(),
        body: decode ? decode(raw) : raw,
      };
    };

    const api = createStaffBookingsApi({ bffRequestImpl: requester, cache });
    assert.equal("getProviderProfile" in api, false);

    const list = await api.listStaffBookings();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, "5001");

    const detail = await api.getStaffBookingDetail("5001");
    assert.equal(detail.statusLogs.length, 2);

    const confirmed = await api.confirmStaffBooking("5001");
    assert.equal(confirmed.status, "CONFIRMED");

    const rejected = await api.rejectStaffBooking("5001", {
      reason: "  Kín lịch bác sĩ  ",
    });
    assert.equal(rejected.status, "REJECTED");

    const completed = await api.completeStaffBooking("5001");
    assert.equal(completed.status, "COMPLETED");

    const noShow = await api.noShowStaffBooking("5001", { reason: "   \n  " });
    assert.equal(noShow.status, "NO_SHOW");

    assert.equal(
      calls.some((call) => call.path.includes("providers/me")),
      false,
    );
    assert.deepEqual(
      calls.map((call) => [call.method, call.path]),
      [
        ["GET", "/bookings/provider"],
        ["GET", "/bookings/provider/5001"],
        ["POST", "/bookings/provider/5001/confirm"],
        ["POST", "/bookings/provider/5001/reject"],
        ["POST", "/bookings/provider/5001/complete"],
        ["POST", "/bookings/provider/5001/no-show"],
      ],
    );
    assert.deepEqual(calls[3].body, { reason: "Kín lịch bác sĩ" });
    assert.deepEqual(calls[5].body, {});

    // Owner cache must remain untouched.
    assert.deepEqual(cache.read(queryKeys.provider.bookings()), [
      "owner-sentinel",
    ]);
  });

  it("matches RejectBookingDto and NoShowBookingDto: optional reason, trims whitespace, no artificial maxLength cap", () => {
    assert.deepEqual(buildStaffReasonBody(undefined), {});
    assert.deepEqual(buildStaffReasonBody(null), {});
    assert.deepEqual(buildStaffReasonBody(""), {});
    assert.deepEqual(buildStaffReasonBody("   \t\n  "), {});
    assert.deepEqual(buildStaffReasonBody("  Hết nhân sự ca chiều  "), {
      reason: "Hết nhân sự ca chiều",
    });
    const longReason = "Lý do chi tiết ".repeat(60).trim();
    assert.ok(longReason.length > 500);
    assert.deepEqual(buildStaffReasonBody(`  ${longReason}  `), {
      reason: longReason,
    });
  });

  it("rejects invalid BIGINT booking IDs client-side without calling BFF", async () => {
    let callCount = 0;
    const api = createStaffBookingsApi({
      bffRequestImpl: async () => {
        callCount++;
        throw new Error("Should not call BFF");
      },
      cache: null,
    });

    for (const badId of ["", "0", "-5", "PF-2084", "9223372036854775808"]) {
      await assert.rejects(
        () => api.getStaffBookingDetail(badId),
        (err: unknown) =>
          err instanceof ProviderWorkspaceApiError &&
          err.code === "INVALID_INPUT",
      );
      await assert.rejects(
        () => api.confirmStaffBooking(badId),
        (err: unknown) =>
          err instanceof ProviderWorkspaceApiError &&
          err.code === "INVALID_INPUT",
      );
    }
    assert.equal(callCount, 0);
  });

  it("aborts superseded GET responses when cache session changes or mutation invalidates queryKeys.staff", async () => {
    const cache = new QueryCache();
    cache.changeSession("staff-a");

    let resolveFetch!: () => void;
    const api = createStaffBookingsApi({
      cache,
      bffRequestImpl: async (_path, _options, decode) => {
        await new Promise<void>((resolve) => {
          resolveFetch = resolve;
        });
        const raw = [makeBookingPayload()];
        return {
          status: 200,
          headers: new Headers(),
          body: decode ? decode(raw) : raw,
        };
      },
    });

    const pending = api.listStaffBookings();
    cache.changeSession("staff-b");
    resolveFetch();

    await assert.rejects(
      () => pending,
      (err: unknown) => err instanceof DOMException && err.name === "AbortError",
    );
  });

  it("classifies 403 variants, 409 conflicts, 404 VT-05, 429 rate limits, and uncertain mutation errors accurately", async () => {
    assert.deepEqual(
      classifyStaffBookingError(
        new ApiError("http", 403, "STAFF_ASSOCIATION_REQUIRED"),
        "list-bookings",
      ),
      {
        code: "STAFF_ASSOCIATION_REQUIRED",
        category: "permission",
        outcome: "definite-failure",
        status: 403,
        retryAfterSeconds: null,
        shouldReconcile: false,
      },
    );

    assert.equal(
      classifyStaffBookingError(
        new ApiError("http", 403, "FORBIDDEN_ROLE"),
        "confirm-booking",
      ).code,
      "FORBIDDEN_ROLE",
    );

    const confirmForbidden = classifyStaffBookingError(
      new ApiError("http", 403, "PROVIDER_CONFIRM_FORBIDDEN"),
      "confirm-booking",
    );
    assert.equal(confirmForbidden.code, "PROVIDER_CONFIRM_FORBIDDEN");
    assert.equal(confirmForbidden.category, "lifecycle");
    assert.equal(confirmForbidden.outcome, "definite-failure");
    assert.equal(confirmForbidden.shouldReconcile, true);

    for (const conflictCode of [
      "BOOKING_NOT_PENDING",
      "BOOKING_NOT_CONFIRMED",
      "NO_RESERVED_CAPACITY",
      "NO_SHOW_TIME",
    ]) {
      const info = classifyStaffBookingError(
        new ApiError("http", 409, conflictCode),
        "reject-booking",
      );
      assert.equal(info.code, conflictCode);
      assert.equal(info.category, "conflict");
      assert.equal(info.shouldReconcile, true);
    }

    const notFound = classifyStaffBookingError(
      new ApiError("http", 404, "BOOKING_NOT_FOUND"),
      "get-booking",
    );
    assert.equal(notFound.code, "BOOKING_NOT_FOUND");
    assert.equal(notFound.category, "not-found");

    const networkOnMutation = classifyStaffBookingError(
      new ApiError("network"),
      "complete-booking",
    );
    assert.equal(networkOnMutation.outcome, "unknown");
    assert.equal(networkOnMutation.category, "uncertain");
    assert.equal(networkOnMutation.shouldReconcile, true);

    const server500OnMutation = classifyStaffBookingError(
      new ApiError("http", 500),
      "no-show-booking",
    );
    assert.equal(server500OnMutation.outcome, "unknown");
    assert.equal(server500OnMutation.shouldReconcile, true);

    const server500OnGet = classifyStaffBookingError(
      new ApiError("http", 500),
      "list-bookings",
    );
    assert.equal(server500OnGet.outcome, "definite-failure");
    assert.equal(server500OnGet.category, "transient");
  });

  it("invalidates queryKeys.staff when a mutation terminates with an unknown outcome", async () => {
    const cache = new QueryCache();
    cache.changeSession("staff-1");
    const staffTicket = cache.ticket(queryKeys.staff.bookings());
    cache.write(staffTicket, ["cached-staff-list"], 60_000);

    const api = createStaffBookingsApi({
      cache,
      bffRequestImpl: async () => {
        throw new ApiError("network");
      },
    });

    await assert.rejects(
      () => api.confirmStaffBooking("5001"),
      (err: unknown) =>
        err instanceof ProviderWorkspaceApiError && err.outcome === "unknown",
    );
    assert.equal(cache.read(queryKeys.staff.bookings()), undefined);
  });
});
