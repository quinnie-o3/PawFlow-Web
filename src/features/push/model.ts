import { ApiError } from "../../lib/api/errors";
import { isValidBigIntId } from "../notifications/model";

export const PUSH_PLATFORMS = ["WEB", "ANDROID", "IOS"] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

export const REGISTRATION_KINDS = ["FID", "FCM_TOKEN"] as const;
export type RegistrationKind = (typeof REGISTRATION_KINDS)[number];

export const REGISTRATION_RESULTS = [
  "CREATED",
  "REFRESHED",
  "ROTATED",
  "TRANSFERRED",
] as const;
export type RegistrationResult = (typeof REGISTRATION_RESULTS)[number];

export const FID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
export const FCM_TOKEN_PATTERN = /^[A-Za-z0-9_:-]{64,4096}$/;
export const GENERATED_FID_PATTERN = /^[c-f][A-Za-z0-9_-]{21}$/;

const PLATFORM_SET = new Set<string>(PUSH_PLATFORMS);
const KIND_SET = new Set<string>(REGISTRATION_KINDS);
const RESULT_SET = new Set<string>(REGISTRATION_RESULTS);

export type PushDevice = Readonly<{
  id: string;
  platform: PushPlatform;
  registrationKind: RegistrationKind;
  current: boolean;
  stale: boolean;
  registeredAt: string;
  lastSeenAt: string;
}>;

export type RegisterPushDeviceInput = Readonly<{
  registrationKind: RegistrationKind;
  registrationValue: string;
  platform: PushPlatform;
}>;

export type RegisterPushDeviceResponse = Readonly<{
  result: RegistrationResult;
  device: PushDevice;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isIsoDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Number.isFinite(Date.parse(value))
  );
}

export function isValidRegistrationValue(
  kind: RegistrationKind,
  value: unknown,
): value is string {
  if (typeof value !== "string") return false;
  return kind === "FID"
    ? FID_PATTERN.test(value)
    : FCM_TOKEN_PATTERN.test(value);
}

export function decodePushDevice(raw: unknown): PushDevice {
  if (!isRecord(raw)) throw new Error("Invalid push device payload");
  const {
    id,
    platform,
    registrationKind,
    current,
    stale,
    registeredAt,
    lastSeenAt,
  } = raw;

  if (
    !isValidBigIntId(id) ||
    typeof platform !== "string" ||
    !PLATFORM_SET.has(platform) ||
    typeof registrationKind !== "string" ||
    !KIND_SET.has(registrationKind) ||
    typeof current !== "boolean" ||
    typeof stale !== "boolean" ||
    !isIsoDate(registeredAt) ||
    !isIsoDate(lastSeenAt)
  ) {
    throw new Error("Invalid push device fields");
  }

  return {
    id,
    platform: platform as PushPlatform,
    registrationKind: registrationKind as RegistrationKind,
    current,
    stale,
    registeredAt,
    lastSeenAt,
  };
}

export function decodePushDeviceList(raw: unknown): PushDevice[] {
  if (!Array.isArray(raw)) throw new Error("Invalid push device list");
  return raw.map(decodePushDevice);
}

export function decodeRegisterPushDeviceResponse(
  raw: unknown,
): RegisterPushDeviceResponse {
  if (!isRecord(raw)) throw new Error("Invalid register push device payload");
  if (typeof raw.result !== "string" || !RESULT_SET.has(raw.result)) {
    throw new Error("Invalid register push device result");
  }
  return {
    result: raw.result as RegistrationResult,
    device: decodePushDevice(raw.device),
  };
}

export function isRegistrationTransferredError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === "REGISTRATION_TRANSFERRED"
  );
}
