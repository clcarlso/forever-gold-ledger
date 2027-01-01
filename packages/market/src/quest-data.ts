import { csvRecords } from "./vendor-prices";
import { inParallel, type BlizzardStaticClient } from "./blizzard-static";
import { LUA_UNKNOWN, isTable, luaAt, luaEntries, luaIds, readLuaTable, type LuaNames, type LuaTable, type LuaValue } from "./lua-data";

/**
 * Where items come from and how quests follow each other.
 *
 * Two sources are joined:
 * - Blizzard's quest pages: names, level, faction, type and item rewards. They say
 *   nothing about quest givers and give prerequisites for under 1% of quests.
 * - QuestieDB (https://github.com/Questie/QuestieDB), the community database behind
 *   the Questie addon, which has Forever's quest givers, coordinates, chain order,
 *   drops and vendors. It is downloaded while the bot runs and never kept in this
 *   repository: its license is unsettled (see its LICENSE.md). QUEST_DATA=none turns it off.
 */

export const QUESTIE_URL = "https://raw.githubusercontent.com/Questie/QuestieDB/master/";
export const WAGO_AREAS_CSV = "https://wago.tools/db2/AreaTable/csv?product=wowf";

/** Quests left in the game's files that nobody can do: '<UNUSED>', '<NYI> Call of Air', 'The "Chow" Quest (123)aa'. */
const LEFTOVER = /\(\d+\)aa$|<[^<>]+>|\[(?:DNT|PH)\]|^(?:UNUSED|DEPRECATED|NYI|REUSE ?ME)\b/i;

export type Side = "horde" | "alliance";
type Kind = "quest" | "npc" | "item" | "object";

const CORRECTIONS = "src/corrections/Forever/";
/** Raw tables, then corrections in the order QuestieDB applies them (its src/config.lua). */
export const QUESTIE_FILES: { path: string; kind: Kind; raw?: boolean; fillOnly?: boolean }[] = [
  { path: "data/Forever/foreverQuestDB.lua", kind: "quest", raw: true },
  { path: "data/Forever/foreverNpcDB.lua", kind: "npc", raw: true },
  { path: "data/Forever/foreverItemDB.lua", kind: "item", raw: true },
  { path: "data/Forever/foreverObjectDB.lua", kind: "object", raw: true },
  { path: `${CORRECTIONS}legacy/classicQuestFixes.lua`, kind: "quest" },
  { path: `${CORRECTIONS}legacy/classicNPCFixes.lua`, kind: "npc" },
  { path: `${CORRECTIONS}legacy/classicItemFixes.lua`, kind: "item" },
  { path: `${CORRECTIONS}legacy/classicObjectFixes.lua`, kind: "object" },
  // Only fills gaps: never adds an item or replaces a value.
  { path: `${CORRECTIONS}legacy/itemStartFixes.lua`, kind: "item", fillOnly: true },
  { path: `${CORRECTIONS}generated/foreverBaseNpc.lua`, kind: "npc" },
  { path: `${CORRECTIONS}generated/foreverBaseObject.lua`, kind: "object" },
  { path: `${CORRECTIONS}generated/foreverBaseQuest.lua`, kind: "quest" },
  { path: `${CORRECTIONS}generated/foreverBaseItem.lua`, kind: "item" },
  { path: `${CORRECTIONS}traces/foreverQuestTraces.lua`, kind: "quest" },
  { path: `${CORRECTIONS}traces/foreverNpcTraces.lua`, kind: "npc" },
  { path: `${CORRECTIONS}traces/foreverItemTraces.lua`, kind: "item" },
  { path: `${CORRECTIONS}traces/foreverObjectTraces.lua`, kind: "object" },
  { path: `${CORRECTIONS}traces/foreverQuestRelationTraces.lua`, kind: "quest" },
  { path: `${CORRECTIONS}traces/foreverQuestDynamicTraces.lua`, kind: "quest" },
  { path: `${CORRECTIONS}foreverQuestFixes.lua`, kind: "quest" },
  { path: `${CORRECTIONS}foreverNPCFixes.lua`, kind: "npc" },
  { path: `${CORRECTIONS}foreverItemFixes.lua`, kind: "item" },
  { path: `${CORRECTIONS}foreverObjectFixes.lua`, kind: "object" },
];
export const QUESTIE_ZONES = "src/corrections/enum/zones.lua";

