"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, LoaderCircle, RefreshCw } from "lucide-react";
import { isRequestCancelled } from "@/lib/api/errors";
import { evaluateRoleSessionBoundary } from "@/lib/auth/roleBoundary";
import { vi } from "@/lib/locale";
import AccountSecurity from "@/features/session/AccountSecurity";
import {
  apiMessage,
  bffRequest,
  bootstrap,
  notifySessionChange,
  retrySession,
} from "@/features/session/client";
import { roleHome } from "@/features/session/model";
import { useSession } from "@/features/session/SessionProvider";
import {
  decodeStaffUserProfile,
  hasStaffProfileChanges,
  isUncertainProfileError,
  prepareStaffProfileUpdate,
  reconcileStaffProfileUpdate,
  staffProfileToDraft,
  validateStaffProfileDraft,
  type StaffProfileDraft,
  type StaffProfileUpdatePayload,
  type StaffProfileValidationErrors,
  type StaffUserProfile,
} from "../staffProfileLogic";
import styles from "../staffProfile.module.css";

type LoadState =
  | { status: "idle" | "loading"; profile: StaffUserProfile | null; error: null }
  | { status: "ready"; profile: StaffUserProfile; error: null }
  | { status: "error"; profile: StaffUserProfile | null; error: string };

export default function StaffProfilePage() {
  const sessionState = useSession();
  const fieldPrefix = useId();
  const prevIdentityRef = useRef<string | null>(null);

  const boundary = evaluateRoleSessionBoundary(
    "PROVIDER_STAFF",
    prevIdentityRef.current,
    { status: sessionState.status, session: sessionState.session },
  );

  useEffect(() => {
    prevIdentityRef.current = boundary.identity;
  }, [boundary.identity]);

  const wrongRoleHomeHref = sessionState.session?.user
    ? roleHome(sessionState.session.user.role)
    : "/discover";

  const [loadState, setLoadState] = useState<LoadState>({
    status: "idle",
    profile: null,
    error: null,
  });
  const [draft, setDraft] = useState<StaffProfileDraft>({
    fullName: "",
    phone: "",
  });
  const [errors, setErrors] = useState<StaffProfileValidationErrors>({});
  const [saving, setSaving] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [uncertainPayload, setUncertainPayload] =
    useState<StaffProfileUpdatePayload | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "success" | "warning" | "error";
    message: string;
  } | null>(null);
  const [retryingSession, setRetryingSession] = useState(false);

  const loadControllerRef = useRef<AbortController | null>(null);
  const saveControllerRef = useRef<AbortController | null>(null);
  const submittingRef = useRef(false);

  const loadProfile = useCallback(async () => {
    if (!boundary.canFetch) return;
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    setLoadState((prev) => ({
      status: "loading",
      profile: prev.profile,
      error: null,
    }));
    try {
      const res = await bffRequest(
        "/users/me",
        { method: "GET", signal: controller.signal },
        decodeStaffUserProfile,
      );
      if (controller.signal.aborted) return;
      const profile = res.body as StaffUserProfile;
      setLoadState({ status: "ready", profile, error: null });
      setDraft(staffProfileToDraft(profile));
    } catch (err) {
      if (isRequestCancelled(err) || controller.signal.aborted) return;
      setLoadState((prev) => ({
        status: "error",
        profile: prev.profile,
        error: apiMessage(err),
      }));
    } finally {
      if (loadControllerRef.current === controller) {
        loadControllerRef.current = null;
      }
    }
  }, [boundary.canFetch]);

  useEffect(() => {
    if (boundary.resetPrivateState) {
      loadControllerRef.current?.abort();
      saveControllerRef.current?.abort();
      submittingRef.current = false;
      setLoadState({ status: "idle", profile: null, error: null });
      setDraft({ fullName: "", phone: "" });
      setErrors({});
      setUncertainPayload(null);
      setFeedback(null);
      return;
    }
    if (boundary.canFetch) {
      void loadProfile();
    }
    return () => {
      loadControllerRef.current?.abort();
      saveControllerRef.current?.abort();
    };
  }, [boundary.canFetch, boundary.identity, boundary.resetPrivateState, loadProfile]);

  async function handleRetrySession() {
    if (retryingSession) return;
    setRetryingSession(true);
    try {
      await retrySession();
    } finally {
      setRetryingSession(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      submittingRef.current ||
      boundary.lockActions ||
      !loadState.profile ||
      uncertainPayload !== null
    ) {
      return;
    }
    const validation = validateStaffProfileDraft(draft);
    if (validation.fullName || validation.phone) {
      setErrors(validation);
      return;
    }
    if (!hasStaffProfileChanges(loadState.profile, draft)) {
      setFeedback({
        tone: "warning",
        message: vi.staff.profile.form.noChanges,
      });
      return;
    }

    const payload = prepareStaffProfileUpdate(draft);
    submittingRef.current = true;
    setSaving(true);
    setErrors({});
    setFeedback(null);

    const controller = new AbortController();
    saveControllerRef.current?.abort();
    saveControllerRef.current = controller;

    try {
      const res = await bffRequest(
        "/users/me",
        { method: "PATCH", body: payload, signal: controller.signal },
        decodeStaffUserProfile,
      );
      if (controller.signal.aborted) {
        setUncertainPayload(payload);
        return;
      }
      const updated = res.body as StaffUserProfile;
      setLoadState({ status: "ready", profile: updated, error: null });
      setDraft(staffProfileToDraft(updated));
      setUncertainPayload(null);
      await bootstrap();
      notifySessionChange();
      setFeedback({
        tone: "success",
        message: vi.staff.profile.form.saved,
      });
    } catch (err) {
      if (isRequestCancelled(err) || controller.signal.aborted) {
        setUncertainPayload(payload);
        return;
      }
      if (isUncertainProfileError(err)) {
        setUncertainPayload(payload);
        return;
      }
      setFeedback({
        tone: "error",
        message: apiMessage(err),
      });
    } finally {
      if (saveControllerRef.current === controller) {
        saveControllerRef.current = null;
      }
      submittingRef.current = false;
      setSaving(false);
    }
  }

  async function handleReconcile() {
    if (!uncertainPayload || submittingRef.current || boundary.lockActions) {
      return;
    }
    submittingRef.current = true;
    setReconciling(true);
    setFeedback(null);
    try {
      const res = await bffRequest(
        "/users/me",
        { method: "GET" },
        decodeStaffUserProfile,
      );
      const observed = res.body as StaffUserProfile;
      setLoadState({ status: "ready", profile: observed, error: null });
      const outcome = reconcileStaffProfileUpdate(uncertainPayload, observed);
      if (outcome === "saved") {
        setDraft(staffProfileToDraft(observed));
        setUncertainPayload(null);
        await bootstrap();
        notifySessionChange();
        setFeedback({
          tone: "success",
          message: vi.staff.profile.form.reconcileSaved,
        });
      } else {
        setFeedback({
          tone: "warning",
          message: vi.staff.profile.form.reconcileSourceObserved,
        });
      }
    } catch (err) {
      setFeedback({
        tone: "error",
        message: apiMessage(err),
      });
    } finally {
      submittingRef.current = false;
      setReconciling(false);
    }
  }

  const t = vi.staff.profile;

  if (boundary.mode === "session-pending") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{t.page.roleTab}</div>
        <section className={styles.statusCard} role="status" aria-busy="true">
          <p className={styles.feedback}>
            <LoaderCircle size={20} aria-hidden="true" />
            {vi.staff.workspace.session.pending}
          </p>
        </section>
      </div>
    );
  }

  if (boundary.mode === "session-error") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{t.page.roleTab}</div>
        <section className={styles.statusCard} role="alert">
          <h2>{vi.staff.workspace.session.errorTitle}</h2>
          <p>{vi.staff.workspace.session.errorDescription}</p>
          <div className={styles.inlineActions}>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={retryingSession}
              onClick={() => void handleRetrySession()}
            >
              <RefreshCw size={16} aria-hidden="true" />
              {retryingSession
                ? vi.staff.workspace.session.retryingSession
                : vi.staff.workspace.session.retrySession}
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (boundary.mode === "unauthenticated") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{t.page.roleTab}</div>
        <section className={styles.statusCard} role="alert">
          <h2>{vi.staff.workspace.session.unauthenticated}</h2>
          <div className={styles.inlineActions}>
            <Link href="/login" prefetch={false} className={styles.primaryLink}>
              {vi.staff.workspace.session.goToLogin}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  if (boundary.mode === "wrong-role") {
    return (
      <div className={styles.page}>
        <div className={styles.staffTab}>{t.page.roleTab}</div>
        <section className={styles.statusCard} role="alert">
          <h2>{vi.staff.workspace.session.wrongRole}</h2>
          <div className={styles.inlineActions}>
            <Link
              href={wrongRoleHomeHref}
              prefetch={false}
              className={styles.primaryLink}
            >
              {vi.staff.workspace.session.goToHome}
            </Link>
            <Link
              href="/security"
              prefetch={false}
              className={styles.linkButton}
            >
              {vi.staff.workspace.session.goToSecurity}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  const profile = loadState.profile;
  const formLocked =
    saving || reconciling || boundary.lockActions || uncertainPayload !== null;

  return (
    <div className={styles.page} lang="vi">
      <div className={styles.staffTab}>{t.page.roleTab}</div>

      <header className={styles.intro}>
        <div>
          <h1>{t.page.title}</h1>
          <p>{t.page.description}</p>
        </div>
        <button
          type="button"
          className={styles.secondaryButton}
          disabled={loadState.status === "loading" || formLocked}
          onClick={() => void loadProfile()}
        >
          <RefreshCw size={15} aria-hidden="true" />
          {loadState.status === "loading" ? t.page.refreshing : t.page.refresh}
        </button>
      </header>

      <section
        className={styles.card}
        aria-labelledby="staff-profile-form-title"
      >
        <div>
          <h2 id="staff-profile-form-title">{t.form.sectionTitle}</h2>
          <p className={styles.cardDescription}>{t.form.sectionDescription}</p>
        </div>

        {loadState.status === "loading" && !profile ? (
          <p className={styles.feedback} role="status" aria-busy="true">
            <LoaderCircle size={18} aria-hidden="true" />
            {t.form.loading}
          </p>
        ) : loadState.status === "error" && !profile ? (
          <div className={styles.errorBox} role="alert">
            <h3>{t.form.loadErrorTitle}</h3>
            <p>{loadState.error}</p>
            <div className={styles.inlineActions}>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => void loadProfile()}
              >
                {t.form.retryLoad}
              </button>
            </div>
          </div>
        ) : (
          profile && (
            <form onSubmit={handleSubmit} noValidate className={styles.form}>
              {feedback && (
                <p
                  role={feedback.tone === "error" ? "alert" : "status"}
                  className={
                    feedback.tone === "error"
                      ? styles.errorBox
                      : feedback.tone === "warning"
                        ? styles.warningBox
                        : styles.successBox
                  }
                >
                  {feedback.message}
                </p>
              )}

              <div className={styles.fieldGrid}>
                <div className={styles.field}>
                  <label htmlFor={`${fieldPrefix}-fullName`}>
                    {t.form.fullNameLabel}
                  </label>
                  <input
                    id={`${fieldPrefix}-fullName`}
                    name="fullName"
                    type="text"
                    required
                    minLength={2}
                    maxLength={150}
                    value={draft.fullName}
                    disabled={formLocked}
                    aria-invalid={Boolean(errors.fullName)}
                    aria-describedby={
                      errors.fullName
                        ? `${fieldPrefix}-fullName-error`
                        : `${fieldPrefix}-fullName-hint`
                    }
                    onChange={(event) => {
                      setDraft((prev) => ({
                        ...prev,
                        fullName: event.target.value,
                      }));
                      if (errors.fullName) {
                        setErrors((prev) => ({ ...prev, fullName: undefined }));
                      }
                    }}
                  />
                  <p
                    id={`${fieldPrefix}-fullName-hint`}
                    className={styles.fieldHint}
                  >
                    {t.form.fullNameHint}
                  </p>
                  {errors.fullName && (
                    <p
                      id={`${fieldPrefix}-fullName-error`}
                      role="alert"
                      className={styles.fieldError}
                    >
                      {errors.fullName}
                    </p>
                  )}
                </div>

                <div className={styles.field}>
                  <label htmlFor={`${fieldPrefix}-phone`}>
                    {t.form.phoneLabel}
                  </label>
                  <input
                    id={`${fieldPrefix}-phone`}
                    name="phone"
                    type="tel"
                    maxLength={20}
                    value={draft.phone}
                    disabled={formLocked}
                    aria-invalid={Boolean(errors.phone)}
                    aria-describedby={
                      errors.phone
                        ? `${fieldPrefix}-phone-error`
                        : `${fieldPrefix}-phone-hint`
                    }
                    onChange={(event) => {
                      setDraft((prev) => ({
                        ...prev,
                        phone: event.target.value,
                      }));
                      if (errors.phone) {
                        setErrors((prev) => ({ ...prev, phone: undefined }));
                      }
                    }}
                  />
                  <p
                    id={`${fieldPrefix}-phone-hint`}
                    className={styles.fieldHint}
                  >
                    {t.form.phoneHint}
                  </p>
                  {errors.phone && (
                    <p
                      id={`${fieldPrefix}-phone-error`}
                      role="alert"
                      className={styles.fieldError}
                    >
                      {errors.phone}
                    </p>
                  )}
                </div>

                <div className={styles.field}>
                  <label htmlFor={`${fieldPrefix}-email`}>
                    {t.form.emailLabel}
                  </label>
                  <input
                    id={`${fieldPrefix}-email`}
                    type="email"
                    value={profile.email}
                    readOnly
                  />
                  <p className={styles.fieldHint}>{t.form.emailHint}</p>
                </div>

                <div className={styles.field}>
                  <label htmlFor={`${fieldPrefix}-role`}>
                    {t.form.roleLabel}
                  </label>
                  <input
                    id={`${fieldPrefix}-role`}
                    type="text"
                    value={t.form.roleValue}
                    readOnly
                  />
                </div>
              </div>

              {uncertainPayload ? (
                <div className={styles.warningBox} role="alert">
                  <AlertTriangle size={18} aria-hidden="true" />
                  <div className={styles.warningBody}>
                    <strong>{t.form.unknownTitle}</strong>
                    <p>{t.form.unknownDescription}</p>
                    <div className={styles.inlineActions}>
                      <button
                        type="button"
                        className={styles.primaryButton}
                        disabled={reconciling || boundary.lockActions}
                        onClick={() => void handleReconcile()}
                      >
                        <RefreshCw size={15} aria-hidden="true" />
                        {reconciling ? t.form.reconciling : t.form.reconcileButton}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className={styles.actions}>
                  <button
                    type="submit"
                    className={styles.primaryButton}
                    disabled={formLocked}
                  >
                    {saving ? t.form.saving : t.form.save}
                  </button>
                </div>
              )}
            </form>
          )
        )}
      </section>

      <div className={styles.securityWrapper}>
        <AccountSecurity />
      </div>
    </div>
  );
}
