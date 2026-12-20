import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { importBatches, type Db } from "@fgl/db";
import { LedgerError, isUniqueViolation } from "./errors";
import type { Ledger, OpMeta } from "./ledger";

export const EXPORT_FORMAT = "forever-gold-ledger/v1";

const copperInt = z.number().int();
const posInt = z.number().int().positive();

const txSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("buy"), input: z.object({ itemId: posInt, quantity: posInt, unitPrice: copperInt.nonnegative() }) }),
  z.object({ kind: z.literal("craft"), input: z.object({ recipeId: posInt, crafts: posInt, outputQuantity: posInt.optional() }) }),
  z.object({ kind: z.literal("list"), input: z.object({ itemId: posInt, quantity: posInt, unitPrice: copperInt.nonnegative(), deposit: copperInt.nonnegative().optional() }) }),
  z.object({ kind: z.literal("unlist"), input: z.object({ listingRef: z.string(), reason: z.enum(["cancelled", "expired"]) }) }),
  z.object({
    kind: z.literal("sell"),
    input: z.object({ itemId: posInt, quantity: posInt, unitPrice: copperInt.nonnegative(), fee: copperInt.nonnegative().optional(), listingRef: z.string().optional() }),
  }),
  z.object({ kind: z.literal("adjust"), input: z.object({ amount: copperInt, reason: z.string() }) }),
  z.object({ kind: z.literal("reversal"), input: z.object({ reversesInteractionId: z.string() }) }),
]);

export const exportSchema = z.object({
  format: z.literal(EXPORT_FORMAT),
  exportedAt: z.string(),
  openingCash: copperInt.nonnegative(),
  preferences: z.record(z.string(), z.unknown()),
  character: z.object({
    name: z.string(),
    level: z.number().int(),
    className: z.string(),
    professions: z.record(z.string(), z.number().int()),
    knownRecipeIds: z.array(z.number().int()),
  }),
  transactions: z.array(
    z.intersection(
      txSchema,
      z.object({ interactionId: z.string().min(1), occurredAt: z.string(), source: z.string(), notes: z.string().nullable().optional() }),
    ),
  ),
});
export type LedgerExport = z.infer<typeof exportSchema>;

/** Export a user's profile and full transaction log (replayable; no secrets). */
export async function exportLedger(ledger: Ledger, userId: number): Promise<LedgerExport> {
  const { preferences, character } = await ledger.profile(userId);
  const account = await ledger.account(userId);
  const txs = await ledger.allTransactions(userId);
  // Listings are referenced by the interaction that created them, so ids stay portable.
  const listingRef = new Map<number, string>();
  for (const t of txs) {
    for (const l of t.effects.listings) if (l.created) listingRef.set(l.listingId, t.interactionId);
  }
  const { userId: _u, updatedAt: _t, ...prefs } = preferences;
  return {
    format: EXPORT_FORMAT,
    exportedAt: new Date().toISOString(),
    openingCash: account.openingCashCopper,
    preferences: prefs,
    character: { name: character.name, level: character.level, className: character.className, professions: character.professions, knownRecipeIds: character.knownRecipeIds },
    transactions: txs.map((t) => {
      const base = { interactionId: t.interactionId, occurredAt: t.occurredAt.toISOString(), source: t.source, notes: t.notes };
      const input = { ...t.input } as Record<string, unknown>;
      if (t.kind === "unlist" || t.kind === "sell") {
        const id = input.listingId as number | undefined;
        delete input.listingId;
        if (id !== undefined) input.listingRef = listingRef.get(id) ?? String(id);
      }
      return { ...base, kind: t.kind, input } as LedgerExport["transactions"][number];
    }),
  };
}

const PORTABLE_PREFERENCES = [
  "timezone",
  "reserveBps",
  "positionCapBps",
  "craftBudgetCopper",
  "targetRoiBps",
  "expenseAllowanceBps",
  "ahCutBps",
  "demandShareBps",
] as const;

