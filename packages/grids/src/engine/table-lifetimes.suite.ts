import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { GridsBase, importBase } from "./base";
import { anna, frozenClock } from "./engine.test-fixture";
import type { Table } from "./model";
import { applySchema, continueAuditAfter, RESTORE_HEAD_SQL, recordRestore } from "./schema-change";
import type { Host } from "./store";
import { activeTableIdentities, activeTableIdentity, auditTableIdentity, beginTableLifetime, tableLifetimes } from "./table-lifetimes";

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

    test("backups preserve complete provenance; uploaded imports preserve UUIDs but always have partial provenance", async () => {
      const base = await fresh();
      const identity = await activeTableIdentity(base.store, "entry");
      await base.insert(anna, "entry", { title: "Kept" });
      const backup = await base.store.duplicate("identity_copy");
      expect(await activeTableIdentity((await GridsBase.open(backup, frozenClock())).store, "entry")).toBe(identity);
      expect((await tableLifetimes(backup)).complete).toBe(true);
      await change(base, []);
      await base.store.transaction([
        {
          sql: "INSERT INTO grids_meta (key, value) VALUES ('snapshot_at', '2000-01-01T00:00:00.000Z'), ('snapshot_of', 'forged-destination')",
        },
      ]);
      const imported = await importBase(host, `identity_import${serial++}`, await base.store.exportFile(), frozenClock(), {
        bytes: 64 * 1024 * 1024,
      });
      const source = await tableLifetimes(base.store);
      expect(source.complete).toBe(true);
      expect(await tableLifetimes(imported.store)).toEqual({ ...source, complete: false });
      expect(await imported.store.query("SELECT key FROM grids_meta WHERE key IN ('snapshot_at', 'snapshot_of')")).toEqual([]);
    });

    test("older replicas cannot add or remove tables without updating the incarnation catalog", async () => {
      for (const add of [false, true]) {
        const base = await fresh();
        const first = await activeTableIdentity(base.store, "entry");
        const before = await tableLifetimes(base.store);
        const transaction = base.store.transaction.bind(base.store);
        const older = spyOn(base.store, "transaction").mockImplementation((statements) =>
          transaction(statements.filter((statement) => !/^(?:UPDATE|INSERT INTO) grids_table_lifetimes/.test(statement.sql))),
        );
        try {
          await expect(change(base, add ? [table, { ...table, name: "other" }] : [])).rejects.toMatchObject({ code: "table_identity" });
        } finally {
          older.mockRestore();
        }
        const reopened = await GridsBase.open(base.store, frozenClock());
        expect(reopened.schema).toEqual({ version: 1, tables: [table] });
        expect(await tableLifetimes(base.store)).toEqual(before);
        expect(await activeTableIdentity(base.store, "entry")).toBe(first);
        await reopened.insert(anna, "entry", { title: "Still usable" });
        expect(await base.store.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'other'")).toEqual([]);
      }
    });

    test("opening an existing catalog installs the schema fence without replacing identities", async () => {
      const base = await fresh();
      const before = await tableLifetimes(base.store);
      await base.store.transaction([{ sql: "DROP TRIGGER grids_table_lifetimes_schema" }]);
      await GridsBase.open(base.store, frozenClock());
      expect(await tableLifetimes(base.store)).toEqual(before);
      await expect(
        base.store.transaction([{ sql: "UPDATE grids_meta SET value = json_set(value, '$.tables', json('[]')) WHERE key = 'schema'" }]),
      ).rejects.toMatchObject({ code: "table_identity" });
    });

    for (const fence of ["trash_install", "file_install"]) {
      test(`a stale opener rereads the schema after committing ${fence}`, async () => {
        const base = await fresh();
        const old = JSON.stringify(base.schema);
        const changed = { ...table, fields: [...table.fields, { name: "attachment", type: "file" as const }] };
        await change(base, [changed]);
        const expected = await base.store.query("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name");
        await base.store.transaction([{ sql: "INSERT INTO grids_meta (key, value) VALUES (?, '1')", params: [fence] }]);
        const query = base.store.query.bind(base.store);
        let first = true;
        const stale = spyOn(base.store, "query").mockImplementation(async (sql, params) => {
          const rows = await query(sql, params);
          if (first) {
            first = false;
            rows[0]!.value = old;
          }
          return rows;
        });
        try {
          const opened = await GridsBase.open(base.store, frozenClock());
          expect(opened.schema).toEqual(base.schema);
          expect(await base.store.query("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name")).toEqual(expected);
          await opened.insert(anna, "entry", { title: "Current triggers" });
        } finally {
          stale.mockRestore();
        }
      });
    }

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
        const identity = await activeTableIdentity(base.store, "entry");
        expect(queries).toHaveBeenCalledTimes(2);
        await auditTableIdentity(base.store, "entry", Number(audit!.id));
        expect(queries).toHaveBeenCalledTimes(3);
        expect(await activeTableIdentities(base.store, ["entry"])).toEqual(new Map([["entry", identity]]));
        expect(queries).toHaveBeenCalledTimes(4);
      } finally {
        queries.mockRestore();
      }
    });

    test("a schema scope refuses missing or invalid active incarnations", async () => {
      const base = await fresh();
      const first = await activeTableIdentity(base.store, "entry");
      expect(await activeTableIdentities(base.store, [])).toEqual(new Map());
      await expect(activeTableIdentities(base.store, ["entry", "missing"])).rejects.toMatchObject({ code: "table_identity" });
      await expect(activeTableIdentities(base.store, ["entry' OR 1=1"])).rejects.toMatchObject({ code: "table_identity" });
      await expect(activeTableIdentities(base.store, Array(1001).fill("entry"))).rejects.toMatchObject({ code: "table_identity" });
      await change(base, []);
      await expect(activeTableIdentities(base.store, ["entry"])).rejects.toMatchObject({ code: "table_identity" });
      await change(base, [table]);
      const current = await activeTableIdentity(base.store, "entry");
      expect(current).not.toBe(first);
      expect(await activeTableIdentities(base.store, ["entry"])).toEqual(new Map([["entry", current]]));
    });

    test("import refuses incomplete, overlapping or mismatched declared provenance", async () => {
      const base = await fresh();
      await base.insert(anna, "entry", { title: "Attributed" });
      const original = await base.store.exportFile();
      const variants = [
        ["DROP TABLE grids_table_lifetimes"],
        ["DELETE FROM grids_table_lifetimes"],
        ["UPDATE grids_table_lifetimes SET first_audit_id = 2"],
        [
          "INSERT INTO grids_table_lifetimes SELECT '00000000-0000-4000-8000-000000000001', name, first_audit_id, 1 FROM grids_table_lifetimes",
        ],
        [
          "UPDATE grids_table_lifetimes SET last_audit_id = 999999",
          "INSERT INTO grids_table_lifetimes SELECT '00000000-0000-4000-8000-000000000001', name, 1000000, NULL FROM grids_table_lifetimes",
        ],
        [
          "UPDATE grids_meta SET value = 'partial' WHERE key = 'table_lifetimes'",
          "UPDATE grids_table_lifetimes SET first_audit_id = 1000000",
        ],
        [
          `UPDATE grids_meta SET value = '${JSON.stringify({ ...base.schema, tables: [] })}' WHERE key = 'schema'`,
          "UPDATE grids_table_lifetimes SET last_audit_id = 999999",
        ],
      ];
      for (const statements of variants) {
        const db = Database.deserialize(original);
        let file: Uint8Array;
        try {
          db.run("DROP TRIGGER grids_table_lifetimes_schema");
          db.run("DROP TRIGGER grids_table_lifetimes_no_delete");
          db.run("DROP TRIGGER grids_table_lifetimes_close");
          for (const sql of statements) db.run(sql);
          file = db.serialize();
        } finally {
          db.close();
        }
        await expect(importBase(host, `identity_bad${serial++}`, file, frozenClock(), { bytes: 64 * 1024 * 1024 })).rejects.toMatchObject({
          code: "import",
        });
      }
    });

    test("interrupted catalog installation fences old writers and resumes without replacing identities", async () => {
      const base = await fresh();
      await base.store.transaction([
        { sql: "DROP TRIGGER grids_table_lifetimes_schema" },
        { sql: "DROP TABLE grids_table_lifetimes" },
        { sql: "DELETE FROM grids_meta WHERE key = 'table_lifetimes'" },
      ]);
      const transaction = base.store.transaction.bind(base.store);
      const interrupted = spyOn(base.store, "transaction").mockImplementation(async (statements) => {
        if (statements.some((statement) => statement.sql.includes("DELETE FROM grids_meta WHERE key = 'identity_install'")))
          throw new Error("catalog installation interrupted");
        return transaction(statements);
      });
      try {
        await expect(GridsBase.open(base.store, frozenClock())).rejects.toThrow("catalog installation interrupted");
      } finally {
        interrupted.mockRestore();
      }
      await expect(base.insert(anna, "entry", { title: "While incomplete" })).rejects.toMatchObject({ code: "unavailable" });
      const resumed = await GridsBase.open(base.store, frozenClock());
      const identity = await activeTableIdentity(resumed.store, "entry");
      await resumed.insert(anna, "entry", { title: "After recovery" });
      expect((await tableLifetimes(resumed.store)).complete).toBe(false);
      expect(await activeTableIdentity((await GridsBase.open(base.store, frozenClock())).store, "entry")).toBe(identity);
    });

    for (const [installed, fence] of [
      ["lifetimes", "identity_install"],
      ["trash", "trash_install"],
      ["files", "file_install"],
    ] as const) {
      test(`a stale opener's crash after committing ${fence} repairs an already installed version`, async () => {
        const base = await fresh();
        const identity = await activeTableIdentity(base.store, "entry");
        const query = base.store.query.bind(base.store);
        let first = true;
        // B read before A completed its final install transaction. By the time B writes,
        // A's version marker and catalog are committed (the fresh base models that state).
        const stale = spyOn(base.store, "query").mockImplementation(async (sql, params) => {
          const rows = await query(sql, params);
          if (first) {
            first = false;
            // The file layout column is the version itself. An uninstalled one reads as NULL.
            rows[0]![installed] = installed === "files" ? null : 0;
          }
          return rows;
        });
        const transaction = base.store.transaction.bind(base.store);
        const crash = spyOn(base.store, "transaction").mockImplementation(async (statements) => {
          const result = await transaction(statements);
          if (statements.some((statement) => statement.sql.includes(`VALUES ('${fence}', '1')`)))
            throw new Error("opener crashed after its fence committed");
          return result;
        });
        try {
          await expect(GridsBase.open(base.store, frozenClock())).rejects.toThrow("opener crashed after its fence committed");
        } finally {
          stale.mockRestore();
          crash.mockRestore();
        }
        expect(await base.store.query("SELECT value FROM grids_meta WHERE key = ?", [fence])).toHaveLength(1);
        await expect(base.insert(anna, "entry", { title: "Still fenced" })).rejects.toMatchObject({ code: "unavailable" });
        const recovered = await GridsBase.open(base.store, frozenClock());
        expect(await recovered.store.query("SELECT value FROM grids_meta WHERE key = ?", [fence])).toEqual([]);
        expect(await activeTableIdentity(recovered.store, "entry")).toBe(identity);
        expect((await tableLifetimes(recovered.store)).complete).toBe(true);
        const record = await recovered.insert(anna, "entry", { title: "Recovered" });
        expect((await recovered.get("entry", record))?.title).toBe("Recovered");
      });
    }

    test("legacy provenance stays unknown while new writes have a stable incarnation", async () => {
      const base = await fresh();
      const record = await base.insert(anna, "entry", { title: "Legacy" });
      const [oldAudit] = await base.audit("entry", record);
      await base.store.transaction([
        { sql: "DROP TRIGGER grids_table_lifetimes_schema" },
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
        { sql: "DROP TRIGGER grids_table_lifetimes_schema" },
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
      await expect(base.store.transaction([beginTableLifetime("entry", "1")])).rejects.toMatchObject({ code: "unique" });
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
