import type { DepthAnalysis } from "@fgl/engine";
import { clip, g, type EmbedField } from "./render";

/** Price levels shown in /price's order book. */
const SHOWN_LEVELS = 6;
const BAR_WIDTH = 8;

function pctText(bps: number): string {
  const p = Math.abs(bps) / 100;
  return `${p >= 10 ? Math.round(p) : p.toFixed(1)}%`;
}

function bar(quantity: number, max: number): string {
  const full = max > 0 ? Math.max(1, Math.round((quantity / max) * BAR_WIDTH)) : 0;
  return "▰".repeat(full) + "▱".repeat(BAR_WIDTH - full);
}

/** "📚 Order book": the cheapest price levels as bars, walls marked 🧱. */
export function depthField(a: DepthAnalysis): EmbedField | null {
  const { depth } = a;
  if (!depth.levels.length) return null;
  const shown = depth.levels.slice(0, SHOWN_LEVELS);
  const max = Math.max(...shown.map((l) => l.quantity));
  const width = Math.max(...shown.map((l) => g(l.unitPrice).length));
  const lines = shown.map((l) => `\`${g(l.unitPrice).padStart(width)}\` ${bar(l.quantity, max)} ${l.quantity.toLocaleString("en-US")}${l.wall ? " 🧱" : ""}`);
  const rest = depth.levels.slice(SHOWN_LEVELS);
  if (rest.length) {
    const units = rest.reduce((n, l) => n + l.quantity, 0);
    lines.push(`+${units.toLocaleString("en-US")} more up to ${g(rest[rest.length - 1]!.unitPrice)}`);
  }
  const hiddenWall = depth.walls.find((w) => !shown.includes(w));
  if (hiddenWall) lines.push(`🧱 Wall of ${hiddenWall.quantity.toLocaleString("en-US")} at ${g(hiddenWall.unitPrice)}`);
  const [b5, b10] = depth.bands;
  lines.push(`Within 5% of cheapest: **${b5!.units.toLocaleString("en-US")}** · within 10%: ${b10!.units.toLocaleString("en-US")}`);
  return { name: "📚 Order book", value: clip(lines.join("\n")) };
}

const SPREAD_TEXT = {
  wide: { icon: "🟢", head: "Wide", tail: "room to flip" },
  "some room": { icon: "🟡", head: "Some room", tail: "a small margin after the 5% AH cut" },
  tight: { icon: "🔴", head: "Tight", tail: "little left after the 5% AH cut" },
  "above typical": { icon: "🔵", head: "Above typical", tail: "pricey right now; a better time to sell than buy" },
} as const;

/** "↔️ Spread": cheapest listing against the typical price. */
export function spreadField(a: DepthAnalysis): EmbedField | null {
  const s = a.spread;
  if (!s) return null;
  const t = SPREAD_TEXT[s.label];
  const vs = s.gap >= 0 ? `${pctText(s.gapBps)} under` : `${pctText(s.gapBps)} over`;
  const lines = [`${t.icon} **${t.head}**: cheapest ${g(s.lowest)} is ${vs} typical ${g(s.typical)}, ${t.tail}.`];
  if (s.nextPrice !== null && s.nextGapBps !== null) lines.push(`Next price up: ${g(s.nextPrice)} (+${pctText(s.nextGapBps)})`);
  return { name: "↔️ Spread", value: lines.join("\n") };
}

const COMPETITION_TEXT = { low: "🟢 **Quiet**", medium: "🟠 **Busy**", high: "🔴 **Crowded**" } as const;

/** "⚔️ Competition": listings near the floor, undercuts since the last scan. No seller names exist or are stored. */
export function competitionField(a: DepthAnalysis): EmbedField | null {
  const c = a.competition;
  if (!c.listings) return null;
  const parts = [
    `${COMPETITION_TEXT[c.level]}: ${c.nearFloorListings} listing${c.nearFloorListings === 1 ? "" : "s"} within 5% of the cheapest`,
    c.undercuts !== null ? `${c.undercuts} undercut${c.undercuts === 1 ? "" : "s"} since the last scan` : null,
    c.undercutLadder ? "prices stepping down (undercut war)" : null,
  ].filter(Boolean);
  return { name: "⚔️ Competition", value: parts.join(" · ") };
}

export function depthFields(a: DepthAnalysis): EmbedField[] {
  return [depthField(a), spreadField(a), competitionField(a)].filter((f): f is EmbedField => f !== null);
}
