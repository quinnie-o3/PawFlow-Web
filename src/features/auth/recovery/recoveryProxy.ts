import { apiBaseUrl, apiUrl } from "../../../lib/api/config";
import { ApiError } from "../../../lib/api/errors";
import {
  acceptCorrelationId,
  CORRELATION_ID_HEADER,
  fallbackErrorCodeForStatus,
  REQUEST_ID_HEADER,
  resolveCorrelationId,
} from "../../../lib/observability/correlation";
import { buildApiSecurityHeaders } from "../../../lib/security/headers";
import {
  trustedOrigin,
  readBody,
  clientHeaders,
} from "../../../lib/server/bff/handler";

const allowed = {
  "forgot-password": ["email", "turnstileToken"],
  "reset-password": ["token", "newPassword", "turnstileToken"],
  "verify-email": ["token"],
} as const;
type Operation = keyof typeof allowed;

function recoveryHeaders(
  correlationId: string,
  extra: Record<string, string> = {},
): Headers {
  return new Headers({
    ...buildApiSecurityHeaders(),
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    [CORRELATION_ID_HEADER]: correlationId,
    [REQUEST_ID_HEADER]: correlationId,
    ...extra,
  });
}

function recoveryErrorResponse(
  status: number,
  correlationId: string,
  options: Readonly<{
    code?: string | null;
    message?: string;
    retryAfterSeconds?: number;
    headers?: Record<string, string>;
  }> = {},
): Response {
  const code = options.code ?? fallbackErrorCodeForStatus(status);
  const message =
    options.message ??
    (status === 403
      ? "Yêu cầu bị từ chối."
      : status === 404
        ? "Không tìm thấy tài nguyên."
        : status === 429
          ? "Bạn đang thao tác quá nhanh. Vui lòng thử lại sau."
          : "Không thể hoàn tất yêu cầu.");
  return Response.json(
    {
      message,
      code,
      correlationId,
      ...(typeof options.retryAfterSeconds === "number"
        ? { retryAfterSeconds: options.retryAfterSeconds }
        : {}),
    },
    {
      status,
      headers: recoveryHeaders(correlationId, options.headers),
    },
  );
}

/** Public recovery mutations only. There is no caller-controlled upstream URL. */
export async function recoveryProxy(
  request: Request,
  operation: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  let correlationId = resolveCorrelationId(
    request.headers.get(CORRELATION_ID_HEADER),
    request.headers.get(REQUEST_ID_HEADER),
  );
  if (!Object.hasOwn(allowed, operation)) {
    return recoveryErrorResponse(404, correlationId, { code: "NOT_FOUND" });
  }
  try {
    if (!trustedOrigin(request)) {
      return recoveryErrorResponse(403, correlationId, {
        code: "CSRF_REJECTED",
      });
    }
  } catch {
    return recoveryErrorResponse(503, correlationId, { code: "SERVER_ERROR" });
  }
  let payload: unknown;
  try {
    payload = await readBody(request);
  } catch (error) {
    const status = error instanceof ApiError ? (error.status ?? 400) : 400;
    return recoveryErrorResponse(status, correlationId);
  }
  const keys = allowed[operation as Operation] as readonly string[];
  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    Object.keys(payload).some((key) => !keys.includes(key))
  ) {
    return recoveryErrorResponse(400, correlationId, {
      code: "INVALID_REQUEST",
    });
  }
  try {
    const base = apiBaseUrl(process.env.PAWFLOW_API_URL ?? "");
    if (
      process.env.NODE_ENV === "production" &&
      new URL(base).protocol !== "https:"
    )
      throw new Error("Invalid API configuration");
    const response = await fetchImpl(apiUrl(base, `/auth/${operation}`), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        [REQUEST_ID_HEADER]: correlationId,
        ...clientHeaders(request),
      },
      body: JSON.stringify(payload),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
    });
    const fromBe =
      acceptCorrelationId(response.headers.get(REQUEST_ID_HEADER)) ??
      acceptCorrelationId(response.headers.get(CORRELATION_ID_HEADER));
    if (fromBe) correlationId = fromBe;

    const retryAfter = response.headers.get("Retry-After");
    const extraHeaders: Record<string, string> = retryAfter
      ? { "Retry-After": retryAfter }
      : {};
    if (response.status === 204 || response.status === 205) {
      return new Response(null, {
        status: response.status,
        headers: recoveryHeaders(correlationId, extraHeaders),
      });
    }
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      /* Invalid backend response is handled below. */
    }
    if (
      response.ok &&
      (!data || typeof data !== "object" || Array.isArray(data))
    ) {
      return recoveryErrorResponse(502, correlationId, {
        code: "SERVER_ERROR",
        headers: extraHeaders,
      });
    }
    const source =
      data && typeof data === "object" ? (data as Record<string, unknown>) : {};
    if (!response.ok) {
      return recoveryErrorResponse(response.status, correlationId, {
        code: typeof source.code === "string" ? source.code : null,
        retryAfterSeconds:
          typeof source.retryAfterSeconds === "number"
            ? source.retryAfterSeconds
            : undefined,
        headers: extraHeaders,
      });
    }
    // Allow only sanitized public success fields; never reflect arbitrary backend fields.
    const body = {
      ...(source.message ? { message: "Yêu cầu đã được tiếp nhận." } : {}),
      ...(typeof source.code === "string" ? { code: source.code } : {}),
    };
    return Response.json(body, {
      status: response.status,
      headers: recoveryHeaders(correlationId, extraHeaders),
    });
  } catch {
    return recoveryErrorResponse(503, correlationId, { code: "SERVER_ERROR" });
  }
}
