"use client";

import Link from "next/link";
import { useId, type FormEvent } from "react";
import {
  AlertTriangle,
  Pencil,
  RefreshCw,
  Search,
  UserCheck,
  UserMinus,
  UserPlus,
} from "lucide-react";
import { formatMessage, vi } from "@/lib/locale";
import { formatBookingTimestamp } from "@/features/provider-bookings/bookingLogic";
import ProviderLifecycleBanner from "@/features/provider-workspace/components/ProviderLifecycleBanner";
import ProviderWorkspaceDialog from "@/features/provider-workspace/components/ProviderWorkspaceDialog";
import { getProviderErrorMessage } from "@/features/provider-workspace/lifecycle";
import {
  filterProviderStaff,
  INITIAL_STAFF_FILTERS,
  summarizeProviderStaff,
  type StaffFilterStatus,
} from "../staffLogic";
import { useProviderStaff } from "../useProviderStaff";
import styles from "../staff.module.css";

const FILTER_OPTIONS: readonly StaffFilterStatus[] = ["ALL", "ACTIVE", "INACTIVE"];

export default function ProviderStaffPage() {
  const vm = useProviderStaff();
  const { profileState, sessionBoundary } = vm;
  const fieldPrefix = useId();
  const t = vi.provider.staff;

  const facilityName = profileState.profile?.businessName ?? "";
  const showContent =
    sessionBoundary.mode === "owner" && !sessionBoundary.hidePrivateData;
  const summary = summarizeProviderStaff(vm.staff);
  const visibleStaff = filterProviderStaff(vm.staff, vm.filters);

  const canWrite =
    showContent &&
    profileState.status === "ready" &&
    vm.canManageResources &&
    !sessionBoundary.lockActions &&
    vm.cooldownSeconds === 0 &&
    vm.pendingUncertain === null;

  function handleDialogSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void vm.submitDialog();
  }

  const editor = vm.editor;
  const dialogBusy = Boolean(editor?.submitting || editor?.reconciling);
  const dialogTitle = !editor
    ? ""
    : editor.mode === "create"
      ? t.dialog.createTitle
      : editor.mode === "edit"
        ? formatMessage(t.dialog.editTitle, { staffId: editor.staffId ?? "" })
        : editor.mode === "deactivate"
          ? formatMessage(t.dialog.deactivateTitle, {
              staffId: editor.staffId ?? "",
            })
          : formatMessage(t.dialog.reactivateTitle, {
              staffId: editor.staffId ?? "",
            });

  const dialogSubtitle = !editor
    ? ""
    : editor.mode === "create"
      ? t.dialog.createSubtitle
      : editor.mode === "edit"
        ? formatMessage(t.dialog.editSubtitle, {
            userId: editor.targetUserId ?? "",
          })
        : editor.mode === "deactivate"
          ? t.dialog.deactivateSubtitle
          : formatMessage(t.dialog.reactivateSubtitle, {
              userId: editor.targetUserId ?? "",
            });

  return (
    <div className={styles.page} lang="vi">
      <div className={styles.providerTab}>{t.page.providerTab}</div>

      <header className={styles.intro}>
        <div>
          <h1 id="provider-staff-title" tabIndex={-1}>
            {t.page.title}
          </h1>
          <p>
            {facilityName
              ? formatMessage(t.page.description, { facilityName })
              : t.page.descriptionFallback}
          </p>
        </div>

        <div className={styles.introActions}>
          <Link
            href="/dashboard/profile"
            prefetch={false}
            className={styles.outlineButton}
          >
            {t.page.backToProfile}
          </Link>
          {showContent && profileState.status !== "not-found" && (
            <>
              <button
                type="button"
                className={styles.outlineButton}
                disabled={
                  vm.reloading ||
                  vm.cooldownSeconds > 0 ||
                  sessionBoundary.lockActions
                }
                onClick={() => void vm.reloadAll()}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {vm.reloading ? t.page.refreshing : t.page.refresh}
              </button>
              <button
                type="button"
                className={styles.primaryButton}
                disabled={!canWrite}
                onClick={() => vm.openDialog("create")}
              >
                <UserPlus size={15} aria-hidden="true" />
                {t.page.addStaff}
              </button>
            </>
          )}
        </div>
      </header>

      {sessionBoundary.mode === "session-pending" ? (
        <section className={styles.stateCard} role="status" aria-busy="true">
          <p>{vi.provider.workspace.session.pending}</p>
        </section>
      ) : sessionBoundary.mode === "session-error" ? (
        <section className={styles.error} role="alert">
          <h2>{vi.provider.workspace.session.errorTitle}</h2>
          <p>{vi.provider.workspace.session.errorDescription}</p>
        </section>
      ) : sessionBoundary.mode === "unauthenticated" ? (
        <section className={styles.error} role="alert">
          <p>{vi.provider.workspace.session.unauthenticated}</p>
        </section>
      ) : sessionBoundary.mode === "wrong-role" ? (
        <section className={styles.error} role="alert">
          <p>{vi.provider.workspace.session.wrongRole}</p>
        </section>
      ) : (
        <>
          <ProviderLifecycleBanner
            status={profileState.status}
            profile={profileState.profile}
            error={profileState.error}
            refreshError={profileState.refreshError}
            reloading={profileState.reloading}
            cooldownSeconds={vm.cooldownSeconds}
            onReload={() => void profileState.reload()}
          />

          {profileState.status === "not-found" ? (
            <section className={styles.stateCard}>
              <h2>{t.page.profileRequiredTitle}</h2>
              <p>{t.page.profileRequiredDescription}</p>
            </section>
          ) : (
            <>
              {profileState.profile && !vm.canManageResources && (
                <div className={styles.warning} role="note">
                  <AlertTriangle size={18} aria-hidden="true" />
                  <div className={styles.warningBody}>
                    <p>
                      {formatMessage(t.page.lifecycleLockedNote, {
                        status:
                          vi.provider.workspace.lifecycle.statuses[
                            profileState.profile.approvalStatus
                          ].badge,
                      })}
                    </p>
                  </div>
                </div>
              )}

              {vm.pendingUncertain && !vm.showDialog && (
                <section className={styles.warning} role="alert">
                  <AlertTriangle size={18} aria-hidden="true" />
                  <div className={styles.warningBody}>
                    <strong>{t.unknown.bannerTitle}</strong>
                    <p>{t.unknown.bannerDescription}</p>
                    {vm.pendingUncertain.reconcileNote && (
                      <p role="status">{vm.pendingUncertain.reconcileNote}</p>
                    )}
                    <div className={styles.inlineActions}>
                      <button
                        type="button"
                        className={styles.primaryButton}
                        disabled={
                          vm.cooldownSeconds > 0 || sessionBoundary.lockActions
                        }
                        onClick={() => void vm.reconcileUnknown()}
                      >
                        <RefreshCw size={14} aria-hidden="true" />
                        {t.unknown.reconcileButton}
                      </button>
                      <button
                        type="button"
                        className={styles.outlineButton}
                        disabled={sessionBoundary.lockActions}
                        onClick={vm.reopenPending}
                      >
                        {t.unknown.reviewRequest}
                      </button>
                    </div>
                  </div>
                </section>
              )}

              {vm.feedback && (
                <p
                  role={vm.feedback.tone === "error" ? "alert" : "status"}
                  className={
                    vm.feedback.tone === "error"
                      ? styles.error
                      : vm.feedback.tone === "warning"
                        ? styles.warning
                        : styles.success
                  }
                >
                  {vm.feedback.message}
                </p>
              )}

              {vm.listStatus === "ready" && (
                <div className={styles.summaries}>
                  <article>
                    <h2>{t.summary.total}</h2>
                    <p className={styles.summaryCount}>
                      {String(summary.total).padStart(2, "0")}
                    </p>
                  </article>
                  <article>
                    <h2>{t.summary.active}</h2>
                    <p className={styles.summaryCount}>
                      {String(summary.active).padStart(2, "0")}
                    </p>
                  </article>
                  <article>
                    <h2>{t.summary.inactive}</h2>
                    <p className={styles.summaryCount}>
                      {String(summary.inactive).padStart(2, "0")}
                    </p>
                  </article>
                </div>
              )}

              <div className={styles.toolbar}>
                <div className={styles.filters} role="group" aria-label={t.list.columns.status}>
                  {FILTER_OPTIONS.map((statusOption) => (
                    <button
                      key={statusOption}
                      type="button"
                      aria-pressed={vm.filters.status === statusOption}
                      onClick={() =>
                        vm.setFilters((prev) => ({
                          ...prev,
                          status: statusOption,
                        }))
                      }
                    >
                      {statusOption === "ALL"
                        ? t.filters.all
                        : t.filters[statusOption]}
                    </button>
                  ))}
                </div>

                <label className={styles.search}>
                  <span className={styles.srOnly}>{t.filters.searchLabel}</span>
                  <Search size={15} aria-hidden="true" className={styles.searchIcon} />
                  <input
                    type="search"
                    placeholder={t.filters.searchPlaceholder}
                    value={vm.filters.query}
                    onChange={(event) =>
                      vm.setFilters((prev) => ({
                        ...prev,
                        query: event.target.value,
                      }))
                    }
                  />
                </label>
              </div>

              <section className={styles.listCard} aria-labelledby="staff-list-title">
                <div className={styles.listHeading}>
                  <h2 id="staff-list-title">{t.list.title}</h2>
                  <p>{t.list.description}</p>
                </div>

                {vm.refreshError && (
                  <p role="alert" className={styles.error}>
                    {getProviderErrorMessage(
                      vm.refreshError,
                      vm.cooldownSeconds,
                    )}
                  </p>
                )}

                {vm.listStatus === "loading" ? (
                  <div className={styles.stateBox} role="status" aria-busy="true">
                    <p>{t.list.loading}</p>
                  </div>
                ) : vm.listStatus === "error" ? (
                  <div className={styles.error} role="alert">
                    <h3>{t.list.errorTitle}</h3>
                    <p>
                      {vm.listError
                        ? getProviderErrorMessage(
                            vm.listError,
                            vm.cooldownSeconds,
                          )
                        : vi.provider.workspace.errors.UNKNOWN_ERROR}
                    </p>
                    <div className={styles.inlineActions}>
                      <button
                        type="button"
                        className={styles.softButton}
                        disabled={vm.reloading || vm.cooldownSeconds > 0}
                        onClick={vm.retryList}
                      >
                        <RefreshCw size={14} aria-hidden="true" />
                        {t.list.retry}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className={styles.resultCount} role="status">
                      {formatMessage(t.list.resultCount, {
                        visible: visibleStaff.length,
                        total: vm.staff.length,
                      })}
                    </p>

                    {visibleStaff.length > 0 ? (
                      <div
                        className={styles.tableFrame}
                        tabIndex={0}
                        role="region"
                        aria-label={t.list.region}
                      >
                        <table>
                          <thead>
                            <tr>
                              <th scope="col">{t.list.columns.staffId}</th>
                              <th scope="col">{t.list.columns.userId}</th>
                              <th scope="col">{t.list.columns.position}</th>
                              <th scope="col">{t.list.columns.status}</th>
                              <th scope="col">{t.list.columns.updatedAt}</th>
                              <th scope="col">{t.list.columns.actions}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {visibleStaff.map((member) => (
                              <tr key={member.id}>
                                <th scope="row">#{member.id}</th>
                                <td>#{member.userId}</td>
                                <td>{member.position ?? t.list.noPosition}</td>
                                <td>
                                  <span
                                    className={`${styles.badge} ${
                                      member.status === "ACTIVE"
                                        ? styles.badgeActive
                                        : styles.badgeInactive
                                    }`}
                                  >
                                    {t.status[member.status]}
                                  </span>
                                </td>
                                <td>{formatBookingTimestamp(member.updatedAt)}</td>
                                <td>
                                  <div className={styles.rowActions}>
                                    <button
                                      type="button"
                                      className={styles.softButton}
                                      disabled={!canWrite}
                                      onClick={() =>
                                        vm.openDialog("edit", member)
                                      }
                                    >
                                      <Pencil size={13} aria-hidden="true" />
                                      {t.list.editPosition}
                                    </button>
                                    {member.status === "ACTIVE" ? (
                                      <button
                                        type="button"
                                        className={styles.dangerButton}
                                        disabled={!canWrite}
                                        onClick={() =>
                                          vm.openDialog("deactivate", member)
                                        }
                                      >
                                        <UserMinus size={13} aria-hidden="true" />
                                        {t.list.deactivate}
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        className={styles.primaryButton}
                                        disabled={!canWrite}
                                        onClick={() =>
                                          vm.openDialog("reactivate", member)
                                        }
                                      >
                                        <UserCheck size={13} aria-hidden="true" />
                                        {t.list.reactivate}
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className={styles.empty}>
                        <h3>
                          {vm.staff.length === 0
                            ? t.list.emptyTitle
                            : t.list.emptyFilteredTitle}
                        </h3>
                        <p>
                          {vm.staff.length === 0
                            ? t.list.emptyDescription
                            : t.list.emptyFilteredDescription}
                        </p>
                        {vm.staff.length > 0 && (
                          <button
                            type="button"
                            className={styles.softButton}
                            onClick={() => vm.setFilters(INITIAL_STAFF_FILTERS)}
                          >
                            {t.list.clearFilters}
                          </button>
                        )}
                      </div>
                    )}
                    <p className={styles.listNote}>{t.list.statusNote}</p>
                  </>
                )}
              </section>
            </>
          )}
        </>
      )}

      {vm.showDialog && editor && (
        <ProviderWorkspaceDialog
          title={dialogTitle}
          subtitle={dialogSubtitle}
          disableClose={dialogBusy}
          restoreFocusFallbackId="provider-staff-title"
          onClose={vm.closeDialog}
        >
          <form onSubmit={handleDialogSubmit} noValidate className={styles.form}>
            {editor.mode === "create" && (
              <div className={styles.field}>
                <label htmlFor={`${fieldPrefix}-userId`}>
                  {t.dialog.userIdLabel}
                </label>
                <input
                  id={`${fieldPrefix}-userId`}
                  name="userId"
                  type="text"
                  inputMode="numeric"
                  required
                  placeholder={t.dialog.userIdPlaceholder}
                  value={editor.draft.userId}
                  disabled={dialogBusy || editor.uncertain !== null}
                  aria-invalid={Boolean(editor.errors.userId)}
                  aria-describedby={
                    editor.errors.userId
                      ? `${fieldPrefix}-userId-error`
                      : `${fieldPrefix}-userId-hint`
                  }
                  onChange={(event) =>
                    vm.changeDraftField("userId", event.target.value)
                  }
                />
                <p id={`${fieldPrefix}-userId-hint`} className={styles.fieldHint}>
                  {t.dialog.userIdHint}
                </p>
                {editor.errors.userId && (
                  <p
                    id={`${fieldPrefix}-userId-error`}
                    role="alert"
                    className={styles.fieldError}
                  >
                    {editor.errors.userId}
                  </p>
                )}
              </div>
            )}

            {(editor.mode === "create" || editor.mode === "edit") && (
              <div className={styles.field}>
                <label htmlFor={`${fieldPrefix}-position`}>
                  {t.dialog.positionLabel}
                </label>
                <input
                  id={`${fieldPrefix}-position`}
                  name="position"
                  type="text"
                  maxLength={100}
                  placeholder={t.dialog.positionPlaceholder}
                  value={editor.draft.position}
                  disabled={dialogBusy || editor.uncertain !== null}
                  aria-invalid={Boolean(editor.errors.position)}
                  aria-describedby={
                    editor.errors.position
                      ? `${fieldPrefix}-position-error`
                      : `${fieldPrefix}-position-hint`
                  }
                  onChange={(event) =>
                    vm.changeDraftField("position", event.target.value)
                  }
                />
                <p id={`${fieldPrefix}-position-hint`} className={styles.fieldHint}>
                  {t.dialog.positionHint}
                </p>
                {editor.errors.position && (
                  <p
                    id={`${fieldPrefix}-position-error`}
                    role="alert"
                    className={styles.fieldError}
                  >
                    {editor.errors.position}
                  </p>
                )}
              </div>
            )}

            {editor.mode === "deactivate" && (
              <p>
                {formatMessage(t.dialog.deactivateConfirmBody, {
                  staffId: editor.staffId ?? "",
                  userId: editor.targetUserId ?? "",
                })}
              </p>
            )}

            {editor.mode === "reactivate" && (
              <p>
                {formatMessage(t.dialog.reactivateConfirmBody, {
                  staffId: editor.staffId ?? "",
                  userId: editor.targetUserId ?? "",
                })}
              </p>
            )}

            {editor.uncertain ? (
              <div className={styles.warning} role="alert">
                <AlertTriangle size={18} aria-hidden="true" />
                <div className={styles.warningBody}>
                  <strong>{t.unknown.title}</strong>
                  <p>{t.unknown.description}</p>
                  {editor.reconcileNote && (
                    <p role="status">{editor.reconcileNote}</p>
                  )}
                  <div className={styles.inlineActions}>
                    <button
                      type="button"
                      className={styles.primaryButton}
                      disabled={
                        dialogBusy ||
                        vm.cooldownSeconds > 0 ||
                        sessionBoundary.lockActions
                      }
                      onClick={() => void vm.reconcileUnknown()}
                    >
                      <RefreshCw size={14} aria-hidden="true" />
                      {editor.reconciling
                        ? t.unknown.reconciling
                        : t.unknown.reconcileButton}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <>
                {editor.error && (
                  <p role="alert" className={styles.error}>
                    {getProviderErrorMessage(editor.error, vm.cooldownSeconds)}
                  </p>
                )}
                <div className={styles.dialogActions}>
                  <button
                    type="button"
                    className={styles.softButton}
                    disabled={dialogBusy}
                    onClick={vm.closeDialog}
                  >
                    {t.dialog.cancel}
                  </button>
                  <button
                    type="submit"
                    className={
                      editor.mode === "deactivate"
                        ? styles.dangerButton
                        : styles.primaryButton
                    }
                    disabled={
                      dialogBusy ||
                      !vm.canManageResources ||
                      vm.cooldownSeconds > 0
                    }
                  >
                    {editor.submitting
                      ? t.dialog.submitting
                      : editor.mode === "create"
                        ? t.dialog.submitCreate
                        : editor.mode === "edit"
                          ? t.dialog.submitEdit
                          : editor.mode === "deactivate"
                            ? t.dialog.submitDeactivate
                            : t.dialog.submitReactivate}
                  </button>
                </div>
              </>
            )}
          </form>
        </ProviderWorkspaceDialog>
      )}
    </div>
  );
}
