import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  bffSessionCookieName,
  buildLoginRedirectUrl,
  canRoleAccessPostLoginPath,
  classifyRouteAccess,
  evaluateSessionGuard,
  hasValidBffSessionCookieValue,
  isProtectedPath,
  resolvePostLoginPath,
  resolveRootDestination,
  sanitizeNextPath,
} from "./routeAccess";
import { config as proxyConfig, proxy } from "../../proxy";
import type { BackendRole } from "../../lib/api/identity";

const VALID_COOKIE = "a".repeat(43);

test("route access policy classifies 100% of protected, public, and bypass routes accurately", () => {
  const protectedCases: Array<[string, BackendRole | null, boolean]> = [
    ["/account", "CUSTOMER", false],
    ["/account/pets", "CUSTOMER", false],
    ["/bookings", "CUSTOMER", false],
    ["/bookings/42", "CUSTOMER", false],
    ["/notifications", "CUSTOMER", false],
    ["/notifications/99", "CUSTOMER", false],
    ["/security", null, false],
    ["/dashboard", "PROVIDER_OWNER", false],
    ["/dashboard/availability", "PROVIDER_OWNER", false],
    ["/dashboard/bookings", "PROVIDER_OWNER", false],
    ["/dashboard/customers", "PROVIDER_OWNER", false],
    ["/dashboard/notifications", "PROVIDER_OWNER", false],
    ["/dashboard/notifications/details/7", "PROVIDER_OWNER", false],
    ["/dashboard/profile", "PROVIDER_OWNER", false],
    ["/dashboard/reviews", "PROVIDER_OWNER", false],
    ["/dashboard/services", "PROVIDER_OWNER", false],
    ["/dashboard/staff", "PROVIDER_OWNER", false],
    ["/staff", "PROVIDER_STAFF", false],
    ["/staff/bookings", "PROVIDER_STAFF", false],
    ["/staff/profile", "PROVIDER_STAFF", false],
    ["/staff/services", "PROVIDER_STAFF", false],
    ["/admin", "ADMIN", false],
    ["/admin/activity-logs", "ADMIN", false],
    ["/admin/categories", "ADMIN", false],
    ["/admin/complaints", "ADMIN", false],
    ["/admin/providers", "ADMIN", false],
    ["/admin/reviews", "ADMIN", false],
    ["/admin/users", "ADMIN", false],
  ];

  for (const [pathname, expectedRole, expectedOmitNext] of protectedCases) {
    const access = classifyRouteAccess(pathname);
    assert.deepEqual(
      access,
      {
        kind: "protected",
        requiredRole: expectedRole,
        omitNext: expectedOmitNext,
      },
      `expected protected classification for ${pathname}`,
    );
    assert.equal(isProtectedPath(pathname), true, pathname);
  }

  const publicAuthRoutes = [
    "/login",
    "/register",
    "/register/verify-email",
    "/forgot-password",
    "/reset-password",
    "/verify-email",
  ];
  for (const pathname of publicAuthRoutes) {
    assert.deepEqual(classifyRouteAccess(pathname), { kind: "public-auth" });
    assert.equal(isProtectedPath(pathname), false, pathname);
  }

  const publicDiscoveryRoutes = ["/discover", "/providers/101"];
  for (const pathname of publicDiscoveryRoutes) {
    assert.deepEqual(classifyRouteAccess(pathname), {
      kind: "public-discovery",
    });
    assert.equal(isProtectedPath(pathname), false, pathname);
  }

  const bypassRoutes = [
    "/api/bff/session",
    "/api/bff/admin/users",
    "/api/recovery/auth/forgot-password",
    "/_next/static/chunks/app.js",
    "/favicon.ico",
  ];
  for (const pathname of bypassRoutes) {
    assert.deepEqual(classifyRouteAccess(pathname), { kind: "bypass" });
    assert.equal(isProtectedPath(pathname), false, pathname);
  }

  // Root `/` smart dispatcher is public-other (server page.tsx handles cookie-based dispatch)
  assert.deepEqual(classifyRouteAccess("/"), { kind: "public-other" });
  assert.equal(isProtectedPath("/"), false);

  // Shared public avatar is public-other; /staff/* prefix remains protected (PROD-01)
  assert.deepEqual(classifyRouteAccess("/avatars/ngoc-mai.png"), {
    kind: "public-other",
  });
  assert.equal(isProtectedPath("/avatars/ngoc-mai.png"), false);
  assert.deepEqual(classifyRouteAccess("/staff/ngoc-mai.png"), {
    kind: "protected",
    requiredRole: "PROVIDER_STAFF",
    omitNext: false,
  });
  assert.equal(isProtectedPath("/staff/ngoc-mai.png"), true);

  // Segment-boundary collision resistance
  for (const collision of [
    "/dashboard-public",
    "/admin-fake",
    "/staffing",
    "/accounting",
    "/security-tips",
    "/providers",
    "/unknown",
  ]) {
    assert.equal(isProtectedPath(collision), false, collision);
  }
});

