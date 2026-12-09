"use client";

import Link from "next/link";
import { ArrowRight, ChartColumn, RefreshCw } from "lucide-react";
import { formatMessage, vi } from "../../../lib/locale";
import type { RoleSessionBoundaryDecision } from "../../../lib/auth/roleBoundary";
import { getAdminErrorMessage } from "../../admin-workspace/liveApi";
import {
  ADMIN_PROVIDER_STATUS_META,
  formatAdminCount,
  formatAdminDateTime,
  type AdminForbiddenRoleState,
} from "../../admin-workspace/adminLiveCommon";
import { AdminStatus } from "../../admin-workspace/components/AdminPrimitives";
import AdminSessionStatus from "../../admin-workspace/components/AdminSessionStatus";
import styles from "../../admin-workspace/admin.module.css";
import {
  ADMIN_OVERVIEW_QUEUE_LINKS,
  buildAdminOverviewMetrics,
  type AdminOverviewPendingState,
  type AdminOverviewStatsState,
} from "../adminOverviewLogic";
import { useAdminOverview } from "../useAdminOverview";

export function AdminOverviewView({
  boundary,
  forbiddenRoleState,
  statsState,
  pendingState,
  cooldownSeconds,
  retryingSession,
  onReloadStats,
  onReloadPending,
  onReloadAll,
  onRetrySession,
  onRecheckForbiddenRole,
}: {
  boundary: RoleSessionBoundaryDecision;
  forbiddenRoleState: AdminForbiddenRoleState;
  statsState: AdminOverviewStatsState;
  pendingState: AdminOverviewPendingState;
  cooldownSeconds: number;
  retryingSession: boolean;
  onReloadStats: () => void;
  onReloadPending: () => void;
  onReloadAll: () => void;
  onRetrySession: () => void;
  onRecheckForbiddenRole: () => void;
}) {
  if (boundary.mode !== "authorized" || forbiddenRoleState !== "none") {
    return (
      <AdminSessionStatus
        boundary={boundary}
        forbiddenRoleState={forbiddenRoleState}
        retryingSession={retryingSession}
        cooldownSeconds={cooldownSeconds}
        onRetrySession={onRetrySession}
        onRecheckForbiddenRole={onRecheckForbiddenRole}
      />
    );
  }

  const t = vi.admin.overview;
  const live = t.live;
  const statsBusy = statsState.status === "loading";
  const pendingBusy = pendingState.status === "loading";
  const metrics = statsState.data
    ? buildAdminOverviewMetrics(statsState.data)
    : null;
  const pendingProviders = pendingState.data ?? [];

  return (
    <div className={styles.page}>
      <header className={styles.intro}>
        <div>
          <h1>{t.title}</h1>
          <p>{live.description}</p>
        </div>
        <div className={styles.inlineActions}>
          <span className={styles.muted}>{live.scopeNote}</span>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={
              boundary.lockActions ||
              cooldownSeconds > 0 ||
              (statsBusy && pendingBusy)
            }
            onClick={onReloadAll}
          >
            <RefreshCw size={14} aria-hidden="true" /> {live.reloadAll}
          </button>
        </div>
      </header>

      <section className={styles.priority}>
        <div>
          <h2>{t.priorityTitle}</h2>
          <p>{live.priorityDescription}</p>
        </div>
        <div>
          <Link href="/admin/providers?status=PENDING" prefetch={false}>
            {t.viewProfiles}
          </Link>
          <Link href="/admin/users" prefetch={false}>
            {live.viewUsers}
          </Link>
        </div>
      </section>

      <section
        aria-label={live.metricsLabel}
        aria-busy={statsBusy}
      >
        {statsState.status === "error" && !metrics ? (
          <div className={styles.card}>
            <div className={styles.state}>
              <h2 role="alert">{live.statsErrorTitle}</h2>
              <p>
                {statsState.error
                  ? getAdminErrorMessage(statsState.error, cooldownSeconds)
                  : live.statsErrorHint}
              </p>
              <p>{live.statsErrorHint}</p>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={boundary.lockActions || cooldownSeconds > 0}
                onClick={onReloadStats}
              >
                {live.retryStats}
              </button>
            </div>
          </div>
        ) : statsBusy && !metrics ? (
          <div className={styles.card}>
            <div className={styles.state} role="status">
              <span className={styles.spinner} aria-hidden="true" />
              {live.loadingStats}
            </div>
          </div>
        ) : metrics ? (
          <div className={styles.page}>
            {statsState.status === "error" && statsState.error && (
              <div className={styles.feedbackError} role="alert">
                <p>{getAdminErrorMessage(statsState.error, cooldownSeconds)}</p>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={boundary.lockActions || cooldownSeconds > 0}
                  onClick={onReloadStats}
                >
                  {live.retryStats}
                </button>
              </div>
            )}
            <div className={styles.metricsFive}>
              {metrics.map((item) => (
                <article key={item.key}>
                  <h2>{item.label}</h2>
                  <p className={styles.metricValue}>
                    {formatAdminCount(item.total)}
                  </p>
                  <p>{item.hint}</p>
                </article>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      <div className={styles.overviewGrid}>
        <section className={styles.card}>
          <h2>{live.chartTitle}</h2>
          <div className={styles.chartPending}>
            <ChartColumn size={40} aria-hidden="true" />
            <p>{live.chartUnsupported}</p>
          </div>
        </section>

        <section className={styles.card}>
          <h2>{t.queueTitle}</h2>
          <p className={styles.muted}>{live.queueDescription}</p>
          <div className={styles.queue}>
            {ADMIN_OVERVIEW_QUEUE_LINKS.map((item) => (
              <Link href={item.href} key={item.href} prefetch={false}>
                {item.label}
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
            ))}
          </div>
        </section>
      </div>

      <section
        className={styles.card}
        aria-labelledby="pending-providers-title"
        aria-busy={pendingBusy}
      >
        <div className={styles.sectionHeading}>
          <div>
            <h2 id="pending-providers-title">{t.pendingProvidersTitle}</h2>
            <p>{live.pendingProvidersDescription}</p>
          </div>
          <div className={styles.inlineActions}>
            {pendingState.status === "ready" && (
              <p role="status">
                {formatMessage(live.pendingCount, {
                  count: pendingProviders.length,
                })}
              </p>
            )}
            <Link
              href="/admin/providers?status=PENDING"
              prefetch={false}
              className={styles.textButton}
            >
              {t.viewAll} <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
        </div>

        {pendingState.status === "error" && !pendingState.data ? (
          <div className={styles.state}>
            <h3 role="alert">{live.pendingErrorTitle}</h3>
            {pendingState.error && (
              <p>{getAdminErrorMessage(pendingState.error, cooldownSeconds)}</p>
            )}
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={boundary.lockActions || cooldownSeconds > 0}
              onClick={onReloadPending}
            >
              {live.retryPending}
            </button>
          </div>
        ) : pendingBusy && !pendingState.data ? (
          <div className={styles.state} role="status">
            <span className={styles.spinner} aria-hidden="true" />
            {live.loadingPending}
          </div>
        ) : pendingProviders.length === 0 ? (
          <div className={styles.state}>
            <h3>{live.noPendingTitle}</h3>
            <p>{live.noPendingDescription}</p>
          </div>
        ) : (
          <>
            {pendingState.status === "error" && pendingState.error && (
              <div className={styles.feedbackError} role="alert">
                <p>
                  {getAdminErrorMessage(pendingState.error, cooldownSeconds)}
                </p>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={boundary.lockActions || cooldownSeconds > 0}
                  onClick={onReloadPending}
                >
                  {live.retryPending}
                </button>
              </div>
            )}
            <div
              className={styles.tableFrame}
              tabIndex={0}
              role="region"
              aria-label={t.pendingTableLabel}
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">{live.idColumn}</th>
                    <th scope="col">{t.facilityColumn}</th>
                    <th scope="col">{t.ownerColumn}</th>
                    <th scope="col">{live.contactAddressColumn}</th>
                    <th scope="col">{live.createdAtColumn}</th>
                    <th scope="col">{t.statusColumn}</th>
                    <th scope="col">{live.actionColumn}</th>
                  </tr>
                </thead>
                <tbody>
                  {pendingProviders.map((provider) => (
                    <tr key={provider.id}>
                      <td>
                        <span className={styles.idTag}>#{provider.id}</span>
                      </td>
                      <th scope="row">{provider.businessName}</th>
                      <td>
                        {provider.owner.fullName}
                        <span className={styles.subText}>
                          {provider.owner.email}
                        </span>
                      </td>
                      <td>
                        {provider.phone ?? vi.admin.workspace.common.emptyValue}
                        <span className={styles.subText}>
                          {provider.address}
                        </span>
                      </td>
                      <td>{formatAdminDateTime(provider.createdAt)}</td>
                      <td>
                        <AdminStatus
                          status={
                            ADMIN_PROVIDER_STATUS_META[provider.approvalStatus]
                          }
                        />
                      </td>
                      <td>
                        <Link
                          href="/admin/providers?status=PENDING"
                          prefetch={false}
                          className={styles.textButton}
                        >
                          {live.manageAtProviders}{" "}
                          <ArrowRight size={13} aria-hidden="true" />
                        </Link>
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
    </div>
  );
}

export default function AdminOverviewPage() {
  const state = useAdminOverview();
  return (
    <AdminOverviewView
      boundary={state.boundary}
      forbiddenRoleState={state.forbiddenRoleState}
      statsState={state.statsState}
      pendingState={state.pendingState}
      cooldownSeconds={state.cooldownSeconds}
      retryingSession={state.retryingSession}
      onReloadStats={() => void state.reloadStats()}
      onReloadPending={() => void state.reloadPending()}
      onReloadAll={() => void state.reloadAll()}
      onRetrySession={() => void state.retrySession()}
      onRecheckForbiddenRole={() => void state.recheckAfterForbiddenRole()}
    />
  );
}
