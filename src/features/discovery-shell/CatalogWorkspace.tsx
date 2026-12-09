"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { createMockRepository } from "../customer-catalog/mockRepository";
import type { Species } from "../customer-catalog/types";
import type {
  BookingMockWorkspace,
  SubmitFault,
  WorkspaceSnapshot,
} from "../customer-booking/mockWorkspace";
import type { Actor } from "../customer-booking/model";

type Fault = "search" | "detail" | "availability" | "bookings" | "action" | "lookup";
interface Workspace {
  persona: "guest" | "customer";
  pet: Species | "none";
  now: string;
  delayMs: number;
  selectedPetId: string | null;
  selectPet: (id: string | null) => void;
  faults: Record<Fault, boolean>;
  clearFault: (fault: Fault) => void;
  store: BookingMockWorkspace;
  state: WorkspaceSnapshot;
  repository: ReturnType<typeof createMockRepository>;
  actor: Actor;
  submitFault: SubmitFault;
}

const EMPTY_FAULTS: Record<Fault, boolean> = {
  search: false,
  detail: false,
  availability: false,
  bookings: false,
  action: false,
  lookup: false,
};

const noop = () => {};

const Context = createContext<Workspace | null>(null);

export function useCatalogWorkspace(): Workspace {
  const value = useContext(Context);
  if (!value) throw new Error("Catalog workspace missing");
  return value;
}

/**
 * Live-only shell provider: keeps the context contract for shared discovery
 * chrome without instantiating BookingMockWorkspace or rendering DemoTools.
 */
export default function CatalogWorkspace({ children }: { children: ReactNode }) {
  const value = useMemo<Workspace>(
    () => ({
      persona: "guest",
      pet: "none",
      now: "",
      delayMs: 0,
      selectedPetId: null,
      selectPet: noop,
      faults: EMPTY_FAULTS,
      clearFault: noop,
      store: undefined as unknown as BookingMockWorkspace,
      state: undefined as unknown as WorkspaceSnapshot,
      repository: undefined as unknown as ReturnType<typeof createMockRepository>,
      actor: { id: "", role: "CUSTOMER" },
      submitFault: "none",
    }),
    [],
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
}
