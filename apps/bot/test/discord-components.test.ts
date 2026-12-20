import { describe, expect, it } from "vitest";
import { ComponentType } from "discord.js";
import { toDiscordModal, toDiscordReply } from "../src/discord";

describe("settings panel in Discord", () => {
  it("builds a valid select row and button row", () => {
    const payload = toDiscordReply({
      ephemeral: true,
      embeds: [{ title: "⚙️ Settings" }],
      controls: [
        [{ kind: "select", id: "fgl:settings:house", placeholder: "Choose", options: [{ label: "Normal Horde", value: "us-normal-horde", selected: true }] }],
        [{ kind: "button", id: "fgl:settings:edit", label: "Edit", style: "primary", emoji: "✏️" }],
      ],
    });
    const rows = (payload.components ?? []).map((r) => ("toJSON" in r ? r.toJSON() : r)) as { components: { type: number; custom_id?: string }[] }[];
    expect(rows[0]!.components[0]).toMatchObject({ type: ComponentType.StringSelect, custom_id: "fgl:settings:house" });
    expect(rows[1]!.components[0]).toMatchObject({ type: ComponentType.Button, custom_id: "fgl:settings:edit" });
  });

  it("builds the Edit modal with a house menu inside a label", () => {
    const json = toDiscordModal({
      id: "fgl:settings:modal",
      title: "Edit settings",
      fields: [
        { kind: "select", id: "house", label: "Auction house", options: [{ label: "Normal Horde", value: "us-normal-horde", selected: true }] },
        { kind: "text", id: "cash", label: "Gold on hand", value: "15g", description: "As shown in game" },
      ],
    }).toJSON();
    expect(json.custom_id).toBe("fgl:settings:modal");
    expect(json.components).toHaveLength(2);
    expect(json.components[0]).toMatchObject({ type: ComponentType.Label, label: "Auction house", component: { type: ComponentType.StringSelect, custom_id: "house" } });
    expect(json.components[1]).toMatchObject({ type: ComponentType.Label, component: { type: ComponentType.TextInput, custom_id: "cash", value: "15g" } });
  });
});
