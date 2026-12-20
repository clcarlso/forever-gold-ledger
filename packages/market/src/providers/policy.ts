/**
 * What each provider allows, from its own developer docs (read 2026-12-20).
 * Code enforces these limits; the README and PRD summarise them.
 * Re-check the docs before relying on them: providers change terms.
 */
export type ProviderId = "fixture" | "blizzard" | "auctionhouse-tk" | "ahledger" | "ahprice" | "auctionhouse-fyi" | "umbral-market" | "forever-ah";

/**
 * snapshot: whole-market snapshots we may store (up to `maxStoreSeconds`) and analyse.
 * live:     queried when needed; answers live only in an in-memory cache.
 */
export type ProviderMode = "snapshot" | "live";

/** Where the numbers ultimately come from. Cross-checks only count independent lineages. */
export type Lineage = "blizzard-api" | "player-scan:ahledger" | "player-scan:ahprice" | "player-scan:auctionhouse-fyi" | "fixture";

export interface RateLimit {
  perMinute?: number;
  perHour?: number;
  perDay?: number;
}

export interface ProviderPolicy {
  id: ProviderId;
  label: string;
  homepage: string;
  mode: ProviderMode;
  lineage: Lineage;
  /** How long derived answers may be kept. null = no stated limit (we still cap at 30 days). */
  maxStoreSeconds: number | null;
  /** Whether long-term archives, datasets or model training are allowed without a licence. */
  archiveAllowed: boolean;
  modelTrainingAllowed: boolean;
  attribution: { required: boolean; text: string; url: string; nofollow: boolean };
  /** Free-tier limits we stay under. Keys raise some of these (see keyedRateLimit). */
  rateLimit: RateLimit;
  keyedRateLimit?: RateLimit;
  /** Expected age of fresh data from this provider, in minutes. */
  typicalLatencyMinutes: number;
  /** Prior reliability 0..1 before any observed failures. */
  baseReliability: number;
  capabilities: { orderBook: boolean; history: boolean; volume: boolean; crafting: boolean; bulkSummary: boolean };
  notes: string[];
}

const DAY = 86_400;

