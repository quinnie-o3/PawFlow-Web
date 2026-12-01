import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BackendRole } from "../api/identity";
import {
  clearPendingUncertain,
  createEmptyPendingUncertainMap,
  createMutationSubmissionCoordinator,
  createRoleResourceLoader,
  evaluateRoleSessionBoundary,
  getPendingUncertain,
  listPendingUncertain,
  recordPendingUncertain,
  recoverAbortedMutation,
  roleSessionIdentityKey,
  syncPendingUncertainWithBoundary,
  type RoleBoundaryRequiredRole,
  type RoleSessionSnapshot,
  type RoleResourceState,
} from "./roleBoundary";

function makeSnapshot(
  status: RoleSessionSnapshot["status"],
  role: BackendRole | null,
  options: { generation?: string; id?: string } = {},
): RoleSessionSnapshot {
  if (role === null) {
    return { status, session: null };
  }
  return {
    status,
    session: {
      generation: options.generation ?? "gen-1",
      user: {
        id: options.id ?? "101",
        role,
        fullName: `${role} User`,
        email: `${role.toLowerCase()}@pawflow.test`,
        phone: null,
      },
    },
  };
}

function defer<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type TestError = { code: string; sessionEnded?: boolean; notFound?: boolean };

describe("evaluateRoleSessionBoundary (PROVIDER_STAFF and ADMIN)", () => {
  const roles: readonly RoleBoundaryRequiredRole[] = [
    "PROVIDER_STAFF",
    "ADMIN",
  ];

  for (const requiredRole of roles) {
    it(`authorizes ${requiredRole} and detects identity switches`, () => {
      const first = evaluateRoleSessionBoundary(
        requiredRole,
        null,
        makeSnapshot("authenticated", requiredRole, {
          generation: "gen-1",
          id: "10",
        }),
      );
      assert.equal(first.mode, "authorized");
      assert.equal(first.requiredRole, requiredRole);
      assert.equal(first.identity, `gen-1:10:${requiredRole}`);
      assert.equal(first.canFetch, true);
      assert.equal(first.hidePrivateData, false);
      assert.equal(first.lockActions, false);
      assert.equal(first.resetPrivateState, false);
      assert.equal(first.closeDialog, false);

      const switchedUser = evaluateRoleSessionBoundary(
        requiredRole,
        first.identity,
        makeSnapshot("authenticated", requiredRole, {
          generation: "gen-2",
          id: "11",
        }),
      );
      assert.equal(switchedUser.mode, "authorized");
      assert.equal(switchedUser.identity, `gen-2:11:${requiredRole}`);
      assert.equal(switchedUser.resetPrivateState, true);
      assert.equal(switchedUser.closeDialog, true);

      const rotatedSameUser = evaluateRoleSessionBoundary(
        requiredRole,
        first.identity,
        makeSnapshot("authenticated", requiredRole, {
          generation: "gen-2",
          id: "10",
        }),
      );
      assert.equal(rotatedSameUser.resetPrivateState, true);
      assert.equal(rotatedSameUser.closeDialog, true);
    });

    it(`enforces R1 same-identity 503 hide without resetting drafts for ${requiredRole}`, () => {
      const snap = makeSnapshot("authenticated", requiredRole, {
        generation: "gen-1",
        id: "10",
      });
      const prevId = roleSessionIdentityKey(snap);
      const decision = evaluateRoleSessionBoundary(
        requiredRole,
        prevId,
        makeSnapshot("error", requiredRole, { generation: "gen-1", id: "10" }),
      );
      assert.equal(decision.mode, "session-error");
      assert.equal(decision.identity, prevId);
      assert.equal(decision.canFetch, false);
      assert.equal(decision.hidePrivateData, true);
      assert.equal(decision.lockActions, true);
      assert.equal(decision.closeDialog, true);
      assert.equal(decision.resetPrivateState, false);

      // Recovery on same identity keeps resetPrivateState=false and closeDialog=false
      const recovered = evaluateRoleSessionBoundary(requiredRole, prevId, snap);
      assert.equal(recovered.mode, "authorized");
      assert.equal(recovered.canFetch, true);
      assert.equal(recovered.hidePrivateData, false);
      assert.equal(recovered.resetPrivateState, false);
      assert.equal(recovered.closeDialog, false);
    });

    it(`enforces R2 full purge on 401/logout, wrong role, mismatched error, and pending after active session for ${requiredRole}`, () => {
      const prevId = `gen-1:10:${requiredRole}`;
      const wrongRole: BackendRole =
        requiredRole === "ADMIN" ? "PROVIDER_OWNER" : "CUSTOMER";

      const unauth = evaluateRoleSessionBoundary(
        requiredRole,
        prevId,
        makeSnapshot("anonymous", null),
      );
      assert.equal(unauth.mode, "unauthenticated");
      assert.equal(unauth.identity, null);
      assert.equal(unauth.canFetch, false);
      assert.equal(unauth.resetPrivateState, true);
      assert.equal(unauth.closeDialog, true);

      const wrong = evaluateRoleSessionBoundary(
        requiredRole,
        prevId,
        makeSnapshot("authenticated", wrongRole, {
          generation: "gen-2",
          id: "20",
        }),
      );
      assert.equal(wrong.mode, "wrong-role");
      assert.equal(wrong.identity, null);
      assert.equal(wrong.canFetch, false);
      assert.equal(wrong.resetPrivateState, true);
      assert.equal(wrong.closeDialog, true);

      const errorDifferentId = evaluateRoleSessionBoundary(
        requiredRole,
        prevId,
        makeSnapshot("error", requiredRole, { generation: "gen-2", id: "99" }),
      );
      assert.equal(errorDifferentId.mode, "session-error");
      assert.equal(errorDifferentId.identity, null);
      assert.equal(errorDifferentId.resetPrivateState, true);

      const pendingAfterActive = evaluateRoleSessionBoundary(
        requiredRole,
        prevId,
        makeSnapshot("pending", null),
      );
      assert.equal(pendingAfterActive.mode, "session-pending");
      assert.equal(pendingAfterActive.resetPrivateState, true);

      const initialPending = evaluateRoleSessionBoundary(
        requiredRole,
        null,
        makeSnapshot("pending", null),
      );
      assert.equal(initialPending.mode, "session-pending");
      assert.equal(initialPending.resetPrivateState, false);
    });
  }
});

