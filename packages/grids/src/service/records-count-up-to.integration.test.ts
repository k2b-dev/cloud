import { describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { testFor } from "../../../../scripts/fixtures/test-infra";
import { testShortId } from "../integration-test-utils";
import { countUpTo } from "./records";

const postgresTest = testFor("database");
const uuid = () => Bun.randomUUIDv7();
const counted = async (params: Parameters<typeof countUpTo>[0]) => {
  const result = await countUpTo(params);
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

/** A table of orders: 7 wait for parts, 5 are open, one waiting order is in the bin. */
const insertOrders = async () => {
  const baseId = uuid();
  const tableId = uuid();
  const statusId = uuid();
  await sql.begin(async (tx) => {
    await tx`INSERT INTO grids.bases (id, short_id, name) VALUES (${baseId}::uuid, ${testShortId()}, 'Count up to')`;
    await tx`INSERT INTO grids.tables (id, short_id, base_id, name, position) VALUES (${tableId}::uuid, ${testShortId()}, ${baseId}::uuid, 'Orders', 0)`;
    await tx`
      INSERT INTO grids.fields (id, short_id, table_id, name, type, config, position)
      VALUES (${statusId}::uuid, ${testShortId()}, ${tableId}::uuid, 'Status', 'select', ${{
        options: [
          { id: "open", label: "Offen" },
          { id: "parts", label: "Wartet auf Teile" },
        ],
      }}::jsonb, 0)
    `;
    for (const [state, count, deleted] of [
      ["parts", 7, false],
      ["open", 5, false],
      ["parts", 1, true],
    ] as const)
      for (let index = 0; index < count; index++)
        await tx`
          INSERT INTO grids.records (id, short_id, table_id, data, version, deleted_at)
          VALUES (${uuid()}::uuid, ${testShortId()}, ${tableId}::uuid, ${{ [statusId]: [state] }}::jsonb, 1, ${deleted ? new Date() : null})
        `;
  });
  return { baseId, tableId, statusId };
};

describe("countUpTo", () => {
  postgresTest("counts the live records a filter matches, and stops one past its cap", async () => {
    const orders = await insertOrders();
    try {
      const filter = { fieldId: orders.statusId, op: "is" as const, value: "parts" };
      // the record in the bin does not count
      expect(await counted({ tableId: orders.tableId, filter, cap: 10_000 })).toBe(7);
      expect(await counted({ tableId: orders.tableId, cap: 10_000 })).toBe(12);
      // bounded: past the cap the count stops at cap + 1, which the screen reads as "cap+"
      expect(await counted({ tableId: orders.tableId, filter, cap: 3 })).toBe(4);
    } finally {
      await sql`DELETE FROM grids.bases WHERE id = ${orders.baseId}::uuid`;
    }
  });
});
