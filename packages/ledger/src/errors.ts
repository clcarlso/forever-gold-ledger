export type LedgerErrorCode =
  | "insufficient_stock"
  | "insufficient_cash"
  | "not_found"
  | "invalid"
  | "undo_blocked"
  | "nothing_to_undo"
  | "import_rejected"
  | "invariant";

export class LedgerError extends Error {
  constructor(
    readonly code: LedgerErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "LedgerError";
  }
}

/** True when an error (possibly wrapped by the driver or ORM) is a Postgres unique violation. */
export function isUniqueViolation(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 4 && e; i++) {
    if (typeof e === "object" && e !== null && "code" in e && (e as { code?: unknown }).code === "23505") return true;
    e = typeof e === "object" && e !== null && "cause" in e ? (e as { cause?: unknown }).cause : undefined;
  }
  return false;
}
