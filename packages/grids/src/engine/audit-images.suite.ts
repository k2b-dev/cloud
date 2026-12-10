import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { eraseAuditImages } from "./audit-erasure";
import { auditImageInventory } from "./audit-images";
import { GridsBase, importBase } from "./base";
import { anna, ben, frozenClock } from "./engine.test-fixture";
import type { Table } from "./model";
import { applySchema, continueAuditAfter, recordRestore } from "./schema-change";
import type { Host } from "./store";
import { activeTableIdentity } from "./table-lifetimes";

export function auditImagesSuite(host: Host) {
  describe(`audit-image inventory on ${host.kind}`, () => {
    let serial = 0;
    const table: Table = { name: "entry", label: "Entries", fields: [{ name: "body", type: "text" }], rules: {} };
    const fresh = () => GridsBase.create(host, `auditimages${serial++}`, { version: 1, tables: [table] }, frozenClock());

    test("image erasure preserves every event and ID floor, logs no content and replays without another receipt", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "entry", { body: "First private contents" });
      await base.update(ben, "entry", id, { body: "Second private contents" });
      const page = await auditImageInventory(base.store);
      const history = await base.audit("entry", id);
      const input = {
        jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        schemaVersion: 1,
        throughAuditId: page.throughAuditId,
        binding: page.binding,
        items: [{ auditId: 1, tableId: page.entries[0]!.tableId!, before: false, after: true }],
      };
      let checked = 0;
      const context = {
        actor: anna.id,
        now: "2026-12-09T12:00:00.000Z",
        authorize: async () => {
          checked++;
        },
      };
      await eraseAuditImages(base.store, input, context);
      const erased = await base.audit("entry", id);
      expect(erased).toEqual(history.map((event, index) => (index ? event : { ...event, after: null })));
      const trace = await base.store.query("SELECT * FROM grids_audit_erasures");
      expect(trace).toEqual([
        {
          job_id: input.jobId,
          audit_id: 1,
          table_id: input.items[0]!.tableId,
          actor: anna.id,
          at: context.now,
          erase_before: 0,
          erase_after: 1,
        },
      ]);
      expect(JSON.stringify(trace)).not.toContain("private contents");
      await eraseAuditImages(base.store, input, { ...context, now: "2026-12-10T12:00:00.000Z" });
      expect(checked).toBe(2);
      expect(await base.store.query("SELECT * FROM grids_audit_erasures")).toEqual(trace);
      expect(await base.store.query("SELECT value FROM grids_meta WHERE key='audit_erasure'")).toEqual([]);
      await base.update(anna, "entry", id, { body: "Third private contents" });
      expect((await base.audit("entry", id)).map((event) => event.id)).toEqual([1, 2, 3]);
      const imported = await importBase(host, `auditimages_erased${serial++}`, await base.store.exportFile(), frozenClock(), {
        bytes: 64 * 1024 * 1024,
      });
      expect(await imported.store.query("SELECT * FROM grids_audit_erasures")).toEqual(trace);
      expect(await imported.store.query("SELECT * FROM grids_meta WHERE key GLOB 'audit_event:*'")).toEqual(
        await base.store.query("SELECT * FROM grids_meta WHERE key GLOB 'audit_event:*'"),
      );
      await expect(imported.store.transaction([{ sql: "DELETE FROM grids_audit_erasures" }])).rejects.toMatchObject({
        code: "audit_append_only",
      });
    });

    test("image erasure refuses denied authority, changed replay and arbitrary audit changes, and rolls back a failed batch", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "entry", { body: "First private contents" });
      await base.update(ben, "entry", id, { body: "Second private contents" });
      const page = await auditImageInventory(base.store);
      const input = {
        jobId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        schemaVersion: 1,
        throughAuditId: page.throughAuditId,
        binding: page.binding,
        items: [{ auditId: 1, tableId: page.entries[0]!.tableId!, before: false, after: true }],
      };
      const context = { actor: anna.id, now: "2026-12-09T12:00:00.000Z", authorize: async () => {} };
      const original = await base.audit("entry", id);
      await expect(
        eraseAuditImages(base.store, input, {
          ...context,
          authorize: async () => {
            throw new Error("held");
          },
        }),
      ).rejects.toThrow("held");
      expect(await base.audit("entry", id)).toEqual(original);
      // The second item requests an image that never existed: no receipt may claim it was erased.
      await expect(
        eraseAuditImages(
          base.store,
          {
            ...input,
            items: [
              { auditId: 2, tableId: input.items[0]!.tableId, before: true, after: true },
              { ...input.items[0]!, before: true, after: false },
            ],
          },
          context,
        ),
      ).rejects.toMatchObject({ code: "required" });
      expect(await base.audit("entry", id)).toEqual(original);
      expect(await base.store.query("SELECT * FROM grids_audit_erasures")).toEqual([]);
      await expect(eraseAuditImages(base.store, { ...input, schemaVersion: 999 }, context)).rejects.toMatchObject({
        code: "schema_changed",
      });
      await eraseAuditImages(base.store, input, context);
      await expect(
        eraseAuditImages(base.store, { ...input, items: [{ ...input.items[0]!, before: true }] }, context),
      ).rejects.toMatchObject({ code: "required" });
      for (const sql of [
        "DELETE FROM grids_audit",
        "UPDATE grids_audit SET actor='forged'",
        "UPDATE grids_audit SET before=NULL,after=NULL",
        "UPDATE grids_audit_erasures SET actor='forged'",
        "DELETE FROM grids_audit_erasures",
        "UPDATE grids_meta SET value='{}' WHERE key='audit_event:1'",
        "DELETE FROM grids_meta WHERE key='audit_event:1'",
        "INSERT OR REPLACE INTO grids_meta(key,value) VALUES('audit_event:1','{}')",
      ]) {
        await expect(base.store.transaction([{ sql }])).rejects.toMatchObject({ code: "audit_append_only" });
      }
      await expect(
        base.store.transaction([
          { sql: "UPDATE grids_context SET actor=?,now=? WHERE id=1", params: [anna.id, context.now] },
          { sql: "INSERT INTO grids_meta(key,value) VALUES ('audit_erasure',?)", params: [input.jobId] },
          { sql: "UPDATE grids_audit SET actor='forged' WHERE id=1" },
        ]),
      ).rejects.toMatchObject({ code: "audit_append_only" });
      await expect(base.tx(anna, [{ sql: "UPDATE grids_meta SET value='forged' WHERE key='audit_erasure'" }])).rejects.toMatchObject({
        code: "statement",
      });
      expect(await base.store.query("SELECT value FROM grids_meta WHERE key='audit_erasure'")).toEqual([]);
    });

    test("a maximum erasure batch retains event metadata within the transaction budget", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "entry", { body: "Version zero" });
      for (let index = 1; index <= 20; index++) await base.update(anna, "entry", id, { body: `Version ${index}` });
      const page = await auditImageInventory(base.store);
      const writing = spyOn(base.store, "transaction");
      try {
        await eraseAuditImages(
          base.store,
          {
            jobId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
            schemaVersion: 1,
            throughAuditId: page.throughAuditId,
            binding: page.binding,
            items: page.entries
              .slice(0, 20)
              .map((event) => ({ auditId: event.auditId, tableId: event.tableId!, before: false, after: true })),
          },
          { actor: anna.id, now: "2026-12-10T12:00:00.000Z", authorize: async () => {} },
        );
        expect(writing.mock.calls).toHaveLength(1);
        expect(writing.mock.calls[0]![0]).toHaveLength(95);
      } finally {
        writing.mockRestore();
      }
      expect(await base.store.query("SELECT key FROM grids_meta WHERE key GLOB 'audit_event:*'")).toHaveLength(20);
      expect(await base.store.query("SELECT audit_id FROM grids_audit_erasures")).toHaveLength(20);
    });

    test("import refuses malformed or misattributed image-erasure receipts", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "entry", { body: "First" });
      await base.update(ben, "entry", id, { body: "Second" });
      const page = await auditImageInventory(base.store);
      await eraseAuditImages(
        base.store,
        {
          jobId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          schemaVersion: 1,
          throughAuditId: page.throughAuditId,
          binding: page.binding,
          items: [{ auditId: 1, tableId: page.entries[0]!.tableId!, before: false, after: true }],
        },
        { actor: anna.id, now: "2026-12-09T12:00:00.000Z", authorize: async () => {} },
      );
      const file = await base.store.exportFile();
      for (const [column, value] of [
        ["job_id", "arbitrary text"],
        ["table_id", "arbitrary text"],
        ["table_id", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"],
        ["at", "not a timestamp"],
        ["actor", "a".repeat(53)],
      ] as const) {
        const changed = Database.deserialize(file);
        let bytes: Uint8Array;
        try {
          changed.run("DROP TRIGGER grids_audit_erasures_update");
          changed.query(`UPDATE grids_audit_erasures SET ${column}=?`).run(value);
          bytes = new Uint8Array(changed.serialize());
        } finally {
          changed.close();
        }
        await expect(
          importBase(host, `auditimages_invalid${serial++}`, bytes, frozenClock(), { bytes: 64 * 1024 * 1024 }),
        ).rejects.toMatchObject({
          code: "import",
        });
      }
    });

    test("image erasure upgrades an older unconditional audit guard atomically and refuses oversized selections", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "entry", { body: "First" });
      await base.update(ben, "entry", id, { body: "Second" });
      await base.store.transaction([
        { sql: "DROP TRIGGER grids_audit_no_update" },
        {
          sql: "CREATE TRIGGER grids_audit_no_update BEFORE UPDATE ON grids_audit BEGIN SELECT RAISE(ABORT,'grids:audit_append_only'); END",
        },
        { sql: "DROP TRIGGER grids_audit_event_insert" },
        { sql: "DROP TRIGGER grids_audit_event_update" },
        { sql: "DROP TRIGGER grids_audit_event_delete" },
        { sql: "DROP TABLE grids_audit_erasures" },
      ]);
      const page = await auditImageInventory(base.store);
      const item = { auditId: 1, tableId: page.entries[0]!.tableId!, before: false, after: true };
      const input = {
        jobId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        schemaVersion: 1,
        throughAuditId: page.throughAuditId,
        binding: page.binding,
        items: [item],
      };
      const context = { actor: anna.id, now: "2026-12-09T12:00:00.000Z", authorize: async () => {} };
      await expect(
        eraseAuditImages(
          base.store,
          { ...input, items: Array.from({ length: 21 }, (_, index) => ({ ...item, auditId: index + 1 })) },
          context,
        ),
      ).rejects.toMatchObject({ code: "range" });
      await eraseAuditImages(base.store, input, context);
      expect((await base.audit("entry", id))[0]!.after).toBeNull();
      await expect(base.store.transaction([{ sql: "UPDATE grids_audit SET before=NULL,after=NULL" }])).rejects.toMatchObject({
        code: "audit_append_only",
      });
    });

    test("pages metadata and successor evidence at one audit head without returning images or changing history", async () => {
      const base = await fresh();
      const tableId = await activeTableIdentity(base.store, "entry");
      const id = await base.insert(anna, "entry", { body: "First private contents" });
      const other = await base.insert(ben, "entry", { body: "Another record" });
      await base.update(ben, "entry", id, { body: "Second private contents" });
      await base.delete(anna, "entry", id);
      const history = await base.audit("entry", id);
      const first = await auditImageInventory(base.store, { limit: 1 });
      expect(first.complete).toBe(true);
      expect(first.throughAuditId).toBe(4);
      expect(first.next).toBe(1);
      expect(first.entries).toEqual([
        {
          auditId: 1,
          table: "entry",
          tableId,
          recordId: id,
          at: String(history[0]!.at),
          operation: "insert",
          images: { before: false, after: true },
          successor: { auditId: 3, at: String(history[1]!.at), operation: "update" },
        },
      ]);
      // New writes are outside this review, including a new successor for a previously terminal event.
      await base.update(anna, "entry", other, { body: "Later private contents" });
      const second = await auditImageInventory(base.store, {
        after: first.next!,
        throughAuditId: first.throughAuditId,
        binding: first.binding,
        limit: 2,
      });
      expect(second.entries.map((entry) => entry.auditId)).toEqual([2, 3]);
      expect(second.entries[0]!.successor).toBeNull();
      expect(second.entries[1]!.successor).toEqual({ auditId: 4, at: String(history[2]!.at), operation: "delete" });
      expect(second.next).toBe(3);
      const tail = await auditImageInventory(base.store, {
        after: second.next!,
        throughAuditId: first.throughAuditId,
        binding: first.binding,
        limit: 2,
      });
      expect(tail.entries.map((entry) => entry.auditId)).toEqual([4]);
      expect(tail.entries[0]!.images).toEqual({ before: true, after: true });
      expect(tail.entries[0]!.successor).toBeNull();
      expect(tail.next).toBeNull();
      expect(JSON.stringify([first, second, tail])).not.toContain("private contents");
      expect(await base.audit("entry", id)).toEqual(history);
      const current = await auditImageInventory(base.store);
      expect(current.entries[1]!.successor?.auditId).toBe(5);
    });

    test("preserves deletion and restore events as evidence after the trash row is purged", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "entry", { body: "Kept in audit" });
      await base.delete(anna, "entry", id);
      const [trashed] = await base.listTrashed("entry");
      await base.restore(ben, "entry", id, { expectRevision: Number(trashed!.record.revision) });
      await base.delete(anna, "entry", id);
      const [again] = await base.listTrashed("entry");
      await base.purge(ben, "entry", id, { expectRevision: Number(again!.record.revision) });
      expect(await base.listTrashed("entry")).toEqual([]);
      const page = await auditImageInventory(base.store);
      expect(page.entries.map((entry) => entry.operation)).toEqual(["insert", "delete", "insert", "delete", "delete"]);
      expect(page.entries[1]!.successor?.operation).toBe("insert");
      expect(page.entries[2]!.images).toEqual({ before: true, after: true });
      expect(page.entries[3]!.successor?.auditId).toBe(5);
      expect(page.entries[3]!.images).toEqual({ before: true, after: true });
      expect(page.entries[4]!.successor).toBeNull();
      expect(page.entries[4]!.images).toEqual({ before: true, after: false });
      expect((await base.audit("entry", id)).some((entry) => String(entry.before).includes("Kept in audit"))).toBe(true);
    });

    test("attributes removed incarnations independently of a new table with the same name", async () => {
      const base = await fresh();
      const first = await activeTableIdentity(base.store, "entry");
      await base.insert(anna, "entry", { body: "Old incarnation" });
      await applySchema(base, anna, { version: 1, tables: [] }, { expectVersion: 1, backupName: "auditimages_removed" });
      await applySchema(base, anna, { version: 2, tables: [table] }, { expectVersion: 2, backupName: "auditimages_added" });
      const second = await activeTableIdentity(base.store, "entry");
      await base.insert(ben, "entry", { body: "New incarnation" });
      const page = await auditImageInventory(base.store);
      expect(page.complete).toBe(true);
      expect(page.entries.map((entry) => entry.tableId)).toEqual([first, second]);
      expect(page.entries[0]!.successor).toBeNull();
      expect(first).not.toBe(second);
    });

    test("uploaded provenance stays partial, and unassigned legacy history never borrows the active identity", async () => {
      const base = await fresh();
      await base.insert(anna, "entry", { body: "Uploaded" });
      const imported = await importBase(host, `auditimages_import${serial++}`, await base.store.exportFile(), frozenClock(), {
        bytes: 64 * 1024 * 1024,
      });
      const partial = await auditImageInventory(imported.store);
      expect(partial.complete).toBe(false);
      expect(partial.entries[0]!.tableId).toBe(await activeTableIdentity(base.store, "entry"));
      const db = Database.deserialize(await base.store.exportFile());
      let legacy: Uint8Array;
      try {
        // A preview predating the catalog has audit data but no authoritative incarnation assignment.
        for (const row of db
          .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'grids_table_lifetimes_%'")
          .all())
          db.run(`DROP TRIGGER "${row.name}"`);
        db.run("DROP TABLE grids_table_lifetimes");
        db.run("DELETE FROM grids_meta WHERE key = 'table_lifetimes'");
        legacy = db.serialize();
      } finally {
        db.close();
      }
      const opened = await GridsBase.open(await host.importFile(`auditimages_legacy${serial++}`, legacy), frozenClock());
      await opened.insert(ben, "entry", { body: "Known from now" });
      const page = await auditImageInventory(opened.store);
      expect(page.complete).toBe(false);
      expect(page.entries[0]!.tableId).toBeNull();
      expect(page.entries[0]!.successor).toBeNull();
      expect(page.entries[1]!.tableId).toBe(await activeTableIdentity(opened.store, "entry"));
    });

    test("empty pages retain provenance and reject invalid or unavailable review bounds before returning a false completion", async () => {
      const base = await fresh();
      const empty = await auditImageInventory(base.store);
      expect(empty).toMatchObject({ complete: true, throughAuditId: 0, entries: [], next: null });
      await base.insert(anna, "entry", { body: "One" });
      expect(await auditImageInventory(base.store, { after: 1, throughAuditId: 1, binding: empty.binding })).toEqual({
        complete: true,
        binding: empty.binding,
        throughAuditId: 1,
        entries: [],
        next: null,
      });
      for (const input of [
        { after: -1 },
        { after: 1.1 },
        { after: Number.MAX_SAFE_INTEGER + 1 },
        { limit: 0 },
        { limit: 1001 },
        { throughAuditId: -1 },
        { throughAuditId: 0.1 },
        { throughAuditId: 2 },
        { after: 2 },
        { after: 1, throughAuditId: 0 },
      ])
        await expect(auditImageInventory(base.store, { binding: empty.binding, ...input })).rejects.toMatchObject({ code: "range" });
      await expect(auditImageInventory(base.store, { after: 0, throughAuditId: 1 })).rejects.toMatchObject({ code: "range" });
      await expect(auditImageInventory(base.store, { after: 0 })).rejects.toMatchObject({ code: "range" });
    });

    test("one bounded store read per page uses indexed successor probes and never materializes image bodies", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "entry", { body: "large private value ".repeat(10_000) });
      await base.update(ben, "entry", id, { body: "new private value" });
      const query = spyOn(base.store, "query");
      let sql = "";
      try {
        const page = await auditImageInventory(base.store, { limit: 1 });
        expect(query).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(page).length).toBeLessThan(1024);
        sql = String(query.mock.calls[0]![0]);
        expect(sql).not.toContain("json_tree");
        expect(sql).not.toContain(" OVER ");
        const [result] = await base.store.transaction([{ sql: `EXPLAIN QUERY PLAN ${sql}`, params: [null, 0, 2], mode: "query" }]);
        const plan = result!.data!;
        const detail = plan.map((row) => String(row.detail)).join("\n");
        expect(detail).toContain("grids_audit_row");
        expect(detail).toContain("grids_table_lifetimes_audit");
        expect(detail).toMatch(/SEARCH grids_audit USING INTEGER PRIMARY KEY/);
        const [auditTable] = await base.store.query("SELECT rootpage FROM sqlite_master WHERE type='table' AND name='grids_audit'");
        // rsql refuses PRAGMA queries. Resolve the physical columns from the exported schema, then inspect the
        // actual host's bytecode through its transaction endpoint, as with EXPLAIN QUERY PLAN above.
        const schemaFile = Database.deserialize(await base.store.exportFile());
        let imageColumns: Set<number>;
        try {
          imageColumns = new Set(
            schemaFile
              .query<{ cid: number }, []>("SELECT cid FROM pragma_table_info('grids_audit') WHERE name IN ('before','after')")
              .all()
              .map((column) => column.cid),
          );
        } finally {
          schemaFile.close();
        }
        const [explained] = await base.store.transaction([{ sql: `EXPLAIN ${sql}`, params: [null, 0, 2], mode: "query" }]);
        const bytecode = explained!.data!;
        const auditCursors = new Set(
          bytecode
            .filter((op) => op.opcode === "OpenRead" && op.p2 === auditTable!.rootpage && Number(op.p3) === 0)
            .map((op) => Number(op.p1)),
        );
        expect(auditCursors.size).toBeGreaterThan(0);
        expect(imageColumns.size).toBe(2);
        const imageReads = bytecode.filter(
          (op) => op.opcode === "Column" && auditCursors.has(Number(op.p1)) && imageColumns.has(Number(op.p2)),
        );
        expect(new Set(imageReads.map((op) => Number(op.p2)))).toEqual(imageColumns);
        // OPFLAG_TYPEOFARG (128) avoids loading image payloads, including overflow pages. A small JSON response
        // alone does not establish bounded I/O: IS NOT NULL can load the stored value, depending on the SQLite version.
        for (const op of imageReads) expect(Number(op.p5) & 128).toBe(128);
      } finally {
        query.mockRestore();
      }
    });

    test("the maximum page stays at 1000 events with one read, and a default page stays at 100", async () => {
      const base = await fresh();
      await base.tx(anna, [
        {
          sql: `INSERT INTO entry (id, body, created_by, updated_by, created_at, updated_at)
          SELECT value, 'Body', ?, ?, (SELECT now FROM grids_context), (SELECT now FROM grids_context) FROM json_each(?)`,
          params: [anna.id, anna.id, JSON.stringify(Array.from({ length: 1001 }, (_, index) => index + 1))],
        },
      ]);
      const query = spyOn(base.store, "query");
      try {
        const page = await auditImageInventory(base.store, { limit: 1000 });
        expect(query).toHaveBeenCalledTimes(1);
        expect(page.entries).toHaveLength(1000);
        expect(page.next).toBe(1000);
        expect(page.throughAuditId).toBe(1001);
        expect(JSON.stringify(page).length).toBeLessThan(1_048_576);
        const tail = await auditImageInventory(base.store, {
          after: page.next!,
          throughAuditId: page.throughAuditId,
          binding: page.binding,
          limit: 1000,
        });
        expect(query).toHaveBeenCalledTimes(2);
        expect(tail.entries.map((entry) => entry.auditId)).toEqual([1001]);
        expect(tail.next).toBeNull();
        expect((await auditImageInventory(base.store)).entries).toHaveLength(100);
      } finally {
        query.mockRestore();
      }
    });

    test("metadata-only events still supersede earlier images without disappearing from the inventory", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "entry", { body: "First" });
      await base.update(ben, "entry", id, { body: "Second" });
      const db = Database.deserialize(await base.store.exportFile());
      let file: Uint8Array;
      try {
        // A metadata-only history fixture. Production inventory never writes audit or removes its triggers.
        db.run("DROP TRIGGER grids_audit_no_update");
        db.run("UPDATE grids_audit SET before=NULL, after=NULL WHERE id=2");
        file = db.serialize();
      } finally {
        db.close();
      }
      const imported = await importBase(host, `auditimages_metadata${serial++}`, file, frozenClock(), { bytes: 64 * 1024 * 1024 });
      const page = await auditImageInventory(imported.store);
      expect(page.entries).toHaveLength(2);
      expect(page.entries[0]!.successor).toMatchObject({ auditId: 2, operation: "update" });
      expect(page.entries[1]!.images).toEqual({ before: false, after: false });
      expect(page.complete).toBe(false);
      await expect(imported.store.transaction([{ sql: "UPDATE grids_audit SET before=NULL, after=NULL" }])).rejects.toMatchObject({
        code: "audit_append_only",
        message: expect.stringContaining("grids:audit_append_only"),
      });
    });

    test("continuations reject another object and a restored generation even after its audit head advances", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "entry", { body: "Before backup" });
      const backup = await base.store.duplicate(`auditimages_backup${serial++}`);
      await base.update(ben, "entry", id, { body: "After backup" });
      const first = await auditImageInventory(base.store, { limit: 1 });
      const cursor = { after: first.next!, throughAuditId: first.throughAuditId, binding: first.binding };
      const copy = await base.store.duplicate(`auditimages_copy${serial++}`);
      await expect(auditImageInventory(copy, cursor)).rejects.toMatchObject({ code: "range" });
      await recordRestore(backup, anna, { version: 2, before: 1, backup: base.store.name });
      await continueAuditAfter(backup, first.throughAuditId, id);
      const restored = await GridsBase.open(backup, frozenClock());
      await restored.update(anna, "entry", id, { body: "New generation" });
      const current = await auditImageInventory(restored.store);
      expect(current.throughAuditId).toBeGreaterThan(first.throughAuditId);
      expect(current.complete).toBe(true);
      await expect(auditImageInventory(restored.store, cursor)).rejects.toMatchObject({ code: "range" });
      // Generation evidence also invalidates a cursor if a regeneration keeps the store name.
      await recordRestore(base.store, anna, { version: 2, before: 1, backup: base.store.name });
      await continueAuditAfter(base.store, first.throughAuditId, id);
      const regenerated = await GridsBase.open(base.store, frozenClock());
      await regenerated.update(anna, "entry", id, { body: "Regenerated" });
      expect((await auditImageInventory(regenerated.store)).throughAuditId).toBeGreaterThan(first.throughAuditId);
      await expect(auditImageInventory(regenerated.store, cursor)).rejects.toMatchObject({ code: "range" });
    });

    test("adding a field between pages invalidates the cursor even when the audit head stays unchanged", async () => {
      const base = await fresh();
      await base.insert(anna, "entry", { body: "First" });
      await base.insert(ben, "entry", { body: "Second" });
      const first = await auditImageInventory(base.store, { limit: 1 });
      expect(first.next).toBe(1);
      await applySchema(
        base,
        anna,
        { version: base.schema.version, tables: [{ ...table, fields: [...table.fields, { name: "note", type: "text" }] }] },
        { expectVersion: base.schema.version, backupName: `auditimages_field${serial++}` },
      );
      await expect(
        auditImageInventory(base.store, { after: first.next!, throughAuditId: first.throughAuditId, binding: first.binding }),
      ).rejects.toMatchObject({ code: "range" });
      const restarted = await auditImageInventory(base.store, { limit: 1 });
      expect(restarted.throughAuditId).toBe(first.throughAuditId);
      expect(restarted.binding).not.toBe(first.binding);
      const tail = await auditImageInventory(base.store, {
        after: restarted.next!,
        throughAuditId: restarted.throughAuditId,
        binding: restarted.binding,
      });
      expect(tail.entries.map((entry) => entry.auditId)).toEqual([2]);
      expect(tail.next).toBeNull();
    });
  });
}
