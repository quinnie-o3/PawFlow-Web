import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import Module, { createRequire } from "node:module";
import { Activity, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "../../lib/locale";
import { evaluateSessionGuard } from "./routeAccess";
import type SessionProvider from "./SessionProvider";
import {
  SessionGuardView,
  computeSessionRedirectEffect,
} from "./SessionProvider";

const SECRET_MARKER = "PRIVATE-WORKSPACE-SECRET-42";
const PRIVATE_CHILD = <section>{SECRET_MARKER}</section>;
const t = vi.auth.sessionGuard;

function renderGuard(params: {
  path: string;
  status: "pending" | "anonymous" | "authenticated" | "error";
  role?: "CUSTOMER" | "PROVIDER_OWNER" | "PROVIDER_STAFF" | "ADMIN";
  hasPendingLogout?: boolean;
  manualLogout?: boolean;
}) {
  const decision = evaluateSessionGuard({
    pathname: params.path,
    status: params.status,
    user: params.role ? { role: params.role } : null,
    hasPendingLogout: params.hasPendingLogout ?? false,
    manualLogout: params.manualLogout ?? false,
  });
  return {
    decision,
    html: renderToStaticMarkup(
      <SessionGuardView
        path={params.path}
        decision={decision}
        boundaryKey={1}
        onRetry={() => {}}
      >
        {PRIVATE_CHILD}
      </SessionGuardView>,
    ),
  };
}

describe("SessionProvider guard UI & redirect lifecycle", () => {
  it("never exposes protected children while pending, logging-out, or redirecting to /login", () => {
    const pending = renderGuard({
      path: "/staff/bookings",
      status: "pending",
    });
    assert.equal(pending.html.includes(SECRET_MARKER), false);
    assert.equal(pending.html.includes(t.restoring), true);

    const loggingOut = renderGuard({
      path: "/account",
      status: "anonymous",
      hasPendingLogout: true,
      manualLogout: true,
    });
    assert.equal(loggingOut.html.includes(SECRET_MARKER), false);
    assert.equal(loggingOut.html.includes(t.loggingOut), true);
    assert.equal(loggingOut.html.includes("/login"), false);

    const unauth = renderGuard({
      path: "/admin/users",
      status: "anonymous",
    });
    assert.equal(unauth.html.includes(SECRET_MARKER), false);
    assert.equal(unauth.html.includes(t.redirectingToLogin), true);
    assert.equal(unauth.html.includes('href="/login?next=%2Fadmin%2Fusers"'), true);

    const manualLogout = renderGuard({
      path: "/security",
      status: "anonymous",
      manualLogout: true,
    });
    assert.equal(manualLogout.html.includes(SECRET_MARKER), false);
    assert.equal(manualLogout.html.includes('href="/login"'), true);
    assert.equal(manualLogout.html.includes("next="), false);
  });

  it("preserves R1 <Activity mode='hidden'> on same-identity 503 error without redirecting to /login", () => {
    const decision = evaluateSessionGuard({
      pathname: "/staff/bookings",
      status: "error",
      user: { role: "PROVIDER_STAFF" },
      hasPendingLogout: false,
      manualLogout: false,
    });
    assert.equal(decision.mode, "revalidate-error-hidden");

    const element = SessionGuardView({
      path: "/staff/bookings",
      decision,
      boundaryKey: 3,
      onRetry: () => {},
      children: PRIVATE_CHILD,
    }) as ReactElement<{ children: unknown[] }>;
    assert.ok(isValidElement(element));
    const fragmentChildren = element.props.children as ReactElement[];
    const activityEl = fragmentChildren.find(
      (child) => isValidElement(child) && child.type === Activity,
    ) as ReactElement<{ mode: string; children: unknown }> | undefined;
    assert.ok(activityEl, "must render <Activity> boundary on 503 revalidate error");
    assert.equal(activityEl.props.mode, "hidden");
    assert.equal(activityEl.props.children, PRIVATE_CHILD);

    const html = renderToStaticMarkup(element);
    assert.equal(html.includes(t.verifyError), true);
    assert.equal(html.includes(t.retry), true);
    assert.equal(html.includes("/login"), false);
  });

  it("shows pendingLogout error message on failed logout without redirecting to /login", () => {
    const failedLogout = renderGuard({
      path: "/security",
      status: "error",
      hasPendingLogout: true,
      manualLogout: true,
    });
    assert.equal(failedLogout.html.includes(SECRET_MARKER), false);
    assert.equal(failedLogout.html.includes(t.pendingLogoutError), true);
    assert.equal(failedLogout.html.includes(t.retry), true);
    assert.equal(failedLogout.html.includes("/login"), false);
  });

  it("keeps 403 wrong-role screen with roleHome link and never redirects to /login", () => {
    const customerOnAdmin = renderGuard({
      path: "/admin/providers",
      status: "authenticated",
      role: "CUSTOMER",
    });
    assert.equal(customerOnAdmin.html.includes(SECRET_MARKER), false);
    assert.equal(customerOnAdmin.html.includes(t.forbidden), true);
    assert.equal(customerOnAdmin.html.includes('href="/account"'), true);
    assert.equal(customerOnAdmin.html.includes('href="/security"'), true);
    assert.equal(customerOnAdmin.html.includes("/login"), false);

    const staffOnDashboard = renderGuard({
      path: "/dashboard",
      status: "authenticated",
      role: "PROVIDER_STAFF",
    });
    assert.equal(staffOnDashboard.html.includes(SECRET_MARKER), false);
    assert.equal(staffOnDashboard.html.includes('href="/staff/bookings"'), true);
    assert.equal(staffOnDashboard.html.includes("/login"), false);
  });

  it("renders protected children when authenticated with matching role and always allows public routes", () => {
    const adminAllowed = renderGuard({
      path: "/admin/users",
      status: "authenticated",
      role: "ADMIN",
    });
    assert.equal(adminAllowed.html.includes(SECRET_MARKER), true);

    for (const publicPath of [
      "/login",
      "/register",
      "/forgot-password",
      "/reset-password",
      "/verify-email",
      "/discover",
      "/providers/12",
    ]) {
      const publicResult = renderGuard({
        path: publicPath,
        status: "anonymous",
      });
      assert.equal(
        publicResult.html.includes(SECRET_MARKER),
        true,
        `public route ${publicPath} must render children`,
      );
    }

    // Recovery routes preserve stable key="recovery" on Activity
    const recoveryEl = SessionGuardView({
      path: "/reset-password",
      decision: { mode: "allow" },
      boundaryKey: 5,
      onRetry: () => {},
      children: PRIVATE_CHILD,
    }) as ReactElement<{ children: ReactElement[] }>;
    const activityEl = recoveryEl.props.children.find(
      (child) => isValidElement(child) && child.type === Activity,
    );
    assert.equal(activityEl?.key, "recovery");
  });

  it("computeSessionRedirectEffect deduplicates replace calls, preserves query string, and consumes manualLogout cleanly", () => {
    // 1. Direct visit / 401 on protected route with query string
    const first = computeSessionRedirectEffect({
      decision: { mode: "redirect-login", omitNext: false },
      path: "/admin/users",
      search: "?status=ACTIVE",
      pendingRedirect: null,
      manualLogoutActive: false,
    });
    assert.deepEqual(first, {
      action: "replace",
      target: "/login?next=%2Fadmin%2Fusers%3Fstatus%3DACTIVE",
      shouldConsumeManualLogout: false,
      nextPending: {
        path: "/admin/users",
        target: "/login?next=%2Fadmin%2Fusers%3Fstatus%3DACTIVE",
      },
    });

    // 2. Duplicate re-render / StrictMode double effect on same path does NOT call replace again
    const duplicate = computeSessionRedirectEffect({
      decision: { mode: "redirect-login", omitNext: false },
      path: "/admin/users",
      search: "?status=ACTIVE",
      pendingRedirect: first.nextPending,
      manualLogoutActive: false,
    });
    assert.equal(duplicate.action, "noop");

    // 3. Explicit logout redirects to bare /login and consumes manualLogout
    const manual = computeSessionRedirectEffect({
      decision: { mode: "redirect-login", omitNext: true },
      path: "/security",
      search: "",
      pendingRedirect: null,
      manualLogoutActive: true,
    });
    assert.deepEqual(manual, {
      action: "replace",
      target: "/login",
      shouldConsumeManualLogout: true,
      nextPending: { path: "/security", target: "/login" },
    });

    // 4. Subsequent re-render while still transitioning off /security after manualLogout was consumed
    // must NOT overwrite bare /login with /login?next=%2Fsecurity
    const postConsume = computeSessionRedirectEffect({
      decision: { mode: "redirect-login", omitNext: false },
      path: "/security",
      search: "",
      pendingRedirect: manual.nextPending,
      manualLogoutActive: false,
    });
    assert.equal(postConsume.action, "noop");
    assert.deepEqual(postConsume.nextPending, {
      path: "/security",
      target: "/login",
    });

    // 5. Landing on public /login clears pending redirect and any stale manualLogout flag
    const landed = computeSessionRedirectEffect({
      decision: { mode: "allow" },
      path: "/login",
      search: "",
      pendingRedirect: manual.nextPending,
      manualLogoutActive: true,
    });
    assert.deepEqual(landed, {
      action: "noop",
      shouldConsumeManualLogout: true,
      nextPending: null,
    });
  });

  it("SessionProvider SSR fails closed on protected routes and allows public routes", () => {
    const mod = Module as unknown as {
      _load: (request: string, parent: unknown, isMain: boolean) => unknown;
    };
    const originalLoad = mod._load;
    let currentPath = "/staff/bookings";
    mod._load = function (request: string, parent: unknown, isMain: boolean) {
      if (request === "next/navigation") {
        return {
          usePathname: () => currentPath,
          useRouter: () => ({ replace: () => {} }),
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    try {
      const localRequire = createRequire(__filename);
      const resolvedPath = localRequire.resolve("./SessionProvider");
      const previousCache = localRequire.cache[resolvedPath];
      delete localRequire.cache[resolvedPath];
      try {
        const FreshProvider = (
          localRequire("./SessionProvider") as {
            default: typeof SessionProvider;
          }
        ).default;

        currentPath = "/staff/bookings";
        const protectedHtml = renderToStaticMarkup(
          <FreshProvider>{PRIVATE_CHILD}</FreshProvider>,
        );
        assert.equal(protectedHtml.includes(SECRET_MARKER), false);
        assert.equal(protectedHtml.includes(t.restoring), true);

        currentPath = "/discover";
        const publicHtml = renderToStaticMarkup(
          <FreshProvider>{PRIVATE_CHILD}</FreshProvider>,
        );
        assert.equal(publicHtml.includes(SECRET_MARKER), true);
      } finally {
        if (previousCache) localRequire.cache[resolvedPath] = previousCache;
      }
    } finally {
      mod._load = originalLoad;
    }
  });
});
