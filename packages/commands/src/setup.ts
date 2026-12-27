/**
 * First-run setup: a short guided walkthrough that sets a new user's auction
 * house, links their character, sets their gold and adds a couple of items to
 * their watchlist. It opens from /setup, the 🚀 Setup button on /menu, and a
 * welcome card under someone's very first command.
 *
 * Every step is one card that replaces the last, with one or two big buttons,
 * so it works on a phone. Everything a step needs travels in the button id, so
 * the bot keeps no state between clicks. Each step can be skipped, and every
 * answer goes through the same code as /settings, so nothing here is special.
 */
import { formatMoney, marketFor, MoneyError, parseMoney, FOREVER_US_MARKETS } from "@fgl/core";
import { alertRules, items } from "@fgl/db";
import { LedgerError } from "@fgl/ledger";
import { and, asc, eq } from "drizzle-orm";
import { cid } from "./ids";
import {
  chooseHouse,
  itemOrExplain,
  loadCharacter,
  marketMismatch,
  UserError,
  userCtx,
  type CommandEnv,
  type ComponentInvocation,
  type ComponentResult,
  type UserCtx,
} from "./handlers";
import { COLORS, errorReply, g, type Control, type Embed, type ModalSpec, type Reply } from "./render";

const P = "fgl:setup";
export const SETUP_START = `${P}:start`;
const STEP = (n: number) => `${P}:step:${n}`;
const HOUSE_SELECT = `${P}:house`;
const USE_CHARACTER_HOUSE = `${P}:usechar`;
const CHARACTER_BUTTON = `${P}:char`;
const CHARACTER_FORM = `${P}:charF`;
const GOLD_BUTTON = `${P}:gold`;
const GOLD_FORM = `${P}:goldF`;
const WATCH_BUTTON = `${P}:watch`;
const WATCH_FORM = `${P}:watchF`;

/**
 * Watchlist entries are price alerts ("DM me when it is at or below this
 * price"), stored the same way /watch add stores them, so they show up there.
 */
export const WATCH_SIGNAL = "price_below";
/** With no price typed, watch for 10% under today's cheapest listing. */
const DEFAULT_WATCH_DISCOUNT = 0.9;

const STEPS = ["House", "Character", "Gold", "Watchlist"] as const;
const DONE = STEPS.length + 1;

export function isSetupComponent(customId: string): boolean {
  return customId === SETUP_START || customId.startsWith(`${P}:`);
}

/** The welcome card added under someone's very first command. */
export function withWelcome(reply: Reply, firstRun: boolean): Reply {
  if (!firstRun || reply.modal) return reply;
  const welcome: Embed = {
    title: "👋 Welcome to Forever Gold Ledger",
    description: "New here? A 1-minute setup picks your auction house, links your character, sets your gold and starts a watchlist, so prices and deals fit you.\nYou can also run **/setup** any time.",
    color: COLORS.info,
  };
  const start: Control = { kind: "button", id: SETUP_START, label: "Start setup", emoji: "🚀", style: "success" };
  const rows = (reply.controls ?? []).map((r) => [...r]);
  // In a row of its own when there is one to spare, else beside the reply's own buttons where they leave room.
  const roomy = [...rows].reverse().find((r) => r.length < 5 && !r.some((c) => c.kind === "select"));
  if (rows.length < 4) rows.push([start]);
  else if (roomy) roomy.push(start);
  else rows.splice(3, rows.length, [start]);
  return { ...reply, embeds: [...reply.embeds.slice(0, 9), welcome], controls: rows };
}

/** /setup: the first step. */
export async function setupStart(env: CommandEnv, u: UserCtx): Promise<Reply> {
  return setupCard(env, u, 1);
}

interface Progress {
  character: boolean;
  gold: boolean;
  watches: { name: string; target: number }[];
  cash: number;
}

async function progress(env: CommandEnv, u: UserCtx): Promise<Progress> {
  const account = await env.ledger.account(u.userId);
  const history = await env.ledger.history(u.userId, 200);
  return {
    character: !!u.character.blizzardSlug,
    gold: history.some((t) => t.kind === "adjust"),
    watches: await watchlist(env, u.userId),
    cash: account.cashCopper,
  };
}

