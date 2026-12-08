"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { vi } from "@/lib/locale";
import styles from "./ProviderWorkspace.module.css";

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

export default function ProviderWorkspaceDialog({
  title,
  subtitle,
  disableClose = false,
  restoreFocusFallbackId,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  disableClose?: boolean;
  restoreFocusFallbackId?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const subtitleId = useId();
  const hasSubtitle = Boolean(subtitle && subtitle.trim().length > 0);
  const fallbackIdRef = useRef(restoreFocusFallbackId);

  useEffect(() => {
    fallbackIdRef.current = restoreFocusFallbackId;
  }, [restoreFocusFallbackId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const trigger = document.activeElement;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    return () => {
      if (dialog?.open) {
        dialog.close();
      }
      if (
        trigger instanceof HTMLElement &&
        trigger.isConnected &&
        trigger !== document.body &&
        trigger.offsetParent !== null
      ) {
        trigger.focus();
      } else if (fallbackIdRef.current) {
        const fallback = document.getElementById(fallbackIdRef.current);
        if (fallback && fallback.offsetParent !== null) {
          fallback.focus();
        }
      }
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={hasSubtitle ? subtitleId : undefined}
      aria-busy={disableClose || undefined}
      onCancel={(event) => {
        event.preventDefault();
        if (!disableClose) onClose();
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
      className={styles.dialog}
    >
      <div className={styles.dialogHeader}>
        <div className={styles.dialogHeading}>
          <h2 id={titleId} className={styles.dialogTitle}>
            {title}
          </h2>
          {hasSubtitle && (
            <p id={subtitleId} className={styles.dialogSubtitle}>
              {subtitle}
            </p>
          )}
        </div>
        <button
          type="button"
          autoFocus
          disabled={disableClose}
          onClick={() => {
            if (!disableClose) onClose();
          }}
          aria-label={vi.common.actions.close}
          title={vi.common.actions.close}
          className={styles.dialogClose}
        >
          <X aria-hidden="true" focusable="false" size={20} strokeWidth={2} />
        </button>
      </div>
      <div className={styles.dialogBody}>{children}</div>
    </dialog>
  );
}
