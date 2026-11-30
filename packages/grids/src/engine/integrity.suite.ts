import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { applyChange, dryRun, GridsBase, importBase } from "./base";
import { anna, ben, frozenClock, invoicesSchema, sampleLines } from "./engine.test-fixture";
import { type BaseStore, GridsDbError, type Host } from "./store";

const code = async (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof GridsDbError ? e.code : Promise.reject(e)),
  );
const issued = { vat_total: 4055, gross_total: 25787, pdf: "file:re.pdf", einvoice: "file:re.xml" };

/** Invariants that hold on every write path also hold for a base that arrives as a file or changes its schema. */
export function integritySuite(host: Host) {
  describe(`integrity across import and schema change on ${host.kind}`, () => {
    let n = 0;
    const fresh = async () => {
      const base = await GridsBase.create(host, `int${n++}`, invoicesSchema, frozenClock());
      const customer = await base.insert(anna, "customer", { name: "Mia Lindqvist", discount: "999999999999999" });
      const invoice = await base.insert(anna, "invoice", {
        customer_id: customer,
        issue_date: "2026-11-30",
        kind: "invoice",
        lines: sampleLines,
        order_ref: "77",
      });
      return { base, customer, invoice };
    };
    /** The exported file, changed the way someone with the file could change it. */
    const tampered = async (base: GridsBase, sql: string[]) => {
      const db = Database.deserialize(await base.store.exportFile());
      for (const t of db.query("SELECT name FROM sqlite_schema WHERE type = 'trigger'").all() as { name: string }[])
        db.run(`DROP TRIGGER "${t.name}"`);
      for (const s of sql) db.run(s);
      return new Uint8Array(db.serialize());
    };

    test("import refuses a finalised record without the fields finalising requires", async () => {
      const { base, invoice } = await fresh();
      await base.finalise(ben, "invoice", invoice, issued);
      const file = await tampered(base, [`UPDATE invoice SET pdf = NULL WHERE id = ${invoice}`]);
      expect(await code(importBase(host, `int${n++}`, file, frozenClock()))).toBe("import");
    });

    test("import refuses numbers that do not match the gapless sequence", async () => {
      const { base, invoice } = await fresh();
      await base.finalise(ben, "invoice", invoice, issued);
      const file = await tampered(base, ["UPDATE grids_sequences SET next = 1"]);
      expect(await code(importBase(host, `int${n++}`, file, frozenClock()))).toBe("import");
    });

    test("import refuses list rows the list's own rules refuse", async () => {
      const { base, invoice } = await fresh();
      const file = await tampered(base, [`UPDATE invoice SET lines = json_set(lines, '$[0].qty', 'viel') WHERE id = ${invoice}`]);
      expect(await code(importBase(host, `int${n++}`, file, frozenClock()))).toBe("import");
    });

    test("a conversion that would not fit is a failed value in the preview, never a clamped one", async () => {
      const { base, customer } = await fresh();
      const step = {
        op: "change_type" as const,
        table: "customer",
        field: "discount",
        to: { name: "discount", type: "decimal" as const, scale: 4 },
      };
      const report = await dryRun(base, step);
      expect(report.failed.map((f) => f.id)).toEqual([customer]);
      expect(report.converted).toBe(0);
      expect(await code(applyChange(base, anna, step, { backupName: "pre" }))).toBe("conversion");
      expect((await base.get("customer", customer))!.discount).toBe("999999999999999");
    });

    test("a record finalised while the change runs blocks the change; its values stay untouched", async () => {
      const { base, invoice } = await fresh();
      // Finalising happens between the preview and the change itself: during the backup copy.
      const racing: BaseStore = {
        name: base.store.name,
        transaction: (s) => base.store.transaction(s),
        query: (sql, params) => base.store.query(sql, params),
        exportFile: () => base.store.exportFile(),
        duplicate: async (target) => {
          await base.finalise(ben, "invoice", invoice, issued);
          return base.store.duplicate(target);
        },
      };
      const view = new GridsBase(racing, invoicesSchema, frozenClock());
      const step = {
        op: "change_type" as const,
        table: "invoice",
        field: "order_ref",
        to: { name: "order_ref", type: "integer" as const },
      };
      expect((await dryRun(view, step)).blocked).toBeNull();
      expect(await code(applyChange(view, anna, step, { backupName: "pre" }))).toBe("blocked");
      const after = (await base.get("invoice", invoice))!;
      expect([after.state, after.order_ref]).toEqual(["final", "77"]);
    });
  });
}
