import {
  type ApiResponse,
  type RequestOptions,
} from "../../lib/api/transport";
import {
  ApiError,
  isRequestCancelled,
  throwIfCancelled,
} from "../../lib/api/errors";
import {
  QueryCache,
  type QueryKey,
  queryFreshness,
  queryKeys,
} from "../../lib/api/queryCache";
import { formatMessage, vi } from "../../lib/locale";
import { bffRequest, privateCache } from "../session/client";
import { validId } from "../public-catalog/query";

export const ADMIN_PROVIDER_APPROVAL_STATUSES = [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "SUSPENDED",
] as const;
export type AdminProviderApprovalStatus =
  (typeof ADMIN_PROVIDER_APPROVAL_STATUSES)[number];

export const ADMIN_USER_ROLES = [
  "CUSTOMER",
  "PROVIDER_OWNER",
  "PROVIDER_STAFF",
  "ADMIN",
] as const;
export type AdminUserRole = (typeof ADMIN_USER_ROLES)[number];

export const ADMIN_USER_STATUSES = ["ACTIVE", "INACTIVE", "SUSPENDED"] as const;
export type AdminUserStatus = (typeof ADMIN_USER_STATUSES)[number];

export const ADMIN_MASTER_DATA_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export type AdminMasterDataStatus =
  (typeof ADMIN_MASTER_DATA_STATUSES)[number];

export const ADMIN_COMPLAINT_STATUSES = [
  "OPEN",
  "IN_REVIEW",
  "RESOLVED",
  "REJECTED",
] as const;
export type AdminComplaintStatus = (typeof ADMIN_COMPLAINT_STATUSES)[number];

export const ADMIN_BOOKING_STATUSES = [
  "PENDING_CONFIRMATION",
  "CONFIRMED",
  "REJECTED",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
] as const;
export type AdminBookingStatus = (typeof ADMIN_BOOKING_STATUSES)[number];

export const ADMIN_ACTIVITY_ACTIONS = [
  "PROVIDER_APPROVED",
  "PROVIDER_REJECTED",
  "PROVIDER_SUSPENDED",
  "PROVIDER_REACTIVATED",
  "REVIEW_HIDDEN",
  "REVIEW_RESTORED",
  "COMPLAINT_MARKED_IN_REVIEW",
  "COMPLAINT_RESOLVED",
  "COMPLAINT_REJECTED",
  "SERVICE_CATEGORY_CREATED",
  "SERVICE_CATEGORY_UPDATED",
  "SERVICE_CATEGORY_ACTIVATED",
  "SERVICE_CATEGORY_DEACTIVATED",
  "PET_TYPE_CREATED",
  "PET_TYPE_UPDATED",
  "PET_TYPE_ACTIVATED",
  "PET_TYPE_DEACTIVATED",
  "USER_SUSPENDED",
  "USER_REACTIVATED",
] as const;
export type AdminActivityAction = (typeof ADMIN_ACTIVITY_ACTIONS)[number];

export const ADMIN_ACTIVITY_TARGET_TYPES = [
  "PROVIDER",
  "REVIEW",
  "COMPLAINT",
  "SERVICE_CATEGORY",
  "PET_TYPE",
  "USER",
] as const;
export type AdminActivityTargetType =
  (typeof ADMIN_ACTIVITY_TARGET_TYPES)[number];

export const ADMIN_SERVICE_CATEGORY_MAX_NAME = 150;
export const ADMIN_PET_TYPE_MAX_NAME = 100;
export const ADMIN_ACTIVITY_LOG_MAX_LIMIT = 100;

export type AdminStatistics = Readonly<{
  providers: Readonly<{ total: number }>;
  customers: Readonly<{ total: number }>;
  bookings: Readonly<{ total: number }>;
  services: Readonly<{ total: number }>;
  ratings: Readonly<{ total: number }>;
}>;

export type AdminProviderOwner = Readonly<{
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  role: AdminUserRole;
  status: AdminUserStatus;
}>;

export type AdminProvider = Readonly<{
  id: string;
  businessName: string;
  address: string;
  phone: string | null;
  description: string | null;
  approvalStatus: AdminProviderApprovalStatus;
  ratingAvg: string;
  ratingCount: number;
  createdAt: string;
  updatedAt: string;
  owner: AdminProviderOwner;
}>;

export type AdminUser = Readonly<{
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  role: AdminUserRole;
  status: AdminUserStatus;
  createdAt: string;
  updatedAt: string;
}>;

export type AdminServiceCategory = Readonly<{
  id: string;
  name: string;
  description: string | null;
  status: AdminMasterDataStatus;
  createdAt: string;
  updatedAt: string;
}>;

export type AdminPetType = Readonly<{
  id: string;
  name: string;
  status: AdminMasterDataStatus;
  createdAt: string;
  updatedAt: string;
}>;

export type AdminActivityLogMetadata = Readonly<{
  fromStatus?: string;
  toStatus?: string;
  targetRole?: string;
  initialStatus?: string;
  changedFields?: readonly string[];
  fromVisible?: boolean;
  toVisible?: boolean;
  ratingCount?: number;
  ratingAvg?: string | null;
  adminNoteChanged?: boolean;
  requestId?: string;
}>;

export type AdminActivityLog = Readonly<{
  id: string;
  adminUserId: string;
  action: AdminActivityAction;
  targetType: AdminActivityTargetType;
  targetId: string;
  metadata: AdminActivityLogMetadata | null;
  createdAt: string;
}>;

export type AdminActivityLogPagination = Readonly<{
  limit: number;
  offset: number;
  total: number;
}>;

export type AdminActivityLogList = Readonly<{
  items: readonly AdminActivityLog[];
  pagination: AdminActivityLogPagination;
}>;

export type AdminReviewResponder = Readonly<{
  id: string;
  fullName: string;
}>;

export type AdminReviewBookingRef = Readonly<{
  id: string;
  customerId: string;
  providerId: string;
  serviceId: string;
  status: AdminBookingStatus;
}>;

export type AdminReview = Readonly<{
  id: string;
  bookingId: string;
  rating: number;
  comment: string | null;
  providerResponse: string | null;
  respondedBy: AdminReviewResponder | null;
  respondedAt: string | null;
  isVisible: boolean;
  createdAt: string;
  updatedAt: string;
  booking: AdminReviewBookingRef;
}>;

export type AdminComplaint = Readonly<{
  id: string;
  bookingId: string;
  createdBy: string;
  reason: string;
  status: AdminComplaintStatus;
  adminNote: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}>;

export type AdminComplaintQuery = Readonly<{
  status?: AdminComplaintStatus;
}>;

export type AdminComplaintActionInput = Readonly<{
  adminNote?: string | null;
}>;

export type AdminProviderQuery = Readonly<{
  status?: AdminProviderApprovalStatus;
}>;

export type AdminUserQuery = Readonly<{
  role?: AdminUserRole;
  status?: AdminUserStatus;
}>;

export type AdminMasterDataQuery = Readonly<{
  status?: AdminMasterDataStatus;
}>;

export type AdminActivityLogQuery = Readonly<{
  action?: AdminActivityAction;
  targetType?: AdminActivityTargetType;
  targetId?: string;
  adminUserId?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}>;

export type CreateAdminServiceCategoryInput = Readonly<{
  name: string;
  description?: string | null;
}>;

export type UpdateAdminServiceCategoryInput = Readonly<{
  name?: string;
  description?: string | null;
}>;

export type CreateAdminPetTypeInput = Readonly<{
  name: string;
}>;

export type UpdateAdminPetTypeInput = Readonly<{
  name?: string;
}>;

export type AdminWorkspaceOperation =
  | "get-statistics"
  | "list-providers"
  | "get-provider"
  | "approve-provider"
  | "reject-provider"
  | "suspend-provider"
  | "reactivate-provider"
  | "list-users"
  | "get-user"
  | "suspend-user"
  | "reactivate-user"
  | "list-service-categories"
  | "get-service-category"
  | "create-service-category"
  | "update-service-category"
  | "activate-service-category"
  | "deactivate-service-category"
  | "list-pet-types"
  | "get-pet-type"
  | "create-pet-type"
  | "update-pet-type"
  | "activate-pet-type"
  | "deactivate-pet-type"
  | "list-activity-logs"
  | "get-activity-log"
  | "list-reviews"
  | "get-review"
  | "hide-review"
  | "restore-review"
  | "list-complaints"
  | "get-complaint"
  | "review-complaint"
  | "resolve-complaint"
  | "reject-complaint";

export type AdminApiOutcome =
  | "definite-failure"
  | "unknown"
  | "session-busy"
  | "rate-limited"
  | "session-ended";

export type AdminApiErrorCategory =
  | "auth"
  | "permission"
  | "validation"
  | "conflict"
  | "not-found"
  | "rate-limit"
  | "uncertain"
  | "transient"
  | "config";

export const ADMIN_API_ERROR_CODES = [
  "INVALID_INPUT",
  "INVALID_REQUEST",
  "INVALID_QUERY",
  "INVALID_DATE_RANGE",
  "SESSION_ENDED",
  "SESSION_BUSY",
  "CSRF_REJECTED",
  "FORBIDDEN_ROLE",
  "PROVIDER_NOT_FOUND",
  "PROVIDER_NOT_PENDING",
  "PROVIDER_NOT_APPROVED",
  "PROVIDER_NOT_SUSPENDED",
  "USER_NOT_FOUND",
  "ADMIN_SELF_SUSPEND_FORBIDDEN",
  "ADMIN_TARGET_SUSPEND_FORBIDDEN",
  "USER_NOT_ACTIVE",
  "USER_NOT_SUSPENDED",
  "SERVICE_CATEGORY_NOT_FOUND",
  "SERVICE_CATEGORY_NAME_DUPLICATE",
  "SERVICE_CATEGORY_NOT_INACTIVE",
  "SERVICE_CATEGORY_NOT_ACTIVE",
  "PET_TYPE_NOT_FOUND",
  "PET_TYPE_NAME_DUPLICATE",
  "PET_TYPE_NOT_INACTIVE",
  "PET_TYPE_NOT_ACTIVE",
  "ACTIVITY_LOG_NOT_FOUND",
  "REVIEW_NOT_FOUND",
  "REVIEW_ALREADY_HIDDEN",
  "REVIEW_ALREADY_VISIBLE",
  "BOOKING_NOT_FOUND",
  "COMPLAINT_NOT_FOUND",
  "COMPLAINT_NOT_OPEN",
  "COMPLAINT_NOT_IN_REVIEW",
  "RESOURCE_NOT_FOUND",
  "CONFLICT",
  "RATE_LIMITED",
  "RATE_LIMIT_UNAVAILABLE",
  "NETWORK_ERROR",
  "SERVER_ERROR",
  "INVALID_RESPONSE",
  "CONFIG_ERROR",
  "UNKNOWN_ERROR",
] as const;

