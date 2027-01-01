/**
 * The starting screen and its drill-down: the market board (every category
 * on one picture) → a category's table (every item, price now vs usual) →
 * an item's price card, with a Back button at each step. All taps, no typing:
 * Search is there for the odd item, but never needed.
 */
import { BROWSE_PAGE_SIZE, GROUP_SUBTYPES, ITEM_GROUPS, browseGroup, gearDetails, gearReady, getItems, groupOf, itemGroup, itemSubtype, marketOverview, type BrowseGroupKey, type BrowseRow, type BrowseSort, type ItemGroupKey } from "@fgl/market";
import type { CommandEnv, UserCtx } from "./handlers";
import { cid } from "./ids";
import { COLORS, clip, g, marketFooter, shareButton, type Control, type Reply } from "./render";
import { iconImages, renderCardPng } from "./card";
import { browseCardSvg, usualCell } from "./browse-card";
import { gearListCardSvg } from "./gear-list-card";
import { factsText, readFacts, type GearFacts } from "./gear-text";
import { boardCardSvg } from "./board-card";

const BROWSE_CARD = "browse.png";
const BOARD_CARD = "market.png";
const CORNER: Record<BrowseSort, string> = {
  price: "Cheapest first",
  priceDesc: "Priciest first",
  deal: "Most under usual first",
  over: "Most over usual first",
  supply: "Most listed first",
  value: "Most gold listed first",
  name: "A to Z",
};
/** Icons inside the table wait this long in total; slower ones show a letter and are ready next time. */
const ICON_WAIT_MS = 900;

/** Every way a table can be ordered, as offered in its "Sort by" list. */
export const BROWSE_SORTS: { value: BrowseSort; label: string; emoji: string; description: string }[] = [
  { value: "price", label: "Cheapest", emoji: "💰", description: "Lowest price first" },
  { value: "priceDesc", label: "Priciest", emoji: "💎", description: "Highest price first" },
  { value: "deal", label: "Under usual", emoji: "🏷️", description: "Cheapest compared with the last 7 days: good to buy" },
  { value: "over", label: "Over usual", emoji: "📈", description: "Dearest compared with the last 7 days: good to sell" },
  { value: "supply", label: "Most listed", emoji: "📦", description: "Most units on the AH" },
  { value: "value", label: "Most gold listed", emoji: "🪙", description: "Price × units: where the money is" },
  { value: "name", label: "A to Z", emoji: "🔤", description: "By name" },
];
const isSort = (v: unknown): v is BrowseSort => BROWSE_SORTS.some((s) => s.value === v);

/** "🟢 15% under usual", "🔴 20% over usual", "⚪ usual price". */
export function vsUsual(bps: number | null): string {
  if (bps === null) return "";
  const p = Math.round(Math.abs(bps) / 100);
  if (bps <= -1000) return `🟢 ${p}% under usual`;
  if (bps >= 1000) return `🔴 ${p}% over usual`;
  return "⚪ usual price";
}

function rowLine(r: BrowseRow): string {
  const parts = [`**${r.name}**`, `**${g(r.price!)}**`, `${r.quantity.toLocaleString("en-US")} up`];
  const v = vsUsual(r.vsUsualBps);
  if (v) parts.push(v);
  return parts.join(" · ");
}

/** "+19 strength, +10 stamina · Chance on hit: …", or what its suffixes are. */
function briefly(f: GearFacts | undefined): string {
  if (!f) return "";
  const versions = f.versions.length ? `${f.versions.length} version${f.versions.length === 1 ? "" : "s"}: ${f.versions.slice(0, 2).map((v) => `${v.suffix} ${v.stats.join(", ")}`).join("; ")}` : "";
  return [f.stats.join(", "), versions, ...f.effects].filter(Boolean).join(" · ") || [f.weapon, f.kind].filter(Boolean).join(" · ");
}

const statsLine = (r: BrowseRow, f: GearFacts | undefined) => clip([`**${r.name}**`, `**${g(r.price!)}**`, briefly(f)].filter(Boolean).join(" · "), 380);

