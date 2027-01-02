import { sql } from "../runtime/clients";
import { createIndexes, withTableLock } from "../services/migration-ddl";

/**
 * The AI gateway of a person: the object whose access says which of their service accounts may use their AI models. It
 * has one row for each person who ever added an account, and its access list has the person as the one who manages it.
 */
export const migrateAiGateways = async (): Promise<void> => {
  const [table] = await sql`SELECT to_regclass('ai.gateway_access') AS found`;
  // The references take a lock on both tables, so only the first start after the update asks for it.
  if (!table?.found)
    await withTableLock(sql, ["auth.users", "auth.access"], async (tx) => {
      await tx`CREATE TABLE IF NOT EXISTS ai.gateways (
        user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
      )`;
      await tx`CREATE TABLE IF NOT EXISTS ai.gateway_access (
        access_id UUID PRIMARY KEY REFERENCES auth.access(id) ON DELETE CASCADE,
        user_id UUID NOT NULL REFERENCES ai.gateways(user_id) ON DELETE CASCADE
      )`;
    });
  await createIndexes(sql, "ai.gateway_access", [{ name: "gateway_access_user", definition: "(user_id)" }]);
};
