import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DbHandle } from "@fgl/db";
import { exportLedger, importLedger, LedgerError, type Ledger } from "@fgl/ledger";
import { BRONZE_BAR, COPPER_BAR, IRON_BAR, SMELT_BRONZE, TIN_BAR, WEAK_FLUX, WRISTGUARDS, WRISTGUARDS_RECIPE, iid, setupLedger } from "./helpers";

let handle: DbHandle;
let ledger: Ledger;
let userSeq = 0;

beforeAll(async () => {
  ({ handle, ledger } = await setupLedger());
});
afterAll(async () => {
  await handle.close();
});

async function newUser(bankroll = 150_000) {
  const u = await ledger.ensureUser(`discord-${++userSeq}-${Date.now()}`, { startingBankroll: bankroll });
  return u.id;
}

async function expectReconciled(userId: number) {
  const r = await ledger.reconcile(userId);
  expect(r.issues).toEqual([]);
}

async function rejects(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof LedgerError && e.code === code);
}

describe("profile defaults (LED-01)", () => {
  it("creates US Normal Horde, Central time, 15g, Mining/Blacksmithing 150", async () => {
    const id = await newUser();
    const { preferences, character } = await ledger.profile(id);
    expect(preferences).toMatchObject({ region: "us", ruleset: "normal", faction: "horde", timezone: "America/Chicago", startingBankrollCopper: 150_000, reserveBps: 2000, positionCapBps: 2500, ahCutBps: 500 });
    expect(character).toMatchObject({ level: 42, className: "warrior", professions: { mining: 150, blacksmithing: 150 } });
    expect((await ledger.account(id)).cashCopper).toBe(150_000);
  });
});

describe("purchases (LED-02)", () => {
  it("debits cash exactly and keeps a weighted-average cost across multiple buys", async () => {
    const u = await newUser();
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 20, unitPrice: 140 }, { interactionId: iid() });
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 35, unitPrice: 148 }, { interactionId: iid() });
    expect((await ledger.account(u)).cashCopper).toBe(150_000 - 20 * 140 - 35 * 148);
    const [pos] = await ledger.positions(u);
    expect(pos).toMatchObject({ itemId: COPPER_BAR, quantity: 55, totalCostCopper: 20 * 140 + 35 * 148 });
    const p = await ledger.portfolio(u);
    expect(p.positions[0]!.averageCost).toBe(Math.floor((2_800 + 5_180) / 55));
    await expectReconciled(u);
  });

  it("refuses to spend more cash than the ledger holds, writing nothing", async () => {
    const u = await newUser(1_000);
    await rejects(ledger.buy(u, { itemId: IRON_BAR, quantity: 10, unitPrice: 200 }, { interactionId: iid() }), "insufficient_cash");
    expect((await ledger.account(u)).cashCopper).toBe(1_000);
    expect(await ledger.positions(u)).toHaveLength(0);
    expect(await ledger.history(u)).toHaveLength(0);
  });

  it("rejects non-integer or negative amounts", async () => {
    const u = await newUser();
    await rejects(ledger.buy(u, { itemId: COPPER_BAR, quantity: 1.5, unitPrice: 100 }, { interactionId: iid() }), "invalid");
    await expect(ledger.buy(u, { itemId: COPPER_BAR, quantity: 1, unitPrice: 10.5 }, { interactionId: iid() })).rejects.toThrow();
    await rejects(ledger.buy(u, { itemId: COPPER_BAR, quantity: 1, unitPrice: -1 }, { interactionId: iid() }), "invalid");
  });
});

describe("duplicate Discord interactions (LED-07)", () => {
  it("never double-spends when the same interaction arrives twice", async () => {
    const u = await newUser();
    const id = iid("dup");
    const a = await ledger.buy(u, { itemId: COPPER_BAR, quantity: 10, unitPrice: 150 }, { interactionId: id });
    const b = await ledger.buy(u, { itemId: COPPER_BAR, quantity: 10, unitPrice: 150 }, { interactionId: id });
    expect(a.duplicate).toBe(false);
    expect(b.duplicate).toBe(true);
    expect(b.transaction.id).toBe(a.transaction.id);
    expect((await ledger.account(u)).cashCopper).toBe(150_000 - 1_500);
    expect(await ledger.history(u)).toHaveLength(1);
  });

  it("is safe when duplicates race concurrently", async () => {
    const u = await newUser();
    const id = iid("race");
    const results = await Promise.all(Array.from({ length: 5 }, () => ledger.sell(u, { itemId: COPPER_BAR, quantity: 1, unitPrice: 100 }, { interactionId: id }).catch((e) => e)));
    // The user holds nothing, so every attempt fails cleanly and nothing is written.
    for (const r of results) expect(r).toBeInstanceOf(LedgerError);
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 5, unitPrice: 100 }, { interactionId: iid() });
    const sid = iid("race-sell");
    const sells = await Promise.all(Array.from({ length: 5 }, () => ledger.sell(u, { itemId: COPPER_BAR, quantity: 2, unitPrice: 200 }, { interactionId: sid })));
    expect(sells.filter((s) => !s.duplicate)).toHaveLength(1);
    expect((await ledger.positions(u))[0]!.quantity).toBe(3);
    await expectReconciled(u);
  });

  it("scopes interaction ids per user", async () => {
    const a = await newUser();
    const b = await newUser();
    const id = iid("shared");
    await ledger.buy(a, { itemId: COPPER_BAR, quantity: 1, unitPrice: 100 }, { interactionId: id });
    const r = await ledger.buy(b, { itemId: COPPER_BAR, quantity: 1, unitPrice: 100 }, { interactionId: id });
    expect(r.duplicate).toBe(false);
  });
});

