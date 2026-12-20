import { describe, expect, it } from "vitest";
import { typicalLabel } from "../src";

describe("typical price labels", () => {
  it("names what each provider's typical price is", () => {
    expect(typicalLabel("ahledger")).toBe("AHledger 7-day median");
    expect(typicalLabel("ahprice")).toBe("AHPrice true value estimate");
    expect(typicalLabel("umbral-market")).toBe("Umbral Market market price");
  });
});
