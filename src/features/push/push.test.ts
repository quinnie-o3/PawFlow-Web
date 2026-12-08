import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { ApiError } from "../../lib/api/errors";
import { QueryCache, queryKeys } from "../../lib/api/queryCache";
import { handleBff, type BffHandlerDeps } from "../../lib/server/bff/handler";
import type { Session } from "../../lib/server/bff/store";
import {
  acceptSession,
  clearClient,
  logout,
  registerLogoutCleanup,
} from "../session/client";
import type { SessionView } from "../session/model";
import { listPushDevices, registerPushDevice, revokePushDevice } from "./api";
import { getPushConfig, type FirebaseWebPushConfig } from "./config";
import {
  cleanupCurrentDeviceAfterDisable,
  reconcilePushLifecycle,
  registerCurrentBrowserPushDevice,
  revokeUserPushDevice,
} from "./manager";
import {
  decodePushDevice,
  decodePushDeviceList,
  decodeRegisterPushDeviceResponse,
  FID_PATTERN,
  GENERATED_FID_PATTERN,
  isRegistrationTransferredError,
  isValidRegistrationValue,
  type PushDevice,
} from "./model";
import {
  base64UrlToUint8Array,
  bytesToBase64Url,
  clearStoredInstallation,
  ensureFirebaseWebPushRegistration,
  generateFirebaseInstallationId,
  parseExpiresInMs,
  PUSH_INSTALLATION_STORAGE_KEY,
  PUSH_SW_SCRIPT_URL,
  readStoredInstallation,
  unregisterLocalPush,
} from "./transport";

const VALID_VAPID_KEY =
  "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";

const VALID_FIREBASE_CONFIG: FirebaseWebPushConfig = {
  apiKey: "AIzaSyTestPushKey1234567890",
  projectId: "pawflow-qa-web",
  messagingSenderId: "123456789012",
  appId: "1:123456789012:web:abcdef1234567890",
  vapidKey: VALID_VAPID_KEY,
};

const VALID_ENV = {
  NEXT_PUBLIC_ENABLE_PUSH: "true",
  NEXT_PUBLIC_FIREBASE_API_KEY: VALID_FIREBASE_CONFIG.apiKey,
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: VALID_FIREBASE_CONFIG.projectId,
  NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID:
    VALID_FIREBASE_CONFIG.messagingSenderId,
  NEXT_PUBLIC_FIREBASE_APP_ID: VALID_FIREBASE_CONFIG.appId,
  NEXT_PUBLIC_FIREBASE_VAPID_KEY: VALID_FIREBASE_CONFIG.vapidKey,
};

const SAMPLE_DEVICE: PushDevice = {
  id: "101",
  platform: "WEB",
  registrationKind: "FID",
  current: true,
  stale: false,
  registeredAt: "2026-12-08T02:00:00.000Z",
  lastSeenAt: "2026-12-08T02:05:00.000Z",
};

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

test("getPushConfig distinguishes configured, unconfigured, and kill-switch states", () => {
  const configured = getPushConfig(VALID_ENV);
  assert.equal(configured.status, "configured");
  if (configured.status === "configured") {
    assert.deepEqual(configured.firebase, VALID_FIREBASE_CONFIG);
  }

  const killed = getPushConfig({
    ...VALID_ENV,
    NEXT_PUBLIC_ENABLE_PUSH: "false",
  });
  assert.equal(killed.status, "disabled-by-kill-switch");

  const killedCase = getPushConfig({
    ...VALID_ENV,
    NEXT_PUBLIC_ENABLE_PUSH: " FALSE ",
  });
  assert.equal(killedCase.status, "disabled-by-kill-switch");

  const unconfiguredEmpty = getPushConfig({
    NEXT_PUBLIC_ENABLE_PUSH: "true",
  });
  assert.equal(unconfiguredEmpty.status, "unconfigured");
  if (unconfiguredEmpty.status === "unconfigured") {
    assert.equal(unconfiguredEmpty.missingOrInvalid.length, 5);
  }

  const invalidProject = getPushConfig({
    ...VALID_ENV,
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: "BAD_PROJECT",
  });
  assert.equal(invalidProject.status, "unconfigured");
});

