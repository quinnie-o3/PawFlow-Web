"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  BellRing,
  CheckCircle2,
  Info,
  Laptop,
  Smartphone,
  Trash2,
} from "lucide-react";
import { formatMessage, vi } from "@/lib/locale";
import { ApiError, isRequestCancelled } from "@/lib/api/errors";
import { useSession } from "@/features/session/SessionProvider";
import {
  getNotificationPreferences,
  notificationApiMessage,
  publishPreferenceSync,
  saveNotificationPreferencesWithReconcile,
  subscribePreferenceSync,
} from "./liveApi";
import type { NotificationPreferences } from "./model";
import { listPushDevices } from "../push/api";
import { getPushConfig, type PushConfigState } from "../push/config";
import {
  cleanupCurrentDeviceAfterDisable,
  reconcilePushLifecycle,
  registerCurrentBrowserPushDevice,
  revokeUserPushDevice,
} from "../push/manager";
import type { PushDevice } from "../push/model";
import {
  detectBrowserPushCapability,
  requestBrowserNotificationPermission,
} from "../push/transport";
import styles from "./preferences.module.css";

const copy = vi.notifications.preferences;
const devicesCopy = copy.devices;

type BrowserPushState =
  | "unknown"
  | "unsupported"
  | "denied"
  | "default"
  | "granted";

function readBrowserPushState(): BrowserPushState {
  const capability = detectBrowserPushCapability();
  if (!capability.supported) return "unsupported";
  if (capability.permission === "denied") return "denied";
  if (capability.permission === "granted") return "granted";
  return "default";
}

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

function platformLabel(platform: PushDevice["platform"]): string {
  if (platform === "ANDROID") return devicesCopy.platformAndroid;
  if (platform === "IOS") return devicesCopy.platformIos;
  return devicesCopy.platformWeb;
}

function kindLabel(kind: PushDevice["registrationKind"]): string {
  return kind === "FID" ? devicesCopy.kindFid : devicesCopy.kindFcm;
}

