import { formatAge } from "@fgl/core";
import {
  CharacterNotFoundError,
  auctionCandidate,
  bestPerSlot,
  cheapestListing,
  compareGear,
  gearByIds,
  gearReady,
  getItems,
  getRecipes,
  inParallel,
  itemSourcesOf,
  listedGear,
  questBook,
  questCandidate,
  questGear,
  resolveItem,
  roleFor,
  searchSources,
  shortlist,
  usableGear,
  type Candidate,
  type CharacterSheet,
  type ChainStep,
  type ClassTalentTree,
  type ItemSources,
  type Place,
  type QuestBook,
  type QuestData,
  type QuestViewer,
  type SourceList,
  type Upgrade,
  type WornItem,
} from "@fgl/market";
import { CARD, WIDE_W, fetchIconData, iconImages, messageCard, renderCardPng, type ChipItem } from "./card";
import { aboutCardSvg, chainCardSvg, gearCardSvg, sourceCardSvg, upgradesCardSvg, type ChainCell, type GearCell, type SourceCardData, type UpgradeCell } from "./character-card";
import { UserError, marketMismatch, type CommandEnv, type UserCtx } from "./handlers";
import { statLabel, statList, wornFacts } from "./gear-text";
import { cid } from "./ids";
import type { TreePanel } from "./talent-card";
import { wornCardSvg } from "./worn-card";
import { COLORS, clip, dots, g, marketFooter, shareButton, type Control, type Embed, type Reply } from "./render";

/** /character (gear, talents, upgrades) and /source (where an item comes from, with its quest chain). */

const ICON_WAIT_MS = 1_500;
const PICTURE_WAIT_MS = 2_500;
/** A class's trees are about 55 small pages the first time, and kept for a day. */
const TREES_WAIT_MS = 6_000;
const QUEST_CREDIT = "-# Quest data: [QuestieDB](https://github.com/Questie/QuestieDB) and Blizzard. It can have gaps for Forever's new quests.";

export type CharacterTab = "gear" | "items" | "about" | "upgrades";
const TAB_CODE: Record<string, CharacterTab> = { g: "gear", i: "items", a: "about", u: "upgrades", gear: "gear", items: "items", about: "about", upgrades: "upgrades" };

async function picture(name: string, svg: string): Promise<{ image?: string; files?: Reply["files"] }> {
  const png = await renderCardPng(svg);
  return png ? { image: name, files: [{ name, data: png }] } : {};
}

function pictureReply(title: string, description: string, color: number, pic: { image?: string; files?: Reply["files"] }, footer: string, controls: Control[][]): Reply {
  const embed: Embed = { title: pic.image ? "" : title, description: clip(description, 4_000), color, ...(pic.image ? { image: pic.image } : { footer }) };
  return { ephemeral: true, embeds: [embed], ...(pic.files ? { files: pic.files } : {}), controls: controls.filter((r) => r.length) };
}

// ---------------------------------------------------------------------------
// /character
// ---------------------------------------------------------------------------

const title = (s: string) => s.replace(/(^|[\s-])[a-z]/g, (c) => c.toUpperCase());

async function readSheet(env: CommandEnv, nameOrSlug: string): Promise<CharacterSheet> {
  if (!env.characters?.fetchSheet) throw new UserError("Character pages need the Blizzard client (BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET in .env).");
  try {
    return await env.characters.fetchSheet(nameOrSlug);
  } catch (err) {
    if (err instanceof CharacterNotFoundError) throw new UserError(`Blizzard has no character called "${nameOrSlug}". Type the first name and surname, e.g. Aria Stonefield.`);
    throw err;
  }
}

function headerOf(s: CharacterSheet) {
  return { name: s.name, className: s.className, line: dots(`Level ${s.level} ${[s.race, title(s.className)].filter(Boolean).join(" ")}`, s.guild && `<${s.guild}>`) };
}

function tabs(slug: string, on: CharacterTab): Control[] {
  const b = (code: string, tab: CharacterTab, label: string, emoji: string): Control => ({ kind: "button", id: cid("ch", code, slug), label, emoji, style: tab === on ? "primary" : "secondary" });
  return [b("g", "gear", "Gear", "🛡️"), b("i", "items", "Item stats", "📊"), b("a", "about", "Talents & rep", "📜"), b("u", "upgrades", "Upgrades", "⬆️"), shareButton("char", on[0], slug)];
}

function sheetFooter(s: CharacterSheet, now: Date): string {
  return dots("Blizzard character page, updated at logout", s.lastLogin && `last login ${formatAge(now.getTime() - s.lastLogin.getTime())} ago`);
}

const LEFT = [["HEAD", "Head"], ["NECK", "Neck"], ["SHOULDER", "Shoulders"], ["BACK", "Back"], ["CHEST", "Chest"], ["WRIST", "Wrist"], ["HANDS", "Hands"]] as const;
const RIGHT = [["WAIST", "Waist"], ["LEGS", "Legs"], ["FEET", "Feet"], ["FINGER_1", "Ring"], ["FINGER_2", "Ring"], ["TRINKET_1", "Trinket"], ["TRINKET_2", "Trinket"]] as const;
const WEAPONS = [["MAIN_HAND", "Main hand"], ["OFF_HAND", "Off hand"], ["RANGED", "Ranged"]] as const;
const SHOWN_SLOTS = new Map<string, string>([...LEFT, ...RIGHT, ...WEAPONS]);