// ---------------------------------------------------------------------------
// What the bot keeps
// ---------------------------------------------------------------------------

/** Someone or something in the world: a quest giver, a monster, a chest, a vendor. */
export interface Place {
  kind: "npc" | "object" | "item";
  id: number;
  name: string;
  level?: number;
  zone: string | null;
  /** Map coordinates in the zone; null inside dungeons or when not known. */
  x: number | null;
  y: number | null;
}

export interface QuestLinks {
  starts: Place[];
  ends: Place[];
  /** Quests that must all be done first. */
  needsAll: number[];
  /** Quests of which one must be done first. */
  needsAny: number[];
  /** The quest this one leads to. */
  next: number | null;
}

export interface QuestData extends QuestLinks {
  id: number;
  name: string;
  level: number | null;
  minLevel: number | null;
  /** Only this faction can do it; null = both. */
  side: Side | null;
  /** Lower-case class names; null = every class. */
  classes: string[] | null;
  zone: string | null;
  /** "Dungeon", "Elite", "Raid", "PvP"; null = a normal quest. */
  type: string | null;
  /** An optional quest that only points to this one. */
  leadsTo: number | null;
  /** Links that differ for one faction. */
  bySide?: Partial<Record<Side, Partial<QuestLinks>>>;
}

export interface SourceList {
  total: number;
  /** The first few, for showing. */
  top: Place[];
}

export interface ItemSources {
  name: string;
  /** `choice`: one of several rewards to pick from; null = not known. `blizzard`: Blizzard's own quest page lists it. */
  quests: { id: number; choice: boolean | null; blizzard: boolean }[];
  drops: SourceList;
  /** Chests, ore veins and other things you open. */
  objects: SourceList;
  /** Items it is found inside. */
  containers: SourceList;
  vendors: SourceList;
  /** The quest this item starts when used. */
  startsQuest: number | null;
}

export interface GameSources {
  quests: Map<number, QuestData>;
  items: Map<number, ItemSources>;
}

/** What one Blizzard quest page adds. */
export interface BlizzardQuest {
  id: number;
  name: string;
  side: Side | null;
  classes: string[] | null;
  minLevel: number | null;
  zone: string | null;
  type: string | null;
  needs: number[];
  rewards: { itemId: number; name: string; choice: boolean }[];
}

// ---------------------------------------------------------------------------
// QuestieDB: join the raw tables and their corrections
// ---------------------------------------------------------------------------

type Row = Record<string, LuaValue>;
type Tables = Record<Kind, Map<number, Row>>;

const WANTED: Record<Kind, ReadonlySet<string>> = {
  quest: new Set(["name", "startedBy", "finishedBy", "requiredLevel", "questLevel", "requiredRaces", "requiredClasses", "preQuestGroup", "preQuestSingle", "zoneOrSort", "nextQuestInChain", "parentQuest", "breadcrumbForQuestId"]),
  npc: new Set(["name", "minLevel", "maxLevel", "spawns", "zoneID"]),
  item: new Set(["name", "npcDrops", "objectDrops", "itemDrops", "startQuest", "questRewards", "vendors"]),
  object: new Set(["name", "spawns", "zoneID"]),
};
/** Fields made of numbered groups: {npcs, objects, items} or {[zone] = {coordinates}}. */
const GROUPED = new Set(["startedBy", "finishedBy", "spawns"]);

