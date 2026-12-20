import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { AggregatePoint, MarketAdapter, MarketIdentity, NormalizedListing, NormalizedSnapshot } from "./types";

const level = z.tuple([z.number().int().positive(), z.number().int().positive()]);

export const fixtureSchema = z.object({
  meta: z.object({
    description: z.string(),
    provider: z.string(),
    schemaVersion: z.number().int(),
    observedAt: z.string(),
    historyHours: z.number().int().min(0).max(24 * 30),
    market: z.object({
      region: z.enum(["us", "eu"]),
      faction: z.enum(["horde", "alliance", "neutral"]),
      ruleset: z.enum(["normal", "pvp", "rp", "rppvp"]),
      houseId: z.number().int(),
      namespace: z.string(),
    }),
  }),
  defaultCharacter: z.object({
    name: z.string(),
    level: z.number().int(),
    className: z.string(),
    professions: z.record(z.string(), z.number().int()),
    knownRecipeIds: z.array(z.number().int()),
  }),
  items: z.array(
    z.object({
      id: z.number().int().positive(),
      name: z.string().min(1),
      aliases: z.array(z.string()),
      category: z.enum(["trade-goods", "consumable", "gear", "quest", "other"]),
      vendorSellCopper: z.number().int().nonnegative(),
      vendorBuyCopper: z.number().int().positive().nullable(),
      stackSize: z.number().int().positive(),
      history: z.object({ basePrice: z.number().int().positive(), volatility: z.number().min(0).max(1), typicalSupply: z.number().int().nonnegative() }),
      /** [quantity, unit price] per listing */
      book: z.array(level),
      /** [quantity, bid] bid-only listings (excluded from buyout quotes) */
      bidOnly: z.array(level),
    }),
  ),
  recipes: z.array(
    z.object({
      id: z.number().int().positive(),
      name: z.string(),
      profession: z.string(),
      skillRequired: z.number().int().nonnegative(),
      outputItemId: z.number().int().positive(),
      outputQuantity: z.number().int().positive(),
      materials: z.array(z.object({ itemId: z.number().int().positive(), quantity: z.number().int().positive() })).min(1),
    }),
  ),
});

export type FixtureData = z.infer<typeof fixtureSchema>;

export const DEFAULT_FIXTURE_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/normal-horde-us.json");

export function loadFixture(file: string = DEFAULT_FIXTURE_PATH): FixtureData {
  const data = fixtureSchema.parse(JSON.parse(readFileSync(/*turbopackIgnore: true*/ file, "utf8")));
  const ids = new Set(data.items.map((i) => i.id));
  for (const r of data.recipes) {
    for (const id of [r.outputItemId, ...r.materials.map((m) => m.itemId)]) {
      if (!ids.has(id)) throw new Error(`Fixture recipe ${r.name} references unknown item ${id}`);
    }
  }
  return data;
}

/** Deterministic PRNG so fixture history is stable across runs. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface FixtureAdapterOptions {
  data?: FixtureData;
  file?: string;
  /** Pretend the snapshot was observed `ageMinutes` before `now()` (for demos). */
  rebaseToNow?: { now: () => Date; ageMinutes: number };
  /** Simulate an outage. */
  failWith?: string;
}

/** Reads the bundled fixture. Never touches the network. */
export class FixtureAdapter implements MarketAdapter {
  readonly provider = "fixture";
  readonly label = "Fixture data (illustrative, not live)";
  readonly ttlDays = 30;
  readonly data: FixtureData;

  constructor(private readonly opts: FixtureAdapterOptions = {}) {
    this.data = opts.data ?? loadFixture(opts.file);
  }

  observedAt(): Date {
    if (this.opts.rebaseToNow) {
      const now = this.opts.rebaseToNow.now();
      // Round to the minute so repeated calls in the same minute dedupe.
      const t = Math.floor(now.getTime() / 60_000) * 60_000 - this.opts.rebaseToNow.ageMinutes * 60_000;
      return new Date(t);
    }
    return new Date(this.data.meta.observedAt);
  }

  get market(): MarketIdentity {
    return this.data.meta.market;
  }

  async health() {
    if (this.opts.failWith) return { ok: false, detail: this.opts.failWith };
    return { ok: true, detail: "Fixture file loaded" };
  }

  async fetchSnapshot(_market: MarketIdentity): Promise<NormalizedSnapshot> {
    if (this.opts.failWith) throw new Error(this.opts.failWith);
    const observedAt = this.observedAt();
    const listings: NormalizedListing[] = [];
    for (const item of this.data.items) {
      item.book.forEach(([quantity, unitPrice], i) => {
        listings.push({ auctionId: `fx-${item.id}-${i}`, itemId: item.id, variant: "", unitPrice, bid: null, quantity, timeLeft: "LONG" });
      });
      item.bidOnly.forEach(([quantity, bid], i) => {
        listings.push({ auctionId: `fx-${item.id}-bid-${i}`, itemId: item.id, variant: "", unitPrice: null, bid, quantity, timeLeft: "MEDIUM" });
      });
    }
    return {
      provider: this.provider,
      // The fixture only describes its own market; ingestion rejects it for any other.
      market: this.data.meta.market,
      observedAt,
      fetchedAt: observedAt,
      schemaVersion: this.data.meta.schemaVersion,
      listings,
    };
  }

  /** Hourly aggregate history ending one hour before the snapshot. */
  history(): AggregatePoint[] {
    const end = this.observedAt().getTime();
    const points: AggregatePoint[] = [];
    for (const item of this.data.items) {
      const rnd = mulberry32(item.id);
      const { basePrice, volatility, typicalSupply } = item.history;
      for (let h = this.data.meta.historyHours; h >= 1; h--) {
        const price = Math.max(1, Math.round(basePrice * (1 + volatility * (rnd() * 2 - 1))));
        const qty = Math.max(1, Math.round(typicalSupply * (0.7 + rnd() * 0.6)));
        points.push({ itemId: item.id, observedAt: new Date(end - h * 3600_000), minUnitPrice: price, totalQuantity: qty, listingCount: Math.max(1, Math.round(qty / item.stackSize)) });
      }
    }
    return points;
  }
}