const pct = (v: number | null) => (v === null ? undefined : `${v.toFixed(1)}%`);
const whole = (v: number | null) => (v === null ? undefined : Math.round(v).toLocaleString("en-US"));
const CASTERS = new Set(["mage", "warlock", "priest"]);

function statChips(s: CharacterSheet): ChipItem[] {
  const t = s.stats;
  const caster = CASTERS.has(s.className);
  const casts = s.className !== "warrior" && s.className !== "rogue";
  const all: [string, string | undefined][] = [
    ["Health", whole(t.health)],
    ["Mana", t.power && /mana/i.test(t.power.name) ? whole(t.power.value) : undefined],
    ["Armor", whole(t.armor)],
    ["Strength", caster ? undefined : whole(t.strength)],
    ["Agility", caster ? undefined : whole(t.agility)],
    ["Stamina", whole(t.stamina)],
    ["Intellect", whole(t.intellect)],
    ["Spirit", whole(t.spirit)],
    ["Attack power", caster ? undefined : whole(t.attackPower)],
    ["Spell power", casts && t.spellPower ? whole(t.spellPower) : undefined],
    ["Healing", casts && t.healing ? whole(t.healing) : undefined],
    ["Crit", pct(caster ? t.spellCrit : t.meleeCrit)],
    ["Dodge", pct(t.dodge)],
    ["Parry", t.parry ? pct(t.parry) : undefined],
    ["Block", t.block ? pct(t.block) : undefined],
  ];
  return all.flatMap(([caption, value]) => (value === undefined ? [] : [{ caption, value }])).slice(0, 12);
}

async function gearPage(env: CommandEnv, s: CharacterSheet): Promise<Reply> {
  const worn = new Map(s.gear.map((w) => [w.slot, w]));
  const shown = s.gear.filter((w) => SHOWN_SLOTS.has(w.slot));
  const [icons, pictureData] = await Promise.all([
    iconImages(env.icons, shown.map((w) => w.id), ICON_WAIT_MS, env.fetchIcon),
    s.picture ? Promise.race([fetchIconData(s.picture, env.fetchIcon, 2 * 1024 * 1024), new Promise<null>((r) => setTimeout(() => r(null), PICTURE_WAIT_MS))]) : null,
  ]);
  const cell = ([slot, label]: readonly [string, string]): GearCell => {
    const w = worn.get(slot);
    return { label, name: w?.name ?? null, icon: w ? (icons.get(w.id) ?? null) : null, quality: w?.quality ?? 0, note: w?.enchants[0] ?? null };
  };
  const spent = s.talents.filter((t) => t.points > 0);
  const footer = sheetFooter(s, env.now());
  const svg = gearCardSvg({
    ...headerOf(s),
    left: LEFT.map(cell),
    right: RIGHT.map(cell),
    weapons: WEAPONS.map(cell),
    picture: pictureData,
    talents: spent.length ? spent.map((t) => `${t.name} ${t.points}`).join(" / ") : null,
    chips: statChips(s),
    footer,
  });
  const empty = [...SHOWN_SLOTS].filter(([slot]) => !worn.has(slot) && !(slot === "OFF_HAND" && worn.get("MAIN_HAND")?.kind === "TWOHWEAPON")).map(([, label]) => label.toLowerCase());
  const pic = await picture("character.png", svg);
  const lines = [
    `🛡️ **${s.name}**, level ${s.level} ${title(s.className)}`,
    !shown.length && "Blizzard shows no gear for this character yet. Log out once in the game to update it.",
    shown.length > 0 && empty.length > 0 && `Empty: ${[...new Set(empty)].join(", ")}`,
    !pic.image && shown.map((w) => `• ${SHOWN_SLOTS.get(w.slot)}: **${w.name}**${w.enchants[0] ? ` (${w.enchants[0]})` : ""}`).join("\n"),
  ];
  return pictureReply(s.name, lines.filter(Boolean).join("\n"), COLORS.info, pic, footer, [tabs(s.slug, "gear"), sourceMenu(shown)]);
}

const sourceMenu = (shown: WornItem[]): Control[] =>
  shown.length ? [{ kind: "select", id: cid("is"), placeholder: "📍 Where does a worn item come from?", options: uniqueBy(shown, (w) => w.id).slice(0, 25).map((w) => ({ label: clip(w.name, 100), value: String(w.id), description: SHOWN_SLOTS.get(w.slot) })) }] : [];

