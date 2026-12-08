import { isRequestCancelled, throwIfCancelled } from "../../lib/api/errors";
import {
  clearClient,
  notifySessionChange,
  registerLogoutCleanup,
} from "../session/client";
import {
  listPushDevices,
  registerPushDevice,
  revokePushDevice,
  type PushApiDeps,
} from "./api";
import {
  getPushConfig,
  type PushConfigState,
  type PushEnvSource,
} from "./config";
import {
  isRegistrationTransferredError,
  type PushDevice,
  type RegistrationResult,
} from "./model";
import {
  detectBrowserPushCapability,
  ensureFirebaseWebPushRegistration,
  unregisterLocalPush,
  updatePushServiceWorker,
  type BrowserPushCapability,
  type PushTransportDeps,
} from "./transport";

export type PushManagerDeps = Readonly<{
  api?: PushApiDeps;
  transport?: PushTransportDeps;
  env?: PushEnvSource;
  capability?: () => BrowserPushCapability;
  ensureRegistration?: typeof ensureFirebaseWebPushRegistration;
  updateSw?: typeof updatePushServiceWorker;
  unregisterLocal?: typeof unregisterLocalPush;
  clearSession?: () => void;
  notifySession?: () => void;
  navigate?: (href: string) => void;
}>;

export type RegisterBrowserPushOutcome =
  | Readonly<{
      status: "registered";
      result: RegistrationResult;
      device: PushDevice;
    }>
  | Readonly<{ status: "unconfigured" }>
  | Readonly<{ status: "disabled-by-kill-switch" }>
  | Readonly<{ status: "unsupported" }>
  | Readonly<{
      status: "permission-not-granted";
      permission: NotificationPermission;
    }>
  | Readonly<{ status: "transferred-logout" }>
  | Readonly<{ status: "failed"; error: unknown }>;

export type PushReconcileOutcome = Readonly<{
  devices: PushDevice[];
  devicesLoaded: boolean;
  devicesError: unknown;
  permissionMismatch: boolean;
  revokedCurrentDeviceId: string | null;
  registrationResult: RegistrationResult | null;
  registrationError: unknown;
  transferredLogout: boolean;
  configStatus: PushConfigState["status"];
  capability: BrowserPushCapability;
}>;

// Wire best-effort local push teardown into session logout & account switch
// without introducing a circular dependency from session/client.ts -> push/*.
registerLogoutCleanup(() => unregisterLocalPush());

export async function cleanupLocalPushSession(
  deps?: PushManagerDeps,
): Promise<void> {
  const unregister = deps?.unregisterLocal ?? unregisterLocalPush;
  await unregister(deps?.transport);
}

/**
 * Handles 409 REGISTRATION_TRANSFERRED from BFF/BE:
 * another account took over this browser installation. Immediately wipes local
 * push state, clears the client session, notifies sibling tabs, and navigates
 * to /login so the stale session can never reclaim the installation.
 */
export async function handleRegistrationTransferred(
  deps?: PushManagerDeps,
): Promise<void> {
  await cleanupLocalPushSession(deps);
  if (deps?.clearSession) {
    deps.clearSession();
  } else {
    clearClient("anonymous");
  }
  if (deps?.notifySession) {
    deps.notifySession();
  } else {
    notifySessionChange();
  }
  if (deps?.navigate) {
    deps.navigate("/login");
  } else if (typeof window !== "undefined") {
    window.location.replace(new URL("/login", window.location.origin).href);
  }
}

export async function registerCurrentBrowserPushDevice(
  options: { signal?: AbortSignal } = {},
  deps?: PushManagerDeps,
): Promise<RegisterBrowserPushOutcome> {
  throwIfCancelled(options.signal);
  const config = getPushConfig(deps?.env);
  if (config.status === "disabled-by-kill-switch") {
    return { status: "disabled-by-kill-switch" };
  }
  if (config.status === "unconfigured") {
    return { status: "unconfigured" };
  }

  const capability = (deps?.capability ?? detectBrowserPushCapability)();
  if (!capability.supported) {
    return { status: "unsupported" };
  }
  if (capability.permission !== "granted") {
    return {
      status: "permission-not-granted",
      permission: capability.permission,
    };
  }

  try {
    const ensureReg =
      deps?.ensureRegistration ?? ensureFirebaseWebPushRegistration;
    const { fid } = await ensureReg(
      config.firebase,
      { signal: options.signal },
      deps?.transport,
    );
    throwIfCancelled(options.signal);

    const registered = await registerPushDevice(
      fid,
      { signal: options.signal },
      deps?.api,
    );
    return {
      status: "registered",
      result: registered.result,
      device: registered.device,
    };
  } catch (error) {
    if (isRequestCancelled(error)) throw error;
    if (isRegistrationTransferredError(error)) {
      await handleRegistrationTransferred(deps);
      return { status: "transferred-logout" };
    }
    return { status: "failed", error };
  }
}

