import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cid,
  execute,
  formFor,
  forgetPanel,
  interact,
  marketLine,
  panelCardSvg,
  panelControls,
  parseCid,
  postedPanels,
  renderCardPng,
  responseMode,
  setPanelMessage,
  PANEL_FILE,
  type CommandEnv,
  type Invocation,
} from "@fgl/commands";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { FixtureAdapter, MarketService, seedFromFixture } from "@fgl/market";

const clock = new Date("2026-12-20T06:23:00Z");
let h: DbHandle;
let env: CommandEnv;
let seq = 0;

beforeAll(async () => {
  h = await openMigratedDb("pglite://memory");
  const adapter = new FixtureAdapter();
  await seedFromFixture(h.db, adapter);
  env = {
    db: h.db,
    market: new MarketService(h.db, { adapter }),
    ledger: new Ledger(h.db),
    now: () => clock,
    allowedGuildIds: ["guild-1"],
    allowedUserIds: [],
    defaultCharacter: adapter.data.defaultCharacter,
  };
});
afterAll(() => h.close());

const caller = { discordUserId: "panel-owner", displayName: "Owner", guildId: "guild-1", channelId: "chan-1" };
const panelCmd = (options: Invocation["options"] = {}, c = caller): Invocation => ({ name: "panel", options, interactionId: `p-${++seq}`, caller: c });

describe("panel buttons", () => {
  it("have no Search, and fit two full rows", () => {
    const rows = panelControls(7);
    expect(rows.map((r) => r.length)).toEqual([5, 5]);
    expect(rows.flat().map((c) => c.id)).not.toContain(cid("pS"));
  });

  it("never edit the pinned panel, except 🔄", () => {
    for (const c of panelControls(7).flat()) {
      if (c.kind !== "button") throw new Error("buttons only");
      const parsed = parseCid(c.id)!;
      expect(parsed, c.id).not.toBeNull();
      expect(c.label).toBeTruthy();
      expect(c.emoji).toBeTruthy();
      const mode = responseMode(parsed.action);
      if (parsed.action === "pR") expect(mode).toBe("update");
      else expect(["new", "form"], c.id).toContain(mode);
    }
  });

  it("the Search button on panels posted earlier still opens a form whose answer is a new private message", async () => {
    const form = formFor(cid("pS"))!;
    expect(form.id).toBe(cid("pSF"));
    expect(responseMode(parseCid(form.id)!.action)).toBe("new");
    const r = await interact(env, { customId: form.id, fields: { query: "copper bar", quantity: "" }, interactionId: `p-${++seq}`, caller });
    expect(r.ephemeral).toBe(true);
    expect(r.embeds[0]?.description).toMatch(/Copper Bar/);
  });
});

describe("/panel", () => {
  it("posts a picture panel for the channel and replaces an older one", async () => {
    const first = await execute(env, panelCmd());
    expect(first.ephemeral).toBe(true);
    expect(first.post).toBeTruthy();
    const panel = first.post!.reply;
    expect(panel.ephemeral).toBe(false);
    expect(panel.files?.[0]?.name).toBe(PANEL_FILE);
    expect(panel.files![0]!.data.subarray(1, 4).toString()).toBe("PNG");
    expect(panel.controls?.flat().length).toBe(10);
    await setPanelMessage(env, first.post!.panelId, "msg-1");

    const second = await execute(env, panelCmd({ gold: true }));
    expect(second.post!.panelId).toBe(first.post!.panelId);
    expect(second.post!.replacesMessageId).toBe("msg-1");
    expect(second.embeds[0]?.description).toMatch(/gold shows/);
    await setPanelMessage(env, second.post!.panelId, "msg-2");
    expect((await postedPanels(env)).map((p) => p.messageId)).toEqual(["msg-2"]);
  });

  it("🔄 redraws it in place, and a forgotten panel says so", async () => {
    const [row] = await postedPanels(env);
    const r = await interact(env, { customId: cid("pR", row!.id), interactionId: `p-${++seq}`, caller: { ...caller, discordUserId: "someone-else" } });
    expect(r.ephemeral).toBe(false);
    expect(r.files?.[0]?.name).toBe(PANEL_FILE);
    await forgetPanel(env, row!.id);
    const gone = await interact(env, { customId: cid("pR", row!.id), interactionId: `p-${++seq}`, caller });
    expect(gone.embeds[0]?.title).toBe("Couldn't do that");
  });

  it("needs a channel", async () => {
    const r = await execute(env, panelCmd({}, { ...caller, channelId: undefined as unknown as string }));
    expect(r.post).toBeUndefined();
    expect(r.embeds[0]?.title).toBe("Couldn't do that");
  });
});

describe("panel card", () => {
  it("market line is each hour's median price vs normal", () => {
    const end = new Date("2026-12-20T12:00:00Z");
    const item = (base: number, drift: number) =>
      Array.from({ length: 10 }, (_, i) => ({ observedAt: new Date(end.getTime() - (9 - i) * 3_600_000), minUnitPrice: Math.round(base * (1 + drift * (i - 4.5))), totalQuantity: 10 }));
    const line = marketLine([item(100, -0.02), item(5000, -0.02), item(70, -0.02)], end);
    expect(line).toHaveLength(10);
    expect(line[0]!).toBeGreaterThan(1);
    expect(line[9]!).toBeLessThan(1);
    expect(marketLine([item(100, 0).slice(0, 3)], end)).toEqual([]);
  });

  it("draws with and without gold, deals and history", async () => {
    const base = { house: "Normal Horde US", updated: "9:05 PM", market: [1, 0.98, 0.97], credit: "Prices: Blizzard" };
    const full = panelCardSvg({ ...base, goldCopper: 12_345_678, deals: [{ name: "Copper Bar & <Co>", roiBps: 3800, dot: "good", icon: null }] });
    expect(full).toContain("1,234g");
    expect(full).toContain("+38%");
    expect(full).toContain("Copper Bar &amp; &lt;Co&gt;");
    const empty = panelCardSvg({ ...base, market: [], deals: [] });
    expect(empty).toContain("No deals right now");
    expect(empty).not.toContain("1,234g");
    expect(panelCardSvg({ ...base, deals: [], stale: "3h" })).toContain("Prices are 3h old");
    const png = await renderCardPng(full, 960);
    expect(png!.subarray(1, 4).toString()).toBe("PNG");
  });
});
