import type { BackendRole } from "../../lib/api/identity";
import { roleHome, type User } from "./model";

export const BFF_SESSION_COOKIE_PATTERN = /^[\w-]{43}$/;
const MAX_NEXT_PATH_LENGTH = 2048;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const ENCODED_UNSAFE_PATH_PATTERN = /%(?:2e|2f|5c|00|0a|0d)/i;

export type RouteAccess =
  | Readonly<{
      kind: "protected";
      requiredRole: BackendRole | null;
      omitNext: boolean;
    }>
  | Readonly<{ kind: "public-auth" }>
  | Readonly<{ kind: "public-discovery" }>
  | Readonly<{ kind: "bypass" }>
  | Readonly<{ kind: "public-other" }>;

export type SessionGuardStatus =
  | "pending"
  | "anonymous"
  | "authenticated"
  | "error";

export type SessionGuardInput = Readonly<{
  pathname: string;
  status: SessionGuardStatus;
  user: Pick<User, "role"> | null;
  hasPendingLogout: boolean;
  manualLogout: boolean;
}>;

export type SessionGuardDecision =
  | Readonly<{ mode: "allow" }>
  | Readonly<{ mode: "pending" }>
  | Readonly<{ mode: "logging-out" }>
  | Readonly<{ mode: "redirect-login"; omitNext: boolean }>
  | Readonly<{ mode: "revalidate-error-hidden"; pendingLogout: boolean }>
  | Readonly<{ mode: "error-no-session"; pendingLogout: boolean }>
  | Readonly<{ mode: "forbidden"; homeHref: string }>;

/** Mirrors src/lib/server/bff/handler.ts cookie naming (prod vs non-prod). */
export function bffSessionCookieName(
  nodeEnv: string | undefined = process.env.NODE_ENV,
): "__Host-pawflow-session" | "pawflow-session" {
  return nodeEnv === "production"
    ? "__Host-pawflow-session"
    : "pawflow-session";
}

export function hasValidBffSessionCookieValue(
  value: string | null | undefined,
): boolean {
  return typeof value === "string" && BFF_SESSION_COOKIE_PATTERN.test(value);
}

/**
 * Authoritative frontend route access policy across 100% of app routes.
 * Frontend guards only control navigation UX; backend RBAC remains authoritative.
 */
export function classifyRouteAccess(pathname: string): RouteAccess {
  if (!pathname || !pathname.startsWith("/")) {
    return { kind: "public-other" };
  }
  if (/^\/(api|_next)(\/|$)/.test(pathname) || pathname === "/favicon.ico") {
    return { kind: "bypass" };
  }
  if (pathname === "/") {
    return { kind: "public-other" };
  }
  if (/^\/(account|bookings|notifications)(\/|$)/.test(pathname)) {
    return { kind: "protected", requiredRole: "CUSTOMER", omitNext: false };
  }
  if (/^\/dashboard(\/|$)/.test(pathname)) {
    return {
      kind: "protected",
      requiredRole: "PROVIDER_OWNER",
      omitNext: false,
    };
  }
  if (/^\/staff(\/|$)/.test(pathname)) {
    return {
      kind: "protected",
      requiredRole: "PROVIDER_STAFF",
      omitNext: false,
    };
  }
  if (/^\/admin(\/|$)/.test(pathname)) {
    return { kind: "protected", requiredRole: "ADMIN", omitNext: false };
  }
  if (/^\/security(\/|$)/.test(pathname)) {
    return { kind: "protected", requiredRole: null, omitNext: false };
  }
  if (
    /^\/(login|register|forgot-password|reset-password|verify-email)(\/|$)/.test(
      pathname,
    )
  ) {
    return { kind: "public-auth" };
  }
  if (
    /^\/discover(\/|$)/.test(pathname) ||
    /^\/providers\/[^/]+(\/|$)/.test(pathname)
  ) {
    return { kind: "public-discovery" };
  }
  return { kind: "public-other" };
}

export function isProtectedPath(pathname: string): boolean {
  return classifyRouteAccess(pathname).kind === "protected";
}

/**
 * Pure smart-root `/` dispatcher destination by authenticated role:
 * - Guest (`null`) or `CUSTOMER` -> `/discover` (public storefront).
 * - `PROVIDER_OWNER` -> `/dashboard`.
 * - `PROVIDER_STAFF` -> `/staff/bookings`.
 * - `ADMIN` -> `/admin`.
 */
export function resolveRootDestination(role: BackendRole | null): string {
  if (role === "PROVIDER_OWNER") return "/dashboard";
  if (role === "PROVIDER_STAFF") return "/staff/bookings";
  if (role === "ADMIN") return "/admin";
  return "/discover";
}

