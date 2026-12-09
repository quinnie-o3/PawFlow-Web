import { throwIfCancelled } from "../../lib/api/errors";
import { getPushConfig, type FirebaseWebPushConfig, type PushEnvSource } from "./config";
import { FID_PATTERN } from "./model";

export const PUSH_SW_SCRIPT_URL = "/firebase-messaging-sw.js";
export const PUSH_INSTALLATION_STORAGE_KEY = "pawflow.push.installation.v1";

const FIREBASE_INSTALLATIONS_BASE =
  "https://firebaseinstallations.googleapis.com/v1";
const FCM_REGISTRATIONS_BASE = "https://fcmregistrations.googleapis.com/v1";
const REST_TIMEOUT_MS = 10_000;
const DELETE_TIMEOUT_MS = 3_000;
const AUTH_REFRESH_MARGIN_MS = 60_000;

export type BrowserPushCapability =
  | Readonly<{ supported: true; permission: NotificationPermission }>
  | Readonly<{
      supported: false;
      reason: "ssr" | "insecure-context" | "missing-apis";
    }>;

export type StoredPushInstallation = Readonly<{
  projectId: string;
  appId: string;
  fid: string;
  authToken: string | null;
  authTokenExpiresAt: number | null;
  refreshToken: string | null;
  subscriptionEndpoint: string | null;
  updatedAt: string;
}>;

export type PushTransportDeps = Readonly<{
  fetchImpl?: typeof fetch;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  serviceWorker?: Pick<
    ServiceWorkerContainer,
    "register" | "getRegistration" | "ready"
  > | null;
  now?: () => number;
  randomFill?: (bytes: Uint8Array) => Uint8Array;
  env?: PushEnvSource;
}>;

export class PushTransportError extends Error {
  constructor(
    readonly code:
      | "UNSUPPORTED"
      | "SERVICE_WORKER_FAILED"
      | "PUSH_SUBSCRIBE_FAILED"
      | "FIS_FAILED"
      | "FCM_REGISTRATION_FAILED",
    message: string,
  ) {
    super(message);
    this.name = "PushTransportError";
  }
}

type FisRamCredentials = Readonly<{
  authToken: string | null;
  authTokenExpiresAt: number | null;
  refreshToken: string | null;
}>;

type PersistedPushInstallationMetadata = Readonly<{
  projectId: string;
  appId: string;
  fid: string;
  subscriptionEndpoint: string | null;
  updatedAt: string;
}>;

let memoryInstallation: StoredPushInstallation | null = null;
const ramCredentialsByKey = new Map<string, FisRamCredentials>();

function installationRamKey(projectId: string, appId: string, fid: string): string {
  return `${projectId}:${appId}:${fid}`;
}

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      BASE64URL_ALPHABET[(n >> 18) & 63] +
      BASE64URL_ALPHABET[(n >> 12) & 63] +
      BASE64URL_ALPHABET[(n >> 6) & 63] +
      BASE64URL_ALPHABET[n & 63];
  }
  const remaining = bytes.length - i;
  if (remaining === 1) {
    const n = bytes[i] << 16;
    out +=
      BASE64URL_ALPHABET[(n >> 18) & 63] + BASE64URL_ALPHABET[(n >> 12) & 63];
  } else if (remaining === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out +=
      BASE64URL_ALPHABET[(n >> 18) & 63] +
      BASE64URL_ALPHABET[(n >> 12) & 63] +
      BASE64URL_ALPHABET[(n >> 6) & 63];
  }
  return out;
}

export function base64UrlToUint8Array(input: string): Uint8Array<ArrayBuffer> {
  const cleaned = input.trim().replace(/=+$/, "");
  const padded = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const full = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  const raw =
    typeof atob === "function"
      ? atob(full)
      : Buffer.from(full, "base64").toString("binary");
  const buffer = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

/**
 * Generates a Firebase Installations v1 compatible 22-character base64url FID:
 * 17 random bytes with the top 4 bits of byte 0 set to 0111 (0x70), yielding
 * /^[c-f][A-Za-z0-9_-]{21}$/ (matches BE FID regex /^[A-Za-z0-9_-]{16,64}$/).
 */
export function generateFirebaseInstallationId(
  randomFill?: (bytes: Uint8Array) => Uint8Array,
): string {
  const bytes = new Uint8Array(17);
  if (randomFill) {
    randomFill(bytes);
  } else if (
    typeof crypto !== "undefined" &&
    typeof crypto.getRandomValues === "function"
  ) {
    crypto.getRandomValues(bytes);
  } else {
    throw new PushTransportError(
      "UNSUPPORTED",
      "Secure random generator unavailable",
    );
  }
  bytes[0] = 0x70 + (bytes[0] % 0x10);
  return bytesToBase64Url(bytes).slice(0, 22);
}

export function parseExpiresInMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^(\d+(?:\.\d+)?)s$/.exec(value.trim());
  if (!match) return null;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.floor(seconds * 1000);
}

