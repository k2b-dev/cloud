import { describe, expect, test } from "bun:test";
import { GridsBase, importBase } from "./base";
import { anna, frozenClock } from "./engine.test-fixture";
import type { Table } from "./model";
import { applySchema } from "./schema-change";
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
