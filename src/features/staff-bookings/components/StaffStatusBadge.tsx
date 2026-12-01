import Image from "next/image";
import { STAFF_STATUS_LABELS } from "../staffBookingLogic";
import type { StaffBookingStatus } from "../types";
import styles from "../staffBookings.module.css";

const TONES: Readonly<Record<StaffBookingStatus, string>> = {
  PENDING_CONFIRMATION: "pending",
  CONFIRMED: "confirmed",
  COMPLETED: "completed",
  CANCELLED: "ended",
  REJECTED: "ended",
  NO_SHOW: "ended",
};

export default function StaffStatusBadge({
  status,
}: {
  status: StaffBookingStatus;
}) {
  const tone = TONES[status];
  return (
    <span className={`${styles.badge} ${styles[tone]}`}>
      <Image src={`/bookings/status-${tone}.svg`} width={7} height={7} alt="" />
      {STAFF_STATUS_LABELS[status]}
    </span>
  );
}
