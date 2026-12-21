import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FOREVER_US_MARKETS, NORMAL_HORDE_US, marketByKey, marketFor } from "@fgl/core";
import { COMMANDS, execute, handleComponent, renderText, type CommandEnv, type ComponentInvocation, type Invocation, type Reply } from "@fgl/commands";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { FixtureAdapter, MarketService, parseCharacter, seedFromFixture, selectedMarkets, type CharacterSource, type MarketAdapter } from "@fgl/market";

describe("WoW: Forever auction houses", () => {
  it("lists the 12 US houses with Blizzard's ids", () => {
    expect(FOREVER_US_MARKETS).toHaveLength(12);
    expect(new Set(FOREVER_US_MARKETS.map((m) => m.houseId)).size).toBe(12);
    expect(marketByKey("us-normal-horde")).toBe(NORMAL_HORDE_US);
    expect(marketByKey("us-pvp-alliance")).toMatchObject({ houseId: 110, rulesetId: 1, label: "PvP Alliance US" });
    expect(marketByKey("us-normal-alliance")?.houseId).toBe(111);
    expect(marketByKey("us-rppvp-horde")).toMatchObject({ houseId: 124, rulesetId: 15 });
    expect(marketByKey("us-normal-neutral")?.label).toBe("Normal Blackwater (neutral) US");
  });

  it("finds a character's house from the profile's ruleset name and faction", () => {
    expect(marketFor("pvp", "alliance")?.houseId).toBe(110);
    expect(marketFor("Normal", "horde")).toBe(NORMAL_HORDE_US);
    expect(marketFor("roleplay pvp", "horde")?.houseId).toBe(124);
    expect(marketFor("roleplay", "alliance")?.houseId).toBe(119);
    expect(marketFor(null, "horde")).toBeUndefined();
  });

  it("offers every house in /settings house", () => {
    const sub = COMMANDS.find((c) => c.name === "settings")!.subcommands!.find((s) => s.name === "house")!;
    expect(sub.options[0]!.choices).toHaveLength(12);
  });
});

