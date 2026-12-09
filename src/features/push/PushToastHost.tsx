"use client";

import { useEffect, useRef } from "react";
import { BellRing, X } from "lucide-react";
import { vi } from "@/lib/locale";
import type { PushToastItem } from "./delivery";
import styles from "./pushToast.module.css";

const copy = vi.notifications.pushToast;
const AUTO_DISMISS_MS = 8_000;

function PushToastCard({
  toast,
  onDismiss,
  onOpen,
}: {
  toast: PushToastItem;
  onDismiss: (notificationId: string) => void;
  onOpen: (toast: PushToastItem) => void;
}) {
  const pausedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const schedule = () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        if (!pausedRef.current) {
          onDismiss(toast.notificationId);
        }
      }, AUTO_DISMISS_MS);
    };

    schedule();
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [toast.notificationId, onDismiss]);

  const pause = () => {
    pausedRef.current = true;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const resume = () => {
    pausedRef.current = false;
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (!pausedRef.current) {
        onDismiss(toast.notificationId);
      }
    }, AUTO_DISMISS_MS);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={styles.toast}
      data-testid="push-toast-item"
      data-notification-id={toast.notificationId}
      onMouseEnter={pause}
      onMouseLeave={resume}
      onFocus={pause}
      onBlur={resume}
    >
      <div className={styles.header}>
        <div className={styles.titleRow}>
          <BellRing size={17} className={styles.icon} aria-hidden="true" />
          <p className={styles.title}>{toast.title}</p>
        </div>
        <button
          type="button"
          className={styles.closeButton}
          aria-label={copy.dismissLabel}
          onClick={() => onDismiss(toast.notificationId)}
          data-testid="push-toast-dismiss"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      {toast.body && <p className={styles.body}>{toast.body}</p>}
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.actionButton}
          onClick={() => onOpen(toast)}
          data-testid="push-toast-open"
        >
          {copy.openAction}
        </button>
      </div>
    </div>
  );
}

export default function PushToastHost({
  toasts,
  onDismiss,
  onOpen,
}: {
  toasts: readonly PushToastItem[];
  onDismiss: (notificationId: string) => void;
  onOpen: (toast: PushToastItem) => void;
}) {
  if (toasts.length === 0) return null;

  return (
    <div
      role="region"
      aria-label={copy.regionLabel}
      className={styles.viewport}
      data-testid="push-toast-host"
    >
      {toasts.map((toast) => (
        <PushToastCard
          key={toast.notificationId}
          toast={toast}
          onDismiss={onDismiss}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}
