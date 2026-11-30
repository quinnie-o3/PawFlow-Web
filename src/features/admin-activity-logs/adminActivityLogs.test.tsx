import { describe, it, type TestContext } from "node:test";
import { strict as assert } from "node:assert";
import jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "../../lib/locale";
import { createApiClient } from "../../lib/api/transport";
import { QueryCache, queryKeys } from "../../lib/api/queryCache";
import type { RoleSessionSnapshot } from "../../lib/auth/roleBoundary";
import {
  createAdminWorkspaceApi,
  type AdminActivityLog,
  type AdminActivityLogList,
} from "../admin-workspace/liveApi";
import {
  createAdminActivityLogsController,
  formatActivityLogMetadata,
  formatVietnamTimestampMs,
  INITIAL_ACTIVITY_LOG_FILTER_DRAFT,
  parseVietnamDateTimeLocal,
  validateActivityLogFilterDraft,
} from "./adminActivityLogsLogic";
import * as logsHook from "./useAdminActivityLogs";
import AdminActivityLogsPage from "./components/AdminActivityLogsPage";
import AdminActivityLogDetails from "./components/AdminActivityLogDetails";

const BFF_ORIGIN = "https://app.example";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function whenController(
  controller: ReturnType<typeof createAdminActivityLogsController>,
  predicate: (
    state: ReturnType<typeof controller.getSnapshot>,
  ) => boolean,
) {
  if (predicate(controller.getSnapshot())) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const unsubscribe = controller.subscribe(() => {
      if (predicate(controller.getSnapshot())) {
        unsubscribe();
        resolve();
      }
    });
  });
}

const ADMIN_SESSION: RoleSessionSnapshot = {
  status: "authenticated",
  session: {
    generation: "gen-admin-log-1",
    user: {
      id: "9001",
      role: "ADMIN",
      fullName: "Admin QA",
      email: "admin@pawflow.test",
      phone: null,
    },
  },
};

const ADMIN_SESSION_2: RoleSessionSnapshot = {
  status: "authenticated",
  session: {
    generation: "gen-admin-log-2",
    user: {
      id: "9002",
      role: "ADMIN",
      fullName: "Admin QA 2",
      email: "admin2@pawflow.test",
      phone: null,
    },
  },
};

function makeLog(
  id: string,
  overrides: Partial<AdminActivityLog> = {},
): AdminActivityLog {
  return {
    id,
    adminUserId: "1",
    action: "PROVIDER_APPROVED",
    targetType: "PROVIDER",
    targetId: "7",
    metadata: {
      fromStatus: "PENDING",
      toStatus: "APPROVED",
      requestId: "req-1",
    },
    createdAt: "2026-10-10T08:30:00.123Z",
    ...overrides,
  };
}

function realTransportHarness() {
  const cache = new QueryCache();
  cache.changeSession("admin:9001");
  const requests: Array<{
    url: string;
    method: string;
    signal: AbortSignal | null | undefined;
    response: ReturnType<typeof deferred<Response>>;
  }> = [];
  const transport = createApiClient({
    apiUrl: `${BFF_ORIGIN}/api/bff`,
    fetchImpl: (url, init) => {
      const response = deferred<Response>();
      requests.push({
        url: String(url),
        method: init?.method ?? "GET",
        signal: init?.signal,
        response,
      });
      return response.promise;
    },
  });
  const api = createAdminWorkspaceApi({
    cache,
    bffRequestImpl: (path, options, decode) =>
      decode
        ? transport.request(path, { ...options, decode })
        : transport.request(path, options),
  });
  let bootstraps = 0;
  const controller = createAdminActivityLogsController({
    api,
    runBootstrap: async () => {
      bootstraps++;
    },
    onInvalidateCache: () => {
      cache.invalidate(queryKeys.admin.activityLogs());
    },
  });
  return {
    cache,
    api,
    requests,
    controller,
    bootstraps: () => bootstraps,
  };
}

