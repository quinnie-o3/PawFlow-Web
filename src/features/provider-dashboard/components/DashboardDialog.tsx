"use client";

import { vi } from "@/lib/locale";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import styles from "../dashboard.module.css";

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

export default function DashboardDialog({ title, subtitle, children, onClose }: {
  title: string;
  subtitle?: string | null;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const subtitleId = useId();
  const resolvedSubtitle =
    typeof subtitle === "string" && subtitle.trim().length > 0
      ? subtitle.trim()
      : null;

  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected && trigger !== document.body) trigger.focus();
    };
  }, []);

  return (
    <dialog ref={ref} aria-labelledby={titleId} aria-describedby={resolvedSubtitle ? subtitleId : undefined} onCancel={(event) => { event.preventDefault(); onClose(); }}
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
      className="fixed inset-0 m-auto max-h-[calc(100dvh-32px)] w-[calc(100%-32px)] max-w-[560px] overflow-y-auto rounded-[8px] border-0 bg-white p-6 text-[var(--text-primary)] shadow-xl backdrop:bg-black/40">
      <div className="flex items-start justify-between gap-4">
        <h2 id={titleId} className="text-[20px] font-bold leading-[26px]">{title}</h2>
        <button type="button" onClick={onClose} autoFocus aria-label={vi.common.actions.close} title={vi.common.actions.close} className={`${styles.dialogClose} flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[6px] bg-[var(--surface-primary)] text-[var(--accent-hover)]`}><X aria-hidden="true" focusable="false" size={20} strokeWidth={2} /></button>
      </div>
      {resolvedSubtitle && (
        <p id={subtitleId} className="mt-2 text-[12px] leading-4 text-[var(--text-muted)]">{resolvedSubtitle}</p>
      )}
      <div className="mt-5 text-[14px] leading-5">{children}</div>
    </dialog>
  );
}
