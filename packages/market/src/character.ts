import { parseSheet, type CharacterSheet } from "./character-sheet";
import { ProviderError } from "./types";

/**
 * Character profiles from the Blizzard Profile API on WoW: Forever.
 *
 * Checked 2026-12-20 with an app (client-credentials) token, no player login:
 * Forever characters have a first name and a surname, and the route has no
 * realm: /profile/wow/character/{first}-{surname}?namespace=profile-forever-us
 * (e.g. aria-stonefield). /professions lists each profession with skill points
 * and known_recipes, whose ids are the catalog's recipe ids. Gold is not public.
 */
export interface CharacterSnapshot {
  slug: string;
  name: string;
  surname: string | null;
  level: number;
  className: string;
  race: string | null;
  faction: "horde" | "alliance" | null;
  /** Lower-case ruleset name: "normal", "pvp", ... */
  ruleset: string | null;
  /** Profession key (as in recipes: "mining", "first-aid") to skill points. */
  professions: Record<string, number>;
  knownRecipeIds: number[];
}

export interface CharacterSource {
  fetchCharacter(slug: string): Promise<CharacterSnapshot>;
  /** Gear, talents, reputations and quests for /character. */
  fetchSheet?(slug: string): Promise<CharacterSheet>;
}

/** "Aria Stonefield", "aria-stonefield" or "ARIA stonefield" → "aria-stonefield". */
export function characterSlug(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .split(/[\s-]+/)
    .filter(Boolean)
    .join("-");
}

/** Profession name as Blizzard writes it ("First Aid") to the catalog's key ("first-aid"). */
export const professionKey = (name: string): string => name.trim().toLowerCase().replace(/\s+/g, "-");

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Turn the profile summary and /professions answers into a snapshot. */
export function parseCharacter(slug: string, summary: unknown, professions: unknown): CharacterSnapshot {
  const s = obj(summary);
  const name = str(s.name);
  if (!name) throw new ProviderError("The character profile has no name", "blizzard", false);
  const factionType = str(obj(s.faction).type)?.toLowerCase();
  const skills: Record<string, number> = {};
  const known = new Set<number>();
  const p = obj(professions);
  for (const entry of [...arr(p.primaries), ...arr(p.secondaries)].map(obj)) {
    const profName = str(obj(entry.profession).name);
    if (!profName) continue;
    let best = 0;
    for (const tier of arr(entry.tiers).map(obj)) {
      best = Math.max(best, num(tier.skill_points) ?? 0);
      for (const r of arr(tier.known_recipes).map(obj)) {
        const id = num(r.id);
        if (id !== null && id > 0) known.add(id);
      }
    }
    skills[professionKey(profName)] = best;
  }
  return {
    slug,
    name,
    surname: str(s.surname),
    level: num(s.level) ?? 1,
    className: (str(obj(s.character_class).name) ?? "unknown").toLowerCase(),
    race: str(obj(s.race).name),
    faction: factionType === "horde" || factionType === "alliance" ? factionType : null,
    ruleset: str(obj(s.ruleset).name)?.toLowerCase() ?? null,
    professions: skills,
    knownRecipeIds: [...known].sort((a, b) => a - b),
  };
}

export interface BlizzardProfileConfig {
  clientId: string;
  clientSecret: string;
  apiHost: string;
  oauthUrl: string;
  /** Profile namespace, e.g. profile-forever-us. */
  namespace: string;
  locale: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

/** Reads public character profiles with the app's own token (client credentials). */
const SHEET_CACHE_MS = 3 * 60_000;

export class BlizzardProfileClient implements CharacterSource {
  private readonly sheets = new Map<string, { at: number; sheet: Promise<CharacterSheet> }>();
  private token: { value: string; expiresAt: number } | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(private readonly cfg: BlizzardProfileConfig) {
    this.fetchImpl = cfg.fetch ?? fetch;
    this.now = cfg.now ?? (() => new Date());
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > this.now().getTime() + 60_000) return this.token.value;
    const res = await this.fetchImpl(this.cfg.oauthUrl, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    if (!res.ok) throw new ProviderError(`Battle.net token request failed (${res.status})`, "blizzard", res.status >= 500);
    const body = obj(await res.json());
    const value = str(body.access_token);
    if (!value) throw new ProviderError("Battle.net token response had no token", "blizzard", false);
    this.token = { value, expiresAt: this.now().getTime() + (num(body.expires_in) ?? 3600) * 1000 };
    return value;
  }

  private async get(path: string): Promise<unknown> {
    const url = new URL(path, this.cfg.apiHost);
    url.searchParams.set("namespace", this.cfg.namespace);
    url.searchParams.set("locale", this.cfg.locale);
    const res = await this.fetchImpl(url.toString(), { headers: { authorization: `Bearer ${await this.accessToken()}` } });
    if (res.status === 404) throw new CharacterNotFoundError(path);
    if (!res.ok) throw new ProviderError(`Battle.net returned ${res.status}`, "blizzard", res.status === 429 || res.status >= 500);
    return res.json();
  }

  async fetchCharacter(input: string): Promise<CharacterSnapshot> {
    const slug = characterSlug(input);
    if (!slug) throw new CharacterNotFoundError("");
    const base = `/profile/wow/character/${encodeURIComponent(slug)}`;
    const summary = await this.get(base);
    // A character with no professions answers /professions with 404.
    const professions = await this.get(`${base}/professions`).catch((err) => {
      if (err instanceof CharacterNotFoundError) return {};
      throw err;
    });
    return parseCharacter(slug, summary, professions);
  }

  /** Pages change only when the player logs out, so an answer is reused for a few minutes. */
  async fetchSheet(input: string): Promise<CharacterSheet> {
    const slug = characterSlug(input);
    if (!slug) throw new CharacterNotFoundError("");
    const now = this.now().getTime();
    const hit = this.sheets.get(slug);
    if (hit && now - hit.at < SHEET_CACHE_MS) return hit.sheet;
    const sheet = this.loadSheet(slug);
    if (this.sheets.size >= 200) this.sheets.delete(this.sheets.keys().next().value!);
    this.sheets.set(slug, { at: now, sheet });
    // A failure is not kept.
    sheet.catch(() => this.sheets.delete(slug));
    return sheet;
  }

  private async loadSheet(slug: string): Promise<CharacterSheet> {
    const base = `/profile/wow/character/${encodeURIComponent(slug)}`;
    const summary = await this.get(base);
    // A page with nothing on it answers 404; any other failure is a real one.
    const page = (path: string) =>
      this.get(`${base}/${path}`).catch((err) => {
        if (err instanceof CharacterNotFoundError) return {};
        throw err;
      });
    const [equipment, statistics, specializations, professions, reputations, quests, completed, media] = await Promise.all(
      ["equipment", "statistics", "specializations", "professions", "reputations", "quests", "quests/completed", "character-media"].map(page),
    );
    return parseSheet(slug, { summary, equipment, statistics, specializations, professions, reputations, quests, completed, media });
  }
}

export class CharacterNotFoundError extends Error {
  constructor(path: string) {
    super(`No WoW: Forever character found${path ? ` at ${path}` : ""}. Use first name and surname, e.g. "Aria Stonefield".`);
    this.name = "CharacterNotFoundError";
  }
}
