/**
 * PawFlow Web Push Service Worker (FE-048)
 *
 * Security & operational invariants (FE-059 Chapter 5):
 * - Zero external CDN script imports (CSP `script-src 'self'` compliant).
 * - Never forces immediate activation on install during normal operation.
 * - Supports Layer-2 Kill-Switch message `{ type: "PAWFLOW_SW_KILL_SWITCH" }`.
 * - Strictly whitelists notification metadata (BIGINT IDs + known types);
 *   strips all URL/link/token/PII keys and never opens URLs from push payload.
 * - Deduplicates foreground vs background display via visible window client check
 *   and notification tag `pawflow-<notificationId>`.
 */

const MAX_BIGINT_ID = BigInt("9223372036854775807");
const POSITIVE_BIGINT_PATTERN = /^[1-9]\d{0,18}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/g;

const ALLOWED_NOTIFICATION_TYPES = new Set([
  "BOOKING_CREATED",
  "BOOKING_CONFIRMED",
  "BOOKING_REJECTED",
  "BOOKING_CANCELLED",
  "BOOKING_COMPLETED",
  "BOOKING_NO_SHOW",
  "PAYMENT_STATUS_CHANGED",
  "REVIEW_RECEIVED",
  "COMPLAINT_CREATED",
  "COMPLAINT_STATUS_CHANGED",
  "PROVIDER_APPROVED",
  "PROVIDER_REJECTED",
  "PROVIDER_SUSPENDED",
  "SYSTEM_ANNOUNCEMENT",
]);

const ALLOWED_TARGET_TYPES = new Set([
  "BOOKING",
  "COMPLAINT",
  "REVIEW",
  "PROVIDER",
]);

const DEFAULT_TITLE = "Thông báo mới từ PawFlow";

function isValidBigIntId(value) {
  if (typeof value !== "string" || !POSITIVE_BIGINT_PATTERN.test(value)) {
    return false;
  }
  try {
    return BigInt(value) <= MAX_BIGINT_ID;
  } catch {
    return false;
  }
}

