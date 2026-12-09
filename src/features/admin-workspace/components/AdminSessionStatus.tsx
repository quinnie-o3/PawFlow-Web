"use client";

import Link from "next/link";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { vi } from "../../../lib/locale";
import type { RoleSessionBoundaryDecision } from "../../../lib/auth/roleBoundary";
import { roleHome } from "../../session/model";
import { useSession } from "../../session/SessionProvider";
import type { AdminForbiddenRoleState } from "../adminLiveCommon";
import styles from "../admin.module.css";

export default function AdminSessionStatus({
  boundary,
  forbiddenRoleState,
  retryingSession,
  cooldownSeconds = 0,
  onRetrySession,
  onRecheckForbiddenRole,
}: {
  boundary: RoleSessionBoundaryDecision;
  forbiddenRoleState: AdminForbiddenRoleState;
  retryingSession: boolean;
  cooldownSeconds?: number;
  onRetrySession: () => void;
  onRecheckForbiddenRole: () => void;
}) {
  const t = vi.admin.workspace.session;
  const sessionState = useSession();
  const wrongRoleHomeHref = sessionState.session?.user
    ? roleHome(sessionState.session.user.role)
    : "/discover";

  if (boundary.mode === "session-pending") {
    return (
      <div className={styles.page}>
        <section className={styles.statusCard} role="status" aria-busy="true">
          <p className={styles.feedbackInline}>
            <LoaderCircle size={20} aria-hidden="true" />
            {t.pending}
          </p>
        </section>
      </div>
    );
  }

  if (boundary.mode === "session-error") {
    return (
      <div className={styles.page}>
        <section className={styles.statusCard} role="alert">
          <h2>{t.errorTitle}</h2>
          <p>{t.errorDescription}</p>
          <div className={styles.inlineActions}>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={retryingSession}
              onClick={onRetrySession}
            >
              <RefreshCw size={15} aria-hidden="true" />
              {retryingSession ? t.retryingSession : t.retrySession}
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (boundary.mode === "unauthenticated") {
    return (
      <div className={styles.page}>
        <section className={styles.statusCard} role="alert">
          <h2>{t.unauthenticated}</h2>
          <div className={styles.inlineActions}>
            <Link href="/login" prefetch={false} className={styles.primaryButton}>
              {t.goToLogin}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  if (boundary.mode === "wrong-role") {
    return (
      <div className={styles.page}>
        <section className={styles.statusCard} role="alert">
          <h2>{t.wrongRole}</h2>
          <div className={styles.inlineActions}>
            <Link href={wrongRoleHomeHref} prefetch={false} className={styles.primaryButton}>
              {t.goToHome}
            </Link>
            <Link href="/security" prefetch={false} className={styles.linkButton}>
              {t.goToSecurity}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  if (forbiddenRoleState === "syncing") {
    return (
      <div className={styles.page}>
        <section className={styles.statusCard} role="status" aria-busy="true">
          <p className={styles.feedbackInline}>
            <LoaderCircle size={20} aria-hidden="true" />
            {t.forbiddenRoleChecking}
          </p>
        </section>
      </div>
    );
  }

  if (forbiddenRoleState === "stuck") {
    return (
      <div className={styles.page}>
        <section className={styles.statusCard} role="alert">
          <h2>{t.forbiddenRoleTitle}</h2>
          <p>{t.forbiddenRoleDescription}</p>
          <div className={styles.inlineActions}>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={boundary.lockActions || cooldownSeconds > 0}
              onClick={onRecheckForbiddenRole}
            >
              <RefreshCw size={15} aria-hidden="true" />
              {t.recheckPermission}
            </button>
            <Link href="/security" prefetch={false} className={styles.linkButton}>
              {t.goToSecurity}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  return null;
}
