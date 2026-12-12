import { expect, spyOn, test } from "bun:test";
import { GridsBase } from "./base";
import { anna, frozenClock, invoicesSchema } from "./engine.test-fixture";
import { MemoryHost } from "./memory-store";
import type { BaseSchema } from "./model";
import { previewSchema } from "./schema-change";

// A dry run reads the stored records statement by statement. Once its caller is gone (an editor asked again for the
// next draft and aborted the request), no further statement runs: the server's work ends with the request.

/** The customers with a new uniqueness rule: the preview scans them for repeats and for the rule's violations. */
const withRule = (schema: BaseSchema): BaseSchema => ({
  ...schema,
  tables: schema.tables.map((table) =>
    table.name === "customer"
      ? { ...table, rules: { ...table.rules, unique: [{ name: "city_once", fields: ["city"], message: "Eine Stadt einmal." }] } }
      : table,
  ),
});

test("a preview whose caller is gone runs no further statement and rejects", async () => {
  const base = await GridsBase.create(new MemoryHost(), "preview", invoicesSchema, frozenClock());
  await base.insert(anna, "customer", { name: "Anna", city: "Freiburg" });
  await base.insert(anna, "customer", { name: "Ben", city: "Freiburg" });
  const next = withRule(base.schema);
  const original = base.store.transaction.bind(base.store);
  const reads = spyOn(base.store, "transaction");
  try {
    // asked to the end, the preview scans the records and finds the repeat
    expect((await previewSchema(base, next)).duplicates).toMatchObject([{ table: "customer", rule: "city_once" }]);
    const whole = reads.mock.calls.length;
    expect(whole).toBeGreaterThan(1);

    // gone before it starts: not one statement
    reads.mockClear();
    const gone = new AbortController();
    gone.abort();
    await expect(previewSchema(base, next, gone.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(reads.mock.calls.length).toBe(0);

    // gone during the first statement: that one finishes, no other runs
    reads.mockClear();
    const leaving = new AbortController();
    reads.mockImplementationOnce(async (...args: Parameters<typeof original>) => {
      leaving.abort();
      return original(...args);
    });
    await expect(previewSchema(base, next, leaving.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(reads.mock.calls.length).toBe(1);
  } finally {
    reads.mockRestore();
  }
});
