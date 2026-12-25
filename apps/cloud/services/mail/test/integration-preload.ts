import { afterAll, afterEach } from "bun:test";
import { closePlatformClients } from "../../../../../packages/cloud/src/runtime/clients";
import { createMigratedDatabase, initializeTestPlatform, requireInfra, testInfra } from "../../../../../scripts/fixtures/test-infra";
import { deleteTestNamespace } from "../../../../../scripts/fixtures/test-sync";
import { bindTransactionPoolGuard, expectNoSecondPoolConnection } from "../../../../../scripts/fixtures/transaction-pool-guard";

/**
 * Integration runs never touch the developer database. The dev stack's
 * app-mail container works on `DATABASE_URL` and would claim the hydration
 * jobs, workflow events and commands the tests create, so every run gets a
 * private `mail_*_test` database cloned from the migrated integration template
 * and dropped again once the suite finished.
 *
 * The broker is isolated the same way through a private @k2b/sync namespace.
 * Its streams (topics, queues, KV buckets) would otherwise outlive the run, so
 * they are deleted once the process sync has drained. The fixture deletes the
 * process namespace before this hook runs, while the process sync is still
 * live, so the namespace is a separate `test-` namespace rather than one
 * derived from it.
 */
if (testInfra.database && testInfra.nats) {
  // The process sync below connects before any suite checks the NATS test identity.
  await requireInfra("nats");
  const database = await createMigratedDatabase("mail");
  process.env.DATABASE_URL = database.url;

  const namespace = `test-mail-${crypto.randomUUID()}`;
  process.env.SYNC_NAMESPACE = namespace;
  await initializeTestPlatform("mail");
  // Every Mail suite fails on a query that would wait for a second connection inside a transaction (#3263).
  bindTransactionPoolGuard();
  afterEach(expectNoSecondPoolConnection);
  const { createAppEventTestHarness } = await import("@k2b/cloud/events/testing");
  const { mailCapabilities } = await import("../src/capabilities");
  createAppEventTestHarness("mail", mailCapabilities);
  const { startProcessSync } = await import("@k2b/cloud");
  const runtime = await startProcessSync({ application: "mail" }).catch(async (error: unknown) => {
    await database.drop();
    throw error;
  });
  // A fresh database and namespace have no expired draft-log prefix, so the
  // recovery marking Mail runs after startup has nothing to mark. Suites that
  // test that step delete this checkpoint themselves; none prune by default.
  const { sql } = await import("@k2b/cloud");
  await sql`INSERT INTO mail.draft_document_log_policy (log_id) VALUES ('cloud:mail:draft-documents') ON CONFLICT DO NOTHING`;

  afterAll(async () => {
    try {
      await runtime.stop();
      await deleteTestNamespace(namespace);
    } finally {
      const { stopDraftDocumentCancellation } = await import("../src/service/draft-document-socket-sql");
      await stopDraftDocumentCancellation();
      await closePlatformClients();
      await database.drop();
    }
  });
}
