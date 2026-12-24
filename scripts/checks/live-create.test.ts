import { expect, test } from "bun:test";
import { formatBaseline, inScope, judge, liveConnectionCalls, parseBaseline } from "./live-create";

const ISLAND = "apps/cloud/services/inventory/src/frontend/Stock.island.tsx";
const subscribing = `import { liveConnection } from "@k2b/cloud/browser/live";
export default function Stock() {
  const subscription = liveConnection("/api/inventory/live").subscribe("stock", {}, handlers);
  return null;
}`;

test("finds a direct liveConnection call, also under an alias, and nothing in live.create code", () => {
  expect(liveConnectionCalls(ISLAND, subscribing).map(({ line }) => line)).toEqual([3]);
  expect(liveConnectionCalls(ISLAND, subscribing).at(0)?.message).toContain("live.create");
  expect(liveConnectionCalls(ISLAND, subscribing).at(0)?.message).toContain("/en/docs/frontend/realtime-ui");
  const aliased = `import { liveConnection as live } from "@k2b/cloud/browser/live";\nlive("/api/inventory/live");`;
  expect(liveConnectionCalls(ISLAND, aliased).map(({ line }) => line)).toEqual([2]);
  const following = `import { live } from "@k2b/cloud/browser/live";\nlive.create({ url: "/api/inventory/live" });\n// liveConnection("/x") in a comment`;
  expect(liveConnectionCalls(ISLAND, following)).toEqual([]);
  // a type-only import and a local function of the same name are no live connection
  expect(
    liveConnectionCalls(
      ISLAND,
      `import type { liveConnection } from "@k2b/cloud/browser/live";\nconst f = (liveConnection: () => void) => liveConnection();`,
    ),
  ).toEqual([]);
});

test("covers components and app browser code, not tests, @k2b/ui or Cloud's own browser modules", () => {
  expect(inScope(ISLAND)).toBe(true);
  expect(inScope("apps/cloud/services/inventory/src/frontend/stock-store.ts")).toBe(true);
  expect(inScope("apps/cloud/services/inventory/src/pwa/sync.ts")).toBe(true);
  expect(inScope("apps/cloud/services/inventory/src/screens/v2/stock.ts")).toBe(true);
  expect(inScope("apps/cloud/services/inventory/src/frontend/Stock.behavior.test.tsx")).toBe(false);
  expect(inScope("apps/cloud/services/inventory/src/service/live.ts")).toBe(false);
  expect(inScope("packages/ui/src/v2/Table.tsx")).toBe(false);
  expect(inScope("packages/cloud/src/browser/live-solid.ts")).toBe(false);
});

test("a new site fails, a site in the baseline passes, and a removed site asks to lower the baseline", () => {
  const calls = liveConnectionCalls(ISLAND, subscribing);
  // new: not in the baseline
  expect(judge(new Map([[ISLAND, calls]]), new Map(), false).failures.map(({ line }) => line)).toEqual([3]);
  // known: the baseline allows it
  expect(judge(new Map([[ISLAND, calls]]), new Map([[ISLAND, 1]]), false).failures).toEqual([]);
  // a second call in a known file is new
  expect(judge(new Map([[ISLAND, [...calls, ...calls]]]), new Map([[ISLAND, 1]]), false).failures).toHaveLength(2);
  // converted: the entry must go
  const removed = judge(new Map(), new Map([[ISLAND, 1]]), false);
  expect(removed.failures).toEqual([
    {
      file: "scripts/checks/live-create.baseline/inventory",
      message: `${ISLAND} has 0 liveConnection call(s), below its baseline of 1; lower the entry (bun scripts/check.ts live-create --fix).`,
    },
  ]);
  // --fix removes it and names the package list to rewrite
  const baseline = new Map([[ISLAND, 1]]);
  const fixed = judge(new Map(), baseline, true);
  expect(fixed.failures).toEqual([]);
  expect([...fixed.lowered]).toEqual(["inventory"]);
  expect(baseline.size).toBe(0);
});

test("a baseline file holds its own package's entries and reads back what it wrote", () => {
  const counts = new Map([[ISLAND, 2]]);
  expect(parseBaseline("inventory", formatBaseline(counts))).toEqual(counts);
  expect(() => parseBaseline("mail", formatBaseline(counts))).toThrow("Invalid live-create baseline entry");
});
