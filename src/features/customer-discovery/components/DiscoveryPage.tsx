"use client";

import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { vi } from "@/lib/locale";
import PublicDiscoveryPage from "./PublicDiscoveryPage";

const DemoDiscoveryPage = dynamic(() => import("./DemoDiscoveryPage"), {
  ssr: false,
  loading: () => <p role="status">{vi.discovery.metadata.search.loading}</p>,
});

export default function DiscoveryPage() {
  const params = useSearchParams();
  return params.getAll("catalog").length === 1 && params.get("catalog") === "demo"
    ? <DemoDiscoveryPage />
    : <PublicDiscoveryPage />;
}
