import { vi } from "@/lib/locale";
import type {
  ProviderApiErrorInfo,
  ProviderPayment,
  ProviderPaymentMethod,
  ProviderPaymentStatus,
  UpsertProviderPaymentInput,
} from "../provider-workspace/liveApi";

export const PAYMENT_STATUS_LABELS: Readonly<
  Record<ProviderPaymentStatus, string>
> = {
  UNPAID: vi.provider.bookings.payment.statuses.UNPAID,
  PAID: vi.provider.bookings.payment.statuses.PAID,
  FAILED: vi.provider.bookings.payment.statuses.FAILED,
};

export const PAYMENT_METHOD_LABELS: Readonly<
  Record<ProviderPaymentMethod, string>
> = {
  CASH: vi.provider.bookings.payment.methods.CASH,
  QR: vi.provider.bookings.payment.methods.QR,
  BANK_TRANSFER: vi.provider.bookings.payment.methods.BANK_TRANSFER,
  OTHER: vi.provider.bookings.payment.methods.OTHER,
};

export const SIMULATED_QR_SIZE = 21;

export type PendingUnknownPaymentEntry = Readonly<{
  identity: string;
  bookingId: string;
  expected: UpsertProviderPaymentInput;
  error: ProviderApiErrorInfo;
  reconcileError: ProviderApiErrorInfo | null;
  reconcileNote: string | null;
}>;

export type PendingUnknownPaymentMap = Readonly<{
  identity: string | null;
  byBookingId: Readonly<Record<string, PendingUnknownPaymentEntry>>;
}>;

export const EMPTY_PENDING_UNKNOWN_PAYMENTS: PendingUnknownPaymentMap = {
  identity: null,
  byBookingId: {},
};

export type PaymentReconcileOutcome =
  | "applied"
  | "source-observed"
  | "not-found";

export function indexPaymentsByBookingId(
  payments: readonly ProviderPayment[],
): Readonly<Record<string, ProviderPayment>> {
  const map: Record<string, ProviderPayment> = {};
  for (const item of payments) {
    map[item.bookingId] = item;
  }
  return map;
}

export function mergeUpdatedPayment(
  payments: readonly ProviderPayment[],
  updated: ProviderPayment,
): ProviderPayment[] {
  let replaced = false;
  const next = payments.map((item) => {
    if (item.bookingId === updated.bookingId || item.id === updated.id) {
      replaced = true;
      return updated;
    }
    return item;
  });
  return replaced ? next : [updated, ...next];
}

export function buildSimulatedQrTransferReference(bookingId: string): string {
  return `PAWFLOW #${bookingId}`;
}

function hashSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h === 0 ? 0x9e3779b9 : h;
}

function isFinderCell(row: number, col: number, size: number): boolean | null {
  const origins: readonly (readonly [number, number])[] = [
    [0, 0],
    [0, size - 7],
    [size - 7, 0],
  ];
  for (const [r0, c0] of origins) {
    const dr = row - r0;
    const dc = col - c0;
    if (dr >= -1 && dr <= 7 && dc >= -1 && dc <= 7) {
      if (dr < 0 || dr > 6 || dc < 0 || dc > 6) {
        return false; // quiet separator around finder pattern
      }
      const onOuterBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const onInnerSquare = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      return onOuterBorder || onInnerSquare;
    }
  }
  return null;
}

/**
 * Generates a deterministic 21x21 pure-vector QR-style matrix from
 * `bookingId` (string BIGINT) and `amount` (NUMERIC string).
 * Zero external image fetches, zero CSP exceptions, never coerces BIGINT IDs.
 */
export function generateDeterministicQrMatrix(
  bookingId: string,
  amount: string,
): readonly (readonly boolean[])[] {
  const size = SIMULATED_QR_SIZE;
  let state = hashSeed(`pawflow-sim-qr:${bookingId}:${amount}`);
  const nextBit = (): boolean => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return (state & 1) === 1;
  };

  const rows: boolean[][] = [];
  for (let r = 0; r < size; r += 1) {
    const row: boolean[] = [];
    for (let c = 0; c < size; c += 1) {
      const finder = isFinderCell(r, c, size);
      if (finder !== null) {
        row.push(finder);
        continue;
      }
      if (r === 6 || c === 6) {
        row.push((r + c) % 2 === 0);
        continue;
      }
      row.push(nextBit());
    }
    rows.push(row);
  }
  return rows;
}

export function storePendingUnknownPayment(
  map: PendingUnknownPaymentMap,
  entry: PendingUnknownPaymentEntry,
): PendingUnknownPaymentMap {
  if (!entry.identity || !entry.bookingId) return map;
  const base = map.identity === entry.identity ? map.byBookingId : {};
  return {
    identity: entry.identity,
    byBookingId: {
      ...base,
      [entry.bookingId]: entry,
    },
  };
}

export function getPendingUnknownPayment(
  map: PendingUnknownPaymentMap,
  identity: string | null,
  bookingId: string | null,
): PendingUnknownPaymentEntry | null {
  if (!identity || !bookingId || map.identity !== identity) return null;
  return Object.hasOwn(map.byBookingId, bookingId)
    ? map.byBookingId[bookingId]
    : null;
}

export function clearPendingUnknownPayment(
  map: PendingUnknownPaymentMap,
  identity: string | null,
  bookingId: string | null,
): PendingUnknownPaymentMap {
  if (!identity || !bookingId || map.identity !== identity) return map;
  if (!Object.hasOwn(map.byBookingId, bookingId)) return map;
  const next = { ...map.byBookingId };
  delete next[bookingId];
  return {
    identity: Object.keys(next).length > 0 ? identity : null,
    byBookingId: next,
  };
}

export function reconcilePaymentWithServer(
  expected: UpsertProviderPaymentInput,
  observed: ProviderPayment | null,
): PaymentReconcileOutcome {
  if (!observed) return "not-found";
  const statusMatches = observed.paymentStatus === expected.paymentStatus;
  const methodMatches =
    expected.method === undefined || observed.method === expected.method;
  return statusMatches && methodMatches ? "applied" : "source-observed";
}
