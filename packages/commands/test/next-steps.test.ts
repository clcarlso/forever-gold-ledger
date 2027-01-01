import { describe, expect, it } from "vitest";
import { cid, withNextSteps, type Control, type Reply } from "@fgl/commands";

const reply = (controls?: Control[][], title = "x"): Reply => ({ ephemeral: true, embeds: [{ title }], controls });
const btn = (id: string): Control => ({ kind: "button", id, label: id, style: "secondary" });
const ids = (r: Reply) => (r.controls ?? []).map((row) => row.map((c) => c.id));

describe("what-next buttons", () => {
  it("adds the command's follow-ups with Menu last", () => {
    expect(ids(withNextSteps("sell", undefined, reply()))).toEqual([[cid("m", "profit"), cid("m", "portfolio"), cid("m", "deals"), cid("hm")]]);
    expect(ids(withNextSteps("craft", "record", reply()))).toEqual([[cid("m", "portfolio"), cid("m", "craft", "opportunities"), cid("hm")]]);
  });

  it("skips buttons the reply already has and moves its Menu to the end", () => {
    const r = withNextSteps("portfolio", undefined, reply([[btn(cid("po")), btn(cid("hm"))]]));
    expect(ids(r)).toEqual([[cid("po")], [cid("m", "deals"), cid("m", "invest"), cid("hm")]]);
  });

  it("a Share button alone in its row joins the follow-ups", () => {
    const r = withNextSteps("economy", undefined, reply([[btn(cid("sh", "economy"))]]));
    expect(ids(r)).toEqual([[cid("sh", "economy"), cid("m", "market"), cid("m", "deals"), cid("m", "invest"), cid("hm")]]);
  });

  it("errors offer Search and Menu; forms and the menu itself get nothing", () => {
    expect(ids(withNextSteps("buy", undefined, reply(undefined, "Couldn't do that")))).toEqual([[cid("s"), cid("hm")]]);
    expect(withNextSteps("menu", undefined, reply()).controls).toBeUndefined();
    const form: Reply = { ephemeral: true, embeds: [], modal: { id: "f", title: "t", fields: [] } };
    expect(withNextSteps("search", undefined, form)).toBe(form);
  });

  it("never goes past four rows", () => {
    const full = [[btn("a")], [btn("b")], [btn("c")], [btn("d")]];
    const r = withNextSteps("sell", undefined, reply(full));
    expect(r.controls).toHaveLength(4);
    expect(ids(r)[3]!.length).toBe(5);
  });
});
