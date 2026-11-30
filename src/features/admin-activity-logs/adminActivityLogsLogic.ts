import { vi } from "../../lib/locale";
import {
  createEmptyRoleResourceState,
  createRoleResourceLoader,
  evaluateRoleSessionBoundary,
  type RoleResourceState,
  type RoleSessionBoundaryDecision,
  type RoleSessionSnapshot,
} from "../../lib/auth/roleBoundary";
import { validId } from "../public-catalog/query";
import {
  ADMIN_ACTIVITY_ACTIONS,
  ADMIN_ACTIVITY_LOG_MAX_LIMIT,
  ADMIN_ACTIVITY_TARGET_TYPES,
  buildAdminActivityLogsQueryString,
  classifyAdminError,
  type AdminActivityAction,
  type AdminActivityLog,
  type AdminActivityLogList,
  type AdminActivityLogMetadata,
  type AdminActivityLogQuery,
  type AdminActivityTargetType,
  type AdminApiErrorInfo,
} from "../admin-workspace/liveApi";
import {
  createAdminForbiddenRoleGuard,
  INITIAL_ADMIN_BOUNDARY,
  type AdminForbiddenRoleState,
} from "../admin-workspace/adminLiveCommon";

export const DEFAULT_ACTIVITY_LOG_LIMIT = 50;
export const ACTIVITY_LOG_LIMIT_OPTIONS: readonly number[] = [
  20, 50, 100,
] as const;

const VIETNAM_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;
const DATETIME_LOCAL_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

const ACTION_SET = new Set<string>(ADMIN_ACTIVITY_ACTIONS);
const TARGET_TYPE_SET = new Set<string>(ADMIN_ACTIVITY_TARGET_TYPES);

export const PROJECTED_ACTIVITY_METADATA_KEYS = [
  "fromStatus",
  "toStatus",
  "targetRole",
  "initialStatus",
  "changedFields",
  "fromVisible",
  "toVisible",
  "ratingCount",
  "ratingAvg",
  "adminNoteChanged",
  "requestId",
] as const;

export type ProjectedActivityMetadataKey =
  (typeof PROJECTED_ACTIVITY_METADATA_KEYS)[number];