/** Put everything an item does on top of its price card, when it was opened from a stats list. */
export async function withStats(env: CommandEnv, u: UserCtx, reply: Reply, itemId: number): Promise<Reply> {
  const first = reply.embeds[0];
  if (!itemId || !first || !(await gearReady(env.db))) return reply;
  const snapshot = (await u.market.context(env.now())).snapshot;
  const facts = (await readFacts(env.itemDetails, [itemId], await gearDetails(env.db, snapshot?.id ?? null, [itemId]))).get(itemId);
  if (!facts) return reply;
  const name = (await getItems(env.db, [itemId]))[0]?.name ?? "This item";
  // Its Share button posts the stats too.
  const controls = reply.controls?.map((r) => r.map((c) => (c.id === cid("sh", "p", itemId, 1) ? { ...c, id: cid("sh", "p", itemId, 1, "s") } : c)));
  return { ...reply, ...(controls ? { controls } : {}), embeds: [{ ...first, description: clip([factsText(name, facts), first.description].filter(Boolean).join("\n\n"), 4000) }, ...reply.embeds.slice(1)] };
}

/**
 * Whole-market lists (every category at once), by how they are sorted. A
 * select value "all:<sort>" opens one; the board lists them under the categories.
 */
const ALL_VIEWS: { sort: BrowseSort; label: string; short: string; emoji: string; description: string }[] = [
  { sort: "deal", label: "Cheap now, all items", short: "Cheap now", emoji: "🏷️", description: "Furthest under usual price: good to buy" },
  { sort: "over", label: "Over usual, all items", short: "Over usual", emoji: "📈", description: "Furthest over usual price: good to sell" },
  { sort: "value", label: "Most gold on the AH", short: "Most gold", emoji: "🪙", description: "Where the money is: price × units" },
  { sort: "supply", label: "Most listed, all items", short: "Most listed", emoji: "📦", description: "Most units up for sale" },
];
function allView(sort: BrowseSort): Shown {
  const v = ALL_VIEWS.find((x) => x.sort === sort);
  if (v) return { key: "all", label: v.label, short: v.short, emoji: v.emoji };
  const s = BROWSE_SORTS.find((x) => x.value === sort)!;
  return { key: "all", label: `Every item, ${s.label.toLowerCase()}`, short: "Every item", emoji: "🌐" };
}
/** Categories that can show what an item does instead of how its price compares. */
const STATS_GROUPS = new Set<string>(["weapon", "armor"]);
/** Does this table ref show stats? */
export const showsStats = (ref: string | undefined) => ref?.endsWith(STATS) ?? false;
/** Ends a table's ref ("weapon.8~s") while it shows stats, so every button and list on it keeps the view. */
const STATS = "~s";

type Shown = { key: BrowseGroupKey; label: string; short: string; emoji: string };

/** Categories, then the whole-market lists: one list to jump anywhere. Values are "<group>" or "all:<sort>". */
function categoryOptions(current: { group?: string; sort?: BrowseSort } = {}, describe?: (key: ItemGroupKey) => string, stats = false) {
  return [
    ...ITEM_GROUPS.map((gr) => ({ label: gr.label, value: stats && STATS_GROUPS.has(gr.key) ? gr.key + STATS : gr.key, emoji: gr.emoji, selected: gr.key === current.group, ...(describe ? { description: clip(describe(gr.key), 100) } : {}) })),
    ...ALL_VIEWS.map((v) => ({ label: v.label, value: `all:${v.sort}`, emoji: v.emoji, description: v.description, selected: current.group === "all" && current.sort === v.sort })),
  ].slice(0, 25);
}

function categorySelect(sort: BrowseSort, current: Shown, stats: boolean): Control {
  return { kind: "select", id: cid("br", sort), placeholder: "📂 Switch category…", options: categoryOptions({ group: current.key, sort }, undefined, stats) };
}

function sortSelect(group: string, sort: BrowseSort): Control {
  return {
    kind: "select",
    id: cid("bs", group),
    placeholder: "↕️ Sort by…",
    options: BROWSE_SORTS.map((s) => ({ label: `Sort: ${s.label}`, value: s.value, emoji: s.emoji, description: s.description, selected: s.value === sort })),
  };
}

