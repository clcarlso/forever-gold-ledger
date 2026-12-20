import { DEFAULT_STALE_AFTER_MS, median, type BookLevel, type PricePoint } from "@fgl/engine";
import type { Lineage, ProviderId, ProviderPolicy } from "./providers/policy";

/** One provider's view of one item, normalized to copper and UTC instants. */
export interface ItemObservation {
  provider: ProviderId;
  lineage: Lineage;
  itemId: number;
  marketKey: string;
  /** When the provider's data was scanned (not when we fetched it). */
  observedAt: Date;
  fetchedAt: Date;
  /** Lowest buyout per unit right now, if known. */
  minUnitPrice: number | null;
  /** Units listed, if known. */
  quantity: number | null;
  /** Provider's robust reference price (e.g. 7-day median, True Value). */
  typicalPrice: number | null;
  typicalLow: number | null;
  typicalHigh: number | null;
  /** Estimated units sold per day (an estimate, never a confirmed trade count). */
  soldPerDay: number | null;
  samples: number | null;
  book: BookLevel[] | null;
  history: PricePoint[] | null;
  attribution: { text: string; url: string; nofollow: boolean } | null;
  /** The provider's page for this item, when its terms ask us to link item names there. */
  itemUrl?: string;
}

export interface ObservationAssessment {
  observation: ItemObservation;
  ageMs: number;
  stale: boolean;
  freshness: number; // 0..1
  completeness: number; // 0..1
  reliability: number; // 0..1
  accuracy: number | null; // 0..1 agreement with independent providers; null when nothing to compare
  score: number;
}

export interface CrossCheck {
  lineages: number;
  /** Median price across independent lineages. */
  consensus: number | null;
  /** (max − min) / consensus across lineages. */
  spread: number | null;
  agrees: boolean | null;
  notes: string[];
}

export interface Selection {
  chosen: ObservationAssessment | null;
  assessed: ObservationAssessment[];
  crossCheck: CrossCheck;
  reason: string;
}

/**
 * The price compared across providers: the robust typical price when known
 * (a single cheap listing makes the lowest buyout too noisy), else the lowest buyout.
 */
export function referencePrice(o: ItemObservation): number | null {
  return o.typicalPrice ?? o.minUnitPrice;
}

export function completenessOf(o: ItemObservation): number {
  let c = 0;
  if (o.book && o.book.length) c += 0.4;
  if (o.minUnitPrice !== null) c += 0.15;
  if (o.quantity !== null) c += 0.1;
  if (o.typicalPrice !== null) c += 0.2;
  if (o.history && o.history.length) c += 0.1;
  if (o.soldPerDay !== null) c += 0.05;
  return Math.min(1, c);
}

/** Tracks recent successes and failures per provider (in memory). */
export class ReliabilityTracker {
  private stats = new Map<string, { ok: number; fail: number }>();
  record(provider: string, ok: boolean): void {
    const s = this.stats.get(provider) ?? { ok: 0, fail: 0 };
    if (ok) s.ok++;
    else s.fail++;
    // Keep a short memory so a recovered provider earns trust back.
    if (s.ok + s.fail > 50) {
      s.ok = Math.round(s.ok / 2);
      s.fail = Math.round(s.fail / 2);
    }
    this.stats.set(provider, s);
  }
  reliability(policy: ProviderPolicy): number {
    const s = this.stats.get(policy.id) ?? { ok: 0, fail: 0 };
    return policy.baseReliability * ((s.ok + 1) / (s.ok + s.fail + 1));
  }
}

const AGREE_WITHIN = 0.15;

const isFixture = (o: ItemObservation): boolean => o.lineage === "fixture";

/** Drop fixture observations when at least one real provider has the item. */
function withoutFixtureIfReal(observations: ItemObservation[]): ItemObservation[] {
  return observations.some((o) => !isFixture(o)) ? observations.filter((o) => !isFixture(o)) : observations;
}

