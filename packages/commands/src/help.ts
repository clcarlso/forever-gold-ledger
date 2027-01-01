/**
 * The /help card: one short example per command, a pick list to open any
 * command's own card, and a "Try it" button that runs the command (or opens
 * the screen where it is done) without typing.
 */
import { cid } from "./ids";
import { COLORS, type Control, type Reply } from "./render";
import { COMMANDS, HELP_NOT_LISTED } from "./spec";

export interface HelpEntry {
  /** Command name, or "command subcommand". */
  key: string;
  emoji: string;
  /** What it does, in plain words. */
  summary: string;
  /** A ready-to-type example. */
  example: string;
  /** What the example does. */
  exampleMeans: string;
  /** Group on the overview card. */
  group: "Start" | "Prices" | "Make gold" | "Record trades" | "Your gold" | "Character" | "Settings";
  /** The "Try it" button: a quick action id and its label. Omitted when there is nothing safe to run. */
  tryIt?: { id: string; label: string };
}

export const HELP: HelpEntry[] = [
  { key: "setup", emoji: "🚀", group: "Start", summary: "A 1-minute guided setup: house, character, gold and a watchlist.", example: "/setup", exampleMeans: "Walks you through setup, one step at a time.", tryIt: { id: cid("m", "setup"), label: "Start setup" } },
  { key: "menu", emoji: "🏠", group: "Start", summary: "The whole auction house on one picture: tap a category, then an item. No typing.", example: "/menu", exampleMeans: "Opens the market board.", tryIt: { id: cid("m", "menu"), label: "Open the board" } },
  { key: "panel", emoji: "📌", group: "Start", summary: "Pins a picture panel in the channel: tap icons instead of typing.", example: "/panel", exampleMeans: "Posts and pins the panel here. Add gold:True to show your gold on it." },
  { key: "ping", emoji: "🏓", group: "Start", summary: "Is the bot up, and how fresh are prices?", example: "/ping", exampleMeans: "Shows bot health and data age.", tryIt: { id: cid("m", "ping"), label: "Ping" } },
  { key: "search", emoji: "🔎", group: "Prices", summary: "Type any part of a name, typos and all, and see the closest item's price.", example: "/search item:coper bar", exampleMeans: "Shows Copper Bar's price right away, with other close matches as buttons.", tryIt: { id: cid("s"), label: "Search" } },
  { key: "price", emoji: "🏷️", group: "Prices", summary: "What buying a stack really costs, walking up the auction listings.", example: "/price item:Copper Bar quantity:20", exampleMeans: "Cost to buy 20 Copper Bars right now.", tryIt: { id: cid("s"), label: "Find an item" } },
  { key: "browse", emoji: "🗂️", group: "Prices", summary: "Every item of one kind with today's price: all ores, bars, herbs, cloth, potions...", example: "/browse category:Ores", exampleMeans: "All ores, cheapest first, with how each compares to its usual price.", tryIt: { id: cid("m", "browse"), label: "Browse" } },
  { key: "timing", emoji: "⏰", group: "Prices", summary: "Best hours and weekdays to buy and to list an item, in your time zone.", example: "/timing item:Copper Bar", exampleMeans: "When Copper Bars are usually cheapest and dearest.", tryIt: { id: cid("s"), label: "Find an item" } },
  { key: "source", emoji: "📍", group: "Character", summary: "Where an item comes from: quests, drops, vendors or crafting. Quest items show the whole chain and where it begins.", example: "/source item:Dragon's Blood Necklace", exampleMeans: "The quest that gives it, from the first giver to the reward.", tryIt: { id: cid("m", "character"), label: "Pick from my gear" } },
  { key: "character", emoji: "🛡️", group: "Character", summary: "Your gear, talents and reputations on one card, plus the best upgrades you can buy or earn.", example: "/character show:Gear upgrades", exampleMeans: "Auction house gear and quest rewards that beat what you wear.", tryIt: { id: cid("m", "character"), label: "Show my character" } },
  { key: "market", emoji: "📊", group: "Prices", summary: "Data age and the biggest price moves.", example: "/market", exampleMeans: "Shows today's top movers.", tryIt: { id: cid("m", "market"), label: "Show market" } },
  { key: "economy", emoji: "🏦", group: "Prices", summary: "Forever Commodity Index: is everything getting dearer, what gold is worth, and how healthy the economy is.", example: "/economy", exampleMeans: "Index, inflation, gold buying power and a health chart.", tryIt: { id: cid("m", "economy"), label: "Show economy" } },
  { key: "deals", emoji: "💰", group: "Make gold", summary: "Flips you can buy now and resell for profit.", example: "/deals budget:5g", exampleMeans: "Best flips you can afford with 5 gold.", tryIt: { id: cid("m", "deals"), label: "Show deals" } },
  { key: "backtest", emoji: "🧪", group: "Make gold", summary: "How following /deals would have done over the stored prices.", example: "/backtest budget:5g days:14", exampleMeans: "Track record of 5 gold deals over 2 weeks.", tryIt: { id: cid("m", "backtest"), label: "Show track record" } },
  { key: "craft opportunities", emoji: "🔨", group: "Make gold", summary: "Crafts your skills allow that sell for more than the materials.", example: "/craft opportunities profession:Blacksmithing", exampleMeans: "Profitable blacksmithing crafts.", tryIt: { id: cid("m", "craft", "opportunities"), label: "Show crafts" } },
  { key: "invest", emoji: "🗺️", group: "Make gold", summary: "A shopping plan that keeps a cash reserve and spreads risk.", example: "/invest budget:10g horizon:24", exampleMeans: "Plan for 10 gold, sold within a day.", tryIt: { id: cid("m", "invest"), label: "Make a plan" } },
  { key: "buy", emoji: "🛒", group: "Record trades", summary: "Record something you bought.", example: "/buy item:Copper Bar quantity:20 price:1s 40c", exampleMeans: "Bought 20 Copper Bars at 1s 40c each.", tryIt: { id: cid("m", "deals"), label: "Record from deals" } },
  { key: "list", emoji: "📋", group: "Record trades", summary: "Record an auction you posted (not a sale yet).", example: "/list item:Copper Bar quantity:20 price:2s 39c deposit:12c", exampleMeans: "Listed 20 bars at 2s 39c, paid 12c deposit.", tryIt: { id: cid("m", "portfolio"), label: "List from portfolio" } },
  { key: "sell", emoji: "🤝", group: "Record trades", summary: "Record a sale; the 5% auction cut is taken off for you.", example: "/sell item:Copper Bar quantity:12 price:2s 39c", exampleMeans: "Sold 12 bars at 2s 39c each.", tryIt: { id: cid("m", "portfolio"), label: "Sell from portfolio" } },
  { key: "unlist", emoji: "↩️", group: "Record trades", summary: "An auction was cancelled or expired (deposit lost).", example: "/unlist listing:3 reason:Expired", exampleMeans: "Listing #3 expired; items come back.", tryIt: { id: cid("m", "portfolio"), label: "See listing numbers" } },
  { key: "craft record", emoji: "⚒️", group: "Record trades", summary: "Record a craft: uses up materials, adds what you made.", example: "/craft record recipe:Smelt Copper crafts:10", exampleMeans: "Smelted 10 Copper Bars from your ore." },
  { key: "undo", emoji: "⏪", group: "Record trades", summary: "Undo your latest entry (or a numbered one).", example: "/undo", exampleMeans: "Reverses the last thing you recorded." },
  { key: "portfolio", emoji: "📒", group: "Your gold", summary: "Cash, what you hold, open listings and profit.", example: "/portfolio", exampleMeans: "Everything you own and its value.", tryIt: { id: cid("m", "portfolio"), label: "Open portfolio" } },
  { key: "profit", emoji: "📈", group: "Your gold", summary: "Profit you actually made, day by day.", example: "/profit days:30", exampleMeans: "Profit over the last 30 days.", tryIt: { id: cid("m", "profit"), label: "Show profit" } },
  { key: "watch", emoji: "👀", group: "Your gold", summary: "Get a DM when an item drops to your price.", example: "/watch add item:Copper Bar price:1s 40c", exampleMeans: "DM me when Copper Bars hit 1s 40c or less.", tryIt: { id: cid("m", "watch", "list"), label: "Show watchlist" } },
  { key: "alerts", emoji: "🔔", group: "Settings", summary: "DM alerts: flips, vendor flips, stop-loss and a morning digest.", example: "/alerts view", exampleMeans: "Your alerts, with on/off buttons and a test DM.", tryIt: { id: cid("m", "alerts", "view"), label: "Open alerts" } },
  { key: "settings", emoji: "⚙️", group: "Settings", summary: "Your auction house, character, cash and risk settings.", example: "/settings cash amount:14g 20s", exampleMeans: "Sets tracked cash to your in-game gold.", tryIt: { id: cid("m", "settings", "view"), label: "Open settings" } },
  { key: "help", emoji: "❓", group: "Start", summary: "This card.", example: "/help command:deals", exampleMeans: "Jumps straight to the deals card." },
];

