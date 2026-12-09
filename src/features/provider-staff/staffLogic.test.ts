import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createProviderWorkspaceApi,
  decodeProviderStaffMember,
  type ProviderApiErrorInfo,
  type ProviderStaffMember,
} from "../provider-workspace/liveApi";
import {
  closeStaffDialogSession,
  enterStaffUncertainSession,
  filterProviderStaff,
  INITIAL_STAFF_DIALOG_SESSION,
  normalizePositionInput,
  openStaffDialogSession,
  reconcileStaffCreate,
  reconcileStaffMutation,
  reopenPendingStaffUncertainSession,
  summarizeProviderStaff,
  validateCreateStaffDraft,
  validateEditStaffDraft,
} from "./staffLogic";

const BIGINT_STAFF_ID = "9007199254740993";
const BIGINT_PROVIDER_ID = "9007199254740995";
const BIGINT_USER_ID = "9007199254740999";

const SAMPLE_STAFF: ProviderStaffMember = {
  id: BIGINT_STAFF_ID,
  providerId: BIGINT_PROVIDER_ID,
  userId: BIGINT_USER_ID,
  position: "Chuyên viên Spa",
  status: "ACTIVE",
  createdAt: "2026-12-09T08:00:00.000Z",
  updatedAt: "2026-12-09T08:00:00.000Z",
};

const NETWORK_ERROR: ProviderApiErrorInfo = {
  code: "NETWORK_ERROR",
  category: "uncertain",
  outcome: "unknown",
  status: null,
  retryAfterSeconds: null,
  shouldReconcile: true,
};

describe("Provider staff management logic & BIGINT safety", () => {
  it("preserves BIGINT > Number.MAX_SAFE_INTEGER across validation, decode, API, filter, and summary", async () => {
    assert.deepEqual(
      validateCreateStaffDraft({
        userId: BIGINT_USER_ID,
        position: "Chuyên viên Spa",
      }),
      {},
    );
    assert.ok(
      validateCreateStaffDraft({ userId: "0", position: "" }).userId,
    );
    assert.ok(
      validateCreateStaffDraft({
        userId: "9223372036854775808",
        position: "",
      }).userId,
    );
    assert.ok(
      validateEditStaffDraft({
        userId: BIGINT_USER_ID,
        position: "a".repeat(101),
      }).position,
    );
    assert.equal(normalizePositionInput("   "), null);
    assert.equal(normalizePositionInput(" Groomer "), "Groomer");

    const decoded = decodeProviderStaffMember(SAMPLE_STAFF, BIGINT_STAFF_ID);
    assert.equal(decoded.id, BIGINT_STAFF_ID);
    assert.equal(decoded.providerId, BIGINT_PROVIDER_ID);
    assert.equal(decoded.userId, BIGINT_USER_ID);

    const api = createProviderWorkspaceApi({
      cache: null,
      bffRequestImpl: async (path, options, decode) => {
        if (path === "/providers/staff" && options?.method === "POST") {
          assert.deepEqual(options.body, {
            userId: BIGINT_USER_ID,
            position: "Chuyên viên Spa",
          });
          return {
            status: 201,
            body: decode ? decode(SAMPLE_STAFF) : SAMPLE_STAFF,
            headers: new Headers(),
          };
        }
        throw new Error(`Unexpected call: ${options?.method} ${path}`);
      },
    });
    const added = await api.addProviderStaff({
      userId: BIGINT_USER_ID,
      position: "Chuyên viên Spa",
    });
    assert.equal(added.userId, BIGINT_USER_ID);

    const list: ProviderStaffMember[] = [
      SAMPLE_STAFF,
      { ...SAMPLE_STAFF, id: "9007199254741001", userId: "45", status: "INACTIVE" },
    ];
    assert.deepEqual(summarizeProviderStaff(list), {
      total: 2,
      active: 1,
      inactive: 1,
    });
    assert.equal(
      filterProviderStaff(list, { query: BIGINT_USER_ID, status: "ALL" }).length,
      1,
    );
    assert.equal(
      filterProviderStaff(list, { query: "", status: "INACTIVE" }).length,
      1,
    );
  });

  it("handles uncertain create (preSubmitIds no-candidate-observed -> created) and survives dialog close/reopen", () => {
    const identity = "gen-1:30:PROVIDER_OWNER";
    let session = openStaffDialogSession(
      INITIAL_STAFF_DIALOG_SESSION,
      identity,
      "create",
    );
    session = enterStaffUncertainSession(session, {
      identity,
      mode: "create",
      staffId: null,
      targetUserId: BIGINT_USER_ID,
      draft: { userId: BIGINT_USER_ID, position: "Chuyên viên Spa" },
      uncertain: {
        kind: "create",
        preSubmitIds: ["100"],
        userId: BIGINT_USER_ID,
        position: "Chuyên viên Spa",
      },
      error: NETWORK_ERROR,
    });

    const closed = closeStaffDialogSession(session);
    assert.equal(closed.dialogOpen, false);
    assert.ok(closed.pendingUncertain);

    const reopened = reopenPendingStaffUncertainSession(closed, identity);
    assert.equal(reopened.dialogOpen, true);
    assert.equal(reopened.editor?.draft.userId, BIGINT_USER_ID);
    assert.equal(reopened.editor?.uncertain?.kind, "create");

    const spec = reopened.pendingUncertain!.uncertain;
    assert.equal(spec.kind, "create");
    assert.deepEqual(reconcileStaffCreate(spec, []), {
      outcome: "no-candidate-observed",
    });
    assert.deepEqual(reconcileStaffCreate(spec, [SAMPLE_STAFF]), {
      outcome: "created",
      staff: SAMPLE_STAFF,
    });
  });

  it("handles uncertain edit, deactivate, and reactivate reconciliation (source-observed vs applied vs not-found)", () => {
    assert.deepEqual(
      reconcileStaffMutation(
        { kind: "edit", staffId: BIGINT_STAFF_ID, expectedPosition: "Trưởng nhóm" },
        [SAMPLE_STAFF],
      ),
      { outcome: "source-observed", staff: SAMPLE_STAFF },
    );
    const edited = { ...SAMPLE_STAFF, position: "Trưởng nhóm" };
    assert.deepEqual(
      reconcileStaffMutation(
        { kind: "edit", staffId: BIGINT_STAFF_ID, expectedPosition: "Trưởng nhóm" },
        [edited],
      ),
      { outcome: "applied", staff: edited },
    );

    assert.deepEqual(
      reconcileStaffMutation(
        { kind: "deactivate", staffId: BIGINT_STAFF_ID },
        [SAMPLE_STAFF],
      ),
      { outcome: "source-observed", staff: SAMPLE_STAFF },
    );
    const inactive = { ...SAMPLE_STAFF, status: "INACTIVE" as const };
    assert.deepEqual(
      reconcileStaffMutation(
        { kind: "deactivate", staffId: BIGINT_STAFF_ID },
        [inactive],
      ),
      { outcome: "applied", staff: inactive },
    );
    assert.deepEqual(
      reconcileStaffMutation(
        { kind: "reactivate", staffId: BIGINT_STAFF_ID },
        [SAMPLE_STAFF],
      ),
      { outcome: "applied", staff: SAMPLE_STAFF },
    );
    assert.deepEqual(
      reconcileStaffMutation(
        { kind: "reactivate", staffId: BIGINT_STAFF_ID },
        [],
      ),
      { outcome: "not-found" },
    );
  });
});