test("sanitizeNextPath blocks CWE-601 open redirects, traversal, loops, APIs, and unknown paths", () => {
  const rejected = [
    null,
    undefined,
    "",
    " ",
    "/",
    " /dashboard",
    "/dashboard ",
    "https://evil.example/dashboard",
    "http://localhost:3000/dashboard",
    "//evil.example/dashboard",
    "/\\evil.example",
    "/\\/evil.example",
    "javascript:alert(1)",
    "/dashboard\nSet-Cookie: a=b",
    "/dashboard\r\n?x=1",
    "/dashboard\t?x=1",
    "/dashboard\0",
    "/dashboard#section",
    "/reset-password#token=abc",
    "/dashboard/../login",
    "/dashboard/./bookings",
    "/%2e%2e/admin",
    "/admin/%2f/evil",
    "/admin/%5cevil",
    "/%61dmin",
    "/admin//users",
    "/login",
    "/login?next=%2Fadmin",
    "/register",
    "/register/verify-email",
    "/forgot-password",
    "/reset-password",
    "/verify-email",
    "/api/bff/users/me",
    "/_next/static/chunk.js",
    "/@evil.example",
    "/providers",
    "/not-a-real-route",
    "/dashboard?" + "a".repeat(2100),
  ];

  for (const candidate of rejected) {
    assert.equal(
      sanitizeNextPath(candidate),
      null,
      `must reject unsafe next value: ${String(candidate)}`,
    );
  }

  const accepted: Array<[string, string]> = [
    ["/admin/users?status=ACTIVE&role=CUSTOMER", "/admin/users?status=ACTIVE&role=CUSTOMER"],
    ["/staff/bookings?tab=pending", "/staff/bookings?tab=pending"],
    ["/dashboard/bookings?from=2026-11-01&to=2026-11-30", "/dashboard/bookings?from=2026-11-01&to=2026-11-30"],
    ["/dashboard/reviews?rating=5", "/dashboard/reviews?rating=5"],
    ["/account/pets", "/account/pets"],
    ["/bookings/42", "/bookings/42"],
    ["/notifications/12", "/notifications/12"],
    ["/security", "/security"],
    ["/discover?q=spa&sort=rating", "/discover?q=spa&sort=rating"],
    ["/providers/55?service=7", "/providers/55?service=7"],
  ];

  for (const [input, expected] of accepted) {
    assert.equal(sanitizeNextPath(input), expected, input);
  }
});

