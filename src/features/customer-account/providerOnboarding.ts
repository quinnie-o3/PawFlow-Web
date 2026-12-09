import { vi } from "../../lib/locale";
import type { SessionView } from "../session/model";
import {
  classifyProviderError,
  type CreateProviderProfileInput,
  type ProviderApiErrorInfo,
} from "../provider-workspace/liveApi";
import { getProviderErrorMessage } from "../provider-workspace/lifecycle";

export type ProviderOnboardingDraft = Readonly<{
  businessName: string;
  address: string;
  phone: string;
  description: string;
}>;

export type ProviderOnboardingErrors = Partial<
  Record<keyof ProviderOnboardingDraft, string>
>;

export const EMPTY_PROVIDER_ONBOARDING_DRAFT: ProviderOnboardingDraft = {
  businessName: "",
  address: "",
  phone: "",
  description: "",
};

export function validateProviderOnboardingDraft(
  draft: ProviderOnboardingDraft,
): ProviderOnboardingErrors {
  const errors: ProviderOnboardingErrors = {};
  const businessName = draft.businessName.trim();
  const address = draft.address.trim();
  const phone = draft.phone.trim();
  const t = vi.customer.account.providerOnboarding.validation;

  if (businessName.length < 2 || businessName.length > 200) {
    errors.businessName = t.businessName;
  }
  if (address.length < 5) {
    errors.address = t.address;
  }
  if (phone.length > 20) {
    errors.phone = t.phone;
  }
  return errors;
}

/**
 * Mirrors PawFlow-API CreateProviderDto:
 * trims businessName & address; trims phone & description and omits blank strings.
 */
export function buildCreateProviderPayload(
  draft: ProviderOnboardingDraft,
): CreateProviderProfileInput {
  const businessName = draft.businessName.trim();
  const address = draft.address.trim();
  const phone = draft.phone.trim();
  const description = draft.description.trim();

  return {
    businessName,
    address,
    ...(phone !== "" ? { phone } : {}),
    ...(description !== "" ? { description } : {}),
  };
}

export type MappedOnboardingError = Readonly<{
  info: ProviderApiErrorInfo;
  message: string;
}>;

export function mapProviderOnboardingError(
  error: unknown,
): MappedOnboardingError {
  const info = classifyProviderError(error, "create-profile");
  const custom = vi.customer.account.providerOnboarding.errors;
  if (info.code === "PROVIDER_ALREADY_EXISTS") {
    return { info, message: custom.PROVIDER_ALREADY_EXISTS };
  }
  if (info.code === "FORBIDDEN_ROLE") {
    return { info, message: custom.FORBIDDEN_ROLE };
  }
  if (info.code === "INVALID_INPUT") {
    return { info, message: custom.INVALID_INPUT };
  }
  return { info, message: getProviderErrorMessage(info) };
}

export type OnboardingReconcileOutcome =
  | "upgraded-owner"
  | "still-customer"
  | "other-role"
  | "no-session";

export function reconcileProviderOnboardingSession(
  view: SessionView | null,
): OnboardingReconcileOutcome {
  const role = view?.user?.role ?? null;
  if (role === null) return "no-session";
  if (role === "PROVIDER_OWNER") return "upgraded-owner";
  if (role === "CUSTOMER") return "still-customer";
  return "other-role";
}
