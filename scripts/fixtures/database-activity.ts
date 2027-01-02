import { SQL } from "bun";

const connectTimeoutSeconds = 5;

// Comments and quoted names come first: an apostrophe inside them would otherwise start a value. PostgreSQL cuts a long
// statement, so a value may have no end.
const constants =
  /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"]|"")*(?:"|$)|\b[eE]'(?:[^'\\]|\\[\s\S]|'')*(?:'|$)|'(?:[^']|'')*(?:'|$)|\$([A-Za-z_]\w*)?\$[\s\S]*?(?:\$\1\$|$)|\$\d+|[A-Za-z_]\w*|\d[\w.]*/g;

/** The text of a statement without the values written into it, short enough for one line of a log. */
export const statementWithoutValues = (query: string): string => {
  const text = query
    .replace(constants, (part) => {
      if (part.startsWith("--") || part.startsWith("/*")) return " ";
      if (/^(?:'|[eE]'|\d|\$(?!\d))/.test(part)) return "?";
      return part;
    })
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
};

type Activity = {
  pid: number;
  database: string | null;
  kind: string;
  state: string | null;
  wait: string | null;
  blocked_by: number[];
  seconds: number | null;
  transaction_seconds: number | null;
  query: string;
};

const describeConnection = (row: Activity): string => {
  const blockers = [...row.blocked_by].map((pid) => (pid === 0 ? "a prepared transaction" : `[${pid}]`));
  const facts =
    row.state === "active"
      ? [
          `running for ${row.seconds ?? 0} s`,
          row.wait ? `waits for ${row.wait}` : "waits for nothing",
          ...(blockers.length > 0 ? [`held up by ${blockers.join(", ")}`] : []),
        ]
      : [
          `${row.state ?? row.kind} for ${row.seconds ?? 0} s`,
          ...(row.transaction_seconds === null ? [] : [`its transaction is open for ${row.transaction_seconds} s`]),
        ];
  const statement = `${row.state === "active" ? "statement" : "last statement"}: ${statementWithoutValues(row.query)}`;
  // pg_blocking_pids() knows only locks, and a connection that is still signing in is missing from pg_stat_activity.
  const barrier =
    row.wait === "IPC:ProcSignalBarrier"
      ? ["waits until every connection of the server has answered; the server log names the one that does not"]
      : [];
  return [
    `  [${row.pid}] ${row.database ?? row.kind}: ${facts.join(", ")}`,
    ...[statement, ...barrier].map((line) => `      ${line}`),
  ].join("\n");
};

/**
 * What the test database is doing right now, across every private database on the server: statements still running and
 * transactions left open, what each waits for, and which connection holds it up with its last statement. A statement can
 * outlive its test, and hold the locks the next suite then waits for. Values never appear, only the text around them.
 * Both connection and statement have a budget, so a teardown snapshot can fit before its hook deadline.
 */
export const describeDatabaseActivity = async (url: string, timeoutSeconds = connectTimeoutSeconds): Promise<string> => {
  const target = new URL(url);
  target.searchParams.set("statement_timeout", String(timeoutSeconds * 1_000));
  const sql = new SQL({ url: target.toString(), max: 1, connectionTimeout: timeoutSeconds });
  try {
    // A connection that holds a lock counts even when it is idle: a session lock outlives its transaction.
    const rows = await sql<Activity[]>`
      WITH activity AS MATERIALIZED (
        SELECT *, CASE WHEN state = 'active' THEN pg_blocking_pids(pid) ELSE '{}' END AS blocked_by
        FROM pg_stat_activity
        WHERE pid <> pg_backend_pid()
      )
      SELECT pid, datname AS database, backend_type AS kind, state, wait_event_type || ':' || wait_event AS wait, blocked_by,
        extract(epoch FROM clock_timestamp() - CASE WHEN state = 'active' THEN query_start ELSE state_change END)::int AS seconds,
        extract(epoch FROM clock_timestamp() - xact_start)::int AS transaction_seconds,
        query
      FROM activity
      WHERE (backend_type = 'client backend' AND state <> 'idle') OR pid IN (SELECT unnest(blocked_by) FROM activity)
      ORDER BY query_start
    `;
    if (rows.length === 0) return "Database activity: no statement is running and no transaction is open.";
    return [`Database activity: ${rows.length} connection(s) at work.`, ...rows.map(describeConnection)].join("\n");
  } catch (error) {
    return `Database activity unavailable: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    await sql.close();
  }
};