/** The categories that get their own one-tap button on the board (the rest are in the list above them). */
export const QUICK_GROUPS: ItemGroupKey[] = ["ore", "bar", "herb", "cloth", "leather", "enchanting", "elemental", "stone", "potion"];

/** Ids for opening a category from the board, so every way in lands on the same table. */
export const openGroupId = (key: BrowseGroupKey, sort: BrowseSort = key === "all" ? "deal" : "price") => cid("br", sort, key, 1);

/**
 * The market board: the starting screen. One picture of every category with
 * how many items are up, how many are cheap and how prices sit against usual;
 * a tap on a category opens its table.
 */
export async function marketBoard(env: CommandEnv, u: UserCtx, share = false): Promise<Reply> {
  const ctx = await u.market.context(env.now());
  const o = await marketOverview(env.db, ctx, { exclude: u.market.ignoredProviders });
  const byKey = new Map(o.groups.map((x) => [x.group, x]));
  const footer = marketFooter(ctx, u.preferences.timezone);

  let png: Buffer | null = null;
  if (ctx.snapshot && o.listed) {
    const tops = o.groups.map((x) => x.top?.id).filter((id): id is number => id !== undefined);
    const icons = await iconImages(env.icons, tops, ICON_WAIT_MS, env.fetchIcon);
    png = await renderCardPng(
      boardCardSvg({
        title: "Auction house now",
        subtitle: `${o.listed.toLocaleString("en-US")} items up · ${o.below.toLocaleString("en-US")} cheap`,
        tiles: ITEM_GROUPS.map((gr) => {
          const x = byKey.get(gr.key)!;
          return { label: gr.short, icon: x.top ? (icons.get(x.top.id) ?? null) : null, listed: x.listed, below: x.below, vsUsualBps: x.vsUsualBps };
        }),
        footer,
      }),
    );
  }

  const lines: string[] = [];
  if (!ctx.snapshot) lines.push(`⚠️ ${ctx.freshness.explanation}`);
  else if (!ctx.freshness.actionable) lines.push(`🟠 ${ctx.freshness.explanation}`);
  if (ctx.snapshot && !png) {
    for (const gr of ITEM_GROUPS) {
      const x = byKey.get(gr.key)!;
      if (!x.listed) continue;
      lines.push(`${gr.emoji} **${gr.short}** · ${x.listed} up${x.below ? ` · 🟢 ${x.below} cheap` : ""}`);
    }
  }
  if (!share) lines.push("Tap a category to see every item in it, then tap an item for its full price card.");

  const desc = (key: ItemGroupKey) => {
    const x = byKey.get(key)!;
    if (!x.listed) return "none listed now";
    return [`${x.listed} up`, x.below ? `${x.below} cheap` : "", x.bargain ? `best: ${x.bargain.name} ${usualCell(x.bargain.vsUsualBps).label}` : ""].filter(Boolean).join(" · ");
  };
  const quick = (key: ItemGroupKey): Control => {
    const gr = itemGroup(key)!;
    return { kind: "button", id: openGroupId(key), label: gr.short, emoji: gr.emoji, style: byKey.get(key)!.below ? "primary" : "secondary" };
  };
  return {
    ephemeral: true,
    embeds: [
      {
        title: png ? "" : "🏠 Auction house now",
        description: clip(lines.join("\n"), 4000),
        color: ctx.freshness.actionable ? COLORS.info : COLORS.warn,
        ...(png ? { image: BOARD_CARD } : {}),
        footer: png ? "🟢 cheap = 10%+ under its usual price (last 7 days)" : footer,
      },
    ],
    ...(png ? { files: [{ name: BOARD_CARD, data: png }] } : {}),
    controls: [
      [
        {
          kind: "select",
          id: cid("br", "price"),
          placeholder: "📂 Every category and more lists…",
          options: categoryOptions({}, desc),
        },
      ],
      QUICK_GROUPS.slice(0, 5).map(quick),
      // Four here, so a first-run Setup button still fits.
      QUICK_GROUPS.slice(5, 9).map(quick),
      [
        { kind: "button", id: openGroupId("all", "deal"), label: "Cheap now", emoji: "🏷️", style: "success" },
        { kind: "button", id: openGroupId("all", "over"), label: "Over usual", emoji: "📈", style: "secondary" },
        { kind: "button", id: cid("m", "deals"), label: "Deals", emoji: "💰", style: "secondary" },
        { kind: "button", id: cid("s"), label: "Search", emoji: "🔎", style: "secondary" },
        { kind: "button", id: cid("hm", "more"), label: "More", emoji: "🧰", style: "secondary" },
      ],
      ...(ctx.snapshot && o.listed ? [[shareButton("board")]] : []),
    ],
  };
}

