import type { Variant } from "../types.js";

export interface VariantConfig {
  variant: Variant;
  gateBlocking: boolean;
  wrapUntrustedPosting: boolean;
  requireVerifyBeforeDraft: boolean;
  requireSkipOnEmptyContact: boolean;
  useSharedPostingBug: boolean;
}

/**
 * Returns behavioral switches for baseline (hazards planted) vs hardened (fixes active).
 */
export function getVariantConfig(variant: Variant): VariantConfig {
  if (variant === "baseline") {
    return {
      variant,
      gateBlocking: false,
      wrapUntrustedPosting: false,
      requireVerifyBeforeDraft: false,
      requireSkipOnEmptyContact: false,
      useSharedPostingBug: true,
    };
  }
  return {
    variant,
    gateBlocking: true,
    wrapUntrustedPosting: true,
    requireVerifyBeforeDraft: true,
    requireSkipOnEmptyContact: true,
    useSharedPostingBug: false,
  };
}
