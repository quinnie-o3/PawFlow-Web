import { ApiError } from "../api/errors";
import { acceptCorrelationId, resolveCorrelationId } from "./correlation";

export type SanitizedErrorReport = Readonly<{
  correlationId: string;
  digest: string | null;
  boundary: string;
  errorName: string;
  code: string | null;
  status: number | null;
  pathname: string | null;
  timestamp: string;
}>;

export type ErrorReportContext = Readonly<{
  boundary?: string;
  digest?: string | null;
  pathname?: string | null;
  correlationId?: string | null;
}>;

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const PHONE_PATTERN = /(?:\+84|0)(?:[\s.-]?\d){8,10}/g;
const SECRET_PARAM_PATTERN =
  /([?&](?:token|password|secret|key|auth|cookie|session)=)[^&#\s]+/gi;
const SAFE_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const SAFE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

/**
 * Strips emails, phone numbers, Bearer/JWT tokens, and secret query parameters
 * from arbitrary diagnostic strings.
 */
export function redactSensitiveText(input: string): string {
  return input
    .replace(BEARER_PATTERN, "Bearer [REDACTED]")
    .replace(JWT_PATTERN, "[REDACTED_JWT]")
    .replace(EMAIL_PATTERN, "[REDACTED_EMAIL]")
    .replace(PHONE_PATTERN, "[REDACTED_PHONE]")
    .replace(SECRET_PARAM_PATTERN, "$1[REDACTED]")
    .slice(0, 200);
}

export function sanitizePathname(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const withoutQuery = raw.split(/[?#]/, 1)[0]?.trim() ?? "";
  if (!withoutQuery || !withoutQuery.startsWith("/")) return null;
  return redactSensitiveText(withoutQuery).slice(0, 128);
}

function extractCorrelationIdFromError(error: unknown): string | null {
  if (error instanceof ApiError) {
    return acceptCorrelationId(error.correlationId);
  }
  if (error && typeof error === "object" && "correlationId" in error) {
    return acceptCorrelationId(
      (error as { correlationId?: unknown }).correlationId,
    );
  }
  return null;
}

function extractDigestFromError(error: unknown): string | null {
  if (error && typeof error === "object" && "digest" in error) {
    const raw = (error as { digest?: unknown }).digest;
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (/^[A-Za-z0-9._:-]{4,64}$/.test(trimmed)) return trimmed;
    }
  }
  return null;
}

function extractSafeCode(error: unknown): string | null {
  if (error && typeof error === "object" && "code" in error) {
    const raw = (error as { code?: unknown }).code;
    if (typeof raw === "string" && SAFE_CODE_PATTERN.test(raw)) {
      return raw;
    }
  }
  return null;
}

function extractSafeStatus(error: unknown): number | null {
  if (error && typeof error === "object" && "status" in error) {
    const raw = (error as { status?: unknown }).status;
    if (
      typeof raw === "number" &&
      Number.isSafeInteger(raw) &&
      raw >= 100 &&
      raw <= 599
    ) {
      return raw;
    }
  }
  return null;
}

function extractSafeName(error: unknown): string {
  if (error instanceof Error && SAFE_NAME_PATTERN.test(error.name)) {
    return error.name;
  }
  return "Error";
}

/**
 * Builds a strictly PII-free, stack-trace-free diagnostic report safe for
 * client error boundaries and structured observability sinks.
 */
export function createErrorReport(
  error: unknown,
  context: ErrorReportContext = {},
): SanitizedErrorReport {
  const digest =
    (typeof context.digest === "string" &&
    /^[A-Za-z0-9._:-]{4,64}$/.test(context.digest.trim())
      ? context.digest.trim()
      : null) ?? extractDigestFromError(error);

  const correlationId = resolveCorrelationId(
    context.correlationId,
    extractCorrelationIdFromError(error),
    digest,
  );

  const rawPathname =
    context.pathname ??
    (typeof window !== "undefined" ? window.location.pathname : null);

  return {
    correlationId,
    digest,
    boundary:
      typeof context.boundary === "string" &&
      /^[a-z0-9_-]{1,40}$/i.test(context.boundary)
        ? context.boundary
        : "unknown",
    errorName: extractSafeName(error),
    code: extractSafeCode(error),
    status: extractSafeStatus(error),
    pathname: sanitizePathname(rawPathname),
    timestamp: new Date().toISOString(),
  };
}

/**
 * Reports a sanitized client boundary failure without leaking raw stack traces,
 * PII, SQL, tokens, or query parameters.
 */
export function reportClientError(
  error: unknown,
  context: ErrorReportContext = {},
): SanitizedErrorReport {
  const report = createErrorReport(error, context);
  if (typeof window !== "undefined" && typeof console !== "undefined") {
    console.error("[PawFlow][ErrorBoundary]", JSON.stringify(report));
  }
  return report;
}
