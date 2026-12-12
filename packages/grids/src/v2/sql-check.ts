import { Database } from "bun:sqlite";

/**
 * The SQL console's check of a query, done by SQLite itself and not by reading the text: the query is compiled in an
 * empty database in memory whose only tables stand in for the read views, under names a query cannot know. What it
 * reads is then known from the compiled program, however a name was written. Only the stand-in tables, the query's
 * own tables and the JSON table functions may be read; SQLite's catalogue, other virtual tables and functions that
 * reach outside the base may not. The query is compiled, never run. `runSql` does this in a separate process with a
 * time and memory bound (`sql-check.worker.ts`).
 */

export type SqlCheckInput = {
  /** The stand-ins of the read views: a name the query cannot know and the view's columns. */
  sources: { name: string; columns: string[] }[];
  /** The query with the read views in front, each reading its stand-in. */
  statement: string;
};

export type SqlCheckOutput =
  /** The stand-ins the compiled query reads. */
  | { ok: true; read: string[] }
  /** SQLite's own message: the query does not compile. */
  | { ok: false; message: string }
  /** The query reads something besides the read views. */
  | { ok: false; outside: string };

/** Table functions a query may read: they read only the values given to them. */
const TABLE_FUNCTIONS = ["json_each", "json_tree", "jsonb_each", "jsonb_tree"];
/** Functions that reach outside the base. */
const REFUSED_FUNCTIONS = new Set(["load_extension", "readfile", "writefile", "edit", "fts3_tokenizer"]);

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;

type Op = { opcode: string; p2: number; p3: number; p4: string | null };

/** The query's compiled program; nothing of it runs. */
const program = (db: Database, statement: string) => db.query<Op, []>(`EXPLAIN ${statement}`).all();

export function checkStatement(input: SqlCheckInput): SqlCheckOutput {
  const db = new Database(":memory:");
  try {
    for (const source of input.sources) db.run(`CREATE TABLE ${q(source.name)} (${source.columns.map(q).join(", ")})`);
    const roots = new Map(
      db
        .query<{ name: string; rootpage: number }, []>("SELECT name, rootpage FROM sqlite_schema WHERE type = 'table'")
        .all()
        .map((row) => [row.rootpage, row.name]),
    );
    // a table function is one virtual table per connection: its handle names it in every program
    const allowed = new Set(
      program(db, `SELECT 1 FROM ${TABLE_FUNCTIONS.map((name, i) => `${name}('[]') t${i}`).join(", ")}`)
        .filter((op) => op.opcode === "VOpen")
        .map((op) => op.p4),
    );
    let ops: Op[];
    try {
      ops = program(db, input.statement);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    const read = new Set<string>();
    for (const op of ops) {
      if (op.opcode === "OpenRead" || op.opcode === "OpenWrite" || op.opcode === "ReopenIdx") {
        const source = op.p3 === 0 ? roots.get(op.p2) : undefined;
        if (!source) return { ok: false, outside: "catalogue" };
        read.add(source);
      } else if (op.opcode === "VOpen" && !allowed.has(op.p4)) return { ok: false, outside: "virtual table" };
      else if (/Func|AggStep|AggInverse|AggValue|AggFinal/.test(op.opcode) && op.p4) {
        const name = /^([^(]+)\(/.exec(op.p4)?.[1]?.toLowerCase();
        if (name && REFUSED_FUNCTIONS.has(name)) return { ok: false, outside: name };
      }
    }
    return { ok: true, read: [...read] };
  } finally {
    db.close();
  }
}