// QUERY_SUPERSEDED is local to Admin GETs, never a Backend error code.
export type AdminApiErrorCode =
  | (typeof ADMIN_API_ERROR_CODES)[number]
  | "QUERY_SUPERSEDED";

export type AdminApiErrorInfo = Readonly<{
  code: AdminApiErrorCode;
  category: AdminApiErrorCategory;
  outcome: AdminApiOutcome;
  status: number | null;
  retryAfterSeconds: number | null;
  /** Caller should reload authoritative server state via GET rather than auto-retrying mutations. */
  shouldReconcile: boolean;
  correlationId?: string | null;
}>;

export class AdminWorkspaceApiError extends Error {
  readonly code: AdminApiErrorCode;
  readonly category: AdminApiErrorCategory;
  readonly outcome: AdminApiOutcome;
  readonly status: number | null;
  readonly retryAfterSeconds: number | null;
  readonly shouldReconcile: boolean;
  readonly correlationId: string | null;
  readonly causeError: unknown;

  constructor(info: AdminApiErrorInfo, causeError?: unknown) {
    super(info.code);
    this.name = "AdminWorkspaceApiError";
    this.code = info.code;
    this.category = info.category;
    this.outcome = info.outcome;
    this.status = info.status;
    this.retryAfterSeconds = info.retryAfterSeconds;
    this.shouldReconcile = info.shouldReconcile;
    this.correlationId =
      info.correlationId ??
      (causeError instanceof ApiError ? causeError.correlationId : null);
    this.causeError = causeError;
  }
}

export type AdminBffRequester = (
  path: string,
  options?: RequestOptions,
  decode?: (body: unknown) => unknown,
) => Promise<ApiResponse<unknown>>;

export type AdminWorkspaceApiConfig = Readonly<{
  bffRequestImpl?: AdminBffRequester;
  cache?: QueryCache | null;
  /** Optional shared public catalog cache on the same tab to invalidate after master-data/provider mutations. */
  publicCache?: QueryCache | null;
}>;

const PROVIDER_APPROVAL_SET = new Set<string>(ADMIN_PROVIDER_APPROVAL_STATUSES);
const USER_ROLE_SET = new Set<string>(ADMIN_USER_ROLES);
const USER_STATUS_SET = new Set<string>(ADMIN_USER_STATUSES);
const MASTER_DATA_STATUS_SET = new Set<string>(ADMIN_MASTER_DATA_STATUSES);
const COMPLAINT_STATUS_SET = new Set<string>(ADMIN_COMPLAINT_STATUSES);
const BOOKING_STATUS_SET = new Set<string>(ADMIN_BOOKING_STATUSES);
const ACTIVITY_ACTION_SET = new Set<string>(ADMIN_ACTIVITY_ACTIONS);
const ACTIVITY_TARGET_TYPE_SET = new Set<string>(ADMIN_ACTIVITY_TARGET_TYPES);
const KNOWN_ERROR_CODES = new Set<string>(ADMIN_API_ERROR_CODES);

const MUTATION_OPERATIONS = new Set<AdminWorkspaceOperation>([
  "approve-provider",
  "reject-provider",
  "suspend-provider",
  "reactivate-provider",
  "suspend-user",
  "reactivate-user",
  "create-service-category",
  "update-service-category",
  "activate-service-category",
  "deactivate-service-category",
  "create-pet-type",
  "update-pet-type",
  "activate-pet-type",
  "deactivate-pet-type",
  "hide-review",
  "restore-review",
  "review-complaint",
  "resolve-complaint",
  "reject-complaint",
]);

const ACTIVITY_METADATA_KEYS: Readonly<
  Record<AdminActivityAction, readonly string[]>
> = {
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

const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CALENDAR_DATE_TIME_PATTERN =
  /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|([+-])(\d{2}):(\d{2}))?)?$/;
const MAX_UTC_OFFSET_MINUTES = 14 * 60;
const NUMERIC_RATING_PATTERN = /^[0-5](?:\.\d{1,2})?$/;

const PUBLIC_CATEGORY_CACHE_PREFIXES: readonly QueryKey[] = [
  ["v1", "public-catalog", "live", "categories"],
  ["v1", "public-catalog", "live", "services"],
  ["v1", "public-catalog", "live", "providers"],
  ["v1", "search"],
];
const PUBLIC_PET_TYPE_CACHE_PREFIXES: readonly QueryKey[] = [
  ["v1", "public-catalog", "live", "pet-types"],
];
const PUBLIC_PROVIDER_CACHE_PREFIXES: readonly QueryKey[] = [
  ["v1", "public-catalog", "live", "providers"],
  ["v1", "public-catalog", "live", "provider"],
  ["v1", "public-catalog", "live", "services"],
  ["v1", "search"],
];
export const PUBLIC_REVIEW_CACHE_PREFIXES: readonly QueryKey[] = [
  ["v1", "public-catalog", "live", "provider-reviews"],
  ["v1", "public-catalog", "live", "provider"],
  ["v1", "public-catalog", "live", "providers"],
  ["v1", "public-catalog", "live", "services"],
  ["v1", "search"],
];

function invalidResponse(status: number | null = null): ApiError {
  return new ApiError("invalid-response", status);
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalidResponse();
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown): string {
  if (typeof value !== "string") throw invalidResponse();
  return value;
}

function asNullableString(value: unknown): string | null {
  return value === null ? null : asString(value);
}

function asId(value: unknown): string {
  if (!validId(value)) throw invalidResponse();
  return value;
}

function asNonNegativeInt(
  value: unknown,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw invalidResponse();
  }
  return value;
}

function asIsoTimestamp(value: unknown): string {
  const s = asString(value);
  if (!ISO_TIMESTAMP_PATTERN.test(s) || !Number.isFinite(Date.parse(s))) {
    throw invalidResponse();
  }
  return s;
}

function asRatingAvg(value: unknown): string {
  const s = asString(value);
  if (!NUMERIC_RATING_PATTERN.test(s) || Number(s) > 5) {
    throw invalidResponse();
  }
  return s;
}

/**
 * Resilient decoder for JSONB metadata.ratingAvg in REVIEW_HIDDEN / REVIEW_RESTORED:
 * accepts string, finite number (0..5), or null so historical/numeric JSONB rows
 * never trigger false INVALID_RESPONSE failures.
 */
function asResilientMetadataRatingAvg(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0 || value > 5) {
      throw invalidResponse();
    }
    return value.toFixed(2);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!NUMERIC_RATING_PATTERN.test(trimmed) || Number(trimmed) > 5) {
      throw invalidResponse();
    }
    return trimmed;
  }
  throw invalidResponse();
}

function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = CALENDAR_DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDay =
    month === 2
      ? isLeap
        ? 29
        : 28
      : month === 4 || month === 6 || month === 9 || month === 11
        ? 30
        : 31;
  return day <= maxDay;
}

/**
 * Exact mirror of PawFlow-API/src/common/utils/calendar-date.util.ts
 * (`isCalendarDateTimeString`) + `AdminActivityLogService.getActivityLogs`
 * (`new Date(query.from) > new Date(query.to)`).
 * - `YYYY-MM-DD` resolves to UTC midnight (`00:00:00Z`).
 * - `YYYY-MM-DDTHH:mm[:ss[.fraction]]` with `Z` / `±HH:MM` resolves to exact UTC ms.
 * - Without offset, resolves in local time just like `new Date(value)`.
 */
export function parseAdminActivityDateTimeMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = CALENDAR_DATE_TIME_PATTERN.exec(value);
  if (!match || !isValidCalendarDate(match[1])) return null;
  const [, , hour, minute, second, zone, , offsetHour, offsetMinute] = match;
  if (hour !== undefined) {
    if (Number(hour) > 23 || Number(minute) > 59) return null;
    if (second !== undefined && Number(second) > 59) return null;
  }
  if (zone !== undefined && zone !== "Z") {
    const offsetMinutes = Number(offsetHour) * 60 + Number(offsetMinute);
    if (Number(offsetMinute) > 59 || offsetMinutes > MAX_UTC_OFFSET_MINUTES) {
      return null;
    }
  }
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function isValidAdminActivityDateTime(value: unknown): value is string {
  return parseAdminActivityDateTimeMs(value) !== null;
}

export function normalizeAdminMasterDataName(value: string): string {
  return value.trim();
}

export function countAdminMasterDataNameChars(value: string): number {
  return Array.from(value).length;
}

