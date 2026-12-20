import { describe, expect, it } from "vitest";
import { formatMoney, mulDivCeil, mulDivFloor, parseMoney } from "@fgl/core";

describe("integer currency", () => {
  it("parses friendly amounts to integer copper", () => {
    expect(parseMoney("1g 20s")).toBe(12_000);
    expect(parseMoney("74s40c")).toBe(7_440);
    expect(parseMoney("74s 40c")).toBe(7_440);
    expect(parseMoney("1g2s3c")).toBe(10_203);
    expect(parseMoney("140")).toBe(140);
    expect(parseMoney("140c")).toBe(140);
    expect(parseMoney("1.5g")).toBe(15_000);
    expect(parseMoney("0.25s")).toBe(25);
    expect(parseMoney(" 3G 5S ")).toBe(30_500);
    expect(parseMoney("1,000g")).toBe(10_000_000);
  });

  it("rejects fractional copper and junk", () => {
    expect(() => parseMoney("0.5c")).toThrow(/whole number of copper/);
    expect(() => parseMoney("1.005s")).toThrow(/whole number/);
    expect(() => parseMoney("")).toThrow();
    expect(() => parseMoney("abc")).toThrow(/Could not read/);
    expect(() => parseMoney("1g 2g")).toThrow(/repeats/);
    expect(() => parseMoney("-5s")).toThrow();
    expect(() => parseMoney("5s banana")).toThrow();
  });

  it("formats copper as g/s/c", () => {
    expect(formatMoney(0)).toBe("0c");
    expect(formatMoney(7_440)).toBe("74s 40c");
    expect(formatMoney(10_000)).toBe("1g");
    expect(formatMoney(202_286)).toBe("20g 22s 86c");
    expect(formatMoney(-150)).toBe("-1s 50c");
    expect(() => formatMoney(1.5)).toThrow();
  });

  it("round-trips", () => {
    for (const c of [0, 1, 99, 100, 101, 9_999, 10_000, 123_456_789]) expect(parseMoney(formatMoney(c))).toBe(c);
  });

  it("does exact integer multiply-divide without float drift", () => {
    expect(mulDivFloor(9_300, 10_000, 12_500)).toBe(7_440);
    expect(mulDivFloor(1, 1, 3)).toBe(0);
    expect(mulDivCeil(1, 1, 3)).toBe(1);
    expect(mulDivFloor(-1, 1, 3)).toBe(-1);
    expect(mulDivFloor(9_007_199_254_740_991, 3, 3)).toBe(9_007_199_254_740_991);
  });
});
