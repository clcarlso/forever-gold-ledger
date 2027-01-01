/**
 * Interaction ids for buttons, select menus and pop-up forms. Everything an
 * action needs travels in the id itself (Discord allows 100 characters), so
 * the bot keeps no state between a click and its answer.
 *
 * Format: "fgl:<action>[:<arg>...]". Arguments are numbers or command names.
 */
export const ID_PREFIX = "fgl";

export type Action =
  /** Run a read-only command from the menu: m:<command>[:<subcommand>] */
  | "m"
  /** Open the search form: s (no button shows it any more; old messages still have it) */
  | "s"
  /** Search form submitted: sF */
  | "sF"
  /** Item picked from search results: pk:<qty> (value = item id) */
  | "pk"
  /** Refresh a price card: pr:<itemId>:<qty> */
  | "pr"
  /** Best times to buy and list an item: tm:<itemId>:<qty> */
  | "tm"
  /** Open the quantity form for a price card: pq:<itemId>:<qty> */
  | "pq"
  /** Quantity form submitted: pqF:<itemId> */
  | "pqF"
  /** Open the record-a-buy form: b:<itemId>:<qty>:<unitCopper> */
  | "b"
  /** Pick a deal to record (value = itemId:qty:unitCopper): db */
  | "db"
  /** Record-a-buy form submitted: bF:<itemId> */
  | "bF"
  /** Refresh deals: dr[:<budgetCopper>] */
  | "dr"
  /** Vendor flips (listed below the vendor price), replacing the message: vf */
  | "vf"
  /** Open the budget form for deals: dB */
  | "dB"
  /** Budget form submitted: dBF */
  | "dBF"
  /** Pick a holding to sell (value = itemId:qty:unitCopper): sp */
  | "sp"
  /** Sell form submitted: slF:<itemId> */
  | "slF"
  /** Pick a holding to list (value = itemId:qty:unitCopper): lp */
  | "lp"
  /** List form submitted: lF:<itemId> */
  | "lF"
  /** Refresh portfolio: po */
  | "po"
  /** Help: button = overview, select (value = command key) = that command's card: h */
  | "h"
  /**
   * Post a copy of a reply in the channel for everyone:
   * sh:p:<itemId>:<qty>[:s] (price; s = with what the item does on top),
   * sh:d[:<budgetCopper>] (deals), sh:vendor (vendor flips),
   * sh:char:<g|i|a|u>:<slug> (character page), sh:source:<itemId> (every source),
   * sh:quest:<questId>[:<itemId>] (quest chain), sh:board (market board),
   * sh:browse:<sort>:<group>:<page> (category table), sh:timing:<itemId>,
   * sh:market, sh:economy, sh:crafts:<crafts>[:<profession>],
   * sh:backtest:<days>:<budgetCopper, 0 = none given>.
   * With h (gold hidden) or f (everything): sh:o:<h|f> (portfolio),
   * sh:plan:<h|f>:<budgetCopper>:<hours> (plan), sh:profit:<h|f>:<days>.
   */
  | "sh"
  /** Ask what to share from a screen about your own gold: shO (portfolio), shO:plan:<budgetCopper>:<hours>, shO:profit:<days> */
  | "shO"
  /** Pinned panel: open the price-check form (its answer is a new private message): pS */
  | "pS"
  /** Pinned panel price-check form submitted: pSF */
  | "pSF"
  /** Pinned panel: redraw it in place: pR:<panelId> */
  | "pR"
  /**
   * Swap a picture card for the full text view (every number and source):
   * v:p:<itemId>:<qty> (price), v:d[:<budgetCopper>] (deals), v:o (portfolio).
   */
  | "v"
  /** A drill-down page of an item, like a stock: it:<tab c|s|d|t>:<itemId>:<qty> (replaces the message). */
  | "it"
  /** Open an item's page picked from a menu (value = item id): io. Sends a new message. */
  | "io"
  /** Browse a category: br:<sort>[:<group>:<page>] (a select's value = group, or "all:<sort>", page 1) */
  | "br"
  /**
   * Item picked from a browse list (value = item id): bp[:<sort>:<group>:<page>].
   * Replaces the list with the item's price card, which gets a Back button to the list.
   */
  | "bp"
  /** The market board (the starting screen), replacing the message: hm; the 🧰 More menu: hm:more. */
  | "hm"
  /** Re-sort a browse table from its "Sort by" list: bs:<group> (value = sort), page 1. */
  | "bs"
  /** A page of the character card: ch:<g gear|i item stats|a about|u upgrades>:<slug> */
  | "ch"
  /** What a talent does, as a new message: ct:<slug> (value = talent id) */
  | "ct"
  /** Where an item comes from, as a new message: is[:<itemId>] (a select's value = item id) */
  | "is"
  /** Every source of an item, replacing the message: ib:<itemId> */
  | "ib"
  /** A whole quest chain: qc (value = <questId>[:<itemId>]) */
  | "qc"
  /** Item or quest picked from the /source list (value = item:<id> or quest:<id>): so */
  | "so";

export function cid(action: Action, ...args: (string | number | undefined)[]): string {
  return [ID_PREFIX, action, ...args.filter((a) => a !== undefined && a !== "")].join(":").slice(0, 100);
}

const ACTIONS = new Set<string>(["m", "s", "sF", "pk", "pr", "tm", "pq", "pqF", "b", "db", "bF", "dr", "vf", "dB", "dBF", "sp", "slF", "lp", "lF", "po", "h", "sh", "shO", "pS", "pSF", "pR", "v", "it", "io", "br", "bp", "hm", "bs", "ch", "ct", "is", "ib", "qc", "so"]);

/** Parse one of these ids; null for anything else (including the settings panel's own ids). */
export function parseCid(id: string): { action: Action; args: string[] } | null {
  const [prefix, action, ...args] = id.split(":");
  if (prefix !== ID_PREFIX || !action || !ACTIONS.has(action)) return null;
  return { action: action as Action, args };
}

/**
 * How the bot must answer each action. "form" opens a pop-up form and must be
 * the first response; "update" replaces the message the click came from;
 * "new" sends a new private message; "share" leaves the private message as it
 * is and posts the answer in the channel (errors stay private).
 */
export function responseMode(action: Action): "form" | "update" | "new" | "share" {
  switch (action) {
    case "sh":
      return "share";
    case "s":
    case "pS":
    case "pq":
    case "b":
    case "db":
    case "dB":
    case "sp":
    case "lp":
      return "form";
    case "pk":
    case "pr":
    case "tm":
    case "pqF":
    case "dr":
    case "vf":
    case "dBF":
    case "po":
    case "h":
    case "pR":
    case "v":
    case "it":
    case "br":
    case "bp":
    case "hm":
    case "bs":
    case "ch":
    case "ib":
    case "qc":
    case "so":
      return "update";
    default:
      return "new";
  }
}