describe("R1 + R2 mutation abort recovery and PendingUncertainMap", () => {
  for (const requiredRole of ["PROVIDER_STAFF", "ADMIN"] as const) {
    it(`aborts in-flight mutation with real AbortController on same-identity 503 hide, releases busy, promotes to pendingUncertain, survives dialog close, and purges on 401/wrong-role/switch (${requiredRole})`, () => {
      const identity = `gen-1:50:${requiredRole}`;
      const coordinator = createMutationSubmissionCoordinator<
        { action: string; targetId: string },
        TestError
      >();

      const started = coordinator.begin(identity, "target-7", {
        action: requiredRole === "ADMIN" ? "approve" : "confirm",
        targetId: "7",
      });
      assert.equal(started.ok, true);
      assert.equal(coordinator.isBusy(), true);
      assert.equal(started.signal.aborted, false);

      // Atomic double-submit guard blocks concurrent submission
      const duplicate = coordinator.begin(identity, "target-7", {
        action: "confirm",
        targetId: "7",
      });
      assert.deepEqual(duplicate, { ok: false, reason: "busy" });

      let abortCount = 0;
      started.signal.addEventListener("abort", () => {
        abortCount++;
      });

      // Simulate <Activity mode="hidden"> cleanup during same-identity 503
      const hideDecision = evaluateRoleSessionBoundary(
        requiredRole,
        identity,
        makeSnapshot("error", requiredRole, { generation: "gen-1", id: "50" }),
      );
      assert.equal(hideDecision.resetPrivateState, false);
      assert.equal(hideDecision.closeDialog, true);

      const recovered = coordinator.abortForHide(
        hideDecision.identity,
        { code: "NETWORK_ERROR" },
        createEmptyPendingUncertainMap(),
        1700000000000,
      );

      assert.equal(abortCount, 1);
      assert.equal(started.signal.aborted, true);
      assert.equal(coordinator.isBusy(), false);
      assert.equal(coordinator.getInFlight(), null);
      assert.equal(recovered.busy, false);
      assert.equal(recovered.promoted, true);
      assert.equal(recovered.entry?.key, "target-7");
      assert.equal(recovered.entry?.identity, identity);
      assert.equal(recovered.entry?.recordedAtMs, 1700000000000);

      // R2: Survives dialog close and same-identity 503 sync
      const afterDialogCloseAndHide = syncPendingUncertainWithBoundary(
        recovered.map,
        hideDecision,
      );
      assert.equal(
        getPendingUncertain(afterDialogCloseAndHide, identity, "target-7")
          ?.metadata.targetId,
        "7",
      );
      assert.equal(
        listPendingUncertain(afterDialogCloseAndHide, identity).length,
        1,
      );

      // Recovery on same identity still retains pendingUncertain for explicit reconciliation
      const resumedDecision = evaluateRoleSessionBoundary(
        requiredRole,
        identity,
        makeSnapshot("authenticated", requiredRole, {
          generation: "gen-1",
          id: "50",
        }),
      );
      const afterResume = syncPendingUncertainWithBoundary(
        afterDialogCloseAndHide,
        resumedDecision,
      );
      assert.equal(
        getPendingUncertain(afterResume, identity, "target-7")?.key,
        "target-7",
      );

      // R2: Purged 100% on 401/logout
      const afterLogout = syncPendingUncertainWithBoundary(
        afterResume,
        evaluateRoleSessionBoundary(
          requiredRole,
          identity,
          makeSnapshot("anonymous", null),
        ),
      );
      assert.equal(listPendingUncertain(afterLogout, identity).length, 0);
      assert.equal(afterLogout.identity, null);

      // R2: Purged 100% on wrong role
      const afterWrongRole = syncPendingUncertainWithBoundary(
        afterResume,
        evaluateRoleSessionBoundary(
          requiredRole,
          identity,
          makeSnapshot("authenticated", "CUSTOMER", {
            generation: "gen-2",
            id: "88",
          }),
        ),
      );
      assert.equal(listPendingUncertain(afterWrongRole, identity).length, 0);

      // R2: Purged 100% on identity switch (different account with same role)
      const afterSwitch = syncPendingUncertainWithBoundary(
        afterResume,
        evaluateRoleSessionBoundary(
          requiredRole,
          identity,
          makeSnapshot("authenticated", requiredRole, {
            generation: "gen-2",
            id: "51",
          }),
        ),
      );
      assert.equal(listPendingUncertain(afterSwitch, identity).length, 0);
      assert.equal(
        listPendingUncertain(afterSwitch, `gen-2:51:${requiredRole}`).length,
        0,
      );
    });
  }

  it("purges instead of promoting when an aborted mutation encounters identity loss", () => {
    const initial = recordPendingUncertain(createEmptyPendingUncertainMap(), {
      key: "existing",
      identity: "gen-1:10:ADMIN",
      metadata: { action: "suspend" },
      error: { code: "SERVER_ERROR" },
      recordedAtMs: 1,
    });

    const result = recoverAbortedMutation({
      inFlight: {
        identity: "gen-1:10:ADMIN",
        key: "cat-1",
        metadata: { action: "deactivate" },
      },
      liveIdentity: null,
      fallbackError: { code: "SESSION_ENDED" },
      currentMap: initial,
    });

    assert.equal(result.busy, false);
    assert.equal(result.promoted, false);
    assert.equal(result.entry, null);
    assert.deepEqual(result.map, { identity: null, entries: {} });
  });

  it("clears individual pendingUncertain keys cleanly without disturbing sibling keys", () => {
    const identity = "gen-1:10:ADMIN";
    let map = createEmptyPendingUncertainMap<{ action: string }, TestError>();
    map = recordPendingUncertain(map, {
      key: "a",
      identity,
      metadata: { action: "approve" },
      error: { code: "NETWORK_ERROR" },
      recordedAtMs: 10,
    });
    map = recordPendingUncertain(map, {
      key: "b",
      identity,
      metadata: { action: "reject" },
      error: { code: "NETWORK_ERROR" },
      recordedAtMs: 20,
    });
    map = clearPendingUncertain(map, identity, "a");
    assert.equal(getPendingUncertain(map, identity, "a"), null);
    assert.equal(getPendingUncertain(map, identity, "b")?.key, "b");
    map = clearPendingUncertain(map, identity, "b");
    assert.equal(map.identity, null);
    assert.equal(listPendingUncertain(map, identity).length, 0);
  });
});