test("model decoders validate push devices strictly and reject malformed payloads", () => {
  const decoded = decodePushDevice({
    ...SAMPLE_DEVICE,
    registrationValue: "must-strip",
    registrationHash: "must-strip",
    userId: "42",
  });
  assert.deepEqual(decoded, SAMPLE_DEVICE);
  assert.equal("registrationValue" in decoded, false);
  assert.equal("registrationHash" in decoded, false);

  assert.deepEqual(decodePushDeviceList([SAMPLE_DEVICE]), [SAMPLE_DEVICE]);
  assert.deepEqual(
    decodeRegisterPushDeviceResponse({
      result: "CREATED",
      device: SAMPLE_DEVICE,
      secretLeak: true,
    }),
    { result: "CREATED", device: SAMPLE_DEVICE },
  );

  assert.throws(() => decodePushDevice({ ...SAMPLE_DEVICE, id: "0" }));
  assert.throws(() =>
    decodePushDevice({ ...SAMPLE_DEVICE, id: "9223372036854775808" }),
  );
  assert.throws(() =>
    decodePushDevice({ ...SAMPLE_DEVICE, platform: "DESKTOP" }),
  );
  assert.throws(() =>
    decodePushDevice({ ...SAMPLE_DEVICE, registrationKind: "TOKEN" }),
  );
  assert.throws(() =>
    decodePushDevice({ ...SAMPLE_DEVICE, lastSeenAt: "not-a-date" }),
  );
  assert.throws(() =>
    decodeRegisterPushDeviceResponse({
      result: "UNKNOWN",
      device: SAMPLE_DEVICE,
    }),
  );

  assert.equal(isValidRegistrationValue("FID", "cVxq3f8mT0uYhL2s9pQ1zA"), true);
  assert.equal(isValidRegistrationValue("FID", "short"), false);
  assert.equal(
    isValidRegistrationValue("FCM_TOKEN", "a".repeat(64) + ":b".repeat(10)),
    true,
  );
  assert.equal(isValidRegistrationValue("FCM_TOKEN", "short"), false);

  assert.equal(
    isRegistrationTransferredError(
      new ApiError("http", 409, "REGISTRATION_TRANSFERRED"),
    ),
    true,
  );
  assert.equal(
    isRegistrationTransferredError(new ApiError("http", 409, "CONFLICT")),
    false,
  );
});

test("generateFirebaseInstallationId matches Firebase 22-char base64url and BE FID regex", () => {
  for (let i = 0; i < 40; i += 1) {
    const fid = generateFirebaseInstallationId();
    assert.equal(fid.length, 22);
    assert.match(fid, GENERATED_FID_PATTERN);
    assert.match(fid, FID_PATTERN);
  }

  // Deterministic boundary byte checks (0x00 -> 0x70 -> 'c', 0xff -> 0x7f -> 'f')
  const minFid = generateFirebaseInstallationId((b) => {
    b.fill(0x00);
    return b;
  });
  assert.match(minFid, /^c[A-Za-z0-9_-]{21}$/);

  const maxFid = generateFirebaseInstallationId((b) => {
    b.fill(0xff);
    return b;
  });
  assert.match(maxFid, /^f[A-Za-z0-9_-]{21}$/);

  const decodedKey = base64UrlToUint8Array(VALID_VAPID_KEY);
  assert.equal(decodedKey.byteLength, 65);
  assert.equal(bytesToBase64Url(decodedKey), VALID_VAPID_KEY);
  assert.equal(parseExpiresInMs("604800s"), 604_800_000);
  assert.equal(parseExpiresInMs("invalid"), null);
});

