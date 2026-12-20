import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execute, handleComponent, renderText, SETUP_START, type CommandEnv, type ComponentInvocation, type Reply } from "@fgl/commands";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { CharacterNotFoundError, characterSlug, FixtureAdapter, MarketService, seedFromFixture, type CharacterSnapshot, type CharacterSource } from "@fgl/market";

let h: DbHandle;
let env: CommandEnv;
let seq = 0;

const aria: CharacterSnapshot = {
  slug: "aria-stonefield",
  name: "Aria",
  surname: "Stonefield",
  level: 42,
  className: "warrior",
  race: "Undead",
  faction: "horde",
  ruleset: "normal",
  professions: { mining: 186 },
  knownRecipeIds: [],
};
const bram: CharacterSnapshot = { ...aria, slug: "bram-stonefield", name: "Bram", faction: "alliance", ruleset: "pvp" };
const source: CharacterSource = {
  async fetchCharacter(name) {
    const c = { "aria-stonefield": aria, "bram-stonefield": bram }[characterSlug(name)];
    if (!c) throw new CharacterNotFoundError(`/profile/wow/character/${characterSlug(name)}`);
    return c;
  },
};

beforeAll(async () => {
  h = await openMigratedDb("pglite://memory");
  const adapter = new FixtureAdapter();
  await seedFromFixture(h.db, adapter);
  env = {
    db: h.db,
    market: new MarketService(h.db, { adapter }),
    ledger: new Ledger(h.db),
    now: () => new Date("2026-12-20T06:23:00Z"),
    allowedGuildIds: ["guild-1"],
    allowedUserIds: [],
    characters: source,
  };
});
afterAll(() => h.close());

const who = (id: string) => ({ discordUserId: id, displayName: id, guildId: "guild-1" });
const click = async (user: string, customId: string, extra: Partial<ComponentInvocation> = {}) =>
  handleComponent(env, { customId, interactionId: `setup-${++seq}`, caller: who(user), ...extra });
const update = async (user: string, customId: string, extra: Partial<ComponentInvocation> = {}): Promise<Reply> => {
  const r = await click(user, customId, extra);
  if (!("update" in r)) throw new Error(`expected a card, got a form for ${customId}`);
  return r.update;
};
const ids = (r: Reply) => (r.controls ?? []).flat().map((c) => c.id);

describe("first-run welcome", () => {
  it("is added under someone's very first command only", async () => {
    const first = await execute(env, { name: "portfolio", options: {}, interactionId: "w1", caller: who("newbie") });
    expect(renderText(first)).toMatch(/Welcome to Forever Gold Ledger/);
    expect(ids(first)).toContain(SETUP_START);
    const second = await execute(env, { name: "portfolio", options: {}, interactionId: "w2", caller: who("newbie") });
    expect(renderText(second)).not.toMatch(/Welcome/);
    expect(ids(second)).not.toContain(SETUP_START);
  });

  it("is not added to a pop-up form, and /menu always has a Setup button", async () => {
    const search = await execute(env, { name: "search", options: {}, interactionId: "w3", caller: who("formfirst") });
    expect(search.modal).toBeDefined();
    expect(search.embeds).toHaveLength(0);
    const menu = await execute(env, { name: "menu", options: {}, interactionId: "w4", caller: who("formfirst") });
    expect(ids(menu)).toContain(SETUP_START);
  });
});