const RACE: Record<string, number> = { NONE: 0, HUMAN: 1, ORC: 2, DWARF: 4, NIGHT_ELF: 8, UNDEAD: 16, TAUREN: 32, GNOME: 64, TROLL: 128, GOBLIN: 256, SKYBORNE_ALLIANCE: 2 ** 32, SKYBORNE_HORDE: 2 ** 33 };
const ALLIANCE_RACES = ["HUMAN", "DWARF", "NIGHT_ELF", "GNOME", "SKYBORNE_ALLIANCE"];
const HORDE_RACES = ["ORC", "UNDEAD", "TAUREN", "TROLL", "SKYBORNE_HORDE"];
const maskOf = (names: string[]) => names.reduce((n, k) => n + RACE[k]!, 0);
RACE.ALL_ALLIANCE = maskOf(ALLIANCE_RACES);
RACE.ALL_HORDE = maskOf(HORDE_RACES);
const CLASS: Record<string, number> = { NONE: 0, WARRIOR: 1, PALADIN: 2, HUNTER: 4, ROGUE: 8, PRIEST: 16, SHAMAN: 64, MAGE: 128, WARLOCK: 256, DRUID: 1024, ALL_CLASSES: 1503 };

/** Race masks use bits above 32, past what & can test. */
const hasBit = (mask: number, bit: number) => Math.floor(mask / bit) % 2 === 1;

function sideOfMask(mask: number): Side | null {
  const any = (names: string[]) => names.some((k) => hasBit(mask, RACE[k]!));
  const a = any(ALLIANCE_RACES);
  const h = any(HORDE_RACES);
  return a === h ? null : a ? "alliance" : "horde";
}

function classesOfMask(mask: number): string[] | null {
  const names = Object.entries(CLASS).filter(([k, bit]) => bit && k !== "ALL_CLASSES" && hasBit(mask, bit)).map(([k]) => k.toLowerCase());
  return names.length && names.length < 9 ? names : null;
}

/** Column names of a raw table, from the list at the top of its file (['name'] = 1, …). */
function rawColumns(source: string): string[] {
  const out: string[] = [];
  const head = source.slice(0, source.indexOf("Data = [["));
  for (const m of head.matchAll(/^\s+\['(\w+)'\] = (\d+)/gm)) out[Number(m[2])] = m[1]!;
  return out;
}

function namesFrom(zonesSource: string): LuaNames {
  const zones = readLuaTable(zonesSource, zonesSource.indexOf("constants.zoneIDs")).keys;
  return (name) => {
    const dot = name.indexOf(".");
    const group = name.slice(0, dot);
    const key = name.slice(dot + 1);
    if (group.endsWith("Keys") && group !== "sortKeys") return key; // questKeys.startedBy is a field name here
    if (group === "zoneIDs") {
      const v = zones.get(key);
      return typeof v === "number" ? v : undefined;
    }
    if (group === "raceIDs") return RACE[key];
    if (group === "classIDs") return CLASS[key];
    return undefined;
  };
}

const sameValue = (a: LuaValue, b: LuaValue): boolean => (isTable(a) && isTable(b) ? a.list.length === b.list.length && a.list.every((v, i) => sameValue(v, b.list[i]!)) : a === b);

function patchList(old: LuaValue | undefined, change: LuaTable, add: boolean): LuaTable {
  const list = isTable(old) ? [...luaEntries(old)].map(([, v]) => v) : [];
  const values = [...luaEntries(change)].map(([, v]) => v);
  return { list: add ? [...list, ...values.filter((v) => !list.some((x) => sameValue(x, v)))] : list.filter((v) => !values.some((x) => sameValue(x, v))), keys: new Map() };
}