async function watchlist(env: CommandEnv, userId: number): Promise<{ name: string; target: number }[]> {
  const rows = await env.db
    .select({ itemId: alertRules.itemId, params: alertRules.params, name: items.name })
    .from(alertRules)
    .leftJoin(items, eq(items.id, alertRules.itemId))
    .where(and(eq(alertRules.userId, userId), eq(alertRules.signal, WATCH_SIGNAL)))
    .orderBy(asc(alertRules.id));
  return rows.map((r) => ({ name: r.name ?? `item ${r.itemId}`, target: Number((r.params as { targetCopper?: number }).targetCopper ?? 0) }));
}

/** "✅ House · ▶️ Character · ⬜ Gold · ⬜ Watchlist" */
function trail(step: number, p: Progress): string {
  const done = [true, p.character, p.gold, p.watches.length > 0];
  return STEPS.map((name, i) => `${i + 1 === step ? "▶️" : done[i] ? "✅" : "⬜"} ${name}`).join(" · ");
}

const skip = (to: number): Control => ({ kind: "button", id: STEP(to), label: "Skip", style: "secondary" });
const back = (to: number): Control => ({ kind: "button", id: STEP(to), label: "Back", emoji: "⬅️", style: "secondary" });
const next = (to: number): Control => ({ kind: "button", id: STEP(to), label: "Next", emoji: "➡️", style: "primary" });

/** One step of the walkthrough, or the summary when step is past the last one. */
export async function setupCard(env: CommandEnv, u: UserCtx, step: number, notice?: string): Promise<Reply> {
  const p = await progress(env, u);
  if (step >= DONE) return doneCard(u, p, notice);
  const house = u.market.descriptor;
  const lines: string[] = [];
  let controls: Control[][] = [];
  switch (step) {
    case 1:
      lines.push(
        "🏛️ **Which auction house do you trade on?**",
        "Prices, deals and plans all come from this house. Pick your ruleset and faction (Blackwater is the neutral one).",
        `Now: **${house.label}**`,
      );
      controls = [
        [{ kind: "select", id: HOUSE_SELECT, placeholder: "Choose your auction house", options: FOREVER_US_MARKETS.map((m) => ({ label: m.label.replace(/ US$/, ""), value: m.key, selected: m.key === house.key })) }],
        [next(2)],
      ];
      break;
    case 2: {
      const linked = p.character ? `Linked: **${u.character.name}**, level ${u.character.level}.` : null;
      if (env.characters) {
        lines.push(
          "🧙 **Link your character**",
          "Type your character's first name and surname. I load their level, professions and known recipes from Blizzard, so crafting ideas only show what you can make. It refreshes every hour.",
        );
        if (linked) lines.push(linked);
        controls = [[{ kind: "button", id: CHARACTER_BUTTON, label: p.character ? "Change character" : "Link character", emoji: "🧙", style: "primary" }, p.character ? next(3) : skip(3), back(1)]];
      } else {
        lines.push(
          "🧙 **Your character**",
          "Loading characters from Blizzard is not turned on for this bot yet, so skip this step. You can still set your professions with /settings set.",
        );
        controls = [[next(3), back(1)]];
      }
      const mismatch = marketMismatch(u.character, house);
      if (mismatch) {
        lines.push(`⚠️ ${mismatch.text}`);
        controls.unshift([{ kind: "button", id: USE_CHARACTER_HOUSE, label: `Use ${mismatch.theirs.label.replace(/ US$/, "")}`.slice(0, 80), emoji: "🏛️", style: "success" }]);
      }
      break;
    }
    case 3:
      lines.push(
        "💰 **How much gold do you have?**",
        "Type what your wallet shows in game. Deals and plans spend this, minus a safety reserve.",
        p.gold ? `Tracked now: **${g(p.cash)}**.` : `Right now I assume a starting **${g(p.cash)}**.`,
      );
      controls = [[{ kind: "button", id: GOLD_BUTTON, label: "Enter my gold", emoji: "💰", style: "primary" }, p.gold ? next(4) : skip(4), back(2)]];
      break;
    case 4:
      lines.push(
        "👀 **Watch a couple of items**",
        "Name up to two items you buy often, with the most you'd pay each. Leave the price blank and I'll use 10% under today's cheapest.",
      );
      if (p.watches.length) lines.push(`Watching: ${p.watches.map((w) => `${w.name} (≤ ${g(w.target)})`).join(", ")}`);
      controls = [[{ kind: "button", id: WATCH_BUTTON, label: "Add items", emoji: "👀", style: "primary" }, p.watches.length ? { kind: "button", id: STEP(DONE), label: "Finish", emoji: "🎉", style: "success" } : skip(DONE), back(3)]];
      break;
  }
  return {
    ephemeral: true,
    embeds: [
      {
        title: `🚀 Setup · step ${step} of ${STEPS.length}`,
        description: [notice, trail(step, p), "", ...lines].filter((l) => l !== undefined).join("\n"),
        color: COLORS.info,
      },
    ],
    controls,
  };
}

