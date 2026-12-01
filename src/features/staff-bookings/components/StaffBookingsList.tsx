import { AlertTriangle, CalendarDays } from "lucide-react";
import { formatMessage, vi } from "@/lib/locale";
import { formatBookingSlotRange, formatVndAmount } from "../staffBookingLogic";
import type { StaffBooking } from "../types";
import StaffStatusBadge from "./StaffStatusBadge";
import styles from "../staffBookings.module.css";

export default function StaffBookingsList({
  bookings,
  total,
  filtered,
  statusOnlyFiltered,
  pendingUncertainIds,
  onOpen,
  onClear,
}: {
  bookings: readonly StaffBooking[];
  total: number;
  filtered: boolean;
  statusOnlyFiltered: boolean;
  pendingUncertainIds: ReadonlySet<string>;
  onOpen: (id: string) => void;
  onClear: () => void;
}) {
  return (
    <>
      <p role="status" className={styles.resultCount}>
        {formatMessage(vi.staff.bookings.list.resultCount, {
          visible: bookings.length,
          total,
        })}
      </p>
      {bookings.length > 0 ? (
        <div
          className={styles.tableFrame}
          role="region"
          aria-label={vi.staff.bookings.list.tableLabel}
          tabIndex={0}
        >
          <table>
            <caption className={styles.srOnly}>
              {vi.staff.bookings.list.caption}
            </caption>
            <thead>
              <tr>
                {[
                  vi.staff.bookings.list.idColumn,
                  vi.staff.bookings.list.customerPetColumn,
                  vi.staff.bookings.list.serviceColumn,
                  vi.staff.bookings.list.timeColumn,
                  vi.staff.bookings.list.priceColumn,
                  vi.staff.bookings.list.statusColumn,
                  vi.staff.bookings.list.actionColumn,
                ].map((label) => (
                  <th scope="col" key={label}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bookings.map((booking) => (
                <tr key={booking.id}>
                  <th scope="row">
                    <div className={styles.idCell}>
                      <span>#{booking.id}</span>
                      {pendingUncertainIds.has(booking.id) && (
                        <span className={styles.uncertainPill}>
                          <AlertTriangle size={12} aria-hidden="true" />
                          {vi.staff.bookings.list.uncertainBadge}
                        </span>
                      )}
                    </div>
                  </th>
                  <td>
                    {booking.customer.fullName} · {booking.pet.name}
                  </td>
                  <td>{booking.service.name}</td>
                  <td>{formatBookingSlotRange(booking.slot)}</td>
                  <td>{formatVndAmount(booking.bookedPrice)}</td>
                  <td>
                    <StaffStatusBadge status={booking.status} />
                  </td>
                  <td>
                    <button
                      type="button"
                      className={styles.detailButton}
                      aria-label={formatMessage(
                        vi.staff.bookings.list.viewDetailsLabel,
                        { bookingId: booking.id },
                      )}
                      onClick={() => onOpen(booking.id)}
                    >
                      {vi.staff.bookings.list.viewDetails}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={styles.empty}>
          <CalendarDays size={30} aria-hidden="true" />
          <h3>
            {filtered
              ? statusOnlyFiltered
                ? vi.staff.bookings.list.noStatusResults
                : vi.staff.bookings.list.noResults
              : vi.staff.bookings.list.emptyTitle}
          </h3>
          <p>
            {filtered
              ? vi.staff.bookings.list.noResultsHint
              : vi.staff.bookings.list.emptyDescription}
          </p>
          {filtered && (
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={onClear}
            >
              {vi.staff.bookings.list.clearFilters}
            </button>
          )}
        </div>
      )}
    </>
  );
}