test("resolvePostLoginPath enforces role compatibility and restricts discovery ?next= to CUSTOMER", () => {
  // Matching protected workspaces preserve ?next= including query string
  assert.equal(
    resolvePostLoginPath("CUSTOMER", "/bookings/88?status=CONFIRMED"),
    "/bookings/88?status=CONFIRMED",
  );
  assert.equal(
    resolvePostLoginPath("PROVIDER_OWNER", "/dashboard/services?tab=active"),
    "/dashboard/services?tab=active",
  );
  assert.equal(
    resolvePostLoginPath("PROVIDER_OWNER", "/dashboard/reviews?visibility=visible"),
    "/dashboard/reviews?visibility=visible",
  );
  assert.equal(
    resolvePostLoginPath("CUSTOMER", "/dashboard/reviews"),
    "/account",
  );
  assert.equal(
    resolvePostLoginPath("PROVIDER_STAFF", "/staff/bookings?status=PENDING"),
    "/staff/bookings?status=PENDING",
  );
  assert.equal(
    resolvePostLoginPath("ADMIN", "/admin/providers?status=PENDING"),
    "/admin/providers?status=PENDING",
  );

  // /security is valid for all 4 roles
  for (const role of [
    "CUSTOMER",
    "PROVIDER_OWNER",
    "PROVIDER_STAFF",
    "ADMIN",
  ] as const) {
    assert.equal(resolvePostLoginPath(role, "/security"), "/security", role);
  }

  // Discovery routes return ?next= ONLY for CUSTOMER; other roles go to roleHome(role)
  assert.equal(
    resolvePostLoginPath("CUSTOMER", "/discover?q=grooming"),
    "/discover?q=grooming",
  );
  assert.equal(
    resolvePostLoginPath("CUSTOMER", "/providers/19?service=3"),
    "/providers/19?service=3",
  );
  assert.equal(
    resolvePostLoginPath("PROVIDER_OWNER", "/discover?q=grooming"),
    "/dashboard",
  );
  assert.equal(
    resolvePostLoginPath("PROVIDER_OWNER", "/providers/19"),
    "/dashboard",
  );
  assert.equal(
    resolvePostLoginPath("PROVIDER_STAFF", "/discover"),
    "/staff/bookings",
  );
  assert.equal(
    resolvePostLoginPath("PROVIDER_STAFF", "/providers/19"),
    "/staff/bookings",
  );
  assert.equal(resolvePostLoginPath("ADMIN", "/discover"), "/admin");
  assert.equal(resolvePostLoginPath("ADMIN", "/providers/19"), "/admin");

  // Cross-role protected ?next= falls back safely to roleHome(role)
  assert.equal(resolvePostLoginPath("CUSTOMER", "/dashboard"), "/account");
  assert.equal(resolvePostLoginPath("CUSTOMER", "/admin/users"), "/account");
  assert.equal(resolvePostLoginPath("CUSTOMER", "/staff/bookings"), "/account");
  assert.equal(
    resolvePostLoginPath("PROVIDER_OWNER", "/admin/providers"),
    "/dashboard",
  );
  assert.equal(
    resolvePostLoginPath("PROVIDER_STAFF", "/dashboard"),
    "/staff/bookings",
  );
  assert.equal(resolvePostLoginPath("ADMIN", "/account/pets"), "/admin");

  // Unsafe or missing ?next= falls back to roleHome(role)
  assert.equal(
    resolvePostLoginPath("ADMIN", "https://evil.example/admin"),
    "/admin",
  );
  assert.equal(resolvePostLoginPath("PROVIDER_STAFF", null), "/staff/bookings");
  assert.equal(canRoleAccessPostLoginPath("CUSTOMER", "/"), false);
});

test("buildLoginRedirectUrl preserves valid search params and omits ?next= for / or manual logout", () => {
  assert.equal(
    buildLoginRedirectUrl("/admin/users", "?status=ACTIVE&role=CUSTOMER"),
    "/login?next=%2Fadmin%2Fusers%3Fstatus%3DACTIVE%26role%3DCUSTOMER",
  );
  assert.equal(
    buildLoginRedirectUrl("/staff/bookings", "status=PENDING"),
    "/login?next=%2Fstaff%2Fbookings%3Fstatus%3DPENDING",
  );
  assert.equal(buildLoginRedirectUrl("/", ""), "/login");
  assert.equal(
    buildLoginRedirectUrl("/security", "", { omitNext: true }),
    "/login",
  );
  assert.equal(buildLoginRedirectUrl("/login", ""), "/login");
});

test("resolveRootDestination dispatches guests and all 4 roles cleanly without 403", () => {
  assert.equal(resolveRootDestination(null), "/discover");
  assert.equal(resolveRootDestination("CUSTOMER"), "/discover");
  assert.equal(resolveRootDestination("PROVIDER_OWNER"), "/dashboard");
  assert.equal(resolveRootDestination("PROVIDER_STAFF"), "/staff/bookings");
  assert.equal(resolveRootDestination("ADMIN"), "/admin");
});

