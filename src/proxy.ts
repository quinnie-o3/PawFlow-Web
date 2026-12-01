import { NextResponse, type NextRequest } from "next/server";
import {
  bffSessionCookieName,
  buildLoginRedirectUrl,
  classifyRouteAccess,
  hasValidBffSessionCookieValue,
} from "./features/session/routeAccess";

const REDIRECT_CACHE_CONTROL = "private, no-store, max-age=0";

/**
 * Layer-1 optimistic server gate (Next.js 16 proxy convention):
 * Redirects unauthenticated requests without a well-formed BFF session cookie
 * straight to /login before private layouts render. Requests carrying a cookie
 * proceed to Layer-2 (SessionProvider + BFF /session) for authoritative DB/role
 * verification and 503 resilience.
 */
export function proxy(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const route = classifyRouteAccess(pathname);
  if (route.kind !== "protected") {
    return NextResponse.next();
  }

  const rawCookie = request.cookies.get(bffSessionCookieName())?.value;
  if (hasValidBffSessionCookieValue(rawCookie)) {
    return NextResponse.next();
  }

  const target = buildLoginRedirectUrl(pathname, search, {
    omitNext: route.omitNext,
  });
  const response = NextResponse.redirect(new URL(target, request.url), 307);
  response.headers.set("Cache-Control", REDIRECT_CACHE_CONTROL);
  response.headers.set("Vary", "Cookie");
  return response;
}

export const config = {
  matcher: [
    "/",
    "/dashboard",
    "/dashboard/:path*",
    "/staff",
    "/staff/:path*",
    "/admin",
    "/admin/:path*",
    "/account",
    "/account/:path*",
    "/bookings",
    "/bookings/:path*",
    "/notifications",
    "/notifications/:path*",
    "/security",
    "/security/:path*",
  ],
};
