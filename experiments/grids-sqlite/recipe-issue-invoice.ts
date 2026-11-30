// Code-page recipe "Rechnung ausstellen", written against the Grids API calls a
// Code page would get. Grids stores files; this recipe creates them.
import { einvoice, type Invoice } from "@k2b/stdlib/finance";
import { validateInvoiceXml } from "@k2b/stdlib/finance/validate";
import { GridsDbError } from "./exec";
import { cents, dec } from "./fixtures";
import type { Actor, GridsBase } from "./grids";

/** Files are uploaded first and attached by reference in the finalising update. */
export type FileStore = { upload(bytes: Uint8Array, name: string, type: string): Promise<string> };
export type IssueDeps = {
  grids: GridsBase;
  actor: Actor;
  files: FileStore;
  /** Gotenberg in production: HTML in, PDF out. */
  renderPdf(html: string): Promise<Uint8Array>;
  seller: Invoice["seller"];
  payment: Invoice["payment"];
};

type Line = { description: string; qty: number; unit_price: number; vat_rate: number; net: number };
const format = "zugferd-2.5-en16931" as const;

export async function issueInvoice(deps: IssueDeps, id: number): Promise<{ number: string; attempts: number }> {
  const { grids, actor, files } = deps;
  for (let attempt = 1; attempt <= 3; attempt++) {
    // 1. Read the record and its customer.
    const record = await grids.get("invoice", id);
    if (!record) throw new GridsDbError("not found", "not_found");
    if (record.state === "final") throw new GridsDbError("already final", "locked");
    const customer = (await grids.get("customer", record.customer_id as number))!;
    // 2. The number this invoice will get if nobody finalises in between.
    const number = await grids.nextNumber("invoice");
    // 3. Build the e-invoice with @k2b/stdlib and check it against Grids' own totals.
    const invoice: Invoice = {
      kind: record.reverses_id ? "creditNote" : "invoice",
      number,
      invoiceDate: record.issue_date as string,
      dueDate: new Date(Date.parse(`${record.issue_date}T00:00:00Z`) + 14 * 86_400_000).toISOString().slice(0, 10),
      currency: "EUR",
      seller: deps.seller,
      buyer: {
        name: customer.name as string,
        vatId: (customer.vat_id as string | null) ?? "",
        address: {
          line1: (customer.street as string | null) ?? "",
          city: customer.city as string,
          postalCode: customer.postal_code as string,
          countryCode: (customer.country as string | null) ?? "DE",
        },
      },
      buyerReference: (record.order_ref as string | null) ?? number,
      payment: deps.payment,
      lines: (record.lines as Line[]).map((l, i) => ({
        id: String(i + 1),
        name: l.description,
        quantity: dec(l.qty, 3),
        unitPrice: dec(l.unit_price, 4),
        unitCode: "C62" as const,
        taxRate: dec(l.vat_rate, 2),
      })),
    };
    const calc = einvoice.calculate(invoice.lines);
    if (!calc.ok) throw new GridsDbError(calc.error.message, "einvoice");
    const { lines, ...totals } = calc.data;
    // Grids sums the rounded line nets; stdlib does too. USt and Brutto come only from stdlib (per rate, BR-CO-17).
    if (totals.netAmount !== dec(record.net_total as number, 2)) throw new GridsDbError("net differs from the e-invoice", "einvoice");
    const xml = einvoice.serialize({ ...invoice, lines, totals }, { format });
    if (!xml.ok) throw new GridsDbError(`${xml.error.message} ${JSON.stringify(xml.error)}`, "einvoice");
    const valid = await validateInvoiceXml(xml.data.xml, { format });
    if (!valid.ok) throw new GridsDbError(valid.error.message, "einvoice");
    // 4. Render the PDF, upload both files.
    const pdf = await deps.renderPdf(`<h1>Rechnung ${number}</h1>`);
    const pdfRef = await files.upload(pdf, `${number}.pdf`, "application/pdf");
    const xmlRef = await files.upload(xml.data.bytes, `${number}.xml`, "application/xml");
    // 5. Attach both and finalise in one transaction, only if the number is still free.
    try {
      await grids.update(
        actor,
        "invoice",
        id,
        { vat_total: cents(totals.taxAmount), gross_total: cents(totals.grossAmount), pdf: pdfRef, einvoice: xmlRef },
        { finalize: true, expectNumber: number },
      );
      return { number, attempts: attempt };
    } catch (e) {
      if (e instanceof GridsDbError && e.code === "number_changed") continue;
      throw e;
    }
  }
  throw new GridsDbError("the number kept changing", "number_changed");
}
