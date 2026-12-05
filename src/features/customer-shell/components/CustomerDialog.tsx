import { vi } from "@/lib/locale";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import styles from "../customerShell.module.css";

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

export default function CustomerDialog({ title, description, busy, onClose, children, closeLabel = vi.customer.shell.dialog.close, returnFocusId }: {
  title: string; description: string; busy: boolean; onClose: () => void; children: ReactNode; closeLabel?: string; returnFocusId?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    const overflow = document.body.style.overflow;
    dialog?.showModal();
    document.body.style.overflow = "hidden";
    dialog?.querySelector<HTMLInputElement>("input:not([readonly]):not(:disabled)")?.focus();
    return () => {
      dialog?.close();
      document.body.style.overflow = overflow;
      const target = trigger instanceof HTMLElement && trigger.isConnected &&
        trigger !== document.body && !trigger.matches(":disabled") ? trigger :
        returnFocusId ? document.getElementById(returnFocusId) : null;
      target?.focus({ preventScroll: true });
    };
  }, [returnFocusId]);

  useEffect(() => {
    // Disabling the focused submit button can send focus to body in Chromium.
    if (busy) ref.current?.focus({ preventScroll: true });
  }, [busy]);

  return <dialog ref={ref} tabIndex={-1} className={styles.dialog} aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
    onClick={(event) => {
      if (busy || event.target !== event.currentTarget) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
    }}
    onKeyDown={(event) => {
      if (event.key !== "Tab") return;
      const controls = getFocusableControls(event.currentTarget);
      if (controls.length === 0) { event.preventDefault(); event.currentTarget.focus(); return; }
      event.preventDefault();
      const active = document.activeElement;
      const idx = active instanceof HTMLElement ? controls.indexOf(active) : -1;
      const next = idx === -1 ? (event.shiftKey ? controls.length - 1 : 0) : (idx + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
      controls[next]?.focus();
    }}>
    <div className={styles.dialogHeading}>
      <h2 id={titleId}>{title}</h2>
      <button type="button" aria-label={closeLabel} disabled={busy} onClick={onClose} className={styles.closeButton}><X aria-hidden="true" size={20} /></button>
    </div>
    <p id={descriptionId} className={styles.dialogDescription}>{description}</p>
    {children}
  </dialog>;
}
