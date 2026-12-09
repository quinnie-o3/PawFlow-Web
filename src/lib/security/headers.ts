export const CSP_NONCE_HEADER = "x-nonce";

export const PERMISSIONS_POLICY =
  "accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()";

export const API_SECURITY_CSP =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export const SW_SECURITY_CSP =
  "default-src 'none'; script-src 'self'; connect-src 'self'";

export const HSTS_HEADER_VALUE = "max-age=31536000; includeSubDomains";

const CLOUDFLARE_CHALLENGES_ORIGIN = "https://challenges.cloudflare.com";
const FIREBASE_INSTALLATIONS_ORIGIN =
  "https://firebaseinstallations.googleapis.com";
const FCM_REGISTRATIONS_ORIGIN = "https://fcmregistrations.googleapis.com";

function encodeBase64Ascii(value: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(value, "utf8").toString("base64");
  }
  if (typeof btoa === "function") {
    return btoa(value);
  }
  throw new Error("Base64 encoder unavailable");
}

/**
 * Generates a cryptographically random per-request CSP nonce (base64-encoded UUID v4).
 */
export function generateCspNonce(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return encodeBase64Ascii(cryptoObj.randomUUID());
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
      "",
    );
    return encodeBase64Ascii(hex);
  }
  throw new Error("Cryptographic random generator unavailable");
}

/**
 * Safely extracts the `scheme://host[:port]` origin from a configured API URL
 * (e.g. `NEXT_PUBLIC_API_URL`) for inclusion in `connect-src`.
 */
export function extractApiOrigin(
  rawUrl: string | null | undefined = process.env.NEXT_PUBLIC_API_URL,
): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isHttpsRequest(
  request: Readonly<{
    url: string;
    headers?: Pick<Headers, "get">;
  }>,
  options: Readonly<{
    appOrigin?: string | null;
    trustProxyHeaders?: boolean;
  }> = {},
): boolean {
  try {
    if (new URL(request.url).protocol === "https:") return true;
  } catch {
    /* Ignore malformed URL and fall through to origin checks. */
  }
  const appOrigin = options.appOrigin ?? process.env.BFF_APP_ORIGIN;
  if (typeof appOrigin === "string") {
    try {
      if (new URL(appOrigin.trim()).protocol === "https:") return true;
    } catch {
      /* Ignore invalid origin string. */
    }
  }
  const trustProxy =
    options.trustProxyHeaders ?? process.env.BFF_TRUST_PROXY_HEADERS === "true";
  if (trustProxy) {
    const forwardedProto = request.headers
      ?.get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    if (forwardedProto === "https") return true;
  }
  return false;
}

export type DocumentSecurityOptions = Readonly<{
  nonce: string;
  isProd?: boolean;
  isHttps?: boolean;
  apiUrl?: string | null;
}>;

export function buildDocumentCsp(options: DocumentSecurityOptions): string {
  const isProd = options.isProd ?? process.env.NODE_ENV === "production";
  const isHttps = options.isHttps ?? false;
  const apiOrigin = extractApiOrigin(
    options.apiUrl !== undefined
      ? options.apiUrl
      : process.env.NEXT_PUBLIC_API_URL,
  );

  const scriptSrc = [
    "'self'",
    `'nonce-${options.nonce}'`,
    ...(isProd ? [] : ["'unsafe-eval'"]),
    CLOUDFLARE_CHALLENGES_ORIGIN,
  ];

  const connectSrc = Array.from(
    new Set([
      "'self'",
      ...(apiOrigin ? [apiOrigin] : []),
      FIREBASE_INSTALLATIONS_ORIGIN,
      FCM_REGISTRATIONS_ORIGIN,
      CLOUDFLARE_CHALLENGES_ORIGIN,
    ]),
  );

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSrc.join(" ")}`,
    `frame-src ${CLOUDFLARE_CHALLENGES_ORIGIN}`,
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];

  if (isProd && isHttps) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.join("; ");
}

export function buildDocumentSecurityHeaders(
  options: DocumentSecurityOptions,
): Record<string, string> {
  const isProd = options.isProd ?? process.env.NODE_ENV === "production";
  const isHttps = options.isHttps ?? false;
  const headers: Record<string, string> = {
    "Content-Security-Policy": buildDocumentCsp(options),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": PERMISSIONS_POLICY,
    "Cross-Origin-Opener-Policy": "same-origin",
  };
  if (isProd && isHttps) {
    headers["Strict-Transport-Security"] = HSTS_HEADER_VALUE;
  }
  return headers;
}

export function buildApiSecurityHeaders(): Record<string, string> {
  return {
    "Content-Security-Policy": API_SECURITY_CSP,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": PERMISSIONS_POLICY,
    "Cross-Origin-Opener-Policy": "same-origin",
  };
}

export function buildServiceWorkerSecurityHeaders(): Record<string, string> {
  return {
    "Cache-Control": "no-cache, no-store, must-revalidate",
    "Content-Security-Policy": SW_SECURITY_CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
  };
}
