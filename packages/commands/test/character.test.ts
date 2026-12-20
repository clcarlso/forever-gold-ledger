import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execute, marketMismatch, renderText, syncCharacters, type CommandEnv, type Invocation } from "@fgl/commands";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import {
  BlizzardProfileClient,
  CharacterNotFoundError,
  FixtureAdapter,
  MarketService,
  characterSlug,
  parseCharacter,
  seedFromFixture,
  type CharacterSnapshot,
  type CharacterSource,
} from "@fgl/market";

// Trimmed from real profile-forever-us answers (2026-12-20), with the name changed.
const SUMMARY = {
  id: 1,
  name: "Aria",
  surname: "Stonefield",
  level: 42,
  faction: { type: "HORDE", name: "Horde" },
  race: { name: "Undead", id: 5 },
  character_class: { name: "Warrior", id: 1 },
  ruleset: { name: "Normal", id: 2 },
};
const PROFESSIONS = {
  primaries: [
    { profession: { name: "Mining", id: 186 }, tiers: [{ skill_points: 186, max_skill_points: 225, known_recipes: [{ name: "Smelt Copper", id: 1001 }, { name: "Smelt Tin", id: 1002 }] }] },
    { profession: { name: "Blacksmithing", id: 164 }, tiers: [{ skill_points: 150, max_skill_points: 225, known_recipes: [{ name: "Rough Grinding Stone", id: 2001 }] }] },
  ],
  secondaries: [{ profession: { name: "First Aid", id: 129 }, tiers: [{ skill_points: 225, max_skill_points: 225, known_recipes: [{ name: "Linen Bandage", id: 1838 }] }] }],
};

describe("Blizzard character profile", () => {
  it("builds the Forever slug from first name and surname", () => {
    expect(characterSlug("Aria Stonefield")).toBe("aria-stonefield");
    expect(characterSlug("  BRAM-stonefield ")).toBe("bram-stonefield");
  });

  it("reads level, class, faction, ruleset, skills and known recipes", () => {
    const c = parseCharacter("aria-stonefield", SUMMARY, PROFESSIONS);
    expect(c).toMatchObject({ name: "Aria", surname: "Stonefield", level: 42, className: "warrior", race: "Undead", faction: "horde", ruleset: "normal" });
    expect(c.professions).toEqual({ mining: 186, blacksmithing: 150, "first-aid": 225 });
    expect(c.knownRecipeIds).toEqual([1001, 1002, 1838, 2001]);
  });

  it("calls the realmless route with the app token and reports unknown characters", async () => {
    const urls: string[] = [];
    const fake = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("oauth")) return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }));
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer t");
      if (url.includes("nobody")) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify(url.includes("/professions") ? PROFESSIONS : SUMMARY));
    }) as typeof fetch;
    const client = new BlizzardProfileClient({
      clientId: "id",
      clientSecret: "secret",
      apiHost: "https://us.api.blizzard.com",
      oauthUrl: "https://oauth.battle.net/token",
      namespace: "profile-forever-us",
      locale: "en_US",
      fetch: fake,
    });
    const c = await client.fetchCharacter("Aria Stonefield");
    expect(c.level).toBe(42);
    expect(urls).toContain("https://us.api.blizzard.com/profile/wow/character/aria-stonefield?namespace=profile-forever-us&locale=en_US");
    expect(urls.filter((u) => u.includes("oauth"))).toHaveLength(1);
    await expect(client.fetchCharacter("Nobody Here")).rejects.toBeInstanceOf(CharacterNotFoundError);
  });
});

describe("/settings character", () => {
  let h: DbHandle;
  let env: CommandEnv;
  const profiles: Record<string, CharacterSnapshot> = {};
  const source: CharacterSource = {
    async fetchCharacter(name) {
      const c = profiles[characterSlug(name)];
      if (!c) throw new CharacterNotFoundError(`/profile/wow/character/${characterSlug(name)}`);
      return c;
    },
  };
  const inv = (sub: string, options: Invocation["options"], user = "char-user"): Invocation => ({
    name: "settings",
    subcommand: sub,
    options,
    interactionId: `int-${Math.random()}`,
    caller: { discordUserId: user, displayName: "Player", guildId: "guild-1" },
  });

  beforeAll(async () => {
    h = await openMigratedDb("pglite://memory");
    const adapter = new FixtureAdapter();
    await seedFromFixture(h.db, adapter);
    profiles["aria-stonefield"] = parseCharacter("aria-stonefield", SUMMARY, PROFESSIONS);
    profiles["bram-stonefield"] = parseCharacter("bram-stonefield", { ...SUMMARY, name: "Bram", level: 23, faction: { type: "ALLIANCE" }, ruleset: { name: "PvP" } }, {});
    env = {
      db: h.db,
      market: new MarketService(h.db, { adapter }),
      ledger: new Ledger(h.db),
      now: () => new Date("2026-12-20T18:30:00Z"),
      allowedGuildIds: ["guild-1"],
      allowedUserIds: [],
      characters: source,
    };
  });
  afterAll(() => h.close());

  it("loads the character, skills and recipes from Blizzard", async () => {
    const out = renderText(await execute(env, inv("character", { name: "Aria Stonefield" })));
    expect(out).toMatch(/Aria Stonefield, level 42 Undead warrior/);
    expect(out).toMatch(/From Blizzard, updated/);
    expect(out).toMatch(/mining 186/);
    expect(out).toMatch(/Smelt Tin/);
    expect(out).not.toMatch(/Different auction house/);
  });

  it("warns when the character trades on another auction house", async () => {
    const out = renderText(await execute(env, inv("character", { name: "bram stonefield" }, "bram-user")));
    expect(out).toMatch(/Different auction house/);
    expect(out).toMatch(/Bram Stonefield trades on \*\*PvP Alliance US\*\*/);
  });

  it("explains an unknown name", async () => {
    const out = renderText(await execute(env, inv("character", { name: "Nobody Here" }, "other-user")));
    expect(out).toMatch(/first name and surname/);
  });

  it("refreshes linked characters (hourly in the bot)", async () => {
    profiles["aria-stonefield"] = { ...profiles["aria-stonefield"]!, level: 43, knownRecipeIds: [1001, 1002, 1003] };
    const results = await syncCharacters(env);
    expect(results.filter((r) => r.ok).map((r) => r.slug).sort()).toEqual(["aria-stonefield", "bram-stonefield"]);
    const out = renderText(await execute(env, inv("view", {})));
    expect(out).toMatch(/level 43/);
    expect(out).toMatch(/Smelt Bronze/);
  });

  it("says how to enable it without a Blizzard client", async () => {
    const out = renderText(await execute({ ...env, characters: undefined }, inv("character", { name: "Aria Stonefield" })));
    expect(out).toMatch(/BLIZZARD_CLIENT_ID/);
  });
});

describe("marketMismatch", () => {
  const market = { key: "us-normal-horde", faction: "horde", ruleset: "normal", label: "Normal Horde US" };
  it("is quiet for hand-entered characters and matching ones", () => {
    expect(marketMismatch({ name: "Main", faction: null, ruleset: null }, market)).toBeNull();
    expect(marketMismatch({ name: "Aria", faction: "horde", ruleset: "normal" }, market)).toBeNull();
  });
});