function sanitizeText(value, maxLength, fallback) {
  if (typeof value !== "string") return fallback;
  const cleaned = value.replace(CONTROL_CHAR_PATTERN, " ").trim();
  if (!cleaned) return fallback;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

/**
 * Strictly extracts only validated PawFlow metadata. Any unknown keys, URLs,
 * links, tokens, credentials, or PII fields are dropped completely.
 */
function sanitizePushData(rawData) {
  if (!rawData || typeof rawData !== "object" || Array.isArray(rawData)) {
    return null;
  }

  const notificationId = isValidBigIntId(rawData.notificationId)
    ? rawData.notificationId
    : null;
  const type =
    typeof rawData.type === "string" && ALLOWED_NOTIFICATION_TYPES.has(rawData.type)
      ? rawData.type
      : null;

  if (!notificationId || !type) {
    return null;
  }

  const targetType =
    typeof rawData.targetType === "string" &&
    ALLOWED_TARGET_TYPES.has(rawData.targetType)
      ? rawData.targetType
      : null;
  const targetId = isValidBigIntId(rawData.targetId) ? rawData.targetId : null;

  const safeData = {
    notificationId,
    type,
  };

  if (targetType && targetId) {
    safeData.targetType = targetType;
    safeData.targetId = targetId;
  }

  return safeData;
}

function parsePushPayload(pushEvent) {
  if (!pushEvent || !pushEvent.data) return null;

  let raw = null;
  try {
    raw = pushEvent.data.json();
  } catch {
    try {
      const text = pushEvent.data.text();
      if (text) raw = JSON.parse(text);
    } catch {
      return null;
    }
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const notification =
    raw.notification &&
    typeof raw.notification === "object" &&
    !Array.isArray(raw.notification)
      ? raw.notification
      : {};

  const safeData = sanitizePushData(raw.data);
  if (!safeData) {
    return null;
  }

  const title = sanitizeText(notification.title, 150, DEFAULT_TITLE);
  const body = sanitizeText(notification.body, 1000, "");

  return {
    title,
    body,
    tag: "pawflow-" + safeData.notificationId,
    data: safeData,
  };
}

/**
 * Builds a safe same-origin cold-open internal path carrying ONLY
 * BIGINT/enum-validated push metadata for PushProvider to route by role.
 * Never reads or opens any URL/link from push payload.
 * Uses `/security` (protected for all 4 roles with requiredRole: null) so
 * query metadata survives initial navigation without being stripped by `/`.
 */
function resolveSafeInternalPath(rawData) {
  const safeData = sanitizePushData(rawData);
  if (!safeData) return "/security";

  const params = new URLSearchParams();
  params.set("pushNotification", safeData.notificationId);
  params.set("pushType", safeData.type);
  if (safeData.targetType && safeData.targetId) {
    params.set("pushTargetType", safeData.targetType);
    params.set("pushTargetId", safeData.targetId);
  }
  return "/security?" + params.toString();
}

function isSameOriginClient(client) {
  if (!client || typeof client.url !== "string") return false;
  try {
    return new URL(client.url).origin === self.location.origin;
  } catch {
    return false;
  }
}

self.addEventListener("install", () => {
  // Intentionally omit immediate activation so active tabs keep consistent
  // payload and navigation contracts until natural worker activation.
});

self.addEventListener("activate", () => {
  // Natural activation without forcibly hijacking uncontrolled clients.
});

self.addEventListener("message", (event) => {
  const data = event && event.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "PAWFLOW_SW_KILL_SWITCH") {
    event.waitUntil(
      (async () => {
        try {
          if (self.registration && self.registration.pushManager) {
            const sub = await self.registration.pushManager.getSubscription();
            if (sub) await sub.unsubscribe();
          }
        } catch {
          // Best-effort unsubscribe during kill-switch.
        }
        try {
          await self.registration.unregister();
        } catch {
          // Best-effort unregister.
        }
        if (event.ports && event.ports[0]) {
          try {
            event.ports[0].postMessage({ type: "PAWFLOW_SW_KILL_SWITCH_ACK" });
          } catch {
            // Ignore closed port.
          }
        }
      })(),
    );
  }
});

self.addEventListener("push", (event) => {
  const parsed = parsePushPayload(event);
  if (!parsed) return;

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });

      const visibleClients = windowClients.filter(
        (client) =>
          isSameOriginClient(client) && client.visibilityState === "visible",
      );

      if (visibleClients.length > 0) {
        const toastOwner =
          visibleClients.find((client) => client.focused === true) ||
          visibleClients[0];
        for (const client of visibleClients) {
          try {
            client.postMessage({
              type: "foreground-push",
              notification: {
                title: parsed.title,
                body: parsed.body,
              },
              data: parsed.data,
              claimToast: client === toastOwner,
            });
          } catch {
            // Ignore disconnected window client.
          }
        }
        return;
      }

      await self.registration.showNotification(parsed.title, {
        body: parsed.body,
        tag: parsed.tag,
        data: parsed.data,
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  if (event.notification && typeof event.notification.close === "function") {
    event.notification.close();
  }

  const safeData = sanitizePushData(
    event.notification ? event.notification.data : null,
  );
  const safePath = resolveSafeInternalPath(safeData);

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });

      const sameOriginClients = windowClients.filter(isSameOriginClient);
      const preferred =
        sameOriginClients.find((c) => c.visibilityState === "visible") ||
        sameOriginClients[0];

      if (preferred) {
        try {
          if (typeof preferred.focus === "function") {
            await preferred.focus();
          }
        } catch {
          // Focus may be restricted by browser heuristics.
        }
        if (safeData) {
          try {
            preferred.postMessage({
              type: "notification-click",
              data: safeData,
            });
          } catch {
            // Ignore disconnected client.
          }
        }
        return;
      }

      if (typeof self.clients.openWindow === "function") {
        const targetUrl = new URL(safePath, self.location.origin);
        if (targetUrl.origin === self.location.origin) {
          await self.clients.openWindow(targetUrl.href);
        }
      }
    })(),
  );
});
