import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { vi } from "../../../lib/locale";
import type { ProviderApiErrorInfo } from "../../provider-workspace/liveApi";
import type {
  StaffBooking,
  StaffBookingDetail,
  StaffBookingDetailState,
  StaffBookingDraftState,
} from "../types";
import StaffBookingDetails from "./StaffBookingDetails";

const sampleBooking: StaffBooking = {
  id: "5001",
  status: "CONFIRMED",
  bookedPrice: "420000.00",
  customerNote: "Bé hơi sợ nước lạnh",
  createdAt: "2026-11-20T02:00:00.000Z",
  updatedAt: "2026-11-20T02:30:00.000Z",
  service: {
    id: "101",
    name: "Tắm & sấy tạo kiểu",
    durationMinutes: 75,
  },
  slot: {
    id: "201",
    slotDate: "2026-11-25",
    startTime: "10:00:00",
    endTime: "11:15:00",
  },
  customer: {
    id: "301",
    fullName: "Lê Minh Thư",
  },
  pet: {
    id: "401",
    name: "Bông",
    breed: "Poodle",
    birthDate: "2023-06-15",
    weight: "3.50",
    healthNote: "Da nhạy cảm",
    petType: { id: "2", name: "Chó" },
  },
};

const sampleDetail: StaffBookingDetail = {
  ...sampleBooking,
  statusLogs: [
    {
      id: "8001",
      oldStatus: null,
      newStatus: "PENDING_CONFIRMATION",
      reason: null,
      createdAt: "2026-11-20T02:00:00.000Z",
    },
    {
      id: "8002",
      oldStatus: "PENDING_CONFIRMATION",
      newStatus: "CONFIRMED",
      reason: "Đã xếp chuyên viên ca sáng",
      createdAt: "2026-11-20T02:30:00.000Z",
    },
  ],
};

const networkError: ProviderApiErrorInfo = {
  code: "NETWORK_ERROR",
  category: "uncertain",
  outcome: "unknown",
  status: null,
  retryAfterSeconds: null,
  shouldReconcile: true,
};

const noop = () => {};

function renderDetails(params: {
  detailState: StaffBookingDetailState;
  draftState: StaffBookingDraftState;
  summaryBooking?: StaffBooking | null;
}) {
  return renderToStaticMarkup(
    createElement(StaffBookingDetails, {
      bookingId: "5001",
      summaryBooking:
        params.summaryBooking === undefined
          ? sampleBooking
          : params.summaryBooking,
      detailState: params.detailState,
      draftState: params.draftState,
      feedback: null,
      cooldownSeconds: 0,
      locked: false,
      onRetryDetail: noop,
      onReloadList: noop,
      onBeginAction: noop,
      onCancelAction: noop,
      onReasonChange: noop,
      onSubmitAction: noop,
      onReconcileUnknown: noop,
      onClose: noop,
    }),
  );
}