export function isValidCalendarYmd(
  year: number,
  month: number,
  day: number,
): boolean {
  if (
    !Number.isSafeInteger(year) ||
    !Number.isSafeInteger(month) ||
    !Number.isSafeInteger(day)
  ) {
    return false;
  }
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

export type ParsedVietnamDateTime =
  | Readonly<{
      ok: true;
      canonical: string;
      epochMs: number;
      display: string;
    }>
  | Readonly<{ ok: false }>;

/**
 * Parses a datetime-local value as Vietnam time (UTC+07:00) completely
 * independently of the host machine timezone:
 * - Strictly checks calendar date/time (no Date rollover for Feb 30, etc.).
 * - Missing seconds -> 00; missing fractional seconds -> 000.
 * - 1 or 2 fractional digits are right-padded to 3 digits; >3 digits rejected.
 * - Appends +07:00 before comparison/wire encoding; never extends to end of minute/day.
 */
export function parseVietnamDateTimeLocal(raw: string): ParsedVietnamDateTime {
  const match = DATETIME_LOCAL_PATTERN.exec(raw);
  if (!match) return { ok: false };

  const [, yStr, mStr, dStr, hStr, minStr, secPart, fracPart] = match;
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const hour = Number(hStr);
  const minute = Number(minStr);
  const second = secPart !== undefined ? Number(secPart) : 0;

  if (!isValidCalendarYmd(year, month, day)) return { ok: false };
  if (hour > 23 || minute > 59 || second > 59) return { ok: false };

  const secStr = String(second).padStart(2, "0");
  const msStr = (fracPart ?? "").padEnd(3, "0");
  const ms = Number(msStr);

  const canonical = `${yStr}-${mStr}-${dStr}T${hStr}:${minStr}:${secStr}.${msStr}+07:00`;
  const utcDate = new Date(
    Date.UTC(2000, month - 1, day, hour, minute, second, ms),
  );
  utcDate.setUTCFullYear(year);
  const epochMs = utcDate.getTime() - VIETNAM_UTC_OFFSET_MS;
  if (!Number.isFinite(epochMs)) return { ok: false };

  const display = `${dStr}/${mStr}/${yStr} ${hStr}:${minStr}:${secStr}.${msStr}`;
  return { ok: true, canonical, epochMs, display };
}

/**
 * Formats an ISO timestamp (with explicit Z or ±HH:MM offset) in Vietnam time
 * (UTC+07:00) down to ss.SSS without relying on host machine timezone.
 */
export function formatVietnamTimestampMs(iso: string): string {
  const epochMs = Date.parse(iso);
  if (!Number.isFinite(epochMs)) return vi.admin.workspace.common.emptyValue;
  const vn = new Date(epochMs + VIETNAM_UTC_OFFSET_MS);
  const day = String(vn.getUTCDate()).padStart(2, "0");
  const month = String(vn.getUTCMonth() + 1).padStart(2, "0");
  const year = String(vn.getUTCFullYear()).padStart(4, "0");
  const hour = String(vn.getUTCHours()).padStart(2, "0");
  const minute = String(vn.getUTCMinutes()).padStart(2, "0");
  const second = String(vn.getUTCSeconds()).padStart(2, "0");
  const ms = String(vn.getUTCMilliseconds()).padStart(3, "0");
  return `${day}/${month}/${year} ${hour}:${minute}:${second}.${ms}`;
}

export function getActivityActionLabel(action: AdminActivityAction): string {
  return vi.admin.activityLogs.live.actions[action];
}

export function getActivityTargetTypeLabel(
  targetType: AdminActivityTargetType,
): string {
  return vi.admin.activityLogs.live.targetTypes[targetType];
}

export type ActivityLogMetadataEntry = Readonly<{
  key: ProjectedActivityMetadataKey;
  label: string;
  value: string;
  isNullValue: boolean;
}>;

export type FormattedActivityLogMetadata =
  | Readonly<{ kind: "null"; entries: readonly [] }>
  | Readonly<{ kind: "empty-object"; entries: readonly [] }>
  | Readonly<{ kind: "entries"; entries: readonly ActivityLogMetadataEntry[] }>;

/**
 * Extracts strictly projected metadata fields as safe plain text:
 * - Preserves false and 0 faithfully.
 * - Distinguishes null metadata, empty object {}, explicit null field, and omitted keys.
 * - Ignores any non-projected extra keys; never produces HTML.
 */
export function formatActivityLogMetadata(
  metadata: AdminActivityLogMetadata | null,
): FormattedActivityLogMetadata {
  if (metadata === null) {
    return { kind: "null", entries: [] };
  }
  const t = vi.admin.activityLogs.live.metadata;
  const entries: ActivityLogMetadataEntry[] = [];

  for (const key of PROJECTED_ACTIVITY_METADATA_KEYS) {
    if (!Object.hasOwn(metadata, key)) continue;
    const raw = metadata[key];
    if (raw === undefined) continue;

    let value: string;
    let isNullValue = false;

    switch (key) {
      case "fromVisible":
      case "toVisible":
        value = raw ? t.visibleTrue : t.visibleFalse;
        break;
      case "adminNoteChanged":
        value = raw ? t.booleanTrue : t.booleanFalse;
        break;
      case "ratingCount":
        value = String(raw);
        break;
      case "ratingAvg":
        if (raw === null) {
          value = t.fieldNull;
          isNullValue = true;
        } else {
          value = String(raw);
        }
        break;
      case "changedFields": {
        const list = raw as readonly string[];
        value = list.length === 0 ? t.emptyArray : list.join(", ");
        break;
      }
      case "fromStatus":
      case "toStatus":
      case "targetRole":
      case "initialStatus":
      case "requestId":
        value = String(raw);
        break;
    }

    entries.push({
      key,
      label: t.labels[key],
      value,
      isNullValue,
    });
  }

  if (entries.length === 0) {
    return { kind: "empty-object", entries: [] };
  }
  return { kind: "entries", entries };
}

export type ActivityLogFilterDraft = Readonly<{
  action: "" | AdminActivityAction;
  targetType: "" | AdminActivityTargetType;
  targetId: string;
  adminUserId: string;
  from: string;
  to: string;
  fromBadInput: boolean;
  toBadInput: boolean;
  limit: number;
}>;

export type ActivityLogFilterErrors = Readonly<{
  targetId?: string;
  adminUserId?: string;
  from?: string;
  to?: string;
  range?: string;
  limit?: string;
}>;

export const INITIAL_ACTIVITY_LOG_FILTER_DRAFT: ActivityLogFilterDraft = {
  action: "",
  targetType: "",
  targetId: "",
  adminUserId: "",
  from: "",
  to: "",
  fromBadInput: false,
  toBadInput: false,
  limit: DEFAULT_ACTIVITY_LOG_LIMIT,
};

export const INITIAL_ACTIVITY_LOG_QUERY: AdminActivityLogQuery = {
  limit: DEFAULT_ACTIVITY_LOG_LIMIT,
  offset: 0,
};

export type ActivityLogFilterValidationResult =
  | Readonly<{ ok: true; query: AdminActivityLogQuery; wire: string }>
  | Readonly<{ ok: false; errors: ActivityLogFilterErrors }>;

export function validateActivityLogFilterDraft(
  draft: ActivityLogFilterDraft,
): ActivityLogFilterValidationResult {
  const errCopy = vi.admin.activityLogs.live.filters.errors;
  const errors: {
    targetId?: string;
    adminUserId?: string;
    from?: string;
    to?: string;
    range?: string;
    limit?: string;
  } = {};

  const query: {
    action?: AdminActivityAction;
    targetType?: AdminActivityTargetType;
    targetId?: string;
    adminUserId?: string;
    from?: string;
    to?: string;
    limit: number;
    offset: number;
  } = {
    limit: DEFAULT_ACTIVITY_LOG_LIMIT,
    offset: 0,
  };

  if (draft.action !== "") {
    if (ACTION_SET.has(draft.action)) {
      query.action = draft.action;
    }
  }

  if (draft.targetType !== "") {
    if (TARGET_TYPE_SET.has(draft.targetType)) {
      query.targetType = draft.targetType;
    }
  }

  const trimmedTargetId = draft.targetId.trim();
  if (trimmedTargetId !== "") {
    if (!validId(trimmedTargetId)) {
      errors.targetId = errCopy.invalidTargetId;
    } else {
      query.targetId = trimmedTargetId;
    }
  }

  const trimmedAdminUserId = draft.adminUserId.trim();
  if (trimmedAdminUserId !== "") {
    if (!validId(trimmedAdminUserId)) {
      errors.adminUserId = errCopy.invalidAdminUserId;
    } else {
      query.adminUserId = trimmedAdminUserId;
    }
  }

  let fromEpochMs: number | null = null;
  if (draft.fromBadInput) {
    errors.from = errCopy.invalidFrom;
  } else if (draft.from !== "") {
    const parsedFrom = parseVietnamDateTimeLocal(draft.from);
    if (!parsedFrom.ok) {
      errors.from = errCopy.invalidFrom;
    } else {
      query.from = parsedFrom.canonical;
      fromEpochMs = parsedFrom.epochMs;
    }
  }

  let toEpochMs: number | null = null;
  if (draft.toBadInput) {
    errors.to = errCopy.invalidTo;
  } else if (draft.to !== "") {
    const parsedTo = parseVietnamDateTimeLocal(draft.to);
    if (!parsedTo.ok) {
      errors.to = errCopy.invalidTo;
    } else {
      query.to = parsedTo.canonical;
      toEpochMs = parsedTo.epochMs;
    }
  }

  if (fromEpochMs !== null && toEpochMs !== null && fromEpochMs > toEpochMs) {
    errors.range = errCopy.invalidRange;
  }

  if (
    typeof draft.limit !== "number" ||
    !Number.isSafeInteger(draft.limit) ||
    draft.limit < 1 ||
    draft.limit > ADMIN_ACTIVITY_LOG_MAX_LIMIT
  ) {
    errors.limit = errCopy.invalidLimit;
  } else {
    query.limit = draft.limit;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  const built = buildAdminActivityLogsQueryString(query);
  if (!built.ok) {
    if (built.code === "INVALID_DATE_RANGE") {
      return { ok: false, errors: { range: errCopy.invalidRange } };
    }
    return { ok: false, errors: { range: vi.admin.workspace.errors.INVALID_QUERY } };
  }

  return { ok: true, query, wire: built.wire };
}

export function encodeActivityLogQueryWire(
  query: AdminActivityLogQuery,
): string {
  const built = buildAdminActivityLogsQueryString(query);
  return built.ok ? built.wire : `limit=${DEFAULT_ACTIVITY_LOG_LIMIT}&offset=0`;
}

export type ActivityLogListState = RoleResourceState<
  AdminActivityLogList,
  AdminApiErrorInfo
>;

export type ActivityLogDetailState = RoleResourceState<
  AdminActivityLog,
  AdminApiErrorInfo
>;

export type AdminActivityLogsControllerApi = Readonly<{
  listAdminActivityLogs: (
    query?: AdminActivityLogQuery,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminActivityLogList>;
  getAdminActivityLog: (
    activityLogId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminActivityLog>;
}>;

export type AdminActivityLogsControllerSnapshot = Readonly<{
  boundary: RoleSessionBoundaryDecision;
  forbiddenRoleState: AdminForbiddenRoleState;
  filterDraft: ActivityLogFilterDraft;
  filterErrors: ActivityLogFilterErrors;
  appliedQuery: AdminActivityLogQuery;
  appliedWire: string;
  listState: ActivityLogListState;
  selectedLogId: string | null;
  detailState: ActivityLogDetailState;
  cooldownUntilMs: number;
  cooldownSetAtMs: number;
}>;

export type AdminActivityLogsControllerDeps = Readonly<{
  api: AdminActivityLogsControllerApi;
  runBootstrap: () => Promise<unknown>;
  onInvalidateCache?: () => void;
  now?: () => number;
}>;

export type AdminActivityLogsController = Readonly<{
  getSnapshot: () => AdminActivityLogsControllerSnapshot;
  subscribe: (listener: () => void) => () => void;
  syncBoundary: (sessionSnapshot: RoleSessionSnapshot) => void;
  interruptForHide: () => void;
  updateDraft: (patch: Partial<ActivityLogFilterDraft>) => void;
  clearDateBound: (bound: "from" | "to") => void;
  applyFilters: (
    validityOverride?: Readonly<{
      fromBadInput?: boolean;
      toBadInput?: boolean;
    }>,
  ) => boolean;
  setLimit: (nextLimit: number) => void;
  resetFilters: () => void;
  goToPreviousPage: () => void;
  goToNextPage: () => void;
  goToFirstPage: () => void;
  reloadList: () => Promise<void>;
  recheckAfterForbiddenRole: () => Promise<void>;
  openLog: (logId: string) => void;
  closeLog: () => void;
  retryDetail: () => Promise<void>;
}>;

export function createAdminActivityLogsController(
  deps: AdminActivityLogsControllerDeps,
): AdminActivityLogsController {
  const now = deps.now ?? (() => Date.now());
  const listeners = new Set<() => void>();

  let previousIdentity: string | null = null;
  let boundary: RoleSessionBoundaryDecision = INITIAL_ADMIN_BOUNDARY;
  let forbiddenRoleState: AdminForbiddenRoleState = "none";
  let filterDraft: ActivityLogFilterDraft = INITIAL_ACTIVITY_LOG_FILTER_DRAFT;
  let filterErrors: ActivityLogFilterErrors = {};
  let appliedQuery: AdminActivityLogQuery = INITIAL_ACTIVITY_LOG_QUERY;
  let appliedWire: string = encodeActivityLogQueryWire(
    INITIAL_ACTIVITY_LOG_QUERY,
  );
  let listState: ActivityLogListState = createEmptyRoleResourceState();
  let selectedLogId: string | null = null;
  let detailState: ActivityLogDetailState = createEmptyRoleResourceState();
  let cooldownUntilMs = 0;
  let cooldownSetAtMs = 0;

  let suppressEmitDepth = 0;
  let dirtyDuringSuppress = false;
  let cachedSnapshot: AdminActivityLogsControllerSnapshot = buildSnapshot();

  function buildSnapshot(): AdminActivityLogsControllerSnapshot {
    return {
      boundary,
      forbiddenRoleState,
      filterDraft,
      filterErrors,
      appliedQuery,
      appliedWire,
      listState,
      selectedLogId,
      detailState,
      cooldownUntilMs,
      cooldownSetAtMs,
    };
  }

  function emit() {
    if (suppressEmitDepth > 0) {
      dirtyDuringSuppress = true;
      return;
    }
    cachedSnapshot = buildSnapshot();
    listeners.forEach((listener) => listener());
  }

  function batch(fn: () => void) {
    suppressEmitDepth++;
    try {
      fn();
    } finally {
      suppressEmitDepth--;
      if (suppressEmitDepth === 0 && dirtyDuringSuppress) {
        dirtyDuringSuppress = false;
        emit();
      }
    }
  }

  function isCoolingDown(): boolean {
    return cooldownUntilMs > now();
  }

  function applyCooldown(info: AdminApiErrorInfo) {
    if (info.retryAfterSeconds && info.retryAfterSeconds > 0) {
      const current = now();
      const nextUntil = current + info.retryAfterSeconds * 1000;
      if (nextUntil > cooldownUntilMs) {
        cooldownSetAtMs = current;
        cooldownUntilMs = nextUntil;
      }
    }
  }

  const forbiddenRoleGuard = createAdminForbiddenRoleGuard((next) => {
    forbiddenRoleState = next;
    emit();
  });

  function isEffectiveCanFetch(
    decision: RoleSessionBoundaryDecision = boundary,
  ): boolean {
    return decision.canFetch && forbiddenRoleGuard.getState() === "none";
  }

  function purgeAllPrivateState() {
    selectedLogId = null;
    filterDraft = INITIAL_ACTIVITY_LOG_FILTER_DRAFT;
    filterErrors = {};
    appliedQuery = INITIAL_ACTIVITY_LOG_QUERY;
    appliedWire = encodeActivityLogQueryWire(INITIAL_ACTIVITY_LOG_QUERY);
    cooldownUntilMs = 0;
    cooldownSetAtMs = 0;
    deps.onInvalidateCache?.();
    listLoader.resetPrivate();
    detailLoader.resetPrivate();
  }

  function handleForbiddenRole() {
    const identity = boundary.identity;
    batch(() => {
      purgeAllPrivateState();
    });
    if (identity) {
      void forbiddenRoleGuard.trigger(identity, deps.runBootstrap);
    }
  }

  function handleQueryError(info: AdminApiErrorInfo) {
    applyCooldown(info);
    if (info.code === "FORBIDDEN_ROLE") {
      handleForbiddenRole();
    }
  }

  function parseWireToQuery(wire: string): AdminActivityLogQuery {
    const params = new URLSearchParams(wire);
    const out: {
      action?: AdminActivityAction;
      targetType?: AdminActivityTargetType;
      targetId?: string;
      adminUserId?: string;
      from?: string;
      to?: string;
      limit?: number;
      offset?: number;
    } = {};
    const action = params.get("action");
    if (action && ACTION_SET.has(action)) {
      out.action = action as AdminActivityAction;
    }
    const targetType = params.get("targetType");
    if (targetType && TARGET_TYPE_SET.has(targetType)) {
      out.targetType = targetType as AdminActivityTargetType;
    }
    const targetId = params.get("targetId");
    if (targetId) out.targetId = targetId;
    const adminUserId = params.get("adminUserId");
    if (adminUserId) out.adminUserId = adminUserId;
    const from = params.get("from");
    if (from) out.from = from;
    const to = params.get("to");
    if (to) out.to = to;
    const limit = params.get("limit");
    if (limit !== null) out.limit = Number(limit);
    const offset = params.get("offset");
    if (offset !== null) out.offset = Number(offset);
    return out;
  }

  const listLoader = createRoleResourceLoader<
    AdminActivityLogList,
    AdminApiErrorInfo
  >({
    fetchResource: (targetWire, { signal }) =>
      deps.api.listAdminActivityLogs(parseWireToQuery(targetWire), { signal }),
    classifyError: (err) => classifyAdminError(err, "list-activity-logs"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    onStateChange: (next) => {
      listState = next;
      emit();
    },
    onErrorInfo: handleQueryError,
  });

  const detailLoader = createRoleResourceLoader<
    AdminActivityLog,
    AdminApiErrorInfo
  >({
    fetchResource: (logId, { signal }) =>
      deps.api.getAdminActivityLog(logId, { signal }),
    classifyError: (err) => classifyAdminError(err, "get-activity-log"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    isNotFound: (info) => info.code === "ACTIVITY_LOG_NOT_FOUND",
    onStateChange: (next) => {
      detailState = next;
      emit();
    },
    onErrorInfo: handleQueryError,
  });

  function syncLoaders(decision: RoleSessionBoundaryDecision) {
    const effective = {
      identity: decision.identity,
      canFetch: isEffectiveCanFetch(decision),
      resetPrivateState: decision.resetPrivateState,
    };
    listLoader.syncBoundary({
      decision: effective,
      targetKey: appliedWire,
      autoLoadWhenIdle: true,
    });
    detailLoader.syncBoundary({
      decision: effective,
      targetKey: selectedLogId,
      autoLoadWhenIdle: false,
    });
  }

  function syncBoundary(sessionSnapshot: RoleSessionSnapshot) {
    const decision = evaluateRoleSessionBoundary(
      "ADMIN",
      previousIdentity,
      sessionSnapshot,
    );
    batch(() => {
      previousIdentity = decision.identity;
      boundary = decision;
      forbiddenRoleGuard.syncBoundary(decision);

      if (decision.resetPrivateState) {
        purgeAllPrivateState();
        syncLoaders({ ...decision, resetPrivateState: false });
        emit();
        return;
      }

      syncLoaders(decision);
      emit();
    });
  }

  function interruptForHide() {
    batch(() => {
      listLoader.interruptForHide();
      detailLoader.interruptForHide();
      emit();
    });
  }

  function updateDraft(patch: Partial<ActivityLogFilterDraft>) {
    filterDraft = { ...filterDraft, ...patch };
    if (Object.keys(filterErrors).length > 0) {
      filterErrors = {};
    }
    emit();
  }

  function clearDateBound(bound: "from" | "to") {
    if (bound === "from") {
      filterDraft = { ...filterDraft, from: "", fromBadInput: false };
    } else {
      filterDraft = { ...filterDraft, to: "", toBadInput: false };
    }
    if (Object.keys(filterErrors).length > 0) {
      filterErrors = {};
    }
    emit();
  }

  function commitQuery(nextQuery: AdminActivityLogQuery) {
    const nextWire = encodeActivityLogQueryWire(nextQuery);
    batch(() => {
      appliedQuery = nextQuery;
      appliedWire = nextWire;
      syncLoaders(boundary);
      emit();
    });
  }

  function applyFilters(
    validityOverride?: Readonly<{
      fromBadInput?: boolean;
      toBadInput?: boolean;
    }>,
  ): boolean {
    const effectiveDraft: ActivityLogFilterDraft = {
      ...filterDraft,
      fromBadInput: validityOverride?.fromBadInput ?? filterDraft.fromBadInput,
      toBadInput: validityOverride?.toBadInput ?? filterDraft.toBadInput,
    };
    const result = validateActivityLogFilterDraft(effectiveDraft);
    if (!result.ok) {
      filterDraft = effectiveDraft;
      filterErrors = result.errors;
      emit();
      return false;
    }

    batch(() => {
      filterDraft = effectiveDraft;
      filterErrors = {};
      const nextQuery: AdminActivityLogQuery = { ...result.query, offset: 0 };
      const nextWire = encodeActivityLogQueryWire(nextQuery);
      const changed = nextWire !== appliedWire;
      appliedQuery = nextQuery;
      appliedWire = nextWire;
      if (changed) {
        syncLoaders(boundary);
      } else if (isEffectiveCanFetch() && boundary.identity && !isCoolingDown()) {
        void listLoader.load(appliedWire, boundary.identity);
      }
      emit();
    });
    return true;
  }

  function setLimit(nextLimit: number) {
    if (
      !Number.isSafeInteger(nextLimit) ||
      nextLimit < 1 ||
      nextLimit > ADMIN_ACTIVITY_LOG_MAX_LIMIT
    ) {
      filterErrors = {
        ...filterErrors,
        limit: vi.admin.activityLogs.live.filters.errors.invalidLimit,
      };
      emit();
      return;
    }
    batch(() => {
      filterDraft = { ...filterDraft, limit: nextLimit };
      const nextQuery: AdminActivityLogQuery = {
        ...appliedQuery,
        limit: nextLimit,
        offset: 0,
      };
      commitQuery(nextQuery);
    });
  }

  function resetFilters() {
    batch(() => {
      filterDraft = INITIAL_ACTIVITY_LOG_FILTER_DRAFT;
      filterErrors = {};
      const nextWire = encodeActivityLogQueryWire(INITIAL_ACTIVITY_LOG_QUERY);
      const changed = nextWire !== appliedWire;
      appliedQuery = INITIAL_ACTIVITY_LOG_QUERY;
      appliedWire = nextWire;
      if (changed) {
        syncLoaders(boundary);
      } else if (isEffectiveCanFetch() && boundary.identity && !isCoolingDown()) {
        void listLoader.load(appliedWire, boundary.identity);
      }
      emit();
    });
  }

  function goToPreviousPage() {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    const currentOffset = appliedQuery.offset ?? 0;
    const currentLimit = appliedQuery.limit ?? DEFAULT_ACTIVITY_LOG_LIMIT;
    if (currentOffset <= 0) return;
    commitQuery({
      ...appliedQuery,
      limit: currentLimit,
      offset: Math.max(0, currentOffset - currentLimit),
    });
  }

  function goToNextPage() {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    if (listState.status !== "ready" || !listState.data) return;
    const { items, pagination } = listState.data;
    if (items.length === 0) return;
    const currentOffset = appliedQuery.offset ?? pagination.offset;
    const currentLimit = appliedQuery.limit ?? pagination.limit;
    if (currentOffset + items.length >= pagination.total) return;
    commitQuery({
      ...appliedQuery,
      limit: currentLimit,
      offset: currentOffset + currentLimit,
    });
  }

  function goToFirstPage() {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    const currentOffset = appliedQuery.offset ?? 0;
    if (currentOffset === 0) return;
    commitQuery({
      ...appliedQuery,
      offset: 0,
    });
  }

  async function reloadList() {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    await listLoader.load(appliedWire, boundary.identity);
  }

  async function recheckAfterForbiddenRole() {
    if (!boundary.canFetch || !boundary.identity || isCoolingDown()) return;
    batch(() => {
      forbiddenRoleGuard.resetForManualRetry();
      syncLoaders(boundary);
    });
  }

  function openLog(logId: string) {
    if (!isEffectiveCanFetch() || !boundary.identity) return;
    const activeIdentity = boundary.identity;
    batch(() => {
      selectedLogId = logId;
      void detailLoader.selectAndLoad(activeIdentity, logId);
      emit();
    });
  }

  function closeLog() {
    batch(() => {
      selectedLogId = null;
      detailLoader.clearTarget();
      emit();
    });
  }

  async function retryDetail() {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedLogId ||
      isCoolingDown()
    ) {
      return;
    }
    await detailLoader.selectAndLoad(boundary.identity, selectedLogId);
  }

  return {
    getSnapshot: () => cachedSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    syncBoundary,
    interruptForHide,
    updateDraft,
    clearDateBound,
    applyFilters,
    setLimit,
    resetFilters,
    goToPreviousPage,
    goToNextPage,
    goToFirstPage,
    reloadList,
    recheckAfterForbiddenRole,
    openLog,
    closeLog,
    retryDetail,
  };
}
