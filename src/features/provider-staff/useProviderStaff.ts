"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, isRequestCancelled } from "@/lib/api/errors";
import { formatMessage, vi } from "@/lib/locale";
import { snapshot } from "../session/client";
import {
  addProviderStaff,
  classifyProviderError,
  deactivateProviderStaff,
  listProviderStaff,
  updateProviderStaff,
  type ProviderApiErrorInfo,
  type ProviderStaffMember,
} from "../provider-workspace/liveApi";
import {
  getProviderErrorMessage,
  providerSessionIdentityKey,
} from "../provider-workspace/lifecycle";
import { useProviderProfile } from "../provider-workspace/useProviderProfile";
import {
  buildStaffEditorFromPending,
  closeStaffDialogSession,
  enterStaffUncertainSession,
  INITIAL_STAFF_DIALOG_SESSION,
  INITIAL_STAFF_FILTERS,
  keepStaffUncertainOnReconcile,
  normalizePositionInput,
  openStaffDialogSession,
  reconcileStaffCreate,
  reconcileStaffMutation,
  reopenPendingStaffUncertainSession,
  validateCreateStaffDraft,
  validateEditStaffDraft,
  type StaffDialogMode,
  type StaffDialogSessionState,
  type StaffDraft,
  type StaffFilters,
  type StaffUncertainSpec,
} from "./staffLogic";

type StaffListState = Readonly<{
  identity: string | null;
  status: "idle" | "loading" | "ready" | "error";
  staff: readonly ProviderStaffMember[];
  error: ProviderApiErrorInfo | null;
  reloading: boolean;
  refreshError: ProviderApiErrorInfo | null;
}>;

type StaffFeedback = Readonly<{
  identity: string;
  tone: "success" | "warning" | "error";
  message: string;
}>;

const EMPTY_LIST: StaffListState = {
  identity: null,
  status: "idle",
  staff: [],
  error: null,
  reloading: false,
  refreshError: null,
};

