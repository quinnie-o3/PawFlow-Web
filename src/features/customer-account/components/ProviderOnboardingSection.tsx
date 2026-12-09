"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, Building2, RefreshCw } from "lucide-react";
import { isRequestCancelled } from "@/lib/api/errors";
import { vi } from "@/lib/locale";
import CustomerDialog from "@/features/customer-shell/components/CustomerDialog";
import { createProviderProfile } from "@/features/provider-workspace/liveApi";
import { bootstrap, notifySessionChange } from "@/features/session/client";
import { useSession } from "@/features/session/SessionProvider";
import {
  buildCreateProviderPayload,
  EMPTY_PROVIDER_ONBOARDING_DRAFT,
  mapProviderOnboardingError,
  reconcileProviderOnboardingSession,
  validateProviderOnboardingDraft,
  type ProviderOnboardingDraft,
  type ProviderOnboardingErrors,
} from "../providerOnboarding";
import styles from "../account.module.css";
import ui from "@/features/customer-shell/customerShell.module.css";

export default function ProviderOnboardingSection() {
  const router = useRouter();
  const { status, session } = useSession();
  const idPrefix = useId();
  const submittingRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ProviderOnboardingDraft>(
    EMPTY_PROVIDER_ONBOARDING_DRAFT,
  );
  const [errors, setErrors] = useState<ProviderOnboardingErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [reconcileNote, setReconcileNote] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, []);

  if (status !== "authenticated" || session?.user?.role !== "CUSTOMER") {
    return null;
  }

  const t = vi.customer.account.providerOnboarding;
  const busy = submitting || reconciling;

  function openDialog() {
    if (submittingRef.current) return;
    setSubmitError(null);
    setReconcileNote(null);
    setOpen(true);
  }

  function closeDialog() {
    if (submittingRef.current) return;
    setOpen(false);
  }

  function updateField(field: keyof ProviderOnboardingDraft, value: string) {
    if (busy) return;
    setDraft((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: undefined }));
    }
    setSubmitError(null);
    setReconcileNote(null);
  }

  async function handleReconcileWithServer() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setReconciling(true);
    setSubmitError(null);
    setReconcileNote(null);
    try {
      const nextView = await bootstrap();
      notifySessionChange();
      const outcome = reconcileProviderOnboardingSession(nextView);
      if (outcome === "upgraded-owner") {
        setUncertain(false);
        setOpen(false);
        router.replace("/dashboard");
        return;
      }
      if (outcome === "still-customer") {
        setUncertain(false);
        setReconcileNote(t.reconcileStillCustomer);
        return;
      }
      if (outcome === "no-session") {
        setOpen(false);
        router.replace("/login");
      }
    } catch {
      setSubmitError(t.unknownDescription);
    } finally {
      submittingRef.current = false;
      setReconciling(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || uncertain) return;

    const validation = validateProviderOnboardingDraft(draft);
    const firstError = (["businessName", "address", "phone"] as const).find(
      (key) => Boolean(validation[key]),
    );
    if (firstError) {
      setErrors(validation);
      window.requestAnimationFrame(() => {
        document.getElementById(`${idPrefix}-${firstError}`)?.focus();
      });
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setErrors({});
    setSubmitError(null);
    setReconcileNote(null);

    const controller = new AbortController();
    controllerRef.current?.abort();
    controllerRef.current = controller;

    try {
      await createProviderProfile(buildCreateProviderPayload(draft), {
        signal: controller.signal,
      });
      const nextView = await bootstrap();
      notifySessionChange();
      setOpen(false);
      if (reconcileProviderOnboardingSession(nextView) === "upgraded-owner") {
        router.replace("/dashboard");
      } else {
        router.replace("/dashboard");
      }
    } catch (err) {
      if (isRequestCancelled(err) || controller.signal.aborted) {
        setUncertain(true);
        return;
      }
      const mapped = mapProviderOnboardingError(err);
      if (mapped.info.outcome === "session-ended") {
        setOpen(false);
        router.replace("/login");
        return;
      }
      if (mapped.info.code === "PROVIDER_ALREADY_EXISTS") {
        const nextView = await bootstrap();
        notifySessionChange();
        if (reconcileProviderOnboardingSession(nextView) === "upgraded-owner") {
          setOpen(false);
          router.replace("/dashboard");
          return;
        }
        setSubmitError(mapped.message);
        return;
      }
      if (mapped.info.outcome === "unknown") {
        setUncertain(true);
        return;
      }
      setSubmitError(mapped.message);
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  const businessNameId = `${idPrefix}-businessName`;
  const addressId = `${idPrefix}-address`;
  const phoneId = `${idPrefix}-phone`;
  const descriptionId = `${idPrefix}-description`;

  return (
    <>
      <section
        className={styles.onboardingCard}
        aria-labelledby="provider-onboarding-title"
      >
        <div className={styles.onboardingHeader}>
          <div>
            <span className={styles.onboardingBadge}>{t.badge}</span>
            <h2 id="provider-onboarding-title">{t.title}</h2>
            <p className={styles.onboardingDescription}>{t.description}</p>
          </div>
          <button
            type="button"
            className={ui.primaryButton}
            onClick={openDialog}
          >
            <Building2 size={18} aria-hidden="true" />
            <span>{t.openButton}</span>
          </button>
        </div>

        <ol className={styles.onboardingSteps}>
          {t.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </section>

      {open && (
        <CustomerDialog
          title={t.dialogTitle}
          description={t.dialogDescription}
          busy={busy}
          onClose={closeDialog}
        >
          <form onSubmit={handleSubmit} noValidate className={styles.form}>
            <fieldset disabled={busy || uncertain} className={styles.fields}>
              <div className={styles.field}>
                <label htmlFor={businessNameId}>{t.businessNameLabel}</label>
                <input
                  id={businessNameId}
                  name="businessName"
                  type="text"
                  required
                  maxLength={200}
                  placeholder={t.businessNamePlaceholder}
                  value={draft.businessName}
                  aria-invalid={Boolean(errors.businessName)}
                  aria-describedby={
                    errors.businessName
                      ? `${businessNameId}-error`
                      : `${businessNameId}-hint`
                  }
                  onChange={(event) =>
                    updateField("businessName", event.target.value)
                  }
                />
                <p id={`${businessNameId}-hint`} className={styles.fieldHint}>
                  {t.businessNameHint}
                </p>
                {errors.businessName && (
                  <p
                    id={`${businessNameId}-error`}
                    role="alert"
                    className={styles.fieldError}
                  >
                    {errors.businessName}
                  </p>
                )}
              </div>

              <div className={styles.field}>
                <label htmlFor={addressId}>{t.addressLabel}</label>
                <input
                  id={addressId}
                  name="address"
                  type="text"
                  required
                  placeholder={t.addressPlaceholder}
                  value={draft.address}
                  aria-invalid={Boolean(errors.address)}
                  aria-describedby={
                    errors.address
                      ? `${addressId}-error`
                      : `${addressId}-hint`
                  }
                  onChange={(event) =>
                    updateField("address", event.target.value)
                  }
                />
                <p id={`${addressId}-hint`} className={styles.fieldHint}>
                  {t.addressHint}
                </p>
                {errors.address && (
                  <p
                    id={`${addressId}-error`}
                    role="alert"
                    className={styles.fieldError}
                  >
                    {errors.address}
                  </p>
                )}
              </div>

              <div className={styles.field}>
                <label htmlFor={phoneId}>{t.phoneLabel}</label>
                <input
                  id={phoneId}
                  name="phone"
                  type="tel"
                  maxLength={20}
                  placeholder={t.phonePlaceholder}
                  value={draft.phone}
                  aria-invalid={Boolean(errors.phone)}
                  aria-describedby={
                    errors.phone ? `${phoneId}-error` : `${phoneId}-hint`
                  }
                  onChange={(event) => updateField("phone", event.target.value)}
                />
                <p id={`${phoneId}-hint`} className={styles.fieldHint}>
                  {t.phoneHint}
                </p>
                {errors.phone && (
                  <p
                    id={`${phoneId}-error`}
                    role="alert"
                    className={styles.fieldError}
                  >
                    {errors.phone}
                  </p>
                )}
              </div>

              <div className={styles.field}>
                <label htmlFor={descriptionId}>{t.descriptionLabel}</label>
                <textarea
                  id={descriptionId}
                  name="description"
                  rows={3}
                  placeholder={t.descriptionPlaceholder}
                  value={draft.description}
                  className={styles.textarea}
                  onChange={(event) =>
                    updateField("description", event.target.value)
                  }
                />
              </div>
            </fieldset>

            {reconcileNote && (
              <p role="status" className={styles.reconcileNote}>
                {reconcileNote}
              </p>
            )}

            {uncertain ? (
              <div className={styles.uncertainBox} role="alert">
                <div className={styles.uncertainHeader}>
                  <AlertTriangle size={18} aria-hidden="true" />
                  <strong>{t.unknownTitle}</strong>
                </div>
                <p>{t.unknownDescription}</p>
                {submitError && (
                  <p className={styles.fieldError}>{submitError}</p>
                )}
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={ui.secondaryButton}
                    disabled={busy}
                    onClick={closeDialog}
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="button"
                    className={ui.primaryButton}
                    disabled={busy}
                    onClick={() => void handleReconcileWithServer()}
                  >
                    <RefreshCw size={15} aria-hidden="true" />
                    <span>{reconciling ? t.reconciling : t.reconcileButton}</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {submitError && (
                  <p role="alert" className={styles.saveError}>
                    {submitError}
                  </p>
                )}
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={ui.secondaryButton}
                    disabled={busy}
                    onClick={closeDialog}
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="submit"
                    className={ui.primaryButton}
                    disabled={busy}
                  >
                    {submitting ? t.submitting : t.submit}
                  </button>
                </div>
              </>
            )}
          </form>
        </CustomerDialog>
      )}
    </>
  );
}
