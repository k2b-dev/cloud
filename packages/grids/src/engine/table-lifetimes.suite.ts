import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { GridsBase, importBase } from "./base";
import { anna, frozenClock } from "./engine.test-fixture";
import type { Table } from "./model";
import { applySchema, continueAuditAfter, RESTORE_HEAD_SQL, recordRestore } from "./schema-change";
import type { Host } from "./store";
import { activeTableIdentity, auditTableIdentity, tableLifetimes } from "./table-lifetimes";

export function tableLifetimesSuite(host: Host) {
  describe(`table incarnations on ${host.kind}`, () => {
    let serial = 0;
    const table: Table = { name: "entry", label: "Entries", fields: [{ name: "title", type: "text" }], rules: {} };
    const fresh = () => GridsBase.create(host, `identity${serial++}`, { version: 1, tables: [table] }, frozenClock());
    const change = (base: GridsBase, tables: Table[]) =>
      applySchema(
        base,
        anna,
        { version: base.schema.version, tables },
        {
          expectVersion: base.schema.version,
          backupName: `identity_v${base.schema.version + 1}`,
        },
      );

    test("remove and add with the same name creates an independent incarnation and keeps historical attribution", async () => {
      const base = await fresh();
      const first = await activeTableIdentity(base.store, "entry");
      const record = await base.insert(anna, "entry", { title: "First" });
      const [oldAudit] = await base.audit("entry", record);
      await change(base, [{ ...table, label: "Renamed" }]);
      expect(await activeTableIdentity(base.store, "entry")).toBe(first);
      await change(base, []);
      await change(base, [table]);
      const second = await activeTableIdentity(base.store, "entry");
      expect(second).not.toBe(first);
      const next = await base.insert(anna, "entry", { title: "Second" });
      const [newAudit] = await base.audit("entry", next);
      expect(await auditTableIdentity(base.store, "entry", Number(oldAudit!.id))).toBe(first);
      expect(await auditTableIdentity(base.store, "entry", Number(newAudit!.id))).toBe(second);
      const page = await tableLifetimes(base.store, { limit: 1 });
      expect(page.complete).toBe(true);
      expect(page.entries).toHaveLength(1);
      const tail = await tableLifetimes(base.store, { after: page.next!, limit: 1 });
      expect(tail.entries).toHaveLength(1);
      expect(tail.next).toBeNull();
      expect(new Set([...page.entries, ...tail.entries].map((entry) => entry.id))).toEqual(new Set([first, second]));
    });

    test("backups and verified imports preserve table incarnations, including removed tables", async () => {
      const base = await fresh();
      const identity = await activeTableIdentity(base.store, "entry");
      await base.insert(anna, "entry", { title: "Kept" });
      const backup = await base.store.duplicate("identity_copy");
      expect(await activeTableIdentity((await GridsBase.open(backup, frozenClock())).store, "entry")).toBe(identity);
      await change(base, []);
      const imported = await importBase(host, `identity_import${serial++}`, await base.store.exportFile(), frozenClock(), {
        bytes: 64 * 1024 * 1024,
      });
      expect(await tableLifetimes(imported.store)).toEqual(await tableLifetimes(base.store));
    });

    test("restoring an earlier incarnation preserves it and leaves the replaced generation attributable", async () => {
      const base = await fresh();
      const first = await activeTableIdentity(base.store, "entry");
      const before = await base.insert(anna, "entry", { title: "Before" });
      const backup = await base.store.duplicate("identity_restore");
      await change(base, []);
      await change(base, [table]);
      const second = await activeTableIdentity(base.store, "entry");
      const replaced = await base.insert(anna, "entry", { title: "Replaced" });
      const [oldAudit] = await base.audit("entry", replaced);
      const [head] = await base.store.query(RESTORE_HEAD_SQL);
      await recordRestore(backup, anna, { version: 4, before: 2, backup: base.store.name });
      await continueAuditAfter(backup, Number(head!.id), Number(head!.record_id));
      const restored = await GridsBase.open(backup, frozenClock());
      expect(await activeTableIdentity(restored.store, "entry")).toBe(first);
      expect((await restored.get("entry", before))?.title).toBe("Before");
      const later = await restored.insert(anna, "entry", { title: "After" });
      expect(later).toBeGreaterThan(replaced);
      const [newAudit] = await restored.audit("entry", later);
      expect(await auditTableIdentity(restored.store, "entry", Number(newAudit!.id))).toBe(first);
      expect(await auditTableIdentity(base.store, "entry", Number(oldAudit!.id))).toBe(second);
      expect((await tableLifetimes(restored.store)).complete).toBe(true);
      await change(restored, []);
      await change(restored, [table]);
      expect([first, second]).not.toContain(await activeTableIdentity(restored.store, "entry"));
    });

    test("empty incarnations and audit gaps stay unambiguous through indexed attribution", async () => {
      const base = await fresh();
      await change(base, []);
      await change(base, [table]);
      const identity = await activeTableIdentity(base.store, "entry");
      const record = await base.insert(anna, "entry", { title: "Known" });
      const [audit] = await base.audit("entry", record);
      expect(await auditTableIdentity(base.store, "entry", Number(audit!.id))).toBe(identity);
      await change(base, []);
      expect(await auditTableIdentity(base.store, "entry", Number(audit!.id) + 1)).toBeNull();
      const empty = await tableLifetimes(base.store, { after: "ffffffff-ffff-4fff-8fff-ffffffffffff" });
      expect(empty).toEqual({ complete: true, entries: [], next: null });
      // rsql only accepts SELECT on its read endpoint; pin the shared SQLite plan on the native host.
      if (host.kind === "memory") {
        const plan = await base.store.query(`EXPLAIN QUERY PLAN SELECT id, last_audit_id FROM grids_table_lifetimes
          WHERE name = 'entry' AND first_audit_id <= 1 AND (last_audit_id IS NULL OR last_audit_id >= first_audit_id)
          ORDER BY first_audit_id DESC LIMIT 1`);
        expect(plan.map((row) => String(row.detail)).join(" ")).toContain("grids_table_lifetimes_audit");
      }
    });

    test("bounded incarnation readers each use one store query", async () => {
      const base = await fresh();
      const record = await base.insert(anna, "entry", { title: "Measured" });
      const [audit] = await base.audit("entry", record);
      const queries = spyOn(base.store, "query");
      try {
        await tableLifetimes(base.store, { limit: 1 });
        expect(queries).toHaveBeenCalledTimes(1);
        await activeTableIdentity(base.store, "entry");
        expect(queries).toHaveBeenCalledTimes(2);
        await auditTableIdentity(base.store, "entry", Number(audit!.id));
        expect(queries).toHaveBeenCalledTimes(3);
      } finally {
        queries.mockRestore();
      }
    });

    test("import refuses incomplete, overlapping or mismatched declared provenance", async () => {
      const base = await fresh();
      await base.insert(anna, "entry", { title: "Attributed" });
      const original = await base.store.exportFile();
      const variants = [
        "DROP TABLE grids_table_lifetimes",
        "DELETE FROM grids_table_lifetimes",
        "UPDATE grids_table_lifetimes SET first_audit_id = 2",
        "INSERT INTO grids_table_lifetimes SELECT '00000000-0000-4000-8000-000000000001', name, first_audit_id, 1 FROM grids_table_lifetimes",
      ];
      for (const sql of variants) {
        const db = Database.deserialize(original);
        let file: Uint8Array;
        try {
          db.run("DROP TRIGGER grids_table_lifetimes_no_delete");
          db.run("DROP TRIGGER grids_table_lifetimes_close");
          db.run(sql);
          file = db.serialize();
        } finally {
          db.close();
        }
        await expect(importBase(host, `identity_bad${serial++}`, file, frozenClock(), { bytes: 64 * 1024 * 1024 })).rejects.toMatchObject({
          code: "import",
        });
      }
    });

    test("legacy provenance stays unknown while new writes have a stable incarnation", async () => {
      const base = await fresh();
      const record = await base.insert(anna, "entry", { title: "Legacy" });
      const [oldAudit] = await base.audit("entry", record);
      await base.store.transaction([
        { sql: "DROP TABLE grids_table_lifetimes" },
        { sql: "DELETE FROM grids_meta WHERE key = 'table_lifetimes'" },
      ]);
      const opened = await GridsBase.open(base.store, frozenClock());
      const identity = await activeTableIdentity(opened.store, "entry");
      expect((await tableLifetimes(opened.store)).complete).toBe(false);
      expect(await auditTableIdentity(opened.store, "entry", Number(oldAudit!.id))).toBeNull();
      const next = await opened.insert(anna, "entry", { title: "Known" });
      const [newAudit] = await opened.audit("entry", next);
      expect(await auditTableIdentity(opened.store, "entry", Number(newAudit!.id))).toBe(identity);
      expect(await activeTableIdentity((await GridsBase.open(opened.store, frozenClock())).store, "entry")).toBe(identity);
      const imported = await importBase(host, `identity_legacy${serial++}`, await opened.store.exportFile(), frozenClock(), {
        bytes: 64 * 1024 * 1024,
      });
      expect((await tableLifetimes(imported.store)).complete).toBe(false);
    });

    test("a preview upgrade uses the current schema after a stale opening read", async () => {
      const base = await fresh();
      const previous = structuredClone(base.schema);
      await change(base, [table, { ...table, name: "later" }]);
      await base.store.transaction([
        { sql: "DROP TABLE grids_table_lifetimes" },
        { sql: "DELETE FROM grids_meta WHERE key = 'table_lifetimes'" },
      ]);
      const query = base.store.query.bind(base.store);
      let first = true;
      const stale = spyOn(base.store, "query").mockImplementation(async (sql, params) => {
        const rows = await query(sql, params);
        if (first) {
          first = false;
          rows[0]!.value = JSON.stringify(previous);
        }
        return rows;
      });
      try {
        const opened = await GridsBase.open(base.store, frozenClock());
        expect(opened.schema.tables.map((entry) => entry.name)).toEqual(["entry", "later"]);
        expect(await activeTableIdentity(opened.store, "later")).toMatch(/^[a-f0-9-]{36}$/);
        expect((await tableLifetimes(opened.store)).complete).toBe(false);
      } finally {
        stale.mockRestore();
      }
    });

    test("caller SQL cannot rewrite incarnations and metadata deletion cannot erase the catalog", async () => {
      const base = await fresh();
      const identity = await activeTableIdentity(base.store, "entry");
      await expect(base.tx(anna, [{ sql: "DELETE FROM grids_table_lifetimes" }])).rejects.toMatchObject({ code: "statement" });
      await expect(base.store.transaction([{ sql: "DELETE FROM grids_table_lifetimes" }])).rejects.toMatchObject({
        code: "table_identity",
      });
      await expect(base.store.transaction([{ sql: "UPDATE grids_table_lifetimes SET id = 'different'" }])).rejects.toMatchObject({
        code: "table_identity",
      });
      expect(await activeTableIdentity(base.store, "entry")).toBe(identity);
    });
  });
}