function doneCard(u: UserCtx, p: Progress, notice?: string): Reply {
  const fields = [
    { name: "🏛️ Auction house", value: u.market.descriptor.label, inline: true },
    { name: "🧙 Character", value: p.character ? `${u.character.name}, level ${u.character.level}` : "Not linked (/settings to add)", inline: true },
    { name: "💰 Gold", value: p.gold ? g(p.cash) : `${g(p.cash)} (assumed; /settings cash to fix)`, inline: true },
    { name: "👀 Watchlist", value: p.watches.length ? p.watches.map((w) => `${w.name} ≤ ${g(w.target)}`).join("\n") : "Nothing yet" },
  ];
  return {
    ephemeral: true,
    embeds: [
      {
        title: "🎉 You're set up",
        description: [notice, "Try 💰 **Deals** for flips you can afford right now, or 🧭 **Menu** for everything else. Change any of this in ⚙️ **Settings**."].filter(Boolean).join("\n"),
        color: COLORS.ok,
        fields,
      },
    ],
    controls: [
      [
        { kind: "button", id: cid("m", "deals"), label: "Deals", emoji: "💰", style: "success" },
        { kind: "button", id: cid("hm"), label: "Browse", emoji: "🗂️", style: "primary" },
        { kind: "button", id: cid("m", "settings", "view"), label: "Settings", emoji: "⚙️", style: "secondary" },
      ],
    ],
  };
}

function characterForm(u: UserCtx): ModalSpec {
  return {
    id: CHARACTER_FORM,
    title: "Link your character",
    fields: [{ kind: "text", id: "name", label: "First name and surname", placeholder: "Aria Stonefield", value: u.character.blizzardSlug ? u.character.name : undefined, required: true }],
  };
}

function goldForm(cash: number): ModalSpec {
  return {
    id: GOLD_FORM,
    title: "Your gold",
    fields: [{ kind: "text", id: "cash", label: "Gold on hand", description: "What your wallet shows, e.g. 14g 20s", placeholder: formatMoney(cash), required: true }],
  };
}

function watchForm(): ModalSpec {
  return {
    id: WATCH_FORM,
    title: "Watch items",
    fields: [
      { kind: "text", id: "item1", label: "Item", placeholder: "e.g. Copper Bar", required: true },
      { kind: "text", id: "price1", label: "Most you'd pay each (optional)", placeholder: "e.g. 1s 40c", required: false },
      { kind: "text", id: "item2", label: "Another item (optional)", placeholder: "e.g. Linen Cloth", required: false },
      { kind: "text", id: "price2", label: "Most you'd pay each (optional)", placeholder: "e.g. 20c", required: false },
    ],
  };
}

/** Add or update one watchlist price alert; the target defaults to 10% under the cheapest listing. */
async function addWatch(env: CommandEnv, u: UserCtx, query: string, priceText: string | undefined): Promise<string> {
  const item = await itemOrExplain(env, query);
  let target: number;
  if (priceText?.trim()) {
    target = parseMoney(priceText);
    if (target <= 0) throw new UserError("The price must be more than 0.");
  } else {
    const ctx = await u.market.context(env.now());
    const cheapest = (await u.market.book(ctx, item.id)).reduce<number | null>((min, l) => (l.unitPrice !== null && (min === null || l.unitPrice < min) ? l.unitPrice : min), null);
    if (cheapest === null) throw new UserError(`Nobody is selling ${item.name} right now, so type the most you'd pay for it.`);
    target = Math.max(1, Math.floor(cheapest * DEFAULT_WATCH_DISCOUNT));
  }
  const [existing] = await env.db
    .select({ id: alertRules.id })
    .from(alertRules)
    .where(and(eq(alertRules.userId, u.userId), eq(alertRules.signal, WATCH_SIGNAL), eq(alertRules.itemId, item.id)));
  if (existing) await env.db.update(alertRules).set({ params: { targetCopper: target }, enabled: true }).where(eq(alertRules.id, existing.id));
  else await env.db.insert(alertRules).values({ userId: u.userId, signal: WATCH_SIGNAL, itemId: item.id, params: { targetCopper: target }, cooldownMinutes: 180 });
  return `${item.name} ≤ ${g(target)}`;
}

