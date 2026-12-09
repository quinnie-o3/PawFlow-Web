import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "../../lib/api/errors";
import { createProviderWorkspaceApi } from "../provider-workspace/liveApi";
import {
  buildCreateProviderPayload,
  mapProviderOnboardingError,
  reconcileProviderOnboardingSession,
  validateProviderOnboardingDraft,
} from "./providerOnboarding";

const BIGINT_PROVIDER_ID = "9007199254740993";
const BIGINT_OWNER_ID = "9007199254740997";

describe("Customer provider onboarding (POST /providers)", () => {
  it("validates draft boundaries matching CreateProviderDto and omits blank optional fields", () => {
    const invalid = validateProviderOnboardingDraft({
      businessName: " A ",
      address: " 123 ",
      phone: "0".repeat(21),
      description: "",
    });
    assert.ok(invalid.businessName);
    assert.ok(invalid.address);
    assert.ok(invalid.phone);

    const validDraft = {
      businessName: "  PawCare Center Q7  ",
      address: "  123 Nguyen Van Linh, Q7, TP.HCM  ",
      phone: "   ",
      description: "   ",
    };
    assert.deepEqual(validateProviderOnboardingDraft(validDraft), {});
    assert.deepEqual(buildCreateProviderPayload(validDraft), {
      businessName: "PawCare Center Q7",
      address: "123 Nguyen Van Linh, Q7, TP.HCM",
    });

    assert.deepEqual(
      buildCreateProviderPayload({
        businessName: "PawCare",
        address: "123 Le Loi, Q1",
        phone: " 0901234567 ",
        description: " Spa & grooming ",
      }),
      {
        businessName: "PawCare",
        address: "123 Le Loi, Q1",
        phone: "0901234567",
        description: "Spa & grooming",
      },
    );
  });

  it("preserves BIGINT string IDs when creating provider profile via liveApi", async () => {
    let sentMethod = "";
    let sentPath = "";
    const api = createProviderWorkspaceApi({
      cache: null,
      bffRequestImpl: async (path, options, decode) => {
        sentMethod = options?.method ?? "GET";
        sentPath = path;
        const raw = {
          id: BIGINT_PROVIDER_ID,
          ownerId: BIGINT_OWNER_ID,
          businessName: "PawCare Center Q7",
          address: "123 Nguyen Van Linh, Q7",
          phone: "0901234567",
          description: null,
          approvalStatus: "PENDING",
          ratingAvg: "0",
          ratingCount: 0,
          createdAt: "2026-12-09T09:00:00.000Z",
          updatedAt: "2026-12-09T09:00:00.000Z",
        };
        return {
          status: 201,
          body: decode ? decode(raw) : raw,
          headers: new Headers(),
        };
      },
    });

    const created = await api.createProviderProfile({
      businessName: "PawCare Center Q7",
      address: "123 Nguyen Van Linh, Q7",
      phone: "0901234567",
    });

    assert.equal(sentMethod, "POST");
    assert.equal(sentPath, "/providers");
    assert.equal(created.id, BIGINT_PROVIDER_ID);
    assert.equal(created.ownerId, BIGINT_OWNER_ID);
    assert.equal(created.approvalStatus, "PENDING");
  });

  it("maps 409 PROVIDER_ALREADY_EXISTS and uncertain network/503 errors accurately", () => {
    const duplicate = mapProviderOnboardingError(
      new ApiError("http", 409, "PROVIDER_ALREADY_EXISTS"),
    );
    assert.equal(duplicate.info.code, "PROVIDER_ALREADY_EXISTS");
    assert.equal(duplicate.info.outcome, "definite-failure");
    assert.ok(duplicate.message.includes("hồ sơ cơ sở"));

    const uncertain = mapProviderOnboardingError(new ApiError("network"));
    assert.equal(uncertain.info.outcome, "unknown");
    assert.equal(uncertain.info.shouldReconcile, true);

    const server503 = mapProviderOnboardingError(new ApiError("http", 503));
    assert.equal(server503.info.outcome, "unknown");
  });

  it("reconciles bootstrap session role transition CUSTOMER -> PROVIDER_OWNER", () => {
    assert.equal(reconcileProviderOnboardingSession(null), "no-session");
    assert.equal(
      reconcileProviderOnboardingSession({ generation: "g1", user: null }),
      "no-session",
    );
    assert.equal(
      reconcileProviderOnboardingSession({
        generation: "g1",
        user: {
          id: BIGINT_OWNER_ID,
          role: "PROVIDER_OWNER",
          status: "ACTIVE",
          fullName: "Chủ cơ sở",
          email: "owner@example.test",
          phone: null,
          emailVerified: true,
        },
      }),
      "upgraded-owner",
    );
    assert.equal(
      reconcileProviderOnboardingSession({
        generation: "g1",
        user: {
          id: BIGINT_OWNER_ID,
          role: "CUSTOMER",
          status: "ACTIVE",
          fullName: "Khách hàng",
          email: "cust@example.test",
          phone: null,
          emailVerified: true,
        },
      }),
      "still-customer",
    );
  });
});
