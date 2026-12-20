import { describe, expect, it } from "vitest";
import { formatLocal, fromLocal, localDayKey, nextLocalTime, offsetMinutes, toLocal } from "@fgl/core";

const TZ = "America/Chicago";

describe("America/Chicago with daylight saving", () => {
  it("knows CST and CDT offsets", () => {
    expect(offsetMinutes(new Date("2026-12-20T12:00:00Z"), TZ)).toBe(-360);
    expect(offsetMinutes(new Date("2026-07-01T12:00:00Z"), TZ)).toBe(-300);
  });

  it("schedules 5:00 AM local across the spring-forward change (Mar 8, 2026)", () => {
    // Before the change: 5 AM CST = 11:00Z
    expect(nextLocalTime(new Date("2026-03-07T12:00:00Z"), 5, 0, TZ).toISOString()).toBe("2026-03-08T10:00:00.000Z");
    // Mar 8 at 5 AM is already CDT (UTC-5) = 10:00Z; the day after likewise.
    expect(nextLocalTime(new Date("2026-03-08T10:30:00Z"), 5, 0, TZ).toISOString()).toBe("2026-03-09T10:00:00.000Z");
    expect(nextLocalTime(new Date("2026-03-06T12:00:00Z"), 5, 0, TZ).toISOString()).toBe("2026-03-07T11:00:00.000Z");
  });

  it("schedules 5:00 AM local across the fall-back change (Nov 1, 2026)", () => {
    expect(nextLocalTime(new Date("2026-10-31T12:00:00Z"), 5, 0, TZ).toISOString()).toBe("2026-11-01T11:00:00.000Z");
    expect(nextLocalTime(new Date("2026-10-30T12:00:00Z"), 5, 0, TZ).toISOString()).toBe("2026-10-31T10:00:00.000Z");
  });

  it("handles 11 PM reports on both sides of a change", () => {
    expect(nextLocalTime(new Date("2026-03-07T12:00:00Z"), 23, 0, TZ).toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(nextLocalTime(new Date("2026-03-08T12:00:00Z"), 23, 0, TZ).toISOString()).toBe("2026-03-09T04:00:00.000Z");
  });

  it("moves a nonexistent local time forward and picks the first of a repeated time", () => {
    // 2:30 AM does not exist on Mar 8 2026; it becomes 3:30 AM CDT = 08:30Z.
    expect(fromLocal({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, TZ).toISOString()).toBe("2026-03-08T08:30:00.000Z");
    // 1:30 AM happens twice on Nov 1 2026; the first (CDT) is 06:30Z.
    expect(fromLocal({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, TZ).toISOString()).toBe("2026-11-01T06:30:00.000Z");
  });

  it("groups days by local date, not UTC", () => {
    // 03:00Z Dec 21 is still Dec 20 in Chicago.
    expect(localDayKey(new Date("2026-12-21T03:00:00Z"), TZ)).toBe("2026-12-20");
    expect(toLocal(new Date("2026-12-20T06:03:00Z"), TZ)).toMatchObject({ day: 20, hour: 0, minute: 3 });
    expect(formatLocal(new Date("2026-12-20T06:03:00Z"), TZ)).toMatch(/Dec 20, 12:03\s?AM CST/);
  });
});
