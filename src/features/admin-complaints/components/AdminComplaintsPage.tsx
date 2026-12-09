"use client";

import { useId, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, RefreshCw, Search } from "lucide-react";
import { useDebouncedSearch } from "../../../hooks/useDebouncedSearch";
import { formatMessage, vi } from "../../../lib/locale";
import { getPendingUncertain } from "../../../lib/auth/roleBoundary";
import { getAdminErrorMessage } from "../../admin-workspace/liveApi";
import { formatAdminEntityWithId } from "../../admin-workspace/adminLookup";
import {
  ADMIN_COMPLAINT_STATUS_META,
  formatAdminDateTime,
} from "../../admin-workspace/adminLiveCommon";
import { AdminStatus } from "../../admin-workspace/components/AdminPrimitives";
import AdminLiveDialog from "../../admin-workspace/components/AdminLiveDialog";
import AdminSessionStatus from "../../admin-workspace/components/AdminSessionStatus";
import styles from "../../admin-workspace/admin.module.css";
import {
  ADMIN_COMPLAINT_STATUS_ORDER,
  filterAdminComplaints,
  type AdminComplaintStatusFilter,
} from "../adminComplaintsLogic";
import { useAdminComplaints } from "../useAdminComplaints";
import AdminComplaintDetails from "./AdminComplaintDetails";