export function normalizeAdminOptionalText(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export type MasterDataValidationResult =
  | Readonly<{ ok: true; payload: Record<string, unknown> }>
  | Readonly<{ ok: false; code: "INVALID_INPUT" }>;

/**
 * Validates service-category input for FE/BFF:
 * - Trim only (no NFC/NFD, diacritic/case folding, variation-selector stripping, or slicing).
 * - Counts Unicode code points via Array.from(trimmed).length (1..150); intentionally stricter
 *   than class-validator @MaxLength on variation selectors.
 * - create: name required; description optional string|null (whitespace -> null).
 * - update: empty {} accepted; name optional (explicit null / non-string / blank / >150 rejected);
 *   description optional string|null (whitespace -> null).
 */
export function validateServiceCategoryInput(
  input: Readonly<{ name?: unknown; description?: unknown }>,
  mode: "create" | "update",
): MasterDataValidationResult {
  const payload: Record<string, unknown> = {};
  const hasName = Object.hasOwn(input, "name") && input.name !== undefined;

  if (mode === "create" && !hasName) {
    return { ok: false, code: "INVALID_INPUT" };
  }
  if (hasName) {
    if (typeof input.name !== "string") {
      return { ok: false, code: "INVALID_INPUT" };
    }
    const trimmed = normalizeAdminMasterDataName(input.name);
    const length = countAdminMasterDataNameChars(trimmed);
    if (length < 1 || length > ADMIN_SERVICE_CATEGORY_MAX_NAME) {
      return { ok: false, code: "INVALID_INPUT" };
    }
    payload.name = trimmed;
  }
  if (Object.hasOwn(input, "description") && input.description !== undefined) {
    if (input.description !== null && typeof input.description !== "string") {
      return { ok: false, code: "INVALID_INPUT" };
    }
    payload.description = normalizeAdminOptionalText(input.description);
  }
  return { ok: true, payload };
}

/**
 * Validates pet-type input for FE/BFF:
 * - Trim only (no NFC/NFD, diacritic/case folding, variation-selector stripping, or slicing).
 * - Counts Unicode code points via Array.from(trimmed).length (1..100); intentionally stricter
 *   than class-validator @MaxLength on variation selectors.
 * - create: name required; update: empty {} accepted, explicit null / non-string / blank / >100 rejected.
 */
export function validatePetTypeInput(
  input: Readonly<{ name?: unknown }>,
  mode: "create" | "update",
): MasterDataValidationResult {
  const payload: Record<string, unknown> = {};
  const hasName = Object.hasOwn(input, "name") && input.name !== undefined;

  if (mode === "create" && !hasName) {
    return { ok: false, code: "INVALID_INPUT" };
  }
  if (hasName) {
    if (typeof input.name !== "string") {
      return { ok: false, code: "INVALID_INPUT" };
    }
    const trimmed = normalizeAdminMasterDataName(input.name);
    const length = countAdminMasterDataNameChars(trimmed);
    if (length < 1 || length > ADMIN_PET_TYPE_MAX_NAME) {
      return { ok: false, code: "INVALID_INPUT" };
    }
    payload.name = trimmed;
  }
  return { ok: true, payload };
}

export function buildAdminActivityLogsQueryString(
  query: AdminActivityLogQuery = {},
):
  | Readonly<{ ok: true; wire: string }>
  | Readonly<{ ok: false; code: "INVALID_QUERY" | "INVALID_DATE_RANGE" }> {
  const params = new URLSearchParams();

  if (query.action !== undefined) {
    if (!ACTIVITY_ACTION_SET.has(query.action)) {
      return { ok: false, code: "INVALID_QUERY" };
    }
    params.set("action", query.action);
  }

  if (query.targetType !== undefined) {
    if (!ACTIVITY_TARGET_TYPE_SET.has(query.targetType)) {
      return { ok: false, code: "INVALID_QUERY" };
    }
    params.set("targetType", query.targetType);
  }

  if (query.targetId !== undefined) {
    if (!validId(query.targetId)) {
      return { ok: false, code: "INVALID_QUERY" };
    }
    params.set("targetId", query.targetId);
  }

  if (query.adminUserId !== undefined) {
    if (!validId(query.adminUserId)) {
      return { ok: false, code: "INVALID_QUERY" };
    }
    params.set("adminUserId", query.adminUserId);
  }

  let fromMs: number | null = null;
  if (query.from !== undefined) {
    fromMs = parseAdminActivityDateTimeMs(query.from);
    if (fromMs === null) {
      return { ok: false, code: "INVALID_QUERY" };
    }
    params.set("from", query.from);
  }

  let toMs: number | null = null;
  if (query.to !== undefined) {
    toMs = parseAdminActivityDateTimeMs(query.to);
    if (toMs === null) {
      return { ok: false, code: "INVALID_QUERY" };
    }
    params.set("to", query.to);
  }

  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    return { ok: false, code: "INVALID_DATE_RANGE" };
  }

  if (query.limit !== undefined) {
    if (
      typeof query.limit !== "number" ||
      !Number.isSafeInteger(query.limit) ||
      query.limit < 1 ||
      query.limit > ADMIN_ACTIVITY_LOG_MAX_LIMIT
    ) {
      return { ok: false, code: "INVALID_QUERY" };
    }
    params.set("limit", String(query.limit));
  }

  if (query.offset !== undefined) {
    if (
      typeof query.offset !== "number" ||
      !Number.isSafeInteger(query.offset) ||
      query.offset < 0
    ) {
      return { ok: false, code: "INVALID_QUERY" };
    }
    params.set("offset", String(query.offset));
  }

  return { ok: true, wire: params.toString() };
}

export function decodeAdminStatistics(value: unknown): AdminStatistics {
  const o = asObject(value);
  const providers = asObject(o.providers);
  const customers = asObject(o.customers);
  const bookings = asObject(o.bookings);
  const services = asObject(o.services);
  const ratings = asObject(o.ratings);
  return {
    providers: { total: asNonNegativeInt(providers.total) },
    customers: { total: asNonNegativeInt(customers.total) },
    bookings: { total: asNonNegativeInt(bookings.total) },
    services: { total: asNonNegativeInt(services.total) },
    ratings: { total: asNonNegativeInt(ratings.total) },
  };
}

function asProviderApprovalStatus(value: unknown): AdminProviderApprovalStatus {
  const s = asString(value);
  if (!PROVIDER_APPROVAL_SET.has(s)) throw invalidResponse();
  return s as AdminProviderApprovalStatus;
}

function asUserRole(value: unknown): AdminUserRole {
  const s = asString(value);
  if (!USER_ROLE_SET.has(s)) throw invalidResponse();
  return s as AdminUserRole;
}

function asUserStatus(value: unknown): AdminUserStatus {
  const s = asString(value);
  if (!USER_STATUS_SET.has(s)) throw invalidResponse();
  return s as AdminUserStatus;
}

function asMasterDataStatus(value: unknown): AdminMasterDataStatus {
  const s = asString(value);
  if (!MASTER_DATA_STATUS_SET.has(s)) throw invalidResponse();
  return s as AdminMasterDataStatus;
}

function asActivityAction(value: unknown): AdminActivityAction {
  const s = asString(value);
  if (!ACTIVITY_ACTION_SET.has(s)) throw invalidResponse();
  return s as AdminActivityAction;
}

function asActivityTargetType(value: unknown): AdminActivityTargetType {
  const s = asString(value);
  if (!ACTIVITY_TARGET_TYPE_SET.has(s)) throw invalidResponse();
  return s as AdminActivityTargetType;
}

export function decodeAdminProvider(
  value: unknown,
  expectedId?: string,
): AdminProvider {
  const o = asObject(value);
  const id = asId(o.id);
  if (expectedId !== undefined && id !== expectedId) throw invalidResponse();
  const owner = asObject(o.owner);
  return {
    id,
    businessName: asString(o.businessName),
    address: asString(o.address),
    phone: asNullableString(o.phone),
    description: asNullableString(o.description),
    approvalStatus: asProviderApprovalStatus(o.approvalStatus),
    ratingAvg: asRatingAvg(o.ratingAvg),
    ratingCount: asNonNegativeInt(o.ratingCount),
    createdAt: asIsoTimestamp(o.createdAt),
    updatedAt: asIsoTimestamp(o.updatedAt),
    owner: {
      id: asId(owner.id),
      fullName: asString(owner.fullName),
      email: asString(owner.email),
      phone: asNullableString(owner.phone),
      role: asUserRole(owner.role),
      status: asUserStatus(owner.status),
    },
  };
}

export function decodeAdminProviders(value: unknown): AdminProvider[] {
  if (!Array.isArray(value)) throw invalidResponse();
  const items = value.map((item) => decodeAdminProvider(item));
  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw invalidResponse();
  }
  return items;
}

export function decodeAdminUser(
  value: unknown,
  expectedId?: string,
): AdminUser {
  const o = asObject(value);
  const id = asId(o.id);
  if (expectedId !== undefined && id !== expectedId) throw invalidResponse();
  return {
    id,
    fullName: asString(o.fullName),
    email: asString(o.email),
    phone: asNullableString(o.phone),
    role: asUserRole(o.role),
    status: asUserStatus(o.status),
    createdAt: asIsoTimestamp(o.createdAt),
    updatedAt: asIsoTimestamp(o.updatedAt),
  };
}

export function decodeAdminUsers(value: unknown): AdminUser[] {
  if (!Array.isArray(value)) throw invalidResponse();
  const items = value.map((item) => decodeAdminUser(item));
  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw invalidResponse();
  }
  return items;
}

export function decodeAdminServiceCategory(
  value: unknown,
  expectedId?: string,
): AdminServiceCategory {
  const o = asObject(value);
  const id = asId(o.id);
  if (expectedId !== undefined && id !== expectedId) throw invalidResponse();
  return {
    id,
    name: asString(o.name),
    description: asNullableString(o.description),
    status: asMasterDataStatus(o.status),
    createdAt: asIsoTimestamp(o.createdAt),
    updatedAt: asIsoTimestamp(o.updatedAt),
  };
}

export function decodeAdminServiceCategories(
  value: unknown,
): AdminServiceCategory[] {
  if (!Array.isArray(value)) throw invalidResponse();
  const items = value.map((item) => decodeAdminServiceCategory(item));
  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw invalidResponse();
  }
  return items;
}

export function decodeAdminPetType(
  value: unknown,
  expectedId?: string,
): AdminPetType {
  const o = asObject(value);
  const id = asId(o.id);
  if (expectedId !== undefined && id !== expectedId) throw invalidResponse();
  return {
    id,
    name: asString(o.name),
    status: asMasterDataStatus(o.status),
    createdAt: asIsoTimestamp(o.createdAt),
    updatedAt: asIsoTimestamp(o.updatedAt),
  };
}

export function decodeAdminPetTypes(value: unknown): AdminPetType[] {
  if (!Array.isArray(value)) throw invalidResponse();
  const items = value.map((item) => decodeAdminPetType(item));
  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw invalidResponse();
  }
  return items;
}

