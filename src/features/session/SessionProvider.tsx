"use client";
import {
  Activity,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { vi } from "../../lib/locale";
import {
  subscribe,
  snapshot,
  serverSnapshot,
  connectSessionEvents,
  bootstrap,
  retrySession,
  clearClient,
  hasPendingLogout,
  isManualLogout,
  consumeManualLogout,
} from "./client";
import {
  buildLoginRedirectUrl,
  evaluateSessionGuard,
  type SessionGuardDecision,
} from "./routeAccess";

export type PendingLoginRedirect = Readonly<{ path: string; target: string }>;

export type SessionRedirectEffectResult =
  | Readonly<{
      action: "replace";
      target: string;
      shouldConsumeManualLogout: boolean;
      nextPending: PendingLoginRedirect;
    }>
  | Readonly<{
      action: "noop";
      shouldConsumeManualLogout: boolean;
      nextPending: PendingLoginRedirect | null;
    }>;

/** Pure helper driving SessionProvider's redirect effect without duplicate replace calls. */
export function computeSessionRedirectEffect(params: {
  decision: SessionGuardDecision;
  path: string;
  search: string;
  pendingRedirect: PendingLoginRedirect | null;
  manualLogoutActive: boolean;
}): SessionRedirectEffectResult {
  const { decision, path, search, pendingRedirect, manualLogoutActive } =
    params;
  if (decision.mode !== "redirect-login") {
    return {
      action: "noop",
      shouldConsumeManualLogout:
        decision.mode === "allow" && manualLogoutActive,
      nextPending: null,
    };
  }

  const target = buildLoginRedirectUrl(path, search, {
    omitNext: decision.omitNext,
  });
  if (
    pendingRedirect &&
    pendingRedirect.path === path &&
    (pendingRedirect.target === target || pendingRedirect.target === "/login")
  ) {
    return {
      action: "noop",
      shouldConsumeManualLogout: false,
      nextPending: pendingRedirect,
    };
  }

  return {
    action: "replace",
    target,
    shouldConsumeManualLogout: decision.omitNext,
    nextPending: { path, target },
  };
}

export function SessionGuardView({
  path,
  decision,
  boundaryKey,
  onRetry,
  children,
}: {
  path: string;
  decision: SessionGuardDecision;
  boundaryKey: number;
  onRetry: () => void;
  children: ReactNode;
}) {
  const t = vi.auth.sessionGuard;
  const content = (failure: ReactNode = null) => (
    <>
      {failure}
      <Activity
        key={
          /^\/(reset-password|verify-email)$/.test(path)
            ? "recovery"
            : boundaryKey
        }
        mode={failure ? "hidden" : "visible"}
      >
        {children}
      </Activity>
    </>
  );

  if (decision.mode === "allow") {
    return content();
  }

  const frame = (body: ReactNode) => (
    <main className="mx-auto w-full max-w-xl space-y-4 p-8">{body}</main>
  );

  if (decision.mode === "pending") {
    return frame(<p role="status">{t.restoring}</p>);
  }

  if (decision.mode === "logging-out") {
    return frame(<p role="status">{t.loggingOut}</p>);
  }

  if (decision.mode === "redirect-login") {
    const loginHref = buildLoginRedirectUrl(path, "", {
      omitNext: decision.omitNext,
    });
    return frame(
      <>
        <p role="status">{t.redirectingToLogin}</p>
        <Link href={loginHref} prefetch={false}>
          {t.goToLogin}
        </Link>
      </>,
    );
  }

  if (decision.mode === "forbidden") {
    return frame(
      <>
        <p role="alert">{t.forbidden}</p>
        <div className="flex flex-wrap gap-4">
          <Link href="/security">{t.securityLink}</Link>
          <Link href={decision.homeHref}>{t.homeLink}</Link>
        </div>
      </>,
    );
  }

  const failure = frame(
    <>
      <p role="alert">
        {decision.pendingLogout ? t.pendingLogoutError : t.verifyError}
      </p>
      <button type="button" onClick={onRetry}>
        {t.retry}
      </button>
    </>,
  );

  if (decision.mode === "error-no-session") {
    return failure;
  }

  return content(failure);
}

export const useSession = () =>
  useSyncExternalStore(subscribe, snapshot, serverSnapshot);

export default function SessionProvider({ children }: { children: ReactNode }) {
  const state = useSession();
  const path = usePathname();
  const router = useRouter();
  const pendingRedirectRef = useRef<PendingLoginRedirect | null>(null);
  const identity = state.session?.user
    ? `${state.session.generation}:${state.session.user.id}:${state.session.user.role}`
    : null;
  const [boundary, setBoundary] = useState<{
    identity: string | null;
    key: number;
  }>({ identity: null, key: 0 });
  if (boundary.identity !== identity) {
    // Initial bootstrap must not remount public forms after they consume a URL fragment.
    setBoundary({
      identity,
      key: boundary.identity === null && boundary.key === 0 ? 0 : boundary.key + 1,
    });
  }
  useEffect(() => {
    const disconnect = connectSessionEvents();
    void bootstrap();
    const focus = () => {
      void bootstrap();
    };
    const visible = () => {
      if (document.visibilityState === "visible") focus();
    };
    // A visible idle tab must eventually observe revocation performed on another device.
    const refresh = window.setInterval(() => {
      if (snapshot().session?.user) visible();
    }, 60000);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visible);
    const pageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        clearClient(hasPendingLogout() ? "error" : "pending");
        focus();
      }
    };
    window.addEventListener("pageshow", pageShow);
    return () => {
      disconnect();
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visible);
      window.clearInterval(refresh);
      window.removeEventListener("pageshow", pageShow);
    };
  }, []);
  useEffect(() => {
    void bootstrap();
  }, [path]);

  const decision = evaluateSessionGuard({
    pathname: path,
    status: state.status,
    user: state.session?.user ?? null,
    hasPendingLogout: hasPendingLogout(),
    manualLogout: isManualLogout(),
  });
  const omitNext =
    decision.mode === "redirect-login" ? decision.omitNext : false;

  useEffect(() => {
    const search =
      typeof window !== "undefined" ? window.location.search : "";
    const effectDecision: SessionGuardDecision =
      decision.mode === "redirect-login"
        ? { mode: "redirect-login", omitNext }
        : decision.mode === "allow"
          ? { mode: "allow" }
          : { mode: "pending" };
    const outcome = computeSessionRedirectEffect({
      decision: effectDecision,
      path,
      search,
      pendingRedirect: pendingRedirectRef.current,
      manualLogoutActive: isManualLogout(),
    });
    pendingRedirectRef.current = outcome.nextPending;
    if (outcome.shouldConsumeManualLogout) {
      consumeManualLogout();
    }
    if (outcome.action === "replace") {
      router.replace(outcome.target);
    }
  }, [decision.mode, omitNext, path, router]);

  return (
    <SessionGuardView
      path={path}
      decision={decision}
      boundaryKey={boundary.key}
      onRetry={() => void retrySession().catch(() => {})}
    >
      {children}
    </SessionGuardView>
  );
}