function renderLogsPage(
  controller: ReturnType<typeof createAdminActivityLogsController>,
  t: TestContext,
) {
  const state = controller.getSnapshot();
  const summaryLog =
    state.selectedLogId && state.listState.data
      ? state.listState.data.items.find(
          (item) => item.id === state.selectedLogId,
        ) ?? null
      : null;

  t.mock.method(logsHook, "useAdminActivityLogs", () => ({
    ...state,
    ...controller,
    summaryLog,
    cooldownSeconds: 0,
    retryingSession: false,
    retrySession: async () => {},
  }));

  const buttons: Array<{
    children: unknown;
    disabled?: boolean;
    onClick?: () => void;
  }> = [];
  const inputs: Array<{
    type?: string;
    step?: string;
    value?: unknown;
  }> = [];
  const originalJsx = jsxRuntime.jsx;
  const capture = t.mock.method(
    jsxRuntime,
    "jsx",
    (...[type, props, key]: Parameters<typeof originalJsx>) => {
      if (type === "button") buttons.push(props as (typeof buttons)[number]);
      if (type === "input") inputs.push(props as (typeof inputs)[number]);
      return originalJsx(type, props, key);
    },
  );
  const originalJsxs = jsxRuntime.jsxs;
  const captureMultiple = t.mock.method(
    jsxRuntime,
    "jsxs",
    (...[type, props, key]: Parameters<typeof originalJsxs>) => {
      if (type === "button") buttons.push(props as (typeof buttons)[number]);
      if (type === "input") inputs.push(props as (typeof inputs)[number]);
      return originalJsxs(type, props, key);
    },
  );
  const html = renderToStaticMarkup(<AdminActivityLogsPage />);
  capture.mock.restore();
  captureMultiple.mock.restore();
  return { html, buttons, inputs };
}