/** Every worn item with its stats, enchants and effects. */
async function itemsPage(env: CommandEnv, s: CharacterSheet): Promise<Reply> {
  const order = [...SHOWN_SLOTS.keys()];
  const shown = s.gear.filter((w) => SHOWN_SLOTS.has(w.slot)).sort((a, b) => order.indexOf(a.slot) - order.indexOf(b.slot));
  const ids = shown.map((w) => w.id);
  const [icons, known] = await Promise.all([iconImages(env.icons, ids, ICON_WAIT_MS, env.fetchIcon), gearByIds(env.db, ids)]);
  const items = shown.map((w) => ({ name: w.name, icon: icons.get(w.id) ?? null, facts: wornFacts(w, known.get(w.id)), enchants: w.enchants }));
  const sum: Record<string, number> = {};
  for (const w of shown) for (const [k, v] of Object.entries(w.stats)) sum[k] = (sum[k] ?? 0) + (v ?? 0);
  const totals = statList(sum);
  const sets = uniqueBy(shown.filter((w) => w.set), (w) => w.set).map((w) => ({ name: w.set!, bonuses: w.setBonuses ?? [] }));
  const footer = sheetFooter(s, env.now());
  const pic = shown.length ? await picture("character.png", wornCardSvg({ ...headerOf(s), totals, items, sets, footer })) : {};
  const lines = [
    `📊 **${s.name}**: what each worn item gives`,
    !shown.length && "Blizzard shows no gear for this character yet. Log out once in the game to update it.",
    !pic.image && totals.length > 0 && `All together: ${totals.join(", ")}`,
    !pic.image && items.map((i) => `**${i.name}**: ${[i.facts.weapon, ...i.facts.stats, ...i.enchants.map((e) => `Enchant: ${e}`), ...i.facts.effects].filter(Boolean).join(", ") || i.facts.kind}`).join("\n"),
  ];
  return pictureReply(s.name, lines.filter(Boolean).join("\n"), COLORS.info, pic, footer, [tabs(s.slug, "items"), sourceMenu(shown)]);
}

function uniqueBy<T>(list: T[], key: (v: T) => unknown): T[] {
  const seen = new Set<unknown>();
  return list.filter((v) => !seen.has(key(v)) && seen.add(key(v)));
}

/** The class's trees with the character's points in them; empty when Blizzard is slow or has none. */
async function treePanels(env: CommandEnv, s: CharacterSheet): Promise<TreePanel[]> {
  if (!env.talents) return [];
  const until = Date.now() + TREES_WAIT_MS;
  const within = <T>(work: Promise<T>, none: T) => Promise.race([work.catch(() => none), new Promise<T>((r) => setTimeout(() => r(none), Math.max(0, until - Date.now())).unref())]);
  const trees = await within<ClassTalentTree[]>(env.talents.trees(s.className), []);
  const rank = new Map(s.talents.flatMap((t) => t.talents.map((x) => [x.id, x.rank] as const)));
  const panels = trees.map((t) => ({ name: t.name, points: s.talents.find((x) => x.name === t.name)?.points ?? 0, nodes: t.nodes.map((n): TreePanel["nodes"][number] => ({ ...n, rank: rank.get(n.id) ?? 0, image: null })) }));
  // A talent with no place in these trees would vanish from the picture: then the list of names is the honest one.
  const placed = new Set(trees.flatMap((t) => t.nodes.map((n) => n.id)));
  if ([...rank.keys()].some((id) => id === null || !placed.has(id))) return [];
  const load = Promise.all(panels.flatMap((p) => p.nodes.map(async (n) => void (n.image = n.icon ? await fetchIconData(n.icon, env.fetchIcon) : null))));
  await within<unknown>(load, null);
  return panels;
}

const talentKey = (t: { id: number | null; name: string }) => String(t.id ?? t.name);
const spentText = (trees: CharacterSheet["talents"]) => trees.filter((t) => t.points > 0).map((t) => `${t.name} ${t.points}`).join(" / ");

function talentMenu(s: CharacterSheet): Control[] {
  const taken = s.talents.flatMap((t) => t.talents.map((x) => ({ ...x, tree: t.name })));
  if (!taken.length) return [];
  return [{ kind: "select", id: cid("ct", s.slug), placeholder: "✨ What does a talent do?", options: uniqueBy(taken, talentKey).slice(0, 25).map((x) => ({ label: clip(`${x.name} ${x.rank}`, 100), value: clip(talentKey(x), 100), description: clip(x.text ?? x.tree, 100) })) }];
}

function talentReply(s: CharacterSheet, key: string): Reply {
  const tree = s.talents.find((t) => t.talents.some((x) => talentKey(x) === key));
  const t = tree?.talents.find((x) => talentKey(x) === key);
  if (!tree || !t) throw new UserError(`${s.name} doesn't have that talent any more. Open the page again.`);
  return { ephemeral: true, embeds: [{ title: `✨ ${t.name}`, description: `${tree.name} · ${t.rank} ${t.rank === 1 ? "point" : "points"}\n\n${t.text ?? "Blizzard has no description for it."}`, color: COLORS.info, footer: `${s.name}'s talents` }] };
}

async function aboutPage(env: CommandEnv, s: CharacterSheet): Promise<Reply> {
  const footer = sheetFooter(s, env.now());
  const panels = await treePanels(env, s);
  // The trees take most of the picture; the other reputations follow in the text.
  const shownReps = panels.length ? 8 : 12;
  const svg = aboutCardSvg({ ...headerOf(s), panels, trees: s.talents.filter((t) => t.points > 0), professions: s.professions, reputations: s.reputations.slice(0, shownReps), footer });
  const pic = await picture("character.png", svg);
  const more = s.reputations.slice(pic.image ? shownReps : 0);
  const lines = [
    `📜 **${s.name}**: ${s.questsDone.size.toLocaleString("en-US")} quests done, ${s.questsActive.size} in the log`,
    !pic.image && spentText(s.talents),
    s.otherTalents.some((t) => t.points > 0) && `Second talent set, not in use: ${spentText(s.otherTalents)}`,
    !pic.image && s.professions.map((p) => `${p.name} ${p.points}/${p.max}`).join(", "),
    more.length > 0 && `Other reputations: ${clip(more.map((r) => `${r.name} (${r.standing})`).join(", "), 900)}`,
  ];
  return pictureReply(s.name, lines.filter(Boolean).join("\n"), COLORS.info, pic, footer, [tabs(s.slug, "about"), talentMenu(s)]);
}