test("zero-package transport registers SW, calls FIS v1 + FCM Web Registration v1, reuses valid FID, and cleans up on unregisterLocalPush", async () => {
  const storage = makeMemoryStorage();
  clearStoredInstallation({ storage });

  const calls: Array<{ url: string; method: string; headers: HeadersInit | undefined; body: string | undefined }> = [];
  let swRegisterCalls = 0;
  let swUpdateCalls = 0;
  let subscribeCalls = 0;
  let unsubscribeCalls = 0;
  let activeSub: PushSubscription | null = null;

  const makeMockSubscription = (
    endpoint: string,
    key: ArrayBuffer,
  ): PushSubscription =>
    ({
      endpoint,
      expirationTime: null,
      options: { userVisibleOnly: true, applicationServerKey: key },
      unsubscribe: async () => {
        unsubscribeCalls += 1;
        activeSub = null;
        return true;
      },
      getKey: () => null,
      toJSON: () => ({
        endpoint,
        keys: {
          p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
          auth: "tBHItJI5svbpez7KI4CCXg",
        },
      }),
    }) as unknown as PushSubscription;

  const mockReg = {
    active: { state: "activated" },
    installing: null,
    waiting: null,
    update: async () => {
      swUpdateCalls += 1;
    },
    pushManager: {
      getSubscription: async () => activeSub,
      subscribe: async (opts: PushSubscriptionOptionsInit) => {
        subscribeCalls += 1;
        assert.equal(opts.userVisibleOnly, true);
        const key = opts.applicationServerKey as Uint8Array<ArrayBuffer>;
        assert.equal(key.byteLength, 65);
        activeSub = makeMockSubscription(
          "https://fcm.googleapis.com/fcm/send/qa-endpoint-1",
          key.buffer,
        );
        return activeSub;
      },
    },
  } as unknown as ServiceWorkerRegistration;

  const mockSw = {
    register: async (scriptUrl: string, opts?: RegistrationOptions) => {
      swRegisterCalls += 1;
      assert.equal(scriptUrl, PUSH_SW_SCRIPT_URL);
      assert.equal(opts?.updateViaCache, "none");
      return mockReg;
    },
    getRegistration: async () => mockReg,
    ready: Promise.resolve(mockReg),
  };

  let nowMs = 1_765_100_000_000;
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? "GET",
      headers: init?.headers,
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (url.includes("firebaseinstallations.googleapis.com") && init?.method === "POST") {
      const reqBody = JSON.parse(String(init.body));
      assert.match(reqBody.fid, GENERATED_FID_PATTERN);
      assert.equal(reqBody.appId, VALID_FIREBASE_CONFIG.appId);
      return Response.json({
        name: `projects/${VALID_FIREBASE_CONFIG.projectId}/installations/${reqBody.fid}`,
        fid: reqBody.fid,
        refreshToken: "fis-refresh-token-1",
        authToken: { token: "fis-auth-token-1", expiresIn: "604800s" },
      });
    }
    if (url.includes("fcmregistrations.googleapis.com") && init?.method === "POST") {
      const reqBody = JSON.parse(String(init.body));
      assert.equal(
        reqBody.web.endpoint,
        "https://fcm.googleapis.com/fcm/send/qa-endpoint-1",
      );
      assert.equal(reqBody.web.applicationPubKey, VALID_FIREBASE_CONFIG.vapidKey);
      return Response.json({
        name: `projects/${VALID_FIREBASE_CONFIG.projectId}/registrations/reg-1`,
        token: "legacy-ignored-token",
      });
    }
    if (url.includes("firebaseinstallations.googleapis.com") && init?.method === "DELETE") {
      return new Response(null, { status: 200 });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const deps = {
    fetchImpl: mockFetch,
    storage,
    serviceWorker: mockSw,
    now: () => nowMs,
    env: VALID_ENV,
  };

  // First call: registers SW + PushManager.subscribe BEFORE FIS POST + FCM POST
  const first = await ensureFirebaseWebPushRegistration(
    VALID_FIREBASE_CONFIG,
    {},
    deps,
  );
  assert.match(first.fid, GENERATED_FID_PATTERN);
  assert.equal(swRegisterCalls, 1);
  assert.equal(swUpdateCalls, 1);
  assert.equal(subscribeCalls, 1);
  assert.equal(calls.length, 2);
  assert.ok(readStoredInstallation({ storage })?.fid === first.fid);

  // FE-040 / FE-055: FIS authToken & refreshToken MUST stay in RAM only, never in localStorage
  const rawPersisted = storage.map.get(PUSH_INSTALLATION_STORAGE_KEY);
  assert.ok(rawPersisted, "non-secret metadata should be persisted");
  assert.equal(rawPersisted.includes("authToken"), false, "authToken must never touch localStorage");
  assert.equal(rawPersisted.includes("refreshToken"), false, "refreshToken must never touch localStorage");
  assert.equal(rawPersisted.includes("fis-auth-token-1"), false, "authToken value must never touch localStorage");
  assert.equal(rawPersisted.includes("fis-refresh-token-1"), false, "refreshToken value must never touch localStorage");
  const parsedPersisted = JSON.parse(rawPersisted) as Record<string, unknown>;
  assert.deepEqual(
    Object.keys(parsedPersisted).sort(),
    ["appId", "fid", "projectId", "subscriptionEndpoint", "updatedAt"],
  );
  assert.equal(parsedPersisted.fid, first.fid);
  // In-memory credentials remain available in RAM for reuse/teardown within the same tab
  assert.equal(readStoredInstallation({ storage })?.authToken, "fis-auth-token-1");
  assert.equal(readStoredInstallation({ storage })?.refreshToken, "fis-refresh-token-1");

  // Verify PushManager.subscribe failure aborts BEFORE any FIS v1 POST call (0 wasted FIS requests)
  const failStorage = makeMemoryStorage();
  let wastedFisCalls = 0;
  await assert.rejects(
    ensureFirebaseWebPushRegistration(
      VALID_FIREBASE_CONFIG,
      {},
      {
        storage: failStorage,
        env: VALID_ENV,
        serviceWorker: {
          register: async () =>
            ({
              active: { state: "activated" },
              installing: null,
              waiting: null,
              update: async () => {},
              pushManager: {
                getSubscription: async () => null,
                subscribe: async () => {
                  throw new DOMException(
                    "Registration failed - push service error",
                    "AbortError",
                  );
                },
              },
            }) as unknown as ServiceWorkerRegistration,
          getRegistration: async () => undefined,
          ready: Promise.resolve(mockReg),
        },
        fetchImpl: async () => {
          wastedFisCalls += 1;
          throw new Error("must not call FIS when subscribe fails");
        },
      },
    ),
    (err: unknown) =>
      err instanceof Error &&
      err.name === "PushTransportError" &&
      (err as { code?: string }).code === "PUSH_SUBSCRIBE_FAILED",
  );
  assert.equal(wastedFisCalls, 0);

  // Second call within auth token validity: reuses FID & subscription without extra FIS/FCM calls
  nowMs += 60_000;
  const second = await ensureFirebaseWebPushRegistration(
    VALID_FIREBASE_CONFIG,
    {},
    deps,
  );
  assert.equal(second.fid, first.fid);
  assert.equal(swUpdateCalls, 2);
  assert.equal(subscribeCalls, 1);
  assert.equal(calls.length, 2);

  // unregisterLocalPush wipes local state, unsubscribes PushManager, and sends best-effort DELETE FIS
  await unregisterLocalPush(deps);
  assert.equal(storage.map.has(PUSH_INSTALLATION_STORAGE_KEY), false);
  assert.equal(readStoredInstallation({ storage }), null);
  assert.equal(unsubscribeCalls, 1);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].method, "DELETE");
  assert.ok(calls[2].url.endsWith(`/installations/${first.fid}`));

  // Unregister must NEVER throw even if fetch & SW fail
  await unregisterLocalPush({
    storage,
    env: VALID_ENV,
    serviceWorker: {
      register: async () => {
        throw new Error("boom");
      },
      getRegistration: async () => {
        throw new Error("boom");
      },
      ready: Promise.resolve(mockReg),
    },
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
});

test("push api enforces FID+WEB payload, bodyless DELETE, and QueryCache session barrier", async () => {
  const cache = new QueryCache();
  cache.changeSession("user-A");

  let releaseList = () => {};
  const listPromise = listPushDevices(
    {},
    {
      cache,
      request: async (reqPath) => {
        assert.equal(reqPath, "/push-devices");
        await new Promise<void>((resolve) => {
          releaseList = resolve;
        });
        return { status: 200, headers: new Headers(), body: [SAMPLE_DEVICE] };
      },
    },
  );
  cache.changeSession("user-B");
  releaseList();
  await assert.rejects(listPromise, { name: "AbortError" });
  assert.equal(cache.read(queryKeys.notifications.pushDevices()), undefined);

  // registerPushDevice enforces FID + WEB and rejects malformed FID before network
  await assert.rejects(
    registerPushDevice("short", {}, { cache, request: async () => { throw new Error("should not call"); } }),
    (err: unknown) => err instanceof ApiError && err.status === 400,
  );

  const validFid = "cVxq3f8mT0uYhL2s9pQ1zA";
  let seenBody: unknown = null;
  const regRes = await registerPushDevice(
    validFid,
    {},
    {
      cache,
      request: async (reqPath, opts, decode) => {
        assert.equal(reqPath, "/push-devices");
        assert.equal(opts?.method, "POST");
        seenBody = opts?.body;
        const raw = { result: "CREATED", device: SAMPLE_DEVICE };
        return { status: 200, headers: new Headers(), body: decode ? decode(raw) : raw };
      },
    },
  );
  assert.deepEqual(seenBody, {
    registrationKind: "FID",
    registrationValue: validFid,
    platform: "WEB",
  });
  assert.equal(regRes.result, "CREATED");

  // revokePushDevice sends bodyless DELETE and rejects invalid ID
  await assert.rejects(
    revokePushDevice("0", {}, { cache, request: async () => { throw new Error("should not call"); } }),
    (err: unknown) => err instanceof ApiError && err.status === 400,
  );

  let deleteBody: unknown = "sentinel";
  await revokePushDevice(
    "101",
    {},
    {
      cache,
      request: async (reqPath, opts) => {
        assert.equal(reqPath, "/push-devices/101");
        assert.equal(opts?.method, "DELETE");
        deleteBody = opts?.body;
        return { status: 204, headers: new Headers(), body: null };
      },
    },
  );
  assert.equal(deleteBody, undefined);
});

test("push manager handles unconfigured fallback, 409 REGISTRATION_TRANSFERRED, startup refresh, permission revoked mismatch, and disable cleanup", async () => {
  const cache = new QueryCache();
  cache.changeSession("user-1");

  // 1. Unconfigured local env -> 0 network calls, 0 fake FIDs
  let apiCalls = 0;
  const unconf = await registerCurrentBrowserPushDevice(
    {},
    {
      env: { NEXT_PUBLIC_ENABLE_PUSH: "true" },
      capability: () => ({ supported: true, permission: "granted" }),
      api: {
        cache,
        request: async () => {
          apiCalls += 1;
          throw new Error("should not call BFF when unconfigured");
        },
      },
    },
  );
  assert.equal(unconf.status, "unconfigured");
  assert.equal(apiCalls, 0);

  // 2. 409 REGISTRATION_TRANSFERRED -> unregisterLocal + clearSession + notifySession + navigate("/login")
  const events: string[] = [];
  const transferred = await registerCurrentBrowserPushDevice(
    {},
    {
      env: VALID_ENV,
      capability: () => ({ supported: true, permission: "granted" }),
      ensureRegistration: async () => ({
        fid: "cVxq3f8mT0uYhL2s9pQ1zA",
        registration: {} as ServiceWorkerRegistration,
      }),
      unregisterLocal: async () => {
        events.push("unregisterLocal");
      },
      clearSession: () => {
        events.push("clearSession");
      },
      notifySession: () => {
        events.push("notifySession");
      },
      navigate: (href) => {
        events.push(`navigate:${href}`);
      },
      api: {
        cache,
        request: async () => {
          throw new ApiError("http", 409, "REGISTRATION_TRANSFERRED");
        },
      },
    },
  );
  assert.equal(transferred.status, "transferred-logout");
  assert.deepEqual(events, [
    "unregisterLocal",
    "clearSession",
    "notifySession",
    "navigate:/login",
  ]);

  // 3. Startup reconcile when pushEnabled=true & granted & configured -> updateSw + POST REFRESHED + GET list
  let swUpdated = 0;
  const reqLog: string[] = [];
  const startupOk = await reconcilePushLifecycle(
    { pushEnabled: true },
    {
      env: VALID_ENV,
      capability: () => ({ supported: true, permission: "granted" }),
      updateSw: async () => {
        swUpdated += 1;
        return null;
      },
      ensureRegistration: async () => ({
        fid: "cVxq3f8mT0uYhL2s9pQ1zA",
        registration: {} as ServiceWorkerRegistration,
      }),
      api: {
        cache,
        request: async (reqPath, opts, decode) => {
          reqLog.push(`${opts?.method ?? "GET"} ${reqPath}`);
          if (opts?.method === "POST") {
            const raw = { result: "REFRESHED", device: SAMPLE_DEVICE };
            return { status: 200, headers: new Headers(), body: decode ? decode(raw) : raw };
          }
          const raw = [SAMPLE_DEVICE];
          return { status: 200, headers: new Headers(), body: decode ? decode(raw) : raw };
        },
      },
    },
  );
  assert.equal(swUpdated, 1);
  assert.equal(startupOk.registrationResult, "REFRESHED");
  assert.equal(startupOk.permissionMismatch, false);
  assert.equal(startupOk.devices.length, 1);
  assert.deepEqual(reqLog, ["POST /push-devices", "GET /push-devices"]);

  // 4. Permission revoked outside browser while pushEnabled=true -> DELETE current + unregisterLocal + keep preference untouched
  const mismatchLog: string[] = [];
  let deviceActive = true;
  const mismatch = await reconcilePushLifecycle(
    { pushEnabled: true },
    {
      env: VALID_ENV,
      capability: () => ({ supported: true, permission: "denied" }),
      unregisterLocal: async () => {
        mismatchLog.push("unregisterLocal");
      },
      api: {
        cache,
        request: async (reqPath, opts, decode) => {
          mismatchLog.push(`${opts?.method ?? "GET"} ${reqPath}`);
          if (opts?.method === "DELETE") {
            deviceActive = false;
            return { status: 204, headers: new Headers(), body: null };
          }
          const raw = deviceActive ? [SAMPLE_DEVICE] : [];
          return { status: 200, headers: new Headers(), body: decode ? decode(raw) : raw };
        },
      },
    },
  );
  assert.equal(mismatch.permissionMismatch, true);
  assert.equal(mismatch.revokedCurrentDeviceId, "101");
  assert.equal(mismatch.devices.length, 0);
  assert.deepEqual(mismatchLog, [
    "GET /push-devices",
    "DELETE /push-devices/101",
    "unregisterLocal",
    "GET /push-devices",
  ]);

  // 5. Revoke single device (current vs other) & cleanup after disable
  const revokeEvents: string[] = [];
  await revokeUserPushDevice(
    { id: "102", current: false },
    {},
    {
      unregisterLocal: async () => {
        revokeEvents.push("unregisterLocal");
      },
      api: {
        cache,
        request: async (reqPath) => {
          revokeEvents.push(`DELETE ${reqPath}`);
          return { status: 204, headers: new Headers(), body: null };
        },
      },
    },
  );
  assert.deepEqual(revokeEvents, ["DELETE /push-devices/102"]);

  const disableEvents: string[] = [];
  const disabledRes = await cleanupCurrentDeviceAfterDisable(
    [SAMPLE_DEVICE],
    {},
    {
      unregisterLocal: async () => {
        disableEvents.push("unregisterLocal");
      },
      api: {
        cache,
        request: async (reqPath) => {
          disableEvents.push(`DELETE ${reqPath}`);
          return { status: 204, headers: new Headers(), body: null };
        },
      },
    },
  );
  assert.equal(disabledRes.revokedId, "101");
  assert.deepEqual(disableEvents, ["DELETE /push-devices/101", "unregisterLocal"]);
});

test("session client runs registered logout cleanup on logout and account switch without blocking", async () => {
  const oldFetch = globalThis.fetch;
  const oldWindow = globalThis.window;
  const storage = makeMemoryStorage();
  storage.setItem(PUSH_INSTALLATION_STORAGE_KEY, JSON.stringify({ fid: "cVxq3f8mT0uYhL2s9pQ1zA" }));

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: "https://app.example" },
      localStorage: storage,
      sessionStorage: { removeItem: () => {} },
    },
  });

  let cleanups = 0;
  const unregister = registerLogoutCleanup(() => {
    cleanups += 1;
    throw new Error("cleanup error must not block logout");
  });

  const makeView = (id: string): SessionView => ({
    generation: `gen-${id}`,
    user: {
      id,
      role: "CUSTOMER",
      status: "ACTIVE",
      email: `u${id}@example.test`,
      fullName: `User ${id}`,
      phone: null,
      emailVerified: true,
    },
  });

  try {
    acceptSession(makeView("1"));
    assert.equal(cleanups, 0, "initial boot must not wipe current user FID");
    assert.equal(storage.map.has(PUSH_INSTALLATION_STORAGE_KEY), true);

    // Account switch A -> B runs cleanup
    acceptSession(makeView("2"));
    assert.equal(cleanups, 1);
    assert.equal(storage.map.has(PUSH_INSTALLATION_STORAGE_KEY), false);

    // Explicit logout runs cleanup
    storage.setItem(PUSH_INSTALLATION_STORAGE_KEY, JSON.stringify({ fid: "dVxq3f8mT0uYhL2s9pQ1zA" }));
    globalThis.fetch = async () => Response.json({ revoked: true });
    assert.equal(await logout(), true);
    assert.equal(cleanups, 2);
    assert.equal(storage.map.has(PUSH_INSTALLATION_STORAGE_KEY), false);
  } finally {
    unregister();
    globalThis.fetch = oldFetch;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: oldWindow,
    });
    clearClient();
  }
});