export function detectBrowserPushCapability(): BrowserPushCapability {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return { supported: false, reason: "ssr" };
  }
  if (!window.isSecureContext) {
    return { supported: false, reason: "insecure-context" };
  }
  if (
    !("Notification" in window) ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    typeof crypto === "undefined" ||
    typeof crypto.getRandomValues !== "function"
  ) {
    return { supported: false, reason: "missing-apis" };
  }
  return {
    supported: true,
    permission: window.Notification.permission,
  };
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermission> {
  const capability = detectBrowserPushCapability();
  if (!capability.supported) return "denied";
  if (capability.permission === "granted" || capability.permission === "denied") {
    return capability.permission;
  }
  try {
    return await window.Notification.requestPermission();
  } catch {
    return window.Notification.permission;
  }
}

function resolveStorage(
  deps?: PushTransportDeps,
): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  if (deps && "storage" in deps) return deps.storage ?? null;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function resolveServiceWorker(
  deps?: PushTransportDeps,
): Pick<ServiceWorkerContainer, "register" | "getRegistration" | "ready"> | null {
  if (deps && "serviceWorker" in deps) return deps.serviceWorker ?? null;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }
  return navigator.serviceWorker;
}

function parseStoredInstallation(raw: string | null): StoredPushInstallation | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.projectId !== "string" ||
      typeof parsed.appId !== "string" ||
      typeof parsed.fid !== "string" ||
      !FID_PATTERN.test(parsed.fid)
    ) {
      return null;
    }
    const ramKey = installationRamKey(parsed.projectId, parsed.appId, parsed.fid);
    const ramCreds = ramCredentialsByKey.get(ramKey);
    return {
      projectId: parsed.projectId,
      appId: parsed.appId,
      fid: parsed.fid,
      // FIS authToken and refreshToken live in RAM only — never read from localStorage.
      authToken: ramCreds?.authToken ?? null,
      authTokenExpiresAt: ramCreds?.authTokenExpiresAt ?? null,
      refreshToken: ramCreds?.refreshToken ?? null,
      subscriptionEndpoint:
        typeof parsed.subscriptionEndpoint === "string"
          ? parsed.subscriptionEndpoint
          : null,
      updatedAt:
        typeof parsed.updatedAt === "string"
          ? parsed.updatedAt
          : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function readStoredInstallation(
  deps?: PushTransportDeps,
): StoredPushInstallation | null {
  const storage = resolveStorage(deps);
  if (storage) {
    try {
      const fromStorage = parseStoredInstallation(
        storage.getItem(PUSH_INSTALLATION_STORAGE_KEY),
      );
      if (fromStorage) {
        memoryInstallation = fromStorage;
        return fromStorage;
      }
      memoryInstallation = null;
      return null;
    } catch {
      /* Fallback to in-memory copy when storage read fails. */
    }
  }
  return memoryInstallation;
}

export function writeStoredInstallation(
  value: StoredPushInstallation,
  deps?: PushTransportDeps,
): void {
  memoryInstallation = value;
  const ramKey = installationRamKey(value.projectId, value.appId, value.fid);
  if (value.authToken || value.refreshToken || value.authTokenExpiresAt !== null) {
    ramCredentialsByKey.set(ramKey, {
      authToken: value.authToken,
      authTokenExpiresAt: value.authTokenExpiresAt,
      refreshToken: value.refreshToken,
    });
  } else {
    ramCredentialsByKey.delete(ramKey);
  }
  const storage = resolveStorage(deps);
  if (!storage) return;
  const nonSecretMetadata: PersistedPushInstallationMetadata = {
    projectId: value.projectId,
    appId: value.appId,
    fid: value.fid,
    subscriptionEndpoint: value.subscriptionEndpoint,
    updatedAt: value.updatedAt,
  };
  try {
    storage.setItem(
      PUSH_INSTALLATION_STORAGE_KEY,
      JSON.stringify(nonSecretMetadata),
    );
  } catch {
    /* In-memory copy remains available when storage quota is unavailable. */
  }
}

export function clearStoredInstallation(deps?: PushTransportDeps): void {
  memoryInstallation = null;
  ramCredentialsByKey.clear();
  const storage = resolveStorage(deps);
  if (!storage) return;
  try {
    storage.removeItem(PUSH_INSTALLATION_STORAGE_KEY);
  } catch {
    /* Ignore restricted storage errors. */
  }
}

function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function waitForActiveServiceWorker(
  registration: ServiceWorkerRegistration,
  swContainer: Pick<ServiceWorkerContainer, "ready">,
  signal?: AbortSignal,
): Promise<ServiceWorkerRegistration> {
  if (registration.active) return registration;
  throwIfCancelled(signal);

  const timeoutMs = 5_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const readyPromise = swContainer.ready.then((readyReg) => readyReg);
    const worker = registration.installing ?? registration.waiting;
    const statePromise = worker
      ? new Promise<ServiceWorkerRegistration>((resolve) => {
          const onStateChange = () => {
            if (worker.state === "activated" || registration.active) {
              worker.removeEventListener("statechange", onStateChange);
              resolve(registration);
            }
          };
          worker.addEventListener("statechange", onStateChange);
        })
      : readyPromise;

    const timeoutPromise = new Promise<ServiceWorkerRegistration>((resolve) => {
      timer = setTimeout(() => resolve(registration), timeoutMs);
    });

    const result = await Promise.race([
      readyPromise,
      statePromise,
      timeoutPromise,
    ]);
    throwIfCancelled(signal);
    return result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function registerPushServiceWorker(
  options: { signal?: AbortSignal } = {},
  deps?: PushTransportDeps,
): Promise<ServiceWorkerRegistration> {
  throwIfCancelled(options.signal);
  const sw = resolveServiceWorker(deps);
  if (!sw) {
    throw new PushTransportError("UNSUPPORTED", "Service Worker unavailable");
  }
  try {
    const registration = await sw.register(PUSH_SW_SCRIPT_URL, {
      scope: "/",
      updateViaCache: "none",
    });
    throwIfCancelled(options.signal);
    return await waitForActiveServiceWorker(registration, sw, options.signal);
  } catch (error) {
    throwIfCancelled(options.signal);
    if (error instanceof PushTransportError) throw error;
    throw new PushTransportError(
      "SERVICE_WORKER_FAILED",
      "Could not register push service worker",
    );
  }
}

export async function updatePushServiceWorker(
  deps?: PushTransportDeps,
): Promise<ServiceWorkerRegistration | null> {
  const sw = resolveServiceWorker(deps);
  if (!sw) return null;
  try {
    const registration =
      (await sw.getRegistration(PUSH_SW_SCRIPT_URL)) ??
      (await sw.getRegistration("/"));
    if (!registration) return null;
    try {
      await registration.update();
    } catch {
      /* Transient SW update checks must never break active push state. */
    }
    return registration;
  } catch {
    return null;
  }
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      ...init,
      cache: "no-store",
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    if (text.trim()) {
      const raw = JSON.parse(text);
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>;
      }
    }
    return { status: response.status, body: parsed };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function createOrReuseFirebaseInstallation(
  firebase: FirebaseWebPushConfig,
  existing: StoredPushInstallation | null,
  signal: AbortSignal | undefined,
  deps?: PushTransportDeps,
): Promise<{
  fid: string;
  authToken: string;
  authTokenExpiresAt: number;
  refreshToken: string | null;
  reused: boolean;
}> {
  const now = deps?.now ? deps.now() : Date.now();
  if (
    existing &&
    existing.projectId === firebase.projectId &&
    existing.appId === firebase.appId &&
    existing.authToken &&
    existing.authTokenExpiresAt !== null &&
    existing.authTokenExpiresAt > now + AUTH_REFRESH_MARGIN_MS
  ) {
    return {
      fid: existing.fid,
      authToken: existing.authToken,
      authTokenExpiresAt: existing.authTokenExpiresAt,
      refreshToken: existing.refreshToken,
      reused: true,
    };
  }

  const candidateFid =
    existing &&
    existing.projectId === firebase.projectId &&
    existing.appId === firebase.appId
      ? existing.fid
      : generateFirebaseInstallationId(deps?.randomFill);

  const fetchImpl = deps?.fetchImpl ?? fetch;
  const url = `${FIREBASE_INSTALLATIONS_BASE}/projects/${encodeURIComponent(firebase.projectId)}/installations`;
  let res: { status: number; body: Record<string, unknown> };
  try {
    res = await fetchJsonWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "x-goog-api-key": firebase.apiKey,
        },
        body: JSON.stringify({
          fid: candidateFid,
          appId: firebase.appId,
          authVersion: "FIS_v2",
          sdkVersion: "w:pawflow-webpush-1",
        }),
      },
      REST_TIMEOUT_MS,
      signal,
      fetchImpl,
    );
  } catch (error) {
    throwIfCancelled(signal);
    throw new PushTransportError(
      "FIS_FAILED",
      error instanceof Error ? error.message : "Firebase installation failed",
    );
  }

  if (res.status < 200 || res.status >= 300) {
    throw new PushTransportError(
      "FIS_FAILED",
      `Firebase installation HTTP ${res.status}`,
    );
  }

  const returnedFid =
    typeof res.body.fid === "string" && FID_PATTERN.test(res.body.fid)
      ? res.body.fid
      : candidateFid;
  const authTokenObj =
    res.body.authToken && typeof res.body.authToken === "object"
      ? (res.body.authToken as Record<string, unknown>)
      : null;
  const authToken =
    authTokenObj && typeof authTokenObj.token === "string" && authTokenObj.token
      ? authTokenObj.token
      : null;
  if (!authToken) {
    throw new PushTransportError(
      "FIS_FAILED",
      "Firebase installation response missing auth token",
    );
  }
  const expiresInMs =
    parseExpiresInMs(authTokenObj?.expiresIn) ?? 7 * 86_400_000;
  const refreshToken =
    typeof res.body.refreshToken === "string" && res.body.refreshToken
      ? res.body.refreshToken
      : null;

  return {
    fid: returnedFid,
    authToken,
    authTokenExpiresAt: now + expiresInMs,
    refreshToken,
    reused: false,
  };
}