const change = (c: { stat: string; by: number }) => `${c.by > 0 ? "+" : "−"}${Math.abs(c.by).toLocaleString("en-US")} ${statLabel(c.stat)}`;
const gainText = (u: Upgrade) => (u.gainPercent === null ? (u.replaces.length ? "Better" : "New") : u.gainPercent > 300 ? "3x+" : `+${u.gainPercent}%`);
const replacesText = (u: Upgrade) => (u.replaces.length ? u.replaces.map((w) => `${w.name}${w.effects.length ? " (its effect isn't counted)" : ""}`).join(" + ") : null);

/** How many of each kind the picture holds. */
const AUCTIONS_SHOWN = 6;
const QUESTS_SHOWN = 4;
/** Finalists looked up on Blizzard's item pages at the same time. */
const CHECK_PARALLEL = 8;

/** Compare, look the best ones up at Blizzard for exact stats, and compare those again. */
async function rank(env: CommandEnv, s: CharacterSheet, role: NonNullable<ReturnType<typeof roleFor>>, candidates: Candidate[]): Promise<Upgrade[]> {
  const first = candidates.flatMap((candidate) => {
    const upgrade = compareGear(s, role, candidate);
    return upgrade ? [{ candidate, upgrade }] : [];
  });
  const checked = await inParallel(shortlist(first, 5), CHECK_PARALLEL, async (c) => {
    // No page, or Blizzard is slow: the worked-out stats stand.
    const d = c.checkable && env.itemDetails ? await env.itemDetails.detail(c.item.id).catch(() => null) : null;
    return d ? { ...c, stats: d.stats, armor: d.armor, dps: d.dps, effects: d.effects } : c;
  });
  return checked.flatMap((c) => compareGear(s, role, c) ?? []);
}

/** `share`: the same picks, without the player's gold. */
async function upgradesPage(env: CommandEnv, s: CharacterSheet, u: UserCtx, share: boolean): Promise<Reply> {
  const mainTree = s.talents[0]?.points ? s.talents[0].name : null;
  const role = roleFor(s.className, mainTree);
  if (!role) throw new UserError(`I don't know how to weigh gear for a ${s.className}.`);
  if (!(await gearReady(env.db))) throw new UserError(env.gear ? "Gear stats are still downloading. They load when the bot starts; try again in a few minutes." : "Gear stats are turned off (GAME_DATA=none in .env).");
  if (!s.gear.length) throw new UserError("Blizzard shows no gear for this character yet. Log out once in the game to update it.");
  const own = s.slug === u.character.blizzardSlug;
  const ctx = await u.market.context(env.now());
  const use = usableGear(s.className, s.level);
  const filter = { minLevel: 0, maxLevel: s.level, ...use };
  const [listed, rewards, book, account] = await Promise.all([ctx.snapshot ? listedGear(env.db, ctx.snapshot.id, filter) : [], questGear(env.db, filter), questBook(env.db), env.ledger.account(u.userId)]);
  // A new ledger starts with no gold: then nothing is held back for its price.
  const cash = own && account.cashCopper > 0 ? account.cashCopper : null;

  const viewer: QuestViewer = { side: s.faction, className: s.className };
  const open = (q: QuestData) => !s.questsDone.has(q.id) && (!q.side || !viewer.side || q.side === viewer.side) && (!q.classes || q.classes.includes(s.className)) && (q.minLevel ?? 0) <= s.level && (q.level ?? 0) <= s.level + 4;
  const fromQuests = rewards.flatMap(({ item, sources }) => {
    if (!item.known || !book) return [];
    for (const r of sources.quests) {
      const q = book.get(r.id);
      // Without a known giver there is no telling where to start, or whether it is in the game at all.
      if (q && (q.starts.length || q.bySide) && open(q)) return [questCandidate(item, q, r.choice)];
    }
    return [];
  });
  const judged = listed.filter((l) => l.known);
  // Only near the character's level: a cheap level 5 item nobody can judge doesn't matter.
  const unknown = new Set(listed.filter((l) => !l.known && l.item.requiredLevel >= s.level - 12).map((l) => l.item.id)).size;
  const [auctionUps, questUps] = await Promise.all([rank(env, s, role, judged.map(auctionCandidate)), rank(env, s, role, fromQuests)]);

  const canBuy = auctionUps.filter((x) => cash === null || x.price! <= cash);
  const auctions = bestPerSlot(canBuy);
  const gainBySlot = new Map(auctions.map((x) => [x.slot, x.gain]));
  const later = cash === null ? [] : bestPerSlot(auctionUps.filter((x) => x.price! > cash && x.gain > (gainBySlot.get(x.slot) ?? 0) * 1.15)).slice(0, 3);
  const quests = bestPerSlot(questUps);
  const shownA = auctions.slice(0, AUCTIONS_SHOWN);
  const shownQ = quests.slice(0, QUESTS_SHOWN);

  const icons = await iconImages(env.icons, [...shownA, ...shownQ].map((x) => x.itemId), ICON_WAIT_MS, env.fetchIcon);
  const cell = (x: Upgrade): UpgradeCell => ({
    slot: x.slot,
    name: x.name,
    icon: icons.get(x.itemId) ?? null,
    quality: x.quality,
    gain: gainText(x),
    price: x.price,
    quest: x.quest?.name ?? null,
    changes: x.changes.map((c) => ({ text: change(c), up: c.by > 0 })),
    replaces: replacesText(x),
  });
  const none = !ctx.snapshot
    ? "There are no stored auctions for your house yet, so only quest rewards can be compared."
    : cash !== null && later.length && !share
      ? "Nothing you can afford beats what you wear right now."
      : "Nothing listed that can be compared beats what you wear right now.";
  const footer = marketFooter(ctx, u.preferences.timezone);
  const svg = upgradesCardSvg({ ...headerOf(s), role: `Weighed for ${role.label}: ${role.favors}`, auctions: shownA.map(cell), quests: shownQ.map(cell), none, footer });
  const pic = await picture("upgrades.png", svg);

  const row = (x: Upgrade) => `• ${x.slot}: **${x.name}** ${gainText(x)}${x.price !== null ? `, ${g(x.price)}` : `, from the quest ${x.quest?.name}`}`;
  const restA = auctions.slice(pic.image ? AUCTIONS_SHOWN : 0);
  const restQ = quests.slice(pic.image ? QUESTS_SHOWN : 0);
  const mismatch = own && !share ? marketMismatch(u.character, u.market.descriptor) : null;
  const effects = [...shownA, ...shownQ].filter((x) => x.effects.length);
  const lines = [
    `⬆️ Best upgrade per slot for **${s.name}**${cash !== null && !share ? `, with the ${g(cash)} you track` : ""}.`,
    restA.length > 0 && `**Also on the auction house**\n${restA.slice(0, 8).map(row).join("\n")}`,
    !share && later.length > 0 && `**When you have more gold**\n${later.map(row).join("\n")}`,
    restQ.length > 0 && `**Also from quests**\n${restQ.slice(0, 8).map(row).join("\n")}`,
    effects.length > 0 && `**Not counted**\n${effects.slice(0, 4).map((x) => `• ${x.name}: ${clip(x.effects.join(" "), 180)}`).join("\n")}`,
    mismatch && `⚠️ ${mismatch.text}`,
    "-# A rough guide: the percent compares stats with simple weights for your talents, not a simulation. Enchants and special effects don't count. Prices can be an hour old.",
    unknown > 0 && `-# ${unknown.toLocaleString("en-US")} listed items near your level couldn't be compared, because Blizzard doesn't publish their Forever stats.`,
  ];
  const controls: Control[][] = [tabs(s.slug, "upgrades")];
  const buyable = uniqueBy([...auctions, ...later], (x) => x.itemId).slice(0, 25);
  if (buyable.length) controls.push([{ kind: "select", id: cid("io"), placeholder: "🏷️ See an item's price and listings…", options: buyable.map((x) => ({ label: clip(x.name, 100), value: String(x.itemId), description: clip(`${x.slot} · ${gainText(x)} · ${g(x.price!)}`, 100) })) }]);
  const fromQuest = uniqueBy(quests, (x) => x.itemId).slice(0, 25);
  if (fromQuest.length) controls.push([{ kind: "select", id: cid("is"), placeholder: "❗ Show a reward's quest chain…", options: fromQuest.map((x) => ({ label: clip(x.name, 100), value: String(x.itemId), description: clip(`${x.slot} · ${gainText(x)} · ${x.quest?.name}`, 100) })) }]);
  return pictureReply(`Upgrades for ${s.name}`, lines.filter(Boolean).join("\n"), auctions.length || quests.length ? COLORS.ok : COLORS.info, pic, footer, controls);
}