describe("per-user auction house and the settings panel", () => {
  let h: DbHandle;
  let env: CommandEnv;
  const selected: string[] = [];
  let seq = 0;
  const caller = (user: string) => ({ discordUserId: user, displayName: "Player", guildId: "guild-1" });
  const cmd = (name: string, sub: string | undefined, options: Invocation["options"], user: string): Invocation => ({
    name,
    subcommand: sub,
    options,
    view: "full",
    interactionId: `int-${++seq}`,
    caller: caller(user),
  });
  const click = (customId: string, user: string, extra: Partial<ComponentInvocation> = {}): ComponentInvocation => ({ customId, interactionId: `c-${++seq}`, caller: caller(user), ...extra });
  const updated = (r: Awaited<ReturnType<typeof handleComponent>>): Reply => {
    if (!("update" in r)) throw new Error("expected a panel update");
    return r.update;
  };

  beforeAll(async () => {
    h = await openMigratedDb("pglite://memory");
    const fixture = new FixtureAdapter();
    await seedFromFixture(h.db, fixture);
    // A stand-in for Blizzard: listings exist only for Normal Horde (seeded from the fixture above).
    const blizzard: MarketAdapter = {
      provider: "blizzard",
      label: "Blizzard Auction House API",
      ttlDays: 30,
      fetchSnapshot: () => Promise.reject(new Error("not used")),
      health: async () => ({ ok: true, detail: "ok" }),
    };
    const characters: CharacterSource = {
      fetchCharacter: async () =>
        parseCharacter("bram-stonefield", { name: "Bram", surname: "Stonefield", level: 23, faction: { type: "ALLIANCE" }, ruleset: { name: "PvP" }, character_class: { name: "Warrior" } }, {}),
    };
    env = {
      db: h.db,
      market: new MarketService(h.db, { adapter: blizzard, staleAfterMs: 1e12 }),
      ledger: new Ledger(h.db),
      now: () => new Date("2026-12-20T06:20:00Z"),
      allowedGuildIds: ["guild-1"],
      allowedUserIds: [],
      characters,
      onMarketSelected: (m) => selected.push(m.descriptor.key),
    };
  });
  afterAll(() => h.close());

  it("shows a panel with the house menu and buttons", async () => {
    const r = await execute(env, cmd("settings", "view", {}, "panel-user"));
    expect(renderText(r)).toMatch(/Normal Horde US\*\* \(house 114\)/);
    const [menu, buttons] = r.controls!;
    expect(menu![0]).toMatchObject({ kind: "select", id: "fgl:settings:house" });
    expect(menu![0]!.kind === "select" && menu![0]!.options.find((o) => o.selected)?.value).toBe("us-normal-horde");
    expect(buttons!.map((b) => b.id)).toEqual(["fgl:settings:edit"]);
  });

  it("switches one user's house without touching anyone else's, and downloads it at once", async () => {
    const r = updated(await handleComponent(env, click("fgl:settings:house", "pvp-user", { values: ["us-pvp-alliance"] })));
    const out = renderText(r);
    expect(out).toMatch(/Now looking at \*\*PvP Alliance US\*\*/);
    expect(out).toMatch(/house 110/);
    expect(out).toMatch(/No listings downloaded yet/);
    expect(out).toMatch(/downloading now/);
    expect(selected).toEqual(["us-pvp-alliance"]);

    const theirs = renderText(await execute(env, cmd("price", undefined, { item: "Copper Bar" }, "pvp-user")));
    const mine = renderText(await execute(env, cmd("price", undefined, { item: "Copper Bar" }, "panel-user")));
    expect(mine).not.toEqual(theirs);
    expect(mine).toMatch(/Normal Horde/);
    expect(theirs).toMatch(/PvP Alliance/);

    expect((await selectedMarkets(h.db)).map((m) => m.key)).toEqual(["us-normal-horde", "us-pvp-alliance"]);
  });

  it("switches with /settings house too", async () => {
    const out = renderText(await execute(env, cmd("settings", "house", { house: "us-normal-alliance" }, "slash-user")));
    expect(out).toMatch(/Now looking at \*\*Normal Alliance US\*\*/);
  });

  it("opens an Edit form with the house menu, character, cash and rules", async () => {
    const r = await handleComponent(env, click("fgl:settings:edit", "form-user"));
    if (!("modal" in r)) throw new Error("expected a modal");
    expect(r.modal.fields.map((f) => f.id)).toEqual(["house", "character", "cash", "reserve", "target_roi"]);
    const house = r.modal.fields[0]!;
    expect(house.kind === "select" && house.options.find((o) => o.selected)?.value).toBe("us-normal-horde");
  });

  it("saves the form: character, cash, rules and house in one go", async () => {
    const r = updated(
      await handleComponent(
        env,
        click("fgl:settings:modal", "form-user", { fields: { house: "us-normal-horde", character: "Bram Stonefield", cash: "20g", reserve: "25", target_roi: "20" } }),
      ),
    );
    const out = renderText(r);
    expect(out).toMatch(/Saved: loaded Bram Stonefield from Blizzard, updated trading rules, set cash to 20g/);
    expect(out).toMatch(/Reserve 25.0%/);
    expect(out).toMatch(/Bram Stonefield trades on \*\*PvP Alliance US\*\*/);
    // Bram is PvP Alliance: the panel offers his house in one tap.
    const use = r.controls![1]!.find((b) => b.id === "fgl:settings:use-character-house");
    expect(use && use.kind === "button" && use.label).toBe("Use PvP Alliance");
    const after = renderText(updated(await handleComponent(env, click("fgl:settings:use-character-house", "form-user"))));
    expect(after).toMatch(/Now looking at \*\*PvP Alliance US\*\*/);
    expect(after).not.toMatch(/Different auction house/);
  });

  it("rejects a bad percentage without saving anything", async () => {
    const out = renderText(updated(await handleComponent(env, click("fgl:settings:modal", "bad-user", { fields: { reserve: "250" } }))));
    expect(out).toMatch(/Reserve must be a percentage/);
  });

  it("refuses callers outside the allowed servers", async () => {
    const r = updated(await handleComponent(env, { ...click("fgl:settings:house", "x", { values: ["us-pvp-horde"] }), caller: { discordUserId: "x", guildId: "elsewhere" } }));
    expect(r.embeds[0]!.title).toBe("Couldn't do that");
  });
});
