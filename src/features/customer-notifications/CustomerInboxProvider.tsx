"use client";

import {
  Suspense,
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useSearchParams } from "next/navigation";
import { subscribeInboxRefresh } from "../notifications/liveApi";
import { useSession } from "../session/SessionProvider";
import {
  DemoCustomerInboxAdapter,
  LiveCustomerInbox,
  type CustomerInboxStore,
} from "./liveInbox";

const Context = createContext<CustomerInboxStore | null>(null);

function InboxModeSync({
  onDemoChange,
}: {
  onDemoChange: (isDemo: boolean) => void;
}) {
  const params = useSearchParams();
  const isDemo =
    params.getAll("catalog").length === 1 && params.get("catalog") === "demo";
  useEffect(() => {
    onDemoChange(isDemo);
  }, [isDemo, onDemoChange]);
  return null;
}

export default function CustomerInboxProvider({
  children,
}: {
  children: ReactNode;
}) {
  const session = useSession();
  const [isDemo, setIsDemo] = useState(false);
  const [liveStore] = useState(() => new LiveCustomerInbox());
  const [demoStore, setDemoStore] = useState<DemoCustomerInboxAdapter | null>(
    null,
  );

  const user =
    session.status === "authenticated" ? (session.session?.user ?? null) : null;
  const canFetchPrivate =
    !isDemo && user !== null && user.role === "CUSTOMER";
  const identity =
    canFetchPrivate && session.session
      ? `${session.session.generation}:${user.id}:${user.role}`
      : null;

  useEffect(() => {
    liveStore.syncSession(identity, canFetchPrivate);
  }, [liveStore, identity, canFetchPrivate]);

  useEffect(() => {
    if (!canFetchPrivate || !identity) return;
    return subscribeInboxRefresh(() => {
      liveStore.handlePushRefresh();
    });
  }, [liveStore, identity, canFetchPrivate]);

  useEffect(() => {
    return () => {
      liveStore.dispose();
    };
  }, [liveStore]);

  useEffect(() => {
    if (!isDemo) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setDemoStore((current) => current ?? new DemoCustomerInboxAdapter());
    });
    return () => {
      active = false;
    };
  }, [isDemo]);

  useEffect(() => {
    if (!isDemo || !demoStore) return;
    void demoStore.load();
    return () => {
      demoStore.dispose();
    };
  }, [isDemo, demoStore]);

  const activeStore: CustomerInboxStore =
    isDemo && demoStore ? demoStore : liveStore;

  return (
    <Context.Provider value={activeStore}>
      <Suspense fallback={null}>
        <InboxModeSync onDemoChange={setIsDemo} />
      </Suspense>
      {children}
    </Context.Provider>
  );
}

export function useCustomerInbox() {
  const store = useContext(Context);
  if (!store) throw new Error("Customer inbox workspace missing");
  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  return { store, state };
}
