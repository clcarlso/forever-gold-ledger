import { describe, expect, it } from "vitest";
import { markupTip, speedTip, trustTip } from "../src/tips";

describe("plain-language tips", () => {
  it("describes sell speed in words", () => {
    expect(speedTip(0.5).text).toBe("Sells fast");
    expect(speedTip(2).text).toBe("Sells in a day or two");
    expect(speedTip(4).text).toBe("Takes a few days");
    expect(speedTip(9).text).toBe("Slow seller");
  });

  it("turns confidence into how safe the bet is", () => {
    expect(trustTip("high").text).toBe("Safe bet");
    expect(trustTip("medium").text).toBe("Decent bet");
    expect(trustTip("low").text).toMatch(/^Risky/);
  });

  it("names the size of the markup instead of a percentage", () => {
    expect(markupTip(null)).toBeNull();
    expect(markupTip(1_000)!.text).toBe("thin margin");
    expect(markupTip(3_000)!.text).toBe("good markup");
    expect(markupTip(6_000)!.text).toBe("big markup");
    expect(markupTip(15_000)!.text).toBe("more than doubles your gold");
  });
});