test("evaluateSessionGuard enforces pending, unauthenticated redirect, logout fence, 503 R1 hide, 403 RBAC, and public allow", () => {
  // Pending on protected route -> wait without mounting children or redirecting
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/admin/providers",
      status: "pending",
      user: null,
      hasPendingLogout: false,
      manualLogout: false,
    }),
    { mode: "pending" },
  );

  // Anonymous / 401 on protected route -> redirect with ?next=
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/staff/bookings",
      status: "anonymous",
      user: null,
      hasPendingLogout: false,
      manualLogout: false,
    }),
    { mode: "redirect-login", omitNext: false },
  );

  // Anonymous on `/` -> allowed through to RootHomeRedirect / server page.tsx smart dispatcher
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/",
      status: "anonymous",
      user: null,
      hasPendingLogout: false,
      manualLogout: false,
    }),
    { mode: "allow" },
  );

  // In-flight manual logout -> pause without premature redirect or mounting children
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/account",
      status: "anonymous",
      user: null,
      hasPendingLogout: true,
      manualLogout: true,
    }),
    { mode: "logging-out" },
  );

  // Completed manual logout -> redirect to /login WITHOUT ?next=
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/account",
      status: "anonymous",
      user: null,
      hasPendingLogout: false,
      manualLogout: true,
    }),
    { mode: "redirect-login", omitNext: true },
  );

  // Failed manual logout (network error) -> stay on error frame with pendingLogout=true, NO redirect
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/security",
      status: "error",
      user: null,
      hasPendingLogout: true,
      manualLogout: true,
    }),
    { mode: "error-no-session", pendingLogout: true },
  );

  // R1: 503 transient revalidate error with same-identity user -> hidden Activity, NO redirect
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/staff/bookings",
      status: "error",
      user: { role: "PROVIDER_STAFF" },
      hasPendingLogout: false,
      manualLogout: false,
    }),
    { mode: "revalidate-error-hidden", pendingLogout: false },
  );

  // 503 initial bootstrap error without user -> error frame, NO redirect
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/dashboard",
      status: "error",
      user: null,
      hasPendingLogout: false,
      manualLogout: false,
    }),
    { mode: "error-no-session", pendingLogout: false },
  );

  // 403 wrong role while authenticated -> forbidden with roleHome, NO redirect to /login
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/admin/users",
      status: "authenticated",
      user: { role: "CUSTOMER" },
      hasPendingLogout: false,
      manualLogout: false,
    }),
    { mode: "forbidden", homeHref: "/account" },
  );
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/dashboard",
      status: "authenticated",
      user: { role: "PROVIDER_STAFF" },
      hasPendingLogout: false,
      manualLogout: false,
    }),
    { mode: "forbidden", homeHref: "/staff/bookings" },
  );
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/dashboard/reviews",
      status: "authenticated",
      user: { role: "CUSTOMER" },
      hasPendingLogout: false,
      manualLogout: false,
    }),
    { mode: "forbidden", homeHref: "/account" },
  );
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/dashboard/reviews",
      status: "authenticated",
      user: { role: "PROVIDER_OWNER" },
      hasPendingLogout: false,
      manualLogout: false,
    }),
    { mode: "allow" },
  );

  // Authorized role & /security -> allow
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/admin/users",
      status: "authenticated",
      user: { role: "ADMIN" },
      hasPendingLogout: false,
      manualLogout: false,
    }),
    { mode: "allow" },
  );
  assert.deepEqual(
    evaluateSessionGuard({
      pathname: "/security",
      status: "authenticated",
      user: { role: "PROVIDER_OWNER" },
      hasPendingLogout: false,
      manualLogout: false,
    }),
    { mode: "allow" },
  );

  // Public routes never redirect when anonymous or pending
  for (const publicPath of [
    "/login",
    "/register",
    "/register/verify-email",
    "/forgot-password",
    "/reset-password",
    "/verify-email",
    "/discover",
    "/providers/12",
  ]) {
    assert.deepEqual(
      evaluateSessionGuard({
        pathname: publicPath,
        status: "anonymous",
        user: null,
        hasPendingLogout: false,
        manualLogout: false,
      }),
      { mode: "allow" },
      publicPath,
    );
  }
});

