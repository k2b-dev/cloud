import { sql } from "@k2b/cloud";
import { ensureSchema } from "@k2b/cloud/services/postgres";
import { migrateRsqlSettings } from "@k2b/cloud/services/rsql-migration";
import { invalidateSettingsCache } from "@k2b/cloud/services/settings";
import { encryptValue } from "@k2b/cloud/services/settings/crypto";

import { installDatabaseRetentionSettingTrigger } from "./code-unused-databases";

export const migrate = async (db: typeof sql = sql): Promise<void> => {
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.settings.migrations', 0))`;
    await ensureSchema(tx, "settings");
    const [before] = await tx<{ existing: boolean }[]>`SELECT to_regclass('settings.entries') IS NOT NULL AS existing`;
    console.log("  ✓ settings schema");

    await tx`
    CREATE TABLE IF NOT EXISTS settings.entries (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
    await tx`ALTER TABLE settings.entries ADD COLUMN IF NOT EXISTS updated_by UUID`;
    await migrateRsqlSettings(tx);
    await installDatabaseRetentionSettingTrigger(tx);
    console.log("  ✓ settings.entries table");
    await tx`CREATE TABLE IF NOT EXISTS settings.migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`.simple();
    const applied =
      await tx`INSERT INTO settings.migrations(name) VALUES ('account-request-opt-in-v1') ON CONFLICT DO NOTHING RETURNING name`;
    // Preserve pre-opt-in installations once. A later reset to the false code
    // default must remain false across restarts; the receipt is not a setting.
    if (applied.length && before?.existing) {
      await tx`INSERT INTO settings.entries(key, value) VALUES ('user.account_requests.enabled', ${await encryptValue(true)}) ON CONFLICT DO NOTHING`;
    }
  });
  // Also retry on later starts if a previous post-commit invalidation failed.
  // Clearing the key never changes the durable opt-in/migration receipt.
  try {
    await invalidateSettingsCache(["user.account_requests.enabled", "rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
  } catch {
    console.warn("[settings] Migration committed; cache invalidation unavailable (entries expire within five minutes)");
  }
};