export async function characterCommand(env: CommandEnv, o: { name?: string; show?: string; share?: boolean }, u: UserCtx): Promise<Reply> {
  const who = o.name?.trim() || u.character.blizzardSlug;
  if (!who) throw new UserError("Load your character first with `/settings character name:First Surname`, or look someone up with `/character name:First Surname`.");
  const s = await readSheet(env, who);
  const talent = /^talent:(.+)$/.exec(o.show ?? "")?.[1];
  if (talent) return talentReply(s, talent);
  const tab = TAB_CODE[o.show ?? "gear"] ?? "gear";
  if (tab === "items") return itemsPage(env, s);
  if (tab === "about") return aboutPage(env, s);
  if (tab === "upgrades") return upgradesPage(env, s, u, !!o.share);
  return gearPage(env, s);
}

// ---------------------------------------------------------------------------
// /source
// ---------------------------------------------------------------------------

/** The linked character's faction, class and finished quests; everything open when there is none. */
async function questViewer(env: CommandEnv, u: UserCtx): Promise<{ viewer: QuestViewer; done: Set<number>; active: Set<number> }> {
  const c = u.character;
  const side = c.faction === "horde" || c.faction === "alliance" ? c.faction : null;
  const empty = { viewer: { side, className: c.blizzardSlug ? c.className : null } as QuestViewer, done: new Set<number>(), active: new Set<number>() };
  if (!c.blizzardSlug || !env.characters?.fetchSheet) return empty;
  try {
    const s = await env.characters.fetchSheet(c.blizzardSlug);
    return { viewer: { side: s.faction ?? side, className: s.className }, done: s.questsDone, active: s.questsActive };
  } catch {
    return empty;
  }
}

async function readyBook(env: CommandEnv): Promise<QuestBook> {
  const book = await questBook(env.db);
  if (book) return book;
  throw new UserError(env.quests ? "Quest data is still downloading. It loads when the bot starts; try again in a few minutes." : "Quest data is turned off (GAME_DATA=none in .env).");
}

