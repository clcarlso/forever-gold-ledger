/** Canonical market identity. Rulesets and factions are never mixed. */
export type Region = "us" | "eu";
export type Faction = "horde" | "alliance" | "neutral";
export type Ruleset = "normal" | "hardcore";

export interface MarketDescriptor {
  key: string;
  label: string;
  region: Region;
  faction: Faction;
  ruleset: Ruleset;
  /** Blizzard ruleset id (Normal = 2 per the PRD's observations; unverified). */
  rulesetId: number;
  /** Auction house id within the realm / namespace (Horde = 114 per the PRD; unverified). */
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