describe("setup walkthrough", () => {
  it("walks house → character → gold → watchlist → done", async () => {
    const start = await execute(env, { name: "setup", options: {}, interactionId: "s0", caller: who("walker") });
    expect(renderText(start)).toMatch(/step 1 of 4/);
    expect(renderText(start)).toMatch(/▶️ House · ⬜ Character · ⬜ Gold · ⬜ Watchlist/);

    const step2 = await update("walker", "fgl:setup:house", { values: ["us-normal-horde"] });
    expect(renderText(step2)).toMatch(/step 2 of 4/);
    expect(renderText(step2)).toMatch(/Link your character/);

    const form = await click("walker", "fgl:setup:char");
    expect("modal" in form && form.modal.title).toBe("Link your character");

    const step3 = await update("walker", "fgl:setup:charF", { fields: { name: "Aria Stonefield" } });
    expect(renderText(step3)).toMatch(/Linked \*\*Aria Stonefield\*\*, level 42/);
    expect(renderText(step3)).toMatch(/step 3 of 4/);

    const step4 = await update("walker", "fgl:setup:goldF", { fields: { cash: "23g 50s" } });
    expect(renderText(step4)).toMatch(/Gold set to \*\*23g 50s/);
    expect(renderText(step4)).toMatch(/✅ House · ✅ Character · ✅ Gold · ▶️ Watchlist/);

    const done = await update("walker", "fgl:setup:watchF", { fields: { item1: "Copper Bar", price1: "1s 20c", item2: "2772", price2: "" } });
    const out = renderText(done);
    expect(out).toMatch(/You're set up/);
    expect(out).toMatch(/Copper Bar ≤ 1s 20c/);
    expect(out).toMatch(/Iron Ore ≤ /);
    expect(out).toMatch(/Aria Stonefield, level 42/);
    expect(ids(done)).toEqual(expect.arrayContaining(["fgl:m:deals", "fgl:m:menu"]));

    // Tracked cash really changed, through the ledger (so /undo works).
    expect((await env.ledger.account((await env.ledger.getUserByDiscordId("walker"))!.id)).cashCopper).toBe(235_000);
  });

  it("every step can be skipped", async () => {
    let r = await update("skipper", SETUP_START);
    for (const step of [2, 3, 4]) {
      r = await update("skipper", `fgl:setup:step:${step}`);
      expect(renderText(r)).toMatch(new RegExp(`step ${step} of 4`));
    }
    r = await update("skipper", "fgl:setup:step:5");
    expect(renderText(r)).toMatch(/You're set up/);
    expect(renderText(r)).toMatch(/Not linked/);
    expect(renderText(r)).toMatch(/assumed/);
  });

  it("keeps you on the step with a note when something is wrong", async () => {
    const badName = await update("oops", "fgl:setup:charF", { fields: { name: "Nobody Here" } });
    expect(renderText(badName)).toMatch(/step 2 of 4/);
    expect(renderText(badName)).toMatch(/⚠️/);

    const badGold = await update("oops", "fgl:setup:goldF", { fields: { cash: "lots" } });
    expect(renderText(badGold)).toMatch(/step 3 of 4/);
    expect(renderText(badGold)).toMatch(/⚠️/);

    const badItem = await update("oops", "fgl:setup:watchF", { fields: { item1: "zzzz-not-an-item", item2: "Copper Bar", price2: "1s" } });
    expect(renderText(badItem)).toMatch(/step 4 of 4/);
    expect(renderText(badItem)).toMatch(/No item matches/);
    expect(renderText(badItem)).toMatch(/Watching Copper Bar ≤ 1s/);
  });

  it("offers the character's own house when it differs", async () => {
    const r = await update("bram", "fgl:setup:charF", { fields: { name: "Bram Stonefield" } });
    expect(renderText(r)).toMatch(/step 2 of 4/);
    expect(renderText(r)).toMatch(/trades on \*\*PvP Alliance US\*\*/);
    expect(ids(r)).toContain("fgl:setup:usechar");
    const switched = await update("bram", "fgl:setup:usechar");
    expect(renderText(switched)).toMatch(/Now looking at \*\*PvP Alliance US\*\*/);
    expect(renderText(switched)).toMatch(/step 3 of 4/);
  });

  it("explains the character step when Blizzard is not set up", async () => {
    const r = await handleComponent({ ...env, characters: undefined }, { customId: "fgl:setup:step:2", interactionId: "nb", caller: who("noblizz") });
    expect("update" in r && renderText(r.update)).toMatch(/not turned on/);
  });
});
