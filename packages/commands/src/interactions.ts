import { formatMoney } from "@fgl/core";
import { authorize, execute, type Caller, type Invocation, type OptionValue } from "./handlers";
import { cid, parseCid, responseMode, type Action } from "./ids";
import { helpCard, helpOverview } from "./help";
import { errorReply, type ModalSpec, type Reply } from "./render";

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

const MENU_COMMANDS = new Set(["menu", "ping", "help", "deals", "backtest", "craft opportunities", "invest", "portfolio", "profit", "market", "settings view", "watch list", "alerts view"]);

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
  if (!parsed) return errorReply("This button is from an older version of the bot. Run the command again.");
  const auth = authorize(env, ev.caller);
  if (!auth.ok) return errorReply(auth.reason);
  const form = formFor(ev.customId, ev.values);
  if (form) return { ephemeral: true, embeds: [], modal: form };
  const f = ev.fields ?? {};
  const run = (name: string, options: Record<string, OptionValue>, subcommand?: string) =>
    execute(env, { name, subcommand, options, interactionId: ev.interactionId, caller: ev.caller } satisfies Invocation);
  const { action, args } = parsed;
  switch (action as Action) {
    case "m":
      // Only read-only views open from a button; anything that records a trade goes through a form.
      if (!MENU_COMMANDS.has(`${args[0]}${args[1] ? ` ${args[1]}` : ""}`)) break;
      return run(args[0]!, {}, args[1]);
    case "sF":
      return run("price", { item: f.query, quantity: f.quantity?.trim() ? wholeNumber(f.quantity) : 1 });
    case "pk":
      return run("price", { item: ev.values?.[0], quantity: n(args[0]) ?? 1 });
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
  }
  return errorReply("This button is from an older version of the bot. Run the command again.");
}

/** Typed quantities arrive as text; anything that is not a whole number is passed on as-is so the command explains it. */
function wholeNumber(text: string | undefined): OptionValue {
  const t = (text ?? "").trim().replace(/,/g, "");
  return /^\d+$/.test(t) ? Number(t) : t;
}
