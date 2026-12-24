import { Database } from "bun:sqlite";
import { metaTables, tableTriggers } from "../engine/ddl";
import { parseSchema } from "../engine/schema";
import { GridsDbError } from "../engine/store";

/**
 * Foreign executable schema is refused before the engine rebuilds a file. Even a trigger with a familiar name
 * must have the generated definition. Nothing from this database is executed except fixed read statements.
 */
export function checkTransferFile(file: Uint8Array | string): void {
  let source: Database | undefined;
  try {
    source = typeof file === "string" ? new Database(file, { readonly: true }) : Database.deserialize(file, { readonly: true });
    source.run("PRAGMA trusted_schema = OFF");
    const kind = source.query<{ type: string }, []>("SELECT type FROM pragma_table_list WHERE schema='main' AND name='grids_meta'").get();
    const generated = source.query<{ n: number }, []>("SELECT count(*) AS n FROM pragma_table_xinfo('grids_meta') WHERE hidden<>0").get();
    if (kind?.type !== "table" || generated?.n) throw new GridsDbError("The base metadata must be an ordinary table.", "import");
    const meta = source.query<{ value: string }, []>("SELECT value FROM grids_meta WHERE key = 'schema'").get();
    const schema = parseSchema(JSON.parse(meta?.value ?? "null"));
    // SQLite retains the generated trigger SQL apart from its terminal semicolon. Do not normalize whitespace
    // inside string literals: a changed literal is a changed executable definition.
    const definitions = [
      ...metaTables.filter((sql) => sql.startsWith("CREATE TRIGGER")),
      // Existing exports retain the original guard. Rebuild installs the current guard, never this source SQL.
      "CREATE TRIGGER grids_audit_no_update BEFORE UPDATE ON grids_audit BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END",
      ...schema.tables.flatMap((t) => tableTriggers(t, schema).map((trigger) => trigger.sql)),
    ];
    const canonical = (sql: string) => sql.trim().replace(/;$/, "");
    const expected = new Set(definitions.map(canonical));
    const triggers = source.query<{ sql: string }, []>("SELECT sql FROM sqlite_schema WHERE type = 'trigger'").iterate();
    for (const trigger of triggers)
      if (!expected.has(canonical(trigger.sql))) throw new GridsDbError("The file contains foreign triggers.", "foreign_triggers");
  } catch (error) {
    if (error instanceof GridsDbError) throw error;
    throw new GridsDbError("The file is not a readable Grids base.", "import");
  } finally {
    source?.close();
  }
}
