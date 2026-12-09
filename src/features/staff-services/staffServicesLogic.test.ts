import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "../../lib/api/errors";
import {
  ProviderWorkspaceApiError,
  type ProviderBooking,
} from "../provider-workspace/liveApi";
import {
  extractDistinctServiceIdsFromBookings,
  filterStaffServices,
  loadStaffReadonlyServices,
} from "./staffServicesLogic";

const BIGINT_PROVIDER_ID = "9007199254740993";
const BIGINT_SERVICE_ID = "9007199254740997";

function makeBooking(serviceId: string, serviceName: string): ProviderBooking {
  return {
    id: "5001",
    status: "CONFIRMED",
    bookedPrice: "180000.00",
    customerNote: null,
    createdAt: "2026-12-09T02:00:00.000Z",
    updatedAt: "2026-12-09T02:00:00.000Z",
    service: { id: serviceId, name: serviceName, durationMinutes: 60 },
    slot: {
      id: "901",
      slotDate: "2026-12-12",
      startTime: "09:00:00",
      endTime: "10:00:00",
    },
    customer: { id: "42", fullName: "Hà Linh" },
    pet: {
      id: "301",
      name: "Miu",
      breed: null,
      birthDate: null,
      weight: null,
      healthNote: null,
      petType: { id: "2", name: "Mèo" },
    },
  };
}

describe("Staff read-only services logic (/staff/services)", () => {
  it("resolves provider & public catalog via bookings -> /services/public/:id -> /providers/public/:id + /services/public/search", async () => {
    const calledUrls: string[] = [];
    const controller = new AbortController();

    const result = await loadStaffReadonlyServices(controller.signal, {
      apiUrl: "https://api.example/api",
      listBookings: async () => [
        makeBooking(BIGINT_SERVICE_ID, "Tắm Spa Cao Cấp"),
        makeBooking(BIGINT_SERVICE_ID, "Tắm Spa Cao Cấp"),
      ],
      fetchImpl: async (url, init) => {
        calledUrls.push(String(url));
        assert.equal(init.credentials, "omit");
        if (String(url).endsWith(`/services/public/${BIGINT_SERVICE_ID}`)) {
          return Response.json({
            id: BIGINT_SERVICE_ID,
            name: "Tắm Spa Cao Cấp",
            description: "Sữa tắm thảo dược",
            price: "180000.00",
            durationMinutes: 60,
            category: { id: "1", name: "Spa", description: null },
            provider: {
              id: BIGINT_PROVIDER_ID,
              businessName: "PawCare Center",
              address: "123 Nguyễn Văn Linh, Q7",
              description: "Chăm sóc thú cưng",
              ratingAvg: "4.80",
              ratingCount: 15,
            },
          });
        }
        if (String(url).endsWith(`/providers/public/${BIGINT_PROVIDER_ID}`)) {
          return Response.json({
            id: BIGINT_PROVIDER_ID,
            businessName: "PawCare Center",
            address: "123 Nguyễn Văn Linh, Q7",
            description: "Chăm sóc thú cưng",
            ratingAvg: "4.80",
            ratingCount: 15,
            serviceCount: 1,
            minPrice: "180000.00",
            maxPrice: "180000.00",
          });
        }
        if (
          String(url).includes(
            `/services/public/search?providerId=${BIGINT_PROVIDER_ID}&page=1&limit=50&sort=newest`,
          )
        ) {
          return Response.json({
            items: [
              {
                id: BIGINT_SERVICE_ID,
                name: "Tắm Spa Cao Cấp",
                description: "Sữa tắm thảo dược",
                price: "180000.00",
                durationMinutes: 60,
                category: { id: "1", name: "Spa", description: null },
                provider: {
                  id: BIGINT_PROVIDER_ID,
                  businessName: "PawCare Center",
                  address: "123 Nguyễn Văn Linh, Q7",
                  description: "Chăm sóc thú cưng",
                  ratingAvg: "4.80",
                  ratingCount: 15,
                },
              },
            ],
            meta: {
              page: 1,
              limit: 50,
              totalItems: 1,
              totalPages: 1,
              hasNextPage: false,
              hasPreviousPage: false,
            },
            query: {
              q: null,
              categoryId: null,
              minPrice: null,
              maxPrice: null,
              minRating: null,
              location: null,
              sort: "newest",
              providerId: BIGINT_PROVIDER_ID,
            },
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });

    assert.equal(result.kind, "public-ready");
    assert.equal(result.provider.id, BIGINT_PROVIDER_ID);
    assert.equal(result.services.length, 1);
    assert.equal(result.services[0].id, BIGINT_SERVICE_ID);
    assert.equal(
      calledUrls.some(
        (u) => u.includes("/providers/me") || u.includes("/services/mine"),
      ),
      false,
    );
    assert.equal(filterStaffServices(result.services, "thảo dược").length, 1);
    assert.equal(filterStaffServices(result.services, "không khớp").length, 0);
  });

  it("handles all 3 edge cases: provider PENDING/SUSPENDED (404 fallback), 0 bookings, and 403 lost association", async () => {
    const controller = new AbortController();

    // (a) Provider PENDING/SUSPENDED -> public 404 -> fallback services extracted from bookings
    const notPublic = await loadStaffReadonlyServices(controller.signal, {
      listBookings: async () => [
        makeBooking(BIGINT_SERVICE_ID, "Tắm Spa Cơ Bản"),
      ],
      fetchPublicService: async () => {
        throw new ApiError("http", 404);
      },
    });
    assert.equal(notPublic.kind, "provider-not-public");
    assert.equal(notPublic.services.length, 1);
    assert.equal(notPublic.services[0].source, "booking-fallback");
    assert.equal(notPublic.services[0].name, "Tắm Spa Cơ Bản");

    // (b) 0 bookings -> transparent empty state
    const noBookings = await loadStaffReadonlyServices(controller.signal, {
      listBookings: async () => [],
    });
    assert.equal(noBookings.kind, "no-bookings");
    assert.deepEqual(noBookings.services, []);

    // (c) 403 STAFF_ASSOCIATION_REQUIRED
    const lostAssoc = await loadStaffReadonlyServices(controller.signal, {
      listBookings: async () => {
        throw new ProviderWorkspaceApiError({
          code: "STAFF_ASSOCIATION_REQUIRED",
          category: "permission",
          outcome: "definite-failure",
          status: 403,
          retryAfterSeconds: null,
          shouldReconcile: false,
        });
      },
    });
    assert.equal(lostAssoc.kind, "association-required");

    assert.deepEqual(
      extractDistinctServiceIdsFromBookings([
        makeBooking("10", "A"),
        makeBooking("10", "A"),
        makeBooking(BIGINT_SERVICE_ID, "B"),
      ]),
      ["10", BIGINT_SERVICE_ID],
    );
  });
});
