"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { subscribeInboxRefresh } from "../notifications/liveApi";
import { useSession } from "../session/SessionProvider";
import {
  LiveCustomerInbox,
  type CustomerInboxStore,
} from "./liveInbox";

const Context = createContext<CustomerInboxStore | null>(null);

export default function CustomerInboxProvider({
  children,
}: {
  children: ReactNode;
}) {
  const session = useSession();
  const [liveStore] = useState(() => new LiveCustomerInbox());

  const user =
    session.status === "authenticated" ? (session.session?.user ?? null) : null;
  const canFetchPrivate = user !== null && user.role === "CUSTOMER";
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

  return (
    <Context.Provider value={liveStore}>{children}</Context.Provider>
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
