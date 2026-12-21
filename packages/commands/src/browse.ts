/**
 * The starting screen and its drill-down: the market board (every category
 * on one picture) → a category's table (every item, price now vs usual) →
 * an item's price card, with a Back button at each step. All taps, no typing:
 * Search is there for the odd item, but never needed.
 */
import { BROWSE_PAGE_SIZE, ITEM_GROUPS, browseGroup, itemGroup, marketOverview, type BrowseGroupKey, type BrowseRow, type BrowseSort, type ItemGroupKey } from "@fgl/market";
import type { CommandEnv, UserCtx } from "./handlers";
import { cid } from "./ids";
import { COLORS, clip, g, marketFooter, type Control, type Reply } from "./render";
import { iconImages, renderCardPng } from "./card";
import { browseCardSvg, usualCell } from "./browse-card";
import { boardCardSvg } from "./board-card";

const BROWSE_CARD = "browse.png";
const BOARD_CARD = "market.png";
const CORNER: Record<BrowseSort, string> = { price: "Cheapest first", deal: "Most below usual first", supply: "Most listed first", name: "A to Z" };
/** Icons inside the table wait this long in total; slower ones show a letter and are ready next time. */
const ICON_WAIT_MS = 900;

export const BROWSE_SORTS: { value: BrowseSort; label: string; emoji: string }[] = [
  { value: "price", label: "Cheapest", emoji: "💰" },
  { value: "deal", label: "Below usual", emoji: "🏷️" },
  { value: "supply", label: "Most listed", emoji: "📦" },
  { value: "name", label: "A to Z", emoji: "🔤" },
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

function categorySelect(sort: BrowseSort, current?: string): Control {
  return {
    kind: "select",
    id: cid("br", sort),
    placeholder: "Pick a category",
    options: ITEM_GROUPS.map((gr) => ({ label: gr.label, value: gr.key, emoji: gr.emoji, selected: gr.key === current })),
  };
}

/** The categories that get their own one-tap button on the board (the rest are in the list above them). */
export const QUICK_GROUPS: ItemGroupKey[] = ["ore", "bar", "herb", "cloth", "leather", "enchanting", "elemental", "stone", "potion", "elixir"];

/** "Cheap now": every category, items furthest under usual first. */
const ALL = { key: "all" as const, label: "Cheap right now, every category", short: "Cheap now", emoji: "🏷️" };
type Shown = { key: BrowseGroupKey; label: string; short: string; emoji: string };

/** Ids for opening a category from the board, so every way in lands on the same table. */
export const openGroupId = (key: BrowseGroupKey, sort: BrowseSort = key === "all" ? "deal" : "price") => cid("br", sort, key, 1);

/**
 * The market board: the starting screen. One picture of every category with
 * how many items are up, how many are cheap and how prices sit against usual;
 * a tap on a category opens its table.
 */
export async function marketBoard(env: CommandEnv, u: UserCtx): Promise<Reply> {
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
  lines.push("Tap a category to see every item in it, then tap an item for its full price card.");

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
          placeholder: "📂 Every category…",
          options: ITEM_GROUPS.map((gr) => ({ label: gr.label, value: gr.key, emoji: gr.emoji, description: clip(desc(gr.key), 100) })),
        },
      ],
      QUICK_GROUPS.slice(0, 5).map(quick),
      QUICK_GROUPS.slice(5, 10).map(quick),
      [
        { kind: "button", id: openGroupId("all"), label: "Cheap now", emoji: "🏷️", style: "success" },
        { kind: "button", id: cid("m", "deals"), label: "Deals", emoji: "💰", style: "secondary" },
        { kind: "button", id: cid("s"), label: "Search", emoji: "🔎", style: "secondary" },
        // Four, so a first-run Setup button still fits beside them.
        { kind: "button", id: cid("hm", "more"), label: "More", emoji: "🧰", style: "secondary" },
      ],
    ],
  };
}

/** The Back button an item's price card gets when it was opened from a category table. */
export function backToGroup(group: string | undefined, sort: string | undefined, page: string | undefined): Control | null {
  const shown: Shown | undefined = group === "all" ? ALL : group ? itemGroup(group) : undefined;
  if (!shown) return null;
  return { kind: "button", id: cid("br", isSort(sort) ? sort : "price", shown.key, Number(page) || 1), label: `Back to ${shown.short}`, emoji: "◀️", style: "primary" };
}

