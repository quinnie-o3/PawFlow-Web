"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Search } from "lucide-react";
import { formatMessage, vi } from "@/lib/locale";
import Skeleton from "@/components/ui/Skeleton";
import { ApiError, isRequestCancelled } from "../../../lib/api/errors";
import { queryKeys } from "../../../lib/api/queryCache";
import { useSession } from "../../session/SessionProvider";
import { privateCache, retrySession, snapshot } from "../../session/client";
import { roleHome } from "../../session/model";
import {
  formatDuration,
  formatPrice,
  TIME_ZONE,
} from "../../customer-catalog/catalogLogic";
import { validId } from "../../public-catalog/query";
import CustomerDialog from "../../customer-shell/components/CustomerDialog";
import {
  cancelMyBooking,
  classifyBookingError,
  COMPLAINT_REASON_MAX_LENGTH,
  createBookingComplaint,
  createBookingReview,
  getMyBookingDetail,
  getMyComplaintDetail,
  listMyBookings,
  listMyComplaints,
  listMyReviews,
  LIVE_BOOKING_STATUSES,
  type LiveBookingErrorInfo,
  type LiveBookingStatus,
  type LiveComplaintStatus,
  type LiveCustomerBooking,
  type LiveCustomerBookingDetail,
  type LiveCustomerComplaint,
  type LiveCustomerReview,
} from "../liveApi";
import {
  beginComplaintReconcile,
  beginComplaintSubmit,
  beginReviewReconcile,
  beginReviewSubmit,
  closeComplaintFlow,
  closeReviewFlow,
  complaintCooldownRemainingMs,
  createInitialComplaintFlowState,
  createInitialReviewFlowState,
  evaluateComplaintEligibility,
  evaluateReviewEligibility,
  isComplaintFlowInFlight,
  isReviewFlowInFlight,
  openComplaintFlow,
  openReviewFlow,
  recoverAbortedComplaintState,
  recoverAbortedReviewState,
  reviewCooldownRemainingMs,
  selectComplaintsForBooking,
  selectReviewForBooking,
  settleComplaintReconcile,
  settleComplaintSubmit,
  settleReviewReconcile,
  settleReviewSubmit,
  updateComplaintReason,
  updateReviewDraft,
  type LiveComplaintFlowState,
  type LiveReviewFlowState,
} from "../liveFeedback";
import {
  activeCustomerActor,
  actorIdentityKey,
  closeCancelDialogSession,
  recoverAbortedCancelState,
  sessionBoundaryAction,
  sessionIdentityKey,
  shouldRestoreUnknownCancelOnOpen,
  type LiveSessionSnapshot,
  type SessionBoundaryDecision,
} from "../liveSubmission";
import {
  beginCancelReconcile,
  beginCancelSubmit,
  cancelCooldownRemainingMs,
  createInitialCancelState,
  evaluateCancelEligibility,
  filterLiveBookings,
  formatVietnamAppointment,
  formatVietnamDateTime,
  isCancelDialogOpen,
  isCancelInFlight,
  openCancelFlow,
  resetCancelForSessionBoundary,
  settleCancelReconcile,
  settleCancelSubmit,
  syncCancelWithRefreshedDetail,
  toLiveCancelError,
  updateCancelReason,
  type LiveCancelState,
} from "../liveCancel";
import styles from "../booking.module.css";

type BookingsListState =
  | { status: "loading"; items: LiveCustomerBooking[]; error: null }
  | { status: "ready"; items: LiveCustomerBooking[]; error: null }
  | { status: "error"; items: []; error: LiveBookingErrorInfo };

type BookingDetailState =
  | { status: "loading"; data: LiveCustomerBookingDetail | null; error: null }
  | { status: "ready"; data: LiveCustomerBookingDetail; error: null }
  | { status: "not-found"; data: null; error: null }
  | { status: "error"; data: null; error: LiveBookingErrorInfo };

type CustomerReviewsState =
  | { status: "loading"; items: LiveCustomerReview[]; error: null }
  | { status: "ready"; items: LiveCustomerReview[]; error: null }
  | { status: "error"; items: LiveCustomerReview[]; error: LiveBookingErrorInfo };

type CustomerComplaintsState =
  | { status: "loading"; items: LiveCustomerComplaint[]; error: null }
  | { status: "ready"; items: LiveCustomerComplaint[]; error: null }
  | { status: "error"; items: LiveCustomerComplaint[]; error: LiveBookingErrorInfo };

type ComplaintDetailModalState =
  | { status: "closed"; complaintId: null; data: null; error: null }
  | { status: "loading"; complaintId: string; data: LiveCustomerComplaint | null; error: null }
  | { status: "ready"; complaintId: string; data: LiveCustomerComplaint; error: null }
  | { status: "error"; complaintId: string; data: LiveCustomerComplaint | null; error: LiveBookingErrorInfo };

const INITIAL_LIST_STATE: BookingsListState = {
  status: "loading",
  items: [],
  error: null,
};

const INITIAL_DETAIL_STATE: BookingDetailState = {
  status: "loading",
  data: null,
  error: null,
};

const INITIAL_REVIEWS_STATE: CustomerReviewsState = {
  status: "loading",
  items: [],
  error: null,
};

const INITIAL_COMPLAINTS_STATE: CustomerComplaintsState = {
  status: "loading",
  items: [],
  error: null,
};

const CLOSED_COMPLAINT_DETAIL: ComplaintDetailModalState = {
  status: "closed",
  complaintId: null,
  data: null,
  error: null,
};

function LiveStatusBadge({ status }: { status: LiveBookingStatus }) {
  return (
    <span className={styles.status} data-status={status}>
      {vi.booking.statuses[status]}
    </span>
  );
}

function LiveComplaintStatusBadge({ status }: { status: LiveComplaintStatus }) {
  return (
    <span className={styles.complaintStatus} data-complaint-status={status}>
      {vi.booking.live.complaints.statuses[status]}
    </span>
  );
}

function SessionFallback({
  boundary,
  session,
}: {
  boundary: SessionBoundaryDecision;
  session: LiveSessionSnapshot;
}) {
  const t = vi.booking.live;
  if (boundary.mode === "session-pending") {
    return (
      <section className={styles.page}>
        <div className={styles.feedback} role="status">
          <p>{t.sessionPending}</p>
        </div>
      </section>
    );
  }
  if (boundary.mode === "session-error") {
    return (
      <section className={styles.page}>
        <div className={styles.feedback} role="alert">
          <h1>{t.sessionErrorTitle}</h1>
          <p>{t.sessionErrorDescription}</p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => void retrySession().catch(() => {})}
            >
              {t.retrySession}
            </button>
          </div>
        </div>
      </section>
    );
  }
  if (boundary.mode === "guest") {
    return (
      <section className={styles.page}>
        <div className={styles.empty}>
          <h1>{vi.booking.listTitle}</h1>
          <p>{t.guestDescription}</p>
          <Link href="/login" prefetch={false} className={styles.primary}>
            {vi.discovery.detail.login}
          </Link>
        </div>
      </section>
    );
  }
  return (
    <section className={styles.page}>
      <div className={styles.empty}>
        <h1>{t.nonCustomerTitle}</h1>
        <p>{t.nonCustomerDescription}</p>
        {session.session?.user && (
          <Link
            href={roleHome(session.session.user.role)}
            prefetch={false}
            className={styles.primary}
          >
            {t.goToMyHome}
          </Link>
        )}
      </div>
    </section>
  );
}

function parseBookingStatusFromSearch(search: string): LiveBookingStatus | "" {
  const raw = new URLSearchParams(search).get("status") ?? "";
  return LIVE_BOOKING_STATUSES.includes(raw as LiveBookingStatus)
    ? (raw as LiveBookingStatus)
    : "";
}

function syncBookingStatusUrl(nextStatus: LiveBookingStatus | "") {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (nextStatus) {
    params.set("status", nextStatus);
  } else {
    params.delete("status");
  }
  const query = params.toString();
  const href =
    window.location.pathname +
    (query ? `?${query}` : "") +
    window.location.hash;
  if (
    window.location.pathname + window.location.search + window.location.hash !==
    href
  ) {
    window.history.replaceState(null, "", href);
  }
}

