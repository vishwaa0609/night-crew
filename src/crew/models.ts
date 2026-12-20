// One free-tier model. No rotation: the shift stops on the first rate-limit/quota error.
// Gemini free tier by default; "openrouter:<model>:free" also works (set NIGHT_CREW_MODELS).
export const DEFAULT_MODELS = ["google:gemini-3.5-flash-lite"];

export function parseModelList(value?: string): string[] {
  if (!value || !value.trim()) {
    return [...DEFAULT_MODELS];
  }
  const models = value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return models.length > 0 ? models : [...DEFAULT_MODELS];
}

import { modelRouter, createProviderFromModel } from "@future-agi/omega-core";

export function createCrewRouter(models: string[] = DEFAULT_MODELS) {
  // retry: false — a refused request (429) is never sent again; the shift stops instead.
  const providers = models.slice(0, 1).map((model) => createProviderFromModel(model, { retry: false }));
  return modelRouter({
    id: "night-crew-model",
    providers,
    fallbackOnError: false,
  });
}

export function tirionModelName(spec: string): string {
  for (const prefix of ["openrouter:", "google:"]) {
    if (spec.startsWith(prefix)) return spec.substring(prefix.length);
  }
  return spec;
}

export function isQuotaError(text: string): boolean {
  if (!text) return false;
  const upper = text.toUpperCase();
  return (
    upper.includes("RESOURCE_EXHAUSTED") ||
    upper.includes("QUOTA") ||
    upper.includes("RATE LIMIT") ||
    upper.includes("RATE_LIMIT") ||
    upper.includes("RATE-LIMIT") ||
    upper.includes("TOO MANY REQUESTS") ||
    /\b429\b/.test(upper)
  );
}

/** The Tirion provider profile for a model spec: google for "google:"/"gemini:", openrouter for "openrouter:". */
export function tirionProviderProfile(spec: string): string {
  if (spec.startsWith("openrouter:")) return "openrouter";
  return "google";
}

/**
 * The time zone of the provider's daily free quota: Gemini resets at midnight Pacific time,
 * OpenRouter at 00:00 UTC.
 */
export function quotaDayTimeZone(spec: string): string {
  return spec.startsWith("openrouter:") ? "UTC" : "America/Los_Angeles";
}

/** A provider that is busy right now (503 / overloaded), as opposed to a spent quota. */
export function isProviderBusyError(text: string): boolean {
  if (!text) return false;
  const upper = text.toUpperCase();
  return (
    upper.includes("HIGH DEMAND") ||
    upper.includes("OVERLOADED") ||
    upper.includes("UNAVAILABLE") ||
    upper.includes(" 503")
  );
}
