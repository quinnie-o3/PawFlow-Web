import { formatMessage, vi } from "../../lib/locale";
import { matchesSearch, normalizeSearch } from "../../lib/search";
import { isRequestCancelled } from "../../lib/api/errors";
import {
  clearPendingUncertain,
  createEmptyPendingUncertainMap,
  createEmptyRoleResourceState,
  createMutationSubmissionCoordinator,
  createRoleResourceLoader,
  evaluateRoleSessionBoundary,
  getPendingUncertain,
  recordPendingUncertain,
  syncPendingUncertainWithBoundary,
  type PendingUncertainEntry,
  type PendingUncertainMap,
  type RoleResourceState,
  type RoleSessionBoundaryDecision,
  type RoleSessionSnapshot,
} from "../../lib/auth/roleBoundary";
import {
  ADMIN_PET_TYPE_MAX_NAME,
  ADMIN_SERVICE_CATEGORY_MAX_NAME,
  classifyAdminError,
  countAdminMasterDataNameChars,
  getAdminErrorMessage,
  normalizeAdminMasterDataName,
  normalizeAdminOptionalText,
  reconcileAdminStatusMutation,
  reconcileMasterDataCreate,
  reconcileMasterDataUpdate,
  validatePetTypeInput,
  validateServiceCategoryInput,
  type AdminApiErrorCode,
  type AdminApiErrorInfo,
  type AdminMasterDataQuery,
  type AdminMasterDataStatus,
  type AdminMasterDataUpdateReconcileOutcome,
  type AdminPetType,
  type AdminServiceCategory,
  type AdminStatusMutationReconcileOutcome,
  type AdminWorkspaceOperation,
  type CreateAdminPetTypeInput,
  type CreateAdminServiceCategoryInput,
  type UpdateAdminPetTypeInput,
  type UpdateAdminServiceCategoryInput,
} from "../admin-workspace/liveApi";
import {
  createAbortedAdminMutationError,
  createAdminForbiddenRoleGuard,
  INITIAL_ADMIN_BOUNDARY,
  type AdminForbiddenRoleState,
} from "../admin-workspace/adminLiveCommon";
import type { AdminTone } from "../admin-workspace/types";

export type MasterDataKind = "service-category" | "pet-type";
export type MasterDataStatusFilter = "all" | AdminMasterDataStatus;
export type MasterDataStatusAction = "activate" | "deactivate";

export const MASTER_DATA_KINDS: readonly MasterDataKind[] = [
  "service-category",
  "pet-type",
] as const;

export const MASTER_DATA_STATUS_ORDER: readonly AdminMasterDataStatus[] = [
  "ACTIVE",
  "INACTIVE",
] as const;

export const ADMIN_MASTER_DATA_STATUS_META: Readonly<
  Record<AdminMasterDataStatus, Readonly<{ label: string; tone: AdminTone }>>
> = {
  ACTIVE: {
    label: vi.admin.categories.live.statuses.ACTIVE,
    tone: "success",
  },
  INACTIVE: {
    label: vi.admin.categories.live.statuses.INACTIVE,
    tone: "warning",
  },
};

export function masterDataKindLabel(kind: MasterDataKind): string {
  return kind === "service-category"
    ? vi.admin.categories.live.kinds.serviceCategory
    : vi.admin.categories.live.kinds.petType;
}

export function masterDataRecordKey(kind: MasterDataKind, id: string): string {
  return `${kind}:${id}`;
}

export function getMasterDataMaxName(kind: MasterDataKind): number {
  return kind === "service-category"
    ? ADMIN_SERVICE_CATEGORY_MAX_NAME
    : ADMIN_PET_TYPE_MAX_NAME;
}

export type MasterDataNameValidation =
  | Readonly<{
      valid: true;
      trimmed: string;
      count: number;
      max: number;
      message: null;
    }>
  | Readonly<{
      valid: false;
      reason: "empty" | "too-long";
      trimmed: string;
      count: number;
      max: number;
      message: string;
    }>;

export function validateMasterDataNameDraft(
  kind: MasterDataKind,
  rawName: string,
): MasterDataNameValidation {
  const max = getMasterDataMaxName(kind);
  const trimmed = normalizeAdminMasterDataName(rawName);
  const count = countAdminMasterDataNameChars(trimmed);
  if (count < 1) {
    return {
      valid: false,
      reason: "empty",
      trimmed,
      count,
      max,
      message: vi.admin.categories.live.form.nameRequired,
    };
  }
  if (count > max) {
    return {
      valid: false,
      reason: "too-long",
      trimmed,
      count,
      max,
      message: formatMessage(vi.admin.categories.live.form.nameTooLong, {
        max,
      }),
    };
  }
  return { valid: true, trimmed, count, max, message: null };
}

export type ServiceCategoryCreateBuildResult =
  | Readonly<{ ok: true; payload: CreateAdminServiceCategoryInput }>
  | Readonly<{ ok: false; message: string }>;

/**
 * Builds POST /admin/service-categories payload:
 * - Never includes status (server assigns ACTIVE).
 * - Omits description when blank after trim; sends trimmed description when non-empty.
 */
export function buildServiceCategoryCreatePayload(
  rawName: string,
  rawDescription: string,
): ServiceCategoryCreateBuildResult {
  const nameCheck = validateMasterDataNameDraft("service-category", rawName);
  if (!nameCheck.valid) {
    return { ok: false, message: nameCheck.message };
  }
  const normalizedDescription = normalizeAdminOptionalText(rawDescription);
  const candidateInput: CreateAdminServiceCategoryInput =
    normalizedDescription === null
      ? { name: nameCheck.trimmed }
      : { name: nameCheck.trimmed, description: normalizedDescription };
  const validated = validateServiceCategoryInput(candidateInput, "create");
  if (!validated.ok) {
    return { ok: false, message: nameCheck.message ?? vi.admin.workspace.errors.INVALID_INPUT };
  }
  return { ok: true, payload: candidateInput };
}

export type PetTypeCreateBuildResult =
  | Readonly<{ ok: true; payload: CreateAdminPetTypeInput }>
  | Readonly<{ ok: false; message: string }>;

/** Builds POST /admin/pet-types payload (never includes description or status). */
export function buildPetTypeCreatePayload(
  rawName: string,
): PetTypeCreateBuildResult {
  const nameCheck = validateMasterDataNameDraft("pet-type", rawName);
  if (!nameCheck.valid) {
    return { ok: false, message: nameCheck.message };
  }
  const candidateInput: CreateAdminPetTypeInput = { name: nameCheck.trimmed };
  const validated = validatePetTypeInput(candidateInput, "create");
  if (!validated.ok) {
    return { ok: false, message: vi.admin.workspace.errors.INVALID_INPUT };
  }
  return { ok: true, payload: candidateInput };
}

export type ServiceCategoryUpdateBuildResult =
  | Readonly<{ ok: true; payload: UpdateAdminServiceCategoryInput }>
  | Readonly<{ ok: false; reason: "invalid" | "no-changes"; message: string }>;

/**
 * Builds minimal PATCH /admin/service-categories/:id payload:
 * - Distinguishes omitted description (unchanged) from explicit description: null (cleared).
 * - Returns no-changes when neither name nor description changed so caller never sends empty PATCH.
 */
export function buildServiceCategoryUpdatePayload(
  current: Pick<AdminServiceCategory, "name" | "description">,
  rawName: string,
  rawDescription: string,
): ServiceCategoryUpdateBuildResult {
  const nameCheck = validateMasterDataNameDraft("service-category", rawName);
  if (!nameCheck.valid) {
    return { ok: false, reason: "invalid", message: nameCheck.message };
  }
  const nextDescription = normalizeAdminOptionalText(rawDescription);
  const nameChanged = nameCheck.trimmed !== current.name;
  const descriptionChanged = nextDescription !== current.description;

  if (!nameChanged && !descriptionChanged) {
    return {
      ok: false,
      reason: "no-changes",
      message: vi.admin.categories.live.form.noChanges,
    };
  }

  const payload: { name?: string; description?: string | null } = {};
  if (nameChanged) payload.name = nameCheck.trimmed;
  if (descriptionChanged) payload.description = nextDescription;

  const validated = validateServiceCategoryInput(payload, "update");
  if (!validated.ok) {
    return {
      ok: false,
      reason: "invalid",
      message: vi.admin.workspace.errors.INVALID_INPUT,
    };
  }
  return { ok: true, payload };
}

export type PetTypeUpdateBuildResult =
  | Readonly<{ ok: true; payload: UpdateAdminPetTypeInput }>
  | Readonly<{ ok: false; reason: "invalid" | "no-changes"; message: string }>;

/**
 * Builds minimal PATCH /admin/pet-types/:id payload:
 * - Never includes description.
 * - Returns no-changes when trimmed name equals current.name so caller never sends PATCH.
 */
export function buildPetTypeUpdatePayload(
  current: Pick<AdminPetType, "name">,
  rawName: string,
): PetTypeUpdateBuildResult {
  const nameCheck = validateMasterDataNameDraft("pet-type", rawName);
  if (!nameCheck.valid) {
    return { ok: false, reason: "invalid", message: nameCheck.message };
  }
  if (nameCheck.trimmed === current.name) {
    return {
      ok: false,
      reason: "no-changes",
      message: vi.admin.categories.live.form.noChanges,
    };
  }
  const payload: UpdateAdminPetTypeInput = { name: nameCheck.trimmed };
  const validated = validatePetTypeInput(payload, "update");
  if (!validated.ok) {
    return {
      ok: false,
      reason: "invalid",
      message: vi.admin.workspace.errors.INVALID_INPUT,
    };
  }
  return { ok: true, payload };
}

export type MasterDataStatusActionOption = Readonly<{
  action: MasterDataStatusAction;
  fromStatus: AdminMasterDataStatus;
  targetStatus: AdminMasterDataStatus;
  label: string;
  confirmText: string;
  tone: "primary" | "danger";
}>;

export function getMasterDataStatusActionOption(
  status: AdminMasterDataStatus,
): MasterDataStatusActionOption {
  const actions = vi.admin.categories.live.actions;
  if (status === "ACTIVE") {
    return {
      action: "deactivate",
      fromStatus: "ACTIVE",
      targetStatus: "INACTIVE",
      label: actions.deactivate,
      confirmText: actions.confirmDeactivate,
      tone: "danger",
    };
  }
  return {
    action: "activate",
    fromStatus: "INACTIVE",
    targetStatus: "ACTIVE",
    label: actions.activate,
    confirmText: actions.confirmActivate,
    tone: "primary",
  };
}

export function filterAdminServiceCategories(
  items: readonly AdminServiceCategory[],
  query: string,
): AdminServiceCategory[] {
  const normalized = normalizeSearch(query);
  if (!normalized) return [...items];
  return items.filter((item) =>
    matchesSearch(normalized, [
      item.id,
      `#${item.id}`,
      item.name,
      item.description ?? "",
    ]),
  );
}

export function filterAdminPetTypes(
  items: readonly AdminPetType[],
  query: string,
): AdminPetType[] {
  const normalized = normalizeSearch(query);
  if (!normalized) return [...items];
  return items.filter((item) =>
    matchesSearch(normalized, [item.id, `#${item.id}`, item.name]),
  );
}

export function isDuplicateMasterDataError(code: AdminApiErrorCode): boolean {
  return (
    code === "SERVICE_CATEGORY_NAME_DUPLICATE" ||
    code === "PET_TYPE_NAME_DUPLICATE"
  );
}

