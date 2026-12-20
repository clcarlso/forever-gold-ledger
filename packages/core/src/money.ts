/**
 * All currency is stored and computed as integer copper.
 * 100 copper = 1 silver, 10,000 copper = 1 gold.
 */
export const COPPER_PER_SILVER = 100;
export const COPPER_PER_GOLD = 10_000;

export type Copper = number;

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

export function assertCopper(value: number, label = "amount"): Copper {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`${label} must be a whole number of copper (got ${value})`);
  }
  return value;
}

const UNIT_FACTOR: Record<string, bigint> = { g: 10_000n, s: 100n, c: 1n };

/**
 * Parse friendly currency input such as "1g 20s", "74s40c", "1.5g", "140c" or "140".
 * A bare number with no unit is copper. Decimals are allowed only when the result
 * is a whole number of copper ("1.5g" = 15000c, "0.5c" is rejected).
 */
export function parseMoney(input: string): Copper {
  const raw = input.trim().toLowerCase().replace(/,/g, "");
  if (raw.length === 0) throw new MoneyError("empty amount");
  if (/^\d+$/.test(raw)) return assertCopper(Number(raw), "amount");

  const compact = raw.replace(/\s+/g, "");
  const re = /(\d+(?:\.\d+)?)([gsc])/g;
  let total = 0n;
  let consumed = 0;
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = re.exec(compact)) !== null) {
    if (match.index !== consumed) break;
    consumed = match.index + match[0].length;
    const [, num, unit] = match as unknown as [string, string, string];
    if (seen.has(unit)) throw new MoneyError(`"${input}" repeats the ${unit} unit`);
    seen.add(unit);
    const [whole, frac = ""] = num.split(".") as [string, string?];
    const factor = UNIT_FACTOR[unit]!;
    const scale = 10n ** BigInt(frac.length);
    const numerator = (BigInt(whole) * scale + BigInt(frac || "0")) * factor;
    if (numerator % scale !== 0n) {
      throw new MoneyError(`"${input}" is not a whole number of copper`);
    }
    total += numerator / scale;
  }
  if (consumed !== compact.length || seen.size === 0) {
    throw new MoneyError(`Could not read "${input}" as an amount. Try 1g 20s 5c, 74s40c or 140c.`);
  }
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new MoneyError("amount is too large");
  return Number(total);
}

/** Format copper as "1g 20s 5c"; zero parts are omitted, zero is "0c". */
export function formatMoney(copper: Copper): string {
  assertCopper(copper);
  if (copper === 0) return "0c";
  const sign = copper < 0 ? "-" : "";
  let rest = Math.abs(copper);
  const g = Math.floor(rest / COPPER_PER_GOLD);
  rest -= g * COPPER_PER_GOLD;
  const s = Math.floor(rest / COPPER_PER_SILVER);
  const c = rest - s * COPPER_PER_SILVER;
  const parts: string[] = [];
  if (g) parts.push(`${g}g`);
  if (s) parts.push(`${s}s`);
  if (c) parts.push(`${c}c`);
  return sign + parts.join(" ");
}

/** floor(a * b / d) computed exactly with BigInt. d must be positive. */
export function mulDivFloor(a: number, b: number, d: number): number {
  if (d <= 0) throw new MoneyError("divisor must be positive");
  const n = BigInt(a) * BigInt(b);
  const D = BigInt(d);
  let q = n / D;
  if (n % D !== 0n && n < 0n) q -= 1n;
  return Number(q);
}

/** ceil(a * b / d) computed exactly with BigInt. d must be positive. */
export function mulDivCeil(a: number, b: number, d: number): number {
  return -mulDivFloor(-a, b, d) || 0;
}

export function gold(n: number): Copper {
  return assertCopper(Math.round(n * COPPER_PER_GOLD));
}