export default function NotificationPreferencesCard() {
  const headingId = useId();
  const devicesHeadingId = useId();
  const router = useRouter();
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
    | "idle"
    | "loading"
    | "ready"
    | "saving"
    | "registering"
    | "reconciling"
    | "error"
  >("idle");
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "success" | "notice";
    message: string;
  } | null>(null);
  const [browserPush, setBrowserPush] = useState<BrowserPushState>("unknown");
  const [configStatus, setConfigStatus] = useState<PushConfigState["status"]>(
    () => getPushConfig().status,
  );
  const [devices, setDevices] = useState<PushDevice[]>([]);
  const [devicesLoaded, setDevicesLoaded] = useState(false);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [permissionMismatch, setPermissionMismatch] = useState(false);
  const [mismatchRevokedDevice, setMismatchRevokedDevice] = useState(false);
  const [revokingIds, setRevokingIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const loadController = useRef<AbortController | null>(null);
  const saveController = useRef<AbortController | null>(null);
  const devicesController = useRef<AbortController | null>(null);
  const togglingRef = useRef(false);
  const revokingRef = useRef<Set<string>>(new Set());
  const identityRef = useRef<string | null>(identity);
  const lastFocusReconcileAt = useRef<number>(0);

  useEffect(() => {
    identityRef.current = identity;
  }, [identity]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const frame = window.requestAnimationFrame(() => {
      setBrowserPush(readBrowserPushState());
      setConfigStatus(getPushConfig().status);
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const navigateToLogin = useCallback(
    (href: string) => {
      router.replace(href);
    },
    [router],
  );

  const reloadDevicesOnly = useCallback(
    async (expectedIdentity: string | null) => {
      devicesController.current?.abort();
      if (!expectedIdentity) return;
      const controller = new AbortController();
      devicesController.current = controller;
      setDevicesLoading(true);
      setDevicesError(null);
      try {
        const list = await listPushDevices({ signal: controller.signal });
        if (
          controller.signal.aborted ||
          devicesController.current !== controller ||
          identityRef.current !== expectedIdentity
        ) {
          return;
        }
        setDevices(list);
        setDevicesLoaded(true);
      } catch (err) {
        if (
          controller.signal.aborted ||
          devicesController.current !== controller ||
          identityRef.current !== expectedIdentity ||
          isRequestCancelled(err)
        ) {
          return;
        }
        setDevicesError(notificationApiMessage(err, devicesCopy.loadError));
      } finally {
        if (
          !controller.signal.aborted &&
          devicesController.current === controller
        ) {
          setDevicesLoading(false);
        }
      }
    },
    [],
  );

  const load = useCallback(
    async (expectedIdentity: string | null, opts?: { silent?: boolean }) => {
      loadController.current?.abort();
      if (!expectedIdentity) return;
      const controller = new AbortController();
      loadController.current = controller;
      if (!opts?.silent) {
        setPhase("loading");
      }
      setError(null);
      setDevicesLoading(true);
      setDevicesError(null);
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

        const reconciled = await reconcilePushLifecycle(
          { pushEnabled: next.pushEnabled, signal: controller.signal },
          { navigate: navigateToLogin },
        );
        if (
          controller.signal.aborted ||
          loadController.current !== controller ||
          identityRef.current !== expectedIdentity ||
          reconciled.transferredLogout
        ) {
          return;
        }
        setBrowserPush(readBrowserPushState());
        setConfigStatus(reconciled.configStatus);
        setPermissionMismatch(reconciled.permissionMismatch);
        setMismatchRevokedDevice(reconciled.revokedCurrentDeviceId !== null);
        if (reconciled.devicesLoaded) {
          setDevices(reconciled.devices);
          setDevicesLoaded(true);
        }
        if (reconciled.devicesError) {
          setDevicesError(
            notificationApiMessage(
              reconciled.devicesError,
              devicesCopy.loadError,
            ),
          );
        }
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
      } finally {
        if (!controller.signal.aborted && loadController.current === controller) {
          setDevicesLoading(false);
        }
      }
    },
    [navigateToLogin],
  );

  useEffect(() => {
    saveController.current?.abort();
    saveController.current = null;
    loadController.current?.abort();
    loadController.current = null;
    devicesController.current?.abort();
    devicesController.current = null;
    revokingRef.current.clear();

    if (!identity) {
      let active = true;
      void Promise.resolve().then(() => {
        if (!active) return;
        setPreferences(null);
        setPhase("idle");
        setError(null);
        setFeedback(null);
        setDevices([]);
        setDevicesLoaded(false);
        setDevicesLoading(false);
        setDevicesError(null);
        setPermissionMismatch(false);
        setMismatchRevokedDevice(false);
        setRevokingIds(new Set());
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
      setDevices([]);
      setDevicesLoaded(false);
      setDevicesError(null);
      setPermissionMismatch(false);
      setMismatchRevokedDevice(false);
      setRevokingIds(new Set());
      void load(currentIdentity);
    });

    const unsubscribe = subscribePreferenceSync((syncedIdentity, next) => {
      if (
        syncedIdentity === currentIdentity &&
        identityRef.current === currentIdentity
      ) {
        setPreferences(next);
        setPhase((prev) =>
          prev === "saving" || prev === "registering" || prev === "reconciling"
            ? prev
            : "ready",
        );
      }
    });

    const handleFocusOrVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      if (identityRef.current !== currentIdentity) return;
      if (togglingRef.current || saveController.current !== null) return;
      const now = Date.now();
      if (now - lastFocusReconcileAt.current < 1_500) return;
      lastFocusReconcileAt.current = now;
      void load(currentIdentity, { silent: true });
    };

    if (typeof window !== "undefined") {
      window.addEventListener("focus", handleFocusOrVisibility);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleFocusOrVisibility);
    }

    return () => {
      active = false;
      unsubscribe();
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", handleFocusOrVisibility);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener(
          "visibilitychange",
          handleFocusOrVisibility,
        );
      }
      loadController.current?.abort();
      saveController.current?.abort();
      devicesController.current?.abort();
    };
  }, [identity, load]);

  if (!identity) return null;

  const busy =
    phase === "loading" ||
    phase === "saving" ||
    phase === "registering" ||
    phase === "reconciling";

  async function handleToggle() {
    if (!identity || !preferences || busy || togglingRef.current) return;
    const activeIdentity = identity;
    const targetEnabled = !preferences.pushEnabled;
    togglingRef.current = true;
    loadController.current?.abort();
    loadController.current = null;

    setError(null);
    setFeedback(null);

    try {
      if (targetEnabled) {
        const capability = detectBrowserPushCapability();
        if (!capability.supported) {
          setBrowserPush("unsupported");
          setFeedback({ tone: "notice", message: copy.blockedUnsupported });
          return;
        }
        if (capability.permission === "denied") {
          setBrowserPush("denied");
          setFeedback({ tone: "notice", message: copy.blockedDenied });
          return;
        }
        if (capability.permission === "default") {
          const result = await requestBrowserNotificationPermission();
          if (identityRef.current !== activeIdentity) return;
          setBrowserPush(readBrowserPushState());
          if (result !== "granted") {
            setFeedback({
              tone: "notice",
              message:
                result === "denied"
                  ? copy.blockedDenied
                  : copy.permissionDismissed,
            });
            return;
          }
        } else {
          setBrowserPush("granted");
        }
      }

      saveController.current?.abort();
      const controller = new AbortController();
      saveController.current = controller;
      setPhase("saving");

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

        if (outcome.kind === "saved" || outcome.kind === "reconciled-applied") {
          const updatedPrefs = outcome.preferences;
          setPreferences(updatedPrefs);
          publishPreferenceSync(activeIdentity, updatedPrefs);

          if (updatedPrefs.pushEnabled) {
            setPermissionMismatch(false);
            setMismatchRevokedDevice(false);
            const currentConfig = getPushConfig();
            setConfigStatus(currentConfig.status);

            if (currentConfig.status === "configured") {
              setPhase("registering");
              const regOutcome = await registerCurrentBrowserPushDevice(
                { signal: controller.signal },
                { navigate: navigateToLogin },
              );
              if (
                controller.signal.aborted ||
                saveController.current !== controller ||
                identityRef.current !== activeIdentity ||
                regOutcome.status === "transferred-logout"
              ) {
                return;
              }
              setPhase("ready");
              await reloadDevicesOnly(activeIdentity);
              if (
                controller.signal.aborted ||
                identityRef.current !== activeIdentity
              ) {
                return;
              }
              if (regOutcome.status === "registered") {
                setFeedback({
                  tone: "success",
                  message:
                    outcome.kind === "reconciled-applied"
                      ? copy.reconciledApplied
                      : copy.savedOnWithDevice,
                });
              } else {
                setFeedback({
                  tone: "notice",
                  message: copy.savedOnDeviceFailed,
                });
              }
              return;
            }

            setPhase("ready");
            await reloadDevicesOnly(activeIdentity);
            if (
              controller.signal.aborted ||
              identityRef.current !== activeIdentity
            ) {
              return;
            }
            setFeedback({
              tone: "success",
              message:
                outcome.kind === "reconciled-applied"
                  ? copy.reconciledApplied
                  : currentConfig.status === "disabled-by-kill-switch"
                    ? copy.savedOnKillSwitch
                    : copy.savedOnLocalFallback,
            });
            return;
          }

          // Turned OFF: revoke current device (if any) + wipe local push state.
          setPermissionMismatch(false);
          setMismatchRevokedDevice(false);
          try {
            await cleanupCurrentDeviceAfterDisable(
              devicesLoaded ? devices : null,
              { signal: controller.signal },
            );
          } catch (cleanupErr) {
            if (isRequestCancelled(cleanupErr)) return;
          }
          if (
            controller.signal.aborted ||
            saveController.current !== controller ||
            identityRef.current !== activeIdentity
          ) {
            return;
          }
          setPhase("ready");
          await reloadDevicesOnly(activeIdentity);
          if (
            controller.signal.aborted ||
            identityRef.current !== activeIdentity
          ) {
            return;
          }
          setFeedback({
            tone: "success",
            message:
              outcome.kind === "reconciled-applied"
                ? copy.reconciledApplied
                : copy.savedOff,
          });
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
    } finally {
      togglingRef.current = false;
    }
  }

  async function handleRevokeDevice(device: PushDevice) {
    if (!identity || revokingRef.current.has(device.id)) return;
    const activeIdentity = identity;
    revokingRef.current.add(device.id);
    setRevokingIds(new Set(revokingRef.current));
    setDevicesError(null);
    setFeedback(null);
    try {
      await revokeUserPushDevice(device);
      if (identityRef.current !== activeIdentity) return;
      setDevices((prev) => prev.filter((item) => item.id !== device.id));
      setFeedback({ tone: "success", message: devicesCopy.revokedSuccess });
      await reloadDevicesOnly(activeIdentity);
    } catch (err) {
      if (identityRef.current !== activeIdentity || isRequestCancelled(err)) {
        return;
      }
      if (err instanceof ApiError && err.status === 404) {
        setDevices((prev) => prev.filter((item) => item.id !== device.id));
        setFeedback({ tone: "notice", message: devicesCopy.alreadyRevoked });
        await reloadDevicesOnly(activeIdentity);
        return;
      }
      setDevicesError(notificationApiMessage(err, devicesCopy.revokeError));
    } finally {
      revokingRef.current.delete(device.id);
      if (identityRef.current === activeIdentity) {
        setRevokingIds(new Set(revokingRef.current));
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

      {(phase === "saving" ||
        phase === "registering" ||
        phase === "reconciling") && (
        <p role="status" className={styles.statusText}>
          {phase === "reconciling"
            ? copy.reconciling
            : phase === "registering"
              ? copy.registering
              : copy.saving}
        </p>
      )}

      {feedback && (
        <div
          role="status"
          className={
            feedback.tone === "success" ? styles.successBox : styles.noticeBox
          }
          data-testid="push-preference-feedback"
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

      {preferences?.pushEnabled && permissionMismatch && (
        <div
          className={styles.warningBox}
          role="alert"
          data-testid="push-permission-mismatch"
        >
          <AlertCircle size={18} aria-hidden="true" />
          <div className={styles.noticeContent}>
            <strong>{copy.permissionMismatchTitle}</strong>
            <p>
              {mismatchRevokedDevice
                ? copy.permissionMismatchRevoked
                : copy.permissionMismatchBody}
            </p>
          </div>
        </div>
      )}

      {configStatus === "unconfigured" && (
        <div
          className={styles.noticeBox}
          role="note"
          data-testid="push-client-unconfigured-fallback"
        >
          <Info size={18} aria-hidden="true" />
          <div className={styles.noticeContent}>
            <strong>{copy.clientUnconfiguredTitle}</strong>
            <p>{copy.clientUnconfiguredBody}</p>
          </div>
        </div>
      )}

      {configStatus === "disabled-by-kill-switch" && (
        <div
          className={styles.noticeBox}
          role="note"
          data-testid="push-client-unconfigured-fallback"
        >
          <Info size={18} aria-hidden="true" />
          <div className={styles.noticeContent}>
            <strong>{copy.clientKillSwitchTitle}</strong>
            <p>{copy.clientKillSwitchBody}</p>
          </div>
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

      <div
        className={styles.devicesSection}
        aria-labelledby={devicesHeadingId}
        data-testid="push-devices-section"
      >
        <div className={styles.devicesHeader}>
          <div className={styles.devicesHeadingGroup}>
            <h3 id={devicesHeadingId} className={styles.devicesTitle}>
              {devicesCopy.title}
            </h3>
            <p className={styles.description}>{devicesCopy.description}</p>
          </div>
          <button
            type="button"
            className={styles.retryButton}
            disabled={busy || devicesLoading}
            onClick={() => void load(identity)}
            data-testid="push-devices-reload-button"
          >
            {devicesCopy.reload}
          </button>
        </div>

        {devicesLoading && !devicesLoaded && (
          <p role="status" className={styles.statusText}>
            {devicesCopy.loading}
          </p>
        )}

        {devicesError && (
          <div role="alert" className={styles.errorBox}>
            <div className={styles.titleRow}>
              <AlertCircle size={18} aria-hidden="true" />
              <span>{devicesError}</span>
            </div>
            <button
              type="button"
              className={styles.retryButton}
              disabled={devicesLoading}
              onClick={() => void reloadDevicesOnly(identity)}
            >
              {devicesCopy.reload}
            </button>
          </div>
        )}

        {devicesLoaded && devices.length === 0 && !devicesError && (
          <p className={styles.emptyDevices} data-testid="push-devices-empty">
            {devicesCopy.empty}
          </p>
        )}

        {devices.length > 0 && (
          <ul className={styles.devicesList} data-testid="push-devices-list">
            {devices.map((device) => {
              const isRevoking = revokingIds.has(device.id);
              const isMobile =
                device.platform === "ANDROID" || device.platform === "IOS";
              return (
                <li
                  key={device.id}
                  className={styles.deviceItem}
                  data-testid="push-device-item"
                  data-device-id={device.id}
                  data-current={String(device.current)}
                >
                  <div className={styles.deviceInfo}>
                    <div className={styles.deviceTopRow}>
                      {isMobile ? (
                        <Smartphone size={16} aria-hidden="true" />
                      ) : (
                        <Laptop size={16} aria-hidden="true" />
                      )}
                      <span className={styles.devicePlatform}>
                        {platformLabel(device.platform)}
                      </span>
                      <span className={styles.kindBadge}>
                        {formatMessage(devicesCopy.kindLabel, {
                          kind: kindLabel(device.registrationKind),
                        })}
                      </span>
                      {device.current && (
                        <span
                          className={styles.currentBadge}
                          data-testid="push-device-current-badge"
                        >
                          {devicesCopy.currentBadge}
                        </span>
                      )}
                      {device.stale && (
                        <span
                          className={styles.staleBadge}
                          data-testid="push-device-stale-badge"
                        >
                          {devicesCopy.staleBadge}
                        </span>
                      )}
                    </div>
                    <div className={styles.timestamps}>
                      <span>
                        {formatMessage(devicesCopy.registeredAt, {
                          dateTime: formatPreferenceTime(device.registeredAt),
                        })}
                      </span>
                      <span>
                        {formatMessage(devicesCopy.lastSeenAt, {
                          dateTime: formatPreferenceTime(device.lastSeenAt),
                        })}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className={styles.revokeButton}
                    disabled={isRevoking}
                    onClick={() => void handleRevokeDevice(device)}
                    data-testid="push-device-revoke-button"
                  >
                    <Trash2 size={15} aria-hidden="true" />
                    <span>
                      {isRevoking
                        ? devicesCopy.revokingButton
                        : devicesCopy.revokeButton}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
