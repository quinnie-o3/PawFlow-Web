import { vi } from "@/lib/locale";
import { matchesSearch, normalizeSearch } from "@/lib/search";
import { validId } from "../public-catalog/query";
import type {
  ProviderApiErrorInfo,
  ProviderStaffMember,
  ProviderStaffStatus,
} from "../provider-workspace/liveApi";

export type StaffFilterStatus = "ALL" | ProviderStaffStatus;

export type StaffFilters = Readonly<{
  query: string;
  status: StaffFilterStatus;
}>;

export const INITIAL_STAFF_FILTERS: StaffFilters = {
  query: "",
  status: "ALL",
};

export type StaffDialogMode = "create" | "edit" | "deactivate" | "reactivate";

export type StaffDraft = Readonly<{
  userId: string;
  position: string;
}>;

export type StaffDraftErrors = Partial<Record<keyof StaffDraft, string>>;

export type StaffUncertainSpec =
  | Readonly<{
      kind: "create";
      preSubmitIds: readonly string[];
      userId: string;
      position: string | null;
    }>
  | Readonly<{
      kind: "edit";
      staffId: string;
      expectedPosition: string | null;
    }>
  | Readonly<{
      kind: "deactivate";
      staffId: string;
    }>
  | Readonly<{
      kind: "reactivate";
      staffId: string;
    }>;

export type StaffEditorState = Readonly<{
  identity: string;
  mode: StaffDialogMode;
  staffId: string | null;
  targetUserId: string | null;
  draft: StaffDraft;
  errors: StaffDraftErrors;
  submitting: boolean;
  reconciling: boolean;
  error: ProviderApiErrorInfo | null;
  uncertain: StaffUncertainSpec | null;
  reconcileNote: string | null;
}>;

export type StaffPendingUncertain = Readonly<{
  identity: string;
  mode: StaffDialogMode;
  staffId: string | null;
  targetUserId: string | null;
  draft: StaffDraft;
  uncertain: StaffUncertainSpec;
  error: ProviderApiErrorInfo | null;
  reconcileNote: string | null;
}>;

export type StaffDialogSessionState = Readonly<{
  dialogOpen: boolean;
  editor: StaffEditorState | null;
  pendingUncertain: StaffPendingUncertain | null;
}>;

export const INITIAL_STAFF_DIALOG_SESSION: StaffDialogSessionState = {
  dialogOpen: false,
  editor: null,
  pendingUncertain: null,
};

export type StaffSummary = Readonly<{
  total: number;
  active: number;
  inactive: number;
}>;