describe("Admin Activity Logs timezone-independent datetime-local & ID validation", () => {
  it("normalizes seconds/milliseconds, enforces calendar validity without Date rollover, allows from === to, and encodes +07:00 independently of host TZ", () => {
    const prevTz = process.env.TZ;
    try {
      const resultsByTz: Array<{
        canonical: string;
        epochMs: number;
        display: string;
        formattedIso: string;
        wire: string;
      }> = [];

      for (const tz of ["UTC", "America/New_York", "Asia/Ho_Chi_Minh"]) {
        process.env.TZ = tz;
        // Missing seconds -> 00.000
        const noSec = parseVietnamDateTimeLocal("2026-10-01T08:15");
        assert.equal(noSec.ok, true);
        if (noSec.ok) {
          assert.equal(noSec.canonical, "2026-10-01T08:15:00.000+07:00");
          assert.equal(noSec.epochMs, Date.parse("2026-10-01T01:15:00.000Z"));
          assert.equal(noSec.display, "01/10/2026 08:15:00.000");
        }

        // 1-digit and 2-digit fractional padding
        const frac1 = parseVietnamDateTimeLocal("2026-10-01T08:15:09.5");
        assert.equal(frac1.ok, true);
        if (frac1.ok) {
          assert.equal(frac1.canonical, "2026-10-01T08:15:09.500+07:00");
        }
        const frac2 = parseVietnamDateTimeLocal("2026-10-01T08:15:09.25");
        assert.equal(frac2.ok, true);
        if (frac2.ok) {
          assert.equal(frac2.canonical, "2026-10-01T08:15:09.250+07:00");
        }
        const frac3 = parseVietnamDateTimeLocal("2024-02-29T23:59:59.999");
        assert.equal(frac3.ok, true);
        if (frac3.ok) {
          assert.equal(frac3.canonical, "2024-02-29T23:59:59.999+07:00");
        }

        // >3 fractional digits and invalid calendar dates rejected without rollover
        for (const bad of [
          "2026-10-01T08:15:09.1234",
          "2026-02-29T00:00",
          "2026-02-30T10:00:00",
          "2026-04-31T10:00",
          "2026-13-01T10:00",
          "2026-10-01T24:00",
          "2026-10-01",
        ]) {
          assert.equal(
            parseVietnamDateTimeLocal(bad).ok,
            false,
            `${bad} must be rejected`,
          );
        }

        // Exact instant equality from === to allowed; URLSearchParams encodes '+' as '%2B'
        const equalRange = validateActivityLogFilterDraft({
          ...INITIAL_ACTIVITY_LOG_FILTER_DRAFT,
          from: "2026-10-01T08:15",
          to: "2026-10-01T08:15:00.000",
        });
        assert.equal(equalRange.ok, true);
        if (equalRange.ok) {
          assert.ok(
            equalRange.wire.includes(
              "from=2026-10-01T08%3A15%3A00.000%2B07%3A00",
            ),
          );
          assert.ok(
            equalRange.wire.includes(
              "to=2026-10-01T08%3A15%3A00.000%2B07%3A00",
            ),
          );
          resultsByTz.push({
            canonical: noSec.ok ? noSec.canonical : "",
            epochMs: noSec.ok ? noSec.epochMs : -1,
            display: noSec.ok ? noSec.display : "",
            formattedIso: formatVietnamTimestampMs("2026-10-01T01:15:00.045Z"),
            wire: equalRange.wire,
          });
        }
      }

      assert.equal(resultsByTz.length, 3);
      assert.deepEqual(resultsByTz[0], resultsByTz[1]);
      assert.deepEqual(resultsByTz[1], resultsByTz[2]);
      assert.equal(resultsByTz[0].formattedIso, "01/10/2026 08:15:00.045");
    } finally {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    }

    // from > to rejected
    const inverted = validateActivityLogFilterDraft({
      ...INITIAL_ACTIVITY_LOG_FILTER_DRAFT,
      from: "2026-10-01T08:15:00.001",
      to: "2026-10-01T08:15:00.000",
    });
    assert.equal(inverted.ok, false);
    if (!inverted.ok) {
      assert.ok(inverted.errors.range);
    }
  });

  it("rejects badInput even when value === '' instead of silently clearing date bounds, and validates 64-bit BIGINT IDs safely as strings", () => {
    // Incomplete/invalid datetime-local reports value="" + badInput=true
    const badFrom = validateActivityLogFilterDraft({
      ...INITIAL_ACTIVITY_LOG_FILTER_DRAFT,
      from: "",
      fromBadInput: true,
    });
    assert.equal(badFrom.ok, false);
    if (!badFrom.ok) {
      assert.ok(badFrom.errors.from);
    }

    const badTo = validateActivityLogFilterDraft({
      ...INITIAL_ACTIVITY_LOG_FILTER_DRAFT,
      to: "",
      toBadInput: true,
    });
    assert.equal(badTo.ok, false);
    if (!badTo.ok) {
      assert.ok(badTo.errors.to);
    }

    // Max PostgreSQL BIGINT ID (> Number.MAX_SAFE_INTEGER) accepted intact as string
    const maxBigInt = validateActivityLogFilterDraft({
      ...INITIAL_ACTIVITY_LOG_FILTER_DRAFT,
      targetId: "9223372036854775807",
      adminUserId: "9007199254740993",
    });
    assert.equal(maxBigInt.ok, true);
    if (maxBigInt.ok) {
      assert.equal(maxBigInt.query.targetId, "9223372036854775807");
      assert.equal(maxBigInt.query.adminUserId, "9007199254740993");
    }

    // Overflow & invalid IDs rejected
    for (const badId of ["9223372036854775808", "0", "-5", "01", "12a"]) {
      const res = validateActivityLogFilterDraft({
        ...INITIAL_ACTIVITY_LOG_FILTER_DRAFT,
        targetId: badId,
      });
      assert.equal(res.ok, false, `targetId=${badId} must be rejected`);
    }
  });
});

