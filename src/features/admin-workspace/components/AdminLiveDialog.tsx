"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { vi } from "../../../lib/locale";
import styles from "../admin.module.css";

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]';

/**
 * Live Admin modal dialog with busy close-lock, Tab/Shift+Tab focus trap,
 * Esc-to-close with focus restoration, and immediate top-layer cleanup on
 * unmount (including when boundary.closeDialog turns true on 503 hidden Activity).
 */
export default function AdminLiveDialog({
  title,
  subtitle,
  children,
  disableClose = false,
  restoreFocusFallbackId,
  onClose,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  disableClose?: boolean;
  restoreFocusFallbackId?: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    if (dialog && !dialog.open && typeof dialog.showModal === "function") {
      dialog.showModal();
    }
    return () => {
      if (dialog?.open && typeof dialog.close === "function") {
        dialog.close();
      }
      if (trigger instanceof HTMLElement && trigger.isConnected) {
        trigger.focus();
      } else {
        const fallback =
          (restoreFocusFallbackId
            ? document.getElementById(restoreFocusFallbackId)
            : null) ??
          document.querySelector<HTMLInputElement>('input[type="search"]');
        fallback?.focus();
      }
    };
  }, [restoreFocusFallbackId]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-busy={disableClose}
      className={styles.dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!disableClose) onClose();
      }}
      onClick={(event) => {
        if (disableClose || event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < box.left ||
          event.clientX > box.right ||
          event.clientY < box.top ||
          event.clientY > box.bottom
        ) {
          onClose();
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (controls.length === 0) {
          event.preventDefault();
          return;
        }
        const first = controls[0];
        const last = controls[controls.length - 1];
        const active = document.activeElement;
        const inside =
          active instanceof HTMLElement && controls.includes(active);
        if (!inside) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
          return;
        }
        if (
          (event.shiftKey && active === first) ||
          (!event.shiftKey && active === last)
        ) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}
    >
      <div className={styles.dialogHeading}>
        <h2 id={titleId}>{title}</h2>
        <button
          type="button"
          autoFocus
          disabled={disableClose}
          aria-label={vi.admin.dialog.closeDetails}
          onClick={onClose}
        >
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      {subtitle && <p className={styles.muted}>{subtitle}</p>}
      {children}
      <button
        type="button"
        className={styles.secondaryButton}
        disabled={disableClose}
        onClick={onClose}
      >
        {vi.common.actions.close}
      </button>
    </dialog>
  );
}
