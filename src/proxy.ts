import { NextResponse, type NextRequest } from "next/server";
import {
  bffSessionCookieName,
  buildLoginRedirectUrl,
  classifyRouteAccess,
  hasValidBffSessionCookieValue,
} from "./features/session/routeAccess";
import {
  buildDocumentSecurityHeaders,
  CSP_NONCE_HEADER,
  generateCspNonce,
  isHttpsRequest,
} from "./lib/security/headers";

const REDIRECT_CACHE_CONTROL = "private, no-store, max-age=0";

function applySecurityHeaders(
  response: NextResponse,
  nonce: string,
  securityHeaders: Readonly<Record<string, string>>,
): NextResponse {
  response.headers.set(CSP_NONCE_HEADER, nonce);
  for (const [key, value] of Object.entries(securityHeaders)) {
    response.headers.set(key, value);
  }
  return response;
}

/**
 * Layer-1 optimistic server gate + dynamic per-request Nonce CSP (Next.js 16 proxy):
 * 1. Generates a cryptographic per-request CSP nonce and attaches `x-nonce` +
 *    `Content-Security-Policy` to both forwarded requestHeaders (so Next.js 16
 *    stamps hydration `<script>` tags with the nonce) and response headers.
 * 2. Redirects unauthenticated requests to protected routes without a well-formed
 *    BFF session cookie straight to /login before private layouts render.
 *    Requests carrying a cookie proceed to Layer-2 (SessionProvider + BFF /session).
 */
export function proxy(request: NextRequest): NextResponse {
  const nonce = generateCspNonce();
  const isProd = process.env.NODE_ENV === "production";
  const isHttps = isHttpsRequest(request);
  const securityHeaders = buildDocumentSecurityHeaders({
    nonce,
    isProd,
    isHttps,
    apiUrl: process.env.NEXT_PUBLIC_API_URL,
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(CSP_NONCE_HEADER, nonce);
  requestHeaders.set(
    "Content-Security-Policy",
    securityHeaders["Content-Security-Policy"],
  );

  const { pathname, search } = request.nextUrl;
  const route = classifyRouteAccess(pathname);
  if (route.kind !== "protected") {
    return applySecurityHeaders(
      NextResponse.next({ request: { headers: requestHeaders } }),
      nonce,
      securityHeaders,
    );
  }

  const rawCookie = request.cookies.get(bffSessionCookieName())?.value;
  if (hasValidBffSessionCookieValue(rawCookie)) {
    return applySecurityHeaders(
      NextResponse.next({ request: { headers: requestHeaders } }),
      nonce,
      securityHeaders,
    );
  }

  const target = buildLoginRedirectUrl(pathname, search, {
    omitNext: route.omitNext,
  });
  const response = NextResponse.redirect(new URL(target, request.url), 307);
  response.headers.set("Cache-Control", REDIRECT_CACHE_CONTROL);
  response.headers.set("Vary", "Cookie");
  return applySecurityHeaders(response, nonce, securityHeaders);
}

export const config = {
  matcher: [
    "/((?!api(?:/|$)|_next/static|_next/image|favicon\\.ico$|firebase-messaging-sw\\.js$|.*\\.(?:png|jpg|jpeg|gif|svg|webp|avif|ico|css|js|map|woff2?)$).*)",
  ],
};
