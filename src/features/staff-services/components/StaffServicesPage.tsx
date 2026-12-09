"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Info,
  LoaderCircle,
  RefreshCw,
  Search,
  ShieldAlert,
} from "lucide-react";
import { isRequestCancelled } from "@/lib/api/errors";
import { evaluateRoleSessionBoundary } from "@/lib/auth/roleBoundary";
import { formatMessage, vi } from "@/lib/locale";
import { formatVndAmount } from "@/features/provider-bookings/bookingLogic";
import { apiMessage, retrySession } from "@/features/session/client";
import { roleHome } from "@/features/session/model";
import { useSession } from "@/features/session/SessionProvider";
import {
  filterStaffServices,
  loadStaffReadonlyServices,
  type StaffServicesResolution,
} from "../staffServicesLogic";
import styles from "@/features/staff-bookings/staffBookings.module.css";

type LoadState =
  | { status: "idle" | "loading"; data: StaffServicesResolution | null; error: null }
  | { status: "ready"; data: StaffServicesResolution; error: null }
  | { status: "error"; data: StaffServicesResolution | null; error: string };

export default function StaffServicesPage() {
  const sessionState = useSession();
  const prevIdentityRef = useRef<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const boundary = evaluateRoleSessionBoundary(
    "PROVIDER_STAFF",
    prevIdentityRef.current,
    { status: sessionState.status, session: sessionState.session },
  );

  useEffect(() => {
    prevIdentityRef.current = boundary.identity;
  }, [boundary.identity]);

  const wrongRoleHomeHref = sessionState.session?.user
    ? roleHome(sessionState.session.user.role)
    : "/discover";

  const [loadState, setLoadState] = useState<LoadState>({
    status: "idle",
    data: null,
    error: null,
  });
  const [query, setQuery] = useState("");
  const [retryingSession, setRetryingSession] = useState(false);

  const loadServices = useCallback(async () => {
    if (!boundary.canFetch) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoadState((prev) => ({
      status: "loading",
      data: prev.data,
      error: null,
    }));
    try {
      const resolution = await loadStaffReadonlyServices(controller.signal);
      if (controller.signal.aborted) return;
      setLoadState({ status: "ready", data: resolution, error: null });
    } catch (err) {
      if (isRequestCancelled(err) || controller.signal.aborted) return;
      setLoadState((prev) => ({
        status: "error",
        data: prev.data,
        error: apiMessage(err),
      }));
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    }
  }, [boundary.canFetch]);

  useEffect(() => {
    if (boundary.resetPrivateState) {
      controllerRef.current?.abort();
      setLoadState({ status: "idle", data: null, error: null });
      setQuery("");
      return;
    }
    if (boundary.canFetch) {
      void loadServices();
    }
    return () => {
      controllerRef.current?.abort();
    };
  }, [boundary.canFetch, boundary.identity, boundary.resetPrivateState, loadServices]);

  async function handleRetrySession() {
    if (retryingSession) return;
    setRetryingSession(true);
    try {
      await retrySession();
    } finally {
      setRetryingSession(false);
    }
  }

  const t = vi.staff.services;

  if (boundary.mode === "session-pending") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{t.page.roleTab}</div>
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
        <div className={styles.staffTab}>{t.page.roleTab}</div>
        <section className={styles.statusCard} role="alert">
          <h2>{vi.staff.workspace.session.errorTitle}</h2>
          <p>{vi.staff.workspace.session.errorDescription}</p>
          <div className={styles.inlineActions}>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={retryingSession}
              onClick={() => void handleRetrySession()}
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
        <div className={styles.staffTab}>{t.page.roleTab}</div>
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
        <div className={styles.staffTab}>{t.page.roleTab}</div>
        <section className={styles.statusCard} role="alert">
          <h2>{vi.staff.workspace.session.wrongRole}</h2>
          <div className={styles.inlineActions}>
            <Link
              href={wrongRoleHomeHref}
              prefetch={false}
              className={styles.primaryLink}
            >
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

  const data = loadState.data;

  if (data?.kind === "association-required") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{t.page.roleTab}</div>
        <section className={styles.statusCard} role="alert">
          <span className={styles.statusBadge}>
            <ShieldAlert size={15} aria-hidden="true" />
            {vi.staff.workspace.session.associationRequiredBadge}
          </span>
          <h2>{vi.staff.workspace.session.associationRequiredTitle}</h2>
          <p>{vi.staff.workspace.session.associationRequiredDescription}</p>
          <div className={styles.inlineActions}>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={loadState.status === "loading"}
              onClick={() => void loadServices()}
            >
              <RefreshCw size={16} aria-hidden="true" />
              {vi.staff.workspace.session.checkAgain}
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

  if (data?.kind === "forbidden-role") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{t.page.roleTab}</div>
        <section className={styles.statusCard} role="alert">
          <h2>{vi.staff.workspace.session.forbiddenRoleTitle}</h2>
          <p>{vi.staff.workspace.session.forbiddenRoleDescription}</p>
          <div className={styles.inlineActions}>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={loadState.status === "loading"}
              onClick={() => void loadServices()}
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

  const allServices =
    data && (data.kind === "public-ready" || data.kind === "provider-not-public")
      ? data.services
      : [];
  const visibleServices = filterStaffServices(allServices, query);

  return (
    <div className={styles.page} lang="vi">
      <div className={styles.staffTab}>{t.page.roleTab}</div>

      <header className={styles.intro}>
        <div>
          <h1>{t.page.title}</h1>
          <p>{t.page.description}</p>
        </div>
        <div className={styles.introActions}>
          <button
            type="button"
            className={styles.permissionsButton}
            disabled={loadState.status === "loading" || boundary.lockActions}
            onClick={() => void loadServices()}
          >
            <RefreshCw size={15} aria-hidden="true" />
            {loadState.status === "loading" ? t.page.refreshing : t.page.refresh}
          </button>
        </div>
      </header>

      <p className={styles.liveBanner}>
        <Info size={16} aria-hidden="true" />
        <span>{t.page.readonlyNotice}</span>
      </p>

      {data?.kind === "public-ready" && (
        <section
          className={styles.statusCard}
          aria-labelledby="staff-provider-card-title"
        >
          <h2 id="staff-provider-card-title">{data.provider.businessName}</h2>
          <dl className={styles.facts}>
            <div>
              <dt>{t.providerCard.address}</dt>
              <dd>{data.provider.address}</dd>
            </div>
            <div>
              <dt>{t.providerCard.description}</dt>
              <dd>{data.provider.description ?? t.providerCard.noDescription}</dd>
            </div>
            <div>
              <dt>{t.providerCard.rating}</dt>
              <dd>
                {data.provider.ratingCount > 0
                  ? formatMessage(t.providerCard.ratingValue, {
                      avg: data.provider.ratingAvg,
                      count: data.provider.ratingCount,
                    })
                  : t.providerCard.noRating}
              </dd>
            </div>
            <div>
              <dt>{t.providerCard.serviceCount}</dt>
              <dd>{data.provider.serviceCount}</dd>
            </div>
          </dl>
        </section>
      )}

      {data?.kind === "provider-not-public" && (
        <div className={styles.warning} role="note">
          <Info size={18} aria-hidden="true" />
          <div className={styles.warningBody}>
            <h4>{t.catalog.unpublicNoticeTitle}</h4>
            <p>{t.catalog.unpublicNoticeDescription}</p>
          </div>
        </div>
      )}

      <section
        className={styles.listCard}
        aria-labelledby="staff-services-catalog-title"
        aria-busy={loadState.status === "loading"}
      >
        <div className={styles.listHeading}>
          <h2 id="staff-services-catalog-title">{t.catalog.title}</h2>
        </div>

        {loadState.status === "loading" && !data ? (
          <p role="status" className={styles.feedback}>
            <LoaderCircle size={20} aria-hidden="true" />
            {t.catalog.loading}
          </p>
        ) : loadState.status === "error" && !data ? (
          <div className={styles.error} role="alert">
            <h3>{t.catalog.errorTitle}</h3>
            <p>
              <AlertCircle size={18} aria-hidden="true" />
              {loadState.error}
            </p>
            <div className={styles.inlineActions}>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => void loadServices()}
              >
                {t.catalog.retry}
              </button>
            </div>
          </div>
        ) : data?.kind === "no-bookings" ? (
          <div className={styles.empty}>
            <h3>{t.catalog.emptyNoBookingsTitle}</h3>
            <p>{t.catalog.emptyNoBookingsDescription}</p>
          </div>
        ) : (
          <>
            <div className={styles.searchRow}>
              <label className={styles.search}>
                <span className={styles.srOnly}>{t.catalog.searchLabel}</span>
                <Search size={16} aria-hidden="true" />
                <input
                  type="search"
                  placeholder={t.catalog.searchPlaceholder}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            </div>

            <p className={styles.resultCount} role="status">
              {formatMessage(t.catalog.resultCount, {
                visible: visibleServices.length,
                total: allServices.length,
              })}
            </p>

            {visibleServices.length > 0 ? (
              <div className={styles.tableFrame} tabIndex={0} role="region" aria-label={t.catalog.title}>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{t.catalog.columns.name}</th>
                      <th scope="col">{t.catalog.columns.category}</th>
                      <th scope="col">{t.catalog.columns.duration}</th>
                      <th scope="col">{t.catalog.columns.price}</th>
                      <th scope="col">{t.catalog.columns.description}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleServices.map((service) => (
                      <tr key={service.id}>
                        <th scope="row">{service.name}</th>
                        <td>
                          {service.categoryName ??
                            t.catalog.derivedCategoryFallback}
                        </td>
                        <td>
                          {formatMessage(t.catalog.durationMinutes, {
                            minutes: service.durationMinutes,
                          })}
                        </td>
                        <td>{formatVndAmount(service.price)}</td>
                        <td>{service.description ?? t.catalog.noDescription}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className={styles.empty}>
                <h3>{t.catalog.emptyFilteredTitle}</h3>
                <p>{t.catalog.emptyFilteredDescription}</p>
                {query && (
                  <button
                    type="button"
                    className={styles.clearButton}
                    onClick={() => setQuery("")}
                  >
                    {t.catalog.clearFilters}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