/** Which step a click came from, so a mistake can be shown on the same step. */
function stepOf(customId: string): number {
  if (customId === HOUSE_SELECT) return 1;
  if (customId === CHARACTER_FORM || customId === USE_CHARACTER_HOUSE) return 2;
  if (customId === GOLD_FORM) return 3;
  if (customId === WATCH_FORM) return 4;
  return 1;
}

/** Buttons, the house menu and forms of the walkthrough. Access is checked by the caller. */
export async function handleSetupComponent(env: CommandEnv, c: ComponentInvocation): Promise<ComponentResult> {
  const u = await userCtx(env, c.caller);
  const f = c.fields ?? {};
  try {
    if (c.customId === SETUP_START) return { update: await setupCard(env, u, 1) };
    if (c.customId.startsWith(`${P}:step:`)) return { update: await setupCard(env, u, Number(c.customId.split(":")[3]) || 1) };
    switch (c.customId) {
      case HOUSE_SELECT: {
        const key = c.values?.[0] ?? "";
        // Keeping the house they already have needs no "already looking at" note.
        const note = key === u.market.descriptor.key ? `Using **${u.market.descriptor.label}**.` : await chooseHouse(env, u, key);
        return { update: await setupCard(env, u, 2, `✅ ${note}`) };
      }
      case CHARACTER_BUTTON:
        return { modal: characterForm(u) };
      case CHARACTER_FORM: {
        await loadCharacter(env, u, f.name?.trim() ?? "");
        // Their character trades elsewhere: stay on this step so they can switch with one tap.
        if (marketMismatch(u.character, u.market.descriptor)) return { update: await setupCard(env, u, 2, `✅ Linked **${u.character.name}**.`) };
        return { update: await setupCard(env, u, 3, `✅ Linked **${u.character.name}**, level ${u.character.level}.`) };
      }
      case USE_CHARACTER_HOUSE: {
        const theirs = marketFor(u.character.ruleset, u.character.faction);
        if (!theirs) throw new UserError("Link your character first.");
        return { update: await setupCard(env, u, 3, `✅ ${await chooseHouse(env, u, theirs.key)}`) };
      }
      case GOLD_BUTTON:
        return { modal: goldForm((await env.ledger.account(u.userId)).cashCopper) };
      case GOLD_FORM: {
        const amount = parseMoney(f.cash ?? "");
        await env.ledger.setCash(u.userId, amount, { interactionId: c.interactionId, source: "discord", occurredAt: undefined, notes: "setup" });
        return { update: await setupCard(env, u, 4, `✅ Gold set to **${g(amount)}** (/undo reverses it).`) };
      }
      case WATCH_BUTTON:
        return { modal: watchForm() };
      case WATCH_FORM: {
        const added: string[] = [];
        const problems: string[] = [];
        for (const [item, price] of [
          [f.item1, f.price1],
          [f.item2, f.price2],
        ] as const) {
          if (!item?.trim()) continue;
          try {
            added.push(await addWatch(env, u, item.trim(), price));
          } catch (err) {
            if (err instanceof UserError || err instanceof MoneyError) problems.push(err.message);
            else throw err;
          }
        }
        const notice = [added.length ? `✅ Watching ${added.join(", ")}.` : null, ...problems.map((p) => `⚠️ ${p}`)].filter(Boolean).join("\n");
        // Anything that didn't work keeps them on this step to try again.
        return { update: await setupCard(env, u, problems.length ? 4 : DONE, notice || undefined) };
      }
    }
    return { update: errorReply("That button is no longer supported. Run /setup again.") };
  } catch (err) {
    if (err instanceof UserError || err instanceof MoneyError) return { update: await setupCard(env, u, stepOf(c.customId), `⚠️ ${err.message}`) };
    if (err instanceof LedgerError) return { update: await setupCard(env, u, stepOf(c.customId), `⚠️ ${err.message}`) };
    throw err;
  }
}
