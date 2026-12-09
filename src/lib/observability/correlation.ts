/**
 * Bidirectional correlation ID contract matching PawFlow-API P3-BE09 (`X-Request-ID`).
 *
 * Accepted IDs must be 8-128 ASCII characters from `[A-Za-z0-9._:-]`, starting
 * with an alphanumeric character (UUIDs, ULIDs, and standard trace IDs qualify).
 */
export const REQUEST_ID_HEADER = "X-Request-ID";
export const CORRELATION_ID_HEADER = "X-Correlation-Id";

export const CORRELATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

export function acceptCorrelationId(value: unknown): string | null {
  return typeof value === "string" && CORRELATION_ID_PATTERN.test(value)
    ? value
    : null;
}

export function generateCorrelationId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID();
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
      "",
    );
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `pf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Resolves the first candidate that satisfies the P3-BE09 correlation regex,
 * or generates a fresh UUID v4 when none qualify.
 */
export function resolveCorrelationId(...candidates: readonly unknown[]): string {
  for (const candidate of candidates) {
    const accepted = acceptCorrelationId(candidate);
    if (accepted !== null) return accepted;
  }
  return generateCorrelationId();
}

export function readCorrelationIdFromHeaders(
  headers: Pick<Headers, "get"> | null | undefined,
): string | null {
  if (!headers) return null;
  return (
    acceptCorrelationId(headers.get(CORRELATION_ID_HEADER)) ??
    acceptCorrelationId(headers.get(REQUEST_ID_HEADER))
  );
}

/**
 * Deterministic fallback machine error code when upstream or validation
 * does not supply a domain-specific code.
 */
export function fallbackErrorCodeForStatus(
  status: number | null | undefined,
): string {
  if (status === 400) return "INVALID_REQUEST";
  if (status === 401) return "SESSION_ENDED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 405) return "METHOD_NOT_ALLOWED";
  if (status === 409) return "CONFLICT";
  if (status === 413) return "PAYLOAD_TOO_LARGE";
  if (status === 415) return "UNSUPPORTED_MEDIA_TYPE";
  if (status === 422) return "UNPROCESSABLE_ENTITY";
  if (status === 429) return "RATE_LIMITED";
  if (status === null || status === undefined || status >= 500) {
    return "SERVER_ERROR";
  }
  return "REQUEST_FAILED";
}
