import { formatAge } from "@fgl/core";

export type FreshnessStatus = "fresh" | "stale" | "missing" | "unavailable";

export interface Freshness {
  status: FreshnessStatus;
  observedAt: Date | null;
  ageMs: number | null;
  /** Only fresh data may produce buy recommendations or alerts. */
  actionable: boolean;
  explanation: string;
}

export const DEFAULT_STALE_AFTER_MS = 2 * 60 * 60 * 1000;

export function assessFreshness(args: {
  observedAt: Date | null;
  now: Date;
  staleAfterMs?: number;
  providerAvailable?: boolean;
  providerError?: string;
}): Freshness {
  const staleAfterMs = args.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  if (args.providerAvailable === false && !args.observedAt) {
    return {
      status: "unavailable",
      observedAt: null,
      ageMs: null,
      actionable: false,
      explanation: `The market data provider is unavailable${args.providerError ? ` (${args.providerError})` : ""} and no snapshot is stored, so no recommendations can be made.`,
    };
  }
  if (!args.observedAt) {
    return {
      status: "missing",
      observedAt: null,
      ageMs: null,
      actionable: false,
      explanation: "No market snapshot has been ingested yet, so no recommendations can be made.",
    };
  }
  const ageMs = args.now.getTime() - args.observedAt.getTime();
  if (ageMs > staleAfterMs) {
    return {
      status: "stale",
      observedAt: args.observedAt,
      ageMs,
      actionable: false,
      explanation: `The latest snapshot is ${formatAge(ageMs)} old (stale after ${formatAge(staleAfterMs)}). Prices are shown for reference only; buy recommendations are disabled until fresh data arrives.`,
    };
  }
  return {
    status: "fresh",
    observedAt: args.observedAt,
    ageMs,
    actionable: true,
    explanation: `Snapshot is ${formatAge(ageMs)} old.`,
  };
}