/**
 * Sanitizes `?next=` against Open-Redirect (CWE-601), path traversal, control
 * chars, auth redirect loops, API/internal routes, and unknown destinations.
 */
export function sanitizeNextPath(
  raw: string | null | undefined,
): string | null {
  if (
    typeof raw !== "string" ||
    raw.length === 0 ||
    raw.length > MAX_NEXT_PATH_LENGTH
  ) {
    return null;
  }
  if (
    raw !== raw.trim() ||
    CONTROL_CHAR_PATTERN.test(raw) ||
    raw.includes("\\") ||
    raw.includes("#")
  ) {
    return null;
  }
  if (!raw.startsWith("/") || raw.startsWith("//")) {
    return null;
  }

  const queryIndex = raw.indexOf("?");
  const rawPathname = queryIndex === -1 ? raw : raw.slice(0, queryIndex);
  if (
    rawPathname.includes("//") ||
    ENCODED_UNSAFE_PATH_PATTERN.test(rawPathname)
  ) {
    return null;
  }
  const segments = rawPathname.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return null;
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  if (
    CONTROL_CHAR_PATTERN.test(decodedPathname) ||
    decodedPathname.includes("\\") ||
    decodedPathname.includes("//") ||
    decodedPathname
      .split("/")
      .some((segment) => segment === "." || segment === "..")
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw, "https://pawflow.invalid");
  } catch {
    return null;
  }
  if (
    parsed.origin !== "https://pawflow.invalid" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.hash !== "" ||
    parsed.pathname !== rawPathname
  ) {
    return null;
  }

  const access = classifyRouteAccess(parsed.pathname);
  if (access.kind === "protected") {
    if (access.omitNext) return null;
    return `${parsed.pathname}${parsed.search}`;
  }
  if (access.kind === "public-discovery") {
    return `${parsed.pathname}${parsed.search}`;
  }
  return null;
}

export function buildLoginRedirectUrl(
  pathname: string,
  search = "",
  options?: { omitNext?: boolean },
): string {
  if (options?.omitNext) return "/login";
  const normalizedSearch = search
    ? search.startsWith("?")
      ? search
      : `?${search}`
    : "";
  const safeNext = sanitizeNextPath(`${pathname}${normalizedSearch}`);
  return safeNext ? `/login?next=${encodeURIComponent(safeNext)}` : "/login";
}

export function canRoleAccessPostLoginPath(
  role: BackendRole,
  pathname: string,
): boolean {
  const access = classifyRouteAccess(pathname);
  if (access.kind === "protected") {
    if (access.omitNext) return false;
    return access.requiredRole === null || access.requiredRole === role;
  }
  if (access.kind === "public-discovery") {
    return role === "CUSTOMER";
  }
  return false;
}

export function resolvePostLoginPath(
  role: BackendRole,
  rawNext: string | null | undefined,
): string {
  const safeNext = sanitizeNextPath(rawNext);
  if (!safeNext) return roleHome(role);
  const pathname = new URL(safeNext, "https://pawflow.invalid").pathname;
  return canRoleAccessPostLoginPath(role, pathname)
    ? safeNext
    : roleHome(role);
}

/**
 * Pure Layer-2 SessionProvider guard state machine:
 * - Protected + pending -> block children, wait for bootstrap.
 * - Protected + error (503) -> preserve <Activity mode="hidden"> for same-identity
 *   user (R1) or show retryable error without redirecting to /login.
 * - Protected + !user + pending logout -> wait for logout request to settle.
 * - Protected + !user -> block children and redirect to /login (omit ?next= on
 *   intentional logout or `/`).
 * - Protected + wrong role -> keep 403 screen + roleHome link, never push to /login.
 */
export function evaluateSessionGuard(
  input: SessionGuardInput,
): SessionGuardDecision {
  const route = classifyRouteAccess(input.pathname);
  if (route.kind !== "protected") {
    return { mode: "allow" };
  }
  if (input.status === "pending") {
    return { mode: "pending" };
  }
  if (input.status === "error") {
    if (!input.user) {
      return {
        mode: "error-no-session",
        pendingLogout: input.hasPendingLogout,
      };
    }
    if (route.requiredRole && input.user.role !== route.requiredRole) {
      return { mode: "forbidden", homeHref: roleHome(input.user.role) };
    }
    return {
      mode: "revalidate-error-hidden",
      pendingLogout: input.hasPendingLogout,
    };
  }
  if (!input.user) {
    if (input.hasPendingLogout) {
      return { mode: "logging-out" };
    }
    return {
      mode: "redirect-login",
      omitNext: input.manualLogout || route.omitNext,
    };
  }
  if (route.requiredRole && input.user.role !== route.requiredRole) {
    return { mode: "forbidden", homeHref: roleHome(input.user.role) };
  }
  return { mode: "allow" };
}