describe("Admin Activity Logs metadata projection, safe text escaping & false/0/null fidelity", () => {
  it("preserves false, 0, null vs missing, ignores non-projected fields, and escapes HTML markup safely", () => {
    assert.deepEqual(formatActivityLogMetadata(null), {
      kind: "null",
      entries: [],
    });
    assert.deepEqual(formatActivityLogMetadata({}), {
      kind: "empty-object",
      entries: [],
    });

    const reviewLog = makeLog("801", {
      action: "REVIEW_HIDDEN",
      targetType: "REVIEW",
      metadata: {
        fromVisible: true,
        toVisible: false,
        ratingCount: 0,
        ratingAvg: null,
        requestId: "<script>alert(1)</script>",
        // Extra unprojected property cast to verify strict whitelist
        ...({ secretLeak: "DO_NOT_RENDER" } as Record<string, unknown>),
      },
    });

    const formatted = formatActivityLogMetadata(reviewLog.metadata);
    assert.equal(formatted.kind, "entries");
    const byKey = Object.fromEntries(formatted.entries.map((e) => [e.key, e]));
    assert.equal(byKey.toVisible?.value, vi.admin.activityLogs.live.metadata.visibleFalse);
    assert.equal(byKey.ratingCount?.value, "0");
    assert.equal(byKey.ratingAvg?.isNullValue, true);
    assert.equal(byKey.ratingAvg?.value, vi.admin.activityLogs.live.metadata.fieldNull);
    assert.equal(Object.hasOwn(byKey, "fromStatus"), false, "omitted key must stay absent");
    assert.equal(Object.hasOwn(byKey, "secretLeak"), false, "extra key must not render");

    const complaintLog = makeLog("802", {
      action: "COMPLAINT_RESOLVED",
      targetType: "COMPLAINT",
      metadata: {
        fromStatus: "IN_REVIEW",
        toStatus: "RESOLVED",
        adminNoteChanged: false,
        requestId: '<img src=x onerror="alert(2)">',
      },
    });
    const complaintFormatted = formatActivityLogMetadata(complaintLog.metadata);
    assert.equal(
      complaintFormatted.entries.find((e) => e.key === "adminNoteChanged")
        ?.value,
      vi.admin.activityLogs.live.metadata.booleanFalse,
    );

    // Render detail HTML to prove markup is escaped as safe plain text
    const html = renderToStaticMarkup(
      <AdminActivityLogDetails
        logId={reviewLog.id}
        summaryLog={null}
        detailState={{
          identity: "admin:9001",
          targetKey: reviewLog.id,
          status: "ready",
          data: reviewLog,
          error: null,
        }}
        cooldownSeconds={0}
        locked={false}
        onRetryDetail={() => {}}
      />,
    );
    assert.equal(html.includes("<script>"), false, "script tag must be escaped");
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.equal(html.includes("DO_NOT_RENDER"), false);
    assert.ok(html.includes(">0<"));
    assert.ok(html.includes(vi.admin.activityLogs.live.metadata.visibleFalse));
    assert.ok(html.includes(vi.admin.activityLogs.live.metadata.fieldNull));
  });
});

