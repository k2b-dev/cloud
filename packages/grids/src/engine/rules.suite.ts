import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { dryRun, GridsBase, importBase, personLabel } from "./base";
import { metaTables, tableTriggers } from "./ddl";
import {
  anna,
  ben,
  cents,
  convertField,
  dec,
  frozenClock,
  invoicesSchema,
  type Line,
  sampleLines,
  stdlibTotals,
} from "./engine.test-fixture";
import { tablePage } from "./page";
import { type BaseStore, GridsDbError, type Host } from "./store";

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof GridsDbError) return e.code;
    throw e;
  }
};

export function rulesSuite(host: Host) {
  describe(`invoices base on ${host.kind}`, () => {
    let n = 0;
    const fresh = async () => {
      const base = await GridsBase.create(host, `inv${n++}`, invoicesSchema, frozenClock());
      const customer = await base.insert(anna, "customer", {
        name: "Müller Bau GmbH",
        email: "buchhaltung@mueller-bau.example",
        discount: "2,5",
      });
      return { base, customer };
    };
    const draft = (base: GridsBase, customer: number, lines = sampleLines) =>
      base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-11-29", kind: "invoice", lines });
    /** What the Code page does when it issues: USt and Brutto from stdlib per rate, plus the two files. */
    const issue = async (base: GridsBase, id: number) => {
      const r = (await base.get("invoice", id))!;
      const amounts =
        r.vat_total === null
          ? (() => {
              const t = stdlibTotals(r.lines as Line[]);
              return { vat_total: cents(t.taxAmount), gross_total: cents(t.grossAmount) };
            })()
          : {};
      return base.finalise(ben, "invoice", id, { ...amounts, pdf: "file:rechnung.pdf", einvoice: "file:rechnung.xml" });
    };

    test("line × price is rounded per line and summed; USt and Brutto come from stdlib per rate when issuing", async () => {
      const { base, customer } = await fresh();
      const id = await draft(base, customer);
      const inv = (await base.get("invoice", id))!;
      expect((inv.lines as { net: number }[]).map((l) => l.net)).toEqual([21008, 100, 624]);
      expect([inv.net_total, inv.vat_total, inv.gross_total]).toEqual([21732, null, null]);
      const oracle = stdlibTotals(sampleLines);
      expect(dec(inv.net_total as number, 2)).toBe(oracle.netAmount);
      await issue(base, id);
      const done = (await base.get("invoice", id))!;
      expect([dec(done.vat_total as number, 2), dec(done.gross_total as number, 2)]).toEqual([oracle.taxAmount, oracle.grossAmount]);
      expect([done.vat_total, done.gross_total]).toEqual([4055, 25787]);
    });

    test("the base enforces rules on every write path, not only through Grids", async () => {
      const { base, customer } = await fresh();
      const id = await draft(base, customer);
      const raw = (sql: string, params: (string | number)[] = []) => code(base.tx(anna, [{ sql, params }]));
      // Summe must equal its list.
      expect(
        await raw(
          `UPDATE invoice SET net_total = net_total + 1, gross_total = gross_total + 1, revision = revision + 1, updated_at = (SELECT now FROM grids_context), updated_by = 'account:anna' WHERE id = ?`,
          [id],
        ),
      ).toBe("sum");
      // Same-row rule (CHECK): a final record has gross = net + VAT. A draft may lag behind its lines
      // until the "USt berechnen" automation runs again (see automation.test.ts).
      expect(
        await raw(
          `UPDATE invoice SET vat_total = 4055, gross_total = 1, revision = revision + 1, updated_at = (SELECT now FROM grids_context), updated_by = 'account:anna' WHERE id = ?`,
          [id],
        ),
      ).toBe("ok");
      expect(
        await raw(
          `UPDATE invoice SET pdf = 'file:x', einvoice = 'file:x', state = 'final', number = 'RE-2026-00001', finalised_by = 'account:anna', finalised_at = (SELECT now FROM grids_context), revision = revision + 1, updated_at = (SELECT now FROM grids_context), updated_by = 'account:anna' WHERE id = ?`,
          [id],
        ),
      ).toBe("check");
      // List rows are validated against the declared sub-schema.
      expect(
        await raw(
          `UPDATE invoice SET lines = '[{"description":"x","qty":"1","unit_price":1,"vat_rate":700,"net":624},{"description":"y","qty":1000,"unit_price":2110800,"vat_rate":1900,"net":21108}]', revision = revision + 1, updated_at = (SELECT now FROM grids_context), updated_by = 'account:anna' WHERE id = ?`,
          [id],
        ),
      ).toBe("list_lines");
      // References must exist (deferred FK, checked at commit).
      expect(await code(base.insert(anna, "invoice", { customer_id: 999, issue_date: "2026-11-29", kind: "invoice", lines: [] }))).toBe(
        "reference",
      );
      // Unique, required, select and date types.
      expect(await code(base.insert(anna, "customer", { name: "Zweit", email: "buchhaltung@mueller-bau.example" }))).toBe("unique");
      expect(await code(base.insert(anna, "customer", { email: "x@example.org" }))).toBe("required");
      expect(
        await code(base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-02-30", kind: "invoice", lines: [] })),
      ).toBe("check");
      // No actor, no write: forged stamps are refused.
      expect(await code(base.store.transaction([{ sql: `DELETE FROM invoice WHERE id = ?`, params: [id] }]))).toBe("stamp");
      expect(
        await raw(`UPDATE invoice SET updated_by = 'account:mallory', updated_at = (SELECT now FROM grids_context) WHERE id = ?`, [id]),
      ).toBe("stamp");
    });

    test("a new record is not final; finalising takes the next gapless number and locks the record", async () => {
      const { base, customer } = await fresh();
      const a = await draft(base, customer);
      const b = await draft(base, customer);
      const c = await draft(base, customer);
      expect((await base.get("invoice", a))!.state).toBe("draft"); // creating never finalises
      await base.update(anna, "invoice", a, { order_ref: "still editable" });
      await issue(base, a);
      await base.delete(anna, "invoice", b); // drafts have no number, deleting leaves no gap
      await issue(base, c);
      expect((await base.get("invoice", a))!.number).toBe("RE-2026-00001");
      expect((await base.get("invoice", c))!.number).toBe("RE-2026-00002");
      // A forged or skipped number is refused by the base itself.
      const d = await draft(base, customer);
      expect(
        await code(
          base.tx(ben, [
            {
              sql: `UPDATE invoice SET vat_total = 4055, gross_total = 25787, pdf = 'file:x', einvoice = 'file:x', state = 'final', number = 'RE-2026-00009', finalised_by = 'account:ben', finalised_at = (SELECT now FROM grids_context), revision = revision + 1, updated_at = (SELECT now FROM grids_context), updated_by = 'account:ben' WHERE id = ?`,
              params: [d],
            },
          ]),
        ),
      ).toBe("number");
      // Locked: no edit, no delete, also not through raw SQL.
      expect(await code(base.update(anna, "invoice", a, { issue_date: "2026-12-01" }))).toBe("locked");
      expect(await code(base.delete(anna, "invoice", a))).toBe("final_record");
      expect(await code(base.tx(anna, [{ sql: "UPDATE invoice SET order_ref = 'x' WHERE id = ?", params: [a] }]))).toBe("locked");
    });

    test("corrections are reversal records that negate the original and get their own number", async () => {
      const { base, customer } = await fresh();
      const a = await draft(base, customer);
      expect(await code(base.reverse(anna, "invoice", a, { issue_date: "2026-11-30", kind: "reversal" }))).toBe("reversal"); // drafts are edited, not reversed
      await issue(base, a);
      const r = await base.reverse(anna, "invoice", a, { issue_date: "2026-11-30", kind: "reversal" });
      const [orig, rev] = [(await base.get("invoice", a))!, (await base.get("invoice", r))!];
      expect([rev.net_total, rev.vat_total, rev.gross_total]).toEqual([-21732, -4055, -25787]);
      expect(rev.gross_total).toBe(-(orig.gross_total as number));
      await issue(base, r);
      expect((await base.get("invoice", r))!.number).toBe("RE-2026-00002");
      expect(await code(base.reverse(anna, "invoice", a, { issue_date: "2026-12-01", kind: "reversal" }))).toBe("unique"); // one reversal per invoice
      // A reversal whose totals do not negate the original is refused.
      const tampered = sampleLines.map((l) => ({ ...l, qty: -l.qty + 1 }));
      expect(
        await code(
          base.insert(anna, "invoice", {
            customer_id: customer,
            issue_date: "2026-12-01",
            kind: "reversal",
            reverses_id: r,
            lines: tampered,
          }),
        ),
      ).toBe("reversal");
    });

    test("every change writes an append-only audit row with actor and before/after images", async () => {
      const { base, customer } = await fresh();
      const a = await draft(base, customer);
      await base.update(anna, "invoice", a, { order_ref: "PO-77" });
      await issue(base, a);
      const rows = await base.audit("invoice", a);
      expect(rows.map((r) => [r.op, r.actor])).toEqual([
        ["insert", "account:anna"],
        ["update", "account:anna"],
        ["update", "account:ben"],
      ]);
      const last = JSON.parse(rows[2]!.after as string);
      expect([last.state, last.number, last.finalised_by]).toEqual(["final", "RE-2026-00001", "account:ben"]);
      expect(JSON.parse(rows[1]!.before as string).order_ref).toBeNull();
      // Callers cannot address the audit at all; the base itself refuses changes on every connection.
      expect(await code(base.tx(anna, [{ sql: "UPDATE grids_audit SET actor = 'x'" }]))).toBe("statement");
      expect(await code(base.store.transaction([{ sql: "UPDATE grids_audit SET actor = 'x'" }]))).toBe("audit_append_only");
      expect(await code(base.store.transaction([{ sql: "DELETE FROM grids_audit" }]))).toBe("audit_append_only");
    });

    test("fields and finalising in one step: the PDF a Code page renders is stored and locked with the record", async () => {
      const { base, customer } = await fresh();
      const a = await draft(base, customer);
      // Without the required file nothing happens and no number is used.
      expect(await code(base.finalise(ben, "invoice", a))).toBe("required_before_finalise");
      // A patch that breaks a rule rolls back the whole step.
      expect(
        await code(
          base.finalise(ben, "invoice", a, {
            vat_total: 4055,
            gross_total: 25787,
            pdf: "file:x.pdf",
            einvoice: "file:x.xml",
            order_ref: "x".repeat(101),
          }),
        ),
      ).toBe("check");
      expect((await base.get("invoice", a))!.state).toBe("draft");
      await base.finalise(ben, "invoice", a, {
        vat_total: 4055,
        gross_total: 25787,
        pdf: "file:re-2026-00001.pdf",
        einvoice: "file:re-2026-00001.xml",
      });
      const done = (await base.get("invoice", a))!;
      expect([done.state, done.number, done.pdf]).toEqual(["final", "RE-2026-00001", "file:re-2026-00001.pdf"]);
      expect(await code(base.update(anna, "invoice", a, { pdf: "file:other.pdf" }))).toBe("locked");
      const audit = await base.audit("invoice", a);
      expect(audit.length).toBe(2); // insert, then one update that stored the file and finalised
    });

    test("Person stores plain user and group ids; deleted ones keep their id and read as deleted", async () => {
      const { base, customer } = await fresh();
      const id = await base.insert(anna, "invoice", {
        customer_id: customer,
        issue_date: "2026-11-29",
        kind: "invoice",
        lines: [],
        assignees: ["account:anna", "group:buero", "account:gone"],
      });
      expect((await base.get("invoice", id))!.assignees).toEqual(["account:anna", "group:buero", "account:gone"]);
      expect(await code(base.update(anna, "invoice", id, { assignees: ["anna"] }))).toBe("person_assignees");
      const directory = new Map([["account:anna", "Anna Roth"]]);
      expect(["account:anna", "group:buero", "account:gone"].map((p) => personLabel(p, directory))).toEqual([
        "Anna Roth",
        "Gelöschte Gruppe",
        "Gelöschte Person",
      ]);
    });

    test("search covers columns and embedded list text (FTS5, diacritics folded)", async () => {
      const { base, customer } = await fresh();
      const a = await draft(base, customer);
      await draft(base, customer, [{ description: "Server-Miete", qty: 1000, unit_price: 100000, vat_rate: 1900 }]);
      expect((await tablePage(base, "invoice", { search: "kaffee" })).rows.map((r) => r.id)).toEqual([a]);
      expect((await tablePage(base, "invoice", { search: "buro" })).rows.map((r) => r.id)).toEqual([a]);
      expect((await tablePage(base, "customer", { search: "muller" })).rows.map((r) => r.id)).toEqual([customer]);
    });

    test("a search is the words a person typed, never FTS syntax: '-', '\"', '*' and OR are text", async () => {
      const { base, customer } = await fresh();
      const a = await draft(base, customer);
      const b = await draft(base, customer, [{ description: "Server-Miete", qty: 1000, unit_price: 100000, vat_rate: 1900 }]);
      const ids = async (search: string) => (await tablePage(base, "invoice", { search })).rows.map((r) => r.id);
      expect(await ids("gibt-es-nicht")).toEqual([]);
      expect(await ids("server-miete")).toEqual([b]);
      expect(await ids('"kaffee')).toEqual([a]);
      expect(await ids('kaffee"')).toEqual([a]);
      expect(await ids("*")).toEqual([]);
      expect(await ids("kaff*")).toEqual([]);
      // every word is held by the record: OR is a word, not an operator
      expect(await ids("kaffee OR server")).toEqual([]);
      expect(await ids("NEAR(kaffee server)")).toEqual([]);
      await expect(tablePage(base, "invoice", { search: "   " })).rejects.toThrow("a search names a word");
    });

    test("a type-changing schema step has a dry run, a backup, and never touches finalised data", async () => {
      const { base, customer } = await fresh();
      await base.insert(anna, "customer", { name: "B", discount: "10" });
      await base.insert(anna, "customer", { name: "C" });
      const bad = await base.insert(anna, "customer", { name: "D", discount: "zehn" });
      const step = {
        op: "change_type" as const,
        table: "customer",
        field: "discount",
        to: { name: "discount", type: "decimal" as const, scale: 2, unit: "%" },
      };

      const report = await dryRun(base, step);
      expect([report.rows, report.converted, report.empty, report.failed]).toEqual([4, 2, 1, [{ id: bad, value: "zehn" }]]);
      expect(report.blocked).toBeNull();
      expect(await code(convertField(base, anna, step, { backupName: "pre_v2" }))).toBe("conversion");

      await base.update(anna, "customer", bad, { discount: "10.5" });
      let backup: BaseStore | undefined;
      const duplicate = base.store.duplicate.bind(base.store);
      const copy = spyOn(base.store, "duplicate").mockImplementation(async (name) => {
        backup = await duplicate(name);
        return backup;
      });
      try {
        const applied = await convertField(base, anna, step, { backupName: "pre_v2" });
        expect(applied.preview.conversions[0]?.convertible).toBe(3);
      } finally {
        copy.mockRestore();
      }
      expect((await tablePage(base, "customer", { sort: { field: "id", direction: "asc" } })).rows.map((r) => r.discount)).toEqual([
        250,
        1000,
        null,
        1050,
      ]);
      if (!backup) throw new Error("schema change did not take its backup");
      const [old] = await backup.query("SELECT discount FROM customer WHERE id = ?", [customer]);
      expect(old!.discount).toBe("2,5"); // backup keeps the previous version
      const [mig] = await base.store.query("SELECT version, actor FROM grids_migrations");
      expect(mig).toEqual({ version: 2, actor: "account:anna" });
      // Regenerated triggers still guard the changed table; the column is a STRICT INTEGER now.
      await base.update(anna, "customer", customer, { discount: 300 });
      const audit = await base.audit("customer", customer);
      expect(JSON.parse(audit.at(-1)!.after as string).discount).toBe(300);
      expect(
        await code(
          base.tx(anna, [
            {
              sql: "UPDATE customer SET discount = 'x', revision = revision + 1, updated_at = (SELECT now FROM grids_context), updated_by = 'account:anna'",
            },
          ]),
        ),
      ).toBe("sql");

      // Same kind of step on a table with finalised values is blocked in the dry run.
      const inv = await draft(base, customer);
      await base.update(anna, "invoice", inv, { order_ref: "4711" });
      await issue(base, inv);
      const blocked = await dryRun(base, {
        op: "change_type",
        table: "invoice",
        field: "order_ref",
        to: { name: "order_ref", type: "integer" },
      });
      expect(blocked.blocked).toBe("1 finalisierte Datensätze enthalten Werte in order_ref");
    });

    test("export → import roundtrip keeps data, numbers, locks, audit and search; executable schema is rebuilt", async () => {
      const { base, customer } = await fresh();
      const a = await draft(base, customer);
      await issue(base, a);
      const b = await draft(base, customer);
      const file = await base.store.exportFile();

      // A hostile file: extra trigger and a broken sum. Import rebuilds triggers and rejects the sum.
      const hostile = Database.deserialize(file);
      hostile.run("CREATE TRIGGER evil AFTER INSERT ON customer BEGIN DELETE FROM grids_meta; END");
      const clean = await importBase(host, `imp${n++}`, new Uint8Array(hostile.serialize()), frozenClock(), { bytes: 64 * 1024 * 1024 });
      const triggers = (await clean.store.query("SELECT name FROM sqlite_schema WHERE type = 'trigger' ORDER BY name")).map((r) => r.name);
      const expected = [
        ...metaTables.flatMap((sql) => /^CREATE TRIGGER (\w+)/.exec(sql)?.[1] ?? []),
        ...invoicesSchema.tables.flatMap((t) => tableTriggers(t, invoicesSchema).map((x) => x.name)),
      ].sort();
      expect(triggers).toEqual(expected);
      // Someone edits the file outside Grids: drop its guards and break a sum.
      for (const tr of tableTriggers(invoicesSchema.tables[1]!, invoicesSchema)) hostile.run(`DROP TRIGGER ${tr.name}`);
      hostile.run("UPDATE invoice SET net_total = 1, gross_total = 1 + vat_total WHERE id = " + b);
      expect(
        await code(importBase(host, `imp${n++}`, new Uint8Array(hostile.serialize()), frozenClock(), { bytes: 64 * 1024 * 1024 })),
      ).toBe("import");

      const copy = await importBase(host, `imp${n++}`, file, frozenClock(), { bytes: 64 * 1024 * 1024 });
      for (const t of ["customer", "invoice", "grids_audit", "grids_sequences", "grids_meta"]) {
        const source = await base.store.query(`SELECT * FROM ${t} ORDER BY 1`);
        expect(await copy.store.query(`SELECT * FROM ${t} ORDER BY 1`)).toEqual(
          source.map((row) => (t === "grids_meta" && row.key === "table_lifetimes" ? { ...row, value: "partial" } : row)),
        );
      }
      expect(await code(copy.update(anna, "invoice", a, { order_ref: "x" }))).toBe("locked");
      await issue(copy, b);
      expect((await copy.get("invoice", b))!.number).toBe("RE-2026-00002");
      expect(
        (await tablePage(copy, "invoice", { search: "kaffee", sort: { field: "id", direction: "asc" } })).rows.map((r) => r.id),
      ).toEqual([a, b]);
    });
  });
}