export default function LiveBookingsPage({
  initialStatus = "",
}: {
  initialStatus?: LiveBookingStatus | "";
}) {
  const session = useSession();
  const t = vi.booking.live;

  const [trackedSession, setTrackedSession] = useState<{
    identity: string | null;
    status: LiveSessionSnapshot["status"];
  }>(() => ({
    identity: sessionIdentityKey(session),
    status: session.status,
  }));

  const [listState, setListState] =
    useState<BookingsListState>(INITIAL_LIST_STATE);
  const [syncedInitialStatus, setSyncedInitialStatus] = useState<
    LiveBookingStatus | ""
  >(initialStatus);
  const [statusFilter, setStatusFilter] = useState<LiveBookingStatus | "">(
    initialStatus,
  );
  const [searchInput, setSearchInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");

  if (syncedInitialStatus !== initialStatus) {
    setSyncedInitialStatus(initialStatus);
    setStatusFilter(initialStatus);
  }

  const composingRef = useRef(false);
  const listControllerRef = useRef<AbortController | null>(null);
  const listRevisionRef = useRef(0);

  const boundary = sessionBoundaryAction(trackedSession.identity, session);
  const sessionChanged =
    trackedSession.identity !== boundary.identity ||
    trackedSession.status !== session.status;

  if (sessionChanged) {
    setTrackedSession({ identity: boundary.identity, status: session.status });
    if (boundary.resetPrivateState) {
      setListState(INITIAL_LIST_STATE);
      setStatusFilter(initialStatus);
      setSearchInput("");
      setAppliedQuery("");
    }
  }

  const customerIdentity =
    boundary.mode === "customer" ? boundary.identity : null;

  const loadBookings = useCallback(async () => {
    if (!customerIdentity) return;
    listControllerRef.current?.abort();
    const controller = new AbortController();
    listControllerRef.current = controller;
    const revision = ++listRevisionRef.current;

    setListState((current) => ({
      status: "loading",
      items: current.status === "ready" ? current.items : [],
      error: null,
    }));

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const items = await listMyBookings({ signal: controller.signal });
        if (
          controller.signal.aborted ||
          revision !== listRevisionRef.current ||
          sessionIdentityKey(snapshot()) !== customerIdentity
        ) {
          return;
        }
        setListState({ status: "ready", items, error: null });
        return;
      } catch (error) {
        if (
          controller.signal.aborted ||
          revision !== listRevisionRef.current ||
          sessionIdentityKey(snapshot()) !== customerIdentity
        ) {
          return;
        }
        if (isRequestCancelled(error)) {
          // Cache write rejected due to concurrent invalidation; reload once cleanly.
          if (attempt === 0) continue;
          setListState({
            status: "error",
            items: [],
            error: classifyBookingError(
              new ApiError("network"),
              "list-bookings",
            ),
          });
          return;
        }
        setListState({
          status: "error",
          items: [],
          error: classifyBookingError(error, "list-bookings"),
        });
        return;
      }
    }
  }, [customerIdentity]);

  const handleStatusChange = useCallback((next: LiveBookingStatus | "") => {
    setStatusFilter(next);
    syncBookingStatusUrl(next);
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      setStatusFilter(parseBookingStatusFromSearch(window.location.search));
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    if (!customerIdentity) {
      listControllerRef.current?.abort();
      return;
    }
    let active = true;
    void Promise.resolve().then(() => {
      if (active) return loadBookings();
    });
    return () => {
      active = false;
      listControllerRef.current?.abort();
    };
  }, [customerIdentity, loadBookings]);

  const rows = useMemo(() => {
    if (listState.status !== "ready") return [];
    return filterLiveBookings(listState.items, {
      status: statusFilter,
      query: appliedQuery,
    });
  }, [listState, statusFilter, appliedQuery]);

  if (boundary.mode !== "customer") {
    return <SessionFallback boundary={boundary} session={session} />;
  }

  const allBookings = listState.status === "ready" ? listState.items : [];
  const hasActiveFilter = statusFilter !== "" || appliedQuery.trim() !== "";

  return (
    <section
      className={styles.page}
      aria-labelledby="live-bookings-title"
      aria-busy={listState.status === "loading"}
    >
      <div className={styles.detailHeading}>
        <h1 id="live-bookings-title">{vi.booking.listTitle}</h1>
        <button
          type="button"
          className={styles.secondary}
          disabled={listState.status === "loading"}
          onClick={() => void loadBookings()}
        >
          {t.reloadList}
        </button>
      </div>
      <p className={styles.count}>{t.listSubtitle}</p>

      <label className={styles.search}>
        <Search aria-hidden="true" size={20} />
        <input
          type="search"
          value={searchInput}
          aria-label={vi.booking.searchLabel}
          placeholder={vi.booking.search}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(event) => {
            composingRef.current = false;
            const next = event.currentTarget.value;
            setSearchInput(next);
            setAppliedQuery(next);
          }}
          onChange={(event) => {
            const next = event.target.value;
            setSearchInput(next);
            if (!composingRef.current) {
              setAppliedQuery(next);
            }
          }}
        />
      </label>

      <div className={styles.filters} aria-label={vi.booking.columns.status}>
        <button
          type="button"
          aria-pressed={statusFilter === ""}
          onClick={() => handleStatusChange("")}
        >
          {vi.booking.all}
        </button>
        {LIVE_BOOKING_STATUSES.map((status) => (
          <button
            type="button"
            key={status}
            aria-pressed={statusFilter === status}
            onClick={() => handleStatusChange(status)}
          >
            {vi.booking.statuses[status]}
          </button>
        ))}
      </div>

      {listState.status === "loading" ? (
        <div className={styles.feedback}>
          <Skeleton label={t.loading} rows={4} />
        </div>
      ) : listState.status === "error" ? (
        <div className={styles.feedback} role="alert">
          <p>{t.errors[listState.error.code]}</p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => void loadBookings()}
            >
              {vi.booking.retry}
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className={styles.count} role="status">
            {formatMessage(vi.booking.listCount, { count: rows.length })}
          </p>
          {rows.length === 0 ? (
            <div className={styles.empty}>
              <p>
                {allBookings.length > 0 ? vi.booking.noResults : t.listEmpty}
              </p>
              {allBookings.length > 0 && hasActiveFilter && (
                <button
                  type="button"
                  className={styles.secondary}
                  onClick={() => {
                    handleStatusChange("");
                    setSearchInput("");
                    setAppliedQuery("");
                  }}
                >
                  {vi.booking.resetFilters}
                </button>
              )}
              <Link className={styles.primary} href="/discover" prefetch={false}>
                {vi.booking.discover}
              </Link>
            </div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    {Object.entries(vi.booking.columns).map(([key, label]) => (
                      <th key={key} scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((booking) => (
                    <tr key={booking.id}>
                      <td>#{booking.id}</td>
                      <td>
                        <div className={styles.serviceCell}>
                          <div>
                            {booking.service.name}
                            <small>{booking.provider.businessName}</small>
                          </div>
                        </div>
                      </td>
                      <td>{formatVietnamAppointment(booking.slot)}</td>
                      <td>{booking.pet.name}</td>
                      <td>
                        <LiveStatusBadge status={booking.status} />
                      </td>
                      <td>
                        <Link
                          className={styles.link}
                          href={`/bookings/${encodeURIComponent(booking.id)}`}
                          prefetch={false}
                          aria-label={formatMessage(vi.booking.detail, {
                            bookingId: booking.id,
                          })}
                        >
                          {vi.booking.view}
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function LiveBookingDetailPage({ bookingId }: { bookingId: string }) {
  const session = useSession();
  const t = vi.booking.live;
  const idValid = validId(bookingId);

  const [tracked, setTracked] = useState<{
    identity: string | null;
    status: LiveSessionSnapshot["status"];
    bookingId: string;
  }>(() => ({
    identity: sessionIdentityKey(session),
    status: session.status,
    bookingId,
  }));

  const [detailState, setDetailState] = useState<BookingDetailState>(() =>
    idValid
      ? INITIAL_DETAIL_STATE
      : { status: "not-found", data: null, error: null },
  );
  const [cancelState, setCancelState] = useState<LiveCancelState>(() =>
    createInitialCancelState(),
  );
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [reviewsState, setReviewsState] =
    useState<CustomerReviewsState>(INITIAL_REVIEWS_STATE);
  const [complaintsState, setComplaintsState] =
    useState<CustomerComplaintsState>(INITIAL_COMPLAINTS_STATE);
  const [reviewFlow, setReviewFlow] = useState<LiveReviewFlowState>(() =>
    createInitialReviewFlowState(),
  );
  const [reviewDialogOpen, setReviewDialogOpen] = useState(false);
  const [complaintFlow, setComplaintFlow] = useState<LiveComplaintFlowState>(
    () => createInitialComplaintFlowState(),
  );
  const [complaintDialogOpen, setComplaintDialogOpen] = useState(false);
  const [complaintDetailModal, setComplaintDetailModal] =
    useState<ComplaintDetailModalState>(CLOSED_COMPLAINT_DETAIL);
  const [pageNotice, setPageNotice] = useState<string | null>(null);
  const [dialogNotice, setDialogNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const cancelRef = useRef<LiveCancelState>(cancelState);
  const reviewFlowRef = useRef<LiveReviewFlowState>(reviewFlow);
  const complaintFlowRef = useRef<LiveComplaintFlowState>(complaintFlow);
  const detailControllerRef = useRef<AbortController | null>(null);
  const detailRevisionRef = useRef(0);
  const reviewsControllerRef = useRef<AbortController | null>(null);
  const reviewsRevisionRef = useRef(0);
  const complaintsControllerRef = useRef<AbortController | null>(null);
  const complaintsRevisionRef = useRef(0);
  const complaintDetailControllerRef = useRef<AbortController | null>(null);
  const complaintDetailRevisionRef = useRef(0);
  const cancelControllerRef = useRef<AbortController | null>(null);
  const cancelRequestSeqRef = useRef(0);
  const reviewMutationControllerRef = useRef<AbortController | null>(null);
  const reviewRequestSeqRef = useRef(0);
  const complaintMutationControllerRef = useRef<AbortController | null>(null);
  const complaintRequestSeqRef = useRef(0);
  const reasonRef = useRef<HTMLTextAreaElement | null>(null);

  const boundary = sessionBoundaryAction(tracked.identity, session);
  const sessionChanged =
    tracked.identity !== boundary.identity ||
    tracked.status !== session.status;
  const bookingIdChanged = tracked.bookingId !== bookingId;

  if (sessionChanged || bookingIdChanged) {
    setTracked({
      identity: boundary.identity,
      status: session.status,
      bookingId,
    });
    if (boundary.resetPrivateState || bookingIdChanged) {
      setDetailState(
        idValid
          ? INITIAL_DETAIL_STATE
          : { status: "not-found", data: null, error: null },
      );
      setCancelState(createInitialCancelState());
      setCancelDialogOpen(false);
      setReviewsState(INITIAL_REVIEWS_STATE);
      setComplaintsState(INITIAL_COMPLAINTS_STATE);
      setReviewFlow(createInitialReviewFlowState());
      setReviewDialogOpen(false);
      setComplaintFlow(createInitialComplaintFlowState());
      setComplaintDialogOpen(false);
      setComplaintDetailModal(CLOSED_COMPLAINT_DETAIL);
      setPageNotice(null);
      setDialogNotice(null);
    } else if (boundary.closeDialog) {
      setCancelState((current) =>
        resetCancelForSessionBoundary(current, boundary.identity),
      );
      setReviewDialogOpen(false);
      setComplaintDialogOpen(false);
      setComplaintDetailModal(CLOSED_COMPLAINT_DETAIL);
      setDialogNotice(null);
    }
  }

  useEffect(() => {
    cancelRef.current = cancelState;
  }, [cancelState]);

  useEffect(() => {
    reviewFlowRef.current = reviewFlow;
  }, [reviewFlow]);

  useEffect(() => {
    complaintFlowRef.current = complaintFlow;
  }, [complaintFlow]);

  const commitCancel = useCallback((next: LiveCancelState) => {
    cancelRef.current = next;
    setCancelState(next);
  }, []);

  const commitReviewFlow = useCallback((next: LiveReviewFlowState) => {
    reviewFlowRef.current = next;
    setReviewFlow(next);
  }, []);

  const commitComplaintFlow = useCallback((next: LiveComplaintFlowState) => {
    complaintFlowRef.current = next;
    setComplaintFlow(next);
  }, []);

  // Abort any in-flight mutation or reconcile request on identity/booking switch or unmount.
  useEffect(() => {
    return () => {
      cancelControllerRef.current?.abort();
      reviewMutationControllerRef.current?.abort();
      complaintMutationControllerRef.current?.abort();
      complaintDetailControllerRef.current?.abort();
    };
  }, [boundary.identity, bookingId]);

  const actor = activeCustomerActor(session);
  const customerIdentity =
    boundary.mode === "customer" ? boundary.identity : null;

  const loadDetail = useCallback(
    async (options: { preserveData?: boolean } = {}) => {
      if (!customerIdentity) return;
      if (!idValid) {
        setDetailState({ status: "not-found", data: null, error: null });
        return;
      }

      detailControllerRef.current?.abort();
      const controller = new AbortController();
      detailControllerRef.current = controller;
      const revision = ++detailRevisionRef.current;

      setDetailState((current) => {
        if (options.preserveData && current.status === "ready") {
          return current;
        }
        return {
          status: "loading",
          data: current.status === "ready" ? current.data : null,
          error: null,
        };
      });

      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const detail = await getMyBookingDetail(bookingId, {
            signal: controller.signal,
          });
          if (
            controller.signal.aborted ||
            revision !== detailRevisionRef.current ||
            sessionIdentityKey(snapshot()) !== customerIdentity
          ) {
            return;
          }
          setNow(Date.now());
          setDetailState({ status: "ready", data: detail, error: null });
          return;
        } catch (error) {
          if (
            controller.signal.aborted ||
            revision !== detailRevisionRef.current ||
            sessionIdentityKey(snapshot()) !== customerIdentity
          ) {
            return;
          }
          if (isRequestCancelled(error)) {
            if (attempt === 0) continue;
            if (!options.preserveData) {
              setDetailState({
                status: "error",
                data: null,
                error: classifyBookingError(
                  new ApiError("network"),
                  "get-booking",
                ),
              });
            }
            return;
          }
          const classified = classifyBookingError(error, "get-booking");
          if (classified.code === "BOOKING_NOT_FOUND") {
            setDetailState({ status: "not-found", data: null, error: null });
            return;
          }
          if (!options.preserveData) {
            setDetailState({ status: "error", data: null, error: classified });
          }
          return;
        }
      }
    },
    [bookingId, customerIdentity, idValid],
  );

  const loadMyReviews = useCallback(async () => {
    if (!customerIdentity || !idValid) return;
    reviewsControllerRef.current?.abort();
    const controller = new AbortController();
    reviewsControllerRef.current = controller;
    const revision = ++reviewsRevisionRef.current;

    setReviewsState((current) => ({
      status: "loading",
      items: current.items,
      error: null,
    }));

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const items = await listMyReviews({ signal: controller.signal });
        if (
          controller.signal.aborted ||
          revision !== reviewsRevisionRef.current ||
          sessionIdentityKey(snapshot()) !== customerIdentity
        ) {
          return;
        }
        setReviewsState({ status: "ready", items, error: null });
        return;
      } catch (error) {
        if (
          controller.signal.aborted ||
          revision !== reviewsRevisionRef.current ||
          sessionIdentityKey(snapshot()) !== customerIdentity
        ) {
          return;
        }
        if (isRequestCancelled(error)) {
          if (attempt === 0) continue;
          setReviewsState((current) => ({
            status: "error",
            items: current.items,
            error: classifyBookingError(
              new ApiError("network"),
              "list-my-reviews",
            ),
          }));
          return;
        }
        setReviewsState((current) => ({
          status: "error",
          items: current.items,
          error: classifyBookingError(error, "list-my-reviews"),
        }));
        return;
      }
    }
  }, [customerIdentity, idValid]);

  const loadMyComplaints = useCallback(async () => {
    if (!customerIdentity || !idValid) return;
    complaintsControllerRef.current?.abort();
    const controller = new AbortController();
    complaintsControllerRef.current = controller;
    const revision = ++complaintsRevisionRef.current;

    setComplaintsState((current) => ({
      status: "loading",
      items: current.items,
      error: null,
    }));

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const items = await listMyComplaints({ signal: controller.signal });
        if (
          controller.signal.aborted ||
          revision !== complaintsRevisionRef.current ||
          sessionIdentityKey(snapshot()) !== customerIdentity
        ) {
          return;
        }
        setComplaintsState({ status: "ready", items, error: null });
        return;
      } catch (error) {
        if (
          controller.signal.aborted ||
          revision !== complaintsRevisionRef.current ||
          sessionIdentityKey(snapshot()) !== customerIdentity
        ) {
          return;
        }
        if (isRequestCancelled(error)) {
          if (attempt === 0) continue;
          setComplaintsState((current) => ({
            status: "error",
            items: current.items,
            error: classifyBookingError(
              new ApiError("network"),
              "list-my-complaints",
            ),
          }));
          return;
        }
        setComplaintsState((current) => ({
          status: "error",
          items: current.items,
          error: classifyBookingError(error, "list-my-complaints"),
        }));
        return;
      }
    }
  }, [customerIdentity, idValid]);

  useEffect(() => {
    if (!customerIdentity || !idValid) {
      detailControllerRef.current?.abort();
      reviewsControllerRef.current?.abort();
      complaintsControllerRef.current?.abort();
      return;
    }
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      void loadDetail();
      void loadMyReviews();
      void loadMyComplaints();
    });
    return () => {
      active = false;
      detailControllerRef.current?.abort();
      reviewsControllerRef.current?.abort();
      complaintsControllerRef.current?.abort();
    };
  }, [customerIdentity, idValid, loadDetail, loadMyReviews, loadMyComplaints]);

  const cooldownUntil = Math.max(
    (cancelState.phase === "failed" || cancelState.phase === "unknown") &&
      cancelState.cooldownUntil !== null
      ? cancelState.cooldownUntil
      : 0,
    (reviewFlow.phase === "failed" || reviewFlow.phase === "unknown") &&
      reviewFlow.cooldownUntil !== null
      ? reviewFlow.cooldownUntil
      : 0,
    (complaintFlow.phase === "failed" || complaintFlow.phase === "unknown") &&
      complaintFlow.cooldownUntil !== null
      ? complaintFlow.cooldownUntil
      : 0,
  );

  useEffect(() => {
    if (cooldownUntil <= 0) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= cooldownUntil) clearInterval(timer);
    }, 500);
    return () => clearInterval(timer);
  }, [cooldownUntil]);

  const detail = detailState.status === "ready" ? detailState.data : null;
  const bookingReview = useMemo(
    () => (detail ? selectReviewForBooking(reviewsState.items, detail.id) : null),
    [detail, reviewsState.items],
  );
  const bookingComplaints = useMemo(
    () =>
      detail ? selectComplaintsForBooking(complaintsState.items, detail.id) : [],
    [detail, complaintsState.items],
  );
  const reviewEligibility = useMemo(
    () =>
      detail ? evaluateReviewEligibility(detail.status, bookingReview) : null,
    [detail, bookingReview],
  );
  const complaintEligibility = useMemo(
    () =>
      detail
        ? evaluateComplaintEligibility(detail.status, bookingComplaints)
        : null,
    [detail, bookingComplaints],
  );
  const eligibility = useMemo(
    () => (detail ? evaluateCancelEligibility(detail, now) : null),
    [detail, now],
  );

  // Refresh clock automatically when an eligible upcoming appointment reaches its start time.
  const upcomingStartMs =
    eligibility?.eligible && eligibility.slotStartMs > now
      ? eligibility.slotStartMs
      : null;

  useEffect(() => {
    if (upcomingStartMs === null) return;
    const delay = upcomingStartMs - Date.now() + 50;
    if (delay <= 0 || delay > 24 * 60 * 60 * 1000) return;
    const timer = setTimeout(() => {
      setNow(Date.now());
    }, delay);
    return () => clearTimeout(timer);
  }, [upcomingStartMs]);

  const dialogOpen =
    boundary.mode === "customer" &&
    cancelDialogOpen &&
    detail !== null &&
    isCancelDialogOpen(cancelState);
  const cancelInFlight = isCancelInFlight(cancelState);
  const pendingUnknownCancel =
    boundary.mode === "customer" &&
    detail !== null &&
    (cancelState.phase === "unknown" || cancelState.phase === "reconciling") &&
    cancelState.identity === boundary.identity &&
    cancelState.bookingId === detail.id
      ? cancelState
      : null;

  useEffect(() => {
    if (dialogOpen && cancelState.phase === "confirming") {
      reasonRef.current?.focus({ preventScroll: true });
    }
  }, [dialogOpen, cancelState.phase]);

  if (boundary.mode !== "customer") {
    return <SessionFallback boundary={boundary} session={session} />;
  }

  const cooldownMs = cancelCooldownRemainingMs(cancelState, now);
  const cooldownSeconds = Math.ceil(cooldownMs / 1000);
  const reviewCooldownSeconds = Math.ceil(
    reviewCooldownRemainingMs(reviewFlow, now) / 1000,
  );
  const complaintCooldownSeconds = Math.ceil(
    complaintCooldownRemainingMs(complaintFlow, now) / 1000,
  );
  const reviewInFlight = isReviewFlowInFlight(reviewFlow);
  const complaintInFlight = isComplaintFlowInFlight(complaintFlow);
  const pendingUnknownReview =
    boundary.mode === "customer" &&
    detail !== null &&
    (reviewFlow.phase === "unknown" || reviewFlow.phase === "reconciling") &&
    reviewFlow.identity === boundary.identity &&
    reviewFlow.bookingId === detail.id
      ? reviewFlow
      : null;
  const pendingUnknownComplaint =
    boundary.mode === "customer" &&
    detail !== null &&
    (complaintFlow.phase === "unknown" ||
      complaintFlow.phase === "reconciling") &&
    complaintFlow.identity === boundary.identity &&
    complaintFlow.bookingId === detail.id
      ? complaintFlow
      : null;
  const showReviewDialog =
    boundary.mode === "customer" &&
    reviewDialogOpen &&
    detail !== null &&
    reviewFlow.phase !== "idle" &&
    reviewFlow.phase !== "succeeded";
  const showComplaintDialog =
    boundary.mode === "customer" &&
    complaintDialogOpen &&
    detail !== null &&
    complaintFlow.phase !== "idle" &&
    complaintFlow.phase !== "succeeded";

  function handleOpenCancel() {
    if (!actor || !detail) return;
    if (
      shouldRestoreUnknownCancelOnOpen(
        cancelRef.current,
        actorIdentityKey(actor),
        detail.id,
      )
    ) {
      setDialogNotice(null);
      setCancelDialogOpen(true);
      return;
    }
    const timestamp = Date.now();
    setNow(timestamp);
    setDialogNotice(null);
    const opened = openCancelFlow(cancelRef.current, actor, detail, timestamp);
    if (opened.ok) {
      commitCancel(opened.state);
      setCancelDialogOpen(true);
    }
  }

  function handleCloseCancel() {
    if (isCancelInFlight(cancelRef.current)) return;
    setDialogNotice(null);
    const closed = closeCancelDialogSession({
      dialogOpen: cancelDialogOpen,
      cancelState: cancelRef.current,
    });
    commitCancel(closed.cancelState);
    setCancelDialogOpen(closed.dialogOpen);
  }

  async function refreshAfterConflict(
    expectedBookingId: string,
    expectedIdentity: string,
    controller: AbortController,
  ) {
    privateCache.invalidate(queryKeys.bookings.all());
    try {
      const refreshed = await getMyBookingDetail(expectedBookingId, {
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        sessionIdentityKey(snapshot()) !== expectedIdentity
      ) {
        return;
      }
      const timestamp = Date.now();
      setNow(timestamp);
      setDetailState({ status: "ready", data: refreshed, error: null });
      const synced = syncCancelWithRefreshedDetail(
        cancelRef.current,
        refreshed,
        timestamp,
      );
      if (synced.resolution === "already-cancelled") {
        commitCancel(synced.state);
        setCancelDialogOpen(false);
        setDialogNotice(null);
        setPageNotice(t.cancelConfirmedAfterSync);
      } else if (synced.resolution === "no-longer-cancellable") {
        commitCancel(synced.state);
        setCancelDialogOpen(false);
        setDialogNotice(null);
        setPageNotice(
          synced.reasonCode === "CANCEL_TIME"
            ? t.cancelSyncedTimePassed
            : formatMessage(t.cancelSyncedNotCancellable, {
                status: vi.booking.statuses[refreshed.status],
              }),
        );
      } else if (synced.resolution === "still-cancellable") {
        commitCancel(synced.state);
      }
    } catch (refreshError) {
      if (
        isRequestCancelled(refreshError) ||
        controller.signal.aborted ||
        sessionIdentityKey(snapshot()) !== expectedIdentity
      ) {
        return;
      }
      const classified = classifyBookingError(refreshError, "get-booking");
      if (classified.code === "BOOKING_NOT_FOUND") {
        commitCancel(createInitialCancelState());
        setCancelDialogOpen(false);
        setDialogNotice(null);
        setDetailState({ status: "not-found", data: null, error: null });
      }
    }
  }

  async function handleSubmitCancel(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!actor || !detail) return;
    if (isCancelInFlight(cancelRef.current)) return;

    const timestamp = Date.now();
    setNow(timestamp);
    const requestId = ++cancelRequestSeqRef.current;
    const begun = beginCancelSubmit(
      cancelRef.current,
      actor,
      detail,
      requestId,
      timestamp,
    );
    if (!begun.ok) {
      if (begun.reason === "INELIGIBLE") {
        commitCancel(begun.state);
        privateCache.invalidate(queryKeys.bookings.all());
        void loadDetail({ preserveData: true });
      }
      return;
    }

    setDialogNotice(null);
    commitCancel(begun.state);

    const expectedIdentity =
      begun.state.phase === "submitting" ? begun.state.identity : "";
    const targetBookingId = detail.id;

    cancelControllerRef.current?.abort();
    const controller = new AbortController();
    cancelControllerRef.current = controller;

    try {
      const updated = await cancelMyBooking(targetBookingId, begun.input, {
        signal: controller.signal,
      });
      const liveIdentity = sessionIdentityKey(snapshot());
      if (liveIdentity !== expectedIdentity) {
        return;
      }
      if (controller.signal.aborted) {
        const failedAt = Date.now();
        setNow(failedAt);
        commitCancel(
          recoverAbortedCancelState(cancelRef.current, liveIdentity, failedAt),
        );
        return;
      }
      const settled = settleCancelSubmit(
        cancelRef.current,
        requestId,
        expectedIdentity,
        { kind: "success", booking: updated },
      );
      commitCancel(settled);
      setCancelDialogOpen(false);
      setDialogNotice(null);
      setPageNotice(t.cancelSucceeded);
      setDetailState((current) =>
        current.status === "ready" && current.data.id === updated.id
          ? {
              status: "ready",
              data: { ...current.data, ...updated },
              error: null,
            }
          : current,
      );
      void loadDetail({ preserveData: true });
    } catch (error) {
      if (isRequestCancelled(error) || controller.signal.aborted) {
        const liveIdentity = sessionIdentityKey(snapshot());
        const failedAt = Date.now();
        setNow(failedAt);
        const recovered = recoverAbortedCancelState(
          cancelRef.current,
          liveIdentity,
          failedAt,
        );
        commitCancel(recovered);
        if (recovered.phase === "idle") {
          setCancelDialogOpen(false);
        }
        return;
      }
      if (sessionIdentityKey(snapshot()) !== expectedIdentity) {
        return;
      }
      const apiErr = toLiveCancelError(
        classifyBookingError(error, "cancel-booking"),
      );
      const failedAt = Date.now();
      setNow(failedAt);
      const settled = settleCancelSubmit(
        cancelRef.current,
        requestId,
        expectedIdentity,
        { kind: "error", error: apiErr, failedAt },
      );
      commitCancel(settled);

      if (apiErr.code === "BOOKING_NOT_FOUND") {
        privateCache.invalidate(queryKeys.bookings.all());
        commitCancel(createInitialCancelState());
        setCancelDialogOpen(false);
        setDialogNotice(null);
        setDetailState({ status: "not-found", data: null, error: null });
        return;
      }
      if (
        apiErr.code === "CANCEL_STATUS" ||
        apiErr.code === "CANCEL_TIME" ||
        apiErr.code === "BOOKING_CONFLICT"
      ) {
        await refreshAfterConflict(
          targetBookingId,
          expectedIdentity,
          controller,
        );
      }
    }
  }

  async function handleReconcileCancel() {
    if (!actor || !detail) return;
    if (isCancelInFlight(cancelRef.current)) return;

    const timestamp = Date.now();
    setNow(timestamp);
    const requestId = ++cancelRequestSeqRef.current;
    const begun = beginCancelReconcile(
      cancelRef.current,
      actor,
      requestId,
      timestamp,
    );
    if (!begun.ok) return;

    setDialogNotice(null);
    commitCancel(begun.state);

    const expectedIdentity =
      begun.state.phase === "reconciling" ? begun.state.identity : "";

    cancelControllerRef.current?.abort();
    const controller = new AbortController();
    cancelControllerRef.current = controller;

    try {
      const refreshed = await getMyBookingDetail(begun.bookingId, {
        signal: controller.signal,
      });
      const liveIdentity = sessionIdentityKey(snapshot());
      if (liveIdentity !== expectedIdentity) {
        return;
      }
      if (controller.signal.aborted) {
        const failedAt = Date.now();
        setNow(failedAt);
        commitCancel(
          recoverAbortedCancelState(cancelRef.current, liveIdentity, failedAt),
        );
        return;
      }
      const settledAt = Date.now();
      setNow(settledAt);
      setDetailState({ status: "ready", data: refreshed, error: null });

      const result = settleCancelReconcile(
        cancelRef.current,
        requestId,
        expectedIdentity,
        { kind: "detail", detail: refreshed },
        settledAt,
      );
      if (result.resolution === "ignored") return;
      commitCancel(result.state);
      if (result.resolution === "cancelled") {
        privateCache.invalidate(queryKeys.bookings.all());
        setCancelDialogOpen(false);
        setDialogNotice(null);
        setPageNotice(t.cancelConfirmedAfterSync);
      } else if (result.resolution === "source-observed") {
        setDialogNotice(null);
      } else if (result.resolution === "no-longer-cancellable") {
        privateCache.invalidate(queryKeys.bookings.all());
        setCancelDialogOpen(false);
        setDialogNotice(null);
        setPageNotice(
          result.reasonCode === "CANCEL_TIME"
            ? t.cancelSyncedTimePassed
            : formatMessage(t.cancelSyncedNotCancellable, {
                status: vi.booking.statuses[refreshed.status],
              }),
        );
      }
    } catch (error) {
      if (isRequestCancelled(error) || controller.signal.aborted) {
        const liveIdentity = sessionIdentityKey(snapshot());
        const failedAt = Date.now();
        setNow(failedAt);
        const recovered = recoverAbortedCancelState(
          cancelRef.current,
          liveIdentity,
          failedAt,
        );
        commitCancel(recovered);
        if (recovered.phase === "idle") {
          setCancelDialogOpen(false);
        }
        return;
      }
      if (sessionIdentityKey(snapshot()) !== expectedIdentity) {
        return;
      }
      const err = toLiveCancelError(classifyBookingError(error, "get-booking"));
      const failedAt = Date.now();
      setNow(failedAt);
      const result = settleCancelReconcile(
        cancelRef.current,
        requestId,
        expectedIdentity,
        { kind: "error", error: err, failedAt },
        failedAt,
      );
      if (result.resolution === "ignored") return;
      commitCancel(result.state);
      if (result.resolution === "terminal-error") {
        setCancelDialogOpen(false);
        setDialogNotice(null);
        if (err.code === "BOOKING_NOT_FOUND") {
          privateCache.invalidate(queryKeys.bookings.all());
          setDetailState({ status: "not-found", data: null, error: null });
        }
      }
    }
  }

  function handleOpenReviewDialog() {
    if (!actor || !detail) return;
    const opened = openReviewFlow(
      reviewFlowRef.current,
      actor,
      detail,
      bookingReview,
    );
    if (opened.ok) {
      commitReviewFlow(opened.state);
      setReviewDialogOpen(true);
    }
  }

  function handleCloseReviewDialog() {
    if (isReviewFlowInFlight(reviewFlowRef.current)) return;
    commitReviewFlow(closeReviewFlow(reviewFlowRef.current));
    setReviewDialogOpen(false);
  }

  async function handleSubmitReview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!actor || !detail) return;
    if (isReviewFlowInFlight(reviewFlowRef.current)) return;

    const timestamp = Date.now();
    setNow(timestamp);
    const requestId = ++reviewRequestSeqRef.current;
    const begun = beginReviewSubmit(
      reviewFlowRef.current,
      actor,
      detail,
      bookingReview,
      requestId,
      timestamp,
    );
    if (!begun.ok) {
      commitReviewFlow(begun.state);
      return;
    }

    commitReviewFlow(begun.state);
    const expectedIdentity =
      begun.state.phase === "submitting" ? begun.state.identity : "";
    const targetBookingId = detail.id;

    reviewMutationControllerRef.current?.abort();
    const controller = new AbortController();
    reviewMutationControllerRef.current = controller;

    try {
      const created = await createBookingReview(targetBookingId, begun.input, {
        signal: controller.signal,
      });
      const liveIdentity = sessionIdentityKey(snapshot());
      if (liveIdentity !== expectedIdentity) return;
      if (controller.signal.aborted) {
        const failedAt = Date.now();
        setNow(failedAt);
        commitReviewFlow(
          recoverAbortedReviewState(reviewFlowRef.current, liveIdentity, failedAt),
        );
        return;
      }
      const settled = settleReviewSubmit(
        reviewFlowRef.current,
        requestId,
        expectedIdentity,
        { kind: "success", review: created },
      );
      commitReviewFlow(settled);
      setReviewDialogOpen(false);
      setPageNotice(t.reviews.savedNotice);
      setReviewsState((current) => ({
        status: "ready",
        items: [
          created,
          ...current.items.filter((item) => item.id !== created.id),
        ],
        error: null,
      }));
      void loadMyReviews();
    } catch (error) {
      if (isRequestCancelled(error) || controller.signal.aborted) {
        const liveIdentity = sessionIdentityKey(snapshot());
        const failedAt = Date.now();
        setNow(failedAt);
        const recovered = recoverAbortedReviewState(
          reviewFlowRef.current,
          liveIdentity,
          failedAt,
        );
        commitReviewFlow(recovered);
        if (recovered.phase === "idle") setReviewDialogOpen(false);
        return;
      }
      if (sessionIdentityKey(snapshot()) !== expectedIdentity) return;
      const apiErr = classifyBookingError(error, "create-review");
      const failedAt = Date.now();
      setNow(failedAt);
      const settled = settleReviewSubmit(
        reviewFlowRef.current,
        requestId,
        expectedIdentity,
        { kind: "error", error: apiErr, failedAt },
      );
      commitReviewFlow(settled);

      if (apiErr.code === "ALREADY_REVIEWED") {
        privateCache.invalidate(queryKeys.reviews.all());
        try {
          const synced = await listMyReviews({ signal: controller.signal });
          if (
            controller.signal.aborted ||
            sessionIdentityKey(snapshot()) !== expectedIdentity
          ) {
            return;
          }
          setReviewsState({ status: "ready", items: synced, error: null });
          const existing = selectReviewForBooking(synced, targetBookingId);
          if (existing) {
            commitReviewFlow(createInitialReviewFlowState());
            setReviewDialogOpen(false);
            setPageNotice(t.reviews.alreadyReviewedSynced);
          }
        } catch {
          // Keep definite ALREADY_REVIEWED error visible in dialog if refresh fails.
        }
      }
    }
  }

  async function handleReconcileReview() {
    if (!actor || !detail) return;
    if (isReviewFlowInFlight(reviewFlowRef.current)) return;

    const timestamp = Date.now();
    setNow(timestamp);
    const requestId = ++reviewRequestSeqRef.current;
    const begun = beginReviewReconcile(
      reviewFlowRef.current,
      actor,
      requestId,
      timestamp,
    );
    if (!begun.ok) return;

    commitReviewFlow(begun.state);
    const expectedIdentity =
      begun.state.phase === "reconciling" ? begun.state.identity : "";

    reviewMutationControllerRef.current?.abort();
    const controller = new AbortController();
    reviewMutationControllerRef.current = controller;

    try {
      const reviews = await listMyReviews({ signal: controller.signal });
      const liveIdentity = sessionIdentityKey(snapshot());
      if (liveIdentity !== expectedIdentity) return;
      if (controller.signal.aborted) {
        const failedAt = Date.now();
        setNow(failedAt);
        commitReviewFlow(
          recoverAbortedReviewState(reviewFlowRef.current, liveIdentity, failedAt),
        );
        return;
      }
      setReviewsState({ status: "ready", items: reviews, error: null });
      const result = settleReviewReconcile(
        reviewFlowRef.current,
        requestId,
        expectedIdentity,
        { kind: "reviews", reviews },
      );
      if (result.resolution === "ignored") return;
      commitReviewFlow(result.state);
      if (result.resolution === "saved") {
        setReviewDialogOpen(false);
        setPageNotice(t.reviews.reconciledSaved);
      }
    } catch (error) {
      if (isRequestCancelled(error) || controller.signal.aborted) {
        const liveIdentity = sessionIdentityKey(snapshot());
        const failedAt = Date.now();
        setNow(failedAt);
        const recovered = recoverAbortedReviewState(
          reviewFlowRef.current,
          liveIdentity,
          failedAt,
        );
        commitReviewFlow(recovered);
        if (recovered.phase === "idle") setReviewDialogOpen(false);
        return;
      }
      if (sessionIdentityKey(snapshot()) !== expectedIdentity) return;
      const err = classifyBookingError(error, "list-my-reviews");
      const failedAt = Date.now();
      setNow(failedAt);
      const result = settleReviewReconcile(
        reviewFlowRef.current,
        requestId,
        expectedIdentity,
        { kind: "error", error: err, failedAt },
      );
      if (result.resolution === "ignored") return;
      commitReviewFlow(result.state);
      if (result.resolution === "terminal-error") {
        setReviewDialogOpen(false);
      }
    }
  }

  function handleOpenComplaintDialog() {
    if (!actor || !detail) return;
    const opened = openComplaintFlow(
      complaintFlowRef.current,
      actor,
      detail,
      bookingComplaints,
    );
    if (opened.ok) {
      commitComplaintFlow(opened.state);
      setComplaintDialogOpen(true);
    }
  }

  function handleCloseComplaintDialog() {
    if (isComplaintFlowInFlight(complaintFlowRef.current)) return;
    commitComplaintFlow(closeComplaintFlow(complaintFlowRef.current));
    setComplaintDialogOpen(false);
  }

  async function handleSubmitComplaint(
    event: React.FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    if (!actor || !detail) return;
    if (isComplaintFlowInFlight(complaintFlowRef.current)) return;

    const timestamp = Date.now();
    setNow(timestamp);
    const requestId = ++complaintRequestSeqRef.current;
    const begun = beginComplaintSubmit(
      complaintFlowRef.current,
      actor,
      detail,
      bookingComplaints,
      requestId,
      timestamp,
    );
    if (!begun.ok) {
      commitComplaintFlow(begun.state);
      return;
    }

    commitComplaintFlow(begun.state);
    const expectedIdentity =
      begun.state.phase === "submitting" ? begun.state.identity : "";
    const targetBookingId = detail.id;

    complaintMutationControllerRef.current?.abort();
    const controller = new AbortController();
    complaintMutationControllerRef.current = controller;

    try {
      const created = await createBookingComplaint(
        targetBookingId,
        begun.input,
        { signal: controller.signal },
      );
      const liveIdentity = sessionIdentityKey(snapshot());
      if (liveIdentity !== expectedIdentity) return;
      if (controller.signal.aborted) {
        const failedAt = Date.now();
        setNow(failedAt);
        commitComplaintFlow(
          recoverAbortedComplaintState(
            complaintFlowRef.current,
            liveIdentity,
            failedAt,
          ),
        );
        return;
      }
      const settled = settleComplaintSubmit(
        complaintFlowRef.current,
        requestId,
        expectedIdentity,
        { kind: "success", complaint: created },
      );
      commitComplaintFlow(settled);
      setComplaintDialogOpen(false);
      setPageNotice(
        formatMessage(t.complaints.savedNotice, { id: created.id }),
      );
      setComplaintsState((current) => ({
        status: "ready",
        items: [
          created,
          ...current.items.filter((item) => item.id !== created.id),
        ],
        error: null,
      }));
      void loadMyComplaints();
    } catch (error) {
      if (isRequestCancelled(error) || controller.signal.aborted) {
        const liveIdentity = sessionIdentityKey(snapshot());
        const failedAt = Date.now();
        setNow(failedAt);
        const recovered = recoverAbortedComplaintState(
          complaintFlowRef.current,
          liveIdentity,
          failedAt,
        );
        commitComplaintFlow(recovered);
        if (recovered.phase === "idle") setComplaintDialogOpen(false);
        return;
      }
      if (sessionIdentityKey(snapshot()) !== expectedIdentity) return;
      const apiErr = classifyBookingError(error, "create-complaint");
      const failedAt = Date.now();
      setNow(failedAt);
      const settled = settleComplaintSubmit(
        complaintFlowRef.current,
        requestId,
        expectedIdentity,
        { kind: "error", error: apiErr, failedAt },
      );
      commitComplaintFlow(settled);

      if (apiErr.code === "ACTIVE_COMPLAINT_EXISTS") {
        privateCache.invalidate(queryKeys.complaints.all());
        try {
          const synced = await listMyComplaints({ signal: controller.signal });
          if (
            controller.signal.aborted ||
            sessionIdentityKey(snapshot()) !== expectedIdentity
          ) {
            return;
          }
          setComplaintsState({ status: "ready", items: synced, error: null });
          commitComplaintFlow(createInitialComplaintFlowState());
          setComplaintDialogOpen(false);
          setPageNotice(t.complaints.activeExistsSynced);
        } catch {
          // Keep error visible inside dialog if sync fails.
        }
      }
    }
  }

  async function handleReconcileComplaint() {
    if (!actor || !detail) return;
    if (isComplaintFlowInFlight(complaintFlowRef.current)) return;

    const timestamp = Date.now();
    setNow(timestamp);
    const requestId = ++complaintRequestSeqRef.current;
    const begun = beginComplaintReconcile(
      complaintFlowRef.current,
      actor,
      requestId,
      timestamp,
    );
    if (!begun.ok) return;

    commitComplaintFlow(begun.state);
    const expectedIdentity =
      begun.state.phase === "reconciling" ? begun.state.identity : "";

    complaintMutationControllerRef.current?.abort();
    const controller = new AbortController();
    complaintMutationControllerRef.current = controller;

    try {
      const complaints = await listMyComplaints({ signal: controller.signal });
      const liveIdentity = sessionIdentityKey(snapshot());
      if (liveIdentity !== expectedIdentity) return;
      if (controller.signal.aborted) {
        const failedAt = Date.now();
        setNow(failedAt);
        commitComplaintFlow(
          recoverAbortedComplaintState(
            complaintFlowRef.current,
            liveIdentity,
            failedAt,
          ),
        );
        return;
      }
      setComplaintsState({ status: "ready", items: complaints, error: null });
      const result = settleComplaintReconcile(
        complaintFlowRef.current,
        requestId,
        expectedIdentity,
        { kind: "complaints", complaints },
      );
      if (result.resolution === "ignored") return;
      commitComplaintFlow(result.state);
      if (result.resolution === "saved") {
        setComplaintDialogOpen(false);
        setPageNotice(
          formatMessage(t.complaints.reconciledSaved, {
            id: result.complaint.id,
          }),
        );
      }
    } catch (error) {
      if (isRequestCancelled(error) || controller.signal.aborted) {
        const liveIdentity = sessionIdentityKey(snapshot());
        const failedAt = Date.now();
        setNow(failedAt);
        const recovered = recoverAbortedComplaintState(
          complaintFlowRef.current,
          liveIdentity,
          failedAt,
        );
        commitComplaintFlow(recovered);
        if (recovered.phase === "idle") setComplaintDialogOpen(false);
        return;
      }
      if (sessionIdentityKey(snapshot()) !== expectedIdentity) return;
      const err = classifyBookingError(error, "list-my-complaints");
      const failedAt = Date.now();
      setNow(failedAt);
      const result = settleComplaintReconcile(
        complaintFlowRef.current,
        requestId,
        expectedIdentity,
        { kind: "error", error: err, failedAt },
      );
      if (result.resolution === "ignored") return;
      commitComplaintFlow(result.state);
      if (result.resolution === "terminal-error") {
        setComplaintDialogOpen(false);
      }
    }
  }

  async function handleOpenComplaintDetail(complaint: LiveCustomerComplaint) {
    if (!customerIdentity) return;
    complaintDetailControllerRef.current?.abort();
    const controller = new AbortController();
    complaintDetailControllerRef.current = controller;
    const revision = ++complaintDetailRevisionRef.current;

    setComplaintDetailModal({
      status: "loading",
      complaintId: complaint.id,
      data: complaint,
      error: null,
    });

    try {
      const fresh = await getMyComplaintDetail(complaint.id, {
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        revision !== complaintDetailRevisionRef.current ||
        sessionIdentityKey(snapshot()) !== customerIdentity
      ) {
        return;
      }
      setComplaintDetailModal({
        status: "ready",
        complaintId: fresh.id,
        data: fresh,
        error: null,
      });
      setComplaintsState((current) =>
        current.status === "ready"
          ? {
              status: "ready",
              items: current.items.map((item) =>
                item.id === fresh.id ? fresh : item,
              ),
              error: null,
            }
          : current,
      );
    } catch (error) {
      if (
        isRequestCancelled(error) ||
        controller.signal.aborted ||
        revision !== complaintDetailRevisionRef.current ||
        sessionIdentityKey(snapshot()) !== customerIdentity
      ) {
        return;
      }
      setComplaintDetailModal({
        status: "error",
        complaintId: complaint.id,
        data: complaint,
        error: classifyBookingError(error, "get-my-complaint"),
      });
    }
  }

  function handleCloseComplaintDetail() {
    complaintDetailControllerRef.current?.abort();
    setComplaintDetailModal(CLOSED_COMPLAINT_DETAIL);
  }

  return (
    <section className={styles.page}>
      <Link className={styles.link} href="/bookings" prefetch={false}>
        {vi.booking.back}
      </Link>

      {detailState.status === "loading" ? (
        <div className={styles.feedback}>
          <Skeleton label={t.detailLoading} rows={5} />
        </div>
      ) : detailState.status === "error" ? (
        <div className={styles.feedback} role="alert">
          <p>{t.errors[detailState.error.code]}</p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => void loadDetail()}
            >
              {vi.booking.retry}
            </button>
          </div>
        </div>
      ) : detailState.status === "not-found" || !detail ? (
        <div className={styles.empty}>
          <h1>{t.detailNotFoundTitle}</h1>
          <p>{t.detailNotFoundDescription}</p>
          <Link className={styles.primary} href="/bookings" prefetch={false}>
            {vi.booking.back}
          </Link>
        </div>
      ) : (
        <article className={styles.detailCard}>
          <div className={styles.detailHeading}>
            <h1 id="live-booking-detail-title" tabIndex={-1}>
              {formatMessage(vi.booking.detail, { bookingId: detail.id })}
            </h1>
            <LiveStatusBadge status={detail.status} />
          </div>

          {pageNotice && (
            <p className={styles.notice} role="status">
              {pageNotice}
            </p>
          )}

          {!dialogOpen && pendingUnknownCancel && (
            <div className={styles.notice} role="alert">
              <p>
                <strong>{t.cancelUnknownTitle}</strong>
              </p>
              <p>{t.cancelUnknownDescription}</p>
              {pendingUnknownCancel.phase === "unknown" &&
                pendingUnknownCancel.reconcileNote && (
                  <p role="status">{pendingUnknownCancel.reconcileNote}</p>
                )}
              {pendingUnknownCancel.phase === "unknown" &&
                pendingUnknownCancel.reconcileError && (
                  <p className={styles.error}>
                    {t.errors[pendingUnknownCancel.reconcileError.code]}
                  </p>
                )}
              {cooldownSeconds > 0 && (
                <p role="status">
                  {formatMessage(t.cooldownWait, { seconds: cooldownSeconds })}
                </p>
              )}
              <div className={styles.actions}>
                <button
                  type="button"
                  className={styles.primary}
                  disabled={cancelInFlight || cooldownSeconds > 0}
                  onClick={() => void handleReconcileCancel()}
                >
                  {cancelInFlight
                    ? t.cancelReconciling
                    : t.cancelReconcileAction}
                </button>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={cancelInFlight}
                  onClick={() => setCancelDialogOpen(true)}
                >
                  {t.cancelReviewRequest}
                </button>
              </div>
            </div>
          )}

          <dl className={styles.facts}>
            <dt>{vi.booking.providerLabel}</dt>
            <dd>
              <Link
                className={styles.link}
                href={`/providers/${encodeURIComponent(detail.provider.id)}`}
                prefetch={false}
              >
                {detail.provider.businessName}
              </Link>
            </dd>
            <dt>{t.providerAddressLabel}</dt>
            <dd>{detail.provider.address}</dd>
            <dt>{vi.booking.serviceLabel}</dt>
            <dd>{detail.service.name}</dd>
            <dt>{vi.booking.durationLabel}</dt>
            <dd>
              {formatDuration(detail.service.durationMinutes)}
              <br />
              <small>{t.currentDurationHint}</small>
            </dd>
            <dt>{t.bookedPriceLabel}</dt>
            <dd>{formatPrice(detail.bookedPrice)}</dd>
            <dt>{vi.booking.appointmentLabel}</dt>
            <dd>
              {formatVietnamAppointment(detail.slot)} · {TIME_ZONE}
            </dd>
            <dt>{vi.booking.petLabel}</dt>
            <dd>
              {detail.pet.name} · {detail.pet.petType.name}
              {detail.pet.breed ? ` · ${detail.pet.breed}` : ""}
            </dd>
            <dt>{vi.booking.note}</dt>
            <dd>{detail.customerNote ?? "—"}</dd>
            <dt>{t.createdAtLabel}</dt>
            <dd>
              {formatVietnamDateTime(detail.createdAt)} · {TIME_ZONE}
            </dd>
          </dl>

          <div className={styles.actions}>
            {eligibility?.eligible && (
              <button
                type="button"
                className={styles.primary}
                onClick={handleOpenCancel}
              >
                {vi.booking.cancel}
              </button>
            )}
            {eligibility &&
              !eligibility.eligible &&
              eligibility.reasonCode === "CANCEL_TIME" && (
                <button
                  type="button"
                  className={styles.primary}
                  disabled
                  aria-describedby="live-cancel-locked-reason"
                >
                  {vi.booking.cancel}
                </button>
              )}
            <button
              type="button"
              className={styles.secondary}
              onClick={() => {
                void loadDetail();
                void loadMyReviews();
                void loadMyComplaints();
              }}
            >
              {t.reloadDetail}
            </button>
          </div>

          {eligibility &&
            !eligibility.eligible &&
            eligibility.reasonCode === "CANCEL_TIME" && (
              <p id="live-cancel-locked-reason">{t.cancelLockedByTime}</p>
            )}

          <section
            className={styles.feedbackSection}
            aria-labelledby="booking-review-section-title"
          >
            <div className={styles.sectionHeaderRow}>
              <h2 id="booking-review-section-title">
                {t.reviews.sectionTitle}
              </h2>
              {reviewEligibility?.eligible && !pendingUnknownReview && (
                <button
                  type="button"
                  className={styles.primary}
                  onClick={handleOpenReviewDialog}
                >
                  {t.reviews.openAction}
                </button>
              )}
            </div>

            {!showReviewDialog && pendingUnknownReview && (
              <div className={styles.notice} role="alert">
                <p>
                  <strong>{t.reviews.unknownTitle}</strong>
                </p>
                <p>{t.reviews.unknownDescription}</p>
                {pendingUnknownReview.phase === "unknown" &&
                  pendingUnknownReview.reconcileNote && (
                    <p role="status">{pendingUnknownReview.reconcileNote}</p>
                  )}
                {pendingUnknownReview.phase === "unknown" &&
                  pendingUnknownReview.reconcileError && (
                    <p className={styles.error}>
                      {t.errors[pendingUnknownReview.reconcileError.code]}
                    </p>
                  )}
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.primary}
                    disabled={reviewInFlight || reviewCooldownSeconds > 0}
                    onClick={() => void handleReconcileReview()}
                  >
                    {reviewInFlight
                      ? t.reviews.reconciling
                      : t.reviews.reconcileAction}
                  </button>
                  <button
                    type="button"
                    className={styles.secondary}
                    disabled={reviewInFlight}
                    onClick={() => setReviewDialogOpen(true)}
                  >
                    {t.reviews.reviewRequestAction}
                  </button>
                </div>
              </div>
            )}

            {reviewsState.status === "loading" && !bookingReview ? (
              <p className={styles.count} role="status">
                {t.reviews.loading}
              </p>
            ) : reviewsState.status === "error" && !bookingReview ? (
              <div className={styles.error} role="alert">
                <p>{t.reviews.loadError}</p>
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.secondary}
                    onClick={() => void loadMyReviews()}
                  >
                    {t.reviews.retry}
                  </button>
                </div>
              </div>
            ) : bookingReview ? (
              <div className={styles.feedbackCard} data-review-id={bookingReview.id}>
                <div className={styles.feedbackCardHead}>
                  <span
                    className={styles.starDisplay}
                    aria-label={formatMessage(t.reviews.starOption, {
                      count: bookingReview.rating,
                    })}
                  >
                    {"★".repeat(bookingReview.rating)}
                    {"☆".repeat(5 - bookingReview.rating)}{" "}
                    <strong>
                      {formatMessage(t.reviews.ratingSummary, {
                        rating: bookingReview.rating,
                      })}
                    </strong>
                  </span>
                  <time dateTime={bookingReview.createdAt} className={styles.count}>
                    {formatMessage(t.reviews.submittedAt, {
                      time: `${formatVietnamDateTime(bookingReview.createdAt)} · ${TIME_ZONE}`,
                    })}
                  </time>
                </div>
                {!bookingReview.isVisible && (
                  <p className={styles.warningBanner} role="status">
                    {t.reviews.hiddenNotice}
                  </p>
                )}
                <p className={styles.multilineText}>
                  {bookingReview.comment ?? t.reviews.noComment}
                </p>
                {bookingReview.providerResponse !== null &&
                  bookingReview.respondedAt !== null && (
                    <div className={styles.providerReplyBox}>
                      <div className={styles.feedbackCardHead}>
                        <strong>{t.reviews.providerResponseTitle}</strong>
                        <time
                          dateTime={bookingReview.respondedAt}
                          className={styles.count}
                        >
                          {formatMessage(t.reviews.providerResponseAt, {
                            time: `${formatVietnamDateTime(bookingReview.respondedAt)} · ${TIME_ZONE}`,
                          })}
                        </time>
                      </div>
                      <p className={styles.multilineText}>
                        {bookingReview.providerResponse}
                      </p>
                    </div>
                  )}
              </div>
            ) : detail.status !== "COMPLETED" ? (
              <p className={styles.count}>{t.reviews.notCompletedHint}</p>
            ) : null}
          </section>

          <section
            className={styles.feedbackSection}
            aria-labelledby="booking-complaint-section-title"
          >
            <div className={styles.sectionHeaderRow}>
              <h2 id="booking-complaint-section-title">
                {t.complaints.sectionTitle}
              </h2>
              {detail.status !== "PENDING_CONFIRMATION" && (
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={
                    !complaintEligibility?.eligible ||
                    Boolean(pendingUnknownComplaint)
                  }
                  onClick={handleOpenComplaintDialog}
                >
                  {t.complaints.openAction}
                </button>
              )}
            </div>

            {detail.status === "PENDING_CONFIRMATION" && (
              <p className={styles.count}>{t.complaints.pendingNotEligible}</p>
            )}

            {complaintEligibility?.reason === "ACTIVE_COMPLAINT_EXISTS" && (
              <p className={styles.notice} role="status">
                {t.complaints.activeBlockedNotice}
              </p>
            )}

            {!showComplaintDialog && pendingUnknownComplaint && (
              <div className={styles.notice} role="alert">
                <p>
                  <strong>{t.complaints.unknownTitle}</strong>
                </p>
                <p>{t.complaints.unknownDescription}</p>
                {pendingUnknownComplaint.phase === "unknown" &&
                  pendingUnknownComplaint.reconcileNote && (
                    <p role="status">{pendingUnknownComplaint.reconcileNote}</p>
                  )}
                {pendingUnknownComplaint.phase === "unknown" &&
                  pendingUnknownComplaint.reconcileError && (
                    <p className={styles.error}>
                      {t.errors[pendingUnknownComplaint.reconcileError.code]}
                    </p>
                  )}
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.primary}
                    disabled={complaintInFlight || complaintCooldownSeconds > 0}
                    onClick={() => void handleReconcileComplaint()}
                  >
                    {complaintInFlight
                      ? t.complaints.reconciling
                      : t.complaints.reconcileAction}
                  </button>
                  <button
                    type="button"
                    className={styles.secondary}
                    disabled={complaintInFlight}
                    onClick={() => setComplaintDialogOpen(true)}
                  >
                    {t.complaints.reviewRequestAction}
                  </button>
                </div>
              </div>
            )}

            {complaintsState.status === "loading" &&
            bookingComplaints.length === 0 ? (
              <p className={styles.count} role="status">
                {t.complaints.loading}
              </p>
            ) : complaintsState.status === "error" &&
              bookingComplaints.length === 0 ? (
              <div className={styles.error} role="alert">
                <p>{t.complaints.loadError}</p>
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.secondary}
                    onClick={() => void loadMyComplaints()}
                  >
                    {t.complaints.retry}
                  </button>
                </div>
              </div>
            ) : bookingComplaints.length === 0 ? (
              <p className={styles.count}>{t.complaints.empty}</p>
            ) : (
              <ul className={styles.complaintList}>
                {bookingComplaints.map((complaint) => (
                  <li
                    key={complaint.id}
                    className={styles.feedbackCard}
                    data-complaint-id={complaint.id}
                  >
                    <div className={styles.feedbackCardHead}>
                      <strong>
                        {formatMessage(t.complaints.itemHeading, {
                          id: complaint.id,
                        })}
                      </strong>
                      <LiveComplaintStatusBadge status={complaint.status} />
                    </div>
                    <p className={styles.multilineText}>{complaint.reason}</p>
                    <p className={styles.count}>
                      {formatMessage(t.complaints.createdAt, {
                        time: `${formatVietnamDateTime(complaint.createdAt)} · ${TIME_ZONE}`,
                      })}
                    </p>
                    {complaint.adminNote !== null && (
                      <div className={styles.providerReplyBox}>
                        <strong>{t.complaints.adminNoteLabel}</strong>
                        <p className={styles.multilineText}>
                          {complaint.adminNote}
                        </p>
                      </div>
                    )}
                    {complaint.resolvedAt !== null && (
                      <p className={styles.count}>
                        {formatMessage(t.complaints.resolvedAt, {
                          time: `${formatVietnamDateTime(complaint.resolvedAt)} · ${TIME_ZONE}`,
                        })}
                      </p>
                    )}
                    <div className={styles.actions}>
                      <button
                        type="button"
                        className={styles.secondary}
                        onClick={() => void handleOpenComplaintDetail(complaint)}
                      >
                        {t.complaints.viewDetailAction}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <h2>{vi.booking.timeline}</h2>
          {detail.statusLogs.length === 0 ? (
            <p className={styles.count}>{t.noStatusLogs}</p>
          ) : (
            <ol className={styles.timeline}>
              {detail.statusLogs.map((log) => (
                <li key={log.id}>
                  {log.oldStatus === null
                    ? vi.booking.statuses[log.newStatus]
                    : formatMessage(t.statusTransition, {
                        from: vi.booking.statuses[log.oldStatus],
                        to: vi.booking.statuses[log.newStatus],
                      })}
                  <time dateTime={log.createdAt}>
                    {formatVietnamDateTime(log.createdAt)} · {TIME_ZONE}
                  </time>
                  {log.reason && (
                    <p>{formatMessage(t.logReason, { reason: log.reason })}</p>
                  )}
                </li>
              ))}
            </ol>
          )}
        </article>
      )}

      {dialogOpen && detail && (
        <CustomerDialog
          title={formatMessage(vi.booking.cancelTitle, {
            bookingId: detail.id,
          })}
          description={t.cancelDescription}
          busy={cancelInFlight}
          onClose={handleCloseCancel}
          returnFocusId="live-booking-detail-title"
        >
          {cancelState.phase === "unknown" ||
          cancelState.phase === "reconciling" ? (
            <div className={styles.steps}>
              <div className={styles.notice} role="status">
                <p>
                  <strong>{t.cancelUnknownTitle}</strong>
                </p>
                <p>{t.cancelUnknownDescription}</p>
              </div>
              {cancelState.phase === "unknown" && cancelState.reconcileNote && (
                <p className={styles.notice} role="status">
                  {cancelState.reconcileNote}
                </p>
              )}
              <label className={styles.field}>
                {vi.booking.reasonOptional}
                <textarea value={cancelState.reason} disabled readOnly />
              </label>
              {cancelState.phase === "unknown" &&
                cancelState.reconcileError && (
                  <p className={styles.error} role="alert">
                    {t.errors[cancelState.reconcileError.code]}
                  </p>
                )}
              {cooldownSeconds > 0 && (
                <p role="status">
                  {formatMessage(t.cooldownWait, { seconds: cooldownSeconds })}
                </p>
              )}
              <div className={styles.dialogActions}>
                <button
                  type="button"
                  className={styles.primary}
                  disabled={cancelInFlight || cooldownSeconds > 0}
                  onClick={() => void handleReconcileCancel()}
                >
                  {cancelState.phase === "reconciling"
                    ? t.cancelReconciling
                    : t.cancelReconcileAction}
                </button>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={cancelInFlight}
                  onClick={handleCloseCancel}
                >
                  {vi.booking.close}
                </button>
              </div>
            </div>
          ) : (
            <form
              className={styles.steps}
              onSubmit={(event) => void handleSubmitCancel(event)}
              aria-busy={cancelInFlight}
            >
              {dialogNotice && (
                <p className={styles.notice} role="status">
                  {dialogNotice}
                </p>
              )}
              <label className={styles.field}>
                {vi.booking.reasonOptional}
                <textarea
                  ref={reasonRef}
                  value={
                    cancelState.phase === "confirming" ||
                    cancelState.phase === "submitting" ||
                    cancelState.phase === "failed"
                      ? cancelState.reason
                      : ""
                  }
                  placeholder={t.cancelReasonPlaceholder}
                  disabled={
                    cancelInFlight ||
                    (cancelState.phase === "failed" && !cancelState.canRetry)
                  }
                  onChange={(event) =>
                    commitCancel(
                      updateCancelReason(cancelRef.current, event.target.value),
                    )
                  }
                />
              </label>
              {cancelState.phase === "failed" && (
                <p className={styles.error} role="alert">
                  {t.errors[cancelState.error.code]}
                </p>
              )}
              {cooldownSeconds > 0 && (
                <p role="status">
                  {formatMessage(t.cooldownWait, { seconds: cooldownSeconds })}
                </p>
              )}
              <div className={styles.dialogActions}>
                <button
                  type="submit"
                  className={styles.primary}
                  disabled={
                    cancelInFlight ||
                    cooldownSeconds > 0 ||
                    (cancelState.phase === "failed" && !cancelState.canRetry)
                  }
                >
                  {cancelState.phase === "submitting"
                    ? vi.booking.working
                    : vi.booking.confirmCancel}
                </button>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={cancelInFlight}
                  onClick={handleCloseCancel}
                >
                  {vi.booking.keep}
                </button>
              </div>
            </form>
          )}
        </CustomerDialog>
      )}

      {showReviewDialog && detail && (
        <CustomerDialog
          title={formatMessage(t.reviews.dialogTitle, {
            bookingId: detail.id,
          })}
          description={t.reviews.dialogDescription}
          busy={reviewInFlight}
          onClose={handleCloseReviewDialog}
          returnFocusId="live-booking-detail-title"
        >
          {reviewFlow.phase === "unknown" ||
          reviewFlow.phase === "reconciling" ? (
            <div className={styles.steps}>
              <div className={styles.notice} role="status">
                <p>
                  <strong>{t.reviews.unknownTitle}</strong>
                </p>
                <p>{t.reviews.unknownDescription}</p>
              </div>
              {reviewFlow.phase === "unknown" && reviewFlow.reconcileNote && (
                <p className={styles.notice} role="status">
                  {reviewFlow.reconcileNote}
                </p>
              )}
              <p className={styles.starDisplay}>
                {"★".repeat(reviewFlow.rating)}
                {"☆".repeat(5 - reviewFlow.rating)}{" "}
                <strong>
                  {formatMessage(t.reviews.ratingSummary, {
                    rating: reviewFlow.rating,
                  })}
                </strong>
              </p>
              <label className={styles.field}>
                {t.reviews.commentLabel}
                <textarea value={reviewFlow.comment} disabled readOnly />
              </label>
              {reviewFlow.phase === "unknown" && reviewFlow.reconcileError && (
                <p className={styles.error} role="alert">
                  {t.errors[reviewFlow.reconcileError.code]}
                </p>
              )}
              {reviewCooldownSeconds > 0 && (
                <p role="status">
                  {formatMessage(t.cooldownWait, {
                    seconds: reviewCooldownSeconds,
                  })}
                </p>
              )}
              <div className={styles.dialogActions}>
                <button
                  type="button"
                  className={styles.primary}
                  disabled={reviewInFlight || reviewCooldownSeconds > 0}
                  onClick={() => void handleReconcileReview()}
                >
                  {reviewFlow.phase === "reconciling"
                    ? t.reviews.reconciling
                    : t.reviews.reconcileAction}
                </button>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={reviewInFlight}
                  onClick={handleCloseReviewDialog}
                >
                  {t.reviews.closeAction}
                </button>
              </div>
            </div>
          ) : (
            <form
              className={styles.steps}
              onSubmit={(event) => void handleSubmitReview(event)}
              aria-busy={reviewInFlight}
            >
              <fieldset className={styles.starFieldset}>
                <legend>{t.reviews.ratingLabel}</legend>
                <div className={styles.starButtons}>
                  {[1, 2, 3, 4, 5].map((star) => {
                    const selected =
                      (reviewFlow.phase === "editing" ||
                        reviewFlow.phase === "submitting" ||
                        reviewFlow.phase === "failed") &&
                      reviewFlow.rating === star;
                    return (
                      <button
                        key={star}
                        type="button"
                        className={styles.starButton}
                        aria-pressed={selected}
                        disabled={
                          reviewInFlight ||
                          (reviewFlow.phase === "failed" && !reviewFlow.canRetry)
                        }
                        onClick={() =>
                          commitReviewFlow(
                            updateReviewDraft(reviewFlowRef.current, {
                              rating: star,
                            }),
                          )
                        }
                      >
                        {formatMessage(t.reviews.starOption, { count: star })}
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              <label className={styles.field}>
                {t.reviews.commentLabel}
                <textarea
                  value={
                    reviewFlow.phase === "editing" ||
                    reviewFlow.phase === "submitting" ||
                    reviewFlow.phase === "failed"
                      ? reviewFlow.comment
                      : ""
                  }
                  placeholder={t.reviews.commentPlaceholder}
                  disabled={
                    reviewInFlight ||
                    (reviewFlow.phase === "failed" && !reviewFlow.canRetry)
                  }
                  onChange={(event) =>
                    commitReviewFlow(
                      updateReviewDraft(reviewFlowRef.current, {
                        comment: event.target.value,
                      }),
                    )
                  }
                />
              </label>

              {reviewFlow.phase === "editing" && reviewFlow.validationError && (
                <p className={styles.error} role="alert">
                  {reviewFlow.validationError}
                </p>
              )}
              {reviewFlow.phase === "failed" && (
                <p className={styles.error} role="alert">
                  {t.errors[reviewFlow.error.code]}
                </p>
              )}
              {reviewCooldownSeconds > 0 && (
                <p role="status">
                  {formatMessage(t.cooldownWait, {
                    seconds: reviewCooldownSeconds,
                  })}
                </p>
              )}

              <div className={styles.dialogActions}>
                <button
                  type="submit"
                  className={styles.primary}
                  disabled={
                    reviewInFlight ||
                    reviewCooldownSeconds > 0 ||
                    (reviewFlow.phase === "failed" && !reviewFlow.canRetry)
                  }
                >
                  {reviewFlow.phase === "submitting"
                    ? t.reviews.submitting
                    : t.reviews.submitAction}
                </button>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={reviewInFlight}
                  onClick={handleCloseReviewDialog}
                >
                  {t.reviews.closeAction}
                </button>
              </div>
            </form>
          )}
        </CustomerDialog>
      )}

      {showComplaintDialog && detail && (
        <CustomerDialog
          title={formatMessage(t.complaints.dialogTitle, {
            bookingId: detail.id,
          })}
          description={t.complaints.dialogDescription}
          busy={complaintInFlight}
          onClose={handleCloseComplaintDialog}
          returnFocusId="live-booking-detail-title"
        >
          {complaintFlow.phase === "unknown" ||
          complaintFlow.phase === "reconciling" ? (
            <div className={styles.steps}>
              <div className={styles.notice} role="status">
                <p>
                  <strong>{t.complaints.unknownTitle}</strong>
                </p>
                <p>{t.complaints.unknownDescription}</p>
              </div>
              {complaintFlow.phase === "unknown" &&
                complaintFlow.reconcileNote && (
                  <p className={styles.notice} role="status">
                    {complaintFlow.reconcileNote}
                  </p>
                )}
              <label className={styles.field}>
                {t.complaints.reasonLabel}
                <textarea value={complaintFlow.reason} disabled readOnly />
              </label>
              {complaintFlow.phase === "unknown" &&
                complaintFlow.reconcileError && (
                  <p className={styles.error} role="alert">
                    {t.errors[complaintFlow.reconcileError.code]}
                  </p>
                )}
              {complaintCooldownSeconds > 0 && (
                <p role="status">
                  {formatMessage(t.cooldownWait, {
                    seconds: complaintCooldownSeconds,
                  })}
                </p>
              )}
              <div className={styles.dialogActions}>
                <button
                  type="button"
                  className={styles.primary}
                  disabled={complaintInFlight || complaintCooldownSeconds > 0}
                  onClick={() => void handleReconcileComplaint()}
                >
                  {complaintFlow.phase === "reconciling"
                    ? t.complaints.reconciling
                    : t.complaints.reconcileAction}
                </button>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={complaintInFlight}
                  onClick={handleCloseComplaintDialog}
                >
                  {t.complaints.closeAction}
                </button>
              </div>
            </div>
          ) : (
            <form
              className={styles.steps}
              onSubmit={(event) => void handleSubmitComplaint(event)}
              aria-busy={complaintInFlight}
            >
              <label className={styles.field}>
                {t.complaints.reasonLabel}
                <textarea
                  value={
                    complaintFlow.phase === "editing" ||
                    complaintFlow.phase === "submitting" ||
                    complaintFlow.phase === "failed"
                      ? complaintFlow.reason
                      : ""
                  }
                  placeholder={t.complaints.reasonPlaceholder}
                  maxLength={COMPLAINT_REASON_MAX_LENGTH}
                  disabled={
                    complaintInFlight ||
                    (complaintFlow.phase === "failed" &&
                      !complaintFlow.canRetry)
                  }
                  onChange={(event) =>
                    commitComplaintFlow(
                      updateComplaintReason(
                        complaintFlowRef.current,
                        event.target.value,
                      ),
                    )
                  }
                />
                <small className={styles.count}>
                  {formatMessage(t.complaints.counter, {
                    count:
                      complaintFlow.phase === "editing" ||
                      complaintFlow.phase === "submitting" ||
                      complaintFlow.phase === "failed"
                        ? complaintFlow.reason.trim().length
                        : 0,
                    max: COMPLAINT_REASON_MAX_LENGTH,
                  })}
                </small>
              </label>

              {complaintFlow.phase === "editing" &&
                complaintFlow.validationError && (
                  <p className={styles.error} role="alert">
                    {complaintFlow.validationError}
                  </p>
                )}
              {complaintFlow.phase === "failed" && (
                <p className={styles.error} role="alert">
                  {t.errors[complaintFlow.error.code]}
                </p>
              )}
              {complaintCooldownSeconds > 0 && (
                <p role="status">
                  {formatMessage(t.cooldownWait, {
                    seconds: complaintCooldownSeconds,
                  })}
                </p>
              )}

              <div className={styles.dialogActions}>
                <button
                  type="submit"
                  className={styles.primary}
                  disabled={
                    complaintInFlight ||
                    complaintCooldownSeconds > 0 ||
                    (complaintFlow.phase === "failed" &&
                      !complaintFlow.canRetry)
                  }
                >
                  {complaintFlow.phase === "submitting"
                    ? t.complaints.submitting
                    : t.complaints.submitAction}
                </button>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={complaintInFlight}
                  onClick={handleCloseComplaintDialog}
                >
                  {t.complaints.closeAction}
                </button>
              </div>
            </form>
          )}
        </CustomerDialog>
      )}

      {complaintDetailModal.status !== "closed" && (
        <CustomerDialog
          title={formatMessage(t.complaints.detailDialogTitle, {
            id: complaintDetailModal.complaintId,
          })}
          description={t.complaints.detailDialogDescription}
          busy={complaintDetailModal.status === "loading"}
          onClose={handleCloseComplaintDetail}
          returnFocusId="live-booking-detail-title"
        >
          <div className={styles.steps}>
            {complaintDetailModal.status === "loading" && (
              <p className={styles.count} role="status">
                {t.complaints.detailLoading}
              </p>
            )}
            {complaintDetailModal.status === "error" && (
              <div className={styles.error} role="alert">
                <p>{t.errors[complaintDetailModal.error.code]}</p>
                {complaintDetailModal.data && (
                  <button
                    type="button"
                    className={styles.secondary}
                    onClick={() =>
                      void handleOpenComplaintDetail(complaintDetailModal.data!)
                    }
                  >
                    {t.complaints.detailRetry}
                  </button>
                )}
              </div>
            )}
            {complaintDetailModal.data && (
              <dl className={styles.facts}>
                <dt>{t.statusLabel}</dt>
                <dd>
                  <LiveComplaintStatusBadge
                    status={complaintDetailModal.data.status}
                  />
                </dd>
                <dt>{t.complaints.reasonLabel}</dt>
                <dd className={styles.multilineText}>
                  {complaintDetailModal.data.reason}
                </dd>
                <dt>{t.complaints.adminNoteLabel}</dt>
                <dd className={styles.multilineText}>
                  {complaintDetailModal.data.adminNote ?? "—"}
                </dd>
                <dt>{t.createdAtLabel}</dt>
                <dd>
                  {formatVietnamDateTime(complaintDetailModal.data.createdAt)} ·{" "}
                  {TIME_ZONE}
                </dd>
                {complaintDetailModal.data.resolvedAt && (
                  <>
                    <dt>{t.complaints.resolvedAt.replace(" {time}", "")}</dt>
                    <dd>
                      {formatVietnamDateTime(
                        complaintDetailModal.data.resolvedAt,
                      )}{" "}
                      · {TIME_ZONE}
                    </dd>
                  </>
                )}
              </dl>
            )}
            <div className={styles.dialogActions}>
              <button
                type="button"
                className={styles.secondary}
                disabled={complaintDetailModal.status === "loading"}
                onClick={handleCloseComplaintDetail}
              >
                {t.complaints.closeAction}
              </button>
            </div>
          </div>
        </CustomerDialog>
      )}
    </section>
  );
}
