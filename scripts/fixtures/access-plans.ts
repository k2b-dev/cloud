/**
 * Shows what a list reads from `auth.access` while that table holds the entries of many other people, as it does in an
 * installation with many applications. A list that asks for its own entries by index reads a few hundred; one that PostgreSQL
 * cannot serve from the indexes reads all of them.
 *
 *   const others = await otherPeoplesEntries();
 *   try {
 *     await others.share({ table: "contacts.book_access", column: "book_id", ids: bookIds });
 *     expect(await others.wholeReads(() => list({ subject }))).toEqual([]);
 *   } finally {
 *     await others.close();
 *   }
 *
 * PostgreSQL reports the plan of every statement (`auto_explain`), so a test needs neither the text of a statement nor a
 * copy of it. That is a setting of the database: use it only in a file with its own (`useMigratedDatabase`).
 */
import { sql } from "../../packages/cloud/src/runtime/clients";
import { meterSql, onNotice } from "./sql-meter";

type PlanNode = {
  "Node Type": string;
  "Relation Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  Plans?: PlanNode[];
};

const OWNERS = 2_000;
const ENTRIES_PER_OWNER = 150;
const SHARES_PER_RESOURCE = 20;
// PostgreSQL makes a plan for the values of a statement five times and may keep one general plan from then on.
const RUNS = 7;

const settings = {
  // A plan that reads the whole table once per resource would otherwise run for minutes.
  statement_timeout: "10s",
  session_preload_libraries: "auto_explain",
  "auto_explain.log_min_duration": "0",
  "auto_explain.log_analyze": "on",
  "auto_explain.log_timing": "off",
  "auto_explain.log_format": "json",
  "auto_explain.log_level": "notice",
};

// The owners exist only as ids. Half of the entries belong to people and half to groups.
const owners = () => sql`(SELECT md5('somebody else ' || n)::uuid AS id, n FROM generate_series(1, ${OWNERS}::int) AS n) owner`;

/** Only the number of rows matters here. Their triggers and references would take most of the test's time. */
const withoutTriggers = (run: (tx: typeof sql) => Promise<unknown>) =>
  sql.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`;
    await run(tx);
  });

const nodesOf = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(nodesOf)];
const entriesRead = (plan: PlanNode): number =>
  nodesOf(plan)
    .filter((node) => node["Relation Name"] === "access")
    .reduce(
      (total, node) =>
        total +
        (node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0) + (node["Rows Removed by Index Recheck"] ?? 0)) * node["Actual Loops"],
      0,
    );

export const otherPeoplesEntries = async () => {
  const [current] = await sql<{ name: string }[]>`SELECT quote_ident(current_database()) AS name`;
  const tables = new Set<string>();
  await withoutTriggers(async (tx) => {
    await tx`
      INSERT INTO auth.access (user_id, group_id, permission)
      SELECT CASE WHEN n % 2 = 0 THEN owner.id END, CASE WHEN n % 2 = 1 THEN owner.id END, 'read'
      FROM ${owners()} CROSS JOIN generate_series(1, ${ENTRIES_PER_OWNER}::int)
    `;
  });
  await sql`ANALYZE auth.access`;
  for (const [name, value] of Object.entries(settings)) await sql.unsafe(`ALTER DATABASE ${current!.name} SET ${name} = '${value}'`);
  // Also connects the platform again, which makes the settings count.
  const meter = await meterSql();

  return {
    /** Shares every resource with other people, so the list's own table holds many entries that are not the reader's. */
    async share(resources: { table: string; column: string; ids: readonly string[] }) {
      const { table, column, ids } = resources;
      tables.add(table);
      await withoutTriggers(
        (tx) => tx`
          INSERT INTO ${sql(table)} (${sql(column)}, access_id)
          SELECT resource.id, entry.id
          FROM (SELECT id, row_number() OVER () - 1 AS n FROM auth.access WHERE user_id IN (SELECT owner.id FROM ${owners()})) entry
          JOIN unnest(${sql.array([...ids], "uuid")}) WITH ORDINALITY AS resource(id, n) ON resource.n = entry.n / ${SHARES_PER_RESOURCE}::int + 1
        `,
      );
      await sql.unsafe(`ANALYZE ${table}`);
    },

    /**
     * The statements of `list` that read more than a tenth of `auth.access`, each with the entries it read. Fails if no
     * statement of `list` reads `auth.access` at all, because the answer would then say nothing.
     */
    async wholeReads(list: () => Promise<unknown>): Promise<{ statement: string; entries: number }[]> {
      const found: { statement: string; entries: number }[] = [];
      const whole = () => found.filter(({ entries }) => entries > (OWNERS * ENTRIES_PER_OWNER) / 10);
      const hear = (message: string) => {
        const [, explained] = /^duration: [\d.]+ ms {2}plan:\n([\s\S]*)$/.exec(message) ?? [];
        if (!explained) return;
        const { "Query Text": statement, Plan }: { "Query Text": string; Plan: PlanNode } = JSON.parse(explained);
        if (nodesOf(Plan).some((node) => node["Relation Name"] === "access"))
          found.push({ statement: statement.replace(/\s+/g, " ").trim().slice(0, 120), entries: Math.round(entriesRead(Plan)) });
      };
      onNotice.add(hear);
      try {
        for (let run = 0; run < RUNS && whole().length === 0; run++) await meter.during(list);
      } finally {
        onNotice.delete(hear);
      }
      if (found.length === 0) throw new Error("No statement of this list reads auth.access");
      return whole();
    },

    async close() {
      for (const name of Object.keys(settings)) await sql.unsafe(`ALTER DATABASE ${current!.name} RESET ${name}`);
      await meter.close();
      await withoutTriggers(async (tx) => {
        const mine = sql`SELECT entry.id FROM auth.access entry JOIN ${owners()} ON owner.id IN (entry.user_id, entry.group_id)`;
        for (const table of tables) await tx`DELETE FROM ${sql(table)} WHERE access_id IN (${mine})`;
        await tx`DELETE FROM auth.access WHERE id IN (${mine})`;
      });
      await sql`ANALYZE auth.access`;
    },
  };
};