function extractSubscriptionKeys(subscription: PushSubscription): {
  endpoint: string;
  p256dh: string;
  auth: string;
} {
  const json = subscription.toJSON();
  const endpoint =
    typeof json.endpoint === "string" && json.endpoint
      ? json.endpoint
      : subscription.endpoint;
  const p256dh = json.keys?.p256dh ?? "";
  const auth = json.keys?.auth ?? "";
  if (!endpoint || !p256dh || !auth) {
    throw new PushTransportError(
      "PUSH_SUBSCRIBE_FAILED",
      "PushSubscription missing endpoint or encryption keys",
    );
  }
  return { endpoint, p256dh, auth };
}

async function ensurePushSubscription(
  registration: ServiceWorkerRegistration,
  vapidKey: string,
  signal?: AbortSignal,
): Promise<{ endpoint: string; p256dh: string; auth: string }> {
  throwIfCancelled(signal);
  if (!registration.pushManager) {
    throw new PushTransportError("UNSUPPORTED", "PushManager unavailable");
  }
  const applicationServerKey = base64UrlToUint8Array(vapidKey);
  try {
    let subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      const existingKey = subscription.options?.applicationServerKey;
      if (
        existingKey &&
        !uint8ArraysEqual(new Uint8Array(existingKey), applicationServerKey)
      ) {
        await subscription.unsubscribe();
        subscription = null;
      }
    }
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }
    throwIfCancelled(signal);
    return extractSubscriptionKeys(subscription);
  } catch (error) {
    throwIfCancelled(signal);
    if (error instanceof PushTransportError) throw error;
    throw new PushTransportError(
      "PUSH_SUBSCRIBE_FAILED",
      "Failed to subscribe with PushManager",
    );
  }
}

