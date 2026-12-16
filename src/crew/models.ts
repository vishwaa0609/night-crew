export const DEFAULT_MODELS = [
  "google:gemini-3.5-flash-lite",
  "google:gemini-3.1-flash-lite",
  "google:gemma-4-31b-it",
];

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
  const providers = models.map((model) => createProviderFromModel(model));
  return modelRouter({
    id: "night-crew-model",
    providers,
    fallbackOnError: true,
  });
}

export function tirionModelName(spec: string): string {
  if (spec.startsWith("google:")) {
    return spec.substring("google:".length);
  }
  return spec;
}

export function isQuotaError(text: string): boolean {
  if (!text) return false;
  const upper = text.toUpperCase();
  return (
    upper.includes("RESOURCE_EXHAUSTED") ||
    upper.includes("QUOTA") ||
    upper.includes("429")
  );
}
