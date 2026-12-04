import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import * as filesystem from "node:fs/promises";
import { unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { dryRun, GridsBase, importBase, rebuildImport } from "./base";
import { bootstrap, finaliseColumns, systemColumns } from "./ddl";
import { anna, ben, convertField, frozenClock, invoicesSchema, sampleLines } from "./engine.test-fixture";
import type { BaseSchema, Field } from "./model";
import { tablePage } from "./page";
import { TABLE_FIELDS_MAX } from "./schema";
import { applySchema, previewSchema, recordRestore } from "./schema-change";
import { type BaseStore, GridsDbError, type Host } from "./store";

const code = async (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof GridsDbError ? e.code : Promise.reject(e)),
  );
/** A generous budget; the real one comes from the base quota. */
const limits = { bytes: 64 * 1024 * 1024 };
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

    test("a wide record with a 215 KiB text value can be read and finalised", async () => {
      const base = await GridsBase.create(
        host,
        `int${n++}`,
        {
          version: 1,
          tables: [
            {
              name: "wide",
              label: "Wide",
              fields: [
                { name: "number", type: "sequence", prefix: "N-", width: 4 },
                { name: "body", type: "longtext" },
                ...Array.from({ length: 20 }, (_, i) => ({ name: `field_${i}`, type: "text" as const })),
              ],
              rules: { finalise: { sequenceField: "number" } },
            },
          ],
        },
        frozenClock(),
      );
      const body = "x".repeat(215 * 1024);
      const id = await base.insert(anna, "wide", { body });
      expect((await base.get("wide", id))?.body).toBe(body);
      await base.update(anna, "wide", id, {}, { finalize: true, expectRevision: 0 });
      expect(await base.get("wide", id)).toMatchObject({ body, state: "final", number: "N-0001", revision: 1 });
    });

    test("the field limit preserves nulls and nested values in reads, pages, history and finalisation", async () => {
      const base = await GridsBase.create(
        host,
        `int${n++}`,
        {
          version: 1,
          tables: [
            {
              name: "wide",
              label: "Wide",
              fields: [
                { name: "number", type: "sequence", prefix: "N-", width: 4 },
                ...Array.from({ length: TABLE_FIELDS_MAX - 3 }, (_, i) => ({ name: `field_${i}`, type: "integer" as const })),
                { name: "flag", type: "boolean" },
                { name: "items", type: "list", maxItems: 1, fields: [{ name: "value", type: "integer" }] },
              ],
              rules: { finalise: { sequenceField: "number" } },
            },
          ],
        },
        frozenClock(),
      );
      const id = await base.insert(anna, "wide", { field_0: 42, flag: true, items: [{ value: 7 }] });
      const row = await base.get("wide", id);
      expect(Object.keys(row!)).toHaveLength(TABLE_FIELDS_MAX + 9);
      expect(row).toMatchObject({
        field_0: 42,
        [`field_${TABLE_FIELDS_MAX - 4}`]: null,
        flag: true,
        items: [{ value: 7 }],
        finalised_at: null,
      });
      const page = await tablePage(base, "wide", { group: "state" });
      expect(page.rows).toEqual([row!]);
      expect(page.groups[0]!.sums[`field_${TABLE_FIELDS_MAX - 4}`]).toBe(0);
      const [audit] = await base.audit("wide", id);
      expect(JSON.parse(String(audit!.after))).toMatchObject({ [`field_${TABLE_FIELDS_MAX - 4}`]: null, flag: 1, items: '[{"value":7}]' });
      await base.finalise(anna, "wide", id);
      const final = await base.get("wide", id);
      expect(final).toMatchObject({ state: "final", number: "N-0001" });
      expect((await tablePage(base, "wide", {})).rows).toEqual([final!]);
      const [last] = await base.audit("wide", id, { order: "newest", limit: 1 });
      expect(JSON.parse(String(last!.after)).state).toBe("final");
    });

    test("history snapshots over 512 KiB can be read in both cursor directions", async () => {
      const base = await GridsBase.create(
        host,
        `int${n++}`,
        {
          version: 1,
          tables: [{ name: "notes", label: "Notes", fields: [{ name: "body", type: "longtext" }], rules: {} }],
        },
        frozenClock(),
      );
      const body = "x".repeat(540 * 1024);
      const id = await base.insert(anna, "notes", { body });
      await base.update(anna, "notes", id, { body: "short" });
      const [first] = await base.audit("notes", id, { limit: 1 });
      expect(JSON.parse(String(first!.after)).body).toBe(body);
      const [last] = await base.audit("notes", id, { order: "newest", limit: 1 });
      expect(JSON.parse(String(last!.before)).body).toBe(body);
      expect((await base.audit("notes", id, { order: "newest", before: Number(last!.id), limit: 1 }))[0]).toEqual(first!);
    });
    /** The exported file, changed the way someone with the file could change it. */
    const tampered = async (base: GridsBase, sql: string[]) => {
      const db = Database.deserialize(await base.store.exportFile());
      db.run("PRAGMA ignore_check_constraints = ON");
      for (const t of db.query("SELECT name FROM sqlite_schema WHERE type = 'trigger'").all() as { name: string }[])
        db.run(`DROP TRIGGER "${t.name}"`);
      for (const s of sql) db.run(s);
      return new Uint8Array(db.serialize());
    };

    test("one field beyond the limit is a schema refusal before create or upload import publication", async () => {
      const base = await GridsBase.create(
        host,
        `int${n++}`,
        {
          version: 1,
          tables: [{ name: "notes", label: "Notes", fields: [], rules: {} }],
        },
        frozenClock(),
      );
      const oversized: BaseSchema = {
        version: 1,
        tables: [
          {
            ...base.schema.tables[0]!,
            fields: Array.from({ length: TABLE_FIELDS_MAX + 1 }, (_, i) => ({ name: `field_${i}`, type: "integer" })),
          },
        ],
      };
      const refusal = { code: "schema", message: expect.stringContaining(`at most ${TABLE_FIELDS_MAX} fields`) };
      await expect(GridsBase.create(host, `int${n++}`, oversized, frozenClock())).rejects.toMatchObject(refusal);
      const json = JSON.stringify(oversized);
      const input = join(tmpdir(), `grids-schema-limit-${crypto.randomUUID()}.sqlite`);
      const output = `${input}.rebuilt`;
      await writeFile(input, await tampered(base, [`UPDATE grids_meta SET value = '${json.replaceAll("'", "''")}' WHERE key = 'schema'`]), {
        flag: "wx",
        mode: 0o600,
      });
      try {
        await expect(rebuildImport({ input, output }, limits)).rejects.toMatchObject(refusal);
        expect(await Bun.file(output).exists()).toBe(false);
      } finally {
        await unlink(input);
      }
    });

    // Reproduce files created before the growth limit, using the same DDL those versions emitted.
    const storedWide = async (count: number, finalise = false) => {
      const schema: BaseSchema = {
        version: 1,
        tables: [
          {
            name: "wide",
            label: "Wide",
            fields: [
              { name: "number", type: "sequence", prefix: "N-", width: 4 },
              { name: "value", type: "text" },
              ...Array.from({ length: count - 2 }, (_, i) => ({ name: `field_${i}`, type: "integer" as const })),
            ],
            rules: finalise ? { finalise: { sequenceField: "number" } } : {},
          },
        ],
      };
      const store = await host.create(`int${n++}`);
      const statements = bootstrap(schema);
      for (let at = 0; at < statements.length; at += 100) await store.transaction(statements.slice(at, at + 100));
      return GridsBase.open(store, frozenClock());
    };

    test("stored wider schemas remain readable and restorable and can shrink without growing", async () => {
      const base = await storedWide(256 - systemColumns.length);
      const id = await base.insert(anna, "wide", { value: "42" });
      const schema = base.schema;
      const growing: BaseSchema = {
        ...schema,
        tables: schema.tables.map((t) => ({ ...t, fields: [...t.fields, { name: "extra", type: "integer" }] })),
      };
      await expect(previewSchema(base, growing)).rejects.toMatchObject({ code: "schema" });
      const retyped: BaseSchema = {
        ...schema,
        tables: schema.tables.map((t) => ({
          ...t,
          fields: t.fields.map((f) => (f.name === "value" ? { name: f.name, type: "integer" } : f)),
        })),
      };
      await expect(previewSchema(base, retyped)).rejects.toMatchObject({ code: "schema", message: expect.stringContaining("temporary") });
      await expect(
        dryRun(base, { op: "change_type", table: "wide", field: "value", to: { name: "value", type: "integer" } }),
      ).rejects.toMatchObject({ code: "schema" });
      const finalisable = { ...schema, tables: schema.tables.map((t) => ({ ...t, rules: { finalise: { sequenceField: "number" } } })) };
      await expect(previewSchema(base, finalisable)).rejects.toMatchObject({ code: "schema" });
      // Restoring an owned backup treats its verified schema as stored state, not an uploaded schema.
      await base.store.transaction([{ sql: "INSERT INTO grids_meta (key, value) VALUES ('retired', 'probe')" }]);
      await recordRestore(base.store, anna, { version: 2, before: 1, backup: "v1" });
      const restored = await GridsBase.open(base.store, frozenClock());
      expect((await restored.get("wide", id))?.value).toBe("42");
      expect((await tablePage(restored, "wide", {})).rows[0]?.value).toBe("42");
      const smaller = { ...restored.schema, tables: restored.schema.tables.map((t) => ({ ...t, fields: t.fields.slice(0, -1) })) };
      await applySchema(restored, anna, smaller, { expectVersion: 2, backupName: "smaller" });
      expect(restored.schema.tables[0]!.fields).toHaveLength(249);
      expect((await restored.get("wide", id))?.value).toBe("42");
    });

    test("a finalisable table at the growth limit has room for a type conversion; a full legacy table is refused", async () => {
      const base = await storedWide(TABLE_FIELDS_MAX, true);
      const id = await base.insert(anna, "wide", { value: "42" });
      const next: BaseSchema = {
        ...base.schema,
        tables: base.schema.tables.map((t) => ({
          ...t,
          fields: t.fields.map((f) => (f.name === "value" ? { name: f.name, type: "integer" } : f)),
        })),
      };
      await applySchema(base, anna, next, { expectVersion: 1, backupName: "converted" });
      expect((await base.get("wide", id))?.value).toBe(42);
      await base.finalise(anna, "wide", id);
      expect((await base.get("wide", id))?.state).toBe("final");
      const full = await storedWide(256 - systemColumns.length - finaliseColumns.length, true);
      const fullNext: BaseSchema = {
        ...full.schema,
        tables: full.schema.tables.map((t) => ({
          ...t,
          fields: t.fields.map((f) => (f.name === "value" ? { name: f.name, type: "integer" } : f)),
        })),
      };
      await expect(previewSchema(full, fullNext)).rejects.toMatchObject({ code: "schema", message: expect.stringContaining("temporary") });
    });

    test("large trash snapshots use the same value budget through delete, list and restore", async () => {
      const fields: Field[] = ["a", "b", "c"].map((name) => ({ name, type: "longtext" }));
      const base = await GridsBase.create(
        host,
        `int${n++}`,
        { version: 1, tables: [{ name: "notes", label: "Notes", fields, rules: {} }] },
        frozenClock(),
      );
      const values = { a: "a".repeat(215 * 1024), b: "b".repeat(215 * 1024), c: "c".repeat(215 * 1024) };
      const id = await base.insert(anna, "notes", values);
      await base.delete(anna, "notes", id);
      expect((await base.getTrashed("notes", id))?.record).toMatchObject(values);
      expect((await base.listTrashed("notes"))[0]?.record).toMatchObject(values);
      await base.restore(anna, "notes", id, { expectRevision: 1 });
      expect(await base.get("notes", id)).toMatchObject(values);
      expect(await base.listTrashed("notes")).toEqual([]);
    });

    test("refsum and read-time fields fit at the field limit in get and page", async () => {
      const fields: Field[] = [
        { name: "number", type: "sequence", prefix: "N-", width: 4 },
        { name: "total", type: "refsum", table: "child", ref: "parent", of: "amount" },
        { name: "twice", type: "decimal", scale: 0, formula: { op: "mul", args: [{ ref: "total" }, { const: "2" }] } },
        ...Array.from({ length: TABLE_FIELDS_MAX - 3 }, (_, i) => ({ name: `field_${i}`, type: "integer" as const })),
      ];
      const base = await GridsBase.create(
        host,
        `int${n++}`,
        {
          version: 1,
          tables: [
            { name: "wide", label: "Wide", fields, rules: { finalise: { sequenceField: "number" } } },
            {
              name: "child",
              label: "Child",
              fields: [
                { name: "parent", type: "reference", table: "wide" },
                { name: "amount", type: "integer" },
              ],
              rules: {},
            },
          ],
        },
        frozenClock(),
      );
      const id = await base.insert(anna, "wide", {});
      await base.insert(anna, "child", { parent: id, amount: 21 });
      const row = await base.get("wide", id);
      expect(row).toMatchObject({ total: 21, twice: 42 });
      expect(Object.keys(row!)).toHaveLength(TABLE_FIELDS_MAX + systemColumns.length + finaliseColumns.length);
      expect((await tablePage(base, "wide", {})).rows).toEqual([row!]);
      await base.finalise(anna, "wide", id);
      expect((await tablePage(base, "wide", {})).rows[0]).toMatchObject({ total: 21, twice: 42, state: "final" });
    });

    test("the file import rebuild returns a searchable file and closes both local handles before installation", async () => {
      const { base, customer } = await fresh();
      const original = await base.store.exportFile();
      const input = join(tmpdir(), `grids-file-import-${crypto.randomUUID()}.sqlite`);
      const output = `${input}.rebuilt`;
      await writeFile(input, original, { flag: "wx", mode: 0o600 });
      try {
        const close = spyOn(Database.prototype, "close");
        let rebuilt: Awaited<ReturnType<typeof rebuildImport>>;
        try {
          rebuilt = await rebuildImport({ input, output }, limits);
          expect(close).toHaveBeenCalledTimes(2);
        } finally {
          close.mockRestore();
        }
        expect(rebuilt.schema).toEqual(base.schema);
        expect(rebuilt.file).toBe(output);
        const db = new Database(rebuilt.file, { readonly: true });
        try {
          expect(db.query("SELECT rowid FROM customer_search WHERE customer_search MATCH 'Lindqvist'").all()).toEqual([
            { rowid: customer },
          ]);
          expect(db.query("PRAGMA integrity_check").values()).toEqual([["ok"]]);
          expect(db.query("SELECT count(*) AS n FROM invoice").get()).toEqual({ n: 1 });
        } finally {
          db.close();
        }
        // A caller-owned destination is never overwritten, including an alias of the input.
        await expect(rebuildImport({ input, output }, limits)).rejects.toMatchObject({ code: "EEXIST" });
        await expect(rebuildImport({ input, output: input }, limits)).rejects.toMatchObject({ code: "EEXIST" });
        expect([...new Uint8Array(await Bun.file(input).arrayBuffer())]).toEqual([...original]);
      } finally {
        await Promise.all([input, output].map((path) => unlink(path).catch(() => undefined)));
      }
    });

    test("WAL-marked private inputs normalize only their journal header and leave no sidecars", async () => {
      const { base } = await fresh();
      const file = (await base.store.exportFile()).slice();
      file[18] = 2;
      file[19] = 2;
      const input = join(tmpdir(), `grids-WAL #? import-${crypto.randomUUID()}.sqlite`);
      const output = `${input}.rebuilt`;
      await writeFile(input, file, { flag: "wx", mode: 0o600 });
      try {
        await rebuildImport({ input, output }, limits);
        file[18] = 1;
        file[19] = 1;
        expect(new Uint8Array(await Bun.file(input).arrayBuffer())).toEqual(file);
        for (const path of [input, output])
          for (const suffix of ["-wal", "-shm", "-journal"]) expect(await Bun.file(path + suffix).exists()).toBe(false);
      } finally {
        await Promise.all([input, output].map((path) => unlink(path).catch(() => undefined)));
      }
    });

    test("import checks declared cell lengths and the SQL row budget before copying values into JS", async () => {
      const { base } = await fresh();
      for (const [sql, message] of [
        ["UPDATE customer SET name = replace(hex(zeroblob(101)), '0', 'x')", "imported customer.name exceeds its length limit"],
        ["UPDATE customer SET name = hex(zeroblob(524289))", "imported row in customer exceeds the SQL response budget"],
        [
          "UPDATE grids_meta SET value = hex(zeroblob(524289)) WHERE key = 'schema'",
          "imported row in grids_meta exceeds the SQL response budget",
        ],
      ]) {
        const input = join(tmpdir(), `grids-cell-import-${crypto.randomUUID()}.sqlite`);
        const output = `${input}.rebuilt`;
        await writeFile(input, await tampered(base, [sql!]), { flag: "wx", mode: 0o600 });
        try {
          await expect(rebuildImport({ input, output }, limits)).rejects.toMatchObject({ code: "import", message });
        } finally {
          await Promise.all([input, output].map((path) => unlink(path).catch(() => undefined)));
        }
      }
    });

    test.each([
      { name: "output headroom below the budget", low: 0, probeFails: false, code: "unavailable" },
      { name: "temporary headroom below the budget", low: 1, probeFails: false, code: "unavailable" },
      { name: "unknown filesystem headroom", low: -1, probeFails: true, code: "unavailable" },
      { name: "both filesystems have the full budget available", low: -1, probeFails: false, code: "import_too_large" },
    ])("SQLITE_FULL classification: $name", async ({ low, probeFails, code }) => {
      const { base } = await fresh();
      const input = join(tmpdir(), `grids-full-import-${crypto.randomUUID()}.sqlite`);
      const output = `${input}.rebuilt`;
      await writeFile(input, await base.store.exportFile(), { flag: "wx", mode: 0o600 });
      const actual = await filesystem.statfs(tmpdir(), { bigint: true });
      const space = spyOn(filesystem, "statfs");
      if (probeFails) space.mockRejectedValue(new Error("filesystem headroom unavailable"));
      else
        for (const index of [0, 1])
          space.mockResolvedValueOnce({ ...actual, bsize: 4096n, bavail: BigInt(limits.bytes / 4096) - (index === low ? 1n : 0n) });
      const run = Database.prototype.run;
      let simulated = false;
      const full = spyOn(Database.prototype, "run").mockImplementation(function (this: Database, sql, ...bindings) {
        if (sql.startsWith("CREATE TABLE") && !simulated) {
          simulated = true;
          throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
        }
        return run.call(this, sql, ...bindings);
      });
      try {
        await expect(rebuildImport({ input, output }, limits)).rejects.toMatchObject({ code });
        expect(simulated).toBe(true);
        expect(space.mock.calls.map(([path]) => path)).toEqual([dirname(output), tmpdir()]);
      } finally {
        full.mockRestore();
        space.mockRestore();
        await Promise.all([input, output].map((path) => unlink(path).catch(() => undefined)));
      }
    });

    test("import bounds the rebuilt database when derived search data exceeds the input budget", async () => {
      const schema: BaseSchema = {
        version: 1,
        tables: [
          {
            name: "document",
            label: "Documents",
            fields: [{ name: "body", type: "longtext" }],
            rules: { search: ["body"] },
          },
        ],
      };
      const base = await GridsBase.create(host, `int${n++}`, schema, frozenClock());
      await base.insert(anna, "document", {
        body: Array.from({ length: 10_000 }, (_, i) => `word${i.toString().padStart(5, "0")}`).join(" "),
      });
      const source = Database.deserialize(await base.store.exportFile());
      let file: Uint8Array;
      try {
        // An import never trusts derived indexes, so a valid input need not retain them.
        source.run("DROP TABLE document_search");
        source.run("VACUUM");
        file = new Uint8Array(source.serialize());
      } finally {
        source.close();
      }
      const input = join(tmpdir(), `grids-bounded-import-${crypto.randomUUID()}.sqlite`);
      const output = `${input}.rebuilt`;
      const retry = `${input}.retry`;
      await writeFile(input, file, { flag: "wx", mode: 0o600 });
      const budget = file.byteLength + 32 * 1024 + 17; // Include a non-page-aligned remainder.
      try {
        const close = spyOn(Database.prototype, "close");
        try {
          await expect(rebuildImport({ input, output }, { bytes: budget })).rejects.toMatchObject({
            code: "import_too_large",
          });
          expect(close).toHaveBeenCalledTimes(2);
        } finally {
          close.mockRestore();
        }
        expect(await Bun.file(output).size).toBeLessThanOrEqual(budget);
        expect(await Bun.file(`${output}-journal`).exists()).toBe(false);
        expect(await Bun.file(`${output}-wal`).exists()).toBe(false);
        expect([...new Uint8Array(await Bun.file(input).arrayBuffer())]).toEqual([...file]);
        // A failed private scratch is discarded; retry rebuilds from the untouched input.
        await rebuildImport({ input, output: retry }, limits);
        expect(await Bun.file(retry).size).toBeGreaterThan(budget);
        const db = new Database(retry, { readonly: true });
        try {
          expect(db.query("SELECT count(*) AS n FROM document_search WHERE document_search MATCH 'word09999'").get()).toEqual({ n: 1 });
          expect(db.query("PRAGMA integrity_check").values()).toEqual([["ok"]]);
        } finally {
          db.close();
        }
      } finally {
        await Promise.all([input, output, retry].map((path) => unlink(path).catch(() => undefined)));
      }
    });

    for (const [label, sql] of [
      ["malformed schema JSON", ["UPDATE grids_meta SET value = '{' WHERE key = 'schema'"]],
      ["missing metadata columns", ["DROP TABLE grids_meta", "CREATE TABLE grids_meta (other TEXT) STRICT"]],
    ] as const)
      test(`import normalizes ${label} errors and closes the source before creating output`, async () => {
        const { base } = await fresh();
        const file = await tampered(base, [...sql]);
        const input = join(tmpdir(), `grids-meta-import-${crypto.randomUUID()}.sqlite`);
        const output = `${input}.rebuilt`;
        await writeFile(input, file, { flag: "wx", mode: 0o600 });
        try {
          const close = spyOn(Database.prototype, "close");
          try {
            const result = rebuildImport({ input, output }, limits);
            await expect(result).rejects.toBeInstanceOf(GridsDbError);
            await expect(result).rejects.toMatchObject({ code: "import" });
            expect(close).toHaveBeenCalledTimes(1);
          } finally {
            close.mockRestore();
          }
          expect(await Bun.file(output).exists()).toBe(false);
          expect(await code(importBase(host, `int${n++}`, file, frozenClock(), limits))).toBe("import");
        } finally {
          await Promise.all([input, output].map((path) => unlink(path).catch(() => undefined)));
        }
      });

    test("import closes its temporary SQLite handles on success and each failure path", async () => {
      const { base, invoice } = await fresh();
      await base.finalise(ben, "invoice", invoice, issued);
      const valid = await base.store.exportFile();
      const badMeta = await tampered(base, ["UPDATE grids_meta SET value = 'unknown' WHERE key = 'format'"]);
      const badRow = await tampered(base, [`UPDATE invoice SET pdf = NULL WHERE id = ${invoice}`]);
      for (const [file, closes, result] of [
        [valid, 2, "ok"],
        [badMeta, 1, "import"],
        [badRow, 2, "import"],
      ] as const) {
        const close = spyOn(Database.prototype, "close");
        try {
          expect(await code(importBase(host, `int${n++}`, file, frozenClock(), limits))).toBe(result);
          expect(close).toHaveBeenCalledTimes(closes);
        } finally {
          close.mockRestore();
        }
      }
      const unavailable: Host = {
        kind: host.kind,
        create: (name) => host.create(name),
        importFile: async () => {
          throw new Error("host unavailable");
        },
      };
      const close = spyOn(Database.prototype, "close");
      try {
        await expect(importBase(unavailable, `int${n++}`, valid, frozenClock(), limits)).rejects.toThrow("host unavailable");
        expect(close).toHaveBeenCalledTimes(2);
      } finally {
        close.mockRestore();
      }
    });

    test("import refuses a finalised record without the fields finalising requires", async () => {
      const { base, invoice } = await fresh();
      await base.finalise(ben, "invoice", invoice, issued);
      const file = await tampered(base, [`UPDATE invoice SET pdf = NULL WHERE id = ${invoice}`]);
      expect(await code(importBase(host, `int${n++}`, file, frozenClock(), limits))).toBe("import");
    });

    test("import refuses numbers that do not match the gapless sequence", async () => {
      const { base, invoice } = await fresh();
      await base.finalise(ben, "invoice", invoice, issued);
      const file = await tampered(base, ["UPDATE grids_sequences SET next = 1"]);
      expect(await code(importBase(host, `int${n++}`, file, frozenClock(), limits))).toBe("import");
    });

    test("import refuses list rows the list's own rules refuse", async () => {
      const { base, invoice } = await fresh();
      const file = await tampered(base, [`UPDATE invoice SET lines = json_set(lines, '$[0].qty', 'viel') WHERE id = ${invoice}`]);
      expect(await code(importBase(host, `int${n++}`, file, frozenClock(), limits))).toBe("import");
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
      expect(await code(convertField(base, anna, step, { backupName: "pre" }))).toBe("conversion");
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
      expect(await code(convertField(view, anna, step, { backupName: "pre" }))).toBe("blocked");
      const after = (await base.get("invoice", invoice))!;
      expect([after.state, after.order_ref]).toEqual(["final", "77"]);
    });

    test("a value changed after the preview is refused, not cast; a conversion writes its audit rows", async () => {
      const { base, customer } = await fresh();
      const other = await base.insert(anna, "customer", { name: "Campus-Café Nord", discount: "2,5" });
      const step = {
        op: "change_type" as const,
        table: "customer",
        field: "discount",
        to: { name: "discount", type: "decimal" as const, scale: 2 },
      };
      await base.update(anna, "customer", customer, { discount: "3" });
      const editing: BaseStore = {
        name: base.store.name,
        transaction: (s) => base.store.transaction(s),
        query: (sql, params) => base.store.query(sql, params),
        exportFile: () => base.store.exportFile(),
        duplicate: async (target) => {
          await base.update(ben, "customer", other, { discount: "zwei" });
          return base.store.duplicate(target);
        },
      };
      expect(await code(convertField(new GridsBase(editing, invoicesSchema, frozenClock()), anna, step, { backupName: "pre" }))).toBe(
        "conversion",
      );
      await base.update(ben, "customer", other, { discount: "2,5" });
      await convertField(base, anna, step, { backupName: "pre2" });
      const audit = await base.audit("customer", other);
      expect(JSON.parse(audit.at(-1)!.after as string)).toMatchObject({ discount: 250 });
    });

    test("import refuses unknown person entries and a draft that carries a number", async () => {
      const { base, invoice } = await fresh();
      const person = await tampered(base, [`UPDATE invoice SET assignees = '["root"]' WHERE id = ${invoice}`]);
      expect(await code(importBase(host, `int${n++}`, person, frozenClock(), limits))).toBe("import");
      const numbered = await tampered(base, [`UPDATE invoice SET number = 'RE-2026-00002' WHERE id = ${invoice}`]);
      expect(await code(importBase(host, `int${n++}`, numbered, frozenClock(), limits))).toBe("import");
    });

    test("import recomputes values only Grids checks", async () => {
      const split: BaseSchema = {
        version: 1,
        tables: [
          {
            name: "split",
            label: "Teilung",
            fields: [
              { name: "total", type: "integer" },
              // Half-even rounding has no exact SQL check; Grids computes it.
              {
                name: "half",
                type: "decimal",
                scale: 0,
                rounding: "half-even",
                formula: { op: "div", args: [{ ref: "total" }, { const: "2" }] },
              },
            ],
            rules: {},
          },
        ],
      };
      const base = await GridsBase.create(host, `int${n++}`, split, frozenClock());
      await base.insert(anna, "split", { total: 5 });
      const file = await tampered(base, ["UPDATE split SET half = 99"]);
      expect(await code(importBase(host, `int${n++}`, file, frozenClock(), limits))).toBe("import");
    });

    test("import refuses virtual tables, hidden columns, out-of-range integers and files over the budget", async () => {
      const { base, invoice } = await fresh();
      const virtual = await tampered(base, [
        "DROP TABLE grids_views",
        "CREATE VIRTUAL TABLE grids_views USING fts5(id, table_name, name, kind, config)",
      ]);
      expect(await code(importBase(host, `int${n++}`, virtual, frozenClock(), limits))).toBe("import");
      const huge = await tampered(base, [`UPDATE invoice SET vat_total = 1152921504606846976 WHERE id = ${invoice}`]);
      expect(await code(importBase(host, `int${n++}`, huge, frozenClock(), limits))).toBe("import");
      const file = await base.store.exportFile();
      expect(await code(importBase(host, `int${n++}`, file, frozenClock(), { bytes: file.byteLength - 1 }))).toBe("import");
    });

    test("a type change keeps the new field's minimum and required rule, and checks the new schema first", async () => {
      const { base, customer } = await fresh();
      const other = await base.insert(anna, "customer", { name: "Campus-Café Nord", discount: "-5" });
      await base.update(anna, "customer", customer, { discount: "3" });
      const step = {
        op: "change_type" as const,
        table: "customer",
        field: "discount",
        to: { name: "discount", type: "decimal" as const, scale: 2, min: "0" },
      };
      expect((await dryRun(base, step)).failed.map((f) => f.id)).toEqual([other]);
      expect(await code(convertField(base, anna, step, { backupName: "pre" }))).toBe("schema_rows");
      await base.update(anna, "customer", other, { discount: "5" });
      await convertField(base, anna, step, { backupName: "pre2" });
      expect(await code(base.update(anna, "customer", other, { discount: -100 }))).toBe("check");
      expect((await base.get("customer", customer))!.discount).toBe(300);
      const required = {
        op: "change_type" as const,
        table: "invoice",
        field: "order_ref",
        to: { name: "order_ref", type: "integer" as const, required: true },
      };
      const without = await base.insert(anna, "invoice", {
        customer_id: customer,
        issue_date: "2026-11-30",
        kind: "invoice",
        lines: sampleLines,
      });
      expect((await dryRun(base, required)).failed.map((f) => f.id)).toEqual([without]);
      await base.update(anna, "invoice", without, { order_ref: "78" });
      await convertField(base, anna, required, { backupName: "pre3" });
      expect(
        await code(base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-11-30", kind: "invoice", lines: sampleLines })),
      ).toBe("required");
      const invalid = { ...step, to: { ...step.to, scale: 20 } };
      expect(await code(dryRun(base, invalid))).toBe("schema");
    });

    test("a type change on a unique or required-before-finalising field is refused before any backup", async () => {
      const { base } = await fresh();
      const unique = { op: "change_type" as const, table: "customer", field: "email", to: { name: "email", type: "integer" as const } };
      expect(await code(dryRun(base, unique))).toBe("schema");
      const needed: BaseSchema = {
        version: 1,
        tables: [
          {
            name: "order",
            label: "Auftrag",
            fields: [
              { name: "nr", type: "sequence", prefix: "A-", width: 3 },
              { name: "ref", type: "text" },
            ],
            rules: { finalise: { sequenceField: "nr", requires: ["ref"] } },
          },
        ],
      };
      const other = await GridsBase.create(host, `int${n++}`, needed, frozenClock());
      const step = { op: "change_type" as const, table: "order", field: "ref", to: { name: "ref", type: "integer" as const } };
      expect(await code(dryRun(other, step))).toBe("schema");
    });

    test("import refuses ids below 1 and negative revisions", async () => {
      const { base, invoice } = await fresh();
      const audit = await tampered(base, ["UPDATE grids_audit SET id = -1 WHERE id = (SELECT min(id) FROM grids_audit)"]);
      expect(await code(importBase(host, `int${n++}`, audit, frozenClock(), limits))).toBe("import");
      const row = await tampered(base, [`UPDATE invoice SET id = -1 WHERE id = ${invoice}`]);
      expect(await code(importBase(host, `int${n++}`, row, frozenClock(), limits))).toBe("import");
      const revision = await tampered(base, [`UPDATE invoice SET revision = -3 WHERE id = ${invoice}`]);
      expect(await code(importBase(host, `int${n++}`, revision, frozenClock(), limits))).toBe("import");
    });
  });
}