const coords = (p: Place) => (p.x !== null && p.y !== null ? `${p.x.toFixed(1)}, ${p.y.toFixed(1)}` : null);
const placeText = (p: Place) => [p.name, [p.zone, coords(p)].filter(Boolean).join(" ")].filter(Boolean).join(", ");
const sideWord = (s: string | null) => (s === "horde" ? "Horde only" : s === "alliance" ? "Alliance only" : null);

function startText(step: ChainStep): string {
  const p = step.links.starts[0];
  if (!p) return "giver not known";
  return p.kind === "item" ? `starts from the item ${p.name}` : placeText(p);
}

/** Where an item that starts a quest is found, in a few words. */
async function foundAt(env: CommandEnv, itemId: number): Promise<string | null> {
  const s = (await itemSourcesOf(env.db, [itemId])).get(itemId);
  if (!s) return null;
  const from = (l: SourceList, verb: string) => (l.top[0] ? `${verb} ${placeText(l.top[0])}${l.total > 1 ? ` and ${l.total - 1} more` : ""}` : null);
  return from(s.drops, "drops from") ?? from(s.objects, "found in") ?? from(s.containers, "found inside") ?? from(s.vendors, "sold by");
}

/** Steps the picture holds; the text under it lists the whole chain. */
const STEPS_ON_CARD = 16;

export async function questChainReply(env: CommandEnv, questId: number, u: UserCtx, itemId?: number, share = false): Promise<Reply> {
  const book = await readyBook(env);
  const quest = book.get(questId);
  if (!quest) throw new UserError("I don't know that quest.");
  const mine = await questViewer(env, u);
  const { viewer } = mine;
  const { steps, cut } = book.chain(questId, viewer, mine.done);
  // A shared copy is the same chain for everyone: none of the sharer's own progress.
  const done = share ? new Set<number>() : mine.done;
  const active = share ? new Set<number>() : mine.active;
  const item = itemId ? await itemName(env, itemId) : null;
  const sources = itemId ? (await itemSourcesOf(env.db, [itemId])).get(itemId) : undefined;
  const reward = sources?.quests.find((q) => q.id === questId);

  const first = steps[0]!;
  const giver = first.links.starts[0];
  const found = giver?.kind === "item" ? await foundAt(env, giver.id) : null;
  const at = steps.findIndex((s) => s.where === "this");
  const upTo = steps.slice(0, at + 1);
  // What to do next: a quest in the log, else the first one not done after the last one done.
  const lastDone = upTo.reduce((n, s, i) => (done.has(s.quest.id) ? i : n), -1);
  const next = done.has(questId) ? undefined : (upTo.find((s) => active.has(s.quest.id)) ?? upTo.find((s, i) => i > lastDone && !done.has(s.quest.id)));
  const wrongSide = !share && quest.side && viewer.side && quest.side !== viewer.side;
  const wrongClass = !share && quest.classes && viewer.className && !quest.classes.includes(viewer.className);

  const need = at + 1;
  const sub = item ? dots(reward?.choice ? "One of the rewards to pick" : "Quest reward", `${need} quest${need === 1 ? "" : "s"} to get it`) : dots(quest.zone, `quest ${need} of ${steps.length}`);
  const cells: ChainCell[] = steps.map((s, i) => ({
    n: i + 1,
    name: s.quest.name,
    detail: dots(s.quest.level && `Level ${s.quest.level}`, s.quest.type, active.has(s.quest.id) && "in your log", s.optional && "can be skipped", s.or.length > 0 && `or ${s.or[0]!.name === s.quest.name ? "another version" : s.or[0]!.name}`),
    place: startText(s),
    state: done.has(s.quest.id) ? "done" : active.has(s.quest.id) ? "active" : "todo",
    target: s.where === "this",
    after: s.where === "after",
  }));
  // Long chains: what leads to the quest matters more than what follows.
  const from = Math.max(0, Math.min(at + 1 - STEPS_ON_CARD, cells.length - STEPS_ON_CARD));
  const onCard = cells.slice(from, from + STEPS_ON_CARD);
  const iconId = itemId;
  const icons = iconId ? await iconImages(env.icons, [iconId], ICON_WAIT_MS, env.fetchIcon) : new Map<number, string | null>();
  const who = !giver ? "Giver not known" : giver.kind === "item" ? `Item: ${giver.name}` : `${giver.name}${giver.level ? ` (level ${giver.level})` : ""}`;
  const where = giver?.kind === "item" ? (found ?? "Where it drops isn't known") : giver ? [giver.zone, coords(giver)].filter(Boolean).join("  ·  ") || "Place not known" : "";
  const footer = "Quest data: QuestieDB and Blizzard";
  const svg = chainCardSvg({
    title: item?.name ?? quest.name,
    icon: iconId ? (icons.get(iconId) ?? null) : null,
    quality: item?.quality ?? null,
    sub,
    start: { title: steps.length > 1 ? `The chain begins with "${first.quest.name}"` : "Where it begins", who, where: dots(where, first.quest.minLevel && `from level ${first.quest.minLevel}`) },
    steps: onCard,
    more: cells.length - onCard.length,
    footer,
  });
  const pic = await picture("quest-chain.png", svg);

  const otherStarts = steps.filter((s, i) => i > 0 && s.first && s.where === "before");
  const list = steps.map((s, i) => {
    const mark = done.has(s.quest.id) ? "✅" : active.has(s.quest.id) ? "📖" : s.where === "this" ? "⭐" : "▫️";
    const more = dots(s.quest.level && `lvl ${s.quest.level}`, s.quest.type, s.optional && "can skip", s.or.length > 0 && `or ${[...new Set(s.or.map((o) => o.name))].filter((n) => n !== s.quest.name).slice(0, 2).join(" / ") || "another version"}`);
    return `${mark} ${i + 1}. **${s.quest.name}**${more ? ` (${more})` : ""}: ${startText(s)}`;
  });
  const turnIn = steps[at]!.links.ends[0];
  const lines = [
    item ? `❗ **${item.name}** comes from the quest **${quest.name}**.` : `❗ **${quest.name}**`,
    (wrongSide || wrongClass) && `⚠️ Your character can't do it: ${[wrongSide && sideWord(quest.side), wrongClass && `${quest.classes!.map(title).join(", ")} only`].filter(Boolean).join(", ")}.`,
    !wrongSide && !wrongClass && (dots(sideWord(quest.side), quest.classes && `${quest.classes.map(title).join(", ")} only`) || false),
    done.has(questId) ? "✅ You've already done this quest." : !wrongSide && !wrongClass && next && done.size > 0 && `👉 Next for you: **${next.quest.name}**${active.has(next.quest.id) ? " (in your log)" : `, ${next.links.starts[0]?.kind === "item" ? "" : "from "}${startText(next)}`}`,
    otherStarts.length > 0 && `The chain has more than one beginning: also **${otherStarts.slice(0, 3).map((s) => s.quest.name).join("**, **")}**.`,
    turnIn && `Turn in: ${placeText(turnIn)}`,
    "",
    clipLines(list, 2_900),
    cut && "…the chain goes on.",
    QUEST_CREDIT,
  ];
  const controls: Control[][] = [];
  const others = (sources?.quests ?? []).filter((q) => q.id !== questId).flatMap((q) => book.get(q.id) ?? []);
  if (others.length && itemId) controls.push([{ kind: "select", id: cid("qc"), placeholder: "❗ Other quests that give it…", options: others.slice(0, 25).map((q) => questOption(q, itemId)) }]);
  const buttons: Control[] = [];
  if (itemId) buttons.push({ kind: "button", id: cid("ib", itemId), label: "All sources", emoji: "📍", style: "secondary" });
  if (giver?.kind === "item") buttons.push({ kind: "button", id: cid("is", giver.id), label: clip(`Find ${giver.name}`, 80), emoji: "🔎", style: "secondary" });
  buttons.push(shareButton("quest", questId, itemId));
  controls.push(buttons);
  return pictureReply(item?.name ?? quest.name, lines.filter((l) => l !== false && l !== null && l !== undefined).join("\n"), COLORS.warn, pic, footer, controls);
}

