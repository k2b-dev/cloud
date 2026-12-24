import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { bootstrap } from "../engine/ddl";
import { checkTransferFile } from "./transfer-file";

const originalAuditGuard =
  "CREATE TRIGGER grids_audit_no_update BEFORE UPDATE ON grids_audit BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END";

for (const generation of ["current", "original", "changed-original"] as const) {
  test(`transfer schema check handles the ${generation} audit guard`, () => {
    const database = new Database(":memory:");
    try {
      for (const statement of bootstrap({ version: 1, tables: [] })) database.query(statement.sql).run(...(statement.params ?? []));
      if (generation !== "current") {
        database.run("DROP TRIGGER grids_audit_no_update");
        database.run(generation === "original" ? originalAuditGuard : originalAuditGuard.replace("audit_append_only", "changed"));
        database.run("DROP TRIGGER grids_audit_event_insert");
        database.run("DROP TRIGGER grids_audit_event_update");
        database.run("DROP TRIGGER grids_audit_event_delete");
        database.run("DROP TABLE grids_audit_erasures");
      }
      const file = new Uint8Array(database.serialize());
      if (generation === "changed-original") expect(() => checkTransferFile(file)).toThrow("foreign triggers");
      else expect(() => checkTransferFile(file)).not.toThrow();
    } finally {
      database.close();
    }
  });
}