/** A correction's field: replace it, or add to / remove from what is there. */
function patchField(row: Row, key: string, value: LuaValue): void {
  const op = /^(\w+)_(add|remove)$/.exec(key);
  const field = op ? op[1]! : key;
  if (!op) {
    row[field] = value;
    return;
  }
  if (!isTable(value)) return;
  const add = op[2] === "add";
  const old = row[field];
  if (!GROUPED.has(field)) {
    row[field] = patchList(old, value, add);
    return;
  }
  const keys = new Map<number | string, LuaValue>(isTable(old) ? luaEntries(old) : []);
  for (const [group, change] of luaEntries(value)) if (isTable(change)) keys.set(group, patchList(keys.get(group), change, add));
  row[field] = { list: [], keys };
}

function applyRows(into: Map<number, Row>, kind: Kind, table: LuaTable, o: { columns?: string[]; fillOnly?: boolean } = {}): void {
  for (const [id, value] of luaEntries(table)) {
    if (typeof id !== "number" || !isTable(value)) continue;
    let row = into.get(id);
    if (!row) {
      if (o.fillOnly) continue;
      into.set(id, (row = {}));
    }
    for (const [k, v] of luaEntries(value)) {
      const key = o.columns ? (typeof k === "number" ? o.columns[k] : undefined) : typeof k === "string" ? k : undefined;
      if (!key || v === null || v === LUA_UNKNOWN || !WANTED[kind].has(key.replace(/_(add|remove)$/, ""))) continue;
      if (o.fillOnly && row[key] !== undefined) continue;
      patchField(row, key, v);
    }
  }
}