/** As many whole lines as fit. */
function clipLines(list: string[], max: number): string {
  let out = "";
  for (let i = 0; i < list.length; i++) {
    if (out.length + list[i]!.length + 20 > max) return `${out}\n…and ${list.length - i} more`;
    out += `${i ? "\n" : ""}${list[i]}`;
  }
  return out;
}

const questOption = (q: QuestData, itemId?: number) => ({ label: clip(q.name, 100), value: [q.id, itemId].filter(Boolean).join(":"), description: clip(dots(q.level && `Level ${q.level}`, q.zone, sideWord(q.side)) || "Quest", 100) });

async function itemName(env: CommandEnv, itemId: number): Promise<{ name: string; quality: number | null } | null> {
  const [sources, gear, known] = await Promise.all([itemSourcesOf(env.db, [itemId]), gearByIds(env.db, [itemId]), getItems(env.db, [itemId])]);
  const name = known.find((i) => i.id === itemId)?.name ?? gear.get(itemId)?.name ?? sources.get(itemId)?.name;
  return name ? { name, quality: gear.get(itemId)?.quality ?? null } : null;
}

const NO_LIST: SourceList = { total: 0, top: [] };
const ROWS = 4;

/** Where an item comes from. A quest item opens on its quest chain unless `list` asks for every source. */
export async function itemSourceReply(env: CommandEnv, itemId: number, u: UserCtx, o: { list?: boolean } = {}): Promise<Reply> {
  const book = await readyBook(env);
  const [found, item, recipes, ctx] = await Promise.all([itemSourcesOf(env.db, [itemId]), itemName(env, itemId), getRecipes(env.db), u.market.context(env.now())]);
  const s: ItemSources = found.get(itemId) ?? { name: item?.name ?? `Item ${itemId}`, quests: [], drops: NO_LIST, objects: NO_LIST, containers: NO_LIST, vendors: NO_LIST, startsQuest: null };
  const name = item?.name ?? s.name;
  const { viewer } = await questViewer(env, u);
  const quests = s.quests.flatMap((q) => book.get(q.id) ?? []);
  const fits = (q: QuestData) => (!q.side || !viewer.side || q.side === viewer.side) && (!q.classes || !viewer.className || q.classes.includes(viewer.className));
  quests.sort((a, b) => Number(fits(b)) - Number(fits(a)));
  if (!o.list && quests.length) return questChainReply(env, quests[0]!.id, u, itemId);

  const crafts = recipes.filter((r) => r.outputItemId === itemId);
  const price = ctx.snapshot ? await cheapestListing(env.db, ctx.snapshot.id, itemId) : null;
  const places = (l: SourceList) => l.top.slice(0, ROWS).map((p) => ({ left: `${p.name}${p.level ? ` (level ${p.level})` : ""}`, right: [p.zone, coords(p)].filter(Boolean).join("  ·  ") || null }));
  const groups: SourceCardData["groups"] = [
    { title: "Quest reward", rows: quests.slice(0, ROWS).map((q) => ({ left: q.name, right: dots(q.level && `level ${q.level}`, q.zone, sideWord(q.side)) || null })), more: quests.length - ROWS },
    { title: "Drops from", rows: places(s.drops), more: s.drops.total - ROWS },
    { title: "Found in", rows: places(s.objects), more: s.objects.total - ROWS },
    { title: "Found inside", rows: places(s.containers), more: s.containers.total - ROWS },
    { title: "Sold by", rows: places(s.vendors), more: s.vendors.total - ROWS },
    { title: "Crafted", rows: crafts.slice(0, ROWS).map((r) => ({ left: r.name, right: `${title(r.profession)} ${r.skillRequired}` })), more: crafts.length - ROWS },
  ].filter((x) => x.rows.length);
  const starts = s.startsQuest ? book.get(s.startsQuest) : undefined;
  const footer = "Source data: QuestieDB and Blizzard";
  const controls: Control[][] = [];
  const chains = [...quests, ...(starts ? [starts] : [])];
  if (chains.length) controls.push([{ kind: "select", id: cid("qc"), placeholder: "❗ Show a quest's whole chain…", options: uniqueBy(chains, (q) => q.id).slice(0, 25).map((q) => questOption(q, quests.includes(q) ? itemId : undefined)) }]);
  controls.push([...(price !== null ? [{ kind: "button" as const, id: cid("pr", itemId, 1), label: "Auction price", emoji: "🏷️", style: "secondary" as const }] : []), shareButton("source", itemId)]);
  const lines = [
    `📍 **${name}**`,
    price !== null && `🏷️ On the auction house from **${g(price)}**.`,
    starts && `❗ Using it starts the quest **${starts.name}**.`,
  ];
  if (!groups.length) {
    const text = "No quest, drop, vendor or recipe is known for it. New Forever items are often missing until players report them.";
    const pic = await picture("source.png", messageCard(name, text, "watch", footer, WIDE_W));
    return pictureReply(name, [...lines, !pic.image && text, QUEST_CREDIT].filter(Boolean).join("\n"), COLORS.warn, pic, footer, controls);
  }
  const icons = await iconImages(env.icons, [itemId], ICON_WAIT_MS, env.fetchIcon);
  const pic = await picture("source.png", sourceCardSvg({ name, icon: icons.get(itemId) ?? null, quality: item?.quality ?? null, groups, footer }));
  const text = !pic.image && groups.map((x) => `**${x.title}**\n${x.rows.map((r) => `• ${r.left}${r.right ? `: ${r.right}` : ""}`).join("\n")}`).join("\n");
  return pictureReply(name, [...lines, text, QUEST_CREDIT].filter(Boolean).join("\n"), COLORS.info, pic, footer, controls);
}