export const PROVIDER_POLICIES: Record<ProviderId, ProviderPolicy> = {
  fixture: {
    id: "fixture",
    label: "Fixture data (illustrative, not live)",
    homepage: "",
    mode: "snapshot",
    lineage: "fixture",
    maxStoreSeconds: 30 * DAY,
    archiveAllowed: true,
    modelTrainingAllowed: true,
    attribution: { required: false, text: "", url: "", nofollow: false },
    rateLimit: {},
    typicalLatencyMinutes: 60,
    baseReliability: 0.5,
    capabilities: { orderBook: true, history: true, volume: false, crafting: false, bulkSummary: true },
    notes: ["Made-up data for development and tests."],
  },
  blizzard: {
    id: "blizzard",
    label: "Blizzard Battle.net API",
    homepage: "https://develop.battle.net/",
    mode: "snapshot",
    lineage: "blizzard-api",
    maxStoreSeconds: 30 * DAY, // Blizzard asks that stored API data be refreshed or removed within 30 days.
    archiveAllowed: false,
    modelTrainingAllowed: false,
    attribution: { required: false, text: "Data from the Blizzard Battle.net API", url: "https://develop.battle.net/", nofollow: false },
    rateLimit: { perHour: 36_000 },
    typicalLatencyMinutes: 60,
    baseReliability: 0.95,
    capabilities: { orderBook: true, history: false, volume: false, crafting: false, bulkSummary: true },
    notes: [
      "Hourly snapshots. Needs a registered client (client credentials). One credential pair per application; credentials may not be shared.",
      "Terms section 2(b): features that use the API may not be sold as premiums.",
      "WoW Forever routing (namespace dynamic-forever-us, house 114) is unverified.",
    ],
  },
  "auctionhouse-tk": {
    id: "auctionhouse-tk",
    label: "AuctionHouse TK",
    homepage: "https://auctionhouse.tk.gg/",
    mode: "snapshot",
    lineage: "blizzard-api", // Republishes Blizzard's hourly snapshots: not independent of Blizzard.
    maxStoreSeconds: 30 * DAY, // No stated limit; Blizzard-derived, so we keep Blizzard's 30 days.
    archiveAllowed: false,
    modelTrainingAllowed: false,
    attribution: { required: false, text: "Market data from AuctionHouse TK", url: "https://auctionhouse.tk.gg/", nofollow: false },
    rateLimit: { perHour: 30 }, // "Poll at most once an hour per market"; per-item history calls one at a time.
    typicalLatencyMinutes: 60,
    baseReliability: 0.8,
    capabilities: { orderBook: true, history: true, volume: true, crafting: false, bulkSummary: true },
    notes: ["Free hobby project, no key, no uptime promise. Market us-2-114 is US Normal Horde.", "Volume is inferred from consecutive snapshots and under-counts."],
  },
  ahledger: {
    id: "ahledger",
    label: "AHledger",
    homepage: "https://ahledger.com/",
    mode: "live",
    lineage: "player-scan:ahledger",
    maxStoreSeconds: 60, // Terms: do not keep answers past their cache time (prices: 1 minute).
    archiveAllowed: false, // Archives, datasets and models need a commercial (Data) licence.
    modelTrainingAllowed: false,
    attribution: { required: true, text: "Prices from AHledger", url: "https://ahledger.com/", nofollow: true },
    rateLimit: { perMinute: 30 },
    keyedRateLimit: { perMinute: 300 },
    typicalLatencyMinutes: 30,
    baseReliability: 0.85,
    capabilities: { orderBook: false, history: true, volume: true, crafting: true, bulkSummary: true },
    notes: [
      "Free for personal and community tools; a product that earns from the data needs a licence.",
      "Price table: at most 60 downloads per market per hour. No automated trading.",
    ],
  },
  ahprice: {
    id: "ahprice",
    label: "AHPrice",
    homepage: "https://ahprice.com/",
    mode: "live",
    lineage: "player-scan:ahprice",
    maxStoreSeconds: 3_600, // No stated limit; we keep answers no longer than an hour.
    archiveAllowed: false,
    modelTrainingAllowed: false,
    attribution: { required: false, text: "Prices from AHPrice", url: "https://ahprice.com/", nofollow: true },
    rateLimit: { perHour: 10, perDay: 100 },
    keyedRateLimit: { perMinute: 300, perDay: 25_000 },
    typicalLatencyMinutes: 60,
    baseReliability: 0.75,
    capabilities: { orderBook: false, history: true, volume: false, crafting: true, bulkSummary: false },
    notes: ["Free tier is 10 requests an hour: use it for spot cross-checks only."],
  },
  "auctionhouse-fyi": {
    id: "auctionhouse-fyi",
    label: "AuctionHouse.fyi",
    homepage: "https://auctionhouse.fyi/",
    mode: "live",
    lineage: "player-scan:auctionhouse-fyi",
    maxStoreSeconds: 3_600, // Anonymous answers are hourly snapshots cached to the next hour.
    archiveAllowed: false,
    modelTrainingAllowed: false,
    attribution: { required: false, text: "Prices from AuctionHouse.fyi", url: "https://auctionhouse.fyi/", nofollow: true },
    rateLimit: { perMinute: 30 },
    typicalLatencyMinutes: 60,
    baseReliability: 0.7,
    capabilities: { orderBook: false, history: true, volume: false, crafting: false, bulkSummary: false },
    notes: [
      "Anonymous: hourly prices and 7 days of history. Live updates, minute candles, order-book depth and volume need contributor (one upload every 7 days) or premium access.",
    ],
  },
  "umbral-market": {
    id: "umbral-market",
    label: "Umbral Market",
    homepage: "https://umbralmarket.com/forever",
    mode: "live",
    // Umbral Market republishes Blizzard's hourly auction data, so it is not independent of a Blizzard snapshot.
    lineage: "blizzard-api",
    maxStoreSeconds: 3_600, // Data changes when Blizzard publishes (hourly); we keep answers no longer than that.
    archiveAllowed: false, // Terms: do not sell the data or republish it as our own price feed.
    modelTrainingAllowed: false,
    attribution: { required: true, text: "Data by Umbral Market", url: "https://umbralmarket.com/forever", nofollow: false },
    // Published limit is 200 a minute per IP and endpoint; they ask for about one request per house per hour.
    rateLimit: { perMinute: 30, perHour: 600 },
    typicalLatencyMinutes: 60,
    baseReliability: 0.85,
    capabilities: { orderBook: false, history: true, volume: true, crafting: false, bulkSummary: true },
    notes: [
      "Free, no key. Prices read from Blizzard's WoW: Forever auction data about once an hour.",
      "Show a visible 'Data by Umbral Market' link wherever prices appear; send a User-Agent naming the tool.",
    ],
  },
  "forever-ah": {
    id: "forever-ah",
    label: "Forever AH",
    homepage: "",
    mode: "live",
    lineage: "player-scan:ahprice",
    maxStoreSeconds: 0,
    archiveAllowed: false,
    modelTrainingAllowed: false,
    attribution: { required: false, text: "", url: "", nofollow: false },
    rateLimit: {},
    typicalLatencyMinutes: 60,
    baseReliability: 0,
    capabilities: { orderBook: false, history: false, volume: false, crafting: false, bulkSummary: false },
    notes: ["Placeholder from the first PRD; not researched."],
  },
};

export function policyFor(id: string): ProviderPolicy {
  const p = PROVIDER_POLICIES[id as ProviderId];
  if (!p) throw new Error(`Unknown provider ${id}`);
  return p;
}

/** Maximum seconds we may keep data from a provider (never more than 30 days). */
export function storeLimitSeconds(p: ProviderPolicy): number {
  return Math.min(p.maxStoreSeconds ?? 30 * DAY, 30 * DAY);
}