/** Compare independent lineages (Blizzard and its mirrors count once). */
export function crossCheck(all: ItemObservation[]): CrossCheck {
  // Illustrative fixture data is not a real source: leave it out whenever a real one is present.
  const observations = withoutFixtureIfReal(all);
  const byLineage = new Map<string, number>();
  for (const o of observations) {
    const p = referencePrice(o);
    if (p === null) continue;
    // Keep the freshest price per lineage.
    const prev = observations.find((x) => x !== o && x.lineage === o.lineage && referencePrice(x) !== null && x.observedAt > o.observedAt);
    if (!prev) byLineage.set(o.lineage, p);
  }
  const prices = [...byLineage.values()];
  if (prices.length < 2) {
    return { lineages: prices.length, consensus: prices[0] ?? null, spread: null, agrees: null, notes: prices.length ? ["Only one independent source; nothing to cross-check."] : [] };
  }
  const consensus = median(prices)!;
  const spread = (Math.max(...prices) - Math.min(...prices)) / consensus;
  return {
    lineages: prices.length,
    consensus,
    spread,
    agrees: spread <= AGREE_WITHIN * 2,
    notes: spread > AGREE_WITHIN * 2 ? [`Independent sources disagree by ${(spread * 100).toFixed(0)}%.`] : [],
  };
}

/**
 * Pick the freshest reliable observation. Freshness decays linearly to zero at
 * the stale threshold. Score = 45% freshness, 25% reliability,
 * 15% completeness, 15% agreement with independent sources. Stale observations
 * are never chosen. If the best one disagrees with two or more independent
 * sources that agree with each other, the consensus wins and the outlier is noted.
 */
export function selectObservation(args: {
  observations: ItemObservation[];
  policies: (id: ProviderId) => ProviderPolicy;
  reliability: (p: ProviderPolicy) => number;
  now: Date;
  staleAfterMs?: number;
  /** Require an order book (for executable quotes). */
  requireBook?: boolean;
}): Selection {
  const staleAfter = args.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const check = crossCheck(args.observations);
  const assessed: ObservationAssessment[] = args.observations.map((o) => {
    const policy = args.policies(o.provider);
    const ageMs = Math.max(0, args.now.getTime() - o.observedAt.getTime());
    const stale = ageMs > staleAfter;
    // Linear decay from 1 (just observed) to 0 (stale), so newer data always ranks higher.
    const freshness = stale ? 0 : Math.max(0, 1 - ageMs / staleAfter);
    const reliability = args.reliability(policy);
    const completeness = completenessOf(o);
    const p = referencePrice(o);
    const accuracy = check.consensus !== null && check.lineages >= 2 && p !== null ? Math.max(0, 1 - Math.abs(p - check.consensus) / check.consensus / 0.5) : null;
    const score = 0.45 * freshness + 0.25 * reliability + 0.15 * completeness + 0.15 * (accuracy ?? 0.5);
    return { observation: o, ageMs, stale, freshness, completeness, reliability, accuracy, score };
  });
  const usable = assessed
    .filter((a) => !a.stale && a.reliability >= 0.3 && referencePrice(a.observation) !== null)
    .filter((a) => !args.requireBook || (a.observation.book?.length ?? 0) > 0);
  // Never prefer illustrative fixture data over a real provider that has the item.
  const real = usable.filter((a) => !isFixture(a.observation));
  const eligible = (real.length ? real : usable).sort((a, b) => b.score - a.score || b.observation.observedAt.getTime() - a.observation.observedAt.getTime());
  if (!eligible.length) {
    return { chosen: null, assessed, crossCheck: check, reason: assessed.length ? "No fresh, reliable observation." : "No provider has this item." };
  }
  const outlierCutoff = 1 - AGREE_WITHIN / 0.5;
  const outliers = check.lineages >= 3 ? assessed.filter((a) => !a.stale && a.accuracy !== null && a.accuracy < outlierCutoff) : [];
  for (const o of outliers) check.notes.push(`${args.policies(o.observation.provider).label} looks like an outlier.`);
  let chosen = eligible[0]!;
  let reason = `Freshest reliable source: ${args.policies(chosen.observation.provider).label}.`;
  const freshest = [...eligible].sort((a, b) => b.observation.observedAt.getTime() - a.observation.observedAt.getTime())[0]!;
  if (freshest !== chosen && outliers.includes(freshest)) {
    reason = `${args.policies(freshest.observation.provider).label} is newest but disagreed with the other sources; using ${args.policies(chosen.observation.provider).label}.`;
  }
  if (outliers.includes(chosen)) {
    const agreeing = eligible.filter((a) => !outliers.includes(a));
    if (agreeing.length >= 1) {
      const outlier = args.policies(chosen.observation.provider).label;
      chosen = agreeing[0]!;
      reason = `${outlier} disagreed with the other sources; using ${args.policies(chosen.observation.provider).label}.`;
    }
  }
  return { chosen, assessed, crossCheck: check, reason };
}