describe("crafting (LED-03)", () => {
  it("transfers weighted-average cost to the output and conserves total cost exactly", async () => {
    const u = await newUser();
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 7, unitPrice: 133 }, { interactionId: iid() });
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 4, unitPrice: 151 }, { interactionId: iid() });
    await ledger.buy(u, { itemId: TIN_BAR, quantity: 3, unitPrice: 247 }, { interactionId: iid() });
    const before = (await ledger.positions(u)).reduce((n, p) => n + p.totalCostCopper, 0);
    await ledger.craft(u, { recipeId: SMELT_BRONZE, crafts: 3 }, { interactionId: iid() });
    const after = await ledger.positions(u);
    const total = after.reduce((n, p) => n + p.totalCostCopper, 0);
    expect(total).toBe(before);
    const bronze = after.find((p) => p.itemId === BRONZE_BAR)!;
    const copper = after.find((p) => p.itemId === COPPER_BAR)!;
    expect(bronze.quantity).toBe(6);
    expect(copper.quantity).toBe(8);
    expect(after.find((p) => p.itemId === TIN_BAR)).toBeUndefined();
    // Cash is untouched by crafting.
    expect((await ledger.account(u)).cashCopper).toBe(150_000 - 7 * 133 - 4 * 151 - 3 * 247);
    await expectReconciled(u);
  });

  it("blocks the whole craft on insufficient stock and writes nothing", async () => {
    const u = await newUser();
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 4, unitPrice: 100 }, { interactionId: iid() });
    await ledger.buy(u, { itemId: WEAK_FLUX, quantity: 1, unitPrice: 120 }, { interactionId: iid() });
    const err = await ledger.craft(u, { recipeId: WRISTGUARDS_RECIPE, crafts: 1 }, { interactionId: iid() }).catch((e) => e);
    expect(err).toBeInstanceOf(LedgerError);
    expect(err.code).toBe("insufficient_stock");
    expect(err.details.shortfalls).toEqual([{ itemId: COPPER_BAR, needed: 5, available: 4 }]);
    const pos = await ledger.positions(u);
    expect(pos.find((p) => p.itemId === COPPER_BAR)!.quantity).toBe(4);
    expect(pos.find((p) => p.itemId === WRISTGUARDS)).toBeUndefined();
    expect(await ledger.history(u)).toHaveLength(2);
  });

  it("does not craft with units that are listed on the auction house", async () => {
    const u = await newUser();
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 5, unitPrice: 100 }, { interactionId: iid() });
    await ledger.buy(u, { itemId: WEAK_FLUX, quantity: 1, unitPrice: 120 }, { interactionId: iid() });
    await ledger.list(u, { itemId: COPPER_BAR, quantity: 2, unitPrice: 190 }, { interactionId: iid() });
    await rejects(ledger.craft(u, { recipeId: WRISTGUARDS_RECIPE, crafts: 1 }, { interactionId: iid() }), "insufficient_stock");
  });

  it("supports actual yield different from the recipe", async () => {
    const u = await newUser();
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 1, unitPrice: 100 }, { interactionId: iid() });
    await ledger.buy(u, { itemId: TIN_BAR, quantity: 1, unitPrice: 200 }, { interactionId: iid() });
    await ledger.craft(u, { recipeId: SMELT_BRONZE, crafts: 1, outputQuantity: 1 }, { interactionId: iid() });
    expect((await ledger.positions(u))).toEqual([expect.objectContaining({ itemId: BRONZE_BAR, quantity: 1, totalCostCopper: 300 })]);
  });
});

