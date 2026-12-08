import { connectRsql } from "@k2b/cloud/services/rsql";

/** Create once after app.start(), using the application public limits. */
export const applicationDatabases = (limits: { statementMs: number; resultBytes: number; exportMs: number; databaseBytes: number }) => {
  const connection = connectRsql(limits);
  return async (objectId: string, signal: AbortSignal) => {
    const database = await connection.database(objectId, { signal });
    const created = await database.create(limits.databaseBytes, limits.statementMs);
    if (!created.ok && created.status !== 409) throw new Error("Database provisioning failed.");
    const configured = await database.configure(limits.databaseBytes, limits.statementMs);
    if (!configured.ok) throw new Error("Database configuration failed.");
    const result = await database.query.run({ sql: "SELECT ? AS value", params: ["bound"] });
    if (!result.ok) throw new Error("Database query failed.");
    return result.data;
  };
};