/**
 * Startup & focus reconciliation for authenticated users:
 * - When `pushEnabled === true` and permission === "granted" and Firebase env
 *   is configured: checks SW update + re-registers FID (`REFRESHED`/`ROTATED`/`CREATED`).
 * - When `pushEnabled === true` and permission !== "granted" (revoked outside
 *   the app or browser unsupported): fetches active devices, revokes any
 *   `current === true` device via DELETE + clears local push state, keeps
 *   `pushEnabled` unchanged on the server, and returns `permissionMismatch: true`.
 * - Always returns the latest device list for the device-management panel.
 */
export async function reconcilePushLifecycle(
  input: { pushEnabled: boolean; signal?: AbortSignal },
  deps?: PushManagerDeps,
): Promise<PushReconcileOutcome> {
  throwIfCancelled(input.signal);
  const config = getPushConfig(deps?.env);
  const capability = (deps?.capability ?? detectBrowserPushCapability)();

  let devices: PushDevice[] = [];
  let devicesLoaded = false;
  let devicesError: unknown = null;
  let permissionMismatch = false;
  let revokedCurrentDeviceId: string | null = null;
  let registrationResult: RegistrationResult | null = null;
  let registrationError: unknown = null;
  let transferredLogout = false;

  if (input.pushEnabled) {
    if (capability.supported && capability.permission === "granted") {
      if (config.status === "configured") {
        const updateSw = deps?.updateSw ?? updatePushServiceWorker;
        await updateSw(deps?.transport);
        throwIfCancelled(input.signal);

        const regOutcome = await registerCurrentBrowserPushDevice(
          { signal: input.signal },
          deps,
        );
        if (regOutcome.status === "transferred-logout") {
          transferredLogout = true;
          return {
            devices,
            devicesLoaded,
            devicesError,
            permissionMismatch: false,
            revokedCurrentDeviceId: null,
            registrationResult: null,
            registrationError: null,
            transferredLogout: true,
            configStatus: config.status,
            capability,
          };
        }
        if (regOutcome.status === "registered") {
          registrationResult = regOutcome.result;
        } else if (regOutcome.status === "failed") {
          registrationError = regOutcome.error;
        }
      }
    } else {
      permissionMismatch = true;
      try {
        devices = await listPushDevices({ signal: input.signal }, deps?.api);
        devicesLoaded = true;
        const currentDevice = devices.find((d) => d.current);
        if (currentDevice) {
          await revokePushDevice(
            currentDevice.id,
            { signal: input.signal },
            deps?.api,
          );
          await cleanupLocalPushSession(deps);
          revokedCurrentDeviceId = currentDevice.id;
          try {
            devices = await listPushDevices({ signal: input.signal }, deps?.api);
          } catch (reloadErr) {
            if (isRequestCancelled(reloadErr)) throw reloadErr;
            devices = devices.filter((d) => d.id !== currentDevice.id);
          }
        }
      } catch (err) {
        if (isRequestCancelled(err)) throw err;
        devicesError = err;
      }

      return {
        devices,
        devicesLoaded,
        devicesError,
        permissionMismatch,
        revokedCurrentDeviceId,
        registrationResult,
        registrationError,
        transferredLogout,
        configStatus: config.status,
        capability,
      };
    }
  }

  try {
    devices = await listPushDevices({ signal: input.signal }, deps?.api);
    devicesLoaded = true;
  } catch (err) {
    if (isRequestCancelled(err)) throw err;
    devicesError = err;
  }

  return {
    devices,
    devicesLoaded,
    devicesError,
    permissionMismatch,
    revokedCurrentDeviceId,
    registrationResult,
    registrationError,
    transferredLogout,
    configStatus: config.status,
    capability,
  };
}

export async function revokeUserPushDevice(
  device: Pick<PushDevice, "id" | "current">,
  options: { signal?: AbortSignal } = {},
  deps?: PushManagerDeps,
): Promise<void> {
  throwIfCancelled(options.signal);
  await revokePushDevice(device.id, options, deps?.api);
  if (device.current) {
    await cleanupLocalPushSession(deps);
  }
}

export async function cleanupCurrentDeviceAfterDisable(
  knownDevices: readonly PushDevice[] | null,
  options: { signal?: AbortSignal } = {},
  deps?: PushManagerDeps,
): Promise<{ revokedId: string | null }> {
  throwIfCancelled(options.signal);
  let devices = knownDevices;
  if (devices === null) {
    try {
      devices = await listPushDevices(options, deps?.api);
    } catch (error) {
      if (isRequestCancelled(error)) throw error;
      devices = [];
    }
  }

  const currentDevice = devices.find((d) => d.current);
  let revokedId: string | null = null;
  if (currentDevice) {
    await revokePushDevice(currentDevice.id, options, deps?.api);
    revokedId = currentDevice.id;
  }
  await cleanupLocalPushSession(deps);
  return { revokedId };
}
