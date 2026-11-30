"use client";

import { useId, useRef } from "react";
import { ArrowRight, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { formatMessage, vi } from "../../../lib/locale";
import {
  ADMIN_ACTIVITY_ACTIONS,
  ADMIN_ACTIVITY_TARGET_TYPES,
  getAdminErrorMessage,
  type AdminActivityAction,
  type AdminActivityLog,
  type AdminActivityTargetType,
} from "../../admin-workspace/liveApi";
import { formatAdminCount } from "../../admin-workspace/adminLiveCommon";
import AdminLiveDialog from "../../admin-workspace/components/AdminLiveDialog";
import AdminSessionStatus from "../../admin-workspace/components/AdminSessionStatus";
import styles from "../../admin-workspace/admin.module.css";
import localStyles from "../adminActivityLogs.module.css";
import {
  ACTIVITY_LOG_LIMIT_OPTIONS,
  DEFAULT_ACTIVITY_LOG_LIMIT,
  formatActivityLogMetadata,
  formatVietnamTimestampMs,
  getActivityActionLabel,
  getActivityTargetTypeLabel,
} from "../adminActivityLogsLogic";
import { useAdminActivityLogs } from "../useAdminActivityLogs";
import AdminActivityLogDetails from "./AdminActivityLogDetails";

function summarizeRowMetadata(log: AdminActivityLog): string {
  const formatted = formatActivityLogMetadata(log.metadata);
  const t = vi.admin.activityLogs.live.metadata;
  if (formatted.kind === "null") return t.summaryNull;
  if (formatted.kind === "empty-object") return t.summaryEmpty;
  return formatMessage(t.summaryCount, { count: formatted.entries.length });
}

export default function AdminActivityLogsPage() {
  const {
    boundary,
    forbiddenRoleState,
    filterDraft,
    filterErrors,
    appliedQuery,
    listState,
    selectedLogId,
    summaryLog,
    detailState,
    cooldownSeconds,
    retryingSession,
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
    retrySession,
  } = useAdminActivityLogs();

  const headingId = useId();
  const actionId = useId();
  const targetTypeId = useId();
  const targetIdInputId = useId();
  const targetIdErrId = useId();
  const adminUserIdInputId = useId();
  const adminUserIdErrId = useId();
  const fromInputId = useId();
  const fromErrId = useId();
  const toInputId = useId();
  const toErrId = useId();
  const limitSelectId = useId();
  const rangeErrId = useId();

  const fromInputRef = useRef<HTMLInputElement>(null);
  const toInputRef = useRef<HTMLInputElement>(null);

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

  const t = vi.admin.activityLogs;
  const live = t.live;
  const listData = listState.data;
  const items = listData?.items ?? [];
  const pagination = listData?.pagination ?? null;
  const currentOffset = appliedQuery.offset ?? pagination?.offset ?? 0;
  const currentLimit =
    appliedQuery.limit ?? pagination?.limit ?? DEFAULT_ACTIVITY_LOG_LIMIT;

  const isEmptyAtPositiveOffset =
    listState.status === "ready" &&
    listData !== null &&
    items.length === 0 &&
    currentOffset > 0;

  const canGoPrev =
    !boundary.lockActions &&
    cooldownSeconds === 0 &&
    listState.status !== "loading" &&
    currentOffset > 0;

  const canGoNext =
    !boundary.lockActions &&
    cooldownSeconds === 0 &&
    listState.status === "ready" &&
    pagination !== null &&
    items.length > 0 &&
    currentOffset + items.length < pagination.total;

  const showDialog =
    !boundary.closeDialog &&
    selectedLogId !== null &&
    boundary.identity !== null;

  const effectiveSummaryLog =
    detailState.status === "not-found" ? null : summaryLog;

  const appliedFromText = appliedQuery.from
    ? formatVietnamTimestampMs(appliedQuery.from)
    : live.filters.appliedBoundUnset;
  const appliedToText = appliedQuery.to
    ? formatVietnamTimestampMs(appliedQuery.to)
    : live.filters.appliedBoundUnset;

  function readInputInvalid(el: HTMLInputElement | null, fallback: boolean) {
    if (!el || !el.validity) return fallback;
    return Boolean(el.validity.badInput) || !el.validity.valid;
  }

  function handleClearBound(bound: "from" | "to") {
    const ref = bound === "from" ? fromInputRef.current : toInputRef.current;
    if (ref) {
      ref.value = "";
    }
    clearDateBound(bound);
  }

  function handleResetAll() {
    if (fromInputRef.current) fromInputRef.current.value = "";
    if (toInputRef.current) toInputRef.current.value = "";
    resetFilters();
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

      <form
        className={localStyles.filterForm}
        aria-label={live.filters.regionLabel}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          applyFilters({
            fromBadInput: readInputInvalid(
              fromInputRef.current,
              filterDraft.fromBadInput,
            ),
            toBadInput: readInputInvalid(
              toInputRef.current,
              filterDraft.toBadInput,
            ),
          });
        }}
      >
        <div className={localStyles.timezoneBanner}>
          <strong>{live.timezoneLabel}</strong>
          <p>{live.filters.inclusiveHint}</p>
        </div>

        <div className={localStyles.filterGrid}>
          <div className={localStyles.field}>
            <label htmlFor={actionId}>{live.filters.actionLabel}</label>
            <select
              id={actionId}
              value={filterDraft.action}
              onChange={(event) =>
                updateDraft({
                  action: event.target.value as "" | AdminActivityAction,
                })
              }
            >
              <option value="">{live.filters.allActions}</option>
              {ADMIN_ACTIVITY_ACTIONS.map((action) => (
                <option key={action} value={action}>
                  {getActivityActionLabel(action)} ({action})
                </option>
              ))}
            </select>
          </div>

          <div className={localStyles.field}>
            <label htmlFor={targetTypeId}>{live.filters.targetTypeLabel}</label>
            <select
              id={targetTypeId}
              value={filterDraft.targetType}
              onChange={(event) =>
                updateDraft({
                  targetType: event.target.value as
                    | ""
                    | AdminActivityTargetType,
                })
              }
            >
              <option value="">{live.filters.allTargetTypes}</option>
              {ADMIN_ACTIVITY_TARGET_TYPES.map((targetType) => (
                <option key={targetType} value={targetType}>
                  {getActivityTargetTypeLabel(targetType)} ({targetType})
                </option>
              ))}
            </select>
          </div>

          <div className={localStyles.field}>
            <label htmlFor={limitSelectId}>{live.filters.limitLabel}</label>
            <select
              id={limitSelectId}
              value={String(filterDraft.limit)}
              onChange={(event) => setLimit(Number(event.target.value))}
            >
              {ACTIVITY_LOG_LIMIT_OPTIONS.map((option) => (
                <option key={option} value={String(option)}>
                  {option}
                </option>
              ))}
            </select>
          </div>

          <div className={localStyles.field}>
            <label htmlFor={targetIdInputId}>
              {live.filters.targetIdLabel}
            </label>
            <input
              id={targetIdInputId}
              type="text"
              inputMode="numeric"
              placeholder={live.filters.targetIdPlaceholder}
              value={filterDraft.targetId}
              aria-invalid={Boolean(filterErrors.targetId)}
              aria-describedby={
                filterErrors.targetId ? targetIdErrId : undefined
              }
              onChange={(event) =>
                updateDraft({ targetId: event.target.value })
              }
            />
            {filterErrors.targetId && (
              <p
                id={targetIdErrId}
                className={localStyles.fieldError}
                role="alert"
              >
                {filterErrors.targetId}
              </p>
            )}
          </div>

          <div className={localStyles.field}>
            <label htmlFor={adminUserIdInputId}>
              {live.filters.adminUserIdLabel}
            </label>
            <input
              id={adminUserIdInputId}
              type="text"
              inputMode="numeric"
              placeholder={live.filters.adminUserIdPlaceholder}
              value={filterDraft.adminUserId}
              aria-invalid={Boolean(filterErrors.adminUserId)}
              aria-describedby={
                filterErrors.adminUserId ? adminUserIdErrId : undefined
              }
              onChange={(event) =>
                updateDraft({ adminUserId: event.target.value })
              }
            />
            {filterErrors.adminUserId && (
              <p
                id={adminUserIdErrId}
                className={localStyles.fieldError}
                role="alert"
              >
                {filterErrors.adminUserId}
              </p>
            )}
          </div>

          <div className={localStyles.field}>
            <label htmlFor={fromInputId}>
              {live.filters.fromLabel} ({live.timezoneLabel})
            </label>
            <div className={localStyles.dateInputRow}>
              <input
                ref={fromInputRef}
                id={fromInputId}
                type="datetime-local"
                step="0.001"
                value={filterDraft.from}
                aria-invalid={Boolean(filterErrors.from || filterErrors.range)}
                aria-describedby={
                  filterErrors.from
                    ? fromErrId
                    : filterErrors.range
                      ? rangeErrId
                      : undefined
                }
                onChange={(event) => {
                  const el = event.currentTarget;
                  updateDraft({
                    from: el.value,
                    fromBadInput:
                      Boolean(el.validity?.badInput) ||
                      (el.validity ? !el.validity.valid : false),
                  });
                }}
              />
              {(filterDraft.from !== "" || filterDraft.fromBadInput) && (
                <button
                  type="button"
                  className={localStyles.clearSmallButton}
                  onClick={() => handleClearBound("from")}
                >
                  {live.filters.clearFrom}
                </button>
              )}
            </div>
            {filterErrors.from && (
              <p id={fromErrId} className={localStyles.fieldError} role="alert">
                {filterErrors.from}
              </p>
            )}
          </div>

          <div className={localStyles.field}>
            <label htmlFor={toInputId}>
              {live.filters.toLabel} ({live.timezoneLabel})
            </label>
            <div className={localStyles.dateInputRow}>
              <input
                ref={toInputRef}
                id={toInputId}
                type="datetime-local"
                step="0.001"
                value={filterDraft.to}
                aria-invalid={Boolean(filterErrors.to || filterErrors.range)}
                aria-describedby={
                  filterErrors.to
                    ? toErrId
                    : filterErrors.range
                      ? rangeErrId
                      : undefined
                }
                onChange={(event) => {
                  const el = event.currentTarget;
                  updateDraft({
                    to: el.value,
                    toBadInput:
                      Boolean(el.validity?.badInput) ||
                      (el.validity ? !el.validity.valid : false),
                  });
                }}
              />
              {(filterDraft.to !== "" || filterDraft.toBadInput) && (
                <button
                  type="button"
                  className={localStyles.clearSmallButton}
                  onClick={() => handleClearBound("to")}
                >
                  {live.filters.clearTo}
                </button>
              )}
            </div>
            {filterErrors.to && (
              <p id={toErrId} className={localStyles.fieldError} role="alert">
                {filterErrors.to}
              </p>
            )}
          </div>
        </div>

        {filterErrors.range && (
          <div id={rangeErrId} className={styles.feedbackError} role="alert">
            <p>{filterErrors.range}</p>
          </div>
        )}

        <div className={localStyles.filterFooter}>
          <div className={styles.inlineActions}>
            <button
              type="submit"
              className={styles.primaryButton}
              disabled={boundary.lockActions || cooldownSeconds > 0}
            >
              {live.filters.applyButton}
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={boundary.lockActions}
              onClick={handleResetAll}
            >
              {live.filters.resetButton}
            </button>
          </div>
          {(appliedQuery.from || appliedQuery.to) && (
            <p className={localStyles.appliedBounds}>
              {formatMessage(live.filters.appliedBounds, {
                from: appliedFromText,
                to: appliedToText,
              })}
            </p>
          )}
        </div>
      </form>

      <section
        className={styles.card}
        aria-labelledby="activity-logs-list-title"
        aria-busy={listState.status === "loading"}
      >
        <div className={styles.sectionHeading}>
          <div>
            <h2 id="activity-logs-list-title">{live.listTitle}</h2>
            <p>{live.listDescription}</p>
          </div>
          <p role="status">
            {listState.status === "ready" && pagination
              ? items.length > 0
                ? formatMessage(live.resultCount, {
                    from: formatAdminCount(pagination.offset + 1),
                    to: formatAdminCount(pagination.offset + items.length),
                    total: formatAdminCount(pagination.total),
                  })
                : formatMessage(live.resultCountEmpty, {
                    total: formatAdminCount(pagination.total),
                  })
              : ""}
          </p>
        </div>

        {listState.status === "loading" && !listData ? (
          <div className={styles.state} role="status">
            <span className={styles.spinner} aria-hidden="true" />
            {live.loading}
          </div>
        ) : listState.status === "error" && !listData ? (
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
        ) : isEmptyAtPositiveOffset && pagination ? (
          <div className={styles.state} role="status">
            <h3>{live.emptyOffsetTitle}</h3>
            <p>
              {formatMessage(live.emptyOffsetDescription, {
                offset: formatAdminCount(currentOffset),
                total: formatAdminCount(pagination.total),
              })}
            </p>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={boundary.lockActions || cooldownSeconds > 0}
              onClick={goToFirstPage}
            >
              {live.goToFirstPage}
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className={styles.state}>
            <h3>{live.emptyTitle}</h3>
            <p>{live.emptyDescription}</p>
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
                    <th scope="col">{live.columns.createdAt}</th>
                    <th scope="col">{live.columns.adminUserId}</th>
                    <th scope="col">{live.columns.action}</th>
                    <th scope="col">{live.columns.target}</th>
                    <th scope="col">{live.columns.metadata}</th>
                    <th scope="col">{live.columns.detail}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((log) => (
                    <tr key={log.id}>
                      <td>
                        <span className={styles.idTag}>#{log.id}</span>
                      </td>
                      <td className={localStyles.monoText}>
                        {formatVietnamTimestampMs(log.createdAt)}
                      </td>
                      <td>
                        <span className={styles.idTag}>
                          #{log.adminUserId}
                        </span>
                      </td>
                      <th scope="row">
                        {getActivityActionLabel(log.action)}
                        <span className={styles.subText}>{log.action}</span>
                      </th>
                      <td>
                        {getActivityTargetTypeLabel(log.targetType)}
                        <span className={styles.subText}>#{log.targetId}</span>
                      </td>
                      <td>{summarizeRowMetadata(log)}</td>
                      <td>
                        <button
                          type="button"
                          className={styles.textButton}
                          aria-label={formatMessage(live.viewDetailsLabel, {
                            id: log.id,
                          })}
                          onClick={() => openLog(log.id)}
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

        {pagination && (
          <nav
            className={localStyles.paginationBar}
            aria-label={live.pagination.label}
          >
            <span>
              {formatMessage(live.pagination.summary, {
                page: formatAdminCount(
                  Math.floor(currentOffset / currentLimit) + 1,
                ),
                offset: formatAdminCount(currentOffset),
                limit: formatAdminCount(currentLimit),
                total: formatAdminCount(pagination.total),
              })}
            </span>
            <div className={styles.inlineActions}>
              {isEmptyAtPositiveOffset && (
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={boundary.lockActions || cooldownSeconds > 0}
                  onClick={goToFirstPage}
                >
                  {live.goToFirstPage}
                </button>
              )}
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={!canGoPrev}
                onClick={goToPreviousPage}
              >
                <ChevronLeft size={14} aria-hidden="true" />{" "}
                {live.pagination.previous}
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={!canGoNext}
                onClick={goToNextPage}
              >
                {live.pagination.next}{" "}
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </nav>
        )}

        <p className={styles.listFooter}>{live.footerNotice}</p>
      </section>

      {showDialog && selectedLogId && (
        <AdminLiveDialog
          title={formatMessage(live.dialogTitle, { id: selectedLogId })}
          subtitle={live.dialogSubtitle}
          restoreFocusFallbackId={headingId}
          onClose={closeLog}
        >
          <AdminActivityLogDetails
            logId={selectedLogId}
            summaryLog={effectiveSummaryLog}
            detailState={detailState}
            cooldownSeconds={cooldownSeconds}
            locked={boundary.lockActions}
            onRetryDetail={() => void retryDetail()}
          />
        </AdminLiveDialog>
      )}
    </div>
  );
}
