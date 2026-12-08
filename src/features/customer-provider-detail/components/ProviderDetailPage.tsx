"use client";

import PublicProviderDetail from "./PublicProviderDetail";

export default function ProviderDetailPage({ providerId }: { providerId: string }) {
  return <PublicProviderDetail key={providerId} providerId={providerId} />;
}
