import { FOREVER_US_MARKETS } from "@fgl/core";
import { ITEM_GROUPS } from "@fgl/market";
/**
 * Slash command definitions, independent of discord.js so the bot, the CLI
 * harness and the tests share one source of truth.
 */
export type OptionType = "string" | "integer" | "number" | "boolean";

export interface OptionSpec {
  name: string;
  description: string;
  type: OptionType;
  required?: boolean;
  autocomplete?: "item" | "recipe" | "source";
  min?: number;
  max?: number;
  choices?: { name: string; value: string }[];
}

export interface SubcommandSpec {
  name: string;
  description: string;
  options: OptionSpec[];
}

export interface CommandSpec {
  name: string;
  description: string;
  options?: OptionSpec[];
  subcommands?: SubcommandSpec[];
  /** Personal commands reply ephemerally. All P0 commands are private by default. */
  ephemeral: boolean;
  /** Slow commands are deferred so Discord's 3-second limit is never hit. */
  defer: boolean;
}

const BROWSE_SORT_CHOICES = [
  { name: "Cheapest first", value: "price" },
  { name: "Priciest first", value: "priceDesc" },
  { name: "Most below usual price", value: "deal" },
  { name: "Most over usual price", value: "over" },
  { name: "Most listed", value: "supply" },
  { name: "Most gold listed", value: "value" },
  { name: "A to Z", value: "name" },
];

const item: OptionSpec = { name: "item", description: "Item name or ID", type: "string", required: true, autocomplete: "item" };
const quantity: OptionSpec = { name: "quantity", description: "Number of units", type: "integer", required: true, min: 1, max: 100_000 };
const money = (name: string, description: string, required = true): OptionSpec => ({ name, description, type: "string", required });

