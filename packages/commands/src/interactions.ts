import { formatMoney } from "@fgl/core";
import { authorize, execute, shareChoice, type Caller, type Invocation, type OptionValue } from "./handlers";
import { cid, parseCid, responseMode, type Action } from "./ids";
import { helpCard, helpOverview } from "./help";
import { refreshPanel } from "./panel";
import { backToGroup, showsStats, withBack } from "./browse";
import { TAB_BY_CODE } from "./stock";
import { COLORS, errorReply, type ModalSpec, type Reply } from "./render";

/** A click, menu choice or form submission, independent of discord.js. */
export interface ComponentEvent {
  customId: string;
  /** Chosen values of a select menu. */
  values?: string[];
  /** Text a form was submitted with, by input id. */
  fields?: Record<string, string>;
  /** Discord interaction id: the idempotency key for ledger writes. */
  interactionId: string;
  caller: Caller;
}

const OLD_BUTTON = "This button is from an older version of the bot. Run the command again.";

const MENU_COMMANDS = new Set(["menu", "setup", "ping", "help", "deals", "deals vendor", "character", "character upgrades", "backtest", "craft opportunities", "invest", "portfolio", "profit", "market", "economy", "browse", "settings view", "watch list", "alerts view"]);

const n = (v: string | undefined) => (v === undefined || v === "" ? undefined : Number(v));
const money = (copper: string | undefined) => (copper && Number(copper) > 0 ? formatMoney(Number(copper)) : undefined);

/** The pop-up form for an action that opens one; null for any other action. */
export function formFor(customId: string, values: string[] = []): ModalSpec | null {
  const parsed = parseCid(customId);
  if (!parsed || responseMode(parsed.action) !== "form") return null;
  const { action, args } = parsed;
  // Select menus carry their arguments in the chosen value, buttons in the id.
  const a = action === "db" || action === "sp" || action === "lp" ? (values[0] ?? "").split(":") : args;
  switch (action) {
    case "s":
      return searchForm();
    case "pS":
      // From the pinned panel the answer must be a new private message, never an edit of the panel.
      return { ...searchForm(), id: cid("pSF"), title: "Price check" };
    case "pq":
      return {
        id: cid("pqF", a[0]),
        title: "How many?",
        fields: [{ kind: "text", required: true, id: "quantity", label: "Units to price", value: a[1] ?? "1", placeholder: "e.g. 20" }],
      };
    case "b":
    case "db":
      return {
        id: cid("bF", a[0]),
        title: "Record a purchase",
        fields: [
          { kind: "text", required: true, id: "quantity", label: "Units bought", value: a[1], placeholder: "e.g. 20" },
          { kind: "text", required: true, id: "price", label: "Price paid per unit", value: money(a[2]), placeholder: "e.g. 1s 40c" },
          { kind: "text", id: "notes", label: "Note (optional)", required: false },
        ],
      };
    case "dB":
      return { id: cid("dBF"), title: "Deals budget", fields: [{ kind: "text", required: true, id: "budget", label: "How much gold to use?", placeholder: "e.g. 5g or 2g 50s" }] };
    case "sp":
      return {
        id: cid("slF", a[0]),
        title: "Record a sale",
        fields: [
          { kind: "text", required: true, id: "quantity", label: "Units sold", value: a[1], placeholder: "e.g. 12" },
          { kind: "text", required: true, id: "price", label: "Sale price per unit", value: money(a[2]), placeholder: "e.g. 2s 39c" },
        ],
      };
    case "lp":
      return {
        id: cid("lF", a[0]),
        title: "Record a listing",
        fields: [
          { kind: "text", required: true, id: "quantity", label: "Units listed", value: a[1], placeholder: "e.g. 20" },
          { kind: "text", required: true, id: "price", label: "Listing price per unit", value: money(a[2]), placeholder: "e.g. 2s 39c" },
          { kind: "text", id: "deposit", label: "Deposit paid (optional)", required: false, placeholder: "e.g. 12c" },
        ],
      };
  }
  return null;
}

export function searchForm(): ModalSpec {
  return {
    id: cid("sF"),
    title: "Find an item",
    fields: [
      { kind: "text", required: true, id: "query", label: "Item name or ID", placeholder: "e.g. copper bar" },
      { kind: "text", id: "quantity", label: "How many? (optional)", required: false, placeholder: "1" },
    ],
  };
}

