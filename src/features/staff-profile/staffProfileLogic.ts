import { ApiError } from "@/lib/api/errors";
import { vi } from "@/lib/locale";
import { validId } from "../public-catalog/query";

export type StaffUserProfile = Readonly<{
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  role: "PROVIDER_STAFF";
  status: "ACTIVE";
}>;

export type StaffProfileDraft = Readonly<{
  fullName: string;
  phone: string;
}>;

export type StaffProfileValidationErrors = Partial<
  Record<keyof StaffProfileDraft, string>
>;

export type StaffProfileUpdatePayload = Readonly<{
  fullName: string;
  phone?: string;
}>;

export function decodeStaffUserProfile(raw: unknown): StaffUserProfile {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ApiError("invalid-response");
  }
  const obj = raw as Record<string, unknown>;
  if (
    !validId(obj.id) ||
    typeof obj.fullName !== "string" ||
    typeof obj.email !== "string" ||
    (obj.phone !== null && typeof obj.phone !== "string") ||
    obj.role !== "PROVIDER_STAFF" ||
    obj.status !== "ACTIVE"
  ) {
    throw new ApiError("invalid-response");
  }
  return {
    id: obj.id,
    fullName: obj.fullName,
    email: obj.email,
    phone: obj.phone,
    role: "PROVIDER_STAFF",
    status: "ACTIVE",
  };
}

export function staffProfileToDraft(
  profile: Pick<StaffUserProfile, "fullName" | "phone">,
): StaffProfileDraft {
  return {
    fullName: profile.fullName,
    phone: profile.phone ?? "",
  };
}

export function prepareStaffProfileUpdate(
  draft: StaffProfileDraft,
): StaffProfileUpdatePayload {
  const fullName = draft.fullName.trim();
  const phone = draft.phone.trim();
  return phone !== "" ? { fullName, phone } : { fullName };
}

export function validateStaffProfileDraft(
  draft: StaffProfileDraft,
): StaffProfileValidationErrors {
  const errors: StaffProfileValidationErrors = {};
  const payload = prepareStaffProfileUpdate(draft);
  const t = vi.staff.profile.form.validation;

  if (payload.fullName.length < 2 || payload.fullName.length > 150) {
    errors.fullName = t.fullName;
  }
  if (payload.phone && payload.phone.length > 20) {
    errors.phone = t.phone;
  }
  return errors;
}

export function hasStaffProfileChanges(
  profile: StaffUserProfile,
  draft: StaffProfileDraft,
): boolean {
  const next = prepareStaffProfileUpdate(draft);
  const nameChanged = next.fullName !== profile.fullName;
  const phoneChanged =
    next.phone !== undefined && next.phone !== (profile.phone ?? "");
  return nameChanged || phoneChanged;
}

export function isUncertainProfileError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  if (error.kind === "network" || error.kind === "invalid-response") {
    return true;
  }
  return error.kind === "http" && error.status !== null && error.status >= 500;
}

export function reconcileStaffProfileUpdate(
  expected: StaffProfileUpdatePayload,
  observed: StaffUserProfile,
): "saved" | "source-observed" {
  const nameMatches = observed.fullName === expected.fullName;
  const phoneMatches =
    expected.phone === undefined || observed.phone === expected.phone;
  return nameMatches && phoneMatches ? "saved" : "source-observed";
}
