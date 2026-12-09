import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QueryCache, queryKeys } from "../../lib/api/queryCache";
import {
  createProviderWorkspaceApi,
  decodeProviderPayment,
  type ProviderApiErrorInfo,
  type ProviderPayment,
} from "../provider-workspace/liveApi";
import {
  buildSimulatedQrTransferReference,
  clearPendingUnknownPayment,
  EMPTY_PENDING_UNKNOWN_PAYMENTS,
  generateDeterministicQrMatrix,
  getPendingUnknownPayment,
  indexPaymentsByBookingId,
  mergeUpdatedPayment,
  reconcilePaymentWithServer,
  SIMULATED_QR_SIZE,
  storePendingUnknownPayment,
} from "./paymentLogic";

const BIGINT_BOOKING_ID = "9007199254740993";
const BIGINT_PAYMENT_ID = "9007199254740999";

const SAMPLE_PAYMENT: ProviderPayment = {
  id: BIGINT_PAYMENT_ID,
  bookingId: BIGINT_BOOKING_ID,
  amount: "250000.00",
  method: "QR",
  paymentStatus: "PAID",
  paidAt: "2026-12-09T08:30:00.000Z",
  createdAt: "2026-12-09T08:30:00.000Z",
  updatedAt: "2026-12-09T08:30:00.000Z",
};

const UNKNOWN_NETWORK_ERROR: ProviderApiErrorInfo = {
  code: "NETWORK_ERROR",
  category: "uncertain",
  outcome: "unknown",
  status: null,
  retryAfterSeconds: null,
  shouldReconcile: true,
};

describe("Provider simulated payment logic & BIGINT safety", () => {
  it("preserves BIGINT > Number.MAX_SAFE_INTEGER IDs across decode, indexing, and QR reference", () => {
    const decoded = decodeProviderPayment(SAMPLE_PAYMENT, BIGINT_BOOKING_ID);
    assert.equal(decoded.id, BIGINT_PAYMENT_ID);
    assert.equal(decoded.bookingId, BIGINT_BOOKING_ID);
    assert.equal(decoded.amount, "250000.00");

    const indexed = indexPaymentsByBookingId([decoded]);
    assert.equal(indexed[BIGINT_BOOKING_ID]?.id, BIGINT_PAYMENT_ID);

    assert.equal(
      buildSimulatedQrTransferReference(BIGINT_BOOKING_ID),
      "PAWFLOW #9007199254740993",
    );

    const updated: ProviderPayment = {
      ...decoded,
      paymentStatus: "FAILED",
      paidAt: null,
    };
    const merged = mergeUpdatedPayment([decoded], updated);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].paymentStatus, "FAILED");
  });

  it("generates a deterministic 21x21 pure-vector QR matrix with finder patterns", () => {
    const m1 = generateDeterministicQrMatrix(BIGINT_BOOKING_ID, "250000.00");
    const m2 = generateDeterministicQrMatrix(BIGINT_BOOKING_ID, "250000.00");
    const mOther = generateDeterministicQrMatrix("9007199254740995", "250000.00");

    assert.equal(m1.length, SIMULATED_QR_SIZE);
    assert.equal(m1[0].length, SIMULATED_QR_SIZE);
    assert.deepEqual(m1, m2);
    assert.notDeepEqual(m1, mOther);

    // Top-left 7x7 finder corners & center
    assert.equal(m1[0][0], true);
    assert.equal(m1[0][6], true);
    assert.equal(m1[3][3], true);
    assert.equal(m1[1][1], false);
    // Quiet separator around top-left finder
    assert.equal(m1[0][7], false);
    assert.equal(m1[7][0], false);
  });

  it("preserves uncertain payment state across dialog close/reopen and reconciles accurately", () => {
    const stored = storePendingUnknownPayment(EMPTY_PENDING_UNKNOWN_PAYMENTS, {
      identity: "gen-1:30:PROVIDER_OWNER",
      bookingId: BIGINT_BOOKING_ID,
      expected: { paymentStatus: "PAID", method: "QR" },
      error: UNKNOWN_NETWORK_ERROR,
      reconcileError: null,
      reconcileNote: null,
    });

    assert.ok(
      getPendingUnknownPayment(
        stored,
        "gen-1:30:PROVIDER_OWNER",
        BIGINT_BOOKING_ID,
      ),
    );
    assert.equal(
      getPendingUnknownPayment(
        stored,
        "gen-2:30:PROVIDER_OWNER",
        BIGINT_BOOKING_ID,
      ),
      null,
    );

    assert.equal(
      reconcilePaymentWithServer(
        { paymentStatus: "PAID", method: "QR" },
        SAMPLE_PAYMENT,
      ),
      "applied",
    );
    assert.equal(
      reconcilePaymentWithServer(
        { paymentStatus: "PAID", method: "CASH" },
        SAMPLE_PAYMENT,
      ),
      "source-observed",
    );
    assert.equal(
      reconcilePaymentWithServer({ paymentStatus: "PAID", method: "QR" }, null),
      "not-found",
    );

    const cleared = clearPendingUnknownPayment(
      stored,
      "gen-1:30:PROVIDER_OWNER",
      BIGINT_BOOKING_ID,
    );
    assert.equal(
      getPendingUnknownPayment(
        cleared,
        "gen-1:30:PROVIDER_OWNER",
        BIGINT_BOOKING_ID,
      ),
      null,
    );
  });

  it("upsertProviderPayment invalidates payments, bookings, and dashboardAll cache branches", async () => {
    const cache = new QueryCache();
    cache.changeSession("30");
    cache.write(cache.ticket(queryKeys.provider.payments()), [], 60_000);
    cache.write(
      cache.ticket(queryKeys.provider.paymentByBooking(BIGINT_BOOKING_ID)),
      SAMPLE_PAYMENT,
      60_000,
    );
    cache.write(cache.ticket(queryKeys.provider.bookings()), [], 60_000);
    cache.write(
      cache.ticket(queryKeys.provider.dashboard("2026-12-01", "2026-12-31")),
      { recordedRevenue: { amount: "0.00" } },
      60_000,
    );

    let capturedMethod = "";
    let capturedPath = "";
    const api = createProviderWorkspaceApi({
      cache,
      bffRequestImpl: async (path, options, decode) => {
        capturedMethod = options?.method ?? "GET";
        capturedPath = path;
        const body = decode ? decode(SAMPLE_PAYMENT) : SAMPLE_PAYMENT;
        return { status: 200, body, headers: new Headers() };
      },
    });

    const result = await api.upsertProviderPayment(BIGINT_BOOKING_ID, {
      paymentStatus: "PAID",
      method: "QR",
    });

    assert.equal(capturedMethod, "PUT");
    assert.equal(capturedPath, `/payments/provider/booking/${BIGINT_BOOKING_ID}`);
    assert.equal(result.id, BIGINT_PAYMENT_ID);
    assert.equal(cache.read(queryKeys.provider.payments()), undefined);
    assert.equal(
      cache.read(queryKeys.provider.paymentByBooking(BIGINT_BOOKING_ID)),
      undefined,
    );
    assert.equal(cache.read(queryKeys.provider.bookings()), undefined);
    assert.equal(
      cache.read(queryKeys.provider.dashboard("2026-12-01", "2026-12-31")),
      undefined,
    );
  });
});
