import { apiBaseUrl, apiUrl } from "./config";
import { ApiError, isRequestCancelled, normalizeApiMessage, parseRetryAfterSeconds, throwIfCancelled } from "./errors";
import {
  acceptCorrelationId,
  readCorrelationIdFromHeaders,
  REQUEST_ID_HEADER,
  resolveCorrelationId,
} from "../observability/correlation";

export type ApiFetch = (input: string, init: RequestInit) => Promise<Response>;
export type ApiResponse<T> = { status: number; body: T | null; headers: Headers };
export type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown; signal?: AbortSignal; headers?: Record<string, string>; credentials?: RequestCredentials;
};
type Decoder<T> = (body: unknown) => T;

function findHeaderIgnoreCase(
  headers: Record<string, string> | undefined,
  targetLower: string,
): string | undefined {
  if (!headers) return undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === targetLower) return value;
  }
  return undefined;
}

/** No retries, refresh, token storage, or implicit credentials. Callers own policy. */
export function createApiClient(config: { apiUrl?: string; fetchImpl?: ApiFetch } = {}) {
  async function request<T>(path: string, options: RequestOptions & { decode: Decoder<T> }): Promise<ApiResponse<T>>;
  async function request(path: string, options?: RequestOptions): Promise<ApiResponse<unknown>>;
  async function request(path: string, options: RequestOptions & { decode?: Decoder<unknown> } = {}): Promise<ApiResponse<unknown>> {
    throwIfCancelled(options.signal);
    const url = apiUrl(apiBaseUrl(config.apiUrl), path);
    const callerRequestId = findHeaderIgnoreCase(options.headers, "x-request-id");
    const callerCorrelationId = findHeaderIgnoreCase(options.headers, "x-correlation-id");
    const requestId = resolveCorrelationId(callerRequestId, callerCorrelationId);
    const requestHeaders: Record<string, string> = {
      Accept: "application/json",
      ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...options.headers,
    };
    if (!callerRequestId) {
      requestHeaders[REQUEST_ID_HEADER] = requestId;
    }

    let response: Response;
    try {
      response = await (config.fetchImpl ?? fetch)(url, {
        method: options.method ?? "GET", signal: options.signal, credentials: options.credentials,
        cache: "no-store",
        headers: requestHeaders,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
    } catch (error) {
      throwIfCancelled(options.signal);
      if (isRequestCancelled(error)) throw error;
      throw new ApiError("network", null, null, null, null, requestId);
    }
    throwIfCancelled(options.signal);
    const headerCorrelationId = readCorrelationIdFromHeaders(response.headers);
    let text: string;
    try { text = response.status === 204 || response.status === 205 ? "" : await response.text(); }
    catch (error) {
      throwIfCancelled(options.signal);
      if (isRequestCancelled(error)) throw error;
      throw new ApiError("network", response.status, null, null, null, headerCorrelationId ?? requestId);
    }
    throwIfCancelled(options.signal);
    let body: unknown = null;
    let invalidJson = false;
    if (text.trim()) {
      try { body = JSON.parse(text); } catch { invalidJson = true; }
    }
    const record = body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
    const correlationId =
      headerCorrelationId ??
      acceptCorrelationId(record.correlationId) ??
      requestId;
    if (!response.ok) {
      throw new ApiError(
        "http",
        response.status,
        typeof record.code === "string" ? record.code : null,
        normalizeApiMessage(record.message),
        parseRetryAfterSeconds(response.headers.get("Retry-After"), record.retryAfterSeconds),
        correlationId,
      );
    }
    if (invalidJson) throw new ApiError("invalid-response", response.status, null, null, null, correlationId);
    if (options.decode) {
      try { body = options.decode(body); } catch { throw new ApiError("invalid-response", response.status, null, null, null, correlationId); }
    }
    return { status: response.status, body, headers: response.headers };
  }
  return { request };
}