export default function AdminComplaintsPage() {
  const {
    boundary,
    forbiddenRoleState,
    statusFilter,
    listState,
    detailState,
    selectedComplaintId,
    summaryComplaint,
    draftState,
    pendingUncertainMap,
    pendingUncertainList,
    pendingUncertainIds,
    feedback,
    userNames,
    cooldownSeconds,
    retryingSession,
    setStatusFilter,
    reloadList,
    recheckAfterForbiddenRole,
    openComplaint,
    closeComplaint,
    retryDetail,
    beginAction,
    setAdminNote,
    cancelAction,
    submitAction,
    reconcileUnknown,
    retrySession,
  } = useAdminComplaints();

  const headingId = useId();
  const composingRef = useRef(false);
  const [scopedSearch, setScopedSearch] = useState<{
    identity: string | null;
    query: string;
    draft: string;
  }>({ identity: null, query: "", draft: "" });

  const activeQuery =
    boundary.identity !== null && scopedSearch.identity === boundary.identity
      ? scopedSearch.query
      : "";
  const inputValue =
    boundary.identity !== null && scopedSearch.identity === boundary.identity
      ? scopedSearch.draft
      : "";

  const debouncedQuery = useDebouncedSearch(activeQuery);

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

  const t = vi.admin.complaints;
  const live = t.live;
  const emptyValue = vi.admin.workspace.common.emptyValue;
  const allRows = listState.data ?? [];
  const visibleRows = filterAdminComplaints(allRows, debouncedQuery, {
    userNames,
  });
  const isDialogBusy =
    draftState.phase === "submitting" || draftState.phase === "reconciling";
  const showDialog =
    !boundary.closeDialog &&
    selectedComplaintId !== null &&
    boundary.identity !== null;

  const selectedUncertain =
    selectedComplaintId !== null
      ? getPendingUncertain(
          pendingUncertainMap,
          boundary.identity,
          selectedComplaintId,
        )
      : null;

  const dialogTitle = selectedComplaintId
    ? formatMessage(live.dialogTitle, { id: selectedComplaintId })
    : "";

  function clearFilters() {
    composingRef.current = false;
    setScopedSearch({ identity: boundary.identity, query: "", draft: "" });
    setStatusFilter("all");
  }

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
            listState.status === "loading"
          }
          onClick={() => void reloadList()}
        >
          <RefreshCw size={14} aria-hidden="true" /> {live.reloadList}
        </button>
      </header>

      {pendingUncertainList.length > 0 && (
        <div className={styles.feedbackWarning} role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <p>
              {formatMessage(live.uncertain.pageBanner, {
                count: pendingUncertainList.length,
              })}
            </p>
            <div className={styles.inlineActions}>
              {pendingUncertainList.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  className={styles.secondaryButton}
                  disabled={isDialogBusy}
                  onClick={() => openComplaint(entry.key)}
                >
                  {formatMessage(live.uncertain.openPending, {
                    id: entry.key,
                  })}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {feedback && !showDialog && (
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

      <div className={styles.filterBar}>
        <div
          className={styles.tabs}
          role="group"
          aria-label={live.filterStatusLabel}
        >
          {(
            ["all", ...ADMIN_COMPLAINT_STATUS_ORDER] as AdminComplaintStatusFilter[]
          ).map((status) => (
            <button
              key={status}
              type="button"
              aria-pressed={statusFilter === status}
              onClick={() => setStatusFilter(status)}
            >
              {status === "all"
                ? vi.common.actions.all
                : ADMIN_COMPLAINT_STATUS_META[status].label}
            </button>
          ))}
        </div>

        <label className={styles.search}>
          <Search size={15} aria-hidden="true" />
          <span className={styles.srOnly}>{live.searchLabel}</span>
          <input
            type="search"
            placeholder={live.searchPlaceholder}
            value={inputValue}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              const next = event.currentTarget.value;
              setScopedSearch({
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
                composingRef.current || Boolean(native.isComposing);
              if (composing) {
                setScopedSearch({
                  identity: boundary.identity,
                  query: activeQuery,
                  draft: next,
                });
                return;
              }
              setScopedSearch({
                identity: boundary.identity,
                query: next,
                draft: next,
              });
            }}
          />
        </label>
      </div>

      <section
        className={styles.card}
        aria-labelledby="complaints-list-title"
        aria-busy={listState.status === "loading"}
      >
        <div className={styles.sectionHeading}>
          <div>
            <h2 id="complaints-list-title">{live.listTitle}</h2>
            <p>{live.listDescription}</p>
          </div>
          <p role="status">
            {listState.status === "ready"
              ? formatMessage(live.resultCount, {
                  visible: visibleRows.length,
                  total: allRows.length,
                })
              : ""}
          </p>
        </div>

        {listState.status === "loading" && !listState.data ? (
          <div className={styles.state} role="status">
            <span className={styles.spinner} aria-hidden="true" />
            {live.loading}
          </div>
        ) : listState.status === "error" && !listState.data ? (
          <div className={styles.state}>
            <h3 role="alert">{live.loadErrorTitle}</h3>
            {listState.error && (
              <p>{getAdminErrorMessage(listState.error, cooldownSeconds)}</p>
            )}
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={boundary.lockActions || cooldownSeconds > 0}
              onClick={() => void reloadList()}
            >
              {vi.common.actions.retry}
            </button>
          </div>
        ) : visibleRows.length === 0 ? (
          <div className={styles.state}>
            <h3>
              {allRows.length > 0 ? live.noResultsTitle : live.emptyTitle}
            </h3>
            <p>
              {allRows.length > 0 ? live.noResultsHint : live.emptyDescription}
            </p>
            {(statusFilter !== "all" || inputValue.trim() !== "") && (
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={clearFilters}
              >
                {live.clearFilters}
              </button>
            )}
          </div>
        ) : (
          <>
            {listState.status === "error" && listState.error && (
              <div className={styles.feedbackError} role="alert">
                <p>{getAdminErrorMessage(listState.error, cooldownSeconds)}</p>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={boundary.lockActions || cooldownSeconds > 0}
                  onClick={() => void reloadList()}
                >
                  {vi.common.actions.retry}
                </button>
              </div>
            )}
            <div
              className={styles.tableFrame}
              tabIndex={0}
              role="region"
              aria-label={live.tableLabel}
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">{live.columns.id}</th>
                    <th scope="col">{live.columns.booking}</th>
                    <th scope="col">{live.columns.reason}</th>
                    <th scope="col">{live.columns.adminNote}</th>
                    <th scope="col">{live.columns.createdAt}</th>
                    <th scope="col">{live.columns.status}</th>
                    <th scope="col">{live.columns.action}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((complaint) => (
                    <tr key={complaint.id}>
                      <td>
                        <span className={styles.idTag}>#{complaint.id}</span>
                      </td>
                      <th scope="row">
                        #{complaint.bookingId}
                        <span className={styles.subText}>
                          Người gửi{" "}
                          {formatAdminEntityWithId(
                            complaint.createdBy,
                            userNames,
                          )}
                        </span>
                      </th>
                      <td>{complaint.reason}</td>
                      <td>{complaint.adminNote ?? emptyValue}</td>
                      <td>{formatAdminDateTime(complaint.createdAt)}</td>
                      <td>
                        <span className={styles.badgeStack}>
                          <AdminStatus
                            status={
                              ADMIN_COMPLAINT_STATUS_META[complaint.status]
                            }
                          />
                          {pendingUncertainIds.has(complaint.id) && (
                            <span
                              className={`${styles.badge} ${styles.warning}`}
                            >
                              {vi.admin.workspace.common.uncertainBadge}
                            </span>
                          )}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className={styles.textButton}
                          aria-label={formatMessage(live.viewDetailsLabel, {
                            id: complaint.id,
                          })}
                          onClick={() => openComplaint(complaint.id)}
                        >
                          {live.viewDetails}{" "}
                          <ArrowRight size={13} aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <p className={styles.listFooter}>{live.footerNotice}</p>
      </section>

      {showDialog && selectedComplaintId && (
        <AdminLiveDialog
          title={dialogTitle}
          subtitle={live.dialogSubtitle}
          disableClose={isDialogBusy}
          restoreFocusFallbackId={headingId}
          onClose={closeComplaint}
        >
          <AdminComplaintDetails
            complaintId={selectedComplaintId}
            summaryComplaint={
              detailState.status === "not-found" ? null : summaryComplaint
            }
            detailState={detailState}
            draftState={draftState}
            pendingUncertainEntry={selectedUncertain}
            feedback={feedback}
            userNames={userNames}
            cooldownSeconds={cooldownSeconds}
            locked={boundary.lockActions}
            onRetryDetail={() => void retryDetail()}
            onBeginAction={beginAction}
            onChangeAdminNote={setAdminNote}
            onCancelAction={cancelAction}
            onSubmitAction={(action) => void submitAction(action)}
            onReconcileUnknown={() => void reconcileUnknown()}
          />
        </AdminLiveDialog>
      )}
    </div>
  );
}
