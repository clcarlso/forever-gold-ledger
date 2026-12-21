/**
 * "What next" buttons under every reply, so each answer shows where you can go
 * from there. They only open read-only views (fgl:m:<command>); anything that
 * records a trade still goes through a form.
 */
import { cid } from "./ids";
import type { Control, Reply } from "./render";

type Step = "search" | "browse" | "deals" | "crafts" | "plan" | "portfolio" | "profit" | "market" | "economy" | "settings" | "menu";

// Icon plus a word: the same button opens the same view everywhere (🏠 Menu, 💰 Deals, 📒 Portfolio…).
const BUTTON: Record<Step, Control> = {
  search: { kind: "button", id: cid("s"), label: "Search", emoji: "🔎", style: "secondary" },
  browse: { kind: "button", id: cid("m", "browse"), label: "Browse", emoji: "🗂️", style: "secondary" },
  deals: { kind: "button", id: cid("m", "deals"), label: "Deals", emoji: "💰", style: "secondary" },
  crafts: { kind: "button", id: cid("m", "craft", "opportunities"), label: "Crafts", emoji: "🔨", style: "secondary" },
  plan: { kind: "button", id: cid("m", "invest"), label: "Plan", emoji: "🧭", style: "secondary" },
  portfolio: { kind: "button", id: cid("m", "portfolio"), label: "Portfolio", emoji: "📒", style: "secondary" },
  profit: { kind: "button", id: cid("m", "profit"), label: "Profit", emoji: "📈", style: "secondary" },
  market: { kind: "button", id: cid("m", "market"), label: "Market", emoji: "📊", style: "secondary" },
  economy: { kind: "button", id: cid("m", "economy"), label: "Economy", emoji: "🏦", style: "secondary" },
  settings: { kind: "button", id: cid("m", "settings", "view"), label: "Settings", emoji: "⚙️", style: "secondary" },
  menu: { kind: "button", id: cid("m", "menu"), label: "Menu", emoji: "🏠", style: "secondary" },
};

/** Where each command naturally leads, most useful first. Menu is always last. */
const NEXT: Record<string, Step[]> = {
  ping: ["market", "deals"],
  market: ["economy", "browse", "deals"],
  economy: ["market", "deals", "plan"],
  browse: ["search", "deals"],
  price: ["search", "browse", "deals"],
  search: ["browse", "deals", "portfolio"],
  deals: ["plan", "crafts", "portfolio"],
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
  settings: ["deals", "plan"],
  timing: ["search", "deals"],
  backtest: ["deals", "plan"],
  watch: ["deals", "portfolio"],
  alerts: ["deals", "portfolio"],
  error: ["search"],
};

/** Discord shows five rows; one is kept for the dashboard link. */
const MAX_ROWS = 4;

/**
 * Add the follow-up buttons for a command to its reply, skipping any the reply
 * already has. They go in their own row when there is room, otherwise they
 * fill the last row of buttons.
 */
export function withNextSteps(command: string, subcommand: string | undefined, reply: Reply): Reply {
  if (reply.modal || command === "menu") return reply;
  const full = subcommand ? `${command} ${subcommand}` : command;
  const key = reply.embeds[0]?.title === "Couldn't do that" ? "error" : NEXT[full] ? full : command;
  const steps = [...(NEXT[key] ?? []), "menu" as const];
  const menuId = BUTTON.menu.id;
  // Menu always sits at the end of the follow-up row, so take it out of the reply's own rows.
  let rows = (reply.controls ?? []).map((r) => r.filter((c) => c.id !== menuId)).filter((r) => r.length);
  const present = new Set(rows.flat().map((c) => c.id));
  const add = steps.map((s) => BUTTON[s]).filter((b) => !present.has(b.id));
  if (rows.length < MAX_ROWS) rows.push(add.slice(-5));
  else {
    rows = (reply.controls ?? []).map((r) => [...r]);
    const last = rows[rows.length - 1]!;
    if (last.some((c) => c.kind === "select")) return reply;
    const fresh = add.filter((b) => !last.some((c) => c.id === b.id));
    last.push(...fresh.slice(0, 5 - last.length));
  }
  return { ...reply, controls: rows };
}
