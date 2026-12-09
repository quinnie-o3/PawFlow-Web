import { isIP } from "node:net";
import { apiBaseUrl } from "../../api/config";
import { createApiClient } from "../../api/transport";
import { ApiError } from "../../api/errors";
import {
  acceptCorrelationId,
  CORRELATION_ID_HEADER,
  fallbackErrorCodeForStatus,
  REQUEST_ID_HEADER,
  resolveCorrelationId,
} from "../../observability/correlation";
import { buildApiSecurityHeaders } from "../../security/headers";
import { decodeUser } from "../../../features/session/model";
import {
  sessionStore,
  sessionHash,
  SessionEnded,
  SessionBusy,
  type Session,
  type SessionStore,
  type Tokens,
} from "./store";

const MAX_BIGINT_ID = BigInt("9223372036854775807");
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

function validBigIntId(value: string): boolean {
  return /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= MAX_BIGINT_ID;
}

function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1) return false;
  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year);
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function parseDashboardRange(request: Request): { from: string; to: string } {
  const params = new URL(request.url).searchParams;
  for (const key of params.keys()) {
    if (key !== "from" && key !== "to") {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
  }
  const fromValues = params.getAll("from");
  const toValues = params.getAll("to");
  if (fromValues.length > 1 || toValues.length > 1) {
    throw new ApiError("http", 400, "INVALID_QUERY");
  }
  if (fromValues.length !== 1 || toValues.length !== 1) {
    throw new ApiError("http", 400, "INVALID_DATE_RANGE");
  }
  const [from] = fromValues;
  const [to] = toValues;
  if (!isValidCalendarDate(from) || !isValidCalendarDate(to) || from > to) {
    throw new ApiError("http", 400, "INVALID_DATE_RANGE");
  }
  return { from, to };
}

function isBookingPath(path: string): boolean {
  if (path === "bookings" || path === "bookings/mine") return true;
  const detail = /^bookings\/mine\/([1-9]\d{0,18})(?:\/cancel)?$/.exec(path);
  return detail !== null && validBigIntId(detail[1]);
}

function isCustomerFeedbackPath(path: string): boolean {
  if (path === "reviews/mine" || path === "complaints/mine") return true;
  const bookingFeedback =
    /^bookings\/([1-9]\d{0,18})\/(?:reviews|complaints)$/.exec(path);
  if (bookingFeedback) return validBigIntId(bookingFeedback[1]);
  const complaintDetail = /^complaints\/mine\/([1-9]\d{0,18})$/.exec(path);
  return complaintDetail !== null && validBigIntId(complaintDetail[1]);
}

function isProviderReviewPath(path: string): boolean {
  if (path === "providers/me/reviews") return true;
  const respond =
    /^providers\/me\/reviews\/([1-9]\d{0,18})\/response$/.exec(path);
  return respond !== null && validBigIntId(respond[1]);
}

function isProviderPaymentPath(path: string): boolean {
  if (path === "payments/provider") return true;
  const byBooking = /^payments\/provider\/booking\/([1-9]\d{0,18})$/.exec(path);
  return byBooking !== null && validBigIntId(byBooking[1]);
}

function isProviderStaffPath(path: string): boolean {
  if (path === "providers/staff") return true;
  const detail = /^providers\/staff\/([1-9]\d{0,18})$/.exec(path);
  return detail !== null && validBigIntId(detail[1]);
}

function isProviderStaffBodylessDelete(path: string, method: string): boolean {
  if (method !== "DELETE") return false;
  const detail = /^providers\/staff\/([1-9]\d{0,18})$/.exec(path);
  return detail !== null && validBigIntId(detail[1]);
}

function isProviderPath(path: string): boolean {
  if (isProviderReviewPath(path)) return true;
  if (isProviderPaymentPath(path)) return true;
  if (isProviderStaffPath(path)) return true;
  if (
    path === "providers" ||
    path === "providers/me" ||
    path === "providers/working-hours" ||
    path === "services" ||
    path === "services/mine" ||
    path === "availability" ||
    path === "availability/mine" ||
    path === "bookings/provider" ||
    path === "dashboard/provider"
  ) {
    return true;
  }
  const workingHour = /^providers\/working-hours\/([1-9]\d{0,18})$/.exec(path);
  if (workingHour) return validBigIntId(workingHour[1]);
  const service = /^services\/mine\/([1-9]\d{0,18})$/.exec(path);
  if (service) return validBigIntId(service[1]);
  const slot = /^availability\/mine\/([1-9]\d{0,18})$/.exec(path);
  if (slot) return validBigIntId(slot[1]);
  const booking =
    /^bookings\/provider\/([1-9]\d{0,18})(?:\/(?:confirm|reject|complete|no-show))?$/.exec(
      path,
    );
  return booking !== null && validBigIntId(booking[1]);
}

const ADMIN_PROVIDER_STATUSES = new Set([
  "PENDING",
  "APPROVED",
  "REJECTED",
  "SUSPENDED",
]);
const ADMIN_USER_ROLES = new Set([
  "CUSTOMER",
  "PROVIDER_OWNER",
  "PROVIDER_STAFF",
  "ADMIN",
]);
const ADMIN_USER_STATUSES = new Set(["ACTIVE", "INACTIVE", "SUSPENDED"]);
const ADMIN_MASTER_DATA_STATUSES = new Set(["ACTIVE", "INACTIVE"]);
const ADMIN_COMPLAINT_STATUSES = new Set([
  "OPEN",
  "IN_REVIEW",
  "RESOLVED",
  "REJECTED",
]);
const BOOKING_STATUSES_SET = new Set([
  "PENDING_CONFIRMATION",
  "CONFIRMED",
  "REJECTED",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
]);
const PAYMENT_STATUSES_SET = new Set(["UNPAID", "PAID", "FAILED"]);
const PAYMENT_METHODS_SET = new Set(["CASH", "QR", "BANK_TRANSFER", "OTHER"]);
const PROVIDER_STAFF_STATUSES_SET = new Set(["ACTIVE", "INACTIVE"]);
const PAYMENT_AMOUNT_PATTERN = /^\d{1,10}\.\d{2}$/;
const PROVIDER_REVIEW_VISIBILITY_FILTERS = new Set([
  "all",
  "visible",
  "hidden",
]);
const PROVIDER_REVIEW_RESPONDED_FILTERS = new Set([
  "all",
  "responded",
  "unresponded",
]);
const PROVIDER_REVIEW_SORTS = new Set([
  "newest",
  "oldest",
  "rating_desc",
  "rating_asc",
]);
const TIME_OF_DAY_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const ADMIN_ACTIVITY_TARGET_TYPES = new Set([
  "PROVIDER",
  "REVIEW",
  "COMPLAINT",
  "SERVICE_CATEGORY",
  "PET_TYPE",
  "USER",
]);
const ADMIN_ACTIVITY_METADATA_KEYS: Readonly<Record<string, readonly string[]>> =
  {
    PROVIDER_APPROVED: ["fromStatus", "toStatus", "requestId"],
    PROVIDER_REJECTED: ["fromStatus", "toStatus", "requestId"],
    PROVIDER_SUSPENDED: ["fromStatus", "toStatus", "requestId"],
    PROVIDER_REACTIVATED: ["fromStatus", "toStatus", "requestId"],
    REVIEW_HIDDEN: [
      "fromVisible",
      "toVisible",
      "ratingCount",
      "ratingAvg",
      "requestId",
    ],
    REVIEW_RESTORED: [
      "fromVisible",
      "toVisible",
      "ratingCount",
      "ratingAvg",
      "requestId",
    ],
    COMPLAINT_MARKED_IN_REVIEW: [
      "fromStatus",
      "toStatus",
      "adminNoteChanged",
      "requestId",
    ],
    COMPLAINT_RESOLVED: [
      "fromStatus",
      "toStatus",
      "adminNoteChanged",
      "requestId",
    ],
    COMPLAINT_REJECTED: [
      "fromStatus",
      "toStatus",
      "adminNoteChanged",
      "requestId",
    ],
    SERVICE_CATEGORY_CREATED: ["initialStatus", "requestId"],
    SERVICE_CATEGORY_UPDATED: ["changedFields", "requestId"],
    SERVICE_CATEGORY_ACTIVATED: ["fromStatus", "toStatus", "requestId"],
    SERVICE_CATEGORY_DEACTIVATED: ["fromStatus", "toStatus", "requestId"],
    PET_TYPE_CREATED: ["initialStatus", "requestId"],
    PET_TYPE_UPDATED: ["changedFields", "requestId"],
    PET_TYPE_ACTIVATED: ["fromStatus", "toStatus", "requestId"],
    PET_TYPE_DEACTIVATED: ["fromStatus", "toStatus", "requestId"],
    USER_SUSPENDED: ["fromStatus", "toStatus", "targetRole", "requestId"],
    USER_REACTIVATED: ["fromStatus", "toStatus", "targetRole", "requestId"],
  };
const ADMIN_CALENDAR_DATE_TIME_PATTERN =
  /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|([+-])(\d{2}):(\d{2}))?)?$/;
const ADMIN_MAX_UTC_OFFSET_MINUTES = 14 * 60;

/**
 * Mirrors PawFlow-API/src/common/utils/calendar-date.util.ts (isCalendarDateTimeString)
 * and AdminActivityLogService.getActivityLogs (new Date(from) > new Date(to)):
 * - `YYYY-MM-DD` is interpreted by `Date` as UTC midnight (`00:00:00Z`).
 * - `YYYY-MM-DDTHH:mm[:ss[.fraction]]` with `Z` or `±HH:MM` resolves to its exact UTC instant.
 * - `YYYY-MM-DDTHH:mm[:ss[.fraction]]` without offset resolves in server local time, matching `Date`.
 */
