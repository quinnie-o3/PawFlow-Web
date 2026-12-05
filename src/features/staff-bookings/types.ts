import type { RoleResourceState } from "../../lib/auth/roleBoundary";
import type {
  ProviderApiErrorInfo,
  ProviderBooking,
  ProviderBookingDetail,
  ProviderBookingStatus,
  ProviderBookingStatusLog,
} from "../provider-workspace/liveApi";

export type StaffBooking = ProviderBooking;
export type StaffBookingDetail = ProviderBookingDetail;
export type StaffBookingStatus = ProviderBookingStatus;
export type StaffBookingStatusLog = ProviderBookingStatusLog;

export type StaffBookingAction = "confirm" | "reject" | "complete" | "no-show";

export type StaffBookingFilters = Readonly<{
  query: string;
  status: StaffBookingStatus | "all";
  fromDate: string;
  toDate: string;
}>;

export type StaffBookingActionOption = Readonly<{
  action: StaffBookingAction;
  targetStatus: StaffBookingStatus;
  label: string;
  hasReasonField: boolean;
}>;

export type StaffBookingTimeNoticeKind =
  | "no-show-before-start"
  | "complete-before-start"
  | "complete-before-end"
  | null;

export type StaffBookingFeedbackTone = "success" | "warning" | "error";

export type StaffBookingFeedback = Readonly<{
  bookingId: string | null;
  tone: StaffBookingFeedbackTone;
  message: string;
}>;

export type StaffPendingMutationMetadata = Readonly<{
  bookingId: string;
  action: StaffBookingAction;
  reason: string;
  openedAtMs: number;
}>;

export type StaffBookingDraftPhase =
  | "idle"
  | "confirming"
  | "submitting"
  | "unknown"
  | "reconciling";

export type StaffBookingDraftState = Readonly<{
  identity: string | null;
  bookingId: string | null;
  action: StaffBookingAction | null;
  reason: string;
  openedAtMs: number | null;
  phase: StaffBookingDraftPhase;
  error: ProviderApiErrorInfo | null;
  reconcileError: ProviderApiErrorInfo | null;
}>;

export type StaffBookingListState = RoleResourceState<
  readonly StaffBooking[],
  ProviderApiErrorInfo
>;

export type StaffBookingDetailState = RoleResourceState<
  StaffBookingDetail,
  ProviderApiErrorInfo
>;

export type StaffBookingReconcileOutcome =
  | "applied"
  | "source-observed"
  | "changed-elsewhere";

export type StaffForbiddenRoleState = "none" | "syncing" | "stuck";
