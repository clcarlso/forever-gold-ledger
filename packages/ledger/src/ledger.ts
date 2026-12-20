import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { assertCopper, localDayKey, mulDivFloor } from "@fgl/core";
import {
  cashAccounts,
  characters,
  inventoryPositions,
  listings,
  recipeMaterials,
  recipes,
  transactions,
  userPreferences,
  users,
  type Db,
  type ItemDelta,
  type ListingChange,
  type TransactionEffects,
  type TransactionKind,
  type Tx,
} from "@fgl/db";
import { ahCut } from "@fgl/engine";
import { isUniqueViolation, LedgerError } from "./errors";

export type TransactionRow = typeof transactions.$inferSelect;
export type ListingRow = typeof listings.$inferSelect;
export type PreferencesRow = typeof userPreferences.$inferSelect;
export type CharacterRow = typeof characters.$inferSelect;
export type UserRow = typeof users.$inferSelect;

export interface OpMeta {
  /** Discord interaction id or another idempotency key. Required. */
  interactionId: string;
  source?: "discord" | "web" | "cli" | "import" | "test";
  occurredAt?: Date;
  notes?: string;
}

export interface OpResult {
  duplicate: boolean;
  transaction: TransactionRow;
}

export interface BuyInput {
  itemId: number;
  quantity: number;
  unitPrice: number;
}
export interface CraftInput {
  recipeId: number;
  crafts: number;
  /** Actual units produced, if different from the recipe's yield × crafts. */
  outputQuantity?: number;
}
export interface ListInput {
  itemId: number;
  quantity: number;
  unitPrice: number;
  deposit?: number;
}
export interface UnlistInput {
  listingId: number;
  reason: "cancelled" | "expired";
}
export interface SellInput {
  itemId: number;
  quantity: number;
  /** Gross price per unit (before the AH cut). */
  unitPrice: number;
  /** Actual AH fee for the whole sale; defaults to the profile's cut (5%). */
  fee?: number;
  listingId?: number;
}
export interface AdjustInput {
  amount: number;
  reason: string;
}

export const DEFAULT_STARTING_BANKROLL = 150_000; // 15g

const emptyEffects = (): TransactionEffects => ({
  cash: 0,
  depositsHeld: 0,
  realizedProceeds: 0,
  realizedCost: 0,
  realizedExpenses: 0,
  items: [],
  listings: [],
});

function positiveInt(n: number, label: string): void {
  if (!Number.isSafeInteger(n) || n <= 0) throw new LedgerError("invalid", `${label} must be a positive whole number`);
}
function nonNegativeCopper(n: number, label: string): void {
  assertCopper(n, label);
  if (n < 0) throw new LedgerError("invalid", `${label} cannot be negative`);
}

/** Cost basis of `qty` units from a position, conserving cost exactly (the last unit takes the remainder). */
export function costForQuantity(position: { quantity: number; totalCostCopper: number }, qty: number): number {
  if (qty > position.quantity) throw new LedgerError("insufficient_stock", "not enough units");
  if (qty === position.quantity) return position.totalCostCopper;
  return mulDivFloor(position.totalCostCopper, qty, position.quantity);
}

/**
 * The personal ledger. Every operation runs in one database transaction,
 * serialized per user by locking the cash account row, and is idempotent on
 * (user, interactionId): replaying a Discord interaction never applies twice.
 */
export class Ledger {
  constructor(private readonly db: Db) {}

  // -------------------------------------------------------------------------
  // Users and profile
  // -------------------------------------------------------------------------