describe("listings and sales (LED-04, LED-05)", () => {
  it("listing books no revenue; cancelling loses the deposit but never creates a sale", async () => {
    const u = await newUser();
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 20, unitPrice: 140 }, { interactionId: iid() });
    const list = await ledger.list(u, { itemId: COPPER_BAR, quantity: 20, unitPrice: 190, deposit: 60 }, { interactionId: iid() });
    let p = await ledger.portfolio(u);
    expect(p.realized).toEqual({ proceeds: 0, costOfGoodsSold: 0, expenses: 0, pnl: 0 });
    expect(p.positions[0]).toMatchObject({ quantity: 20, listedQuantity: 20 });
    expect(p.cash).toBe(150_000 - 2_800 - 60);
    expect(p.depositsHeld).toBe(60);
    const listingId = list.transaction.effects.listings[0]!.listingId;
    await ledger.unlist(u, { listingId, reason: "cancelled" }, { interactionId: iid() });
    p = await ledger.portfolio(u);
    expect(p.positions[0]).toMatchObject({ quantity: 20, listedQuantity: 0 });
    expect(p.realized).toEqual({ proceeds: 0, costOfGoodsSold: 0, expenses: 60, pnl: -60 });
    expect(p.depositsHeld).toBe(0);
    await rejects(ledger.unlist(u, { listingId, reason: "expired" }, { interactionId: iid() }), "invalid");
    await expectReconciled(u);
  });

  it("cannot list more than unlisted stock", async () => {
    const u = await newUser();
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 5, unitPrice: 100 }, { interactionId: iid() });
    await ledger.list(u, { itemId: COPPER_BAR, quantity: 3, unitPrice: 190 }, { interactionId: iid() });
    await rejects(ledger.list(u, { itemId: COPPER_BAR, quantity: 3, unitPrice: 190 }, { interactionId: iid() }), "insufficient_stock");
  });

  it("records partial sales with the 5% cut, cost of goods sold and deposit refunds", async () => {
    const u = await newUser();
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 3, unitPrice: 101 }, { interactionId: iid() });
    const list = await ledger.list(u, { itemId: COPPER_BAR, quantity: 3, unitPrice: 190, deposit: 31 }, { interactionId: iid() });
    const listingId = list.transaction.effects.listings[0]!.listingId;
    const s1 = await ledger.sell(u, { itemId: COPPER_BAR, quantity: 1, unitPrice: 190 }, { interactionId: iid() });
    expect(s1.transaction.feeCopper).toBe(10); // ceil(9.5)
    expect(s1.transaction.effects.realizedCost).toBe(101);
    expect(s1.transaction.effects.cash).toBe(180 + 10); // net + floor(31/3) refund
    let ls = await ledger.listings(u, "all");
    expect(ls.find((l) => l.id === listingId)).toMatchObject({ quantity: 2, status: "active", depositCopper: 21 });
    await ledger.sell(u, { itemId: COPPER_BAR, quantity: 2, unitPrice: 185, fee: 15 }, { interactionId: iid() });
    ls = await ledger.listings(u, "all");
    expect(ls.find((l) => l.id === listingId)).toMatchObject({ quantity: 0, status: "sold", depositCopper: 0 });
    const p = await ledger.portfolio(u);
    expect(p.positions).toHaveLength(0);
    expect(p.depositsHeld).toBe(0);
    expect(p.realized.proceeds).toBe(180 + (370 - 15));
    expect(p.realized.costOfGoodsSold).toBe(303);
    expect(p.realized.pnl).toBe(180 + 355 - 303);
    // Every copper of deposit came back: cash = start - cost + proceeds.
    expect(p.cash).toBe(150_000 - 303 + 180 + 355);
    await expectReconciled(u);
  });

  it("refuses to sell more than is held", async () => {
    const u = await newUser();
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 2, unitPrice: 100 }, { interactionId: iid() });
    await rejects(ledger.sell(u, { itemId: COPPER_BAR, quantity: 3, unitPrice: 200 }, { interactionId: iid() }), "insufficient_stock");
  });

  it("does not count unsold inventory as profit even if prices rise", async () => {
    const u = await newUser();
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 10, unitPrice: 100 }, { interactionId: iid() });
    const p = await ledger.portfolio(u, () => 1_000);
    expect(p.realized.pnl).toBe(0);
    expect(p.projected.unrealizedPnl).toBe(10 * 1_000 - 1_000);
  });
});

