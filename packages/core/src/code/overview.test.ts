import { expect, test } from "bun:test";
import { CAPABILITY_MAX_RESULT_BYTES, codeOverviewContracts } from "@k2b/cloud/contracts";
import { CodeOverviewResultError, trimManagedOverviewItems } from "./overview";

const item = codeOverviewContracts.managed.data.shape.items.element.parse({
  codeId: "c_info01",
  owner: { type: "fixture.item", id: "one" },
  title: "Overview",
  ownerTitle: "Owner",
  state: "draft",
  pauseReason: null,
  activeVersionId: null,
  waitingVersion: null,
  pages: [],
  pageCount: 0,
  lastRunAt: null,
});

test("UTF-8 rows reserve the largest supported cursor and retain a contiguous prefix", () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({
    ...item,
    codeId: `c_info${String(i).padStart(2, "0")}`,
    pages: Array.from({ length: 5 }, () => ({ title: "界".repeat(200), href: `/code/c_info01/${"p".repeat(199)}` })),
    pageCount: 5,
    ownerTitle: "界".repeat(500),
  }));
  const original = [...rows];
  expect(trimManagedOverviewItems(rows, false)).toBe(true);
  expect(rows.length).toBeGreaterThan(0);
  expect(rows).toEqual(original.slice(0, rows.length));
  expect(codeOverviewContracts.managed.data.safeParse({ items: rows, nextCursor: "x".repeat(2048), partial: false }).success).toBe(true);
});

test("one unreturnable row is a server result failure rather than invalid client input", () => {
  expect(() => trimManagedOverviewItems([{ ...item, ownerTitle: "x".repeat(CAPABILITY_MAX_RESULT_BYTES) }], false)).toThrow(
    CodeOverviewResultError,
  );
  expect(trimManagedOverviewItems([item], false)).toBe(false);
  expect(trimManagedOverviewItems([], true)).toBe(false);
});
