import { afterAll } from "bun:test";
import { closePlatformClients } from "../../../../../packages/cloud/src/runtime/clients";
import { describeDatabaseActivity } from "../../../../../scripts/fixtures/database-activity";
import {
  createDisposableDatabase,
  initializeTestPlatform,
  ownTestDatabase,
  requireDatabaseUrl,
  testInfra,
} from "../../../../../scripts/fixtures/test-infra";
import { withTeardownDiagnostics } from "./teardown-diagnostics";

/**
 * Filesv2 integration suites create stand-in `auth`/`settings`/`audit` tables
 * and truncate them, which is only safe in a database nobody else uses. The
 * platform `sql` handle is rebound here after selecting the private database,
 * before any test module loads. Run the suites with `bun test --isolate` so each file gets
 * its own fresh database.
 */
if (testInfra.database) {
  const database = await createDisposableDatabase("filesv2");
  process.env.DATABASE_URL = database.url;
  // Work an aborted test leaves running here ends after each test, instead of holding every later hook (#1797).
  ownTestDatabase(database.name);
  await initializeTestPlatform("filesv2");
  afterAll(async () => {
    // #5048: a slow DROP was reported as an unnamed hook after every test had passed.
    // Start diagnostics early; bound both its connection and query so it fits the existing 5 s hook.
    const activity = () => describeDatabaseActivity(requireDatabaseUrl(), 1);
    await withTeardownDiagnostics("Filesv2 teardown: close platform clients", closePlatformClients, activity);
    await withTeardownDiagnostics(`Filesv2 teardown: DROP DATABASE ${database.name}`, database.drop, activity);
  });
  const { sql } = await import("@k2b/cloud");
  const { createAppEventTestHarness, installLiveOutbox } = await import("@k2b/cloud/events/testing");
  const { filesCapabilities } = await import("../src/capabilities");
  await installLiveOutbox(sql);
  createAppEventTestHarness("filesv2", filesCapabilities);
  // Real effects also record audit and logging data in this isolated database.
  const { migrate: migrateAudit } = await import("../../core/src/migrate/core/audit");
  const { migrate: migrateLogging } = await import("../../core/src/migrate/core/logging");
  await migrateAudit();
  await migrateLogging();
}