export function hashExport(data: unknown): string {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

/**
 * Validate and import an export once. Only allowed into a ledger with no
 * transactions of its own; the same file imported again is a no-op.
 * Every transaction is replayed through the normal ledger rules.
 */
export async function importLedger(
  db: Db,
  ledger: Ledger,
  userId: number,
  raw: unknown,
): Promise<{ status: "imported" | "already-imported"; transactions: number }> {
  const parsed = exportSchema.safeParse(raw);
  if (!parsed.success) throw new LedgerError("import_rejected", `Import file is not valid: ${parsed.error.issues[0]?.message ?? "unknown"}`);
  const data = parsed.data;
  const hash = hashExport(data.transactions);
  const [done] = await db
    .select()
    .from(importBatches)
    .where(and(eq(importBatches.userId, userId), eq(importBatches.contentHash, hash)));
  if (done) return { status: "already-imported", transactions: done.transactionCount };
  if ((await ledger.countUserTransactions(userId, "import")) > 0) {
    throw new LedgerError("import_rejected", "Import is only allowed into an empty ledger. Export and reset first.");
  }
  const account = await ledger.account(userId);
  const prefix = `import:${hash.slice(0, 12)}:`;
  // Opening cash difference is recorded as an adjustment, so the log stays complete.
  if (data.openingCash !== account.openingCashCopper) {
    await ledger.adjustCash(userId, { amount: data.openingCash - account.openingCashCopper, reason: "opening cash from import" }, { interactionId: `${prefix}opening`, source: "import" });
  }
  await ledger.updateCharacter(userId, data.character);
  const prefPatch: Record<string, unknown> = {};
  for (const key of PORTABLE_PREFERENCES) {
    const v = data.preferences[key];
    if (typeof v === "number" || typeof v === "string") prefPatch[key] = v;
  }
  if (Object.keys(prefPatch).length) await ledger.updatePreferences(userId, prefPatch);
  const listingIds = new Map<string, number>();
  const txIds = new Map<string, number>();
  for (const t of data.transactions) {
    const meta: OpMeta = { interactionId: prefix + t.interactionId, source: "import", occurredAt: new Date(t.occurredAt), notes: t.notes ?? undefined };
    const resolveListing = (ref: string | undefined) => {
      if (ref === undefined) return undefined;
      const id = listingIds.get(ref);
      if (id === undefined) throw new LedgerError("import_rejected", `Import references unknown listing ${ref}`);
      return id;
    };
    let result;
    switch (t.kind) {
      case "buy":
        result = await ledger.buy(userId, t.input, meta);
        break;
      case "craft":
        result = await ledger.craft(userId, t.input, meta);
        break;
      case "list":
        result = await ledger.list(userId, t.input, meta);
        listingIds.set(t.interactionId, result.transaction.effects.listings[0]!.listingId);
        break;
      case "unlist":
        result = await ledger.unlist(userId, { listingId: resolveListing(t.input.listingRef)!, reason: t.input.reason }, meta);
        break;
      case "sell": {
        const { listingRef, ...rest } = t.input;
        result = await ledger.sell(userId, { ...rest, listingId: resolveListing(listingRef) }, meta);
        break;
      }
      case "adjust":
        result = await ledger.adjustCash(userId, t.input, meta);
        break;
      case "reversal": {
        const target = txIds.get(t.input.reversesInteractionId);
        if (target === undefined) throw new LedgerError("import_rejected", `Reversal of unknown transaction ${t.input.reversesInteractionId}`);
        result = await ledger.undo(userId, { transactionId: target }, meta);
        break;
      }
    }
    txIds.set(t.interactionId, result.transaction.id);
  }
  try {
    await db.insert(importBatches).values({ userId, contentHash: hash, transactionCount: data.transactions.length });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
  return { status: "imported", transactions: data.transactions.length };
}
