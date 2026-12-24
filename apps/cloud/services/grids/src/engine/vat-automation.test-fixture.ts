// Automation "USt berechnen" of the base Code: runs when an invoice is saved and fills
// USt and Brutto from @k2b/stdlib's per-rate calculation (EN 16931 BR-CO-17), so a draft
// shows correct values right after saving. Grids has no VAT feature; this is plain Code.
import { einvoice } from "@k2b/stdlib/finance";
import type { Actor, GridsBase, Row } from "./base";
import { cents, dec } from "./engine.test-fixture";
import { GridsDbError } from "./store";

type Line = { description: string; qty: number; unit_price: number; vat_rate: number };

/** The e-invoice lines for a record, shared with the page "Rechnung ausstellen". */
export const einvoiceLines = (record: Row) =>
  ((record.lines as Line[] | null) ?? []).map((l, i) => ({
    id: String(i + 1),
    name: l.description,
    quantity: dec(l.qty, 3),
    unitPrice: dec(l.unit_price, 4),
    unitCode: "C62" as const,
    taxRate: dec(l.vat_rate, 2),
  }));

/** USt and Brutto in cents, computed per rate by stdlib. Null for an invoice without lines. */
export function vatTotals(record: Row): { vat_total: number; gross_total: number } | null {
  const lines = einvoiceLines(record);
  if (!lines.length) return null;
  const calc = einvoice.calculate(lines);
  if (!calc.ok) throw new GridsDbError(calc.error.message, "einvoice");
  // Grids sums the rounded line nets; stdlib does too. A difference is a bug, never rounded away.
  if (calc.data.netAmount !== dec(record.net_total as number, 2)) throw new GridsDbError("net differs from stdlib", "einvoice");
  return { vat_total: cents(calc.data.taxAmount), gross_total: cents(calc.data.grossAmount) };
}

export type VatRun = "written" | "unchanged" | "final";

/**
 * Trigger: "wenn eine Rechnung gespeichert wird" (record event, table invoice).
 * Its own write is a save too and triggers one more run, which finds nothing to change:
 * the loop ends there. Because every run reads the current record, a run that wrote
 * values for older lines is corrected by the run its own write triggers.
 */
export async function computeVat(grids: GridsBase, actor: Actor, id: number): Promise<VatRun> {
  const record = await grids.get("invoice", id);
  if (!record || record.state === "final") return "final";
  const want = vatTotals(record) ?? { vat_total: null, gross_total: null };
  if (record.vat_total === want.vat_total && record.gross_total === want.gross_total) return "unchanged";
  try {
    await grids.update(actor, "invoice", id, want);
    return "written";
  } catch (e) {
    // Finalised in between: the page already wrote its own values, and the record is locked.
    if (e instanceof GridsDbError && e.code === "locked") return "final";
    throw e;
  }
}