/** Where the table a correction function returns starts, or -1. */
function returnedTable(source: string): number {
  const fn = source.search(/^function \w+:Load\w*\(/m);
  if (fn < 0) return -1;
  // LoadDynamic builds named tables instead (see sideTable).
  if (/^function \w+:LoadDynamic\(/.test(source.slice(fn))) return -1;
  const at = /\n\s*return \{/.exec(source.slice(fn));
  return at ? fn + at.index : -1;
}

/** Where a faction's own corrections start ("local questFixesHorde = {"), or -1. */
const sideTable = (source: string, side: Side) => source.search(side === "horde" ? /^\s*local \w+Horde = \{/m : /^\s*local \w+Alliance = \{/m);

export interface QuestieTables {
  tables: Tables;
  /** Quest corrections that only hold for one faction. */
  bySide: Record<Side, Map<number, Row>>;
}

/** Join QuestieDB's files (path → text). `pause` runs between files so a busy bot can answer. */
export async function joinQuestie(files: ReadonlyMap<string, string>, pause: () => Promise<void> = async () => {}): Promise<QuestieTables> {
  const need = (path: string) => {
    const s = files.get(path);
    if (s === undefined) throw new Error(`QuestieDB file missing: ${path}`);
    return s;
  };
  const names = namesFrom(need(QUESTIE_ZONES));
  const tables: Tables = { quest: new Map(), npc: new Map(), item: new Map(), object: new Map() };
  const bySide: QuestieTables["bySide"] = { horde: new Map(), alliance: new Map() };
  for (const f of QUESTIE_FILES) {
    const source = need(f.path);
    if (f.raw) {
      const at = source.indexOf("Data = [[");
      if (at < 0) throw new Error(`QuestieDB file has no data: ${f.path}`);
      applyRows(tables[f.kind], f.kind, readLuaTable(source, at, names), { columns: rawColumns(source) });
    } else {
      const at = returnedTable(source);
      if (at >= 0) applyRows(tables[f.kind], f.kind, readLuaTable(source, at, names), { fillOnly: f.fillOnly });
      if (f.kind === "quest")
        for (const side of ["horde", "alliance"] as const) {
          const own = sideTable(source, side);
          if (own >= 0) applyRows(bySide[side], "quest", readLuaTable(source, own, names));
        }
    }
    await pause();
  }
  return { tables, bySide };
}

// ---------------------------------------------------------------------------
// Turn both sources into what the bot keeps
// ---------------------------------------------------------------------------

const TOP = 6;
const str = (v: LuaValue | undefined) => (typeof v === "string" && v ? v : null);
const int = (v: LuaValue | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Zone names by id, from the game's AreaTable. */
export function parseAreas(csv: string): Map<number, string> {
  const out = new Map<number, string>();
  let id = -1;
  let name = -1;
  for (const r of csvRecords(csv)) {
    if (id < 0) {
      id = r.indexOf("ID");
      name = r.indexOf("AreaName_lang");
      if (id < 0 || name < 0) throw new Error("The area table has no ID or AreaName_lang column");
      continue;
    }
    if (r[name]) out.set(Number(r[id]), r[name]!);
  }
  return out;
}

export function buildSources(questie: QuestieTables | null, areas: ReadonlyMap<number, string>, blizzard: readonly BlizzardQuest[]): GameSources {
  const t: Tables = questie?.tables ?? { quest: new Map(), npc: new Map(), item: new Map(), object: new Map() };

  const place = (kind: Place["kind"], id: number): Place | null => {
    const row = t[kind].get(id);
    const name = str(row?.name);
    if (!row || !name) return null;
    let zone: number | null = null;
    let at: LuaValue = null;
    if (isTable(row.spawns)) {
      // The zone with the most spawn points, and its first point.
      let most = 0;
      for (const [z, points] of luaEntries(row.spawns)) {
        if (typeof z !== "number" || !isTable(points) || points.list.length <= most) continue;
        most = points.list.length;
        zone = z;
        at = points.list[0]!;
      }
    }
    zone ??= int(row.zoneID) || null;
    const x = isTable(at) ? int(luaAt(at, 1)) : null;
    const y = isTable(at) ? int(luaAt(at, 2)) : null;
    // -1, -1 marks "somewhere inside this dungeon".
    const known = x !== null && y !== null && x > 0 && y > 0;
    const level = int(row.maxLevel);
    return { kind, id, name, ...(level ? { level } : {}), zone: (zone !== null && areas.get(zone)) || null, x: known ? x : null, y: known ? y : null };
  };
  const places = (kind: Place["kind"], ids: number[], max = TOP): Place[] => {
    const out: Place[] = [];
    for (const id of ids) {
      const p = place(kind, id);
      if (p) out.push(p);
      if (out.length >= max) break;
    }
    return out;
  };
  const list = (kind: Place["kind"], v: LuaValue | undefined): SourceList => {
    const ids = [...new Set(luaIds(v))];
    return { total: ids.length, top: places(kind, ids) };
  };
  const people = (v: LuaValue | undefined): Place[] =>
    isTable(v) ? [...places("npc", luaIds(luaAt(v, 1)), 3), ...places("object", luaIds(luaAt(v, 2)), 3), ...places("item", luaIds(luaAt(v, 3)), 3)] : [];
  const linksOf = (row: Row): Partial<QuestLinks> => ({
    ...(row.startedBy !== undefined ? { starts: people(row.startedBy) } : {}),
    ...(row.finishedBy !== undefined ? { ends: people(row.finishedBy) } : {}),
    ...(row.preQuestGroup !== undefined ? { needsAll: luaIds(row.preQuestGroup) } : {}),
    ...(row.preQuestSingle !== undefined ? { needsAny: luaIds(row.preQuestSingle) } : {}),
    ...(row.nextQuestInChain !== undefined ? { next: int(row.nextQuestInChain) || null } : {}),
  });

  const quests = new Map<number, QuestData>();
  for (const [id, row] of t.quest) {
    const name = str(row.name);
    if (!name || LEFTOVER.test(name)) continue;
    const links = linksOf(row);
    const parent = int(row.parentQuest);
    const zone = int(row.zoneOrSort);
    const bySide: NonNullable<QuestData["bySide"]> = {};
    for (const side of ["horde", "alliance"] as const) {
      const own = questie?.bySide[side].get(id);
      const diff = own ? linksOf(own) : {};
      if (Object.keys(diff).length) bySide[side] = diff;
    }
    quests.set(id, {
      id,
      name,
      level: int(row.questLevel),
      minLevel: int(row.requiredLevel),
      side: sideOfMask(int(row.requiredRaces) ?? 0),
      classes: classesOfMask(int(row.requiredClasses) ?? 0),
      zone: (zone !== null && zone > 0 && areas.get(zone)) || null,
      type: null,
      starts: links.starts ?? [],
      ends: links.ends ?? [],
      // A quest offered while another is active comes after it.
      needsAll: [...new Set([...(links.needsAll ?? []), ...(parent ? [parent] : [])])],
      needsAny: links.needsAny ?? [],
      next: links.next ?? null,
      leadsTo: int(row.breadcrumbForQuestId) || null,
      ...(Object.keys(bySide).length ? { bySide } : {}),
    });
  }

  const items = new Map<number, ItemSources>();
  for (const [id, row] of t.item) {
    const name = str(row.name);
    if (!name) continue;
    const s: ItemSources = {
      name,
      quests: [...new Set(luaIds(row.questRewards))].map((q) => ({ id: q, choice: null, blizzard: false })),
      drops: list("npc", row.npcDrops),
      objects: list("object", row.objectDrops),
      containers: list("item", row.itemDrops),
      vendors: list("npc", row.vendors),
      startsQuest: int(row.startQuest) || null,
    };
    if (s.quests.length || s.drops.total || s.objects.total || s.containers.total || s.vendors.total || s.startsQuest) items.set(id, s);
  }

  const none = (): SourceList => ({ total: 0, top: [] });
  for (const b of blizzard) {
    const q = quests.get(b.id);
    if (q) {
      // Blizzard's own page wins for what it states.
      q.name = b.name;
      q.type = b.type;
      q.side = b.side ?? q.side;
      q.classes = b.classes ?? q.classes;
      q.minLevel ??= b.minLevel;
      q.zone = b.zone ?? q.zone;
      if (!q.needsAll.length && !q.needsAny.length) q.needsAll = b.needs;
    } else {
      quests.set(b.id, { id: b.id, name: b.name, level: null, minLevel: b.minLevel, side: b.side, classes: b.classes, zone: b.zone, type: b.type, starts: [], ends: [], needsAll: b.needs, needsAny: [], next: null, leadsTo: null });
    }
    for (const r of b.rewards) {
      let s = items.get(r.itemId);
      if (!s) items.set(r.itemId, (s = { name: r.name, quests: [], drops: none(), objects: none(), containers: none(), vendors: none(), startsQuest: null }));
      const known = s.quests.find((x) => x.id === b.id);
      if (known) Object.assign(known, { choice: r.choice, blizzard: true });
      else s.quests.push({ id: b.id, choice: r.choice, blizzard: true });
    }
  }
  // Rewards of quests nobody can do are no source.
  for (const [id, s] of items) {
    s.quests = s.quests.filter((r) => quests.has(r.id));
    if (!(s.quests.length || s.drops.total || s.objects.total || s.containers.total || s.vendors.total || s.startsQuest)) items.delete(id);
  }
  return { quests, items };
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const text = (v: unknown) => (typeof v === "string" && v ? v : null);
const number = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);

/** Quest ids in a (nested) Blizzard requirement. Only "all of these, done" can be used. */
function neededQuests(v: unknown): number[] | null {
  const node = obj(v);
  const target = number(obj(node.target).id);
  if (target !== null) return node.must_be_incomplete ? null : [target];
  const children = arr(node.conditions);
  if (!children.length) return [];
  if (text(obj(node.operator).type) !== "AND") return null;
  const out: number[] = [];
  for (const c of children) {
    const ids = neededQuests(c);
    if (!ids) return null;
    out.push(...ids);
  }
  return [...new Set(out)];
}

const BLIZZARD_ALLIANCE = new Set([1, 3, 4, 7, 95]);

export function parseBlizzardQuest(body: unknown): BlizzardQuest | null {
  const q = obj(body);
  const id = number(q.id);
  const name = text(q.title);
  if (id === null || !name || LEFTOVER.test(name)) return null;
  const req = obj(q.requirements);
  const faction = text(obj(req.faction).type);
  const races = arr(req.races).map((r) => number(r.id)).filter((r): r is number => r !== null);
  const alliance = races.filter((r) => BLIZZARD_ALLIANCE.has(r)).length;
  const side: Side | null = faction === "HORDE" ? "horde" : faction === "ALLIANCE" ? "alliance" : races.length && alliance === races.length ? "alliance" : races.length && !alliance ? "horde" : null;
  const classes = arr(req.classes).map((c) => text(c.name)?.toLowerCase()).filter((c): c is string => !!c);
  const items = obj(obj(q.rewards).items);
  const reward = (choice: boolean) => (r: Obj) => {
    const item = obj(r.item);
    const itemId = number(item.id);
    const itemName = text(item.name);
    return itemId !== null && itemName ? [{ itemId, name: itemName, choice }] : [];
  };
  return {
    id,
    name,
    side,
    classes: classes.length ? classes : null,
    minLevel: number(req.min_character_level),
    zone: text(obj(q.area).name),
    type: text(obj(q.type).name),
    needs: neededQuests(req.quests) ?? [],
    rewards: [...arr(items.items).flatMap(reward(false)), ...arr(items.choice_of).flatMap(reward(true))],
  };
}

/** Every quest Blizzard lists: about 7,000 pages, a few at a time (Blizzard allows 100 requests a second). */
export async function loadBlizzardQuests(client: Pick<BlizzardStaticClient, "get">, parallel = 12): Promise<BlizzardQuest[]> {
  const ids = new Set<number>();
  const pages: string[] = [];
  for (const [path, key] of [["area", "areas"], ["category", "categories"], ["type", "types"]] as const) {
    const index = obj(await client.get(`/data/wow/quest/${path}/index`));
    for (const e of arr(index[key])) if (number(e.id) !== null) pages.push(`/data/wow/quest/${path}/${e.id as number}`);
  }
  for (const page of await inParallel(pages, parallel, (p) => client.get(p))) for (const q of arr(obj(page).quests)) if (number(q.id) !== null) ids.add(q.id as number);
  let answered = 0;
  const out = await inParallel([...ids], parallel, async (id) => {
    const body = await client.get(`/data/wow/quest/${id}`);
    if (body) answered++;
    return parseBlizzardQuest(body);
  });
  // A mostly empty answer is a broken one.
  if (!ids.size || answered < ids.size * 0.9) throw new Error(`Blizzard answered only ${answered} of ${ids.size} quests`);
  return out.filter((q): q is BlizzardQuest => q !== null);
}

export interface QuestSource {
  /** QuestieDB and zone names. */
  community(): Promise<{ questie: QuestieTables; areas: Map<number, string> }>;
  /** Blizzard's quest pages; empty without a Blizzard client. */
  blizzard(): Promise<BlizzardQuest[]>;
}

const nextTick = () => new Promise<void>((r) => setImmediate(r));

export class LiveQuestSource implements QuestSource {
  constructor(
    private readonly client: Pick<BlizzardStaticClient, "get"> | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async text(url: string): Promise<string> {
    const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`${new URL(url).hostname} returned ${res.status} for ${new URL(url).pathname}`);
    return res.text();
  }

  async community() {
    const paths = [QUESTIE_ZONES, ...QUESTIE_FILES.map((f) => f.path)];
    const [areas, texts] = await Promise.all([this.text(WAGO_AREAS_CSV), inParallel(paths, 4, (p) => this.text(QUESTIE_URL + p))]);
    const questie = await joinQuestie(new Map(paths.map((p, i) => [p, texts[i]!])), nextTick);
    return { questie, areas: parseAreas(areas) };
  }

  async blizzard() {
    return this.client ? loadBlizzardQuests(this.client) : [];
  }
}