test("Layer-1 src/proxy.ts redirects missing/malformed cookies with 307 + no-store and respects prod/dev cookie names", () => {
  const envRecord = process.env as Record<string, string | undefined>;
  const previousNodeEnv = envRecord.NODE_ENV;
  try {
    envRecord.NODE_ENV = "development";
    assert.equal(bffSessionCookieName(), "pawflow-session");
    assert.equal(hasValidBffSessionCookieValue(VALID_COOKIE), true);
    assert.equal(hasValidBffSessionCookieValue("short"), false);
    assert.equal(hasValidBffSessionCookieValue(""), false);

    // `/` passes through Layer-1 proxy to server src/app/page.tsx smart dispatcher
    const rootRes = proxy(new NextRequest("http://localhost:3000/"));
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers.get("location"), null);

    // Protected route with query string & no cookie -> 307 preserving ?next=
    const adminRes = proxy(
      new NextRequest("http://localhost:3000/admin/users?status=ACTIVE"),
    );
    assert.equal(adminRes.status, 307);
    assert.equal(
      adminRes.headers.get("location"),
      "http://localhost:3000/login?next=%2Fadmin%2Fusers%3Fstatus%3DACTIVE",
    );
    assert.equal(
      adminRes.headers.get("cache-control"),
      "private, no-store, max-age=0",
    );
    assert.equal(adminRes.headers.get("vary"), "Cookie");

    // Malformed cookie value -> still redirects 307
    const badCookieRes = proxy(
      new NextRequest("http://localhost:3000/staff/bookings", {
        headers: { cookie: "pawflow-session=not-valid" },
      }),
    );
    assert.equal(badCookieRes.status, 307);
    assert.equal(
      badCookieRes.headers.get("location"),
      "http://localhost:3000/login?next=%2Fstaff%2Fbookings",
    );

    // Valid-format dev cookie -> passes through to Layer-2 SessionProvider
    const okDevRes = proxy(
      new NextRequest("http://localhost:3000/dashboard/bookings", {
        headers: { cookie: `pawflow-session=${VALID_COOKIE}` },
      }),
    );
    assert.equal(okDevRes.status, 200);
    assert.equal(okDevRes.headers.get("location"), null);

    // Public routes and API routes are never redirected even without cookie
    for (const url of [
      "http://localhost:3000/login",
      "http://localhost:3000/register",
      "http://localhost:3000/register/verify-email",
      "http://localhost:3000/forgot-password",
      "http://localhost:3000/reset-password",
      "http://localhost:3000/verify-email",
      "http://localhost:3000/discover?q=spa",
      "http://localhost:3000/providers/7",
      "http://localhost:3000/api/bff/session",
      "http://localhost:3000/_next/static/chunk.js",
      "http://localhost:3000/avatars/ngoc-mai.png",
    ]) {
      const res = proxy(new NextRequest(url));
      assert.equal(res.status, 200, url);
      assert.equal(res.headers.get("location"), null, url);
    }

    // Legacy /staff/ngoc-mai.png path remains protected with 307 + no-store + Vary: Cookie
    const legacyStaffAssetRes = proxy(
      new NextRequest("http://localhost:3000/staff/ngoc-mai.png"),
    );
    assert.equal(legacyStaffAssetRes.status, 307);
    assert.equal(
      legacyStaffAssetRes.headers.get("location"),
      "http://localhost:3000/login?next=%2Fstaff%2Fngoc-mai.png",
    );
    assert.equal(
      legacyStaffAssetRes.headers.get("cache-control"),
      "private, no-store, max-age=0",
    );
    assert.equal(legacyStaffAssetRes.headers.get("vary"), "Cookie");

    // Production mode requires __Host-pawflow-session and rejects dev cookie
    envRecord.NODE_ENV = "production";
    assert.equal(bffSessionCookieName(), "__Host-pawflow-session");

    const devCookieInProd = proxy(
      new NextRequest("https://pawflow.example/account/pets", {
        headers: { cookie: `pawflow-session=${VALID_COOKIE}` },
      }),
    );
    assert.equal(devCookieInProd.status, 307);
    assert.equal(
      devCookieInProd.headers.get("location"),
      "https://pawflow.example/login?next=%2Faccount%2Fpets",
    );

    const prodCookieInProd = proxy(
      new NextRequest("https://pawflow.example/account/pets", {
        headers: { cookie: `__Host-pawflow-session=${VALID_COOKIE}` },
      }),
    );
    assert.equal(prodCookieInProd.status, 200);
    assert.equal(prodCookieInProd.headers.get("location"), null);

    // Nonce CSP + Security Headers present on both next() and redirect() responses
    const nextNonce = prodCookieInProd.headers.get("x-nonce");
    assert.ok(nextNonce && nextNonce.length >= 22);
    assert.ok(
      prodCookieInProd.headers
        .get("content-security-policy")
        ?.includes(`'nonce-${nextNonce}'`),
    );
    assert.equal(
      prodCookieInProd.headers.get("x-content-type-options"),
      "nosniff",
    );
    assert.equal(prodCookieInProd.headers.get("x-frame-options"), "DENY");
    assert.equal(
      prodCookieInProd.headers.get("referrer-policy"),
      "strict-origin-when-cross-origin",
    );
    assert.equal(
      prodCookieInProd.headers.get("cross-origin-opener-policy"),
      "same-origin",
    );
    assert.equal(
      prodCookieInProd.headers.get("strict-transport-security"),
      "max-age=31536000; includeSubDomains",
    );

    const redirectNonce = devCookieInProd.headers.get("x-nonce");
    assert.ok(redirectNonce && redirectNonce !== nextNonce);
    assert.ok(
      devCookieInProd.headers
        .get("content-security-policy")
        ?.includes(`'nonce-${redirectNonce}'`),
    );
    assert.equal(
      devCookieInProd.headers.get("strict-transport-security"),
      "max-age=31536000; includeSubDomains",
    );

    // Production over local HTTP must omit HSTS and upgrade-insecure-requests
    const prodHttpRes = proxy(new NextRequest("http://localhost:3000/discover"));
    assert.equal(prodHttpRes.status, 200);
    assert.equal(prodHttpRes.headers.get("strict-transport-security"), null);
    assert.equal(
      prodHttpRes.headers
        .get("content-security-policy")
        ?.includes("upgrade-insecure-requests"),
      false,
    );

    // Matcher covers HTML document routes while excluding /api/*, /_next/*, SW, and static assets
    assert.equal(proxyConfig.matcher.length, 1);
    const matcherPattern = proxyConfig.matcher[0];
    assert.ok(typeof matcherPattern === "string");
    const regex = new RegExp(`^${matcherPattern.replace("^", "")}$`);
    for (const shouldMatch of [
      "/",
      "/login",
      "/register",
      "/discover",
      "/providers/7",
      "/dashboard",
      "/dashboard/bookings",
      "/staff/bookings",
      "/admin/users",
      "/account/pets",
      "/bookings/42",
      "/notifications",
      "/security",
    ]) {
      assert.equal(regex.test(shouldMatch), true, `matcher must match ${shouldMatch}`);
    }
    for (const shouldExclude of [
      "/api/bff/session",
      "/api/recovery/auth/forgot-password",
      "/_next/static/chunks/app.js",
      "/_next/image",
      "/favicon.ico",
      "/firebase-messaging-sw.js",
      "/avatars/ngoc-mai.png",
      "/logo.png",
      "/dashboard/arc.svg",
      "/styles.css",
      "/bundle.js",
    ]) {
      assert.equal(regex.test(shouldExclude), false, `matcher must exclude ${shouldExclude}`);
    }
  } finally {
    if (previousNodeEnv === undefined) delete envRecord.NODE_ENV;
    else envRecord.NODE_ENV = previousNodeEnv;
  }
});
