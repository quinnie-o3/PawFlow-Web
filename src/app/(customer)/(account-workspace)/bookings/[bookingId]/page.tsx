import { Suspense } from "react";
import type { Metadata } from "next";
import { vi } from "@/lib/locale";
import { LiveBookingDetailPage } from "@/features/customer-booking/components/LiveBookingsPage";

export const metadata: Metadata = { title: vi.booking.metadata.detail };

export default async function BookingDetailPage({
  params,
}: {
  params: Promise<{ bookingId: string }>;
}) {
  const { bookingId } = await params;
  return (
    <Suspense
      fallback={<p role="status">{vi.booking.live.detailLoading}</p>}
    >
      <LiveBookingDetailPage bookingId={bookingId} />
    </Suspense>
  );
}
