import { Suspense } from "react";
import { vi } from "@/lib/locale";
import ProviderReviewsPage from "@/features/provider-reviews/components/ProviderReviewsPage";

export default function DashboardReviewsPage() {
  return (
    <Suspense fallback={<p role="status">{vi.common.loading.reviews}</p>}>
      <ProviderReviewsPage />
    </Suspense>
  );
}
