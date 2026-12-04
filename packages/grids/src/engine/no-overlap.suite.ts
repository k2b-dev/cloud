import { describe, expect, spyOn, test } from "bun:test";
import { GridsBase, importBase } from "./base";
import { anna, frozenClock } from "./engine.test-fixture";
import type { BaseSchema, TableRules } from "./model";
import { parseSchema } from "./schema";
import { applySchema, previewSchema } from "./schema-change";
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
          sql: `EXPLAIN QUERY PLAN SELECT 1 FROM bookings o WHERE o.resource=? AND o.start<? AND o.end>?`,
          params: [resource, at(12), at(10)],
          mode: "query",
        },
      ]);
      const plan = explained!.data!;
      expect(plan.map((row) => row.detail).join(" ")).toContain("grids_bookings_overlap_resource_time");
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
  });
}
