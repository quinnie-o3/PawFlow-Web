"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  AlertTriangle,
  ArrowRight,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import { useDebouncedSearch } from "../../../hooks/useDebouncedSearch";
import { formatMessage, vi } from "../../../lib/locale";
import { getPendingUncertain } from "../../../lib/auth/roleBoundary";
import { getAdminErrorMessage } from "../../admin-workspace/liveApi";
import { formatAdminDateTime } from "../../admin-workspace/adminLiveCommon";
import { AdminStatus } from "../../admin-workspace/components/AdminPrimitives";
import AdminLiveDialog from "../../admin-workspace/components/AdminLiveDialog";
import AdminSessionStatus from "../../admin-workspace/components/AdminSessionStatus";
import styles from "../../admin-workspace/admin.module.css";
import localStyles from "../adminCategories.module.css";
import {
  ADMIN_MASTER_DATA_STATUS_META,
  filterAdminPetTypes,
  filterAdminServiceCategories,
  MASTER_DATA_STATUS_ORDER,
  masterDataKindLabel,
  masterDataRecordKey,
  validateMasterDataNameDraft,
  type MasterDataKind,
  type MasterDataStatusFilter,
} from "../adminCategoriesLogic";
import { useAdminCategories } from "../useAdminCategories";
import AdminMasterDataDetails from "./AdminMasterDataDetails";

type ScopedSearchState = Readonly<{
  identity: string | null;
  query: string;
  draft: string;
}>;

const EMPTY_SCOPED_SEARCH: ScopedSearchState = {
  identity: null,
  query: "",
  draft: "",
};

function isComposingEnterKey(
  event: KeyboardEvent<HTMLInputElement>,
  isComposing: boolean,
): boolean {
  if (event.key !== "Enter") return false;
  const native = event.nativeEvent as globalThis.KeyboardEvent & {
    keyCode?: number;
  };
  return (
    isComposing ||
    Boolean(native?.isComposing) ||
    native?.keyCode === 229 ||
    event.keyCode === 229
  );
}

