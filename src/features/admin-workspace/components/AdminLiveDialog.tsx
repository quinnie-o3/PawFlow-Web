"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { vi } from "../../../lib/locale";
import styles from "../admin.module.css";

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), a[href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';

function getFocusableControls(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (
      el.hasAttribute("disabled") ||
      el.getAttribute("aria-hidden") === "true" ||
      el.tabIndex < 0 ||
      el.closest("[hidden], [inert]")
    ) {
      return false;
    }
    const style = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
    return !style || (style.display !== "none" && style.visibility !== "hidden");
  });
}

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
  const subtitleId = useId();
  const hasSubtitle = Boolean(subtitle && subtitle.trim().length > 0);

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
      if (
        trigger instanceof HTMLElement &&
        trigger.isConnected &&
        trigger !== document.body
      ) {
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
      aria-describedby={hasSubtitle ? subtitleId : undefined}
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
        const controls = getFocusableControls(event.currentTarget);
        if (controls.length === 0) {
          event.preventDefault();
          return;
        }
        event.preventDefault();
        const active = document.activeElement;
        const idx = active instanceof HTMLElement ? controls.indexOf(active) : -1;
        const next =
          idx === -1
            ? event.shiftKey
              ? controls.length - 1
              : 0
            : (idx + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
        controls[next]?.focus();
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
      {hasSubtitle && (
        <p id={subtitleId} className={styles.muted}>
          {subtitle}
        </p>
      )}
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