export const COMMANDS: CommandSpec[] = [
  { name: "ping", description: "Bot health and market data readiness", ephemeral: true, defer: false },
  { name: "setup", description: "Guided setup: auction house, character, gold and watchlist", ephemeral: true, defer: false },
  { name: "menu", description: "Start here: every category on one picture, tap to see prices", ephemeral: true, defer: true },
  {
    name: "search",
    description: "Type any part of an item's name (typos are fine) and see its price",
    options: [
      { ...item, required: false, description: "Item name, part of it, or ID (typos are fine)" },
      { ...quantity, required: false, description: "Units to price (default 1)" },
    ],
    ephemeral: true,
    defer: true,
  },
  {
    name: "panel",
    description: "Pin a picture panel with tap buttons in this channel (no typing needed)",
    options: [{ name: "gold", description: "Show your gold on it? Everyone in the channel will see it (default: no)", type: "boolean" }],
    ephemeral: true,
    defer: true,
  },
  {
    name: "price",
    description: "Quantity-aware quote that walks the auction book",
    options: [item, { ...quantity, required: false, description: "Units to price (default 1)" }],
    ephemeral: true,
    defer: true,
  },
  {
    name: "timing",
    description: "Best hours and days to buy and to list an item (your time zone)",
    options: [item],
    ephemeral: true,
    defer: true,
  },
  {
    name: "character",
    description: "Your character's gear, talents and reputations, and the best gear upgrades",
    options: [
      { name: "name", description: "First name and surname (default: your character)", type: "string" },
      {
        name: "show",
        description: "Which page (default: gear)",
        type: "string",
        choices: [
          { name: "Gear", value: "gear" },
          { name: "Stats of every worn item", value: "items" },
          { name: "Talents, professions and reputations", value: "about" },
          { name: "Gear upgrades", value: "upgrades" },
        ],
      },
    ],
    ephemeral: true,
    defer: true,
  },
  {
    name: "source",
    description: "Where an item comes from, with the whole quest chain and where it begins",
    options: [{ name: "item", description: "Item or quest name", type: "string", required: true, autocomplete: "source" }],
    ephemeral: true,
    defer: true,
  },
  { name: "market", description: "Market status, data age and top movers", ephemeral: true, defer: true },
  { name: "economy", description: "Forever Commodity Index: inflation, gold buying power and economy health", ephemeral: true, defer: true },
  {
    name: "browse",
    description: "Prices for a whole category: all ores, bars, herbs, cloth, potions...",
    options: [
      { name: "category", description: "What to list (leave out for the whole market board)", type: "string", choices: [...ITEM_GROUPS.map((gr) => ({ name: gr.label, value: gr.key })), { name: "Every item, all categories", value: "all" }] },
      { name: "sort", description: "Order (default: cheapest first)", type: "string", choices: BROWSE_SORT_CHOICES },
      { name: "page", description: "Page number, 10 items a page", type: "integer", min: 1, max: 500 },
      { name: "show", description: "Weapons and armor: prices (default), or stats and effects", type: "string", choices: [{ name: "Prices", value: "prices" }, { name: "Stats and effects", value: "stats" }] },
    ],
    ephemeral: true,
    defer: true,
  },
  {
    name: "deals",
    description: "Ranked flips you can execute now within a budget",
    options: [money("budget", "Budget, e.g. 5g or 2g 50s (default: cash minus reserve)", false)],
    ephemeral: true,
    defer: true,
  },
  {
    name: "backtest",
    description: "How following /deals would have done over the stored price history",
    options: [
      money("budget", "Most to spend per deal, e.g. 100g (default: same as /deals)", false),
      { name: "days", description: "Days of history to replay (default 30)", type: "integer", required: false, min: 2, max: 30 },
    ],
    ephemeral: true,
    defer: true,
  },
  {
    name: "craft",
    description: "Crafting opportunities and recording crafts",
    subcommands: [
      {
        name: "opportunities",
        description: "Profitable crafts your skills allow",
        options: [
          {
            name: "profession",
            description: "Limit to one profession",
            type: "string",
            choices: [
              { name: "Blacksmithing", value: "blacksmithing" },
              { name: "Mining (smelting)", value: "mining" },
            ],
          },
          { name: "crafts", description: "Batch size to price (default 1)", type: "integer", min: 1, max: 100 },
        ],
      },
      {
        name: "record",
        description: "Record a completed craft: consume materials, add the output",
        options: [
          { name: "recipe", description: "Recipe name or ID", type: "string", required: true, autocomplete: "recipe" },
          { name: "crafts", description: "Times crafted (default 1)", type: "integer", min: 1, max: 1000 },
          { name: "output", description: "Actual units produced, if different from the recipe", type: "integer", min: 1 },
        ],
      },
    ],
    ephemeral: true,
    defer: true,
  },
  {
    name: "invest",
    description: "A constrained shopping plan with a cash reserve and position caps",
    options: [
      money("budget", "Budget (default: cash minus reserve)", false),
      { name: "horizon", description: "Hours you can wait to sell (default 48)", type: "integer", min: 1, max: 336 },
    ],
    ephemeral: true,
    defer: true,
  },
  {
    name: "buy",
    description: "Record a completed purchase",
    options: [item, quantity, money("price", "Actual price per unit, e.g. 1s 40c"), { name: "notes", description: "Optional note", type: "string" }],
    ephemeral: true,
    defer: false,
  },
  {
    name: "list",
    description: "Record an auction listing (does not count as a sale)",
    options: [item, quantity, money("price", "Listing price per unit"), money("deposit", "Deposit paid (default 0)", false)],
    ephemeral: true,
    defer: false,
  },
  {
    name: "unlist",
    description: "Record a cancelled or expired listing (the deposit is lost)",
    options: [
      { name: "listing", description: "Listing number from /portfolio", type: "integer", required: true, min: 1 },
      {
        name: "reason",
        description: "What happened",
        type: "string",
        required: true,
        choices: [
          { name: "Cancelled", value: "cancelled" },
          { name: "Expired", value: "expired" },
        ],
      },
    ],
    ephemeral: true,
    defer: false,
  },
  {
    name: "sell",
    description: "Record a completed sale and its after-fee proceeds",
    options: [
      item,
      quantity,
      money("price", "Gross sale price per unit"),
      money("fee", "Actual AH fee for the whole sale (default 5%)", false),
      { name: "listing", description: "Listing number, if it sold from a specific listing", type: "integer", min: 1 },
    ],
    ephemeral: true,
    defer: false,
  },
  { name: "portfolio", description: "Cash, positions, listings, realized and projected P&L", ephemeral: true, defer: true },
  {
    name: "profit",
    description: "Realized profit by day",
    options: [{ name: "days", description: "Days to include (default 7)", type: "integer", min: 1, max: 365 }],
    ephemeral: true,
    defer: false,
  },
  {
    name: "undo",
    description: "Undo your latest transaction (or a specific one) with an audited correction",
    options: [{ name: "transaction", description: "Transaction number (default: latest)", type: "integer", min: 1 }],
    ephemeral: true,
    defer: false,
  },
  {
    name: "settings",
    description: "View or change your profile and trading assumptions",
    subcommands: [
      { name: "view", description: "Your settings panel: auction house, character, cash (with buttons)", options: [] },
      {
        name: "house",
        description: "Choose the auction house prices, deals and plans use",
        options: [
          {
            name: "house",
            description: "Ruleset and faction",
            type: "string",
            required: true,
            choices: FOREVER_US_MARKETS.map((m) => ({ name: m.label.replace(/ US$/, ""), value: m.key })),
          },
        ],
      },
      {
        name: "set",
        description: "Change trading assumptions",
        options: [
          { name: "reserve", description: "Cash reserve percent (default 20)", type: "number", min: 0, max: 90 },
          { name: "position_cap", description: "Max percent of investable gold per position (default 25)", type: "number", min: 1, max: 100 },
          { name: "target_roi", description: "Target return percent (default 25)", type: "number", min: 0, max: 500 },
          { name: "ah_cut", description: "Auction house cut percent (default 5)", type: "number", min: 0, max: 50 },
          money("craft_budget", "Separate crafting budget, or 'none'", false),
          { name: "timezone", description: "IANA time zone, e.g. America/Chicago", type: "string" },
          { name: "mining", description: "Mining skill", type: "integer", min: 0, max: 300 },
          { name: "blacksmithing", description: "Blacksmithing skill", type: "integer", min: 0, max: 300 },
          { name: "level", description: "Character level", type: "integer", min: 1, max: 60 },
        ],
      },
      { name: "cash", description: "Set tracked cash to match your in-game wallet", options: [money("amount", "Current gold, e.g. 14g 20s")] },
      {
        name: "character",
        description: "Load your character, professions and recipes from Blizzard",
        options: [{ name: "name", description: "First name and surname, e.g. Aria Stonefield", type: "string", required: true }],
      },
      {
        name: "learn",
        description: "Mark a recipe as learned (or forget it)",
        options: [
          { name: "recipe", description: "Recipe name or ID", type: "string", required: true, autocomplete: "recipe" },
          { name: "forget", description: "Remove instead of add", type: "boolean" },
        ],
      },
    ],
    ephemeral: true,
    defer: false,
  },
  {
    name: "watch",
    description: "Watchlist: get a DM when an item drops to your price",
    subcommands: [
      {
        name: "add",
        description: "DM me when this item is at or below a price (or change the price)",
        options: [item, money("price", "Alert at or below this price per unit, e.g. 1s 40c")],
      },
      { name: "remove", description: "Stop watching an item", options: [item] },
      { name: "list", description: "Your watchlist and alert settings", options: [] },
    ],
    ephemeral: true,
    defer: true,
  },
  {
    name: "alerts",
    description: "DM alerts: watchlist prices, flips, stop-loss and a morning digest",
    subcommands: [
      { name: "view", description: "Your alerts, with buttons (flip alerts on/off, test DM)", options: [] },
      {
        name: "flips",
        description: "DM me when a good flip shows up",
        options: [
          { name: "on", description: "Turn flip alerts on or off (default on)", type: "boolean" },
          money("min_profit", "Only flips worth at least this, e.g. 1g (default 50s)", false),
        ],
      },
      {
        name: "vendor",
        description: "DM me when something is listed for less than a vendor pays",
        options: [
          { name: "on", description: "Turn vendor flip alerts on or off (default on)", type: "boolean" },
          money("min_profit", "Only items worth at least this in total, e.g. 1g (default 50s)", false),
        ],
      },
      {
        name: "digest",
        description: "A morning DM: portfolio value, watchlist moves and best flips",
        options: [
          { name: "on", description: "Turn the daily digest on or off (default on)", type: "boolean" },
          { name: "hour", description: "Hour to send it, 0-23 in your time zone (default 8 = 8 AM)", type: "integer", min: 0, max: 23 },
        ],
      },
      {
        name: "stoploss",
        description: "DM me when something I hold sells well below what I paid",
        options: [
          { name: "on", description: "Turn stop-loss alerts on or off (default on)", type: "boolean" },
          { name: "drop", description: "Percent below your average cost (default 15)", type: "number", min: 1, max: 90 },
        ],
      },
      {
        name: "quiet",
        description: "Hours with no alert DMs, in your time zone",
        options: [
          { name: "start", description: "Hour quiet time starts, 0-23 (e.g. 23 = 11 PM)", type: "integer", min: 0, max: 23 },
          { name: "end", description: "Hour quiet time ends, 0-23 (e.g. 7 = 7 AM)", type: "integer", min: 0, max: 23 },
          { name: "off", description: "Remove quiet hours", type: "boolean" },
        ],
      },
    ],
    ephemeral: true,
    defer: true,
  },
];

/** Left out of the /help pick lists, which hold at most 25 (the overview still shows them). */
export const HELP_NOT_LISTED = new Set(["ping", "menu"]);

// /help lists every command; craft's two subcommands get their own cards.
COMMANDS.splice(2, 0, {
  name: "help",
  description: "Examples for every command, with a Try it button",
  options: [
    {
      name: "command",
      description: "Jump to one command's card",
      type: "string",
      choices: COMMANDS.flatMap((c) => (c.name === "craft" ? (c.subcommands ?? []).map((s) => `craft ${s.name}`) : [c.name])).filter((k) => !HELP_NOT_LISTED.has(k)).map((k) => ({ name: `/${k}`, value: k })),
    },
  ],
  ephemeral: true,
  defer: false,
});

export function findCommand(name: string): CommandSpec | undefined {
  return COMMANDS.find((c) => c.name === name);
}
