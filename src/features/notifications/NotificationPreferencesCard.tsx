"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AlertCircle, BellRing, CheckCircle2, Info } from "lucide-react";
import { formatMessage, vi } from "@/lib/locale";
import { isRequestCancelled } from "@/lib/api/errors";
import { useSession } from "@/features/session/SessionProvider";
import {
  getNotificationPreferences,
  notificationApiMessage,
  publishPreferenceSync,
  saveNotificationPreferencesWithReconcile,
  subscribePreferenceSync,
} from "./liveApi";
import type { NotificationPreferences } from "./model";
import styles from "./preferences.module.css";

const copy = vi.notifications.preferences;

type BrowserPushState = "unknown" | "unsupported" | "denied" | "available";

function formatPreferenceTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(parsed);
}

export default function NotificationPreferencesCard() {
  const headingId = useId();
  const session = useSession();
  const user =
    session.status === "authenticated" ? (session.session?.user ?? null) : null;
  const identity =
    user && session.session
      ? `${session.session.generation}:${user.id}:${user.role}`
      : null;

  const [preferences, setPreferences] =
    useState<NotificationPreferences | null>(null);
  const [phase, setPhase] = useState<
    "idle" | "loading" | "ready" | "saving" | "reconciling" | "error"
  >("idle");
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "success" | "notice";
    message: string;
  } | null>(null);
  const [browserPush, setBrowserPush] = useState<BrowserPushState>("unknown");

  const loadController = useRef<AbortController | null>(null);
  const saveController = useRef<AbortController | null>(null);
  const identityRef = useRef<string | null>(identity);

  useEffect(() => {
    identityRef.current = identity;
  }, [identity]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const nextState: BrowserPushState =
      typeof window.Notification === "undefined"
        ? "unsupported"
        : window.Notification.permission === "denied"
          ? "denied"
          : "available";
    const frame = window.requestAnimationFrame(() => {
      setBrowserPush(nextState);
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const load = useCallback(async (expectedIdentity: string | null) => {
    loadController.current?.abort();
    if (!expectedIdentity) return;
    const controller = new AbortController();
    loadController.current = controller;
    setPhase("loading");
    setError(null);
    try {
      const next = await getNotificationPreferences({
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        loadController.current !== controller ||
        identityRef.current !== expectedIdentity
      ) {
        return;
      }
      setPreferences(next);
      setPhase("ready");
      publishPreferenceSync(expectedIdentity, next);
    } catch (err) {
      if (
        controller.signal.aborted ||
        loadController.current !== controller ||
        identityRef.current !== expectedIdentity ||
        isRequestCancelled(err)
      ) {
        return;
      }
      setError(notificationApiMessage(err, copy.loadError));
      setPhase("error");
    }
  }, []);

  useEffect(() => {
    saveController.current?.abort();
    saveController.current = null;
    loadController.current?.abort();
    loadController.current = null;

    if (!identity) {
      let active = true;
      void Promise.resolve().then(() => {
        if (!active) return;
        setPreferences(null);
        setPhase("idle");
        setError(null);
        setFeedback(null);
      });
      return () => {
        active = false;
      };
    }

    let active = true;
    const currentIdentity = identity;
    void Promise.resolve().then(() => {
      if (!active) return;
      setPreferences(null);
      setFeedback(null);
      void load(currentIdentity);
    });

    const unsubscribe = subscribePreferenceSync((syncedIdentity, next) => {
      if (syncedIdentity === currentIdentity && identityRef.current === currentIdentity) {
        setPreferences(next);
        setPhase((prev) => (prev === "saving" || prev === "reconciling" ? prev : "ready"));
      }
    });

    return () => {
      active = false;
      unsubscribe();
      loadController.current?.abort();
      saveController.current?.abort();
    };
  }, [identity, load]);

  if (!identity) return null;

  const busy =
    phase === "loading" || phase === "saving" || phase === "reconciling";

  async function handleToggle() {
    if (!identity || !preferences || busy) return;
    const activeIdentity = identity;
    const targetEnabled = !preferences.pushEnabled;
    saveController.current?.abort();
    const controller = new AbortController();
    saveController.current = controller;
    setPhase("saving");
    setError(null);
    setFeedback(null);

    try {
      const outcome = await saveNotificationPreferencesWithReconcile(
        targetEnabled,
        {
          signal: controller.signal,
          onReconciling: () => {
            if (
              !controller.signal.aborted &&
              saveController.current === controller &&
              identityRef.current === activeIdentity
            ) {
              setPhase("reconciling");
            }
          },
        },
      );
      if (
        controller.signal.aborted ||
        saveController.current !== controller ||
        identityRef.current !== activeIdentity
      ) {
        return;
      }

      if (outcome.kind === "saved") {
        setPreferences(outcome.preferences);
        setPhase("ready");
        setFeedback({
          tone: "success",
          message: outcome.preferences.pushEnabled ? copy.savedOn : copy.savedOff,
        });
        publishPreferenceSync(activeIdentity, outcome.preferences);
        return;
      }

      if (outcome.kind === "reconciled-applied") {
        setPreferences(outcome.preferences);
        setPhase("ready");
        setFeedback({
          tone: "success",
          message: copy.reconciledApplied,
        });
        publishPreferenceSync(activeIdentity, outcome.preferences);
        return;
      }

      if (outcome.kind === "reconciled-unchanged") {
        setPreferences(outcome.preferences);
        setPhase("ready");
        setFeedback({
          tone: "notice",
          message: copy.reconciledUnchanged,
        });
        publishPreferenceSync(activeIdentity, outcome.preferences);
        return;
      }

      if (outcome.kind === "uncertain") {
        setPhase("ready");
        setError(copy.uncertainError);
        return;
      }

      setPhase("ready");
      setError(notificationApiMessage(outcome.error, copy.saveError));
    } catch (err) {
      if (
        controller.signal.aborted ||
        saveController.current !== controller ||
        identityRef.current !== activeIdentity ||
        isRequestCancelled(err)
      ) {
        return;
      }
      setPhase("ready");
      setError(notificationApiMessage(err, copy.saveError));
    } finally {
      if (saveController.current === controller) {
        saveController.current = null;
      }
    }
  }

  return (
    <section
      className={styles.card}
      aria-labelledby={headingId}
      aria-busy={busy}
      data-testid="notification-preferences-card"
    >
      <div className={styles.header}>
        <div className={styles.headingGroup}>
          <div className={styles.titleRow}>
            <BellRing size={18} aria-hidden="true" />
            <h2 id={headingId} className={styles.title}>
              {copy.title}
            </h2>
          </div>
          <p className={styles.description}>{copy.description}</p>
        </div>
        {preferences && (
          <span
            className={`${styles.statusPill} ${preferences.pushEnabled ? styles.statusOn : styles.statusOff}`}
            data-testid="push-status-pill"
          >
            {preferences.pushEnabled ? copy.statusOn : copy.statusOff}
          </span>
        )}
      </div>

      {phase === "loading" && !preferences && (
        <p role="status" className={styles.statusText}>
          {copy.loading}
        </p>
      )}

      {preferences && (
        <div className={styles.controlRow}>
          <div className={styles.controlMeta}>
            <span className={styles.controlLabel}>{copy.toggleLabel}</span>
            <div className={styles.timestamps}>
              {preferences.pushEnabled && preferences.pushEnabledAt && (
                <span>
                  {formatMessage(copy.enabledSince, {
                    dateTime: formatPreferenceTime(preferences.pushEnabledAt),
                  })}
                </span>
              )}
              {preferences.updatedAt ? (
                <span>
                  {formatMessage(copy.updatedAt, {
                    dateTime: formatPreferenceTime(preferences.updatedAt),
                  })}
                </span>
              ) : (
                <span>{copy.neverChanged}</span>
              )}
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={preferences.pushEnabled}
            aria-label={copy.toggleLabel}
            disabled={busy}
            className={styles.switchButton}
            onClick={() => void handleToggle()}
            data-testid="push-preference-switch"
          >
            <span className={styles.track} aria-hidden="true">
              <span className={styles.thumb} />
            </span>
            <span>
              {preferences.pushEnabled ? copy.statusOn : copy.statusOff}
            </span>
          </button>
        </div>
      )}

      {(phase === "saving" || phase === "reconciling") && (
        <p role="status" className={styles.statusText}>
          {phase === "reconciling" ? copy.reconciling : copy.saving}
        </p>
      )}

      {feedback && (
        <div
          role="status"
          className={
            feedback.tone === "success" ? styles.successBox : styles.noticeBox
          }
        >
          {feedback.tone === "success" ? (
            <CheckCircle2 size={18} aria-hidden="true" />
          ) : (
            <Info size={18} aria-hidden="true" />
          )}
          <div className={styles.noticeContent}>
            <p>{feedback.message}</p>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className={styles.errorBox}>
          <div className={styles.titleRow}>
            <AlertCircle size={18} aria-hidden="true" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            className={styles.retryButton}
            disabled={busy}
            onClick={() => void load(identity)}
          >
            {copy.reload}
          </button>
        </div>
      )}

      {preferences && !preferences.pushAvailable && (
        <div
          className={styles.noticeBox}
          role="note"
          data-testid="push-unavailable-fallback"
        >
          <Info size={18} aria-hidden="true" />
          <div className={styles.noticeContent}>
            <strong>{copy.pushUnavailableTitle}</strong>
            <p>{copy.pushUnavailableBody}</p>
          </div>
        </div>
      )}

      {browserPush === "unsupported" && (
        <div
          className={styles.warningBox}
          role="note"
          data-testid="browser-push-unsupported"
        >
          <Info size={18} aria-hidden="true" />
          <div className={styles.noticeContent}>
            <strong>{copy.browserUnsupportedTitle}</strong>
            <p>{copy.browserUnsupportedBody}</p>
          </div>
        </div>
      )}

      {browserPush === "denied" && (
        <div
          className={styles.warningBox}
          role="note"
          data-testid="browser-push-denied"
        >
          <Info size={18} aria-hidden="true" />
          <div className={styles.noticeContent}>
            <strong>{copy.browserDeniedTitle}</strong>
            <p>{copy.browserDeniedBody}</p>
          </div>
        </div>
      )}
    </section>
  );
}