function decodeAdminActivityLogMetadata(
  action: AdminActivityAction,
  raw: unknown,
): AdminActivityLogMetadata | null {
  if (raw === null || raw === undefined) return null;
  const obj = asObject(raw);
  const allowed = ACTIVITY_METADATA_KEYS[action];
  const decoded: {
    fromStatus?: string;
    toStatus?: string;
    targetRole?: string;
    initialStatus?: string;
    changedFields?: readonly string[];
    fromVisible?: boolean;
    toVisible?: boolean;
    ratingCount?: number;
    ratingAvg?: string | null;
    adminNoteChanged?: boolean;
    requestId?: string;
  } = {};

  for (const key of allowed) {
    if (!Object.hasOwn(obj, key) || obj[key] === undefined) continue;
    const fieldValue = obj[key];
    switch (key) {
      case "fromStatus":
        decoded.fromStatus = asString(fieldValue);
        break;
      case "toStatus":
        decoded.toStatus = asString(fieldValue);
        break;
      case "targetRole":
        decoded.targetRole = asString(fieldValue);
        break;
      case "initialStatus":
        decoded.initialStatus = asString(fieldValue);
        break;
      case "requestId":
        decoded.requestId = asString(fieldValue);
        break;
      case "changedFields":
        if (
          !Array.isArray(fieldValue) ||
          fieldValue.some((entry) => typeof entry !== "string")
        ) {
          throw invalidResponse();
        }
        decoded.changedFields = [...fieldValue];
        break;
      case "fromVisible":
        if (typeof fieldValue !== "boolean") throw invalidResponse();
        decoded.fromVisible = fieldValue;
        break;
      case "toVisible":
        if (typeof fieldValue !== "boolean") throw invalidResponse();
        decoded.toVisible = fieldValue;
        break;
      case "adminNoteChanged":
        if (typeof fieldValue !== "boolean") throw invalidResponse();
        decoded.adminNoteChanged = fieldValue;
        break;
      case "ratingCount":
        decoded.ratingCount = asNonNegativeInt(fieldValue);
        break;
      case "ratingAvg":
        decoded.ratingAvg = asResilientMetadataRatingAvg(fieldValue);
        break;
    }
  }

  return decoded;
}

export function decodeAdminActivityLog(
  value: unknown,
  expectedId?: string,
): AdminActivityLog {
  const o = asObject(value);
  const id = asId(o.id);
  if (expectedId !== undefined && id !== expectedId) throw invalidResponse();
  const action = asActivityAction(o.action);
  return {
    id,
    adminUserId: asId(o.adminUserId),
    action,
    targetType: asActivityTargetType(o.targetType),
    targetId: asId(o.targetId),
    metadata: decodeAdminActivityLogMetadata(action, o.metadata),
    createdAt: asIsoTimestamp(o.createdAt),
  };
}

export function decodeAdminActivityLogList(
  value: unknown,
): AdminActivityLogList {
  const o = asObject(value);
  if (!Array.isArray(o.items)) throw invalidResponse();
  const items = o.items.map((item) => decodeAdminActivityLog(item));
  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw invalidResponse();
  }
  const paginationObj = asObject(o.pagination);
  const limit = asNonNegativeInt(
    paginationObj.limit,
    1,
    ADMIN_ACTIVITY_LOG_MAX_LIMIT,
  );
  const offset = asNonNegativeInt(paginationObj.offset, 0);
  const total = asNonNegativeInt(paginationObj.total, 0);
  if (items.length > limit) throw invalidResponse();
  return {
    items,
    pagination: { limit, offset, total },
  };
}

export function decodeAdminReview(
  value: unknown,
  expectedId?: string,
): AdminReview {
  const o = asObject(value);
  const id = asId(o.id);
  if (expectedId !== undefined && id !== expectedId) throw invalidResponse();
  if (typeof o.isVisible !== "boolean") throw invalidResponse();
  const providerResponse = asNullableString(o.providerResponse);
  const respondedAt =
    o.respondedAt === null ? null : asIsoTimestamp(o.respondedAt);
  if ((providerResponse === null) !== (respondedAt === null)) {
    throw invalidResponse();
  }
  let respondedBy: AdminReviewResponder | null = null;
  if (o.respondedBy !== null) {
    if (providerResponse === null) throw invalidResponse();
    const rb = asObject(o.respondedBy);
    respondedBy = {
      id: asId(rb.id),
      fullName: asString(rb.fullName),
    };
  }
  const booking = asObject(o.booking);
  const bookingStatusStr = asString(booking.status);
  if (!BOOKING_STATUS_SET.has(bookingStatusStr)) throw invalidResponse();
  return {
    id,
    bookingId: asId(o.bookingId),
    rating: asNonNegativeInt(o.rating, 1, 5),
    comment: asNullableString(o.comment),
    providerResponse,
    respondedBy,
    respondedAt,
    isVisible: o.isVisible,
    createdAt: asIsoTimestamp(o.createdAt),
    updatedAt: asIsoTimestamp(o.updatedAt),
    booking: {
      id: asId(booking.id),
      customerId: asId(booking.customerId),
      providerId: asId(booking.providerId),
      serviceId: asId(booking.serviceId),
      status: bookingStatusStr as AdminBookingStatus,
    },
  };
}

export function decodeAdminReviews(value: unknown): AdminReview[] {
  if (!Array.isArray(value)) throw invalidResponse();
  const items = value.map((item) => decodeAdminReview(item));
  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw invalidResponse();
  }
  return items;
}

export function decodeAdminComplaint(
  value: unknown,
  expectedId?: string,
): AdminComplaint {
  const o = asObject(value);
  const id = asId(o.id);
  if (expectedId !== undefined && id !== expectedId) throw invalidResponse();
  const statusStr = asString(o.status);
  if (!COMPLAINT_STATUS_SET.has(statusStr)) throw invalidResponse();
  return {
    id,
    bookingId: asId(o.bookingId),
    createdBy: asId(o.createdBy),
    reason: asString(o.reason),
    status: statusStr as AdminComplaintStatus,
    adminNote: asNullableString(o.adminNote),
    resolvedBy: o.resolvedBy === null ? null : asId(o.resolvedBy),
    resolvedAt: o.resolvedAt === null ? null : asIsoTimestamp(o.resolvedAt),
    createdAt: asIsoTimestamp(o.createdAt),
    updatedAt: asIsoTimestamp(o.updatedAt),
  };
}

export function decodeAdminComplaints(value: unknown): AdminComplaint[] {
  if (!Array.isArray(value)) throw invalidResponse();
  const items = value.map((item) => decodeAdminComplaint(item));
  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw invalidResponse();
  }
  return items;
}

export function validateAdminComplaintActionInput(
  input: Readonly<{ adminNote?: unknown }> = {},
): MasterDataValidationResult {
  if (!Object.hasOwn(input, "adminNote") || input.adminNote === undefined) {
    return { ok: true, payload: {} };
  }
  if (input.adminNote === null) {
    return { ok: true, payload: { adminNote: null } };
  }
  if (
    typeof input.adminNote !== "string" ||
    input.adminNote.includes("\u0000")
  ) {
    return { ok: false, code: "INVALID_INPUT" };
  }
  return {
    ok: true,
    payload: { adminNote: normalizeAdminOptionalText(input.adminNote) },
  };
}

export function reconcileAdminReviewVisibility(
  serverIsVisible: boolean | null,
  expectedFromVisible: boolean,
  expectedTargetVisible: boolean,
): AdminStatusMutationReconcileOutcome {
  if (serverIsVisible === null) return "not-found";
  if (serverIsVisible === expectedTargetVisible) return "target-observed";
  if (serverIsVisible === expectedFromVisible) return "source-observed";
  return "other-observed";
}

export type MasterDataCreateReconcileResult<T> =
  | Readonly<{
      outcome: "candidate-observed";
      item: T;
      candidates: readonly T[];
      descriptionMatches: boolean | null;
    }>
  | Readonly<{
      outcome: "no-candidate-observed";
      item: null;
      candidates: readonly [];
      descriptionMatches: null;
    }>;

/**
 * Observation-only candidate check for uncertain POST /admin/service-categories
 * and POST /admin/pet-types (neither endpoint supports Idempotency-Key):
 * - Matches records whose ID was absent from the pre-submit unfiltered snapshot
 *   and whose trimmed name matches submittedName exactly.
 * - Description differences are reported only via descriptionMatches (observation
 *   only) and NEVER exclude a candidate or unlock writes.
 * - NEVER confirms that the earlier POST succeeded or failed.
 */
export function reconcileMasterDataCreate<
  T extends Readonly<{ id: string; name: string; description?: string | null }>,
>(
  items: readonly T[],
  preSubmitIds: ReadonlySet<string>,
  submittedName: string,
  submittedDescription?: string | null,
): MasterDataCreateReconcileResult<T> {
  const expectedName = normalizeAdminMasterDataName(submittedName);
  if (!expectedName) {
    return {
      outcome: "no-candidate-observed",
      item: null,
      candidates: [],
      descriptionMatches: null,
    };
  }
  const checkDescription = submittedDescription !== undefined;
  const expectedDescription = checkDescription
    ? normalizeAdminOptionalText(submittedDescription)
    : null;

  const candidates = items.filter(
    (item) =>
      !preSubmitIds.has(item.id) &&
      normalizeAdminMasterDataName(item.name) === expectedName,
  );

  if (candidates.length === 0) {
    return {
      outcome: "no-candidate-observed",
      item: null,
      candidates: [],
      descriptionMatches: null,
    };
  }

  const exactDescriptionMatch = checkDescription
    ? candidates.find(
        (item) =>
          normalizeAdminOptionalText(item.description) === expectedDescription,
      )
    : undefined;
  const primary = exactDescriptionMatch ?? candidates[0];
  const descriptionMatches = checkDescription
    ? normalizeAdminOptionalText(primary.description) === expectedDescription
    : null;

  return {
    outcome: "candidate-observed",
    item: primary,
    candidates,
    descriptionMatches,
  };
}

export type AdminStatusMutationReconcileOutcome =
  | "target-observed"
  | "source-observed"
  | "other-observed"
  | "not-found";

