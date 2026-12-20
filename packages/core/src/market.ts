/** Canonical market identity. Rulesets and factions are never mixed. */
export type Region = "us" | "eu";
export type Faction = "horde" | "alliance" | "neutral";
/** WoW: Forever ruleset slugs (Blizzard ruleset ids: PvP 1, Normal 2, Roleplay 3, Roleplay PvP 15). */
export type Ruleset = "normal" | "pvp" | "rp" | "rppvp";

export interface MarketDescriptor {
  key: string;
  label: string;
  region: Region;
  faction: Faction;
  ruleset: Ruleset;
  /** Blizzard ruleset id (from /data/wow/ruleset/index on dynamic-forever-us). */
  rulesetId: number;
  /** Auction house id (from /data/wow/ruleset/{id}/auctions/index; matches Umbral Market's /houses). */
  houseId: number;
  namespace: string;
}

export const NORMAL_HORDE_US: MarketDescriptor = {
  key: "us-normal-horde",
  label: "Normal Horde US",
  region: "us",
  faction: "horde",
  ruleset: "normal",
  rulesetId: 2,
  houseId: 114,
  namespace: "dynamic-forever-us",
};

export function sameMarket(a: Pick<MarketDescriptor, "region" | "faction" | "ruleset">, b: Pick<MarketDescriptor, "region" | "faction" | "ruleset">): boolean {
  return a.region === b.region && a.faction === b.faction && a.ruleset === b.ruleset;
}

/**
 * Every US WoW: Forever auction house, checked 2026-12-20 against Blizzard's
 * ruleset and auction indexes and Umbral Market's /houses. Houses 112/115/118
 * (Umbral's "Reserved" set) are empty and left out. Blackwater is the
 * goblin (neutral) house shared by both factions.
 */
const RULESETS: { ruleset: Ruleset; rulesetId: number; label: string; houses: Record<Faction, number> }[] = [
  { ruleset: "normal", rulesetId: 2, label: "Normal", houses: { horde: 114, alliance: 111, neutral: 117 } },
  { ruleset: "pvp", rulesetId: 1, label: "PvP", houses: { horde: 113, alliance: 110, neutral: 116 } },
  { ruleset: "rp", rulesetId: 3, label: "Roleplay", houses: { horde: 120, alliance: 119, neutral: 121 } },
  { ruleset: "rppvp", rulesetId: 15, label: "Roleplay PvP", houses: { horde: 124, alliance: 123, neutral: 125 } },
];
const FACTION_LABEL: Record<Faction, string> = { horde: "Horde", alliance: "Alliance", neutral: "Blackwater (neutral)" };

export const FOREVER_US_MARKETS: MarketDescriptor[] = RULESETS.flatMap((r) =>
  (["horde", "alliance", "neutral"] as const).map((faction) =>
    faction === "horde" && r.ruleset === "normal"
      ? NORMAL_HORDE_US
      : {
          key: `us-${r.ruleset}-${faction}`,
          label: `${r.label} ${FACTION_LABEL[faction]} US`,
          region: "us" as const,
          faction,
          ruleset: r.ruleset,
          rulesetId: r.rulesetId,
          houseId: r.houses[faction],
          namespace: "dynamic-forever-us",
        },
  ),
);

export function marketByKey(key: string | null | undefined): MarketDescriptor | undefined {
  return FOREVER_US_MARKETS.find((m) => m.key === key);
}

/** The house a character trades on: its ruleset (lower-case name from the profile) and faction. */
export function marketFor(ruleset: string | null | undefined, faction: string | null | undefined): MarketDescriptor | undefined {
  const slug = (ruleset ?? "").toLowerCase().replace(/[^a-z]/g, "");
  const r = RULESETS.find((x) => x.ruleset === slug || x.label.toLowerCase().replace(/[^a-z]/g, "") === slug);
  return r ? FOREVER_US_MARKETS.find((m) => m.ruleset === r.ruleset && m.faction === faction) : undefined;
}