import { inParallel } from "./blizzard-static";

/**
 * A class's three talent trees as the game draws them: every talent with its
 * place, icon and how many points it takes. From Blizzard's talent-tree pages,
 * which have Forever's own trees (checked 2027-01-01: 9 classes, 27 trees).
 */
export interface TalentNode {
  /** Talent id, the same one a character's page uses. */
  id: number;
  name: string;
  /** 0 at the top. */
  row: number;
  /** 0 to 3, left to right. */
  col: number;
  maxRank: number;
  icon: string | null;
  /** Talents that need this one first. */
  unlocks: number[];
}

export interface ClassTalentTree {
  /** Specialization id. */
  id: number;
  name: string;
  nodes: TalentNode[];
}

export interface TalentSource {
  /** The trees left to right, or an empty list for a class Blizzard has no trees for. */
  trees(className: string): Promise<ClassTalentTree[]>;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** All three trees share one sheet: columns 1–4, 7–10 and 14–17. */
const FIRST_COL = [1, 7, 14];

/** One tree page, with its place on the sheet and the spell of each talent (for its icon). */
export function parseTalentTree(page: unknown): { order: number; tree: ClassTalentTree; spells: Map<number, number> } | null {
  const p = obj(page);
  const spec = obj(p.playable_specialization);
  const raw = arr(p.spec_talent_nodes).flatMap((n) => {
    const tip = obj(arr(n.ranks)[0]?.tooltip);
    const talent = obj(tip.talent);
    const id = num(talent.id);
    const row = num(n.display_row);
    const col = num(n.display_col);
    const node = num(n.id);
    if (id === null || row === null || col === null || node === null) return [];
    const spell = obj(obj(tip.spell_tooltip).spell);
    return [{ node, id, row, col, name: str(talent.name) ?? str(spell.name) ?? "Talent", maxRank: Math.max(1, arr(n.ranks).length), spell: num(spell.id), unlocks: Array.isArray(n.unlocks) ? n.unlocks : [] }];
  });
  const id = num(spec.id);
  if (id === null || !raw.length) return null;
  const left = Math.min(...raw.map((n) => n.col));
  const order = FIRST_COL.reduce((best, c, i) => (c <= left ? i : best), 0);
  const top = Math.min(...raw.map((n) => n.row));
  const talentOf = new Map<unknown, number>(raw.map((n) => [n.node, n.id]));
  return {
    order,
    tree: {
      id,
      name: str(p.name) ?? str(spec.name) ?? "Talents",
      nodes: raw.map((n) => ({ id: n.id, name: n.name, row: n.row - top, col: n.col - FIRST_COL[order]!, maxRank: n.maxRank, icon: null, unlocks: n.unlocks.flatMap((u) => talentOf.get(u) ?? []) })),
    },
    spells: new Map(raw.flatMap((n) => (n.spell === null ? [] : [[n.id, n.spell] as const]))),
  };
}

/** Trees change only with a game patch. */
const KEEP_MS = 24 * 60 * 60_000;

export class BlizzardTalents implements TalentSource {
  private readonly cache = new Map<string, { at: number; trees: Promise<ClassTalentTree[]> }>();

  /** `client.get` answers null for a page Blizzard doesn't have. */
  constructor(
    private readonly client: { get(path: string): Promise<unknown> },
    private readonly now: () => Date = () => new Date(),
  ) {}

  trees(className: string): Promise<ClassTalentTree[]> {
    const key = className.toLowerCase();
    const at = this.now().getTime();
    const hit = this.cache.get(key);
    if (hit && at - hit.at < KEEP_MS) return hit.trees;
    const trees = this.load(key);
    this.cache.set(key, { at, trees });
    trees.then(
      (t) => t.length || this.cache.delete(key),
      () => this.cache.delete(key),
    );
    return trees;
  }

  private async load(className: string): Promise<ClassTalentTree[]> {
    const index = obj(await this.client.get("/data/wow/talent-tree/index"));
    const href = (e: Obj) => str(obj(e.key).href) ?? "";
    const mine = arr(index.class_talent_trees).find((t) => str(t.name)?.toLowerCase() === className);
    const treeId = mine && /\/talent-tree\/(\d+)/.exec(href(mine))?.[1];
    if (!treeId) return [];
    const paths = arr(index.spec_talent_trees).flatMap((t) => new RegExp(`/data/wow/talent-tree/${treeId}/playable-specialization/\\d+`).exec(href(t))?.[0] ?? []);
    const pages = (await inParallel(paths, 3, (path) => this.client.get(path))).flatMap((p) => parseTalentTree(p) ?? []);
    pages.sort((a, b) => a.order - b.order);
    const wanted = pages.flatMap((p) => p.tree.nodes.map((node) => ({ node, spell: p.spells.get(node.id) })));
    await inParallel(wanted, 20, async ({ node, spell }) => {
      if (spell === undefined) return;
      // A missing icon leaves a letter in its place; it is no reason to drop the trees.
      const media = obj(await this.client.get(`/data/wow/media/spell/${spell}`).catch(() => null));
      node.icon = arr(media.assets).map((a) => (a.key === "icon" ? str(a.value) : null)).find(Boolean) ?? null;
    });
    return pages.map((p) => p.tree);
  }
}