describe("undo and audit trail (LED-07)", () => {
  it("undoes the latest transaction with a reversal and keeps history", async () => {
    const u = await newUser();
    const buy = await ledger.buy(u, { itemId: COPPER_BAR, quantity: 10, unitPrice: 150 }, { interactionId: iid() });
    const undoId = iid("undo");
    const r = await ledger.undo(u, {}, { interactionId: undoId });
    expect(r.transaction.kind).toBe("reversal");
    expect(r.transaction.reversesId).toBe(buy.transaction.id);
    expect((await ledger.account(u)).cashCopper).toBe(150_000);
    expect(await ledger.positions(u)).toHaveLength(0);
    const hist = await ledger.history(u);
    expect(hist).toHaveLength(2);
    expect(hist.find((h) => h.id === buy.transaction.id)!.reversedById).toBe(r.transaction.id);
    // Replaying the undo interaction does nothing more.
    expect((await ledger.undo(u, {}, { interactionId: undoId })).duplicate).toBe(true);
    await rejects(ledger.undo(u, {}, { interactionId: iid() }), "nothing_to_undo");
    await expectReconciled(u);
  });

  it("blocks undo when later transactions depend on the same stock", async () => {
    const u = await newUser();
    const buy = await ledger.buy(u, { itemId: COPPER_BAR, quantity: 1, unitPrice: 100 }, { interactionId: iid() });
    await ledger.buy(u, { itemId: TIN_BAR, quantity: 1, unitPrice: 200 }, { interactionId: iid() });
    await ledger.craft(u, { recipeId: SMELT_BRONZE, crafts: 1 }, { interactionId: iid() });
    await rejects(ledger.undo(u, { transactionId: buy.transaction.id }, { interactionId: iid() }), "undo_blocked");
    // Undo in order works and restores everything.
    await ledger.undo(u, {}, { interactionId: iid() }); // craft
    await ledger.undo(u, {}, { interactionId: iid() }); // tin buy
    await ledger.undo(u, { transactionId: buy.transaction.id }, { interactionId: iid() });
    expect(await ledger.positions(u)).toHaveLength(0);
    expect((await ledger.account(u)).cashCopper).toBe(150_000);
    await expectReconciled(u);
  });

  it("undoes a sale that consumed a listing, restoring the listing and deposit", async () => {
    const u = await newUser();
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 4, unitPrice: 100 }, { interactionId: iid() });
    const list = await ledger.list(u, { itemId: COPPER_BAR, quantity: 4, unitPrice: 200, deposit: 40 }, { interactionId: iid() });
    const listingId = list.transaction.effects.listings[0]!.listingId;
    await ledger.sell(u, { itemId: COPPER_BAR, quantity: 3, unitPrice: 200 }, { interactionId: iid() });
    await ledger.undo(u, {}, { interactionId: iid() });
    const [l] = (await ledger.listings(u, "all")).filter((x) => x.id === listingId);
    expect(l).toMatchObject({ quantity: 4, status: "active", depositCopper: 40 });
    const p = await ledger.portfolio(u);
    expect(p.realized.pnl).toBe(0);
    expect(p.depositsHeld).toBe(40);
    await ledger.undo(u, {}, { interactionId: iid() }); // the listing
    expect((await ledger.listings(u, "all")).find((x) => x.id === listingId)!.status).toBe("voided");
    expect((await ledger.account(u)).cashCopper).toBe(150_000 - 400);
    await expectReconciled(u);
  });

  it("blocks an undo that would make cash negative", async () => {
    const u = await newUser(1_000);
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 1, unitPrice: 1_000 }, { interactionId: iid() });
    await ledger.sell(u, { itemId: COPPER_BAR, quantity: 1, unitPrice: 2_000 }, { interactionId: iid() });
    await ledger.buy(u, { itemId: IRON_BAR, quantity: 1, unitPrice: 1_900 }, { interactionId: iid() });
    const sale = (await ledger.history(u)).find((t) => t.kind === "sell")!;
    await rejects(ledger.undo(u, { transactionId: sale.id }, { interactionId: iid() }), "insufficient_cash");
  });
});

