import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { GridsBase, importBase } from "./base";
import { anna, ben, frozenClock, invoicesSchema, sampleLines } from "./engine.test-fixture";
import type { BaseSchema } from "./model";
import { tablePage } from "./page";
import { applySchema, previewSchema, retire } from "./schema-change";
import { GridsDbError, type Host } from "./store";

const schema: BaseSchema = {
  version: 1,
  tables: [
    {
      name: "parent",
      label: "Parents",
      fields: [{ name: "title", label: "Title", type: "text", required: true }],
      rules: { search: ["title"] },
    },
    { name: "child", label: "Children", fields: [{ name: "parent_id", label: "Parent", type: "reference", table: "parent" }], rules: {} },
  ],
};

export function trashSuite(host: Host) {
  describe(`draft trash on ${host.kind}`, () => {
    let n = 0;
    const fresh = () => GridsBase.create(host, `trash${n++}`, schema, frozenClock());

    test("trash totals count only the selected table's headers and stop at the platform page cap", async () => {
      const base = await fresh();
      expect(await base.countTrashed("parent")).toEqual({ total: 0, totalCapped: false });
      await base.tx(anna, [
        {
          sql: `INSERT INTO parent (title, created_at, created_by, updated_at, updated_by) VALUES ${Array.from({ length: 1000 }, () => "('Draft',?1,?2,?1,?2)").join(",")}`,
          params: [frozenClock()(), anna.id],
        },
      ]);
      await base.tx(anna, [{ sql: "DELETE FROM parent" }]);
      expect(await base.countTrashed("parent")).toEqual({ total: 1000, totalCapped: false });
      const extra = await base.insert(anna, "parent", { title: "One beyond the cap" });
      await base.delete(anna, "parent", extra);
      const read = spyOn(base.store, "query");
      try {
        expect(await base.countTrashed("parent")).toEqual({ total: 1000, totalCapped: true });
        expect(read).toHaveBeenCalledTimes(1);
        expect(read.mock.calls[0]).toEqual([
          "SELECT count(*) AS total FROM (SELECT 1 FROM grids_trash WHERE table_name = ? LIMIT ?)",
          ["parent", 1001],
        ]);
      } finally {
        read.mockRestore();
      }
      expect(await base.countTrashed("child")).toEqual({ total: 0, totalCapped: false });
      await base.restore(anna, "parent", extra, { expectRevision: 1 });
      expect(await base.countTrashed("parent")).toEqual({ total: 1000, totalCapped: false });
    });

    test("markTrashed refuses invalid UUIDs and retired generations without leaving a trash marker", async () => {
      const base = await fresh();
      const invalid = await base.markTrashed(anna, "not-a-uuid").catch((error: unknown) => error);
      expect(invalid).toBeInstanceOf(GridsDbError);
      expect(invalid).toMatchObject({ code: "trash", message: "invalid base deletion identity" });
      expect(await base.store.query("SELECT value FROM grids_meta WHERE key = 'trashed'")).toEqual([]);
      const id = await base.insert(anna, "parent", { title: "Still writable" });
      const before = await base.get("parent", id);
      await retire(base.store, "trash_retired_generation");
      const retired = await base.markTrashed(ben, "11111111-1111-4111-8111-111111111111").catch((error: unknown) => error);
      expect(retired).toBeInstanceOf(GridsDbError);
      expect(retired).toMatchObject({ code: "restoring" });
      expect(await base.store.query("SELECT value FROM grids_meta WHERE key = 'trashed'")).toEqual([]);
      expect(await base.store.query("SELECT actor, now FROM grids_context")).toEqual([{ actor: null, now: null }]);
      expect(await base.get("parent", id)).toEqual(before);
    });

    test("trash file references survive import and preview upgrade independently of audit images", async () => {
      const base = await GridsBase.create(
        host,
        `trashfiles${n++}`,
        {
          ...schema,
          tables: schema.tables.map((t) => (t.name === "parent" ? { ...t, fields: [...t.fields, { name: "scan", type: "file" }] } : t)),
        },
        frozenClock(),
      );
      const bytes = new Uint8Array([1, 2]);
      const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      await base.stageFileChunk(anna, { sha256, n: 0, bytes, maxBytes: 2 });
      await base.publishFile(anna, {
        uploadId: (await base.readFileUpload(sha256))!.uploadId,
        sha256,
        type: "application/pdf",
        size: 2,
        chunks: 1,
      });
      const id = await base.insert(anna, "parent", { title: "Retained snapshot", scan: `file:${sha256}:scan.pdf` });
      await base.delete(anna, "parent", id);
      // Import may have metadata-only history; the trash snapshot is still a retained record.
      const db = Database.deserialize(await base.store.exportFile());
      let file: Uint8Array;
      try {
        db.run("DROP TRIGGER grids_audit_no_update");
        db.run("UPDATE grids_audit SET before = NULL, after = NULL");
        file = db.serialize();
      } finally {
        db.close();
      }
      const copy = await importBase(host, `trashfiles${n++}`, file, frozenClock(), { bytes: 64 * 1024 * 1024 });
      expect(await copy.collectUnusedFiles(anna, { olderThan: "2026-12-01T00:00:00Z", maxBytes: 64 * 1024 * 1024 })).toEqual({
        after: null,
        removed: 0,
      });
      await copy.store.transaction([
        { sql: "DROP TRIGGER grids_file_trash_insert" },
        { sql: "DROP TRIGGER grids_file_trash_delete" },
        { sql: "DROP TABLE grids_file_trash_refs" },
        { sql: "UPDATE grids_meta SET value = '2' WHERE key = 'trash'" },
      ]);
      const opened = await GridsBase.open(copy.store, frozenClock());
      expect(await opened.store.query("SELECT sha256 FROM grids_file_trash_refs")).toEqual([{ sha256 }]);
      expect(await opened.collectUnusedFiles(anna, { olderThan: "2026-12-01T00:00:00Z", maxBytes: 64 * 1024 * 1024 })).toEqual({
        after: null,
        removed: 0,
      });
      await opened.purge(ben, "parent", id, { expectRevision: 1 });
      expect(await opened.store.query("SELECT sha256 FROM grids_file_trash_refs")).toEqual([]);
      expect(await opened.collectUnusedFiles(anna, { olderThan: "2026-12-01T00:00:00Z", maxBytes: 64 * 1024 * 1024 })).toEqual({
        after: null,
        removed: 1,
      });
      expect(await opened.readFileChunk(sha256, 0)).toBeNull();
    });

    test("delete hides every active reader; restore keeps identity and creation stamps with a new revision", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "parent", { title: "Needle" });
      const original = (await base.get("parent", id))!;
      await base.delete(ben, "parent", id, { expectRevision: 0 });
      expect(await base.get("parent", id)).toBeNull();
      expect((await tablePage(base, "parent", { search: "Needle" })).rows).toEqual([]);
      expect(await base.tx(anna, [{ sql: "SELECT count(*) AS n FROM parent", mode: "query" }])).toMatchObject([{ data: [{ n: 0 }] }]);
      const trashed = (await base.getTrashed("parent", id))!;
      expect(trashed.record).toEqual({ ...original, revision: 1 });
      expect(trashed.deletion.deletedBy).toBe(ben.id);
      expect(trashed.deletion.deletionId).toMatch(/^[0-9a-f-]{36}$/);
      await expect(base.restore(anna, "parent", id, { expectRevision: 0 })).rejects.toMatchObject({ code: "changed" });
      await base.restore(anna, "parent", id, { expectRevision: 1 });
      expect(await base.get("parent", id)).toMatchObject({
        id,
        title: "Needle",
        revision: 2,
        created_by: anna.id,
        created_at: original.created_at,
        updated_by: anna.id,
      });
      expect(await base.getTrashed("parent", id)).toBeNull();
      expect((await tablePage(base, "parent", { search: "Needle" })).rows).toHaveLength(1);
      const history = await base.audit("parent", id);
      expect(history.map((r) => r.op)).toEqual(["insert", "delete", "insert"]);
      expect(JSON.parse(String(history[1]!.after))._trash).toEqual(trashed.deletion);
      expect(JSON.parse(String(history[2]!.before))._trash).toEqual(trashed.deletion);
      expect(await base.store.query("SELECT key FROM grids_meta WHERE key LIKE 'trash_%'")).toEqual([]);
    });

    test("SQL deletes also trash, pagination survives purging the previous page, and purged IDs stay reserved", async () => {
      const base = await fresh();
      const first = await base.insert(anna, "parent", { title: "First" });
      const second = await base.insert(anna, "parent", { title: "Second" });
      await base.tx(ben, [{ sql: "DELETE FROM parent" }]);
      const rows = await base.listTrashed("parent", { limit: 1 });
      expect(rows[0]!.record.id).toBe(first);
      expect((await base.getTrashed("parent", second))!.deletion.deletionId).not.toBe(rows[0]!.deletion.deletionId);
      await base.purge(anna, "parent", first, { expectRevision: 1 });
      expect((await base.listTrashed("parent", { after: first }))[0]!.record.id).toBe(second);
      expect(await base.getTrashed("parent", first)).toBeNull();
      expect(await base.insert(anna, "parent", { title: "Third" })).toBeGreaterThan(second);
      const history = await base.audit("parent", first);
      expect(history.at(-1)!.after).toBeNull();
      expect(JSON.parse(String(history.at(-1)!.before))._trash).toBeDefined();
      const marker = { id: first, revision: 1, _trash: rows[0]!.deletion };
      expect(JSON.parse(String(history.at(-1)!.before))).toEqual(marker);
      expect(JSON.parse(String(history[1]!.after))).toEqual(marker);
      expect(JSON.parse(String(history.at(-1)!.before)).title).toBeUndefined();
      // Earlier ordinary history remains; purge itself must not create another snapshot.
      expect(JSON.parse(String(history[0]!.after)).title).toBe("First");
      await expect(base.tx(anna, [{ sql: "DELETE FROM grids_trash" }])).rejects.toMatchObject({ code: "statement" });
      await expect(base.store.transaction([{ sql: "DELETE FROM grids_trash" }])).rejects.toMatchObject({ code: "trash" });
    });

    test("trash preserves typed lists, multiple people and booleans independently of the current schema", async () => {
      const base = await GridsBase.create(
        host,
        `trash_values${n++}`,
        {
          version: 1,
          tables: [
            {
              name: "entry",
              label: "Entry",
              fields: [
                { name: "enabled", type: "boolean" },
                { name: "people", type: "person", multiple: true },
                { name: "lines", type: "list", maxItems: 10, fields: [{ name: "note", type: "text" }] },
              ],
              rules: {},
            },
          ],
        },
        frozenClock(),
      );
      const values = { enabled: true, people: [anna.id, "group:team"], lines: [{ note: "Saved" }] };
      const id = await base.insert(anna, "entry", values);
      await base.delete(ben, "entry", id);
      expect((await base.getTrashed("entry", id))!.record).toMatchObject(values);
      await base.restore(anna, "entry", id, { expectRevision: 1 });
      expect(await base.get("entry", id)).toMatchObject({ ...values, revision: 2 });
    });

    test("references refuse an active parent delete; restoration requires the parent to be active", async () => {
      const base = await fresh();
      const parent = await base.insert(anna, "parent", { title: "Parent" });
      const child = await base.insert(anna, "child", { parent_id: parent });
      await expect(base.delete(anna, "parent", parent)).rejects.toMatchObject({ code: "reference" });
      expect(await base.getTrashed("parent", parent)).toBeNull();
      await base.delete(anna, "child", child);
      await base.delete(anna, "parent", parent);
      await expect(base.restore(anna, "child", child, { expectRevision: 1 })).rejects.toMatchObject({ code: "reference" });
      expect(await base.getTrashed("child", child)).not.toBeNull();
      await base.restore(anna, "parent", parent, { expectRevision: 1 });
      await base.restore(anna, "child", child, { expectRevision: 1 });
    });

    test("removing a table with trash is refused in preview and commit; changed rules are checked on restore", async () => {
      const base = await GridsBase.create(host, `trash_schema${n++}`, { version: 1, tables: [schema.tables[0]!] }, frozenClock());
      const id = await base.insert(anna, "parent", { title: "Needle" });
      await base.delete(anna, "parent", id);
      const empty = { version: 1, tables: [] };
      expect((await previewSchema(base, empty)).trashed).toEqual([{ table: "parent", records: 1 }]);
      await expect(applySchema(base, anna, empty, { expectVersion: 1, backupName: "blocked_trash" })).rejects.toMatchObject({
        code: "trash_schema",
      });
      const next = structuredClone(base.schema);
      next.tables[0]!.fields.push({ type: "text", name: "mandatory", label: "Mandatory", required: true });
      await applySchema(base, anna, next, { expectVersion: 1, backupName: "new_required" });
      await expect(base.restore(anna, "parent", id, { expectRevision: 1 })).rejects.toMatchObject({ code: "required" });
      expect(await base.getTrashed("parent", id)).not.toBeNull();
    });

    test("a schema type change never makes old trash unreadable, and restore validates the new type", async () => {
      const base = await GridsBase.create(host, `trash_type${n++}`, { version: 1, tables: [schema.tables[0]!] }, frozenClock());
      const id = await base.insert(anna, "parent", { title: "not a number" });
      await base.delete(ben, "parent", id);
      const next = structuredClone(base.schema);
      next.tables[0]!.fields = [{ name: "title", label: "Title", type: "integer" }];
      next.tables[0]!.rules.search = [];
      await applySchema(base, anna, next, { expectVersion: 1, backupName: `trash_type_backup${n++}` });
      expect((await base.getTrashed("parent", id))!.record.title).toBe("not a number");
      await expect(base.restore(anna, "parent", id, { expectRevision: 1 })).rejects.toMatchObject({ code: "value" });
      expect(await base.getTrashed("parent", id)).not.toBeNull();
    });

    test("export/import keeps trash hidden, restorable and above the identity floor", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "parent", { title: "Needle" });
      await base.delete(ben, "parent", id);
      const saved = await base.getTrashed("parent", id);
      const copied = await importBase(host, `trash_import${n++}`, await base.store.exportFile(), frozenClock(), {
        bytes: 64 * 1024 * 1024,
      });
      expect(await copied.get("parent", id)).toBeNull();
      expect(await copied.getTrashed("parent", id)).toEqual(saved);
      expect(await copied.insert(anna, "parent", { title: "New" })).toBeGreaterThan(id);
      await copied.restore(ben, "parent", id, { expectRevision: 1 });
      expect(await copied.get("parent", id)).toMatchObject({ title: "Needle", revision: 2 });
    });

    test("import reserves trash identities even without audit, and refuses broken or conflicting snapshots", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "parent", { title: "Needle" });
      await base.delete(anna, "parent", id);
      const file = await base.store.exportFile();
      const tamper = (statements: string[]) => {
        const db = Database.deserialize(file);
        try {
          for (const { name } of db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'trigger'").all())
            db.run(`DROP TRIGGER "${name}"`);
          for (const sql of statements) db.run(sql);
          return db.serialize();
        } finally {
          db.close();
        }
      };
      const copied = await importBase(
        host,
        `trash_no_audit${n++}`,
        tamper(["DELETE FROM grids_audit", "DELETE FROM grids_meta WHERE key = 'record_floor'"]),
        frozenClock(),
        { bytes: 64 * 1024 * 1024 },
      );
      expect(await copied.insert(anna, "parent", { title: "New" })).toBeGreaterThan(id);
      await copied.restore(ben, "parent", id, { expectRevision: 1 });
      const invalid = [
        ["UPDATE grids_trash SET deletion_id = 'not-a-uuid'"],
        ["UPDATE grids_trash SET record = json_set(record, '$.created_by', 123)"],
        [
          `INSERT INTO parent (id,title,created_at,created_by,updated_at,updated_by) VALUES (${id}, 'Forged', '2026-12-03T12:00:00Z', 'account:anna', '2026-12-03T12:00:00Z', 'account:anna')`,
        ],
      ];
      for (const sql of invalid)
        await expect(
          importBase(host, `trash_invalid${n++}`, tamper(sql), frozenClock(), { bytes: 64 * 1024 * 1024 }),
        ).rejects.toMatchObject({ code: "import" });
    });

    test("a delete after schema preview blocks table removal inside the commit", async () => {
      const base = await GridsBase.create(host, `trash_race${n++}`, { version: 1, tables: [schema.tables[0]!] }, frozenClock());
      const id = await base.insert(anna, "parent", { title: "Late delete" });
      const original = base.store.transaction.bind(base.store);
      let raced = false;
      const tx = spyOn(base.store, "transaction").mockImplementation(async (statements) => {
        if (!raced && statements.some((st) => st.sql.startsWith("INSERT INTO grids_migrations"))) {
          raced = true;
          await base.delete(ben, "parent", id);
        }
        return original(statements);
      });
      try {
        await expect(
          applySchema(base, anna, { version: 1, tables: [] }, { expectVersion: 1, backupName: `trash_race_backup${n++}` }),
        ).rejects.toMatchObject({ code: "trash_schema" });
      } finally {
        tx.mockRestore();
      }
      expect(raced).toBe(true);
      expect(await base.getTrashed("parent", id)).not.toBeNull();
      expect((await GridsBase.open(base.store, frozenClock())).schema.tables).toHaveLength(1);
    });

    test("installing trash on an older preview fences old writers until every trigger is ready", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "parent", { title: "Old preview" });
      await base.store.transaction([{ sql: "DELETE FROM grids_meta WHERE key = 'trash'" }]);
      const original = base.store.transaction.bind(base.store);
      let checked = false;
      const tx = spyOn(base.store, "transaction").mockImplementation(async (statements) => {
        if (!checked && statements.some((st) => st.sql.startsWith("DROP TRIGGER"))) {
          checked = true;
          await expect(base.delete(anna, "parent", id)).rejects.toMatchObject({ code: "unavailable" });
        }
        return original(statements);
      });
      try {
        await GridsBase.open(base.store, frozenClock());
      } finally {
        tx.mockRestore();
      }
      expect(checked).toBe(true);
      await base.delete(ben, "parent", id);
      expect((await base.getTrashed("parent", id))!.deletion.deletedBy).toBe(ben.id);
    });

    test("opening a previous trash format replaces snapshot-copying lifecycle triggers", async () => {
      const base = await fresh();
      const id = await base.insert(anna, "parent", { title: "Private contents" });
      await base.store.transaction([
        { sql: "UPDATE grids_meta SET value = '1' WHERE key = 'trash'" },
        { sql: "DROP TRIGGER grids_trash_purge" },
        { sql: "CREATE TRIGGER grids_trash_purge AFTER DELETE ON grids_trash BEGIN SELECT RAISE(ABORT, 'grids:old_trigger'); END" },
      ]);
      const opened = await GridsBase.open(base.store, frozenClock());
      await opened.delete(ben, "parent", id);
      await opened.purge(anna, "parent", id, { expectRevision: 1 });
      const history = await opened.audit("parent", id);
      expect(JSON.parse(String(history[1]!.after)).title).toBeUndefined();
      expect(JSON.parse(String(history.at(-1)!.before)).title).toBeUndefined();
      expect(await opened.store.query("SELECT value FROM grids_meta WHERE key = 'trash'")).toEqual([{ value: "3" }]);
    });

    test("final records refuse every delete with the reversal error, while a trashed reversal draft frees the original", async () => {
      const base = await GridsBase.create(host, `trash_invoice${n++}`, invoicesSchema, frozenClock());
      const customer = await base.insert(anna, "customer", { name: "Ada" });
      const invoice = await base.insert(anna, "invoice", {
        customer_id: customer,
        issue_date: "2026-11-30",
        kind: "invoice",
        lines: sampleLines,
      });
      await base.finalise(anna, "invoice", invoice, { vat_total: 4055, gross_total: 25787, pdf: "file:re.pdf", einvoice: "file:re.xml" });
      await expect(base.delete(anna, "invoice", invoice)).rejects.toMatchObject({ code: "final_record" });
      await expect(base.tx(anna, [{ sql: "DELETE FROM invoice" }])).rejects.toMatchObject({ code: "final_record" });
      expect(await base.listTrashed("invoice")).toEqual([]);
      const payment = await base.insert(anna, "payment", { invoice_id: invoice, amount: 125, paid_on: "2026-11-30" });
      const final = (await base.get("invoice", invoice))!;
      expect(final.paid_total).toBe(125);
      await base.delete(anna, "payment", payment);
      expect((await base.get("invoice", invoice))!.paid_total).toBe(0);
      await base.restore(ben, "payment", payment, { expectRevision: 1 });
      expect(await base.get("invoice", invoice)).toEqual(final);
      const draft = await base.reverse(anna, "invoice", invoice, { kind: "reversal" });
      await base.delete(anna, "invoice", draft);
      await base.reverse(anna, "invoice", invoice, { kind: "reversal" });
      await expect(base.restore(anna, "invoice", draft, { expectRevision: 1 })).rejects.toMatchObject({ code: "unique" });
    });
  });
}