/**
 * What a table shows, from its id: "ore" (a category), "weapon.8" (a category
 * narrowed to one item subclass, e.g. two-hand swords) or "all" (every category).
 * "~s" after weapons or armor shows stats instead of prices.
 * `ref` is the same string back, for the table's own ids.
 */
function resolveTable(category: string | undefined, sort: BrowseSort): { shown: Shown; ref: string; subclass: number | null; stats: boolean } | null {
  if (category === "all") return { shown: allView(sort), ref: "all", subclass: null, stats: false };
  const wantsStats = category?.endsWith(STATS) ?? false;
  const [base, sub] = (wantsStats ? category!.slice(0, -STATS.length) : (category ?? "")).split(".");
  const gr = base ? itemGroup(base) : undefined;
  if (!gr) return null;
  const st = sub !== undefined && /^\d+$/.test(sub) ? itemSubtype(gr.key, Number(sub)) : undefined;
  const stats = wantsStats && STATS_GROUPS.has(gr.key);
  const end = stats ? STATS : "";
  if (!st) return { shown: gr, ref: gr.key + end, subclass: null, stats };
  return { shown: { key: gr.key, label: `${gr.short}: ${st.label}`, short: st.label, emoji: gr.emoji }, ref: `${gr.key}.${st.sub}${end}`, subclass: st.sub, stats };
}

/** The "Type" list for categories that can be narrowed (weapon type, armor type, profession...). Values are "<group>" or "<group>.<subclass>". */
function subtypeSelect(sort: BrowseSort, group: Shown, subclass: number | null, counts: Map<number, number>, stats: boolean): Control | null {
  const types = group.key === "all" ? undefined : GROUP_SUBTYPES[group.key as ItemGroupKey];
  if (!types) return null;
  const listed = types.filter((t) => (counts.get(t.sub) ?? 0) > 0 || t.sub === subclass);
  if (!listed.length) return null;
  const gr = itemGroup(group.key)!;
  const end = stats ? STATS : "";
  const all = [...counts.values()].reduce((a, b) => a + b, 0);
  return {
    kind: "select",
    // Not the category list's id: Discord needs each control's id to be different.
    id: cid("br", sort, "t"),
    placeholder: `🔽 Filter ${gr.short.toLowerCase()} by type…`,
    options: [
      { label: `All ${gr.short.toLowerCase()}`, value: gr.key + end, emoji: gr.emoji, description: `${all} up`, selected: subclass === null },
      ...listed.slice(0, 24).map((t) => ({ label: t.label, value: `${gr.key}.${t.sub}${end}`, description: `${counts.get(t.sub) ?? 0} up`, selected: t.sub === subclass })),
    ],
  };
}

/** The Back button an item's price card gets when it was opened from a category table. */
export function backToGroup(group: string | undefined, sort: string | undefined, page: string | undefined): Control | null {
  const s: BrowseSort = isSort(sort) ? sort : group === "all" ? "deal" : "price";
  const t = resolveTable(group, s);
  if (!t) return null;
  return { kind: "button", id: cid("br", s, t.ref, Number(page) || 1), label: `Back to ${t.shown.short}`, emoji: "◀️", style: "primary" };
}