/** GET observes resource state; it cannot confirm completion of an earlier PATCH. */
export function reconcileAdminStatusMutation<TStatus extends string>(
  serverStatus: TStatus | null,
  expectedFromStatus: TStatus,
  expectedTargetStatus: TStatus,
): AdminStatusMutationReconcileOutcome {
  if (serverStatus === null) return "not-found";
  if (serverStatus === expectedTargetStatus) return "target-observed";
  if (serverStatus === expectedFromStatus) return "source-observed";
  return "other-observed";
}

export type AdminMasterDataUpdateReconcileOutcome =
  | "target-observed"
  | "source-observed"
  | "other-observed"
  | "not-found";

/**
 * Observation-only comparison for uncertain PATCH /admin/service-categories/:id
 * and /admin/pet-types/:id, evaluated strictly on fields included in submitted intent.
 * GET observes current server state; it cannot confirm whether the earlier PATCH completed.
 */
export function reconcileMasterDataUpdate<
  T extends Readonly<{ name: string; description?: string | null }>,
>(
  serverItem: T | null,
  submitted: Readonly<{ name?: string; description?: string | null }>,
  source?: Readonly<{ name?: string; description?: string | null }>,
): AdminMasterDataUpdateReconcileOutcome {
  if (serverItem === null) return "not-found";

  const hasNameIntent = submitted.name !== undefined;
  const hasDescIntent = submitted.description !== undefined;
  if (!hasNameIntent && !hasDescIntent) {
    return "other-observed";
  }

  const matchesTarget =
    (!hasNameIntent ||
      normalizeAdminMasterDataName(serverItem.name) ===
        normalizeAdminMasterDataName(submitted.name!)) &&
    (!hasDescIntent ||
      normalizeAdminOptionalText(serverItem.description) ===
        normalizeAdminOptionalText(submitted.description));

  if (matchesTarget) return "target-observed";

  if (source !== undefined) {
    const hasSourceForName = !hasNameIntent || source.name !== undefined;
    const hasSourceForDesc = !hasDescIntent || source.description !== undefined;
    if (hasSourceForName && hasSourceForDesc) {
      const matchesSource =
        (!hasNameIntent ||
          normalizeAdminMasterDataName(serverItem.name) ===
            normalizeAdminMasterDataName(source.name!)) &&
        (!hasDescIntent ||
          normalizeAdminOptionalText(serverItem.description) ===
            normalizeAdminOptionalText(source.description));
      if (matchesSource) return "source-observed";
    }
  }

  return "other-observed";
}

function isMutationOperation(operation: AdminWorkspaceOperation): boolean {
  return MUTATION_OPERATIONS.has(operation);
}

function defaultNotFoundCode(
  operation: AdminWorkspaceOperation,
): (typeof ADMIN_API_ERROR_CODES)[number] {
  switch (operation) {
    case "get-provider":
    case "approve-provider":
    case "reject-provider":
    case "suspend-provider":
    case "reactivate-provider":
      return "PROVIDER_NOT_FOUND";
    case "get-user":
    case "suspend-user":
    case "reactivate-user":
      return "USER_NOT_FOUND";
    case "get-service-category":
    case "update-service-category":
    case "activate-service-category":
    case "deactivate-service-category":
      return "SERVICE_CATEGORY_NOT_FOUND";
    case "get-pet-type":
    case "update-pet-type":
    case "activate-pet-type":
    case "deactivate-pet-type":
      return "PET_TYPE_NOT_FOUND";
    case "get-activity-log":
      return "ACTIVITY_LOG_NOT_FOUND";
    case "get-review":
    case "hide-review":
    case "restore-review":
      return "REVIEW_NOT_FOUND";
    case "get-complaint":
    case "review-complaint":
    case "resolve-complaint":
    case "reject-complaint":
      return "COMPLAINT_NOT_FOUND";
    default:
      return "RESOURCE_NOT_FOUND";
  }
}

function errorInfoFromCode(
  code: (typeof ADMIN_API_ERROR_CODES)[number],
  operation: AdminWorkspaceOperation,
  status: number | null,
  retryAfterSeconds: number | null,
): AdminApiErrorInfo {
  const mutation = isMutationOperation(operation);

  switch (code) {
    case "SESSION_ENDED":
      return {
        code,
        category: "auth",
        outcome: "session-ended",
        status,
        retryAfterSeconds: null,
        shouldReconcile: false,
      };
    case "SESSION_BUSY":
      return {
        code,
        category: "auth",
        outcome: "session-busy",
        status,
        retryAfterSeconds,
        shouldReconcile: false,
      };
    case "CSRF_REJECTED":
      return {
        code,
        category: "auth",
        outcome: "definite-failure",
        status,
        retryAfterSeconds: null,
        shouldReconcile: false,
      };
    case "FORBIDDEN_ROLE":
      return {
        code,
        category: "permission",
        outcome: "definite-failure",
        status,
        retryAfterSeconds: null,
        shouldReconcile: false,
      };
    case "RATE_LIMITED":
    case "RATE_LIMIT_UNAVAILABLE":
      return {
        code,
        category: "rate-limit",
        outcome: "rate-limited",
        status,
        retryAfterSeconds,
        shouldReconcile: false,
      };
    case "INVALID_INPUT":
    case "INVALID_REQUEST":
    case "INVALID_QUERY":
    case "INVALID_DATE_RANGE":
      return {
        code,
        category: "validation",
        outcome: "definite-failure",
        status,
        retryAfterSeconds: null,
        shouldReconcile: false,
      };
    case "PROVIDER_NOT_FOUND":
    case "USER_NOT_FOUND":
    case "SERVICE_CATEGORY_NOT_FOUND":
    case "PET_TYPE_NOT_FOUND":
    case "ACTIVITY_LOG_NOT_FOUND":
    case "REVIEW_NOT_FOUND":
    case "BOOKING_NOT_FOUND":
    case "COMPLAINT_NOT_FOUND":
    case "RESOURCE_NOT_FOUND":
      return {
        code,
        category: "not-found",
        outcome: "definite-failure",
        status,
        retryAfterSeconds: null,
        shouldReconcile: mutation,
      };
    case "PROVIDER_NOT_PENDING":
    case "PROVIDER_NOT_APPROVED":
    case "PROVIDER_NOT_SUSPENDED":
    case "ADMIN_SELF_SUSPEND_FORBIDDEN":
    case "ADMIN_TARGET_SUSPEND_FORBIDDEN":
    case "USER_NOT_ACTIVE":
    case "USER_NOT_SUSPENDED":
    case "SERVICE_CATEGORY_NAME_DUPLICATE":
    case "SERVICE_CATEGORY_NOT_INACTIVE":
    case "SERVICE_CATEGORY_NOT_ACTIVE":
    case "PET_TYPE_NAME_DUPLICATE":
    case "PET_TYPE_NOT_INACTIVE":
    case "PET_TYPE_NOT_ACTIVE":
    case "REVIEW_ALREADY_HIDDEN":
    case "REVIEW_ALREADY_VISIBLE":
    case "COMPLAINT_NOT_OPEN":
    case "COMPLAINT_NOT_IN_REVIEW":
    case "CONFLICT":
      return {
        code,
        category: "conflict",
        outcome: "definite-failure",
        status,
        retryAfterSeconds: null,
        shouldReconcile: true,
      };
    case "CONFIG_ERROR":
      return {
        code,
        category: "config",
        outcome: "definite-failure",
        status,
        retryAfterSeconds: null,
        shouldReconcile: false,
      };
    case "NETWORK_ERROR":
    case "SERVER_ERROR":
    case "INVALID_RESPONSE":
    case "UNKNOWN_ERROR":
      return {
        code,
        category: mutation ? "uncertain" : "transient",
        outcome: mutation ? "unknown" : "definite-failure",
        status,
        retryAfterSeconds,
        shouldReconcile: mutation,
      };
  }
}

export function classifyAdminError(
  error: unknown,
  operation: AdminWorkspaceOperation,
): AdminApiErrorInfo {
  if (error instanceof AdminWorkspaceApiError) {
    return {
      code: error.code,
      category: error.category,
      outcome: error.outcome,
      status: error.status,
      retryAfterSeconds: error.retryAfterSeconds,
      shouldReconcile: error.shouldReconcile,
      ...(error.correlationId ? { correlationId: error.correlationId } : {}),
    };
  }

  if (error instanceof ApiError) {
    const withCorrelation = (info: AdminApiErrorInfo): AdminApiErrorInfo =>
      error.correlationId ? { ...info, correlationId: error.correlationId } : info;
    if (error.kind === "config") {
      return withCorrelation(errorInfoFromCode("CONFIG_ERROR", operation, error.status, null));
    }
    if (error.kind === "network") {
      return withCorrelation(errorInfoFromCode("NETWORK_ERROR", operation, error.status, null));
    }
    if (error.kind === "invalid-response") {
      return withCorrelation(
        errorInfoFromCode(
          "INVALID_RESPONSE",
          operation,
          error.status,
          null,
        ),
      );
    }
    if (error.code && KNOWN_ERROR_CODES.has(error.code)) {
      return withCorrelation(
        errorInfoFromCode(
          error.code as (typeof ADMIN_API_ERROR_CODES)[number],
          operation,
          error.status,
          error.retryAfterSeconds,
        ),
      );
    }
    if (error.status === 401) {
      return withCorrelation(errorInfoFromCode("SESSION_ENDED", operation, 401, null));
    }
    if (error.status === 403) {
      return withCorrelation(errorInfoFromCode("FORBIDDEN_ROLE", operation, 403, null));
    }
    if (error.status === 404) {
      return withCorrelation(
        errorInfoFromCode(
          defaultNotFoundCode(operation),
          operation,
          404,
          null,
        ),
      );
    }
    if (error.status === 409) {
      return withCorrelation(errorInfoFromCode("CONFLICT", operation, 409, null));
    }
    if (
      error.status === 400 ||
      error.status === 413 ||
      error.status === 415 ||
      error.status === 422
    ) {
      return withCorrelation(errorInfoFromCode("INVALID_REQUEST", operation, error.status, null));
    }
    if (error.status === 429) {
      return withCorrelation(
        errorInfoFromCode(
          "RATE_LIMITED",
          operation,
          429,
          error.retryAfterSeconds,
        ),
      );
    }
    if (error.status !== null && error.status >= 500) {
      return withCorrelation(
        errorInfoFromCode(
          "SERVER_ERROR",
          operation,
          error.status,
          error.retryAfterSeconds,
        ),
      );
    }
  }

  return errorInfoFromCode("UNKNOWN_ERROR", operation, null, null);
}