describe("reconciliation under random sequences", () => {
  it("keeps cash, inventory, listings and P&L consistent with the log", async () => {
    const u = await newUser(500_000);
    let seed = 42;
    const rnd = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
    const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!;
    const itemsPool = [COPPER_BAR, TIN_BAR, BRONZE_BAR];
    for (let i = 0; i < 120; i++) {
      const op = pick(["buy", "buy", "sell", "list", "unlist", "craft", "undo", "dup"]);
      const meta = { interactionId: iid("r") };
      try {
        if (op === "buy") await ledger.buy(u, { itemId: pick(itemsPool), quantity: 1 + Math.floor(rnd() * 9), unitPrice: 50 + Math.floor(rnd() * 300) }, meta);
        else if (op === "sell") await ledger.sell(u, { itemId: pick(itemsPool), quantity: 1 + Math.floor(rnd() * 4), unitPrice: 50 + Math.floor(rnd() * 400) }, meta);
        else if (op === "list") await ledger.list(u, { itemId: pick(itemsPool), quantity: 1 + Math.floor(rnd() * 3), unitPrice: 200, deposit: Math.floor(rnd() * 50) }, meta);
        else if (op === "unlist") {
          const active = await ledger.listings(u, "active");
          if (active.length) await ledger.unlist(u, { listingId: pick(active).id, reason: pick(["cancelled", "expired"] as const) }, meta);
        } else if (op === "craft") await ledger.craft(u, { recipeId: SMELT_BRONZE, crafts: 1 + Math.floor(rnd() * 2) }, meta);
        else if (op === "undo") await ledger.undo(u, {}, meta);
        else {
          const last = (await ledger.history(u, 1))[0];
          if (last) await ledger.buy(u, { itemId: COPPER_BAR, quantity: 1, unitPrice: 1 }, { interactionId: last.interactionId });
        }
      } catch (err) {
        if (!(err instanceof LedgerError)) throw err;
        expect(["insufficient_stock", "insufficient_cash", "undo_blocked", "nothing_to_undo", "invalid"]).toContain(err.code);
      }
    }
    await expectReconciled(u);
    for (const p of await ledger.positions(u)) expect(p.quantity).toBeGreaterThan(0);
  });
});

describe("export and import (LED-08)", () => {
  it("round-trips a ledger into an empty one exactly once", async () => {
    const a = await newUser();
    await ledger.buy(a, { itemId: COPPER_BAR, quantity: 6, unitPrice: 100 }, { interactionId: iid() });
    await ledger.buy(a, { itemId: TIN_BAR, quantity: 3, unitPrice: 200 }, { interactionId: iid() });
    await ledger.craft(a, { recipeId: SMELT_BRONZE, crafts: 3 }, { interactionId: iid() });
    const l = await ledger.list(a, { itemId: BRONZE_BAR, quantity: 4, unitPrice: 300, deposit: 20 }, { interactionId: iid() });
    await ledger.sell(a, { itemId: BRONZE_BAR, quantity: 2, unitPrice: 300, listingId: l.transaction.effects.listings[0]!.listingId }, { interactionId: iid() });
    await ledger.buy(a, { itemId: IRON_BAR, quantity: 1, unitPrice: 999 }, { interactionId: iid() });
    await ledger.undo(a, {}, { interactionId: iid() });
    const exported = JSON.parse(JSON.stringify(await exportLedger(ledger, a)));

    const b = await newUser();
    const r1 = await importLedger(handle.db, ledger, b, exported);
    expect(r1.status).toBe("imported");
    const r2 = await importLedger(handle.db, ledger, b, exported);
    expect(r2.status).toBe("already-imported");
    const pa = await ledger.portfolio(a);
    const pb = await ledger.portfolio(b);
    expect(pb.cash).toBe(pa.cash);
    expect(pb.positions).toEqual(pa.positions);
    expect(pb.realized).toEqual(pa.realized);
    await expectReconciled(b);
  });

  it("rejects invalid files and non-empty ledgers", async () => {
    const u = await newUser();
    await rejects(importLedger(handle.db, ledger, u, { format: "something-else" }), "import_rejected");
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 1, unitPrice: 1 }, { interactionId: iid() });
    const other = await newUser();
    const data = await exportLedger(ledger, other);
    await rejects(importLedger(handle.db, ledger, u, data), "import_rejected");
  });
});

describe("profit by Central-time day", () => {
  it("groups realized P&L by local day", async () => {
    const u = await newUser();
    await ledger.buy(u, { itemId: COPPER_BAR, quantity: 2, unitPrice: 100 }, { interactionId: iid(), occurredAt: new Date("2026-12-20T20:00:00Z") });
    await ledger.sell(u, { itemId: COPPER_BAR, quantity: 1, unitPrice: 200 }, { interactionId: iid(), occurredAt: new Date("2026-12-21T03:00:00Z") }); // Dec 20 9 PM CST
    await ledger.sell(u, { itemId: COPPER_BAR, quantity: 1, unitPrice: 200 }, { interactionId: iid(), occurredAt: new Date("2026-12-21T07:00:00Z") }); // Dec 21 1 AM CST
    const r = await ledger.profit(u, { timeZone: "America/Chicago" });
    expect(r.days.map((d) => d.day)).toEqual(["2026-12-20", "2026-12-21"]);
    expect(r.total.pnl).toBe(2 * (190 - 100));
  });
});