describe("Admin Activity Logs controller: real cache/transport, pagination, empty offset, 404 & session boundaries", () => {
  it("aborts stale filter requests, resets offset on filter/limit change, preserves backend order, and handles empty page at offset > 0 without auto-fetch loop", async (t) => {
    const h = realTransportHarness();
    h.controller.syncBoundary(ADMIN_SESSION);
    assert.equal(h.requests.length, 1);
    assert.ok(h.requests[0].url.endsWith("/admin/activity-logs?limit=50&offset=0"));

    // Large BIGINT IDs in explicit Backend order (do NOT re-sort by Number!)
    const page1List: AdminActivityLogList = {
      items: [
        makeLog("9223372036854775807"),
        makeLog("9223372036854775806"),
      ],
      pagination: { limit: 2, offset: 0, total: 4 },
    };

    // Change limit to 2 while initial request is still in-flight -> aborts request 0!
    h.controller.setLimit(2);
    assert.equal(h.requests[0].signal?.aborted, true);
    assert.equal(h.requests.length, 2);
    assert.ok(h.requests[1].url.endsWith("/admin/activity-logs?limit=2&offset=0"));

    // Resolve request 1 -> Backend order preserved verbatim
    h.requests[1].response.resolve(Response.json(page1List));
    await whenController(h.controller, (s) => s.listState.status === "ready");
    assert.deepEqual(
      h.controller.getSnapshot().listState.data?.items.map((i) => i.id),
      ["9223372036854775807", "9223372036854775806"],
    );

    // Go to page 2 (offset=2) -> server returns empty items (records deleted or filter narrowed)
    h.controller.goToNextPage();
    assert.equal(h.requests.length, 3);
    assert.ok(h.requests[2].url.endsWith("/admin/activity-logs?limit=2&offset=2"));
    h.requests[2].response.resolve(
      Response.json({
        items: [],
        pagination: { limit: 2, offset: 2, total: 2 },
      }),
    );
    await whenController(h.controller, (s) => s.listState.status === "ready");
    // Must NOT auto-refetch back to page 1!
    assert.equal(h.requests.length, 3, "empty page at offset > 0 must not auto-fetch");

    const emptyOffsetPage = renderLogsPage(h.controller, t);
    assert.ok(
      emptyOffsetPage.html.includes(vi.admin.activityLogs.live.emptyOffsetTitle),
    );
    assert.ok(
      emptyOffsetPage.html.includes(vi.admin.activityLogs.live.goToFirstPage),
    );
    // Next button must be disabled
    const nextBtn = emptyOffsetPage.buttons.find(
      (b) =>
        Array.isArray(b.children) &&
        b.children.includes(vi.admin.activityLogs.live.pagination.next),
    );
    assert.equal(nextBtn?.disabled, true, "Next must be disabled on empty offset > 0");

    // Verify datetime-local inputs have step="0.001"
    const dtInputs = emptyOffsetPage.inputs.filter(
      (i) => i.type === "datetime-local",
    );
    assert.equal(dtInputs.length, 2);
    assert.equal(dtInputs[0].step, "0.001");
    assert.equal(dtInputs[1].step, "0.001");

    // Explicit click "Về trang đầu" resets offset to 0
    h.controller.goToFirstPage();
    assert.equal(h.requests.length, 4);
    assert.ok(h.requests[3].url.endsWith("/admin/activity-logs?limit=2&offset=0"));
    h.requests[3].response.resolve(Response.json(page1List));
    await whenController(h.controller, (s) => s.listState.status === "ready");

    // Apply badInput -> rejected without firing GET or losing previous appliedQuery
    h.controller.updateDraft({ from: "", fromBadInput: true });
    const appliedBad = h.controller.applyFilters();
    assert.equal(appliedBad, false);
    assert.equal(h.requests.length, 4, "badInput must NOT send unbounded query");

    // Apply valid filter from page 2 -> resets offset to 0 and shows applied bounds to ss.SSS
    h.controller.clearDateBound("from");
    h.controller.goToNextPage();
    h.requests[4].response.resolve(
      Response.json({ items: [makeLog("100")], pagination: { limit: 2, offset: 2, total: 3 } }),
    );
    await whenController(h.controller, (s) => s.listState.status === "ready");

    h.controller.updateDraft({
      action: "SERVICE_CATEGORY_CREATED",
      from: "2026-10-01T09:00",
      to: "2026-10-01T09:00:00.5",
    });
    assert.equal(h.controller.applyFilters(), true);
    assert.equal(h.controller.getSnapshot().appliedQuery.offset, 0);
    // While new filter is loading, old filter snapshot MUST NOT be shown as result of new filter!
    assert.equal(h.controller.getSnapshot().listState.status, "loading");
    assert.equal(
      h.controller.getSnapshot().listState.data,
      null,
      "stale filter snapshot must not display under new filter",
    );
    assert.equal(h.requests.length, 6);
    assert.ok(
      h.requests[5].url.includes(
        "from=2026-10-01T09%3A00%3A00.000%2B07%3A00&to=2026-10-01T09%3A00%3A00.500%2B07%3A00&limit=2&offset=0",
      ),
    );
    h.requests[5].response.resolve(
      Response.json({
        items: [makeLog("500", { action: "SERVICE_CATEGORY_CREATED" })],
        pagination: { limit: 2, offset: 0, total: 1 },
      }),
    );
    await whenController(h.controller, (s) => s.listState.status === "ready");
    const renderedBounds = renderLogsPage(h.controller, t);
    assert.ok(renderedBounds.html.includes("01/10/2026 09:00:00.000"));
    assert.ok(renderedBounds.html.includes("01/10/2026 09:00:00.500"));
  });

  it("does not reuse stale summary on detail 404, settles QUERY_SUPERSEDED cleanly, preserves draft across 503, and purges on logout/identity-switch/403", async (t) => {
    const h = realTransportHarness();
    h.controller.syncBoundary(ADMIN_SESSION);
    const logItem = makeLog("501", {
      metadata: { fromStatus: "PENDING", toStatus: "APPROVED", requestId: "req-unique-501" },
    });
    h.requests[0].response.resolve(
      Response.json({
        items: [logItem],
        pagination: { limit: 50, offset: 0, total: 1 },
      }),
    );
    await whenController(h.controller, (s) => s.listState.status === "ready");

    // Open detail -> 404 ACTIVITY_LOG_NOT_FOUND -> must NOT render stale list summary
    h.controller.openLog("501");
    assert.equal(h.requests.length, 2);
    h.requests[1].response.resolve(
      Response.json({ code: "ACTIVITY_LOG_NOT_FOUND" }, { status: 404 }),
    );
    await whenController(
      h.controller,
      (s) => s.detailState.status === "not-found",
    );
    assert.equal(h.controller.getSnapshot().detailState.data, null);
    const page404 = renderLogsPage(h.controller, t);
    const dialogHtml = page404.html.split("<dialog")[1].split("</dialog>")[0];
    assert.ok(
      dialogHtml.includes(vi.admin.activityLogs.live.detailNotFoundTitle),
    );
    assert.equal(
      dialogHtml.includes("req-unique-501"),
      false,
      "404 detail dialog must not reuse old list summary",
    );
    h.controller.closeLog();

    // QUERY_SUPERSEDED on reloadList settles cleanly as read error
    const reloadPromise = h.controller.reloadList();
    assert.equal(h.requests.length, 3);
    h.cache.invalidate(queryKeys.admin.statistics());
    h.requests[2].response.resolve(
      Response.json({
        items: [],
        pagination: { limit: 50, offset: 0, total: 0 },
      }),
    );
    await reloadPromise;
    assert.equal(h.controller.getSnapshot().listState.status, "error");
    assert.equal(
      h.controller.getSnapshot().listState.error?.code,
      "QUERY_SUPERSEDED",
    );
    assert.equal(h.controller.getSnapshot().boundary.mode, "authorized");

    // Same-identity 503 preserves draft filters and recovers cleanly
    h.controller.updateDraft({ targetId: "42", from: "2026-10-01T10:00" });
    const inFlightBefore503 = h.controller.reloadList();
    h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
    assert.equal(h.requests[3].signal?.aborted, true);
    assert.equal(h.controller.getSnapshot().filterDraft.targetId, "42");
    h.requests[3].response.reject(new TypeError("late fail"));
    await inFlightBefore503;

    // Return to authorized -> recovers load, draft intact
    h.controller.syncBoundary(ADMIN_SESSION);
    assert.equal(h.controller.getSnapshot().filterDraft.targetId, "42");
    assert.equal(h.requests.length, 5);

    // Switch identity while request 4 is in-flight -> purges draft & ignores late resolution!
    h.cache.changeSession("admin:9002");
    h.controller.syncBoundary(ADMIN_SESSION_2);
    assert.equal(h.requests[4].signal?.aborted, true);
    assert.equal(h.controller.getSnapshot().filterDraft.targetId, "");
    assert.equal(h.controller.getSnapshot().listState.data, null);
    h.requests[5].response.resolve(
      Response.json({
        items: [],
        pagination: { limit: 50, offset: 0, total: 0 },
      }),
    );
    await whenController(h.controller, (s) => s.listState.status === "ready");
    const id2State = h.controller.getSnapshot();
    h.requests[4].response.resolve(
      Response.json({
        items: [logItem],
        pagination: { limit: 50, offset: 0, total: 1 },
      }),
    );
    await Promise.resolve();
    assert.equal(h.controller.getSnapshot(), id2State);

    // 403 FORBIDDEN_ROLE purges state with single-shot bootstrap
    const forbiddenReload = h.controller.reloadList();
    h.requests[6].response.resolve(
      Response.json({ code: "FORBIDDEN_ROLE" }, { status: 403 }),
    );
    await forbiddenReload;
    await whenController(h.controller, (s) => s.forbiddenRoleState === "stuck");
    assert.equal(h.bootstraps(), 1);
    assert.equal(h.controller.getSnapshot().listState.data, null);
  });
});