const ADMIN_ERROR_MESSAGES: Readonly<Record<AdminApiErrorCode, string>> = {
  INVALID_INPUT: vi.admin.workspace.errors.INVALID_INPUT,
  INVALID_REQUEST: vi.admin.workspace.errors.INVALID_REQUEST,
  INVALID_QUERY: vi.admin.workspace.errors.INVALID_QUERY,
  INVALID_DATE_RANGE: vi.admin.workspace.errors.INVALID_DATE_RANGE,
  SESSION_ENDED: vi.admin.workspace.errors.SESSION_ENDED,
  SESSION_BUSY: vi.admin.workspace.errors.SESSION_BUSY,
  CSRF_REJECTED: vi.admin.workspace.errors.CSRF_REJECTED,
  FORBIDDEN_ROLE: vi.admin.workspace.errors.FORBIDDEN_ROLE,
  PROVIDER_NOT_FOUND: vi.admin.workspace.errors.PROVIDER_NOT_FOUND,
  PROVIDER_NOT_PENDING: vi.admin.workspace.errors.PROVIDER_NOT_PENDING,
  PROVIDER_NOT_APPROVED: vi.admin.workspace.errors.PROVIDER_NOT_APPROVED,
  PROVIDER_NOT_SUSPENDED: vi.admin.workspace.errors.PROVIDER_NOT_SUSPENDED,
  USER_NOT_FOUND: vi.admin.workspace.errors.USER_NOT_FOUND,
  ADMIN_SELF_SUSPEND_FORBIDDEN:
    vi.admin.workspace.errors.ADMIN_SELF_SUSPEND_FORBIDDEN,
  ADMIN_TARGET_SUSPEND_FORBIDDEN:
    vi.admin.workspace.errors.ADMIN_TARGET_SUSPEND_FORBIDDEN,
  USER_NOT_ACTIVE: vi.admin.workspace.errors.USER_NOT_ACTIVE,
  USER_NOT_SUSPENDED: vi.admin.workspace.errors.USER_NOT_SUSPENDED,
  SERVICE_CATEGORY_NOT_FOUND:
    vi.admin.workspace.errors.SERVICE_CATEGORY_NOT_FOUND,
  SERVICE_CATEGORY_NAME_DUPLICATE:
    vi.admin.workspace.errors.SERVICE_CATEGORY_NAME_DUPLICATE,
  SERVICE_CATEGORY_NOT_INACTIVE:
    vi.admin.workspace.errors.SERVICE_CATEGORY_NOT_INACTIVE,
  SERVICE_CATEGORY_NOT_ACTIVE:
    vi.admin.workspace.errors.SERVICE_CATEGORY_NOT_ACTIVE,
  PET_TYPE_NOT_FOUND: vi.admin.workspace.errors.PET_TYPE_NOT_FOUND,
  PET_TYPE_NAME_DUPLICATE: vi.admin.workspace.errors.PET_TYPE_NAME_DUPLICATE,
  PET_TYPE_NOT_INACTIVE: vi.admin.workspace.errors.PET_TYPE_NOT_INACTIVE,
  PET_TYPE_NOT_ACTIVE: vi.admin.workspace.errors.PET_TYPE_NOT_ACTIVE,
  ACTIVITY_LOG_NOT_FOUND: vi.admin.workspace.errors.ACTIVITY_LOG_NOT_FOUND,
  REVIEW_NOT_FOUND: vi.admin.workspace.errors.REVIEW_NOT_FOUND,
  REVIEW_ALREADY_HIDDEN: vi.admin.workspace.errors.REVIEW_ALREADY_HIDDEN,
  REVIEW_ALREADY_VISIBLE: vi.admin.workspace.errors.REVIEW_ALREADY_VISIBLE,
  BOOKING_NOT_FOUND: vi.admin.workspace.errors.BOOKING_NOT_FOUND,
  COMPLAINT_NOT_FOUND: vi.admin.workspace.errors.COMPLAINT_NOT_FOUND,
  COMPLAINT_NOT_OPEN: vi.admin.workspace.errors.COMPLAINT_NOT_OPEN,
  COMPLAINT_NOT_IN_REVIEW: vi.admin.workspace.errors.COMPLAINT_NOT_IN_REVIEW,
  RESOURCE_NOT_FOUND: vi.admin.workspace.errors.RESOURCE_NOT_FOUND,
  CONFLICT: vi.admin.workspace.errors.CONFLICT,
  RATE_LIMITED: vi.admin.workspace.errors.RATE_LIMITED,
  RATE_LIMIT_UNAVAILABLE: vi.admin.workspace.errors.RATE_LIMIT_UNAVAILABLE,
  NETWORK_ERROR: vi.admin.workspace.errors.NETWORK_ERROR,
  SERVER_ERROR: vi.admin.workspace.errors.SERVER_ERROR,
  INVALID_RESPONSE: vi.admin.workspace.errors.INVALID_RESPONSE,
  CONFIG_ERROR: vi.admin.workspace.errors.CONFIG_ERROR,
  UNKNOWN_ERROR: vi.admin.workspace.errors.UNKNOWN_ERROR,
  QUERY_SUPERSEDED: vi.admin.workspace.errors.QUERY_SUPERSEDED,
};

export function getAdminErrorMessageByCode(code: AdminApiErrorCode): string {
  return ADMIN_ERROR_MESSAGES[code];
}

export function getAdminErrorMessage(
  error: Pick<AdminApiErrorInfo, "code" | "retryAfterSeconds">,
  cooldownSeconds?: number,
): string {
  const base = ADMIN_ERROR_MESSAGES[error.code];
  const wait =
    typeof cooldownSeconds === "number" && cooldownSeconds > 0
      ? cooldownSeconds
      : error.retryAfterSeconds && error.retryAfterSeconds > 0
        ? error.retryAfterSeconds
        : 0;
  if (wait > 0) {
    return `${base} ${formatMessage(vi.admin.workspace.errors.retryAfterWait, { seconds: wait })}`;
  }
  return base;
}

function toAdminApiError(
  error: unknown,
  operation: AdminWorkspaceOperation,
): AdminWorkspaceApiError {
  if (error instanceof AdminWorkspaceApiError) return error;
  return new AdminWorkspaceApiError(
    classifyAdminError(error, operation),
    error,
  );
}

function invalidInputError(
  operation: AdminWorkspaceOperation,
  code: (typeof ADMIN_API_ERROR_CODES)[number] = "INVALID_INPUT",
): AdminWorkspaceApiError {
  return new AdminWorkspaceApiError(
    errorInfoFromCode(code, operation, null, null),
  );
}