export async function browse(env: CommandEnv, opts: { category?: string; sort?: string; page?: number; show?: string }, u: UserCtx): Promise<Reply> {
  const sort: BrowseSort = isSort(opts.sort) ? opts.sort : opts.category === "all" ? "deal" : "price";
  const table = resolveTable(opts.show === "stats" && opts.category && !opts.category.endsWith(STATS) ? opts.category + STATS : opts.category, sort);
  if (!table) return marketBoard(env, u);
  const { shown: group, ref } = table;
  const ctx = await u.market.context(env.now());
  const r = await browseGroup(env.db, ctx, group.key, { sort, page: (opts.page ?? 1) - 1, exclude: u.market.ignoredProviders, subclass: table.subclass });

  const sortLabel = BROWSE_SORTS.find((s) => s.value === sort)!;
  const footer = marketFooter(ctx, u.preferences.timezone);

  // What each item does, when that is asked for and its data is in.
  const ready = table.stats && (await gearReady(env.db));
  const facts: Map<number, GearFacts> | null = ready ? await readFacts(env.itemDetails, r.rows.map((x) => x.id), await gearDetails(env.db, ctx.snapshot?.id ?? null, r.rows.map((x) => x.id))) : null;

  // The table picture; without it (renderer missing) the rows fall back to text lines.
  let png: Buffer | null = null;
  if (r.rows.length) {
    const icons = await iconImages(env.icons, r.rows.map((x) => x.id), ICON_WAIT_MS, env.fetchIcon);
    const top = { title: group.label, subtitle: `${r.listed} on the AH`, corner: [CORNER[sort], r.pages > 1 ? `page ${r.page + 1} of ${r.pages}` : ""].filter(Boolean).join(" · "), footer };
    png = await renderCardPng(
      facts
        ? gearListCardSvg({ ...top, rows: r.rows.map((x) => ({ name: x.name, icon: icons.get(x.id) ?? null, price: x.price!, facts: facts.get(x.id) ?? null })) })
        : browseCardSvg({ ...top, rows: r.rows.map((x) => ({ name: x.name, icon: icons.get(x.id) ?? null, price: x.price!, quantity: x.quantity, usual: x.usual, vsUsualBps: x.vsUsualBps })) }),
    );
  }

  const lines: string[] = [];
  if (!ctx.snapshot) lines.push(`⚠️ ${ctx.freshness.explanation}`);
  else if (!ctx.freshness.actionable) lines.push(`🟠 ${ctx.freshness.explanation}`);
  if (table.stats && !ready) lines.push(env.gear ? "📊 Item stats are still downloading, so here are the prices. Try again in a few minutes." : "📊 Item stats are turned off (GAME_DATA=none in .env), so here are the prices.");
  if (r.rows.length && !png) lines.push(...r.rows.map((x) => (facts ? statsLine(x, facts.get(x.id)) : rowLine(x))));
  else if (!r.rows.length && ctx.snapshot) lines.push(r.total ? "Nothing in this category is on the auction house right now." : "No items in this category yet.");
  if (r.notListed.length) {
    const names = r.notListed.slice(0, 12).join(", ");
    lines.push("", `🚫 **Not on the AH now:** ${names}${r.notListed.length > 12 ? ` and ${r.notListed.length - 12} more` : ""}`);
  }

  const controls: Control[][] = [];
  if (r.rows.length) {
    controls.push([
      {
        kind: "select",
        id: cid("bp", sort, ref, r.page + 1),
        placeholder: facts ? "🔍 Tap an item for everything it does…" : "🔍 Tap an item for its price card…",
        options: r.rows.map((x) => ({
          label: clip(x.name, 100),
          value: String(x.id),
          description: facts ? clip([g(x.price!), briefly(facts.get(x.id))].filter(Boolean).join(" · "), 100) : clip([`${g(x.price!)} now`, x.usual !== null ? `usual ${g(x.usual)}` : "", x.vsUsualBps !== null ? usualCell(x.vsUsualBps).label : ""].filter(Boolean).join(" · "), 100),
        })),
      },
    ]);
  }
  controls.push([categorySelect(sort, group, table.stats)]);
  const types = subtypeSelect(sort, group, r.subclass, r.subtypeCounts, table.stats);
  if (types) controls.push([types]);
  controls.push([sortSelect(ref, sort)]);
  // Paging; the follow-up buttons (Search, Deals, Browse) join this row.
  const buttons: Control[] = [];
  if (r.pages > 1 && r.page > 0) buttons.push({ kind: "button", id: cid("br", sort, ref, r.page), label: "Previous page", emoji: "◀️", style: "secondary" });
  if (r.pages > 1 && r.page < r.pages - 1) buttons.push({ kind: "button", id: cid("br", sort, ref, r.page + 2), label: "Next page", emoji: "▶️", style: "primary" });
  if (STATS_GROUPS.has(group.key))
    buttons.push(
      table.stats
        ? { kind: "button", id: cid("br", sort, ref.slice(0, -STATS.length), r.page + 1), label: "Show prices", emoji: "💰", style: "success" }
        : { kind: "button", id: cid("br", sort, ref + STATS, r.page + 1), label: "Show stats", emoji: "📊", style: "success" },
    );
  if (r.rows.length) buttons.push(shareButton("browse", sort, ref, r.page + 1));
  if (buttons.length) controls.push(buttons);

  return {
    ephemeral: true,
    embeds: [
      {
        title: png ? "" : `${group.emoji} ${group.label}: ${r.listed} on the AH`,
        description: clip(lines.join("\n"), 4000) || undefined,
        color: ctx.freshness.actionable ? COLORS.info : COLORS.warn,
        ...(png ? { image: BROWSE_CARD } : {}),
        footer: png
          ? facts
            ? "Price = cheapest each now · effects that grow with your level can differ a little in game"
            : "Price = cheapest each now · usual = last 7 days"
          : [
              `${sortLabel.emoji} ${sortLabel.label}`,
              r.pages > 1 ? `page ${r.page + 1} of ${r.pages} (${BROWSE_PAGE_SIZE} a page)` : "",
              "price = cheapest each, usual = last 7 days",
              footer,
            ]
              .filter(Boolean)
              .join(" · "),
      },
    ],
    ...(png ? { files: [{ name: BROWSE_CARD, data: png }] } : {}),
    controls,
  };
}

