import { redirect } from "next/navigation";

/** The audit trail moved to /ledger (filters, paging, CSV). Old links still work. */
export default function ActivityPage() {
  redirect("/ledger");
}