test("handleBff /push-devices* enforces auth, CSRF, 405, strict DTO, projection, bodyless DELETE 204, and 409 REGISTRATION_TRANSFERRED", async () => {
  const prevOrigin = process.env.BFF_APP_ORIGIN;
  const prevApi = process.env.PAWFLOW_API_URL;
  const prevFetch = globalThis.fetch;

  const generation = randomUUID();
  const cookieVal = "b".repeat(43);
  const sessionRow: Session = {
    id_hash: "hash-push",
    generation,
    previous_id_hash: null,
    previous_generation: null,
    state: "active",
    user_id: "42",
    backend_session_id: randomUUID(),
    tokens: "encrypted",
    expires_at: new Date(Date.now() + 60_000),
    access_expires_at: new Date(Date.now() + 60_000),
    operation_id: null,
    lease_until: null,
  };
  let revokeCalls = 0;
  const deps: BffHandlerDeps = {
    store: {
      read: async () => sessionRow,
      create: async () => { throw new Error("unused"); },
      access: async () => sessionRow,
      open: () => ({ accessToken: "tok", refreshToken: "r".repeat(43) }),
      assertCurrent: async () => {},
      revoke: async () => { revokeCalls += 1; },
      end: async () => sessionRow,
      beginLogin: async () => sessionRow,
      activate: async () => { throw new Error("unused"); },
      failLogin: async () => {},
      revokeUser: async () => {},
      revokeBackend: async () => {},
    },
  };

  let upstreamMode: "ok" | "conflict409" | "unauthorized401" = "ok";
  const upstreamCalls: Array<{ url: string; method: string; body: unknown }> = [];
  process.env.BFF_APP_ORIGIN = "http://localhost:3000";
  process.env.PAWFLOW_API_URL = "http://api.local/api";

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    upstreamCalls.push({ url, method, body: init?.body });
    if (upstreamMode === "unauthorized401") {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }
    if (url.endsWith("/push-devices") && method === "GET") {
      return Response.json([
        {
          ...SAMPLE_DEVICE,
          registrationHash: "leaked-hash",
          registrationCiphertext: "v1:k1:secret",
          authSessionId: sessionRow.backend_session_id,
          userId: "42",
        },
      ]);
    }
    if (url.endsWith("/push-devices") && method === "POST") {
      if (upstreamMode === "conflict409") {
        return Response.json(
          {
            statusCode: 409,
            error: "Conflict",
            message:
              "This installation was registered by another account since; log in again to use it",
            code: "REGISTRATION_TRANSFERRED",
          },
          { status: 409 },
        );
      }
      return Response.json(
        {
          result: "CREATED",
          device: {
            ...SAMPLE_DEVICE,
            registrationHash: "leaked-hash",
            userId: "42",
          },
          extraField: "strip",
        },
        { status: 200 },
      );
    }
    if (/\/push-devices\/\d+$/.test(url) && method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected upstream: ${method} ${url}`);
  };

  function makeReq(
    pathWithQuery: string,
    method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
    rawBody?: string,
    extraHeaders: Record<string, string> = {},
  ) {
    const cookieName =
      process.env.NODE_ENV === "production"
        ? "__Host-pawflow-session"
        : "pawflow-session";
    const headers: Record<string, string> = {
      origin: "http://localhost:3000",
      "sec-fetch-site": "same-origin",
      cookie: `${cookieName}=${cookieVal}`,
      "x-bff-generation": generation,
      ...extraHeaders,
    };
    if (rawBody !== undefined && !("content-type" in headers)) {
      headers["content-type"] = "application/json";
    }
    return new Request(`http://localhost:3000/api/bff/${pathWithQuery}`, {
      method,
      headers,
      ...(rawBody !== undefined ? { body: rawBody } : {}),
    });
  }

  try {
    // 1. GET /push-devices -> strict projection + no-store + Vary: Cookie
    const listRes = await handleBff(makeReq("push-devices"), "push-devices", deps);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(listRes.headers.get("vary"), "Cookie");
    const listText = await listRes.text();
    assert.ok(!listText.includes("registrationHash"));
    assert.ok(!listText.includes("registrationCiphertext"));
    assert.ok(!listText.includes("authSessionId"));
    assert.deepEqual(JSON.parse(listText), [SAMPLE_DEVICE]);

    // 2. POST /push-devices valid -> 200 OK + strict projection
    const postRes = await handleBff(
      makeReq(
        "push-devices",
        "POST",
        JSON.stringify({
          registrationKind: "FID",
          registrationValue: "cVxq3f8mT0uYhL2s9pQ1zA",
          platform: "WEB",
        }),
      ),
      "push-devices",
      deps,
    );
    assert.equal(postRes.status, 200);
    assert.equal(postRes.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(postRes.headers.get("vary"), "Cookie");
    const postJson = await postRes.json();
    assert.deepEqual(postJson, { result: "CREATED", device: SAMPLE_DEVICE });

    // 3. POST rejects unknown fields & invalid FID/token formats BEFORE calling BE
    const beforeBadPost = upstreamCalls.length;
    for (const badBody of [
      { registrationKind: "FID", registrationValue: "cVxq3f8mT0uYhL2s9pQ1zA", platform: "WEB", token: "x" },
      { registrationKind: "FID", registrationValue: "cVxq3f8mT0uYhL2s9pQ1zA", platform: "WEB", userAgent: "UA" },
      { registrationKind: "FID", registrationValue: "cVxq3f8mT0uYhL2s9pQ1zA", platform: "WEB", userId: "1" },
      { registrationKind: "FID", registrationValue: "too_short", platform: "WEB" },
      { registrationKind: "FID", registrationValue: "invalid:colon:inside:fid:1234", platform: "WEB" },
      { registrationKind: "FCM_TOKEN", registrationValue: "short_token", platform: "WEB" },
      { registrationKind: "FID", registrationValue: "cVxq3f8mT0uYhL2s9pQ1zA", platform: "LINUX" },
      { registrationKind: "OTHER", registrationValue: "cVxq3f8mT0uYhL2s9pQ1zA", platform: "WEB" },
    ]) {
      const res = await handleBff(
        makeReq("push-devices", "POST", JSON.stringify(badBody)),
        "push-devices",
        deps,
      );
      assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(badBody)}`);
    }
    assert.equal(upstreamCalls.length, beforeBadPost);

    // 4. DELETE /push-devices/:id bodyless (no Content-Type) -> 204 No Content & undefined upstream body
    const delRes = await handleBff(
      makeReq("push-devices/101", "DELETE"),
      "push-devices/101",
      deps,
    );
    assert.equal(delRes.status, 204);
    assert.equal(delRes.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(delRes.headers.get("vary"), "Cookie");
    assert.equal(upstreamCalls[upstreamCalls.length - 1].body, undefined);

    // Invalid IDs rejected 400 before BE
    const beforeBadDel = upstreamCalls.length;
    for (const badId of ["0", "-5", "abc", "9223372036854775808"]) {
      const res = await handleBff(
        makeReq(`push-devices/${badId}`, "DELETE"),
        `push-devices/${badId}`,
        deps,
      );
      assert.equal(res.status, 400, `Expected 400 for id=${badId}`);
    }
    assert.equal(upstreamCalls.length, beforeBadDel);

    // 5. CSRF 403 & Auth 401 & Method 405
    assert.equal(
      (
        await handleBff(
          makeReq("push-devices/101", "DELETE", undefined, {
            origin: "https://evil.example",
          }),
          "push-devices/101",
          deps,
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await handleBff(
          makeReq("push-devices", "GET", undefined, {
            "x-bff-generation": randomUUID(),
          }),
          "push-devices",
          deps,
        )
      ).status,
      401,
    );
    const method405Col = await handleBff(
      makeReq("push-devices", "DELETE"),
      "push-devices",
      deps,
    );
    assert.equal(method405Col.status, 405);
    assert.equal(method405Col.headers.get("allow"), "GET, POST");
    const method405Item = await handleBff(
      makeReq("push-devices/101", "GET"),
      "push-devices/101",
      deps,
    );
    assert.equal(method405Item.status, 405);
    assert.equal(method405Item.headers.get("allow"), "DELETE");

    // 6. 409 REGISTRATION_TRANSFERRED preserved without revoking BFF store
    upstreamMode = "conflict409";
    const conflictRes = await handleBff(
      makeReq(
        "push-devices",
        "POST",
        JSON.stringify({
          registrationKind: "FID",
          registrationValue: "cVxq3f8mT0uYhL2s9pQ1zA",
          platform: "WEB",
        }),
      ),
      "push-devices",
      deps,
    );
    assert.equal(conflictRes.status, 409);
    assert.equal((await conflictRes.json()).code, "REGISTRATION_TRANSFERRED");
    assert.equal(revokeCalls, 0);

    // 7. 401 from upstream revokes BFF session
    upstreamMode = "unauthorized401";
    const unauthRes = await handleBff(
      makeReq("push-devices", "GET"),
      "push-devices",
      deps,
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(revokeCalls, 1);
  } finally {
    process.env.BFF_APP_ORIGIN = prevOrigin;
    process.env.PAWFLOW_API_URL = prevApi;
    globalThis.fetch = prevFetch;
  }
});

test("public/firebase-messaging-sw.js has zero CDN importScripts, no blind skipWaiting, supports kill-switch, foreground dedupe, and safe notificationclick", async () => {
  const swPath = path.resolve(
    process.cwd(),
    "public/firebase-messaging-sw.js",
  );
  const source = fs.readFileSync(swPath, "utf8");
  assert.ok(!/\bimportScripts\s*\(/.test(source), "SW must not import CDN scripts");
  assert.ok(!/\bskipWaiting\s*\(/.test(source), "Normal SW must not blindly skipWaiting");

  const listeners = new Map<string, (event: Record<string, unknown>) => void>();
  const shownNotifications: Array<{ title: string; options: Record<string, unknown> }> = [];
  const postedToClients: unknown[] = [];
  const openedWindows: string[] = [];
  let unregistered = false;
  let unsubscribed = false;
  let visibleClientsMode = false;

  const mockSelf = {
    location: { origin: "https://app.pawflow.test" },
    addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => {
      listeners.set(type, fn);
    },
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => {
        shownNotifications.push({ title, options });
      },
      unregister: async () => {
        unregistered = true;
        return true;
      },
      pushManager: {
        getSubscription: async () => ({
          unsubscribe: async () => {
            unsubscribed = true;
            return true;
          },
        }),
      },
    },
    clients: {
      matchAll: async () =>
        visibleClientsMode
          ? [
              {
                url: "https://app.pawflow.test/notifications",
                visibilityState: "visible",
                focused: false,
                focus: async () => {},
                postMessage: (msg: unknown) => {
                  postedToClients.push({ tab: 1, msg });
                },
              },
              {
                url: "https://app.pawflow.test/dashboard/bookings",
                visibilityState: "visible",
                focused: true,
                focus: async () => {},
                postMessage: (msg: unknown) => {
                  postedToClients.push({ tab: 2, msg });
                },
              },
            ]
          : [],
      openWindow: async (url: string) => {
        openedWindows.push(url);
        return null;
      },
    },
  };

  vm.runInNewContext(source, {
    self: mockSelf,
    URL,
    URLSearchParams,
    Set,
    BigInt,
    encodeURIComponent,
  });

  // 1. Background push shows OS notification with tag pawflow-<id> and strips URL/PII keys
  const waits: Promise<unknown>[] = [];
  listeners.get("push")?.({
    data: {
      json: () => ({
        notification: { title: "Lịch hẹn đã xác nhận", body: "Đặt lịch thành công" },
        data: {
          notificationId: "55",
          type: "BOOKING_CONFIRMED",
          targetType: "BOOKING",
          targetId: "99",
          url: "https://evil.example/phish",
          link: "https://evil.example/phish",
          token: "secret-token",
          email: "victim@example.test",
        },
      }),
    },
    waitUntil: (p: Promise<unknown>) => waits.push(p),
  });
  await Promise.all(waits);
  assert.equal(shownNotifications.length, 1);
  assert.equal(shownNotifications[0].options.tag, "pawflow-55");
  assert.deepEqual(
    JSON.parse(JSON.stringify(shownNotifications[0].options.data)),
    {
      notificationId: "55",
      type: "BOOKING_CONFIRMED",
      targetType: "BOOKING",
      targetId: "99",
    },
  );

  // 2. Foreground push posts to all visible tabs, assigning claimToast=true to ONLY the focused owner tab
  visibleClientsMode = true;
  const fgWaits: Promise<unknown>[] = [];
  listeners.get("push")?.({
    data: {
      json: () => ({
        notification: { title: "Cập nhật mới", body: "Nội dung" },
        data: { notificationId: "56", type: "SYSTEM_ANNOUNCEMENT" },
      }),
    },
    waitUntil: (p: Promise<unknown>) => fgWaits.push(p),
  });
  await Promise.all(fgWaits);
  assert.equal(shownNotifications.length, 1);
  assert.equal(postedToClients.length, 2);
  const postedTyped = postedToClients as Array<{
    tab: number;
    msg: { type: string; claimToast: boolean };
  }>;
  assert.equal(postedTyped[0].msg.type, "foreground-push");
  assert.equal(postedTyped[0].msg.claimToast, false);
  assert.equal(postedTyped[1].msg.type, "foreground-push");
  assert.equal(postedTyped[1].msg.claimToast, true);

  // 3. notificationclick cold-open opens /security with validated metadata params, never payload URL
  visibleClientsMode = false;
  let closed = false;
  const clickWaits: Promise<unknown>[] = [];
  listeners.get("notificationclick")?.({
    notification: {
      close: () => {
        closed = true;
      },
      data: {
        notificationId: "55",
        type: "BOOKING_CONFIRMED",
        targetType: "BOOKING",
        targetId: "99",
        url: "https://evil.example",
      },
    },
    waitUntil: (p: Promise<unknown>) => clickWaits.push(p),
  });
  await Promise.all(clickWaits);
  assert.equal(closed, true);
  assert.deepEqual(openedWindows, [
    "https://app.pawflow.test/security?pushNotification=55&pushType=BOOKING_CONFIRMED&pushTargetType=BOOKING&pushTargetId=99",
  ]);

  // 4. Kill-switch message unsubscribes + unregisters SW
  const killWaits: Promise<unknown>[] = [];
  listeners.get("message")?.({
    data: { type: "PAWFLOW_SW_KILL_SWITCH" },
    waitUntil: (p: Promise<unknown>) => killWaits.push(p),
  });
  await Promise.all(killWaits);
  assert.equal(unsubscribed, true);
  assert.equal(unregistered, true);
});
