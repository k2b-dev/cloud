import { afterAll, beforeAll, expect, test } from "bun:test";
import type { CapabilityCaller } from "@k2b/cloud/capabilities/server";
import { z } from "zod";
import { loadCodeStats, loadManagedCodeRows } from "./code-list";

// Gustav › Code reads Core's overview: stats in batches of Core's limit, each part on its own, and a managed Code's place
// from the shell's runtime when its app's catalog does not answer.

const before = process.env.CLOUD_CORE_INTERNAL_ORIGIN;
beforeAll(() => {
  process.env.CLOUD_CORE_INTERNAL_ORIGIN = "https://core.example.test";
});
afterAll(() => {
  if (before === undefined) delete process.env.CLOUD_CORE_INTERNAL_ORIGIN;
  else process.env.CLOUD_CORE_INTERNAL_ORIGIN = before;
});

const Ids = z.object({ codeIds: z.array(z.string()) });
const id = (index: number) => `c_code${String(index).padStart(4, "0")}`;
const month = Array.from({ length: 30 }, (_, index) => ({
  day: new Date(Date.UTC(2026, 9, 16 + index)).toISOString().slice(0, 10),
  succeeded: 2,
  failed: index === 29 ? 1 : 0,
}));

test("stats read every Code in batches of 50, once per Code, and Code of a read that failed are unavailable", async () => {
  const calls: { name: string; codeIds: string[] }[] = [];
  const caller: CapabilityCaller = {
    authorization: "Bearer person",
    transport: async (request) => {
      const name = new URL(request.url).pathname.split("/").at(-1) ?? "";
      const { codeIds } = Ids.parse(await request.json());
      calls.push({ name, codeIds });
      if (name === "days") return Response.json({ items: codeIds.map((codeId) => ({ codeId, days: month })) });
      // The failures of the second batch do not answer.
      if (codeIds.includes(id(55))) return Response.json({ message: "unavailable", code: "UNAVAILABLE" }, { status: 503 });
      return Response.json({
        items: codeIds.map((codeId) => ({
          codeId,
          failed: 1,
          latestFailure: {
            runId: "00000000-0000-4000-8000-000000000001",
            at: "2026-11-14T09:00:00.000Z",
            outcome: "error",
            reason: "Ordner fehlt",
          },
        })),
      });
    },
  };
  const ids = [...Array.from({ length: 60 }, (_, index) => id(index)), id(3)];
  const stats = await loadCodeStats(caller, ids, "Europe/Berlin");
  // 60 distinct Code: two batches, days and failures each, never more than Core takes at once.
  expect(calls.map((call) => [call.name, call.codeIds.length]).sort()).toEqual([
    ["days", 10],
    ["days", 50],
    ["failures", 10],
    ["failures", 50],
  ]);
  expect(Object.keys(stats)).toHaveLength(60);
  expect(stats[id(3)]).toEqual({
    days: month,
    failures: {
      failed: 1,
      latest: { runId: "00000000-0000-4000-8000-000000000001", at: "2026-11-14T09:00:00.000Z", reason: "Ordner fehlt" },
    },
  });
  // The second batch's failures did not answer: its Code keep their days and say they are unavailable, never "no failures".
  expect(stats[id(55)]).toEqual({ unavailable: true, days: month, failures: null });
  expect(stats[id(3)]?.unavailable).toBeUndefined();
});

test("a managed Code's row takes its app's name and mark from the runtime when the catalog does not answer", async () => {
  const caller: CapabilityCaller = {
    authorization: "Bearer person",
    transport: async () =>
      Response.json({
        items: [
          {
            codeId: "c_werk01",
            owner: { type: "grids.base", id: "b_werk01" },
            title: "Code von Werkstatt",
            ownerTitle: "Werkstatt",
            state: "active",
            pauseReason: null,
            activeVersionId: null,
            waitingVersion: 4,
            pages: [{ title: "Orders", href: "/code/c_werk01/orders" }],
            pageCount: 3,
            lastRunAt: "2026-11-14T09:24:00.000Z",
          },
        ],
        nextCursor: "next",
        partial: true,
      }),
  };
  const page = await loadManagedCodeRows(caller, async () => {
    throw new Error("catalog unavailable");
  }, [
    {
      id: "grids",
      name: "Grids",
      icon: "ti ti-table",
      description: "Tables",
      routes: ["/app/grids"],
      appearance: { iconColor: "#008f4c" },
    },
  ]);
  expect(page).toEqual({
    items: [
      {
        id: "c_werk01",
        title: "Code von Werkstatt",
        place: "Grids · Werkstatt",
        mark: { icon: "table", color: "#008f4c" },
        // Without the app's declared Code page the row names its place without a link.
        href: null,
        state: "active",
        pauseReason: null,
        waitingVersion: 4,
        pages: [{ title: "Orders", href: "/code/c_werk01/orders" }],
        pageCount: 3,
        lastRunAt: "2026-11-14T09:24:00.000Z",
      },
    ],
    nextCursor: "next",
    partial: true,
  });
});
