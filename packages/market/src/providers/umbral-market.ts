import type { ItemObservation } from "../observation";
import { BaseLiveProvider, int, toDate, type LiveMarket } from "./live";
import { PROVIDER_POLICIES } from "./policy";
import { ProviderError } from "../types";

/**
 * Umbral Market (https://umbralmarket.com/forever/developers). Free, no key:
 * prices for every WoW: Forever auction house, read from Blizzard's hourly
 * auction data. Terms: show a visible "Data by Umbral Market" link wherever
 * the prices appear, link item names to the item's page, send a User-Agent
 * naming the tool, ask for a whole house rather than many single items, and
 * never resell or republish the data as our own feed.
 *
 * Because the numbers come from Blizzard, they share Blizzard's lineage: in
 * cross-checks Umbral Market and a direct Blizzard snapshot count as one source.
 */
export class UmbralMarketProvider extends BaseLiveProvider {
  readonly policy = PROVIDER_POLICIES["umbral-market"];

  protected baseUrl(): string {
    return this.cfg.baseUrl ?? "https://umbralmarket.com";
  }

  protected override extraHeaders(): Record<string, string> {
    return { "user-agent": UMBRAL_USER_AGENT };
  }

  supports(m: LiveMarket): boolean {
    return (m.region === "us" || m.region === "eu") && m.faction !== "neutral";
  }

  /** The set letter and house id Umbral Market uses for our region, realm type and faction (from /houses, cached). */
  async house(m: LiveMarket): Promise<UmbralHouse> {
    const { body } = await this.get(`/api/forever/v1/houses?region=${m.region}`);
    const h = findUmbralHouse(body, m);
    if (!h) throw new ProviderError(`Umbral Market lists no ${m.region} ${m.ruleset} ${m.faction} auction house`, this.policy.id, false);
    return h;
  }

  /** Raw /items answer for our house (cached, so the catalog sync and prices share one call). */
  async houseItems(m: LiveMarket): Promise<unknown> {
    const h = await this.house(m);
    const { body } = await this.get(`/api/forever/v1/items?region=${m.region}&set=${encodeURIComponent(h.set)}&faction=${m.faction}`);
    return body;
  }

  /** Raw /recipes answer: every profession recipe with product and reagents. */
  async recipes(): Promise<unknown> {
    const { body } = await this.get(`/api/forever/v1/recipes`);
    return body;
  }

  /** /items: every price of our auction house in one call. Their terms ask for this over many single-item calls. */
  async marketSummary(m: LiveMarket): Promise<ItemObservation[]> {
    return parseUmbralItems(await this.houseItems(m), m.key, this.now(), this.attribution());
  }

  /** /item/{id}: one item in every house of the region; we keep ours. */
  async items(m: LiveMarket, itemIds: number[]): Promise<ItemObservation[]> {
    const h = await this.house(m);
    const out: ItemObservation[] = [];
    for (const id of itemIds) {
      const { body } = await this.get(`/api/forever/v1/item/${id}?region=${m.region}`);
      const o = parseUmbralItem(body, id, h, m.key, this.now(), this.attribution());
      if (o) out.push(o);
    }
    return out;
  }
}

export const UMBRAL_USER_AGENT = "forever-gold-ledger/0.1 (+https://github.com/clcarlso/forever-gold-ledger)";

