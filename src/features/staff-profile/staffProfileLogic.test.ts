import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "../../lib/api/errors";
import {
  decodeStaffUserProfile,
  hasStaffProfileChanges,
  isUncertainProfileError,
  prepareStaffProfileUpdate,
  reconcileStaffProfileUpdate,
  staffProfileToDraft,
  validateStaffProfileDraft,
} from "./staffProfileLogic";

const BIGINT_STAFF_USER_ID = "9007199254740993";

describe("Staff profile logic (/staff/profile)", () => {
  it("decodes PROVIDER_STAFF profile preserving BIGINT string id and validates UpdateUserProfileDto bounds", () => {
    const profile = decodeStaffUserProfile({
      id: BIGINT_STAFF_USER_ID,
      fullName: "Nguyễn Văn Staff",
      email: "staff@pawflow.test",
      phone: "0901234567",
      role: "PROVIDER_STAFF",
      status: "ACTIVE",
    });
    assert.equal(profile.id, BIGINT_STAFF_USER_ID);
    assert.deepEqual(staffProfileToDraft(profile), {
      fullName: "Nguyễn Văn Staff",
      phone: "0901234567",
    });

    assert.throws(() =>
      decodeStaffUserProfile({ ...profile, role: "CUSTOMER" }),
    );
    assert.throws(() => decodeStaffUserProfile({ ...profile, id: "0" }));

    assert.ok(
      validateStaffProfileDraft({ fullName: " A ", phone: "" }).fullName,
    );
    assert.ok(
      validateStaffProfileDraft({ fullName: "A".repeat(151), phone: "" })
        .fullName,
    );
    assert.ok(
      validateStaffProfileDraft({
        fullName: "Nguyễn Văn B",
        phone: "0".repeat(21),
      }).phone,
    );
    assert.deepEqual(
      validateStaffProfileDraft({
        fullName: "  Nguyễn Văn B  ",
        phone: "   ",
      }),
      {},
    );
    assert.deepEqual(
      prepareStaffProfileUpdate({
        fullName: "  Nguyễn Văn B  ",
        phone: "   ",
      }),
      { fullName: "Nguyễn Văn B" },
    );

    assert.equal(
      hasStaffProfileChanges(profile, {
        fullName: "Nguyễn Văn Staff",
        phone: "0901234567",
      }),
      false,
    );
    assert.equal(
      hasStaffProfileChanges(profile, {
        fullName: "Nguyễn Văn Staff Mới",
        phone: "0901234567",
      }),
      true,
    );
  });

  it("classifies uncertain network/5xx errors and reconciles GET /users/me accurately", () => {
    assert.equal(isUncertainProfileError(new ApiError("network")), true);
    assert.equal(isUncertainProfileError(new ApiError("http", 503)), true);
    assert.equal(isUncertainProfileError(new ApiError("http", 400)), false);

    const observed = decodeStaffUserProfile({
      id: BIGINT_STAFF_USER_ID,
      fullName: "Trần Thị Minh",
      email: "staff@pawflow.test",
      phone: "0988776655",
      role: "PROVIDER_STAFF",
      status: "ACTIVE",
    });

    assert.equal(
      reconcileStaffProfileUpdate(
        { fullName: "Trần Thị Minh", phone: "0988776655" },
        observed,
      ),
      "saved",
    );
    assert.equal(
      reconcileStaffProfileUpdate(
        { fullName: "Tên Chưa Lưu", phone: "0988776655" },
        observed,
      ),
      "source-observed",
    );
  });
});
