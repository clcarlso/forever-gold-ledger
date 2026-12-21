/**
 * /browse: every item of one kind (all ores, all bars, all herbs...) with
 * its price now, so the player can compare a whole category at a glance and
 * open any item's full price card.
 */
import { BROWSE_PAGE_SIZE, ITEM_GROUPS, browseGroup, itemGroup, type BrowseRow, type BrowseSort, type ItemGroup } from "@fgl/market";
import type { CommandEnv, UserCtx } from "./handlers";
import { cid } from "./ids";
import { COLORS, clip, g, marketFooter, type Control, type Reply } from "./render";
import { iconImages, renderCardPng } from "./card";
import { browseCardSvg } from "./browse-card";

const BROWSE_CARD = "browse.png";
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

/** No category chosen: the list of categories to pick from. */
function picker(): Reply {
  return {
    ephemeral: true,
    embeds: [
      {
        title: "🗂️ Browse by category",
        description: `Pick a category to see every item in it with today's price: ${ITEM_GROUPS.slice(0, 6).map((gr) => `${gr.emoji} ${gr.label.toLowerCase()}`).join(", ")} and more.`,
        color: COLORS.info,
      },
    ],
    controls: [[categorySelect("price")]],
  };
}

export async function browse(env: CommandEnv, opts: { category?: string; sort?: string; page?: number }, u: UserCtx): Promise<Reply> {
  const group: ItemGroup | undefined = opts.category ? itemGroup(opts.category) : undefined;
  if (!group) return picker();
  const sort: BrowseSort = isSort(opts.sort) ? opts.sort : "price";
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
        rows: r.rows.map((x) => ({ name: x.name, icon: icons.get(x.id) ?? null, price: x.price!, quantity: x.quantity, vsUsualBps: x.vsUsualBps })),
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
        id: cid("bp"),
        placeholder: "Open an item's price card",
        options: r.rows.map((x) => ({ label: clip(x.name, 100), value: String(x.id), description: clip(`${g(x.price!)} · ${x.quantity.toLocaleString("en-US")} listed`, 100) })),
      },
    ]);
  }
  controls.push([categorySelect(sort, group.key)]);
  const buttons: Control[] = [];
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
