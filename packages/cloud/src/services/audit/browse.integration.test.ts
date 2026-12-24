import { afterAll, beforeAll, expect, test } from "bun:test";
import type { SQL } from "bun";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { AUDIT_COUNT_BOUND, type AuditBrowseConfig, type AuditListFilter, audit, auditBrowseStatements } from "./index";

// A private migrated database: the numbers below are about this log alone, not the entries other suites write.
const database = testInfra.database ? await useMigratedDatabase("audit_browse") : null;
afterAll(async () => {
  await database?.drop();
}, 60_000);

const AUTOMATIC = `'{"provenance":"system","service":"app-workload"}'::jsonb`;
const MONTH: AuditListFilter = { automatic: "hide", days: 30 };

type PlanNode = {
  "Node Type": string;
  "Index Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  Plans?: PlanNode[];
};
/** Runs a statement and tells how many entries it read, also those it threw away, and through which indexes. */
const cost = async (statement: SQL.Query<unknown>) => {
  const [row] = await sql<{ "QUERY PLAN": { Plan: PlanNode }[] | string }[]>`EXPLAIN (ANALYZE, FORMAT JSON) ${statement}`;
  const plan = row!["QUERY PLAN"];
  const [{ Plan: root }] = (typeof plan === "string" ? JSON.parse(plan) : plan) as [{ Plan: PlanNode }];
  const scans: PlanNode[] = [];
  const visit = (node: PlanNode) => {
    if (node["Node Type"].includes("Scan") && !node["Node Type"].startsWith("Subquery")) scans.push(node);
    node.Plans?.forEach(visit);
  };
  visit(root);
  return {
    read: scans.reduce((sum, scan) => sum + (scan["Actual Rows"] + (scan["Rows Removed by Filter"] ?? 0)) * scan["Actual Loops"], 0),
    indexes: scans.map((scan) => scan["Index Name"] ?? scan["Node Type"]),
  };
};
const ids = (page: { items: { id: number }[] }) => page.items.map((item) => item.id);
/** Every page of the log as a person pages through it, from the newest entry on. */
const allPages = async (filter: AuditListFilter, perPage: number) => {
  const pages = [await audit.browse({ filter, perPage, at: { page: 1 } })];
  for (let last = pages[0]!; last.hasNext; pages.push(last)) {
    last = await audit.browse({ filter, perPage, at: { olderThan: last.cursors!.last } });
  }
  return pages;
};