describe("StaffBookingDetails SSR markup", () => {
  it("renders the uncertain warning block and reconcile button even when detailState.status is loading", () => {
    const html = renderDetails({
      summaryBooking: null,
      detailState: {
        identity: "gen-1:42:PROVIDER_STAFF",
        targetKey: "5001",
        status: "loading",
        data: null,
        error: null,
      },
      draftState: {
        identity: "gen-1:42:PROVIDER_STAFF",
        bookingId: "5001",
        action: "no-show",
        reason: "Khách quá giờ 20 phút",
        openedAtMs: Date.parse("2026-11-25T10:25:00+07:00"),
        phase: "unknown",
        error: networkError,
        reconcileError: null,
      },
    });

    assert.ok(html.includes(vi.staff.bookings.details.loading));
    assert.ok(html.includes(vi.staff.bookings.unknown.title));
    assert.ok(html.includes(vi.staff.bookings.unknown.reconcileButton));
    assert.ok(html.includes("Khách quá giờ 20 phút"));
  });

  it("renders the uncertain warning block and reconcile button even when detailState.status is error", () => {
    const html = renderDetails({
      summaryBooking: sampleBooking,
      detailState: {
        identity: "gen-1:42:PROVIDER_STAFF",
        targetKey: "5001",
        status: "error",
        data: null,
        error: {
          code: "SERVER_ERROR",
          category: "transient",
          outcome: "definite-failure",
          status: 503,
          retryAfterSeconds: null,
          shouldReconcile: false,
        },
      },
      draftState: {
        identity: "gen-1:42:PROVIDER_STAFF",
        bookingId: "5001",
        action: "reject",
        reason: "Bác sĩ nghỉ đột xuất",
        openedAtMs: Date.parse("2026-11-25T08:00:00+07:00"),
        phase: "unknown",
        error: networkError,
        reconcileError: {
          code: "NETWORK_ERROR",
          category: "transient",
          outcome: "definite-failure",
          status: null,
          retryAfterSeconds: null,
          shouldReconcile: false,
        },
      },
    });

    assert.ok(html.includes(vi.staff.bookings.details.errorTitle));
    assert.ok(html.includes(vi.staff.bookings.unknown.title));
    assert.ok(html.includes(vi.staff.bookings.unknown.reconcileButton));
    assert.ok(html.includes("Bác sĩ nghỉ đột xuất"));
    assert.ok(html.includes(vi.staff.workspace.errors.NETWORK_ERROR));
  });

  it("renders server statusLogs in server order without fabricated actor, plus bookedPrice, current duration, and PII notice", () => {
    const html = renderDetails({
      detailState: {
        identity: "gen-1:42:PROVIDER_STAFF",
        targetKey: "5001",
        status: "ready",
        data: sampleDetail,
        error: null,
      },
      draftState: {
        identity: null,
        bookingId: null,
        action: null,
        reason: "",
        openedAtMs: null,
        phase: "idle",
        error: null,
        reconcileError: null,
      },
    });

    const logsStart = html.indexOf("<details");
    assert.ok(logsStart > -1);
    const logsHtml = html.slice(logsStart);
    const firstLogPos = logsHtml.indexOf("Khởi tạo: Chờ xác nhận");
    const secondLogPos = logsHtml.indexOf("Chờ xác nhận → Đã xác nhận");
    assert.ok(firstLogPos > -1 && secondLogPos > firstLogPos);
    assert.ok(logsHtml.includes("Đã xếp chuyên viên ca sáng"));
    assert.ok(html.includes("420.000 ₫"));
    assert.ok(html.includes(vi.staff.bookings.details.bookedPriceHint));
    assert.ok(html.includes("75 phút"));
    assert.ok(html.includes(vi.staff.bookings.details.durationCurrentHint));
    assert.ok(html.includes(vi.staff.bookings.details.piiNote));
    assert.equal(html.includes("Ngọc Mai"), false);
    assert.equal(html.includes("PawCare Studio"), false);
  });

  it("renders optional reason textarea with maxLength=500 and without required or mock checkboxes, plus advisory Asia/Ho_Chi_Minh BR-08 warning", () => {
    const html = renderDetails({
      detailState: {
        identity: "gen-1:42:PROVIDER_STAFF",
        targetKey: "5001",
        status: "ready",
        data: sampleDetail,
        error: null,
      },
      draftState: {
        identity: "gen-1:42:PROVIDER_STAFF",
        bookingId: "5001",
        action: "no-show",
        reason: "",
        openedAtMs: Date.parse("2026-11-25T09:30:00+07:00"),
        phase: "confirming",
        error: null,
        reconcileError: null,
      },
    });

    assert.ok(html.includes(vi.staff.bookings.confirmation.noShowReasonLabel));
    assert.ok(html.includes("Lưu ý thời gian (Asia/Ho_Chi_Minh)"));
    assert.ok(html.includes("BR-08"));
    assert.equal(html.includes('type="checkbox"'), false);
    assert.equal(html.includes("required"), false);
    assert.equal(html.includes('maxLength="500"') || html.includes('maxlength="500"'), true);
  });
});