export function normalizePositionInput(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

export function validateCreateStaffDraft(draft: StaffDraft): StaffDraftErrors {
  const errors: StaffDraftErrors = {};
  const trimmedUserId = draft.userId.trim();
  if (!validId(trimmedUserId)) {
    errors.userId = vi.provider.staff.dialog.validation.userId;
  }
  const trimmedPos = draft.position.trim();
  if (trimmedPos.length > 100) {
    errors.position = vi.provider.staff.dialog.validation.position;
  }
  return errors;
}

export function validateEditStaffDraft(draft: StaffDraft): StaffDraftErrors {
  const errors: StaffDraftErrors = {};
  const trimmedPos = draft.position.trim();
  if (trimmedPos.length > 100) {
    errors.position = vi.provider.staff.dialog.validation.position;
  }
  return errors;
}

export function summarizeProviderStaff(
  items: readonly ProviderStaffMember[],
): StaffSummary {
  let active = 0;
  let inactive = 0;
  for (const item of items) {
    if (item.status === "ACTIVE") active += 1;
    else inactive += 1;
  }
  return { total: items.length, active, inactive };
}

export function filterProviderStaff(
  items: readonly ProviderStaffMember[],
  filters: StaffFilters,
): ProviderStaffMember[] {
  const normalizedQuery = normalizeSearch(filters.query);
  return items.filter((item) => {
    if (filters.status !== "ALL" && item.status !== filters.status) {
      return false;
    }
    return matchesSearch(normalizedQuery, [
      item.id,
      item.userId,
      item.position ?? "",
    ]);
  });
}

export function buildStaffEditorFromPending(
  pending: StaffPendingUncertain,
): StaffEditorState {
  return {
    identity: pending.identity,
    mode: pending.mode,
    staffId: pending.staffId,
    targetUserId: pending.targetUserId,
    draft: pending.draft,
    errors: {},
    submitting: false,
    reconciling: false,
    error: pending.error,
    uncertain: pending.uncertain,
    reconcileNote: pending.reconcileNote,
  };
}

export function openStaffDialogSession(
  current: StaffDialogSessionState,
  identity: string,
  mode: StaffDialogMode,
  member?: ProviderStaffMember,
): StaffDialogSessionState {
  if (
    current.pendingUncertain &&
    current.pendingUncertain.identity === identity
  ) {
    return {
      ...current,
      dialogOpen: true,
      editor: buildStaffEditorFromPending(current.pendingUncertain),
    };
  }
  return {
    dialogOpen: true,
    pendingUncertain: null,
    editor: {
      identity,
      mode,
      staffId: member?.id ?? null,
      targetUserId: member?.userId ?? null,
      draft: {
        userId: member?.userId ?? "",
        position: member?.position ?? "",
      },
      errors: {},
      submitting: false,
      reconciling: false,
      error: null,
      uncertain: null,
      reconcileNote: null,
    },
  };
}

export function reopenPendingStaffUncertainSession(
  current: StaffDialogSessionState,
  identity: string,
): StaffDialogSessionState {
  if (
    !current.pendingUncertain ||
    current.pendingUncertain.identity !== identity
  ) {
    return current;
  }
  return {
    ...current,
    dialogOpen: true,
    editor: buildStaffEditorFromPending(current.pendingUncertain),
  };
}

export function closeStaffDialogSession(
  current: StaffDialogSessionState,
): StaffDialogSessionState {
  if (current.pendingUncertain) {
    return {
      dialogOpen: false,
      editor: null,
      pendingUncertain: current.pendingUncertain,
    };
  }
  return INITIAL_STAFF_DIALOG_SESSION;
}

export function enterStaffUncertainSession(
  current: StaffDialogSessionState,
  params: Readonly<{
    identity: string;
    mode: StaffDialogMode;
    staffId: string | null;
    targetUserId: string | null;
    draft: StaffDraft;
    uncertain: StaffUncertainSpec;
    error: ProviderApiErrorInfo;
  }>,
): StaffDialogSessionState {
  const pending: StaffPendingUncertain = {
    identity: params.identity,
    mode: params.mode,
    staffId: params.staffId,
    targetUserId: params.targetUserId,
    draft: params.draft,
    uncertain: params.uncertain,
    error: params.error,
    reconcileNote: null,
  };
  return {
    dialogOpen: current.dialogOpen,
    pendingUncertain: pending,
    editor: current.dialogOpen ? buildStaffEditorFromPending(pending) : null,
  };
}

export function keepStaffUncertainOnReconcile(
  current: StaffDialogSessionState,
  identity: string,
  note: string,
  error: ProviderApiErrorInfo | null = null,
): StaffDialogSessionState {
  if (
    !current.pendingUncertain ||
    current.pendingUncertain.identity !== identity
  ) {
    return current;
  }
  const nextPending: StaffPendingUncertain = {
    ...current.pendingUncertain,
    error,
    reconcileNote: note,
  };
  return {
    dialogOpen: current.dialogOpen,
    pendingUncertain: nextPending,
    editor: current.dialogOpen
      ? buildStaffEditorFromPending(nextPending)
      : null,
  };
}

export type StaffCreateReconcileResult =
  | Readonly<{ outcome: "created"; staff: ProviderStaffMember }>
  | Readonly<{ outcome: "no-candidate-observed" }>;

export function reconcileStaffCreate(
  spec: Extract<StaffUncertainSpec, { kind: "create" }>,
  serverItems: readonly ProviderStaffMember[],
): StaffCreateReconcileResult {
  const previousIds = new Set(spec.preSubmitIds);
  const created = serverItems.find(
    (item) => item.userId === spec.userId && !previousIds.has(item.id),
  );
  if (created) {
    return { outcome: "created", staff: created };
  }
  return { outcome: "no-candidate-observed" };
}

export type StaffMutationReconcileResult =
  | Readonly<{ outcome: "applied"; staff: ProviderStaffMember }>
  | Readonly<{ outcome: "source-observed"; staff: ProviderStaffMember }>
  | Readonly<{ outcome: "not-found" }>;

export function reconcileStaffMutation(
  spec: Exclude<StaffUncertainSpec, { kind: "create" }>,
  serverItems: readonly ProviderStaffMember[],
): StaffMutationReconcileResult {
  const found = serverItems.find((item) => item.id === spec.staffId);
  if (!found) {
    return { outcome: "not-found" };
  }
  if (spec.kind === "edit") {
    return found.position === spec.expectedPosition
      ? { outcome: "applied", staff: found }
      : { outcome: "source-observed", staff: found };
  }
  if (spec.kind === "deactivate") {
    return found.status === "INACTIVE"
      ? { outcome: "applied", staff: found }
      : { outcome: "source-observed", staff: found };
  }
  return found.status === "ACTIVE"
    ? { outcome: "applied", staff: found }
    : { outcome: "source-observed", staff: found };
}