async function bindFcmWebRegistration(
  firebase: FirebaseWebPushConfig,
  authToken: string,
  subscription: { endpoint: string; p256dh: string; auth: string },
  signal: AbortSignal | undefined,
  deps?: PushTransportDeps,
): Promise<void> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const url = `${FCM_REGISTRATIONS_BASE}/projects/${encodeURIComponent(firebase.projectId)}/registrations`;
  let res: { status: number; body: Record<string, unknown> };
  try {
    res = await fetchJsonWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "x-goog-api-key": firebase.apiKey,
          "x-goog-firebase-installations-auth": authToken,
        },
        body: JSON.stringify({
          web: {
            endpoint: subscription.endpoint,
            auth: subscription.auth,
            p256dh: subscription.p256dh,
            applicationPubKey: firebase.vapidKey,
          },
        }),
      },
      REST_TIMEOUT_MS,
      signal,
      fetchImpl,
    );
  } catch (error) {
    throwIfCancelled(signal);
    throw new PushTransportError(
      "FCM_REGISTRATION_FAILED",
      error instanceof Error ? error.message : "FCM web registration failed",
    );
  }

  if (res.status < 200 || res.status >= 300) {
    throw new PushTransportError(
      "FCM_REGISTRATION_FAILED",
      `FCM web registration HTTP ${res.status}`,
    );
  }
}