export function useProviderStaff() {
  const profileState = useProviderProfile();
  const {
    sessionBoundary,
    status: profileStatus,
    profile,
    permissions,
    markNotFound,
    reload: reloadProfile,
  } = profileState;
  const { canFetchPrivate, identity, resetPrivateState, hidePrivateData } =
    sessionBoundary;
  const isProfileNotFound = profileStatus === "not-found";

  const [listState, setListState] = useState<StaffListState>(EMPTY_LIST);
  const [filters, setFilters] = useState<StaffFilters>(INITIAL_STAFF_FILTERS);
  const [dialogSession, setDialogSession] = useState<StaffDialogSessionState>(
    INITIAL_STAFF_DIALOG_SESSION,
  );
  const [feedback, setFeedback] = useState<StaffFeedback | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  const listControllerRef = useRef<AbortController | null>(null);
  const mutationControllerRef = useRef<AbortController | null>(null);
  const listRequestIdRef = useRef(0);
  const submittingRef = useRef(false);
  const currentIdentityRef = useRef<string | null>(identity);
  const canFetchRef = useRef(canFetchPrivate);
  const lockActionsRef = useRef(sessionBoundary.lockActions);

  useEffect(() => {
    currentIdentityRef.current = identity;
    canFetchRef.current = canFetchPrivate;
    lockActionsRef.current = sessionBoundary.lockActions;
  }, [identity, canFetchPrivate, sessionBoundary.lockActions]);

  useEffect(() => {
    return () => {
      listControllerRef.current?.abort();
      listControllerRef.current = null;
      mutationControllerRef.current?.abort();
      mutationControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const applyCooldown = useCallback((info: ProviderApiErrorInfo) => {
    if (
      info.outcome === "rate-limited" &&
      info.retryAfterSeconds &&
      info.retryAfterSeconds > 0
    ) {
      setCooldownSeconds((prev) =>
        Math.max(prev, info.retryAfterSeconds ?? 0),
      );
    }
  }, []);

  useEffect(() => {
    if (!resetPrivateState) return;
    listRequestIdRef.current++;
    listControllerRef.current?.abort();
    mutationControllerRef.current?.abort();
    listControllerRef.current = null;
    mutationControllerRef.current = null;
    submittingRef.current = false;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setListState(EMPTY_LIST);
      setFilters(INITIAL_STAFF_FILTERS);
      setDialogSession(INITIAL_STAFF_DIALOG_SESSION);
      setFeedback(null);
      setCooldownSeconds(0);
    });
    return () => {
      cancelled = true;
    };
  }, [resetPrivateState]);

  const fetchStaffList = useCallback(
    async (
      mode: "initial" | "refresh",
    ): Promise<
      | { ok: true; staff: ProviderStaffMember[] }
      | { ok: false; aborted: true }
      | { ok: false; aborted: false; error: ProviderApiErrorInfo }
    > => {
      const targetIdentity = currentIdentityRef.current;
      if (!canFetchRef.current || !targetIdentity) {
        return { ok: false, aborted: true };
      }

      const controller = new AbortController();
      listControllerRef.current?.abort();
      listControllerRef.current = controller;
      const requestId = ++listRequestIdRef.current;

      if (mode === "refresh") {
        setListState((current) =>
          current.identity === targetIdentity
            ? { ...current, reloading: true, refreshError: null }
            : {
                identity: targetIdentity,
                status: "loading",
                staff: [],
                error: null,
                reloading: true,
                refreshError: null,
              },
        );
      }

      try {
        const staff = await listProviderStaff({ signal: controller.signal });
        if (
          controller.signal.aborted ||
          listRequestIdRef.current !== requestId ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return { ok: false, aborted: true };
        }
        setListState({
          identity: targetIdentity,
          status: "ready",
          staff,
          error: null,
          reloading: false,
          refreshError: null,
        });
        return { ok: true, staff };
      } catch (err) {
        if (
          isRequestCancelled(err) ||
          controller.signal.aborted ||
          listRequestIdRef.current !== requestId ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return { ok: false, aborted: true };
        }
        const info = classifyProviderError(err, "list-staff");
        applyCooldown(info);
        if (info.outcome === "session-ended") {
          setListState(EMPTY_LIST);
          return { ok: false, aborted: false, error: info };
        }
        if (info.code === "PROVIDER_PROFILE_NOT_FOUND") {
          markNotFound();
          setListState({
            identity: targetIdentity,
            status: "idle",
            staff: [],
            error: info,
            reloading: false,
            refreshError: null,
          });
          return { ok: false, aborted: false, error: info };
        }
        setListState((current) =>
          current.identity === targetIdentity && current.status === "ready"
            ? { ...current, reloading: false, refreshError: info }
            : {
                identity: targetIdentity,
                status: "error",
                staff: [],
                error: info,
                reloading: false,
                refreshError: null,
              },
        );
        return { ok: false, aborted: false, error: info };
      } finally {
        if (listControllerRef.current === controller) {
          listControllerRef.current = null;
        }
      }
    },
    [applyCooldown, markNotFound],
  );

  useEffect(() => {
    if (!canFetchPrivate || !identity || isProfileNotFound) {
      listControllerRef.current?.abort();
      listControllerRef.current = null;
      return;
    }

    const controller = new AbortController();
    listControllerRef.current?.abort();
    listControllerRef.current = controller;
    const requestId = ++listRequestIdRef.current;
    const targetIdentity = identity;

    listProviderStaff({ signal: controller.signal }).then(
      (staff) => {
        if (
          controller.signal.aborted ||
          listRequestIdRef.current !== requestId ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return;
        }
        setListState({
          identity: targetIdentity,
          status: "ready",
          staff,
          error: null,
          reloading: false,
          refreshError: null,
        });
      },
      (err) => {
        if (
          isRequestCancelled(err) ||
          controller.signal.aborted ||
          listRequestIdRef.current !== requestId ||
          currentIdentityRef.current !== targetIdentity
        ) {
          return;
        }
        const info = classifyProviderError(err, "list-staff");
        applyCooldown(info);
        if (info.outcome === "session-ended") {
          setListState(EMPTY_LIST);
          return;
        }
        if (info.code === "PROVIDER_PROFILE_NOT_FOUND") {
          markNotFound();
          setListState({
            identity: targetIdentity,
            status: "idle",
            staff: [],
            error: info,
            reloading: false,
            refreshError: null,
          });
          return;
        }
        setListState((current) =>
          current.identity === targetIdentity && current.status === "ready"
            ? { ...current, reloading: false, refreshError: info }
            : {
                identity: targetIdentity,
                status: "error",
                staff: [],
                error: info,
                reloading: false,
                refreshError: null,
              },
        );
      },
    );

    return () => {
      controller.abort();
      if (listControllerRef.current === controller) {
        listControllerRef.current = null;
      }
    };
  }, [canFetchPrivate, identity, isProfileNotFound, applyCooldown, markNotFound]);

  const canManageResources = Boolean(permissions?.canManageResources);
  const profileReady = profileStatus === "ready" && profile !== null;

  const activeEditor =
    dialogSession.editor !== null &&
    !resetPrivateState &&
    identity !== null &&
    dialogSession.editor.identity === identity
      ? dialogSession.editor
      : null;

  const activePendingUncertain =
    dialogSession.pendingUncertain !== null &&
    !resetPrivateState &&
    identity !== null &&
    dialogSession.pendingUncertain.identity === identity
      ? dialogSession.pendingUncertain
      : null;

  const openDialog = useCallback(
    (mode: StaffDialogMode, member?: ProviderStaffMember) => {
      if (
        submittingRef.current ||
        !canManageResources ||
        !profileReady ||
        lockActionsRef.current ||
        !currentIdentityRef.current
      ) {
        return;
      }
      const targetIdentity = currentIdentityRef.current;
      setFeedback(null);
      setDialogSession((current) =>
        openStaffDialogSession(current, targetIdentity, mode, member),
      );
    },
    [canManageResources, profileReady],
  );

  const reopenPending = useCallback(() => {
    if (
      submittingRef.current ||
      lockActionsRef.current ||
      !currentIdentityRef.current
    ) {
      return;
    }
    const targetIdentity = currentIdentityRef.current;
    setDialogSession((current) =>
      reopenPendingStaffUncertainSession(current, targetIdentity),
    );
  }, []);

  const closeDialog = useCallback(() => {
    if (submittingRef.current) return;
    setDialogSession((current) => closeStaffDialogSession(current));
  }, []);

  const changeDraftField = useCallback(
    (field: keyof StaffDraft, value: string) => {
      setDialogSession((current) => {
        const editor = current.editor;
        if (
          !editor ||
          editor.submitting ||
          editor.reconciling ||
          editor.uncertain !== null ||
          current.pendingUncertain !== null
        ) {
          return current;
        }
        const nextErrors = { ...editor.errors };
        delete nextErrors[field];
        return {
          ...current,
          editor: {
            ...editor,
            draft: { ...editor.draft, [field]: value },
            errors: nextErrors,
            error: null,
            reconcileNote: null,
          },
        };
      });
    },
    [],
  );

  const submitDialog = useCallback(async () => {
    if (
      submittingRef.current ||
      lockActionsRef.current ||
      !canManageResources ||
      !activeEditor ||
      activeEditor.uncertain !== null ||
      activePendingUncertain !== null ||
      cooldownSeconds > 0
    ) {
      return;
    }

    const { mode, draft, staffId, targetUserId, identity: attemptIdentity } =
      activeEditor;

    if (mode === "create") {
      const validation = validateCreateStaffDraft(draft);
      if (validation.userId || validation.position) {
        setDialogSession((current) =>
          current.editor
            ? { ...current, editor: { ...current.editor, errors: validation } }
            : current,
        );
        return;
      }
    } else if (mode === "edit") {
      const validation = validateEditStaffDraft(draft);
      if (validation.position) {
        setDialogSession((current) =>
          current.editor
            ? { ...current, editor: { ...current.editor, errors: validation } }
            : current,
        );
        return;
      }
    }

    const trimmedUserId = draft.userId.trim();
    const normalizedPosition = normalizePositionInput(draft.position);
    const preSubmitIds = listState.staff.map((item) => item.id);
    const uncertainSpec: StaffUncertainSpec =
      mode === "create"
        ? {
            kind: "create",
            preSubmitIds,
            userId: trimmedUserId,
            position: normalizedPosition,
          }
        : mode === "edit"
          ? {
              kind: "edit",
              staffId: staffId!,
              expectedPosition: normalizedPosition,
            }
          : mode === "deactivate"
            ? { kind: "deactivate", staffId: staffId! }
            : { kind: "reactivate", staffId: staffId! };

    const operation =
      mode === "create"
        ? "add-staff"
        : mode === "deactivate"
          ? "deactivate-staff"
          : "update-staff";

    submittingRef.current = true;
    const controller = new AbortController();
    mutationControllerRef.current?.abort();
    mutationControllerRef.current = controller;

    setDialogSession((current) =>
      current.editor && current.editor.identity === attemptIdentity
        ? {
            ...current,
            editor: {
              ...current.editor,
              errors: {},
              submitting: true,
              error: null,
              reconcileNote: null,
            },
          }
        : current,
    );

    try {
      let successMessage = "";
      if (mode === "create") {
        const created = await addProviderStaff(
          { userId: trimmedUserId, position: normalizedPosition },
          { signal: controller.signal },
        );
        successMessage = formatMessage(vi.provider.staff.feedback.created, {
          userId: created.userId,
          staffId: created.id,
        });
      } else if (mode === "edit" && staffId) {
        const updated = await updateProviderStaff(
          staffId,
          { position: normalizedPosition },
          { signal: controller.signal },
        );
        successMessage = formatMessage(vi.provider.staff.feedback.updated, {
          staffId: updated.id,
        });
      } else if (mode === "deactivate" && staffId) {
        await deactivateProviderStaff(staffId, { signal: controller.signal });
        successMessage = formatMessage(vi.provider.staff.feedback.deactivated, {
          staffId,
        });
      } else if (mode === "reactivate" && staffId) {
        const updated = await updateProviderStaff(
          staffId,
          { status: "ACTIVE" },
          { signal: controller.signal },
        );
        successMessage = formatMessage(vi.provider.staff.feedback.reactivated, {
          staffId: updated.id,
        });
      }

      const liveIdentity = providerSessionIdentityKey(snapshot());
      if (
        liveIdentity !== attemptIdentity ||
        currentIdentityRef.current !== attemptIdentity
      ) {
        return;
      }

      if (controller.signal.aborted) {
        setDialogSession((current) =>
          enterStaffUncertainSession(current, {
            identity: attemptIdentity,
            mode,
            staffId,
            targetUserId: targetUserId ?? trimmedUserId,
            draft,
            uncertain: uncertainSpec,
            error: classifyProviderError(new ApiError("network"), operation),
          }),
        );
        return;
      }

      setDialogSession(INITIAL_STAFF_DIALOG_SESSION);
      setFeedback({
        identity: attemptIdentity,
        tone: "success",
        message: successMessage,
      });
      await fetchStaffList("refresh");
    } catch (err) {
      if (isRequestCancelled(err) || controller.signal.aborted) {
        const liveIdentity = providerSessionIdentityKey(snapshot());
        if (liveIdentity !== attemptIdentity) {
          setDialogSession(INITIAL_STAFF_DIALOG_SESSION);
          return;
        }
        setDialogSession((current) =>
          enterStaffUncertainSession(current, {
            identity: attemptIdentity,
            mode,
            staffId,
            targetUserId: targetUserId ?? trimmedUserId,
            draft,
            uncertain: uncertainSpec,
            error: classifyProviderError(new ApiError("network"), operation),
          }),
        );
        return;
      }
      if (
        providerSessionIdentityKey(snapshot()) !== attemptIdentity ||
        currentIdentityRef.current !== attemptIdentity
      ) {
        return;
      }
      const info = classifyProviderError(err, operation);
      applyCooldown(info);
      if (info.outcome === "session-ended") {
        setDialogSession(INITIAL_STAFF_DIALOG_SESSION);
        return;
      }
      if (info.code === "PROVIDER_PROFILE_NOT_FOUND") {
        markNotFound();
        setDialogSession(INITIAL_STAFF_DIALOG_SESSION);
        return;
      }
      if (
        info.code === "PROVIDER_REJECTED_FORBIDDEN" ||
        info.code === "PROVIDER_SUSPENDED_FORBIDDEN"
      ) {
        setDialogSession((current) =>
          current.editor && current.editor.identity === attemptIdentity
            ? {
                ...current,
                editor: { ...current.editor, submitting: false, error: info },
              }
            : current,
        );
        void reloadProfile();
        return;
      }
      if (info.outcome === "unknown") {
        setDialogSession((current) =>
          enterStaffUncertainSession(current, {
            identity: attemptIdentity,
            mode,
            staffId,
            targetUserId: targetUserId ?? trimmedUserId,
            draft,
            uncertain: uncertainSpec,
            error: info,
          }),
        );
        return;
      }
      setDialogSession((current) =>
        current.editor && current.editor.identity === attemptIdentity
          ? {
              ...current,
              editor: { ...current.editor, submitting: false, error: info },
            }
          : current,
      );
      if (info.shouldReconcile) {
        void fetchStaffList("refresh");
      }
    } finally {
      if (mutationControllerRef.current === controller) {
        mutationControllerRef.current = null;
      }
      submittingRef.current = false;
    }
  }, [
    activeEditor,
    activePendingUncertain,
    applyCooldown,
    canManageResources,
    cooldownSeconds,
    fetchStaffList,
    listState.staff,
    markNotFound,
    reloadProfile,
  ]);

  const reconcileUnknown = useCallback(async () => {
    const pending = activePendingUncertain;
    if (
      !pending ||
      submittingRef.current ||
      lockActionsRef.current ||
      cooldownSeconds > 0
    ) {
      return;
    }

    const attemptIdentity = pending.identity;
    submittingRef.current = true;
    setDialogSession((current) => {
      const baseEditor =
        current.editor && current.editor.identity === attemptIdentity
          ? current.editor
          : buildStaffEditorFromPending(pending);
      return {
        ...current,
        editor: {
          ...baseEditor,
          reconciling: true,
          error: null,
          reconcileNote: null,
        },
      };
    });

    try {
      const [profileRes, listRes] = await Promise.all([
        reloadProfile(),
        fetchStaffList("refresh"),
      ]);
      const liveIdentity = providerSessionIdentityKey(snapshot());
      if (
        liveIdentity !== attemptIdentity ||
        currentIdentityRef.current !== attemptIdentity
      ) {
        return;
      }
      if (!listRes.ok) {
        if (listRes.aborted) {
          setDialogSession((current) =>
            current.pendingUncertain
              ? {
                  ...current,
                  editor: current.dialogOpen
                    ? buildStaffEditorFromPending(current.pendingUncertain)
                    : null,
                }
              : current,
          );
          return;
        }
        setDialogSession((current) =>
          keepStaffUncertainOnReconcile(
            current,
            attemptIdentity,
            getProviderErrorMessage(listRes.error, cooldownSeconds),
            listRes.error,
          ),
        );
        return;
      }

      if (
        profileRes.ok &&
        (profileRes.profile.approvalStatus === "REJECTED" ||
          profileRes.profile.approvalStatus === "SUSPENDED")
      ) {
        setDialogSession((current) =>
          keepStaffUncertainOnReconcile(
            current,
            attemptIdentity,
            vi.provider.staff.unknown.lifecycleLocked,
          ),
        );
        return;
      }

      const spec = pending.uncertain;
      if (spec.kind === "create") {
        const outcome = reconcileStaffCreate(spec, listRes.staff);
        if (outcome.outcome === "created") {
          setDialogSession(INITIAL_STAFF_DIALOG_SESSION);
          setFeedback({
            identity: attemptIdentity,
            tone: "success",
            message: formatMessage(vi.provider.staff.unknown.createApplied, {
              userId: outcome.staff.userId,
              staffId: outcome.staff.id,
            }),
          });
          return;
        }
        setDialogSession((current) =>
          keepStaffUncertainOnReconcile(
            current,
            attemptIdentity,
            formatMessage(vi.provider.staff.unknown.createNoCandidate, {
              userId: spec.userId,
            }),
          ),
        );
        return;
      }

      const outcome = reconcileStaffMutation(spec, listRes.staff);
      if (outcome.outcome === "applied") {
        setDialogSession(INITIAL_STAFF_DIALOG_SESSION);
        setFeedback({
          identity: attemptIdentity,
          tone: "success",
          message: formatMessage(vi.provider.staff.unknown.updateApplied, {
            staffId: outcome.staff.id,
          }),
        });
        return;
      }
      if (outcome.outcome === "not-found") {
        setDialogSession(INITIAL_STAFF_DIALOG_SESSION);
        setFeedback({
          identity: attemptIdentity,
          tone: "error",
          message: formatMessage(vi.provider.staff.unknown.notFound, {
            staffId: spec.staffId,
          }),
        });
        return;
      }
      setDialogSession((current) =>
        keepStaffUncertainOnReconcile(
          current,
          attemptIdentity,
          formatMessage(vi.provider.staff.unknown.sourceObserved, {
            staffId: spec.staffId,
          }),
        ),
      );
    } finally {
      submittingRef.current = false;
    }
  }, [
    activePendingUncertain,
    cooldownSeconds,
    fetchStaffList,
    reloadProfile,
  ]);

  const reloadAll = useCallback(async () => {
    if (cooldownSeconds > 0 || lockActionsRef.current) return;
    await Promise.all([reloadProfile(), fetchStaffList("refresh")]);
  }, [cooldownSeconds, fetchStaffList, reloadProfile]);

  const matchesVisibleIdentity =
    !hidePrivateData &&
    !resetPrivateState &&
    identity !== null &&
    listState.identity === identity;

  const listStatus: "idle" | "loading" | "ready" | "error" =
    hidePrivateData || resetPrivateState
      ? "idle"
      : !matchesVisibleIdentity || listState.status === "idle"
        ? profileStatus === "not-found"
          ? "idle"
          : "loading"
        : listState.status;

  const showDialog =
    dialogSession.dialogOpen &&
    activeEditor !== null &&
    !sessionBoundary.closeDialog &&
    !sessionBoundary.hidePrivateData &&
    profileReady;

  return {
    profileState,
    sessionBoundary,
    canManageResources,
    listStatus,
    staff: matchesVisibleIdentity && listState.status === "ready" ? listState.staff : [],
    listError: matchesVisibleIdentity ? listState.error : null,
    refreshError: matchesVisibleIdentity ? listState.refreshError : null,
    reloading: matchesVisibleIdentity ? listState.reloading : false,
    filters,
    setFilters,
    cooldownSeconds,
    showDialog,
    editor: activeEditor,
    pendingUncertain: activePendingUncertain,
    feedback:
      matchesVisibleIdentity && feedback?.identity === identity
        ? feedback
        : null,
    reloadAll,
    retryList: () => void fetchStaffList("refresh"),
    openDialog,
    reopenPending,
    closeDialog,
    changeDraftField,
    submitDialog,
    reconcileUnknown,
  };
}