/** Choices for /source while typing: items and quests together. */
export async function sourceChoices(env: CommandEnv, query: string): Promise<{ name: string; value: string }[]> {
  const rows = await searchSources(env.db, query, 25);
  return rows.map((r) => ({ name: clip(r.kind === "quest" ? `❗ ${r.name} (${dots("quest", r.level && `level ${r.level}`, r.side && title(r.side))})` : r.name, 100), value: `${r.kind}:${r.id}` }));
}

export async function sourceCommand(env: CommandEnv, query: string, u: UserCtx): Promise<Reply> {
  const q = query.trim();
  const direct = /^(item|quest):(\d+)$/.exec(q);
  if (direct) return direct[1] === "quest" ? questChainReply(env, Number(direct[2]), u) : itemSourceReply(env, Number(direct[2]), u);
  if (/^\d+$/.test(q)) return itemSourceReply(env, Number(q), u);
  await readyBook(env);
  const rows = await searchSources(env.db, q, 25);
  const exact = rows.filter((r) => r.name.toLowerCase() === q.toLowerCase());
  // An item often shares its name with the quest that gives it: the item's card shows that quest too.
  const exactItems = exact.filter((r) => r.kind === "item");
  const pick = rows.length === 1 ? rows[0] : exactItems.length === 1 ? exactItems[0] : exact.length === 1 ? exact[0] : undefined;
  if (pick) return sourceCommand(env, `${pick.kind}:${pick.id}`, u);
  if (!rows.length) {
    // On the auction house but with no known source.
    const r = await resolveItem(env.db, q);
    if (r.kind === "found") return itemSourceReply(env, r.item.id, u);
    throw new UserError(`No item or quest matches "${clip(q, 80)}".`);
  }
  return {
    ephemeral: true,
    embeds: [{ title: "📍 Which one?", description: `${rows.length === 25 ? "At least 25" : rows.length} items and quests match "${clip(q, 80)}".`, color: COLORS.info }],
    controls: [[{ kind: "select", id: cid("so"), placeholder: "Pick an item or quest", options: rows.map((r) => ({ label: clip(r.name, 100), value: `${r.kind}:${r.id}`, description: r.kind === "quest" ? dots("Quest", r.level && `level ${r.level}`, r.side && title(r.side)) : "Item", emoji: r.kind === "quest" ? "❗" : "📦" })) }]],
  };
}
