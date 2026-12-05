"use client";

import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { vi } from "@/lib/locale";
import PublicProviderDetail from "./PublicProviderDetail";

const DemoProviderDetail = dynamic(() => import("./DemoProviderDetail"), {
  ssr: false,
  loading: () => <p role="status">{vi.discovery.metadata.detail.loading}</p>,
});

export default function ProviderDetailPage({ providerId }: { providerId: string }) {
  const params = useSearchParams();
  return params.getAll("catalog").length === 1 && params.get("catalog") === "demo"
    ? <DemoProviderDetail key={providerId} providerId={providerId} />
    : <PublicProviderDetail key={providerId} providerId={providerId} />;
}
