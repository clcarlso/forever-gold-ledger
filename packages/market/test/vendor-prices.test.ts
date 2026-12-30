import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { items, openMigratedDb, type DbHandle } from "@fgl/db";
import { getItem, parseItemSparse, syncVendorPrices, toItemInfo, WagoVendorPrices, writeCatalog } from "@fgl/market";

const HEAD = "ID,Description_lang,Display_lang,SellPrice,BuyPrice";
const FOREVER = `${HEAD}\n2589,,"Linen Cloth",13,55\n100,"Says ""hi"",\nthen leaves","Odd, Item",7,28\n`;
const CLASSIC = `${HEAD}\r\n2589,,Linen Cloth,99,55\r\n720,,Brawler Gloves,411,2055\r\n721,,Renamed Since,50,200\r\n`;

let h: DbHandle;
beforeAll(async () => {
  h = await openMigratedDb("pglite://memory");
  await h.db.insert(items).values([[2589, "Linen Cloth"], [720, "Brawler Gloves"], [721, "New Name"], [900, "Unknown Thing"]].map(([id, name]) => ({ id: id as number, name: name as string, vendorSellCopper: 99 })));
});
afterAll(() => h.close());

describe("vendor prices", () => {
  it("reads quoted fields with commas, quotes and line breaks", () => {
    expect([...parseItemSparse(FOREVER)]).toEqual([[2589, { name: "Linen Cloth", sell: 13 }], [100, { name: "Odd, Item", sell: 7 }]]);
    expect(() => parseItemSparse("<html>\n")).toThrow(/no ID/);
  });

  it("prefers Forever's price, falls back to Classic's by id and name, and waits a week", async () => {
    let calls = 0;
    let status = 503;
    const source = new WagoVendorPrices((async (url: string | URL) => (calls++, new Response(String(url).includes("product=wowf") ? FOREVER : CLASSIC, { status }))) as typeof fetch);
    const now = new Date("2026-12-29T06:00:00Z");
    await expect(syncVendorPrices(h.db, source, now)).rejects.toThrow(/503/);
    status = 200;
    expect(await syncVendorPrices(h.db, source, now)).toEqual({ forever: 1, classic: 1, unknown: 2 });
    expect(await getItem(h.db, 2589)).toMatchObject({ vendorSellCopper: 13, vendorSellSource: "forever" });
    const gloves = (await getItem(h.db, 720))!;
    expect(toItemInfo(gloves)).toMatchObject({ vendorSellPrice: 411, vendorPriceUnconfirmed: true });
    expect((await getItem(h.db, 721))?.vendorSellCopper).toBe(0);
    calls = 0;
    expect(await syncVendorPrices(h.db, source, now)).toBeNull();
    expect(calls).toBe(0);
    expect(await syncVendorPrices(h.db, source, new Date(now.getTime() + 8 * 86_400_000))).not.toBeNull();
  });

  it("a catalog refresh keeps real vendor prices and clears sample ones", async () => {
    await h.db.insert(items).values({ id: 901, name: "Sample", vendorSellCopper: 99 });
    await writeCatalog(h.db, [[2589, "Linen Cloth"], [901, "Sample"]].map(([id, name]) => ({ id: id as number, name: name as string, category: "other" as const, stackSize: 20 })), []);
    expect((await getItem(h.db, 2589))?.vendorSellCopper).toBe(13);
    expect((await getItem(h.db, 901))?.vendorSellCopper).toBe(0);
  });
});