function parseAdminCalendarDateTimeMs(value: string): number | null {
  const match = ADMIN_CALENDAR_DATE_TIME_PATTERN.exec(value);
  if (!match || !isValidCalendarDate(match[1])) return null;
  const [, , hour, minute, second, zone, , offsetHour, offsetMinute] = match;
  if (hour !== undefined) {
    if (Number(hour) > 23 || Number(minute) > 59) return null;
    if (second !== undefined && Number(second) > 59) return null;
  }
  if (zone !== undefined && zone !== "Z") {
    const offsetMinutes = Number(offsetHour) * 60 + Number(offsetMinute);
    if (
      Number(offsetMinute) > 59 ||
      offsetMinutes > ADMIN_MAX_UTC_OFFSET_MINUTES
    ) {
      return null;
    }
  }
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function isAdminBodylessPatch(path: string, method: string): boolean {
  if (method !== "PATCH") return false;
  const providerAction =
    /^admin\/providers\/([1-9]\d{0,18})\/(?:approve|reject|suspend|reactivate)$/.exec(
      path,
    );
  if (providerAction) return validBigIntId(providerAction[1]);
  const userAction =
    /^admin\/users\/([1-9]\d{0,18})\/(?:suspend|reactivate)$/.exec(path);
  if (userAction) return validBigIntId(userAction[1]);
  const categoryAction =
    /^admin\/service-categories\/([1-9]\d{0,18})\/(?:activate|deactivate)$/.exec(
      path,
    );
  if (categoryAction) return validBigIntId(categoryAction[1]);
  const petTypeAction =
    /^admin\/pet-types\/([1-9]\d{0,18})\/(?:activate|deactivate)$/.exec(path);
  if (petTypeAction) return validBigIntId(petTypeAction[1]);
  const reviewAction =
    /^admin\/reviews\/([1-9]\d{0,18})\/(?:hide|restore)$/.exec(path);
  return reviewAction !== null && validBigIntId(reviewAction[1]);
}

function isAdminOptionalBodyPatch(path: string, method: string): boolean {
  if (method !== "PATCH") return false;
  const complaintAction =
    /^admin\/complaints\/([1-9]\d{0,18})\/(?:review|resolve|reject)$/.exec(
      path,
    );
  return complaintAction !== null && validBigIntId(complaintAction[1]);
}

function isAdminPath(path: string): boolean {
  if (
    path === "admin/statistics" ||
    path === "admin/providers" ||
    path === "admin/users" ||
    path === "admin/service-categories" ||
    path === "admin/pet-types" ||
    path === "admin/activity-logs" ||
    path === "admin/reviews" ||
    path === "admin/complaints"
  ) {
    return true;
  }
  const provider =
    /^admin\/providers\/([1-9]\d{0,18})(?:\/(?:approve|reject|suspend|reactivate))?$/.exec(
      path,
    );
  if (provider) return validBigIntId(provider[1]);
  const user =
    /^admin\/users\/([1-9]\d{0,18})(?:\/(?:suspend|reactivate))?$/.exec(path);
  if (user) return validBigIntId(user[1]);
  const category =
    /^admin\/service-categories\/([1-9]\d{0,18})(?:\/(?:activate|deactivate))?$/.exec(
      path,
    );
  if (category) return validBigIntId(category[1]);
  const petType =
    /^admin\/pet-types\/([1-9]\d{0,18})(?:\/(?:activate|deactivate))?$/.exec(
      path,
    );
  if (petType) return validBigIntId(petType[1]);
  const activityLog = /^admin\/activity-logs\/([1-9]\d{0,18})$/.exec(path);
  if (activityLog) return validBigIntId(activityLog[1]);
  const review =
    /^admin\/reviews\/([1-9]\d{0,18})(?:\/(?:hide|restore))?$/.exec(path);
  if (review) return validBigIntId(review[1]);
  const complaint =
    /^admin\/complaints\/([1-9]\d{0,18})(?:\/(?:review|resolve|reject))?$/.exec(
      path,
    );
  return complaint !== null && validBigIntId(complaint[1]);
}

function assertNoQueryParams(request: Request): void {
  const params = new URL(request.url).searchParams;
  if (!params.keys().next().done) {
    throw new ApiError("http", 400, "INVALID_QUERY");
  }
}

function readSingleAllowedQueryParams(
  request: Request,
  allowedKeys: ReadonlySet<string>,
): Map<string, string> {
  const params = new URL(request.url).searchParams;
  const seen = new Set<string>();
  const result = new Map<string, string>();
  for (const key of params.keys()) {
    if (!allowedKeys.has(key)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const values = params.getAll(key);
    if (values.length > 1) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    result.set(key, values[0]);
  }
  return result;
}

function parseAdminStatusQuery(
  request: Request,
  allowedStatuses: ReadonlySet<string>,
): string {
  const values = readSingleAllowedQueryParams(request, new Set(["status"]));
  const status = values.get("status");
  if (status === undefined) return "";
  if (!allowedStatuses.has(status)) {
    throw new ApiError("http", 400, "INVALID_QUERY");
  }
  const out = new URLSearchParams();
  out.set("status", status);
  return `?${out.toString()}`;
}

function parseAdminUsersQuery(request: Request): string {
  const values = readSingleAllowedQueryParams(
    request,
    new Set(["role", "status"]),
  );
  const out = new URLSearchParams();
  const role = values.get("role");
  if (role !== undefined) {
    if (!ADMIN_USER_ROLES.has(role)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("role", role);
  }
  const status = values.get("status");
  if (status !== undefined) {
    if (!ADMIN_USER_STATUSES.has(status)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("status", status);
  }
  const query = out.toString();
  return query ? `?${query}` : "";
}

function parseAdminActivityLogsQuery(request: Request): string {
  const values = readSingleAllowedQueryParams(
    request,
    new Set([
      "action",
      "targetType",
      "targetId",
      "adminUserId",
      "from",
      "to",
      "limit",
      "offset",
    ]),
  );
  const out = new URLSearchParams();

  const action = values.get("action");
  if (action !== undefined) {
    if (!Object.hasOwn(ADMIN_ACTIVITY_METADATA_KEYS, action)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("action", action);
  }

  const targetType = values.get("targetType");
  if (targetType !== undefined) {
    if (!ADMIN_ACTIVITY_TARGET_TYPES.has(targetType)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("targetType", targetType);
  }

  const targetId = values.get("targetId");
  if (targetId !== undefined) {
    if (!validBigIntId(targetId)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("targetId", targetId);
  }

  const adminUserId = values.get("adminUserId");
  if (adminUserId !== undefined) {
    if (!validBigIntId(adminUserId)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("adminUserId", adminUserId);
  }

  const from = values.get("from");
  let fromMs: number | null = null;
  if (from !== undefined) {
    fromMs = parseAdminCalendarDateTimeMs(from);
    if (fromMs === null) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("from", from);
  }

  const to = values.get("to");
  let toMs: number | null = null;
  if (to !== undefined) {
    toMs = parseAdminCalendarDateTimeMs(to);
    if (toMs === null) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("to", to);
  }

  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    throw new ApiError("http", 400, "INVALID_DATE_RANGE");
  }

  const limit = values.get("limit");
  if (limit !== undefined) {
    if (!/^\d+$/.test(limit)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    const parsedLimit = Number(limit);
    if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("limit", String(parsedLimit));
  }

  const offset = values.get("offset");
  if (offset !== undefined) {
    if (!/^\d+$/.test(offset)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    const parsedOffset = Number(offset);
    if (!Number.isSafeInteger(parsedOffset) || parsedOffset < 0) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("offset", String(parsedOffset));
  }

  const query = out.toString();
  return query ? `?${query}` : "";
}

function validateAdminMasterDataBody(
  kind: "service-category" | "pet-type",
  mode: "create" | "update",
  body: Record<string, unknown>,
): void {
  const maxNameLength = kind === "service-category" ? 150 : 100;
  const hasName = Object.hasOwn(body, "name") && body.name !== undefined;

  if (mode === "create" && !hasName) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  if (hasName) {
    // Matches UpdateAdmin*Dto (@ValidateIf(v !== undefined)): explicit null or non-string -> 400.
    if (typeof body.name !== "string") {
      throw new ApiError("http", 400, "INVALID_INPUT");
    }
    const trimmed = body.name.trim();
    const length = Array.from(trimmed).length;
    if (length < 1 || length > maxNameLength) {
      throw new ApiError("http", 400, "INVALID_INPUT");
    }
  }
  if (
    kind === "service-category" &&
    Object.hasOwn(body, "description") &&
    body.description !== undefined &&
    body.description !== null &&
    typeof body.description !== "string"
  ) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
}

function parseProviderReviewsQuery(request: Request): string {
  const values = readSingleAllowedQueryParams(
    request,
    new Set([
      "page",
      "limit",
      "maxId",
      "rating",
      "visibility",
      "responded",
      "sort",
    ]),
  );
  const out = new URLSearchParams();

  const page = values.get("page");
  if (page !== undefined) {
    if (!/^[1-9]\d{0,3}$/.test(page)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    const parsedPage = Number(page);
    if (!Number.isSafeInteger(parsedPage) || parsedPage < 1 || parsedPage > 1000) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("page", String(parsedPage));
  }

  const limit = values.get("limit");
  if (limit !== undefined) {
    if (!/^[1-9]\d?$/.test(limit)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    const parsedLimit = Number(limit);
    if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("limit", String(parsedLimit));
  }

  const maxId = values.get("maxId");
  if (maxId !== undefined) {
    if (!validBigIntId(maxId)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("maxId", maxId);
  }

  const rating = values.get("rating");
  if (rating !== undefined) {
    if (!/^[1-5]$/.test(rating)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("rating", rating);
  }

  const visibility = values.get("visibility");
  if (visibility !== undefined) {
    if (!PROVIDER_REVIEW_VISIBILITY_FILTERS.has(visibility)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("visibility", visibility);
  }

  const responded = values.get("responded");
  if (responded !== undefined) {
    if (!PROVIDER_REVIEW_RESPONDED_FILTERS.has(responded)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("responded", responded);
  }

  const sort = values.get("sort");
  if (sort !== undefined) {
    if (!PROVIDER_REVIEW_SORTS.has(sort)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("sort", sort);
  }

  const query = out.toString();
  return query ? `?${query}` : "";
}

function validateCreateReviewBody(
  body: Record<string, unknown>,
): Record<string, unknown> {
  allowedFields(body, ["rating", "comment"], "INVALID_INPUT");
  if (
    typeof body.rating !== "number" ||
    !Number.isSafeInteger(body.rating) ||
    body.rating < 1 ||
    body.rating > 5
  ) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const out: Record<string, unknown> = { rating: body.rating };
  if (Object.hasOwn(body, "comment") && body.comment !== undefined) {
    if (body.comment === null) {
      out.comment = null;
    } else if (
      typeof body.comment !== "string" ||
      body.comment.includes("\u0000")
    ) {
      throw new ApiError("http", 400, "INVALID_INPUT");
    } else {
      const trimmed = body.comment.trim();
      out.comment = trimmed === "" ? null : trimmed;
    }
  }
  return out;
}

function validateCreateComplaintBody(
  body: Record<string, unknown>,
): Record<string, unknown> {
  allowedFields(body, ["reason"], "INVALID_INPUT");
  if (typeof body.reason !== "string" || body.reason.includes("\u0000")) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const trimmed = body.reason.trim();
  if (trimmed.length < 1 || trimmed.length > 2000) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  return { reason: trimmed };
}

function validateProviderReviewResponseBody(
  body: Record<string, unknown>,
): Record<string, unknown> {
  allowedFields(body, ["text"], "INVALID_INPUT");
  if (typeof body.text !== "string" || body.text.includes("\u0000")) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const normalized = body.text.replace(/\r\n?/g, "\n").trim();
  const codePointLen = Array.from(normalized).length;
  if (codePointLen < 1 || codePointLen > 1000) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  return { text: normalized };
}

function validateAdminComplaintActionBody(
  body: Record<string, unknown>,
): Record<string, unknown> {
  allowedFields(body, ["adminNote"], "INVALID_INPUT");
  if (!Object.hasOwn(body, "adminNote") || body.adminNote === undefined) {
    return {};
  }
  if (body.adminNote === null) {
    return { adminNote: null };
  }
  if (
    typeof body.adminNote !== "string" ||
    body.adminNote.includes("\u0000")
  ) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const trimmed = body.adminNote.trim();
  return { adminNote: trimmed === "" ? null : trimmed };
}

function validateUpsertPaymentBody(
  body: Record<string, unknown>,
): Record<string, unknown> {
  allowedFields(body, ["paymentStatus", "method"], "INVALID_INPUT");
  if (
    typeof body.paymentStatus !== "string" ||
    !PAYMENT_STATUSES_SET.has(body.paymentStatus)
  ) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const out: Record<string, unknown> = { paymentStatus: body.paymentStatus };
  if (Object.hasOwn(body, "method") && body.method !== undefined) {
    if (body.method === null) {
      out.method = null;
    } else if (
      typeof body.method === "string" &&
      PAYMENT_METHODS_SET.has(body.method)
    ) {
      out.method = body.method;
    } else {
      throw new ApiError("http", 400, "INVALID_INPUT");
    }
  }
  return out;
}

function validateCreateProviderBody(
  body: Record<string, unknown>,
): Record<string, unknown> {
  allowedFields(
    body,
    ["businessName", "address", "phone", "description"],
    "INVALID_INPUT",
  );
  if (
    typeof body.businessName !== "string" ||
    body.businessName.includes("\u0000")
  ) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const businessName = body.businessName.trim();
  if (businessName.length < 2 || businessName.length > 200) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  if (typeof body.address !== "string" || body.address.includes("\u0000")) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const address = body.address.trim();
  if (address.length < 5) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const out: Record<string, unknown> = { businessName, address };
  if (Object.hasOwn(body, "phone") && body.phone !== undefined) {
    if (typeof body.phone !== "string" || body.phone.includes("\u0000")) {
      throw new ApiError("http", 400, "INVALID_INPUT");
    }
    const phone = body.phone.trim();
    if (phone.length > 20) {
      throw new ApiError("http", 400, "INVALID_INPUT");
    }
    if (phone !== "") {
      out.phone = phone;
    }
  }
  if (Object.hasOwn(body, "description") && body.description !== undefined) {
    if (
      typeof body.description !== "string" ||
      body.description.includes("\u0000")
    ) {
      throw new ApiError("http", 400, "INVALID_INPUT");
    }
    const description = body.description.trim();
    if (description !== "") {
      out.description = description;
    }
  }
  return out;
}

function validateCreateProviderStaffBody(
  body: Record<string, unknown>,
): Record<string, unknown> {
  allowedFields(body, ["userId", "position"], "INVALID_INPUT");
  if (typeof body.userId !== "string" || !validBigIntId(body.userId)) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const out: Record<string, unknown> = { userId: body.userId };
  if (Object.hasOwn(body, "position") && body.position !== undefined) {
    if (body.position === null) {
      out.position = null;
    } else if (
      typeof body.position !== "string" ||
      body.position.includes("\u0000")
    ) {
      throw new ApiError("http", 400, "INVALID_INPUT");
    } else {
      const trimmed = body.position.trim();
      if (trimmed.length > 100) {
        throw new ApiError("http", 400, "INVALID_INPUT");
      }
      out.position = trimmed === "" ? null : trimmed;
    }
  }
  return out;
}

function validateUpdateProviderStaffBody(
  body: Record<string, unknown>,
): Record<string, unknown> {
  allowedFields(body, ["position", "status"], "INVALID_INPUT");
  const out: Record<string, unknown> = {};
  if (Object.hasOwn(body, "position") && body.position !== undefined) {
    if (body.position === null) {
      out.position = null;
    } else if (
      typeof body.position !== "string" ||
      body.position.includes("\u0000")
    ) {
      throw new ApiError("http", 400, "INVALID_INPUT");
    } else {
      const trimmed = body.position.trim();
      if (trimmed.length > 100) {
        throw new ApiError("http", 400, "INVALID_INPUT");
      }
      out.position = trimmed === "" ? null : trimmed;
    }
  }
  if (Object.hasOwn(body, "status") && body.status !== undefined) {
    if (
      typeof body.status !== "string" ||
      !PROVIDER_STAFF_STATUSES_SET.has(body.status)
    ) {
      throw new ApiError("http", 400, "INVALID_INPUT");
    }
    out.status = body.status;
  }
  return out;
}

// Exact public PawFlow-API booking exception messages mapped to stable machine
// codes so BFF error responses stay sanitized without losing conflict semantics.
const BOOKING_ERROR_CODES: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  "400": {
    "The selected availability slot is in the past": "SLOT_STARTED",
    "The selected availability slot has already started": "SLOT_STARTED",
    "The selected service is not active": "SERVICE_UNAVAILABLE",
    "The selected service category is not active": "SERVICE_UNAVAILABLE",
    "The selected provider is not approved for booking": "PROVIDER_UNAVAILABLE",
    'Idempotency-Key must be 16-128 characters long and contain only letters, digits, "-" or "_" (for example a UUID)':
      "INVALID_IDEMPOTENCY_KEY",
  },
  "404": {
    "Availability slot not found": "SLOT_UNAVAILABLE",
    "Active pet belonging to the customer was not found": "PET_UNAVAILABLE",
    "Service for this availability slot was not found": "SERVICE_UNAVAILABLE",
    "Provider not found": "PROVIDER_UNAVAILABLE",
    "Booking not found": "BOOKING_NOT_FOUND",
  },
  "409": {
    "Availability slot is full": "SLOT_FULL",
    "Availability slot is not open for booking": "SLOT_CLOSED",
    "The selected availability slot is outside the provider's working hours":
      "SLOT_OUTSIDE_WORKING_HOURS",
    "The selected availability slot is shorter than the service duration":
      "SLOT_TOO_SHORT",
    "A booking request with this Idempotency-Key is still being processed; retry the same request":
      "IDEMPOTENCY_IN_PROGRESS",
    "This Idempotency-Key was already used for a different booking request":
      "IDEMPOTENCY_CONFLICT",
    "Only pending confirmation or confirmed bookings can be cancelled":
      "CANCEL_STATUS",
    "Bookings can only be cancelled before the appointment starts":
      "CANCEL_TIME",
    "Availability slot has no reserved capacity to release":
      "NO_RESERVED_CAPACITY",
  },
};

function bookingErrorCode(path: string, error: ApiError): string | null {
  if (
    !isBookingPath(path) ||
    error.kind !== "http" ||
    error.status === null ||
    !error.serverMessage
  )
    return null;
  const byStatus = BOOKING_ERROR_CODES[String(error.status)];
  if (!byStatus) return null;
  return Object.hasOwn(byStatus, error.serverMessage)
    ? byStatus[error.serverMessage]
    : null;
}

const CUSTOMER_FEEDBACK_ERROR_CODES: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  "404": {
    "Booking not found": "BOOKING_NOT_FOUND",
    "Provider not found": "PROVIDER_UNAVAILABLE",
    "Complaint not found": "COMPLAINT_NOT_FOUND",
  },
  "409": {
    "Only completed bookings can be reviewed": "REVIEW_BOOKING_NOT_COMPLETED",
    "A review has already been submitted for this booking": "ALREADY_REVIEWED",
    "An active complaint already exists for this booking":
      "ACTIVE_COMPLAINT_EXISTS",
  },
};

const CUSTOMER_FEEDBACK_ERROR_PATTERNS: Readonly<
  Record<string, readonly Readonly<{ pattern: RegExp; code: string }>[]>
> = {
  "409": [
    {
      pattern: /^A complaint cannot be created for a booking in .+ status$/,
      code: "COMPLAINT_BOOKING_INELIGIBLE",
    },
  ],
};

function customerFeedbackErrorCode(
  path: string,
  error: ApiError,
): string | null {
  if (!isCustomerFeedbackPath(path)) return null;
  if (error.kind === "invalid-response") return "INVALID_RESPONSE";
  if (error.kind === "network") return "NETWORK_ERROR";
  if (error.kind === "config") return "CONFIG_ERROR";
  if (error.kind !== "http" || error.status === null) return null;
  if (error.status >= 500) return "SERVER_ERROR";
  if (error.status === 401) return "SESSION_ENDED";
  if (error.status === 429) return "RATE_LIMITED";
  const statusKey = String(error.status);
  if (error.serverMessage) {
    const exactByStatus = CUSTOMER_FEEDBACK_ERROR_CODES[statusKey];
    if (exactByStatus && Object.hasOwn(exactByStatus, error.serverMessage)) {
      return exactByStatus[error.serverMessage];
    }
    const patternsByStatus = CUSTOMER_FEEDBACK_ERROR_PATTERNS[statusKey];
    if (patternsByStatus) {
      for (const entry of patternsByStatus) {
        if (entry.pattern.test(error.serverMessage)) {
          return entry.code;
        }
      }
    }
  }
  if (
    error.status === 400 ||
    error.status === 413 ||
    error.status === 415 ||
    error.status === 422
  ) {
    return "INVALID_REQUEST";
  }
  if (error.status === 403) return "CUSTOMER_REQUIRED";
  if (error.status === 404) {
    return /^complaints\/mine\/[1-9]\d{0,18}$/.test(path)
      ? "COMPLAINT_NOT_FOUND"
      : "BOOKING_NOT_FOUND";
  }
  if (error.status === 409) return "BOOKING_CONFLICT";
  return null;
}

// Exact and anchored-regex public PawFlow-API provider exception messages mapped
// to stable machine codes; raw upstream messages and 5xx details never leak.
const PROVIDER_ERROR_CODES: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  "400": {
    "Availability slots can only use active services": "SERVICE_INACTIVE",
    "slotDate cannot be in the past": "SLOT_IN_PAST",
    "The availability slot has already started; its start time must be in the future":
      "SLOT_STARTED",
    "startTime must be earlier than endTime": "INVALID_TIME_RANGE",
    "The reporting period start date must not be after the end date":
      "INVALID_DATE_RANGE",
    "Provider owner cannot be added as provider staff":
      "STAFF_OWNER_SELF_FORBIDDEN",
    "Only active user accounts can be assigned as provider staff":
      "STAFF_USER_INACTIVE",
    "Inactive user account cannot be activated as provider staff":
      "STAFF_USER_INACTIVE",
  },
  "403": {
    "A SUSPENDED provider cannot update its profile":
      "PROVIDER_SUSPENDED_READONLY",
    "A REJECTED provider cannot manage services, availability or staff":
      "PROVIDER_REJECTED_FORBIDDEN",
    "A SUSPENDED provider cannot manage services, availability or staff":
      "PROVIDER_SUSPENDED_FORBIDDEN",
    "Active provider staff association is required":
      "STAFF_ASSOCIATION_REQUIRED",
    "You do not have permission to access this resource": "FORBIDDEN_ROLE",
    "You do not have permission to manage provider bookings": "FORBIDDEN_ROLE",
    "Only the provider owner can respond to reviews": "FORBIDDEN_ROLE",
    "Authenticated user is required": "FORBIDDEN_ROLE",
    "Forbidden resource": "FORBIDDEN_ROLE",
  },
  "404": {
    "Provider profile not found": "PROVIDER_PROFILE_NOT_FOUND",
    "Provider working-hour record not found": "WORKING_HOUR_NOT_FOUND",
    "Service not found": "SERVICE_NOT_FOUND",
    "Active service category not found": "CATEGORY_NOT_FOUND",
    "Availability slot not found": "SLOT_NOT_FOUND",
    "Booking not found": "BOOKING_NOT_FOUND",
    "Review not found": "REVIEW_NOT_FOUND",
    "Payment record was not found for this booking": "PAYMENT_NOT_FOUND",
    "Provider staff record not found": "STAFF_NOT_FOUND",
    "User account not found": "USER_NOT_FOUND",
    "Staff user account not found": "STAFF_USER_NOT_FOUND",
  },
  "409": {
    "This working-hour entry already exists": "WORKING_HOUR_DUPLICATE",
    "An identical availability slot already exists": "SLOT_DUPLICATE",
    "The slot must fit entirely within one of the provider's active working hours for that day":
      "SLOT_OUTSIDE_WORKING_HOURS",
    "Cannot change service, date, or time of a slot that already has bookings":
      "SLOT_HAS_BOOKINGS_LOCKED_FIELDS",
    "capacity cannot be lower than bookedCount": "SLOT_CAPACITY_BELOW_BOOKED",
    "Only a pending confirmation booking can be updated": "BOOKING_NOT_PENDING",
    "Only a confirmed booking can be updated": "BOOKING_NOT_CONFIRMED",
    "Availability slot has no reserved capacity to release":
      "NO_RESERVED_CAPACITY",
    "Hidden reviews cannot be responded to": "REVIEW_HIDDEN",
    "Review already has a response": "REVIEW_ALREADY_RESPONDED",
    "Payment status can only be managed for completed bookings":
      "PAYMENT_BOOKING_NOT_COMPLETED",
    "A payment record already exists for this booking": "PAYMENT_DUPLICATE",
    "Provider profile already exists for this account":
      "PROVIDER_ALREADY_EXISTS",
    "Only customer accounts can be assigned as provider staff":
      "STAFF_USER_NOT_CUSTOMER",
    "This user is already associated with a provider": "STAFF_ALREADY_ASSIGNED",
    "User account has an incompatible role": "STAFF_ROLE_INCOMPATIBLE",
  },
};

const PROVIDER_ERROR_PATTERNS: Readonly<
  Record<string, readonly Readonly<{ pattern: RegExp; code: string }>[]>
> = {
  "403": [
    {
      pattern:
        /^A (?:PENDING|REJECTED|SUSPENDED) provider cannot confirm bookings$/,
      code: "PROVIDER_CONFIRM_FORBIDDEN",
    },
    {
      pattern:
        /^A (?:PENDING|REJECTED|SUSPENDED) provider cannot respond to reviews$/,
      code: "PROVIDER_REVIEW_RESPOND_FORBIDDEN",
    },
  ],
  "409": [
    {
      pattern:
        /^This working-hour entry overlaps the active entry \d{2}:\d{2}(?::\d{2})?-\d{2}:\d{2}(?::\d{2})? on the same day\. Adjacent entries are allowed; deactivate or change the other entry first\.$/,
      code: "WORKING_HOUR_OVERLAP",
    },
    {
      pattern:
        /^This working-hour change would leave [1-9]\d* active booking\(s\) outside working hours\. Cancel or reschedule them first\.$/,
      code: "WORKING_HOUR_HAS_ACTIVE_BOOKINGS",
    },
    {
      pattern:
        /^durationMinutes cannot exceed the length of [1-9]\d* upcoming slot\(s\) that already have active bookings$/,
      code: "SERVICE_DURATION_EXCEEDS_BOOKED_SLOTS",
    },
    {
      pattern:
        /^The slot must last at least [1-9]\d* minutes, the duration of its service$/,
      code: "SLOT_TOO_SHORT",
    },
    {
      // Reserved for BR-08 if the backend adds a time-window check on no-show.
      pattern:
        /^(?:A booking|Bookings) can only be marked as no-show (?:at or after|after|once) the (?:scheduled )?appointment(?: start)? time(?: has been reached or passed)?\.?$/i,
      code: "NO_SHOW_TIME",
    },
  ],
};

function providerErrorCode(path: string, error: ApiError): string | null {
  if (
    !isProviderPath(path) ||
    error.kind !== "http" ||
    error.status === null ||
    error.status >= 500 ||
    !error.serverMessage
  ) {
    return null;
  }
  const statusKey = String(error.status);
  const exactByStatus = PROVIDER_ERROR_CODES[statusKey];
  if (exactByStatus && Object.hasOwn(exactByStatus, error.serverMessage)) {
    return exactByStatus[error.serverMessage];
  }
  const patternsByStatus = PROVIDER_ERROR_PATTERNS[statusKey];
  if (patternsByStatus) {
    for (const entry of patternsByStatus) {
      if (entry.pattern.test(error.serverMessage)) {
        return entry.code;
      }
    }
  }
  return null;
}

// Exact public PawFlow-API admin exception messages mapped to stable machine
// codes; raw upstream English errors and 5xx details never leak to the browser.
const ADMIN_ERROR_CODES: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  "400": {
    "from must be before or equal to to": "INVALID_DATE_RANGE",
    "id must be a valid positive integer ID": "INVALID_INPUT",
  },
  "403": {
    "You do not have permission to access this resource": "FORBIDDEN_ROLE",
    "Authenticated user is required": "FORBIDDEN_ROLE",
    "Forbidden resource": "FORBIDDEN_ROLE",
  },
  "404": {
    "Provider not found": "PROVIDER_NOT_FOUND",
    "User not found": "USER_NOT_FOUND",
    "Service category not found": "SERVICE_CATEGORY_NOT_FOUND",
    "Pet type not found": "PET_TYPE_NOT_FOUND",
    "Admin activity log not found": "ACTIVITY_LOG_NOT_FOUND",
    "Review not found": "REVIEW_NOT_FOUND",
    "Booking not found for review": "BOOKING_NOT_FOUND",
    "Provider not found for review": "PROVIDER_NOT_FOUND",
    "Complaint not found": "COMPLAINT_NOT_FOUND",
  },
  "409": {
    "Provider must be PENDING to approve": "PROVIDER_NOT_PENDING",
    "Provider must be PENDING to reject": "PROVIDER_NOT_PENDING",
    "Provider must be APPROVED to suspend": "PROVIDER_NOT_APPROVED",
    "Provider must be SUSPENDED to reactivate": "PROVIDER_NOT_SUSPENDED",
    "Administrators cannot suspend their own account":
      "ADMIN_SELF_SUSPEND_FORBIDDEN",
    "Administrator accounts cannot be suspended":
      "ADMIN_TARGET_SUSPEND_FORBIDDEN",
    "User must be ACTIVE to suspend": "USER_NOT_ACTIVE",
    "User must be SUSPENDED to reactivate": "USER_NOT_SUSPENDED",
    "Service category name already exists": "SERVICE_CATEGORY_NAME_DUPLICATE",
    "Service category must be INACTIVE for this action":
      "SERVICE_CATEGORY_NOT_INACTIVE",
    "Service category must be ACTIVE for this action":
      "SERVICE_CATEGORY_NOT_ACTIVE",
    "Pet type name already exists": "PET_TYPE_NAME_DUPLICATE",
    "Pet type must be INACTIVE for this action": "PET_TYPE_NOT_INACTIVE",
    "Pet type must be ACTIVE for this action": "PET_TYPE_NOT_ACTIVE",
    "Review is already hidden": "REVIEW_ALREADY_HIDDEN",
    "Review is already visible": "REVIEW_ALREADY_VISIBLE",
    "Complaint must be OPEN for this action": "COMPLAINT_NOT_OPEN",
    "Complaint must be IN_REVIEW for this action": "COMPLAINT_NOT_IN_REVIEW",
  },
};

function adminErrorCode(path: string, error: ApiError): string | null {
  if (!isAdminPath(path)) return null;
  if (error.kind === "invalid-response") return "INVALID_RESPONSE";
  if (error.kind === "network") return "NETWORK_ERROR";
  if (error.kind === "config") return "CONFIG_ERROR";
  if (error.kind !== "http" || error.status === null) return null;
  if (error.status >= 500) return "SERVER_ERROR";
  if (error.status === 401) return "SESSION_ENDED";
  if (error.status === 429) return "RATE_LIMITED";
  const statusKey = String(error.status);
  if (error.serverMessage) {
    const exactByStatus = ADMIN_ERROR_CODES[statusKey];
    if (exactByStatus && Object.hasOwn(exactByStatus, error.serverMessage)) {
      return exactByStatus[error.serverMessage];
    }
  }
  if (
    error.status === 400 ||
    error.status === 413 ||
    error.status === 415 ||
    error.status === 422
  ) {
    return "INVALID_REQUEST";
  }
  if (error.status === 403) return "FORBIDDEN_ROLE";
  if (error.status === 404) return "RESOURCE_NOT_FOUND";
  if (error.status === 409) return "CONFLICT";
  return null;
}

const NOTIFICATION_READ_FILTERS = new Set(["all", "unread", "read"]);
const NOTIFICATION_TYPES_SET = new Set([
  "BOOKING_CREATED",
  "BOOKING_CONFIRMED",
  "BOOKING_REJECTED",
  "BOOKING_CANCELLED",
  "BOOKING_COMPLETED",
  "BOOKING_NO_SHOW",
  "PAYMENT_STATUS_CHANGED",
  "REVIEW_RECEIVED",
  "COMPLAINT_CREATED",
  "COMPLAINT_STATUS_CHANGED",
  "PROVIDER_APPROVED",
  "PROVIDER_REJECTED",
  "PROVIDER_SUSPENDED",
  "SYSTEM_ANNOUNCEMENT",
]);
const NOTIFICATION_TARGET_TYPES_SET = new Set([
  "BOOKING",
  "COMPLAINT",
  "REVIEW",
  "PROVIDER",
]);

function isNotificationBodylessPatch(path: string, method: string): boolean {
  return method === "PATCH" && /^notifications\/[^/]+\/read$/.test(path);
}

function isNotificationOptionalBodyPatch(
  path: string,
  method: string,
): boolean {
  return method === "PATCH" && path === "notifications/read-all";
}

function isNotificationPath(path: string): boolean {
  if (
    path === "notifications" ||
    path === "notifications/unread-count" ||
    path === "notifications/read-all" ||
    path === "notification-preferences"
  ) {
    return true;
  }
  return /^notifications\/[^/]+(?:\/read)?$/.test(path);
}

function parseNotificationsListQuery(request: Request): string {
  const values = readSingleAllowedQueryParams(
    request,
    new Set(["page", "limit", "status", "maxId"]),
  );
  const out = new URLSearchParams();

  const page = values.get("page");
  if (page !== undefined) {
    if (!/^[1-9]\d{0,3}$/.test(page)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    const parsedPage = Number(page);
    if (!Number.isSafeInteger(parsedPage) || parsedPage < 1 || parsedPage > 1000) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("page", String(parsedPage));
  }

  const limit = values.get("limit");
  if (limit !== undefined) {
    if (!/^[1-9]\d?$/.test(limit)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    const parsedLimit = Number(limit);
    if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("limit", String(parsedLimit));
  }

  const status = values.get("status");
  if (status !== undefined) {
    if (!NOTIFICATION_READ_FILTERS.has(status)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("status", status);
  }

  const maxId = values.get("maxId");
  if (maxId !== undefined) {
    if (!validBigIntId(maxId)) {
      throw new ApiError("http", 400, "INVALID_QUERY");
    }
    out.set("maxId", maxId);
  }

  const query = out.toString();
  return query ? `?${query}` : "";
}

function validateReadAllNotificationsBody(
  body: Record<string, unknown>,
): Record<string, unknown> {
  allowedFields(body, ["upToId"], "INVALID_INPUT");
  if (!Object.hasOwn(body, "upToId") || body.upToId === undefined) {
    return {};
  }
  if (typeof body.upToId !== "string" || !validBigIntId(body.upToId)) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  return { upToId: body.upToId };
}

function validateNotificationPreferencesBody(
  body: Record<string, unknown>,
): { pushEnabled: boolean } {
  allowedFields(body, ["pushEnabled"], "INVALID_INPUT");
  if (!Object.hasOwn(body, "pushEnabled") || typeof body.pushEnabled !== "boolean") {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  return { pushEnabled: body.pushEnabled };
}

const NOTIFICATION_ERROR_CODES: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  "404": {
    "Notification not found": "NOTIFICATION_NOT_FOUND",
  },
};

const PUSH_DEVICE_PLATFORMS_SET = new Set(["WEB", "ANDROID", "IOS"]);
const PUSH_DEVICE_KINDS_SET = new Set(["FID", "FCM_TOKEN"]);
const PUSH_DEVICE_RESULTS_SET = new Set([
  "CREATED",
  "REFRESHED",
  "ROTATED",
  "TRANSFERRED",
]);
const PUSH_DEVICE_FID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const PUSH_DEVICE_FCM_TOKEN_PATTERN = /^[A-Za-z0-9_:-]{64,4096}$/;

function isPushDevicePath(path: string): boolean {
  return path === "push-devices" || /^push-devices\/[^/]+$/.test(path);
}

function isPushDeviceBodylessDelete(path: string, method: string): boolean {
  return method === "DELETE" && /^push-devices\/[^/]+$/.test(path);
}

function isPushDeviceDisallowedMethod(path: string, method: string): boolean {
  if (path === "push-devices") {
    return method !== "GET" && method !== "POST";
  }
  if (/^push-devices\/[^/]+$/.test(path)) {
    return method !== "DELETE";
  }
  return false;
}

function validateRegisterPushDeviceBody(body: Record<string, unknown>): {
  registrationKind: "FID" | "FCM_TOKEN";
  registrationValue: string;
  platform: "WEB" | "ANDROID" | "IOS";
} {
  allowedFields(
    body,
    ["registrationKind", "registrationValue", "platform"],
    "INVALID_INPUT",
  );
  const { registrationKind, registrationValue, platform } = body;
  if (
    typeof registrationKind !== "string" ||
    !PUSH_DEVICE_KINDS_SET.has(registrationKind) ||
    typeof platform !== "string" ||
    !PUSH_DEVICE_PLATFORMS_SET.has(platform) ||
    typeof registrationValue !== "string"
  ) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  const pattern =
    registrationKind === "FID"
      ? PUSH_DEVICE_FID_PATTERN
      : PUSH_DEVICE_FCM_TOKEN_PATTERN;
  if (!pattern.test(registrationValue)) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  return {
    registrationKind: registrationKind as "FID" | "FCM_TOKEN",
    registrationValue,
    platform: platform as "WEB" | "ANDROID" | "IOS",
  };
}

const PUSH_DEVICE_ERROR_CODES: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  "404": {
    "Push device not found": "PUSH_DEVICE_NOT_FOUND",
  },
  "409": {
    "This installation was registered by another account since; log in again to use it":
      "REGISTRATION_TRANSFERRED",
  },
};

function pushDeviceErrorCode(path: string, error: ApiError): string | null {
  if (!isPushDevicePath(path)) return null;
  if (error.kind === "invalid-response") return "INVALID_RESPONSE";
  if (error.kind === "network") return "NETWORK_ERROR";
  if (error.kind === "config") return "CONFIG_ERROR";
  if (error.kind !== "http" || error.status === null) return null;
  if (error.status >= 500) return "SERVER_ERROR";
  if (error.status === 401) return "SESSION_ENDED";
  if (error.status === 429) return "RATE_LIMITED";
  const statusKey = String(error.status);
  if (error.serverMessage) {
    const exactByStatus = PUSH_DEVICE_ERROR_CODES[statusKey];
    if (exactByStatus && Object.hasOwn(exactByStatus, error.serverMessage)) {
      return exactByStatus[error.serverMessage];
    }
  }
  if (
    error.status === 400 ||
    error.status === 413 ||
    error.status === 415 ||
    error.status === 422
  ) {
    return "INVALID_INPUT";
  }
  if (error.status === 403) return "FORBIDDEN_ROLE";
  if (error.status === 404) return "PUSH_DEVICE_NOT_FOUND";
  if (error.status === 409) return "CONFLICT";
  return null;
}

function notificationErrorCode(path: string, error: ApiError): string | null {
  if (!isNotificationPath(path)) return null;
  if (error.kind === "invalid-response") return "INVALID_RESPONSE";
  if (error.kind === "network") return "NETWORK_ERROR";
  if (error.kind === "config") return "CONFIG_ERROR";
  if (error.kind !== "http" || error.status === null) return null;
  if (error.status >= 500) return "SERVER_ERROR";
  if (error.status === 401) return "SESSION_ENDED";
  if (error.status === 429) return "RATE_LIMITED";
  const statusKey = String(error.status);
  if (error.serverMessage) {
    const exactByStatus = NOTIFICATION_ERROR_CODES[statusKey];
    if (exactByStatus && Object.hasOwn(exactByStatus, error.serverMessage)) {
      return exactByStatus[error.serverMessage];
    }
  }
  if (
    error.status === 400 ||
    error.status === 413 ||
    error.status === 415 ||
    error.status === 422
  ) {
    return "INVALID_REQUEST";
  }
  if (error.status === 403) return "FORBIDDEN_ROLE";
  if (error.status === 404) return "NOTIFICATION_NOT_FOUND";
  if (error.status === 409) return "CONFLICT";
  return null;
}

const DSS_ALERT_CONTEXT_KEYS: Readonly<Record<string, readonly string[]>> = {
  PEAK_HOUR_DEMAND: [
    "date",
    "peakAcceptedBookings",
    "totalAcceptedBookings",
    "percentage",
  ],
  HIGH_SERVICE_CANCELLATION: [
    "month",
    "serviceId",
    "cancelledBookings",
    "resolvedBookings",
    "percentage",
  ],
  UNDERUSED_SERVICE: [
    "month",
    "serviceId",
    "completedBookings",
    "comparisonAverage",
  ],
  FREQUENT_RETURNING_CUSTOMER: [
    "customerId",
    "completedBookings",
    "from",
    "to",
  ],
  LOW_RATING: ["from", "to", "reviewCount", "average"],
};

export type BffHandlerDeps = {
  store?: Pick<
    SessionStore,
    | "read"
    | "create"
    | "access"
    | "open"
    | "assertCurrent"
    | "revoke"
    | "end"
    | "beginLogin"
    | "activate"
    | "failLogin"
    | "revokeUser"
    | "revokeBackend"
  >;
};

const noStore = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  Vary: "Cookie",
};
function bffResponseHeaders(
  correlationId: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    ...buildApiSecurityHeaders(),
    ...noStore,
    [CORRELATION_ID_HEADER]: correlationId,
    [REQUEST_ID_HEADER]: correlationId,
    ...extra,
  };
}
function sanitizedErrorMessageForStatus(status: number): string {
  if (status === 401) return "Phiên đăng nhập đã kết thúc.";
  if (status === 403) return "Yêu cầu bị từ chối.";
  if (status === 404) return "Không tìm thấy tài nguyên.";
  if (status === 405) return "Phương thức không được hỗ trợ.";
  if (status === 413) return "Dữ liệu gửi lên vượt quá giới hạn cho phép.";
  if (status === 415) return "Định dạng dữ liệu không được hỗ trợ.";
  if (status === 429) return "Bạn đang thao tác quá nhanh. Vui lòng thử lại sau.";
  return "Không thể hoàn tất yêu cầu.";
}
const production = () => process.env.NODE_ENV === "production";
const cookieName = () =>
  production() ? "__Host-pawflow-session" : "pawflow-session";
function cookie(value: string, clear = false) {
  return `${cookieName()}=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${clear ? 0 : 2592000}${production() ? "; Secure" : ""}`;
}
export function trustedOrigin(request: Request) {
  const origin =
    process.env.BFF_APP_ORIGIN ||
    (!production() ? new URL(request.url).origin : "");
  if (
    !origin ||
    new URL(origin).origin !== origin ||
    (production() && !origin.startsWith("https://"))
  )
    throw new Error("Invalid BFF origin configuration");
  const fetchSite = request.headers.get("sec-fetch-site");
  return (
    request.headers.get("origin") === origin &&
    (!fetchSite || fetchSite === "same-origin" || fetchSite === "none")
  );
}
async function readTextBounded(request: Request): Promise<string> {
  if (Number(request.headers.get("content-length") ?? 0) > 16384)
    throw new ApiError("http", 413);
  const reader = request.body?.getReader();
  let size = 0;
  let text = "";
  const decoder = new TextDecoder();
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 16384) {
        await reader.cancel();
        throw new ApiError("http", 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  }
  return text;
}
export async function readBody(
  request: Request,
  invalidJsonCode?: string,
): Promise<Record<string, unknown>> {
  if (
    !/^application\/json(?:\s*;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    throw new ApiError("http", 415);
  const text = await readTextBounded(request);
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new Error();
    return body;
  } catch {
    throw new ApiError("http", 400, invalidJsonCode ?? null);
  }
}
async function readBodylessAdminPatch(
  request: Request,
): Promise<Record<string, unknown>> {
  const text = await readTextBounded(request);
  // Accept a truly empty 0-byte body even when Content-Type is omitted.
  if (text.length === 0) return {};
  if (
    !/^application\/json(?:\s*;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  ) {
    throw new ApiError("http", 415);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  if (Object.keys(parsed as Record<string, unknown>).length > 0) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  return {};
}
async function readOptionalJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  const text = await readTextBounded(request);
  if (text.length === 0) return {};
  if (
    !/^application\/json(?:\s*;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  ) {
    throw new ApiError("http", 415);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }
  return parsed as Record<string, unknown>;
}
function allowedFields(
  body: Record<string, unknown>,
  fields: string[],
  errorCode?: string,
) {
  if (Object.keys(body).some((key) => !fields.includes(key)))
    throw new ApiError("http", 400, errorCode ?? null);
}
export function clientHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = {};
  const agent = request.headers.get("user-agent");
  if (agent) headers["User-Agent"] = agent.slice(0, 512);
  // Enable only behind an ingress that overwrites this header and blocks direct origin access.
  if (process.env.BFF_TRUST_PROXY_HEADERS === "true") {
    const ip = request.headers.get("x-pawflow-client-ip");
    if (!ip || !isIP(ip)) throw new ApiError("config");
    headers["X-Forwarded-For"] = ip;
    headers["X-Forwarded-Proto"] = "https";
  }
  return headers;
}
export async function upstream(
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" = "GET",
  body?: unknown,
  token?: string,
  client: Record<string, string> = {},
) {
  const base = apiBaseUrl(process.env.PAWFLOW_API_URL ?? "");
  if (production() && new URL(base).protocol !== "https:")
    throw new ApiError("config");
  return createApiClient({
    apiUrl: base,
    fetchImpl: (url, init) => fetch(url, { ...init, redirect: "error" }),
  }).request(path, {
    method,
    body,
    signal: AbortSignal.timeout(8000),
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...client,
    },
  });
}
function authTokens(body: unknown) {
  const data = body as Record<string, unknown>;
  if (
    !data ||
    typeof data.accessToken !== "string" ||
    !data.accessToken ||
    typeof data.refreshToken !== "string" ||
    !/^[\w-]{43}$/.test(data.refreshToken) ||
    data.tokenType !== "Bearer" ||
    typeof data.expiresIn !== "number" ||
    !Number.isFinite(data.expiresIn) ||
    data.expiresIn <= 0 ||
    typeof data.refreshTokenExpiresAt !== "string"
  )
    throw new ApiError("invalid-response");
  const expires = new Date(data.refreshTokenExpiresAt);
  if (!Number.isFinite(expires.getTime()) || expires.getTime() <= Date.now())
    throw new ApiError("invalid-response");
  return {
    tokens: {
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
    } as Tokens,
    expires,
    accessExpires: new Date(Date.now() + data.expiresIn * 1000),
  };
}
function publicResponse(
  path: string,
  body: unknown,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" = "GET",
): unknown {
  const pick = (value: unknown, keys: readonly string[]) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new ApiError("invalid-response");
    const source = value as Record<string, unknown>;
    return Object.fromEntries(
      keys.filter((k) => Object.hasOwn(source, k)).map((k) => [k, source[k]]),
    );
  };
  const projectBooking = (value: unknown, includeLogs: boolean) => {
    const base = pick(value, [
      "id",
      "status",
      "bookedPrice",
      "customerNote",
      "createdAt",
      "updatedAt",
    ]);
    const source = value as Record<string, unknown>;
    const petSource = pick(source.pet, ["id", "name", "breed", "petType"]);
    const pet = {
      ...petSource,
      petType: pick(petSource.petType, ["id", "name"]),
    };
    const service = pick(source.service, ["id", "name", "durationMinutes"]);
    const slot = pick(source.slot, ["id", "slotDate", "startTime", "endTime"]);
    const provider = pick(source.provider, ["id", "businessName", "address"]);
    if (!includeLogs) return { ...base, service, slot, pet, provider };
    if (!Array.isArray(source.statusLogs))
      throw new ApiError("invalid-response");
    const statusLogs = source.statusLogs.map((log) =>
      pick(log, ["id", "oldStatus", "newStatus", "reason", "createdAt"]),
    );
    return { ...base, service, slot, pet, provider, statusLogs };
  };
  const projectProvider = (value: unknown) => {
    const projected = pick(value, [
      "id",
      "ownerId",
      "businessName",
      "address",
      "phone",
      "description",
      "approvalStatus",
      "ratingAvg",
      "ratingCount",
      "createdAt",
      "updatedAt",
    ]);
    if (
      typeof projected.id !== "string" ||
      !validBigIntId(projected.id) ||
      typeof projected.ownerId !== "string" ||
      !validBigIntId(projected.ownerId)
    ) {
      throw new ApiError("invalid-response");
    }
    return projected;
  };
  const projectPayment = (value: unknown) => {
    const projected = pick(value, [
      "id",
      "bookingId",
      "amount",
      "method",
      "paymentStatus",
      "paidAt",
      "createdAt",
      "updatedAt",
    ]);
    if (
      typeof projected.id !== "string" ||
      !validBigIntId(projected.id) ||
      typeof projected.bookingId !== "string" ||
      !validBigIntId(projected.bookingId) ||
      typeof projected.amount !== "string" ||
      !PAYMENT_AMOUNT_PATTERN.test(projected.amount) ||
      (projected.method !== null &&
        (typeof projected.method !== "string" ||
          !PAYMENT_METHODS_SET.has(projected.method))) ||
      typeof projected.paymentStatus !== "string" ||
      !PAYMENT_STATUSES_SET.has(projected.paymentStatus) ||
      (projected.paidAt !== null &&
        (typeof projected.paidAt !== "string" ||
          !Number.isFinite(Date.parse(projected.paidAt)))) ||
      typeof projected.createdAt !== "string" ||
      !Number.isFinite(Date.parse(projected.createdAt)) ||
      typeof projected.updatedAt !== "string" ||
      !Number.isFinite(Date.parse(projected.updatedAt))
    ) {
      throw new ApiError("invalid-response");
    }
    return projected;
  };
  const projectProviderStaff = (value: unknown) => {
    const projected = pick(value, [
      "id",
      "providerId",
      "userId",
      "position",
      "status",
      "createdAt",
      "updatedAt",
    ]);
    if (
      typeof projected.id !== "string" ||
      !validBigIntId(projected.id) ||
      typeof projected.providerId !== "string" ||
      !validBigIntId(projected.providerId) ||
      typeof projected.userId !== "string" ||
      !validBigIntId(projected.userId) ||
      (projected.position !== null && typeof projected.position !== "string") ||
      typeof projected.status !== "string" ||
      !PROVIDER_STAFF_STATUSES_SET.has(projected.status) ||
      typeof projected.createdAt !== "string" ||
      !Number.isFinite(Date.parse(projected.createdAt)) ||
      typeof projected.updatedAt !== "string" ||
      !Number.isFinite(Date.parse(projected.updatedAt))
    ) {
      throw new ApiError("invalid-response");
    }
    return projected;
  };
  const projectWorkingHour = (value: unknown) =>
    pick(value, [
      "id",
      "providerId",
      "dayOfWeek",
      "startTime",
      "endTime",
      "isActive",
      "createdAt",
      "updatedAt",
    ]);
  const projectService = (value: unknown, requireCategory: boolean) => {
    const base = pick(value, [
      "id",
      "providerId",
      "categoryId",
      "name",
      "price",
      "durationMinutes",
      "description",
      "status",
      "createdAt",
      "updatedAt",
    ]);
    const source = value as Record<string, unknown>;
    if (
      requireCategory ||
      (Object.hasOwn(source, "category") &&
        source.category !== undefined &&
        source.category !== null)
    ) {
      const category = pick(source.category, [
        "id",
        "name",
        "description",
        "status",
      ]);
      return { ...base, category };
    }
    return base;
  };
  const projectAvailabilitySlot = (value: unknown, requireService: boolean) => {
    const base = pick(value, [
      "id",
      "providerId",
      "serviceId",
      "slotDate",
      "startTime",
      "endTime",
      "capacity",
      "bookedCount",
      "status",
      "createdAt",
      "updatedAt",
    ]);
    const source = value as Record<string, unknown>;
    if (
      requireService ||
      (Object.hasOwn(source, "service") &&
        source.service !== undefined &&
        source.service !== null)
    ) {
      const service = pick(source.service, [
        "id",
        "categoryId",
        "name",
        "price",
        "durationMinutes",
        "description",
        "status",
      ]);
      return { ...base, service };
    }
    return base;
  };
  const projectProviderBooking = (value: unknown, includeLogs: boolean) => {
    const base = pick(value, [
      "id",
      "status",
      "bookedPrice",
      "customerNote",
      "createdAt",
      "updatedAt",
    ]);
    const source = value as Record<string, unknown>;
    const service = pick(source.service, ["id", "name", "durationMinutes"]);
    const slot = pick(source.slot, ["id", "slotDate", "startTime", "endTime"]);
    const customer = pick(source.customer, ["id", "fullName"]);
    const petSource = pick(source.pet, [
      "id",
      "name",
      "breed",
      "birthDate",
      "weight",
      "healthNote",
      "petType",
    ]);
    const pet = {
      ...petSource,
      petType: pick(petSource.petType, ["id", "name"]),
    };
    if (!includeLogs) return { ...base, service, slot, customer, pet };
    if (!Array.isArray(source.statusLogs))
      throw new ApiError("invalid-response");
    const statusLogs = source.statusLogs.map((log) =>
      pick(log, ["id", "oldStatus", "newStatus", "reason", "createdAt"]),
    );
    return { ...base, service, slot, customer, pet, statusLogs };
  };
  const projectProviderDashboard = (value: unknown) => {
    const base = pick(value, ["providerId"]);
    const source = value as Record<string, unknown>;
    const period = pick(source.period, ["from", "to"]);
    const bookingVolumeByStatus = pick(source.bookingVolumeByStatus, [
      "PENDING_CONFIRMATION",
      "CONFIRMED",
      "REJECTED",
      "COMPLETED",
      "CANCELLED",
      "NO_SHOW",
      "total",
    ]);
    const cancellationRate = pick(source.cancellationRate, [
      "cancelledBookings",
      "resolvedBookings",
      "rate",
    ]);
    if (!Array.isArray(source.popularServices))
      throw new ApiError("invalid-response");
    const popularServices = source.popularServices.map((item) =>
      pick(item, ["serviceId", "serviceName", "completedBookings"]),
    );
    const returningCustomers = pick(source.returningCustomers, ["count"]);
    const recordedRevenue = pick(source.recordedRevenue, ["amount"]);
    const averageRating = pick(source.averageRating, [
      "reviewCount",
      "average",
    ]);
    if (!Array.isArray(source.alerts))
      throw new ApiError("invalid-response");
    const alerts = source.alerts.map((item) => {
      const alertBase = pick(item, [
        "code",
        "severity",
        "message",
        "recommendation",
      ]);
      const alertSource = item as Record<string, unknown>;
      const code = typeof alertBase.code === "string" ? alertBase.code : "";
      if (!Object.hasOwn(DSS_ALERT_CONTEXT_KEYS, code))
        throw new ApiError("invalid-response");
      const context = pick(alertSource.context, DSS_ALERT_CONTEXT_KEYS[code]);
      return { ...alertBase, context };
    });
    return {
      ...base,
      period,
      bookingVolumeByStatus,
      cancellationRate,
      popularServices,
      returningCustomers,
      recordedRevenue,
      averageRating,
      alerts,
    };
  };
  if (
    path === "bookings" ||
    /^bookings\/mine\/[1-9]\d{0,18}\/cancel$/.test(path)
  )
    return projectBooking(body, false);
  if (path === "bookings/mine") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map((item) => projectBooking(item, false));
  }
  if (/^bookings\/mine\/[1-9]\d{0,18}$/.test(path))
    return projectBooking(body, true);
  if (path === "providers" && method === "POST") return projectProvider(body);
  if (path === "providers/me") return projectProvider(body);
  if (path === "payments/provider") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map(projectPayment);
  }
  if (/^payments\/provider\/booking\/[1-9]\d{0,18}$/.test(path)) {
    return projectPayment(body);
  }
  if (path === "providers/staff") {
    if (method === "GET") {
      if (!Array.isArray(body)) throw new ApiError("invalid-response");
      return body.map(projectProviderStaff);
    }
    return projectProviderStaff(body);
  }
  if (/^providers\/staff\/[1-9]\d{0,18}$/.test(path)) {
    return projectProviderStaff(body);
  }
  if (path === "providers/working-hours") {
    if (method === "GET") {
      if (!Array.isArray(body)) throw new ApiError("invalid-response");
      return body.map(projectWorkingHour);
    }
    return projectWorkingHour(body);
  }
  if (/^providers\/working-hours\/[1-9]\d{0,18}$/.test(path))
    return projectWorkingHour(body);
  if (path === "services/mine") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map((item) => projectService(item, true));
  }
  if (path === "services") return projectService(body, false);
  if (/^services\/mine\/[1-9]\d{0,18}$/.test(path))
    return projectService(body, method === "GET");
  if (path === "availability/mine") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map((item) => projectAvailabilitySlot(item, true));
  }
  if (path === "availability") return projectAvailabilitySlot(body, false);
  if (/^availability\/mine\/[1-9]\d{0,18}$/.test(path))
    return projectAvailabilitySlot(body, method === "GET");
  if (path === "bookings/provider") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map((item) => projectProviderBooking(item, false));
  }
  if (/^bookings\/provider\/[1-9]\d{0,18}$/.test(path))
    return projectProviderBooking(body, true);
  if (
    /^bookings\/provider\/[1-9]\d{0,18}\/(?:confirm|reject|complete|no-show)$/.test(
      path,
    )
  )
    return projectProviderBooking(body, false);
  const projectAdminStatistics = (value: unknown) => {
    const source = pick(value, [
      "providers",
      "customers",
      "bookings",
      "services",
      "ratings",
    ]);
    return {
      providers: pick(source.providers, ["total"]),
      customers: pick(source.customers, ["total"]),
      bookings: pick(source.bookings, ["total"]),
      services: pick(source.services, ["total"]),
      ratings: pick(source.ratings, ["total"]),
    };
  };
  const projectAdminProvider = (value: unknown) => {
    const base = pick(value, [
      "id",
      "businessName",
      "address",
      "phone",
      "description",
      "approvalStatus",
      "ratingAvg",
      "ratingCount",
      "createdAt",
      "updatedAt",
    ]);
    const source = value as Record<string, unknown>;
    const owner = pick(source.owner, [
      "id",
      "fullName",
      "email",
      "phone",
      "role",
      "status",
    ]);
    return { ...base, owner };
  };
  const projectAdminUser = (value: unknown) =>
    pick(value, [
      "id",
      "fullName",
      "email",
      "phone",
      "role",
      "status",
      "createdAt",
      "updatedAt",
    ]);
  const projectAdminServiceCategory = (value: unknown) =>
    pick(value, [
      "id",
      "name",
      "description",
      "status",
      "createdAt",
      "updatedAt",
    ]);
  const projectAdminPetType = (value: unknown) =>
    pick(value, ["id", "name", "status", "createdAt", "updatedAt"]);
  const projectAdminActivityLog = (value: unknown) => {
    const base = pick(value, [
      "id",
      "adminUserId",
      "action",
      "targetType",
      "targetId",
      "createdAt",
    ]);
    const source = value as Record<string, unknown>;
    const action = typeof base.action === "string" ? base.action : "";
    const targetType =
      typeof base.targetType === "string" ? base.targetType : "";
    if (
      !Object.hasOwn(ADMIN_ACTIVITY_METADATA_KEYS, action) ||
      !ADMIN_ACTIVITY_TARGET_TYPES.has(targetType)
    ) {
      throw new ApiError("invalid-response");
    }
    let metadata: Record<string, unknown> | null = null;
    if (source.metadata !== null && source.metadata !== undefined) {
      if (
        typeof source.metadata !== "object" ||
        Array.isArray(source.metadata)
      ) {
        throw new ApiError("invalid-response");
      }
      const rawMeta = pick(
        source.metadata,
        ADMIN_ACTIVITY_METADATA_KEYS[action],
      );
      const safeMeta: Record<string, unknown> = {};
      for (const [key, fieldValue] of Object.entries(rawMeta)) {
        if (key === "changedFields") {
          if (
            !Array.isArray(fieldValue) ||
            fieldValue.some((entry) => typeof entry !== "string")
          ) {
            throw new ApiError("invalid-response");
          }
          safeMeta[key] = [...fieldValue];
        } else if (key === "ratingAvg") {
          if (
            fieldValue !== null &&
            typeof fieldValue !== "string" &&
            (typeof fieldValue !== "number" || !Number.isFinite(fieldValue))
          ) {
            throw new ApiError("invalid-response");
          }
          safeMeta[key] = fieldValue;
        } else if (key === "ratingCount") {
          if (
            typeof fieldValue !== "number" ||
            !Number.isSafeInteger(fieldValue) ||
            fieldValue < 0
          ) {
            throw new ApiError("invalid-response");
          }
          safeMeta[key] = fieldValue;
        } else if (
          key === "fromVisible" ||
          key === "toVisible" ||
          key === "adminNoteChanged"
        ) {
          if (typeof fieldValue !== "boolean") {
            throw new ApiError("invalid-response");
          }
          safeMeta[key] = fieldValue;
        } else {
          if (typeof fieldValue !== "string") {
            throw new ApiError("invalid-response");
          }
          safeMeta[key] = fieldValue;
        }
      }
      metadata = safeMeta;
    }
    return { ...base, metadata };
  };
  const projectAdminActivityLogList = (value: unknown) => {
    const source = pick(value, ["items", "pagination"]);
    if (!Array.isArray(source.items)) throw new ApiError("invalid-response");
    const items = source.items.map(projectAdminActivityLog);
    const pagination = pick(source.pagination, ["limit", "offset", "total"]);
    return { items, pagination };
  };
  if (path === "dashboard/provider") return projectProviderDashboard(body);
  if (path === "admin/statistics") return projectAdminStatistics(body);
  if (path === "admin/providers") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map(projectAdminProvider);
  }
  if (
    /^admin\/providers\/[1-9]\d{0,18}(?:\/(?:approve|reject|suspend|reactivate))?$/.test(
      path,
    )
  ) {
    return projectAdminProvider(body);
  }
  if (path === "admin/users") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map(projectAdminUser);
  }
  if (
    /^admin\/users\/[1-9]\d{0,18}(?:\/(?:suspend|reactivate))?$/.test(path)
  ) {
    return projectAdminUser(body);
  }
  if (path === "admin/service-categories") {
    if (method === "GET") {
      if (!Array.isArray(body)) throw new ApiError("invalid-response");
      return body.map(projectAdminServiceCategory);
    }
    return projectAdminServiceCategory(body);
  }
  if (
    /^admin\/service-categories\/[1-9]\d{0,18}(?:\/(?:activate|deactivate))?$/.test(
      path,
    )
  ) {
    return projectAdminServiceCategory(body);
  }
  if (path === "admin/pet-types") {
    if (method === "GET") {
      if (!Array.isArray(body)) throw new ApiError("invalid-response");
      return body.map(projectAdminPetType);
    }
    return projectAdminPetType(body);
  }
  if (
    /^admin\/pet-types\/[1-9]\d{0,18}(?:\/(?:activate|deactivate))?$/.test(path)
  ) {
    return projectAdminPetType(body);
  }
  if (path === "admin/activity-logs") {
    return projectAdminActivityLogList(body);
  }
  if (/^admin\/activity-logs\/[1-9]\d{0,18}$/.test(path)) {
    return projectAdminActivityLog(body);
  }
  const isIsoTimestamp = (value: unknown): value is string =>
    typeof value === "string" && Number.isFinite(Date.parse(value));
  const projectNotification = (value: unknown) => {
    const base = pick(value, [
      "id",
      "type",
      "title",
      "body",
      "payload",
      "target",
      "isRead",
      "readAt",
      "createdAt",
    ]);
    if (
      typeof base.id !== "string" ||
      !validBigIntId(base.id) ||
      typeof base.type !== "string" ||
      !NOTIFICATION_TYPES_SET.has(base.type) ||
      typeof base.title !== "string" ||
      !base.title.trim() ||
      typeof base.body !== "string" ||
      typeof base.isRead !== "boolean" ||
      !isIsoTimestamp(base.createdAt)
    ) {
      throw new ApiError("invalid-response");
    }
    const readAt = base.readAt === null ? null : base.readAt;
    if (readAt !== null && !isIsoTimestamp(readAt)) {
      throw new ApiError("invalid-response");
    }
    if (base.isRead !== (readAt !== null)) {
      throw new ApiError("invalid-response");
    }
    const rawPayload = base.payload ?? {};
    if (
      !rawPayload ||
      typeof rawPayload !== "object" ||
      Array.isArray(rawPayload)
    ) {
      throw new ApiError("invalid-response");
    }
    const payload: Record<string, string | number | boolean | null> = {};
    for (const [k, v] of Object.entries(
      rawPayload as Record<string, unknown>,
    )) {
      if (
        v === null ||
        typeof v === "string" ||
        typeof v === "boolean" ||
        (typeof v === "number" && Number.isFinite(v))
      ) {
        payload[k] = v;
      } else {
        throw new ApiError("invalid-response");
      }
    }
    let target: { type: string; id: string } | null = null;
    if (base.target !== null && base.target !== undefined) {
      const projectedTarget = pick(base.target, ["type", "id"]);
      if (
        typeof projectedTarget.type !== "string" ||
        !NOTIFICATION_TARGET_TYPES_SET.has(projectedTarget.type) ||
        typeof projectedTarget.id !== "string" ||
        !validBigIntId(projectedTarget.id)
      ) {
        throw new ApiError("invalid-response");
      }
      target = { type: projectedTarget.type, id: projectedTarget.id };
    }
    return {
      id: base.id,
      type: base.type,
      title: base.title,
      body: base.body,
      payload,
      target,
      isRead: base.isRead,
      readAt,
      createdAt: base.createdAt,
    };
  };
  const projectNotificationPage = (value: unknown) => {
    const source = pick(value, ["items", "meta", "query"]);
    if (!Array.isArray(source.items)) throw new ApiError("invalid-response");
    const items = source.items.map(projectNotification);
    const meta = pick(source.meta, [
      "page",
      "limit",
      "totalItems",
      "totalPages",
      "hasNextPage",
      "hasPreviousPage",
    ]);
    for (const key of ["page", "limit", "totalItems", "totalPages"] as const) {
      const num = meta[key];
      const min = key === "page" || key === "limit" ? 1 : 0;
      if (typeof num !== "number" || !Number.isSafeInteger(num) || num < min) {
        throw new ApiError("invalid-response");
      }
    }
    if (
      typeof meta.hasNextPage !== "boolean" ||
      typeof meta.hasPreviousPage !== "boolean"
    ) {
      throw new ApiError("invalid-response");
    }
    const query = pick(source.query, ["status", "maxId"]);
    if (
      typeof query.status !== "string" ||
      !NOTIFICATION_READ_FILTERS.has(query.status)
    ) {
      throw new ApiError("invalid-response");
    }
    if (
      query.maxId !== null &&
      (typeof query.maxId !== "string" || !validBigIntId(query.maxId))
    ) {
      throw new ApiError("invalid-response");
    }
    return { items, meta, query };
  };
  const projectUnreadCount = (value: unknown) => {
    const projected = pick(value, ["unreadCount"]);
    if (
      typeof projected.unreadCount !== "number" ||
      !Number.isSafeInteger(projected.unreadCount) ||
      projected.unreadCount < 0
    ) {
      throw new ApiError("invalid-response");
    }
    return projected;
  };
  const projectReadAllResult = (value: unknown) => {
    const projected = pick(value, ["markedCount", "unreadCount"]);
    if (
      typeof projected.markedCount !== "number" ||
      !Number.isSafeInteger(projected.markedCount) ||
      projected.markedCount < 0 ||
      typeof projected.unreadCount !== "number" ||
      !Number.isSafeInteger(projected.unreadCount) ||
      projected.unreadCount < 0
    ) {
      throw new ApiError("invalid-response");
    }
    return projected;
  };
  const projectNotificationPreferences = (value: unknown) => {
    const projected = pick(value, [
      "pushEnabled",
      "pushEnabledAt",
      "pushAvailable",
      "updatedAt",
    ]);
    if (
      typeof projected.pushEnabled !== "boolean" ||
      typeof projected.pushAvailable !== "boolean"
    ) {
      throw new ApiError("invalid-response");
    }
    if (
      projected.pushEnabledAt !== null &&
      !isIsoTimestamp(projected.pushEnabledAt)
    ) {
      throw new ApiError("invalid-response");
    }
    if (projected.updatedAt !== null && !isIsoTimestamp(projected.updatedAt)) {
      throw new ApiError("invalid-response");
    }
    return {
      pushEnabled: projected.pushEnabled,
      pushEnabledAt: projected.pushEnabledAt,
      pushAvailable: projected.pushAvailable,
      updatedAt: projected.updatedAt,
    };
  };
  if (path === "notifications") return projectNotificationPage(body);
  if (path === "notifications/unread-count") return projectUnreadCount(body);
  if (path === "notifications/read-all") return projectReadAllResult(body);
  if (
    /^notifications\/[1-9]\d{0,18}(?:\/read)?$/.test(path)
  ) {
    return projectNotification(body);
  }
  if (path === "notification-preferences") {
    return projectNotificationPreferences(body);
  }
  const projectPushDevice = (value: unknown) => {
    const projected = pick(value, [
      "id",
      "platform",
      "registrationKind",
      "current",
      "stale",
      "registeredAt",
      "lastSeenAt",
    ]);
    if (
      typeof projected.id !== "string" ||
      !validBigIntId(projected.id) ||
      typeof projected.platform !== "string" ||
      !PUSH_DEVICE_PLATFORMS_SET.has(projected.platform) ||
      typeof projected.registrationKind !== "string" ||
      !PUSH_DEVICE_KINDS_SET.has(projected.registrationKind) ||
      typeof projected.current !== "boolean" ||
      typeof projected.stale !== "boolean" ||
      !isIsoTimestamp(projected.registeredAt) ||
      !isIsoTimestamp(projected.lastSeenAt)
    ) {
      throw new ApiError("invalid-response");
    }
    return {
      id: projected.id,
      platform: projected.platform,
      registrationKind: projected.registrationKind,
      current: projected.current,
      stale: projected.stale,
      registeredAt: projected.registeredAt,
      lastSeenAt: projected.lastSeenAt,
    };
  };
  if (path === "push-devices") {
    if (method === "POST") {
      const source = pick(body, ["result", "device"]);
      if (
        typeof source.result !== "string" ||
        !PUSH_DEVICE_RESULTS_SET.has(source.result)
      ) {
        throw new ApiError("invalid-response");
      }
      return {
        result: source.result,
        device: projectPushDevice(source.device),
      };
    }
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map(projectPushDevice);
  }
  const projectCustomerReview = (value: unknown) => {
    const base = pick(value, [
      "id",
      "bookingId",
      "rating",
      "comment",
      "providerResponse",
      "respondedAt",
      "isVisible",
      "createdAt",
      "updatedAt",
    ]);
    if (
      typeof base.id !== "string" ||
      !validBigIntId(base.id) ||
      typeof base.bookingId !== "string" ||
      !validBigIntId(base.bookingId) ||
      typeof base.rating !== "number" ||
      !Number.isSafeInteger(base.rating) ||
      base.rating < 1 ||
      base.rating > 5 ||
      (base.comment !== null && typeof base.comment !== "string") ||
      (base.providerResponse !== null &&
        typeof base.providerResponse !== "string") ||
      (base.respondedAt !== null && !isIsoTimestamp(base.respondedAt)) ||
      typeof base.isVisible !== "boolean" ||
      !isIsoTimestamp(base.createdAt) ||
      !isIsoTimestamp(base.updatedAt)
    ) {
      throw new ApiError("invalid-response");
    }
    if ((base.providerResponse === null) !== (base.respondedAt === null)) {
      throw new ApiError("invalid-response");
    }
    return base;
  };
  const projectCustomerComplaint = (value: unknown) => {
    const base = pick(value, [
      "id",
      "bookingId",
      "reason",
      "status",
      "adminNote",
      "resolvedAt",
      "createdAt",
      "updatedAt",
    ]);
    if (
      typeof base.id !== "string" ||
      !validBigIntId(base.id) ||
      typeof base.bookingId !== "string" ||
      !validBigIntId(base.bookingId) ||
      typeof base.reason !== "string" ||
      typeof base.status !== "string" ||
      !ADMIN_COMPLAINT_STATUSES.has(base.status) ||
      (base.adminNote !== null && typeof base.adminNote !== "string") ||
      (base.resolvedAt !== null && !isIsoTimestamp(base.resolvedAt)) ||
      !isIsoTimestamp(base.createdAt) ||
      !isIsoTimestamp(base.updatedAt)
    ) {
      throw new ApiError("invalid-response");
    }
    return base;
  };
  const projectAdminComplaint = (value: unknown) => {
    const base = pick(value, [
      "id",
      "bookingId",
      "createdBy",
      "reason",
      "status",
      "adminNote",
      "resolvedBy",
      "resolvedAt",
      "createdAt",
      "updatedAt",
    ]);
    if (
      typeof base.id !== "string" ||
      !validBigIntId(base.id) ||
      typeof base.bookingId !== "string" ||
      !validBigIntId(base.bookingId) ||
      typeof base.createdBy !== "string" ||
      !validBigIntId(base.createdBy) ||
      typeof base.reason !== "string" ||
      typeof base.status !== "string" ||
      !ADMIN_COMPLAINT_STATUSES.has(base.status) ||
      (base.adminNote !== null && typeof base.adminNote !== "string") ||
      (base.resolvedBy !== null &&
        (typeof base.resolvedBy !== "string" ||
          !validBigIntId(base.resolvedBy))) ||
      (base.resolvedAt !== null && !isIsoTimestamp(base.resolvedAt)) ||
      !isIsoTimestamp(base.createdAt) ||
      !isIsoTimestamp(base.updatedAt)
    ) {
      throw new ApiError("invalid-response");
    }
    return base;
  };
  const projectProviderReview = (value: unknown) => {
    const base = pick(value, [
      "id",
      "rating",
      "comment",
      "isVisible",
      "createdAt",
      "booking",
      "customer",
      "response",
    ]);
    if (
      typeof base.id !== "string" ||
      !validBigIntId(base.id) ||
      typeof base.rating !== "number" ||
      !Number.isSafeInteger(base.rating) ||
      base.rating < 1 ||
      base.rating > 5 ||
      (base.comment !== null && typeof base.comment !== "string") ||
      typeof base.isVisible !== "boolean" ||
      !isIsoTimestamp(base.createdAt)
    ) {
      throw new ApiError("invalid-response");
    }
    const bookingObj = pick(base.booking, ["id", "service", "slot"]);
    const serviceObj = pick(bookingObj.service, ["id", "name"]);
    const slotObj = pick(bookingObj.slot, ["slotDate", "startTime"]);
    if (
      typeof bookingObj.id !== "string" ||
      !validBigIntId(bookingObj.id) ||
      typeof serviceObj.id !== "string" ||
      !validBigIntId(serviceObj.id) ||
      typeof serviceObj.name !== "string" ||
      typeof slotObj.slotDate !== "string" ||
      !isValidCalendarDate(slotObj.slotDate) ||
      typeof slotObj.startTime !== "string" ||
      !TIME_OF_DAY_PATTERN.test(slotObj.startTime)
    ) {
      throw new ApiError("invalid-response");
    }
    const customerObj = pick(base.customer, ["fullName"]);
    if (typeof customerObj.fullName !== "string") {
      throw new ApiError("invalid-response");
    }
    let response: {
      text: string;
      respondedAt: string;
      respondedBy: { id: string; fullName: string } | null;
    } | null = null;
    if (base.response !== null) {
      const respObj = pick(base.response, [
        "text",
        "respondedAt",
        "respondedBy",
      ]);
      if (
        typeof respObj.text !== "string" ||
        !respObj.text.trim() ||
        !isIsoTimestamp(respObj.respondedAt)
      ) {
        throw new ApiError("invalid-response");
      }
      let respondedBy: { id: string; fullName: string } | null = null;
      if (respObj.respondedBy !== null) {
        const rb = pick(respObj.respondedBy, ["id", "fullName"]);
        if (
          typeof rb.id !== "string" ||
          !validBigIntId(rb.id) ||
          typeof rb.fullName !== "string"
        ) {
          throw new ApiError("invalid-response");
        }
        respondedBy = { id: rb.id, fullName: rb.fullName };
      }
      response = {
        text: respObj.text,
        respondedAt: respObj.respondedAt,
        respondedBy,
      };
    }
    return {
      id: base.id,
      rating: base.rating,
      comment: base.comment,
      isVisible: base.isVisible,
      createdAt: base.createdAt,
      booking: {
        id: bookingObj.id,
        service: { id: serviceObj.id, name: serviceObj.name },
        slot: { slotDate: slotObj.slotDate, startTime: slotObj.startTime },
      },
      customer: { fullName: customerObj.fullName },
      response,
    };
  };
  const projectProviderReviewPage = (value: unknown) => {
    const source = pick(value, ["items", "meta", "query"]);
    if (!Array.isArray(source.items)) throw new ApiError("invalid-response");
    const items = source.items.map(projectProviderReview);
    const meta = pick(source.meta, [
      "page",
      "limit",
      "totalItems",
      "totalPages",
      "hasNextPage",
      "hasPreviousPage",
    ]);
    for (const key of ["page", "limit", "totalItems", "totalPages"] as const) {
      const num = meta[key];
      const min = key === "page" || key === "limit" ? 1 : 0;
      if (typeof num !== "number" || !Number.isSafeInteger(num) || num < min) {
        throw new ApiError("invalid-response");
      }
    }
    if (
      typeof meta.hasNextPage !== "boolean" ||
      typeof meta.hasPreviousPage !== "boolean"
    ) {
      throw new ApiError("invalid-response");
    }
    const query = pick(source.query, [
      "rating",
      "visibility",
      "responded",
      "sort",
      "maxId",
    ]);
    if (
      query.rating !== null &&
      (typeof query.rating !== "number" ||
        !Number.isSafeInteger(query.rating) ||
        query.rating < 1 ||
        query.rating > 5)
    ) {
      throw new ApiError("invalid-response");
    }
    if (
      typeof query.visibility !== "string" ||
      !PROVIDER_REVIEW_VISIBILITY_FILTERS.has(query.visibility) ||
      typeof query.responded !== "string" ||
      !PROVIDER_REVIEW_RESPONDED_FILTERS.has(query.responded) ||
      typeof query.sort !== "string" ||
      !PROVIDER_REVIEW_SORTS.has(query.sort)
    ) {
      throw new ApiError("invalid-response");
    }
    if (
      query.maxId !== null &&
      (typeof query.maxId !== "string" || !validBigIntId(query.maxId))
    ) {
      throw new ApiError("invalid-response");
    }
    return { items, meta, query };
  };
  const projectAdminReview = (value: unknown) => {
    const base = pick(value, [
      "id",
      "bookingId",
      "rating",
      "comment",
      "providerResponse",
      "respondedBy",
      "respondedAt",
      "isVisible",
      "createdAt",
      "updatedAt",
      "booking",
    ]);
    if (
      typeof base.id !== "string" ||
      !validBigIntId(base.id) ||
      typeof base.bookingId !== "string" ||
      !validBigIntId(base.bookingId) ||
      typeof base.rating !== "number" ||
      !Number.isSafeInteger(base.rating) ||
      base.rating < 1 ||
      base.rating > 5 ||
      (base.comment !== null && typeof base.comment !== "string") ||
      (base.providerResponse !== null &&
        typeof base.providerResponse !== "string") ||
      (base.respondedAt !== null && !isIsoTimestamp(base.respondedAt)) ||
      typeof base.isVisible !== "boolean" ||
      !isIsoTimestamp(base.createdAt) ||
      !isIsoTimestamp(base.updatedAt)
    ) {
      throw new ApiError("invalid-response");
    }
    if ((base.providerResponse === null) !== (base.respondedAt === null)) {
      throw new ApiError("invalid-response");
    }
    let respondedBy: { id: string; fullName: string } | null = null;
    if (base.respondedBy !== null) {
      if (base.providerResponse === null) {
        throw new ApiError("invalid-response");
      }
      const rb = pick(base.respondedBy, ["id", "fullName"]);
      if (
        typeof rb.id !== "string" ||
        !validBigIntId(rb.id) ||
        typeof rb.fullName !== "string"
      ) {
        throw new ApiError("invalid-response");
      }
      respondedBy = { id: rb.id, fullName: rb.fullName };
    }
    const bookingObj = pick(base.booking, [
      "id",
      "customerId",
      "providerId",
      "serviceId",
      "status",
    ]);
    if (
      typeof bookingObj.id !== "string" ||
      !validBigIntId(bookingObj.id) ||
      typeof bookingObj.customerId !== "string" ||
      !validBigIntId(bookingObj.customerId) ||
      typeof bookingObj.providerId !== "string" ||
      !validBigIntId(bookingObj.providerId) ||
      typeof bookingObj.serviceId !== "string" ||
      !validBigIntId(bookingObj.serviceId) ||
      typeof bookingObj.status !== "string" ||
      !BOOKING_STATUSES_SET.has(bookingObj.status)
    ) {
      throw new ApiError("invalid-response");
    }
    return {
      id: base.id,
      bookingId: base.bookingId,
      rating: base.rating,
      comment: base.comment,
      providerResponse: base.providerResponse,
      respondedBy,
      respondedAt: base.respondedAt,
      isVisible: base.isVisible,
      createdAt: base.createdAt,
      updatedAt: base.updatedAt,
      booking: bookingObj,
    };
  };
  if (path === "reviews/mine") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map(projectCustomerReview);
  }
  if (/^bookings\/[1-9]\d{0,18}\/reviews$/.test(path)) {
    return projectCustomerReview(body);
  }
  if (path === "complaints/mine") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map(projectCustomerComplaint);
  }
  if (
    /^complaints\/mine\/[1-9]\d{0,18}$/.test(path) ||
    /^bookings\/[1-9]\d{0,18}\/complaints$/.test(path)
  ) {
    return projectCustomerComplaint(body);
  }
  if (path === "providers/me/reviews") {
    return projectProviderReviewPage(body);
  }
  if (/^providers\/me\/reviews\/[1-9]\d{0,18}\/response$/.test(path)) {
    return projectProviderReview(body);
  }
  if (path === "admin/reviews") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map(projectAdminReview);
  }
  if (/^admin\/reviews\/[1-9]\d{0,18}(?:\/(?:hide|restore))?$/.test(path)) {
    return projectAdminReview(body);
  }
  if (path === "admin/complaints") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map(projectAdminComplaint);
  }
  if (
    /^admin\/complaints\/[1-9]\d{0,18}(?:\/(?:review|resolve|reject))?$/.test(
      path,
    )
  ) {
    return projectAdminComplaint(body);
  }
  if (body === null) return null;
  if (path === "users/me")
    return pick(body, [
      "id",
      "fullName",
      "email",
      "phone",
      "role",
      "status",
      "createdAt",
      "updatedAt",
    ]);
  if (path.startsWith("pets")) {
    const pet = (value: unknown) =>
      pick(value, [
        "id",
        "ownerId",
        "petTypeId",
        "name",
        "breed",
        "birthDate",
        "weight",
        "healthNote",
        "status",
        "createdAt",
        "updatedAt",
      ]);
    return Array.isArray(body) ? body.map(pet) : pet(body);
  }
  if (path === "pet-types") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map((value) => pick(value, ["id", "name"]));
  }
  if (path === "auth/sessions") {
    if (!Array.isArray(body)) throw new ApiError("invalid-response");
    return body.map((value) =>
      pick(value, [
        "id",
        "createdAt",
        "lastUsedAt",
        "expiresAt",
        "userAgent",
        "ipAddress",
        "current",
      ]),
    );
  }
  return pick(body, ["message", "expiresAt"]);
}
const errorResponse = (
  error: unknown,
  path = "",
  fallbackCorrelationId?: string,
) => {
  const status =
    error instanceof SessionEnded
      ? 401
      : error instanceof SessionBusy
        ? 409
        : error instanceof ApiError
          ? error.kind === "invalid-response"
            ? 503
            : (error.status ?? 503)
          : 503;
  const specificCode =
    error instanceof SessionEnded
      ? "SESSION_ENDED"
      : error instanceof SessionBusy
        ? "SESSION_BUSY"
        : error instanceof ApiError
          ? (error.code ??
            bookingErrorCode(path, error) ??
            customerFeedbackErrorCode(path, error) ??
            providerErrorCode(path, error) ??
            adminErrorCode(path, error) ??
            notificationErrorCode(path, error) ??
            pushDeviceErrorCode(path, error))
          : null;
  const code = specificCode ?? fallbackErrorCodeForStatus(status);
  const correlationId = resolveCorrelationId(
    error instanceof ApiError ? error.correlationId : null,
    fallbackCorrelationId,
  );
  const retry = error instanceof ApiError ? error.retryAfterSeconds : null;
  return Response.json(
    {
      message: sanitizedErrorMessageForStatus(status),
      code,
      correlationId,
      ...(retry ? { retryAfterSeconds: retry } : {}),
    },
    {
      status,
      headers: bffResponseHeaders(
        correlationId,
        retry ? { "Retry-After": String(retry) } : {},
      ),
    },
  );
};
export async function handleBff(
  request: Request,
  path: string,
  deps?: BffHandlerDeps,
): Promise<Response> {
  let correlationId = resolveCorrelationId(
    request.headers.get(CORRELATION_ID_HEADER),
    request.headers.get(REQUEST_ID_HEADER),
  );
  try {
    const backend = async (
      upstreamPath: string,
      upstreamMethod: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" = "GET",
      upstreamBody?: unknown,
      upstreamToken?: string,
      extraHeaders: Record<string, string> = {},
    ) => {
      try {
        const result = await upstream(
          upstreamPath,
          upstreamMethod,
          upstreamBody,
          upstreamToken,
          {
            ...clientHeaders(request),
            [REQUEST_ID_HEADER]: correlationId,
            ...extraHeaders,
          },
        );
        const fromBe =
          acceptCorrelationId(result.headers.get(REQUEST_ID_HEADER)) ??
          acceptCorrelationId(result.headers.get(CORRELATION_ID_HEADER));
        if (fromBe) correlationId = fromBe;
        return result;
      } catch (err) {
        if (err instanceof ApiError) {
          const fromBe = acceptCorrelationId(err.correlationId);
          if (fromBe) correlationId = fromBe;
        }
        throw err;
      }
    };
    const method = request.method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    if (method !== "GET" && !trustedOrigin(request))
      return Response.json(
        {
          message: sanitizedErrorMessageForStatus(403),
          code: "CSRF_REJECTED",
          correlationId,
        },
        { status: 403, headers: bffResponseHeaders(correlationId) },
      );
    const bodylessMutation =
      isAdminBodylessPatch(path, method) ||
      isNotificationBodylessPatch(path, method) ||
      isPushDeviceBodylessDelete(path, method) ||
      isProviderStaffBodylessDelete(path, method);
    const skipBodyForMethodNotAllowed = isPushDeviceDisallowedMethod(
      path,
      method,
    );
    const optionalBodyPatch =
      isNotificationOptionalBodyPatch(path, method) ||
      isAdminOptionalBodyPatch(path, method);
    const strictInputRoute =
      isAdminPath(path) ||
      isNotificationPath(path) ||
      isPushDevicePath(path) ||
      isCustomerFeedbackPath(path) ||
      isProviderReviewPath(path) ||
      isProviderPaymentPath(path) ||
      isProviderStaffPath(path) ||
      path === "providers";
    const body =
      method !== "GET" && !skipBodyForMethodNotAllowed
        ? bodylessMutation
          ? await readBodylessAdminPatch(request)
          : optionalBodyPatch
            ? await readOptionalJsonBody(request)
            : await readBody(
                request,
                strictInputRoute ? "INVALID_INPUT" : undefined,
              )
        : undefined;
    const raw = request.headers
      .get("cookie")
      ?.split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith(cookieName() + "="))
      ?.slice(cookieName().length + 1);
    const store = deps?.store ?? sessionStore();
    let row =
      raw && /^[\w-]{43}$/.test(raw)
        ? await store.read(sessionHash(raw))
        : null;
    const reply = (
      data: unknown,
      status = 200,
      extra: Record<string, string> = {},
    ) =>
      status === 204
        ? new Response(null, {
            status,
            headers: bffResponseHeaders(correlationId, extra),
          })
        : Response.json(data, {
            status,
            headers: bffResponseHeaders(correlationId, extra),
          });
    const access = async (current: Session) =>
      store.access(current.id_hash, current.generation, async (tokens) => {
        const result = await backend("/auth/refresh", "POST", {
          refreshToken: tokens.refreshToken,
        });
        const next = authTokens(result.body);
        const user = decodeUser(
          (await backend("/auth/me", "GET", undefined, next.tokens.accessToken))
            .body,
        );
        if (user.id !== current.user_id) throw new SessionEnded();
        return next;
      });
    if (path === "session" && method === "POST") {
      let newCookie: string | undefined;
      if (!row || row.state === "revoked") {
        const created = await store.create();
        row = created.row;
        newCookie = created.cookie;
      }
      if (row.state === "anonymous")
        return reply(
          { generation: row.generation, user: null },
          200,
          newCookie ? { "Set-Cookie": cookie(newCookie) } : {},
        );
      if (row.state === "authenticating") throw new SessionBusy();
      row = await access(row);
      try {
        const user = decodeUser(
          (
            await backend(
              "/auth/me",
              "GET",
              undefined,
              store.open(row).accessToken,
            )
          ).body,
        );
        if (user.id !== row.user_id) {
          await store.revoke(row.id_hash, row.generation);
          throw new SessionEnded();
        }
        await store.assertCurrent(row);
        return reply({ generation: row.generation, user });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401)
          await store.revoke(row.id_hash, row.generation);
        throw error;
      }
    }
    if (path === "auth/logout" && method === "POST") {
      const generation = request.headers.get("x-bff-generation") ?? "";
      if (!raw || !/^[\w-]{43}$/.test(raw) || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(generation))
        throw new SessionEnded();
      const ended = await store.end(sessionHash(raw), generation);
      let revoked = ended.state !== "revoked";
      if (ended.tokens) {
        try {
          let token = store.open(ended).accessToken;
          if (
            !ended.access_expires_at ||
            ended.access_expires_at.getTime() <= Date.now()
          ) {
            // Only an uncontested active owner can consume this token once after the local fence.
            if (
              ended.state !== "active" ||
              ended.expires_at.getTime() <= Date.now()
            )
              throw new SessionEnded();
            token = authTokens(
              (
                await backend("/auth/refresh", "POST", {
                  refreshToken: store.open(ended).refreshToken,
                })
              ).body,
            ).tokens.accessToken;
          }
          await backend("/auth/logout", "POST", {}, token);
        } catch {
          revoked = false;
        }
      }
      return reply({ revoked }, 200, { "Set-Cookie": cookie("", true) });
    }
    if (
      !row ||
      row.state === "revoked" ||
      request.headers.get("x-bff-generation") !== row.generation
    )
      throw new SessionEnded();
    if (
      (path === "auth/login" || path === "auth/register") &&
      method === "POST"
    ) {
      allowedFields(
        body!,
        path.endsWith("login")
          ? ["email", "password", "turnstileToken"]
          : ["email", "password", "fullName", "phone", "turnstileToken"],
      );
      const claimed = await store.beginLogin(row.id_hash, row.generation);
      let issued: ReturnType<typeof authTokens> | undefined;
      try {
        issued = authTokens((await backend("/" + path, "POST", body)).body);
        const user = decodeUser(
          (
            await backend(
              "/auth/me",
              "GET",
              undefined,
              issued.tokens.accessToken,
            )
          ).body,
        );
        const sessions = (
          await backend(
            "/auth/sessions",
            "GET",
            undefined,
            issued.tokens.accessToken,
          )
        ).body;
        const current = Array.isArray(sessions)
          ? sessions.find((s) => s?.current === true)
          : undefined;
        if (
          !current ||
          typeof current.id !== "string" ||
          !/^[\da-f-]{36}$/i.test(current.id)
        )
          throw new ApiError("invalid-response");
        const activated = await store.activate(
          claimed,
          issued.tokens,
          user.id,
          current.id,
          issued.expires,
          issued.accessExpires,
        );
        return reply(
          { generation: activated.row.generation, user },
          path.endsWith("register") ? 201 : 200,
          { "Set-Cookie": cookie(activated.cookie) },
        );
      } catch (error) {
        if (issued) {
          await store.end(row.id_hash, row.generation);
          try {
            await backend(
              "/auth/logout",
              "POST",
              {},
              issued.tokens.accessToken,
            );
          } catch {}
        } else await store.failLogin(claimed);
        throw error;
      }
    }
    row = await access(row);
    const token = store.open(row).accessToken;
    let endpoint = "",
      fields: string[] = [],
      isProviderDelete = false,
      isPushDeviceDelete = false;
    const extraHeaders: Record<string, string> = {};
    if (path === "users/me" && ["GET", "PATCH"].includes(method)) {
      endpoint = "/users/me";
      fields = ["fullName", "phone"];
    }
    if (path === "pet-types" && method === "GET") endpoint = "/pet-types";
    if (
      (path === "pets" && ["GET", "POST"].includes(method)) ||
      (/^pets\/[1-9]\d*$/.test(path) &&
        ["GET", "PATCH", "DELETE"].includes(method))
    ) {
      endpoint = "/" + path;
      fields = [
        "petTypeId",
        "name",
        "breed",
        "birthDate",
        "weight",
        "healthNote",
      ];
    }
    if (path === "bookings" && method === "POST") {
      endpoint = "/bookings";
      fields = ["petId", "slotId", "customerNote"];
      const idempotencyKey = request.headers.get("idempotency-key");
      if (idempotencyKey !== null) {
        if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey))
          throw new ApiError("http", 400, "INVALID_IDEMPOTENCY_KEY");
        extraHeaders["Idempotency-Key"] = idempotencyKey;
      }
    }
    if (path === "bookings/mine" && method === "GET")
      endpoint = "/bookings/mine";
    const bookingDetail = /^bookings\/mine\/([1-9]\d{0,18})$/.exec(path);
    if (
      bookingDetail &&
      validBigIntId(bookingDetail[1]) &&
      method === "GET"
    )
      endpoint = "/" + path;
    const bookingCancel = /^bookings\/mine\/([1-9]\d{0,18})\/cancel$/.exec(
      path,
    );
    if (
      bookingCancel &&
      validBigIntId(bookingCancel[1]) &&
      method === "POST"
    ) {
      endpoint = "/" + path;
      fields = ["reason"];
    }
    const bookingCreateReview = /^bookings\/([1-9]\d{0,18})\/reviews$/.exec(
      path,
    );
    if (
      bookingCreateReview &&
      validBigIntId(bookingCreateReview[1]) &&
      method === "POST"
    ) {
      assertNoQueryParams(request);
      endpoint = `/bookings/${bookingCreateReview[1]}/reviews`;
      fields = ["rating", "comment"];
    }
    if (path === "reviews/mine" && method === "GET") {
      assertNoQueryParams(request);
      endpoint = "/reviews/mine";
    }
    const bookingCreateComplaint =
      /^bookings\/([1-9]\d{0,18})\/complaints$/.exec(path);
    if (
      bookingCreateComplaint &&
      validBigIntId(bookingCreateComplaint[1]) &&
      method === "POST"
    ) {
      assertNoQueryParams(request);
      endpoint = `/bookings/${bookingCreateComplaint[1]}/complaints`;
      fields = ["reason"];
    }
    if (path === "complaints/mine" && method === "GET") {
      assertNoQueryParams(request);
      endpoint = "/complaints/mine";
    }
    const myComplaintDetail = /^complaints\/mine\/([1-9]\d{0,18})$/.exec(path);
    if (
      myComplaintDetail &&
      validBigIntId(myComplaintDetail[1]) &&
      method === "GET"
    ) {
      assertNoQueryParams(request);
      endpoint = `/complaints/mine/${myComplaintDetail[1]}`;
    }
    if (path === "providers/me/reviews" && method === "GET") {
      endpoint = `/providers/me/reviews${parseProviderReviewsQuery(request)}`;
    }
    const providerReviewRespond =
      /^providers\/me\/reviews\/([1-9]\d{0,18})\/response$/.exec(path);
    if (
      providerReviewRespond &&
      validBigIntId(providerReviewRespond[1]) &&
      method === "POST"
    ) {
      assertNoQueryParams(request);
      endpoint = `/providers/me/reviews/${providerReviewRespond[1]}/response`;
      fields = ["text"];
    }
    if (path === "providers" && method === "POST") {
      assertNoQueryParams(request);
      endpoint = "/providers";
      fields = ["businessName", "address", "phone", "description"];
    }
    if (path === "providers/me" && ["GET", "PATCH"].includes(method)) {
      endpoint = "/providers/me";
      fields = ["businessName", "address", "phone", "description"];
    }
    if (path === "payments/provider" && method === "GET") {
      assertNoQueryParams(request);
      endpoint = "/payments/provider";
    }
    const providerBookingPayment = /^payments\/provider\/booking\/([1-9]\d{0,18})$/.exec(
      path,
    );
    if (providerBookingPayment && validBigIntId(providerBookingPayment[1])) {
      if (method === "GET") {
        assertNoQueryParams(request);
        endpoint = `/payments/provider/booking/${providerBookingPayment[1]}`;
      } else if (method === "PUT") {
        assertNoQueryParams(request);
        endpoint = `/payments/provider/booking/${providerBookingPayment[1]}`;
        fields = ["paymentStatus", "method"];
      }
    }
    if (path === "providers/staff") {
      if (method === "GET") {
        assertNoQueryParams(request);
        endpoint = "/providers/staff";
      } else if (method === "POST") {
        assertNoQueryParams(request);
        endpoint = "/providers/staff";
        fields = ["userId", "position"];
      }
    }
    const providerStaffDetail = /^providers\/staff\/([1-9]\d{0,18})$/.exec(path);
    if (providerStaffDetail && validBigIntId(providerStaffDetail[1])) {
      if (method === "GET") {
        assertNoQueryParams(request);
        endpoint = `/providers/staff/${providerStaffDetail[1]}`;
      } else if (method === "PATCH") {
        assertNoQueryParams(request);
        endpoint = `/providers/staff/${providerStaffDetail[1]}`;
        fields = ["position", "status"];
      } else if (method === "DELETE") {
        assertNoQueryParams(request);
        endpoint = `/providers/staff/${providerStaffDetail[1]}`;
        fields = [];
        isProviderDelete = true;
      }
    }
    if (
      path === "providers/working-hours" &&
      ["GET", "POST"].includes(method)
    ) {
      endpoint = "/providers/working-hours";
      fields = ["dayOfWeek", "startTime", "endTime", "isActive"];
    }
    const providerWorkingHour = /^providers\/working-hours\/([1-9]\d{0,18})$/.exec(
      path,
    );
    if (providerWorkingHour && validBigIntId(providerWorkingHour[1])) {
      if (method === "PATCH") {
        endpoint = `/providers/working-hours/${providerWorkingHour[1]}`;
        fields = ["dayOfWeek", "startTime", "endTime", "isActive"];
      } else if (method === "DELETE") {
        endpoint = `/providers/working-hours/${providerWorkingHour[1]}`;
        fields = [];
        isProviderDelete = true;
      }
    }
    if (path === "services" && method === "POST") {
      endpoint = "/services";
      fields = ["categoryId", "name", "price", "durationMinutes", "description"];
    }
    if (path === "services/mine" && method === "GET")
      endpoint = "/services/mine";
    const providerService = /^services\/mine\/([1-9]\d{0,18})$/.exec(path);
    if (providerService && validBigIntId(providerService[1])) {
      if (method === "GET") {
        endpoint = `/services/mine/${providerService[1]}`;
      } else if (method === "PATCH") {
        endpoint = `/services/mine/${providerService[1]}`;
        fields = [
          "categoryId",
          "name",
          "price",
          "durationMinutes",
          "description",
          "status",
        ];
      } else if (method === "DELETE") {
        endpoint = `/services/mine/${providerService[1]}`;
        fields = [];
        isProviderDelete = true;
      }
    }
    if (path === "availability" && method === "POST") {
      endpoint = "/availability";
      fields = ["serviceId", "slotDate", "startTime", "endTime", "capacity"];
    }
    if (path === "availability/mine" && method === "GET")
      endpoint = "/availability/mine";
    const providerSlot = /^availability\/mine\/([1-9]\d{0,18})$/.exec(path);
    if (providerSlot && validBigIntId(providerSlot[1])) {
      if (method === "GET") {
        endpoint = `/availability/mine/${providerSlot[1]}`;
      } else if (method === "PATCH") {
        endpoint = `/availability/mine/${providerSlot[1]}`;
        fields = [
          "serviceId",
          "slotDate",
          "startTime",
          "endTime",
          "capacity",
          "status",
        ];
      } else if (method === "DELETE") {
        endpoint = `/availability/mine/${providerSlot[1]}`;
        fields = [];
        isProviderDelete = true;
      }
    }
    if (path === "bookings/provider" && method === "GET")
      endpoint = "/bookings/provider";
    const providerBookingDetail = /^bookings\/provider\/([1-9]\d{0,18})$/.exec(
      path,
    );
    if (
      providerBookingDetail &&
      validBigIntId(providerBookingDetail[1]) &&
      method === "GET"
    )
      endpoint = `/bookings/provider/${providerBookingDetail[1]}`;
    const providerBookingAction =
      /^bookings\/provider\/([1-9]\d{0,18})\/(confirm|reject|complete|no-show)$/.exec(
        path,
      );
    if (
      providerBookingAction &&
      validBigIntId(providerBookingAction[1]) &&
      method === "POST"
    ) {
      const action = providerBookingAction[2];
      endpoint = `/bookings/provider/${providerBookingAction[1]}/${action}`;
      fields = action === "reject" || action === "no-show" ? ["reason"] : [];
    }
    if (path === "dashboard/provider" && method === "GET") {
      const { from, to } = parseDashboardRange(request);
      endpoint = `/dashboard/provider?from=${from}&to=${to}`;
    }
    let adminMasterDataValidation: {
      kind: "service-category" | "pet-type";
      mode: "create" | "update";
    } | null = null;
    if (path === "admin/statistics" && method === "GET") {
      assertNoQueryParams(request);
      endpoint = "/admin/statistics";
    }
    if (path === "admin/providers" && method === "GET") {
      endpoint = `/admin/providers${parseAdminStatusQuery(request, ADMIN_PROVIDER_STATUSES)}`;
    }
    const adminProviderDetail = /^admin\/providers\/([1-9]\d{0,18})$/.exec(
      path,
    );
    if (
      adminProviderDetail &&
      validBigIntId(adminProviderDetail[1]) &&
      method === "GET"
    ) {
      assertNoQueryParams(request);
      endpoint = `/admin/providers/${adminProviderDetail[1]}`;
    }
    const adminProviderAction =
      /^admin\/providers\/([1-9]\d{0,18})\/(approve|reject|suspend|reactivate)$/.exec(
        path,
      );
    if (
      adminProviderAction &&
      validBigIntId(adminProviderAction[1]) &&
      method === "PATCH"
    ) {
      assertNoQueryParams(request);
      endpoint = `/admin/providers/${adminProviderAction[1]}/${adminProviderAction[2]}`;
      fields = [];
    }
    if (path === "admin/users" && method === "GET") {
      endpoint = `/admin/users${parseAdminUsersQuery(request)}`;
    }
    const adminUserDetail = /^admin\/users\/([1-9]\d{0,18})$/.exec(path);
    if (
      adminUserDetail &&
      validBigIntId(adminUserDetail[1]) &&
      method === "GET"
    ) {
      assertNoQueryParams(request);
      endpoint = `/admin/users/${adminUserDetail[1]}`;
    }
    const adminUserAction =
      /^admin\/users\/([1-9]\d{0,18})\/(suspend|reactivate)$/.exec(path);
    if (
      adminUserAction &&
      validBigIntId(adminUserAction[1]) &&
      method === "PATCH"
    ) {
      assertNoQueryParams(request);
      endpoint = `/admin/users/${adminUserAction[1]}/${adminUserAction[2]}`;
      fields = [];
    }
    if (path === "admin/service-categories" && method === "GET") {
      endpoint = `/admin/service-categories${parseAdminStatusQuery(request, ADMIN_MASTER_DATA_STATUSES)}`;
    }
    if (path === "admin/service-categories" && method === "POST") {
      assertNoQueryParams(request);
      endpoint = "/admin/service-categories";
      fields = ["name", "description"];
      adminMasterDataValidation = { kind: "service-category", mode: "create" };
    }
    const adminCategoryDetail =
      /^admin\/service-categories\/([1-9]\d{0,18})$/.exec(path);
    if (adminCategoryDetail && validBigIntId(adminCategoryDetail[1])) {
      if (method === "GET") {
        assertNoQueryParams(request);
        endpoint = `/admin/service-categories/${adminCategoryDetail[1]}`;
      } else if (method === "PATCH") {
        assertNoQueryParams(request);
        endpoint = `/admin/service-categories/${adminCategoryDetail[1]}`;
        fields = ["name", "description"];
        adminMasterDataValidation = {
          kind: "service-category",
          mode: "update",
        };
      }
    }
    const adminCategoryAction =
      /^admin\/service-categories\/([1-9]\d{0,18})\/(activate|deactivate)$/.exec(
        path,
      );
    if (
      adminCategoryAction &&
      validBigIntId(adminCategoryAction[1]) &&
      method === "PATCH"
    ) {
      assertNoQueryParams(request);
      endpoint = `/admin/service-categories/${adminCategoryAction[1]}/${adminCategoryAction[2]}`;
      fields = [];
    }
    if (path === "admin/pet-types" && method === "GET") {
      endpoint = `/admin/pet-types${parseAdminStatusQuery(request, ADMIN_MASTER_DATA_STATUSES)}`;
    }
    if (path === "admin/pet-types" && method === "POST") {
      assertNoQueryParams(request);
      endpoint = "/admin/pet-types";
      fields = ["name"];
      adminMasterDataValidation = { kind: "pet-type", mode: "create" };
    }
    const adminPetTypeDetail = /^admin\/pet-types\/([1-9]\d{0,18})$/.exec(path);
    if (adminPetTypeDetail && validBigIntId(adminPetTypeDetail[1])) {
      if (method === "GET") {
        assertNoQueryParams(request);
        endpoint = `/admin/pet-types/${adminPetTypeDetail[1]}`;
      } else if (method === "PATCH") {
        assertNoQueryParams(request);
        endpoint = `/admin/pet-types/${adminPetTypeDetail[1]}`;
        fields = ["name"];
        adminMasterDataValidation = { kind: "pet-type", mode: "update" };
      }
    }
    const adminPetTypeAction =
      /^admin\/pet-types\/([1-9]\d{0,18})\/(activate|deactivate)$/.exec(path);
    if (
      adminPetTypeAction &&
      validBigIntId(adminPetTypeAction[1]) &&
      method === "PATCH"
    ) {
      assertNoQueryParams(request);
      endpoint = `/admin/pet-types/${adminPetTypeAction[1]}/${adminPetTypeAction[2]}`;
      fields = [];
    }
    if (path === "admin/activity-logs" && method === "GET") {
      endpoint = `/admin/activity-logs${parseAdminActivityLogsQuery(request)}`;
    }
    const adminActivityLogDetail =
      /^admin\/activity-logs\/([1-9]\d{0,18})$/.exec(path);
    if (
      adminActivityLogDetail &&
      validBigIntId(adminActivityLogDetail[1]) &&
      method === "GET"
    ) {
      assertNoQueryParams(request);
      endpoint = `/admin/activity-logs/${adminActivityLogDetail[1]}`;
    }
    if (path === "admin/reviews" && method === "GET") {
      assertNoQueryParams(request);
      endpoint = "/admin/reviews";
    }
    const adminReviewDetail = /^admin\/reviews\/([1-9]\d{0,18})$/.exec(path);
    if (
      adminReviewDetail &&
      validBigIntId(adminReviewDetail[1]) &&
      method === "GET"
    ) {
      assertNoQueryParams(request);
      endpoint = `/admin/reviews/${adminReviewDetail[1]}`;
    }
    const adminReviewAction =
      /^admin\/reviews\/([1-9]\d{0,18})\/(hide|restore)$/.exec(path);
    if (
      adminReviewAction &&
      validBigIntId(adminReviewAction[1]) &&
      method === "PATCH"
    ) {
      assertNoQueryParams(request);
      endpoint = `/admin/reviews/${adminReviewAction[1]}/${adminReviewAction[2]}`;
      fields = [];
    }
    if (path === "admin/complaints" && method === "GET") {
      endpoint = `/admin/complaints${parseAdminStatusQuery(request, ADMIN_COMPLAINT_STATUSES)}`;
    }
    const adminComplaintDetail = /^admin\/complaints\/([1-9]\d{0,18})$/.exec(
      path,
    );
    if (
      adminComplaintDetail &&
      validBigIntId(adminComplaintDetail[1]) &&
      method === "GET"
    ) {
      assertNoQueryParams(request);
      endpoint = `/admin/complaints/${adminComplaintDetail[1]}`;
    }
    const adminComplaintAction =
      /^admin\/complaints\/([1-9]\d{0,18})\/(review|resolve|reject)$/.exec(
        path,
      );
    if (
      adminComplaintAction &&
      validBigIntId(adminComplaintAction[1]) &&
      method === "PATCH"
    ) {
      assertNoQueryParams(request);
      endpoint = `/admin/complaints/${adminComplaintAction[1]}/${adminComplaintAction[2]}`;
      fields = ["adminNote"];
    }
    if (path === "auth/sessions" && method === "GET") endpoint = "/" + path;
    if (
      /^auth\/sessions\/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(
        path,
      ) &&
      method === "DELETE"
    )
      endpoint = "/" + path;
    if (
      [
        "auth/change-password",
        "auth/logout-all",
        "auth/verify-email/resend",
      ].includes(path) &&
      method === "POST"
    ) {
      endpoint = "/" + path;
      fields =
        path === "auth/change-password"
          ? ["currentPassword", "newPassword"]
          : [];
    }
    if (path === "notifications" && method === "GET") {
      endpoint = `/notifications${parseNotificationsListQuery(request)}`;
    }
    if (path === "notifications/unread-count" && method === "GET") {
      assertNoQueryParams(request);
      endpoint = "/notifications/unread-count";
    }
    if (path === "notifications/read-all" && method === "PATCH") {
      assertNoQueryParams(request);
      endpoint = "/notifications/read-all";
      fields = ["upToId"];
    }
    const notificationDetail = /^notifications\/([^/]+)$/.exec(path);
    if (
      notificationDetail &&
      notificationDetail[1] !== "unread-count" &&
      notificationDetail[1] !== "read-all" &&
      method === "GET"
    ) {
      if (!validBigIntId(notificationDetail[1])) {
        throw new ApiError("http", 400, "INVALID_INPUT");
      }
      assertNoQueryParams(request);
      endpoint = `/notifications/${notificationDetail[1]}`;
    }
    const notificationMarkRead = /^notifications\/([^/]+)\/read$/.exec(path);
    if (notificationMarkRead && method === "PATCH") {
      if (!validBigIntId(notificationMarkRead[1])) {
        throw new ApiError("http", 400, "INVALID_INPUT");
      }
      assertNoQueryParams(request);
      endpoint = `/notifications/${notificationMarkRead[1]}/read`;
      fields = [];
    }
    if (path === "notification-preferences") {
      if (method === "GET") {
        assertNoQueryParams(request);
        endpoint = "/notification-preferences";
      } else if (method === "PATCH") {
        assertNoQueryParams(request);
        endpoint = "/notification-preferences";
        fields = ["pushEnabled"];
      }
    }
    if (path === "push-devices") {
      if (method === "GET") {
        assertNoQueryParams(request);
        endpoint = "/push-devices";
      } else if (method === "POST") {
        assertNoQueryParams(request);
        endpoint = "/push-devices";
        fields = ["registrationKind", "registrationValue", "platform"];
      } else {
        return reply(
          {
            message: sanitizedErrorMessageForStatus(405),
            code: "METHOD_NOT_ALLOWED",
            correlationId,
          },
          405,
          { Allow: "GET, POST" },
        );
      }
    }
    const pushDeviceDetail = /^push-devices\/([^/]+)$/.exec(path);
    if (pushDeviceDetail) {
      if (method !== "DELETE") {
        return reply(
          {
            message: sanitizedErrorMessageForStatus(405),
            code: "METHOD_NOT_ALLOWED",
            correlationId,
          },
          405,
          { Allow: "DELETE" },
        );
      }
      if (!validBigIntId(pushDeviceDetail[1])) {
        throw new ApiError("http", 400, "INVALID_INPUT");
      }
      assertNoQueryParams(request);
      endpoint = `/push-devices/${pushDeviceDetail[1]}`;
      fields = [];
      isPushDeviceDelete = true;
    }
    if (!endpoint)
      return reply(
        {
          message: sanitizedErrorMessageForStatus(404),
          code: "NOT_FOUND",
          correlationId,
        },
        404,
      );
    let forwardBody: Record<string, unknown> | undefined = body;
    if (body)
      allowedFields(
        body,
        fields,
        strictInputRoute ? "INVALID_INPUT" : undefined,
      );
    if (body && path === "notifications/read-all" && method === "PATCH") {
      forwardBody = validateReadAllNotificationsBody(body);
    }
    if (body && path === "notification-preferences" && method === "PATCH") {
      forwardBody = validateNotificationPreferencesBody(body);
    }
    if (body && path === "push-devices" && method === "POST") {
      forwardBody = validateRegisterPushDeviceBody(body);
    }
    if (body && adminMasterDataValidation) {
      validateAdminMasterDataBody(
        adminMasterDataValidation.kind,
        adminMasterDataValidation.mode,
        body,
      );
    }
    if (body && bookingCreateReview && method === "POST") {
      forwardBody = validateCreateReviewBody(body);
    }
    if (body && bookingCreateComplaint && method === "POST") {
      forwardBody = validateCreateComplaintBody(body);
    }
    if (body && providerReviewRespond && method === "POST") {
      forwardBody = validateProviderReviewResponseBody(body);
    }
    if (body && adminComplaintAction && method === "PATCH") {
      forwardBody = validateAdminComplaintActionBody(body);
    }
    if (body && path === "providers" && method === "POST") {
      forwardBody = validateCreateProviderBody(body);
    }
    if (body && providerBookingPayment && method === "PUT") {
      forwardBody = validateUpsertPaymentBody(body);
    }
    if (body && path === "providers/staff" && method === "POST") {
      forwardBody = validateCreateProviderStaffBody(body);
    }
    if (body && providerStaffDetail && method === "PATCH") {
      forwardBody = validateUpdateProviderStaffBody(body);
    }
    try {
      const result = await backend(
        endpoint,
        method,
        isProviderDelete || isPushDeviceDelete || bodylessMutation
          ? undefined
          : forwardBody,
        token,
        extraHeaders,
      );
      await store.assertCurrent(row);
      if (path === "auth/change-password" || path === "auth/logout-all") {
        await store.revokeUser(row.user_id!);
        return reply(null, 204, { "Set-Cookie": cookie("", true) });
      }
      if (method === "DELETE" && path.startsWith("auth/sessions/")) {
        const id = path.split("/")[2];
        await store.revokeBackend(id, row.user_id!);
        return reply(
          null,
          204,
          id === row.backend_session_id
            ? { "Set-Cookie": cookie("", true) }
            : {},
        );
      }
      if (isProviderDelete || isPushDeviceDelete) {
        if (result.status !== 204 || result.body !== null)
          throw new ApiError("invalid-response");
        return reply(null, 204);
      }
      if (path === "push-devices" && method === "POST" && result.status !== 200) {
        throw new ApiError("invalid-response");
      }
      // Only endpoints with known, non-secret response shapes reach this branch.
      const projected = publicResponse(path, result.body, method);
      if (path === "bookings" && method === "POST") {
        const rawReplayed =
          result.headers.get("Idempotent-Replayed")?.trim() ?? null;
        if (rawReplayed !== null) {
          if (rawReplayed !== "true" && rawReplayed !== "false")
            throw new ApiError("invalid-response");
          return reply(
            {
              ...(projected as Record<string, unknown>),
              idempotentReplayed: rawReplayed === "true",
            },
            result.status,
            { "Idempotent-Replayed": rawReplayed },
          );
        }
      }
      return reply(projected, result.status);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401)
        await store.revoke(row.id_hash, row.generation);
      throw error;
    }
  } catch (error) {
    return errorResponse(error, path, correlationId);
  }
}
