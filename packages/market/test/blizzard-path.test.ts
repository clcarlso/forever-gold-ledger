import { describe, expect, it } from "vitest";
import { BLIZZARD_DEFAULT_AUCTIONS_PATH, resolveAuctionsPath } from "../src";

describe("Blizzard auction route setting", () => {
  it("treats the old route (404 on WoW: Forever) as unset, with a warning", () => {
    const warnings: string[] = [];
    expect(resolveAuctionsPath("/data/wow/auctions/{houseId}", (m) => warnings.push(m))).toBe(BLIZZARD_DEFAULT_AUCTIONS_PATH);
    expect(resolveAuctionsPath(" /data/wow/auctions/{houseId}/ ", (m) => warnings.push(m))).toBe(BLIZZARD_DEFAULT_AUCTIONS_PATH);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/old route.*Remove the line/);
  });
  it("keeps any other route, and defaults when empty", () => {
    const warn = () => {
      throw new Error("no warning expected");
    };
    expect(resolveAuctionsPath("/custom/{houseId}", warn)).toBe("/custom/{houseId}");
    expect(resolveAuctionsPath("", warn)).toBe(BLIZZARD_DEFAULT_AUCTIONS_PATH);
    expect(resolveAuctionsPath(undefined, warn)).toBe("/data/wow/ruleset/{rulesetId}/auctions/{houseId}");
  });
});
