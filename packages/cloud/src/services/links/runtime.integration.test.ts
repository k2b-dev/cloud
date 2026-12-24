import { afterAll, beforeAll, expect, test } from "bun:test";
import { createSync, type Sync, type SyncEvent } from "@k2b/sync";
import { migrate as migrateLogging } from "../../../../../apps/cloud/services/core/src/migrate/core/logging";
import { connectTestNats, suiteFor, testSyncNamespace, useFreshDatabase } from "../../../../../scripts/fixtures/test-infra";
import { bindProcessSync, unbindProcessSync } from "../../_internal/process-sync";
import { sql } from "../../runtime/clients";
import { startLinksRuntime } from "./runtime";

suiteFor("database", "nats")("one shared platform link retention schedule", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>> | undefined;
  let connection: Awaited<ReturnType<typeof connectTestNats>> | undefined;
  const instances: Sync[] = [];
  const stops: Array<() => Promise<void>> = [];
  const completions: SyncEvent[] = [];
  const waitForCompletion = async (runId: string) => {
    const deadline = performance.now() + 10000;
    while (!completions.some((event) => event.detail?.id === runId) && performance.now() < deadline) await Bun.sleep(10);
    expect(completions.filter((event) => event.detail?.id === runId).map((event) => event.detail?.status)).toEqual(["success"]);
  };
  beforeAll(async () => {
    database = await useFreshDatabase("one_time_links_runtime");
    await migrateLogging();
    connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("links-runtime");
    for (const application of ["invoices", "core", "core"]) {
      const sync = createSync({
        connection,
        namespace,
        application,
        defaults: { replicas: 1 },
        observe: (event) => {
          if (event.resource === "cloud-links-retention" && event.kind === "scheduler" && event.type === "handler_settled")
            completions.push(event);
        },
      });
      instances.push(sync);
      bindProcessSync(sync);
      try {
        stops.push(await startLinksRuntime(application));
      } finally {
        unbindProcessSync();
      }
    }
  });
  afterAll(async () => {
    try {
      for (const stop of stops.toReversed()) await stop();
      for (const sync of instances) await sync.drain({ timeoutMs: 5000 });
    } finally {
      unbindProcessSync();
      await connection?.drain();
      await sql.close();
      await database?.drop();
    }
  });

  test("only Core replicas register retention and deduplicate cleanup across later runs", async () => {
    const schedules = instances.map((sync) => sync.controls().filter((control) => control.kind === "scheduler"));
    expect(schedules.map((items) => items.length)).toEqual([0, 1, 1]);
    const [first, second] = schedules.slice(1).map((items) => items[0]);
    if (!first || first.kind !== "scheduler" || !second || second.kind !== "scheduler") throw new Error("missing retention schedule");
    expect(first.id).toBe("cloud-links-retention");
    expect(second.id).toBe(first.id);
    expect(first.owner).toBe("platform");
    expect(second.owner).toBe(first.owner);
    expect((await first.scheduler.list()).map((schedule) => schedule.id)).toEqual(["retention"]);
    expect((await second.scheduler.list()).map((schedule) => schedule.id)).toEqual(["retention"]);
    await sql`INSERT INTO platform._cloud_links (package, token_hash, purpose, subject, created_at, expires_at)
      VALUES ('test-package', 'expired', 'portal.login', ''::bytea,
        statement_timestamp() - interval '2 days', statement_timestamp() - interval '25 hours')`;
    const requestId = "retention-contract-test";
    const [a, b] = await Promise.all([
      first.scheduler.runNow({ id: "retention", requestId }),
      second.scheduler.runNow({ id: "retention", requestId }),
    ]);
    expect(a.runId).toBe(b.runId);
    await waitForCompletion(a.runId);
    const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM platform._cloud_links`;
    expect(row?.count).toBe(0);
    // Sync awaitRun reads only the latest completion (k2b-dev/sync#10); an hourly tick can replace it.
    // Complete a successor deterministically, then check the original run's own evidence.
    const successor = await second.scheduler.runNow({ id: "retention", requestId: "retention-successor-test" });
    await waitForCompletion(successor.runId);
    await waitForCompletion(a.runId);
  });
});
