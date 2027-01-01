/**
 * "What next" buttons under every reply, so each answer shows where you can go
 * from there. They only open read-only views (fgl:m:<command>); anything that
 * records a trade still goes through a form.
 */
import { cid } from "./ids";
import type { Control, Reply } from "./render";

type Step = "search" | "deals" | "vendor" | "crafts" | "plan" | "portfolio" | "profit" | "market" | "economy" | "settings" | "character" | "upgrades" | "menu";

// Icon plus a word: the same button opens the same view everywhere (🏠 Menu, 💰 Deals, 📒 Portfolio…).
const BUTTON: Record<Step, Control> = {
  search: { kind: "button", id: cid("s"), label: "Search", emoji: "🔎", style: "secondary" },
  deals: { kind: "button", id: cid("m", "deals"), label: "Deals", emoji: "💰", style: "secondary" },
  vendor: { kind: "button", id: cid("m", "deals", "vendor"), label: "Vendor flips", emoji: "🏪", style: "secondary" },
  crafts: { kind: "button", id: cid("m", "craft", "opportunities"), label: "Crafts", emoji: "🔨", style: "secondary" },
  plan: { kind: "button", id: cid("m", "invest"), label: "Plan", emoji: "🧭", style: "secondary" },
  portfolio: { kind: "button", id: cid("m", "portfolio"), label: "Portfolio", emoji: "📒", style: "secondary" },
  profit: { kind: "button", id: cid("m", "profit"), label: "Profit", emoji: "📈", style: "secondary" },
  market: { kind: "button", id: cid("m", "market"), label: "Market", emoji: "📊", style: "secondary" },
  economy: { kind: "button", id: cid("m", "economy"), label: "Economy", emoji: "🏦", style: "secondary" },
  settings: { kind: "button", id: cid("m", "settings", "view"), label: "Settings", emoji: "⚙️", style: "secondary" },
  character: { kind: "button", id: cid("m", "character"), label: "Character", emoji: "🛡️", style: "secondary" },
  upgrades: { kind: "button", id: cid("m", "character", "upgrades"), label: "Upgrades", emoji: "⬆️", style: "secondary" },
  // Browse is the market board (every category, tap to dive in). It is on
  // every reply, last, and replaces the message like the Back buttons.
  menu: { kind: "button", id: cid("hm"), label: "Browse", emoji: "🗂️", style: "primary" },
};

/** Where each command naturally leads, most useful first. Menu is always last. */
const NEXT: Record<string, Step[]> = {
  ping: ["market", "deals"],
  market: ["economy", "deals"],
  economy: ["market", "deals", "plan"],
  browse: ["search", "deals"],
  price: ["search", "deals"],
  search: ["deals", "portfolio"],
  deals: ["vendor", "plan", "crafts", "portfolio"],
  "deals vendor": ["deals", "crafts", "portfolio"],
  "craft opportunities": ["deals", "plan", "portfolio"],
  "craft record": ["portfolio", "crafts"],
  invest: ["deals", "crafts", "portfolio"],
  buy: ["portfolio", "deals", "search"],
  list: ["portfolio", "deals"],
  unlist: ["portfolio", "deals"],
  sell: ["profit", "portfolio", "deals"],
  portfolio: ["deals", "plan"],
  profit: ["portfolio", "deals"],
  undo: ["portfolio", "profit"],
  settings: ["character", "deals", "plan"],
  character: ["deals", "portfolio"],
  source: ["character", "upgrades"],
  timing: ["search", "deals"],
  backtest: ["deals", "plan"],
  watch: ["deals", "portfolio"],
  alerts: ["deals", "portfolio"],
  error: ["search"],
};

const MORE_ID = cid("hm", "more");

/** Discord shows five rows; one is kept for the dashboard link when there is one. */
const MAX_ROWS = 4;

/**
 * Add the follow-up buttons for a command to its reply, skipping any the reply
 * already has. They go in their own row when there is room, otherwise they
 * fill the last row of buttons.
 */
export function withNextSteps(command: string, subcommand: string | undefined, reply: Reply): Reply {
  // The board and the More menu carry their own buttons.
  if (reply.modal || command === "menu") return reply;
  // /browse with no category is the board too (its 🧰 More button gives it away).
  if ((reply.controls ?? []).some((r) => r.some((c) => c.id === MORE_ID))) return reply;
  const full = subcommand ? `${command} ${subcommand}` : command;
  const key = reply.embeds[0]?.title === "Couldn't do that" ? "error" : NEXT[full] ? full : command;
  const steps = [...(NEXT[key] ?? []), "menu" as const];
  const menuId = BUTTON.menu.id;
  // Menu always sits at the end of the follow-up row, so take it out of the reply's own rows.
  let rows = (reply.controls ?? []).map((r) => r.filter((c) => c.id !== menuId)).filter((r) => r.length);
  const present = new Set(rows.flat().map((c) => c.id));
  const add = steps.map((s) => BUTTON[s]).filter((b) => !present.has(b.id));
  const browse = BUTTON.menu;
  // A Share button with a row to itself moves in with the follow-ups.
  const lone = rows[rows.length - 1];
  if (lone?.length === 1 && /^fgl:shO?(:|$)/.test(lone[0]!.id)) {
    lone.push(...add.slice(-4));
    return { ...reply, controls: rows };
  }
  if (rows.length < MAX_ROWS) {
    rows.push(add.slice(-5));
    return { ...reply, controls: rows };
  }
  // No row to spare: Browse still goes on, the other follow-ups only where there is room.
  const last = rows[rows.length - 1]!;
  if (last.some((c) => c.kind === "select")) {
    // Discord allows five rows; the fifth is free when there is no link row.
    if (rows.length < MAX_ROWS + 1 && !reply.links?.length) rows.push(add.slice(-5));
    return { ...reply, controls: rows };
  }
  const fresh = add.filter((b) => b.id !== browse.id && !last.some((c) => c.id === b.id));
  const room = 5 - last.length;
  if (room > 0) last.push(...fresh.slice(0, room - 1), browse);
  else last.splice(4, 1, browse);
  return { ...reply, controls: rows };
}
