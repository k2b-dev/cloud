import { describe, expect, spyOn, test } from "bun:test";
import { GridsBase, importBase } from "../../engine/base";
import { frozenClock } from "../../engine/engine.test-fixture";
import { tablePage } from "../../engine/page";
import type { Host } from "../../engine/store";
import { baseTemplate, installTemplate } from ".";
import { receiptsSuite } from "./belege.suite";
import { crmSuite } from "./crm.suite";
import { inventorySuite } from "./inventar.suite";
import { projectsSuite } from "./projekte.suite";
import { appointmentsSuite } from "./termine.suite";

export function templatesSuite(host: Host) {
  crmSuite(host);
  inventorySuite(host);
  projectsSuite(host);
  receiptsSuite(host);
  appointmentsSuite(host);
  describe(`base templates on ${host.kind}`, () => {
    const actor = { id: "account:template-creator" };
    let serial = 0;
    const name = () => `template_${++serial}`;

    for (const examples of [false, true])
      test(`invoice template installs with examples=${examples}, retains metadata on import and reads table pages in one query`, async () => {
        const template = baseTemplate("rechnungen", "de", "UTC")!;
        const started = performance.now();
        const base = await GridsBase.create(host, name(), template.schema, frozenClock());
        const writes = spyOn(base.store, "transaction");
        const installationReads = spyOn(base.store, "query");
        await installTemplate(base, actor, template, examples);
        console.info(
          `invoice template ${host.kind}, examples=${examples}: ${Math.round(performance.now() - started)} ms, ${writes.mock.calls.length} installation transactions`,
        );
        expect(writes).toHaveBeenCalledTimes(examples ? 10 : 1);
        expect(installationReads).not.toHaveBeenCalled();
        installationReads.mockRestore();
        writes.mockRestore();
        expect(base.schema).toEqual(template.schema);
        for (const table of base.schema.tables) {
          const records = (await tablePage(base, table.name, {})).rows;
          expect(records).toHaveLength(examples ? template.examples.filter((r) => r.table === table.name).length : 0);
          expect(records.every((r) => r.created_by === actor.id && r.updated_by === actor.id)).toBe(true);
        }
        const views = await base.store.query("SELECT table_name, name, kind, config FROM grids_views ORDER BY id");
        expect(views).toEqual(
          template.views.map((v) => ({ table_name: v.table, name: v.name, kind: v.kind, config: JSON.stringify(v.config) })),
        );
        for (const display of template.displays) {
          expect(await base.store.query("SELECT value FROM grids_meta WHERE key = ?", [`display:${display.table}`])).toEqual([
            { value: JSON.stringify(display.value) },
          ]);
        }
        const reads = spyOn(base.store, "query");
        for (const table of base.schema.tables) {
          reads.mockClear();
          await tablePage(base, table.name, {});
          expect(reads).toHaveBeenCalledTimes(1);
        }
        reads.mockRestore();
        const audit = await base.store.query("SELECT actor, op FROM grids_audit ORDER BY id");
        expect(audit).toHaveLength(examples ? 9 : 0);
        expect(audit.every((r) => r.actor === actor.id && r.op === "insert")).toBe(true);
        if (examples) expect(await base.get("rechnungen", 1)).toMatchObject({ netto: 10000, brutto: 11900, bezahlt: 5000, offen: 6900 });
        const imported = await importBase(host, name(), await base.store.exportFile(), frozenClock(), { bytes: 16 * 1024 * 1024 });
        const code = await base.store.query("SELECT value FROM grids_meta WHERE key='template_code'");
        expect(code).toEqual([{ value: JSON.stringify(template.code) }]);
        expect(await imported.store.query("SELECT value FROM grids_meta WHERE key='template_code'")).toEqual(code);
        expect(imported.schema).toEqual(base.schema);
        expect(await imported.store.query("SELECT table_name, name, kind, config FROM grids_views ORDER BY id")).toEqual(views);
        expect(await imported.store.query("SELECT actor, op FROM grids_audit ORDER BY id")).toEqual(audit);
        for (const table of base.schema.tables)
          expect((await tablePage(imported, table.name, {})).rows).toEqual((await tablePage(base, table.name, {})).rows);
      }, 30_000);

    test("invoice template rules protect dates, totals, finalization and reversal on ordinary writes", async () => {
      const template = baseTemplate("rechnungen", "en", "UTC")!;
      const base = await GridsBase.create(host, name(), template.schema, frozenClock());
      await installTemplate(base, actor, template, true);
      expect(await base.get("kunden", 1)).toMatchObject({ name: "Küche Lindqvist" });
      expect(await base.get("rechnungen", 1)).toMatchObject({
        bestellnummer: "EXAMPLE-1",
        positionen: [{ bezeichnung: "Workshop service" }],
      });
      expect(await base.get("zahlungen", 1)).toMatchObject({ notiz: "Example payment" });
      await expect(base.update(actor, "rechnungen", 1, { faellig: "2026-11-30" })).rejects.toMatchObject({ code: "check" });
      await expect(base.finalise(actor, "rechnungen", 1, { ust: 1, brutto: 11900 })).rejects.toMatchObject({ code: "check" });
      await base.finalise(actor, "rechnungen", 1, {});
      expect(await base.get("rechnungen", 1)).toMatchObject({ nr: "RE-00001", state: "final" });
      await expect(base.update(actor, "rechnungen", 1, { bestellnummer: "changed" })).rejects.toMatchObject({ code: "locked" });
      const status = await base.insert(actor, "mahnstatus", { rechnung: 1, stufe: "Payment reminder" });
      await base.update(actor, "mahnstatus", status, { stufe: "First dunning notice", naechster_schritt: "Check payment" });
      expect(await base.get("mahnstatus", status)).toMatchObject({
        rechnung: 1,
        stufe: "First dunning notice",
        naechster_schritt: "Check payment",
      });
      await expect(base.insert(actor, "mahnstatus", { rechnung: 1, stufe: "Payment reminder" })).rejects.toMatchObject({ code: "unique" });
      await expect(base.insert(actor, "mahnstatus", { rechnung: 999, stufe: "Payment reminder" })).rejects.toThrow();
      expect(await base.get("rechnungen", 1)).toMatchObject({ nr: "RE-00001", state: "final" });
      const restored = await importBase(host, name(), await base.store.exportFile(), frozenClock(), { bytes: 16 * 1024 * 1024 });
      expect(await restored.get("mahnstatus", status)).toEqual(await base.get("mahnstatus", status));
      const reversal = await base.reverse(actor, "rechnungen", 1, {});
      expect(await base.get("rechnungen", reversal)).toMatchObject({ reverses_id: 1, netto: -10000, brutto: -11900, ust: -1900 });
    });
  });
}
