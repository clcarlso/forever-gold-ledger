/**
 * Reads data out of Lua source files without running them. It understands
 * literals (numbers, strings, tables, nil, true, false), named constants such as
 * zoneIDs.DUROTAR, and sums of those. Anything else (function calls, lookups)
 * becomes LUA_UNKNOWN, so the caller can skip that value.
 */
export const LUA_UNKNOWN = Symbol("unknown Lua value");

export type LuaValue = number | string | boolean | null | typeof LUA_UNKNOWN | LuaTable;

export interface LuaTable {
  /** Positional values: list[0] is Lua's [1]. */
  list: LuaValue[];
  /** Keyed values ([5] = …, name = …, [questKeys.x] = …). */
  keys: Map<number | string, LuaValue>;
}

/** Value of a dotted name ("zoneIDs.DUROTAR"); undefined = not known. */
export type LuaNames = (name: string) => number | string | undefined;

export const isTable = (v: LuaValue | undefined): v is LuaTable => typeof v === "object" && v !== null;

/** t[i] as Lua sees it, whether it was written by position or as [i] = …. */
export function luaAt(t: LuaTable, i: number): LuaValue {
  return t.keys.get(i) ?? t.list[i - 1] ?? null;
}

/** All entries of a table, positional ones numbered from 1. */
export function* luaEntries(t: LuaTable): Generator<[number | string, LuaValue]> {
  for (let i = 0; i < t.list.length; i++) yield [i + 1, t.list[i]!];
  yield* t.keys;
}

/** The whole numbers of a list; anything else in it is left out. */
export function luaIds(v: LuaValue | undefined): number[] {
  if (!isTable(v)) return [];
  const out: number[] = [];
  for (const [, x] of luaEntries(v)) if (typeof x === "number" && Number.isSafeInteger(x)) out.push(x);
  return out;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", '"': '"', "'": "'", "\n": "\n" };
const NAME = /[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*/y;
const NUMBER = /0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

class Reader {
  constructor(
    private readonly s: string,
    public i: number,
    private readonly names: LuaNames,
  ) {}

  private space(): void {
    const s = this.s;
    for (;;) {
      const c = s.charCodeAt(this.i);
      if (c === 32 || c === 10 || c === 13 || c === 9) this.i++;
      else if (c === 45 && s.charCodeAt(this.i + 1) === 45) {
        if (s.startsWith("[[", this.i + 2)) {
          const end = s.indexOf("]]", this.i);
          this.i = end < 0 ? s.length : end + 2;
        } else {
          const end = s.indexOf("\n", this.i);
          this.i = end < 0 ? s.length : end + 1;
        }
      } else return;
    }
  }

  private match(re: RegExp): string | null {
    re.lastIndex = this.i;
    const m = re.exec(this.s);
    if (!m) return null;
    this.i += m[0].length;
    return m[0];
  }

  private string(): string {
    const s = this.s;
    const q = s[this.i]!;
    let out = "";
    let from = ++this.i;
    for (;;) {
      const c = s[this.i];
      if (c === undefined) throw new Error("Lua string has no end");
      if (c === q) break;
      if (c === "\\") {
        out += s.slice(from, this.i);
        const digits = /^\d{1,3}/.exec(s.slice(this.i + 1, this.i + 4))?.[0];
        if (digits) {
          out += String.fromCharCode(Number(digits));
          this.i += 1 + digits.length;
        } else {
          const e = s[this.i + 1] ?? "";
          out += ESCAPES[e] ?? e;
          this.i += 2;
        }
        from = this.i;
      } else this.i++;
    }
    out += s.slice(from, this.i);
    this.i++;
    return out;
  }

  /** Skip the rest of an expression this reader doesn't know, up to the next , ; or closing bracket. */
  private skip(): void {
    let depth = 0;
    while (this.i < this.s.length) {
      this.space();
      const c = this.s[this.i];
      if (c === undefined) return;
      if (c === '"' || c === "'") {
        this.string();
        continue;
      }
      if (c === "(" || c === "{" || c === "[") depth++;
      else if (c === ")" || c === "}" || c === "]") {
        if (!depth) return;
        depth--;
      } else if (!depth && (c === "," || c === ";")) return;
      this.i++;
    }
  }

  private atom(): LuaValue {
    this.space();
    const s = this.s;
    const c = s[this.i];
    if (c === "{") return this.table();
    if (c === '"' || c === "'") return this.string();
    if (c === "[" && s[this.i + 1] === "[") {
      const end = s.indexOf("]]", this.i);
      if (end < 0) throw new Error("Lua string has no end");
      const v = s.slice(this.i + 2, end);
      this.i = end + 2;
      return v;
    }
    if (c === "-") {
      this.i++;
      const v = this.atom();
      return typeof v === "number" ? -v : LUA_UNKNOWN;
    }
    const n = this.match(NUMBER);
    if (n !== null) return Number(n);
    const name = this.match(NAME);
    if (name === null) return LUA_UNKNOWN;
    if (name === "nil") return null;
    if (name === "true") return true;
    if (name === "false") return false;
    return this.names(name) ?? LUA_UNKNOWN;
  }

  value(): LuaValue {
    let v = this.atom();
    for (;;) {
      this.space();
      const c = this.s[this.i];
      if (c === undefined || c === "," || c === ";" || c === "}" || c === "]" || c === ")") return v;
      if (c === "+" && typeof v === "number") {
        this.i++;
        const next = this.atom();
        v = typeof next === "number" ? v + next : LUA_UNKNOWN;
        continue;
      }
      this.skip();
      return LUA_UNKNOWN;
    }
  }

  table(): LuaTable {
    const t: LuaTable = { list: [], keys: new Map() };
    this.i++; // {
    for (;;) {
      this.space();
      const c = this.s[this.i];
      if (c === undefined) throw new Error("Lua table has no end");
      if (c === "}") {
        this.i++;
        return t;
      }
      if (c === "," || c === ";") {
        this.i++;
        continue;
      }
      if (c === "[" && this.s[this.i + 1] !== "[") {
        this.i++;
        const key = this.value();
        this.space();
        if (this.s[this.i] !== "]") throw new Error(`Lua key has no end at ${this.i}`);
        this.i++;
        this.space();
        this.i++; // =
        const v = this.value();
        if (typeof key === "number" || typeof key === "string") t.keys.set(key, v);
        continue;
      }
      const at = this.i;
      const name = this.match(NAME);
      if (name !== null && !name.includes(".")) {
        this.space();
        if (this.s[this.i] === "=" && this.s[this.i + 1] !== "=") {
          this.i++;
          t.keys.set(name, this.value());
          continue;
        }
      }
      this.i = at;
      const v = this.value();
      if (this.i === at) throw new Error(`Unexpected Lua at ${at}`);
      t.list.push(v);
    }
  }
}

/** The table that starts at the first "{" at or after `from`. */
export function readLuaTable(source: string, from = 0, names: LuaNames = () => undefined): LuaTable {
  const at = source.indexOf("{", from);
  if (at < 0) throw new Error("No Lua table found");
  return new Reader(source, at, names).table();
}