/** Answer a button, menu choice or form. Forms open from formFor; everything else runs a command. */
export async function interact(env: Parameters<typeof execute>[0], ev: ComponentEvent): Promise<Reply> {
  const parsed = parseCid(ev.customId);
  if (!parsed) return errorReply(OLD_BUTTON);
  const auth = authorize(env, ev.caller);
  if (!auth.ok) return errorReply(auth.reason);
  const form = formFor(ev.customId, ev.values);
  if (form) return { ephemeral: true, embeds: [], modal: form };
  const f = ev.fields ?? {};
  const run = (name: string, options: Record<string, OptionValue>, subcommand?: string, view?: Invocation["view"]) =>
    execute(env, { name, subcommand, options, view, interactionId: ev.interactionId, caller: ev.caller } satisfies Invocation);
  const { action, args } = parsed;
  switch (action as Action) {
    case "m":
      // Only read-only views open from a button; anything that records a trade goes through a form.
      if (!MENU_COMMANDS.has(`${args[0]}${args[1] ? ` ${args[1]}` : ""}`)) break;
      return run(args[0]!, {}, args[1]);
    case "sF":
    case "pSF":
      return run("price", { item: f.query, quantity: f.quantity?.trim() ? wholeNumber(f.quantity) : 1 });
    case "pR":
      return (await refreshPanel(env, Number(args[0]))) ?? errorReply("This panel was replaced. Use the newest one, or post one with /panel.");
    case "pk":
      return run("price", { item: ev.values?.[0], quantity: n(args[0]) ?? 1 });
    case "br": {
      // A list choice is "<group>" (keep the sort) or "all:<sort>" (a whole-market list).
      const [group, sort] = (ev.values?.[0] ?? "").split(":");
      if (group) return run("browse", { category: group, sort: sort || args[0], page: 1 });
      return run("browse", { category: args[1], sort: args[0], page: n(args[2]) ?? 1 });
    }
    case "bs":
      return run("browse", { category: args[0], sort: ev.values?.[0], page: 1 });
    case "bp": {
      const card = await run("price", { item: ev.values?.[0], quantity: 1, ...(showsStats(args[1]) ? { stats: 1 } : {}) });
      return withBack(card, backToGroup(args[1], args[0], args[2]));
    }
    case "hm":
      return run("menu", {}, args[0] === "more" ? "more" : undefined);
    case "pr":
      return run("price", { item: args[0], quantity: n(args[1]) ?? 1 });
    case "tm":
      return run("timing", { item: args[0], quantity: n(args[1]) ?? 1 });
    case "pqF":
      return run("price", { item: args[0], quantity: wholeNumber(f.quantity) });
    case "bF":
      return run("buy", { item: args[0], quantity: wholeNumber(f.quantity), price: f.price, notes: f.notes || undefined });
    case "dr":
      return run("deals", { budget: money(args[0]) });
    case "vf":
      return run("deals", {}, "vendor");
    case "dBF":
      return run("deals", { budget: f.budget });
    case "slF":
      return run("sell", { item: args[0], quantity: wholeNumber(f.quantity), price: f.price });
    case "lF":
      return run("list", { item: args[0], quantity: wholeNumber(f.quantity), price: f.price, deposit: f.deposit || undefined });
    case "po":
      return run("portfolio", {});
    case "h":
      return ev.values?.[0] ? helpCard(ev.values[0]) : helpOverview();
    case "shO":
      return shareChoice(...args) ?? errorReply(OLD_BUTTON);
    case "it":
      if (!TAB_BY_CODE[args[0] ?? ""]) break;
      return run("price", { item: args[1], quantity: n(args[2]) ?? 1 }, undefined, TAB_BY_CODE[args[0]!]);
    case "io":
      if (!ev.values?.[0]) break;
      return run("price", { item: ev.values[0], quantity: 1 });
    case "ch":
      return run("character", { show: args[0], name: args[1] });
    case "ct":
      if (!ev.values?.[0]) break;
      return run("character", { show: `talent:${ev.values[0]}`, name: args[0] });
    case "is":
    case "ib": {
      const item = args[0] || ev.values?.[0];
      if (!item) break;
      return run("source", { item: `item:${item}` }, action === "ib" ? "all" : undefined);
    }
    case "qc": {
      const [quest, item] = (ev.values?.[0] ?? "").split(":");
      if (!quest) break;
      return run("source", { item: `quest:${quest}`, reward: n(item) });
    }
    case "so":
      if (!ev.values?.[0]) break;
      return run("source", { item: ev.values[0] });
    case "v":
      if (args[0] === "p") return run("price", { item: args[1], quantity: n(args[2]) ?? 1 }, undefined, "full");
      if (args[0] === "d") return run("deals", { budget: money(args[1]) }, undefined, "full");
      if (args[0] === "o") return run("portfolio", {}, undefined, "full");
      if (args[0] === "i") return run("invest", { budget: money(args[1]), horizon: n(args[2]) }, undefined, "full");
      break;
    case "sh":
      return share(env, ev, args);
  }
  return errorReply(OLD_BUTTON);
}

