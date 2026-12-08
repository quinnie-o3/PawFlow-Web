import { ApiError, throwIfCancelled } from "../../lib/api/errors";
import {
  QueryCache,
  queryFreshness,
  queryKeys,
} from "../../lib/api/queryCache";
import type { ApiResponse, RequestOptions } from "../../lib/api/transport";
import { isValidBigIntId } from "../notifications/model";
import { bffRequest, privateCache } from "../session/client";
import {
  decodePushDeviceList,
  decodeRegisterPushDeviceResponse,
  isValidRegistrationValue,
  type PushDevice,
  type RegisterPushDeviceResponse,
} from "./model";

export type PushBffRequester = (
  path: string,
  options?: RequestOptions,
  decode?: (body: unknown) => unknown,
) => Promise<ApiResponse<unknown>>;

export type PushApiDeps = Readonly<{
  request?: PushBffRequester;
  cache?: QueryCache | null;
}>;

function resolveDeps(deps?: PushApiDeps) {
  return {
    request: deps?.request ?? bffRequest,
    cache: deps?.cache === undefined ? privateCache : deps.cache,
  };
}

export async function listPushDevices(
  options: { signal?: AbortSignal } = {},
  deps?: PushApiDeps,
): Promise<PushDevice[]> {
  throwIfCancelled(options.signal);
  const { request, cache } = resolveDeps(deps);
  const ticket = cache ? cache.ticket(queryKeys.notifications.pushDevices()) : null;

  const response = await request(
    "/push-devices",
    { method: "GET", signal: options.signal },
    decodePushDeviceList,
  );
  throwIfCancelled(options.signal);
  const decoded = response.body as PushDevice[];
  if (
    cache &&
    ticket &&
    !cache.write(ticket, decoded, queryFreshness.notifications)
  ) {
    throw new DOMException("Superseded push device list", "AbortError");
  }
  return decoded;
}

export async function registerPushDevice(
  registrationValue: string,
  options: { signal?: AbortSignal } = {},
  deps?: PushApiDeps,
): Promise<RegisterPushDeviceResponse> {
  throwIfCancelled(options.signal);
  if (!isValidRegistrationValue("FID", registrationValue)) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }

  const { request, cache } = resolveDeps(deps);
  const response = await request(
    "/push-devices",
    {
      method: "POST",
      body: {
        registrationKind: "FID",
        registrationValue,
        platform: "WEB",
      },
      signal: options.signal,
    },
    decodeRegisterPushDeviceResponse,
  );
  throwIfCancelled(options.signal);
  cache?.invalidate(queryKeys.notifications.pushDevices());
  return response.body as RegisterPushDeviceResponse;
}

export async function revokePushDevice(
  id: string,
  options: { signal?: AbortSignal } = {},
  deps?: PushApiDeps,
): Promise<void> {
  throwIfCancelled(options.signal);
  if (!isValidBigIntId(id)) {
    throw new ApiError("http", 400, "INVALID_INPUT");
  }

  const { request, cache } = resolveDeps(deps);
  await request(`/push-devices/${encodeURIComponent(id)}`, {
    method: "DELETE",
    signal: options.signal,
  });
  throwIfCancelled(options.signal);
  cache?.invalidate(queryKeys.notifications.pushDevices());
}