const GROUPS: HelpEntry["group"][] = ["Start", "Prices", "Make gold", "Record trades", "Your gold", "Character", "Settings"];

/** The help entry for a command name ("craft" maps to its first entry) or a "command subcommand" key. */
export function helpEntry(key: string): HelpEntry | undefined {
  const k = key.trim().toLowerCase().replace(/^\//, "");
  return HELP.find((e) => e.key === k) ?? HELP.find((e) => e.key.split(" ")[0] === k);
}

const listed = (e: HelpEntry) => e.key !== "help" && !HELP_NOT_LISTED.has(e.key);

/** Choices for /help command:<…> (Discord allows at most 25). */
export function helpChoices(): { name: string; value: string }[] {
  return HELP.filter(listed).map((e) => ({ name: `/${e.key}`, value: e.key }));
}

function picker(selected?: string): Control[] {
  return [
    {
      kind: "select",
      id: cid("h"),
      placeholder: "Pick a command to see how it works",
      options: HELP.filter(listed).map((e) => ({ label: `/${e.key}`, value: e.key, description: e.summary.slice(0, 100), emoji: e.emoji, selected: e.key === selected })),
    },
  ];
}

/** The overview: every command with one example, grouped, plus a pick list. */
export function helpOverview(): Reply {
  const fields = GROUPS.map((group) => ({
    name: group,
    value: HELP.filter((e) => e.group === group && e.key !== "help")
      .map((e) => `${e.emoji} \`${e.example}\`\n${e.exampleMeans}`)
      .join("\n"),
  })).filter((f) => f.value);
  return {
    ephemeral: true,
    embeds: [
      {
        title: "❓ How to use Forever Gold Ledger",
        description: "One example per command. Pick a command below to see more and **Try it** with one tap.\nPrices: `1g 20s 5c` = 1 gold, 20 silver, 5 copper. Only you see these replies.",
        color: COLORS.info,
        fields,
        footer: "Tip: /menu has buttons for the most used views",
      },
    ],
    controls: [
      picker(),
      [
        { kind: "button", id: cid("hm"), label: "Browse", emoji: "🗂️", style: "primary" },
        { kind: "button", id: cid("s"), label: "Search", emoji: "🔎", style: "primary" },
        { kind: "button", id: cid("m", "deals"), label: "Deals", emoji: "💰", style: "success" },
      ],
    ],
  };
}

/** One command's card: what it does, its example, its options and a Try it button. */
export function helpCard(key: string): Reply {
  const e = helpEntry(key);
  if (!e) return helpOverview();
  const [name, sub] = e.key.split(" ");
  const spec = COMMANDS.find((c) => c.name === name);
  const options = (sub ? spec?.subcommands?.find((s) => s.name === sub)?.options : spec?.options) ?? [];
  const subs = !sub && spec?.subcommands ? spec.subcommands.map((s) => `• \`/${name} ${s.name}\`: ${s.description}`) : [];
  const optionLines = options.map((o) => `• \`${o.name}\`${o.required ? "" : " (optional)"}: ${o.description}`);
  const tryRow: Control[] = [];
  if (e.tryIt) tryRow.push({ kind: "button", id: e.tryIt.id, label: `Try it: ${e.tryIt.label}`, emoji: "▶️", style: "success" });
  tryRow.push({ kind: "button", id: cid("h"), label: "All commands", emoji: "❓", style: "secondary" });
  return {
    ephemeral: true,
    embeds: [
      {
        title: `${e.emoji} /${e.key}`,
        description: [e.summary, "", "**Example**", `\`${e.example}\``, e.exampleMeans].join("\n"),
        color: COLORS.info,
        fields: [
          ...(optionLines.length ? [{ name: "Options", value: optionLines.join("\n") }] : []),
          ...(subs.length ? [{ name: "Also", value: subs.join("\n") }] : []),
        ],
        footer: e.tryIt ? "Try it runs it for you; nothing is recorded without a form" : "Type the example in the message box to run it",
      },
    ],
    controls: [picker(e.key), tryRow],
  };
}