export function isStatusConflictMasterDataError(
  code: AdminApiErrorCode,
): boolean {
  return (
    code === "SERVICE_CATEGORY_NOT_ACTIVE" ||
    code === "SERVICE_CATEGORY_NOT_INACTIVE" ||
    code === "PET_TYPE_NOT_ACTIVE" ||
    code === "PET_TYPE_NOT_INACTIVE" ||
    code === "CONFLICT"
  );
}

export function isNotFoundMasterDataError(
  kind: MasterDataKind,
  code: AdminApiErrorCode,
): boolean {
  return kind === "service-category"
    ? code === "SERVICE_CATEGORY_NOT_FOUND"
    : code === "PET_TYPE_NOT_FOUND";
}

export type MasterDataDetailRecord =
  | Readonly<{ kind: "service-category"; item: AdminServiceCategory }>
  | Readonly<{ kind: "pet-type"; item: AdminPetType }>;

export type ServiceCategoryListState = RoleResourceState<
  readonly AdminServiceCategory[],
  AdminApiErrorInfo
>;

export type PetTypeListState = RoleResourceState<
  readonly AdminPetType[],
  AdminApiErrorInfo
>;

export type MasterDataDetailState = RoleResourceState<
  MasterDataDetailRecord,
  AdminApiErrorInfo
>;

export type MasterDataRecordPendingMetadata = Readonly<
  | {
      kind: MasterDataKind;
      id: string;
      displayName: string;
      operationType: "update";
      submittedPayload: Readonly<{
        name?: string;
        description?: string | null;
      }>;
      sourceSnapshot: Readonly<{
        name: string;
        description?: string | null;
      }>;
    }
  | {
      kind: MasterDataKind;
      id: string;
      displayName: string;
      operationType: "status";
      statusAction: MasterDataStatusAction;
      fromStatus: AdminMasterDataStatus;
      targetStatus: AdminMasterDataStatus;
    }
>;

export type MasterDataRecordPendingEntry = PendingUncertainEntry<
  MasterDataRecordPendingMetadata,
  AdminApiErrorInfo
>;

export type MasterDataRecordObservation = Readonly<{
  outcome:
    | AdminMasterDataUpdateReconcileOutcome
    | AdminStatusMutationReconcileOutcome;
  observedRecord: MasterDataDetailRecord | null;
  observedAtMs: number;
}>;

export type MasterDataCandidateObservation = Readonly<{
  id: string;
  name: string;
  descriptionMatches: boolean | null;
  observedAtMs: number;
}>;

export type PendingMasterDataCreateEntry = Readonly<{
  kind: MasterDataKind;
  identity: string;
  attemptId: number;
  payload: Readonly<{ name: string; description?: string | null }>;
  preSubmitIds: ReadonlySet<string>;
  candidateIds: ReadonlySet<string>;
  observedCandidates: Readonly<Record<string, MasterDataCandidateObservation>>;
  error: AdminApiErrorInfo;
  lastReconcileOutcome: "candidate-observed" | "no-candidate-observed" | null;
  recordedAtMs: number;
}>;

export type MasterDataRecordLockReason =
  | "pending-record-uncertain"
  | "pending-create-candidate";

export type MasterDataCreateDraftPhase =
  | "idle"
  | "preparing"
  | "submitting"
  | "unknown"
  | "reconciling";

export type MasterDataCreateDraftState = Readonly<{
  identity: string | null;
  open: boolean;
  name: string;
  description: string;
  phase: MasterDataCreateDraftPhase;
  validationError: string | null;
  error: AdminApiErrorInfo | null;
  reconcileError: AdminApiErrorInfo | null;
}>;

export type MasterDataRecordDraftPhase =
  | "idle"
  | "editing"
  | "submitting-update"
  | "confirming-status"
  | "submitting-status"
  | "unknown"
  | "reconciling";

export type MasterDataRecordDraftState = Readonly<{
  identity: string | null;
  recordId: string | null;
  phase: MasterDataRecordDraftPhase;
  name: string;
  description: string;
  statusAction: MasterDataStatusAction | null;
  validationError: string | null;
  error: AdminApiErrorInfo | null;
  reconcileError: AdminApiErrorInfo | null;
}>;

export type MasterDataFeedback = Readonly<{
  tone: "success" | "warning" | "error";
  message: string;
}>;

export const EMPTY_CREATE_DRAFT: MasterDataCreateDraftState = {
  identity: null,
  open: false,
  name: "",
  description: "",
  phase: "idle",
  validationError: null,
  error: null,
  reconcileError: null,
};

export const EMPTY_RECORD_DRAFT: MasterDataRecordDraftState = {
  identity: null,
  recordId: null,
  phase: "idle",
  name: "",
  description: "",
  statusAction: null,
  validationError: null,
  error: null,
  reconcileError: null,
};

