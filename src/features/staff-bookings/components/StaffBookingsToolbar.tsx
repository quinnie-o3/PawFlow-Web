"use client";

import { useId, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { vi } from "@/lib/locale";
import {
  DEFAULT_STAFF_FILTERS,
  STAFF_BOOKING_STATUS_ORDER,
  STAFF_STATUS_LABELS,
  validateStaffDateFilter,
} from "../staffBookingLogic";
import type { StaffBookingFilters } from "../types";
import styles from "../staffBookings.module.css";

export default function StaffBookingsToolbar({
  filters,
  onChange,
}: {
  filters: StaffBookingFilters;
  onChange: (filters: StaffBookingFilters) => void;
}) {
  const dateErrorId = useId();
  const composingRef = useRef(false);
  const [localSearch, setLocalSearch] = useState<{
    synced: string;
    draft: string;
  }>({ synced: filters.query, draft: filters.query });

  const searchValue =
    localSearch.synced === filters.query ? localSearch.draft : filters.query;
  const dateError = validateStaffDateFilter(filters.fromDate, filters.toDate);
  const hasDateFilter = filters.fromDate !== "" || filters.toDate !== "";
  const hasFilters =
    filters.status !== "all" ||
    searchValue.trim() !== "" ||
    filters.query.trim() !== "" ||
    hasDateFilter;

  function clearAll() {
    composingRef.current = false;
    setLocalSearch({ synced: "", draft: "" });
    onChange(DEFAULT_STAFF_FILTERS);
  }

  return (
    <>
      <div
        className={styles.filters}
        role="group"
        aria-label={vi.staff.bookings.toolbar.statusFilterLabel}
      >
        <button
          type="button"
          aria-pressed={filters.status === "all"}
          onClick={() => onChange({ ...filters, status: "all" })}
        >
          {vi.common.actions.all}
        </button>
        {STAFF_BOOKING_STATUS_ORDER.map((status) => (
          <button
            type="button"
            key={status}
            aria-pressed={filters.status === status}
            onClick={() => onChange({ ...filters, status })}
          >
            {STAFF_STATUS_LABELS[status]}
          </button>
        ))}
      </div>

      <div className={styles.searchRow}>
        <label className={styles.search}>
          <Search size={18} aria-hidden="true" />
          <span className={styles.srOnly}>
            {vi.staff.bookings.toolbar.searchLabel}
          </span>
          <input
            type="search"
            placeholder={vi.staff.bookings.toolbar.searchPlaceholder}
            value={searchValue}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              const next = event.currentTarget.value;
              setLocalSearch({ synced: next, draft: next });
              onChange({ ...filters, query: next });
            }}
            onChange={(event) => {
              const next = event.target.value;
              const native = event.nativeEvent as Event & {
                isComposing?: boolean;
              };
              const composing =
                composingRef.current || Boolean(native.isComposing);
              if (composing) {
                setLocalSearch({ synced: filters.query, draft: next });
                return;
              }
              setLocalSearch({ synced: next, draft: next });
              onChange({ ...filters, query: next });
            }}
          />
        </label>
        {hasFilters && (
          <button
            type="button"
            className={styles.clearButton}
            onClick={clearAll}
          >
            <X size={16} aria-hidden="true" />
            {vi.staff.bookings.toolbar.clearFilters}
          </button>
        )}
      </div>

      <div
        className={styles.dateRow}
        role="group"
        aria-label={vi.staff.bookings.toolbar.dateRangeLabel}
      >
        <label className={styles.dateField}>
          <span>{vi.staff.bookings.toolbar.fromDate}</span>
          <input
            type="date"
            value={filters.fromDate}
            aria-invalid={dateError ? true : undefined}
            aria-describedby={dateError ? dateErrorId : undefined}
            onChange={(event) =>
              onChange({ ...filters, fromDate: event.target.value })
            }
          />
        </label>
        <label className={styles.dateField}>
          <span>{vi.staff.bookings.toolbar.toDate}</span>
          <input
            type="date"
            value={filters.toDate}
            aria-invalid={dateError ? true : undefined}
            aria-describedby={dateError ? dateErrorId : undefined}
            onChange={(event) =>
              onChange({ ...filters, toDate: event.target.value })
            }
          />
        </label>
        {hasDateFilter && (
          <button
            type="button"
            className={styles.clearButton}
            onClick={() => onChange({ ...filters, fromDate: "", toDate: "" })}
          >
            <X size={16} aria-hidden="true" />
            {vi.staff.bookings.toolbar.clearDates}
          </button>
        )}
      </div>

      {dateError && (
        <p id={dateErrorId} role="alert" className={styles.operationError}>
          {dateError}
        </p>
      )}
    </>
  );
}
