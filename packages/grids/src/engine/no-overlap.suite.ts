import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { GridsBase, importBase } from "./base";
import { anna, frozenClock } from "./engine.test-fixture";
import type { BaseSchema, TableRules } from "./model";
import { noOverlapTriggers, overlapInvalidIds, overlapViolation } from "./no-overlap";
import { parseSchema } from "./schema";
import { applySchema, previewSchema } from "./schema-change";
import { checkSchemaStatements, SQL_STATEMENT_BYTES } from "./schema-sql";
import type { Host } from "./store";

const rules: TableRules = {
  noOverlap: [
    {
      name: "resource_time",
      reference: "resource",
      start: "start",
      end: "end",
      message: "This resource is already booked during that time.",
    },
  ],
};
const schema = (withRules: TableRules = rules): BaseSchema => ({
  version: 1,
  tables: [
    { name: "resources", label: "Resources", fields: [{ name: "name", type: "text" }], rules: {} },
    {
      name: "bookings",
      label: "Bookings",
      fields: [
        { name: "resource", type: "reference", table: "resources" },
        { name: "start", type: "date", time: true },
        { name: "end", type: "date", time: true },
      ],
      rules: withRules,
    },
  ],
});
const at = (hour: number) => `2026-12-01T${String(hour).padStart(2, "0")}:00:00Z`;