  async ensureUser(
    discordUserId: string,
    opts: { displayName?: string; startingBankroll?: number; character?: Partial<Pick<CharacterRow, "name" | "level" | "className" | "professions" | "knownRecipeIds">> } = {},
  ): Promise<UserRow> {
    const [existing] = await this.db.select().from(users).where(eq(users.discordUserId, discordUserId));
    if (existing) return existing;
    const bankroll = opts.startingBankroll ?? DEFAULT_STARTING_BANKROLL;
    nonNegativeCopper(bankroll, "starting bankroll");
    try {
      return await this.db.transaction(async (tx) => {
        const [user] = await tx.insert(users).values({ discordUserId, displayName: opts.displayName ?? null }).returning();
        await tx.insert(userPreferences).values({ userId: user!.id, startingBankrollCopper: bankroll });
        await tx.insert(cashAccounts).values({ userId: user!.id, openingCashCopper: bankroll, cashCopper: bankroll });
        await tx.insert(characters).values({ userId: user!.id, ...opts.character });
        return user!;
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [row] = await this.db.select().from(users).where(eq(users.discordUserId, discordUserId));
      return row!;
    }
  }

  async getUserByDiscordId(discordUserId: string): Promise<UserRow | undefined> {
    const [row] = await this.db.select().from(users).where(eq(users.discordUserId, discordUserId));
    return row;
  }

  async profile(userId: number, db: Db | Tx = this.db): Promise<{ preferences: PreferencesRow; character: CharacterRow }> {
    const [preferences] = await db.select().from(userPreferences).where(eq(userPreferences.userId, userId));
    const [character] = await db
      .select()
      .from(characters)
      .where(and(eq(characters.userId, userId), eq(characters.active, true)))
      .orderBy(asc(characters.id))
      .limit(1);
    if (!preferences || !character) throw new LedgerError("not_found", "No profile for this user");
    return { preferences, character };
  }

  async updatePreferences(userId: number, patch: Partial<Omit<PreferencesRow, "userId" | "updatedAt">>): Promise<PreferencesRow> {
    const [row] = await this.db
      .update(userPreferences)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(userPreferences.userId, userId))
      .returning();
    if (!row) throw new LedgerError("not_found", "No profile for this user");
    return row;
  }

  /** Characters linked to a Blizzard profile, for the hourly refresh. */
  async linkedCharacters(): Promise<CharacterRow[]> {
    return this.db.select().from(characters).where(isNotNull(characters.blizzardSlug));
  }

  async updateCharacter(
    userId: number,
    patch: Partial<Pick<CharacterRow, "name" | "level" | "className" | "professions" | "knownRecipeIds" | "blizzardSlug" | "race" | "faction" | "ruleset" | "syncedAt">>,
  ): Promise<CharacterRow> {
    const { character } = await this.profile(userId);
    const [row] = await this.db.update(characters).set(patch).where(eq(characters.id, character.id)).returning();
    return row!;
  }

  // -------------------------------------------------------------------------
  // Core mechanics
  // -------------------------------------------------------------------------

  private async findByInteraction(db: Db | Tx, userId: number, interactionId: string): Promise<TransactionRow | undefined> {
    const [row] = await db
      .select()
      .from(transactions)
      .where(and(eq(transactions.userId, userId), eq(transactions.interactionId, interactionId)));
    return row;
  }

  /**
   * Run an operation idempotently. `build` computes effects inside the locked
   * transaction and may create listings; effects are then applied and the
   * transaction row inserted. A duplicate interaction returns the original row.
   */
  private async run(
    userId: number,
    meta: OpMeta,
    build: (tx: Tx) => Promise<{
      kind: TransactionKind;
      effects: TransactionEffects;
      input: Record<string, unknown>;
      fields?: Partial<typeof transactions.$inferInsert>;
      afterInsert?: (tx: Tx, txId: number) => Promise<void>;
    }>,
  ): Promise<OpResult> {
    if (!meta.interactionId) throw new LedgerError("invalid", "interactionId is required");
    const existing = await this.findByInteraction(this.db, userId, meta.interactionId);
    if (existing) return { duplicate: true, transaction: existing };
    try {
      const row = await this.db.transaction(async (tx) => {
        const [account] = await tx.select().from(cashAccounts).where(eq(cashAccounts.userId, userId)).for("update");
        if (!account) throw new LedgerError("not_found", "No ledger account for this user");
        const again = await this.findByInteraction(tx, userId, meta.interactionId);
        if (again) return { row: again, duplicate: true };
        const op = await build(tx);
        await this.applyEffects(tx, userId, account, op.effects, op.kind === "reversal");
        const realizedPnl = op.effects.realizedProceeds - op.effects.realizedCost - op.effects.realizedExpenses;
        const [inserted] = await tx
          .insert(transactions)
          .values({
            userId,
            kind: op.kind,
            cashDeltaCopper: op.effects.cash,
            realizedPnlDeltaCopper: realizedPnl,
            effects: op.effects,
            input: op.input,
            interactionId: meta.interactionId,
            source: meta.source ?? "discord",
            notes: meta.notes ?? null,
            occurredAt: meta.occurredAt ?? new Date(),
            ...op.fields,
          })
          .returning();
        if (op.afterInsert) await op.afterInsert(tx, inserted!.id);
        return { row: inserted!, duplicate: false };
      });
      return { duplicate: row.duplicate, transaction: row.row };
    } catch (err) {
      if (isUniqueViolation(err)) {
        const dup = await this.findByInteraction(this.db, userId, meta.interactionId);
        if (dup) return { duplicate: true, transaction: dup };
      }
      throw err;
    }
  }

  private async applyEffects(
    tx: Tx,
    userId: number,
    account: typeof cashAccounts.$inferSelect,
    e: TransactionEffects,
    isReversal: boolean,
  ): Promise<void> {
    const cash = account.cashCopper + e.cash;
    if (cash < 0) {
      throw new LedgerError(
        "insufficient_cash",
        isReversal
          ? "Undoing this would make your tracked cash negative. Record the cash change first or undo later transactions."
          : `This needs ${-e.cash} copper but the ledger shows ${account.cashCopper} copper of cash. Use /settings cash to sync your wallet if it is out of date.`,
        { cash: account.cashCopper, needed: -e.cash },
      );
    }
    const depositsHeld = account.depositsHeldCopper + e.depositsHeld;
    if (depositsHeld < 0) throw new LedgerError("invariant", "deposits held would go negative");
    await tx
      .update(cashAccounts)
      .set({
        cashCopper: cash,
        depositsHeldCopper: depositsHeld,
        realizedProceedsCopper: account.realizedProceedsCopper + e.realizedProceeds,
        realizedCostCopper: account.realizedCostCopper + e.realizedCost,
        realizedExpensesCopper: account.realizedExpensesCopper + e.realizedExpenses,
        updatedAt: new Date(),
      })
      .where(eq(cashAccounts.userId, userId));

    for (const d of mergeItemDeltas(e.items)) {
      const [pos] = await tx
        .select()
        .from(inventoryPositions)
        .where(and(eq(inventoryPositions.userId, userId), eq(inventoryPositions.itemId, d.itemId)))
        .for("update");
      const quantity = (pos?.quantity ?? 0) + d.quantity;
      const cost = (pos?.totalCostCopper ?? 0) + d.cost;
      if (quantity < 0) throw new LedgerError("insufficient_stock", `Not enough of item ${d.itemId} in stock`, { itemId: d.itemId });
      if (cost < 0 || (quantity === 0 && cost !== 0)) {
        throw new LedgerError("invariant", `Cost basis for item ${d.itemId} would become inconsistent (${quantity} units, ${cost}c)`);
      }
      if (pos) {
        await tx
          .update(inventoryPositions)
          .set({ quantity, totalCostCopper: cost, updatedAt: new Date() })
          .where(and(eq(inventoryPositions.userId, userId), eq(inventoryPositions.itemId, d.itemId)));
      } else {
        await tx.insert(inventoryPositions).values({ userId, itemId: d.itemId, quantity, totalCostCopper: cost });
      }
    }
  }

  private async position(tx: Tx, userId: number, itemId: number) {
    const [pos] = await tx
      .select()
      .from(inventoryPositions)
      .where(and(eq(inventoryPositions.userId, userId), eq(inventoryPositions.itemId, itemId)));
    return pos ?? { userId, itemId, quantity: 0, totalCostCopper: 0 };
  }

  private async activeListings(tx: Tx | Db, userId: number, itemId?: number): Promise<ListingRow[]> {
    const conds = [eq(listings.userId, userId), eq(listings.status, "active")];
    if (itemId !== undefined) conds.push(eq(listings.itemId, itemId));
    return tx
      .select()
      .from(listings)
      .where(and(...conds))
      .orderBy(asc(listings.id));
  }

  private async listedQuantity(tx: Tx, userId: number, itemId: number): Promise<number> {
    return (await this.activeListings(tx, userId, itemId)).reduce((n, l) => n + l.quantity, 0);
  }

  // -------------------------------------------------------------------------
  // Operations
  // -------------------------------------------------------------------------

  /** LED-02: cash decreases exactly; quantity and weighted-average cost update atomically. */
  async buy(userId: number, input: BuyInput, meta: OpMeta): Promise<OpResult> {
    positiveInt(input.quantity, "quantity");
    nonNegativeCopper(input.unitPrice, "unit price");
    return this.run(userId, meta, async () => {
      const total = input.quantity * input.unitPrice;
      assertCopper(total, "total");
      const effects = emptyEffects();
      effects.cash = -total;
      effects.items.push({ itemId: input.itemId, quantity: input.quantity, cost: total });
      return {
        kind: "buy",
        effects,
        input: { ...input },
        fields: { itemId: input.itemId, quantity: input.quantity, unitPriceCopper: input.unitPrice, grossCopper: total },
      };
    });
  }

  /**
   * LED-03: consume ingredients and move their cost to the output. Insufficient
   * (unlisted) stock blocks the whole craft. Output cost + remaining stock cost
   * equals the pre-craft inventory cost exactly.
   */
  async craft(userId: number, input: CraftInput, meta: OpMeta): Promise<OpResult> {
    positiveInt(input.crafts, "crafts");
    if (input.outputQuantity !== undefined) positiveInt(input.outputQuantity, "output quantity");
    return this.run(userId, meta, async (tx) => {
      const [recipe] = await tx.select().from(recipes).where(eq(recipes.id, input.recipeId));
      if (!recipe) throw new LedgerError("not_found", `Unknown recipe ${input.recipeId}`);
      const mats = await tx.select().from(recipeMaterials).where(eq(recipeMaterials.recipeId, recipe.id));
      const shortfalls: { itemId: number; needed: number; available: number }[] = [];
      const effects = emptyEffects();
      let transferred = 0;
      for (const m of mats) {
        const needed = m.quantity * input.crafts;
        const pos = await this.position(tx, userId, m.itemId);
        const available = pos.quantity - (await this.listedQuantity(tx, userId, m.itemId));
        if (available < needed) {
          shortfalls.push({ itemId: m.itemId, needed, available });
          continue;
        }
        const cost = costForQuantity(pos, needed);
        transferred += cost;
        effects.items.push({ itemId: m.itemId, quantity: -needed, cost: -cost });
      }
      if (shortfalls.length) {
        throw new LedgerError("insufficient_stock", "Not enough unlisted materials for this craft", { shortfalls });
      }
      const outputQuantity = input.outputQuantity ?? recipe.outputQuantity * input.crafts;
      effects.items.push({ itemId: recipe.outputItemId, quantity: outputQuantity, cost: transferred });
      return {
        kind: "craft",
        effects,
        input: { ...input },
        fields: { itemId: recipe.outputItemId, recipeId: recipe.id, quantity: outputQuantity },
      };
    });
  }

  /** LED-04: record a planned listing. Items stay in inventory; no revenue is booked. */
  async list(userId: number, input: ListInput, meta: OpMeta): Promise<OpResult> {
    positiveInt(input.quantity, "quantity");
    nonNegativeCopper(input.unitPrice, "unit price");
    const deposit = input.deposit ?? 0;
    nonNegativeCopper(deposit, "deposit");
    return this.run(userId, meta, async (tx) => {
      const pos = await this.position(tx, userId, input.itemId);
      const available = pos.quantity - (await this.listedQuantity(tx, userId, input.itemId));
      if (available < input.quantity) {
        throw new LedgerError("insufficient_stock", `Only ${available} unlisted unit(s) in stock`, { available, requested: input.quantity });
      }
      const [listing] = await tx
        .insert(listings)
        .values({ userId, itemId: input.itemId, quantity: input.quantity, originalQuantity: input.quantity, unitPriceCopper: input.unitPrice, depositCopper: deposit })
        .returning();
      const effects = emptyEffects();
      effects.cash = -deposit;
      effects.depositsHeld = deposit;
      effects.listings.push({ listingId: listing!.id, created: true, after: { quantity: input.quantity, status: "active", depositCopper: deposit } });
      return {
        kind: "list",
        effects,
        input: { ...input, deposit },
        fields: { itemId: input.itemId, quantity: input.quantity, unitPriceCopper: input.unitPrice, feeCopper: deposit },
        afterInsert: async (t, txId) => {
          await t.update(listings).set({ createdTxId: txId }).where(eq(listings.id, listing!.id));
        },
      };
    });
  }

  /** LED-05: a cancelled or expired listing loses its deposit (an expense); items stay in inventory. */
  async unlist(userId: number, input: UnlistInput, meta: OpMeta): Promise<OpResult> {
    return this.run(userId, meta, async (tx) => {
      const [listing] = await tx
        .select()
        .from(listings)
        .where(and(eq(listings.id, input.listingId), eq(listings.userId, userId)));
      if (!listing) throw new LedgerError("not_found", `No listing #${input.listingId}`);
      if (listing.status !== "active") throw new LedgerError("invalid", `Listing #${listing.id} is already ${listing.status}`);
      const effects = emptyEffects();
      effects.depositsHeld = -listing.depositCopper;
      effects.realizedExpenses = listing.depositCopper;
      effects.listings.push({
        listingId: listing.id,
        before: { quantity: listing.quantity, status: listing.status, depositCopper: listing.depositCopper },
        after: { quantity: listing.quantity, status: input.reason, depositCopper: 0 },
      });
      await tx.update(listings).set({ status: input.reason, depositCopper: 0, updatedAt: new Date() }).where(eq(listings.id, listing.id));
      return {
        kind: "unlist",
        effects,
        input: { ...input },
        fields: { itemId: listing.itemId, quantity: listing.quantity, feeCopper: listing.depositCopper },
      };
    });
  }

  /**
   * LED-05: record a completed sale. Holdings fall, the 5% AH cut (or an actual
   * fee) is deducted, cost of units sold is realized, and any listing deposits
   * for the sold units are returned. Partial sales of a listing are supported.
   */
  async sell(userId: number, input: SellInput, meta: OpMeta): Promise<OpResult> {
    positiveInt(input.quantity, "quantity");
    nonNegativeCopper(input.unitPrice, "unit price");
    if (input.fee !== undefined) nonNegativeCopper(input.fee, "fee");
    return this.run(userId, meta, async (tx) => {
      const { preferences } = await this.profile(userId, tx);
      const pos = await this.position(tx, userId, input.itemId);
      if (pos.quantity < input.quantity) {
        throw new LedgerError("insufficient_stock", `Only ${pos.quantity} unit(s) held`, { held: pos.quantity, requested: input.quantity });
      }
      const gross = input.quantity * input.unitPrice;
      assertCopper(gross, "gross");
      const fee = input.fee ?? ahCut(gross, preferences.ahCutBps);
      if (fee > gross) throw new LedgerError("invalid", "fee cannot exceed the gross sale");
      const net = gross - fee;
      const costSold = costForQuantity(pos, input.quantity);

      // Consume listings: the named one, or active listings oldest first.
      let candidates = await this.activeListings(tx, userId, input.itemId);
      if (input.listingId !== undefined) {
        candidates = candidates.filter((l) => l.id === input.listingId);
        if (!candidates.length) throw new LedgerError("not_found", `No active listing #${input.listingId} for this item`);
        if (candidates[0]!.quantity < input.quantity) {
          throw new LedgerError("invalid", `Listing #${input.listingId} has only ${candidates[0]!.quantity} unit(s) left`);
        }
      }
      const listed = candidates.reduce((n, l) => n + l.quantity, 0);
      const unlistedAvailable = pos.quantity - (await this.listedQuantity(tx, userId, input.itemId));
      let toConsume = Math.min(input.quantity, listed);
      if (input.quantity - toConsume > unlistedAvailable) {
        throw new LedgerError("insufficient_stock", "Sale exceeds listed plus unlisted stock");
      }
      const changes: ListingChange[] = [];
      let refunds = 0;
      for (const l of candidates) {
        if (toConsume === 0) break;
        const take = Math.min(toConsume, l.quantity);
        const refund = take === l.quantity ? l.depositCopper : mulDivFloor(l.depositCopper, take, l.quantity);
        const after = { quantity: l.quantity - take, status: l.quantity - take === 0 ? "sold" : "active", depositCopper: l.depositCopper - refund };
        changes.push({ listingId: l.id, before: { quantity: l.quantity, status: l.status, depositCopper: l.depositCopper }, after });
        await tx.update(listings).set({ ...after, status: after.status as ListingRow["status"], updatedAt: new Date() }).where(eq(listings.id, l.id));
        refunds += refund;
        toConsume -= take;
      }
      const effects = emptyEffects();
      effects.cash = net + refunds;
      effects.depositsHeld = -refunds;
      effects.realizedProceeds = net;
      effects.realizedCost = costSold;
      effects.items.push({ itemId: input.itemId, quantity: -input.quantity, cost: -costSold });
      effects.listings = changes;
      return {
        kind: "sell",
        effects,
        input: { ...input, fee },
        fields: { itemId: input.itemId, quantity: input.quantity, unitPriceCopper: input.unitPrice, grossCopper: gross, feeCopper: fee },
      };
    });
  }

  /** Bring tracked cash in line with the in-game wallet (recorded and undoable). */
  async adjustCash(userId: number, input: AdjustInput, meta: OpMeta): Promise<OpResult> {
    assertCopper(input.amount, "amount");
    return this.run(userId, meta, async () => {
      const effects = emptyEffects();
      effects.cash = input.amount;
      return { kind: "adjust", effects, input: { ...input } };
    });
  }

  /** Set tracked cash to an exact amount via an adjustment. */
  async setCash(userId: number, target: number, meta: OpMeta): Promise<OpResult> {
    nonNegativeCopper(target, "cash");
    const existing = await this.findByInteraction(this.db, userId, meta.interactionId);
    if (existing) return { duplicate: true, transaction: existing };
    const [account] = await this.db.select().from(cashAccounts).where(eq(cashAccounts.userId, userId));
    if (!account) throw new LedgerError("not_found", "No ledger account");
    return this.adjustCash(userId, { amount: target - account.cashCopper, reason: "set cash" }, meta);
  }

  /**
   * LED-07: undo by appending a reversal. With no id, the latest active
   * transaction is undone. A transaction is only undoable when no later active
   * transaction touches the same items or listings, so dependent stock is
   * revalidated rather than silently corrupted. History is preserved.
   */
  async undo(userId: number, opts: { transactionId?: number }, meta: OpMeta): Promise<OpResult> {
    return this.run(userId, meta, async (tx) => {
      const active = and(eq(transactions.userId, userId), isNull(transactions.reversedById), ne(transactions.kind, "reversal"));
      const [target] = opts.transactionId
        ? await tx
            .select()
            .from(transactions)
            .where(and(eq(transactions.id, opts.transactionId), eq(transactions.userId, userId)))
        : await tx.select().from(transactions).where(active).orderBy(desc(transactions.id)).limit(1);
      if (!target) throw new LedgerError("nothing_to_undo", "There is nothing to undo");
      if (target.kind === "reversal") throw new LedgerError("invalid", "A correction cannot itself be undone");
      if (target.reversedById !== null) throw new LedgerError("invalid", `Transaction #${target.id} was already undone`);

      const later = await tx
        .select()
        .from(transactions)
        .where(and(active, gt(transactions.id, target.id)));
      const itemIds = new Set(target.effects.items.map((i) => i.itemId));
      const listingIds = new Set(target.effects.listings.map((l) => l.listingId));
      const blocking = later.filter(
        (t) => t.effects.items.some((i) => itemIds.has(i.itemId)) || t.effects.listings.some((l) => listingIds.has(l.listingId)),
      );
      if (blocking.length) {
        throw new LedgerError(
          "undo_blocked",
          `Later transactions depend on this one (${blocking.map((b) => `#${b.id} ${b.kind}`).join(", ")}). Undo those first.`,
          { blocking: blocking.map((b) => b.id) },
        );
      }
      // Restore listings to their state before the original transaction.
      for (const ch of target.effects.listings) {
        if (ch.created) {
          await tx.update(listings).set({ status: "voided", quantity: 0, depositCopper: 0, updatedAt: new Date() }).where(eq(listings.id, ch.listingId));
        } else if (ch.before) {
          await tx
            .update(listings)
            .set({ quantity: ch.before.quantity, status: ch.before.status as ListingRow["status"], depositCopper: ch.before.depositCopper, updatedAt: new Date() })
            .where(eq(listings.id, ch.listingId));
        }
      }
      const e = target.effects;
      const effects: TransactionEffects = {
        cash: -e.cash,
        depositsHeld: -e.depositsHeld,
        realizedProceeds: -e.realizedProceeds,
        realizedCost: -e.realizedCost,
        realizedExpenses: -e.realizedExpenses,
        items: e.items.map((i) => ({ itemId: i.itemId, quantity: -i.quantity, cost: -i.cost })),
        listings: e.listings.map((l) => ({ listingId: l.listingId, before: l.after, after: l.created ? { quantity: 0, status: "voided", depositCopper: 0 } : l.before })),
      };
      return {
        kind: "reversal",
        effects,
        input: { reversesInteractionId: target.interactionId },
        fields: { reversesId: target.id, itemId: target.itemId, quantity: target.quantity, occurredAt: target.occurredAt },
        afterInsert: async (t, txId) => {
          await t.update(transactions).set({ reversedById: txId }).where(eq(transactions.id, target.id));
        },
      };
    });
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  async account(userId: number) {
    const [row] = await this.db.select().from(cashAccounts).where(eq(cashAccounts.userId, userId));
    if (!row) throw new LedgerError("not_found", "No ledger account");
    return row;
  }

  async positions(userId: number) {
    return this.db
      .select()
      .from(inventoryPositions)
      .where(and(eq(inventoryPositions.userId, userId), gt(inventoryPositions.quantity, 0)))
      .orderBy(asc(inventoryPositions.itemId));
  }

  async listings(userId: number, status: ListingRow["status"] | "all" = "active"): Promise<ListingRow[]> {
    const conds = [eq(listings.userId, userId)];
    if (status !== "all") conds.push(eq(listings.status, status));
    return this.db
      .select()
      .from(listings)
      .where(and(...conds))
      .orderBy(desc(listings.id));
  }

  async history(userId: number, limit = 50): Promise<TransactionRow[]> {
    return this.db.select().from(transactions).where(eq(transactions.userId, userId)).orderBy(desc(transactions.id)).limit(limit);
  }

  async allTransactions(userId: number): Promise<TransactionRow[]> {
    return this.db.select().from(transactions).where(eq(transactions.userId, userId)).orderBy(asc(transactions.id));
  }

  /**
   * LED-06: portfolio with realized P&L (booked) and projected values (labeled).
   * `netUnitValue` returns the expected net sale value per unit, or null if unknown.
   */
  async portfolio(userId: number, netUnitValue: (itemId: number) => number | null = () => null) {
    const account = await this.account(userId);
    const positions = await this.positions(userId);
    const active = await this.activeListings(this.db, userId);
    const rows = positions.map((p) => {
      const listedQuantity = active.filter((l) => l.itemId === p.itemId).reduce((n, l) => n + l.quantity, 0);
      const unit = netUnitValue(p.itemId);
      const projectedValue = unit === null ? null : unit * p.quantity;
      return {
        itemId: p.itemId,
        quantity: p.quantity,
        listedQuantity,
        totalCost: p.totalCostCopper,
        averageCost: Math.floor(p.totalCostCopper / p.quantity),
        projectedValue,
        projectedPnl: projectedValue === null ? null : projectedValue - p.totalCostCopper,
      };
    });
    const costBasis = rows.reduce((n, r) => n + r.totalCost, 0);
    const valued = rows.filter((r) => r.projectedValue !== null);
    const projectedInventoryValue = valued.reduce((n, r) => n + (r.projectedValue ?? 0), 0);
    const realizedPnl = account.realizedProceedsCopper - account.realizedCostCopper - account.realizedExpensesCopper;
    return {
      cash: account.cashCopper,
      openingCash: account.openingCashCopper,
      depositsHeld: account.depositsHeldCopper,
      positions: rows,
      costBasis,
      realized: {
        proceeds: account.realizedProceedsCopper,
        costOfGoodsSold: account.realizedCostCopper,
        expenses: account.realizedExpensesCopper,
        pnl: realizedPnl,
      },
      projected: {
        /** Estimated net liquidation value of inventory; a projection, not profit. */
        inventoryValue: projectedInventoryValue,
        unvaluedPositions: rows.length - valued.length,
        unrealizedPnl: valued.reduce((n, r) => n + (r.projectedPnl ?? 0), 0),
        netLiquidationValue: account.cashCopper + account.depositsHeldCopper + projectedInventoryValue + rows.filter((r) => r.projectedValue === null).reduce((n, r) => n + r.totalCost, 0),
      },
    };
  }

  /** Realized P&L in a period, grouped by local day (reversals are dated like the original). */
  async profit(userId: number, opts: { since?: Date; until?: Date; timeZone: string }) {
    const txs = await this.allTransactions(userId);
    const inRange = txs.filter((t) => (!opts.since || t.occurredAt >= opts.since) && (!opts.until || t.occurredAt < opts.until));
    const byDay = new Map<string, { proceeds: number; cost: number; expenses: number; pnl: number; sales: number }>();
    for (const t of inRange) {
      if (t.realizedPnlDeltaCopper === 0 && t.effects.realizedProceeds === 0 && t.effects.realizedExpenses === 0) continue;
      const day = localDayKey(t.occurredAt, opts.timeZone);
      const d = byDay.get(day) ?? { proceeds: 0, cost: 0, expenses: 0, pnl: 0, sales: 0 };
      d.proceeds += t.effects.realizedProceeds;
      d.cost += t.effects.realizedCost;
      d.expenses += t.effects.realizedExpenses;
      d.pnl += t.realizedPnlDeltaCopper;
      if (t.kind === "sell") d.sales += 1;
      if (t.kind === "reversal" && t.effects.realizedProceeds < 0) d.sales -= 1;
      byDay.set(day, d);
    }
    const days = [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => ({ day, ...v }));
    return {
      days,
      total: days.reduce(
        (acc, d) => ({ proceeds: acc.proceeds + d.proceeds, cost: acc.cost + d.cost, expenses: acc.expenses + d.expenses, pnl: acc.pnl + d.pnl, sales: acc.sales + d.sales }),
        { proceeds: 0, cost: 0, expenses: 0, pnl: 0, sales: 0 },
      ),
    };
  }

  /**
   * Recompute balances from the transaction log and compare with stored
   * balances, positions and listings. Any difference is an accounting bug.
   */
  async reconcile(userId: number): Promise<{ ok: boolean; issues: string[] }> {
    const issues: string[] = [];
    const account = await this.account(userId);
    const txs = await this.allTransactions(userId);
    const sum = (f: (e: TransactionEffects) => number) => txs.reduce((n, t) => n + f(t.effects), 0);
    const expectCash = account.openingCashCopper + sum((e) => e.cash);
    if (expectCash !== account.cashCopper) issues.push(`cash ${account.cashCopper} != log ${expectCash}`);
    const cashCol = account.openingCashCopper + txs.reduce((n, t) => n + t.cashDeltaCopper, 0);
    if (cashCol !== account.cashCopper) issues.push(`cash ${account.cashCopper} != column sum ${cashCol}`);
    const checks: [string, number, number][] = [
      ["deposits held", account.depositsHeldCopper, sum((e) => e.depositsHeld)],
      ["realized proceeds", account.realizedProceedsCopper, sum((e) => e.realizedProceeds)],
      ["realized cost", account.realizedCostCopper, sum((e) => e.realizedCost)],
      ["realized expenses", account.realizedExpensesCopper, sum((e) => e.realizedExpenses)],
    ];
    for (const [name, stored, computed] of checks) if (stored !== computed) issues.push(`${name} ${stored} != log ${computed}`);

    const expected = new Map<number, { quantity: number; cost: number }>();
    for (const t of txs) {
      for (const i of t.effects.items) {
        const p = expected.get(i.itemId) ?? { quantity: 0, cost: 0 };
        p.quantity += i.quantity;
        p.cost += i.cost;
        expected.set(i.itemId, p);
      }
    }
    const stored = await this.db.select().from(inventoryPositions).where(eq(inventoryPositions.userId, userId));
    const storedMap = new Map(stored.map((s) => [s.itemId, s]));
    for (const id of new Set([...expected.keys(), ...storedMap.keys()])) {
      const e = expected.get(id) ?? { quantity: 0, cost: 0 };
      const s = storedMap.get(id);
      if ((s?.quantity ?? 0) !== e.quantity || (s?.totalCostCopper ?? 0) !== e.cost) {
        issues.push(`item ${id}: stored ${s?.quantity ?? 0}u/${s?.totalCostCopper ?? 0}c != log ${e.quantity}u/${e.cost}c`);
      }
      if (e.quantity < 0) issues.push(`item ${id}: negative inventory`);
    }
    const active = await this.activeListings(this.db, userId);
    const activeDeposits = active.reduce((n, l) => n + l.depositCopper, 0);
    if (activeDeposits !== account.depositsHeldCopper) issues.push(`active listing deposits ${activeDeposits} != deposits held ${account.depositsHeldCopper}`);
    for (const l of active) {
      const listed = active.filter((x) => x.itemId === l.itemId).reduce((n, x) => n + x.quantity, 0);
      if (listed > (storedMap.get(l.itemId)?.quantity ?? 0)) issues.push(`item ${l.itemId}: more listed than held`);
    }
    return { ok: issues.length === 0, issues };
  }

  async transactionsByIds(userId: number, ids: number[]) {
    if (!ids.length) return [];
    return this.db
      .select()
      .from(transactions)
      .where(and(eq(transactions.userId, userId), inArray(transactions.id, ids)));
  }

  async countUserTransactions(userId: number, excludeSource?: string): Promise<number> {
    const conds = [eq(transactions.userId, userId)];
    if (excludeSource) conds.push(ne(transactions.source, excludeSource));
    const [row] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(transactions)
      .where(and(...conds));
    return row?.n ?? 0;
  }
}

function mergeItemDeltas(deltas: ItemDelta[]): ItemDelta[] {
  const m = new Map<number, ItemDelta>();
  for (const d of deltas) {
    const cur = m.get(d.itemId) ?? { itemId: d.itemId, quantity: 0, cost: 0 };
    cur.quantity += d.quantity;
    cur.cost += d.cost;
    m.set(d.itemId, cur);
  }
  return [...m.values()];
}
