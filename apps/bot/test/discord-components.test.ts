import { describe, expect, it } from "vitest";
import { ComponentType } from "discord.js";
import { EMBED_TOTAL_MAX, fitEmbeds, noPreviews, toDiscordModal, toDiscordReply } from "../src/discord";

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

describe("replies Discord would refuse", () => {
  const png = { name: "price.png", data: Buffer.from("x") };

  it("keeps all embeds under 6000 characters, keeping the last field (sources)", () => {
    const fields = Array.from({ length: 10 }, (_, i) => ({ name: `Field ${i}`, value: "x".repeat(1000) }));
    const out = fitEmbeds([{ title: "Copper Bar", description: "d".repeat(900), fields }]);
    const size = out.reduce((n, e) => n + (e.title?.length ?? 0) + (e.description?.length ?? 0) + (e.footer?.length ?? 0) + e.fields.reduce((m, f) => m + f.name.length + f.value.length, 0), 0);
    expect(size).toBeLessThanOrEqual(EMBED_TOTAL_MAX);
    expect(out[0]!.fields.at(-1)!.name).toBe("Field 9");
    expect(out[0]!.fields[0]!.name).toBe("Field 0");
  });

  it("drops a button whose id repeats, so the message still sends", () => {
    const payload = toDiscordReply({
      ephemeral: true,
      embeds: [{ title: "Deals" }],
      controls: [
        [
          { kind: "button", id: "fgl:dr", label: "Refresh", style: "secondary" },
          { kind: "button", id: "fgl:dr", label: "Picture", style: "secondary" },
        ],
      ],
    });
    const rows = (payload.components ?? []).map((r) => ("toJSON" in r ? r.toJSON() : r)) as { components: { custom_id?: string; label?: string }[] }[];
    expect(rows[0]!.components.map((c) => c.label)).toEqual(["Refresh"]);
  });

  it("sends a picture card as text plus a bare picture (shown bigger than an embed image)", () => {
    const payload = toDiscordReply({
      ephemeral: true,
      embeds: [{ title: "", description: "🟢 Copper Bar: **90c** each", footer: "Normal Horde", image: "price.png" }],
      files: [png],
    });
    expect(payload.embeds).toHaveLength(0);
    expect(payload.content).toBe("🟢 Copper Bar: **90c** each\n-# Normal Horde");
    expect(payload.files).toHaveLength(1);
  });

  it("keeps an embed with a title and its picture as an embed", () => {
    const payload = toDiscordReply({ ephemeral: true, embeds: [{ title: "Chart", image: "price.png" }], files: [png] });
    expect(payload.embeds).toHaveLength(1);
    expect(payload.content).toBe("");
  });


  it("keeps credit links clickable but stops them unfurling into preview cards", () => {
    expect(noPreviews("-# Data by [Umbral Market](https://umbralmarket.com/forever) · [AHledger](<https://ahledger.com/x>)")).toBe(
      "-# Data by [Umbral Market](<https://umbralmarket.com/forever>) · [AHledger](<https://ahledger.com/x>)",
    );
    expect(noPreviews("see https://ahprice.com/a and <https://b.c>")).toBe("see <https://ahprice.com/a> and <https://b.c>");
    const payload = toDiscordReply({ ephemeral: true, embeds: [{ title: "", description: "-# [AHPrice](https://ahprice.com)", image: "price.png" }], files: [png] });
    expect(payload.content).toBe("-# [AHPrice](<https://ahprice.com>)");
  });
});
