"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { parseMoney } from "@fgl/core";
import { LedgerError } from "@fgl/ledger";
import { resolveItem } from "@fgl/market";
import { requireSession, runtime } from "../lib/server";

/**
 * Web writes go through the same ledger as Discord. Each form carries a
 * one-time nonce used as the idempotency key, so a double submit is ignored.
 */
async function record(form: FormData, kind: "buy" | "sell"): Promise<void> {
  const session = await requireSession();
  const { commandEnv: env } = await runtime();
  const user = await env.ledger.ensureUser(session.discordUserId, { character: env.defaultCharacter });
  const nonce = String(form.get("nonce") ?? "");
  let message = "Recorded.";
  try {
    const found = await resolveItem(env.db, String(form.get("item") ?? ""));
    if (found.kind !== "found") throw new LedgerError("invalid", found.kind === "ambiguous" ? "That item name matches several items; use the item ID." : "Unknown item.");
    const quantity = Number(form.get("quantity"));
    const unitPrice = parseMoney(String(form.get("price") ?? ""));
    const meta = { interactionId: `web:${nonce}`, source: "web" as const };
    const r =
      kind === "buy"
        ? await env.ledger.buy(user.id, { itemId: found.item.id, quantity, unitPrice }, meta)
        : await env.ledger.sell(user.id, { itemId: found.item.id, quantity, unitPrice }, meta);
    if (r.duplicate) message = "Already recorded.";
  } catch (err) {
    message = err instanceof Error ? err.message : "Failed.";
  }
  revalidatePath("/");
  redirect(`/?msg=${encodeURIComponent(message)}`);
}

export async function recordBuy(form: FormData) {
  await record(form, "buy");
}
export async function recordSell(form: FormData) {
  await record(form, "sell");
}

export async function undoLatest(form: FormData) {
  const session = await requireSession();
  const { commandEnv: env } = await runtime();
  const user = await env.ledger.ensureUser(session.discordUserId);
  let message = "Undone.";
  try {
    await env.ledger.undo(user.id, {}, { interactionId: `web:${String(form.get("nonce") ?? "")}`, source: "web" });
  } catch (err) {
    message = err instanceof Error ? err.message : "Failed.";
  }
  revalidatePath("/");
  redirect(`/activity?msg=${encodeURIComponent(message)}`);
}
