"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { publishInboxRefresh } from "../notifications/liveApi";
import { useSession } from "../session/SessionProvider";
import {
  parseColdOpenPushParams,
  parsePushBroadcastMessage,
  parseServiceWorkerPushMessage,
  PUSH_BROADCAST_CHANNEL,
  resolvePushDestination,
  shouldYieldToastClaim,
  stripColdOpenPushParams,
  ToastDeduplicator,
  type PushBroadcastMessage,
  type PushNotificationMeta,
  type PushToastItem,
} from "./delivery";
import PushToastHost from "./PushToastHost";

const MAX_VISIBLE_TOASTS = 3;

function createTabId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function PushProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const pathname = usePathname();

  const user =
    session.status === "authenticated" ? (session.session?.user ?? null) : null;
  const identity =
    user && session.session
      ? `${session.session.generation}:${user.id}:${user.role}`
      : null;

  const [toasts, setToasts] = useState<PushToastItem[]>([]);
  const [dedup] = useState(() => new ToastDeduplicator());
  const [tabId] = useState(() => createTabId());
  const channelRef = useRef<BroadcastChannel | null>(null);
  const pendingColdOpenRef = useRef<PushNotificationMeta | null>(null);
  const identityRef = useRef<string | null>(identity);
  const userRoleRef = useRef(user?.role ?? null);

  useEffect(() => {
    identityRef.current = identity;
    userRoleRef.current = user?.role ?? null;
  }, [identity, user?.role]);

  const dismissToast = useCallback((notificationId: string) => {
    setToasts((prev) =>
      prev.filter((item) => item.notificationId !== notificationId),
    );
  }, []);

  const openToast = useCallback(
    (toast: PushToastItem) => {
      dismissToast(toast.notificationId);
      router.push(toast.href);
    },
    [dismissToast, router],
  );

  // Immediately clear toasts, dedup history, and pending cold-open on logout / account switch.
  useEffect(() => {
    dedup.clear();
    if (!identity) {
      if (session.status !== "pending") {
        pendingColdOpenRef.current = null;
      }
    }
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setToasts([]);
    });
    return () => {
      active = false;
    };
  }, [identity, session.status, dedup]);

  // Capture & strip cold-open push query parameters (?pushNotification=...).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const search = window.location.search;
    if (!search) return;

    const meta = parseColdOpenPushParams(search);
    const cleanedUrl = stripColdOpenPushParams(pathname, search);
    if (cleanedUrl !== null) {
      try {
        window.history.replaceState(window.history.state, "", cleanedUrl);
      } catch {
        /* Ignore history restrictions. */
      }
    }
    if (!meta) return;

    if (session.status === "authenticated" && user) {
      pendingColdOpenRef.current = null;
      publishInboxRefresh("cold-open");
      router.replace(resolvePushDestination(meta, user.role));
      return;
    }

    if (session.status === "pending") {
      pendingColdOpenRef.current = meta;
    }
  }, [pathname, session.status, user, router]);

  // Flush cold-open navigation once session finishes bootstrapping as authenticated.
  useEffect(() => {
    if (session.status !== "authenticated" || !user) return;
    const pending = pendingColdOpenRef.current;
    if (!pending) return;
    pendingColdOpenRef.current = null;
    publishInboxRefresh("cold-open");
    router.replace(resolvePushDestination(pending, user.role));
  }, [session.status, user, router]);

  // Connect BroadcastChannel + Service Worker message bus while authenticated.
  useEffect(() => {
    if (!identity || !user) return;

    const activeIdentity = identity;
    const activeRole = user.role;
    const senderId = tabId;

    const postBroadcast = (msg: PushBroadcastMessage) => {
      try {
        channelRef.current?.postMessage(msg);
      } catch {
        /* Ignore closed BroadcastChannel. */
      }
    };

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(PUSH_BROADCAST_CHANNEL);
      channelRef.current = channel;
      channel.onmessage = (event: MessageEvent) => {
        if (identityRef.current !== activeIdentity) return;
        const msg = parsePushBroadcastMessage(event.data);
        if (!msg || msg.identity !== activeIdentity || msg.senderId === senderId) {
          return;
        }
        if (msg.type === "inbox-refresh") {
          publishInboxRefresh("cross-tab");
          return;
        }
        if (msg.type === "toast-claimed") {
          dedup.markSeen(msg.notificationId);
          setToasts((prev) => {
            const existing = prev.find(
              (item) => item.notificationId === msg.notificationId,
            );
            if (!existing) return prev;
            if (
              shouldYieldToastClaim(
                {
                  focused: existing.focused,
                  claimedAt: existing.claimedAt,
                  senderId: existing.senderId,
                },
                {
                  focused: msg.focused,
                  claimedAt: msg.claimedAt,
                  senderId: msg.senderId,
                },
              )
            ) {
              return prev.filter(
                (item) => item.notificationId !== msg.notificationId,
              );
            }
            return prev;
          });
        }
      };
    }

    const handleServiceWorkerMessage = (event: MessageEvent) => {
      if (
        identityRef.current !== activeIdentity ||
        userRoleRef.current !== activeRole
      ) {
        return;
      }

      const parsed = parseServiceWorkerPushMessage(event.data);
      if (!parsed) return;

      if (parsed.kind === "notification-click") {
        publishInboxRefresh("notification-click");
        postBroadcast({
          type: "inbox-refresh",
          identity: activeIdentity,
          senderId,
          notificationId: parsed.data.notificationId,
        });
        router.push(resolvePushDestination(parsed.data, activeRole));
        return;
      }

      // Foreground push: always refresh Inbox / UnreadBadge across all tabs.
      publishInboxRefresh("foreground-push");
      postBroadcast({
        type: "inbox-refresh",
        identity: activeIdentity,
        senderId,
        notificationId: parsed.data.notificationId,
      });

      if (!parsed.claimToast) {
        dedup.markSeen(parsed.data.notificationId);
        return;
      }

      if (!dedup.tryClaim(parsed.data.notificationId)) {
        return;
      }

      const claimedAt = Date.now();
      const focused =
        typeof document !== "undefined" &&
        typeof document.hasFocus === "function" &&
        document.hasFocus();

      postBroadcast({
        type: "toast-claimed",
        identity: activeIdentity,
        senderId,
        notificationId: parsed.data.notificationId,
        claimedAt,
        focused,
      });

      const href = resolvePushDestination(parsed.data, activeRole);
      const nextToast: PushToastItem = {
        notificationId: parsed.data.notificationId,
        title: parsed.title,
        body: parsed.body,
        href,
        claimedAt,
        focused,
        senderId,
      };

      setToasts((prev) => {
        if (
          prev.some((item) => item.notificationId === nextToast.notificationId)
        ) {
          return prev;
        }
        return [nextToast, ...prev].slice(0, MAX_VISIBLE_TOASTS);
      });
    };

    const sw =
      typeof navigator !== "undefined" && "serviceWorker" in navigator
        ? navigator.serviceWorker
        : null;
    sw?.addEventListener("message", handleServiceWorkerMessage);

    return () => {
      sw?.removeEventListener("message", handleServiceWorkerMessage);
      if (channel) {
        channel.close();
        if (channelRef.current === channel) {
          channelRef.current = null;
        }
      }
    };
  }, [identity, user, router, dedup, tabId]);

  return (
    <>
      {children}
      {identity && (
        <PushToastHost
          toasts={toasts}
          onDismiss={dismissToast}
          onOpen={openToast}
        />
      )}
    </>
  );
}
