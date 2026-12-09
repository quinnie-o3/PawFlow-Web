"use client";

import { vi, formatMessage, formatMessageParts } from "@/lib/locale";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { useRegisterCustomer } from "@/features/auth/hooks/useRegisterCustomer";
import { useTurnstileProtectedSubmit } from "@/features/auth/hooks/useTurnstileProtectedSubmit";
import { describeSubmitBlock } from "@/features/auth/turnstile/protectedSubmit";
import { TURNSTILE_ACTIONS } from "@/features/auth/turnstile/turnstileConfig";
import { sanitizeNextPath } from "@/features/session/routeAccess";
import AuthSessionNotice from "@/features/session/AuthSessionNotice";
import { useSession } from "@/features/session/SessionProvider";
import AuthInput from "./AuthInput";
import TurnstileField from "./TurnstileField";

function subscribeLocationSearch(callback: () => void) {
  window.addEventListener("popstate", callback);
  return () => window.removeEventListener("popstate", callback);
}

function getClientLocationSearch() {
  return window.location.search;
}

function getServerLocationSearch() {
  return "";
}

export default function RegisterForm() {
  const router = useRouter();
  const locationSearch = useSyncExternalStore(
    subscribeLocationSearch,
    getClientLocationSearch,
    getServerLocationSearch,
  );
  const safeNext = sanitizeNextPath(
    new URLSearchParams(locationSearch).get("next"),
  );
  const loginHref = safeNext
    ? `/login?next=${encodeURIComponent(safeNext)}`
    : "/login";
  const sessionState = useSession();
  const activeSession = !!sessionState.session?.user || sessionState.status === "error" || sessionState.status === "pending";
  const { error, setError, isSubmitting, submitRegistration } = useRegisterCustomer();
  const turnstile = useTurnstileProtectedSubmit(TURNSTILE_ACTIONS.register);
  const isBusy = isSubmitting || turnstile.isSubmitting;
  const [validationError, setValidationError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    fullName?: string;
    email?: string;
    password?: string;
    confirmPassword?: string;
  }>({});
  const formError = validationError ?? error;
  const formErrorId = formError ? "register-form-error" : undefined;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setValidationError(null);
    const formData = new FormData(event.currentTarget);
    const fullName = String(formData.get("fullName") ?? "").trim();
    const email = String(formData.get("email") ?? "").trim();
    const phone = String(formData.get("phone") ?? "").trim();
    const password = String(formData.get("password") ?? "");
    const confirmPassword = String(formData.get("confirmPassword") ?? "");
    const nextFieldErrors: {
      fullName?: string;
      email?: string;
      password?: string;
      confirmPassword?: string;
    } = {};

    if (!fullName) {
      nextFieldErrors.fullName = "Vui lòng nhập họ và tên.";
    }
    if (!email) {
      nextFieldErrors.email = "Vui lòng nhập email.";
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      nextFieldErrors.email = "Vui lòng nhập địa chỉ email hợp lệ.";
    }
    if (!password) {
      nextFieldErrors.password = "Vui lòng nhập mật khẩu.";
    }
    if (password !== confirmPassword) {
      nextFieldErrors.confirmPassword = vi.auth.register.passwordMismatch;
    }

    if (
      nextFieldErrors.fullName ||
      nextFieldErrors.email ||
      nextFieldErrors.password ||
      nextFieldErrors.confirmPassword
    ) {
      setFieldErrors(nextFieldErrors);
      setValidationError(
        nextFieldErrors.confirmPassword ??
          nextFieldErrors.fullName ??
          nextFieldErrors.email ??
          nextFieldErrors.password ??
          null,
      );
      return;
    }

    setFieldErrors({});

    try {
      await turnstile.submit((turnstileToken) =>
        submitRegistration({
          fullName,
          email,
          phone,
          password,
          turnstileToken,
        }),
      );
      const nextParam = sanitizeNextPath(
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search).get("next")
          : null,
      );
      router.push(
        nextParam
          ? `/register/verify-email?next=${encodeURIComponent(nextParam)}`
          : "/register/verify-email",
      );
    } catch (submitError) {
      // Request errors are exposed by the hook; blocked submissions (no token, cooldown) are explained here.
      const blocked = describeSubmitBlock(submitError);
      if (blocked) setError(blocked);
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex h-full w-full flex-col justify-between">
      <div><AuthSessionNotice /><div className="relative h-12">
        <h1 className="text-[32px] font-bold leading-[48px] text-[var(--accent-hover)]">{vi.auth.register.title}</h1>
        <Image aria-hidden="true" src="/union.png" alt="" width={54} height={47} className="absolute left-[170px] top-0 h-[47px] w-[54px] object-contain" preload />
      </div>

      </div><div className="space-y-1.5">
        <AuthInput
          id="full-name"
          name="fullName"
          label={vi.common.fields.fullName}
          type="text"
          autoComplete="name"
          required
          error={fieldErrors.fullName}
          aria-describedby={formErrorId}
          onChange={() => {
            if (fieldErrors.fullName) setFieldErrors((prev) => ({ ...prev, fullName: undefined }));
          }}
        />
        <AuthInput
          id="email"
          name="email"
          label="Email"
          type="email"
          autoComplete="email"
          required
          error={fieldErrors.email}
          aria-describedby={formErrorId}
          onChange={() => {
            if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: undefined }));
          }}
        />
        <AuthInput
          id="phone"
          name="phone"
          label={vi.common.fields.phone}
          type="tel"
          autoComplete="tel"
          aria-describedby={formErrorId}
        />
        <AuthInput
          id="password"
          name="password"
          label={vi.common.fields.password}
          type="password"
          autoComplete="new-password"
          required
          error={fieldErrors.password}
          aria-describedby={formErrorId}
          onChange={() => {
            if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: undefined }));
          }}
        />
        <AuthInput
          id="confirm-password"
          name="confirmPassword"
          label={vi.auth.register.confirmPassword}
          type="password"
          autoComplete="new-password"
          required
          error={fieldErrors.confirmPassword}
          aria-describedby={formErrorId}
          onChange={() => {
            if (fieldErrors.confirmPassword) setFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
          }}
        />
      </div>

      <div className="space-y-2">
        <TurnstileField turnstile={turnstile} />
        <div role="img" aria-label={vi.auth.register.stepLabel} className="flex justify-center gap-2">
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--accent)]" />
          <span aria-hidden="true" className="h-2 w-2 rounded-full border border-[var(--border)] bg-[var(--surface)]" />
        </div>
        <button type="submit" disabled={activeSession || !turnstile.canSubmit || isBusy} aria-disabled={activeSession || !turnstile.canSubmit || isBusy} className="h-11 w-full rounded-[5px] bg-[var(--accent-hover)] px-[30px] py-[10px] text-[16px] font-semibold leading-[22px] text-[var(--text-on-primary)] transition-colors hover:bg-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-70">
          {isBusy ? vi.auth.register.submitting : turnstile.cooldownSeconds > 0 ? formatMessage(vi.auth.turnstile.retryIn, { seconds: turnstile.cooldownSeconds }) : vi.auth.register.continue}
        </button>
        <p id="register-form-error" role={formError ? "alert" : undefined} aria-live="polite" className="min-h-[18px] text-center text-[12px] leading-[18px] text-red-700">{formError}</p>
        <p className="text-center text-[16px] leading-[22px] text-[var(--text-secondary)]">{formatMessageParts(vi.auth.register.loginPrompt, { loginLink: <Link key="login" href={loginHref} className="hover:text-[var(--accent-hover)] hover:underline">{vi.auth.login.submit}</Link> })}</p>
      </div>
    </form>
  );
}
