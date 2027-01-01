import type { QuestData, QuestLinks, Side } from "./quest-data";

/** Who is asking: quests of the other faction or another class are left out. */
export interface QuestViewer {
  side: Side | null;
  /** Lower-case class name. */
  className: string | null;
}

export interface ChainStep {
  quest: QuestData;
  /** The quest's links as this viewer sees them. */
  links: QuestLinks;
  where: "before" | "this" | "after";
  /** Only points to the next quest: it can be skipped. */
  optional: boolean;
  /** Other quests that open the next one just as well. */
  or: QuestData[];
  /** Nothing has to be done before it: one of the places the chain begins. */
  first: boolean;
}

export interface QuestChain {
  steps: ChainStep[];
  /** The chain is longer than what was followed. */
  cut: boolean;
}

/** All quests in memory, with the links that point back at each one. */
export class QuestBook {
  private readonly leadIn = new Map<number, number[]>();
  private readonly nextFrom = new Map<number, number[]>();
  private readonly neededBy = new Map<number, number[]>();

  constructor(readonly quests: ReadonlyMap<number, QuestData>) {
    const add = (m: Map<number, number[]>, k: number, v: number) => {
      const l = m.get(k);
      if (!l) m.set(k, [v]);
      else if (!l.includes(v)) l.push(v);
    };
    for (const q of quests.values()) {
      if (q.leadsTo) add(this.leadIn, q.leadsTo, q.id);
      for (const l of [q, q.bySide?.horde, q.bySide?.alliance]) {
        if (!l) continue;
        if (l.next) add(this.nextFrom, l.next, q.id);
        for (const n of [...(l.needsAll ?? []), ...(l.needsAny ?? [])]) add(this.neededBy, n, q.id);
      }
    }
  }

  get(id: number): QuestData | undefined {
    return this.quests.get(id);
  }

  links(q: QuestData, side: Side | null): QuestLinks {
    const own = side ? q.bySide?.[side] : undefined;
    return { starts: q.starts, ends: q.ends, needsAll: q.needsAll, needsAny: q.needsAny, next: q.next, ...own };
  }

  private open(ids: readonly number[] | undefined, v: QuestViewer): QuestData[] {
    return (ids ?? []).flatMap((id) => {
      const q = this.quests.get(id);
      if (!q) return [];
      if (v.side && q.side && q.side !== v.side) return [];
      if (v.className && q.classes && !q.classes.includes(v.className)) return [];
      return [q];
    });
  }

  /**
   * The whole chain a quest belongs to, in the order you do it: everything that
   * has to come before it, the quest itself, then what follows. Where any one of
   * several quests opens the next, the first is followed (one already done, if
   * `done` is given) and the rest are named as alternatives.
   */
  chain(id: number, viewer: QuestViewer, done: ReadonlySet<number> = new Set(), max = 40): QuestChain {
    const target = this.quests.get(id);
    if (!target) return { steps: [], cut: false };
    // A quest of the other faction is shown as that faction sees it.
    const v: QuestViewer = { side: target.side ?? viewer.side, className: target.classes && viewer.className && !target.classes.includes(viewer.className) ? null : viewer.className };
    const steps: ChainStep[] = [];
    const seen = new Set<number>();
    let cut = false;

    const before = (q: QuestData, where: ChainStep["where"], optional: boolean, or: QuestData[]): void => {
      if (seen.has(q.id)) return;
      if (seen.size >= max) {
        cut = true;
        return;
      }
      seen.add(q.id);
      const links = this.links(q, v.side);
      let first = true;
      const follow = (p: QuestData, skippable: boolean, others: QuestData[]) => {
        first = false;
        before(p, "before", skippable, others);
      };
      for (const p of this.open(links.needsAll, v)) follow(p, false, []);
      const any = this.open(links.needsAny, v);
      const hints = this.open(this.leadIn.get(q.id), v);
      if (any.length) {
        const pick = any.find((p) => done.has(p.id)) ?? any.find((p) => seen.has(p.id)) ?? any[0]!;
        follow(pick, false, any.filter((p) => p !== pick));
      } else if (!links.needsAll.length) {
        // No stated requirement: the quest that hands over to this one comes first.
        const from = this.open(this.nextFrom.get(q.id), v).filter((p) => !hints.includes(p));
        const pick = from.find((p) => done.has(p.id)) ?? from[0];
        if (pick) follow(pick, false, from.filter((p) => p !== pick));
      }
      if (hints.length) {
        const pick = hints.find((p) => done.has(p.id)) ?? hints[0]!;
        follow(pick, true, hints.filter((p) => p !== pick));
      }
      steps.push({ quest: q, links, where, optional, or, first });
    };
    before(target, "this", false, []);

    // Then onwards, as long as there is one clear next quest.
    let at = target;
    for (let n = 0; n < max; n++) {
      const links = this.links(at, v.side);
      const named = this.open(links.next ? [links.next] : [], v);
      const needs = named.length ? [] : this.open(this.neededBy.get(at.id), v);
      const next = named[0] ?? (needs.length === 1 ? needs[0] : undefined);
      if (!next || seen.has(next.id)) break;
      if (seen.size >= max) {
        cut = true;
        break;
      }
      seen.add(next.id);
      steps.push({ quest: next, links: this.links(next, v.side), where: "after", optional: false, or: [], first: false });
      at = next;
    }
    return { steps, cut };
  }
}
