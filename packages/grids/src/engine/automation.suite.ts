import { describe, expect, test } from "bun:test";
import { type Actor, GridsBase } from "./base";
import { anna, frozenClock, invoicesSchema, sampleLines } from "./engine.test-fixture";
import { issueInvoice } from "./invoice-recipe.test-fixture";
import type { Host } from "./store";
import { computeVat, type VatRun, vatTotals } from "./vat-automation.test-fixture";

/** The base's service account "Code von Werkstatt". */
const code: Actor = { id: "account:code-werkstatt-7f3a" };

const issueDeps = (grids: GridsBase) => ({
  grids,
  actor: anna,
  files: { upload: async (_: Uint8Array, name: string) => `file:${name}` },
  renderPdf: async (html: string) => new TextEncoder().encode(`%PDF-1.7 ${html}`),
  seller: {
    name: "Werkstatt Lindenstraße GmbH",
    vatId: "DE123456789",
    address: { line1: "Lindenstraße 4", city: "Ulm", postalCode: "89073", countryCode: "DE" },
  },
  payment: { iban: "DE89370400440532013000", accountName: "Werkstatt Lindenstraße GmbH" },
});

export function automationSuite(host: Host) {
  describe(`automation "USt berechnen" on ${host.kind}`, () => {
    let n = 0;
    const fresh = async () => {
      const grids = await GridsBase.create(host, `auto${n++}`, invoicesSchema, frozenClock());
      const customer = await grids.insert(anna, "customer", { name: "Mia Lindqvist", postal_code: "10115", city: "Berlin", country: "DE" });
      const id = await grids.insert(anna, "invoice", {
        customer_id: customer,
        issue_date: "2026-11-30",
        kind: "invoice",
        lines: sampleLines,
      });
      /** One save event: runs the automation, and once more for each of its own writes. */
      const saved = async () => {
        const runs: VatRun[] = [];
        for (let i = 0; i < 5; i++) {
          runs.push(await computeVat(grids, code, id));
          if (runs.at(-1) !== "written") return runs;
        }
        throw new Error(`no end: ${runs.join(", ")}`);
      };
      return { grids, id, saved };
    };
    const values = async (grids: GridsBase, id: number) => {
      const r = (await grids.get("invoice", id))!;
      return [r.net_total, r.vat_total, r.gross_total];
    };

    test("after saving, the draft shows USt and Brutto; the automation's own save ends the loop", async () => {
      const { grids, id, saved } = await fresh();
      expect(await values(grids, id)).toEqual([21732, null, null]);
      expect(await saved()).toEqual(["written", "unchanged"]);
      expect(await values(grids, id)).toEqual([21732, 4055, 25787]);
      // The record view's note "berechnet von Code von Werkstatt" comes from the audit log.
      const last = (await grids.audit("invoice", id)).at(-1)!;
      expect(last.actor).toBe(code.id);
    });

    test("editing lines saves even while USt is older; the next run corrects it", async () => {
      const { grids, id, saved } = await fresh();
      await saved();
      await grids.update(anna, "invoice", id, { lines: sampleLines.slice(0, 1) });
      const [net, vat, gross] = await values(grids, id);
      expect([vat, gross]).toEqual([4055, 25787]);
      expect(await saved()).toEqual(["written", "unchanged"]);
      const want = vatTotals((await grids.get("invoice", id))!)!;
      expect(await values(grids, id)).toEqual([net, want.vat_total, want.gross_total]);
      expect(want.gross_total).toBe((net as number) + want.vat_total);
    });

    test("a late run never overwrites the person's lines, and its stale values are corrected", async () => {
      const { grids, id, saved } = await fresh();
      const old = (await grids.get("invoice", id))!;
      await grids.update(anna, "invoice", id, { lines: sampleLines.slice(0, 2) });
      // A run that read the record before Anna's edit writes values for the old lines.
      await grids.update(code, "invoice", id, vatTotals(old)!);
      const now = (await grids.get("invoice", id))!;
      expect((now.lines as unknown[]).length).toBe(2);
      expect(now.gross_total).not.toBe((now.net_total as number) + (now.vat_total as number));
      // Its write is a save; that run reads the current record and fixes the values.
      expect(await saved()).toEqual(["written", "unchanged"]);
      const fixed = (await grids.get("invoice", id))!;
      expect(fixed.gross_total).toBe((fixed.net_total as number) + (fixed.vat_total as number));
    });

    test("paused: the draft shows – and the page still issues with its own calculation", async () => {
      const { grids, id } = await fresh();
      expect(await values(grids, id)).toEqual([21732, null, null]);
      expect(await issueInvoice(issueDeps(grids), id)).toEqual({ number: "RE-2026-00001", attempts: 1 });
      expect(await values(grids, id)).toEqual([21732, 4055, 25787]);
    });

    test("paused after an edit: the draft keeps older values until the page issues with correct ones", async () => {
      const { grids, id, saved } = await fresh();
      await saved();
      await grids.update(anna, "invoice", id, { lines: sampleLines.slice(0, 1) });
      const draft = (await grids.get("invoice", id))!;
      expect(draft.gross_total).not.toBe((draft.net_total as number) + (draft.vat_total as number));
      await issueInvoice(issueDeps(grids), id);
      const done = (await grids.get("invoice", id))!;
      expect([done.state, done.vat_total, done.gross_total]).toEqual(["final", vatTotals(done)!.vat_total, vatTotals(done)!.gross_total]);
    });

    test("a run on a finalised invoice changes nothing", async () => {
      const { grids, id, saved } = await fresh();
      await saved();
      await issueInvoice(issueDeps(grids), id);
      expect(await saved()).toEqual(["final"]);
    });
  });
}
