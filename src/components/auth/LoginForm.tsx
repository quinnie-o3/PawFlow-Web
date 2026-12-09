"use client";

import { vi, formatMessage, formatMessageParts } from "@/lib/locale";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { useLoginCustomer } from "@/features/auth/hooks/useLoginCustomer";
import { useTurnstileProtectedSubmit } from "@/features/auth/hooks/useTurnstileProtectedSubmit";
import { describeSubmitBlock } from "@/features/auth/turnstile/protectedSubmit";
import { TURNSTILE_ACTIONS } from "@/features/auth/turnstile/turnstileConfig";
import {
  resolvePostLoginPath,
  sanitizeNextPath,
} from "@/features/session/routeAccess";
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

export default function LoginForm() {
  const router = useRouter();
  const locationSearch = useSyncExternalStore(
    subscribeLocationSearch,
    getClientLocationSearch,
    getServerLocationSearch,
  );
  const safeNext = sanitizeNextPath(
    new URLSearchParams(locationSearch).get("next"),
  );
  const registerHref = safeNext
    ? `/register?next=${encodeURIComponent(safeNext)}`
    : "/register";
  const sessionState = useSession();
  const activeSession = !!sessionState.session?.user || sessionState.status === "error" || sessionState.status === "pending";
  const { error, setError, isSubmitting, submitLogin } = useLoginCustomer();
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const turnstile = useTurnstileProtectedSubmit(TURNSTILE_ACTIONS.login);
  const isBusy = isSubmitting || turnstile.isSubmitting;
  const formErrorId = error ? "login-form-error" : undefined;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const email = String(formData.get("email") ?? "").trim();
    const password = String(formData.get("password") ?? "");
    const nextFieldErrors: { email?: string; password?: string } = {};

    if (!email) {
      nextFieldErrors.email = "Vui lòng nhập email.";
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      nextFieldErrors.email = "Vui lòng nhập địa chỉ email hợp lệ.";
    }
    if (!password) {
      nextFieldErrors.password = "Vui lòng nhập mật khẩu.";
    }
    if (nextFieldErrors.email || nextFieldErrors.password) {
      setFieldErrors(nextFieldErrors);
      setError(nextFieldErrors.email ?? nextFieldErrors.password ?? null);
      return;
    }

    setFieldErrors({});

    try {
      const session = await turnstile.submit((turnstileToken) =>
        submitLogin({
          email,
          password,
          turnstileToken,
        }),
      );
      if (session.user) {
        const nextParam =
          typeof window !== "undefined"
            ? new URLSearchParams(window.location.search).get("next")
            : null;
        router.replace(resolvePostLoginPath(session.user.role, nextParam));
      }
    } catch (submitError) {
      // Request errors are exposed by the hook; blocked submissions (no token, cooldown) are explained here.
      const blocked = describeSubmitBlock(submitError);
      if (blocked) setError(blocked);
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex h-full w-full flex-col justify-between">
      <div>
        <AuthSessionNotice />
        <div className="relative">
          <h1 className="pr-16 sm:pr-12 lg:pr-16 xl:pr-12 text-[clamp(26px,2.23vw,32px)] font-bold leading-[48px] text-[var(--accent-hover)]">{vi.auth.login.title}</h1>
          <Image aria-hidden="true" src="/union.png" alt="" width={54} height={47} className="absolute right-0 sm:right-[60px] lg:right-0 xl:right-[60px] top-0 h-[47px] w-[54px] object-contain" preload />
        </div>
        <p className="mt-[15px] max-w-[470px] text-[16px] leading-[22px] text-[var(--text-secondary)]">{vi.auth.login.description}</p>
      </div>

      <div className="w-full">
        <div className="space-y-2.5">
          <AuthInput
            id="email"
            name="email"
            label="Email"
            type="email"
            placeholder={vi.auth.login.emailPlaceholder}
            autoComplete="email"
            required
            error={fieldErrors.email}
            aria-invalid={Boolean(fieldErrors.email || error)}
            aria-describedby={formErrorId}
            onChange={() => {
              if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: undefined }));
            }}
          />
          <AuthInput
            id="password"
            name="password"
            label={vi.common.fields.password}
            type="password"
            placeholder={vi.auth.login.passwordPlaceholder}
            autoComplete="current-password"
            required
            error={fieldErrors.password}
            aria-invalid={Boolean(fieldErrors.password || error)}
            aria-describedby={formErrorId}
            onChange={() => {
              if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: undefined }));
            }}
          />
        </div>
        <div className="mt-0 flex items-center gap-[10px] text-[12px] leading-[18px]">
          <label title="Tùy chọn ghi nhớ chưa được hỗ trợ. Hãy đăng xuất khi dùng thiết bị chung." className="flex items-center gap-[10px] text-[var(--text-secondary)]">
            <input type="checkbox" disabled className="h-[18px] w-[18px] appearance-none rounded-[2px] border bg-transparent checked:border-[var(--accent-hover)] checked:bg-[var(--accent-hover)]" />
            {vi.auth.login.remember}</label>
          <Link href="/forgot-password" className="ml-auto text-right text-[#001aff] hover:underline">{vi.auth.login.forgotPassword}</Link>
        </div>
        <div className="mt-2.5">
          <TurnstileField turnstile={turnstile} />
        </div>
      </div>

      <div className="w-full text-center">
        <button type="submit" disabled={activeSession || !turnstile.canSubmit || isBusy} aria-disabled={activeSession || !turnstile.canSubmit || isBusy} className="h-11 w-full rounded-[5px] bg-[var(--accent-hover)] px-[30px] py-[10px] text-[15px] font-semibold leading-[22px] text-[var(--text-on-primary)] transition-colors hover:bg-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-70">
          {isBusy ? vi.auth.login.submitting : turnstile.cooldownSeconds > 0 ? formatMessage(vi.auth.turnstile.retryIn, { seconds: turnstile.cooldownSeconds }) : vi.auth.login.submit}
        </button>
        <p id="login-form-error" role={error ? "alert" : undefined} aria-live="polite" className="min-h-[18px] text-center text-[12px] leading-[18px] text-red-700">{error}</p>
        <p className="mt-2.5 text-[16px] leading-[22px] text-[var(--text-secondary)]">{formatMessageParts(vi.auth.login.registerPrompt, { registerLink: <Link key="register" href={registerHref} className="hover:text-[var(--accent-hover)] hover:underline">{vi.auth.login.registerNow}</Link> })}</p>
      </div>
    </form>
  );
}