export function noOverlapSuite(host: Host) {
  describe(`no overlap per reference on ${host.kind}`, () => {
    let n = 0;
    const fresh = async (withRules: TableRules = rules) => {
      const base = await GridsBase.create(host, `no_overlap${n++}`, schema(withRules), frozenClock());
      const resource = await base.insert(anna, "resources", { name: "Room" });
      const other = await base.insert(anna, "resources", { name: "Other" });
      return { base, resource, other };
    };
    test("overlap includes containment and exact matches, but allows adjacency and another resource", async () => {
      const { base, resource, other } = await fresh();
      await base.insert(anna, "bookings", { resource, start: at(10), end: at(12) });
      for (const [start, end] of [
        [10, 12],
        [9, 11],
        [11, 13],
        [9, 13],
        [10, 11],
        [11, 12],
      ])
        await expect(base.insert(anna, "bookings", { resource, start: at(start!), end: at(end!) })).rejects.toMatchObject({
          code: "overlap",
          details: { rule: "resource_time", fields: ["resource", "start", "end"] },
        });
      await base.insert(anna, "bookings", { resource, start: at(8), end: at(10) });
      await base.insert(anna, "bookings", { resource, start: at(12), end: at(14) });
      await base.insert(anna, "bookings", { resource: other, start: at(10), end: at(12) });
      const [explained] = await base.store.transaction([
        {
          sql: `EXPLAIN QUERY PLAN SELECT r.id FROM bookings r WHERE ${overlapViolation(base.table("bookings"), rules.noOverlap![0]!, "r")}`,
          mode: "query",
        },
      ]);
      const plan = explained!.data!;
      expect(plan.map((row) => row.detail).join(" ")).toContain("SEARCH o USING COVERING INDEX grids_overlap_index_bookings_resource_time");
      expect(plan.map((row) => row.detail).join(" ")).not.toContain("USE TEMP B-TREE");
    });

    test("end must follow start; incomplete optional records are allowed", async () => {
      const { base, resource } = await fresh();
      for (const [start, end] of [
        [10, 10],
        [11, 10],
      ])
        await expect(base.insert(anna, "bookings", { resource, start: at(start!), end: at(end!) })).rejects.toMatchObject({
          code: "overlap",
        });
      await base.insert(anna, "bookings", { resource });
      await base.insert(anna, "bookings", { resource, start: at(10) });
      await base.insert(anna, "bookings", { start: at(10), end: at(12) });
    });

    test("moving, resizing and SQL writes enforce the same rule without changing the existing row", async () => {
      const { base, resource, other } = await fresh();
      const first = await base.insert(anna, "bookings", { resource, start: at(10), end: at(12) });
      const second = await base.insert(anna, "bookings", { resource: other, start: at(10), end: at(12) });
      const history = await base.audit("bookings", second);
      await expect(base.update(anna, "bookings", second, { resource })).rejects.toMatchObject({ code: "overlap" });
      await expect(
        base.tx(anna, [
          {
            sql: `UPDATE bookings SET resource=?, revision=revision+1, updated_at=(SELECT now FROM grids_context), updated_by='account:anna' WHERE id=?`,
            params: [resource, second],
          },
        ]),
      ).rejects.toMatchObject({ code: "overlap" });
      expect(await base.audit("bookings", second)).toEqual(history);
      await base.update(anna, "bookings", first, { end: at(13) }); // excludes itself
      await base.update(anna, "bookings", second, { start: at(13), end: at(14) });
      await base.update(anna, "bookings", second, { resource });
    });

    test("trash releases the slot; a conflicting restore keeps the trash entry", async () => {
      const { base, resource } = await fresh();
      const first = await base.insert(anna, "bookings", { resource, start: at(10), end: at(12) });
      await base.delete(anna, "bookings", first);
      await base.insert(anna, "bookings", { resource, start: at(10), end: at(12) });
      const saved = await base.getTrashed("bookings", first);
      await expect(base.restore(anna, "bookings", first, { expectRevision: Number(saved!.record.revision) })).rejects.toMatchObject({
        code: "overlap",
      });
      expect(await base.getTrashed("bookings", first)).not.toBeNull();
    });

    test("preview counts overlapping rows and a late overlap rolls back rule installation", async () => {
      const { base, resource } = await fresh({});
      const first = await base.insert(anna, "bookings", { resource, start: at(10), end: at(12) });
      const second = await base.insert(anna, "bookings", { resource, start: at(11), end: at(13) });
      const next = schema();
      expect((await previewSchema(base, next)).violations).toEqual([{ table: "bookings", rows: 2, ids: [first, second] }]);
      const backup = spyOn(base.store, "duplicate");
      try {
        await expect(applySchema(base, anna, next, { expectVersion: 1, backupName: "overlap_backup" })).rejects.toMatchObject({
          code: "schema_rows",
        });
        expect(backup).not.toHaveBeenCalled();
      } finally {
        backup.mockRestore();
      }
      await base.delete(anna, "bookings", second);
      const preview = await previewSchema(base, next);
      await base.insert(anna, "bookings", { resource, start: at(11), end: at(13) });
      await expect(applySchema(base, anna, next, { expectVersion: 1, backupName: "overlap_backup", preview })).rejects.toMatchObject({
        code: "schema_rows",
      });
      expect((await GridsBase.open(base.store, frozenClock())).schema.version).toBe(1);
    });

    test("storage budgets stay insert one transaction, update one read plus one transaction; import keeps the rule", async () => {
      const { base, resource } = await fresh();
      const tx = spyOn(base.store, "transaction"),
        query = spyOn(base.store, "query");
      let id = 0;
      try {
        id = await base.insert(anna, "bookings", { resource, start: at(10), end: at(12) });
        expect(tx).toHaveBeenCalledTimes(1);
        expect(query).toHaveBeenCalledTimes(0);
        tx.mockClear();
        query.mockClear();
        await base.update(anna, "bookings", id, { end: at(13) });
        expect(tx).toHaveBeenCalledTimes(1);
        expect(query).toHaveBeenCalledTimes(1);
      } finally {
        tx.mockRestore();
        query.mockRestore();
      }
      const imported = await importBase(host, `overlap_import${n++}`, await base.store.exportFile(), frozenClock(), {
        bytes: 8 * 1024 * 1024,
      });
      await expect(imported.insert(anna, "bookings", { resource, start: at(11), end: at(12) })).rejects.toMatchObject({ code: "overlap" });
    });

    test("concurrent attempts cannot both reserve an overlapping slot", async () => {
      const { base, resource } = await fresh();
      const results = await Promise.allSettled([
        base.insert(anna, "bookings", { resource, start: at(10), end: at(12) }),
        base.insert(anna, "bookings", { resource, start: at(11), end: at(13) }),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      const failed = results.find((result) => result.status === "rejected");
      expect(failed?.status === "rejected" ? failed.reason : null).toMatchObject({ code: "overlap" });
    });

    test("schema refuses missing references, non-dates, mixed precision and a repeated endpoint", () => {
      const original = schema(),
        booking = original.tables[1]!;
      for (const patch of [{ reference: "start" }, { start: "resource" }, { end: "start" }, { end: "missing" }])
        expect(() =>
          parseSchema({
            ...original,
            tables: [original.tables[0], { ...booking, rules: { noOverlap: [{ ...rules.noOverlap![0], ...patch }] } }],
          }),
        ).toThrow();
      for (const when of [{ op: "empty", ref: "missing" } as const, { op: "draft" } as const])
        expect(() =>
          parseSchema({
            ...original,
            tables: [original.tables[0], { ...booking, rules: { noOverlap: [{ ...rules.noOverlap![0]!, when }] } }],
          }),
        ).toThrow();
      expect(() =>
        parseSchema({
          ...original,
          tables: [
            original.tables[0],
            { ...booking, fields: booking.fields.map((field) => (field.name === "start" ? { ...field, time: false } : field)) },
          ],
        }),
      ).toThrow();
    });

    test("100 overlap rules keep one trigger pair and allow adding a field", async () => {
      const many: TableRules = {
        noOverlap: Array.from({ length: 100 }, (_, i) => ({ ...rules.noOverlap![0]!, name: `slot_${i}` })),
        checks: Array.from({ length: 100 }, (_, i) => ({
          name: `check_${i}`,
          when: { op: "not", arg: { op: "empty", ref: "resource" } },
          message: "Choose a resource.",
        })),
      };
      const { base, resource } = await fresh(many);
      await base.insert(anna, "bookings", { resource, start: at(10), end: at(12) });
      const next = {
        ...base.schema,
        tables: base.schema.tables.map((t) =>
          t.name === "bookings" ? { ...t, fields: [...t.fields, { name: "note", type: "text" as const }] } : t,
        ),
      };
      const tx = spyOn(base.store, "transaction");
      try {
        await applySchema(base, anna, next, { expectVersion: 1, backupName: "many_rules" });
        const sql = tx.mock.calls.flatMap(([statements]) => statements.map((statement) => statement.sql));
        expect(sql.filter((sql) => sql.startsWith("CREATE TRIGGER") && sql.includes("grids_overlap_trigger_"))).toHaveLength(2);
        expect(Math.max(...sql.map((sql) => Buffer.byteLength(sql)))).toBeLessThanOrEqual(SQL_STATEMENT_BYTES);
        expect(sql.filter((sql) => sql.includes(" OVER (") || sql.includes("SELECT o."))).toHaveLength(2); // trigger definitions only
      } finally {
        tx.mockRestore();
      }
      await expect(base.insert(anna, "bookings", { resource, start: at(11), end: at(13) })).rejects.toMatchObject({ code: "overlap" });
    });

    test("many changed overlap rules stay shallow in preview and atomic recheck", async () => {
      const checks: TableRules["checks"] = Array.from({ length: 100 }, (_, i) => ({
        name: `check_${i}`,
        when: { op: "not", arg: { op: "empty", ref: "resource" } },
        message: "Choose a resource.",
      }));
      const { base, resource } = await fresh({ checks });
      await base.insert(anna, "bookings", { resource, start: at(10), end: at(12) });
      // 40 ordered-window predicates plus 100 checks exceed rsql's depth limit when OR is linear,
      // while staying inside the SQL text and schema transaction budgets.
      const next = schema({
        checks,
        noOverlap: Array.from({ length: 40 }, (_, i) => ({ ...rules.noOverlap![0]!, name: `slot_${i}` })),
      });
      expect((await previewSchema(base, next)).violations).toEqual([]);
      const tx = spyOn(base.store, "transaction");
      try {
        await applySchema(base, anna, next, { expectVersion: 1, backupName: "changed_rules" });
        const sql = tx.mock.calls.flatMap(([statements]) => statements.map((statement) => statement.sql));
        expect(Math.max(...sql.map((sql) => Buffer.byteLength(sql)))).toBeLessThanOrEqual(SQL_STATEMENT_BYTES);
      } finally {
        tx.mockRestore();
      }
      await expect(base.insert(anna, "bookings", { resource, start: at(11), end: at(13) })).rejects.toMatchObject({ code: "overlap" });
    });

    test("100 conditional overlap rules pin the 64 KiB preflight boundary and refuse oversized SQL before storage", async () => {
      const withPadding = (size: number): BaseSchema => {
        const source = schema({
          noOverlap: Array.from({ length: 100 }, (_, i) => ({
            ...rules.noOverlap![0]!,
            name: `slot_${i}`,
            when: { op: "eq", args: [{ ref: "status" }, { text: "x".repeat(size) }] },
          })),
        });
        source.tables[1]!.fields.push({ name: "status", type: "text" });
        return source;
      };
      const triggerBytes = (size: number) =>
        Math.max(...noOverlapTriggers(withPadding(size).tables[1]!).map(({ sql }) => Buffer.byteLength(sql)));
      const fixed = triggerBytes(0);
      const perCharacter = triggerBytes(1) - fixed;
      const padding = Math.floor((SQL_STATEMENT_BYTES - fixed) / perCharacter);
      expect(padding).toBeGreaterThan(0);
      expect(padding + 1).toBeLessThanOrEqual(500);
      expect(triggerBytes(padding)).toBeLessThanOrEqual(SQL_STATEMENT_BYTES);
      expect(triggerBytes(padding + 1)).toBeGreaterThan(SQL_STATEMENT_BYTES);
      expect(() => checkSchemaStatements(noOverlapTriggers(withPadding(padding).tables[1]!))).not.toThrow();
      expect(() => checkSchemaStatements(noOverlapTriggers(withPadding(padding + 1).tables[1]!))).toThrow(
        expect.objectContaining({ code: "schema" }),
      );
      const { base } = await fresh();
      const create = spyOn(host, "create");
      const transaction = spyOn(base.store, "transaction");
      const duplicate = spyOn(base.store, "duplicate");
      try {
        const oversized = withPadding(padding + 1);
        await expect(GridsBase.create(host, `overlap_over${n++}`, oversized, frozenClock())).rejects.toMatchObject({ code: "schema" });
        expect(create).not.toHaveBeenCalled();
        await expect(applySchema(base, anna, oversized, { expectVersion: 1, backupName: "overlap_over" })).rejects.toMatchObject({
          code: "schema",
        });
        expect(transaction).not.toHaveBeenCalled();
        expect(duplicate).not.toHaveBeenCalled();
      } finally {
        create.mockRestore();
        transaction.mockRestore();
        duplicate.mockRestore();
      }
    });

    test("dates include both endpoints and allow a one-day booking", async () => {
      const source = schema();
      source.tables[1]!.fields = source.tables[1]!.fields.map((f) => (f.type === "date" ? { ...f, time: false } : f));
      const base = await GridsBase.create(host, `overlap_dates${n++}`, source, frozenClock());
      const resource = await base.insert(anna, "resources", { name: "Room" });
      await base.insert(anna, "bookings", { resource, start: "2026-12-01", end: "2026-12-05" });
      await expect(base.insert(anna, "bookings", { resource, start: "2026-12-05", end: "2026-12-07" })).rejects.toMatchObject({
        code: "overlap",
      });
      await base.insert(anna, "bookings", { resource, start: "2026-12-06", end: "2026-12-06" });
      await expect(base.insert(anna, "bookings", { resource, start: "2026-12-06", end: "2026-12-06" })).rejects.toMatchObject({
        code: "overlap",
      });
      await expect(base.insert(anna, "bookings", { resource, start: "2026-12-10", end: "2026-12-09" })).rejects.toMatchObject({
        code: "overlap",
      });
    });

    test("conditions exclude cancelled intervals and changing a condition field reclaims the interval", async () => {
      const source = schema({ noOverlap: [{ ...rules.noOverlap![0]!, when: { op: "empty", ref: "cancelled" } }] });
      source.tables[1]!.fields.push({ name: "cancelled", type: "date" });
      const base = await GridsBase.create(host, `overlap_when${n++}`, source, frozenClock());
      const resource = await base.insert(anna, "resources", { name: "Room" });
      const first = await base.insert(anna, "bookings", { resource, start: at(10), end: at(12) });
      const second = await base.insert(anna, "bookings", { resource, start: at(10), end: at(12), cancelled: "2026-12-01" });
      await expect(base.update(anna, "bookings", second, { cancelled: null })).rejects.toMatchObject({ code: "overlap" });
      await base.update(anna, "bookings", first, { cancelled: "2026-12-01" });
      await base.update(anna, "bookings", second, { cancelled: null });
      expect(noOverlapTriggers(base.table("bookings"))[1]!.sql).toContain('UPDATE OF "resource", "start", "end", "cancelled"');
      await base.insert(anna, "bookings", { resource, start: at(9) });
      const [plan] = await base.store.transaction([
        {
          sql: `EXPLAIN QUERY PLAN SELECT r.id FROM bookings r WHERE ${overlapViolation(base.table("bookings"), source.tables[1]!.rules.noOverlap![0]!, "r")}`,
          mode: "query",
        },
      ]);
      const details = plan!.data!.map((row) => row.detail).join(" ");
      expect(details).toMatch(
        /SEARCH o USING (?:COVERING )?INDEX grids_overlap_index_bookings_resource_time \(resource=\? AND start>\? AND start<\?\)/,
      );
      expect(details).not.toContain("USE TEMP B-TREE");
      const [index] = await base.store.query("SELECT sql FROM sqlite_schema WHERE name='grids_overlap_index_bookings_resource_time'");
      expect(index!.sql).toContain('WHERE "start" IS NOT NULL AND "end" IS NOT NULL AND');
    });

    test("condition-field conversion is refused before backup until the overlap rule is disabled", async () => {
      const source = schema({ noOverlap: [{ ...rules.noOverlap![0]!, when: { op: "empty", ref: "cancelled" } }] });
      source.tables[1]!.fields.push({ name: "cancelled", type: "text" });
      const base = await GridsBase.create(host, `overlap_convert${n++}`, source, frozenClock());
      const next = {
        ...source,
        tables: source.tables.map((t) =>
          t.name === "bookings"
            ? { ...t, fields: t.fields.map((f) => (f.name === "cancelled" ? { name: "cancelled", type: "integer" as const } : f)) }
            : t,
        ),
      };
      const backup = spyOn(base.store, "duplicate");
      try {
        await expect(applySchema(base, anna, next, { expectVersion: 1, backupName: "condition_conversion" })).rejects.toMatchObject({
          code: "schema",
          message: "cancelled is used by an overlap condition; disable the rule before changing its type",
        });
        expect(backup).not.toHaveBeenCalled();
      } finally {
        backup.mockRestore();
      }
      await applySchema(
        base,
        anna,
        { ...source, tables: source.tables.map((t) => ({ ...t, rules: {} })) },
        { expectVersion: 1, backupName: "disable_overlap" },
      );
      await applySchema(
        base,
        anna,
        { ...next, tables: next.tables.map((t) => ({ ...t, rules: {} })) },
        { expectVersion: 2, backupName: "convert_condition" },
      );
      expect(base.table("bookings").fields.find((field) => field.name === "cancelled")?.type).toBe("integer");
    });

    test("invalid durations are reported without blaming their valid neighbours", async () => {
      for (const time of [false, true]) {
        const source = schema({});
        source.tables[1]!.fields = source.tables[1]!.fields.map((field) => (field.type === "date" ? { ...field, time } : field));
        const base = await GridsBase.create(host, `overlap_invalid${n++}`, source, frozenClock());
        const resource = await base.insert(anna, "resources", { name: "Room" });
        const interval = (day: number) => (time ? at(day) : `2026-12-${String(day).padStart(2, "0")}`);
        await base.insert(anna, "bookings", { resource, start: interval(8), end: interval(10) });
        const invalid = await base.insert(anna, "bookings", { resource, start: interval(9), end: interval(8) });
        await base.insert(anna, "bookings", { resource, start: interval(time ? 10 : 11), end: interval(12) });
        const next = { ...source, tables: source.tables.map((table) => (table.name === "bookings" ? { ...table, rules } : table)) };
        expect((await previewSchema(base, next)).violations).toEqual([{ table: "bookings", rows: 1, ids: [invalid] }]);
      }
    });

    test("import rejects existing and nested overlaps with an ordered window check", async () => {
      const { base, resource } = await fresh({});
      const first = await base.insert(anna, "bookings", { resource, start: at(8), end: at(18) });
      const second = await base.insert(anna, "bookings", { resource, start: at(9), end: at(10) });
      const third = await base.insert(anna, "bookings", { resource, start: at(11), end: at(12) });
      expect((await previewSchema(base, schema())).violations).toEqual([{ table: "bookings", rows: 3, ids: [first, second, third] }]);
      const file = Database.deserialize(await base.store.exportFile());
      let bytes: Uint8Array;
      try {
        for (const trigger of file.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type='trigger'").all())
          file.run(`DROP TRIGGER "${trigger.name}"`);
        file.run("UPDATE grids_meta SET value=? WHERE key='schema'", [JSON.stringify(schema())]);
        bytes = new Uint8Array(file.serialize());
      } finally {
        file.close();
      }
      await expect(importBase(host, `overlap_bad${n++}`, bytes, frozenClock(), { bytes: 8 * 1024 * 1024 })).rejects.toMatchObject({
        code: "import",
      });
    });

    test("20,000 historical bookings do not cause a correlated recheck for unchanged rules", async () => {
      const { base, resource } = await fresh();
      await base.tx(anna, [
        {
          sql: `INSERT INTO bookings(resource,start,end,created_at,created_by,updated_at,updated_by) SELECT ?, strftime('%Y-%m-%dT%H:%M:%SZ', '2026-01-01', '+'||(j.value*120)||' seconds'), strftime('%Y-%m-%dT%H:%M:%SZ', '2026-01-01', '+'||(j.value*120+60)||' seconds'), (SELECT now FROM grids_context), 'account:anna', (SELECT now FROM grids_context), 'account:anna' FROM json_each(?) j`,
          params: [resource, JSON.stringify(Array.from({ length: 20_000 }, (_, i) => i))],
        },
      ]);
      const next = {
        ...base.schema,
        tables: base.schema.tables.map((t) =>
          t.name === "bookings" ? { ...t, fields: t.fields.map((f) => ({ ...f, label: `${f.name} label` })) } : t,
        ),
      };
      const tx = spyOn(base.store, "transaction");
      try {
        await applySchema(base, anna, next, { expectVersion: 1, backupName: "labels" });
        const sql = tx.mock.calls.flatMap(([statements]) => statements.map((statement) => statement.sql));
        expect(sql.some((sql) => sql.includes(" OVER (") || sql.includes("SELECT o."))).toBe(false);
      } finally {
        tx.mockRestore();
      }
      const [plan] = await base.store.transaction([
        { sql: `EXPLAIN QUERY PLAN ${overlapInvalidIds(base.table("bookings"), rules.noOverlap![0]!)}`, mode: "query" },
      ]);
      expect(plan!.data!.map((row) => row.detail).join(" ")).toContain("grids_overlap_index_bookings_resource_time");
      expect(plan!.data!.map((row) => row.detail).join(" ")).not.toContain("CORRELATED");
    }, 30_000);
  });
}