databaseSuite()("browsing the audit log (integration)", () => {
  beforeAll(async () => {
    // Two months of a busy installation, every second entry written by an app's runtime key: 32,000 of each kind in the
    // last 30 days, more than a count covers. Then a small action of its own, with entries that share one microsecond.
    await sql.unsafe(`
      INSERT INTO audit.events (created_at, action, outcome, actor_uid, metadata)
      SELECT now() - interval '1 hour' - n * interval '40 seconds', 'test.event', 'allowed', 'u' || n,
        CASE WHEN n % 2 = 0 THEN ${AUTOMATIC} ELSE '{}'::jsonb END
      FROM generate_series(1, 120000) AS n
    `);
    await sql.unsafe(`
      INSERT INTO audit.events (created_at, action, outcome, actor_uid, metadata)
      SELECT timestamptz '2026-01-02 03:04:05.123456+00' + (n / 5) * interval '1 microsecond', 'test.tie', 'allowed', 't' || n,
        CASE WHEN n % 4 = 0 THEN ${AUTOMATIC} ELSE '{}'::jsonb END
      FROM generate_series(0, 39) AS n
    `);
    await sql.unsafe("VACUUM (ANALYZE) audit.events").simple();
  }, 60_000);

  test("a page and its counts read a bounded number of entries, however long the log is", async () => {
    const perPage = 100;
    const first = await audit.browse({ filter: MONTH, perPage, at: { page: 1 } });
    const later = await audit.browse({ filter: MONTH, perPage, at: { olderThan: first.cursors!.last } });
    const places: AuditBrowseConfig["at"][] = [{ page: 1 }, { olderThan: later.cursors!.last }, { newerThan: later.cursors!.first }];
    for (const days of [30, 3650, undefined]) {
      for (const at of places) {
        const statements = auditBrowseStatements({ filter: { ...MONTH, days }, perPage, at });
        const page = await cost(statements.rows);
        expect({ days, at, indexes: page.indexes }).toEqual({ days, at, indexes: ["idx_audit_events_created_at"] });
        // the page, the automatic entries in between and the few that the sort by time and id looks ahead
        expect(page.read).toBeLessThan(3 * perPage);
        const counts = await cost(statements.counts);
        expect({ days, indexes: counts.indexes }).toEqual({ days, indexes: ["idx_audit_events_created_at"] });
        expect(counts.read).toBeLessThan(AUDIT_COUNT_BOUND + perPage);
      }
    }
  });

  test("a count is exact up to its bound and says when it stopped there", async () => {
    expect(await audit.browse({ filter: { ...MONTH, action: "test.event" }, perPage: 1, at: { page: 1 } })).toMatchObject({
      total: AUDIT_COUNT_BOUND / 2,
      hiddenAutomaticCount: AUDIT_COUNT_BOUND / 2,
      countsAreLowerBounds: true,
    });
    for (const automatic of ["hide", "include"] as const) {
      const filter = { automatic, days: 7, outcome: "allowed" } as const;
      const exact = await audit.list({ filter, pagination: { perPage: 1 } });
      expect(exact.total).toBeGreaterThan(3000);
      expect(await audit.browse({ filter, perPage: 1, at: { page: 1 } })).toMatchObject({
        total: exact.total,
        hiddenAutomaticCount: exact.hiddenAutomaticCount ?? 0,
        countsAreLowerBounds: false,
      });
    }
    const none = await audit.browse({ filter: { automatic: "hide", action: "test.none" }, perPage: 5, at: { page: 1 } });
    expect(none).toEqual({
      items: [],
      cursors: null,
      hasNext: false,
      total: 0,
      hiddenAutomaticCount: 0,
      countsAreLowerBounds: false,
    });
  });

  test("the pages list every entry once, also between entries of the same microsecond, and lead back the same way", async () => {
    for (const filter of [
      { automatic: "hide", action: "test.tie" },
      { automatic: "include", action: "test.tie", search: "t1" },
    ] as const) {
      const expected = ids(await audit.list({ filter, pagination: { perPage: 100 } }));
      const pages = await allPages(filter, 4);
      expect(pages.length).toBe(Math.ceil(expected.length / 4));
      expect(pages.flatMap(ids)).toEqual(expected);
      for (const [index, page] of pages.entries()) {
        if (index === 0) continue;
        const back = await audit.browse({ filter, perPage: 4, at: { newerThan: page.cursors!.first } });
        expect({ index, ids: ids(back), hasNext: back.hasNext }).toEqual({ index, ids: ids(pages[index - 1]!), hasNext: true });
        // a page number leads to the same entries as long as nothing was added
        expect(ids(await audit.browse({ filter, perPage: 4, at: { page: index + 1 } }))).toEqual(ids(page));
      }
    }
  });

  test("a page keeps its entries while new ones arrive", async () => {
    const filter = { automatic: "hide", days: 1 } as const;
    const first = await audit.browse({ filter, perPage: 10, at: { page: 1 } });
    const at = { olderThan: first.cursors!.last };
    const second = await audit.browse({ filter, perPage: 10, at });
    await audit.recordMany(Array.from({ length: 3 }, () => ({ action: "test.arrives", outcome: "allowed" as const })));
    expect(ids(await audit.browse({ filter, perPage: 10, at }))).toEqual(ids(second));
    expect(ids(await audit.browse({ filter, perPage: 10, at: { newerThan: second.cursors!.first } }))).toEqual(ids(first));
    expect((await audit.browse({ filter, perPage: 10, at: { page: 1 } })).items.slice(0, 3).map((item) => item.action)).toEqual(
      Array(3).fill("test.arrives"),
    );
  });

  test("a page costs two statements wherever it starts", async () => {
    const { cursors } = await audit.browse({ filter: MONTH, perPage: 10, at: { page: 2 } });
    const meter = await meterSql();
    try {
      for (const at of [{ page: 1 }, { page: 3 }, { olderThan: cursors!.last }, { newerThan: cursors!.first }]) {
        const statements = await meter.during(() => audit.browse({ filter: MONTH, perPage: 10, at }));
        expect({ at, statements: statements.length }).toEqual({ at, statements: 2 });
      }
    } finally {
      await meter.close();
    }
  });

  test("a text that is no cursor is refused before it reaches the database", async () => {
    for (const cursor of ["", "1", "1.", "1.2.3", "-1.2", "1;SELECT.2", "99999999999999999.1"]) {
      await expect(audit.browse({ perPage: 1, at: { olderThan: cursor } })).rejects.toThrow("Invalid audit cursor");
    }
    // the largest cursor that passes is still a time PostgreSQL can read
    const far = await audit.browse({ perPage: 1, at: { olderThan: "9999999999999999.9999999999999999" } });
    expect(far.items).toHaveLength(1);
  });
});