export function createAdminWorkspaceApi(config: AdminWorkspaceApiConfig = {}) {
  const requestBff: AdminBffRequester = config.bffRequestImpl ?? bffRequest;
  const cache = config.cache === undefined ? privateCache : config.cache;
  const publicCache = config.publicCache ?? null;

  function invalidateBranches(
    privateBranches: readonly QueryKey[],
    publicBranches: readonly QueryKey[] = [],
  ) {
    if (cache) {
      for (const branch of privateBranches) {
        cache.invalidate(branch);
      }
    }
    if (publicCache) {
      for (const branch of publicBranches) {
        publicCache.invalidate(branch);
      }
    }
  }

  async function runQuery<T>(
    operation: AdminWorkspaceOperation,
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
        !cache.write(ticket, data, queryFreshness.admin)
      ) {
        throw new AdminWorkspaceApiError({
          code: "QUERY_SUPERSEDED",
          category: "transient",
          outcome: "definite-failure",
          status: null,
          retryAfterSeconds: null,
          shouldReconcile: false,
        });
      }
      return data;
    } catch (error) {
      if (isRequestCancelled(error)) throw error;
      throw toAdminApiError(error, operation);
    }
  }

  async function runMutation<T>(
    operation: AdminWorkspaceOperation,
    path: string,
    method: "POST" | "PATCH",
    body: Record<string, unknown>,
    decode: (raw: unknown) => T,
    privateInvalidations: readonly QueryKey[],
    publicInvalidations: readonly QueryKey[] = [],
    signal?: AbortSignal,
  ): Promise<T> {
    throwIfCancelled(signal);
    try {
      const response = await requestBff(
        path,
        { method, body, signal },
        decode,
      );
      throwIfCancelled(signal);
      invalidateBranches(privateInvalidations, publicInvalidations);
      return response.body as T;
    } catch (error) {
      if (isRequestCancelled(error)) throw error;
      const wrapped = toAdminApiError(error, operation);
      if (wrapped.outcome === "unknown") {
        invalidateBranches(privateInvalidations, publicInvalidations);
      }
      throw wrapped;
    }
  }

  function getAdminStatistics(
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminStatistics> {
    return runQuery(
      "get-statistics",
      queryKeys.admin.statistics(),
      "/admin/statistics",
      decodeAdminStatistics,
      options.signal,
    );
  }

  async function listAdminProviders(
    query: AdminProviderQuery = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminProvider[]> {
    throwIfCancelled(options.signal);
    if (query.status !== undefined && !PROVIDER_APPROVAL_SET.has(query.status)) {
      throw invalidInputError("list-providers", "INVALID_QUERY");
    }
    const suffix = query.status ? `?status=${query.status}` : "";
    return runQuery(
      "list-providers",
      queryKeys.admin.providers(query.status),
      `/admin/providers${suffix}`,
      decodeAdminProviders,
      options.signal,
    );
  }

  async function getAdminProvider(
    providerId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminProvider> {
    throwIfCancelled(options.signal);
    if (!validId(providerId)) {
      throw invalidInputError("get-provider");
    }
    return runQuery(
      "get-provider",
      queryKeys.admin.providerDetail(providerId),
      `/admin/providers/${providerId}`,
      (raw) => decodeAdminProvider(raw, providerId),
      options.signal,
    );
  }

  function transitionAdminProvider(
    operation:
      | "approve-provider"
      | "reject-provider"
      | "suspend-provider"
      | "reactivate-provider",
    action: "approve" | "reject" | "suspend" | "reactivate",
    providerId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminProvider> {
    throwIfCancelled(options.signal);
    if (!validId(providerId)) {
      return Promise.reject(invalidInputError(operation));
    }
    return runMutation(
      operation,
      `/admin/providers/${providerId}/${action}`,
      "PATCH",
      {},
      (raw) => decodeAdminProvider(raw, providerId),
      [
        queryKeys.admin.providers(),
        queryKeys.admin.statistics(),
        queryKeys.admin.activityLogs(),
      ],
      PUBLIC_PROVIDER_CACHE_PREFIXES,
      options.signal,
    );
  }

  function approveAdminProvider(
    providerId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminProvider> {
    return transitionAdminProvider(
      "approve-provider",
      "approve",
      providerId,
      options,
    );
  }

  function rejectAdminProvider(
    providerId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminProvider> {
    return transitionAdminProvider(
      "reject-provider",
      "reject",
      providerId,
      options,
    );
  }

  function suspendAdminProvider(
    providerId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminProvider> {
    return transitionAdminProvider(
      "suspend-provider",
      "suspend",
      providerId,
      options,
    );
  }

  function reactivateAdminProvider(
    providerId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminProvider> {
    return transitionAdminProvider(
      "reactivate-provider",
      "reactivate",
      providerId,
      options,
    );
  }

  async function listAdminUsers(
    query: AdminUserQuery = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminUser[]> {
    throwIfCancelled(options.signal);
    const params = new URLSearchParams();
    if (query.role !== undefined) {
      if (!USER_ROLE_SET.has(query.role)) {
        throw invalidInputError("list-users", "INVALID_QUERY");
      }
      params.set("role", query.role);
    }
    if (query.status !== undefined) {
      if (!USER_STATUS_SET.has(query.status)) {
        throw invalidInputError("list-users", "INVALID_QUERY");
      }
      params.set("status", query.status);
    }
    const wire = params.toString();
    return runQuery(
      "list-users",
      queryKeys.admin.users(query.role, query.status),
      `/admin/users${wire ? `?${wire}` : ""}`,
      decodeAdminUsers,
      options.signal,
    );
  }

  async function getAdminUser(
    userId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminUser> {
    throwIfCancelled(options.signal);
    if (!validId(userId)) {
      throw invalidInputError("get-user");
    }
    return runQuery(
      "get-user",
      queryKeys.admin.userDetail(userId),
      `/admin/users/${userId}`,
      (raw) => decodeAdminUser(raw, userId),
      options.signal,
    );
  }

  function suspendAdminUser(
    userId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminUser> {
    throwIfCancelled(options.signal);
    if (!validId(userId)) {
      return Promise.reject(invalidInputError("suspend-user"));
    }
    return runMutation(
      "suspend-user",
      `/admin/users/${userId}/suspend`,
      "PATCH",
      {},
      (raw) => decodeAdminUser(raw, userId),
      [
        queryKeys.admin.users(),
        queryKeys.admin.providers(),
        queryKeys.admin.activityLogs(),
      ],
      [],
      options.signal,
    );
  }

  function reactivateAdminUser(
    userId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminUser> {
    throwIfCancelled(options.signal);
    if (!validId(userId)) {
      return Promise.reject(invalidInputError("reactivate-user"));
    }
    return runMutation(
      "reactivate-user",
      `/admin/users/${userId}/reactivate`,
      "PATCH",
      {},
      (raw) => decodeAdminUser(raw, userId),
      [
        queryKeys.admin.users(),
        queryKeys.admin.providers(),
        queryKeys.admin.activityLogs(),
      ],
      [],
      options.signal,
    );
  }

  async function listAdminServiceCategories(
    query: AdminMasterDataQuery = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminServiceCategory[]> {
    throwIfCancelled(options.signal);
    if (
      query.status !== undefined &&
      !MASTER_DATA_STATUS_SET.has(query.status)
    ) {
      throw invalidInputError("list-service-categories", "INVALID_QUERY");
    }
    const suffix = query.status ? `?status=${query.status}` : "";
    return runQuery(
      "list-service-categories",
      queryKeys.admin.serviceCategories(query.status),
      `/admin/service-categories${suffix}`,
      decodeAdminServiceCategories,
      options.signal,
    );
  }

  async function getAdminServiceCategory(
    categoryId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminServiceCategory> {
    throwIfCancelled(options.signal);
    if (!validId(categoryId)) {
      throw invalidInputError("get-service-category");
    }
    return runQuery(
      "get-service-category",
      queryKeys.admin.serviceCategoryDetail(categoryId),
      `/admin/service-categories/${categoryId}`,
      (raw) => decodeAdminServiceCategory(raw, categoryId),
      options.signal,
    );
  }

  async function createAdminServiceCategory(
    input: CreateAdminServiceCategoryInput,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminServiceCategory> {
    throwIfCancelled(options.signal);
    const validated = validateServiceCategoryInput(input, "create");
    if (!validated.ok) {
      throw invalidInputError("create-service-category", validated.code);
    }
    return runMutation(
      "create-service-category",
      "/admin/service-categories",
      "POST",
      validated.payload,
      (raw) => decodeAdminServiceCategory(raw),
      [queryKeys.admin.serviceCategories(), queryKeys.admin.activityLogs()],
      PUBLIC_CATEGORY_CACHE_PREFIXES,
      options.signal,
    );
  }

  async function updateAdminServiceCategory(
    categoryId: string,
    input: UpdateAdminServiceCategoryInput,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminServiceCategory> {
    throwIfCancelled(options.signal);
    if (!validId(categoryId)) {
      throw invalidInputError("update-service-category");
    }
    const validated = validateServiceCategoryInput(input, "update");
    if (!validated.ok) {
      throw invalidInputError("update-service-category", validated.code);
    }
    return runMutation(
      "update-service-category",
      `/admin/service-categories/${categoryId}`,
      "PATCH",
      validated.payload,
      (raw) => decodeAdminServiceCategory(raw, categoryId),
      [queryKeys.admin.serviceCategories(), queryKeys.admin.activityLogs()],
      PUBLIC_CATEGORY_CACHE_PREFIXES,
      options.signal,
    );
  }

  function activateAdminServiceCategory(
    categoryId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminServiceCategory> {
    throwIfCancelled(options.signal);
    if (!validId(categoryId)) {
      return Promise.reject(invalidInputError("activate-service-category"));
    }
    return runMutation(
      "activate-service-category",
      `/admin/service-categories/${categoryId}/activate`,
      "PATCH",
      {},
      (raw) => decodeAdminServiceCategory(raw, categoryId),
      [queryKeys.admin.serviceCategories(), queryKeys.admin.activityLogs()],
      PUBLIC_CATEGORY_CACHE_PREFIXES,
      options.signal,
    );
  }

  function deactivateAdminServiceCategory(
    categoryId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminServiceCategory> {
    throwIfCancelled(options.signal);
    if (!validId(categoryId)) {
      return Promise.reject(invalidInputError("deactivate-service-category"));
    }
    return runMutation(
      "deactivate-service-category",
      `/admin/service-categories/${categoryId}/deactivate`,
      "PATCH",
      {},
      (raw) => decodeAdminServiceCategory(raw, categoryId),
      [queryKeys.admin.serviceCategories(), queryKeys.admin.activityLogs()],
      PUBLIC_CATEGORY_CACHE_PREFIXES,
      options.signal,
    );
  }

  async function listAdminPetTypes(
    query: AdminMasterDataQuery = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminPetType[]> {
    throwIfCancelled(options.signal);
    if (
      query.status !== undefined &&
      !MASTER_DATA_STATUS_SET.has(query.status)
    ) {
      throw invalidInputError("list-pet-types", "INVALID_QUERY");
    }
    const suffix = query.status ? `?status=${query.status}` : "";
    return runQuery(
      "list-pet-types",
      queryKeys.admin.petTypes(query.status),
      `/admin/pet-types${suffix}`,
      decodeAdminPetTypes,
      options.signal,
    );
  }

  async function getAdminPetType(
    petTypeId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminPetType> {
    throwIfCancelled(options.signal);
    if (!validId(petTypeId)) {
      throw invalidInputError("get-pet-type");
    }
    return runQuery(
      "get-pet-type",
      queryKeys.admin.petTypeDetail(petTypeId),
      `/admin/pet-types/${petTypeId}`,
      (raw) => decodeAdminPetType(raw, petTypeId),
      options.signal,
    );
  }

  async function createAdminPetType(
    input: CreateAdminPetTypeInput,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminPetType> {
    throwIfCancelled(options.signal);
    const validated = validatePetTypeInput(input, "create");
    if (!validated.ok) {
      throw invalidInputError("create-pet-type", validated.code);
    }
    return runMutation(
      "create-pet-type",
      "/admin/pet-types",
      "POST",
      validated.payload,
      (raw) => decodeAdminPetType(raw),
      [queryKeys.admin.petTypes(), queryKeys.admin.activityLogs()],
      PUBLIC_PET_TYPE_CACHE_PREFIXES,
      options.signal,
    );
  }

  async function updateAdminPetType(
    petTypeId: string,
    input: UpdateAdminPetTypeInput,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminPetType> {
    throwIfCancelled(options.signal);
    if (!validId(petTypeId)) {
      throw invalidInputError("update-pet-type");
    }
    const validated = validatePetTypeInput(input, "update");
    if (!validated.ok) {
      throw invalidInputError("update-pet-type", validated.code);
    }
    return runMutation(
      "update-pet-type",
      `/admin/pet-types/${petTypeId}`,
      "PATCH",
      validated.payload,
      (raw) => decodeAdminPetType(raw, petTypeId),
      [queryKeys.admin.petTypes(), queryKeys.admin.activityLogs()],
      PUBLIC_PET_TYPE_CACHE_PREFIXES,
      options.signal,
    );
  }

  function activateAdminPetType(
    petTypeId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminPetType> {
    throwIfCancelled(options.signal);
    if (!validId(petTypeId)) {
      return Promise.reject(invalidInputError("activate-pet-type"));
    }
    return runMutation(
      "activate-pet-type",
      `/admin/pet-types/${petTypeId}/activate`,
      "PATCH",
      {},
      (raw) => decodeAdminPetType(raw, petTypeId),
      [queryKeys.admin.petTypes(), queryKeys.admin.activityLogs()],
      PUBLIC_PET_TYPE_CACHE_PREFIXES,
      options.signal,
    );
  }

  function deactivateAdminPetType(
    petTypeId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminPetType> {
    throwIfCancelled(options.signal);
    if (!validId(petTypeId)) {
      return Promise.reject(invalidInputError("deactivate-pet-type"));
    }
    return runMutation(
      "deactivate-pet-type",
      `/admin/pet-types/${petTypeId}/deactivate`,
      "PATCH",
      {},
      (raw) => decodeAdminPetType(raw, petTypeId),
      [queryKeys.admin.petTypes(), queryKeys.admin.activityLogs()],
      PUBLIC_PET_TYPE_CACHE_PREFIXES,
      options.signal,
    );
  }

  async function listAdminActivityLogs(
    query: AdminActivityLogQuery = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminActivityLogList> {
    throwIfCancelled(options.signal);
    const built = buildAdminActivityLogsQueryString(query);
    if (!built.ok) {
      throw invalidInputError("list-activity-logs", built.code);
    }
    return runQuery(
      "list-activity-logs",
      queryKeys.admin.activityLogs(built.wire || undefined),
      `/admin/activity-logs${built.wire ? `?${built.wire}` : ""}`,
      decodeAdminActivityLogList,
      options.signal,
    );
  }

  async function getAdminActivityLog(
    activityLogId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminActivityLog> {
    throwIfCancelled(options.signal);
    if (!validId(activityLogId)) {
      throw invalidInputError("get-activity-log");
    }
    return runQuery(
      "get-activity-log",
      queryKeys.admin.activityLogDetail(activityLogId),
      `/admin/activity-logs/${activityLogId}`,
      (raw) => decodeAdminActivityLog(raw, activityLogId),
      options.signal,
    );
  }

  function listAdminReviews(
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminReview[]> {
    return runQuery(
      "list-reviews",
      queryKeys.admin.reviews(),
      "/admin/reviews",
      decodeAdminReviews,
      options.signal,
    );
  }

  async function getAdminReview(
    reviewId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminReview> {
    throwIfCancelled(options.signal);
    if (!validId(reviewId)) {
      throw invalidInputError("get-review");
    }
    return runQuery(
      "get-review",
      queryKeys.admin.reviewDetail(reviewId),
      `/admin/reviews/${reviewId}`,
      (raw) => decodeAdminReview(raw, reviewId),
      options.signal,
    );
  }

  function hideAdminReview(
    reviewId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminReview> {
    throwIfCancelled(options.signal);
    if (!validId(reviewId)) {
      return Promise.reject(invalidInputError("hide-review"));
    }
    return runMutation(
      "hide-review",
      `/admin/reviews/${reviewId}/hide`,
      "PATCH",
      {},
      (raw) => decodeAdminReview(raw, reviewId),
      [
        queryKeys.admin.reviews(),
        queryKeys.admin.providers(),
        queryKeys.admin.statistics(),
        queryKeys.admin.activityLogs(),
      ],
      PUBLIC_REVIEW_CACHE_PREFIXES,
      options.signal,
    );
  }

  function restoreAdminReview(
    reviewId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminReview> {
    throwIfCancelled(options.signal);
    if (!validId(reviewId)) {
      return Promise.reject(invalidInputError("restore-review"));
    }
    return runMutation(
      "restore-review",
      `/admin/reviews/${reviewId}/restore`,
      "PATCH",
      {},
      (raw) => decodeAdminReview(raw, reviewId),
      [
        queryKeys.admin.reviews(),
        queryKeys.admin.providers(),
        queryKeys.admin.statistics(),
        queryKeys.admin.activityLogs(),
      ],
      PUBLIC_REVIEW_CACHE_PREFIXES,
      options.signal,
    );
  }

  async function listAdminComplaints(
    query: AdminComplaintQuery = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminComplaint[]> {
    throwIfCancelled(options.signal);
    if (query.status !== undefined && !COMPLAINT_STATUS_SET.has(query.status)) {
      throw invalidInputError("list-complaints", "INVALID_QUERY");
    }
    const suffix = query.status ? `?status=${query.status}` : "";
    return runQuery(
      "list-complaints",
      queryKeys.admin.complaints(query.status),
      `/admin/complaints${suffix}`,
      decodeAdminComplaints,
      options.signal,
    );
  }

  async function getAdminComplaint(
    complaintId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminComplaint> {
    throwIfCancelled(options.signal);
    if (!validId(complaintId)) {
      throw invalidInputError("get-complaint");
    }
    return runQuery(
      "get-complaint",
      queryKeys.admin.complaintDetail(complaintId),
      `/admin/complaints/${complaintId}`,
      (raw) => decodeAdminComplaint(raw, complaintId),
      options.signal,
    );
  }

  function transitionAdminComplaint(
    operation: "review-complaint" | "resolve-complaint" | "reject-complaint",
    action: "review" | "resolve" | "reject",
    complaintId: string,
    input: AdminComplaintActionInput = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminComplaint> {
    throwIfCancelled(options.signal);
    if (!validId(complaintId)) {
      return Promise.reject(invalidInputError(operation));
    }
    const validated = validateAdminComplaintActionInput(input);
    if (!validated.ok) {
      return Promise.reject(invalidInputError(operation, validated.code));
    }
    return runMutation(
      operation,
      `/admin/complaints/${complaintId}/${action}`,
      "PATCH",
      validated.payload,
      (raw) => decodeAdminComplaint(raw, complaintId),
      [queryKeys.admin.complaints(), queryKeys.admin.activityLogs()],
      [],
      options.signal,
    );
  }

  function markAdminComplaintInReview(
    complaintId: string,
    input: AdminComplaintActionInput = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminComplaint> {
    return transitionAdminComplaint(
      "review-complaint",
      "review",
      complaintId,
      input,
      options,
    );
  }

  function resolveAdminComplaint(
    complaintId: string,
    input: AdminComplaintActionInput = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminComplaint> {
    return transitionAdminComplaint(
      "resolve-complaint",
      "resolve",
      complaintId,
      input,
      options,
    );
  }

  function rejectAdminComplaint(
    complaintId: string,
    input: AdminComplaintActionInput = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<AdminComplaint> {
    return transitionAdminComplaint(
      "reject-complaint",
      "reject",
      complaintId,
      input,
      options,
    );
  }

  return {
    getAdminStatistics,
    listAdminProviders,
    getAdminProvider,
    approveAdminProvider,
    rejectAdminProvider,
    suspendAdminProvider,
    reactivateAdminProvider,
    listAdminUsers,
    getAdminUser,
    suspendAdminUser,
    reactivateAdminUser,
    listAdminServiceCategories,
    getAdminServiceCategory,
    createAdminServiceCategory,
    updateAdminServiceCategory,
    activateAdminServiceCategory,
    deactivateAdminServiceCategory,
    listAdminPetTypes,
    getAdminPetType,
    createAdminPetType,
    updateAdminPetType,
    activateAdminPetType,
    deactivateAdminPetType,
    listAdminActivityLogs,
    getAdminActivityLog,
    listAdminReviews,
    getAdminReview,
    hideAdminReview,
    restoreAdminReview,
    listAdminComplaints,
    getAdminComplaint,
    markAdminComplaintInReview,
    resolveAdminComplaint,
    rejectAdminComplaint,
  };
}

const defaultApi = createAdminWorkspaceApi();

export const getAdminStatistics = defaultApi.getAdminStatistics;
export const listAdminProviders = defaultApi.listAdminProviders;
export const getAdminProvider = defaultApi.getAdminProvider;
export const approveAdminProvider = defaultApi.approveAdminProvider;
export const rejectAdminProvider = defaultApi.rejectAdminProvider;
export const suspendAdminProvider = defaultApi.suspendAdminProvider;
export const reactivateAdminProvider = defaultApi.reactivateAdminProvider;
export const listAdminUsers = defaultApi.listAdminUsers;
export const getAdminUser = defaultApi.getAdminUser;
export const suspendAdminUser = defaultApi.suspendAdminUser;
export const reactivateAdminUser = defaultApi.reactivateAdminUser;
export const listAdminServiceCategories = defaultApi.listAdminServiceCategories;
export const getAdminServiceCategory = defaultApi.getAdminServiceCategory;
export const createAdminServiceCategory = defaultApi.createAdminServiceCategory;
export const updateAdminServiceCategory = defaultApi.updateAdminServiceCategory;
export const activateAdminServiceCategory =
  defaultApi.activateAdminServiceCategory;
export const deactivateAdminServiceCategory =
  defaultApi.deactivateAdminServiceCategory;
export const listAdminPetTypes = defaultApi.listAdminPetTypes;
export const getAdminPetType = defaultApi.getAdminPetType;
export const createAdminPetType = defaultApi.createAdminPetType;
export const updateAdminPetType = defaultApi.updateAdminPetType;
export const activateAdminPetType = defaultApi.activateAdminPetType;
export const deactivateAdminPetType = defaultApi.deactivateAdminPetType;
export const listAdminActivityLogs = defaultApi.listAdminActivityLogs;
export const getAdminActivityLog = defaultApi.getAdminActivityLog;
export const listAdminReviews = defaultApi.listAdminReviews;
export const getAdminReview = defaultApi.getAdminReview;
export const hideAdminReview = defaultApi.hideAdminReview;
export const restoreAdminReview = defaultApi.restoreAdminReview;
export const listAdminComplaints = defaultApi.listAdminComplaints;
export const getAdminComplaint = defaultApi.getAdminComplaint;
export const markAdminComplaintInReview = defaultApi.markAdminComplaintInReview;
export const resolveAdminComplaint = defaultApi.resolveAdminComplaint;
export const rejectAdminComplaint = defaultApi.rejectAdminComplaint;