describe("R1 createRoleResourceLoader (real AbortController for GET list & detail)", () => {
  for (const requiredRole of ["PROVIDER_STAFF", "ADMIN"] as const) {
    it(`aborts in-flight GET list on same-identity 503 hide, never stays orphaned loading, and auto-reloads when canFetch returns true (${requiredRole})`, async () => {
      const identity = `gen-1:20:${requiredRole}`;
      const history: RoleResourceState<string[], TestError>[] = [];
      const firstRequest = defer<string[]>();
      const secondRequest = defer<string[]>();
      const signals: AbortSignal[] = [];
      let callCount = 0;

      const loader = createRoleResourceLoader<string[], TestError>({
        fetchResource: async (_targetKey, { signal }) => {
          callCount++;
          signals.push(signal);
          if (callCount === 1) {
            return await new Promise<string[]>((resolve, reject) => {
              signal.addEventListener(
                "abort",
                () => reject(new DOMException("Aborted", "AbortError")),
                { once: true },
              );
              firstRequest.promise.then(resolve, reject);
            });
          }
          return await secondRequest.promise;
        },
        classifyError: () => ({ code: "SERVER_ERROR" }),
        isSessionEnded: (info) => info.sessionEnded === true,
        onStateChange: (next) => history.push(next),
      });

      const authDecision = evaluateRoleSessionBoundary(
        requiredRole,
        null,
        makeSnapshot("authenticated", requiredRole, {
          generation: "gen-1",
          id: "20",
        }),
      );
      const firstPromise = loader.syncBoundary({
        decision: authDecision,
        targetKey: "list:all",
        autoLoadWhenIdle: true,
      });
      assert.ok(firstPromise);
      assert.equal(callCount, 1);
      assert.equal(loader.getSnapshot().state.status, "loading");
      assert.equal(loader.getSnapshot().inFlight, true);

      // Same-identity 503 hide: must abort real controller and exit loading immediately
      const errorDecision = evaluateRoleSessionBoundary(
        requiredRole,
        identity,
        makeSnapshot("error", requiredRole, { generation: "gen-1", id: "20" }),
      );
      loader.syncBoundary({
        decision: errorDecision,
        targetKey: "list:all",
        autoLoadWhenIdle: true,
      });

      assert.equal(signals[0].aborted, true);
      assert.equal(loader.getSnapshot().state.status, "idle");
      assert.equal(loader.getSnapshot().interrupted, true);
      assert.equal(loader.getSnapshot().inFlight, false);

      const firstOutcome = await firstPromise;
      assert.deepEqual(firstOutcome, { ok: false, aborted: true });

      // Session revalidates on same identity: must auto-reload immediately
      const resumedDecision = evaluateRoleSessionBoundary(
        requiredRole,
        identity,
        makeSnapshot("authenticated", requiredRole, {
          generation: "gen-1",
          id: "20",
        }),
      );
      const secondPromise = loader.syncBoundary({
        decision: resumedDecision,
        targetKey: "list:all",
        autoLoadWhenIdle: true,
      });
      assert.ok(secondPromise);
      assert.equal(callCount, 2);
      assert.equal(loader.getSnapshot().state.status, "loading");

      secondRequest.resolve(["row-1", "row-2"]);
      const secondOutcome = await secondPromise;
      assert.deepEqual(secondOutcome, { ok: true, data: ["row-1", "row-2"] });
      assert.equal(loader.getSnapshot().state.status, "ready");
      assert.deepEqual(loader.getSnapshot().state.data, ["row-1", "row-2"]);
      assert.equal(loader.getSnapshot().interrupted, false);
      assert.ok(history.length >= 4);
    });
  }

  it("preserves previously loaded detail data on 503 refresh interrupt, auto-recovers on same identity, and purges 100% on 401/logout", async () => {
    const identity = "gen-1:30:ADMIN";
    const states: RoleResourceState<{ id: string; rev: number }, TestError>[] =
      [];
    const refreshDeferred = defer<{ id: string; rev: number }>();
    let calls = 0;

    const loader = createRoleResourceLoader<
      { id: string; rev: number },
      TestError
    >({
      fetchResource: async (id, { signal }) => {
        calls++;
        if (calls === 1) return { id, rev: 1 };
        if (calls === 2) {
          return await new Promise((resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
            refreshDeferred.promise.then(resolve, reject);
          });
        }
        return { id, rev: 3 };
      },
      classifyError: () => ({ code: "SERVER_ERROR" }),
      isSessionEnded: (info) => info.sessionEnded === true,
      onStateChange: (next) => states.push(next),
      initialIdentity: identity,
      initialCanFetch: true,
    });

    const first = await loader.selectAndLoad(identity, "77");
    assert.deepEqual(first, { ok: true, data: { id: "77", rev: 1 } });

    // Start detail reload, then hit same-identity 503 hide
    const secondPromise = loader.load("77", identity);
    assert.equal(loader.getSnapshot().state.status, "loading");
    loader.interruptForHide();
    // Must exit loading back to "ready" with preserved rev:1, never orphaned "loading"
    assert.equal(loader.getSnapshot().state.status, "ready");
    assert.deepEqual(loader.getSnapshot().state.data, { id: "77", rev: 1 });
    assert.equal(loader.getSnapshot().interrupted, true);
    assert.deepEqual(await secondPromise, { ok: false, aborted: true });

    // Same-identity recovery auto-reloads detail -> rev:3
    const authDecision = evaluateRoleSessionBoundary(
      "ADMIN",
      identity,
      makeSnapshot("authenticated", "ADMIN", { generation: "gen-1", id: "30" }),
    );
    const thirdPromise = loader.syncBoundary({
      decision: authDecision,
      targetKey: "77",
    });
    assert.ok(thirdPromise);
    assert.deepEqual(await thirdPromise, {
      ok: true,
      data: { id: "77", rev: 3 },
    });

    // 401/logout purges 100% of detail state
    const logoutDecision = evaluateRoleSessionBoundary(
      "ADMIN",
      identity,
      makeSnapshot("anonymous", null),
    );
    loader.syncBoundary({ decision: logoutDecision, targetKey: "77" });
    assert.equal(loader.getSnapshot().state.status, "idle");
    assert.equal(loader.getSnapshot().state.data, null);
    assert.equal(loader.getSnapshot().state.identity, null);
    assert.equal(loader.getSnapshot().interrupted, false);
    assert.ok(states.length > 0);
  });

  it("handles 404 not-found and prevents late responses after identity switch from leaking", async () => {
    const firstId = "gen-1:1:ADMIN";
    const secondId = "gen-2:2:ADMIN";
    const slow = defer<string>();
    let call = 0;

    const loader = createRoleResourceLoader<string, TestError>({
      fetchResource: async (targetKey) => {
        call++;
        if (targetKey === "missing") {
          throw { code: "PROVIDER_NOT_FOUND", notFound: true };
        }
        if (call === 1) {
          return await slow.promise;
        }
        return "fresh-admin-2";
      },
      classifyError: (err) => err as TestError,
      isSessionEnded: (info) => info.sessionEnded === true,
      isNotFound: (info) => info.notFound === true,
      onStateChange: () => {},
      initialIdentity: firstId,
      initialCanFetch: true,
    });

    const slowPromise = loader.selectAndLoad(firstId, "provider-1");

    // Switch identity before slow request settles
    const switchedDecision = evaluateRoleSessionBoundary(
      "ADMIN",
      firstId,
      makeSnapshot("authenticated", "ADMIN", { generation: "gen-2", id: "2" }),
    );
    loader.syncBoundary({ decision: switchedDecision, targetKey: null });
    assert.equal(loader.getSnapshot().state.data, null);

    // Late resolution from admin 1 must be discarded
    slow.resolve("leaked-admin-1");
    assert.deepEqual(await slowPromise, { ok: false, aborted: true });
    assert.equal(loader.getSnapshot().state.data, null);

    // 404 transitions cleanly to not-found
    const missing = await loader.selectAndLoad(secondId, "missing");
    assert.equal(missing.ok, false);
    assert.equal("notFound" in missing && missing.notFound, true);
    assert.equal(loader.getSnapshot().state.status, "not-found");
  });
});