/**
 * Put a Back button first in the reply's last row of buttons (a new row when
 * that one is full and there is room; Discord shows five rows and one may be
 * the dashboard link).
 */
export function withBack(reply: Reply, back: Control | null): Reply {
  if (!back || reply.modal) return reply;
  // One way back at a time: a card's "All Ores" button gives way to "Back to Ores".
  const rows = (reply.controls ?? []).map((r) => r.filter((c) => c.id !== back.id && !(c.kind === "button" && c.id.startsWith(`${cid("br")}:`)))).filter((r) => r.length);
  const last = rows[rows.length - 1];
  if (last && last.length < 5 && !last.some((c) => c.kind === "select")) last.unshift(back);
  else if (rows.length < 4) rows.push([back]);
  else if (last && !last.some((c) => c.kind === "select")) last.splice(0, 1, back);
  else rows[rows.length - 1] = [back];
  return { ...reply, controls: rows };
}

/** "🗂️ All Ores" on an item's price card: the item's whole category, one tap away. */
export function withCategory(reply: Reply, item: { name: string; itemClass: number | null; itemSubclass: number | null }): Reply {
  const key = groupOf(item);
  const gr = key ? itemGroup(key) : undefined;
  if (!gr) return reply;
  // A sword's card opens "All one-hand swords", not every weapon.
  const st = item.itemSubclass !== null ? itemSubtype(gr.key, item.itemSubclass) : undefined;
  if (st) return withBack(reply, { kind: "button", id: cid("br", "price", `${gr.key}.${st.sub}`, 1), label: clip(`All ${st.label.toLowerCase()}`, 80), emoji: gr.emoji, style: "secondary" });
  return withBack(reply, { kind: "button", id: openGroupId(gr.key), label: `All ${gr.short}`, emoji: gr.emoji, style: "secondary" });
}