/**
 * Registers the PawFlow Service Worker (`updateViaCache: "none"`), obtains or
 * reuses a valid Firebase Installation ID via FIS v1, binds the browser's
 * PushManager subscription via FCM Web Registration v1, and returns the FID.
 */
export async function ensureFirebaseWebPushRegistration(
  firebase: FirebaseWebPushConfig,
  options: { signal?: AbortSignal } = {},
  deps?: PushTransportDeps,
): Promise<{ fid: string; registration: ServiceWorkerRegistration }> {
  throwIfCancelled(options.signal);
  const registration = await registerPushServiceWorker(options, deps);
  try {
    await registration.update();
  } catch {
    /* Best-effort SW freshness check. */
  }
  throwIfCancelled(options.signal);

  const existing = readStoredInstallation(deps);
  const subscription = await ensurePushSubscription(
    registration,
    firebase.vapidKey,
    options.signal,
  );
  throwIfCancelled(options.signal);

  const installation = await createOrReuseFirebaseInstallation(
    firebase,
    existing,
    options.signal,
    deps,
  );
  throwIfCancelled(options.signal);

  const alreadyBound =
    installation.reused &&
    existing !== null &&
    existing.subscriptionEndpoint === subscription.endpoint;

  if (!alreadyBound) {
    await bindFcmWebRegistration(
      firebase,
      installation.authToken,
      subscription,
      options.signal,
      deps,
    );
  }

  const now = deps?.now ? deps.now() : Date.now();
  writeStoredInstallation(
    {
      projectId: firebase.projectId,
      appId: firebase.appId,
      fid: installation.fid,
      authToken: installation.authToken,
      authTokenExpiresAt: installation.authTokenExpiresAt,
      refreshToken: installation.refreshToken,
      subscriptionEndpoint: subscription.endpoint,
      updatedAt: new Date(now).toISOString(),
    },
    deps,
  );

  return { fid: installation.fid, registration };
}

/**
 * Best-effort local push teardown:
 * 1. Immediately wipes local FID installation state (sync) so logout / account
 *    switch can never leak a previous user's FID state.
 * 2. Unsubscribes the browser PushManager subscription (if any).
 * 3. Sends best-effort DELETE to Firebase Installations v1 when credentials are present.
 * Never throws so session teardown can never be blocked.
 */
export async function unregisterLocalPush(
  deps?: PushTransportDeps,
): Promise<void> {
  const stored = readStoredInstallation(deps);
  clearStoredInstallation(deps);

  const sw = resolveServiceWorker(deps);
  if (sw) {
    try {
      const registration =
        (await sw.getRegistration(PUSH_SW_SCRIPT_URL)) ??
        (await sw.getRegistration("/"));
      const subscription = await registration?.pushManager?.getSubscription();
      if (subscription) {
        await subscription.unsubscribe();
      }
    } catch {
      /* Best-effort unsubscribe only. */
    }
  }

  if (!stored || !stored.fid) return;
  const deleteAuth = stored.refreshToken ?? stored.authToken;
  if (!deleteAuth) return;

  const config = getPushConfig(deps?.env);
  if (
    config.status !== "configured" ||
    config.firebase.projectId !== stored.projectId
  ) {
    return;
  }

  const fetchImpl = deps?.fetchImpl ?? fetch;
  try {
    const url = `${FIREBASE_INSTALLATIONS_BASE}/projects/${encodeURIComponent(stored.projectId)}/installations/${encodeURIComponent(stored.fid)}`;
    await fetchJsonWithTimeout(
      url,
      {
        method: "DELETE",
        headers: {
          Accept: "application/json",
          "x-goog-api-key": config.firebase.apiKey,
          Authorization: `FIS_v2 ${deleteAuth}`,
        },
      },
      DELETE_TIMEOUT_MS,
      undefined,
      fetchImpl,
    );
  } catch {
    /* Best-effort remote installation cleanup only. */
  }
}
