"use client";

import Link from "next/link";
import { useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Info,
  LoaderCircle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useDebouncedSearch } from "@/hooks/useDebouncedSearch";
import { formatMessage, vi } from "@/lib/locale";
import { roleHome } from "@/features/session/model";
import { useSession } from "@/features/session/SessionProvider";
import {
  DEFAULT_STAFF_FILTERS,
  filterStaffBookings,
  getStaffErrorMessage,
} from "../staffBookingLogic";
import type { StaffBookingFilters } from "../types";
import { useStaffBookings } from "../useStaffBookings";
import StaffBookingDetails from "./StaffBookingDetails";
import StaffBookingsList from "./StaffBookingsList";
import StaffBookingsToolbar from "./StaffBookingsToolbar";
import StaffPermissionsDialog from "./StaffPermissionsDialog";
import styles from "../staffBookings.module.css";

export default function StaffBookingsPage() {
  const sessionState = useSession();
  const wrongRoleHomeHref = sessionState.session?.user
    ? roleHome(sessionState.session.user.role)
    : "/discover";
  const {
    boundary,
    staffName,
    listState,
    detailState,
    selectedBookingId,
    summaryBooking,
    draftState,
    pendingUncertainList,
    pendingUncertainIds,
    feedback,
    associationRequired,
    forbiddenRoleState,
    cooldownSeconds,
    retryingSession,
    reloadList,
    recheckAssociation,
    recheckAfterForbiddenRole,
    openBooking,
    closeBooking,
    retryDetail,
    beginAction,
    cancelAction,
    setDraftReason,
    submitAction,
    reconcileUnknown,
    retrySession,
  } = useStaffBookings();

  const [scopedFilters, setScopedFilters] = useState<{
    identity: string | null;
    filters: StaffBookingFilters;
  }>({ identity: null, filters: DEFAULT_STAFF_FILTERS });

  const [scopedPermissions, setScopedPermissions] = useState<{
    identity: string | null;
    open: boolean;
  }>({ identity: null, open: false });

  const filters =
    boundary.identity !== null && scopedFilters.identity === boundary.identity
      ? scopedFilters.filters
      : DEFAULT_STAFF_FILTERS;

  const showPermissions =
    !boundary.closeDialog &&
    !associationRequired &&
    forbiddenRoleState === "none" &&
    boundary.identity !== null &&
    scopedPermissions.identity === boundary.identity &&
    scopedPermissions.open;

  const debouncedQuery = useDebouncedSearch(filters.query);

  function updateFilters(next: StaffBookingFilters) {
    setScopedFilters({ identity: boundary.identity, filters: next });
  }

  function clearFilters() {
    setScopedFilters({
      identity: boundary.identity,
      filters: DEFAULT_STAFF_FILTERS,
    });
  }

  if (boundary.mode === "session-pending") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{vi.staff.bookings.page.roleTab}</div>
        <section className={styles.statusCard} role="status" aria-busy="true">
          <p className={styles.feedback}>
            <LoaderCircle size={22} aria-hidden="true" />
            {vi.staff.workspace.session.pending}
          </p>
        </section>
      </div>
    );
  }

  if (boundary.mode === "session-error") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{vi.staff.bookings.page.roleTab}</div>
        <section className={styles.statusCard} role="alert">
          <h2>{vi.staff.workspace.session.errorTitle}</h2>
          <p>{vi.staff.workspace.session.errorDescription}</p>
          <div className={styles.inlineActions}>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={retryingSession}
              onClick={() => void retrySession()}
            >
              <RefreshCw size={16} aria-hidden="true" />
              {retryingSession
                ? vi.staff.workspace.session.retryingSession
                : vi.staff.workspace.session.retrySession}
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (boundary.mode === "unauthenticated") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{vi.staff.bookings.page.roleTab}</div>
        <section className={styles.statusCard} role="alert">
          <h2>{vi.staff.workspace.session.unauthenticated}</h2>
          <div className={styles.inlineActions}>
            <Link href="/login" prefetch={false} className={styles.primaryLink}>
              {vi.staff.workspace.session.goToLogin}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  if (boundary.mode === "wrong-role") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{vi.staff.bookings.page.roleTab}</div>
        <section className={styles.statusCard} role="alert">
          <h2>{vi.staff.workspace.session.wrongRole}</h2>
          <div className={styles.inlineActions}>
            <Link href={wrongRoleHomeHref} prefetch={false} className={styles.primaryLink}>
              {vi.staff.workspace.session.goToHome}
            </Link>
            <Link
              href="/security"
              prefetch={false}
              className={styles.linkButton}
            >
              {vi.staff.workspace.session.goToSecurity}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  if (forbiddenRoleState === "syncing") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{vi.staff.bookings.page.roleTab}</div>
        <section className={styles.statusCard} role="status" aria-busy="true">
          <p className={styles.feedback}>
            <LoaderCircle size={22} aria-hidden="true" />
            {vi.staff.workspace.session.forbiddenRoleChecking}
          </p>
        </section>
      </div>
    );
  }

  if (forbiddenRoleState === "stuck") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{vi.staff.bookings.page.roleTab}</div>
        <section className={styles.statusCard} role="alert">
          <h2>{vi.staff.workspace.session.forbiddenRoleTitle}</h2>
          <p>{vi.staff.workspace.session.forbiddenRoleDescription}</p>
          <div className={styles.inlineActions}>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={boundary.lockActions || cooldownSeconds > 0}
              onClick={() => void recheckAfterForbiddenRole()}
            >
              <RefreshCw size={16} aria-hidden="true" />
              {vi.staff.workspace.session.recheckPermission}
            </button>
            <Link
              href="/security"
              prefetch={false}
              className={styles.linkButton}
            >
              {vi.staff.workspace.session.goToSecurity}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  if (associationRequired) {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{vi.staff.bookings.page.roleTab}</div>
        <div className={styles.intro}>
          <div>
            <h1>{vi.staff.bookings.page.title}</h1>
            <p>{vi.staff.bookings.page.description}</p>
          </div>
        </div>
        <section className={styles.statusCard} role="alert">
          <span className={styles.statusBadge}>
            <ShieldAlert size={15} aria-hidden="true" />
            {vi.staff.workspace.session.associationRequiredBadge}
          </span>
          <h2>{vi.staff.workspace.session.associationRequiredTitle}</h2>
          <p>{vi.staff.workspace.session.associationRequiredDescription}</p>
          {pendingUncertainList.length > 0 && (
            <p className={styles.operationWarning}>
              {vi.staff.workspace.session.associationRequiredPendingNote}
            </p>
          )}
          <div className={styles.inlineActions}>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={
                boundary.lockActions ||
                cooldownSeconds > 0 ||
                listState.status === "loading"
              }
              onClick={() => void recheckAssociation()}
            >
              <RefreshCw size={16} aria-hidden="true" />
              {listState.status === "loading"
                ? vi.staff.workspace.session.checkingAgain
                : vi.staff.workspace.session.checkAgain}
            </button>
            <Link
              href="/security"
              prefetch={false}
              className={styles.linkButton}
            >
              {vi.staff.workspace.session.goToSecurity}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  const allBookings = listState.data ?? [];
  const visibleBookings = filterStaffBookings(allBookings, {
    ...filters,
    query: debouncedQuery,
  });
  const hasSearchOrDate =
    filters.query.trim() !== "" ||
    filters.fromDate !== "" ||
    filters.toDate !== "";
  const filtered = hasSearchOrDate || filters.status !== "all";
  const statusOnlyFiltered = !hasSearchOrDate && filters.status !== "all";
  const listLoading = listState.status === "loading";
  const canShowDialog =
    !boundary.closeDialog &&
    !boundary.hidePrivateData &&
    selectedBookingId !== null;

  return (
    <div className={styles.page}>
      <div className={styles.staffTab}>{vi.staff.bookings.page.roleTab}</div>

      <div className={styles.intro}>
        <div>
          <h1>{vi.staff.bookings.page.title}</h1>
          <p>{vi.staff.bookings.page.description}</p>
        </div>
        <div className={styles.introActions}>
          <button
            type="button"
            className={styles.permissionsButton}
            disabled={
              boundary.lockActions || listLoading || cooldownSeconds > 0
            }
            onClick={() => void reloadList()}
          >
            <RefreshCw size={16} aria-hidden="true" />
            {listLoading
              ? vi.staff.bookings.page.refreshing
              : vi.staff.bookings.page.refresh}
          </button>
          <button
            type="button"
            className={styles.permissionsButton}
            onClick={() =>
              setScopedPermissions({ identity: boundary.identity, open: true })
            }
          >
            <ShieldCheck size={18} aria-hidden="true" />
            {vi.staff.bookings.page.permissions}
          </button>
        </div>
      </div>

      <p className={styles.liveBanner}>
        <Info size={16} aria-hidden="true" />
        <span>{vi.staff.bookings.page.piiBanner}</span>
      </p>

      {pendingUncertainList.length > 0 && (
        <div className={styles.warning} role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div className={styles.warningBody}>
            <h4>
              {formatMessage(
                vi.staff.bookings.page.pendingUncertainBannerTitle,
                { count: pendingUncertainList.length },
              )}
            </h4>
            <p>{vi.staff.bookings.page.pendingUncertainBannerBody}</p>
            <div className={styles.inlineActions}>
              {pendingUncertainList.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  className={styles.secondaryButton}
                  disabled={boundary.lockActions}
                  onClick={() => openBooking(entry.key)}
                >
                  {formatMessage(vi.staff.bookings.page.pendingUncertainOpen, {
                    bookingId: entry.key,
                  })}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {feedback && !canShowDialog && (
        <p
          role={feedback.tone === "error" ? "alert" : "status"}
          className={
            feedback.tone === "error"
              ? styles.operationError
              : feedback.tone === "warning"
                ? styles.operationWarning
                : styles.operationSuccess
          }
        >
          {feedback.message}
        </p>
      )}

      <StaffBookingsToolbar
        key={boundary.identity ?? "anonymous"}
        filters={filters}
        onChange={updateFilters}
      />

      <section
        className={styles.listCard}
        aria-labelledby="staff-bookings-title"
        aria-busy={listLoading}
      >
        <div className={styles.listHeading}>
          <h2 id="staff-bookings-title" tabIndex={-1}>
            {vi.staff.bookings.page.listTitle}
          </h2>
          <p>{vi.staff.bookings.page.listDescription}</p>
        </div>

        {listState.status === "error" && listState.data !== null && (
          <div className={styles.error} role="alert">
            <h3>{vi.staff.bookings.page.loadErrorTitle}</h3>
            <p>
              <AlertCircle size={18} aria-hidden="true" />
              {listState.error
                ? getStaffErrorMessage(listState.error, cooldownSeconds)
                : vi.staff.workspace.errors.UNKNOWN_ERROR}
            </p>
            <div className={styles.inlineActions}>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={boundary.lockActions || cooldownSeconds > 0}
                onClick={() => void reloadList()}
              >
                {vi.staff.bookings.page.retry}
              </button>
            </div>
          </div>
        )}

        {listState.status === "loading" && !listState.data ? (
          <p role="status" className={styles.feedback}>
            <LoaderCircle size={22} aria-hidden="true" />
            {vi.staff.bookings.page.loading}
          </p>
        ) : listState.status === "error" && !listState.data ? (
          <div className={styles.error} role="alert">
            <h3>{vi.staff.bookings.page.loadErrorTitle}</h3>
            <p>
              <AlertCircle size={20} aria-hidden="true" />
              {listState.error
                ? getStaffErrorMessage(listState.error, cooldownSeconds)
                : vi.staff.workspace.errors.UNKNOWN_ERROR}
            </p>
            <div className={styles.inlineActions}>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={boundary.lockActions || cooldownSeconds > 0}
                onClick={() => void reloadList()}
              >
                {vi.staff.bookings.page.retry}
              </button>
            </div>
          </div>
        ) : (
          <StaffBookingsList
            bookings={visibleBookings}
            total={allBookings.length}
            filtered={filtered}
            statusOnlyFiltered={statusOnlyFiltered}
            pendingUncertainIds={pendingUncertainIds}
            onOpen={openBooking}
            onClear={clearFilters}
          />
        )}

        <p className={styles.listNote}>
          {vi.staff.bookings.page.transitionRules}
        </p>
      </section>

      {canShowDialog && selectedBookingId && (
        <StaffBookingDetails
          key={selectedBookingId}
          bookingId={selectedBookingId}
          summaryBooking={summaryBooking}
          detailState={detailState}
          draftState={draftState}
          feedback={feedback}
          cooldownSeconds={cooldownSeconds}
          locked={boundary.lockActions}
          onRetryDetail={() => void retryDetail()}
          onReloadList={() => void reloadList()}
          onBeginAction={beginAction}
          onCancelAction={cancelAction}
          onReasonChange={setDraftReason}
          onSubmitAction={(action, reason) => void submitAction(action, reason)}
          onReconcileUnknown={() => void reconcileUnknown()}
          onClose={closeBooking}
        />
      )}

      {showPermissions && (
        <StaffPermissionsDialog
          staffName={staffName}
          onClose={() =>
            setScopedPermissions({ identity: boundary.identity, open: false })
          }
        />
      )}
    </div>
  );
}