export default function AdminCategoriesPage() {
  const {
    boundary,
    forbiddenRoleState,
    statusFilters,
    serviceCategoriesState,
    petTypesState,
    selectedTarget,
    detailState,
    summaryRecord,
    activeCreateDialogKind,
    createDrafts,
    recordDrafts,
    pendingRecordUncertainMap,
    pendingRecordList,
    pendingRecordKeys,
    pendingCreates,
    pendingCreateList,
    getCandidateIds,
    feedback,
    cooldownSeconds,
    retryingSession,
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
    retrySession,
  } = useAdminCategories();

  const headingId = useId();
  const createNameId = useId();
  const createNameHintId = useId();
  const createNameErrorId = useId();
  const createDescId = useId();

  const categoryComposingRef = useRef(false);
  const petTypeComposingRef = useRef(false);
  const createComposingRef = useRef(false);

  const createEditorSessionKey =
    boundary.mode === "authorized" &&
    forbiddenRoleState === "none" &&
    !boundary.closeDialog &&
    activeCreateDialogKind !== null &&
    boundary.identity !== null &&
    pendingCreates[activeCreateDialogKind]?.identity !== boundary.identity
      ? `${boundary.identity}:${activeCreateDialogKind}`
      : null;

  useEffect(() => {
    createComposingRef.current = false;
  }, [createEditorSessionKey]);

  const [categorySearch, setCategorySearch] =
    useState<ScopedSearchState>(EMPTY_SCOPED_SEARCH);
  const [petTypeSearch, setPetTypeSearch] =
    useState<ScopedSearchState>(EMPTY_SCOPED_SEARCH);

  const activeCategoryQuery =
    boundary.identity !== null && categorySearch.identity === boundary.identity
      ? categorySearch.query
      : "";
  const categoryInputValue =
    boundary.identity !== null && categorySearch.identity === boundary.identity
      ? categorySearch.draft
      : "";

  const activePetTypeQuery =
    boundary.identity !== null && petTypeSearch.identity === boundary.identity
      ? petTypeSearch.query
      : "";
  const petTypeInputValue =
    boundary.identity !== null && petTypeSearch.identity === boundary.identity
      ? petTypeSearch.draft
      : "";

  const debouncedCategoryQuery = useDebouncedSearch(activeCategoryQuery);
  const debouncedPetTypeQuery = useDebouncedSearch(activePetTypeQuery);

  if (boundary.mode !== "authorized" || forbiddenRoleState !== "none") {
    return (
      <AdminSessionStatus
        boundary={boundary}
        forbiddenRoleState={forbiddenRoleState}
        retryingSession={retryingSession}
        cooldownSeconds={cooldownSeconds}
        onRetrySession={() => void retrySession()}
        onRecheckForbiddenRole={() => void recheckAfterForbiddenRole()}
      />
    );
  }

  const t = vi.admin.categories;
  const live = t.live;
  const emptyValue = vi.admin.workspace.common.emptyValue;

  const allCategories = serviceCategoriesState.data ?? [];
  const visibleCategories = filterAdminServiceCategories(
    allCategories,
    debouncedCategoryQuery,
  );
  const allPetTypes = petTypesState.data ?? [];
  const visiblePetTypes = filterAdminPetTypes(
    allPetTypes,
    debouncedPetTypeQuery,
  );

  const categoryCandidateIds = getCandidateIds("service-category");
  const petTypeCandidateIds = getCandidateIds("pet-type");

  const activeCreateDraft = activeCreateDialogKind
    ? createDrafts[activeCreateDialogKind]
    : null;
  const activePendingCreate =
    activeCreateDialogKind &&
    pendingCreates[activeCreateDialogKind]?.identity === boundary.identity
      ? pendingCreates[activeCreateDialogKind]
      : null;

  const isCreateDialogBusy =
    activeCreateDraft !== null &&
    (activeCreateDraft.phase === "preparing" ||
      activeCreateDraft.phase === "submitting" ||
      activeCreateDraft.phase === "reconciling");

  const selectedRecordDraft = selectedTarget
    ? recordDrafts[selectedTarget.kind]
    : null;
  const isDetailDialogBusy =
    selectedRecordDraft !== null &&
    (selectedRecordDraft.phase === "submitting-update" ||
      selectedRecordDraft.phase === "submitting-status" ||
      selectedRecordDraft.phase === "reconciling");

  const isAnyDialogBusy = isCreateDialogBusy || isDetailDialogBusy;

  const showCreateDialog =
    !boundary.closeDialog &&
    activeCreateDialogKind !== null &&
    boundary.identity !== null;

  const showDetailDialog =
    !boundary.closeDialog &&
    selectedTarget !== null &&
    boundary.identity !== null;

  const selectedRecordUncertain =
    selectedTarget !== null
      ? getPendingUncertain(
          pendingRecordUncertainMap,
          boundary.identity,
          masterDataRecordKey(selectedTarget.kind, selectedTarget.id),
        )
      : null;

  const selectedCandidateCreate =
    selectedTarget !== null &&
    pendingCreates[selectedTarget.kind]?.identity === boundary.identity &&
    pendingCreates[selectedTarget.kind]?.candidateIds.has(selectedTarget.id)
      ? pendingCreates[selectedTarget.kind]
      : null;

  const selectedWriteLock =
    selectedTarget !== null
      ? getRecordWriteLock(selectedTarget.kind, selectedTarget.id)
      : null;

  const effectiveSummaryRecord =
    detailState.status === "not-found" ? null : summaryRecord;

  const detailDialogTitle = selectedTarget
    ? (() => {
        const copy =
          selectedTarget.kind === "service-category"
            ? live.serviceCategories
            : live.petTypes;
        const resolvedName =
          detailState.data?.item.name ?? effectiveSummaryRecord?.item.name;
        return resolvedName
          ? formatMessage(copy.detailDialogTitle, {
              id: selectedTarget.id,
              name: resolvedName,
            })
          : formatMessage(copy.detailDialogTitleFallback, {
              id: selectedTarget.id,
            });
      })()
    : "";

  const totalPendingCount = pendingCreateList.length + pendingRecordList.length;

  function clearGroupFilters(kind: MasterDataKind) {
    if (kind === "service-category") {
      categoryComposingRef.current = false;
      setCategorySearch({ identity: boundary.identity, query: "", draft: "" });
    } else {
      petTypeComposingRef.current = false;
      setPetTypeSearch({ identity: boundary.identity, query: "", draft: "" });
    }
    setStatusFilter(kind, "all");
  }

  const createValidation =
    activeCreateDialogKind && activeCreateDraft && !activePendingCreate
      ? validateMasterDataNameDraft(
          activeCreateDialogKind,
          activeCreateDraft.name,
        )
      : null;

  const createLiveError =
    createValidation &&
    !createValidation.valid &&
    createValidation.reason === "too-long"
      ? formatMessage(live.form.nameTooLongDetail, {
          max: createValidation.max,
        })
      : (activeCreateDraft?.validationError ?? null);

  return (
    <div className={styles.page}>
      <header className={styles.intro}>
        <div>
          <h1 id={headingId} tabIndex={-1}>
            {t.title}
          </h1>
          <p>{live.description}</p>
        </div>
        <button
          type="button"
          className={styles.secondaryButton}
          disabled={
            boundary.lockActions ||
            cooldownSeconds > 0 ||
            serviceCategoriesState.status === "loading" ||
            petTypesState.status === "loading"
          }
          onClick={() => void reloadAll()}
        >
          <RefreshCw size={14} aria-hidden="true" /> {live.reloadAll}
        </button>
      </header>

      {totalPendingCount > 0 && (
        <div className={styles.feedbackWarning} role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div className={localStyles.bannerGroup}>
            <p>
              {formatMessage(live.uncertain.pageBanner, {
                count: totalPendingCount,
              })}
            </p>
            <div className={styles.inlineActions}>
              {pendingCreateList.map((entry) => (
                <button
                  key={`create:${entry.kind}`}
                  type="button"
                  className={styles.secondaryButton}
                  disabled={isAnyDialogBusy}
                  onClick={() => openCreateDialog(entry.kind)}
                >
                  {formatMessage(live.uncertain.openPendingCreate, {
                    kind: masterDataKindLabel(entry.kind),
                    name: entry.payload.name,
                  })}
                </button>
              ))}
              {pendingCreateList.flatMap((entry) =>
                Object.values(entry.observedCandidates).map((candidate) => (
                  <button
                    key={`candidate:${entry.kind}:${candidate.id}`}
                    type="button"
                    className={styles.secondaryButton}
                    disabled={isAnyDialogBusy}
                    onClick={() => openRecord(entry.kind, candidate.id)}
                  >
                    {formatMessage(live.uncertain.openCandidate, {
                      kind: masterDataKindLabel(entry.kind),
                      id: candidate.id,
                      name: candidate.name,
                    })}
                  </button>
                )),
              )}
              {pendingRecordList.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  className={styles.secondaryButton}
                  disabled={isAnyDialogBusy}
                  onClick={() =>
                    openRecord(entry.metadata.kind, entry.metadata.id)
                  }
                >
                  {formatMessage(live.uncertain.openPendingRecord, {
                    kind: masterDataKindLabel(entry.metadata.kind),
                    id: entry.metadata.id,
                    name: entry.metadata.displayName,
                  })}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {feedback && !showCreateDialog && !showDetailDialog && (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          className={
            feedback.tone === "success"
              ? styles.feedbackSuccess
              : feedback.tone === "warning"
                ? styles.feedbackWarning
                : styles.feedbackError
          }
        >
          <p>{feedback.message}</p>
        </div>
      )}

      <div className={localStyles.groupStack}>
        {/* Group 1: Service Categories */}
        <section
          className={styles.card}
          aria-labelledby="admin-service-categories-title"
          aria-busy={serviceCategoriesState.status === "loading"}
        >
          <div className={localStyles.groupHeader}>
            <div>
              <h2 id="admin-service-categories-title">
                {live.serviceCategories.sectionTitle}
              </h2>
              <p>{live.serviceCategories.sectionDescription}</p>
            </div>
            <div className={styles.inlineActions}>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={
                  boundary.lockActions ||
                  cooldownSeconds > 0 ||
                  serviceCategoriesState.status === "loading"
                }
                onClick={() => void reloadList("service-category")}
              >
                <RefreshCw size={14} aria-hidden="true" />{" "}
                {live.serviceCategories.reloadList}
              </button>
              <button
                type="button"
                className={styles.primaryButton}
                disabled={
                  boundary.lockActions ||
                  isAnyDialogBusy ||
                  pendingCreates["service-category"]?.identity ===
                    boundary.identity
                }
                onClick={() => openCreateDialog("service-category")}
              >
                <Plus size={14} aria-hidden="true" />{" "}
                {live.serviceCategories.createButton}
              </button>
            </div>
          </div>

          {pendingCreates["service-category"]?.identity ===
            boundary.identity && (
            <p className={styles.lockNote} role="status">
              {live.uncertain.createLockedButtonNote}
            </p>
          )}

          <div className={localStyles.groupControls}>
            <div
              className={styles.tabs}
              role="group"
              aria-label={live.serviceCategories.filterStatusLabel}
            >
              {(["all", ...MASTER_DATA_STATUS_ORDER] as MasterDataStatusFilter[]).map(
                (status) => (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={statusFilters["service-category"] === status}
                    onClick={() => setStatusFilter("service-category", status)}
                  >
                    {status === "all"
                      ? vi.common.actions.all
                      : ADMIN_MASTER_DATA_STATUS_META[status].label}
                  </button>
                ),
              )}
            </div>

            <label className={styles.search}>
              <Search size={15} aria-hidden="true" />
              <span className={styles.srOnly}>
                {live.serviceCategories.searchLabel}
              </span>
              <input
                type="search"
                placeholder={live.serviceCategories.searchPlaceholder}
                value={categoryInputValue}
                onCompositionStart={() => {
                  categoryComposingRef.current = true;
                }}
                onCompositionEnd={(event) => {
                  categoryComposingRef.current = false;
                  const next = event.currentTarget.value;
                  setCategorySearch({
                    identity: boundary.identity,
                    query: next,
                    draft: next,
                  });
                }}
                onChange={(event) => {
                  const next = event.target.value;
                  const native = event.nativeEvent as Event & {
                    isComposing?: boolean;
                  };
                  const composing =
                    categoryComposingRef.current || Boolean(native.isComposing);
                  if (composing) {
                    setCategorySearch({
                      identity: boundary.identity,
                      query: activeCategoryQuery,
                      draft: next,
                    });
                    return;
                  }
                  setCategorySearch({
                    identity: boundary.identity,
                    query: next,
                    draft: next,
                  });
                }}
              />
            </label>

            <p role="status" className={styles.muted}>
              {serviceCategoriesState.status === "ready"
                ? formatMessage(live.serviceCategories.resultCount, {
                    visible: visibleCategories.length,
                    total: allCategories.length,
                  })
                : ""}
            </p>
          </div>

          {serviceCategoriesState.status === "loading" &&
          !serviceCategoriesState.data ? (
            <div className={styles.state} role="status">
              <span className={styles.spinner} aria-hidden="true" />
              {live.serviceCategories.loading}
            </div>
          ) : serviceCategoriesState.status === "error" &&
            !serviceCategoriesState.data ? (
            <div className={styles.state}>
              <h3 role="alert">{live.serviceCategories.loadErrorTitle}</h3>
              {serviceCategoriesState.error && (
                <p>
                  {getAdminErrorMessage(
                    serviceCategoriesState.error,
                    cooldownSeconds,
                  )}
                </p>
              )}
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={boundary.lockActions || cooldownSeconds > 0}
                onClick={() => void reloadList("service-category")}
              >
                {vi.common.actions.retry}
              </button>
            </div>
          ) : visibleCategories.length === 0 ? (
            <div className={styles.state}>
              <h3>
                {allCategories.length > 0
                  ? live.serviceCategories.noResultsTitle
                  : live.serviceCategories.emptyTitle}
              </h3>
              <p>
                {allCategories.length > 0
                  ? live.serviceCategories.noResultsHint
                  : live.serviceCategories.emptyDescription}
              </p>
              {(statusFilters["service-category"] !== "all" ||
                categoryInputValue.trim() !== "") && (
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => clearGroupFilters("service-category")}
                >
                  {live.clearFilters}
                </button>
              )}
            </div>
          ) : (
            <>
              {serviceCategoriesState.status === "error" &&
                serviceCategoriesState.error && (
                  <div className={styles.feedbackError} role="alert">
                    <p>
                      {getAdminErrorMessage(
                        serviceCategoriesState.error,
                        cooldownSeconds,
                      )}
                    </p>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      disabled={boundary.lockActions || cooldownSeconds > 0}
                      onClick={() => void reloadList("service-category")}
                    >
                      {vi.common.actions.retry}
                    </button>
                  </div>
                )}
              <div
                className={styles.tableFrame}
                tabIndex={0}
                role="region"
                aria-label={live.serviceCategories.tableLabel}
              >
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{live.columns.id}</th>
                      <th scope="col">{live.columns.name}</th>
                      <th scope="col">{live.columns.description}</th>
                      <th scope="col">{live.columns.updatedAt}</th>
                      <th scope="col">{live.columns.status}</th>
                      <th scope="col">{live.columns.action}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleCategories.map((category) => {
                      const recKey = masterDataRecordKey(
                        "service-category",
                        category.id,
                      );
                      const isRecordPending = pendingRecordKeys.has(recKey);
                      const isCandidate = categoryCandidateIds.has(category.id);
                      return (
                        <tr key={category.id}>
                          <td>
                            <span className={styles.idTag}>#{category.id}</span>
                          </td>
                          <th scope="row">{category.name}</th>
                          <td className={localStyles.descriptionCell}>
                            {category.description ?? emptyValue}
                          </td>
                          <td>{formatAdminDateTime(category.updatedAt)}</td>
                          <td>
                            <span className={styles.badgeStack}>
                              <AdminStatus
                                status={
                                  ADMIN_MASTER_DATA_STATUS_META[category.status]
                                }
                              />
                              {isRecordPending && (
                                <span
                                  className={`${styles.badge} ${styles.warning}`}
                                >
                                  {vi.admin.workspace.common.uncertainBadge}
                                </span>
                              )}
                              {isCandidate && (
                                <span
                                  className={`${styles.badge} ${styles.warning}`}
                                >
                                  {live.uncertain.candidateBadge}
                                </span>
                              )}
                            </span>
                          </td>
                          <td>
                            <button
                              type="button"
                              className={styles.textButton}
                              aria-label={formatMessage(
                                live.serviceCategories.viewDetailsLabel,
                                {
                                  id: category.id,
                                  name: category.name,
                                },
                              )}
                              onClick={() =>
                                openRecord("service-category", category.id)
                              }
                            >
                              {live.viewDetails}{" "}
                              <ArrowRight size={13} aria-hidden="true" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>

        {/* Group 2: Pet Types */}
        <section
          className={styles.card}
          aria-labelledby="admin-pet-types-title"
          aria-busy={petTypesState.status === "loading"}
        >
          <div className={localStyles.groupHeader}>
            <div>
              <h2 id="admin-pet-types-title">{live.petTypes.sectionTitle}</h2>
              <p>{live.petTypes.sectionDescription}</p>
            </div>
            <div className={styles.inlineActions}>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={
                  boundary.lockActions ||
                  cooldownSeconds > 0 ||
                  petTypesState.status === "loading"
                }
                onClick={() => void reloadList("pet-type")}
              >
                <RefreshCw size={14} aria-hidden="true" />{" "}
                {live.petTypes.reloadList}
              </button>
              <button
                type="button"
                className={styles.primaryButton}
                disabled={
                  boundary.lockActions ||
                  isAnyDialogBusy ||
                  pendingCreates["pet-type"]?.identity === boundary.identity
                }
                onClick={() => openCreateDialog("pet-type")}
              >
                <Plus size={14} aria-hidden="true" />{" "}
                {live.petTypes.createButton}
              </button>
            </div>
          </div>

          {pendingCreates["pet-type"]?.identity === boundary.identity && (
            <p className={styles.lockNote} role="status">
              {live.uncertain.createLockedButtonNote}
            </p>
          )}

          <div className={localStyles.groupControls}>
            <div
              className={styles.tabs}
              role="group"
              aria-label={live.petTypes.filterStatusLabel}
            >
              {(["all", ...MASTER_DATA_STATUS_ORDER] as MasterDataStatusFilter[]).map(
                (status) => (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={statusFilters["pet-type"] === status}
                    onClick={() => setStatusFilter("pet-type", status)}
                  >
                    {status === "all"
                      ? vi.common.actions.all
                      : ADMIN_MASTER_DATA_STATUS_META[status].label}
                  </button>
                ),
              )}
            </div>

            <label className={styles.search}>
              <Search size={15} aria-hidden="true" />
              <span className={styles.srOnly}>{live.petTypes.searchLabel}</span>
              <input
                type="search"
                placeholder={live.petTypes.searchPlaceholder}
                value={petTypeInputValue}
                onCompositionStart={() => {
                  petTypeComposingRef.current = true;
                }}
                onCompositionEnd={(event) => {
                  petTypeComposingRef.current = false;
                  const next = event.currentTarget.value;
                  setPetTypeSearch({
                    identity: boundary.identity,
                    query: next,
                    draft: next,
                  });
                }}
                onChange={(event) => {
                  const next = event.target.value;
                  const native = event.nativeEvent as Event & {
                    isComposing?: boolean;
                  };
                  const composing =
                    petTypeComposingRef.current || Boolean(native.isComposing);
                  if (composing) {
                    setPetTypeSearch({
                      identity: boundary.identity,
                      query: activePetTypeQuery,
                      draft: next,
                    });
                    return;
                  }
                  setPetTypeSearch({
                    identity: boundary.identity,
                    query: next,
                    draft: next,
                  });
                }}
              />
            </label>

            <p role="status" className={styles.muted}>
              {petTypesState.status === "ready"
                ? formatMessage(live.petTypes.resultCount, {
                    visible: visiblePetTypes.length,
                    total: allPetTypes.length,
                  })
                : ""}
            </p>
          </div>

          {petTypesState.status === "loading" && !petTypesState.data ? (
            <div className={styles.state} role="status">
              <span className={styles.spinner} aria-hidden="true" />
              {live.petTypes.loading}
            </div>
          ) : petTypesState.status === "error" && !petTypesState.data ? (
            <div className={styles.state}>
              <h3 role="alert">{live.petTypes.loadErrorTitle}</h3>
              {petTypesState.error && (
                <p>
                  {getAdminErrorMessage(petTypesState.error, cooldownSeconds)}
                </p>
              )}
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={boundary.lockActions || cooldownSeconds > 0}
                onClick={() => void reloadList("pet-type")}
              >
                {vi.common.actions.retry}
              </button>
            </div>
          ) : visiblePetTypes.length === 0 ? (
            <div className={styles.state}>
              <h3>
                {allPetTypes.length > 0
                  ? live.petTypes.noResultsTitle
                  : live.petTypes.emptyTitle}
              </h3>
              <p>
                {allPetTypes.length > 0
                  ? live.petTypes.noResultsHint
                  : live.petTypes.emptyDescription}
              </p>
              {(statusFilters["pet-type"] !== "all" ||
                petTypeInputValue.trim() !== "") && (
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => clearGroupFilters("pet-type")}
                >
                  {live.clearFilters}
                </button>
              )}
            </div>
          ) : (
            <>
              {petTypesState.status === "error" && petTypesState.error && (
                <div className={styles.feedbackError} role="alert">
                  <p>
                    {getAdminErrorMessage(petTypesState.error, cooldownSeconds)}
                  </p>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    disabled={boundary.lockActions || cooldownSeconds > 0}
                    onClick={() => void reloadList("pet-type")}
                  >
                    {vi.common.actions.retry}
                  </button>
                </div>
              )}
              <div
                className={styles.tableFrame}
                tabIndex={0}
                role="region"
                aria-label={live.petTypes.tableLabel}
              >
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{live.columns.id}</th>
                      <th scope="col">{live.columns.name}</th>
                      <th scope="col">{live.columns.updatedAt}</th>
                      <th scope="col">{live.columns.status}</th>
                      <th scope="col">{live.columns.action}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePetTypes.map((petType) => {
                      const recKey = masterDataRecordKey(
                        "pet-type",
                        petType.id,
                      );
                      const isRecordPending = pendingRecordKeys.has(recKey);
                      const isCandidate = petTypeCandidateIds.has(petType.id);
                      return (
                        <tr key={petType.id}>
                          <td>
                            <span className={styles.idTag}>#{petType.id}</span>
                          </td>
                          <th scope="row">{petType.name}</th>
                          <td>{formatAdminDateTime(petType.updatedAt)}</td>
                          <td>
                            <span className={styles.badgeStack}>
                              <AdminStatus
                                status={
                                  ADMIN_MASTER_DATA_STATUS_META[petType.status]
                                }
                              />
                              {isRecordPending && (
                                <span
                                  className={`${styles.badge} ${styles.warning}`}
                                >
                                  {vi.admin.workspace.common.uncertainBadge}
                                </span>
                              )}
                              {isCandidate && (
                                <span
                                  className={`${styles.badge} ${styles.warning}`}
                                >
                                  {live.uncertain.candidateBadge}
                                </span>
                              )}
                            </span>
                          </td>
                          <td>
                            <button
                              type="button"
                              className={styles.textButton}
                              aria-label={formatMessage(
                                live.petTypes.viewDetailsLabel,
                                {
                                  id: petType.id,
                                  name: petType.name,
                                },
                              )}
                              onClick={() => openRecord("pet-type", petType.id)}
                            >
                              {live.viewDetails}{" "}
                              <ArrowRight size={13} aria-hidden="true" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      </div>

      <p className={styles.listFooter}>{live.footerNotice}</p>

      {/* Create / Uncertain-Create Dialog */}
      {showCreateDialog && activeCreateDialogKind && activeCreateDraft && (
        <AdminLiveDialog
          title={
            activeCreateDialogKind === "service-category"
              ? live.serviceCategories.createDialogTitle
              : live.petTypes.createDialogTitle
          }
          subtitle={
            activeCreateDialogKind === "service-category"
              ? live.serviceCategories.createDialogSubtitle
              : live.petTypes.createDialogSubtitle
          }
          disableClose={isCreateDialogBusy}
          restoreFocusFallbackId={headingId}
          onClose={closeCreateDialog}
        >
          {feedback && (
            <div
              role={feedback.tone === "error" ? "alert" : "status"}
              className={
                feedback.tone === "success"
                  ? styles.feedbackSuccess
                  : feedback.tone === "warning"
                    ? styles.feedbackWarning
                    : styles.feedbackError
              }
            >
              <p>{feedback.message}</p>
            </div>
          )}

          {activePendingCreate ? (
            <section className={styles.uncertainBox} role="alert">
              <h3>
                <AlertTriangle size={16} aria-hidden="true" />
                {formatMessage(live.uncertain.createTitle, {
                  kind: masterDataKindLabel(activePendingCreate.kind),
                })}
              </h3>
              <p>
                {formatMessage(live.uncertain.createDescription, {
                  kind: masterDataKindLabel(activePendingCreate.kind),
                  name: activePendingCreate.payload.name,
                })}
              </p>

              <div className={localStyles.payloadSummary}>
                <strong>{live.uncertain.submittedPayloadHeading}</strong>
                <span>
                  {live.uncertain.submittedName}:{" "}
                  {activePendingCreate.payload.name}
                </span>
                {activePendingCreate.kind === "service-category" &&
                  Object.hasOwn(activePendingCreate.payload, "description") && (
                    <span>
                      {live.uncertain.submittedDescription}:{" "}
                      {activePendingCreate.payload.description === null
                        ? live.uncertain.submittedDescriptionCleared
                        : activePendingCreate.payload.description}
                    </span>
                  )}
              </div>

              {activeCreateDraft.reconcileError && (
                <p>
                  {formatMessage(live.uncertain.reconcileFailedPrefix, {
                    message: getAdminErrorMessage(
                      activeCreateDraft.reconcileError,
                      cooldownSeconds,
                    ),
                  })}
                </p>
              )}

              <div className={styles.inlineActions}>
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={
                    boundary.lockActions ||
                    isCreateDialogBusy ||
                    cooldownSeconds > 0
                  }
                  onClick={() =>
                    void reconcileCreateUnknown(activePendingCreate.kind)
                  }
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  {activeCreateDraft.phase === "reconciling"
                    ? live.uncertain.reconciling
                    : live.uncertain.reconcileButton}
                </button>
              </div>

              {Object.keys(activePendingCreate.observedCandidates).length >
                0 && (
                <div className={localStyles.candidateList}>
                  <strong>{live.uncertain.candidatesObservedHeading}</strong>
                  {Object.values(activePendingCreate.observedCandidates).map(
                    (candidate) => (
                      <div key={candidate.id} className={localStyles.candidateRow}>
                        <div>
                          <span className={styles.idTag}>#{candidate.id}</span>{" "}
                          <span>{candidate.name}</span>
                          {candidate.descriptionMatches === false && (
                            <span className={styles.subText}>
                              {live.uncertain.candidateDiffDescTag}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          disabled={isCreateDialogBusy}
                          onClick={() =>
                            openRecord(activePendingCreate.kind, candidate.id)
                          }
                        >
                          {live.viewDetails}
                        </button>
                      </div>
                    ),
                  )}
                </div>
              )}
            </section>
          ) : (
            <form
              className={localStyles.formStack}
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                if (createComposingRef.current) return;
                void submitCreate(activeCreateDialogKind);
              }}
            >
              <div className={localStyles.field}>
                <label htmlFor={createNameId}>{live.form.nameLabel}</label>
                <input
                  id={createNameId}
                  type="text"
                  value={activeCreateDraft.name}
                  placeholder={
                    activeCreateDialogKind === "service-category"
                      ? live.form.namePlaceholderCategory
                      : live.form.namePlaceholderPetType
                  }
                  disabled={boundary.lockActions || isCreateDialogBusy}
                  aria-invalid={Boolean(createLiveError)}
                  aria-describedby={
                    createLiveError
                      ? `${createNameErrorId} ${createNameHintId}`
                      : createNameHintId
                  }
                  onCompositionStart={() => {
                    createComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    createComposingRef.current = false;
                  }}
                  onKeyDown={(event) => {
                    if (isComposingEnterKey(event, createComposingRef.current)) {
                      event.preventDefault();
                    }
                  }}
                  onChange={(event) =>
                    updateCreateDraftField(
                      activeCreateDialogKind,
                      "name",
                      event.target.value,
                    )
                  }
                />
                {createValidation && (
                  <div className={localStyles.fieldMeta}>
                    <span id={createNameHintId}>{live.form.charCountNote}</span>
                    <span
                      className={
                        createValidation.count > createValidation.max
                          ? localStyles.charCounterOver
                          : localStyles.charCounter
                      }
                    >
                      {formatMessage(live.form.charCount, {
                        count: createValidation.count,
                        max: createValidation.max,
                      })}
                    </span>
                  </div>
                )}
                {createLiveError && (
                  <p
                    id={createNameErrorId}
                    className={localStyles.fieldError}
                    role="alert"
                  >
                    {createLiveError}
                  </p>
                )}
              </div>

              {activeCreateDialogKind === "service-category" && (
                <div className={localStyles.field}>
                  <label htmlFor={createDescId}>
                    {live.form.descriptionLabel}
                  </label>
                  <textarea
                    id={createDescId}
                    value={activeCreateDraft.description}
                    placeholder={live.form.descriptionPlaceholder}
                    disabled={boundary.lockActions || isCreateDialogBusy}
                    onCompositionStart={() => {
                      createComposingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      createComposingRef.current = false;
                    }}
                    onChange={(event) =>
                      updateCreateDraftField(
                        "service-category",
                        "description",
                        event.target.value,
                      )
                    }
                  />
                </div>
              )}

              {activeCreateDraft.error && (
                <div className={styles.feedbackError} role="alert">
                  <p>
                    {getAdminErrorMessage(
                      activeCreateDraft.error,
                      cooldownSeconds,
                    )}
                  </p>
                </div>
              )}

              <div className={styles.inlineActions}>
                <button
                  type="submit"
                  className={styles.primaryButton}
                  disabled={
                    boundary.lockActions ||
                    isCreateDialogBusy ||
                    cooldownSeconds > 0 ||
                    !createValidation?.valid
                  }
                >
                  {activeCreateDraft.phase === "preparing"
                    ? live.form.preparingCreate
                    : activeCreateDraft.phase === "submitting"
                      ? live.form.submittingCreate
                      : live.form.submitCreate}
                </button>
              </div>
            </form>
          )}
        </AdminLiveDialog>
      )}

      {/* Record Detail / Edit / Status / Uncertain Dialog */}
      {showDetailDialog && selectedTarget && selectedRecordDraft && (
        <AdminLiveDialog
          title={detailDialogTitle}
          subtitle={live.dialogSubtitle}
          disableClose={isDetailDialogBusy}
          restoreFocusFallbackId={headingId}
          onClose={closeRecord}
        >
          <AdminMasterDataDetails
            kind={selectedTarget.kind}
            recordId={selectedTarget.id}
            summaryRecord={effectiveSummaryRecord}
            detailState={detailState}
            draftState={selectedRecordDraft}
            pendingUncertainEntry={selectedRecordUncertain}
            pendingCreateForCandidate={selectedCandidateCreate}
            writeLockReason={selectedWriteLock}
            feedback={feedback}
            cooldownSeconds={cooldownSeconds}
            locked={boundary.lockActions}
            onRetryDetail={() => void retryDetail()}
            onBeginEdit={() =>
              beginEdit(selectedTarget.kind, selectedTarget.id)
            }
            onUpdateEditField={(field, value) =>
              updateEditDraftField(selectedTarget.kind, field, value)
            }
            onCancelDraft={() => cancelRecordDraft(selectedTarget.kind)}
            onSubmitUpdate={() =>
              void submitUpdate(selectedTarget.kind, selectedTarget.id)
            }
            onBeginStatusAction={(action) =>
              beginStatusAction(selectedTarget.kind, selectedTarget.id, action)
            }
            onSubmitStatusAction={(action) =>
              void submitStatusAction(
                selectedTarget.kind,
                selectedTarget.id,
                action,
              )
            }
            onReconcileUnknown={() =>
              void reconcileRecordUnknown(
                selectedTarget.kind,
                selectedTarget.id,
              )
            }
          />
        </AdminLiveDialog>
      )}
    </div>
  );
}
