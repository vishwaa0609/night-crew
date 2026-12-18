// Free-tier OpenRouter only, one model. No rotation: the shift stops on the first rate-limit/quota error.
export const DEFAULT_MODELS = ["openrouter:nvidia/nemotron-3-ultra-550b-a55b:free"];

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
    upper.includes("429")
  );
}