export interface UmbralHouse {
  set: string;
  faction: string;
  houseId: number | null;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Ruleset slugs Umbral Market uses (normal = PvE). */
const RULESET_ALIASES: Record<string, string[]> = {
  normal: ["normal", "pve"],
  pvp: ["pvp"],
  rp: ["rp"],
  rppvp: ["rppvp", "rp-pvp"],
};

/** Pick the set for our realm type from /houses and the house id for our faction. */
export function findUmbralHouse(body: unknown, m: Pick<LiveMarket, "ruleset" | "faction">): UmbralHouse | null {
  const sets = Array.isArray(obj(body).sets) ? (obj(body).sets as unknown[]) : [];
  const aliases = RULESET_ALIASES[m.ruleset] ?? [m.ruleset];
  for (const s of sets.map(obj)) {
    const ruleset = str(s.ruleset).toLowerCase();
    const label = str(s.label).toLowerCase();
    if (s.empty === true) continue;
    if (!aliases.includes(ruleset) && !aliases.includes(label)) continue;
    const set = str(s.set);
    if (!set) continue;
    const houses = obj(s.houses);
    const raw = houses[m.faction];
    const houseId = int(typeof raw === "object" ? obj(raw).id ?? obj(raw).house : raw);
    return { set, faction: m.faction, houseId };
  }
  return null;
}

/** Read a table that is either `{fields, rows: [[...]]}` or `{rows: [{...}]}` into objects. */
function rowsOf(body: unknown): Obj[] {
  const b = obj(body);
  const rows = Array.isArray(b.rows) ? (b.rows as unknown[]) : Array.isArray(b.items) ? (b.items as unknown[]) : [];
  const fields = Array.isArray(b.fields) ? (b.fields as unknown[]).map(str) : null;
  return rows.map((r) => (Array.isArray(r) && fields ? Object.fromEntries(fields.map((f, i) => [f, r[i]])) : obj(r)));
}

/** Blizzard's publish slot for the house (`ts`, or `updated`); falls back to when Umbral Market read it (`scanned`). */
function observedAtOf(...sources: Obj[]): Date | null {
  for (const s of sources) {
    const d = toDate(s.ts ?? s.updated ?? s.scanned);
    if (d) return d;
  }
  return null;
}

function observation(r: Obj, itemId: number, marketKey: string, observedAt: Date, fetchedAt: Date, attribution: ItemObservation["attribution"]): ItemObservation {
  return {
    provider: "umbral-market",
    lineage: "blizzard-api",
    itemId,
    marketKey,
    observedAt,
    fetchedAt,
    minUnitPrice: int(r.minp),
    quantity: int(r.qty),
    typicalPrice: int(r.mkt) ?? int(r.med),
    typicalLow: null,
    typicalHigh: null,
    // `sold_per_day` is TradeSkillMaster's region-wide estimate, not this house's, so it is not used as our sales rate.
    soldPerDay: null,
    samples: null,
    book: null,
    history: null,
    attribution,
  };
}

/** Plain item (no random suffix or bonus key)? */
const isPlain = (r: Obj): boolean => !str(r.bkey) && !str(r.sfx);

/**
 * Several rows can share an item id (one per variant). Prefer the plain row;
 * if there is none, use the cheapest variant with every variant's quantity.
 */
function pickRow(rows: Obj[]): Obj | null {
  if (!rows.length) return null;
  const plain = rows.find(isPlain);
  if (plain) return plain;
  const priced = rows.filter((r) => int(r.minp) !== null).sort((a, b) => int(a.minp)! - int(b.minp)!);
  const best = priced[0] ?? rows[0]!;
  const qty = rows.reduce((t, r) => t + (int(r.qty) ?? 0), 0);
  return { ...best, qty };
}

/** /items: one row per item (and variant) for the whole house. */
export function parseUmbralItems(body: unknown, marketKey: string, fetchedAt: Date, attribution: ItemObservation["attribution"]): ItemObservation[] {
  const observedAt = observedAtOf(obj(body));
  if (!observedAt) throw new ProviderError("Umbral Market /items answer has no timestamp", "umbral-market", false);
  const byId = new Map<number, Obj[]>();
  for (const r of rowsOf(body)) {
    const id = int(r.id);
    if (id === null || id <= 0) continue;
    const list = byId.get(id);
    if (list) list.push(r);
    else byId.set(id, [r]);
  }
  const out: ItemObservation[] = [];
  for (const [id, rows] of byId) {
    const r = pickRow(rows);
    if (r) out.push(observation(r, id, marketKey, observedAt, fetchedAt, attribution));
  }
  return out;
}

/** /item/{id}: `prices[]` has one row per house (and variant); keep ours. */
export function parseUmbralItem(body: unknown, itemId: number, house: UmbralHouse, marketKey: string, fetchedAt: Date, attribution: ItemObservation["attribution"]): ItemObservation | null {
  const b = obj(body);
  const prices = Array.isArray(b.prices) ? (b.prices as unknown[]).map(obj) : [];
  const ours = prices.filter((x) => (house.houseId !== null ? int(x.house) === house.houseId : str(x.set) === house.set && str(x.faction).toLowerCase() === house.faction));
  const p = pickRow(ours);
  if (!p) return null;
  const observedAt = observedAtOf(p, b);
  if (!observedAt) return null;
  const url = typeof b.url === "string" && b.url.startsWith("https://umbralmarket.com/") ? b.url : `https://umbralmarket.com/forever/item/${itemId}`;
  return { ...observation(p, itemId, marketKey, observedAt, fetchedAt, attribution), itemUrl: url };
}

/** Rows of an Umbral Market table answer as objects (for the catalog sync). */
export const umbralRows = rowsOf;
