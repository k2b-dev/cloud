/** The production migration path, shared by the target bootstrap and template builder. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { sql } from "../../packages/cloud/src/runtime/clients";
import { settleBackgroundIndexBuilds } from "../../packages/cloud/src/services/concurrent-index";
import { appIds, packageDir, workspaceRoot } from "../workspace";
import { initializeTestPlatform, requireInfra } from "./test-infra";

export const migrateIntegrationDatabase = async (): Promise<void> => {
  const settleIndexes = async () => {
    if (!(await settleBackgroundIndexBuilds())) throw new Error("Migration index builds did not settle before the next migration phase");
  };
  await initializeTestPlatform();
  const { runCoreSetup } = await import("../../apps/cloud/services/core/src/runtime-helpers");
  await runCoreSetup();

  /** Applications whose schema setup does not live in `src/migrate.ts`. */
  const migrationModules: Record<string, { path: string; export: string }> = {
    assistant: { path: "src/migrate.ts", export: "migrateAssistant" },
  };

  for (const appId of appIds()) {
    if (appId === "core" || appId === "gateway") continue;
    // This one-shot builder runs every app in one process. Core's concurrent AI index build waits for older
    // snapshots; Assistant's FK DDL then waits for that build's table lock, completing a deadlock. Finish the
    // preceding phase's builds before entering another migration transaction. A running app never waits here.
    await settleIndexes();
    const special = migrationModules[appId];
    if (special) {
      const module = (await import(join(workspaceRoot, packageDir(appId), special.path))) as Record<string, () => Promise<void>>;
      await module[special.export]!();
      continue;
    }
    const migratePath = join(workspaceRoot, packageDir(appId), "src", "migrate.ts");
    if (existsSync(migratePath)) {
      const module = (await import(migratePath)) as { migrate?: () => Promise<void> };
      if (module.migrate) await module.migrate();
    }
  }
  // A running app never waits for its index builds; this process closes its connections next, so it waits here.
  await settleIndexes();
};

if (import.meta.main) {
  if (Bun.argv.includes("--help")) {
    console.log(
      "Usage: bun --no-env-file scripts/fixtures/integration-migrations.ts\n\nMigrate the configured CLOUD_TEST_DATABASE_URL through Core and every application.",
    );
  } else {
    await requireInfra("database");
    try {
      await migrateIntegrationDatabase();
    } finally {
      await sql.close();
    }
  }
}
