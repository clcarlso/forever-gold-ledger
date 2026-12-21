import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execute, type CommandEnv, type Invocation } from "@fgl/commands";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { FixtureAdapter, ItemIconCache, MarketService, seedFromFixture } from "@fgl/market";

const clock = new Date("2026-12-20T06:23:00Z");
let h: DbHandle;
let env: CommandEnv;
let seq = 0;
const iconFor = (id: number) => `https://render.worldofwarcraft.com/classic-us/icons/56/item_${id}.jpg`;

beforeAll(async () => {
  h = await openMigratedDb("pglite://memory");
  const adapter = new FixtureAdapter();
  await seedFromFixture(h.db, adapter);
  env = {
    db: h.db,
    market: new MarketService(h.db, { adapter }),
    ledger: new Ledger(h.db),
    now: () => clock,
    allowedGuildIds: [],
    allowedUserIds: [],
    defaultCharacter: adapter.data.defaultCharacter,
    icons: new ItemIconCache({ iconUrl: async (id) => iconFor(id) }),
  };
});
afterAll(() => h.close());

const inv = (name: string, options: Invocation["options"]): Invocation => ({
  name,
  options,
  view: "full",
  interactionId: `icon-${++seq}`,
  caller: { discordUserId: "icon-player", guildId: null },
});

describe("item icons", () => {
  it("puts the item's icon on /price and ledger replies", async () => {
    const price = await execute(env, inv("price", { item: "Copper Bar", quantity: 1 }));
    expect(price.embeds[0]!.thumbnail).toMatch(/^https:\/\/render\.worldofwarcraft\.com\/.*item_\d+\.jpg$/);
    const bought = await execute(env, inv("buy", { item: "Copper Bar", quantity: 1, price: "1s" }));
    expect(bought.embeds[0]!.thumbnail).toBe(price.embeds[0]!.thumbnail);
  });

  it("leaves replies alone without an icon source or when the icon is slow", async () => {
    const plain = await execute({ ...env, icons: undefined }, inv("price", { item: "Copper Bar", quantity: 1 }));
    expect(plain.embeds[0]!.thumbnail).toBeUndefined();
    const never = new ItemIconCache({ iconUrl: () => new Promise(() => {}) });
    const slow = await execute({ ...env, icons: never }, inv("price", { item: "Copper Bar", quantity: 1 }));
    expect(slow.embeds[0]!.thumbnail).toBeUndefined();
  });
});
