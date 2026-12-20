import type { MarketAdapter, MarketIdentity, NormalizedSnapshot, ProviderHealth } from "./types";
import { ProviderError } from "./types";

/**
 * Placeholder for the Forever AH fallback provider. Its API contract, attribution
 * and request limits must be confirmed before this is implemented, so every call
 * reports the provider as not configured rather than guessing at endpoints.
 */
export class ForeverAhAdapter implements MarketAdapter {
  readonly provider = "forever-ah";
  readonly label = "Forever AH";
  readonly ttlDays = 30;

  constructor(private readonly cfg: { baseUrl?: string; apiKey?: string } = {}) {}

  async fetchSnapshot(_market: MarketIdentity): Promise<NormalizedSnapshot> {
    throw new ProviderError("Forever AH adapter is not implemented yet: its API terms and format need confirming.", this.provider, false);
  }

  async health(): Promise<ProviderHealth> {
    return { ok: false, detail: this.cfg.baseUrl ? "Forever AH adapter not implemented yet" : "Forever AH not configured" };
  }
}