export type AdminCategoriesControllerApi = Readonly<{
  listAdminServiceCategories: (
    query?: AdminMasterDataQuery,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminServiceCategory[]>;
  getAdminServiceCategory: (
    categoryId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminServiceCategory>;
  createAdminServiceCategory: (
    input: CreateAdminServiceCategoryInput,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminServiceCategory>;
  updateAdminServiceCategory: (
    categoryId: string,
    input: UpdateAdminServiceCategoryInput,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminServiceCategory>;
  activateAdminServiceCategory: (
    categoryId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminServiceCategory>;
  deactivateAdminServiceCategory: (
    categoryId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminServiceCategory>;
  listAdminPetTypes: (
    query?: AdminMasterDataQuery,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminPetType[]>;
  getAdminPetType: (
    petTypeId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminPetType>;
  createAdminPetType: (
    input: CreateAdminPetTypeInput,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminPetType>;
  updateAdminPetType: (
    petTypeId: string,
    input: UpdateAdminPetTypeInput,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminPetType>;
  activateAdminPetType: (
    petTypeId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminPetType>;
  deactivateAdminPetType: (
    petTypeId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<AdminPetType>;
}>;

export type AdminCategoriesControllerSnapshot = Readonly<{
  boundary: RoleSessionBoundaryDecision;
  forbiddenRoleState: AdminForbiddenRoleState;
  statusFilters: Readonly<Record<MasterDataKind, MasterDataStatusFilter>>;
  serviceCategoriesState: ServiceCategoryListState;
  petTypesState: PetTypeListState;
  selectedTarget: Readonly<{ kind: MasterDataKind; id: string }> | null;
  detailState: MasterDataDetailState;
  activeCreateDialogKind: MasterDataKind | null;
  createDrafts: Readonly<Record<MasterDataKind, MasterDataCreateDraftState>>;
  recordDrafts: Readonly<Record<MasterDataKind, MasterDataRecordDraftState>>;
  pendingRecordUncertain: PendingUncertainMap<
    MasterDataRecordPendingMetadata,
    AdminApiErrorInfo
  >;
  recordObservations: Readonly<Record<string, MasterDataRecordObservation>>;
  pendingCreates: Readonly<
    Record<MasterDataKind, PendingMasterDataCreateEntry | null>
  >;
  feedback: MasterDataFeedback | null;
  cooldownUntilMs: number;
  cooldownSetAtMs: number;
}>;

export type AdminCategoriesControllerDeps = Readonly<{
  api: AdminCategoriesControllerApi;
  runBootstrap: () => Promise<unknown>;
  onInvalidateCache?: (kind?: MasterDataKind, id?: string) => void;
  getLiveSessionSnapshot?: () => RoleSessionSnapshot;
  now?: () => number;
}>;

export type AdminCategoriesController = Readonly<{
  getSnapshot: () => AdminCategoriesControllerSnapshot;
  subscribe: (listener: () => void) => () => void;
  syncBoundary: (sessionSnapshot: RoleSessionSnapshot) => void;
  interruptForHide: () => void;
  setStatusFilter: (kind: MasterDataKind, next: MasterDataStatusFilter) => void;
  reloadList: (kind: MasterDataKind) => Promise<void>;
  reloadAll: () => Promise<void>;
  recheckAfterForbiddenRole: () => Promise<void>;
  getRecordWriteLock: (
    kind: MasterDataKind,
    id: string,
  ) => MasterDataRecordLockReason | null;
  openCreateDialog: (kind: MasterDataKind) => void;
  closeCreateDialog: () => void;
  updateCreateDraftField: (
    kind: MasterDataKind,
    field: "name" | "description",
    value: string,
  ) => void;
  submitCreate: (kind: MasterDataKind) => Promise<void>;
  reconcileCreateUnknown: (kind: MasterDataKind) => Promise<void>;
  openRecord: (kind: MasterDataKind, id: string) => void;
  closeRecord: () => void;
  retryDetail: () => Promise<void>;
  beginEdit: (kind: MasterDataKind, id: string) => void;
  updateEditDraftField: (
    kind: MasterDataKind,
    field: "name" | "description",
    value: string,
  ) => void;
  cancelRecordDraft: (kind: MasterDataKind) => void;
  submitUpdate: (kind: MasterDataKind, id: string) => Promise<void>;
  beginStatusAction: (
    kind: MasterDataKind,
    id: string,
    action: MasterDataStatusAction,
  ) => void;
  submitStatusAction: (
    kind: MasterDataKind,
    id: string,
    action: MasterDataStatusAction,
  ) => Promise<void>;
  reconcileRecordUnknown: (kind: MasterDataKind, id: string) => Promise<void>;
}>;

function encodeDetailKey(kind: MasterDataKind, id: string): string {
  return masterDataRecordKey(kind, id);
}

function decodeDetailKey(
  key: string,
): Readonly<{ kind: MasterDataKind; id: string }> | null {
  const sep = key.indexOf(":");
  if (sep <= 0) return null;
  const kind = key.slice(0, sep);
  const id = key.slice(sep + 1);
  if ((kind !== "service-category" && kind !== "pet-type") || !id) {
    return null;
  }
  return { kind, id };
}

function createOperationForKind(kind: MasterDataKind): AdminWorkspaceOperation {
  return kind === "service-category"
    ? "create-service-category"
    : "create-pet-type";
}

function listOperationForKind(kind: MasterDataKind): AdminWorkspaceOperation {
  return kind === "service-category"
    ? "list-service-categories"
    : "list-pet-types";
}

function getOperationForKind(kind: MasterDataKind): AdminWorkspaceOperation {
  return kind === "service-category" ? "get-service-category" : "get-pet-type";
}

function updateOperationForKind(kind: MasterDataKind): AdminWorkspaceOperation {
  return kind === "service-category"
    ? "update-service-category"
    : "update-pet-type";
}

function statusOperationForKind(
  kind: MasterDataKind,
  action: MasterDataStatusAction,
): AdminWorkspaceOperation {
  if (kind === "service-category") {
    return action === "activate"
      ? "activate-service-category"
      : "deactivate-service-category";
  }
  return action === "activate" ? "activate-pet-type" : "deactivate-pet-type";
}

function draftFromPendingRecordEntry(
  entry: MasterDataRecordPendingEntry,
): MasterDataRecordDraftState {
  return {
    identity: entry.identity,
    recordId: entry.metadata.id,
    phase: "unknown",
    name:
      entry.metadata.operationType === "update"
        ? (entry.metadata.submittedPayload.name ??
          entry.metadata.sourceSnapshot.name)
        : "",
    description:
      entry.metadata.operationType === "update"
        ? (entry.metadata.submittedPayload.description ??
          entry.metadata.sourceSnapshot.description ??
          "")
        : "",
    statusAction:
      entry.metadata.operationType === "status"
        ? entry.metadata.statusAction
        : null,
    validationError: null,
    error: entry.error,
    reconcileError: null,
  };
}

function createDraftFromPendingCreate(
  entry: PendingMasterDataCreateEntry,
  open: boolean,
): MasterDataCreateDraftState {
  return {
    identity: entry.identity,
    open,
    name: entry.payload.name,
    description: entry.payload.description ?? "",
    phase: "unknown",
    validationError: null,
    error: entry.error,
    reconcileError: null,
  };
}

type InFlightCreateMetadata = Readonly<{
  kind: MasterDataKind;
  attemptId: number;
  identity: string;
  payload: Readonly<{ name: string; description?: string | null }>;
  preSubmitIds: ReadonlySet<string>;
}>;

type ObservedMasterDataItem = Readonly<{
  id: string;
  name: string;
  description?: string | null;
}>;

function absorbCandidatesIntoEntry(
  entry: PendingMasterDataCreateEntry,
  items: readonly ObservedMasterDataItem[],
  nowMs: number,
): Readonly<{
  entry: PendingMasterDataCreateEntry;
  addedIds: readonly string[];
  reconcileResult: ReturnType<
    typeof reconcileMasterDataCreate<ObservedMasterDataItem>
  >;
}> {
  const submittedDescription =
    entry.kind === "service-category"
      ? (entry.payload.description ?? null)
      : undefined;
  const result = reconcileMasterDataCreate(
    items,
    entry.preSubmitIds,
    entry.payload.name,
    submittedDescription,
  );
  if (result.outcome !== "candidate-observed") {
    return { entry, addedIds: [], reconcileResult: result };
  }

  let nextCandidateIds: Set<string> | null = null;
  let nextObserved: Record<string, MasterDataCandidateObservation> | null =
    null;
  const addedIds: string[] = [];

  for (const candidate of result.candidates) {
    const descMatches =
      entry.kind === "service-category"
        ? normalizeAdminOptionalText(candidate.description) ===
          normalizeAdminOptionalText(submittedDescription)
        : null;
    if (!entry.candidateIds.has(candidate.id)) {
      if (!nextCandidateIds) nextCandidateIds = new Set(entry.candidateIds);
      nextCandidateIds.add(candidate.id);
      addedIds.push(candidate.id);
    }
    const existingObs = Object.hasOwn(entry.observedCandidates, candidate.id)
      ? entry.observedCandidates[candidate.id]
      : null;
    if (
      !existingObs ||
      existingObs.name !== candidate.name ||
      existingObs.descriptionMatches !== descMatches
    ) {
      if (!nextObserved) nextObserved = { ...entry.observedCandidates };
      nextObserved[candidate.id] = {
        id: candidate.id,
        name: candidate.name,
        descriptionMatches: descMatches,
        observedAtMs: nowMs,
      };
    }
  }

  if (!nextCandidateIds && !nextObserved) {
    return { entry, addedIds, reconcileResult: result };
  }

  return {
    entry: {
      ...entry,
      candidateIds: nextCandidateIds ?? entry.candidateIds,
      observedCandidates: nextObserved ?? entry.observedCandidates,
    },
    addedIds,
    reconcileResult: result,
  };
}

/**
 * Stateful live coordinator for /admin/categories (Service Categories + Pet Types):
 * - Separate lists, filters, create drafts, and single POST slots per kind.
 * - Pre-submit unfiltered ID snapshot before POST (prep GET failures/superseded block POST).
 * - Observation-only uncertain recovery for POST/PATCH/activate/deactivate; never auto-retries
 *   or unlocks based on GET.
 * - Accumulates candidate IDs before publishing list/detail/recovery snapshots and enforces
 *   centralized write locks on every controller mutation entry point.
 */
export function createAdminCategoriesController(
  deps: AdminCategoriesControllerDeps,
): AdminCategoriesController {
  const now = deps.now ?? (() => Date.now());
  const listeners = new Set<() => void>();

  let previousIdentity: string | null = null;
  let boundary: RoleSessionBoundaryDecision = INITIAL_ADMIN_BOUNDARY;
  let forbiddenRoleState: AdminForbiddenRoleState = "none";

  let statusFilters: Record<MasterDataKind, MasterDataStatusFilter> = {
    "service-category": "all",
    "pet-type": "all",
  };
  let serviceCategoriesState: ServiceCategoryListState =
    createEmptyRoleResourceState();
  let petTypesState: PetTypeListState = createEmptyRoleResourceState();
  let selectedTarget: Readonly<{ kind: MasterDataKind; id: string }> | null =
    null;
  let detailState: MasterDataDetailState = createEmptyRoleResourceState();

  let activeCreateDialogKind: MasterDataKind | null = null;
  let createDrafts: Record<MasterDataKind, MasterDataCreateDraftState> = {
    "service-category": EMPTY_CREATE_DRAFT,
    "pet-type": EMPTY_CREATE_DRAFT,
  };
  let recordDrafts: Record<MasterDataKind, MasterDataRecordDraftState> = {
    "service-category": EMPTY_RECORD_DRAFT,
    "pet-type": EMPTY_RECORD_DRAFT,
  };

  let pendingRecordUncertain: PendingUncertainMap<
    MasterDataRecordPendingMetadata,
    AdminApiErrorInfo
  > = createEmptyPendingUncertainMap();
  let recordObservations: Record<string, MasterDataRecordObservation> = {};
  let pendingCreates: Record<
    MasterDataKind,
    PendingMasterDataCreateEntry | null
  > = {
    "service-category": null,
    "pet-type": null,
  };

  let feedback: MasterDataFeedback | null = null;
  let cooldownUntilMs = 0;
  let cooldownSetAtMs = 0;

  let createAttemptSeq = 0;
  const prepCreateState: Record<
    MasterDataKind,
    { attemptId: number; identity: string; controller: AbortController } | null
  > = {
    "service-category": null,
    "pet-type": null,
  };
  const inFlightCreateBuffer: Record<
    MasterDataKind,
    {
      attemptId: number;
      identity: string;
      observedDuringPost: ObservedMasterDataItem[];
    } | null
  > = {
    "service-category": null,
    "pet-type": null,
  };
  const reconcileCreateAttempt: Record<
    MasterDataKind,
    {
      identity: string;
      pendingAttemptId: number;
      controller: AbortController;
    } | null
  > = {
    "service-category": null,
    "pet-type": null,
  };
  let reconcileRecordAttempt: {
    identity: string;
    key: string;
    entry: MasterDataRecordPendingEntry;
    controller: AbortController;
    replacedDetailRead: boolean;
  } | null = null;
  let interruptedDetailRead: Readonly<{
    identity: string;
    targetKey: string;
  }> | null = null;

  let suppressDetailLoaderSync = false;
  let suppressEmitDepth = 0;
  let dirtyDuringSuppress = false;
  let cachedSnapshot: AdminCategoriesControllerSnapshot = buildSnapshot();

  function buildSnapshot(): AdminCategoriesControllerSnapshot {
    return {
      boundary,
      forbiddenRoleState,
      statusFilters,
      serviceCategoriesState,
      petTypesState,
      selectedTarget,
      detailState,
      activeCreateDialogKind,
      createDrafts,
      recordDrafts,
      pendingRecordUncertain,
      recordObservations,
      pendingCreates,
      feedback,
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

  const recordMutationCoordinator = createMutationSubmissionCoordinator<
    MasterDataRecordPendingMetadata,
    AdminApiErrorInfo
  >();

  const createCoordinators: Readonly<
    Record<
      MasterDataKind,
      ReturnType<
        typeof createMutationSubmissionCoordinator<
          InFlightCreateMetadata,
          AdminApiErrorInfo
        >
      >
    >
  > = {
    "service-category": createMutationSubmissionCoordinator(),
    "pet-type": createMutationSubmissionCoordinator(),
  };

  function isEffectiveCanFetch(
    decision: RoleSessionBoundaryDecision = boundary,
  ): boolean {
    return decision.canFetch && forbiddenRoleGuard.getState() === "none";
  }

  function getActivePendingCreate(
    kind: MasterDataKind,
    identity: string | null = boundary.identity,
  ): PendingMasterDataCreateEntry | null {
    const entry = pendingCreates[kind];
    if (!entry || !identity || entry.identity !== identity) return null;
    return entry;
  }

  function getRecordWriteLockForIdentity(
    identity: string | null,
    kind: MasterDataKind,
    id: string,
  ): MasterDataRecordLockReason | null {
    if (!identity) return null;
    const key = masterDataRecordKey(kind, id);
    if (getPendingUncertain(pendingRecordUncertain, identity, key)) {
      return "pending-record-uncertain";
    }
    const pendingCreate = getActivePendingCreate(kind, identity);
    if (pendingCreate && pendingCreate.candidateIds.has(id)) {
      return "pending-create-candidate";
    }
    return null;
  }

  function getRecordWriteLock(
    kind: MasterDataKind,
    id: string,
  ): MasterDataRecordLockReason | null {
    return getRecordWriteLockForIdentity(boundary.identity, kind, id);
  }

  function clearInteractiveDraftIfLocked(kind: MasterDataKind, id: string) {
    const draft = recordDrafts[kind];
    if (
      draft.recordId === id &&
      (draft.phase === "editing" || draft.phase === "confirming-status")
    ) {
      recordDrafts = { ...recordDrafts, [kind]: EMPTY_RECORD_DRAFT };
    }
  }

  function collectCurrentObservedItemsForKind(
    kind: MasterDataKind,
    identity: string,
  ): ObservedMasterDataItem[] {
    const out: ObservedMasterDataItem[] = [];
    const buffer = inFlightCreateBuffer[kind];
    if (buffer && buffer.identity === identity) {
      out.push(...buffer.observedDuringPost);
    }
    if (
      kind === "service-category" &&
      serviceCategoriesState.identity === identity &&
      serviceCategoriesState.data
    ) {
      out.push(...serviceCategoriesState.data);
    }
    if (
      kind === "pet-type" &&
      petTypesState.identity === identity &&
      petTypesState.data
    ) {
      out.push(...petTypesState.data);
    }
    if (
      detailState.identity === identity &&
      detailState.data &&
      detailState.data.kind === kind
    ) {
      out.push(detailState.data.item);
    }
    return out;
  }

  /**
   * Called strictly BEFORE emitting list/detail/recovery snapshots so that any
   * newly observed candidate ID is locked in the exact same snapshot that reveals it.
   */
  function absorbObservedItems(
    kind: MasterDataKind,
    identity: string,
    items: readonly ObservedMasterDataItem[],
  ) {
    if (!identity || boundary.identity !== identity || items.length === 0) {
      return;
    }
    const buffer = inFlightCreateBuffer[kind];
    if (buffer && buffer.identity === identity) {
      buffer.observedDuringPost.push(...items);
    }
    const pendingCreate = getActivePendingCreate(kind, identity);
    if (!pendingCreate) return;

    const absorbed = absorbCandidatesIntoEntry(pendingCreate, items, now());
    if (absorbed.entry !== pendingCreate) {
      pendingCreates = { ...pendingCreates, [kind]: absorbed.entry };
      for (const addedId of absorbed.addedIds) {
        clearInteractiveDraftIfLocked(kind, addedId);
      }
    }
  }

  function abortPrepCreate(kind: MasterDataKind) {
    const prep = prepCreateState[kind];
    if (!prep) return;
    prepCreateState[kind] = null;
    prep.controller.abort();
    if (createDrafts[kind].phase === "preparing") {
      createDrafts = {
        ...createDrafts,
        [kind]: { ...createDrafts[kind], phase: "idle" },
      };
    }
  }

  function abortReconcilesForHide() {
    for (const kind of MASTER_DATA_KINDS) {
      const attempt = reconcileCreateAttempt[kind];
      if (attempt) {
        reconcileCreateAttempt[kind] = null;
        attempt.controller.abort();
        const entry = getActivePendingCreate(kind, attempt.identity);
        if (
          entry &&
          entry.attemptId === attempt.pendingAttemptId &&
          createDrafts[kind].phase === "reconciling"
        ) {
          createDrafts = {
            ...createDrafts,
            [kind]: createDraftFromPendingCreate(
              entry,
              createDrafts[kind].open,
            ),
          };
        }
      }
    }
    if (reconcileRecordAttempt) {
      const recAttempt = reconcileRecordAttempt;
      reconcileRecordAttempt = null;
      recAttempt.controller.abort();
      if (
        !detailLoader.getSnapshot().inFlight &&
        detailState.status === "loading" &&
        detailState.targetKey === recAttempt.key
      ) {
        if (
          recAttempt.replacedDetailRead &&
          selectedTarget &&
          encodeDetailKey(selectedTarget.kind, selectedTarget.id) ===
            recAttempt.key &&
          detailState.identity === recAttempt.identity
        ) {
          interruptedDetailRead = {
            identity: recAttempt.identity,
            targetKey: recAttempt.key,
          };
        }
        detailState = {
          ...detailState,
          status: detailState.data ? "ready" : "idle",
        };
      }
      const entry = getPendingUncertain(
        pendingRecordUncertain,
        recAttempt.identity,
        recAttempt.key,
      );
      if (entry && recordDrafts[entry.metadata.kind].phase === "reconciling") {
        recordDrafts = {
          ...recordDrafts,
          [entry.metadata.kind]: draftFromPendingRecordEntry(entry),
        };
      }
    }
  }

  function promoteInFlightCreatesForHide(liveIdentity: string | null) {
    for (const kind of MASTER_DATA_KINDS) {
      abortPrepCreate(kind);
      if (!createCoordinators[kind].isBusy()) continue;
      const recovered = createCoordinators[kind].abortForHide(
        liveIdentity,
        createAbortedAdminMutationError(),
        createEmptyPendingUncertainMap(),
        now(),
      );
      const buffer = inFlightCreateBuffer[kind];
      inFlightCreateBuffer[kind] = null;
      if (recovered.promoted && recovered.entry) {
        const meta = recovered.entry.metadata;
        let pendingEntry: PendingMasterDataCreateEntry = {
          kind,
          identity: meta.identity,
          attemptId: meta.attemptId,
          payload: meta.payload,
          preSubmitIds: meta.preSubmitIds,
          candidateIds: new Set<string>(),
          observedCandidates: {},
          error: recovered.entry.error,
          lastReconcileOutcome: null,
          recordedAtMs: recovered.entry.recordedAtMs,
        };
        const itemsToScan = [
          ...(buffer && buffer.identity === meta.identity
            ? buffer.observedDuringPost
            : []),
          ...collectCurrentObservedItemsForKind(kind, meta.identity),
        ];
        if (itemsToScan.length > 0) {
          const absorbed = absorbCandidatesIntoEntry(
            pendingEntry,
            itemsToScan,
            now(),
          );
          pendingEntry = absorbed.entry;
          for (const addedId of absorbed.addedIds) {
            clearInteractiveDraftIfLocked(kind, addedId);
          }
        }
        pendingCreates = { ...pendingCreates, [kind]: pendingEntry };
        createDrafts = {
          ...createDrafts,
          [kind]: createDraftFromPendingCreate(
            pendingEntry,
            createDrafts[kind].open,
          ),
        };
      } else if (createDrafts[kind].phase === "submitting") {
        createDrafts = { ...createDrafts, [kind]: EMPTY_CREATE_DRAFT };
      }
    }
  }

  function promoteInFlightRecordMutationForHide(liveIdentity: string | null) {
    if (!recordMutationCoordinator.isBusy()) return;
    const recovered = recordMutationCoordinator.abortForHide(
      liveIdentity,
      createAbortedAdminMutationError(),
      pendingRecordUncertain,
      now(),
    );
    pendingRecordUncertain = recovered.map;
    if (recovered.promoted && recovered.entry) {
      const kind = recovered.entry.metadata.kind;
      recordDrafts = {
        ...recordDrafts,
        [kind]: draftFromPendingRecordEntry(recovered.entry),
      };
    } else {
      for (const kind of MASTER_DATA_KINDS) {
        if (
          recordDrafts[kind].phase === "submitting-update" ||
          recordDrafts[kind].phase === "submitting-status"
        ) {
          recordDrafts = { ...recordDrafts, [kind]: EMPTY_RECORD_DRAFT };
        }
      }
    }
  }

  function purgeAllPrivateState() {
    selectedTarget = null;
    activeCreateDialogKind = null;
    for (const kind of MASTER_DATA_KINDS) {
      abortPrepCreate(kind);
      inFlightCreateBuffer[kind] = null;
      createCoordinators[kind].abortAndPurge();
      const rc = reconcileCreateAttempt[kind];
      reconcileCreateAttempt[kind] = null;
      rc?.controller.abort();
    }
    const rr = reconcileRecordAttempt;
    reconcileRecordAttempt = null;
    rr?.controller.abort();

    createDrafts = {
      "service-category": EMPTY_CREATE_DRAFT,
      "pet-type": EMPTY_CREATE_DRAFT,
    };
    recordDrafts = {
      "service-category": EMPTY_RECORD_DRAFT,
      "pet-type": EMPTY_RECORD_DRAFT,
    };
    pendingRecordUncertain = recordMutationCoordinator.abortAndPurge();
    recordObservations = {};
    pendingCreates = {
      "service-category": null,
      "pet-type": null,
    };
    feedback = null;
    cooldownUntilMs = 0;
    cooldownSetAtMs = 0;
    deps.onInvalidateCache?.();
    serviceCategoriesLoader.resetPrivate();
    petTypesLoader.resetPrivate();
    detailLoader.resetPrivate();
    interruptedDetailRead = null;
    detailState = createEmptyRoleResourceState();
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

  const serviceCategoriesLoader = createRoleResourceLoader<
    readonly AdminServiceCategory[],
    AdminApiErrorInfo
  >({
    fetchResource: (targetKey, { signal }) => {
      const query: AdminMasterDataQuery =
        targetKey === "all"
          ? {}
          : { status: targetKey as AdminMasterDataStatus };
      return deps.api.listAdminServiceCategories(query, { signal });
    },
    classifyError: (err) => classifyAdminError(err, "list-service-categories"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    onStateChange: (next) => {
      serviceCategoriesState = next;
      if (next.status === "ready" && next.data && next.identity) {
        absorbObservedItems("service-category", next.identity, next.data);
      }
      emit();
    },
    onErrorInfo: handleQueryError,
  });

  const petTypesLoader = createRoleResourceLoader<
    readonly AdminPetType[],
    AdminApiErrorInfo
  >({
    fetchResource: (targetKey, { signal }) => {
      const query: AdminMasterDataQuery =
        targetKey === "all"
          ? {}
          : { status: targetKey as AdminMasterDataStatus };
      return deps.api.listAdminPetTypes(query, { signal });
    },
    classifyError: (err) => classifyAdminError(err, "list-pet-types"),
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    onStateChange: (next) => {
      petTypesState = next;
      if (next.status === "ready" && next.data && next.identity) {
        absorbObservedItems("pet-type", next.identity, next.data);
      }
      emit();
    },
    onErrorInfo: handleQueryError,
  });

  const detailLoader = createRoleResourceLoader<
    MasterDataDetailRecord,
    AdminApiErrorInfo
  >({
    fetchResource: async (targetKey, { signal }) => {
      const parsed = decodeDetailKey(targetKey);
      if (!parsed) {
        throw new Error("Invalid master-data detail key");
      }
      if (parsed.kind === "service-category") {
        const item = await deps.api.getAdminServiceCategory(parsed.id, {
          signal,
        });
        return { kind: "service-category", item };
      }
      const item = await deps.api.getAdminPetType(parsed.id, { signal });
      return { kind: "pet-type", item };
    },
    classifyError: (err) => {
      const kind = selectedTarget?.kind ?? "service-category";
      return classifyAdminError(err, getOperationForKind(kind));
    },
    isSessionEnded: (info) => info.code === "SESSION_ENDED",
    isNotFound: (info) =>
      info.code === "SERVICE_CATEGORY_NOT_FOUND" ||
      info.code === "PET_TYPE_NOT_FOUND",
    onStateChange: (next) => {
      if (suppressDetailLoaderSync) return;
      if (
        next.status !== "idle" &&
        (next.identity !== boundary.identity ||
          !selectedTarget ||
          next.targetKey !==
            encodeDetailKey(selectedTarget.kind, selectedTarget.id))
      ) {
        return;
      }
      detailState = next;
      if (next.status === "ready" && next.data && next.identity) {
        absorbObservedItems(next.data.kind, next.identity, [next.data.item]);
      }
      emit();
    },
    onErrorInfo: handleQueryError,
  });

  /**
   * Aborts and invalidates any in-flight detailLoader GET without flickering detailState
   * to idle, so stale detail callbacks cannot overwrite a newer recovery/mutation result.
   * Returns true if an in-flight detail GET was superseded.
   */
  function cancelInFlightDetailLoader(): boolean {
    if (!detailLoader.getSnapshot().inFlight) return false;
    suppressDetailLoaderSync = true;
    try {
      detailLoader.clearTarget();
    } finally {
      suppressDetailLoaderSync = false;
    }
    return true;
  }

  /**
   * Synchronizes direct detailState observations (from recovery or mutation responses)
   * with detailLoader's lifecycle by aborting/bumping detailLoader first.
   */
  function supersedeDetailLoaderAndSetState(nextState: MasterDataDetailState) {
    interruptedDetailRead = null;
    suppressDetailLoaderSync = true;
    try {
      detailLoader.clearTarget();
    } finally {
      suppressDetailLoaderSync = false;
    }
    detailState = nextState;
  }

  function syncLoaders(decision: RoleSessionBoundaryDecision) {
    const effective = {
      identity: decision.identity,
      canFetch: isEffectiveCanFetch(decision),
      resetPrivateState: decision.resetPrivateState,
    };
    serviceCategoriesLoader.syncBoundary({
      decision: effective,
      targetKey: statusFilters["service-category"],
      autoLoadWhenIdle: true,
    });
    petTypesLoader.syncBoundary({
      decision: effective,
      targetKey: statusFilters["pet-type"],
      autoLoadWhenIdle: true,
    });
    const detailTargetKey = selectedTarget
      ? encodeDetailKey(selectedTarget.kind, selectedTarget.id)
      : null;
    detailLoader.syncBoundary({
      decision: effective,
      targetKey: detailTargetKey,
      autoLoadWhenIdle: false,
    });
    if (interruptedDetailRead) {
      if (
        effective.resetPrivateState ||
        !effective.identity ||
        interruptedDetailRead.identity !== effective.identity ||
        interruptedDetailRead.targetKey !== detailTargetKey
      ) {
        interruptedDetailRead = null;
      } else if (
        effective.canFetch &&
        !reconcileRecordAttempt &&
        !detailLoader.getSnapshot().inFlight &&
        detailTargetKey !== null
      ) {
        interruptedDetailRead = null;
        void detailLoader.selectAndLoad(effective.identity, detailTargetKey);
      }
    }
  }

  function resolveLiveIdentity(): string | null {
    if (deps.getLiveSessionSnapshot) {
      const liveDecision = evaluateRoleSessionBoundary(
        "ADMIN",
        previousIdentity,
        deps.getLiveSessionSnapshot(),
      );
      return liveDecision.identity;
    }
    return boundary.identity;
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
        statusFilters = { "service-category": "all", "pet-type": "all" };
        purgeAllPrivateState();
        syncLoaders({ ...decision, resetPrivateState: false });
        emit();
        return;
      }

      pendingRecordUncertain = syncPendingUncertainWithBoundary(
        pendingRecordUncertain,
        decision,
      );
      for (const kind of MASTER_DATA_KINDS) {
        const pc = pendingCreates[kind];
        if (pc && (decision.identity === null || pc.identity !== decision.identity)) {
          pendingCreates = { ...pendingCreates, [kind]: null };
        }
      }

      if (decision.closeDialog) {
        abortReconcilesForHide();
        promoteInFlightCreatesForHide(decision.identity);
        promoteInFlightRecordMutationForHide(decision.identity);
      }

      syncLoaders(decision);
      emit();
    });
  }

  function interruptForHide() {
    batch(() => {
      serviceCategoriesLoader.interruptForHide();
      petTypesLoader.interruptForHide();
      detailLoader.interruptForHide();
      const liveIdentity = resolveLiveIdentity();
      abortReconcilesForHide();
      promoteInFlightCreatesForHide(liveIdentity);
      promoteInFlightRecordMutationForHide(liveIdentity);
      emit();
    });
  }

  function setStatusFilter(
    kind: MasterDataKind,
    next: MasterDataStatusFilter,
  ) {
    if (statusFilters[kind] === next) return;
    batch(() => {
      statusFilters = { ...statusFilters, [kind]: next };
      feedback = null;
      syncLoaders(boundary);
      emit();
    });
  }

  async function reloadList(kind: MasterDataKind) {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    if (kind === "service-category") {
      await serviceCategoriesLoader.load(
        statusFilters["service-category"],
        boundary.identity,
      );
    } else {
      await petTypesLoader.load(statusFilters["pet-type"], boundary.identity);
    }
  }

  async function reloadAll() {
    await Promise.all([
      reloadList("service-category"),
      reloadList("pet-type"),
    ]);
  }

  async function recheckAfterForbiddenRole() {
    if (!boundary.canFetch || !boundary.identity || isCoolingDown()) return;
    batch(() => {
      forbiddenRoleGuard.resetForManualRetry();
      syncLoaders(boundary);
    });
  }

  function isCreateBusy(kind: MasterDataKind): boolean {
    const phase = createDrafts[kind].phase;
    return (
      phase === "preparing" || phase === "submitting" || phase === "reconciling"
    );
  }

  function isRecordDialogBusy(): boolean {
    if (!selectedTarget) return false;
    const phase = recordDrafts[selectedTarget.kind].phase;
    return (
      phase === "submitting-update" ||
      phase === "submitting-status" ||
      phase === "reconciling"
    );
  }

  function openCreateDialog(kind: MasterDataKind) {
    if (!isEffectiveCanFetch() || !boundary.identity) return;
    if (isRecordDialogBusy()) return;
    if (activeCreateDialogKind && isCreateBusy(activeCreateDialogKind)) return;
    const activeIdentity = boundary.identity;
    const pendingCreate = getActivePendingCreate(kind, activeIdentity);
    batch(() => {
      selectedTarget = null;
      interruptedDetailRead = null;
      detailLoader.clearTarget();
      activeCreateDialogKind = kind;
      feedback = null;
      if (pendingCreate) {
        createDrafts = {
          ...createDrafts,
          [kind]: createDraftFromPendingCreate(pendingCreate, true),
        };
      } else {
        const existing = createDrafts[kind];
        createDrafts = {
          ...createDrafts,
          [kind]:
            existing.identity === activeIdentity && existing.phase === "idle"
              ? { ...existing, open: true, error: null, validationError: null }
              : {
                  ...EMPTY_CREATE_DRAFT,
                  identity: activeIdentity,
                  open: true,
                },
        };
      }
      emit();
    });
  }

  function closeCreateDialog() {
    if (!activeCreateDialogKind) return;
    const kind = activeCreateDialogKind;
    if (isCreateBusy(kind)) return;
    batch(() => {
      activeCreateDialogKind = null;
      createDrafts = {
        ...createDrafts,
        [kind]: { ...createDrafts[kind], open: false },
      };
      emit();
    });
  }

  function updateCreateDraftField(
    kind: MasterDataKind,
    field: "name" | "description",
    value: string,
  ) {
    if (!boundary.identity) return;
    if (getActivePendingCreate(kind, boundary.identity)) return;
    if (isCreateBusy(kind)) return;
    const current = createDrafts[kind];
    const base =
      current.identity === boundary.identity
        ? current
        : { ...EMPTY_CREATE_DRAFT, identity: boundary.identity, open: activeCreateDialogKind === kind };
    createDrafts = {
      ...createDrafts,
      [kind]: {
        ...base,
        identity: boundary.identity,
        name: field === "name" ? value : base.name,
        description:
          kind === "service-category" && field === "description"
            ? value
            : base.description,
        validationError: null,
        error: null,
      },
    };
    emit();
  }

  async function submitCreate(kind: MasterDataKind) {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    const activeIdentity = boundary.identity;
    if (getActivePendingCreate(kind, activeIdentity)) return;
    if (prepCreateState[kind] || createCoordinators[kind].isBusy()) return;

    const draft = createDrafts[kind];
    const built =
      kind === "service-category"
        ? buildServiceCategoryCreatePayload(draft.name, draft.description)
        : buildPetTypeCreatePayload(draft.name);

    if (!built.ok) {
      createDrafts = {
        ...createDrafts,
        [kind]: {
          ...draft,
          identity: activeIdentity,
          validationError: built.message,
          error: null,
        },
      };
      emit();
      return;
    }

    const frozenPayload: Readonly<{ name: string; description?: string | null }> =
      kind === "service-category"
        ? Object.freeze({
            ...(built.payload as CreateAdminServiceCategoryInput),
          })
        : Object.freeze({
            name: (built.payload as CreateAdminPetTypeInput).name,
          });

    const attemptId = ++createAttemptSeq;
    let preSubmitIds: Set<string>;
    let usedPrep = false;

    const listState =
      kind === "service-category" ? serviceCategoriesState : petTypesState;
    const hasReadyUnfilteredList =
      statusFilters[kind] === "all" &&
      listState.status === "ready" &&
      listState.targetKey === "all" &&
      listState.identity === activeIdentity &&
      listState.data !== null;

    if (hasReadyUnfilteredList && listState.data) {
      preSubmitIds = new Set(listState.data.map((item) => item.id));
    } else {
      usedPrep = true;
      const prepController = new AbortController();
      prepCreateState[kind] = {
        attemptId,
        identity: activeIdentity,
        controller: prepController,
      };
      createDrafts = {
        ...createDrafts,
        [kind]: {
          ...draft,
          identity: activeIdentity,
          phase: "preparing",
          validationError: null,
          error: null,
        },
      };
      feedback = null;
      emit();

      try {
        const unfilteredItems =
          kind === "service-category"
            ? await deps.api.listAdminServiceCategories(
                {},
                { signal: prepController.signal },
              )
            : await deps.api.listAdminPetTypes(
                {},
                { signal: prepController.signal },
              );
        // Non-owning prep callback MUST exit immediately without touching state of any newer prep/identity.
        const ownsPrep =
          prepCreateState[kind]?.attemptId === attemptId &&
          prepCreateState[kind]?.identity === activeIdentity &&
          !prepController.signal.aborted;
        if (!ownsPrep) {
          return;
        }
        prepCreateState[kind] = null;

        if (
          !isEffectiveCanFetch() ||
          boundary.identity !== activeIdentity ||
          isCoolingDown() ||
          getActivePendingCreate(kind, activeIdentity) ||
          createCoordinators[kind].isBusy()
        ) {
          if (
            boundary.identity === activeIdentity &&
            createDrafts[kind].phase === "preparing"
          ) {
            createDrafts = {
              ...createDrafts,
              [kind]: { ...createDrafts[kind], phase: "idle" },
            };
            emit();
          }
          return;
        }
        preSubmitIds = new Set(unfilteredItems.map((item) => item.id));
      } catch (err) {
        // Non-owning prep catch MUST exit immediately without writing state or altering a newer prep attempt.
        const ownsPrep =
          prepCreateState[kind]?.attemptId === attemptId &&
          prepCreateState[kind]?.identity === activeIdentity;
        if (!ownsPrep) {
          return;
        }
        prepCreateState[kind] = null;

        if (
          isRequestCancelled(err) ||
          prepController.signal.aborted ||
          boundary.identity !== activeIdentity
        ) {
          if (
            boundary.identity === activeIdentity &&
            createDrafts[kind].phase === "preparing"
          ) {
            createDrafts = {
              ...createDrafts,
              [kind]: { ...createDrafts[kind], phase: "idle" },
            };
            emit();
          }
          return;
        }

        const info = classifyAdminError(err, listOperationForKind(kind));
        applyCooldown(info);
        if (info.code === "SESSION_ENDED") {
          batch(() => {
            purgeAllPrivateState();
            emit();
          });
          return;
        }
        if (info.code === "FORBIDDEN_ROLE") {
          handleForbiddenRole();
          return;
        }
        createDrafts = {
          ...createDrafts,
          [kind]: {
            ...createDrafts[kind],
            phase: "idle",
            error: info,
            validationError: formatMessage(
              vi.admin.categories.live.feedback.prepCreateFailed,
              { message: getAdminErrorMessage(info) },
            ),
          },
        };
        emit();
        return;
      }
    }

    // Re-check ownership, identity, boundary, and submit guards immediately before POST dispatch
    if (
      !isEffectiveCanFetch() ||
      boundary.identity !== activeIdentity ||
      isCoolingDown() ||
      getActivePendingCreate(kind, activeIdentity) ||
      prepCreateState[kind] !== null ||
      createCoordinators[kind].isBusy() ||
      (usedPrep && createDrafts[kind].phase !== "preparing")
    ) {
      return;
    }

    const meta: InFlightCreateMetadata = {
      kind,
      attemptId,
      identity: activeIdentity,
      payload: frozenPayload,
      preSubmitIds,
    };
    const started = createCoordinators[kind].begin(activeIdentity, kind, meta);
    if (!started.ok) return;

    inFlightCreateBuffer[kind] = {
      attemptId,
      identity: activeIdentity,
      observedDuringPost: [],
    };
    createDrafts = {
      ...createDrafts,
      [kind]: {
        ...createDrafts[kind],
        identity: activeIdentity,
        phase: "submitting",
        validationError: null,
        error: null,
        reconcileError: null,
      },
    };
    feedback = null;
    emit();

    try {
      const created =
        kind === "service-category"
          ? await deps.api.createAdminServiceCategory(
              frozenPayload as CreateAdminServiceCategoryInput,
              { signal: started.signal },
            )
          : await deps.api.createAdminPetType(
              frozenPayload as CreateAdminPetTypeInput,
              { signal: started.signal },
            );
      createCoordinators[kind].finish(started.attemptId);
      if (inFlightCreateBuffer[kind]?.attemptId === attemptId) {
        inFlightCreateBuffer[kind] = null;
      }
      if (started.signal.aborted || boundary.identity !== activeIdentity) {
        return;
      }

      batch(() => {
        deps.onInvalidateCache?.(kind, created.id);
        activeCreateDialogKind =
          activeCreateDialogKind === kind ? null : activeCreateDialogKind;
        createDrafts = {
          ...createDrafts,
          [kind]: EMPTY_CREATE_DRAFT,
        };
        feedback = {
          tone: "success",
          message: formatMessage(vi.admin.categories.live.feedback.created, {
            kind: masterDataKindLabel(kind),
            id: created.id,
            name: created.name,
          }),
        };
        emit();
      });

      if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
        await reloadList(kind);
      }
    } catch (err) {
      createCoordinators[kind].finish(started.attemptId);
      const buffer =
        inFlightCreateBuffer[kind]?.attemptId === attemptId
          ? inFlightCreateBuffer[kind]
          : null;
      if (inFlightCreateBuffer[kind]?.attemptId === attemptId) {
        inFlightCreateBuffer[kind] = null;
      }
      if (isRequestCancelled(err) || started.signal.aborted) {
        return;
      }
      if (boundary.identity !== activeIdentity) return;

      const info = classifyAdminError(err, createOperationForKind(kind));
      applyCooldown(info);

      if (info.code === "SESSION_ENDED") {
        batch(() => {
          purgeAllPrivateState();
          emit();
        });
        return;
      }
      if (info.code === "FORBIDDEN_ROLE") {
        handleForbiddenRole();
        return;
      }

      if (info.outcome === "unknown") {
        let pendingEntry: PendingMasterDataCreateEntry = {
          kind,
          identity: activeIdentity,
          attemptId,
          payload: frozenPayload,
          preSubmitIds,
          candidateIds: new Set<string>(),
          observedCandidates: {},
          error: info,
          lastReconcileOutcome: null,
          recordedAtMs: now(),
        };
        const itemsToScan = [
          ...(buffer ? buffer.observedDuringPost : []),
          ...collectCurrentObservedItemsForKind(kind, activeIdentity),
        ];
        batch(() => {
          if (itemsToScan.length > 0) {
            const absorbed = absorbCandidatesIntoEntry(
              pendingEntry,
              itemsToScan,
              now(),
            );
            pendingEntry = absorbed.entry;
            for (const addedId of absorbed.addedIds) {
              clearInteractiveDraftIfLocked(kind, addedId);
            }
          }
          pendingCreates = { ...pendingCreates, [kind]: pendingEntry };
          deps.onInvalidateCache?.(kind);
          createDrafts = {
            ...createDrafts,
            [kind]: createDraftFromPendingCreate(
              pendingEntry,
              activeCreateDialogKind === kind,
            ),
          };
          emit();
        });
        return;
      }

      // Definite failure (409 duplicate, 400 validation, 429 rate-limit, etc.)
      batch(() => {
        if (isDuplicateMasterDataError(info.code)) {
          deps.onInvalidateCache?.(kind);
        }
        createDrafts = {
          ...createDrafts,
          [kind]: {
            ...createDrafts[kind],
            phase: "idle",
            error: info,
            validationError: null,
          },
        };
        emit();
      });

      if (
        isDuplicateMasterDataError(info.code) &&
        isEffectiveCanFetch() &&
        boundary.identity === activeIdentity
      ) {
        await reloadList(kind);
      }
    }
  }

  async function reconcileCreateUnknown(kind: MasterDataKind) {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    const activeIdentity = boundary.identity;
    const initialEntry = getActivePendingCreate(kind, activeIdentity);
    if (!initialEntry) return;
    if (reconcileCreateAttempt[kind]) return;

    const pendingAttemptId = initialEntry.attemptId;
    const controller = new AbortController();
    const attempt = { identity: activeIdentity, pendingAttemptId, controller };
    reconcileCreateAttempt[kind] = attempt;

    // Ownership tracks stable (identity, pendingAttemptId) so concurrent list/detail
    // candidate absorption (which replaces pendingCreates[kind] immutably) never
    // orphans recovery or drops merged candidates.
    const getOwnedCurrentEntry = (): PendingMasterDataCreateEntry | null => {
      if (
        reconcileCreateAttempt[kind] !== attempt ||
        controller.signal.aborted ||
        boundary.identity !== activeIdentity
      ) {
        return null;
      }
      const current = getActivePendingCreate(kind, activeIdentity);
      if (!current || current.attemptId !== pendingAttemptId) {
        return null;
      }
      return current;
    };

    createDrafts = {
      ...createDrafts,
      [kind]: {
        ...createDraftFromPendingCreate(
          initialEntry,
          activeCreateDialogKind === kind,
        ),
        phase: "reconciling",
        reconcileError: null,
      },
    };
    emit();

    try {
      const serverItems: readonly ObservedMasterDataItem[] =
        kind === "service-category"
          ? await deps.api.listAdminServiceCategories(
              {},
              { signal: controller.signal },
            )
          : await deps.api.listAdminPetTypes(
              {},
              { signal: controller.signal },
            );

      const currentEntry = getOwnedCurrentEntry();
      if (!currentEntry) return;

      const absorbed = absorbCandidatesIntoEntry(
        currentEntry,
        serverItems,
        now(),
      );
      const updatedEntry: PendingMasterDataCreateEntry = {
        ...absorbed.entry,
        lastReconcileOutcome: absorbed.reconcileResult.outcome,
      };
      const kindLabel = masterDataKindLabel(kind);

      let fb: MasterDataFeedback;
      if (absorbed.reconcileResult.outcome === "candidate-observed") {
        const primary = absorbed.reconcileResult.item;
        const count = absorbed.reconcileResult.candidates.length;
        const diffDesc = absorbed.reconcileResult.descriptionMatches === false;
        fb = {
          tone: "warning",
          message: formatMessage(
            diffDesc
              ? vi.admin.categories.live.feedback
                  .reconcileCreateCandidateDiffDescription
              : vi.admin.categories.live.feedback
                  .reconcileCreateCandidateObserved,
            {
              count,
              kind: kindLabel,
              name: currentEntry.payload.name,
              id: primary.id,
            },
          ),
        };
      } else {
        fb = {
          tone: "warning",
          message: formatMessage(
            vi.admin.categories.live.feedback.reconcileCreateNoCandidateObserved,
            {
              kind: kindLabel,
              name: currentEntry.payload.name,
            },
          ),
        };
      }

      batch(() => {
        // Keep pendingCreates[kind] locked; GET only observes candidates.
        pendingCreates = { ...pendingCreates, [kind]: updatedEntry };
        for (const addedId of absorbed.addedIds) {
          clearInteractiveDraftIfLocked(kind, addedId);
        }
        deps.onInvalidateCache?.(kind);
        createDrafts = {
          ...createDrafts,
          [kind]: createDraftFromPendingCreate(
            updatedEntry,
            activeCreateDialogKind === kind,
          ),
        };
        feedback = fb;
        emit();
      });

      if (reconcileCreateAttempt[kind] === attempt) {
        reconcileCreateAttempt[kind] = null;
      }

      if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
        await reloadList(kind);
      }
    } catch (err) {
      const currentEntry = getOwnedCurrentEntry();
      if (!currentEntry) return;
      if (isRequestCancelled(err)) {
        createDrafts = {
          ...createDrafts,
          [kind]: createDraftFromPendingCreate(
            currentEntry,
            activeCreateDialogKind === kind,
          ),
        };
        emit();
        return;
      }

      const info = classifyAdminError(err, listOperationForKind(kind));
      applyCooldown(info);

      if (info.code === "SESSION_ENDED") {
        batch(() => {
          purgeAllPrivateState();
          emit();
        });
        return;
      }
      if (info.code === "FORBIDDEN_ROLE") {
        handleForbiddenRole();
        return;
      }

      // Network / 5xx / 429 / QUERY_SUPERSEDED: keep currentEntry (with merged candidates) intact.
      createDrafts = {
        ...createDrafts,
        [kind]: {
          ...createDraftFromPendingCreate(
            currentEntry,
            activeCreateDialogKind === kind,
          ),
          phase: "unknown",
          reconcileError: info,
        },
      };
      emit();
    } finally {
      if (reconcileCreateAttempt[kind] === attempt) {
        reconcileCreateAttempt[kind] = null;
      }
    }
  }

  function openRecord(kind: MasterDataKind, id: string) {
    if (!isEffectiveCanFetch() || !boundary.identity) return;
    if (isRecordDialogBusy()) return;
    if (activeCreateDialogKind && isCreateBusy(activeCreateDialogKind)) return;
    const activeIdentity = boundary.identity;
    const key = masterDataRecordKey(kind, id);
    const existingUncertain = getPendingUncertain(
      pendingRecordUncertain,
      activeIdentity,
      key,
    );
    batch(() => {
      if (activeCreateDialogKind) {
        createDrafts = {
          ...createDrafts,
          [activeCreateDialogKind]: {
            ...createDrafts[activeCreateDialogKind],
            open: false,
          },
        };
        activeCreateDialogKind = null;
      }
      selectedTarget = { kind, id };
      interruptedDetailRead = null;
      feedback = null;
      recordDrafts = {
        ...recordDrafts,
        [kind]: existingUncertain
          ? draftFromPendingRecordEntry(existingUncertain)
          : EMPTY_RECORD_DRAFT,
      };
      void detailLoader.selectAndLoad(activeIdentity, encodeDetailKey(kind, id));
      emit();
    });
  }

  function closeRecord() {
    if (isRecordDialogBusy()) return;
    const closingKind = selectedTarget?.kind ?? null;
    batch(() => {
      selectedTarget = null;
      interruptedDetailRead = null;
      if (closingKind) {
        recordDrafts = { ...recordDrafts, [closingKind]: EMPTY_RECORD_DRAFT };
      }
      detailLoader.clearTarget();
      emit();
    });
  }

  async function retryDetail() {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      !selectedTarget ||
      isCoolingDown() ||
      isRecordDialogBusy()
    ) {
      return;
    }
    interruptedDetailRead = null;
    await detailLoader.selectAndLoad(
      boundary.identity,
      encodeDetailKey(selectedTarget.kind, selectedTarget.id),
    );
  }

  function findCurrentRecord(
    kind: MasterDataKind,
    id: string,
  ): MasterDataDetailRecord | null {
    if (
      detailState.data &&
      detailState.data.kind === kind &&
      detailState.data.item.id === id
    ) {
      return detailState.data;
    }
    if (kind === "service-category" && serviceCategoriesState.data) {
      const found = serviceCategoriesState.data.find((x) => x.id === id);
      if (found) return { kind: "service-category", item: found };
    }
    if (kind === "pet-type" && petTypesState.data) {
      const found = petTypesState.data.find((x) => x.id === id);
      if (found) return { kind: "pet-type", item: found };
    }
    return null;
  }

  function beginEdit(kind: MasterDataKind, id: string) {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      recordMutationCoordinator.isBusy()
    ) {
      return;
    }
    if (getRecordWriteLockForIdentity(boundary.identity, kind, id) !== null) {
      return;
    }
    if (
      !selectedTarget ||
      selectedTarget.kind !== kind ||
      selectedTarget.id !== id ||
      detailState.status !== "ready" ||
      !detailState.data ||
      detailState.data.kind !== kind ||
      detailState.data.item.id !== id
    ) {
      return;
    }
    const item = detailState.data.item;
    recordDrafts = {
      ...recordDrafts,
      [kind]: {
        identity: boundary.identity,
        recordId: id,
        phase: "editing",
        name: item.name,
        description:
          detailState.data.kind === "service-category"
            ? (detailState.data.item.description ?? "")
            : "",
        statusAction: null,
        validationError: null,
        error: null,
        reconcileError: null,
      },
    };
    emit();
  }

  function updateEditDraftField(
    kind: MasterDataKind,
    field: "name" | "description",
    value: string,
  ) {
    const current = recordDrafts[kind];
    if (current.phase !== "editing") return;
    recordDrafts = {
      ...recordDrafts,
      [kind]: {
        ...current,
        name: field === "name" ? value : current.name,
        description:
          kind === "service-category" && field === "description"
            ? value
            : current.description,
        validationError: null,
        error: null,
      },
    };
    emit();
  }

  function cancelRecordDraft(kind: MasterDataKind) {
    const phase = recordDrafts[kind].phase;
    if (
      phase === "submitting-update" ||
      phase === "submitting-status" ||
      phase === "reconciling" ||
      phase === "unknown"
    ) {
      return;
    }
    recordDrafts = { ...recordDrafts, [kind]: EMPTY_RECORD_DRAFT };
    emit();
  }

  async function submitUpdate(kind: MasterDataKind, id: string) {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    const activeIdentity = boundary.identity;

    // Centralized controller write guard (blocks uncertain records & create candidates)
    if (getRecordWriteLockForIdentity(activeIdentity, kind, id) !== null) {
      clearInteractiveDraftIfLocked(kind, id);
      emit();
      return;
    }

    const draft = recordDrafts[kind];
    if (draft.phase !== "editing" || draft.recordId !== id) return;

    const currentRecord = findCurrentRecord(kind, id);
    if (!currentRecord) return;

    let payload: Readonly<{ name?: string; description?: string | null }>;
    let sourceSnapshot: Readonly<{ name: string; description?: string | null }>;

    if (currentRecord.kind === "service-category") {
      const built = buildServiceCategoryUpdatePayload(
        currentRecord.item,
        draft.name,
        draft.description,
      );
      if (!built.ok) {
        recordDrafts = {
          ...recordDrafts,
          [kind]: {
            ...draft,
            validationError: built.message,
            error: null,
          },
        };
        emit();
        return;
      }
      payload = Object.freeze({ ...built.payload });
      sourceSnapshot = Object.freeze({
        name: currentRecord.item.name,
        description: currentRecord.item.description,
      });
    } else {
      const built = buildPetTypeUpdatePayload(currentRecord.item, draft.name);
      if (!built.ok) {
        recordDrafts = {
          ...recordDrafts,
          [kind]: {
            ...draft,
            validationError: built.message,
            error: null,
          },
        };
        emit();
        return;
      }
      payload = Object.freeze({ ...built.payload });
      sourceSnapshot = Object.freeze({ name: currentRecord.item.name });
    }

    const key = masterDataRecordKey(kind, id);
    const metadata: MasterDataRecordPendingMetadata = {
      kind,
      id,
      displayName: currentRecord.item.name,
      operationType: "update",
      submittedPayload: payload,
      sourceSnapshot,
    };

    // Final write lock check right before coordinator acquire & API dispatch
    if (getRecordWriteLockForIdentity(activeIdentity, kind, id) !== null) {
      return;
    }
    const started = recordMutationCoordinator.begin(
      activeIdentity,
      key,
      metadata,
    );
    if (!started.ok) return;

    recordDrafts = {
      ...recordDrafts,
      [kind]: {
        ...draft,
        identity: activeIdentity,
        recordId: id,
        phase: "submitting-update",
        validationError: null,
        error: null,
        reconcileError: null,
      },
    };
    feedback = null;
    emit();

    try {
      const updatedRecord: MasterDataDetailRecord =
        kind === "service-category"
          ? {
              kind: "service-category",
              item: await deps.api.updateAdminServiceCategory(
                id,
                payload as UpdateAdminServiceCategoryInput,
                { signal: started.signal },
              ),
            }
          : {
              kind: "pet-type",
              item: await deps.api.updateAdminPetType(
                id,
                payload as UpdateAdminPetTypeInput,
                { signal: started.signal },
              ),
            };

      recordMutationCoordinator.finish(started.attemptId);
      if (started.signal.aborted || boundary.identity !== activeIdentity) {
        return;
      }

      batch(() => {
        pendingRecordUncertain = clearPendingUncertain(
          pendingRecordUncertain,
          activeIdentity,
          key,
        );
        deps.onInvalidateCache?.(kind, id);
        if (selectedTarget?.kind === kind && selectedTarget.id === id) {
          supersedeDetailLoaderAndSetState({
            identity: activeIdentity,
            targetKey: key,
            status: "ready",
            data: updatedRecord,
            error: null,
          });
        }
        recordDrafts = { ...recordDrafts, [kind]: EMPTY_RECORD_DRAFT };
        feedback = {
          tone: "success",
          message: formatMessage(vi.admin.categories.live.feedback.updated, {
            kind: masterDataKindLabel(kind),
            id,
            name: updatedRecord.item.name,
          }),
        };
        emit();
      });

      if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
        await reloadList(kind);
      }
    } catch (err) {
      recordMutationCoordinator.finish(started.attemptId);
      if (isRequestCancelled(err) || started.signal.aborted) return;
      if (boundary.identity !== activeIdentity) return;

      const info = classifyAdminError(err, updateOperationForKind(kind));
      applyCooldown(info);

      if (info.code === "SESSION_ENDED") {
        batch(() => {
          purgeAllPrivateState();
          emit();
        });
        return;
      }
      if (info.code === "FORBIDDEN_ROLE") {
        handleForbiddenRole();
        return;
      }

      if (info.outcome === "unknown") {
        const entry: MasterDataRecordPendingEntry = {
          key,
          identity: activeIdentity,
          metadata,
          error: info,
          recordedAtMs: now(),
        };
        batch(() => {
          pendingRecordUncertain = recordPendingUncertain(
            pendingRecordUncertain,
            entry,
          );
          deps.onInvalidateCache?.(kind, id);
          recordDrafts = {
            ...recordDrafts,
            [kind]: draftFromPendingRecordEntry(entry),
          };
          emit();
        });
        return;
      }

      if (isNotFoundMasterDataError(kind, info.code)) {
        batch(() => {
          pendingRecordUncertain = clearPendingUncertain(
            pendingRecordUncertain,
            activeIdentity,
            key,
          );
          deps.onInvalidateCache?.(kind, id);
          if (selectedTarget?.kind === kind && selectedTarget.id === id) {
            supersedeDetailLoaderAndSetState({
              identity: activeIdentity,
              targetKey: key,
              status: "not-found",
              data: null,
              error: info,
            });
          }
          recordDrafts = { ...recordDrafts, [kind]: EMPTY_RECORD_DRAFT };
          feedback = {
            tone: "error",
            message: formatMessage(
              vi.admin.categories.live.feedback.notFoundSynced,
              { message: getAdminErrorMessage(info) },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await reloadList(kind);
        }
        return;
      }

      // 409 duplicate / 400 validation / 429 rate limit: keep edit draft open
      batch(() => {
        if (isDuplicateMasterDataError(info.code)) {
          deps.onInvalidateCache?.(kind, id);
        }
        recordDrafts = {
          ...recordDrafts,
          [kind]: {
            ...recordDrafts[kind],
            phase: "editing",
            error: info,
          },
        };
        emit();
      });

      if (
        isDuplicateMasterDataError(info.code) &&
        isEffectiveCanFetch() &&
        boundary.identity === activeIdentity
      ) {
        await reloadList(kind);
      }
    }
  }

  function beginStatusAction(
    kind: MasterDataKind,
    id: string,
    action: MasterDataStatusAction,
  ) {
    if (
      !isEffectiveCanFetch() ||
      !boundary.identity ||
      recordMutationCoordinator.isBusy()
    ) {
      return;
    }
    if (getRecordWriteLockForIdentity(boundary.identity, kind, id) !== null) {
      return;
    }
    if (
      !selectedTarget ||
      selectedTarget.kind !== kind ||
      selectedTarget.id !== id ||
      detailState.status !== "ready" ||
      !detailState.data ||
      detailState.data.kind !== kind ||
      detailState.data.item.id !== id
    ) {
      return;
    }
    const expected = getMasterDataStatusActionOption(
      detailState.data.item.status,
    );
    if (expected.action !== action) return;

    recordDrafts = {
      ...recordDrafts,
      [kind]: {
        identity: boundary.identity,
        recordId: id,
        phase: "confirming-status",
        name: "",
        description: "",
        statusAction: action,
        validationError: null,
        error: null,
        reconcileError: null,
      },
    };
    emit();
  }

  async function submitStatusAction(
    kind: MasterDataKind,
    id: string,
    action: MasterDataStatusAction,
  ) {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    const activeIdentity = boundary.identity;

    // Centralized controller write guard (blocks uncertain records & create candidates)
    if (getRecordWriteLockForIdentity(activeIdentity, kind, id) !== null) {
      clearInteractiveDraftIfLocked(kind, id);
      emit();
      return;
    }

    const currentRecord = findCurrentRecord(kind, id);
    const fromStatus: AdminMasterDataStatus =
      currentRecord?.item.status ??
      (action === "activate" ? "INACTIVE" : "ACTIVE");
    const targetStatus: AdminMasterDataStatus =
      action === "activate" ? "ACTIVE" : "INACTIVE";

    if (currentRecord) {
      const allowed = getMasterDataStatusActionOption(currentRecord.item.status);
      if (allowed.action !== action) return;
    }

    const key = masterDataRecordKey(kind, id);
    const metadata: MasterDataRecordPendingMetadata = {
      kind,
      id,
      displayName: currentRecord?.item.name ?? `#${id}`,
      operationType: "status",
      statusAction: action,
      fromStatus,
      targetStatus,
    };

    // Final write lock check immediately before coordinator acquire & API dispatch
    if (getRecordWriteLockForIdentity(activeIdentity, kind, id) !== null) {
      return;
    }
    const started = recordMutationCoordinator.begin(
      activeIdentity,
      key,
      metadata,
    );
    if (!started.ok) return;

    recordDrafts = {
      ...recordDrafts,
      [kind]: {
        identity: activeIdentity,
        recordId: id,
        phase: "submitting-status",
        name: "",
        description: "",
        statusAction: action,
        validationError: null,
        error: null,
        reconcileError: null,
      },
    };
    feedback = null;
    emit();

    try {
      const updatedRecord: MasterDataDetailRecord =
        kind === "service-category"
          ? {
              kind: "service-category",
              item:
                action === "activate"
                  ? await deps.api.activateAdminServiceCategory(id, {
                      signal: started.signal,
                    })
                  : await deps.api.deactivateAdminServiceCategory(id, {
                      signal: started.signal,
                    }),
            }
          : {
              kind: "pet-type",
              item:
                action === "activate"
                  ? await deps.api.activateAdminPetType(id, {
                      signal: started.signal,
                    })
                  : await deps.api.deactivateAdminPetType(id, {
                      signal: started.signal,
                    }),
            };

      recordMutationCoordinator.finish(started.attemptId);
      if (started.signal.aborted || boundary.identity !== activeIdentity) {
        return;
      }

      batch(() => {
        pendingRecordUncertain = clearPendingUncertain(
          pendingRecordUncertain,
          activeIdentity,
          key,
        );
        deps.onInvalidateCache?.(kind, id);
        if (selectedTarget?.kind === kind && selectedTarget.id === id) {
          supersedeDetailLoaderAndSetState({
            identity: activeIdentity,
            targetKey: key,
            status: "ready",
            data: updatedRecord,
            error: null,
          });
        }
        recordDrafts = { ...recordDrafts, [kind]: EMPTY_RECORD_DRAFT };
        feedback = {
          tone: "success",
          message: formatMessage(
            vi.admin.categories.live.feedback.statusUpdated,
            {
              kind: masterDataKindLabel(kind),
              id,
              status:
                ADMIN_MASTER_DATA_STATUS_META[updatedRecord.item.status].label,
            },
          ),
        };
        emit();
      });

      if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
        await reloadList(kind);
      }
    } catch (err) {
      recordMutationCoordinator.finish(started.attemptId);
      if (isRequestCancelled(err) || started.signal.aborted) return;
      if (boundary.identity !== activeIdentity) return;

      const info = classifyAdminError(
        err,
        statusOperationForKind(kind, action),
      );
      applyCooldown(info);

      if (info.code === "SESSION_ENDED") {
        batch(() => {
          purgeAllPrivateState();
          emit();
        });
        return;
      }
      if (info.code === "FORBIDDEN_ROLE") {
        handleForbiddenRole();
        return;
      }

      if (info.outcome === "unknown") {
        const entry: MasterDataRecordPendingEntry = {
          key,
          identity: activeIdentity,
          metadata,
          error: info,
          recordedAtMs: now(),
        };
        batch(() => {
          pendingRecordUncertain = recordPendingUncertain(
            pendingRecordUncertain,
            entry,
          );
          deps.onInvalidateCache?.(kind, id);
          recordDrafts = {
            ...recordDrafts,
            [kind]: draftFromPendingRecordEntry(entry),
          };
          emit();
        });
        return;
      }

      if (isStatusConflictMasterDataError(info.code)) {
        batch(() => {
          deps.onInvalidateCache?.(kind, id);
          recordDrafts = { ...recordDrafts, [kind]: EMPTY_RECORD_DRAFT };
          feedback = {
            tone: "warning",
            message: formatMessage(
              vi.admin.categories.live.feedback.conflictSynced,
              { message: getAdminErrorMessage(info) },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await Promise.all([
            detailLoader.selectAndLoad(
              activeIdentity,
              encodeDetailKey(kind, id),
            ),
            reloadList(kind),
          ]);
        }
        return;
      }

      if (isNotFoundMasterDataError(kind, info.code)) {
        batch(() => {
          pendingRecordUncertain = clearPendingUncertain(
            pendingRecordUncertain,
            activeIdentity,
            key,
          );
          deps.onInvalidateCache?.(kind, id);
          if (selectedTarget?.kind === kind && selectedTarget.id === id) {
            supersedeDetailLoaderAndSetState({
              identity: activeIdentity,
              targetKey: key,
              status: "not-found",
              data: null,
              error: info,
            });
          }
          recordDrafts = { ...recordDrafts, [kind]: EMPTY_RECORD_DRAFT };
          feedback = {
            tone: "error",
            message: formatMessage(
              vi.admin.categories.live.feedback.notFoundSynced,
              { message: getAdminErrorMessage(info) },
            ),
          };
          emit();
        });
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await reloadList(kind);
        }
        return;
      }

      recordDrafts = {
        ...recordDrafts,
        [kind]: {
          identity: activeIdentity,
          recordId: id,
          phase: "confirming-status",
          name: "",
          description: "",
          statusAction: action,
          validationError: null,
          error: info,
          reconcileError: null,
        },
      };
      emit();
    }
  }

  async function reconcileRecordUnknown(kind: MasterDataKind, id: string) {
    if (!isEffectiveCanFetch() || !boundary.identity || isCoolingDown()) return;
    const activeIdentity = boundary.identity;
    const key = masterDataRecordKey(kind, id);
    if (reconcileRecordAttempt?.key === key) return;

    const entry = getPendingUncertain(
      pendingRecordUncertain,
      activeIdentity,
      key,
    );
    if (!entry) return;

    // Cancel any older in-flight detailLoader GET immediately so it cannot
    // race with or overwrite this explicit recovery observation, while
    // remembering whether a detail read was superseded in case 503 interrupts recovery.
    const hadInterruptedRead =
      interruptedDetailRead?.identity === activeIdentity &&
      interruptedDetailRead?.targetKey === key;
    interruptedDetailRead = null;
    const replacedDetailRead =
      cancelInFlightDetailLoader() || hadInterruptedRead;

    const controller = new AbortController();
    const attempt = {
      identity: activeIdentity,
      key,
      entry,
      controller,
      replacedDetailRead,
    };
    reconcileRecordAttempt = attempt;

    const ownsAttempt = () =>
      reconcileRecordAttempt === attempt &&
      !controller.signal.aborted &&
      boundary.identity === activeIdentity &&
      getPendingUncertain(pendingRecordUncertain, activeIdentity, key) ===
        entry;
    const ownsDetail = () =>
      ownsAttempt() &&
      selectedTarget?.kind === kind &&
      selectedTarget.id === id;

    recordDrafts = {
      ...recordDrafts,
      [kind]: {
        ...draftFromPendingRecordEntry(entry),
        phase: "reconciling",
        reconcileError: null,
      },
    };
    emit();

    try {
      const serverRecord: MasterDataDetailRecord =
        kind === "service-category"
          ? {
              kind: "service-category",
              item: await deps.api.getAdminServiceCategory(id, {
                signal: controller.signal,
              }),
            }
          : {
              kind: "pet-type",
              item: await deps.api.getAdminPetType(id, {
                signal: controller.signal,
              }),
            };

      if (!ownsDetail()) return;

      const kindLabel = masterDataKindLabel(kind);
      let outcome:
        | AdminMasterDataUpdateReconcileOutcome
        | AdminStatusMutationReconcileOutcome;
      let fb: MasterDataFeedback;

      if (entry.metadata.operationType === "status") {
        outcome = reconcileAdminStatusMutation(
          serverRecord.item.status,
          entry.metadata.fromStatus,
          entry.metadata.targetStatus,
        );
        const actionLabel =
          entry.metadata.statusAction === "activate"
            ? vi.admin.categories.live.actions.activate
            : vi.admin.categories.live.actions.deactivate;
        const statusLabel =
          ADMIN_MASTER_DATA_STATUS_META[serverRecord.item.status].label;

        fb =
          outcome === "target-observed"
            ? {
                tone: "warning",
                message: formatMessage(
                  vi.admin.categories.live.feedback
                    .reconcileStatusTargetObserved,
                  {
                    kind: kindLabel,
                    id,
                    status: statusLabel,
                    action: actionLabel,
                  },
                ),
              }
            : outcome === "source-observed"
              ? {
                  tone: "warning",
                  message: formatMessage(
                    vi.admin.categories.live.feedback
                      .reconcileStatusSourceObserved,
                    {
                      kind: kindLabel,
                      id,
                      status: statusLabel,
                      action: actionLabel,
                    },
                  ),
                }
              : {
                  tone: "warning",
                  message: formatMessage(
                    vi.admin.categories.live.feedback
                      .reconcileStatusOtherObserved,
                    { kind: kindLabel, id, status: statusLabel },
                  ),
                };
      } else {
        outcome = reconcileMasterDataUpdate(
          serverRecord.item,
          entry.metadata.submittedPayload,
          entry.metadata.sourceSnapshot,
        );
        fb =
          outcome === "target-observed"
            ? {
                tone: "warning",
                message: formatMessage(
                  vi.admin.categories.live.feedback
                    .reconcileUpdateTargetObserved,
                  { kind: kindLabel, id },
                ),
              }
            : outcome === "source-observed"
              ? {
                  tone: "warning",
                  message: formatMessage(
                    vi.admin.categories.live.feedback
                      .reconcileUpdateSourceObserved,
                    { kind: kindLabel, id },
                  ),
                }
              : {
                  tone: "warning",
                  message: formatMessage(
                    vi.admin.categories.live.feedback
                      .reconcileUpdateOtherObserved,
                    { kind: kindLabel, id },
                  ),
                };
      }

      batch(() => {
        // Keep pendingRecordUncertain intact; record observation separately without mutating payload.
        absorbObservedItems(kind, activeIdentity, [serverRecord.item]);
        recordObservations = {
          ...recordObservations,
          [key]: {
            outcome,
            observedRecord: serverRecord,
            observedAtMs: now(),
          },
        };
        deps.onInvalidateCache?.(kind, id);
        supersedeDetailLoaderAndSetState({
          identity: activeIdentity,
          targetKey: key,
          status: "ready",
          data: serverRecord,
          error: null,
        });
        recordDrafts = {
          ...recordDrafts,
          [kind]: draftFromPendingRecordEntry(entry),
        };
        feedback = fb;
        emit();
      });

      if (reconcileRecordAttempt === attempt) {
        reconcileRecordAttempt = null;
      }

      if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
        await reloadList(kind);
      }
    } catch (err) {
      if (!ownsDetail()) return;
      if (isRequestCancelled(err)) {
        if (detailState.status === "loading" && detailState.targetKey === key) {
          detailState = {
            ...detailState,
            status: detailState.data ? "ready" : "idle",
          };
        }
        recordDrafts = {
          ...recordDrafts,
          [kind]: draftFromPendingRecordEntry(entry),
        };
        emit();
        return;
      }

      const info = classifyAdminError(err, getOperationForKind(kind));
      applyCooldown(info);

      if (info.code === "SESSION_ENDED") {
        batch(() => {
          purgeAllPrivateState();
          emit();
        });
        return;
      }
      if (info.code === "FORBIDDEN_ROLE") {
        handleForbiddenRole();
        return;
      }

      if (isNotFoundMasterDataError(kind, info.code)) {
        batch(() => {
          recordObservations = {
            ...recordObservations,
            [key]: {
              outcome: "not-found",
              observedRecord: null,
              observedAtMs: now(),
            },
          };
          deps.onInvalidateCache?.(kind, id);
          supersedeDetailLoaderAndSetState({
            identity: activeIdentity,
            targetKey: key,
            status: "not-found",
            data: null,
            error: info,
          });
          recordDrafts = {
            ...recordDrafts,
            [kind]: draftFromPendingRecordEntry(entry),
          };
          feedback = {
            tone: "error",
            message: formatMessage(
              vi.admin.categories.live.feedback.reconcileNotFound,
              { kind: masterDataKindLabel(kind), id },
            ),
          };
          emit();
        });
        if (reconcileRecordAttempt === attempt) {
          reconcileRecordAttempt = null;
        }
        if (isEffectiveCanFetch() && boundary.identity === activeIdentity) {
          await reloadList(kind);
        }
        return;
      }

      if (detailState.status === "loading" && detailState.targetKey === key) {
        detailState = {
          ...detailState,
          status: "error",
          error: info,
        };
      }
      recordDrafts = {
        ...recordDrafts,
        [kind]: {
          ...draftFromPendingRecordEntry(entry),
          phase: "unknown",
          reconcileError: info,
        },
      };
      emit();
    } finally {
      if (reconcileRecordAttempt === attempt) {
        reconcileRecordAttempt = null;
      }
    }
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
    setStatusFilter,
    reloadList,
    reloadAll,
    recheckAfterForbiddenRole,
    getRecordWriteLock,
    openCreateDialog,
    closeCreateDialog,
    updateCreateDraftField,
    submitCreate,
    reconcileCreateUnknown,
    openRecord,
    closeRecord,
    retryDetail,
    beginEdit,
    updateEditDraftField,
    cancelRecordDraft,
    submitUpdate,
    beginStatusAction,
    submitStatusAction,
    reconcileRecordUnknown,
  };
}
