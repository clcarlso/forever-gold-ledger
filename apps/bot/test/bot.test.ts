import { describe, expect, it } from "vitest";
import { COMMANDS } from "@fgl/commands";
import { buildAllCommands, toDiscordReply } from "../src/discord";
import { parseCommandLine } from "../src/parse";
import { inviteUrl } from "../src/invite";
import { registerTargets } from "../src/register";

describe("Discord command registration payload", () => {
  it("builds valid guild-only commands with no default permissions", () => {
    const body = buildAllCommands();
    expect(body).toHaveLength(COMMANDS.length);
    for (const c of body) {
      expect(c.default_member_permissions ?? null).toBeNull();
      expect(c.contexts).toEqual([0]); // guild only
    }
    const price = body.find((c) => c.name === "price")!;
    expect(price.options?.find((o) => o.name === "item")).toMatchObject({ autocomplete: true, required: true });
    const craft = body.find((c) => c.name === "craft")!;
    expect(craft.options?.map((o) => o.name)).toEqual(["opportunities", "record"]);
  });

  it("invite link asks only for Pin Messages and the two scopes", () => {
    const u = new URL(inviteUrl("123", "456"));
    expect(u.searchParams.get("permissions")).toBe(String(1n << 51n));
    expect(u.searchParams.get("scope")).toBe("bot applications.commands");
    expect(u.searchParams.get("guild_id")).toBe("456");
    expect(new URL(inviteUrl("123")).searchParams.has("guild_id")).toBe(false);
  });

  it("registers in the test server and every allowlisted server once", () => {
    expect(registerTargets({ DISCORD_GUILD_ID: "1", DISCORD_ALLOWED_GUILD_IDS: ["1", "2", " 3 "] })).toEqual(["1", "2", "3"]);
    expect(registerTargets({ DISCORD_GUILD_ID: undefined, DISCORD_ALLOWED_GUILD_IDS: ["2"] })).toEqual(["2"]);
    expect(registerTargets({ DISCORD_GUILD_ID: "", DISCORD_ALLOWED_GUILD_IDS: [] })).toEqual([]);
  });

  it("converts replies to embeds and link buttons within Discord limits", () => {
    const out = toDiscordReply({ ephemeral: true, embeds: [{ title: "t".repeat(300), fields: [{ name: "a", value: "" }] }], links: [{ label: "Open dashboard", url: "https://x.example" }] });
    expect(out.embeds).toHaveLength(1);
    expect(out.components).toHaveLength(1);
  });
});

describe("CLI parser", () => {
  const caller = { discordUserId: "u", guildId: "g" };
  it("parses options with spaces and subcommands", () => {
    expect(parseCommandLine("/price item:Copper Bar quantity:55", caller, "1")).toMatchObject({ name: "price", options: { item: "Copper Bar", quantity: "55" } });
    expect(parseCommandLine("/craft record recipe:Smelt Bronze crafts:3", caller, "2")).toMatchObject({ name: "craft", subcommand: "record", options: { recipe: "Smelt Bronze", crafts: "3" } });
    expect(parseCommandLine("/buy item:Iron Bar quantity:2 price:3s 5c", caller, "3").options.price).toBe("3s 5c");
  });
  it("rejects unknown commands, options and missing required options", () => {
    expect(() => parseCommandLine("/nope", caller, "1")).toThrow(/Unknown command/);
    expect(() => parseCommandLine("/price item:x colour:red", caller, "1")).toThrow(/no option/);
    expect(() => parseCommandLine("/buy item:x", caller, "1")).toThrow(/Missing required/);
    expect(() => parseCommandLine("/craft", caller, "1")).toThrow(/subcommand/);
  });
});
