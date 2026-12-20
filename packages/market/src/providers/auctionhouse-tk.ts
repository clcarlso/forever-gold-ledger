import type { ItemObservation } from "../observation";
import { ProviderError } from "../types";
import { BaseLiveProvider, type LiveMarket } from "./live";
import { PROVIDER_POLICIES } from "./policy";

/**
 * AuctionHouse TK (https://auctionhouse.tk.gg/data/): free, no key, republishes
 * Blizzard's hourly snapshots with order books (up to 60 levels) and inferred
 * volume. The docs name the endpoints but not the JSON fields, so the parser is
 * deliberately not written yet: one look at a real response is needed first.
 */
export class AuctionhouseTkProvider extends BaseLiveProvider {
  readonly policy = PROVIDER_POLICIES["auctionhouse-tk"];

  protected baseUrl(): string {
    return this.cfg.baseUrl ?? "https://auctionhouse.tk.gg";
  }

  /** Market keys are {region}-{rulesetId}-{houseId}; US Normal Horde is us-2-114. */
  static marketKey(m: LiveMarket): string {
    return `${m.region}-${m.rulesetId}-${m.houseId}`;
  }

  supports(m: LiveMarket): boolean {
    return m.region === "us" || m.region === "eu";
  }

  async items(_m: LiveMarket, _ids: number[]): Promise<ItemObservation[]> {
    throw new ProviderError("AuctionHouse TK adapter needs its response format confirmed before use (GET /api/m/{key}/item/{id}).", this.policy.id, false);
  }

  override async health() {
    return { ok: false, detail: "Not enabled: response format not yet confirmed" };
  }
}