/** What a Share button's id asks for (see "sh" in ids.ts); null when it makes no sense. */
function sharedView(args: string[]): Pick<Invocation, "name" | "subcommand" | "options" | "share"> | null {
  const [kind, a, b, c] = args;
  // Screens about the player's own gold say which copy they want: gold hidden, or everything.
  const gold = a === "h" ? "safe" : a === "f" ? "full" : undefined;
  switch (kind) {
    case "p":
      return { name: "price", options: { item: a, quantity: n(b) ?? 1, ...(c === "s" ? { stats: 1 } : {}) }, share: "full" };
    case "d":
      return { name: "deals", options: { budget: money(a) }, share: "safe" };
    case "vendor":
      return { name: "deals", subcommand: "vendor", options: {}, share: "safe" };
    case "char":
      return { name: "character", options: { show: a, name: b }, share: "safe" };
    case "source":
      return { name: "source", subcommand: "all", options: { item: `item:${a}` }, share: "safe" };
    case "quest":
      return { name: "source", options: { item: `quest:${a}`, reward: n(b) }, share: "safe" };
    case "board":
      return { name: "menu", options: {}, share: "safe" };
    case "browse":
      return { name: "browse", options: { sort: a, category: b, page: n(c) ?? 1 }, share: "safe" };
    case "timing":
      return { name: "timing", options: { item: a }, share: "safe" };
    case "market":
    case "economy":
      return { name: kind, options: {}, share: "safe" };
    case "crafts":
      return { name: "craft", subcommand: "opportunities", options: { crafts: n(a), profession: b }, share: "safe" };
    case "backtest":
      return { name: "backtest", options: { days: n(a), budget: money(b) }, share: "safe" };
    case "o":
      return gold ? { name: "portfolio", options: {}, share: gold } : null;
    case "plan":
      return gold ? { name: "invest", options: { budget: money(b), horizon: n(c) || undefined }, share: gold } : null;
    case "profit":
      return gold ? { name: "profit", options: { days: n(b) }, share: gold } : null;
  }
  return null;
}

/**
 * A copy of a reply for everyone in the channel. It
 * is worked out again for the person who clicked (nothing is copied from the
 * private message), without buttons, and says who shared it. Anything that
 * goes wrong comes back private.
 */
async function share(env: Parameters<typeof execute>[0], ev: ComponentEvent, args: string[]): Promise<Reply> {
  const view = sharedView(args);
  if (!view) return errorReply(OLD_BUTTON);
  const reply = await execute(env, { ...view, interactionId: ev.interactionId, caller: ev.caller });
  if (reply.embeds[0]?.color === COLORS.error || reply.modal) return { ...reply, ephemeral: true };
  return publicCopy(reply, ev.caller.displayName);
}

/** Drop the buttons and dashboard link, make it visible to the channel and credit the person sharing. Images stay. */
export function publicCopy(reply: Reply, sharedBy: string | undefined): Reply {
  const by = `📣 Shared by ${sharedBy ?? "a member"}`;
  const [first, ...rest] = reply.embeds;
  const embeds = first ? [{ ...first, footer: first.footer ? `${by} · ${first.footer}` : by }, ...rest] : [];
  return { ephemeral: false, content: reply.content, embeds, ...(reply.files?.length ? { files: reply.files } : {}) };
}

/** Typed quantities arrive as text; anything that is not a whole number is passed on as-is so the command explains it. */
function wholeNumber(text: string | undefined): OptionValue {
  const t = (text ?? "").trim().replace(/,/g, "");
  return /^\d+$/.test(t) ? Number(t) : t;
}