export async function browse(env: CommandEnv, opts: { category?: string; sort?: string; page?: number }, u: UserCtx): Promise<Reply> {
  const group: Shown | undefined = opts.category === "all" ? ALL : opts.category ? itemGroup(opts.category) : undefined;
  if (!group) return marketBoard(env, u);
  const sort: BrowseSort = isSort(opts.sort) ? opts.sort : group.key === "all" ? "deal" : "price";
  const ctx = await u.market.context(env.now());
  const r = await browseGroup(env.db, ctx, group.key, { sort, page: (opts.page ?? 1) - 1, exclude: u.market.ignoredProviders });

  const sortLabel = BROWSE_SORTS.find((s) => s.value === sort)!;
  const footer = marketFooter(ctx, u.preferences.timezone);

  // The table picture; without it (renderer missing) the rows fall back to text lines.
  let png: Buffer | null = null;
  if (r.rows.length) {
    const icons = await iconImages(env.icons, r.rows.map((x) => x.id), ICON_WAIT_MS, env.fetchIcon);
    png = await renderCardPng(
      browseCardSvg({
        title: group.label,
        subtitle: `${r.listed} on the AH`,
        corner: [CORNER[sort], r.pages > 1 ? `page ${r.page + 1} of ${r.pages}` : ""].filter(Boolean).join(" · "),
        rows: r.rows.map((x) => ({ name: x.name, icon: icons.get(x.id) ?? null, price: x.price!, quantity: x.quantity, usual: x.usual, vsUsualBps: x.vsUsualBps })),
        footer,
      }),
    );
  }

  const lines: string[] = [];
  if (!ctx.snapshot) lines.push(`⚠️ ${ctx.freshness.explanation}`);
  else if (!ctx.freshness.actionable) lines.push(`🟠 ${ctx.freshness.explanation}`);
  if (r.rows.length && !png) lines.push(...r.rows.map(rowLine));
  else if (ctx.snapshot) lines.push(r.total ? "Nothing in this category is on the auction house right now." : "No items in this category yet.");
  if (r.notListed.length) {
    const names = r.notListed.slice(0, 12).join(", ");
    lines.push("", `🚫 **Not on the AH now:** ${names}${r.notListed.length > 12 ? ` and ${r.notListed.length - 12} more` : ""}`);
  }

  const controls: Control[][] = [];
  if (r.rows.length) {
    controls.push([
      {
        kind: "select",
        id: cid("bp", sort, group.key, r.page + 1),
        placeholder: "🔍 Tap an item for its price card…",
        options: r.rows.map((x) => ({
          label: clip(x.name, 100),
          value: String(x.id),
          description: clip([`${g(x.price!)} now`, x.usual !== null ? `usual ${g(x.usual)}` : "", x.vsUsualBps !== null ? usualCell(x.vsUsualBps).label : ""].filter(Boolean).join(" · "), 100),
        })),
      },
    ]);
  }
  // "Cheap now" spans every category, so it has no category list to switch within.
  if (group.key !== "all") controls.push([categorySelect(sort, group.key)]);
  const buttons: Control[] = [{ kind: "button", id: cid("hm", "b"), label: "All categories", emoji: "◀️", style: "primary" }];
  if (r.pages > 1 && r.page > 0) buttons.push({ kind: "button", id: cid("br", sort, group.key, r.page), label: "Back", emoji: "◀️", style: "secondary" });
  if (r.pages > 1 && r.page < r.pages - 1) buttons.push({ kind: "button", id: cid("br", sort, group.key, r.page + 2), label: "More", emoji: "▶️", style: "secondary" });
  for (const s of BROWSE_SORTS) {
    if (buttons.length >= 5) break;
    if (s.value === sort) continue;
    buttons.push({ kind: "button", id: cid("br", s.value, group.key, 1), label: s.label, emoji: s.emoji, style: "secondary" });
  }
  controls.push(buttons);

  return {
    ephemeral: true,
    embeds: [
      {
        title: png ? "" : `${group.emoji} ${group.label}: ${r.listed} on the AH`,
        description: clip(lines.join("\n"), 4000) || undefined,
        color: ctx.freshness.actionable ? COLORS.info : COLORS.warn,
        ...(png ? { image: BROWSE_CARD } : {}),
        footer: png
          ? "Price = cheapest each now · usual = last 7 days"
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
