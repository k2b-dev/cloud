import { describe, expect, test } from "bun:test";
import { einvoice } from "@k2b/stdlib/finance";
import { GridsBase } from "./base";
import { anna, ben, dec, frozenClock, invoicesSchema, sampleLines } from "./engine.test-fixture";
import { type FileStore, issueInvoice } from "./invoice-recipe.test-fixture";
import type { GridsDbError, Host } from "./store";

/** In-memory stand-in for Grids file storage: upload returns a reference. */
function memoryFiles() {
  const blobs = new Map<string, Uint8Array>();
  const store: FileStore = {
    async upload(bytes, name) {
      const ref = `file:${blobs.size + 1}:${name}`;
      blobs.set(ref, bytes);
      return ref;
    },
  };
  return { blobs, store };
}

const seller = {
  name: "Werkstatt Lindenstraße GmbH",
  vatId: "DE123456789",
  address: { line1: "Lindenstraße 4", city: "Ulm", postalCode: "89073", countryCode: "DE" },
};
const payment = { iban: "DE89370400440532013000", accountName: "Werkstatt Lindenstraße GmbH" };
const pdfStub = async (html: string) => new TextEncoder().encode(`%PDF-1.7 ${html}`);

export function recipeSuite(host: Host) {
  describe(`recipe "Rechnung ausstellen" on ${host.kind}`, () => {
    let n = 0;
    const fresh = async () => {
      const grids = await GridsBase.create(host, `rcp${n++}`, invoicesSchema, frozenClock());
      const customer = await grids.insert(anna, "customer", {
        name: "Mia Lindqvist",
        street: "Am Markt 2",
        postal_code: "10115",
        city: "Berlin",
        country: "DE",
      });
      const draft = () =>
        grids.insert(anna, "invoice", {
          customer_id: customer,
          issue_date: "2026-11-30",
          kind: "invoice",
          lines: sampleLines,
          order_ref: "PO-77",
        });
      return { grids, draft };
    };

    test("reads the record, builds e-invoice and PDF, attaches both and finalises in one step", async () => {
      const { grids, draft } = await fresh();
      const id = await draft();
      const files = memoryFiles();
      const result = await issueInvoice({ grids, actor: ben, files: files.store, renderPdf: pdfStub, seller, payment }, id);
      expect(result).toEqual({ number: "RE-2026-00001", attempts: 1 });
      const rec = (await grids.get("invoice", id))!;
      expect([rec.state, rec.number]).toEqual(["final", "RE-2026-00001"]);
      // The attached e-invoice carries the number and the same totals as the record.
      const xml = new TextDecoder().decode(files.blobs.get(rec.einvoice as string)!);
      const parsed = einvoice.parseXml(xml);
      if (!parsed.ok) throw new Error(parsed.error.message);
      expect(parsed.data.invoice.number).toBe("RE-2026-00001");
      expect(parsed.data.invoice.totals?.grossAmount).toBe(dec(rec.gross_total as number, 2));
      expect(new TextDecoder().decode(files.blobs.get(rec.pdf as string)!)).toStartWith("%PDF");
      // Files are locked with the record.
      expect(
        await grids.update(anna, "invoice", id, { pdf: "file:other.pdf" }).then(
          () => "ok",
          (e: GridsDbError) => e.code,
        ),
      ).toBe("locked");
    });

    test("if someone finalises in between, the recipe renders again with the next number; no gap", async () => {
      const { grids, draft } = await fresh();
      const a = await draft();
      const b = await draft();
      const files = memoryFiles();
      let interfered = false;
      const renderPdf = async (html: string) => {
        if (!interfered) {
          interfered = true;
          await grids.finalise(anna, "invoice", b, { vat_total: 4055, gross_total: 25787, pdf: "file:b.pdf", einvoice: "file:b.xml" });
        }
        return pdfStub(html);
      };
      const result = await issueInvoice({ grids, actor: ben, files: files.store, renderPdf, seller, payment }, a);
      expect(result).toEqual({ number: "RE-2026-00002", attempts: 2 });
      expect((await grids.get("invoice", b))!.number).toBe("RE-2026-00001");
      const xml = new TextDecoder().decode(files.blobs.get((await grids.get("invoice", a))!.einvoice as string)!);
      expect(xml).toContain("RE-2026-00002");
      // The first attempt's two uploads stay unattached; file storage cleans them up later.
      expect(files.blobs.size).toBe(4);
    });

    test("only declared fields are written; grids_ and _ names are refused", async () => {
      const { grids, draft } = await fresh();
      const id = await draft();
      for (const field of ["grids_meta", "_meta", "meta", "state"])
        expect(
          await grids.update(anna, "invoice", id, { [field]: "x" }).then(
            () => "ok",
            (e: GridsDbError) => e.code,
          ),
        ).toBe("field");
    });
  });
}
